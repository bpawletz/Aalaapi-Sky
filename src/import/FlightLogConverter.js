/**
 * Flight Log -> Flight Plan Converter & Path Waypoint Densification Engine
 * Issue #404: Convert flight telemetry logs (RC 2, CSV, GPX, KML, GeoJSON, TXT, KMZ)
 * into Exact-Path or Boxed-In flight plan layers with interactive point selection
 * and waypoint densification/subdivision along the path.
 */

const FLIGHT_LOG_CONVERTER_DEFAULT_CONFIG = {
  mode: 'exact',                 // 'exact' | 'box' | 'facade'
  trimStartPct: 0,               // 0..100
  trimEndPct: 100,               // 0..100
  extractionStrategy: 'rdp',     // 'rdp' | 'distance' | 'time' | 'photos' | 'all'
  rdpToleranceMeters: 5,         // meters
  distanceIntervalMeters: 20,    // meters
  timeIntervalSeconds: 5,        // seconds
  exactPattern: 'freeform',      // 'freeform' | 'corridor'
  densifyMode: 'none',           // 'none' | 'spacing' | 'subdivide' | 'count'
  densifySpacingMeters: 15,      // meters
  densifySubdivideFactor: 2,     // 2..5
  densifyTargetCount: 40,        // target total waypoints
  preserveAltitude: true,
  preservePitch: true,
  preserveHeading: false,
  preserveSpeed: false,
  preservePhotos: true,
  enclosureShape: 'convex-hull', // 'convex-hull' | 'oriented-box' | 'axis-box' | 'ordered-polygon'
  enclosureBufferMeters: 0,      // -20..50 m
  boxPattern: 'polygon-grid',    // 'polygon-grid' | 'double' | 'single' | 'perimeter-patrol' | 'target-splat' | 'boundary-polygon'
  // 3D Vertical Facade Fill-In options (Issue #406)
  facadeEnvelopeShape: 'convex-hull', // 'convex-hull' | 'ordered-polygon' | 'rectangle'
  facadeInsetMeters: 0.5,             // inward safety margin from flown perimeter (0..5 m)
  facadePullBackMeters: 0,            // shift away from building along outward normal (-5..15 m)
  facadeFlipCameraSide: false,        // flip camera facing normal 180°
  facadeScanMode: 'horizontal-top-down', // 'horizontal-top-down' | 'horizontal-bottom-up' | 'vertical'
  facadeTierSpacingMeters: 3,         // vertical tier / column spacing (m)
  facadePhotoSpacingMeters: 3,        // horizontal / along-pass spacing (m)
  facadePitchMode: 'logged',          // 'logged' | 'custom'
  facadeCustomPitch: 0,               // -45..+30 deg
  facadeOutputPattern: 'freeform',    // 'freeform' | 'vertical-facade' | 'house-front-overhang'
  open3dAfterCreate: false,
  destination: 'new-layer',      // 'new-layer' | 'replace-active'
  layerName: ''
};

function _ltpHaversine(lat1, lon1, lat2, lon2) {
  if (typeof haversineDistance === 'function') {
    return haversineDistance(lat1, lon1, lat2, lon2);
  }
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

function _ltpGeoToLocal(lat, lon, refLat, refLon) {
  if (typeof geodeticToLocal === 'function') {
    return geodeticToLocal(lat, lon, refLat, refLon);
  }
  const radLat = refLat * Math.PI / 180;
  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * radLat) + 1.175 * Math.cos(4 * radLat);
  const mPerDegLon = 111412.84 * Math.cos(radLat) - 93.5 * Math.cos(3 * radLat);
  return {
    x: (lon - refLon) * mPerDegLon,
    y: (lat - refLat) * mPerDegLat
  };
}

function _ltpLocalToGeo(x, y, refLat, refLon, rotDeg = 0) {
  if (typeof localToGeodetic === 'function') {
    return localToGeodetic(x, y, refLat, refLon, rotDeg);
  }
  const rad = (rotDeg || 0) * Math.PI / 180;
  const rx = x * Math.cos(rad) - y * Math.sin(rad);
  const ry = x * Math.sin(rad) + y * Math.cos(rad);
  const radLat = refLat * Math.PI / 180;
  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * radLat) + 1.175 * Math.cos(4 * radLat);
  const mPerDegLon = 111412.84 * Math.cos(radLat) - 93.5 * Math.cos(3 * radLat);
  return {
    lat: refLat + ry / mPerDegLat,
    lon: refLon + rx / mPerDegLon
  };
}

function _ltpFiniteNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Shortest-arc linear interpolation between two compass headings in degrees [0, 360).
 */
function interpolateHeadingDeg(h1, h2, t) {
  const a1 = ((_ltpFiniteNum(h1, 0) % 360) + 360) % 360;
  const a2 = ((_ltpFiniteNum(h2, 0) % 360) + 360) % 360;
  let diff = a2 - a1;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return (((a1 + diff * t) % 360) + 360) % 360;
}

/**
 * Slices telemetry points by start/end percentage [0..100] while preserving original indices.
 */
function trimTelemetryPoints(points, startPct = 0, endPct = 100) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const valid = points
    .map((p, origIdx) => ({ ...p, _origIdx: p._origIdx !== undefined ? p._origIdx : origIdx }))
    .filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));
  if (valid.length <= 1) return valid;

  const sPct = Math.max(0, Math.min(100, _ltpFiniteNum(startPct, 0)));
  const ePct = Math.max(sPct, Math.min(100, _ltpFiniteNum(endPct, 100)));

  const startIdx = Math.min(valid.length - 1, Math.floor((sPct / 100) * (valid.length - 1)));
  const endIdx = Math.max(startIdx, Math.min(valid.length - 1, Math.ceil((ePct / 100) * (valid.length - 1))));
  return valid.slice(startIdx, endIdx + 1);
}

/**
 * 3D Ramer-Douglas-Peucker polyline simplification in local meters (x, y, z).
 * Preserves both horizontal turns and vertical altitude corners (critical for facade recon logs).
 */
function _rdpSimplifyLocal(ptsWithLocal, toleranceMeters) {
  const n = ptsWithLocal.length;
  if (n <= 2) return ptsWithLocal.slice();

  const tolSq = Math.max(0.01, toleranceMeters * toleranceMeters);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack = [[0, n - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop();
    if (end <= start + 1) continue;

    const a = ptsWithLocal[start];
    const b = ptsWithLocal[end];
    const dx = b._lx - a._lx;
    const dy = b._ly - a._ly;
    const dz = b._lz - a._lz;
    const segLenSq = dx * dx + dy * dy + dz * dz;

    let maxDistSq = -1;
    let maxIdx = -1;

    for (let i = start + 1; i < end; i++) {
      const p = ptsWithLocal[i];
      let dSq;
      if (segLenSq < 1e-9) {
        const px = p._lx - a._lx;
        const py = p._ly - a._ly;
        const pz = p._lz - a._lz;
        dSq = px * px + py * py + pz * pz;
      } else {
        const t = Math.max(0, Math.min(1, ((p._lx - a._lx) * dx + (p._ly - a._ly) * dy + (p._lz - a._lz) * dz) / segLenSq));
        const projX = a._lx + t * dx;
        const projY = a._ly + t * dy;
        const projZ = a._lz + t * dz;
        const ex = p._lx - projX;
        const ey = p._ly - projY;
        const ez = p._lz - projZ;
        dSq = ex * ex + ey * ey + ez * ez;
      }
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > tolSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx]);
      stack.push([maxIdx, end]);
    }
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(ptsWithLocal[i]);
  }
  return out;
}

/**
 * Extracts key anchor points from trimmed telemetry points using the chosen strategy.
 */
function extractLogKeyPoints(points, options = {}) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const valid = points.filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));
  if (valid.length <= 2) return valid.map((p, i) => ({ ...p, _origIdx: p._origIdx !== undefined ? p._origIdx : i }));

  const strategy = options.strategy || 'rdp';

  if (strategy === 'all') {
    return valid.map((p, i) => ({ ...p, _origIdx: p._origIdx !== undefined ? p._origIdx : i }));
  }

  if (strategy === 'photos') {
    const photos = valid.filter(p => Boolean(p.isPhoto));
    return photos.map((p, i) => ({ ...p, _origIdx: p._origIdx !== undefined ? p._origIdx : i }));
  }

  if (strategy === 'distance') {
    const interval = Math.max(1, _ltpFiniteNum(options.distanceIntervalMeters, 20));
    const result = [valid[0]];
    let accum = 0;
    for (let i = 1; i < valid.length; i++) {
      const d = _ltpHaversine(valid[i - 1].lat, valid[i - 1].lon, valid[i].lat, valid[i].lon);
      accum += d;
      if (accum >= interval || i === valid.length - 1) {
        if (result[result.length - 1] !== valid[i]) {
          result.push(valid[i]);
        }
        accum = 0;
      }
    }
    return result;
  }

  if (strategy === 'time') {
    const interval = Math.max(1, _ltpFiniteNum(options.timeIntervalSeconds, 5));
    const result = [valid[0]];
    let lastT = _ltpFiniteNum(valid[0].time, 0);
    for (let i = 1; i < valid.length; i++) {
      const curT = _ltpFiniteNum(valid[i].time, i);
      if ((curT - lastT) >= interval || i === valid.length - 1) {
        if (result[result.length - 1] !== valid[i]) {
          result.push(valid[i]);
        }
        lastT = curT;
      }
    }
    return result;
  }

  // Default: 3D Ramer-Douglas-Peucker simplification (x, y, z)
  const tolerance = Math.max(0.5, _ltpFiniteNum(options.rdpToleranceMeters, 5));
  const refLat = valid[0].lat;
  const refLon = valid[0].lon;
  const withLocal = valid.map((p, i) => {
    const loc = _ltpGeoToLocal(p.lat, p.lon, refLat, refLon);
    return { ...p, _origIdx: p._origIdx !== undefined ? p._origIdx : i, _lx: loc.x, _ly: loc.y, _lz: _ltpFiniteNum(p.alt, 0) };
  });
  return _rdpSimplifyLocal(withLocal, tolerance).map(({ _lx, _ly, _lz, ...rest }) => rest);
}

/**
 * Interpolates a synthetic waypoint at fraction t in (0, 1) between wpA and wpB.
 */
function _interpolateWaypointPair(wpA, wpB, t) {
  const lat = wpA.lat + (wpB.lat - wpA.lat) * t;
  const lon = wpA.lon + (wpB.lon - wpA.lon) * t;
  const altA = _ltpFiniteNum(wpA.alt, 50);
  const altB = _ltpFiniteNum(wpB.alt, altA);
  const alt = Math.round((altA + (altB - altA) * t) * 10) / 10;

  let pitch = null;
  if (wpA.pitch !== null && wpA.pitch !== undefined && wpB.pitch !== null && wpB.pitch !== undefined) {
    pitch = Math.round((_ltpFiniteNum(wpA.pitch, -60) + (_ltpFiniteNum(wpB.pitch, -60) - _ltpFiniteNum(wpA.pitch, -60)) * t) * 10) / 10;
  } else if (wpA.pitch !== null && wpA.pitch !== undefined) {
    pitch = wpA.pitch;
  }

  let speed = null;
  if (wpA.speed !== null && wpA.speed !== undefined && wpB.speed !== null && wpB.speed !== undefined) {
    speed = Math.round((_ltpFiniteNum(wpA.speed, 4) + (_ltpFiniteNum(wpB.speed, 4) - _ltpFiniteNum(wpA.speed, 4)) * t) * 10) / 10;
  } else if (wpA.speed !== null && wpA.speed !== undefined) {
    speed = wpA.speed;
  }

  let heading = null;
  const hA = wpA.heading !== undefined ? wpA.heading : wpA.yaw;
  const hB = wpB.heading !== undefined ? wpB.heading : wpB.yaw;
  if (hA !== null && hA !== undefined && hB !== null && hB !== undefined && Number.isFinite(Number(hA)) && Number.isFinite(Number(hB))) {
    heading = Math.round(interpolateHeadingDeg(hA, hB, t) * 10) / 10;
  }

  return {
    lat,
    lon,
    alt,
    pitch,
    yaw: heading !== null ? heading : 0,
    heading,
    speed,
    isPhoto: false,
    isDensified: true
  };
}

/**
 * Increases waypoints along a polyline using 'spacing', 'subdivide', or 'count' mode.
 */
