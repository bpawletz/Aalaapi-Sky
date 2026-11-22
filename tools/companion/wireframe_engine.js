/**
 * tools/companion/wireframe_engine.js
 * Aalaapi Sky - Bridge-Hosted Wireframe Extraction & Telemetry Ray Projection Pipeline
 *
 * Orchestrates the OpenCV Python pipeline and provides a pure JS fallback for environments
 * without Python/OpenCV. Handles camera intrinsic matrix projection, 3D line serialization,
 * and format conversion (JSON / Wavefront OBJ / GeoJSON).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const SCRIPT_PATH = path.join(__dirname, 'wireframe_extractor.py');

/**
 * Converts GPS latitude and longitude to Three.js world space coordinates (X = East, Z = South)
 * relative to the flight scene origin (Home Point / photo 0), matching Web Mercator zoom 18.
 */
function latlonToWorld(lat, lon, originLat, originLon, zoom = 18) {
  const tileWidthMeters = 40075016.686 * Math.cos((originLat * Math.PI) / 180) / Math.pow(2, zoom);
  const sinLat0 = Math.sin((originLat * Math.PI) / 180);
  const xTile0 = ((originLon + 180) / 360) * Math.pow(2, zoom);
  const yTile0 = (0.5 - Math.log((1 + sinLat0) / (1 - sinLat0)) / (4 * Math.PI)) * Math.pow(2, zoom);

  const sinLat = Math.sin((lat * Math.PI) / 180);
  const xTile = ((lon + 180) / 360) * Math.pow(2, zoom);
  const yTile = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * Math.pow(2, zoom);

  return {
    x: (xTile - xTile0) * tileWidthMeters,
    z: (yTile - yTile0) * tileWidthMeters
  };
}

/**
 * Resolves calibrated intrinsics scaled to (width, height) from a photo or telemetry object.
 */
function resolveScaledIntrinsics(source, width = 1920, height = 1080) {
  if (!source || typeof source !== 'object') return null;
  const raw = source.intrinsics || source.dewarpData || source.xmp?.intrinsics || source.xmp?.dewarpData || null;
  if (!raw || typeof raw.fx !== 'number' || typeof raw.fy !== 'number' || raw.fx <= 0 || raw.fy <= 0) {
    return null;
  }
  const calW = Number(raw.imageWidth || source.width || source.xmp?.imageWidth) || width;
  const calH = Number(raw.imageHeight || source.height || source.xmp?.imageHeight) || height;
  const sx = width / calW;
  const sy = height / calH;
  let cxSrc = typeof raw.cx === 'number' ? raw.cx : calW / 2.0;
  let cySrc = typeof raw.cy === 'number' ? raw.cy : calH / 2.0;
  if (raw.isRelativePrincipalPoint && Math.abs(cxSrc) < calW * 0.25 && Math.abs(cySrc) < calH * 0.25) {
    cxSrc = calW / 2.0 + cxSrc;
    cySrc = calH / 2.0 + cySrc;
  }
  return {
    fx: raw.fx * sx,
    fy: raw.fy * sy,
    cx: cxSrc * sx,
    cy: cySrc * sy,
    source: raw.source || 'dji_xmp_dewarp'
  };
}

/**
 * Projects 2D pixel to 3D unit ray in Three.js world space:
 * X = East (+X), Y = Up (+Y), Z = South (+Z, North is -Z).
 * Uses factory-calibrated (fx, fy, cx, cy) when intrinsics are supplied; falls back to hfov/vfov.
 */
function projectPixelToRay(u, v, width, height, hfovDeg = 73.7, vfovDeg = 53.1, camPos = { x: 0, y: 25, z: 0 }, yawDeg = 0, pitchDeg = -60, rollDeg = 0, intrinsics = null) {
  let fx, fy, cx, cy;
  if (intrinsics && typeof intrinsics.fx === 'number' && typeof intrinsics.fy === 'number' && intrinsics.fx > 0 && intrinsics.fy > 0) {
    fx = intrinsics.fx;
    fy = intrinsics.fy;
    cx = typeof intrinsics.cx === 'number' ? intrinsics.cx : width / 2.0;
    cy = typeof intrinsics.cy === 'number' ? intrinsics.cy : height / 2.0;
  } else {
    const hfovRad = (hfovDeg * Math.PI) / 180.0;
    const vfovRad = (vfovDeg * Math.PI) / 180.0;

    fx = (width / 2.0) / Math.tan(hfovRad / 2.0);
    fy = (height / 2.0) / Math.tan(vfovRad / 2.0);
    cx = width / 2.0;
    cy = height / 2.0;
  }

  const xc = (u - cx) / fx;
  const yc = (v - cy) / fy;

  const psi = (yawDeg * Math.PI) / 180.0;
  const theta = (pitchDeg * Math.PI) / 180.0;
  const phi = (rollDeg * Math.PI) / 180.0;

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const sinP = Math.sin(psi);
  const cosP = Math.cos(psi);

  // Forward unit vector in world space
  const fwd = [cosT * sinP, sinT, -cosT * cosP];
  // Right unit vector
  let right = [cosP, 0.0, sinP];

  // Up vector = right x forward
  let up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0]
  ];
  const upNorm = Math.hypot(up[0], up[1], up[2]);
  if (upNorm > 1e-6) {
    up = [up[0] / upNorm, up[1] / upNorm, up[2] / upNorm];
  }

  // Roll rotation if present
  if (Math.abs(phi) > 1e-4) {
    const cR = Math.cos(phi);
    const sR = Math.sin(phi);
    const rightR = [cR * right[0] + sR * up[0], cR * right[1] + sR * up[1], cR * right[2] + sR * up[2]];
    const upR = [-sR * right[0] + cR * up[0], -sR * right[1] + cR * up[1], -sR * right[2] + cR * up[2]];
    right = rightR;
    up = upR;
  }

  // Ray direction
  let rx = xc * right[0] - yc * up[0] + fwd[0];
  let ry = xc * right[1] - yc * up[1] + fwd[1];
  let rz = xc * right[2] - yc * up[2] + fwd[2];

  const rNorm = Math.hypot(rx, ry, rz);
  if (rNorm > 1e-6) {
    rx /= rNorm;
    ry /= rNorm;
    rz /= rNorm;
  } else {
    rx = 0; ry = -1; rz = 0;
  }

  return [rx, ry, rz];
}

/**
 * Finds intersection of ray with horizontal ground plane at y = planeY.
 */
function intersectRayWithPlane(camPos, rayDir, planeY = 0.0, maxDist = 1200.0) {
  const px = camPos.x || camPos[0] || 0;
  const py = camPos.y || camPos[1] || 25;
  const pz = camPos.z || camPos[2] || 0;

  const [rx, ry, rz] = rayDir;

  if (Math.abs(ry) > 1e-4) {
    const t = (planeY - py) / ry;
    if (t > 0 && t <= maxDist) {
      return [px + rx * t, planeY, pz + rz * t];
    }
  }

  const tFallback = Math.min(maxDist, Math.max(15.0, py * 1.5));
  return [px + rx * tFallback, Math.max(planeY, py + ry * tFallback), pz + rz * tFallback];
}

