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

test('Issue #347: Live NodeODM 3-step chunked upload (/task/new/init -> /upload/:uuid -> /commit/:uuid) streams batches without ENOBUFS', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_chunked_odm_347';
  const rawDir = path.join(tmpDir, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  const photos = [];
  const filePayload = Buffer.alloc(128 * 1024, 0xab); // 128 KB per photo (> 64 KB chunk size)
  for (let i = 1; i <= 7; i++) {
    const fn = `DJI_${String(i).padStart(4, '0')}.JPG`;
    fs.writeFileSync(path.join(rawDir, fn), filePayload);
    photos.push({ filename: fn, lat: 41.3215 + i * 0.0001, lon: -88.9950, altAgl: 45 });
  }

  let initCalled = 0;
  let uploadCalls = 0;
  let commitCalled = 0;
  const uploadedFilenames = [];

  const sampleGeoTiff = nodeodm.createSyntheticGeoTiffBuffer({
    width: 8,
    height: 8,
    south: 41.3205,
    west: -88.9965,
    north: 41.3225,
    east: -88.9935,
    baseElevation: 185.0,
    reliefMeters: 5.0,
    kind: 'dtm'
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');

    if (parsed.pathname === '/task/new/init' && req.method === 'POST') {
      initCalled++;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uuid: 'chunked-task-347' }));
      });
      return;
    }

    if (parsed.pathname === '/task/new/upload/chunked-task-347' && req.method === 'POST') {
      uploadCalls++;
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('latin1');
        const matches = [...bodyStr.matchAll(/filename="([^"]+)"/g)];
        matches.forEach(m => uploadedFilenames.push(m[1]));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      });
      return;
    }

    if (parsed.pathname === '/task/new/commit/chunked-task-347' && req.method === 'POST') {
      commitCalled++;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uuid: 'chunked-task-347' }));
      });
      return;
    }

    if (parsed.pathname === '/task/chunked-task-347/info' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uuid: 'chunked-task-347', status: { code: 40 }, progress: 100 }));
      return;
    }

    if (parsed.pathname.startsWith('/task/chunked-task-347/download/') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/tiff' });
      res.end(sampleGeoTiff);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const progressTicks = [];
    const result = await nodeodm.submitNodeOdmTask({
      archivesRootDir: tmpDir,
      missionUuid,
      nodeodmUrl: mockUrl,
      uploadBatchFiles: 3,
      pollIntervalMs: 50,
      photos
    }, (prog) => progressTicks.push(prog));

    assert.equal(result.success, true);
    assert.equal(result.mode, 'live');
    assert.equal(result.taskUuid, 'chunked-task-347');
    assert.equal(initCalled, 1, '/task/new/init should be called once');
    assert.equal(uploadCalls, 3, '7 photos with batch size 3 should upload in 3 batches');
    assert.equal(commitCalled, 1, '/task/new/commit/:uuid should be called once');
    assert.equal(uploadedFilenames.length, 7);
    assert.ok(progressTicks.some(t => /Uploading files/.test(t.stage)), 'Progress ticks should report batch upload progress');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #347: Live NodeODM server error surfaces failure instead of silently falling back to Local Fallback', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_err_odm_347';
  const rawDir = path.join(tmpDir, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/task/new/init' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid authentication token' }));
      });
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const result = await nodeodm.submitNodeOdmTask({
      archivesRootDir: tmpDir,
      missionUuid,
      nodeodmUrl: mockUrl,
      photos: [{ filename: 'DJI_0001.JPG', lat: 41.3215, lon: -88.9950, altAgl: 45 }]
    });

    assert.equal(result.success, false, 'Live HTTP 401 must not silently report success via Local Fallback');
    assert.equal(result.mode, 'live');
    assert.match(result.error, /Invalid authentication token/);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #348: Transient socket hang up during /task/:uuid/info polling retries cleanly and completes job', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_poll_retry_348';
  const rawDir = path.join(tmpDir, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  let infoAttempts = 0;
  const sampleGeoTiff = nodeodm.createSyntheticGeoTiffBuffer({
    width: 8,
    height: 8,
    south: 41.3205,
    west: -88.9965,
    north: 41.3225,
    east: -88.9935,
    baseElevation: 185.0,
    reliefMeters: 5.0,
    kind: 'dtm'
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');

    if (parsed.pathname === '/task/new/init' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uuid: 'retry-task-348' }));
      });
      return;
    }

    if (parsed.pathname === '/task/new/upload/retry-task-348' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      });
      return;
    }

    if (parsed.pathname === '/task/new/commit/retry-task-348' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uuid: 'retry-task-348' }));
      });
      return;
    }

    if (parsed.pathname === '/task/retry-task-348/info' && req.method === 'GET') {
      infoAttempts++;
      if (infoAttempts <= 2) {
        // Simulate busy NodeODM dropping the socket ("socket hang up")
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uuid: 'retry-task-348', status: { code: 40 }, progress: 100 }));
      return;
    }

    if (parsed.pathname.startsWith('/task/retry-task-348/download/') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/tiff' });
      res.end(sampleGeoTiff);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mockUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const progressTicks = [];
    const result = await nodeodm.submitNodeOdmTask({
      archivesRootDir: tmpDir,
      missionUuid,
      nodeodmUrl: mockUrl,
      pollIntervalMs: 50,
      maxConsecutivePollErrors: 5,
      photos: [{ filename: 'DJI_0001.JPG', lat: 41.3215, lon: -88.9950, altAgl: 45 }]
    }, (prog) => progressTicks.push(prog));

    assert.equal(result.success, true, 'Job should survive transient socket hang up errors during polling');
    assert.equal(result.mode, 'live');
    assert.equal(infoAttempts, 3, 'Poller should retry after 2 dropped sockets and succeed on 3rd');
    assert.ok(progressTicks.some(t => /retrying status/.test(t.stage)), 'Progress ticks should report transient retry status');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #349: applyLowMemoryTuning caps max-concurrency and resize-to on low-RAM NodeODM containers and preserves fast-ortho preset', () => {
  const baseOpts = nodeodm.buildNodeOdmOptionsArray({ preset: 'fast-ortho' });
  const optMap = new Map(baseOpts.map(o => [o.name, o.value]));
  assert.equal(optMap.get('fast-orthophoto'), true);
  assert.equal(optMap.get('dtm'), false);
  assert.equal(optMap.get('orthophoto-resolution'), 3.0);
  assert.equal(optMap.get('dem-resolution'), 5.0);

  // Low-RAM container: ~7.4 GB total, ~5.7 GB available, 16 CPU cores
  const lowRam = nodeodm.applyLowMemoryTuning(baseOpts, {
    totalMemory: 7929204736,
    availableMemory: 6138470400,
    cpuCores: 16
  });
  assert.equal(lowRam.tuned, true);
  const tunedMap = new Map(lowRam.options.map(o => [o.name, o.value]));
  assert.equal(tunedMap.get('max-concurrency'), 2, '5.7 GB free RAM on 16 cores should cap max-concurrency to 2');
  assert.equal(tunedMap.get('resize-to'), 2048, 'Low-RAM container should set resize-to=2048');
  assert.match(lowRam.summary, /Low-RAM auto-tune/);

  // High-RAM container (32 GB free, 16 cores): no throttling needed
  const highRam = nodeodm.applyLowMemoryTuning(baseOpts, {
    totalMemory: 34359738368,
    availableMemory: 30064771072,
    cpuCores: 16
  });
  assert.equal(highRam.tuned, false);
});

