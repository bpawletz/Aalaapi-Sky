/**
 * src/bridge/ClientSyncManager.js
 * Client-Side Companion Database Storage, Backup/Restore, LAN Peer Sync,
 * Android/Browser Offline IndexedDB Bidirectional Sync, and Optional Cloud Hub Manager.
 */

const DB_SYNC_SCOPE_LS_KEY = 'aalaapi_db_sync_scope';

function formatDbBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

class ClientSyncManagerEngine {
  constructor() {
    this.scope = this._loadScope();
    this.lastStatus = null;
    this.isSyncing = false;
    this._uiWired = false;
  }

  _loadScope() {
    if (typeof localStorage === 'undefined') return 'metadata';
    try {
      const saved = localStorage.getItem(DB_SYNC_SCOPE_LS_KEY);
      if (['metadata', 'thumbnails', 'full'].includes(saved)) return saved;
    } catch (_) {}
    return 'metadata';
  }

  setScope(scope) {
    const valid = ['metadata', 'thumbnails', 'full'].includes(scope) ? scope : 'metadata';
    this.scope = valid;
    if (typeof localStorage !== 'undefined') {
      try { localStorage.setItem(DB_SYNC_SCOPE_LS_KEY, valid); } catch (_) {}
    }
    return valid;
  }

  getApiBase() {
    if (typeof getCompanionApiBase === 'function') {
      return getCompanionApiBase();
    }
    return 'http://127.0.0.1:8765';
  }

