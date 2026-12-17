/**
 * tools/companion/db_backup_manager.js
 * Hot Atomic SQLite Backup, Portable ZIP Bundle Packaging, Merge/Replace Restore,
 * Standalone Conflict-DB Merge, and Live Data Directory Migration.
 * Zero external npm dependencies (uses Node.js built-ins: node:sqlite, node:zlib, node:crypto).
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_) {}

const {
  PERSISTENT_CONFIG_DIR,
  PERSISTENT_CONFIG_FILE,
  getCompanionPaths,
  getOrCreateNodeIdentity,
  getDirectorySize,
  detectConflictDbFiles,
  formatBytes,
  isCloudSyncedPath
} = require('./data_paths.js');
const { isCorruptionError } = require('./sqlite_resilience.js');

// ─── Minimal Zero-Dependency Standard PKZIP Writer & Reader ──────────────────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Builds a standard ZIP Buffer from an array of { name: string, data: Buffer }.
 */
function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameStr = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBuf = Buffer.from(nameStr, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || '');
    const crc = crc32(rawBuf);

    // Use deflate when beneficial, store for tiny or already-compressed files
    const alreadyCompressed = /\.(jpg|jpeg|png|webp|zip|gz|mp4)$/i.test(nameStr);
    let compBuf = rawBuf;
    let method = 0; // Store
    if (!alreadyCompressed && rawBuf.length > 64) {
      const deflated = zlib.deflateRawSync(rawBuf, { level: 6 });
      if (deflated.length < rawBuf.length) {
        compBuf = deflated;
        method = 8; // Deflate
      }
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Extracts entries from a standard ZIP Buffer -> Map<name, Buffer>.
 */
function extractZipBuffer(zipBuf) {
  const entries = new Map();
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('Invalid ZIP buffer');
  }

  // Locate End of Central Directory (EOCD)
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: EOCD signature not found');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  let cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx++) {
    if (zipBuf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory header');
    }
    const method = zipBuf.readUInt16LE(cdOffset + 10);
    const expectedCrc = zipBuf.readUInt32LE(cdOffset + 16);
    const compSize = zipBuf.readUInt32LE(cdOffset + 20);
    const nameLen = zipBuf.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuf.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuf.readUInt16LE(cdOffset + 32);
    const localOffset = zipBuf.readUInt32LE(cdOffset + 42);
    const name = zipBuf.toString('utf8', cdOffset + 46, cdOffset + 46 + nameLen);

    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Corrupt ZIP local header for ${name}`);
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);

    let rawData;
    if (method === 0) {
      rawData = Buffer.from(compSlice);
    } else if (method === 8) {
      rawData = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }

    if (crc32(rawData) !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch for ${name}`);
    }
    entries.set(name, rawData);
  }

  return entries;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isNewerLww(incomingUpdatedAt, incomingNodeId, existingUpdatedAt, existingNodeId) {
  if (!existingUpdatedAt) return true;
  if (!incomingUpdatedAt) return false;
  if (incomingUpdatedAt > existingUpdatedAt) return true;
  if (incomingUpdatedAt < existingUpdatedAt) return false;
  return String(incomingNodeId || '') > String(existingNodeId || '');
}

// ─── Backup & Restore Manager ─────────────────────────────────────────────────

class DbBackupManager {
  constructor({ diagDb, authDb, checklistDb, dataDir = null, onEvent = null } = {}) {
    this.diagDb = diagDb;
    this.authDb = authDb;
    this.checklistDb = checklistDb;
    this.customDataDir = dataDir;
    this.onEvent = typeof onEvent === 'function' ? onEvent : (() => {});
  }

  getPaths() {
    const resolvedDir = this.customDataDir || (this.diagDb?.dbPath ? path.dirname(this.diagDb.dbPath) : null);
    return getCompanionPaths(resolvedDir ? { dataDir: resolvedDir } : {});
  }

  getNodeIdentity() {
    return getOrCreateNodeIdentity(this.getPaths().dataDir);
  }

