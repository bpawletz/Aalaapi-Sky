/**
 * tools/companion/checklist_db.js
 * SQLite Persistence Layer for Dynamic Preflight Checklist Templates & Logs.
 * Powered by Node.js built-in node:sqlite (DatabaseSync).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  // Built-in node:sqlite unavailable on legacy node
}

const { getCompanionPaths, getOrCreateNodeIdentity, getSqliteFileSize } = require('./data_paths.js');
const {
  isCorruptionError,
  configureJournalMode,
  checkDatabaseIntegrity,
  quarantineCorruptDatabase,
  salvageTableRows,
  findHealthyConflictFiles
} = require('./sqlite_resilience.js');
const DEFAULT_DB_PATH = getCompanionPaths().checklistDbPath;

const DEFAULT_CHECKLIST_TEMPLATE = [
  {
    phase: 'Pre-arrival',
    sort_order: 10,
    items: [
      { item_id: 'weather_brief', label: 'Weather & Solar Briefing', helper: 'Check NEXRAD, NWS warnings, wind speeds, and KP index.', required: 1, auto_check: 'weather' },
      { item_id: 'airspace_laanc', label: 'Airspace & LAANC Authorization', helper: 'Verify active airspace authorization & facility map ceilings.', required: 1, auto_check: 'airspace' },
      { item_id: 'notam_tfr_check', label: 'NOTAM / TFR Verification', helper: 'Confirm no active temporary flight restrictions in operational area.', required: 1, auto_check: 'tfr' }
    ]
  },
  {
    phase: 'Unpacking',
    sort_order: 20,
    items: [
      { item_id: 'airframe_inspect', label: 'Airframe & Arms Inspection', helper: 'Check structure for cracks, stress, or loose motor mounts.', required: 1 },
      { item_id: 'propeller_inspect', label: 'Propeller Seat & Integrity', helper: 'Ensure props are locked, clean, and free of nicks or cracks.', required: 1 }
    ]
  },
  {
    phase: 'Hardware Inspection',
    sort_order: 30,
    items: [
      { item_id: 'lens_gimbal', label: 'Camera & Gimbal Cover', helper: 'Clean lens glass and remove gimbal clamp/protective shield.', required: 1 },
      { item_id: 'sd_card_space', label: 'High-Speed SD Storage', helper: 'Confirm formatted SD card installed with ample storage capacity.', required: 1 },
      { item_id: 'battery_seating', label: 'Battery Seating & Latches', helper: 'Latches engaged, clicked firmly, and zero terminal corrosion.', required: 1 }
    ]
  },
  {
    phase: 'Airspace & Weather',
    sort_order: 40,
    items: [
      { item_id: 'site_clearance', label: 'Landing Zone & Line of Sight', helper: 'Clear 15ft radius LZ, identify VLOS hazards and emergency landing spots.', required: 1 },
      { item_id: 'crew_brief', label: 'Visual Observer / Crew Brief', helper: 'Brief roles, emergency procedures, and lost-link protocols.', required: 0 }
    ]
  },
  {
    phase: 'Power-On & Calibration',
    sort_order: 50,
    items: [
      { item_id: 'controller_link', label: 'Remote Controller & App Link', helper: 'Telemetry live, battery > 50%, firmware matches aircraft.', required: 1 },
      { item_id: 'compass_gps_lock', label: 'Compass & GPS Satellite Lock', helper: 'Verify >= 12 satellites and home point updated on map HUD.', required: 1 },
      { item_id: 'rth_altitude_set', label: 'RTH Altitude Verification', helper: 'RTH altitude set higher than surrounding trees/structures.', required: 1 }
    ]
  }
];

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

class ChecklistDatabase {
  constructor(dbPath = getCompanionPaths().checklistDbPath, options = {}) {
    this.dbPath = dbPath;
    this.nodeId = options.nodeId || getOrCreateNodeIdentity(path.dirname(dbPath)).nodeId;
    this.autoMergeConflictsOnRecovery = options.autoMergeConflictsOnRecovery !== false;
    this.db = null;
    this.journalMode = null;
    this.integrityOk = true;
    this.lastRecovery = null;
    this._recovering = false;
    this.memoryLogs = [];
    this.init();
  }

  init(initOptions = {}) {
    if (!DatabaseSync) {
      console.warn('[CHECKLIST DB] node:sqlite is not available in this Node runtime. Fallback mode active.');
      return false;
    }

    try {
      const dir = path.dirname(this.dbPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      if (this.db) {
        try { this.db.close(); } catch (_) {}
        this.db = null;
      }

      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          this.db = new DatabaseSync(this.dbPath);
          break;
        } catch (err) {
          lastErr = err;
          sleepSync(100 * (attempt + 1));
        }
      }

      if (!this.db) {
        throw lastErr || new Error('Failed to open database');
      }

      // Allow up to 5000ms for temporary locks to clear
      try {
        this.db.exec('PRAGMA busy_timeout = 5000;');
      } catch (_) {}

      const journalCfg = configureJournalMode(this.db, this.dbPath);
      this.journalMode = journalCfg.journalMode;
      if (journalCfg.cloudSynced && !initOptions.skipRecovery) {
        console.warn(`[CHECKLIST DB] Cloud-synced path detected (${dir}); enforcing journal_mode=${journalCfg.journalMode} / synchronous=${journalCfg.synchronous}.`);
      }

      const integrity = checkDatabaseIntegrity(this.db, 5);
      this.integrityOk = integrity.ok;
      if (!integrity.ok) {
        const reason = integrity.errors[0] || 'PRAGMA quick_check failed';
        if (!initOptions.skipRecovery && !this._recovering) {
          console.error(`[CHECKLIST DB] Integrity check failed for ${this.dbPath}: ${reason}. Initiating automatic recovery...`);
          return this.recoverFromCorruption(reason);
        }
        throw new Error(`database disk image is malformed (${reason})`);
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS checklist_templates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          template_id TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          phase TEXT NOT NULL,
          sort_order INTEGER NOT NULL,
          item_id TEXT NOT NULL UNIQUE,
          label TEXT NOT NULL,
          helper TEXT,
          required INTEGER NOT NULL DEFAULT 1,
          auto_check TEXT
        );

        CREATE TABLE IF NOT EXISTS checklist_logs (
          log_id TEXT PRIMARY KEY,
          timestamp TEXT NOT NULL,
          operator_name TEXT NOT NULL,
          mission_id TEXT,
          kmz_filename TEXT,
          completed_items TEXT NOT NULL,
          airspace_auth_code TEXT,
          template_version INTEGER NOT NULL DEFAULT 1,
          auto_checks TEXT,
          signature TEXT NOT NULL
        );
      `);

      // Safe sync metadata migration for checklist tables
      try {
        const logCols = new Set(this.db.prepare('PRAGMA table_info(checklist_logs)').all().map(c => c.name));
        for (const [col, colType] of [['updated_at', 'TEXT'], ['origin_node_id', 'TEXT'], ['deleted_at', 'TEXT']]) {
          if (!logCols.has(col)) {
            try { this.db.exec(`ALTER TABLE checklist_logs ADD COLUMN ${col} ${colType};`); } catch (_) {}
          }
        }
        try {
          this.db.exec('UPDATE checklist_logs SET updated_at = timestamp WHERE updated_at IS NULL;');
          this.db.exec('CREATE INDEX IF NOT EXISTS idx_checklist_logs_updated ON checklist_logs (updated_at);');
        } catch (_) {}

        const tplCols = new Set(this.db.prepare('PRAGMA table_info(checklist_templates)').all().map(c => c.name));
        for (const [col, colType] of [['updated_at', 'TEXT'], ['origin_node_id', 'TEXT'], ['deleted_at', 'TEXT']]) {
          if (!tplCols.has(col)) {
            try { this.db.exec(`ALTER TABLE checklist_templates ADD COLUMN ${col} ${colType};`); } catch (_) {}
          }
        }
        try {
          this.db.exec("UPDATE checklist_templates SET updated_at = datetime('now') WHERE updated_at IS NULL;");
        } catch (_) {}
      } catch (_) {}

      this.seedDefaultTemplate();
      return true;
    } catch (err) {
      if (!initOptions.skipRecovery && !this._recovering && isCorruptionError(err)) {
        console.error(`[CHECKLIST DB] Corruption detected during init (${err.message}). Initiating automatic recovery...`);
        return this.recoverFromCorruption(err.message);
      }
      console.error('[CHECKLIST DB ERROR] Failed to initialize SQLite database:', err.message);
      this.db = null;
      return false;
    }
  }

  _mergeSalvagedRowsFromSqlite(sourceDbPath) {
    const counts = { logs: 0, templates: 0, skipped: 0 };
    if (!this.db || !sourceDbPath || !fs.existsSync(sourceDbPath)) return counts;

    const mergeTable = (tableName, uniqueKey) => {
      const { rows, skipped } = salvageTableRows(sourceDbPath, tableName);
      counts.skipped += skipped;
      if (!rows.length) return 0;

      const targetCols = this.db
        .prepare(`PRAGMA table_info(${tableName})`)
        .all()
        .map(c => c.name)
        .filter(name => name !== 'id');
      const targetColSet = new Set(targetCols);
      let inserted = 0;

      for (const row of rows) {
        const cols = Object.keys(row).filter(k => targetColSet.has(k));
        if (!cols.length) continue;
        const placeholders = cols.map(() => '?').join(', ');
        const values = cols.map(c => row[c]);
        try {
          if (uniqueKey && cols.includes(uniqueKey)) {
            const updateCols = cols.filter(c => c !== uniqueKey);
            const sql = updateCols.length > 0
              ? `INSERT INTO ${tableName} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(${uniqueKey}) DO UPDATE SET ${updateCols.map(c => `${c} = COALESCE(excluded.${c}, ${tableName}.${c})`).join(', ')}`
              : `INSERT OR IGNORE INTO ${tableName} (${cols.join(', ')}) VALUES (${placeholders})`;
            this.db.prepare(sql).run(...values);
          } else {
            this.db.prepare(`INSERT OR IGNORE INTO ${tableName} (${cols.join(', ')}) VALUES (${placeholders})`).run(...values);
          }
          inserted++;
        } catch (_) {
          counts.skipped++;
        }
      }
      return inserted;
    };

    counts.logs = mergeTable('checklist_logs', 'log_id');
    counts.templates = mergeTable('checklist_templates', null);
    return counts;
  }

  recoverFromCorruption(reason = 'database disk image is malformed') {
    if (this._recovering) return false;
    this._recovering = true;
    try {
      this.close();
      const { quarantinedPath, movedSidecars } = quarantineCorruptDatabase(this.dbPath);

      const rebuilt = this.init({ skipRecovery: true });
      if (!rebuilt || !this.db) {
        this.integrityOk = false;
        return false;
      }

      const salvaged = this._mergeSalvagedRowsFromSqlite(quarantinedPath);
      const mergedConflictFiles = [];
      if (this.autoMergeConflictsOnRecovery) {
        const healthyConflicts = findHealthyConflictFiles(path.dirname(this.dbPath), 'checklist');
        for (const conflict of healthyConflicts) {
          if (path.resolve(conflict.path) === path.resolve(this.dbPath)) continue;
          const m = this._mergeSalvagedRowsFromSqlite(conflict.path);
          mergedConflictFiles.push({ filename: conflict.filename, logs: m.logs, templates: m.templates });
        }
      }

      const postCheck = checkDatabaseIntegrity(this.db, 5);
      this.integrityOk = postCheck.ok;
      this.lastRecovery = {
        dbName: 'checklist.db',
        timestamp: new Date().toISOString(),
        reason: String(reason || 'database disk image is malformed'),
        quarantinedFile: path.basename(quarantinedPath),
        quarantinedPath,
        movedSidecars: movedSidecars.map(p => path.basename(p)),
        salvagedRows: salvaged,
        mergedConflictFiles,
        integrityOk: postCheck.ok
      };
      console.warn(`[CHECKLIST DB RECOVERY] Quarantined corrupt DB to ${path.basename(quarantinedPath)}. Salvaged ${salvaged.logs} logs. Integrity OK: ${postCheck.ok}`);
      return postCheck.ok;
    } catch (recErr) {
      console.error('[CHECKLIST DB RECOVERY ERROR]', recErr.message);
      this.integrityOk = false;
      return false;
    } finally {
      this._recovering = false;
    }
  }

  checkIntegrity() {
    this.ensureDb();
    const res = checkDatabaseIntegrity(this.db, 10);
    this.integrityOk = res.ok;
    return res;
  }

  ensureDb() {
    if (!this.db && DatabaseSync) {
      try {
        this.init();
      } catch (_) {}
    }
    return Boolean(this.db);
  }

  seedDefaultTemplate() {
    if (!this.db) return;
    try {
      const countStmt = this.db.prepare('SELECT COUNT(*) as count FROM checklist_templates');
      const row = countStmt.get();
      if (row && row.count > 0) return;

      const insertStmt = this.db.prepare(`
        INSERT INTO checklist_templates (template_id, version, phase, sort_order, item_id, label, helper, required, auto_check)
        VALUES ('master_v1', 1, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const group of DEFAULT_CHECKLIST_TEMPLATE) {
        for (const item of group.items) {
          insertStmt.run(
            group.phase,
            group.sort_order,
            item.item_id,
            item.label,
            item.helper || '',
            item.required !== undefined ? item.required : 1,
            item.auto_check || null
          );
        }
      }
    } catch (err) {
      console.error('[CHECKLIST DB ERROR] Failed to seed default template:', err.message);
    }
  }

  getTemplate() {
    this.ensureDb();
    if (!this.db) {
      return DEFAULT_CHECKLIST_TEMPLATE;
    }

    try {
      const stmt = this.db.prepare('SELECT * FROM checklist_templates ORDER BY sort_order ASC, id ASC');
      const rows = stmt.all();
      if (!rows || rows.length === 0) return DEFAULT_CHECKLIST_TEMPLATE;

      const phaseMap = new Map();
      for (const r of rows) {
        if (!phaseMap.has(r.phase)) {
          phaseMap.set(r.phase, {
            phase: r.phase,
            sort_order: r.sort_order,
            items: []
          });
        }
        phaseMap.get(r.phase).items.push({
          item_id: r.item_id,
          label: r.label,
          helper: r.helper,
          required: Boolean(r.required),
          auto_check: r.auto_check
        });
      }

      return Array.from(phaseMap.values());
    } catch (err) {
      console.error('[CHECKLIST DB ERROR] getTemplate failed:', err.message);
      return DEFAULT_CHECKLIST_TEMPLATE;
    }
  }

  saveLog(payload) {
    this.ensureDb();
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid payload object');
    }

    const operatorName = (payload.operator_name || payload.operatorName || '').trim();
    if (!operatorName) {
      throw new Error('Pilot / Operator Name is required');
    }

    const isBypassed = Boolean(payload.bypassed || operatorName.toLowerCase() === 'bypassed');
    const signature = (payload.signature || (isBypassed ? 'BYPASSED' : '')).trim();
    if (!signature) {
      throw new Error('Digital signature is required');
    }

    const completedItems = payload.completed_items || payload.completedItems || [];
    if (!Array.isArray(completedItems)) {
      throw new Error('completed_items must be an array');
    }

    // Verify required items are passed or acknowledged with notes (unless bypassed)
    if (!isBypassed) {
      const templateGroups = this.getTemplate();
      const itemMap = new Map();
      for (const group of templateGroups) {
        for (const item of group.items) {
          itemMap.set(item.item_id, item);
        }
      }

      for (const completed of completedItems) {
        const spec = itemMap.get(completed.item_id);
        if (spec && spec.required) {
          if (!completed.passed && !completed.acknowledged && !completed.notes) {
            throw new Error(`Required item '${spec.label}' must be passed or acknowledged with notes`);
          }
        }
      }
    }

    const logId = payload.log_id || payload.logId || `chk_${crypto.randomUUID()}`;
    const timestamp = payload.timestamp || new Date().toISOString();
    const missionId = payload.mission_id || payload.missionId || '';
    const kmzFilename = payload.kmz_filename || payload.kmzFilename || '';
    const airspaceAuthCode = payload.airspace_auth_code || payload.airspaceAuthCode || '';
    const templateVersion = payload.template_version || 1;
    const completedItemsJson = JSON.stringify(completedItems);
    const autoChecksJson = JSON.stringify(payload.auto_checks || payload.autoChecks || {});

    if (!this.db) {
      const record = {
        log_id: logId,
        timestamp,
        operator_name: operatorName,
        mission_id: missionId,
        kmz_filename: kmzFilename,
        completed_items: completedItems,
        airspace_auth_code: airspaceAuthCode,
        template_version: templateVersion,
        auto_checks: payload.auto_checks || {},
        signature
      };
      this.memoryLogs.unshift(record);
      return { success: true, log_id: logId, record };
    }

    try {
      const updatedAt = payload.updated_at || payload.updatedAt || timestamp;
      const originNodeId = payload.origin_node_id || payload.originNodeId || this.nodeId || null;
      const insertStmt = this.db.prepare(`
        INSERT INTO checklist_logs (
          log_id, timestamp, operator_name, mission_id, kmz_filename,
          completed_items, airspace_auth_code, template_version, auto_checks, signature,
          updated_at, origin_node_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      insertStmt.run(
        logId,
        timestamp,
        operatorName,
        missionId,
        kmzFilename,
        completedItemsJson,
        airspaceAuthCode,
        templateVersion,
        autoChecksJson,
        signature,
        updatedAt,
        originNodeId
      );

      return { success: true, log_id: logId };
    } catch (err) {
      console.error('[CHECKLIST DB ERROR] saveLog failed:', err.message);
      throw err;
    }
  }

  getHistory(limit = 50, offset = 0) {
    this.ensureDb();
    if (!this.db) {
      return this.memoryLogs.slice(offset, offset + limit);
    }

    try {
      const stmt = this.db.prepare(`
        SELECT * FROM checklist_logs
        ORDER BY timestamp DESC
        LIMIT ? OFFSET ?
      `);
      const rows = stmt.all(limit, offset);
      return rows.map(r => ({
        log_id: r.log_id,
        timestamp: r.timestamp,
        operator_name: r.operator_name,
        mission_id: r.mission_id,
        kmz_filename: r.kmz_filename,
        completed_items: JSON.parse(r.completed_items || '[]'),
        airspace_auth_code: r.airspace_auth_code,
        template_version: r.template_version,
        auto_checks: JSON.parse(r.auto_checks || '{}'),
        signature: r.signature
      }));
    } catch (err) {
      console.error('[CHECKLIST DB ERROR] getHistory failed:', err.message);
      return [];
    }
  }

  hasLaancAuth(code) {
    this.ensureDb();
    if (!code || typeof code !== 'string') return false;
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode) return false;

    if (!this.db) {
      return this.memoryLogs.some(l => (l.airspace_auth_code || '').trim().toUpperCase() === cleanCode);
    }

    try {
      const stmt = this.db.prepare(`
        SELECT COUNT(*) as count FROM checklist_logs
        WHERE UPPER(TRIM(airspace_auth_code)) = ?
      `);
      const row = stmt.get(cleanCode);
      return row ? row.count > 0 : false;
    } catch (err) {
      return false;
    }
  }

  checkpointWal() {
    if (!this.db) return false;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      return true;
    } catch (_) {
      return false;
    }
  }

  vacuumInto(destPath) {
    this.ensureDb();
    if (!this.db) throw new Error('Checklist database not initialized');
    const dir = path.dirname(destPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
    return destPath;
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch (_) {}
      this.db = null;
    }
  }

  reopen(newDbPath) {
    this.checkpointWal();
    this.close();
    if (newDbPath) this.dbPath = newDbPath;
    return this.init();
  }

  getStats() {
    this.ensureDb();
    const fileStats = getSqliteFileSize(this.dbPath);
    const counts = { templates: 0, logs: 0 };
    if (this.db) {
      try { counts.templates = this.db.prepare('SELECT COUNT(*) AS c FROM checklist_templates WHERE deleted_at IS NULL').get()?.c || 0; } catch (_) {}
      try { counts.logs = this.db.prepare('SELECT COUNT(*) AS c FROM checklist_logs WHERE deleted_at IS NULL').get()?.c || 0; } catch (_) {}
    } else {
      counts.logs = this.memoryLogs.length;
    }
    return {
      name: 'checklist.db',
      ...fileStats,
      journalMode: this.journalMode,
      integrityOk: this.integrityOk,
      lastRecovery: this.lastRecovery,
      counts
    };
  }
}

module.exports = {
  ChecklistDatabase,
  DEFAULT_CHECKLIST_TEMPLATE
};
