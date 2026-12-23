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
  STANDARD_SCALES: [
    { denom: 16, label: '1:16', shortLabel: '1:16' },
    { denom: 24, label: '1:24 (1/2"=1\')', shortLabel: '1:24' },
    { denom: 32, label: '1:32', shortLabel: '1:32' },
    { denom: 48, label: '1:48 (O / 1/4"=1\')', shortLabel: '1:48 O' },
    { denom: 50, label: '1:50 Metric', shortLabel: '1:50' },
    { denom: 64, label: '1:64 (S Scale)', shortLabel: '1:64 S' },
    { denom: 72, label: '1:72', shortLabel: '1:72' },
    { denom: 87, label: '1:87 (HO Scale)', shortLabel: '1:87 HO' },
    { denom: 96, label: '1:96 (1/8"=1\')', shortLabel: '1:96' },
    { denom: 100, label: '1:100 Metric', shortLabel: '1:100' },
    { denom: 120, label: '1:120 (TT Scale)', shortLabel: '1:120 TT' },
    { denom: 144, label: '1:144', shortLabel: '1:144' },
    { denom: 160, label: '1:160 (N Scale)', shortLabel: '1:160 N' },
    { denom: 200, label: '1:200', shortLabel: '1:200' },
    { denom: 250, label: '1:250', shortLabel: '1:250' },
    { denom: 500, label: '1:500', shortLabel: '1:500' }
  ],
  SOURCE_UNIT_METERS: { m: 1.0, ft: 0.3048, cm: 0.01, mm: 0.001 },
  FILAMENT_COLOR_DICTIONARY: [
    ['Pure White', '#FFFFFF'], ['Matte White', '#F8FAFC'], ['Warm White', '#FEFCE8'],
    ['Ivory / Bone', '#F5F0E1'], ['Light Gray', '#E5E7EB'], ['Silver Gray', '#CBD5E1'],
    ['Cool Gray', '#94A3B8'], ['Medium Gray', '#64748B'], ['Slate Gray', '#475569'],
    ['Charcoal', '#334155'], ['Graphite', '#1E293B'], ['Jet Black', '#111827'],
    ['Warm Sand', '#D6C7B2'], ['Beige', '#D6D3D1'], ['Desert Tan', '#C2A684'],
    ['Taupe', '#8C7B6B'], ['Light Brown', '#A16207'], ['Chestnut Brown', '#7C3F1D'],
    ['Chocolate Brown', '#5C3A21'], ['Terracotta', '#92400E'], ['Brick Red', '#B91C1C'],
    ['Crimson Red', '#DC2626'], ['Coral Red', '#F87171'], ['Rust Orange', '#C2410C'],
    ['Amber Orange', '#EA580C'], ['Tangerine', '#F97316'], ['Ochre Gold', '#CA8A04'],
    ['Sunburst Yellow', '#EAB308'], ['Pale Yellow', '#FEF08A'], ['Lime Green', '#65A30D'],
    ['Grass Green', '#338A2E'], ['Olive / Moss', '#4D7C0F'], ['Sage Green', '#6B8E6B'],
    ['Forest Green', '#166534'], ['Pine Green', '#14532D'], ['Mint Green', '#6EE7B7'],
    ['Teal', '#0D9488'], ['Cyan', '#06B6D4'], ['Sky Blue', '#38BDF8'],
    ['Steel Blue', '#4682B4'], ['Cobalt Blue', '#2563EB'], ['Navy Blue', '#1E3A8A'],
    ['Indigo', '#4F46E5'], ['Lavender', '#A78BFA'], ['Purple', '#7E22CE'],
    ['Magenta', '#DB2777'], ['Rose Pink', '#F472B6']
  ],
  _filamentLabCache: null,

  // Studio UI runtime state
  _uiBound: false,
  _modalOpen: false,
  _rawMesh: null,
  _sourceLabel: 'None',
  _workingMesh: null,
  _solidMesh: null,
  _palette: ['#e5e7eb', '#4d7c0f', '#92400e', '#475569'],
  _slotNames: ['Light Gray', 'Olive / Moss', 'Terracotta', 'Slate Gray'],
  _customSlotNames: [false, false, false, false],
  _slotCounts: [0, 0, 0, 0],
  _customPaletteActive: false,
  _manualSlotOverrides: null,
  _undoStack: [],
  _erasedTriangles: null,
  _vertexOffsets: null,
  _activeTool: 'orbit', // 'orbit' | 'polycut' | 'paint' | 'erase' | 'smooth'
  _activeBrushSlot: 0,
  _brushRadiusMm: 12,
  _topDownMode: false,
  _orthoCamera: null,
  _orthoHalfExtent: 155,
  _draftCropPoly: [],
  _draftCropPolys: [],
  _draftHoverPt: null,
  _keepObjMask: null,
  _keepObjLastClick: null,
  _heightGridCache: null,
  _appliedCropPolysRaw: [],
  _lastScaleTransform: null,
  _sizeDriver: 'max', // 'max' | 'width' | 'length' | 'scale'
  _maxTargetMm: 220,
  _scaleDenominator: null,
  _sourceUnit: 'm',
  _polyOverlayGroup: null,
  _brushCursorRing: null,
  _previewScene: null,
  _previewCamera: null,
  _previewRenderer: null,
  _previewMesh: null,
  _previewOrbit: { theta: 0.72, phi: 0.92, radius: 320, targetX: 0, targetY: 0, targetZ: 0 },
  _isPointerDown: false,
  _pointerMode: 'tool', // 'tool' | 'orbit' | 'pan'
  _lastPointer: { x: 0, y: 0 },
  _rafId: null,
  _cadSelectedOpenings: [],
  _cadEditDrag: null,
  _cadDeleteDrag: null,
  CAD_LOG_STORAGE_KEY: 'aalaapi_last_cad_edit_log_v1',
  _cadEditLog: null,
  _cadLogPanelOpen: false,
  _cadLogSaveTimer: null,
  _cadLogSaveStatus: '',
  _cadLogTriggerHint: null,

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

  getColorName(hex) {
    if (!this._filamentLabCache) {
      this._filamentLabCache = this.FILAMENT_COLOR_DICTIONARY.map(([name, h]) => {
        const rgb = this.hexToRgb(h);
        return { name, lab: this.rgbToLab(rgb[0], rgb[1], rgb[2]) };
      });
    }
    const rgb = this.hexToRgb(hex);
    const lab = this.rgbToLab(rgb[0], rgb[1], rgb[2]);
    let bestName = 'Custom Filament';
    let bestDist = Infinity;
    for (let i = 0; i < this._filamentLabCache.length; i++) {
      const d = this.labDistSq(lab, this._filamentLabCache[i].lab);
      if (d < bestDist) {
        bestDist = d;
        bestName = this._filamentLabCache[i].name;
      }
    }
    return bestName;
  },

  _refreshAutoSlotNames() {
    for (let k = 0; k < 4; k++) {
      if (!this._customSlotNames[k]) {
        this._slotNames[k] = this.getColorName(this._palette[k]);
      }
    }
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

  _polygonSignedArea2D(pts) {
    let area = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      area += a.x * b.y - b.x * a.y;
    }
    return area * 0.5;
  },

  _pointInTri2D(px, py, ax, ay, bx, by, cx, cy) {
    const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
    const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
    return c1 >= -1e-7 && c2 >= -1e-7 && c3 >= -1e-7;
  },

  _triangulatePolygon2D(rawPts) {
    if (!Array.isArray(rawPts) || rawPts.length < 3) return [];
    const pts = [];
    for (let i = 0; i < rawPts.length; i++) {
      const p = rawPts[i];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const prev = pts.length > 0 ? pts[pts.length - 1] : null;
      if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-5) {
        pts.push(p.vi !== undefined ? { x: p.x, y: p.y, vi: p.vi } : { x: p.x, y: p.y });
      }
    }
    if (pts.length >= 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= 1e-5) {
      pts.pop();
    }
    if (pts.length < 3) return [];
    if (this._polygonSignedArea2D(pts) < 0) pts.reverse();
    if (pts.length === 3) return [[pts[0], pts[1], pts[2]]];

    const indices = [];
    for (let i = 0; i < pts.length; i++) indices.push(i);
    const tris = [];
    let guard = pts.length * pts.length + 16;

    while (indices.length > 3 && guard-- > 0) {
      let earFound = false;
      const m = indices.length;
      for (let i = 0; i < m; i++) {
        const prevIdx = indices[(i + m - 1) % m];
        const currIdx = indices[i];
        const nextIdx = indices[(i + 1) % m];
        const a = pts[prevIdx];
        const b = pts[currIdx];
        const c = pts[nextIdx];
        const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        if (cross <= 1e-9) continue;

        let containsOther = false;
        for (let j = 0; j < m; j++) {
          const vi = indices[j];
          if (vi === prevIdx || vi === currIdx || vi === nextIdx) continue;
          const p = pts[vi];
          if (this._pointInTri2D(p.x, p.y, a.x, a.y, b.x, b.y, c.x, c.y)) {
            containsOther = true;
            break;
          }
        }
        if (!containsOther) {
          tris.push([a, b, c]);
          indices.splice(i, 1);
          earFound = true;
          break;
        }
      }
      if (!earFound) break;
    }

    if (indices.length === 3) {
      tris.push([pts[indices[0]], pts[indices[1]], pts[indices[2]]]);
    } else if (tris.length === 0) {
      // Fallback fan for degenerate self-intersecting input
      for (let i = 1; i < pts.length - 1; i++) {
        tris.push([pts[0], pts[i], pts[i + 1]]);
      }
    }
    return tris;
  },

  _clipTriangleToConvexTri2D(ax, ay, az, bx, by, bz, cx, cy, cz, clipTri) {
    let poly = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
    for (let e = 0; e < 3; e++) {
      const p0 = clipTri[e];
      const p1 = clipTri[(e + 1) % 3];
      const ex = p1.x - p0.x;
      const ey = p1.y - p0.y;
      const out = [];
      const n = poly.length;
      if (n < 3) return null;

      let prev = poly[n - 1];
      let prevD = ex * (prev[1] - p0.y) - ey * (prev[0] - p0.x);
      let prevIn = prevD >= -1e-7;

      for (let i = 0; i < n; i++) {
        const cur = poly[i];
        const curD = ex * (cur[1] - p0.y) - ey * (cur[0] - p0.x);
        const curIn = curD >= -1e-7;

        if (curIn) {
          if (!prevIn) {
            const denom = prevD - curD;
            const t = Math.abs(denom) > 1e-12 ? (prevD / denom) : 0;
            out.push([
              prev[0] + t * (cur[0] - prev[0]),
              prev[1] + t * (cur[1] - prev[1]),
              prev[2] + t * (cur[2] - prev[2])
            ]);
          }
          out.push(cur);
        } else if (prevIn) {
          const denom = prevD - curD;
          const t = Math.abs(denom) > 1e-12 ? (prevD / denom) : 0;
          out.push([
            prev[0] + t * (cur[0] - prev[0]),
            prev[1] + t * (cur[1] - prev[1]),
            prev[2] + t * (cur[2] - prev[2])
          ]);
        }
        prev = cur;
        prevD = curD;
        prevIn = curIn;
      }
      poly = out;
      if (poly.length < 3) return null;
    }
    return poly;
  },

  clipMeshToPolygonXY(geom, polyOrPolys, weldCellSize = 0.01) {
    if (!geom || !geom.positions || !geom.indices || !Array.isArray(polyOrPolys) || polyOrPolys.length === 0) {
      return geom;
    }
    // Support either a single polygon ([{x,y}, ...]) or an array of disjoint polygons ([[{x,y}, ...], ...])
    const polyList = Array.isArray(polyOrPolys[0]) ? polyOrPolys : [polyOrPolys];
    const ears = [];
    for (let pi = 0; pi < polyList.length; pi++) {
      const p = polyList[pi];
      if (!Array.isArray(p) || p.length < 3) continue;
      const triList = this._triangulatePolygon2D(p);
      for (let ti = 0; ti < triList.length; ti++) ears.push(triList[ti]);
    }
    if (ears.length === 0) return geom;

    let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
    const earBounds = ears.map(([a, b, c]) => {
      const minX = Math.min(a.x, b.x, c.x);
      const maxX = Math.max(a.x, b.x, c.x);
      const minY = Math.min(a.y, b.y, c.y);
      const maxY = Math.max(a.y, b.y, c.y);
      if (minX < pMinX) pMinX = minX;
      if (maxX > pMaxX) pMaxX = maxX;
      if (minY < pMinY) pMinY = minY;
      if (maxY > pMaxY) pMaxY = maxY;
      return { minX, maxX, minY, maxY };
    });

    const pos = geom.positions;
    const idx = geom.indices;
    const cols = geom.triColors;
    const triCount = Math.floor(idx.length / 3);

    let outCap = Math.max(128, Math.min(triCount * 2, triCount + 4096));
    let outPos = new Float32Array(outCap * 9);
    let outCol = new Float32Array(outCap * 3);
    let outTris = 0;

    const ensureCap = (neededTris) => {
      if (neededTris <= outCap) return;
      while (outCap < neededTris) outCap *= 2;
      const nextPos = new Float32Array(outCap * 9);
      nextPos.set(outPos.subarray(0, outTris * 9), 0);
      outPos = nextPos;
      const nextCol = new Float32Array(outCap * 3);
      nextCol.set(outCol.subarray(0, outTris * 3), 0);
      outCol = nextCol;
    };

    const emitTri = (v0, v1, v2, r, g, bl) => {
      ensureCap(outTris + 1);
      const pOff = outTris * 9;
      outPos[pOff] = v0[0]; outPos[pOff + 1] = v0[1]; outPos[pOff + 2] = v0[2];
      outPos[pOff + 3] = v1[0]; outPos[pOff + 4] = v1[1]; outPos[pOff + 5] = v1[2];
      outPos[pOff + 6] = v2[0]; outPos[pOff + 7] = v2[1]; outPos[pOff + 8] = v2[2];
      const cOff = outTris * 3;
      outCol[cOff] = r; outCol[cOff + 1] = g; outCol[cOff + 2] = bl;
      outTris++;
    };

    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3;
      const ib = idx[t * 3 + 1] * 3;
      const ic = idx[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];

      const tMinX = Math.min(ax, bx, cx);
      const tMaxX = Math.max(ax, bx, cx);
      const tMinY = Math.min(ay, by, cy);
      const tMaxY = Math.max(ay, by, cy);
      if (tMaxX < pMinX || tMinX > pMaxX || tMaxY < pMinY || tMinY > pMaxY) continue;

      const r = cols[t * 3], g = cols[t * 3 + 1], bl = cols[t * 3 + 2];

      for (let ei = 0; ei < ears.length; ei++) {
        const eb = earBounds[ei];
        if (tMaxX < eb.minX || tMinX > eb.maxX || tMaxY < eb.minY || tMinY > eb.maxY) continue;
        const ear = ears[ei];
        // Fast-path: triangle completely inside this ear
        if (this._pointInTri2D(ax, ay, ear[0].x, ear[0].y, ear[1].x, ear[1].y, ear[2].x, ear[2].y) &&
            this._pointInTri2D(bx, by, ear[0].x, ear[0].y, ear[1].x, ear[1].y, ear[2].x, ear[2].y) &&
            this._pointInTri2D(cx, cy, ear[0].x, ear[0].y, ear[1].x, ear[1].y, ear[2].x, ear[2].y)) {
          emitTri([ax, ay, az], [bx, by, bz], [cx, cy, cz], r, g, bl);
          break;
        }
        const clipped = this._clipTriangleToConvexTri2D(ax, ay, az, bx, by, bz, cx, cy, cz, ear);
        if (!clipped || clipped.length < 3) continue;
        for (let k = 1; k < clipped.length - 1; k++) {
          emitTri(clipped[0], clipped[k], clipped[k + 1], r, g, bl);
        }
      }
    }

    if (outTris < 1) return geom;
    const flatIdx = new Uint32Array(outTris * 3);
    for (let i = 0; i < outTris * 3; i++) flatIdx[i] = i;
    return this._clusterVerticesSpatial(
      outPos.subarray(0, outTris * 9),
      flatIdx,
      outCol.subarray(0, outTris * 3),
      Math.max(1e-4, weldCellSize),
      'first'
    );
  },

  _polyArea2D(poly) {
    if (!poly || poly.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
  },

  _splitConvexPolyByLine2D(poly, p0, p1) {
    const ex = p1.x - p0.x;
    const ey = p1.y - p0.y;
    const posOut = [];
    const negOut = [];
    const n = poly.length;
    if (n < 3) return { posOut: null, negOut: null };

    const eps = 1e-7;
    let prev = poly[n - 1];
    let prevD = ex * (prev[1] - p0.y) - ey * (prev[0] - p0.x);
    let prevPos = prevD >= -eps;
    let prevNeg = prevD <= eps;

    for (let i = 0; i < n; i++) {
      const cur = poly[i];
      const curD = ex * (cur[1] - p0.y) - ey * (cur[0] - p0.x);
      const curPos = curD >= -eps;
      const curNeg = curD <= eps;

      let ipt = null;
      const getIpt = () => {
        if (!ipt) {
          const denom = prevD - curD;
          const t = Math.abs(denom) > 1e-12 ? (prevD / denom) : 0;
          ipt = [
            prev[0] + t * (cur[0] - prev[0]),
            prev[1] + t * (cur[1] - prev[1]),
            prev[2] + t * (cur[2] - prev[2])
          ];
        }
        return ipt;
      };

      if (curPos) {
        if (!prevPos) posOut.push(getIpt());
        posOut.push(cur);
      } else if (prevPos) {
        posOut.push(getIpt());
      }

      if (curNeg) {
        if (!prevNeg) negOut.push(getIpt());
        negOut.push(cur);
      } else if (prevNeg) {
        negOut.push(getIpt());
      }

      prev = cur;
      prevD = curD;
      prevPos = curPos;
      prevNeg = curNeg;
    }

    return {
      posOut: posOut.length >= 3 && this._polyArea2D(posOut) > 1e-9 ? posOut : null,
      negOut: negOut.length >= 3 && this._polyArea2D(negOut) > 1e-9 ? negOut : null
    };
  },

  _subtractConvexTri2D(poly, ear) {
    const outsidePieces = [];
    let inside = poly;
    for (let e = 0; e < 3; e++) {
      const { posOut, negOut } = this._splitConvexPolyByLine2D(inside, ear[e], ear[(e + 1) % 3]);
      if (negOut) outsidePieces.push(negOut);
      if (!posOut) {
        inside = null;
        break;
      }
      inside = posOut;
    }
    return outsidePieces;
  },

  /**
   * Exact 2D Polygon Subtraction ("✂️ Cut Inside", Issue #427):
   * Removes everything inside the drawn polygon(s) while slicing crossing triangles
   * cleanly along exact polygon edges with interpolated Z and welding cut vertices.
   */
  subtractPolygonFromMeshXY(geom, polyOrPolys, weldCellSize = 0.01) {
    if (!geom || !geom.positions || !geom.indices || !Array.isArray(polyOrPolys) || polyOrPolys.length === 0) {
      return geom;
    }
    const polyList = Array.isArray(polyOrPolys[0]) ? polyOrPolys : [polyOrPolys];
    const ears = [];
    for (let pi = 0; pi < polyList.length; pi++) {
      const p = polyList[pi];
      if (!Array.isArray(p) || p.length < 3) continue;
      const triList = this._triangulatePolygon2D(p);
      for (let ti = 0; ti < triList.length; ti++) ears.push(triList[ti]);
    }
    if (ears.length === 0) return geom;

    let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
    const earBounds = ears.map(([a, b, c]) => {
      const minX = Math.min(a.x, b.x, c.x);
      const maxX = Math.max(a.x, b.x, c.x);
      const minY = Math.min(a.y, b.y, c.y);
      const maxY = Math.max(a.y, b.y, c.y);
      if (minX < pMinX) pMinX = minX;
      if (maxX > pMaxX) pMaxX = maxX;
      if (minY < pMinY) pMinY = minY;
      if (maxY > pMaxY) pMaxY = maxY;
      return { minX, maxX, minY, maxY };
    });

    const pos = geom.positions;
    const idx = geom.indices;
    const cols = geom.triColors;
    const triCount = Math.floor(idx.length / 3);

    let outCap = Math.max(128, triCount + 4096);
    let outPos = new Float32Array(outCap * 9);
    let outCol = new Float32Array(outCap * 3);
    let outTris = 0;

    const ensureCap = (neededTris) => {
      if (neededTris <= outCap) return;
      while (outCap < neededTris) outCap *= 2;
      const nextPos = new Float32Array(outCap * 9);
      nextPos.set(outPos.subarray(0, outTris * 9), 0);
      outPos = nextPos;
      const nextCol = new Float32Array(outCap * 3);
      nextCol.set(outCol.subarray(0, outTris * 3), 0);
      outCol = nextCol;
    };

    const emitTri = (v0, v1, v2, r, g, bl) => {
      ensureCap(outTris + 1);
      const pOff = outTris * 9;
      outPos[pOff] = v0[0]; outPos[pOff + 1] = v0[1]; outPos[pOff + 2] = v0[2];
      outPos[pOff + 3] = v1[0]; outPos[pOff + 4] = v1[1]; outPos[pOff + 5] = v1[2];
      outPos[pOff + 6] = v2[0]; outPos[pOff + 7] = v2[1]; outPos[pOff + 8] = v2[2];
      const cOff = outTris * 3;
      outCol[cOff] = r; outCol[cOff + 1] = g; outCol[cOff + 2] = bl;
      outTris++;
    };

    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3;
      const ib = idx[t * 3 + 1] * 3;
      const ic = idx[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      const r = cols[t * 3], g = cols[t * 3 + 1], bl = cols[t * 3 + 2];

      const tMinX = Math.min(ax, bx, cx);
      const tMaxX = Math.max(ax, bx, cx);
      const tMinY = Math.min(ay, by, cy);
      const tMaxY = Math.max(ay, by, cy);

      // O(1) fast-path: triangle completely outside cutout polygon's AABB -> keep untouched
      if (tMaxX < pMinX || tMinX > pMaxX || tMaxY < pMinY || tMinY > pMaxY) {
        emitTri([ax, ay, az], [bx, by, bz], [cx, cy, cz], r, g, bl);
        continue;
      }

      let remaining = [[[ax, ay, az], [bx, by, bz], [cx, cy, cz]]];
      for (let ei = 0; ei < ears.length && remaining.length > 0; ei++) {
        const eb = earBounds[ei];
        if (tMaxX < eb.minX || tMinX > eb.maxX || tMaxY < eb.minY || tMinY > eb.maxY) continue;
        const ear = ears[ei];
        const nextRemaining = [];
        for (let ri = 0; ri < remaining.length; ri++) {
          const pieces = this._subtractConvexTri2D(remaining[ri], ear);
          for (let pi = 0; pi < pieces.length; pi++) nextRemaining.push(pieces[pi]);
        }
        remaining = nextRemaining;
      }

      for (let ri = 0; ri < remaining.length; ri++) {
        const poly = remaining[ri];
        for (let k = 1; k < poly.length - 1; k++) {
          emitTri(poly[0], poly[k], poly[k + 1], r, g, bl);
        }
      }
    }

    if (outTris < 1) return geom;
    const flatIdx = new Uint32Array(outTris * 3);
    for (let i = 0; i < outTris * 3; i++) flatIdx[i] = i;
    return this._clusterVerticesSpatial(
      outPos.subarray(0, outTris * 9),
      flatIdx,
      outCol.subarray(0, outTris * 3),
      Math.max(1e-4, weldCellSize),
      'first'
    );
  },

  preparePrintGeometry(rawMesh, opts = {}) {
    if (!rawMesh || !rawMesh.positions || !rawMesh.indices) return null;
    const maxDimensionMm = Math.max(20, Math.min(500, Number(opts.maxDimensionMm) || 220));
    const targetLengthMm = Number.isFinite(Number(opts.targetLengthMm)) && Number(opts.targetLengthMm) >= 20
      ? Math.max(20, Math.min(500, Number(opts.targetLengthMm)))
      : null;
    const lockAspect = opts.lockAspect !== false;
    const sizeDriver = opts.sizeDriver || 'max'; // 'max' | 'width' | 'length'
    const zExaggeration = Math.max(0.25, Math.min(5.0, Number(opts.zExaggeration) || 1.0));
    const alreadyZUp = Boolean(rawMesh.alreadyZUp || opts.alreadyZUp);
    const maxTriangles = opts.maxTriangles !== undefined ? Number(opts.maxTriangles) : this.DEFAULT_MAX_TRIANGLES;

    const srcPos = rawMesh.positions;
    const vCount = Math.floor(srcPos.length / 3);
    const originalTriCount = Math.floor(rawMesh.indices.length / 3);
    const zUpPos = new Float32Array(vCount * 3);

    for (let i = 0; i < vCount; i++) {
      const sx = srcPos[i * 3];
      const sy = srcPos[i * 3 + 1];
      const sz = srcPos[i * 3 + 2];
      // Three.js Y-up -> 3D Print Z-up: (x, y, z) -> (x, -z, y)
      zUpPos[i * 3] = sx;
      zUpPos[i * 3 + 1] = alreadyZUp ? sy : -sz;
      zUpPos[i * 3 + 2] = alreadyZUp ? sz : sy;
    }

    let working = {
      positions: zUpPos,
      indices: rawMesh.indices,
      triColors: rawMesh.triColors
    };

    // Apply any user-drawn Top-Down Polygon Cuts in raw Z-up space BEFORE scaling & decimation
    // so the cut piece scales cleanly to the desired print dimensions and preserves full detail!
    const rawPolys = Array.isArray(opts.cropPolygonsRaw) ? opts.cropPolygonsRaw : [];
    if (rawPolys.length > 0) {
      const rawBounds = this.computeBounds(working.positions);
      const rawWeld = Math.max(1e-4, Math.max(rawBounds.sizeX, rawBounds.sizeY) * 1e-5);
      for (let pi = 0; pi < rawPolys.length; pi++) {
        const entry = rawPolys[pi];
        if (entry && !Array.isArray(entry) && entry.mode === 'cut_inside' && Array.isArray(entry.polys) && entry.polys.length > 0) {
          working = this.subtractPolygonFromMeshXY(working, entry.polys, rawWeld);
        } else if (Array.isArray(entry) && entry.length > 0) {
          working = this.clipMeshToPolygonXY(working, entry, rawWeld);
        } else if (entry && Array.isArray(entry.polys) && entry.polys.length > 0) {
          working = this.clipMeshToPolygonXY(working, entry.polys, rawWeld);
        }
      }
    }

    const b = this.computeBounds(working.positions);
    const spanX = Math.max(1e-6, b.sizeX);
    const spanY = Math.max(1e-6, b.sizeY);
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;

    let scaleX, scaleY;
    if (sizeDriver === 'scale' && Number(opts.scaleDenominator) > 0) {
      // Exact Architectural / Hobby Scale mode (Issue #435): 1:N from real-world source units (default meters)
      const unitMeters = this.SOURCE_UNIT_METERS[opts.sourceUnit || 'm'] || 1.0;
      const denom = Math.max(1, Math.min(5000, Number(opts.scaleDenominator)));
      const s = (1000 * unitMeters) / denom;
      scaleX = s; scaleY = s;
    } else if (!lockAspect && targetLengthMm) {
      scaleX = maxDimensionMm / spanX;
      scaleY = targetLengthMm / spanY;
    } else if (sizeDriver === 'length' && targetLengthMm) {
      const s = targetLengthMm / spanY;
      scaleX = s; scaleY = s;
    } else if (sizeDriver === 'width') {
      const s = maxDimensionMm / spanX;
      scaleX = s; scaleY = s;
    } else {
      const s = maxDimensionMm / Math.max(spanX, spanY);
      scaleX = s; scaleY = s;
    }
    const scaleZ = ((scaleX + scaleY) * 0.5) * zExaggeration;

    const wvCount = Math.floor(working.positions.length / 3);
    const mmPos = new Float32Array(wvCount * 3);
    for (let i = 0; i < wvCount; i++) {
      mmPos[i * 3] = (working.positions[i * 3] - cx) * scaleX;
      mmPos[i * 3 + 1] = (working.positions[i * 3 + 1] - cy) * scaleY;
      mmPos[i * 3 + 2] = (working.positions[i * 3 + 2] - b.minZ) * scaleZ;
    }

    working = {
      positions: mmPos,
      indices: working.indices,
      triColors: working.triColors
    };

    // Apply optional Ground Cut Z % (only when Remove Ground is OFF; Remove Ground runs exact horizontal Z-plane slicing)
    if (opts.crop && !opts.removeGround) {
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
    result.scaleTransform = { cx, cy, minZ: b.minZ, scaleX, scaleY, scaleZ };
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
  // 3.5 Ground Apron Removal, Foliage Cleanup & Overhang Cleanup (Issue #422)
  // ---------------------------------------------------------------------------

  clipMeshAboveZ(geom, cutZ, weldCellSize = 0.01) {
    if (!geom || !geom.positions || !geom.indices) return geom;
    const pos = geom.positions;
    const idx = geom.indices;
    const cols = geom.triColors;
    const triCount = Math.floor(idx.length / 3);
    if (triCount < 1) return geom;

    let outCap = Math.max(128, triCount + 1024);
    let outPos = new Float32Array(outCap * 9);
    let outCol = new Float32Array(outCap * 3);
    let outTris = 0;

    const ensureCap = (needed) => {
      if (needed <= outCap) return;
      while (outCap < needed) outCap *= 2;
      const np = new Float32Array(outCap * 9);
      np.set(outPos.subarray(0, outTris * 9), 0);
      outPos = np;
      const nc = new Float32Array(outCap * 3);
      nc.set(outCol.subarray(0, outTris * 3), 0);
      outCol = nc;
    };

    const emitTri = (v0, v1, v2, r, g, b) => {
      ensureCap(outTris + 1);
      const pOff = outTris * 9;
      outPos[pOff] = v0[0]; outPos[pOff + 1] = v0[1]; outPos[pOff + 2] = v0[2];
      outPos[pOff + 3] = v1[0]; outPos[pOff + 4] = v1[1]; outPos[pOff + 5] = v1[2];
      outPos[pOff + 6] = v2[0]; outPos[pOff + 7] = v2[1]; outPos[pOff + 8] = v2[2];
      const cOff = outTris * 3;
      outCol[cOff] = r; outCol[cOff + 1] = g; outCol[cOff + 2] = b;
      outTris++;
    };

    const eps = 1e-5;
    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
      const v0 = [pos[ia], pos[ia + 1], pos[ia + 2]];
      const v1 = [pos[ib], pos[ib + 1], pos[ib + 2]];
      const v2 = [pos[ic], pos[ic + 1], pos[ic + 2]];
      const d0 = v0[2] - cutZ, d1 = v1[2] - cutZ, d2 = v2[2] - cutZ;
      if (d0 <= eps && d1 <= eps && d2 <= eps) continue; // completely at or below ground cut plane

      const r = cols[t * 3], g = cols[t * 3 + 1], b = cols[t * 3 + 2];
      if (d0 >= -eps && d1 >= -eps && d2 >= -eps) {
        emitTri(v0, v1, v2, r, g, b);
        continue;
      }

      // 1-plane Sutherland-Hodgman clip against z >= cutZ
      const poly = [v0, v1, v2];
      const dists = [d0, d1, d2];
      const clipped = [];
      for (let i = 0; i < 3; i++) {
        const prev = poly[(i + 2) % 3];
        const prevD = dists[(i + 2) % 3];
        const cur = poly[i];
        const curD = dists[i];
        const prevIn = prevD >= -eps;
        const curIn = curD >= -eps;
        if (curIn) {
          if (!prevIn) {
            const denom = prevD - curD;
            const frac = Math.abs(denom) > 1e-12 ? (prevD / denom) : 0;
            clipped.push([
              prev[0] + frac * (cur[0] - prev[0]),
              prev[1] + frac * (cur[1] - prev[1]),
              cutZ
            ]);
          }
          clipped.push(cur);
        } else if (prevIn) {
          const denom = prevD - curD;
          const frac = Math.abs(denom) > 1e-12 ? (prevD / denom) : 0;
          clipped.push([
            prev[0] + frac * (cur[0] - prev[0]),
            prev[1] + frac * (cur[1] - prev[1]),
            cutZ
          ]);
        }
      }
      if (clipped.length >= 3) {
        for (let k = 1; k < clipped.length - 1; k++) {
          emitTri(clipped[0], clipped[k], clipped[k + 1], r, g, b);
        }
      }
    }

    if (outTris < 4) return geom;
    const flatIdx = new Uint32Array(outTris * 3);
    for (let i = 0; i < outTris * 3; i++) flatIdx[i] = i;
    const welded = this._clusterVerticesSpatial(
      outPos.subarray(0, outTris * 9),
      flatIdx,
      outCol.subarray(0, outTris * 3),
      Math.max(1e-4, weldCellSize),
      'first'
    );
    const nb = this.computeBounds(welded.positions);
    for (let i = 2; i < welded.positions.length; i += 3) {
      welded.positions[i] -= nb.minZ;
    }
    return welded;
  },

  /**
   * Re-centers and rescales a trimmed geometry back to the user's target print size
   * while preserving exact 1:1 XYZ proportions (when lockAspect is on), returning
   * the affine delta so _lastScaleTransform stays exact for Cut / Keep Object.
   */
  rescaleGeometryToTarget(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices) return { geom, delta: null };
    const b = this.computeBounds(geom.positions);
    const spanX = b.sizeX;
    const spanY = b.sizeY;
    if (spanX < 1e-4 || spanY < 1e-4) return { geom, delta: null };

    const maxDimensionMm = Math.max(20, Math.min(500, Number(opts.maxDimensionMm) || 220));
    const targetLengthMm = Number.isFinite(Number(opts.targetLengthMm)) && Number(opts.targetLengthMm) >= 20
      ? Math.max(20, Math.min(500, Number(opts.targetLengthMm)))
      : null;
    const lockAspect = opts.lockAspect !== false;
    const sizeDriver = opts.sizeDriver || 'max';

    let rScaleX, rScaleY;
    if (sizeDriver === 'scale') {
      // Exact Architectural Scale mode (Issue #435): NEVER re-stretch after removing ground/debris; only re-center!
      rScaleX = 1.0;
      rScaleY = 1.0;
    } else if (!lockAspect && targetLengthMm) {
      rScaleX = maxDimensionMm / spanX;
      rScaleY = targetLengthMm / spanY;
    } else if (sizeDriver === 'length' && targetLengthMm) {
      const s = targetLengthMm / spanY;
      rScaleX = s; rScaleY = s;
    } else if (sizeDriver === 'width') {
      const s = maxDimensionMm / spanX;
      rScaleX = s; rScaleY = s;
    } else {
      const s = maxDimensionMm / Math.max(spanX, spanY);
      rScaleX = s; rScaleY = s;
    }
    const rScaleZ = (rScaleX + rScaleY) * 0.5;
    const midX = (b.minX + b.maxX) * 0.5;
    const midY = (b.minY + b.maxY) * 0.5;

    if (Math.abs(rScaleX - 1) < 1e-4 && Math.abs(rScaleY - 1) < 1e-4 && Math.abs(midX) < 1e-3 && Math.abs(midY) < 1e-3 && Math.abs(b.minZ) < 1e-3) {
      return { geom, delta: null };
    }

    const src = geom.positions;
    const outPos = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 3) {
      outPos[i] = (src[i] - midX) * rScaleX;
      outPos[i + 1] = (src[i + 1] - midY) * rScaleY;
      outPos[i + 2] = (src[i + 2] - b.minZ) * rScaleZ;
    }
    return {
      geom: {
        positions: outPos,
        indices: geom.indices,
        triColors: geom.triColors
      },
      delta: { midX, midY, minZ: b.minZ, rScaleX, rScaleY, rScaleZ }
    };
  },

  removeGroundApron(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices) return geom;
    const b = this.computeBounds(geom.positions);
    if (b.sizeZ < 1.0) return geom;
    const zMinPct = Math.max(0, Math.min(60, Number(opts.zMinPct ?? 0)));

    // Explicit user Ground Cut Z %: clean horizontal Z-plane slice
    if (zMinPct > 0) {
      const cutZ = b.minZ + b.sizeZ * (zMinPct / 100);
      let sliced = this.clipMeshAboveZ(geom, cutZ, 0.01);
      if (sliced && sliced.indices.length >= 9) {
        sliced = this.removeFloatingIslands(sliced, 0.05);
      }
      return sliced || geom;
    }

    // Auto mode (zMinPct === 0, Issue #424):
    // Peel contiguous outer near-horizontal ground/lawn apron triangles right up to
    // steep building walls (|nz| < 0.68) instead of slicing 20th-percentile vertex Z,
    // so cropped houses keep 100% of their first-floor walls while wide lawns are removed.
    const pos = geom.positions;
    const idx = geom.indices;
    const cols = geom.triColors;
    const triCount = Math.floor(idx.length / 3);
    if (triCount < 8) return geom;

    const lowGroundMaxZ = b.minZ + b.sizeZ * 0.18;
    const isLowFlat = new Uint8Array(triCount);
    const triCz = new Float32Array(triCount);
    const triAreaXY = new Float32Array(triCount);
    let totalAreaXY = 0;
    let lowFlatArea = 0;
    const HIST_BINS = 48;
    const zHist = new Float32Array(HIST_BINS);
    const lowSpan = Math.max(1e-6, lowGroundMaxZ - b.minZ);

    // Build a fast 64x64 XY max-Z envelope grid by stamping elevated triangle footprints
    // so covered porch floors sitting directly underneath a roof/porch overhang are NEVER peeled as outdoor lawn (Issue #426)
    const covGridN = 64;
    const covMaxZ = new Float32Array(covGridN * covGridN);
    covMaxZ.fill(-Infinity);
    const invSpanX = b.sizeX > 1e-6 ? (covGridN - 1) / b.sizeX : 0;
    const invSpanY = b.sizeY > 1e-6 ? (covGridN - 1) / b.sizeY : 0;
    const roofOverhangClearZ = b.sizeZ * 0.12;
    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
      const triMaxZ = Math.max(pos[ia + 2], pos[ib + 2], pos[ic + 2]);
      if (triMaxZ <= b.minZ + roofOverhangClearZ) continue;
      const x0 = Math.max(0, Math.min(covGridN - 1, Math.floor((Math.min(pos[ia], pos[ib], pos[ic]) - b.minX) * invSpanX)));
      const x1 = Math.max(0, Math.min(covGridN - 1, Math.ceil((Math.max(pos[ia], pos[ib], pos[ic]) - b.minX) * invSpanX)));
      const y0 = Math.max(0, Math.min(covGridN - 1, Math.floor((Math.min(pos[ia + 1], pos[ib + 1], pos[ic + 1]) - b.minY) * invSpanY)));
      const y1 = Math.max(0, Math.min(covGridN - 1, Math.ceil((Math.max(pos[ia + 1], pos[ib + 1], pos[ic + 1]) - b.minY) * invSpanY)));
      for (let gy = y0; gy <= y1; gy++) {
        const rowOff = gy * covGridN;
        for (let gx = x0; gx <= x1; gx++) {
          if (triMaxZ > covMaxZ[rowOff + gx]) covMaxZ[rowOff + gx] = triMaxZ;
        }
      }
    }

    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-10) continue;
      const unz = nz / len;
      const areaXY = Math.abs(nz) * 0.5;
      const meanZ = (az + bz + cz) / 3;
      triCz[t] = meanZ;
      triAreaXY[t] = areaXY;
      totalAreaXY += areaXY;

      if (unz >= 0.68 && meanZ <= lowGroundMaxZ) {
        const mx = (ax + bx + cx) / 3;
        const my = (ay + by + cy) / 3;
        const gx = Math.max(0, Math.min(covGridN - 1, Math.round((mx - b.minX) * invSpanX)));
        const gy = Math.max(0, Math.min(covGridN - 1, Math.round((my - b.minY) * invSpanY)));
        const isCoveredPorchFloor = covMaxZ[gy * covGridN + gx] > (meanZ + roofOverhangClearZ);
        if (!isCoveredPorchFloor) {
          isLowFlat[t] = 1;
          lowFlatArea += areaXY;
          const bin = Math.max(0, Math.min(HIST_BINS - 1, Math.floor(((meanZ - b.minZ) / lowSpan) * HIST_BINS)));
          zHist[bin] += areaXY;
        }
      }
    }

    const edgeTable = this._buildUndirectedEdgeTable(idx, triCount);
    const adj = new Int32Array(triCount * 3);
    adj.fill(-1);
    const adjLen = new Uint8Array(triCount);
    const isBndTri = new Uint8Array(triCount);
    for (let s = 0; s < edgeTable.cap; s++) {
      if (edgeTable.keyU[s] === -1) continue;
      const t0 = edgeTable.tri0[s];
      const t1 = edgeTable.tri1[s];
      if (edgeTable.count[s] === 1 && t0 !== -1) {
        isBndTri[t0] = 1;
      } else if (edgeTable.count[s] >= 2 && t0 !== -1 && t1 !== -1) {
        if (adjLen[t0] < 3) adj[t0 * 3 + adjLen[t0]++] = t1;
        if (adjLen[t1] < 3) adj[t1 * 3 + adjLen[t1]++] = t0;
      }
    }

    // Dominant flat-ground elevation mode (only used when significant flat ground exists)
    let peakBin = 0, peakVal = 0;
    for (let k = 0; k < HIST_BINS; k++) {
      if (zHist[k] > peakVal) { peakVal = zHist[k]; peakBin = k; }
    }
    const groundModeZ = b.minZ + ((peakBin + 0.5) / HIST_BINS) * lowSpan;
    const hasWideLawn = totalAreaXY > 1e-6 && (lowFlatArea / totalAreaXY) >= 0.04;
    const modeTol = Math.max(0.5, b.sizeZ * 0.025);

    // Flood-fill peel outer low flat ground triangles (stops immediately at vertical walls)
    const isPeeled = new Uint8Array(triCount);
    const queue = new Int32Array(triCount);
    let head = 0, tail = 0;
    for (let t = 0; t < triCount; t++) {
      if (!isLowFlat[t]) continue;
      if (isBndTri[t] || (hasWideLawn && Math.abs(triCz[t] - groundModeZ) <= modeTol)) {
        isPeeled[t] = 1;
        queue[tail++] = t;
      }
    }
    while (head < tail) {
      const cur = queue[head++];
      const base = cur * 3;
      const len = adjLen[cur];
      for (let k = 0; k < len; k++) {
        const nb = adj[base + k];
        if (isLowFlat[nb] && !isPeeled[nb]) {
          isPeeled[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }

    let working = geom;
    if (tail > 0 && triCount - tail >= 4) {
      const keepCount = triCount - tail;
      const keepIdx = new Uint32Array(keepCount * 3);
      const keepCol = new Float32Array(keepCount * 3);
      let kp = 0;
      for (let t = 0; t < triCount; t++) {
        if (isPeeled[t]) continue;
        keepIdx[kp * 3] = idx[t * 3];
        keepIdx[kp * 3 + 1] = idx[t * 3 + 1];
        keepIdx[kp * 3 + 2] = idx[t * 3 + 2];
        keepCol[kp * 3] = cols[t * 3];
        keepCol[kp * 3 + 1] = cols[t * 3 + 1];
        keepCol[kp * 3 + 2] = cols[t * 3 + 2];
        kp++;
      }
      working = this._compactMesh(pos, keepIdx, keepCol);
      if (working && working.indices.length >= 9) {
        working = this.removeFloatingIslands(working, 0.05);
      }
      if (working && working.positions) {
        const nb = this.computeBounds(working.positions);
        if (Math.abs(nb.minZ) > 1e-5) {
          const zPos = new Float32Array(working.positions);
          for (let i = 2; i < zPos.length; i += 3) zPos[i] -= nb.minZ;
          working = { positions: zPos, indices: working.indices, triColors: working.triColors };
        }
      }
      return working || geom;
    }

    // Fallback when no outer flat apron exists: minimal bottom skim (<= 1.2% height) to clear ragged low clutter
    const gentleCutZ = b.minZ + Math.max(0.3, Math.min(1.2, b.sizeZ * 0.012));
    let skimmed = this.clipMeshAboveZ(geom, gentleCutZ, 0.01);
    if (skimmed && skimmed.indices.length >= 9) {
      skimmed = this.removeFloatingIslands(skimmed, 0.05);
    }
    return skimmed || geom;
  },

  /**
   * Removes house-hugging bushes & foliage (Issues #422, #424):
   * 1. Detects ONLY genuinely green vegetation clusters (strict green dominance + chroma,
   *    never flagging dark/shaded gray walls or porch recesses).
   * 2. Keeps all non-foliage house wall, roof, and ground boundary vertices 100% pinned.
   * 3. Retracts bush interiors smoothly via O(V) multi-source BFS boundary interpolation
   *    followed by 30-pass Gauss-Seidel SOR (w = 1.45) 3D harmonic fairing — eliminating
   *    vertical "melting" curtains and working across any triangle density.
   */
  removeHuggingFoliage(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices || !geom.triColors) return geom;
    const vCount = Math.floor(geom.positions.length / 3);
    const triCount = Math.floor(geom.indices.length / 3);
    if (triCount < 8) return geom;

    const srcPos = geom.positions;
    const idx = geom.indices;
    const cols = geom.triColors;
    const b = this.computeBounds(srcPos);
    const foliageMaxZ = b.minZ + b.sizeZ * Number(opts.maxHeightRatio ?? 0.55);

    // 1. Strict green-vegetation triangle classification (zero false triggers on dark/gray walls)
    const isVegRaw = new Uint8Array(triCount);
    let vegRawCount = 0;
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], bIdx = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const meanZ = (srcPos[a * 3 + 2] + srcPos[bIdx * 3 + 2] + srcPos[c * 3 + 2]) / 3;
      if (meanZ > foliageMaxZ || meanZ <= b.minZ + 0.05) continue;

      const r = cols[t * 3], g = cols[t * 3 + 1], bl = cols[t * 3 + 2];
      const exg = 2 * g - r - bl;
      const maxC = Math.max(r, g, bl);
      const minC = Math.min(r, g, bl);
      const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      if (g > r * 1.12 && g > bl * 1.10 && exg > 0.08 && sat > 0.16 && luma > 0.05 && luma < 0.78) {
        isVegRaw[t] = 1;
        vegRawCount++;
      }
    }
    if (vegRawCount === 0) return geom;

    // 2. Build edge table + triangle adjacency and keep only connected vegetation clusters
    const edgeTable = this._buildUndirectedEdgeTable(idx, triCount);
    const tAdj = new Int32Array(triCount * 3);
    tAdj.fill(-1);
    const tAdjLen = new Uint8Array(triCount);
    const vDeg = new Uint32Array(vCount);

    for (let s = 0; s < edgeTable.cap; s++) {
      const u = edgeTable.keyU[s];
      if (u === -1) continue;
      const v = edgeTable.keyV[s];
      vDeg[u]++;
      vDeg[v]++;
      if (edgeTable.count[s] >= 2) {
        const t0 = edgeTable.tri0[s], t1 = edgeTable.tri1[s];
        if (t0 !== -1 && t1 !== -1) {
          if (tAdjLen[t0] < 3) tAdj[t0 * 3 + tAdjLen[t0]++] = t1;
          if (tAdjLen[t1] < 3) tAdj[t1 * 3 + tAdjLen[t1]++] = t0;
        }
      }
    }

    const isVeg = new Uint8Array(triCount);
    const tVisited = new Uint8Array(triCount);
    const tQueue = new Int32Array(triCount);
    const minClusterTris = triCount < 2000 ? 2 : 4;
    let acceptedVegTris = 0;

    for (let start = 0; start < triCount; start++) {
      if (!isVegRaw[start] || tVisited[start]) continue;
      let head = 0, tail = 0;
      tVisited[start] = 1;
      tQueue[tail++] = start;
      while (head < tail) {
        const cur = tQueue[head++];
        const base = cur * 3;
        const len = tAdjLen[cur];
        for (let k = 0; k < len; k++) {
          const nb = tAdj[base + k];
          if (isVegRaw[nb] && !tVisited[nb]) {
            tVisited[nb] = 1;
            tQueue[tail++] = nb;
          }
        }
      }
      if (tail >= minClusterTris) {
        for (let q = 0; q < tail; q++) isVeg[tQueue[q]] = 1;
        acceptedVegTris += tail;
      }
    }
    if (acceptedVegTris === 0) return geom;

    // 3. Identify strictly interior foliage vertices (keep all house wall & ground boundary vertices pinned)
    const vFoliageVotes = new Uint16Array(vCount);
    const vTotalVotes = new Uint16Array(vCount);
    const vBgColSum = new Float32Array(vCount * 3);
    const vBgColCnt = new Uint16Array(vCount);

    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], bIdx = idx[t * 3 + 1], c = idx[t * 3 + 2];
      vTotalVotes[a]++; vTotalVotes[bIdx]++; vTotalVotes[c]++;
      if (isVeg[t]) {
        vFoliageVotes[a]++; vFoliageVotes[bIdx]++; vFoliageVotes[c]++;
      } else {
        const r = cols[t * 3], g = cols[t * 3 + 1], bl = cols[t * 3 + 2];
        vBgColSum[a * 3] += r; vBgColSum[a * 3 + 1] += g; vBgColSum[a * 3 + 2] += bl; vBgColCnt[a]++;
        vBgColSum[bIdx * 3] += r; vBgColSum[bIdx * 3 + 1] += g; vBgColSum[bIdx * 3 + 2] += bl; vBgColCnt[bIdx]++;
        vBgColSum[c * 3] += r; vBgColSum[c * 3 + 1] += g; vBgColSum[c * 3 + 2] += bl; vBgColCnt[c]++;
      }
    }

    const vMovable = new Uint8Array(vCount);
    const movableList = [];
    for (let i = 0; i < vCount; i++) {
      if (vTotalVotes[i] === 0 || vFoliageVotes[i] === 0) continue;
      if ((vFoliageVotes[i] / vTotalVotes[i]) >= 0.60) {
        vMovable[i] = 1;
        movableList.push(i);
      }
    }
    if (movableList.length === 0) return geom;

    // 4. Build CSR vertex adjacency for fast O(V) BFS initialization & SOR harmonic fairing
    const vAdjStart = new Int32Array(vCount + 1);
    for (let i = 0; i < vCount; i++) vAdjStart[i + 1] = vAdjStart[i] + vDeg[i];
    const vAdj = new Int32Array(vAdjStart[vCount]);
    const vCur = new Int32Array(vAdjStart);
    for (let s = 0; s < edgeTable.cap; s++) {
      const u = edgeTable.keyU[s];
      if (u === -1) continue;
      const v = edgeTable.keyV[s];
      vAdj[vCur[u]++] = v;
      vAdj[vCur[v]++] = u;
    }

    const outPos = new Float32Array(srcPos);
    const outCol = new Float32Array(cols);

    // 5. Multi-source BFS from pinned boundary vertices to initialize bush interiors across any density
    const vDist = new Int32Array(vCount);
    vDist.fill(-1);
    const vQueue = new Int32Array(movableList.length);
    const vAnchorCol = new Float32Array(vCount * 3);
    const vAnchorColValid = new Uint8Array(vCount);
    let qHead = 0, qTail = 0;

    for (let mi = 0; mi < movableList.length; mi++) {
      const v = movableList[mi];
      const s = vAdjStart[v], e = vAdjStart[v + 1];
      let px = 0, py = 0, pz = 0, pCnt = 0;
      let cr = 0, cg = 0, cb = 0, cCnt = 0;
      for (let j = s; j < e; j++) {
        const nb = vAdj[j];
        if (!vMovable[nb]) {
          px += srcPos[nb * 3];
          py += srcPos[nb * 3 + 1];
          pz += srcPos[nb * 3 + 2];
          pCnt++;
          if (vBgColCnt[nb] > 0) {
            const invC = 1 / vBgColCnt[nb];
            cr += vBgColSum[nb * 3] * invC;
            cg += vBgColSum[nb * 3 + 1] * invC;
            cb += vBgColSum[nb * 3 + 2] * invC;
            cCnt++;
          }
        }
      }
      if (pCnt > 0) {
        vDist[v] = 1;
        outPos[v * 3] = px / pCnt;
        outPos[v * 3 + 1] = py / pCnt;
        outPos[v * 3 + 2] = Math.max(b.minZ, pz / pCnt);
        if (cCnt > 0) {
          vAnchorCol[v * 3] = cr / cCnt;
          vAnchorCol[v * 3 + 1] = cg / cCnt;
          vAnchorCol[v * 3 + 2] = cb / cCnt;
          vAnchorColValid[v] = 1;
        }
        vQueue[qTail++] = v;
      }
    }

    while (qHead < qTail) {
      const cur = vQueue[qHead++];
      const nextD = vDist[cur] + 1;
      const s = vAdjStart[cur], e = vAdjStart[cur + 1];
      for (let j = s; j < e; j++) {
        const nb = vAdj[j];
        if (!vMovable[nb] || vDist[nb] !== -1) continue;
        // Average all already-initialized neighbors so interior chords interpolate smoothly
        const ns = vAdjStart[nb], ne = vAdjStart[nb + 1];
        let px = 0, py = 0, pz = 0, pCnt = 0;
        let cr = 0, cg = 0, cb = 0, cCnt = 0;
        for (let k = ns; k < ne; k++) {
          const pnb = vAdj[k];
          if (!vMovable[pnb] || (vDist[pnb] !== -1 && vDist[pnb] < nextD)) {
            px += outPos[pnb * 3];
            py += outPos[pnb * 3 + 1];
            pz += outPos[pnb * 3 + 2];
            pCnt++;
            if (vAnchorColValid[pnb]) {
              cr += vAnchorCol[pnb * 3];
              cg += vAnchorCol[pnb * 3 + 1];
              cb += vAnchorCol[pnb * 3 + 2];
              cCnt++;
            }
          }
        }
        vDist[nb] = nextD;
        if (pCnt > 0) {
          outPos[nb * 3] = px / pCnt;
          outPos[nb * 3 + 1] = py / pCnt;
          outPos[nb * 3 + 2] = Math.max(b.minZ, pz / pCnt);
        }
        if (cCnt > 0) {
          vAnchorCol[nb * 3] = cr / cCnt;
          vAnchorCol[nb * 3 + 1] = cg / cCnt;
          vAnchorCol[nb * 3 + 2] = cb / cCnt;
          vAnchorColValid[nb] = 1;
        }
        vQueue[qTail++] = nb;
      }
    }

    // 6. 30-pass Gauss-Seidel SOR (omega = 1.45) 3D harmonic fairing on movable vertices
    const omega = 1.45;
    for (let iter = 0; iter < 30; iter++) {
      for (let mi = 0; mi < movableList.length; mi++) {
        const v = movableList[mi];
        if (vDist[v] === -1) continue; // detached green-only island handled by removeFloatingIslands
        const s = vAdjStart[v], e = vAdjStart[v + 1];
        const deg = e - s;
        if (deg === 0) continue;
        let ax = 0, ay = 0, az = 0;
        for (let j = s; j < e; j++) {
          const nb = vAdj[j];
          ax += outPos[nb * 3];
          ay += outPos[nb * 3 + 1];
          az += outPos[nb * 3 + 2];
        }
        const inv = 1 / deg;
        outPos[v * 3] += omega * (ax * inv - outPos[v * 3]);
        outPos[v * 3 + 1] += omega * (ay * inv - outPos[v * 3 + 1]);
        outPos[v * 3 + 2] = Math.max(b.minZ, outPos[v * 3 + 2] + omega * (az * inv - outPos[v * 3 + 2]));
      }
    }

    // 7. Blend retracted foliage triangle colors toward nearest non-foliage wall/ground boundary color
    for (let t = 0; t < triCount; t++) {
      if (!isVeg[t]) continue;
      const a = idx[t * 3], bIdx = idx[t * 3 + 1], c = idx[t * 3 + 2];
      let cr = 0, cg = 0, cb = 0, cnt = 0;
      const vs = [a, bIdx, c];
      for (let k = 0; k < 3; k++) {
        const vi = vs[k];
        if (vAnchorColValid[vi]) {
          cr += vAnchorCol[vi * 3]; cg += vAnchorCol[vi * 3 + 1]; cb += vAnchorCol[vi * 3 + 2]; cnt++;
        } else if (vBgColCnt[vi] > 0) {
          const invC = 1 / vBgColCnt[vi];
          cr += vBgColSum[vi * 3] * invC; cg += vBgColSum[vi * 3 + 1] * invC; cb += vBgColSum[vi * 3 + 2] * invC; cnt++;
        }
      }
      if (cnt > 0) {
        outCol[t * 3] = cr / cnt;
        outCol[t * 3 + 1] = cg / cnt;
        outCol[t * 3 + 2] = cb / cnt;
      }
    }

    return {
      positions: outPos,
      indices: new Uint32Array(idx),
      triColors: outCol
    };
  },

  /**
   * Overhang Cleanup (Issue #422):
   * - 'eaves': Lifts & smooths jagged downward-facing "icicle" spikes along roof eaves/soffits
   *   while keeping 3D overhangs intact.
   * - 'support_free': Re-projects onto a high-res 2.5D architectural heightfield over the exact
   *   footprint so roof eaves & porch roofs drop straight vertically for 100% support-free printing.
   */
  cleanupOverhangs(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices) return geom;
    const mode = opts.mode || 'off';
    if (mode === 'off') return geom;

    if (mode === 'support_free') {
      const gridSize = Math.max(96, Math.min(280, Number(opts.gridSize || 220)));
      const pos = geom.positions;
      const idx = geom.indices;
      const cols = geom.triColors;
      const triCount = Math.floor(idx.length / 3);
      const b = this.computeBounds(pos);
      const spanX = Math.max(1e-4, b.sizeX);
      const spanY = Math.max(1e-4, b.sizeY);
      const cellW = spanX / (gridSize - 1);
      const cellH = spanY / (gridSize - 1);
      const invW = 1 / cellW;
      const invH = 1 / cellH;
      const N = gridSize * gridSize;

      const gridZ = new Float32Array(N);
      gridZ.fill(-Infinity);
      const gridR = new Float32Array(N);
      const gridG = new Float32Array(N);
      const gridB = new Float32Array(N);

      // Exact barycentric max-Z + color rasterization
      for (let t = 0; t < triCount; t++) {
        const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
        const r = cols[t * 3], g = cols[t * 3 + 1], bl = cols[t * 3 + 2];

        const minGx = Math.max(0, Math.floor((Math.min(ax, bx, cx) - b.minX) * invW));
        const maxGx = Math.min(gridSize - 1, Math.ceil((Math.max(ax, bx, cx) - b.minX) * invW));
        const minGy = Math.max(0, Math.floor((Math.min(ay, by, cy) - b.minY) * invH));
        const maxGy = Math.min(gridSize - 1, Math.ceil((Math.max(ay, by, cy) - b.minY) * invH));

        const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(denom) < 1e-10) continue;
        const invDenom = 1 / denom;
        for (let gy = minGy; gy <= maxGy; gy++) {
          const py = b.minY + gy * cellH;
          const row = gy * gridSize;
          for (let gx = minGx; gx <= maxGx; gx++) {
            const px = b.minX + gx * cellW;
            const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) * invDenom;
            if (w0 < -1e-4) continue;
            const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) * invDenom;
            if (w1 < -1e-4) continue;
            const w2 = 1 - w0 - w1;
            if (w2 < -1e-4) continue;
            const z = w0 * az + w1 * bz + w2 * cz;
            const ci = row + gx;
            if (z > gridZ[ci]) {
              gridZ[ci] = z;
              gridR[ci] = r; gridG[ci] = g; gridB[ci] = bl;
            }
          }
        }
      }

      // Build clean indexed 2.5D surface mesh over occupied footprint cells
      const vertMap = new Int32Array(N);
      vertMap.fill(-1);
      let outVCount = 0;
      for (let i = 0; i < N; i++) {
        if (Number.isFinite(gridZ[i])) vertMap[i] = outVCount++;
      }
      if (outVCount < 4) return geom;

      const outPos = new Float32Array(outVCount * 3);
      for (let gy = 0; gy < gridSize; gy++) {
        const py = b.minY + gy * cellH;
        const row = gy * gridSize;
        for (let gx = 0; gx < gridSize; gx++) {
          const vi = vertMap[row + gx];
          if (vi === -1) continue;
          outPos[vi * 3] = b.minX + gx * cellW;
          outPos[vi * 3 + 1] = py;
          outPos[vi * 3 + 2] = gridZ[row + gx];
        }
      }

      const maxTris = (gridSize - 1) * (gridSize - 1) * 2;
      const outIdx = new Uint32Array(maxTris * 3);
      const outCol = new Float32Array(maxTris * 3);
      let outT = 0;

      for (let gy = 0; gy < gridSize - 1; gy++) {
        const r0 = gy * gridSize;
        const r1 = r0 + gridSize;
        for (let gx = 0; gx < gridSize - 1; gx++) {
          const v00 = vertMap[r0 + gx];
          const v10 = vertMap[r0 + gx + 1];
          const v01 = vertMap[r1 + gx];
          const v11 = vertMap[r1 + gx + 1];
          if (v00 !== -1 && v10 !== -1 && v11 !== -1) {
            outIdx[outT * 3] = v00; outIdx[outT * 3 + 1] = v10; outIdx[outT * 3 + 2] = v11;
            const ci = r0 + gx;
            outCol[outT * 3] = gridR[ci]; outCol[outT * 3 + 1] = gridG[ci]; outCol[outT * 3 + 2] = gridB[ci];
            outT++;
          }
          if (v00 !== -1 && v11 !== -1 && v01 !== -1) {
            outIdx[outT * 3] = v00; outIdx[outT * 3 + 1] = v11; outIdx[outT * 3 + 2] = v01;
            const ci = r1 + gx;
            outCol[outT * 3] = gridR[ci]; outCol[outT * 3 + 1] = gridG[ci]; outCol[outT * 3 + 2] = gridB[ci];
            outT++;
          }
        }
      }

      if (outT < 2) return geom;
      return this._compactMesh(outPos, outIdx.subarray(0, outT * 3), outCol.subarray(0, outT * 3));
    }

    // mode === 'eaves': Lift & smooth jagged downward-facing "icicle" overhang vertices
    const vCount = Math.floor(geom.positions.length / 3);
    const triCount = Math.floor(geom.indices.length / 3);
    const pos = new Float32Array(geom.positions);
    const idx = geom.indices;
    const isOverhangV = new Uint8Array(vCount);
    let overhangCount = 0;

    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], bIdx = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[bIdx * 3], by = pos[bIdx * 3 + 1], bz = pos[bIdx * 3 + 2];
      const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-10 && (nz / len) < -0.18) {
        if (!isOverhangV[a]) { isOverhangV[a] = 1; overhangCount++; }
        if (!isOverhangV[bIdx]) { isOverhangV[bIdx] = 1; overhangCount++; }
        if (!isOverhangV[c]) { isOverhangV[c] = 1; overhangCount++; }
      }
    }
    if (overhangCount === 0) return geom;

    const edgeTable = this._buildUndirectedEdgeTable(idx, triCount);
    const sumPos = new Float32Array(vCount * 3);
    const deg = new Uint16Array(vCount);

    for (let pass = 0; pass < 3; pass++) {
      sumPos.fill(0);
      deg.fill(0);
      for (let s = 0; s < edgeTable.cap; s++) {
        const u = edgeTable.keyU[s];
        if (u === -1) continue;
        const v = edgeTable.keyV[s];
        if (isOverhangV[u]) {
          sumPos[u * 3] += pos[v * 3];
          sumPos[u * 3 + 1] += pos[v * 3 + 1];
          sumPos[u * 3 + 2] += Math.max(pos[u * 3 + 2], pos[v * 3 + 2]); // lift drooping icicles upward
          if (deg[u] < 65535) deg[u]++;
        }
        if (isOverhangV[v]) {
          sumPos[v * 3] += pos[u * 3];
          sumPos[v * 3 + 1] += pos[u * 3 + 1];
          sumPos[v * 3 + 2] += Math.max(pos[v * 3 + 2], pos[u * 3 + 2]);
          if (deg[v] < 65535) deg[v]++;
        }
      }
      for (let i = 0; i < vCount; i++) {
        if (!isOverhangV[i] || deg[i] === 0) continue;
        const inv = 1 / deg[i];
        pos[i * 3] += 0.45 * (sumPos[i * 3] * inv - pos[i * 3]);
        pos[i * 3 + 1] += 0.45 * (sumPos[i * 3 + 1] * inv - pos[i * 3 + 1]);
        pos[i * 3 + 2] += 0.55 * (sumPos[i * 3 + 2] * inv - pos[i * 3 + 2]);
      }
    }

    return {
      positions: pos,
      indices: new Uint32Array(idx),
      triColors: new Float32Array(geom.triColors)
    };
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

  /**
   * Architectural Planar Wall & Roof Flattening (Issue #420):
   * Groups contiguous coplanar wall and roof triangles via normal-guided region
   * growing and snaps vertices onto fitted flat roof planes and strictly vertical
   * wall planes while keeping roof ridges and wall corners sharp & watertight.
   */
  flattenWallsAndRoofs(geom, opts = {}) {
    const strength = Math.max(0, Math.min(1, Number(opts.strength ?? 0)));
    if (!geom || !geom.positions || !geom.indices || strength <= 0) return geom;

    const vCount = Math.floor(geom.positions.length / 3);
    const triCount = Math.floor(geom.indices.length / 3);
    if (triCount < 8) return geom;

    const wallMaxDeg = Number(opts.wallAngleTolDeg ?? 16);
    const roofMaxDeg = Number(opts.roofAngleTolDeg ?? 16);
    const cosWallTol = Math.cos((wallMaxDeg * Math.PI) / 180);
    const cosRoofTol = Math.cos((roofMaxDeg * Math.PI) / 180);
    const cosSeedTol = Math.cos((18 * Math.PI) / 180);
    const cosWallClass = Math.cos((65 * Math.PI) / 180); // |nz| <= 0.4226 -> wall
    const minPatchTris = Math.max(4, Math.floor(Number(opts.minPatchTris ?? 6)));

    const srcPos = geom.positions;
    const idx = geom.indices;
    const b = this.computeBounds(srcPos);
    const groundRoofCutoffZ = b.minZ + Math.max(0.8, b.sizeZ * 0.12);
    // Plane-thickness gate: flattens local photogrammetry ripples without collapsing recessed porches/step-outs
    const maxPlaneOffsetMm = Number.isFinite(Number(opts.maxPlaneOffsetMm))
      ? Math.max(0.2, Number(opts.maxPlaneOffsetMm))
      : Math.max(0.8, Math.min(4.0, Math.max(b.sizeX, b.sizeY) * 0.025));

    const triNormals = new Float32Array(triCount * 3);
    const triAreas = new Float32Array(triCount);
    const triClass = new Uint8Array(triCount); // 0=ground, 1=wall, 2=roof

    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3] * 3;
      const b3 = idx[t * 3 + 1] * 3;
      const c = idx[t * 3 + 2] * 3;
      const ax = srcPos[a], ay = srcPos[a + 1], az = srcPos[a + 2];
      const bx = srcPos[b3], by = srcPos[b3 + 1], bz = srcPos[b3 + 2];
      const cx = srcPos[c], cy = srcPos[c + 1], cz = srcPos[c + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-10) continue;
      const inv = 1 / len;
      const unx = nx * inv, uny = ny * inv, unz = nz * inv;
      triNormals[t * 3] = unx;
      triNormals[t * 3 + 1] = uny;
      triNormals[t * 3 + 2] = unz;
      triAreas[t] = len * 0.5;

      const absNz = Math.abs(unz);
      const meanZ = (az + bz + cz) / 3;
      if (absNz <= cosWallClass) {
        triClass[t] = 1; // vertical wall
      } else if (meanZ > groundRoofCutoffZ) {
        triClass[t] = 2; // elevated roof / deck
      }
    }

    // Build flat triangle adjacency via undirected edge table
    const edgeTable = this._buildUndirectedEdgeTable(idx, triCount);
    const adj = new Int32Array(triCount * 3);
    adj.fill(-1);
    const adjLen = new Uint8Array(triCount);
    for (let s = 0; s < edgeTable.cap; s++) {
      if (edgeTable.keyU[s] === -1 || edgeTable.count[s] < 2) continue;
      const t0 = edgeTable.tri0[s];
      const t1 = edgeTable.tri1[s];
      if (t0 === -1 || t1 === -1) continue;
      if (adjLen[t0] < 3) adj[t0 * 3 + adjLen[t0]++] = t1;
      if (adjLen[t1] < 3) adj[t1 * 3 + adjLen[t1]++] = t0;
    }

    const visited = new Uint8Array(triCount);
    const queue = new Int32Array(triCount);
    const vSumPos = new Float32Array(vCount * 3);
    const vProjCount = new Uint16Array(vCount);
    const vSeenStamp = new Int32Array(vCount);
    let stamp = 0;

    for (let start = 0; start < triCount; start++) {
      const cls = triClass[start];
      if (cls === 0 || visited[start]) continue;
      const cosTol = cls === 1 ? cosWallTol : cosRoofTol;

      let head = 0, tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      const seedNx = triNormals[start * 3];
      const seedNy = triNormals[start * 3 + 1];
      const seedNz = triNormals[start * 3 + 2];
      const sia = idx[start * 3] * 3, sib = idx[start * 3 + 1] * 3, sic = idx[start * 3 + 2] * 3;
      const seedCx = (srcPos[sia] + srcPos[sib] + srcPos[sic]) / 3;
      const seedCy = (srcPos[sia + 1] + srcPos[sib + 1] + srcPos[sic + 1]) / 3;
      const seedCz = (srcPos[sia + 2] + srcPos[sib + 2] + srcPos[sic + 2]) / 3;

      let areaSum = 0;
      let cx = 0, cy = 0, cz = 0;
      let mnx = 0, mny = 0, mnz = 0;

      while (head < tail) {
        const cur = queue[head++];
        const area = triAreas[cur];
        const cnx = triNormals[cur * 3];
        const cny = triNormals[cur * 3 + 1];
        const cnz = triNormals[cur * 3 + 2];

        const ia = idx[cur * 3] * 3;
        const ib = idx[cur * 3 + 1] * 3;
        const ic = idx[cur * 3 + 2] * 3;
        areaSum += area;
        cx += ((srcPos[ia] + srcPos[ib] + srcPos[ic]) / 3) * area;
        cy += ((srcPos[ia + 1] + srcPos[ib + 1] + srcPos[ic + 1]) / 3) * area;
        cz += ((srcPos[ia + 2] + srcPos[ib + 2] + srcPos[ic + 2]) / 3) * area;
        mnx += cnx * area;
        mny += cny * area;
        mnz += cnz * area;

        const base = cur * 3;
        const len = adjLen[cur];
        for (let k = 0; k < len; k++) {
          const nb = adj[base + k];
          if (visited[nb] || triClass[nb] !== cls) continue;
          const nbx = triNormals[nb * 3];
          const nby = triNormals[nb * 3 + 1];
          const nbz = triNormals[nb * 3 + 2];
          const dotLocal = cnx * nbx + cny * nby + cnz * nbz;
          const dotSeed = seedNx * nbx + seedNy * nby + seedNz * nbz;
          if (dotLocal < cosTol || dotSeed < cosSeedTol) continue;

          // Plane-depth thickness gate: keep stepped-back porches/dormers on their own parallel planes
          const nia = idx[nb * 3] * 3, nib = idx[nb * 3 + 1] * 3, nic = idx[nb * 3 + 2] * 3;
          const nbCx = (srcPos[nia] + srcPos[nib] + srcPos[nic]) / 3;
          const nbCy = (srcPos[nia + 1] + srcPos[nib + 1] + srcPos[nic + 1]) / 3;
          const nbCz = (srcPos[nia + 2] + srcPos[nib + 2] + srcPos[nic + 2]) / 3;
          const planeDist = Math.abs((nbCx - seedCx) * seedNx + (nbCy - seedCy) * seedNy + (nbCz - seedCz) * seedNz);
          if (planeDist > maxPlaneOffsetMm) continue;

          visited[nb] = 1;
          queue[tail++] = nb;
        }
      }

      if (tail < minPatchTris || areaSum < 1e-8) continue;

      cx /= areaSum;
      cy /= areaSum;
      cz /= areaSum;

      // For vertical walls, enforce strict verticality (nz = 0) so wavy walls snap dead-vertical
      if (cls === 1) {
        mnz = 0;
      }
      const nLen = Math.hypot(mnx, mny, mnz);
      if (nLen < 1e-8) continue;
      mnx /= nLen;
      mny /= nLen;
      mnz /= nLen;

      stamp++;
      for (let q = 0; q < tail; q++) {
        const t = queue[q];
        for (let k = 0; k < 3; k++) {
          const vi = idx[t * 3 + k];
          if (vSeenStamp[vi] === stamp) continue;
          vSeenStamp[vi] = stamp;
          const px = srcPos[vi * 3];
          const py = srcPos[vi * 3 + 1];
          const pz = srcPos[vi * 3 + 2];
          const signedDist = (px - cx) * mnx + (py - cy) * mny + (pz - cz) * mnz;
          const clampedDist = Math.max(-maxPlaneOffsetMm, Math.min(maxPlaneOffsetMm, signedDist));
          vSumPos[vi * 3] += px - clampedDist * mnx;
          vSumPos[vi * 3 + 1] += py - clampedDist * mny;
          vSumPos[vi * 3 + 2] += pz - clampedDist * mnz;
          if (vProjCount[vi] < 65535) vProjCount[vi]++;
        }
      }
    }

    const outPos = new Float32Array(srcPos);
    for (let i = 0; i < vCount; i++) {
      const cnt = vProjCount[i];
      if (cnt === 0) continue;
      const inv = 1 / cnt;
      const i3 = i * 3;
      const tx = vSumPos[i3] * inv;
      const ty = vSumPos[i3 + 1] * inv;
      const tz = vSumPos[i3 + 2] * inv;
      outPos[i3] = srcPos[i3] + strength * (tx - srcPos[i3]);
      outPos[i3 + 1] = srcPos[i3 + 1] + strength * (ty - srcPos[i3 + 1]);
      outPos[i3 + 2] = Math.max(b.minZ, srcPos[i3 + 2] + strength * (tz - srcPos[i3 + 2]));
    }

    // Triangle-inversion guard: relax any vertex move that would fold or invert an incident triangle
    for (let pass = 0; pass < 2; pass++) {
      const relaxFactor = pass === 0 ? 0.5 : 0.0;
      let invertedCount = 0;
      for (let t = 0; t < triCount; t++) {
        if (triAreas[t] < 1e-10) continue;
        const a = idx[t * 3] * 3, b3 = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
        const ax = outPos[a], ay = outPos[a + 1], az = outPos[a + 2];
        const bx = outPos[b3], by = outPos[b3 + 1], bz = outPos[b3 + 2];
        const cx = outPos[c], cy = outPos[c + 1], cz = outPos[c + 2];
        const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const len = Math.hypot(nx, ny, nz);
        const dot = len > 1e-10
          ? (nx * triNormals[t * 3] + ny * triNormals[t * 3 + 1] + nz * triNormals[t * 3 + 2]) / len
          : -1;
        if (dot < 0.15) {
          invertedCount++;
          const verts = [a, b3, c];
          for (let k = 0; k < 3; k++) {
            const vi3 = verts[k];
            outPos[vi3] = srcPos[vi3] + relaxFactor * (outPos[vi3] - srcPos[vi3]);
            outPos[vi3 + 1] = srcPos[vi3 + 1] + relaxFactor * (outPos[vi3 + 1] - srcPos[vi3 + 1]);
            outPos[vi3 + 2] = srcPos[vi3 + 2] + relaxFactor * (outPos[vi3 + 2] - srcPos[vi3 + 2]);
          }
        }
      }
      if (invertedCount === 0) break;
    }

    return {
      positions: outPos,
      indices: new Uint32Array(idx),
      triColors: new Float32Array(geom.triColors)
    };
  },

  // ---------------------------------------------------------------------------
  // 4.5 1-Click Top-Down "Keep Object" Smart Building Isolation (Issue #420)
  // ---------------------------------------------------------------------------

  _buildTopDownHeightGrid(solidMesh, gridSize = 256) {
    if (!solidMesh || !solidMesh.positions || !solidMesh.indices) return null;
    const pos = solidMesh.positions;
    const idx = solidMesh.indices;
    const topVCount = solidMesh.topVCount || Math.floor(pos.length / 3);
    const topTriCount = solidMesh.topTriCount || Math.floor(idx.length / 3);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < topVCount; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const spanX = Math.max(1e-4, maxX - minX);
    const spanY = Math.max(1e-4, maxY - minY);
    const cellW = spanX / (gridSize - 1);
    const cellH = spanY / (gridSize - 1);
    const invW = 1 / cellW;
    const invH = 1 / cellH;

    const N = gridSize * gridSize;
    const gridZ = new Float32Array(N);
    gridZ.fill(-Infinity);

    const splat = (x, y, z) => {
      const gx = Math.max(0, Math.min(gridSize - 1, Math.round((x - minX) * invW)));
      const gy = Math.max(0, Math.min(gridSize - 1, Math.round((y - minY) * invH)));
      const ci = gy * gridSize + gx;
      if (z > gridZ[ci]) gridZ[ci] = z;
    };

    for (let i = 0; i < topVCount; i++) {
      splat(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    }
    // Exact 2D barycentric Z-buffer triangle rasterization so roofs of any triangle density have zero gaps
    for (let t = 0; t < topTriCount; t++) {
      const ia = idx[t * 3] * 3;
      const ib = idx[t * 3 + 1] * 3;
      const ic = idx[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];

      const minGx = Math.max(0, Math.floor((Math.min(ax, bx, cx) - minX) * invW));
      const maxGx = Math.min(gridSize - 1, Math.ceil((Math.max(ax, bx, cx) - minX) * invW));
      const minGy = Math.max(0, Math.floor((Math.min(ay, by, cy) - minY) * invH));
      const maxGy = Math.min(gridSize - 1, Math.ceil((Math.max(ay, by, cy) - minY) * invH));

      const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(denom) < 1e-10) {
        splat((ax + bx + cx) / 3, (ay + by + cy) / 3, Math.max(az, bz, cz));
        continue;
      }
      const invDenom = 1 / denom;
      for (let gy = minGy; gy <= maxGy; gy++) {
        const py = minY + gy * cellH;
        const row = gy * gridSize;
        for (let gx = minGx; gx <= maxGx; gx++) {
          const px = minX + gx * cellW;
          const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) * invDenom;
          if (w0 < -1e-4) continue;
          const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) * invDenom;
          if (w1 < -1e-4) continue;
          const w2 = 1 - w0 - w1;
          if (w2 < -1e-4) continue;
          const z = w0 * az + w1 * bz + w2 * cz;
          if (z > gridZ[row + gx]) gridZ[row + gx] = z;
        }
      }
    }

    const samples = [];
    const stride = Math.max(1, Math.floor(N / 8192));
    for (let i = 0; i < N; i += stride) {
      if (Number.isFinite(gridZ[i])) samples.push(gridZ[i]);
    }
    samples.sort((a, b) => a - b);
    const groundZ = samples.length > 0 ? samples[Math.floor(samples.length * 0.15)] : 0;
    const topZ = samples.length > 0 ? samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.99))] : 10;

    return { solidMesh, gridSize, minX, maxX, minY, maxY, cellW, cellH, gridZ, groundZ, topZ };
  },

  _simplifyPolygonRDP(pts, epsilon) {
    if (!Array.isArray(pts) || pts.length <= 4) return pts ? pts.slice() : [];
    const epsSq = epsilon * epsilon;

    const rdpOpen = (arr) => {
      if (arr.length <= 2) return arr;
      const a = arr[0];
      const b = arr[arr.length - 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      let maxD2 = -1;
      let maxIdx = 0;
      for (let i = 1; i < arr.length - 1; i++) {
        const p = arr[i];
        let d2;
        if (lenSq < 1e-12) {
          d2 = (p.x - a.x) * (p.x - a.x) + (p.y - a.y) * (p.y - a.y);
        } else {
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
          const px = a.x + t * dx;
          const py = a.y + t * dy;
          d2 = (p.x - px) * (p.x - px) + (p.y - py) * (p.y - py);
        }
        if (d2 > maxD2) {
          maxD2 = d2;
          maxIdx = i;
        }
      }
      if (maxD2 > epsSq && maxIdx > 0 && maxIdx < arr.length - 1) {
        const left = rdpOpen(arr.slice(0, maxIdx + 1));
        const right = rdpOpen(arr.slice(maxIdx));
        return left.slice(0, -1).concat(right);
      }
      return [a, b];
    };

    // Split closed loop at farthest pair of vertices for symmetric simplification
    let splitIdx = Math.floor(pts.length / 2);
    let maxD2 = -1;
    for (let i = 1; i < pts.length; i++) {
      const dx = pts[i].x - pts[0].x;
      const dy = pts[i].y - pts[0].y;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxD2) { maxD2 = d2; splitIdx = i; }
    }
    const half1 = rdpOpen(pts.slice(0, splitIdx + 1));
    const half2 = rdpOpen(pts.slice(splitIdx).concat([pts[0]]));
    const merged = half1.slice(0, -1).concat(half2.slice(0, -1));
    return merged.length >= 3 ? merged : pts.slice(0, 3);
  },

  _traceMaskOuterContour(mask, gridSize, startGx, startGy, minX, minY, cellW, cellH) {
    // Moore-Neighbor clockwise contour tracing starting from a topmost-leftmost cell
    const dirs = [
      [-1, 0], [-1, -1], [0, -1], [1, -1],
      [1, 0], [1, 1], [0, 1], [-1, 1]
    ];
    const isSet = (x, y) => x >= 0 && x < gridSize && y >= 0 && y < gridSize && mask[y * gridSize + x] === 1;

    const rawPts = [];
    let cx = startGx, cy = startGy;
    let backDir = 0; // entered from left (-1, 0)
    const maxSteps = gridSize * 12;

    for (let step = 0; step < maxSteps; step++) {
      rawPts.push({ x: minX + cx * cellW, y: minY + cy * cellH });
      let found = false;
      for (let k = 1; k <= 8; k++) {
        const dIdx = (backDir + k) & 7;
        const nx = cx + dirs[dIdx][0];
        const ny = cy + dirs[dIdx][1];
        if (isSet(nx, ny)) {
          cx = nx;
          cy = ny;
          backDir = (dIdx + 4) & 7;
          found = true;
          break;
        }
      }
      if (!found) break;
      if (cx === startGx && cy === startGy && rawPts.length >= 3) break;
    }

    if (rawPts.length < 3) return null;
    const eps = Math.max(1.2, Math.max(cellW, cellH) * 1.35);
    const simplified = this._simplifyPolygonRDP(rawPts, eps);
    return simplified.length >= 3 ? simplified : null;
  },

  detectObjectPolygonsAtPoint(solidMesh, clickX, clickY, opts = {}) {
    if (!solidMesh || !solidMesh.positions || !solidMesh.indices) {
      return { polygons: [], selectedMask: null, found: false };
    }
    const gridSize = Math.max(64, Math.min(384, Number(opts.gridSize || 256)));
    let grid = (this._heightGridCache && this._heightGridCache.solidMesh === solidMesh && this._heightGridCache.gridSize === gridSize)
      ? this._heightGridCache
      : this._buildTopDownHeightGrid(solidMesh, gridSize);
    if (!grid) return { polygons: [], selectedMask: null, found: false };
    this._heightGridCache = grid;

    const { minX, minY, cellW, cellH, gridZ, groundZ, topZ } = grid;
    const N = gridSize * gridSize;
    const clickGx = Math.max(0, Math.min(gridSize - 1, Math.round((clickX - minX) / cellW)));
    const clickGy = Math.max(0, Math.min(gridSize - 1, Math.round((clickY - minY) / cellH)));

    let clickZ = -Infinity;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = clickGx + dx, ny = clickGy + dy;
        if (nx >= 0 && nx < gridSize && ny >= 0 && ny < gridSize) {
          const z = gridZ[ny * gridSize + nx];
          if (z > clickZ) clickZ = z;
        }
      }
    }

    const heightCutoffPct = Math.max(3, Math.min(60, Number(opts.heightCutoffPct ?? 16)));
    const zSpan = Math.max(1.0, topZ - groundZ);
    let elevThresh = groundZ + Math.max(0.5, zSpan * (heightCutoffPct / 100));
    if (Number.isFinite(clickZ) && clickZ < elevThresh && clickZ > groundZ + 0.35) {
      elevThresh = groundZ + Math.max(0.3, (clickZ - groundZ) * 0.45);
    }

    // Binary elevated mask + 1-pass 3x3 gap bridge (closes tiny photogrammetry roof cracks)
    const rawElev = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (gridZ[i] >= elevThresh) rawElev[i] = 1;
    }
    const elev = new Uint8Array(rawElev);
    for (let y = 1; y < gridSize - 1; y++) {
      const row = y * gridSize;
      for (let x = 1; x < gridSize - 1; x++) {
        const idx = row + x;
        if (rawElev[idx] === 1) continue;
        const nbs = rawElev[idx - 1] + rawElev[idx + 1] +
          rawElev[idx - gridSize] + rawElev[idx + gridSize] +
          rawElev[idx - gridSize - 1] + rawElev[idx - gridSize + 1] +
          rawElev[idx + gridSize - 1] + rawElev[idx + gridSize + 1];
        if (nbs >= 5) elev[idx] = 1;
      }
    }

    // Find seed cell at or near clicked point
    let seedX = -1, seedY = -1;
    let bestD2 = Infinity;
    for (let dy = -5; dy <= 5; dy++) {
      for (let dx = -5; dx <= 5; dx++) {
        const nx = clickGx + dx, ny = clickGy + dy;
        if (nx >= 0 && nx < gridSize && ny >= 0 && ny < gridSize && elev[ny * gridSize + nx] === 1) {
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; seedX = nx; seedY = ny; }
        }
      }
    }
    if (seedX === -1) {
      return { polygons: [], selectedMask: opts.existingMask || null, found: false };
    }

    // 4-connected BFS flood fill for the clicked elevated object
    const sel = new Uint8Array(N);
    const queue = new Int32Array(N);
    let head = 0, tail = 0;
    const seedIdx = seedY * gridSize + seedX;
    sel[seedIdx] = 1;
    queue[tail++] = seedIdx;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gridSize;
      const cy = (cur - cx) / gridSize;
      if (cx > 0 && elev[cur - 1] && !sel[cur - 1]) { sel[cur - 1] = 1; queue[tail++] = cur - 1; }
      if (cx < gridSize - 1 && elev[cur + 1] && !sel[cur + 1]) { sel[cur + 1] = 1; queue[tail++] = cur + 1; }
      if (cy > 0 && elev[cur - gridSize] && !sel[cur - gridSize]) { sel[cur - gridSize] = 1; queue[tail++] = cur - gridSize; }
      if (cy < gridSize - 1 && elev[cur + gridSize] && !sel[cur + gridSize]) { sel[cur + gridSize] = 1; queue[tail++] = cur + gridSize; }
    }

    // Additive Shift+Click union with previous selection mask
    if (opts.existingMask && opts.existingMask.length === N) {
      for (let i = 0; i < N; i++) {
        if (opts.existingMask[i]) sel[i] = 1;
      }
    }

    // Fill interior roof holes (flood fill background from outer borders)
    const outside = new Uint8Array(N);
    head = 0; tail = 0;
    for (let x = 0; x < gridSize; x++) {
      if (!sel[x]) { outside[x] = 1; queue[tail++] = x; }
      const bot = (gridSize - 1) * gridSize + x;
      if (!sel[bot] && !outside[bot]) { outside[bot] = 1; queue[tail++] = bot; }
    }
    for (let y = 1; y < gridSize - 1; y++) {
      const l = y * gridSize;
      const r = l + gridSize - 1;
      if (!sel[l] && !outside[l]) { outside[l] = 1; queue[tail++] = l; }
      if (!sel[r] && !outside[r]) { outside[r] = 1; queue[tail++] = r; }
    }
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % gridSize;
      const cy = (cur - cx) / gridSize;
      if (cx > 0 && !sel[cur - 1] && !outside[cur - 1]) { outside[cur - 1] = 1; queue[tail++] = cur - 1; }
      if (cx < gridSize - 1 && !sel[cur + 1] && !outside[cur + 1]) { outside[cur + 1] = 1; queue[tail++] = cur + 1; }
      if (cy > 0 && !sel[cur - gridSize] && !outside[cur - gridSize]) { outside[cur - gridSize] = 1; queue[tail++] = cur - gridSize; }
      if (cy < gridSize - 1 && !sel[cur + gridSize] && !outside[cur + gridSize]) { outside[cur + gridSize] = 1; queue[tail++] = cur + gridSize; }
    }
    for (let i = 0; i < N; i++) {
      if (!outside[i]) sel[i] = 1;
    }

    // Margin dilation via O(N) 2-pass Manhattan distance transform
    const marginMm = Math.max(0, Math.min(30, Number(opts.marginMm ?? 4)));
    const marginCells = Math.round(marginMm / Math.max(1e-4, Math.min(cellW, cellH)));
    let workMask = sel;
    if (marginCells >= 1) {
      const dist = new Uint16Array(N);
      const INF = 60000;
      for (let i = 0; i < N; i++) dist[i] = sel[i] ? 0 : INF;
      for (let y = 0; y < gridSize; y++) {
        const row = y * gridSize;
        for (let x = 0; x < gridSize; x++) {
          const i = row + x;
          let d = dist[i];
          if (x > 0 && dist[i - 1] + 1 < d) d = dist[i - 1] + 1;
          if (y > 0 && dist[i - gridSize] + 1 < d) d = dist[i - gridSize] + 1;
          dist[i] = d;
        }
      }
      for (let y = gridSize - 1; y >= 0; y--) {
        const row = y * gridSize;
        for (let x = gridSize - 1; x >= 0; x--) {
          const i = row + x;
          let d = dist[i];
          if (x < gridSize - 1 && dist[i + 1] + 1 < d) d = dist[i + 1] + 1;
          if (y < gridSize - 1 && dist[i + gridSize] + 1 < d) d = dist[i + gridSize] + 1;
          dist[i] = d;
        }
      }
      workMask = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        if (dist[i] <= marginCells) workMask[i] = 1;
      }
    }

    // Label connected components of workMask and trace each component's outer contour
    const compVisited = new Uint8Array(N);
    const polygons = [];
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        const start = y * gridSize + x;
        if (!workMask[start] || compVisited[start]) continue;
        // Isolate this single component into a clean mask for tracing
        const compMask = new Uint8Array(N);
        head = 0; tail = 0;
        compVisited[start] = 1;
        compMask[start] = 1;
        queue[tail++] = start;
        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % gridSize;
          const cy = (cur - cx) / gridSize;
          if (cx > 0 && workMask[cur - 1] && !compVisited[cur - 1]) { compVisited[cur - 1] = 1; compMask[cur - 1] = 1; queue[tail++] = cur - 1; }
          if (cx < gridSize - 1 && workMask[cur + 1] && !compVisited[cur + 1]) { compVisited[cur + 1] = 1; compMask[cur + 1] = 1; queue[tail++] = cur + 1; }
          if (cy > 0 && workMask[cur - gridSize] && !compVisited[cur - gridSize]) { compVisited[cur - gridSize] = 1; compMask[cur - gridSize] = 1; queue[tail++] = cur - gridSize; }
          if (cy < gridSize - 1 && workMask[cur + gridSize] && !compVisited[cur + gridSize]) { compVisited[cur + gridSize] = 1; compMask[cur + gridSize] = 1; queue[tail++] = cur + gridSize; }
        }
        if (tail < 4) continue;
        const poly = this._traceMaskOuterContour(compMask, gridSize, x, y, minX, minY, cellW, cellH);
        if (poly && poly.length >= 3) polygons.push(poly);
      }
    }

    return { polygons, selectedMask: sel, found: polygons.length > 0 };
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

    const outerPerim = loops[maxPerimIdx].perim;
    const baseVCount = Math.floor(geom.positions.length / 3);
    const addedPos = [];
    const addedIdx = [];
    const addedCol = [];
    let patchedCount = 0;

    for (let li = 0; li < loops.length; li++) {
      if (li === maxPerimIdx) continue;
      const loop = loops[li].verts;
      if (loop.length < 3 || loop.length > maxLoopEdges) continue;
      // Guard against patching a secondary outer perimeter shell while allowing large interior porch/wall holes
      if (outerPerim > 1e-4 && loops[li].perim >= outerPerim * 0.55) continue;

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

  /**
   * Robust 3D Outward Winding Check (Issue #421):
   * Determines whether a mesh's triangles are genuinely wound inside-out without
   * being fooled by cut 3D ODM buildings whose global 2D sumNz hovers near 0.
   */
  _shouldFlipWindingOutward(positions, indices) {
    const triCount = Math.floor(indices.length / 3);
    if (triCount < 1) return false;
    const b = this.computeBounds(positions);
    const cx = (b.minX + b.maxX) * 0.5;
    const cy = (b.minY + b.maxY) * 0.5;
    const cz = (b.minZ + b.maxZ) * 0.5;

    if (b.sizeZ < 1e-3) {
      let sumNz = 0;
      for (let t = 0; t < triCount; t++) {
        const ia = indices[t * 3] * 3, ib = indices[t * 3 + 1] * 3, ic = indices[t * 3 + 2] * 3;
        sumNz += (positions[ib] - positions[ia]) * (positions[ic + 1] - positions[ia + 1]) -
                 (positions[ib + 1] - positions[ia + 1]) * (positions[ic] - positions[ia]);
      }
      return sumNz < 0;
    }

    const upperCutoffZ = b.minZ + b.sizeZ * 0.35;
    let upperSumNz = 0;
    let outwardFlux = 0;
    for (let t = 0; t < triCount; t++) {
      const ia = indices[t * 3] * 3, ib = indices[t * 3 + 1] * 3, ic = indices[t * 3 + 2] * 3;
      const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
      const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
      const cxp = positions[ic], cyp = positions[ic + 1], czp = positions[ic + 2];
      const ex1 = bx - ax, ey1 = by - ay, ez1 = bz - az;
      const ex2 = cxp - ax, ey2 = cyp - ay, ez2 = czp - az;
      const nx = ey1 * ez2 - ez1 * ey2;
      const ny = ez1 * ex2 - ex1 * ez2;
      const nz = ex1 * ey2 - ey1 * ex2;
      outwardFlux += (ax - cx) * nx + (ay - cy) * ny + (az - cz) * nz;
      if ((az + bz + czp) / 3 >= upperCutoffZ) {
        upperSumNz += nz;
      }
    }
    if (upperSumNz > 1e-6 || outwardFlux > 1e-6) return false;
    return (upperSumNz < -1e-6 && outwardFlux <= 0) || (Math.abs(upperSumNz) <= 1e-6 && outwardFlux < -1e-6);
  },

  // ---------------------------------------------------------------------------
  // 5b. Scan-to-Architectural CAD Rebuild (LoD2 Massing & LoD3 Walls/Roofs/Windows/Doors)
  // ---------------------------------------------------------------------------

  _solve3x3(A, b) {
    // Gaussian elimination with partial pivoting for 3x3 linear system A * x = b
    const M = [
      [A[0][0], A[0][1], A[0][2], b[0]],
      [A[1][0], A[1][1], A[1][2], b[1]],
      [A[2][0], A[2][1], A[2][2], b[2]]
    ];
    for (let col = 0; col < 3; col++) {
      let pivRow = col;
      let maxAbs = Math.abs(M[col][col]);
      for (let r = col + 1; r < 3; r++) {
        const av = Math.abs(M[r][col]);
        if (av > maxAbs) { maxAbs = av; pivRow = r; }
      }
      if (maxAbs < 1e-10) return null;
      if (pivRow !== col) {
        const tmp = M[col]; M[col] = M[pivRow]; M[pivRow] = tmp;
      }
      const diag = M[col][col];
      for (let r = col + 1; r < 3; r++) {
        const f = M[r][col] / diag;
        for (let c = col; c < 4; c++) M[r][c] -= f * M[col][c];
      }
    }
    const x = [0, 0, 0];
    for (let r = 2; r >= 0; r--) {
      let s = M[r][3];
      for (let c = r + 1; c < 3; c++) s -= M[r][c] * x[c];
      if (Math.abs(M[r][r]) < 1e-10) return null;
      x[r] = s / M[r][r];
    }
    return Number.isFinite(x[0]) && Number.isFinite(x[1]) && Number.isFinite(x[2]) ? x : null;
  },

  _estimateManhattanYaw(geom) {
    const pos = geom.positions;
    const idx = geom.indices;
    const vCount = Math.floor(pos.length / 3);
    const triCount = Math.floor(idx.length / 3);
    const halfPi = Math.PI * 0.5;
    const normYawMod90 = (ang) => {
      let y = ((ang % halfPi) + halfPi) % halfPi;
      if (y > Math.PI * 0.25) y -= halfPi;
      return y;
    };

    // Multi-wing-safe Manhattan yaw via spatial patch-averaged horizontal normals (mod 90 deg):
    // Averaging normals inside coarse spatial voxels cancels +/-25 deg photogrammetry bump noise
    // on individual wall/roof triangles while remaining 100% immune to L-shaped/U-shaped wing diagonals
    // (which fool 2D Convex Hull Minimum-Area OBB!).
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const diagXY = Math.max(1e-3, Math.hypot(maxX - minX, maxY - minY));
    const binSize = Math.max(4.0, Math.min(14.0, diagXY * 0.045));
    const invBin = 1 / binSize;

    // Accumulate area-weighted horizontal normals into coarse 3D spatial patches (separate wall vs roof buckets)
    const patches = new Map();
    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-8) continue;
      const absNz = Math.abs(nz / len);
      const hLen = Math.hypot(nx, ny);
      if (hLen < 1e-8) continue;

      let kind = -1, wt = 0;
      if (absNz <= 0.42) {
        kind = 0; wt = len * 0.5; // steep vertical walls
      } else if (absNz <= 0.90) {
        kind = 1; wt = len * 0.5 * 0.85; // pitched gable/hip roof slopes
      } else {
        continue;
      }

      const mx = (ax + bx + cx) / 3;
      const my = (ay + by + cy) / 3;
      const mz = (az + bz + cz) / 3;
      const bxIdx = Math.floor((mx - minX) * invBin);
      const byIdx = Math.floor((my - minY) * invBin);
      const bzIdx = Math.floor((mz - minZ) * invBin);
      // Coarse octant split so opposite-facing thin walls inside one voxel never cancel
      const oct = (nx >= 0 ? 1 : 0) | (ny >= 0 ? 2 : 0);
      const key = `${kind}_${oct}_${bxIdx}_${byIdx}_${bzIdx}`;
      let p = patches.get(key);
      if (!p) {
        p = { sx: 0, sy: 0, w: 0 };
        patches.set(key, p);
      }
      p.sx += (nx / hLen) * wt;
      p.sy += (ny / hLen) * wt;
      p.w += wt;
    }

    const BINS = 360; // 0.25 deg resolution across [0, 90 deg)
    const hist = new Float64Array(BINS);
    let totalW = 0;

    patches.forEach((p) => {
      const rLen = Math.hypot(p.sx, p.sy);
      if (rLen < 1e-6 || p.w < 1e-6) return;
      // Weight by coherent resultant length (coherent planar patches dominate noisy corners)
      const coh = rLen / p.w;
      const effW = rLen * coh;
      let ang = Math.atan2(p.sy, p.sx);
      ang = ((ang % halfPi) + halfPi) % halfPi;
      const bin = Math.min(BINS - 1, Math.floor((ang / halfPi) * BINS));
      hist[bin] += effW;
      totalW += effW;
    });

    if (totalW < 1e-6) return 0;

    // Circular Gaussian smoothing (sigma = 8 bins = 2.0 deg)
    const smooth = new Float64Array(BINS);
    const sigma = 8.0;
    const rad = 20;
    const inv2s2 = 1 / (2 * sigma * sigma);
    const kWeights = new Float64Array(rad * 2 + 1);
    for (let k = -rad; k <= rad; k++) kWeights[k + rad] = Math.exp(-(k * k) * inv2s2);
    for (let b = 0; b < BINS; b++) {
      let s = 0;
      for (let k = -rad; k <= rad; k++) {
        s += hist[(b + k + BINS) % BINS] * kWeights[k + rad];
      }
      smooth[b] = s;
    }

    let bestBin = 0;
    for (let b = 1; b < BINS; b++) {
      if (smooth[b] > smooth[bestBin]) bestBin = b;
    }
    const yL = smooth[(bestBin - 1 + BINS) % BINS];
    const yC = smooth[bestBin];
    const yR = smooth[(bestBin + 1) % BINS];
    const denom = yL - 2 * yC + yR;
    const delta = Math.abs(denom) > 1e-9 ? Math.max(-0.5, Math.min(0.5, 0.5 * (yL - yR) / denom)) : 0;
    const peakBin = ((bestBin + 0.5 + delta) % BINS + BINS) % BINS;
    return normYawMod90((peakBin / BINS) * halfPi);
  },

  _regularizeOrthogonalFootprint(rotPos, indices, triColors, opts = {}) {
    const vCount = Math.floor(rotPos.length / 3);
    const triCount = Math.floor(indices.length / 3);
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity, zMin = Infinity, zMax = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const u = rotPos[i * 3], v = rotPos[i * 3 + 1], z = rotPos[i * 3 + 2];
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
      if (z < zMin) zMin = z;
      if (z > zMax) zMax = z;
    }
    const spanU = Math.max(1e-3, uMax - uMin);
    const spanV = Math.max(1e-3, vMax - vMin);
    const spanZ = Math.max(1e-3, zMax - zMin);

    let cellMm = Math.max(0.8, Math.min(4.0, Number(opts.archCellMm ?? opts.cellMm ?? 1.4)));
    // Keep grid fast and memory-bounded (max ~44,000 cells)
    const maxCells = 44000;
    if ((spanU / cellMm) * (spanV / cellMm) > maxCells) {
      cellMm = Math.sqrt((spanU * spanV) / maxCells);
    }

    const pad = cellMm * 1.5;
    const gridU0 = uMin - pad;
    const gridV0 = vMin - pad;
    const W = Math.max(6, Math.ceil((spanU + 2 * pad) / cellMm));
    const H = Math.max(6, Math.ceil((spanV + 2 * pad) / cellMm));
    const N = W * H;

    const cellMaxZ = new Float32Array(N);
    cellMaxZ.fill(-1e9);
    const cellWallSupport = new Uint8Array(N);
    const cellRoofSumZ = new Float64Array(N);
    const cellRoofW = new Float64Array(N);
    const cellRoofR = new Float64Array(N);
    const cellRoofG = new Float64Array(N);
    const cellRoofB = new Float64Array(N);
    const cellAnyR = new Float64Array(N);
    const cellAnyG = new Float64Array(N);
    const cellAnyB = new Float64Array(N);
    const cellAnyW = new Float64Array(N);

    // Pass 1: Compute true upper-envelope cellMaxZ & vertical wall support per (u, v) cell
    for (let t = 0; t < triCount; t++) {
      const ia = indices[t * 3] * 3, ib = indices[t * 3 + 1] * 3, ic = indices[t * 3 + 2] * 3;
      const au = rotPos[ia], av = rotPos[ia + 1], az = rotPos[ia + 2];
      const bu = rotPos[ib], bv = rotPos[ib + 1], bz = rotPos[ib + 2];
      const cu = rotPos[ic], cv = rotPos[ic + 1], cz = rotPos[ic + 2];

      const nx = (bv - av) * (cz - az) - (bz - az) * (cv - av);
      const ny = (bz - az) * (cu - au) - (bu - au) * (cz - az);
      const nz = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      const len = Math.hypot(nx, ny, nz);
      const isSteepWall = len > 1e-6 && Math.abs(nz / len) <= 0.42;

      const verts = [[au, av, az], [bu, bv, bz], [cu, cv, cz]];
      for (let k = 0; k < 3; k++) {
        const gi = Math.floor((verts[k][0] - gridU0) / cellMm);
        const gj = Math.floor((verts[k][1] - gridV0) / cellMm);
        if (gi >= 0 && gi < W && gj >= 0 && gj < H) {
          const ci = gj * W + gi;
          if (verts[k][2] > cellMaxZ[ci]) cellMaxZ[ci] = verts[k][2];
          if (isSteepWall) cellWallSupport[ci] = 1;
        }
      }

      const det = (bv - cv) * (au - cu) + (cu - bu) * (av - cv);
      if (Math.abs(det) < 1e-8) continue;
      const invDet = 1 / det;
      const i0 = Math.max(0, Math.floor((Math.min(au, bu, cu) - gridU0) / cellMm));
      const i1 = Math.min(W - 1, Math.floor((Math.max(au, bu, cu) - gridU0) / cellMm));
      const j0 = Math.max(0, Math.floor((Math.min(av, bv, cv) - gridV0) / cellMm));
      const j1 = Math.min(H - 1, Math.floor((Math.max(av, bv, cv) - gridV0) / cellMm));

      for (let gj = j0; gj <= j1; gj++) {
        const pv = gridV0 + (gj + 0.5) * cellMm;
        const rowOff = gj * W;
        for (let gi = i0; gi <= i1; gi++) {
          const pu = gridU0 + (gi + 0.5) * cellMm;
          const w0 = ((bv - cv) * (pu - cu) + (cu - bu) * (pv - cv)) * invDet;
          if (w0 < -1e-4) continue;
          const w1 = ((cv - av) * (pu - cu) + (au - cu) * (pv - cv)) * invDet;
          if (w1 < -1e-4) continue;
          const w2 = 1 - w0 - w1;
          if (w2 < -1e-4) continue;
          const zVal = w0 * az + w1 * bz + w2 * cz;
          const ci = rowOff + gi;
          if (zVal > cellMaxZ[ci]) cellMaxZ[ci] = zVal;
        }
      }
    }

    // Pass 2: Accumulate roof height & color STRICTLY within upper envelope (ignores shadowed under-eave shelves)
    const upperBand = Math.max(2.5, spanZ * 0.06);
    for (let t = 0; t < triCount; t++) {
      const ia = indices[t * 3] * 3, ib = indices[t * 3 + 1] * 3, ic = indices[t * 3 + 2] * 3;
      const au = rotPos[ia], av = rotPos[ia + 1], az = rotPos[ia + 2];
      const bu = rotPos[ib], bv = rotPos[ib + 1], bz = rotPos[ib + 2];
      const cu = rotPos[ic], cv = rotPos[ic + 1], cz = rotPos[ic + 2];

      const nx = (bv - av) * (cz - az) - (bz - az) * (cv - av);
      const ny = (bz - az) * (cu - au) - (bu - au) * (cz - az);
      const nz = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      const nzUnit = nz / len;
      const isUpwardRoof = nzUnit >= 0.53; // Reject 60°-85° photogrammetry eave-curtain webbing (Issue #432)
      const r = triColors ? triColors[t * 3] : 0.65;
      const g = triColors ? triColors[t * 3 + 1] : 0.65;
      const b = triColors ? triColors[t * 3 + 2] : 0.65;

      const det = (bv - cv) * (au - cu) + (cu - bu) * (av - cv);
      if (Math.abs(det) < 1e-8) continue;
      const invDet = 1 / det;
      const i0 = Math.max(0, Math.floor((Math.min(au, bu, cu) - gridU0) / cellMm));
      const i1 = Math.min(W - 1, Math.floor((Math.max(au, bu, cu) - gridU0) / cellMm));
      const j0 = Math.max(0, Math.floor((Math.min(av, bv, cv) - gridV0) / cellMm));
      const j1 = Math.min(H - 1, Math.floor((Math.max(av, bv, cv) - gridV0) / cellMm));

      for (let gj = j0; gj <= j1; gj++) {
        const pv = gridV0 + (gj + 0.5) * cellMm;
        const rowOff = gj * W;
        for (let gi = i0; gi <= i1; gi++) {
          const pu = gridU0 + (gi + 0.5) * cellMm;
          const w0 = ((bv - cv) * (pu - cu) + (cu - bu) * (pv - cv)) * invDet;
          if (w0 < -1e-4) continue;
          const w1 = ((cv - av) * (pu - cu) + (au - cu) * (pv - cv)) * invDet;
          if (w1 < -1e-4) continue;
          const w2 = 1 - w0 - w1;
          if (w2 < -1e-4) continue;
          const zVal = w0 * az + w1 * bz + w2 * cz;
          const ci = rowOff + gi;
          if (zVal < cellMaxZ[ci] - upperBand) continue;
          if (isUpwardRoof) {
            const w = Math.max(0.05, nzUnit);
            cellRoofSumZ[ci] += zVal * w;
            cellRoofW[ci] += w;
            cellRoofR[ci] += r * w;
            cellRoofG[ci] += g * w;
            cellRoofB[ci] += b * w;
          }
          cellAnyR[ci] += r;
          cellAnyG[ci] += g;
          cellAnyB[ci] += b;
          cellAnyW[ci] += 1;
        }
      }
    }

    // Build initial occupancy mask above floor level
    const zCutoff = zMin + Math.max(0.4, spanZ * 0.04);
    const occ = new Uint8Array(N);
    const hasTrueRoof = new Uint8Array(N);
    const cellRoofZ = new Float32Array(N);
    cellRoofZ.fill(-1e9);
    const cellColor = new Float32Array(N * 3);
    let initialOccCount = 0;
    let trueRoofCount = 0;

    for (let i = 0; i < N; i++) {
      if (cellMaxZ[i] > zCutoff) {
        occ[i] = 1;
        initialOccCount++;
        if (cellRoofW[i] > 0) {
          hasTrueRoof[i] = 1;
          trueRoofCount++;
          cellRoofZ[i] = cellRoofSumZ[i] / cellRoofW[i];
          cellColor[i * 3] = cellRoofR[i] / cellRoofW[i];
          cellColor[i * 3 + 1] = cellRoofG[i] / cellRoofW[i];
          cellColor[i * 3 + 2] = cellRoofB[i] / cellRoofW[i];
        } else {
          cellRoofZ[i] = cellMaxZ[i];
          if (cellAnyW[i] > 0) {
            cellColor[i * 3] = cellAnyR[i] / cellAnyW[i];
            cellColor[i * 3 + 1] = cellAnyG[i] / cellAnyW[i];
            cellColor[i * 3 + 2] = cellAnyB[i] / cellAnyW[i];
          } else {
            cellColor[i * 3] = 0.6; cellColor[i * 3 + 1] = 0.6; cellColor[i * 3 + 2] = 0.6;
          }
        }
      }
    }

    // Multi-source nearest-true-roof Voronoi BFS infill (Issue #432):
    // Curtain/wall-only cells snap sharply to nearest upper or lower true roof instead of forming sloped ramps
    if (trueRoofCount > 0 && trueRoofCount < initialOccCount) {
      const infillQ = new Int32Array(N);
      const infillVis = new Uint8Array(N);
      let iqH = 0, iqT = 0;
      for (let i = 0; i < N; i++) {
        if (occ[i] && hasTrueRoof[i]) {
          infillVis[i] = 1;
          infillQ[iqT++] = i;
        }
      }
      while (iqH < iqT) {
        const cur = infillQ[iqH++];
        const ci = cur % W, cj = (cur - ci) / W;
        const nbs = [];
        if (ci > 0) nbs.push(cur - 1);
        if (ci + 1 < W) nbs.push(cur + 1);
        if (cj > 0) nbs.push(cur - W);
        if (cj + 1 < H) nbs.push(cur + W);
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          if (occ[nb] && !infillVis[nb]) {
            infillVis[nb] = 1;
            cellRoofZ[nb] = cellRoofZ[cur];
            cellColor[nb * 3] = cellColor[cur * 3];
            cellColor[nb * 3 + 1] = cellColor[cur * 3 + 1];
            cellColor[nb * 3 + 2] = cellColor[cur * 3 + 2];
            infillQ[iqT++] = nb;
          }
        }
      }
    }

    // Peel low outer-perimeter ground/shadow berms connected to exterior (never touches building wings)
    if (spanZ > 12.0 && initialOccCount > 24) {
      const lowBermZ = zMin + Math.max(3.0, spanZ * 0.11);
      const peelQ = new Int32Array(N);
      const peeled = new Uint8Array(N);
      let pHead = 0, pTail = 0;
      for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
          const ci = j * W + i;
          if (!occ[ci] || cellRoofZ[ci] >= lowBermZ) continue;
          const touchesOut = (i === 0 || i === W - 1 || j === 0 || j === H - 1 ||
            !occ[ci - 1] || !occ[ci + 1] || !occ[ci - W] || !occ[ci + W]);
          if (touchesOut) {
            peeled[ci] = 1;
            peelQ[pTail++] = ci;
          }
        }
      }
      while (pHead < pTail) {
        const cur = peelQ[pHead++];
        const ci = cur % W, cj = (cur - ci) / W;
        const nbs = [];
        if (ci > 0) nbs.push(cur - 1);
        if (ci + 1 < W) nbs.push(cur + 1);
        if (cj > 0) nbs.push(cur - W);
        if (cj + 1 < H) nbs.push(cur + W);
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          if (occ[nb] && !peeled[nb] && cellRoofZ[nb] < lowBermZ) {
            peeled[nb] = 1;
            peelQ[pTail++] = nb;
          }
        }
      }
      if (pTail > 0 && pTail < initialOccCount * 0.40) {
        for (let k = 0; k < pTail; k++) occ[peelQ[k]] = 0;
      }
    }

    // Morphological gap-fill & spur-trim (preserves narrow wings while removing scan noise)
    const tmp = new Uint8Array(N);
    for (let pass = 0; pass < 2; pass++) {
      // Fill 1-cell notches/holes with >= 3 cardinal occupied neighbors
      tmp.set(occ);
      for (let j = 1; j < H - 1; j++) {
        for (let i = 1; i < W - 1; i++) {
          const ci = j * W + i;
          if (occ[ci]) continue;
          const cnt = occ[ci - 1] + occ[ci + 1] + occ[ci - W] + occ[ci + W];
          if (cnt >= 3) tmp[ci] = 1;
        }
      }
      occ.set(tmp);
      // Trim 1-cell protruding spurs with <= 1 cardinal occupied neighbor
      tmp.set(occ);
      for (let j = 1; j < H - 1; j++) {
        for (let i = 1; i < W - 1; i++) {
          const ci = j * W + i;
          if (!occ[ci]) continue;
          const cnt = occ[ci - 1] + occ[ci + 1] + occ[ci - W] + occ[ci + W];
          if (cnt <= 1) tmp[ci] = 0;
        }
      }
      occ.set(tmp);
    }

    // Rectilinear wall-line snapping: straighten wavy photogrammetry wall edges onto exact U/V lines
    // while preserving genuine 90-deg wing step-outs and 45-deg bays
    const snapEdgesAlongRows = () => {
      const leftEdge = new Int32Array(H).fill(-1);
      const rightEdge = new Int32Array(H).fill(-1);
      const singleSpan = new Uint8Array(H);
      for (let j = 0; j < H; j++) {
        let first = -1, last = -1, runs = 0, inRun = false;
        const rowOff = j * W;
        for (let i = 0; i < W; i++) {
          if (occ[rowOff + i]) {
            if (!inRun) { runs++; inRun = true; if (first === -1) first = i; }
            last = i;
          } else {
            inRun = false;
          }
        }
        if (runs === 1 && first >= 0) {
          leftEdge[j] = first;
          rightEdge[j] = last;
          singleSpan[j] = 1;
        }
      }
      const newLeft = new Int32Array(leftEdge);
      const newRight = new Int32Array(rightEdge);
      const winVals = [];
      for (let j = 1; j < H - 1; j++) {
        if (!singleSpan[j]) continue;
        // Snap left edge if local neighborhood stays within +/- 2 cells (wavy straight wall, not a jog/45-deg ramp)
        winVals.length = 0;
        for (let dj = -3; dj <= 3; dj++) {
          const jj = j + dj;
          if (jj >= 0 && jj < H && singleSpan[jj] && Math.abs(leftEdge[jj] - leftEdge[j]) <= 2) {
            winVals.push(leftEdge[jj]);
          }
        }
        if (winVals.length >= 4) {
          winVals.sort((a, b) => a - b);
          const med = winVals[Math.floor(winVals.length * 0.5)];
          if (Math.abs(med - leftEdge[j]) <= 2) newLeft[j] = med;
        }
        // Snap right edge
        winVals.length = 0;
        for (let dj = -3; dj <= 3; dj++) {
          const jj = j + dj;
          if (jj >= 0 && jj < H && singleSpan[jj] && Math.abs(rightEdge[jj] - rightEdge[j]) <= 2) {
            winVals.push(rightEdge[jj]);
          }
        }
        if (winVals.length >= 4) {
          winVals.sort((a, b) => a - b);
          const med = winVals[Math.floor(winVals.length * 0.5)];
          if (Math.abs(med - rightEdge[j]) <= 2) newRight[j] = med;
        }
      }
      for (let j = 1; j < H - 1; j++) {
        if (!singleSpan[j] || newLeft[j] > newRight[j]) continue;
        const rowOff = j * W;
        for (let i = Math.min(leftEdge[j], newLeft[j]); i <= Math.max(rightEdge[j], newRight[j]); i++) {
          occ[rowOff + i] = (i >= newLeft[j] && i <= newRight[j]) ? 1 : 0;
        }
      }
    };

    const snapEdgesAlongCols = () => {
      const botEdge = new Int32Array(W).fill(-1);
      const topEdge = new Int32Array(W).fill(-1);
      const singleSpan = new Uint8Array(W);
      for (let i = 0; i < W; i++) {
        let first = -1, last = -1, runs = 0, inRun = false;
        for (let j = 0; j < H; j++) {
          if (occ[j * W + i]) {
            if (!inRun) { runs++; inRun = true; if (first === -1) first = j; }
            last = j;
          } else {
            inRun = false;
          }
        }
        if (runs === 1 && first >= 0) {
          botEdge[i] = first;
          topEdge[i] = last;
          singleSpan[i] = 1;
        }
      }
      const newBot = new Int32Array(botEdge);
      const newTop = new Int32Array(topEdge);
      const winVals = [];
      for (let i = 1; i < W - 1; i++) {
        if (!singleSpan[i]) continue;
        winVals.length = 0;
        for (let di = -3; di <= 3; di++) {
          const ii = i + di;
          if (ii >= 0 && ii < W && singleSpan[ii] && Math.abs(botEdge[ii] - botEdge[i]) <= 2) {
            winVals.push(botEdge[ii]);
          }
        }
        if (winVals.length >= 4) {
          winVals.sort((a, b) => a - b);
          const med = winVals[Math.floor(winVals.length * 0.5)];
          if (Math.abs(med - botEdge[i]) <= 2) newBot[i] = med;
        }
        winVals.length = 0;
        for (let di = -3; di <= 3; di++) {
          const ii = i + di;
          if (ii >= 0 && ii < W && singleSpan[ii] && Math.abs(topEdge[ii] - topEdge[i]) <= 2) {
            winVals.push(topEdge[ii]);
          }
        }
        if (winVals.length >= 4) {
          winVals.sort((a, b) => a - b);
          const med = winVals[Math.floor(winVals.length * 0.5)];
          if (Math.abs(med - topEdge[i]) <= 2) newTop[i] = med;
        }
      }
      for (let i = 1; i < W - 1; i++) {
        if (!singleSpan[i] || newBot[i] > newTop[i]) continue;
        for (let j = Math.min(botEdge[i], newBot[i]); j <= Math.max(topEdge[i], newTop[i]); j++) {
          occ[j * W + i] = (j >= newBot[i] && j <= newTop[i]) ? 1 : 0;
        }
      }
    };

    snapEdgesAlongRows();
    snapEdgesAlongCols();

    // Multi-wing shallow bump-out absorption (Issue #431): absorbs shallow eave/gutter/pilaster wall jogs
    // even on multi-wing L/U/T rows & columns where singleSpan is false
    const rawBumpMm = opts.archBumpMm !== undefined ? Number(opts.archBumpMm) : 4.5;
    const maxBumpMm = Number.isFinite(rawBumpMm) ? Math.max(0, Math.min(12.0, rawBumpMm)) : 4.5;
    if (maxBumpMm > 0.2) {
      this._absorbShallowFootprintBumpOuts(occ, W, H, cellMm, maxBumpMm);
    }

    // Keep connected components >= 2% of largest component (drops tiny scan noise islands)
    const compId = new Int32Array(N);
    const compSizes = [0];
    const queue = new Int32Array(N);
    let maxCompSize = 0;
    for (let s = 0; s < N; s++) {
      if (!occ[s] || compId[s]) continue;
      const cid = compSizes.length;
      let head = 0, tail = 0;
      compId[s] = cid;
      queue[tail++] = s;
      while (head < tail) {
        const cur = queue[head++];
        const ci = cur % W;
        const cj = (cur - ci) / W;
        if (ci > 0 && occ[cur - 1] && !compId[cur - 1]) { compId[cur - 1] = cid; queue[tail++] = cur - 1; }
        if (ci + 1 < W && occ[cur + 1] && !compId[cur + 1]) { compId[cur + 1] = cid; queue[tail++] = cur + 1; }
        if (cj > 0 && occ[cur - W] && !compId[cur - W]) { compId[cur - W] = cid; queue[tail++] = cur - W; }
        if (cj + 1 < H && occ[cur + W] && !compId[cur + W]) { compId[cur + W] = cid; queue[tail++] = cur + W; }
      }
      compSizes.push(tail);
      if (tail > maxCompSize) maxCompSize = tail;
    }
    const minComp = Math.max(4, Math.floor(maxCompSize * 0.02));
    for (let s = 0; s < N; s++) {
      if (occ[s] && compSizes[compId[s]] < minComp) occ[s] = 0;
    }

    // Eliminate diagonal checkerboard pinches so footprint boundary is a clean 4-connected manifold
    for (let j = 0; j < H - 1; j++) {
      for (let i = 0; i < W - 1; i++) {
        const a = occ[j * W + i];
        const b = occ[j * W + i + 1];
        const c = occ[(j + 1) * W + i];
        const d = occ[(j + 1) * W + i + 1];
        if (a && d && !b && !c) occ[j * W + i + 1] = 1;
        else if (!a && !d && b && c) occ[j * W + i] = 1;
      }
    }

    // Fill any missing roof Z / color on newly closed/snapped cells via multi-source BFS
    const hasRoof = new Uint8Array(N);
    let qHead = 0, qTail = 0;
    for (let s = 0; s < N; s++) {
      if (occ[s] && cellRoofZ[s] > -1e8) {
        hasRoof[s] = 1;
        queue[qTail++] = s;
      }
    }
    while (qHead < qTail) {
      const cur = queue[qHead++];
      const ci = cur % W;
      const cj = (cur - ci) / W;
      const nbs = [];
      if (ci > 0) nbs.push(cur - 1);
      if (ci + 1 < W) nbs.push(cur + 1);
      if (cj > 0) nbs.push(cur - W);
      if (cj + 1 < H) nbs.push(cur + W);
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (occ[nb] && !hasRoof[nb]) {
          hasRoof[nb] = 1;
          cellRoofZ[nb] = cellRoofZ[cur];
          cellColor[nb * 3] = cellColor[cur * 3];
          cellColor[nb * 3 + 1] = cellColor[cur * 3 + 1];
          cellColor[nb * 3 + 2] = cellColor[cur * 3 + 2];
          queue[qTail++] = nb;
        }
      }
    }

    // Vectorized Boundary Line Straightening (Douglas-Peucker + interior XY relaxation):
    // Eliminates voxel stair-step pleats on off-axis/angled walls while keeping exact 4-connected topology (0 open edges)
    const GW = W + 1;
    const GH = H + 1;
    const GN = GW * GH;
    const vertU = new Float32Array(GN);
    const vertV = new Float32Array(GN);
    for (let gj = 0; gj < GH; gj++) {
      const v = gridV0 + gj * cellMm;
      for (let gi = 0; gi < GW; gi++) {
        const g = gj * GW + gi;
        vertU[g] = gridU0 + gi * cellMm;
        vertV[g] = v;
      }
    }

    const nextBnd = new Int32Array(GN).fill(-1);
    const isBndVert = new Uint8Array(GN);
    const setBndEdge = (g0, g1) => {
      if (nextBnd[g0] === -1) nextBnd[g0] = g1;
      isBndVert[g0] = 1;
      isBndVert[g1] = 1;
    };
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        if (!occ[j * W + i]) continue;
        if (j === 0 || !occ[(j - 1) * W + i]) setBndEdge(j * GW + i, j * GW + (i + 1));
        if (j === H - 1 || !occ[(j + 1) * W + i]) setBndEdge((j + 1) * GW + (i + 1), (j + 1) * GW + i);
        if (i === W - 1 || !occ[j * W + (i + 1)]) setBndEdge(j * GW + (i + 1), (j + 1) * GW + (i + 1));
        if (i === 0 || !occ[j * W + (i - 1)]) setBndEdge((j + 1) * GW + i, j * GW + i);
      }
    }

    const bndVisited = new Uint8Array(GN);
    const dpTol = Math.max(1.8, cellMm * 1.45);
    const maxShift = cellMm * 1.15;
    const dpSimplifyChain = (pts, start, end, outKeep) => {
      if (end <= start + 1) return;
      const ax = pts[start][0], ay = pts[start][1];
      const bx = pts[end][0], by = pts[end][1];
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy) || 1e-9;
      let maxD = -1, bestIdx = -1;
      for (let k = start + 1; k < end; k++) {
        const d = Math.abs((pts[k][0] - ax) * dy - (pts[k][1] - ay) * dx) / len;
        if (d > maxD) { maxD = d; bestIdx = k; }
      }
      if (maxD > dpTol && bestIdx > start && bestIdx < end) {
        outKeep[bestIdx] = 1;
        dpSimplifyChain(pts, start, bestIdx, outKeep);
        dpSimplifyChain(pts, bestIdx, end, outKeep);
      }
    };

    for (let gStart = 0; gStart < GN; gStart++) {
      if (nextBnd[gStart] === -1 || bndVisited[gStart]) continue;
      const loop = [];
      let cur = gStart, guard = 0;
      while (cur !== -1 && !bndVisited[cur] && guard++ < GN) {
        bndVisited[cur] = 1;
        loop.push(cur);
        cur = nextBnd[cur];
      }
      if (cur !== gStart || loop.length < 8) continue;

      const pts = loop.map(g => [vertU[g], vertV[g]]);
      // Pick the two farthest vertices on the closed loop as invariant DP anchors
      let aIdx = 0, bIdx = Math.floor(loop.length * 0.5), bestD2 = -1;
      const step = Math.max(1, Math.floor(loop.length / 48));
      for (let i = 0; i < loop.length; i += step) {
        for (let j = i + step; j < loop.length; j += step) {
          const d2 = (pts[j][0] - pts[i][0]) ** 2 + (pts[j][1] - pts[i][1]) ** 2;
          if (d2 > bestD2) { bestD2 = d2; aIdx = i; bIdx = j; }
        }
      }
      const rotLoop = loop.slice(aIdx).concat(loop.slice(0, aIdx));
      const rotPts = pts.slice(aIdx).concat(pts.slice(0, aIdx));
      const splitIdx = (bIdx - aIdx + loop.length) % loop.length;
      const keep = new Uint8Array(rotLoop.length);
      keep[0] = 1;
      if (splitIdx > 0 && splitIdx < rotLoop.length) keep[splitIdx] = 1;
      dpSimplifyChain(rotPts, 0, splitIdx, keep);
      // Second arc from splitIdx wrapping back to 0
      const arc2 = rotPts.slice(splitIdx).concat([rotPts[0]]);
      const keep2 = new Uint8Array(arc2.length);
      keep2[0] = 1; keep2[arc2.length - 1] = 1;
      dpSimplifyChain(arc2, 0, arc2.length - 1, keep2);
      for (let k = 1; k < arc2.length - 1; k++) {
        if (keep2[k]) keep[splitIdx + k] = 1;
      }

      const corners = [];
      for (let k = 0; k < rotLoop.length; k++) if (keep[k]) corners.push(k);
      if (corners.length < 3) continue;

      for (let c = 0; c < corners.length; c++) {
        const i0 = corners[c];
        const i1 = corners[(c + 1) % corners.length];
        const segLen = (i1 > i0) ? (i1 - i0) : (rotLoop.length - i0 + i1);
        if (segLen <= 1) continue;
        const u0 = rotPts[i0][0], v0 = rotPts[i0][1];
        const u1 = rotPts[i1][0], v1 = rotPts[i1][1];
        for (let stepK = 1; stepK < segLen; stepK++) {
          const idxL = (i0 + stepK) % rotLoop.length;
          const g = rotLoop[idxL];
          const t = stepK / segLen;
          const tu = u0 + (u1 - u0) * t;
          const tv = v0 + (v1 - v0) * t;
          const du = tu - vertU[g], dv = tv - vertV[g];
          const dist = Math.hypot(du, dv);
          if (dist > 1e-4) {
            const sc = dist > maxShift ? (maxShift / dist) : 1.0;
            vertU[g] += du * sc;
            vertV[g] += dv * sc;
          }
        }
      }
    }

    // 4 passes of interior XY Laplacian relaxation (keeps boundary vertices locked on straight wall lines)
    const tmpU = new Float32Array(vertU);
    const tmpV = new Float32Array(vertV);
    for (let pass = 0; pass < 4; pass++) {
      for (let gj = 1; gj < GH - 1; gj++) {
        for (let gi = 1; gi < GW - 1; gi++) {
          const g = gj * GW + gi;
          if (isBndVert[g]) continue;
          const touchesOcc = occ[(gj - 1) * W + (gi - 1)] || occ[(gj - 1) * W + gi] ||
            occ[gj * W + (gi - 1)] || occ[gj * W + gi];
          if (!touchesOcc) continue;
          tmpU[g] = 0.25 * (vertU[g - 1] + vertU[g + 1] + vertU[g - GW] + vertU[g + GW]);
          tmpV[g] = 0.25 * (vertV[g - 1] + vertV[g + 1] + vertV[g - GW] + vertV[g + GW]);
        }
      }
      vertU.set(tmpU);
      vertV.set(tmpV);
    }

    // Dilate cellWallSupport by 1 cell so roof-to-story-wall transitions reliably detect adjacent vertical scan walls
    const wallSupDilated = new Uint8Array(cellWallSupport);
    for (let j = 1; j < H - 1; j++) {
      for (let i = 1; i < W - 1; i++) {
        const ci = j * W + i;
        if (cellWallSupport[ci]) {
          wallSupDilated[ci - 1] = 1; wallSupDilated[ci + 1] = 1;
          wallSupDilated[ci - W] = 1; wallSupDilated[ci + W] = 1;
        }
      }
    }

    return { W, H, cellMm, gridU0, gridV0, zMin, zMax, spanZ, occ, hasTrueRoof, cellRoofZ, cellColor, cellWallSupport: wallSupDilated, vertU, vertV, isBndVert };
  },

  _absorbShallowFootprintBumpOuts(occ, W, H, cellMm, maxBumpMm = 4.5) {
    const maxDepth = Math.max(1, Math.min(8, Math.round(maxBumpMm / cellMm)));
    const maxJogCells = Math.max(3, Math.round(Math.max(16.0, maxBumpMm * 4.2) / cellMm));
    const maxEndJogCells = Math.max(2, Math.round(Math.max(10.0, maxBumpMm * 2.8) / cellMm));

    // Absorb shallow protruding/recessed jogs along vertical facades (facing West / East) and horizontal facades (South / North)
    for (let pass = 0; pass < 2; pass++) {
      // 1. Vertical facades (West: isRight=false, East: isRight=true)
      for (let side = 0; side < 2; side++) {
        const isRight = side === 1;
        // Collect all exterior boundary cells along each row for this side
        const segs = [];
        for (let i = 0; i < W; i++) {
          let j = 0;
          while (j < H) {
            const isBnd = occ[j * W + i] && (isRight ? (i === W - 1 || !occ[j * W + (i + 1)]) : (i === 0 || !occ[j * W + (i - 1)]));
            if (isBnd) {
              const j0 = j;
              while (j < H && occ[j * W + i] && (isRight ? (i === W - 1 || !occ[j * W + (i + 1)]) : (i === 0 || !occ[j * W + (i - 1)]))) j++;
              segs.push({ coord: i, s0: j0, s1: j - 1, len: j - j0 });
            } else {
              j++;
            }
          }
        }
        // Check each short segment B against adjacent colinear segments A (below s0) and C (above s1) within maxDepth
        for (let b = 0; b < segs.length; b++) {
          const B = segs[b];
          if (B.len > maxJogCells) continue;
          let bestA = null, bestC = null;
          for (let k = 0; k < segs.length; k++) {
            if (k === b) continue;
            const S = segs[k];
            const dCoord = Math.abs(S.coord - B.coord);
            if (dCoord < 1 || dCoord > maxDepth) continue;
            if (S.s1 === B.s0 - 1 && (!bestA || S.len > bestA.len)) bestA = S;
            if (S.s0 === B.s1 + 1 && (!bestC || S.len > bestC.len)) bestC = S;
          }
          let targetCoord = -1;
          if (bestA && bestC && Math.abs(bestA.coord - bestC.coord) <= 1) {
            targetCoord = bestA.len >= bestC.len ? bestA.coord : bestC.coord;
          } else if (bestA && B.len <= maxEndJogCells && bestA.len >= B.len * 2.0) {
            targetCoord = bestA.coord;
          } else if (bestC && B.len <= maxEndJogCells && bestC.len >= B.len * 2.0) {
            targetCoord = bestC.coord;
          }
          if (targetCoord === -1 || targetCoord === B.coord) continue;
          for (let jj = B.s0; jj <= B.s1; jj++) {
            const rowOff = jj * W;
            if (isRight) {
              if (targetCoord < B.coord) {
                for (let ii = targetCoord + 1; ii <= B.coord; ii++) occ[rowOff + ii] = 0;
              } else {
                for (let ii = B.coord + 1; ii <= targetCoord; ii++) occ[rowOff + ii] = 1;
              }
            } else {
              if (targetCoord > B.coord) {
                for (let ii = B.coord; ii < targetCoord; ii++) occ[rowOff + ii] = 0;
              } else {
                for (let ii = targetCoord; ii < B.coord; ii++) occ[rowOff + ii] = 1;
              }
            }
          }
        }
      }

      // 2. Horizontal facades (South: isTop=false, North: isTop=true)
      for (let side = 0; side < 2; side++) {
        const isTop = side === 1;
        const segs = [];
        for (let j = 0; j < H; j++) {
          let i = 0;
          while (i < W) {
            const isBnd = occ[j * W + i] && (isTop ? (j === H - 1 || !occ[(j + 1) * W + i]) : (j === 0 || !occ[(j - 1) * W + i]));
            if (isBnd) {
              const i0 = i;
              while (i < W && occ[j * W + i] && (isTop ? (j === H - 1 || !occ[(j + 1) * W + i]) : (j === 0 || !occ[(j - 1) * W + i]))) i++;
              segs.push({ coord: j, s0: i0, s1: i - 1, len: i - i0 });
            } else {
              i++;
            }
          }
        }
        for (let b = 0; b < segs.length; b++) {
          const B = segs[b];
          if (B.len > maxJogCells) continue;
          let bestA = null, bestC = null;
          for (let k = 0; k < segs.length; k++) {
            if (k === b) continue;
            const S = segs[k];
            const dCoord = Math.abs(S.coord - B.coord);
            if (dCoord < 1 || dCoord > maxDepth) continue;
            if (S.s1 === B.s0 - 1 && (!bestA || S.len > bestA.len)) bestA = S;
            if (S.s0 === B.s1 + 1 && (!bestC || S.len > bestC.len)) bestC = S;
          }
          let targetCoord = -1;
          if (bestA && bestC && Math.abs(bestA.coord - bestC.coord) <= 1) {
            targetCoord = bestA.len >= bestC.len ? bestA.coord : bestC.coord;
          } else if (bestA && B.len <= maxEndJogCells && bestA.len >= B.len * 2.0) {
            targetCoord = bestA.coord;
          } else if (bestC && B.len <= maxEndJogCells && bestC.len >= B.len * 2.0) {
            targetCoord = bestC.coord;
          }
          if (targetCoord === -1 || targetCoord === B.coord) continue;
          for (let ii = B.s0; ii <= B.s1; ii++) {
            if (isTop) {
              if (targetCoord < B.coord) {
                for (let jj = targetCoord + 1; jj <= B.coord; jj++) occ[jj * W + ii] = 0;
              } else {
                for (let jj = B.coord + 1; jj <= targetCoord; jj++) occ[jj * W + ii] = 1;
              }
            } else {
              if (targetCoord > B.coord) {
                for (let jj = B.coord; jj < targetCoord; jj++) occ[jj * W + ii] = 0;
              } else {
                for (let jj = targetCoord; jj < B.coord; jj++) occ[jj * W + ii] = 1;
              }
            }
          }
        }
      }
    }
  },

  _fitArchitecturalRoofPlanes(grid, opts = {}) {
    const { W, H, cellMm, gridU0, gridV0, zMin, zMax, spanZ, occ, hasTrueRoof, cellRoofZ, cellColor, cellWallSupport, vertU, vertV, isBndVert } = grid;
    const N = W * H;
    const GW = W + 1;
    const occCells = [];
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (occ[ci]) occCells.push(ci);
      }
    }
    if (occCells.length === 0) return null;

    // 1. 3x3 Edge-Preserving Bilateral Height Filter (geometry-only: erases sun/shadow stereo jitter while preserving crisp ridges/dormers)
    const filtZ = new Float32Array(cellRoofZ);
    const tmpZ = new Float32Array(N);
    const sigmaZ = Math.max(2.2, Math.min(5.0, spanZ * 0.025));
    const inv2SigZ2 = 1 / (2 * sigmaZ * sigmaZ);
    for (let pass = 0; pass < 2; pass++) {
      tmpZ.set(filtZ);
      for (let idx = 0; idx < occCells.length; idx++) {
        const ci = occCells[idx];
        const i = ci % W, j = (ci - i) / W;
        const z0 = filtZ[ci];
        let sumW = 1.0, sumVal = z0;
        for (let dj = -1; dj <= 1; dj++) {
          const jj = j + dj;
          if (jj < 0 || jj >= H) continue;
          for (let di = -1; di <= 1; di++) {
            if (di === 0 && dj === 0) continue;
            const ii = i + di;
            if (ii < 0 || ii >= W) continue;
            const nb = jj * W + ii;
            if (!occ[nb]) continue;
            const dz = filtZ[nb] - z0;
            const w = ((di === 0 || dj === 0) ? 0.75 : 0.45) * Math.exp(-(dz * dz) * inv2SigZ2);
            sumW += w;
            sumVal += filtZ[nb] * w;
          }
        }
        tmpZ[ci] = sumVal / sumW;
      }
      filtZ.set(tmpZ);
    }

    const cellU = (ci) => gridU0 + ((ci % W) + 0.5) * cellMm;
    const cellV = (ci) => gridV0 + (Math.floor(ci / W) + 0.5) * cellMm;

    const fitOlsPlane = (cellList) => {
      if (cellList.length === 0) return null;
      let su = 0, sv = 0, sz = 0;
      for (let k = 0; k < cellList.length; k++) {
        const ci = cellList[k];
        su += cellU(ci); sv += cellV(ci); sz += filtZ[ci];
      }
      const n = cellList.length;
      const mu = su / n, mv = sv / n, mz = sz / n;
      let suu = 0, suv = 0, svv = 0, suz = 0, svz = 0;
      for (let k = 0; k < n; k++) {
        const ci = cellList[k];
        const du = cellU(ci) - mu;
        const dv = cellV(ci) - mv;
        const dz = filtZ[ci] - mz;
        suu += du * du; suv += du * dv; svv += dv * dv;
        suz += du * dz; svz += dv * dz;
      }
      let a = 0, b = 0;
      const det = suu * svv - suv * suv;
      if (Math.abs(det) > 1e-8) {
        a = (svv * suz - suv * svz) / det;
        b = (suu * svz - suv * suz) / det;
      }
      const slope = Math.hypot(a, b);
      if (slope > 1.28) { // Cap architectural roof pitch at <= 52 deg (rejects steep curtain waterfalls, Issue #432)
        const s = 1.28 / slope;
        a *= s; b *= s;
      }
      const c = mz - a * mu - b * mv;
      return { a, b, c, uBar: mu, vBar: mv, zBar: mz };
    };

    // 2. Compute local surface normal & smoothness per occupied cell from filtZ (skipping vertical step cliffs)
    const stepWallThresh = Math.max(5.5, spanZ * 0.07);
    const cNx = new Float32Array(N);
    const cNy = new Float32Array(N);
    const cNz = new Float32Array(N);
    const cSmooth = new Float32Array(N);

    for (let idx = 0; idx < occCells.length; idx++) {
      const ci = occCells[idx];
      const i = ci % W, j = (ci - i) / W;
      const z0 = filtZ[ci];
      let dzdu = 0, dzdv = 0;
      const hasL = i > 0 && occ[ci - 1] && Math.abs(filtZ[ci - 1] - z0) <= stepWallThresh;
      const hasR = i + 1 < W && occ[ci + 1] && Math.abs(filtZ[ci + 1] - z0) <= stepWallThresh;
      if (hasL && hasR) dzdu = (filtZ[ci + 1] - filtZ[ci - 1]) / (2 * cellMm);
      else if (hasR) dzdu = (filtZ[ci + 1] - z0) / cellMm;
      else if (hasL) dzdu = (z0 - filtZ[ci - 1]) / cellMm;

      const hasB = j > 0 && occ[ci - W] && Math.abs(filtZ[ci - W] - z0) <= stepWallThresh;
      const hasT = j + 1 < H && occ[ci + W] && Math.abs(filtZ[ci + W] - z0) <= stepWallThresh;
      if (hasB && hasT) dzdv = (filtZ[ci + W] - filtZ[ci - W]) / (2 * cellMm);
      else if (hasT) dzdv = (filtZ[ci + W] - z0) / cellMm;
      else if (hasB) dzdv = (z0 - filtZ[ci - W]) / cellMm;

      const nl = Math.hypot(-dzdu, -dzdv, 1.0) || 1;
      cNx[ci] = -dzdu / nl;
      cNy[ci] = -dzdv / nl;
      cNz[ci] = 1.0 / nl;
    }

    for (let idx = 0; idx < occCells.length; idx++) {
      const ci = occCells[idx];
      const i = ci % W, j = (ci - i) / W;
      let minDot = 1.0;
      const nbs = [];
      if (i > 0 && occ[ci - 1]) nbs.push(ci - 1);
      if (i + 1 < W && occ[ci + 1]) nbs.push(ci + 1);
      if (j > 0 && occ[ci - W]) nbs.push(ci - W);
      if (j + 1 < H && occ[ci + W]) nbs.push(ci + W);
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        const d = cNx[ci] * cNx[nb] + cNy[ci] * cNy[nb] + cNz[ci] * cNz[nb];
        if (d < minDot) minDot = d;
      }
      cSmooth[ci] = minDot;
    }

    // 3. Spatially Connected Planar Roof Facet Growing (up to 28 facets; seeded strictly on true roof cells)
    const trueRoofSeeds = hasTrueRoof ? occCells.filter(ci => hasTrueRoof[ci]) : [];
    const seedPool = trueRoofSeeds.length >= 4 ? trueRoofSeeds : occCells;
    const sortedSeeds = seedPool.slice().sort((a, b) => cSmooth[b] - cSmooth[a]);
    const rawReg = new Int16Array(N).fill(-1);
    const q = new Int32Array(N);
    const cosStep = Math.cos((16 * Math.PI) / 180);
    const cosMean = Math.cos((20 * Math.PI) / 180);
    const maxStepZ = Math.max(2.6, cellMm * 2.1);
    const minFacetCells = Math.max(5, Math.floor(occCells.length * 0.005));
    const regions = [];

    for (let sIdx = 0; sIdx < sortedSeeds.length; sIdx++) {
      const start = sortedSeeds[sIdx];
      if (rawReg[start] !== -1) continue;
      const rId = regions.length;
      let head = 0, tail = 0;
      rawReg[start] = rId;
      q[tail++] = start;
      let snx = cNx[start], sny = cNy[start], snz = cNz[start];

      while (head < tail) {
        const cur = q[head++];
        const i = cur % W, j = (cur - i) / W;
        const ml = Math.hypot(snx, sny, snz) || 1;
        const mnx = snx / ml, mny = sny / ml, mnz = snz / ml;
        const nbs = [];
        if (i > 0) nbs.push(cur - 1);
        if (i + 1 < W) nbs.push(cur + 1);
        if (j > 0) nbs.push(cur - W);
        if (j + 1 < H) nbs.push(cur + W);
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          if (!occ[nb] || rawReg[nb] !== -1) continue;
          if (trueRoofSeeds.length >= 4 && !hasTrueRoof[nb]) continue;
          if (Math.abs(filtZ[nb] - filtZ[cur]) > maxStepZ) continue;
          const dStep = cNx[cur] * cNx[nb] + cNy[cur] * cNy[nb] + cNz[cur] * cNz[nb];
          if (dStep < cosStep) continue;
          const dMean = mnx * cNx[nb] + mny * cNy[nb] + mnz * cNz[nb];
          if (dMean < cosMean) continue;
          rawReg[nb] = rId;
          q[tail++] = nb;
          snx += cNx[nb]; sny += cNy[nb]; snz += cNz[nb];
        }
      }
      const cells = [];
      for (let k = 0; k < tail; k++) cells.push(q[k]);
      regions.push(cells);
    }

    // Keep up to 28 largest valid facets
    regions.sort((a, b) => b.length - a.length);
    const MAX_PLANES = 28;
    const planes = [];
    const label = new Int16Array(N).fill(-1);
    for (let r = 0; r < regions.length && planes.length < MAX_PLANES; r++) {
      if (regions[r].length < minFacetCells && planes.length > 0) break;
      const p = fitOlsPlane(regions[r]);
      if (!p) continue;
      const pid = planes.length;
      p.inlierCount = regions[r].length;
      planes.push(p);
      for (let k = 0; k < regions[r].length; k++) label[regions[r][k]] = pid;
    }

    if (planes.length === 0) {
      planes.push(fitOlsPlane(occCells) || { a: 0, b: 0, c: zMax, uBar: gridU0, vBar: gridV0, zBar: zMax, inlierCount: occCells.length });
      for (let idx = 0; idx < occCells.length; idx++) label[occCells[idx]] = 0;
    }

    // Architectural Plane Regularization: flat snap (< 8 deg), cardinal azimuth snap (<= 12 deg), symmetric gable pitch snap (<= 5 deg)
    const flatTan = Math.tan((8 * Math.PI) / 180);
    const cardSnapRad = (12 * Math.PI) / 180;
    for (let k = 0; k < planes.length; k++) {
      const p = planes[k];
      const slope = Math.hypot(p.a, p.b);
      if (slope < flatTan) {
        p.a = 0; p.b = 0; p.c = p.zBar; p.cardinal = 'flat';
      } else {
        const az = Math.atan2(p.b, p.a);
        const halfPi = Math.PI * 0.5;
        const nearestCard = Math.round(az / halfPi) * halfPi;
        if (Math.abs(az - nearestCard) <= cardSnapRad) {
          const isU = Math.abs(Math.cos(nearestCard)) > 0.5;
          if (isU) {
            p.b = 0;
            p.a = Math.sign(p.a || Math.cos(nearestCard)) * slope;
            p.cardinal = p.a >= 0 ? '+u' : '-u';
          } else {
            p.a = 0;
            p.b = Math.sign(p.b || Math.sin(nearestCard)) * slope;
            p.cardinal = p.b >= 0 ? '+v' : '-v';
          }
          p.c = p.zBar - p.a * p.uBar - p.b * p.vBar;
        } else {
          p.cardinal = 'diag';
        }
      }
    }

    const pitchSnapRad = (5 * Math.PI) / 180;
    for (let i = 0; i < planes.length; i++) {
      for (let j = i + 1; j < planes.length; j++) {
        const p1 = planes[i], p2 = planes[j];
        const oppU = (p1.cardinal === '+u' && p2.cardinal === '-u') || (p1.cardinal === '-u' && p2.cardinal === '+u');
        const oppV = (p1.cardinal === '+v' && p2.cardinal === '-v') || (p1.cardinal === '-v' && p2.cardinal === '+v');
        if (!oppU && !oppV) continue;
        const ang1 = Math.atan(Math.hypot(p1.a, p1.b));
        const ang2 = Math.atan(Math.hypot(p2.a, p2.b));
        if (Math.abs(ang1 - ang2) <= pitchSnapRad) {
          const avgSlope = Math.tan(0.5 * (ang1 + ang2));
          if (oppU) { p1.a = Math.sign(p1.a) * avgSlope; p2.a = Math.sign(p2.a) * avgSlope; }
          else { p1.b = Math.sign(p1.b) * avgSlope; p2.b = Math.sign(p2.b) * avgSlope; }
          p1.c = p1.zBar - p1.a * p1.uBar - p1.b * p1.vBar;
          p2.c = p2.zBar - p2.a * p2.uBar - p2.b * p2.vBar;
        }
      }
    }

    // 4. Spatially Local BFS Assignment for unassigned ridge/edge cells (planes NEVER extrapolate to disconnected wings)
    let bfsHead = 0, bfsTail = 0;
    for (let idx = 0; idx < occCells.length; idx++) {
      const ci = occCells[idx];
      if (label[ci] >= 0) q[bfsTail++] = ci;
    }
    while (bfsHead < bfsTail) {
      const cur = q[bfsHead++];
      const i = cur % W, j = (cur - i) / W;
      const nbs = [];
      if (i > 0) nbs.push(cur - 1);
      if (i + 1 < W) nbs.push(cur + 1);
      if (j > 0) nbs.push(cur - W);
      if (j + 1 < H) nbs.push(cur + W);
      for (let k = 0; k < nbs.length; k++) {
        const nb = nbs[k];
        if (!occ[nb] || label[nb] >= 0) continue;
        // Pick best-fitting adjacent labeled facet
        const nbi = nb % W, nbj = (nb - nbi) / W;
        const u = cellU(nb), v = cellV(nb), z = filtZ[nb];
        let bestL = label[cur], bestErr = Infinity;
        const cands = [label[cur]];
        if (nbi > 0 && label[nb - 1] >= 0) cands.push(label[nb - 1]);
        if (nbi + 1 < W && label[nb + 1] >= 0) cands.push(label[nb + 1]);
        if (nbj > 0 && label[nb - W] >= 0) cands.push(label[nb - W]);
        if (nbj + 1 < H && label[nb + W] >= 0) cands.push(label[nb + W]);
        for (let c = 0; c < cands.length; c++) {
          const p = planes[cands[c]];
          const err = Math.abs(p.a * u + p.b * v + p.c - z);
          if (err < bestErr) { bestErr = err; bestL = cands[c]; }
        }
        label[nb] = bestL;
        q[bfsTail++] = nb;
      }
    }
    // Fallback for any disconnected island with no seeded plane
    for (let idx = 0; idx < occCells.length; idx++) {
      const ci = occCells[idx];
      if (label[ci] < 0) label[ci] = 0;
    }

    // 4b. Absorb narrow transition/valley/curtain strip facets into best-fitting larger adjacent roof planes (Issue #432)
    const P = planes.length;
    if (P > 1) {
      const pCounts = new Int32Array(P);
      const pPerim = new Int32Array(P);
      const pAdj = Array.from({ length: P }, () => new Set());
      for (let idx = 0; idx < occCells.length; idx++) {
        const ci = occCells[idx];
        const lp = label[ci];
        if (lp < 0) continue;
        pCounts[lp]++;
        const i = ci % W, j = (ci - i) / W;
        const chkNb = (nb) => {
          if (occ[nb] && label[nb] >= 0 && label[nb] !== lp) {
            pPerim[lp]++;
            pAdj[lp].add(label[nb]);
          }
        };
        if (i > 0) chkNb(ci - 1);
        if (i + 1 < W) chkNb(ci + 1);
        if (j > 0) chkNb(ci - W);
        if (j + 1 < H) chkNb(ci + W);
      }
      const smallStripMax = Math.max(14, Math.floor(occCells.length * 0.014));
      const thinStripMax = Math.floor(occCells.length * 0.06);
      const absorbSet = new Uint8Array(P);
      for (let k = 0; k < P; k++) {
        if (pCounts[k] === 0 || pAdj[k].size === 0) continue;
        const isSmall = pCounts[k] < smallStripMax;
        const isThinStrip = pCounts[k] < thinStripMax && (pPerim[k] / Math.max(1, pCounts[k])) > 1.35;
        if (isSmall || isThinStrip) {
          let hasLargerNb = false;
          pAdj[k].forEach(nbL => { if (pCounts[nbL] > pCounts[k] * 1.4) hasLargerNb = true; });
          if (hasLargerNb) absorbSet[k] = 1;
        }
      }
      for (let idx = 0; idx < occCells.length; idx++) {
        const ci = occCells[idx];
        const lp = label[ci];
        if (lp < 0 || !absorbSet[lp]) continue;
        const u = cellU(ci), v = cellV(ci), z = filtZ[ci];
        let bestL = lp, bestErr = Infinity;
        pAdj[lp].forEach(nbL => {
          if (absorbSet[nbL]) return;
          const pn = planes[nbL];
          const err = Math.abs(pn.a * u + pn.b * v + pn.c - z);
          if (err < bestErr) { bestErr = err; bestL = nbL; }
        });
        label[ci] = bestL;
      }
    }

    // 5. Continuity-Aware Neighbor-Restricted Potts Smoothing (16 passes):
    //    Adds an inter-plane height-continuity penalty on non-wall seams so intersecting roof planes
    //    snap their boundary directly onto their analytical 3D intersection line P_A(u,v) = P_B(u,v) (zero waterfalls!)
    const storyCliffThresh = Math.max(8.0, spanZ * 0.09);
    const hardCliffThresh = Math.max(14.0, spanZ * 0.14);
    const isRealStoryWallEdge = (c1, c2) => {
      const sd = Math.abs(filtZ[c1] - filtZ[c2]);
      if (sd > hardCliffThresh) return true;
      if (sd > storyCliffThresh && cellWallSupport && (cellWallSupport[c1] || cellWallSupport[c2])) return true;
      return false;
    };

    if (P > 1) {
      const pottsLambda = Math.max(1.2, cellMm * 1.1);
      const capErr = Math.max(4.5, spanZ * 0.06);
      for (let pass = 0; pass < 16; pass++) {
        let changed = 0;
        for (let parity = 0; parity < 2; parity++) {
          for (let j = 0; j < H; j++) {
            for (let i = (j + parity) & 1; i < W; i += 2) {
              const ci = j * W + i;
              if (!occ[ci]) continue;
              const curL = label[ci];
              const cands = [curL];
              const nbs = [];
              if (i > 0 && occ[ci - 1]) { nbs.push(ci - 1); if (cands.indexOf(label[ci - 1]) === -1) cands.push(label[ci - 1]); }
              if (i + 1 < W && occ[ci + 1]) { nbs.push(ci + 1); if (cands.indexOf(label[ci + 1]) === -1) cands.push(label[ci + 1]); }
              if (j > 0 && occ[ci - W]) { nbs.push(ci - W); if (cands.indexOf(label[ci - W]) === -1) cands.push(label[ci - W]); }
              if (j + 1 < H && occ[ci + W]) { nbs.push(ci + W); if (cands.indexOf(label[ci + W]) === -1) cands.push(label[ci + W]); }
              if (cands.length <= 1) continue;
              const u = cellU(ci), v = cellV(ci), z = filtZ[ci];
              let bestK = curL, bestE = Infinity;
              for (let c = 0; c < cands.length; c++) {
                const k = cands[c];
                const pk = planes[k];
                let e = Math.min(capErr, Math.abs(pk.a * u + pk.b * v + pk.c - z));
                for (let n = 0; n < nbs.length; n++) {
                  const nb = nbs[n];
                  const ln = label[nb];
                  if (ln !== k) {
                    e += pottsLambda;
                    if (!isRealStoryWallEdge(ci, nb)) {
                      const um = 0.5 * (u + cellU(nb)), vm = 0.5 * (v + cellV(nb));
                      const pn = planes[ln];
                      const seamGap = Math.abs((pk.a - pn.a) * um + (pk.b - pn.b) * vm + (pk.c - pn.c));
                      e += 1.25 * Math.min(14.0, seamGap);
                    }
                  }
                }
                if (e < bestE) { bestE = e; bestK = k; }
              }
              if (bestK !== curL) { label[ci] = bestK; changed++; }
            }
          }
        }
        if (changed === 0) break;
      }

      // 5a. Auto-straighten isolated 1-cell jagged dormer/step-wall cliff teeth (Issue #433)
      const tmpLbl = new Int16Array(label);
      for (let pass = 0; pass < 2; pass++) {
        tmpLbl.set(label);
        let smoothed = 0;
        for (let j = 1; j < H - 1; j++) {
          for (let i = 1; i < W - 1; i++) {
            const ci = j * W + i;
            if (!occ[ci]) continue;
            const l = label[ci];
            const nL = occ[ci - 1] ? label[ci - 1] : -1;
            const nR = occ[ci + 1] ? label[ci + 1] : -1;
            const nB = occ[ci - W] ? label[ci - W] : -1;
            const nT = occ[ci + W] ? label[ci + W] : -1;
            const cands = [nL, nR, nB, nT].filter(x => x >= 0 && x !== l);
            if (cands.length >= 3) {
              // If >= 3 cardinal neighbors share the same other plane, flatten this 1-cell cliff tooth
              let bestNb = -1, bestCnt = 0;
              for (let a = 0; a < cands.length; a++) {
                let cnt = 0;
                for (let b = 0; b < cands.length; b++) if (cands[b] === cands[a]) cnt++;
                if (cnt > bestCnt) { bestCnt = cnt; bestNb = cands[a]; }
              }
              if (bestCnt >= 3 && bestNb >= 0) {
                tmpLbl[ci] = bestNb;
                smoothed++;
              }
            }
          }
        }
        label.set(tmpLbl);
        if (smoothed === 0) break;
      }
    }

    // Re-center plane constants c & compute per-plane median sRGB roof color
    const planeCells = Array.from({ length: P }, () => []);
    for (let idx = 0; idx < occCells.length; idx++) {
      const ci = occCells[idx];
      if (label[ci] >= 0) planeCells[label[ci]].push(ci);
    }
    const planeColors = [];
    let activePlaneCount = 0;
    for (let k = 0; k < P; k++) {
      const list = planeCells[k];
      if (list.length === 0) {
        planeColors.push([0.35, 0.38, 0.42]);
        continue;
      }
      activePlaneCount++;
      const p = planes[k];
      const res = new Float32Array(list.length);
      const rs = new Float32Array(list.length);
      const gs = new Float32Array(list.length);
      const bs = new Float32Array(list.length);
      for (let m = 0; m < list.length; m++) {
        const ci = list[m];
        res[m] = filtZ[ci] - (p.a * cellU(ci) + p.b * cellV(ci));
        rs[m] = cellColor[ci * 3];
        gs[m] = cellColor[ci * 3 + 1];
        bs[m] = cellColor[ci * 3 + 2];
      }
      res.sort(); rs.sort(); gs.sort(); bs.sort();
      const mid = Math.floor(list.length * 0.5);
      p.c = res[mid];
      planeColors.push([rs[mid], gs[mid], bs[mid]]);
    }

    // 5b. Analytical 2D Roof Crease Vertex Projection:
    //     Pull interior grid vertices along continuous 2-plane roof ridges/hips/valleys directly onto
    //     their exact plane intersection line (a_A - a_B)u + (b_A - b_B)v + (c_A - c_B) = 0
    if (vertU && vertV) {
      const maxProj = cellMm * 0.90;
      for (let gj = 1; gj < H; gj++) {
        for (let gi = 1; gi < W; gi++) {
          const g = gj * GW + gi;
          if (isBndVert && isBndVert[g]) continue;
          const c0 = gj * W + gi, c1 = gj * W + (gi - 1), c2 = (gj - 1) * W + (gi - 1), c3 = (gj - 1) * W + gi;
          if (!occ[c0] || !occ[c1] || !occ[c2] || !occ[c3]) continue;
          const cList = [c0, c1, c2, c3];
          let pA = -1, pB = -1, multi = false, hasCliff = false;
          for (let a = 0; a < 4; a++) {
            const la = label[cList[a]];
            if (pA === -1) pA = la;
            else if (la !== pA) {
              if (pB === -1) pB = la;
              else if (la !== pB) multi = true;
            }
            for (let b = a + 1; b < 4; b++) {
              if (isRealStoryWallEdge(cList[a], cList[b])) hasCliff = true;
            }
          }
          if (multi || hasCliff || pA < 0 || pB < 0) continue;
          const da = planes[pA].a - planes[pB].a;
          const db = planes[pA].b - planes[pB].b;
          const dNorm = Math.hypot(da, db);
          if (dNorm < 0.12) continue;
          const dc = planes[pA].c - planes[pB].c;
          const signedDist = (da * vertU[g] + db * vertV[g] + dc) / dNorm;
          const shift = Math.max(-maxProj, Math.min(maxProj, signedDist));
          vertU[g] -= (da / dNorm) * shift;
          vertV[g] -= (db / dNorm) * shift;
        }
      }
    }

    // Evaluate per-cell 4 corner Z heights directly from pure plane equations (no filtZ dent-clamping, Issue #432)
    const rawBase = opts.baseThicknessMm !== undefined ? Number(opts.baseThicknessMm) : 4.0;
    const baseLiftMm = Number.isFinite(rawBase) ? Math.max(0.0, Math.min(30.0, rawBase)) : 4.0;
    const minRoofZ = baseLiftMm + Math.max(1.5, spanZ * 0.04);
    const maxRoofZ = baseLiftMm + spanZ * 1.08 + 2.0;

    const cornersZ = new Float32Array(N * 4);
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (!occ[ci]) continue;
        const p = planes[label[ci]];
        const g00 = j * GW + i, g10 = g00 + 1, g11 = g00 + GW + 1, g01 = g00 + GW;
        const evalZ = (u, v) => Math.max(minRoofZ, Math.min(maxRoofZ, (p.a * u + p.b * v + p.c - zMin) + baseLiftMm));
        cornersZ[ci * 4] = evalZ(vertU[g00], vertV[g00]);
        cornersZ[ci * 4 + 1] = evalZ(vertU[g10], vertV[g10]);
        cornersZ[ci * 4 + 2] = evalZ(vertU[g11], vertV[g11]);
        cornersZ[ci * 4 + 3] = evalZ(vertU[g01], vertV[g01]);
      }
    }

    // 6. Strict Anti-Waterfall Weld Gate (Issue #432):
    //    ONLY weld incident roof corners when their evaluated plane heights already agree within maxWeldGap!
    //    True ridges/hips/valleys (projected onto P_A=P_B) weld cleanly, while upper-over-lower roof drops stay
    //    100% dead-flat and connect via crisp vertical white WallSurface step-walls (ZERO 80° blue waterfalls!).
    const maxWeldGap = Math.max(2.4, cellMm * 1.75);
    for (let gj = 0; gj <= H; gj++) {
      for (let gi = 0; gi <= W; gi++) {
        const refs = [];
        const cIds = [];
        if (gi < W && gj < H && occ[gj * W + gi]) { refs.push((gj * W + gi) * 4 + 0); cIds.push(gj * W + gi); }
        if (gi > 0 && gj < H && occ[gj * W + (gi - 1)]) { refs.push((gj * W + (gi - 1)) * 4 + 1); cIds.push(gj * W + (gi - 1)); }
        if (gi > 0 && gj > 0 && occ[(gj - 1) * W + (gi - 1)]) { refs.push(((gj - 1) * W + (gi - 1)) * 4 + 2); cIds.push((gj - 1) * W + (gi - 1)); }
        if (gi < W && gj > 0 && occ[(gj - 1) * W + gi]) { refs.push(((gj - 1) * W + gi) * 4 + 3); cIds.push((gj - 1) * W + gi); }
        if (refs.length < 2) continue;

        const used = new Uint8Array(refs.length);
        for (let a = 0; a < refs.length; a++) {
          if (used[a]) continue;
          const grp = [a];
          used[a] = 1;
          let sumZ = cornersZ[refs[a]];
          let grpMinZ = cornersZ[refs[a]], grpMaxZ = cornersZ[refs[a]];
          for (let g = 0; g < grp.length; g++) {
            const cur = grp[g];
            for (let b = 0; b < refs.length; b++) {
              if (used[b]) continue;
              const zb = cornersZ[refs[b]];
              if (Math.abs(cornersZ[refs[cur]] - zb) > maxWeldGap) continue;
              const nMin = Math.min(grpMinZ, zb), nMax = Math.max(grpMaxZ, zb);
              if (nMax - nMin > maxWeldGap * 1.15) continue;
              if (!isRealStoryWallEdge(cIds[cur], cIds[b])) {
                used[b] = 1;
                grp.push(b);
                sumZ += zb;
                grpMinZ = nMin; grpMaxZ = nMax;
              }
            }
          }
          if (grp.length > 1) {
            const avg = sumZ / grp.length;
            for (let g = 0; g < grp.length; g++) cornersZ[refs[grp[g]]] = avg;
          }
        }
      }
    }

    // Guarantee zero edge X-crossings on any interior edge (required for monotone watertight step-walls)
    for (let pass = 0; pass < 3; pass++) {
      let fixed = 0;
      // Vertical grid edges separating (i-1, j) and (i, j)
      for (let j = 0; j < H; j++) {
        for (let i = 1; i < W; i++) {
          const cL = j * W + (i - 1), cR = j * W + i;
          if (!occ[cL] || !occ[cR]) continue;
          const d0 = cornersZ[cL * 4 + 1] - cornersZ[cR * 4 + 0];
          const d1 = cornersZ[cL * 4 + 2] - cornersZ[cR * 4 + 3];
          if (d0 * d1 < -1e-6) {
            if (Math.abs(d0) <= Math.abs(d1)) {
              const avg = 0.5 * (cornersZ[cL * 4 + 1] + cornersZ[cR * 4 + 0]);
              cornersZ[cL * 4 + 1] = avg; cornersZ[cR * 4 + 0] = avg;
            } else {
              const avg = 0.5 * (cornersZ[cL * 4 + 2] + cornersZ[cR * 4 + 3]);
              cornersZ[cL * 4 + 2] = avg; cornersZ[cR * 4 + 3] = avg;
            }
            fixed++;
          }
        }
      }
      // Horizontal grid edges separating (i, j-1) and (i, j)
      for (let j = 1; j < H; j++) {
        for (let i = 0; i < W; i++) {
          const cB = (j - 1) * W + i, cT = j * W + i;
          if (!occ[cB] || !occ[cT]) continue;
          const d0 = cornersZ[cB * 4 + 3] - cornersZ[cT * 4 + 0];
          const d1 = cornersZ[cB * 4 + 2] - cornersZ[cT * 4 + 1];
          if (d0 * d1 < -1e-6) {
            if (Math.abs(d0) <= Math.abs(d1)) {
              const avg = 0.5 * (cornersZ[cB * 4 + 3] + cornersZ[cT * 4 + 0]);
              cornersZ[cB * 4 + 3] = avg; cornersZ[cT * 4 + 0] = avg;
            } else {
              const avg = 0.5 * (cornersZ[cB * 4 + 2] + cornersZ[cT * 4 + 1]);
              cornersZ[cB * 4 + 2] = avg; cornersZ[cT * 4 + 1] = avg;
            }
            fixed++;
          }
        }
      }
      if (fixed === 0) break;
    }

    return { planes, planeColors, label, cornersZ, filtZ, baseLiftMm, activePlaneCount };
  },

  _extractWallWindowsAndDoors(grid, roofData, rotPos, indices, triColors, opts = {}) {
    const { W, H, cellMm, gridU0, gridV0, zMin, occ } = grid;
    const { cornersZ, baseLiftMm } = roofData;
    const includeOpenings = opts.archMode !== 'cad_lod2' && opts.includeOpenings !== false;

    // 1. Collect contiguous flat exterior wall faces W_m (axis 'u' or 'v', outward normal +/-1)
    //    AND first-class interior Dormer / Upper-Story Step-Walls (isStepWall: true, Issue #433)
    const walls = [];
    const edgeToWall = new Map(); // key `${dirCode}_${coord}_${segIdx}` or `s_${dirCode}_${coord}_${segIdx}` -> { wallIdx, col }

    // South walls (dirCode = 0, normal (0, -1), fixed gj = j, col runs increasing i)
    for (let j = 0; j < H; j++) {
      let i = 0;
      while (i < W) {
        if (occ[j * W + i] && (j === 0 || !occ[(j - 1) * W + i])) {
          const start = i;
          while (i < W && occ[j * W + i] && (j === 0 || !occ[(j - 1) * W + i])) i++;
          const wallIdx = walls.length;
          const colTopZ = [];
          let maxZ = 0;
          for (let c = start; c < i; c++) {
            const ci = j * W + c;
            const z0 = cornersZ[ci * 4 + 0], z1 = cornersZ[ci * 4 + 1];
            colTopZ.push(Math.min(z0, z1));
            if (z0 > maxZ) maxZ = z0;
            if (z1 > maxZ) maxZ = z1;
            edgeToWall.set(`0_${j}_${c}`, { wallIdx, col: c - start });
          }
          walls.push({
            dirCode: 0, nx: 0, ny: -1, planeCoord: gridV0 + j * cellMm,
            sOrigin: gridU0 + start * cellMm, sSign: 1,
            nCols: i - start, colTopZ, maxZ,
            wallColor: [0.85, 0.85, 0.85], openings: []
          });
        } else {
          i++;
        }
      }
    }
    // North walls (dirCode = 1, normal (0, +1), fixed gj = j+1, col runs decreasing i from end-1 down to start)
    for (let j = 0; j < H; j++) {
      let i = 0;
      while (i < W) {
        if (occ[j * W + i] && (j === H - 1 || !occ[(j + 1) * W + i])) {
          const start = i;
          while (i < W && occ[j * W + i] && (j === H - 1 || !occ[(j + 1) * W + i])) i++;
          const wallIdx = walls.length;
          const nCols = i - start;
          const colTopZ = new Array(nCols);
          let maxZ = 0;
          for (let c = start; c < i; c++) {
            const ci = j * W + c;
            const z0 = cornersZ[ci * 4 + 2], z1 = cornersZ[ci * 4 + 3];
            const col = (i - 1) - c; // CCW order: right-to-left along +U
            colTopZ[col] = Math.min(z0, z1);
            if (z0 > maxZ) maxZ = z0;
            if (z1 > maxZ) maxZ = z1;
            edgeToWall.set(`1_${j + 1}_${c}`, { wallIdx, col });
          }
          walls.push({
            dirCode: 1, nx: 0, ny: 1, planeCoord: gridV0 + (j + 1) * cellMm,
            sOrigin: gridU0 + i * cellMm, sSign: -1,
            nCols, colTopZ, maxZ,
            wallColor: [0.85, 0.85, 0.85], openings: []
          });
        } else {
          i++;
        }
      }
    }
    // East walls (dirCode = 2, normal (+1, 0), fixed gi = i+1, col runs increasing j)
    for (let i = 0; i < W; i++) {
      let j = 0;
      while (j < H) {
        if (occ[j * W + i] && (i === W - 1 || !occ[j * W + (i + 1)])) {
          const start = j;
          while (j < H && occ[j * W + i] && (i === W - 1 || !occ[j * W + (i + 1)])) j++;
          const wallIdx = walls.length;
          const colTopZ = [];
          let maxZ = 0;
          for (let c = start; c < j; c++) {
            const ci = c * W + i;
            const z0 = cornersZ[ci * 4 + 1], z1 = cornersZ[ci * 4 + 2];
            colTopZ.push(Math.min(z0, z1));
            if (z0 > maxZ) maxZ = z0;
            if (z1 > maxZ) maxZ = z1;
            edgeToWall.set(`2_${i + 1}_${c}`, { wallIdx, col: c - start });
          }
          walls.push({
            dirCode: 2, nx: 1, ny: 0, planeCoord: gridU0 + (i + 1) * cellMm,
            sOrigin: gridV0 + start * cellMm, sSign: 1,
            nCols: j - start, colTopZ, maxZ,
            wallColor: [0.85, 0.85, 0.85], openings: []
          });
        } else {
          j++;
        }
      }
    }
    // West walls (dirCode = 3, normal (-1, 0), fixed gi = i, col runs decreasing j)
    for (let i = 0; i < W; i++) {
      let j = 0;
      while (j < H) {
        if (occ[j * W + i] && (i === 0 || !occ[j * W + (i - 1)])) {
          const start = j;
          while (j < H && occ[j * W + i] && (i === 0 || !occ[j * W + (i - 1)])) j++;
          const wallIdx = walls.length;
          const nCols = j - start;
          const colTopZ = new Array(nCols);
          let maxZ = 0;
          for (let c = start; c < j; c++) {
            const ci = c * W + i;
            const z0 = cornersZ[ci * 4 + 3], z1 = cornersZ[ci * 4 + 0];
            const col = (j - 1) - c;
            colTopZ[col] = Math.min(z0, z1);
            if (z0 > maxZ) maxZ = z0;
            if (z1 > maxZ) maxZ = z1;
            edgeToWall.set(`3_${i}_${c}`, { wallIdx, col });
          }
          walls.push({
            dirCode: 3, nx: -1, ny: 0, planeCoord: gridU0 + i * cellMm,
            sOrigin: gridV0 + j * cellMm, sSign: -1,
            nCols, colTopZ, maxZ,
            wallColor: [0.85, 0.85, 0.85], openings: []
          });
        } else {
          j++;
        }
      }
    }

    // 1b. Collect interior Dormer / Upper-Story Step-Walls (Issue #433)
    this._appendCadStepWalls(grid, roofData, walls, edgeToWall, null);

    // 2. Allocate facade projection grids on every wall face and project original scan wall triangles
    const dz = cellMm;
    const facadeGrids = walls.map(w => {
      const nRows = Math.max(4, Math.ceil(w.maxZ / dz));
      const sz = w.nCols * nRows;
      return {
        nRows,
        sumL: new Float64Array(sz),
        sumR: new Float64Array(sz),
        sumG: new Float64Array(sz),
        sumB: new Float64Array(sz),
        sumW: new Float64Array(sz)
      };
    });

    const triCount = Math.floor(indices.length / 3);
    const maxPlaneDist = Math.max(4.5, cellMm * 3.8);
    const globalWallR = [], globalWallG = [], globalWallB = [];

    for (let t = 0; t < triCount; t++) {
      const ia = indices[t * 3] * 3, ib = indices[t * 3 + 1] * 3, ic = indices[t * 3 + 2] * 3;
      const au = rotPos[ia], av = rotPos[ia + 1], az = (rotPos[ia + 2] - zMin) + baseLiftMm;
      const bu = rotPos[ib], bv = rotPos[ib + 1], bz = (rotPos[ib + 2] - zMin) + baseLiftMm;
      const cu = rotPos[ic], cv = rotPos[ic + 1], cz = (rotPos[ic + 2] - zMin) + baseLiftMm;

      const nx = (bv - av) * (cz - az) - (bz - az) * (cv - av);
      const ny = (bz - az) * (cu - au) - (bu - au) * (cz - az);
      const nz = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-8) continue;
      if (Math.abs(nz / len) > 0.60) continue; // vertical/near-vertical walls only
      const hLen = Math.hypot(nx, ny);
      if (hLen < 1e-8) continue;
      const hnx = nx / hLen, hny = ny / hLen;

      const r = triColors ? triColors[t * 3] : 0.82;
      const g = triColors ? triColors[t * 3 + 1] : 0.82;
      const b = triColors ? triColors[t * 3 + 2] : 0.82;
      const labL = this.rgbToLab(r, g, b)[0];
      if (globalWallR.length < 4000) {
        globalWallR.push(r); globalWallG.push(g); globalWallB.push(b);
      }

      const mu = (au + bu + cu) / 3;
      const mv = (av + bv + cv) / 3;
      const mz = (az + bz + cz) / 3;

      // Find best matching CAD wall face within maxPlaneDist (respecting dormer step-wall vertical band [minZ..maxZ])
      let bestW = -1, bestDist = maxPlaneDist;
      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        const dot = hnx * w.nx + hny * w.ny;
        if (dot < 0.45) continue;
        if (w.isStepWall && (mz < (w.minZ || 0) - 1.5 || mz > w.maxZ + 1.5)) continue;
        const coord = (w.nx !== 0) ? mu : mv;
        const d = Math.abs(coord - w.planeCoord);
        if (d > bestDist) continue;
        const sCoord = (w.nx !== 0) ? mv : mu;
        const sLocal = (sCoord - w.sOrigin) * w.sSign;
        if (sLocal < -cellMm || sLocal > w.nCols * cellMm + cellMm) continue;
        bestDist = d;
        bestW = wi;
      }
      if (bestW < 0) continue;

      const w = walls[bestW];
      const fg = facadeGrids[bestW];
      const sa = (((w.nx !== 0) ? av : au) - w.sOrigin) * w.sSign;
      const sb = (((w.nx !== 0) ? bv : bu) - w.sOrigin) * w.sSign;
      const sc = (((w.nx !== 0) ? cv : cu) - w.sOrigin) * w.sSign;

      const c0 = Math.max(0, Math.floor(Math.min(sa, sb, sc) / cellMm));
      const c1 = Math.min(w.nCols - 1, Math.floor(Math.max(sa, sb, sc) / cellMm));
      const r0 = Math.max(0, Math.floor(Math.min(az, bz, cz) / dz));
      const r1 = Math.min(fg.nRows - 1, Math.floor(Math.max(az, bz, cz) / dz));
      const det = (sb - sc) * (az - cz) + (cz - bz) * (sa - sc);

      if (Math.abs(det) < 1e-6) {
        // Fallback centroid stamp for tiny triangles
        const mc = Math.max(0, Math.min(w.nCols - 1, Math.floor(((sa + sb + sc) / 3) / cellMm)));
        const mr = Math.max(0, Math.min(fg.nRows - 1, Math.floor(((az + bz + cz) / 3) / dz)));
        const bi = mr * w.nCols + mc;
        const wt = Math.max(0.05, len * 0.5);
        fg.sumL[bi] += labL * wt;
        fg.sumR[bi] += r * wt; fg.sumG[bi] += g * wt; fg.sumB[bi] += b * wt;
        fg.sumW[bi] += wt;
        continue;
      }
      const invDet = 1 / det;
      for (let rr = r0; rr <= r1; rr++) {
        const pz = (rr + 0.5) * dz;
        const rowOff = rr * w.nCols;
        for (let cc = c0; cc <= c1; cc++) {
          const ps = (cc + 0.5) * cellMm;
          const w0 = ((sb - sc) * (pz - cz) + (cz - bz) * (ps - sc)) * invDet;
          if (w0 < -0.05) continue;
          const w1 = ((sc - sa) * (pz - cz) + (az - cz) * (ps - sc)) * invDet;
          if (w1 < -0.05) continue;
          if (1 - w0 - w1 < -0.05) continue;
          const bi = rowOff + cc;
          fg.sumL[bi] += labL;
          fg.sumR[bi] += r; fg.sumG[bi] += g; fg.sumB[bi] += b;
          fg.sumW[bi] += 1;
        }
      }
    }

    let fallbackWallColor = [0.85, 0.85, 0.85];
    if (globalWallR.length > 0) {
      globalWallR.sort((a, b) => a - b);
      globalWallG.sort((a, b) => a - b);
      globalWallB.sort((a, b) => a - b);
      const mid = Math.floor(globalWallR.length * 0.5);
      fallbackWallColor = [globalWallR[mid], globalWallG[mid], globalWallB[mid]];
    }

    const sens = String(opts.windowSensitivity || 'med').toLowerCase();
    const darkDeltaL = sens === 'high' ? 8 : (sens === 'low' ? 16 : 11);
    let totalWindows = 0;
    let totalDoors = 0;

    // 3. Extract median wall color & rectangular Windows / Doors on each wall face
    for (let wi = 0; wi < walls.length; wi++) {
      const w = walls[wi];
      const fg = facadeGrids[wi];
      const sz = w.nCols * fg.nRows;
      const sampleLs = [], sampleRs = [], sampleGs = [], sampleBs = [];
      for (let bi = 0; bi < sz; bi++) {
        if (fg.sumW[bi] > 0) {
          sampleLs.push(fg.sumL[bi] / fg.sumW[bi]);
          sampleRs.push(fg.sumR[bi] / fg.sumW[bi]);
          sampleGs.push(fg.sumG[bi] / fg.sumW[bi]);
          sampleBs.push(fg.sumB[bi] / fg.sumW[bi]);
        }
      }
      if (sampleLs.length < 4) {
        w.wallColor = fallbackWallColor.slice();
        continue;
      }
      sampleLs.sort((a, b) => a - b);
      sampleRs.sort((a, b) => a - b);
      sampleGs.sort((a, b) => a - b);
      sampleBs.sort((a, b) => a - b);
      // Photo-RGB 2-Cluster Bimodal Wall K-Means (bright wall siding vs dark glass/door core)
      const wallIdxP = Math.min(sampleLs.length - 1, Math.floor(sampleLs.length * 0.72));
      const wallMedL = sampleLs[wallIdxP];
      w.wallColor = [sampleRs[wallIdxP], sampleGs[wallIdxP], sampleBs[wallIdxP]];

      if (!includeOpenings || w.nCols < 4 || fg.nRows < 4) continue;

      let cDark = sampleLs[Math.floor(sampleLs.length * 0.08)];
      let cWall = sampleLs[Math.min(sampleLs.length - 1, Math.floor(sampleLs.length * 0.78))];
      for (let it = 0; it < 6; it++) {
        let s0 = 0, n0 = 0, s1 = 0, n1 = 0;
        const mid = 0.5 * (cDark + cWall);
        for (let m = 0; m < sampleLs.length; m++) {
          if (sampleLs[m] <= mid) { s0 += sampleLs[m]; n0++; } else { s1 += sampleLs[m]; n1++; }
        }
        if (n0 > 0) cDark = s0 / n0;
        if (n1 > 0) cWall = s1 / n1;
      }
      const bimodalThresh = (cWall - cDark >= darkDeltaL * 1.15)
        ? Math.min(cWall - darkDeltaL, 0.5 * (cDark + cWall))
        : (wallMedL - darkDeltaL);

      // Mark dark candidate pixels (excluding 1-cell border on left/right, bottom dormer roof line, and top under-eave shadow band)
      const mask = new Uint8Array(sz);
      const eaveClearMm = Math.max(1.8, cellMm * 1.4);
      for (let cc = 1; cc < w.nCols - 1; cc++) {
        const minRow = (w.isStepWall && w.colBotZ)
          ? Math.max(0, Math.ceil((w.colBotZ[cc] + 0.8) / dz))
          : 0;
        const maxRow = Math.min(fg.nRows - 2, Math.floor((w.colTopZ[cc] - eaveClearMm) / dz));
        for (let rr = minRow; rr <= maxRow; rr++) {
          const bi = rr * w.nCols + cc;
          if (fg.sumW[bi] <= 0) continue;
          const cellL = fg.sumL[bi] / fg.sumW[bi];
          if (cellL <= bimodalThresh || (cellL < 28 && wallMedL > 44)) {
            mask[bi] = 1;
          }
        }
      }

      // Connected component labeling on facade grid
      const vis = new Uint8Array(sz);
      const q = new Int32Array(sz);
      const rawOpenings = [];
      const wallHeight = Math.max(1, w.maxZ - baseLiftMm);
      const minWCells = Math.max(2, Math.ceil(2.2 / cellMm));
      const minHCells = Math.max(2, Math.ceil(2.8 / dz));

      for (let bi = 0; bi < sz; bi++) {
        if (!mask[bi] || vis[bi]) continue;
        let head = 0, tail = 0;
        vis[bi] = 1; q[tail++] = bi;
        let minC = w.nCols, maxC = -1, minR = fg.nRows, maxR = -1;
        let sumR = 0, sumG = 0, sumB = 0, sumCoreL = 0;
        while (head < tail) {
          const cur = q[head++];
          const cc = cur % w.nCols;
          const rr = (cur - cc) / w.nCols;
          if (cc < minC) minC = cc;
          if (cc > maxC) maxC = cc;
          if (rr < minR) minR = rr;
          if (rr > maxR) maxR = rr;
          sumCoreL += fg.sumL[cur] / fg.sumW[cur];
          sumR += fg.sumR[cur] / fg.sumW[cur];
          sumG += fg.sumG[cur] / fg.sumW[cur];
          sumB += fg.sumB[cur] / fg.sumW[cur];
          if (cc > 0 && mask[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[tail++] = cur - 1; }
          if (cc + 1 < w.nCols && mask[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[tail++] = cur + 1; }
          if (rr > 0 && mask[cur - w.nCols] && !vis[cur - w.nCols]) { vis[cur - w.nCols] = 1; q[tail++] = cur - w.nCols; }
          if (rr + 1 < fg.nRows && mask[cur + w.nCols] && !vis[cur + w.nCols]) { vis[cur + w.nCols] = 1; q[tail++] = cur + w.nCols; }
        }
        const cw = maxC - minC + 1;
        const ch = maxR - minR + 1;
        if (cw < minWCells || ch < minHCells) continue;
        if (cw > w.nCols * 0.72) continue; // ignore whole-wall shade bands
        const fill = tail / (cw * ch);
        if (fill < 0.35) continue;

        // Local Bright-Wall Surround Verification (rejects cast wing/eave shadow gradients)
        const coreMeanL = sumCoreL / tail;
        const sideBright = (cStart, cEnd, rStart, rEnd) => {
          let sL = 0, cnt = 0;
          for (let rr = Math.max(0, rStart); rr <= Math.min(fg.nRows - 1, rEnd); rr++) {
            for (let cc = Math.max(0, cStart); cc <= Math.min(w.nCols - 1, cEnd); cc++) {
              const idxF = rr * w.nCols + cc;
              if (fg.sumW[idxF] > 0 && !mask[idxF]) {
                sL += fg.sumL[idxF] / fg.sumW[idxF];
                cnt++;
              }
            }
          }
          return cnt > 0 ? (sL / cnt) : -1;
        };
        const minFrameContrast = darkDeltaL * 0.75;
        let brightSides = 0;
        const leftL = sideBright(minC - 2, minC - 1, minR, maxR);
        const rightL = sideBright(maxC + 1, maxC + 2, minR, maxR);
        const topL = sideBright(minC, maxC, maxR + 1, maxR + 2);
        const botL = sideBright(minC, maxC, minR - 2, minR - 1);
        if (leftL >= 0 && leftL - coreMeanL >= minFrameContrast) brightSides++;
        if (rightL >= 0 && rightL - coreMeanL >= minFrameContrast) brightSides++;
        if (topL >= 0 && topL - coreMeanL >= minFrameContrast) brightSides++;
        if (botL >= 0 && botL - coreMeanL >= minFrameContrast) brightSides++;
        if (brightSides < 2) continue;

        let z0 = minR * dz;
        let z1 = (maxR + 1) * dz;
        const wMm = cw * cellMm;
        const hMm = z1 - z0;
        const aspect = hMm / Math.max(1e-3, wMm);

        // Classify Door (ground-reaching & upright) or Framed Garage Door (wide ground-reaching) vs Window
        // Dormer / upper-story step-walls sit above lower roofs, so openings there are always Windows (role=3)
        let role = 3; // Window
        let kind = 'window';
        const nearGround = !w.isStepWall && (z0 <= baseLiftMm + Math.max(4.5, wallHeight * 0.16));
        const has3SideFrame = (leftL >= 0 && leftL - coreMeanL >= minFrameContrast) &&
          (rightL >= 0 && rightL - coreMeanL >= minFrameContrast) &&
          (topL >= 0 && topL - coreMeanL >= minFrameContrast);
        if (nearGround && aspect >= 1.05 && hMm <= wallHeight * 0.78) {
          role = 4; // Entry Door
          kind = 'door';
          z0 = Math.max(0.6, baseLiftMm);
        } else if (nearGround && has3SideFrame && aspect >= 0.35 && aspect < 1.05 &&
          hMm >= Math.max(8.5, wallHeight * 0.20) && wMm <= w.nCols * cellMm * 0.68) {
          role = 4; // Framed 1-Car / 2-Car Garage Door (Issue #432)
          kind = 'garage';
          z0 = Math.max(0.6, baseLiftMm);
        } else {
          if (z0 < baseLiftMm + Math.max(1.2, wallHeight * 0.06)) {
            if (aspect < 0.65) continue; // reject wide ground-level lawn shadow strip
            z0 = Math.max(0.6, baseLiftMm + Math.max(1.2, wallHeight * 0.06));
          }
        }
        if (z1 <= z0 + 1.5) continue;
        rawOpenings.push({
          c0: minC, c1: maxC, z0, z1, role, kind,
          color: [sumR / tail, sumG / tail, sumB / tail]
        });
      }

      if (rawOpenings.length === 0) continue;

      // Story Sill & Header Alignment: snap windows on the same story to shared sill/header Z
      const winOps = rawOpenings.filter(op => op.role === 3);
      const storyTol = Math.max(2.5, wallHeight * 0.08);
      const snapCluster = (ops, prop) => {
        const used = new Uint8Array(ops.length);
        for (let a = 0; a < ops.length; a++) {
          if (used[a]) continue;
          const grp = [a]; used[a] = 1;
          for (let b = a + 1; b < ops.length; b++) {
            if (!used[b] && Math.abs(ops[b][prop] - ops[a][prop]) <= storyTol) {
              used[b] = 1; grp.push(b);
            }
          }
          if (grp.length > 1) {
            const vals = grp.map(idx => ops[idx][prop]).sort((x, y) => x - y);
            const med = vals[Math.floor(vals.length * 0.5)];
            for (let g = 0; g < grp.length; g++) ops[grp[g]][prop] = med;
          }
        }
      };
      if (winOps.length >= 2) {
        snapCluster(winOps, 'z0');
        snapCluster(winOps, 'z1');
      }

      // Clamp to strict roof eave clearance and enforce >= 1-cell pier gap between openings
      rawOpenings.sort((a, b) => a.c0 - b.c0 || a.z0 - b.z0);
      const accepted = [];
      for (let k = 0; k < rawOpenings.length; k++) {
        const op = rawOpenings[k];
        op.c0 = Math.max(1, op.c0);
        op.c1 = Math.min(w.nCols - 2, op.c1);
        if (op.c1 < op.c0) continue;
        let minTopZ = Infinity;
        let maxBotZ = 0.6;
        for (let cc = op.c0; cc <= op.c1; cc++) {
          if (w.colTopZ[cc] < minTopZ) minTopZ = w.colTopZ[cc];
          if (w.isStepWall && w.colBotZ && w.colBotZ[cc] + 0.8 > maxBotZ) maxBotZ = w.colBotZ[cc] + 0.8;
        }
        op.z1 = Math.min(op.z1, minTopZ - 0.8);
        op.z0 = Math.max(maxBotZ, op.z0);
        if (op.z1 - op.z0 < 1.8) continue;

        // Check overlap / pier clearance with already accepted openings on this wall
        let blocked = false;
        for (let m = 0; m < accepted.length; m++) {
          const prev = accepted[m];
          const cOverlap = (op.c0 <= prev.c1 + 1) && (op.c1 >= prev.c0 - 1);
          const zOverlap = (op.z0 <= prev.z1 + 0.5) && (op.z1 >= prev.z0 - 0.5);
          if (cOverlap && zOverlap) {
            // Trim horizontal column if possible, else skip overlapping duplicate
            if (op.c0 <= prev.c1 + 1 && op.c1 > prev.c1 + 2) {
              op.c0 = prev.c1 + 2;
            } else {
              blocked = true;
              break;
            }
          }
        }
        if (blocked || op.c1 < op.c0) continue;
        accepted.push(op);
        if (op.role === 4) totalDoors++; else totalWindows++;
      }
      w.openings = accepted;
    }

    return { walls, edgeToWall, totalWindows, totalDoors };
  },

  _synthesizeWatertightCadMesh(grid, roofData, facadeData, yawRad, centerXY, opts = {}) {
    const { W, H, cellMm, gridU0, gridV0, occ, vertU, vertV } = grid;
    const { planeColors, label, cornersZ } = roofData;
    const { walls, edgeToWall } = facadeData;
    const rawRecess = opts.archRecessMm !== undefined ? Number(opts.archRecessMm) : 1.5;
    const recessDepthMm = Number.isFinite(rawRecess) ? Math.max(0.0, Math.min(3.5, rawRecess)) : 1.5;

    const GW = W + 1;
    const GH = H + 1;
    const GN = GW * GH;

    // 1. Collect all Z stations at every grid vertex (gi, gj) so all incident walls/step-walls match 100%
    const rawStations = Array.from({ length: GN }, () => []);
    const addStation = (gi, gj, z) => {
      rawStations[gj * GW + gi].push(Math.round(z * 1000) / 1000);
    };

    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (!occ[ci]) continue;
        addStation(i, j, 0); addStation(i, j, cornersZ[ci * 4 + 0]);
        addStation(i + 1, j, 0); addStation(i + 1, j, cornersZ[ci * 4 + 1]);
        addStation(i + 1, j + 1, 0); addStation(i + 1, j + 1, cornersZ[ci * 4 + 2]);
        addStation(i, j + 1, 0); addStation(i, j + 1, cornersZ[ci * 4 + 3]);
      }
    }

    // Add opening Z stations (z0, z1) to every grid pillar along each opening's horizontal span
    const addWallOpeningStations = (dirCode, fixedCoord, segIdx, wallIdx, col) => {
      const w = walls[wallIdx];
      if (!w || !w.openings || w.openings.length === 0) return;
      for (let k = 0; k < w.openings.length; k++) {
        const op = w.openings[k];
        if (col < op.c0 || col > op.c1) continue;
        let gi0, gj0, gi1, gj1;
        if (dirCode === 0) { gi0 = segIdx; gj0 = fixedCoord; gi1 = segIdx + 1; gj1 = fixedCoord; }
        else if (dirCode === 1) { gi0 = segIdx + 1; gj0 = fixedCoord; gi1 = segIdx; gj1 = fixedCoord; }
        else if (dirCode === 2) { gi0 = fixedCoord; gj0 = segIdx; gi1 = fixedCoord; gj1 = segIdx + 1; }
        else { gi0 = fixedCoord; gj0 = segIdx + 1; gi1 = fixedCoord; gj1 = segIdx; }
        addStation(gi0, gj0, op.z0); addStation(gi0, gj0, op.z1);
        addStation(gi1, gj1, op.z0); addStation(gi1, gj1, op.z1);
      }
    };
    edgeToWall.forEach((info, key) => {
      const parts = key.split('_');
      if (parts[0] === 's') {
        addWallOpeningStations(parseInt(parts[1], 10), parseInt(parts[2], 10), parseInt(parts[3], 10), info.wallIdx, info.col);
      } else {
        addWallOpeningStations(parseInt(parts[0], 10), parseInt(parts[1], 10), parseInt(parts[2], 10), info.wallIdx, info.col);
      }
    });

    // Deduplicate sorted Z stations per grid vertex (within 1e-3 mm)
    const stations = new Array(GN);
    for (let g = 0; g < GN; g++) {
      const arr = rawStations[g];
      if (arr.length === 0) { stations[g] = []; continue; }
      arr.sort((a, b) => a - b);
      const dedup = [arr[0]];
      for (let k = 1; k < arr.length; k++) {
        if (arr[k] - dedup[dedup.length - 1] > 1e-3) dedup.push(arr[k]);
      }
      stations[g] = dedup;
    }

    const snapZ = (gi, gj, z) => {
      const st = stations[gj * GW + gi];
      const target = Math.round(z * 1000) / 1000;
      let bestIdx = 0, bestD = Infinity;
      for (let k = 0; k < st.length; k++) {
        const d = Math.abs(st[k] - target);
        if (d < bestD) { bestD = d; bestIdx = k; }
      }
      return bestIdx;
    };

    // Vertex allocator with exact sharing on grid pillars + dedicated recessed opening vertices
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const verts = []; // flat x,y,z
    const pushVertUVZ = (u, v, z) => {
      const id = verts.length / 3;
      const x = centerXY.x + u * cosY - v * sinY;
      const y = centerXY.y + u * sinY + v * cosY;
      verts.push(x, y, z);
      return id;
    };

    const gridVertIds = new Array(GN);
    for (let gj = 0; gj < GH; gj++) {
      for (let gi = 0; gi < GW; gi++) {
        const g = gj * GW + gi;
        const st = stations[g];
        if (st.length === 0) continue;
        const u = vertU ? vertU[g] : (gridU0 + gi * cellMm);
        const v = vertV ? vertV[g] : (gridV0 + gj * cellMm);
        const ids = new Int32Array(st.length);
        for (let k = 0; k < st.length; k++) ids[k] = pushVertUVZ(u, v, st[k]);
        gridVertIds[g] = ids;
      }
    }

    const recessVertMap = new Map();
    const getRecessVert = (opKey, gi, gj, zVal, nx, ny) => {
      const zk = Math.round(zVal * 1000);
      const k = `${opKey}_${gi}_${gj}_${zk}`;
      let id = recessVertMap.get(k);
      if (id === undefined) {
        const g = gj * GW + gi;
        const baseU = vertU ? vertU[g] : (gridU0 + gi * cellMm);
        const baseV = vertV ? vertV[g] : (gridV0 + gj * cellMm);
        const u = baseU - nx * recessDepthMm;
        const v = baseV - ny * recessDepthMm;
        id = pushVertUVZ(u, v, zVal);
        recessVertMap.set(k, id);
      }
      return id;
    };

    // Separate exterior triangles (Walls=1, Roofs=2, Windows=3, Doors=4) from bottom cap (Ground=0)
    const extIdx = [], extCol = [], extRole = [];
    const botIdx = [], botCol = [];

    const pushExtTri = (a, b, c, col, role) => {
      if (a === b || b === c || c === a) return;
      extIdx.push(a, b, c);
      extCol.push(col[0], col[1], col[2]);
      extRole.push(role);
    };
    const pushExtQuad = (a, b, c, d, col, role) => {
      pushExtTri(a, b, c, col, role);
      pushExtTri(a, c, d, col, role);
    };

    // 2. Emit planar RoofSurface quads (role=2) and GroundSurface bottom caps (role=0)
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (!occ[ci]) continue;
        const g00 = j * GW + i;
        const g10 = j * GW + (i + 1);
        const g11 = (j + 1) * GW + (i + 1);
        const g01 = (j + 1) * GW + i;

        const r00 = gridVertIds[g00][snapZ(i, j, cornersZ[ci * 4 + 0])];
        const r10 = gridVertIds[g10][snapZ(i + 1, j, cornersZ[ci * 4 + 1])];
        const r11 = gridVertIds[g11][snapZ(i + 1, j + 1, cornersZ[ci * 4 + 2])];
        const r01 = gridVertIds[g01][snapZ(i, j + 1, cornersZ[ci * 4 + 3])];
        const rCol = planeColors[label[ci]] || [0.35, 0.38, 0.42];
        pushExtQuad(r00, r10, r11, r01, rCol, 2);

        const b00 = gridVertIds[g00][0];
        const b10 = gridVertIds[g10][0];
        const b11 = gridVertIds[g11][0];
        const b01 = gridVertIds[g01][0];
        botIdx.push(b00, b01, b11, b00, b11, b10);
        botCol.push(0.25, 0.27, 0.30, 0.25, 0.27, 0.30);
      }
    }

    // Helper: emit a monotone vertical strip along grid edge (gi0,gj0) -> (gi1,gj1)
    // spanning from [zLo0, zHi0] on pillar 0 and [zLo1, zHi1] on pillar 1
    const emitWallStrip = (gi0, gj0, zLo0, zHi0, gi1, gj1, zLo1, zHi1, wallCol, wallInfo = null, stripRole = 1) => {
      const g0 = gj0 * GW + gi0;
      const g1 = gj1 * GW + gi1;
      const st0 = stations[g0], st1 = stations[g1];
      const vid0 = gridVertIds[g0], vid1 = gridVertIds[g1];
      let a = snapZ(gi0, gj0, zLo0);
      const aEnd = snapZ(gi0, gj0, zHi0);
      let b = snapZ(gi1, gj1, zLo1);
      const bEnd = snapZ(gi1, gj1, zHi1);
      if (a >= aEnd && b >= bEnd) return;

      const wObj = wallInfo ? walls[wallInfo.wallIdx] : null;
      const col = wallInfo ? wallInfo.col : -1;
      const findOpeningForBand = (zLow, zHigh) => {
        if (!wObj || !wObj.openings || wObj.openings.length === 0) return null;
        const zMid = 0.5 * (zLow + zHigh);
        for (let k = 0; k < wObj.openings.length; k++) {
          const op = wObj.openings[k];
          if (col >= op.c0 && col <= op.c1 && zMid > op.z0 && zMid < op.z1) {
            return { op, opKey: `w${wallInfo.wallIdx}_o${k}` };
          }
        }
        return null;
      };

      while (a < aEnd || b < bEnd) {
        if (a < aEnd && b < bEnd && Math.abs(st0[a] - st1[b]) < 1e-3 && Math.abs(st0[a + 1] - st1[b + 1]) < 1e-3) {
          // Exact horizontal quad band [zLow, zHigh]
          const zLow = st0[a], zHigh = st0[a + 1];
          const pLo = vid0[a], pHi = vid0[a + 1];
          const qLo = vid1[b], qHi = vid1[b + 1];
          const hit = findOpeningForBand(zLow, zHigh);

          if (hit) {
            const { op, opKey } = hit;
            if (recessDepthMm > 0.02) {
              const pLoR = getRecessVert(opKey, gi0, gj0, zLow, wObj.nx, wObj.ny);
              const qLoR = getRecessVert(opKey, gi1, gj1, zLow, wObj.nx, wObj.ny);
              const qHiR = getRecessVert(opKey, gi1, gj1, zHigh, wObj.nx, wObj.ny);
              const pHiR = getRecessVert(opKey, gi0, gj0, zHigh, wObj.nx, wObj.ny);
              // Recessed back face (Window=3 or Door=4)
              pushExtQuad(pLoR, qLoR, qHiR, pHiR, op.color, op.role);
              // 4 perimeter reveals (WallSurface=1) strictly along opening boundary
              if (Math.abs(zLow - op.z0) < 1e-3) {
                pushExtQuad(pLo, qLo, qLoR, pLoR, wallCol, 1); // Bottom sill (+Z)
              }
              if (Math.abs(zHigh - op.z1) < 1e-3) {
                pushExtQuad(qHi, pHi, pHiR, qHiR, wallCol, 1); // Top header (-Z)
              }
              if (col === op.c0) {
                pushExtQuad(pHi, pLo, pLoR, pHiR, wallCol, 1); // Left jamb
              }
              if (col === op.c1) {
                pushExtQuad(qLo, qHi, qHiR, qLoR, wallCol, 1); // Right jamb
              }
            } else {
              pushExtQuad(pLo, qLo, qHi, pHi, op.color, op.role);
            }
          } else {
            pushExtQuad(pLo, qLo, qHi, pHi, wallCol, stripRole);
          }
          a++; b++;
        } else if (a < aEnd && (b >= bEnd || st0[a + 1] <= st1[b + 1])) {
          pushExtTri(vid0[a], vid1[b], vid0[a + 1], wallCol, stripRole);
          a++;
        } else {
          pushExtTri(vid0[a], vid1[b], vid1[b + 1], wallCol, stripRole);
          b++;
        }
      }
    };

    const defaultWallCol = walls.length > 0 ? walls[0].wallColor : [0.85, 0.85, 0.85];

    // 3. Emit all Exterior Walls (with 3D-recessed Windows & Doors) and Interior Step-Walls
    // Horizontal edges along j = 0..H (separating cell (i, j-1) below and (i, j) above)
    for (let j = 0; j <= H; j++) {
      for (let i = 0; i < W; i++) {
        const hasBot = j > 0 && occ[(j - 1) * W + i];
        const hasTop = j < H && occ[j * W + i];
        if (!hasBot && !hasTop) continue;
        if (hasTop && !hasBot) {
          // South exterior wall: (i, j) -> (i+1, j)
          const ci = j * W + i;
          const info = edgeToWall.get(`0_${j}_${i}`) || null;
          const col = info ? walls[info.wallIdx].wallColor : defaultWallCol;
          emitWallStrip(i, j, 0, cornersZ[ci * 4 + 0], i + 1, j, 0, cornersZ[ci * 4 + 1], col, info);
        } else if (hasBot && !hasTop) {
          // North exterior wall: (i+1, j) -> (i, j)
          const ci = (j - 1) * W + i;
          const info = edgeToWall.get(`1_${j}_${i}`) || null;
          const col = info ? walls[info.wallIdx].wallColor : defaultWallCol;
          emitWallStrip(i + 1, j, 0, cornersZ[ci * 4 + 2], i, j, 0, cornersZ[ci * 4 + 3], col, info);
        } else {
          // Interior step-wall between cB = (i, j-1) and cT = (i, j)
          const cB = (j - 1) * W + i, cT = j * W + i;
          const zB0 = cornersZ[cB * 4 + 3], zB1 = cornersZ[cB * 4 + 2];
          const zT0 = cornersZ[cT * 4 + 0], zT1 = cornersZ[cT * 4 + 1];
          const maxStep = Math.max(Math.abs(zT0 - zB0), Math.abs(zT1 - zB1));
          const isRoofRidgeSeam = maxStep <= Math.max(2.4, cellMm * 1.75);
          if (zT0 > zB0 + 1e-3 || zT1 > zB1 + 1e-3) {
            const stepInfo = isRoofRidgeSeam ? null : (edgeToWall.get(`s_0_${j}_${i}`) || null);
            const sCol = isRoofRidgeSeam ? (planeColors[label[cT]] || defaultWallCol) : (stepInfo ? walls[stepInfo.wallIdx].wallColor : defaultWallCol);
            emitWallStrip(i, j, zB0, zT0, i + 1, j, zB1, zT1, sCol, stepInfo, isRoofRidgeSeam ? 2 : 1);
          } else if (zB0 > zT0 + 1e-3 || zB1 > zT1 + 1e-3) {
            const stepInfo = isRoofRidgeSeam ? null : (edgeToWall.get(`s_1_${j}_${i}`) || null);
            const sCol = isRoofRidgeSeam ? (planeColors[label[cB]] || defaultWallCol) : (stepInfo ? walls[stepInfo.wallIdx].wallColor : defaultWallCol);
            emitWallStrip(i + 1, j, zT1, zB1, i, j, zT0, zB0, sCol, stepInfo, isRoofRidgeSeam ? 2 : 1);
          }
        }
      }
    }

    // Vertical edges along i = 0..W (separating cell (i-1, j) left and (i, j) right)
    for (let i = 0; i <= W; i++) {
      for (let j = 0; j < H; j++) {
        const hasLeft = i > 0 && occ[j * W + (i - 1)];
        const hasRight = i < W && occ[j * W + i];
        if (!hasLeft && !hasRight) continue;
        if (hasLeft && !hasRight) {
          // East exterior wall: (i, j) -> (i, j+1)
          const ci = j * W + (i - 1);
          const info = edgeToWall.get(`2_${i}_${j}`) || null;
          const col = info ? walls[info.wallIdx].wallColor : defaultWallCol;
          emitWallStrip(i, j, 0, cornersZ[ci * 4 + 1], i, j + 1, 0, cornersZ[ci * 4 + 2], col, info);
        } else if (hasRight && !hasLeft) {
          // West exterior wall: (i, j+1) -> (i, j)
          const ci = j * W + i;
          const info = edgeToWall.get(`3_${i}_${j}`) || null;
          const col = info ? walls[info.wallIdx].wallColor : defaultWallCol;
          emitWallStrip(i, j + 1, 0, cornersZ[ci * 4 + 3], i, j, 0, cornersZ[ci * 4 + 0], col, info);
        } else {
          // Interior step-wall between cL = (i-1, j) and cR = (i, j)
          const cL = j * W + (i - 1), cR = j * W + i;
          const zL0 = cornersZ[cL * 4 + 1], zL1 = cornersZ[cL * 4 + 2];
          const zR0 = cornersZ[cR * 4 + 0], zR1 = cornersZ[cR * 4 + 3];
          const maxStep = Math.max(Math.abs(zL0 - zR0), Math.abs(zL1 - zR1));
          const isRoofRidgeSeam = maxStep <= Math.max(2.4, cellMm * 1.75);
          if (zL0 > zR0 + 1e-3 || zL1 > zR1 + 1e-3) {
            const stepInfo = isRoofRidgeSeam ? null : (edgeToWall.get(`s_2_${i}_${j}`) || null);
            const sCol = isRoofRidgeSeam ? (planeColors[label[cL]] || defaultWallCol) : (stepInfo ? walls[stepInfo.wallIdx].wallColor : defaultWallCol);
            emitWallStrip(i, j, zR0, zL0, i, j + 1, zR1, zL1, sCol, stepInfo, isRoofRidgeSeam ? 2 : 1);
          } else if (zR0 > zL0 + 1e-3 || zR1 > zL1 + 1e-3) {
            const stepInfo = isRoofRidgeSeam ? null : (edgeToWall.get(`s_3_${i}_${j}`) || null);
            const sCol = isRoofRidgeSeam ? (planeColors[label[cR]] || defaultWallCol) : (stepInfo ? walls[stepInfo.wallIdx].wallColor : defaultWallCol);
            emitWallStrip(i, j + 1, zL1, zR1, i, j, zL0, zR0, sCol, stepInfo, isRoofRidgeSeam ? 2 : 1);
          }
        }
      }
    }

    const extTriCount = Math.floor(extIdx.length / 3);
    const botTriCount = Math.floor(botIdx.length / 3);
    const totalTris = extTriCount + botTriCount;
    const positions = new Float32Array(verts);
    const indices = new Uint32Array(totalTris * 3);
    const triColors = new Float32Array(totalTris * 3);
    const triArchRole = new Uint8Array(totalTris); // 0=Ground, 1=Wall, 2=Roof, 3=Window, 4=Door

    indices.set(extIdx, 0);
    indices.set(botIdx, extTriCount * 3);
    triColors.set(extCol, 0);
    triColors.set(botCol, extTriCount * 3);
    for (let t = 0; t < extTriCount; t++) triArchRole[t] = extRole[t];
    // bot tris stay 0 (GroundSurface)

    const check = this.inspectWatertight(indices);
    const dims = this.computeBounds(positions);

    return {
      positions,
      indices,
      triColors,
      triArchRole,
      topTriCount: extTriCount,
      isWatertight: check.isWatertight,
      openEdgeCount: check.openEdgeCount,
      dimensionsMm: { x: dims.sizeX, y: dims.sizeY, z: dims.sizeZ },
      archMeta: {
        lod: (opts.archMode === 'cad_lod2' || opts.includeOpenings === false) ? '2.0' : '3.0',
        yawRad,
        yawDeg: Math.round((yawRad * 180 / Math.PI) * 10) / 10,
        cellMm,
        recessDepthMm,
        roofPlaneCount: roofData.activePlaneCount,
        windowCount: facadeData.totalWindows,
        doorCount: facadeData.totalDoors
      }
    };
  },

  /**
   * Scan-to-Architectural CAD Rebuild (Issue #428):
   * Converts a noisy photogrammetry building scan into a watertight, Manhattan-aligned
   * architectural CAD solid (LoD2 Massing or LoD3 with 3D-recessed rectangular Windows & Doors).
   */
  reconstructArchitecturalCadModel(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices) return geom;
    const triCount = Math.floor(geom.indices.length / 3);
    if (triCount < 8) return geom;

    const bounds = this.computeBounds(geom.positions);
    const centerXY = { x: (bounds.minX + bounds.maxX) * 0.5, y: (bounds.minY + bounds.maxY) * 0.5 };
    const yawRad = this._estimateManhattanYaw(geom);
    const cosN = Math.cos(-yawRad);
    const sinN = Math.sin(-yawRad);

    const vCount = Math.floor(geom.positions.length / 3);
    const rotPos = new Float32Array(geom.positions.length);
    for (let i = 0; i < vCount; i++) {
      const dx = geom.positions[i * 3] - centerXY.x;
      const dy = geom.positions[i * 3 + 1] - centerXY.y;
      rotPos[i * 3] = dx * cosN - dy * sinN;
      rotPos[i * 3 + 1] = dx * sinN + dy * cosN;
      rotPos[i * 3 + 2] = geom.positions[i * 3 + 2];
    }

    const grid = this._regularizeOrthogonalFootprint(rotPos, geom.indices, geom.triColors, opts);
    if (!grid) return geom;
    const roofData = this._fitArchitecturalRoofPlanes(grid, opts);
    if (!roofData) return geom;
    const facadeData = this._extractWallWindowsAndDoors(grid, roofData, rotPos, geom.indices, geom.triColors, opts);
    const cad = this._synthesizeWatertightCadMesh(grid, roofData, facadeData, yawRad, centerXY, opts);
    if (!cad || cad.indices.length < 12) return geom;
    cad._cadState = { grid, roofData, facadeData, yawRad, centerXY, opts: { ...opts } };
    return cad;
  },

  // ---------------------------------------------------------------------------
  // 5c. Interactive Architectural CAD Editing Tools (Align Wall, +Window/+Door, Merge Roof)
  // ---------------------------------------------------------------------------

  /**
   * Collect contiguous interior Dormer / Upper-Story Step-Walls (Issue #433):
   * Promotes every interior vertical step-wall (|z_upper - z_lower| > maxWeldGap) to a first-class
   * CAD Wall object (isStepWall: true, colBotZ, colTopZ, minZ, maxZ, upperPlaneId, lowerPlaneId)
   * so Align Wall, +Opening, Resize/Align, Delete & automatic LoD3 window detection work on dormers.
   */
  _appendCadStepWalls(grid, roofData, walls, edgeToWall, oldWalls = null) {
    const { W, H, cellMm, gridU0, gridV0, occ } = grid;
    const { cornersZ, label } = roofData;
    const stepMin = Math.max(2.4, cellMm * 1.75);
    const defaultCol = (walls.length > 0 && walls[0].wallColor) ? walls[0].wallColor.slice() : [0.85, 0.85, 0.85];

    const dominantPlane = (arr) => {
      if (!arr || arr.length === 0) return -1;
      const counts = new Map();
      let best = arr[0], bestC = 0;
      for (let k = 0; k < arr.length; k++) {
        const v = arr[k];
        if (v < 0) continue;
        const c = (counts.get(v) || 0) + 1;
        counts.set(v, c);
        if (c > bestC) { bestC = c; best = v; }
      }
      return best;
    };

    const pushStepWall = (dirCode, nx, ny, planeCoord, sOrigin, sSign, colBotZ, colTopZ, minZ, maxZ, upperPlaneId, lowerPlaneId) => {
      const wallIdx = walls.length;
      const nCols = colTopZ.length;
      let wallColor = defaultCol.slice();
      const openings = [];
      if (Array.isArray(oldWalls)) {
        for (let oi = 0; oi < oldWalls.length; oi++) {
          const ow = oldWalls[oi];
          if (!ow.isStepWall || ow.dirCode !== dirCode) continue;
          if (Math.abs(ow.planeCoord - planeCoord) > cellMm * 6.5) continue;
          const oMin = Math.min(ow.sOrigin, ow.sOrigin + ow.sSign * ow.nCols * cellMm);
          const oMax = Math.max(ow.sOrigin, ow.sOrigin + ow.sSign * ow.nCols * cellMm);
          const nMin = Math.min(sOrigin, sOrigin + sSign * nCols * cellMm);
          const nMax = Math.max(sOrigin, sOrigin + sSign * nCols * cellMm);
          if (oMax <= nMin + 0.5 || oMin >= nMax - 0.5) continue;
          wallColor = ow.wallColor ? ow.wallColor.slice() : defaultCol.slice();
          if (Array.isArray(ow.openings)) {
            for (let k = 0; k < ow.openings.length; k++) {
              const op = ow.openings[k];
              const sA = ow.sOrigin + ow.sSign * (op.c0 + 0.5) * cellMm;
              const sB = ow.sOrigin + ow.sSign * (op.c1 + 0.5) * cellMm;
              const ncA = Math.round(((sA - sOrigin) * sSign) / cellMm - 0.5);
              const ncB = Math.round(((sB - sOrigin) * sSign) / cellMm - 0.5);
              const c0 = Math.max(1, Math.min(ncA, ncB));
              const c1 = Math.min(nCols - 2, Math.max(ncA, ncB));
              if (c1 < c0) continue;
              let minTop = Infinity, maxBot = 0.6;
              for (let cc = c0; cc <= c1; cc++) {
                if (colTopZ[cc] < minTop) minTop = colTopZ[cc];
                if (colBotZ[cc] + 0.8 > maxBot) maxBot = colBotZ[cc] + 0.8;
              }
              const z1 = Math.min(op.z1, minTop - 0.8);
              const z0 = Math.max(maxBot, op.z0);
              if (z1 - z0 >= 1.5) {
                openings.push({
                  c0, c1, z0, z1, role: op.role,
                  kind: op.kind || 'window',
                  color: op.color ? op.color.slice() : [0.10, 0.14, 0.20]
                });
              }
            }
          }
        }
      }
      walls.push({
        dirCode, nx, ny, planeCoord, sOrigin, sSign, nCols,
        colBotZ, colTopZ, minZ, maxZ,
        isStepWall: true, upperPlaneId, lowerPlaneId,
        wallColor, openings
      });
      return wallIdx;
    };

    // Horizontal interior step-walls along j = 1..H-1 (South-facing dirCode=0 & North-facing dirCode=1)
    for (let j = 1; j < H; j++) {
      // South-facing step-wall: cT = (i, j) > cB = (i, j-1)
      let i = 0;
      while (i < W) {
        const isSouthStep = (c) => {
          const cB = (j - 1) * W + c, cT = j * W + c;
          if (!occ[cB] || !occ[cT]) return false;
          const zB0 = cornersZ[cB * 4 + 3], zB1 = cornersZ[cB * 4 + 2];
          const zT0 = cornersZ[cT * 4 + 0], zT1 = cornersZ[cT * 4 + 1];
          return Math.max(Math.abs(zT0 - zB0), Math.abs(zT1 - zB1)) > stepMin && (zT0 > zB0 + 1e-3 || zT1 > zB1 + 1e-3);
        };
        if (isSouthStep(i)) {
          const start = i;
          while (i < W && isSouthStep(i)) i++;
          const colBotZ = [], colTopZ = [], uPlanes = [], lPlanes = [];
          let minZ = Infinity, maxZ = 0;
          for (let c = start; c < i; c++) {
            const cB = (j - 1) * W + c, cT = j * W + c;
            const zB0 = cornersZ[cB * 4 + 3], zB1 = cornersZ[cB * 4 + 2];
            const zT0 = cornersZ[cT * 4 + 0], zT1 = cornersZ[cT * 4 + 1];
            const bZ = Math.max(zB0, zB1), tZ = Math.min(zT0, zT1);
            colBotZ.push(bZ); colTopZ.push(tZ);
            if (Math.min(zB0, zB1) < minZ) minZ = Math.min(zB0, zB1);
            if (Math.max(zT0, zT1) > maxZ) maxZ = Math.max(zT0, zT1);
            uPlanes.push(label[cT]); lPlanes.push(label[cB]);
          }
          const wi = pushStepWall(0, 0, -1, gridV0 + j * cellMm, gridU0 + start * cellMm, 1,
            colBotZ, colTopZ, minZ, maxZ, dominantPlane(uPlanes), dominantPlane(lPlanes));
          for (let c = start; c < i; c++) edgeToWall.set(`s_0_${j}_${c}`, { wallIdx: wi, col: c - start });
        } else i++;
      }
      // North-facing step-wall: cB = (i, j-1) > cT = (i, j)
      i = 0;
      while (i < W) {
        const isNorthStep = (c) => {
          const cB = (j - 1) * W + c, cT = j * W + c;
          if (!occ[cB] || !occ[cT]) return false;
          const zB0 = cornersZ[cB * 4 + 3], zB1 = cornersZ[cB * 4 + 2];
          const zT0 = cornersZ[cT * 4 + 0], zT1 = cornersZ[cT * 4 + 1];
          return Math.max(Math.abs(zT0 - zB0), Math.abs(zT1 - zB1)) > stepMin && (zB0 > zT0 + 1e-3 || zB1 > zT1 + 1e-3);
        };
        if (isNorthStep(i)) {
          const start = i;
          while (i < W && isNorthStep(i)) i++;
          const nCols = i - start;
          const colBotZ = new Array(nCols), colTopZ = new Array(nCols);
          const uPlanes = [], lPlanes = [];
          let minZ = Infinity, maxZ = 0;
          for (let c = start; c < i; c++) {
            const cB = (j - 1) * W + c, cT = j * W + c;
            const zB0 = cornersZ[cB * 4 + 3], zB1 = cornersZ[cB * 4 + 2];
            const zT0 = cornersZ[cT * 4 + 0], zT1 = cornersZ[cT * 4 + 1];
            const col = (i - 1) - c;
            colBotZ[col] = Math.max(zT0, zT1); colTopZ[col] = Math.min(zB0, zB1);
            if (Math.min(zT0, zT1) < minZ) minZ = Math.min(zT0, zT1);
            if (Math.max(zB0, zB1) > maxZ) maxZ = Math.max(zB0, zB1);
            uPlanes.push(label[cB]); lPlanes.push(label[cT]);
          }
          const wi = pushStepWall(1, 0, 1, gridV0 + j * cellMm, gridU0 + i * cellMm, -1,
            colBotZ, colTopZ, minZ, maxZ, dominantPlane(uPlanes), dominantPlane(lPlanes));
          for (let c = start; c < i; c++) edgeToWall.set(`s_1_${j}_${c}`, { wallIdx: wi, col: (i - 1) - c });
        } else i++;
      }
    }

    // Vertical interior step-walls along i = 1..W-1 (East-facing dirCode=2 & West-facing dirCode=3)
    for (let i = 1; i < W; i++) {
      // East-facing step-wall: cL = (i-1, j) > cR = (i, j)
      let j = 0;
      while (j < H) {
        const isEastStep = (c) => {
          const cL = c * W + (i - 1), cR = c * W + i;
          if (!occ[cL] || !occ[cR]) return false;
          const zL0 = cornersZ[cL * 4 + 1], zL1 = cornersZ[cL * 4 + 2];
          const zR0 = cornersZ[cR * 4 + 0], zR1 = cornersZ[cR * 4 + 3];
          return Math.max(Math.abs(zL0 - zR0), Math.abs(zL1 - zR1)) > stepMin && (zL0 > zR0 + 1e-3 || zL1 > zR1 + 1e-3);
        };
        if (isEastStep(j)) {
          const start = j;
          while (j < H && isEastStep(j)) j++;
          const colBotZ = [], colTopZ = [], uPlanes = [], lPlanes = [];
          let minZ = Infinity, maxZ = 0;
          for (let c = start; c < j; c++) {
            const cL = c * W + (i - 1), cR = c * W + i;
            const zL0 = cornersZ[cL * 4 + 1], zL1 = cornersZ[cL * 4 + 2];
            const zR0 = cornersZ[cR * 4 + 0], zR1 = cornersZ[cR * 4 + 3];
            colBotZ.push(Math.max(zR0, zR1)); colTopZ.push(Math.min(zL0, zL1));
            if (Math.min(zR0, zR1) < minZ) minZ = Math.min(zR0, zR1);
            if (Math.max(zL0, zL1) > maxZ) maxZ = Math.max(zL0, zL1);
            uPlanes.push(label[cL]); lPlanes.push(label[cR]);
          }
          const wi = pushStepWall(2, 1, 0, gridU0 + i * cellMm, gridV0 + start * cellMm, 1,
            colBotZ, colTopZ, minZ, maxZ, dominantPlane(uPlanes), dominantPlane(lPlanes));
          for (let c = start; c < j; c++) edgeToWall.set(`s_2_${i}_${c}`, { wallIdx: wi, col: c - start });
        } else j++;
      }
      // West-facing step-wall: cR = (i, j) > cL = (i-1, j)
      j = 0;
      while (j < H) {
        const isWestStep = (c) => {
          const cL = c * W + (i - 1), cR = c * W + i;
          if (!occ[cL] || !occ[cR]) return false;
          const zL0 = cornersZ[cL * 4 + 1], zL1 = cornersZ[cL * 4 + 2];
          const zR0 = cornersZ[cR * 4 + 0], zR1 = cornersZ[cR * 4 + 3];
          return Math.max(Math.abs(zL0 - zR0), Math.abs(zL1 - zR1)) > stepMin && (zR0 > zL0 + 1e-3 || zR1 > zL1 + 1e-3);
        };
        if (isWestStep(j)) {
          const start = j;
          while (j < H && isWestStep(j)) j++;
          const nCols = j - start;
          const colBotZ = new Array(nCols), colTopZ = new Array(nCols);
          const uPlanes = [], lPlanes = [];
          let minZ = Infinity, maxZ = 0;
          for (let c = start; c < j; c++) {
            const cL = c * W + (i - 1), cR = c * W + i;
            const zL0 = cornersZ[cL * 4 + 1], zL1 = cornersZ[cL * 4 + 2];
            const zR0 = cornersZ[cR * 4 + 0], zR1 = cornersZ[cR * 4 + 3];
            const col = (j - 1) - c;
            colBotZ[col] = Math.max(zL0, zL1); colTopZ[col] = Math.min(zR0, zR1);
            if (Math.min(zL0, zL1) < minZ) minZ = Math.min(zL0, zL1);
            if (Math.max(zR0, zR1) > maxZ) maxZ = Math.max(zR0, zR1);
            uPlanes.push(label[cR]); lPlanes.push(label[cL]);
          }
          const wi = pushStepWall(3, -1, 0, gridU0 + i * cellMm, gridV0 + j * cellMm, -1,
            colBotZ, colTopZ, minZ, maxZ, dominantPlane(uPlanes), dominantPlane(lPlanes));
          for (let c = start; c < j; c++) edgeToWall.set(`s_3_${i}_${c}`, { wallIdx: wi, col: (j - 1) - c });
        } else j++;
      }
    }
  },

  _rebuildCadWallsFromOcc(cadState) {
    const { grid, roofData, facadeData } = cadState;
    const { W, H, cellMm, gridU0, gridV0, occ } = grid;
    const { cornersZ } = roofData;
    const oldWalls = facadeData.walls || [];
    const defaultCol = oldWalls.length > 0 ? oldWalls[0].wallColor.slice() : [0.85, 0.85, 0.85];

    const walls = [];
    const edgeToWall = new Map();
    const pushWall = (dirCode, nx, ny, planeCoord, sOrigin, sSign, colTopZ, maxZ, segStart, segEnd, fixedCoord) => {
      const wallIdx = walls.length;
      const nCols = colTopZ.length;
      // Preserve color & migrate any existing openings from overlapping old wall on same orientation
      let wallColor = defaultCol.slice();
      const openings = [];
      for (let oi = 0; oi < oldWalls.length; oi++) {
        const ow = oldWalls[oi];
        if (ow.isStepWall || ow.dirCode !== dirCode) continue;
        if (Math.abs(ow.planeCoord - planeCoord) > cellMm * 6.5) continue;
        // Check horizontal overlap along wall run
        const oMin = Math.min(ow.sOrigin, ow.sOrigin + ow.sSign * ow.nCols * cellMm);
        const oMax = Math.max(ow.sOrigin, ow.sOrigin + ow.sSign * ow.nCols * cellMm);
        const nMin = Math.min(sOrigin, sOrigin + sSign * nCols * cellMm);
        const nMax = Math.max(sOrigin, sOrigin + sSign * nCols * cellMm);
        if (oMax <= nMin + 0.5 || oMin >= nMax - 0.5) continue;
        wallColor = ow.wallColor.slice();
        if (Array.isArray(ow.openings)) {
          for (let k = 0; k < ow.openings.length; k++) {
            const op = ow.openings[k];
            const sA = ow.sOrigin + ow.sSign * (op.c0 + 0.5) * cellMm;
            const sB = ow.sOrigin + ow.sSign * (op.c1 + 0.5) * cellMm;
            const ncA = Math.round(((sA - sOrigin) * sSign) / cellMm - 0.5);
            const ncB = Math.round(((sB - sOrigin) * sSign) / cellMm - 0.5);
            const c0 = Math.max(1, Math.min(ncA, ncB));
            const c1 = Math.min(nCols - 2, Math.max(ncA, ncB));
            if (c1 < c0) continue;
            let minTop = Infinity;
            for (let cc = c0; cc <= c1; cc++) if (colTopZ[cc] < minTop) minTop = colTopZ[cc];
            const z1 = Math.min(op.z1, minTop - 0.8);
            const z0 = Math.max(0.6, op.z0);
            if (z1 - z0 >= 1.5) {
              openings.push({
                c0, c1, z0, z1, role: op.role,
                kind: op.kind || (op.role === 4 ? 'door' : 'window'),
                color: op.color ? op.color.slice() : [0.12, 0.16, 0.22]
              });
            }
          }
        }
      }
      walls.push({ dirCode, nx, ny, planeCoord, sOrigin, sSign, nCols, colTopZ, maxZ, segStart, segEnd, fixedCoord, wallColor, openings });
      return wallIdx;
    };

    // South walls (dirCode=0)
    for (let j = 0; j < H; j++) {
      let i = 0;
      while (i < W) {
        if (occ[j * W + i] && (j === 0 || !occ[(j - 1) * W + i])) {
          const start = i;
          while (i < W && occ[j * W + i] && (j === 0 || !occ[(j - 1) * W + i])) i++;
          const colTopZ = []; let maxZ = 0;
          for (let c = start; c < i; c++) {
            const ci = j * W + c;
            const z0 = cornersZ[ci * 4 + 0], z1 = cornersZ[ci * 4 + 1];
            colTopZ.push(Math.min(z0, z1));
            if (z0 > maxZ) maxZ = z0; if (z1 > maxZ) maxZ = z1;
          }
          const wi = pushWall(0, 0, -1, gridV0 + j * cellMm, gridU0 + start * cellMm, 1, colTopZ, maxZ, start, i - 1, j);
          for (let c = start; c < i; c++) edgeToWall.set(`0_${j}_${c}`, { wallIdx: wi, col: c - start });
        } else i++;
      }
    }
    // North walls (dirCode=1)
    for (let j = 0; j < H; j++) {
      let i = 0;
      while (i < W) {
        if (occ[j * W + i] && (j === H - 1 || !occ[(j + 1) * W + i])) {
          const start = i;
          while (i < W && occ[j * W + i] && (j === H - 1 || !occ[(j + 1) * W + i])) i++;
          const nCols = i - start;
          const colTopZ = new Array(nCols); let maxZ = 0;
          for (let c = start; c < i; c++) {
            const ci = j * W + c;
            const z0 = cornersZ[ci * 4 + 2], z1 = cornersZ[ci * 4 + 3];
            colTopZ[(i - 1) - c] = Math.min(z0, z1);
            if (z0 > maxZ) maxZ = z0; if (z1 > maxZ) maxZ = z1;
          }
          const wi = pushWall(1, 0, 1, gridV0 + (j + 1) * cellMm, gridU0 + i * cellMm, -1, colTopZ, maxZ, start, i - 1, j + 1);
          for (let c = start; c < i; c++) edgeToWall.set(`1_${j + 1}_${c}`, { wallIdx: wi, col: (i - 1) - c });
        } else i++;
      }
    }
    // East walls (dirCode=2)
    for (let i = 0; i < W; i++) {
      let j = 0;
      while (j < H) {
        if (occ[j * W + i] && (i === W - 1 || !occ[j * W + (i + 1)])) {
          const start = j;
          while (j < H && occ[j * W + i] && (i === W - 1 || !occ[j * W + (i + 1)])) j++;
          const colTopZ = []; let maxZ = 0;
          for (let c = start; c < j; c++) {
            const ci = c * W + i;
            const z0 = cornersZ[ci * 4 + 1], z1 = cornersZ[ci * 4 + 2];
            colTopZ.push(Math.min(z0, z1));
            if (z0 > maxZ) maxZ = z0; if (z1 > maxZ) maxZ = z1;
          }
          const wi = pushWall(2, 1, 0, gridU0 + (i + 1) * cellMm, gridV0 + start * cellMm, 1, colTopZ, maxZ, start, j - 1, i + 1);
          for (let c = start; c < j; c++) edgeToWall.set(`2_${i + 1}_${c}`, { wallIdx: wi, col: c - start });
        } else j++;
      }
    }
    // West walls (dirCode=3)
    for (let i = 0; i < W; i++) {
      let j = 0;
      while (j < H) {
        if (occ[j * W + i] && (i === 0 || !occ[j * W + (i - 1)])) {
          const start = j;
          while (j < H && occ[j * W + i] && (i === 0 || !occ[j * W + (i - 1)])) j++;
          const nCols = j - start;
          const colTopZ = new Array(nCols); let maxZ = 0;
          for (let c = start; c < j; c++) {
            const ci = c * W + i;
            const z0 = cornersZ[ci * 4 + 3], z1 = cornersZ[ci * 4 + 0];
            colTopZ[(j - 1) - c] = Math.min(z0, z1);
            if (z0 > maxZ) maxZ = z0; if (z1 > maxZ) maxZ = z1;
          }
          const wi = pushWall(3, -1, 0, gridU0 + i * cellMm, gridV0 + j * cellMm, -1, colTopZ, maxZ, start, j - 1, i);
          for (let c = start; c < j; c++) edgeToWall.set(`3_${i}_${c}`, { wallIdx: wi, col: (j - 1) - c });
        } else j++;
      }
    }

    // Re-extract interior Dormer / Upper-Story Step-Walls & migrate dormer openings (Issue #433)
    this._appendCadStepWalls(grid, roofData, walls, edgeToWall, oldWalls);

    let totalWindows = 0, totalDoors = 0;
    for (let wi = 0; wi < walls.length; wi++) {
      for (let k = 0; k < walls[wi].openings.length; k++) {
        if (walls[wi].openings[k].role === 4) totalDoors++; else totalWindows++;
      }
    }
    cadState.facadeData = { walls, edgeToWall, totalWindows, totalDoors };
  },

  _reevalCadCornersFromPlanes(cadState) {
    const { grid, roofData } = cadState;
    const { W, H, cellMm, gridU0, gridV0, zMin, spanZ, occ, cellWallSupport } = grid;
    const { planes, label, cornersZ, filtZ, baseLiftMm } = roofData;
    const GW = W + 1;
    const minRoofZ = baseLiftMm + Math.max(1.5, spanZ * 0.04);
    const maxRoofZ = baseLiftMm + spanZ * 1.08 + 2.0;
    const vertU = grid.vertU, vertV = grid.vertV;

    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (!occ[ci]) continue;
        const p = planes[label[ci]] || planes[0];
        const g00 = j * GW + i, g10 = g00 + 1, g11 = g00 + GW + 1, g01 = g00 + GW;
        const evalZ = (u, v) => Math.max(minRoofZ, Math.min(maxRoofZ, (p.a * u + p.b * v + p.c - zMin) + baseLiftMm));
        cornersZ[ci * 4] = evalZ(vertU ? vertU[g00] : gridU0 + i * cellMm, vertV ? vertV[g00] : gridV0 + j * cellMm);
        cornersZ[ci * 4 + 1] = evalZ(vertU ? vertU[g10] : gridU0 + (i + 1) * cellMm, vertV ? vertV[g10] : gridV0 + j * cellMm);
        cornersZ[ci * 4 + 2] = evalZ(vertU ? vertU[g11] : gridU0 + (i + 1) * cellMm, vertV ? vertV[g11] : gridV0 + (j + 1) * cellMm);
        cornersZ[ci * 4 + 3] = evalZ(vertU ? vertU[g01] : gridU0 + i * cellMm, vertV ? vertV[g01] : gridV0 + (j + 1) * cellMm);
      }
    }

    const storyCliffThresh = Math.max(8.0, spanZ * 0.09);
    const hardCliffThresh = Math.max(14.0, spanZ * 0.14);
    const isStoryCliff = (c1, c2) => {
      if (label[c1] === label[c2]) return false;
      const sd = filtZ ? Math.abs(filtZ[c1] - filtZ[c2]) : 0;
      if (sd > hardCliffThresh) return true;
      if (sd > storyCliffThresh && cellWallSupport && (cellWallSupport[c1] || cellWallSupport[c2])) return true;
      return false;
    };

    const maxWeldGap = Math.max(2.4, cellMm * 1.75);
    for (let gj = 0; gj <= H; gj++) {
      for (let gi = 0; gi <= W; gi++) {
        const refs = [], cIds = [];
        if (gi < W && gj < H && occ[gj * W + gi]) { refs.push((gj * W + gi) * 4 + 0); cIds.push(gj * W + gi); }
        if (gi > 0 && gj < H && occ[gj * W + (gi - 1)]) { refs.push((gj * W + (gi - 1)) * 4 + 1); cIds.push(gj * W + (gi - 1)); }
        if (gi > 0 && gj > 0 && occ[(gj - 1) * W + (gi - 1)]) { refs.push(((gj - 1) * W + (gi - 1)) * 4 + 2); cIds.push((gj - 1) * W + (gi - 1)); }
        if (gi < W && gj > 0 && occ[(gj - 1) * W + gi]) { refs.push(((gj - 1) * W + gi) * 4 + 3); cIds.push((gj - 1) * W + gi); }
        if (refs.length < 2) continue;
        const used = new Uint8Array(refs.length);
        for (let a = 0; a < refs.length; a++) {
          if (used[a]) continue;
          const grp = [a]; used[a] = 1;
          let sumZ = cornersZ[refs[a]];
          let grpMinZ = cornersZ[refs[a]], grpMaxZ = cornersZ[refs[a]];
          for (let g = 0; g < grp.length; g++) {
            const cur = grp[g];
            for (let b = 0; b < refs.length; b++) {
              if (used[b]) continue;
              const zb = cornersZ[refs[b]];
              if (Math.abs(cornersZ[refs[cur]] - zb) > maxWeldGap) continue;
              const nMin = Math.min(grpMinZ, zb), nMax = Math.max(grpMaxZ, zb);
              if (nMax - nMin > maxWeldGap * 1.15) continue;
              if (!isStoryCliff(cIds[cur], cIds[b])) {
                used[b] = 1; grp.push(b); sumZ += zb;
                grpMinZ = nMin; grpMaxZ = nMax;
              }
            }
          }
          if (grp.length > 1) {
            const avg = sumZ / grp.length;
            for (let g = 0; g < grp.length; g++) cornersZ[refs[grp[g]]] = avg;
          }
        }
      }
    }

    for (let pass = 0; pass < 3; pass++) {
      let fixed = 0;
      for (let j = 0; j < H; j++) {
        for (let i = 1; i < W; i++) {
          const cL = j * W + (i - 1), cR = j * W + i;
          if (!occ[cL] || !occ[cR]) continue;
          const d0 = cornersZ[cL * 4 + 1] - cornersZ[cR * 4 + 0];
          const d1 = cornersZ[cL * 4 + 2] - cornersZ[cR * 4 + 3];
          if (d0 * d1 < -1e-6) {
            if (Math.abs(d0) <= Math.abs(d1)) { const avg = 0.5 * (cornersZ[cL * 4 + 1] + cornersZ[cR * 4 + 0]); cornersZ[cL * 4 + 1] = avg; cornersZ[cR * 4 + 0] = avg; }
            else { const avg = 0.5 * (cornersZ[cL * 4 + 2] + cornersZ[cR * 4 + 3]); cornersZ[cL * 4 + 2] = avg; cornersZ[cR * 4 + 3] = avg; }
            fixed++;
          }
        }
      }
      for (let j = 1; j < H; j++) {
        for (let i = 0; i < W; i++) {
          const cB = (j - 1) * W + i, cT = j * W + i;
          if (!occ[cB] || !occ[cT]) continue;
          const d0 = cornersZ[cB * 4 + 3] - cornersZ[cT * 4 + 0];
          const d1 = cornersZ[cB * 4 + 2] - cornersZ[cT * 4 + 1];
          if (d0 * d1 < -1e-6) {
            if (Math.abs(d0) <= Math.abs(d1)) { const avg = 0.5 * (cornersZ[cB * 4 + 3] + cornersZ[cT * 4 + 0]); cornersZ[cB * 4 + 3] = avg; cornersZ[cT * 4 + 0] = avg; }
            else { const avg = 0.5 * (cornersZ[cB * 4 + 2] + cornersZ[cT * 4 + 1]); cornersZ[cB * 4 + 2] = avg; cornersZ[cT * 4 + 1] = avg; }
            fixed++;
          }
        }
      }
      if (fixed === 0) break;
    }
  },

  _pushCadUndoSnapshot() {
    if (!this._cadState) return;
    const cs = this._cadState;
    const snap = {
      type: 'cad',
      cadLogSeq: (this._cadEditLog && Number.isFinite(this._cadEditLog.nextSeq)) ? (this._cadEditLog.nextSeq - 1) : 0,
      occ: new Uint8Array(cs.grid.occ),
      vertU: cs.grid.vertU ? new Float32Array(cs.grid.vertU) : null,
      vertV: cs.grid.vertV ? new Float32Array(cs.grid.vertV) : null,
      label: new Int16Array(cs.roofData.label),
      cornersZ: new Float32Array(cs.roofData.cornersZ),
      walls: (cs.facadeData.walls || []).map(w => ({
        ...w,
        colTopZ: w.colTopZ.slice(),
        wallColor: w.wallColor.slice(),
        openings: (w.openings || []).map(op => ({ ...op, color: op.color ? op.color.slice() : [0.12, 0.16, 0.22] }))
      })),
      edgeToWallEntries: Array.from(cs.facadeData.edgeToWall.entries()),
      totalWindows: cs.facadeData.totalWindows,
      totalDoors: cs.facadeData.totalDoors,
      lodOverride: cs.opts.archMode
    };
    this._undoStack.push(snap);
    const maxSnaps = this.MAX_UNDO_SNAPSHOTS || 8;
    while (this._undoStack.length > maxSnaps) this._undoStack.shift();
    this._updateUndoButton();
  },

  _rebuildFromCadState() {
    if (!this._cadState) return null;
    const cs = this._cadState;
    const uiOpts = this._readUiOptions();
    const synthOpts = {
      ...cs.opts,
      archRecessMm: Number.isFinite(uiOpts.archRecessMm) ? uiOpts.archRecessMm : cs.opts.archRecessMm,
      archMode: (cs.facadeData.totalWindows > 0 || cs.facadeData.totalDoors > 0) ? 'cad_lod3' : cs.opts.archMode
    };
    const cad = this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, synthOpts);
    if (!cad) return null;
    const solid = this.solidifyHeightfieldMesh(cad, { ...uiOpts, solidify: true });
    if (solid && this._solidMesh && this._solidMesh.originalTriCount) {
      solid.originalTriCount = this._solidMesh.originalTriCount;
    }
    this._solidMesh = solid;
    this._manualSlotOverrides = null;
    this._recolorOnly(false);
    this._renderCadOverlay();
    return solid;
  },

  /**
   * Interactive CAD Align Wall (Issue #431):
   * Makes targetWallIdx 100% flush & coplanar with refWallIdx (trimming bump-outs or filling recesses)
   * while preserving 100% Watertight Manifold (0 open edges).
   */
  applyCadWallAlignment(refWallIdx, targetWallIdx, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const walls = cs.facadeData.walls;
    const refW = walls[refWallIdx];
    const tgtW = walls[targetWallIdx];
    if (!refW || !tgtW || refWallIdx === targetWallIdx || refW.dirCode !== tgtW.dirCode) return null;

    if (!cadStateOverride) this._pushCadUndoSnapshot();

    const { W, H, cellMm, gridU0, gridV0, occ } = cs.grid;
    const { label, filtZ } = cs.roofData;
    const dir = refW.dirCode;
    const refIdx = (dir === 0 || dir === 1)
      ? Math.round((refW.planeCoord - gridV0) / cellMm)
      : Math.round((refW.planeCoord - gridU0) / cellMm);
    const tgtIdx = (dir === 0 || dir === 1)
      ? Math.round((tgtW.planeCoord - gridV0) / cellMm)
      : Math.round((tgtW.planeCoord - gridU0) / cellMm);
    if (refIdx === tgtIdx) return this._solidMesh;

    const alignTrigger = this._cadLogTriggerHint || 'manual';
    this._cadLogTriggerHint = null;
    const deltaCells = Math.abs(refIdx - tgtIdx);
    const deltaMm = this._roundCadNum(deltaCells * cellMm, 2);
    const isTrimOut = (dir === 0 || dir === 3) ? (tgtIdx < refIdx) : (tgtIdx > refIdx);
    const alignLogMeta = {
      trigger: alignTrigger,
      dir: this._dirCodeToLabel(dir),
      isStepWall: Boolean(tgtW.isStepWall),
      refIsStepWall: Boolean(refW.isStepWall),
      deltaMm,
      deltaCells,
      direction: isTrimOut ? 'trim_bump_out' : 'fill_recess',
      wallSpanMm: this._roundCadNum((tgtW.nCols || 0) * cellMm, 1),
      refSpanMm: this._roundCadNum((refW.nCols || 0) * cellMm, 1),
      wallHeightMm: this._roundCadNum(Math.max(0, (tgtW.maxZ || 0) - (tgtW.minZ || 0)), 1)
    };

    const sA = Math.round(((tgtW.sOrigin - ((dir === 0 || dir === 1) ? gridU0 : gridV0)) / cellMm));
    const sB = sA + tgtW.sSign * tgtW.nCols;
    const span0 = Math.max(0, Math.min(sA, sB));
    const span1 = Math.min(((dir === 0 || dir === 1) ? W : H) - 1, Math.max(sA, sB) - 1);

    // Dormer / Upper-Story Step-Wall alignment (Issue #433):
    // Shifts roofData.label between upperPlaneId and lowerPlaneId WITHOUT clearing occ (keeps lower 1st-story roof 100% intact!)
    if (tgtW.isStepWall) {
      const upP = tgtW.upperPlaneId;
      const loP = tgtW.lowerPlaneId;
      if (upP === undefined || upP < 0 || loP === undefined || loP < 0 || upP === loP) return null;
      const setLabel = (i, j, pId) => {
        if (i < 0 || i >= W || j < 0 || j >= H) return;
        const ci = j * W + i;
        if (!occ[ci]) return;
        label[ci] = pId;
      };
      for (let s = span0; s <= span1; s++) {
        if (dir === 0) { // South-facing step-wall (-V): outward is smaller j
          if (tgtIdx < refIdx) {
            for (let j = tgtIdx; j < refIdx; j++) setLabel(s, j, loP);
          } else {
            for (let j = refIdx; j < tgtIdx; j++) setLabel(s, j, upP);
          }
        } else if (dir === 1) { // North-facing step-wall (+V): outward is larger j
          if (tgtIdx > refIdx) {
            for (let j = refIdx; j < tgtIdx; j++) setLabel(s, j, loP);
          } else {
            for (let j = tgtIdx; j < refIdx; j++) setLabel(s, j, upP);
          }
        } else if (dir === 2) { // East-facing step-wall (+U): outward is larger i
          if (tgtIdx > refIdx) {
            for (let i = refIdx; i < tgtIdx; i++) setLabel(i, s, loP);
          } else {
            for (let i = tgtIdx; i < refIdx; i++) setLabel(i, s, upP);
          }
        } else { // West-facing step-wall (-U): outward is smaller i
          if (tgtIdx < refIdx) {
            for (let i = tgtIdx; i < refIdx; i++) setLabel(i, s, loP);
          } else {
            for (let i = refIdx; i < tgtIdx; i++) setLabel(i, s, upP);
          }
        }
      }
      this._reevalCadCornersFromPlanes(cs);
      this._rebuildCadWallsFromOcc(cs);
      this._cadRefWallIdx = -1;
      this._recordCadEdit('wall_align', alignLogMeta, cadStateOverride);
      if (cadStateOverride) {
        return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
      }
      return this._rebuildFromCadState();
    }

    const fillCell = (i, j, srcI, srcJ) => {
      if (i < 0 || i >= W || j < 0 || j >= H) return;
      const ci = j * W + i;
      const src = Math.max(0, Math.min(H - 1, srcJ)) * W + Math.max(0, Math.min(W - 1, srcI));
      occ[ci] = 1;
      if (label[src] >= 0) label[ci] = label[src];
      if (filtZ && filtZ[src] > -1e8) filtZ[ci] = filtZ[src];
      if (cs.grid.cellRoofZ && cs.grid.cellRoofZ[src] > -1e8) cs.grid.cellRoofZ[ci] = cs.grid.cellRoofZ[src];
    };

    for (let s = span0; s <= span1; s++) {
      if (dir === 0) { // South (-V): outward is smaller j
        if (tgtIdx < refIdx) {
          for (let j = tgtIdx; j < refIdx; j++) if (j >= 0 && j < H) occ[j * W + s] = 0;
        } else {
          for (let j = tgtIdx - 1; j >= refIdx; j--) fillCell(s, j, s, tgtIdx);
        }
      } else if (dir === 1) { // North (+V): outward is larger j (planeCoord is j+1)
        if (tgtIdx > refIdx) {
          for (let j = refIdx; j < tgtIdx; j++) if (j >= 0 && j < H) occ[j * W + s] = 0;
        } else {
          for (let j = tgtIdx; j < refIdx; j++) fillCell(s, j, s, tgtIdx - 1);
        }
      } else if (dir === 2) { // East (+U): outward is larger i (planeCoord is i+1)
        if (tgtIdx > refIdx) {
          for (let i = refIdx; i < tgtIdx; i++) if (i >= 0 && i < W) occ[s * W + i] = 0;
        } else {
          for (let i = tgtIdx; i < refIdx; i++) fillCell(i, s, tgtIdx - 1, s);
        }
      } else { // West (-U): outward is smaller i
        if (tgtIdx < refIdx) {
          for (let i = tgtIdx; i < refIdx; i++) if (i >= 0 && i < W) occ[s * W + i] = 0;
        } else {
          for (let i = tgtIdx - 1; i >= refIdx; i--) fillCell(i, s, tgtIdx, s);
        }
      }
    }

    // Re-reset grid vertices cleanly for aligned footprint (no checkerboard pinches)
    for (let j = 0; j < H - 1; j++) {
      for (let i = 0; i < W - 1; i++) {
        const a = occ[j * W + i], b = occ[j * W + i + 1], c = occ[(j + 1) * W + i], d = occ[(j + 1) * W + i + 1];
        if (a && d && !b && !c) fillCell(i + 1, j, i, j);
        else if (!a && !d && b && c) fillCell(i, j, i + 1, j);
      }
    }
    const GW = W + 1, GH = H + 1;
    for (let gj = 0; gj < GH; gj++) {
      for (let gi = 0; gi < GW; gi++) {
        cs.grid.vertU[gj * GW + gi] = gridU0 + gi * cellMm;
        cs.grid.vertV[gj * GW + gi] = gridV0 + gj * cellMm;
      }
    }

    this._reevalCadCornersFromPlanes(cs);
    this._rebuildCadWallsFromOcc(cs);
    this._cadRefWallIdx = -1;
    this._recordCadEdit('wall_align', alignLogMeta, cadStateOverride);
    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  autoFlushCadBumpOut(targetWallIdx, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const walls = cs.facadeData.walls;
    const tgt = walls[targetWallIdx];
    if (!tgt) return null;
    let bestRef = -1, bestScore = -1;
    for (let wi = 0; wi < walls.length; wi++) {
      if (wi === targetWallIdx) continue;
      const w = walls[wi];
      if (w.dirCode !== tgt.dirCode) continue;
      const dist = Math.abs(w.planeCoord - tgt.planeCoord);
      if (dist < 0.5 || dist > 25.0) continue;
      const sameTypeBonus = (Boolean(w.isStepWall) === Boolean(tgt.isStepWall)) ? 1.5 : 1.0;
      const score = (w.nCols * sameTypeBonus) / (1 + dist * 0.25);
      if (score > bestScore) { bestScore = score; bestRef = wi; }
    }
    if (bestRef < 0) return null;
    this._cadLogTriggerHint = 'auto_flush';
    return this.applyCadWallAlignment(bestRef, targetWallIdx, cadStateOverride);
  },

  /**
   * Interactive CAD +Window / +Door Tool (Issue #431):
   * Places a 3D-recessed rectangular Window (role=3) or Door (role=4) on wallIdx with optional story-Z snapping.
   */
  addCadWallOpening(wallIdx, spec = {}, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const w = cs.facadeData.walls[wallIdx];
    if (!w || w.nCols < 3) return null;

    if (!cadStateOverride) this._pushCadUndoSnapshot();

    const cellMm = cs.grid.cellMm;
    const baseLiftMm = cs.roofData.baseLiftMm || 4.0;
    const rawKind = String(spec.kind || '').toLowerCase();
    const isGarage = rawKind === 'garage' || rawKind === 'garage1' || rawKind === 'garage2';
    const role = (spec.role === 4 || rawKind === 'door' || isGarage) ? 4 : 3;
    const kind = isGarage ? 'garage' : (role === 4 ? 'door' : 'window');
    const defW = rawKind === 'garage2' ? 40 : (isGarage ? 22 : (role === 4 ? 9 : 10));
    const defH = (role === 4) ? 18 : 12;
    let c0, c1, z0, z1;

    if (Number.isFinite(spec.c0) && Number.isFinite(spec.c1) && Number.isFinite(spec.z0) && Number.isFinite(spec.z1)) {
      c0 = Math.round(Math.min(spec.c0, spec.c1));
      c1 = Math.round(Math.max(spec.c0, spec.c1));
      z0 = Math.min(spec.z0, spec.z1);
      z1 = Math.max(spec.z0, spec.z1);
    } else {
      const targetCols = Math.max(2, Math.round((Number(spec.widthMm) || defW) / cellMm));
      const cMid = Number.isFinite(spec.cCenter) ? Math.round(spec.cCenter) : Math.floor(w.nCols * 0.5);
      c0 = cMid - Math.floor(targetCols * 0.5);
      c1 = c0 + targetCols - 1;
      const hMm = Math.max(2.5, Number(spec.heightMm) || defH);
      if (role === 4) {
        z0 = Math.max(0.6, baseLiftMm);
        z1 = z0 + hMm;
      } else {
        const zMid = Number.isFinite(spec.zCenter) ? spec.zCenter : (baseLiftMm + (w.maxZ - baseLiftMm) * 0.5);
        z0 = zMid - hMm * 0.5;
        z1 = zMid + hMm * 0.5;
      }
    }

    c0 = Math.max(1, Math.min(w.nCols - 2, c0));
    c1 = Math.max(c0, Math.min(w.nCols - 2, c1));
    if (role === 4) z0 = Math.max(0.6, baseLiftMm);

    // Optional Story Sill/Header Z snapping to nearby existing windows on the same wall
    let snappedToStory = false;
    if (role === 3 && spec.snapStory !== false && Array.isArray(w.openings)) {
      let bestMatch = null, bestDz = 5.5;
      for (let k = 0; k < w.openings.length; k++) {
        const op = w.openings[k];
        if (op.role !== 3) continue;
        const d = Math.min(Math.abs(op.z0 - z0), Math.abs(op.z1 - z1), Math.abs(0.5 * (op.z0 + op.z1) - 0.5 * (z0 + z1)));
        if (d < bestDz) { bestDz = d; bestMatch = op; }
      }
      if (bestMatch) { z0 = bestMatch.z0; z1 = bestMatch.z1; snappedToStory = true; }
    }

    let minTop = Infinity;
    let maxBot = 0.6;
    for (let cc = c0; cc <= c1; cc++) {
      if (w.colTopZ[cc] < minTop) minTop = w.colTopZ[cc];
      if (w.isStepWall && w.colBotZ && w.colBotZ[cc] + 0.8 > maxBot) maxBot = w.colBotZ[cc] + 0.8;
    }
    z1 = Math.min(z1, minTop - 0.8);
    z0 = Math.max(maxBot, Math.min(z0, z1 - 2.0));
    if (z1 - z0 < 1.8) return null;

    // Remove any existing opening that overlaps or violates the 1-cell pier rule
    const prevOpenCount = (w.openings || []).length;
    w.openings = (w.openings || []).filter(op => {
      const cOverlap = (c0 <= op.c1 + 1) && (c1 >= op.c0 - 1);
      const zOverlap = (z0 <= op.z1 + 0.5) && (z1 >= op.z0 - 0.5);
      return !(cOverlap && zOverlap);
    });
    const replacedCount = Math.max(0, prevOpenCount - w.openings.length);
    w.openings.push({
      c0, c1, z0, z1, role, kind,
      color: kind === 'garage' ? [0.38, 0.36, 0.33] : (role === 4 ? [0.30, 0.17, 0.10] : [0.10, 0.14, 0.20])
    });

    let tw = 0, td = 0;
    for (let wi = 0; wi < cs.facadeData.walls.length; wi++) {
      for (let k = 0; k < cs.facadeData.walls[wi].openings.length; k++) {
        if (cs.facadeData.walls[wi].openings[k].role === 4) td++; else tw++;
      }
    }
    cs.facadeData.totalWindows = tw;
    cs.facadeData.totalDoors = td;
    cs.opts.archMode = 'cad_lod3';

    this._recordCadEdit('opening_add', {
      kind,
      wallDir: this._dirCodeToLabel(w.dirCode),
      isStepWall: Boolean(w.isStepWall),
      widthMm: this._roundCadNum((c1 - c0 + 1) * cellMm, 1),
      heightMm: this._roundCadNum(z1 - z0, 1),
      sillZMm: this._roundCadNum(z0, 1),
      headerZMm: this._roundCadNum(z1, 1),
      snappedToStory,
      replacedCount
    }, cadStateOverride);

    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  _recountCadOpenings(cs) {
    let tw = 0, td = 0;
    const walls = (cs && cs.facadeData && cs.facadeData.walls) ? cs.facadeData.walls : [];
    for (let wi = 0; wi < walls.length; wi++) {
      const ops = walls[wi].openings || [];
      for (let k = 0; k < ops.length; k++) {
        if (ops[k].role === 4) td++; else tw++;
      }
    }
    if (cs && cs.facadeData) {
      cs.facadeData.totalWindows = tw;
      cs.facadeData.totalDoors = td;
    }
  },

  /**
   * Resize, move, or convert an existing CAD Window / Door / Garage Door (Issue #432).
   */
  updateCadWallOpening(wallIdx, openingIdx, patch = {}, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const w = cs.facadeData.walls[wallIdx];
    if (!w || !Array.isArray(w.openings) || openingIdx < 0 || openingIdx >= w.openings.length) return null;

    if (!cadStateOverride && !patch.skipUndo) this._pushCadUndoSnapshot();

    const op = w.openings[openingIdx];
    const cellMm = cs.grid.cellMm;
    const baseLiftMm = cs.roofData.baseLiftMm || 4.0;
    const beforeKind = op.kind || (op.role === 4 ? 'door' : 'window');
    const beforeWidthMm = (op.c1 - op.c0 + 1) * cellMm;
    const beforeHeightMm = op.z1 - op.z0;
    const beforeCenterMm = 0.5 * (op.c0 + op.c1) * cellMm;
    const beforeZ0 = op.z0;
    const beforeZ1 = op.z1;

    let kind = op.kind || (op.role === 4 ? 'door' : 'window');
    let role = op.role;
    if (patch.kind) {
      const pk = String(patch.kind).toLowerCase();
      if (pk === 'garage' || pk === 'garage1' || pk === 'garage2') { kind = 'garage'; role = 4; }
      else if (pk === 'door') { kind = 'door'; role = 4; }
      else { kind = 'window'; role = 3; }
    } else if (patch.role === 3 || patch.role === 4) {
      role = patch.role;
      if (role === 3) kind = 'window';
      else if (kind === 'window') kind = 'door';
    }

    let c0 = Number.isFinite(patch.c0) ? Math.round(patch.c0) : op.c0;
    let c1 = Number.isFinite(patch.c1) ? Math.round(patch.c1) : op.c1;
    let z0 = Number.isFinite(patch.z0) ? patch.z0 : op.z0;
    let z1 = Number.isFinite(patch.z1) ? patch.z1 : op.z1;

    if (Number.isFinite(patch.widthMm) && patch.widthMm >= 2.0) {
      const spanCols = Math.max(1, Math.round(patch.widthMm / cellMm));
      const cMid = Number.isFinite(patch.cCenter) ? patch.cCenter : (0.5 * (c0 + c1));
      c0 = Math.round(cMid - (spanCols - 1) * 0.5);
      c1 = c0 + spanCols - 1;
    } else if (Number.isFinite(patch.cCenter)) {
      const spanCols = Math.max(1, c1 - c0 + 1);
      c0 = Math.round(patch.cCenter - (spanCols - 1) * 0.5);
      c1 = c0 + spanCols - 1;
    }

    if (Number.isFinite(patch.heightMm) && patch.heightMm >= 2.0) {
      if (role === 4) {
        z0 = Math.max(0.6, baseLiftMm);
        z1 = z0 + patch.heightMm;
      } else {
        const zMid = Number.isFinite(patch.zCenter) ? patch.zCenter : (0.5 * (z0 + z1));
        z0 = zMid - patch.heightMm * 0.5;
        z1 = zMid + patch.heightMm * 0.5;
      }
    } else if (Number.isFinite(patch.zCenter) && role !== 4) {
      const hCur = Math.max(2.0, z1 - z0);
      z0 = patch.zCenter - hCur * 0.5;
      z1 = patch.zCenter + hCur * 0.5;
    }

    if (c1 < c0) { const t = c0; c0 = c1; c1 = t; }
    c0 = Math.max(1, Math.min(w.nCols - 2, c0));
    c1 = Math.max(c0, Math.min(w.nCols - 2, c1));
    if (role === 4) z0 = Math.max(0.6, baseLiftMm);

    let minTop = Infinity;
    let maxBot = 0.6;
    for (let cc = c0; cc <= c1; cc++) {
      if (w.colTopZ[cc] < minTop) minTop = w.colTopZ[cc];
      if (w.isStepWall && w.colBotZ && w.colBotZ[cc] + 0.8 > maxBot) maxBot = w.colBotZ[cc] + 0.8;
    }
    z1 = Math.min(z1, minTop - 0.8);
    z0 = Math.max(maxBot, Math.min(z0, z1 - 1.8));
    if (z1 - z0 < 1.6) return null;

    op.c0 = c0; op.c1 = c1; op.z0 = z0; op.z1 = z1;
    op.role = role;
    op.kind = kind;
    op.color = kind === 'garage' ? [0.38, 0.36, 0.33] : (role === 4 ? [0.30, 0.17, 0.10] : [0.10, 0.14, 0.20]);

    this._recountCadOpenings(cs);
    if (!patch.skipLog && !patch.skipUndo) {
      const afterWidthMm = (c1 - c0 + 1) * cellMm;
      const afterHeightMm = z1 - z0;
      const afterCenterMm = 0.5 * (c0 + c1) * cellMm;
      this._recordCadEdit('opening_edit', {
        wallDir: this._dirCodeToLabel(w.dirCode),
        isStepWall: Boolean(w.isStepWall),
        kindBefore: beforeKind,
        kindAfter: kind,
        before: {
          widthMm: this._roundCadNum(beforeWidthMm, 1),
          heightMm: this._roundCadNum(beforeHeightMm, 1),
          sillZMm: this._roundCadNum(beforeZ0, 1),
          headerZMm: this._roundCadNum(beforeZ1, 1)
        },
        after: {
          widthMm: this._roundCadNum(afterWidthMm, 1),
          heightMm: this._roundCadNum(afterHeightMm, 1),
          sillZMm: this._roundCadNum(z0, 1),
          headerZMm: this._roundCadNum(z1, 1)
        },
        delta: {
          dWidthMm: this._roundCadNum(afterWidthMm - beforeWidthMm, 2),
          dHeightMm: this._roundCadNum(afterHeightMm - beforeHeightMm, 2),
          dCenterMm: this._roundCadNum(afterCenterMm - beforeCenterMm, 2),
          dSillZMm: this._roundCadNum(z0 - beforeZ0, 2),
          dHeaderZMm: this._roundCadNum(z1 - beforeZ1, 2)
        }
      }, cadStateOverride);
    }
    if (patch.skipRebuild) return true;
    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  /**
   * Align selected CAD openings by Column ('col'), Story Z ('story'), or Size ('size') (Issue #432).
   * When >=2 openings are selected, sel[0] is the Reference; when 1 is selected, snaps to nearest neighbor.
   */
  alignSelectedCadOpenings(mode = 'col', selectionsOverride = null, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const walls = cs.facadeData.walls;
    const sel = (Array.isArray(selectionsOverride) ? selectionsOverride : (this._cadSelectedOpenings || []))
      .filter(s => s && walls[s.wallIdx] && walls[s.wallIdx].openings && walls[s.wallIdx].openings[s.openingIdx]);
    if (sel.length === 0) return null;

    const cellMm = cs.grid.cellMm;
    const refSel = sel[0];
    const refWall = walls[refSel.wallIdx];
    const refOp = refWall.openings[refSel.openingIdx];

    let refObj = refOp;
    let targets = sel.slice(1);

    // Single-selection smart partner lookup on the same wall
    if (targets.length === 0) {
      const ops = refWall.openings;
      let bestK = -1, bestScore = Infinity;
      const refCMid = 0.5 * (refOp.c0 + refOp.c1);
      const refZMid = 0.5 * (refOp.z0 + refOp.z1);
      for (let k = 0; k < ops.length; k++) {
        if (k === refSel.openingIdx) continue;
        const cand = ops[k];
        const cMid = 0.5 * (cand.c0 + cand.c1);
        const zMid = 0.5 * (cand.z0 + cand.z1);
        if (mode === 'col') {
          const dc = Math.abs(cMid - refCMid);
          if (dc <= Math.max(5, Math.round(10 / cellMm)) && Math.abs(zMid - refZMid) > 2.0 && dc < bestScore) {
            bestScore = dc; bestK = k;
          }
        } else if (mode === 'story') {
          const dz = Math.abs(zMid - refZMid);
          if (dz <= 10.0 && Math.abs(cMid - refCMid) > 1.0 && dz < bestScore) {
            bestScore = dz; bestK = k;
          }
        } else {
          const dist = Math.hypot((cMid - refCMid) * cellMm, zMid - refZMid);
          if (dist < bestScore) { bestScore = dist; bestK = k; }
        }
      }
      if (bestK < 0) return null;
      refObj = ops[bestK];
      targets = [refSel];
    }

    if (!cadStateOverride) this._pushCadUndoSnapshot();

    const refCMid = 0.5 * (refObj.c0 + refObj.c1);
    const refWidthMm = (refObj.c1 - refObj.c0 + 1) * cellMm;
    const refHeightMm = refObj.z1 - refObj.z0;
    let changed = 0;
    const alignDeltas = [];
    let crossWall = false;

    for (let t = 0; t < targets.length; t++) {
      const tgt = targets[t];
      const tgtWall = walls[tgt.wallIdx];
      const tgtOp = tgtWall && tgtWall.openings ? tgtWall.openings[tgt.openingIdx] : null;
      if (!tgtOp) continue;
      const bCMid = 0.5 * (tgtOp.c0 + tgtOp.c1) * cellMm;
      const bW = (tgtOp.c1 - tgtOp.c0 + 1) * cellMm;
      const bH = tgtOp.z1 - tgtOp.z0;
      const bZ0 = tgtOp.z0;
      const bZ1 = tgtOp.z1;
      const patch = { skipUndo: true, skipRebuild: true, skipLog: true };
      if (mode === 'col') {
        if (tgt.wallIdx !== refSel.wallIdx && sel.length >= 2) continue;
        patch.cCenter = refCMid;
      } else if (mode === 'story') {
        if (tgt.wallIdx !== refSel.wallIdx) crossWall = true;
        patch.z0 = refObj.z0;
        patch.z1 = refObj.z1;
      } else if (mode === 'size') {
        if (tgt.wallIdx !== refSel.wallIdx) crossWall = true;
        patch.widthMm = refWidthMm;
        patch.heightMm = refHeightMm;
      }
      if (this.updateCadWallOpening(tgt.wallIdx, tgt.openingIdx, patch, cs)) {
        changed++;
        const aCMid = 0.5 * (tgtOp.c0 + tgtOp.c1) * cellMm;
        const aW = (tgtOp.c1 - tgtOp.c0 + 1) * cellMm;
        const aH = tgtOp.z1 - tgtOp.z0;
        alignDeltas.push({
          wallDir: this._dirCodeToLabel(tgtWall.dirCode),
          dCenterMm: this._roundCadNum(aCMid - bCMid, 2),
          dSillZMm: this._roundCadNum(tgtOp.z0 - bZ0, 2),
          dHeaderZMm: this._roundCadNum(tgtOp.z1 - bZ1, 2),
          dWidthMm: this._roundCadNum(aW - bW, 2),
          dHeightMm: this._roundCadNum(aH - bH, 2)
        });
      }
    }
    if (changed === 0) return null;
    const maxDeltaMm = alignDeltas.reduce((mx, d) => {
      const m = mode === 'col' ? Math.abs(d.dCenterMm)
        : (mode === 'story' ? Math.max(Math.abs(d.dSillZMm), Math.abs(d.dHeaderZMm))
          : Math.max(Math.abs(d.dWidthMm), Math.abs(d.dHeightMm)));
      return Math.max(mx, m);
    }, 0);
    this._recordCadEdit('opening_align', {
      mode,
      count: changed,
      crossWall,
      maxDeltaMm: this._roundCadNum(maxDeltaMm, 2),
      deltas: alignDeltas
    }, cadStateOverride);
    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  /**
   * 1-Click Auto-Align Wall Grid (Issue #432):
   * Automatically aligns all vertically-stacked window columns (center + width) and horizontal story rows (sill + header Z).
   */
  autoAlignCadWallOpenings(wallIdx, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const w = cs.facadeData.walls[wallIdx];
    if (!w || !Array.isArray(w.openings) || w.openings.length < 2) return null;
    const winIdxs = [];
    for (let k = 0; k < w.openings.length; k++) {
      if (w.openings[k].role === 3) winIdxs.push(k);
    }
    if (winIdxs.length < 2) return null;

    if (!cadStateOverride) this._pushCadUndoSnapshot();

    const cellMm = cs.grid.cellMm;
    const baseLiftMm = cs.roofData.baseLiftMm || 4.0;
    const wallHeight = Math.max(1, w.maxZ - baseLiftMm);
    const colTol = Math.max(2.5, 4.5 / cellMm);
    const storyTol = Math.max(3.5, wallHeight * 0.09);
    const beforeSnap = winIdxs.map(k => ({
      k,
      cMid: 0.5 * (w.openings[k].c0 + w.openings[k].c1),
      z0: w.openings[k].z0,
      z1: w.openings[k].z1
    }));
    let columnsUnified = 0;
    let rowsUnified = 0;

    // 1. Cluster vertical columns & unify horizontal center + width
    const usedCol = new Uint8Array(winIdxs.length);
    for (let a = 0; a < winIdxs.length; a++) {
      if (usedCol[a]) continue;
      const opA = w.openings[winIdxs[a]];
      const cMidA = 0.5 * (opA.c0 + opA.c1);
      const grp = [winIdxs[a]]; usedCol[a] = 1;
      for (let b = a + 1; b < winIdxs.length; b++) {
        if (usedCol[b]) continue;
        const opB = w.openings[winIdxs[b]];
        if (Math.abs(0.5 * (opB.c0 + opB.c1) - cMidA) <= colTol) {
          usedCol[b] = 1; grp.push(winIdxs[b]);
        }
      }
      if (grp.length >= 2) {
        columnsUnified++;
        const mids = grp.map(k => 0.5 * (w.openings[k].c0 + w.openings[k].c1)).sort((x, y) => x - y);
        const spans = grp.map(k => w.openings[k].c1 - w.openings[k].c0 + 1).sort((x, y) => x - y);
        const medMid = mids[Math.floor(mids.length * 0.5)];
        const medSpan = spans[Math.floor(spans.length * 0.5)];
        const nc0 = Math.max(1, Math.min(w.nCols - 2, Math.round(medMid - (medSpan - 1) * 0.5)));
        const nc1 = Math.max(nc0, Math.min(w.nCols - 2, nc0 + medSpan - 1));
        for (let g = 0; g < grp.length; g++) {
          w.openings[grp[g]].c0 = nc0;
          w.openings[grp[g]].c1 = nc1;
        }
      }
    }

    // 2. Cluster horizontal story rows & unify sill z0 + header z1
    const usedRow = new Uint8Array(winIdxs.length);
    for (let a = 0; a < winIdxs.length; a++) {
      if (usedRow[a]) continue;
      const opA = w.openings[winIdxs[a]];
      const zMidA = 0.5 * (opA.z0 + opA.z1);
      const grp = [winIdxs[a]]; usedRow[a] = 1;
      for (let b = a + 1; b < winIdxs.length; b++) {
        if (usedRow[b]) continue;
        const opB = w.openings[winIdxs[b]];
        if (Math.abs(0.5 * (opB.z0 + opB.z1) - zMidA) <= storyTol) {
          usedRow[b] = 1; grp.push(winIdxs[b]);
        }
      }
      if (grp.length >= 2) {
        rowsUnified++;
        const z0s = grp.map(k => w.openings[k].z0).sort((x, y) => x - y);
        const z1s = grp.map(k => w.openings[k].z1).sort((x, y) => x - y);
        const medZ0 = z0s[Math.floor(z0s.length * 0.5)];
        const medZ1 = z1s[Math.floor(z1s.length * 0.5)];
        for (let g = 0; g < grp.length; g++) {
          const op = w.openings[grp[g]];
          let minTop = Infinity;
          for (let cc = op.c0; cc <= op.c1; cc++) if (w.colTopZ[cc] < minTop) minTop = w.colTopZ[cc];
          op.z1 = Math.min(medZ1, minTop - 0.8);
          op.z0 = Math.max(0.6, Math.min(medZ0, op.z1 - 1.8));
        }
      }
    }

    let maxColShiftMm = 0, maxStoryShiftMm = 0, windowsTouched = 0;
    for (let i = 0; i < beforeSnap.length; i++) {
      const b = beforeSnap[i];
      const op = w.openings[b.k];
      const dCol = Math.abs(0.5 * (op.c0 + op.c1) - b.cMid) * cellMm;
      const dStory = Math.max(Math.abs(op.z0 - b.z0), Math.abs(op.z1 - b.z1));
      if (dCol > 0.05 || dStory > 0.05) windowsTouched++;
      if (dCol > maxColShiftMm) maxColShiftMm = dCol;
      if (dStory > maxStoryShiftMm) maxStoryShiftMm = dStory;
    }
    this._recordCadEdit('opening_auto_grid', {
      wallDir: this._dirCodeToLabel(w.dirCode),
      isStepWall: Boolean(w.isStepWall),
      windowsTouched,
      columnsUnified,
      rowsUnified,
      maxColShiftMm: this._roundCadNum(maxColShiftMm, 2),
      maxStoryShiftMm: this._roundCadNum(maxStoryShiftMm, 2)
    }, cadStateOverride);

    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  /**
   * Delete CAD Footprint Block / Appendage Cells (Issue #432):
   * Carves unwanted protruding wall/roof grid cells while keeping the main building watertight.
   */
  deleteCadFootprintCells(u0, v0, u1, v1, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.grid || !cs.grid.occ) return null;
    const { W, H, cellMm, gridU0, gridV0, occ } = cs.grid;
    const minU = Math.min(u0, u1), maxU = Math.max(u0, u1);
    const minV = Math.min(v0, v1), maxV = Math.max(v0, v1);

    let totalOcc = 0, toRemove = 0;
    const rmMask = new Uint8Array(W * H);
    for (let j = 0; j < H; j++) {
      const cv = gridV0 + (j + 0.5) * cellMm;
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (!occ[ci]) continue;
        totalOcc++;
        const cu = gridU0 + (i + 0.5) * cellMm;
        if (cu >= minU - cellMm * 0.5 && cu <= maxU + cellMm * 0.5 &&
            cv >= minV - cellMm * 0.5 && cv <= maxV + cellMm * 0.5) {
          rmMask[ci] = 1;
          toRemove++;
        }
      }
    }
    if (toRemove === 0 || toRemove >= totalOcc * 0.85) return null;

    if (!cadStateOverride) this._pushCadUndoSnapshot();

    for (let ci = 0; ci < occ.length; ci++) {
      if (rmMask[ci]) occ[ci] = 0;
    }

    // Keep largest connected component so deleting a connector never leaves floating debris
    const vis = new Uint8Array(W * H);
    const q = new Int32Array(W * H);
    let bestComp = null;
    for (let start = 0; start < occ.length; start++) {
      if (!occ[start] || vis[start]) continue;
      let h = 0, t = 0;
      vis[start] = 1; q[t++] = start;
      while (h < t) {
        const cur = q[h++];
        const i = cur % W, j = (cur - i) / W;
        if (i > 0 && occ[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[t++] = cur - 1; }
        if (i + 1 < W && occ[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[t++] = cur + 1; }
        if (j > 0 && occ[cur - W] && !vis[cur - W]) { vis[cur - W] = 1; q[t++] = cur - W; }
        if (j + 1 < H && occ[cur + W] && !vis[cur + W]) { vis[cur + W] = 1; q[t++] = cur + W; }
      }
      if (!bestComp || t > bestComp.length) bestComp = q.slice(0, t);
    }
    if (bestComp && bestComp.length > 0) {
      occ.fill(0);
      for (let k = 0; k < bestComp.length; k++) occ[bestComp[k]] = 1;
    }

    // Eliminate checkerboard diagonal pinches for strict manifoldness
    for (let j = 0; j < H - 1; j++) {
      for (let i = 0; i < W - 1; i++) {
        const a = occ[j * W + i], b = occ[j * W + i + 1], c = occ[(j + 1) * W + i], d = occ[(j + 1) * W + i + 1];
        if (a && d && !b && !c) occ[j * W + i] = 0;
        else if (!a && !d && b && c) occ[j * W + i + 1] = 0;
      }
    }

    const GW = W + 1, GH = H + 1;
    if (cs.grid.vertU && cs.grid.vertV) {
      for (let gj = 0; gj < GH; gj++) {
        for (let gi = 0; gi < GW; gi++) {
          cs.grid.vertU[gj * GW + gi] = gridU0 + gi * cellMm;
          cs.grid.vertV[gj * GW + gi] = gridV0 + gj * cellMm;
        }
      }
    }

    this._reevalCadCornersFromPlanes(cs);
    this._rebuildCadWallsFromOcc(cs);
    this._cadSelectedOpenings = [];
    this._recordCadEdit('block_delete', {
      cellsRemoved: toRemove,
      areaMm2: this._roundCadNum(toRemove * cellMm * cellMm, 1),
      boxWidthMm: this._roundCadNum(maxU - minU, 1),
      boxLengthMm: this._roundCadNum(maxV - minV, 1)
    }, cadStateOverride);
    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  /**
   * 1-Click Auto-Heal Merge Roof (Issue #432):
   * Merges targetPlaneId into its largest spatially adjacent roof facet.
   */
  autoMergeCadRoofFacet(targetPlaneId, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.grid || !cs.roofData || targetPlaneId < 0) return null;
    const { W, H, occ } = cs.grid;
    const { label } = cs.roofData;
    const counts = new Map();
    const shared = new Map();
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const ci = j * W + i;
        if (!occ[ci]) continue;
        const l = label[ci];
        counts.set(l, (counts.get(l) || 0) + 1);
        if (l !== targetPlaneId) continue;
        const chk = (nb) => {
          if (occ[nb] && label[nb] >= 0 && label[nb] !== targetPlaneId) {
            shared.set(label[nb], (shared.get(label[nb]) || 0) + 1);
          }
        };
        if (i > 0) chk(ci - 1);
        if (i + 1 < W) chk(ci + 1);
        if (j > 0) chk(ci - W);
        if (j + 1 < H) chk(ci + W);
      }
    }
    let bestRef = -1, bestScore = -1;
    shared.forEach((edges, nbL) => {
      const score = edges * 10 + (counts.get(nbL) || 0) * 0.25;
      if (score > bestScore) { bestScore = score; bestRef = nbL; }
    });
    if (bestRef < 0) return null;
    this._cadLogTriggerHint = 'auto_heal';
    return this.applyCadRoofMerge(bestRef, targetPlaneId, cadStateOverride);
  },

  removeCadWallOpening(wallIdx, openingIdx, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.facadeData || !cs.facadeData.walls) return null;
    const w = cs.facadeData.walls[wallIdx];
    if (!w || !Array.isArray(w.openings) || openingIdx < 0 || openingIdx >= w.openings.length) return null;

    if (!cadStateOverride) this._pushCadUndoSnapshot();
    const removed = w.openings.splice(openingIdx, 1)[0];
    if (removed && removed.role === 4) cs.facadeData.totalDoors = Math.max(0, cs.facadeData.totalDoors - 1);
    else cs.facadeData.totalWindows = Math.max(0, cs.facadeData.totalWindows - 1);

    if (removed) {
      const cellMm = cs.grid ? cs.grid.cellMm : 1.4;
      this._recordCadEdit('opening_delete', {
        count: 1,
        items: [{
          kind: removed.kind || (removed.role === 4 ? 'door' : 'window'),
          wallDir: this._dirCodeToLabel(w.dirCode),
          isStepWall: Boolean(w.isStepWall),
          widthMm: this._roundCadNum((removed.c1 - removed.c0 + 1) * cellMm, 1),
          heightMm: this._roundCadNum(removed.z1 - removed.z0, 1),
          sillZMm: this._roundCadNum(removed.z0, 1)
        }]
      }, cadStateOverride);
    }

    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  /**
   * Interactive CAD Merge Roof (Issue #431):
   * Merges targetPlaneId cells onto refPlaneId and welds the seam into one continuous flat roof slope.
   */
  applyCadRoofMerge(refPlaneId, targetPlaneId, cadStateOverride = null) {
    const cs = cadStateOverride || this._cadState;
    if (!cs || !cs.roofData || refPlaneId === targetPlaneId || refPlaneId < 0 || targetPlaneId < 0) return null;
    if (!cadStateOverride) this._pushCadUndoSnapshot();

    const mergeTrigger = this._cadLogTriggerHint || 'manual';
    this._cadLogTriggerHint = null;
    const { occ, cellMm } = cs.grid;
    const { label, planes } = cs.roofData;
    const refPlane = planes && planes[refPlaneId] ? planes[refPlaneId] : null;
    const tgtPlane = planes && planes[targetPlaneId] ? planes[targetPlaneId] : null;
    let moved = 0;
    for (let i = 0; i < occ.length; i++) {
      if (occ[i] && label[i] === targetPlaneId) {
        label[i] = refPlaneId;
        moved++;
      }
    }
    if (moved === 0) return null;
    this._reevalCadCornersFromPlanes(cs);
    this._rebuildCadWallsFromOcc(cs);
    this._cadRefRoofPlane = -1;

    const refSlopeDeg = this._computePlaneSlopeDeg(refPlane);
    const tgtSlopeDeg = this._computePlaneSlopeDeg(tgtPlane);
    const dihedralAngleDeg = this._computePlaneDihedralDeg(refPlane, tgtPlane);
    let zOffsetAtCentroidMm = null;
    if (refPlane && tgtPlane && Number.isFinite(tgtPlane.uBar) && Number.isFinite(tgtPlane.vBar)) {
      const zRefAtTgt = (refPlane.a || 0) * tgtPlane.uBar + (refPlane.b || 0) * tgtPlane.vBar + (refPlane.c || 0);
      const zTgt = Number.isFinite(tgtPlane.zBar)
        ? tgtPlane.zBar
        : ((tgtPlane.a || 0) * tgtPlane.uBar + (tgtPlane.b || 0) * tgtPlane.vBar + (tgtPlane.c || 0));
      zOffsetAtCentroidMm = this._roundCadNum(Math.abs(zRefAtTgt - zTgt), 2);
    }
    this._recordCadEdit('roof_merge', {
      trigger: mergeTrigger,
      cellsMoved: moved,
      areaMm2: this._roundCadNum(moved * cellMm * cellMm, 1),
      refSlopeDeg,
      tgtSlopeDeg,
      dihedralAngleDeg,
      zOffsetAtCentroidMm
    }, cadStateOverride);

    if (cadStateOverride) {
      return this._synthesizeWatertightCadMesh(cs.grid, cs.roofData, cs.facadeData, cs.yawRad, cs.centerXY, cs.opts);
    }
    return this._rebuildFromCadState();
  },

  // ---------------------------------------------------------------------------
  // CAD Alignment & Edit Log + AI Tuning Diagnostics (Issue #434)
  // ---------------------------------------------------------------------------

  _dirCodeToLabel(dirCode) {
    if (dirCode === 0) return 'S';
    if (dirCode === 1) return 'N';
    if (dirCode === 2) return 'E';
    if (dirCode === 3) return 'W';
    return 'U';
  },

  _roundCadNum(v, dec = 2) {
    if (!Number.isFinite(v)) return 0;
    const f = Math.pow(10, dec);
    return Math.round(v * f) / f;
  },

  _computePlaneSlopeDeg(plane) {
    if (!plane || !Number.isFinite(plane.a) || !Number.isFinite(plane.b)) return null;
    return this._roundCadNum(Math.atan(Math.hypot(plane.a, plane.b)) * 180 / Math.PI, 1);
  },

  _computePlaneDihedralDeg(p1, p2) {
    if (!p1 || !p2 || !Number.isFinite(p1.a) || !Number.isFinite(p2.a)) return null;
    const n1x = -p1.a, n1y = -p1.b, n1z = 1;
    const n2x = -p2.a, n2y = -p2.b, n2z = 1;
    const l1 = Math.hypot(n1x, n1y, n1z) || 1;
    const l2 = Math.hypot(n2x, n2y, n2z) || 1;
    const dot = Math.max(-1, Math.min(1, (n1x * n2x + n1y * n2y + n1z * n2z) / (l1 * l2)));
    return this._roundCadNum(Math.acos(dot) * 180 / Math.PI, 1);
  },

  _resolveActiveFlightContext() {
    let flightId = 'active-mission';
    let missionUuid = null;
    try {
      if (typeof DigitalTwin !== 'undefined' && DigitalTwin) {
        if (DigitalTwin.selectedFlightId && typeof DigitalTwin.selectedFlightId === 'string') {
          // Strip any directory separators to keep privacy-safe (filename/ID only)
          const raw = DigitalTwin.selectedFlightId.replace(/\\/g, '/').split('/').pop().trim();
          if (raw) flightId = raw;
        }
        const m = DigitalTwin.currentMatchedMission || DigitalTwin.currentLoadedMission || null;
        if (m && m.uuid) missionUuid = String(m.uuid);
      }
    } catch (_) {}
    return { flightId, missionUuid };
  },

  _sanitizeSourceKind() {
    const lbl = String(this._sourceLabel || '').toLowerCase();
    if (lbl.includes('odm') || lbl.includes('realityscan') || lbl.includes('glb')) return 'odm_glb';
    if (lbl.includes('ai')) return 'ai_mesh';
    if (lbl.includes('upload') || lbl.includes('obj')) return 'uploaded_mesh';
    return 'cad_mesh';
  },

  _countActiveRoofPlanes(cs) {
    if (!cs || !cs.grid || !cs.roofData || !cs.roofData.label) return 0;
    const { occ } = cs.grid;
    const { label } = cs.roofData;
    const seen = new Set();
    for (let i = 0; i < occ.length; i++) {
      if (occ[i] && label[i] >= 0) seen.add(label[i]);
    }
    return seen.size;
  },

  _initCadEditLog(cs) {
    if (!cs) {
      this._cadEditLog = null;
      this._syncCadLogUi();
      return null;
    }
    const { flightId, missionUuid } = this._resolveActiveFlightContext();
    const walls = (cs.facadeData && cs.facadeData.walls) || [];
    const stepWallCount = walls.filter(w => w && w.isStepWall).length;
    const opts = cs.opts || {};
    const log = {
      schemaVersion: 1,
      logId: `cadlog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date().toISOString(),
      flightId,
      missionUuid,
      sourceKind: this._sanitizeSourceKind(),
      opts: {
        archMode: opts.archMode || 'cad_lod3',
        archGridMm: this._roundCadNum(Number(opts.archGridMm) || (cs.grid ? cs.grid.cellMm : 1.4), 2),
        archRecessMm: this._roundCadNum(Number(opts.archRecessMm) || 1.5, 2),
        archBumpOutMm: this._roundCadNum(Number(opts.archBumpOutMm) || 4.5, 2)
      },
      baseline: {
        gridW: cs.grid ? cs.grid.W : 0,
        gridH: cs.grid ? cs.grid.H : 0,
        cellMm: cs.grid ? this._roundCadNum(cs.grid.cellMm, 2) : 0,
        roofPlaneCount: this._countActiveRoofPlanes(cs),
        wallCount: walls.length,
        stepWallCount,
        totalWindows: cs.facadeData ? (cs.facadeData.totalWindows || 0) : 0,
        totalDoors: cs.facadeData ? (cs.facadeData.totalDoors || 0) : 0
      },
      nextSeq: 1,
      entries: []
    };
    this._cadEditLog = log;
    this._cadLogSaveStatus = '';
    this._syncCadLogUi();
    return log;
  },

  _recordCadEdit(action, details = {}, csOverride = null) {
    let targetLog = null;
    if (csOverride) {
      if (!csOverride._cadEditLog) {
        const walls = (csOverride.facadeData && csOverride.facadeData.walls) || [];
        const opts = csOverride.opts || {};
        csOverride._cadEditLog = {
          schemaVersion: 1,
          logId: `cadlog_test_${Date.now()}`,
          createdAt: new Date().toISOString(),
          flightId: 'test-session',
          missionUuid: null,
          sourceKind: 'cad_mesh',
          opts: {
            archMode: opts.archMode || 'cad_lod3',
            archGridMm: this._roundCadNum(Number(opts.archGridMm) || (csOverride.grid ? csOverride.grid.cellMm : 1.4), 2),
            archRecessMm: this._roundCadNum(Number(opts.archRecessMm) || 1.5, 2),
            archBumpOutMm: this._roundCadNum(Number(opts.archBumpOutMm) || 4.5, 2)
          },
          baseline: {
            gridW: csOverride.grid ? csOverride.grid.W : 0,
            gridH: csOverride.grid ? csOverride.grid.H : 0,
            cellMm: csOverride.grid ? this._roundCadNum(csOverride.grid.cellMm, 2) : 0,
            roofPlaneCount: this._countActiveRoofPlanes(csOverride),
            wallCount: walls.length,
            stepWallCount: walls.filter(w => w && w.isStepWall).length,
            totalWindows: csOverride.facadeData ? (csOverride.facadeData.totalWindows || 0) : 0,
            totalDoors: csOverride.facadeData ? (csOverride.facadeData.totalDoors || 0) : 0
          },
          nextSeq: 1,
          entries: []
        };
      }
      targetLog = csOverride._cadEditLog;
    } else {
      if (!this._cadEditLog && this._cadState) this._initCadEditLog(this._cadState);
      targetLog = this._cadEditLog;
    }
    if (!targetLog) return null;

    const entry = {
      seq: targetLog.nextSeq++,
      action,
      timestamp: new Date().toISOString(),
      undone: false,
      ...details
    };
    targetLog.entries.push(entry);
    if (!csOverride) {
      this._syncCadLogUi();
      this._scheduleCadEditLogPersist();
    }
    return entry;
  },

  _calcNumericStats(values) {
    const nums = (values || []).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (nums.length === 0) return null;
    const mid = Math.floor(nums.length / 2);
    const median = nums.length % 2 === 1 ? nums[mid] : 0.5 * (nums[mid - 1] + nums[mid]);
    return {
      count: nums.length,
      min: this._roundCadNum(nums[0], 2),
      median: this._roundCadNum(median, 2),
      max: this._roundCadNum(nums[nums.length - 1], 2)
    };
  },

  buildCadEditLogReport(logOverride = null) {
    const log = logOverride || this._cadEditLog;
    if (!log) return null;
    const allEntries = Array.isArray(log.entries) ? log.entries : [];
    const active = allEntries.filter(e => e && !e.undone);
    const undoneCount = allEntries.length - active.length;

    const counts = {
      wallAligns: 0,
      stepWallAligns: 0,
      roofMerges: 0,
      openingsAdded: 0,
      openingsEdited: 0,
      openingsAligned: 0,
      openingsDeleted: 0,
      blocksDeleted: 0
    };

    const wallDeltasMm = [];
    const extWallDeltasMm = [];
    const stepWallDeltasMm = [];
    const roofDihedralsDeg = [];
    const colShiftDeltasMm = [];
    const storyShiftDeltasMm = [];
    const addedDirs = {};
    const deletedDirs = {};

    for (let i = 0; i < active.length; i++) {
      const e = active[i];
      if (e.action === 'wall_align') {
        counts.wallAligns++;
        if (Number.isFinite(e.deltaMm)) {
          wallDeltasMm.push(e.deltaMm);
          if (e.isStepWall) {
            counts.stepWallAligns++;
            stepWallDeltasMm.push(e.deltaMm);
          } else {
            extWallDeltasMm.push(e.deltaMm);
          }
        }
      } else if (e.action === 'roof_merge') {
        counts.roofMerges++;
        if (Number.isFinite(e.dihedralAngleDeg)) roofDihedralsDeg.push(e.dihedralAngleDeg);
      } else if (e.action === 'opening_add') {
        counts.openingsAdded++;
        const d = e.wallDir || 'U';
        addedDirs[d] = (addedDirs[d] || 0) + 1;
      } else if (e.action === 'opening_edit') {
        counts.openingsEdited += Number(e.count) || 1;
      } else if (e.action === 'opening_align') {
        counts.openingsAligned += Number(e.count) || 1;
        if (e.mode === 'col' && Number.isFinite(e.maxDeltaMm)) colShiftDeltasMm.push(e.maxDeltaMm);
        if (e.mode === 'story' && Number.isFinite(e.maxDeltaMm)) storyShiftDeltasMm.push(e.maxDeltaMm);
      } else if (e.action === 'opening_auto_grid') {
        counts.openingsAligned += Number(e.windowsTouched) || 0;
        if (Number.isFinite(e.maxColShiftMm) && e.maxColShiftMm > 0) colShiftDeltasMm.push(e.maxColShiftMm);
        if (Number.isFinite(e.maxStoryShiftMm) && e.maxStoryShiftMm > 0) storyShiftDeltasMm.push(e.maxStoryShiftMm);
      } else if (e.action === 'opening_delete') {
        counts.openingsDeleted += Number(e.count) || 1;
        const items = Array.isArray(e.items) ? e.items : [];
        for (let k = 0; k < items.length; k++) {
          const d = items[k].wallDir || 'U';
          deletedDirs[d] = (deletedDirs[d] || 0) + 1;
        }
      } else if (e.action === 'block_delete') {
        counts.blocksDeleted++;
      }
    }

    const aiHints = [];
    const bumpLimit = (log.opts && Number.isFinite(log.opts.archBumpOutMm)) ? log.opts.archBumpOutMm : 4.5;
    const extOverBump = extWallDeltasMm.filter(d => d > bumpLimit);
    if (extOverBump.length > 0) {
      const st = this._calcNumericStats(extOverBump);
      aiHints.push(`${extOverBump.length} exterior wall bump-out alignment(s) exceeded the ${bumpLimit}mm auto-flatten limit (range ${st.min}-${st.max}mm, median ${st.median}mm).`);
    }
    if (stepWallDeltasMm.length > 0) {
      const st = this._calcNumericStats(stepWallDeltasMm);
      aiHints.push(`${stepWallDeltasMm.length} dormer/upper-story step-wall alignment(s) required manual snap (range ${st.min}-${st.max}mm).`);
    }
    const lowDihedral = roofDihedralsDeg.filter(a => a <= 8.0);
    if (lowDihedral.length > 0) {
      const st = this._calcNumericStats(lowDihedral);
      aiHints.push(`${lowDihedral.length} roof merge(s) had low dihedral angle <= 8.0 deg (range ${st.min}-${st.max} deg) — candidate for relaxing auto roof-plane merge tolerance.`);
    }
    if (storyShiftDeltasMm.length > 0) {
      const st = this._calcNumericStats(storyShiftDeltasMm);
      aiHints.push(`Window story-row alignments shifted sill/header Z by median ${st.median}mm (max ${st.max}mm).`);
    }
    if (colShiftDeltasMm.length > 0) {
      const st = this._calcNumericStats(colShiftDeltasMm);
      aiHints.push(`Window column alignments shifted horizontal centers by median ${st.median}mm (max ${st.max}mm).`);
    }
    if (counts.openingsAdded >= 2) {
      const dirSummary = Object.entries(addedDirs).map(([k, v]) => `${k}:${v}`).join(', ');
      aiHints.push(`${counts.openingsAdded} openings manually added (${dirSummary}) — check auto-detection contrast/shadow threshold on those facades.`);
    }
    if (counts.openingsDeleted >= 2) {
      const dirSummary = Object.entries(deletedDirs).map(([k, v]) => `${k}:${v}`).join(', ');
      aiHints.push(`${counts.openingsDeleted} auto-detected openings deleted (${dirSummary}) — potential false-positive shadow/trim detections.`);
    }

    const cs = !logOverride ? this._cadState : null;
    const current = cs ? {
      roofPlaneCount: this._countActiveRoofPlanes(cs),
      wallCount: (cs.facadeData && cs.facadeData.walls) ? cs.facadeData.walls.length : 0,
      stepWallCount: (cs.facadeData && cs.facadeData.walls) ? cs.facadeData.walls.filter(w => w && w.isStepWall).length : 0,
      totalWindows: cs.facadeData ? (cs.facadeData.totalWindows || 0) : 0,
      totalDoors: cs.facadeData ? (cs.facadeData.totalDoors || 0) : 0
    } : null;

    return {
      schemaVersion: log.schemaVersion || 1,
      logId: log.logId,
      createdAt: log.createdAt,
      updatedAt: new Date().toISOString(),
      flightId: log.flightId || 'active-mission',
      missionUuid: log.missionUuid || null,
      sourceKind: log.sourceKind || 'cad_mesh',
      opts: log.opts,
      baseline: log.baseline,
      current,
      summary: {
        activeEdits: active.length,
        undoneCount,
        counts,
        stats: {
          wallAlignDeltaMm: this._calcNumericStats(wallDeltasMm),
          stepWallAlignDeltaMm: this._calcNumericStats(stepWallDeltasMm),
          roofMergeDihedralDeg: this._calcNumericStats(roofDihedralsDeg),
          openingColShiftMm: this._calcNumericStats(colShiftDeltasMm),
          openingStoryShiftMm: this._calcNumericStats(storyShiftDeltasMm)
        }
      },
      aiHints,
      entries: active
    };
  },

  _formatCadEditEntryLine(e) {
    if (!e) return '';
    if (e.action === 'wall_align') {
      const tag = e.isStepWall ? 'Step-Wall' : 'Wall';
      const dirTxt = e.direction === 'trim_bump_out' ? 'trim' : 'fill';
      return `🧱 Align ${tag} (${e.dir}): ${dirTxt} ${e.deltaMm}mm (${e.deltaCells} cells, ${e.trigger})`;
    }
    if (e.action === 'roof_merge') {
      const ang = Number.isFinite(e.dihedralAngleDeg) ? `, Δangle ${e.dihedralAngleDeg}°` : '';
      return `🏠 Merge Roof: ${e.cellsMoved} cells (${e.areaMm2}mm²${ang}, ${e.trigger})`;
    }
    if (e.action === 'opening_add') {
      return `🪟 +${e.kind} (${e.wallDir}${e.isStepWall ? ' Step' : ''}): ${e.widthMm}×${e.heightMm}mm @ Z=${e.sillZMm}mm`;
    }
    if (e.action === 'opening_edit') {
      if (e.count > 1) return `📐 Batch Edit ${e.count} openings`;
      const d = e.delta || {};
      return `📐 Edit ${e.kindAfter} (${e.wallDir}): ΔW=${d.dWidthMm || 0}mm ΔH=${d.dHeightMm || 0}mm ΔC=${d.dCenterMm || 0}mm`;
    }
    if (e.action === 'opening_align') {
      return `↔ Align Openings (${e.mode}): ${e.count} item(s), max Δ=${e.maxDeltaMm}mm`;
    }
    if (e.action === 'opening_auto_grid') {
      return `✨ Auto-Align Wall (${e.wallDir}): ${e.windowsTouched} win, ${e.columnsUnified} cols / ${e.rowsUnified} rows (max ΔC=${e.maxColShiftMm}mm, ΔZ=${e.maxStoryShiftMm}mm)`;
    }
    if (e.action === 'opening_delete') {
      return `🗑️ Delete ${e.count} opening(s)`;
    }
    if (e.action === 'block_delete') {
      return `🗑️ Delete Block: ${e.cellsRemoved} cells (${e.areaMm2}mm²)`;
    }
    return `• ${e.action}`;
  },

  formatCadEditLogForAi(logOverride = null) {
    const report = this.buildCadEditLogReport(logOverride);
    if (!report) return 'No CAD alignment edits recorded yet.';
    const lines = [
      `### Aalaapi Sky CAD Alignment & Edit Log (${report.opts.archMode})`,
      `- **Flight Ref:** \`${report.flightId}\` | **Source:** \`${report.sourceKind}\` | **Grid:** ${report.opts.archGridMm}mm | **Bump-Out Limit:** ${report.opts.archBumpOutMm}mm | **Recess:** ${report.opts.archRecessMm}mm`,
      `- **Active Edits:** ${report.summary.activeEdits} (Undone: ${report.summary.undoneCount})`,
      `- **Baseline → Current:** Roofs ${report.baseline.roofPlaneCount}${report.current ? ` → ${report.current.roofPlaneCount}` : ''}, Walls ${report.baseline.wallCount}${report.current ? ` → ${report.current.wallCount}` : ''}, Windows ${report.baseline.totalWindows}${report.current ? ` → ${report.current.totalWindows}` : ''}, Doors ${report.baseline.totalDoors}${report.current ? ` → ${report.current.totalDoors}` : ''}`
    ];
    if (report.aiHints && report.aiHints.length > 0) {
      lines.push('', '#### AI Tuning Insights');
      report.aiHints.forEach(h => lines.push(`- ${h}`));
    }
    lines.push('', '```json', JSON.stringify(report, null, 2), '```');
    return lines.join('\n');
  },

  _scheduleCadEditLogPersist() {
    if (this._cadLogSaveTimer) {
      clearTimeout(this._cadLogSaveTimer);
      this._cadLogSaveTimer = null;
    }
    // Immediate localStorage backup for offline resilience
    try {
      if (typeof localStorage !== 'undefined' && this._cadEditLog) {
        const rep = this.buildCadEditLogReport();
        if (rep && rep.summary.activeEdits > 0) {
          localStorage.setItem(this.CAD_LOG_STORAGE_KEY, JSON.stringify(rep));
        }
      }
    } catch (_) {}
    if (typeof fetch !== 'function') return;
    this._cadLogSaveTimer = setTimeout(() => {
      this._cadLogSaveTimer = null;
      this.persistCadEditLogToDb();
    }, 800);
  },

  async persistCadEditLogToDb() {
    const report = this.buildCadEditLogReport();
    if (!report || typeof fetch !== 'function') return { success: false };
    try {
      const base = (typeof ApiClient !== 'undefined' && ApiClient && typeof ApiClient.getBaseUrl === 'function')
        ? ApiClient.getBaseUrl()
        : '';
      const url = `${base}/api/diagnostics/cad-alignments`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          logId: report.logId,
          flightId: report.flightId,
          missionUuid: report.missionUuid,
          sourceKind: report.sourceKind,
          archMode: report.opts ? report.opts.archMode : 'cad_lod3',
          report
        })
      });
      if (resp && resp.ok) {
        this._cadLogSaveStatus = `💾 Saved to DB (${report.flightId})`;
        this._syncCadLogUi();
        return await resp.json();
      }
      this._cadLogSaveStatus = '💾 Saved locally';
      this._syncCadLogUi();
      return { success: false };
    } catch (_) {
      this._cadLogSaveStatus = '💾 Saved locally';
      this._syncCadLogUi();
      return { success: false };
    }
  },

  async copyCadEditLogForAi() {
    const text = this.formatCadEditLogForAi();
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        if (typeof showToast === 'function') showToast('📋 Copied CAD Alignment Log for AI to clipboard!', 'success');
        return true;
      }
    } catch (_) {}
    if (typeof showToast === 'function') showToast('Clipboard unavailable — use Download .JSON instead.', 'info');
    return false;
  },

  downloadCadEditLogJson() {
    const report = this.buildCadEditLogReport();
    if (!report) return false;
    const json = JSON.stringify(report, null, 2);
    const fname = `aalaapi_cad_alignment_log_${report.logId}.json`;
    if (typeof this._triggerBlobDownload === 'function') {
      this._triggerBlobDownload(new Blob([json], { type: 'application/json' }), fname);
      return true;
    }
    if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = fname;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    }
    return false;
  },

  _syncCadLogUi() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-print-3mf-cad-log');
    const panel = document.getElementById('print-3mf-cad-log-panel');
    const report = this.buildCadEditLogReport();
    const activeCount = report ? report.summary.activeEdits : 0;
    if (btn) {
      btn.textContent = `📋 Log (${activeCount})`;
      btn.classList.toggle('is-active', Boolean(this._cadLogPanelOpen));
    }
    if (!panel) return;
    const isCad = Boolean(this._cadState);
    if (!isCad) this._cadLogPanelOpen = false;
    panel.style.display = (isCad && this._cadLogPanelOpen) ? 'flex' : 'none';
    if (!isCad || !this._cadLogPanelOpen) return;

    const statusEl = document.getElementById('print-3mf-cad-log-status');
    const hintsEl = document.getElementById('print-3mf-cad-log-hints');
    const listEl = document.getElementById('print-3mf-cad-log-list');
    if (statusEl) {
      const flightLabel = report ? report.flightId : 'active-mission';
      statusEl.textContent = this._cadLogSaveStatus || (activeCount > 0 ? `Flight: ${flightLabel}` : `Ready (${flightLabel})`);
    }
    if (hintsEl) {
      if (report && report.aiHints && report.aiHints.length > 0) {
        hintsEl.style.display = 'block';
        hintsEl.innerHTML = `<div style="font-weight:600;color:#34d399;margin-bottom:2px;">🤖 AI Tuning Insights</div>` +
          report.aiHints.map(h => `<div style="color:#cbd5e1;">• ${h.replace(/</g, '&lt;')}</div>`).join('');
      } else {
        hintsEl.style.display = 'none';
        hintsEl.innerHTML = '';
      }
    }
    if (listEl) {
      if (!report || report.entries.length === 0) {
        listEl.innerHTML = '<div style="color:#94a3b8;font-style:italic;">No CAD alignments recorded yet. Use Align Wall, Merge Roof, +Opening, or Resize/Align to log deltas.</div>';
      } else {
        const rev = report.entries.slice().reverse();
        listEl.innerHTML = rev.map(e => `<div class="print-3mf-cad-log-item">#${e.seq} ${this._formatCadEditEntryLine(e).replace(/</g, '&lt;')}</div>`).join('');
      }
    }
  },

  solidifyHeightfieldMesh(geom, opts = {}) {
    if (!geom || !geom.positions || !geom.indices) return null;
    const rawBase = opts.baseThicknessMm !== undefined ? Number(opts.baseThicknessMm) : 4.0;
    const baseThicknessMm = Number.isFinite(rawBase) ? Math.max(0.0, Math.min(40.0, rawBase)) : 4.0;
    const solidify = opts.solidify !== false;

    const topVCount = Math.floor(geom.positions.length / 3);
    const topTriCount = Math.floor(geom.indices.length / 3);

    // Ensure outward winding via 3D flux + upper-envelope check (never flips cut 3D ODM buildings or CAD solids inside-out)
    const topIndices = new Uint32Array(geom.indices);
    if (!geom.triArchRole && this._shouldFlipWindingOutward(geom.positions, topIndices)) {
      for (let t = 0; t < topTriCount; t++) {
        const tmp = topIndices[t * 3 + 1];
        topIndices[t * 3 + 1] = topIndices[t * 3 + 2];
        topIndices[t * 3 + 2] = tmp;
      }
    }

    // Find every excess directed half-edge (a -> b) where count > twinCount (closes pinched edges cleanly)
    const halfEdges = this._buildDirectedEdgeTable(topIndices, topTriCount);
    const { cap, keyA, keyB, tri, count } = halfEdges;
    const boundaryEdges = [];
    for (let s = 0; s < cap; s++) {
      const a = keyA[s];
      if (a === -1) continue;
      const b = keyB[s];
      const c = count[s];
      const twinSlot = this._findDirectedEdgeSlot(halfEdges, b, a);
      const twinCount = twinSlot !== -1 ? count[twinSlot] : 0;
      for (let d = c - twinCount; d > 0; d--) {
        boundaryEdges.push({ a, b, triIdx: tri[s] });
      }
    }

    // If mesh is already watertight or solidification disabled, sit at Z=0 as-is
    if (!solidify || boundaryEdges.length === 0) {
      const pos = new Float32Array(geom.positions);
      const b = this.computeBounds(pos);
      for (let i = 0; i < pos.length; i += 3) pos[i + 2] -= b.minZ;
      const check = this.inspectWatertight(topIndices);
      const dims = this.computeBounds(pos);
      const triRole = new Uint8Array(topTriCount); // 0 = top surface, 1 = skirt, 2 = bottom cap
      const effTopTriCount = (geom.topTriCount && geom.topTriCount <= topTriCount) ? geom.topTriCount : topTriCount;
      if (geom.triArchRole && geom.triArchRole.length === topTriCount) {
        for (let t = 0; t < topTriCount; t++) {
          if (geom.triArchRole[t] === 0) triRole[t] = 2;
        }
      }
      return {
        positions: pos,
        indices: topIndices,
        triColors: new Float32Array(geom.triColors),
        triRole,
        triArchRole: geom.triArchRole ? new Uint8Array(geom.triArchRole) : null,
        archMeta: geom.archMeta ? { ...geom.archMeta } : null,
        topTriCount: effTopTriCount,
        topVCount,
        skirtSourceTri: new Int32Array(0),
        isWatertight: check.isWatertight,
        openEdgeCount: check.openEdgeCount,
        dimensionsMm: { x: dims.sizeX, y: dims.sizeY, z: dims.sizeZ }
      };
    }

    // Zero-Height Base Mode (baseThicknessMm === 0): cap flat Z=0 bottom rim directly with ear-clipped -Z triangles (0mm extra plinth!)
    const b0 = this.computeBounds(geom.positions);
    if (baseThicknessMm <= 0.01) {
      let allFlatBottom = boundaryEdges.length >= 3;
      const nextMap = new Map();
      for (let e = 0; e < boundaryEdges.length; e++) {
        const { a, b } = boundaryEdges[e];
        if (Math.abs(geom.positions[a * 3 + 2] - b0.minZ) > 0.45 || Math.abs(geom.positions[b * 3 + 2] - b0.minZ) > 0.45) {
          allFlatBottom = false;
          break;
        }
        if (!nextMap.has(a)) nextMap.set(a, []);
        nextMap.get(a).push(b);
      }

      if (allFlatBottom) {
        const visitedE = new Set();
        const capIdx = [];
        nextMap.forEach((targets, startV) => {
          for (let ti = 0; ti < targets.length; ti++) {
            const firstNext = targets[ti];
            const fk = `${startV}_${firstNext}`;
            if (visitedE.has(fk)) continue;
            const loop = [startV];
            let cur = firstNext;
            visitedE.add(fk);
            let guard = 0, closed = false;
            while (guard++ < 10000) {
              if (cur === startV) { closed = true; break; }
              loop.push(cur);
              const nbs = nextMap.get(cur);
              if (!nbs || nbs.length === 0) break;
              let picked = -1;
              for (let k = 0; k < nbs.length; k++) {
                const ek = `${cur}_${nbs[k]}`;
                if (!visitedE.has(ek)) { picked = nbs[k]; visitedE.add(ek); break; }
              }
              if (picked === -1) break;
              cur = picked;
            }
            if (closed && loop.length >= 3) {
              const loopPts = loop.map(vi => ({
                x: geom.positions[vi * 3],
                y: geom.positions[vi * 3 + 1],
                vi
              }));
              const ears = this._triangulatePolygon2D(loopPts);
              for (let ei = 0; ei < ears.length; ei++) {
                const triE = ears[ei];
                if (triE[0].vi !== undefined && triE[1].vi !== undefined && triE[2].vi !== undefined) {
                  // Reverse CCW (+Z) ear to CW (-Z) so bottom cap faces downward and pairs twin half-edges
                  capIdx.push(triE[0].vi, triE[2].vi, triE[1].vi);
                }
              }
            }
          }
        });

        if (capIdx.length >= 3) {
          const capTriCount = capIdx.length / 3;
          const outPosFlat = new Float32Array(geom.positions);
          for (let i = 2; i < outPosFlat.length; i += 3) outPosFlat[i] -= b0.minZ;
          const outIdxFlat = new Uint32Array((topTriCount + capTriCount) * 3);
          outIdxFlat.set(topIndices, 0);
          outIdxFlat.set(capIdx, topTriCount * 3);
          const checkFlat = this.inspectWatertight(outIdxFlat);
          if (checkFlat.openEdgeCount === 0) {
            const outColFlat = new Float32Array((topTriCount + capTriCount) * 3);
            outColFlat.set(geom.triColors, 0);
            const triRoleFlat = new Uint8Array(topTriCount + capTriCount);
            triRoleFlat.fill(2, topTriCount);
            const dimsFlat = this.computeBounds(outPosFlat);
            return {
              positions: outPosFlat,
              indices: outIdxFlat,
              triColors: outColFlat,
              triRole: triRoleFlat,
              topTriCount,
              topVCount,
              skirtSourceTri: new Int32Array(0),
              isWatertight: checkFlat.isWatertight,
              openEdgeCount: checkFlat.openEdgeCount,
              dimensionsMm: { x: dimsFlat.sizeX, y: dimsFlat.sizeY, z: dimsFlat.sizeZ }
            };
          }
        }
      }
    }

    // Build closed solid (if baseThicknessMm === 0 fell back from non-planar openings, use 0.4mm minimal 2-layer base):
    const effBaseMm = baseThicknessMm <= 0.01 ? 0.4 : baseThicknessMm;
    // 1. Top vertices [0 .. topVCount-1] shifted by +effBaseMm
    // 2. Bottom vertices [topVCount .. 2*topVCount-1] projected to Z = 0
    // 3. Top triangles (unchanged winding, +Z normal)
    // 4. Bottom triangles (reversed winding, -Z normal)
    // 5. Vertical perimeter skirt quads (2 outward-wound triangles per boundary edge)
    const outPos = new Float32Array(topVCount * 2 * 3);
    for (let i = 0; i < topVCount; i++) {
      const x = geom.positions[i * 3];
      const y = geom.positions[i * 3 + 1];
      const z = (geom.positions[i * 3 + 2] - b0.minZ) + effBaseMm;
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

  /**
   * Automatic Vertical-Wall Window Detection (Issues #420, #423):
   * 1. Segments vertical walls into coplanar wall planes with per-wall local
   *    median CIELAB lightness (preventing shaded walls from false-triggering).
   * 2. Detects sharp and filleted wall-to-wall corner seams (distinguishing
   *    concave inside corners from convex outer corners) and blocks candidate
   *    patches from crossing or hugging wall-to-wall corners.
   * 3. Projects candidate patches onto each wall's 2D (u, z) frame to filter
   *    non-rectangular shadow blobs and optionally snap accepted windows to
   *    crisp axis-aligned rectangles.
   */
  detectWallWindows(solidMesh, opts = {}) {
    const triCount = solidMesh && solidMesh.indices ? Math.floor(solidMesh.indices.length / 3) : 0;
    const topCount = Math.min(triCount, (solidMesh && solidMesh.topTriCount) || triCount);
    const out = new Uint8Array(topCount);
    if (!solidMesh || !solidMesh.positions || !solidMesh.triColors || topCount < 4) return out;

    const wallMinDeg = Math.max(45, Math.min(85, Number(opts.wallMinDeg ?? 65)));
    const cosWall = Math.cos((wallMinDeg * Math.PI) / 180);
    const sens = String(opts.sensitivity || 'med').toLowerCase();
    const darkDeltaL = sens === 'high' ? 8 : (sens === 'low' ? 18 : 12);
    const rectWindows = opts.rectWindows !== false;

    const pos = solidMesh.positions;
    const idx = solidMesh.indices;
    const cols = solidMesh.triColors;

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    for (let t = 0; t < topCount; t++) {
      const ia = idx[t * 3] * 3;
      const ib = idx[t * 3 + 1] * 3;
      const ic = idx[t * 3 + 2] * 3;
      const cx = (pos[ia] + pos[ib] + pos[ic]) / 3;
      const cy = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3;
      const cz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      if (cz < minZ) minZ = cz;
      if (cz > maxZ) maxZ = cz;
    }
    const zSpan = Math.max(1e-6, maxZ - minZ);
    const diagXY = Math.max(1e-6, Math.hypot(maxX - minX, maxY - minY));
    const minWindowZ = minZ + zSpan * 0.08;

    const isWall = new Uint8Array(topCount);
    const wallL = new Float32Array(topCount);
    const triAreas = new Float32Array(topCount);
    const triHnx = new Float32Array(topCount);
    const triHny = new Float32Array(topCount);
    const triCx = new Float32Array(topCount);
    const triCy = new Float32Array(topCount);
    const triCz = new Float32Array(topCount);
    const wallLSamples = [];
    let totalWallArea = 0;

    for (let t = 0; t < topCount; t++) {
      const ia = idx[t * 3] * 3;
      const ib = idx[t * 3 + 1] * 3;
      const ic = idx[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
      const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
      const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-10) continue;
      const absNz = Math.abs(nz / len);
      const meanZ = (az + bz + cz) / 3;
      if (absNz <= cosWall && meanZ >= minWindowZ) {
        const hLen = Math.hypot(nx, ny);
        if (hLen < 1e-10) continue;
        isWall[t] = 1;
        triHnx[t] = nx / hLen;
        triHny[t] = ny / hLen;
        triCx[t] = (ax + bx + cx) / 3;
        triCy[t] = (ay + by + cy) / 3;
        triCz[t] = meanZ;
        const area = len * 0.5;
        triAreas[t] = area;
        totalWallArea += area;
        const lab = this.rgbToLab(cols[t * 3], cols[t * 3 + 1], cols[t * 3 + 2]);
        wallL[t] = lab[0];
        wallLSamples.push(lab[0]);
      }
    }

    if (wallLSamples.length < 4 || totalWallArea < 1e-6) return out;
    wallLSamples.sort((a, b) => a - b);
    const wallMedianL = wallLSamples[Math.floor(wallLSamples.length * 0.5)];

    // Build flat triangle adjacency for wall-plane segmentation, corner detection, and patch BFS.
    // Auto-bridge unwelded / UV-seam split vertices by spatial 0.05 mm quantization when shared edge density is low.
    let edgeTable = this._buildUndirectedEdgeTable(idx, topCount);
    let sharedEdgeCount = 0;
    for (let s = 0; s < edgeTable.cap; s++) {
      if (edgeTable.keyU[s] !== -1 && edgeTable.count[s] >= 2) sharedEdgeCount++;
    }
    if (sharedEdgeCount < topCount * 0.65) {
      const vMap = new Map();
      const adjIdx = new Uint32Array(topCount * 3);
      let nextV = 0;
      const invQ = 20.0; // 0.05 mm spatial weld tolerance
      for (let i = 0; i < topCount * 3; i++) {
        const vi = idx[i] * 3;
        const kx = Math.round(pos[vi] * invQ);
        const ky = Math.round(pos[vi + 1] * invQ);
        const kz = Math.round(pos[vi + 2] * invQ);
        const key = `${kx}_${ky}_${kz}`;
        let nv = vMap.get(key);
        if (nv === undefined) { nv = nextV++; vMap.set(key, nv); }
        adjIdx[i] = nv;
      }
      edgeTable = this._buildUndirectedEdgeTable(adjIdx, topCount);
    }
    const adj = new Int32Array(topCount * 3);
    adj.fill(-1);
    const adjLen = new Uint8Array(topCount);
    for (let s = 0; s < edgeTable.cap; s++) {
      if (edgeTable.keyU[s] === -1 || edgeTable.count[s] < 2) continue;
      const t0 = edgeTable.tri0[s];
      const t1 = edgeTable.tri1[s];
      if (t0 === -1 || t1 === -1) continue;
      if (adjLen[t0] < 3) adj[t0 * 3 + adjLen[t0]++] = t1;
      if (adjLen[t1] < 3) adj[t1 * 3 + adjLen[t1]++] = t0;
    }

    // 1. Segment contiguous coplanar vertical wall regions
    const cosWallStep = Math.cos((22 * Math.PI) / 180);
    const cosWallRegion = Math.cos((25 * Math.PI) / 180);
    const maxWallPlaneOffset = Math.max(1.5, Math.min(6.0, diagXY * 0.03));
    const wallRegId = new Int32Array(topCount); // 1-based region id
    const queue = new Int32Array(topCount);
    const regNx = [0];
    const regNy = [0];
    const regArea = [0];
    const regCount = [0];
    const regMedianL = [-1];
    const regIsMajor = [0];
    const regTriStart = [0];
    const regTris = [];

    for (let start = 0; start < topCount; start++) {
      if (!isWall[start] || wallRegId[start] !== 0) continue;
      const rId = regNx.length;
      let head = 0, tail = 0;
      wallRegId[start] = rId;
      queue[tail++] = start;

      let sumA = 0;
      let sumNx = 0, sumNy = 0;
      let sumCx = 0, sumCy = 0;

      while (head < tail) {
        const cur = queue[head++];
        const a = triAreas[cur];
        sumA += a;
        sumNx += triHnx[cur] * a;
        sumNy += triHny[cur] * a;
        sumCx += triCx[cur] * a;
        sumCy += triCy[cur] * a;
        const mLen = Math.hypot(sumNx, sumNy) || 1;
        const mNx = sumNx / mLen;
        const mNy = sumNy / mLen;
        const mCx = sumCx / (sumA || 1);
        const mCy = sumCy / (sumA || 1);

        const base = cur * 3;
        const len = adjLen[cur];
        for (let k = 0; k < len; k++) {
          const nb = adj[base + k];
          if (!isWall[nb] || wallRegId[nb] !== 0) continue;
          const dotStep = triHnx[cur] * triHnx[nb] + triHny[cur] * triHny[nb];
          if (dotStep < cosWallStep) continue;
          const dotReg = triHnx[nb] * mNx + triHny[nb] * mNy;
          if (dotReg < cosWallRegion) continue;
          const planeDist = Math.abs((triCx[nb] - mCx) * mNx + (triCy[nb] - mCy) * mNy);
          if (planeDist > maxWallPlaneOffset) continue;
          wallRegId[nb] = rId;
          queue[tail++] = nb;
        }
      }

      const fLen = Math.hypot(sumNx, sumNy) || 1;
      regNx.push(sumNx / fLen);
      regNy.push(sumNy / fLen);
      regArea.push(sumA);
      regCount.push(tail);
      const isMajor = (tail >= 6 && sumA >= totalWallArea * 0.06) ? 1 : 0;
      regIsMajor.push(isMajor);

      if (isMajor && sumA >= totalWallArea * 0.12) {
        const lBuf = new Float32Array(tail);
        for (let q = 0; q < tail; q++) lBuf[q] = wallL[queue[q]];
        lBuf.sort();
        const med = lBuf[Math.floor(tail * 0.5)];
        // Never let a dark recessed window pocket overwrite the wall brightness baseline
        regMedianL.push(med >= 38 ? med : -1);
      } else {
        regMedianL.push(-1);
      }

      regTriStart.push(regTris.length);
      for (let q = 0; q < tail; q++) regTris.push(queue[q]);
    }
    regTriStart.push(regTris.length);

    // 2. Detect wall-to-wall corner seams (sharp dihedral edges + photogrammetry fillets)
    // isCornerSeam: 0 = none, 1 = convex/general wall corner, 2 = concave (inside) wall corner
    const cosCorner = Math.cos((35 * Math.PI) / 180);
    const isCornerSeam = new Uint8Array(topCount);

    // 2a. Direct sharp building corners ONLY between two distinct Major Wall Regions
    //     (never flags 1-mm photogrammetry ripples or recessed window jambs as wall-to-wall corners!)
    for (let t0 = 0; t0 < topCount; t0++) {
      if (!isWall[t0]) continue;
      const r0 = wallRegId[t0];
      if (r0 <= 0 || !regIsMajor[r0]) continue;
      const base = t0 * 3;
      const len = adjLen[t0];
      for (let k = 0; k < len; k++) {
        const t1 = adj[base + k];
        if (t1 <= t0 || !isWall[t1]) continue;
        const r1 = wallRegId[t1];
        if (r1 <= 0 || r1 === r0 || !regIsMajor[r1]) continue;
        const dotReg = regNx[r0] * regNx[r1] + regNy[r0] * regNy[r1];
        if (dotReg < cosCorner) {
          const dx = triCx[t1] - triCx[t0];
          const dy = triCy[t1] - triCy[t0];
          // Positive when adjacent major wall lies in front of outward normal (concave / inside corner)
          const concaveScore = dx * (regNx[r0] - regNx[r1]) + dy * (regNy[r0] - regNy[r1]);
          const mark = concaveScore > 1e-4 ? 2 : 1;
          if (mark > isCornerSeam[t0]) isCornerSeam[t0] = mark;
          if (mark > isCornerSeam[t1]) isCornerSeam[t1] = mark;
        }
      }
    }

    // 2b. Filleted / rounded photogrammetry corners bridging two Major Wall Regions
    const filletVisited = new Uint8Array(topCount);
    for (let start = 0; start < topCount; start++) {
      if (!isWall[start] || filletVisited[start]) continue;
      const r0 = wallRegId[start];
      if (r0 > 0 && regIsMajor[r0]) continue;

      let head = 0, tail = 0;
      filletVisited[start] = 1;
      queue[tail++] = start;
      const touchedRegs = new Map(); // majorRegId -> { bx, by, count, tris: [] }

      while (head < tail) {
        const cur = queue[head++];
        const base = cur * 3;
        const len = adjLen[cur];
        for (let k = 0; k < len; k++) {
          const nb = adj[base + k];
          if (!isWall[nb]) continue;
          const rNb = wallRegId[nb];
          if (rNb > 0 && regIsMajor[rNb]) {
            let rec = touchedRegs.get(rNb);
            if (!rec) {
              rec = { bx: 0, by: 0, count: 0, tris: [] };
              touchedRegs.set(rNb, rec);
            }
            rec.bx += triCx[nb];
            rec.by += triCy[nb];
            rec.count++;
            rec.tris.push(nb);
          } else if (!filletVisited[nb]) {
            filletVisited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }

      if (touchedRegs.size >= 2) {
        const regEntries = Array.from(touchedRegs.entries());
        let bestMark = 0;
        for (let i = 0; i < regEntries.length; i++) {
          const [rA, recA] = regEntries[i];
          const ax = recA.bx / recA.count, ay = recA.by / recA.count;
          for (let j = i + 1; j < regEntries.length; j++) {
            const [rB, recB] = regEntries[j];
            const dotAB = regNx[rA] * regNx[rB] + regNy[rA] * regNy[rB];
            if (dotAB < cosCorner) {
              const concaveScore = (recB.bx / recB.count - ax) * (regNx[rA] - regNx[rB]) +
                                   (recB.by / recB.count - ay) * (regNy[rA] - regNy[rB]);
              const mark = concaveScore > 1e-4 ? 2 : 1;
              if (mark > bestMark) bestMark = mark;
              for (let m = 0; m < recA.tris.length; m++) {
                const tr = recA.tris[m];
                if (mark > isCornerSeam[tr]) isCornerSeam[tr] = mark;
              }
              for (let m = 0; m < recB.tris.length; m++) {
                const tr = recB.tris[m];
                if (mark > isCornerSeam[tr]) isCornerSeam[tr] = mark;
              }
            }
          }
        }
        if (bestMark > 0) {
          for (let q = 0; q < tail; q++) {
            if (bestMark > isCornerSeam[queue[q]]) isCornerSeam[queue[q]] = bestMark;
          }
        }
      }
    }

    // 2c. Tight spatial dilation around concave (inside) corner creases for pooled AO shadows
    const isConcaveZone = new Uint8Array(topCount);
    const concaveMarginMm = Math.max(1.0, Math.min(4.5, diagXY * 0.015));
    const maxConcaveHops = topCount < 5000 ? 1 : 3;
    const seedX = new Float32Array(topCount);
    const seedY = new Float32Array(topCount);
    const hopArr = new Uint8Array(topCount);
    let cHead = 0, cTail = 0;
    for (let t = 0; t < topCount; t++) {
      if (isCornerSeam[t] === 2) {
        isConcaveZone[t] = 1;
        seedX[t] = triCx[t];
        seedY[t] = triCy[t];
        hopArr[t] = 0;
        queue[cTail++] = t;
      }
    }
    while (cHead < cTail) {
      const cur = queue[cHead++];
      const curHop = hopArr[cur];
      if (curHop >= maxConcaveHops) continue;
      const sx = seedX[cur], sy = seedY[cur];
      const base = cur * 3;
      const len = adjLen[cur];
      for (let k = 0; k < len; k++) {
        const nb = adj[base + k];
        if (!isWall[nb] || isConcaveZone[nb]) continue;
        if (Math.hypot(triCx[nb] - sx, triCy[nb] - sy) <= concaveMarginMm) {
          isConcaveZone[nb] = 1;
          seedX[nb] = sx;
          seedY[nb] = sy;
          hopArr[nb] = curHop + 1;
          queue[cTail++] = nb;
        }
      }
    }

    // 3. Mark dark candidate triangles using Photo-RGB 2-Cluster Wall K-Means + per-wall local contrast
    //    (matches Auto Photo RGB's crisp window isolation while excluding concave 2-wall inside corners)
    let kDarkL = wallLSamples[Math.floor(wallLSamples.length * 0.08)];
    let kWallL = wallLSamples[Math.min(wallLSamples.length - 1, Math.floor(wallLSamples.length * 0.78))];
    for (let it = 0; it < 6; it++) {
      let s0 = 0, n0 = 0, s1 = 0, n1 = 0;
      const mid = 0.5 * (kDarkL + kWallL);
      for (let m = 0; m < wallLSamples.length; m++) {
        if (wallLSamples[m] <= mid) { s0 += wallLSamples[m]; n0++; } else { s1 += wallLSamples[m]; n1++; }
      }
      if (n0 > 0) kDarkL = s0 / n0;
      if (n1 > 0) kWallL = s1 / n1;
    }
    const hasBimodalSplit = (kWallL - kDarkL) >= Math.max(10, darkDeltaL * 1.15);
    const kMidL = hasBimodalSplit ? Math.min(kWallL - darkDeltaL * 0.85, 0.5 * (kDarkL + kWallL)) : -1;

    const candidate = new Uint8Array(topCount);
    let candCount = 0;
    for (let t = 0; t < topCount; t++) {
      if (!isWall[t] || isConcaveZone[t]) continue;
      const r = wallRegId[t];
      const refL = (r > 0 && regMedianL[r] >= 0) ? regMedianL[r] : wallMedianL;
      const L = wallL[t];
      const isLocalDark = (L < refL - darkDeltaL) || (L < 34 && refL > 44);
      const isPhotoRgbDark = hasBimodalSplit && L <= kMidL && L < refL - darkDeltaL * 0.7;
      if (isLocalDark || isPhotoRgbDark) {
        candidate[t] = 1;
        candCount++;
      }
    }
    if (candCount === 0) return out;

    // 4. Group coplanar dark candidate patches, reject corner-hugging & non-rectangular blobs,
    //    and optionally snap accepted windows to crisp wall-plane (u, z) rectangles
    const visited = new Uint8Array(topCount);
    const inPatchStamp = new Int32Array(topCount);
    let patchStamp = 0;
    const minPatchTris = topCount < 2000 ? 2 : 3;
    const maxPatchArea = totalWallArea * 0.32;
    const cosCandStep = Math.cos((45 * Math.PI) / 180);
    const cosCandPatch = Math.cos((45 * Math.PI) / 180);
    const minRectFill = sens === 'low' ? 0.45 : (sens === 'high' ? 0.28 : 0.36);
    const maxAspect = sens === 'low' ? 3.5 : (sens === 'high' ? 5.2 : 4.2);
    const minAspect = sens === 'low' ? 0.26 : (sens === 'high' ? 0.16 : 0.20);

    const HIST_BINS = 16;
    const histU = new Float32Array(HIST_BINS);
    const histZ = new Float32Array(HIST_BINS);

    for (let start = 0; start < topCount; start++) {
      if (!candidate[start] || visited[start]) continue;
      patchStamp++;
      let head = 0, tail = 0;
      let patchArea = 0;
      let sumHnx = 0, sumHny = 0;
      visited[start] = 1;
      inPatchStamp[start] = patchStamp;
      queue[tail++] = start;

      while (head < tail) {
        const cur = queue[head++];
        const a = triAreas[cur];
        patchArea += a;
        sumHnx += triHnx[cur] * a;
        sumHny += triHny[cur] * a;
        const mLen = Math.hypot(sumHnx, sumHny) || 1;
        const mNx = sumHnx / mLen;
        const mNy = sumHny / mLen;

        const base = cur * 3;
        const len = adjLen[cur];
        for (let k = 0; k < len; k++) {
          const nb = adj[base + k];
          if (!candidate[nb] || visited[nb]) continue;
          const dotStep = triHnx[cur] * triHnx[nb] + triHny[cur] * triHny[nb];
          if (dotStep < cosCandStep) continue;
          const dotPatch = triHnx[nb] * mNx + triHny[nb] * mNy;
          if (dotPatch < cosCandPatch) continue;
          visited[nb] = 1;
          inPatchStamp[nb] = patchStamp;
          queue[tail++] = nb;
        }
      }

      if (tail < minPatchTris || patchArea > maxPatchArea || patchArea < 1e-8) continue;

      // 4a. Normal coherence check: reject patches wrapping around 90-deg two-wall corners (~0.707)
      const rLen = Math.hypot(sumHnx, sumHny);
      const coherence = rLen / patchArea;
      if (coherence < 0.78 || rLen < 1e-8) continue;
      const pnx = sumHnx / rLen;
      const pny = sumHny / rLen;

      // 4b. Corner-hugging boundary check: reject shadow bands abutting Major-Wall-to-Major-Wall corners
      //     (never rejects recessed window jambs, which are small non-major regions!)
      let totalBndEdges = 0;
      let cornerBndEdges = 0;
      let concaveBndEdges = 0;
      for (let q = 0; q < tail; q++) {
        const cur = queue[q];
        const base = cur * 3;
        const len = adjLen[cur];
        for (let k = 0; k < len; k++) {
          const nb = adj[base + k];
          if (inPatchStamp[nb] === patchStamp) continue;
          totalBndEdges++;
          const rNb = wallRegId[nb];
          if (isCornerSeam[nb] === 2 || isConcaveZone[nb]) {
            concaveBndEdges++;
            cornerBndEdges++;
          } else if (isCornerSeam[nb] === 1 || (rNb > 0 && regIsMajor[rNb] && (regNx[rNb] * pnx + regNy[rNb] * pny) < cosCorner)) {
            cornerBndEdges++;
          }
        }
      }
      if (totalBndEdges > 0) {
        if (concaveBndEdges / totalBndEdges >= 0.10) continue;
        if (cornerBndEdges / totalBndEdges >= 0.22) continue;
      }

      // 4c. Project patch onto wall's local 2D (u, z) coordinate frame
      const ux = -pny;
      const uy = pnx;
      let uMin = Infinity, uMax = -Infinity;
      let zMin = Infinity, zMax = -Infinity;
      let projArea = 0;
      const regAreaVotes = new Map();

      for (let q = 0; q < tail; q++) {
        const t = queue[q];
        const ia = idx[t * 3] * 3;
        const ib = idx[t * 3 + 1] * 3;
        const ic = idx[t * 3 + 2] * 3;
        const ua = pos[ia] * ux + pos[ia + 1] * uy, za = pos[ia + 2];
        const ub = pos[ib] * ux + pos[ib + 1] * uy, zb = pos[ib + 2];
        const uc = pos[ic] * ux + pos[ic + 1] * uy, zc = pos[ic + 2];
        if (ua < uMin) uMin = ua; if (ua > uMax) uMax = ua;
        if (ub < uMin) uMin = ub; if (ub > uMax) uMax = ub;
        if (uc < uMin) uMin = uc; if (uc > uMax) uMax = uc;
        if (za < zMin) zMin = za; if (za > zMax) zMax = za;
        if (zb < zMin) zMin = zb; if (zb > zMax) zMax = zb;
        if (zc < zMin) zMin = zc; if (zc > zMax) zMax = zc;
        projArea += 0.5 * Math.abs((ub - ua) * (zc - za) - (uc - ua) * (zb - za));
        const r = wallRegId[t];
        if (r > 0) regAreaVotes.set(r, (regAreaVotes.get(r) || 0) + triAreas[t]);
      }

      const w = uMax - uMin;
      const h = zMax - zMin;
      const bboxArea = w * h;
      if (w < 1e-4 || h < 1e-4 || bboxArea < 1e-8) continue;

      const rectFill = Math.min(1, projArea / bboxArea);
      const aspect = h / w;

      if (rectWindows) {
        if (rectFill < minRectFill || aspect > maxAspect || aspect < minAspect) continue;

        // 4d. Fit crisp axis-aligned (u, z) rectangle, trimming ragged photogrammetry tendrils
        let u0 = uMin, u1 = uMax, z0 = zMin, z1 = zMax;
        if (rectFill < 0.90) {
          histU.fill(0);
          histZ.fill(0);
          for (let q = 0; q < tail; q++) {
            const t = queue[q];
            const cu = triCx[t] * ux + triCy[t] * uy;
            const cz = triCz[t];
            const bu = Math.max(0, Math.min(HIST_BINS - 1, Math.floor(((cu - uMin) / w) * HIST_BINS)));
            const bz = Math.max(0, Math.min(HIST_BINS - 1, Math.floor(((cz - zMin) / h) * HIST_BINS)));
            histU[bu] += triAreas[t];
            histZ[bz] += triAreas[t];
          }
          let peakU = 0, peakZ = 0;
          for (let b = 0; b < HIST_BINS; b++) {
            if (histU[b] > peakU) peakU = histU[b];
            if (histZ[b] > peakZ) peakZ = histZ[b];
          }
          const cutU = peakU * 0.25;
          const cutZ = peakZ * 0.25;
          let loU = 0, hiU = HIST_BINS - 1;
          while (loU < hiU && histU[loU] < cutU) loU++;
          while (hiU > loU && histU[hiU] < cutU) hiU--;
          let loZ = 0, hiZ = HIST_BINS - 1;
          while (loZ < hiZ && histZ[loZ] < cutZ) loZ++;
          while (hiZ > loZ && histZ[hiZ] < cutZ) hiZ--;

          const candU0 = uMin + (loU / HIST_BINS) * w;
          const candU1 = uMin + ((hiU + 1) / HIST_BINS) * w;
          const candZ0 = zMin + (loZ / HIST_BINS) * h;
          const candZ1 = zMin + ((hiZ + 1) / HIST_BINS) * h;
          if ((candU1 - candU0) >= w * 0.30 && (candZ1 - candZ0) >= h * 0.30) {
            u0 = candU0; u1 = candU1; z0 = candZ0; z1 = candZ1;
          }
        }

        // Dominant wall region for clean rectangular fill on the same wall plane
        let domReg = 0, domArea = 0;
        for (const [r, a] of regAreaVotes.entries()) {
          if (a > domArea) { domArea = a; domReg = r; }
        }

        // Always mark patch's own triangles inside the fitted rectangle (covers recessed glass regions),
        // then fill any inner glare/mullion gaps on the dominant coplanar wall region
        for (let q = 0; q < tail; q++) {
          const t = queue[q];
          const cu = triCx[t] * ux + triCy[t] * uy;
          const cz = triCz[t];
          if (cu >= u0 && cu <= u1 && cz >= z0 && cz <= z1) {
            out[t] = 1;
          }
        }
        if (domReg > 0 && regCount[domReg] >= tail) {
          const rStart = regTriStart[domReg];
          const rEnd = regTriStart[domReg + 1];
          for (let ri = rStart; ri < rEnd; ri++) {
            const t = regTris[ri];
            if (isCornerSeam[t] > 0 || isConcaveZone[t]) continue;
            const cu = triCx[t] * ux + triCy[t] * uy;
            const cz = triCz[t];
            if (cu >= u0 && cu <= u1 && cz >= z0 && cz <= z1) {
              out[t] = 1;
            }
          }
        }
      } else {
        for (let q = 0; q < tail; q++) {
          out[queue[q]] = 1;
        }
      }
    }

    return out;
  },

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
    } else if (mode === 'hybrid_arch') {
      // Hybrid Architectural Mode (Issue #429):
      // Combines shadow-immune Surface Angle Rules for Walls (Slot 0, matching plinth/skirt), Roofs (Slot 1),
      // & Ground/Doors (Slot 3) with Photo-RGB Bimodal CIELAB K-Means Window Detection (Slot 2)!
      const flatMaxDeg = Math.max(5, Math.min(45, Number(opts.flatMaxDeg ?? 20)));
      const wallMinDeg = Math.max(flatMaxDeg + 5, Math.min(85, Number(opts.wallMinDeg ?? 65)));
      const cosFlat = Math.cos((flatMaxDeg * Math.PI) / 180);
      const cosWall = Math.cos((wallMinDeg * Math.PI) / 180);
      const archRole = solidMesh.triArchRole && solidMesh.triArchRole.length >= topCount ? solidMesh.triArchRole : null;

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
        if (archRole) {
          const r = archRole[t];
          if (r === 1) { slotIds[t] = 0; continue; } // Walls (Slot 0 -> matches plinth/skirt)
          if (r === 2) { slotIds[t] = 1; continue; } // Roofs (Slot 1)
          if (r === 3) { slotIds[t] = 2; continue; } // Windows (Slot 2)
          if (r === 4) { slotIds[t] = 3; continue; } // Doors (Slot 3)
          slotIds[t] = 3; continue;                  // Ground
        }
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

        if (absNz <= cosWall) {
          slotIds[t] = 0; // Vertical walls (Slot 0 -> matches plinth/skirt cleanly!)
        } else if (absNz >= cosFlat && normZ <= 0.16) {
          slotIds[t] = 3; // Low flat ground / porch floor
        } else {
          slotIds[t] = 1; // Slanted & high flat roofs (100% uniform across sunlit glare & shadows!)
        }
      }

      // Overlay crisp Photo-RGB bimodal wall windows on non-CAD scans
      if (!archRole) {
        const winMask = this.detectWallWindows(solidMesh, {
          wallMinDeg,
          sensitivity: opts.windowSensitivity || 'med',
          rectWindows: opts.windowRectSnap !== false
        });
        for (let t = 0; t < topCount; t++) {
          if (winMask[t] === 1) slotIds[t] = 2;
        }
      }

      // Auto-sample clean representative architectural swatches directly from scan colors
      if (!opts.preservePalette && solidMesh.triColors) {
        const pickSlotColor = (targetSlot, percentile, fallbackHex) => {
          const rs = [], gs = [], bs = [];
          const stride = Math.max(1, Math.floor(topCount / 4000));
          for (let t = 0; t < topCount; t += stride) {
            if (slotIds[t] !== targetSlot) continue;
            rs.push(solidMesh.triColors[t * 3]);
            gs.push(solidMesh.triColors[t * 3 + 1]);
            bs.push(solidMesh.triColors[t * 3 + 2]);
          }
          if (rs.length < 3) return fallbackHex;
          rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
          const idxP = Math.min(rs.length - 1, Math.floor(rs.length * percentile));
          return this.rgbToHex(rs[idxP], gs[idxP], bs[idxP]);
        };
        palette = [
          pickSlotColor(0, 0.72, '#DCE2E8'), // Slot 1: Walls (72nd pct bright siding -> clean plinth/skirt!)
          pickSlotColor(1, 0.35, '#2C3A4A'), // Slot 2: Roof (35th pct ignores sunlit glare!)
          pickSlotColor(2, 0.35, '#18222F'), // Slot 3: Windows (dark glass)
          pickSlotColor(3, 0.50, '#7C4A2D')  // Slot 4: Doors / Ground accent
        ];
      }
    } else if (mode === 'surface_angle') {
      // User-configurable Surface Angle Rules: Vertical (Walls) / Horizontal (Flat) / Slanted (Roofs)
      const rules = opts.surfaceSlots || {};
      const vSlot = Math.max(0, Math.min(3, Number(rules.vertical ?? 0) | 0));
      const hSlot = Math.max(0, Math.min(3, Number(rules.horizontal ?? 1) | 0));
      const sSlot = Math.max(0, Math.min(3, Number(rules.slanted ?? 2) | 0));
      const highFlatRaw = Number(rules.highFlat ?? -1);
      const highFlatSlot = (Number.isFinite(highFlatRaw) && highFlatRaw >= 0 && highFlatRaw <= 3) ? (highFlatRaw | 0) : -1;
      const flatMaxDeg = Math.max(5, Math.min(45, Number(opts.flatMaxDeg ?? 20)));
      const wallMinDeg = Math.max(flatMaxDeg + 5, Math.min(85, Number(opts.wallMinDeg ?? 65)));
      const cosFlat = Math.cos((flatMaxDeg * Math.PI) / 180);
      const cosWall = Math.cos((wallMinDeg * Math.PI) / 180);
      const archRole = solidMesh.triArchRole && solidMesh.triArchRole.length >= topCount ? solidMesh.triArchRole : null;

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

        if (archRole) {
          const r = archRole[t];
          if (r === 1 || r === 3 || r === 4) {
            slotIds[t] = vSlot; // WallSurface (Windows/Doors overlaid cleanly below)
            continue;
          } else if (r === 2) {
            if (absNz >= cosFlat) {
              const normZ = ((az + bz + cz) / 3 - minZ) / span;
              slotIds[t] = (highFlatSlot >= 0 && normZ > 0.35) ? highFlatSlot : hSlot;
            } else {
              slotIds[t] = sSlot;
            }
            continue;
          }
        }

        if (absNz <= cosWall) {
          slotIds[t] = vSlot; // Vertical surfaces (walls / facades)
        } else if (absNz >= cosFlat) {
          const normZ = ((az + bz + cz) / 3 - minZ) / span;
          slotIds[t] = (highFlatSlot >= 0 && normZ > 0.35) ? highFlatSlot : hSlot; // Horizontal surfaces
        } else {
          slotIds[t] = sSlot; // Slanted surfaces (pitched roofs / slopes)
        }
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

    // Optional spatial majority cleanup on top surface triangles (skip on CAD semantic & hybrid_arch meshes to keep crisp windows/doors)
    const archRoleAll = solidMesh.triArchRole && solidMesh.triArchRole.length >= topCount ? solidMesh.triArchRole : null;
    if (smoothPasses > 0 && topCount >= 6 && !archRoleAll && mode !== 'hybrid_arch') {
      this._smoothTopSlotIslands(solidMesh.indices, slotIds, topCount, smoothPasses);
    }

    // Optional Automatic Window & Door Detection overlay
    const winSlotRaw = Number(opts.windowSlot ?? -1);
    const doorSlotRaw = Number(opts.doorSlot ?? -2); // -2 = Same as Auto Windows, -1 = Off, 0..3 = Explicit Slot
    const effWinSlot = (Number.isFinite(winSlotRaw) && winSlotRaw >= 0 && winSlotRaw <= 3) ? (winSlotRaw | 0) : -1;
    const effDoorSlot = doorSlotRaw === -2
      ? effWinSlot
      : ((Number.isFinite(doorSlotRaw) && doorSlotRaw >= 0 && doorSlotRaw <= 3) ? (doorSlotRaw | 0) : -1);

    if (mode !== 'hybrid_arch') {
      if (archRoleAll) {
        // Exact CAD semantic mapping: zero bleed onto walls or jambs
        for (let t = 0; t < topCount; t++) {
          if (archRoleAll[t] === 3 && effWinSlot >= 0) slotIds[t] = effWinSlot;
          else if (archRoleAll[t] === 4 && effDoorSlot >= 0) slotIds[t] = effDoorSlot;
        }
      } else if (effWinSlot >= 0) {
        const winMask = this.detectWallWindows(solidMesh, {
          wallMinDeg: opts.wallMinDeg ?? 65,
          sensitivity: opts.windowSensitivity || 'med',
          rectWindows: opts.windowRectSnap !== false
        });
        for (let t = 0; t < topCount; t++) {
          if (winMask[t] === 1) slotIds[t] = effWinSlot;
        }
      }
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

  /**
   * Compute live architectural scale ratio (1:N), real-world dimensions (m & ft),
   * nearest standard scale, and build-plate fit status (Issue #435).
   */
  getCurrentScaleInfo(solidMeshOverride = null, scaleTfOverride = null, optsOverride = null) {
    const mesh = solidMeshOverride || this._solidMesh;
    const tf = scaleTfOverride || this._lastScaleTransform;
    if (!mesh || !mesh.dimensionsMm || !tf || !tf.scaleX || !tf.scaleY) return null;
    const opts = optsOverride || this._readUiOptions();
    const unitKey = opts.sourceUnit || this._sourceUnit || 'm';
    const unitMeters = this.SOURCE_UNIT_METERS[unitKey] || 1.0;
    const avgScale = (tf.scaleX + tf.scaleY) * 0.5;
    if (!(avgScale > 1e-9)) return null;

    const scaleDenom = (1000 * unitMeters) / avgScale;
    const dims = mesh.dimensionsMm;
    const baseMm = Number.isFinite(opts.baseThicknessMm) ? opts.baseThicknessMm : 4.0;
    const realX = (dims.x / tf.scaleX) * unitMeters;
    const realY = (dims.y / tf.scaleY) * unitMeters;
    const realZ = (Math.max(0, dims.z - baseMm) / (tf.scaleZ || avgScale)) * unitMeters;

    let nearestStandard = this.STANDARD_SCALES[0];
    let bestRelErr = Infinity;
    for (let i = 0; i < this.STANDARD_SCALES.length; i++) {
      const st = this.STANDARD_SCALES[i];
      const rel = Math.abs(scaleDenom - st.denom) / st.denom;
      if (rel < bestRelErr) { bestRelErr = rel; nearestStandard = st; }
    }
    const isExactStandard = bestRelErr <= 0.015;
    const nearInt = Math.abs(scaleDenom - Math.round(scaleDenom)) <= 0.08;
    const scaleTag = nearInt ? `1:${Math.round(scaleDenom)}` : `1:${scaleDenom.toFixed(1)}`;
    const fileSlug = `1to${Math.max(1, Math.round(scaleDenom))}`;
    const maxPrintXY = Math.max(dims.x, dims.y);

    return {
      scaleDenom,
      scaleTag,
      fileSlug,
      sourceUnit: unitKey,
      unitMeters,
      realDimensionsM: { x: realX, y: realY, z: realZ },
      realDimensionsFt: { x: realX * 3.28084, y: realY * 3.28084, z: realZ * 3.28084 },
      nearestStandard,
      isExactStandard,
      zExaggeration: Number(opts.zExaggeration) || 1.0,
      lockAspect: opts.lockAspect !== false,
      fitsBed250: dims.x <= 250.5 && dims.y <= 250.5,
      maxPrintXY,
      summaryText: `${scaleTag} Architectural Scale Model (Real: ${realX.toFixed(1)} x ${realY.toFixed(1)} x ${realZ.toFixed(1)} m / ${(realX * 3.28084).toFixed(1)} x ${(realY * 3.28084).toFixed(1)} ft) — Generated by Aalaapi Sky`
    };
  },

  /**
   * Pick the largest (most detailed) standard architectural/hobby scale that fits within bedMm (Issue #435).
   */
  pickBestFitStandardScale(bedMm = 220, solidMeshOverride = null, scaleTfOverride = null, optsOverride = null) {
    const info = this.getCurrentScaleInfo(solidMeshOverride, scaleTfOverride, optsOverride);
    if (!info) return 100;
    const maxRealMm = Math.max(info.realDimensionsM.x, info.realDimensionsM.y) * 1000;
    if (!(maxRealMm > 1)) return 100;
    for (let i = 0; i < this.STANDARD_SCALES.length; i++) {
      const denom = this.STANDARD_SCALES[i].denom;
      if (maxRealMm / denom <= bedMm + 0.5) return denom;
    }
    return Math.ceil((maxRealMm / bedMm) / 50) * 50;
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
    if (options.scaleSummary) {
      batch.push(`  <metadata name="Description">${this._escapeXml(options.scaleSummary)}</metadata>\n`);
    }
    batch.push('  <resources>\n');
    const safeNames = Array.isArray(options.slotNames) && options.slotNames.length === 4
      ? options.slotNames
      : (Array.isArray(palette) && palette.length === 4 ? palette.map(h => this.getColorName(h)) : this.DEFAULT_PALETTE.map(h => this.getColorName(h)));
    batch.push('    <basematerials id="2">\n');
    for (let k = 0; k < 4; k++) {
      const slotName = this._escapeXml(`Slot ${k + 1} - ${safeNames[k] || 'Filament'}`);
      batch.push(`      <base name="${slotName}" displaycolor="${safePalette[k]}" />\n`);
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

    const safeNames = Array.isArray(options.slotNames) && options.slotNames.length === 4
      ? options.slotNames
      : hexList.map(h => this.getColorName(h));
    const projectSettingsJson = JSON.stringify({
      filament_colour: hexList,
      default_filament_colour: hexList,
      filament_type: ['PLA', 'PLA', 'PLA', 'PLA'],
      filament_vendor: ['Generic', 'Generic', 'Generic', 'Generic'],
      filament_settings_id: [
        `Generic PLA - ${safeNames[0]} @Slot1`,
        `Generic PLA - ${safeNames[1]} @Slot2`,
        `Generic PLA - ${safeNames[2]} @Slot3`,
        `Generic PLA - ${safeNames[3]} @Slot4`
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
      ...(options.scaleSummary ? [options.scaleSummary] : []),
      'Import all 4 STL files together as a single multi-part object in your slicer:',
      ''
    ];
    for (let k = 0; k < 4; k++) {
      const stlBytes = this.buildBinaryStlForSlot(solidMesh, slotIds, k);
      const hex = (palette && palette[k]) || this.DEFAULT_PALETTE[k];
      const colorName = (Array.isArray(options.slotNames) && options.slotNames[k]) || this.getColorName(hex);
      const safeColor = String(colorName).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '') || `Color${k + 1}`;
      const fname = `${baseName}_slot${k + 1}_${safeColor}_${hex.replace('#', '')}.stl`;
      zip.file(fname, stlBytes);
      legendLines.push(`Slot ${k + 1}: ${colorName} (${hex}) -> ${fname}`);
    }
    zip.file('filament_palette.txt', legendLines.join('\n') + '\n');

    return zip.generateAsync({
      type: options.outputType || 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
  },

  // ---------------------------------------------------------------------------
  // 7b. Blender-Ready Semantic CAD .GLB & OGC CityJSON 2.0 Exporters (Issue #428)
  // ---------------------------------------------------------------------------

  /**
   * Exports the current solid/CAD model as a standards-compliant glTF 2.0 binary (.glb)
   * split into up to 5 separate named Blender objects & PBR materials:
   *   Building_Walls, Building_Roofs, Building_Windows, Building_Doors, Building_Base.
   * Uses Y-up meters (rigid +1 det transform (x, z, -y) * scale) and flat-shaded face normals
   * so stock Blender imports crisp architectural edges with zero plugins.
   */
  exportToSemanticGlb(solidMesh, slotIds, palette, options = {}) {
    if (!solidMesh || !solidMesh.positions || !solidMesh.indices) {
      throw new Error('No 3D mesh available for .GLB export.');
    }
    const pos = solidMesh.positions;
    const idx = solidMesh.indices;
    const triCount = Math.floor(idx.length / 3);
    const topCount = Math.min(triCount, solidMesh.topTriCount || triCount);
    const archRole = solidMesh.triArchRole && solidMesh.triArchRole.length === triCount ? solidMesh.triArchRole : null;
    const triRole = solidMesh.triRole && solidMesh.triRole.length === triCount ? solidMesh.triRole : null;
    const scale = Number.isFinite(Number(options.unitScale)) ? Number(options.unitScale) : 0.001; // mm -> meters

    const GROUP_DEFS = [
      { key: 1, name: 'Building_Walls', matName: 'Mat_Building_Walls', roughness: 0.85, metallic: 0.0, fallbackHex: '#E5E7EB' },
      { key: 2, name: 'Building_Roofs', matName: 'Mat_Building_Roofs', roughness: 0.82, metallic: 0.0, fallbackHex: '#334155' },
      { key: 3, name: 'Building_Windows', matName: 'Mat_Building_Windows', roughness: 0.15, metallic: 0.18, fallbackHex: '#1E293B' },
      { key: 4, name: 'Building_Doors', matName: 'Mat_Building_Doors', roughness: 0.55, metallic: 0.05, fallbackHex: '#7C2D12' },
      { key: 0, name: 'Building_Base', matName: 'Mat_Building_Base', roughness: 0.90, metallic: 0.0, fallbackHex: '#475569' }
    ];
    const keyToGroup = { 1: 0, 2: 1, 3: 2, 4: 3, 0: 4 };
    const groupTris = [[], [], [], [], []];
    const groupSlotHist = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];

    for (let t = 0; t < triCount; t++) {
      let gKey = 1;
      if (archRole) {
        gKey = archRole[t];
      } else if (t >= topCount || (triRole && triRole[t] > 0)) {
        gKey = 0; // Base / skirt
      } else {
        const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
        const nx = (pos[ib + 1] - pos[ia + 1]) * (pos[ic + 2] - pos[ia + 2]) - (pos[ib + 2] - pos[ia + 2]) * (pos[ic + 1] - pos[ia + 1]);
        const ny = (pos[ib + 2] - pos[ia + 2]) * (pos[ic] - pos[ia]) - (pos[ib] - pos[ia]) * (pos[ic + 2] - pos[ia + 2]);
        const nz = (pos[ib] - pos[ia]) * (pos[ic + 1] - pos[ia + 1]) - (pos[ib + 1] - pos[ia + 1]) * (pos[ic] - pos[ia]);
        const len = Math.hypot(nx, ny, nz) || 1;
        gKey = Math.abs(nz / len) >= 0.55 ? 2 : 1;
      }
      const gi = keyToGroup[gKey] !== undefined ? keyToGroup[gKey] : 0;
      groupTris[gi].push(t);
      if (slotIds && t < slotIds.length) {
        groupSlotHist[gi][slotIds[t] & 3]++;
      }
    }

    const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

    const gltf = {
      asset: { version: '2.0', generator: 'Aalaapi Sky Architectural CAD Builder' },
      scene: 0,
      scenes: [{ name: String(options.modelName || 'Building_CAD'), nodes: [] }],
      nodes: [],
      meshes: [],
      materials: [],
      accessors: [],
      bufferViews: [],
      buffers: []
    };

    const binChunks = [];
    let byteOffset = 0;

    for (let gi = 0; gi < GROUP_DEFS.length; gi++) {
      const tris = groupTris[gi];
      if (tris.length === 0) continue;
      const def = GROUP_DEFS[gi];

      // Determine dominant PBR base color from filament slot or scan color
      let hex = def.fallbackHex;
      if (Array.isArray(palette) && palette.length === 4 && slotIds) {
        let bestS = 0, bestC = -1;
        for (let k = 0; k < 4; k++) {
          if (groupSlotHist[gi][k] > bestC) { bestC = groupSlotHist[gi][k]; bestS = k; }
        }
        if (bestC > 0 && palette[bestS]) hex = palette[bestS];
      }
      const rgb = this.hexToRgb(hex);

      const vCount = tris.length * 3;
      const posArr = new Float32Array(vCount * 3);
      const normArr = new Float32Array(vCount * 3);
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      for (let ti = 0; ti < tris.length; ti++) {
        const t = tris[ti];
        const ia = idx[t * 3] * 3, ib = idx[t * 3 + 1] * 3, ic = idx[t * 3 + 2] * 3;
        // Convert Z-up mm (x, y, z) -> Y-up glTF meters (x, z, -y) * scale (det = +1)
        const ax = pos[ia] * scale, ay = pos[ia + 2] * scale, az = -pos[ia + 1] * scale;
        const bx = pos[ib] * scale, by = pos[ib + 2] * scale, bz = -pos[ib + 1] * scale;
        const cx = pos[ic] * scale, cy = pos[ic + 2] * scale, cz = -pos[ic + 1] * scale;

        let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;

        const off = ti * 9;
        posArr[off] = ax; posArr[off + 1] = ay; posArr[off + 2] = az;
        posArr[off + 3] = bx; posArr[off + 4] = by; posArr[off + 5] = bz;
        posArr[off + 6] = cx; posArr[off + 7] = cy; posArr[off + 8] = cz;

        normArr[off] = nx; normArr[off + 1] = ny; normArr[off + 2] = nz;
        normArr[off + 3] = nx; normArr[off + 4] = ny; normArr[off + 5] = nz;
        normArr[off + 6] = nx; normArr[off + 7] = ny; normArr[off + 8] = nz;

        const xs = [ax, bx, cx], ys = [ay, by, cy], zs = [az, bz, cz];
        for (let k = 0; k < 3; k++) {
          if (xs[k] < minX) minX = xs[k]; if (xs[k] > maxX) maxX = xs[k];
          if (ys[k] < minY) minY = ys[k]; if (ys[k] > maxY) maxY = ys[k];
          if (zs[k] < minZ) minZ = zs[k]; if (zs[k] > maxZ) maxZ = zs[k];
        }
      }

      const posBytes = new Uint8Array(posArr.buffer);
      const normBytes = new Uint8Array(normArr.buffer);
      const posBvIdx = gltf.bufferViews.length;
      gltf.bufferViews.push({ buffer: 0, byteOffset, byteLength: posBytes.byteLength, target: 34962 });
      binChunks.push(posBytes);
      byteOffset += posBytes.byteLength;

      const normBvIdx = gltf.bufferViews.length;
      gltf.bufferViews.push({ buffer: 0, byteOffset, byteLength: normBytes.byteLength, target: 34962 });
      binChunks.push(normBytes);
      byteOffset += normBytes.byteLength;

      const posAccIdx = gltf.accessors.length;
      gltf.accessors.push({
        bufferView: posBvIdx,
        componentType: 5126,
        count: vCount,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ]
      });
      const normAccIdx = gltf.accessors.length;
      gltf.accessors.push({
        bufferView: normBvIdx,
        componentType: 5126,
        count: vCount,
        type: 'VEC3'
      });

      const matIdx = gltf.materials.length;
      gltf.materials.push({
        name: def.matName,
        pbrMetallicRoughness: {
          baseColorFactor: [srgbToLin(rgb[0]), srgbToLin(rgb[1]), srgbToLin(rgb[2]), 1.0],
          metallicFactor: def.metallic,
          roughnessFactor: def.roughness
        }
      });

      const meshIdx = gltf.meshes.length;
      gltf.meshes.push({
        name: def.name,
        primitives: [{
          attributes: { POSITION: posAccIdx, NORMAL: normAccIdx },
          material: matIdx,
          mode: 4
        }]
      });

      const nodeIdx = gltf.nodes.length;
      gltf.nodes.push({ name: def.name, mesh: meshIdx });
      gltf.scenes[0].nodes.push(nodeIdx);
    }

    const binPad = (4 - (byteOffset % 4)) % 4;
    const binTotalLen = byteOffset + binPad;
    gltf.buffers.push({ byteLength: binTotalLen });

    const jsonStr = JSON.stringify(gltf);
    const jsonEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    const rawJsonBytes = jsonEncoder ? jsonEncoder.encode(jsonStr) : new Uint8Array(Buffer.from(jsonStr, 'utf8'));
    const jsonPad = (4 - (rawJsonBytes.byteLength % 4)) % 4;
    const jsonChunkLen = rawJsonBytes.byteLength + jsonPad;

    const totalBytes = 12 + 8 + jsonChunkLen + 8 + binTotalLen;
    const out = new Uint8Array(totalBytes);
    const dv = new DataView(out.buffer);

    // GLB Header
    dv.setUint32(0, 0x46546C67, true); // 'glTF'
    dv.setUint32(4, 2, true);          // version 2
    dv.setUint32(8, totalBytes, true);

    // Chunk 0: JSON
    let cursor = 12;
    dv.setUint32(cursor, jsonChunkLen, true); cursor += 4;
    dv.setUint32(cursor, 0x4E4F534A, true); cursor += 4; // 'JSON'
    out.set(rawJsonBytes, cursor); cursor += rawJsonBytes.byteLength;
    for (let p = 0; p < jsonPad; p++) out[cursor++] = 0x20; // space padding

    // Chunk 1: BIN
    dv.setUint32(cursor, binTotalLen, true); cursor += 4;
    dv.setUint32(cursor, 0x004E4942, true); cursor += 4; // 'BIN\0'
    for (let c = 0; c < binChunks.length; c++) {
      out.set(binChunks[c], cursor);
      cursor += binChunks[c].byteLength;
    }

    if (options.outputType === 'blob' && typeof Blob !== 'undefined') {
      return new Blob([out], { type: 'model/gltf-binary' });
    }
    return out;
  },

  /**
   * Exports the current solid/CAD model as an OGC CityJSON 2.0 (.city.json) document
   * with a watertight Building Solid (lod "3.0" or "2.0") and semantic surfaces:
   *   GroundSurface, WallSurface, RoofSurface, Window, Door.
   * Preserves UTM georeferencing metadata when available.
   */
  exportToCityJson(solidMesh, options = {}) {
    if (!solidMesh || !solidMesh.positions || !solidMesh.indices) {
      throw new Error('No 3D mesh available for CityJSON 2.0 export.');
    }
    const pos = solidMesh.positions;
    const idx = solidMesh.indices;
    const vCount = Math.floor(pos.length / 3);
    const triCount = Math.floor(idx.length / 3);
    const topCount = Math.min(triCount, solidMesh.topTriCount || triCount);
    const archRole = solidMesh.triArchRole && solidMesh.triArchRole.length === triCount ? solidMesh.triArchRole : null;
    const triRole = solidMesh.triRole && solidMesh.triRole.length === triCount ? solidMesh.triRole : null;

    // Optional UTM / real-world meter georeferencing from loaded ODM GLB
    const georef = options.georef ||
      (typeof DigitalTwin !== 'undefined' && DigitalTwin._nodeOdmGlbBasePose && DigitalTwin._nodeOdmGlbBasePose.georef) || null;
    const tf = options.scaleTransform || this._lastScaleTransform || null;
    const useRealMeters = Boolean(tf && tf.scaleX > 1e-6 && tf.scaleY > 1e-6 && tf.scaleZ > 1e-6 && georef);
    const txBase = (useRealMeters && Number.isFinite(georef.utmEasting)) ? georef.utmEasting : 0;
    const tyBase = (useRealMeters && Number.isFinite(georef.utmNorthing)) ? georef.utmNorthing : 0;
    const tzBase = (useRealMeters && Number.isFinite(georef.baseAltM)) ? georef.baseAltM : 0;

    // Map each vertex into meters (either real-world georeferenced or local scale-model meters)
    const worldCoords = new Float64Array(vCount * 3);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = 0; i < vCount; i++) {
      let wx, wy, wz;
      if (useRealMeters) {
        wx = txBase + (pos[i * 3] / tf.scaleX) + tf.cx;
        wy = tyBase + (pos[i * 3 + 1] / tf.scaleY) + tf.cy;
        wz = tzBase + (pos[i * 3 + 2] / tf.scaleZ) + tf.minZ;
      } else {
        wx = pos[i * 3] * 0.001;
        wy = pos[i * 3 + 1] * 0.001;
        wz = pos[i * 3 + 2] * 0.001;
      }
      worldCoords[i * 3] = wx;
      worldCoords[i * 3 + 1] = wy;
      worldCoords[i * 3 + 2] = wz;
      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
      if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
    }

    // CityJSON 2.0 quantized integer vertices (0.0001 m = 0.1 mm resolution)
    const qScale = 0.0001;
    const invQ = 1 / qScale;
    const vertices = new Array(vCount);
    for (let i = 0; i < vCount; i++) {
      vertices[i] = [
        Math.round((worldCoords[i * 3] - minX) * invQ),
        Math.round((worldCoords[i * 3 + 1] - minY) * invQ),
        Math.round((worldCoords[i * 3 + 2] - minZ) * invQ)
      ];
    }

    const TYPE_BY_ROLE = ['GroundSurface', 'WallSurface', 'RoofSurface', 'Window', 'Door'];
    const roleToSurfIdx = new Map();
    const surfaces = [];
    const getSurfaceIdx = (role) => {
      const r = (role >= 0 && role <= 4) ? role : 1;
      let si = roleToSurfIdx.get(r);
      if (si === undefined) {
        si = surfaces.length;
        surfaces.push({ type: TYPE_BY_ROLE[r] });
        roleToSurfIdx.set(r, si);
      }
      return si;
    };

    const shellFaces = new Array(triCount);
    const semVals = new Array(triCount);
    let hasOpenings = false;

    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      shellFaces[t] = [[a, b, c]];
      let r = 1;
      if (archRole) {
        r = archRole[t];
      } else if (t >= topCount || (triRole && triRole[t] > 0)) {
        r = (triRole && triRole[t] === 2) ? 0 : 1;
      } else {
        const ia = a * 3, ib = b * 3, ic = c * 3;
        const nx = (pos[ib + 1] - pos[ia + 1]) * (pos[ic + 2] - pos[ia + 2]) - (pos[ib + 2] - pos[ia + 2]) * (pos[ic + 1] - pos[ia + 1]);
        const ny = (pos[ib + 2] - pos[ia + 2]) * (pos[ic] - pos[ia]) - (pos[ib] - pos[ia]) * (pos[ic + 2] - pos[ia + 2]);
        const nz = (pos[ib] - pos[ia]) * (pos[ic + 1] - pos[ia + 1]) - (pos[ib + 1] - pos[ia + 1]) * (pos[ic] - pos[ia]);
        const len = Math.hypot(nx, ny, nz) || 1;
        r = Math.abs(nz / len) >= 0.55 ? 2 : 1;
      }
      if (r === 3 || r === 4) hasOpenings = true;
      semVals[t] = getSurfaceIdx(r);
    }

    const lod = (solidMesh.archMeta && solidMesh.archMeta.lod)
      ? String(solidMesh.archMeta.lod)
      : (hasOpenings ? '3.0' : '2.0');

    const metadata = {
      title: String(options.modelName || this._sourceLabel || 'Aalaapi_Building_CAD'),
      geographicalExtent: [minX, minY, minZ, maxX, maxY, maxZ]
    };
    if (useRealMeters && georef && georef.epsgCode) {
      metadata.referenceSystem = `https://www.opengis.net/def/crs/EPSG/0/${georef.epsgCode}`;
    }
    const cadLogReport = (options.cadEditLogReport !== undefined)
      ? options.cadEditLogReport
      : (this._cadEditLog ? this.buildCadEditLogReport() : null);
    if (cadLogReport && cadLogReport.summary && cadLogReport.summary.activeEdits > 0) {
      metadata.aalaapiCadAlignmentSummary = {
        logId: cadLogReport.logId,
        activeEdits: cadLogReport.summary.activeEdits,
        counts: cadLogReport.summary.counts,
        aiHints: cadLogReport.aiHints || []
      };
    }

    const doc = {
      type: 'CityJSON',
      version: '2.0',
      transform: {
        scale: [qScale, qScale, qScale],
        translate: [minX, minY, minZ]
      },
      metadata,
      CityObjects: {
        building_1: {
          type: 'Building',
          attributes: {
            source: String(options.modelName || this._sourceLabel || 'Aalaapi Sky'),
            isWatertight: Boolean(solidMesh.isWatertight),
            roofPlaneCount: solidMesh.archMeta ? solidMesh.archMeta.roofPlaneCount : null,
            windowCount: solidMesh.archMeta ? solidMesh.archMeta.windowCount : 0,
            doorCount: solidMesh.archMeta ? solidMesh.archMeta.doorCount : 0
          },
          geometry: [{
            type: 'Solid',
            lod,
            boundaries: [shellFaces],
            semantics: {
              surfaces,
              values: [semVals]
            }
          }]
        }
      },
      vertices
    };

    if (options.outputType === 'json') return doc;
    const jsonText = JSON.stringify(doc, null, 2);
    if (options.outputType === 'blob' && typeof Blob !== 'undefined') {
      return new Blob([jsonText], { type: 'application/json' });
    }
    return jsonText;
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
        const scaleSel = document.getElementById('print-3mf-scale-preset');
        if (inp && Number.isFinite(mm)) {
          this._sizeDriver = 'max';
      this._scaleDenominator = null;
      const scSelOpen = document.getElementById('print-3mf-scale-preset');
      if (scSelOpen) scSelOpen.value = 'auto';
          this._maxTargetMm = mm;
          this._scaleDenominator = null;
          inp.value = String(mm);
          if (scaleSel) scaleSel.value = 'auto';
          this.rebuildPipeline({ autoFrame: true });
        }
      });
    });

    // Architectural & Hobby Scale controls (Issue #435)
    const scalePresetSel = document.getElementById('print-3mf-scale-preset');
    const scaleDenomInp = document.getElementById('print-3mf-scale-denom');
    const fitCleanBtn = document.getElementById('btn-print-3mf-fit-clean-scale');
    const srcUnitsSel = document.getElementById('print-3mf-source-units');
    const applyExactScale = (denom) => {
      if (!Number.isFinite(denom) || denom < 1) return;
      this._sizeDriver = 'scale';
      this._scaleDenominator = denom;
      const lockChk = document.getElementById('print-3mf-lock-aspect');
      if (lockChk) lockChk.checked = true;
      if (scaleDenomInp) scaleDenomInp.value = String(denom);
      if (scalePresetSel) {
        const match = this.STANDARD_SCALES.some(s => s.denom === denom);
        scalePresetSel.value = match ? String(denom) : 'custom';
      }
      this._resetInteractiveEdits();
      this.rebuildPipeline({ autoFrame: true });
    };
    if (scalePresetSel) {
      scalePresetSel.addEventListener('change', () => {
        const v = scalePresetSel.value;
        if (v === 'auto') {
          this._sizeDriver = 'max';
      this._scaleDenominator = null;
      const scSelOpen = document.getElementById('print-3mf-scale-preset');
      if (scSelOpen) scSelOpen.value = 'auto';
          this._scaleDenominator = null;
          this._resetInteractiveEdits();
          this.rebuildPipeline({ autoFrame: true });
        } else if (v === 'custom') {
          const d = scaleDenomInp ? parseFloat(scaleDenomInp.value) : 100;
          applyExactScale(Number.isFinite(d) && d >= 1 ? d : 100);
          if (scaleDenomInp) scaleDenomInp.focus();
        } else {
          applyExactScale(parseFloat(v));
        }
      });
    }
    if (scaleDenomInp) {
      scaleDenomInp.addEventListener('change', () => {
        const d = parseFloat(scaleDenomInp.value);
        if (Number.isFinite(d) && d >= 1) applyExactScale(d);
      });
    }
    if (fitCleanBtn) {
      fitCleanBtn.addEventListener('click', () => {
        const bedMm = (Number.isFinite(this._maxTargetMm) && this._maxTargetMm >= 20 && this._maxTargetMm <= 450)
          ? this._maxTargetMm : 220;
        const bestDenom = this.pickBestFitStandardScale(bedMm);
        applyExactScale(bestDenom);
      });
    }
    if (srcUnitsSel) {
      srcUnitsSel.addEventListener('change', () => {
        this._sourceUnit = srcUnitsSel.value || 'm';
        if (this._sizeDriver === 'scale') {
          this._resetInteractiveEdits();
          this.rebuildPipeline({ autoFrame: true });
        } else {
          this._updateStatsUi();
        }
      });
    }

    // Pipeline parameter inputs
    const rebuildIds = [
      'print-3mf-max-mm', 'print-3mf-length-mm', 'print-3mf-lock-aspect',
      'print-3mf-base-mm', 'print-3mf-z-exag', 'print-3mf-max-tris',
      'print-3mf-solidify', 'print-3mf-arch-mode', 'print-3mf-arch-cell-mm', 'print-3mf-arch-recess-mm', 'print-3mf-arch-bump-mm',
      'print-3mf-remove-ground', 'print-3mf-remove-foliage',
      'print-3mf-overhang-mode', 'print-3mf-remove-debris', 'print-3mf-fill-holes',
      'print-3mf-flatten-strength', 'print-3mf-smooth-iters',
      'print-3mf-color-mode', 'print-3mf-island-cleanup',
      'print-3mf-base-color-mode', 'print-3mf-crop-zmin'
    ];
    const zMinSlider = document.getElementById('print-3mf-crop-zmin');
    const zMinVal = document.getElementById('print-3mf-crop-zmin-val');
    if (zMinSlider && zMinVal) {
      zMinSlider.addEventListener('input', () => {
        zMinVal.textContent = `${zMinSlider.value}%`;
      });
    }
    rebuildIds.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (id === 'print-3mf-max-mm') {
          this._sizeDriver = 'width';
          this._scaleDenominator = null;
          const scSel = document.getElementById('print-3mf-scale-preset');
          if (scSel) scSel.value = 'auto';
          const v = parseFloat(el.value);
          if (Number.isFinite(v) && v >= 20) this._maxTargetMm = v;
        } else if (id === 'print-3mf-length-mm') {
          this._sizeDriver = 'length';
          this._scaleDenominator = null;
          const scSel = document.getElementById('print-3mf-scale-preset');
          if (scSel) scSel.value = 'auto';
          const v = parseFloat(el.value);
          if (Number.isFinite(v) && v >= 20) this._maxTargetMm = v;
        }

        if (id === 'print-3mf-arch-mode') {
          this._syncArchOptionsVisibility();
        }
        if (id === 'print-3mf-color-mode') {
          this._customPaletteActive = (el.value === 'custom' || el.value === 'surface_angle');
          this._syncSurfaceRulesPanelVisibility();
          this._resetInteractiveEdits();
          this._recolorOnly();
          return;
        }
        if (id === 'print-3mf-island-cleanup' || id === 'print-3mf-base-color-mode') {
          this._recolorOnly();
          return;
        }
        this._resetInteractiveEdits();
        if (this._rawMesh && this._rawMesh.indices && this._rawMesh.indices.length > 90000) {
          this.setBusy(true, 'Rebuilding 3D Print Mesh...', 'Applying mesh repairs, solidification & color mapping');
          this._yieldForPaint().then(() => {
            try { this.rebuildPipeline(); } finally { this.setBusy(false); }
          });
        } else {
          this.rebuildPipeline();
        }
      });
    });

    // Surface Angle Rules live selectors (Vertical / Horizontal / Slanted / High Flat / Auto Windows / Auto Doors)
    const surfRuleIds = [
      'print-3mf-surf-vertical', 'print-3mf-surf-horizontal',
      'print-3mf-surf-slanted', 'print-3mf-surf-high-flat',
      'print-3mf-surf-windows', 'print-3mf-surf-doors', 'print-3mf-window-sens',
      'print-3mf-window-rect',
      'print-3mf-surf-flat-deg', 'print-3mf-surf-wall-deg'
    ];
    surfRuleIds.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', () => {
        const modeSel = document.getElementById('print-3mf-color-mode');
        if (modeSel && modeSel.value !== 'surface_angle') {
          modeSel.value = 'surface_angle';
        }
        this._customPaletteActive = true;
        this._manualSlotOverrides = null;
        this._recolorOnly();
      });
    });

    // Filament color pickers & editable color names (Slots 1-4)
    for (let k = 0; k < 4; k++) {
      const picker = document.getElementById(`print-3mf-slot-color-${k}`);
      if (picker) {
        picker.addEventListener('input', () => {
          this._palette[k] = picker.value.toUpperCase();
          this._customSlotNames[k] = false;
          this._slotNames[k] = this.getColorName(this._palette[k]);
          const hexLbl = document.getElementById(`print-3mf-slot-hex-${k}`);
          if (hexLbl) hexLbl.textContent = this._palette[k];
          const nameInp = document.getElementById(`print-3mf-slot-name-${k}`);
          if (nameInp) nameInp.value = this._slotNames[k];
          this._syncSurfaceSlotLabels();
          this._updatePreviewVertexColors();
        });
      }
      const nameInp = document.getElementById(`print-3mf-slot-name-${k}`);
      if (nameInp) {
        nameInp.addEventListener('input', () => {
          const v = nameInp.value.trim();
          if (v) {
            this._slotNames[k] = v;
            this._customSlotNames[k] = true;
          } else {
            this._customSlotNames[k] = false;
            this._slotNames[k] = this.getColorName(this._palette[k]);
          }
          this._syncSurfaceSlotLabels();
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
        this._syncSurfaceRulesPanelVisibility();
        this._recolorOnly();
      });
    }

    // Tool buttons (Orbit, Keep Object, Polygon Cut, Paint, Erase, Smooth, + CAD tools)
    const toolButtons = [
      ['btn-print-3mf-tool-orbit', 'orbit'],
      ['btn-print-3mf-tool-keepobj', 'keepobj'],
      ['btn-print-3mf-tool-polycut', 'polycut'],
      ['btn-print-3mf-tool-paint', 'paint'],
      ['btn-print-3mf-tool-erase', 'erase'],
      ['btn-print-3mf-tool-smooth', 'smooth'],
      ['btn-print-3mf-tool-alignwall', 'alignwall'],
      ['btn-print-3mf-tool-addwindow', 'addwindow'],
      ['btn-print-3mf-tool-editopening', 'editopening'],
      ['btn-print-3mf-tool-mergeroof', 'mergeroof'],
      ['btn-print-3mf-tool-caddelete', 'caddelete']
    ];
    toolButtons.forEach(([id, tool]) => {
      const btn = document.getElementById(id);
      if (btn) btn.addEventListener('click', () => this._setActiveTool(tool));
    });

    const cadClearRefBtn = document.getElementById('btn-print-3mf-cad-clear-ref');
    if (cadClearRefBtn) {
      cadClearRefBtn.addEventListener('click', () => {
        this._cadRefWallIdx = -1;
        this._cadRefRoofPlane = -1;
        this._cadSelectedOpenings = [];
        this._cadDragRect = null;
        this._cadEditDrag = null;
        this._cadDeleteDrag = null;
        this._renderCadOverlay();
        this._syncCadToolBarUi();
      });
    }
    const cadOpenTypeSel = document.getElementById('print-3mf-cad-open-type');
    if (cadOpenTypeSel) {
      cadOpenTypeSel.addEventListener('change', () => {
        const wEl = document.getElementById('print-3mf-cad-win-w');
        const hEl = document.getElementById('print-3mf-cad-win-h');
        if (wEl && hEl) {
          if (cadOpenTypeSel.value === 'door') { wEl.value = '9'; hEl.value = '18'; }
          else if (cadOpenTypeSel.value === 'garage1') { wEl.value = '22'; hEl.value = '18'; }
          else if (cadOpenTypeSel.value === 'garage2') { wEl.value = '40'; hEl.value = '18'; }
          else if (cadOpenTypeSel.value === 'window') { wEl.value = '10'; hEl.value = '12'; }
        }
        this._syncCadToolBarUi();
      });
    }
    const cadDelTargetSel = document.getElementById('print-3mf-cad-delete-target');
    if (cadDelTargetSel) {
      cadDelTargetSel.addEventListener('change', () => this._syncCadToolBarUi());
    }

    // CAD Resize & Align sub-bar controls (Issue #432)
    const applySelectedEditPatch = (patch) => {
      if (!this._cadState || !this._cadSelectedOpenings || this._cadSelectedOpenings.length === 0) return;
      this._pushCadUndoSnapshot();
      let editedCount = 0;
      for (let i = 0; i < this._cadSelectedOpenings.length; i++) {
        const s = this._cadSelectedOpenings[i];
        if (this.updateCadWallOpening(s.wallIdx, s.openingIdx, { ...patch, skipUndo: true, skipRebuild: true, skipLog: true })) {
          editedCount++;
        }
      }
      if (editedCount > 0) {
        this._recordCadEdit('opening_edit', {
          count: editedCount,
          kindAfter: patch.kind || undefined,
          patch: {
            widthMm: Number.isFinite(patch.widthMm) ? patch.widthMm : undefined,
            heightMm: Number.isFinite(patch.heightMm) ? patch.heightMm : undefined,
            kind: patch.kind || undefined
          }
        });
      }
      this._rebuildFromCadState();
      this._syncCadToolBarUi();
    };
    const cadEditW = document.getElementById('print-3mf-cad-edit-w');
    const cadEditH = document.getElementById('print-3mf-cad-edit-h');
    const cadEditKind = document.getElementById('print-3mf-cad-edit-kind');
    if (cadEditW) cadEditW.addEventListener('change', () => {
      const v = parseFloat(cadEditW.value);
      if (Number.isFinite(v) && v >= 2) applySelectedEditPatch({ widthMm: v });
    });
    if (cadEditH) cadEditH.addEventListener('change', () => {
      const v = parseFloat(cadEditH.value);
      if (Number.isFinite(v) && v >= 2) applySelectedEditPatch({ heightMm: v });
    });
    if (cadEditKind) cadEditKind.addEventListener('change', () => {
      applySelectedEditPatch({ kind: cadEditKind.value });
    });

    const alignColBtn = document.getElementById('btn-print-3mf-cad-align-col');
    if (alignColBtn) alignColBtn.addEventListener('click', () => {
      this.alignSelectedCadOpenings('col');
      this._syncCadToolBarUi();
    });
    const alignRowBtn = document.getElementById('btn-print-3mf-cad-align-row');
    if (alignRowBtn) alignRowBtn.addEventListener('click', () => {
      this.alignSelectedCadOpenings('story');
      this._syncCadToolBarUi();
    });
    const matchSizeBtn = document.getElementById('btn-print-3mf-cad-match-size');
    if (matchSizeBtn) matchSizeBtn.addEventListener('click', () => {
      this.alignSelectedCadOpenings('size');
      this._syncCadToolBarUi();
    });
    const autoGridBtn = document.getElementById('btn-print-3mf-cad-auto-grid');
    if (autoGridBtn) autoGridBtn.addEventListener('click', () => {
      if (!this._cadState) return;
      const wallIdx = (this._cadSelectedOpenings && this._cadSelectedOpenings.length > 0)
        ? this._cadSelectedOpenings[0].wallIdx : -1;
      if (wallIdx >= 0) {
        this.autoAlignCadWallOpenings(wallIdx);
      } else {
        // Align every wall that has >=2 windows
        const walls = (this._cadState.facadeData && this._cadState.facadeData.walls) || [];
        let alignedAny = false;
        for (let wi = 0; wi < walls.length; wi++) {
          if (walls[wi].openings && walls[wi].openings.filter(o => o.role === 3).length >= 2) {
            this.autoAlignCadWallOpenings(wi);
            alignedAny = true;
          }
        }
        if (alignedAny && typeof showToast === 'function') {
          showToast('✨ Auto-aligned stacked window columns & story rows across CAD walls!', 'success');
        }
      }
      this._syncCadToolBarUi();
    });
    const editDelBtn = document.getElementById('btn-print-3mf-cad-edit-del');
    if (editDelBtn) editDelBtn.addEventListener('click', () => this._deleteSelectedCadOpenings());

    const keepApplyBtn = document.getElementById('btn-print-3mf-keep-apply');
    if (keepApplyBtn) keepApplyBtn.addEventListener('click', () => this.applyKeepObjectCut());
    const keepMarginEl = document.getElementById('print-3mf-keep-margin');
    const keepCutoffEl = document.getElementById('print-3mf-keep-cutoff');
    const refreshKeepSelection = () => {
      if (this._keepObjLastClick) {
        this._keepObjMask = null;
        this.selectObjectAtPoint(this._keepObjLastClick.x, this._keepObjLastClick.y, false);
      }
    };
    if (keepMarginEl) keepMarginEl.addEventListener('change', refreshKeepSelection);
    if (keepCutoffEl) keepCutoffEl.addEventListener('change', refreshKeepSelection);

    const topViewBtn = document.getElementById('btn-print-3mf-top-view');
    if (topViewBtn) {
      topViewBtn.addEventListener('click', () => this._setTopDownView(!this._topDownMode));
    }

    const polyApplyBtn = document.getElementById('btn-print-3mf-poly-apply');
    if (polyApplyBtn) polyApplyBtn.addEventListener('click', () => this.applyPolygonCut('keep_inside'));
    const polyCutInsideBtn = document.getElementById('btn-print-3mf-poly-cut-inside');
    if (polyCutInsideBtn) polyCutInsideBtn.addEventListener('click', () => this.applyPolygonCut('cut_inside'));
    const polyUndoBtn = document.getElementById('btn-print-3mf-poly-undo');
    if (polyUndoBtn) polyUndoBtn.addEventListener('click', () => this.undoDraftPolygonPoint());
    const polyBoxBtn = document.getElementById('btn-print-3mf-poly-box');
    if (polyBoxBtn) polyBoxBtn.addEventListener('click', () => this.placeTargetBoxPolygon());
    const polyResetBtn = document.getElementById('btn-print-3mf-poly-reset');
    if (polyResetBtn) polyResetBtn.addEventListener('click', () => this.resetPolygonCut());

    const brushSizeEl = document.getElementById('print-3mf-brush-radius');
    if (brushSizeEl) {
      brushSizeEl.addEventListener('input', () => {
        this._brushRadiusMm = Math.max(2, Math.min(60, parseFloat(brushSizeEl.value) || 12));
        const valEl = document.getElementById('print-3mf-brush-radius-val');
        if (valEl) valEl.textContent = `${this._brushRadiusMm}mm`;
        if (this._brushCursorRing) {
          this._brushCursorRing.scale.set(this._brushRadiusMm, this._brushRadiusMm, 1);
          this._updatePreviewCamera();
        }
      });
    }

    const undoBtn = document.getElementById('btn-print-3mf-undo');
    if (undoBtn) undoBtn.addEventListener('click', () => this.undoLastEdit());

    const cadLogBtn = document.getElementById('btn-print-3mf-cad-log');
    if (cadLogBtn) cadLogBtn.addEventListener('click', () => {
      this._cadLogPanelOpen = !this._cadLogPanelOpen;
      this._syncCadLogUi();
    });
    const cadLogCopyBtn = document.getElementById('btn-print-3mf-cad-log-copy');
    if (cadLogCopyBtn) cadLogCopyBtn.addEventListener('click', () => this.copyCadEditLogForAi());
    const cadLogDlBtn = document.getElementById('btn-print-3mf-cad-log-download');
    if (cadLogDlBtn) cadLogDlBtn.addEventListener('click', () => this.downloadCadEditLogJson());
    const cadLogCloseBtn = document.getElementById('btn-print-3mf-cad-log-close');
    if (cadLogCloseBtn) cadLogCloseBtn.addEventListener('click', () => {
      this._cadLogPanelOpen = false;
      this._syncCadLogUi();
    });

    const resetCropBtn = document.getElementById('btn-print-3mf-reset-crop');
    if (resetCropBtn) {
      resetCropBtn.addEventListener('click', () => {
        const zEl = document.getElementById('print-3mf-crop-zmin');
        if (zEl) zEl.value = '0';
        this.resetPolygonCut();
      });
    }

    // Keyboard shortcuts while modal is open (Enter = apply cut, Esc = cancel draft, Backspace/Delete = undo point or delete selected CAD opening)
    document.addEventListener('keydown', (e) => {
      if (!this._modalOpen) return;
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (this._activeTool === 'editopening' && (e.key === 'Delete' || e.key === 'Backspace') &&
          this._cadSelectedOpenings && this._cadSelectedOpenings.length > 0) {
        e.preventDefault();
        this._deleteSelectedCadOpenings();
        return;
      }
      if (this._activeTool !== 'polycut' && this._activeTool !== 'keepobj') return;
      if (e.key === 'Enter') {
        if (this._activeTool === 'keepobj' && this._draftCropPolys.length > 0) {
          e.preventDefault();
          this.applyKeepObjectCut();
        } else if (this._activeTool === 'polycut' && this._draftCropPoly.length >= 3) {
          e.preventDefault();
          this.applyPolygonCut();
        }
      } else if (e.key === 'Escape') {
        this._draftCropPoly = [];
        this._draftCropPolys = [];
        this._keepObjMask = null;
        this._keepObjLastClick = null;
        this._draftHoverPt = null;
        this._renderPolyOverlay();
        this._updatePolyCutBarUi();
      } else if (e.key === 'Backspace' && this._activeTool === 'polycut' && this._draftCropPoly.length > 0) {
        e.preventDefault();
        this.undoDraftPolygonPoint();
      }
    });

    // Export buttons
    const export3mfBtn = document.getElementById('btn-print-3mf-export');
    if (export3mfBtn) export3mfBtn.addEventListener('click', () => this.download3mf());

    const exportStlBtn = document.getElementById('btn-print-3mf-export-stl');
    if (exportStlBtn) exportStlBtn.addEventListener('click', () => this.downloadMultiStlZip());

    const exportGlbBtn = document.getElementById('btn-print-3mf-export-glb');
    if (exportGlbBtn) exportGlbBtn.addEventListener('click', () => this.downloadSemanticGlb());

    const exportCityBtn = document.getElementById('btn-print-3mf-export-cityjson');
    if (exportCityBtn) exportCityBtn.addEventListener('click', () => this.downloadCityJson());

    this._syncSurfaceRulesPanelVisibility();
    this._syncArchOptionsVisibility();
    this._bindPreviewCanvasEvents();
  },

  _syncArchOptionsVisibility() {
    if (typeof document === 'undefined') return;
    const modeSel = document.getElementById('print-3mf-arch-mode');
    const panel = document.getElementById('print-3mf-arch-options');
    const isCad = Boolean(modeSel && (modeSel.value === 'cad_lod3' || modeSel.value === 'cad_lod2'));
    if (panel) panel.style.display = isCad ? 'grid' : 'none';

    // Contextually swap organic mesh-sculpting tools (Erase / Smooth) for CAD architectural tools in LoD2/LoD3 mode
    const scanOnlyIds = ['btn-print-3mf-tool-erase', 'btn-print-3mf-tool-smooth'];
    const cadOnlyIds = ['btn-print-3mf-tool-alignwall', 'btn-print-3mf-tool-addwindow', 'btn-print-3mf-tool-editopening', 'btn-print-3mf-tool-mergeroof', 'btn-print-3mf-tool-caddelete', 'btn-print-3mf-cad-log'];
    scanOnlyIds.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isCad ? 'none' : '';
    });
    cadOnlyIds.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isCad ? '' : 'none';
    });
    const isCadActiveTool = this._activeTool === 'alignwall' || this._activeTool === 'addwindow' ||
      this._activeTool === 'editopening' || this._activeTool === 'mergeroof' || this._activeTool === 'caddelete';
    if (isCad && (this._activeTool === 'erase' || this._activeTool === 'smooth')) {
      this._setActiveTool('orbit');
    } else if (!isCad && isCadActiveTool) {
      this._setActiveTool('orbit');
    }
    this._syncCadToolBarUi();
    this._syncCadLogUi();
  },

  _deleteSelectedCadOpenings() {
    if (!this._cadState || !this._cadSelectedOpenings || this._cadSelectedOpenings.length === 0) return;
    const cs = this._cadState;
    const walls = (cs.facadeData && cs.facadeData.walls) || [];
    // Sort descending by openingIdx per wall so splicing preserves earlier indices
    const sorted = this._cadSelectedOpenings.slice()
      .filter(s => s && walls[s.wallIdx] && walls[s.wallIdx].openings && walls[s.wallIdx].openings[s.openingIdx])
      .sort((a, b) => (b.wallIdx - a.wallIdx) || (b.openingIdx - a.openingIdx));
    if (sorted.length === 0) return;
    this._pushCadUndoSnapshot();
    const cellMm = cs.grid ? cs.grid.cellMm : 1.4;
    const deletedItems = [];
    for (let i = 0; i < sorted.length; i++) {
      const w = walls[sorted[i].wallIdx];
      const rm = w.openings.splice(sorted[i].openingIdx, 1)[0];
      if (rm) {
        deletedItems.push({
          kind: rm.kind || (rm.role === 4 ? 'door' : 'window'),
          wallDir: this._dirCodeToLabel(w.dirCode),
          isStepWall: Boolean(w.isStepWall),
          widthMm: this._roundCadNum((rm.c1 - rm.c0 + 1) * cellMm, 1),
          heightMm: this._roundCadNum(rm.z1 - rm.z0, 1),
          sillZMm: this._roundCadNum(rm.z0, 1)
        });
      }
    }
    this._recountCadOpenings(cs);
    this._cadSelectedOpenings = [];
    if (deletedItems.length > 0) {
      this._recordCadEdit('opening_delete', { count: deletedItems.length, items: deletedItems });
    }
    this._rebuildFromCadState();
    this._syncCadToolBarUi();
  },

  _syncCadToolBarUi() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('print-3mf-cad-tool-bar');
    const status = document.getElementById('print-3mf-cad-status');
    const winOpts = document.getElementById('print-3mf-cad-window-opts');
    const editOpts = document.getElementById('print-3mf-cad-edit-opts');
    const delOpts = document.getElementById('print-3mf-cad-delete-opts');
    const clearBtn = document.getElementById('btn-print-3mf-cad-clear-ref');
    const isCadTool = this._activeTool === 'alignwall' || this._activeTool === 'addwindow' ||
      this._activeTool === 'editopening' || this._activeTool === 'mergeroof' || this._activeTool === 'caddelete';
    if (bar) bar.style.display = isCadTool ? 'flex' : 'none';
    if (!isCadTool) return;
    if (winOpts) winOpts.style.display = this._activeTool === 'addwindow' ? 'inline-flex' : 'none';
    if (editOpts) editOpts.style.display = this._activeTool === 'editopening' ? 'inline-flex' : 'none';
    if (delOpts) delOpts.style.display = this._activeTool === 'caddelete' ? 'inline-flex' : 'none';

    const sel = this._cadSelectedOpenings || [];
    if (this._activeTool === 'editopening' && sel.length > 0 && this._cadState && this._cadState.facadeData) {
      const ref = sel[0];
      const w = this._cadState.facadeData.walls[ref.wallIdx];
      const op = w && w.openings ? w.openings[ref.openingIdx] : null;
      if (op) {
        const cellMm = this._cadState.grid.cellMm;
        const wEl = document.getElementById('print-3mf-cad-edit-w');
        const hEl = document.getElementById('print-3mf-cad-edit-h');
        const kEl = document.getElementById('print-3mf-cad-edit-kind');
        if (wEl && document.activeElement !== wEl) wEl.value = String(Math.round((op.c1 - op.c0 + 1) * cellMm * 10) / 10);
        if (hEl && document.activeElement !== hEl) hEl.value = String(Math.round((op.z1 - op.z0) * 10) / 10);
        if (kEl && document.activeElement !== kEl) kEl.value = op.kind || (op.role === 4 ? 'door' : 'window');
      }
    }

    if (clearBtn) {
      const hasRef = (this._activeTool === 'alignwall' && this._cadRefWallIdx >= 0) ||
        (this._activeTool === 'mergeroof' && this._cadRefRoofPlane >= 0) ||
        (this._activeTool === 'editopening' && sel.length > 0);
      clearBtn.style.display = hasRef ? '' : 'none';
    }
    if (status) {
      if (this._activeTool === 'alignwall') {
        status.textContent = this._cadRefWallIdx >= 0
          ? '🧱 Reference wall locked (cyan) — now click any Bump-Out Wall to snap flush'
          : '🧱 Click Reference Wall, then click Bump-Out Wall (or Double-Click bump-out to auto-flush)';
      } else if (this._activeTool === 'addwindow') {
        const sub = (document.getElementById('print-3mf-cad-open-type') || {}).value || 'window';
        if (sub === 'garage1' || sub === 'garage2') {
          status.textContent = '🚗 Click or drag on a ground wall to place a 3D-recessed Garage Door';
        } else if (sub === 'door') {
          status.textContent = '🚪 Click or drag on any wall to place a 3D-recessed Entry Door';
        } else {
          status.textContent = '🪟 Click or drag on any wall to place a 3D-recessed Window';
        }
      } else if (this._activeTool === 'editopening') {
        status.textContent = sel.length > 0
          ? `📐 ${sel.length} opening${sel.length > 1 ? 's' : ''} selected — drag edge to resize, center to move, Shift+Click to multi-select, or click Align`
          : '📐 Click any Window/Door/Garage to select, resize & align (or click ✨ Auto-Align Wall)';
      } else if (this._activeTool === 'mergeroof') {
        status.textContent = this._cadRefRoofPlane >= 0
          ? '🏠 Reference roof locked (cyan) — click an adjacent facet to merge flat'
          : '🏠 Click Reference Roof Plane then adjacent facet (or Double-Click / Shift+Click any facet to auto-heal)';
      } else if (this._activeTool === 'caddelete') {
        const delMode = (document.getElementById('print-3mf-cad-delete-target') || {}).value || 'opening';
        status.textContent = delMode === 'block'
          ? '🗑️ Drag or click on an unwanted CAD wall/roof stub to delete those footprint blocks'
          : '🗑️ Click any Window, Door, or Garage Door to delete it (1-click)';
      }
    }
  },

  _syncSurfaceRulesPanelVisibility() {
    if (typeof document === 'undefined') return;
    const modeSel = document.getElementById('print-3mf-color-mode');
    const panel = document.getElementById('print-3mf-surface-rules-panel');
    if (panel && modeSel) {
      panel.style.display = modeSel.value === 'surface_angle' ? 'grid' : 'none';
    }
  },

  _syncSurfaceSlotLabels() {
    if (typeof document === 'undefined') return;
    const ids = [
      'print-3mf-surf-vertical',
      'print-3mf-surf-horizontal',
      'print-3mf-surf-slanted',
      'print-3mf-surf-high-flat',
      'print-3mf-surf-windows',
      'print-3mf-surf-doors'
    ];
    ids.forEach(id => {
      const sel = document.getElementById(id);
      if (!sel) return;
      for (let i = 0; i < sel.options.length; i++) {
        const opt = sel.options[i];
        const v = parseInt(opt.value, 10);
        if (v >= 0 && v <= 3) {
          opt.textContent = `Slot ${v + 1}: ${this._slotNames[v] || this.getColorName(this._palette[v])}`;
        }
      }
    });
  },

  _setActiveTool(tool) {
    this._activeTool = tool;
    if (tool === 'polycut' || tool === 'keepobj') {
      this._setTopDownView(true);
    }
    if (tool !== 'polycut' && this._draftCropPoly.length > 0) {
      this._draftCropPoly = [];
      this._draftHoverPt = null;
    }
    if (tool !== 'keepobj' && this._draftCropPolys.length > 0) {
      this._draftCropPolys = [];
      this._keepObjMask = null;
      this._keepObjLastClick = null;
    }
    this._renderPolyOverlay();
    if (this._brushCursorRing) {
      this._brushCursorRing.visible = (tool === 'paint' || tool === 'erase' || tool === 'smooth');
    }
    if (typeof document === 'undefined') return;
    ['orbit', 'keepobj', 'polycut', 'paint', 'erase', 'smooth', 'alignwall', 'addwindow', 'editopening', 'mergeroof', 'caddelete'].forEach(t => {
      const btn = document.getElementById(`btn-print-3mf-tool-${t}`);
      if (btn) btn.classList.toggle('is-active', t === tool);
    });
    const brushSizeWrap = document.getElementById('print-3mf-brush-size-wrap');
    if (brushSizeWrap) {
      brushSizeWrap.style.display = (tool === 'paint' || tool === 'erase' || tool === 'smooth') ? 'inline-flex' : 'none';
    }
    if (tool !== 'alignwall') this._cadRefWallIdx = -1;
    if (tool !== 'mergeroof') this._cadRefRoofPlane = -1;
    if (tool !== 'editopening') this._cadSelectedOpenings = [];
    this._cadDragRect = null;
    this._cadEditDrag = null;
    this._cadDeleteDrag = null;
    this._renderCadOverlay();
    this._syncCadToolBarUi();
    const polyBar = document.getElementById('print-3mf-polycut-bar');
    if (polyBar) {
      polyBar.style.display = (tool === 'polycut' || tool === 'keepobj' || this._appliedCropPolysRaw.length > 0) ? 'flex' : 'none';
    }
    const keepCtrls = document.getElementById('print-3mf-keep-controls');
    const polyCtrls = document.getElementById('print-3mf-poly-controls');
    if (keepCtrls) keepCtrls.style.display = tool === 'keepobj' ? 'inline-flex' : 'none';
    if (polyCtrls) polyCtrls.style.display = tool === 'keepobj' ? 'none' : 'inline-flex';
    for (let k = 0; k < 4; k++) {
      const card = document.getElementById(`print-3mf-slot-card-${k}`);
      if (card) card.classList.toggle('is-active-brush', tool === 'paint' && this._activeBrushSlot === k);
    }
    const canvas = document.getElementById('print-3mf-preview-canvas');
    if (canvas) {
      canvas.style.cursor = tool === 'orbit' ? 'grab' : 'crosshair';
    }
    this._updatePolyCutBarUi();
    this._updatePreviewCamera();
  },

  _setTopDownView(enabled) {
    this._topDownMode = Boolean(enabled);
    if (typeof document !== 'undefined') {
      const btn = document.getElementById('btn-print-3mf-top-view');
      if (btn) btn.classList.toggle('is-active', this._topDownMode);
    }
    if (this._topDownMode && this._solidMesh) {
      const d = this._solidMesh.dimensionsMm;
      const span = Math.max(d.x, d.y, 60);
      if (!Number.isFinite(this._orthoHalfExtent) || this._orthoHalfExtent < 12) {
        this._orthoHalfExtent = span * 0.65;
      }
    }
    this._updatePreviewCamera();
  },

  _updatePolyCutBarUi() {
    if (typeof document === 'undefined') return;
    const statusEl = document.getElementById('print-3mf-poly-status');
    const applyBtn = document.getElementById('btn-print-3mf-poly-apply');
    const cutInsideBtn = document.getElementById('btn-print-3mf-poly-cut-inside');
    const undoBtn = document.getElementById('btn-print-3mf-poly-undo');
    const resetBtn = document.getElementById('btn-print-3mf-poly-reset');
    const keepApplyBtn = document.getElementById('btn-print-3mf-keep-apply');
    const polyBar = document.getElementById('print-3mf-polycut-bar');
    const n = this._draftCropPoly.length;
    const objCount = this._draftCropPolys.length;
    if (polyBar) {
      polyBar.style.display = (this._activeTool === 'polycut' || this._activeTool === 'keepobj' || this._appliedCropPolysRaw.length > 0) ? 'flex' : 'none';
    }
    if (applyBtn) applyBtn.disabled = n < 3;
    if (cutInsideBtn) cutInsideBtn.disabled = n < 3;
    if (undoBtn) undoBtn.disabled = n === 0;
    if (keepApplyBtn) keepApplyBtn.disabled = objCount === 0;
    if (resetBtn) resetBtn.disabled = (n === 0 && objCount === 0 && this._appliedCropPolysRaw.length === 0);

    if (statusEl) {
      if (this._activeTool === 'keepobj') {
        if (objCount > 0) {
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (let p = 0; p < objCount; p++) {
            const poly = this._draftCropPolys[p];
            for (let i = 0; i < poly.length; i++) {
              if (poly[i].x < minX) minX = poly[i].x;
              if (poly[i].x > maxX) maxX = poly[i].x;
              if (poly[i].y < minY) minY = poly[i].y;
              if (poly[i].y > maxY) maxY = poly[i].y;
            }
          }
          statusEl.textContent = `🎯 Selected ${objCount} object${objCount > 1 ? 's' : ''} (${(maxX - minX).toFixed(1)} × ${(maxY - minY).toFixed(1)} mm) — Shift+Click to add`;
        } else {
          statusEl.textContent = '🎯 Click a building/object to isolate it (Shift+Click to add another)';
        }
      } else if (n >= 2) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < n; i++) {
          if (this._draftCropPoly[i].x < minX) minX = this._draftCropPoly[i].x;
          if (this._draftCropPoly[i].x > maxX) maxX = this._draftCropPoly[i].x;
          if (this._draftCropPoly[i].y < minY) minY = this._draftCropPoly[i].y;
          if (this._draftCropPoly[i].y > maxY) maxY = this._draftCropPoly[i].y;
        }
        statusEl.textContent = `${n} pts (${(maxX - minX).toFixed(1)} × ${(maxY - minY).toFixed(1)} mm)`;
      } else if (n === 1) {
        statusEl.textContent = '1 pt — click 2+ more points around target';
      } else if (this._appliedCropPolysRaw.length > 0) {
        statusEl.textContent = `✂️ ${this._appliedCropPolysRaw.length} cut applied — click to trim more or Reset`;
      } else {
        statusEl.textContent = 'Click points around building to keep (Right-drag pans)';
      }
    }
  },

  selectObjectAtPoint(xMm, yMm, additive = false) {
    if (!this._solidMesh) return false;
    const marginEl = typeof document !== 'undefined' ? document.getElementById('print-3mf-keep-margin') : null;
    const cutoffEl = typeof document !== 'undefined' ? document.getElementById('print-3mf-keep-cutoff') : null;
    const marginMm = marginEl ? parseFloat(marginEl.value) : 4;
    const heightCutoffPct = cutoffEl ? parseFloat(cutoffEl.value) : 16;

    const res = this.detectObjectPolygonsAtPoint(this._solidMesh, xMm, yMm, {
      marginMm: Number.isFinite(marginMm) ? marginMm : 4,
      heightCutoffPct: Number.isFinite(heightCutoffPct) ? heightCutoffPct : 16,
      existingMask: additive ? this._keepObjMask : null
    });
    if (!res.found) {
      if (typeof document !== 'undefined') {
        const statusEl = document.getElementById('print-3mf-poly-status');
        if (statusEl) statusEl.textContent = '⚠ No raised object at that spot — click directly on a building/roof or lower Cutoff %';
      }
      return false;
    }
    this._keepObjLastClick = { x: xMm, y: yMm };
    this._keepObjMask = res.selectedMask;
    this._draftCropPolys = res.polygons;
    this._renderPolyOverlay();
    this._updatePolyCutBarUi();
    return true;
  },

  applyKeepObjectCut() {
    if (!this._rawMesh || !this._draftCropPolys || this._draftCropPolys.length === 0) return;
    const tf = this._lastScaleTransform;
    if (!tf || !tf.scaleX || !tf.scaleY) return;
    const rawPolyList = this._draftCropPolys.map(poly =>
      poly.map(p => ({ x: (p.x / tf.scaleX) + tf.cx, y: (p.y / tf.scaleY) + tf.cy }))
    );
    this._appliedCropPolysRaw.push(rawPolyList.length === 1 ? rawPolyList[0] : rawPolyList);
    this._draftCropPolys = [];
    this._keepObjMask = null;
    this._keepObjLastClick = null;
    this._heightGridCache = null;
    this._renderPolyOverlay();
    this._resetInteractiveEdits();
    this.rebuildPipeline({ autoFrame: true });
    this._setTopDownView(false);
    this._setActiveTool('orbit');
    this._updatePolyCutBarUi();
  },

  undoDraftPolygonPoint() {
    if (this._draftCropPoly.length > 0) {
      this._draftCropPoly.pop();
      this._renderPolyOverlay();
      this._updatePolyCutBarUi();
    }
  },

  placeTargetBoxPolygon() {
    if (!this._solidMesh) return;
    this._setActiveTool('polycut');
    const d = this._solidMesh.dimensionsMm;
    const opts = this._readUiOptions();
    const targetW = Math.max(20, opts.maxDimensionMm || d.x || 180);
    const targetL = Math.max(20, opts.targetLengthMm || d.y || targetW);
    const ratio = targetW / targetL;
    // Size box to ~72% of current mesh footprint while matching exact W:L ratio
    let boxW = d.x * 0.72;
    let boxL = boxW / ratio;
    if (boxL > d.y * 0.72) {
      boxL = d.y * 0.72;
      boxW = boxL * ratio;
    }
    const cx = this._previewOrbit.targetX || 0;
    const cy = this._previewOrbit.targetY || 0;
    const hw = boxW * 0.5;
    const hl = boxL * 0.5;
    this._draftCropPoly = [
      { x: cx - hw, y: cy - hl },
      { x: cx + hw, y: cy - hl },
      { x: cx + hw, y: cy + hl },
      { x: cx - hw, y: cy + hl }
    ];
    this._draftHoverPt = null;
    this._renderPolyOverlay();
    this._updatePolyCutBarUi();
  },

  applyPolygonCut(mode = 'keep_inside') {
    if (!this._rawMesh || this._draftCropPoly.length < 3) return;
    const tf = this._lastScaleTransform;
    if (!tf || !tf.scaleX || !tf.scaleY) return;
    const rawPoly = this._draftCropPoly.map(p => ({
      x: (p.x / tf.scaleX) + tf.cx,
      y: (p.y / tf.scaleY) + tf.cy
    }));
    if (mode === 'cut_inside') {
      this._appliedCropPolysRaw.push({ mode: 'cut_inside', polys: [rawPoly] });
    } else {
      this._appliedCropPolysRaw.push(rawPoly);
    }
    this._draftCropPoly = [];
    this._draftHoverPt = null;
    this._renderPolyOverlay();
    this._resetInteractiveEdits();
    this.rebuildPipeline({ autoFrame: true });
    this._updatePolyCutBarUi();
  },

  resetPolygonCut() {
    this._draftCropPoly = [];
    this._draftCropPolys = [];
    this._keepObjMask = null;
    this._keepObjLastClick = null;
    this._heightGridCache = null;
    this._draftHoverPt = null;
    this._appliedCropPolysRaw = [];
    this._renderPolyOverlay();
    this._resetInteractiveEdits();
    this.rebuildPipeline({ autoFrame: true });
    this._updatePolyCutBarUi();
  },

  _resetInteractiveEdits() {
    this._manualSlotOverrides = null;
    this._erasedTriangles = null;
    this._vertexOffsets = null;
    this._undoStack = [];
    this._cadEditLog = null;
    this._cadLogPanelOpen = false;
    this._cadLogSaveStatus = '';
    this._updateUndoButton();
    this._syncCadLogUi();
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
      this._appliedCropPolysRaw = [];
      this._draftCropPoly = [];
      this._draftHoverPt = null;
      this._sizeDriver = 'max';
      this._scaleDenominator = null;
      const scSelOpen = document.getElementById('print-3mf-scale-preset');
      if (scSelOpen) scSelOpen.value = 'auto';
      if (!Number.isFinite(this._maxTargetMm) || this._maxTargetMm < 20) {
        const wInp = document.getElementById('print-3mf-max-mm');
        const initW = wInp ? parseFloat(wInp.value) : 220;
        this._maxTargetMm = (Number.isFinite(initW) && initW >= 20) ? initW : 220;
      }
      this._customSlotNames = [false, false, false, false];
      this._setTopDownView(false);
      this._setActiveTool('orbit');
      if (options.rawMesh) {
        this._rawMesh = this.extractMeshData(options.rawMesh);
        this._sourceLabel = options.label || 'Custom Mesh';
        this._resetInteractiveEdits();
        this.rebuildPipeline({ autoFrame: true });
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
    this._cadState = null;
    this._cadRefWallIdx = -1;
    this._cadRefRoofPlane = -1;
    this._cadSelectedOpenings = [];
    this._cadDragRect = null;
    this._cadEditDrag = null;
    this._cadDeleteDrag = null;
    this._cadEditLog = null;
    this._cadLogPanelOpen = false;
    this._cadLogSaveStatus = '';
    if (this._cadLogSaveTimer) {
      clearTimeout(this._cadLogSaveTimer);
      this._cadLogSaveTimer = null;
    }
    this._renderCadOverlay();
    this._appliedCropPolysRaw = [];
    this._draftCropPoly = [];
    this._draftCropPolys = [];
    this._keepObjMask = null;
    this._keepObjLastClick = null;
    this._heightGridCache = null;
    this._draftHoverPt = null;
    this._lastScaleTransform = null;
    this._renderPolyOverlay();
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
    this._appliedCropPolysRaw = [];
    this._draftCropPoly = [];
    this._draftCropPolys = [];
    this._keepObjMask = null;
    this._keepObjLastClick = null;
    this._heightGridCache = null;
    this._draftHoverPt = null;
    this._sizeDriver = 'max';
    this._resetInteractiveEdits();
    this.rebuildPipeline({ autoFrame: true });
    return true;
  },

  setBusy(isBusy, statusText = 'Processing 3D mesh...', subText = 'Preparing watertight geometry', triggerBtn = null) {
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('print-3mf-loading-overlay');
    const textEl = document.getElementById('print-3mf-loading-text');
    const subEl = document.getElementById('print-3mf-loading-subtext');
    if (overlay) {
      if (isBusy) {
        if (textEl && statusText) textEl.textContent = statusText;
        if (subEl) subEl.textContent = subText || '';
        if (overlay.classList && typeof overlay.classList.add === 'function') overlay.classList.add('is-active');
        if (typeof overlay.setAttribute === 'function') overlay.setAttribute('aria-hidden', 'false');
      } else {
        if (overlay.classList && typeof overlay.classList.remove === 'function') overlay.classList.remove('is-active');
        if (typeof overlay.setAttribute === 'function') overlay.setAttribute('aria-hidden', 'true');
      }
    }
    if (triggerBtn) {
      if (isBusy) {
        triggerBtn.disabled = true;
        if (typeof triggerBtn.setAttribute === 'function') triggerBtn.setAttribute('aria-busy', 'true');
        if (triggerBtn.classList && typeof triggerBtn.classList.add === 'function') triggerBtn.classList.add('diag-btn-working');
      } else {
        triggerBtn.disabled = false;
        if (typeof triggerBtn.removeAttribute === 'function') triggerBtn.removeAttribute('aria-busy');
        if (triggerBtn.classList && typeof triggerBtn.classList.remove === 'function') triggerBtn.classList.remove('diag-btn-working');
      }
    }
  },

  _yieldForPaint() {
    if (typeof requestAnimationFrame !== 'function') return Promise.resolve();
    return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  },

  async loadFromUploadedFile(file) {
    if (!file) return false;
    const name = file.name || 'Uploaded_Model';
    const ext = name.split('.').pop().toLowerCase();
    this.setBusy(true, `Loading ${name}...`, 'Reading & parsing 3D geometry');
    try {
      await this._yieldForPaint();
      if (ext === 'obj' && typeof parseObjGeometryData === 'function') {
        const txt = await file.text();
        const parsed = parseObjGeometryData(txt);
        if (!parsed || !parsed.positions) throw new Error('Invalid OBJ geometry.');
        this.setBusy(true, 'Building 3D Print Mesh...', 'Decimating, solidifying & mapping 4 filament colors');
        await this._yieldForPaint();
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
        this.setBusy(true, 'Building 3D Print Mesh...', 'Decimating, solidifying & mapping 4 filament colors');
        await this._yieldForPaint();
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
    } finally {
      this.setBusy(false);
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
    const sizeDriver = this._sizeDriver || 'max';
    const maxDimensionMm = sizeDriver === 'max'
      ? (Number.isFinite(this._maxTargetMm) && this._maxTargetMm >= 20 ? this._maxTargetMm : num('print-3mf-max-mm', 220))
      : num('print-3mf-max-mm', 220);
    return {
      maxDimensionMm,
      targetLengthMm: num('print-3mf-length-mm', NaN),
      lockAspect: chk('print-3mf-lock-aspect', true),
      sizeDriver,
      scaleDenominator: sizeDriver === 'scale'
        ? (Number.isFinite(this._scaleDenominator) && this._scaleDenominator >= 1 ? this._scaleDenominator : num('print-3mf-scale-denom', 100))
        : null,
      sourceUnit: val('print-3mf-source-units', this._sourceUnit || 'm'),
      baseThicknessMm: num('print-3mf-base-mm', 4.0),
      zExaggeration: num('print-3mf-z-exag', 1.0),
      maxTriangles: num('print-3mf-max-tris', this.DEFAULT_MAX_TRIANGLES),
      solidify: chk('print-3mf-solidify', true),
      archMode: val('print-3mf-arch-mode', 'off'),
      archCellMm: num('print-3mf-arch-cell-mm', 1.4),
      archRecessMm: num('print-3mf-arch-recess-mm', 1.5),
      archBumpMm: num('print-3mf-arch-bump-mm', 4.5),
      removeGround: chk('print-3mf-remove-ground', false),
      removeFoliage: chk('print-3mf-remove-foliage', false),
      overhangMode: val('print-3mf-overhang-mode', 'off'),
      removeDebris: chk('print-3mf-remove-debris', true),
      fillHoles: chk('print-3mf-fill-holes', true),
      flattenStrength: num('print-3mf-flatten-strength', 0),
      smoothIters: num('print-3mf-smooth-iters', 1),
      colorMode: val('print-3mf-color-mode', 'auto'),
      islandCleanup: chk('print-3mf-island-cleanup', true),
      baseColorMode: val('print-3mf-base-color-mode', 'slot0'),
      surfaceSlots: {
        vertical: num('print-3mf-surf-vertical', 0),
        horizontal: num('print-3mf-surf-horizontal', 1),
        slanted: num('print-3mf-surf-slanted', 2),
        highFlat: num('print-3mf-surf-high-flat', -1)
      },
      windowSlot: num('print-3mf-surf-windows', -1),
      doorSlot: num('print-3mf-surf-doors', -2),
      windowSensitivity: val('print-3mf-window-sens', 'med'),
      windowRectSnap: chk('print-3mf-window-rect', true),
      flatMaxDeg: num('print-3mf-surf-flat-deg', 20),
      wallMinDeg: num('print-3mf-surf-wall-deg', 65),
      cropPolygonsRaw: this._appliedCropPolysRaw,
      crop: {
        xMinPct: 0,
        xMaxPct: 100,
        yMinPct: 0,
        yMaxPct: 100,
        zMinPct: num('print-3mf-crop-zmin', 0),
        zMaxPct: 100
      }
    };
  },

  rebuildPipeline(pipelineOpts = {}) {
    if (!this._rawMesh) return;
    const opts = this._readUiOptions();

    let geom = this.preparePrintGeometry(this._rawMesh, opts);
    if (!geom) return;
    const originalTriCount = geom.originalTriCount || Math.floor(this._rawMesh.indices.length / 3);
    this._lastScaleTransform = geom.scaleTransform || null;

    if (opts.removeFoliage) {
      geom = this.removeHuggingFoliage(geom);
    }
    if (opts.removeGround) {
      geom = this.removeGroundApron(geom, { zMinPct: opts.crop ? opts.crop.zMinPct : 0 });
    }
    if (opts.removeDebris) {
      geom = this.removeFloatingIslands(geom, 0.05);
    }
    if (opts.removeGround || opts.removeDebris) {
      const rescaled = this.rescaleGeometryToTarget(geom, opts);
      if (rescaled && rescaled.geom) {
        geom = rescaled.geom;
        if (this._lastScaleTransform && rescaled.delta) {
          const d = rescaled.delta;
          this._lastScaleTransform = {
            cx: this._lastScaleTransform.cx + d.midX / this._lastScaleTransform.scaleX,
            cy: this._lastScaleTransform.cy + d.midY / this._lastScaleTransform.scaleY,
            minZ: this._lastScaleTransform.minZ + d.minZ / this._lastScaleTransform.scaleZ,
            scaleX: this._lastScaleTransform.scaleX * d.rScaleX,
            scaleY: this._lastScaleTransform.scaleY * d.rScaleY,
            scaleZ: this._lastScaleTransform.scaleZ * d.rScaleZ
          };
        }
      }
    }
    if (opts.archMode === 'cad_lod3' || opts.archMode === 'cad_lod2') {
      geom = this.reconstructArchitecturalCadModel(geom, opts);
      this._cadState = geom && geom._cadState ? geom._cadState : null;
      this._cadRefWallIdx = -1;
      this._cadRefRoofPlane = -1;
      this._cadSelectedOpenings = [];
      this._cadDragRect = null;
      this._cadEditDrag = null;
      this._cadDeleteDrag = null;
      this._initCadEditLog(this._cadState);
    } else {
      this._cadState = null;
      this._cadEditLog = null;
      this._cadLogPanelOpen = false;
      this._cadRefWallIdx = -1;
      this._cadRefRoofPlane = -1;
      this._cadSelectedOpenings = [];
      this._cadDragRect = null;
      this._cadEditDrag = null;
      this._cadDeleteDrag = null;
      this._syncCadLogUi();
      if (opts.overhangMode && opts.overhangMode !== 'off') {
        geom = this.cleanupOverhangs(geom, { mode: opts.overhangMode });
      }
      if (opts.fillHoles) {
        geom = this.fillSmallHoles(geom, 400);
      }
      if (opts.flattenStrength > 0) {
        geom = this.flattenWallsAndRoofs(geom, { strength: opts.flattenStrength });
      }
      if (opts.smoothIters > 0) {
        geom = this.smoothMeshTaubin(geom, { iterations: opts.smoothIters });
      }
    }

    const solid = this.solidifyHeightfieldMesh(geom, opts);
    if (solid) solid.originalTriCount = originalTriCount;
    this._workingMesh = null; // topVCount is stored on _solidMesh; release duplicate geometry immediately
    this._heightGridCache = null;
    this._solidMesh = solid;

    // Sync Width X / Length Y inputs to reflect exact resulting dimensions when aspect-locked
    if (solid && solid.dimensionsMm && typeof document !== 'undefined') {
      const wEl = document.getElementById('print-3mf-max-mm');
      const lEl = document.getElementById('print-3mf-length-mm');
      if (wEl && opts.lockAspect && opts.sizeDriver !== 'width') {
        wEl.value = String(Math.round(solid.dimensionsMm.x * 10) / 10);
      }
      if (lEl && opts.lockAspect && opts.sizeDriver !== 'length') {
        lEl.value = String(Math.round(solid.dimensionsMm.y * 10) / 10);
      }
    }

    this._recolorOnly(Boolean(pipelineOpts.autoFrame));
  },

  _recolorOnly(autoFrame = false) {
    if (!this._solidMesh) return;
    const opts = this._readUiOptions();
    const q = this.quantizeTrianglesTo4Colors(this._solidMesh, {
      colorMode: opts.colorMode,
      baseColorMode: opts.baseColorMode,
      islandCleanup: opts.islandCleanup,
      customPalette: this._palette,
      preservePalette: this._customPaletteActive || opts.colorMode === 'surface_angle',
      manualOverrides: this._manualSlotOverrides,
      surfaceSlots: opts.surfaceSlots,
      windowSlot: opts.colorMode === 'surface_angle' ? opts.windowSlot : -1,
      doorSlot: opts.colorMode === 'surface_angle' ? opts.doorSlot : -2,
      windowSensitivity: opts.windowSensitivity,
      windowRectSnap: opts.windowRectSnap,
      flatMaxDeg: opts.flatMaxDeg,
      wallMinDeg: opts.wallMinDeg
    });
    if (!q) return;

    this._solidMesh.slotIds = q.slotIds;
    this._palette = q.palette;
    this._slotCounts = q.slotCounts;
    this._refreshAutoSlotNames();
    this._syncPaletteUi();
    this._updateStatsUi();
    this._renderPreviewMesh(autoFrame);
  },

  _syncPaletteUi() {
    if (typeof document === 'undefined') return;
    const total = this._slotCounts.reduce((a, b) => a + b, 0) || 1;
    for (let k = 0; k < 4; k++) {
      const picker = document.getElementById(`print-3mf-slot-color-${k}`);
      const nameInp = document.getElementById(`print-3mf-slot-name-${k}`);
      const hexEl = document.getElementById(`print-3mf-slot-hex-${k}`);
      const pctEl = document.getElementById(`print-3mf-slot-pct-${k}`);
      const barEl = document.getElementById(`print-3mf-slot-bar-${k}`);
      const pct = Math.round((this._slotCounts[k] / total) * 100);
      if (picker) picker.value = this._palette[k];
      if (nameInp && document.activeElement !== nameInp) {
        nameInp.value = this._slotNames[k] || this.getColorName(this._palette[k]);
      }
      if (hexEl) hexEl.textContent = this._palette[k];
      if (pctEl) pctEl.textContent = (this._slotCounts[k] > 0 && pct === 0) ? '<1%' : `${pct}%`;
      if (barEl) {
        barEl.style.width = `${pct}%`;
        barEl.style.background = this._palette[k];
      }
    }
    this._syncSurfaceSlotLabels();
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
    const cadMeta = this._solidMesh.archMeta;
    const cadNote = cadMeta
      ? ` <span style="color:#38bdf8;font-size:0.65rem;font-weight:600;">🏛️ CAD LoD${cadMeta.lod} (${cadMeta.roofPlaneCount} roof planes, ${cadMeta.windowCount}W/${cadMeta.doorCount}D)</span>`
      : '';
    const scaleInfo = this.getCurrentScaleInfo();
    const scalePill = scaleInfo
      ? ` <span style="color:#a78bfa;font-size:0.66rem;font-weight:700;">📏 ${scaleInfo.scaleTag}</span>`
      : '';
    statsEl.innerHTML =
      `<span><strong>${this._sourceLabel}</strong></span>` +
      `<span>📐 ${d.x.toFixed(1)} × ${d.y.toFixed(1)} × ${d.z.toFixed(1)} mm</span>` +
      scalePill +
      `<span>🔺 ${tris.toLocaleString()} tris${decimatedNote}</span>` +
      cadNote +
      badge;
    this._updateScaleReadoutUi(scaleInfo);
  },

  _updateScaleReadoutUi(scaleInfo) {
    if (typeof document === 'undefined') return;
    const readout = document.getElementById('print-3mf-scale-readout');
    const denomInp = document.getElementById('print-3mf-scale-denom');
    if (scaleInfo && denomInp && document.activeElement !== denomInp && this._sizeDriver !== 'scale') {
      denomInp.value = String(Math.max(1, Math.round(scaleInfo.scaleDenom)));
    }
    if (!readout) return;
    if (!scaleInfo) {
      readout.innerHTML = '<span>📏 Scale: <strong>--</strong></span><span style="color:#94a3b8;">Load 3D mesh for real-world scale</span>';
      return;
    }
    const stdNote = scaleInfo.isExactStandard
      ? ` <span style="color:#34d399;">(${scaleInfo.nearestStandard.shortLabel})</span>`
      : ` <span style="color:#94a3b8;">(≈${scaleInfo.nearestStandard.shortLabel})</span>`;
    const bedBadge = scaleInfo.fitsBed250
      ? '<span style="color:#34d399;font-weight:600;">✅ Fits 250mm Bed</span>'
      : `<span style="color:#fbbf24;font-weight:600;" title="Exceeds standard 250×250mm bed — split into parts in your slicer to keep exact ${scaleInfo.scaleTag} scale">⚠️ ${Math.round(scaleInfo.maxPrintXY)}mm (Split in Slicer)</span>`;
    const zWarn = Math.abs(scaleInfo.zExaggeration - 1.0) > 0.02
      ? ` <span style="color:#fbbf24;">(Z×${scaleInfo.zExaggeration.toFixed(1)})</span>` : '';
    const rm = scaleInfo.realDimensionsM;
    const rf = scaleInfo.realDimensionsFt;
    readout.innerHTML =
      `<span>📏 <strong style="color:#38bdf8;">${scaleInfo.scaleTag}</strong>${stdNote}${zWarn}</span>` +
      bedBadge +
      `<span style="width:100%;color:#94a3b8;font-size:0.60rem;">Real: ${rm.x.toFixed(1)} × ${rm.y.toFixed(1)} × ${rm.z.toFixed(1)} m (${rf.x.toFixed(1)} × ${rf.y.toFixed(1)} × ${rf.z.toFixed(1)} ft)</span>`;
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
      this._orthoCamera = new THREE.OrthographicCamera(-160, 160, 120, -120, -1000, 4000);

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

      // Live 3D brush radius indicator ring
      const ringGeom = new THREE.RingGeometry(0.88, 1.0, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.78,
        depthTest: false
      });
      this._brushCursorRing = new THREE.Mesh(ringGeom, ringMat);
      this._brushCursorRing.visible = false;
      this._brushCursorRing.renderOrder = 10;
      this._brushCursorRing.scale.set(this._brushRadiusMm, this._brushRadiusMm, 1);
      this._previewScene.add(this._brushCursorRing);
    }

    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width || 420));
    const h = Math.max(200, Math.floor(rect.height || 300));
    this._previewRenderer.setSize(w, h, false);
    this._previewCamera.aspect = w / h;
    this._previewCamera.updateProjectionMatrix();
    this._updatePreviewCamera();
  },

  _getActiveCamera() {
    return (this._topDownMode && this._orthoCamera) ? this._orthoCamera : this._previewCamera;
  },

  _updatePreviewCamera() {
    if (!this._previewCamera) return;
    const o = this._previewOrbit;
    if (this._topDownMode && this._orthoCamera) {
      const aspect = this._previewCamera.aspect || 1.4;
      const halfH = Math.max(12, Math.min(450, this._orthoHalfExtent || 155));
      const halfW = halfH * aspect;
      this._orthoCamera.left = -halfW;
      this._orthoCamera.right = halfW;
      this._orthoCamera.top = halfH;
      this._orthoCamera.bottom = -halfH;
      this._orthoCamera.position.set(o.targetX, o.targetY, 800);
      this._orthoCamera.up.set(0, 1, 0);
      this._orthoCamera.lookAt(o.targetX, o.targetY, 0);
      this._orthoCamera.updateProjectionMatrix();
    } else {
      const sinP = Math.sin(o.phi);
      this._previewCamera.position.set(
        o.targetX + o.radius * sinP * Math.cos(o.theta),
        o.targetY + o.radius * sinP * Math.sin(o.theta),
        o.targetZ + o.radius * Math.cos(o.phi)
      );
      this._previewCamera.up.set(0, 0, 1);
      this._previewCamera.lookAt(o.targetX, o.targetY, o.targetZ);
    }
    if (this._previewRenderer && this._previewScene) {
      this._previewRenderer.render(this._previewScene, this._getActiveCamera());
    }
  },

  _renderPreviewMesh(autoFrame = false) {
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

    const solidifyOn = this._readUiOptions().solidify;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.06,
      flatShading: true,
      side: solidifyOn ? THREE.FrontSide : THREE.DoubleSide
    });
    this._previewMesh = new THREE.Mesh(geom, mat);
    this._previewScene.add(this._previewMesh);

    // Only auto-frame camera when explicitly requested (new mesh / cut / bed preset) — NEVER on brush strokes!
    if (autoFrame) {
      const d = this._solidMesh.dimensionsMm;
      const span = Math.max(d.x, d.y, d.z, 60);
      this._previewOrbit.targetX = 0;
      this._previewOrbit.targetY = 0;
      this._previewOrbit.targetZ = d.z * 0.35;
      this._previewOrbit.radius = span * 1.65;
      this._orthoHalfExtent = Math.max(d.x, d.y, 60) * 0.65;
    }
    this._renderPolyOverlay();
    this._updatePreviewCamera();
  },

  _syncPreviewGeometryPositions() {
    if (!this._previewMesh || !this._solidMesh) return;
    const posAttr = this._previewMesh.geometry.attributes.position;
    if (!posAttr) return;
    const arr = posAttr.array;
    const triCount = Math.floor(this._solidMesh.indices.length / 3);
    const src = this._solidMesh.positions;
    const idx = this._solidMesh.indices;
    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3] * 3;
      const ib = idx[t * 3 + 1] * 3;
      const ic = idx[t * 3 + 2] * 3;
      const off = t * 9;
      arr[off] = src[ia]; arr[off + 1] = src[ia + 1]; arr[off + 2] = src[ia + 2];
      arr[off + 3] = src[ib]; arr[off + 4] = src[ib + 1]; arr[off + 5] = src[ib + 2];
      arr[off + 6] = src[ic]; arr[off + 7] = src[ic + 1]; arr[off + 8] = src[ic + 2];
    }
    posAttr.needsUpdate = true;
    this._previewMesh.geometry.computeVertexNormals();
    this._previewMesh.geometry.computeBoundingSphere();
    this._updatePreviewCamera();
  },

  _renderPolyOverlay() {
    if (!this._previewScene || typeof THREE === 'undefined') return;
    if (this._polyOverlayGroup) {
      this._previewScene.remove(this._polyOverlayGroup);
      this._polyOverlayGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
      });
      this._polyOverlayGroup = null;
    }
    const hasKeepPolys = Array.isArray(this._draftCropPolys) && this._draftCropPolys.length > 0;
    const hasManualPoly = Array.isArray(this._draftCropPoly) && this._draftCropPoly.length > 0;
    if (!hasKeepPolys && !hasManualPoly) return;

    const grp = new THREE.Group();
    const zLift = (this._solidMesh && this._solidMesh.dimensionsMm ? this._solidMesh.dimensionsMm.z : 40) + 2.5;

    // Render auto-detected Keep Object outline(s)
    if (hasKeepPolys) {
      for (let pi = 0; pi < this._draftCropPolys.length; pi++) {
        const poly = this._draftCropPolys[pi];
        if (!poly || poly.length < 3) continue;
        const loopPts = poly.map(p => new THREE.Vector3(p.x, p.y, zLift));
        loopPts.push(new THREE.Vector3(poly[0].x, poly[0].y, zLift));
        const lineGeom = new THREE.BufferGeometry().setFromPoints(loopPts);
        const lineMat = new THREE.LineBasicMaterial({ color: 0x34d399, depthTest: false });
        const line = new THREE.Line(lineGeom, lineMat);
        line.renderOrder = 22;
        grp.add(line);
      }
    }

    if (hasManualPoly) {
      const pts = this._draftCropPoly;
      const linePts = pts.map(p => new THREE.Vector3(p.x, p.y, zLift));
      if (pts.length >= 3) {
        linePts.push(new THREE.Vector3(pts[0].x, pts[0].y, zLift));
      }
      if (linePts.length >= 2) {
        const lineGeom = new THREE.BufferGeometry().setFromPoints(linePts);
        const lineMat = new THREE.LineBasicMaterial({ color: 0x34d399, depthTest: false });
        const line = new THREE.Line(lineGeom, lineMat);
        line.renderOrder = 20;
        grp.add(line);
      }

      if (this._draftHoverPt && pts.length >= 1) {
        const last = pts[pts.length - 1];
        const rbGeom = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(last.x, last.y, zLift),
          new THREE.Vector3(this._draftHoverPt.x, this._draftHoverPt.y, zLift)
        ]);
        const rbMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.75, depthTest: false });
        const rb = new THREE.Line(rbGeom, rbMat);
        rb.renderOrder = 20;
        grp.add(rb);
      }

      const dotRadius = Math.max(1.8, (this._orthoHalfExtent || 150) * 0.022);
      for (let i = 0; i < pts.length; i++) {
        const dotGeom = new THREE.CircleGeometry(i === 0 ? dotRadius * 1.35 : dotRadius, 16);
        const dotMat = new THREE.MeshBasicMaterial({
          color: i === 0 ? 0xfbbf24 : 0x38bdf8,
          side: THREE.DoubleSide,
          depthTest: false
        });
        const dot = new THREE.Mesh(dotGeom, dotMat);
        dot.position.set(pts[i].x, pts[i].y, zLift + 0.5);
        dot.renderOrder = 25;
        grp.add(dot);
      }
    }

    this._polyOverlayGroup = grp;
    this._previewScene.add(grp);
    this._updatePreviewCamera();
  },

  _screenToPlateXY(e) {
    if (typeof THREE === 'undefined' || typeof document === 'undefined') return null;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    const cam = this._getActiveCamera();
    if (!canvas || !cam) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const hit = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(plane, hit)) {
      return { x: hit.x, y: hit.y };
    }
    return null;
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

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      this._isPointerDown = true;
      this._lastPointer = { x: e.clientX, y: e.clientY };

      // Middle-click or Shift+Right-click pans; Right-click or Alt+Left-click orbits (or pans in Top View)
      if (e.button === 1 || (e.button === 2 && e.shiftKey)) {
        this._pointerMode = 'pan';
        return;
      }
      if (e.button === 2 || (e.button === 0 && e.altKey)) {
        this._pointerMode = this._topDownMode ? 'pan' : 'orbit';
        return;
      }
      if (e.button !== 0) return;

      this._pointerMode = 'tool';
      if (this._activeTool === 'orbit') {
        this._pointerMode = this._topDownMode ? 'pan' : 'orbit';
        return;
      }

      if (this._activeTool === 'keepobj') {
        const pt = this._screenToPlateXY(e);
        if (!pt) return;
        this.selectObjectAtPoint(pt.x, pt.y, Boolean(e.shiftKey));
        return;
      }

      if (this._activeTool === 'polycut') {
        const pt = this._screenToPlateXY(e);
        if (!pt) return;
        // Close & apply if user clicks near the first vertex with >= 3 points
        if (this._draftCropPoly.length >= 3) {
          const first = this._draftCropPoly[0];
          const closeTol = Math.max(5, (this._orthoHalfExtent || 150) * 0.05);
          if (Math.hypot(pt.x - first.x, pt.y - first.y) <= closeTol) {
            this.applyPolygonCut();
            return;
          }
        }
        this._draftCropPoly.push(pt);
        this._renderPolyOverlay();
        this._updatePolyCutBarUi();
        return;
      }

      if (this._activeTool === 'alignwall' || this._activeTool === 'addwindow' ||
          this._activeTool === 'editopening' || this._activeTool === 'mergeroof' || this._activeTool === 'caddelete') {
        this._handleCadPointerDown(e);
        return;
      }

      // Brush tools (paint / erase / smooth): push undo only if raycast hits the mesh
      this._applyBrushAtEvent(e, true);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this._activeTool === 'polycut' && !this._isPointerDown) {
        this._draftHoverPt = this._screenToPlateXY(e);
        if (this._draftCropPoly.length > 0) this._renderPolyOverlay();
        return;
      }

      if (!this._isPointerDown) {
        if (this._activeTool === 'paint' || this._activeTool === 'erase' || this._activeTool === 'smooth') {
          this._updateBrushCursorAtEvent(e);
        }
        return;
      }

      const dx = e.clientX - this._lastPointer.x;
      const dy = e.clientY - this._lastPointer.y;
      this._lastPointer = { x: e.clientX, y: e.clientY };

      if (this._pointerMode === 'orbit') {
        this._previewOrbit.theta -= dx * 0.008;
        this._previewOrbit.phi = Math.max(0.08, Math.min(Math.PI * 0.49, this._previewOrbit.phi - dy * 0.008));
        this._updatePreviewCamera();
      } else if (this._pointerMode === 'pan') {
        const panScale = this._topDownMode
          ? ((this._orthoHalfExtent || 150) * 2) / Math.max(200, canvas.clientHeight || 300)
          : (this._previewOrbit.radius * 0.0022);
        if (this._topDownMode) {
          this._previewOrbit.targetX -= dx * panScale;
          this._previewOrbit.targetY += dy * panScale;
        } else {
          const sinT = Math.sin(this._previewOrbit.theta);
          const cosT = Math.cos(this._previewOrbit.theta);
          this._previewOrbit.targetX += (-dx * sinT - dy * cosT) * panScale;
          this._previewOrbit.targetY += (dx * cosT - dy * sinT) * panScale;
        }
        this._updatePreviewCamera();
      } else if ((this._activeTool === 'addwindow' && this._cadDragStart) ||
          (this._activeTool === 'editopening' && this._cadEditDrag) ||
          (this._activeTool === 'caddelete' && this._cadDeleteDrag)) {
        this._handleCadPointerMove(e);
      } else if (this._activeTool === 'paint' || this._activeTool === 'erase' || this._activeTool === 'smooth') {
        this._applyBrushAtEvent(e, false);
      }
    });

    canvas.addEventListener('dblclick', (e) => {
      if (this._activeTool === 'keepobj' && this._draftCropPolys.length > 0) {
        this.applyKeepObjectCut();
      } else if (this._activeTool === 'polycut' && this._draftCropPoly.length >= 3) {
        this.applyPolygonCut();
      } else if (this._activeTool === 'alignwall') {
        const hit = this._raycastCadTarget(e);
        if (hit && hit.wallIdx >= 0) this.autoFlushCadBumpOut(hit.wallIdx);
      } else if (this._activeTool === 'mergeroof') {
        const hit = this._raycastCadTarget(e);
        if (hit && hit.planeId >= 0) {
          this.autoMergeCadRoofFacet(hit.planeId);
          this._syncCadToolBarUi();
        }
      }
    });

    const stopPtr = (e) => {
      if ((this._activeTool === 'addwindow' && this._cadDragStart) ||
          (this._activeTool === 'editopening' && this._cadEditDrag) ||
          (this._activeTool === 'caddelete' && this._cadDeleteDrag)) {
        this._handleCadPointerUp(e);
      }
      this._isPointerDown = false;
    };
    canvas.addEventListener('pointerup', stopPtr);
    canvas.addEventListener('pointerleave', () => {
      this._isPointerDown = false;
      if (this._brushCursorRing && this._brushCursorRing.visible) {
        this._brushCursorRing.visible = false;
        this._updatePreviewCamera();
      }
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = 1 + e.deltaY * 0.001;
      if (this._topDownMode) {
        this._orthoHalfExtent = Math.max(12, Math.min(450, (this._orthoHalfExtent || 155) * factor));
      } else {
        this._previewOrbit.radius = Math.max(15, Math.min(1400, this._previewOrbit.radius * factor));
      }
      this._updatePreviewCamera();
    }, { passive: false });
  },

  _updateBrushCursorAtEvent(e) {
    if (!this._brushCursorRing || !this._previewMesh || typeof THREE === 'undefined') return;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    const cam = this._getActiveCamera();
    if (!canvas || !cam) return;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const hits = raycaster.intersectObject(this._previewMesh, false);
    if (hits && hits.length > 0) {
      const pt = hits[0].point;
      this._brushCursorRing.position.set(pt.x, pt.y, pt.z + 0.6);
      this._brushCursorRing.scale.set(this._brushRadiusMm, this._brushRadiusMm, 1);
      this._brushCursorRing.visible = true;
      this._updatePreviewCamera();
    } else if (this._brushCursorRing.visible) {
      this._brushCursorRing.visible = false;
      this._updatePreviewCamera();
    }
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
    if (snap && snap.type === 'cad' && this._cadState) {
      this._cadState.grid.occ.set(snap.occ);
      if (snap.vertU && this._cadState.grid.vertU) this._cadState.grid.vertU.set(snap.vertU);
      if (snap.vertV && this._cadState.grid.vertV) this._cadState.grid.vertV.set(snap.vertV);
      this._cadState.roofData.label.set(snap.label);
      this._cadState.roofData.cornersZ.set(snap.cornersZ);
      this._cadState.facadeData = {
        walls: snap.walls,
        edgeToWall: new Map(snap.edgeToWallEntries),
        totalWindows: snap.totalWindows,
        totalDoors: snap.totalDoors
      };
      this._cadState.opts.archMode = snap.lodOverride;
      this._cadRefWallIdx = -1;
      this._cadRefRoofPlane = -1;
      this._cadSelectedOpenings = [];
      if (this._cadEditLog && Array.isArray(this._cadEditLog.entries) && Number.isFinite(snap.cadLogSeq)) {
        for (let i = 0; i < this._cadEditLog.entries.length; i++) {
          if (this._cadEditLog.entries[i].seq > snap.cadLogSeq) {
            this._cadEditLog.entries[i].undone = true;
          }
        }
        this._scheduleCadEditLogPersist();
      }
      this._rebuildFromCadState();
      this._syncCadToolBarUi();
      this._syncCadLogUi();
      this._updateUndoButton();
      return;
    }
    this._solidMesh.positions.set(snap.positions);
    this._solidMesh.slotIds.set(snap.slotIds);
    this._recomputeSlotCounts();
    this._syncPaletteUi();
    this._renderPreviewMesh();
    this._updateUndoButton();
  },

  _raycastCadTarget(e) {
    if (!this._cadState || !this._previewMesh || !this._solidMesh || typeof THREE === 'undefined') return null;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    const cam = this._getActiveCamera();
    if (!canvas || !cam) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const hits = raycaster.intersectObject(this._previewMesh, false);
    if (!hits || hits.length === 0) return null;

    const pt = hits[0].point;
    const triIdx = hits[0].faceIndex;
    const cs = this._cadState;
    const cosN = Math.cos(-cs.yawRad), sinN = Math.sin(-cs.yawRad);
    const dx = pt.x - cs.centerXY.x, dy = pt.y - cs.centerXY.y;
    const u = dx * cosN - dy * sinN;
    const v = dx * sinN + dy * cosN;
    const z = pt.z;

    const role = (this._solidMesh.triArchRole && triIdx < this._solidMesh.triArchRole.length)
      ? this._solidMesh.triArchRole[triIdx] : 1;

    // Identify roof plane if roof hit
    const { W, H, cellMm, gridU0, gridV0, occ } = cs.grid;
    const gi = Math.max(0, Math.min(W - 1, Math.floor((u - gridU0) / cellMm)));
    const gj = Math.max(0, Math.min(H - 1, Math.floor((v - gridV0) / cellMm)));
    const planeId = occ[gj * W + gi] ? cs.roofData.label[gj * W + gi] : -1;

    // Identify nearest CAD exterior or dormer step-wall & column (respecting vertical elevation band [minZ..maxZ])
    const walls = cs.facadeData.walls || [];
    let wallIdx = -1, bestDist = Math.max(5.0, cellMm * 3.5), bestCol = 0;
    for (let wi = 0; wi < walls.length; wi++) {
      const w = walls[wi];
      const wMinZ = w.isStepWall ? ((w.minZ || 0) - 2.0) : -2.0;
      if (z < wMinZ || z > w.maxZ + 2.0) continue;
      const coord = (w.nx !== 0) ? u : v;
      const d = Math.abs(coord - w.planeCoord);
      if (d > bestDist) continue;
      const sCoord = (w.nx !== 0) ? v : u;
      const sLocal = (sCoord - w.sOrigin) * w.sSign;
      if (sLocal < -cellMm || sLocal > w.nCols * cellMm + cellMm) continue;
      bestDist = d;
      wallIdx = wi;
      bestCol = Math.max(0, Math.min(w.nCols - 1, Math.floor(sLocal / cellMm)));
    }

    let openingIdx = -1;
    if (wallIdx >= 0 && walls[wallIdx].openings) {
      const ops = walls[wallIdx].openings;
      for (let k = 0; k < ops.length; k++) {
        const op = ops[k];
        if (bestCol >= op.c0 - 1 && bestCol <= op.c1 + 1 && z >= op.z0 - 1.5 && z <= op.z1 + 1.5) {
          openingIdx = k; break;
        }
      }
    }
    return { pt, triIdx, role, u, v, z, wallIdx, col: bestCol, openingIdx, planeId };
  },

  _handleCadPointerDown(e) {
    const hit = this._raycastCadTarget(e);
    if (!hit) return;

    if (this._activeTool === 'alignwall') {
      if (hit.wallIdx < 0) return;
      if (e.shiftKey) {
        this.autoFlushCadBumpOut(hit.wallIdx);
        this._syncCadToolBarUi();
        return;
      }
      if (this._cadRefWallIdx < 0 || this._cadRefWallIdx === hit.wallIdx) {
        this._cadRefWallIdx = hit.wallIdx;
        this._renderCadOverlay();
        this._syncCadToolBarUi();
      } else {
        const res = this.applyCadWallAlignment(this._cadRefWallIdx, hit.wallIdx);
        if (!res && typeof showToast === 'function') {
          showToast('Select two parallel walls facing the same side (or Shift+Click / Double-Click a bump-out to auto-flush).', 'warning');
        }
        this._syncCadToolBarUi();
      }
      return;
    }

    if (this._activeTool === 'mergeroof') {
      if (hit.planeId < 0) return;
      if (e.shiftKey) {
        this.autoMergeCadRoofFacet(hit.planeId);
        this._syncCadToolBarUi();
        return;
      }
      if (this._cadRefRoofPlane < 0 || this._cadRefRoofPlane === hit.planeId) {
        this._cadRefRoofPlane = hit.planeId;
        this._renderCadOverlay();
        this._syncCadToolBarUi();
      } else {
        this.applyCadRoofMerge(this._cadRefRoofPlane, hit.planeId);
        this._syncCadToolBarUi();
      }
      return;
    }

    if (this._activeTool === 'caddelete') {
      const delMode = (typeof document !== 'undefined' && document.getElementById('print-3mf-cad-delete-target'))
        ? document.getElementById('print-3mf-cad-delete-target').value : 'opening';
      if (delMode === 'block') {
        this._cadDeleteDrag = { u0: hit.u, v0: hit.v, u1: hit.u, v1: hit.v, z: hit.z };
        this._renderCadOverlay();
      } else if (hit.wallIdx >= 0 && hit.openingIdx >= 0) {
        this.removeCadWallOpening(hit.wallIdx, hit.openingIdx);
        this._syncCadToolBarUi();
      }
      return;
    }

    if (this._activeTool === 'editopening') {
      if (hit.wallIdx < 0 || hit.openingIdx < 0) {
        if (!e.shiftKey) {
          this._cadSelectedOpenings = [];
          this._renderCadOverlay();
          this._syncCadToolBarUi();
        }
        return;
      }
      const keyMatch = (s) => s.wallIdx === hit.wallIdx && s.openingIdx === hit.openingIdx;
      const existingIdx = (this._cadSelectedOpenings || []).findIndex(keyMatch);
      if (e.shiftKey) {
        if (existingIdx >= 0) this._cadSelectedOpenings.splice(existingIdx, 1);
        else this._cadSelectedOpenings.push({ wallIdx: hit.wallIdx, openingIdx: hit.openingIdx });
      } else {
        if (existingIdx < 0) {
          this._cadSelectedOpenings = [{ wallIdx: hit.wallIdx, openingIdx: hit.openingIdx }];
        }
        // Start direct 3D edge-resize or center-move drag on the clicked opening
        const w = this._cadState.facadeData.walls[hit.wallIdx];
        const op = w && w.openings ? w.openings[hit.openingIdx] : null;
        if (op) {
          const spanC = Math.max(1, op.c1 - op.c0);
          const spanZ = Math.max(1.5, op.z1 - op.z0);
          const nearL = Math.abs(hit.col - op.c0) <= Math.max(1, spanC * 0.22);
          const nearR = Math.abs(hit.col - op.c1) <= Math.max(1, spanC * 0.22);
          const nearB = Math.abs(hit.z - op.z0) <= Math.max(1.8, spanZ * 0.22);
          const nearT = Math.abs(hit.z - op.z1) <= Math.max(1.8, spanZ * 0.22);
          let dragMode = 'move';
          if (nearL || nearR || nearB || nearT) {
            dragMode = 'resize';
          }
          this._cadEditDrag = {
            wallIdx: hit.wallIdx,
            openingIdx: hit.openingIdx,
            mode: dragMode,
            edgeL: nearL && !nearR,
            edgeR: nearR,
            edgeB: nearB && !nearT && op.role !== 4,
            edgeT: nearT,
            startCol: hit.col,
            startZ: hit.z,
            orig: { c0: op.c0, c1: op.c1, z0: op.z0, z1: op.z1, role: op.role },
            cur: { c0: op.c0, c1: op.c1, z0: op.z0, z1: op.z1 },
            moved: false
          };
        }
      }
      this._renderCadOverlay();
      this._syncCadToolBarUi();
      return;
    }

    if (this._activeTool === 'addwindow') {
      if (hit.wallIdx < 0) return;
      const sub = (typeof document !== 'undefined' && document.getElementById('print-3mf-cad-open-type'))
        ? document.getElementById('print-3mf-cad-open-type').value : 'window';
      if (sub === 'remove' || e.shiftKey) {
        if (hit.openingIdx >= 0) this.removeCadWallOpening(hit.wallIdx, hit.openingIdx);
        return;
      }
      this._cadDragStart = { wallIdx: hit.wallIdx, col: hit.col, z: hit.z, sub };
      this._cadDragRect = { wallIdx: hit.wallIdx, c0: hit.col, c1: hit.col, z0: hit.z, z1: hit.z };
    }
  },

  _handleCadPointerMove(e) {
    if (this._cadDeleteDrag) {
      const hit = this._raycastCadTarget(e);
      if (!hit) return;
      this._cadDeleteDrag.u1 = hit.u;
      this._cadDeleteDrag.v1 = hit.v;
      this._renderCadOverlay();
      return;
    }
    if (this._cadEditDrag) {
      const hit = this._raycastCadTarget(e);
      if (!hit || hit.wallIdx !== this._cadEditDrag.wallIdx) return;
      const d = this._cadEditDrag;
      const dc = hit.col - d.startCol;
      const dz = hit.z - d.startZ;
      if (Math.abs(dc) < 1 && Math.abs(dz) < 0.8) return;
      d.moved = true;
      let { c0, c1, z0, z1 } = d.orig;
      if (d.mode === 'move') {
        c0 += dc; c1 += dc;
        if (d.orig.role !== 4) { z0 += dz; z1 += dz; }
      } else {
        if (d.edgeL) c0 = Math.min(c1 - 1, c0 + dc);
        if (d.edgeR) c1 = Math.max(c0 + 1, c1 + dc);
        if (d.edgeB) z0 = Math.min(z1 - 2.0, z0 + dz);
        if (d.edgeT) z1 = Math.max(z0 + 2.0, z1 + dz);
      }
      d.cur = { c0, c1, z0, z1 };
      this._cadDragRect = { wallIdx: d.wallIdx, c0, c1, z0, z1 };
      this._renderCadOverlay();
      return;
    }
    if (!this._cadDragStart) return;
    const hit = this._raycastCadTarget(e);
    if (!hit || hit.wallIdx !== this._cadDragStart.wallIdx) return;
    this._cadDragRect = {
      wallIdx: this._cadDragStart.wallIdx,
      c0: Math.min(this._cadDragStart.col, hit.col),
      c1: Math.max(this._cadDragStart.col, hit.col),
      z0: Math.min(this._cadDragStart.z, hit.z),
      z1: Math.max(this._cadDragStart.z, hit.z)
    };
    this._renderCadOverlay();
  },

  _handleCadPointerUp(e) {
    if (this._cadDeleteDrag) {
      const d = this._cadDeleteDrag;
      this._cadDeleteDrag = null;
      const pad = Math.max(1.5, (this._cadState ? this._cadState.grid.cellMm : 1.4) * 1.2);
      const uSpan = Math.abs(d.u1 - d.u0), vSpan = Math.abs(d.v1 - d.v0);
      const u0 = uSpan < pad ? d.u0 - pad : Math.min(d.u0, d.u1);
      const u1 = uSpan < pad ? d.u0 + pad : Math.max(d.u0, d.u1);
      const v0 = vSpan < pad ? d.v0 - pad : Math.min(d.v0, d.v1);
      const v1 = vSpan < pad ? d.v0 + pad : Math.max(d.v0, d.v1);
      this.deleteCadFootprintCells(u0, v0, u1, v1);
      this._renderCadOverlay();
      this._syncCadToolBarUi();
      return;
    }
    if (this._cadEditDrag) {
      const d = this._cadEditDrag;
      this._cadEditDrag = null;
      this._cadDragRect = null;
      if (d.moved) {
        this.updateCadWallOpening(d.wallIdx, d.openingIdx, d.cur);
      }
      this._renderCadOverlay();
      this._syncCadToolBarUi();
      return;
    }
    const start = this._cadDragStart;
    const rect = this._cadDragRect;
    this._cadDragStart = null;
    this._cadDragRect = null;
    this._renderCadOverlay();
    if (!start) return;

    const kind = start.sub || 'window';
    const isGarage = kind === 'garage1' || kind === 'garage2' || kind === 'garage';
    const role = (kind === 'door' || isGarage) ? 4 : 3;
    const wEl = typeof document !== 'undefined' ? document.getElementById('print-3mf-cad-win-w') : null;
    const hEl = typeof document !== 'undefined' ? document.getElementById('print-3mf-cad-win-h') : null;
    const snapEl = typeof document !== 'undefined' ? document.getElementById('print-3mf-cad-snap-story') : null;
    const snapStory = snapEl ? Boolean(snapEl.checked) : true;

    const draggedCols = rect ? (rect.c1 - rect.c0) : 0;
    const draggedZ = rect ? (rect.z1 - rect.z0) : 0;
    if (rect && draggedCols >= 2 && draggedZ >= 2.5) {
      this.addCadWallOpening(start.wallIdx, { role, kind, c0: rect.c0, c1: rect.c1, z0: rect.z0, z1: rect.z1, snapStory: false });
    } else {
      const defW = kind === 'garage2' ? 40 : (isGarage ? 22 : (role === 4 ? 9 : 10));
      const defH = role === 4 ? 18 : 12;
      this.addCadWallOpening(start.wallIdx, {
        role,
        kind,
        cCenter: start.col,
        zCenter: start.z,
        widthMm: wEl ? parseFloat(wEl.value) : defW,
        heightMm: hEl ? parseFloat(hEl.value) : defH,
        snapStory
      });
    }
  },

  _renderCadOverlay() {
    if (!this._previewScene || typeof THREE === 'undefined') return;
    if (this._cadOverlayGroup) {
      this._previewScene.remove(this._cadOverlayGroup);
      this._cadOverlayGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
      });
      this._cadOverlayGroup = null;
    }
    if (!this._cadState) return;
    const cs = this._cadState;
    const hasWallRef = this._cadRefWallIdx >= 0 && cs.facadeData.walls && cs.facadeData.walls[this._cadRefWallIdx];
    const hasDrag = Boolean(this._cadDragRect && cs.facadeData.walls && cs.facadeData.walls[this._cadDragRect.wallIdx]);
    const hasSel = Array.isArray(this._cadSelectedOpenings) && this._cadSelectedOpenings.length > 0;
    const hasDelDrag = Boolean(this._cadDeleteDrag);
    if (!hasWallRef && !hasDrag && !hasSel && !hasDelDrag) return;

    const grp = new THREE.Group();
    const cosY = Math.cos(cs.yawRad), sinY = Math.sin(cs.yawRad);
    const toWorld = (u, v, z) => new THREE.Vector3(cs.centerXY.x + u * cosY - v * sinY, cs.centerXY.y + u * sinY + v * cosY, z);
    const cellMm = cs.grid.cellMm;

    const addWallRectLine = (w, c0, c1, z0, z1, colorHex) => {
      const s0 = w.sOrigin + w.sSign * c0 * cellMm;
      const s1 = w.sOrigin + w.sSign * (c1 + 1) * cellMm;
      const pOff = w.planeCoord + (w.nx !== 0 ? w.nx : w.ny) * 0.7;
      const mk = (s, z) => (w.nx !== 0 ? toWorld(pOff, s, z) : toWorld(s, pOff, z));
      const pts = [mk(s0, z0), mk(s1, z0), mk(s1, z1), mk(s0, z1), mk(s0, z0)];
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({ color: colorHex, depthTest: false });
      const line = new THREE.Line(geom, mat);
      line.renderOrder = 30;
      grp.add(line);
    };

    if (hasWallRef) {
      const w = cs.facadeData.walls[this._cadRefWallIdx];
      addWallRectLine(w, 0, w.nCols - 1, w.isStepWall ? (w.minZ || 0.5) : 0.5, w.maxZ, 0x38bdf8);
    }
    if (hasSel) {
      for (let i = 0; i < this._cadSelectedOpenings.length; i++) {
        const s = this._cadSelectedOpenings[i];
        const w = cs.facadeData.walls && cs.facadeData.walls[s.wallIdx];
        const op = w && w.openings ? w.openings[s.openingIdx] : null;
        if (op) addWallRectLine(w, op.c0, op.c1, op.z0, op.z1, i === 0 ? 0x38bdf8 : 0xfbbf24);
      }
    }
    if (hasDrag) {
      const r = this._cadDragRect;
      addWallRectLine(cs.facadeData.walls[r.wallIdx], r.c0, r.c1, r.z0, r.z1, 0x34d399);
    }
    if (hasDelDrag) {
      const d = this._cadDeleteDrag;
      const zHi = (this._solidMesh && this._solidMesh.dimensionsMm ? this._solidMesh.dimensionsMm.z : 60) + 1.5;
      const u0 = Math.min(d.u0, d.u1), u1 = Math.max(d.u0, d.u1);
      const v0 = Math.min(d.v0, d.v1), v1 = Math.max(d.v0, d.v1);
      const pts = [toWorld(u0, v0, zHi), toWorld(u1, v0, zHi), toWorld(u1, v1, zHi), toWorld(u0, v1, zHi), toWorld(u0, v0, zHi)];
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({ color: 0xf87171, depthTest: false });
      const line = new THREE.Line(geom, mat);
      line.renderOrder = 32;
      grp.add(line);
    }

    this._cadOverlayGroup = grp;
    this._previewScene.add(grp);
    this._updatePreviewCamera();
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

  _applyBrushAtEvent(e, pushUndoOnHit = false) {
    if (!this._previewMesh || !this._solidMesh || typeof THREE === 'undefined') return;
    const canvas = document.getElementById('print-3mf-preview-canvas');
    const cam = this._getActiveCamera();
    if (!canvas || !cam) return;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    const hits = raycaster.intersectObject(this._previewMesh, false);
    if (!hits || hits.length === 0) return;

    if (pushUndoOnHit) this._pushUndoSnapshot();

    const pt = hits[0].point;
    if (this._brushCursorRing) {
      this._brushCursorRing.position.set(pt.x, pt.y, pt.z + 0.6);
      this._brushCursorRing.visible = true;
    }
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
      // Erase flattens an unwanted bump/car/bush down to plinth base height and blends erased base triangles into Slot 1;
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
        // When erasing down to the flat base, recolor flattened triangles to Slot 1 so deleted clutter leaves no stain
        let colorChanged = false;
        if (this._activeTool === 'erase' && this._solidMesh.slotIds) {
          if (!this._manualSlotOverrides || this._manualSlotOverrides.length !== topCount) {
            this._manualSlotOverrides = new Int8Array(topCount);
            this._manualSlotOverrides.fill(-1);
          }
          const flatThresh = baseMm + 0.25;
          for (let t = 0; t < topCount; t++) {
            const ia = this._solidMesh.indices[t * 3] * 3;
            const ib = this._solidMesh.indices[t * 3 + 1] * 3;
            const ic = this._solidMesh.indices[t * 3 + 2] * 3;
            if (pos[ia + 2] <= flatThresh && pos[ib + 2] <= flatThresh && pos[ic + 2] <= flatThresh) {
              const cx = (pos[ia] + pos[ib] + pos[ic]) / 3 - pt.x;
              const cy = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3 - pt.y;
              if (cx * cx + cy * cy <= rSq * 1.15 && this._solidMesh.slotIds[t] !== 0) {
                this._solidMesh.slotIds[t] = 0;
                this._manualSlotOverrides[t] = 0;
                colorChanged = true;
              }
            }
          }
        }
        this._syncPreviewGeometryPositions();
        if (colorChanged) {
          this._recomputeSlotCounts();
          this._updatePreviewVertexColors();
        }
      }
    }
  },

  async download3mf() {
    if (!this._solidMesh || !this._solidMesh.slotIds) {
      if (typeof showToast === 'function') showToast('Load or reconstruct a 3D mesh first.', 'warning');
      return;
    }
    const btn = (typeof document !== 'undefined') ? document.getElementById('btn-print-3mf-export') : null;
    const origHtml = btn ? btn.innerHTML : null;
    this.setBusy(true, 'Packaging 4-Color .3MF...', 'Writing triangle paint groups & compressing archive', btn);
    if (btn) btn.innerHTML = '⏳ Packaging .3MF...';
    try {
      await this._yieldForPaint();
      const safeName = this._sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      const scaleInfo = this.getCurrentScaleInfo();
      const scaleSuffix = scaleInfo ? `_${scaleInfo.fileSlug}` : '';
      const blob = await this.exportTo3mfArchive(this._solidMesh, this._solidMesh.slotIds, this._palette, {
        modelName: `${safeName}${scaleSuffix}`,
        slotNames: this._slotNames,
        scaleSummary: scaleInfo ? scaleInfo.summaryText : '',
        outputType: 'blob'
      });
      this._triggerDownload(blob, `${safeName}${scaleSuffix}_4color.3mf`);
      if (typeof showToast === 'function') {
        showToast('🖨️ Exported 4-Color .3mf ready for Anycubic Slicer Next / Creality Print / OrcaSlicer / Bambu Studio!', 'success');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`3MF export failed: ${err.message}`, 'error');
    } finally {
      if (btn && origHtml !== null) btn.innerHTML = origHtml;
      this.setBusy(false, '', '', btn);
    }
  },

  async downloadMultiStlZip() {
    if (!this._solidMesh || !this._solidMesh.slotIds) {
      if (typeof showToast === 'function') showToast('Load or reconstruct a 3D mesh first.', 'warning');
      return;
    }
    const btn = (typeof document !== 'undefined') ? document.getElementById('btn-print-3mf-export-stl') : null;
    const origHtml = btn ? btn.innerHTML : null;
    this.setBusy(true, 'Packaging 4-Part Multi-STL ZIP...', 'Generating aligned STL parts & compressing archive', btn);
    if (btn) btn.innerHTML = '⏳ Packaging ZIP...';
    try {
      await this._yieldForPaint();
      const safeName = this._sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      const scaleInfo = this.getCurrentScaleInfo();
      const scaleSuffix = scaleInfo ? `_${scaleInfo.fileSlug}` : '';
      const blob = await this.exportToMultiStlZip(this._solidMesh, this._solidMesh.slotIds, this._palette, {
        modelName: `${safeName}${scaleSuffix}`,
        slotNames: this._slotNames,
        scaleSummary: scaleInfo ? scaleInfo.summaryText : '',
        outputType: 'blob'
      });
      this._triggerDownload(blob, `${safeName}${scaleSuffix}_4color_stls.zip`);
      if (typeof showToast === 'function') {
        showToast('📦 Exported 4-Part Multi-STL ZIP with filament color legend!', 'success');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Multi-STL export failed: ${err.message}`, 'error');
    } finally {
      if (btn && origHtml !== null) btn.innerHTML = origHtml;
      this.setBusy(false, '', '', btn);
    }
  },

  async downloadSemanticGlb() {
    if (!this._solidMesh) {
      if (typeof showToast === 'function') showToast('Load or reconstruct a 3D mesh first.', 'warning');
      return;
    }
    const btn = (typeof document !== 'undefined') ? document.getElementById('btn-print-3mf-export-glb') : null;
    const origHtml = btn ? btn.innerHTML : null;
    this.setBusy(true, 'Exporting Blender CAD .GLB...', 'Building named Walls / Roofs / Windows / Doors objects & PBR materials', btn);
    if (btn) btn.innerHTML = '⏳ Exporting .GLB...';
    try {
      await this._yieldForPaint();
      const safeName = this._sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      const scaleInfo = this.getCurrentScaleInfo();
      const scaleSuffix = scaleInfo ? `_${scaleInfo.fileSlug}` : '';
      const blob = this.exportToSemanticGlb(this._solidMesh, this._solidMesh.slotIds, this._palette, {
        modelName: `${safeName}${scaleSuffix}`,
        outputType: 'blob'
      });
      this._triggerDownload(blob, `${safeName}${scaleSuffix}_architectural_cad.glb`);
      if (typeof showToast === 'function') {
        showToast('🧊 Exported Blender-ready Semantic CAD .GLB (separate Walls, Roofs, Windows, Doors & Base objects)!', 'success');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`CAD .GLB export failed: ${err.message}`, 'error');
    } finally {
      if (btn && origHtml !== null) btn.innerHTML = origHtml;
      this.setBusy(false, '', '', btn);
    }
  },

  async downloadCityJson() {
    if (!this._solidMesh) {
      if (typeof showToast === 'function') showToast('Load or reconstruct a 3D mesh first.', 'warning');
      return;
    }
    const btn = (typeof document !== 'undefined') ? document.getElementById('btn-print-3mf-export-cityjson') : null;
    const origHtml = btn ? btn.innerHTML : null;
    this.setBusy(true, 'Exporting OGC CityJSON 2.0...', 'Encoding watertight Building Solid & semantic surfaces', btn);
    if (btn) btn.innerHTML = '⏳ Exporting CityJSON...';
    try {
      await this._yieldForPaint();
      const safeName = this._sourceLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
      const scaleInfo = this.getCurrentScaleInfo();
      const scaleSuffix = scaleInfo ? `_${scaleInfo.fileSlug}` : '';
      const blob = this.exportToCityJson(this._solidMesh, {
        modelName: `${safeName}${scaleSuffix}`,
        outputType: 'blob'
      });
      this._triggerDownload(blob, `${safeName}${scaleSuffix}_lod.city.json`);
      if (typeof showToast === 'function') {
        showToast('🏛️ Exported OGC CityJSON 2.0 (.city.json) ready for QGIS, ninja.cityjson.org, Blender Up3D & citygml-tools!', 'success');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`CityJSON export failed: ${err.message}`, 'error');
    } finally {
      if (btn && origHtml !== null) btn.innerHTML = origHtml;
      this.setBusy(false, '', '', btn);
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
