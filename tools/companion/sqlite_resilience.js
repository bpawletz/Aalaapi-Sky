/**
 * tools/companion/sqlite_resilience.js
 * Shared SQLite resilience utilities for Companion databases:
 * - Cloud-sync journal mode guard (disables WAL on OneDrive/Dropbox/etc.)
 * - PRAGMA quick_check integrity verification
 * - Corruption error classification
 * - Forensic quarantine of malformed DB + -wal/-shm sidecars
 * - Row-by-row table salvaging & read-only healthy conflict file discovery
 */

const fs = require('node:fs');
const path = require('node:path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_) {
  // node:sqlite unavailable
}

const { isCloudSyncedPath, detectConflictDbFiles } = require('./data_paths.js');

function isCorruptionError(err) {
  if (!err) return false;
  const msg = String(err.message || err).toLowerCase();
  const code = String(err.errcode || err.code || '').toLowerCase();
  return (
    msg.includes('database disk image is malformed') ||
    msg.includes('file is not a database') ||
    msg.includes('sqlite_corrupt') ||
    msg.includes('sqlite_notadb') ||
    msg.includes('btreeinitpage') ||
    msg.includes('malformed database schema') ||
    code.includes('sqlite_corrupt') ||
    code.includes('sqlite_notadb')
  );
}

/**
 * Configures SQLite journal_mode and synchronous pragmas safely.
 * On cloud-synced paths (OneDrive, Dropbox, Google Drive, iCloud, Box),
 * WAL mode is explicitly avoided because independent syncing of -wal/-shm
 * sidecars causes B-tree corruption during merge conflicts.
 */
function configureJournalMode(db, dbPath) {
  const dir = dbPath ? path.dirname(dbPath) : '';
  const cloudSynced = isCloudSyncedPath(dir);

  if (cloudSynced) {
    try { db.exec('PRAGMA journal_mode = DELETE;'); } catch (_) {}
    try { db.exec('PRAGMA synchronous = FULL;'); } catch (_) {}
    return { journalMode: 'DELETE', synchronous: 'FULL', cloudSynced: true };
  }

  let journalMode = 'WAL';
  try {
    const row = db.prepare('PRAGMA journal_mode = WAL;').get();
    const actual = row ? String(Object.values(row)[0] || '').toUpperCase() : 'WAL';
    journalMode = actual || 'WAL';
  } catch (_) {
    try {
      db.exec('PRAGMA journal_mode = DELETE;');
      journalMode = 'DELETE';
    } catch (_) {}
  }

  try { db.exec('PRAGMA synchronous = NORMAL;'); } catch (_) {}
  return { journalMode, synchronous: 'NORMAL', cloudSynced: false };
}

/**
 * Runs PRAGMA quick_check(maxErrors) to verify B-tree and page integrity.
 */
function checkDatabaseIntegrity(db, maxErrors = 10) {
  if (!db) return { ok: false, errors: ['Database handle is null'] };
  const limit = Math.max(1, parseInt(maxErrors, 10) || 10);
  try {
    const rows = db.prepare(`PRAGMA quick_check(${limit});`).all();
    const messages = rows
      .map(r => (r ? String(Object.values(r)[0] || '') : ''))
      .filter(Boolean);
    if (messages.length === 1 && messages[0].toLowerCase() === 'ok') {
      return { ok: true, errors: [] };
    }
    return {
      ok: false,
      errors: messages.length > 0 ? messages : ['PRAGMA quick_check returned empty result']
    };
  } catch (err) {
    return { ok: false, errors: [err.message || String(err)] };
  }
}

function safeMoveFile(src, dest) {
  if (!src || !fs.existsSync(src)) return false;
  try {
    fs.renameSync(src, dest);
    return true;
  } catch (_) {
    try {
      fs.copyFileSync(src, dest);
      try { fs.unlinkSync(src); } catch (_) {}
      return true;
    } catch (_) {
      return false;
    }
  }
}

/**
 * Moves a corrupted SQLite file and its -wal / -shm sidecars to a timestamped
 * quarantine filename so no forensic data is silently lost and stale WAL
 * files cannot re-corrupt the newly recreated database.
 */
function quarantineCorruptDatabase(dbPath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const quarantinedPath = `${dbPath}.corrupt.${stamp}`;
  const movedSidecars = [];

  safeMoveFile(dbPath, quarantinedPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      const destSidecar = `${quarantinedPath}${suffix}`;
      if (safeMoveFile(sidecar, destSidecar)) {
        movedSidecars.push(destSidecar);
      }
    }
  }

  return { quarantinedPath, movedSidecars };
}

/**
 * Attempts to salvage all readable rows from a specific table in a corrupted
 * SQLite database by iterating rowid-by-rowid and skipping malformed pages.
 */
function salvageTableRows(corruptDbPath, tableName) {
  if (!DatabaseSync || !corruptDbPath || !fs.existsSync(corruptDbPath)) {
    return { rows: [], skipped: 0 };
  }
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) {
    return { rows: [], skipped: 0 };
  }

  let src = null;
  const rows = [];
  let skipped = 0;
  try {
    src = new DatabaseSync(corruptDbPath, { readOnly: true });
    const tableExists = src
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .get(tableName);
    if (!tableExists) {
      return { rows: [], skipped: 0 };
    }

    let rowids = null;
    try {
      rowids = src.prepare(`SELECT rowid AS _rid FROM ${tableName}`).all().map(r => r._rid);
    } catch (_) {
      rowids = null;
    }

    if (Array.isArray(rowids)) {
      const getByRowid = src.prepare(`SELECT * FROM ${tableName} WHERE rowid = ?`);
      for (const rid of rowids) {
        try {
          const row = getByRowid.get(rid);
          if (row) rows.push(row);
        } catch (_) {
          skipped++;
        }
      }
    } else {
      try {
        const allRows = src.prepare(`SELECT * FROM ${tableName}`).all();
        for (const r of allRows) rows.push(r);
      } catch (_) {
        skipped++;
      }
    }
  } catch (_) {
    // Unopenable / completely non-SQLite file
  } finally {
    if (src) {
      try { src.close(); } catch (_) {}
    }
  }

  return { rows, skipped };
}

/**
 * Finds healthy (PRAGMA quick_check === ok) conflict copy SQLite files
 * for a given dbType ('missions' | 'auth' | 'checklist') in dataDir.
 * Conflict files are opened read-only and never modified or deleted.
 */
function findHealthyConflictFiles(dataDir, dbType) {
  if (!DatabaseSync || !dataDir || !fs.existsSync(dataDir)) return [];
  const candidates = detectConflictDbFiles(dataDir)
    .filter(c => c.dbType === dbType)
    .sort((a, b) => String(a.modifiedAt || '').localeCompare(String(b.modifiedAt || '')));

  const healthy = [];
  for (const c of candidates) {
    let probe = null;
    try {
      probe = new DatabaseSync(c.path, { readOnly: true });
      const check = checkDatabaseIntegrity(probe, 1);
      if (check.ok) {
        healthy.push(c);
      }
    } catch (_) {
      // Skip unhealthy conflict copies
    } finally {
      if (probe) {
        try { probe.close(); } catch (_) {}
      }
    }
  }
  return healthy;
}

module.exports = {
  isCorruptionError,
  configureJournalMode,
  checkDatabaseIntegrity,
  quarantineCorruptDatabase,
  salvageTableRows,
  findHealthyConflictFiles
};
