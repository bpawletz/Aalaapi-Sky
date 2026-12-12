/**
 * tools/companion/db_sync_engine.js
 * Local-First Companion-to-Companion & Client Delta Synchronization Engine.
 *
 * Implements:
 * - Cursor-based incremental delta export across missions.db, checklist.db, auth.db
 * - Deterministic Last-Write-Wins (LWW) conflict resolution (updated_at + origin_node_id tie-breaker)
 * - Append-only immutability for signed Part 107 checklist_logs
 * - Configurable sync scope ('metadata' | 'thumbnails' | 'full')
 * - Direct LAN HTTP/HTTPS peer-to-peer synchronization with SSE progress notifications
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const { getCompanionPaths, getOrCreateNodeIdentity } = require('./data_paths.js');
const { isNewerLww } = require('./db_backup_manager.js');

function httpJsonRequest(targetUrl, { method = 'GET', body = null, headers = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(new Error(`Invalid peer URL: ${targetUrl}`));
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const payloadStr = body !== null && body !== undefined ? JSON.stringify(body) : null;

    const reqHeaders = {
      Accept: 'application/json',
      ...headers
    };
    if (payloadStr !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payloadStr);
    }

    const req = lib.request({
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers: reqHeaders,
      timeout: timeoutMs,
      rejectUnauthorized: false // Allow self-signed local Companion LAN certs
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(json || { ok: true, raw: text });
        } else {
          const msg = json?.error || json?.message || `HTTP ${res.statusCode}`;
          reject(new Error(`Peer ${method} ${parsed.pathname} failed: ${msg}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Peer request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);

    if (payloadStr !== null) {
      req.write(payloadStr);
    }
    req.end();
  });
}

class DbSyncEngine {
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

  getIdentity() {
    return getOrCreateNodeIdentity(this.getPaths().dataDir);
  }

  /**
   * Exports incremental deltas updated strictly after `since` (ISO-8601 UTC string).
   */
  exportDelta({ since = '', scope = 'metadata', limit = 500, includeAuth = true } = {}) {
    const validScope = ['metadata', 'thumbnails', 'full'].includes(scope) ? scope : 'metadata';
    const identity = this.getIdentity();
    const serverTime = new Date().toISOString();
    const cleanSince = typeof since === 'string' ? since.trim() : '';
    const maxRows = Math.min(Math.max(parseInt(limit, 10) || 500, 1), 2000);

    const delta = {
      missions: [],
      photos: [],
      environmentalReplays: [],
      checklistLogs: [],
      checklistTemplates: [],
      users: []
    };
    const mediaManifest = [];

    if (this.diagDb && this.diagDb.ensureDb()) {
      const db = this.diagDb.db;
      try {
        delta.missions = cleanSince
          ? db.prepare('SELECT * FROM mission_diagnostics WHERE COALESCE(updated_at, created_at) > ? ORDER BY COALESCE(updated_at, created_at) ASC LIMIT ?').all(cleanSince, maxRows)
          : db.prepare('SELECT * FROM mission_diagnostics ORDER BY COALESCE(updated_at, created_at) ASC LIMIT ?').all(maxRows);
      } catch (_) {}

      try {
        delta.photos = cleanSince
          ? db.prepare('SELECT * FROM photo_records WHERE COALESCE(updated_at, captured_at, \'\') > ? ORDER BY COALESCE(updated_at, captured_at, \'\') ASC LIMIT ?').all(cleanSince, maxRows)
          : db.prepare('SELECT * FROM photo_records ORDER BY id ASC LIMIT ?').all(maxRows);
      } catch (_) {}

      try {
        delta.environmentalReplays = cleanSince
          ? db.prepare('SELECT * FROM environmental_replay WHERE COALESCE(updated_at, created_at) > ? ORDER BY COALESCE(updated_at, created_at) ASC LIMIT ?').all(cleanSince, maxRows)
          : db.prepare('SELECT * FROM environmental_replay ORDER BY id ASC LIMIT ?').all(maxRows);
      } catch (_) {}

      if (validScope === 'thumbnails' || validScope === 'full') {
        const paths = this.getPaths();
        for (const p of delta.photos) {
          const candidatePath = p.media_rel_path
            ? path.join(paths.dataDir, p.media_rel_path)
            : (validScope === 'full' ? p.raw_path : null);
          if (candidatePath && fs.existsSync(candidatePath)) {
            try {
              const st = fs.statSync(candidatePath);
              if (st.isFile()) {
                mediaManifest.push({
                  missionUuid: p.mission_uuid,
                  photoId: p.photo_id,
                  filename: p.filename,
                  relPath: p.media_rel_path || path.basename(candidatePath),
                  sizeBytes: st.size
                });
              }
            } catch (_) {}
          }
        }
      }
    }

    if (this.checklistDb && this.checklistDb.ensureDb()) {
      const db = this.checklistDb.db;
      try {
        delta.checklistLogs = cleanSince
          ? db.prepare('SELECT * FROM checklist_logs WHERE COALESCE(updated_at, timestamp) > ? ORDER BY COALESCE(updated_at, timestamp) ASC LIMIT ?').all(cleanSince, maxRows)
          : db.prepare('SELECT * FROM checklist_logs ORDER BY timestamp ASC LIMIT ?').all(maxRows);
      } catch (_) {}

      try {
        delta.checklistTemplates = cleanSince
          ? db.prepare('SELECT * FROM checklist_templates WHERE COALESCE(updated_at, \'\') > ? ORDER BY sort_order ASC LIMIT ?').all(cleanSince, maxRows)
          : db.prepare('SELECT * FROM checklist_templates ORDER BY sort_order ASC LIMIT ?').all(maxRows);
      } catch (_) {}
    }

    if (includeAuth && this.authDb && this.authDb.ensureDb()) {
      const db = this.authDb.db;
      try {
        // Export pilot_users only (never ephemeral auth_sessions or origin-bound passkeys)
        delta.users = cleanSince
          ? db.prepare('SELECT * FROM pilot_users WHERE COALESCE(updated_at, last_login_at, created_at) > ? ORDER BY COALESCE(updated_at, last_login_at, created_at) ASC LIMIT ?').all(cleanSince, maxRows)
          : db.prepare('SELECT * FROM pilot_users ORDER BY created_at ASC LIMIT ?').all(maxRows);
      } catch (_) {}
    }

    return {
      nodeId: identity.nodeId,
      hostname: identity.hostname,
      serverTime,
      since: cleanSince || null,
      scope: validScope,
      counts: {
        missions: delta.missions.length,
        photos: delta.photos.length,
        environmentalReplays: delta.environmentalReplays.length,
        checklistLogs: delta.checklistLogs.length,
        checklistTemplates: delta.checklistTemplates.length,
        users: delta.users.length,
        mediaItems: mediaManifest.length
      },
      delta,
      mediaManifest
    };
  }

  /**
   * Applies an incoming delta payload deterministically (LWW for mutable rows, append-only for checklist_logs).
   */
  applyDelta(payload = {}) {
    const incoming = payload.delta || payload;
    const sourceNodeId = payload.nodeId || payload.originNodeId || null;
    const applied = {
      missions: 0,
      photos: 0,
      environmentalReplays: 0,
      checklistLogs: 0,
      checklistTemplates: 0,
      users: 0
    };
    let skipped = 0;

    if (this.diagDb && this.diagDb.ensureDb()) {
      const dest = this.diagDb.db;

      if (Array.isArray(incoming.missions) && incoming.missions.length > 0) {
        const existingStmt = dest.prepare('SELECT archive_id, updated_at, origin_node_id FROM mission_diagnostics WHERE archive_id = ?');
        for (const r of incoming.missions) {
          if (!r || (!r.archive_id && !r.uuid)) continue;
          const archiveId = r.archive_id || `${r.uuid}_${r.created_at || new Date().toISOString()}`;
          const incomingUpdated = r.updated_at || r.created_at || new Date().toISOString();
          const originNode = r.origin_node_id || sourceNodeId;
          const existing = existingStmt.get(archiveId);
          if (!existing || isNewerLww(incomingUpdated, originNode, existing.updated_at, existing.origin_node_id)) {
            this.diagDb.saveDiagnostic({
              archive_id: archiveId,
              uuid: r.uuid,
              filename: r.filename,
              createdAt: r.created_at || incomingUpdated,
              flightPattern: r.flight_pattern,
              altitude: r.altitude,
              speed: r.speed,
              gimbalPitch: r.gimbal_pitch,
              waypointCount: r.waypoint_count,
              photoCount: r.photo_count,
              totalDistance: r.total_distance,
              estimatedDuration: r.estimated_duration,
              userAgent: r.user_agent_json ? (() => { try { return JSON.parse(r.user_agent_json); } catch (_) { return { raw: r.user_agent_raw }; } })() : { raw: r.user_agent_raw || '' },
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
              origin_node_id: originNode
            });
            applied.missions++;
          } else {
            skipped++;
          }
        }
      }

      if (Array.isArray(incoming.photos) && incoming.photos.length > 0) {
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
        for (const r of incoming.photos) {
          if (!r || !r.mission_uuid || !r.photo_id) continue;
          const incomingUpdated = r.updated_at || r.captured_at || new Date().toISOString();
          const originNode = r.origin_node_id || sourceNodeId;
          const existing = existingStmt.get(r.mission_uuid, r.photo_id);
          if (!existing || isNewerLww(incomingUpdated, originNode, existing.updated_at, existing.origin_node_id)) {
            upsertStmt.run(
              r.photo_id, r.mission_uuid, r.filename || `${r.photo_id}.jpg`, r.raw_path || null, r.media_rel_path || null,
              r.preview_url || null, r.thumbnail_url || null, r.waypoint_index ?? null, r.captured_at || null,
              r.actual_lat ?? null, r.actual_lon ?? null, r.actual_alt_agl ?? null, r.actual_pitch ?? null, r.actual_yaw ?? null,
              r.planned_lat ?? null, r.planned_lon ?? null, r.planned_alt ?? null,
              r.delta_h_meters ?? null, r.delta_v_meters ?? null, r.gsd_cm ?? null,
              r.severity || 'clean', r.annotation_count || 0, r.annotations_json || null,
              r.triage_json || null, r.xmp_json || null, r.fiducials_json || null,
              r.quarantined || 0, incomingUpdated, originNode, r.deleted_at || null
            );
            applied.photos++;
          } else {
            skipped++;
          }
        }
      }

      if (Array.isArray(incoming.environmentalReplays) && incoming.environmentalReplays.length > 0) {
        const existsStmt = dest.prepare('SELECT id FROM environmental_replay WHERE mission_uuid = ? AND created_at = ?');
        const insertStmt = dest.prepare(`
          INSERT INTO environmental_replay (
            mission_uuid, start_utc_ms, end_utc_ms, remote_id_count, adsb_count, radar_count,
            payload_json, created_at, updated_at, origin_node_id, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of incoming.environmentalReplays) {
          if (!r || !r.mission_uuid || !r.created_at || !r.payload_json) continue;
          if (!existsStmt.get(r.mission_uuid, r.created_at)) {
            insertStmt.run(
              r.mission_uuid, r.start_utc_ms || 0, r.end_utc_ms || 0,
              r.remote_id_count || 0, r.adsb_count || 0, r.radar_count || 0,
              r.payload_json, r.created_at, r.updated_at || r.created_at, r.origin_node_id || sourceNodeId, r.deleted_at || null
            );
            applied.environmentalReplays++;
          } else {
            skipped++;
          }
        }
      }
    }

    if (this.checklistDb && this.checklistDb.ensureDb()) {
      const dest = this.checklistDb.db;

      if (Array.isArray(incoming.checklistLogs) && incoming.checklistLogs.length > 0) {
        // Append-only: Part 107 signed compliance logs are never mutated
        const insertStmt = dest.prepare(`
          INSERT OR IGNORE INTO checklist_logs (
            log_id, timestamp, operator_name, mission_id, kmz_filename,
            completed_items, airspace_auth_code, template_version, auto_checks, signature,
            updated_at, origin_node_id, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of incoming.checklistLogs) {
          if (!r || !r.log_id || !r.operator_name || !r.signature) continue;
          const completedStr = typeof r.completed_items === 'string' ? r.completed_items : JSON.stringify(r.completed_items || []);
          const autoStr = typeof r.auto_checks === 'string' ? r.auto_checks : JSON.stringify(r.auto_checks || {});
          const info = insertStmt.run(
            r.log_id, r.timestamp || new Date().toISOString(), r.operator_name,
            r.mission_id || '', r.kmz_filename || '', completedStr,
            r.airspace_auth_code || '', r.template_version || 1, autoStr, r.signature,
            r.updated_at || r.timestamp || new Date().toISOString(), r.origin_node_id || sourceNodeId, r.deleted_at || null
          );
          if (info.changes > 0) applied.checklistLogs++;
          else skipped++;
        }
      }

      if (Array.isArray(incoming.checklistTemplates) && incoming.checklistTemplates.length > 0) {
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
        for (const r of incoming.checklistTemplates) {
          if (!r || !r.item_id) continue;
          const incomingUpdated = r.updated_at || new Date().toISOString();
          const originNode = r.origin_node_id || sourceNodeId;
          const existing = existingStmt.get(r.item_id);
          if (!existing || isNewerLww(incomingUpdated, originNode, existing.updated_at, existing.origin_node_id)) {
            upsertStmt.run(
              r.template_id || 'master_v1', r.version || 1, r.phase, r.sort_order, r.item_id,
              r.label, r.helper || '', r.required ?? 1, r.auto_check || null, incomingUpdated, originNode
            );
            applied.checklistTemplates++;
          } else {
            skipped++;
          }
        }
      }
    }

    if (this.authDb && this.authDb.ensureDb() && Array.isArray(incoming.users) && incoming.users.length > 0) {
      const dest = this.authDb.db;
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
      for (const r of incoming.users) {
        if (!r || !r.user_id || !r.username) continue;
        const incomingUpdated = r.updated_at || r.last_login_at || r.created_at || new Date().toISOString();
        const originNode = r.origin_node_id || sourceNodeId;
        const existing = byIdStmt.get(r.user_id);
        if (!existing) {
          const nameOwner = byNameStmt.get(r.username);
          if (nameOwner && nameOwner.user_id !== r.user_id) {
            skipped++;
            continue;
          }
        }
        if (!existing || isNewerLww(incomingUpdated, originNode, existing.updated_at, existing.origin_node_id)) {
          upsertStmt.run(
            r.user_id, r.username, r.email || null, r.google_sub || null, r.avatar_url || null,
            r.display_name || r.username, r.faa_cert_number || '', r.default_laanc_code || '',
            r.signature_data || null, r.password_hash || null, r.preferences_json || '{}',
            r.created_at || incomingUpdated, r.last_login_at || incomingUpdated, incomingUpdated, originNode, r.deleted_at || null
          );
          applied.users++;
        } else {
          skipped++;
        }
      }
    }

    return {
      success: true,
      nodeId: this.getIdentity().nodeId,
      applied,
      skipped
    };
  }

  /**
   * Lists saved sync peers merged with any mDNS-discovered LAN Companion peers (excluding self).
   */
  listPeers(discoveredMdnsPeers = []) {
    const selfId = this.getIdentity().nodeId;
    const saved = this.diagDb ? this.diagDb.getSyncCursors() : [];
    const byKey = new Map();

    for (const row of saved) {
      if (row.peer_node_id === selfId) continue;
      byKey.set(row.peer_node_id, {
        nodeId: row.peer_node_id,
        name: row.peer_name || row.peer_url || row.peer_node_id,
        url: row.peer_url || '',
        lastPushedAt: row.last_pushed_at || null,
        lastPulledAt: row.last_pulled_at || null,
        scope: row.scope || 'metadata',
        autoSync: Boolean(row.auto_sync),
        source: 'saved',
        online: false
      });
    }

    for (const p of (discoveredMdnsPeers || [])) {
      const pid = p.nodeId || p.url;
      if (!pid || pid === selfId) continue;
      const existing = byKey.get(pid);
      if (existing) {
        existing.online = true;
        if (p.url) existing.url = p.url;
        if (p.hostname) existing.name = p.hostname;
        existing.source = 'mdns+saved';
      } else {
        byKey.set(pid, {
          nodeId: pid,
          name: p.hostname || p.name || p.url,
          url: p.url,
          lastPushedAt: null,
          lastPulledAt: null,
          scope: 'metadata',
          autoSync: false,
          source: 'mdns',
          online: true
        });
      }
    }

    return Array.from(byKey.values());
  }

  savePeer({ nodeId, name, url, scope = 'metadata', autoSync = false } = {}) {
    if (!url || typeof url !== 'string') throw new Error('Peer URL is required');
    const cleanUrl = url.trim().replace(/\/+$/, '');
    const peerId = (nodeId && String(nodeId).trim()) || `peer_${Buffer.from(cleanUrl).toString('base64url').slice(0, 16)}`;
    if (this.diagDb) {
      this.diagDb.upsertSyncCursor({
        peer_node_id: peerId,
        peer_name: name || cleanUrl,
        peer_url: cleanUrl,
        scope,
        auto_sync: autoSync
      });
    }
    return { nodeId: peerId, name: name || cleanUrl, url: cleanUrl, scope, autoSync: Boolean(autoSync) };
  }

  /**
   * Executes bidirectional Companion-to-Companion delta sync with a peer over LAN HTTP/HTTPS.
   */
  async syncWithPeer(peerUrl, { scope = 'metadata', authToken = '', peerName = '' } = {}) {
    const cleanUrl = String(peerUrl || '').trim().replace(/\/+$/, '');
    if (!cleanUrl) throw new Error('Peer URL is required for sync');
    const validScope = ['metadata', 'thumbnails', 'full'].includes(scope) ? scope : 'metadata';
    const headers = authToken ? { Authorization: `Bearer ${authToken}` } : {};

    this.onEvent('db_sync_progress', { phase: 'connecting', percent: 10, peerUrl: cleanUrl, scope: validScope });

    // 1. Lookup existing cursor if we already know this peer URL
    const existingPeers = this.diagDb ? this.diagDb.getSyncCursors() : [];
    const existingCursor = existingPeers.find(c => c.peer_url === cleanUrl);
    const pullSince = existingCursor?.last_pulled_at || '';
    const pushSince = existingCursor?.last_pushed_at || '';

    // 2. Pull remote deltas
    this.onEvent('db_sync_progress', { phase: 'pulling', percent: 35, peerUrl: cleanUrl, scope: validScope });
    const pullUrl = `${cleanUrl}/api/db/sync/delta?since=${encodeURIComponent(pullSince)}&scope=${encodeURIComponent(validScope)}`;
    const remotePayload = await httpJsonRequest(pullUrl, { method: 'GET', headers });

    const remoteNodeId = remotePayload.nodeId || existingCursor?.peer_node_id || `peer_${Date.now()}`;
    if (remoteNodeId === this.getIdentity().nodeId) {
      throw new Error('Cannot sync a Companion node with itself');
    }

    const pullResult = this.applyDelta(remotePayload);

    // 3. Export local deltas and push to remote peer
    this.onEvent('db_sync_progress', { phase: 'pushing', percent: 70, peerUrl: cleanUrl, scope: validScope });
    const localDelta = this.exportDelta({ since: pushSince, scope: validScope });
    const pushUrl = `${cleanUrl}/api/db/sync/delta`;
    const pushResult = await httpJsonRequest(pushUrl, { method: 'POST', body: localDelta, headers });

    // 4. Persist updated sync watermarks
    const nowIso = new Date().toISOString();
    if (this.diagDb) {
      this.diagDb.upsertSyncCursor({
        peer_node_id: remoteNodeId,
        peer_name: peerName || remotePayload.hostname || cleanUrl,
        peer_url: cleanUrl,
        last_pulled_at: remotePayload.serverTime || nowIso,
        last_pushed_at: localDelta.serverTime || nowIso,
        scope: validScope
      });
    }

    const summary = {
      success: true,
      peerNodeId: remoteNodeId,
      peerName: peerName || remotePayload.hostname || cleanUrl,
      peerUrl: cleanUrl,
      scope: validScope,
      pulled: pullResult.applied,
      pushed: pushResult.applied || localDelta.counts,
      syncedAt: nowIso
    };

    this.onEvent('db_sync_progress', { phase: 'complete', percent: 100, ...summary });
    return summary;
  }
}

module.exports = {
  DbSyncEngine,
  httpJsonRequest
};
