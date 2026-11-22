/**
 * tools/node-red-contrib-aalaapi/lib/nerfstudio-splat.js
 * Builds a Nerfstudio transforms.json (splatfacto / 3DGS) from Aalaapi photo records.
 *
 * Conventions (see camera-pose.js):
 *   - World frame: local ENU meters (+X East, +Y North, +Z Up) anchored at the first
 *     geotagged photo (or an explicit origin).
 *   - transform_matrix: camera-to-world, OpenGL camera axes (+X right, +Y up, +Z back),
 *     which is what Nerfstudio's dataparser expects.
 */

const path = require('node:path');
const {
  gpsToLocalMeters,
  nerfstudioCameraToWorld,
  fovToFocalLength,
  resolvePhotoIntrinsics,
  resolvePhotoRtk,
  resolvePhotoPose
} = require('./camera-pose.js');

/**
 * Backwards-compatible wrapper: (posEnu, yaw, pitch, roll) -> 4x4 camera-to-world.
 */
function eulerToNerfTransformMatrix(positionLocal, yawDeg = 0, pitchDeg = -90, rollDeg = 0) {
  return nerfstudioCameraToWorld(positionLocal, yawDeg, pitchDeg, rollDeg);
}

/**
 * Generates a Nerfstudio transforms.json object.
 *
 * @param {object} options
 * @param {Array}  options.photos            Aalaapi manifest photos or photo_records rows.
 * @param {number} [options.imageWidth=4000]
 * @param {number} [options.imageHeight=3000]
 * @param {number} [options.hfov=73.7]       Horizontal FOV in degrees.
 * @param {number} [options.vfov=53.1]       Vertical FOV in degrees.
 * @param {string} [options.imagesSubdir='images'] Path prefix for frame file_path values.
 * @param {string[]} [options.allowedSeverities] Defaults to all.
 * @param {number} [options.originLat], [options.originLon], [options.originAlt]
 */
