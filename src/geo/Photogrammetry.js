function projectGeoPointToPixel(geoPoint, cameraPose, options = {}) {
  if (!geoPoint || !cameraPose || typeof geoPoint.lat !== 'number' || typeof geoPoint.lon !== 'number') {
    return { u: 0.5, v: 0.5, opticalDepthMeters: 0, isInFront: false, isInsideFrame: false };
  }

  const camLat = typeof cameraPose.lat === 'number' ? cameraPose.lat : 0;
  const camLon = typeof cameraPose.lon === 'number' ? cameraPose.lon : 0;
  const camAlt = (typeof cameraPose.altAgl === 'number' && cameraPose.altAgl > 0) ? cameraPose.altAgl : ((typeof cameraPose.alt === 'number') ? cameraPose.alt : 25.0);
  const pitchDeg = typeof cameraPose.gimbalPitch === 'number' ? cameraPose.gimbalPitch : -90.0;
  const yawDeg = typeof cameraPose.heading === 'number' ? cameraPose.heading : 0.0;

  const targetH = typeof options.targetHeightMeters === 'number' ? options.targetHeightMeters : 0.0;
  const ptAlt = typeof geoPoint.alt === 'number' ? geoPoint.alt : targetH;

  // 1. Geodetic to local East-North-Up (ENU)
  const latRad = (camLat * Math.PI) / 180.0;
  const dLatRad = ((geoPoint.lat - camLat) * Math.PI) / 180.0;
  const dLonRad = ((geoPoint.lon - camLon) * Math.PI) / 180.0;
  const R = 6378137.0; // WGS84 Earth radius in meters

  const dN = dLatRad * R;
  const dE = dLonRad * R * Math.cos(latRad);
  const dU = ptAlt - camAlt;

  // 2. Rotate by Camera Heading / Yaw (psi) around Up axis
  const psi = (yawDeg * Math.PI) / 180.0;
  const Xh = dE * Math.cos(psi) - dN * Math.sin(psi);
  const Yh = dE * Math.sin(psi) + dN * Math.cos(psi);
  const Zh = dU;

  // 3. Rotate by Camera Gimbal Pitch (theta) around Transverse axis
  const theta = (pitchDeg * Math.PI) / 180.0;
  const cosTheta = Math.cos(theta);
  const sinTheta = Math.sin(theta);

  const Xcam = Xh;
  const Ycam = Yh * cosTheta + Zh * sinTheta; // Optical depth in front of lens
  const Zcam = -Yh * sinTheta + Zh * cosTheta; // Vertical in camera sensor frame

  const sW = parseFloat(options.sensorWidthMm) || 9.6;
  const fL = parseFloat(options.focalLengthMm) || 6.72;
  const aspect = options.aspectRatio || (options.imageWidth && options.imageHeight ? options.imageWidth / options.imageHeight : (4 / 3));
  const sH = sW / aspect;

  const tanHalfH = sW / (2.0 * fL);
  const tanHalfV = sH / (2.0 * fL);

  const isInFront = Ycam > 0.05;
  if (!isInFront) {
    return {
      u: 0.5,
      v: 0.5,
      opticalDepthMeters: Math.round(Ycam * 100) / 100,
      isInFront: false,
      isInsideFrame: false,
      xCam: Math.round(Xcam * 100) / 100,
      yCam: Math.round(Ycam * 100) / 100,
      zCam: Math.round(Zcam * 100) / 100
    };
  }

  const u = 0.5 + (Xcam / (2.0 * Ycam * tanHalfH));
  const v = 0.5 - (Zcam / (2.0 * Ycam * tanHalfV));
  const isInsideFrame = (u >= 0.0 && u <= 1.0 && v >= 0.0 && v <= 1.0);

  return {
    u: Math.round(u * 10000) / 10000,
    v: Math.round(v * 10000) / 10000,
    opticalDepthMeters: Math.round(Ycam * 100) / 100,
    isInFront: true,
    isInsideFrame,
    xCam: Math.round(Xcam * 100) / 100,
    yCam: Math.round(Ycam * 100) / 100,
    zCam: Math.round(Zcam * 100) / 100
  };
}

/**
 * Projects a geographic polygon (array of lat/lon vertices) onto photo coordinates.
 */