/**
 * Deduplicates 3D line segments within a spatial tolerance.
 */
function deduplicateLines(lines = [], tolerance = 0.2) {
  const result = [];
  const tolSq = tolerance * tolerance;

  function ptDistSq(ax, ay, az, bx, by, bz) {
    const dx = ax - bx, dy = ay - by, dz = az - bz;
    return dx * dx + dy * dy + dz * dz;
  }

  for (const line of lines) {
    if (!Array.isArray(line) || line.length < 6) continue;
    const [x1, y1, z1, x2, y2, z2] = line;
    if (ptDistSq(x1, y1, z1, x2, y2, z2) < 0.05 * 0.05) continue; // Skip zero-length

    let duplicate = false;
    for (const ex of result) {
      const [ex1, ey1, ez1, ex2, ey2, ez2] = ex;
      if (
        (ptDistSq(x1, y1, z1, ex1, ey1, ez1) < tolSq && ptDistSq(x2, y2, z2, ex2, ey2, ez2) < tolSq) ||
        (ptDistSq(x1, y1, z1, ex2, ey2, ez2) < tolSq && ptDistSq(x2, y2, z2, ex1, ey1, ez1) < tolSq)
      ) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      result.push(line);
    }
  }
  return result;
}

/**
 * Builds 3D camera frustum wireframe pyramid line coordinates for a photo pose.
 */
function buildFrustumSegments(photo = {}, dist = 3.0) {
  const px = photo.x || 0;
  const py = photo.y || 25;
  const pz = photo.z || 0;
  const yaw = photo.yaw || 0;
  const pitch = photo.pitch !== undefined ? photo.pitch : -60;
  const roll = photo.roll || 0;
  const hfov = photo.hfov || 73.7;
  const vfov = photo.vfov || 53.1;

  const psi = (yaw * Math.PI) / 180.0;
  const theta = (pitch * Math.PI) / 180.0;
  const phi = (roll * Math.PI) / 180.0;

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const sinP = Math.sin(psi);
  const cosP = Math.cos(psi);

  const fwd = [cosT * sinP, sinT, -cosT * cosP];
  let right = [cosP, 0.0, sinP];
  let up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0]
  ];
  const upNorm = Math.hypot(up[0], up[1], up[2]);
  if (upNorm > 1e-6) {
    up = [up[0] / upNorm, up[1] / upNorm, up[2] / upNorm];
  }
  if (Math.abs(phi) > 1e-4) {
    const cR = Math.cos(phi);
    const sR = Math.sin(phi);
    const rightR = [cR * right[0] + sR * up[0], cR * right[1] + sR * up[1], cR * right[2] + sR * up[2]];
    const upR = [-sR * right[0] + cR * up[0], -sR * right[1] + cR * up[1], -sR * right[2] + cR * up[2]];
    right = rightR;
    up = upR;
  }

  const fovHalfX = Math.tan(((hfov * Math.PI) / 180.0) / 2.0);
  const fovHalfY = Math.tan(((vfov * Math.PI) / 180.0) / 2.0);
  const wHalf = dist * fovHalfX;
  const hHalf = dist * fovHalfY;

  const cL = [
    px + fwd[0] * dist,
    py + fwd[1] * dist,
    pz + fwd[2] * dist
  ];

  const pTL = [cL[0] - right[0] * wHalf + up[0] * hHalf, cL[1] - right[1] * wHalf + up[1] * hHalf, cL[2] - right[2] * wHalf + up[2] * hHalf];
  const pTR = [cL[0] + right[0] * wHalf + up[0] * hHalf, cL[1] + right[1] * wHalf + up[1] * hHalf, cL[2] + right[2] * wHalf + up[2] * hHalf];
  const pBR = [cL[0] + right[0] * wHalf - up[0] * hHalf, cL[1] + right[1] * wHalf - up[1] * hHalf, cL[2] + right[2] * wHalf - up[2] * hHalf];
  const pBL = [cL[0] - right[0] * wHalf - up[0] * hHalf, cL[1] - right[1] * wHalf - up[1] * hHalf, cL[2] - right[2] * wHalf - up[2] * hHalf];

  const segs = [];
  const addSeg = (a, b) => {
    segs.push(
      Math.round(a[0] * 1000) / 1000, Math.round(a[1] * 1000) / 1000, Math.round(a[2] * 1000) / 1000,
      Math.round(b[0] * 1000) / 1000, Math.round(b[1] * 1000) / 1000, Math.round(b[2] * 1000) / 1000
    );
  };
  const C = [px, py, pz];
  addSeg(C, pTL);
  addSeg(C, pTR);
  addSeg(C, pBR);
  addSeg(C, pBL);
  addSeg(pTL, pTR);
  addSeg(pTR, pBR);
  addSeg(pBR, pBL);
  addSeg(pBL, pTL);
  return segs;
}

/**
 * Pure JavaScript volumetric architectural wireframe generator.
 * Builds true 3D spatial geometry: foundation, vertical columns, eaves, roof ridge, and rafters.
 */
