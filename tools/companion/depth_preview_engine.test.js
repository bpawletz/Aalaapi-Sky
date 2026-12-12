/**
 * tools/companion/depth_preview_engine.test.js
 * Unit tests for Aalaapi Bridge Rough 3D Preview Engine (Issue #328)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const engine = require('./depth_preview_engine.js');

test('isValidMissionId accepts safe UUID/alphanumeric/bracketed IDs and rejects path traversal', () => {
  assert.equal(engine.isValidMissionId('mission_abc-123'), true);
  assert.equal(engine.isValidMissionId('mission_2026-11-16_[16-38-27]'), true);
  assert.equal(engine.isValidMissionId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(engine.isValidMissionId('../secret'), false);
  assert.equal(engine.isValidMissionId('a/b'), false);
  assert.equal(engine.isValidMissionId('a\\b'), false);
  assert.equal(engine.isValidMissionId(''), false);
  assert.equal(engine.isValidMissionId(null), false);
});

test('probeCapabilities returns graceful missing-deps payload instead of throwing', () => {
  const res = engine.probeCapabilities({
    force: true,
    pythonBins: ['python'],
    modelPath: path.join(os.tmpdir(), 'nonexistent_model_xyz.onnx'),
    spawnSyncFn: () => ({
      status: 0,
      stdout: JSON.stringify({
        pythonVersion: '3.12.4',
        numpy: true,
        cv2: true,
        onnxruntime: false,
        cuda: false,
        dml: false,
        providers: []
      })
    })
  });
  assert.equal(res.available, false);
  assert.equal(res.ready, false);
  assert.deepEqual(res.engines, []);
  assert.ok(res.missing.includes('onnxruntime'));
  assert.ok(res.hint.includes('onnxruntime'));
});

test('probeCapabilities detects CUDA and ready state when all deps and model exist', () => {
  const tmpModel = path.join(os.tmpdir(), `test_da2_${Date.now()}.onnx`);
  fs.writeFileSync(tmpModel, Buffer.from('onnx-stub'));
  try {
    const res = engine.probeCapabilities({
      force: true,
      pythonBins: ['python'],
      modelPath: tmpModel,
      spawnSyncFn: () => ({
        status: 0,
        stdout: JSON.stringify({
          pythonVersion: '3.12.4',
          numpy: true,
          cv2: true,
          onnxruntime: true,
          cuda: true,
          dml: false,
          providers: ['CUDAExecutionProvider', 'CPUExecutionProvider']
        })
      })
    });
    assert.equal(res.available, true);
    assert.equal(res.ready, true);
    assert.equal(res.gpu, true);
    assert.equal(res.cuda, true);
    assert.deepEqual(res.engines, ['depth-anything']);
    assert.equal(res.missing.length, 0);
  } finally {
    try { fs.unlinkSync(tmpModel); } catch (_) {}
  }
});

test('downloadModel rejects without explicit confirm: true', async () => {
  await assert.rejects(
    () => engine.downloadModel({ confirm: false }),
    (err) => err && err.statusCode === 400
  );
});

test('buildManifestPayload extracts XMP pose fields and evenly subsamples photos', () => {
  const photos = Array.from({ length: 40 }, (_, i) => ({
    photo_id: `IMG_${i}.jpg`,
    filename: `IMG_${i}.jpg`,
    actual_lat: 41.3215 + i * 0.00001,
    actual_lon: -88.9950,
    actual_alt_agl: 35,
    actual_pitch: -75,
    actual_yaw: 90,
    quarantined: i === 5 ? 1 : 0,
    xmp_json: JSON.stringify({ gimbalRoll: 1.5, flightYaw: 92, focalLengthMm: 6.72, sensorWidthMm: 9.6 })
  }));

  const manifest = engine.buildManifestPayload({
    missionId: 'test_mission_01',
    origin: { lat: 41.3215, lon: -88.9950, alt_msl: 200 },
    photos,
    maxPhotos: 10
  });

  assert.equal(manifest.missionId, 'test_mission_01');
  assert.equal(manifest.photos.length, 10);
  assert.equal(manifest.photos[0].gimbalRoll, 1.5);
  assert.equal(manifest.photos[0].flightYaw, 92);
  assert.equal(manifest.photos[0].focalLengthMm, 6.72);
  assert.equal(manifest.photos[0].sensorWidthMm, 9.6);
});

test('startPreviewJob rejects invalid missionId and missing model (428)', () => {
  assert.throws(
    () => engine.startPreviewJob({ missionId: '../../bad' }),
    (err) => err && err.statusCode === 400
  );

  assert.throws(
    () => engine.startPreviewJob({
      missionId: 'valid_mission_1',
      capabilitiesOverride: { available: true, modelInstalled: false, pythonCmd: 'python' }
    }),
    (err) => err && err.statusCode === 428 && err.code === 'MODEL_REQUIRED'
  );
});

test('startPreviewJob tracks mocked worker stdout JSON progress to ready state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-3dprev-'));
  const events = [];

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.from('{"type":"progress","pct":40,"stage":"Depth 4/10"}\n'));
      child.stdout.emit('data', Buffer.from('{"type":"done","points":12345,"bytes":185300,"provider":"CPUExecutionProvider"}\n'));
      child.emit('close', 0);
    });
    return child;
  };

  try {
    const initial = engine.startPreviewJob({
      missionId: 'mock_mission_99',
      dryRun: true,
      previewsDir: tmpDir,
      spawnFn: mockSpawn,
      capabilitiesOverride: { available: true, modelInstalled: true, pythonCmd: 'python' },
      onProgress: (evt) => events.push(evt)
    });
    assert.equal(initial.status, 'running');

    await new Promise(r => setTimeout(r, 40));

    const status = engine.getJobStatus('mock_mission_99', tmpDir);
    assert.equal(status.status, 'ready');
    assert.equal(status.progress, 100);
    assert.equal(status.pointCount, 12345);
    assert.equal(status.fileSizeBytes, 185300);
    assert.ok(events.some(e => e.progress === 40));
    assert.ok(events.some(e => e.status === 'ready'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('startPreviewJob forwards clamped --relief-scale to Python worker (Issue #344)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-3dprev-rs-'));
  let capturedArgs = null;

  const mockSpawn = (_cmd, args) => {
    capturedArgs = args;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.from('{"type":"done","points":100,"bytes":1600,"provider":"dry-run"}\n'));
      child.emit('close', 0);
    });
    return child;
  };

  try {
    engine.startPreviewJob({
      missionId: 'mock_mission_relief',
      dryRun: true,
      reliefScale: 1.8,
      previewsDir: tmpDir,
      spawnFn: mockSpawn,
      capabilitiesOverride: { available: true, modelInstalled: true, pythonCmd: 'python' }
    });
    await new Promise(r => setTimeout(r, 30));
    const idx = capturedArgs.indexOf('--relief-scale');
    assert.ok(idx >= 0, '--relief-scale flag must be passed to worker');
    assert.equal(capturedArgs[idx + 1], '1.8');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generate_preview.py canopy-aware ghost filter & relief calibration preserve tall trees and eliminate duplicate rooftops (Issues #344, #345)', () => {
  const { spawnSync } = require('node:child_process');
  const caps = engine.probeCapabilities({ force: true });
  const pyBin = caps.pythonCmd || 'python';
  const pyCode = [
    'import json, sys, numpy as np',
    'sys.path.insert(0, r"tools/depth-preview")',
    'import generate_preview as gp',
    // 1. Canopy-aware ghost filter: tall 12m tree column + duplicate stacked roof + flat lawn ghost + sparse sky dot
    'pts = []',
    'cols = []',
    // Background filler columns (>= 100 pts total so filter activates)
    'for i in range(120):',
    '    pts.append([10.0 + (i % 10) * 1.0, 0.05 * (i % 3), 10.0 + (i // 10) * 1.0])',
    '    cols.append([60, 120, 60])',
    // Tree column at (0.2, 0.2): 6 ground points + dense volumetric canopy spanning 3.5m..12.0m
    'for y in [0.0, 0.1, 0.05, 0.15, 0.2, 0.08, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 9.0, 9.5, 10.0, 10.5, 11.0, 11.4, 11.7, 12.0]:',
    '    pts.append([0.2, y, 0.2])',
    '    cols.append([180, 130, 50])',
    // Duplicate stacked rooftop at (1.4, 1.4) with realistic 3x3m roof neighbors + 6 thin detached ghost roof points at ~10.5m
    'for rx in [0.6, 1.4, 2.2]:',
    '    for rz in [0.6, 1.4, 2.2]:',
    '        if abs(rx - 1.4) > 0.05 or abs(rz - 1.4) > 0.05:',
    '            for y in [5.9, 6.0, 6.1]:',
    '                pts.append([rx, y, rz])',
    '                cols.append([210, 215, 220])',
    'for y in [5.8, 5.9, 5.95, 6.0, 6.02, 6.05, 6.08, 6.1, 6.12, 6.15, 6.18, 6.2, 10.3, 10.4, 10.45, 10.5, 10.55, 10.6]:',
    '    pts.append([1.4, y, 1.4])',
    '    cols.append([210, 215, 220])',
    // Flat lawn column at (3.2, 3.2): 10 ground points + 2 detached ghost points at 3.2m
    'for y in [0.0, 0.05, -0.02, 0.08, 0.03, 0.01, -0.04, 0.06, 0.02, 0.04, 3.2, 3.3]:',
    '    pts.append([3.2, y, 3.2])',
    '    cols.append([70, 140, 70])',
    // Isolated floating sky outlier wisp at (5.2, 5.2): 6 points hovering at 16.5m in empty air
    'for y in [16.2, 16.3, 16.4, 16.5, 16.6, 16.7]:',
    '    pts.append([5.2, y, 5.2])',
    '    cols.append([230, 235, 240])',
    'pts_arr = np.array(pts, dtype=np.float32)',
    'cols_arr = np.array(cols, dtype=np.uint8)',
    'f_pts, f_cols = gp.filter_height_column_ghosts(pts_arr, cols_arr)',
    'f_pts, f_cols = gp.filter_isolated_3d_floaters(f_pts, f_cols)',
    'tree_mask = (np.abs(f_pts[:, 0] - 0.2) < 0.05) & (np.abs(f_pts[:, 2] - 0.2) < 0.05)',
    'roof_mask = (np.abs(f_pts[:, 0] - 1.4) < 0.05) & (np.abs(f_pts[:, 2] - 1.4) < 0.05)',
    'lawn_mask = (np.abs(f_pts[:, 0] - 3.2) < 0.05) & (np.abs(f_pts[:, 2] - 3.2) < 0.05)',
    'sky_mask = (np.abs(f_pts[:, 0] - 5.2) < 0.05) & (np.abs(f_pts[:, 2] - 5.2) < 0.05)',
    'tree_max_y = float(f_pts[tree_mask, 1].max()) if np.any(tree_mask) else 0.0',
    'roof_max_y = float(f_pts[roof_mask, 1].max()) if np.any(roof_mask) else 0.0',
    'lawn_max_y = float(f_pts[lawn_mask, 1].max()) if np.any(lawn_mask) else 0.0',
    'sky_count = int(np.count_nonzero(sky_mask))',
    // 2. Nadir calibration: 50m AGL default, oblique-anchored 8m, relief_scale=1.5, and 80m AGL tall 45m structure (no 28m/22m cap)
    'h, w = 64, 64',
    'disp = np.full((h, w), 10.0, dtype=np.float32)',
    'disp[20:44, 20:44] = 24.0',
    'fwd, right, up = gp.camera_basis(0.0, -90.0, 0.0)',
    'fx, fy, cx, cy = gp.compute_intrinsics(w, h, hfov_deg=73.7)',
    'd_nadir = gp.calibrate_depth_to_ground_plane(disp, 50.0, fwd, right, up, fx, fy, cx, cy, max_depth=100.0, relief_scale=1.0)',
    'y_nadir = 50.0 + d_nadir * fwd[1]',
    'nadir_peak_y = float(y_nadir[24:40, 24:40].max())',
    'd_anchored = gp.calibrate_depth_to_ground_plane(disp, 50.0, fwd, right, up, fx, fy, cx, cy, max_depth=100.0, relief_scale=1.0, nadir_target_relief_h=8.0)',
    'y_anchored = 50.0 + d_anchored * fwd[1]',
    'anchored_peak_y = float(y_anchored[24:40, 24:40].max())',
    'd_scaled = gp.calibrate_depth_to_ground_plane(disp, 50.0, fwd, right, up, fx, fy, cx, cy, max_depth=100.0, relief_scale=1.5)',
    'y_scaled = 50.0 + d_scaled * fwd[1]',
    'scaled_peak_y = float(y_scaled[24:40, 24:40].max())',
    'd_tall = gp.calibrate_depth_to_ground_plane(disp, 80.0, fwd, right, up, fx, fy, cx, cy, max_depth=120.0, relief_scale=1.0, nadir_target_relief_h=45.0)',
    'y_tall = 80.0 + d_tall * fwd[1]',
    'tall_peak_y = float(y_tall[24:40, 24:40].max())',
    'print(json.dumps({"treeMaxY": tree_max_y, "roofMaxY": roof_max_y, "lawnMaxY": lawn_max_y, "skyCount": sky_count, "nadirPeakY": nadir_peak_y, "anchoredPeakY": anchored_peak_y, "scaledPeakY": scaled_peak_y, "tallPeakY": tall_peak_y}))'
  ].join('\n');

  const res = spawnSync(pyBin, ['-c', pyCode], {
    cwd: path.resolve(__dirname, '../..'),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true
  });
  assert.equal(res.status, 0, `Python verification failed: ${res.stderr}`);
  const out = JSON.parse(String(res.stdout).trim().split('\n').pop());
  assert.ok(out.treeMaxY >= 11.0, `Tall volumetric tree crown must be preserved (>=11m), got ${out.treeMaxY}`);
  assert.ok(out.roofMaxY < 7.5, `Duplicate detached roof sheet at 10.5m must be eliminated (<7.5m), got ${out.roofMaxY}`);
  assert.ok(out.lawnMaxY < 1.0, `Detached low-support lawn ghost sheet must be dropped (<1m), got ${out.lawnMaxY}`);
  assert.equal(out.skyCount, 0, `Isolated floating sky wisp must be dropped, got ${out.skyCount}`);
  assert.ok(out.nadirPeakY >= 14.0, `50m AGL nadir relief should reach ~15m, got ${out.nadirPeakY}`);
  assert.ok(out.anchoredPeakY >= 6.5 && out.anchoredPeakY <= 9.5, `Oblique-anchored nadir peak must match ~8m anchor, got ${out.anchoredPeakY}`);
  assert.ok(out.scaledPeakY > out.nadirPeakY, `relief_scale=1.5 must increase vertical peak (${out.scaledPeakY} > ${out.nadirPeakY})`);
  assert.ok(out.tallPeakY >= 40.0, `80m AGL tall 45m structure must NOT be clipped by old 28m/22m caps, got ${out.tallPeakY}`);
});
