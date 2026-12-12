const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  injectGpanoXmpMetadata,
  extractGpanoXmpMetadata,
  computeOrthomosaicGeoBounds,
  runJsFallbackStitch,
  runStitchJob
} = require('./stitcher_engine.js');

test('GPano XMP Injection and Extraction Round-Trip', () => {
  // Minimal valid JPEG header (SOI + SOF0 + EOI)
  const dummyJpeg = Buffer.from([
    0xFF, 0xD8,             // SOI
    0xFF, 0xE0, 0x00, 0x10, // APP0
    0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00,
    0xFF, 0xD9              // EOI
  ]);

  const withXmp = injectGpanoXmpMetadata(dummyJpeg, {
    width: 4096,
    height: 2048,
    heading: 145.5
  });

  assert.ok(withXmp.length > dummyJpeg.length, 'Injected buffer should be larger');
  assert.strictEqual(withXmp[0], 0xFF, 'Should preserve JPEG SOI marker byte 0');
  assert.strictEqual(withXmp[1], 0xD8, 'Should preserve JPEG SOI marker byte 1');
  assert.strictEqual(withXmp[2], 0xFF, 'Should inject APP1 marker');
  assert.strictEqual(withXmp[3], 0xE1, 'Should inject APP1 marker');

  const parsed = extractGpanoXmpMetadata(withXmp);
  assert.ok(parsed, 'Parsed GPano metadata should be non-null');
  assert.strictEqual(parsed.isPano, true);
  assert.strictEqual(parsed.projectionType, 'equirectangular');
  assert.strictEqual(parsed.usePanoramaViewer, true);
  assert.strictEqual(parsed.fullPanoWidth, 4096);
  assert.strictEqual(parsed.fullPanoHeight, 2048);
  assert.strictEqual(parsed.heading, 145.5);
});

test('Geographic Bounds Calculation for 2D Orthomosaic Preview', () => {
  const photos = [
    { lat: 41.3210, lon: -88.9950, altAgl: 30.0 },
    { lat: 41.3220, lon: -88.9940, altAgl: 35.0 },
    { lat: 41.3205, lon: -88.9960, altAgl: 25.0 }
  ];

  const bounds = computeOrthomosaicGeoBounds(photos);
  assert.ok(Array.isArray(bounds), 'Bounds should be array');
  assert.strictEqual(bounds.length, 2, 'Bounds should have [[south, west], [north, east]]');

  const [sw, ne] = bounds;
  assert.ok(sw[0] < ne[0], 'South lat must be less than North lat');
  assert.ok(sw[1] < ne[1], 'West lon must be less than East lon');
  assert.ok(sw[0] < 41.3205, 'South lat should have buffer');
  assert.ok(ne[0] > 41.3220, 'North lat should have buffer');
});

test('Field Stitcher Engine SCANS and PANORAMA Execution', async () => {
  const missionUuid = `test_stitch_${Date.now()}`;
  const photos = [
    { id: 'P01', lat: 41.3215, lon: -88.9950, altAgl: 30, yaw: 0, pitch: -90 },
    { id: 'P02', lat: 41.3218, lon: -88.9948, altAgl: 30, yaw: 0, pitch: -90 }
  ];

  // Test 2D Scans Mode
  const scansRes = await runStitchJob({
    missionUuid,
    mode: 'scans',
    photos
  });

  assert.strictEqual(scansRes.success, true);
  assert.strictEqual(scansRes.mode, 'scans');
  assert.ok(scansRes.bounds, 'Scans result must include geographic bounds');
  assert.ok(scansRes.previewUrl, 'Scans result must include previewUrl');
  assert.strictEqual(scansRes.previewUrl, scansRes.imageUrl, 'previewUrl must equal imageUrl');
  assert.ok(scansRes.boundsObj, 'boundsObj normalized shape must be present');
  assert.strictEqual(typeof scansRes.boundsObj.south, 'number');
  assert.ok(scansRes.coveragePercent >= 0, 'Coverage percent should be computed');
  assert.ok(fs.existsSync(scansRes.outputPath), 'Output orthomosaic file should exist');

  // Test 360 Panorama Mode
  const panoPhotos = [
    { id: 'PANO_01', yaw: 0, pitch: 0, isPhotoSphere: true },
    { id: 'PANO_02', yaw: 90, pitch: 0, isPhotoSphere: true },
    { id: 'PANO_03', yaw: 180, pitch: 0, isPhotoSphere: true },
    { id: 'PANO_04', yaw: 270, pitch: 0, isPhotoSphere: true }
  ];

  const panoRes = await runStitchJob({
    missionUuid,
    mode: 'panorama',
    photos: panoPhotos
  });

  assert.strictEqual(panoRes.success, true);
  assert.strictEqual(panoRes.mode, 'panorama');
  assert.strictEqual(panoRes.projection, 'equirectangular');
  assert.strictEqual(panoRes.hasGpanoXmp, true);
  assert.ok(panoRes.previewUrl, 'Panorama result must include previewUrl');
  assert.strictEqual(panoRes.previewUrl, panoRes.imageUrl, 'previewUrl must equal imageUrl');
  assert.ok(fs.existsSync(panoRes.outputPath), 'Output photosphere file should exist');

  const panoBuf = fs.readFileSync(panoRes.outputPath);
  const gpanoMeta = extractGpanoXmpMetadata(panoBuf);
  assert.ok(gpanoMeta, 'Stitched panorama output must contain GPano metadata');
  assert.strictEqual(gpanoMeta.isPano, true);

  // Clean up test files
  const testDir = path.resolve(__dirname, '../../scratch/mission_archives', missionUuid);
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch (_) {}
});