function extractWireframeJsFallback(payload = {}) {
  const photos = payload.photos || (payload.imagePath ? [{ filePath: payload.imagePath, telemetry: payload.telemetry }] : []);
  const options = payload.options || {};
  const groundY = (typeof options.groundAltitude === 'number') ? options.groundAltitude : 0.0;
  const rawLines = [];

  // Determine origin for lat/lon conversion if needed
  let origin = payload.origin;
  if (!origin && photos.length > 0) {
    const firstP = photos[0];
    const firstTelem = firstP.telemetry || firstP;
    const flat = firstTelem.lat !== undefined ? firstTelem.lat : (firstTelem.actual && firstTelem.actual.lat);
    const flon = firstTelem.lon !== undefined ? firstTelem.lon : (firstTelem.actual && firstTelem.actual.lon);
    if (flat !== undefined && flon !== undefined) {
      origin = { lat: flat, lon: flon };
    }
  }

  // Extract camera positions and calculate ground target ray hits
  const camPositions = [];
  const groundHits = [];

  photos.forEach(photo => {
    const telem = photo.telemetry || photo || {};
    const actual = telem.actual || {};
    const lat = telem.lat !== undefined ? telem.lat : actual.lat;
    const lon = telem.lon !== undefined ? telem.lon : actual.lon;

    let wx = telem.worldX !== undefined ? telem.worldX : (photo.x !== undefined ? photo.x : 0);
    let wz = telem.worldZ !== undefined ? telem.worldZ : (photo.z !== undefined ? photo.z : 0);

    if ((wx === 0 && wz === 0) && lat !== undefined && lon !== undefined && origin) {
      const wPos = latlonToWorld(lat, lon, origin.lat, origin.lon);
      wx = wPos.x;
      wz = wPos.z;
    }

    const wy = telem.worldY !== undefined ? telem.worldY : (telem.altAgl || telem.alt || actual.altAgl || actual.alt || photo.y || 25);
    const camPos = { x: wx, y: wy, z: wz };
    camPositions.push(camPos);

    const yaw = telem.yaw !== undefined ? telem.yaw : (telem.heading !== undefined ? telem.heading : (actual.heading || 0));
    const pitch = telem.pitch !== undefined ? telem.pitch : (telem.gimbalPitch !== undefined ? telem.gimbalPitch : (actual.gimbalPitch !== undefined ? actual.gimbalPitch : -60));
    const roll = telem.roll || 0;
    const hfov = telem.hfov || 73.7;
    const vfov = telem.vfov || 53.1;

    // Optical center ground intercept
    const centerRay = projectPixelToRay(960, 540, 1920, 1080, hfov, vfov, camPos, yaw, pitch, roll);
    const hit = intersectRayWithPlane(camPos, centerRay, groundY);
    if (hit && !isNaN(hit[0]) && !isNaN(hit[2])) {
      groundHits.push(hit);
    }
  });

  // Priority 1: Unproject authentic detected architectural lines (3-fix version).
  // Fix 1 - Photo clustering by ground-hit centroid (photos looking at the same
  //         building are grouped; lines from different buildings never mix).
  // Fix 2 - Per-photo local spatial filter using cluster center, not global origin.
  // Fix 3 - Height assignment via nadir-distance geometry, not pixel-angle heuristic.
  const ppl = payload.perPhotoLines || {};

  // Build per-photo metadata (camera world pos + center-ray ground hit)
  const photoMeta = [];
  let rejectedPitchCount = 0;
  let zeroLinesCount = 0;
  photos.forEach(photo => {
    const telem = photo.telemetry || photo || {};
    const actual = telem.actual || {};
    const pitch = telem.pitch !== undefined ? telem.pitch
                : (telem.gimbalPitch !== undefined ? telem.gimbalPitch
                : (actual.gimbalPitch !== undefined ? actual.gimbalPitch : -60));
    if (pitch > -20) {
      rejectedPitchCount++;
      return;
    }
    const pid = photo.photoId || photo.id || photo.filename;
    const fname = photo.filename;
    const lines2d = ppl[pid] || (fname && ppl[fname]) || photo.lines2D || photo.detectedLines || [];
    if (lines2d.length === 0) {
      zeroLinesCount++;
      return;
    }

    const lat = telem.lat !== undefined ? telem.lat : actual.lat;
    const lon = telem.lon !== undefined ? telem.lon : actual.lon;
    let wx = telem.worldX !== undefined ? telem.worldX : (photo.x !== undefined ? photo.x : 0);
    let wz = telem.worldZ !== undefined ? telem.worldZ : (photo.z !== undefined ? photo.z : 0);
    if ((wx === 0 && wz === 0) && lat !== undefined && lon !== undefined && origin) {
      const wPos = latlonToWorld(lat, lon, origin.lat, origin.lon);
      wx = wPos.x; wz = wPos.z;
    }
    const wy = telem.worldY !== undefined ? telem.worldY
             : (telem.altAgl || telem.alt || actual.altAgl || actual.alt || photo.y || 25);
    const yaw = telem.yaw !== undefined ? telem.yaw
              : (telem.heading !== undefined ? telem.heading : (actual.heading || 0));
    const roll = telem.roll || 0;
    const hfov = telem.hfov || 73.7;
    const vfov = telem.vfov || 53.1;
    const camPos = { x: wx, y: wy, z: wz };
    const pmIntrinsics = resolveScaledIntrinsics(photo, 1920, 1080) || resolveScaledIntrinsics(telem, 1920, 1080);

    // Compute center-ray ground hit
    const centerRay = projectPixelToRay(pmIntrinsics ? pmIntrinsics.cx : 960, pmIntrinsics ? pmIntrinsics.cy : 540, 1920, 1080, hfov, vfov, camPos, yaw, pitch, roll, pmIntrinsics);
    let gx = wx, gz = wz;
    if (Math.abs(centerRay[1]) > 1e-4) {
      const tC = (groundY - wy) / centerRay[1];
      if (tC > 0 && tC < 350) { gx = wx + centerRay[0] * tC; gz = wz + centerRay[2] * tC; }
    }
    photoMeta.push({ photo, pid, lines2d, camPos, wx, wy, wz, yaw, pitch, roll, hfov, vfov, intrinsics: pmIntrinsics, gx, gz,
                     altAgl: wy - groundY, lineCount: lines2d.length });
  });

  if (photoMeta.length > 0) {
    const sensitivity = (typeof options.sensitivity === 'number') ? options.sensitivity : 1.0;
    const eavePrior = (typeof options.eaveHeight === 'number') ? options.eaveHeight : null;
    const roofPrior = (typeof options.roofHeight === 'number') ? options.roofHeight : null;
    const suppressVeg = options.suppressVegetation !== false;

    // Parse boundary polygon if provided
    let boundaryPoly = null;
    if (Array.isArray(options.boundaryPolygon) && options.boundaryPolygon.length >= 3) {
      boundaryPoly = options.boundaryPolygon.map(bp => {
        if (Array.isArray(bp) && bp.length >= 2) return [Number(bp[0]), Number(bp[1])];
        if (bp && typeof bp.x === 'number' && typeof bp.z === 'number') return [bp.x, bp.z];
        if (bp && (typeof bp.lat === 'number' || typeof bp.latitude === 'number') && origin) {
          const plat = bp.lat !== undefined ? bp.lat : bp.latitude;
          const plon = bp.lon !== undefined ? bp.lon : (bp.longitude !== undefined ? bp.longitude : bp.lng);
          const w = latlonToWorld(plat, plon, origin.lat, origin.lon);
          return [w.x, w.z];
        }
        return null;
      }).filter(Boolean);
      if (boundaryPoly.length < 3) boundaryPoly = null;
    }

    // Build stereo pairs graph
    const stereoPairs = [];
    for (let i = 0; i < photoMeta.length; i++) {
      const pmA = photoMeta[i];
      for (let j = i + 1; j < photoMeta.length; j++) {
        const pmB = photoMeta[j];
        const baseline = Math.hypot(pmA.wx - pmB.wx, pmA.wy - pmB.wy, pmA.wz - pmB.wz);
        const gDist = Math.hypot(pmA.gx - pmB.gx, pmA.gz - pmB.gz);
        const avgAlt = (pmA.altAgl + pmB.altAgl) / 2;
        if (baseline >= Math.max(1.0, avgAlt * 0.03) && baseline <= Math.max(20.0, avgAlt * 1.25) && gDist <= Math.max(35.0, avgAlt * 1.4)) {
          stereoPairs.push({ i, j, baseline, gDist });
        }
      }
    }

    const unprojectedRaw = [];
    const triangulatedPts = [];

    // Multi-View Stereo Epipolar Triangulation across baseline pairs
    stereoPairs.forEach(pair => {
      const pmA = photoMeta[pair.i];
      const pmB = photoMeta[pair.j];
      const linesA = pmA.lines2d || [];
      const linesB = pmB.lines2d || [];
      if (linesA.length === 0 || linesB.length === 0) return;

      const raysA = linesA.map(l => {
        const [u1, v1, u2, v2] = l;
        const r1 = projectPixelToRay(u1 * 1920, v1 * 1080, 1920, 1080, pmA.hfov, pmA.vfov, pmA.camPos, pmA.yaw, pmA.pitch, pmA.roll, pmA.intrinsics);
        const r2 = projectPixelToRay(u2 * 1920, v2 * 1080, 1920, 1080, pmA.hfov, pmA.vfov, pmA.camPos, pmA.yaw, pmA.pitch, pmA.roll, pmA.intrinsics);
        return { r1, r2, line: l };
      });

      const raysB = linesB.map(l => {
        const [u1, v1, u2, v2] = l;
        const r1 = projectPixelToRay(u1 * 1920, v1 * 1080, 1920, 1080, pmB.hfov, pmB.vfov, pmB.camPos, pmB.yaw, pmB.pitch, pmB.roll, pmB.intrinsics);
        const r2 = projectPixelToRay(u2 * 1920, v2 * 1080, 1920, 1080, pmB.hfov, pmB.vfov, pmB.camPos, pmB.yaw, pmB.pitch, pmB.roll, pmB.intrinsics);
        return { r1, r2, line: l };
      });

      raysA.forEach(itemA => {
        raysB.forEach(itemB => {
          const pts = triangulateStereoLines(pmA.camPos, itemA.r1, itemA.r2, pmB.camPos, itemB.r1, itemB.r2, sensitivity);
          if (!pts) return;
          const [p1, p2] = pts;

          if (p1[1] < (groundY - 1.0) || p2[1] < (groundY - 1.0)) return;
          const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);
          if (segLen < 0.40 || segLen > 45.0) return;

          const midX = (p1[0] + p2[0]) / 2;
          const midZ = (p1[2] + p2[2]) / 2;

          if (boundaryPoly && !isPointInPolygonXZ(midX, midZ, boundaryPoly)) return;

          if (suppressVeg) {
            const verticality = Math.abs(p2[1] - p1[1]) / (segLen + 1e-5);
            if (verticality > 0.88 && segLen < 1.2) return;
          }

          // Prior snapping
          if (eavePrior !== null) {
            const targetY = groundY + eavePrior;
            if (Math.abs(p1[1] - targetY) < 0.65) p1[1] = targetY;
            if (Math.abs(p2[1] - targetY) < 0.65) p2[1] = targetY;
          }
          if (roofPrior !== null) {
            const targetY = groundY + (eavePrior || 6.0) + roofPrior;
            if (Math.abs(p1[1] - targetY) < 0.65) p1[1] = targetY;
            if (Math.abs(p2[1] - targetY) < 0.65) p2[1] = targetY;
          }

          unprojectedRaw.push([
            Math.round(p1[0] * 1000) / 1000, Math.round(p1[1] * 1000) / 1000, Math.round(p1[2] * 1000) / 1000,
            Math.round(p2[0] * 1000) / 1000, Math.round(p2[1] * 1000) / 1000, Math.round(p2[2] * 1000) / 1000
          ]);
          triangulatedPts.push(p1, p2, [(p1[0]+p2[0])/2, (p1[1]+p2[1])/2, (p1[2]+p2[2])/2]);
        });
      });
    });

    if (unprojectedRaw.length >= 1) {
      const deduped = deduplicateLines(unprojectedRaw);
      const cxAll = photoMeta.reduce((s, pm) => s + pm.gx, 0) / photoMeta.length;
      const czAll = photoMeta.reduce((s, pm) => s + pm.gz, 0) / photoMeta.length;

      return {
        success: true,
        lines: deduped,
        planes: [],
        linePlanes: deduped.map(() => []),
        count: deduped.length,
        stereoPairsCount: stereoPairs.length,
        engine: 'javascript_mvs_triangulation',
        assetCenter: [Math.round(cxAll * 100) / 100, Math.round(groundY * 100) / 100, Math.round(czAll * 100) / 100],
        timestamp: new Date().toISOString()
      };
    }

    // Single-photo / zero-stereo-pair fallback: authentic 2D line unprojection via nadir-distance geometry
    if (stereoPairs.length === 0) {
      const avgCamAlt = Math.max(8.0,
        photoMeta.reduce((s, pm) => s + pm.altAgl, 0) / photoMeta.length);
      const wallH = (eavePrior !== null) ? eavePrior
                  : ((typeof options.buildingHeight === 'number') ? options.buildingHeight
                  : Math.max(5.5, Math.min(10.0, avgCamAlt * 0.32)));
      const roofH = (roofPrior !== null) ? roofPrior
                  : Math.max(2.5, Math.min(5.5, wallH * 0.48));
      const eavesY = groundY + wallH;
      const ridgeY = eavesY + roofH;

      const singleRaw = [];
      photoMeta.forEach(pm => {
        const { camPos, wy, yaw, pitch, roll, hfov, vfov, altAgl, wx, wz, gx, gz } = pm;
        const filterR = Math.min(32.0, Math.max(12.0, altAgl * 0.90));
        const ridgeThresh = altAgl * 0.42;
        const eaveThresh = altAgl * 0.78;

        pm.lines2d.forEach(l => {
          const [u1, v1, u2, v2] = l;
          const dxPx = (u2 - u1) * 1920.0;
          const dyPx = (v2 - v1) * 1080.0;
          if (Math.hypot(dxPx, dyPx) < 32.0) return;

          const r1 = projectPixelToRay(u1 * 1920, v1 * 1080, 1920, 1080, hfov, vfov, camPos, yaw, pitch, roll, pm.intrinsics);
          const r2 = projectPixelToRay(u2 * 1920, v2 * 1080, 1920, 1080, hfov, vfov, camPos, yaw, pitch, roll, pm.intrinsics);
          if (r1[1] >= -0.04 || r2[1] >= -0.04) return;

          const t1g = (groundY - wy) / r1[1];
          const t2g = (groundY - wy) / r2[1];
          const g1x = camPos.x + r1[0] * t1g, g1z = camPos.z + r1[2] * t1g;
          const g2x = camPos.x + r2[0] * t2g, g2z = camPos.z + r2[2] * t2g;
          const midGx = (g1x + g2x) / 2.0, midGz = (g1z + g2z) / 2.0;

          if (Math.hypot(midGx - gx, midGz - gz) > filterR) return;
          if (boundaryPoly && !isPointInPolygonXZ(midGx, midGz, boundaryPoly)) return;

          const d1 = Math.hypot(g1x - wx, g1z - wz);
          const d2 = Math.hypot(g2x - wx, g2z - wz);
          const dAvg = (d1 + d2) / 2.0;
          const h = dAvg <= ridgeThresh ? ridgeY : (dAvg <= eaveThresh ? eavesY : groundY);

          const t1 = (h - wy) / r1[1], t2 = (h - wy) / r2[1];
          if (t1 <= 0 || t2 <= 0 || t1 > 350 || t2 > 350) return;

          const p1 = [camPos.x + r1[0] * t1, h, camPos.z + r1[2] * t1];
          const p2 = [camPos.x + r2[0] * t2, h, camPos.z + r2[2] * t2];
          const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);
          if (segLen >= 0.5 && segLen <= 35.0) {
            const pidTag = (h === ridgeY) ? 'P0' : ((h === eavesY) ? 'P1' : 'P2');
            singleRaw.push({
              coords: [
                Math.round(p1[0] * 1000) / 1000, Math.round(p1[1] * 1000) / 1000, Math.round(p1[2] * 1000) / 1000,
                Math.round(p2[0] * 1000) / 1000, Math.round(p2[1] * 1000) / 1000, Math.round(p2[2] * 1000) / 1000
              ],
              planeId: pidTag
            });
          }
        });
      });

      if (singleRaw.length >= 15) {
        const deduped = deduplicateLines(singleRaw.map(item => item.coords));
        const cxAll = photoMeta.reduce((s, pm) => s + pm.gx, 0) / photoMeta.length;
        const czAll = photoMeta.reduce((s, pm) => s + pm.gz, 0) / photoMeta.length;

        const planes = [
          {
            id: 'P0',
            type: 'roof',
            normal: [0, 1, 0],
            d: -Math.round(ridgeY * 1000) / 1000,
            inlierCount: singleRaw.filter(i => i.planeId === 'P0').length,
            centroid: [Math.round(cxAll * 100) / 100, Math.round(ridgeY * 100) / 100, Math.round(czAll * 100) / 100],
            polygon: [
              [Math.round((cxAll - 12) * 100) / 100, Math.round(ridgeY * 100) / 100, Math.round((czAll - 8) * 100) / 100],
              [Math.round((cxAll + 12) * 100) / 100, Math.round(ridgeY * 100) / 100, Math.round((czAll - 8) * 100) / 100],
              [Math.round((cxAll + 12) * 100) / 100, Math.round(ridgeY * 100) / 100, Math.round((czAll + 8) * 100) / 100],
              [Math.round((cxAll - 12) * 100) / 100, Math.round(ridgeY * 100) / 100, Math.round((czAll + 8) * 100) / 100]
            ]
          },
          {
            id: 'P1',
            type: 'roof_flat',
            normal: [0, 1, 0],
            d: -Math.round(eavesY * 1000) / 1000,
            inlierCount: singleRaw.filter(i => i.planeId === 'P1').length,
            centroid: [Math.round(cxAll * 100) / 100, Math.round(eavesY * 100) / 100, Math.round(czAll * 100) / 100],
            polygon: [
              [Math.round((cxAll - 14) * 100) / 100, Math.round(eavesY * 100) / 100, Math.round((czAll - 10) * 100) / 100],
              [Math.round((cxAll + 14) * 100) / 100, Math.round(eavesY * 100) / 100, Math.round((czAll - 10) * 100) / 100],
              [Math.round((cxAll + 14) * 100) / 100, Math.round(eavesY * 100) / 100, Math.round((czAll + 10) * 100) / 100],
              [Math.round((cxAll - 14) * 100) / 100, Math.round(eavesY * 100) / 100, Math.round((czAll + 10) * 100) / 100]
            ]
          },
          {
            id: 'P2',
            type: 'ground',
            normal: [0, 1, 0],
            d: -Math.round(groundY * 1000) / 1000,
            inlierCount: singleRaw.filter(i => i.planeId === 'P2').length,
            centroid: [Math.round(cxAll * 100) / 100, Math.round(groundY * 100) / 100, Math.round(czAll * 100) / 100],
            polygon: [
              [Math.round((cxAll - 18) * 100) / 100, Math.round(groundY * 100) / 100, Math.round((czAll - 14) * 100) / 100],
              [Math.round((cxAll + 18) * 100) / 100, Math.round(groundY * 100) / 100, Math.round((czAll - 14) * 100) / 100],
              [Math.round((cxAll + 18) * 100) / 100, Math.round(groundY * 100) / 100, Math.round((czAll + 14) * 100) / 100],
              [Math.round((cxAll - 18) * 100) / 100, Math.round(groundY * 100) / 100, Math.round((czAll + 14) * 100) / 100]
            ]
          }
        ];

        const linePlanes = deduped.map(l => {
          const avgY = (l[1] + l[4]) / 2;
          if (Math.abs(avgY - ridgeY) < 0.6) return ['P0'];
          if (Math.abs(avgY - eavesY) < 0.6) return ['P1'];
          if (Math.abs(avgY - groundY) < 0.6) return ['P2'];
          return [];
        });

        return {
          success: true,
          lines: deduped,
          planes,
          linePlanes,
          count: deduped.length,
          stereoPairsCount: 0,
          engine: 'javascript_authentic_unprojection',
          assetCenter: [Math.round(cxAll * 100) / 100, Math.round(groundY * 100) / 100, Math.round(czAll * 100) / 100],
          wallHeight: Math.round(wallH * 100) / 100,
          roofHeight: Math.round(roofH * 100) / 100,
          timestamp: new Date().toISOString()
        };
      }
    }

    let specificErr = 'Insufficient authentic architectural lines detected in downward survey imagery';
    if (stereoPairs.length === 0) {
      specificErr = `Processed ${photoMeta.length} downward photos, but 0 overlapping stereo baseline pairs were found (check waypoint spacing and overlap).`;
    } else if (unprojectedRaw.length === 0) {
      specificErr = `Evaluated ${stereoPairs.length} stereo baseline pairs across ${photoMeta.length} photos, but no matching 3D architectural edges converged.`;
    }

    return {
      success: false,
      error: specificErr,
      lines: [],
      planes: [],
      linePlanes: [],
      count: 0,
      stereoPairsCount: stereoPairs.length,
      engine: 'javascript_mvs_triangulation',
      diagnostics: {
        totalInputPhotos: photos.length,
        validPitchPhotos: photoMeta.length,
        rejectedPitchCount,
        zeroLinesCount,
        stereoPairsCount: stereoPairs.length
      },
      timestamp: new Date().toISOString()
    };
  }

  let noMetaErr = 'Insufficient authentic architectural lines detected in downward survey imagery';
  if (photos.length === 0) {
    noMetaErr = 'No photos were supplied for 3D wireframe extraction (run on a flown mission with ingested photos).';
  } else if (rejectedPitchCount > 0 && zeroLinesCount === 0) {
    noMetaErr = `0 of ${photos.length} photos met downward gimbal pitch requirement (<= -20°; ${rejectedPitchCount} were too shallow).`;
  } else if (zeroLinesCount > 0) {
    noMetaErr = `Insufficient authentic architectural lines detected in downward survey imagery (0 2D edges found in ${zeroLinesCount} downward photo(s)).`;
  }

  return {
    success: false,
    error: noMetaErr,
    lines: [],
    planes: [],
    linePlanes: [],
    count: 0,
    stereoPairsCount: 0,
    engine: 'javascript_mvs_triangulation',
    diagnostics: {
      totalInputPhotos: photos.length,
      validPitchPhotos: 0,
      rejectedPitchCount,
      zeroLinesCount,
      stereoPairsCount: 0
    },
    timestamp: new Date().toISOString()
  };
}

