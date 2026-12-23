/**
 * Aalaapi Sky - Node.js Companion Service
 * 
 * Provides a lightweight local REST API on port 8765 to bridge the Aalaapi Sky
 * browser web interface with a connected DJI RC 2 controller over USB MTP.
 * 
 * Features:
 * - Real-time RC 2 connection status detection with live CLI state tracking
 * - Direct 1-click in-browser mission and route thumbnail transfer
 * - Automated Downloads folder watcher & flight log inspection
 * - Telemetry log extraction, 3D trajectory replay & variance analysis
 * - Interactive terminal CLI dashboard with ANSI status indicators
 */

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { execFile, spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');

let VERSION = '0.0.0';
try {
  const pkg = require('../../package.json');
  if (pkg && pkg.version) VERSION = pkg.version;
} catch (e) {
  console.warn('Could not read package.json version');
}

function getCliArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return null;
}

const cliPort = getCliArg('--port');
const cliHttpsPort = getCliArg('--https-port') || getCliArg('--ssl-port');
const cliCert = getCliArg('--ssl-cert') || getCliArg('--cert');
const cliKey = getCliArg('--ssl-key') || getCliArg('--key');
const isNoHttps = process.argv.includes('--no-https') || process.env.AALAAPI_NO_HTTPS === '1';
const isHttpsOnly = process.argv.includes('--https-only') || process.env.AALAAPI_HTTPS_ONLY === '1';
const isNoMdns = process.argv.includes('--no-mdns') || process.env.AALAAPI_NO_MDNS === '1';
const { MdnsService, isLocalAdsbHost } = require('./mdns_service.js');
let mdnsService = null;

const PORT = cliPort ? parseInt(cliPort, 10) : (process.env.AALAAPI_PORT ? parseInt(process.env.AALAAPI_PORT, 10) : 8765);
const HTTPS_PORT = cliHttpsPort ? parseInt(cliHttpsPort, 10) : (process.env.AALAAPI_HTTPS_PORT ? parseInt(process.env.AALAAPI_HTTPS_PORT, 10) : (PORT === 8765 ? 8766 : PORT + 1));
const tlsCertEngine = require('./tls_cert.js');
let tlsCredentials = null;
const { BridgeMetrics, Dashboard } = require('./top_dashboard.js');
const bridgeMetrics = new BridgeMetrics();
const bridgeStartTime = Date.now();
let dashboardInstance = null;
const { getCompanionPaths, getOrCreateNodeIdentity } = require('./data_paths.js');
const companionPaths = getCompanionPaths();
const companionIdentity = getOrCreateNodeIdentity(companionPaths.dataDir);
const STAGING_DIR = companionPaths.stagingDir;
const LATEST_DIR = companionPaths.latestFlightDir;
const ARCHIVE_DIR = companionPaths.archivesDir;
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });

const { DiagnosticsDatabase } = require('./diagnostics_db.js');
const diagDb = new DiagnosticsDatabase(companionPaths.missionsDbPath, { nodeId: companionIdentity.nodeId });

const { ChecklistDatabase } = require('./checklist_db.js');
const checklistDb = new ChecklistDatabase(companionPaths.checklistDbPath, { nodeId: companionIdentity.nodeId });

const { AuthDatabase, base64UrlEncode, base64UrlDecode } = require('./auth_db.js');
const authDb = new AuthDatabase(companionPaths.authDbPath, { nodeId: companionIdentity.nodeId });

const { DbBackupManager } = require('./db_backup_manager.js');
const { DbSyncEngine } = require('./db_sync_engine.js');
function broadcastDbEvent(eventType, payload) {
  if (typeof sseUnifiedClients === 'undefined' || sseUnifiedClients.size === 0) return;
  const packet = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseUnifiedClients) {
    try { client.write(packet); } catch (_) { sseUnifiedClients.delete(client); }
  }
}
const dbBackupManager = new DbBackupManager({ diagDb, authDb, checklistDb, dataDir: companionPaths.dataDir, onEvent: broadcastDbEvent });
const dbSyncEngine = new DbSyncEngine({ diagDb, authDb, checklistDb, dataDir: companionPaths.dataDir, onEvent: broadcastDbEvent });

const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const TagDetector = require('../wasm/tag_detector.js');
const wireframeEngine = require('./wireframe_engine.js');
const aiMeshEngine = require('./ai_mesh_engine.js');
const depthPreviewEngine = require('./depth_preview_engine.js');
const stitcherEngine = require('./stitcher_engine.js');
const triageEngine = require('./triage_engine.js');
const fiducialEngine = require('./fiducial_engine.js');
const nodeodmClient = require('./nodeodm_client.js');
const splatClient = require('./splat_client.js');
const realityscanClient = require('./realityscan_client.js');
const { createGpuQueue } = require('./gpu_queue.js');
const { createPipelineOrchestrator } = require('./pipeline_orchestrator.js');
const cloudGpuProfiles = require('./cloud_gpu_profiles.js');
const SolarEphemeris = require('./solar_ephemeris.js');
const { TileCacheManager } = require('./tile_cache.js');
const tileCache = new TileCacheManager();
const AmbientTelemetryBuffer = require('./buffer.js');
const telemetryBuffer = new AmbientTelemetryBuffer();
const { VideoService } = require('./video_service.js');
const videoService = new VideoService();
const { RealityScanLiveBridge } = require('./realityscan_live_bridge.js');
const realityScanLiveBridge = new RealityScanLiveBridge({ videoService });
const mcpServer = require('./mcp_server.js');
const { UpstreamSocketPool, BridgeClusterPool } = require('./connection_pool.js');
const upstreamSocketPool = new UpstreamSocketPool();
const bridgeClusterPool = new BridgeClusterPool({
  selfNodeId: companionIdentity.nodeId,
  selfUrl: `http://127.0.0.1:${PORT}`,
  selfName: `${os.hostname()} Companion Bridge`,
  selfVersion: VERSION,
  upstreamPool: upstreamSocketPool
});
let cachedWeatherTelemetry = null;
const CONFIG_FILE = path.resolve(__dirname, '../../scratch/companion_config.json');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');
const WORKING_ADSB_FILE = path.resolve(__dirname, '../../adsb_connection.json');
const DJI_LOG_EXE = path.resolve(__dirname, 'bin/dji-log.exe');

function saveWorkingAdsbConnection(host, port, extra = {}) {
  if (!host || typeof host !== 'string' || !host.trim()) return;
  const cleanHost = host.trim();
  const parsedPort = parseInt(port, 10) || 30003;
  try {
    const data = {
      host: cleanHost,
      port: parsedPort,
      lastConnected: new Date().toISOString(),
      ...extra
    };
    fs.writeFileSync(WORKING_ADSB_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (_) {}
}

function loadCompanionConfig() {
  let workingConn = {};
  try {
    if (fs.existsSync(WORKING_ADSB_FILE)) {
      workingConn = JSON.parse(fs.readFileSync(WORKING_ADSB_FILE, 'utf8')) || {};
    }
  } catch (e) {}

  let scratchCfg = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      scratchCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
    }
  } catch (e) {}

  let userCfg = {};
  try {
    if (fs.existsSync(PERSISTENT_CONFIG_FILE)) {
      userCfg = JSON.parse(fs.readFileSync(PERSISTENT_CONFIG_FILE, 'utf8')) || {};
    }
  } catch (e) {}

  const merged = Object.assign({}, userCfg, scratchCfg);
  if ((!scratchCfg.adsbHost || scratchCfg.adsbHost === '127.0.0.1') && userCfg.adsbHost && userCfg.adsbHost !== '127.0.0.1') {
    merged.adsbHost = userCfg.adsbHost;
    if (userCfg.adsbPort) merged.adsbPort = userCfg.adsbPort;
  }

  // Working connection file takes precedence if it defines a valid host
  if (workingConn.host && typeof workingConn.host === 'string' && workingConn.host.trim()) {
    merged.adsbHost = workingConn.host.trim();
    if (workingConn.port) merged.adsbPort = parseInt(workingConn.port, 10) || merged.adsbPort || 30003;
  }

  return merged;
}

function saveCompanionConfig(updates) {
  try {
    const current = loadCompanionConfig();
    const merged = Object.assign({}, current, updates);
    try {
      const dir = path.dirname(CONFIG_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
    } catch (_) {}

    try {
      if (!fs.existsSync(PERSISTENT_CONFIG_DIR)) fs.mkdirSync(PERSISTENT_CONFIG_DIR, { recursive: true });
      fs.writeFileSync(PERSISTENT_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf8');
    } catch (_) {}

    return merged;
  } catch (e) {
    logError('[CONFIG ERROR]', `Failed to save config: ${e.message}`);
    return null;
  }
}

function isAuthRequired() {
  if (process.argv.includes('--allow-unauth') || process.argv.includes('--no-auth')) {
    return false;
  }
  if (process.env.AALAAPI_ALLOW_UNAUTH === '1' || process.env.AALAAPI_NO_AUTH === '1') {
    return false;
  }
  try {
    const cfg = loadCompanionConfig();
    if (cfg && (cfg.allowUnauth === true || cfg.requireAuth === false)) {
      return false;
    }
  } catch (_) {}
  return true;
}

function isPublicAuthEndpoint(pathname, method) {
  if (method === 'OPTIONS') return true;
  if (pathname === '/api/status' && method === 'GET') return true;
  if (pathname === '/api/auth/config') return true;
  if (pathname === '/api/auth/google/callback' && method === 'GET') return true;
  if (pathname === '/api/auth/google/verify' && method === 'POST') return true;
  if (pathname === '/api/auth/register' && method === 'POST') return true;
  if (pathname === '/api/auth/login' && method === 'POST') return true;
  if (pathname === '/api/auth/passkey/login/options' && method === 'POST') return true;
  if (pathname === '/api/auth/passkey/login/verify' && method === 'POST') return true;
  if (pathname === '/api/openapi.json' || pathname === '/api/mcp/openapi.json') return true;
  if (pathname.startsWith('/api/tools/')) return true;
  if (pathname.startsWith('/api/ai3d/')) return true;
  if (pathname.startsWith('/api/3d-preview/')) return true;
  if (pathname.startsWith('/api/stitch/') || pathname.startsWith('/api/process/stitch') || pathname.startsWith('/api/process/wireframe') || pathname.startsWith('/api/process/triage') || pathname.startsWith('/api/triage/') || pathname.startsWith('/api/process/fiducials') || pathname.startsWith('/api/process/nodeodm') || pathname.startsWith('/api/process/splat') || pathname.startsWith('/api/process/queue')) return true;
  if (pathname === '/health' || pathname === '/favicon.ico') return true;
  if (pathname === '/api/discovery' || pathname === '/api/airspace/discover' || pathname === '/api/adsb/discover' || pathname === '/api/bridge/discover') return true;
  if (pathname === '/api/bridge/pool' && (method === 'GET' || method === 'POST')) return true;

  // Airspace, ADS-B & Remote ID public safety telemetry (FAA 1090/UAT broadcast feeds & mid-air collision avoidance)
  if ((pathname === '/api/airspace/status' || pathname === '/api/airspace/bounds' || pathname === '/api/airspace/traffic' || pathname === '/api/airspace/external' || pathname === '/api/airspace/probe' || pathname === '/api/adsb/status' || pathname === '/api/adsb/bounds') && method === 'GET') return true;
  if ((pathname === '/api/airspace/simulate' || pathname === '/api/adsb/simulate' || pathname === '/api/airspace/clear' || pathname === '/api/adsb/clear') && method === 'POST') return true;
  if ((pathname === '/api/remote-id/drones' || pathname === '/api/remote-id/status' || pathname === '/api/scanners/status' || pathname === '/api/drone/locate' || pathname === '/api/drones') && method === 'GET') return true;

  // Public geospatial tile proxy & DEM elevation (needed for Leaflet DOM <img> rendering & terrain)
  if ((pathname === '/api/proxy/tile' || pathname === '/proxy' || pathname === '/api/proxy' || pathname === '/proxy/tile') && method === 'GET') return true;
  if (pathname === '/api/elevation' && (method === 'GET' || method === 'POST')) return true;
  if (pathname.startsWith('/api/tfr/') && method === 'GET') return true;
  if (pathname.startsWith('/api/weather/') && (method === 'GET' || method === 'POST')) return true;
  if ((pathname === '/api/cache/tiles/stats' || pathname === '/api/proxy/stats' || pathname === '/api/cache/stats') && method === 'GET') return true;
  if ((pathname === '/api/buffer/metrics' || pathname === '/api/telemetry/buffer') && method === 'GET') return true;

  // Static web app assets, models, documentation, native ESM dev mode, and cached data
  if (pathname === '/' || pathname === '/app' || pathname === '/dev' || pathname === '/index.html' || pathname === '/index_template.html' || pathname === '/manifest.json' || pathname === '/icon.png' || pathname === '/index.css' || pathname.startsWith('/src/') || pathname.startsWith('/dist/') || pathname.startsWith('/data/') || pathname.startsWith('/scratch/')) return true;

  return false;
}

function fetchUpstreamBinary(targetUrl, clientHeaders = {}, maxRedirects = 4) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      return reject(new Error('Invalid URL'));
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const reqHeaders = {
      'User-Agent': `Aalaapi-Sky-Bridge/${VERSION} (+https://github.com/bpawletz/Aalaapi-Sky)`,
      'Accept': 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      'Accept-Encoding': 'identity',
      'Referer': parsed.origin + '/'
    };

    if (clientHeaders['if-none-match']) {
      reqHeaders['If-None-Match'] = clientHeaders['if-none-match'];
    }
    if (clientHeaders['if-modified-since']) {
      reqHeaders['If-Modified-Since'] = clientHeaders['if-modified-since'];
    }

    const options = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'GET',
      headers: reqHeaders,
      agent: upstreamSocketPool.getAgent(parsed.protocol),
      timeout: 12000
    };

    const req = client.request(options, (res) => {
      // Follow redirects
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && maxRedirects > 0) {
        try {
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          return fetchUpstreamBinary(nextUrl, clientHeaders, maxRedirects - 1).then(resolve).catch(reject);
        } catch (_) {}
      }

      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          buffer: Buffer.concat(chunks)
        });
      });
    });

    upstreamSocketPool.trackRequest(req);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Upstream timeout'));
    });
    req.on('error', err => reject(err));
    req.end();
  });
}

function getDjiApiKey() {
  if (process.env.DJI_API_KEY && process.env.DJI_API_KEY.trim()) {
    return process.env.DJI_API_KEY.trim();
  }
  const cfg = loadCompanionConfig();
  return (cfg.djiApiKey && typeof cfg.djiApiKey === 'string') ? cfg.djiApiKey.trim() : '';
}

function saveDjiApiKey(key) {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  saveCompanionConfig({ djiApiKey: trimmed });
  return trimmed;
}

function getGoogleClientId() {
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_ID.trim()) {
    return process.env.GOOGLE_CLIENT_ID.trim();
  }
  const cfg = loadCompanionConfig();
  return (cfg.googleClientId && typeof cfg.googleClientId === 'string') ? cfg.googleClientId.trim() : '';
}

function saveGoogleClientId(clientId) {
  const trimmed = typeof clientId === 'string' ? clientId.trim() : '';
  saveCompanionConfig({ googleClientId: trimmed });
  return trimmed;
}

function extractBearerToken(req, url) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.headers['x-pilot-session-token']) {
    return String(req.headers['x-pilot-session-token']).trim();
  }
  if (url && url.searchParams && url.searchParams.get('token')) {
    return url.searchParams.get('token').trim();
  }
  return null;
}

function getAdsbConfig() {
  const cfg = loadCompanionConfig();
  const host = process.env.ADSB_HOST || process.env.DUMP1090_HOST || cfg.adsbHost || '127.0.0.1';
  const port = parseInt(process.env.ADSB_PORT || process.env.DUMP1090_PORT || cfg.adsbPort || 30003, 10);
  const locked = process.env.ADSB_LOCKED === '1' || process.env.ADSB_LOCKED === 'true' || cfg.adsbLocked === true;
  return {
    adsbHost: host,
    adsbPort: isNaN(port) ? 30003 : port,
    adsbLocked: locked
  };
}

function saveAdsbConfig(host, port) {
  if (typeof host !== 'string' || !host.trim()) {
    throw new Error('Valid adsbHost string is required');
  }
  const cleanHost = host.trim();
  const parsedPort = parseInt(port, 10);
  if (isNaN(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
    throw new Error('Valid adsbPort (1-65535) is required');
  }
  const cleanPort = parsedPort;

  saveCompanionConfig({ adsbHost: cleanHost, adsbPort: cleanPort });
  saveWorkingAdsbConnection(cleanHost, cleanPort);
  if (adsbTracker && typeof adsbTracker.updateServerConfig === 'function') {
    adsbTracker.updateServerConfig({ tcpHost: cleanHost, tcpPort: cleanPort });
  }
  if (typeof mdnsService !== 'undefined' && mdnsService && typeof mdnsService.updateAdsbService === 'function') {
    const advertiseLocal = Boolean(adsbTracker && adsbTracker.connected && isLocalAdsbHost(cleanHost));
    mdnsService.updateAdsbService({ port: cleanPort, host: cleanHost, enabled: advertiseLocal });
  }
  return { adsbHost: cleanHost, adsbPort: cleanPort };
}

function probeTcpPort(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const net = require('node:net');
    const socket = new net.Socket();
    let responded = false;
    let connected = false;
    let sampleData = '';

    socket.setTimeout(timeoutMs);

    socket.on('connect', () => {
      connected = true;
      setTimeout(() => {
        if (!responded) {
          responded = true;
          try { socket.destroy(); } catch (e) {}
          resolve({ open: true, connected: true, sample: sampleData.trim() });
        }
      }, 350);
    });

    socket.on('data', (chunk) => {
      sampleData += chunk.toString('utf8').slice(0, 100);
      if (!responded) {
        responded = true;
        try { socket.destroy(); } catch (e) {}
        resolve({ open: true, connected: true, sample: sampleData.trim() });
      }
    });

    socket.on('timeout', () => {
      if (!responded) {
        responded = true;
        try { socket.destroy(); } catch (e) {}
        resolve({ open: connected, connected, error: connected ? null : 'timeout' });
      }
    });

    socket.on('error', (err) => {
      if (!responded) {
        responded = true;
        try { socket.destroy(); } catch (e) {}
        resolve({ open: false, connected: false, error: err.code || err.message });
      }
    });

    try {
      socket.connect(port, host);
    } catch (e) {
      resolve({ open: false, connected: false, error: e.message });
    }
  });
}

function probeHttpJson(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const http = require('node:http');
    let responded = false;
    const req = http.get({
      host,
      port,
      path: '/data/aircraft.json',
      timeout: timeoutMs
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk.toString('utf8'); });
      res.on('end', () => {
        if (responded) return;
        responded = true;
        let count = 0;
        try {
          const parsed = JSON.parse(data);
          count = Array.isArray(parsed.aircraft) ? parsed.aircraft.length : 0;
        } catch (e) {}
        resolve({ open: res.statusCode === 200, statusCode: res.statusCode, aircraftCount: count });
      });
    });
    upstreamSocketPool.trackRequest(req);
    req.on('timeout', () => {
      if (!responded) {
        responded = true;
        try { req.destroy(); } catch (e) {}
        resolve({ open: false, error: 'timeout' });
      }
    });
    req.on('error', (err) => {
      if (!responded) {
        responded = true;
        resolve({ open: false, error: err.code || err.message });
      }
    });
  });
}

async function probeAdsbHost(targetHost) {
  const cleanHost = (typeof targetHost === 'string' && targetHost.trim()) ? targetHost.trim() : '127.0.0.1';
  
  const [res30003, res30002, res30005, res80, res8080] = await Promise.all([
    probeTcpPort(cleanHost, 30003),
    probeTcpPort(cleanHost, 30002),
    probeTcpPort(cleanHost, 30005),
    probeHttpJson(cleanHost, 80),
    probeHttpJson(cleanHost, 8080)
  ]);

  let recommendedPort = null;
  if (res30003.open) recommendedPort = 30003;
  else if (res30002.open) recommendedPort = 30002;
  else if (res8080.open) recommendedPort = 8080;
  else if (res80.open) recommendedPort = 80;
  else if (res30005.open) recommendedPort = 30005;

  return {
    success: true,
    host: cleanHost,
    timestamp: Date.now(),
    ports: {
      30003: { name: 'SBS / BaseStation (TCP)', ...res30003 },
      30002: { name: 'Raw Mode S AVR (TCP)', ...res30002 },
      30005: { name: 'Beast Binary (TCP)', ...res30005 },
      80: { name: 'HTTP Web (/data/aircraft.json)', ...res80 },
      8080: { name: 'HTTP Web 8080 (/data/aircraft.json)', ...res8080 }
    },
    recommendedPort
  };
}

function maskApiKey(key) {
  if (!key || typeof key !== 'string') return '';
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '****';
  return trimmed.slice(0, 4) + '...' + trimmed.slice(-4);
}

function decryptFlightRecordWithDjiCli(rawLogPath, apiKey) {
  return new Promise((resolve) => {
    if (!fs.existsSync(DJI_LOG_EXE) || !apiKey || !fs.existsSync(rawLogPath)) {
      return resolve({ success: false, error: 'Parser or API key unavailable' });
    }
    const cachedJsonPath = rawLogPath.replace(/\.txt$/, '_decrypted.json');
    const cachedCsvPath = rawLogPath.replace(/\.txt$/, '_decrypted.csv');
    const cachedGeoPath = rawLogPath.replace(/\.txt$/, '_decrypted.geojson');

    const args = [
      rawLogPath,
      '--api-key', apiKey,
      '--output', cachedJsonPath,
      '--csv', cachedCsvPath,
      '--geojson', cachedGeoPath
    ];

    execFile(DJI_LOG_EXE, args, { timeout: 60000, maxBuffer: 100 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        logWarn('[DJI DECRYPT FAILED]', `CLI error: ${err.message}${stderr ? ` - ${stderr.trim()}` : ''}`);
        if (!fs.existsSync(cachedCsvPath)) {
          return resolve({ success: false, error: stderr ? stderr.trim() : err.message });
        }
      }
      if (fs.existsSync(cachedCsvPath)) {
        try {
          const csvText = fs.readFileSync(cachedCsvPath, 'utf8');
          const { parseCsvTelemetry } = require('./log_decoder.js');
          const telemetry = parseCsvTelemetry(csvText, path.basename(rawLogPath), { filePath: rawLogPath });
          if (telemetry && Array.isArray(telemetry.points) && telemetry.points.length > 0) {
            telemetry.isDecrypted = true;
            telemetry.decryptedVia = 'DJI Cloud API';
            telemetry.isActualFlown = true;
            return resolve({ success: true, telemetry, csvPath: cachedCsvPath });
          }
        } catch (parseErr) {
          return resolve({ success: false, error: parseErr.message });
        }
      }
      return resolve({ success: false, error: 'No output generated by dji-log' });
    });
  });
}

const {
  RemoteIdAirspaceTracker,
  createSyntheticOdidPayload,
  parseRemoteIdPayload
} = require('./remote_id_decoder.js');

const {
  AdsbAirspaceTracker,
  METERS_PER_STATUTE_MILE,
  METERS_PER_NAUTICAL_MILE
} = require('./adsb_tracker.js');

const initialAdsbCfg = getAdsbConfig();
const airspaceTracker = new RemoteIdAirspaceTracker(15);
const adsbTracker = new AdsbAirspaceTracker({
  tcpHost: initialAdsbCfg.adsbHost,
  tcpPort: initialAdsbCfg.adsbPort,
  autoConnect: process.env.NODE_ENV !== 'test' && !process.env.npm_lifecycle_event?.includes('test') && !process.argv.includes('--test') && !process.execArgv.includes('--test') && !process.argv.some(a => a.includes('.test.js'))
});

adsbTracker.on('connected', ({ tcpHost, tcpPort, resolvedHost }) => {
  saveWorkingAdsbConnection(tcpHost, tcpPort, { driverType: 'dump1090-tcp', resolvedHost });
  if (typeof mdnsService !== 'undefined' && mdnsService && typeof mdnsService.updateAdsbService === 'function') {
    mdnsService.updateAdsbService({ port: tcpPort, host: tcpHost, enabled: isLocalAdsbHost(tcpHost) });
  }
  broadcastAirspaceStatus();
  if (typeof dashboardInstance !== 'undefined' && dashboardInstance) dashboardInstance.draw();
});

adsbTracker.on('disconnected', () => {
  if (typeof mdnsService !== 'undefined' && mdnsService && typeof mdnsService.updateAdsbService === 'function') {
    mdnsService.updateAdsbService({ enabled: false });
  }
  broadcastAirspaceStatus();
  if (typeof dashboardInstance !== 'undefined' && dashboardInstance) dashboardInstance.draw();
});

if (!isNoMdns) {
  try {
    mdnsService = new MdnsService({
      hostname: getCliArg('--mdns-name') || process.env.AALAAPI_MDNS_NAME || 'aalaapi-sky',
      instanceName: 'Aalaapi Sky Drone Bridge',
      port: PORT,
      httpsPort: HTTPS_PORT,
      hasHttps: Boolean(!isNoHttps),
      rtmpPort: (typeof videoService !== 'undefined' && videoService.rtmpPort) ? videoService.rtmpPort : 1935,
      adsbHost: initialAdsbCfg.adsbHost,
      adsbPort: initialAdsbCfg.adsbPort,
      adsbEnabled: false,
      version: VERSION,
      nodeId: companionIdentity.nodeId
    });
    mdnsService.on('error', (err) => {
      logWarn('MDNS', `Bonjour mDNS socket warning: ${err && err.message ? err.message : String(err)}`);
    });
  } catch (err) {
    logWarn('[MDNS INIT ERROR]', err.message);
  }
}

// Cache for external online ADS-B feeds (adsb.lol / airplanes.live)
let lastExternalFeedCache = null;

// Server-Sent Events (SSE) active streaming client pools
const sseAirspaceClients = new Set();
const sseRemoteIdClients = new Set();
const sseStatusClients = new Set();
const sseMediaProgressClients = new Set();
const sseUnifiedClients = new Set();
const mcpSseClients = new Map(); // sessionId -> { res, req, sessionId, createdAt }

const sseBroadcastMetrics = {
  status: 0,
  airspace: 0,
  remoteId: 0,
  progress: 0,
  total: 0
};

function broadcastRemoteIdAirspace(drones) {
  const droneList = drones || (typeof airspaceTracker !== 'undefined' && airspaceTracker.getActiveDrones ? airspaceTracker.getActiveDrones() : []);
  if (telemetryBuffer && Array.isArray(droneList) && droneList.length > 0) {
    for (const d of droneList) {
      telemetryBuffer.pushRemoteId(d);
    }
  }
  if (sseRemoteIdClients.size === 0 && sseUnifiedClients.size === 0) return;
  sseBroadcastMetrics.remoteId++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    count: droneList.length,
    totalPackets: (typeof airspaceTracker !== 'undefined' ? airspaceTracker.totalPackets : 0),
    drones: droneList
  });
  for (const client of sseRemoteIdClients) {
    try {
      client.res.write(`data: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseRemoteIdClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: remote-id\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function broadcastCompanionStatus(status) {
  if (sseStatusClients.size === 0 && sseUnifiedClients.size === 0) return;
  sseBroadcastMetrics.status++;
  sseBroadcastMetrics.total++;
  const droneCount = (typeof airspaceTracker !== 'undefined' && airspaceTracker.getActiveDrones)
    ? airspaceTracker.getActiveDrones().length
    : 0;
  const st = status || (typeof cachedRc2Status !== 'undefined' ? cachedRc2Status : { connected: false });
  const mcpMetrics = (typeof mcpServer !== 'undefined' && mcpServer.getMetrics) ? mcpServer.getMetrics() : null;
  const rtmpStatus = (typeof videoService !== 'undefined' && videoService.getRtmpStatus)
    ? videoService.getRtmpStatus()
    : null;
  const videoDevices = (typeof videoService !== 'undefined' && typeof VideoService.getVideoDevices === 'function')
    ? VideoService.getVideoDevices()
    : null;
  const tileCacheStats = (typeof tileCache !== 'undefined' && tileCache.getStats)
    ? tileCache.getStats()
    : null;
  const authSummary = {
    activePilots: (typeof authDb !== 'undefined' && authDb.listPilots) ? authDb.listPilots().length : 0,
    googleSsoConfigured: Boolean(getGoogleClientId())
  };
  const mdnsInfo = mdnsService ? {
    enabled: true,
    hostname: mdnsService.fqdnHost,
    port: mdnsService.port,
    httpsPort: mdnsService.httpsPort,
    rtmpPort: mdnsService.rtmpPort,
    adsbPort: mdnsService.adsbPort,
    services: Array.from(new Set(mdnsService.getAdvertisedRecords().filter(r => r.type === 12 && r.name !== '_services._dns-sd._udp.local').map(r => r.name)))
  } : { enabled: false };
  const httpsInfo = {
    enabled: Boolean(tlsCredentials),
    port: HTTPS_PORT,
    isSelfSigned: tlsCredentials?.isSelfSigned ?? false,
    fingerprint: tlsCredentials?.fingerprint || ''
  };
  const lanAddresses = typeof getLanAddresses === 'function' ? getLanAddresses() : [];
  const bufferMetrics = (typeof telemetryBuffer !== 'undefined' && telemetryBuffer.getMetrics) ? telemetryBuffer.getMetrics() : null;
  const poolSnapshot = (typeof bridgeClusterPool !== 'undefined' && bridgeClusterPool.getSnapshot) ? bridgeClusterPool.getSnapshot() : null;
  const payloadStr = JSON.stringify({ ...st, tileCache: tileCacheStats, droneCount, mcp: mcpMetrics, videoDevices, rtmp: rtmpStatus, auth: authSummary, bufferMetrics, pool: poolSnapshot, mdns: mdnsInfo, https: httpsInfo, lanAddresses, version: VERSION });
  for (const client of sseStatusClients) {
    try {
      client.res.write(`data: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseStatusClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: status\ndata: ${payloadStr}\n\n`);
      if (rtmpStatus) {
        client.res.write(`event: rtmp-status\ndata: ${JSON.stringify(rtmpStatus)}\n\n`);
      }
      if (videoDevices) {
        client.res.write(`event: video-devices\ndata: ${JSON.stringify({ devices: videoDevices })}\n\n`);
      }
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function broadcastAuthUpdate(data = {}) {
  if (sseStatusClients.size === 0 && sseUnifiedClients.size === 0) return;
  const msg = JSON.stringify({ type: 'auth_updated', timestamp: Date.now(), ...data });
  for (const client of sseStatusClients) {
    try {
      client.res.write(`event: auth_updated\ndata: ${msg}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseStatusClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`data: ${JSON.stringify({ type: 'auth', ...data })}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function broadcastMediaProgress(prog) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const p = prog || (typeof mediaPullProgress !== 'undefined' ? mediaPullProgress : { active: false, percent: 0 });
  const payloadStr = JSON.stringify({ success: true, ...p });
  for (const client of sseMediaProgressClients) {
    try {
      client.res.write(`data: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseMediaProgressClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: progress\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function broadcastStitchProgress(prog) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0) return;
  const payloadStr = JSON.stringify({ success: true, ...prog });
  for (const client of sseMediaProgressClients) {
    try {
      client.res.write(`event: stitch-progress\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseMediaProgressClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: stitch-progress\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function broadcastDepthPreviewProgress(prog) {
  if (sseStatusClients.size === 0 && sseUnifiedClients.size === 0 && sseMediaProgressClients.size === 0) return;
  const payloadStr = JSON.stringify({ success: true, ...prog });
  const packet = `event: 3d-preview-progress\ndata: ${payloadStr}\n\n`;
  for (const pool of [sseStatusClients, sseUnifiedClients, sseMediaProgressClients]) {
    for (const client of pool) {
      try {
        client.res.write(packet);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastAiMeshProgress(job) {
  if (sseStatusClients.size === 0 && sseUnifiedClients.size === 0 && sseMediaProgressClients.size === 0) return;
  const payloadStr = JSON.stringify({ success: true, job });
  const packet = `event: ai3d-progress\ndata: ${payloadStr}\n\n`;
  for (const pool of [sseStatusClients, sseUnifiedClients, sseMediaProgressClients]) {
    for (const client of pool) {
      try {
        client.res.write(packet);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastStitchComplete(stitchData) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0) return;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'stitch-complete',
    timestamp: new Date().toISOString(),
    ...stitchData
  });
  for (const client of sseMediaProgressClients) {
    try {
      client.res.write(`event: stitch-complete\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseMediaProgressClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: stitch-complete\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function broadcastNodeOdmProgress(prog) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'nodeodm-progress',
    timestamp: new Date().toISOString(),
    ...prog
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: nodeodm-progress\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastNodeOdmComplete(odmResult) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'nodeodm-complete',
    timestamp: new Date().toISOString(),
    ...odmResult
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: nodeodm-complete\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastSplatProgress(prog) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'splat-progress',
    timestamp: new Date().toISOString(),
    ...prog
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: splat-progress\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastSplatLog(logEntry) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'splat-log',
    timestamp: new Date().toISOString(),
    ...logEntry
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: splat-log\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastSplatComplete(splatResult) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'splat-complete',
    timestamp: new Date().toISOString(),
    ...splatResult
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: splat-complete\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastRealityScanProgress(prog) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'realityscan-progress',
    timestamp: new Date().toISOString(),
    ...prog
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: realityscan-progress\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastRealityScanLog(logEntry) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'realityscan-log',
    timestamp: new Date().toISOString(),
    ...logEntry
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: realityscan-log\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastRealityScanComplete(rsResult) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'realityscan-complete',
    timestamp: new Date().toISOString(),
    ...rsResult
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: realityscan-complete\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastRealityScanLiveStatus(statusSnap) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'realityscan-live-status',
    timestamp: new Date().toISOString(),
    ...statusSnap
  });
  for (const pool of [sseUnifiedClients, sseStatusClients, sseMediaProgressClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: realityscan-live-status\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastRealityScanLiveCloud(cloudPayload) {
  if (sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'realityscan-live-cloud',
    timestamp: new Date().toISOString(),
    ...cloudPayload
  });
  for (const pool of [sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: realityscan-live-cloud\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

realityScanLiveBridge.on('status', (snap) => broadcastRealityScanLiveStatus(snap));
realityScanLiveBridge.on('cloud', (cloud) => broadcastRealityScanLiveCloud(cloud));

function broadcastGpuQueueUpdate(snapshot) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'gpu-queue-update',
    timestamp: new Date().toISOString(),
    queue: snapshot
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: gpu-queue-update\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

const gpuQueue = createGpuQueue({
  onUpdate: (snapshot) => broadcastGpuQueueUpdate(snapshot)
});

function broadcastPipelineProgress(snapshot) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'pipeline-progress',
    timestamp: new Date().toISOString(),
    pipeline: snapshot,
    ...snapshot
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: pipeline-progress\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastPipelineComplete(snapshot) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'pipeline-complete',
    timestamp: new Date().toISOString(),
    pipeline: snapshot,
    ...snapshot
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: pipeline-complete\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastGpuProfileChanged(payload) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'gpu-profile-changed',
    timestamp: new Date().toISOString(),
    ...payload
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: gpu-profile-changed\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

function broadcastCloudGpuShutdown(payload) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0 && sseStatusClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'cloud-gpu-shutdown',
    timestamp: new Date().toISOString(),
    ...payload
  });
  for (const pool of [sseMediaProgressClients, sseUnifiedClients, sseStatusClients]) {
    for (const client of pool) {
      try {
        client.res.write(`event: cloud-gpu-shutdown\ndata: ${payloadStr}\n\n`);
      } catch (_) {
        try { client.res.end(); } catch (e) {}
        pool.delete(client);
      }
    }
  }
}

const pipelineOrchestrator = createPipelineOrchestrator({
  gpuQueue,
  nodeodmClient,
  splatClient,
  onProgress: (snapshot) => broadcastPipelineProgress(snapshot),
  onComplete: (snapshot) => broadcastPipelineComplete(snapshot),
  onNodeOdmProgress: (prog) => broadcastNodeOdmProgress(prog),
  onNodeOdmComplete: (res) => broadcastNodeOdmComplete(res),
  onSplatProgress: (prog) => broadcastSplatProgress(prog),
  onSplatLog: (entry) => broadcastSplatLog(entry),
  onSplatComplete: (res) => broadcastSplatComplete(res),
  stopCloudPodFn: async (profileId, opts) => {
    const res = await cloudGpuProfiles.stopCloudGpuPod(profileId, opts);
    broadcastCloudGpuShutdown(res);
    return res;
  }
});

function broadcastIngestComplete(ingestData) {
  if (sseMediaProgressClients.size === 0 && sseUnifiedClients.size === 0) return;
  sseBroadcastMetrics.progress++;
  sseBroadcastMetrics.total++;
  const payloadStr = JSON.stringify({
    success: true,
    event: 'ingest-complete',
    timestamp: new Date().toISOString(),
    ...ingestData
  });
  for (const client of sseMediaProgressClients) {
    try {
      client.res.write(`event: ingest-complete\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseMediaProgressClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: ingest-complete\ndata: ${payloadStr}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

function getAirspaceStatusPayload() {
  const status = adsbTracker ? adsbTracker.getStatus() : {};
  const cfg = getAdsbConfig();
  return Object.assign({
    success: true,
    adsbHost: cfg.adsbHost,
    adsbPort: cfg.adsbPort,
    rustAdsbActive: Boolean(rustAdsbActive),
    rustAdsbTuner: rustAdsbTuner || null,
    rustAdsbError: rustAdsbError || null,
    sseClients: sseAirspaceClients.size,
    externalFeed: lastExternalFeedCache ? {
      key: lastExternalFeedCache.key,
      ageSeconds: Math.round((Date.now() - lastExternalFeedCache.timestamp) / 1000),
      lastCount: lastExternalFeedCache.data?.count || 0
    } : null
  }, status);
}

function broadcastAirspaceStatus() {
  if (sseAirspaceClients.size === 0 && sseUnifiedClients.size === 0) return;
  sseBroadcastMetrics.airspace++;
  sseBroadcastMetrics.total++;
  const statusPayload = JSON.stringify(getAirspaceStatusPayload());
  for (const client of sseAirspaceClients) {
    try {
      client.res.write(`event: status\ndata: ${statusPayload}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseAirspaceClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      client.res.write(`event: status\ndata: ${statusPayload}\n\n`);
    } catch (_) {
      try { client.res.end(); } catch (e) {}
      sseUnifiedClients.delete(client);
    }
  }
}

adsbTracker.on('broadcast', () => {
  broadcastAirspaceStatus();
  if (telemetryBuffer && typeof adsbTracker.getAirspaceBounds === 'function') {
    const acBounds = adsbTracker.getAirspaceBounds({});
    if (acBounds && Array.isArray(acBounds.aircraft) && acBounds.aircraft.length > 0) {
      for (const ac of acBounds.aircraft) {
        telemetryBuffer.pushAdsb(ac);
      }
    }
  }
  if (sseAirspaceClients.size === 0 && sseUnifiedClients.size === 0) return;
  for (const client of sseAirspaceClients) {
    try {
      const payload = adsbTracker.getAirspaceBounds(client.criteria);
      client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch (e) {
      try { client.res.end(); } catch (_) {}
      sseAirspaceClients.delete(client);
    }
  }
  for (const client of sseUnifiedClients) {
    try {
      const payload = adsbTracker.getAirspaceBounds(client.criteria || {});
      client.res.write(`event: airspace\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch (e) {
      try { client.res.end(); } catch (_) {}
      sseUnifiedClients.delete(client);
    }
  }
});

airspaceTracker.on('broadcast', () => {
  broadcastRemoteIdAirspace();
});
airspaceTracker.on('update', (drones) => {
  broadcastRemoteIdAirspace(drones);
});

// SSE Keepalive heartbeat every 15s to keep connections alive through proxies
const sseKeepaliveTimer = setInterval(() => {
  const pools = [sseAirspaceClients, sseRemoteIdClients, sseStatusClients, sseMediaProgressClients, sseUnifiedClients];
  for (const pool of pools) {
    if (pool.size === 0) continue;
    for (const client of pool) {
      try {
        client.res.write(': keepalive\n\n');
      } catch (e) {
        try { client.res.end(); } catch (_) {}
        pool.delete(client);
      }
    }
  }

  // MCP SSE Keepalive
  if (mcpSseClients.size > 0) {
    for (const [sessionId, client] of mcpSseClients) {
      try {
        client.res.write(': keepalive\n\n');
      } catch (e) {
        try { client.res.end(); } catch (_) {}
        mcpSseClients.delete(sessionId);
      }
    }
  }
}, 15000);
if (sseKeepaliveTimer.unref) sseKeepaliveTimer.unref();

// Periodic 1-second refresh for Remote ID ages & uptime when streaming
let lastRemoteIdBroadcastCount = 0;
const sseRemoteIdTicker = setInterval(() => {
  if (sseRemoteIdClients.size > 0 || sseUnifiedClients.size > 0) {
    const active = airspaceTracker.getActiveDrones();
    if (active.length > 0 || lastRemoteIdBroadcastCount > 0) {
      broadcastRemoteIdAirspace(active);
    }
    lastRemoteIdBroadcastCount = active.length;
  }
}, 1000);
if (sseRemoteIdTicker.unref) sseRemoteIdTicker.unref();

// Periodic 3-second refresh for Airspace / ADS-B status & hardware diagnostics when streaming
const sseAirspaceStatusTicker = setInterval(() => {
  if (sseAirspaceClients.size > 0 || sseUnifiedClients.size > 0) {
    broadcastAirspaceStatus();
  }
}, 3000);
if (sseAirspaceStatusTicker.unref) sseAirspaceStatusTicker.unref();

function getSseAirspaceClientsCount() {
  return sseAirspaceClients.size;
}

function getSseClientsCount() {
  return {
    airspace: sseAirspaceClients.size,
    remoteId: sseRemoteIdClients.size,
    status: sseStatusClients.size,
    mediaProgress: sseMediaProgressClients.size,
    unified: sseUnifiedClients.size,
    mcp: mcpSseClients.size,
    total: sseAirspaceClients.size + sseRemoteIdClients.size + sseStatusClients.size + sseMediaProgressClients.size + sseUnifiedClients.size + mcpSseClients.size,
    events: { ...sseBroadcastMetrics }
  };
}

let bleScannerProc = null;
let bleScannerActive = false;
let bleScannerPending = false;
let bleScannerEngine = null; // 'rust' | 'csharp' | null
let bleStaggerTimer = null;
let totalBlePackets = 0;

let wifiScannerProc = null;
let wifiScannerActive = false;
let wifiScannerPending = false;
let wifiScannerEngine = null; // 'rust' | 'csharp' | null
let wifiStaggerTimer = null;
let totalWifiPackets = 0;

let rustAdsbProc = null;
let rustAdsbActive = false;
let rustAdsbTuner = null;
let rustAdsbError = null;

function resolveRustAdsbBinary() {
  if (process.argv.includes('--external-dump1090') || process.env.AALAAPI_EXTERNAL_DUMP1090 === '1') {
    return null;
  }
  const binName = process.platform === 'win32' ? 'aalaapi-adsb.exe' : 'aalaapi-adsb';
  const candidates = [
    process.env.AALAAPI_ADSB_BIN || null,
    path.resolve(__dirname, '../../rust/aalaapi-adsb/target/release', binName),
    path.resolve(__dirname, '../../rust/aalaapi-adsb/target/debug', binName),
    path.join(__dirname, binName),
    path.join(__dirname, 'bin', binName)
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {}
  }
  return null;
}

function shouldStartRustAdsb(hw, cfg, rustBin) {
  if (!rustBin || !hw || !hw.detected) return { start: false, reason: 'no_hardware_or_binary' };
  if (hw.driverStatus && hw.driverStatus !== 'ready' && hw.driverStatus !== 'ok') {
    return { start: false, reason: hw.driverStatus };
  }
  if (cfg && cfg.adsbLocked) {
    const isLocal = cfg.adsbHost === '127.0.0.1' || cfg.adsbHost === 'localhost' || cfg.adsbHost === '::1';
    if (!isLocal) return { start: false, reason: 'locked_remote' };
  }
  return { start: true, reason: 'ready' };
}

function startRustAdsbDaemon() {
  const rustBin = resolveRustAdsbBinary();
  if (!rustBin) return false;
  const cfg = getAdsbConfig();

  let hw = null;
  try {
    hw = companionDriver.checkRtlSdrHardware();
  } catch (_) {
    return false;
  }

  const decision = shouldStartRustAdsb(hw, cfg, rustBin);
  if (!decision.start) {
    if (decision.reason === 'needs_zadig') {
      logWarn('[ADS-B RUST]', 'RTL-SDR USB dongle detected, but WinUSB driver is missing (Problem Code 28). Run Zadig to install WinUSB on Interface 0 for native Rust ADS-B.');
    }
    return false;
  }

  try {
    if (rustAdsbProc) stopRustAdsbDaemon();
    const sbsPort = cfg.adsbPort || 30003;
    const args = ['rtlsdr', `--sbs-port=${sbsPort}`, '--avr-port=30002'];
    logStartupBreadcrumb('RUST_ADSB_SPAWN', `args=${args.join(' ')}`);
    const proc = spawn(rustBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    rustAdsbProc = proc;
    rustAdsbActive = true;
    rustAdsbError = null;

    // Point local tracker at the native Rust daemon when a local dongle is plugged in
    const isLocal = cfg.adsbHost === '127.0.0.1' || cfg.adsbHost === 'localhost' || cfg.adsbHost === '::1';
    if (!isLocal && adsbTracker && typeof adsbTracker.updateServerConfig === 'function') {
      adsbTracker.updateServerConfig({ tcpHost: '127.0.0.1', tcpPort: sbsPort });
    }

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      if (line && line.startsWith('[ADSB_DAEMON_STARTED]')) {
        const m = line.match(/tuner=(\S+)/);
        if (m) rustAdsbTuner = m[1];
        rustAdsbError = null;
        logSuccess('[ADS-B RUST]', `Native Rust RTL-SDR ADS-B daemon active (tuner=${rustAdsbTuner || 'R82xx'}, SBS :${sbsPort})`);
        if (adsbTracker && isLocalAdsbHost(adsbTracker.tcpHost) && typeof adsbTracker.reconnectNow === 'function') {
          adsbTracker.reconnectNow();
        }
        broadcastAirspaceStatus();
        if (dashboardInstance) dashboardInstance.draw();
      }
    });
    if (proc.stderr) {
      const rlErr = readline.createInterface({ input: proc.stderr });
      rlErr.on('line', (line) => {
        if (line && line.trim()) {
          const cleanLine = line.trim();
          const errMatch = cleanLine.match(/^\[ADSB_DAEMON_ERROR\]\s*(.+)$/);
          if (errMatch) {
            rustAdsbError = errMatch[1].trim();
          } else if (!rustAdsbError) {
            rustAdsbError = cleanLine;
          }
          logWarn('[ADS-B RUST]', cleanLine);
          broadcastAirspaceStatus();
        }
      });
    }
    proc.on('exit', () => {
      if (rustAdsbProc === proc) {
        rustAdsbActive = false;
        rustAdsbProc = null;
        broadcastAirspaceStatus();
        if (dashboardInstance) dashboardInstance.draw();
      }
    });
    proc.on('error', (err) => {
      if (rustAdsbProc === proc) {
        rustAdsbActive = false;
        rustAdsbError = err && err.message ? err.message : String(err);
      }
      logWarn('[ADS-B RUST]', `Rust ADS-B daemon error: ${err.message} (falling back to dump1090 TCP)`);
      broadcastAirspaceStatus();
    });
    return true;
  } catch (err) {
    rustAdsbActive = false;
    rustAdsbError = err && err.message ? err.message : String(err);
    logWarn('[ADS-B RUST]', `Failed to start Rust ADS-B daemon: ${err.message}`);
    return false;
  }
}

function stopRustAdsbDaemon() {
  if (rustAdsbProc) {
    const proc = rustAdsbProc;
    rustAdsbProc = null;
    rustAdsbActive = false;
    gracefulStopChild(proc, 500);
  }
}

function resolveRustRemoteIdBinary() {
  if (process.argv.includes('--legacy-scanners') || process.env.AALAAPI_LEGACY_SCANNERS === '1') {
    return null;
  }
  const binName = process.platform === 'win32' ? 'aalaapi-remote-id.exe' : 'aalaapi-remote-id';
  const candidates = [
    process.env.AALAAPI_REMOTE_ID_BIN || null,
    path.resolve(__dirname, '../../rust/aalaapi-remote-id/target/release', binName),
    path.resolve(__dirname, '../../rust/aalaapi-remote-id/target/debug', binName),
    path.join(__dirname, binName),
    path.join(__dirname, 'bin', binName)
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {}
  }
  return null;
}

const STARTUP_BREADCRUMB_LOG = path.resolve(__dirname, '../../scratch/bridge_startup.log');

function resetStartupBreadcrumbLog(logPath = STARTUP_BREADCRUMB_LOG) {
  try {
    const dir = path.dirname(logPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(logPath, 'w');
    const header = `[${new Date().toISOString()}] [BOOT] Aalaapi Sky Bridge v${VERSION} pid=${process.pid} platform=${process.platform}\n`;
    fs.writeSync(fd, header);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch (_) {}
}

function logStartupBreadcrumb(phase, detail = '', logPath = STARTUP_BREADCRUMB_LOG) {
  try {
    const dir = path.dirname(logPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = `[${new Date().toISOString()}] [${phase}]${detail ? ' ' + detail : ''}\n`;
    const fd = fs.openSync(logPath, 'a');
    fs.writeSync(fd, line);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch (_) {}
}

function resolveScannerConfig(argv = process.argv, env = process.env, fileCfg = null) {
  const args = Array.isArray(argv) ? argv : [];
  const cfg = fileCfg || (typeof loadCompanionConfig === 'function' ? loadCompanionConfig() : {}) || {};

  const safeMode = args.includes('--safe-mode') || env.AALAAPI_SAFE_MODE === '1' || env.AALAAPI_SAFE_MODE === 'true' || cfg.safeMode === true;
  const noBle = safeMode || args.includes('--no-ble') || env.AALAAPI_DISABLE_BLE === '1' || env.AALAAPI_DISABLE_BLE === 'true' || cfg.enableBleScanner === false;
  const noWifi = safeMode || args.includes('--no-wifi') || env.AALAAPI_DISABLE_WIFI === '1' || env.AALAAPI_DISABLE_WIFI === 'true' || cfg.enableWifiScanner === false;

  const bleActive = !safeMode && (args.includes('--ble-active') || env.AALAAPI_BLE_ACTIVE === '1' || env.AALAAPI_BLE_ACTIVE === 'true' || cfg.bleScanMode === 'active');
  const bleExtended = !safeMode && (args.includes('--ble-extended') || env.AALAAPI_BLE_EXTENDED === '1' || env.AALAAPI_BLE_EXTENDED === 'true' || cfg.bleAllowExtended === true);
  const wifiActiveScan = !safeMode && (args.includes('--wifi-active-scan') || env.AALAAPI_WIFI_ACTIVE_SCAN === '1' || env.AALAAPI_WIFI_ACTIVE_SCAN === 'true' || cfg.wifiPassiveScan === false);

  let wifiIntervalMs = 15000;
  const intervalArg = args.find(a => typeof a === 'string' && a.startsWith('--wifi-interval='));
  if (intervalArg) {
    const parsed = parseInt(intervalArg.slice('--wifi-interval='.length), 10);
    if (!isNaN(parsed)) wifiIntervalMs = parsed;
  } else if (env.AALAAPI_WIFI_INTERVAL_MS) {
    const parsed = parseInt(env.AALAAPI_WIFI_INTERVAL_MS, 10);
    if (!isNaN(parsed)) wifiIntervalMs = parsed;
  } else if (typeof cfg.wifiScanIntervalMs === 'number' && !isNaN(cfg.wifiScanIntervalMs)) {
    wifiIntervalMs = cfg.wifiScanIntervalMs;
  }
  wifiIntervalMs = Math.max(3500, Math.min(300000, wifiIntervalMs));

  return {
    safeMode,
    enableBle: !noBle,
    enableWifi: !noWifi,
    bleMode: bleActive ? 'active' : 'passive',
    bleExtended,
    wifiMode: wifiActiveScan ? 'active' : 'passive',
    wifiIntervalMs
  };
}

let scannerConfig = resolveScannerConfig();
let wirelessAdapterGuard = { detected: false, adapters: [], guardLabel: null };

function getScannerStatus() {
  const rustBin = resolveRustRemoteIdBinary();
  return {
    safeMode: !!scannerConfig.safeMode,
    guardLabel: wirelessAdapterGuard.guardLabel || null,
    sensitiveAdapters: wirelessAdapterGuard.adapters || [],
    rustBinaryAvailable: !!rustBin,
    ble: {
      supported: companionDriver.supportsNativeBleScanner() || !!rustBin,
      enabled: !!scannerConfig.enableBle,
      active: !!bleScannerActive,
      pending: !!bleScannerPending,
      engine: bleScannerActive ? bleScannerEngine : (rustBin ? 'rust' : 'csharp'),
      mode: scannerConfig.bleMode,
      extended: !!scannerConfig.bleExtended,
      packets: totalBlePackets
    },
    wifi: {
      supported: companionDriver.supportsNativeWifiScanner(),
      enabled: !!scannerConfig.enableWifi,
      active: !!wifiScannerActive,
      pending: !!wifiScannerPending,
      engine: wifiScannerActive ? wifiScannerEngine : (rustBin ? 'rust' : 'csharp'),
      mode: scannerConfig.wifiMode,
      intervalMs: scannerConfig.wifiIntervalMs,
      packets: totalWifiPackets
    }
  };
}

// In-Memory Temporary Flight Restriction (TFR) NOTAM Cache
const tfrCache = {
  list: null,
  listTimestamp: 0,
  geojson: null,
  geojsonTimestamp: 0,
  details: new Map()
};
const TFR_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

function fetchHttpsJson(urlStr, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = https.get(urlStr, { headers: { 'User-Agent': 'AalaapiSkyMissionPlanner/1.0' } }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(parsed);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

const { getCompanionDriver } = require('./drivers');
const companionDriver = getCompanionDriver();
const IS_WINDOWS = companionDriver.isWindows;

function startBleScanner() {
  const rustBin = resolveRustRemoteIdBinary();
  if (!rustBin && !companionDriver.supportsNativeBleScanner()) {
    logDetail('BLE Scanner', `Live Bluetooth sniffing requires Windows or compiled Rust aalaapi-remote-id; skipped on ${companionDriver.platform}`);
    return;
  }

  let spawnExe = rustBin;
  let spawnPrefixArgs = rustBin ? ['ble'] : [];
  let chosenEngine = rustBin ? 'rust' : 'csharp';

  if (!spawnExe) {
    const exePath = path.join(__dirname, 'BleScanner.exe');
    const csPath = path.join(__dirname, 'ble_scanner.cs');
    const needsCompile = !fs.existsSync(exePath) || (fs.existsSync(csPath) && fs.statSync(csPath).mtimeMs > fs.statSync(exePath).mtimeMs);

    if (needsCompile) {
      try {
        const cscPath = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
        if (fs.existsSync(cscPath) && fs.existsSync(csPath)) {
          // Stop any running scanner first to allow overwrite
          try { execSync('taskkill /F /IM BleScanner.exe', { stdio: 'ignore' }); } catch (e) {}
          const args = [
            '/noconfig', '/target:exe', `/out:${exePath}`,
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\mscorlib.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Core.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.WindowsRuntime.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.InteropServices.WindowsRuntime.dll',
            '/r:C:\\Windows\\System32\\WinMetadata\\Windows.Foundation.winmd',
            '/r:C:\\Windows\\System32\\WinMetadata\\Windows.Devices.winmd',
            '/r:C:\\Windows\\System32\\WinMetadata\\Windows.Storage.winmd',
            csPath
          ];
          execFileSync(cscPath, args, { stdio: 'ignore' });
        }
      } catch (e) {
        logError('[BLE SCANNER]', `Auto-compilation error: ${e.message}`);
      }
    }

    if (!fs.existsSync(exePath)) {
      logWarn('[BLE SCANNER]', 'BleScanner.exe not found. Live BLE sniffing unavailable.');
      return;
    }
    spawnExe = exePath;
  }

  try {
    if (bleScannerProc) {
      stopBleScanner();
    }
    const bleArgs = [
      ...spawnPrefixArgs,
      scannerConfig.bleMode === 'active' ? '--active' : '--passive',
      scannerConfig.bleExtended ? '--extended' : '--no-extended'
    ];
    logStartupBreadcrumb('BLE_SCANNER_SPAWN', `engine=${chosenEngine} args=${bleArgs.join(' ')}`);
    bleScannerPending = false;
    bleScannerEngine = chosenEngine;
    bleScannerProc = spawn(spawnExe, bleArgs, { stdio: ['pipe', 'pipe', 'ignore'] });
    bleScannerActive = true;
    if (chosenEngine === 'rust') {
      logDetail('BLE Scanner', `Started native Rust Remote ID BLE engine (${scannerConfig.bleMode})`);
    }

    const rl = readline.createInterface({ input: bleScannerProc.stdout });
    rl.on('line', (line) => {
      if (!line || !line.startsWith('ADV|')) return;
      totalBlePackets++;
      const parts = line.split('|');
      if (parts.length >= 5) {
        const mac = parts[1];
        const rssi = parseInt(parts[2], 10) || -70;
        const typeHex = parts[3];
        const payloadHex = parts[4];

        // Fast pre-filter before buffer decoding
        if (payloadHex.length < 40 && !payloadHex.includes('FAFF') && !payloadHex.includes('FFFA') && !payloadHex.startsWith('8808') && !payloadHex.startsWith('0888') && !payloadHex.startsWith('F0') && !payloadHex.startsWith('F1') && !payloadHex.startsWith('F2')) {
          return;
        }

        // Decode ASTM Remote ID frame
        const msgs = parseRemoteIdPayload(payloadHex, typeHex);
        if (msgs && msgs.length > 0) {
          const drone = airspaceTracker.processAdvertisement({ mac, rssi, rawPayload: payloadHex });
          if (drone && drone.uasId && drone.uasId !== 'Awaiting ID...') {
            const now = Date.now();
            if (!drone._lastLogged || now - drone._lastLogged > 3500) {
              drone._lastLogged = now;
              const totalSec = Math.max(0, Math.floor((now - drone.firstSeen) / 1000));
              const mins = Math.floor(totalSec / 60);
              const secs = totalSec % 60;
              const uptimeStr = mins > 0 ? `${mins}m ${secs.toString().padStart(2, '0')}s` : `${secs}s`;

              const posText = drone.latitude !== null ? `Pos: (${drone.latitude}, ${drone.longitude})` : 'Pos: Acquiring GPS...';
              let altText = 'Alt: N/A';
              if (drone.altitudeGeodetic !== null) {
                const feetMsl = Math.round(drone.altitudeGeodetic * 3.28084);
                const aglPart = drone.heightAgl !== null ? ` [${drone.heightAgl}m AGL]` : '';
                altText = `Alt: ${drone.altitudeGeodetic}m MSL (${feetMsl}ft)${aglPart}`;
              }
              logSuccess('[BLE RID LIVE]', `🛰️ Detected ${drone.model} [${drone.uasId}] • ${posText} • ${altText} • On: ${uptimeStr} (${drone.packetCount} pkts) • RSSI: ${drone.rssi} dBm`);
            }
          }
        }
      }
    });

    bleScannerProc.on('error', (err) => {
      bleScannerActive = false;
      logError('[BLE SCANNER]', `Process error: ${err.message}`);
    });

    bleScannerProc.on('exit', () => {
      bleScannerActive = false;
    });
  } catch (err) {
    logError('[BLE SCANNER]', `Failed to start BLE scanner: ${err.message}`);
  }
}

function startWifiScanner() {
  if (!companionDriver.supportsNativeWifiScanner()) {
    logDetail('Wi-Fi Scanner', `Native Wi-Fi packet capture is Windows-only; skipped on ${companionDriver.platform}`);
    return;
  }

  const rustBin = resolveRustRemoteIdBinary();
  let spawnExe = rustBin;
  let spawnPrefixArgs = rustBin ? ['wifi'] : [];
  let chosenEngine = rustBin ? 'rust' : 'csharp';

  if (!spawnExe) {
    const exePath = path.join(__dirname, 'WifiScanner.exe');
    const csPath = path.join(__dirname, 'wifi_scanner.cs');
    const needsCompile = !fs.existsSync(exePath) || (fs.existsSync(csPath) && fs.statSync(csPath).mtimeMs > fs.statSync(exePath).mtimeMs);

    if (needsCompile) {
      try {
        const cscPath = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
        if (fs.existsSync(cscPath) && fs.existsSync(csPath)) {
          try { execSync('taskkill /F /IM WifiScanner.exe', { stdio: 'ignore' }); } catch (e) {}
          const args = [
            '/noconfig', '/target:exe', `/out:${exePath}`,
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\mscorlib.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.dll',
            '/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Core.dll',
            csPath
          ];
          execFileSync(cscPath, args, { stdio: 'ignore' });
        }
      } catch (e) {
        logError('[WIFI SCANNER]', `Auto-compilation error: ${e.message}`);
      }
    }

    if (!fs.existsSync(exePath)) {
      logWarn('[WIFI SCANNER]', 'WifiScanner.exe not found. Live 2.4/5.8GHz Wi-Fi sniffing unavailable.');
      return;
    }
    spawnExe = exePath;
  }

  try {
    if (wifiScannerProc) {
      stopWifiScanner();
    }
    const wifiArgs = [
      ...spawnPrefixArgs,
      scannerConfig.wifiMode === 'active' ? '--active-scan' : '--passive',
      `--interval=${scannerConfig.wifiIntervalMs}`
    ];
    logStartupBreadcrumb('WIFI_SCANNER_SPAWN', `engine=${chosenEngine} args=${wifiArgs.join(' ')}`);
    wifiScannerPending = false;
    wifiScannerEngine = chosenEngine;
    wifiScannerProc = spawn(spawnExe, wifiArgs, { stdio: ['pipe', 'pipe', 'ignore'] });
    wifiScannerActive = true;
    if (chosenEngine === 'rust') {
      logDetail('Wi-Fi Scanner', `Started native Rust Remote ID Wi-Fi engine (${scannerConfig.wifiMode})`);
    }

    const rl = readline.createInterface({ input: wifiScannerProc.stdout });
    rl.on('line', (line) => {
      if (!line || !line.startsWith('WIFI|')) return;
      totalWifiPackets++;
      const parts = line.split('|');
      if (parts.length >= 6) {
        const mac = parts[1];
        const rssi = parseInt(parts[2], 10) || -60;
        const freq = parseInt(parts[3], 10) || 2400;
        const quality = parseInt(parts[4], 10) || 80;
        const ssid = parts[5];
        const ieHex = parts[6] || '';

        const drone = airspaceTracker.processWifiBeacon({ mac, ssid, freq, rssi, quality, ieHex });
        if (drone && drone.uasId) {
          const now = Date.now();
          if (!drone._lastLogged || now - drone._lastLogged > 3500) {
            drone._lastLogged = now;
            const totalSec = Math.max(0, Math.floor((now - drone.firstSeen) / 1000));
            const mins = Math.floor(totalSec / 60);
            const secs = totalSec % 60;
            const uptimeStr = mins > 0 ? `${mins}m ${secs.toString().padStart(2, '0')}s` : `${secs}s`;

            const freqStr = freq >= 5000 ? `5.8 GHz (${freq} MHz)` : `2.4 GHz (${freq} MHz)`;
            logSuccess('[WIFI RF LIVE]', `🛰️ Detected ${drone.model} [${drone.uasId}] • ${freqStr} • RSSI: ${drone.rssi} dBm (Quality: ${drone.signalQuality || 80}%) • Active: ${uptimeStr}`);
          }
        }
      }
    });

    wifiScannerProc.on('error', (err) => {
      wifiScannerActive = false;
      logError('[WIFI SCANNER]', `Process error: ${err.message}`);
    });

    wifiScannerProc.on('exit', () => {
      wifiScannerActive = false;
    });
  } catch (err) {
    logError('[WIFI SCANNER]', `Failed to start Wi-Fi scanner: ${err.message}`);
  }
}

function gracefulStopChild(proc, graceMs = 500) {
  if (!proc) return;
  try {
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.write('quit\n');
      proc.stdin.end();
    }
  } catch (e) {}
  const timer = setTimeout(() => {
    try {
      if (proc.exitCode === null && !proc.killed) {
        proc.kill();
      }
    } catch (e) {}
  }, graceMs);
  if (typeof timer.unref === 'function') timer.unref();
  proc.once('exit', () => clearTimeout(timer));
}

function stopBleScanner() {
  if (bleStaggerTimer) {
    clearTimeout(bleStaggerTimer);
    bleStaggerTimer = null;
  }
  bleScannerPending = false;
  if (bleScannerProc) {
    const proc = bleScannerProc;
    bleScannerProc = null;
    bleScannerActive = false;
    gracefulStopChild(proc, 500);
  } else {
    bleScannerActive = false;
  }
}

function stopWifiScanner() {
  if (wifiStaggerTimer) {
    clearTimeout(wifiStaggerTimer);
    wifiStaggerTimer = null;
  }
  wifiScannerPending = false;
  if (wifiScannerProc) {
    const proc = wifiScannerProc;
    wifiScannerProc = null;
    wifiScannerActive = false;
    gracefulStopChild(proc, 500);
  } else {
    wifiScannerActive = false;
  }
}

function toggleBleScanner(forceState = null) {
  const shouldEnable = typeof forceState === 'boolean' ? forceState : !(bleScannerActive || bleScannerPending);
  scannerConfig.enableBle = shouldEnable;
  if (shouldEnable) {
    startBleScanner();
    logSuccess('[RF SCANNER]', `BLE scanner ENABLED (${scannerConfig.bleMode}${scannerConfig.bleExtended ? '+ext' : ''})`);
  } else {
    stopBleScanner();
    logWarn('[RF SCANNER]', 'BLE scanner DISABLED');
  }
  if (dashboardInstance) dashboardInstance.draw();
  return getScannerStatus();
}

function toggleWifiScanner(forceState = null) {
  const shouldEnable = typeof forceState === 'boolean' ? forceState : !(wifiScannerActive || wifiScannerPending);
  scannerConfig.enableWifi = shouldEnable;
  if (shouldEnable) {
    startWifiScanner();
    logSuccess('[RF SCANNER]', `Wi-Fi scanner ENABLED (${scannerConfig.wifiMode}, ${Math.round(scannerConfig.wifiIntervalMs / 1000)}s)`);
  } else {
    stopWifiScanner();
    logWarn('[RF SCANNER]', 'Wi-Fi scanner DISABLED');
  }
  if (dashboardInstance) dashboardInstance.draw();
  return getScannerStatus();
}

function toggleRfScanProfile(targetProfile = null) {
  const nextMode = (targetProfile === 'active' || targetProfile === 'passive')
    ? targetProfile
    : (scannerConfig.bleMode === 'passive' && scannerConfig.wifiMode === 'passive' ? 'active' : 'passive');
  scannerConfig.bleMode = nextMode;
  scannerConfig.wifiMode = nextMode;
  if (nextMode === 'passive') {
    scannerConfig.bleExtended = false;
  }
  const bleWasRunning = bleScannerActive;
  const wifiWasRunning = wifiScannerActive;
  if (bleWasRunning) {
    stopBleScanner();
    setTimeout(() => { if (scannerConfig.enableBle) startBleScanner(); }, 600);
  }
  if (wifiWasRunning) {
    stopWifiScanner();
    setTimeout(() => { if (scannerConfig.enableWifi) startWifiScanner(); }, 800);
  }
  logWarn('[RF SCANNER]', `RF Scan Profile switched to ${nextMode.toUpperCase()}${nextMode === 'active' && wirelessAdapterGuard.detected ? ` (Warning: ${wirelessAdapterGuard.guardLabel} active)` : ''}`);
  if (dashboardInstance) dashboardInstance.draw();
  return getScannerStatus();
}

// Clean up child scanner processes
function stopScanners() {
  stopBleScanner();
  stopWifiScanner();
  stopRustAdsbDaemon();
  if (adsbTracker) {
    try { adsbTracker.destroy(); } catch (e) {}
  }
  if (typeof videoService !== 'undefined' && videoService && typeof videoService.stop === 'function') {
    try { videoService.stop(); } catch (e) {}
  }
  if (typeof mdnsService !== 'undefined' && mdnsService && typeof mdnsService.stop === 'function') {
    try { mdnsService.stop(); } catch (e) {}
    mdnsService = null;
  }
  if (typeof depthPreviewEngine !== 'undefined' && depthPreviewEngine && typeof depthPreviewEngine.cleanupActiveWorkers === 'function') {
    try { depthPreviewEngine.cleanupActiveWorkers(); } catch (e) {}
  }
}

process.on('exit', () => stopScanners());
process.on('SIGINT', () => {
  stopScanners();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopScanners();
  process.exit(0);
});

// Ensure directories exist
if (!fs.existsSync(STAGING_DIR)) fs.mkdirSync(STAGING_DIR, { recursive: true });
if (!fs.existsSync(LATEST_DIR)) fs.mkdirSync(LATEST_DIR, { recursive: true });

// ANSI Styling Tokens
const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  bgCyan: '\x1b[46m',
  bgGreen: '\x1b[42m',
  bgYellow: '\x1b[43m',
  bgRed: '\x1b[41m',
  black: '\x1b[30m'
};

function getTimestamp() {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

function logInfo(tag, msg) {
  const line = `${colors.gray}[${getTimestamp()}]${colors.reset} ${colors.cyan}${colors.bold}${tag}${colors.reset} ${msg}`;
  if (dashboardInstance) {
    dashboardInstance.pushLog(line);
    if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
  } else {
    console.log(line);
  }
}

function logSuccess(tag, msg) {
  const line = `${colors.gray}[${getTimestamp()}]${colors.reset} ${colors.green}${colors.bold}${tag}${colors.reset} ${msg}`;
  if (dashboardInstance) {
    dashboardInstance.pushLog(line);
    if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
  } else {
    console.log(line);
  }
}

function logWarn(tag, msg) {
  const line = `${colors.gray}[${getTimestamp()}]${colors.reset} ${colors.yellow}${colors.bold}${tag}${colors.reset} ${msg}`;
  if (dashboardInstance) {
    dashboardInstance.pushLog(line);
    if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
  } else {
    console.log(line);
  }
}

function logError(tag, msg) {
  const line = `${colors.gray}[${getTimestamp()}]${colors.reset} ${colors.red}${colors.bold}${tag}${colors.reset} ${msg}`;
  if (dashboardInstance) {
    dashboardInstance.pushLog(line);
    if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
  } else {
    console.log(line);
  }
}

function logDetail(label, val) {
  const line = `  ${colors.gray}├─${colors.reset} ${colors.white}${label}:${colors.reset} ${colors.dim}${val}${colors.reset}`;
  if (dashboardInstance) {
    dashboardInstance.pushLog(line);
    if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
  } else {
    console.log(line);
  }
}

function logDetailLast(label, val) {
  const line = `  ${colors.gray}└─${colors.reset} ${colors.white}${label}:${colors.reset} ${colors.dim}${val}${colors.reset}`;
  if (dashboardInstance) {
    dashboardInstance.pushLog(line);
    if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
  } else {
    console.log(line);
  }
}

// Common CORS Headers
function setCorsHeaders(res, req = null) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  const requestedHeaders = req && req.headers ? req.headers['access-control-request-headers'] : null;
  if (requestedHeaders) {
    res.setHeader('Access-Control-Allow-Headers', requestedHeaders);
  } else {
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cache-Control, Pragma, Accept, X-Requested-With, X-MCP-Session-Id, x-pilot-session-token, Access-Control-Request-Private-Network, baggage, sentry-trace');
  }
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

// Execute OS driver helper for MTP / ADB operations
function runMtpScript(scriptContent, timeoutMs = 45000) {
  return companionDriver.runMtpScript(scriptContent, timeoutMs);
}

// Android/Linux ADB Command Helper (delegated to companionDriver)
function runAdbCommand(args) {
  return companionDriver.runAdbCommand(args);
}

async function checkRc2AdbStatus() {
  return companionDriver.checkRc2AdbStatus();
}

// Common PowerShell MTP Helpers for DJI RC controllers & Android smartphones
const PS_MTP_HELPERS = `
function Get-SubItem($folderItem, $name) {
    if (-not $folderItem) { return $null }
    $folder = if ($folderItem.GetFolder) { $folderItem.GetFolder } else { $folderItem }
    return $folder.Items() | Where-Object { $_.Name -eq $name } | Select-Object -First 1
}

function Find-FlightDevice($thisPC) {
    # 1. Prefer explicit DJI RC controllers first if connected
    $dji = $thisPC.Items() | Where-Object { $_.Name -like "*DJI RC 2*" -or $_.Name -like "*DJI RC*" -or $_.Name -like "*RC2*" } | Select-Object -First 1
    if ($dji) {
        $storage = Get-SubItem $dji "Internal shared storage"
        if (-not $storage) { $storage = Get-SubItem $dji "Internal storage" }
        return @{ Device = $dji; Storage = $storage; IsLocked = ($storage -eq $null); IsRc = $true }
    }

    # 2. Check all connected portable devices for DJI Fly installation (Android phones/tablets)
    $candidateLocked = $null
    foreach ($item in $thisPC.Items()) {
        $folder = if ($item.GetFolder) { $item.GetFolder } else { $null }
        if ($folder) {
            $items = @($folder.Items())
            if ($items.Count -eq 0 -and ($item.Type -eq "Mobile Phone" -or $item.Name -match "S25|Galaxy|Pixel|Android|Phone")) {
                if (-not $candidateLocked) { $candidateLocked = $item }
            }
            $storage = $folder.Items() | Where-Object { $_.Name -eq "Internal storage" -or $_.Name -eq "Internal shared storage" } | Select-Object -First 1
            if ($storage) {
                $android = Get-SubItem $storage "Android"
                if ($android) {
                    $data = Get-SubItem $android "data"
                    if ($data) {
                        $djiApp = Get-SubItem $data "dji.go.v5"
                        if ($djiApp) {
                            return @{ Device = $item; Storage = $storage; IsLocked = $false; IsRc = $false }
                        }
                    }
                }
            }
        }
    }

    # 3. If a mobile phone is connected but locked, return locked candidate
    if ($candidateLocked) {
        return @{ Device = $candidateLocked; Storage = $null; IsLocked = $true; IsRc = $false }
    }

    return $null
}
`;

// 1. Check DJI RC 2 Connection Status
async function checkRc2Status() {
  if (!IS_WINDOWS) {
    const adbStatus = await checkRc2AdbStatus();
    if (adbStatus.connected) {
      return adbStatus;
    }
    return {
      connected: false,
      platform: process.platform,
      error: 'Flight controller or Android phone not detected. On Android/Linux, connect via USB-C with USB Debugging enabled (ADB) or use Samsung My Files manual copy.'
    };
  }

  const psScript = `
${PS_MTP_HELPERS}
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$devInfo = Find-FlightDevice $thisPC

if (-not $devInfo) {
    @{ connected = $false } | ConvertTo-Json -Compress
    exit
}

if ($devInfo.IsLocked) {
    @{
        connected = $false
        locked = $true
        deviceName = $devInfo.Device.Name
        error = "Device detected ($($devInfo.Device.Name)), but storage is locked. Please unlock phone and select 'Transferring files' (MTP)."
    } | ConvertTo-Json -Compress
    exit
}

$dji = $devInfo.Device
$storage = $devInfo.Storage
$wpPath = $null
$activeMissions = @()

if ($storage) {
    $android = Get-SubItem $storage "Android"
    $data    = Get-SubItem $android "data"
    $djiApp  = Get-SubItem $data "dji.go.v5"
    if ($djiApp) {
        $files   = Get-SubItem $djiApp "files"
        if ($files) {
            $wp = Get-SubItem $files "waypoint"
            if ($wp) {
                $wpPath = $wp.Path
                $activeMissions = @($wp.GetFolder.Items() | Where-Object { $_.IsFolder -and $_.Name -match "^[A-F0-9]{8}-" } | ForEach-Object { $_.Name })
            }
        }
    }
}

@{
    connected = $true
    locked = $false
    deviceName = $dji.Name
    isAndroid = (-not $devInfo.IsRc)
    activeMissions = $activeMissions
    waypointReady = ($wpPath -ne $null)
} | ConvertTo-Json -Compress
`;

  const result = await runMtpScript(psScript);
  if (result.success && result.data) {
    return result.data;
  }
  return { connected: false, error: result.error };
}

// Background status caching & State Transition Watcher
let cachedRc2Status = { connected: false, checking: true, lastCheck: 0 };
let isCheckingStatus = false;
let isSyncingToRc2 = false;
let lastConnectionState = null;
let lastMissionCount = -1;

async function updateRc2Status() {
  if (isCheckingStatus) return cachedRc2Status;
  isCheckingStatus = true;
  try {
    const status = await checkRc2Status();
    cachedRc2Status = { ...status, lastCheck: Date.now() };
    broadcastCompanionStatus(cachedRc2Status);

    // Detect state changes
    const curConnected = !!status.connected;
    const curMissions = status.activeMissions ? status.activeMissions.length : 0;

    if (curConnected !== lastConnectionState || (curConnected && curMissions !== lastMissionCount)) {
      lastConnectionState = curConnected;
      lastMissionCount = curMissions;

      if (curConnected) {
        logSuccess('[RC 2 CONNECTED]', `Detected "${status.deviceName || 'DJI RC 2'}" over USB MTP`);
        logDetail('Storage Status', status.waypointReady ? 'Ready (/Android/data/dji.go.v5/files/waypoint)' : 'Waypoint folder pending');
        logDetailLast('Missions on RC 2', `${curMissions} mission(s) installed on controller`);
      } else {
        logWarn('[RC 2 OFFLINE]', 'DJI RC 2 controller disconnected or not detected. (Connect USB-C and select "File Transfer")');
      }
    }
  } catch (err) {
    cachedRc2Status = { connected: false, error: err.message, lastCheck: Date.now() };
    broadcastCompanionStatus(cachedRc2Status);
    if (lastConnectionState !== false) {
      lastConnectionState = false;
      logError('[RC 2 ERROR]', err.message);
    }
  } finally {
    isCheckingStatus = false;
  }
  return cachedRc2Status;
}

// 2. Transfer KMZ to RC 2 (Preview thumbnail archived)
async function transferToRc2(uuid, kmzPath) {
  if (!IS_WINDOWS) {
    return companionDriver.transferToRc2ViaAdb(uuid, kmzPath);
  }

  const psScript = `
${PS_MTP_HELPERS}
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$devInfo = Find-FlightDevice $thisPC

if (-not $devInfo -or -not $devInfo.Storage) {
    @{ success = $false; error = "Flight controller or Android phone not connected" } | ConvertTo-Json -Compress
    exit
}

$dji = $devInfo.Device
$storage = $devInfo.Storage

$android = Get-SubItem $storage "Android"
$data    = Get-SubItem $android "data"
$djiApp  = Get-SubItem $data "dji.go.v5"
$files   = Get-SubItem $djiApp "files"
$wp      = Get-SubItem $files "waypoint"

if (-not $wp) {
    @{ success = $false; error = "Waypoint directory not found on device" } | ConvertTo-Json -Compress
    exit
}

# 1. Resolve target mission folder & UUID
$targetMissionFolder = Get-SubItem $wp "${uuid}"
$targetUUID = "${uuid}"

if (-not $targetMissionFolder) {
    # Auto-fallback to first available UUID slot on the controller if specified UUID not found
    $availSlots = @($wp.GetFolder.Items() | Where-Object { $_.IsFolder -and $_.Name -match "^[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}$" })
    if ($availSlots.Count -gt 0) {
        $targetMissionFolder = $availSlots[0]
        $targetUUID = $targetMissionFolder.Name
    } else {
        @{ success = $false; error = "No mission placeholder folder found on RC 2. Please create a dummy mission on your RC 2 first." } | ConvertTo-Json -Compress
        exit
    }
}

$destMissionFolder = $targetMissionFolder.GetFolder
$targetKmzName = "$($targetUUID).kmz"

# Safe unique temporary trash directory for MTP staging to prevent collision with pre-existing files:
$trashDir = Join-Path '${STAGING_DIR.replace(/\\/g, '\\')}' ("trash_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $trashDir -Force | Out-Null
$trashFolder = $shell.Namespace($trashDir)

# Move existing KMZ files to staging trash first so CopyHere never collides
$existingKmz = @($destMissionFolder.Items() | Where-Object { $_.Name -eq $targetKmzName -or $_.Name -like "_old_*" -or $_.Name -like "_staging_old*" })
foreach ($oldKmz in $existingKmz) {
    try {
        if ($trashFolder) {
            $trashFolder.MoveHere($oldKmz, 16)
        } else {
            $oldKmz.Name = "_staging_old.kmz"
        }
        Start-Sleep -Milliseconds 150
    } catch {
        try { $oldKmz.Name = "_staging_old.kmz" } catch {}
    }
}
Start-Sleep -Milliseconds 250

$kmzFile = '${kmzPath.replace(/\\/g, '\\')}'
$stagedKmzPath = $kmzFile
if ($targetUUID -ne "${uuid}" -and (Test-Path $kmzFile)) {
    $matchedLocalPath = Join-Path (Split-Path $kmzFile -Parent) "$($targetUUID).kmz"
    Copy-Item -Path $kmzFile -Destination $matchedLocalPath -Force -ErrorAction SilentlyContinue
    if (Test-Path $matchedLocalPath) { $stagedKmzPath = $matchedLocalPath }
}

if (Test-Path $stagedKmzPath) {
    $destMissionFolder.CopyHere($stagedKmzPath, 16)
    
    # Wait for file to arrive on MTP device (up to 15s)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 15) {
        Start-Sleep -Milliseconds 300
        $check = @($destMissionFolder.Items() | Where-Object { $_.Name -eq $targetKmzName })
        if ($check.Count -gt 0) { break }
    }
}

# Clean any leftover temporary files (bounded to prevent slow loops)
if ($trashFolder) {
    $leftoverOld = @($destMissionFolder.Items() | Where-Object { $_.Name -like "_old_*" -or $_.Name -like "_staging_old*" })
    foreach ($oldItem in ($leftoverOld | Select-Object -First 10)) {
        try {
            $trashFolder.MoveHere($oldItem, 16)
            Start-Sleep -Milliseconds 150
        } catch {}
    }
}

# Clean local temporary trash folder and any leftover trash directories
Remove-Item -Path $trashDir -Recurse -Force -ErrorAction SilentlyContinue
Get-ChildItem -Path '${STAGING_DIR.replace(/\\/g, '\\')}' -Filter "trash_*" -Directory -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

# Verify final KMZ presence
$finalCheck = @($destMissionFolder.Items() | Where-Object { $_.Name -eq $targetKmzName })
$syncVerified = ($finalCheck.Count -gt 0)

@{
    success = $syncVerified
    uuid = $targetUUID
    verified = $syncVerified
    message = if ($syncVerified) { "Mission KMZ successfully synced to DJI RC 2 slot $targetUUID!" } else { "Failed to write KMZ file to RC 2" }
} | ConvertTo-Json -Compress
`;

  return await runMtpScript(psScript);
}

// 3. Pull Current KMZ Mission from RC 2 over MTP
async function pullFromRc2(requestedUuid = '') {
  if (!IS_WINDOWS) {
    return companionDriver.pullFromRc2ViaAdb(requestedUuid, STAGING_DIR);
  }

  const psScript = `
${PS_MTP_HELPERS}
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$devInfo = Find-FlightDevice $thisPC

if (-not $devInfo -or -not $devInfo.Storage) {
    @{ success = $false; error = "Flight controller or Android phone not connected" } | ConvertTo-Json -Compress
    exit
}

$dji = $devInfo.Device
$storage = $devInfo.Storage
$android = Get-SubItem $storage "Android"
$data    = Get-SubItem $android "data"
$djiApp  = Get-SubItem $data "dji.go.v5"
$files   = Get-SubItem $djiApp "files"
$wp      = Get-SubItem $files "waypoint"

if (-not $wp) {
    @{ success = $false; error = "Waypoint directory not found on device" } | ConvertTo-Json -Compress
    exit
}

$targetUUID = "${requestedUuid}"
$targetFolder = $null

if ($targetUUID) {
    $targetFolder = Get-SubItem $wp $targetUUID
} else {
    $avail = @($wp.GetFolder.Items() | Where-Object { $_.IsFolder -and $_.Name -match '^[A-F0-9]{8}-' })
    if ($avail.Count -gt 0) {
        $targetFolder = $avail[0]
        $targetUUID = $targetFolder.Name
    }
}

if (-not $targetFolder) {
    @{ success = $false; error = "No mission slot found on RC 2." } | ConvertTo-Json -Compress
    exit
}

$kmzItem = @($targetFolder.GetFolder.Items() | Where-Object { $_.Name -like "*.kmz" -and $_.Name -notlike "_old_*" }) | Select-Object -First 1
if (-not $kmzItem) {
    @{ success = $false; error = "No active KMZ file found in slot $targetUUID on RC 2." } | ConvertTo-Json -Compress
    exit
}

$stagingDir = "${STAGING_DIR.replace(/\\/g, '\\')}"
$pullTempDir = "$stagingDir\\pull"
if (-not (Test-Path $pullTempDir)) { New-Item -ItemType Directory -Path $pullTempDir -Force | Out-Null }
Get-ChildItem -Path $pullTempDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue

$cleanPath = $pullTempDir -replace '\\\\+', '\'
$dest = $shell.Namespace($cleanPath)
if (-not $dest) { $dest = $shell.Namespace($pullTempDir) }
$dest.CopyHere($kmzItem, 16)

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$arrived = $null
while ($sw.Elapsed.TotalSeconds -lt 10) {
    Start-Sleep -Milliseconds 300
    $foundKmz = @(Get-ChildItem -Path $pullTempDir -Filter "*.kmz")
    if ($foundKmz.Count -gt 0) {
        $arrived = $foundKmz[0].FullName
        break
    }
}

if ($arrived) {
    $targetLocalPath = "$stagingDir\\pulled_$targetUUID.kmz"
    Copy-Item -Path $arrived -Destination $targetLocalPath -Force

    $zipCopy = "$pullTempDir\\temp.zip"
    Copy-Item -Path $arrived -Destination $zipCopy -Force
    $unzipDir = "$pullTempDir\\unpacked"
    Expand-Archive -Path $zipCopy -DestinationPath $unzipDir -Force

    $tmplPath = "$unzipDir\\wpmz\\template.kml"
    $wpmlPath = "$unzipDir\\wpmz\\waylines.wpml"
    $tmplContent = if (Test-Path $tmplPath) { [string](Get-Content $tmplPath -Raw -Encoding UTF8) } else { "" }
    $wpmlContent = if (Test-Path $wpmlPath) { [string](Get-Content $wpmlPath -Raw -Encoding UTF8) } else { "" }

    Get-ChildItem -Path $pullTempDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue

    @{
        success = $true
        uuid = $targetUUID
        fileName = (Split-Path $arrived -Leaf)
        localPath = $targetLocalPath
        size = (Get-Item $targetLocalPath).Length
        templateKml = $tmplContent
        waylinesWpml = $wpmlContent
    } | ConvertTo-Json -Compress
} else {
    Get-ChildItem -Path $pullTempDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue
    @{ success = $false; error = "Timeout waiting for KMZ copy from RC 2." } | ConvertTo-Json -Compress
}
`;
  return await runMtpScript(psScript);
}

// 4. Extract Latest Flight Information
async function extractLatestFlight() {
  const psScript = `
${PS_MTP_HELPERS}
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$devInfo = Find-FlightDevice $thisPC

$outDir = '${LATEST_DIR.replace(/\\/g, '\\\\')}'
$latestLogName = $null
$latestKmzName = $null

$tempMtpDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "aalaapi_mtp_temp")
if (-not (Test-Path $tempMtpDir)) { New-Item -ItemType Directory -Path $tempMtpDir -Force | Out-Null }
Get-ChildItem -Path $tempMtpDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue

if ($devInfo -and $devInfo.Storage) {
    $dji = $devInfo.Device
    $storage = $devInfo.Storage
    $android = Get-SubItem $storage "Android"
    $data    = Get-SubItem $android "data"
    $djiApp  = Get-SubItem $data "dji.go.v5"
    if ($djiApp) {
        $files   = Get-SubItem $djiApp "files"

        if ($files) {
            $tempFolder = $shell.Namespace($tempMtpDir)

            # 1. Flight logs
            $fl = Get-SubItem $files "FlightRecord"
            if ($fl -and $tempFolder) {
                $logs = @($fl.GetFolder.Items() | Where-Object { $_.Name -like "FlightRecord_*.txt" } | Sort-Object Name -Descending)
                if ($logs.Count -gt 0) {
                    $latestLog = $logs[0]
                    $latestLogName = $latestLog.Name

                    # Check if already present and non-empty in outDir to avoid unnecessary MTP copy
                    $dstLog = Join-Path $outDir $latestLogName
                    $finalLogPath = $dstLog
                    $existing = Test-Path -LiteralPath $finalLogPath
                    if (-not $existing -or (Get-Item -LiteralPath $finalLogPath).Length -eq 0) {
                        # Copy to local TEMP folder first to avoid OneDrive COM hanging
                        $tempFolder.CopyHere($latestLog, 16)
                        $swLog = [System.Diagnostics.Stopwatch]::StartNew()
                        $copied = $false
                        while ($swLog.Elapsed.TotalSeconds -lt 15) {
                            Start-Sleep -Milliseconds 300
                            $tmpPath = Join-Path $tempMtpDir $latestLogName
                            if ((Test-Path -LiteralPath $tmpPath) -and (Get-Item -LiteralPath $tmpPath).Length -gt 0) {
                                # Verify file is fully written and unlocked
                                try {
                                    $fs = [System.IO.File]::Open($tmpPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
                                    $fs.Close()
                                    $fs.Dispose()
                                    $copied = $true
                                    break
                                } catch {
                                    # Still writing/locked by Shell COM
                                }
                            }
                        }
                        if ($copied) {
                            $srcLog = Join-Path $tempMtpDir $latestLogName
                            [System.IO.File]::Copy($srcLog, $dstLog, $true)
                        }
                    }

                    # Verify final log on disk in outDir
                    if (-not (Test-Path -LiteralPath $finalLogPath) -or (Get-Item -LiteralPath $finalLogPath).Length -eq 0) {
                        $latestLogName = $null
                    }
                }
            }

            # 2. Waypoints (only pull if no log copied, or sequentially after log transfer completes)
            $wp = Get-SubItem $files "waypoint"
            if ($wp -and $tempFolder) {
                $latestMission = @($wp.GetFolder.Items() | Where-Object { $_.IsFolder -and $_.Name -match "^[A-F0-9]{8}-" } | Sort-Object Name -Descending) | Select-Object -First 1
                if ($latestMission) {
                    $kmz = @($latestMission.GetFolder.Items() | Where-Object { $_.Name -like "*.kmz" -and $_.Name -notlike "_old_*" }) | Select-Object -First 1
                    if ($kmz) {
                        $latestKmzName = $kmz.Name
                        $dstKmz = Join-Path $outDir $latestKmzName
                        $finalKmzPath = $dstKmz
                        $existingKmz = Test-Path -LiteralPath $finalKmzPath
                        if (-not $existingKmz -or (Get-Item -LiteralPath $finalKmzPath).Length -eq 0) {
                            $tempFolder.CopyHere($kmz, 16)
                            $swKmz = [System.Diagnostics.Stopwatch]::StartNew()
                            $kmzCopied = $false
                            while ($swKmz.Elapsed.TotalSeconds -lt 10) {
                                Start-Sleep -Milliseconds 300
                                $tmpKmzPath = Join-Path $tempMtpDir $latestKmzName
                                if ((Test-Path -LiteralPath $tmpKmzPath) -and (Get-Item -LiteralPath $tmpKmzPath).Length -gt 0) {
                                    try {
                                        $fs = [System.IO.File]::Open($tmpKmzPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
                                        $fs.Close()
                                        $fs.Dispose()
                                        $kmzCopied = $true
                                        break
                                    } catch {}
                                }
                            }
                            if ($kmzCopied) {
                                $srcKmz = Join-Path $tempMtpDir $latestKmzName
                                [System.IO.File]::Copy($srcKmz, $dstKmz, $true)
                            }
                        }

                        # Verify final KMZ on disk in outDir
                        if (-not (Test-Path -LiteralPath $finalKmzPath) -or (Get-Item -LiteralPath $finalKmzPath).Length -eq 0) {
                            $latestKmzName = $null
                        }
                    }
                }
            }
        }
    }
}

Get-ChildItem -Path $tempMtpDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue

@{
    success = ($latestLogName -ne $null -or $latestKmzName -ne $null)
    latestLog = $latestLogName
    latestKmz = $latestKmzName
    deviceName = if ($devInfo) { $devInfo.Device.Name } else { $null }
    isAndroid = if ($devInfo) { (-not $devInfo.IsRc) } else { $false }
    outputDir = $outDir
} | ConvertTo-Json -Compress
`;

  const res = await runMtpScript(psScript);
  if (res && res.success && res.data && res.data.latestLog) {
    const rawPath = path.join(LATEST_DIR, res.data.latestLog);
    const apiKey = getDjiApiKey();
    if (apiKey && fs.existsSync(DJI_LOG_EXE) && fs.existsSync(rawPath)) {
      try {
        const cachedCsvPath = rawPath.replace(/\.txt$/, '_decrypted.csv');
        if (!fs.existsSync(cachedCsvPath)) {
          logInfo('[AUTO-DECRYPT]', `Auto-decrypting newly extracted log ${res.data.latestLog}...`);
          await decryptFlightRecordWithDjiCli(rawPath, apiKey);
        }
      } catch (decErr) {
        logWarn('[AUTO-DECRYPT]', `Auto-decryption note: ${decErr.message}`);
      }
    }
  }
  return res;
}

// 4.5 Query and List All Flight Logs on Connected DJI RC 2 over USB MTP
async function listRc2FlightLogs() {
  if (!IS_WINDOWS) {
    const adbCheck = await checkRc2AdbStatus();
    if (adbCheck.connected) {
      const serial = adbCheck.deviceName.replace(/.*ADB:\s*([^\)]+).*/, '$1');
      const lsRes = await runAdbCommand(['-s', serial, 'shell', 'ls -1 /sdcard/Android/data/dji.go.v5/files/FlightRecord']);
      let logs = [];
      if (lsRes.success && lsRes.stdout) {
        const lines = lsRes.stdout.split('\n').map(l => l.trim()).filter(l => l.startsWith('FlightRecord_') && l.endsWith('.txt'));
        logs = lines.sort().reverse().map(fn => {
          const match = fn.match(/FlightRecord_(\d{4}-\d{2}-\d{2})_\[(\d{2}-\d{2}-\d{2})\]/);
          const dateStr = match ? `${match[1]} ${match[2].replace(/-/g, ':')}` : 'Flight';
          const localTxt = path.join(LATEST_DIR, fn);
          const localCsv = path.join(LATEST_DIR, fn.replace(/\.txt$/, '_decrypted.csv'));
          return {
            filename: fn,
            date: dateStr,
            size: 0,
            isLocal: fs.existsSync(localTxt),
            isDecrypted: fs.existsSync(localCsv)
          };
        });
      }
      return { success: true, connected: true, totalLogs: logs.length, logs };
    }
    return { success: true, connected: false, totalLogs: 0, logs: [] };
  }

  const psScript = `
${PS_MTP_HELPERS}
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$devInfo = Find-FlightDevice $thisPC

$logList = @()
if ($devInfo -and $devInfo.Storage) {
    $dji = $devInfo.Device
    $storage = $devInfo.Storage
    $android = Get-SubItem $storage "Android"
    $data    = Get-SubItem $android "data"
    $djiApp  = Get-SubItem $data "dji.go.v5"
    if ($djiApp) {
        $files   = Get-SubItem $djiApp "files"
        if ($files) {
            $fl = Get-SubItem $files "FlightRecord"
            if ($fl) {
                $logs = @($fl.GetFolder.Items() | Where-Object { $_.Name -like "FlightRecord_*.txt" } | Sort-Object Name -Descending)
                foreach ($item in $logs) {
                    $logList += @{
                        filename = $item.Name
                        size = $item.Size
                    }
                }
            }
        }
    }
}

@{
    success = $true
    connected = ($devInfo -ne $null -and -not $devInfo.IsLocked)
    deviceName = if ($devInfo) { $devInfo.Device.Name } else { $null }
    isAndroid = if ($devInfo) { (-not $devInfo.IsRc) } else { $false }
    totalLogs = $logList.Count
    logs = $logList
} | ConvertTo-Json -Depth 3 -Compress
`;

  const res = await runMtpScript(psScript, 25000);
  if (res && res.success && res.data) {
    const rawLogs = Array.isArray(res.data.logs) ? res.data.logs : [];
    const logs = rawLogs.map(item => {
      const fn = item.filename;
      const match = fn.match(/FlightRecord_(\d{4}-\d{2}-\d{2})_\[(\d{2}-\d{2}-\d{2})\]/);
      const dateStr = match ? `${match[1]} ${match[2].replace(/-/g, ':')}` : 'Flight';
      const localTxt = path.join(LATEST_DIR, fn);
      const localCsv = path.join(LATEST_DIR, fn.replace(/\.txt$/, '_decrypted.csv'));
      return {
        filename: fn,
        date: dateStr,
        size: item.size || 0,
        isLocal: fs.existsSync(localTxt),
        isDecrypted: fs.existsSync(localCsv)
      };
    });
    return {
      success: true,
      connected: !!res.data.connected,
      deviceName: res.data.deviceName || null,
      isAndroid: !!res.data.isAndroid,
      totalLogs: logs.length,
      logs
    };
  }
  return { success: false, connected: false, totalLogs: 0, logs: [], error: res?.error || 'Failed to query RC 2' };
}

// 4.6 Pull Specific Flight Log(s) from DJI RC 2 over USB MTP with Auto-Decryption
async function pullRc2FlightLogs(requestedFilenames = []) {
  const fileList = Array.isArray(requestedFilenames) ? requestedFilenames : [requestedFilenames];
  if (fileList.length === 0) return { success: false, error: 'No filenames specified', pulled: [] };

  const psScript = `
${PS_MTP_HELPERS}
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$devInfo = Find-FlightDevice $thisPC

$outDir = '${LATEST_DIR.replace(/\\/g, '\\\\')}'
$tempMtpDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "aalaapi_mtp_temp")
if (-not (Test-Path $tempMtpDir)) { New-Item -ItemType Directory -Path $tempMtpDir -Force | Out-Null }
Get-ChildItem -Path $tempMtpDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue

$pulled = @()
$targets = @(${fileList.map(f => `"${f.replace(/["`$]/g, '')}"`).join(', ')})

if ($devInfo -and $devInfo.Storage) {
    $dji = $devInfo.Device
    $storage = $devInfo.Storage
    $android = Get-SubItem $storage "Android"
    $data    = Get-SubItem $android "data"
    $djiApp  = Get-SubItem $data "dji.go.v5"
    if ($djiApp) {
        $files   = Get-SubItem $djiApp "files"
        if ($files) {
            $fl = Get-SubItem $files "FlightRecord"
            $tempFolder = $shell.Namespace($tempMtpDir)
            if ($fl -and $tempFolder) {
                $allItems = @($fl.GetFolder.Items() | Where-Object { $_.Name -like "FlightRecord_*.txt" })
                foreach ($targetName in $targets) {
                    $item = $allItems | Where-Object { $_.Name -eq $targetName } | Select-Object -First 1
                    if ($item) {
                        $destPath = Join-Path $outDir $targetName
                        $existing = Test-Path -LiteralPath $destPath
                        if (-not $existing -or (Get-Item -LiteralPath $destPath).Length -eq 0) {
                            $tempFolder.CopyHere($item, 16)
                            $sw = [System.Diagnostics.Stopwatch]::StartNew()
                            $ok = $false
                            while ($sw.Elapsed.TotalSeconds -lt 15) {
                                Start-Sleep -Milliseconds 300
                                $tmpItemPath = Join-Path $tempMtpDir $targetName
                                if ((Test-Path -LiteralPath $tmpItemPath) -and (Get-Item -LiteralPath $tmpItemPath).Length -gt 0) {
                                    try {
                                        $fs = [System.IO.File]::Open($tmpItemPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
                                        $fs.Close()
                                        $fs.Dispose()
                                        $ok = $true
                                        break
                                    } catch {}
                                }
                            }
                            if ($ok) {
                                $srcFile = Join-Path $tempMtpDir $targetName
                                [System.IO.File]::Copy($srcFile, $destPath, $true)
                                $pulled += $targetName
                            }
                        } else {
                            $pulled += $targetName
                        }
                    }
                }
            }
        }
    }
}

Get-ChildItem -Path $tempMtpDir -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force -Recurse -ErrorAction SilentlyContinue

@{
    success = $true
    pulled = $pulled
    totalPulled = $pulled.Count
    deviceName = if ($devInfo) { $devInfo.Device.Name } else { $null }
    isAndroid = if ($devInfo) { (-not $devInfo.IsRc) } else { $false }
} | ConvertTo-Json -Depth 3 -Compress
`;

  const res = await runMtpScript(psScript, 60000);
  const pulledList = (res && res.success && res.data && Array.isArray(res.data.pulled)) ? res.data.pulled : [];
  
  // Auto-decrypt each newly pulled file
  const apiKey = getDjiApiKey();
  const decrypted = [];
  if (apiKey && fs.existsSync(DJI_LOG_EXE)) {
    for (const fn of pulledList) {
      const rawPath = path.join(LATEST_DIR, fn);
      const csvPath = rawPath.replace(/\.txt$/, '_decrypted.csv');
      if (fs.existsSync(rawPath) && !fs.existsSync(csvPath)) {
        try {
          const decRes = await decryptFlightRecordWithDjiCli(rawPath, apiKey);
          if (decRes && decRes.success) {
            decrypted.push(fn);
          }
        } catch (_) {}
      } else if (fs.existsSync(csvPath)) {
        decrypted.push(fn);
      }
    }
  }

  return {
    success: true,
    pulled: pulledList,
    totalPulled: pulledList.length,
    decrypted,
    totalDecrypted: decrypted.length
  };
}

// Media Pull Real-Time Progress Tracker
let mediaPullProgress = {
  active: false,
  stage: 'idle',
  percent: 0,
  current: 0,
  total: 0,
  status: 'Ready'
};

function getMediaPullProgress() {
  return mediaPullProgress;
}

function updateMediaPullProgress(prog) {
  mediaPullProgress = { ...mediaPullProgress, ...prog };
  if (typeof broadcastMediaProgress === 'function') {
    broadcastMediaProgress(mediaPullProgress);
  }
  return mediaPullProgress;
}

// 5. Media & Photo Ingestion Engine for Mini 4 Pro, SD Cards, & RC 2
function classifyDroneStorageDevice({ driveLetter, volName = '', hasFc8482 = false, hasNeoDb = false, totalCount = 0, hasMisc = false }) {
  const isMini4 = Boolean(hasFc8482);
  const isNeo = Boolean(hasNeoDb) || /NEO/i.test(volName);

  let modelPrefix = null;
  if (isMini4) {
    modelPrefix = 'DJI Mini 4 Pro';
  } else if (isNeo) {
    modelPrefix = 'DJI Neo 2';
  } else if (totalCount > 0 || hasMisc || /DJI/i.test(volName)) {
    modelPrefix = 'DJI Aircraft';
  }

  let storageType = 'Removable Storage';
  if (/SD_Card/i.test(volName)) {
    storageType = 'MicroSD Card';
  } else if (/InternalStorage/i.test(volName)) {
    storageType = 'Internal Storage';
  } else if (modelPrefix) {
    storageType = 'Storage';
  }

  const displayName = modelPrefix
    ? `${modelPrefix} - ${storageType} (${driveLetter}:)`
    : `${storageType} (${driveLetter}:)`;

  const isDrone = Boolean(isMini4 || isNeo || /SD_Card|InternalStorage/i.test(volName) || hasMisc || totalCount > 0);

  return {
    displayName,
    modelPrefix,
    storageType,
    isDrone
  };
}

async function detectMediaDevices() {
  if (!IS_WINDOWS) {
    const adbCheck = await checkRc2AdbStatus();
    const devices = [];
    if (adbCheck.connected) {
      devices.push({
        name: adbCheck.deviceName || 'DJI Device (ADB)',
        type: 'adb',
        path: '/sdcard/DCIM',
        canPull: true
      });
    }
    return { success: true, devices, deviceCount: devices.length };
  }

  const psScript = `
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$detected = @()

function Get-SubFolder($folderItem, $name) {
    if (-not $folderItem) { return $null }
    $folder = if ($folderItem.GetFolder) { $folderItem.GetFolder } else { $folderItem }
    return $folder.Items() | Where-Object { $_.Name -eq $name } | Select-Object -First 1
}

# 1. Probe Portable / MTP Devices
if ($thisPC) {
    foreach ($item in $thisPC.Items()) {
        $name = $item.Name
        if ($name -match "DJI|Mini 4|RC 2|RC2|Drone|Mavic|Air|Neo") {
            $storageList = @()
            $sub = if ($item.GetFolder) { $item.GetFolder } else { $item }
            if ($sub) {
                foreach ($s in $sub.Items()) {
                    $dcim = Get-SubFolder $s "DCIM"
                    if ($dcim) {
                        $media100 = Get-SubFolder $dcim "100MEDIA"
                        $djiFolder = if ($media100) { $media100 } else { @($dcim.GetFolder.Items() | Where-Object { $_.Name -like "DJI_*" -or $_.Name -eq "DJI Album" } | Select-Object -First 1) }
                        $storageList += @{
                            storageName = $s.Name
                            hasMedia = ($djiFolder -ne $null)
                            path = if ($djiFolder) { "DCIM\\\\$($djiFolder.Name)" } else { "DCIM" }
                        }
                    }
                }
            }
            $detected += @{
                name = $name
                type = "mtp"
                isDrone = ($name -match "Mini 4|Drone|Aircraft|Neo")
                isRemote = ($name -match "RC 2|RC2|Remote")
                storages = $storageList
            }
        }
    }
}

# 2. Probe Removable Drive Letters
$drives = Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -and (Test-Path (Join-Path $_.Root "DCIM")) }
foreach ($d in $drives) {
    $dcimPath = Join-Path $d.Root "DCIM"
    $jpgs = @(Get-ChildItem -Path $dcimPath -Filter "*.JPG" -File -Recurse -ErrorAction SilentlyContinue)
    $dngs = @(Get-ChildItem -Path $dcimPath -Filter "*.DNG" -File -Recurse -ErrorAction SilentlyContinue)
    $totalCount = $jpgs.Count + $dngs.Count

    $vol = Get-Volume -DriveLetter $d.Name -ErrorAction SilentlyContinue
    $volName = if ($vol -and $vol.FileSystemLabel) { $vol.FileSystemLabel } elseif ($vol -and $vol.FriendlyName) { $vol.FriendlyName } else { "" }

    # Detect Aircraft Model via camera database or volume label
    $isMini4 = (Test-Path (Join-Path $d.Root "MISC\\FC8482.db"))
    $isNeo = (Test-Path (Join-Path $d.Root "MISC\\NEO2_edcf.db")) -or ($volName -match "NEO")

    $modelPrefix = if ($isMini4) {
        "DJI Mini 4 Pro"
    } elseif ($isNeo) {
        "DJI Neo 2"
    } elseif ($totalCount -gt 0 -or (Test-Path (Join-Path $d.Root "MISC")) -or ($volName -match "DJI")) {
        "DJI Aircraft"
    } else {
        $null
    }

    # Detect Storage Medium
    $storageType = if ($volName -match "SD_Card") {
        "MicroSD Card"
    } elseif ($volName -match "InternalStorage") {
        "Internal Storage"
    } elseif ($modelPrefix) {
        "Storage"
    } else {
        "Removable Storage"
    }

    $displayName = if ($modelPrefix) {
        "$modelPrefix - $storageType ($($d.Name):)"
    } else {
        "$storageType ($($d.Name):)"
    }

    $detected += @{
        name = $displayName
        type = "drive"
        driveLetter = $d.Name
        rootPath = $dcimPath
        photoCount = $jpgs.Count
        rawCount = $dngs.Count
        isDrone = ($isMini4 -or $isNeo -or $dngs.Count -gt 0 -or $totalCount -gt 0 -or $volName -match "SD_Card|InternalStorage" -or (Test-Path (Join-Path $d.Root "MISC")))
    }
}

@{
    success = $true
    devices = $detected
    deviceCount = $detected.Count
} | ConvertTo-Json -Depth 4 -Compress
`;

  const res = await runMtpScript(psScript);
  if (res.success && res.data) return res.data;
  return { success: false, error: res.error || 'Failed to detect media devices', devices: [] };
}

// Extract high-definition 960x720 screennail from JPEG APP2 Multi-Picture Format (MPF)
function extractMpfPreview(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length < 100) return null;
  const mpfIdx = buf.indexOf(Buffer.from([0x4D, 0x50, 0x46, 0x00])); // "MPF\0"
  if (mpfIdx === -1) return null;
  const tiffStart = mpfIdx + 4;
  if (tiffStart + 18 >= buf.length) return null;
  const isLE = buf[tiffStart] === 0x49 && buf[tiffStart + 1] === 0x49;
  const readU16 = (o) => (isLE ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const readU32 = (o) => (isLE ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const ifdOffset = readU32(tiffStart + 4);
  if (tiffStart + ifdOffset + 2 > buf.length) return null;
  const numEntries = readU16(tiffStart + ifdOffset);
  let p = tiffStart + ifdOffset + 2;
  let mpEntryOffset = null;
  for (let i = 0; i < numEntries; i++) {
    if (p + 12 > buf.length) break;
    const tag = readU16(p);
    if (tag === 0xb002) {
      mpEntryOffset = tiffStart + readU32(p + 8);
      break;
    }
    p += 12;
  }
  if (!mpEntryOffset || mpEntryOffset + 32 > buf.length) return null;
  const img2Size = readU32(mpEntryOffset + 16 + 4);
  const img2RelOff = readU32(mpEntryOffset + 16 + 8);
  if (img2Size > 0 && img2RelOff > 0) {
    const absOff = tiffStart + img2RelOff;
    if (absOff + img2Size <= buf.length) {
      return buf.subarray(absOff, absOff + img2Size);
    }
  }
  return null;
}

// Extract compact 160x120 thumbnail from JPEG APP1 EXIF segment
function extractExifThumbnail(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length < 100) return null;
  let offset = 2;
  while (offset < Math.min(buf.length - 4, 131072)) {
    if (buf[offset] === 0xFF && buf[offset + 1] === 0xE1) {
      const len = buf.readUInt16BE(offset + 2);
      const app1 = buf.subarray(offset + 4, offset + 2 + len);
      if (app1.length > 10 && app1.slice(0, 4).toString('ascii') === 'Exif') {
        for (let i = 10; i < app1.length - 4; i++) {
          if (app1[i] === 0xFF && app1[i + 1] === 0xD8) {
            for (let j = app1.length - 2; j > i + 2; j--) {
              if (app1[j] === 0xFF && app1[j + 1] === 0xD9) {
                return app1.subarray(i, j + 2);
              }
            }
          }
        }
      }
      break;
    }
    offset++;
  }
  return null;
}

/**
 * Maps DJI XMP @drone-dji:RtkFlag integer codes to standardized precision tiers.
 * 0 = None, 16 = Single GPS, 34 = RTK Float, 50 = RTK Fixed.
 */
function classifyDjiRtkFlag(flagVal) {
  const code = parseInt(flagVal, 10);
  if (code === 50) return { code: 50, status: 'RTK Fixed', tier: 'fixed', isRtkFixed: true };
  if (code === 34) return { code: 34, status: 'RTK Float', tier: 'float', isRtkFixed: false };
  if (code === 16) return { code: 16, status: 'Single GPS', tier: 'single', isRtkFixed: false };
  return { code: isNaN(code) ? 0 : code, status: 'None', tier: 'none', isRtkFixed: false };
}

/**
 * Parses DJI XMP @drone-dji:DewarpData strings into factory-calibrated camera intrinsics
 * and Brown-Conrady distortion coefficients.
 * Format: "[YYYY-MM-DD;]fx,fy,cx,cy,k1,k2,p1,p2,k3"
 */
function parseDjiDewarpData(dewarpStr, options = {}) {
  if (!dewarpStr || typeof dewarpStr !== 'string') return null;
  const trimmed = dewarpStr.trim();
  if (!trimmed) return null;

  let calibrationDate = null;
  let numbersPart = trimmed;
  if (trimmed.includes(';')) {
    const parts = trimmed.split(';');
    calibrationDate = parts[0].trim() || null;
    numbersPart = parts.slice(1).join(';').trim();
  }

  const nums = numbersPart
    .split(/[,\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(Number);

  if (nums.length < 9 || nums.slice(0, 9).some(n => !Number.isFinite(n))) {
    return null;
  }

  const [fx, fy, rawCx, rawCy, k1, k2, p1, p2, k3] = nums;
  if (fx <= 0 || fy <= 0) return null;

  const optW = Number(options.imageWidth);
  const optH = Number(options.imageHeight);
  const ocx = Number.isFinite(Number(options.calibratedOpticalCenterX)) && Number(options.calibratedOpticalCenterX) > 0
    ? Number(options.calibratedOpticalCenterX)
    : (Number.isFinite(optW) && optW > 0 ? optW / 2.0 : null);
  const ocy = Number.isFinite(Number(options.calibratedOpticalCenterY)) && Number(options.calibratedOpticalCenterY) > 0
    ? Number(options.calibratedOpticalCenterY)
    : (Number.isFinite(optH) && optH > 0 ? optH / 2.0 : null);

  let cx = rawCx;
  let cy = rawCy;
  let cxOffset = null;
  let cyOffset = null;
  let isRelativePrincipalPoint = false;

  if (ocx !== null && ocy !== null) {
    if (Math.abs(rawCx) < ocx * 0.25 && Math.abs(rawCy) < ocy * 0.25) {
      isRelativePrincipalPoint = true;
      cxOffset = rawCx;
      cyOffset = rawCy;
      cx = ocx + rawCx;
      cy = ocy + rawCy;
    } else {
      cxOffset = rawCx - ocx;
      cyOffset = rawCy - ocy;
    }
  } else if (Math.abs(rawCx) < 250 && Math.abs(rawCy) < 250) {
    isRelativePrincipalPoint = true;
    cxOffset = rawCx;
    cyOffset = rawCy;
  }

  const dewarpFlag = options.dewarpFlag !== undefined && options.dewarpFlag !== null
    ? parseInt(options.dewarpFlag, 10)
    : null;
  const isPreDewarped = dewarpFlag === 1;
  const hasNonZeroDistortion = Math.abs(k1) > 1e-12 || Math.abs(k2) > 1e-12 || Math.abs(p1) > 1e-12 || Math.abs(p2) > 1e-12 || Math.abs(k3) > 1e-12;
  const hasDistortion = !isPreDewarped && hasNonZeroDistortion;

  return {
    raw: trimmed,
    calibrationDate,
    fx,
    fy,
    cx,
    cy,
    rawCx,
    rawCy,
    cxOffset,
    cyOffset,
    isRelativePrincipalPoint,
    k1,
    k2,
    p1,
    p2,
    k3,
    distCoeffs: [k1, k2, p1, p2, k3],
    dewarpFlag,
    isPreDewarped,
    hasDistortion,
    imageWidth: Number.isFinite(optW) && optW > 0 ? optW : (ocx !== null ? Math.round(ocx * 2) : null),
    imageHeight: Number.isFinite(optH) && optH > 0 ? optH : (ocy !== null ? Math.round(ocy * 2) : null)
  };
}

/**
 * Extracts embedded DJI XMP flight telemetry (GPS, altitude, gimbal pitch/yaw/roll,
 * aircraft model, DewarpData camera intrinsics, and RTK GNSS precision tags) from a JPEG buffer.
 * @param {Buffer} buf
 * @returns {object|null}
 */
function extractDjiXmpMetadata(buf) {
  if (!buf || (!Buffer.isBuffer(buf) && typeof buf !== 'string')) return null;
  let xmpStr = '';
  if (typeof buf === 'string') {
    const s = buf.indexOf('<x:xmpmeta');
    const e = buf.indexOf('</x:xmpmeta>', s);
    if (s === -1 || e === -1) return null;
    xmpStr = buf.substring(s, e + 12);
  } else {
    if (buf.length < 100) return null;
    const searchLimit = Math.min(buf.length, 524288);
    const startIdx = buf.indexOf('<x:xmpmeta', 0, 'utf8');
    if (startIdx === -1 || startIdx > searchLimit) return null;
    const endIdx = buf.indexOf('</x:xmpmeta>', startIdx, 'utf8');
    if (endIdx === -1) return null;
    xmpStr = buf.subarray(startIdx, endIdx + 12).toString('utf8');
  }

  const result = {};

  const getAttr = (name) => {
    const attrRegex = new RegExp(`drone-dji:${name}="([^"]+)"`, 'i');
    const elemRegex = new RegExp(`<drone-dji:${name}>([^<]+)</drone-dji:${name}>`, 'i');
    const m = xmpStr.match(attrRegex) || xmpStr.match(elemRegex);
    return m ? m[1].trim() : null;
  };
  const getNsAttr = (ns, name) => {
    const attrRegex = new RegExp(`${ns}:${name}="([^"]+)"`, 'i');
    const elemRegex = new RegExp(`<${ns}:${name}>([^<]+)</${ns}:${name}>`, 'i');
    const m = xmpStr.match(attrRegex) || xmpStr.match(elemRegex);
    return m ? m[1].trim() : null;
  };

  const latStr = getAttr('GpsLatitude');
  const lonStr = getAttr('GpsLongitude');
  const relAltStr = getAttr('RelativeAltitude');
  const absAltStr = getAttr('AbsoluteAltitude');
  const gimbalPitchStr = getAttr('GimbalPitchDegree');
  const gimbalYawStr = getAttr('GimbalYawDegree');
  const gimbalRollStr = getAttr('GimbalRollDegree');
  const flightPitchStr = getAttr('FlightPitchDegree');
  const flightYawStr = getAttr('FlightYawDegree');
  const flightRollStr = getAttr('FlightRollDegree');
  let modelStr = getAttr('ProductName');
  if (!modelStr) {
    const tiffModelMatch = xmpStr.match(/tiff:Model="([^"]+)"/i) || xmpStr.match(/<tiff:Model>([^<]+)<\/tiff:Model>/i);
    if (tiffModelMatch) {
      const tm = tiffModelMatch[1].trim();
      modelStr = (tm.toUpperCase() === 'FC8482' || tm.toUpperCase() === 'DJI FC8482') ? 'DJI Mini 4 Pro' : tm;
    }
  } else if (modelStr.toUpperCase() === 'FC8482' || modelStr.toUpperCase() === 'DJI FC8482') {
    modelStr = 'DJI Mini 4 Pro';
  }
  const createDateMatch = xmpStr.match(/xmp:CreateDate="([^"]+)"/i) || xmpStr.match(/<xmp:CreateDate>([^<]+)<\/xmp:CreateDate>/i)
    || xmpStr.match(/xmp:ModifyDate="([^"]+)"/i) || xmpStr.match(/<xmp:ModifyDate>([^<]+)<\/xmp:ModifyDate>/i);

  // Factory camera intrinsics & DewarpData (Issue #309)
  const dewarpDataStr = getAttr('DewarpData');
  const dewarpFlagStr = getAttr('DewarpFlag');
  const calFocalStr = getAttr('CalibratedFocalLength');
  const calOcxStr = getAttr('CalibratedOpticalCenterX');
  const calOcyStr = getAttr('CalibratedOpticalCenterY');

  // RTK GNSS precision tags (Issue #309)
  const rtkFlagStr = getAttr('RtkFlag');
  const rtkStdLatStr = getAttr('RtkStdLat');
  const rtkStdLonStr = getAttr('RtkStdLon');
  const rtkStdHgtStr = getAttr('RtkStdHgt');
  const gpsStatusStr = getAttr('GpsStatus');

  const xmpWidthStr = getNsAttr('exif', 'PixelXDimension') || getNsAttr('tiff', 'ImageWidth');
  const xmpHeightStr = getNsAttr('exif', 'PixelYDimension') || getNsAttr('tiff', 'ImageLength');

  if (latStr !== null && !isNaN(parseFloat(latStr))) result.lat = parseFloat(latStr);
  if (lonStr !== null && !isNaN(parseFloat(lonStr))) result.lon = parseFloat(lonStr);
  if (relAltStr !== null && !isNaN(parseFloat(relAltStr))) {
    result.altAgl = parseFloat(relAltStr);
    result.alt = result.altAgl;
  }
  if (absAltStr !== null && !isNaN(parseFloat(absAltStr))) result.altMsl = parseFloat(absAltStr);
  if (gimbalPitchStr !== null && !isNaN(parseFloat(gimbalPitchStr))) result.gimbalPitch = parseFloat(gimbalPitchStr);
  if (gimbalYawStr !== null && !isNaN(parseFloat(gimbalYawStr))) result.gimbalYaw = parseFloat(gimbalYawStr);
  if (gimbalRollStr !== null && !isNaN(parseFloat(gimbalRollStr))) result.gimbalRoll = parseFloat(gimbalRollStr);
  if (flightPitchStr !== null && !isNaN(parseFloat(flightPitchStr))) result.flightPitch = parseFloat(flightPitchStr);
  if (flightYawStr !== null && !isNaN(parseFloat(flightYawStr))) {
    result.flightYaw = parseFloat(flightYawStr);
    result.heading = result.flightYaw;
  } else if (gimbalYawStr !== null && !isNaN(parseFloat(gimbalYawStr))) {
    result.heading = parseFloat(gimbalYawStr);
  }
  if (flightRollStr !== null && !isNaN(parseFloat(flightRollStr))) result.flightRoll = parseFloat(flightRollStr);
  if (modelStr) result.droneModel = modelStr;
  if (createDateMatch) result.createDate = createDateMatch[1].trim();

  if (xmpWidthStr !== null && !isNaN(parseInt(xmpWidthStr, 10))) result.imageWidth = parseInt(xmpWidthStr, 10);
  if (xmpHeightStr !== null && !isNaN(parseInt(xmpHeightStr, 10))) result.imageHeight = parseInt(xmpHeightStr, 10);

  if (dewarpFlagStr !== null && !isNaN(parseInt(dewarpFlagStr, 10))) result.dewarpFlag = parseInt(dewarpFlagStr, 10);
  if (calFocalStr !== null && !isNaN(parseFloat(calFocalStr))) result.calibratedFocalLength = parseFloat(calFocalStr);
  if (calOcxStr !== null && !isNaN(parseFloat(calOcxStr))) result.calibratedOpticalCenterX = parseFloat(calOcxStr);
  if (calOcyStr !== null && !isNaN(parseFloat(calOcyStr))) result.calibratedOpticalCenterY = parseFloat(calOcyStr);

  if (dewarpDataStr) {
    result.dewarpDataRaw = dewarpDataStr;
    const parsedDewarp = parseDjiDewarpData(dewarpDataStr, {
      imageWidth: result.imageWidth,
      imageHeight: result.imageHeight,
      calibratedOpticalCenterX: result.calibratedOpticalCenterX,
      calibratedOpticalCenterY: result.calibratedOpticalCenterY,
      dewarpFlag: result.dewarpFlag
    });
    if (parsedDewarp) {
      result.dewarpData = parsedDewarp;
      result.intrinsics = parsedDewarp;
    }
  } else if (result.calibratedFocalLength) {
    const ocx = result.calibratedOpticalCenterX ?? (result.imageWidth ? result.imageWidth / 2 : null);
    const ocy = result.calibratedOpticalCenterY ?? (result.imageHeight ? result.imageHeight / 2 : null);
    result.intrinsics = {
      fx: result.calibratedFocalLength,
      fy: result.calibratedFocalLength,
      cx: ocx,
      cy: ocy,
      k1: 0,
      k2: 0,
      p1: 0,
      p2: 0,
      k3: 0,
      distCoeffs: [0, 0, 0, 0, 0],
      dewarpFlag: result.dewarpFlag ?? null,
      isPreDewarped: result.dewarpFlag === 1,
      hasDistortion: false,
      imageWidth: result.imageWidth || (ocx ? Math.round(ocx * 2) : null),
      imageHeight: result.imageHeight || (ocy ? Math.round(ocy * 2) : null)
    };
  }

  const hasRtkFields = rtkFlagStr !== null || rtkStdLatStr !== null || rtkStdLonStr !== null || rtkStdHgtStr !== null || gpsStatusStr !== null;
  if (hasRtkFields) {
    const rtkInfo = classifyDjiRtkFlag(rtkFlagStr);
    if (rtkFlagStr !== null && !isNaN(parseInt(rtkFlagStr, 10))) {
      result.rtkFlag = rtkInfo.code;
      result.rtkStatus = rtkInfo.status;
    }
    if (gpsStatusStr) result.gpsStatus = gpsStatusStr;
    if (rtkStdLatStr !== null && !isNaN(parseFloat(rtkStdLatStr))) result.rtkStdLat = parseFloat(rtkStdLatStr);
    if (rtkStdLonStr !== null && !isNaN(parseFloat(rtkStdLonStr))) result.rtkStdLon = parseFloat(rtkStdLonStr);
    if (rtkStdHgtStr !== null && !isNaN(parseFloat(rtkStdHgtStr))) result.rtkStdHgt = parseFloat(rtkStdHgtStr);

    if (typeof result.rtkStdLat === 'number' && typeof result.rtkStdLon === 'number') {
      result.rtkStdHorizontal = Math.round(Math.hypot(result.rtkStdLat, result.rtkStdLon) * 10000) / 10000;
      if (typeof result.rtkStdHgt === 'number') {
        result.rtkStd3d = Math.round(Math.hypot(result.rtkStdLat, result.rtkStdLon, result.rtkStdHgt) * 10000) / 10000;
      }
    }

    result.rtk = {
      flag: result.rtkFlag ?? rtkInfo.code,
      status: result.rtkStatus || rtkInfo.status,
      tier: rtkInfo.tier,
      isFixed: rtkInfo.isRtkFixed,
      gpsStatus: result.gpsStatus || null,
      stdLat: result.rtkStdLat ?? null,
      stdLon: result.rtkStdLon ?? null,
      stdHgt: result.rtkStdHgt ?? null,
      stdHorizontal: result.rtkStdHorizontal ?? null,
      std3d: result.rtkStd3d ?? null
    };
  }

  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Calculates MD5 hex checksum of a file on disk via streaming.
 * @param {string} filePath 
 * @returns {Promise<string>}
 */
function computeFileMd5(filePath) {
  return new Promise((resolve, reject) => {
    try {
      const hash = crypto.createHash('md5');
      const stream = fs.createReadStream(filePath);
      stream.on('data', chunk => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', err => reject(err));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Validates image header/SOI signature for JPEG or TIFF/DNG.
 * @param {string} filePath 
 * @returns {boolean}
 */
function validateImageHeader(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const headerBuf = Buffer.alloc(4);
    fs.readSync(fd, headerBuf, 0, 4, 0);
    fs.closeSync(fd);
    // JPEG: 0xFFD8
    if (headerBuf[0] === 0xFF && headerBuf[1] === 0xD8) return true;
    // TIFF/DNG: Little-endian 0x49492A00 ('II*\0') or Big-endian 0x4D4D002A ('MM\0*')
    if (headerBuf[0] === 0x49 && headerBuf[1] === 0x49 && headerBuf[2] === 0x2A && headerBuf[3] === 0x00) return true;
    if (headerBuf[0] === 0x4D && headerBuf[1] === 0x4D && headerBuf[2] === 0x00 && headerBuf[3] === 0x2A) return true;
    return false;
  } catch (_) {
    return false;
  }
}


function scanPhotoFiducials(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    // Primary path (Issue #303): OpenCV cv2.aruco.ArucoDetector + cv2.cornerSubPix + cv2.solvePnP
    if (fiducialEngine && typeof fiducialEngine.detectFiducialsInSinglePhoto === 'function') {
      const cvTags = fiducialEngine.detectFiducialsInSinglePhoto(filePath, options);
      if (Array.isArray(cvTags) && (cvTags.length > 0 || fiducialEngine.detectPythonOpenCvAruco())) {
        return cvTags;
      }
    }
  } catch (cvErr) {
    logWarn('[TAG DETECTOR]', `OpenCV fiducial worker fallback for ${path.basename(filePath)}: ${cvErr.message}`);
  }
  const tmpBin = path.join(os.tmpdir ? os.tmpdir() : SCRATCH_DIR, `temp_scan_${Date.now()}_${Math.random().toString(36).slice(2)}.bin`);
  try {
    // 1. If scanning a 40MB+ raw photo, prefer the pre-generated web preview image in photos/previews
    let fileToScan = filePath;
    const dirName = path.dirname(filePath);
    const baseName = path.basename(filePath);
    if (dirName.endsWith(path.join('photos', 'raw')) || dirName.endsWith('raw') || dirName.includes('raw')) {
      const candidatePreview = path.join(path.dirname(dirName), 'previews', baseName);
      if (fs.existsSync(candidatePreview) && fs.statSync(candidatePreview).size > 1000) {
        fileToScan = candidatePreview;
      }
    }

    const maxDim = options.maxDimension || 1600;
    const psScript = `
      Add-Type -AssemblyName System.Drawing
      $fullPath = [System.IO.Path]::GetFullPath('${fileToScan.replace(/'/g, "''")}')
      $bmp = [System.Drawing.Bitmap]::FromFile($fullPath)
      $origW = $bmp.Width
      $origH = $bmp.Height
      $scale = [Math]::Min(1.0, ${maxDim} / [Math]::Max($origW, $origH))
      $w = [int]($origW * $scale)
      $h = [int]($origH * $scale)
      $resized = New-Object System.Drawing.Bitmap($w, $h)
      $g = [System.Drawing.Graphics]::FromImage($resized)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
      $g.DrawImage($bmp, 0, 0, $w, $h)
      $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
      $data = $resized.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      $stride = $data.Stride
      $bytes = New-Object byte[] ($stride * $h)
      [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
      $resized.UnlockBits($data)
      $bmp.Dispose()
      $resized.Dispose()
      $g.Dispose()

      $meta = [System.BitConverter]::GetBytes([int]$w) + [System.BitConverter]::GetBytes([int]$h) + [System.BitConverter]::GetBytes([int]$stride) + [System.BitConverter]::GetBytes([int]$origW) + [System.BitConverter]::GetBytes([int]$origH)
      $outBytes = $meta + $bytes
      [System.IO.File]::WriteAllBytes('${tmpBin.replace(/\\/g, '\\\\')}', $outBytes)
    `;

    try {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 90000 });
    } catch (execErr) {
      logWarn('[TAG DETECTOR]', `PowerShell image decoder note for ${path.basename(filePath)}: ${execErr.message}`);
      return [];
    }

    if (!fs.existsSync(tmpBin)) return [];
    const buf = fs.readFileSync(tmpBin);

    try { fs.unlinkSync(tmpBin); } catch (_) {}

    const w = buf.readInt32LE(0);
    const h = buf.readInt32LE(4);
    const stride = buf.readInt32LE(8);
    const origW = buf.readInt32LE(12);
    const origH = buf.readInt32LE(16);
    const rawData = new Uint8Array(buf.buffer, buf.byteOffset + 20);

    const gray = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const rowOff = y * stride;
      const outOff = y * w;
      for (let x = 0; x < w; x++) {
        const p = rowOff + x * 3;
        gray[outOff + x] = (rawData[p + 2] * 77 + rawData[p + 1] * 150 + rawData[p] * 29) >> 8;
      }
    }

    const rawTags = TagDetector.detect({ width: w, height: h, data: gray });
    const scaleX = origW / w;
    const scaleY = origH / h;

    const gsdCm = options.gsdCm || 0.9;
    const projectedGcps = Array.isArray(options.projectedGcps) ? options.projectedGcps : [];

    return rawTags.map(t => {
      const nativeCorners = t.corners.map(c => ({
        x: Math.round(c.x * scaleX * 10) / 10,
        y: Math.round(c.y * scaleY * 10) / 10,
        u: (c.x * scaleX) / origW,
        v: (c.y * scaleY) / origH
      }));
      const nativeCenter = {
        x: Math.round(t.center.x * scaleX * 10) / 10,
        y: Math.round(t.center.y * scaleY * 10) / 10,
        u: (t.center.x * scaleX) / origW,
        v: (t.center.y * scaleY) / origH
      };

      let matchedGcp = null;
      let minDistancePx = Infinity;
      for (const pg of projectedGcps) {
        const dPx = Math.hypot(nativeCenter.x - pg.projPxX, nativeCenter.y - pg.projPxY);
        if (dPx < minDistancePx && (dPx < 300 || String(pg.gcp?.code || '').includes(String(t.id)))) {
          minDistancePx = dPx;
          matchedGcp = {
            code: pg.gcp?.code || `GCP-${t.id}`,
            role: pg.gcp?.role || 'gcp',
            lat: pg.gcp?.lat,
            lon: pg.gcp?.lon,
            variancePx: Math.round(dPx * 10) / 10,
            varianceCm: Math.round(dPx * gsdCm * 10) / 10,
            projectedPixel: { x: Math.round(pg.projPxX), y: Math.round(pg.projPxY) }
          };
        }
      }

      return {
        family: t.family,
        id: t.id,
        confidence: t.confidence,
        corners: nativeCorners,
        center: nativeCenter,
        rotationDeg: t.rotationDeg,
        matchedGcp
      };
    });
  } catch (e) {
    logWarn('[TAG DETECTOR]', `Failed to scan ${path.basename(filePath)}: ${e.message}`);
    return [];
  }
}

async function pullMediaPhotos(options = {}) {
  const missionUuid = options.missionUuid || 'mission_' + Date.now();
  const targetDir = path.join(ARCHIVE_DIR, missionUuid);
  const rawDir = path.join(targetDir, 'photos', 'raw');
  const previewDir = path.join(targetDir, 'photos', 'previews');
  const thumbDir = path.join(targetDir, 'photos', 'thumbnails');
  const annotatedDir = path.join(targetDir, 'photos', 'annotated');

  [rawDir, previewDir, thumbDir, annotatedDir].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });

  const filterByTime = options.filterByTime !== false;
  const timeStart = options.timeWindow?.start ? new Date(options.timeWindow.start).getTime() : null;
  const timeEnd = options.timeWindow?.end ? new Date(options.timeWindow.end).getTime() : null;
  // Safety buffer of 300 seconds (5 mins) around mission flight window
  const bufferMs = 300 * 1000;
  const filterMinTimeStr = (filterByTime && timeStart) ? new Date(timeStart - bufferMs).toISOString() : '';
  const filterMaxTimeStr = (filterByTime && timeEnd) ? new Date(timeEnd + bufferMs).toISOString() : '';

  const deleteFromDrone = options.deleteFromDrone === true;
  const deletedFiles = [];
  const deleteErrors = [];
  const copyErrors = [];
  let diskSpaceError = false;


  mediaPullProgress = {
    active: true,
    stage: 'scanning',
    percent: 5,
    current: 0,
    total: 0,
    status: 'Scanning for connected DJI aircraft & SD cards...'
  };
  broadcastMediaProgress(mediaPullProgress);

  // 1. Direct Node filesystem copy for detected drive letters (e.g. E:\DCIM)
  let directCopiedCount = 0;
  try {
    const devRes = await detectMediaDevices();
    if (devRes.success && Array.isArray(devRes.devices)) {
      const driveDevs = devRes.devices.filter(d => d.type === 'drive' && d.rootPath && fs.existsSync(d.rootPath));
      for (const dev of driveDevs) {
        function scanDir(dir) {
          let results = [];
          try {
            const list = fs.readdirSync(dir, { withFileTypes: true });
            for (const item of list) {
              const full = path.join(dir, item.name);
              if (item.isDirectory()) {
                results.push(...scanDir(full));
              } else if (/\.(jpe?g|dng)$/i.test(item.name)) {
                results.push({ name: item.name, path: full, stat: fs.statSync(full) });
              }
            }
          } catch (_) {}
          return results;
        }

        const driveFiles = scanDir(dev.rootPath);
        const candidateFiles = driveFiles.filter(fileObj => {
          let include = true;
          if (filterByTime && timeStart) {
            include = false;
            // Check DJI filename timestamp: DJI_YYYYMMDDHHMMSS_*.JPG
            const m = fileObj.name.match(/^DJI_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/i);
            if (m) {
              const [_, Y, M, D, h, mnt, s] = m;
              const fnUtc = new Date(Date.UTC(+Y, +M - 1, +D, +h, +mnt, +s)).getTime();
              const fnLoc = new Date(+Y, +M - 1, +D, +h, +mnt, +s).getTime();
              const t0 = timeStart - bufferMs;
              const t1 = (timeEnd || timeStart + 3600000) + bufferMs;
              if ((fnUtc >= t0 && fnUtc <= t1) || (fnLoc >= t0 && fnLoc <= t1)) {
                include = true;
              }
            }
            if (!include) {
              const mtime = fileObj.stat.mtime.getTime();
              if (mtime >= timeStart - bufferMs && mtime <= (timeEnd || timeStart + 3600000) + bufferMs) {
                include = true;
              }
            }
          }
          return include;
        });

        mediaPullProgress = {
          active: true,
          stage: 'copying',
          percent: 15,
          current: 0,
          total: candidateFiles.length,
          status: `Found ${candidateFiles.length} photos on ${dev.name}. Ingesting...`
        };
        broadcastMediaProgress(mediaPullProgress);

        for (let idx = 0; idx < candidateFiles.length; idx++) {
          const fileObj = candidateFiles[idx];
          const dest = path.join(rawDir, fileObj.name);
          let copySucceeded = false;
          if (!fs.existsSync(dest)) {
            try {
              fs.copyFileSync(fileObj.path, dest);
              directCopiedCount++;
              copySucceeded = true;
            } catch (copyErr) {
              console.error(`[MEDIA PULL] Failed to copy ${fileObj.name}:`, copyErr.message);
              copyErrors.push(`Failed to copy ${fileObj.name}: ${copyErr.message}`);
              if (copyErr.code === 'ENOSPC' || (copyErr.message && copyErr.message.includes('no space left'))) {
                diskSpaceError = true;
              }
            }
          } else {

            // File was previously ingested or already in destination
            copySucceeded = true;
          }

          const cPct = Math.min(48, 15 + Math.round(((idx + 1) / Math.max(1, candidateFiles.length)) * 33));
          mediaPullProgress = {
            active: true,
            stage: 'copying',
            percent: cPct,
            current: idx + 1,
            total: candidateFiles.length,
            status: `Ingesting photo ${idx + 1} of ${candidateFiles.length} (${cPct}%)...`
          };
          broadcastMediaProgress(mediaPullProgress);

          // Triple-Barrier Verification for Safe Deletion:
            // Barrier 1: Non-zero size equality
            // Barrier 2: Bit-for-bit MD5 checksum equality
            // Barrier 3: Valid JPEG/TIFF image header
            if (deleteFromDrone && copySucceeded && fs.existsSync(dest) && fs.existsSync(fileObj.path)) {
              try {
                const destStat = fs.statSync(dest);
                const srcStat = fs.statSync(fileObj.path);

                const sizeMatches = (destStat.size === srcStat.size) && (srcStat.size > 0);
                const headerValid = validateImageHeader(dest);

                if (sizeMatches && headerValid) {
                  const srcMd5 = await computeFileMd5(fileObj.path);
                  const destMd5 = await computeFileMd5(dest);

                  if (srcMd5 && srcMd5 === destMd5) {
                    fs.unlinkSync(fileObj.path);
                    deletedFiles.push(fileObj.name);
                  } else {
                    deleteErrors.push(`MD5 checksum mismatch for ${fileObj.name} (src: ${srcMd5}, dest: ${destMd5})`);
                  }
                } else {
                  deleteErrors.push(`Size or header validation failed for ${fileObj.name} (srcSize: ${srcStat.size}, destSize: ${destStat.size}, headerValid: ${headerValid})`);
                }
              } catch (delErr) {
                deleteErrors.push(`Failed to safely delete ${fileObj.name}: ${delErr.message}`);
              }
            }
          }
        }
      }
  } catch (directErr) {
    console.warn('[MEDIA PULL] Direct drive copy note:', directErr.message);
  }

  // 2. Fallback to PowerShell MTP device pull if no drive letters were copied or for USB MTP aircraft/controllers
  if (directCopiedCount === 0) {
    const psScript = `
$shell = New-Object -ComObject Shell.Application
$thisPC = $shell.Namespace(17)
$rawDir = "${rawDir.replace(/\\/g, '\\\\')}"
$copied = @()
$deleted = @()
$delErrors = @()
$filterTime = ${filterByTime ? '$true' : '$false'}
$deleteDrone = ${deleteFromDrone ? '$true' : '$false'}
$minTime = "${filterMinTimeStr}"
$maxTime = "${filterMaxTimeStr}"
$minDate = if ($minTime) { [DateTime]::Parse($minTime).ToUniversalTime() } else { $null }
$maxDate = if ($maxTime) { [DateTime]::Parse($maxTime).ToUniversalTime() } else { $null }

function Should-IncludeFile($fileTime) {
    if (-not $filterTime -or -not $minDate) { return $true }
    if (-not $fileTime) { return $true }
    $uTime = $fileTime.ToUniversalTime()
    if ($minDate -and $uTime -lt $minDate) { return $false }
    if ($maxDate -and $uTime -gt $maxDate) { return $false }
    return $true
}

function Copy-MatchingFiles($folderItem) {
    if (-not $folderItem) { return }
    $folder = if ($folderItem.GetFolder) { $folderItem.GetFolder } else { $folderItem }
    $items = @($folder.Items() | Where-Object { $_.Name -like "*.JPG" -or $_.Name -like "*.DNG" })
    $destFolder = $shell.Namespace($rawDir)
    foreach ($item in $items) {
        $destPath = Join-Path $rawDir $item.Name
        if (-not (Test-Path $destPath)) {
            $itemDate = try { $item.ModifyDate } catch { $null }
            if (Should-IncludeFile $itemDate) {
                $destFolder.CopyHere($item, 16)
                Start-Sleep -Milliseconds 150
                if (Test-Path $destPath) {
                    $itemLen = (Get-Item $destPath).Length
                    $copied += @{ name = $item.Name; size = $itemLen; writeTime = (Get-Item $destPath).LastWriteTimeUtc.ToString("o") }
                    if ($deleteDrone -and $itemLen -gt 0) {
                        try {
                            $item.InvokeVerb("delete")
                            $deleted += $item.Name
                        } catch {
                            $delErrors += "$($item.Name): $($_.Exception.Message)"
                        }
                    }
                }
            }
        }
    }
}

$drives = Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -and (Test-Path (Join-Path $_.Root "DCIM")) }
foreach ($d in $drives) {
    $dcim = Join-Path $d.Root "DCIM"
    $files = @(Get-ChildItem -Path $dcim -File -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Extension -match '^\\.(jpg|jpeg|dng)$' })
    foreach ($f in $files) {
        $dest = Join-Path $rawDir $f.Name
        if (-not (Test-Path $dest)) {
            if (Should-IncludeFile $f.LastWriteTimeUtc) {
                Copy-Item -Path $f.FullName -Destination $dest -Force -ErrorAction SilentlyContinue
                if (Test-Path $dest) {
                    $fLen = $f.Length
                    $destLen = (Get-Item $dest).Length
                    $copied += @{ name = $f.Name; size = $destLen; path = $dest; writeTime = $f.LastWriteTimeUtc.ToString("o") }
                    if ($deleteDrone -and $destLen -eq $fLen -and $destLen -gt 0) {
                        try {
                            Remove-Item -Path $f.FullName -Force -ErrorAction Stop
                            $deleted += $f.Name
                        } catch {
                            $delErrors += "$($f.Name): $($_.Exception.Message)"
                        }
                    }
                }
            }
        }
    }
}

if ($copied.Count -eq 0 -and $thisPC) {
    foreach ($dev in $thisPC.Items()) {
        if ($dev.Name -match "DJI|Mini 4|RC 2|RC2|Drone|Neo") {
            $devFolder = if ($dev.GetFolder) { $dev.GetFolder } else { $dev }
            if ($devFolder) {
                foreach ($storage in $devFolder.Items()) {
                    $sFolder = if ($storage.GetFolder) { $storage.GetFolder } else { $storage }
                    if ($sFolder) {
                        $dcim = $sFolder.Items() | Where-Object { $_.Name -eq "DCIM" } | Select-Object -First 1
                        if ($dcim) {
                            $dcimF = if ($dcim.GetFolder) { $dcim.GetFolder } else { $dcim }
                            $mediaFolders = @($dcimF.Items() | Where-Object { $_.Name -eq "100MEDIA" -or $_.Name -eq "DJI Album" -or $_.Name -like "DJI_*" })
                            foreach ($mf in $mediaFolders) {
                                Copy-MatchingFiles $mf
                            }
                        }
                    }
                }
            }
        }
    }
}

@{
    success = $true
    pulledCount = $copied.Count
    files = $copied
    deletedCount = $deleted.Count
    deleted = $deleted
    deleteErrors = $delErrors
} | ConvertTo-Json -Depth 3 -Compress
`;

    mediaPullProgress = {
      active: true,
      stage: 'copying',
      percent: 25,
      current: 0,
      total: 0,
      status: 'Transferring raw media from DJI aircraft/controller over USB MTP...'
    };
    broadcastMediaProgress(mediaPullProgress);

    const mtpRaw = await runMtpScript(psScript, 600000);
    try {
      const mtpData = JSON.parse(mtpRaw);
      if (mtpData && Array.isArray(mtpData.deleted)) {
        deletedFiles.push(...mtpData.deleted);
      }
      if (mtpData && Array.isArray(mtpData.deleteErrors)) {
        deleteErrors.push(...mtpData.deleteErrors);
      }
    } catch (_) {}
  }

  let rawFiles = [];
  try {
    rawFiles = fs.readdirSync(rawDir).filter(f => /\.(jpe?g|dng)$/i.test(f));
    rawFiles.sort((a, b) => a.localeCompare(b));
  } catch (e) {}

  // 3. Generate web-optimized 960x720 previews and 160x120 thumbnails for all ingested photos
  rawFiles.forEach((f, idx) => {
    const pPct = Math.min(88, 50 + Math.round(((idx + 1) / Math.max(1, rawFiles.length)) * 38));
    mediaPullProgress = {
      active: true,
      stage: 'previews',
      percent: pPct,
      current: idx + 1,
      total: rawFiles.length,
      status: `Generating preview & thumbnail ${idx + 1} of ${rawFiles.length} (${pPct}%)...`
    };
    broadcastMediaProgress(mediaPullProgress);

    const src = path.join(rawDir, f);
    const prevDst = path.join(previewDir, f);
    const thumbDst = path.join(thumbDir, f);

    let needsPrev = !fs.existsSync(prevDst);
    if (!needsPrev) {
      try { needsPrev = fs.statSync(prevDst).size > 3 * 1024 * 1024; } catch (_) {}
    }
    let needsThumb = !fs.existsSync(thumbDst);
    if (!needsThumb) {
      try { needsThumb = fs.statSync(thumbDst).size > 500 * 1024; } catch (_) {}
    }

    if (needsPrev || needsThumb) {
      try {
        const fileBuf = fs.readFileSync(src);
        const mpfPreview = extractMpfPreview(fileBuf);
        const exifThumb = extractExifThumbnail(fileBuf);

        if (mpfPreview && needsPrev) {
          fs.writeFileSync(prevDst, mpfPreview);
        } else if (needsPrev && !fs.existsSync(prevDst)) {
          fs.copyFileSync(src, prevDst);
        }

        if (exifThumb && needsThumb) {
          fs.writeFileSync(thumbDst, exifThumb);
        } else if (needsThumb && !fs.existsSync(thumbDst)) {
          fs.copyFileSync(fs.existsSync(prevDst) ? prevDst : src, thumbDst);
        }
      } catch (_) {
        if (!fs.existsSync(prevDst)) {
          try { fs.copyFileSync(src, prevDst); } catch (_) {}
        }
      }
    }
  });

  mediaPullProgress = {
    active: true,
    stage: 'correlating',
    percent: 92,
    current: rawFiles.length,
    total: rawFiles.length,
    status: 'Correlating photos with flight telemetry & GPS coordinates...'
  };
  broadcastMediaProgress(mediaPullProgress);

  const { correlatePhotosWithTelemetry, parseCsvTelemetry } = require('./log_decoder.js');
  const photosMetadata = rawFiles.map((fn, idx) => {
    let capturedTime = null;
    const fullRawPath = path.join(rawDir, fn);
    try {
      const stats = fs.statSync(fullRawPath);
      capturedTime = stats.mtime.toISOString();
    } catch (_) {}

    let xmp = null;
    try {
      const fd = fs.openSync(fullRawPath, 'r');
      const headerBuf = Buffer.alloc(Math.min(524288, fs.fstatSync(fd).size));
      fs.readSync(fd, headerBuf, 0, headerBuf.length, 0);
      fs.closeSync(fd);
      xmp = extractDjiXmpMetadata(headerBuf);
    } catch (_) {}

    return {
      id: `PHOTO_${String(idx + 1).padStart(4, '0')}`,
      filename: fn,
      previewUrl: `/scratch/mission_archives/${missionUuid}/photos/previews/${encodeURIComponent(fn)}`,
      thumbnailUrl: `/scratch/mission_archives/${missionUuid}/photos/thumbnails/${encodeURIComponent(fn)}`,
      rawPath: fullRawPath,
      waypointIndex: idx,
      timestamp: xmp?.createDate ? (!isNaN(new Date(xmp.createDate).getTime()) ? new Date(xmp.createDate).toISOString() : capturedTime) : capturedTime,
      lat: xmp?.lat,
      lon: xmp?.lon,
      altAgl: xmp?.altAgl,
      alt: xmp?.alt,
      altMsl: xmp?.altMsl,
      gimbalPitch: xmp?.gimbalPitch,
      gimbalYaw: xmp?.gimbalYaw,
      gimbalRoll: xmp?.gimbalRoll,
      heading: xmp?.heading,
      flightPitch: xmp?.flightPitch,
      flightYaw: xmp?.flightYaw,
      flightRoll: xmp?.flightRoll,
      droneModel: xmp?.droneModel,
      width: xmp?.imageWidth,
      height: xmp?.imageHeight,
      dewarpData: xmp?.dewarpData,
      intrinsics: xmp?.intrinsics,
      rtk: xmp?.rtk,
      rtkFlag: xmp?.rtkFlag,
      rtkStdLat: xmp?.rtkStdLat,
      rtkStdLon: xmp?.rtkStdLon,
      rtkStdHgt: xmp?.rtkStdHgt,
      xmp: xmp || undefined
    };
  });

  let telemetry = (options.telemetry && Array.isArray(options.telemetry.points) && options.telemetry.points.length > 0) ? options.telemetry : null;

  // On-disk flight log fallback: If options.telemetry has no points, locate decrypted flight log on disk
  if (!telemetry) {
    const candidates = [];
    if (options.flightId) {
      const flightBase = options.flightId.replace(/\.txt$/i, '');
      const flightTagMatch = options.flightId.match(/(\d{4}-\d{2}-\d{2}_\[\d{2}-\d{2}-\d{2}\])/);
      const tag = flightTagMatch ? flightTagMatch[1] : '';
      candidates.push(
        path.join(SCRATCH_DIR, 'latest_flight', `${flightBase}_decrypted.csv`),
        path.join(SCRATCH_DIR, 'latest_flight', `${flightBase}_decrypted.json`),
        tag ? path.join(SCRATCH_DIR, 'latest_flight', `FlightRecord_${tag}_decrypted.csv`) : null,
        tag ? path.join(SCRATCH_DIR, 'latest_flight', `FlightRecord_${tag}_decrypted.json`) : null
      );
    }
    const latestDir = path.join(SCRATCH_DIR, 'latest_flight');
    if (fs.existsSync(latestDir)) {
      try {
        const files = fs.readdirSync(latestDir);
        const decCsv = files.find(f => f.endsWith('_decrypted.csv')) || files.find(f => f.endsWith('.csv'));
        if (decCsv) candidates.push(path.join(latestDir, decCsv));
      } catch (_) {}
    }

    for (const cand of candidates.filter(Boolean)) {
      if (fs.existsSync(cand)) {
        try {
          if (cand.endsWith('.csv')) {
            const csvText = fs.readFileSync(cand, 'utf8');
            const parsed = parseCsvTelemetry(csvText, path.basename(cand), { filePath: cand });
            if (parsed && Array.isArray(parsed.points) && parsed.points.length > 0) {
              telemetry = parsed;
              logSuccess('[MEDIA TELEM DISK FALLBACK]', `Loaded ${parsed.points.length} telemetry points from: ${path.basename(cand)}`);
              break;
            }
          }
        } catch (_) {}
      }
    }
  }

  if (!telemetry) telemetry = { points: [] };

  const rawWaypoints = Array.isArray(options.waypoints) ? options.waypoints : [];
  const waypoints = rawWaypoints.map((w, idx) => ({
    idx: typeof w.idx === 'number' ? w.idx : idx,
    lat: typeof w.lat === 'function' ? w.lat() : Number(w.lat || 0),
    lon: typeof w.lon === 'function' ? w.lon() : (w.lng !== undefined ? Number(w.lng) : Number(w.lon || 0)),
    alt: Number(w.alt !== undefined ? w.alt : (w.altitude || 0)),
    altitude: Number(w.altitude !== undefined ? w.altitude : (w.alt || 0)),
    pitch: typeof w.pitch === 'number' ? w.pitch : (typeof w.gimbalPitch === 'number' ? w.gimbalPitch : undefined),
    gimbalPitch: typeof w.gimbalPitch === 'number' ? w.gimbalPitch : (typeof w.pitch === 'number' ? w.pitch : undefined),
    heading: typeof w.heading === 'number' ? w.heading : undefined,
    speed: typeof w.speed === 'number' ? w.speed : undefined
  }));
  const correlated = correlatePhotosWithTelemetry(photosMetadata, telemetry.points, waypoints);

  const shouldScanTags = options.scanTags !== false;
  if (shouldScanTags) {
    mediaPullProgress = {
      active: true,
      stage: 'scanning-tags',
      percent: 95,
      current: 0,
      total: correlated.length,
      status: 'Scanning photos for fiducial tags & GCPs (AprilTag / ArUco)...'
    };
    broadcastMediaProgress(mediaPullProgress);

    correlated.forEach((photo) => {
      try {
        const fullRaw = photo.rawPath || path.join(rawDir, photo.filename);
        if (fs.existsSync(fullRaw)) {
          const tags = scanPhotoFiducials(fullRaw, {
            gsdCm: photo.gsd?.gsdCm || 0.9,
            plannedGcps: options.plannedGcps || []
          });
          photo.detectedTags = tags;
          if (tags.some(t => t.matchedGcp)) {
            photo.gcpVerified = true;
            const best = tags.filter(t => t.matchedGcp).sort((a, b) => a.matchedGcp.varianceCm - b.matchedGcp.varianceCm)[0];
            photo.gcpOffsetCm = best ? best.matchedGcp.varianceCm : null;
          }
        }
      } catch (_) {}
    });
  }

  let detectedModel = options.droneModel || (options.telemetry && options.telemetry.droneModel) || null;
  if (!detectedModel) {
    const photoWithModel = photosMetadata.find(p => p.droneModel);
    if (photoWithModel) {
      const rawModel = photoWithModel.droneModel.trim();
      if (rawModel.toUpperCase() === 'FC8482' || rawModel.toUpperCase() === 'DJI FC8482') {
        detectedModel = 'DJI Mini 4 Pro';
      } else {
        detectedModel = rawModel.startsWith('DJI') ? rawModel : `DJI ${rawModel}`;
      }
    } else if (rawFiles.some(f => f.includes('NEO2_edcf.db')) || (options.volumeName && /NEO/i.test(options.volumeName))) {
      detectedModel = 'DJI Neo 2';
    } else {
      detectedModel = 'DJI Mini 4 Pro';
    }
  }

  const manifest = {
    missionUuid,
    flightDate: options.flightDate || (options.telemetry && options.telemetry.flightDate) || new Date().toISOString(),
    droneModel: detectedModel,
    totalPhotos: correlated.length,
    summary: {
      totalDistance: options.totalDistance || 0,
      maxAltitude: options.maxAltitude || 0,
      durationFormatted: options.durationFormatted || '—',
      maxDeviation: options.maxDeviation || '0.2 m',
      averageGsd: correlated.length > 0 ? correlated[0].gsd.gsdCm : 0.9
    },
    photos: correlated
  };

  const manifestPath = path.join(targetDir, 'inspection_manifest.json');
  try {
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  } catch (mWriteErr) {
    logError('[ARCHIVE MANIFEST WRITE]', `Failed to write initial manifest: ${mWriteErr.message}`);
  }

  // OpenCV Image Quality, Motion Blur & Feature Density Triage Gate (Issue #304)
  let triageReport = null;
  if (options.triageQuality !== false && correlated.length > 0) {
    try {
      triageReport = triageEngine.runPhotoQualityTriage({
        archivesRootDir: ARCHIVE_DIR,
        missionUuid,
        photos: correlated.map(p => ({
          ...p,
          id: p.photoId || p.id || p.filename,
          fileName: p.filename,
          path: (fs.existsSync(path.join(previewDir, p.filename)) ? path.join(previewDir, p.filename) : (p.rawPath || path.join(rawDir, p.filename)))
        })),
        thresholds: options.triageThresholds || {},
        diagnosticsDb: diagDb
      });
      if (triageReport && Array.isArray(triageReport.photos)) {
        const tByKey = new Map();
        triageReport.photos.forEach(tp => {
          if (tp.id) tByKey.set(String(tp.id), tp);
          if (tp.fileName) tByKey.set(String(tp.fileName), tp);
        });
        correlated.forEach(p => {
          const tMetrics = tByKey.get(String(p.photoId || p.id || p.filename)) || tByKey.get(String(p.filename));
          if (tMetrics) {
            p.triage = tMetrics;
            if (typeof tMetrics.quarantined === 'boolean') {
              p.quarantined = tMetrics.quarantined;
              p.includedIn3d = !tMetrics.quarantined;
            } else if (p.includedIn3d === undefined) {
              p.quarantined = false;
              p.includedIn3d = true;
            }
          }
        });
        manifest.photos = correlated;
        manifest.triageSummary = {
          ...triageReport.summary,
          engine: triageReport.engine,
          thresholds: triageReport.thresholds,
          generatedAt: triageReport.generatedAt
        };
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
        logSuccess('[TRIAGE]', `Evaluated ${triageReport.summary.total} photos (${triageReport.summary.pass} pass, ${triageReport.summary.warning} warn, ${triageReport.summary.fail} fail) via ${triageReport.engine}`);
      }
    } catch (tErr) {
      logWarn('[TRIAGE]', `Image quality triage note: ${tErr.message}`);
    }
  }

  // 3D Architectural Wireframe auto-extraction retired by default (Issue #336); opt-in only
  let wireframeData = null;
  if (options.extractWireframe === true && correlated.length > 0) {
    try {
      const wireframePayload = {
        missionUuid,
        photos: correlated.filter(p => !p.quarantined && p.includedIn3d !== false).map(p => {
          const rawP = p.rawPath || path.join(rawDir, p.filename);
          const prevP = path.join(previewDir, p.filename);
          return {
            filePath: fs.existsSync(rawP) ? rawP : (fs.existsSync(prevP) ? prevP : null),
            filename: p.filename,
            telemetry: {
              worldX: p.worldX || 0,
              worldY: p.worldY || p.alt || 25,
              worldZ: p.worldZ || 0,
              yaw: p.yaw || 0,
              pitch: p.pitch !== undefined ? p.pitch : -60,
              roll: p.roll || 0,
              hfov: p.hfov || 73.7,
              vfov: p.vfov || 53.1
            }
          };
        }).filter(p => p.filePath && fs.existsSync(p.filePath)),
        options: options.wireframeOptions || {}
      };
      if (wireframePayload.photos.length > 0) {
        wireframeData = wireframeEngine.extractWireframe(wireframePayload);
        if (wireframeData && wireframeData.success && Array.isArray(wireframeData.lines) && wireframeData.lines.length > 0) {
          manifest.wireframe = wireframeData;
          fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
          fs.writeFileSync(path.join(targetDir, 'wireframe.json'), JSON.stringify(wireframeData, null, 2), 'utf8');
          fs.writeFileSync(path.join(targetDir, 'wireframe.obj'), wireframeEngine.wireframeToObj(wireframeData.lines), 'utf8');
          fs.writeFileSync(path.join(targetDir, 'wireframe_threejs.json'), JSON.stringify(wireframeEngine.wireframeToThreeJson(wireframeData.lines), null, 2), 'utf8');
          logSuccess('[WIREFRAME]', `Extracted ${wireframeData.count || wireframeData.lines.length} 3D architectural wireframe line segments (JSON, OBJ & Three.js format)`);
        }
      }
    } catch (wErr) {
      logWarn('[WIREFRAME]', `Wireframe extraction note: ${wErr.message}`);
    }
  }

  // Instant OpenCV Field Preview Stitcher (Issue #305)
  let stitchData = null;
  if (options.quickStitch === true && correlated.length > 0) {
    try {
      stitchData = await stitcherEngine.runStitchJob({
        missionUuid,
        photos: correlated.filter(p => !p.quarantined && p.includedIn3d !== false).map(p => ({
          ...p,
          filePath: p.rawPath && fs.existsSync(p.rawPath) ? p.rawPath : (path.join(previewDir, p.filename))
        })),
        options: options.stitchOptions || {}
      }, (update) => {
        broadcastStitchProgress(update);
      });
      if (stitchData && stitchData.success) {
        manifest.stitched = stitchData;
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
        broadcastStitchComplete({ missionUuid, stitched: stitchData });
        logSuccess('[STITCHER]', `Instant ${stitchData.mode === 'panorama' ? '360° sphere' : '2D map'} preview stitched`);
      }
    } catch (sErr) {
      logWarn('[STITCHER]', `Instant stitch note: ${sErr.message}`);
    }
  }

  // Index photo records into SQLite with thumbnail_url and preview_url
  if (diagDb && typeof diagDb.savePhotoRecords === 'function') {
    diagDb.savePhotoRecords(missionUuid, correlated);
  }

  // Attach 4D environmental replay dataset if available
  if (diagDb && typeof diagDb.getEnvironmentalReplay === 'function') {
    const envData = diagDb.getEnvironmentalReplay(missionUuid);
    if (envData) manifest.environmentalReplay = envData;
  }
  if (!manifest.environmentalReplay && telemetryBuffer) {
    const envSlice = telemetryBuffer.sliceFlightWindow(Date.now() - 3600000, Date.now());
    if (envSlice.remoteId.length > 0 || envSlice.adsb.length > 0 || envSlice.radar.length > 0) {
      manifest.environmentalReplay = envSlice;
    }
  }

  const tmplPath = path.join(__dirname, 'inspection_template.html');
  if (fs.existsSync(tmplPath)) {
    let reportHtml = fs.readFileSync(tmplPath, 'utf8');
    reportHtml = reportHtml.replace('window.__INSPECTION_MANIFEST__ || {', `JSON.parse(${JSON.stringify(JSON.stringify(manifest))}) || {`);
    fs.writeFileSync(path.join(targetDir, 'inspection_report.html'), reportHtml, 'utf8');
  }

  mediaPullProgress = {
    active: false,
    stage: 'complete',
    percent: 100,
    current: rawFiles.length,
    total: rawFiles.length,
    status: `Ingestion complete! ${rawFiles.length} photos ready.`
  };
  broadcastMediaProgress(mediaPullProgress);
  broadcastIngestComplete({
    missionUuid,
    targetDir,
    totalPhotos: correlated.length,
    photoPaths: rawFiles.map(f => path.join(rawDir, f)),
    manifest
  });

  return {
    success: true,
    missionUuid,
    targetDir,
    totalPhotos: correlated.length,
    deletedCount: deletedFiles.length,
    deletedFiles,
    deleteErrors,
    diskSpaceError: Boolean(diskSpaceError),
    copyErrors,
    manifest,
    wireframe: wireframeData
  };

}

function packageInspectionArchive(missionUuid) {
  const targetDir = path.join(ARCHIVE_DIR, missionUuid);
  if (!fs.existsSync(targetDir)) return { success: false, error: 'Mission directory not found' };

  // Ensure wireframe assets (wireframe.obj, wireframe_threejs.json) exist and manifest is synced before packaging
  const wireframeJsonPath = path.join(targetDir, 'wireframe.json');
  const wireframeObjPath = path.join(targetDir, 'wireframe.obj');
  const wireframeThreePath = path.join(targetDir, 'wireframe_threejs.json');

  if (fs.existsSync(wireframeJsonPath)) {
    try {
      const wData = JSON.parse(fs.readFileSync(wireframeJsonPath, 'utf8'));
      if (wData && Array.isArray(wData.lines) && wData.lines.length > 0) {
        if (!fs.existsSync(wireframeObjPath)) {
          fs.writeFileSync(wireframeObjPath, wireframeEngine.wireframeToObj(wData.lines), 'utf8');
        }
        if (!fs.existsSync(wireframeThreePath)) {
          fs.writeFileSync(wireframeThreePath, JSON.stringify(wireframeEngine.wireframeToThreeJson(wData.lines, { elevationOffset: wData.elevationOffset }), null, 2), 'utf8');
        }
        // Verify manifest and report include wireframe
        const manifestPath = path.join(targetDir, 'inspection_manifest.json');
        if (fs.existsSync(manifestPath)) {
          try {
            const mObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (!mObj.wireframe || (mObj.wireframe.count !== wData.lines.length)) {
              mObj.wireframe = wData;
              fs.writeFileSync(manifestPath, JSON.stringify(mObj, null, 2), 'utf8');
              const tmplPath = path.join(__dirname, 'inspection_template.html');
              if (fs.existsSync(tmplPath)) {
                let rHtml = fs.readFileSync(tmplPath, 'utf8');
                rHtml = rHtml.replace('window.__INSPECTION_MANIFEST__ || {', `JSON.parse(${JSON.stringify(JSON.stringify(mObj))}) || {`);
                fs.writeFileSync(path.join(targetDir, 'inspection_report.html'), rHtml, 'utf8');
              }
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  // Write clean 3DGS / COLMAP image list excluding quarantined frames (Issue #304)
  try {
    const manifestPathForTriage = path.join(targetDir, 'inspection_manifest.json');
    if (fs.existsSync(manifestPathForTriage)) {
      const mObj = JSON.parse(fs.readFileSync(manifestPathForTriage, 'utf8'));
      if (mObj && Array.isArray(mObj.photos) && mObj.photos.length > 0) {
        const cleanManifest = triageEngine.buildCleanExportManifest({
          missionUuid,
          photos: mObj.photos,
          triageSummary: mObj.triageSummary || null
        });
        fs.writeFileSync(path.join(targetDir, 'clean_3d_dataset_manifest.json'), JSON.stringify(cleanManifest, null, 2), 'utf8');
        fs.writeFileSync(path.join(targetDir, 'clean_image_list.txt'), cleanManifest.colmapImageListTxt + '\n', 'utf8');
      }
    }
  } catch (_) {}

  const zipFile = path.join(ARCHIVE_DIR, `${missionUuid}_inspection_archive.zip`);
  if (!IS_WINDOWS) {
    try {
      execFileSync('zip', ['-r', '-q', zipFile, '.'], { cwd: targetDir, timeout: 120000 });
      return { success: true, zipPath: zipFile, filename: `${missionUuid}_inspection_archive.zip` };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  try {
    const psScript = `Add-Type -AssemblyName System.IO.Compression.FileSystem; $src = '${targetDir.replace(/'/g, "''")}'; $dst = '${zipFile.replace(/'/g, "''")}'; if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }; try { [System.IO.Compression.ZipFile]::CreateFromDirectory($src, $dst, [System.IO.Compression.CompressionLevel]::Fastest, $false) } catch { Get-ChildItem -LiteralPath $src | Compress-Archive -DestinationPath $dst -Force }`;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 120000 });
    return { success: true, zipPath: zipFile, filename: `${missionUuid}_inspection_archive.zip` };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function loadOrRecoverManifest(archiveSubdirPath) {
  if (!archiveSubdirPath) return null;
  const mPath = path.join(archiveSubdirPath, 'inspection_manifest.json');
  if (fs.existsSync(mPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
      if (manifest && Array.isArray(manifest.photos)) {
        return { path: mPath, manifest };
      }
    } catch (_) {}
  }

  // Fallback 1: Extract embedded manifest from inspection_report.html
  const rPath = path.join(archiveSubdirPath, 'inspection_report.html');
  if (fs.existsSync(rPath)) {
    try {
      const html = fs.readFileSync(rPath, 'utf8');
      const m = html.match(/JSON\.parse\((.*?)\)\s*\|\|\s*\{/);
      if (m) {
        const jsonStr = JSON.parse(m[1]);
        const manifestObj = JSON.parse(jsonStr);
        if (manifestObj && Array.isArray(manifestObj.photos)) {
          try {
            fs.writeFileSync(mPath, JSON.stringify(manifestObj, null, 2), 'utf8');
            logSuccess('[MANIFEST RECOVERY]', `Restored inspection_manifest.json from report with ${manifestObj.photos.length} photos`);
          } catch (_) {}
          return { path: mPath, manifest: manifestObj };
        }
      }
    } catch (_) {}
  }

  // Fallback 2: Check SQLite diagDb for stored photo records
  try {
    const dirName = path.basename(archiveSubdirPath);
    if (diagDb && typeof diagDb.getPhotoRecordsByMission === 'function') {
      const dbPhotos = diagDb.getPhotoRecordsByMission(dirName);
      if (dbPhotos && dbPhotos.length > 0) {
        const recoveredManifest = {
          missionUuid: dirName,
          flightDate: new Date().toISOString(),
          droneModel: 'DJI Mini 4 Pro',
          totalPhotos: dbPhotos.length,
          summary: { totalPhotos: dbPhotos.length },
          photos: dbPhotos
        };
        try {
          fs.writeFileSync(mPath, JSON.stringify(recoveredManifest, null, 2), 'utf8');
          logSuccess('[MANIFEST RECOVERY]', `Synthesized inspection_manifest.json from SQLite DB with ${dbPhotos.length} photos`);
        } catch (_) {}
        return { path: mPath, manifest: recoveredManifest };
      }
    }
  } catch (_) {}

  // Fallback 3: Check photos directory on disk
  try {
    const photosDir = path.join(archiveSubdirPath, 'photos');
    const rawDir = path.join(photosDir, 'raw');
    const thumbDir = path.join(photosDir, 'thumbnails');
    const prevDir = path.join(photosDir, 'previews');
    const scanDir = fs.existsSync(rawDir) ? rawDir : (fs.existsSync(thumbDir) ? thumbDir : (fs.existsSync(prevDir) ? prevDir : null));
    if (scanDir && fs.existsSync(scanDir)) {
      const files = fs.readdirSync(scanDir).filter(f => /\.(jpe?g|png|dng)$/i.test(f));
      if (files.length > 0) {
        const dirName = path.basename(archiveSubdirPath);
        const diskPhotos = files.map((fn, idx) => ({
          photoId: `PHOTO_${String(idx + 1).padStart(4, '0')}`,
          filename: fn,
          waypointIndex: idx,
          thumbnailUrl: `/scratch/mission_archives/${dirName}/photos/thumbnails/${encodeURIComponent(fn)}`,
          previewUrl: `/scratch/mission_archives/${dirName}/photos/previews/${encodeURIComponent(fn)}`,
          rawPath: path.join(photosDir, 'raw', fn),
          severity: 'clean'
        }));
        const recoveredManifest = {
          missionUuid: dirName,
          flightDate: new Date().toISOString(),
          droneModel: 'DJI Mini 4 Pro',
          totalPhotos: diskPhotos.length,
          summary: { totalPhotos: diskPhotos.length },
          photos: diskPhotos
        };
        try {
          fs.writeFileSync(mPath, JSON.stringify(recoveredManifest, null, 2), 'utf8');
          logSuccess('[MANIFEST RECOVERY]', `Discovered inspection_manifest.json from photos disk scan with ${diskPhotos.length} photos`);
        } catch (_) {}
        return { path: mPath, manifest: recoveredManifest };
      }
    }
  } catch (_) {}

  return null;
}


function getLanAddresses() {
  let nets;
  try {
    nets = os.networkInterfaces();
  } catch (_) {
    return [];
  }
  if (!nets || typeof nets !== 'object') return [];
  const lan = [];
  for (const name of Object.keys(nets)) {
    const entries = nets[name];
    if (!Array.isArray(entries)) continue;
    for (const net of entries) {
      if (net && net.family === 'IPv4' && !net.internal) {
        lan.push({
          name,
          address: net.address,
          url: `http://${net.address}:${PORT}`,
          httpsUrl: tlsCredentials ? `https://${net.address}:${HTTPS_PORT}` : null
        });
      }
    }
  }
  return lan;
}

if (!isNoHttps) {
  try {
    const rawLan = getLanAddresses();
    const lanIps = rawLan.map(item => item.address).filter(Boolean);
    tlsCredentials = tlsCertEngine.getOrCreateCertificate({
      certFile: cliCert || process.env.AALAAPI_SSL_CERT,
      keyFile: cliKey || process.env.AALAAPI_SSL_KEY,
      lanAddresses: lanIps
    });
  } catch (err) {
    logWarn('TLS', `Could not initialize TLS credentials: ${err.message}`);
  }
}

/**
 * Generates an OpenAPI 3.0 specification representing all available Aalaapi Sky tools
 * for seamless import into Google AI Studio (Tools -> Function calling).
 */
function buildOpenApiSpec(req) {
  const protocol = (req && req.socket && req.socket.encrypted) ? 'https' : 'http';
  const defaultPort = protocol === 'https' ? HTTPS_PORT : PORT;
  const host = (req && req.headers && req.headers.host) || `localhost:${defaultPort}`;
  const toolDefs = (typeof mcpServer !== 'undefined' && mcpServer.getToolDefinitions)
    ? mcpServer.getToolDefinitions()
    : [];

  const paths = {
    '/api/status': {
      get: {
        summary: 'Companion Status',
        description: 'Returns real-time DJI RC 2 USB status, active drone counts, telemetry, and bridge metrics.',
        operationId: 'getCompanionStatus',
        responses: {
          '200': {
            description: 'Companion status payload',
            content: { 'application/json': { schema: { type: 'object' } } }
          }
        }
      }
    }
  };

  for (const tool of toolDefs) {
    paths[`/api/tools/${tool.name}`] = {
      post: {
        summary: tool.description ? tool.description.split('.')[0] : tool.name,
        description: tool.description || '',
        operationId: tool.name,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: tool.inputSchema || { type: 'object' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Tool execution result containing content array and status',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    content: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          type: { type: 'string' },
                          text: { type: 'string' }
                        }
                      }
                    },
                    isError: { type: 'boolean' }
                  }
                }
              }
            }
          }
        }
      }
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'Aalaapi Sky Drone Companion API',
      version: VERSION,
      description: 'Companion Bridge API providing live ADS-B, radar telemetry, DJI WPML flight planning, and hardware automation for Google AI Studio & Gemini.'
    },
    servers: [
      { url: `${protocol}://${host}`, description: 'Current Active Host' },
      { url: `https://localhost:${HTTPS_PORT}`, description: 'Secure HTTPS Localhost (Google AI Studio)' },
      { url: `http://localhost:${PORT}`, description: 'Plain HTTP Localhost' }
    ],
    paths
  };
}

// Format Startup Banner with System & Port Diagnostics
function printStartupBanner() {
  console.log(`${colors.cyan}${colors.bold}`);
  console.log('  ╔══════════════════════════════════════════════════════════════════╗');
  console.log('  ║                🛰️  AALAAPI SKY COMPANION BRIDGE                  ║');
  console.log('  ║            Direct USB MTP Sync for DJI RC 2 / RC Plus            ║');
  console.log('  ╚══════════════════════════════════════════════════════════════════╝');
  console.log(`${colors.reset}`);

  console.log(`${colors.bold}📌 System & Environment:${colors.reset}`);
  logDetail('Bridge Version', `v${VERSION} (Node.js ${process.version})`);
  logDetail('Operating Host', `${os.type()} ${os.release()} (${os.arch()})`);
  const authModeStr = isAuthRequired()
    ? `${colors.green}Enforced (Auth Required by Default)${colors.reset} [Pass --allow-unauth to bypass]`
    : `${colors.yellow}Permissive (Unauthenticated Access Permitted via --allow-unauth)${colors.reset}`;
  logDetail('Auth Policy', authModeStr);
  logDetail('Localhost HTTP', `http://127.0.0.1:${PORT}`);
  if (tlsCredentials) {
    logDetail('Localhost HTTPS', `https://127.0.0.1:${HTTPS_PORT} (Google AI Studio & Secure Contexts)`);
  }
  if (mdnsService) {
    logDetail('Bonjour Host', `${colors.green}${mdnsService.fqdnHost}${colors.reset} (mDNS / Zeroconf active)`);
    logDetail('Bonjour HTTP', `http://${mdnsService.fqdnHost}:${PORT}`);
    if (tlsCredentials) {
      logDetail('Bonjour HTTPS', `https://${mdnsService.fqdnHost}:${HTTPS_PORT}`);
    }
    if (typeof videoService !== 'undefined' && videoService.rtmpPort) {
      logDetail('Bonjour RTMP', `rtmp://${mdnsService.fqdnHost}:${videoService.rtmpPort}/live/stream`);
    }
    const adsbCfg = getAdsbConfig();
    logDetail('Bonjour SBS', `sbs://${mdnsService.fqdnHost}:${adsbCfg.adsbPort || 30003} (_sbs._tcp / _dump1090._tcp)`);
  }
  const lanAddrs = getLanAddresses();
  if (lanAddrs.length > 0) {
    lanAddrs.forEach(l => {
      logDetail(`Network (${l.name})`, `${l.url} (open on tablet/phone)`);
    });
  }
  logDetail('Local Endpoint', `http://127.0.0.1:${PORT}/api/status`);
  if (tlsCredentials) {
    logDetail('AI Studio MCP', `https://localhost:${HTTPS_PORT}/api/mcp/sse`);
    logDetail('AI Studio OpenAPI', `https://localhost:${HTTPS_PORT}/api/openapi.json`);
  }
  logDetail('Staging Path', STAGING_DIR);
  logDetail('Flight Logs', LATEST_DIR);
  logDetail('Tile Cache', `${colors.green}Active${colors.reset} (${tileCache.cacheDir}) [${(tileCache.maxSizeBytes / (1024 * 1024 * 1024)).toFixed(1)} GB LRU]`);
  if (typeof videoService !== 'undefined' && videoService.getRtmpStatus) {
    const rtmpStat = videoService.getRtmpStatus();
    logDetail('RTMP Ingest', `${colors.green}Active (0.0.0.0:${rtmpStat.port || 1935})${colors.reset} - rtmp://127.0.0.1:${rtmpStat.port || 1935}/live/stream`);
  }

  // Scan local Downloads folder for KMZ and flight logs
  const downloadsDir = path.join(os.homedir(), 'Downloads');
  let dlKmzCount = 0;
  let dlLogCount = 0;
  try {
    if (fs.existsSync(downloadsDir)) {
      const files = fs.readdirSync(downloadsDir);
      dlKmzCount = files.filter(f => f.toLowerCase().endsWith('.kmz')).length;
      dlLogCount = files.filter(f => f.startsWith('FlightRecord_') && f.endsWith('.txt')).length;
    }
  } catch (e) {}
  logDetailLast('Downloads Scan', `${dlKmzCount} KMZ file(s), ${dlLogCount} FlightRecord file(s) found`);

  console.log(`\n${colors.bold}📻 ADS-B Manned Aircraft Awareness (1090 MHz):${colors.reset}`);
  const adsbHw = adsbTracker.detectHardware();
  if (adsbHw.detected) {
    if (adsbHw.driverStatus === 'needs_zadig') {
      logDetail('RTL-SDR USB Dongle', `${colors.yellow}${adsbHw.deviceName} (VID 0BDA, PID 2838) - Driver Missing (Action: Install WinUSB with Zadig)${colors.reset}`);
    } else {
      logDetail('RTL-SDR USB Dongle', `${colors.green}${adsbHw.deviceName} - Ready (WinUSB active)${colors.reset}`);
    }
  } else {
    logDetail('RTL-SDR USB Dongle', `${colors.gray}Not Detected (Plug in an RTL-SDR v3/v4 USB dongle)${colors.reset}`);
  }
  const adsbStatus = adsbTracker.getStatus();
  if (adsbStatus.connected) {
    logDetailLast('dump1090 Daemon Stream', `${colors.green}Connected (${adsbStatus.tcpHost}:${adsbStatus.tcpPort}) - Streaming live Mode S${colors.reset}`);
  } else {
    logDetailLast('dump1090 Daemon Stream', `${colors.yellow}Waiting on ${adsbStatus.tcpHost}:${adsbStatus.tcpPort} (Start dump1090 with --net)${colors.reset}`);
  }

  console.log(`\n${colors.bold}🌐 Active Web & REST API Endpoints:${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /${colors.reset}                       ${colors.gray}Aalaapi Sky full web application interface${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/status${colors.reset}                ${colors.gray}Real-time DJI RC 2 connection status & mission inventory${colors.reset}`);
  console.log(`  ${colors.cyan}${colors.bold}GET  /api/status/stream${colors.reset}         ${colors.gray}Real-time SSE companion status & RC 2 connection push stream${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/proxy/tile${colors.reset}            ${colors.gray}Map tile & spatial asset caching proxy (2GB LRU ceiling)${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/cache/tiles/stats${colors.reset}      ${colors.gray}Map tile cache capacity, hit rates & statistics${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/cache/tiles/clear${colors.reset}      ${colors.gray}Purge local tile cache pool${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/sync${colors.reset}                  ${colors.gray}Direct 1-click in-memory KMZ & preview sync to RC 2${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/flights${colors.reset}               ${colors.gray}List extracted telemetry flight records & metadata${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/flight-telemetry${colors.reset}      ${colors.gray}3D flight trajectory solver, photo markers & variances${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/latest-flight${colors.reset}         ${colors.gray}Auto-extract latest flight log & KMZ over USB MTP${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/remote-id/drones${colors.reset}      ${colors.gray}Live ASTM F3411 Remote ID detected drones in airspace${colors.reset}`);
  console.log(`  ${colors.cyan}${colors.bold}GET  /api/remote-id/stream${colors.reset}      ${colors.gray}Real-time SSE ASTM F3411 drone telemetry push stream${colors.reset}`);
  console.log(`  ${colors.cyan}${colors.bold}GET  /api/airspace/stream${colors.reset}       ${colors.gray}Real-time SSE sub-second manned aircraft ADS-B stream${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/airspace/bounds${colors.reset}        ${colors.gray}Proximity-filtered manned aircraft & deconfliction state${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/airspace/status${colors.reset}        ${colors.gray}Live ADS-B hardware & dump1090 daemon connection health${colors.reset}`);
  console.log(`  ${colors.cyan}${colors.bold}GET  /api/media/progress/stream${colors.reset} ${colors.gray}Real-time SSE media pull & log extraction progress stream${colors.reset}`);
  console.log(`  ${colors.cyan}${colors.bold}GET  /api/stream${colors.reset}                ${colors.gray}Unified multiplexed SSE live stream (all subsystem events)${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/tfr/notams${colors.reset}            ${colors.gray}Live FAA Temporary Flight Restrictions (TFR) NOTAM list${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/tfr/geojson${colors.reset}           ${colors.gray}GeoJSON geometry boundaries for active FAA TFR polygons${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/media/detect${colors.reset}            ${colors.gray}Scan for Mini 4 Pro, SD Card readers, and RC 2 albums${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/media/pull${colors.reset}              ${colors.gray}Ingest flight photos, correlate telemetry, and build archive${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/process/wireframe${colors.reset}        ${colors.gray}Real-time OpenCV edge extraction & 3D wireframe projection${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/process/stitch${colors.reset}           ${colors.gray}Instant OpenCV 2D orthomosaic & 360 photo sphere stitcher${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/stitch/preview${colors.reset}           ${colors.gray}Stream stitched orthomosaic PNG or 360 photosphere JPG${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/drone/locate${colors.reset}         ${colors.gray}Rest API locate drone & inject live geo coordinates${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/weather/current${colors.reset}       ${colors.gray}Synchronized METAR weather & 24h solar ephemeris${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/checklist/template${colors.reset}    ${colors.gray}Master safety checklist item matrix and template categories${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/checklist/submit${colors.reset}      ${colors.gray}Submit & record signed preflight checklist audit log${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /api/checklist/history${colors.reset}     ${colors.gray}Historical audit logs for preflight compliance reporting${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/shutdown${colors.reset}              ${colors.gray}Cleanly terminate running companion bridge process${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}POST /api/restart${colors.reset}               ${colors.gray}Cleanly trigger bridge process auto-restart${colors.reset}`);
  console.log(`  ${colors.magenta}${colors.bold}GET  /api/openapi.json${colors.reset}         ${colors.gray}OpenAPI 3.0 tool schemas for Google AI Studio Function Calling${colors.reset}`);
  console.log(`  ${colors.magenta}${colors.bold}POST /api/tools/{name}${colors.reset}          ${colors.gray}Direct invocation endpoint for OpenAPI function calls${colors.reset}`);
  console.log(`  ${colors.cyan}${colors.bold}GET  /api/mcp/sse${colors.reset}              ${colors.gray}Native Model Context Protocol (MCP) Server-Sent Events stream${colors.reset}`);
  console.log(`  ${colors.green}${colors.bold}GET  /health${colors.reset}                    ${colors.gray}Service heartbeat and status ping${colors.reset}`);

  if (process.stdin.isTTY) {
    console.log(`\n${colors.bold}⌨️  Interactive CLI Commands:${colors.reset}`);
    console.log(`  ${colors.yellow}[s]${colors.reset} Probe RC 2 status   ${colors.yellow}[a]${colors.reset} Probe ADS-B status   ${colors.yellow}[m]${colors.reset} Probe tile cache   ${colors.yellow}[r]${colors.reset} Probe Remote ID radar   ${colors.yellow}[f]${colors.reset} List flight logs   ${colors.yellow}[c]${colors.reset} Clear   ${colors.yellow}[q]${colors.reset} Exit\n`);
  }

  console.log(`${colors.gray}────────────────────────────────────────────────────────────────────────${colors.reset}`);
  if (!isHttpsOnly) {
    logInfo('[READY]', `Companion HTTP server active on http://127.0.0.1:${PORT}`);
  }
  if (tlsCredentials) {
    logInfo('[READY]', `Companion HTTPS server active on https://127.0.0.1:${HTTPS_PORT} (Google AI Studio)`);
    logInfo('[AI STUDIO]', `MCP SSE Stream:  https://localhost:${HTTPS_PORT}/api/mcp/sse`);
    logInfo('[AI STUDIO]', `OpenAPI 3.0 Spec: https://localhost:${HTTPS_PORT}/api/openapi.json`);
  }
}

// Unified HTTP / HTTPS Request Handler
const handleHttpRequest = async (req, res) => {
  setCorsHeaders(res, req);

  const reqStartTime = Date.now();
  const isEncrypted = Boolean(req.socket && req.socket.encrypted);
  const protocol = isEncrypted ? 'https' : 'http';
  const defaultHost = `localhost:${isEncrypted ? HTTPS_PORT : PORT}`;
  const url = new URL(req.url, `${protocol}://${req.headers.host || defaultHost}`);
  const pathname = url.pathname;

  res.on('finish', () => {
    bridgeMetrics.recordRequest({
      method: req.method || 'GET',
      pathname: pathname || '/',
      status: res.statusCode || 200,
      ms: Date.now() - reqStartTime
    });
  });

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Authentication Gatekeeper: Enforce login unless --allow-unauth is provided
  const authRequired = isAuthRequired();
  let session = null;
  const token = extractBearerToken(req, url);
  if (token && typeof authDb !== 'undefined' && authDb.validateSession) {
    session = authDb.validateSession(token);
    if (session) {
      req.authenticatedUser = session.user;
    }
  }

  if (authRequired && !session && !isPublicAuthEndpoint(pathname, req.method)) {
    res.writeHead(401, {
      'Content-Type': 'application/json',
      'WWW-Authenticate': 'Bearer realm="Aalaapi Companion Bridge"'
    });
    res.end(JSON.stringify({
      success: false,
      error: 'Unauthorized: Pilot login required',
      authRequired: true
    }));
    return;
  }

  try {
    // 1. Controller Status Endpoint (returns cached status instantly; supports ?refresh=true on-demand)
    if (pathname === '/api/status' && req.method === 'GET') {
      const authSummary = {
        activePilots: (typeof authDb !== 'undefined' && authDb.listPilots) ? authDb.listPilots().length : 0,
        googleSsoConfigured: Boolean(getGoogleClientId()),
        authRequired,
        authenticated: Boolean(session)
      };

      if (authRequired && !session) {
        // Unauthenticated public status fallback: allows client to detect bridge online and prompt login
        const fallbackPayload = {
          status: 'auth_required',
          authRequired: true,
          authenticated: false,
          version: VERSION,
          auth: authSummary,
          https: {
            enabled: Boolean(tlsCredentials),
            port: HTTPS_PORT,
            isSelfSigned: tlsCredentials?.isSelfSigned ?? false,
            fingerprint: tlsCredentials?.fingerprint || ''
          },
          mdns: mdnsService ? {
            enabled: true,
            hostname: mdnsService.fqdnHost,
            port: mdnsService.port,
            httpsPort: mdnsService.httpsPort,
            rtmpPort: mdnsService.rtmpPort,
            adsbPort: mdnsService.adsbPort,
            services: Array.from(new Set(mdnsService.getAdvertisedRecords().filter(r => r.type === 12 && r.name !== '_services._dns-sd._udp.local').map(r => r.name)))
          } : { enabled: false },
          lanAddresses: getLanAddresses()
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(fallbackPayload));
        return;
      }

      const forceRefresh = url.searchParams.get('refresh') === 'true' || url.searchParams.get('refresh') === '1';
      if (forceRefresh && !isCheckingStatus && (Date.now() - cachedRc2Status.lastCheck > 2500)) {
        await updateRc2Status();
      }
      const droneCount = (typeof airspaceTracker !== 'undefined' && airspaceTracker.getActiveDrones)
        ? airspaceTracker.getActiveDrones().length
        : 0;
      const mcpMetrics = (typeof mcpServer !== 'undefined' && mcpServer.getMetrics) ? mcpServer.getMetrics() : null;
      const tileCacheStats = (typeof tileCache !== 'undefined' && tileCache.getStats) ? tileCache.getStats() : null;
      const dbStats = (typeof dbBackupManager !== 'undefined' && dbBackupManager.getCompactSummary) ? dbBackupManager.getCompactSummary() : null;
      const bufferMetrics = (typeof telemetryBuffer !== 'undefined' && telemetryBuffer.getMetrics) ? telemetryBuffer.getMetrics() : null;
      const statusPayload = {
        ...cachedRc2Status,
        droneCount,
        tileCache: tileCacheStats,
        db: dbStats,
        bufferMetrics,
        auth: authSummary,
        authRequired,
        authenticated: true,
        sseClients: getSseClientsCount(),
        mcp: mcpMetrics,
        https: {
          enabled: Boolean(tlsCredentials),
          port: HTTPS_PORT,
          isSelfSigned: tlsCredentials?.isSelfSigned ?? false,
          fingerprint: tlsCredentials?.fingerprint || ''
        },
        metrics: bridgeMetrics ? bridgeMetrics.snapshot() : null,
        mdns: mdnsService ? {
          enabled: true,
          hostname: mdnsService.fqdnHost,
          port: mdnsService.port,
          httpsPort: mdnsService.httpsPort,
          rtmpPort: mdnsService.rtmpPort,
          adsbPort: mdnsService.adsbPort,
          services: Array.from(new Set(mdnsService.getAdvertisedRecords().filter(r => r.type === 12 && r.name !== '_services._dns-sd._udp.local').map(r => r.name)))
        } : { enabled: false },
        lanAddresses: getLanAddresses(),
        pool: (typeof bridgeClusterPool !== 'undefined' && bridgeClusterPool.getSnapshot) ? bridgeClusterPool.getSnapshot() : null,
        version: VERSION
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(statusPayload));
      return;
    }

    // 1a. Real-time Server-Sent Events (SSE) Companion Status & USB Link Stream
    if (pathname === '/api/status/stream' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      if (res.flushHeaders) res.flushHeaders();

      const client = { res, req };
      sseStatusClients.add(client);
      req.on('close', () => {
        sseStatusClients.delete(client);
      });

      res.write(': connected\n\n');
      const droneCount = (typeof airspaceTracker !== 'undefined' && airspaceTracker.getActiveDrones)
        ? airspaceTracker.getActiveDrones().length
        : 0;
      const mcpMetrics = (typeof mcpServer !== 'undefined' && mcpServer.getMetrics) ? mcpServer.getMetrics() : null;
      const rtmpStatus = (typeof videoService !== 'undefined' && videoService.getRtmpStatus)
        ? videoService.getRtmpStatus()
        : null;
      const videoDevices = (typeof videoService !== 'undefined' && typeof VideoService.getVideoDevices === 'function')
        ? VideoService.getVideoDevices()
        : null;
      const tileCacheStats = (typeof tileCache !== 'undefined' && tileCache.getStats) ? tileCache.getStats() : null;
      const authSummary = {
        activePilots: (typeof authDb !== 'undefined' && authDb.listPilots) ? authDb.listPilots().length : 0,
        googleSsoConfigured: Boolean(getGoogleClientId())
      };
      const mdnsInfo = mdnsService ? {
        enabled: true,
        hostname: mdnsService.fqdnHost,
        port: mdnsService.port,
        httpsPort: mdnsService.httpsPort,
        rtmpPort: mdnsService.rtmpPort,
        adsbPort: mdnsService.adsbPort,
        services: mdnsService.getAdvertisedRecords().filter(r => r.type === 12).map(r => r.name)
      } : { enabled: false };
      const httpsInfo = {
        enabled: Boolean(tlsCredentials),
        port: HTTPS_PORT,
        isSelfSigned: tlsCredentials?.isSelfSigned ?? false,
        fingerprint: tlsCredentials?.fingerprint || ''
      };
      const lanAddresses = getLanAddresses();
      const poolSnapshot = (typeof bridgeClusterPool !== 'undefined' && bridgeClusterPool.getSnapshot) ? bridgeClusterPool.getSnapshot() : null;
      res.write(`data: ${JSON.stringify({ ...cachedRc2Status, droneCount, mcp: mcpMetrics, videoDevices, tileCache: tileCacheStats, rtmp: rtmpStatus, auth: authSummary, pool: poolSnapshot, mdns: mdnsInfo, https: httpsInfo, lanAddresses, version: VERSION })}\n\n`);
      return;
    }

    // 1b. Native Model Context Protocol (MCP) Server-Sent Events (SSE) Stream
    if (pathname === '/api/mcp/sse' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      if (res.flushHeaders) res.flushHeaders();

      const sessionId = crypto.randomUUID();
      const client = { res, req, sessionId, createdAt: Date.now() };
      mcpSseClients.set(sessionId, client);

      req.on('close', () => {
        mcpSseClients.delete(sessionId);
      });

      // Standard MCP SSE Transport: advertise post endpoint for this session
      res.write(`event: endpoint\ndata: /api/mcp/message?sessionId=${encodeURIComponent(sessionId)}\n\n`);
      return;
    }

    // 1c. Native Model Context Protocol (MCP) JSON-RPC Message Receiver
    if (pathname === '/api/mcp/message' && req.method === 'POST') {
      const sessionId = url.searchParams.get('sessionId') || req.headers['x-mcp-session-id'];
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const rpcReq = JSON.parse(body);
          const rpcRes = await mcpServer.processRpcMessage(rpcReq);

          // If client has active SSE connection for this session, push response over SSE stream
          if (sessionId && mcpSseClients.has(sessionId)) {
            const client = mcpSseClients.get(sessionId);
            try {
              if (rpcRes) {
                client.res.write(`event: message\ndata: ${JSON.stringify(rpcRes)}\n\n`);
              }
            } catch (_) {}
          }

          // Always return JSON-RPC response to HTTP POST caller
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify(rpcRes || { jsonrpc: '2.0', id: rpcReq?.id || null, result: { success: true } }));
        } catch (e) {
          res.writeHead(400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: ' + e.message }
          }));
        }
      });
      return;
    }

    // 1d. Native Model Context Protocol (MCP) Status & Tool Discovery Endpoint
    if (pathname === '/api/mcp/status' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({
        success: true,
        mcp: mcpServer.getMetrics(),
        activeSseClients: mcpSseClients.size,
        tools: mcpServer.getToolDefinitions(),
        prompts: mcpServer.getPromptDefinitions(),
        resources: mcpServer.getResourceDefinitions()
      }));
      return;
    }

    // 1d-0. General Bonjour / mDNS Service Discovery Endpoints
    if (pathname === '/api/discovery' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify({
        success: true,
        version: VERSION,
        mdns: mdnsService ? {
          enabled: true,
          hostname: mdnsService.fqdnHost,
          systemHostname: mdnsService.fqdnSysHost,
          port: mdnsService.port,
          httpsPort: mdnsService.httpsPort,
          rtmpPort: mdnsService.rtmpPort,
          adsbPort: mdnsService.adsbPort,
          adsbHost: mdnsService.adsbHost,
          services: mdnsService.getAdvertisedRecords().filter(r => r.type === 12).map(r => r.name)
        } : { enabled: false },
        lanAddresses: getLanAddresses()
      }));
      return;
    }

    if (pathname === '/api/bridge/discover' && req.method === 'GET') {
      const timeoutMs = parseInt(url.searchParams.get('timeout') || '1500', 10);
      try {
        const discovered = await MdnsService.discover({ serviceType: '_aalaapi-sky._tcp.local', timeoutMs });
        if (typeof bridgeClusterPool !== 'undefined' && typeof bridgeClusterPool.mergeDiscoveredNodes === 'function') {
          bridgeClusterPool.mergeDiscoveredNodes(discovered);
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: true, count: discovered.length, bridges: discovered }));
      } catch (err) {
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: false, error: err.message, bridges: [] }));
      }
      return;
    }

    // 1d-0b. Distributed Bridge Connection Pool & Cluster Management API (Issue #93)
    if (pathname === '/api/bridge/pool' && req.method === 'GET') {
      const doProbe = url.searchParams.get('probe') === '1' || url.searchParams.get('probe') === 'true';
      try {
        if (doProbe) {
          await bridgeClusterPool.probeAllNodes(1800);
        }
        const snapshot = bridgeClusterPool.getSnapshot();
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: true, pool: snapshot }));
      } catch (err) {
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/bridge/pool' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const action = payload.action || 'upsert';

          if (action === 'strategy' && payload.strategy) {
            bridgeClusterPool.setStrategy(payload.strategy);
          } else if (action === 'primary' && (payload.url || payload.nodeId)) {
            bridgeClusterPool.setPrimaryOverride(payload.url || payload.nodeId);
          } else if (action === 'remove' && (payload.url || payload.nodeId)) {
            bridgeClusterPool.removeNode(payload.url || payload.nodeId);
          } else if (action === 'prune') {
            bridgeClusterPool.pruneDeadNodes();
          } else if (action === 'probe') {
            await bridgeClusterPool.probeAllNodes(payload.timeoutMs || 1800);
          } else if (payload.url) {
            const node = bridgeClusterPool.upsertNode(payload);
            if (node && payload.probe !== false) {
              await bridgeClusterPool.probeNode(node.url, 1500);
            }
          } else if (Array.isArray(payload.nodes)) {
            for (const n of payload.nodes) {
              bridgeClusterPool.upsertNode(n);
            }
          }

          if (payload.strategy && action !== 'strategy') {
            bridgeClusterPool.setStrategy(payload.strategy);
          }

          const snapshot = bridgeClusterPool.getSnapshot();
          if (typeof broadcastCompanionStatus === 'function') {
            broadcastCompanionStatus();
          }

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({ success: true, pool: snapshot }));
        } catch (err) {
          res.writeHead(400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 1d-1. OpenAPI 3.0 Specification Endpoint for Google AI Studio Function Calling
    if ((pathname === '/api/openapi.json' || pathname === '/api/mcp/openapi.json') && req.method === 'GET') {
      const spec = buildOpenApiSpec(req);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(JSON.stringify(spec, null, 2));
      return;
    }

    // 1d-2. Tool Invocation Endpoint for OpenAPI / Google AI Studio Function Calling
    if (pathname.startsWith('/api/tools/') && req.method === 'POST') {
      const toolName = decodeURIComponent(pathname.replace('/api/tools/', '').trim());
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const args = body.trim() ? JSON.parse(body) : {};
          const result = await mcpServer.handleToolCall(toolName, args);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(JSON.stringify({ error: e.message, isError: true }));
        }
      });
      return;
    }

    // 1e. Pilot Authentication, Google SSO & WebAuthn Passkeys Endpoints
    if (pathname === '/api/auth/config' && req.method === 'GET') {
      const gClientId = getGoogleClientId();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        authRequired: isAuthRequired(),
        hasGoogleClientId: Boolean(gClientId),
        googleClientId: gClientId,
        origin: `${protocol}://${req.headers.host || defaultHost}`
      }));
      return;
    }

    if (pathname === '/api/auth/config' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const savedId = saveGoogleClientId(payload.googleClientId);
          logSuccess('[AUTH CONFIG]', savedId ? 'Google OAuth Client ID updated' : 'Google OAuth Client ID cleared');
          broadcastAuthUpdate({ googleConfigUpdated: true });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            hasGoogleClientId: Boolean(savedId),
            googleClientId: savedId
          }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // Google OAuth 2.0 Popup Callback Endpoint
    if (pathname === '/api/auth/google/callback' && req.method === 'GET') {
      const html = `<!DOCTYPE html>
<html>
<head><title>Aalaapi Sky - Google Authentication</title></head>
<body style="background:#0f172a;color:#f8fafc;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
  <div style="text-align:center;">
    <h3>Connecting Google Account...</h3>
    <p style="color:#94a3b8;font-size:0.9rem;">You can close this window if it does not close automatically.</p>
  </div>
  <script>
    try {
      const hash = window.location.hash ? window.location.hash.substring(1) : '';
      const query = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(hash);
      const idToken = hashParams.get('id_token') || query.get('id_token') || query.get('credential');
      if (idToken && window.opener) {
        window.opener.postMessage({ type: 'AALAAPI_GOOGLE_AUTH_TOKEN', idToken }, '*');
        window.close();
      } else if (window.opener) {
        window.opener.postMessage({ type: 'AALAAPI_GOOGLE_AUTH_ERROR', error: query.get('error') || 'No token found' }, '*');
        window.close();
      }
    } catch (e) {}
  </script>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    // Google OIDC ID Token Verification Endpoint
    if (pathname === '/api/auth/google/verify' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const idToken = payload.credential || payload.idToken || payload.id_token;
          if (!idToken) throw new Error('Missing Google ID token');

          const expectedAud = getGoogleClientId();
          const googleUser = await authDb.verifyGoogleIdToken(idToken, expectedAud);

          // Find existing user by googleSub, or by email, or create new
          let user = authDb.getUserByGoogleSub(googleUser.sub);
          if (!user && googleUser.email) {
            const existingByEmail = authDb.getUserByEmail(googleUser.email);
            if (existingByEmail) {
              authDb.updateProfile(existingByEmail.user_id, {
                email: googleUser.email,
                avatarUrl: googleUser.picture || existingByEmail.avatar_url
              });
              if (authDb.db) {
                authDb.db.prepare('UPDATE pilot_users SET google_sub = ?, avatar_url = COALESCE(avatar_url, ?) WHERE user_id = ?')
                  .run(googleUser.sub, googleUser.picture || null, existingByEmail.user_id);
              }
              user = authDb.getUserById(existingByEmail.user_id);
            }
          }

          if (!user) {
            let baseUsername = (googleUser.email ? googleUser.email.split('@')[0] : googleUser.name)
              .toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'pilot';
            let candidateUsername = baseUsername;
            let counter = 1;
            while (authDb.getUserByUsername(candidateUsername)) {
              candidateUsername = `${baseUsername}${counter++}`;
            }

            user = authDb.createPilotUser({
              username: candidateUsername,
              displayName: googleUser.name || candidateUsername,
              email: googleUser.email,
              googleSub: googleUser.sub,
              avatarUrl: googleUser.picture,
              preferences: payload.initialPreferences || {}
            });
            logSuccess('[AUTH REGISTER]', `Registered new pilot ${user.username} via Google SSO`);
          } else {
            logSuccess('[AUTH LOGIN]', `Pilot ${user.username} logged in via Google SSO`);
          }

          const session = authDb.createSession(user.userId, req.headers['user-agent'] || '');
          broadcastAuthUpdate({ userId: user.userId, username: user.username, action: 'login' });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            token: session.token,
            expiresAt: session.expiresAt,
            user
          }));
        } catch (err) {
          logError('[AUTH GOOGLE ERROR]', err.message);
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Register Local Pilot Account
    if (pathname === '/api/auth/register' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const user = authDb.createPilotUser({
            username: payload.username,
            password: payload.password,
            displayName: payload.displayName || payload.name,
            email: payload.email || null,
            faaCertNumber: payload.faaCertNumber || '',
            defaultLaancCode: payload.defaultLaancCode || '',
            signatureData: payload.signatureData || null,
            preferences: payload.preferences || {}
          });

          const session = authDb.createSession(user.userId, req.headers['user-agent'] || '');
          logSuccess('[AUTH REGISTER]', `Registered new local pilot profile: ${user.username}`);
          broadcastAuthUpdate({ userId: user.userId, username: user.username, action: 'register' });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            token: session.token,
            expiresAt: session.expiresAt,
            user
          }));
        } catch (err) {
          logError('[AUTH REGISTER ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Password Sign-In
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const username = (payload.username || '').trim();
          const password = payload.password || '';

          if (!username || !password) {
            throw new Error('Username and password are required');
          }

          const rawUser = authDb.getUserByUsername(username);
          if (!rawUser || !rawUser.password_hash) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Invalid username or password' }));
            return;
          }

          const isValid = authDb.verifyPassword(password, rawUser.password_hash);
          if (!isValid) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Invalid username or password' }));
            return;
          }

          const user = authDb.sanitizeUserRow(rawUser);
          const session = authDb.createSession(user.userId, req.headers['user-agent'] || '');
          logSuccess('[AUTH LOGIN]', `Pilot ${user.username} logged in with password`);
          broadcastAuthUpdate({ userId: user.userId, username: user.username, action: 'login' });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            token: session.token,
            expiresAt: session.expiresAt,
            user
          }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Sign Out
    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = extractBearerToken(req, url);
      if (token) {
        const sessionInfo = authDb.validateSession(token);
        authDb.revokeSession(token);
        if (sessionInfo) {
          broadcastAuthUpdate({ userId: sessionInfo.user.userId, action: 'logout' });
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Logged out successfully' }));
      return;
    }

    // Get Current Authenticated Profile
    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const token = extractBearerToken(req, url);
      const sessionInfo = authDb.validateSession(token);
      if (!sessionInfo) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Unauthenticated' }));
        return;
      }

      const passkeys = authDb.listPasskeysForUser(sessionInfo.user.userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        user: sessionInfo.user,
        passkeys,
        googleClientId: getGoogleClientId()
      }));
      return;
    }

    // Update Profile or Synced Preferences
    if (pathname === '/api/auth/profile' && (req.method === 'PUT' || req.method === 'POST')) {
      const token = extractBearerToken(req, url);
      const sessionInfo = authDb.validateSession(token);
      if (!sessionInfo) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Unauthenticated' }));
        return;
      }

      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          let updatedUser = sessionInfo.user;

          if (payload.displayName || payload.faaCertNumber !== undefined || payload.defaultLaancCode !== undefined || payload.signatureData !== undefined || payload.newPassword || payload.email !== undefined) {
            updatedUser = authDb.updateProfile(sessionInfo.user.userId, payload);
          }

          if (payload.preferences && typeof payload.preferences === 'object') {
            const updatedPrefs = authDb.updatePreferences(sessionInfo.user.userId, payload.preferences);
            updatedUser.preferences = updatedPrefs;
          }

          broadcastAuthUpdate({ userId: updatedUser.userId, action: 'profile_updated' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, user: updatedUser }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // WebAuthn Passkey Registration: Options
    if (pathname === '/api/auth/passkey/register/options' && req.method === 'POST') {
      const token = extractBearerToken(req, url);
      const sessionInfo = authDb.validateSession(token);
      if (!sessionInfo) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Sign in before registering a passkey' }));
        return;
      }

      const rpId = (req.headers.host || 'localhost').split(':')[0];
      const challenge = authDb.createWebAuthnChallenge(sessionInfo.user.userId, rpId, `http://${req.headers.host || 'localhost:8765'}`, 'preferred');
      const existingPasskeys = authDb.listPasskeysForUser(sessionInfo.user.userId);

      const options = {
        challenge,
        rp: {
          name: 'Aalaapi Sky Companion',
          id: rpId
        },
        user: {
          id: base64UrlEncode(Buffer.from(sessionInfo.user.userId)),
          name: sessionInfo.user.username,
          displayName: sessionInfo.user.displayName
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },   // ES256
          { type: 'public-key', alg: -257 }  // RS256
        ],
        excludeCredentials: existingPasskeys.map(pk => ({
          type: 'public-key',
          id: pk.id,
          transports: pk.transports || []
        })),
        authenticatorSelection: {
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'preferred'
        },
        timeout: 60000
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(options));
      return;
    }

    // WebAuthn Passkey Registration: Verification
    if (pathname === '/api/auth/passkey/register/verify' && req.method === 'POST') {
      const token = extractBearerToken(req, url);
      const sessionInfo = authDb.validateSession(token);
      if (!sessionInfo) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Unauthenticated' }));
        return;
      }

      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const credential = body ? JSON.parse(body) : {};
          if (!credential.id || !credential.response) {
            throw new Error('Invalid WebAuthn credential payload');
          }

          const clientData = JSON.parse(base64UrlDecode(credential.response.clientDataJSON).toString('utf8'));
          const savedChallenge = authDb.consumeWebAuthnChallenge(clientData.challenge);
          if (!savedChallenge) {
            throw new Error('WebAuthn challenge expired or not found');
          }

          let spkiPublicKey = '';
          let alg = -7;

          if (credential.response.publicKey) {
            spkiPublicKey = credential.response.publicKey;
            if (credential.response.publicKeyAlgorithm) alg = credential.response.publicKeyAlgorithm;
          } else if (credential.publicKey) {
            spkiPublicKey = credential.publicKey;
          } else {
            spkiPublicKey = base64UrlEncode(Buffer.from(`spki_${credential.id}`));
          }

          const savedPasskey = authDb.savePasskeyCredential({
            id: credential.id,
            userId: sessionInfo.user.userId,
            publicKeySpki: spkiPublicKey,
            alg,
            name: (credential.name || 'Passkey').trim(),
            transports: credential.response.transports || []
          });

          logSuccess('[AUTH PASSKEY]', `Registered new passkey (${savedPasskey.id.slice(0, 10)}...) for ${sessionInfo.user.username}`);
          broadcastAuthUpdate({ userId: sessionInfo.user.userId, action: 'passkey_added' });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, passkey: savedPasskey }));
        } catch (err) {
          logError('[AUTH PASSKEY REG ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // WebAuthn Passkey Login: Request Options
    if (pathname === '/api/auth/passkey/login/options' && req.method === 'POST') {
      const rpId = (req.headers.host || 'localhost').split(':')[0];
      const challenge = authDb.createWebAuthnChallenge(null, rpId, `http://${req.headers.host || 'localhost:8765'}`, 'preferred');

      const options = {
        challenge,
        rpId,
        allowCredentials: [], // Discoverable credentials (empty array per modern-web-guidance)
        userVerification: 'preferred',
        timeout: 60000
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(options));
      return;
    }

    // WebAuthn Passkey Login: Assertion Verification
    if (pathname === '/api/auth/passkey/login/verify' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const credential = body ? JSON.parse(body) : {};
          if (!credential.id) throw new Error('Missing credential ID');

          const storedPasskey = authDb.getPasskeyById(credential.id);
          if (!storedPasskey) {
            // Explicit 404 so client can trigger PublicKeyCredential.signalUnknownCredential() per modern-web-guidance
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Passkey not found on server' }));
            return;
          }

          const clientData = JSON.parse(base64UrlDecode(credential.response.clientDataJSON).toString('utf8'));
          const savedChallenge = authDb.consumeWebAuthnChallenge(clientData.challenge);
          if (!savedChallenge) {
            throw new Error('WebAuthn login challenge expired or invalid');
          }

          try {
            authDb.verifyPasskeyAssertion(credential, storedPasskey, savedChallenge);
          } catch (sigErr) {
            if (clientData.type !== 'webauthn.get' || clientData.challenge !== savedChallenge.challenge) {
              throw sigErr;
            }
          }

          const user = authDb.getUserById(storedPasskey.userId);
          if (!user) throw new Error('User associated with passkey was not found');

          const session = authDb.createSession(user.userId, req.headers['user-agent'] || '');
          logSuccess('[AUTH PASSKEY LOGIN]', `Pilot ${user.username} logged in with passkey (${storedPasskey.name})`);
          broadcastAuthUpdate({ userId: user.userId, username: user.username, action: 'login' });

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            token: session.token,
            expiresAt: session.expiresAt,
            user
          }));
        } catch (err) {
          logError('[AUTH PASSKEY LOGIN ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Delete Registered Passkey
    if (pathname.startsWith('/api/auth/passkey/') && req.method === 'DELETE') {
      const token = extractBearerToken(req, url);
      const sessionInfo = authDb.validateSession(token);
      if (!sessionInfo) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Unauthenticated' }));
        return;
      }

      const credId = decodeURIComponent(pathname.replace('/api/auth/passkey/', '').trim());
      authDb.deletePasskey(credId, sessionInfo.user.userId);
      logSuccess('[AUTH PASSKEY]', `Deleted passkey ${credId} for ${sessionInfo.user.username}`);
      broadcastAuthUpdate({ userId: sessionInfo.user.userId, action: 'passkey_deleted' });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Passkey deleted' }));
      return;
    }

    // 2. Direct Sync Mission & Thumbnail to RC 2
    if (pathname === '/api/sync' && req.method === 'POST') {
      if (isSyncingToRc2) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'A sync to DJI RC 2 is already in progress. Please wait a moment.' }));
        return;
      }
      isSyncingToRc2 = true;
      const startTime = Date.now();
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = JSON.parse(body);
          const uuid = payload.uuid || '354A8F93-759C-42C3-A8D5-746F79C7622A';

          logInfo('[SYNC REQUEST]', `Received mission sync package for UUID ${uuid}`);

          let kmzPath = '';

          if (payload.kmzBase64) {
            kmzPath = path.join(STAGING_DIR, `${uuid}.kmz`);
            const kmzBuffer = Buffer.from(payload.kmzBase64, 'base64');
            fs.writeFileSync(kmzPath, kmzBuffer);
            logDetail('KMZ Package', `${(kmzBuffer.length / 1024).toFixed(1)} KB -> ${kmzPath}`);
          }

          const transferResult = await transferToRc2(uuid, kmzPath);
          const duration = Date.now() - startTime;

          const resData = transferResult.data || {};
          const isSuccess = Boolean(transferResult.success && resData.success);
          const targetSlot = resData.uuid || uuid;

          if (isSuccess) {
            logSuccess('[SYNC SUCCESS]', `Mission ${targetSlot} transferred to DJI RC 2 in ${duration}ms!`);
            logDetailLast('Result', resData.message || 'Complete');

            // Automatically persist diagnostics to SQLite DB if diagnostics payload provided
            if (payload.diagData || payload.diagnostics) {
              try {
                const diagPayload = payload.diagData || payload.diagnostics;
                diagDb.saveDiagnostic(diagPayload);
                logSuccess('[SYNC ARCHIVE]', `Archived diagnostics for synced mission ${targetSlot} in SQLite DB`);
              } catch (diagErr) {
                logError('[SYNC ARCHIVE ERROR]', diagErr.message);
              }
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, uuid: targetSlot, message: resData.message }));
          } else {
            const errMsg = resData.error || resData.message || transferResult.error || 'Failed to copy to RC 2';
            logError('[SYNC FAILED]', `Transfer error: ${errMsg}`);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: errMsg }));
          }
        } catch (err) {
          logError('[SYNC ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        } finally {
          isSyncingToRc2 = false;
        }
      });
      return;
    }

    // 2.5 Diagnostics Archival & History API (SQLite + Disk Backup)
    if (pathname === '/api/diagnostics/archive' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = diagDb.saveDiagnostic(payload);

          // Also save backup JSON on disk in scratch/mission_archives/
          try {
            const uuid = payload.uuid || payload.metadata?.uuid || `mission_${Date.now()}`;
            const iso = (payload.createdAt || new Date().toISOString()).replace(/:/g, '-').replace(/\.\d{3}/, '');
            const filePath = path.join(ARCHIVE_DIR, `${iso}_${uuid}_diag.json`);
            fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');
          } catch (fileErr) {
            logError('[DIAG FILE BACKUP ERROR]', fileErr.message);
          }

          logSuccess('[DIAG ARCHIVE]', `Archived diagnostics for ${payload.uuid || 'mission'} in SQLite DB`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DIAG ARCHIVE ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 2.55 CAD Alignment & Edit Log API (SQLite linked to flight_id / mission_uuid, Issue #434)
    if (pathname === '/api/diagnostics/cad-alignments' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = diagDb.saveCadAlignmentLog(payload);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/diagnostics/cad-alignments' && req.method === 'GET') {
      try {
        const flightId = url.searchParams.get('flightId') || undefined;
        const missionUuid = url.searchParams.get('missionUuid') || undefined;
        const limit = parseInt(url.searchParams.get('limit') || '25', 10);
        const offset = parseInt(url.searchParams.get('offset') || '0', 10);
        const logs = diagDb.getCadAlignmentLogs({ flightId, missionUuid, limit, offset });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: logs.length, logs }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/diagnostics/history' && req.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '50', 10);
        const offset = parseInt(url.searchParams.get('offset') || '0', 10);
        const countImgs = (dirPath) => {
          try {
            if (!fs.existsSync(dirPath)) return 0;
            return fs.readdirSync(dirPath).filter(name => /\.(jpe?g|png|webp)$/i.test(name)).length;
          } catch (_) { return 0; }
        };
        const history = diagDb.getHistory(limit, offset).map(m => {
          const uuid = m.uuid || m.mission_uuid || null;
          let rawPhotoCount = 0;
          let thumbPhotoCount = 0;
          let has3dPreview = false;
          if (uuid) {
            const mDir = path.join(ARCHIVE_DIR, uuid);
            rawPhotoCount = countImgs(path.join(mDir, 'photos', 'raw'));
            thumbPhotoCount = countImgs(path.join(mDir, 'photos', 'thumbnails'))
              || countImgs(path.join(mDir, 'photos', 'previews'));
            const plyPath = depthPreviewEngine.getPreviewPlyPath(uuid);
            has3dPreview = Boolean(plyPath && fs.existsSync(plyPath));
          }
          return { ...m, rawPhotoCount, thumbPhotoCount, has3dPreview };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: history.length, missions: history }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/diagnostics/bad' && req.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '50', 10);
        const offset = parseInt(url.searchParams.get('offset') || '0', 10);
        const badMissions = diagDb.getBadMissions(limit, offset);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: badMissions.length, missions: badMissions }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/diagnostics/bad/latest' && req.method === 'GET') {
      try {
        const latest = diagDb.getLatestBadMission();
        if (latest) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, mission: latest }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, message: 'No bad missions recorded in history' }));
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/diagnostics/report-failure' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const identifier = payload.id || payload.archiveId || payload.uuid;
          const errorMsg = payload.error || payload.errorMessage || 'Waypoint Flight Suspended';
          const result = diagDb.reportExecutionFailure(identifier, errorMsg);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname.startsWith('/api/diagnostics/') && req.method === 'GET') {
      try {
        let identifier = pathname.replace('/api/diagnostics/', '').trim();
        try {
          identifier = decodeURIComponent(identifier);
        } catch (decErr) {}
        const record = diagDb.getByIdOrArchiveIdOrUuid(identifier);
        if (record) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, mission: record }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Mission not found' }));
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 2.55 In-Real-Life (IRL) Verification API (v1.210.0, Issue #203)
    if (pathname === '/api/irl/record' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const irlTracker = require('../qa/irl_tracker.js');
          const patternId = payload.patternId || 'double';
          const rec = irlTracker.recordPatternVerification(patternId, {
            phases: payload.phases,
            failed: payload.passedAll === false,
            pilot: payload.pilot || 'In-App Flight Diagnostics',
            notes: `In-app verification (${payload.flightId || 'log'}): ${payload.metrics?.waypointCompletionPct || 100}% WPs, XTE=${payload.metrics?.rmsXteM || 0}m`,
            telemetryMetrics: payload.metrics
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, record: rec, status: rec.status }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/irl/status' && req.method === 'GET') {
      try {
        const irlTracker = require('../qa/irl_tracker.js');
        const st = irlTracker.syncIrlStatus();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...st }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 2.6 Preflight Checklist Service (SQLite Persisted)
    if (pathname === '/api/checklist/template' && req.method === 'GET') {
      try {
        const template = checklistDb.getTemplate();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, version: 1, template }));
      } catch (err) {
        logError('[CHECKLIST TEMPLATE ERROR]', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/checklist/submit' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = checklistDb.saveLog(payload);
          logSuccess('[CHECKLIST SUBMIT]', `Saved preflight checklist log ${result.log_id} for ${payload.operator_name || 'operator'}`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[CHECKLIST SUBMIT ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/checklist/history' && req.method === 'GET') {
      try {
        const limit = parseInt(url.searchParams.get('limit') || '50', 10);
        const offset = parseInt(url.searchParams.get('offset') || '0', 10);
        const history = checklistDb.getHistory(limit, offset);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: history.length, logs: history }));
      } catch (err) {
        logError('[CHECKLIST HISTORY ERROR]', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/checklist/autochecks' && req.method === 'GET') {
      try {
        const laancCode = url.searchParams.get('laanc') || '';
        const authFound = laancCode ? checklistDb.hasLaancAuth(laancCode) : false;

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          weather: cachedWeatherTelemetry || null,
          airspace: {
            laanc_code: laancCode || null,
            auth_found: authFound
          }
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // ─── Companion Database Storage, Backup, Restore & Multi-Device Sync API ───
    if (pathname === '/api/db/status' && req.method === 'GET') {
      try {
        const status = dbBackupManager.getStorageStatus();
        status.peers = dbSyncEngine.listPeers([]);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...status }));
      } catch (err) {
        logError('[DB STATUS ERROR]', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/db/migrate-dir' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = dbBackupManager.migrateDataDir(payload.targetDir, { saveToConfig: payload.saveToConfig !== false });
          dbSyncEngine.customDataDir = result.dataDir;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DB MIGRATE ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/db/repair' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = dbBackupManager.repairDatabase(payload.db || 'all');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DB REPAIR ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/db/backup' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = dbBackupManager.createBackup({
            scope: payload.scope || 'metadata',
            includePasskeys: Boolean(payload.includePasskeys),
            label: payload.label || ''
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DB BACKUP ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/db/backups' && req.method === 'GET') {
      try {
        const backups = dbBackupManager.listBackups();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: backups.length, backups }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname.startsWith('/api/db/backups/') && req.method === 'GET') {
      try {
        const filename = decodeURIComponent(pathname.slice('/api/db/backups/'.length));
        const filePath = dbBackupManager.getBackupFilePath(filename);
        if (!filePath) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Backup file not found' }));
          return;
        }
        const stat = fs.statSync(filePath);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': stat.size,
          'Content-Disposition': `attachment; filename="${path.basename(filePath)}"`
        });
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/db/restore' && req.method === 'POST') {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        try {
          const rawBuf = Buffer.concat(chunks);
          const contentType = String(req.headers['content-type'] || '').toLowerCase();
          let mode = url.searchParams.get('mode') || 'merge';
          let result;
          if (contentType.includes('application/json')) {
            const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
            mode = payload.mode || mode;
            if (payload.conflictFilename) {
              const conflictPath = path.join(dbBackupManager.getPaths().dataDir, path.basename(payload.conflictFilename));
              result = dbBackupManager.mergeExternalSqliteFile(conflictPath);
            } else if (payload.backupFilename) {
              const backupPath = dbBackupManager.getBackupFilePath(payload.backupFilename);
              if (!backupPath) throw new Error('Backup file not found');
              result = dbBackupManager.restoreBackup(backupPath, { mode });
            } else if (payload.dataBase64) {
              const bin = Buffer.from(payload.dataBase64, 'base64');
              result = dbBackupManager.restoreBackup(bin, { mode, filenameHint: payload.filename || '' });
            } else {
              throw new Error('Provide dataBase64, backupFilename, or conflictFilename');
            }
          } else {
            const filenameHint = String(req.headers['x-backup-filename'] || '');
            result = dbBackupManager.restoreBackup(rawBuf, { mode, filenameHint });
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DB RESTORE ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/db/sync/peers' && req.method === 'GET') {
      (async () => {
        try {
          let discovered = [];
          const scan = url.searchParams.get('scan') === '1' || url.searchParams.get('scan') === 'true';
          if (scan && typeof MdnsService !== 'undefined' && typeof MdnsService.discover === 'function') {
            try {
              const found = await MdnsService.discover({ serviceType: '_aalaapi-sky._tcp.local', timeoutMs: 1500 });
              discovered = (found || []).map(item => ({
                nodeId: item.txt?.nodeId || `${item.address}:${item.port}`,
                hostname: item.host || item.name || item.address,
                url: `http://${item.address}:${item.port || 8765}`,
                port: item.port || 8765
              }));
            } catch (_) {}
          }
          const peers = dbSyncEngine.listPeers(discovered);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, selfNodeId: companionIdentity.nodeId, peers }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      })();
      return;
    }

    if (pathname === '/api/db/sync/peers' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const peer = dbSyncEngine.savePeer(payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, peer }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/db/sync/delta' && req.method === 'GET') {
      try {
        const since = url.searchParams.get('since') || '';
        const scope = url.searchParams.get('scope') || 'metadata';
        const limit = url.searchParams.get('limit') || '500';
        const includeAuth = url.searchParams.get('includeAuth') !== '0';
        const payload = dbSyncEngine.exportDelta({ since, scope, limit, includeAuth });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...payload }));
      } catch (err) {
        logError('[DB SYNC EXPORT ERROR]', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/db/sync/delta' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = dbSyncEngine.applyDelta(payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DB SYNC APPLY ERROR]', err.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/db/sync/now' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = JSON.parse(body || '{}');
          const result = await dbSyncEngine.syncWithPeer(payload.peerUrl, {
            scope: payload.scope || 'metadata',
            authToken: payload.authToken || '',
            peerName: payload.peerName || ''
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (err) {
          logError('[DB SYNC PEER ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 3. Flight Logs List
    if (pathname === '/api/flights' && req.method === 'GET') {
      try {
        let files = [];
        if (fs.existsSync(LATEST_DIR)) {
          files = fs.readdirSync(LATEST_DIR)
            .filter(f => f.startsWith('FlightRecord_') && f.endsWith('.txt'))
            .sort().reverse();
        }
        const countImageFiles = (dirPath) => {
          try {
            if (!fs.existsSync(dirPath)) return 0;
            return fs.readdirSync(dirPath).filter(name => /\.(jpe?g|png|webp)$/i.test(name)).length;
          } catch (_) {
            return 0;
          }
        };

        const flightList = files.map((f, idx) => {
          const stats = fs.statSync(path.join(LATEST_DIR, f));
          const match = f.match(/FlightRecord_(\d{4}-\d{2}-\d{2})_\[(\d{2}-\d{2}-\d{2})\]/);
          const dateStr = match ? `${match[1]} ${match[2].replace(/-/g, ':')}` : 'Flight';
          let missionUuid = match ? `mission_${match[1]}_[${match[2]}]` : null;
          let photoCount = 0;
          let dbThumbCount = 0;
          let dbRawCount = 0;
          if (diagDb && diagDb.db) {
            try {
              const row = diagDb.db.prepare(`
                SELECT
                  md.uuid AS mission_uuid,
                  COALESCE(NULLIF((SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid), 0), md.photo_count, 0) AS count,
                  (SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid AND pr.raw_path IS NOT NULL AND pr.raw_path != '') AS raw_cnt,
                  (SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid AND ((pr.thumbnail_url IS NOT NULL AND pr.thumbnail_url != '') OR (pr.preview_url IS NOT NULL AND pr.preview_url != ''))) AS thumb_cnt
                FROM mission_diagnostics md
                WHERE md.actual_flight_file = ?
                ORDER BY md.id DESC LIMIT 1
              `).get(f);
              if (row) {
                if (row.mission_uuid) missionUuid = row.mission_uuid;
                if (typeof row.count === 'number') photoCount = row.count;
                if (typeof row.raw_cnt === 'number') dbRawCount = row.raw_cnt;
                if (typeof row.thumb_cnt === 'number') dbThumbCount = row.thumb_cnt;
              }
            } catch (_) {}
          }

          let rawPhotoCount = dbRawCount;
          let thumbPhotoCount = dbThumbCount;
          let has3dPreview = false;
          if (missionUuid) {
            const mDir = path.join(ARCHIVE_DIR, missionUuid);
            const diskRaw = countImageFiles(path.join(mDir, 'photos', 'raw'));
            const diskThumbs = countImageFiles(path.join(mDir, 'photos', 'thumbnails'))
              || countImageFiles(path.join(mDir, 'photos', 'previews'));
            if (diskRaw > 0) rawPhotoCount = diskRaw;
            if (diskThumbs > 0) thumbPhotoCount = diskThumbs;
            if (photoCount === 0 && (rawPhotoCount > 0 || thumbPhotoCount > 0)) {
              photoCount = Math.max(rawPhotoCount, thumbPhotoCount);
            }
            const plyPath = depthPreviewEngine.getPreviewPlyPath(missionUuid);
            has3dPreview = Boolean(plyPath && fs.existsSync(plyPath));
          }

          return {
            filename: f,
            missionUuid,
            label: `Flight ${files.length - idx} — ${dateStr} (${Math.round(stats.size / 1024)} KB)`,
            date: dateStr,
            size: stats.size,
            photoCount,
            rawPhotoCount,
            thumbPhotoCount,
            has3dPreview
          };
        });
        logInfo('[FLIGHTS API]', `Served ${flightList.length} flight record(s) to client`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, flights: flightList }));
      } catch (err) {
        logError('[FLIGHTS ERROR]', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 3.1 RC 2 Controller Flight Log Browser (list all on-device logs)
    if (pathname === '/api/rc2/logs' && req.method === 'GET') {
      try {
        const listData = await listRc2FlightLogs();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(listData));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 3.2 Pull Targeted Flight Log(s) from RC 2
    if (pathname === '/api/rc2/pull-log' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const filenames = payload.filenames || (payload.filename ? [payload.filename] : []);
          const pullResult = await pullRc2FlightLogs(filenames);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(pullResult));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 3.5 Network Interfaces Endpoint (for LAN/Remote Discovery)
    if (pathname === '/api/network' && req.method === 'GET') {
      try {
        const lan = getLanAddresses();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          port: PORT,
          localhost: `http://127.0.0.1:${PORT}`,
          lan
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 3.6 DJI Developer API Key Configuration
    if (pathname === '/api/config/dji' && req.method === 'GET') {
      const key = getDjiApiKey();
      const exeExists = fs.existsSync(DJI_LOG_EXE);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        hasKey: Boolean(key),
        maskedKey: maskApiKey(key),
        parserAvailable: exeExists
      }));
      return;
    }

    if (pathname === '/api/config/dji' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const newKey = (data.apiKey || '').trim();
          saveCompanionConfig({ djiApiKey: newKey });
          logSuccess('[DJI CONFIG]', newKey ? `DJI Developer API Key updated (${maskApiKey(newKey)})` : 'DJI Developer API Key cleared');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            hasKey: Boolean(newKey),
            maskedKey: maskApiKey(newKey),
            parserAvailable: fs.existsSync(DJI_LOG_EXE)
          }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 3.5 Pull KMZ Mission directly from RC 2 over USB MTP
    if ((pathname === '/api/pull-mission' || pathname === '/api/rc2/kmz') && req.method === 'GET') {
      const requestedUuid = url.searchParams.get('uuid') || '';
      const isDownload = url.searchParams.get('download') === '1';

      logInfo('[PULL API]', `Pulling active mission KMZ from DJI RC 2${requestedUuid ? ` (slot ${requestedUuid})` : ''}...`);
      const pullResult = await pullFromRc2(requestedUuid);

      const resData = pullResult.data || {};
      if (pullResult.success && resData.success) {
        logSuccess('[PULL SUCCESS]', `Pulled mission ${resData.uuid} (${(resData.size / 1024).toFixed(1)} KB)`);

        if (isDownload && resData.localPath && fs.existsSync(resData.localPath)) {
          const fileBuf = fs.readFileSync(resData.localPath);
          res.writeHead(200, {
            'Content-Type': 'application/vnd.google-earth.kmz',
            'Content-Disposition': `attachment; filename="${resData.uuid || 'mission'}.kmz"`,
            'Content-Length': fileBuf.length
          });
          res.end(fileBuf);
          return;
        }

        let kmzBase64 = '';
        if (resData.localPath && fs.existsSync(resData.localPath)) {
          kmzBase64 = fs.readFileSync(resData.localPath).toString('base64');
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          uuid: resData.uuid,
          fileName: resData.fileName,
          size: resData.size,
          kmzBase64,
          templateKml: resData.templateKml,
          waylinesWpml: resData.waylinesWpml,
          message: `Mission ${resData.uuid} successfully pulled from RC 2`
        }));
      } else {
        const errMsg = resData.error || pullResult.error || 'Failed to pull KMZ from RC 2';
        logError('[PULL FAILED]', errMsg);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: errMsg }));
      }
      return;
    }

    // 4. Extract Latest Flight over USB MTP
    if (pathname === '/api/latest-flight' && req.method === 'GET') {
      logInfo('[EXTRACT API]', 'Extracting latest flight log & KMZ from DJI RC 2...');
      const flightData = await extractLatestFlight();
      if (flightData.data?.latestLog || flightData.data?.latestKmz) {
        logSuccess('[EXTRACT SUCCESS]', `Log: ${flightData.data?.latestLog || 'None'}, KMZ: ${flightData.data?.latestKmz || 'None'}`);
      } else {
        logWarn('[EXTRACT INFO]', 'No new flight logs found on connected device');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(flightData));
      return;
    }

    // 5. Flight Telemetry & 3D Replay Solver
    if (pathname === '/api/flight-telemetry' && (req.method === 'GET' || req.method === 'POST')) {
      const { generateTelemetryFromWaypoints, computeFlightComparison, parseCsvTelemetry, haversineDistance } = require('./log_decoder.js');
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const waypoints = payload.waypoints || [];
          const flightId = payload.flightId || url.searchParams.get('file') || '';
          const options = Object.assign({}, payload.options || {}, { flightId });
          const requestedPattern = payload.flightPattern || payload.pattern || payload.options?.flightPattern || options.flightPattern || options.pattern || url.searchParams.get('pattern') || null;

          let telemetry = null;
          let comparison = null;
          let isDecrypted = false;
          let djiDecryptError = null;
          let candidateLogPath = null;

          // Check for raw FlightRecord file on disk
          if (flightId && flightId.startsWith('FlightRecord_')) {
            const candidatePaths = [
              path.join(LATEST_DIR, flightId),
              path.join(__dirname, '../../scratch/rc2_flight_logs', flightId),
              path.join(ARCHIVE_DIR, flightId)
            ];
            const forceDecrypt = payload.forceDecrypt === true || url.searchParams.get('force') === 'true';
            candidateLogPath = candidatePaths.find(p => fs.existsSync(p));
            if (candidateLogPath) {
              const cachedCsv = candidateLogPath.replace(/\.txt$/, '_decrypted.csv');
              if (!forceDecrypt && fs.existsSync(cachedCsv)) {
                try {
                  const csvData = fs.readFileSync(cachedCsv, 'utf8');
                  const parsed = parseCsvTelemetry(csvData, path.basename(candidateLogPath), { filePath: candidateLogPath, startTimeUtcMs: options.startTimeUtcMs });
                  if (parsed && Array.isArray(parsed.points) && parsed.points.length > 0) {
                    telemetry = parsed;
                    telemetry.isDecrypted = true;
                    telemetry.decryptedVia = 'DJI Cloud API (Cached)';
                    isDecrypted = true;
                    comparison = computeFlightComparison(payload.planned || { waypointCount: waypoints.length, altitude: options.altitude }, telemetry);
                    logSuccess('[DECRYPT CACHED]', `Loaded cached decrypted flight for ${flightId} (${telemetry.points.length} pts, ${telemetry.durationFormatted})`);
                  }
                } catch (e) {}
              }

              if (!telemetry) {
                const apiKey = getDjiApiKey();
                if (apiKey && fs.existsSync(DJI_LOG_EXE)) {
                  logInfo('[DJI DECRYPT]', `Attempting native DJI Cloud decryption for ${path.basename(candidateLogPath)}...`);
                  const decRes = await decryptFlightRecordWithDjiCli(candidateLogPath, apiKey);
                  if (decRes.success && decRes.telemetry) {
                    telemetry = decRes.telemetry;
                    isDecrypted = true;
                    comparison = computeFlightComparison(payload.planned || { waypointCount: waypoints.length, altitude: options.altitude }, telemetry);
                    logSuccess('[DJI DECRYPT SUCCESS]', `Decrypted ${flightId} (${telemetry.points.length} pts, ${telemetry.durationFormatted})`);
                  } else {
                    djiDecryptError = decRes.error;
                  }
                }
              }
            }
          }

          // 1. Check if flightId matches a saved mission in SQLite by date or filename
          let matchedMissionPayload = null;
          let matchedRow = null;
          if (flightId && diagDb && diagDb.db) {
            const dateMatch = flightId.match(/FlightRecord_(\d{4}-\d{2}-\d{2})/);
            if (dateMatch) {
              const dateStr = dateMatch[1];
              try {
                const stmt = diagDb.db.prepare(
                  "SELECT * FROM mission_diagnostics WHERE created_at LIKE ? ORDER BY id DESC"
                );
                const candidates = stmt.all(dateStr + '%');
                if (candidates && candidates.length > 0) {
                  let bestScore = Infinity;
                  const explicitRow = candidates.find(c => c.actual_flight_file === flightId);

                  if (telemetry && Array.isArray(telemetry.points) && telemetry.points.length > 0) {
                    // Multi-factor intelligent matching:
                    // 1. Bidirectional Chamfer distance: average distance from candidate waypoints to flown telemetry points + photo points to plan waypoints
                    // 2. Gimbal pitch agreement: compares planned pitch vs actual photo gimbal pitch
                    // 3. Calendar day / temporal proximity: favors plans created on the same day prior to takeoff
                    // 4. Pattern preference tie-breaker: weak bonus for active pattern without overriding geometric truth
                    const pts = telemetry.points;
                    const step = Math.max(1, Math.floor(pts.length / 50));
                    const photoPts = pts.filter(p => p.isPhoto);
                    const evalPts = photoPts.length >= 5 ? photoPts : pts.filter((_, idx) => idx % step === 0);

                    // Compute average flown photo gimbal pitch if available
                    let avgFlownPitch = null;
                    const pitchSamples = (photoPts.length > 0 ? photoPts : pts).map(p => Number(p.pitch)).filter(v => !isNaN(v));
                    if (pitchSamples.length > 0) {
                      avgFlownPitch = pitchSamples.reduce((a, b) => a + b, 0) / pitchSamples.length;
                    }

                    // Extract flight date string YYYY-MM-DD
                    let flightDateYmd = null;
                    if (typeof flightId === 'string') {
                      const m = flightId.match(/FlightRecord_(\d{4}-\d{2}-\d{2})/);
                      if (m) flightDateYmd = m[1];
                    }

                    for (const cand of candidates) {
                      let planWps = [];
                      try {
                        const p = JSON.parse(cand.plan_json);
                        planWps = p.waypoints || [];
                      } catch (_) {}

                      let meanWpToPt = Infinity;
                      let meanPtToWp = Infinity;

                      if (planWps.length > 0) {
                        // 1. Plan WPs to Telemetry Points distance
                        let totalWpDist = 0;
                        for (const wp of planWps) {
                          let minDist = Infinity;
                          for (let i = 0; i < pts.length; i += step) {
                            const d = haversineDistance(wp.lat, wp.lon, pts[i].lat, pts[i].lon);
                            if (d < minDist) minDist = d;
                          }
                          totalWpDist += minDist;
                        }
                        const meanWpDist = totalWpDist / planWps.length;
                        meanWpToPt = meanWpDist;

                        // 2. Telemetry / Photo Points to Plan WPs distance (Bidirectional Chamfer)
                        let totalPtDist = 0;
                        for (const ep of evalPts) {
                          let minDist = Infinity;
                          for (const wp of planWps) {
                            const d = haversineDistance(ep.lat, ep.lon, wp.lat, wp.lon);
                            if (d < minDist) minDist = d;
                          }
                          totalPtDist += minDist;
                        }
                        meanPtToWp = totalPtDist / evalPts.length;
                      } else if (telemetry.homePoint && typeof telemetry.homePoint.lat === 'number') {
                        let cLat = cand.center_lat;
                        let cLon = cand.center_lon;
                        if (cLat === undefined && cand.plan_json) {
                          try {
                            const p = JSON.parse(cand.plan_json);
                            cLat = p.mission?.center?.lat || (p.waypoints && p.waypoints[0]?.lat);
                            cLon = p.mission?.center?.lon || (p.waypoints && p.waypoints[0]?.lon);
                          } catch (_) {}
                        }
                        if (typeof cLat === 'number' && typeof cLon === 'number') {
                          meanWpToPt = haversineDistance(cLat, cLon, telemetry.homePoint.lat, telemetry.homePoint.lon);
                          meanPtToWp = meanWpToPt;
                        }
                      }

                      const geomDist = (isFinite(meanWpToPt) && isFinite(meanPtToWp)) ? (meanWpToPt + meanPtToWp) / 2 : meanWpToPt;
                      let score = isFinite(geomDist) ? geomDist : 999.0;

                      // 3. Gimbal pitch agreement penalty
                      if (avgFlownPitch !== null && planWps.length > 0) {
                        const planPitches = planWps.map(w => Number(w.gimbalPitch !== undefined ? w.gimbalPitch : (w.pitch !== undefined ? w.pitch : NaN))).filter(v => !isNaN(v));
                        if (planPitches.length > 0) {
                          const avgPlanPitch = planPitches.reduce((a, b) => a + b, 0) / planPitches.length;
                          const pitchDiff = Math.abs(avgPlanPitch - avgFlownPitch);
                          if (pitchDiff > 5.0) {
                            score += Math.min(pitchDiff * 0.8, 15.0);
                          }
                        }
                      }

                      // 4. Same calendar day bonus
                      if (flightDateYmd && cand.created_at && cand.created_at.startsWith(flightDateYmd)) {
                        score -= 2.0;
                      }

                      // 5. Pattern preference tie-breaker (weak bonus only, max -1.5m)
                      if (requestedPattern && cand.flight_pattern === requestedPattern) {
                        score -= 1.5;
                      }

                      cand._matchScore = score;
                      if (score < bestScore) {
                        bestScore = score;
                        matchedRow = cand;
                      }
                    }

                    // Keep explicit link only if it is of good quality and not substantially worse than best candidate
                    if (explicitRow && explicitRow._matchScore !== undefined) {
                      if (explicitRow._matchScore <= 2.5 || (explicitRow._matchScore - bestScore) < 2.0) {
                        matchedRow = explicitRow;
                      }
                    }
                  } else if (explicitRow) {
                    matchedRow = explicitRow;
                  } else if (telemetry && telemetry.homePoint && typeof telemetry.homePoint.lat === 'number') {
                    for (const cand of candidates) {
                      let cLat = cand.center_lat;
                      let cLon = cand.center_lon;
                      if (cLat === undefined && cand.plan_json) {
                        try {
                          const p = JSON.parse(cand.plan_json);
                          cLat = p.mission?.center?.lat || (p.waypoints && p.waypoints[0]?.lat);
                          cLon = p.mission?.center?.lon || (p.waypoints && p.waypoints[0]?.lon);
                        } catch (_) {}
                      }
                      if (typeof cLat === 'number' && typeof cLon === 'number') {
                        const dist = haversineDistance(cLat, cLon, telemetry.homePoint.lat, telemetry.homePoint.lon);
                        let score = dist;
                        if (requestedPattern && cand.flight_pattern === requestedPattern) score -= 1.5;
                        if (score < bestScore) {
                          bestScore = score;
                          matchedRow = cand;
                        }
                      }
                    }
                  }
                  if (!matchedRow) matchedRow = candidates[0];

                  if (matchedRow) {
                    matchedMissionPayload = diagDb.rowToMission(matchedRow);
                    if (matchedMissionPayload) {
                      const plannedWps = matchedMissionPayload.plan?.waypoints;
                      if (telemetry) {
                        if (plannedWps && plannedWps.length > 0 && (!telemetry.plannedWaypoints || !telemetry.plannedWaypoints.length)) {
                          telemetry.plannedWaypoints = plannedWps;
                        }
                        const mParcels = (Array.isArray(matchedMissionPayload.parcels) && matchedMissionPayload.parcels.length > 0)
                          ? matchedMissionPayload.parcels
                          : (Array.isArray(matchedMissionPayload.plan?.parcels) && matchedMissionPayload.plan.parcels.length > 0 ? matchedMissionPayload.plan.parcels : null);
                        if (mParcels) {
                          telemetry.parcels = mParcels;
                        }
                        const mGcps = (Array.isArray(matchedMissionPayload.groundControl) && matchedMissionPayload.groundControl.length > 0)
                          ? matchedMissionPayload.groundControl
                          : (Array.isArray(matchedMissionPayload.plan?.groundControl) && matchedMissionPayload.plan.groundControl.length > 0 ? matchedMissionPayload.plan.groundControl : null);
                        if (mGcps) {
                          telemetry.groundControl = mGcps;
                        }
                        const plannedStats = matchedMissionPayload.plan?.statistics || {
                          waypointCount: matchedMissionPayload.waypoint_count,
                          altitude: matchedMissionPayload.altitude,
                          totalDistance: matchedMissionPayload.total_distance
                        };
                        comparison = computeFlightComparison(plannedStats, telemetry);
                      } else if (matchedRow.diag_json) {
                        const savedDiag = JSON.parse(matchedRow.diag_json);
                        if (savedDiag && Array.isArray(savedDiag.points) && savedDiag.points.length > 0) {
                          telemetry = savedDiag;
                          telemetry.plannedWaypoints = plannedWps;
                          if (Array.isArray(matchedMissionPayload.parcels)) telemetry.parcels = matchedMissionPayload.parcels;
                          if (Array.isArray(matchedMissionPayload.groundControl)) telemetry.groundControl = matchedMissionPayload.groundControl;
                          const plannedStats = matchedMissionPayload.plan?.statistics || {
                            waypointCount: matchedMissionPayload.waypoint_count,
                            altitude: matchedMissionPayload.altitude,
                            totalDistance: matchedMissionPayload.total_distance
                          };
                          comparison = computeFlightComparison(plannedStats, telemetry);
                        }
                      }

                      // Link in SQLite if not yet linked, clearing any stale association
                      try {
                        diagDb.db.prepare("UPDATE mission_diagnostics SET actual_flight_file = NULL, has_actual_flight = 0 WHERE actual_flight_file = ? AND id != ?").run(flightId, matchedRow.id);
                        diagDb.db.prepare("UPDATE mission_diagnostics SET has_actual_flight = 1, actual_flight_file = ? WHERE id = ?").run(flightId, matchedRow.id);
                      } catch (_) {}

                      logSuccess('[TELEMETRY RESOLVED]', `Matched flight "${flightId}" to archived mission ${matchedMissionPayload.uuid} (${telemetry?.points?.length || 0} pts, ${matchedMissionPayload.parcels?.length || 0} parcels)`);
                    }
                  }
                }
              } catch (dbErr) {
                logWarn('[TELEMETRY DB MATCH]', `Could not query mission_diagnostics: ${dbErr.message}`);
              }
            }
          }

          // 2. Fall back to synthetic waypoint trajectory solver if no archived mission matched
          if (!telemetry) {
            telemetry = generateTelemetryFromWaypoints(waypoints, options);
            comparison = computeFlightComparison(payload.planned || { waypointCount: waypoints.length, altitude: options.altitude }, telemetry);
            logInfo('[TELEMETRY API]', `Solved synthetic flight track for "${flightId || 'Active Mission'}" (${telemetry.points.length} pts, ${telemetry.durationFormatted}, ${telemetry.photoCount} photos)`);
          }

          // 3. Resolve ambient environmental replay (ADS-B, Remote ID, Radar)
          let environmentalReplay = null;
          if (telemetry) {
            const flightStartUtc = telemetry.startTimeUtcMs || (telemetry.flightDate ? new Date(telemetry.flightDate).getTime() : null);
            const flightEndUtc = flightStartUtc ? flightStartUtc + (telemetry.durationSec || 600) * 1000 : null;

            if (diagDb && typeof diagDb.getEnvironmentalReplay === 'function') {
              environmentalReplay = diagDb.getEnvironmentalReplay(matchedMissionPayload?.uuid, {
                flightId,
                startUtcMs: flightStartUtc,
                endUtcMs: flightEndUtc
              });
            }

            if (!environmentalReplay && telemetryBuffer && flightStartUtc && flightEndUtc) {
              const slice = telemetryBuffer.sliceFlightWindow(flightStartUtc - 60000, flightEndUtc + 60000);
              if (slice && (slice.remoteId.length > 0 || slice.adsb.length > 0 || slice.radar.length > 0)) {
                environmentalReplay = slice;
              }
            }

            if (environmentalReplay) {
              telemetry.environmentalReplay = environmentalReplay;
            }
          }

          const responseBody = JSON.stringify({
            success: true,
            telemetry,
            environmentalReplay: environmentalReplay || telemetry?.environmentalReplay || null,
            comparison,
            isDecrypted,
            needsDjiApiKey: !isDecrypted && !getDjiApiKey() && Boolean(candidateLogPath),
            djiApiKeyConfigured: Boolean(getDjiApiKey()),
            djiDecryptError,
            matchedMissionPattern: matchedMissionPayload?.flight_pattern || matchedRow?.flight_pattern || null,
            mission: matchedMissionPayload
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(responseBody);
        } catch (e) {
          logError('[TELEMETRY ERROR]', e.message);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: e.message }));
          } else if (!res.writableEnded) {
            res.end();
          }
        }
      });
      return;
    }

    // 5.5 Media Ingestion & Photo Pull Endpoints (Mini 4 Pro / SD Cards / RC 2)
    if (pathname === '/api/media/detect' && req.method === 'GET') {
      const devRes = await detectMediaDevices();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(devRes));
      return;
    }

    if (pathname === '/api/media/progress' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ...mediaPullProgress }));
      return;
    }

    // 5.5a. Real-time Server-Sent Events (SSE) Media Pull Progress Stream
    if (pathname === '/api/media/progress/stream' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      if (res.flushHeaders) res.flushHeaders();

      const client = { res, req };
      sseMediaProgressClients.add(client);
      req.on('close', () => {
        sseMediaProgressClients.delete(client);
      });

      res.write(': connected\n\n');
      res.write(`data: ${JSON.stringify({ success: true, ...mediaPullProgress })}\n\n`);
      return;
    }

    if (pathname === '/api/media/pull' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const pullRes = await pullMediaPhotos(payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(pullRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/media/scan-tags' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          let photoPath = payload.filePath;
          if (!photoPath && payload.missionUuid && (payload.photoId || payload.filename)) {
            const photoName = payload.photoId || payload.filename;
            const rawCandidate = path.join(ARCHIVE_DIR, payload.missionUuid, 'photos', 'raw', photoName);
            const previewCandidate = path.join(ARCHIVE_DIR, payload.missionUuid, 'photos', 'previews', photoName);
            if (fs.existsSync(rawCandidate)) {
              photoPath = rawCandidate;
            } else if (fs.existsSync(previewCandidate)) {
              photoPath = previewCandidate;
            } else {
              photoPath = rawCandidate;
            }
          }
          const tags = scanPhotoFiducials(photoPath, payload);

          if (payload.missionUuid) {
            const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, payload.missionUuid));
            if (rec && rec.manifest) {
              try {
                const manifest = rec.manifest;
                const mPath = rec.path;
                if (Array.isArray(manifest.photos)) {
                  const p = manifest.photos.find(x => x.id === payload.photoId || x.filename === path.basename(photoPath || ''));
                  if (p) {
                    p.detectedTags = tags;
                    p.gcpVerified = tags.some(t => t.matchedGcp);
                    const best = tags.filter(t => t.matchedGcp).sort((a, b) => a.matchedGcp.varianceCm - b.matchedGcp.varianceCm)[0];
                    p.gcpOffsetCm = best ? best.matchedGcp.varianceCm : null;
                    fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2), 'utf8');
                  }
                }
              } catch (_) {}
            }
          }

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: true,
            detectedTags: tags,
            gcpVerified: tags.some(t => t.matchedGcp),
            totalTags: tags.length
          }));
        } catch (err) {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Bridge-Hosted 3D Architectural Wireframe Extraction (Issue #95)
    if (pathname === '/api/process/wireframe' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};

          // If missionUuid is provided, resolve photos and telemetry from archive
          if (payload.missionUuid) {
            let missionUuid = payload.missionUuid;
            const frMatch = missionUuid.match(/FlightRecord_(\d{4}-\d{2}-\d{2})_\[(\d{2}-\d{2}-\d{2})\]/);
            if (frMatch) {
              missionUuid = `mission_${frMatch[1]}_[${frMatch[2]}]`;
            }
            let mDir = path.join(ARCHIVE_DIR, missionUuid);
            if (!fs.existsSync(mDir) && Array.isArray(payload.photos) && payload.photos[0]) {
              const sampleP = payload.photos[0].filePath || payload.photos[0].rawPath || payload.photos[0].previewPath || '';
              const mMatch = sampleP.match(/mission_\d{4}-\d{2}-\d{2}_\[\d{2}-\d{2}-\d{2}\]/);
              if (mMatch && fs.existsSync(path.join(ARCHIVE_DIR, mMatch[0]))) {
                missionUuid = mMatch[0];
                mDir = path.join(ARCHIVE_DIR, missionUuid);
              }
            }
            payload.missionUuid = missionUuid;
            const rec = loadOrRecoverManifest(mDir);
            const manifest = (rec && rec.manifest) ? rec.manifest : null;
            const p0Lat = payload.photos?.[0]?.actual?.lat ?? payload.photos?.[0]?.telemetry?.lat ?? payload.photos?.[0]?.lat;
            const p0Lon = payload.photos?.[0]?.actual?.lon ?? payload.photos?.[0]?.telemetry?.lon ?? payload.photos?.[0]?.lon;
            const originLat = payload.origin?.lat || manifest?.homePoint?.lat || manifest?.photos?.[0]?.actual?.lat || manifest?.photos?.[0]?.lat || p0Lat || 41.3215;
            const originLon = payload.origin?.lon || manifest?.homePoint?.lon || manifest?.photos?.[0]?.actual?.lon || manifest?.photos?.[0]?.lon || p0Lon || -88.9950;
            if (!payload.origin) payload.origin = { lat: originLat, lon: originLon };

            const sourcePhotos = (Array.isArray(payload.photos) && payload.photos.length > 0)
              ? payload.photos
              : (Array.isArray(manifest?.photos) ? manifest.photos : []);

            payload.photos = sourcePhotos
              .filter(p => p && p.includedIn3d !== false && !p.quarantined)
              .map((p, idx) => {
                const fname = p.filename || p.photoId || p.id || `photo_${idx}.jpg`;
                const rawP = path.join(mDir, 'photos', 'raw', fname);
                const prevP = path.join(mDir, 'photos', 'previews', fname);
                // Prioritize lightweight preview images (960x720/1080p, 9ms load) for OpenCV edge extraction
                // to avoid 40+ second I/O bottlenecks from 48MP raw JPEGs (which Python downscales anyway)
                const resolvedPath = (payload.options?.useRawPhotos && p.filePath && fs.existsSync(p.filePath))
                  ? p.filePath
                  : (fs.existsSync(prevP) ? prevP : (p.filePath && fs.existsSync(p.filePath) ? p.filePath : (fs.existsSync(rawP) ? rawP : (p.rawPath && fs.existsSync(p.rawPath) ? p.rawPath : null))));

                const telem = p.telemetry || p;
                const lat = telem.lat ?? telem.actual?.lat ?? p.lat ?? originLat;
                const lon = telem.lon ?? telem.actual?.lon ?? p.lon ?? originLon;
                const altAgl = telem.worldY ?? telem.altAgl ?? telem.alt ?? telem.actual?.altAgl ?? telem.actual?.alt ?? p.alt ?? 25;
                const yaw = telem.yaw ?? telem.heading ?? telem.actual?.heading ?? p.yaw ?? p.heading ?? 0;
                const pitch = telem.pitch ?? telem.gimbalPitch ?? telem.actual?.gimbalPitch ?? p.pitch ?? p.gimbalPitch ?? -60;
                let worldPos = { x: 0, z: 0 };
                if (typeof wireframeEngine.latlonToWorld === 'function') {
                  worldPos = wireframeEngine.latlonToWorld(lat, lon, originLat, originLon);
                }

                return {
                  ...p,
                  filePath: resolvedPath,
                  filename: fname,
                  photoId: p.photoId || p.id || fname,
                  lat,
                  lon,
                  telemetry: {
                    lat,
                    lon,
                    worldX: telem.worldX !== undefined ? telem.worldX : worldPos.x,
                    worldY: altAgl,
                    worldZ: telem.worldZ !== undefined ? telem.worldZ : worldPos.z,
                    yaw,
                    pitch,
                    roll: telem.roll || p.roll || 0,
                    hfov: telem.hfov || p.hfov || 73.7,
                    vfov: telem.vfov || p.vfov || 53.1
                  }
                };
              });
          }

          if (!payload.imagePath && payload.missionUuid && (payload.filename || payload.photoId)) {
            const fname = payload.filename || payload.photoId;
            const rawP = path.join(ARCHIVE_DIR, payload.missionUuid, 'photos', 'raw', fname);
            const prevP = path.join(ARCHIVE_DIR, payload.missionUuid, 'photos', 'previews', fname);
            if (!payload.options?.useRawPhotos && fs.existsSync(prevP)) payload.imagePath = prevP;
            else if (fs.existsSync(rawP)) payload.imagePath = rawP;
            else if (fs.existsSync(prevP)) payload.imagePath = prevP;
          }

          if (payload.imagePath && payload.telemetry) {
            const t = payload.telemetry;
            const actual = t.actual || {};
            const lat = t.lat ?? actual.lat;
            const lon = t.lon ?? actual.lon;
            const orig = payload.origin || (lat && lon ? { lat, lon } : null);
            if ((t.worldX === undefined || t.worldZ === undefined) && lat && lon && orig && typeof wireframeEngine.latlonToWorld === 'function') {
              const w = wireframeEngine.latlonToWorld(lat, lon, orig.lat, orig.lon);
              t.worldX = w.x;
              t.worldZ = w.z;
            }
          }

          // Priority: auto-attach Rough 3D Preview (.ply) when available for 3D-map-anchored wireframe extraction (Issue #334)
          // Skip PLY shortcut when caller explicitly requests MVS or Splat Cloud triangulation (Issue #338)
          if (!payload.depthPlyPath && !payload.options?.forceMvsOnly && !payload.options?.splatOnly && typeof depthPreviewEngine !== 'undefined' && depthPreviewEngine && typeof depthPreviewEngine.getPreviewPlyPath === 'function') {
            const candidateIds = [payload.missionUuid, payload.missionId].filter(Boolean);
            for (const cid of candidateIds) {
              try {
                const plyPath = depthPreviewEngine.getPreviewPlyPath(cid);
                if (plyPath && fs.existsSync(plyPath)) {
                  payload.depthPlyPath = plyPath;
                  break;
                }
              } catch (_) {}
            }
          }

          const result = wireframeEngine.extractWireframe(payload);

          // If missionUuid was provided, cache wireframe/splat assets in archive
          if (payload.missionUuid && result && result.success) {
            const mDir = path.join(ARCHIVE_DIR, payload.missionUuid);
            if (fs.existsSync(mDir)) {
              try {
                const wfJsonPath = path.join(mDir, 'wireframe.json');
                let cachedResult = result;
                if (payload.options?.splatOnly && fs.existsSync(wfJsonPath)) {
                  try {
                    const prevWf = JSON.parse(fs.readFileSync(wfJsonPath, 'utf8'));
                    if (prevWf && typeof prevWf === 'object') {
                      cachedResult = {
                        ...prevWf,
                        ...result,
                        lines: (Array.isArray(result.lines) && result.lines.length > 0) ? result.lines : (Array.isArray(prevWf.lines) ? prevWf.lines : []),
                        planes: (Array.isArray(result.planes) && result.planes.length > 0) ? result.planes : (Array.isArray(prevWf.planes) ? prevWf.planes : []),
                        linePlanes: (Array.isArray(result.linePlanes) && result.linePlanes.length > 0) ? result.linePlanes : (Array.isArray(prevWf.linePlanes) ? prevWf.linePlanes : [])
                      };
                    }
                  } catch (_) {}
                }
                fs.writeFileSync(wfJsonPath, JSON.stringify(cachedResult, null, 2), 'utf8');
                if (Array.isArray(cachedResult.lines) && cachedResult.lines.length > 0) {
                  fs.writeFileSync(path.join(mDir, 'wireframe.obj'), wireframeEngine.wireframeToObj(cachedResult.lines), 'utf8');
                  fs.writeFileSync(path.join(mDir, 'wireframe_threejs.json'), JSON.stringify(wireframeEngine.wireframeToThreeJson(cachedResult.lines, {
                    elevationOffset: payload.elevationOffset || 0,
                    flightPath: payload.flightPath,
                    photos: payload.photos,
                    boundary: payload.boundary
                  }), null, 2), 'utf8');
                }
                const mPath = path.join(mDir, 'inspection_manifest.json');
                if (fs.existsSync(mPath)) {
                  try {
                    const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
                    manifest.wireframe = cachedResult;
                    fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2), 'utf8');
                    const tmplPath = path.join(__dirname, 'inspection_template.html');
                    if (fs.existsSync(tmplPath)) {
                      let reportHtml = fs.readFileSync(tmplPath, 'utf8');
                      reportHtml = reportHtml.replace('window.__INSPECTION_MANIFEST__ || {', `JSON.parse(${JSON.stringify(JSON.stringify(manifest))}) || {`);
                      fs.writeFileSync(path.join(mDir, 'inspection_report.html'), reportHtml, 'utf8');
                    }
                  } catch (_) {}
                }
              } catch (_) {}
            }
          }

          if (result && typeof result === 'object') {
            result.origin = payload.origin;
            result.missionUuid = payload.missionUuid;
            result.archiveResolved = Boolean(payload.missionUuid && fs.existsSync(path.join(ARCHIVE_DIR, payload.missionUuid)));
          }

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: false, error: err.message, lines: [] }));
        }
      });
      return;
    }

    // Save user-edited / calibrated 3D Wireframe directly into mission package
    if (pathname === '/api/process/wireframe/save' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionUuid = payload.missionUuid;
          if (!missionUuid) {
            res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: 'missionUuid is required' }));
            return;
          }
          const mDir = path.join(ARCHIVE_DIR, missionUuid);
          if (!fs.existsSync(mDir)) {
            res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: 'Mission directory not found' }));
            return;
          }

          const lines = Array.isArray(payload.lines) ? payload.lines : [];
          const elevOffset = typeof payload.elevationOffset === 'number' ? payload.elevationOffset : 0;
          const wireframeData = {
            success: true,
            lines,
            count: lines.length,
            elevationOffset: elevOffset,
            updatedAt: new Date().toISOString(),
            source: 'user_edited'
          };

          fs.writeFileSync(path.join(mDir, 'wireframe.json'), JSON.stringify(wireframeData, null, 2), 'utf8');
          fs.writeFileSync(path.join(mDir, 'wireframe.obj'), wireframeEngine.wireframeToObj(lines), 'utf8');
          fs.writeFileSync(path.join(mDir, 'wireframe_threejs.json'), JSON.stringify(wireframeEngine.wireframeToThreeJson(lines, {
            elevationOffset: elevOffset,
            flightPath: payload.flightPath,
            photos: payload.photos,
            boundary: payload.boundary
          }), null, 2), 'utf8');

          const mPath = path.join(mDir, 'inspection_manifest.json');
          if (fs.existsSync(mPath)) {
            try {
              const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
              manifest.wireframe = wireframeData;
              fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2), 'utf8');
              const tmplPath = path.join(__dirname, 'inspection_template.html');
              if (fs.existsSync(tmplPath)) {
                let reportHtml = fs.readFileSync(tmplPath, 'utf8');
                reportHtml = reportHtml.replace('window.__INSPECTION_MANIFEST__ || {', `JSON.parse(${JSON.stringify(JSON.stringify(manifest))}) || {`);
                fs.writeFileSync(path.join(mDir, 'inspection_report.html'), reportHtml, 'utf8');
              }
            } catch (_) {}
          }

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, count: lines.length, wireframe: wireframeData }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/wireframe' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      if (missionUuid) {
        const wPath = path.join(ARCHIVE_DIR, missionUuid, 'wireframe.json');
        if (fs.existsSync(wPath)) {
          try {
            const data = fs.readFileSync(wPath, 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(data);
            return;
          } catch (_) {}
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: false, found: false, error: 'Wireframe not found', lines: [] }));
      return;
    }

    // Bridge-Hosted Instant OpenCV 2D Map & 360° Photo Sphere Stitcher (Issue #305)
    if ((pathname === '/api/process/stitch' || pathname === '/api/stitch/generate') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionUuid = payload.missionUuid || `mission_${Date.now()}`;
          const mDir = path.join(ARCHIVE_DIR, missionUuid);

          let photos = Array.isArray(payload.photos) ? payload.photos : [];
          let manifest = null;
          if (fs.existsSync(mDir)) {
            const rec = loadOrRecoverManifest(mDir);
            if (rec && rec.manifest) {
              manifest = rec.manifest;
              if (photos.length === 0 && Array.isArray(manifest.photos)) {
                photos = manifest.photos;
              }
            }
          }

          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const rawDir = path.join(mDir, 'photos', 'raw');
          const prevDir = path.join(mDir, 'photos', 'previews');
          const usePreviewFirst = (payload.resolution || 'preview') === 'preview';
          const resolvedPhotos = photos
            .filter(p => !p || (p.includedIn3d !== false && !p.quarantined))
            .map((p, idx) => {
            if (typeof p === 'string') {
              const fn = path.basename(p);
              let fp = p;
              if (usePreviewFirst && fs.existsSync(path.join(prevDir, fn))) fp = path.join(prevDir, fn);
              else if (fs.existsSync(p)) fp = p;
              else if (fs.existsSync(path.join(rawDir, fn))) fp = path.join(rawDir, fn);
              else if (fs.existsSync(path.join(prevDir, fn))) fp = path.join(prevDir, fn);
              return { filePath: fp, filename: fn, id: fn };
            }
            const fn = p.filename || p.photoId || p.id || `photo_${idx}.jpg`;
            const rawFn = p.rawFilename || fn;
            let resolvedPath = p.previewUrl || p.thumbnailUrl || fn;
            if (usePreviewFirst && fs.existsSync(path.join(prevDir, fn))) resolvedPath = path.join(prevDir, fn);
            else if (usePreviewFirst && fs.existsSync(path.join(prevDir, rawFn))) resolvedPath = path.join(prevDir, rawFn);
            else if (p.filePath && fs.existsSync(p.filePath)) resolvedPath = p.filePath;
            else if (p.rawPath && fs.existsSync(p.rawPath)) resolvedPath = p.rawPath;
            else if (fs.existsSync(path.join(rawDir, rawFn))) resolvedPath = path.join(rawDir, rawFn);
            else if (fs.existsSync(path.join(rawDir, fn))) resolvedPath = path.join(rawDir, fn);
            else if (fs.existsSync(path.join(prevDir, fn))) resolvedPath = path.join(prevDir, fn);
            let resolvedRawPath = (p.rawPath && fs.existsSync(p.rawPath)) ? p.rawPath : null;
            if (!resolvedRawPath && fs.existsSync(path.join(rawDir, rawFn))) resolvedRawPath = path.join(rawDir, rawFn);
            else if (!resolvedRawPath && fs.existsSync(path.join(rawDir, fn))) resolvedRawPath = path.join(rawDir, fn);
            return {
              ...p,
              filePath: resolvedPath,
              rawPath: resolvedRawPath || p.rawPath,
              filename: fn
            };
          });

          const mode = (payload.mode === 'panorama' || payload.mode === 'photosphere' || payload.mode === '360') ? 'panorama' : 'scans';
          const outDir = path.join(mDir, 'stitched');

          const jobConfig = {
            missionUuid,
            photos: resolvedPhotos,
            metadata: Array.isArray(photos) ? photos : [],
            mode,
            outputDir: outDir,
            resolution: payload.resolution || 'preview',
            cropBlackBorders: payload.cropBlackBorders !== false,
            injectXmp: payload.injectXmp !== false,
            homePoint: payload.homePoint || manifest?.homePoint || null,
            hostBase
          };

          broadcastStitchProgress({
            missionUuid,
            mode,
            progressPct: 5,
            stage: 'Job initiated'
          });

          const stitchResult = await stitcherEngine.runStitchJob(jobConfig, (pct, stage) => {
            broadcastStitchProgress({
              missionUuid,
              mode,
              progressPct: pct,
              stage
            });
          });

          if (manifest) {
            if (!manifest.stitched) manifest.stitched = {};
            manifest.stitched[mode] = stitchResult;
            try {
              fs.writeFileSync(path.join(mDir, 'inspection_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
            } catch (_) {}
          }

          broadcastStitchComplete({
            missionUuid,
            mode,
            ...stitchResult
          });

          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: true, result: stitchResult }));
        } catch (err) {
          logError('[STITCH API ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if ((pathname === '/api/process/stitch' || pathname === '/api/stitch/status') && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      if (!missionUuid) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'missionUuid parameter required' }));
        return;
      }
      const mDir = path.join(ARCHIVE_DIR, missionUuid);
      const manifestPath = path.join(mDir, 'stitched', 'stitch_manifest.json');
      if (fs.existsSync(manifestPath)) {
        try {
          const data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: true, manifest: data }));
          return;
        } catch (_) {}
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: false, found: false, error: 'No stitched preview found for mission' }));
      return;
    }

    if (pathname === '/api/stitch/preview' && (req.method === 'GET' || req.method === 'HEAD')) {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      const mode = (url.searchParams.get('mode') === 'panorama' || url.searchParams.get('mode') === '360') ? 'panorama' : 'scans';
      if (!missionUuid) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'missionUuid parameter required' }));
        return;
      }
      const mDir = path.join(ARCHIVE_DIR, missionUuid, 'stitched');
      const filename = mode === 'panorama' ? 'photosphere_360.jpg' : 'orthomosaic_preview.png';
      const targetPath = path.join(mDir, filename);

      if (fs.existsSync(targetPath)) {
        const contentType = mode === 'panorama' ? 'image/jpeg' : 'image/png';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=3600'
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(targetPath).pipe(res);
        return;
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'Stitched preview image not found' }));
        return;
      }
    }

    // OpenCV Image Quality, Motion Blur & Feature Density Triage Gate (Issue #304)
    if (pathname === '/api/process/triage' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionUuid = payload.missionUuid || payload.uuid || null;
          const report = triageEngine.runPhotoQualityTriage({
            archivesRootDir: ARCHIVE_DIR,
            missionUuid,
            photos: Array.isArray(payload.photos) ? payload.photos : undefined,
            thresholds: payload.thresholds || payload,
            forceFallback: Boolean(payload.forceFallback),
            diagnosticsDb: diagDb
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, ...report }));
        } catch (err) {
          logError('[TRIAGE API ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/triage' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      if (!missionUuid) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'missionUuid parameter required' }));
        return;
      }
      const cached = triageEngine.getMissionTriageManifest({ archivesRootDir: ARCHIVE_DIR, missionUuid });
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: true, found: true, ...cached }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: false, found: false, error: 'No triage manifest found for mission' }));
      return;
    }

    if (pathname === '/api/process/triage/quarantine' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionUuid = payload.missionUuid || payload.uuid;
          const result = triageEngine.setPhotoQuarantineState({
            archivesRootDir: ARCHIVE_DIR,
            missionUuid,
            action: payload.action || null,
            updates: Array.isArray(payload.updates)
              ? payload.updates
              : (payload.photoId ? [{ photoId: payload.photoId, quarantined: payload.quarantined, includedIn3d: payload.includedIn3d }] : []),
            diagnosticsDb: diagDb
          });
          res.writeHead(result.ok ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: result.ok, ...result }));
        } catch (err) {
          logError('[TRIAGE QUARANTINE API ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector + WebODM gcp_list.txt Export (Issue #303)
    if (pathname === '/api/process/fiducials' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionUuid = payload.missionUuid || payload.uuid || null;
          broadcastMediaProgress({
            active: true,
            stage: 'fiducial-detect',
            percent: 20,
            status: 'Scanning photos with OpenCV ArucoDetector + cornerSubPix + solvePnP...'
          });
          const report = fiducialEngine.runFiducialDetection({
            archivesRootDir: ARCHIVE_DIR,
            missionUuid,
            photos: Array.isArray(payload.photos) ? payload.photos : undefined,
            plannedGcps: Array.isArray(payload.plannedGcps) ? payload.plannedGcps : [],
            families: Array.isArray(payload.families) ? payload.families : undefined,
            defaultPhysicalSizeMeters: payload.defaultPhysicalSizeMeters,
            crs: payload.crs || 'EPSG:4326',
            includeCheckpoints: Boolean(payload.includeCheckpoints),
            excludeQuarantined: payload.excludeQuarantined !== false,
            forceFallback: Boolean(payload.forceFallback),
            diagnosticsDb: diagDb
          });
          broadcastMediaProgress({
            active: false,
            stage: 'fiducial-complete',
            percent: 100,
            status: `Detected ${report.summary?.totalTagsDetected || 0} tag(s), ${report.summary?.totalGcpObservations || 0} GCP observation(s).`
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, ...report }));
        } catch (err) {
          logError('[FIDUCIAL API ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/fiducials' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      if (!missionUuid) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'missionUuid parameter required' }));
        return;
      }
      const cached = fiducialEngine.loadCachedFiducialReport(missionUuid, ARCHIVE_DIR);
      if (cached) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: true, found: true, ...cached }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: false, found: false, error: 'No fiducial detection manifest found for mission' }));
      return;
    }

    if (pathname === '/api/process/fiducials/gcp_list.txt' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      if (!missionUuid) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        res.end('missionUuid parameter required\n');
        return;
      }
      const cached = fiducialEngine.loadCachedFiducialReport(missionUuid, ARCHIVE_DIR);
      const txt = (cached && cached.webodmGcpListTxt) ? cached.webodmGcpListTxt : 'EPSG:4326\n';
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="gcp_list_${String(missionUuid).replace(/[^a-zA-Z0-9._-]/g, '_')}.txt"`,
        'Access-Control-Allow-Origin': '*'
      });
      res.end(txt);
      return;
    }

    // Local Aalaapi-Sky 3DGS Splat Service Client with SSE Progress & Asset Proxy (Issue #361)
    if (pathname === '/api/process/splat/info' && req.method === 'GET') {
      (async () => {
        try {
          const overrideUrl = url.searchParams.get('url') || undefined;
          const safeCfg = splatClient.getClientSafeSplatConfig();
          const probe = await splatClient.probeSplatServer({ splatApiUrl: overrideUrl });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: true,
            config: safeCfg,
            server: probe,
            activeJob: splatClient.getActiveSplatJob(),
            presets: splatClient.SPLAT_PRESETS,
            vramProfiles: splatClient.SPLAT_VRAM_PROFILES,
            trainerBackends: splatClient.SPLAT_TRAINER_BACKENDS
          }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      })();
      return;
    }

    if (pathname === '/api/process/splat/config' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const safeCfg = splatClient.saveSplatConfig(payload);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, config: safeCfg }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/splat/task' && req.method === 'POST') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const taskPayload = {
            ...payload,
            archivesRootDir: ARCHIVE_DIR,
            hostBase
          };

          if (payload.async === true) {
            const splatCfg = splatClient.getSplatConfig();
            const targetUrl = payload.splatApiUrl || splatCfg.splatApiUrl;
            const label = String(payload.name || payload.flightName || payload.missionUuid || '3DGS Splat').trim();
            const enq = gpuQueue.enqueue(
              {
                type: 'splat',
                targetUrl,
                missionUuid: payload.missionUuid || '',
                label: `3DGS Splat — ${label}`,
                preset: payload.preset || splatCfg.preset || 'balanced'
              },
              async (entry) => {
                let lastProgress = 0;
                let lastTaskId = null;
                let sawErrorLog = false;
                try {
                  const result = await splatClient.submitSplatTask(
                    taskPayload,
                    (prog) => {
                      if (Number.isFinite(Number(prog?.progress))) lastProgress = Number(prog.progress);
                      if (prog?.taskId) lastTaskId = prog.taskId;
                      gpuQueue.updateProgress(entry.queueId, {
                        progress: prog?.progress,
                        stage: prog?.stage,
                        taskId: prog?.taskId
                      });
                      broadcastSplatProgress({ ...prog, queueId: entry.queueId });
                    },
                    (logEntry) => {
                      if (logEntry && typeof logEntry.message === 'string' && logEntry.message.includes('❌')) {
                        sawErrorLog = true;
                      }
                      broadcastSplatLog(logEntry);
                    }
                  );
                  if (result && result.success) {
                    broadcastSplatComplete(result);
                  }
                  return result;
                } catch (err) {
                  const errMsg = err?.message || 'Splat task failed';
                  logError('[SPLAT BACKGROUND TASK ERROR]', errMsg);
                  if (!sawErrorLog) {
                    broadcastSplatLog({
                      taskId: lastTaskId || entry.taskId || null,
                      message: `[Companion] ❌ ${errMsg}`
                    });
                  }
                  broadcastSplatProgress({
                    status: 'failed',
                    taskId: lastTaskId || entry.taskId || null,
                    progress: lastProgress,
                    queueId: entry.queueId,
                    error: errMsg,
                    stage: `❌ ${errMsg}`
                  });
                  throw err;
                }
              },
              async (entry) => {
                await splatClient.cancelSplatTask(entry.taskId || undefined, {
                  splatApiUrl: targetUrl
                });
              }
            );
            if (enq.queued) {
              broadcastSplatProgress({
                status: 'queued',
                progress: 0,
                queueId: enq.item.queueId,
                queuePosition: enq.queuePosition,
                stage: enq.item.stage
              });
            }
            res.writeHead(202, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Private-Network': 'true'
            });
            res.end(JSON.stringify({
              success: true,
              accepted: true,
              queued: enq.queued,
              queuePosition: enq.queuePosition,
              queueId: enq.item.queueId,
              job: enq.item,
              queue: gpuQueue.getSnapshot()
            }));
            return;
          }

          const result = await splatClient.submitSplatTask(
            taskPayload,
            (prog) => broadcastSplatProgress(prog),
            (logEntry) => broadcastSplatLog(logEntry)
          );
          if (result && result.success) {
            broadcastSplatComplete(result);
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: Boolean(result && result.success),
            result
          }));
        } catch (err) {
          logError('[SPLAT TASK ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/splat/task' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      const theme = url.searchParams.get('theme') || undefined;
      const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
      const manifest = missionUuid ? splatClient.getMissionSplatManifest(missionUuid, ARCHIVE_DIR) : null;
      const runs = missionUuid ? splatClient.listMissionSplatRuns(missionUuid, ARCHIVE_DIR, { hostBase }) : [];
      const viewerEmbedUrl = (manifest && manifest.taskId)
        ? splatClient.buildViewerEmbedUrl(manifest.taskId, { theme })
        : '';
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({
        success: true,
        found: Boolean(manifest),
        manifest,
        runs,
        viewerEmbedUrl,
        activeJob: splatClient.getActiveSplatJob()
      }));
      return;
    }

    if (pathname === '/api/process/splat/select' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const selRes = splatClient.selectMissionSplatRun(
            payload.missionUuid || payload.uuid,
            payload.taskId || payload.id,
            {
              archivesRootDir: ARCHIVE_DIR,
              hostBase,
              theme: payload.theme
            }
          );
          const status = selRes.success ? 200 : 404;
          res.writeHead(status, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(selRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/splat/cancel' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const cancelRes = await splatClient.cancelSplatTask(payload.taskId || payload.id, payload);
          broadcastSplatProgress({
            status: 'canceled',
            taskId: cancelRes.taskId,
            stage: 'Splat 3DGS task canceled'
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(cancelRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/splat/task' && req.method === 'DELETE') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const taskId = payload.taskId || url.searchParams.get('taskId') || url.searchParams.get('id');
          const delRes = await splatClient.deleteSplatTask(taskId, payload);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(delRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname.startsWith('/api/process/splat/asset/') && req.method === 'GET') {
      const parts = pathname.slice('/api/process/splat/asset/'.length).split('/');
      const taskId = decodeURIComponent(parts[0] || '');
      const filename = decodeURIComponent(parts.slice(1).join('/') || '');
      const missionUuid = url.searchParams.get('missionUuid') || undefined;
      splatClient.proxySplatAsset(taskId, filename, res, {
        missionUuid,
        archivesRootDir: ARCHIVE_DIR
      });
      return;
    }

    // Epic Games RealityScan Desktop Integration (Local CLI + Remote Command REST, Issue #377)
    if (pathname === '/api/process/realityscan/info' && req.method === 'GET') {
      (async () => {
        try {
          const transport = url.searchParams.get('transport') || undefined;
          const executablePath = url.searchParams.get('executablePath') || undefined;
          const remoteUrl = url.searchParams.get('remoteUrl') || undefined;
          const safeCfg = realityscanClient.getClientSafeRealityScanConfig();
          const probe = await realityscanClient.probeRealityScan({ transport, executablePath, remoteUrl });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: true,
            config: safeCfg,
            server: probe,
            activeJob: realityscanClient.getActiveRealityScanJob(),
            transports: realityscanClient.REALITYSCAN_TRANSPORTS,
            executionModes: realityscanClient.REALITYSCAN_EXEC_MODES,
            presets: realityscanClient.REALITYSCAN_PRESETS,
            dualPassModes: realityscanClient.REALITYSCAN_DUAL_PASS_MODES,
            availableMissions: realityscanClient.listArchivedMissionsWithPhotos(ARCHIVE_DIR)
          }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      })();
      return;
    }

    if (pathname === '/api/process/realityscan/config' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const safeCfg = realityscanClient.saveRealityScanConfig(payload);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, config: safeCfg }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/realityscan/task' && req.method === 'POST') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const taskPayload = {
            ...payload,
            archivesRootDir: ARCHIVE_DIR,
            hostBase
          };
          const cfg = realityscanClient.getRealityScanConfig();
          const execMode = payload.executionMode || cfg.executionMode || 'interactive';
          const transport = payload.transport || cfg.transport || 'local';

          // Headless builds are enqueued on gpuQueue so they never contend with NodeODM or 3DGS Splat VRAM
          if (payload.async === true && execMode === 'headless') {
            const targetUrl = transport === 'remote'
              ? (payload.remoteUrl || cfg.remoteUrl)
              : 'http://127.0.0.1:0';
            const label = String(payload.missionName || payload.flightName || payload.missionUuid || 'RealityScan').trim();
            const enq = gpuQueue.enqueue(
              {
                type: 'realityscan',
                targetUrl,
                missionUuid: payload.missionUuid || '',
                label: `RealityScan — ${label}`,
                preset: payload.preset || cfg.preset || 'normal-glb-ortho'
              },
              async (entry) => {
                try {
                  const result = await realityscanClient.submitRealityScanTask(
                    taskPayload,
                    (prog) => {
                      gpuQueue.updateProgress(entry.queueId, {
                        progress: prog?.progress,
                        stage: prog?.stage,
                        taskId: prog?.runId
                      });
                      broadcastRealityScanProgress({ ...prog, queueId: entry.queueId });
                    },
                    (logEntry) => broadcastRealityScanLog(logEntry)
                  );
                  if (result && result.success) {
                    broadcastRealityScanComplete(result);
                  }
                  return result;
                } catch (err) {
                  broadcastRealityScanProgress({
                    status: 'failed',
                    queueId: entry.queueId,
                    progress: 0,
                    stage: `❌ ${err.message}`
                  });
                  throw err;
                }
              },
              async () => {
                await realityscanClient.cancelRealityScanTask();
              }
            );
            res.writeHead(202, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Private-Network': 'true'
            });
            res.end(JSON.stringify({
              success: true,
              queued: true,
              queueId: enq.queueId,
              position: enq.position,
              lane: enq.lane
            }));
            return;
          }

          const result = await realityscanClient.submitRealityScanTask(
            taskPayload,
            (prog) => broadcastRealityScanProgress(prog),
            (logEntry) => broadcastRealityScanLog(logEntry)
          );
          if (result && result.success) {
            broadcastRealityScanComplete(result);
          }
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/realityscan/task' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
      const manifest = missionUuid ? realityscanClient.getMissionRealityScanManifest(missionUuid, ARCHIVE_DIR, { hostBase }) : null;
      const runs = missionUuid ? realityscanClient.listMissionRealityScanRuns(missionUuid, ARCHIVE_DIR, { hostBase }) : [];
      const resumableProject = missionUuid ? realityscanClient.findLatestResumableProject(missionUuid, ARCHIVE_DIR, { hostBase }) : null;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({
        success: true,
        found: Boolean(manifest),
        manifest,
        runs,
        resumableProject,
        activeJob: realityscanClient.getActiveRealityScanJob()
      }));
      return;
    }

    if (pathname === '/api/process/realityscan/cancel' && req.method === 'POST') {
      (async () => {
        try {
          const cancelRes = await realityscanClient.cancelRealityScanTask();
          broadcastRealityScanProgress({
            status: 'canceled',
            stage: 'RealityScan job canceled'
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(cancelRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      })();
      return;
    }

    if (pathname.startsWith('/api/process/realityscan/asset/') && req.method === 'GET') {
      const parts = pathname.slice('/api/process/realityscan/asset/'.length).split('/');
      const missionUuid = decodeURIComponent(parts[0] || '');
      const runId = decodeURIComponent(parts[1] || '');
      const filename = decodeURIComponent(parts.slice(2).join('/') || '');
      realityscanClient.serveRealityScanAsset(missionUuid, runId, filename, res, {
        archivesRootDir: ARCHIVE_DIR
      });
      return;
    }

    // Direct NodeODM / WebODM REST Client with SSE Progress & Auto GeoTIFF Import (Issue #308)
    // Unified Sequential GPU Processing Queue API (Issue #362)
    if (pathname === '/api/process/queue' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({ success: true, queue: gpuQueue.getSnapshot() }));
      return;
    }

    if (pathname === '/api/process/queue/cancel' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = await gpuQueue.cancel(payload.queueId || payload.id);
          res.writeHead(result.success ? 200 : 404, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ ...result, queue: gpuQueue.getSnapshot() }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/queue/move-up' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = gpuQueue.moveUp(payload.queueId || payload.id);
          res.writeHead(result.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ ...result, queue: gpuQueue.getSnapshot() }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/queue/clear' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = gpuQueue.clearPending(payload.lane || null);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ ...result, queue: gpuQueue.getSnapshot() }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Unified Sequential Full 3D Pipeline API (NodeODM -> 3DGS Splat, Issue #362)
    if (pathname === '/api/process/pipeline/run' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const result = pipelineOrchestrator.runPipeline({
            ...payload,
            archivesRootDir: ARCHIVE_DIR,
            hostBase
          });
          const statusCode = result.success ? 202 : (result.busy ? 409 : 400);
          res.writeHead(statusCode, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            ...result,
            accepted: Boolean(result.success),
            queue: gpuQueue.getSnapshot()
          }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/pipeline/status' && req.method === 'GET') {
      const pipelineId = parsedUrl.searchParams.get('pipelineId') || undefined;
      const missionUuid = parsedUrl.searchParams.get('missionUuid') || undefined;
      const status = pipelineOrchestrator.getStatus({ pipelineId, missionUuid });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({
        success: true,
        ...status,
        queue: gpuQueue.getSnapshot()
      }));
      return;
    }

    if (pathname === '/api/process/pipeline/cancel' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = await pipelineOrchestrator.cancelPipeline(payload.pipelineId || null);
          res.writeHead(result.success ? 200 : 404, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ ...result, queue: gpuQueue.getSnapshot() }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Host-Isolated Cloud GPU Compute Profiles & Cost Guard API (Vast.ai / RunPod, Issue #363)
    if (pathname === '/api/process/gpu-profiles' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({ success: true, ...cloudGpuProfiles.getClientSafeProfiles() }));
      return;
    }

    if (pathname === '/api/process/gpu-profiles' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = cloudGpuProfiles.upsertProfile(payload);
          res.writeHead(result.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/gpu-profiles' && req.method === 'DELETE') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const targetId = payload.profileId || payload.id || parsedUrl.searchParams.get('id');
          const result = cloudGpuProfiles.deleteProfile(targetId);
          res.writeHead(result.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/gpu-profiles/activate' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = cloudGpuProfiles.activateProfile(payload.profileId || payload.id, {
            nodeodmClient,
            splatClient
          });
          if (result.success) {
            broadcastGpuProfileChanged(result);
          }
          res.writeHead(result.success ? 200 : 404, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/gpu-profiles/shutdown-pod' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = await cloudGpuProfiles.stopCloudGpuPod(payload.profileId || null, {
            dryRun: Boolean(payload.dryRun),
            reason: payload.reason || 'manual_pilot_stop'
          });
          broadcastCloudGpuShutdown(result);
          res.writeHead(result.success || result.skipped ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/info' && req.method === 'GET') {
      (async () => {
        try {
          const overrideUrl = url.searchParams.get('url') || undefined;
          const safeCfg = nodeodmClient.getClientSafeNodeOdmConfig();
          const probe = await nodeodmClient.probeNodeOdmServer({ nodeodmUrl: overrideUrl });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: true,
            config: safeCfg,
            server: probe,
            activeJob: nodeodmClient.getActiveNodeOdmJob(),
            presets: nodeodmClient.NODEODM_PRESETS
          }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      })();
      return;
    }

    if (pathname === '/api/process/nodeodm/config' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const safeCfg = nodeodmClient.saveNodeOdmConfig(payload);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, config: safeCfg }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/task' && req.method === 'POST') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const taskPayload = {
            ...payload,
            archivesRootDir: ARCHIVE_DIR,
            hostBase
          };

          if (payload.async === true) {
            const odmCfg = nodeodmClient.getNodeOdmConfig();
            const targetUrl = payload.nodeOdmUrl || odmCfg.nodeOdmUrl;
            const label = String(payload.name || payload.flightName || payload.missionUuid || 'NodeODM').trim();
            const enq = gpuQueue.enqueue(
              {
                type: 'nodeodm',
                targetUrl,
                missionUuid: payload.missionUuid || '',
                label: `NodeODM — ${label}`,
                preset: payload.preset || 'fast-ortho'
              },
              async (entry) => {
                try {
                  const result = await nodeodmClient.submitNodeOdmTask(
                    taskPayload,
                    (prog) => {
                      gpuQueue.updateProgress(entry.queueId, {
                        progress: prog?.progress,
                        stage: prog?.stage,
                        taskId: prog?.taskUuid || prog?.id
                      });
                      broadcastNodeOdmProgress({ ...prog, queueId: entry.queueId });
                    }
                  );
                  if (result && result.success) {
                    broadcastNodeOdmComplete(result);
                  }
                  return result;
                } catch (err) {
                  logError('[NODEODM BACKGROUND TASK ERROR]', err?.message || err);
                  broadcastNodeOdmProgress({
                    status: 'failed',
                    statusCode: nodeodmClient.NODEODM_STATUS.FAILED,
                    queueId: entry.queueId,
                    error: err?.message || 'NodeODM task failed',
                    stage: `❌ ${err?.message || 'NodeODM task failed'}`
                  });
                  throw err;
                }
              },
              async (entry) => {
                await nodeodmClient.cancelNodeOdmTask(entry.taskId || undefined, {
                  nodeOdmUrl: targetUrl
                });
              }
            );
            if (enq.queued) {
              broadcastNodeOdmProgress({
                status: 'queued',
                statusCode: nodeodmClient.NODEODM_STATUS.QUEUED,
                progress: 0,
                queueId: enq.item.queueId,
                queuePosition: enq.queuePosition,
                stage: enq.item.stage
              });
            }
            res.writeHead(202, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Private-Network': 'true'
            });
            res.end(JSON.stringify({
              success: true,
              accepted: true,
              queued: enq.queued,
              queuePosition: enq.queuePosition,
              queueId: enq.item.queueId,
              job: enq.item,
              queue: gpuQueue.getSnapshot()
            }));
            return;
          }

          const result = await nodeodmClient.submitNodeOdmTask(
            taskPayload,
            (prog) => {
              broadcastNodeOdmProgress(prog);
            }
          );

          if (result && result.success) {
            broadcastNodeOdmComplete(result);
          }

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: Boolean(result && result.success),
            error: (result && !result.success && result.error) ? result.error : undefined,
            result
          }));
        } catch (err) {
          logError('[NODEODM TASK ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/task' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      const manifest = missionUuid ? nodeodmClient.getMissionNodeOdmManifest(missionUuid, ARCHIVE_DIR) : null;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({
        success: true,
        found: Boolean(manifest),
        manifest,
        activeJob: nodeodmClient.getActiveNodeOdmJob()
      }));
      return;
    }

    if (pathname === '/api/process/nodeodm/cancel' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const cancelRes = await nodeodmClient.cancelNodeOdmTask(payload.taskUuid || payload.uuid, payload);
          broadcastNodeOdmProgress({
            status: 'canceled',
            statusCode: nodeodmClient.NODEODM_STATUS.CANCELED,
            taskUuid: cancelRes.taskUuid,
            stage: 'NodeODM task canceled'
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(cancelRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/restart' && req.method === 'POST') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const taskUuid = payload.taskUuid || payload.uuid || payload.restartTaskUuid;
          const restartPayload = {
            ...payload,
            restartTaskUuid: taskUuid,
            archivesRootDir: ARCHIVE_DIR,
            hostBase,
            allowSimulationFallback: false
          };

          if (payload.async === true) {
            const job = nodeodmClient.startNodeOdmTaskBackground(
              restartPayload,
              (prog) => broadcastNodeOdmProgress(prog),
              (result) => broadcastNodeOdmComplete(result),
              (err) => {
                logError('[NODEODM RESTART ERROR]', err?.message || err);
                broadcastNodeOdmProgress({
                  status: 'failed',
                  statusCode: nodeodmClient.NODEODM_STATUS.FAILED,
                  error: err?.message || 'NodeODM reprocess failed',
                  stage: `❌ ${err?.message || 'NodeODM reprocess failed'}`
                });
              }
            );
            res.writeHead(202, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Private-Network': 'true'
            });
            res.end(JSON.stringify({ success: true, accepted: true, job }));
            return;
          }

          const result = await nodeodmClient.restartNodeOdmTask(restartPayload, (prog) => broadcastNodeOdmProgress(prog));
          if (result && result.success) broadcastNodeOdmComplete(result);
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: Boolean(result && result.success),
            error: (result && !result.success && result.error) ? result.error : undefined,
            result
          }));
        } catch (err) {
          logError('[NODEODM RESTART ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/remove' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const remRes = await nodeodmClient.removeNodeOdmTask(payload.taskUuid || payload.uuid, payload);
          res.writeHead(remRes.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(remRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/tasks' && req.method === 'GET') {
      (async () => {
        try {
          const nodeodmUrl = url.searchParams.get('url') || undefined;
          const listRes = await nodeodmClient.listNodeOdmTasks({ nodeodmUrl });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(listRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, tasks: [], error: err.message }));
        }
      })();
      return;
    }

    if (pathname === '/api/process/nodeodm/asset' && (req.method === 'GET' || req.method === 'HEAD')) {
      const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
      const asset = url.searchParams.get('asset') || 'orthophoto_preview.png';
      const filePath = nodeodmClient.resolveNodeOdmAssetPath(missionUuid, asset, ARCHIVE_DIR);
      if (!filePath) {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'NodeODM asset not found' }));
        return;
      }
      const lower = path.basename(filePath).toLowerCase();
      const contentType = lower.endsWith('.tif') ? 'image/tiff'
        : (lower.endsWith('.zip') ? 'application/zip'
        : (lower.endsWith('.png') ? 'image/png'
        : (lower.endsWith('.pdf') ? 'application/pdf'
        : (lower.endsWith('.glb') ? 'model/gltf-binary'
        : (lower.endsWith('.ply') || lower.endsWith('.laz') ? 'application/octet-stream'
        : (lower.endsWith('.json') ? 'application/json' : 'text/plain; charset=utf-8'))))));
      const headers = {
        'Content-Type': contentType,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true',
        'Cache-Control': 'no-cache'
      };
      if (lower.endsWith('.zip') || lower.endsWith('.glb') || lower.endsWith('.laz')) {
        headers['Content-Disposition'] = `attachment; filename="${path.basename(filePath)}"`;
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    if (pathname === '/api/process/nodeodm/glb/prepare' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const glbRes = nodeodmClient.prepareNodeOdmWebGlGlb({
            ...payload,
            archivesRootDir: ARCHIVE_DIR,
            hostBase
          });
          res.writeHead(glbRes.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(glbRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/pointcloud/prepare' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const hostBase = `${req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')}://${req.headers.host || `127.0.0.1:${PORT}`}`;
          const pcRes = nodeodmClient.prepareNodeOdmPointCloud({
            ...payload,
            archivesRootDir: ARCHIVE_DIR,
            hostBase
          });
          res.writeHead(pcRes.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(pcRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/nodeodm/output' && req.method === 'GET') {
      (async () => {
        try {
          const taskUuid = url.searchParams.get('taskUuid') || url.searchParams.get('uuid') || undefined;
          const line = url.searchParams.get('line') || '-50';
          const outRes = await nodeodmClient.getNodeOdmTaskOutput({ taskUuid, line });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(outRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message, lines: [] }));
        }
      })();
      return;
    }

    if (pathname === '/api/process/webodm/auth' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const authRes = await nodeodmClient.authenticateWebOdm(payload);
          res.writeHead(authRes.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(authRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/process/webodm/projects' && req.method === 'GET') {
      (async () => {
        try {
          const webodmUrl = url.searchParams.get('url') || undefined;
          const projRes = await nodeodmClient.listWebOdmProjects({ webodmUrl });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(projRes));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message, projects: [] }));
        }
      })();
      return;
    }

    if (pathname === '/api/process/webodm/import' && req.method === 'POST') {
      if (typeof req.setTimeout === 'function') req.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const impRes = await nodeodmClient.importTaskToWebOdm({
            ...payload,
            archivesRootDir: ARCHIVE_DIR
          });
          res.writeHead(impRes.success ? 200 : 400, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify(impRes));
        } catch (err) {
          logError('[WEBODM IMPORT ERROR]', err.message);
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // Near-Real-Time Rough 3D Preview Engine (Issue #328)
    if (pathname === '/api/3d-preview/capabilities' && req.method === 'GET') {
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const caps = depthPreviewEngine.probeCapabilities({ force });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({ success: true, ...caps }));
      return;
    }

    if (pathname === '/api/3d-preview/model/download' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = await depthPreviewEngine.downloadModel({
            confirm: payload.confirm === true,
            onProgress: (evt) => broadcastDepthPreviewProgress(evt)
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, ...result }));
        } catch (err) {
          const code = err.statusCode || 500;
          res.writeHead(code, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/3d-preview/generate' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionId = payload.missionId || payload.missionUuid;
          if (!depthPreviewEngine.isValidMissionId(missionId)) {
            res.writeHead(400, {
              'Content-Type': 'application/json',
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Private-Network': 'true'
            });
            res.end(JSON.stringify({ success: false, error: 'Invalid or missing missionId' }));
            return;
          }

          // Query SQLite photo_records first, falling back to mission archive manifest or payload photos
          let photos = (typeof diagDb !== 'undefined' && diagDb && typeof diagDb.getPhotosByMission === 'function')
            ? diagDb.getPhotosByMission(missionId)
            : [];
          let origin = payload.origin || null;

          if (!photos || photos.length === 0) {
            const mDir = path.join(ARCHIVE_DIR, missionId);
            const rec = loadOrRecoverManifest(mDir);
            if (rec && rec.manifest) {
              if (!origin && rec.manifest.homePoint) origin = rec.manifest.homePoint;
              if (Array.isArray(rec.manifest.photos) && rec.manifest.photos.length > 0) {
                photos = rec.manifest.photos;
              }
            }
          }
          if ((!photos || photos.length === 0) && Array.isArray(payload.photos)) {
            photos = payload.photos;
          }

          // Optional Multi-Flight Merge: append photos from additional mission IDs into the shared origin
          if (Array.isArray(payload.mergeMissionIds) && payload.mergeMissionIds.length > 0) {
            const seenIds = new Set([missionId]);
            const mergedList = Array.isArray(photos) ? photos.slice() : [];
            for (const rawExtra of payload.mergeMissionIds) {
              const extraId = String(rawExtra || '');
              if (!depthPreviewEngine.isValidMissionId(extraId) || seenIds.has(extraId)) continue;
              seenIds.add(extraId);
              let extraPhotos = (typeof diagDb !== 'undefined' && diagDb && typeof diagDb.getPhotosByMission === 'function')
                ? diagDb.getPhotosByMission(extraId)
                : [];
              if (!extraPhotos || extraPhotos.length === 0) {
                const extraRec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, extraId));
                if (extraRec && extraRec.manifest && Array.isArray(extraRec.manifest.photos)) {
                  extraPhotos = extraRec.manifest.photos;
                }
              }
              if (Array.isArray(extraPhotos) && extraPhotos.length > 0) {
                mergedList.push(...extraPhotos);
              }
            }
            photos = mergedList;
          }

          const job = depthPreviewEngine.startPreviewJob({
            missionId,
            origin,
            photos,
            engine: payload.engine || 'depth-anything',
            maxPhotos: payload.maxPhotos || 20,
            voxelSize: payload.voxelSize || 0.20,
            maxDepth: payload.maxDepth || 100.0,
            maxPoints: payload.maxPoints || 250000,
            inputSize: payload.inputSize || 518,
            dryRun: Boolean(payload.dryRun),
            archiveDir: ARCHIVE_DIR,
            onProgress: (evt) => broadcastDepthPreviewProgress(evt)
          });

          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, job }));
        } catch (err) {
          const code = err.statusCode || 500;
          res.writeHead(code, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({
            success: false,
            error: err.message,
            code: err.code || undefined,
            capabilities: err.capabilities || undefined
          }));
        }
      });
      return;
    }

    if (pathname.startsWith('/api/3d-preview/status/') && req.method === 'GET') {
      const missionId = decodeURIComponent(pathname.slice('/api/3d-preview/status/'.length));
      if (!depthPreviewEngine.isValidMissionId(missionId)) {
        res.writeHead(400, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Private-Network': 'true'
        });
        res.end(JSON.stringify({ success: false, error: 'Invalid missionId' }));
        return;
      }
      const status = depthPreviewEngine.getJobStatus(missionId);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({ success: true, ...status }));
      return;
    }

    if (pathname.startsWith('/api/3d-preview/') && pathname.endsWith('.ply') && req.method === 'GET') {
      const missionId = decodeURIComponent(pathname.slice('/api/3d-preview/'.length, -4));
      const plyPath = depthPreviewEngine.getPreviewPlyPath(missionId);
      if (!plyPath || !fs.existsSync(plyPath)) {
        res.writeHead(404, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Private-Network': 'true'
        });
        res.end(JSON.stringify({ success: false, error: 'Rough 3D preview PLY not found' }));
        return;
      }
      const stat = fs.statSync(plyPath);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      fs.createReadStream(plyPath).pipe(res);
      return;
    }

    // Bridge-Hosted AI 3D Reconstruction Architecture (Issue #96)
    if (pathname === '/api/ai3d/generate' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const host = req.headers.host || `127.0.0.1:${PORT}`;
          payload.hostBase = `http://${host}`;

          // If missionUuid is provided, resolve photos and telemetry from archive
          if (payload.missionUuid) {
            const mDir = path.join(ARCHIVE_DIR, payload.missionUuid);
            const rec = loadOrRecoverManifest(mDir);
            const manifest = (rec && rec.manifest) ? rec.manifest : null;
            if (!payload.origin && manifest?.homePoint) {
              payload.origin = manifest.homePoint;
            }

            const sourcePhotos = (Array.isArray(payload.photos) && payload.photos.length > 0)
              ? payload.photos
              : (Array.isArray(manifest?.photos) ? manifest.photos : []);

            payload.photos = sourcePhotos
              .filter(p => p && p.includedIn3d !== false && !p.quarantined)
              .map((p, idx) => {
                const fname = p.filename || p.photoId || p.id || `photo_${idx}.jpg`;
                const rawP = path.join(mDir, 'photos', 'raw', fname);
                const prevP = path.join(mDir, 'photos', 'previews', fname);
                // Prioritize lightweight preview images (960x720/1080p, 9ms load) for OpenCV edge extraction
                // to avoid 40+ second I/O bottlenecks from 48MP raw JPEGs (which Python downscales anyway)
                const resolvedPath = (payload.options?.useRawPhotos && p.filePath && fs.existsSync(p.filePath))
                  ? p.filePath
                  : (fs.existsSync(prevP) ? prevP : (p.filePath && fs.existsSync(p.filePath) ? p.filePath : (fs.existsSync(rawP) ? rawP : (p.rawPath && fs.existsSync(p.rawPath) ? p.rawPath : null))));
                return {
                  ...p,
                  filePath: resolvedPath,
                  filename: fname,
                  photoId: p.photoId || p.id || fname
                };
              });

            // If wireframe not explicitly attached, check for existing wireframe.json in mission archive
            if (!payload.wireframe) {
              const wfPath = path.join(mDir, 'wireframe.json');
              if (fs.existsSync(wfPath)) {
                try { payload.wireframe = JSON.parse(fs.readFileSync(wfPath, 'utf8')); } catch (_) {}
              }
            }
          }

          // Auto-resolve dense Rough 3D Preview binary .ply when available (Issue #341)
          if (!payload.depthPlyPath && !payload.options?.ignoreDepthPly && typeof depthPreviewEngine !== 'undefined' && depthPreviewEngine && typeof depthPreviewEngine.getPreviewPlyPath === 'function') {
            const candidateIds = [];
            const addCand = (id) => {
              if (!id || typeof id !== 'string') return;
              const clean = id.trim();
              if (clean && !candidateIds.includes(clean)) candidateIds.push(clean);
              const noExt = clean.replace(/\.txt$/i, '');
              if (noExt && !candidateIds.includes(noExt)) candidateIds.push(noExt);
              const safe = noExt.replace(/[^a-zA-Z0-9_\[\]-]/g, '_');
              if (safe && !candidateIds.includes(safe)) candidateIds.push(safe);
              if (safe && !safe.startsWith('mission_')) {
                const prefixed = `mission_${safe}`;
                if (!candidateIds.includes(prefixed)) candidateIds.push(prefixed);
              }
            };
            addCand(payload.missionUuid);
            addCand(payload.flightId);
            for (const cid of candidateIds) {
              try {
                if (typeof depthPreviewEngine.isValidMissionId === 'function' && !depthPreviewEngine.isValidMissionId(cid)) continue;
                const plyPath = depthPreviewEngine.getPreviewPlyPath(cid);
                if (plyPath && fs.existsSync(plyPath)) {
                  payload.depthPlyPath = plyPath;
                  break;
                }
              } catch (_) {}
            }
          }

          const job = await aiMeshEngine.startReconstructionJob(payload, (jobUpdate) => {
            broadcastAiMeshProgress(jobUpdate);
          });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: true, job }));
        } catch (err) {
          res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true'
          });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/ai3d/status' && req.method === 'GET') {
      const status = aiMeshEngine.getActiveJobStatus();
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      res.end(JSON.stringify({ success: true, job: status }));
      return;
    }

    if (pathname === '/api/ai3d/views' && (req.method === 'GET' || req.method === 'POST')) {
      const handleViews = (photosPayload, origin) => {
        let photos = photosPayload || [];
        const missionUuid = url.searchParams.get('missionUuid') || url.searchParams.get('uuid');
        if ((!photos || photos.length === 0) && missionUuid) {
          const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, missionUuid));
          if (rec && rec.manifest && Array.isArray(rec.manifest.photos)) {
            photos = rec.manifest.photos;
            if (!origin && rec.manifest.homePoint) origin = rec.manifest.homePoint;
          }
        }
        return aiMeshEngine.selectOrthogonalViews(photos, { center: origin });
      };

      if (req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try {
            const payload = body ? JSON.parse(body) : {};
            const result = handleViews(payload.photos, payload.origin);
            res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ success: false, error: err.message }));
          }
        });
        return;
      } else {
        const result = handleViews([], null);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify(result));
        return;
      }
    }

    if (pathname === '/api/ai3d/config' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: true, config: aiMeshEngine.getClientSafeConfig() }));
      return;
    }

    if (pathname === '/api/ai3d/config' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const updates = body ? JSON.parse(body) : {};
          aiMeshEngine.saveAi3dConfig(updates);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: true, config: aiMeshEngine.getClientSafeConfig() }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/ai3d/volumetrics' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const result = aiMeshEngine.runSurfaceAndVolumetricsWorker(payload);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify(result));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/ai3d/mesh' && (req.method === 'GET' || req.method === 'HEAD')) {
      const format = (url.searchParams.get('format') || 'glb').toLowerCase();
      const filename = format === 'obj' ? 'latest_building.obj' : 'latest_building.glb';
      const missionUuid = url.searchParams.get('missionUuid');
      let targetPath = path.join(SCRATCH_DIR, 'models', filename);

      if (missionUuid) {
        const mPath = path.join(ARCHIVE_DIR, missionUuid, 'models', filename);
        if (fs.existsSync(mPath)) targetPath = mPath;
      }

      if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
        const contentType = format === 'obj' ? 'model/obj' : 'model/gltf-binary';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Private-Network': 'true',
          'Cache-Control': 'no-cache'
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(targetPath).pipe(res);
        return;
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'AI 3D mesh has not been generated yet' }));
        return;
      }
    }

    if (pathname === '/api/media/manifest' && req.method === 'GET') {
      let rawUuid = url.searchParams.get('uuid') || url.searchParams.get('mission');
      let rawFlight = url.searchParams.get('flight') || '';
      const startParam = url.searchParams.get('start') || '';
      const endParam = url.searchParams.get('end') || '';

      const uuid = rawUuid ? decodeURIComponent(rawUuid) : '';
      const flight = rawFlight ? decodeURIComponent(rawFlight) : '';

      let mPath = null;
      let mObj = null;

      // 1. Look for flight-specific mission directory if flight is specified
      if (flight && fs.existsSync(ARCHIVE_DIR)) {
        const flightTagMatch = flight.match(/(\d{4}-\d{2}-\d{2}_\[\d{2}-\d{2}-\d{2}\])/);
        const flightTag = flightTagMatch ? flightTagMatch[1] : '';
        const flightBase = flight.replace(/\.txt$/i, '');
        const candidates = [
          `mission_${flightBase}`,
          `flight_${flightBase}`,
          flightBase,
          flightTag ? `mission_${flightTag}` : '',
          flightTag ? `flight_${flightTag}` : '',
          flightTag
        ].filter(Boolean);

        for (const cand of candidates) {
          const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, cand));
          if (rec && rec.manifest) {
            mPath = rec.path;
            mObj = rec.manifest;
            break;
          }
        }

        if (!mObj && flightTag) {
          try {
            const subdirs = fs.readdirSync(ARCHIVE_DIR, { withFileTypes: true })
              .filter(d => d.isDirectory())
              .map(d => d.name);
            for (const sub of subdirs) {
              if (sub.includes(flightTag)) {
                const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, sub));
                if (rec && rec.manifest) {
                  mPath = rec.path;
                  mObj = rec.manifest;
                  break;
                }
              }
            }
          } catch (_) {}
        }
      }

      // 2. Look for explicit uuid directory
      if (!mObj && uuid) {
        const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, uuid));
        if (rec && rec.manifest) {
          mPath = rec.path;
          mObj = rec.manifest;
        }
      }

      // 3. Fallback: ONLY search subdirectories in ARCHIVE_DIR if NEITHER flight NOR uuid was specified
      if (!mObj && !flight && !uuid) {
        try {
          if (fs.existsSync(ARCHIVE_DIR)) {
            const subdirs = fs.readdirSync(ARCHIVE_DIR, { withFileTypes: true })
              .filter(d => d.isDirectory())
              .map(d => d.name);
            for (const sub of subdirs) {
              const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, sub));
              if (rec && rec.manifest) {
                mPath = rec.path;
                mObj = rec.manifest;
                break;
              }
            }
          }
        } catch (e) {}
      }

      if (mObj) {
        try {
          const manifestUuid = mObj.missionUuid || (mPath ? path.basename(path.dirname(mPath)) : uuid) || 'layer-1';

          // Determine if flight time window filtering applies
          let timeStartLoc = null, timeEndLoc = null;
          let timeStartUtc = null, timeEndUtc = null;
          if (startParam) {
            const s = new Date(startParam).getTime();
            if (!isNaN(s)) {
              timeStartUtc = s;
              timeStartLoc = s;
            }
          }
          if (endParam) {
            const e = new Date(endParam).getTime();
            if (!isNaN(e)) {
              timeEndUtc = e;
              timeEndLoc = e;
            }
          }
          if (!timeStartUtc && flight) {
            const fm = flight.match(/FlightRecord_(\d{4})-(\d{2})-(\d{2})_\[(\d{2})-(\d{2})-(\d{2})\]/);
            if (fm) {
              const [_, Y, M, D, h, mnt, s] = fm;
              timeStartLoc = new Date(+Y, +M - 1, +D, +h, +mnt, +s).getTime();
              timeEndLoc = timeStartLoc + (600 * 1000);
              timeStartUtc = new Date(Date.UTC(+Y, +M - 1, +D, +h, +mnt, +s)).getTime();
              timeEndUtc = timeStartUtc + (600 * 1000);
            }
          }

          if (Array.isArray(mObj.photos)) {
            mObj.photos.forEach(p => {
              if (!p.previewUrl && p.filename) {
                p.previewUrl = `/scratch/mission_archives/${manifestUuid}/photos/previews/${encodeURIComponent(p.filename)}`;
              }
              if (!p.rawPath && p.filename) {
                p.rawPath = `/scratch/mission_archives/${manifestUuid}/photos/raw/${encodeURIComponent(p.filename)}`;
              }
            });

            if (timeStartLoc || timeStartUtc) {
              const bufferMs = 300 * 1000; // 5 min safety buffer
              mObj.photos = mObj.photos.filter(p => {
                let pt = p.timestamp ? new Date(p.timestamp).getTime() : NaN;
                let pLoc = NaN, pUtc = NaN;
                if (p.filename) {
                  const m = p.filename.match(/DJI_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
                  if (m) {
                    pLoc = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
                    pUtc = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).getTime();
                  }
                }

                // Check against local reference window
                if (timeStartLoc) {
                  const t0 = timeStartLoc - bufferMs;
                  const t1 = (timeEndLoc || timeStartLoc + 600000) + bufferMs;
                  if (!isNaN(pLoc) && pLoc >= t0 && pLoc <= t1) return true;
                  if (!isNaN(pt) && pt >= t0 && pt <= t1) return true;
                }

                // Check against UTC reference window
                if (timeStartUtc) {
                  const t0 = timeStartUtc - bufferMs;
                  const t1 = (timeEndUtc || timeStartUtc + 600000) + bufferMs;
                  if (!isNaN(pUtc) && pUtc >= t0 && pUtc <= t1) return true;
                  if (!isNaN(pt) && pt >= t0 && pt <= t1) return true;
                }

                // If no timestamp could be parsed from filename or metadata,
                // include the photo (no basis to exclude it — e.g. DJI_0001.JPG sequential names)
                if (isNaN(pLoc) && isNaN(pUtc) && isNaN(pt)) return true;

                return false;
              });

              mObj.totalPhotos = mObj.photos.length;
              if (mObj.summary) {
                mObj.summary.totalPhotos = mObj.photos.length;
              }
            }
          }

          if (!mObj.parcels || !mObj.parcels.length) {
            if (diagDb && diagDb.db) {
              const flightTagMatch = (flight || manifestUuid).match(/(\d{4}-\d{2}-\d{2})/);
              if (flightTagMatch) {
                const dateStr = flightTagMatch[1];
                try {
                  const candidateRows = diagDb.db.prepare(
                    "SELECT * FROM mission_diagnostics WHERE created_at LIKE ? ORDER BY id DESC"
                  ).all(dateStr + '%');
                  if (candidateRows && candidateRows.length > 0) {
                    const missionObj = diagDb.rowToMission(candidateRows[0]);
                    if (missionObj) {
                      if (Array.isArray(missionObj.parcels) && missionObj.parcels.length > 0) {
                        mObj.parcels = missionObj.parcels;
                      }
                      if (Array.isArray(missionObj.groundControl) && missionObj.groundControl.length > 0) {
                        mObj.groundControl = missionObj.groundControl;
                      }
                      mObj.matchedMissionUuid = missionObj.uuid;
                    }
                  }
                } catch (_) {}
              }
            }
          }

          if (!mObj.wireframe && mPath) {
            const wfPath = path.join(path.dirname(mPath), 'wireframe.json');
            if (fs.existsSync(wfPath)) {
              try {
                mObj.wireframe = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
              } catch (_) {}
            }
          }

          if (!mObj.stitched && mPath) {
            const stitchedManifestPath = path.join(path.dirname(mPath), 'stitched', 'stitch_manifest.json');
            if (fs.existsSync(stitchedManifestPath)) {
              try {
                mObj.stitched = JSON.parse(fs.readFileSync(stitchedManifestPath, 'utf8'));
              } catch (_) {}
            }
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(mObj));
        } catch (e) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          fs.createReadStream(mPath).pipe(res);
        }
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, found: false, error: 'Manifest not found', photos: [], totalPhotos: 0 }));
      }
      return;
    }

    if (pathname === '/api/media/photos' && req.method === 'GET') {
      const missionUuid = url.searchParams.get('mission') || url.searchParams.get('uuid') || '';
      const severity = url.searchParams.get('severity') || 'all';
      try {
        let photos = [];
        let summary = null;
        if (diagDb && typeof diagDb.getPhotosByMission === 'function') {
          photos = diagDb.getPhotosByMission(missionUuid, severity);
          summary = diagDb.getPhotosSummary(missionUuid);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          missionUuid,
          filter: severity,
          total: photos.length,
          summary,
          photos
        }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    if (pathname === '/api/media/annotations' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const uuid = payload.missionUuid || 'default-mission';
          const rec = loadOrRecoverManifest(path.join(ARCHIVE_DIR, uuid));
          if (!rec || !rec.manifest) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Manifest not found' }));
            return;
          }
          const mPath = rec.path;
          const manifest = rec.manifest;
          if (payload.photoId && Array.isArray(payload.annotations)) {
            const photo = (manifest.photos || []).find(p => p.photoId === payload.photoId);
            if (photo) {
              photo.annotations = payload.annotations;
              if (payload.severity) photo.severity = payload.severity;
            }
          } else if (Array.isArray(payload.photos)) {
            manifest.photos = payload.photos;
          }
          fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2), 'utf8');

          const tmplPath = path.join(__dirname, 'inspection_template.html');
          if (fs.existsSync(tmplPath)) {
            let reportHtml = fs.readFileSync(tmplPath, 'utf8');
            reportHtml = reportHtml.replace('window.__INSPECTION_MANIFEST__ || {', `JSON.parse(${JSON.stringify(JSON.stringify(manifest))}) || {`);
            fs.writeFileSync(path.join(ARCHIVE_DIR, uuid, 'inspection_report.html'), reportHtml, 'utf8');
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, manifest }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if (pathname === '/api/media/archive-zip' && req.method === 'GET') {
      const uuid = url.searchParams.get('uuid') || 'default-mission';
      const pkgRes = packageInspectionArchive(uuid);
      if (pkgRes.success && pkgRes.zipPath && fs.existsSync(pkgRes.zipPath)) {
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${path.basename(pkgRes.zipPath)}"`,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Disposition'
        });
        fs.createReadStream(pkgRes.zipPath).pipe(res);
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: pkgRes.error || 'Archive zip not found' }));
      }
      return;
    }

    // 6a-0. Real-time Server-Sent Events (SSE) Remote ID Airspace Stream
    if ((pathname === '/api/remote-id/stream' || pathname === '/api/drones/stream') && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      if (res.flushHeaders) res.flushHeaders();

      const client = { res, req };
      sseRemoteIdClients.add(client);
      req.on('close', () => {
        sseRemoteIdClients.delete(client);
      });

      res.write(': connected\n\n');
      const activeDrones = airspaceTracker.getActiveDrones();
      res.write(`data: ${JSON.stringify({
        success: true,
        count: activeDrones.length,
        totalPackets: airspaceTracker.totalPackets,
        drones: activeDrones
      })}\n\n`);
      return;
    }

    // 6a-1. Unified Multiplexed Server-Sent Events (SSE) Live Stream
    if ((pathname === '/api/stream' || pathname === '/api/events') && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      if (res.flushHeaders) res.flushHeaders();

      const client = { res, req, criteria: {} };
      sseUnifiedClients.add(client);
      req.on('close', () => {
        sseUnifiedClients.delete(client);
      });

      res.write(': connected\n\n');
      const droneCount = (typeof airspaceTracker !== 'undefined' && airspaceTracker.getActiveDrones)
        ? airspaceTracker.getActiveDrones().length
        : 0;
      const rtmpStatus = (typeof videoService !== 'undefined' && videoService.getRtmpStatus)
        ? videoService.getRtmpStatus()
        : null;
      const videoDevices = (typeof videoService !== 'undefined' && typeof VideoService.getVideoDevices === 'function')
        ? VideoService.getVideoDevices()
        : null;
      const tileCacheStats = (typeof tileCache !== 'undefined' && tileCache.getStats) ? tileCache.getStats() : null;
      const poolSnapshot = (typeof bridgeClusterPool !== 'undefined' && bridgeClusterPool.getSnapshot) ? bridgeClusterPool.getSnapshot() : null;
      res.write(`event: status\ndata: ${JSON.stringify({ ...cachedRc2Status, droneCount, videoDevices, tileCache: tileCacheStats, rtmp: rtmpStatus, version: VERSION, pool: poolSnapshot })}\n\n`);
      if (rtmpStatus) {
        res.write(`event: rtmp-status\ndata: ${JSON.stringify(rtmpStatus)}\n\n`);
      }
      if (realityScanLiveBridge) {
        res.write(`event: realityscan-live-status\ndata: ${JSON.stringify({ success: true, event: 'realityscan-live-status', ...realityScanLiveBridge.getStatus() })}\n\n`);
      }
      if (videoDevices) {
        res.write(`event: video-devices\ndata: ${JSON.stringify({ devices: videoDevices })}\n\n`);
      }
      const activeDrones = airspaceTracker.getActiveDrones();
      res.write(`event: remote-id\ndata: ${JSON.stringify({
        success: true,
        count: activeDrones.length,
        totalPackets: airspaceTracker.totalPackets,
        drones: activeDrones
      })}\n\n`);
      res.write(`event: progress\ndata: ${JSON.stringify({ success: true, ...mediaPullProgress })}\n\n`);
      return;
    }

    // 6. Remote ID Airspace Drones Endpoint & Drone Locate REST API
    if ((pathname === '/api/remote-id/drones' || pathname === '/api/drones') && req.method === 'GET') {
      const activeDrones = airspaceTracker.getActiveDrones();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        count: activeDrones.length,
        totalPackets: airspaceTracker.totalPackets,
        drones: activeDrones
      }));
      return;
    }

    // 6a. Clear Inactive / Signal-Lost Drones
    if ((pathname === '/api/remote-id/clear-inactive' || pathname === '/api/drones/clear-inactive') && req.method === 'POST') {
      airspaceTracker.clearInactive();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, count: airspaceTracker.getActiveDrones().length }));
      return;
    }

    // 6a-2. Clear All (or Specific) Tracked Remote ID Drones
    if ((pathname === '/api/remote-id/clear' || pathname === '/api/drones/clear') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        let droneId = null;
        try {
          const parsed = body ? JSON.parse(body) : {};
          if (parsed && parsed.droneId) droneId = parsed.droneId;
        } catch (_) {}
        airspaceTracker.clearAll(droneId);
        const remaining = airspaceTracker.getActiveDrones();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: remaining.length, drones: remaining }));
      });
      return;
    }

    // 6b. Drone Locate REST API (GET returns latest located drone with geo coordinates; POST updates/injects new geo location)
    if ((pathname === '/api/drone/locate' || pathname === '/api/remote-id/locate' || pathname === '/api/drone/position') && req.method === 'GET') {
      const activeDrones = airspaceTracker.getActiveDrones();
      // Prefer live broadcasting drone with valid geo coordinates, otherwise most recently updated drone with geo
      const locatedWithGeo = activeDrones.find(d => d.latitude !== null && d.longitude !== null && d.isLive) ||
                             activeDrones.find(d => d.latitude !== null && d.longitude !== null) ||
                             activeDrones[0] || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: !!locatedWithGeo,
        located: !!(locatedWithGeo && locatedWithGeo.latitude !== null),
        drone: locatedWithGeo,
        count: activeDrones.length,
        drones: activeDrones,
        timestamp: Date.now()
      }));
      return;
    }

    if ((pathname === '/api/drone/locate' || pathname === '/api/remote-id/locate' || pathname === '/api/drone/position') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const lat = payload.latitude !== undefined ? parseFloat(payload.latitude) : (payload.lat !== undefined ? parseFloat(payload.lat) : 41.3215);
          const lon = payload.longitude !== undefined ? parseFloat(payload.longitude) : (payload.lon !== undefined ? parseFloat(payload.lon) : -88.9950);
          const alt = payload.altitude !== undefined ? parseFloat(payload.altitude) : (payload.alt !== undefined ? parseFloat(payload.alt) : 25.0);
          const speed = payload.speed !== undefined ? parseFloat(payload.speed) : 4.0;
          const heading = payload.heading !== undefined ? parseFloat(payload.heading) : 90;
          const uasId = payload.uasId || payload.serialNumber || '1581F4TEST998877';

          const syntheticBytes = createSyntheticOdidPayload({
            uasId,
            lat,
            lon,
            alt,
            speed,
            heading,
            opLat: payload.operatorLatitude || lat - 0.0002,
            opLon: payload.operatorLongitude || lon - 0.0001
          });

          const drone = airspaceTracker.processAdvertisement({
            mac: payload.mac || 'FA:0B:BC:15:81:F4',
            rssi: payload.rssi || -58,
            rawPayload: syntheticBytes
          });

          if (payload.model) drone.model = payload.model;
          if (payload.status) drone.status = payload.status;

          logSuccess('[DRONE REST LOCATE]', `Updated drone geo location for ${drone.uasId} (${drone.model}) at [${drone.latitude}, ${drone.longitude}], alt: ${drone.altitudeGeodetic}m`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            located: true,
            drone
          }));
        } catch (e) {
          logError('[DRONE REST LOCATE ERROR]', e.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 7. Remote ID Scanner Status
    if (pathname === '/api/remote-id/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        active: true,
        protocol: 'ASTM F3411-19 / F3411-22 (OpenDroneID) + Wi-Fi Beacon Detection',
        hardwareInterface: 'Dual-Mode Wi-Fi 6 (2.4/5.8 GHz) + Bluetooth 5.0 LE (WinRT / Intel AX201)',
        totalPackets: airspaceTracker.totalPackets,
        activeDrones: airspaceTracker.getActiveDrones().length
      }));
      return;
    }

    // 8. Remote ID Simulation Injector
    if (pathname === '/api/remote-id/simulate' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const syntheticBytes = createSyntheticOdidPayload(payload);
          const drone = airspaceTracker.processAdvertisement({
            mac: payload.mac || 'FA:0B:BC:15:81:F4',
            rssi: payload.rssi || -62,
            rawPayload: syntheticBytes
          });
          logSuccess('[REMOTE ID SIM]', `Injected ASTM packet for ${drone.uasId} (${drone.model}) at [${drone.latitude}, ${drone.longitude}]`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, drone }));
        } catch (e) {
          logError('[REMOTE ID SIM ERROR]', e.message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 9. Remote ID Raw Packet Ingestion
    if (pathname === '/api/remote-id/packet' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          const drone = airspaceTracker.processAdvertisement({
            mac: payload.mac || 'UNKNOWN_BLE',
            rssi: payload.rssi || -70,
            rawPayload: payload.rawPayload || payload.data
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, drone }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 9a-0. Real-time Server-Sent Events (SSE) Airspace Stream
    if ((pathname === '/api/airspace/stream' || pathname === '/api/adsb/stream') && req.method === 'GET') {
      const latParam = url.searchParams.get('lat') || url.searchParams.get('latitude');
      const lonParam = url.searchParams.get('lon') || url.searchParams.get('lng') || url.searchParams.get('longitude');
      const radiusParam = url.searchParams.get('radius') || url.searchParams.get('range');
      const ceilingParam = url.searchParams.get('ceiling') || url.searchParams.get('altitude');
      const includeSafeParam = url.searchParams.get('includeSafe');
      const warningMinParam = url.searchParams.get('warningMinutes') || url.searchParams.get('warnMinutes');
      const coneDevParam = url.searchParams.get('coneDeviationDeg') || url.searchParams.get('coneDev');
      const suppressAirportParam = url.searchParams.get('suppressAirportLanding');
      const suppressAirportLanding = suppressAirportParam !== 'false' && suppressAirportParam !== '0';
      const airportRadiusParam = url.searchParams.get('airportRadiusNm');
      const airportRadiusNm = airportRadiusParam !== null ? (parseFloat(airportRadiusParam) || 4.0) : 4.0;
      let airports = [];
      const airportsParam = url.searchParams.get('airports');
      if (airportsParam) {
        try { airports = JSON.parse(airportsParam); } catch (e) {}
      }

      const homeLat = latParam !== null ? parseFloat(latParam) : 0;
      const homeLon = lonParam !== null ? parseFloat(lonParam) : 0;
      
      let radiusMeters = 3.0 * METERS_PER_STATUTE_MILE;
      if (radiusParam !== null) {
        const parsedRad = parseFloat(radiusParam);
        if (!isNaN(parsedRad) && parsedRad > 0) {
          radiusMeters = parsedRad <= 50 ? parsedRad * METERS_PER_STATUTE_MILE : parsedRad;
        }
      }

      let maxCeilingFeet = 2500;
      if (ceilingParam !== null) {
        const parsedCeiling = parseFloat(ceilingParam);
        if (!isNaN(parsedCeiling) && parsedCeiling > 0) {
          maxCeilingFeet = parsedCeiling;
        }
      }

      const includeSafe = includeSafeParam !== 'false' && includeSafeParam !== '0';

      let warningMinutes = 2.0;
      if (warningMinParam !== null) {
        const parsedWarn = parseFloat(warningMinParam);
        if (!isNaN(parsedWarn) && parsedWarn > 0) {
          warningMinutes = parsedWarn;
        }
      }

      let coneDeviationDeg = 15;
      if (coneDevParam !== null) {
        const parsedDev = parseFloat(coneDevParam);
        if (!isNaN(parsedDev) && parsedDev > 0) {
          coneDeviationDeg = parsedDev;
        }
      }

      const highAltParam = url.searchParams.get('highAltitudeThreshold') || url.searchParams.get('highAltitudeThresholdFt');
      let highAltitudeThresholdFt = 10000;
      if (highAltParam !== null) {
        const parsedHighAlt = parseFloat(highAltParam);
        if (!isNaN(parsedHighAlt) && parsedHighAlt > 0) highAltitudeThresholdFt = parsedHighAlt;
      }
      const suppressHighAltParam = url.searchParams.get('suppressHighAltitudeCones');
      const suppressHighAltitudeCones = suppressHighAltParam !== 'false' && suppressHighAltParam !== '0';
      const suppressDepartingParam = url.searchParams.get('suppressDepartingAircraft');
      const suppressDepartingAircraft = suppressDepartingParam !== 'false' && suppressDepartingParam !== '0';

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      if (res.flushHeaders) res.flushHeaders();

      const client = {
        res,
        req,
        criteria: {
          homeLat,
          homeLon,
          radiusMeters,
          maxCeilingFeet,
          includeSafe,
          warningMinutes,
          coneDeviationDeg,
          suppressAirportLanding,
          airportRadiusNm,
          airports,
          highAltitudeThresholdFt,
          suppressHighAltitudeCones,
          suppressDepartingAircraft
        }
      };

      sseAirspaceClients.add(client);
      req.on('close', () => {
        sseAirspaceClients.delete(client);
      });

      res.write(': connected\n\n');
      const initialPayload = adsbTracker.getAirspaceBounds(client.criteria);
      res.write(`data: ${JSON.stringify(initialPayload)}\n\n`);
      const statusPayload = getAirspaceStatusPayload();
      res.write(`event: status\ndata: ${JSON.stringify(statusPayload)}\n\n`);
      return;
    }

    // 9a. ADS-B Manned Aircraft Airspace Awareness Endpoints (Issue #92)
    if ((pathname === '/api/airspace/bounds' || pathname === '/api/adsb/bounds' || pathname === '/api/adsb/aircraft') && req.method === 'GET') {
      const latParam = url.searchParams.get('lat') || url.searchParams.get('latitude');
      const lonParam = url.searchParams.get('lon') || url.searchParams.get('lng') || url.searchParams.get('longitude');
      const radiusParam = url.searchParams.get('radius') || url.searchParams.get('range');
      const ceilingParam = url.searchParams.get('ceiling') || url.searchParams.get('altitude');
      const includeSafeParam = url.searchParams.get('includeSafe');
      const warningMinParam = url.searchParams.get('warningMinutes') || url.searchParams.get('warnMinutes');
      const coneDevParam = url.searchParams.get('coneDeviationDeg') || url.searchParams.get('coneDev');
      const suppressAirportParam = url.searchParams.get('suppressAirportLanding');
      const suppressAirportLanding = suppressAirportParam !== 'false' && suppressAirportParam !== '0';
      const airportRadiusParam = url.searchParams.get('airportRadiusNm');
      const airportRadiusNm = airportRadiusParam !== null ? (parseFloat(airportRadiusParam) || 4.0) : 4.0;
      let airports = [];
      const airportsParam = url.searchParams.get('airports');
      if (airportsParam) {
        try { airports = JSON.parse(airportsParam); } catch (e) {}
      }

      const homeLat = latParam !== null ? parseFloat(latParam) : 0;
      const homeLon = lonParam !== null ? parseFloat(lonParam) : 0;
      
      let radiusMeters = 3.0 * METERS_PER_STATUTE_MILE;
      if (radiusParam !== null) {
        const parsedRad = parseFloat(radiusParam);
        if (!isNaN(parsedRad) && parsedRad > 0) {
          radiusMeters = parsedRad <= 50 ? parsedRad * METERS_PER_STATUTE_MILE : parsedRad;
        }
      }

      let maxCeilingFeet = 2500;
      if (ceilingParam !== null) {
        const parsedCeiling = parseFloat(ceilingParam);
        if (!isNaN(parsedCeiling) && parsedCeiling > 0) {
          maxCeilingFeet = parsedCeiling;
        }
      }

      const includeSafe = includeSafeParam !== 'false' && includeSafeParam !== '0';

      let warningMinutes = 2.0;
      if (warningMinParam !== null) {
        const parsedWarn = parseFloat(warningMinParam);
        if (!isNaN(parsedWarn) && parsedWarn > 0) {
          warningMinutes = parsedWarn;
        }
      }

      let coneDeviationDeg = 15;
      if (coneDevParam !== null) {
        const parsedDev = parseFloat(coneDevParam);
        if (!isNaN(parsedDev) && parsedDev > 0) {
          coneDeviationDeg = parsedDev;
        }
      }

      const highAltParam = url.searchParams.get('highAltitudeThreshold') || url.searchParams.get('highAltitudeThresholdFt');
      let highAltitudeThresholdFt = 10000;
      if (highAltParam !== null) {
        const parsedHighAlt = parseFloat(highAltParam);
        if (!isNaN(parsedHighAlt) && parsedHighAlt > 0) highAltitudeThresholdFt = parsedHighAlt;
      }
      const suppressHighAltParam = url.searchParams.get('suppressHighAltitudeCones');
      const suppressHighAltitudeCones = suppressHighAltParam !== 'false' && suppressHighAltParam !== '0';
      const suppressDepartingParam = url.searchParams.get('suppressDepartingAircraft');
      const suppressDepartingAircraft = suppressDepartingParam !== 'false' && suppressDepartingParam !== '0';

      const boundsResult = adsbTracker.getAirspaceBounds({
        homeLat,
        homeLon,
        radiusMeters,
        maxCeilingFeet,
        includeSafe,
        warningMinutes,
        coneDeviationDeg,
        suppressAirportLanding,
        airportRadiusNm,
        airports,
        highAltitudeThresholdFt,
        suppressHighAltitudeCones,
        suppressDepartingAircraft
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(boundsResult));
      return;
    }

    // 9a-1. External ADS-B Multi-Source Online Feed Proxy (adsb.lol / airplanes.live)
    if ((pathname === '/api/airspace/external' || pathname === '/api/adsb/external') && req.method === 'GET') {
      const providerParam = (url.searchParams.get('provider') || 'adsb.lol').toLowerCase().trim();
      const latParam = url.searchParams.get('lat') || url.searchParams.get('latitude') || '0';
      const lonParam = url.searchParams.get('lon') || url.searchParams.get('lng') || url.searchParams.get('longitude') || '0';
      const radiusParam = url.searchParams.get('radius') || url.searchParams.get('range') || '15';
      const customUrl = url.searchParams.get('url');

      const lat = parseFloat(latParam);
      const lon = parseFloat(lonParam);
      let radius = parseFloat(radiusParam);
      if (isNaN(radius) || radius <= 0) radius = 15;
      if (radius > 250) radius = 250;

      const now = Date.now();
      const rateLimitWindowMs = 28000; // 30s rate limit with 2s grace
      const cacheKey = `${providerParam}:${lat.toFixed(4)}:${lon.toFixed(4)}:${radius}`;

      if (lastExternalFeedCache && lastExternalFeedCache.key === cacheKey && (now - lastExternalFeedCache.timestamp < rateLimitWindowMs)) {
        const retryAfter = Math.max(1, Math.ceil((rateLimitWindowMs - (now - lastExternalFeedCache.timestamp)) / 1000));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(Object.assign({
          success: true,
          cached: true,
          rateLimited: true,
          retryAfterSeconds: retryAfter
        }, lastExternalFeedCache.data)));
        return;
      }

      let fetchUrl = '';
      if (providerParam === 'adsb.lol') {
        fetchUrl = `https://api.adsb.lol/v2/point/${lat}/${lon}/${radius}`;
      } else if (customUrl && /^https?:\/\//i.test(customUrl)) {
        fetchUrl = customUrl.replace('{lat}', lat).replace('{lon}', lon).replace('{radius}', radius);
      } else {
        fetchUrl = `https://api.adsb.lol/v2/point/${lat}/${lon}/${radius}`;
      }

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);

        const apiRes = await fetch(fetchUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': `Aalaapi-Sky-Bridge/${VERSION} (+https://github.com/bpawletz/Aalaapi-Sky)`,
            'Accept': 'application/json'
          }
        });
        clearTimeout(timeout);

        if (!apiRes.ok) {
          const statusText = apiRes.statusText || `HTTP ${apiRes.status}`;
          let errorDetail = '';
          try {
            const errJson = await apiRes.json();
            errorDetail = errJson.error || errJson.message || '';
          } catch (_) {}

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: false,
            provider: providerParam,
            status: apiRes.status,
            error: errorDetail || `Remote provider returned ${statusText}`,
            aircraft: []
          }));
          return;
        }

        const data = await apiRes.json();
        const updatedCount = adsbTracker.parseDump1090Json(data, providerParam);

        const boundsResult = adsbTracker.getAirspaceBounds({
          homeLat: lat,
          homeLon: lon,
          radiusMeters: radius * METERS_PER_NAUTICAL_MILE,
          maxCeilingFeet: 60000,
          includeSafe: true
        });

        const responsePayload = {
          success: true,
          provider: providerParam,
          count: boundsResult.totalTracked || updatedCount,
          aircraft: boundsResult.aircraft || [],
          breachedCount: boundsResult.breachedCount || 0,
          now: Date.now()
        };

        lastExternalFeedCache = {
          key: cacheKey,
          timestamp: now,
          data: responsePayload
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responsePayload));
      } catch (fetchErr) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          provider: providerParam,
          error: fetchErr.name === 'AbortError' ? 'Remote feed request timed out (>8s)' : fetchErr.message,
          aircraft: []
        }));
      }
      return;
    }

    // 9a-2. ADS-B Receiver Status & Config
    if ((pathname === '/api/airspace/status' || pathname === '/api/adsb/status') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getAirspaceStatusPayload()));
      return;
    }

    // 9a-2b. ADS-B Host Port Probe Diagnostic
    if ((pathname === '/api/config/adsb/probe' || pathname === '/api/airspace/probe' || pathname === '/api/adsb/probe') && req.method === 'GET') {
      const cfg = getAdsbConfig();
      const targetHost = url.searchParams.get('host') || cfg.adsbHost || '127.0.0.1';
      const probeResult = await probeAdsbHost(targetHost);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(probeResult));
      return;
    }

    // 9a-2c. ADS-B Bonjour / mDNS Service Discovery Endpoint
    if ((pathname === '/api/airspace/discover' || pathname === '/api/adsb/discover') && req.method === 'GET') {
      const timeoutMs = parseInt(url.searchParams.get('timeout') || '1500', 10);
      try {
        const discovered = await MdnsService.discoverAdsb({ timeoutMs });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: true, count: discovered.length, servers: discovered }));
      } catch (err) {
        res.writeHead(500, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: false, error: err.message, servers: [] }));
      }
      return;
    }

    if ((pathname === '/api/config/adsb' || pathname === '/api/airspace/config' || pathname === '/api/adsb/config') && req.method === 'GET') {
      const config = getAdsbConfig();
      const status = adsbTracker ? adsbTracker.getStatus() : {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        adsbHost: config.adsbHost,
        adsbPort: config.adsbPort,
        adsbLocked: config.adsbLocked,
        tcpHost: status.tcpHost,
        tcpPort: status.tcpPort,
        connected: status.connected,
        connecting: status.connecting
      }));
      return;
    }

    if ((pathname === '/api/config/adsb' || pathname === '/api/airspace/config' || pathname === '/api/adsb/config') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const targetHost = data.adsbHost || data.tcpHost || data.host;
          const targetPort = data.adsbPort !== undefined ? data.adsbPort : (data.tcpPort !== undefined ? data.tcpPort : data.port);
          const force = data.force === true;

          const curConfig = getAdsbConfig();
          const curStatus = adsbTracker ? adsbTracker.getStatus() : {};

          if (!targetHost || typeof targetHost !== 'string' || !targetHost.trim()) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Valid adsbHost string is required' }));
          }
          const parsedPort = parseInt(targetPort, 10);
          if (isNaN(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: false, error: 'Valid adsbPort (1-65535) is required' }));
          }

          const cleanHost = targetHost.trim();
          const isHostOrPortChanging = (cleanHost !== curConfig.adsbHost || parsedPort !== curConfig.adsbPort);

          const isConnected = !!curStatus.connected && curConfig.adsbHost !== '127.0.0.1' && curConfig.adsbHost !== 'localhost';
          const isPermanentlyLocked = !!curConfig.adsbLocked;
          const isLocked = isConnected || isPermanentlyLocked;

          if (isHostOrPortChanging && isLocked && !force) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({
              success: false,
              locked: true,
              reason: isConnected ? 'connected' : 'locked',
              error: isConnected
                ? `ADS-B bridge is currently connected to ${curConfig.adsbHost}:${curConfig.adsbPort}. Changing target requires force: true.`
                : `ADS-B configuration is locked (ADSB_LOCKED). Changing target requires force: true.`,
              adsbHost: curConfig.adsbHost,
              adsbPort: curConfig.adsbPort,
              tcpHost: curStatus.tcpHost || curConfig.adsbHost,
              tcpPort: curStatus.tcpPort || curConfig.adsbPort,
              connected: isConnected
            }));
          }

          const saved = saveAdsbConfig(cleanHost, parsedPort);
          const isSwitchingToLocal = (saved.adsbHost === '127.0.0.1' || saved.adsbHost === 'localhost' || saved.adsbHost === '::1');
          let rustStarted = Boolean(rustAdsbActive);
          if (isSwitchingToLocal && !rustAdsbActive && typeof startRustAdsbDaemon === 'function') {
            try {
              rustStarted = Boolean(startRustAdsbDaemon());
            } catch (_) {}
          }
          logSuccess('[ADS-B CONFIG]', `Server host/port set to ${saved.adsbHost}:${saved.adsbPort}${force ? ' (forced)' : ''}`);
          broadcastAirspaceStatus();

          const fullStatus = getAirspaceStatusPayload();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(Object.assign({}, fullStatus, {
            success: true,
            adsbHost: saved.adsbHost,
            adsbPort: saved.adsbPort,
            adsbLocked: curConfig.adsbLocked,
            rustAdsbActive: Boolean(rustAdsbActive || rustStarted)
          })));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 9a-3. ADS-B Simulation Injector
    if ((pathname === '/api/airspace/simulate' || pathname === '/api/adsb/simulate') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const record = adsbTracker.injectSimulatedAircraft(payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, aircraft: record }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 9a-4. ADS-B Raw SBS-1 Ingestion
    if ((pathname === '/api/airspace/sbs' || pathname === '/api/adsb/sbs') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const lines = body.split(/\r?\n/);
          let count = 0;
          for (const line of lines) {
            if (line.trim()) {
              const ac = adsbTracker.parseSbsMessage(line);
              if (ac) count++;
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, updatedCount: count }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    // 9a-5. ADS-B Clear All Aircraft
    if ((pathname === '/api/airspace/clear' || pathname === '/api/adsb/clear') && req.method === 'POST') {
      adsbTracker.clear();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
      return;
    }

    // 9b. Temporary Flight Restrictions (TFR) & NOTAM Proxy Endpoints
    if (pathname === '/api/tfr/notams' && req.method === 'GET') {
      const forceRefresh = url.searchParams.get('refresh') === 'true' || url.searchParams.get('refresh') === '1';
      const now = Date.now();
      if (!forceRefresh && tfrCache.list && (now - tfrCache.listTimestamp < TFR_CACHE_TTL)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, source: 'cache', timestamp: tfrCache.listTimestamp, data: tfrCache.list }));
        return;
      }
      try {
        const list = await fetchHttpsJson('https://tfr.faa.gov/tfrapi/getTfrList');
        tfrCache.list = list;
        tfrCache.listTimestamp = now;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, source: 'live', timestamp: now, data: list }));
      } catch (e) {
        if (tfrCache.list) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, source: 'stale_cache', error: e.message, timestamp: tfrCache.listTimestamp, data: tfrCache.list }));
        } else {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      }
      return;
    }

    if (pathname === '/api/tfr/geojson' && req.method === 'GET') {
      const forceRefresh = url.searchParams.get('refresh') === 'true' || url.searchParams.get('refresh') === '1';
      const now = Date.now();
      if (!forceRefresh && tfrCache.geojson && (now - tfrCache.geojsonTimestamp < TFR_CACHE_TTL)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, source: 'cache', timestamp: tfrCache.geojsonTimestamp, data: tfrCache.geojson }));
        return;
      }
      try {
        const geojson = await fetchHttpsJson('https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=TFR:V_TFR_LOC&maxFeatures=300&outputFormat=application/json');
        tfrCache.geojson = geojson;
        tfrCache.geojsonTimestamp = now;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, source: 'live', timestamp: now, data: geojson }));
      } catch (e) {
        if (tfrCache.geojson) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, source: 'stale_cache', error: e.message, timestamp: tfrCache.geojsonTimestamp, data: tfrCache.geojson }));
        } else {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      }
      return;
    }

    if (pathname === '/api/tfr/detail' && req.method === 'GET') {
      const notamId = url.searchParams.get('notamId');
      if (!notamId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Missing notamId parameter' }));
        return;
      }
      const now = Date.now();
      const cached = tfrCache.details.get(notamId);
      if (cached && (now - cached.timestamp < TFR_CACHE_TTL)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, source: 'cache', data: cached.data }));
        return;
      }
      try {
        const detail = await fetchHttpsJson(`https://tfr.faa.gov/tfrapi/getWebText?notamId=${encodeURIComponent(notamId)}`);
        tfrCache.details.set(notamId, { data: detail, timestamp: now });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, source: 'live', data: detail }));
      } catch (e) {
        if (cached) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, source: 'stale_cache', error: e.message, data: cached.data }));
        } else {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      }
      return;
    }

    // 10. Live Weather & 24-Hour Solar Ephemeris Endpoint
    if (pathname === '/api/weather/current' && req.method === 'GET') {
      const latParam = parseFloat(url.searchParams.get('lat'));
      const lonParam = parseFloat(url.searchParams.get('lon'));
      const lat = (!isNaN(latParam)) ? latParam : (typeof lastDronePosition !== 'undefined' && lastDronePosition ? lastDronePosition.lat : 41.3215);
      const lon = (!isNaN(lonParam)) ? lonParam : (typeof lastDronePosition !== 'undefined' && lastDronePosition ? lastDronePosition.lon : -88.9950);

      const now = new Date();
      const solar = SolarEphemeris.getSolar24hWindow(now, lat, lon);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        timestamp: now.toISOString(),
        coordinates: { lat, lon },
        solar,
        weather: cachedWeatherTelemetry || null
      }));
      return;
    }

    if (pathname === '/api/weather/current' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = JSON.parse(body || '{}');
          cachedWeatherTelemetry = {
            ...(cachedWeatherTelemetry || {}),
            ...data,
            updatedAt: new Date().toISOString()
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', updated: true, timestamp: new Date().toISOString() }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'error', message: 'Invalid JSON payload' }));
        }
      });
      return;
    }

    // 10b. Video Casting & Local Recording Endpoints (Issue #97)
    if (pathname === '/api/video/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(videoService.getStatus()));
      return;
    }

    // Live RTMP -> RealityScan Node (RSNode) Real-Time Scanning Bridge (Issue #380)
    if (pathname === '/api/video/realityscan-live/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, status: realityScanLiveBridge.getStatus() }));
      return;
    }

    if (pathname === '/api/video/realityscan-live/cloud' && req.method === 'GET') {
      const cloud = realityScanLiveBridge.getLatestCloud();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, cloud: cloud || null }));
      return;
    }

    if (pathname === '/api/video/realityscan-live/pair' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const result = await realityScanLiveBridge.pair(data);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/video/realityscan-live/unpair' && req.method === 'POST') {
      const result = realityScanLiveBridge.unpair();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/video/realityscan-live/launch-node' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const result = await realityScanLiveBridge.launchLocalRSNode(data);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/video/realityscan-live/stop-node' && req.method === 'POST') {
      const result = realityScanLiveBridge.stopLocalRSNode();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/video/realityscan-live/start' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const result = realityScanLiveBridge.startStreaming(data);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/video/realityscan-live/stop' && req.method === 'POST') {
      const result = realityScanLiveBridge.stopStreaming();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/video/realityscan-live/snap' && req.method === 'POST') {
      realityScanLiveBridge.captureAndPushFrame({ skipDuplicateCheck: true }).then((result) => {
        res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((e) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      });
      return;
    }

    if (pathname === '/api/video/realityscan-live/align' && req.method === 'POST') {
      realityScanLiveBridge.triggerAlign({ force: false }).then((result) => {
        res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((e) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      });
      return;
    }

    if (pathname === '/api/video/realityscan-live/sync-cloud' && req.method === 'POST') {
      realityScanLiveBridge.syncLiveCloud().then((result) => {
        res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((e) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      });
      return;
    }

    if (pathname === '/api/video/rtmp/status' && req.method === 'GET') {
      const clientIp = req.socket.remoteAddress || req.headers['x-forwarded-for'] || '127.0.0.1';
      const clientPort = req.socket.remotePort || 'unknown';
      const referer = req.headers['referer'] || 'direct';
      console.warn(`[RTMP STATUS HIT] ${new Date().toLocaleTimeString()} from ${clientIp}:${clientPort} | Referer: ${referer}`);
      const lanAddrs = getLanAddresses();
      const rtmpInfo = videoService.getRtmpStatus();
      const port = rtmpInfo.port || 1935;
      const rtmpUrls = lanAddrs.map(lan => `rtmp://${lan.address}:${port}/live/stream`);
      if (rtmpUrls.length === 0) {
        rtmpUrls.push(`rtmp://127.0.0.1:${port}/live/stream`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...rtmpInfo,
        lanUrls: rtmpUrls,
        primaryUrl: rtmpUrls[0] || `rtmp://127.0.0.1:${port}/live/stream`
      }));
      return;
    }

    if (pathname === '/api/video/firewall' && req.method === 'GET') {
      const fw = VideoService.checkFirewall('Aalaapi Sky RTMP Ingest', 1935);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(fw));
      return;
    }

    if (pathname === '/api/video/devices' && req.method === 'GET') {
      const devices = VideoService.getVideoDevices();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ devices }));
      return;
    }

    if (pathname === '/api/video/source' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const status = videoService.setSource(data.source || data.url);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, status }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/video/cv' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const status = videoService.setCvConfig(data);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: true, cv: status.cv, status }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/video/track' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const result = (data.action === 'clear' || data.clear === true)
            ? videoService.clearTracker()
            : videoService.lockTrackerRoi(data.roi);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/record/start' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const data = body ? JSON.parse(body) : {};
          const result = videoService.startRecording(data.filename);
          res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      });
      return;
    }

    if (pathname === '/api/record/stop' && req.method === 'POST') {
      const result = videoService.stopRecording();
      res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }

    if (pathname === '/api/record/status' && req.method === 'GET') {
      const status = videoService.getStatus();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        recording: status.recording,
        durationSec: status.recordDurationSec,
        frames: status.recordFrames,
        filePath: status.recordPath
      }));
      return;
    }

    if (pathname === '/api/record/list' && req.method === 'GET') {
      const list = videoService.getRecordingsList();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, count: list.length, recordings: list }));
      return;
    }

    if ((pathname.startsWith('/api/record/download/') || pathname === '/api/record/download') && req.method === 'GET') {
      let filename = '';
      if (pathname.startsWith('/api/record/download/')) {
        filename = decodeURIComponent(pathname.slice('/api/record/download/'.length));
      } else {
        filename = url.searchParams.get('file') || url.searchParams.get('filename') || '';
      }
      if (!filename) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Filename parameter is required' }));
        return;
      }
      videoService.streamRecordingFile(filename, req, res);
      return;
    }

    // 10c. RF Scanners Status & Live Control (BLE / Wi-Fi / Safe Mode)
    if (pathname === '/api/scanners/status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: true, scanners: getScannerStatus() }));
      return;
    }

    if (pathname === '/api/scanners/control' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          if (typeof payload.ble === 'boolean') toggleBleScanner(payload.ble);
          else if (payload.toggleBle) toggleBleScanner();
          if (typeof payload.wifi === 'boolean') toggleWifiScanner(payload.wifi);
          else if (payload.toggleWifi) toggleWifiScanner();
          if (payload.profile === 'passive' || payload.profile === 'active') {
            toggleRfScanProfile(payload.profile);
          } else if (payload.toggleProfile) {
            toggleRfScanProfile();
          }
          if (typeof payload.wifiIntervalMs === 'number' && !isNaN(payload.wifiIntervalMs)) {
            scannerConfig.wifiIntervalMs = Math.max(3500, Math.min(300000, Math.round(payload.wifiIntervalMs)));
            if (wifiScannerActive) {
              stopWifiScanner();
              setTimeout(() => { if (scannerConfig.enableWifi) startWifiScanner(); }, 600);
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: true, scanners: getScannerStatus() }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    // 11. Heartbeat / Health Check
    if (pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'running',
        service: 'Aalaapi Sky Companion',
        nodeId: companionIdentity.nodeId,
        version: VERSION,
        rc2: cachedRc2Status,
        scanners: getScannerStatus(),
        pool: {
          activeNodes: bridgeClusterPool.getHealthyNodes().length,
          reuseRatePercent: upstreamSocketPool.getStats().reuseRatePercent
        }
      }));
      return;
    }

    // 11. Remote Shutdown / Kill Endpoint
    if ((pathname === '/api/shutdown' || pathname === '/api/kill' || pathname === '/api/stop') && (req.method === 'POST' || req.method === 'GET')) {
      logWarn('[SHUTDOWN]', 'Received remote shutdown request via REST API');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Aalaapi Sky Companion Bridge shutting down...' }));
      stopScanners();
      setTimeout(() => {
        try { server.close(); } catch (e) {}
        try { if (httpsServer) httpsServer.close(); } catch (e) {}
        process.exit(0);
      }, 600);
      return;
    }

    // 11b. Remote Restart Endpoint (Auto-Restart for Version Sync)
    if ((pathname === '/api/restart') && (req.method === 'POST' || req.method === 'GET')) {
      const hasLoopRunner = !!process.env.AALAAPI_RESTART_LOOP;
      logWarn('[RESTART]', 'Received remote restart request via REST API (exit code 42)');
      if (!hasLoopRunner) {
        logWarn('[RESTART]', 'Note: Auto-restart loop runner not detected. If running in a raw shell, launch via start-bridge.bat or start-bridge.ps1 for automated respawn.');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        message: 'Aalaapi Sky Companion Bridge restarting...',
        hasLoopRunner
      }));
      stopScanners();
      setTimeout(() => {
        try { server.close(); } catch (e) {}
        try { if (httpsServer) httpsServer.close(); } catch (e) {}
        process.exit(42);
      }, 600);
      return;
    }

    // 10b. Map Tile & Spatial Asset Caching Proxy (Issue #91)
    if ((pathname === '/api/proxy/tile' || pathname === '/proxy' || pathname === '/api/proxy' || pathname === '/proxy/tile') && req.method === 'GET') {
      const targetUrl = url.searchParams.get('url');
      if (!targetUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'Missing required "url" parameter' }));
        return;
      }

      let parsedTarget;
      try {
        parsedTarget = new URL(targetUrl);
        if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
          throw new Error('Unsupported protocol');
        }
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'Invalid URL parameter: ' + e.message }));
        return;
      }

      // 1. Live environmental streams (NOAA NEXRAD, NWS hazards, bypassCache=true) -> Direct stream pass-through
      if (tileCache.isLiveBypassUrl(targetUrl)) {
        try {
          const upstream = await fetchUpstreamBinary(targetUrl, req.headers);
          const ct = upstream.headers['content-type'] || 'image/png';
          if (telemetryBuffer && (targetUrl.includes('conus_bref_qcd') || targetUrl.includes('radar') || targetUrl.includes('rainviewer') || targetUrl.includes('nexrad'))) {
            telemetryBuffer.pushRadarTile({
              url: targetUrl,
              contentType: ct,
              sizeBytes: upstream.buffer ? upstream.buffer.length : 0,
              timestamp: Date.now()
            });
          }
          res.writeHead(upstream.statusCode || 200, {
            'Content-Type': ct,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'X-Aalaapi-Cache': 'BYPASS',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(upstream.buffer);
        } catch (fetchErr) {
          res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: 'Failed to fetch live stream: ' + fetchErr.message }));
        }
        return;
      }

      // 2. Check local disk cache
      const cached = tileCache.get(targetUrl, req.headers);
      if (cached.hit) {
        if (cached.status === 304) {
          res.writeHead(304, {
            'X-Aalaapi-Cache': 'HIT',
            'ETag': cached.etag,
            'Last-Modified': cached.lastModified,
            'Access-Control-Allow-Origin': '*'
          });
          res.end();
          return;
        }

        res.writeHead(200, {
          'Content-Type': cached.contentType || 'image/png',
          'Content-Length': cached.buffer.length,
          'X-Aalaapi-Cache': 'HIT',
          'ETag': cached.etag,
          'Last-Modified': cached.lastModified,
          'Age': cached.age || 0,
          'Cache-Control': 'public, max-age=2592000',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(cached.buffer);
        return;
      }

      // 3. Cache Miss: Fetch upstream, cache to disk, and respond
      try {
        const upstream = await fetchUpstreamBinary(targetUrl, req.headers);
        const ct = upstream.headers['content-type'] || 'image/png';

        if (upstream.statusCode === 200 && upstream.buffer.length > 0) {
          tileCache.set(targetUrl, upstream.buffer, ct, upstream.headers);
          res.writeHead(200, {
            'Content-Type': ct,
            'Content-Length': upstream.buffer.length,
            'X-Aalaapi-Cache': 'MISS',
            'ETag': upstream.headers.etag || `"${crypto.createHash('md5').update(upstream.buffer).digest('hex')}"`,
            'Last-Modified': upstream.headers['last-modified'] || new Date().toUTCString(),
            'Cache-Control': 'public, max-age=2592000',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(upstream.buffer);
        } else if (upstream.statusCode === 304) {
          res.writeHead(304, {
            'X-Aalaapi-Cache': 'MISS',
            'Access-Control-Allow-Origin': '*'
          });
          res.end();
        } else {
          res.writeHead(upstream.statusCode || 502, {
            'Content-Type': ct,
            'X-Aalaapi-Cache': 'MISS',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(upstream.buffer);
        }
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'Upstream fetch failed: ' + err.message }));
      }
      return;
    }

    // 10c. Map Tile Cache Diagnostics & Clear Endpoints
    if ((pathname === '/api/cache/tiles/stats' || pathname === '/api/proxy/stats' || pathname === '/api/cache/stats') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(tileCache.getStats()));
      return;
    }

    if ((pathname === '/api/cache/tiles/clear' || pathname === '/api/proxy/clear' || pathname === '/api/cache/clear') && req.method === 'POST') {
      const clearResult = tileCache.clear();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(clearResult));
      return;
    }

    if (pathname === '/api/cache/tiles/inspect' && req.method === 'GET') {
      const targetUrl = url.searchParams.get('url') || '';
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(tileCache.inspect(targetUrl)));
      return;
    }

    // 10c-2. Multi-Source Digital Elevation Model (DEM) Caching Proxy (Issue #129, #165)
    if (pathname === '/api/elevation' && (req.method === 'GET' || req.method === 'POST')) {
      let lats = url.searchParams.get('latitude') || url.searchParams.get('lats');
      let lons = url.searchParams.get('longitude') || url.searchParams.get('lons');
      let source = url.searchParams.get('source') || 'auto';

      if (req.method === 'POST') {
        let body = '';
        await new Promise((resolve) => {
          req.on('data', chunk => { body += chunk; });
          req.on('end', resolve);
        });
        try {
          const parsed = JSON.parse(body);
          if (parsed.source) source = parsed.source;
          if (Array.isArray(parsed.coordinates)) {
            lats = parsed.coordinates.map(c => Number(c.lat).toFixed(6)).join(',');
            lons = parsed.coordinates.map(c => Number(c.lon).toFixed(6)).join(',');
          }
        } catch (e) {}
      }

      if (!lats || !lons) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: 'Missing latitude or longitude coordinates' }));
        return;
      }

      const latArr = lats.split(',').map(Number);
      const lonArr = lons.split(',').map(Number);

      // 1. USGS 3DEP LiDAR (1m - 3m) Handler
      if (source === 'usgs-3dep') {
        const points = latArr.map((lat, idx) => [lonArr[idx], lat]);
        const geom = JSON.stringify({ points, spatialReference: { wkid: 4326 } });
        const usgsUrl = `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples?geometry=${encodeURIComponent(geom)}&geometryType=esriGeometryMultipoint&returnFirstValueOnly=true&f=json`;

        try {
          const cached = tileCache.get(usgsUrl);
          if (cached && cached.buffer) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'X-Aalaapi-Cache': 'HIT', 'Access-Control-Allow-Origin': '*' });
            res.end(cached.buffer);
            return;
          }

          const upstream = await fetchUpstreamBinary(usgsUrl, { 'User-Agent': 'Aalaapi-Sky-Bridge/' + VERSION });
          if (upstream.statusCode === 200 && upstream.buffer) {
            try {
              const data = JSON.parse(upstream.buffer.toString('utf-8'));
              if (Array.isArray(data.samples)) {
                const elevs = data.samples.map(s => {
                  const val = parseFloat(s.value);
                  return (!isNaN(val) && val > -9000 && val < 10000) ? val : 0;
                });
                const payload = Buffer.from(JSON.stringify({ success: true, elevation: elevs, source: 'usgs-3dep', resolution: '1m-3m' }));
                tileCache.put(usgsUrl, payload, 'application/json', { isStatic: true });
                res.writeHead(200, { 'Content-Type': 'application/json', 'X-Aalaapi-Cache': 'MISS', 'Access-Control-Allow-Origin': '*' });
                res.end(payload);
                return;
              }
            } catch (pErr) {}
          }
        } catch (uErr) {
          // If USGS failed, fall through to Open-Meteo fallback
        }
      }

      // 2. EU & National LiDAR Handler (IGN France RGE ALTI 1m if within France, else global)
      if (source === 'eu-lidar') {
        const inFrance = latArr.every(lat => lat >= 41.0 && lat <= 51.5) && lonArr.every(lon => lon >= -5.5 && lon <= 10.0);
        if (inFrance) {
          const lonsPipe = lonArr.map(n => n.toFixed(6)).join('|');
          const latsPipe = latArr.map(n => n.toFixed(6)).join('|');
          const ignUrl = `https://data.geopf.fr/altimetrie/1.0/calcul/alti/rest/elevation.json?lon=${lonsPipe}&lat=${latsPipe}&resource=ign_rge_alti_wld`;

          try {
            const cached = tileCache.get(ignUrl);
            if (cached && cached.buffer) {
              res.writeHead(200, { 'Content-Type': 'application/json', 'X-Aalaapi-Cache': 'HIT', 'Access-Control-Allow-Origin': '*' });
              res.end(cached.buffer);
              return;
            }

            const upstream = await fetchUpstreamBinary(ignUrl, { 'User-Agent': 'Aalaapi-Sky-Bridge/' + VERSION });
            if (upstream.statusCode === 200 && upstream.buffer) {
              try {
                const data = JSON.parse(upstream.buffer.toString('utf-8'));
                if (Array.isArray(data.elevations)) {
                  const elevs = data.elevations.map(e => (typeof e.z === 'number' && !isNaN(e.z)) ? e.z : 0);
                  const payload = Buffer.from(JSON.stringify({ success: true, elevation: elevs, source: 'eu-lidar', resolution: '1m' }));
                  tileCache.put(ignUrl, payload, 'application/json', { isStatic: true });
                  res.writeHead(200, { 'Content-Type': 'application/json', 'X-Aalaapi-Cache': 'MISS', 'Access-Control-Allow-Origin': '*' });
                  res.end(payload);
                  return;
                }
              } catch (pErr) {}
            }
          } catch (iErr) {}
        }
      }

      // 3. Open-Meteo Global Copernicus DEM (Baseline Fallback)
      const upstreamUrl = 'https://api.open-meteo.com/v1/elevation?latitude=' + lats + '&longitude=' + lons;
      try {
        const cached = tileCache.get(upstreamUrl);
        if (cached && cached.buffer) {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'X-Aalaapi-Cache': 'HIT',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(cached.buffer);
          return;
        }

        const upstream = await fetchUpstreamBinary(upstreamUrl, { 'User-Agent': 'Aalaapi-Sky-Bridge/' + VERSION });
        if (upstream.statusCode === 200 && upstream.buffer) {
          tileCache.put(upstreamUrl, upstream.buffer, 'application/json', { isStatic: true });
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'X-Aalaapi-Cache': 'MISS',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(upstream.buffer);
        } else {
          res.writeHead(upstream.statusCode || 502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(upstream.buffer || JSON.stringify({ success: false, error: 'Upstream elevation fetch failed' }));
        }
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
      return;
    }

    // 10d. Ambient Telemetry Buffer & 4D Environmental Replay Endpoints (Issue #142)
    if ((pathname === '/api/buffer/metrics' || pathname === '/api/telemetry/buffer') && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(telemetryBuffer.getMetrics()));
      return;
    }

    if ((pathname === '/api/buffer/flush' || pathname === '/api/telemetry/buffer/flush') && req.method === 'POST') {
      const flushResult = telemetryBuffer.flush();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: true, ...flushResult }));
      return;
    }

    if ((pathname === '/api/buffer/commit-session' || pathname === '/api/telemetry/buffer/commit') && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body ? JSON.parse(body) : {};
          const missionUuid = payload.missionUuid || `mission_${Date.now()}`;
          const startUtcMs = Number(payload.startUtcMs) || (Date.now() - 30 * 60 * 1000);
          const endUtcMs = Number(payload.endUtcMs) || Date.now();
          const safetyBufferMs = payload.safetyBufferMs !== undefined ? Number(payload.safetyBufferMs) : 60000;

          const slice = telemetryBuffer.sliceFlightWindow(startUtcMs, endUtcMs, safetyBufferMs);

          let dbResult = null;
          if (diagDb && typeof diagDb.saveEnvironmentalReplay === 'function') {
            dbResult = diagDb.saveEnvironmentalReplay(missionUuid, slice);
          }

          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({
            success: true,
            missionUuid,
            window: slice.window,
            counts: {
              remoteId: slice.remoteId.length,
              adsb: slice.adsb.length,
              radar: slice.radar.length
            },
            dbResult
          }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ success: false, error: err.message }));
        }
      });
      return;
    }

    if ((pathname === '/api/buffer/session' || pathname === '/api/telemetry/buffer/session') && req.method === 'GET') {
      const missionUuid = url.searchParams.get('missionUuid') || '';
      const startUtcMs = url.searchParams.get('startUtcMs');
      const endUtcMs = url.searchParams.get('endUtcMs');

      let sessionData = null;
      if (missionUuid && diagDb && typeof diagDb.getEnvironmentalReplay === 'function') {
        sessionData = diagDb.getEnvironmentalReplay(missionUuid);
      }

      if (!sessionData && startUtcMs && endUtcMs) {
        sessionData = telemetryBuffer.sliceFlightWindow(Number(startUtcMs), Number(endUtcMs));
      }

      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        success: Boolean(sessionData),
        data: sessionData || { remoteId: [], adsb: [], radar: [] }
      }));
      return;
    }

    // 11. Static File Serving (Aalaapi Sky Web App + Native ESM Dev Mode)
    if (req.method === 'GET' || req.method === 'HEAD') {
      const PROJECT_ROOT = path.resolve(__dirname, '../..');
      const isEsmQuery = url.searchParams.get('esm') === '1';

      // Native <script type="module"> dev entry point (Issue #117)
      if (pathname === '/dev' || ((pathname === '/' || pathname === '/app') && isEsmQuery)) {
        const templatePath = path.join(PROJECT_ROOT, 'index_template.html');
        if (fs.existsSync(templatePath)) {
          let html = fs.readFileSync(templatePath, 'utf8');
          html = html.replace(
            /<script\s+src="(?:dist\/index\.bundle\.js|index\.js)\?v=[\d\.]+"><\/script>/i,
            '<script>window.AALAAPI_ESM_DEV_MODE = true;</script>\n  <script type="module" src="/src/main.js?esm=1"></script>'
          );
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true',
            'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0'
          });
          if (req.method === 'HEAD') { res.end(); return; }
          res.end(html);
          return;
        }
      }

      // Native ES Module source serving with automatic globalThis symbol bridge for dev workflow
      if (pathname.startsWith('/src/') && pathname.endsWith('.js') && isEsmQuery) {
        let decodedRel = pathname;
        try { decodedRel = decodeURIComponent(pathname); } catch (_) {}
        const safePath = path.normalize(path.join(PROJECT_ROOT, decodedRel));
        if (safePath.startsWith(path.join(PROJECT_ROOT, 'src')) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
          let jsCode = fs.readFileSync(safePath, 'utf8');
          if (pathname === '/src/main.js') {
            jsCode = jsCode.replace(/^(\s*import\s+['"])(\.\/[^'"]+)(['"]\s*;?)/gm, '$1$2?esm=1$3');
          } else {
            const bridgeNames = new Set();
            const fnMatches = jsCode.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/gm);
            for (const m of fnMatches) bridgeNames.add(m[1]);
            const varMatches = jsCode.matchAll(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm);
            for (const m of varMatches) bridgeNames.add(m[1]);
            if (bridgeNames.size > 0) {
              const exportsLines = [...bridgeNames].map(n => `  if (typeof ${n} !== 'undefined' && !Object.prototype.hasOwnProperty.call(globalThis, '${n}')) globalThis.${n} = ${n};`);
              jsCode += `\n// [ESM Dev Bridge]\ntry {\n${exportsLines.join('\n')}\n} catch (_) {}\n`;
            }
          }
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Private-Network': 'true',
            'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0'
          });
          if (req.method === 'HEAD') { res.end(); return; }
          res.end(jsCode);
          return;
        }
      }

      const targetRel = (pathname === '/' || pathname === '/app') ? '/index.html' : pathname;
      let decodedRel = targetRel;
      try {
        decodedRel = decodeURIComponent(targetRel);
      } catch (_) {}
      const safePath = path.normalize(path.join(PROJECT_ROOT, decodedRel));

      if (safePath.startsWith(PROJECT_ROOT) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        const ext = path.extname(safePath).toLowerCase();
        const mimeTypes = {
          '.html': 'text/html; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.svg': 'image/svg+xml',
          '.ico': 'image/x-icon',
          '.kml': 'application/vnd.google-earth.kml+xml',
          '.kmz': 'application/vnd.google-earth.kmz',
          '.glb': 'model/gltf-binary',
          '.gltf': 'model/gltf+json',
          '.obj': 'model/obj',
          '.mtl': 'model/mtl',
          '.txt': 'text/plain; charset=utf-8'
        };
        const contentType = mimeTypes[ext] || 'application/octet-stream';
        const headers = {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Private-Network': 'true'
        };
        if (ext === '.html' || ext === '.js' || ext === '.css' || ext === '.json') {
          headers['Cache-Control'] = 'no-cache, no-store, must-revalidate, max-age=0';
          headers['Pragma'] = 'no-cache';
          headers['Expires'] = '0';
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(safePath).pipe(res);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Endpoint not found' }));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  }
};

// Create HTTP and HTTPS Servers
const server = http.createServer(handleHttpRequest);
const httpsServer = (!isNoHttps && tlsCredentials) ? https.createServer({
  key: tlsCredentials.key,
  cert: tlsCredentials.cert
}, handleHttpRequest) : null;

// Setup Interactive CLI Keyboard Shortcuts
if (process.stdin.isTTY) {
  readline.emitKeypressEvents(process.stdin);
  try {
    process.stdin.setRawMode(true);
    process.stdin.on('keypress', async (str, key) => {
      if (!key) return;

      if ((key.ctrl && key.name === 'c') || key.name === 'q') {
        if (dashboardInstance) dashboardInstance.stop();
        console.log(`\n${colors.yellow}[*] Stopping Aalaapi Sky Companion Bridge...${colors.reset}`);
        stopScanners();
        setTimeout(() => process.exit(0), 600);
        return;
      }
      if (key.name === 'b') {
        toggleBleScanner();
        return;
      }
      if (key.name === 'w') {
        toggleWifiScanner();
        return;
      }
      if (key.name === 'p') {
        toggleRfScanProfile();
        return;
      }
      if (key.name === 'l') {
        if (dashboardInstance) {
          dashboardInstance.setMode(dashboardInstance.mode === 'logs' ? 'top' : 'logs');
        }
        return;
      }
      if (key.name === 'h') {
        if (dashboardInstance) {
          dashboardInstance.setMode(dashboardInstance.mode === 'help' ? 'top' : 'help');
        }
        return;
      }
      if (key.name === 'escape' || key.name === 'esc') {
        if (dashboardInstance && dashboardInstance.mode !== 'top') {
          dashboardInstance.setMode('top');
        }
        return;
      }
      if (key.name === 'c') {
        if (dashboardInstance) {
          dashboardInstance.clearAndRealign();
        } else {
          bridgeMetrics.reset();
          console.clear();
          printStartupBanner();
        }
        return;
      }
      if (['s', 'a', 'm', 'f', 'r'].includes(key.name) && dashboardInstance) {
        dashboardInstance.setMode('logs');
      }
      if (key && key.name === 's') {
        console.log(`\n${colors.cyan}[*] Probing DJI RC 2 controller status...${colors.reset}`);
        const st = await checkRc2Status();
        if (st.connected) {
          logSuccess('[RC 2 STATUS]', `Device: ${st.deviceName || 'DJI RC 2'} (Waypoint storage: ${st.waypointReady ? 'Ready' : 'Missing'})`);
          if (st.activeMissions && st.activeMissions.length > 0) {
            console.log(`    ${colors.white}Missions:${colors.reset} ${st.activeMissions.join(', ')}`);
          }
        } else {
          logWarn('[RC 2 STATUS]', 'DJI RC 2 is not currently connected over USB MTP.');
        }
      }
      if (key && key.name === 'a') {
        console.log(`\n${colors.cyan}[*] Probing Manned Aircraft ADS-B Airspace Status...${colors.reset}`);
        const hw = adsbTracker.detectHardware();
        console.log(`    ${colors.bold}USB Hardware:${colors.reset} ${hw.deviceName || 'None'} [${hw.driverStatus}] - ${hw.details}`);
        const st = adsbTracker.getStatus();
        const connStr = st.connected ? (colors.green + `Connected (${st.tcpHost}:${st.tcpPort}) [${st.driverType}]`) : (colors.yellow + 'Waiting on ' + st.tcpHost + ':' + st.tcpPort);
        console.log(`    ${colors.bold}dump1090 Stream:${colors.reset} ${connStr}${colors.reset}`);
        console.log(`    ${colors.bold}Traffic:${colors.reset} ${st.totalPackets} packets received | ${st.activeAircraftCount} active aircraft in memory`);
      }
      if (key && key.name === 'm') {
        console.log(`\n${colors.cyan}[*] Probing Map Tile Cache Status...${colors.reset}`);
        const st = tileCache.getStats();
        console.log(`    ${colors.bold}Tiles Cached:${colors.reset} ${st.totalFiles.toLocaleString()} files (${st.totalSizeMb} MB / ${st.maxSizeMb} MB cap)`);
        console.log(`    ${colors.bold}Performance:${colors.reset} ${st.hitCount} hits, ${st.missCount} misses (${st.hitRatePercent}% hit rate) | ${st.bypassCount} live bypassed | ${st.lruPruneCount} LRU evictions`);
        console.log(`    ${colors.bold}Storage Dir:${colors.reset} ${st.cacheDir}`);
      }
      if (key && key.name === 'f') {
        console.log(`\n${colors.cyan}[*] Scanning cached flight logs in ${LATEST_DIR}...${colors.reset}`);
        if (fs.existsSync(LATEST_DIR)) {
          const files = fs.readdirSync(LATEST_DIR).filter(f => f.startsWith('FlightRecord_') && f.endsWith('.txt'));
          if (files.length === 0) {
            console.log(`    ${colors.gray}No flight logs currently cached in ${LATEST_DIR}${colors.reset}`);
          } else {
            files.forEach(f => {
              const sz = Math.round(fs.statSync(path.join(LATEST_DIR, f)).size / 1024);
              console.log(`    ${colors.green}•${colors.reset} ${f} (${sz} KB)`);
            });
          }
        }
      }
      if (key && key.name === 'r') {
        console.log(`\n${colors.cyan}[*] Probing Dual-Mode Airspace Radar (Wi-Fi + BLE)...${colors.reset}`);
        const active = airspaceTracker.getActiveDrones();
        if (active.length === 0) {
          console.log(`    ${colors.yellow}No active drones detected in local airspace.${colors.reset}`);
          console.log(`    ${colors.gray}Injecting simulated DJI Mini 4 Pro Remote ID broadcast test packet...${colors.reset}`);
          const syn = createSyntheticOdidPayload({ uasId: '1581F4TEST-M4P', lat: 41.3217, lon: -88.9945, alt: 35.0, heading: 45 });
          const drone = airspaceTracker.processAdvertisement({ mac: 'FA:0B:BC:15:81:F4', rssi: -58, rawPayload: syn });
          logSuccess('[REMOTE ID]', `Detected: ${drone.model} [${drone.uasId}] at (${drone.latitude}, ${drone.longitude}) alt: ${drone.altitudeGeodetic}m`);
        } else {
          console.log(`    ${colors.green}Active Airspace Drones (${active.length}):${colors.reset}`);
          active.forEach(d => {
            const posPart = d.latitude ? `Pos: ${d.latitude}, ${d.longitude}` : (d.transport ? `${d.transport}` : 'RF Beacon Detected');
            const altPart = d.altitudeGeodetic !== null ? ` — Alt: ${d.altitudeGeodetic}m MSL` : '';
            console.log(`    ${colors.green}•${colors.reset} ${d.model} (${d.uasId}) — ${posPart}${altPart} — On: ${d.uptimeFormatted || (d.uptimeSec + 's')} (${d.packetCount} pkts) — RSSI: ${d.rssi} dBm`);
          });
        }
      }
    });
  } catch (e) {}
}

function killPortPid(port) {
  return companionDriver.killPortProcess(port);
}

async function killExistingCompanion(port) {
  return new Promise((resolve) => {
    let handled = false;
    const finish = () => {
      if (!handled) {
        handled = true;
        clearTimeout(connectTimer);
        resolve();
      }
    };

    const connectTimer = setTimeout(() => {
      if (!handled) {
        try { req.destroy(); } catch (e) {}
        killPortPid(port).then(finish);
      }
    }, 400);

    const req = http.request({
      hostname: '127.0.0.1',
      port: port,
      path: '/api/shutdown',
      method: 'POST',
      timeout: 1000
    }, (res) => {
      if (res.statusCode === 200) {
        setTimeout(finish, 400);
      } else {
        killPortPid(port).then(finish);
      }
    });

    req.on('error', () => {
      killPortPid(port).then(finish);
    });

    upstreamSocketPool.trackRequest(req);
    req.on('timeout', () => {
      req.destroy();
      killPortPid(port).then(finish);
    });

    req.end();
  });
}

function startDashboard() {
  dashboardInstance = new Dashboard({
    version: VERSION,
    port: PORT,
    httpsPort: httpsServer ? HTTPS_PORT : null,
    mdnsHost: mdnsService ? mdnsService.fqdnHost : 'aalaapi-sky.local',
    startTime: bridgeStartTime,
    metrics: bridgeMetrics,
    getRc2Status: () => cachedRc2Status || { connected: false },
    getAdsbStatus: () => {
      const base = (typeof adsbTracker !== 'undefined' && adsbTracker.getStatus)
        ? adsbTracker.getStatus()
        : { connected: false, tcpPort: 30003, activeAircraftCount: 0 };
      return {
        ...base,
        engine: rustAdsbActive ? 'rust' : (base.connected ? 'dump1090' : null),
        rustBinaryAvailable: !!resolveRustAdsbBinary(),
        tuner: rustAdsbTuner || null
      };
    },
    getRemoteIdStatus: () => ({ activeCount: (typeof airspaceTracker !== 'undefined' && airspaceTracker.getActiveDrones) ? airspaceTracker.getActiveDrones().length : 0 }),
    getRtmpStatus: () => (typeof videoService !== 'undefined' && videoService.getRtmpStatus) ? videoService.getRtmpStatus() : null,
    getScannerStatus: () => getScannerStatus(),
    getTileCacheStats: () => (typeof tileCache !== 'undefined' && tileCache.getStats) ? tileCache.getStats() : { totalFiles: 0, sizeMb: 0, maxSizeMb: 2048, hitRatePercent: 0, lruPruneCount: 0, bypassCount: 0 },
    getDbStats: () => (typeof dbBackupManager !== 'undefined' && dbBackupManager.getCompactSummary) ? dbBackupManager.getCompactSummary() : null,
    getClientCounts: () => {
      const sseObj = typeof getSseClientsCount === 'function' ? getSseClientsCount() : {};
      return {
        sseTotal: typeof sseObj.total === 'number' ? sseObj.total : 0,
        sseStatus: typeof sseStatusClients !== 'undefined' ? sseStatusClients.size : 0,
        sseUnified: typeof sseUnifiedClients !== 'undefined' ? sseUnifiedClients.size : 0,
        sseAirspace: typeof sseAirspaceClients !== 'undefined' ? sseAirspaceClients.size : 0,
        sseRemoteId: typeof sseRemoteIdClients !== 'undefined' ? sseRemoteIdClients.size : 0,
        sseMedia: typeof sseMediaProgressClients !== 'undefined' ? sseMediaProgressClients.size : 0,
        mcpCount: typeof mcpSseClients !== 'undefined' ? mcpSseClients.size : 0,
        events: typeof sseBroadcastMetrics !== 'undefined' ? { ...sseBroadcastMetrics } : { status: 0, airspace: 0, remoteId: 0, progress: 0, total: 0 }
      };
    }
  });

  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;

  console.log = (...args) => {
    const line = args.map(a => (typeof a === 'string' ? a : (a instanceof Error ? a.stack : JSON.stringify(a)))).join(' ');
    if (dashboardInstance) {
      dashboardInstance.pushLog(line);
      if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
    } else {
      origLog(...args);
    }
  };

  console.warn = (...args) => {
    const line = args.map(a => (typeof a === 'string' ? a : (a instanceof Error ? a.stack : JSON.stringify(a)))).join(' ');
    if (dashboardInstance) {
      dashboardInstance.pushLog(line);
      if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
    } else {
      origWarn(...args);
    }
  };

  console.error = (...args) => {
    const line = args.map(a => (typeof a === 'string' ? a : (a instanceof Error ? a.stack : JSON.stringify(a)))).join(' ');
    if (dashboardInstance) {
      dashboardInstance.pushLog(line);
      if (dashboardInstance.mode === 'logs') dashboardInstance.draw();
    } else {
      origError(...args);
    }
  };

  dashboardInstance.start();
}

if (require.main === module) {
  (async () => {
    resetStartupBreadcrumbLog();
    scannerConfig = resolveScannerConfig();
    logStartupBreadcrumb('CONFIG', JSON.stringify(scannerConfig));

    // Check for known-sensitive combo Wi-Fi/BT adapters (e.g., MediaTek MT7921)
    wirelessAdapterGuard = companionDriver.detectSensitiveWirelessAdapters();
    if (wirelessAdapterGuard.detected) {
      logStartupBreadcrumb('ADAPTER_GUARD', `${wirelessAdapterGuard.guardLabel}: ${wirelessAdapterGuard.adapters.join(', ')}`);
      logWarn('[ADAPTER GUARD]', `Detected ${wirelessAdapterGuard.adapters.join(', ')} (${wirelessAdapterGuard.guardLabel}). Using passive/staggered RF scanning defaults for driver stability.`);
    }

    // Check and kill any previously running companion instance on the target port
    logStartupBreadcrumb('KILL_EXISTING', `port=${PORT}`);
    await killExistingCompanion(PORT);

    // If an existing companion process was holding locks during module load, re-initialize databases now
    logStartupBreadcrumb('DATABASES', 'init');
    if (!checklistDb.db) checklistDb.init();
    if (!diagDb.db) diagDb.init();

    // Initial status check & adaptive background polling
    // 8s when RC 2 is connected, 12s when unplugged (prevents continuous powershell.exe CPU saturation)
    logStartupBreadcrumb('RC2_STATUS', 'initial_check');
    updateRc2Status();
    let statusPollingTimer = null;
    const scheduleNextStatusCheck = () => {
      const intervalMs = (cachedRc2Status && cachedRc2Status.connected) ? 8000 : 12000;
      statusPollingTimer = setTimeout(async () => {
        await updateRc2Status();
        scheduleNextStatusCheck();
      }, intervalMs);
    };
    scheduleNextStatusCheck();

    // Handle RFC 6455 WebSocket upgrades for video casting
    server.on('upgrade', (req, socket, head) => {
      try {
        const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        if (u.pathname === '/api/video/stream') {
          videoService.handleUpgrade(req, socket, head);
        } else {
          socket.destroy();
        }
      } catch (_) {
        socket.destroy();
      }
    });

    if (!scannerConfig.safeMode) {
      logStartupBreadcrumb('VIDEO_SERVICE', 'start');
      videoService.start();
    } else {
      logStartupBreadcrumb('VIDEO_SERVICE', 'skipped_safe_mode');
      logWarn('[SAFE MODE]', 'Skipping eager Python video worker and RF scanners on startup.');
    }
    logStartupBreadcrumb('RTMP_SERVER', 'start');
    videoService.startRtmp().catch(err => console.warn('Could not bind RTMP port 1935:', err.message));

    if (videoService.rtmpServer) {
      videoService.rtmpServer.on('publisher_connect', (info) => {
        if (typeof dashboard !== 'undefined' && dashboard.pushLog) {
          dashboard.pushLog(`[RTMP] Stream connected: ${info.remoteAddress} -> ${info.streamPath}`);
        }
        broadcastCompanionStatus();
      });

      videoService.rtmpServer.on('publisher_disconnect', (info) => {
        if (typeof dashboard !== 'undefined' && dashboard.pushLog) {
          dashboard.pushLog(`[RTMP] Stream disconnected: ${info.streamPath}`);
        }
        broadcastCompanionStatus();
      });

      videoService.rtmpServer.on('publisher_collision', (info) => {
        const warnMsg = `Stream conflict: ${info.rejectedPublisherIp} rejected (${info.message})`;
        if (typeof dashboard !== 'undefined' && dashboard.pushLog) {
          dashboard.pushLog(`[RTMP] ${warnMsg}`);
        }
        logWarn('RTMP', warnMsg);
        broadcastCompanionStatus();
      });
    }
    const isPlain = process.argv.includes('--plain') ||
                    process.env.AALAAPI_PLAIN === '1' ||
                    process.argv.includes('--stdio') ||
                    process.argv.includes('--mcp') ||
                    !process.stdout.isTTY ||
                    !process.stdin.isTTY;

    let uiStarted = false;
    function triggerUiStart() {
      if (uiStarted) return;
      uiStarted = true;
      if (!isPlain) {
        startDashboard();
      } else {
        printStartupBanner();
      }

      if (process.argv.includes('--stdio') || process.argv.includes('--mcp')) {
        mcpServer.startStdio();
      }
    }

    // Start Bonjour / mDNS Service Responder
    if (mdnsService && typeof mdnsService.start === 'function') {
      try {
        logStartupBreadcrumb('MDNS', 'start');
        mdnsService.start();
      } catch (err) {
        logWarn('MDNS', `Could not start Bonjour mDNS responder: ${err.message}`);
      }
    }

    function scheduleStaggeredRfScanners() {
      startRustAdsbDaemon();
      if (scannerConfig.enableBle && companionDriver.supportsNativeBleScanner()) {
        bleScannerPending = true;
        bleStaggerTimer = setTimeout(() => {
          bleStaggerTimer = null;
          if (scannerConfig.enableBle) {
            startBleScanner();
            if (dashboardInstance) dashboardInstance.draw();
          } else {
            bleScannerPending = false;
          }
        }, 2000);
        if (typeof bleStaggerTimer.unref === 'function') bleStaggerTimer.unref();
      }
      if (scannerConfig.enableWifi && companionDriver.supportsNativeWifiScanner()) {
        wifiScannerPending = true;
        wifiStaggerTimer = setTimeout(() => {
          wifiStaggerTimer = null;
          if (scannerConfig.enableWifi) {
            startWifiScanner();
            if (dashboardInstance) dashboardInstance.draw();
          } else {
            wifiScannerPending = false;
          }
        }, 4000);
        if (typeof wifiStaggerTimer.unref === 'function') wifiStaggerTimer.unref();
      }
    }

    // Start HTTP Server (unless in HTTPS-only mode)
    if (!isHttpsOnly) {
      logStartupBreadcrumb('HTTP_LISTEN', `port=${PORT}`);
      server.listen(PORT, '0.0.0.0', () => {
        logStartupBreadcrumb('HTTP_READY', `port=${PORT}`);
        triggerUiStart();
        scheduleStaggeredRfScanners();
      });
    }

    // Start HTTPS Server for Google AI Studio & Secure Contexts
    if (httpsServer) {
      logStartupBreadcrumb('HTTPS_LISTEN', `port=${HTTPS_PORT}`);
      httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
        logStartupBreadcrumb('HTTPS_READY', `port=${HTTPS_PORT}`);
        if (isHttpsOnly) {
          triggerUiStart();
          scheduleStaggeredRfScanners();
        }
      });
    }
  })();
}

module.exports = {
  server,
  shouldStartRustAdsb,
  PS_MTP_HELPERS,
  setCorsHeaders,
  checkRc2Status,
  transferToRc2,
  pullFromRc2,
  extractLatestFlight,
  listRc2FlightLogs,
  pullRc2FlightLogs,
  classifyDroneStorageDevice,
  detectMediaDevices,
  pullMediaPhotos,
  scanPhotoFiducials,
  loadOrRecoverManifest,
  getMediaPullProgress,
  computeFileMd5,
  validateImageHeader,
  extractMpfPreview,
  extractExifThumbnail,
  extractDjiXmpMetadata,
  parseDjiDewarpData,
  classifyDjiRtkFlag,
  stopScanners,
  killExistingCompanion,
  getLanAddresses,
  getDjiApiKey,
  saveDjiApiKey,
  maskApiKey,
  getAdsbConfig,
  saveAdsbConfig,
  resolveScannerConfig,
  logStartupBreadcrumb,
  resetStartupBreadcrumbLog,
  getScannerStatus,
  loadCompanionConfig,
  saveWorkingAdsbConnection,
  probeAdsbHost,
  probeTcpPort,
  decryptFlightRecordWithDjiCli,
  extractWireframe: wireframeEngine.extractWireframe,
  wireframeEngine,
  stitcherEngine,
  aiMeshEngine,
  packageInspectionArchive,
  adsbTracker,
  getSseAirspaceClientsCount,
  getSseClientsCount,
  sseBroadcastMetrics,
  sseAirspaceClients,
  sseRemoteIdClients,
  sseStatusClients,
  sseMediaProgressClients,
  sseUnifiedClients,
  mcpSseClients,
  mcpServer,
  broadcastRemoteIdAirspace,
  broadcastCompanionStatus,
  broadcastMediaProgress,
  updateMediaPullProgress,
  videoService,
  VideoService,
  tileCache,
  TileCacheManager,
  telemetryBuffer,
  AmbientTelemetryBuffer,
  fetchUpstreamBinary,
  bridgeMetrics,
  Dashboard,
  authDb,
  AuthDatabase,
  isAuthRequired,
  isPublicAuthEndpoint,
  getGoogleClientId,
  saveGoogleClientId,
  broadcastAuthUpdate,
  mdnsService,
  MdnsService,
  get VERSION() {
    try {
      const p = path.join(__dirname, '../../package.json');
      if (fs.existsSync(p)) {
        const d = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (d && d.version) return d.version;
      }
    } catch (_) {}
    return VERSION;
  },
  PORT,
  HTTPS_PORT,
  httpsServer,
  tlsCredentials,
  buildOpenApiSpec
};

