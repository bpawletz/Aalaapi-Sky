/**
 * tools/node-red-contrib-aalaapi/lib/colmap-prior.js
 * Generates COLMAP text-format pose priors (cameras.txt, images.txt) from Aalaapi
 * photo records.
 *
 * images.txt stores WORLD-TO-CAMERA extrinsics per COLMAP's format:
 *   IMAGE_ID QW QX QY QZ TX TY TZ CAMERA_ID NAME
 * where (QW..QZ) is the rotation R_cw and T = -R_cw * C (C = camera center).
 * Camera axes follow OpenCV: +X right, +Y down, +Z forward.
 * World frame is local ENU meters (see camera-pose.js).
 */

const path = require('node:path');
const {
  gpsToLocalMeters,
  colmapWorldToCamera,
  fovToFocalLength,
  resolvePhotoIntrinsics,
  resolvePhotoRtk,
  resolvePhotoPose
} = require('./camera-pose.js');

/**
 * Backwards-compatible helper: Euler (yaw, pitch, roll) -> COLMAP world-to-camera quaternion.
 */
function eulerToColmapQuaternion(yawDeg, pitchDeg, rollDeg) {
  return colmapWorldToCamera({ east: 0, north: 0, up: 0 }, yawDeg, pitchDeg, rollDeg).q;
}

function formatColmapCameraLine(cameraId, intr, forcedModel = null) {
  const model = forcedModel || (intr.hasDistortion ? 'OPENCV' : 'PINHOLE');
  if (model === 'OPENCV') {
    return `${cameraId} OPENCV ${intr.w} ${intr.h} ${intr.fx.toFixed(4)} ${intr.fy.toFixed(4)} ${intr.cx.toFixed(4)} ${intr.cy.toFixed(4)} ${intr.k1.toFixed(8)} ${intr.k2.toFixed(8)} ${intr.p1.toFixed(8)} ${intr.p2.toFixed(8)}`;
  }
  return `${cameraId} PINHOLE ${intr.w} ${intr.h} ${intr.fx.toFixed(4)} ${intr.fy.toFixed(4)} ${intr.cx.toFixed(4)} ${intr.cy.toFixed(4)}`;
}

