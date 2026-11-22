const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const fiducialEngine = require('./fiducial_engine.js');

function generateSyntheticMarkerImage(outPath, dictName, markerId, canvasW = 800, canvasH = 600, markerPx = 180) {
  const pyInfo = fiducialEngine.detectPythonOpenCvAruco();
  if (!pyInfo) return false;
  const script = `
import cv2, numpy as np, sys
out_path, dict_name, marker_id, cw, ch, mpx = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
d = cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, dict_name))
marker = cv2.aruco.generateImageMarker(d, marker_id, mpx)
canvas = np.full((ch, cw), 235, dtype=np.uint8)
x0 = (cw - mpx) // 2
y0 = (ch - mpx) // 2
canvas[y0:y0+mpx, x0:x0+mpx] = marker
cv2.imwrite(out_path, canvas)
`;
  const res = spawnSync(pyInfo.cmd, ['-c', script, outPath, dictName, String(markerId), String(canvasW), String(canvasH), String(markerPx)], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  return res && res.status === 0 && fs.existsSync(outPath);
}

test('Issue #303: OpenCV ArucoDetector + cornerSubPix + solvePnP detects ArUco & AprilTag and exports WebODM gcp_list.txt', () => {
  const pyInfo = fiducialEngine.detectPythonOpenCvAruco();
  if (!pyInfo) {
    // Environment without OpenCV: verify fallback still passes
    const fb = fiducialEngine.runFiducialDetection({ forceFallback: true, photos: [], plannedGcps: [] });
    assert.equal(fb.ok, true);
    assert.equal(fb.engine, 'js-tagdetector-fallback');
    return;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi_fid_test_'));
  const missionUuid = 'mission_test_303';
  const missionDir = path.join(tmpRoot, missionUuid);
  const rawDir = path.join(missionDir, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  const img0 = path.join(rawDir, 'DJI_0001.JPG');
  const img1 = path.join(rawDir, 'DJI_0002.JPG');
  const img2 = path.join(rawDir, 'DJI_0003.JPG');
  const imgQuarantined = path.join(rawDir, 'DJI_0004_BLUR.JPG');

  assert.equal(generateSyntheticMarkerImage(img0, 'DICT_4X4_50', 0), true);
  assert.equal(generateSyntheticMarkerImage(img1, 'DICT_4X4_50', 3), true);
  assert.equal(generateSyntheticMarkerImage(img2, 'DICT_APRILTAG_36h11', 7), true);
  assert.equal(generateSyntheticMarkerImage(imgQuarantined, 'DICT_4X4_50', 0), true);

  // Synthetic rural Utica, IL default coordinates per AGENTS.md Section 8
  const plannedGcps = [
    { code: 'GCP-00', role: 'gcp', type: 'aruco_4x4', markerId: 0, lat: 41.32150, lon: -88.99500, alt: 145.2, physicalSizeMeters: 0.50 },
    { code: 'GCP-03', role: 'gcp', type: 'aruco_4x4', markerId: 3, lat: 41.32180, lon: -88.99460, alt: 145.5, physicalSizeMeters: 0.50 },
    { code: 'GCP-07', role: 'gcp', type: 'apriltag_36h11', markerId: 7, lat: 41.32120, lon: -88.99540, alt: 144.9, physicalSizeMeters: 0.60 },
  ];

  const report = fiducialEngine.runFiducialDetection({
    archivesRootDir: tmpRoot,
    missionUuid,
    plannedGcps,
    photos: [
      {
        id: 'DJI_0001.JPG',
        fileName: 'DJI_0001.JPG',
        path: img0,
        nativeWidth: 4000,
        nativeHeight: 3000,
        gsdCm: 0.85,
        dewarpData: { fx: 2820.5, fy: 2820.5, cx: 2000.0, cy: 1500.0, k1: -0.01, k2: 0.002, p1: 0, p2: 0, k3: 0, dewarpFlag: 0, source: 'dewarp_xmp' },
      },
      {
        id: 'DJI_0002.JPG',
        fileName: 'DJI_0002.JPG',
        path: img1,
        nativeWidth: 4000,
        nativeHeight: 3000,
        gsdCm: 0.85,
      },
      {
        id: 'DJI_0003.JPG',
        fileName: 'DJI_0003.JPG',
        path: img2,
        nativeWidth: 4000,
        nativeHeight: 3000,
        gsdCm: 0.85,
      },
      {
        id: 'DJI_0004_BLUR.JPG',
        fileName: 'DJI_0004_BLUR.JPG',
        path: imgQuarantined,
        nativeWidth: 4000,
        nativeHeight: 3000,
        gsdCm: 0.85,
        quarantined: true,
      },
    ],
  });

  try {
    assert.equal(report.ok, true);
    assert.equal(report.engine, 'opencv-aruco-solvepnp');
    assert.equal(report.summary.photosWithTags, 4);
    assert.equal(report.summary.uniqueGcpsMatched, 3);
    assert.equal(report.summary.webodmReady, true);
    assert.ok(report.summary.meanPnpReprojPx !== null && report.summary.meanPnpReprojPx < 2.0, `Expected low PnP RMS, got ${report.summary.meanPnpReprojPx}`);

    const p0 = report.photos[0];
    assert.equal(p0.detectedTags.length, 1);
    const t0 = p0.detectedTags[0];
    assert.equal(t0.family, 'aruco_4x4');
    assert.equal(t0.id, 0);
    assert.equal(t0.subpixelRefined, true);
    assert.equal(t0.intrinsicsSource, 'dewarp_xmp');
    assert.equal(t0.matchedGcp.code, 'GCP-00');
    assert.equal(t0.matchedGcp.matchMethod, 'id_exact');
    // Native center should be scaled from 400x300 (800x600 canvas) -> 2000x1500 (4000x3000 native)
    assert.ok(Math.abs(t0.center.x - 2000) < 20, `Expected native center.x ~2000, got ${t0.center.x}`);
    assert.ok(Math.abs(t0.center.y - 1500) < 20, `Expected native center.y ~1500, got ${t0.center.y}`);
    assert.ok(t0.pnpPose && t0.pnpPose.slantDistanceM > 0.5, 'Expected valid solvePnP slant distance');

    // WebODM gcp_list.txt must exclude quarantined photo DJI_0004_BLUR.JPG
    assert.equal(report.webodmObservationCount, 3);
    const lines = report.webodmGcpListTxt.trim().split('\n');
    assert.equal(lines[0], 'EPSG:4326');
    assert.equal(lines.length, 4);
    assert.ok(lines.some(l => l.includes('DJI_0001.JPG GCP-00') && l.startsWith('-88.99500000 41.32150000 145.200')));
    assert.ok(lines.some(l => l.includes('DJI_0002.JPG GCP-03')));
    assert.ok(lines.some(l => l.includes('DJI_0003.JPG GCP-07')));
    assert.ok(!lines.some(l => l.includes('DJI_0004_BLUR.JPG')), 'Quarantined photo must be excluded from gcp_list.txt');

    // Verify archive persistence & cached loader
    assert.ok(fs.existsSync(path.join(missionDir, 'gcp_list.txt')));
    assert.ok(fs.existsSync(path.join(missionDir, 'gcp_observations.csv')));
    assert.ok(fs.existsSync(path.join(missionDir, 'gcp_detection_manifest.json')));

    const cached = fiducialEngine.loadCachedFiducialReport(missionUuid, tmpRoot);
    assert.ok(cached && cached.ok);
    assert.ok(cached.webodmGcpListTxt.includes('DJI_0003.JPG GCP-07'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Issue #303: buildWebOdmGcpListTxt excludes checkpoints by default and supports includeCheckpoints', () => {
  const photos = [
    {
      fileName: 'DJI_0010.JPG',
      detectedTags: [
        { id: 0, center: { x: 1000.5, y: 750.25 }, matchedGcp: { code: 'GCP-01', role: 'gcp', lat: 41.3215, lon: -88.9950, alt: 100 } },
        { id: 1, center: { x: 2200.0, y: 1400.0 }, matchedGcp: { code: 'CHK-01', role: 'checkpoint', lat: 41.3216, lon: -88.9951, alt: 100.5 } },
      ],
    },
  ];
  const gcpOnly = fiducialEngine.buildWebOdmGcpListTxt(photos);
  assert.equal(gcpOnly.observationCount, 1);
  assert.ok(gcpOnly.content.includes('GCP-01'));
  assert.ok(!gcpOnly.content.includes('CHK-01'));

  const withChk = fiducialEngine.buildWebOdmGcpListTxt(photos, { includeCheckpoints: true });
  assert.equal(withChk.observationCount, 2);
  assert.ok(withChk.content.includes('CHK-01'));
});
