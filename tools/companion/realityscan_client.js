/**
 * tools/companion/realityscan_client.js
 * Aalaapi Sky - Epic Games RealityScan Desktop Integration Client (Issue #377)
 *
 * Integrates Aalaapi-Sky's Companion Bridge with Epic Games RealityScan Desktop
 * (formerly RealityCapture) via two transports and two execution modes:
 *   Transports:
 *     1. Local CLI (`RealityScan.exe` / legacy `RealityCapture.exe` / Linux CLI)
 *        with zero-copy `.rscmd` command scripts pointing directly at clean mission photos
 *     2. Remote Command Plugin (REST endpoint on a networked workstation/server)
 *        with host-isolated auth token storage (never sent to browser localStorage)
 *   Execution Modes:
 *     1. Interactive GUI Handoff — loads clean photos (+ optional GCPs), optionally aligns,
 *        saves `.rsproj`, and opens the RealityScan Desktop GUI for visual editing
 *     2. Headless Auto-Build (`-headless`) — queued via gpu_queue.js, streams live progress
 *        & logs over SSE, and exports `.rsproj`, `.glb` (3D Digital Twin), and GeoTIFF
 *        Orthomosaic + DSM (2D Map) into the local mission archive
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const DEFAULT_ARCHIVES_DIR = path.join(SCRATCH_DIR, 'mission_archives');
const CONFIG_FILE = path.join(SCRATCH_DIR, 'companion_config.json');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');

const DEFAULT_REMOTE_URL = 'http://127.0.0.1:8080';

const DEFAULT_EXE_CANDIDATES = Object.freeze([
  'C:\\Program Files\\Epic Games\\RealityScan\\RealityScan.exe',
  'C:\\Program Files\\Epic Games\\RealityScan_2.0\\RealityScan.exe',
  'C:\\Program Files\\Capturing Reality\\RealityCapture\\RealityCapture.exe',
  '/opt/RealityScan/RealityScan',
  '/usr/local/bin/RealityScan'
]);

const REALITYSCAN_TRANSPORTS = Object.freeze({
  local: { label: 'Local CLI (RealityScan.exe — Zero-Copy)' },
  remote: { label: 'Remote Command Plugin (REST Endpoint)' }
});

const REALITYSCAN_EXEC_MODES = Object.freeze({
  interactive: { label: 'Interactive GUI Handoff (Open in RealityScan)' },
  headless: { label: 'Headless Auto-Build (-headless CLI)' }
});

const REALITYSCAN_PRESETS = Object.freeze({
  'open-only': {
    label: 'Open Photos & Save .rsproj (GUI Handoff)',
    align: false,
    modelDetail: null,
    texture: false,
    exportGlb: false,
    exportOrtho: false,
    exportDsm: false,
    recommendedMode: 'interactive'
  },
  'align-only': {
    label: 'Align + Auto Region + Save .rsproj',
    align: true,
    modelDetail: null,
    texture: false,
    exportGlb: false,
    exportOrtho: false,
    exportDsm: false,
    recommendedMode: 'interactive'
  },
  'draft-glb': {
    label: 'Fast Draft 3D Mesh (.GLB + .rsproj)',
    align: true,
    modelDetail: 'preview',
    texture: true,
    exportGlb: true,
    exportOrtho: false,
    exportDsm: false,
    recommendedMode: 'headless'
  },
  'normal-glb-ortho': {
    label: 'Normal 3D Mesh (.GLB) + Ortho + DSM + .rsproj',
    align: true,
    modelDetail: 'normal',
    texture: true,
    exportGlb: true,
    exportOrtho: true,
    exportDsm: true,
    recommendedMode: 'headless'
  },
  'high-detail-glb': {
    label: 'High-Detail 3D Mesh (.GLB) + Ortho + DSM + .rsproj',
    align: true,
    modelDetail: 'high',
    texture: true,
    exportGlb: true,
    exportOrtho: true,
    exportDsm: true,
    recommendedMode: 'headless'
  }
});

const REALITYSCAN_DUAL_PASS_MODES = Object.freeze({
  'mesh-day-tex-night-fallback': {
    label: 'Blue Hour / Day Mesh + Night Texture (0.05 Fallback — No Black Mesh)',
    geoMeshing: true,
    geoTexturing: true,
    geoTextureWeight: 0.05,
    activeMeshing: false,
    activeTexturing: true,
    activeTextureWeight: 1
  },
  'mesh-day-tex-night': {
    label: 'Blue Hour / Day Mesh + Night Texture (Strict — No Geo Texture)',
    geoMeshing: true,
    geoTexturing: false,
    activeMeshing: false,
    activeTexturing: true
  },
  'mesh-both-tex-night': {
    label: 'Both Passes Mesh + Night Texture',
    geoMeshing: true,
    geoTexturing: false,
    activeMeshing: true,
    activeTexturing: true
  },
  'mesh-both-tex-both': {
    label: 'Blend Both Passes (Fill Roof Gaps)',
    geoMeshing: true,
    geoTexturing: true,
    activeMeshing: true,
    activeTexturing: true
  }
});

const DUAL_PASS_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.dng']);

let activeRealityScanJob = null;
let activeChildProcess = null;
let activeAbortController = null;

function sanitizeSegment(val, fallback = 'mission') {
  return String(val || fallback).replace(/[^a-zA-Z0-9._-]/g, '_');
}

function normalizeRemoteUrl(rawUrl, fallback = DEFAULT_REMOTE_URL) {
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  const withProto = /^https?:\/\//i.test(s) ? s : `http://${s}`;
  return withProto.replace(/\/+$/, '');
}

function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}...${s.slice(-3)}`;
}

function quoteCmdArg(p) {
  return `"${String(p || '').replace(/"/g, '\\"')}"`;
}

/**
 * Scan Epic Games Launcher .item manifests and common multi-drive Epic Games / Capturing Reality
 * folders (e.g., C:\Program Files\Epic Games\RealityScan_2.2\RealityScan.exe or
 * D:\Epic Games\RealityScan_2.2\RealityScan.exe) to auto-discover RealityScan Desktop.
 */