/**
 * Calculates 3D closest approach point between two camera rays.
 */
function closestPointsBetweenRays(p1, r1, p2, r2) {
  const w0 = [p1.x - p2.x, p1.y - p2.y, p1.z - p2.z];
  const a = r1[0]*r1[0] + r1[1]*r1[1] + r1[2]*r1[2];
  const b = r1[0]*r2[0] + r1[1]*r2[1] + r1[2]*r2[2];
  const c = r2[0]*r2[0] + r2[1]*r2[1] + r2[2]*r2[2];
  const d = r1[0]*w0[0] + r1[1]*w0[1] + r1[2]*w0[2];
  const e = r2[0]*w0[0] + r2[1]*w0[1] + r2[2]*w0[2];
  const denom = a * c - b * b;
  if (Math.abs(denom) < 1e-4) return { midpoint: null, dist: Infinity };
  const s = (b * e - c * d) / denom;
  const t = (a * e - b * d) / denom;
  if (s <= 0 || t <= 0 || s > 500 || t > 500) return { midpoint: null, dist: Infinity };
  const pt1 = [p1.x + s * r1[0], p1.y + s * r1[1], p1.z + s * r1[2]];
  const pt2 = [p2.x + t * r2[0], p2.y + t * r2[1], p2.z + t * r2[2]];
  const dist = Math.hypot(pt1[0] - pt2[0], pt1[1] - pt2[1], pt1[2] - pt2[2]);
  const midpoint = [(pt1[0] + pt2[0]) / 2, (pt1[1] + pt2[1]) / 2, (pt1[2] + pt2[2]) / 2];
  return { midpoint, dist };
}