function generateColmapPriors(options = {}) {
  const photos = Array.isArray(options.photos) ? options.photos : [];
  const defaultW = Number(options.imageWidth) || 4000;
  const defaultH = Number(options.imageHeight) || 3000;
  const defaultHfov = Number(options.hfov) || 73.7;
  const defaultVfov = Number(options.vfov) || 53.1;
  const forcedModel = options.cameraModel || null;

  const posed = photos
    .map(p => ({ photo: p, pose: resolvePhotoPose(p) }))
    .filter(e => e.pose !== null);

  if (posed.length === 0) {
    const fallbackIntr = resolvePhotoIntrinsics(null, {
      imageWidth: defaultW,
      imageHeight: defaultH,
      hfov: defaultHfov,
      vfov: defaultVfov
    });
    const camerasTxt = [
      '# Camera list with one line of data per camera:',
      '#   CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]',
      '# Number of cameras: 1',
      formatColmapCameraLine(1, fallbackIntr, forcedModel),
      ''
    ].join('\n');
    return { camerasTxt, imagesTxt: '', origin: null, intrinsics: fallbackIntr, rtkPriors: [] };
  }

  // Deduplicate distinct camera intrinsics across posed photos
  const cameraMap = new Map();
  const cameras = [];
  const posedWithCam = posed.map(({ photo: p, pose }) => {
    const intr = resolvePhotoIntrinsics(p, {
      imageWidth: options.imageWidth || p.width || p.xmp?.imageWidth || defaultW,
      imageHeight: options.imageHeight || p.height || p.xmp?.imageHeight || defaultH,
      hfov: defaultHfov,
      vfov: defaultVfov
    });
    const model = forcedModel || (intr.hasDistortion ? 'OPENCV' : 'PINHOLE');
    const key = [
      model, intr.w, intr.h,
      intr.fx.toFixed(4), intr.fy.toFixed(4), intr.cx.toFixed(4), intr.cy.toFixed(4),
      model === 'OPENCV' ? `${intr.k1.toFixed(8)},${intr.k2.toFixed(8)},${intr.p1.toFixed(8)},${intr.p2.toFixed(8)}` : ''
    ].join('|');
    let camId = cameraMap.get(key);
    if (!camId) {
      camId = cameras.length + 1;
      cameraMap.set(key, camId);
      cameras.push({ id: camId, model, intr });
    }
    return { photo: p, pose, camId, intr, rtk: resolvePhotoRtk(p) };
  });

  const camerasTxt = [
    '# Camera list with one line of data per camera:',
    '#   CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]',
    `# Number of cameras: ${cameras.length}`,
    ...cameras.map(c => formatColmapCameraLine(c.id, c.intr, c.model)),
    ''
  ].join('\n');

  const anchor = posedWithCam[0].pose;
  const originLat = options.originLat ?? anchor.lat;
  const originLon = options.originLon ?? anchor.lon;
  const originAlt = options.originAlt ?? anchor.alt;

  const lines = [
    '# Image list with two lines of data per image:',
    '#   IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME',
    '#   POINTS2D[] as (X, Y, POINT3D_ID)',
    `# World frame: local ENU meters, origin lat=${originLat} lon=${originLon} alt=${originAlt}`,
    `# Number of images: ${posedWithCam.length}`
  ];

  const rtkPriors = [];

  posedWithCam.forEach(({ photo: p, pose, camId, rtk }, idx) => {
    const C = gpsToLocalMeters(pose.lat, pose.lon, pose.alt, originLat, originLon, originAlt);
    const { q, t } = colmapWorldToCamera(C, pose.yaw, pose.pitch, pose.roll);
    const name = p.filename || path.basename(p.rawPath || p.filePath || p.raw_path || `IMG_${idx}.jpg`);
    lines.push(
      `${idx + 1} ${q.map(v => v.toFixed(9)).join(' ')} ${t.map(v => v.toFixed(6)).join(' ')} ${camId} ${name}`
    );
    lines.push(''); // empty POINTS2D line (priors only)
    if (rtk) {
      rtkPriors.push({
        imageId: idx + 1,
        name,
        positionEnu: [C.east, C.north, C.up],
        ...rtk
      });
    }
  });

  return {
    camerasTxt,
    imagesTxt: lines.join('\n') + '\n',
    origin: { latitude: originLat, longitude: originLon, altitudeMeters: originAlt },
    intrinsics: cameras[0]?.intr || null,
    cameras: cameras.map(c => ({ id: c.id, model: c.model, ...c.intr })),
    rtkPriors
  };
}

/**
 * Generates ready-to-execute SfM + 3DGS command pipeline recipes for GLOMAP (global SfM)
 * or COLMAP (incremental / prior-triangulated SfM) followed by Nerfstudio / gsplat training.
 */
