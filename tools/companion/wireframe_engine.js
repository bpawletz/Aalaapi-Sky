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
        const hasLines = Array.isArray(parsed.lines) && parsed.lines.length > 0;
        const hasSplats = Array.isArray(parsed.splatPoints) && parsed.splatPoints.length > 0;
        if (parsed.success && (hasLines || hasSplats)) {
          parsed.executionTimeMs = Date.now() - startTime;
          parsed.engine = parsed.source === 'rough_3d_ply' ? 'rough_3d_ply' : 'opencv_python';
          return parsed;
        }
        pythonDiagnostic = parsed;
      } catch (jsonErr) {
        // Invalid JSON output from Python worker
      }
    }

    const errMessage = pythonTimeoutOccurred
      ? `OpenCV Python 3D wireframe extraction timed out after ${Math.round(timeoutMs / 1000)}s while processing ${photoCount} photos. Try reducing photo count or processing preview imagery.`
      : (pythonDiagnostic && pythonDiagnostic.error)
        ? pythonDiagnostic.error
        : 'OpenCV Python 3D wireframe & splat extraction failed or Python/OpenCV is unavailable on Companion Bridge.';

    return {
      success: false,
      engine: 'opencv_python',
      lines: [],
      planes: [],
      linePlanes: [],
      splatPoints: [],
      splatSummary: { count: 0, rawCount: 0, pairsTriangulated: 0, avgReprojErrPx: null },
      count: 0,
      splatCount: 0,
      stereoPairsCount: pythonDiagnostic?.stereoPairsCount || 0,
      opencvVersion: pythonDiagnostic?.opencvVersion || null,
      diagnostics: pythonDiagnostic?.diagnostics || null,
      error: errMessage,
      executionTimeMs: Date.now() - startTime,
      timestamp: new Date().toISOString()
    };
  } catch (err) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    return {
      success: false,
      engine: 'opencv_python',
      lines: [],
      planes: [],
      linePlanes: [],
      splatPoints: [],
      count: 0,
      splatCount: 0,
      stereoPairsCount: 0,
      error: `OpenCV Python execution error: ${err.message}`,
      executionTimeMs: Date.now() - startTime,
      timestamp: new Date().toISOString()
    };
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

/**
 * Converts OpenCV triangulated RGB splat points to standard ASCII PLY format
 * compatible with CloudCompare, MeshLab, Blender, and 3DGS viewers.
 */
function splatsToPly(splatPoints = [], options = {}) {
  const elevOffset = typeof options.elevationOffset === 'number' ? options.elevationOffset : 0.0;
  const valid = (Array.isArray(splatPoints) ? splatPoints : []).filter(
    p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && Number.isFinite(Number(p.z))
  );
  const lines = [
    'ply',
    'format ascii 1.0',
    'comment Generated by Aalaapi Sky OpenCV cv2.triangulatePoints RGB Splat Preview',
    `element vertex ${valid.length}`,
    'property float x',
    'property float y',
    'property float z',
    'property float nx',
    'property float ny',
    'property float nz',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'property float scale',
    'end_header'
  ];
  for (const p of valid) {
    const x = Number(p.x).toFixed(4);
    const y = (Number(p.y) + elevOffset).toFixed(4);
    const z = Number(p.z).toFixed(4);
    const nx = Number.isFinite(Number(p.nx)) ? Number(p.nx).toFixed(4) : '0.0000';
    const ny = Number.isFinite(Number(p.ny)) ? Number(p.ny).toFixed(4) : '1.0000';
    const nz = Number.isFinite(Number(p.nz)) ? Number(p.nz).toFixed(4) : '0.0000';
    const r = Math.max(0, Math.min(255, Math.round(Number(p.r) || 0)));
    const g = Math.max(0, Math.min(255, Math.round(Number(p.g) || 0)));
    const b = Math.max(0, Math.min(255, Math.round(Number(p.b) || 0)));
    const scale = Number.isFinite(Number(p.scale)) ? Number(p.scale).toFixed(4) : '0.2500';
    lines.push(`${x} ${y} ${z} ${nx} ${ny} ${nz} ${r} ${g} ${b} ${scale}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = {
  latlonToWorld,
  resolveScaledIntrinsics,
  projectPixelToRay,
  intersectRayWithPlane,
  extractWireframe,
  wireframeToObj,
  wireframeToThreeJson,
  splatsToPly,
  computeConvexHull2D,
  deduplicateLines,
  buildFrustumSegments,
  triangulateStereoLines
};