function densifyWaypoints(waypoints, options = {}) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    return Array.isArray(waypoints) ? waypoints.map(w => ({ ...w })) : [];
  }
  const mode = options.mode || 'none';
  if (mode === 'none') {
    return waypoints.map(w => ({ ...w }));
  }

  if (mode === 'subdivide') {
    const factor = Math.max(2, Math.min(10, Math.round(_ltpFiniteNum(options.factor, 2))));
    const out = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      out.push({ ...a, isDensified: Boolean(a.isDensified) });
      for (let k = 1; k < factor; k++) {
        out.push(_interpolateWaypointPair(a, b, k / factor));
      }
    }
    out.push({ ...waypoints[waypoints.length - 1], isDensified: Boolean(waypoints[waypoints.length - 1].isDensified) });
    return out;
  }

  if (mode === 'spacing') {
    const maxSpacing = Math.max(1, _ltpFiniteNum(options.maxSpacingMeters, 15));
    const out = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      out.push({ ...a, isDensified: Boolean(a.isDensified) });
      const dist = _ltpHaversine(a.lat, a.lon, b.lat, b.lon);
      if (dist > maxSpacing) {
        const subLegs = Math.ceil(dist / maxSpacing);
        for (let k = 1; k < subLegs; k++) {
          out.push(_interpolateWaypointPair(a, b, k / subLegs));
        }
      }
    }
    out.push({ ...waypoints[waypoints.length - 1], isDensified: Boolean(waypoints[waypoints.length - 1].isDensified) });
    return out;
  }

  if (mode === 'count') {
    const targetCount = Math.max(2, Math.min(500, Math.round(_ltpFiniteNum(options.targetCount, 40))));
    if (targetCount <= 2) {
      return [{ ...waypoints[0] }, { ...waypoints[waypoints.length - 1] }];
    }
    const cumDist = [0];
    for (let i = 1; i < waypoints.length; i++) {
      const d = _ltpHaversine(waypoints[i - 1].lat, waypoints[i - 1].lon, waypoints[i].lat, waypoints[i].lon);
      cumDist.push(cumDist[i - 1] + d);
    }
    const totalDist = cumDist[cumDist.length - 1];
    if (totalDist < 0.01) {
      return waypoints.map(w => ({ ...w }));
    }

    const out = [{ ...waypoints[0], isDensified: false }];
    let segIdx = 0;
    for (let s = 1; s < targetCount - 1; s++) {
      const targetD = (s / (targetCount - 1)) * totalDist;
      while (segIdx < cumDist.length - 2 && cumDist[segIdx + 1] < targetD) {
        segIdx++;
      }
      const segStart = cumDist[segIdx];
      const segEnd = cumDist[segIdx + 1];
      const segLen = Math.max(1e-9, segEnd - segStart);
      const t = Math.max(0, Math.min(1, (targetD - segStart) / segLen));
      out.push(_interpolateWaypointPair(waypoints[segIdx], waypoints[segIdx + 1], t));
    }
    out.push({ ...waypoints[waypoints.length - 1], isDensified: false });
    return out;
  }

  return waypoints.map(w => ({ ...w }));
}

/**
 * Fallback 2D convex hull if Photogrammetry.js computeConvexHullGeo is unavailable.
 */
function _ltpConvexHullGeo(points) {
  if (typeof computeConvexHullGeo === 'function') {
    return computeConvexHullGeo(points);
  }
  const pts = points.map(p => ({ lat: p.lat, lon: p.lon })).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (pts.length < 3) return pts;
  pts.sort((a, b) => a.lon === b.lon ? a.lat - b.lat : a.lon - b.lon);
  const cross = (o, a, b) => (a.lon - o.lon) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lon - o.lon);
  const lower = [];
  for (let i = 0; i < pts.length; i++) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0) lower.pop();
    lower.push(pts[i]);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) upper.pop();
    upper.push(pts[i]);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Offsets a polygon outward (positive bufferMeters) or inward (negative) relative to its centroid in local meters.
 */
function _offsetLocalPolygon(localVerts, bufferMeters) {
  if (!Array.isArray(localVerts) || localVerts.length < 3 || Math.abs(bufferMeters) < 0.05) {
    return localVerts;
  }
  let cx = 0, cy = 0;
  localVerts.forEach(v => { cx += v.x; cy += v.y; });
  cx /= localVerts.length;
  cy /= localVerts.length;

  return localVerts.map(v => {
    const dx = v.x - cx;
    const dy = v.y - cy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return { x: v.x, y: v.y };
    const newLen = Math.max(2, len + bufferMeters);
    const scale = newLen / len;
    return { x: cx + dx * scale, y: cy + dy * scale };
  });
}

/**
 * Computes an enclosing polygon or bounding box around selected flight log points.
 * Returns { vertices: [{lat, lon, x, y}], centerLat, centerLon, width, height, rotationDeg, shape }.
 */
function computeEnclosureFromPoints(points, shape = 'convex-hull', bufferMeters = 0) {
  const valid = (Array.isArray(points) ? points : [])
    .filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));
  if (valid.length === 0) return null;

  const buf = _ltpFiniteNum(bufferMeters, 0);

  // Reference origin = mean of valid points
  let sumLat = 0, sumLon = 0;
  valid.forEach(p => { sumLat += p.lat; sumLon += p.lon; });
  const refLat = sumLat / valid.length;
  const refLon = sumLon / valid.length;

  const localPts = valid.map(p => _ltpGeoToLocal(p.lat, p.lon, refLat, refLon));

  // Helper to finalize local vertices into geodetic + re-centered local offsets
  const finalizeFromLocalVerts = (verts, explicitWidth, explicitHeight, explicitRotDeg) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    let cx = 0, cy = 0;
    verts.forEach(v => {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
      cx += v.x;
      cy += v.y;
    });
    cx /= verts.length;
    cy /= verts.length;
    const centerGeo = _ltpLocalToGeo(cx, cy, refLat, refLon, 0);
    const finalVertices = verts.map(v => {
      const geo = _ltpLocalToGeo(v.x, v.y, refLat, refLon, 0);
      const rel = _ltpGeoToLocal(geo.lat, geo.lon, centerGeo.lat, centerGeo.lon);
      return { lat: geo.lat, lon: geo.lon, x: rel.x, y: rel.y };
    });
    const width = Math.max(10, Math.round(explicitWidth !== undefined ? explicitWidth : (maxX - minX)));
    const height = Math.max(10, Math.round(explicitHeight !== undefined ? explicitHeight : (maxY - minY)));
    const rotationDeg = Math.round((explicitRotDeg !== undefined ? explicitRotDeg : 0) * 10) / 10;
    return {
      vertices: finalVertices,
      centerLat: centerGeo.lat,
      centerLon: centerGeo.lon,
      width,
      height,
      rotationDeg,
      shape
    };
  };

  if (shape === 'axis-box' || valid.length < 3) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    localPts.forEach(p => {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    });
    // Guarantee minimum 10m box even for collinear/2-point tracks
    if ((maxX - minX) < 10) { const mid = (minX + maxX) / 2; minX = mid - 5; maxX = mid + 5; }
    if ((maxY - minY) < 10) { const mid = (minY + maxY) / 2; minY = mid - 5; maxY = mid + 5; }
    minX -= buf; maxX += buf; minY -= buf; maxY += buf;
    if (maxX <= minX + 4) { const m = (minX + maxX) / 2; minX = m - 5; maxX = m + 5; }
    if (maxY <= minY + 4) { const m = (minY + maxY) / 2; minY = m - 5; maxY = m + 5; }
    const boxVerts = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY }
    ];
    return finalizeFromLocalVerts(boxVerts, maxX - minX, maxY - minY, 0);
  }

  if (shape === 'ordered-polygon') {
    const buffered = _offsetLocalPolygon(localPts, buf);
    return finalizeFromLocalVerts(buffered);
  }

  // Compute convex hull first (used for both 'convex-hull' and 'oriented-box')
  const hullGeo = _ltpConvexHullGeo(valid);
  const hullLocal = hullGeo.map(p => _ltpGeoToLocal(p.lat, p.lon, refLat, refLon));

  if (shape === 'oriented-box' && hullLocal.length >= 2) {
    let bestArea = Infinity;
    let bestParams = null;

    for (let i = 0; i < hullLocal.length; i++) {
      const a = hullLocal[i];
      const b = hullLocal[(i + 1) % hullLocal.length];
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const cosA = Math.cos(-angle);
      const sinA = Math.sin(-angle);

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let j = 0; j < hullLocal.length; j++) {
        const p = hullLocal[j];
        const rx = p.x * cosA - p.y * sinA;
        const ry = p.x * sinA + p.y * cosA;
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry;
        if (ry > maxY) maxY = ry;
      }
      const w = Math.max(10, maxX - minX);
      const h = Math.max(10, maxY - minY);
      const area = w * h;
      if (area < bestArea) {
        bestArea = area;
        bestParams = { angle, minX, maxX, minY, maxY };
      }
    }

    if (bestParams) {
      let { angle, minX, maxX, minY, maxY } = bestParams;
      minX -= buf; maxX += buf; minY -= buf; maxY += buf;
      if (maxX <= minX + 4) { const m = (minX + maxX) / 2; minX = m - 5; maxX = m + 5; }
      if (maxY <= minY + 4) { const m = (minY + maxY) / 2; minY = m - 5; maxY = m + 5; }

      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const rotCorners = [
        { rx: minX, ry: minY },
        { rx: maxX, ry: minY },
        { rx: maxX, ry: maxY },
        { rx: minX, ry: maxY }
      ].map(c => ({
        x: c.rx * cosA - c.ry * sinA,
        y: c.rx * sinA + c.ry * cosA
      }));

      // Map math CCW angle to Aalaapi Sky gridRotation (clockwise degrees from East/North)
      const rotDeg = (((-angle * 180 / Math.PI) % 360) + 360) % 360;
      return finalizeFromLocalVerts(rotCorners, maxX - minX, maxY - minY, rotDeg);
    }
  }

  // Default: 'convex-hull'
  const bufferedHull = _offsetLocalPolygon(hullLocal, buf);
  return finalizeFromLocalVerts(bufferedHull);
}

/**
 * Computes total horizontal path distance in meters for a waypoint array.
 */
function computePolylineDistanceMeters(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += _ltpHaversine(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  }
  return total;
}

// ============================================================================
// 3D Vertical Facade Plane Fit, (U, Z) Elevation Clipping & Fill-In (Issue #406)
// ============================================================================

/**
 * Fits a best-fit vertical facade plane to selected 3D log points via 2D horizontal PCA.
 * Auto-infers camera facing direction from logged aircraft yaw (with manual 180° flip).
 */
function fitVerticalFacadePlane(points, flipCameraSide = false) {
  const valid = (Array.isArray(points) ? points : [])
    .filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));
  if (valid.length < 2) return null;

  let sumLat = 0, sumLon = 0;
  valid.forEach(p => { sumLat += Number(p.lat); sumLon += Number(p.lon); });
  const centerLat = sumLat / valid.length;
  const centerLon = sumLon / valid.length;

  const locals = valid.map(p => {
    const loc = _ltpGeoToLocal(Number(p.lat), Number(p.lon), centerLat, centerLon);
    return {
      x: loc.x,
      y: loc.y,
      z: Math.max(1, _ltpFiniteNum(p.alt, 15)),
      yaw: p.heading !== undefined && p.heading !== null ? p.heading : p.yaw,
      pitch: _ltpFiniteNum(p.pitch, 0),
      raw: p
    };
  });

  // 2x2 horizontal covariance matrix for principal tangent axis uHat = (ux, uy)
  let sxx = 0, syy = 0, sxy = 0;
  locals.forEach(p => {
    sxx += p.x * p.x;
    syy += p.y * p.y;
    sxy += p.x * p.y;
  });

  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let ux = Math.cos(theta);
  let uy = Math.sin(theta);

  // Perpendicular normal nHat = (-uy, ux) (90° CCW from uHat, i.e., "North" when uHat is "East")
  let nx = -uy;
  let ny = ux;

  // Auto-infer which side of the plane the drone camera was facing using logged yaw
  let sumYawX = 0, sumYawY = 0, yawCount = 0;
  locals.forEach(p => {
    if (p.yaw !== null && p.yaw !== undefined && Number.isFinite(Number(p.yaw))) {
      const yRad = (Number(p.yaw) * Math.PI) / 180;
      // Compass bearing: 0° = North (0, 1), 90° = East (1, 0)
      sumYawX += Math.sin(yRad);
      sumYawY += Math.cos(yRad);
      yawCount++;
    }
  });
  if (yawCount > 0 && Math.hypot(sumYawX, sumYawY) > 0.1) {
    const dot = sumYawX * nx + sumYawY * ny;
    if (dot < 0) {
      // Flip both tangent and normal so nHat points toward the facade and uHat points left->right when facing it
      ux = -ux; uy = -uy;
      nx = -nx; ny = -ny;
    }
  }

  if (flipCameraSide) {
    ux = -ux; uy = -uy;
    nx = -nx; ny = -ny;
  }

  // Project points onto (u, v, z)
  let minU = Infinity, maxU = -Infinity, minZ = Infinity, maxZ = -Infinity, sumVSq = 0;
  const projected = locals.map(p => {
    const u = p.x * ux + p.y * uy;
    const v = p.x * nx + p.y * ny;
    const z = p.z;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    sumVSq += v * v;
    return { u, v, z, x: p.x, y: p.y, pitch: p.pitch, raw: p.raw };
  });

  // Shift u so 0 is at the horizontal midpoint of the facade span
  const uMid = (minU + maxU) / 2;
  const centerShiftGeo = _ltpLocalToGeo(uMid * ux, uMid * uy, centerLat, centerLon, 0);
  projected.forEach(p => { p.u -= uMid; });
  minU -= uMid;
  maxU -= uMid;

  // Compass heading of nHat (facing facade): atan2(East=nx, North=ny)
  const cameraHeadingDeg = (((Math.atan2(nx, ny) * 180) / Math.PI) + 360) % 360;
  // Aalaapi Sky gridRotation maps local +x (East) to uHat = (ux, uy) and local +y (North) to nHat = (nx, ny)
  const gridRotation = (((Math.atan2(uy, ux) * 180) / Math.PI) + 360) % 360;

  return {
    centerLat: centerShiftGeo.lat,
    centerLon: centerShiftGeo.lon,
    ux,
    uy,
    nx,
    ny,
    cameraHeadingDeg: Math.round(cameraHeadingDeg * 10) / 10,
    gridRotation: Math.round(gridRotation * 10) / 10,
    minU,
    maxU,
    widthMeters: Math.max(4, Math.round((maxU - minU) * 10) / 10),
    minAlt: Math.max(2, Math.round(minZ * 10) / 10),
    maxAlt: Math.max(Math.round(minZ * 10) / 10 + 1, Math.round(maxZ * 10) / 10),
    rmsDepthMeters: Math.round(Math.sqrt(sumVSq / locals.length) * 100) / 100,
    projected
  };
}

