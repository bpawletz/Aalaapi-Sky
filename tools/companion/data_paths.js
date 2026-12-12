/**
 * tools/companion/data_paths.js
 * Centralized Companion Bridge Data Directory resolver, Node Identity manager,
 * OneDrive/cloud-sync conflict detector, and SQLite storage size telemetry helpers.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const LEGACY_SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');

function getCliArgValue(flag, argv = process.argv) {
  if (!Array.isArray(argv)) return null;
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) {
    const val = argv[idx + 1];
    if (val && !val.startsWith('-')) return val;
  }
  const prefix = `${flag}=`;
  const eqArg = argv.find(a => typeof a === 'string' && a.startsWith(prefix));
  if (eqArg) return eqArg.slice(prefix.length);
  return null;
}

/**
 * Returns the recommended local (non-cloud-synced) data directory for this OS.
 */
function getRecommendedDataDir() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'AalaapiSky', 'data');
  }
  return path.join(os.homedir(), '.aalaapi', 'data');
}

/**
 * Detects whether a directory path resides inside a cloud-synced folder
 * (OneDrive, Dropbox, Google Drive, iCloud, Box) where live SQLite WAL files
 * are prone to lock errors and fork conflicts.
 */
function isCloudSyncedPath(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const normalized = dirPath.replace(/\\/g, '/').toLowerCase();
  return /\/(onedrive|onedrive\s*-\s*[^/]+|dropbox|google\s*drive|icloud\s*drive|mobile\s*documents|box\s*sync)(\/|$)/i.test(normalized);
}

/**
 * Reads dataDir from ~/.aalaapi/companion_config.json if configured.
 */
function readConfiguredDataDir() {
  try {
    if (fs.existsSync(PERSISTENT_CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(PERSISTENT_CONFIG_FILE, 'utf8'));
      if (cfg && typeof cfg.dataDir === 'string' && cfg.dataDir.trim()) {
        return path.resolve(cfg.dataDir.trim());
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Resolves the active Companion data directory following strict precedence:
 * 1. Explicit options.dataDir
 * 2. CLI --data-dir <path>
 * 3. Environment variable AALAAPI_DATA_DIR
 * 4. ~/.aalaapi/companion_config.json -> dataDir
 * 5. Legacy fallback: <repo>/scratch
 */
function resolveDataDir(options = {}) {
  if (options.dataDir && typeof options.dataDir === 'string' && options.dataDir.trim()) {
    return path.resolve(options.dataDir.trim());
  }
  const cliDir = getCliArgValue('--data-dir', options.argv || process.argv);
  if (cliDir && cliDir.trim()) {
    return path.resolve(cliDir.trim());
  }
  const envDir = (options.env || process.env).AALAAPI_DATA_DIR;
  if (envDir && envDir.trim()) {
    return path.resolve(envDir.trim());
  }
  const configuredDir = readConfiguredDataDir();
  if (configuredDir) {
    return configuredDir;
  }
  return LEGACY_SCRATCH_DIR;
}

/**
 * Returns all resolved Companion database and storage paths for a given dataDir.
 */
function getCompanionPaths(options = {}) {
  const dataDir = resolveDataDir(options);
  return {
    dataDir,
    missionsDbPath: path.join(dataDir, 'missions.db'),
    authDbPath: path.join(dataDir, 'auth.db'),
    checklistDbPath: path.join(dataDir, 'checklist.db'),
    archivesDir: path.join(dataDir, 'mission_archives'),
    backupsDir: path.join(dataDir, 'backups'),
    mediaDir: path.join(dataDir, 'media_cache'),
    stagingDir: path.join(dataDir, 'companion_staging'),
    latestFlightDir: path.join(dataDir, 'latest_flight'),
    flightLogsDir: path.join(dataDir, 'rc2_flight_logs'),
    nodeIdentityPath: path.join(dataDir, 'node_identity.json'),
    isCloudSynced: isCloudSyncedPath(dataDir),
    recommendedDataDir: getRecommendedDataDir(),
    isLegacyScratch: path.resolve(dataDir) === path.resolve(LEGACY_SCRATCH_DIR)
  };
}

/**
 * Loads or creates a persistent unique node identity for this Companion instance.
 */
function getOrCreateNodeIdentity(dataDir = resolveDataDir()) {
  const identityPath = path.join(dataDir, 'node_identity.json');
  try {
    if (fs.existsSync(identityPath)) {
      const parsed = JSON.parse(fs.readFileSync(identityPath, 'utf8'));
      if (parsed && typeof parsed.nodeId === 'string' && parsed.nodeId.trim()) {
        return {
          nodeId: parsed.nodeId.trim(),
          hostname: parsed.hostname || os.hostname(),
          createdAt: parsed.createdAt || new Date().toISOString()
        };
      }
    }
  } catch (_) {}

  const identity = {
    nodeId: `node_${crypto.randomUUID()}`,
    hostname: os.hostname(),
    createdAt: new Date().toISOString()
  };

  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    fs.writeFileSync(identityPath, JSON.stringify(identity, null, 2), 'utf8');
  } catch (_) {}

  return identity;
}

/**
 * Measures a SQLite database file and its active -wal / -shm journal files.
 */
function getSqliteFileSize(dbPath) {
  const statSize = (p) => {
    try {
      if (p && fs.existsSync(p)) {
        return fs.statSync(p).size || 0;
      }
    } catch (_) {}
    return 0;
  };
  const exists = Boolean(dbPath && fs.existsSync(dbPath));
  const mainBytes = statSize(dbPath);
  const walBytes = statSize(`${dbPath}-wal`);
  const shmBytes = statSize(`${dbPath}-shm`);
  let modifiedAt = null;
  try {
    if (exists) {
      modifiedAt = fs.statSync(dbPath).mtime.toISOString();
    }
  } catch (_) {}

  return {
    path: dbPath,
    exists,
    mainBytes,
    walBytes,
    shmBytes,
    totalBytes: mainBytes + walBytes + shmBytes,
    modifiedAt
  };
}

/**
 * Computes total size and file count of a directory recursively (safe, bounded depth).
 */
function getDirectorySize(dirPath, maxDepth = 4) {
  let totalBytes = 0;
  let fileCount = 0;
  if (!dirPath || !fs.existsSync(dirPath)) {
    return { totalBytes: 0, fileCount: 0, exists: false };
  }

  const walk = (currentDir, depth) => {
    if (depth > maxDepth) return;
    let entries = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          totalBytes += fs.statSync(fullPath).size || 0;
          fileCount++;
        } catch (_) {}
      }
    }
  };

  walk(dirPath, 0);
  return { totalBytes, fileCount, exists: true };
}