function generateNerfstudioManifest(options = {}) {
  const photos = Array.isArray(options.photos) ? options.photos : [];
  if (photos.length === 0) {
    throw new Error('No photos provided for Nerfstudio manifest generation');
  }

  const posed = photos
    .map(p => ({ photo: p, pose: resolvePhotoPose(p) }))
    .filter(e => e.pose !== null);
  if (posed.length === 0) {
    throw new Error('No photos contain valid GPS coordinates');
  }

  const anchor = posed[0].pose;
  const originLat = options.originLat ?? anchor.lat;
  const originLon = options.originLon ?? anchor.lon;
  const originAlt = options.originAlt ?? anchor.alt;

  const defaultW = Number(options.imageWidth) || 4000;
  const defaultH = Number(options.imageHeight) || 3000;
  const defaultHfov = Number(options.hfov) || 73.7;
  const defaultVfov = Number(options.vfov) || 53.1;
  const subdir = (options.imagesSubdir || 'images').replace(/\\/g, '/').replace(/\/$/, '');
  const allowed = options.allowedSeverities || ['all'];

  const frames = [];
  const gcps = [];
  let primaryIntrinsics = null;
  let rtkFixedCount = 0;
  let rtkFloatCount = 0;
  let rtkTotalCount = 0;

  for (const { photo: p, pose } of posed) {
    const severity = p.severity || 'clean';
    if (!allowed.includes('all') && !allowed.includes(severity)) continue;

    const frameIntr = resolvePhotoIntrinsics(p, {
      imageWidth: options.imageWidth || p.width || p.xmp?.imageWidth || defaultW,
      imageHeight: options.imageHeight || p.height || p.xmp?.imageHeight || defaultH,
      hfov: defaultHfov,
      vfov: defaultVfov
    });
    if (!primaryIntrinsics) {
      primaryIntrinsics = frameIntr;
    }

    const posEnu = gpsToLocalMeters(pose.lat, pose.lon, pose.alt, originLat, originLon, originAlt);
    const fileName = p.filename || path.basename(p.rawPath || p.filePath || p.raw_path || '');

    const frame = {
      file_path: `${subdir}/${fileName}`,
      transform_matrix: nerfstudioCameraToWorld(posEnu, pose.yaw, pose.pitch, pose.roll)
    };

    // Attach per-frame intrinsic overrides when a photo's calibrated intrinsics differ from the primary camera
    const differsFromPrimary =
      Math.abs(frameIntr.fx - primaryIntrinsics.fx) > 1e-3 ||
      Math.abs(frameIntr.fy - primaryIntrinsics.fy) > 1e-3 ||
      Math.abs(frameIntr.cx - primaryIntrinsics.cx) > 1e-3 ||
      Math.abs(frameIntr.cy - primaryIntrinsics.cy) > 1e-3 ||
      frameIntr.w !== primaryIntrinsics.w ||
      frameIntr.h !== primaryIntrinsics.h;

    if (differsFromPrimary) {
      frame.w = frameIntr.w;
      frame.h = frameIntr.h;
      frame.fl_x = frameIntr.fx;
      frame.fl_y = frameIntr.fy;
      frame.cx = frameIntr.cx;
      frame.cy = frameIntr.cy;
      frame.k1 = frameIntr.k1;
      frame.k2 = frameIntr.k2;
      frame.p1 = frameIntr.p1;
      frame.p2 = frameIntr.p2;
      frame.k3 = frameIntr.k3;
    }

    const rtk = resolvePhotoRtk(p);
    if (rtk) {
      frame.rtk = rtk;
      rtkTotalCount++;
      if (rtk.rtkFlag === 50) rtkFixedCount++;
      else if (rtk.rtkFlag === 34) rtkFloatCount++;
    }

    if (Array.isArray(p.detectedTags) && p.detectedTags.length > 0) {
      // Extra per-frame key; Nerfstudio ignores unknown keys.
      frame.fiducials = p.detectedTags.map(tag => ({
        id: tag.id,
        family: tag.family,
        corners: tag.corners,
        center: tag.center,
        varianceCm: tag.matchedGcp ? tag.matchedGcp.varianceCm : null
      }));
      for (const t of p.detectedTags) {
        if (t.matchedGcp) {
          gcps.push({
            tagId: t.id,
            photoFile: fileName,
            varianceCm: t.matchedGcp.varianceCm,
            plannedLat: t.matchedGcp.plannedLat,
            plannedLon: t.matchedGcp.plannedLon
          });
        }
      }
    }

    frames.push(frame);
  }

  if (frames.length === 0) {
    throw new Error('All photos were excluded by the severity filter');
  }

  const intr = primaryIntrinsics || resolvePhotoIntrinsics(null, {
    imageWidth: defaultW,
    imageHeight: defaultH,
    hfov: defaultHfov,
    vfov: defaultVfov
  });

  return {
    camera_model: 'OPENCV',
    fl_x: intr.fx,
    fl_y: intr.fy,
    cx: intr.cx,
    cy: intr.cy,
    w: intr.w,
    h: intr.h,
    k1: intr.k1,
    k2: intr.k2,
    p1: intr.p1,
    p2: intr.p2,
    k3: intr.k3,
    // Extra top-level keys (ignored by Nerfstudio) documenting the world frame & intrinsics provenance.
    aalaapi_world_frame: 'ENU',
    aalaapi_intrinsics_source: intr.source,
    ...(rtkTotalCount > 0 ? { rtk_summary: { total: rtkTotalCount, fixed: rtkFixedCount, float: rtkFloatCount } } : {}),
    origin: { latitude: originLat, longitude: originLon, altitudeMeters: originAlt },
    gcps,
    frames
  };
}

module.exports = {
  gpsToLocalMeters,
  eulerToNerfTransformMatrix,
  fovToFocalLength,
  generateNerfstudioManifest
};
