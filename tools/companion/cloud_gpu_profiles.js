/**
 * tools/companion/cloud_gpu_profiles.js
 * Aalaapi Sky - Host-Isolated Cloud GPU Compute Profiles & Cost Guard (Issue #363)
 *
 * Manages named GPU compute profiles so pilots can switch seamlessly between:
 *  - Local WSL2 NVIDIA GPU (127.0.0.1:3000 / :8100 / :3100)
 *  - Remote Vast.ai Cloud GPU instances
 *  - Remote RunPod Cloud GPU pods (with Pod ID -> proxy.runpod.net URL auto-fill)
 *  - Custom remote GPU servers / webhooks
 *
 * Security:
 *  - All secrets (providerApiKey, splatApiKey, nodeodmToken) are stored exclusively
 *    in host-local gitignored config files (~/.aalaapi/companion_config.json & scratch/)
 *    and are NEVER echoed back to browser clients.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');

const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const CONFIG_FILE = path.join(SCRATCH_DIR, 'companion_config.json');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');

const VALID_PROVIDERS = new Set(['local', 'vastai', 'runpod', 'custom']);
const BUILTIN_PROFILE_IDS = new Set(['local-wsl2', 'cloud-vastai', 'cloud-runpod']);

function getDefaultProfiles() {
  return [
    {
      id: 'local-wsl2',
      name: 'Local WSL2 GPU',
      provider: 'local',
      builtin: true,
      nodeodmUrl: 'http://127.0.0.1:3000',
      splatApiUrl: 'http://127.0.0.1:8100',
      splatViewerUrl: 'http://127.0.0.1:3100',
      nodeodmToken: '',
      splatApiKey: '',
      providerApiKey: '',
      instanceId: '',
      podId: '',
      shutdownWebhookUrl: '',
      autoCleanNodeOdm: false,
      autoCleanSplat: false,
      autoStopCloudPod: false,
      idleShutdownMinutes: 0
    },
    {
      id: 'cloud-vastai',
      name: 'Vast.ai Cloud GPU',
      provider: 'vastai',
      builtin: true,
      nodeodmUrl: '',
      splatApiUrl: '',
      splatViewerUrl: '',
      nodeodmToken: '',
      splatApiKey: '',
      providerApiKey: '',
      instanceId: '',
      podId: '',
      shutdownWebhookUrl: '',
      autoCleanNodeOdm: true,
      autoCleanSplat: true,
      autoStopCloudPod: false,
      idleShutdownMinutes: 15
    },
    {
      id: 'cloud-runpod',
      name: 'RunPod Cloud GPU',
      provider: 'runpod',
      builtin: true,
      nodeodmUrl: '',
      splatApiUrl: '',
      splatViewerUrl: '',
      nodeodmToken: '',
      splatApiKey: '',
      providerApiKey: '',
      instanceId: '',
      podId: '',
      shutdownWebhookUrl: '',
      autoCleanNodeOdm: true,
      autoCleanSplat: true,
      autoStopCloudPod: false,
      idleShutdownMinutes: 15
    }
  ];
}

function normalizeOptionalUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  return withProto.replace(/\/+$/, '');
}

function sanitizeProfileId(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function buildRunPodUrls(podId) {
  const clean = String(podId || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!clean) {
    return { splatApiUrl: '', splatViewerUrl: '', nodeodmUrl: '' };
  }
  return {
    splatApiUrl: `https://${clean}-8100.proxy.runpod.net`,
    splatViewerUrl: `https://${clean}-3100.proxy.runpod.net`,
    nodeodmUrl: `https://${clean}-3000.proxy.runpod.net`
  };
}

function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  return `${s.slice(0, 3)}••••${s.slice(-3)}`;
}

function readRawConfig(options = {}) {
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;
  let userCfg = {};
  let scratchCfg = {};
  try {
    if (fs.existsSync(userPath)) userCfg = JSON.parse(fs.readFileSync(userPath, 'utf8')) || {};
  } catch (_) {}
  try {
    if (fs.existsSync(scratchPath)) scratchCfg = JSON.parse(fs.readFileSync(scratchPath, 'utf8')) || {};
  } catch (_) {}
  return Object.assign({}, userCfg, scratchCfg);
}

function writeConfigPatch(patch, options = {}) {
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;
  for (const cfgPath of [userPath, scratchPath]) {
    try {
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      let existing = {};
      if (fs.existsSync(cfgPath)) {
        existing = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {};
      }
      const next = Object.assign({}, existing, patch);
      fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), 'utf8');
    } catch (_) {}
  }
}

function getProfileStore(options = {}) {
  const raw = readRawConfig(options);
  const defaults = getDefaultProfiles();
  const savedMap = new Map();
  if (Array.isArray(raw.cloudGpuProfiles)) {
    for (const p of raw.cloudGpuProfiles) {
      if (p && p.id) savedMap.set(String(p.id), p);
    }
  }

  const merged = [];
  for (const def of defaults) {
    const saved = savedMap.get(def.id);
    merged.push(saved ? Object.assign({}, def, saved, { id: def.id, builtin: true }) : def);
    savedMap.delete(def.id);
  }
  for (const custom of savedMap.values()) {
    merged.push(Object.assign({
      provider: 'custom',
      builtin: false,
      nodeodmUrl: '',
      splatApiUrl: '',
      splatViewerUrl: '',
      nodeodmToken: '',
      splatApiKey: '',
      providerApiKey: '',
      instanceId: '',
      podId: '',
      shutdownWebhookUrl: '',
      autoCleanNodeOdm: true,
      autoCleanSplat: true,
      autoStopCloudPod: false,
      idleShutdownMinutes: 15
    }, custom, { builtin: false }));
  }

  const activeProfileId = (raw.activeGpuProfileId && merged.some((p) => p.id === raw.activeGpuProfileId))
    ? raw.activeGpuProfileId
    : 'local-wsl2';

  return {
    activeProfileId,
    profiles: merged
  };
}

function toClientSafeProfile(p) {
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    provider: p.provider,
    builtin: Boolean(p.builtin),
    nodeodmUrl: p.nodeodmUrl || '',
    splatApiUrl: p.splatApiUrl || '',
    splatViewerUrl: p.splatViewerUrl || '',
    hasNodeOdmToken: Boolean(p.nodeodmToken),
    maskedNodeOdmToken: maskSecret(p.nodeodmToken),
    hasSplatApiKey: Boolean(p.splatApiKey),
    maskedSplatApiKey: maskSecret(p.splatApiKey),
    hasProviderApiKey: Boolean(p.providerApiKey),
    maskedProviderApiKey: maskSecret(p.providerApiKey),
    instanceId: p.instanceId || '',
    podId: p.podId || '',
    shutdownWebhookUrl: p.shutdownWebhookUrl || '',
    autoCleanNodeOdm: Boolean(p.autoCleanNodeOdm),
    autoCleanSplat: Boolean(p.autoCleanSplat),
    autoStopCloudPod: Boolean(p.autoStopCloudPod),
    idleShutdownMinutes: Number.isFinite(Number(p.idleShutdownMinutes)) ? Math.max(0, Math.round(Number(p.idleShutdownMinutes))) : 0
  };
}

function getClientSafeProfiles(options = {}) {
  const store = getProfileStore(options);
  return {
    activeProfileId: store.activeProfileId,
    profiles: store.profiles.map(toClientSafeProfile)
  };
}

function upsertProfile(input = {}, options = {}) {
  const store = getProfileStore(options);
  const id = sanitizeProfileId(input.id || input.name || `cloud-${Date.now().toString(36)}`);
  if (!id) {
    return { success: false, error: 'Profile id or name is required' };
  }

  const existingIdx = store.profiles.findIndex((p) => p.id === id);
  const existing = existingIdx >= 0 ? store.profiles[existingIdx] : null;
  const providerRaw = String(input.provider || existing?.provider || 'custom').toLowerCase();
  const provider = VALID_PROVIDERS.has(providerRaw) ? providerRaw : 'custom';

  const podId = input.podId !== undefined ? String(input.podId || '').trim() : (existing?.podId || '');
  const autoUrls = (provider === 'runpod' && podId && !input.splatApiUrl && !existing?.splatApiUrl)
    ? buildRunPodUrls(podId)
    : {};

  const resolveSecret = (newVal, clearFlag, oldVal) => {
    if (clearFlag === true) return '';
    if (newVal !== undefined && newVal !== null && String(newVal).trim().length > 0) {
      return String(newVal).trim();
    }
    return oldVal || '';
  };

  const nextProfile = {
    id,
    name: String(input.name || existing?.name || id).trim().slice(0, 80),
    provider,
    builtin: BUILTIN_PROFILE_IDS.has(id),
    nodeodmUrl: input.nodeodmUrl !== undefined
      ? normalizeOptionalUrl(input.nodeodmUrl)
      : (existing?.nodeodmUrl || autoUrls.nodeodmUrl || ''),
    splatApiUrl: input.splatApiUrl !== undefined
      ? normalizeOptionalUrl(input.splatApiUrl)
      : (existing?.splatApiUrl || autoUrls.splatApiUrl || ''),
    splatViewerUrl: input.splatViewerUrl !== undefined
      ? normalizeOptionalUrl(input.splatViewerUrl)
      : (existing?.splatViewerUrl || autoUrls.splatViewerUrl || ''),
    nodeodmToken: resolveSecret(input.nodeodmToken, input.clearNodeOdmToken, existing?.nodeodmToken),
    splatApiKey: resolveSecret(input.splatApiKey, input.clearSplatApiKey, existing?.splatApiKey),
    providerApiKey: resolveSecret(input.providerApiKey, input.clearProviderApiKey, existing?.providerApiKey),
    instanceId: input.instanceId !== undefined ? String(input.instanceId || '').trim() : (existing?.instanceId || ''),
    podId,
    shutdownWebhookUrl: input.shutdownWebhookUrl !== undefined
      ? normalizeOptionalUrl(input.shutdownWebhookUrl)
      : (existing?.shutdownWebhookUrl || ''),
    autoCleanNodeOdm: input.autoCleanNodeOdm !== undefined ? Boolean(input.autoCleanNodeOdm) : Boolean(existing?.autoCleanNodeOdm),
    autoCleanSplat: input.autoCleanSplat !== undefined ? Boolean(input.autoCleanSplat) : Boolean(existing?.autoCleanSplat),
    autoStopCloudPod: input.autoStopCloudPod !== undefined ? Boolean(input.autoStopCloudPod) : Boolean(existing?.autoStopCloudPod),
    idleShutdownMinutes: input.idleShutdownMinutes !== undefined
      ? Math.max(0, Math.round(Number(input.idleShutdownMinutes) || 0))
      : (existing?.idleShutdownMinutes || 0)
  };

  const nextList = store.profiles.slice();
  if (existingIdx >= 0) {
    nextList[existingIdx] = nextProfile;
  } else {
    nextList.push(nextProfile);
  }

  writeConfigPatch({ cloudGpuProfiles: nextList }, options);
  return {
    success: true,
    profile: toClientSafeProfile(nextProfile),
    ...getClientSafeProfiles(options)
  };
}

function deleteProfile(profileId, options = {}) {
  const id = sanitizeProfileId(profileId);
  if (!id) return { success: false, error: 'Missing profileId' };
  if (BUILTIN_PROFILE_IDS.has(id)) {
    return { success: false, error: `Cannot delete built-in profile "${id}"` };
  }
  const store = getProfileStore(options);
  const nextList = store.profiles.filter((p) => p.id !== id);
  if (nextList.length === store.profiles.length) {
    return { success: false, error: `Profile "${id}" not found` };
  }
  const nextActive = store.activeProfileId === id ? 'local-wsl2' : store.activeProfileId;
  writeConfigPatch({ cloudGpuProfiles: nextList, activeGpuProfileId: nextActive }, options);
  return {
    success: true,
    deletedId: id,
    ...getClientSafeProfiles(options)
  };
}

function activateProfile(profileId, deps = {}, options = {}) {
  const store = getProfileStore(options);
  const target = store.profiles.find((p) => p.id === profileId);
  if (!target) {
    return { success: false, error: `GPU profile "${profileId}" not found` };
  }

  writeConfigPatch({ activeGpuProfileId: target.id }, options);

  // Sync NodeODM & Splat active host configs when URLs/keys are configured on the profile
  if (deps.nodeodmClient && typeof deps.nodeodmClient.saveNodeOdmConfig === 'function') {
    const odmPatch = {};
    if (target.nodeodmUrl) odmPatch.nodeodmUrl = target.nodeodmUrl;
    if (target.nodeodmToken) odmPatch.token = target.nodeodmToken;
    if (Object.keys(odmPatch).length > 0) {
      deps.nodeodmClient.saveNodeOdmConfig(odmPatch, options);
    }
  }

  if (deps.splatClient && typeof deps.splatClient.saveSplatConfig === 'function') {
    const splatPatch = { autoCleanSplat: Boolean(target.autoCleanSplat) };
    if (target.splatApiUrl) splatPatch.splatApiUrl = target.splatApiUrl;
    if (target.splatViewerUrl) splatPatch.splatViewerUrl = target.splatViewerUrl;
    if (target.splatApiKey) splatPatch.apiKey = target.splatApiKey;
    deps.splatClient.saveSplatConfig(splatPatch, options);
  }

  return {
    success: true,
    activeProfile: toClientSafeProfile(target),
    ...getClientSafeProfiles(options)
  };
}

function defaultHttpJsonRequest(targetUrl, { method = 'POST', headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === 'https:' ? https : http;
    const payloadStr = body === null || body === undefined
      ? ''
      : (typeof body === 'string' ? body : JSON.stringify(body));
    const reqHeaders = Object.assign(
      payloadStr ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payloadStr) } : {},
      headers
    );

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch (_) {}
          resolve({ statusCode: res.statusCode || 0, text, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Request timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    if (payloadStr) req.write(payloadStr);
    req.end();
  });
}

/**
 * Stop an ephemeral Cloud GPU pod/instance (Cost Guard, Issue #363).
 * Supports Vast.ai REST API, RunPod GraphQL podStop, and Custom Webhook.
 */