/**
 * Computes a 2D convex hull in (u, z) elevation space.
 */
function _convexHull2DUZ(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return pts ? pts.slice() : [];
  const sorted = pts.map(p => ({ u: p.u, z: p.z })).sort((a, b) => a.u === b.u ? a.z - b.z : a.u - b.u);
  const cross = (o, a, b) => (a.u - o.u) * (b.z - o.z) - (a.z - o.z) * (b.u - o.u);
  const lower = [];
  for (let i = 0; i < sorted.length; i++) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], sorted[i]) <= 0) lower.pop();
    lower.push(sorted[i]);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], sorted[i]) <= 0) upper.pop();
    upper.push(sorted[i]);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Computes the safe 2D elevation envelope in (u, z) space and shrinks it inward by insetMeters.
 */
function computeElevationEnvelopeUZ(projectedPts, shape = 'convex-hull', insetMeters = 0.5) {
  if (!Array.isArray(projectedPts) || projectedPts.length < 2) return null;
  let minU = Infinity, maxU = -Infinity, minZ = Infinity, maxZ = -Infinity;
  projectedPts.forEach(p => {
    if (p.u < minU) minU = p.u;
    if (p.u > maxU) maxU = p.u;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  });

  // Ensure minimum 1m height/width if recon points were on a single line
  if (maxZ - minZ < 1) { maxZ = minZ + 4; }
  if (maxU - minU < 2) { const m = (minU + maxU) / 2; minU = m - 2; maxU = m + 2; }

  let rawPoly;
  if (shape === 'rectangle' || projectedPts.length < 3) {
    rawPoly = [
      { u: minU, z: minZ },
      { u: maxU, z: minZ },
      { u: maxU, z: maxZ },
      { u: minU, z: maxZ }
    ];
  } else if (shape === 'ordered-polygon') {
    rawPoly = projectedPts.map(p => ({ u: p.u, z: p.z }));
  } else {
    const hull = _convexHull2DUZ(projectedPts);
    rawPoly = hull.length >= 3 ? hull : [
      { u: minU, z: minZ },
      { u: maxU, z: minZ },
      { u: maxU, z: maxZ },
      { u: minU, z: maxZ }
    ];
  }

  const inset = Math.max(0, _ltpFiniteNum(insetMeters, 0));
  if (inset < 0.05) {
    return { rawPoly, safePoly: rawPoly.map(p => ({ ...p })), minU, maxU, minZ, maxZ };
  }

  // Shrink inward toward centroid, clamped so vertices never cross the centroid
  let cu = 0, cz = 0;
  rawPoly.forEach(p => { cu += p.u; cz += p.z; });
  cu /= rawPoly.length;
  cz /= rawPoly.length;

  const safePoly = rawPoly.map(p => {
    const du = p.u - cu;
    const dz = p.z - cz;
    const len = Math.hypot(du, dz);
    if (len < 0.5) return { u: p.u, z: p.z };
    const clampedInset = Math.min(inset, len * 0.45);
    const scale = (len - clampedInset) / len;
    return { u: cu + du * scale, z: Math.max(2, cz + dz * scale) };
  });

  let sMinU = Infinity, sMaxU = -Infinity, sMinZ = Infinity, sMaxZ = -Infinity;
  safePoly.forEach(p => {
    if (p.u < sMinU) sMinU = p.u;
    if (p.u > sMaxU) sMaxU = p.u;
    if (p.z < sMinZ) sMinZ = p.z;
    if (p.z > sMaxZ) sMaxZ = p.z;
  });

  return { rawPoly, safePoly, minU: sMinU, maxU: sMaxU, minZ: sMinZ, maxZ: sMaxZ };
}

/**
 * Exact scanline-polygon intersection in (u, z) space.
 * Returns sorted safe [a, b] intervals along the scanline (handles convex AND concave polygons).
 */
function clipScanlineToPolygon2D(coord, poly2D, isHorizontal = true) {
  if (!Array.isArray(poly2D) || poly2D.length < 3) return [];
  const hits = [];
  const n = poly2D.length;
  for (let i = 0; i < n; i++) {
    const p1 = poly2D[i];
    const p2 = poly2D[(i + 1) % n];
    const a1 = isHorizontal ? p1.z : p1.u;
    const a2 = isHorizontal ? p2.z : p2.u;
    const b1 = isHorizontal ? p1.u : p1.z;
    const b2 = isHorizontal ? p2.u : p2.z;

    // Half-open interval test avoids double-counting shared vertices
    if ((a1 <= coord && a2 > coord) || (a2 <= coord && a1 > coord)) {
      const t = (coord - a1) / (a2 - a1);
      hits.push(b1 + t * (b2 - b1));
    }
  }
  hits.sort((x, y) => x - y);
  const intervals = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    if (hits[i + 1] - hits[i] >= 0.25) {
      intervals.push([hits[i], hits[i + 1]]);
    }
  }
  return intervals;
}

/**
 * Generates serpentine 3D facade fill-in waypoints strictly inside the safe (u, z) envelope,
 * shifted away from the wall by pullBackMeters and optionally pruned against active 3D Exclusion Zones.
 */
function generateFacadeFillInWaypoints(plane, envelopeUZ, options = {}) {
  if (!plane || !envelopeUZ || !Array.isArray(envelopeUZ.safePoly) || envelopeUZ.safePoly.length < 3) {
    return [];
  }

  const scanMode = options.scanMode || 'horizontal-top-down';
  const tierSpacing = Math.max(0.5, _ltpFiniteNum(options.tierSpacingMeters, 3));
  const photoSpacing = Math.max(0.5, _ltpFiniteNum(options.photoSpacingMeters, 3));
  const pullBack = _ltpFiniteNum(options.pullBackMeters, 0); // positive = pull away from wall (-nHat)
  const pitch = Math.max(-90, Math.min(30, _ltpFiniteNum(options.gimbalPitch, 0)));
  const heading = plane.cameraHeadingDeg;
  const speed = Math.max(1, Math.min(15, _ltpFiniteNum(options.speed, 3)));
  const activeExclusionZones = Array.isArray(options.exclusionZones) ? options.exclusionZones : [];

  const isVertical = scanMode === 'vertical';
  const isBottomUp = scanMode === 'horizontal-bottom-up';
  const poly = envelopeUZ.safePoly;

  const uzPoints = [];

  if (!isVertical) {
    const spanZ = Math.max(0.5, envelopeUZ.maxZ - envelopeUZ.minZ);
    const nTiers = Math.max(2, Math.round(spanZ / tierSpacing) + 1);
    const eps = Math.min(0.05, spanZ * 0.01);
    for (let t = 0; t < nTiers; t++) {
      const frac = nTiers === 1 ? 0.5 : t / (nTiers - 1);
      let zVal = isBottomUp
        ? (envelopeUZ.minZ + eps + frac * (spanZ - 2 * eps))
        : (envelopeUZ.maxZ - eps - frac * (spanZ - 2 * eps));
      const intervals = clipScanlineToPolygon2D(zVal, poly, true);
      if (intervals.length === 0) continue;

      const leftToRight = (t % 2 === 0);
      const orderedIntervals = leftToRight ? intervals : intervals.slice().reverse();
      orderedIntervals.forEach(([uStart, uEnd]) => {
        const segLen = Math.max(0, uEnd - uStart);
        const nSteps = Math.max(2, Math.round(segLen / photoSpacing) + 1);
        for (let s = 0; s < nSteps; s++) {
          const f = nSteps === 1 ? 0 : s / (nSteps - 1);
          const uVal = leftToRight ? (uStart + f * segLen) : (uEnd - f * segLen);
          uzPoints.push({ u: uVal, z: zVal, tierIndex: t });
        }
      });
    }
  } else {
    const spanU = Math.max(0.5, envelopeUZ.maxU - envelopeUZ.minU);
    const nCols = Math.max(2, Math.round(spanU / tierSpacing) + 1);
    const eps = Math.min(0.05, spanU * 0.01);
    for (let c = 0; c < nCols; c++) {
      const frac = nCols === 1 ? 0.5 : c / (nCols - 1);
      const uVal = envelopeUZ.minU + eps + frac * (spanU - 2 * eps);
      const intervals = clipScanlineToPolygon2D(uVal, poly, false);
      if (intervals.length === 0) continue;

      const topToBottom = (c % 2 === 0);
      const orderedIntervals = topToBottom ? intervals.slice().reverse() : intervals;
      orderedIntervals.forEach(([zLow, zHigh]) => {
        const segLen = Math.max(0, zHigh - zLow);
        const nSteps = Math.max(2, Math.round(segLen / photoSpacing) + 1);
        for (let s = 0; s < nSteps; s++) {
          const f = nSteps === 1 ? 0 : s / (nSteps - 1);
          const zVal = topToBottom ? (zHigh - f * segLen) : (zLow + f * segLen);
          uzPoints.push({ u: uVal, z: zVal, tierIndex: c });
        }
      });
    }
  }

  // Convert (u, z) on pulled-back plane into geodetic waypoints
  const waypoints = [];
  for (let i = 0; i < uzPoints.length; i++) {
    const pt = uzPoints[i];
    const lx = pt.u * plane.ux - pullBack * plane.nx;
    const ly = pt.u * plane.uy - pullBack * plane.ny;
    const geo = _ltpLocalToGeo(lx, ly, plane.centerLat, plane.centerLon, 0);
    const alt = Math.max(2, Math.round(pt.z * 10) / 10);

    const wp = {
      lat: geo.lat,
      lon: geo.lon,
      x: Math.round(lx * 100) / 100,
      y: Math.round(ly * 100) / 100,
      u: Math.round(pt.u * 100) / 100,
      alt,
      pitch,
      gimbalPitch: pitch,
      heading,
      yaw: heading,
      headingMode: 'smoothTransition',
      speed,
      isPhoto: true,
      tierIndex: pt.tierIndex
    };

    // Prune against active 3D exclusion zones (trees, poles, neighboring structures) if present
    let blocked = false;
    if (activeExclusionZones.length > 0 && typeof isPointInExclusionZone === 'function') {
      for (let zIdx = 0; zIdx < activeExclusionZones.length; zIdx++) {
        if (isPointInExclusionZone(wp, activeExclusionZones[zIdx], plane.centerLat, plane.centerLon)) {
          blocked = true;
          break;
        }
      }
    }
    if (!blocked) {
      waypoints.push(wp);
    }
  }

  return waypoints;
}

/**
 * Pure builder: converts selected anchor points + converter config into a ready-to-add
 * Aalaapi Sky flight layer object and summary stats.
 */