function discoverRealityScanCandidates(options = {}) {
  const found = [];
  const manifestsDir = options.manifestsDir !== undefined
    ? options.manifestsDir
    : (process.platform === 'win32' ? 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests' : '');

  // 1. Epic Games Launcher .item JSON manifests (exact InstallLocation regardless of drive/version)
  if (manifestsDir && fs.existsSync(manifestsDir)) {
    try {
      const files = fs.readdirSync(manifestsDir).filter(f => f.toLowerCase().endsWith('.item'));
      for (const f of files) {
        try {
          const item = JSON.parse(fs.readFileSync(path.join(manifestsDir, f), 'utf8'));
          const display = String(item?.DisplayName || item?.AppName || '').toLowerCase();
          const installLoc = String(item?.InstallLocation || '').trim();
          const launchExe = String(item?.LaunchExecutable || '').trim();
          if (installLoc && (display.includes('realityscan') || display.includes('realitycapture') || installLoc.toLowerCase().includes('realityscan'))) {
            if (launchExe) found.push(path.join(installLoc, launchExe));
            found.push(path.join(installLoc, 'RealityScan.exe'));
            found.push(path.join(installLoc, 'RealityCapture.exe'));
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  // 2. Scan common Windows drives & Epic Games / Capturing Reality directories for versioned subfolders (e.g. RealityScan_2.2)
  const scanRoots = Array.isArray(options.scanRoots)
    ? options.scanRoots
    : (process.platform === 'win32'
      ? ['C:', 'D:', 'E:', 'F:', 'G:'].flatMap(drv => [
          `${drv}\\Program Files\\Epic Games`,
          `${drv}\\Epic Games`,
          `${drv}\\Program Files\\Capturing Reality`,
          `${drv}\\Capturing Reality`
        ])
      : ['/opt', '/usr/local/bin']);

  for (const root of scanRoots) {
    try {
      if (!root || !fs.existsSync(root)) continue;
      const entries = fs.readdirSync(root, { withFileTypes: true })
        .filter(d => d.isDirectory() && /^(realityscan|realitycapture)/i.test(d.name))
        .map(d => d.name)
        // Sort descending so newer versioned folders (e.g. RealityScan_2.2) are preferred over older ones
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' }));
      for (const dirName of entries) {
        found.push(path.join(root, dirName, 'RealityScan.exe'));
        found.push(path.join(root, dirName, 'RealityCapture.exe'));
        found.push(path.join(root, dirName, 'RealityScan'));
      }
    } catch (_) {}
  }

  return found;
}

/**
 * Auto-detect an installed RealityScan Desktop (or legacy RealityCapture) executable.
 */
function detectRealityScanExecutable(customPath = '', extraCandidates = [], discoverOpts = {}) {
  const candidates = [];
  const trimmedCustom = String(customPath || '').trim();
  if (trimmedCustom) candidates.push(trimmedCustom);
  if (process.env.REALITYSCAN_EXE_PATH) candidates.push(String(process.env.REALITYSCAN_EXE_PATH).trim());
  for (const c of extraCandidates) {
    if (c) candidates.push(String(c).trim());
  }
  for (const c of discoverRealityScanCandidates(discoverOpts)) {
    candidates.push(c);
  }
  for (const c of DEFAULT_EXE_CANDIDATES) {
    candidates.push(c);
  }

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const lower = path.basename(candidate).toLowerCase();
        return {
          found: true,
          executablePath: candidate,
          flavor: lower.includes('realitycapture') ? 'RealityCapture (Legacy)' : 'RealityScan Desktop'
        };
      }
    } catch (_) {}
  }

  return {
    found: false,
    executablePath: trimmedCustom || DEFAULT_EXE_CANDIDATES[0],
    flavor: 'RealityScan Desktop'
  };
}

/**
 * Load RealityScan configuration from env vars, ~/.aalaapi/companion_config.json,
 * or gitignored scratch/companion_config.json.
 */
function getRealityScanConfig(options = {}) {
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;

  let scratchCfg = {};
  try {
    if (fs.existsSync(scratchPath)) {
      scratchCfg = JSON.parse(fs.readFileSync(scratchPath, 'utf8')) || {};
    }
  } catch (_) {}

  let userCfg = {};
  try {
    if (fs.existsSync(userPath)) {
      userCfg = JSON.parse(fs.readFileSync(userPath, 'utf8')) || {};
    }
  } catch (_) {}

  const merged = Object.assign({}, userCfg, scratchCfg);
  const envExe = options.ignoreEnv ? '' : (process.env.REALITYSCAN_EXE_PATH || '');
  const envRemoteUrl = options.ignoreEnv ? '' : (process.env.REALITYSCAN_REMOTE_URL || '');
  const envRemoteToken = options.ignoreEnv ? '' : (process.env.REALITYSCAN_REMOTE_TOKEN || '');

  const transport = REALITYSCAN_TRANSPORTS[merged.realityscanTransport] ? merged.realityscanTransport : 'local';
  const executionMode = REALITYSCAN_EXEC_MODES[merged.realityscanExecutionMode] ? merged.realityscanExecutionMode : 'interactive';
  const preset = REALITYSCAN_PRESETS[merged.realityscanPreset] ? merged.realityscanPreset : 'normal-glb-ortho';

  const detected = detectRealityScanExecutable(envExe || merged.realityscanExecutablePath || '');

  return {
    transport,
    executionMode,
    preset,
    executablePath: String(envExe || merged.realityscanExecutablePath || detected.executablePath || '').trim(),
    remoteUrl: normalizeRemoteUrl(envRemoteUrl || merged.realityscanRemoteUrl, DEFAULT_REMOTE_URL),
    remoteToken: String(envRemoteToken || merged.realityscanRemoteToken || '').trim(),
    excludeQuarantined: merged.realityscanExcludeQuarantined !== undefined ? Boolean(merged.realityscanExcludeQuarantined) : true,
    includeGcpList: merged.realityscanIncludeGcpList !== undefined ? Boolean(merged.realityscanIncludeGcpList) : true,
    autoImportGlb: merged.realityscanAutoImportGlb !== undefined ? Boolean(merged.realityscanAutoImportGlb) : true,
    autoImportOrtho: merged.realityscanAutoImportOrtho !== undefined ? Boolean(merged.realityscanAutoImportOrtho) : true
  };
}

function getClientSafeRealityScanConfig(options = {}) {
  const cfg = getRealityScanConfig(options);
  return {
    transport: cfg.transport,
    executionMode: cfg.executionMode,
    preset: cfg.preset,
    executablePath: cfg.executablePath,
    remoteUrl: cfg.remoteUrl,
    hasRemoteToken: Boolean(cfg.remoteToken),
    maskedRemoteToken: maskSecret(cfg.remoteToken),
    excludeQuarantined: cfg.excludeQuarantined,
    includeGcpList: cfg.includeGcpList,
    autoImportGlb: cfg.autoImportGlb,
    autoImportOrtho: cfg.autoImportOrtho
  };
}

function saveRealityScanConfig(updates = {}, options = {}) {
  const current = getRealityScanConfig(options);
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;

  const nextTransport = (updates.transport && REALITYSCAN_TRANSPORTS[updates.transport])
    ? updates.transport
    : current.transport;
  const nextExecMode = (updates.executionMode && REALITYSCAN_EXEC_MODES[updates.executionMode])
    ? updates.executionMode
    : current.executionMode;
  const nextPreset = (updates.preset && REALITYSCAN_PRESETS[updates.preset])
    ? updates.preset
    : current.preset;
  const nextExePath = updates.executablePath !== undefined
    ? String(updates.executablePath || '').trim()
    : current.executablePath;
  const nextRemoteUrl = updates.remoteUrl !== undefined
    ? normalizeRemoteUrl(updates.remoteUrl, DEFAULT_REMOTE_URL)
    : current.remoteUrl;

  let nextRemoteToken = current.remoteToken;
  if (updates.clearRemoteToken === true) {
    nextRemoteToken = '';
  } else if (updates.remoteToken !== undefined && updates.remoteToken !== null) {
    const t = String(updates.remoteToken).trim();
    if (t.length > 0) nextRemoteToken = t;
  }

  const nextExcludeQuarantined = updates.excludeQuarantined !== undefined
    ? Boolean(updates.excludeQuarantined)
    : current.excludeQuarantined;
  const nextIncludeGcpList = updates.includeGcpList !== undefined
    ? Boolean(updates.includeGcpList)
    : current.includeGcpList;
  const nextAutoImportGlb = updates.autoImportGlb !== undefined
    ? Boolean(updates.autoImportGlb)
    : current.autoImportGlb;
  const nextAutoImportOrtho = updates.autoImportOrtho !== undefined
    ? Boolean(updates.autoImportOrtho)
    : current.autoImportOrtho;

  const persistToFile = (filePath) => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      let existing = {};
      if (fs.existsSync(filePath)) {
        try {
          existing = JSON.parse(fs.readFileSync(filePath, 'utf8')) || {};
        } catch (_) {}
      }
      existing.realityscanTransport = nextTransport;
      existing.realityscanExecutionMode = nextExecMode;
      existing.realityscanPreset = nextPreset;
      existing.realityscanExecutablePath = nextExePath;
      existing.realityscanRemoteUrl = nextRemoteUrl;
      existing.realityscanRemoteToken = nextRemoteToken;
      existing.realityscanExcludeQuarantined = nextExcludeQuarantined;
      existing.realityscanIncludeGcpList = nextIncludeGcpList;
      existing.realityscanAutoImportGlb = nextAutoImportGlb;
      existing.realityscanAutoImportOrtho = nextAutoImportOrtho;
      fs.writeFileSync(filePath, JSON.stringify(existing, null, 2), 'utf8');
    } catch (_) {}
  };

  persistToFile(scratchPath);
  if (!options.skipUserConfig) {
    persistToFile(userPath);
  }

  return getClientSafeRealityScanConfig(options);
}

/**
 * Simple JSON HTTP/HTTPS helper for Remote Command Plugin REST endpoints.
 */
function httpJsonRequest(targetUrl, opts = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      reject(new Error(`Invalid RealityScan remote URL: ${targetUrl}`));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const method = (opts.method || 'GET').toUpperCase();
    const bodyStr = opts.body !== undefined
      ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body))
      : null;

    const headers = Object.assign(
      { Accept: 'application/json' },
      bodyStr !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) } : {},
      opts.headers || {}
    );

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
        timeout: Number(opts.timeoutMs) || 5000
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = raw ? JSON.parse(raw) : null; } catch (_) {}
          resolve({
            statusCode: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            body: raw,
            json
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Timeout connecting to ${targetUrl}`));
    });
    req.on('error', (err) => reject(err));

    if (opts.signal) {
      if (opts.signal.aborted) {
        req.destroy(new Error('Aborted'));
        return;
      }
      opts.signal.addEventListener('abort', () => req.destroy(new Error('Aborted')), { once: true });
    }

    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

/**
 * Probe either the local RealityScan Desktop executable or the Remote Command Plugin REST server.
 */
async function probeRealityScan(options = {}) {
  const cfg = getRealityScanConfig(options);
  const transport = (options.transport && REALITYSCAN_TRANSPORTS[options.transport])
    ? options.transport
    : cfg.transport;

  if (transport === 'remote') {
    const remoteUrl = normalizeRemoteUrl(options.remoteUrl || cfg.remoteUrl, DEFAULT_REMOTE_URL);
    const token = options.remoteToken !== undefined ? String(options.remoteToken || '').trim() : cfg.remoteToken;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const probePaths = ['/node/status', '/api/status', '/health', '/'];
    let lastError = null;
    for (const p of probePaths) {
      try {
        const res = await httpJsonRequest(`${remoteUrl}${p}`, {
          method: 'GET',
          headers,
          timeoutMs: Number(options.timeoutMs) || 4000
        });
        if (res.ok || res.statusCode === 401 || res.statusCode === 403) {
          return {
            online: res.ok,
            transport: 'remote',
            remoteUrl,
            authRequired: res.statusCode === 401 || res.statusCode === 403,
            statusCode: res.statusCode,
            endpoint: p,
            flavor: 'RealityScan Remote Command (REST)',
            version: res.json?.version || res.json?.engineVersion || null,
            message: res.ok
              ? `Remote Command endpoint reachable (${p})`
              : `Remote Command endpoint responded HTTP ${res.statusCode} (check token)`
          };
        }
      } catch (err) {
        lastError = err;
      }
    }
    return {
      online: false,
      transport: 'remote',
      remoteUrl,
      flavor: 'RealityScan Remote Command (REST)',
      error: lastError ? lastError.message : 'Remote Command endpoint unreachable',
      message: `Cannot reach RealityScan Remote Command at ${remoteUrl}`
    };
  }

  const exeOverride = options.executablePath !== undefined ? options.executablePath : cfg.executablePath;
  const det = detectRealityScanExecutable(exeOverride);
  return {
    online: det.found,
    transport: 'local',
    executablePath: det.executablePath,
    flavor: det.flavor,
    platform: process.platform,
    message: det.found
      ? `${det.flavor} detected at ${det.executablePath}`
      : `RealityScan executable not found. Install RealityScan Desktop or set executable path.`
  };
}

/**
 * Resolve clean (non-quarantined) mission photo files on disk from mission archives.
 */
function resolveCleanMissionPhotos(missionUuid, options = {}) {
  const archivesRoot = options.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const excludeQuarantined = options.excludeQuarantined !== false;
  const rawUuid = String(missionUuid || '').trim();
  const isSafeLiteralSegment = Boolean(rawUuid && !rawUuid.includes('..') && !rawUuid.includes('/') && !rawUuid.includes('\\'));
  const literalDir = isSafeLiteralSegment ? path.join(archivesRoot, rawUuid) : null;
  const safeUuid = sanitizeSegment(missionUuid, 'mission');
  const mDir = (literalDir && fs.existsSync(literalDir)) ? literalDir : path.join(archivesRoot, safeUuid);
  const rawDirs = [path.join(mDir, 'photos', 'raw'), path.join(mDir, 'raw')];
  const prevDirs = [path.join(mDir, 'photos', 'previews'), path.join(mDir, 'previews')];

  let sourcePhotos = Array.isArray(options.photos) ? options.photos : [];
  if (sourcePhotos.length === 0) {
    const manifestPath = path.join(mDir, 'inspection_manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (Array.isArray(m.photos)) sourcePhotos = m.photos;
      } catch (_) {}
    }
  }

  const totalPhotos = sourcePhotos.length;
  const filtered = excludeQuarantined
    ? sourcePhotos.filter(p => p && p.includedIn3d !== false && !p.quarantined)
    : sourcePhotos.filter(Boolean);
  const quarantinedSkipped = Math.max(0, totalPhotos - filtered.length);

  const resolvedPhotos = [];
  filtered.forEach((p, idx) => {
    const filename = path.basename(
      p.filename || p.fileName || p.photoId || p.id || `DJI_${String(idx + 1).padStart(4, '0')}.JPG`
    );
    const candidates = [
      p.filePath,
      p.rawPath,
      ...rawDirs.map(d => path.join(d, filename)),
      ...prevDirs.map(d => path.join(d, filename))
    ].filter(Boolean);

    let resolvedPath = null;
    let size = 0;
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) {
          const st = fs.statSync(c);
          if (st.isFile() && st.size > 0) {
            resolvedPath = path.resolve(c);
            size = st.size;
            break;
          }
        }
      } catch (_) {}
    }

    if (resolvedPath) {
      resolvedPhotos.push({
        filename,
        filePath: resolvedPath,
        size
      });
    }
  });

  // Fallback: if no manifest photos resolved, scan photos/raw and raw directly for images
  if (resolvedPhotos.length === 0) {
    const allowedExt = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.dng']);
    for (const candidateRawDir of rawDirs) {
      if (!fs.existsSync(candidateRawDir)) continue;
      try {
        const files = fs.readdirSync(candidateRawDir).sort();
        for (const f of files) {
          const ext = path.extname(f).toLowerCase();
          if (!allowedExt.has(ext)) continue;
          const full = path.join(candidateRawDir, f);
          const st = fs.statSync(full);
          if (st.isFile() && st.size > 0) {
            resolvedPhotos.push({ filename: f, filePath: path.resolve(full), size: st.size });
          }
        }
      } catch (_) {}
      if (resolvedPhotos.length > 0) break;
    }
  }

  return {
    missionDir: mDir,
    totalPhotos: Math.max(totalPhotos, resolvedPhotos.length),
    quarantinedSkipped,
    photos: resolvedPhotos
  };
}

/**
 * Convert OpenDroneMap EPSG:4326 gcp_list.txt into a RealityScan CSV + XML import settings pair.
 */
function convertOdmGcpListToRealityScan(gcpListTxt) {
  const lines = String(gcpListTxt || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;

  const epsgLine = lines[0];
  const uniquePoints = new Map();
  let obsCount = 0;

  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(/\s+/);
    if (parts.length < 6) continue;
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    const alt = Number(parts[2]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(alt)) continue;
    const label = parts[6] ? parts.slice(6).join('_') : `GCP_${uniquePoints.size + 1}`;
    if (!uniquePoints.has(label)) {
      uniquePoints.set(label, { label, lon, lat, alt });
    }
    obsCount++;
  }

  if (uniquePoints.size === 0) return null;

  const csvRows = ['Name,Lon,Lat,Alt'];
  for (const pt of uniquePoints.values()) {
    csvRows.push(`${pt.label},${pt.lon.toFixed(8)},${pt.lat.toFixed(8)},${pt.alt.toFixed(3)}`);
  }

  const settingsXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Configuration id="{AALAAPI-RS-GCP-CSV-WGS84}">',
    '  <entry key="impFormat" value="Name,Lon,Lat,Alt"/>',
    '  <entry key="impSeparator" value=","/>',
    '  <entry key="impIgnoreFirstLine" value="1"/>',
    `  <entry key="impCoordSystem" value="${epsgLine.replace(/"/g, '')}"/>`,
    '</Configuration>',
    ''
  ].join('\n');

  return {
    csvContent: csvRows.join('\n') + '\n',
    settingsXml,
    gcpCount: uniquePoints.size,
    observationCount: obsCount
  };
}