function projectGeoPolygonToPhoto(geoPolygon, cameraPose, options = {}) {
  if (!Array.isArray(geoPolygon) || geoPolygon.length < 2 || !cameraPose) {
    return { points: [], hasVisiblePoints: false, hasPointsInFront: false, rawPolygon: geoPolygon || [] };
  }

  const points = geoPolygon.map((pt, idx) => {
    const proj = projectGeoPointToPixel(pt, cameraPose, options);
    return {
      vertexIndex: idx,
      lat: pt.lat,
      lon: pt.lon,
      u: proj.u,
      v: proj.v,
      opticalDepthMeters: proj.opticalDepthMeters,
      isInFront: proj.isInFront,
      isInsideFrame: proj.isInsideFrame
    };
  });

  const hasVisiblePoints = points.some(p => p.isInsideFrame);
  const hasPointsInFront = points.some(p => p.isInFront);

  return {
    points,
    hasVisiblePoints,
    hasPointsInFront,
    rawPolygon: geoPolygon
  };
}

/**
 * Computes the 2D convex hull of an array of geographic points ({lat, lon}) using monotone chain algorithm.
 * Returns an ordered array of polygon vertices forming the exterior boundary.
 * @param {Array<{lat: number, lon: number}>} points
 * @returns {Array<{lat: number, lon: number}>}
 */
function computeConvexHullGeo(points) {
  if (!Array.isArray(points) || points.length < 3) return points || [];
  const pts = points.map(p => ({ lat: p.lat, lon: p.lon })).filter(p => typeof p.lat === 'number' && typeof p.lon === 'number');
  if (pts.length < 3) return pts;
  pts.sort((a, b) => a.lon === b.lon ? a.lat - b.lat : a.lon - b.lon);
  function cross(o, a, b) {
    return (a.lon - o.lon) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lon - o.lon);
  }
  const lower = [];
  for (let i = 0; i < pts.length; i++) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0) {
      lower.pop();
    }
    lower.push(pts[i]);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) {
      upper.pop();
    }
    upper.push(pts[i]);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Extracts or derives the geographic boundary polygon for a flight layer.
 */
function getLayerBoundaryGeoPolygon(layer) {
  if (!layer) return [];
  if (Array.isArray(layer.boundaryPolygon) && layer.boundaryPolygon.length >= 3) {
    return layer.boundaryPolygon;
  }
  if (layer.pattern === 'target-splat' && Array.isArray(layer.targetPoly) && layer.targetPoly.length >= 3) {
    return layer.targetPoly;
  }
  if (Array.isArray(layer.polygonVertices) && layer.polygonVertices.length >= 3) {
    return layer.polygonVertices;
  }
  if (Array.isArray(layer.freeformWaypoints) && layer.freeformWaypoints.length >= 3) {
    return layer.freeformWaypoints;
  }
  if (Array.isArray(layer.waypoints) && layer.waypoints.length >= 3) {
    return computeConvexHullGeo(layer.waypoints);
  }

  // Default survey / grid bounding box
  const cLat = typeof layer.centerLat === 'number' ? layer.centerLat : (typeof activeCenterLat === 'number' ? activeCenterLat : 0);
  const cLon = typeof layer.centerLon === 'number' ? layer.centerLon : (typeof activeCenterLon === 'number' ? activeCenterLon : 0);
  const w = typeof layer.gridWidth === 'number' ? layer.gridWidth : (typeof gridWidth === 'number' ? gridWidth : 100);
  const h = typeof layer.gridHeight === 'number' ? layer.gridHeight : (typeof gridHeight === 'number' ? gridHeight : 100);
  const rot = typeof layer.gridRotation === 'number' ? layer.gridRotation : (typeof rotationDeg === 'number' ? rotationDeg : 0);

  const isOrbitalOrRadial = (
    layer.pattern === 'orbit' ||
    layer.pattern === 'multi-orbit' ||
    layer.pattern === 'tower' ||
    layer.pattern === 'grid-orbit-combo' ||
    layer.pattern === 'grid-multi-orbit-combo' ||
    (layer.pattern === 'target-splat' && (!Array.isArray(layer.targetPoly) || layer.targetPoly.length < 3))
  );

  const radiusMeters = layer.orbitRadius || layer.targetRadius || layer.towerRadius || 25;
  if (isOrbitalOrRadial && (cLat !== 0 || cLon !== 0) && typeof localToGeodetic === 'function') {
    const circlePoints = [];
    const numPoints = 36;
    for (let i = 0; i < numPoints; i++) {
      const angle = (i / numPoints) * 2 * Math.PI;
      const x = radiusMeters * Math.cos(angle);
      const y = radiusMeters * Math.sin(angle);
      circlePoints.push(localToGeodetic(x, y, cLat, cLon, 0));
    }
    return circlePoints;
  }

  if ((cLat !== 0 || cLon !== 0) && typeof localToGeodetic === 'function') {
    const halfW = w / 2.0;
    const halfH = h / 2.0;
    return [
      localToGeodetic(-halfW, halfH, cLat, cLon, rot),  // TL
      localToGeodetic(halfW, halfH, cLat, cLon, rot),   // TR
      localToGeodetic(halfW, -halfH, cLat, cLon, rot),  // BR
      localToGeodetic(-halfW, -halfH, cLat, cLon, rot)  // BL
    ];
  }
  return [];
}