function buildLayerFromFlightLog(telemetryData, selectedPoints, config = {}) {
  const cfg = { ...FLIGHT_LOG_CONVERTER_DEFAULT_CONFIG, ...config };
  const pts = (Array.isArray(selectedPoints) ? selectedPoints : [])
    .filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));

  if (pts.length < 2) return null;

  // Compute altitude/speed/pitch averages for layer defaults
  const alts = pts.map(p => _ltpFiniteNum(p.alt, 50)).filter(a => a > 0);
  const avgAlt = alts.length > 0 ? Math.max(5, Math.round(alts.reduce((s, a) => s + a, 0) / alts.length)) : 50;
  const pitches = pts.map(p => _ltpFiniteNum(p.pitch, -60));
  const avgPitch = pitches.length > 0 ? Math.max(-90, Math.min(30, Math.round(pitches.reduce((s, v) => s + v, 0) / pitches.length))) : -60;
  const speeds = pts.map(p => _ltpFiniteNum(p.speed, 4)).filter(s => s >= 1 && s <= 15);
  const avgSpeed = speeds.length > 0 ? Math.round((speeds.reduce((s, v) => s + v, 0) / speeds.length) * 10) / 10 : 4;

  const flightLabel = (telemetryData && telemetryData.flightId)
    ? String(telemetryData.flightId).replace(/\.(txt|csv|gpx|kml|geojson|json|kmz)$/i, '')
    : 'FlightLog';

  const colorIdx = (typeof MissionStore !== 'undefined' && Array.isArray(MissionStore.state.flightLayers))
    ? MissionStore.state.flightLayers.length
    : 0;

  if (cfg.mode === 'facade') {
    const plane = fitVerticalFacadePlane(pts, Boolean(cfg.facadeFlipCameraSide));
    if (!plane) return null;
    const envelopeUZ = computeElevationEnvelopeUZ(plane.projected, cfg.facadeEnvelopeShape, cfg.facadeInsetMeters);
    if (!envelopeUZ) return null;

    const facadePitch = cfg.facadePitchMode === 'custom'
      ? Math.max(-90, Math.min(30, _ltpFiniteNum(cfg.facadeCustomPitch, 0)))
      : avgPitch;

    const activeExclusionZones = (typeof MissionStore !== 'undefined' && Array.isArray(MissionStore.state.flightLayers))
      ? MissionStore.state.flightLayers.filter(l => l && l.enabled && (l.isExclusionZone || l.pattern === 'exclusion-box' || l.pattern === 'exclusion-freeform'))
      : [];

    const fillWps = generateFacadeFillInWaypoints(plane, envelopeUZ, {
      scanMode: cfg.facadeScanMode,
      tierSpacingMeters: cfg.facadeTierSpacingMeters,
      photoSpacingMeters: cfg.facadePhotoSpacingMeters,
      pullBackMeters: cfg.facadePullBackMeters,
      gimbalPitch: facadePitch,
      speed: avgSpeed,
      exclusionZones: activeExclusionZones
    });

    const outPattern = cfg.facadeOutputPattern || 'freeform';
    const layerName = (cfg.layerName && cfg.layerName.trim())
      ? cfg.layerName.trim()
      : `${flightLabel} (${outPattern === 'freeform' ? 'Facade Fill-In' : (typeof getPatternDisplayName === 'function' ? getPatternDisplayName(outPattern) : outPattern)})`;

    const layer = (typeof createDefaultLayer === 'function')
      ? createDefaultLayer(null, layerName, colorIdx, outPattern, plane.centerLat, plane.centerLon)
      : {
          id: `layer-${Date.now()}`,
          name: layerName,
          enabled: true,
          pattern: outPattern,
          centerLat: plane.centerLat,
          centerLon: plane.centerLon
        };

    layer.centerLat = plane.centerLat;
    layer.centerLon = plane.centerLon;
    layer.gridRotation = plane.gridRotation;
    layer.gimbalPitch = facadePitch;
    layer.speed = avgSpeed;

    if (outPattern === 'vertical-facade') {
      const standoff = Math.max(3, Math.round(10 + Math.max(0, _ltpFiniteNum(cfg.facadePullBackMeters, 0))));
      // Offset wall center forward along nHat so drone flight plane sits at the flown/pulled-back plane
      const wallCenter = _ltpLocalToGeo(
        (standoff - _ltpFiniteNum(cfg.facadePullBackMeters, 0)) * plane.nx,
        (standoff - _ltpFiniteNum(cfg.facadePullBackMeters, 0)) * plane.ny,
        plane.centerLat,
        plane.centerLon,
        0
      );
      layer.centerLat = wallCenter.lat;
      layer.centerLon = wallCenter.lon;
      layer.facadeWidth = Math.max(5, Math.round(envelopeUZ.maxU - envelopeUZ.minU));
      layer.facadeMinAlt = Math.max(2, Math.round(envelopeUZ.minZ));
      layer.facadeMaxAlt = Math.max(layer.facadeMinAlt + 2, Math.round(envelopeUZ.maxZ));
      layer.facadeStandoff = standoff;
      layer.facadeScanMode = cfg.facadeScanMode === 'vertical' ? 'vertical' : 'horizontal';
      layer.facadeHeadingMode = 'perpendicular';
      layer.altitude = Math.round((layer.facadeMinAlt + layer.facadeMaxAlt) / 2);
    } else if (outPattern === 'house-front-overhang') {
      const standoff = Math.max(4, Math.round(8 + Math.max(0, _ltpFiniteNum(cfg.facadePullBackMeters, 0))));
      const wallCenter = _ltpLocalToGeo(
        (standoff - _ltpFiniteNum(cfg.facadePullBackMeters, 0)) * plane.nx,
        (standoff - _ltpFiniteNum(cfg.facadePullBackMeters, 0)) * plane.ny,
        plane.centerLat,
        plane.centerLon,
        0
      );
      layer.centerLat = wallCenter.lat;
      layer.centerLon = wallCenter.lon;
      layer.houseWidth = Math.max(6, Math.round(envelopeUZ.maxU - envelopeUZ.minU));
      layer.houseEaveAlt = Math.max(3, Math.round(envelopeUZ.minZ + (envelopeUZ.maxZ - envelopeUZ.minZ) * 0.65));
      layer.housePeakAlt = Math.max(layer.houseEaveAlt + 2, Math.round(envelopeUZ.maxZ));
      layer.houseStandoff = standoff;
      layer.altitude = layer.houseEaveAlt;
    } else {
      // 'freeform': exact obstacle-clipped 3D serpentine facade fill-in
      const builtWps = fillWps.map((w, idx) => ({
        ...w,
        idx,
        isModified: true,
        isRingStart: false,
        ringIndex: null,
        layerId: layer.id,
        layerName: layer.name,
        layerPattern: 'freeform',
        layerHeadingMode: 'smoothTransition',
        origLat: w.lat,
        origLon: w.lon,
        origX: w.x,
        origY: w.y,
        origAlt: w.alt,
        origPitch: w.pitch,
        origHeading: w.heading,
        origIsRingStart: false,
        origIsModified: true
      }));
      layer.headingMode = 'smoothTransition';
      layer.altitude = Math.round((envelopeUZ.minZ + envelopeUZ.maxZ) / 2);
      layer.freeformWaypoints = builtWps;
      layer.freeformPhotos = builtWps.map(w => ({
        lat: w.lat, lon: w.lon, x: w.x, y: w.y, alt: w.alt, pitch: w.pitch, heading: w.heading
      }));
      layer.waypoints = builtWps;
    }

    return {
      layer,
      centerLat: layer.centerLat,
      centerLon: layer.centerLon,
      enclosure: null,
      facadePlane: plane,
      facadeEnvelopeUZ: envelopeUZ,
      waypoints: fillWps,
      stats: {
        anchorCount: pts.length,
        finalWaypointCount: fillWps.length,
        distanceMeters: Math.round(computePolylineDistanceMeters(fillWps)),
        widthMeters: Math.round(envelopeUZ.maxU - envelopeUZ.minU),
        heightMeters: Math.round(envelopeUZ.maxZ - envelopeUZ.minZ),
        avgAlt: Math.round((envelopeUZ.minZ + envelopeUZ.maxZ) / 2),
        rmsDepthMeters: plane.rmsDepthMeters,
        cameraHeadingDeg: plane.cameraHeadingDeg
      }
    };
  }

  if (cfg.mode === 'box') {
    const enclosure = computeEnclosureFromPoints(pts, cfg.enclosureShape, cfg.enclosureBufferMeters);
    if (!enclosure || enclosure.vertices.length < 3) return null;

    const pattern = cfg.boxPattern || 'polygon-grid';
    const layerName = (cfg.layerName && cfg.layerName.trim())
      ? cfg.layerName.trim()
      : `${flightLabel} (Boxed ${typeof getPatternDisplayName === 'function' ? getPatternDisplayName(pattern) : pattern})`;

    const layer = (typeof createDefaultLayer === 'function')
      ? createDefaultLayer(null, layerName, colorIdx, pattern, enclosure.centerLat, enclosure.centerLon)
      : {
          id: `layer-${Date.now()}`,
          name: layerName,
          enabled: true,
          pattern,
          centerLat: enclosure.centerLat,
          centerLon: enclosure.centerLon
        };

    layer.centerLat = enclosure.centerLat;
    layer.centerLon = enclosure.centerLon;
    layer.altitude = avgAlt;
    layer.gimbalPitch = avgPitch;
    layer.speed = avgSpeed;

    if (pattern === 'double' || pattern === 'single') {
      layer.gridWidth = Math.max(20, Math.min(2000, enclosure.width));
      layer.gridHeight = Math.max(20, Math.min(2000, enclosure.height));
      layer.gridRotation = enclosure.rotationDeg || 0;
    } else if (pattern === 'target-splat') {
      layer.targetMode = 'polygon';
      layer.targetPoly = enclosure.vertices.map(v => ({ lat: v.lat, lon: v.lon, x: v.x, y: v.y }));
      layer.polygonVertices = enclosure.vertices.map(v => ({ lat: v.lat, lon: v.lon, x: v.x, y: v.y }));
      layer.gridWidth = Math.max(20, Math.min(2000, enclosure.width));
      layer.gridHeight = Math.max(20, Math.min(2000, enclosure.height));
    } else if (pattern === 'boundary-polygon') {
      layer.isDrawingLayer = true;
      layer.boundaryPolygon = enclosure.vertices.map(v => ({ lat: v.lat, lon: v.lon, x: v.x, y: v.y }));
      layer.polygonVertices = enclosure.vertices.map(v => ({ lat: v.lat, lon: v.lon, x: v.x, y: v.y }));
    } else {
      // 'polygon-grid', 'perimeter-patrol'
      layer.polygonVertices = enclosure.vertices.map(v => ({ lat: v.lat, lon: v.lon, x: v.x, y: v.y }));
      layer.gridWidth = Math.max(20, Math.min(2000, enclosure.width));
      layer.gridHeight = Math.max(20, Math.min(2000, enclosure.height));
    }

    return {
      layer,
      centerLat: enclosure.centerLat,
      centerLon: enclosure.centerLon,
      enclosure,
      waypoints: enclosure.vertices,
      stats: {
        anchorCount: pts.length,
        finalWaypointCount: enclosure.vertices.length,
        distanceMeters: Math.round(computePolylineDistanceMeters([...enclosure.vertices, enclosure.vertices[0]])),
        widthMeters: enclosure.width,
        heightMeters: enclosure.height,
        avgAlt
      }
    };
  }

  // Mode: 'exact'
  const densified = densifyWaypoints(pts, {
    mode: cfg.densifyMode,
    maxSpacingMeters: cfg.densifySpacingMeters,
    factor: cfg.densifySubdivideFactor,
    targetCount: cfg.densifyTargetCount
  });

  // Compute centroid for layer center
  let sumLat = 0, sumLon = 0;
  densified.forEach(p => { sumLat += p.lat; sumLon += p.lon; });
  const centerLat = sumLat / densified.length;
  const centerLon = sumLon / densified.length;

  const pattern = cfg.exactPattern === 'corridor' ? 'corridor' : 'freeform';
  const layerName = (cfg.layerName && cfg.layerName.trim())
    ? cfg.layerName.trim()
    : `${flightLabel} (${pattern === 'corridor' ? 'Corridor' : 'Exact Path'})`;

  const layer = (typeof createDefaultLayer === 'function')
    ? createDefaultLayer(null, layerName, colorIdx, pattern, centerLat, centerLon)
    : {
        id: `layer-${Date.now()}`,
        name: layerName,
        enabled: true,
        pattern,
        centerLat,
        centerLon
      };

  layer.centerLat = centerLat;
  layer.centerLon = centerLon;
  layer.altitude = avgAlt;
  layer.gimbalPitch = avgPitch;
  layer.speed = avgSpeed;

  if (pattern === 'corridor') {
    layer.corridorCenterline = densified.map(p => {
      const off = _ltpGeoToLocal(p.lat, p.lon, centerLat, centerLon);
      return { lat: p.lat, lon: p.lon, x: off.x, y: off.y };
    });
  } else {
    const builtWps = densified.map((p, idx) => {
      const off = _ltpGeoToLocal(p.lat, p.lon, centerLat, centerLon);
      const wpAlt = cfg.preserveAltitude ? Math.max(5, Math.round(_ltpFiniteNum(p.alt, avgAlt) * 10) / 10) : avgAlt;
      const wpPitch = cfg.preservePitch ? Math.max(-90, Math.min(30, Math.round(_ltpFiniteNum(p.pitch, avgPitch) * 10) / 10)) : avgPitch;
      const rawYaw = p.heading !== undefined && p.heading !== null ? p.heading : p.yaw;
      const wpHeading = (cfg.preserveHeading && rawYaw !== null && rawYaw !== undefined && Number.isFinite(Number(rawYaw)))
        ? (((Math.round(Number(rawYaw) * 10) / 10) % 360) + 360) % 360
        : null;
      const wpSpeed = (cfg.preserveSpeed && Number.isFinite(Number(p.speed)) && Number(p.speed) >= 1)
        ? Math.min(15, Math.round(Number(p.speed) * 10) / 10)
        : undefined;
      const isModified = Boolean(cfg.preserveAltitude || cfg.preservePitch || cfg.preserveHeading || cfg.preserveSpeed);

      return {
        lat: p.lat,
        lon: p.lon,
        x: off.x,
        y: off.y,
        alt: wpAlt,
        pitch: wpPitch,
        gimbalPitch: wpPitch,
        heading: wpHeading,
        headingMode: wpHeading !== null ? 'custom' : 'inherit',
        speed: wpSpeed,
        isPhoto: cfg.preservePhotos ? Boolean(p.isPhoto) : false,
        isRingStart: false,
        ringIndex: null,
        isModified,
        idx,
        layerId: layer.id,
        layerName: layer.name,
        layerPattern: 'freeform',
        layerHeadingMode: layer.headingMode || 'inherit',
        origLat: p.lat,
        origLon: p.lon,
        origX: off.x,
        origY: off.y,
        origAlt: wpAlt,
        origPitch: wpPitch,
        origHeading: wpHeading,
        origIsRingStart: false,
        origIsModified: isModified
      };
    });

    layer.freeformWaypoints = builtWps;
    layer.freeformPhotos = builtWps
      .filter(w => !cfg.preservePhotos || w.isPhoto)
      .map(w => ({
        lat: w.lat,
        lon: w.lon,
        x: w.x,
        y: w.y,
        alt: w.alt,
        pitch: w.pitch,
        heading: w.heading
      }));
    layer.waypoints = builtWps;
  }

  return {
    layer,
    centerLat,
    centerLon,
    enclosure: null,
    waypoints: densified,
    stats: {
      anchorCount: pts.length,
      finalWaypointCount: densified.length,
      distanceMeters: Math.round(computePolylineDistanceMeters(densified)),
      avgAlt
    }
  };
}

/**
 * Post-conversion helper: increases waypoints along the currently active freeform layer.
 */
