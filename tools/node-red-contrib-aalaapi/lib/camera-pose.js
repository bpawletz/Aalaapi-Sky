/**
 * tools/node-red-contrib-aalaapi/lib/camera-pose.js
 * Single source of truth for drone camera pose math shared by the Nerfstudio
 * and COLMAP exporters.
 *
 * World frame: local East-North-Up (ENU) in meters, anchored at an origin photo.
 *   +X = East, +Y = North, +Z = Up.
 *
 * Attitude inputs (DJI XMP convention, degrees):
 *   yaw   - compass bearing of the optical axis, clockwise from North (GimbalYawDegree).
 *   pitch - elevation of the optical axis; 0 = horizon, -90 = nadir (GimbalPitchDegree).
 *   roll  - rotation about the optical axis, positive = clockwise as seen by the camera
 *           (GimbalRollDegree). The gimbal is stabilized, so this is ~0 in practice.
 *
 * The camera's basis vectors are expressed in ENU world coordinates:
 *   forward - direction the lens points
 *   right   - image +x direction
 *   up      - image "up" direction (opposite of image +y in pixel coordinates)
 */

const DEG = Math.PI / 180;

/**
 * GPS -> local ENU meters relative to an origin (equirectangular; accurate for
 * survey-scale extents of a few kilometers).
 */
function gpsToLocalMeters(lat, lon, alt, originLat, originLon, originAlt = 0) {
  const R = 6378137.0; // WGS84 equatorial radius (m)
  const meanLat = ((lat + originLat) / 2) * DEG;
  return {
    east: (lon - originLon) * DEG * R * Math.cos(meanLat),
    north: (lat - originLat) * DEG * R,
    up: (alt !== undefined && alt !== null ? alt : 0) - originAlt
  };
}

/**
 * Returns the camera basis { right, up, forward } as unit ENU vectors.
 */
function cameraBasisEnu(yawDeg = 0, pitchDeg = -90, rollDeg = 0) {
  const y = yawDeg * DEG;
  const p = pitchDeg * DEG;
  const r = rollDeg * DEG;

  // Optical axis.
  const forward = [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)];
  // Right is horizontal and perpendicular to the yaw bearing. Defining it from yaw
  // (instead of cross(forward, worldUp)) keeps it well-defined at exact nadir/zenith.
  const right0 = [Math.cos(y), -Math.sin(y), 0];
  // up = right x forward
  const up0 = cross(right0, forward);

  // Roll rotates right/up about the optical axis (clockwise as seen by the camera).
  const c = Math.cos(r);
  const s = Math.sin(r);
  const right = add(scale(right0, c), scale(up0, -s));
  const up = add(scale(right0, s), scale(up0, c));
  return { right, up, forward };
}

/**
 * Nerfstudio / OpenGL camera-to-world 4x4 matrix.
 * Camera axes: +X right, +Y up, +Z backwards (camera looks down -Z).
 * Columns of the rotation block are those axes expressed in world (ENU) coordinates.
 */
function nerfstudioCameraToWorld(posEnu, yawDeg, pitchDeg, rollDeg) {
  const { right, up, forward } = cameraBasisEnu(yawDeg, pitchDeg, rollDeg);
  const back = scale(forward, -1);
  const t = [posEnu.east, posEnu.north, posEnu.up];
  return [
    [right[0], up[0], back[0], t[0]],
    [right[1], up[1], back[1], t[1]],
    [right[2], up[2], back[2], t[2]],
    [0, 0, 0, 1]
  ];
}

/**
 * COLMAP / OpenCV world-to-camera extrinsics.
 * Camera axes: +X right, +Y down, +Z forward.
 * Returns { R (3x3 world->camera), t ([tx,ty,tz] = -R*C), q ([qw,qx,qy,qz] Hamilton) }.
 */
function colmapWorldToCamera(posEnu, yawDeg, pitchDeg, rollDeg) {
  const { right, up, forward } = cameraBasisEnu(yawDeg, pitchDeg, rollDeg);
  const down = scale(up, -1);
  // World->camera rotation: rows are the camera axes in world coordinates.
  const R = [right, down, forward];
  const C = [posEnu.east, posEnu.north, posEnu.up];
  const RC = matVec(R, C);
  const t = [-RC[0], -RC[1], -RC[2]];
  return { R, t, q: rotationToQuaternion(R) };
}

/**
 * Rotation matrix -> unit quaternion [w, x, y, z] (Shepperd's method), with w >= 0.
 */
