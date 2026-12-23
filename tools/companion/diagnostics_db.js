/**
 * tools/companion/diagnostics_db.js
 * SQLite Storage Service for Mission Plans, 3D Telemetry Simulations, and Diagnostics.
 * Powered by Node.js built-in node:sqlite (DatabaseSync).
 */

const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  // Built-in node:sqlite unavailable on legacy node
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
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
const DEFAULT_DB_PATH = getCompanionPaths().missionsDbPath;

class DiagnosticsDatabase {
  constructor(dbPath = getCompanionPaths().missionsDbPath, options = {}) {
    this.dbPath = dbPath;
    this.nodeId = options.nodeId || getOrCreateNodeIdentity(path.dirname(dbPath)).nodeId;
    this.autoMergeConflictsOnRecovery = options.autoMergeConflictsOnRecovery !== false;
    this.db = null;
    this.journalMode = null;
    this.integrityOk = true;
    this.lastRecovery = null;
    this._recovering = false;
    this.init();
  }

  init(initOptions = {}) {
    if (!DatabaseSync) {
      console.warn('[DIAG DB] node:sqlite is not available in this Node runtime. Fallback mode active.');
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

      // Avoid WAL mode inside cloud-synced folders (OneDrive/Dropbox/etc.) to prevent -wal/-shm fork corruption
      const journalCfg = configureJournalMode(this.db, this.dbPath);
      this.journalMode = journalCfg.journalMode;
      if (journalCfg.cloudSynced && !initOptions.skipRecovery) {
        console.warn(`[DIAG DB] Cloud-synced path detected (${dir}); enforcing journal_mode=${journalCfg.journalMode} / synchronous=${journalCfg.synchronous} to prevent WAL corruption.`);
      }

      // Verify SQLite B-tree integrity before running migrations or archive restores
      const integrity = checkDatabaseIntegrity(this.db, 5);
      this.integrityOk = integrity.ok;
      if (!integrity.ok) {
        const reason = integrity.errors[0] || 'PRAGMA quick_check failed';
        if (!initOptions.skipRecovery && !this._recovering) {
          console.error(`[DIAG DB] Integrity check failed for ${this.dbPath}: ${reason}. Initiating automatic recovery...`);
          return this.recoverFromCorruption(reason);
        }
        throw new Error(`database disk image is malformed (${reason})`);
      }

      this.db.exec(`
        CREATE TABLE IF NOT EXISTS mission_diagnostics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          archive_id TEXT UNIQUE NOT NULL,
          uuid TEXT NOT NULL,
          filename TEXT,
          created_at TEXT NOT NULL,
          flight_pattern TEXT,
          altitude REAL,
          speed REAL,
          gimbal_pitch REAL,
          waypoint_count INTEGER,
          photo_count INTEGER,
          total_distance REAL,
          estimated_duration REAL,
          user_agent_raw TEXT,
          user_agent_platform TEXT,
          user_agent_json TEXT,
          plan_json TEXT,
          diag_json TEXT,
          has_actual_flight INTEGER DEFAULT 0,
          actual_flight_file TEXT,
          variance_json TEXT,
          is_valid INTEGER DEFAULT 1,
          validation_rules_passed INTEGER DEFAULT 10,
          validation_errors_count INTEGER DEFAULT 0,
          validation_errors_json TEXT,
          validation_warnings_json TEXT,
          validation_report_json TEXT,
          wpml_xml TEXT,
          template_xml TEXT,
          execution_status TEXT DEFAULT 'pending',
          execution_error TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_mission_created ON mission_diagnostics (created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_mission_uuid ON mission_diagnostics (uuid);
        CREATE INDEX IF NOT EXISTS idx_mission_pattern ON mission_diagnostics (flight_pattern);

        CREATE TABLE IF NOT EXISTS photo_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          photo_id TEXT NOT NULL,
          mission_uuid TEXT NOT NULL,
          filename TEXT NOT NULL,
          raw_path TEXT,
          preview_url TEXT,
          thumbnail_url TEXT,
          waypoint_index INTEGER,
          captured_at TEXT,
          actual_lat REAL,
          actual_lon REAL,
          actual_alt_agl REAL,
          actual_pitch REAL,
          actual_yaw REAL,
          planned_lat REAL,
          planned_lon REAL,
          planned_alt REAL,
          delta_h_meters REAL,
          delta_v_meters REAL,
          gsd_cm REAL,
          severity TEXT DEFAULT 'clean',
          annotation_count INTEGER DEFAULT 0,
          annotations_json TEXT,
          triage_json TEXT,
          xmp_json TEXT,
          fiducials_json TEXT,
          quarantined INTEGER DEFAULT 0
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_photo_unique ON photo_records (mission_uuid, photo_id);
        CREATE INDEX IF NOT EXISTS idx_photos_mission ON photo_records (mission_uuid);
        CREATE INDEX IF NOT EXISTS idx_photos_waypoint ON photo_records (mission_uuid, waypoint_index);
        CREATE INDEX IF NOT EXISTS idx_photos_severity ON photo_records (severity);

        CREATE TABLE IF NOT EXISTS environmental_replay (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mission_uuid TEXT NOT NULL,
          start_utc_ms INTEGER,
          end_utc_ms INTEGER,
          remote_id_count INTEGER DEFAULT 0,
          adsb_count INTEGER DEFAULT 0,
          radar_count INTEGER DEFAULT 0,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_env_replay_uuid ON environmental_replay (mission_uuid);

        CREATE TABLE IF NOT EXISTS cad_alignment_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          log_id TEXT UNIQUE NOT NULL,
          flight_id TEXT NOT NULL,
          mission_uuid TEXT,
          source_kind TEXT,
          arch_mode TEXT,
          total_edits INTEGER DEFAULT 0,
          wall_aligns INTEGER DEFAULT 0,
          step_wall_aligns INTEGER DEFAULT 0,
          roof_merges INTEGER DEFAULT 0,
          openings_added INTEGER DEFAULT 0,
          openings_edited INTEGER DEFAULT 0,
          openings_aligned INTEGER DEFAULT 0,
          openings_deleted INTEGER DEFAULT 0,
          blocks_deleted INTEGER DEFAULT 0,
          report_json TEXT NOT NULL,
          ai_hints_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          origin_node_id TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_cad_align_flight ON cad_alignment_logs (flight_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_cad_align_mission ON cad_alignment_logs (mission_uuid, updated_at DESC);
      `);

      // Safe table migration if uuid was UNIQUE or archive_id is missing
      try {
        const tableSchema = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='mission_diagnostics'").get();
        if (tableSchema && tableSchema.sql && /uuid\s+TEXT\s+UNIQUE/i.test(tableSchema.sql)) {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS mission_diagnostics_v2 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              archive_id TEXT UNIQUE NOT NULL,
              uuid TEXT NOT NULL,
              filename TEXT,
              created_at TEXT NOT NULL,
              flight_pattern TEXT,
              altitude REAL,
              speed REAL,
              gimbal_pitch REAL,
              waypoint_count INTEGER,
              photo_count INTEGER,
              total_distance REAL,
              estimated_duration REAL,
              user_agent_raw TEXT,
              user_agent_platform TEXT,
              user_agent_json TEXT,
              plan_json TEXT,
              diag_json TEXT,
              has_actual_flight INTEGER DEFAULT 0,
              actual_flight_file TEXT,
              variance_json TEXT,
              is_valid INTEGER DEFAULT 1,
              validation_rules_passed INTEGER DEFAULT 10,
              validation_errors_count INTEGER DEFAULT 0,
              validation_errors_json TEXT,
              validation_warnings_json TEXT,
              validation_report_json TEXT,
              wpml_xml TEXT,
              template_xml TEXT,
              execution_status TEXT DEFAULT 'pending',
              execution_error TEXT
            );

            INSERT OR IGNORE INTO mission_diagnostics_v2 (
              id, archive_id, uuid, filename, created_at, flight_pattern, altitude, speed, gimbal_pitch,
              waypoint_count, photo_count, total_distance, estimated_duration,
              user_agent_raw, user_agent_platform, user_agent_json,
              plan_json, diag_json, has_actual_flight, actual_flight_file, variance_json,
              is_valid, validation_rules_passed, validation_errors_count,
              validation_errors_json, validation_warnings_json, validation_report_json,
              wpml_xml, template_xml, execution_status, execution_error
            )
            SELECT
              id,
              COALESCE(uuid || '_' || created_at, 'mission_' || id),
              uuid, filename, created_at, flight_pattern, altitude, speed, gimbal_pitch,
              waypoint_count, photo_count, total_distance, estimated_duration,
              user_agent_raw, user_agent_platform, user_agent_json,
              plan_json, diag_json, has_actual_flight, actual_flight_file, variance_json,
              is_valid, validation_rules_passed, validation_errors_count,
              validation_errors_json, validation_warnings_json, validation_report_json,
              wpml_xml, template_xml, execution_status, execution_error
            FROM mission_diagnostics;

            DROP TABLE mission_diagnostics;
            ALTER TABLE mission_diagnostics_v2 RENAME TO mission_diagnostics;
            CREATE INDEX IF NOT EXISTS idx_mission_created ON mission_diagnostics (created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_mission_uuid ON mission_diagnostics (uuid);
            CREATE INDEX IF NOT EXISTS idx_mission_archive_id ON mission_diagnostics (archive_id);
            CREATE INDEX IF NOT EXISTS idx_mission_pattern ON mission_diagnostics (flight_pattern);
          `);
        }
      } catch (migErr) {
        console.error('[DIAG DB MIGRATION ERROR]', migErr.message);
      }

      // Safe column migration for existing databases
      try {
        const existingCols = new Set(
          this.db.prepare("PRAGMA table_info(mission_diagnostics)").all().map(c => c.name)
        );
        if (!existingCols.has('archive_id')) {
          this.db.exec('ALTER TABLE mission_diagnostics ADD COLUMN archive_id TEXT;');
          this.db.exec("UPDATE mission_diagnostics SET archive_id = uuid || '_' || created_at WHERE archive_id IS NULL;");
        }
        const colsToAdd = [
          ['is_valid', 'INTEGER DEFAULT 1'],
          ['validation_rules_passed', 'INTEGER DEFAULT 10'],
          ['validation_errors_count', 'INTEGER DEFAULT 0'],
          ['validation_errors_json', 'TEXT'],
          ['validation_warnings_json', 'TEXT'],
          ['validation_report_json', 'TEXT'],
          ['wpml_xml', 'TEXT'],
          ['template_xml', 'TEXT'],
          ['execution_status', "TEXT DEFAULT 'pending'"],
          ['execution_error', 'TEXT'],
          ['pilot_user_id', 'TEXT'],
          ['pilot_name', 'TEXT'],
          ['pilot_cert', 'TEXT'],
          ['updated_at', 'TEXT'],
          ['origin_node_id', 'TEXT'],
          ['deleted_at', 'TEXT']
        ];
        for (const [col, colType] of colsToAdd) {
          if (!existingCols.has(col)) {
            try {
              this.db.exec(`ALTER TABLE mission_diagnostics ADD COLUMN ${col} ${colType};`);
            } catch (e) {}
          }
        }
        try {
          this.db.exec("UPDATE mission_diagnostics SET updated_at = created_at WHERE updated_at IS NULL;");
          this.db.exec('CREATE INDEX IF NOT EXISTS idx_mission_updated ON mission_diagnostics (updated_at);');
        } catch (_) {}
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_mission_valid ON mission_diagnostics (is_valid);');
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_mission_archive_id ON mission_diagnostics (archive_id);');

        // Safe migration for photo_records thumbnail_url, triage_json, quarantined, and sync metadata
        try {
          const photoCols = new Set(
            this.db.prepare("PRAGMA table_info(photo_records)").all().map(c => c.name)
          );
          const photoColsToAdd = [
            ['thumbnail_url', 'TEXT'],
            ['triage_json', 'TEXT'],
            ['xmp_json', 'TEXT'],
            ['fiducials_json', 'TEXT'],
            ['quarantined', 'INTEGER DEFAULT 0'],
            ['media_rel_path', 'TEXT'],
            ['updated_at', 'TEXT'],
            ['origin_node_id', 'TEXT'],
            ['deleted_at', 'TEXT']
          ];
          for (const [col, colType] of photoColsToAdd) {
            if (!photoCols.has(col)) {
              try {
                this.db.exec(`ALTER TABLE photo_records ADD COLUMN ${col} ${colType};`);
              } catch (_) {}
            }
          }
          try {
            this.db.exec("UPDATE photo_records SET updated_at = COALESCE(captured_at, datetime('now')) WHERE updated_at IS NULL;");
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_photos_updated ON photo_records (updated_at);');
          } catch (_) {}
        } catch (photoMigErr) {}

        // Safe migration for environmental_replay sync metadata
        try {
          const envCols = new Set(
            this.db.prepare("PRAGMA table_info(environmental_replay)").all().map(c => c.name)
          );
          for (const [col, colType] of [['updated_at', 'TEXT'], ['origin_node_id', 'TEXT'], ['deleted_at', 'TEXT']]) {
            if (!envCols.has(col)) {
              try { this.db.exec(`ALTER TABLE environmental_replay ADD COLUMN ${col} ${colType};`); } catch (_) {}
            }
          }
          try {
            this.db.exec("UPDATE environmental_replay SET updated_at = created_at WHERE updated_at IS NULL;");
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_env_updated ON environmental_replay (updated_at);');
          } catch (_) {}
        } catch (_) {}

        // Sync cursors table for Companion-to-Companion and client delta sync
        try {
          this.db.exec(`
            CREATE TABLE IF NOT EXISTS sync_cursors (
              peer_node_id TEXT PRIMARY KEY,
              peer_name TEXT,
              peer_url TEXT,
              last_pushed_at TEXT,
              last_pulled_at TEXT,
              scope TEXT DEFAULT 'metadata',
              auto_sync INTEGER DEFAULT 0,
              updated_at TEXT NOT NULL
            );
          `);
        } catch (_) {}
      } catch (migrationErr) {}

      // Auto-restore any missing mission exports from disk backups if using the active dataDir database
      if (!initOptions.skipArchiveRestore) {
        try {
          const activePaths = getCompanionPaths();
          if (path.resolve(this.dbPath) === path.resolve(activePaths.missionsDbPath)) {
            if (fs.existsSync(activePaths.archivesDir)) {
              this.restoreFromDiskArchives(activePaths.archivesDir);
            }
          }
        } catch (e) {}
      }
      return true;
    } catch (err) {
      if (!initOptions.skipRecovery && !this._recovering && isCorruptionError(err)) {
        console.error(`[DIAG DB] Corruption detected during init (${err.message}). Initiating automatic recovery...`);
        return this.recoverFromCorruption(err.message);
      }
      console.error('[DIAG DB ERROR] Failed to initialize SQLite database:', err.message);
      this.db = null;
      return false;
    }
  }

  _mergeSalvagedRowsFromSqlite(sourceDbPath) {
    const counts = { missions: 0, photos: 0, environmentalReplays: 0, syncCursors: 0, skipped: 0 };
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

      const existingUpdatedStmt = uniqueKey && targetColSet.has('updated_at')
        ? this.db.prepare(`SELECT updated_at FROM ${tableName} WHERE ${uniqueKey} = ?`)
        : null;

      for (const row of rows) {
        const cols = Object.keys(row).filter(k => targetColSet.has(k));
        if (!cols.length) continue;

        if (uniqueKey && row[uniqueKey] !== undefined && row[uniqueKey] !== null && existingUpdatedStmt) {
          const existing = existingUpdatedStmt.get(row[uniqueKey]);
          const incomingUpdated = row.updated_at || row.created_at || '';
          if (existing && existing.updated_at && incomingUpdated && String(existing.updated_at) >= String(incomingUpdated)) {
            continue;
          }
        }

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

    counts.missions = mergeTable('mission_diagnostics', 'archive_id');
    counts.photos = mergeTable('photo_records', 'photo_id');
    counts.environmentalReplays = mergeTable('environmental_replay', 'mission_uuid');
    counts.syncCursors = mergeTable('sync_cursors', 'peer_node_id');
    return counts;
  }

  /**
   * Automatically recovers from SQLite corruption ('database disk image is malformed'):
   * 1. Quarantines the corrupted DB and -wal/-shm sidecars to <dbPath>.corrupt.<timestamp>
   * 2. Recreates a fresh, clean database with full schema
   * 3. Salvages all readable rows from the quarantined DB
   * 4. Non-destructively merges any healthy conflict copies in the same directory (keeping conflict files intact)
   * 5. Restores any mission JSON files from mission_archives/
   */
  recoverFromCorruption(reason = 'database disk image is malformed') {
    if (this._recovering) return false;
    this._recovering = true;
    try {
      this.close();
      const { quarantinedPath, movedSidecars } = quarantineCorruptDatabase(this.dbPath);

      const rebuilt = this.init({ skipRecovery: true, skipArchiveRestore: true });
      if (!rebuilt || !this.db) {
        this.integrityOk = false;
        return false;
      }

      const salvaged = this._mergeSalvagedRowsFromSqlite(quarantinedPath);
      const mergedConflictFiles = [];

      if (this.autoMergeConflictsOnRecovery) {
        const dir = path.dirname(this.dbPath);
        const healthyConflicts = findHealthyConflictFiles(dir, 'missions');
        for (const conflict of healthyConflicts) {
          if (path.resolve(conflict.path) === path.resolve(this.dbPath)) continue;
          const m = this._mergeSalvagedRowsFromSqlite(conflict.path);
          mergedConflictFiles.push({
            filename: conflict.filename,
            missions: m.missions,
            photos: m.photos,
            environmentalReplays: m.environmentalReplays
          });
        }
      }

      let restoredArchives = 0;
      const localArchivesDir = path.join(path.dirname(this.dbPath), 'mission_archives');
      if (fs.existsSync(localArchivesDir)) {
        restoredArchives = this.restoreFromDiskArchives(localArchivesDir);
      }

      const postCheck = checkDatabaseIntegrity(this.db, 5);
      this.integrityOk = postCheck.ok;
      this.lastRecovery = {
        dbName: 'missions.db',
        timestamp: new Date().toISOString(),
        reason: String(reason || 'database disk image is malformed'),
        quarantinedFile: path.basename(quarantinedPath),
        quarantinedPath,
        movedSidecars: movedSidecars.map(p => path.basename(p)),
        salvagedRows: salvaged,
        mergedConflictFiles,
        restoredArchives,
        integrityOk: postCheck.ok
      };

      console.warn(
        `[DIAG DB RECOVERY] Quarantined corrupt DB to ${path.basename(quarantinedPath)}. ` +
        `Salvaged ${salvaged.missions} missions, merged ${mergedConflictFiles.length} healthy conflict copy(s) (preserved on disk), ` +
        `restored ${restoredArchives} disk archive(s). Integrity OK: ${postCheck.ok}`
      );
      return postCheck.ok;
    } catch (recErr) {
      console.error('[DIAG DB RECOVERY ERROR]', recErr.message);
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

  saveDiagnostic(payload = {}, _retried = false) {
    this.ensureDb();
    if (!this.db) return { success: false, error: 'Database not initialized' };

    try {
      const uuid = payload.uuid || payload.metadata?.uuid || `mission_${Date.now()}`;
      const filename = payload.filename || payload.metadata?.filename || `${uuid}.kmz`;
      const createdAt = payload.createdAt || payload.metadata?.createdAt || new Date().toISOString();
      const archiveId = payload.archiveId || payload.archive_id || `${uuid}_${createdAt}`;
      const flightPattern = payload.flightPattern || payload.plan?.pattern || payload.metadata?.pattern || 'single';
      const altitude = payload.altitude ?? payload.plan?.altitude ?? 50.0;
      const speed = payload.speed ?? payload.plan?.speed ?? 4.0;
      const gimbalPitch = payload.gimbalPitch ?? payload.plan?.gimbalPitch ?? -60.0;
      const waypointCount = payload.waypointCount ?? payload.summary?.waypointCount ?? (payload.plan?.waypoints?.length || 0);
      const photoCount = payload.photoCount ?? payload.summary?.photoCount ?? 0;
      const totalDistance = payload.totalDistance ?? payload.summary?.totalDistance ?? 0.0;
      const estimatedDuration = payload.estimatedDuration ?? payload.summary?.estimatedDuration ?? 0.0;

      const ua = payload.userAgent || {};
      const uaRaw = ua.raw || (typeof ua === 'string' ? ua : '');
      const uaPlatform = ua.platform || '';
      const uaJson = typeof ua === 'object' ? JSON.stringify(ua) : JSON.stringify({ raw: uaRaw });

      let planObj = payload.plan;
      if (!planObj && payload.plan_json) {
        try { planObj = JSON.parse(payload.plan_json); } catch (_) {}
      }
      if (!planObj || typeof planObj !== 'object') {
        planObj = {};
      }
      if (!planObj.groundControl && Array.isArray(payload.groundControl)) planObj.groundControl = payload.groundControl;
      if (!planObj.inclusionZones && Array.isArray(payload.inclusionZones)) planObj.inclusionZones = payload.inclusionZones;
      if (!planObj.exclusionZones && Array.isArray(payload.exclusionZones)) planObj.exclusionZones = payload.exclusionZones;
      if (!planObj.parcels && Array.isArray(payload.parcels)) planObj.parcels = payload.parcels;
      if (!planObj.waypoints && Array.isArray(payload.waypoints)) planObj.waypoints = payload.waypoints;
      const planJson = JSON.stringify(planObj);
      const diagJson = payload.diagnostics ? JSON.stringify(payload.diagnostics) : (payload.diag_json || JSON.stringify(payload));

      const isValid = (payload.isValid !== undefined ? (payload.isValid ? 1 : 0) : (payload.validation?.valid !== undefined ? (payload.validation.valid ? 1 : 0) : (payload.is_valid !== undefined ? (payload.is_valid ? 1 : 0) : 1)));
      const validationRulesPassed = payload.validationRulesPassed ?? payload.validation?.rulesPassed ?? payload.validation_rules_passed ?? 10;
      const validationErrors = payload.validationErrors || payload.validation?.errors || [];
      const validationErrorsCount = Array.isArray(validationErrors) ? validationErrors.length : 0;
      const validationErrorsJson = JSON.stringify(validationErrors);
      const validationWarnings = payload.validationWarnings || payload.validation?.warnings || [];
      const validationWarningsJson = JSON.stringify(validationWarnings);
      const validationReport = payload.validationReport || payload.validation || null;
      const validationReportJson = validationReport ? JSON.stringify(validationReport) : null;
      const wpmlXml = payload.wpmlXml || payload.wpml_xml || payload.rawWpml || '';
      const templateXml = payload.templateXml || payload.template_xml || payload.rawTemplate || '';
      const executionStatus = payload.executionStatus || payload.execution_status || (isValid === 0 ? 'invalid' : 'pending');
      const executionError = payload.executionError || payload.execution_error || (validationErrors.length > 0 ? validationErrors.join('; ') : '');
      const pilotUserId = payload.pilotUserId || payload.pilot_user_id || payload.pilot?.userId || null;
      const pilotName = payload.pilotName || payload.pilot_name || payload.pilot?.displayName || payload.pilot?.name || null;
      const pilotCert = payload.pilotCert || payload.pilot_cert || payload.pilot?.faaCertNumber || null;
      const updatedAt = payload.updatedAt || payload.updated_at || new Date().toISOString();
      const originNodeId = payload.originNodeId || payload.origin_node_id || this.nodeId || null;

      const stmt = this.db.prepare(`
        INSERT INTO mission_diagnostics (
          archive_id, uuid, filename, created_at, flight_pattern, altitude, speed, gimbal_pitch,
          waypoint_count, photo_count, total_distance, estimated_duration,
          user_agent_raw, user_agent_platform, user_agent_json,
          plan_json, diag_json,
          is_valid, validation_rules_passed, validation_errors_count,
          validation_errors_json, validation_warnings_json, validation_report_json,
          wpml_xml, template_xml, execution_status, execution_error,
          pilot_user_id, pilot_name, pilot_cert, updated_at, origin_node_id
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?
        )
        ON CONFLICT(archive_id) DO UPDATE SET
          uuid = excluded.uuid,
          filename = excluded.filename,
          created_at = excluded.created_at,
          flight_pattern = excluded.flight_pattern,
          altitude = excluded.altitude,
          speed = excluded.speed,
          gimbal_pitch = excluded.gimbal_pitch,
          waypoint_count = excluded.waypoint_count,
          photo_count = excluded.photo_count,
          total_distance = excluded.total_distance,
          estimated_duration = excluded.estimated_duration,
          user_agent_raw = excluded.user_agent_raw,
          user_agent_platform = excluded.user_agent_platform,
          user_agent_json = excluded.user_agent_json,
          plan_json = excluded.plan_json,
          diag_json = excluded.diag_json,
          is_valid = excluded.is_valid,
          validation_rules_passed = excluded.validation_rules_passed,
          validation_errors_count = excluded.validation_errors_count,
          validation_errors_json = excluded.validation_errors_json,
          validation_warnings_json = excluded.validation_warnings_json,
          validation_report_json = excluded.validation_report_json,
          wpml_xml = excluded.wpml_xml,
          template_xml = excluded.template_xml,
          execution_status = excluded.execution_status,
          execution_error = excluded.execution_error,
          pilot_user_id = COALESCE(excluded.pilot_user_id, mission_diagnostics.pilot_user_id),
          pilot_name = COALESCE(excluded.pilot_name, mission_diagnostics.pilot_name),
          pilot_cert = COALESCE(excluded.pilot_cert, mission_diagnostics.pilot_cert),
          updated_at = excluded.updated_at,
          origin_node_id = COALESCE(excluded.origin_node_id, mission_diagnostics.origin_node_id);
      `);

      stmt.run(
        archiveId, uuid, filename, createdAt, flightPattern, altitude, speed, gimbalPitch,
        waypointCount, photoCount, totalDistance, estimatedDuration,
        uaRaw, uaPlatform, uaJson,
        planJson, diagJson,
        isValid, validationRulesPassed, validationErrorsCount,
        validationErrorsJson, validationWarningsJson, validationReportJson,
        wpmlXml, templateXml, executionStatus, executionError,
        pilotUserId, pilotName, pilotCert, updatedAt, originNodeId
      );

      return { success: true, uuid, archiveId };
    } catch (err) {
      if (!_retried && isCorruptionError(err)) {
        console.warn(`[DIAG DB] Runtime corruption detected during saveDiagnostic (${err.message}); attempting self-healing recovery...`);
        if (this.recoverFromCorruption(err.message)) {
          return this.saveDiagnostic(payload, true);
        }
      }
      console.error('[DIAG DB ERROR] Failed to save diagnostic:', err.message);
      return { success: false, error: err.message };
    }
  }

  rowToMission(row) {
    if (!row) return null;
    const plan = row.plan_json ? JSON.parse(row.plan_json) : null;
    return {
      ...row,
      plan,
      groundControl: plan?.groundControl || [],
      inclusionZones: plan?.inclusionZones || [],
      exclusionZones: plan?.exclusionZones || [],
      parcels: plan?.parcels || [],
      waypoints: plan?.waypoints || (row.diag_json ? (() => { try { return JSON.parse(row.diag_json).waypoints || []; } catch (_) { return []; } })() : []),
      diagnostics: row.diag_json ? JSON.parse(row.diag_json) : null,
      validationReport: row.validation_report_json ? JSON.parse(row.validation_report_json) : null,
      validationErrors: row.validation_errors_json ? JSON.parse(row.validation_errors_json) : [],
      validationWarnings: row.validation_warnings_json ? JSON.parse(row.validation_warnings_json) : [],
      userAgent: row.user_agent_json ? JSON.parse(row.user_agent_json) : null,
      variance: row.variance_json ? JSON.parse(row.variance_json) : null
    };
  }

  getHistory(limit = 50, offset = 0) {
    this.ensureDb();
    if (!this.db) return [];
    try {
      const stmt = this.db.prepare(`
        SELECT
          md.id, md.archive_id, md.uuid, md.filename, md.created_at, md.flight_pattern, md.altitude, md.speed, md.gimbal_pitch,
          md.waypoint_count,
          COALESCE(NULLIF((SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid), 0), md.photo_count, 0) AS photo_count,
          (SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid) AS db_photo_count,
          md.total_distance, md.estimated_duration,
          md.user_agent_raw, md.user_agent_platform, md.has_actual_flight, md.actual_flight_file,
          md.is_valid, md.validation_rules_passed, md.validation_errors_count,
          md.validation_errors_json, md.execution_status, md.execution_error
        FROM mission_diagnostics md
        ORDER BY md.id DESC
        LIMIT ? OFFSET ?
      `);
      return stmt.all(limit, offset).map(r => ({
        ...r,
        validation_errors: r.validation_errors_json ? JSON.parse(r.validation_errors_json) : []
      }));
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to query history:', err.message);
      return [];
    }
  }

  getBadMissions(limit = 50, offset = 0) {
    this.ensureDb();
    if (!this.db) return [];
    try {
      const stmt = this.db.prepare(`
        SELECT
          md.id, md.archive_id, md.uuid, md.filename, md.created_at, md.flight_pattern, md.altitude, md.speed, md.gimbal_pitch,
          md.waypoint_count,
          COALESCE(NULLIF((SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid), 0), md.photo_count, 0) AS photo_count,
          (SELECT COUNT(*) FROM photo_records pr WHERE pr.mission_uuid = md.uuid) AS db_photo_count,
          md.total_distance, md.estimated_duration,
          md.is_valid, md.validation_rules_passed, md.validation_errors_count,
          md.validation_errors_json, md.execution_status, md.execution_error
        FROM mission_diagnostics md
        WHERE md.is_valid = 0 OR md.execution_status = 'suspended' OR md.execution_status = 'failed'
        ORDER BY md.id DESC
        LIMIT ? OFFSET ?
      `);
      return stmt.all(limit, offset).map(r => ({
        ...r,
        validation_errors: r.validation_errors_json ? JSON.parse(r.validation_errors_json) : []
      }));
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to query bad missions:', err.message);
      return [];
    }
  }

  getLatestBadMission() {
    this.ensureDb();
    if (!this.db) return null;
    try {
      const stmt = this.db.prepare(`
        SELECT * FROM mission_diagnostics
        WHERE is_valid = 0 OR execution_status = 'suspended' OR execution_status = 'failed'
        ORDER BY id DESC
        LIMIT 1
      `);
      const row = stmt.get();
      return this.rowToMission(row);
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to query latest bad mission:', err.message);
      return null;
    }
  }

  getByIdOrArchiveIdOrUuid(identifier) {
    this.ensureDb();
    if (!this.db || identifier === undefined || identifier === null) return null;
    let cleanId = String(identifier).trim();
    try {
      cleanId = decodeURIComponent(cleanId);
    } catch (e) {}

    try {
      let row = null;
      if (typeof identifier === 'number' || /^\d+$/.test(cleanId)) {
        const stmt = this.db.prepare('SELECT * FROM mission_diagnostics WHERE id = ?');
        row = stmt.get(Number(cleanId));
      }
      if (!row) {
        const stmt = this.db.prepare('SELECT * FROM mission_diagnostics WHERE archive_id = ?');
        row = stmt.get(cleanId);
      }
      if (!row && cleanId !== String(identifier)) {
        const stmt = this.db.prepare('SELECT * FROM mission_diagnostics WHERE archive_id = ?');
        row = stmt.get(String(identifier));
      }
      if (!row) {
        const stmt = this.db.prepare('SELECT * FROM mission_diagnostics WHERE uuid = ? ORDER BY id DESC LIMIT 1');
        row = stmt.get(cleanId);
      }
      return this.rowToMission(row);
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to get record:', err.message);
      return null;
    }
  }

  getByUuid(identifier) {
    return this.getByIdOrArchiveIdOrUuid(identifier);
  }

  getMission(identifier) {
    return this.getByIdOrArchiveIdOrUuid(identifier);
  }

  recordMission(payload) {
    return this.saveDiagnostic(payload);
  }

  reportExecutionFailure(identifier, errorMessage = 'Waypoint Flight Suspended') {
    if (!this.db || !identifier) return { success: false, error: 'Database or identifier missing' };
    try {
      const record = this.getByIdOrArchiveIdOrUuid(identifier);
      if (!record) return { success: false, error: 'Mission not found' };
      const stmt = this.db.prepare(`
        UPDATE mission_diagnostics
        SET execution_status = 'suspended',
            execution_error = ?,
            is_valid = 0
        WHERE id = ?
      `);
      const result = stmt.run(errorMessage, record.id);
      return { success: true, changes: result.changes };
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to report execution failure:', err.message);
      return { success: false, error: err.message };
    }
  }

  linkActualFlight(identifier, actualFlightFile, varianceData) {
    if (!this.db || !identifier) return false;
    try {
      const record = this.getByIdOrArchiveIdOrUuid(identifier);
      if (!record) return false;
      const varianceJson = varianceData ? JSON.stringify(varianceData) : null;
      const stmt = this.db.prepare(`
        UPDATE mission_diagnostics
        SET has_actual_flight = 1,
            actual_flight_file = ?,
            variance_json = ?
        WHERE id = ?
      `);
      stmt.run(actualFlightFile, varianceJson, record.id);
      return true;
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to link actual flight:', err.message);
      return false;
    }
  }

  savePhotoRecords(missionUuid, photos) {
    if (!this.db || !missionUuid || !Array.isArray(photos)) {
      return { success: false, savedCount: 0 };
    }
    try {
      const stmt = this.db.prepare(`
        INSERT INTO photo_records (
          photo_id, mission_uuid, filename, raw_path, preview_url, thumbnail_url, waypoint_index,
          captured_at, actual_lat, actual_lon, actual_alt_agl, actual_pitch, actual_yaw,
          planned_lat, planned_lon, planned_alt, delta_h_meters, delta_v_meters,
          gsd_cm, severity, annotation_count, annotations_json, triage_json, xmp_json, quarantined
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?
        )
        ON CONFLICT(mission_uuid, photo_id) DO UPDATE SET
          filename = excluded.filename,
          raw_path = excluded.raw_path,
          preview_url = excluded.preview_url,
          thumbnail_url = excluded.thumbnail_url,
          waypoint_index = excluded.waypoint_index,
          captured_at = excluded.captured_at,
          actual_lat = excluded.actual_lat,
          actual_lon = excluded.actual_lon,
          actual_alt_agl = excluded.actual_alt_agl,
          actual_pitch = excluded.actual_pitch,
          actual_yaw = excluded.actual_yaw,
          planned_lat = excluded.planned_lat,
          planned_lon = excluded.planned_lon,
          planned_alt = excluded.planned_alt,
          delta_h_meters = excluded.delta_h_meters,
          delta_v_meters = excluded.delta_v_meters,
          gsd_cm = excluded.gsd_cm,
          severity = excluded.severity,
          annotation_count = excluded.annotation_count,
          annotations_json = excluded.annotations_json,
          triage_json = excluded.triage_json,
          xmp_json = COALESCE(excluded.xmp_json, photo_records.xmp_json),
          quarantined = excluded.quarantined
      `);

      let count = 0;
      for (const p of photos) {
        const photoId = p.photoId || p.id || `PHOTO_${count + 1}`;
        const filename = p.filename || p.fileName || '';
        const rawPath = p.rawPath || '';
        const previewUrl = p.previewUrl || '';
        const thumbnailUrl = p.thumbnailUrl || p.previewUrl || '';
        const waypointIndex = p.waypointIndex !== undefined ? p.waypointIndex : null;
        const capturedAt = p.timestamp || new Date().toISOString();
        const actualLat = p.actual?.lat ?? p.lat ?? null;
        const actualLon = p.actual?.lon ?? p.lng ?? null;
        const actualAltAgl = p.actual?.altAgl ?? p.actual?.alt ?? p.alt ?? null;
        const actualPitch = p.actual?.gimbalPitch ?? p.actual?.pitch ?? p.gimbalPitch ?? null;
        const actualYaw = p.actual?.heading ?? p.actual?.yaw ?? p.heading ?? null;
        const plannedLat = p.planned?.lat ?? null;
        const plannedLon = p.planned?.lon ?? null;
        const plannedAlt = p.planned?.altitude ?? p.planned?.alt ?? null;
        const deltaH = p.variance?.horizontalDeltaMeters ?? 0;
        const deltaV = p.variance?.verticalDeltaMeters ?? 0;
        const gsdCm = p.gsd?.gsdCm ?? null;
        const severity = p.severity || 'clean';
        const annotations = Array.isArray(p.annotations) ? p.annotations : [];
        const annotationCount = annotations.length;
        const annotationsJson = JSON.stringify(annotations);
        const triageJson = p.triage ? JSON.stringify(p.triage) : null;
        const xmpPayload = p.xmp || (p.intrinsics || p.dewarpData || p.rtk ? { intrinsics: p.intrinsics || null, dewarpData: p.dewarpData || null, rtk: p.rtk || null } : null);
        const xmpJson = xmpPayload ? JSON.stringify(xmpPayload) : null;
        const quarantined = (p.quarantined || p.includedIn3d === false) ? 1 : 0;

        stmt.run(
          photoId, missionUuid, filename, rawPath, previewUrl, thumbnailUrl, waypointIndex,
          capturedAt, actualLat, actualLon, actualAltAgl, actualPitch, actualYaw,
          plannedLat, plannedLon, plannedAlt, deltaH, deltaV,
          gsdCm, severity, annotationCount, annotationsJson, triageJson, xmpJson, quarantined
        );
        count++;
      }
      return { success: true, savedCount: count };
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to save photo records:', err.message);
      return { success: false, error: err.message, savedCount: 0 };
    }
  }

  getPhotosByMission(missionUuid, filter = 'all') {
    if (!this.db || !missionUuid) return [];
    try {
      let query = 'SELECT * FROM photo_records WHERE mission_uuid = ?';
      const params = [missionUuid];

      if (filter && filter !== 'all') {
        query += ' AND severity = ?';
        params.push(filter);
      }
      query += ' ORDER BY waypoint_index ASC, id ASC';

      const stmt = this.db.prepare(query);
      return stmt.all(...params).map(r => {
        const xmp = r.xmp_json ? JSON.parse(r.xmp_json) : null;
        const fiducials = r.fiducials_json ? JSON.parse(r.fiducials_json) : null;
        return {
          ...r,
          annotations: r.annotations_json ? JSON.parse(r.annotations_json) : [],
          triage: r.triage_json ? JSON.parse(r.triage_json) : null,
          ...(xmp ? { xmp, intrinsics: xmp.intrinsics || xmp.dewarpData || null, rtk: xmp.rtk || null } : {}),
          ...(Array.isArray(fiducials) ? { detectedTags: fiducials, gcpVerified: fiducials.some(t => Boolean(t.matchedGcp)) } : {}),
          quarantined: Boolean(r.quarantined),
          includedIn3d: !Boolean(r.quarantined)
        };
      });
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to query photos by mission:', err.message);
      return [];
    }
  }

  getPhotosSummary(missionUuid) {
    if (!this.db || !missionUuid) return null;
    try {
      const stmt = this.db.prepare(`
        SELECT
          COUNT(*) AS totalPhotos,
          SUM(CASE WHEN severity = 'clean' THEN 1 ELSE 0 END) AS cleanCount,
          SUM(CASE WHEN severity = 'warning' THEN 1 ELSE 0 END) AS warningCount,
          SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END) AS criticalCount,
          AVG(gsd_cm) AS averageGsdCm,
          AVG(delta_h_meters) AS averageDeltaHMeters
        FROM photo_records
        WHERE mission_uuid = ?
      `);
      return stmt.get(missionUuid);
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to get photo summary:', err.message);
      return null;
    }
  }

  updatePhotoFiducials(missionUuid, photoId, detectedTags) {
    if (!this.db || !missionUuid || !photoId) return false;
    try {
      const json = JSON.stringify(Array.isArray(detectedTags) ? detectedTags : []);
      const stmt = this.db.prepare(`
        UPDATE photo_records
        SET fiducials_json = ?
        WHERE mission_uuid = ? AND (photo_id = ? OR filename = ?)
      `);
      stmt.run(json, missionUuid, photoId, photoId);
      return true;
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to update photo fiducials:', err.message);
      return false;
    }
  }

  saveEnvironmentalReplay(missionUuid, sliceData = {}) {
    if (!this.db || !missionUuid) return { success: false, error: 'Database or missionUuid missing' };

    try {
      const startMs = sliceData.window?.from || 0;
      const endMs = sliceData.window?.to || 0;
      const remoteIdCount = Array.isArray(sliceData.remoteId) ? sliceData.remoteId.length : 0;
      const adsbCount = Array.isArray(sliceData.adsb) ? sliceData.adsb.length : 0;
      const radarCount = Array.isArray(sliceData.radar) ? sliceData.radar.length : 0;
      const payloadJson = JSON.stringify(sliceData);
      const createdAt = new Date().toISOString();

      const stmt = this.db.prepare(`
        INSERT INTO environmental_replay (
          mission_uuid, start_utc_ms, end_utc_ms, remote_id_count, adsb_count, radar_count, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const info = stmt.run(missionUuid, startMs, endMs, remoteIdCount, adsbCount, radarCount, payloadJson, createdAt);

      // Also merge into mission_diagnostics diag_json if record exists
      try {
        const diagRow = this.db.prepare('SELECT id, diag_json FROM mission_diagnostics WHERE uuid = ? ORDER BY id DESC LIMIT 1').get(missionUuid);
        if (diagRow && diagRow.diag_json) {
          const parsed = JSON.parse(diagRow.diag_json);
          parsed.environmentalReplay = sliceData;
          this.db.prepare('UPDATE mission_diagnostics SET diag_json = ? WHERE id = ?').run(JSON.stringify(parsed), diagRow.id);
        }
      } catch (_) {}

      return {
        success: true,
        id: info.lastInsertRowid,
        missionUuid,
        counts: { remoteId: remoteIdCount, adsb: adsbCount, radar: radarCount }
      };
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to save environmental replay:', err.message);
      return { success: false, error: err.message };
    }
  }

  getEnvironmentalReplay(missionUuid, options = {}) {
    if (!this.db) return null;
    if (typeof options === 'number') options = { startUtcMs: options };

    try {
      // 1. Direct match by missionUuid
      if (missionUuid) {
        const row = this.db.prepare(`
          SELECT payload_json, created_at FROM environmental_replay
          WHERE mission_uuid = ?
          ORDER BY id DESC LIMIT 1
        `).get(missionUuid);

        if (row && row.payload_json) {
          return JSON.parse(row.payload_json);
        }
      }

      // 2. Direct match by options.flightId if different
      if (options.flightId && options.flightId !== missionUuid) {
        const row = this.db.prepare(`
          SELECT payload_json, created_at FROM environmental_replay
          WHERE mission_uuid = ?
          ORDER BY id DESC LIMIT 1
        `).get(options.flightId);

        if (row && row.payload_json) {
          return JSON.parse(row.payload_json);
        }
      }

      // 3. Search via mission_diagnostics table for linked flight record or uuid
      const searchKeys = [missionUuid, options.flightId].filter(Boolean);
      for (const key of searchKeys) {
        try {
          const diagRow = this.db.prepare(`
            SELECT uuid, actual_flight_file, diag_json FROM mission_diagnostics
            WHERE uuid = ? OR actual_flight_file = ?
            ORDER BY id DESC LIMIT 1
          `).get(key, key);

          if (diagRow) {
            if (diagRow.diag_json) {
              const parsed = JSON.parse(diagRow.diag_json);
              if (parsed && parsed.environmentalReplay) {
                return parsed.environmentalReplay;
              }
            }
            if (diagRow.uuid && diagRow.uuid !== key) {
              const row = this.db.prepare(`
                SELECT payload_json FROM environmental_replay
                WHERE mission_uuid = ?
                ORDER BY id DESC LIMIT 1
              `).get(diagRow.uuid);
              if (row && row.payload_json) {
                return JSON.parse(row.payload_json);
              }
            }
          }
        } catch (_) {}
      }

      // 4. Overlapping temporal window match
      const startMs = options.startUtcMs ? Number(options.startUtcMs) : null;
      const endMs = options.endUtcMs ? Number(options.endUtcMs) : (startMs ? startMs + 600000 : null);
      if (startMs && endMs) {
        const row = this.db.prepare(`
          SELECT payload_json, start_utc_ms, end_utc_ms FROM environmental_replay
          WHERE (start_utc_ms <= ? AND end_utc_ms >= ?)
             OR (start_utc_ms <= ? AND end_utc_ms >= ?)
          ORDER BY id DESC LIMIT 1
        `).get(endMs, startMs, startMs, startMs);

        if (row && row.payload_json) {
          return JSON.parse(row.payload_json);
        }
      }

      // 5. If startMs is known, find closest slice within 2 hours
      if (startMs) {
        const twoHours = 2 * 60 * 60 * 1000;
        const row = this.db.prepare(`
          SELECT payload_json FROM environmental_replay
          WHERE (start_utc_ms BETWEEN ? AND ?) OR (end_utc_ms BETWEEN ? AND ?)
          ORDER BY id DESC LIMIT 1
        `).get(startMs - twoHours, startMs + twoHours, startMs - twoHours, startMs + twoHours);

        if (row && row.payload_json) {
          return JSON.parse(row.payload_json);
        }
      }

      return null;
    } catch (err) {
      console.error('[DIAG DB ERROR] Failed to get environmental replay:', err.message);
      return null;
    }
  }

  restoreFromDiskArchives(archiveDir = path.resolve(__dirname, '../../scratch/mission_archives')) {
    if (!this.db || !fs.existsSync(archiveDir)) return 0;
    let restored = 0;
    try {
      const files = fs.readdirSync(archiveDir).filter(f => f.endsWith('_diag.json'));
      for (const file of files) {
        try {
          const content = fs.readFileSync(path.join(archiveDir, file), 'utf8');
          const payload = JSON.parse(content);
          if (payload && (payload.uuid || payload.metadata?.uuid)) {
            const res = this.saveDiagnostic(payload);
            if (res && res.success) restored++;
          }
        } catch (e) {}
      }
    } catch (err) {
      console.error('[DIAG DB RESTORE ERROR]', err.message);
    }
    return restored;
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
    if (!this.db) throw new Error('Diagnostics database not initialized');
    const dir = path.dirname(destPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    const escaped = destPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
    return destPath;
  }

  reopen(newDbPath) {
    this.checkpointWal();
    this.close();
    if (newDbPath) {
      this.dbPath = newDbPath;
    }
    return this.init();
  }

  getStats() {
    this.ensureDb();
    const fileStats = getSqliteFileSize(this.dbPath);
    const counts = {
      missions: 0,
      photos: 0,
      environmentalReplays: 0,
      cadAlignmentLogs: 0,
      syncPeers: 0
    };
    if (this.db) {
      try { counts.missions = this.db.prepare('SELECT COUNT(*) AS c FROM mission_diagnostics WHERE deleted_at IS NULL').get()?.c || 0; } catch (_) {}
      try { counts.photos = this.db.prepare('SELECT COUNT(*) AS c FROM photo_records WHERE deleted_at IS NULL').get()?.c || 0; } catch (_) {}
      try { counts.environmentalReplays = this.db.prepare('SELECT COUNT(*) AS c FROM environmental_replay WHERE deleted_at IS NULL').get()?.c || 0; } catch (_) {}
      try { counts.cadAlignmentLogs = this.db.prepare('SELECT COUNT(*) AS c FROM cad_alignment_logs').get()?.c || 0; } catch (_) {}
      try { counts.syncPeers = this.db.prepare('SELECT COUNT(*) AS c FROM sync_cursors').get()?.c || 0; } catch (_) {}
    }
    return {
      name: 'missions.db',
      ...fileStats,
      journalMode: this.journalMode,
      integrityOk: this.integrityOk,
      lastRecovery: this.lastRecovery,
      counts
    };
  }

  getSyncCursors() {
    this.ensureDb();
    if (!this.db) return [];
    try {
      return this.db.prepare('SELECT * FROM sync_cursors ORDER BY updated_at DESC').all();
    } catch (_) {
      return [];
    }
  }

  upsertSyncCursor(cursor = {}) {
    this.ensureDb();
    if (!this.db || !cursor.peer_node_id) return false;
    const nowIso = new Date().toISOString();
    try {
      this.db.prepare(`
        INSERT INTO sync_cursors (peer_node_id, peer_name, peer_url, last_pushed_at, last_pulled_at, scope, auto_sync, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(peer_node_id) DO UPDATE SET
          peer_name = COALESCE(excluded.peer_name, sync_cursors.peer_name),
          peer_url = COALESCE(excluded.peer_url, sync_cursors.peer_url),
          last_pushed_at = COALESCE(excluded.last_pushed_at, sync_cursors.last_pushed_at),
          last_pulled_at = COALESCE(excluded.last_pulled_at, sync_cursors.last_pulled_at),
          scope = COALESCE(excluded.scope, sync_cursors.scope),
          auto_sync = COALESCE(excluded.auto_sync, sync_cursors.auto_sync),
          updated_at = excluded.updated_at
      `).run(
        cursor.peer_node_id,
        cursor.peer_name || null,
        cursor.peer_url || null,
        cursor.last_pushed_at || null,
        cursor.last_pulled_at || null,
        cursor.scope || 'metadata',
        cursor.auto_sync !== undefined ? (cursor.auto_sync ? 1 : 0) : 0,
        nowIso
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  saveCadAlignmentLog(payload = {}) {
    this.ensureDb();
    if (!this.db) return { success: false, error: 'Database not initialized' };
    const report = (payload && typeof payload.report === 'object' && payload.report) ? payload.report : payload;
    const logId = String(payload.logId || report.logId || `cadlog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`).trim();
    const flightId = String(payload.flightId || report.flightId || 'active-mission').trim() || 'active-mission';
    const missionUuid = payload.missionUuid || report.missionUuid || null;
    const sourceKind = String(payload.sourceKind || report.sourceKind || 'cad_mesh').slice(0, 64);
    const archMode = String((report.opts && report.opts.archMode) || payload.archMode || 'cad_lod3').slice(0, 32);
    const counts = (report.summary && report.summary.counts) ? report.summary.counts : {};
    const totalEdits = Number(report.summary && report.summary.activeEdits) || 0;
    const nowIso = new Date().toISOString();
    const createdAt = String(report.createdAt || nowIso);
    const aiHints = Array.isArray(report.aiHints) ? report.aiHints : [];

    try {
      this.db.prepare(`
        INSERT INTO cad_alignment_logs (
          log_id, flight_id, mission_uuid, source_kind, arch_mode,
          total_edits, wall_aligns, step_wall_aligns, roof_merges,
          openings_added, openings_edited, openings_aligned, openings_deleted, blocks_deleted,
          report_json, ai_hints_json, created_at, updated_at, origin_node_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(log_id) DO UPDATE SET
          flight_id = excluded.flight_id,
          mission_uuid = COALESCE(excluded.mission_uuid, cad_alignment_logs.mission_uuid),
          source_kind = excluded.source_kind,
          arch_mode = excluded.arch_mode,
          total_edits = excluded.total_edits,
          wall_aligns = excluded.wall_aligns,
          step_wall_aligns = excluded.step_wall_aligns,
          roof_merges = excluded.roof_merges,
          openings_added = excluded.openings_added,
          openings_edited = excluded.openings_edited,
          openings_aligned = excluded.openings_aligned,
          openings_deleted = excluded.openings_deleted,
          blocks_deleted = excluded.blocks_deleted,
          report_json = excluded.report_json,
          ai_hints_json = excluded.ai_hints_json,
          updated_at = excluded.updated_at,
          origin_node_id = excluded.origin_node_id
      `).run(
        logId,
        flightId,
        missionUuid,
        sourceKind,
        archMode,
        totalEdits,
        Number(counts.wallAligns) || 0,
        Number(counts.stepWallAligns) || 0,
        Number(counts.roofMerges) || 0,
        Number(counts.openingsAdded) || 0,
        Number(counts.openingsEdited) || 0,
        Number(counts.openingsAligned) || 0,
        Number(counts.openingsDeleted) || 0,
        Number(counts.blocksDeleted) || 0,
        JSON.stringify(report),
        JSON.stringify(aiHints),
        createdAt,
        nowIso,
        this.nodeId || null
      );
      return { success: true, logId, flightId, missionUuid, totalEdits, updatedAt: nowIso };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  getCadAlignmentLogs(options = {}) {
    this.ensureDb();
    if (!this.db) return [];
    const limit = Math.max(1, Math.min(200, Number(options.limit) || 25));
    const offset = Math.max(0, Number(options.offset) || 0);
    const clauses = [];
    const params = [];
    if (options.flightId) {
      clauses.push('flight_id = ?');
      params.push(String(options.flightId));
    }
    if (options.missionUuid) {
      clauses.push('mission_uuid = ?');
      params.push(String(options.missionUuid));
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    try {
      const rows = this.db.prepare(`
        SELECT * FROM cad_alignment_logs
        ${whereSql}
        ORDER BY updated_at DESC
        LIMIT ? OFFSET ?
      `).all(...params, limit, offset);
      return rows.map(r => {
        let report = null;
        let aiHints = [];
        try { report = r.report_json ? JSON.parse(r.report_json) : null; } catch (_) {}
        try { aiHints = r.ai_hints_json ? JSON.parse(r.ai_hints_json) : []; } catch (_) {}
        return {
          id: r.id,
          logId: r.log_id,
          flightId: r.flight_id,
          missionUuid: r.mission_uuid,
          sourceKind: r.source_kind,
          archMode: r.arch_mode,
          totalEdits: r.total_edits,
          counts: {
            wallAligns: r.wall_aligns,
            stepWallAligns: r.step_wall_aligns,
            roofMerges: r.roof_merges,
            openingsAdded: r.openings_added,
            openingsEdited: r.openings_edited,
            openingsAligned: r.openings_aligned,
            openingsDeleted: r.openings_deleted,
            blocksDeleted: r.blocks_deleted
          },
          aiHints,
          report,
          createdAt: r.created_at,
          updatedAt: r.updated_at
        };
      });
    } catch (_) {
      return [];
    }
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch (e) {}
      this.db = null;
    }
  }
}

module.exports = {
  DiagnosticsDatabase,
  DEFAULT_DB_PATH
};