/**
 * Detects potential OneDrive/cloud-sync conflict copies of Companion SQLite DBs
 * in the active data directory (e.g., missions-TABLET-JUPG0168.db).
 */
function detectConflictDbFiles(dataDir = resolveDataDir()) {
  const conflicts = [];
  if (!dataDir || !fs.existsSync(dataDir)) return conflicts;
  try {
    const entries = fs.readdirSync(dataDir);
    const conflictPattern = /^(missions|auth|checklist)[-_].+\.db$/i;
    for (const name of entries) {
      if (conflictPattern.test(name) && !/^test_/i.test(name)) {
        const fullPath = path.join(dataDir, name);
        try {
          const st = fs.statSync(fullPath);
          if (st.isFile() && st.size > 0) {
            const dbType = name.toLowerCase().startsWith('auth')
              ? 'auth'
              : (name.toLowerCase().startsWith('checklist') ? 'checklist' : 'missions');
            conflicts.push({
              filename: name,
              path: fullPath,
              dbType,
              sizeBytes: st.size,
              modifiedAt: st.mtime.toISOString()
            });
          }
        } catch (_) {}
      }
    }
  } catch (_) {}
  return conflicts;
}

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

module.exports = {
  LEGACY_SCRATCH_DIR,
  PERSISTENT_CONFIG_DIR,
  PERSISTENT_CONFIG_FILE,
  getCliArgValue,
  getRecommendedDataDir,
  isCloudSyncedPath,
  readConfiguredDataDir,
  resolveDataDir,
  getCompanionPaths,
  getOrCreateNodeIdentity,
  getSqliteFileSize,
  getDirectorySize,
  detectConflictDbFiles,
  formatBytes
};