async function stopCloudGpuPod(profileId = null, options = {}) {
  const store = getProfileStore(options);
  const targetId = profileId || store.activeProfileId;
  const profile = store.profiles.find((p) => p.id === targetId);
  if (!profile) {
    return { success: false, error: `GPU profile "${targetId}" not found` };
  }
  if (profile.provider === 'local') {
    return { success: false, skipped: true, reason: 'Local WSL2 GPU profile does not support cloud pod shutdown.' };
  }

  const httpFn = typeof options.httpRequestFn === 'function' ? options.httpRequestFn : defaultHttpJsonRequest;
  const dryRun = Boolean(options.dryRun);

  if (profile.provider === 'vastai') {
    const instanceId = String(options.instanceId || profile.instanceId || '').trim();
    const apiKey = String(options.providerApiKey || profile.providerApiKey || process.env.VAST_API_KEY || '').trim();
    if (!instanceId || !apiKey) {
      return { success: false, error: 'Vast.ai shutdown requires instanceId and host-stored providerApiKey (or VAST_API_KEY).' };
    }
    const baseUrl = normalizeOptionalUrl(options.vastApiBaseUrl || 'https://console.vast.ai');
    const url = `${baseUrl}/api/v0/instances/${encodeURIComponent(instanceId)}/`;
    if (dryRun) {
      return { success: true, dryRun: true, provider: 'vastai', instanceId, url };
    }
    const res = await httpFn(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: { state: 'stopped' }
    });
    const ok = res.statusCode >= 200 && res.statusCode < 300;
    return {
      success: ok,
      provider: 'vastai',
      profileId: profile.id,
      instanceId,
      statusCode: res.statusCode,
      error: ok ? null : `Vast.ai stop failed (HTTP ${res.statusCode}): ${String(res.text || '').slice(0, 180)}`
    };
  }

  if (profile.provider === 'runpod') {
    const podId = String(options.podId || profile.podId || '').trim();
    const apiKey = String(options.providerApiKey || profile.providerApiKey || process.env.RUNPOD_API_KEY || '').trim();
    if (!podId || !apiKey) {
      return { success: false, error: 'RunPod shutdown requires podId and host-stored providerApiKey (or RUNPOD_API_KEY).' };
    }
    const baseUrl = normalizeOptionalUrl(options.runpodApiBaseUrl || 'https://api.runpod.io');
    const url = `${baseUrl}/graphql?api_key=${encodeURIComponent(apiKey)}`;
    const query = 'mutation StopPod($input: PodStopInput!) { podStop(input: $input) { id desiredStatus } }';
    const body = { query, variables: { input: { podId } } };
    if (dryRun) {
      return { success: true, dryRun: true, provider: 'runpod', podId, url: `${baseUrl}/graphql` };
    }
    const res = await httpFn(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body
    });
    const hasGqlErrors = Array.isArray(res.json?.errors) && res.json.errors.length > 0;
    const ok = res.statusCode >= 200 && res.statusCode < 300 && !hasGqlErrors;
    return {
      success: ok,
      provider: 'runpod',
      profileId: profile.id,
      podId,
      statusCode: res.statusCode,
      error: ok ? null : (hasGqlErrors ? res.json.errors[0].message : `RunPod stop failed (HTTP ${res.statusCode})`)
    };
  }

  // Custom webhook shutdown
  const webhookUrl = normalizeOptionalUrl(options.shutdownWebhookUrl || profile.shutdownWebhookUrl);
  if (!webhookUrl) {
    return { success: false, error: 'Custom profile requires shutdownWebhookUrl to stop the remote pod.' };
  }
  const apiKey = String(options.providerApiKey || profile.providerApiKey || '').trim();
  if (dryRun) {
    return { success: true, dryRun: true, provider: 'custom', url: webhookUrl };
  }
  const res = await httpFn(webhookUrl, {
    method: 'POST',
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    body: { action: 'stop', profileId: profile.id, reason: options.reason || 'aalaapi_cost_guard' }
  });
  const ok = res.statusCode >= 200 && res.statusCode < 300;
  return {
    success: ok,
    provider: 'custom',
    profileId: profile.id,
    statusCode: res.statusCode,
    error: ok ? null : `Shutdown webhook failed (HTTP ${res.statusCode})`
  };
}

module.exports = {
  VALID_PROVIDERS,
  BUILTIN_PROFILE_IDS,
  buildRunPodUrls,
  getProfileStore,
  getClientSafeProfiles,
  upsertProfile,
  deleteProfile,
  activateProfile,
  stopCloudGpuPod
};