function densifyActiveFreeformLayer(mode = 'subdivide', value = 2) {
  const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
  if (!activeLayer || activeLayer.pattern !== 'freeform') {
    if (typeof showToast === 'function') showToast('Select a Freeform Waypoint layer to densify its path.', 'warning');
    return null;
  }
  const current = Array.isArray(activeLayer.freeformWaypoints) ? activeLayer.freeformWaypoints : [];
  if (current.length < 2) {
    if (typeof showToast === 'function') showToast('Add at least 2 waypoints before subdividing the path.', 'warning');
    return null;
  }

  if (typeof isRestoringUndoState !== 'undefined' && !isRestoringUndoState && typeof pushUndoSnapshot === 'function') {
    pushUndoSnapshot(mode === 'subdivide' ? `Subdivide Freeform Path (${value}×)` : `Densify Freeform Path (${value}m)`);
  }

  const opts = mode === 'spacing'
    ? { mode: 'spacing', maxSpacingMeters: value }
    : (mode === 'count' ? { mode: 'count', targetCount: value } : { mode: 'subdivide', factor: value });

  const densified = densifyWaypoints(current, opts);
  const cLat = activeLayer.centerLat !== undefined ? activeLayer.centerLat : densified[0].lat;
  const cLon = activeLayer.centerLon !== undefined ? activeLayer.centerLon : densified[0].lon;

  const rebuilt = densified.map((p, idx) => {
    const off = _ltpGeoToLocal(p.lat, p.lon, cLat, cLon);
    const wpAlt = _ltpFiniteNum(p.alt, activeLayer.altitude || 50);
    const wpPitch = _ltpFiniteNum(p.pitch, activeLayer.gimbalPitch !== undefined ? activeLayer.gimbalPitch : -60);
    const wpHeading = (p.heading !== null && p.heading !== undefined && Number.isFinite(Number(p.heading))) ? Number(p.heading) : null;
    return {
      ...p,
      lat: p.lat,
      lon: p.lon,
      x: off.x,
      y: off.y,
      alt: wpAlt,
      pitch: wpPitch,
      gimbalPitch: wpPitch,
      heading: wpHeading,
      headingMode: wpHeading !== null ? 'custom' : 'inherit',
      idx,
      layerId: activeLayer.id,
      layerName: activeLayer.name,
      layerPattern: 'freeform',
      layerHeadingMode: activeLayer.headingMode || 'inherit',
      origLat: p.lat,
      origLon: p.lon,
      origX: off.x,
      origY: off.y,
      origAlt: wpAlt,
      origPitch: wpPitch,
      origHeading: wpHeading
    };
  });

  activeLayer.freeformWaypoints = rebuilt;
  activeLayer.waypoints = rebuilt;
  activeLayer.freeformPhotos = rebuilt.map(w => ({
    lat: w.lat, lon: w.lon, x: w.x, y: w.y, alt: w.alt, pitch: w.pitch, heading: w.heading
  }));

  if (typeof updateGrid === 'function') updateGrid();
  if (typeof renderLayersList === 'function') renderLayersList();
  if (typeof showToast === 'function') {
    showToast(`✨ Path densified: ${current.length} → ${rebuilt.length} waypoints (Ctrl+Z to undo)`, 'success');
  }
  return rebuilt;
}

/**
 * Parses an uploaded flight log File (.csv, .gpx, .kml, .wpml, .geojson, .json, .kmz, .txt)
 * into the standard telemetryData object expected by FlightLogConverter.
 */
async function parseFlightLogFileForConverter(file) {
  if (!file) return null;
  const name = file.name || 'Imported_Flight.csv';
  const ext = name.split('.').pop().toLowerCase();

  if (ext === 'kmz' && typeof JSZip !== 'undefined') {
    const buf = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    let wpmlText = null;
    const entries = Object.values(zip.files);
    for (const entry of entries) {
      if (!entry.dir && (entry.name.endsWith('.wpml') || entry.name.endsWith('.kml'))) {
        wpmlText = await entry.async('text');
        break;
      }
    }
    if (wpmlText && typeof parseKmlOrWpmlTelemetry === 'function') {
      return parseKmlOrWpmlTelemetry(wpmlText, name);
    }
    return null;
  }

  if (ext === 'txt') {
    const text = await file.text();
    // Try CSV parser first (handles Airdata/FlightReader CSV-in-TXT)
    if (typeof parseCsvTelemetry === 'function') {
      const csvParsed = parseCsvTelemetry(text, name);
      if (csvParsed && csvParsed.points && csvParsed.points.length >= 2) {
        return csvParsed;
      }
    }
    // Try encrypted DJI Fly log decryption via Companion Bridge / DjiLogDecryptor if available
    if (typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.decryptLogFile === 'function') {
      const dec = await DjiLogDecryptor.decryptLogFile(file);
      if (dec && dec.points && dec.points.length >= 2) return dec;
    }
    return null;
  }

  const text = await file.text();
  if (ext === 'csv') {
    return (typeof parseCsvTelemetry === 'function') ? parseCsvTelemetry(text, name) : null;
  }
  if (ext === 'gpx') {
    return (typeof parseGpxTelemetry === 'function') ? parseGpxTelemetry(text, name) : null;
  }
  if (ext === 'kml' || ext === 'wpml') {
    return (typeof parseKmlOrWpmlTelemetry === 'function') ? parseKmlOrWpmlTelemetry(text, name) : null;
  }
  if (ext === 'geojson' || ext === 'json') {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed.points) && parsed.points.length >= 2) {
        return parsed;
      }
      return (typeof parseGeoJsonTelemetry === 'function') ? parseGeoJsonTelemetry(parsed, name) : null;
    } catch (_) {
      return null;
    }
  }
  return null;
}

/**
 * Interactive Modal Controller for #log-to-plan-modal
 */