test('Issue #350: Live NodeODM Invalid asset JSON falls back to all.zip extraction, background job runner, and WebODM (:8000) import', async () => {
  const { execFileSync } = require('node:child_process');
  const tmpDir = makeTempDir();
  const scratchCfg = path.join(tmpDir, 'companion_config.json');
  const missionUuid = 'mission_webodm_350';
  const rawDir = path.join(tmpDir, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, 'DJI_0001.JPG'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  // Build a real ZIP containing odm_orthophoto/odm_orthophoto.tif and odm_dem/dsm.tif
  const sampleOrtho = nodeodm.createSyntheticGeoTiffBuffer({
    width: 8, height: 8, south: 41.3205, west: -88.9965, north: 41.3225, east: -88.9935, kind: 'ortho'
  });
  const sampleDsm = nodeodm.createSyntheticGeoTiffBuffer({
    width: 8, height: 8, south: 41.3205, west: -88.9965, north: 41.3225, east: -88.9935, kind: 'dsm'
  });
  const orthoTmp = path.join(tmpDir, 'odm_orthophoto.tif');
  const dsmTmp = path.join(tmpDir, 'dsm.tif');
  const zipTmp = path.join(tmpDir, 'mock_all.zip');
  fs.writeFileSync(orthoTmp, sampleOrtho);
  fs.writeFileSync(dsmTmp, sampleDsm);
  const pyBin = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(pyBin, ['-c', 'import sys, zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.write(sys.argv[2],"odm_orthophoto/odm_orthophoto.tif"); z.write(sys.argv[3],"odm_dem/dsm.tif"); z.close()', zipTmp, orthoTmp, dsmTmp]);
  const mockZipBuf = fs.readFileSync(zipTmp);

  // Mock NodeODM (:3000) returning {"error":"Invalid asset"} on direct .tif and real all.zip
  const nodeOdmServer = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '2.4.0', engine: 'odx', engineVersion: '3.8.7', cpuCores: 8, totalMemory: 34359738368, availableMemory: 30064771072 }));
      return;
    }
    if (parsed.pathname === '/task/new/init') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uuid: 'odx-task-350' }));
      });
      return;
    }
    if (parsed.pathname === '/task/new/upload/odx-task-350' || parsed.pathname === '/task/new/commit/odx-task-350') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, uuid: 'odx-task-350' }));
      });
      return;
    }
    if (parsed.pathname === '/task/odx-task-350/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uuid: 'odx-task-350', status: { code: 40 }, progress: 100 }));
      return;
    }
    if (parsed.pathname === '/task/odx-task-350/output') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(['[INFO] Running opensfm', '[INFO] Finished orthophoto']));
      return;
    }
    if (parsed.pathname === '/task/odx-task-350/download/all.zip') {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      res.end(mockZipBuf);
      return;
    }
    if (parsed.pathname.startsWith('/task/odx-task-350/download/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid asset' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  // Mock WebODM (:8000) server
  let importedZipReceived = false;
  const webOdmServer = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/api/token-auth/' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token: 'jwt-webodm-secret-350' }));
      });
      return;
    }
    if (parsed.pathname === '/api/projects/' && req.method === 'GET') {
      assert.equal(req.headers.authorization, 'JWT jwt-webodm-secret-350');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 7, name: 'Aalaapi Sky Missions', tasks: [] }]));
      return;
    }
    if (parsed.pathname === '/api/projects/7/tasks/import/' && req.method === 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Method "POST" not allowed.' }));
      return;
    }
    if (parsed.pathname === '/api/projects/7/tasks/import' && req.method === 'POST') {
      assert.equal(req.headers.authorization, 'JWT jwt-webodm-secret-350');
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const str = Buffer.concat(chunks).toString('latin1');
        importedZipReceived = str.includes('filename="all.zip"');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'webodm-imported-task-99' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => nodeOdmServer.listen(0, '127.0.0.1', r));
  await new Promise(r => webOdmServer.listen(0, '127.0.0.1', r));
  const nodeOdmUrl = `http://127.0.0.1:${nodeOdmServer.address().port}`;
  const webOdmUrl = `http://127.0.0.1:${webOdmServer.address().port}`;
  const cfgOpts = { scratchConfigPath: scratchCfg, userConfigPath: path.join(tmpDir, 'none.json'), skipUserConfig: true, ignoreEnv: true };

  try {
    // 1. Authenticate against WebODM (:8000) & verify token is masked
    const authRes = await nodeodm.authenticateWebOdm({ webodmUrl: webOdmUrl, username: 'pilot', password: 'pw' }, cfgOpts);
    assert.equal(authRes.success, true);
    assert.equal(authRes.config.hasWebOdmToken, true);
    assert.equal(authRes.config.webodmToken, undefined, 'Raw WebODM token must never leak to browser');
    assert.equal(authRes.projects.length, 1);
    assert.equal(authRes.projects[0].id, 7);

    // 2. Run live NodeODM task via background runner & verify all.zip extraction
    const completedResult = await new Promise((resolve, reject) => {
      const initial = nodeodm.startNodeOdmTaskBackground(
        {
          archivesRootDir: tmpDir,
          missionUuid,
          nodeodmUrl: nodeOdmUrl,
          pollIntervalMs: 50,
          photos: [{ filename: 'DJI_0001.JPG', lat: 41.3215, lon: -88.9950, altAgl: 45 }]
        },
        null,
        resolve,
        reject
      );
      assert.equal(initial.status, 'queued');
    });

    assert.equal(completedResult.success, true);
    assert.equal(completedResult.mode, 'live');
    assert.ok(completedResult.assets.allZip, 'all.zip should be persisted in manifest');
    assert.ok(completedResult.assets.orthophoto && completedResult.assets.orthophoto.meta.width === 8, 'orthophoto.tif should be extracted from all.zip');
    assert.ok(completedResult.assets.dsm && completedResult.assets.dsm.meta.width === 8, 'dsm.tif should be extracted from all.zip');

    // 3. Fetch live console output
    const outLog = await nodeodm.getNodeOdmTaskOutput({ nodeodmUrl: nodeOdmUrl, taskUuid: 'odx-task-350' });
    assert.equal(outLog.success, true);
    assert.equal(outLog.lines.length, 2);

    // 4. Import finished all.zip into WebODM (:8000)
    const imp = await nodeodm.importTaskToWebOdm({ missionUuid, taskUuid: 'odx-task-350', archivesRootDir: tmpDir }, cfgOpts);
    assert.equal(imp.success, true);
    assert.equal(importedZipReceived, true);
    assert.equal(imp.webodm.projectId, 7);
    assert.equal(imp.webodm.taskId, 'webodm-imported-task-99');
    assert.ok(imp.webodm.url.includes('project_task_open=webodm-imported-task-99'));
  } finally {
    nodeOdmServer.close();
    webOdmServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #351: ultra-1cm-ortho preset, low-RAM dense max-concurrency=1, zero-reupload /task/restart, and /task/remove cleanup', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_restart_351';
  const rawDir = path.join(tmpDir, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  // Verify ultra-1cm-ortho preset & low-RAM dense concurrency=1
  const ultraOpts = nodeodm.buildNodeOdmOptionsArray({ preset: 'ultra-1cm-ortho' });
  const ultraMap = new Map(ultraOpts.map(o => [o.name, o.value]));
  assert.equal(ultraMap.get('orthophoto-resolution'), 1.0);
  assert.equal(ultraMap.get('dem-resolution'), 2.0);
  assert.equal(ultraMap.get('use-3dmesh'), true);

  const lowRamDense = nodeodm.applyLowMemoryTuning(ultraOpts, {
    totalMemory: 7929204736,
    availableMemory: 6138470400,
    cpuCores: 16
  });
  const denseMap = new Map(lowRamDense.options.map(o => [o.name, o.value]));
  assert.equal(denseMap.get('max-concurrency'), 1, 'Full dense 1cm preset under 8 GB free RAM should cap max-concurrency to 1');

  let restartPayload = null;
  let uploadCalls = 0;
  let removeUuid = null;
  const sampleGeoTiff = nodeodm.createSyntheticGeoTiffBuffer({
    width: 8, height: 8, south: 41.3205, west: -88.9965, north: 41.3225, east: -88.9935, kind: 'ortho'
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '2.4.0', engine: 'odx', engineVersion: '3.8.7', cpuCores: 16, totalMemory: 7929204736, availableMemory: 6138470400 }));
      return;
    }
    if (parsed.pathname.startsWith('/task/new')) {
      uploadCalls++;
      res.writeHead(500);
      res.end('Should not re-upload on restart');
      return;
    }
    if (parsed.pathname === '/task/restart' && req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        restartPayload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      });
      return;
    }
    if (parsed.pathname === '/task/existing-uuid-351/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ uuid: 'existing-uuid-351', status: { code: 40 }, progress: 100 }));
      return;
    }
    if (parsed.pathname.startsWith('/task/existing-uuid-351/download/')) {
      res.writeHead(200, { 'Content-Type': 'image/tiff' });
      res.end(sampleGeoTiff);
      return;
    }
    if (parsed.pathname === '/task/remove' && req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const parsedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        removeUuid = parsedBody.uuid;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      });
      return;
    }
    if (parsed.pathname === '/task/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ uuid: 'existing-uuid-351' }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const mockUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const listed = await nodeodm.listNodeOdmTasks({ nodeodmUrl: mockUrl });
    assert.equal(listed.success, true);
    assert.equal(listed.tasks.length, 1);

    const restarted = await nodeodm.restartNodeOdmTask({
      archivesRootDir: tmpDir,
      missionUuid,
      taskUuid: 'existing-uuid-351',
      nodeodmUrl: mockUrl,
      preset: 'ultra-1cm-ortho',
      autoCleanNodeOdm: true,
      pollIntervalMs: 50
    });

    assert.equal(restarted.success, true);
    assert.equal(restarted.mode, 'live');
    assert.equal(uploadCalls, 0, 'Reprocess must NOT re-upload photos');
    assert.equal(restartPayload.uuid, 'existing-uuid-351');
    const sentMap = new Map(restartPayload.options.map(o => [o.name, o.value]));
    assert.equal(sentMap.get('orthophoto-resolution'), 1.0);
    assert.equal(sentMap.get('max-concurrency'), 1);
    assert.equal(removeUuid, 'existing-uuid-351', 'autoCleanNodeOdm should remove task from NodeODM after download');
    assert.equal(restarted.nodeodmCleaned, true);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #352: Expired WebODM JWT returns authRequired: true instead of Failed to create project', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_expired_jwt_352';
  const nodeodmDir = path.join(tmpDir, missionUuid, 'nodeodm');
  fs.mkdirSync(nodeodmDir, { recursive: true });
  fs.writeFileSync(path.join(nodeodmDir, 'all.zip'), Buffer.alloc(128, 0x50));

  const expiredServer = http.createServer((req, res) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Signature has expired.' }));
  });
  await new Promise(r => expiredServer.listen(0, '127.0.0.1', r));
  const expiredUrl = `http://127.0.0.1:${expiredServer.address().port}`;

  try {
    const imp = await nodeodm.importTaskToWebOdm({
      missionUuid,
      archivesRootDir: tmpDir,
      webodmUrl: expiredUrl,
      webodmToken: 'expired-jwt-token'
    });
    assert.equal(imp.success, false);
    assert.equal(imp.authRequired, true, 'Expired JWT must return authRequired: true so UI opens login drawer');
  } finally {
    expiredServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #353: buildNodeOdmTaskName formats Flight # / mission name with build preset type', () => {
  const name1 = nodeodm.buildNodeOdmTaskName({
    flightName: '🛸 Flight 60 — 2026-11-16 16:38:27 (2885 KB) • 📸 72 photos',
    preset: 'ultra-1cm-ortho'
  });
  assert.equal(name1, 'Flight 60 — 2026-11-16 16:38:27 — Ultra-Res 1cm Ortho + 3D GLB + DEM (1.0cm)');

  const name2 = nodeodm.buildNodeOdmTaskName({
    flightName: 'Oak Ridge Roof Inspection',
    preset: 'fast-ortho'
  });
  assert.equal(name2, 'Oak Ridge Roof Inspection — Fast Orthomosaic + DSM (3cm COG)');

  const name3 = nodeodm.buildNodeOdmTaskName({
    taskName: 'Flight 60 — Fast Orthomosaic + DSM (3cm COG)',
    preset: 'fast-ortho'
  });
  assert.equal(name3, 'Flight 60 — Fast Orthomosaic + DSM (3cm COG)', 'Must not duplicate preset label when already present');
});