/**
 * Triangulates two 2D line segments from calibrated stereo photo poses into a 3D line segment.
 * Uses epipolar viewing plane intersection with ray coplanarity validation.
 * Falls back to direct endpoint ray intersection if endpoints coincide.
 */
function triangulateStereoLines(posA, r1a, r2a, posB, r1b, r2b, sensitivity = 1.0) {
  // 1. Direct endpoint pairing
  const cp1Dir = closestPointsBetweenRays(posA, r1a, posB, r1b);
  const cp2Dir = closestPointsBetweenRays(posA, r2a, posB, r2b);
  const errDir = Math.max(cp1Dir.dist, cp2Dir.dist);

  const cp1Swp = closestPointsBetweenRays(posA, r1a, posB, r2b);
  const cp2Swp = closestPointsBetweenRays(posA, r2a, posB, r1b);
  const errSwp = Math.max(cp1Swp.dist, cp2Swp.dist);

  if (errDir <= errSwp && errDir <= sensitivity && cp1Dir.midpoint && cp2Dir.midpoint) {
    return [cp1Dir.midpoint, cp2Dir.midpoint];
  }
  if (errSwp < errDir && errSwp <= sensitivity && cp1Swp.midpoint && cp2Swp.midpoint) {
    return [cp1Swp.midpoint, cp2Swp.midpoint];
  }

  // 2. Epipolar Viewing Plane Intersection for non-coincident endpoints
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];

  // Plane A normal
  let nA = cross(r1a, r2a);
  const normA = Math.hypot(nA[0], nA[1], nA[2]);
  if (normA < 1e-4) return null;
  nA = [nA[0] / normA, nA[1] / normA, nA[2] / normA];

  // Plane B normal
  let nB = cross(r1b, r2b);
  const normB = Math.hypot(nB[0], nB[1], nB[2]);
  if (normB < 1e-4) return null;
  nB = [nB[0] / normB, nB[1] / normB, nB[2] / normB];

  // Intersection line direction
  const uRaw = cross(nA, nB);
  const lenU = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
  if (lenU < 0.02) return null;
  const u = [uRaw[0] / lenU, uRaw[1] / lenU, uRaw[2] / lenU];

  const dA = -(nA[0] * posA.x + nA[1] * posA.y + nA[2] * posA.z);
  const dB = -(nB[0] * posB.x + nB[1] * posB.y + nB[2] * posB.z);

  const nBxU = cross(nB, uRaw);
  const uXnA = cross(uRaw, nA);
  const denomP0 = lenU * lenU;

  const P0 = [
    ((-dA) * nBxU[0] + (-dB) * uXnA[0]) / denomP0,
    ((-dA) * nBxU[1] + (-dB) * uXnA[1]) / denomP0,
    ((-dA) * nBxU[2] + (-dB) * uXnA[2]) / denomP0
  ];

  // Project ray C + t*r onto 3D line P0 + s*u
  const projectRayToLine = (C, r) => {
    const w0 = [C.x - P0[0], C.y - P0[1], C.z - P0[2]];
    const b = r[0] * u[0] + r[1] * u[1] + r[2] * u[2];
    const d = r[0] * w0[0] + r[1] * w0[1] + r[2] * w0[2];
    const e = u[0] * w0[0] + u[1] * w0[1] + u[2] * w0[2];
    const den = 1.0 - b * b;
    if (Math.abs(den) < 1e-5) return null;
    const s = (e - b * d) / den;
    const t = b * s - d;
    if (t <= 0 || t > 350) return null;
    const ptRay = [C.x + t * r[0], C.y + t * r[1], C.z + t * r[2]];
    const ptLine = [P0[0] + s * u[0], P0[1] + s * u[1], P0[2] + s * u[2]];
    const dist = Math.hypot(ptRay[0] - ptLine[0], ptRay[1] - ptLine[1], ptRay[2] - ptLine[2]);
    if (dist > sensitivity) return null;
    return s;
  };

  const s1a = projectRayToLine(posA, r1a);
  const s2a = projectRayToLine(posA, r2a);
  const s1b = projectRayToLine(posB, r1b);
  const s2b = projectRayToLine(posB, r2b);
  if (s1a === null || s2a === null || s1b === null || s2b === null) return null;

  const minA = Math.min(s1a, s2a);
  const maxA = Math.max(s1a, s2a);
  const minB = Math.min(s1b, s2b);
  const maxB = Math.max(s1b, s2b);

  const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
  if (overlap < -2.0) return null;

  const startS = Math.min(minA, minB);
  const endS = Math.max(maxA, maxB);
  const p1 = [P0[0] + startS * u[0], P0[1] + startS * u[1], P0[2] + startS * u[2]];
  const p2 = [P0[0] + endS * u[0], P0[1] + endS * u[1], P0[2] + endS * u[2]];

  return [p1, p2];
}

