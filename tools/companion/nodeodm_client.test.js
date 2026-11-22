const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const nodeodm = require('./nodeodm_client');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-nodeodm-test-'));
}

test('NodeODM config persists to gitignored paths and masks raw tokens from client responses', () => {
  const tmpDir = makeTempDir();
  const scratchCfg = path.join(tmpDir, 'companion_config.json');
  try {
    const safe = nodeodm.saveNodeOdmConfig(
      {
        nodeodmUrl: '192.168.1.55:3000/',
        token: 'super-secret-nodeodm-token-999',
        preset: 'full-3d-survey',
        orthophotoResolution: 1.5,
        demResolution: 2.5,
        demType: 'dsm'
      },
      { scratchConfigPath: scratchCfg, skipUserConfig: true, ignoreEnv: true }
    );

    assert.equal(safe.nodeodmUrl, 'http://192.168.1.55:3000');
    assert.equal(safe.hasToken, true);
    assert.equal(safe.maskedToken, 'sup...999');
    assert.equal(safe.token, undefined, 'Raw token must never be exposed in client-safe config');
    assert.equal(safe.preset, 'full-3d-survey');
    assert.equal(safe.demType, 'dsm');

    const full = nodeodm.getNodeOdmConfig({ scratchConfigPath: scratchCfg, userConfigPath: path.join(tmpDir, 'none.json'), ignoreEnv: true });
    assert.equal(full.token, 'super-secret-nodeodm-token-999');

    const cleared = nodeodm.saveNodeOdmConfig(
      { clearToken: true },
      { scratchConfigPath: scratchCfg, userConfigPath: path.join(tmpDir, 'none.json'), skipUserConfig: true, ignoreEnv: true }
    );
    assert.equal(cleared.hasToken, false);
    assert.equal(cleared.maskedToken, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createSyntheticGeoTiffBuffer & inspectGeoTiffHeader round-trip EPSG:4326 Float32 elevation rasters', () => {
  const buf = nodeodm.createSyntheticGeoTiffBuffer({
    width: 16,
    height: 16,
    south: 41.3205,
    west: -88.9965,
    north: 41.3225,
    east: -88.9935,
    baseElevation: 190.0,
    reliefMeters: 10.0,
    kind: 'dsm'
  });

  const meta = nodeodm.inspectGeoTiffHeader(buf);
  assert.ok(meta, 'inspectGeoTiffHeader should parse valid GeoTIFF');
  assert.equal(meta.width, 16);
  assert.equal(meta.height, 16);
  assert.equal(meta.bitsPerSample, 32);
  assert.equal(meta.sampleFormat, 3);
  assert.equal(meta.epsg, 4326);
  assert.equal(meta.isProjected, false);
  assert.ok(Array.isArray(meta.bounds) && meta.bounds.length === 2);
  assert.ok(Math.abs(meta.bounds[0][0] - 41.3205) < 1e-5);
  assert.ok(Math.abs(meta.bounds[0][1] - (-88.9965)) < 1e-5);
  assert.ok(Math.abs(meta.bounds[1][0] - 41.3225) < 1e-5);
  assert.ok(Math.abs(meta.bounds[1][1] - (-88.9935)) < 1e-5);
  assert.ok(meta.minElev >= 190.0 && meta.maxElev > meta.minElev, 'DSM should have realistic elevation range');
});

test('Live NodeODM REST workflow: probe /info, POST /task/new with gcp_list.txt & token, poll /info, download GeoTIFFs', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_live_odm_308';
  const rawDir = path.join(tmpDir, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(rawDir, 'DJI_0002.JPG'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const gcpTxt = [
    'EPSG:4326',
    '-88.99500000 41.32150000 185.000 1024.50 768.25 DJI_0001.JPG GCP-01',
    '-88.99480000 41.32170000 186.100 1200.00 840.00 DJI_0002.JPG GCP-02'
  ].join('\n') + '\n';

  let receivedToken = '';
  let receivedMultipart = '';
  let pollCount = 0;

  const sampleGeoTiff = nodeodm.createSyntheticGeoTiffBuffer({
    width: 12,
    height: 12,
    south: 41.3205,
    west: -88.9965,
    north: 41.3225,
    east: -88.9935,
    baseElevation: 188.0,
    reliefMeters: 6.0,
    kind: 'dtm'
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    receivedToken = parsed.searchParams.get('token') || '';

    if (parsed.pathname === '/info' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '2.2.0', engine: 'odm', engineVersion: '3.5.3', taskQueueCount: 0, cpuCores: 8 }));
      return;
    }

    if (parsed.pathname === '/task/new' && req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        receivedMultipart = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uuid: 'odm-task-uuid-1234' }));
      });
      return;
    }

    if (parsed.pathname === '/task/odm-task-uuid-1234/info' && req.method === 'GET') {
      pollCount++;
      const completed = pollCount >= 2;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        uuid: 'odm-task-uuid-1234',
        status: { code: completed ? 40 : 20 },
        progress: completed ? 100 : 48
      }));
      return;
    }

    if (parsed.pathname.startsWith('/task/odm-task-uuid-1234/download/') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/tiff' });
      res.end(sampleGeoTiff);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const mockUrl = `http://127.0.0.1:${port}`;

  try {
    const probe = await nodeodm.probeNodeOdmServer({ nodeodmUrl: mockUrl, token: 'tok-test-42' });
    assert.equal(probe.online, true);
    assert.equal(probe.engine, 'odm');
    assert.equal(probe.engineVersion, '3.5.3');
    assert.equal(receivedToken, 'tok-test-42');

    const progressTicks = [];
    const result = await nodeodm.submitNodeOdmTask({
      archivesRootDir: tmpDir,
      missionUuid,
      nodeodmUrl: mockUrl,
      token: 'tok-test-42',
      preset: 'survey-dsm-dtm',
      gcpListTxt: gcpTxt,
      pollIntervalMs: 50,
      photos: [
        { filename: 'DJI_0001.JPG', lat: 41.3215, lon: -88.9950, altAgl: 45 },
        { filename: 'DJI_0002.JPG', lat: 41.3217, lon: -88.9948, altAgl: 45 },
        { filename: 'DJI_0003_BLUR.JPG', lat: 41.3218, lon: -88.9947, quarantined: true }
      ]
    }, (prog) => progressTicks.push(prog));

    assert.equal(result.success, true);
    assert.equal(result.mode, 'live');
    assert.equal(result.taskUuid, 'odm-task-uuid-1234');
    assert.equal(result.photoCount, 2, 'Quarantined photo must be excluded from NodeODM upload');
    assert.equal(result.hasGcpList, true);
    assert.equal(result.gcpObservationCount, 2);
    assert.ok(receivedMultipart.includes('filename="DJI_0001.JPG"'));
    assert.ok(receivedMultipart.includes('filename="gcp_list.txt"'));
    assert.ok(!receivedMultipart.includes('DJI_0003_BLUR.JPG'));
    assert.ok(progressTicks.some(t => t.progress === 48), 'Live progress tick should be forwarded for SSE');
    assert.ok(progressTicks.some(t => t.progress === 100 && t.status === 'completed'));
    assert.ok(result.assets.orthophoto && result.assets.dsm && result.assets.dtm);
    assert.equal(result.assets.dtm.meta.width, 12);

    const cached = nodeodm.getMissionNodeOdmManifest(missionUuid, tmpDir);
    assert.ok(cached && cached.taskUuid === 'odm-task-uuid-1234');
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'dtm.tif', tmpDir));
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Deterministic simulation fallback produces valid GeoTIFFs & PNG preview when NodeODM is offline', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_sim_odm_308';
  try {
    const progressEvents = [];
    const res = await nodeodm.submitNodeOdmTask({
      archivesRootDir: tmpDir,
      missionUuid,
      simulate: true,
      simulationStepDelayMs: 5,
      photos: [
        { filename: 'DJI_0001.JPG', lat: 41.3215, lon: -88.9950, altAgl: 40 }
      ]
    }, (ev) => progressEvents.push(ev));

    assert.equal(res.success, true);
    assert.equal(res.mode, 'simulated');
    assert.ok(progressEvents.length >= 4);
    assert.ok(res.assets.orthophoto && res.assets.dsm && res.assets.dtm);
    assert.equal(res.assets.dsm.meta.epsg, 4326);
    assert.ok(res.assets.dsm.meta.maxElev > res.assets.dtm.meta.maxElev, 'DSM should reflect structure height above bare-earth DTM');
    const previewPath = nodeodm.resolveNodeOdmAssetPath(missionUuid, 'orthophoto_preview.png', tmpDir);
    assert.ok(previewPath && fs.existsSync(previewPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