test('Issue #354: __auto_flight__ reuses one WebODM project per Flight and creates separate Tasks per build preset', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_flight_group_354';
  const nodeodmDir = path.join(tmpDir, missionUuid, 'nodeodm');
  fs.mkdirSync(nodeodmDir, { recursive: true });
  fs.writeFileSync(path.join(nodeodmDir, 'all.zip'), Buffer.alloc(128, 0x50));

  const projects = [{ id: 1, name: 'First Project', tasks: [] }];
  let createProjectCalls = 0;
  const importedTasks = [];

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/api/projects/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(projects));
      return;
    }
    if (parsed.pathname === '/api/projects/' && req.method === 'POST') {
      createProjectCalls++;
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const created = { id: projects.length + 1, name: body.name, tasks: [] };
        projects.push(created);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(created));
      });
      return;
    }
    const impMatch = parsed.pathname.match(/^\/api\/projects\/(\d+)\/tasks\/import$/);
    if (impMatch && req.method === 'POST') {
      const pid = Number(impMatch[1]);
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const str = Buffer.concat(chunks).toString('utf8');
        const nameMatch = str.match(/name="name"\r\n\r\n([^\r\n]+)/);
        const tId = `task-${importedTasks.length + 1}`;
        importedTasks.push({ projectId: pid, name: nameMatch ? nameMatch[1] : '' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: tId }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const webodmUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // First import: 3cm Fast Ortho -> creates "Flight 60 — 2026-11-16 16:38:27" project
    const imp1 = await nodeodm.importTaskToWebOdm({
      missionUuid,
      archivesRootDir: tmpDir,
      webodmUrl,
      webodmToken: 'tok-354',
      projectId: '__auto_flight__',
      flightName: '🛸 Flight 60 — 2026-11-16 16:38:27 (2885 KB) • 📸 72 photos',
      preset: 'fast-ortho'
    });
    assert.equal(imp1.success, true);
    assert.equal(createProjectCalls, 1, 'First import should create the Flight 60 project once');

    // Second import: 1.0cm Ultra-Res -> reuses the SAME Flight 60 project with a second Task
    const imp2 = await nodeodm.importTaskToWebOdm({
      missionUuid,
      archivesRootDir: tmpDir,
      webodmUrl,
      webodmToken: 'tok-354',
      projectId: '__auto_flight__',
      flightName: '🛸 Flight 60 — 2026-11-16 16:38:27 (2885 KB) • 📸 72 photos',
      preset: 'ultra-1cm-ortho'
    });
    assert.equal(imp2.success, true);
    assert.equal(createProjectCalls, 1, 'Second import for same flight must reuse existing project');
    assert.equal(imp1.webodm.projectId, imp2.webodm.projectId);
    assert.equal(importedTasks.length, 2);
    assert.equal(importedTasks[0].name, 'Fast Orthomosaic + DSM (3cm COG)');
    assert.equal(importedTasks[1].name, 'Ultra-Res 1cm Ortho + 3D GLB + DEM (1.0cm)');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #355: Upgraded ODM presets emit COG/DEFLATE/cutline/classify/gltf, native 0.5cm preset, and rolling-shutter/autoTuneMemory options', () => {
  const toMap = (arr) => new Map(arr.map(x => [x.name, x.value]));

  const fastMap = toMap(nodeodm.buildNodeOdmOptionsArray({ preset: 'fast-ortho' }));
  assert.equal(fastMap.get('cog'), true);
  assert.equal(fastMap.get('build-overviews'), true);
  assert.equal(fastMap.get('orthophoto-compression'), 'DEFLATE');
  assert.equal(fastMap.get('fast-orthophoto'), true);
  assert.equal(fastMap.has('gltf'), false, 'fast-ortho skips 3D mesh/gltf');

  const surveyMap = toMap(nodeodm.buildNodeOdmOptionsArray({ preset: 'survey-dsm-dtm', rollingShutter: true, gpsAccuracy: 3 }));
  assert.equal(surveyMap.get('cog'), true);
  assert.equal(surveyMap.get('orthophoto-cutline'), true);
  assert.equal(surveyMap.get('pc-classify'), true);
  assert.equal(surveyMap.get('pc-rectify'), true);
  assert.equal(surveyMap.get('rolling-shutter'), true);
  assert.equal(surveyMap.get('gps-accuracy'), 3);

  const nativeMap = toMap(nodeodm.buildNodeOdmOptionsArray({ preset: 'native-05cm-survey', rollingShutter: false }));
  assert.equal(nativeMap.get('orthophoto-resolution'), 0.5);
  assert.equal(nativeMap.get('dem-resolution'), 1.0);
  assert.equal(nativeMap.get('gltf'), true);
  assert.equal(nativeMap.get('use-3dmesh'), true);
  assert.equal(nativeMap.get('pc-quality'), 'high');
  assert.equal(nativeMap.has('rolling-shutter'), false, 'rollingShutter: false omits rolling-shutter');

  // applyLowMemoryTuning exposes resizeToApplied when container RAM < 10 GB
  const tuned = nodeodm.applyLowMemoryTuning(
    nodeodm.buildNodeOdmOptionsArray({ preset: 'native-05cm-survey' }),
    { availableMemory: 6 * 1024 * 1024 * 1024, totalMemory: 8 * 1024 * 1024 * 1024, cpuCores: 8 },
    { autoTuneMemory: true }
  );
  assert.equal(tuned.tuned, true);
  assert.equal(tuned.resizeToApplied, 2048);

  const untuned = nodeodm.applyLowMemoryTuning(
    nodeodm.buildNodeOdmOptionsArray({ preset: 'native-05cm-survey' }),
    { availableMemory: 6 * 1024 * 1024 * 1024, totalMemory: 8 * 1024 * 1024 * 1024, cpuCores: 8 },
    { autoTuneMemory: false }
  );
  assert.equal(untuned.tuned, false);
});