  /**
   * Comprehensive storage & DB size telemetry for /api/db/status, /api/status, and CLI dashboard.
   */
  getStorageStatus() {
    const paths = this.getPaths();
    const identity = this.getNodeIdentity();

    const missionsStats = this.diagDb ? this.diagDb.getStats() : { name: 'missions.db', totalBytes: 0, mainBytes: 0, walBytes: 0, shmBytes: 0, exists: false, counts: {} };
    const authStats = this.authDb ? this.authDb.getStats() : { name: 'auth.db', totalBytes: 0, mainBytes: 0, walBytes: 0, shmBytes: 0, exists: false, counts: {} };
    const checklistStats = this.checklistDb ? this.checklistDb.getStats() : { name: 'checklist.db', totalBytes: 0, mainBytes: 0, walBytes: 0, shmBytes: 0, exists: false, counts: {} };

    const totalDbBytes = (missionsStats.totalBytes || 0) + (authStats.totalBytes || 0) + (checklistStats.totalBytes || 0);

    const archivesSize = getDirectorySize(paths.archivesDir, 2);
    const backupsSize = getDirectorySize(paths.backupsDir, 2);
    const mediaSize = getDirectorySize(paths.mediaDir, 3);
    const flightLogsSize = getDirectorySize(paths.flightLogsDir, 2);

    const metadataEstimate = totalDbBytes;
    const thumbnailsEstimate = totalDbBytes + mediaSize.totalBytes;
    const fullEstimate = totalDbBytes + mediaSize.totalBytes + archivesSize.totalBytes + flightLogsSize.totalBytes;

    const conflicts = detectConflictDbFiles(paths.dataDir).map(c => ({
      ...c,
      formattedSize: formatBytes(c.sizeBytes)
    }));

    const backups = this.listBackups();

    const lastRecoveries = [
      missionsStats.lastRecovery,
      authStats.lastRecovery,
      checklistStats.lastRecovery
    ].filter(Boolean);

    return {
      nodeId: identity.nodeId,
      hostname: identity.hostname,
      dataDir: paths.dataDir,
      recommendedDataDir: paths.recommendedDataDir,
      isCloudSynced: paths.isCloudSynced,
      isLegacyScratch: paths.isLegacyScratch,
      totalDbBytes,
      formattedTotalDbSize: formatBytes(totalDbBytes),
      databases: {
        missions: { ...missionsStats, formattedSize: formatBytes(missionsStats.totalBytes) },
        auth: { ...authStats, formattedSize: formatBytes(authStats.totalBytes) },
        checklist: { ...checklistStats, formattedSize: formatBytes(checklistStats.totalBytes) }
      },
      sidecars: {
        archives: { ...archivesSize, formattedSize: formatBytes(archivesSize.totalBytes) },
        backups: { ...backupsSize, formattedSize: formatBytes(backupsSize.totalBytes) },
        mediaCache: { ...mediaSize, formattedSize: formatBytes(mediaSize.totalBytes) },
        flightLogs: { ...flightLogsSize, formattedSize: formatBytes(flightLogsSize.totalBytes) }
      },
      estimatedScopeSizes: {
        metadata: { bytes: metadataEstimate, formatted: formatBytes(metadataEstimate) },
        thumbnails: { bytes: thumbnailsEstimate, formatted: formatBytes(thumbnailsEstimate) },
        full: { bytes: fullEstimate, formatted: formatBytes(fullEstimate) }
      },
      conflictFiles: conflicts,
      lastRecoveries,
      backups
    };
  }

  /**
   * Compact summary for /api/status and top_dashboard.js (fast, zero directory recursion).
   */
  getCompactSummary() {
    const paths = this.getPaths();
    const identity = this.getNodeIdentity();
    const m = this.diagDb ? this.diagDb.getStats() : { totalBytes: 0, counts: {} };
    const a = this.authDb ? this.authDb.getStats() : { totalBytes: 0, counts: {} };
    const c = this.checklistDb ? this.checklistDb.getStats() : { totalBytes: 0, counts: {} };
    const totalBytes = (m.totalBytes || 0) + (a.totalBytes || 0) + (c.totalBytes || 0);
    return {
      nodeId: identity.nodeId,
      dataDir: paths.dataDir,
      isCloudSynced: paths.isCloudSynced,
      totalBytes,
      formattedTotalSize: formatBytes(totalBytes),
      missionsBytes: m.totalBytes || 0,
      authBytes: a.totalBytes || 0,
      checklistBytes: c.totalBytes || 0,
      missionsCount: m.counts?.missions || 0,
      photosCount: m.counts?.photos || 0,
      checklistsCount: c.counts?.logs || 0,
      usersCount: a.counts?.users || 0
    };
  }