/**
 * Generate RealityScan XML export parameter files for binary .GLB and GeoTIFF Ortho/DSM.
 */
function buildGlbExportXml() {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ModelExport exportBinary="1" exportInfoFile="1" exportVertices="1" exportVertexColors="0" exportVertexNormals="1" exportTriangles="1" exportTexturing="1" meshColor="4294967295" tileType="0" exportTextureAlpha="0" exportToOneTexture="1" oneTextureMaxSide="4096" oneTextureUsePow2TexSide="1" exportCoordinateSystemType="0">',
    '  <Header magic="5786959" version="1"/>',
    '</ModelExport>',
    ''
  ].join('\n');
}

function buildOrthoExportXml(type = 'ortho') {
  const isDsm = type === 'dsm';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<OrthoExport format="TIFF" compression="DEFLATE" exportWorldFile="1" exportGeoTiff="1" exportDsm="${isDsm ? '1' : '0'}" exportColor="${isDsm ? '0' : '1'}">`,
    '  <Header version="1"/>',
    '</OrthoExport>',
    ''
  ].join('\n');
}

function computePhotoSetHash(photos = []) {
  const names = (Array.isArray(photos) ? photos : [])
    .map(p => String(typeof p === 'string' ? p : (p?.filename || path.basename(p?.filePath || ''))).trim().toLowerCase())
    .filter(Boolean)
    .sort();
  return crypto.createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 16);
}

/**
 * List archived missions that contain local photos (for Dual-Pass geometry-pass selection, Issue #399).
 */
function listArchivedMissionsWithPhotos(archivesRootDir = DEFAULT_ARCHIVES_DIR) {
  const results = [];
  if (!archivesRootDir || !fs.existsSync(archivesRootDir)) return results;
  try {
    const entries = fs.readdirSync(archivesRootDir, { withFileTypes: true })
      .filter(d => d.isDirectory());
    for (const d of entries) {
      const mDir = path.join(archivesRootDir, d.name);
      const rawCandidates = [path.join(mDir, 'photos', 'raw'), path.join(mDir, 'raw')];
      let photoCount = 0;
      let updatedAt = null;
      for (const rawDir of rawCandidates) {
        if (!fs.existsSync(rawDir)) continue;
        try {
          const files = fs.readdirSync(rawDir).filter(f => DUAL_PASS_IMAGE_EXTS.has(path.extname(f).toLowerCase()));
          if (files.length > 0) {
            photoCount = files.length;
            const st = fs.statSync(rawDir);
            updatedAt = st.mtime ? st.mtime.toISOString() : null;
            break;
          }
        } catch (_) {}
      }
      if (photoCount === 0) {
        const manifestPath = path.join(mDir, 'inspection_manifest.json');
        if (fs.existsSync(manifestPath)) {
          try {
            const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (Array.isArray(m?.photos)) photoCount = m.photos.length;
            const st = fs.statSync(manifestPath);
            updatedAt = st.mtime ? st.mtime.toISOString() : null;
          } catch (_) {}
        }
      }
      if (photoCount > 0) {
        results.push({
          missionUuid: d.name,
          photoCount,
          updatedAt
        });
      }
    }
  } catch (_) {}
  results.sort((a, b) => String(b.updatedAt || b.missionUuid).localeCompare(String(a.updatedAt || a.missionUuid)));
  return results;
}

/**
 * Resolve geometry-pass photos for Dual-Pass Fusion (either from an archived mission or a local folder).
 * Deduplicates against active mission photos by normalized file path (Issue #399).
 */
function resolveGeometryPassPhotos(dualPass = {}, options = {}) {
  if (!dualPass || !dualPass.enabled) {
    return { photos: [], sourceLabel: null, mode: null };
  }
  const modeKey = REALITYSCAN_DUAL_PASS_MODES[dualPass.mode] ? dualPass.mode : 'mesh-day-tex-night-fallback';
  const excludePaths = new Set(
    (Array.isArray(options.activePhotos) ? options.activePhotos : [])
      .map(p => String(p?.filePath || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const seen = new Set();
  let rawPhotos = [];
  let sourceLabel = '';

  const geoMissionUuid = String(dualPass.geometryMissionUuid || '').trim();
  const geoFolderPath = String(dualPass.geometryFolderPath || '').trim();

  if (geoMissionUuid && geoMissionUuid !== '__custom_folder__') {
    const resolvedGeo = resolveCleanMissionPhotos(geoMissionUuid, {
      archivesRootDir: options.archivesRootDir || DEFAULT_ARCHIVES_DIR,
      excludeQuarantined: options.excludeQuarantined !== false
    });
    rawPhotos = resolvedGeo.photos;
    sourceLabel = `Mission ${geoMissionUuid}`;
  } else if (geoFolderPath) {
    if (!fs.existsSync(geoFolderPath) || !fs.statSync(geoFolderPath).isDirectory()) {
      throw new Error(`Dual-Pass geometry folder not found: ${geoFolderPath}`);
    }
    const scanCandidates = [
      geoFolderPath,
      path.join(geoFolderPath, 'photos', 'raw'),
      path.join(geoFolderPath, 'raw')
    ];
    for (const scanDir of scanCandidates) {
      if (!fs.existsSync(scanDir) || !fs.statSync(scanDir).isDirectory()) continue;
      const files = fs.readdirSync(scanDir)
        .filter(f => DUAL_PASS_IMAGE_EXTS.has(path.extname(f).toLowerCase()))
        .sort();
      if (files.length > 0) {
        rawPhotos = files.map(f => ({
          filename: f,
          filePath: path.join(scanDir, f)
        }));
        break;
      }
    }
    sourceLabel = `Folder ${path.basename(geoFolderPath) || geoFolderPath}`;
  }

  const deduped = [];
  for (const ph of rawPhotos) {
    const fp = String(ph?.filePath || '').trim();
    const key = fp.toLowerCase();
    if (!fp || excludePaths.has(key) || seen.has(key)) continue;
    seen.add(key);
    deduped.push({ filename: ph.filename || path.basename(fp), filePath: fp });
  }

  return {
    photos: deduped,
    sourceLabel,
    mode: modeKey
  };
}

/**
 * Build the RealityScan `.rscmd` command list for fresh builds OR resuming an existing `.rsproj`.
 * Supports:
 *   - Fresh build (default): -newScene → -add photos → -align → mesh/texture → -save → export
 *   - resumeAction='open-existing': -load "<existing.rsproj>" (opens saved scene in GUI)
 *   - resumeAction='export-only': -load "<existing.rsproj>" → export .GLB / Ortho (zero re-alignment/meshing)
 *   - resumeAction='delta-add': -load "<existing.rsproj>" → -add only delta photos → -align → mesh/texture → -save → export
 */
function buildRealityScanCommandList(opts = {}) {
  const presetKey = REALITYSCAN_PRESETS[opts.preset] ? opts.preset : 'normal-glb-ortho';
  const preset = REALITYSCAN_PRESETS[presetKey];
  const executionMode = REALITYSCAN_EXEC_MODES[opts.executionMode] ? opts.executionMode : 'interactive';
  const photos = Array.isArray(opts.photos) ? opts.photos : [];
  const resumeProjectPath = opts.resumeProjectPath ? String(opts.resumeProjectPath).trim() : '';
  const resumeAction = resumeProjectPath ? String(opts.resumeAction || 'export-only').trim() : 'fresh';
  const cmds = [];

  if (opts.progressFile) {
    cmds.push(`-writeProgress ${quoteCmdArg(opts.progressFile)}`);
  }

  if (resumeProjectPath) {
    cmds.push(`-load ${quoteCmdArg(resumeProjectPath)}`);

    if (resumeAction === 'open-existing') {
      return cmds;
    }

    if (resumeAction === 'delta-add') {
      const deltaPhotos = Array.isArray(opts.deltaPhotos) ? opts.deltaPhotos : photos;
      for (const ph of deltaPhotos) {
        if (ph && ph.filePath) {
          cmds.push(`-add ${quoteCmdArg(ph.filePath)}`);
        }
      }
      if (opts.gcpCsvPath && opts.gcpXmlPath) {
        cmds.push(`-importGroundControlPoints ${quoteCmdArg(opts.gcpCsvPath)} ${quoteCmdArg(opts.gcpXmlPath)}`);
      }
      cmds.push('-align');
      cmds.push('-selectMaximalComponent');
      cmds.push('-setReconstructionRegionAuto');

      if (preset.modelDetail === 'preview') {
        cmds.push('-calculatePreviewModel');
      } else if (preset.modelDetail === 'normal') {
        cmds.push('-calculateNormalModel');
      } else if (preset.modelDetail === 'high') {
        cmds.push('-calculateHighModel');
      }
      if (preset.texture && preset.modelDetail) {
        cmds.push('-renameSelectedModel "AalaapiModel"');
        cmds.push('-calculateTexture');
      }
      cmds.push(`-save ${quoteCmdArg(opts.projectFilePath || resumeProjectPath)}`);
    }

    // Export deliverables from the loaded / updated project
    if (preset.exportGlb && opts.glbOutputPath) {
      const glbXmlArg = opts.glbExportXmlPath ? ` ${quoteCmdArg(opts.glbExportXmlPath)}` : '';
      cmds.push(`-exportModel "AalaapiModel" ${quoteCmdArg(opts.glbOutputPath)}${glbXmlArg}`);
    }
    if ((preset.exportOrtho || preset.exportDsm) && opts.orthoOutputPath) {
      cmds.push('-calculateOrthoProjection');
      if (preset.exportOrtho && opts.orthoExportXmlPath) {
        cmds.push(`-exportOrthoProjection "Ortho projection 1" ${quoteCmdArg(opts.orthoOutputPath)} ${quoteCmdArg(opts.orthoExportXmlPath)}`);
      }
      if (preset.exportDsm && opts.dsmOutputPath && opts.dsmExportXmlPath) {
        cmds.push(`-exportOrthoProjection "Ortho projection 1" ${quoteCmdArg(opts.dsmOutputPath)} ${quoteCmdArg(opts.dsmExportXmlPath)}`);
      }
    }
    if (executionMode === 'headless') {
      cmds.push('-quit');
    }
    return cmds;
  }

  cmds.push('-newScene');

  const geometryPhotos = Array.isArray(opts.geometryPhotos) ? opts.geometryPhotos.filter(p => p && p.filePath) : [];
  const dualPassCfg = (geometryPhotos.length > 0 && opts.dualPassMode && REALITYSCAN_DUAL_PASS_MODES[opts.dualPassMode])
    ? REALITYSCAN_DUAL_PASS_MODES[opts.dualPassMode]
    : null;

  if (dualPassCfg) {
    // Pass A: Geometry / Mesh pass (e.g. Blue Hour / Daytime photos for watertight roof & valley meshing)
    for (const ph of geometryPhotos) {
      cmds.push(`-add ${quoteCmdArg(ph.filePath)}`);
    }
    cmds.push('-selectAllImages');
    cmds.push(`-editInputSelection "inpMeshing=${dualPassCfg.geoMeshing ? 'true' : 'false'}"`);
    cmds.push(`-editInputSelection "inpTexturing=${dualPassCfg.geoTexturing ? 'true' : 'false'}"`);
    if (dualPassCfg.geoTextureWeight !== undefined) {
      cmds.push(`-editInputSelection "inpImageColorsWeight=${dualPassCfg.geoTextureWeight}"`);
    }
    cmds.push('-deselectAllImages');

    // Pass B: Active mission pass (e.g. Nighttime Holiday Lights photos for crisp illuminated texturing)
    const activeValid = photos.filter(ph => ph && ph.filePath);
    for (const ph of activeValid) {
      cmds.push(`-add ${quoteCmdArg(ph.filePath)}`);
    }
    for (const ph of activeValid) {
      cmds.push(`-selectImage ${quoteCmdArg(ph.filePath)}`);
    }
    cmds.push(`-editInputSelection "inpMeshing=${dualPassCfg.activeMeshing ? 'true' : 'false'}"`);
    cmds.push(`-editInputSelection "inpTexturing=${dualPassCfg.activeTexturing ? 'true' : 'false'}"`);
    if (dualPassCfg.activeTextureWeight !== undefined) {
      cmds.push(`-editInputSelection "inpImageColorsWeight=${dualPassCfg.activeTextureWeight}"`);
    }
    cmds.push('-deselectAllImages');
  } else {
    for (const ph of photos) {
      if (ph && ph.filePath) {
        cmds.push(`-add ${quoteCmdArg(ph.filePath)}`);
      }
    }
  }

  if (opts.gcpCsvPath && opts.gcpXmlPath) {
    cmds.push(`-importGroundControlPoints ${quoteCmdArg(opts.gcpCsvPath)} ${quoteCmdArg(opts.gcpXmlPath)}`);
  }

  const pauseAfterAlign = Boolean(dualPassCfg && opts.dualPassPauseAfterAlign && executionMode === 'interactive');

  if (dualPassCfg) {
    // Boost cross-lighting SIFT feature budget so daytime/twilight + nighttime sets align better (Issue #402)
    cmds.push('-set "sfmMaxFeaturesPerImage=80000"');
  }

  if (preset.align || pauseAfterAlign) {
    cmds.push('-align');
    cmds.push('-selectMaximalComponent');
    cmds.push('-setReconstructionRegionAuto');
  }

  if (pauseAfterAlign) {
    if (opts.projectFilePath) {
      cmds.push(`-save ${quoteCmdArg(opts.projectFilePath)}`);
    }
    return cmds;
  }

  if (preset.modelDetail === 'preview') {
    cmds.push('-calculatePreviewModel');
  } else if (preset.modelDetail === 'normal') {
    cmds.push('-calculateNormalModel');
  } else if (preset.modelDetail === 'high') {
    cmds.push('-calculateHighModel');
  }

  if (preset.texture && preset.modelDetail) {
    cmds.push('-renameSelectedModel "AalaapiModel"');
    cmds.push('-calculateTexture');
  }

  if (opts.projectFilePath) {
    cmds.push(`-save ${quoteCmdArg(opts.projectFilePath)}`);
  }

  if (preset.exportGlb && opts.glbOutputPath) {
    const glbXmlArg = opts.glbExportXmlPath ? ` ${quoteCmdArg(opts.glbExportXmlPath)}` : '';
    cmds.push(`-exportModel "AalaapiModel" ${quoteCmdArg(opts.glbOutputPath)}${glbXmlArg}`);
  }

  if ((preset.exportOrtho || preset.exportDsm) && opts.orthoOutputPath) {
    cmds.push('-calculateOrthoProjection');
    if (preset.exportOrtho && opts.orthoExportXmlPath) {
      cmds.push(`-exportOrthoProjection "Ortho projection 1" ${quoteCmdArg(opts.orthoOutputPath)} ${quoteCmdArg(opts.orthoExportXmlPath)}`);
    }
    if (preset.exportDsm && opts.dsmOutputPath && opts.dsmExportXmlPath) {
      cmds.push(`-exportOrthoProjection "Ortho projection 1" ${quoteCmdArg(opts.dsmOutputPath)} ${quoteCmdArg(opts.dsmExportXmlPath)}`);
    }
  }

  if (executionMode === 'headless') {
    cmds.push('-quit');
  }

  return cmds;
}

/**
 * Parse a RealityScan CLI / progress stdout line into a progress percentage and stage label.
 */
function parseRealityScanProgressLine(line) {
  const txt = String(line || '').trim();
  if (!txt) return null;

  // Match percentage like "42%" or "42.5 %"
  const pctMatch = txt.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/);
  let progress = pctMatch ? Math.max(0, Math.min(100, Math.round(Number(pctMatch[1])))) : null;

  let stage = null;
  const lower = txt.toLowerCase();
  if (lower.includes('align')) stage = 'Aligning camera poses...';
  else if (lower.includes('depth map') || lower.includes('reconstruct') || lower.includes('mesh')) stage = 'Reconstructing 3D mesh...';
  else if (lower.includes('textur') || lower.includes('unwrap')) stage = 'Generating 3D textures...';
  else if (lower.includes('ortho') || lower.includes('dsm')) stage = 'Projecting Orthomosaic & DSM...';
  else if (lower.includes('export')) stage = 'Exporting deliverables...';
  else if (lower.includes('save')) stage = 'Saving .rsproj project...';

  if (progress === null && !stage) return null;
  return { progress, stage, raw: txt };
}

function buildDeliverableUrls(missionUuid, runId, runDir, hostBase = '') {
  const safeUuid = sanitizeSegment(missionUuid, 'mission');
  const safeRun = sanitizeSegment(runId, 'run');
  const prefix = `${String(hostBase || '').replace(/\/+$/, '')}/api/process/realityscan/asset/${encodeURIComponent(safeUuid)}/${encodeURIComponent(safeRun)}`;

  const checkFile = (filename) => {
    const full = path.join(runDir, filename);
    try {
      if (fs.existsSync(full) && fs.statSync(full).size > 0) {
        return {
          exists: true,
          filename,
          filePath: full,
          size: fs.statSync(full).size,
          url: `${prefix}/${encodeURIComponent(filename)}`
        };
      }
    } catch (_) {}
    return null;
  };

  return {
    project: checkFile('project.rsproj'),
    texturedModelGlb: checkFile('model.glb'),
    orthophoto: checkFile('orthophoto.tif'),
    dsm: checkFile('dsm.tif'),
    commandScript: checkFile('job.rscmd')
  };
}

function serveRealityScanAsset(missionUuid, runId, filename, res, options = {}) {
  const archivesRoot = options.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const safeUuid = sanitizeSegment(missionUuid, '');
  const safeRun = sanitizeSegment(runId, '');
  const safeName = path.basename(String(filename || ''));
  if (!safeUuid || !safeRun || !safeName) {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ success: false, error: 'Invalid RealityScan asset path' }));
    return;
  }

  const runDir = path.resolve(archivesRoot, safeUuid, 'realityscan', safeRun);
  const filePath = path.resolve(runDir, safeName);
  if (!filePath.startsWith(runDir + path.sep) && filePath !== runDir) {
    res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ success: false, error: 'Forbidden asset path' }));
    return;
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ success: false, error: 'RealityScan asset not found' }));
    return;
  }

  const ext = path.extname(safeName).toLowerCase();
  const contentType = ext === '.glb' ? 'model/gltf-binary'
    : (ext === '.tif' || ext === '.tiff') ? 'image/tiff'
    : (ext === '.rscmd' || ext === '.txt' || ext === '.csv') ? 'text/plain; charset=utf-8'
    : ext === '.json' ? 'application/json'
    : 'application/octet-stream';

  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Private-Network': 'true'
  });
  fs.createReadStream(filePath).pipe(res);
}

function listMissionRealityScanRuns(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR, options = {}) {
  const safeUuid = sanitizeSegment(missionUuid, 'mission');
  const rsRoot = path.join(archivesRootDir, safeUuid, 'realityscan');
  if (!fs.existsSync(rsRoot)) return [];

  const hostBase = options.hostBase || '';
  const runs = [];
  try {
    const entries = fs.readdirSync(rsRoot);
    for (const dirName of entries) {
      const runDir = path.join(rsRoot, dirName);
      if (!fs.statSync(runDir).isDirectory()) continue;
      const manifestPath = path.join(runDir, 'realityscan_manifest.json');
      let meta = {};
      if (fs.existsSync(manifestPath)) {
        try { meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) || {}; } catch (_) {}
      }
      const deliverables = buildDeliverableUrls(safeUuid, dirName, runDir, hostBase);
      runs.push({
        runId: meta.runId || dirName,
        missionUuid: safeUuid,
        missionName: meta.missionName || safeUuid,
        transport: meta.transport || 'local',
        executionMode: meta.executionMode || 'interactive',
        preset: meta.preset || 'normal-glb-ortho',
        presetLabel: REALITYSCAN_PRESETS[meta.preset]?.label || meta.preset || 'RealityScan',
        status: meta.status || 'completed',
        photoCount: Number(meta.photoCount || 0),
        photoFilenames: Array.isArray(meta.photoFilenames) ? meta.photoFilenames : [],
        photoSetHash: meta.photoSetHash || null,
        quarantinedSkipped: Number(meta.quarantinedSkipped || 0),
        gcpCount: Number(meta.gcpCount || 0),
        resumeAction: meta.resumeAction || 'fresh',
        deltaPhotoCount: Number(meta.deltaPhotoCount || 0),
        startedAt: meta.startedAt || null,
        finishedAt: meta.finishedAt || null,
        runDir,
        deliverables
      });
    }
  } catch (_) {}

  runs.sort((a, b) => String(b.startedAt || b.runId).localeCompare(String(a.startedAt || a.runId)));
  return runs;
}

/**
 * Find the newest saved RealityScan `project.rsproj` for a mission so subsequent runs
 * can resume / re-export without re-running alignment or meshing.
 */
function findLatestResumableProject(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR, options = {}) {
  const runs = listMissionRealityScanRuns(missionUuid, archivesRootDir, options);
  const targetRunId = options.runId ? String(options.runId).trim() : null;
  const candidate = targetRunId
    ? runs.find(r => r.runId === targetRunId && r.deliverables?.project?.exists)
    : runs.find(r => r.deliverables?.project?.exists);
  if (!candidate) return null;
  return {
    runId: candidate.runId,
    runDir: candidate.runDir,
    projectPath: candidate.deliverables.project.filePath,
    projectUrl: candidate.deliverables.project.url,
    photoCount: candidate.photoCount,
    photoFilenames: candidate.photoFilenames || [],
    photoSetHash: candidate.photoSetHash || null,
    preset: candidate.preset,
    hasGlb: Boolean(candidate.deliverables?.texturedModelGlb?.exists),
    hasOrtho: Boolean(candidate.deliverables?.orthophoto?.exists),
    hasDsm: Boolean(candidate.deliverables?.dsm?.exists),
    deliverables: candidate.deliverables
  };
}

function getMissionRealityScanManifest(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR, options = {}) {
  const runs = listMissionRealityScanRuns(missionUuid, archivesRootDir, options);
  return runs.length > 0 ? runs[0] : null;
}

function getActiveRealityScanJob() {
  return activeRealityScanJob ? Object.assign({}, activeRealityScanJob) : null;
}

async function cancelRealityScanTask() {
  if (!activeRealityScanJob) {
    return { success: false, message: 'No active RealityScan job to cancel.' };
  }
  activeRealityScanJob.status = 'canceled';
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch (_) {}
  }
  if (activeChildProcess && !activeChildProcess.killed) {
    try { activeChildProcess.kill('SIGTERM'); } catch (_) {}
  }
  const jobSnap = Object.assign({}, activeRealityScanJob);
  activeRealityScanJob = null;
  activeChildProcess = null;
  activeAbortController = null;
  return { success: true, canceled: true, job: jobSnap };
}

/**
 * Submit a RealityScan Desktop job (Local CLI or Remote Command REST, Interactive or Headless).
 */
async function submitRealityScanTask(payload = {}, onProgress = null, onLog = null, deps = {}) {
  const cfg = getRealityScanConfig(deps.configOptions || {});
  const transport = (payload.transport && REALITYSCAN_TRANSPORTS[payload.transport])
    ? payload.transport
    : cfg.transport;
  const executionMode = (payload.executionMode && REALITYSCAN_EXEC_MODES[payload.executionMode])
    ? payload.executionMode
    : cfg.executionMode;
  const presetKey = (payload.preset && REALITYSCAN_PRESETS[payload.preset])
    ? payload.preset
    : cfg.preset;
  const excludeQuarantined = payload.excludeQuarantined !== undefined
    ? Boolean(payload.excludeQuarantined)
    : cfg.excludeQuarantined;
  const includeGcpList = payload.includeGcpList !== undefined
    ? Boolean(payload.includeGcpList)
    : cfg.includeGcpList;

  const missionUuid = sanitizeSegment(payload.missionUuid || 'mission', 'mission');
  const missionName = String(payload.missionName || payload.flightName || missionUuid).trim();
  const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const hostBase = payload.hostBase || '';

  const emitProgress = (prog) => {
    if (typeof onProgress === 'function') {
      try { onProgress(prog); } catch (_) {}
    }
  };
  const emitLog = (message, level = 'info') => {
    if (typeof onLog === 'function') {
      try { onLog({ ts: new Date().toISOString(), level, message: String(message || '') }); } catch (_) {}
    }
  };

  const resolved = resolveCleanMissionPhotos(missionUuid, {
    archivesRootDir,
    photos: payload.photos,
    excludeQuarantined
  });

  if (resolved.photos.length === 0) {
    throw new Error('No clean mission photos found on disk for RealityScan. Import photos first.');
  }

  // Optional Dual-Pass Geometry + Texture Fusion (Blue Hour/Day Mesh + Night Texture, Issue #399)
  const dualPassResolved = (payload.dualPass && payload.dualPass.enabled)
    ? resolveGeometryPassPhotos(payload.dualPass, {
      archivesRootDir,
      excludeQuarantined,
      activePhotos: resolved.photos
    })
    : { photos: [], sourceLabel: null, mode: null };

  if (payload.dualPass && payload.dualPass.enabled && dualPassResolved.photos.length === 0) {
    throw new Error('Dual-Pass Fusion is enabled, but no geometry-pass photos were found in the selected mission or folder.');
  }
  if (dualPassResolved.photos.length > 0) {
    emitLog(`🌗 Dual-Pass Fusion (${dualPassResolved.mode}): ${dualPassResolved.photos.length} geometry photos (${dualPassResolved.sourceLabel}) + ${resolved.photos.length} active photos.`);
  }

  const resumeMode = String(payload.resumeMode || 'fresh').trim().toLowerCase();
  const isResumeRequested = resumeMode === 'resume' || resumeMode === 'export-only' || resumeMode === 'open-existing' || resumeMode === 'delta-add';

  let resumable = null;
  let resumeAction = 'fresh';
  let deltaPhotos = [];

  if (isResumeRequested) {
    resumable = findLatestResumableProject(missionUuid, archivesRootDir, {
      hostBase,
      runId: payload.resumeRunId
    });
    if (!resumable) {
      throw new Error('No saved RealityScan project.rsproj found to resume for this mission. Run a fresh build first.');
    }

    if (resumable.photoFilenames && resumable.photoFilenames.length > 0) {
      const prevSet = new Set(resumable.photoFilenames.map(n => String(n).toLowerCase()));
      deltaPhotos = resolved.photos.filter(p => !prevSet.has(String(p.filename || '').toLowerCase()));
    } else if (resolved.photos.length > resumable.photoCount && resumable.photoCount > 0) {
      // Legacy run without photoFilenames: only treat overflow tail as delta
      deltaPhotos = resolved.photos.slice(resumable.photoCount);
    }

    if (resumeMode === 'open-existing') {
      resumeAction = 'open-existing';
    } else if (resumeMode === 'export-only') {
      resumeAction = 'export-only';
    } else if (resumeMode === 'delta-add' || deltaPhotos.length > 0) {
      resumeAction = deltaPhotos.length > 0 ? 'delta-add' : 'export-only';
    } else if (presetKey === 'open-only' || (executionMode === 'interactive' && !REALITYSCAN_PRESETS[presetKey].exportGlb && !REALITYSCAN_PRESETS[presetKey].exportOrtho)) {
      resumeAction = 'open-existing';
    } else {
      resumeAction = 'export-only';
    }
  }

  const runId = resumable
    ? resumable.runId
    : `rs_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const runDir = resumable
    ? resumable.runDir
    : path.join(archivesRootDir, missionUuid, 'realityscan', runId);
  fs.mkdirSync(runDir, { recursive: true });

  // Prepare optional GCPs
  let gcpCsvPath = null;
  let gcpXmlPath = null;
  let gcpCount = 0;
  if (includeGcpList && (resumeAction === 'fresh' || resumeAction === 'delta-add')) {
    let rawGcp = typeof payload.gcpListTxt === 'string' ? payload.gcpListTxt : '';
    if (!rawGcp) {
      const cachedGcp = path.join(resolved.missionDir, 'gcp_list.txt');
      if (fs.existsSync(cachedGcp)) {
        try { rawGcp = fs.readFileSync(cachedGcp, 'utf8'); } catch (_) {}
      }
    }
    const converted = convertOdmGcpListToRealityScan(rawGcp);
    if (converted) {
      gcpCsvPath = path.join(runDir, 'gcps_realityscan.csv');
      gcpXmlPath = path.join(runDir, 'gcp_import_settings.xml');
      fs.writeFileSync(gcpCsvPath, converted.csvContent, 'utf8');
      fs.writeFileSync(gcpXmlPath, converted.settingsXml, 'utf8');
      gcpCount = converted.gcpCount;
    }
  }

  // Only pass real RealityScan-exported XML templates (auto-detected from ~/.aalaapi/ or explicitly provided) to avoid [err:5637] / [err:7150]
  const defaultOrthoXml = path.join(PERSISTENT_CONFIG_DIR, 'realityscan_ortho_params.xml');
  const defaultDsmXml = path.join(PERSISTENT_CONFIG_DIR, 'realityscan_dsm_params.xml');
  const glbExportXmlPath = (payload.glbExportXmlPath && fs.existsSync(payload.glbExportXmlPath)) ? payload.glbExportXmlPath : null;
  const orthoExportXmlPath = (payload.orthoExportXmlPath && fs.existsSync(payload.orthoExportXmlPath))
    ? payload.orthoExportXmlPath
    : (fs.existsSync(defaultOrthoXml) ? defaultOrthoXml : null);
  const dsmExportXmlPath = (payload.dsmExportXmlPath && fs.existsSync(payload.dsmExportXmlPath))
    ? payload.dsmExportXmlPath
    : (fs.existsSync(defaultDsmXml) ? defaultDsmXml : null);

  const projectFilePath = resumable ? resumable.projectPath : path.join(runDir, 'project.rsproj');
  const glbOutputPath = path.join(runDir, 'model.glb');
  const orthoOutputPath = path.join(runDir, 'orthophoto.tif');
  const dsmOutputPath = path.join(runDir, 'dsm.tif');
  const progressFile = path.join(runDir, 'progress.txt');
  const rscmdPath = path.join(runDir, 'job.rscmd');

  const commands = buildRealityScanCommandList({
    preset: presetKey,
    executionMode,
    photos: resolved.photos,
    geometryPhotos: dualPassResolved.photos,
    dualPassMode: dualPassResolved.mode,
    dualPassPauseAfterAlign: Boolean(payload.dualPass && payload.dualPass.enabled && payload.dualPass.pauseAfterAlign),
    deltaPhotos,
    resumeProjectPath: resumable ? resumable.projectPath : null,
    resumeAction,
    gcpCsvPath,
    gcpXmlPath,
    projectFilePath,
    glbOutputPath,
    glbExportXmlPath,
    orthoOutputPath,
    orthoExportXmlPath,
    dsmOutputPath,
    dsmExportXmlPath,
    progressFile
  });
  fs.writeFileSync(rscmdPath, commands.join('\n') + '\n', 'utf8');

  const photoFilenames = resolved.photos.map(p => p.filename);
  const photoSetHash = computePhotoSetHash(photoFilenames);
  const startedAt = new Date().toISOString();
  const stageText = resumeAction === 'export-only'
    ? `Resuming saved .rsproj (${runId}) for zero-recompute export...`
    : resumeAction === 'open-existing'
      ? `Opening saved .rsproj (${runId}) in RealityScan GUI...`
      : resumeAction === 'delta-add'
        ? `Resuming saved .rsproj (${runId}) with +${deltaPhotos.length} new delta photo(s)...`
        : `Prepared ${resolved.photos.length} clean photos (${resolved.quarantinedSkipped} quarantined skipped)`;

  const jobMeta = {
    runId,
    missionUuid,
    missionName,
    transport,
    executionMode,
    preset: presetKey,
    presetLabel: REALITYSCAN_PRESETS[presetKey].label,
    resumeAction,
    resumed: Boolean(resumable),
    deltaPhotoCount: deltaPhotos.length,
    status: 'running',
    progress: 5,
    stage: stageText,
    photoCount: resolved.photos.length,
    photoFilenames,
    photoSetHash,
    quarantinedSkipped: resolved.quarantinedSkipped,
    gcpCount,
    runDir,
    rscmdPath,
    startedAt,
    finishedAt: null
  };

  activeRealityScanJob = jobMeta;
  emitProgress(Object.assign({}, jobMeta));
  emitLog(`Prepared RealityScan job ${runId} (${transport}/${executionMode}, preset=${presetKey}, ${resolved.photos.length} photos, ${gcpCount} GCPs).`);

  const writeManifest = (status, extra = {}) => {
    const manifest = Object.assign({}, jobMeta, extra, {
      status,
      finishedAt: extra.finishedAt || new Date().toISOString(),
      deliverables: buildDeliverableUrls(missionUuid, runId, runDir, hostBase)
    });
    try {
      fs.writeFileSync(path.join(runDir, 'realityscan_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
      fs.writeFileSync(path.join(archivesRootDir, missionUuid, 'realityscan_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    } catch (_) {}
    return manifest;
  };

  // --- REMOTE COMMAND PLUGIN (REST) TRANSPORT ---
  if (transport === 'remote') {
    const remoteUrl = normalizeRemoteUrl(payload.remoteUrl || cfg.remoteUrl, DEFAULT_REMOTE_URL);
    const token = payload.remoteToken !== undefined ? String(payload.remoteToken || '').trim() : cfg.remoteToken;
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const requestFn = deps.httpJsonRequest || httpJsonRequest;
    activeAbortController = new AbortController();

    emitProgress(Object.assign({}, jobMeta, { progress: 15, stage: `Dispatching commands to RealityScan Remote (${remoteUrl})...` }));
    emitLog(`POST ${remoteUrl}/node/command (${commands.length} CLI commands)`);

    try {
      const res = await requestFn(`${remoteUrl}/node/command`, {
        method: 'POST',
        headers,
        timeoutMs: Number(payload.timeoutMs) || 30000,
        signal: activeAbortController.signal,
        body: {
          runId,
          missionUuid,
          missionName,
          executionMode,
          preset: presetKey,
          commands,
          photoCount: resolved.photos.length,
          gcpCount
        }
      });

      if (!res.ok) {
        const errMsg = res.json?.error || res.json?.message || `Remote Command endpoint returned HTTP ${res.statusCode}`;
        throw new Error(errMsg);
      }

      const manifest = writeManifest('completed', {
        progress: 100,
        stage: `Remote RealityScan command batch accepted (${remoteUrl})`,
        remoteUrl,
        remoteResponse: res.json || res.body
      });
      activeRealityScanJob = null;
      activeAbortController = null;
      emitProgress(manifest);
      emitLog(`✅ Remote RealityScan job ${runId} accepted by ${remoteUrl}.`);
      return { success: true, mode: 'remote', manifest, deliverables: manifest.deliverables };
    } catch (err) {
      const manifest = writeManifest('failed', { progress: 0, stage: `❌ ${err.message}`, error: err.message });
      activeRealityScanJob = null;
      activeAbortController = null;
      emitProgress(manifest);
      emitLog(`❌ Remote RealityScan error: ${err.message}`, 'error');
      throw err;
    }
  }

  // --- LOCAL CLI TRANSPORT ---
  const exePath = String(payload.executablePath || cfg.executablePath || '').trim();
  const det = detectRealityScanExecutable(exePath);
  if (!det.found && !deps.spawnFn) {
    const err = new Error(`RealityScan executable not found at "${det.executablePath}". Install RealityScan Desktop or configure the path.`);
    const manifest = writeManifest('failed', { progress: 0, stage: `❌ ${err.message}`, error: err.message });
    activeRealityScanJob = null;
    emitProgress(manifest);
    emitLog(`❌ ${err.message}`, 'error');
    throw err;
  }

  const spawnFn = deps.spawnFn || spawn;
  const isLegacyRc = path.basename(det.executablePath || '').toLowerCase().includes('realitycapture');
  const execFlag = isLegacyRc ? '-execRCCMD' : '-execRSCMD';
  const cliArgs = executionMode === 'headless'
    ? ['-headless', execFlag, rscmdPath]
    : [execFlag, rscmdPath];

  emitLog(`Spawning: "${det.executablePath}" ${cliArgs.join(' ')}`);

  // Interactive GUI handoff: launch detached so the user can work in RealityScan GUI freely
  if (executionMode === 'interactive') {
    const child = spawnFn(det.executablePath, cliArgs, {
      cwd: runDir,
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    if (child && typeof child.unref === 'function') {
      child.unref();
    }

    const manifest = writeManifest('launched', {
      progress: 100,
      stage: `Launched ${det.flavor} GUI with ${resolved.photos.length} clean photos`,
      pid: child?.pid || null
    });
    activeRealityScanJob = null;
    emitProgress(manifest);
    emitLog(`✅ Launched ${det.flavor} GUI (PID ${child?.pid || 'n/a'}). Script saved to job.rscmd.`);
    return {
      success: true,
      mode: 'interactive',
      launched: true,
      manifest,
      deliverables: manifest.deliverables
    };
  }

  // Headless Auto-Build: stream stdout/stderr, track progress, wait for exit
  return new Promise((resolve, reject) => {
    const child = spawnFn(det.executablePath, cliArgs, {
      cwd: runDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChildProcess = child;

    let lastPct = 10;
    let lastStage = 'Running RealityScan headless pipeline...';
    const handleStreamChunk = (chunk, level) => {
      const lines = String(chunk || '').split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        emitLog(line, level);
        const parsed = parseRealityScanProgressLine(line);
        if (parsed) {
          if (parsed.progress !== null) lastPct = Math.max(lastPct, parsed.progress);
          if (parsed.stage) lastStage = parsed.stage;
          if (activeRealityScanJob) {
            activeRealityScanJob.progress = lastPct;
            activeRealityScanJob.stage = lastStage;
          }
          emitProgress(Object.assign({}, jobMeta, { progress: lastPct, stage: lastStage }));
        }
      }
    };

    if (child.stdout) child.stdout.on('data', (c) => handleStreamChunk(c, 'info'));
    if (child.stderr) child.stderr.on('data', (c) => handleStreamChunk(c, 'warn'));

    child.on('error', (err) => {
      const manifest = writeManifest('failed', { progress: 0, stage: `❌ ${err.message}`, error: err.message });
      activeRealityScanJob = null;
      activeChildProcess = null;
      emitProgress(manifest);
      emitLog(`❌ RealityScan spawn error: ${err.message}`, 'error');
      reject(err);
    });

    child.on('close', (code) => {
      const wasCanceled = activeRealityScanJob && activeRealityScanJob.status === 'canceled';
      activeChildProcess = null;
      if (wasCanceled) {
        const manifest = writeManifest('canceled', { progress: lastPct, stage: 'Canceled by user' });
        activeRealityScanJob = null;
        emitProgress(manifest);
        emitLog('⚠️ RealityScan headless job canceled by user.', 'warn');
        resolve({ success: false, canceled: true, mode: 'headless', manifest, deliverables: manifest.deliverables });
        return;
      }

      if (code === 0) {
        const manifest = writeManifest('completed', {
          progress: 100,
          stage: 'RealityScan headless build complete',
          exitCode: 0
        });
        activeRealityScanJob = null;
        emitProgress(manifest);
        emitLog(`✅ RealityScan headless job ${runId} completed (exit 0).`);
        resolve({ success: true, mode: 'headless', manifest, deliverables: manifest.deliverables });
      } else {
        const errMsg = `RealityScan exited with code ${code}`;
        const manifest = writeManifest('failed', {
          progress: lastPct,
          stage: `❌ ${errMsg}`,
          exitCode: code,
          error: errMsg
        });
        activeRealityScanJob = null;
        emitProgress(manifest);
        emitLog(`❌ ${errMsg}`, 'error');
        reject(new Error(errMsg));
      }
    });
  });
}

module.exports = {
  DEFAULT_REMOTE_URL,
  DEFAULT_EXE_CANDIDATES,
  REALITYSCAN_TRANSPORTS,
  REALITYSCAN_EXEC_MODES,
  REALITYSCAN_PRESETS,
  REALITYSCAN_DUAL_PASS_MODES,
  listArchivedMissionsWithPhotos,
  resolveGeometryPassPhotos,
  discoverRealityScanCandidates,
  detectRealityScanExecutable,
  getRealityScanConfig,
  getClientSafeRealityScanConfig,
  saveRealityScanConfig,
  probeRealityScan,
  resolveCleanMissionPhotos,
  convertOdmGcpListToRealityScan,
  buildGlbExportXml,
  buildOrthoExportXml,
  computePhotoSetHash,
  buildRealityScanCommandList,
  parseRealityScanProgressLine,
  buildDeliverableUrls,
  serveRealityScanAsset,
  listMissionRealityScanRuns,
  findLatestResumableProject,
  getMissionRealityScanManifest,
  getActiveRealityScanJob,
  cancelRealityScanTask,
  submitRealityScanTask
};