test('Issue #355: extractGeoTiffsFromAllZip extracts stats.json, report.pdf, textured_model.glb, parses QA scorecard, and computes DSM-DTM obstacle height', () => {
  const { execFileSync } = require('node:child_process');
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_qa_355';
  const outDir = path.join(tmpDir, missionUuid, 'nodeodm');
  fs.mkdirSync(outDir, { recursive: true });

  try {
    const orthoBuf = nodeodm.createSyntheticGeoTiffBuffer({ kind: 'ortho', width: 8, height: 8, baseElevation: 185 });
    const dsmBuf = nodeodm.createSyntheticGeoTiffBuffer({ kind: 'dsm', width: 8, height: 8, baseElevation: 195, reliefMeters: 12 });
    const dtmBuf = nodeodm.createSyntheticGeoTiffBuffer({ kind: 'dtm', width: 8, height: 8, baseElevation: 185, reliefMeters: 2 });
    const statsJson = JSON.stringify({
      input_images: 60,
      odm_processing_statistics: { average_gsd: 0.47, area: 2017.29 },
      reconstruction_statistics: {
        reconstructed_images_count: 58,
        reprojection_error_pixels: 0.64,
        reconstructed_points_count: 8427070
      },
      gps_errors: { ce90: 1.35 }
    });

    const zipPath = path.join(outDir, 'all.zip');
    const stageDir = path.join(tmpDir, 'stage');
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'ortho.tif'), orthoBuf);
    fs.writeFileSync(path.join(stageDir, 'dsm.tif'), dsmBuf);
    fs.writeFileSync(path.join(stageDir, 'dtm.tif'), dtmBuf);
    fs.writeFileSync(path.join(stageDir, 'stats.json'), statsJson, 'utf8');
    fs.writeFileSync(path.join(stageDir, 'report.pdf'), Buffer.from('%PDF-1.4\n%synthetic\n'));
    fs.writeFileSync(path.join(stageDir, 'model.glb'), Buffer.from([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]));

    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pyBin, ['-c', [
      'import os, sys, zipfile',
      'zip_path, stage_dir = sys.argv[1], sys.argv[2]',
      'with zipfile.ZipFile(zip_path, "w") as zf:',
      '  zf.write(os.path.join(stage_dir, "ortho.tif"), "odm_orthophoto/odm_orthophoto.tif")',
      '  zf.write(os.path.join(stage_dir, "dsm.tif"), "odm_dem/dsm.tif")',
      '  zf.write(os.path.join(stage_dir, "dtm.tif"), "odm_dem/dtm.tif")',
      '  zf.write(os.path.join(stage_dir, "stats.json"), "odm_report/stats.json")',
      '  zf.write(os.path.join(stage_dir, "report.pdf"), "odm_report/report.pdf")',
      '  zf.write(os.path.join(stage_dir, "model.glb"), "odm_texturing/odm_textured_model_geo.glb")'
    ].join('\n'), zipPath, stageDir]);

    const extracted = nodeodm.extractGeoTiffsFromAllZip(zipPath, outDir);
    assert.ok(extracted.orthophoto && fs.existsSync(extracted.orthophoto));
    assert.ok(extracted.dsm && fs.existsSync(extracted.dsm));
    assert.ok(extracted.dtm && fs.existsSync(extracted.dtm));
    assert.ok(extracted.stats && fs.existsSync(extracted.stats));
    assert.ok(extracted.report && fs.existsSync(extracted.report));
    assert.ok(extracted.glb && fs.existsSync(extracted.glb));

    const qa = nodeodm.parseOdmStatsFile(extracted.stats);
    assert.equal(qa.averageGsdCm, 0.47);
    assert.equal(qa.areaSqm, 2017.29);
    assert.equal(qa.pointCount, 8427070);
    assert.equal(qa.reconstructedImages, 58);
    assert.equal(qa.totalImages, 60);
    assert.equal(qa.alignmentPct, 96.7);
    assert.equal(qa.reprojectionErrorPx, 0.64);
    assert.equal(qa.georeferencing, 'GPS');

    const dsmMeta = nodeodm.inspectGeoTiffHeader(dsmBuf);
    const dtmMeta = nodeodm.inspectGeoTiffHeader(dtmBuf);
    const obs = extracted.obstacleHeightStats || nodeodm.computeObstacleHeightStats(dsmMeta, dtmMeta);
    assert.ok(obs && obs.maxObstacleHeightM > 5, 'DSM - DTM obstacle height should detect elevated canopy/structures');

    // Asset allowlist resolves report.pdf, odm_stats.json, and textured_model.glb
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'report.pdf', tmpDir));
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'odm_stats.json', tmpDir));
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'textured_model.glb', tmpDir));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #355: importTaskToWebOdm prunes local all.zip when pruneLocalZipAfterWebOdm is true while preserving extracted deliverables', async () => {
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_prune_zip_355';
  const nodeodmDir = path.join(tmpDir, missionUuid, 'nodeodm');
  fs.mkdirSync(nodeodmDir, { recursive: true });
  const zipPath = path.join(nodeodmDir, 'all.zip');
  const glbPath = path.join(nodeodmDir, 'textured_model.glb');
  fs.writeFileSync(zipPath, Buffer.alloc(128, 0x50));
  fs.writeFileSync(glbPath, Buffer.from('glTF'));
  fs.writeFileSync(path.join(nodeodmDir, 'nodeodm_manifest.json'), JSON.stringify({
    missionUuid,
    assets: { allZip: { filename: 'all.zip' }, glb: { filename: 'textured_model.glb' } }
  }));

  const server = http.createServer((req, res) => {
    if (req.url === '/api/projects/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 7, name: 'Flight 60' }]));
      return;
    }
    if (req.url === '/api/projects/7/tasks/import' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'webodm-task-355' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const webodmUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const imp = await nodeodm.importTaskToWebOdm({
      missionUuid,
      archivesRootDir: tmpDir,
      webodmUrl,
      webodmToken: 'tok-355',
      projectId: 7,
      pruneLocalZipAfterWebOdm: true
    });
    assert.equal(imp.success, true);
    assert.equal(imp.localZipPruned, true);
    assert.equal(fs.existsSync(zipPath), false, 'Local all.zip should be deleted after confirmed WebODM import');
    assert.equal(fs.existsSync(glbPath), true, 'Extracted deliverables must remain intact');
    const updatedManifest = JSON.parse(fs.readFileSync(path.join(nodeodmDir, 'nodeodm_manifest.json'), 'utf8'));
    assert.equal(updatedManifest.assets.allZip, null);
    assert.equal(updatedManifest.webodm.localZipPruned, true);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #356: applyLowMemoryTuning guards mvstex texture-atlas OOM (exit 137) on low-RAM 3D mesh runs without affecting fast-ortho', () => {
  const GIB = 1024 * 1024 * 1024;
  const toMap = (arr) => new Map(arr.map(x => [x.name, x.value]));

  // < 8 GB free on 3D mesh preset -> caps mesh-size, mesh-octree-depth, and skips global seam leveling
  const low3d = nodeodm.applyLowMemoryTuning(
    nodeodm.buildNodeOdmOptionsArray({ preset: 'native-05cm-survey' }),
    { availableMemory: 6.5 * GIB, totalMemory: 8 * GIB, cpuCores: 8 },
    { autoTuneMemory: true }
  );
  const low3dMap = toMap(low3d.options);
  assert.equal(low3d.tuned, true);
  assert.equal(low3d.meshSizeApplied, 100000);
  assert.equal(low3dMap.get('mesh-size'), 100000);
  assert.equal(low3dMap.get('mesh-octree-depth'), 10);
  assert.equal(low3dMap.get('texturing-skip-global-seam-leveling'), true);

  // 11 GB free / 12 GB total on 3D mesh preset -> caps mesh-size at 150000 only
  const mid3d = nodeodm.applyLowMemoryTuning(
    nodeodm.buildNodeOdmOptionsArray({ preset: 'ultra-1cm-ortho' }),
    { availableMemory: 11 * GIB, totalMemory: 12 * GIB, cpuCores: 8 },
    { autoTuneMemory: true }
  );
  const mid3dMap = toMap(mid3d.options);
  assert.equal(mid3d.tuned, true);
  assert.equal(mid3d.meshSizeApplied, 150000);
  assert.equal(mid3dMap.get('mesh-size'), 150000);
  assert.equal(mid3dMap.has('mesh-octree-depth'), false);
  assert.equal(mid3dMap.has('texturing-skip-global-seam-leveling'), false);

  // fast-ortho does NOT run mvstex 3D meshing -> must not inject mesh-size caps
  const fastLow = nodeodm.applyLowMemoryTuning(
    nodeodm.buildNodeOdmOptionsArray({ preset: 'fast-ortho' }),
    { availableMemory: 6.5 * GIB, totalMemory: 8 * GIB, cpuCores: 8 },
    { autoTuneMemory: true }
  );
  const fastMap = toMap(fastLow.options);
  assert.equal(fastMap.has('mesh-size'), false);
  assert.equal(fastMap.has('mesh-octree-depth'), false);
  assert.equal(fastMap.has('texturing-skip-global-seam-leveling'), false);
});

test('Issue #358: buildWebGlPointCloudPly and prepareNodeOdmPointCloud convert LAZ from all.zip into Y-up classified binary PLY', () => {
  const { execFileSync } = require('node:child_process');
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_pc_358';
  const outDir = path.join(tmpDir, missionUuid, 'nodeodm');
  fs.mkdirSync(outDir, { recursive: true });

  try {
    const stageDir = path.join(tmpDir, 'stage');
    fs.mkdirSync(stageDir, { recursive: true });
    const lazStage = path.join(stageDir, 'odm_georeferenced_model.laz');
    const zipPath = path.join(outDir, 'all.zip');
    const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ missionUuid, assets: {} }), 'utf8');

    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pyBin, ['-c', [
      'import sys, zipfile, numpy as np, laspy',
      'laz_path, zip_path = sys.argv[1], sys.argv[2]',
      'hdr = laspy.LasHeader(point_format=2, version="1.2")',
      'hdr.offsets = np.array([300000.0, 4500000.0, 180.0])',
      'hdr.scales = np.array([0.01, 0.01, 0.01])',
      'las = laspy.LasData(hdr)',
      'las.x = np.array([300000.0, 300020.0, 300010.0, 300015.0])',
      'las.y = np.array([4500000.0, 4500000.0, 4500020.0, 4500010.0])',
      'las.z = np.array([180.0, 180.5, 186.0, 192.0])',
      'las.red = np.array([30000, 32000, 10000, 60000], dtype=np.uint16)',
      'las.green = np.array([28000, 30000, 50000, 45000], dtype=np.uint16)',
      'las.blue = np.array([20000, 22000, 12000, 20000], dtype=np.uint16)',
      'las.classification = np.array([2, 2, 5, 6], dtype=np.uint8)',
      'las.write(laz_path)',
      'with zipfile.ZipFile(zip_path, "w") as zf:',
      '  zf.write(laz_path, "odm_georeferencing/odm_georeferenced_model.laz")'
    ].join('\n'), lazStage, zipPath]);

    const prep = nodeodm.prepareNodeOdmPointCloud({
      missionUuid,
      archivesRootDir: tmpDir,
      hostBase: 'http://127.0.0.1:8765',
      maxPoints: 500000
    });
    assert.equal(prep.success, true, `prepareNodeOdmPointCloud failed: ${prep.error}`);
    assert.equal(prep.pointCloudPreview.pointCount, 4);
    assert.equal(prep.pointCloudPreview.originalPointCount, 4);
    assert.equal(prep.pointCloudPreview.hasClassification, true);
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'pointcloud_preview.ply', tmpDir));
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'pointcloud.laz', tmpDir));

    const updatedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(updatedManifest.assets.pointCloudPreview.filename, 'pointcloud_preview.ply');
    assert.equal(updatedManifest.assets.pointCloudLaz.filename, 'pointcloud.laz');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #359: buildWebGlOptimizedGlb and prepareNodeOdmWebGlGlb downscale oversized embedded GLB textures to WebGL-safe dimensions', () => {
  const { execFileSync } = require('node:child_process');
  const tmpDir = makeTempDir();
  const missionUuid = 'mission_glb_opt_359';
  const outDir = path.join(tmpDir, missionUuid, 'nodeodm');
  fs.mkdirSync(outDir, { recursive: true });

  try {
    const srcGlb = path.join(outDir, 'textured_model.glb');
    const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ missionUuid, assets: { glb: { filename: 'textured_model.glb' } } }), 'utf8');

    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pyBin, ['-c', [
      'import io, json, struct, sys',
      'from PIL import Image',
      'src_glb = sys.argv[1]',
      'img = Image.new("RGB", (1024, 1024), (80, 160, 90))',
      'img_buf = io.BytesIO()',
      'img.save(img_buf, format="PNG")',
      'img_bytes = img_buf.getvalue()',
      'pos_bytes = struct.pack("<9f", 0,0,0, 10,0,0, 0,10,2)',
      'bin_data = bytearray(pos_bytes)',
      'while len(bin_data) % 4 != 0: bin_data.append(0)',
      'img_off = len(bin_data)',
      'bin_data.extend(img_bytes)',
      'while len(bin_data) % 4 != 0: bin_data.append(0)',
      'gltf = {',
      '  "asset": {"version": "2.0"},',
      '  "buffers": [{"byteLength": len(bin_data)}],',
      '  "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos_bytes)}, {"buffer": 0, "byteOffset": img_off, "byteLength": len(img_bytes)}],',
      '  "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"}],',
      '  "images": [{"mimeType": "image/png", "bufferView": 1}],',
      '  "textures": [{"source": 0}],',
      '  "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}}}],',
      '  "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "material": 0}]}],',
      '  "nodes": [{"mesh": 0}], "scenes": [{"nodes": [0]}], "scene": 0',
      '}',
      'jb = json.dumps(gltf).encode("utf-8")',
      'while len(jb) % 4 != 0: jb += b" "',
      'tot = 12 + 8 + len(jb) + 8 + len(bin_data)',
      'with open(src_glb, "wb") as f:',
      '  f.write(struct.pack("<III", 0x46546c67, 2, tot))',
      '  f.write(struct.pack("<II", len(jb), 0x4e4f534a)); f.write(jb)',
      '  f.write(struct.pack("<II", len(bin_data), 0x004e4942)); f.write(bin_data)'
    ].join('\n'), srcGlb]);

    const prep = nodeodm.prepareNodeOdmWebGlGlb({
      missionUuid,
      archivesRootDir: tmpDir,
      hostBase: 'http://127.0.0.1:8765',
      maxTexDim: 512
    });
    assert.equal(prep.success, true, `prepareNodeOdmWebGlGlb failed: ${prep.error}`);
    assert.equal(prep.resizedCount, 1, 'Oversized 1024x1024 texture should be resized to <= 512px');
    assert.ok(nodeodm.resolveNodeOdmAssetPath(missionUuid, 'textured_model_webgl.glb', tmpDir));
    const updatedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(updatedManifest.assets.glbWebGl.filename, 'textured_model_webgl.glb');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Issue #416: utmToLatLon & parseOdmCoordsTxt convert UTM origin and compute meridian convergence', () => {
  // Synthetic Utica, IL area (~41.3215, -88.9950 -> UTM 16N, central meridian -87 deg -> west of CM -> negative gamma)
  const sampleCoords = 'WGS84 UTM 16N\n333000 4576000\n1.0 2.0 30.0\n';
  const parsed = nodeodm.parseOdmCoordsTxt(sampleCoords);
  assert.ok(parsed, 'parseOdmCoordsTxt should parse WGS84 UTM 16N header');
  assert.equal(parsed.utmZone, 16);
  assert.equal(parsed.northern, true);
  assert.equal(parsed.easting, 333000);
  assert.equal(parsed.northing, 4576000);
  assert.ok(Math.abs(parsed.originLat - 41.32) < 0.05, `Expected lat ~41.32, got ${parsed.originLat}`);
  assert.ok(Math.abs(parsed.originLon - (-88.995)) < 0.05, `Expected lon ~-88.995, got ${parsed.originLon}`);
  assert.ok(parsed.gridConvergenceDeg < -1.0 && parsed.gridConvergenceDeg > -2.0, `Expected negative convergence ~-1.3 deg, got ${parsed.gridConvergenceDeg}`);

  // EPSG:32756 (Southern hemisphere, east of central meridian -> negative gamma in SH)
  const sh = nodeodm.parseOdmCoordsTxt('EPSG:32756\n550000 6250000\n');
  assert.ok(sh && sh.utmZone === 56 && sh.northern === false);
  assert.ok(sh.originLat < -30 && sh.originLat > -40);
});

