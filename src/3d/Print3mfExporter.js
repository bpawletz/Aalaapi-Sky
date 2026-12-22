/**
 * src/3d/Print3mfExporter.js
 * Aalaapi Sky - 4-Color 3D Print Studio & Watertight .3mf Exporter (Issue #415)
 *
 * Converts reconstructed 3D meshes (AI 3D Mesh, OpenDroneMap/RealityScan .glb,
 * or custom loaded .glb/.obj) into watertight, build-plate-scaled, 4-color .3mf
 * archives compatible with Anycubic Slicer Next (Kobra 3 + ACE Pro), Creality Print
 * (CFS), OrcaSlicer, Bambu Studio (AMS), and PrusaSlicer (MMU), plus a 4-part
 * aligned Multi-STL ZIP fallback.
 */

const Print3mfExporter = {
  DEFAULT_PALETTE: ['#e5e7eb', '#4d7c0f', '#92400e', '#475569'],
  SLOT_LABELS: ['Slot 1 (Base / Main)', 'Slot 2 (Accent A)', 'Slot 3 (Accent B)', 'Slot 4 (Accent C)'],
  PAINT_COLOR_CODES: ['4', '8', '0C', '1C'],
  DEFAULT_MAX_TRIANGLES: 150000,
  MAX_UNDO_SNAPSHOTS: 8,
  MAX_UNDO_BYTES: 48 * 1024 * 1024,

  // Studio UI runtime state
  _uiBound: false,
  _modalOpen: false,
  _rawMesh: null,
  _sourceLabel: 'None',
  _workingMesh: null,
  _solidMesh: null,
  _palette: ['#e5e7eb', '#4d7c0f', '#92400e', '#475569'],
  _slotCounts: [0, 0, 0, 0],
  _customPaletteActive: false,
  _manualSlotOverrides: null,
  _undoStack: [],
  _erasedTriangles: null,
  _vertexOffsets: null,
  _activeTool: 'orbit', // 'orbit' | 'paint' | 'erase' | 'smooth'
  _activeBrushSlot: 0,
  _brushRadiusMm: 12,
  _previewScene: null,
  _previewCamera: null,
  _previewRenderer: null,
  _previewMesh: null,
  _previewOrbit: { theta: 0.72, phi: 0.92, radius: 320, targetX: 0, targetY: 0, targetZ: 0 },
  _isPointerDown: false,
  _lastPointer: { x: 0, y: 0 },
  _rafId: null,

  // ---------------------------------------------------------------------------
  // 1. Color Math (sRGB <-> Hex <-> CIELAB)
  // ---------------------------------------------------------------------------

  clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  },

  rgbToHex(r, g, b) {
    const toByte = (v) => {
      const n = Math.round(this.clamp01(v) * 255);
      return (n < 16 ? '0' : '') + n.toString(16);
    };
    return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
  },

  hexToRgb(hex) {
    if (typeof hex !== 'string') return [0.75, 0.75, 0.75];
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16) / 255,
        parseInt(clean[1] + clean[1], 16) / 255,
        parseInt(clean[2] + clean[2], 16) / 255
      ];
    }
    if (clean.length >= 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    }
    return [0.75, 0.75, 0.75];
  },

  rgbToLab(r, g, b) {
    const lin = (c) => {
      const v = this.clamp01(c);
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    const rl = lin(r);
    const gl = lin(g);
    const bl = lin(b);

    // sRGB D65 -> XYZ
    const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
    const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000;
    const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;

    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : (7.787 * t) + (16 / 116));
    const fx = f(x);
    const fy = f(y);
    const fz = f(z);

    return [
      116 * fy - 16,
      500 * (fx - fy),
      200 * (fy - fz)
    ];
  },

  labDistSq(a, b) {
    const dL = a[0] - b[0];
    const da = a[1] - b[1];
    const db = a[2] - b[2];
    return dL * dL + da * da + db * db;
  },

  encodePaintColorNibble(slotIndex) {
    const idx = Math.max(0, Math.min(3, Math.floor(Number(slotIndex) || 0)));
    return this.PAINT_COLOR_CODES[idx];
  },

  // ---------------------------------------------------------------------------
  // 1.5 Flat Typed-Array Hash Tables (Zero-String, Zero-GC Topology Helpers)
  // ---------------------------------------------------------------------------

  _nextPow2(n) {
    let p = 16;
    const target = Math.max(16, Math.ceil(n));
    while (p < target && p < 0x40000000) p <<= 1;
    return p;
  },

  _buildDirectedEdgeTable(indices, triCount) {
    const edgeSlots = Math.max(16, Math.ceil(triCount * 3 * 1.55));
    const cap = this._nextPow2(edgeSlots);
    const mask = cap - 1;
    const keyA = new Int32Array(cap);
    keyA.fill(-1);
    const keyB = new Int32Array(cap);
    const tri = new Int32Array(cap);
    const count = new Uint16Array(cap);

    const insert = (a, b, t) => {
      let h = ((Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0) & mask;
      while (true) {
        const ka = keyA[h];
        if (ka === -1) {
          keyA[h] = a;
          keyB[h] = b;
          tri[h] = t;
          count[h] = 1;
          return;
        }
        if (ka === a && keyB[h] === b) {
          tri[h] = t;
          if (count[h] < 65535) count[h]++;
          return;
        }
        h = (h + 1) & mask;
      }
    };

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const a = indices[base];
      const b = indices[base + 1];
      const c = indices[base + 2];
      insert(a, b, t);
      insert(b, c, t);
      insert(c, a, t);
    }

    return { cap, mask, keyA, keyB, tri, count };
  },

  _findDirectedEdgeSlot(table, a, b) {
    const { mask, keyA, keyB } = table;
    let h = ((Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0) & mask;
    while (true) {
      const ka = keyA[h];
      if (ka === -1) return -1;
      if (ka === a && keyB[h] === b) return h;
      h = (h + 1) & mask;
    }
  },

  _buildUndirectedEdgeTable(indices, triCount) {
    // Size conservatively so even completely disconnected triangle soups stay under ~0.68 load
    const edgeSlots = Math.max(16, Math.ceil(triCount * 3 * 1.48));
    const cap = this._nextPow2(edgeSlots);
    const mask = cap - 1;
    const keyU = new Int32Array(cap);
    keyU.fill(-1);
    const keyV = new Int32Array(cap);
    const tri0 = new Int32Array(cap);
    tri0.fill(-1);
    const tri1 = new Int32Array(cap);
    tri1.fill(-1);
    const count = new Uint16Array(cap);

    const insert = (a, b, t) => {
      const u = a < b ? a : b;
      const v = a < b ? b : a;
      let h = ((Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) >>> 0) & mask;
      while (true) {
        const ku = keyU[h];
        if (ku === -1) {
          keyU[h] = u;
          keyV[h] = v;
          tri0[h] = t;
          count[h] = 1;
          return;
        }
        if (ku === u && keyV[h] === v) {
          if (count[h] === 1) tri1[h] = t;
          if (count[h] < 65535) count[h]++;
          return;
        }
        h = (h + 1) & mask;
      }
    };

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const a = indices[base];
      const b = indices[base + 1];
      const c = indices[base + 2];
      insert(a, b, t);
      insert(b, c, t);
      insert(c, a, t);
    }

    return { cap, mask, keyU, keyV, tri0, tri1, count };
  },

  // ---------------------------------------------------------------------------
  // 2. Mesh Extraction (THREE.Mesh / THREE.Group / Raw Buffer)
  // ---------------------------------------------------------------------------

  _sampleTextureImageToPixels(texImage) {
    if (!texImage || typeof document === 'undefined') return null;
    try {
      const w = texImage.naturalWidth || texImage.width || 0;
      const h = texImage.naturalHeight || texImage.height || 0;
      if (w < 1 || h < 1) return null;
      const maxDim = 512;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(texImage, 0, 0, cw, ch);
      const imgData = ctx.getImageData(0, 0, cw, ch);
      canvas.width = 0;
      canvas.height = 0;
      return { data: imgData.data, width: cw, height: ch };
    } catch (_) {
      return null;
    }
  },

  extractMeshData(source) {
    if (!source) return null;

    // Raw plain object path (for direct unit testing / OBJ buffers)
    if (source.positions && (Array.isArray(source.positions) || ArrayBuffer.isView(source.positions))) {
      const pos = source.positions instanceof Float32Array ? new Float32Array(source.positions) : new Float32Array(source.positions);
      const vCount = Math.floor(pos.length / 3);
      if (vCount < 3) return null;
      let idx;
      if (source.indices && source.indices.length >= 3) {
        idx = source.indices instanceof Uint32Array ? new Uint32Array(source.indices) : new Uint32Array(source.indices);
      } else {
        const triVerts = Math.floor(vCount / 3) * 3;
        idx = new Uint32Array(triVerts);
        for (let i = 0; i < triVerts; i++) idx[i] = i;
      }
      const triCount = Math.floor(idx.length / 3);
      let triColors;
      if (source.triColors && source.triColors.length >= triCount * 3) {
        triColors = new Float32Array(source.triColors.slice(0, triCount * 3));
      } else if (source.colors && source.colors.length >= vCount * 3) {
        triColors = new Float32Array(triCount * 3);
        for (let t = 0; t < triCount; t++) {
          const i0 = idx[t * 3] * 3;
          const i1 = idx[t * 3 + 1] * 3;
          const i2 = idx[t * 3 + 2] * 3;
          triColors[t * 3] = (source.colors[i0] + source.colors[i1] + source.colors[i2]) / 3;
          triColors[t * 3 + 1] = (source.colors[i0 + 1] + source.colors[i1 + 1] + source.colors[i2 + 1]) / 3;
          triColors[t * 3 + 2] = (source.colors[i0 + 2] + source.colors[i1 + 2] + source.colors[i2 + 2]) / 3;
        }
      } else {
        triColors = new Float32Array(triCount * 3);
        for (let t = 0; t < triCount; t++) {
          triColors[t * 3] = 0.72;
          triColors[t * 3 + 1] = 0.74;
          triColors[t * 3 + 2] = 0.78;
        }
      }
      return { positions: pos, indices: idx, triColors, alreadyZUp: Boolean(source.alreadyZUp) };
    }

    // THREE.Object3D / THREE.Group / THREE.Mesh path (two-pass exact typed-array allocation)
    if (typeof source.updateMatrixWorld === 'function') {
      source.updateMatrixWorld(true);
    }

    let totalVerts = 0;
    let totalTris = 0;
    const countMesh = (obj) => {
      if (!obj) return;
      if (obj.isMesh && obj.geometry && obj.geometry.attributes && obj.geometry.attributes.position) {
        const geom = obj.geometry;
        const vCount = geom.attributes.position.count;
        const indexAttr = geom.index || null;
        totalVerts += vCount;
        totalTris += indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(vCount / 3);
      }
      if (Array.isArray(obj.children)) {
        for (let i = 0; i < obj.children.length; i++) countMesh(obj.children[i]);
      }
    };
    countMesh(source);
    if (totalTris < 1 || totalVerts < 3) return null;

    const posOut = new Float32Array(totalVerts * 3);
    const idxOut = new Uint32Array(totalTris * 3);
    const triColOut = new Float32Array(totalTris * 3);
    let vertOffset = 0;
    let triOffset = 0;

    const collectMesh = (obj) => {
      if (!obj) return;
      if (obj.isMesh && obj.geometry && obj.geometry.attributes && obj.geometry.attributes.position) {
        const geom = obj.geometry;
        const posAttr = geom.attributes.position;
        const colAttr = geom.attributes.color || null;
        const uvAttr = geom.attributes.uv || null;
        const indexAttr = geom.index || null;
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        const texPixels = (mat && mat.map && mat.map.image) ? this._sampleTextureImageToPixels(mat.map.image) : null;
        const flipY = (mat && mat.map && typeof mat.map.flipY === 'boolean') ? mat.map.flipY : true;
        const fallbackColor = (mat && mat.color && typeof mat.color.r === 'number')
          ? [mat.color.r, mat.color.g, mat.color.b]
          : [0.72, 0.74, 0.78];

        const m = obj.matrixWorld && obj.matrixWorld.elements ? obj.matrixWorld.elements : null;
        const vCount = posAttr.count;
        for (let i = 0; i < vCount; i++) {
          const x = posAttr.getX(i);
          const y = posAttr.getY(i);
          const z = posAttr.getZ(i);
          const pOff = (vertOffset + i) * 3;
          if (m) {
            posOut[pOff] = m[0] * x + m[4] * y + m[8] * z + m[12];
            posOut[pOff + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
            posOut[pOff + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
          } else {
            posOut[pOff] = x;
            posOut[pOff + 1] = y;
            posOut[pOff + 2] = z;
          }
        }

        const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(vCount / 3);
        for (let t = 0; t < triCount; t++) {
          const a = indexAttr ? indexAttr.getX(t * 3) : t * 3;
          const b = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
          const c = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
          const tOff = (triOffset + t) * 3;
          idxOut[tOff] = vertOffset + a;
          idxOut[tOff + 1] = vertOffset + b;
          idxOut[tOff + 2] = vertOffset + c;

          let r = fallbackColor[0];
          let g = fallbackColor[1];
          let bl = fallbackColor[2];

          if (texPixels && uvAttr) {
            const u = (uvAttr.getX(a) + uvAttr.getX(b) + uvAttr.getX(c)) / 3;
            const v = (uvAttr.getY(a) + uvAttr.getY(b) + uvAttr.getY(c)) / 3;
            const uWrap = ((u % 1) + 1) % 1;
            const vWrap = ((v % 1) + 1) % 1;
            const px = Math.min(texPixels.width - 1, Math.max(0, Math.floor(uWrap * texPixels.width)));
            const py = Math.min(texPixels.height - 1, Math.max(0, Math.floor((flipY ? (1 - vWrap) : vWrap) * texPixels.height)));
            const off = (py * texPixels.width + px) * 4;
            r = texPixels.data[off] / 255;
            g = texPixels.data[off + 1] / 255;
            bl = texPixels.data[off + 2] / 255;
          } else if (colAttr) {
            r = (colAttr.getX(a) + colAttr.getX(b) + colAttr.getX(c)) / 3;
            g = (colAttr.getY(a) + colAttr.getY(b) + colAttr.getY(c)) / 3;
            bl = (colAttr.getZ(a) + colAttr.getZ(b) + colAttr.getZ(c)) / 3;
          }
          triColOut[tOff] = this.clamp01(r);
          triColOut[tOff + 1] = this.clamp01(g);
          triColOut[tOff + 2] = this.clamp01(bl);
        }

        vertOffset += vCount;
        triOffset += triCount;
      }
      if (Array.isArray(obj.children)) {
        for (let i = 0; i < obj.children.length; i++) collectMesh(obj.children[i]);
      }
    };

    collectMesh(source);

    return {
      positions: posOut,
      indices: idxOut,
      triColors: triColOut,
      alreadyZUp: false
    };
  },

  // ---------------------------------------------------------------------------
  // 3. Coordinate Transform, Welding, Scaling & Bounding-Box Crop
  // ---------------------------------------------------------------------------

  _compactMesh(positions, indices, triColors) {
    const vCount = Math.floor(positions.length / 3);
    const triCount = Math.floor(indices.length / 3);
    const remap = new Int32Array(vCount);
    remap.fill(-1);
    const newPos = new Float32Array(vCount * 3);
    const newIdx = new Uint32Array(triCount * 3);
    const newCol = new Float32Array(triCount * 3);
    let outV = 0;
    let outT = 0;

    for (let t = 0; t < triCount; t++) {
      const a = indices[t * 3];
      const b = indices[t * 3 + 1];
      const c = indices[t * 3 + 2];
      if (a === b || b === c || c === a) continue;
      if (a >= vCount || b >= vCount || c >= vCount) continue;

      const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
      const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
      const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
      if (!Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) continue;

      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      if (nx * nx + ny * ny + nz * nz < 1e-14) continue;

      let ra = remap[a];
      if (ra === -1) {
        ra = outV++;
        remap[a] = ra;
        newPos[ra * 3] = ax;
        newPos[ra * 3 + 1] = ay;
        newPos[ra * 3 + 2] = az;
      }
      let rb = remap[b];
      if (rb === -1) {
        rb = outV++;
        remap[b] = rb;
        newPos[rb * 3] = bx;
        newPos[rb * 3 + 1] = by;
        newPos[rb * 3 + 2] = bz;
      }
      let rc = remap[c];
      if (rc === -1) {
        rc = outV++;
        remap[c] = rc;
        newPos[rc * 3] = cx;
        newPos[rc * 3 + 1] = cy;
        newPos[rc * 3 + 2] = cz;
      }

      const tOff = outT * 3;
      newIdx[tOff] = ra;
      newIdx[tOff + 1] = rb;
      newIdx[tOff + 2] = rc;
      newCol[tOff] = triColors[t * 3];
      newCol[tOff + 1] = triColors[t * 3 + 1];
      newCol[tOff + 2] = triColors[t * 3 + 2];
      outT++;
    }

    return {
      positions: newPos.slice(0, outV * 3),
      indices: newIdx.slice(0, outT * 3),
      triColors: newCol.slice(0, outT * 3)
    };
  },

  _clusterVerticesSpatial(positions, indices, triColors, cellSize, mode = 'first') {
    const vCount = Math.floor(positions.length / 3);
    const triCount = Math.floor(indices.length / 3);
    if (vCount < 3 || triCount < 1) {
      return { positions: new Float32Array(0), indices: new Uint32Array(0), triColors: new Float32Array(0) };
    }

    const invCell = 1 / Math.max(1e-6, cellSize);
    const cap = this._nextPow2(Math.max(16, Math.ceil(vCount * 1.65)));
    const mask = cap - 1;
    const keyX = new Int32Array(cap);
    const keyY = new Int32Array(cap);
    const keyZ = new Int32Array(cap);
    const cellId = new Int32Array(cap);
    cellId.fill(-1);

    const oldToNew = new Uint32Array(vCount);
    const sumPos = new Float32Array(vCount * 3);
    const isAvg = mode === 'average';
    const vCounts = isAvg ? new Uint32Array(vCount) : null;
    let uniqueCount = 0;

    for (let i = 0; i < vCount; i++) {
      const mx = positions[i * 3];
      const my = positions[i * 3 + 1];
      const mz = positions[i * 3 + 2];
      const gx = Math.round(mx * invCell) | 0;
      const gy = Math.round(my * invCell) | 0;
      const gz = Math.round(mz * invCell) | 0;

      let h = ((Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663) ^ Math.imul(gz, 83492791)) >>> 0) & mask;
      let cid;
      while (true) {
        const existing = cellId[h];
        if (existing === -1) {
          cid = uniqueCount++;
          cellId[h] = cid;
          keyX[h] = gx;
          keyY[h] = gy;
          keyZ[h] = gz;
          sumPos[cid * 3] = mx;
          sumPos[cid * 3 + 1] = my;
          sumPos[cid * 3 + 2] = mz;
          if (isAvg) vCounts[cid] = 1;
          break;
        }
        if (keyX[h] === gx && keyY[h] === gy && keyZ[h] === gz) {
          cid = existing;
          if (isAvg) {
            sumPos[cid * 3] += mx;
            sumPos[cid * 3 + 1] += my;
            sumPos[cid * 3 + 2] += mz;
            vCounts[cid]++;
          }
          break;
        }
        h = (h + 1) & mask;
      }
      oldToNew[i] = cid;
    }

    if (isAvg) {
      for (let c = 0; c < uniqueCount; c++) {
        const cnt = vCounts[c];
        if (cnt > 1) {
          const inv = 1 / cnt;
          sumPos[c * 3] *= inv;
          sumPos[c * 3 + 1] *= inv;
          sumPos[c * 3 + 2] *= inv;
        }
      }
    }

    const remappedIdx = new Uint32Array(triCount * 3);
    for (let i = 0; i < triCount * 3; i++) {
      remappedIdx[i] = oldToNew[indices[i]];
    }

    return this._compactMesh(sumPos.subarray(0, uniqueCount * 3), remappedIdx, triColors);
  },

  decimateMeshSpatial(geom, maxTriangles = this.DEFAULT_MAX_TRIANGLES) {
    if (!geom || !geom.positions || !geom.indices) return geom;
    const limit = Number(maxTriangles);
    if (!Number.isFinite(limit) || limit <= 0) return geom;
    let cur = geom;
    let triCount = Math.floor(cur.indices.length / 3);
    if (triCount <= limit) return cur;

    const b = this.computeBounds(cur.positions);
    const areaProxy = Math.max(1e-3, b.sizeX * b.sizeY + 0.5 * (b.sizeX + b.sizeY) * b.sizeZ);
    let cellMm = Math.max(0.05, Math.sqrt(areaProxy / (limit * 0.55)));

    for (let attempt = 0; attempt < 4; attempt++) {
      const next = this._clusterVerticesSpatial(cur.positions, cur.indices, cur.triColors, cellMm, 'average');
      if (next.indices.length >= 9) {
        cur = next;
      }
      triCount = Math.floor(cur.indices.length / 3);
      if (triCount <= limit * 1.15) break;
      cellMm *= Math.max(1.18, Math.sqrt(triCount / limit) * 1.08);
    }

    return cur;
  },

  preparePrintGeometry(rawMesh, opts = {}) {
    if (!rawMesh || !rawMesh.positions || !rawMesh.indices) return null;
    const maxDimensionMm = Math.max(20, Math.min(500, Number(opts.maxDimensionMm) || 220));
    const zExaggeration = Math.max(0.25, Math.min(5.0, Number(opts.zExaggeration) || 1.0));
    const alreadyZUp = Boolean(rawMesh.alreadyZUp || opts.alreadyZUp);
    const maxTriangles = opts.maxTriangles !== undefined ? Number(opts.maxTriangles) : this.DEFAULT_MAX_TRIANGLES;

    const srcPos = rawMesh.positions;
    const vCount = Math.floor(srcPos.length / 3);
    const originalTriCount = Math.floor(rawMesh.indices.length / 3);
    const mmPos = new Float32Array(vCount * 3);

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;

    for (let i = 0; i < vCount; i++) {
      const sx = srcPos[i * 3];
      const sy = srcPos[i * 3 + 1];
      const sz = srcPos[i * 3 + 2];
      // Three.js Y-up -> 3D Print Z-up: (x, y, z) -> (x, -z, y)
      const px = sx;
      const py = alreadyZUp ? sy : -sz;
      const pz = alreadyZUp ? sz : sy;
      mmPos[i * 3] = px;
      mmPos[i * 3 + 1] = py;
      mmPos[i * 3 + 2] = pz;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }

    const spanX = Math.max(1e-6, maxX - minX);
    const spanY = Math.max(1e-6, maxY - minY);
    const xyScale = maxDimensionMm / Math.max(spanX, spanY);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;

    for (let i = 0; i < vCount; i++) {
      mmPos[i * 3] = (mmPos[i * 3] - cx) * xyScale;
      mmPos[i * 3 + 1] = (mmPos[i * 3 + 1] - cy) * xyScale;
      mmPos[i * 3 + 2] = (mmPos[i * 3 + 2] - minZ) * xyScale * zExaggeration;
    }

    let working = {
      positions: mmPos,
      indices: rawMesh.indices,
      triColors: rawMesh.triColors
    };

    // Apply bounding-box crop BEFORE spatial decimation so cropped buildings preserve full detail
    if (opts.crop) {
      working = this.cropMeshBounds(working, opts.crop);
    }

    const curTriCount = Math.floor(working.indices.length / 3);
    let result;
    if (Number.isFinite(maxTriangles) && maxTriangles > 0 && curTriCount > maxTriangles) {
      result = this.decimateMeshSpatial(working, maxTriangles);
    } else {
      // Exact 0.01 mm vertex welding via zero-GC spatial hash table
      result = this._clusterVerticesSpatial(working.positions, working.indices, working.triColors, 0.01, 'first');
    }

    result.originalTriCount = originalTriCount;
    return result;
  },

  computeBounds(positions) {
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    const n = Math.floor(positions.length / 3);
    for (let i = 0; i < n; i++) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (!Number.isFinite(minX)) {
      return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0, sizeX: 0, sizeY: 0, sizeZ: 0 };
    }
    return {
      minX, maxX, minY, maxY, minZ, maxZ,
      sizeX: maxX - minX,
      sizeY: maxY - minY,
      sizeZ: maxZ - minZ
    };
  },

  cropMeshBounds(geom, crop = {}) {
    if (!geom || !geom.positions || !geom.indices) return geom;
    const xMinPct = Math.max(0, Math.min(95, Number(crop.xMinPct ?? 0)));
    const xMaxPct = Math.max(xMinPct + 5, Math.min(100, Number(crop.xMaxPct ?? 100)));
    const yMinPct = Math.max(0, Math.min(95, Number(crop.yMinPct ?? 0)));
    const yMaxPct = Math.max(yMinPct + 5, Math.min(100, Number(crop.yMaxPct ?? 100)));
    const zMinPct = Math.max(0, Math.min(90, Number(crop.zMinPct ?? 0)));
    const zMaxPct = Math.max(zMinPct + 5, Math.min(100, Number(crop.zMaxPct ?? 100)));

    if (xMinPct === 0 && xMaxPct === 100 && yMinPct === 0 && yMaxPct === 100 && zMinPct === 0 && zMaxPct === 100) {
      return geom;
    }

    const b = this.computeBounds(geom.positions);
    const xLo = b.minX + b.sizeX * (xMinPct / 100);
    const xHi = b.minX + b.sizeX * (xMaxPct / 100);
    const yLo = b.minY + b.sizeY * (yMinPct / 100);
    const yHi = b.minY + b.sizeY * (yMaxPct / 100);
    const zLo = b.minZ + b.sizeZ * (zMinPct / 100);
    const zHi = b.minZ + b.sizeZ * (zMaxPct / 100);

    const pos = new Float32Array(geom.positions);
    // Clamp ground cut vertices cleanly to zLo so the base is crisp and flat
    const vCount = Math.floor(pos.length / 3);
    if (zMinPct > 0) {
      for (let i = 0; i < vCount; i++) {
        if (pos[i * 3 + 2] < zLo) pos[i * 3 + 2] = zLo;
      }
    }
    if (zMaxPct < 100) {
      for (let i = 0; i < vCount; i++) {
        if (pos[i * 3 + 2] > zHi) pos[i * 3 + 2] = zHi;
      }
    }

    const triCount = Math.floor(geom.indices.length / 3);
    const keepIdx = new Uint32Array(triCount * 3);
    const keepCol = new Float32Array(triCount * 3);
    let keepCount = 0;
    for (let t = 0; t < triCount; t++) {
      const a = geom.indices[t * 3];
      const bIdx = geom.indices[t * 3 + 1];
      const c = geom.indices[t * 3 + 2];
      const cx = (pos[a * 3] + pos[bIdx * 3] + pos[c * 3]) / 3;
      const cy = (pos[a * 3 + 1] + pos[bIdx * 3 + 1] + pos[c * 3 + 1]) / 3;
      if (cx < xLo || cx > xHi || cy < yLo || cy > yHi) continue;
      const kOff = keepCount * 3;
      keepIdx[kOff] = a;
      keepIdx[kOff + 1] = bIdx;
      keepIdx[kOff + 2] = c;
      keepCol[kOff] = geom.triColors[t * 3];
      keepCol[kOff + 1] = geom.triColors[t * 3 + 1];
      keepCol[kOff + 2] = geom.triColors[t * 3 + 2];
      keepCount++;
    }

    if (keepCount < 1) return geom;
    const compacted = this._compactMesh(pos, keepIdx.subarray(0, keepCount * 3), keepCol.subarray(0, keepCount * 3));
    // Re-center XY and re-zero Z
    const nb = this.computeBounds(compacted.positions);
    const ncx = (nb.minX + nb.maxX) * 0.5;
    const ncy = (nb.minY + nb.maxY) * 0.5;
    for (let i = 0; i < compacted.positions.length; i += 3) {
      compacted.positions[i] -= ncx;
      compacted.positions[i + 1] -= ncy;
      compacted.positions[i + 2] -= nb.minZ;
    }
    return compacted;
  },

  // ---------------------------------------------------------------------------
  // 4. Clean & Repair Toolkit (Debris Filter, Taubin Smooth, Hole Fill)
  // ---------------------------------------------------------------------------

  removeFloatingIslands(geom, minIslandRatio = 0.05) {
    if (!geom || !geom.indices || geom.indices.length < 9) return geom;
    const vCount = Math.floor(geom.positions.length / 3);
    const triCount = Math.floor(geom.indices.length / 3);

    // Build flat CSR vertex -> triangles adjacency (zero JS array-of-arrays)
    const vCounts = new Int32Array(vCount);
    for (let i = 0; i < triCount * 3; i++) {
      vCounts[geom.indices[i]]++;
    }
    const vOffsets = new Int32Array(vCount + 1);
    for (let v = 0; v < vCount; v++) {
      vOffsets[v + 1] = vOffsets[v] + vCounts[v];
    }
    const vTris = new Int32Array(triCount * 3);
    const vCursor = new Int32Array(vOffsets.subarray(0, vCount));
    for (let t = 0; t < triCount; t++) {
      const a = geom.indices[t * 3];
      const b = geom.indices[t * 3 + 1];
      const c = geom.indices[t * 3 + 2];
      vTris[vCursor[a]++] = t;
      vTris[vCursor[b]++] = t;
      vTris[vCursor[c]++] = t;
    }

    const compId = new Int32Array(triCount);
    compId.fill(-1);
    const compSizes = [];
    const queue = new Int32Array(triCount);

    for (let start = 0; start < triCount; start++) {
      if (compId[start] !== -1) continue;
      const cid = compSizes.length;
      let head = 0, tail = 0;
      queue[tail++] = start;
      compId[start] = cid;
      while (head < tail) {
        const cur = queue[head++];
        const base = cur * 3;
        for (let k = 0; k < 3; k++) {
          const v = geom.indices[base + k];
          const s = vOffsets[v];
          const e = vOffsets[v + 1];
          for (let j = s; j < e; j++) {
            const nb = vTris[j];
            if (compId[nb] === -1) {
              compId[nb] = cid;
              queue[tail++] = nb;
            }
          }
        }
      }
      compSizes.push(tail);
    }

    if (compSizes.length <= 1) return geom;
    let maxSize = 0;
    for (let i = 0; i < compSizes.length; i++) {
      if (compSizes[i] > maxSize) maxSize = compSizes[i];
    }
    const threshold = Math.max(3, Math.floor(maxSize * Math.max(0.01, Math.min(0.99, minIslandRatio))));
    const keepIdx = new Uint32Array(triCount * 3);
    const keepCol = new Float32Array(triCount * 3);
    let keepCount = 0;
    for (let t = 0; t < triCount; t++) {
      if (compSizes[compId[t]] >= threshold) {
        const kOff = keepCount * 3;
        keepIdx[kOff] = geom.indices[t * 3];
        keepIdx[kOff + 1] = geom.indices[t * 3 + 1];
        keepIdx[kOff + 2] = geom.indices[t * 3 + 2];
        keepCol[kOff] = geom.triColors[t * 3];
        keepCol[kOff + 1] = geom.triColors[t * 3 + 1];
        keepCol[kOff + 2] = geom.triColors[t * 3 + 2];
        keepCount++;
      }
    }
    if (keepCount < 1 || keepCount === triCount) return geom;
    return this._compactMesh(geom.positions, keepIdx.subarray(0, keepCount * 3), keepCol.subarray(0, keepCount * 3));
  },

  smoothMeshTaubin(geom, opts = {}) {
    const iterations = Math.max(0, Math.min(10, Math.floor(Number(opts.iterations) || 0)));
    if (!geom || iterations === 0) return geom;
    const lambda = typeof opts.lambda === 'number' ? opts.lambda : 0.45;
    const mu = typeof opts.mu === 'number' ? opts.mu : -0.48;
    const preserveSharpDeg = typeof opts.preserveSharpDeg === 'number' ? opts.preserveSharpDeg : 42;
    const cosThreshold = Math.cos((preserveSharpDeg * Math.PI) / 180);

    const vCount = Math.floor(geom.positions.length / 3);
    const triCount = Math.floor(geom.indices.length / 3);
    const pos = new Float32Array(geom.positions);
    const triNormals = new Float32Array(triCount * 3);

    for (let t = 0; t < triCount; t++) {
      const a = geom.indices[t * 3];
      const b = geom.indices[t * 3 + 1];
      const c = geom.indices[t * 3 + 2];
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
      const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz) || 1;
      triNormals[t * 3] = nx / len;
      triNormals[t * 3 + 1] = ny / len;
      triNormals[t * 3 + 2] = nz / len;
    }

    // Flat undirected edge hash table (zero Maps, zero Sets, zero strings)
    const edgeTable = this._buildUndirectedEdgeTable(geom.indices, triCount);
    const { cap, keyU, keyV, tri0, tri1, count } = edgeTable;
    const pinned = new Uint8Array(vCount);
    const deg = new Uint16Array(vCount);

    for (let s = 0; s < cap; s++) {
      const u = keyU[s];
      if (u === -1) continue;
      const v = keyV[s];
      if (deg[u] < 65535) deg[u]++;
      if (deg[v] < 65535) deg[v]++;

      if (count[s] !== 2) {
        // Boundary or non-manifold edge: pin to preserve clean perimeter
        pinned[u] = 1;
        pinned[v] = 1;
      } else {
        const t0 = tri0[s] * 3;
        const t1 = tri1[s] * 3;
        const dot = triNormals[t0] * triNormals[t1] + triNormals[t0 + 1] * triNormals[t1 + 1] + triNormals[t0 + 2] * triNormals[t1 + 2];
        if (dot < cosThreshold) {
          // Sharp roof ridge or wall corner: preserve crisp edge
          pinned[u] = 1;
          pinned[v] = 1;
        }
      }
    }

    const sumPos = new Float32Array(vCount * 3);
    const step = (factor) => {
      sumPos.fill(0);
      for (let s = 0; s < cap; s++) {
        const u = keyU[s];
        if (u === -1) continue;
        const v = keyV[s];
        const u3 = u * 3;
        const v3 = v * 3;
        if (!pinned[u]) {
          sumPos[u3] += pos[v3];
          sumPos[u3 + 1] += pos[v3 + 1];
          sumPos[u3 + 2] += pos[v3 + 2];
        }
        if (!pinned[v]) {
          sumPos[v3] += pos[u3];
          sumPos[v3 + 1] += pos[u3 + 1];
          sumPos[v3 + 2] += pos[u3 + 2];
        }
      }
      for (let i = 0; i < vCount; i++) {
        if (pinned[i] || deg[i] === 0) continue;
        const inv = 1 / deg[i];
        const i3 = i * 3;
        pos[i3] += factor * (sumPos[i3] * inv - pos[i3]);
        pos[i3 + 1] += factor * (sumPos[i3 + 1] * inv - pos[i3 + 1]);
        pos[i3 + 2] += factor * (sumPos[i3 + 2] * inv - pos[i3 + 2]);
      }
    };

    for (let it = 0; it < iterations; it++) {
      step(lambda);
      step(mu);
    }

    return {
      positions: pos,
      indices: new Uint32Array(geom.indices),
      triColors: new Float32Array(geom.triColors)
    };
  },

  fillSmallHoles(geom, maxLoopEdges = 24) {
    if (!geom || !geom.indices || geom.indices.length < 9) return geom;
    const triCount = Math.floor(geom.indices.length / 3);
    const halfEdges = this._buildDirectedEdgeTable(geom.indices, triCount);
    const { cap, keyA, keyB, tri } = halfEdges;

    // Collect only open directed boundary edges (tiny subset of total edges)
    const nextMap = new Map();
    const edgeTriMap = new Map();
    for (let s = 0; s < cap; s++) {
      const a = keyA[s];
      if (a === -1) continue;
      const b = keyB[s];
      if (this._findDirectedEdgeSlot(halfEdges, b, a) === -1) {
        let arr = nextMap.get(a);
        if (!arr) { arr = []; nextMap.set(a, arr); }
        arr.push(b);
        edgeTriMap.set(`${a}_${b}`, tri[s]);
      }
    }

    if (nextMap.size === 0) return geom;

    const visitedEdges = new Set();
    const loops = [];

    nextMap.forEach((targets, startV) => {
      for (let ti = 0; ti < targets.length; ti++) {
        const firstNext = targets[ti];
        const firstKey = `${startV}_${firstNext}`;
        if (visitedEdges.has(firstKey)) continue;

        const loop = [startV];
        let cur = firstNext;
        visitedEdges.add(firstKey);
        let guard = 0;
        let closed = false;
        while (guard++ < 5000) {
          if (cur === startV) {
            closed = true;
            break;
          }
          loop.push(cur);
          const nbs = nextMap.get(cur);
          if (!nbs || nbs.length === 0) break;
          let picked = -1;
          for (let k = 0; k < nbs.length; k++) {
            const ek = `${cur}_${nbs[k]}`;
            if (!visitedEdges.has(ek)) {
              picked = nbs[k];
              visitedEdges.add(ek);
              break;
            }
          }
          if (picked === -1) break;
          cur = picked;
        }
        if (closed && loop.length >= 3) {
          // Compute loop perimeter length so we never fill the outer perimeter boundary
          let perim = 0;
          for (let i = 0; i < loop.length; i++) {
            const u = loop[i] * 3;
            const v = loop[(i + 1) % loop.length] * 3;
            perim += Math.hypot(
              geom.positions[v] - geom.positions[u],
              geom.positions[v + 1] - geom.positions[u + 1],
              geom.positions[v + 2] - geom.positions[u + 2]
            );
          }
          loops.push({ verts: loop, perim });
        }
      }
    });

    if (loops.length <= 1) return geom; // Only the outer perimeter exists
    let maxPerimIdx = 0;
    for (let i = 1; i < loops.length; i++) {
      if (loops[i].perim > loops[maxPerimIdx].perim) maxPerimIdx = i;
    }

    const baseVCount = Math.floor(geom.positions.length / 3);
    const addedPos = [];
    const addedIdx = [];
    const addedCol = [];
    let patchedCount = 0;

    for (let li = 0; li < loops.length; li++) {
      if (li === maxPerimIdx) continue;
      const loop = loops[li].verts;
      if (loop.length < 3 || loop.length > maxLoopEdges) continue;

      let cx = 0, cy = 0, cz = 0;
      let cr = 0, cg = 0, cb = 0, cCount = 0;
      for (let i = 0; i < loop.length; i++) {
        const vi = loop[i];
        cx += geom.positions[vi * 3];
        cy += geom.positions[vi * 3 + 1];
        cz += geom.positions[vi * 3 + 2];
        const nextV = loop[(i + 1) % loop.length];
        const triIdx = edgeTriMap.get(`${vi}_${nextV}`);
        if (triIdx !== undefined) {
          cr += geom.triColors[triIdx * 3];
          cg += geom.triColors[triIdx * 3 + 1];
          cb += geom.triColors[triIdx * 3 + 2];
          cCount++;
        }
      }
      const centerIdx = baseVCount + (addedPos.length / 3);
      addedPos.push(cx / loop.length, cy / loop.length, cz / loop.length);
      const r = cCount > 0 ? cr / cCount : 0.7;
      const g = cCount > 0 ? cg / cCount : 0.7;
      const b = cCount > 0 ? cb / cCount : 0.7;

      // Stitch fan with opposite half-edge direction (nextV -> vi) to match manifold winding
      for (let i = 0; i < loop.length; i++) {
        const vi = loop[i];
        const nextV = loop[(i + 1) % loop.length];
        addedIdx.push(nextV, vi, centerIdx);
        addedCol.push(r, g, b);
      }
      patchedCount++;
    }

    if (patchedCount === 0) return geom;
    const outPos = new Float32Array(geom.positions.length + addedPos.length);
    outPos.set(geom.positions, 0);
    outPos.set(addedPos, geom.positions.length);

    const outIdx = new Uint32Array(geom.indices.length + addedIdx.length);
    outIdx.set(geom.indices, 0);
    outIdx.set(addedIdx, geom.indices.length);

    const outCol = new Float32Array(geom.triColors.length + addedCol.length);
    outCol.set(geom.triColors, 0);
    outCol.set(addedCol, geom.triColors.length);

    return {
      positions: outPos,
      indices: outIdx,
      triColors: outCol
    };
  },

  // ---------------------------------------------------------------------------
  // 5. Watertight Solidification (Open 2.5D Shell -> Closed Plinth Solid)
  // ---------------------------------------------------------------------------

  inspectWatertight(indices) {
    const triCount = Math.floor(indices.length / 3);
    if (triCount < 1) return { isWatertight: false, openEdgeCount: 0, triangleCount: 0 };
    const halfEdges = this._buildDirectedEdgeTable(indices, triCount);
    const { cap, keyA, keyB, count } = halfEdges;
    let openEdgeCount = 0;
    for (let s = 0; s < cap; s++) {
      const a = keyA[s];
      if (a === -1) continue;
      const b = keyB[s];
      const c = count[s];
      const twinSlot = this._findDirectedEdgeSlot(halfEdges, b, a);
      const twinCount = twinSlot !== -1 ? count[twinSlot] : 0;
      if (c !== twinCount) {
        openEdgeCount += Math.abs(c - twinCount);
      }
    }
    return { isWatertight: openEdgeCount === 0 && triCount >= 4, openEdgeCount, triangleCount: triCount };
  },

  solidifyHeightfieldMesh(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices) return null;
    const baseThicknessMm = Math.max(1.0, Math.min(40.0, Number(opts.baseThicknessMm) || 4.0));
    const solidify = opts.solidify !== false;

    const topVCount = Math.floor(geom.positions.length / 3);
    const topTriCount = Math.floor(geom.indices.length / 3);

    // Ensure open 2.5D top surface has outward (+Z) winding before building skirt/bottom cap
    let sumNz = 0;
    for (let t = 0; t < topTriCount; t++) {
      const ia = geom.indices[t * 3] * 3;
      const ib = geom.indices[t * 3 + 1] * 3;
      const ic = geom.indices[t * 3 + 2] * 3;
      const ax = geom.positions[ia], ay = geom.positions[ia + 1];
      const bx = geom.positions[ib], by = geom.positions[ib + 1];
      const cx = geom.positions[ic], cy = geom.positions[ic + 1];
      sumNz += (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    }
    const topIndices = new Uint32Array(geom.indices);
    if (sumNz < 0) {
      for (let t = 0; t < topTriCount; t++) {
        const tmp = topIndices[t * 3 + 1];
        topIndices[t * 3 + 1] = topIndices[t * 3 + 2];
        topIndices[t * 3 + 2] = tmp;
      }
    }

    // Find open boundary directed edges (a -> b) lacking twin (b -> a) via flat hash table
    const halfEdges = this._buildDirectedEdgeTable(topIndices, topTriCount);
    const { cap, keyA, keyB, tri } = halfEdges;
    const boundaryEdges = [];
    for (let s = 0; s < cap; s++) {
      const a = keyA[s];
      if (a === -1) continue;
      const b = keyB[s];
      if (this._findDirectedEdgeSlot(halfEdges, b, a) === -1) {
        boundaryEdges.push({ a, b, triIdx: tri[s] });
      }
    }

    // If mesh is already watertight or solidification disabled, sit at Z=0 as-is
    if (!solidify || boundaryEdges.length === 0) {
      const pos = new Float32Array(geom.positions);
      const b = this.computeBounds(pos);
      for (let i = 0; i < pos.length; i += 3) pos[i + 2] -= b.minZ;
      const check = this.inspectWatertight(geom.indices);
      const dims = this.computeBounds(pos);
      return {
        positions: pos,
        indices: new Uint32Array(geom.indices),
        triColors: new Float32Array(geom.triColors),
        triRole: new Uint8Array(topTriCount), // 0 = top surface, 1 = skirt, 2 = bottom cap
        topTriCount,
        topVCount,
        skirtSourceTri: new Int32Array(0),
        isWatertight: check.isWatertight,
        openEdgeCount: check.openEdgeCount,
        dimensionsMm: { x: dims.sizeX, y: dims.sizeY, z: dims.sizeZ }
      };
    }

    // Build closed solid:
    // 1. Top vertices [0 .. topVCount-1] shifted by +baseThicknessMm
    // 2. Bottom vertices [topVCount .. 2*topVCount-1] projected to Z = 0
    // 3. Top triangles (unchanged winding, +Z normal)
    // 4. Bottom triangles (reversed winding, -Z normal)
    // 5. Vertical perimeter skirt quads (2 outward-wound triangles per boundary edge)
    const b0 = this.computeBounds(geom.positions);
    const outPos = new Float32Array(topVCount * 2 * 3);
    for (let i = 0; i < topVCount; i++) {
      const x = geom.positions[i * 3];
      const y = geom.positions[i * 3 + 1];
      const z = (geom.positions[i * 3 + 2] - b0.minZ) + baseThicknessMm;
      outPos[i * 3] = x;
      outPos[i * 3 + 1] = y;
      outPos[i * 3 + 2] = z;

      const bi = (topVCount + i) * 3;
      outPos[bi] = x;
      outPos[bi + 1] = y;
      outPos[bi + 2] = 0;
    }

    const totalTris = topTriCount * 2 + boundaryEdges.length * 2;
    const outIdx = new Uint32Array(totalTris * 3);
    const outCol = new Float32Array(totalTris * 3);
    const triRole = new Uint8Array(totalTris);
    const skirtSourceTri = new Int32Array(boundaryEdges.length * 2);

    // Top triangles (guaranteed +Z outward winding)
    outIdx.set(topIndices, 0);
    outCol.set(geom.triColors, 0);

    // Bottom cap triangles (reversed winding: a_bot, c_bot, b_bot)
    let triCursor = topTriCount;
    for (let t = 0; t < topTriCount; t++) {
      const a = topIndices[t * 3] + topVCount;
      const b = topIndices[t * 3 + 1] + topVCount;
      const c = topIndices[t * 3 + 2] + topVCount;
      outIdx[triCursor * 3] = a;
      outIdx[triCursor * 3 + 1] = c;
      outIdx[triCursor * 3 + 2] = b;
      outCol[triCursor * 3] = geom.triColors[t * 3];
      outCol[triCursor * 3 + 1] = geom.triColors[t * 3 + 1];
      outCol[triCursor * 3 + 2] = geom.triColors[t * 3 + 2];
      triRole[triCursor] = 2; // bottom cap
      triCursor++;
    }

    // Perimeter skirt quads: (a, a_bot, b) and (b, a_bot, b_bot)
    let skirtIdx = 0;
    for (let e = 0; e < boundaryEdges.length; e++) {
      const { a, b, triIdx } = boundaryEdges[e];
      const aBot = a + topVCount;
      const bBot = b + topVCount;
      const r = geom.triColors[triIdx * 3];
      const g = geom.triColors[triIdx * 3 + 1];
      const bl = geom.triColors[triIdx * 3 + 2];

      outIdx[triCursor * 3] = a;
      outIdx[triCursor * 3 + 1] = aBot;
      outIdx[triCursor * 3 + 2] = b;
      outCol[triCursor * 3] = r;
      outCol[triCursor * 3 + 1] = g;
      outCol[triCursor * 3 + 2] = bl;
      triRole[triCursor] = 1; // skirt
      skirtSourceTri[skirtIdx++] = triIdx;
      triCursor++;

      outIdx[triCursor * 3] = b;
      outIdx[triCursor * 3 + 1] = aBot;
      outIdx[triCursor * 3 + 2] = bBot;
      outCol[triCursor * 3] = r;
      outCol[triCursor * 3 + 1] = g;
      outCol[triCursor * 3 + 2] = bl;
      triRole[triCursor] = 1; // skirt
      skirtSourceTri[skirtIdx++] = triIdx;
      triCursor++;
    }

    const check = this.inspectWatertight(outIdx);
    const dims = this.computeBounds(outPos);

    return {
      positions: outPos,
      indices: outIdx,
      triColors: outCol,
      triRole,
      topTriCount,
      topVCount,
      skirtSourceTri,
      isWatertight: check.isWatertight,
      openEdgeCount: check.openEdgeCount,
      dimensionsMm: { x: dims.sizeX, y: dims.sizeY, z: dims.sizeZ }
    };
  },

  // ---------------------------------------------------------------------------
  // 6. 4-Color Perceptual Quantization (CIELAB K-Means++, Custom, Elevation, Smart)
  // ---------------------------------------------------------------------------

  quantizeTrianglesTo4Colors(solidMesh, opts = {}) {
    if (!solidMesh || !solidMesh.indices) return null;
    const mode = opts.colorMode || 'auto'; // 'auto' | 'custom' | 'elevation' | 'smart_surface'
    const baseColorMode = opts.baseColorMode || 'slot0'; // 'slot0' | 'match'
    const smoothPasses = Math.max(0, Math.min(3, Number(opts.islandCleanup ? 1 : 0)));
    const triCount = Math.floor(solidMesh.indices.length / 3);
    const topCount = Math.min(triCount, solidMesh.topTriCount || triCount);

    let palette = Array.isArray(opts.customPalette) && opts.customPalette.length === 4
      ? opts.customPalette.slice()
      : this.DEFAULT_PALETTE.slice();
    const slotIds = new Uint8Array(triCount);

    if (mode === 'elevation') {
      // 4 horizontal Z-height layers (minimum purge waste: only 3 swaps!)
      let minZ = Infinity, maxZ = -Infinity;
      for (let t = 0; t < topCount; t++) {
        const a = solidMesh.indices[t * 3] * 3 + 2;
        const b = solidMesh.indices[t * 3 + 1] * 3 + 2;
        const c = solidMesh.indices[t * 3 + 2] * 3 + 2;
        const cz = (solidMesh.positions[a] + solidMesh.positions[b] + solidMesh.positions[c]) / 3;
        if (cz < minZ) minZ = cz;
        if (cz > maxZ) maxZ = cz;
      }
      const span = Math.max(1e-6, maxZ - minZ);
      for (let t = 0; t < topCount; t++) {
        const a = solidMesh.indices[t * 3] * 3 + 2;
        const b = solidMesh.indices[t * 3 + 1] * 3 + 2;
        const c = solidMesh.indices[t * 3 + 2] * 3 + 2;
        const cz = (solidMesh.positions[a] + solidMesh.positions[b] + solidMesh.positions[c]) / 3;
        const norm = (cz - minZ) / span;
        slotIds[t] = norm < 0.25 ? 0 : (norm < 0.50 ? 1 : (norm < 0.75 ? 2 : 3));
      }
      if (!opts.preservePalette) {
        palette = ['#4d7c0f', '#d6d3d1', '#b45309', '#f8fafc'];
      }
    } else if (mode === 'smart_surface') {
      // Architectural split: Slot 0 = Ground, Slot 1 = Vertical Walls, Slot 2 = Sloped Roof, Slot 3 = Upper Peak/Trim
      let minZ = Infinity, maxZ = -Infinity;
      for (let t = 0; t < topCount; t++) {
        const a = solidMesh.indices[t * 3] * 3 + 2;
        const b = solidMesh.indices[t * 3 + 1] * 3 + 2;
        const c = solidMesh.indices[t * 3 + 2] * 3 + 2;
        const cz = (solidMesh.positions[a] + solidMesh.positions[b] + solidMesh.positions[c]) / 3;
        if (cz < minZ) minZ = cz;
        if (cz > maxZ) maxZ = cz;
      }
      const span = Math.max(1e-6, maxZ - minZ);
      for (let t = 0; t < topCount; t++) {
        const ia = solidMesh.indices[t * 3] * 3;
        const ib = solidMesh.indices[t * 3 + 1] * 3;
        const ic = solidMesh.indices[t * 3 + 2] * 3;
        const ax = solidMesh.positions[ia], ay = solidMesh.positions[ia + 1], az = solidMesh.positions[ia + 2];
        const bx = solidMesh.positions[ib], by = solidMesh.positions[ib + 1], bz = solidMesh.positions[ib + 2];
        const cx = solidMesh.positions[ic], cy = solidMesh.positions[ic + 1], cz = solidMesh.positions[ic + 2];
        const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const len = Math.hypot(nx, ny, nz) || 1;
        const absNz = Math.abs(nz / len);
        const normZ = ((az + bz + cz) / 3 - minZ) / span;

        if (normZ < 0.14 && absNz > 0.65) {
          slotIds[t] = 0; // Ground / lawn
        } else if (absNz < 0.55) {
          slotIds[t] = 1; // Vertical walls
        } else if (normZ > 0.78) {
          slotIds[t] = 3; // Upper roof peak / trim
        } else {
          slotIds[t] = 2; // Main sloped roof
        }
      }
      if (!opts.preservePalette) {
        palette = ['#4d7c0f', '#e5e7eb', '#92400e', '#334155'];
      }
    } else if (mode === 'custom') {
      // Match every top triangle to nearest user-selected filament spool in CIELAB
      const palLabs = palette.map(hex => {
        const rgb = this.hexToRgb(hex);
        return this.rgbToLab(rgb[0], rgb[1], rgb[2]);
      });
      for (let t = 0; t < topCount; t++) {
        const lab = this.rgbToLab(solidMesh.triColors[t * 3], solidMesh.triColors[t * 3 + 1], solidMesh.triColors[t * 3 + 2]);
        let best = 0, bestD = Infinity;
        for (let k = 0; k < 4; k++) {
          const d = this.labDistSq(lab, palLabs[k]);
          if (d < bestD) { bestD = d; best = k; }
        }
        slotIds[t] = best;
      }
    } else {
      // 'auto': Deterministic CIELAB K-Means++ (k = 4) over top surface triangles
      const maxSamples = 6000;
      const stride = Math.max(1, Math.floor(topCount / maxSamples));
      const samplesLab = [];
      const samplesRgb = [];
      for (let t = 0; t < topCount; t += stride) {
        const r = solidMesh.triColors[t * 3];
        const g = solidMesh.triColors[t * 3 + 1];
        const b = solidMesh.triColors[t * 3 + 2];
        samplesRgb.push([r, g, b]);
        samplesLab.push(this.rgbToLab(r, g, b));
      }

      if (samplesLab.length >= 4) {
        // Deterministic farthest-point K-Means++ initialization
        const centroids = [samplesLab[0].slice()];
        for (let c = 1; c < 4; c++) {
          let bestIdx = 0;
          let maxMinDist = -1;
          for (let i = 0; i < samplesLab.length; i++) {
            let minD = Infinity;
            for (let k = 0; k < centroids.length; k++) {
              const d = this.labDistSq(samplesLab[i], centroids[k]);
              if (d < minD) minD = d;
            }
            if (minD > maxMinDist) {
              maxMinDist = minD;
              bestIdx = i;
            }
          }
          centroids.push(samplesLab[bestIdx].slice());
        }

        const assign = new Uint8Array(samplesLab.length);
        for (let iter = 0; iter < 12; iter++) {
          const sums = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
          const counts = [0, 0, 0, 0];
          for (let i = 0; i < samplesLab.length; i++) {
            let best = 0, bestD = Infinity;
            for (let k = 0; k < 4; k++) {
              const d = this.labDistSq(samplesLab[i], centroids[k]);
              if (d < bestD) { bestD = d; best = k; }
            }
            assign[i] = best;
            sums[best][0] += samplesLab[i][0];
            sums[best][1] += samplesLab[i][1];
            sums[best][2] += samplesLab[i][2];
            counts[best]++;
          }
          for (let k = 0; k < 4; k++) {
            if (counts[k] > 0) {
              centroids[k][0] = sums[k][0] / counts[k];
              centroids[k][1] = sums[k][1] / counts[k];
              centroids[k][2] = sums[k][2] / counts[k];
            }
          }
        }

        // Compute average sRGB per cluster and sort by descending count (largest area = Slot 1)
        const rgbSums = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
        const rgbCounts = [0, 0, 0, 0];
        for (let i = 0; i < samplesLab.length; i++) {
          const k = assign[i];
          rgbSums[k][0] += samplesRgb[i][0];
          rgbSums[k][1] += samplesRgb[i][1];
          rgbSums[k][2] += samplesRgb[i][2];
          rgbCounts[k]++;
        }
        const order = [0, 1, 2, 3].sort((a, b) => rgbCounts[b] - rgbCounts[a]);
        const sortedCentroids = order.map(k => centroids[k]);
        palette = order.map((k, idx) => {
          if (rgbCounts[k] === 0) return this.DEFAULT_PALETTE[idx];
          return this.rgbToHex(rgbSums[k][0] / rgbCounts[k], rgbSums[k][1] / rgbCounts[k], rgbSums[k][2] / rgbCounts[k]);
        });

        // Assign all top triangles to nearest sorted centroid
        for (let t = 0; t < topCount; t++) {
          const lab = this.rgbToLab(solidMesh.triColors[t * 3], solidMesh.triColors[t * 3 + 1], solidMesh.triColors[t * 3 + 2]);
          let best = 0, bestD = Infinity;
          for (let k = 0; k < 4; k++) {
            const d = this.labDistSq(lab, sortedCentroids[k]);
            if (d < bestD) { bestD = d; best = k; }
          }
          slotIds[t] = best;
        }
      }
    }

    // Optional spatial majority cleanup on top surface triangles
    if (smoothPasses > 0 && topCount >= 6) {
      this._smoothTopSlotIslands(solidMesh.indices, slotIds, topCount, smoothPasses);
    }

    // Apply any user manual 3D brush overrides on top surface triangles
    if (opts.manualOverrides && opts.manualOverrides.length === topCount) {
      for (let t = 0; t < topCount; t++) {
        if (opts.manualOverrides[t] >= 0 && opts.manualOverrides[t] <= 3) {
          slotIds[t] = opts.manualOverrides[t];
        }
      }
    }

    // Assign bottom cap & perimeter skirt slots
    const triRole = solidMesh.triRole;
    const skirtSrc = solidMesh.skirtSourceTri;
    let skirtCursor = 0;
    for (let t = topCount; t < triCount; t++) {
      const role = triRole ? triRole[t] : 0;
      if (role === 1) {
        const srcT = (skirtSrc && skirtCursor < skirtSrc.length) ? skirtSrc[skirtCursor++] : 0;
        slotIds[t] = baseColorMode === 'match' ? slotIds[srcT] : 0;
      } else {
        slotIds[t] = 0; // Bottom cap always Slot 1 for clean first-layer bed adhesion
      }
    }

    const slotCounts = [0, 0, 0, 0];
    for (let t = 0; t < triCount; t++) {
      slotCounts[slotIds[t]]++;
    }

    return { slotIds, palette, slotCounts };
  },

  _smoothTopSlotIslands(indices, slotIds, topCount, passes = 1) {
    // Build flat edge-adjacent triangle neighbor table (max 3 neighbors per triangle, zero Maps/strings)
    const edgeTable = this._buildUndirectedEdgeTable(indices, topCount);
    const { cap, keyU, tri0, tri1, count } = edgeTable;
    const adj = new Int32Array(topCount * 3);
    adj.fill(-1);
    const adjLen = new Uint8Array(topCount);

    for (let s = 0; s < cap; s++) {
      if (keyU[s] === -1 || count[s] < 2) continue;
      const t0 = tri0[s];
      const t1 = tri1[s];
      if (t0 === -1 || t1 === -1) continue;
      if (adjLen[t0] < 3) adj[t0 * 3 + adjLen[t0]++] = t1;
      if (adjLen[t1] < 3) adj[t1 * 3 + adjLen[t1]++] = t0;
    }

    const nextSlots = new Uint8Array(topCount);
    const counts = new Uint8Array(4);
    for (let p = 0; p < passes; p++) {
      for (let t = 0; t < topCount; t++) {
        const len = adjLen[t];
        if (len < 2) {
          nextSlots[t] = slotIds[t];
          continue;
        }
        counts[0] = 0; counts[1] = 0; counts[2] = 0; counts[3] = 0;
        const base = t * 3;
        for (let i = 0; i < len; i++) {
          counts[slotIds[adj[base + i]] & 3]++;
        }
        let best = slotIds[t] & 3;
        let bestC = counts[best];
        for (let k = 0; k < 4; k++) {
          if (counts[k] > bestC && counts[k] >= 2) {
            best = k;
            bestC = counts[k];
          }
        }
        nextSlots[t] = best;
      }
      slotIds.set(nextSlots, 0);
    }
  },

  // ---------------------------------------------------------------------------
  // 7. Universal Multi-Color .3mf & 4-Part Multi-STL Packagers
  // ---------------------------------------------------------------------------

  _escapeXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  },

  build3mfModelXml(solidMesh, slotIds, palette, options = {}) {
    const modelName = this._escapeXml(options.modelName || 'Aalaapi_Sky_4Color_Model');
    const safePalette = (Array.isArray(palette) && palette.length === 4 ? palette : this.DEFAULT_PALETTE)
      .map(hex => {
        const clean = String(hex || '#CCCCCC').trim().replace(/^#/, '').toUpperCase();
        return `#${clean.length === 6 ? clean : 'CCCCCC'}FF`;
      });

    const vCount = Math.floor(solidMesh.positions.length / 3);
    const triCount = Math.floor(solidMesh.indices.length / 3);

    const chunks = [];
    let batch = [];
    const FLUSH_SIZE = 4096;
    const flush = () => {
      if (batch.length > 0) {
        chunks.push(batch.join(''));
        batch = [];
      }
    };

    batch.push('<?xml version="1.0" encoding="UTF-8"?>\n');
    batch.push('<model unit="millimeter" xml:lang="en-US" ');
    batch.push('xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ');
    batch.push('xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06" ');
    batch.push('xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">\n');
    batch.push(`  <metadata name="Application">Aalaapi Sky 4-Color 3D Print Studio</metadata>\n`);
    batch.push(`  <metadata name="Title">${modelName}</metadata>\n`);
    batch.push('  <resources>\n');
    batch.push('    <basematerials id="2">\n');
    for (let k = 0; k < 4; k++) {
      batch.push(`      <base name="Filament_Slot_${k + 1}" displaycolor="${safePalette[k]}" />\n`);
    }
    batch.push('    </basematerials>\n');
    batch.push(`    <object id="1" name="${modelName}" type="model" pid="2" pindex="0">\n`);
    batch.push('      <mesh>\n');
    batch.push('        <vertices>\n');
    for (let i = 0; i < vCount; i++) {
      const x = solidMesh.positions[i * 3].toFixed(4);
      const y = solidMesh.positions[i * 3 + 1].toFixed(4);
      const z = solidMesh.positions[i * 3 + 2].toFixed(4);
      batch.push(`          <vertex x="${x}" y="${y}" z="${z}" />\n`);
      if (batch.length >= FLUSH_SIZE) flush();
    }
    batch.push('        </vertices>\n');
    batch.push('        <triangles>\n');
    for (let t = 0; t < triCount; t++) {
      const v1 = solidMesh.indices[t * 3];
      const v2 = solidMesh.indices[t * 3 + 1];
      const v3 = solidMesh.indices[t * 3 + 2];
      const slot = slotIds ? (slotIds[t] & 3) : 0;
      const paintCode = this.encodePaintColorNibble(slot);
      if (slot === 0) {
        batch.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="2" p1="0" paint_color="4" />\n`);
      } else {
        batch.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="2" p1="${slot}" paint_color="${paintCode}" slic3rpe:mmu_segmentation="${paintCode}" />\n`);
      }
      if (batch.length >= FLUSH_SIZE) flush();
    }
    batch.push('        </triangles>\n');
    batch.push('      </mesh>\n');
    batch.push('    </object>\n');
    batch.push('  </resources>\n');
    batch.push('  <build>\n');
    batch.push('    <item objectid="1" />\n');
    batch.push('  </build>\n');
    batch.push('</model>\n');
    flush();

    return chunks.join('');
  },

  build3mfConfigFiles(palette, options = {}) {
    const modelName = this._escapeXml(options.modelName || 'Aalaapi_Sky_4Color_Model');
    const hexList = (Array.isArray(palette) && palette.length === 4 ? palette : this.DEFAULT_PALETTE)
      .map(h => `#${String(h || '#CCCCCC').trim().replace(/^#/, '').slice(0, 6).toUpperCase()}`);

    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
      '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />\n' +
      '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />\n' +
      '  <Default Extension="config" ContentType="text/plain" />\n' +
      '</Types>\n';

    const relsXml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
      '  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />\n' +
      '</Relationships>\n';

    const modelSettingsXml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<config>\n' +
      '  <object id="1">\n' +
      `    <metadata key="name" value="${modelName}" />\n` +
      '    <metadata key="extruder" value="1" />\n' +
      '  </object>\n' +
      '</config>\n';

    const projectSettingsJson = JSON.stringify({
      filament_colour: hexList,
      default_filament_colour: hexList,
      filament_type: ['PLA', 'PLA', 'PLA', 'PLA'],
      filament_vendor: ['Generic', 'Generic', 'Generic', 'Generic'],
      filament_settings_id: [
        'Generic PLA @Slot1',
        'Generic PLA @Slot2',
        'Generic PLA @Slot3',
        'Generic PLA @Slot4'
      ]
    }, null, 2);

    return { contentTypesXml, relsXml, modelSettingsXml, projectSettingsJson };
  },

  async exportTo3mfArchive(solidMesh, slotIds, palette, options = {}) {
    const ZipCtor = options.JSZip || (typeof JSZip !== 'undefined' ? JSZip : null);
    if (!ZipCtor) throw new Error('JSZip is not available to package .3mf archive.');

    const modelXml = this.build3mfModelXml(solidMesh, slotIds, palette, options);
    const cfgs = this.build3mfConfigFiles(palette, options);

    const zip = new ZipCtor();
    zip.file('[Content_Types].xml', cfgs.contentTypesXml);
    zip.file('_rels/.rels', cfgs.relsXml);
    zip.file('3D/3dmodel.model', modelXml);
    zip.file('Metadata/model_settings.config', cfgs.modelSettingsXml);
    zip.file('Metadata/project_settings.config', cfgs.projectSettingsJson);

    const outputType = options.outputType || 'blob';
    return zip.generateAsync({
      type: outputType,
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
  },

  buildBinaryStlForSlot(solidMesh, slotIds, targetSlot) {
    const triCount = Math.floor(solidMesh.indices.length / 3);
    const matching = [];
    for (let t = 0; t < triCount; t++) {
      if ((slotIds[t] & 3) === targetSlot) matching.push(t);
    }
    const buf = new ArrayBuffer(84 + matching.length * 50);
    const dv = new DataView(buf);
    const headerStr = `Aalaapi Sky 4-Color Slot ${targetSlot + 1}`;
    for (let i = 0; i < Math.min(80, headerStr.length); i++) {
      dv.setUint8(i, headerStr.charCodeAt(i));
    }
    dv.setUint32(80, matching.length, true);

    let off = 84;
    const pos = solidMesh.positions;
    for (let i = 0; i < matching.length; i++) {
      const t = matching[i];
      const ia = solidMesh.indices[t * 3] * 3;
      const ib = solidMesh.indices[t * 3 + 1] * 3;
      const ic = solidMesh.indices[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz) || 1;
      dv.setFloat32(off, nx / len, true); off += 4;
      dv.setFloat32(off, ny / len, true); off += 4;
      dv.setFloat32(off, nz / len, true); off += 4;
      dv.setFloat32(off, ax, true); off += 4;
      dv.setFloat32(off, ay, true); off += 4;
      dv.setFloat32(off, az, true); off += 4;
      dv.setFloat32(off, bx, true); off += 4;
      dv.setFloat32(off, by, true); off += 4;
      dv.setFloat32(off, bz, true); off += 4;
      dv.setFloat32(off, cx, true); off += 4;
      dv.setFloat32(off, cy, true); off += 4;
      dv.setFloat32(off, cz, true); off += 4;
      dv.setUint16(off, 0, true); off += 2;
    }
    return new Uint8Array(buf);
  },

  async exportToMultiStlZip(solidMesh, slotIds, palette, options = {}) {
    const ZipCtor = options.JSZip || (typeof JSZip !== 'undefined' ? JSZip : null);
    if (!ZipCtor) throw new Error('JSZip is not available to package Multi-STL ZIP.');

    const baseName = String(options.modelName || 'aalaapi_4color').replace(/[^a-zA-Z0-9_-]/g, '_');
    const zip = new ZipCtor();
    const legendLines = [
      'Aalaapi Sky - 4-Color Multi-STL Print Bundle',
      'Import all 4 STL files together as a single multi-part object in your slicer:',
      ''
    ];
    for (let k = 0; k < 4; k++) {
      const stlBytes = this.buildBinaryStlForSlot(solidMesh, slotIds, k);
      const hex = (palette && palette[k]) || this.DEFAULT_PALETTE[k];
      const fname = `${baseName}_slot${k + 1}_${hex.replace('#', '')}.stl`;
      zip.file(fname, stlBytes);
      legendLines.push(`Slot ${k + 1}: ${hex} -> ${fname}`);
    }
    zip.file('filament_palette.txt', legendLines.join('\n') + '\n');

    return zip.generateAsync({
      type: options.outputType || 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
  },

  // ---------------------------------------------------------------------------
  // 8. Interactive 4-Color 3D Print Studio Modal & Live Preview
  // ---------------------------------------------------------------------------

  _resolveSourceMesh(sourceKey) {
    if (sourceKey === 'aiMesh' && typeof DigitalTwin !== 'undefined' && DigitalTwin.aiMeshObject) {
      return { obj: DigitalTwin.aiMeshObject, label: 'AI 3D Reconstructed Mesh' };
    }
    if (sourceKey === 'odmGlb' && typeof DigitalTwin !== 'undefined' && DigitalTwin.nodeOdmGlbGroup) {
      return { obj: DigitalTwin.nodeOdmGlbGroup, label: 'OpenDroneMap / RealityScan .GLB' };
    }
    if (sourceKey === 'plannerObj' && typeof PlannerCustom3dObject !== 'undefined' && PlannerCustom3dObject.group) {
      return { obj: PlannerCustom3dObject.group, label: PlannerCustom3dObject.state?.name || '3D Planner Object' };
    }
    // Auto-pick first available
    if (typeof DigitalTwin !== 'undefined' && DigitalTwin.aiMeshObject) {
      return { obj: DigitalTwin.aiMeshObject, label: 'AI 3D Reconstructed Mesh' };
    }
    if (typeof DigitalTwin !== 'undefined' && DigitalTwin.nodeOdmGlbGroup) {
      return { obj: DigitalTwin.nodeOdmGlbGroup, label: 'OpenDroneMap / RealityScan .GLB' };
    }
    if (typeof PlannerCustom3dObject !== 'undefined' && PlannerCustom3dObject.group) {
      return { obj: PlannerCustom3dObject.group, label: PlannerCustom3dObject.state?.name || '3D Planner Object' };
    }
    return null;
  },

  initUi() {
    if (this._uiBound || typeof document === 'undefined') return;
    const modal = document.getElementById('print-3mf-modal');
    if (!modal) return;
    this._uiBound = true;

    const closeBtn = document.getElementById('btn-close-print-3mf');
    if (closeBtn) closeBtn.addEventListener('click', () => this.closeModal());

    const srcSelect = document.getElementById('print-3mf-source-select');
    if (srcSelect) {
      srcSelect.addEventListener('change', () => {
        const resolved = this._resolveSourceMesh(srcSelect.value);
        if (resolved) {
          this.loadSourceObject(resolved.obj, resolved.label);
        }
      });
    }

    const uploadBtn = document.getElementById('btn-print-3mf-upload');
    const uploadInput = document.getElementById('input-print-3mf-upload');
    if (uploadBtn && uploadInput) {
      uploadBtn.addEventListener('click', () => uploadInput.click());
      uploadInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        await this.loadFromUploadedFile(file);
        uploadInput.value = '';
      });
    }

    // Bed size presets
    modal.querySelectorAll('[data-print-bed-mm]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mm = parseFloat(btn.getAttribute('data-print-bed-mm'));
        const inp = document.getElementById('print-3mf-max-mm');
        if (inp && Number.isFinite(mm)) {
          inp.value = String(mm);
          this.rebuildPipeline();
        }
      });
    });

    // Pipeline parameter inputs
    const rebuildIds = [
      'print-3mf-max-mm', 'print-3mf-base-mm', 'print-3mf-z-exag', 'print-3mf-max-tris',
      'print-3mf-solidify', 'print-3mf-remove-debris', 'print-3mf-fill-holes',
      'print-3mf-smooth-iters', 'print-3mf-color-mode', 'print-3mf-island-cleanup',
      'print-3mf-base-color-mode',
      'print-3mf-crop-xmin', 'print-3mf-crop-xmax',
      'print-3mf-crop-ymin', 'print-3mf-crop-ymax',
      'print-3mf-crop-zmin'
    ];
    rebuildIds.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (id === 'print-3mf-color-mode') {
          this._customPaletteActive = (el.value === 'custom');
        }
        this._resetInteractiveEdits();
        this.rebuildPipeline();
      });
    });

    // Filament color pickers (Slots 1-4)
    for (let k = 0; k < 4; k++) {
      const picker = document.getElementById(`print-3mf-slot-color-${k}`);
      if (picker) {
        picker.addEventListener('input', () => {
          this._palette[k] = picker.value.toUpperCase();
          const hexLbl = document.getElementById(`print-3mf-slot-hex-${k}`);
          if (hexLbl) hexLbl.textContent = this._palette[k];
          this._updatePreviewVertexColors();
        });
      }
      const selectSlotBtn = document.getElementById(`print-3mf-slot-pick-${k}`);
      if (selectSlotBtn) {
        selectSlotBtn.addEventListener('click', () => {
          this._activeBrushSlot = k;
          this._setActiveTool('paint');
        });
      }
    }

    const remapBtn = document.getElementById('btn-print-3mf-remap-palette');
    if (remapBtn) {
      remapBtn.addEventListener('click', () => {
        const modeSel = document.getElementById('print-3mf-color-mode');
        if (modeSel) modeSel.value = 'custom';
        this._customPaletteActive = true;
        this._recolorOnly();
      });
    }

    // Tool buttons (Orbit, Paint, Erase, Smooth, Undo, Reset Crop)
    const toolButtons = [
      ['btn-print-3mf-tool-orbit', 'orbit'],
      ['btn-print-3mf-tool-paint', 'paint'],
      ['btn-print-3mf-tool-erase', 'erase'],
      ['btn-print-3mf-tool-smooth', 'smooth']
    ];
    toolButtons.forEach(([id, tool]) => {
      const btn = document.getElementById(id);
      if (btn) btn.addEventListener('click', () => this._setActiveTool(tool));
    });

    const brushSizeEl = document.getElementById('print-3mf-brush-radius');
    if (brushSizeEl) {
      brushSizeEl.addEventListener('input', () => {
        this._brushRadiusMm = Math.max(2, Math.min(60, parseFloat(brushSizeEl.value) || 12));
        const valEl = document.getElementById('print-3mf-brush-radius-val');
        if (valEl) valEl.textContent = `${this._brushRadiusMm}mm`;
      });
    }

    const undoBtn = document.getElementById('btn-print-3mf-undo');
    if (undoBtn) undoBtn.addEventListener('click', () => this.undoLastEdit());

    const resetCropBtn = document.getElementById('btn-print-3mf-reset-crop');
    if (resetCropBtn) {
      resetCropBtn.addEventListener('click', () => {
        const defaults = {
          'print-3mf-crop-xmin': '0', 'print-3mf-crop-xmax': '100',
          'print-3mf-crop-ymin': '0', 'print-3mf-crop-ymax': '100',
          'print-3mf-crop-zmin': '0'
        };
        Object.keys(defaults).forEach(k => {
          const el = document.getElementById(k);
          if (el) el.value = defaults[k];
        });
        this._resetInteractiveEdits();
        this.rebuildPipeline();
      });
    }

    // Export buttons
    const export3mfBtn = document.getElementById('btn-print-3mf-export');
    if (export3mfBtn) export3mfBtn.addEventListener('click', () => this.download3mf());

    const exportStlBtn = document.getElementById('btn-print-3mf-export-stl');
    if (exportStlBtn) exportStlBtn.addEventListener('click', () => this.downloadMultiStlZip());

    this._bindPreviewCanvasEvents();
  },

  _setActiveTool(tool) {
    this._activeTool = tool;
    if (typeof document === 'undefined') return;
    ['orbit', 'paint', 'erase', 'smooth'].forEach(t => {
      const btn = document.getElementById(`btn-print-3mf-tool-${t}`);
      if (btn) btn.classList.toggle('is-active', t === tool);
    });
    for (let k = 0; k < 4; k++) {
      const card = document.getElementById(`print-3mf-slot-card-${k}`);
      if (card) card.classList.toggle('is-active-brush', tool === 'paint' && this._activeBrushSlot === k);
    }
    const canvas = document.getElementById('print-3mf-preview-canvas');
    if (canvas) {
      canvas.style.cursor = tool === 'orbit' ? 'grab' : 'crosshair';
    }
  },

  _resetInteractiveEdits() {
    this._manualSlotOverrides = null;
    this._erasedTriangles = null;
    this._vertexOffsets = null;
    this._undoStack = [];
    this._updateUndoButton();
  },

  _updateUndoButton() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-print-3mf-undo');
    if (btn) btn.disabled = this._undoStack.length === 0;
  },

  openModal(options = {}) {
    this.initUi();
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('print-3mf-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    this._modalOpen = true;

    const srcSelect = document.getElementById('print-3mf-source-select');
    if (srcSelect && options.source) {
      srcSelect.value = options.source;
    }

    // Initialize WebGL preview renderer once before rebuilding so _renderPreviewMesh runs only once
    this._initPreviewRenderer();

    try {
      if (options.rawMesh) {
        this._rawMesh = this.extractMeshData(options.rawMesh);
        this._sourceLabel = options.label || 'Custom Mesh';
        this._resetInteractiveEdits();
        this.rebuildPipeline();
      } else {
        const resolved = this._resolveSourceMesh(options.source || (srcSelect ? srcSelect.value : 'auto'));
        if (resolved) {
          this.loadSourceObject(resolved.obj, resolved.label);
        } else {
          this._updateStatsUi('No 3D mesh loaded yet — reconstruct an AI 3D Mesh, load ODM .GLB, or click Upload .GLB/.OBJ.');
        }
      }
    } catch (err) {
      this._updateStatsUi(`3D Print Studio could not prepare mesh: ${err && err.message ? err.message : 'Memory limit reached. Try a lower Mesh Detail budget.'}`);
      if (typeof showToast === 'function') {
        showToast(`3D Print Studio error: ${err && err.message ? err.message : 'Out of memory'}`, 'error');
      }
    }
  },

  closeModal() {
    this._modalOpen = false;
    if (this._rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._previewMesh) {
      if (this._previewScene) this._previewScene.remove(this._previewMesh);
      if (this._previewMesh.geometry) this._previewMesh.geometry.dispose();
      if (this._previewMesh.material) this._previewMesh.material.dispose();
      this._previewMesh = null;
    }
    // Release large mesh buffers immediately so closing the Studio returns RAM to the browser
    this._rawMesh = null;
    this._workingMesh = null;
    this._solidMesh = null;
    this._resetInteractiveEdits();
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('print-3mf-modal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  },

  loadSourceObject(sourceObj, label = '3D Mesh') {
    const extracted = this.extractMeshData(sourceObj);
    if (!extracted) {
      this._updateStatsUi('Selected 3D source has no triangle mesh data.');
      return false;
    }
    this._rawMesh = extracted;
    this._sourceLabel = label;
    this._resetInteractiveEdits();
    this.rebuildPipeline();
    return true;
  },

  async loadFromUploadedFile(file) {
    if (!file) return false;
    const name = file.name || 'Uploaded_Model';
    const ext = name.split('.').pop().toLowerCase();
    try {
      if (ext === 'obj' && typeof parseObjGeometryData === 'function') {
        const txt = await file.text();
        const parsed = parseObjGeometryData(txt);
        if (!parsed || !parsed.positions) throw new Error('Invalid OBJ geometry.');
        this._rawMesh = this.extractMeshData({ positions: parsed.positions, colors: parsed.colors || null });
        this._sourceLabel = name;
        this._resetInteractiveEdits();
        this.rebuildPipeline();
        return true;
      }
      if (ext === 'glb' && typeof DigitalTwin !== 'undefined' && typeof DigitalTwin.parseGlbBinary === 'function') {
        const buf = await file.arrayBuffer();
        const glb = DigitalTwin.parseGlbBinary(buf);
        if (!glb || !glb.group) throw new Error('Invalid GLB mesh.');
        this._rawMesh = this.extractMeshData(glb.group);
        this._sourceLabel = name;
        this._resetInteractiveEdits();
        this.rebuildPipeline();
        return true;
      }
      throw new Error(`Unsupported format .${ext}. Upload .glb or .obj.`);
    } catch (err) {
      if (typeof showToast === 'function') showToast(`3D Print load failed: ${err.message}`, 'error');
      return false;
    }
  },

  _readUiOptions() {
    const num = (id, def) => {
      const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
      const v = el ? parseFloat(el.value) : NaN;
      return Number.isFinite(v) ? v : def;
    };
    const chk = (id, def) => {
      const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
      return el ? Boolean(el.checked) : def;
    };
    const val = (id, def) => {
      const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
      return el ? el.value : def;
    };
    return {
      maxDimensionMm: num('print-3mf-max-mm', 220),
      baseThicknessMm: num('print-3mf-base-mm', 4.0),
      zExaggeration: num('print-3mf-z-exag', 1.0),
      maxTriangles: num('print-3mf-max-tris', this.DEFAULT_MAX_TRIANGLES),
      solidify: chk('print-3mf-solidify', true),
      removeDebris: chk('print-3mf-remove-debris', true),
      fillHoles: chk('print-3mf-fill-holes', true),
      smoothIters: num('print-3mf-smooth-iters', 1),
      colorMode: val('print-3mf-color-mode', 'auto'),
      islandCleanup: chk('print-3mf-island-cleanup', true),
      baseColorMode: val('print-3mf-base-color-mode', 'slot0'),
      crop: {
        xMinPct: num('print-3mf-crop-xmin', 0),
        xMaxPct: num('print-3mf-crop-xmax', 100),
        yMinPct: num('print-3mf-crop-ymin', 0),
        yMaxPct: num('print-3mf-crop-ymax', 100),
        zMinPct: num('print-3mf-crop-zmin', 0),
        zMaxPct: 100
      }
    };
  },

  rebuildPipeline() {
    if (!this._rawMesh) return;
    const opts = this._readUiOptions();

    let geom = this.preparePrintGeometry(this._rawMesh, opts);
    if (!geom) return;
    const originalTriCount = geom.originalTriCount || Math.floor(this._rawMesh.indices.length / 3);

    if (opts.removeDebris) {
      geom = this.removeFloatingIslands(geom, 0.05);
    }
    if (opts.fillHoles) {
      geom = this.fillSmallHoles(geom, 24);
    }
    if (opts.smoothIters > 0) {
      geom = this.smoothMeshTaubin(geom, { iterations: opts.smoothIters });
    }

    const solid = this.solidifyHeightfieldMesh(geom, opts);
    if (solid) solid.originalTriCount = originalTriCount;
    this._workingMesh = null; // topVCount is stored on _solidMesh; release duplicate geometry immediately
    this._solidMesh = solid;
    this._recolorOnly();
  },

  _recolorOnly() {
    if (!this._solidMesh) return;
    const opts = this._readUiOptions();
    const q = this.quantizeTrianglesTo4Colors(this._solidMesh, {
      colorMode: opts.colorMode,
      baseColorMode: opts.baseColorMode,
      islandCleanup: opts.islandCleanup,
      customPalette: this._palette,
      preservePalette: this._customPaletteActive,
      manualOverrides: this._manualSlotOverrides
    });
    if (!q) return;

    this._solidMesh.slotIds = q.slotIds;
    this._palette = q.palette;
    this._slotCounts = q.slotCounts;
    this._syncPaletteUi();
    this._updateStatsUi();
    this._renderPreviewMesh();
  },

  _syncPaletteUi() {
    if (typeof document === 'undefined') return;
    const total = this._slotCounts.reduce((a, b) => a + b, 0) || 1;
    for (let k = 0; k < 4; k++) {
      const picker = document.getElementById(`print-3mf-slot-color-${k}`);
      const hexEl = document.getElementById(`print-3mf-slot-hex-${k}`);
      const pctEl = document.getElementById(`print-3mf-slot-pct-${k}`);
      const barEl = document.getElementById(`print-3mf-slot-bar-${k}`);
      const pct = Math.round((this._slotCounts[k] / total) * 100);
      if (picker) picker.value = this._palette[k];
      if (hexEl) hexEl.textContent = this._palette[k];
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (barEl) {
        barEl.style.width = `${pct}%`;
        barEl.style.background = this._palette[k];
      }
    }
  },

  _updateStatsUi(customMsg) {
    if (typeof document === 'undefined') return;
    const statsEl = document.getElementById('print-3mf-stats-bar');
    if (!statsEl) return;
    if (customMsg) {
      statsEl.innerHTML = `<span style="color:#f59e0b;">${customMsg}</span>`;
      return;
    }
    if (!this._solidMesh) return;
    const d = this._solidMesh.dimensionsMm;
    const tris = Math.floor(this._solidMesh.indices.length / 3);
    const origTris = this._solidMesh.originalTriCount || 0;
    const topTris = this._solidMesh.topTriCount || tris;
    const decimatedNote = (origTris > topTris * 1.15)
      ? ` <span style="color:#94a3b8;font-size:0.64rem;">(auto-reduced from ${origTris.toLocaleString()})</span>`
      : '';
    const badge = this._solidMesh.isWatertight
      ? '<span style="color:#34d399;font-weight:700;">✅ Watertight Manifold</span>'
      : `<span style="color:#fbbf24;font-weight:700;">⚠ ${this._solidMesh.openEdgeCount} Open Edges</span>`;
    statsEl.innerHTML =
      `<span><strong>${this._sourceLabel}</strong></span>` +
      `<span>📐 ${d.x.toFixed(1)} × ${d.y.toFixed(1)} × ${d.z.toFixed(1)} mm</span>` +
      `<span>🔺 ${tris.toLocaleString()} tris${decimatedNote}</span>` +
      badge;
  },

  // ---------------------------------------------------------------------------
  // 9. Interactive 3D Preview & Brush Tools (Orbit, Paint, Erase, Smooth)
  // ---------------------------------------------------------------------------

  _initPreviewRenderer() {
    if (typeof THREE === 'undefined' || typeof document === 'undefined') return;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    if (!canvas) return;
    if (!this._previewRenderer) {
      try {
        this._previewRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
        this._previewRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      } catch (_) {
        return;
      }
      this._previewScene = new THREE.Scene();
      this._previewScene.background = new THREE.Color(0x0b1120);
      this._previewCamera = new THREE.PerspectiveCamera(42, 1.4, 0.5, 4000);

      const amb = new THREE.AmbientLight(0xffffff, 0.85);
      const dir1 = new THREE.DirectionalLight(0xffffff, 0.9);
      dir1.position.set(180, 220, 260);
      const dir2 = new THREE.DirectionalLight(0x93c5fd, 0.35);
      dir2.position.set(-180, -140, 120);
      this._previewScene.add(amb, dir1, dir2);

      // Build plate grid (250x250mm Kobra 3 / Creality reference)
      const grid = new THREE.GridHelper(250, 25, 0x38bdf8, 0x1e293b);
      grid.rotation.x = Math.PI / 2; // Z-up bed plane
      this._previewScene.add(grid);
    }

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width || 420));
    const h = Math.max(200, Math.floor(rect.height || 300));
    this._previewRenderer.setSize(w, h, false);
    this._previewCamera.aspect = w / h;
    this._previewCamera.updateProjectionMatrix();
    this._updatePreviewCamera();
  },

  _updatePreviewCamera() {
    if (!this._previewCamera) return;
    const o = this._previewOrbit;
    const sinP = Math.sin(o.phi);
    this._previewCamera.position.set(
      o.targetX + o.radius * sinP * Math.cos(o.theta),
      o.targetY + o.radius * sinP * Math.sin(o.theta),
      o.targetZ + o.radius * Math.cos(o.phi)
    );
    this._previewCamera.up.set(0, 0, 1);
    this._previewCamera.lookAt(o.targetX, o.targetY, o.targetZ);
    if (this._previewRenderer && this._previewScene) {
      this._previewRenderer.render(this._previewScene, this._previewCamera);
    }
  },

  _renderPreviewMesh() {
    if (!this._previewScene || !this._solidMesh || typeof THREE === 'undefined') return;
    if (this._previewMesh) {
      this._previewScene.remove(this._previewMesh);
      if (this._previewMesh.geometry) this._previewMesh.geometry.dispose();
      if (this._previewMesh.material) this._previewMesh.material.dispose();
      this._previewMesh = null;
    }

    // Build non-indexed BufferGeometry so each triangle renders its crisp solid filament color
    const triCount = Math.floor(this._solidMesh.indices.length / 3);
    const pos = new Float32Array(triCount * 9);
    const col = new Float32Array(triCount * 9);
    const palRgb = this._palette.map(h => this.hexToRgb(h));

    for (let t = 0; t < triCount; t++) {
      const ia = this._solidMesh.indices[t * 3] * 3;
      const ib = this._solidMesh.indices[t * 3 + 1] * 3;
      const ic = this._solidMesh.indices[t * 3 + 2] * 3;
      const off = t * 9;
      pos[off] = this._solidMesh.positions[ia];
      pos[off + 1] = this._solidMesh.positions[ia + 1];
      pos[off + 2] = this._solidMesh.positions[ia + 2];
      pos[off + 3] = this._solidMesh.positions[ib];
      pos[off + 4] = this._solidMesh.positions[ib + 1];
      pos[off + 5] = this._solidMesh.positions[ib + 2];
      pos[off + 6] = this._solidMesh.positions[ic];
      pos[off + 7] = this._solidMesh.positions[ic + 1];
      pos[off + 8] = this._solidMesh.positions[ic + 2];

      const slot = this._solidMesh.slotIds ? (this._solidMesh.slotIds[t] & 3) : 0;
      const rgb = palRgb[slot];
      for (let v = 0; v < 3; v++) {
        col[off + v * 3] = rgb[0];
        col[off + v * 3 + 1] = rgb[1];
        col[off + v * 3 + 2] = rgb[2];
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geom.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.06,
      flatShading: true
    });
    this._previewMesh = new THREE.Mesh(geom, mat);
    this._previewScene.add(this._previewMesh);

    const d = this._solidMesh.dimensionsMm;
    const span = Math.max(d.x, d.y, d.z, 60);
    this._previewOrbit.targetZ = d.z * 0.35;
    if (this._previewOrbit.radius < span * 0.9 || this._previewOrbit.radius > span * 3.5) {
      this._previewOrbit.radius = span * 1.65;
    }
    this._updatePreviewCamera();
  },

  _updatePreviewVertexColors() {
    if (!this._previewMesh || !this._solidMesh || !this._solidMesh.slotIds) return;
    const colAttr = this._previewMesh.geometry.attributes.color;
    if (!colAttr) return;
    const palRgb = this._palette.map(h => this.hexToRgb(h));
    const triCount = Math.floor(this._solidMesh.indices.length / 3);
    const arr = colAttr.array;
    for (let t = 0; t < triCount; t++) {
      const rgb = palRgb[this._solidMesh.slotIds[t] & 3];
      const off = t * 9;
      for (let v = 0; v < 3; v++) {
        arr[off + v * 3] = rgb[0];
        arr[off + v * 3 + 1] = rgb[1];
        arr[off + v * 3 + 2] = rgb[2];
      }
    }
    colAttr.needsUpdate = true;
    this._syncPaletteUi();
    this._updatePreviewCamera();
  },

  _bindPreviewCanvasEvents() {
    if (typeof document === 'undefined') return;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    if (!canvas) return;

    canvas.addEventListener('pointerdown', (e) => {
      this._isPointerDown = true;
      this._lastPointer = { x: e.clientX, y: e.clientY };
      if (this._activeTool !== 'orbit') {
        this._pushUndoSnapshot();
        this._applyBrushAtEvent(e);
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!this._isPointerDown) return;
      if (this._activeTool === 'orbit') {
        const dx = e.clientX - this._lastPointer.x;
        const dy = e.clientY - this._lastPointer.y;
        this._lastPointer = { x: e.clientX, y: e.clientY };
        this._previewOrbit.theta -= dx * 0.008;
        this._previewOrbit.phi = Math.max(0.12, Math.min(Math.PI * 0.49, this._previewOrbit.phi - dy * 0.008));
        this._updatePreviewCamera();
      } else {
        this._applyBrushAtEvent(e);
      }
    });

    const stopPtr = () => { this._isPointerDown = false; };
    canvas.addEventListener('pointerup', stopPtr);
    canvas.addEventListener('pointerleave', stopPtr);

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this._previewOrbit.radius = Math.max(40, Math.min(1200, this._previewOrbit.radius * (1 + e.deltaY * 0.001)));
      this._updatePreviewCamera();
    }, { passive: false });
  },

  _pushUndoSnapshot() {
    if (!this._solidMesh) return;
    const snap = {
      positions: new Float32Array(this._solidMesh.positions),
      slotIds: new Uint8Array(this._solidMesh.slotIds)
    };
    this._undoStack.push(snap);
    const maxSnaps = this.MAX_UNDO_SNAPSHOTS || 8;
    const maxBytes = this.MAX_UNDO_BYTES || (48 * 1024 * 1024);
    const totalBytes = () => this._undoStack.reduce((sum, s) => sum + s.positions.byteLength + s.slotIds.byteLength, 0);
    while (this._undoStack.length > maxSnaps || (this._undoStack.length > 1 && totalBytes() > maxBytes)) {
      this._undoStack.shift();
    }
    this._updateUndoButton();
  },

  undoLastEdit() {
    if (!this._solidMesh || this._undoStack.length === 0) return;
    const snap = this._undoStack.pop();
    this._solidMesh.positions.set(snap.positions);
    this._solidMesh.slotIds.set(snap.slotIds);
    this._recomputeSlotCounts();
    this._syncPaletteUi();
    this._renderPreviewMesh();
    this._updateUndoButton();
  },

  _recomputeSlotCounts() {
    const counts = [0, 0, 0, 0];
    if (this._solidMesh && this._solidMesh.slotIds) {
      for (let t = 0; t < this._solidMesh.slotIds.length; t++) {
        counts[this._solidMesh.slotIds[t] & 3]++;
      }
    }
    this._slotCounts = counts;
  },

  _applyBrushAtEvent(e) {
    if (!this._previewMesh || !this._previewCamera || !this._solidMesh || typeof THREE === 'undefined') return;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this._previewCamera);
    const hits = raycaster.intersectObject(this._previewMesh, false);
    if (!hits || hits.length === 0) return;

    const pt = hits[0].point;
    const rSq = this._brushRadiusMm * this._brushRadiusMm;
    const topCount = this._solidMesh.topTriCount || Math.floor(this._solidMesh.indices.length / 3);
    const pos = this._solidMesh.positions;

    if (this._activeTool === 'paint') {
      if (!this._manualSlotOverrides || this._manualSlotOverrides.length !== topCount) {
        this._manualSlotOverrides = new Int8Array(topCount);
        this._manualSlotOverrides.fill(-1);
      }
      let changed = false;
      for (let t = 0; t < topCount; t++) {
        const ia = this._solidMesh.indices[t * 3] * 3;
        const ib = this._solidMesh.indices[t * 3 + 1] * 3;
        const ic = this._solidMesh.indices[t * 3 + 2] * 3;
        const cx = (pos[ia] + pos[ib] + pos[ic]) / 3 - pt.x;
        const cy = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3 - pt.y;
        const cz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3 - pt.z;
        if (cx * cx + cy * cy + cz * cz <= rSq) {
          this._solidMesh.slotIds[t] = this._activeBrushSlot;
          this._manualSlotOverrides[t] = this._activeBrushSlot;
          changed = true;
        }
      }
      if (changed) {
        this._recomputeSlotCounts();
        this._updatePreviewVertexColors();
      }
    } else if (this._activeTool === 'erase' || this._activeTool === 'smooth') {
      // Erase flattens an unwanted bump/car/bush down to plinth base height;
      // Smooth averages local Z toward the neighborhood mean to fix rough roofs/walls.
      const baseMm = this._readUiOptions().baseThicknessMm;
      const topVCount = this._solidMesh.topVCount || Math.floor(pos.length / 3);
      let sumZ = 0, cnt = 0;
      const affected = [];
      for (let i = 0; i < topVCount; i++) {
        const dx = pos[i * 3] - pt.x;
        const dy = pos[i * 3 + 1] - pt.y;
        const dz = pos[i * 3 + 2] - pt.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 <= rSq) {
          affected.push({ i, weight: 1 - Math.sqrt(d2) / this._brushRadiusMm });
          sumZ += pos[i * 3 + 2];
          cnt++;
        }
      }
      if (affected.length > 0) {
        const targetZ = this._activeTool === 'erase' ? baseMm : (sumZ / cnt);
        for (let k = 0; k < affected.length; k++) {
          const { i, weight } = affected[k];
          const curZ = pos[i * 3 + 2];
          const blend = this._activeTool === 'erase' ? Math.min(1, weight * 0.85 + 0.15) : weight * 0.45;
          pos[i * 3 + 2] = Math.max(baseMm, curZ + (targetZ - curZ) * blend);
        }
        this._renderPreviewMesh();
      }
    }
  },

  async download3mf() {
    if (!this._solidMesh || !this._solidMesh.slotIds) {
      if (typeof showToast === 'function') showToast('Load or reconstruct a 3D mesh first.', 'warning');
      return;
    }
    try {
      const safeName = this._sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      const blob = await this.exportTo3mfArchive(this._solidMesh, this._solidMesh.slotIds, this._palette, {
        modelName: safeName,
        outputType: 'blob'
      });
      this._triggerDownload(blob, `${safeName}_4color.3mf`);
      if (typeof showToast === 'function') {
        showToast('🖨️ Exported 4-Color .3mf ready for Anycubic Slicer Next / Creality Print / OrcaSlicer / Bambu Studio!', 'success');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`3MF export failed: ${err.message}`, 'error');
    }
  },

  async downloadMultiStlZip() {
    if (!this._solidMesh || !this._solidMesh.slotIds) {
      if (typeof showToast === 'function') showToast('Load or reconstruct a 3D mesh first.', 'warning');
      return;
    }
    try {
      const safeName = this._sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      const blob = await this.exportToMultiStlZip(this._solidMesh, this._solidMesh.slotIds, this._palette, {
        modelName: safeName,
        outputType: 'blob'
      });
      this._triggerDownload(blob, `${safeName}_4color_stls.zip`);
      if (typeof showToast === 'function') {
        showToast('📦 Exported 4-Part Multi-STL ZIP with filament color legend!', 'success');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Multi-STL export failed: ${err.message}`, 'error');
    }
  },

  _triggerDownload(blob, filename) {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1500);
  }
};

if (typeof window !== 'undefined') {
  window.Print3mfExporter = Print3mfExporter;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = Print3mfExporter;
}