test('JS Fallback Panorama emits a valid decodable 2:1 JPEG with SOI, EOI, and GPano XMP (Issue #329)', () => {
  const tmpFile = path.join(os.tmpdir(), `fallback_pano_test_${Date.now()}.jpg`);
  try {
    const res = runJsFallbackStitch({ photos: [{ id: 'P1' }, { id: 'P2' }] }, tmpFile, 'panorama');
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.mode, 'panorama');
    assert.strictEqual(res.method, 'javascript_fallback_pano');
    assert.strictEqual(res.aspectRatio, 2.0);
    assert.ok(fs.existsSync(tmpFile), 'Fallback panorama JPEG must be written to disk');

    const buf = fs.readFileSync(tmpFile);
    assert.strictEqual(buf[0], 0xFF, 'JPEG must start with SOI 0xFF');
    assert.strictEqual(buf[1], 0xD8, 'JPEG must start with SOI 0xD8');
    assert.strictEqual(buf[buf.length - 2], 0xFF, 'JPEG must end with EOI 0xFF');
    assert.strictEqual(buf[buf.length - 1], 0xD9, 'JPEG must end with EOI 0xD9');
    assert.ok(buf.length > 500, 'Fallback JPEG must contain valid encoded image scan data');

    const gpano = extractGpanoXmpMetadata(buf);
    assert.ok(gpano, 'Fallback JPEG must contain valid GPano XMP metadata');
    assert.strictEqual(gpano.projectionType, 'equirectangular');
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
  }
});

test('Multi-ring 37-photo telemetry 360° Photo Sphere uses fast spherical projection without timeout (Issue #330)', async () => {
  const missionUuid = `test_sphere37_${Date.now()}`;
  const photos = [];
  for (const pitch of [-15, -45, -75]) {
    for (let i = 0; i < 12; i++) {
      photos.push({ id: `R${pitch}_${i}`, actual: { gimbalPitch: pitch, heading: i * 30 - 180 }, isPhotoSphere: true });
    }
  }
  photos.push({ id: 'NADIR', actual: { gimbalPitch: -90, heading: 0 }, isPhotoSphere: true });

  const t0 = Date.now();
  const res = await runStitchJob({ missionUuid, mode: 'panorama', photos });
  const elapsed = Date.now() - t0;

  assert.strictEqual(res.success, true);
  assert.strictEqual(res.mode, 'panorama');
  assert.strictEqual(res.photoCount, 37);
  assert.strictEqual(res.projection, 'equirectangular');
  assert.strictEqual(res.hasGpanoXmp, true);
  assert.ok(elapsed < 30000, `37-photo spherical projection should complete rapidly, took ${elapsed}ms`);
  assert.ok(fs.existsSync(res.outputPath), 'Output photosphere JPEG must exist');

  const testDir = path.resolve(__dirname, '../../scratch/mission_archives', missionUuid);
  try { fs.rmSync(testDir, { recursive: true, force: true }); } catch (_) {}
});

test('stitcher_worker.py prioritizes embedded DJI XMP GimbalYawDegree over FlightYawDegree (Issue #331)', () => {
  const { spawnSync } = require('node:child_process');
  const tmpJpg = path.join(os.tmpdir(), `xmp_pose_test_${Date.now()}.jpg`);
  try {
    const fakeJpegWithXmp = Buffer.from(
      '\xff\xd8\xff\xe1<x:xmpmeta><rdf:Description drone-dji:GimbalYawDegree="-68.20" drone-dji:GimbalPitchDegree="-15.00" drone-dji:GimbalRollDegree="+0.20" drone-dji:FlightYawDegree="+23.90"/></x:xmpmeta>\xff\xd9',
      'latin1'
    );
    fs.writeFileSync(tmpJpg, fakeJpegWithXmp);
    const pyScript = `import sys, json; sys.path.insert(0, ${JSON.stringify(__dirname)}); import stitcher_worker as sw; y, p, r, ok = sw._extract_photo_pose({"rawPath": ${JSON.stringify(tmpJpg)}, "actual": {"heading": 23.9, "gimbalPitch": -15.0}}); print(json.dumps({"yaw": y, "pitch": p, "roll": r, "ok": ok}))`;
    const proc = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', pyScript], { encoding: 'utf8' });
    assert.strictEqual(proc.status, 0, `Python pose check failed: ${proc.stderr}`);
    const parsed = JSON.parse(proc.stdout.trim());
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.yaw, -68.2, 'Must prefer GimbalYawDegree (-68.2) over FlightYawDegree (+23.9)');
    assert.strictEqual(parsed.pitch, -15.0);
    assert.strictEqual(parsed.roll, 0.2);
  } finally {
    try { if (fs.existsSync(tmpJpg)) fs.unlinkSync(tmpJpg); } catch (_) {}
  }
});