const FlightLogConverter = {
  telemetryData: null,
  config: { ...FLIGHT_LOG_CONVERTER_DEFAULT_CONFIG },
  trimmedPoints: [],
  anchorPoints: [],
  excludedOrigIndices: new Set(),
  customAddedOrigIndices: new Set(),
  viewMode: 'top',       // 'top' | '3d' | 'elevation'
  orbitYawDeg: -35,
  orbitPitchDeg: 26,
  orbitZoom: 1.0,
  _dragState: null,
  _suppressNextClick: false,
  _canvasState: null,
  _initialized: false,

  init() {
    if (this._initialized || typeof document === 'undefined') return;
    this._initialized = true;

    const modal = document.getElementById('log-to-plan-modal');
    if (!modal) return;

    const closeBtn = document.getElementById('ltp-close-btn');
    const cancelBtn = document.getElementById('ltp-cancel-btn');
    const applyBtn = document.getElementById('ltp-apply-btn');
    const loadDiffBtn = document.getElementById('ltp-load-file-btn');
    const loadDiffInput = document.getElementById('ltp-file-input');
    const resetManualBtn = document.getElementById('ltp-reset-manual-btn');

    if (closeBtn) closeBtn.addEventListener('click', () => this.closeModal());
    if (cancelBtn) cancelBtn.addEventListener('click', () => this.closeModal());
    if (applyBtn) applyBtn.addEventListener('click', () => this.applyConversion());

    if (loadDiffBtn && loadDiffInput) {
      loadDiffBtn.addEventListener('click', () => loadDiffInput.click());
      loadDiffInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const parsed = await parseFlightLogFileForConverter(file);
        e.target.value = '';
        if (parsed && Array.isArray(parsed.points) && parsed.points.length >= 2) {
          this.openModal(parsed);
        } else if (typeof showToast === 'function') {
          showToast('Could not parse flight log coordinates from that file.', 'error');
        }
      });
    }

    if (resetManualBtn) {
      resetManualBtn.addEventListener('click', () => {
        this.excludedOrigIndices.clear();
        this.customAddedOrigIndices.clear();
        this.recomputeAndRender();
      });
    }

    // Mode tabs
    const tabExact = document.getElementById('ltp-mode-exact-btn');
    const tabBox = document.getElementById('ltp-mode-box-btn');
    const tabFacade = document.getElementById('ltp-mode-facade-btn');
    if (tabExact) tabExact.addEventListener('click', () => this.setMode('exact'));
    if (tabBox) tabBox.addEventListener('click', () => this.setMode('box'));
    if (tabFacade) tabFacade.addEventListener('click', () => this.setMode('facade'));

    // Preview View Mode switcher (Top-Down / 3D Orbit / Front Elevation)
    const viewTopBtn = document.getElementById('ltp-view-top-btn');
    const view3dBtn = document.getElementById('ltp-view-3d-btn');
    const viewElevBtn = document.getElementById('ltp-view-elev-btn');
    const viewResetBtn = document.getElementById('ltp-view-reset-btn');
    if (viewTopBtn) viewTopBtn.addEventListener('click', () => this.setViewMode('top'));
    if (view3dBtn) view3dBtn.addEventListener('click', () => this.setViewMode('3d'));
    if (viewElevBtn) viewElevBtn.addEventListener('click', () => this.setViewMode('elevation'));
    if (viewResetBtn) {
      viewResetBtn.addEventListener('click', () => {
        this.orbitYawDeg = -35;
        this.orbitPitchDeg = 26;
        this.orbitZoom = 1.0;
        this.recomputeAndRender();
      });
    }

    const flipBtn = document.getElementById('ltp-facade-flip-btn');
    if (flipBtn) {
      flipBtn.addEventListener('click', () => {
        this.config.facadeFlipCameraSide = !this.config.facadeFlipCameraSide;
        this.recomputeAndRender();
      });
    }

    // Bind reactive inputs
    const bindInput = (id, key, parser = (v) => v, onAfter = null) => {
      const el = document.getElementById(id);
      if (!el) return;
      const evt = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
      el.addEventListener(evt, () => {
        this.config[key] = el.type === 'checkbox' ? el.checked : parser(el.value);
        if (onAfter) onAfter();
        this.recomputeAndRender();
      });
    };

    bindInput('ltp-trim-start', 'trimStartPct', Number, () => {
      if (this.config.trimStartPct > this.config.trimEndPct - 2) {
        this.config.trimStartPct = Math.max(0, this.config.trimEndPct - 2);
        const sEl = document.getElementById('ltp-trim-start');
        if (sEl) sEl.value = String(this.config.trimStartPct);
      }
    });
    bindInput('ltp-trim-end', 'trimEndPct', Number, () => {
      if (this.config.trimEndPct < this.config.trimStartPct + 2) {
        this.config.trimEndPct = Math.min(100, this.config.trimStartPct + 2);
        const eEl = document.getElementById('ltp-trim-end');
        if (eEl) eEl.value = String(this.config.trimEndPct);
      }
    });
    bindInput('ltp-extraction-strategy', 'extractionStrategy', String, () => this._syncConditionalControls());
    bindInput('ltp-rdp-tolerance', 'rdpToleranceMeters', Number);
    bindInput('ltp-dist-interval', 'distanceIntervalMeters', Number);
    bindInput('ltp-time-interval', 'timeIntervalSeconds', Number);
    bindInput('ltp-exact-pattern', 'exactPattern', String);
    bindInput('ltp-densify-mode', 'densifyMode', String, () => this._syncConditionalControls());
    bindInput('ltp-densify-spacing', 'densifySpacingMeters', Number);
    bindInput('ltp-densify-factor', 'densifySubdivideFactor', Number);
    bindInput('ltp-densify-count', 'densifyTargetCount', Number);
    bindInput('ltp-preserve-alt', 'preserveAltitude');
    bindInput('ltp-preserve-pitch', 'preservePitch');
    bindInput('ltp-preserve-heading', 'preserveHeading');
    bindInput('ltp-preserve-speed', 'preserveSpeed');
    bindInput('ltp-preserve-photos', 'preservePhotos');
    bindInput('ltp-enclosure-shape', 'enclosureShape', String);
    bindInput('ltp-enclosure-buffer', 'enclosureBufferMeters', Number);
    bindInput('ltp-box-pattern', 'boxPattern', String);
    bindInput('ltp-facade-envelope', 'facadeEnvelopeShape', String);
    bindInput('ltp-facade-inset', 'facadeInsetMeters', Number);
    bindInput('ltp-facade-pullback', 'facadePullBackMeters', Number);
    bindInput('ltp-facade-scan-mode', 'facadeScanMode', String);
    bindInput('ltp-facade-tier-spacing', 'facadeTierSpacingMeters', Number);
    bindInput('ltp-facade-photo-spacing', 'facadePhotoSpacingMeters', Number);
    bindInput('ltp-facade-pitch-mode', 'facadePitchMode', String, () => this._syncConditionalControls());
    bindInput('ltp-facade-custom-pitch', 'facadeCustomPitch', Number);
    bindInput('ltp-facade-output-pattern', 'facadeOutputPattern', String);
    bindInput('ltp-open-3d-after', 'open3dAfterCreate');
    bindInput('ltp-destination', 'destination', String);
    bindInput('ltp-layer-name', 'layerName', String);

    // Interactive preview canvas click + 3D orbit drag & zoom handling
    const canvas = document.getElementById('ltp-preview-canvas');
    if (canvas) {
      canvas.addEventListener('mousedown', (e) => {
        if (this.viewMode !== '3d') return;
        this._dragState = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
      });
      window.addEventListener('mousemove', (e) => {
        if (!this._dragState || this.viewMode !== '3d') return;
        const dx = e.clientX - this._dragState.x;
        const dy = e.clientY - this._dragState.y;
        if (Math.hypot(e.clientX - this._dragState.startX, e.clientY - this._dragState.startY) > 4) {
          this._dragState.moved = true;
        }
        this._dragState.x = e.clientX;
        this._dragState.y = e.clientY;
        this.orbitYawDeg = (this.orbitYawDeg + dx * 0.65) % 360;
        this.orbitPitchDeg = Math.max(-5, Math.min(85, this.orbitPitchDeg + dy * 0.55));
        this.recomputeAndRender();
      });
      window.addEventListener('mouseup', () => {
        if (this._dragState) {
          if (this._dragState.moved) this._suppressNextClick = true;
          this._dragState = null;
        }
      });
      canvas.addEventListener('wheel', (e) => {
        if (this.viewMode !== '3d') return;
        e.preventDefault();
        const factor = e.deltaY > 0 ? 0.9 : 1.11;
        this.orbitZoom = Math.max(0.45, Math.min(3.0, this.orbitZoom * factor));
        this.recomputeAndRender();
      }, { passive: false });
      canvas.addEventListener('click', (e) => {
        if (this._suppressNextClick) {
          this._suppressNextClick = false;
          return;
        }
        this._handleCanvasClick(e);
      });
    }

    // Close on Escape
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        this.closeModal();
      }
    });
  },

  openModal(telemetryData) {
    this.init();
    if (!telemetryData || !Array.isArray(telemetryData.points) || telemetryData.points.length < 2) {
      if (typeof showToast === 'function') {
        showToast('Load a flight log with at least 2 GPS points first.', 'warning');
      }
      return;
    }

    this.telemetryData = telemetryData;
    this.excludedOrigIndices.clear();
    this.customAddedOrigIndices.clear();
    this.config = { ...FLIGHT_LOG_CONVERTER_DEFAULT_CONFIG };
    this._syncControlsFromConfig();
    this._syncConditionalControls();

    const modal = document.getElementById('log-to-plan-modal');
    if (modal) modal.classList.remove('hidden');

    const titleMeta = document.getElementById('ltp-source-meta');
    if (titleMeta) {
      const fId = telemetryData.flightId || 'Imported Flight Log';
      const dur = telemetryData.durationFormatted || `${telemetryData.points.length} pts`;
      titleMeta.textContent = `${fId} • ${telemetryData.points.length} raw pts • ${dur}`;
    }

    this.recomputeAndRender();
  },

  closeModal() {
    const modal = document.getElementById('log-to-plan-modal');
    if (modal) modal.classList.add('hidden');
  },

  setMode(mode) {
    this.config.mode = (mode === 'box' || mode === 'facade') ? mode : 'exact';
    if (this.config.mode === 'facade' && this.viewMode === 'top') {
      this.viewMode = '3d';
    }
    this._syncConditionalControls();
    this.recomputeAndRender();
  },

  setViewMode(vm) {
    this.viewMode = (vm === '3d' || vm === 'elevation') ? vm : 'top';
    this._syncConditionalControls();
    this.recomputeAndRender();
  },

  _syncControlsFromConfig() {
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (el.type === 'checkbox') el.checked = Boolean(val);
      else el.value = String(val);
    };
    setVal('ltp-trim-start', this.config.trimStartPct);
    setVal('ltp-trim-end', this.config.trimEndPct);
    setVal('ltp-extraction-strategy', this.config.extractionStrategy);
    setVal('ltp-rdp-tolerance', this.config.rdpToleranceMeters);
    setVal('ltp-dist-interval', this.config.distanceIntervalMeters);
    setVal('ltp-time-interval', this.config.timeIntervalSeconds);
    setVal('ltp-exact-pattern', this.config.exactPattern);
    setVal('ltp-densify-mode', this.config.densifyMode);
    setVal('ltp-densify-spacing', this.config.densifySpacingMeters);
    setVal('ltp-densify-factor', this.config.densifySubdivideFactor);
    setVal('ltp-densify-count', this.config.densifyTargetCount);
    setVal('ltp-preserve-alt', this.config.preserveAltitude);
    setVal('ltp-preserve-pitch', this.config.preservePitch);
    setVal('ltp-preserve-heading', this.config.preserveHeading);
    setVal('ltp-preserve-speed', this.config.preserveSpeed);
    setVal('ltp-preserve-photos', this.config.preservePhotos);
    setVal('ltp-enclosure-shape', this.config.enclosureShape);
    setVal('ltp-enclosure-buffer', this.config.enclosureBufferMeters);
    setVal('ltp-box-pattern', this.config.boxPattern);
    setVal('ltp-facade-envelope', this.config.facadeEnvelopeShape);
    setVal('ltp-facade-inset', this.config.facadeInsetMeters);
    setVal('ltp-facade-pullback', this.config.facadePullBackMeters);
    setVal('ltp-facade-scan-mode', this.config.facadeScanMode);
    setVal('ltp-facade-tier-spacing', this.config.facadeTierSpacingMeters);
    setVal('ltp-facade-photo-spacing', this.config.facadePhotoSpacingMeters);
    setVal('ltp-facade-pitch-mode', this.config.facadePitchMode);
    setVal('ltp-facade-custom-pitch', this.config.facadeCustomPitch);
    setVal('ltp-facade-output-pattern', this.config.facadeOutputPattern);
    setVal('ltp-open-3d-after', this.config.open3dAfterCreate);
    setVal('ltp-destination', this.config.destination);
    setVal('ltp-layer-name', this.config.layerName);
  },

  _syncConditionalControls() {
    const mode = this.config.mode;
    const isExact = mode === 'exact';
    const isBox = mode === 'box';
    const isFacade = mode === 'facade';

    const tabExact = document.getElementById('ltp-mode-exact-btn');
    const tabBox = document.getElementById('ltp-mode-box-btn');
    const tabFacade = document.getElementById('ltp-mode-facade-btn');
    const exactSec = document.getElementById('ltp-exact-options');
    const boxSec = document.getElementById('ltp-box-options');
    const facadeSec = document.getElementById('ltp-facade-options');

    if (tabExact) tabExact.classList.toggle('active', isExact);
    if (tabBox) tabBox.classList.toggle('active', isBox);
    if (tabFacade) tabFacade.classList.toggle('active', isFacade);
    if (exactSec) exactSec.classList.toggle('hidden', !isExact);
    if (boxSec) boxSec.classList.toggle('hidden', !isBox);
    if (facadeSec) facadeSec.classList.toggle('hidden', !isFacade);

    const vTop = document.getElementById('ltp-view-top-btn');
    const v3d = document.getElementById('ltp-view-3d-btn');
    const vElev = document.getElementById('ltp-view-elev-btn');
    if (vTop) vTop.classList.toggle('active', this.viewMode === 'top');
    if (v3d) v3d.classList.toggle('active', this.viewMode === '3d');
    if (vElev) vElev.classList.toggle('active', this.viewMode === 'elevation');

    const hintEl = document.getElementById('ltp-canvas-hint');
    if (hintEl) {
      if (this.viewMode === '3d') {
        hintEl.textContent = 'Drag to orbit 3D view • Scroll to zoom • Click anchor dots to toggle points';
      } else if (this.viewMode === 'elevation') {
        hintEl.textContent = 'Front Facade Elevation (Width × Altitude AGL) • Click dots to toggle safe boundary';
      } else {
        hintEl.textContent = 'Click anchor dots to toggle included/excluded • Click track to pin extra points';
      }
    }

    const strat = this.config.extractionStrategy;
    const show = (id, cond) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', !cond);
    };
    show('ltp-rdp-row', strat === 'rdp');
    show('ltp-dist-row', strat === 'distance');
    show('ltp-time-row', strat === 'time');

    const dMode = this.config.densifyMode;
    show('ltp-densify-spacing-row', dMode === 'spacing');
    show('ltp-densify-factor-row', dMode === 'subdivide');
    show('ltp-densify-count-row', dMode === 'count');

    show('ltp-facade-custom-pitch-row', this.config.facadePitchMode === 'custom');
  },

  getActiveSelectedPoints() {
    const byOrig = new Map();
    this.anchorPoints.forEach(p => byOrig.set(p._origIdx, p));

    // Add manually pinned points from trimmedPoints
    if (this.customAddedOrigIndices.size > 0) {
      this.trimmedPoints.forEach(p => {
        if (this.customAddedOrigIndices.has(p._origIdx) && !byOrig.has(p._origIdx)) {
          byOrig.set(p._origIdx, p);
        }
      });
    }

    const combined = Array.from(byOrig.values()).sort((a, b) => a._origIdx - b._origIdx);
    return combined.filter(p => !this.excludedOrigIndices.has(p._origIdx));
  },

  recomputeAndRender() {
    if (!this.telemetryData || !Array.isArray(this.telemetryData.points)) return;

    this.trimmedPoints = trimTelemetryPoints(
      this.telemetryData.points,
      this.config.trimStartPct,
      this.config.trimEndPct
    );

    this.anchorPoints = extractLogKeyPoints(this.trimmedPoints, {
      strategy: this.config.extractionStrategy,
      rdpToleranceMeters: this.config.rdpToleranceMeters,
      distanceIntervalMeters: this.config.distanceIntervalMeters,
      timeIntervalSeconds: this.config.timeIntervalSeconds
    });

    const activePts = this.getActiveSelectedPoints();
    const previewBuild = activePts.length >= 2
      ? buildLayerFromFlightLog(this.telemetryData, activePts, this.config)
      : null;

    // Update numeric readouts
    const setTxt = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    setTxt('ltp-rdp-val', `${this.config.rdpToleranceMeters} m`);
    setTxt('ltp-dist-val', `${this.config.distanceIntervalMeters} m`);
    setTxt('ltp-time-val', `${this.config.timeIntervalSeconds} s`);
    setTxt('ltp-buffer-val', `${this.config.enclosureBufferMeters >= 0 ? '+' : ''}${this.config.enclosureBufferMeters} m`);
    setTxt('ltp-densify-spacing-val', `${this.config.densifySpacingMeters} m`);
    setTxt('ltp-densify-factor-val', `${this.config.densifySubdivideFactor}×`);
    setTxt('ltp-densify-count-val', `${this.config.densifyTargetCount} wps`);
    setTxt('ltp-facade-inset-val', `${this.config.facadeInsetMeters} m`);
    setTxt('ltp-facade-pullback-val', `${this.config.facadePullBackMeters >= 0 ? '+' : ''}${this.config.facadePullBackMeters} m`);
    setTxt('ltp-facade-tier-val', `${this.config.facadeTierSpacingMeters} m`);
    setTxt('ltp-facade-photo-val', `${this.config.facadePhotoSpacingMeters} m`);
    setTxt('ltp-facade-pitch-val', `${this.config.facadeCustomPitch >= 0 ? '+' : ''}${this.config.facadeCustomPitch}°`);
    if (previewBuild && previewBuild.facadePlane) {
      setTxt('ltp-facade-heading-badge', `Cam ${previewBuild.facadePlane.cameraHeadingDeg}°`);
      setTxt('ltp-facade-rms-badge', `Flatness ±${previewBuild.facadePlane.rmsDepthMeters}m`);
    } else {
      setTxt('ltp-facade-heading-badge', 'Cam --°');
      setTxt('ltp-facade-rms-badge', 'Flatness --');
    }

    if (this.trimmedPoints.length > 0) {
      const t0 = this.trimmedPoints[0].timeStr || `${this.config.trimStartPct}%`;
      const t1 = this.trimmedPoints[this.trimmedPoints.length - 1].timeStr || `${this.config.trimEndPct}%`;
      setTxt('ltp-trim-readout', `${t0} → ${t1} (${this.trimmedPoints.length} pts)`);
    }

    // Update summary stats & drone waypoint warning
    const applyBtn = document.getElementById('ltp-apply-btn');
    const warnEl = document.getElementById('ltp-limit-warning');

    if (previewBuild) {
      setTxt('ltp-stat-anchors', String(activePts.length));
      setTxt('ltp-stat-final-wps', String(previewBuild.stats.finalWaypointCount));
      setTxt('ltp-stat-distance', `${previewBuild.stats.distanceMeters} m`);
      setTxt('ltp-stat-alt', `${previewBuild.stats.avgAlt} m`);
      if (applyBtn) applyBtn.disabled = false;

      if (warnEl) {
        if ((this.config.mode === 'exact' || this.config.mode === 'facade') && previewBuild.stats.finalWaypointCount > 99) {
          warnEl.textContent = `⚠️ ${previewBuild.stats.finalWaypointCount} waypoints exceeds DJI Mini 4 Pro's 99-waypoint recommendation (still allowed for Matrice / M3E).`;
          warnEl.classList.remove('hidden');
        } else {
          warnEl.classList.add('hidden');
        }
      }
    } else {
      setTxt('ltp-stat-anchors', String(activePts.length));
      setTxt('ltp-stat-final-wps', '0');
      setTxt('ltp-stat-distance', '0 m');
      setTxt('ltp-stat-alt', '--');
      if (applyBtn) applyBtn.disabled = true;
      if (warnEl) {
        warnEl.textContent = 'Select at least 2 points along the flight log to generate a flight plan.';
        warnEl.classList.remove('hidden');
      }
    }

    this._renderPreviewCanvas(activePts, previewBuild);
  },

  _renderPreviewCanvas(activePts, previewBuild) {
    const canvas = document.getElementById('ltp-preview-canvas');
    if (!canvas || typeof canvas.getContext !== 'function') return;

    const allPts = (this.telemetryData && Array.isArray(this.telemetryData.points))
      ? this.telemetryData.points.filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)))
      : [];
    if (allPts.length === 0) return;

    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(280, Math.round(rect.width || canvas.width || 420));
    const cssH = Math.max(220, Math.round(rect.height || canvas.height || 300));
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? Math.min(2, window.devicePixelRatio) : 1;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);

    // Delegate to 3D Orbit or Front Elevation (U-Z) renderer when selected
    if (this.viewMode === '3d') {
      this._renderPreview3D(ctx, cssW, cssH, allPts, activePts, previewBuild);
      ctx.restore();
      return;
    }
    if (this.viewMode === 'elevation') {
      this._renderPreviewElevation(ctx, cssW, cssH, allPts, activePts, previewBuild);
      ctx.restore();
      return;
    }

    // Background grid (Top-Down 2D)
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let x = 32; x < cssW; x += 32) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cssH); ctx.stroke();
    }
    for (let y = 32; y < cssH; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cssW, y); ctx.stroke();
    }

    // Project all points + enclosure into local meters for uniform aspect ratio
    const refLat = allPts[0].lat;
    const refLon = allPts[0].lon;
    const toLocal = (p) => _ltpGeoToLocal(p.lat, p.lon, refLat, refLon);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const expandBounds = (p) => {
      const l = toLocal(p);
      if (l.x < minX) minX = l.x;
      if (l.x > maxX) maxX = l.x;
      if (l.y < minY) minY = l.y;
      if (l.y > maxY) maxY = l.y;
    };
    allPts.forEach(expandBounds);
    if (previewBuild && previewBuild.enclosure && Array.isArray(previewBuild.enclosure.vertices)) {
      previewBuild.enclosure.vertices.forEach(expandBounds);
    }

    const pad = 28;
    const spanX = Math.max(5, maxX - minX);
    const spanY = Math.max(5, maxY - minY);
    const scale = Math.min((cssW - pad * 2) / spanX, (cssH - pad * 2) / spanY);
    const offsetX = (cssW - spanX * scale) / 2;
    const offsetY = (cssH - spanY * scale) / 2;

    const toScreen = (p) => {
      const l = toLocal(p);
      return {
        sx: offsetX + (l.x - minX) * scale,
        sy: cssH - (offsetY + (l.y - minY) * scale)
      };
    };

    // 1. Full raw log track (muted)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.30)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    allPts.forEach((p, i) => {
      const { sx, sy } = toScreen(p);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.stroke();

    // 2. Trimmed track (cyan)
    if (this.trimmedPoints.length >= 2) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      this.trimmedPoints.forEach((p, i) => {
        const { sx, sy } = toScreen(p);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
    }

    // 3. Converted preview overlay
    if (previewBuild) {
      if (this.config.mode === 'box' && previewBuild.enclosure && previewBuild.enclosure.vertices.length >= 3) {
        const verts = previewBuild.enclosure.vertices;
        ctx.fillStyle = 'rgba(168, 85, 247, 0.18)';
        ctx.strokeStyle = '#c084fc';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        verts.forEach((v, i) => {
          const { sx, sy } = toScreen(v);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (this.config.mode === 'exact' && Array.isArray(previewBuild.waypoints) && previewBuild.waypoints.length >= 2) {
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        previewBuild.waypoints.forEach((w, i) => {
          const { sx, sy } = toScreen(w);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.stroke();

        // Draw newly densified intermediate points as small emerald dots
        ctx.fillStyle = '#6ee7b7';
        previewBuild.waypoints.forEach(w => {
          if (w.isDensified) {
            const { sx, sy } = toScreen(w);
            ctx.beginPath();
            ctx.arc(sx, sy, 2.8, 0, Math.PI * 2);
            ctx.fill();
          }
        });
      }
    }

    // 4. Selectable anchor points (included = bright amber/green, excluded = hollow gray)
    const allAnchorsMap = new Map();
    this.anchorPoints.forEach(p => allAnchorsMap.set(p._origIdx, p));
    this.trimmedPoints.forEach(p => {
      if (this.customAddedOrigIndices.has(p._origIdx)) allAnchorsMap.set(p._origIdx, p);
    });
    const drawnAnchors = Array.from(allAnchorsMap.values()).sort((a, b) => a._origIdx - b._origIdx);

    const screenAnchors = [];
    let activeNum = 0;
    drawnAnchors.forEach(p => {
      const { sx, sy } = toScreen(p);
      const isExcluded = this.excludedOrigIndices.has(p._origIdx);
      screenAnchors.push({ sx, sy, origIdx: p._origIdx, isExcluded });

      ctx.beginPath();
      ctx.arc(sx, sy, isExcluded ? 4.5 : 5.5, 0, Math.PI * 2);
      if (isExcluded) {
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
      } else {
        activeNum++;
        ctx.fillStyle = activeNum === 1 ? '#22c55e' : '#f59e0b';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
      }
    });

    // Save projection state for interactive click hit-testing
    this._canvasState = {
      screenAnchors,
      trimmedScreen: this.trimmedPoints.map(p => ({ ...toScreen(p), origIdx: p._origIdx }))
    };

    ctx.restore();
  },

  /**
   * Interactive 3D Orbit Perspective Preview (Zero-WebGL Canvas 3D engine).
   * Renders ground grid, altitude drop-lines, 3D track, translucent facade plane,
   * camera sightline arrows, active 3D Exclusion Zones, and loaded 3D Object silhouettes.
   */
  _renderPreview3D(ctx, cssW, cssH, allPts, activePts, previewBuild) {
    ctx.fillStyle = '#070d19';
    ctx.fillRect(0, 0, cssW, cssH);

    // Reference center = mean of all log points
    let sumLat = 0, sumLon = 0;
    allPts.forEach(p => { sumLat += p.lat; sumLon += p.lon; });
    const refLat = sumLat / allPts.length;
    const refLon = sumLon / allPts.length;

    const toLocal3 = (p) => {
      const l = _ltpGeoToLocal(p.lat, p.lon, refLat, refLon);
      return { x: l.x, y: l.y, z: Math.max(0, _ltpFiniteNum(p.alt, 15)) };
    };

    const allL = allPts.map(toLocal3);
    let maxR = 10, maxZ = 10;
    allL.forEach(p => {
      maxR = Math.max(maxR, Math.hypot(p.x, p.y));
      maxZ = Math.max(maxZ, p.z);
    });
    const sceneRadius = Math.max(12, maxR, maxZ * 0.8);
    const midZ = maxZ * 0.45;

    const yaw = (this.orbitYawDeg * Math.PI) / 180;
    const pitch = (this.orbitPitchDeg * Math.PI) / 180;
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
    const camDist = sceneRadius * 2.8 / Math.max(0.4, this.orbitZoom);
    const fovScale = Math.min(cssW, cssH) * 0.92;

    const project3D = (lx, ly, lz) => {
      // Shift Z around midZ so the flight sits centered vertically
      const cz = lz - midZ;
      // Rotate around vertical Z axis by yaw
      const rx = lx * cosY - ly * sinY;
      const ry = lx * sinY + ly * cosY;
      // Pitch camera down toward origin
      const py = cz * cosP - ry * sinP;
      const depth = camDist + (cz * sinP + ry * cosP);
      const safeDepth = Math.max(2, depth);
      return {
        sx: cssW / 2 + (rx / safeDepth) * fovScale,
        sy: cssH / 2 - (py / safeDepth) * fovScale,
        depth: safeDepth
      };
    };

    // 1. Ground plane grid (z = 0)
    const gridHalf = Math.ceil(sceneRadius / 10) * 10;
    const gridStep = Math.max(5, Math.round(gridHalf / 4));
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (let g = -gridHalf; g <= gridHalf; g += gridStep) {
      const a = project3D(g, -gridHalf, 0);
      const b = project3D(g, gridHalf, 0);
      ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
      const c = project3D(-gridHalf, g, 0);
      const d = project3D(gridHalf, g, 0);
      ctx.beginPath(); ctx.moveTo(c.sx, c.sy); ctx.lineTo(d.sx, d.sy); ctx.stroke();
    }

    // 2. Loaded 3D Object Silhouette (from SceneManager / Flight Diagnostics)
    const silPts = (typeof getPlanner3dObjectSilhouettePoints === 'function') ? getPlanner3dObjectSilhouettePoints() : [];
    if (silPts.length > 0) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.42)';
      for (let i = 0; i < silPts.length; i++) {
        const sp = project3D(silPts[i].x, silPts[i].y, silPts[i].z);
        ctx.fillRect(sp.sx - 1.2, sp.sy - 1.2, 2.4, 2.4);
      }
    }

    // 3. Active 3D Exclusion Zones as translucent crimson prisms
    const layers = (typeof MissionStore !== 'undefined' && Array.isArray(MissionStore.state.flightLayers))
      ? MissionStore.state.flightLayers
      : [];
    layers.forEach(zLayer => {
      if (!zLayer || !zLayer.enabled || !(zLayer.isExclusionZone || zLayer.pattern === 'exclusion-box' || zLayer.pattern === 'exclusion-freeform')) return;
      const verts = (Array.isArray(zLayer.polygonVertices) && zLayer.polygonVertices.length >= 3)
        ? zLayer.polygonVertices
        : null;
      if (!verts) return;
      const zMin = zLayer.allAltitudes ? 0 : Math.max(0, _ltpFiniteNum(zLayer.minAltitude, 0));
      const zMax = zLayer.allAltitudes ? Math.max(20, maxZ) : Math.max(zMin + 2, _ltpFiniteNum(zLayer.maxAltitude, 30));
      const basePts = verts.map(v => _ltpGeoToLocal(v.lat, v.lon, refLat, refLon));
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.65)';
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
      ctx.lineWidth = 1.2;
      // Top & bottom rings + vertical pillars
      [zMin, zMax].forEach(zv => {
        ctx.beginPath();
        basePts.forEach((bp, i) => {
          const sp = project3D(bp.x, bp.y, zv);
          if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      });
      basePts.forEach(bp => {
        const p0 = project3D(bp.x, bp.y, zMin);
        const p1 = project3D(bp.x, bp.y, zMax);
        ctx.beginPath(); ctx.moveTo(p0.sx, p0.sy); ctx.lineTo(p1.sx, p1.sy); ctx.stroke();
      });
    });

    // 4. Fitted Vertical Facade Plane & Camera Sightline Arrows (when in facade mode)
    const plane = (previewBuild && previewBuild.facadePlane)
      ? previewBuild.facadePlane
      : (activePts.length >= 2 ? fitVerticalFacadePlane(activePts, Boolean(this.config.facadeFlipCameraSide)) : null);
    if (plane && (this.config.mode === 'facade' || previewBuild?.facadeEnvelopeUZ)) {
      const env = previewBuild?.facadeEnvelopeUZ || computeElevationEnvelopeUZ(plane.projected, this.config.facadeEnvelopeShape, this.config.facadeInsetMeters);
      const planeOff = _ltpGeoToLocal(plane.centerLat, plane.centerLon, refLat, refLon);
      const pull = _ltpFiniteNum(this.config.facadePullBackMeters, 0);
      if (env && Array.isArray(env.safePoly) && env.safePoly.length >= 3) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        env.safePoly.forEach((v, i) => {
          const lx = planeOff.x + v.u * plane.ux - pull * plane.nx;
          const ly = planeOff.y + v.u * plane.uy - pull * plane.ny;
          const sp = project3D(lx, ly, v.z);
          if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        // Camera sightline arrow from facade center pointing toward building (+nHat)
        const midAlt = (env.minZ + env.maxZ) / 2;
        const cStart = project3D(planeOff.x - pull * plane.nx, planeOff.y - pull * plane.ny, midAlt);
        const arrowLen = Math.max(4, plane.widthMeters * 0.25);
        const cEnd = project3D(planeOff.x + (arrowLen - pull) * plane.nx, planeOff.y + (arrowLen - pull) * plane.ny, midAlt);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(cStart.sx, cStart.sy); ctx.lineTo(cEnd.sx, cEnd.sy); ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath(); ctx.arc(cEnd.sx, cEnd.sy, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.font = '10px sans-serif';
        ctx.fillText('CAM →', cEnd.sx + 5, cEnd.sy + 3);
      }
    }

    // 5. Raw flown 3D track + trimmed track
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    allL.forEach((p, i) => {
      const sp = project3D(p.x, p.y, p.z);
      if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
    });
    ctx.stroke();

    if (this.trimmedPoints.length >= 2) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      this.trimmedPoints.forEach((p, i) => {
        const l = toLocal3(p);
        const sp = project3D(l.x, l.y, l.z);
        if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
      });
      ctx.stroke();
    }

    // 6. Generated 3D Waypoint Path (Exact Path or Facade Fill-In) or Box Enclosure
    if (previewBuild && Array.isArray(previewBuild.waypoints) && previewBuild.waypoints.length >= 2) {
      if (this.config.mode === 'box' && previewBuild.enclosure) {
        const boxAlt = previewBuild.stats.avgAlt || 30;
        ctx.strokeStyle = '#c084fc';
        ctx.fillStyle = 'rgba(168, 85, 247, 0.16)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        previewBuild.enclosure.vertices.forEach((v, i) => {
          const l = _ltpGeoToLocal(v.lat, v.lon, refLat, refLon);
          const sp = project3D(l.x, l.y, boxAlt);
          if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        previewBuild.waypoints.forEach((w, i) => {
          const l = toLocal3(w);
          const sp = project3D(l.x, l.y, l.z);
          if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
        });
        ctx.stroke();

        ctx.fillStyle = '#6ee7b7';
        previewBuild.waypoints.forEach(w => {
          const l = toLocal3(w);
          const sp = project3D(l.x, l.y, l.z);
          ctx.beginPath(); ctx.arc(sp.sx, sp.sy, 2.6, 0, Math.PI * 2); ctx.fill();
        });
      }
    }

    // 7. Clickable 3D Anchor Points with vertical drop-lines to ground (z = 0)
    const allAnchorsMap = new Map();
    this.anchorPoints.forEach(p => allAnchorsMap.set(p._origIdx, p));
    this.trimmedPoints.forEach(p => {
      if (this.customAddedOrigIndices.has(p._origIdx)) allAnchorsMap.set(p._origIdx, p);
    });
    const drawnAnchors = Array.from(allAnchorsMap.values()).sort((a, b) => a._origIdx - b._origIdx);

    const screenAnchors = [];
    let activeNum = 0;
    drawnAnchors.forEach(p => {
      const l = toLocal3(p);
      const sp = project3D(l.x, l.y, l.z);
      const gp = project3D(l.x, l.y, 0);
      const isExcluded = this.excludedOrigIndices.has(p._origIdx);
      screenAnchors.push({ sx: sp.sx, sy: sp.sy, origIdx: p._origIdx, isExcluded });

      // Drop-line to ground
      ctx.strokeStyle = isExcluded ? 'rgba(148,163,184,0.18)' : 'rgba(245,158,11,0.32)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(sp.sx, sp.sy); ctx.lineTo(gp.sx, gp.sy); ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(sp.sx, sp.sy, isExcluded ? 4.2 : 5.2, 0, Math.PI * 2);
      if (isExcluded) {
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.fill(); ctx.stroke();
      } else {
        activeNum++;
        ctx.fillStyle = activeNum === 1 ? '#22c55e' : '#f59e0b';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.fill(); ctx.stroke();
      }
    });

    this._canvasState = {
      screenAnchors,
      trimmedScreen: this.trimmedPoints.map(p => {
        const l = toLocal3(p);
        return { ...project3D(l.x, l.y, l.z), origIdx: p._origIdx };
      })
    };
  },

  /**
   * Orthographic Front Facade Elevation View (U = horizontal along wall, Z = altitude AGL).
   */
  _renderPreviewElevation(ctx, cssW, cssH, allPts, activePts, previewBuild) {
    ctx.fillStyle = '#08101e';
    ctx.fillRect(0, 0, cssW, cssH);

    const plane = (previewBuild && previewBuild.facadePlane)
      ? previewBuild.facadePlane
      : fitVerticalFacadePlane(activePts.length >= 2 ? activePts : allPts, Boolean(this.config.facadeFlipCameraSide));
    if (!plane) return;

    const toUZ = (p) => {
      const l = _ltpGeoToLocal(p.lat, p.lon, plane.centerLat, plane.centerLon);
      return {
        u: l.x * plane.ux + l.y * plane.uy,
        z: Math.max(0, _ltpFiniteNum(p.alt, 15))
      };
    };

    const allUZ = allPts.map(toUZ);
    let minU = Infinity, maxU = -Infinity, minZ = 0, maxZ = 10;
    allUZ.forEach(p => {
      if (p.u < minU) minU = p.u;
      if (p.u > maxU) maxU = p.u;
      if (p.z > maxZ) maxZ = p.z;
    });
    const padL = 42, padR = 18, padT = 18, padB = 26;
    const spanU = Math.max(6, maxU - minU);
    const spanZ = Math.max(6, maxZ - minZ + 2);
    const scale = Math.min((cssW - padL - padR) / spanU, (cssH - padT - padB) / spanZ);
    const offX = padL + ((cssW - padL - padR) - spanU * scale) / 2;
    const baseY = cssH - padB;

    const toScreenUZ = (u, z) => ({
      sx: offX + (u - minU) * scale,
      sy: baseY - (z - minZ) * scale
    });

    // Altitude horizontal grid lines & meter labels
    const zStep = spanZ > 40 ? 10 : (spanZ > 15 ? 5 : 2);
    ctx.font = '10px monospace';
    for (let z = 0; z <= maxZ + zStep; z += zStep) {
      const { sy } = toScreenUZ(minU, z);
      if (sy < padT - 4) break;
      ctx.strokeStyle = z === 0 ? 'rgba(34, 197, 94, 0.45)' : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = z === 0 ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(padL, sy); ctx.lineTo(cssW - padR, sy); ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(`${z}m`, 6, sy + 3);
    }

    // Loaded 3D Object Silhouette projected into (U, Z) elevation space
    const silPts = (typeof getPlanner3dObjectSilhouettePoints === 'function') ? getPlanner3dObjectSilhouettePoints() : [];
    if (silPts.length > 0) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
      for (let i = 0; i < silPts.length; i++) {
        const uVal = silPts[i].x * plane.ux + silPts[i].y * plane.uy;
        const sp = toScreenUZ(uVal, silPts[i].z);
        ctx.fillRect(sp.sx - 1.3, sp.sy - 1.3, 2.6, 2.6);
      }
    }

    // Raw & safe elevation envelope polygons
    const env = previewBuild?.facadeEnvelopeUZ || computeElevationEnvelopeUZ(plane.projected, this.config.facadeEnvelopeShape, this.config.facadeInsetMeters);
    if (env && Array.isArray(env.rawPoly) && env.rawPoly.length >= 3) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      env.rawPoly.forEach((v, i) => {
        const sp = toScreenUZ(v.u, v.z);
        if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
      });
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (env && Array.isArray(env.safePoly) && env.safePoly.length >= 3) {
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      env.safePoly.forEach((v, i) => {
        const sp = toScreenUZ(v.u, v.z);
        if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Trimmed log trace in (U, Z)
    if (this.trimmedPoints.length >= 2) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      this.trimmedPoints.forEach((p, i) => {
        const uz = toUZ(p);
        const sp = toScreenUZ(uz.u, uz.z);
        if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
      });
      ctx.stroke();
    }

    // Generated facade fill-in serpentine path
    if (previewBuild && Array.isArray(previewBuild.waypoints) && previewBuild.waypoints.length >= 2 && this.config.mode !== 'box') {
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      previewBuild.waypoints.forEach((w, i) => {
        const uz = toUZ(w);
        const sp = toScreenUZ(uz.u, uz.z);
        if (i === 0) ctx.moveTo(sp.sx, sp.sy); else ctx.lineTo(sp.sx, sp.sy);
      });
      ctx.stroke();

      ctx.fillStyle = '#6ee7b7';
      previewBuild.waypoints.forEach(w => {
        const uz = toUZ(w);
        const sp = toScreenUZ(uz.u, uz.z);
        ctx.beginPath(); ctx.arc(sp.sx, sp.sy, 2.7, 0, Math.PI * 2); ctx.fill();
      });
    }

    // Clickable anchor points in (U, Z)
    const allAnchorsMap = new Map();
    this.anchorPoints.forEach(p => allAnchorsMap.set(p._origIdx, p));
    this.trimmedPoints.forEach(p => {
      if (this.customAddedOrigIndices.has(p._origIdx)) allAnchorsMap.set(p._origIdx, p);
    });
    const drawnAnchors = Array.from(allAnchorsMap.values()).sort((a, b) => a._origIdx - b._origIdx);

    const screenAnchors = [];
    let activeNum = 0;
    drawnAnchors.forEach(p => {
      const uz = toUZ(p);
      const sp = toScreenUZ(uz.u, uz.z);
      const isExcluded = this.excludedOrigIndices.has(p._origIdx);
      screenAnchors.push({ sx: sp.sx, sy: sp.sy, origIdx: p._origIdx, isExcluded });

      ctx.beginPath();
      ctx.arc(sp.sx, sp.sy, isExcluded ? 4.2 : 5.2, 0, Math.PI * 2);
      if (isExcluded) {
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1.5;
        ctx.fill(); ctx.stroke();
      } else {
        activeNum++;
        ctx.fillStyle = activeNum === 1 ? '#22c55e' : '#f59e0b';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.fill(); ctx.stroke();
      }
    });

    this._canvasState = {
      screenAnchors,
      trimmedScreen: this.trimmedPoints.map(p => {
        const uz = toUZ(p);
        return { ...toScreenUZ(uz.u, uz.z), origIdx: p._origIdx };
      })
    };
  },

  _handleCanvasClick(e) {
    if (!this._canvasState) return;
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    // 1. Check if user clicked an existing anchor point to toggle it
    let closestAnchor = null;
    let bestAnchorDist = 14;
    for (const a of this._canvasState.screenAnchors) {
      const d = Math.hypot(a.sx - cx, a.sy - cy);
      if (d < bestAnchorDist) {
        bestAnchorDist = d;
        closestAnchor = a;
      }
    }

    if (closestAnchor) {
      if (this.excludedOrigIndices.has(closestAnchor.origIdx)) {
        this.excludedOrigIndices.delete(closestAnchor.origIdx);
      } else {
        this.excludedOrigIndices.add(closestAnchor.origIdx);
      }
      this.recomputeAndRender();
      return;
    }

    // 2. Otherwise, pin the nearest trimmed log point as an additional anchor
    let closestTrackPt = null;
    let bestTrackDist = 18;
    for (const tp of this._canvasState.trimmedScreen) {
      const d = Math.hypot(tp.sx - cx, tp.sy - cy);
      if (d < bestTrackDist) {
        bestTrackDist = d;
        closestTrackPt = tp;
      }
    }

    if (closestTrackPt) {
      this.excludedOrigIndices.delete(closestTrackPt.origIdx);
      this.customAddedOrigIndices.add(closestTrackPt.origIdx);
      this.recomputeAndRender();
    }
  },

  applyConversion() {
    const activePts = this.getActiveSelectedPoints();
    const built = buildLayerFromFlightLog(this.telemetryData, activePts, this.config);
    if (!built || !built.layer) {
      if (typeof showToast === 'function') {
        showToast('Select at least 2 points to create a flight plan.', 'warning');
      }
      return null;
    }

    if (typeof isRestoringUndoState !== 'undefined' && !isRestoringUndoState && typeof pushUndoSnapshot === 'function') {
      pushUndoSnapshot(`Convert Flight Log to ${built.layer.name}`);
    }

    const layers = (typeof MissionStore !== 'undefined' && Array.isArray(MissionStore.state.flightLayers))
      ? MissionStore.state.flightLayers
      : null;

    if (layers) {
      if (this.config.destination === 'replace-active' && layers.length > 0) {
        const curActive = (typeof getActiveLayer === 'function') ? getActiveLayer() : layers[0];
        const idx = curActive ? layers.findIndex(l => l.id === curActive.id) : 0;
        if (idx !== -1) {
          built.layer.id = layers[idx].id;
          layers[idx] = built.layer;
        } else {
          layers.push(built.layer);
        }
      } else {
        layers.push(built.layer);
      }

      if (typeof setActiveLayer === 'function') {
        setActiveLayer(built.layer.id);
      }
    }

    // Center 2D map & marker on the generated flight plan
    if (Number.isFinite(built.centerLat) && Number.isFinite(built.centerLon)) {
      if (typeof setGridCenter === 'function') {
        setGridCenter(built.centerLat, built.centerLon);
      } else if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.setLatLng === 'function') {
        centerMarker.setLatLng([built.centerLat, built.centerLon]);
      }
      if (typeof map !== 'undefined' && map && typeof map.setView === 'function') {
        map.setView([built.centerLat, built.centerLon], Math.max(map.getZoom ? map.getZoom() : 17, 17));
      }
    }

    if (typeof syncUiWithActiveLayer === 'function') syncUiWithActiveLayer();
    if (typeof togglePatternParameters === 'function') togglePatternParameters();
    if (typeof renderLayersList === 'function') renderLayersList();
    if (typeof updateGrid === 'function') updateGrid();

    this.closeModal();

    // Also close Flight Diagnostics modal if open so the pilot sees the newly generated 2D plan
    if (typeof DigitalTwin !== 'undefined' && DigitalTwin.isOpen && typeof DigitalTwin.close === 'function') {
      DigitalTwin.close();
    }

    if (typeof showToast === 'function') {
      const modeLabel = this.config.mode === 'box'
        ? `boxed ${built.layer.pattern} (${built.stats.widthMeters}×${built.stats.heightMeters}m)`
        : (this.config.mode === 'facade'
          ? `3D facade ${built.layer.pattern} (${built.stats.finalWaypointCount} wps, ${built.stats.widthMeters}×${built.stats.heightMeters}m)`
          : `${built.stats.finalWaypointCount} waypoints (${built.stats.distanceMeters}m)`);
      showToast(`🗺️ Created "${built.layer.name}" — ${modeLabel}`, 'success');
    }

    // Optional: jump straight into WebGL 3D Flight Path Preview to inspect clearance
    if (this.config.open3dAfterCreate && typeof document !== 'undefined') {
      const preview3dBtn = document.getElementById('preview-3d-btn');
      if (preview3dBtn && typeof preview3dBtn.click === 'function') {
        setTimeout(() => preview3dBtn.click(), 60);
      }
    }

    return built;
  }
};

if (typeof window !== 'undefined') {
  window.FlightLogConverter = FlightLogConverter;
  window.trimTelemetryPoints = trimTelemetryPoints;
  window.extractLogKeyPoints = extractLogKeyPoints;
  window.densifyWaypoints = densifyWaypoints;
  window.computeEnclosureFromPoints = computeEnclosureFromPoints;
  window.fitVerticalFacadePlane = fitVerticalFacadePlane;
  window.computeElevationEnvelopeUZ = computeElevationEnvelopeUZ;
  window.clipScanlineToPolygon2D = clipScanlineToPolygon2D;
  window.generateFacadeFillInWaypoints = generateFacadeFillInWaypoints;
  window.buildLayerFromFlightLog = buildLayerFromFlightLog;
  window.densifyActiveFreeformLayer = densifyActiveFreeformLayer;
  window.parseFlightLogFileForConverter = parseFlightLogFileForConverter;
  window.interpolateHeadingDeg = interpolateHeadingDeg;
}

if (typeof global !== 'undefined') {
  global.FlightLogConverter = FlightLogConverter;
  global.trimTelemetryPoints = trimTelemetryPoints;
  global.extractLogKeyPoints = extractLogKeyPoints;
  global.densifyWaypoints = densifyWaypoints;
  global.computeEnclosureFromPoints = computeEnclosureFromPoints;
  global.fitVerticalFacadePlane = fitVerticalFacadePlane;
  global.computeElevationEnvelopeUZ = computeElevationEnvelopeUZ;
  global.clipScanlineToPolygon2D = clipScanlineToPolygon2D;
  global.generateFacadeFillInWaypoints = generateFacadeFillInWaypoints;
  global.buildLayerFromFlightLog = buildLayerFromFlightLog;
  global.densifyActiveFreeformLayer = densifyActiveFreeformLayer;
  global.parseFlightLogFileForConverter = parseFlightLogFileForConverter;
  global.interpolateHeadingDeg = interpolateHeadingDeg;
}
