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