test('Issue #416: getMissionNodeOdmManifest lazily extracts glbGeoref from all.zip coords.txt', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-odm-georef-'));
  try {
    const missionUuid = 'mission-georef-416';
    const outDir = path.join(tmpDir, missionUuid, 'nodeodm');
    fs.mkdirSync(outDir, { recursive: true });
    const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({
      success: true,
      missionUuid,
      assets: { glb: { filename: 'textured_model.glb', url: 'http://127.0.0.1:8765/fake.glb' } }
    }), 'utf8');

    const allZip = path.join(outDir, 'all.zip');
    const { execFileSync } = require('node:child_process');
    const pyBin = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pyBin, ['-c', [
      'import sys, zipfile',
      'with zipfile.ZipFile(sys.argv[1], "w") as zf:',
      '  zf.writestr("odm_georeferencing/coords.txt", "WGS84 UTM 16N\\n333000 4576000\\n")'
    ].join('\n'), allZip]);

    const manifest = nodeodm.getMissionNodeOdmManifest(missionUuid, tmpDir);
    assert.ok(manifest && manifest.glbGeoref, 'getMissionNodeOdmManifest should lazily populate glbGeoref');
    assert.equal(manifest.glbGeoref.utmZone, 16);
    assert.ok(Math.abs(manifest.glbGeoref.originLat - 41.32) < 0.05);
    // Persisted back to disk
    const persisted = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(persisted.glbGeoref.utmZone, 16);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