function buildSfmCommandPipeline(options = {}) {
  const solver = (options.solver || 'glomap').toLowerCase() === 'colmap' ? 'colmap' : 'glomap';
  const targetDir = String(options.targetDir || '.').replace(/[\\/]+$/, '');
  const imagesSubdir = String(options.imagesSubdir || 'photos/raw').replace(/^[\\/]+|[\\/]+$/g, '');
  const priorsSubdir = String(options.priorsSubdir || 'colmap_priors').replace(/^[\\/]+|[\\/]+$/g, '');
  const matcher = (options.matcher || 'spatial').toLowerCase(); // 'spatial' | 'sequential' | 'exhaustive'
  const trainer = (options.trainer || 'nerfstudio').toLowerCase(); // 'nerfstudio' | 'gsplat'
  const hasRtkPriors = Boolean(options.hasRtkPriors);
  const maxDistance = Number(options.spatialMaxDistance) || 75;
  const maxEpipolarError = Number(options.maxEpipolarError) || 4.0;
  const minTrackViews = Number(options.minTrackViews) || 3;
  const singleCamera = options.singleCamera !== false ? 1 : 0;

  const dbPath = `${targetDir}/database.db`;
  const imagePath = `${targetDir}/${imagesSubdir}`;
  const priorsPath = `${targetDir}/${priorsSubdir}`;
  const sparsePath = `${targetDir}/sparse`;

  const featureExtractorCmd = [
    'colmap feature_extractor',
    `--database_path "${dbPath}"`,
    `--image_path "${imagePath}"`,
    `--ImageReader.single_camera ${singleCamera}`,
    '--SiftExtraction.use_gpu 1'
  ].join(' ');

  let matcherCmd;
  if (matcher === 'exhaustive') {
    matcherCmd = `colmap exhaustive_matcher --database_path "${dbPath}" --SiftMatching.use_gpu 1`;
  } else if (matcher === 'sequential') {
    matcherCmd = `colmap sequential_matcher --database_path "${dbPath}" --SequentialMatching.overlap 12 --SequentialMatching.loop_detection 1`;
  } else {
    matcherCmd = `colmap spatial_matcher --database_path "${dbPath}" --SpatialMatching.max_distance ${maxDistance} --SpatialMatching.ignore_z 0`;
  }

  let mapperCmd;
  if (solver === 'glomap') {
    mapperCmd = [
      'glomap mapper',
      `--database_path "${dbPath}"`,
      `--image_path "${imagePath}"`,
      `--output_path "${sparsePath}"`,
      `--RelPoseEstimation.max_epipolar_error ${maxEpipolarError}`,
      `--TrackEstablishment.min_num_view_per_track ${minTrackViews}`,
      '--BundleAdjustment.optimize_intrinsics 1',
      '--BundleAdjustment.optimize_principal_point 0'
    ].join(' ');
  } else {
    mapperCmd = [
      'colmap point_triangulator',
      `--database_path "${dbPath}"`,
      `--image_path "${imagePath}"`,
      `--input_path "${priorsPath}"`,
      `--output_path "${sparsePath}/0"`
    ].join(' ');
  }

  const splatTrainCmd = trainer === 'gsplat'
    ? `python examples/simple_trainer.py default --data_dir "${targetDir}" --result_dir "${targetDir}/gsplat_out" --data_factor 1`
    : `ns-train splatfacto --data "${targetDir}" --pipeline.model.cull-alpha-thresh 0.01`;

  const bashScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# Aalaapi Sky - Automated ${solver.toUpperCase()} Global SfM + ${trainer} 3DGS Pipeline`,
    `mkdir -p "${sparsePath}/0"`,
    featureExtractorCmd,
    matcherCmd,
    solver === 'glomap'
      ? `if command -v glomap >/dev/null 2>&1; then\n  ${mapperCmd}\nelse\n  echo "[WARN] glomap not found on PATH; falling back to colmap mapper"\n  colmap mapper --database_path "${dbPath}" --image_path "${imagePath}" --output_path "${sparsePath}"\nfi`
      : mapperCmd,
    splatTrainCmd,
    ''
  ].join('\n');

  return {
    solver,
    matcher,
    trainer,
    hasRtkPriors,
    databasePath: dbPath,
    imagePath,
    priorsPath,
    sparsePath,
    commands: [featureExtractorCmd, matcherCmd, mapperCmd, splatTrainCmd],
    featureExtractorCmd,
    matcherCmd,
    mapperCmd,
    splatTrainCmd,
    shellCommand: `${featureExtractorCmd} && ${matcherCmd} && ${mapperCmd}`,
    bashScript
  };
}

module.exports = {
  eulerToColmapQuaternion,
  generateColmapPriors,
  buildSfmCommandPipeline
};