  getAuthHeaders(extra = {}) {
    const headers = { ...extra };
    try {
      const token = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_companion_auth_token') : '';
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch (_) {}
    return headers;
  }

  async fetchCompanionDbStatus() {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/status`, { headers: this.getAuthHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Failed to read Companion DB status');
    this.lastStatus = data;
    return data;
  }

  async createBackup({ scope = this.scope, includePasskeys = false, label = '' } = {}) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/backup`, {
      method: 'POST',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ scope, includePasskeys, label })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Backup failed (HTTP ${res.status})`);
    return data;
  }

  getBackupDownloadUrl(filename) {
    return `${this.getApiBase()}/api/db/backups/${encodeURIComponent(filename)}`;
  }

  async restoreFromBuffer(arrayBuffer, { mode = 'merge', filename = 'backup.zip' } = {}) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/restore?mode=${encodeURIComponent(mode)}`, {
      method: 'POST',
      headers: this.getAuthHeaders({
        'Content-Type': 'application/octet-stream',
        'X-Backup-Filename': filename
      }),
      body: arrayBuffer
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Restore failed (HTTP ${res.status})`);
    return data;
  }

  async mergeConflictFile(conflictFilename) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/restore`, {
      method: 'POST',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ mode: 'merge', conflictFilename })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Conflict merge failed (HTTP ${res.status})`);
    return data;
  }

  async migrateDataDir(targetDir) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/migrate-dir`, {
      method: 'POST',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ targetDir, saveToConfig: true })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Migration failed (HTTP ${res.status})`);
    return data;
  }

  async repairDatabases(db = 'all') {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/repair`, {
      method: 'POST',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ db })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Repair failed (HTTP ${res.status})`);
    return data;
  }

  async fetchLanPeers(scan = true) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/sync/peers?scan=${scan ? '1' : '0'}`, {
      headers: this.getAuthHeaders()
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Peer scan failed (HTTP ${res.status})`);
    return data;
  }

  async addLanPeer(url, name = '', scope = this.scope) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/sync/peers`, {
      method: 'POST',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ url, name, scope })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Failed to save peer (HTTP ${res.status})`);
    return data;
  }

  async syncPeerNow(peerUrl, scope = this.scope) {
    const apiBase = this.getApiBase();
    const res = await fetch(`${apiBase}/api/db/sync/now`, {
      method: 'POST',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ peerUrl, scope })
    });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || `Peer sync failed (HTTP ${res.status})`);
    return data;
  }

  /**
   * Bidirectional sync between this browser/Android client's OfflineDbStore (IndexedDB)
   * and the connected Companion Bridge.
   */
  async syncClientWithCompanion(scope = this.scope) {
    if (this.isSyncing) return { skipped: true, reason: 'Sync already in progress' };
    if (typeof OfflineDbStore === 'undefined') {
      throw new Error('OfflineDbStore is unavailable');
    }

    this.isSyncing = true;
    try {
      const apiBase = this.getApiBase();

      // 1. Flush any offline queued mutations to Companion first
      const outbox = await OfflineDbStore.getOutbox();
      let pushedCount = 0;
      if (outbox.length > 0) {
        const grouped = { missions: [], photos: [], checklistLogs: [] };
        for (const item of outbox) {
          if (item.table === 'missions') grouped.missions.push(item.record);
          else if (item.table === 'photos') grouped.photos.push(item.record);
          else if (item.table === 'checklistLogs') grouped.checklistLogs.push(item.record);
        }
        const pushRes = await fetch(`${apiBase}/api/db/sync/delta`, {
          method: 'POST',
          headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ originNodeId: 'client_offline', delta: grouped })
        });
        if (pushRes.ok) {
          await OfflineDbStore.removeOutboxIds(outbox.map(o => o.id));
          pushedCount = outbox.length;
        }
      }

      // 2. Pull incremental deltas since last cursor for this Companion node
      const status = this.lastStatus || await this.fetchCompanionDbStatus().catch(() => null);
      const nodeId = status?.nodeId || 'default_companion';
      const since = (await OfflineDbStore.getSyncCursor(nodeId)) || '';

      const pullRes = await fetch(
        `${apiBase}/api/db/sync/delta?since=${encodeURIComponent(since)}&scope=${encodeURIComponent(scope)}&includeAuth=0`,
        { headers: this.getAuthHeaders() }
      );
      if (!pullRes.ok) throw new Error(`Delta pull failed (HTTP ${pullRes.status})`);
      const pullData = await pullRes.json();

      const applied = await OfflineDbStore.mergeDelta(pullData);
      if (pullData.serverTime) {
        await OfflineDbStore.setSyncCursor(pullData.nodeId || nodeId, pullData.serverTime);
      }

      return {
        success: true,
        companionNodeId: pullData.nodeId || nodeId,
        pushedCount,
        pulled: applied,
        syncedAt: new Date().toISOString()
      };
    } finally {
      this.isSyncing = false;
    }
  }

  /**
   * Optional Cloud Hub: mirrors cached missions & checklists to Firestore via CloudSyncService.
   */
  async syncMetadataWithFirestore() {
    if (typeof CloudSyncService === 'undefined' || !CloudSyncService.isConfigured()) {
      throw new Error('Firebase Cloud Sync is not configured yet (open Pilot Auth -> Cloud Sync Setup).');
    }
    if (typeof OfflineDbStore === 'undefined') {
      throw new Error('OfflineDbStore is unavailable');
    }

    const missions = await OfflineDbStore.getAll('missions');
    const checklists = await OfflineDbStore.getAll('checklists');
    let pushedMissions = 0;
    let pushedChecklists = 0;

    // Push compact mission metadata (stay well under Firestore 1MB doc cap)
    for (const m of missions.slice(0, 50)) {
      const compact = {
        archive_id: m.archive_id,
        uuid: m.uuid,
        filename: m.filename,
        created_at: m.created_at,
        updated_at: m.updated_at || m.created_at,
        flight_pattern: m.flight_pattern,
        altitude: m.altitude,
        speed: m.speed,
        waypoint_count: m.waypoint_count,
        photo_count: m.photo_count,
        total_distance: m.total_distance,
        estimated_duration: m.estimated_duration,
        execution_status: m.execution_status
      };
      await CloudSyncService.syncMission(m.archive_id || m.uuid, compact);
      pushedMissions++;
    }

    for (const c of checklists.slice(0, 50)) {
      await CloudSyncService.syncChecklistLog(c.log_id, c);
      pushedChecklists++;
    }

    // Pull remote Firestore docs back into local OfflineDbStore
    const remoteMissions = await CloudSyncService.listMissions().catch(() => []);
    const remoteChecklists = await CloudSyncService.listChecklistLogs().catch(() => []);
    const pulled = await OfflineDbStore.mergeDelta({
      missions: remoteMissions,
      checklistLogs: remoteChecklists
    });

    return {
      success: true,
      pushedMissions,
      pushedChecklists,
      pulled
    };
  }

  // ─── Modal UI Controller (#db-sync-modal) ──────────────────────────────────

  openModal() {
    const modal = document.getElementById('db-sync-modal');
    if (!modal) return;
    this.wireUiEvents();
    modal.classList.remove('hidden');
    const scopeSel = document.getElementById('db-sync-scope-select');
    if (scopeSel) scopeSel.value = this.scope;
    this.refreshModalUi();
  }

  closeModal() {
    const modal = document.getElementById('db-sync-modal');
    if (modal) modal.classList.add('hidden');
  }

  _setStatusBanner(msg, type = 'info') {
    const el = document.getElementById('db-sync-feedback-banner');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    el.textContent = msg;
    el.style.borderColor = type === 'error' ? 'rgba(239,68,68,0.5)' : (type === 'success' ? 'rgba(34,197,94,0.5)' : 'rgba(56,189,248,0.5)');
    el.style.color = type === 'error' ? '#fca5a5' : (type === 'success' ? '#86efac' : '#bae6fd');
  }

  async refreshModalUi() {
    const summaryEl = document.getElementById('db-storage-health-summary');
    const conflictBox = document.getElementById('db-onedrive-warning-box');
    const peersListEl = document.getElementById('db-lan-peers-list');
    const backupsListEl = document.getElementById('db-backups-list');
    const offlineStatsEl = document.getElementById('db-offline-cache-stats');

    // 1. Offline IndexedDB stats (always available, even offline)
    if (offlineStatsEl && typeof OfflineDbStore !== 'undefined') {
      try {
        const stats = await OfflineDbStore.getStorageStats();
        offlineStatsEl.innerHTML = `
          <span>Missions: <strong>${stats.counts.missions}</strong></span> &bull;
          <span>Photos: <strong>${stats.counts.photos}</strong></span> &bull;
          <span>Checklists: <strong>${stats.counts.checklists}</strong></span> &bull;
          <span>Pending Outbox: <strong>${stats.counts.pendingOutbox}</strong></span> &bull;
          <span>Cache Size: <strong>${formatDbBytes(stats.estimatedBytes)}</strong></span>
        `;
      } catch (_) {}
    }

    // 2. Companion DB status & size telemetry
    try {
      const st = await this.fetchCompanionDbStatus();
      if (summaryEl) {
        const m = st.databases?.missions || {};
        const a = st.databases?.auth || {};
        const c = st.databases?.checklist || {};
        const est = st.estimatedScopeSizes || {};
        summaryEl.innerHTML = `
          <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap:8px; margin-bottom:8px;">
            <div style="background:rgba(0,0,0,0.25); padding:8px; border-radius:6px; border:1px solid var(--border-color);">
              <div style="font-size:0.65rem; color:var(--text-muted);">TOTAL DB SIZE</div>
              <div style="font-size:0.95rem; font-weight:700; color:#38bdf8;">${st.formattedTotalDbSize || '0 B'}</div>
              <div style="font-size:0.65rem; color:var(--text-muted);">Node: ${String(st.nodeId || '').slice(0, 14)}…</div>
            </div>
            <div style="background:rgba(0,0,0,0.25); padding:8px; border-radius:6px; border:1px solid var(--border-color);">
              <div style="font-size:0.65rem; color:var(--text-muted);">missions.db</div>
              <div style="font-size:0.85rem; font-weight:600;">${m.formattedSize || '0 B'}</div>
              <div style="font-size:0.65rem; color:var(--text-muted);">${m.counts?.missions || 0} missions, ${m.counts?.photos || 0} photos</div>
            </div>
            <div style="background:rgba(0,0,0,0.25); padding:8px; border-radius:6px; border:1px solid var(--border-color);">
              <div style="font-size:0.65rem; color:var(--text-muted);">checklist.db</div>
              <div style="font-size:0.85rem; font-weight:600;">${c.formattedSize || '0 B'}</div>
              <div style="font-size:0.65rem; color:var(--text-muted);">${c.counts?.logs || 0} signed logs</div>
            </div>
            <div style="background:rgba(0,0,0,0.25); padding:8px; border-radius:6px; border:1px solid var(--border-color);">
              <div style="font-size:0.65rem; color:var(--text-muted);">auth.db</div>
              <div style="font-size:0.85rem; font-weight:600;">${a.formattedSize || '0 B'}</div>
              <div style="font-size:0.65rem; color:var(--text-muted);">${a.counts?.users || 0} pilots, ${a.counts?.passkeys || 0} passkeys</div>
            </div>
          </div>
          <div style="font-size:0.7rem; color:var(--text-muted); word-break:break-all;">
            <strong>Active Data Dir:</strong> <code>${st.dataDir || ''}</code><br/>
            <strong>Est. Scope Size:</strong> Metadata (${est.metadata?.formatted || '0 B'}) &bull; +Thumbnails (${est.thumbnails?.formatted || '0 B'}) &bull; Full (${est.full?.formatted || '0 B'})
          </div>
        `;
      }

      if (conflictBox) {
        const hasCloudWarn = Boolean(st.isCloudSynced);
        const conflicts = Array.isArray(st.conflictFiles) ? st.conflictFiles : [];
        const recoveries = Array.isArray(st.lastRecoveries) ? st.lastRecoveries : [];
        if (hasCloudWarn || conflicts.length > 0 || recoveries.length > 0) {
          conflictBox.classList.remove('hidden');
          let html = '';
          if (recoveries.length > 0) {
            html += recoveries.map(r =>
              `<div style="margin-bottom:6px; color:#fbbf24;">🛠️ <strong>Auto-Recovered ${r.dbName || 'SQLite DB'}:</strong> Quarantined corrupt file to <code>${r.quarantinedFile || ''}</code> and restored healthy schema (Integrity: ${r.integrityOk ? 'OK' : 'Check Needed'}).</div>`
            ).join('');
          }
          if (hasCloudWarn) {
            html += `<div style="margin-bottom:6px;">⚠️ <strong>Cloud-Synced Directory Detected:</strong> Running SQLite inside OneDrive/Dropbox can cause sync conflict forks (enforcing safe DELETE journal mode). Recommended local path: <code>${st.recommendedDataDir}</code>
              <button type="button" id="db-btn-relocate-recommended" class="btn-secondary" style="margin-left:8px; padding:3px 8px; font-size:0.7rem;">📦 Relocate Outside OneDrive</button>
              <button type="button" id="db-btn-repair-all" class="btn-secondary" style="margin-left:6px; padding:3px 8px; font-size:0.7rem;">🛠️ Verify &amp; Repair DBs</button></div>`;
          }
          if (conflicts.length > 0) {
            html += `<div style="margin-top:4px;">🔀 <strong>Conflict DB File(s) Detected:</strong> ` +
              conflicts.map(c => `<span style="display:inline-flex; align-items:center; gap:6px; margin-right:8px;"><code>${c.filename}</code> (${c.formattedSize}) <button type="button" class="btn-secondary db-merge-conflict-btn" data-conflict-file="${c.filename}" style="padding:2px 6px; font-size:0.68rem;">Merge Into Primary</button></span>`).join('') +
              `</div>`;
          }
          conflictBox.innerHTML = html;

          const repairBtn = document.getElementById('db-btn-repair-all');
          if (repairBtn) {
            repairBtn.addEventListener('click', async () => {
              try {
                this._setStatusBanner('Running SQLite integrity check & repair...', 'info');
                const res = await this.repairDatabases('all');
                if (res.repaired > 0) {
                  this._setStatusBanner(`🛠️ Repaired ${res.repaired} corrupted database(s).`, 'success');
                } else {
                  this._setStatusBanner('✅ All Companion databases passed PRAGMA quick_check.', 'success');
                }
                await this.refreshModalUi();
              } catch (err) {
                this._setStatusBanner(`❌ Integrity check failed: ${err.message}`, 'error');
              }
            });
          }

          const relocBtn = document.getElementById('db-btn-relocate-recommended');
          if (relocBtn) {
            relocBtn.addEventListener('click', async () => {
              try {
                this._setStatusBanner('Relocating Companion databases safely...', 'info');
                const res = await this.migrateDataDir(st.recommendedDataDir);
                this._setStatusBanner(`✅ Migrated databases to ${res.dataDir}`, 'success');
                await this.refreshModalUi();
              } catch (err) {
                this._setStatusBanner(`❌ Relocation failed: ${err.message}`, 'error');
              }
            });
          }

          conflictBox.querySelectorAll('.db-merge-conflict-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
              const fname = btn.getAttribute('data-conflict-file');
              try {
                this._setStatusBanner(`Merging ${fname} into primary database...`, 'info');
                const res = await this.mergeConflictFile(fname);
                const m = res.merged || {};
                this._setStatusBanner(`✅ Merged ${fname}: +${m.missions || 0} missions, +${m.photos || 0} photos, +${m.checklistLogs || 0} checklists`, 'success');
                await this.refreshModalUi();
              } catch (err) {
                this._setStatusBanner(`❌ Merge failed: ${err.message}`, 'error');
              }
            });
          });
        } else {
          conflictBox.classList.add('hidden');
        }
      }

      if (backupsListEl) {
        const list = Array.isArray(st.backups) ? st.backups : [];
        if (list.length === 0) {
          backupsListEl.innerHTML = '<div style="font-size:0.72rem; color:var(--text-muted);">No local backups created yet.</div>';
        } else {
          backupsListEl.innerHTML = list.slice(0, 6).map(b => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 8px; background:rgba(0,0,0,0.2); border-radius:4px; margin-bottom:4px; font-size:0.72rem;">
              <span><strong>${b.filename}</strong> <span style="color:var(--text-muted);">(${b.formattedSize}, ${b.scope})</span></span>
              <a href="${this.getBackupDownloadUrl(b.filename)}" download="${b.filename}" class="btn-secondary" style="padding:2px 8px; font-size:0.68rem; text-decoration:none;">⬇ Download</a>
            </div>
          `).join('');
        }
      }

      if (peersListEl) {
        const peers = Array.isArray(st.peers) ? st.peers : [];
        if (peers.length === 0) {
          peersListEl.innerHTML = '<div style="font-size:0.72rem; color:var(--text-muted);">No peer Companions paired yet. Click "Scan LAN" or add a peer URL.</div>';
        } else {
          peersListEl.innerHTML = peers.map(p => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 8px; background:rgba(0,0,0,0.2); border-radius:4px; margin-bottom:4px; font-size:0.72rem;">
              <div>
                <strong>${p.name || p.url}</strong> <span style="color:var(--text-muted);">(${p.url})</span>
                <div style="font-size:0.65rem; color:var(--text-muted);">Last sync: ${p.lastPulledAt ? new Date(p.lastPulledAt).toLocaleString() : 'Never'}</div>
              </div>
              <button type="button" class="btn-primary db-sync-peer-btn" data-peer-url="${p.url}" style="padding:3px 10px; font-size:0.7rem;">🔄 Sync Now</button>
            </div>
          `).join('');
          peersListEl.querySelectorAll('.db-sync-peer-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
              const peerUrl = btn.getAttribute('data-peer-url');
              try {
                this._setStatusBanner(`Syncing with ${peerUrl} (${this.scope})...`, 'info');
                const res = await this.syncPeerNow(peerUrl, this.scope);
                this._setStatusBanner(`✅ Synced with ${res.peerName}: pulled ${res.pulled?.missions || 0} missions / ${res.pulled?.checklistLogs || 0} checklists`, 'success');
                await this.refreshModalUi();
              } catch (err) {
                this._setStatusBanner(`❌ Peer sync failed: ${err.message}`, 'error');
              }
            });
          });
        }
      }
    } catch (err) {
      if (summaryEl) {
        summaryEl.innerHTML = `<div style="font-size:0.75rem; color:#fbbf24;">⚠️ Companion Bridge offline (${err.message}). Local Offline IndexedDB cache remains active.</div>`;
      }
    }
  }

  wireUiEvents() {
    if (this._uiWired) return;
    this._uiWired = true;

    const closeBtn = document.getElementById('close-db-sync-modal-btn');
    if (closeBtn) closeBtn.addEventListener('click', () => this.closeModal());

    const scopeSel = document.getElementById('db-sync-scope-select');
    if (scopeSel) {
      scopeSel.addEventListener('change', () => {
        this.setScope(scopeSel.value);
      });
    }

    const createBackupBtn = document.getElementById('db-btn-create-backup');
    if (createBackupBtn) {
      createBackupBtn.addEventListener('click', async () => {
        try {
          const includePasskeys = Boolean(document.getElementById('db-backup-include-passkeys')?.checked);
          this._setStatusBanner(`Creating atomic hot backup (${this.scope})...`, 'info');
          const res = await this.createBackup({ scope: this.scope, includePasskeys });
          this._setStatusBanner(`✅ Backup created: ${res.filename} (${res.formattedSize})`, 'success');
          await this.refreshModalUi();
        } catch (err) {
          this._setStatusBanner(`❌ Backup failed: ${err.message}`, 'error');
        }
      });
    }

    const restoreBtn = document.getElementById('db-btn-restore-file');
    const restoreInput = document.getElementById('db-restore-file-input');
    if (restoreBtn && restoreInput) {
      restoreBtn.addEventListener('click', () => restoreInput.click());
      restoreInput.addEventListener('change', async () => {
        const file = restoreInput.files?.[0];
        if (!file) return;
        const mode = document.getElementById('db-restore-mode-select')?.value || 'merge';
        try {
          this._setStatusBanner(`Restoring ${file.name} (mode: ${mode})...`, 'info');
          const buf = await file.arrayBuffer();
          const res = await this.restoreFromBuffer(buf, { mode, filename: file.name });
          this._setStatusBanner(`✅ Restore complete (${res.mode}): merged ${res.merged?.missions || 0} missions, ${res.merged?.checklistLogs || 0} checklists`, 'success');
          await this.refreshModalUi();
        } catch (err) {
          this._setStatusBanner(`❌ Restore failed: ${err.message}`, 'error');
        } finally {
          restoreInput.value = '';
        }
      });
    }

    const scanPeersBtn = document.getElementById('db-btn-scan-peers');
    if (scanPeersBtn) {
      scanPeersBtn.addEventListener('click', async () => {
        try {
          this._setStatusBanner('Scanning LAN via mDNS for Companion peers...', 'info');
          const data = await this.fetchLanPeers(true);
          if (this.lastStatus) this.lastStatus.peers = data.peers;
          this._setStatusBanner(`✅ Found ${data.peers.length} Companion peer(s) on LAN`, 'success');
          await this.refreshModalUi();
        } catch (err) {
          this._setStatusBanner(`❌ LAN scan failed: ${err.message}`, 'error');
        }
      });
    }

    const addPeerBtn = document.getElementById('db-btn-add-peer');
    if (addPeerBtn) {
      addPeerBtn.addEventListener('click', async () => {
        const urlInput = document.getElementById('db-peer-url-input');
        const peerUrl = urlInput?.value?.trim();
        if (!peerUrl) return;
        try {
          await this.addLanPeer(peerUrl, peerUrl, this.scope);
          if (urlInput) urlInput.value = '';
          this._setStatusBanner(`✅ Added Companion peer: ${peerUrl}`, 'success');
          await this.refreshModalUi();
        } catch (err) {
          this._setStatusBanner(`❌ Failed to add peer: ${err.message}`, 'error');
        }
      });
    }

    const syncClientBtn = document.getElementById('db-btn-sync-client');
    if (syncClientBtn) {
      syncClientBtn.addEventListener('click', async () => {
        try {
          this._setStatusBanner(`Syncing local Offline DB with Companion (${this.scope})...`, 'info');
          const res = await this.syncClientWithCompanion(this.scope);
          this._setStatusBanner(`✅ Offline DB synced: pushed ${res.pushedCount}, pulled ${res.pulled?.missions || 0} missions & ${res.pulled?.checklists || 0} checklists`, 'success');
          await this.refreshModalUi();
        } catch (err) {
          this._setStatusBanner(`❌ Offline DB sync failed: ${err.message}`, 'error');
        }
      });
    }

    const cloudSyncBtn = document.getElementById('db-btn-cloud-sync-now');
    if (cloudSyncBtn) {
      cloudSyncBtn.addEventListener('click', async () => {
        try {
          this._setStatusBanner('Syncing metadata with Cloud Hub (Firestore)...', 'info');
          const res = await this.syncMetadataWithFirestore();
          this._setStatusBanner(`✅ Cloud Hub synced: pushed ${res.pushedMissions} missions, ${res.pushedChecklists} checklists`, 'success');
          await this.refreshModalUi();
        } catch (err) {
          this._setStatusBanner(`❌ Cloud Hub sync failed: ${err.message}`, 'error');
        }
      });
    }
  }
}

const ClientSyncManager = new ClientSyncManagerEngine();

if (typeof window !== 'undefined') {
  window.ClientSyncManager = ClientSyncManager;
} else if (typeof global !== 'undefined') {
  global.ClientSyncManager = ClientSyncManager;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ClientSyncManagerEngine, ClientSyncManager, formatDbBytes };
}
