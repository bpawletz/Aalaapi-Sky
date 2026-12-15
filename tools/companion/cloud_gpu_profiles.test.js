/**
 * tools/companion/cloud_gpu_profiles.test.js
 * Unit tests for Host-Isolated Cloud GPU Compute Profiles & Cost Guard (Issue #363)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const profiles = require('./cloud_gpu_profiles.js');

function makeTempCfg() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-cloud-gpu-'));
  return {
    dir,
    scratchConfigPath: path.join(dir, 'scratch_cfg.json'),
    userConfigPath: path.join(dir, 'user_cfg.json')
  };
}

test('cloud_gpu_profiles seeds built-in Local, Vast.ai, and RunPod profiles and builds RunPod proxy URLs', () => {
  const cfg = makeTempCfg();
  try {
    const safe = profiles.getClientSafeProfiles(cfg);
    assert.equal(safe.activeProfileId, 'local-wsl2');
    assert.equal(safe.profiles.length, 3);
    assert.deepEqual(safe.profiles.map((p) => p.id), ['local-wsl2', 'cloud-vastai', 'cloud-runpod']);

    const urls = profiles.buildRunPodUrls('abc123xyz');
    assert.equal(urls.splatApiUrl, 'https://abc123xyz-8100.proxy.runpod.net');
    assert.equal(urls.splatViewerUrl, 'https://abc123xyz-3100.proxy.runpod.net');
    assert.equal(urls.nodeodmUrl, 'https://abc123xyz-3000.proxy.runpod.net');
  } finally {
    fs.rmSync(cfg.dir, { recursive: true, force: true });
  }
});

test('upsertProfile isolates secrets on host, activates cleanly, and protects built-in profiles from deletion', () => {
  const cfg = makeTempCfg();
  try {
    const up = profiles.upsertProfile(
      {
        id: 'cloud-runpod',
        provider: 'runpod',
        podId: 'rpod99',
        splatApiKey: 'super-secret-splat-key',
        nodeodmToken: 'super-secret-odm-token',
        providerApiKey: 'rpa_secret_provider_key',
        autoStopCloudPod: true
      },
      cfg
    );
    assert.equal(up.success, true);
    assert.equal(up.profile.splatApiUrl, 'https://rpod99-8100.proxy.runpod.net');
    assert.equal(up.profile.hasProviderApiKey, true);
    assert.equal(up.profile.hasSplatApiKey, true);
    assert.equal(up.profile.hasNodeOdmToken, true);
    assert.equal(up.profile.providerApiKey, undefined, 'Raw provider API key must NEVER be exposed in client-safe profile');
    assert.equal(up.profile.splatApiKey, undefined, 'Raw Splat API key must NEVER be exposed in client-safe profile');

    const savedOdm = [];
    const savedSplat = [];
    const act = profiles.activateProfile(
      'cloud-runpod',
      {
        nodeodmClient: { saveNodeOdmConfig: (patch) => savedOdm.push(patch) },
        splatClient: { saveSplatConfig: (patch) => savedSplat.push(patch) }
      },
      cfg
    );
    assert.equal(act.success, true);
    assert.equal(act.activeProfileId, 'cloud-runpod');
    assert.equal(savedOdm[0].nodeodmUrl, 'https://rpod99-3000.proxy.runpod.net');
    assert.equal(savedOdm[0].token, 'super-secret-odm-token');
    assert.equal(savedSplat[0].splatApiUrl, 'https://rpod99-8100.proxy.runpod.net');
    assert.equal(savedSplat[0].apiKey, 'super-secret-splat-key');
    assert.equal(savedSplat[0].autoCleanSplat, true);

    // Built-in delete protection
    const delBuiltin = profiles.deleteProfile('local-wsl2', cfg);
    assert.equal(delBuiltin.success, false);

    // Custom profile create + delete
    const custom = profiles.upsertProfile({ name: 'My Lab 4090', provider: 'custom', splatApiUrl: 'https://gpu.example.com:8100' }, cfg);
    assert.equal(custom.success, true);
    assert.equal(custom.profile.id, 'my-lab-4090');
    const delCustom = profiles.deleteProfile('my-lab-4090', cfg);
    assert.equal(delCustom.success, true);
  } finally {
    fs.rmSync(cfg.dir, { recursive: true, force: true });
  }
});

test('stopCloudGpuPod invokes Vast.ai PUT, RunPod GraphQL podStop, and Custom Webhook accurately', async () => {
  const cfg = makeTempCfg();
  const requests = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url.startsWith('/graphql')) {
        res.end(JSON.stringify({ data: { podStop: { id: 'rpod-42', desiredStatus: 'EXITED' } } }));
      } else {
        res.end(JSON.stringify({ success: true }));
      }
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Local profile skips safely
    const localRes = await profiles.stopCloudGpuPod('local-wsl2', cfg);
    assert.equal(localRes.skipped, true);

    // 2. Vast.ai PUT /api/v0/instances/:id/
    profiles.upsertProfile({ id: 'cloud-vastai', provider: 'vastai', instanceId: '987654', providerApiKey: 'vast-key-1' }, cfg);
    const vastRes = await profiles.stopCloudGpuPod('cloud-vastai', { ...cfg, vastApiBaseUrl: baseUrl });
    assert.equal(vastRes.success, true);
    assert.equal(requests[0].method, 'PUT');
    assert.equal(requests[0].url, '/api/v0/instances/987654/');
    assert.equal(requests[0].auth, 'Bearer vast-key-1');
    assert.deepEqual(JSON.parse(requests[0].body), { state: 'stopped' });

    // 3. RunPod POST /graphql podStop
    profiles.upsertProfile({ id: 'cloud-runpod', provider: 'runpod', podId: 'rpod-42', providerApiKey: 'rp-key-2' }, cfg);
    const rpRes = await profiles.stopCloudGpuPod('cloud-runpod', { ...cfg, runpodApiBaseUrl: baseUrl });
    assert.equal(rpRes.success, true);
    assert.equal(requests[1].method, 'POST');
    assert.ok(requests[1].url.startsWith('/graphql?api_key=rp-key-2'));
    assert.ok(JSON.parse(requests[1].body).query.includes('podStop'));

    // 4. Custom Webhook
    profiles.upsertProfile({ id: 'my-hook', name: 'Hook Pod', provider: 'custom', shutdownWebhookUrl: `${baseUrl}/stop-hook`, providerApiKey: 'hook-tok' }, cfg);
    const hookRes = await profiles.stopCloudGpuPod('my-hook', cfg);
    assert.equal(hookRes.success, true);
    assert.equal(requests[2].method, 'POST');
    assert.equal(requests[2].url, '/stop-hook');
    assert.equal(requests[2].auth, 'Bearer hook-tok');
  } finally {
    server.close();
    fs.rmSync(cfg.dir, { recursive: true, force: true });
  }
});