/**
 * Maps DJI XMP @drone-dji:RtkFlag integer codes to standardized precision tiers.
 * 0 = None, 16 = Single GPS, 34 = RTK Float, 50 = RTK Fixed.
 * @param {number|string|null|undefined} flagVal
 * @returns {object}
 */
function classifyDjiRtkFlag(flagVal) {
  const code = parseInt(flagVal, 10);
  if (code === 50) return { code: 50, status: 'RTK Fixed', tier: 'fixed', isRtkFixed: true };
  if (code === 34) return { code: 34, status: 'RTK Float', tier: 'float', isRtkFixed: false };
  if (code === 16) return { code: 16, status: 'Single GPS', tier: 'single', isRtkFixed: false };
  return { code: isNaN(code) ? 0 : code, status: 'None', tier: 'none', isRtkFixed: false };
}

/**
 * Parses DJI XMP @drone-dji:DewarpData strings into factory-calibrated camera intrinsics
 * and Brown-Conrady radial/tangential distortion coefficients.
 * Format: "[YYYY-MM-DD;]fx,fy,cx,cy,k1,k2,p1,p2,k3"
 *
 * Handles both DJI Enterprise relative principal-point offsets (cx/cy relative to
 * CalibratedOpticalCenterX/Y or image center) and absolute pixel coordinates.
 *
 * @param {string} dewarpStr
 * @param {object} [options]
 * @param {number} [options.imageWidth]
 * @param {number} [options.imageHeight]
 * @param {number} [options.calibratedOpticalCenterX]
 * @param {number} [options.calibratedOpticalCenterY]
 * @param {number} [options.dewarpFlag]
 * @returns {object|null}
 */