function rotationToQuaternion(R) {
  const tr = R[0][0] + R[1][1] + R[2][2];
  let w, x, y, z;
  if (tr > 0) {
    const S = Math.sqrt(tr + 1) * 2;
    w = 0.25 * S;
    x = (R[2][1] - R[1][2]) / S;
    y = (R[0][2] - R[2][0]) / S;
    z = (R[1][0] - R[0][1]) / S;
  } else if (R[0][0] > R[1][1] && R[0][0] > R[2][2]) {
    const S = Math.sqrt(1 + R[0][0] - R[1][1] - R[2][2]) * 2;
    w = (R[2][1] - R[1][2]) / S;
    x = 0.25 * S;
    y = (R[0][1] + R[1][0]) / S;
    z = (R[0][2] + R[2][0]) / S;
  } else if (R[1][1] > R[2][2]) {
    const S = Math.sqrt(1 + R[1][1] - R[0][0] - R[2][2]) * 2;
    w = (R[0][2] - R[2][0]) / S;
    x = (R[0][1] + R[1][0]) / S;
    y = 0.25 * S;
    z = (R[1][2] + R[2][1]) / S;
  } else {
    const S = Math.sqrt(1 + R[2][2] - R[0][0] - R[1][1]) * 2;
    w = (R[1][0] - R[0][1]) / S;
    x = (R[0][2] + R[2][0]) / S;
    y = (R[1][2] + R[2][1]) / S;
    z = 0.25 * S;
  }
  const n = Math.hypot(w, x, y, z);
  const sign = w < 0 ? -1 : 1;
  return [sign * w / n, sign * x / n, sign * y / n, sign * z / n];
}

/** Quaternion [w,x,y,z] -> rotation matrix (used by tests for round-trip checks). */
function quaternionToRotation([w, x, y, z]) {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]
  ];
}

/** Pinhole focal length in pixels from a field of view. */
function fovToFocalLength(fovDeg, dimensionPx) {
  return (dimensionPx / 2) / Math.tan((fovDeg * DEG) / 2);
}

/** Maps DJI XMP RtkFlag codes (0/16/34/50) to precision status metadata. */
function classifyDjiRtkFlag(flagVal) {
  const code = parseInt(flagVal, 10);
  if (code === 50) return { code: 50, status: 'RTK Fixed', tier: 'fixed', isFixed: true };
  if (code === 34) return { code: 34, status: 'RTK Float', tier: 'float', isFixed: false };
  if (code === 16) return { code: 16, status: 'Single GPS', tier: 'single', isFixed: false };
  return { code: isNaN(code) ? 0 : code, status: 'None', tier: 'none', isFixed: false };
}

/**
 * Parses DJI XMP @drone-dji:DewarpData string ("[YYYY-MM-DD;]fx,fy,cx,cy,k1,k2,p1,p2,k3").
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
  if (nums.length < 9 || nums.slice(0, 9).some(n => !Number.isFinite(n))) return null;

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
  let isRelativePrincipalPoint = false;
  if (ocx !== null && ocy !== null) {
    if (Math.abs(rawCx) < ocx * 0.25 && Math.abs(rawCy) < ocy * 0.25) {
      isRelativePrincipalPoint = true;
      cx = ocx + rawCx;
      cy = ocy + rawCy;
    }
  } else if (Math.abs(rawCx) < 250 && Math.abs(rawCy) < 250) {
    isRelativePrincipalPoint = true;
  }

  const dewarpFlag = options.dewarpFlag !== undefined && options.dewarpFlag !== null
    ? parseInt(options.dewarpFlag, 10)
    : null;
  const isPreDewarped = dewarpFlag === 1;
  const hasNonZeroDistortion = Math.abs(k1) > 1e-12 || Math.abs(k2) > 1e-12 || Math.abs(p1) > 1e-12 || Math.abs(p2) > 1e-12 || Math.abs(k3) > 1e-12;

  return {
    raw: trimmed,
    calibrationDate,
    fx,
    fy,
    cx,
    cy,
    rawCx,
    rawCy,
    isRelativePrincipalPoint,
    k1,
    k2,
    p1,
    p2,
    k3,
    dewarpFlag,
    isPreDewarped,
    hasDistortion: !isPreDewarped && hasNonZeroDistortion,
    imageWidth: Number.isFinite(optW) && optW > 0 ? optW : (ocx !== null ? Math.round(ocx * 2) : null),
    imageHeight: Number.isFinite(optH) && optH > 0 ? optH : (ocy !== null ? Math.round(ocy * 2) : null)
  };
}

/**
 * Resolves camera intrinsics (fx, fy, cx, cy, k1, k2, p1, p2, k3) for a photo record.
 * Prefers factory-calibrated DJI XMP DewarpData, falling back to generic FOV estimates.
 */