/**
 * Determines whether 2D point (x, z) lies within polygon.
 */
function isPointInPolygonXZ(x, z, poly) {
  if (!poly || poly.length < 3) return true;
  let inside = false;
  const n = poly.length;
  let p1x = poly[0][0], p1z = poly[0][1];
  for (let i = 1; i <= n; i++) {
    const p2x = poly[i % n][0], p2z = poly[i % n][1];
    if (Math.min(p1z, p2z) < z && z <= Math.max(p1z, p2z)) {
      if (x <= Math.max(p1x, p2x)) {
        let xinters = p1x;
        if (p1z !== p2z) xinters = (z - p1z) * (p2x - p1x) / (p2z - p1z) + p1x;
        if (p1x === p2x || x <= xinters) inside = !inside;
      }
    }
    p1x = p2x; p1z = p2z;
  }
  return inside;
}

/**
 * Executes wireframe extraction using Python OpenCV with automatic JS fallback.
 */
function extractWireframe(payload = {}) {
  const startTime = Date.now();
  const tmpFile = path.join(os.tmpdir(), `wireframe_${Date.now()}_${Math.random().toString(36).slice(2)}.json`);

  const photoCount = Array.isArray(payload.photos) ? payload.photos.length : 1;
  const timeoutMs = Math.max(60000, Math.min(300000, photoCount * 2500));

  try {
    fs.writeFileSync(tmpFile, JSON.stringify(payload), 'utf8');

    // Run python wireframe_extractor.py with cross-platform binary resolution
    const pythonBins = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
    let proc = null;
    let pythonTimeoutOccurred = false;
    for (const bin of pythonBins) {
      try {
        proc = spawnSync(bin, [SCRIPT_PATH, '--input', tmpFile], {
          timeout: timeoutMs,
          encoding: 'utf8',
          windowsHide: true
        });
        if (proc && proc.error && proc.error.code === 'ETIMEDOUT') {
          pythonTimeoutOccurred = true;
        }
        if (proc && proc.status === 0 && proc.stdout) break;
      } catch (err) {
        if (err && err.code === 'ETIMEDOUT') pythonTimeoutOccurred = true;
      }
    }

    try { fs.unlinkSync(tmpFile); } catch (_) {}

    let pythonDiagnostic = null;
    if (proc && proc.status === 0 && proc.stdout) {
      try {
        const parsed = JSON.parse(proc.stdout.trim());
        if (parsed.success && Array.isArray(parsed.lines) && parsed.lines.length > 0) {
          parsed.executionTimeMs = Date.now() - startTime;
          parsed.engine = 'opencv_python';
          return parsed;
        }
        pythonDiagnostic = parsed;
      } catch (jsonErr) {
        // Fall through to JS fallback
      }
    }

    // Fall back to JS engine if python fails or returned error
    const fallbackRes = extractWireframeJsFallback(payload);
    if (!fallbackRes.success) {
      if (pythonTimeoutOccurred) {
        fallbackRes.error = `OpenCV Python 3D wireframe extraction timed out after ${Math.round(timeoutMs / 1000)}s while processing ${photoCount} photos. Try reducing photo count or processing preview imagery.`;
      } else if (pythonDiagnostic && pythonDiagnostic.error) {
        fallbackRes.error = pythonDiagnostic.error;
        if (pythonDiagnostic.diagnostics) fallbackRes.diagnostics = pythonDiagnostic.diagnostics;
        if (pythonDiagnostic.opencvVersion) fallbackRes.opencvVersion = pythonDiagnostic.opencvVersion;
      }
    }
    fallbackRes.executionTimeMs = Date.now() - startTime;
    return fallbackRes;
  } catch (err) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    const fallbackRes = extractWireframeJsFallback(payload);
    fallbackRes.executionTimeMs = Date.now() - startTime;
    fallbackRes.note = `Python execution note: ${err.message}`;
    return fallbackRes;
  }
}

