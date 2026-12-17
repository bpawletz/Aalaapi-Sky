/**
 * Flight Log -> Flight Plan Converter & Path Waypoint Densification Engine
 * Issue #404: Convert flight telemetry logs (RC 2, CSV, GPX, KML, GeoJSON, TXT, KMZ)
 * into Exact-Path or Boxed-In flight plan layers with interactive point selection
 * and waypoint densification/subdivision along the path.
 */

const FLIGHT_LOG_CONVERTER_DEFAULT_CONFIG = {
  mode: 'exact',                 // 'exact' | 'box'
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
 * Ramer-Douglas-Peucker polyline simplification in local meters.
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
    const segLenSq = dx * dx + dy * dy;

    let maxDistSq = -1;
    let maxIdx = -1;

    for (let i = start + 1; i < end; i++) {
      const p = ptsWithLocal[i];
      let dSq;
      if (segLenSq < 1e-9) {
        const px = p._lx - a._lx;
        const py = p._ly - a._ly;
        dSq = px * px + py * py;
      } else {
        const t = Math.max(0, Math.min(1, ((p._lx - a._lx) * dx + (p._ly - a._ly) * dy) / segLenSq));
        const projX = a._lx + t * dx;
        const projY = a._ly + t * dy;
        const ex = p._lx - projX;
        const ey = p._ly - projY;
        dSq = ex * ex + ey * ey;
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

  // Default: Ramer-Douglas-Peucker simplification
  const tolerance = Math.max(0.5, _ltpFiniteNum(options.rdpToleranceMeters, 5));
  const refLat = valid[0].lat;
  const refLon = valid[0].lon;
  const withLocal = valid.map((p, i) => {
    const loc = _ltpGeoToLocal(p.lat, p.lon, refLat, refLon);
    return { ...p, _origIdx: p._origIdx !== undefined ? p._origIdx : i, _lx: loc.x, _ly: loc.y };
  });
  return _rdpSimplifyLocal(withLocal, tolerance).map(({ _lx, _ly, ...rest }) => rest);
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
    if (tabExact) tabExact.addEventListener('click', () => this.setMode('exact'));
    if (tabBox) tabBox.addEventListener('click', () => this.setMode('box'));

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
    bindInput('ltp-destination', 'destination', String);
    bindInput('ltp-layer-name', 'layerName', String);

    // Interactive preview canvas click handling
    const canvas = document.getElementById('ltp-preview-canvas');
    if (canvas) {
      canvas.addEventListener('click', (e) => this._handleCanvasClick(e));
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
    this.config.mode = mode === 'box' ? 'box' : 'exact';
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
    setVal('ltp-destination', this.config.destination);
    setVal('ltp-layer-name', this.config.layerName);
  },

  _syncConditionalControls() {
    const isBox = this.config.mode === 'box';
    const tabExact = document.getElementById('ltp-mode-exact-btn');
    const tabBox = document.getElementById('ltp-mode-box-btn');
    const exactSec = document.getElementById('ltp-exact-options');
    const boxSec = document.getElementById('ltp-box-options');

    if (tabExact) tabExact.classList.toggle('active', !isBox);
    if (tabBox) tabBox.classList.toggle('active', isBox);
    if (exactSec) exactSec.classList.toggle('hidden', isBox);
    if (boxSec) boxSec.classList.toggle('hidden', !isBox);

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
        if (this.config.mode === 'exact' && previewBuild.stats.finalWaypointCount > 99) {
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

    // Background grid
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
        : `${built.stats.finalWaypointCount} waypoints (${built.stats.distanceMeters}m)`;
      showToast(`🗺️ Created "${built.layer.name}" — ${modeLabel}`, 'success');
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
  global.buildLayerFromFlightLog = buildLayerFromFlightLog;
  global.densifyActiveFreeformLayer = densifyActiveFreeformLayer;
  global.parseFlightLogFileForConverter = parseFlightLogFileForConverter;
  global.interpolateHeadingDeg = interpolateHeadingDeg;
}