function resolvePhotoIntrinsics(p, options = {}) {
  const targetW = Number(options.imageWidth) || Number(p?.width) || Number(p?.xmp?.imageWidth) || 4000;
  const targetH = Number(options.imageHeight) || Number(p?.height) || Number(p?.xmp?.imageHeight) || 3000;
  const hfov = Number(options.hfov) || 73.7;
  const vfov = Number(options.vfov) || 53.1;

  let xmp = p?.xmp || null;
  if (!xmp && typeof p?.xmp_json === 'string') {
    try { xmp = JSON.parse(p.xmp_json); } catch (_) {}
  }
  xmp = xmp || {};

  let rawIntr = p?.intrinsics || p?.dewarpData || xmp.intrinsics || xmp.dewarpData || null;
  if (!rawIntr) {
    const dewarpStr = p?.dewarpDataRaw || xmp.dewarpDataRaw || (typeof p?.dewarpData === 'string' ? p.dewarpData : null);
    if (dewarpStr) {
      rawIntr = parseDjiDewarpData(dewarpStr, {
        imageWidth: Number(p?.width || xmp.imageWidth || targetW),
        imageHeight: Number(p?.height || xmp.imageHeight || targetH),
        calibratedOpticalCenterX: xmp.calibratedOpticalCenterX,
        calibratedOpticalCenterY: xmp.calibratedOpticalCenterY,
        dewarpFlag: p?.dewarpFlag ?? xmp.dewarpFlag
      });
    }
  }

  if (rawIntr && typeof rawIntr === 'object' && Number.isFinite(Number(rawIntr.fx)) && Number.isFinite(Number(rawIntr.fy)) && Number(rawIntr.fx) > 0 && Number(rawIntr.fy) > 0) {
    const calW = Number(rawIntr.imageWidth || p?.width || xmp.imageWidth) || targetW;
    const calH = Number(rawIntr.imageHeight || p?.height || xmp.imageHeight) || targetH;
    const sx = targetW / calW;
    const sy = targetH / calH;

    let cxSrc = Number.isFinite(Number(rawIntr.cx)) ? Number(rawIntr.cx) : calW / 2;
    let cySrc = Number.isFinite(Number(rawIntr.cy)) ? Number(rawIntr.cy) : calH / 2;
    if (rawIntr.isRelativePrincipalPoint && Math.abs(cxSrc) < calW * 0.25 && Math.abs(cySrc) < calH * 0.25) {
      cxSrc = (Number(xmp.calibratedOpticalCenterX) || calW / 2) + cxSrc;
      cySrc = (Number(xmp.calibratedOpticalCenterY) || calH / 2) + cySrc;
    }

    const dewarpFlag = rawIntr.dewarpFlag ?? p?.dewarpFlag ?? xmp.dewarpFlag ?? null;
    const isPreDewarped = Boolean(rawIntr.isPreDewarped || dewarpFlag === 1);
    const k1 = isPreDewarped ? 0 : (Number(rawIntr.k1) || 0);
    const k2 = isPreDewarped ? 0 : (Number(rawIntr.k2) || 0);
    const p1 = isPreDewarped ? 0 : (Number(rawIntr.p1) || 0);
    const p2 = isPreDewarped ? 0 : (Number(rawIntr.p2) || 0);
    const k3 = isPreDewarped ? 0 : (Number(rawIntr.k3) || 0);
    const hasDistortion = Math.abs(k1) > 1e-12 || Math.abs(k2) > 1e-12 || Math.abs(p1) > 1e-12 || Math.abs(p2) > 1e-12 || Math.abs(k3) > 1e-12;

    return {
      source: 'dji_dewarp',
      model: hasDistortion ? 'OPENCV' : 'PINHOLE',
      w: targetW,
      h: targetH,
      fx: Number(rawIntr.fx) * sx,
      fy: Number(rawIntr.fy) * sy,
      cx: cxSrc * sx,
      cy: cySrc * sy,
      k1,
      k2,
      p1,
      p2,
      k3,
      dewarpFlag,
      isPreDewarped,
      hasDistortion
    };
  }

  return {
    source: 'fov_estimate',
    model: 'PINHOLE',
    w: targetW,
    h: targetH,
    fx: fovToFocalLength(hfov, targetW),
    fy: fovToFocalLength(vfov, targetH),
    cx: targetW / 2,
    cy: targetH / 2,
    k1: 0,
    k2: 0,
    p1: 0,
    p2: 0,
    k3: 0,
    dewarpFlag: null,
    isPreDewarped: false,
    hasDistortion: false
  };
}

/**
 * Resolves RTK GNSS precision metadata from a photo record when present.
 */