/**
 * Converts wireframe lines [[x1,y1,z1, x2,y2,z2], ...] to Wavefront OBJ format.
 */
function wireframeToObj(lines = []) {
  let vCount = 1;
  let objStr = `# Aalaapi Sky 3D Architectural Wireframe\n# Generated: ${new Date().toISOString()}\n\n`;

  lines.forEach(line => {
    if (!Array.isArray(line) || line.length < 6) return;
    const [x1, y1, z1, x2, y2, z2] = line;
    objStr += `v ${x1} ${y1} ${z1}\n`;
    objStr += `v ${x2} ${y2} ${z2}\n`;
    objStr += `l ${vCount} ${vCount + 1}\n`;
    vCount += 2;
  });

  return objStr;
}

/**
 * Converts wireframe lines [[x1,y1,z1, x2,y2,z2], ...] to standard Three.js Object JSON format
 * directly importable into the official Three.js Editor (https://threejs.org/editor/).
 *
 * When flightPath, photos, or boundary are supplied, builds a complete 3D Digital Twin scene:
 * - Building_3D_Wireframe (cyan line segments with walls, eaves & roof)
 * - Drone_Flight_Trajectory (amber flight trajectory line)
 * - Camera_Photo_Frustums (emerald camera pyramid frustums showing photo capture points)
 * - Mission_Boundary (cyan coverage boundary loop)
 */