  listBackups() {
    const { backupsDir } = this.getPaths();
    if (!fs.existsSync(backupsDir)) return [];
    try {
      return fs.readdirSync(backupsDir)
        .filter(f => f.endsWith('.zip'))
        .map(filename => {
          const fullPath = path.join(backupsDir, filename);
          const st = fs.statSync(fullPath);
          const scopeMatch = filename.match(/-(metadata|thumbnails|full)\.zip$/i);
          return {
            filename,
            sizeBytes: st.size,
            formattedSize: formatBytes(st.size),
            scope: scopeMatch ? scopeMatch[1].toLowerCase() : 'metadata',
            createdAt: st.mtime.toISOString()
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (_) {
      return [];
    }
  }

  getBackupFilePath(filename) {
    if (!filename || typeof filename !== 'string') return null;
    const clean = path.basename(filename);
    if (!clean.endsWith('.zip')) return null;
    const fullPath = path.join(this.getPaths().backupsDir, clean);
    return fs.existsSync(fullPath) ? fullPath : null;
  }

  /**
   * Creates an atomic hot backup ZIP bundle via SQLite VACUUM INTO.
   */
  createBackup({ scope = 'metadata', includePasskeys = false, label = '' } = {}) {
    if (!DatabaseSync) {
      throw new Error('node:sqlite is unavailable; cannot create SQLite backup');
    }
    const validScope = ['metadata', 'thumbnails', 'full'].includes(scope) ? scope : 'metadata';
    const paths = this.getPaths();
    const identity = this.getNodeIdentity();
    if (!fs.existsSync(paths.backupsDir)) {
      fs.mkdirSync(paths.backupsDir, { recursive: true });
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-backup-'));
    const entries = [];
    const checksums = {};

    this.onEvent('db_backup_progress', { phase: 'snapshotting', percent: 15, scope: validScope });

    try {
      // 1. Atomic hot snapshot of missions.db
      if (this.diagDb && this.diagDb.ensureDb()) {
        const snapPath = path.join(tmpDir, 'missions.db');
        this.diagDb.vacuumInto(snapPath);
        const buf = fs.readFileSync(snapPath);
        entries.push({ name: 'db/missions.db', data: buf });
        checksums['db/missions.db'] = sha256Hex(buf);
      }

      // 2. Atomic hot snapshot of checklist.db
      if (this.checklistDb && this.checklistDb.ensureDb()) {
        const snapPath = path.join(tmpDir, 'checklist.db');
        this.checklistDb.vacuumInto(snapPath);
        const buf = fs.readFileSync(snapPath);
        entries.push({ name: 'db/checklist.db', data: buf });
        checksums['db/checklist.db'] = sha256Hex(buf);
      }

      // 3. Atomic hot snapshot of auth.db (strip ephemeral auth_sessions; optionally strip passkeys)
      if (this.authDb && this.authDb.ensureDb()) {
        const snapPath = path.join(tmpDir, 'auth.db');
        this.authDb.vacuumInto(snapPath);
        const tempAuth = new DatabaseSync(snapPath);
        try {
          tempAuth.exec('DELETE FROM auth_sessions;');
          if (!includePasskeys) {
            tempAuth.exec('DELETE FROM passkey_credentials;');
          }
          tempAuth.exec('VACUUM;');
        } finally {
          tempAuth.close();
        }
        const buf = fs.readFileSync(snapPath);
        entries.push({ name: 'db/auth.db', data: buf });
        checksums['db/auth.db'] = sha256Hex(buf);
      }

      this.onEvent('db_backup_progress', { phase: 'collecting_media', percent: 55, scope: validScope });

      // 4. Optional media/sidecar collection based on scope
      let mediaFileCount = 0;
      const collectDir = (srcDir, zipPrefix, maxFiles = 500) => {
        if (!srcDir || !fs.existsSync(srcDir)) return;
        const walk = (dir, relBase) => {
          if (mediaFileCount >= maxFiles) return;
          let items = [];
          try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
          for (const item of items) {
            if (mediaFileCount >= maxFiles) break;
            const full = path.join(dir, item.name);
            const rel = relBase ? `${relBase}/${item.name}` : item.name;
            if (item.isDirectory()) {
              walk(full, rel);
            } else if (item.isFile()) {
              try {
                const buf = fs.readFileSync(full);
                const zipName = `${zipPrefix}/${rel}`;
                entries.push({ name: zipName, data: buf });
                checksums[zipName] = sha256Hex(buf);
                mediaFileCount++;
              } catch (_) {}
            }
          }
        };
        walk(srcDir, '');
      };

      if (validScope === 'thumbnails' || validScope === 'full') {
        collectDir(paths.mediaDir, 'media_cache', 1000);
      }
      if (validScope === 'full') {
        collectDir(paths.archivesDir, 'mission_archives', 1000);
        collectDir(paths.flightLogsDir, 'rc2_flight_logs', 500);
      }

      const manifest = {
        format: 'aalaapi-sky-db-backup',
        schemaVersion: 2,
        createdAt: new Date().toISOString(),
        originNodeId: identity.nodeId,
        originHostname: identity.hostname,
        scope: validScope,
        includePasskeys: Boolean(includePasskeys),
        label: label || '',
        mediaFileCount,
        checksums
      };
      const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
      entries.unshift({ name: 'manifest.json', data: manifestBuf });

      this.onEvent('db_backup_progress', { phase: 'packaging', percent: 85, scope: validScope });

      const zipBuf = createZipBuffer(entries);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
      const safeLabel = label ? `-${String(label).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}` : '';
      const filename = `aalaapi-backup-${stamp}${safeLabel}-${validScope}.zip`;
      const outPath = path.join(paths.backupsDir, filename);
      fs.writeFileSync(outPath, zipBuf);

      const result = {
        success: true,
        filename,
        filePath: outPath,
        sizeBytes: zipBuf.length,
        formattedSize: formatBytes(zipBuf.length),
        scope: validScope,
        manifest
      };
      this.onEvent('db_backup_progress', { phase: 'complete', percent: 100, ...result });
      return result;
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  /**
   * Restores from a .zip backup bundle or standalone .db SQLite file.
   * mode: 'merge' (default, LWW non-destructive) or 'replace' (creates safety backup first).
   */
  restoreBackup(sourcePathOrBuffer, { mode = 'merge', filenameHint = '' } = {}) {
    if (!DatabaseSync) {
      throw new Error('node:sqlite is unavailable; cannot restore SQLite backup');
    }
    const validMode = mode === 'replace' ? 'replace' : 'merge';
    const rawBuf = Buffer.isBuffer(sourcePathOrBuffer)
      ? sourcePathOrBuffer
      : fs.readFileSync(sourcePathOrBuffer);

    // Detect raw SQLite file header ("SQLite format 3\0")
    const isRawSqlite = rawBuf.length >= 16 && rawBuf.subarray(0, 15).toString('utf8') === 'SQLite format 3';
    if (isRawSqlite) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-merge-db-'));
      try {
        const tmpDbPath = path.join(tmpDir, path.basename(filenameHint || 'external.db'));
        fs.writeFileSync(tmpDbPath, rawBuf);
        return this.mergeExternalSqliteFile(tmpDbPath);
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    }

    // Standard ZIP backup bundle
    this.onEvent('db_restore_progress', { phase: 'extracting', percent: 15, mode: validMode });
    const entries = extractZipBuffer(rawBuf);
    const manifestBuf = entries.get('manifest.json');
    if (!manifestBuf) {
      throw new Error('Invalid backup bundle: missing manifest.json');
    }
    const manifest = JSON.parse(manifestBuf.toString('utf8'));
    if (manifest.checksums && typeof manifest.checksums === 'object') {
      for (const [entryName, expectedHash] of Object.entries(manifest.checksums)) {
        const entryData = entries.get(entryName);
        if (!entryData) {
          throw new Error(`Backup integrity error: missing file ${entryName}`);
        }
        if (sha256Hex(entryData) !== expectedHash) {
          throw new Error(`Backup integrity error: SHA-256 mismatch for ${entryName}`);
        }
      }
    }

    const paths = this.getPaths();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-restore-'));
    try {
      let safetyBackup = null;
      if (validMode === 'replace') {
        this.onEvent('db_restore_progress', { phase: 'safety_backup', percent: 30, mode: validMode });
        safetyBackup = this.createBackup({ scope: 'metadata', label: 'pre-restore' });
      }

      const summary = {
        success: true,
        mode: validMode,
        originNodeId: manifest.originNodeId || null,
        safetyBackup: safetyBackup ? safetyBackup.filename : null,
        merged: { missions: 0, photos: 0, environmentalReplays: 0, checklistLogs: 0, checklistTemplates: 0, users: 0, mediaFiles: 0 }
      };

      const writeTmp = (entryName, localName) => {
        const buf = entries.get(entryName);
        if (!buf) return null;
        const p = path.join(tmpDir, localName);
        fs.writeFileSync(p, buf);
        return p;
      };

      const missionsSnap = writeTmp('db/missions.db', 'missions.db');
      const checklistSnap = writeTmp('db/checklist.db', 'checklist.db');
      const authSnap = writeTmp('db/auth.db', 'auth.db');

      this.onEvent('db_restore_progress', { phase: 'applying_databases', percent: 60, mode: validMode });

      if (validMode === 'replace') {
        const swapDb = (dbInstance, snapPath, destPath) => {
          if (!dbInstance || !snapPath) return;
          dbInstance.checkpointWal();
          dbInstance.close();
          for (const suffix of ['', '-wal', '-shm']) {
            try { if (fs.existsSync(destPath + suffix)) fs.unlinkSync(destPath + suffix); } catch (_) {}
          }
          fs.copyFileSync(snapPath, destPath);
          dbInstance.reopen(destPath);
        };
        swapDb(this.diagDb, missionsSnap, paths.missionsDbPath);
        swapDb(this.checklistDb, checklistSnap, paths.checklistDbPath);
        swapDb(this.authDb, authSnap, paths.authDbPath);
      } else {
        if (missionsSnap && this.diagDb) {
          const mRes = this._mergeMissionsDb(missionsSnap);
          summary.merged.missions += mRes.missions;
          summary.merged.photos += mRes.photos;
          summary.merged.environmentalReplays += mRes.environmentalReplays;
        }
        if (checklistSnap && this.checklistDb) {
          const cRes = this._mergeChecklistDb(checklistSnap);
          summary.merged.checklistLogs += cRes.logs;
          summary.merged.checklistTemplates += cRes.templates;
        }
        if (authSnap && this.authDb) {
          const aRes = this._mergeAuthDb(authSnap);
          summary.merged.users += aRes.users;
        }
      }

      // Restore bundled media/sidecar files non-destructively
      const prefixMap = [
        ['media_cache/', paths.mediaDir],
        ['mission_archives/', paths.archivesDir],
        ['rc2_flight_logs/', paths.flightLogsDir]
      ];
      for (const [entryName, dataBuf] of entries.entries()) {
        for (const [prefix, targetRoot] of prefixMap) {
          if (entryName.startsWith(prefix)) {
            const rel = entryName.slice(prefix.length);
            if (!rel || rel.includes('..')) continue;
            const outPath = path.join(targetRoot, rel);
            if (validMode === 'replace' || !fs.existsSync(outPath)) {
              fs.mkdirSync(path.dirname(outPath), { recursive: true });
              fs.writeFileSync(outPath, dataBuf);
              summary.merged.mediaFiles++;
            }
          }
        }
      }

      this.onEvent('db_restore_progress', { phase: 'complete', percent: 100, ...summary });
      return summary;
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  /**
   * Non-destructively merges a standalone SQLite .db file (e.g., a OneDrive conflict copy
   * like missions-TABLET-JUPG0168.db) into the matching active Companion DB.
   */
  mergeExternalSqliteFile(externalDbPath, dbType = 'auto') {
    if (!DatabaseSync) throw new Error('node:sqlite is unavailable');
    if (!externalDbPath || !fs.existsSync(externalDbPath)) {
      throw new Error(`External SQLite file not found: ${externalDbPath}`);
    }

    let detectedType = dbType;
    if (detectedType === 'auto') {
      const probe = new DatabaseSync(externalDbPath, { readOnly: true });
      try {
        const tables = new Set(
          probe.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)
        );
        if (tables.has('mission_diagnostics') || tables.has('photo_records')) {
          detectedType = 'missions';
        } else if (tables.has('checklist_logs') || tables.has('checklist_templates')) {
          detectedType = 'checklist';
        } else if (tables.has('pilot_users')) {
          detectedType = 'auth';
        } else {
          throw new Error('Unrecognized SQLite schema: does not match missions, checklist, or auth database');
        }
      } finally {
        probe.close();
      }
    }

    const merged = { missions: 0, photos: 0, environmentalReplays: 0, checklistLogs: 0, checklistTemplates: 0, users: 0 };
    if (detectedType === 'missions') {
      const r = this._mergeMissionsDb(externalDbPath);
      merged.missions = r.missions;
      merged.photos = r.photos;
      merged.environmentalReplays = r.environmentalReplays;
    } else if (detectedType === 'checklist') {
      const r = this._mergeChecklistDb(externalDbPath);
      merged.checklistLogs = r.logs;
      merged.checklistTemplates = r.templates;
    } else if (detectedType === 'auth') {
      const r = this._mergeAuthDb(externalDbPath);
      merged.users = r.users;
    }

    return {
      success: true,
      mode: 'merge',
      detectedType,
      sourceFile: path.basename(externalDbPath),
      merged
    };
  }

  _mergeMissionsDb(srcPath) {
    this.diagDb.ensureDb();
    const src = new DatabaseSync(srcPath, { readOnly: true });
    let missions = 0;
    let photos = 0;
    let environmentalReplays = 0;
    try {
      const tables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
      const dest = this.diagDb.db;

      if (tables.has('mission_diagnostics')) {
        const rows = src.prepare('SELECT * FROM mission_diagnostics').all();
        const existingStmt = dest.prepare('SELECT archive_id, updated_at, origin_node_id FROM mission_diagnostics WHERE archive_id = ?');
        for (const r of rows) {
          const archiveId = r.archive_id || `${r.uuid}_${r.created_at}`;
          const incomingUpdated = r.updated_at || r.created_at || new Date().toISOString();
          const existing = existingStmt.get(archiveId);
          if (!existing || isNewerLww(incomingUpdated, r.origin_node_id, existing.updated_at, existing.origin_node_id)) {
            this.diagDb.saveDiagnostic({
              archive_id: archiveId,
              uuid: r.uuid,
              filename: r.filename,
              createdAt: r.created_at,
              flightPattern: r.flight_pattern,
              altitude: r.altitude,
              speed: r.speed,
              gimbalPitch: r.gimbal_pitch,
              waypointCount: r.waypoint_count,
              photoCount: r.photo_count,
              totalDistance: r.total_distance,
              estimatedDuration: r.estimated_duration,
              userAgent: r.user_agent_json ? (() => { try { return JSON.parse(r.user_agent_json); } catch (_) { return { raw: r.user_agent_raw }; } })() : { raw: r.user_agent_raw },
              plan_json: r.plan_json,
              diag_json: r.diag_json,
              is_valid: r.is_valid,
              validation_rules_passed: r.validation_rules_passed,
              validationErrors: r.validation_errors_json ? (() => { try { return JSON.parse(r.validation_errors_json); } catch (_) { return []; } })() : [],
              validationWarnings: r.validation_warnings_json ? (() => { try { return JSON.parse(r.validation_warnings_json); } catch (_) { return []; } })() : [],
              validationReport: r.validation_report_json ? (() => { try { return JSON.parse(r.validation_report_json); } catch (_) { return null; } })() : null,
              wpml_xml: r.wpml_xml,
              template_xml: r.template_xml,
              execution_status: r.execution_status,
              execution_error: r.execution_error,
              pilot_user_id: r.pilot_user_id,
              pilot_name: r.pilot_name,
              pilot_cert: r.pilot_cert,
              updated_at: incomingUpdated,
              origin_node_id: r.origin_node_id
            });
            missions++;
          }
        }
      }

      if (tables.has('photo_records')) {
        const rows = src.prepare('SELECT * FROM photo_records').all();
        const existingStmt = dest.prepare('SELECT id, updated_at, origin_node_id FROM photo_records WHERE mission_uuid = ? AND photo_id = ?');
        const upsertStmt = dest.prepare(`
          INSERT INTO photo_records (
            photo_id, mission_uuid, filename, raw_path, media_rel_path, preview_url, thumbnail_url,
            waypoint_index, captured_at, actual_lat, actual_lon, actual_alt_agl, actual_pitch, actual_yaw,
            planned_lat, planned_lon, planned_alt, delta_h_meters, delta_v_meters, gsd_cm,
            severity, annotation_count, annotations_json, triage_json, xmp_json, fiducials_json,
            quarantined, updated_at, origin_node_id, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(mission_uuid, photo_id) DO UPDATE SET
            filename = excluded.filename,
            media_rel_path = COALESCE(excluded.media_rel_path, photo_records.media_rel_path),
            preview_url = COALESCE(excluded.preview_url, photo_records.preview_url),
            thumbnail_url = COALESCE(excluded.thumbnail_url, photo_records.thumbnail_url),
            severity = excluded.severity,
            annotation_count = excluded.annotation_count,
            annotations_json = excluded.annotations_json,
            triage_json = COALESCE(excluded.triage_json, photo_records.triage_json),
            xmp_json = COALESCE(excluded.xmp_json, photo_records.xmp_json),
            fiducials_json = COALESCE(excluded.fiducials_json, photo_records.fiducials_json),
            quarantined = excluded.quarantined,
            updated_at = excluded.updated_at,
            origin_node_id = excluded.origin_node_id,
            deleted_at = excluded.deleted_at
        `);
        for (const r of rows) {
          const incomingUpdated = r.updated_at || r.captured_at || new Date().toISOString();
          const existing = existingStmt.get(r.mission_uuid, r.photo_id);
          if (!existing || isNewerLww(incomingUpdated, r.origin_node_id, existing.updated_at, existing.origin_node_id)) {
            upsertStmt.run(
              r.photo_id, r.mission_uuid, r.filename, r.raw_path || null, r.media_rel_path || null,
              r.preview_url || null, r.thumbnail_url || null, r.waypoint_index ?? null, r.captured_at || null,
              r.actual_lat ?? null, r.actual_lon ?? null, r.actual_alt_agl ?? null, r.actual_pitch ?? null, r.actual_yaw ?? null,
              r.planned_lat ?? null, r.planned_lon ?? null, r.planned_alt ?? null,
              r.delta_h_meters ?? null, r.delta_v_meters ?? null, r.gsd_cm ?? null,
              r.severity || 'clean', r.annotation_count || 0, r.annotations_json || null,
              r.triage_json || null, r.xmp_json || null, r.fiducials_json || null,
              r.quarantined || 0, incomingUpdated, r.origin_node_id || null, r.deleted_at || null
            );
            photos++;
          }
        }
      }

      if (tables.has('environmental_replay')) {
        const rows = src.prepare('SELECT * FROM environmental_replay').all();
        const existsStmt = dest.prepare('SELECT id FROM environmental_replay WHERE mission_uuid = ? AND created_at = ?');
        const insertStmt = dest.prepare(`
          INSERT INTO environmental_replay (
            mission_uuid, start_utc_ms, end_utc_ms, remote_id_count, adsb_count, radar_count,
            payload_json, created_at, updated_at, origin_node_id, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of rows) {
          if (!existsStmt.get(r.mission_uuid, r.created_at)) {
            insertStmt.run(
              r.mission_uuid, r.start_utc_ms || 0, r.end_utc_ms || 0,
              r.remote_id_count || 0, r.adsb_count || 0, r.radar_count || 0,
              r.payload_json, r.created_at, r.updated_at || r.created_at, r.origin_node_id || null, r.deleted_at || null
            );
            environmentalReplays++;
          }
        }
      }
    } finally {
      src.close();
    }
    return { missions, photos, environmentalReplays };
  }

  _mergeChecklistDb(srcPath) {
    this.checklistDb.ensureDb();
    const src = new DatabaseSync(srcPath, { readOnly: true });
    let logs = 0;
    let templates = 0;
    try {
      const tables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
      const dest = this.checklistDb.db;

      if (tables.has('checklist_logs')) {
        const rows = src.prepare('SELECT * FROM checklist_logs').all();
        const insertStmt = dest.prepare(`
          INSERT OR IGNORE INTO checklist_logs (
            log_id, timestamp, operator_name, mission_id, kmz_filename,
            completed_items, airspace_auth_code, template_version, auto_checks, signature,
            updated_at, origin_node_id, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of rows) {
          const info = insertStmt.run(
            r.log_id, r.timestamp, r.operator_name, r.mission_id || '', r.kmz_filename || '',
            r.completed_items, r.airspace_auth_code || '', r.template_version || 1,
            r.auto_checks || '{}', r.signature, r.updated_at || r.timestamp, r.origin_node_id || null, r.deleted_at || null
          );
          if (info.changes > 0) logs++;
        }
      }

      if (tables.has('checklist_templates')) {
        const rows = src.prepare('SELECT * FROM checklist_templates').all();
        const existingStmt = dest.prepare('SELECT item_id, updated_at, origin_node_id FROM checklist_templates WHERE item_id = ?');
        const upsertStmt = dest.prepare(`
          INSERT INTO checklist_templates (
            template_id, version, phase, sort_order, item_id, label, helper, required, auto_check, updated_at, origin_node_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(item_id) DO UPDATE SET
            template_id = excluded.template_id,
            version = excluded.version,
            phase = excluded.phase,
            sort_order = excluded.sort_order,
            label = excluded.label,
            helper = excluded.helper,
            required = excluded.required,
            auto_check = excluded.auto_check,
            updated_at = excluded.updated_at,
            origin_node_id = excluded.origin_node_id
        `);
        for (const r of rows) {
          const incomingUpdated = r.updated_at || new Date().toISOString();
          const existing = existingStmt.get(r.item_id);
          if (!existing || isNewerLww(incomingUpdated, r.origin_node_id, existing.updated_at, existing.origin_node_id)) {
            upsertStmt.run(
              r.template_id || 'master_v1', r.version || 1, r.phase, r.sort_order, r.item_id,
              r.label, r.helper || '', r.required ?? 1, r.auto_check || null, incomingUpdated, r.origin_node_id || null
            );
            templates++;
          }
        }
      }
    } finally {
      src.close();
    }
    return { logs, templates };
  }

  _mergeAuthDb(srcPath) {
    this.authDb.ensureDb();
    const src = new DatabaseSync(srcPath, { readOnly: true });
    let users = 0;
    try {
      const tables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
      const dest = this.authDb.db;
      if (tables.has('pilot_users')) {
        const rows = src.prepare('SELECT * FROM pilot_users').all();
        const byIdStmt = dest.prepare('SELECT user_id, updated_at, origin_node_id FROM pilot_users WHERE user_id = ?');
        const byNameStmt = dest.prepare('SELECT user_id FROM pilot_users WHERE username = ?');
        const upsertStmt = dest.prepare(`
          INSERT INTO pilot_users (
            user_id, username, email, google_sub, avatar_url, display_name,
            faa_cert_number, default_laanc_code, signature_data, password_hash,
            preferences_json, created_at, last_login_at, updated_at, origin_node_id, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            email = COALESCE(excluded.email, pilot_users.email),
            google_sub = COALESCE(excluded.google_sub, pilot_users.google_sub),
            avatar_url = COALESCE(excluded.avatar_url, pilot_users.avatar_url),
            display_name = excluded.display_name,
            faa_cert_number = excluded.faa_cert_number,
            default_laanc_code = excluded.default_laanc_code,
            signature_data = COALESCE(excluded.signature_data, pilot_users.signature_data),
            password_hash = COALESCE(excluded.password_hash, pilot_users.password_hash),
            preferences_json = COALESCE(excluded.preferences_json, pilot_users.preferences_json),
            last_login_at = excluded.last_login_at,
            updated_at = excluded.updated_at,
            origin_node_id = excluded.origin_node_id,
            deleted_at = excluded.deleted_at
        `);
        for (const r of rows) {
          const incomingUpdated = r.updated_at || r.last_login_at || r.created_at;
          const existing = byIdStmt.get(r.user_id);
          if (!existing) {
            // Avoid username unique collision with a different user_id
            const nameOwner = byNameStmt.get(r.username);
            if (nameOwner && nameOwner.user_id !== r.user_id) continue;
          }
          if (!existing || isNewerLww(incomingUpdated, r.origin_node_id, existing.updated_at, existing.origin_node_id)) {
            upsertStmt.run(
              r.user_id, r.username, r.email || null, r.google_sub || null, r.avatar_url || null,
              r.display_name, r.faa_cert_number || '', r.default_laanc_code || '',
              r.signature_data || null, r.password_hash || null, r.preferences_json || '{}',
              r.created_at, r.last_login_at || r.created_at, incomingUpdated, r.origin_node_id || null, r.deleted_at || null
            );
            users++;
          }
        }
      }
    } finally {
      src.close();
    }
    return { users };
  }

  /**
   * Checks SQLite integrity across Companion databases and automatically
   * quarantines + repairs any malformed database.
   */
  repairDatabase(target = 'all') {
    const entries = [
      ['missions', this.diagDb],
      ['checklist', this.checklistDb],
      ['auth', this.authDb]
    ].filter(([key, inst]) => inst && (target === 'all' || target === key));

    const results = {};
    let repairedCount = 0;

    for (const [key, inst] of entries) {
      const check = typeof inst.checkIntegrity === 'function' ? inst.checkIntegrity() : { ok: true, errors: [] };
      if (check.ok) {
        results[key] = { ok: true, repaired: false, recovery: inst.lastRecovery || null };
      } else {
        const reason = (check.errors && check.errors[0]) || 'PRAGMA quick_check failed';
        const recovered = typeof inst.recoverFromCorruption === 'function' ? inst.recoverFromCorruption(reason) : false;
        if (recovered) {
          repairedCount++;
          this.onEvent('db_corruption_recovered', { db: key, recovery: inst.lastRecovery });
        }
        results[key] = {
          ok: Boolean(recovered),
          repaired: Boolean(recovered),
          reason,
          recovery: inst.lastRecovery || null
        };
      }
    }

    return {
      success: Object.values(results).every(r => r.ok),
      checked: entries.length,
      repaired: repairedCount,
      results
    };
  }

  /**
   * Relocates Companion SQLite databases safely to a new directory (e.g., outside OneDrive).
   */
  migrateDataDir(targetDir, { saveToConfig = true } = {}) {
    if (!targetDir || typeof targetDir !== 'string' || !targetDir.trim()) {
      throw new Error('Target directory path is required');
    }
    const resolvedTarget = path.resolve(targetDir.trim());
    const currentPaths = this.getPaths();
    if (path.resolve(currentPaths.dataDir) === resolvedTarget) {
      return { success: true, unchanged: true, dataDir: resolvedTarget };
    }

    if (!fs.existsSync(resolvedTarget)) {
      fs.mkdirSync(resolvedTarget, { recursive: true });
    }

    const migrateOne = (dbInstance, filename) => {
      if (!dbInstance) return false;
      const destPath = path.join(resolvedTarget, filename);
      if (dbInstance.ensureDb()) {
        if (typeof dbInstance.checkIntegrity === 'function') {
          const preCheck = dbInstance.checkIntegrity();
          if (!preCheck.ok && typeof dbInstance.recoverFromCorruption === 'function') {
            dbInstance.recoverFromCorruption(preCheck.errors[0] || 'Pre-migration integrity check failed');
          }
        }
        try {
          dbInstance.vacuumInto(destPath);
        } catch (vacErr) {
          if (isCorruptionError(vacErr) && typeof dbInstance.recoverFromCorruption === 'function') {
            dbInstance.recoverFromCorruption(vacErr.message);
            dbInstance.vacuumInto(destPath);
          } else {
            throw vacErr;
          }
        }
        // Verify integrity
        const checkDb = new DatabaseSync(destPath, { readOnly: true });
        try {
          const check = checkDb.prepare('PRAGMA integrity_check;').get();
          const status = check ? Object.values(check)[0] : 'failed';
          if (status !== 'ok') {
            throw new Error(`Integrity check failed for migrated ${filename}: ${status}`);
          }
        } finally {
          checkDb.close();
        }
        dbInstance.reopen(destPath);
        return true;
      }
      return false;
    };

    migrateOne(this.diagDb, 'missions.db');
    migrateOne(this.checklistDb, 'checklist.db');
    migrateOne(this.authDb, 'auth.db');

    // Copy node_identity.json so this node keeps its sync identity
    const srcIdentity = path.join(currentPaths.dataDir, 'node_identity.json');
    const dstIdentity = path.join(resolvedTarget, 'node_identity.json');
    if (fs.existsSync(srcIdentity) && !fs.existsSync(dstIdentity)) {
      try { fs.copyFileSync(srcIdentity, dstIdentity); } catch (_) {}
    }

    this.customDataDir = resolvedTarget;

    if (saveToConfig) {
      try {
        if (!fs.existsSync(PERSISTENT_CONFIG_DIR)) {
          fs.mkdirSync(PERSISTENT_CONFIG_DIR, { recursive: true });
        }
        let cfg = {};
        if (fs.existsSync(PERSISTENT_CONFIG_FILE)) {
          cfg = JSON.parse(fs.readFileSync(PERSISTENT_CONFIG_FILE, 'utf8')) || {};
        }
        cfg.dataDir = resolvedTarget;
        fs.writeFileSync(PERSISTENT_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
      } catch (_) {}
    }

    return {
      success: true,
      previousDataDir: currentPaths.dataDir,
      dataDir: resolvedTarget,
      isCloudSynced: isCloudSyncedPath(resolvedTarget)
    };
  }
}

module.exports = {
  DbBackupManager,
  createZipBuffer,
  extractZipBuffer,
  crc32,
  sha256Hex,
  isNewerLww
};