function parseDjiDewarpData(dewarpStr, options = {}) {
  if (!dewarpStr || typeof dewarpStr !== 'string') return null;
  const trimmed = dewarpStr.trim();
  if (!trimmed) return null;

  let calibrationDate = null;
  let numbersPart = trimmed;
  if (trimmed.includes(';')) {
    const parts = trimmed.split(';');
    calibrationDate = parts[0].trim() || null;
    numbersPart = parts.slice(1).join(';').trim();
  }

  const nums = numbersPart
    .split(/[,\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(Number);

  if (nums.length < 9 || nums.slice(0, 9).some(n => !Number.isFinite(n))) {
    return null;
  }

  const [fx, fy, rawCx, rawCy, k1, k2, p1, p2, k3] = nums;
  if (fx <= 0 || fy <= 0) return null;

  const optW = Number(options.imageWidth);
  const optH = Number(options.imageHeight);
  const ocx = Number.isFinite(Number(options.calibratedOpticalCenterX)) && Number(options.calibratedOpticalCenterX) > 0
    ? Number(options.calibratedOpticalCenterX)
    : (Number.isFinite(optW) && optW > 0 ? optW / 2.0 : null);
  const ocy = Number.isFinite(Number(options.calibratedOpticalCenterY)) && Number(options.calibratedOpticalCenterY) > 0
    ? Number(options.calibratedOpticalCenterY)
    : (Number.isFinite(optH) && optH > 0 ? optH / 2.0 : null);

  let cx = rawCx;
  let cy = rawCy;
  let cxOffset = null;
  let cyOffset = null;
  let isRelativePrincipalPoint = false;

  if (ocx !== null && ocy !== null) {
    // DJI Enterprise cameras typically store DewarpData cx/cy as pixel offsets from optical center
    // (small signed values like -3.45, +2.15), whereas some pipelines store absolute pixels (~W/2, ~H/2).
    if (Math.abs(rawCx) < ocx * 0.25 && Math.abs(rawCy) < ocy * 0.25) {
      isRelativePrincipalPoint = true;
      cxOffset = rawCx;
      cyOffset = rawCy;
      cx = ocx + rawCx;
      cy = ocy + rawCy;
    } else {
      cxOffset = rawCx - ocx;
      cyOffset = rawCy - ocy;
    }
  } else if (Math.abs(rawCx) < 250 && Math.abs(rawCy) < 250) {
    isRelativePrincipalPoint = true;
    cxOffset = rawCx;
    cyOffset = rawCy;
  }

  const dewarpFlag = options.dewarpFlag !== undefined && options.dewarpFlag !== null
    ? parseInt(options.dewarpFlag, 10)
    : null;
  const isPreDewarped = dewarpFlag === 1;
  const hasNonZeroDistortion = Math.abs(k1) > 1e-12 || Math.abs(k2) > 1e-12 || Math.abs(p1) > 1e-12 || Math.abs(p2) > 1e-12 || Math.abs(k3) > 1e-12;
  const hasDistortion = !isPreDewarped && hasNonZeroDistortion;

  return {
    raw: trimmed,
    calibrationDate,
    fx,
    fy,
    cx,
    cy,
    rawCx,
    rawCy,
    cxOffset,
    cyOffset,
    isRelativePrincipalPoint,
    k1,
    k2,
    p1,
    p2,
    k3,
    distCoeffs: [k1, k2, p1, p2, k3],
    dewarpFlag,
    isPreDewarped,
    hasDistortion,
    imageWidth: Number.isFinite(optW) && optW > 0 ? optW : (ocx !== null ? Math.round(ocx * 2) : null),
    imageHeight: Number.isFinite(optH) && optH > 0 ? optH : (ocy !== null ? Math.round(ocy * 2) : null)
  };
}

/**
 * Extracts embedded DJI XMP flight telemetry (GPS, altitude, gimbal pitch/yaw/roll,
 * aircraft model, DewarpData camera intrinsics, and RTK GNSS precision tags)
 * from a JPEG ArrayBuffer, Uint8Array, Buffer, or text string.
 * @param {ArrayBuffer|Uint8Array|Buffer|string} data
 * @returns {object|null}
 */
function extractDjiXmpMetadata(data) {
  if (!data) return null;
  let xmpStr = '';
  if (typeof data === 'string') {
    const s = data.indexOf('<x:xmpmeta');
    const e = data.indexOf('</x:xmpmeta>');
    if (s !== -1 && e !== -1) xmpStr = data.substring(s, e + 12);
  } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data)) {
    const s = data.indexOf('<x:xmpmeta', 0, 'utf8');
    const e = data.indexOf('</x:xmpmeta>', s, 'utf8');
    if (s !== -1 && e !== -1) xmpStr = data.subarray(s, e + 12).toString('utf8');
  } else if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
    const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    const searchLimit = Math.min(u8.length, 524288);
    const headerStr = new TextDecoder('utf-8', { fatal: false }).decode(u8.subarray(0, searchLimit));
    const s = headerStr.indexOf('<x:xmpmeta');
    const e = headerStr.indexOf('</x:xmpmeta>');
    if (s !== -1 && e !== -1) xmpStr = headerStr.substring(s, e + 12);
  }

  if (!xmpStr) return null;
  const result = {};
  const getAttr = (name) => {
    const attrRegex = new RegExp(`drone-dji:${name}="([^"]+)"`, 'i');
    const elemRegex = new RegExp(`<drone-dji:${name}>([^<]+)</drone-dji:${name}>`, 'i');
    const m = xmpStr.match(attrRegex) || xmpStr.match(elemRegex);
    return m ? m[1].trim() : null;
  };
  const getNsAttr = (ns, name) => {
    const attrRegex = new RegExp(`${ns}:${name}="([^"]+)"`, 'i');
    const elemRegex = new RegExp(`<${ns}:${name}>([^<]+)</${ns}:${name}>`, 'i');
    const m = xmpStr.match(attrRegex) || xmpStr.match(elemRegex);
    return m ? m[1].trim() : null;
  };

  const latStr = getAttr('GpsLatitude');
  const lonStr = getAttr('GpsLongitude');
  const relAltStr = getAttr('RelativeAltitude');
  const absAltStr = getAttr('AbsoluteAltitude');
  const gimbalPitchStr = getAttr('GimbalPitchDegree');
  const gimbalYawStr = getAttr('GimbalYawDegree');
  const gimbalRollStr = getAttr('GimbalRollDegree');
  const flightPitchStr = getAttr('FlightPitchDegree');
  const flightYawStr = getAttr('FlightYawDegree');
  const flightRollStr = getAttr('FlightRollDegree');
  const modelStr = getAttr('ProductName');

  // Factory camera intrinsics & DewarpData (Issue #309)
  const dewarpDataStr = getAttr('DewarpData');
  const dewarpFlagStr = getAttr('DewarpFlag');
  const calFocalStr = getAttr('CalibratedFocalLength');
  const calOcxStr = getAttr('CalibratedOpticalCenterX');
  const calOcyStr = getAttr('CalibratedOpticalCenterY');

  // RTK GNSS precision tags (Issue #309)
  const rtkFlagStr = getAttr('RtkFlag');
  const rtkStdLatStr = getAttr('RtkStdLat');
  const rtkStdLonStr = getAttr('RtkStdLon');
  const rtkStdHgtStr = getAttr('RtkStdHgt');
  const gpsStatusStr = getAttr('GpsStatus');

  // Optional image dimensions in XMP
  const xmpWidthStr = getNsAttr('exif', 'PixelXDimension') || getNsAttr('tiff', 'ImageWidth');
  const xmpHeightStr = getNsAttr('exif', 'PixelYDimension') || getNsAttr('tiff', 'ImageLength');

  // UTC / Creation timestamp extraction (v1.157.0)
  const createDateMatch = xmpStr.match(/(?:xmp:CreateDate|photoshop:DateCreated|drone-dji:DateTimeUTC)="([^"]+)"/i)
    || xmpStr.match(/<(?:xmp:CreateDate|photoshop:DateCreated|drone-dji:DateTimeUTC)>([^<]+)<\//i);
  const utcDateStr = createDateMatch ? createDateMatch[1].trim() : null;

  if (latStr !== null && !isNaN(parseFloat(latStr))) result.lat = parseFloat(latStr);
  if (lonStr !== null && !isNaN(parseFloat(lonStr))) result.lon = parseFloat(lonStr);
  if (relAltStr !== null && !isNaN(parseFloat(relAltStr))) {
    result.altAgl = parseFloat(relAltStr);
    result.alt = result.altAgl;
  }
  if (absAltStr !== null && !isNaN(parseFloat(absAltStr))) result.altMsl = parseFloat(absAltStr);
  if (gimbalPitchStr !== null && !isNaN(parseFloat(gimbalPitchStr))) result.gimbalPitch = parseFloat(gimbalPitchStr);
  if (gimbalYawStr !== null && !isNaN(parseFloat(gimbalYawStr))) {
    result.gimbalYaw = parseFloat(gimbalYawStr);
    result.heading = result.gimbalYaw;
  }
  if (gimbalRollStr !== null && !isNaN(parseFloat(gimbalRollStr))) result.gimbalRoll = parseFloat(gimbalRollStr);
  if (flightPitchStr !== null && !isNaN(parseFloat(flightPitchStr))) result.flightPitch = parseFloat(flightPitchStr);
  if (flightYawStr !== null && !isNaN(parseFloat(flightYawStr))) result.flightYaw = parseFloat(flightYawStr);
  if (flightRollStr !== null && !isNaN(parseFloat(flightRollStr))) result.flightRoll = parseFloat(flightRollStr);
  if (modelStr) result.droneModel = modelStr;
  if (utcDateStr) {
    result.timestamp = utcDateStr;
    const parsedDate = new Date(utcDateStr);
    if (!isNaN(parsedDate.getTime())) {
      result.date = parsedDate;
    }
  }

  if (xmpWidthStr !== null && !isNaN(parseInt(xmpWidthStr, 10))) result.imageWidth = parseInt(xmpWidthStr, 10);
  if (xmpHeightStr !== null && !isNaN(parseInt(xmpHeightStr, 10))) result.imageHeight = parseInt(xmpHeightStr, 10);

  if (dewarpFlagStr !== null && !isNaN(parseInt(dewarpFlagStr, 10))) {
    result.dewarpFlag = parseInt(dewarpFlagStr, 10);
  }
  if (calFocalStr !== null && !isNaN(parseFloat(calFocalStr))) {
    result.calibratedFocalLength = parseFloat(calFocalStr);
  }
  if (calOcxStr !== null && !isNaN(parseFloat(calOcxStr))) {
    result.calibratedOpticalCenterX = parseFloat(calOcxStr);
  }
  if (calOcyStr !== null && !isNaN(parseFloat(calOcyStr))) {
    result.calibratedOpticalCenterY = parseFloat(calOcyStr);
  }

  if (dewarpDataStr) {
    result.dewarpDataRaw = dewarpDataStr;
    const parsedDewarp = parseDjiDewarpData(dewarpDataStr, {
      imageWidth: result.imageWidth,
      imageHeight: result.imageHeight,
      calibratedOpticalCenterX: result.calibratedOpticalCenterX,
      calibratedOpticalCenterY: result.calibratedOpticalCenterY,
      dewarpFlag: result.dewarpFlag
    });
    if (parsedDewarp) {
      result.dewarpData = parsedDewarp;
      result.intrinsics = parsedDewarp;
    }
  } else if (result.calibratedFocalLength) {
    const ocx = result.calibratedOpticalCenterX ?? (result.imageWidth ? result.imageWidth / 2 : null);
    const ocy = result.calibratedOpticalCenterY ?? (result.imageHeight ? result.imageHeight / 2 : null);
    result.intrinsics = {
      fx: result.calibratedFocalLength,
      fy: result.calibratedFocalLength,
      cx: ocx,
      cy: ocy,
      k1: 0,
      k2: 0,
      p1: 0,
      p2: 0,
      k3: 0,
      distCoeffs: [0, 0, 0, 0, 0],
      dewarpFlag: result.dewarpFlag ?? null,
      isPreDewarped: result.dewarpFlag === 1,
      hasDistortion: false,
      imageWidth: result.imageWidth || (ocx ? Math.round(ocx * 2) : null),
      imageHeight: result.imageHeight || (ocy ? Math.round(ocy * 2) : null)
    };
  }

  // Populate RTK precision block
  const hasRtkFields = rtkFlagStr !== null || rtkStdLatStr !== null || rtkStdLonStr !== null || rtkStdHgtStr !== null || gpsStatusStr !== null;
  if (hasRtkFields) {
    const rtkInfo = classifyDjiRtkFlag(rtkFlagStr);
    if (rtkFlagStr !== null && !isNaN(parseInt(rtkFlagStr, 10))) {
      result.rtkFlag = rtkInfo.code;
      result.rtkStatus = rtkInfo.status;
    }
    if (gpsStatusStr) result.gpsStatus = gpsStatusStr;
    if (rtkStdLatStr !== null && !isNaN(parseFloat(rtkStdLatStr))) result.rtkStdLat = parseFloat(rtkStdLatStr);
    if (rtkStdLonStr !== null && !isNaN(parseFloat(rtkStdLonStr))) result.rtkStdLon = parseFloat(rtkStdLonStr);
    if (rtkStdHgtStr !== null && !isNaN(parseFloat(rtkStdHgtStr))) result.rtkStdHgt = parseFloat(rtkStdHgtStr);

    if (typeof result.rtkStdLat === 'number' && typeof result.rtkStdLon === 'number') {
      result.rtkStdHorizontal = Math.round(Math.hypot(result.rtkStdLat, result.rtkStdLon) * 10000) / 10000;
      if (typeof result.rtkStdHgt === 'number') {
        result.rtkStd3d = Math.round(Math.hypot(result.rtkStdLat, result.rtkStdLon, result.rtkStdHgt) * 10000) / 10000;
      }
    }

    result.rtk = {
      flag: result.rtkFlag ?? rtkInfo.code,
      status: result.rtkStatus || rtkInfo.status,
      tier: rtkInfo.tier,
      isFixed: rtkInfo.isRtkFixed,
      gpsStatus: result.gpsStatus || null,
      stdLat: result.rtkStdLat ?? null,
      stdLon: result.rtkStdLon ?? null,
      stdHgt: result.rtkStdHgt ?? null,
      stdHorizontal: result.rtkStdHorizontal ?? null,
      std3d: result.rtkStd3d ?? null
    };
  }

  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Extracts Google Photo Sphere (GPano) metadata from an ArrayBuffer, Buffer, or text string.
 * @param {ArrayBuffer|Uint8Array|Buffer|string} data
 * @returns {object|null}
 */
function extractGpanoXmpMetadata(data) {
  if (!data) return null;
  let str = '';
  if (typeof data === 'string') {
    str = data;
  } else if (typeof Buffer !== 'undefined' && Buffer.isBuffer(data)) {
    str = data.toString('latin1');
  } else if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
    const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    const searchLimit = Math.min(u8.length, 524288);
    str = new TextDecoder('latin1', { fatal: false }).decode(u8.subarray(0, searchLimit));
  }

  const projMatch = str.match(/GPano:ProjectionType="([^"]+)"/i) || str.match(/<GPano:ProjectionType>([^<]+)<\/GPano:ProjectionType>/i);
  const usePanoMatch = str.match(/GPano:UsePanoramaViewer="([^"]+)"/i) || str.match(/<GPano:UsePanoramaViewer>([^<]+)<\/GPano:UsePanoramaViewer>/i);
  const croppedWidthMatch = str.match(/GPano:CroppedAreaImageWidthPixels="([^"]+)"/i) || str.match(/<GPano:CroppedAreaImageWidthPixels>([^<]+)<\/GPano:CroppedAreaImageWidthPixels>/i);
  const croppedHeightMatch = str.match(/GPano:CroppedAreaImageHeightPixels="([^"]+)"/i) || str.match(/<GPano:CroppedAreaImageHeightPixels>([^<]+)<\/GPano:CroppedAreaImageHeightPixels>/i);
  const fullWidthMatch = str.match(/GPano:FullPanoWidthPixels="([^"]+)"/i) || str.match(/<GPano:FullPanoWidthPixels>([^<]+)<\/GPano:FullPanoWidthPixels>/i);
  const fullHeightMatch = str.match(/GPano:FullPanoHeightPixels="([^"]+)"/i) || str.match(/<GPano:FullPanoHeightPixels>([^<]+)<\/GPano:FullPanoHeightPixels>/i);

  if (projMatch || usePanoMatch) {
    return {
      projectionType: projMatch ? projMatch[1].trim() : 'equirectangular',
      usePanoramaViewer: usePanoMatch ? (usePanoMatch[1].trim().toLowerCase() === 'true') : true,
      croppedWidth: croppedWidthMatch ? parseInt(croppedWidthMatch[1], 10) : null,
      croppedHeight: croppedHeightMatch ? parseInt(croppedHeightMatch[1], 10) : null,
      fullWidth: fullWidthMatch ? parseInt(fullWidthMatch[1], 10) : null,
      fullHeight: fullHeightMatch ? parseInt(fullHeightMatch[1], 10) : null
    };
  }
  return null;
}

// =============================================================================
// Optical Tag Detector (AprilTag & ArUco) WebAssembly/JS Engine (v1.114.0)
// =============================================================================

/**
 * Aalaapi Sky — Optical Tag Detector (AprilTag & ArUco)
 * 
 * High-performance, lazy-loaded computer vision detection engine for:
 * - AprilTag 25h9 (tag25h9, 35 codes, Hamming 9)
 * - AprilTag 36h11 (tag36h11, 50 codes, Hamming 11)
 * - AprilTag 16h5 (tag16h5, 30 codes, Hamming 5)
 * - ArUco 4x4 (DICT_4X4_50, 50 codes)
 * - ArUco 5x5 (DICT_5X5_100, 50 codes)
 * 
 * Compatible with both Browser (HTML5 Canvas ImageData) and Node.js.
 */