function resolvePhotoRtk(p) {
  if (!p || typeof p !== 'object') return null;
  let xmp = p.xmp || null;
  if (!xmp && typeof p.xmp_json === 'string') {
    try { xmp = JSON.parse(p.xmp_json); } catch (_) {}
  }
  xmp = xmp || {};
  const rtkObj = p.rtk || xmp.rtk || null;
  const pickNum = (...vals) => vals.find(v => typeof v === 'number' && !isNaN(v));

  const flag = pickNum(p.rtkFlag, rtkObj?.flag, xmp.rtkFlag);
  const stdLat = pickNum(p.rtkStdLat, rtkObj?.stdLat, xmp.rtkStdLat);
  const stdLon = pickNum(p.rtkStdLon, rtkObj?.stdLon, xmp.rtkStdLon);
  const stdHgt = pickNum(p.rtkStdHgt, rtkObj?.stdHgt, xmp.rtkStdHgt);

  if (flag === undefined && stdLat === undefined && stdLon === undefined && stdHgt === undefined) {
    return null;
  }

  const info = classifyDjiRtkFlag(flag);
  const stdHorizontal = (stdLat !== undefined && stdLon !== undefined)
    ? Math.round(Math.hypot(stdLat, stdLon) * 10000) / 10000
    : null;
  const std3d = (stdLat !== undefined && stdLon !== undefined && stdHgt !== undefined)
    ? Math.round(Math.hypot(stdLat, stdLon, stdHgt) * 10000) / 10000
    : null;

  return {
    rtkFlag: flag ?? info.code,
    rtkStatus: rtkObj?.status || info.status,
    tier: info.tier,
    isFixed: info.isFixed,
    stdLatMeters: stdLat ?? null,
    stdLonMeters: stdLon ?? null,
    stdHgtMeters: stdHgt ?? null,
    stdHorizontalMeters: stdHorizontal,
    std3dMeters: std3d,
    // ENU standard deviations [East (lon), North (lat), Up (hgt)]
    posStdEnuMeters: (stdLon !== undefined && stdLat !== undefined && stdHgt !== undefined)
      ? [stdLon, stdLat, stdHgt]
      : null
  };
}

/**
 * Resolves camera position/attitude fields from an Aalaapi photo record.
 * Accepts inspection-manifest photos (camelCase, optional nested `xmp`) and
 * SQLite photo_records rows (actual_* columns).
 * Returns null when the photo has no usable GPS fix.
 */
function resolvePhotoPose(p) {
  const x = p.xmp || {};
  const epi = p.epipolarPose || p.poseRefinement || {};
  const pick = (...vals) => vals.find(v => typeof v === 'number' && !isNaN(v));
  const lat = pick(p.lat, x.lat, p.actual_lat);
  const lon = pick(p.lon, x.lon, p.actual_lon);
  if (lat === undefined || lon === undefined) return null;
  const rawYaw = pick(p.gimbalYaw, x.gimbalYaw, p.actual_yaw, p.heading, x.heading, p.flightYaw, x.flightYaw) ?? 0;
  const refinedYaw = pick(p.refinedYaw, epi.refinedYaw);
  const hasRefinedYaw = refinedYaw !== undefined;
  return {
    lat,
    lon,
    alt: pick(p.altAgl, x.altAgl, p.alt, p.actual_alt_agl) ?? 0,
    // Prefer OpenCV epipolar-refined yaw when available; otherwise use stabilized gimbal yaw.
    yaw: hasRefinedYaw ? refinedYaw : rawYaw,
    rawYaw,
    epipolarRefined: hasRefinedYaw,
    yawDriftDeg: pick(p.yawDriftDeg, epi.yawDriftDeg) ?? (hasRefinedYaw ? Number((refinedYaw - rawYaw).toFixed(3)) : 0),
    pitch: pick(p.refinedPitch, epi.refinedPitch, p.gimbalPitch, x.gimbalPitch, p.actual_pitch, p.pitch) ?? -90,
    roll: pick(p.gimbalRoll, x.gimbalRoll) ?? 0
  };
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function scale(a, k) { return [a[0] * k, a[1] * k, a[2] * k]; }
function matVec(M, v) {
  return M.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
}

module.exports = {
  gpsToLocalMeters,
  cameraBasisEnu,
  nerfstudioCameraToWorld,
  colmapWorldToCamera,
  rotationToQuaternion,
  quaternionToRotation,
  fovToFocalLength,
  classifyDjiRtkFlag,
  parseDjiDewarpData,
  resolvePhotoIntrinsics,
  resolvePhotoRtk,
  resolvePhotoPose,
  matVec
};
