const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const splatClient = require('./splat_client.js');

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('splat_client defaults to non-conflicting ports (:8100 API, :3100 Viewer) and isolates API key on host', () => {
  const tmp = createTempDir('aalaapi-splat-cfg-');
  const scratchCfg = path.join(tmp, 'scratch_config.json');
  const userCfg = path.join(tmp, 'user_config.json');

  const initial = splatClient.getClientSafeSplatConfig({
    scratchConfigPath: scratchCfg,
    userConfigPath: userCfg,
    ignoreEnv: true
  });
  assert.equal(initial.splatApiUrl, 'http://127.0.0.1:8100');
  assert.equal(initial.splatViewerUrl, 'http://127.0.0.1:3100');
  assert.equal(initial.preset, 'balanced');
  assert.equal(initial.vramProfile, 'standard_8gb');
  assert.equal(initial.excludeQuarantined, true);

  const saved = splatClient.saveSplatConfig(
    {
      splatApiUrl: 'http://127.0.0.1:8199/',
      splatViewerUrl: 'http://127.0.0.1:3199/',
      apiKey: 'super-secret-splat-key-1234',
      preset: 'high',
      vramProfile: 'high_16gb'
    },
    { scratchConfigPath: scratchCfg, userConfigPath: userCfg, ignoreEnv: true }
  );

  assert.equal(saved.splatApiUrl, 'http://127.0.0.1:8199');
  assert.equal(saved.splatViewerUrl, 'http://127.0.0.1:3199');
  assert.equal(saved.hasApiKey, true);
  assert.equal(saved.maskedApiKey, 'sup...234');
  assert.equal(saved.apiKey, undefined, 'Raw API key must never be exposed in client-safe config');
  assert.equal(saved.preset, 'high');
  assert.equal(saved.vramProfile, 'high_16gb');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('resolveMissionSplatInputs strictly excludes quarantined photos from both payload and triage_manifest.json', () => {
  const tmp = createTempDir('aalaapi-splat-inputs-');
  const missionUuid = 'mission_test_01';
  const rawDir = path.join(tmp, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG', 'DJI_0004_BLUR.JPG', 'DJI_0005_TRIAGE.JPG'].forEach((name) => {
    fs.writeFileSync(path.join(rawDir, name), Buffer.from('fake-jpeg-bytes-' + name));
  });

  fs.writeFileSync(
    path.join(tmp, missionUuid, 'triage_manifest.json'),
    JSON.stringify({
      results: [
        { filename: 'DJI_0005_TRIAGE.JPG', quarantined: true, includedIn3d: false }
      ]
    })
  );

  const res = splatClient.resolveMissionSplatInputs({
    archivesRootDir: tmp,
    missionUuid,
    photos: [
      { filename: 'DJI_0001.JPG', includedIn3d: true },
      { filename: 'DJI_0002.JPG', includedIn3d: true },
      { filename: 'DJI_0003.JPG', includedIn3d: true },
      { filename: 'DJI_0004_BLUR.JPG', quarantined: true },
      { filename: 'DJI_0005_TRIAGE.JPG', includedIn3d: true }
    ]
  });

  assert.equal(res.cleanCount, 3);
  assert.equal(res.quarantinedCount, 2);
  assert.deepEqual(
    res.uploadFiles.map((f) => f.filename),
    ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG']
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('end-to-end probe, submit, SSE stream, deliverable caching, cancel & delete against mock Splat API', async () => {
  const tmp = createTempDir('aalaapi-splat-e2e-');
  const missionUuid = 'mission_e2e_splat';
  const rawDir = path.join(tmp, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG', 'DJI_BAD.JPG'].forEach((name) => {
    fs.writeFileSync(path.join(rawDir, name), Buffer.from('jpeg-payload-' + name));
  });

  const expectedKey = 'test-local-splat-key';
  const uploadedBodies = [];
  let canceledTaskId = null;
  let deletedTaskId = null;

  // Build a valid 32-byte synthetic .splat payload (1 Gaussian)
  const syntheticSplat = Buffer.alloc(32);
  syntheticSplat.writeFloatLE(1.0, 0);
  syntheticSplat.writeFloatLE(2.0, 4);
  syntheticSplat.writeFloatLE(3.0, 8);
  syntheticSplat.writeFloatLE(0.2, 12);
  syntheticSplat.writeFloatLE(0.2, 16);
  syntheticSplat.writeFloatLE(0.2, 20);
  syntheticSplat[24] = 200;
  syntheticSplat[25] = 150;
  syntheticSplat[26] = 255;
  syntheticSplat[27] = 240;

  const taskObj = {
    id: 'task-361',
    project_id: 'proj-361',
    name: 'Test Mission (fast)',
    preset: 'fast',
    vram_profile: 'standard_8gb',
    trainer_backend: 'gsplat',
    status: 'completed',
    progress: 100,
    image_count: 3,
    registered_images: 3,
    splat_count: 125000,
    viewer_url: 'http://127.0.0.1:3100/viewer/task-361',
    assets: [
      { id: 'a1', kind: 'spz', filename: 'scene.spz', size_bytes: 16, download_url: '/api/v1/tasks/task-361/assets/scene.spz' },
      { id: 'a2', kind: 'splat', filename: 'scene.splat', size_bytes: 32, download_url: '/api/v1/tasks/task-361/assets/scene.splat' },
      { id: 'a3', kind: 'cameras', filename: 'cameras.json', size_bytes: 24, download_url: '/api/v1/tasks/task-361/assets/cameras.json' },
      { id: 'a4', kind: 'thumbnail', filename: 'thumbnail.jpg', size_bytes: 10, download_url: '/api/v1/tasks/task-361/assets/thumbnail.jpg' }
    ],
    completed_at: '2026-12-09T06:00:00Z'
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    const key = req.headers['x-api-key'] || u.searchParams.get('api_key');
    if (key !== expectedKey) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Invalid API key' }));
      return;
    }

    if (u.pathname === '/api/v1/projects' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 'proj-361', name: 'Existing' }]));
      return;
    }

    if (u.pathname === '/api/v1/projects' && req.method === 'POST') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'proj-361', name: 'Test Mission' }));
      return;
    }

    if (u.pathname === '/api/v1/tasks' && req.method === 'POST') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'created', progress: 0 })));
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-361/upload' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        uploadedBodies.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'uploading' })));
      });
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-361/commit' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'queued', stage_message: 'Queued for GPU' })));
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-361/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'snapshot', status: 'queued', progress: 0, stage_message: 'Queued' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'log', message: '[gsplat] step 1000/7000 loss=0.042' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'progress', status: 'training', progress: 55, stage_message: 'Training 3DGS...' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'progress', status: 'completed', progress: 100, stage_message: 'Completed' })}\n\n`);
      res.end();
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-361' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(taskObj));
      return;
    }

    if (u.pathname.startsWith('/api/v1/tasks/task-361/assets/')) {
      const fname = path.basename(u.pathname);
      if (fname === 'scene.splat') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(syntheticSplat);
      } else if (fname === 'cameras.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{ id: 0, img_name: 'DJI_0001.JPG', position: [0, 0, 0] }]));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.from('asset-' + fname));
      }
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-361/cancel' && req.method === 'POST') {
      canceledTaskId = 'task-361';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'canceled' })));
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-361' && req.method === 'DELETE') {
      deletedTaskId = 'task-361';
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const apiUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Probe auth failure & success
    const badProbe = await splatClient.probeSplatServer({ splatApiUrl: apiUrl, apiKey: 'wrong-key' });
    assert.equal(badProbe.online, true);
    assert.equal(badProbe.authenticated, false);

    const okProbe = await splatClient.probeSplatServer({ splatApiUrl: apiUrl, apiKey: expectedKey });
    assert.equal(okProbe.online, true);
    assert.equal(okProbe.authenticated, true);
    assert.equal(okProbe.projectCount, 1);

    // 2. Full submit + SSE progress/log + local asset caching
    const progressEvents = [];
    const logEvents = [];
    const result = await splatClient.submitSplatTask(
      {
        archivesRootDir: tmp,
        missionUuid,
        missionName: 'Test Mission',
        splatApiUrl: apiUrl,
        splatViewerUrl: 'http://127.0.0.1:3100',
        apiKey: expectedKey,
        preset: 'fast',
        vramProfile: 'standard_8gb',
        photos: [
          { filename: 'DJI_0001.JPG' },
          { filename: 'DJI_0002.JPG' },
          { filename: 'DJI_0003.JPG' },
          { filename: 'DJI_BAD.JPG', quarantined: true }
        ]
      },
      (p) => progressEvents.push(p),
      (l) => logEvents.push(l)
    );

    assert.equal(result.success, true);
    assert.equal(result.manifest.taskId, 'task-361');
    assert.equal(result.manifest.splatCount, 125000);
    assert.equal(result.manifest.quarantinedExcluded, 1);
    assert.ok(progressEvents.some((e) => e.status === 'training'));
    assert.ok(logEvents.some((e) => e.message.includes('step 1000/7000')));

    // Verify quarantined photo was never uploaded
    const combinedUploads = uploadedBodies.join('\n');
    assert.ok(combinedUploads.includes('DJI_0001.JPG'));
    assert.ok(!combinedUploads.includes('DJI_BAD.JPG'), 'Quarantined photo must not be uploaded');

    // Verify local cached deliverables & splat_manifest.json
    const manifest = splatClient.getMissionSplatManifest(missionUuid, tmp);
    assert.equal(manifest.taskId, 'task-361');
    assert.ok(fs.existsSync(manifest.assets.splat.localPath));
    assert.ok(fs.existsSync(manifest.assets.spz.localPath));
    assert.ok(fs.existsSync(manifest.assets.cameras.localPath));

    // Verify viewer embed URL
    assert.ok(result.viewerEmbedUrl.includes('http://127.0.0.1:3100/viewer/task-361'));
    assert.ok(result.viewerEmbedUrl.includes(`api=${encodeURIComponent(apiUrl)}`));

    // 3. Cancel & Delete
    const cancelRes = await splatClient.cancelSplatTask('task-361', { splatApiUrl: apiUrl, apiKey: expectedKey });
    assert.equal(cancelRes.success, true);
    assert.equal(canceledTaskId, 'task-361');

    const delRes = await splatClient.deleteSplatTask('task-361', { splatApiUrl: apiUrl, apiKey: expectedKey });
    assert.equal(delRes.success, true);
    assert.equal(deletedTaskId, 'task-361');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('partitionUploadBatches caps batches by both file count and total byte size (Issue #366)', () => {
  const files = [
    { filename: 'a.jpg', size: 6 * 1024 * 1024 },
    { filename: 'b.jpg', size: 6 * 1024 * 1024 },
    { filename: 'c.jpg', size: 6 * 1024 * 1024 },
    { filename: 'd.jpg', size: 1 * 1024 * 1024 },
    { filename: 'e.jpg', size: 1 * 1024 * 1024 },
    { filename: 'f.jpg', size: 20 * 1024 * 1024 } // Single oversized file still gets its own batch
  ];

  // Max 4 files, 12 MB per batch -> [a,b] (12MB), [c,d,e] (8MB), [f] (20MB)
  const batches = splatClient.partitionUploadBatches(files, 4, 12 * 1024 * 1024);
  assert.equal(batches.length, 3);
  assert.deepEqual(batches[0].map((f) => f.filename), ['a.jpg', 'b.jpg']);
  assert.deepEqual(batches[1].map((f) => f.filename), ['c.jpg', 'd.jpg', 'e.jpg']);
  assert.deepEqual(batches[2].map((f) => f.filename), ['f.jpg']);

  // Max 2 files, 100 MB per batch -> splits by file count
  const byCount = splatClient.partitionUploadBatches(files.slice(0, 5), 2, 100 * 1024 * 1024);
  assert.equal(byCount.length, 3);
  assert.equal(byCount[0].length, 2);
  assert.equal(byCount[1].length, 2);
  assert.equal(byCount[2].length, 1);
});

test('submitSplatTask automatically recovers from transient ECONNRESET during upload and SSE stream (Issue #366)', async () => {
  const tmp = createTempDir('aalaapi-splat-econnreset-');
  const missionUuid = 'mission_econnreset_recovery';
  const rawDir = path.join(tmp, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG'].forEach((name) => {
    fs.writeFileSync(path.join(rawDir, name), Buffer.from('jpeg-data-' + name));
  });

  const expectedKey = 'retry-test-key';
  let projectAttempts = 0;
  let uploadAttempts = 0;
  let sseAttempts = 0;
  let taskStatus = 'queued';

  const taskObj = {
    id: 'task-366',
    project_id: 'proj-366',
    name: 'Recovery Test',
    preset: 'fast',
    vram_profile: 'standard_8gb',
    trainer_backend: 'gsplat',
    status: 'created',
    progress: 0,
    image_count: 3,
    registered_images: 3,
    splat_count: 50000,
    assets: []
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');

    if (u.pathname === '/api/v1/projects' && req.method === 'POST') {
      projectAttempts += 1;
      if (projectAttempts === 1) {
        req.socket.destroy(); // Simulate abrupt ECONNRESET on first attempt
        return;
      }
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'proj-366', name: 'Recovery Test' }));
      return;
    }

    if (u.pathname === '/api/v1/tasks' && req.method === 'POST') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(taskObj));
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-366/upload' && req.method === 'POST') {
      uploadAttempts += 1;
      if (uploadAttempts === 1) {
        req.socket.destroy(); // Simulate ECONNRESET mid-upload
        return;
      }
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'uploading' })));
      });
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-366/commit' && req.method === 'POST') {
      taskStatus = 'training';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'queued' })));
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-366/events' && req.method === 'GET') {
      sseAttempts += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sseAttempts === 1) {
        // Send one training frame then abruptly drop TCP socket (ECONNRESET)
        res.write(`data: ${JSON.stringify({ type: 'progress', status: 'training', progress: 30, stage_message: 'Training step 2000' })}\n\n`);
        setTimeout(() => req.socket.destroy(), 20);
        return;
      }
      taskStatus = 'completed';
      res.write(`data: ${JSON.stringify({ type: 'log', message: '[gsplat] step 7000/7000 done' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'progress', status: 'completed', progress: 100, stage_message: 'Completed' })}\n\n`);
      res.end();
      return;
    }

    if (u.pathname === '/api/v1/tasks/task-366' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, taskObj, { status: taskStatus, progress: taskStatus === 'completed' ? 100 : 30 })));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const logs = [];
    const result = await splatClient.submitSplatTask(
      {
        archivesRootDir: tmp,
        missionUuid,
        missionName: 'Recovery Test',
        splatApiUrl: apiUrl,
        apiKey: expectedKey,
        preset: 'fast',
        autoDownloadAssets: false,
        retryBaseDelayMs: 20,
        sseReconnectBaseDelayMs: 20,
        photos: [
          { filename: 'DJI_0001.JPG' },
          { filename: 'DJI_0002.JPG' },
          { filename: 'DJI_0003.JPG' }
        ]
      },
      null,
      (l) => logs.push(l.message)
    );

    assert.equal(result.success, true);
    assert.equal(projectAttempts, 2, 'Project creation should retry once after ECONNRESET');
    assert.equal(uploadAttempts, 2, 'Photo batch upload should retry once after ECONNRESET');
    assert.equal(sseAttempts, 2, 'SSE stream should reconnect once after mid-training socket drop');
    assert.ok(logs.some((m) => m.includes('Project creation socket error')), 'Should emit Companion retry log for project creation');
    assert.ok(logs.some((m) => m.includes('Upload batch 1/1 interrupted')), 'Should emit Companion retry log for upload batch');
    assert.ok(logs.some((m) => m.includes('SSE stream interrupted')), 'Should emit Companion reconnect log for SSE drop');
    assert.ok(logs.some((m) => m.includes('[gsplat] step 7000/7000 done')), 'Should receive worker logs after SSE reconnect');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('submitSplatTask reports phase-tagged error and Companion log when ECONNRESET persists (Issue #366)', async () => {
  const tmp = createTempDir('aalaapi-splat-econnreset-fail-');
  const missionUuid = 'mission_econnreset_fail';
  const rawDir = path.join(tmp, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });

  ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG'].forEach((name) => {
    fs.writeFileSync(path.join(rawDir, name), Buffer.from('jpeg-data-' + name));
  });

  // Server that always resets TCP connections on /api/v1/projects
  const server = http.createServer((req) => {
    req.socket.destroy();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const logs = [];
    await assert.rejects(
      () => splatClient.submitSplatTask(
        {
          archivesRootDir: tmp,
          missionUuid,
          splatApiUrl: apiUrl,
          apiKey: 'test-key',
          retryMaxAttempts: 2,
          retryBaseDelayMs: 10,
          photos: [
            { filename: 'DJI_0001.JPG' },
            { filename: 'DJI_0002.JPG' },
            { filename: 'DJI_0003.JPG' }
          ]
        },
        null,
        (l) => logs.push(l.message)
      ),
      (err) => {
        assert.match(err.message, /project creation/i);
        assert.match(err.message, /verify the aalaapi-processing service/i);
        return true;
      }
    );

    assert.ok(logs.some((m) => m.includes('[Companion] Starting 3DGS Splat job')), 'Should emit lifecycle start log');
    assert.ok(logs.some((m) => m.includes('[Companion] ❌') && m.includes('project creation')), 'Should emit failure log to Live SSE Log');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('assessSplatQuality flags COLMAP fx/fy collapse & low Gaussian density vs healthy run (Issue #367)', () => {
  const healthyCams = Array.from({ length: 32 }, (_, i) => ({
    id: i,
    width: 999,
    height: 750,
    fx: 730.65,
    fy: 729.49,
    position: [i * 0.3, 0, 10]
  }));
  const healthyQa = splatClient.assessSplatQuality(
    { splatCount: 307147, imageCount: 32, registeredImages: 32 },
    healthyCams
  );
  assert.equal(healthyQa.grade, 'good');
  assert.equal(healthyQa.issues.length, 0);
  assert.equal(healthyQa.metrics.resolution, '999x750');

  const degenerateCams = Array.from({ length: 32 }, (_, i) => ({
    id: i,
    width: 590,
    height: 505,
    fx: 467.47,
    fy: 72.06,
    position: i === 15 ? [14.85, 0, 10] : [i * 0.3, 0, 10]
  }));
  const degQa = splatClient.assessSplatQuality(
    { splatCount: 13448, imageCount: 32, registeredImages: 32 },
    degenerateCams
  );
  assert.equal(degQa.grade, 'degenerate');
  assert.ok(degQa.metrics.fxFyRatio > 6.4);
  assert.ok(degQa.issues.some((s) => /intrinsics collapsed/i.test(s)));
  assert.ok(degQa.issues.some((s) => /Gaussian density/i.test(s)));
});

test('listMissionSplatRuns & selectMissionSplatRun discover cached runs and restore healthy run (Issue #367)', () => {
  const tmp = createTempDir('aalaapi-splat-runs-');
  const missionUuid = 'mission_multi_run';
  const goodDir = path.join(tmp, missionUuid, 'splat', 'run-good-307k');
  const badDir = path.join(tmp, missionUuid, 'splat', 'run-bad-13k');
  fs.mkdirSync(goodDir, { recursive: true });
  fs.mkdirSync(badDir, { recursive: true });

  // 1000 Gaussians = 32000 bytes (healthy cameras), 200 Gaussians = 6400 bytes (collapsed cameras)
  fs.writeFileSync(path.join(goodDir, 'scene.splat'), Buffer.alloc(32 * 100000));
  fs.writeFileSync(
    path.join(goodDir, 'cameras.json'),
    JSON.stringify([{ id: 0, width: 999, height: 750, fx: 730, fy: 730, position: [0, 0, 0] }])
  );

  fs.writeFileSync(path.join(badDir, 'scene.splat'), Buffer.alloc(32 * 500));
  fs.writeFileSync(
    path.join(badDir, 'cameras.json'),
    JSON.stringify([{ id: 0, width: 590, height: 505, fx: 467, fy: 72, position: [0, 0, 0] }])
  );

  // Initially point manifest to the bad run
  fs.writeFileSync(
    path.join(tmp, missionUuid, 'splat_manifest.json'),
    JSON.stringify({ missionUuid, taskId: 'run-bad-13k', splatCount: 500, imageCount: 32 })
  );

  const runs = splatClient.listMissionSplatRuns(missionUuid, tmp, { hostBase: 'http://127.0.0.1:8765' });
  assert.equal(runs.length, 2);
  assert.equal(runs[0].taskId, 'run-good-307k', 'Healthy run should be sorted first');
  assert.equal(runs[0].quality.grade, 'good');
  assert.equal(runs[1].taskId, 'run-bad-13k');
  assert.equal(runs[1].quality.grade, 'degenerate');

  // Switch active manifest to the healthy run
  const sel = splatClient.selectMissionSplatRun(missionUuid, 'run-good-307k', {
    archivesRootDir: tmp,
    hostBase: 'http://127.0.0.1:8765'
  });
  assert.equal(sel.success, true);
  assert.equal(sel.manifest.taskId, 'run-good-307k');
  assert.equal(sel.manifest.splatCount, 100000);
  assert.equal(sel.manifest.quality.grade, 'good');

  const reloaded = splatClient.getMissionSplatManifest(missionUuid, tmp);
  assert.equal(reloaded.taskId, 'run-good-307k');
  assert.equal(reloaded.status, 'completed');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('submitSplatTask sends SIMPLE_RADIAL defaults and protects existing healthy run from degenerate overwrite (Issue #367)', async () => {
  const tmp = createTempDir('aalaapi-splat-protect-');
  const missionUuid = 'mission_protect_good';
  const rawDir = path.join(tmp, missionUuid, 'photos', 'raw');
  const prevGoodDir = path.join(tmp, missionUuid, 'splat', 'prev-healthy-task');
  fs.mkdirSync(rawDir, { recursive: true });
  fs.mkdirSync(prevGoodDir, { recursive: true });

  ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG'].forEach((name) => {
    fs.writeFileSync(path.join(rawDir, name), Buffer.from('jpeg-data-' + name));
  });

  // Seed an existing healthy run
  fs.writeFileSync(path.join(prevGoodDir, 'scene.splat'), Buffer.alloc(32 * 100000));
  fs.writeFileSync(
    path.join(prevGoodDir, 'cameras.json'),
    JSON.stringify([{ id: 0, width: 999, height: 750, fx: 730, fy: 730, position: [0, 0, 0] }])
  );
  fs.writeFileSync(
    path.join(tmp, missionUuid, 'splat_manifest.json'),
    JSON.stringify({
      missionUuid,
      taskId: 'prev-healthy-task',
      status: 'completed',
      splatCount: 100000,
      imageCount: 32,
      registeredImages: 32,
      quality: { grade: 'good', summary: 'Healthy 3DGS reconstruction', issues: [] }
    })
  );

  let capturedTaskBody = null;
  const degenerateCams = [{ id: 0, width: 590, height: 505, fx: 467.47, fy: 72.06, position: [0, 0, 0] }];
  const taskObj = {
    id: 'new-degenerate-task',
    project_id: 'proj-367',
    name: 'Protect Test',
    preset: 'fast',
    vram_profile: 'low_4gb',
    trainer_backend: 'gsplat',
    status: 'exporting', // Intentionally test exporting -> completed normalization
    progress: 100,
    image_count: 32,
    registered_images: 32,
    splat_count: 13448,
    assets: [
      { id: 'a1', kind: 'splat', filename: 'scene.splat', size_bytes: 32 },
      { id: 'a2', kind: 'cameras', filename: 'cameras.json', size_bytes: 100 }
    ]
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/v1/projects' && req.method === 'POST') {
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'proj-367' }));
      return;
    }
    if (u.pathname === '/api/v1/tasks' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        capturedTaskBody = JSON.parse(body);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'created' })));
      });
      return;
    }
    if (u.pathname === '/api/v1/tasks/new-degenerate-task/upload' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(taskObj));
      });
      return;
    }
    if (u.pathname === '/api/v1/tasks/new-degenerate-task/commit' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(Object.assign({}, taskObj, { status: 'queued' })));
      return;
    }
    if (u.pathname === '/api/v1/tasks/new-degenerate-task/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'progress', status: 'completed', progress: 100, stage_message: 'Done' })}\n\n`);
      res.end();
      return;
    }
    if (u.pathname === '/api/v1/tasks/new-degenerate-task' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(taskObj));
      return;
    }
    if (u.pathname.endsWith('/cameras.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(degenerateCams));
      return;
    }
    if (u.pathname.endsWith('/scene.splat')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(32));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const result = await splatClient.submitSplatTask({
      archivesRootDir: tmp,
      missionUuid,
      splatApiUrl: apiUrl,
      apiKey: 'test-key',
      preset: 'fast',
      photos: [
        { filename: 'DJI_0001.JPG' },
        { filename: 'DJI_0002.JPG' },
        { filename: 'DJI_0003.JPG' }
      ]
    });

    assert.equal(capturedTaskBody.options.camera_model, 'SIMPLE_RADIAL');
    assert.equal(capturedTaskBody.options.single_camera, true);
    assert.equal(result.protectedPreviousRun, true, 'Must protect existing healthy run from degenerate overwrite');
    assert.equal(result.manifest.taskId, 'prev-healthy-task', 'Active manifest must remain the previous healthy run');
    assert.equal(result.degenerateRun.status, 'completed', 'Status must normalize exporting -> completed');
    assert.equal(result.degenerateRun.quality.grade, 'degenerate');
    assert.ok(Array.isArray(result.runs) && result.runs.length === 2);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('submitSplatTask autoCleanSplat deletes remote task only after local cache succeeds (Issue #362)', async () => {
  const tmp = createTempDir('aalaapi-splat-autoclean-');
  const missionUuid = 'mission_autoclean';
  const rawDir = path.join(tmp, missionUuid, 'photos', 'raw');
  fs.mkdirSync(rawDir, { recursive: true });
  ['DJI_0001.JPG', 'DJI_0002.JPG', 'DJI_0003.JPG'].forEach((name) => {
    fs.writeFileSync(path.join(rawDir, name), Buffer.from('jpeg-data-' + name));
  });

  // Verify config persistence for autoCleanSplat
  const scratchCfg = path.join(tmp, 'scratch_cfg.json');
  const userCfg = path.join(tmp, 'user_cfg.json');
  const saved = splatClient.saveSplatConfig(
    { autoCleanSplat: true },
    { scratchConfigPath: scratchCfg, userConfigPath: userCfg, ignoreEnv: true }
  );
  assert.equal(saved.autoCleanSplat, true);
  assert.equal(
    splatClient.getSplatConfig({ scratchConfigPath: scratchCfg, userConfigPath: userCfg, ignoreEnv: true }).autoCleanSplat,
    true
  );

  const deletedTaskIds = [];
  let taskCounter = 0;

  const server = http.createServer((req, res) => {
    const urlPath = req.url.split('?')[0];
    if (req.method === 'GET' && urlPath === '/api/v1/projects') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 'proj-1', name: 'Aalaapi Sky Missions' }]));
      return;
    }
    if (req.method === 'POST' && urlPath === '/api/v1/projects') {
      req.resume();
      req.on('end', () => {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'proj-1', name: 'Aalaapi Sky Missions' }));
      });
      return;
    }
    if (req.method === 'POST' && urlPath === '/api/v1/tasks') {
      req.resume();
      req.on('end', () => {
        taskCounter += 1;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `task-clean-${taskCounter}`, project_id: 'proj-1', status: 'created' }));
      });
      return;
    }
    if (req.method === 'POST' && urlPath.endsWith('/upload')) {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ uploaded: 3 }));
      });
      return;
    }
    if (req.method === 'POST' && urlPath.endsWith('/commit')) {
      req.resume();
      req.on('end', () => {
        const id = urlPath.split('/')[4];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id, project_id: 'proj-1', status: 'queued' }));
      });
      return;
    }
    if (req.method === 'GET' && urlPath.endsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ status: 'completed', progress: 100, message: 'done' })}\n\n`);
      res.end();
      return;
    }
    if (req.method === 'GET' && /\/api\/v1\/tasks\/task-clean-\d+$/.test(urlPath)) {
      const id = path.basename(urlPath);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id,
        project_id: 'proj-1',
        name: 'Clean Test',
        status: 'completed',
        preset: 'fast',
        vram_profile: 'standard_8gb',
        trainer_backend: 'gsplat',
        image_count: 3,
        registered_images: 3,
        splat_count: 100000,
        assets: [
          { kind: 'splat', filename: 'scene.splat', size_bytes: 32000 },
          { kind: 'cameras', filename: 'cameras.json', size_bytes: 64 }
        ]
      }));
      return;
    }
    if (req.method === 'GET' && urlPath.endsWith('/assets/scene.splat')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(32000));
      return;
    }
    if (req.method === 'GET' && urlPath.endsWith('/assets/cameras.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 0, width: 999, height: 750, fx: 730, fy: 730, position: [0, 0, 0] }]));
      return;
    }
    if (req.method === 'DELETE' && /\/api\/v1\/tasks\/task-clean-\d+$/.test(urlPath)) {
      deletedTaskIds.push(path.basename(urlPath));
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Case 1: autoCleanSplat + autoDownloadAssets => deletes remote task after local cache
    const res1 = await splatClient.submitSplatTask({
      archivesRootDir: tmp,
      missionUuid,
      splatApiUrl: apiUrl,
      apiKey: 'test-key',
      preset: 'fast',
      autoDownloadAssets: true,
      autoCleanSplat: true,
      photos: [{ filename: 'DJI_0001.JPG' }, { filename: 'DJI_0002.JPG' }, { filename: 'DJI_0003.JPG' }]
    });
    assert.equal(res1.remoteCleaned, true);
    assert.deepEqual(deletedTaskIds, ['task-clean-1']);

    // Case 2: autoCleanSplat + autoDownloadAssets=false => safety guard prevents remote deletion
    const res2 = await splatClient.submitSplatTask({
      archivesRootDir: tmp,
      missionUuid,
      splatApiUrl: apiUrl,
      apiKey: 'test-key',
      preset: 'fast',
      autoDownloadAssets: false,
      autoCleanSplat: true,
      photos: [{ filename: 'DJI_0001.JPG' }, { filename: 'DJI_0002.JPG' }, { filename: 'DJI_0003.JPG' }]
    });
    assert.equal(res2.remoteCleaned, false);
    assert.deepEqual(deletedTaskIds, ['task-clean-1'], 'Must NOT delete remote task when local caching is disabled');
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