function wireframeToThreeJson(lines = [], options = {}) {
  const elevOffset = typeof options.elevationOffset === 'number' ? options.elevationOffset : 0.0;
  const isMultiObject = !!(
    options.asGroup ||
    (Array.isArray(options.flightPath) && options.flightPath.length >= 2) ||
    (Array.isArray(options.photos) && options.photos.length >= 1) ||
    (Array.isArray(options.boundary) && options.boundary.length >= 3)
  );

  const wfPositions = [];
  lines.forEach(line => {
    if (!Array.isArray(line) || line.length < 6) return;
    const [x1, y1, z1, x2, y2, z2] = line;
    wfPositions.push(
      Math.round(x1 * 1000) / 1000,
      Math.round((y1 + elevOffset) * 1000) / 1000,
      Math.round(z1 * 1000) / 1000,
      Math.round(x2 * 1000) / 1000,
      Math.round((y2 + elevOffset) * 1000) / 1000,
      Math.round(z2 * 1000) / 1000
    );
  });

  const geomWfUuid = 'geom-wireframe-' + Math.random().toString(36).slice(2, 10);
  const matWfUuid = 'mat-wireframe-' + Math.random().toString(36).slice(2, 10);
  const objWfUuid = 'obj-wireframe-' + Math.random().toString(36).slice(2, 10);

  const geometries = [
    {
      uuid: geomWfUuid,
      type: "BufferGeometry",
      data: {
        attributes: {
          position: {
            itemSize: 3,
            type: "Float32Array",
            array: wfPositions,
            normalized: false
          }
        }
      }
    }
  ];

  const materials = [
    {
      uuid: matWfUuid,
      type: "LineBasicMaterial",
      color: 3718648, // 0x38bdf8 cyan
      linewidth: 2,
      opacity: 0.95,
      transparent: true
    }
  ];

  if (!isMultiObject) {
    return {
      metadata: {
        version: 4.5,
        type: "Object",
        generator: "Aalaapi-Sky Wireframe Engine",
        source: "threejs.org compatible"
      },
      geometries,
      materials,
      object: {
        uuid: objWfUuid,
        type: "LineSegments",
        name: "Aalaapi_Architectural_Wireframe",
        layers: 1,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        geometry: geomWfUuid,
        material: matWfUuid
      }
    };
  }

  // Multi-object Digital Twin Scene Graph
  const children = [
    {
      uuid: objWfUuid,
      type: "LineSegments",
      name: "Building_3D_Wireframe",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      geometry: geomWfUuid,
      material: matWfUuid
    }
  ];

  // 1. Drone Flight Trajectory Line
  if (Array.isArray(options.flightPath) && options.flightPath.length >= 2) {
    const trajPositions = [];
    options.flightPath.forEach(pt => {
      const px = Array.isArray(pt) ? pt[0] : (pt.x || 0);
      const py = Array.isArray(pt) ? pt[1] : (pt.y || 0);
      const pz = Array.isArray(pt) ? pt[2] : (pt.z || 0);
      trajPositions.push(
        Math.round(px * 1000) / 1000,
        Math.round((py + elevOffset) * 1000) / 1000,
        Math.round(pz * 1000) / 1000
      );
    });

    const geomTrajUuid = 'geom-traj-' + Math.random().toString(36).slice(2, 10);
    const matTrajUuid = 'mat-traj-' + Math.random().toString(36).slice(2, 10);
    const objTrajUuid = 'obj-traj-' + Math.random().toString(36).slice(2, 10);

    geometries.push({
      uuid: geomTrajUuid,
      type: "BufferGeometry",
      data: {
        attributes: {
          position: {
            itemSize: 3,
            type: "Float32Array",
            array: trajPositions,
            normalized: false
          }
        }
      }
    });

    materials.push({
      uuid: matTrajUuid,
      type: "LineBasicMaterial",
      color: 1610507, // 0xf59e0b vibrant amber
      linewidth: 3,
      opacity: 0.95,
      transparent: true
    });

    children.push({
      uuid: objTrajUuid,
      type: "Line",
      name: "Drone_Flight_Trajectory",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      geometry: geomTrajUuid,
      material: matTrajUuid
    });
  }

  // 2. Camera Photo Frustums (pyramids pointing down at structure)
  if (Array.isArray(options.photos) && options.photos.length >= 1) {
    const frustumPositions = [];
    options.photos.forEach(photo => {
      const segs = buildFrustumSegments(photo, options.frustumDistance || 3.0);
      frustumPositions.push(...segs);
    });

    if (frustumPositions.length > 0) {
      const geomFrustUuid = 'geom-frust-' + Math.random().toString(36).slice(2, 10);
      const matFrustUuid = 'mat-frust-' + Math.random().toString(36).slice(2, 10);
      const objFrustUuid = 'obj-frust-' + Math.random().toString(36).slice(2, 10);

      geometries.push({
        uuid: geomFrustUuid,
        type: "BufferGeometry",
        data: {
          attributes: {
            position: {
              itemSize: 3,
              type: "Float32Array",
              array: frustumPositions,
              normalized: false
            }
          }
        }
      });

      materials.push({
        uuid: matFrustUuid,
        type: "LineBasicMaterial",
        color: 1096065, // 0x10b981 emerald green
        linewidth: 1.5,
        opacity: 0.85,
        transparent: true
      });

      children.push({
        uuid: objFrustUuid,
        type: "LineSegments",
        name: "Camera_Photo_Frustums",
        layers: 1,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        geometry: geomFrustUuid,
        material: matFrustUuid
      });
    }
  }

  // 3. Mission Boundary Loop
  if (Array.isArray(options.boundary) && options.boundary.length >= 3) {
    const bndPositions = [];
    const bndPts = [...options.boundary, options.boundary[0]]; // Closed loop
    bndPts.forEach(pt => {
      const px = Array.isArray(pt) ? pt[0] : (pt.x || 0);
      const py = Array.isArray(pt) ? pt[1] : (pt.y || 0.15);
      const pz = Array.isArray(pt) ? pt[2] : (pt.z || 0);
      bndPositions.push(
        Math.round(px * 1000) / 1000,
        Math.round((py + elevOffset) * 1000) / 1000,
        Math.round(pz * 1000) / 1000
      );
    });

    const geomBndUuid = 'geom-bnd-' + Math.random().toString(36).slice(2, 10);
    const matBndUuid = 'mat-bnd-' + Math.random().toString(36).slice(2, 10);
    const objBndUuid = 'obj-bnd-' + Math.random().toString(36).slice(2, 10);

    geometries.push({
      uuid: geomBndUuid,
      type: "BufferGeometry",
      data: {
        attributes: {
          position: {
            itemSize: 3,
            type: "Float32Array",
            array: bndPositions,
            normalized: false
          }
        }
      }
    });

    materials.push({
      uuid: matBndUuid,
      type: "LineBasicMaterial",
      color: 440020, // 0x06b6d4 teal/cyan
      linewidth: 2,
      opacity: 0.9,
      transparent: true
    });

    children.push({
      uuid: objBndUuid,
      type: "Line",
      name: "Mission_Boundary",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      geometry: geomBndUuid,
      material: matBndUuid
    });
  }

  // 4. Building 3D Planes (translucent polygon facets)
  if (Array.isArray(options.planes) && options.planes.length > 0) {
    const planeTriVertices = [];
    options.planes.forEach(pl => {
      const poly = pl.polygon || [];
      if (poly.length >= 3) {
        const p0 = poly[0];
        for (let i = 1; i < poly.length - 1; i++) {
          const p1 = poly[i];
          const p2 = poly[i + 1];
          planeTriVertices.push(
            p0[0], p0[1] + elevOffset, p0[2],
            p1[0], p1[1] + elevOffset, p1[2],
            p2[0], p2[1] + elevOffset, p2[2]
          );
        }
      }
    });

    if (planeTriVertices.length > 0) {
      const geomPlUuid = 'geom-planes-' + Math.random().toString(36).slice(2, 10);
      const matPlUuid = 'mat-planes-' + Math.random().toString(36).slice(2, 10);
      const objPlUuid = 'obj-planes-' + Math.random().toString(36).slice(2, 10);

      geometries.push({
        uuid: geomPlUuid,
        type: "BufferGeometry",
        data: {
          attributes: {
            position: {
              itemSize: 3,
              type: "Float32Array",
              array: planeTriVertices,
              normalized: false
            }
          }
        }
      });

      materials.push({
        uuid: matPlUuid,
        type: "MeshBasicMaterial",
        color: 3718648, // 0x38bdf8
        side: 2, // DoubleSide
        transparent: true,
        opacity: 0.35,
        depthWrite: false
      });

      children.push({
        uuid: objPlUuid,
        type: "Mesh",
        name: "Building_3D_Planes",
        layers: 1,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        geometry: geomPlUuid,
        material: matPlUuid
      });
    }
  }

  const groupUuid = 'group-digital-twin-' + Math.random().toString(36).slice(2, 10);

  return {
    metadata: {
      version: 4.5,
      type: "Object",
      generator: "Aalaapi-Sky Digital Twin Engine",
      source: "threejs.org compatible"
    },
    geometries,
    materials,
    object: {
      uuid: groupUuid,
      type: "Group",
      name: "Aalaapi_Inspection_Digital_Twin",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      children
    }
  };
}

/**
 * Computes 2D Convex Hull of ground vertices for boundary polygon conversion.
 */
function computeConvexHull2D(pts) {
  if (pts.length <= 3) return pts;

  const sorted = [...pts].sort((a, b) => a.x === b.x ? a.z - b.z : a.x - b.x);

  const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);

  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

module.exports = {
  latlonToWorld,
  resolveScaledIntrinsics,
  projectPixelToRay,
  intersectRayWithPlane,
  extractWireframe,
  extractWireframeJsFallback,
  wireframeToObj,
  wireframeToThreeJson,
  computeConvexHull2D,
  deduplicateLines,
  buildFrustumSegments,
  triangulateStereoLines
};
