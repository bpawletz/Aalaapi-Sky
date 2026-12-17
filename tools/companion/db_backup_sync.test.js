/**
 * tools/companion/db_backup_sync.test.js
 * Unit & integration tests for Companion DB portability, size telemetry,
 * hot atomic backup/restore, OneDrive conflict merging, LAN delta sync,
 * and client-side OfflineDbStore.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const {
  resolveDataDir,
  isCloudSyncedPath,
  getOrCreateNodeIdentity,
  detectConflictDbFiles,
  formatBytes
} = require('./data_paths.js');
const { DiagnosticsDatabase } = require('./diagnostics_db.js');
const { AuthDatabase } = require('./auth_db.js');
const { ChecklistDatabase } = require('./checklist_db.js');
const { DbBackupManager, extractZipBuffer } = require('./db_backup_manager.js');
const { DbSyncEngine } = require('./db_sync_engine.js');
const { OfflineDbStoreEngine } = require('../../src/state/OfflineDbStore.js');

function makeTempDir(prefix = 'aalaapi-db-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createNodeCluster(dir) {
  const identity = getOrCreateNodeIdentity(dir);
  const diagDb = new DiagnosticsDatabase(path.join(dir, 'missions.db'), { nodeId: identity.nodeId });
  const authDb = new AuthDatabase(path.join(dir, 'auth.db'), { nodeId: identity.nodeId });
  const checklistDb = new ChecklistDatabase(path.join(dir, 'checklist.db'), { nodeId: identity.nodeId });
  const backupMgr = new DbBackupManager({ diagDb, authDb, checklistDb, dataDir: dir });
  const syncEngine = new DbSyncEngine({ diagDb, authDb, checklistDb, dataDir: dir });
  return { dir, identity, diagDb, authDb, checklistDb, backupMgr, syncEngine };
}

function closeNodeCluster(cluster) {
  try { cluster.diagDb.close(); } catch (_) {}
  try { cluster.authDb.close(); } catch (_) {}
  try { cluster.checklistDb.close(); } catch (_) {}
  try { fs.rmSync(cluster.dir, { recursive: true, force: true }); } catch (_) {}
}

describe('Companion DB Portability, Size Telemetry, Backup/Restore & Sync (Issue #322)', () => {
  it('resolves data directory precedence and detects OneDrive/cloud-synced paths', () => {
    assert.equal(isCloudSyncedPath('C:\\Users\\pilot\\OneDrive\\code\\Aalaapi-Sky\\scratch'), true);
    assert.equal(isCloudSyncedPath('/Users/pilot/Dropbox/aalaapi'), true);
    assert.equal(isCloudSyncedPath('C:\\Users\\pilot\\AppData\\Local\\AalaapiSky\\data'), false);

    const cliResolved = resolveDataDir({ argv: ['node', 'server.js', '--data-dir', '/tmp/custom-aalaapi'], env: {} });
    assert.equal(path.basename(cliResolved), 'custom-aalaapi');

    const envResolved = resolveDataDir({ argv: ['node', 'server.js'], env: { AALAAPI_DATA_DIR: '/tmp/env-aalaapi' } });
    assert.equal(path.basename(envResolved), 'env-aalaapi');

    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  });

  it('reports accurate SQLite sizes, row counts, scope estimates, and detects conflict files', () => {
    const dir = makeTempDir();
    const node = createNodeCluster(dir);
    try {
      node.diagDb.saveDiagnostic({
        archive_id: 'arc_1',
        uuid: 'mission_001',
        filename: 'mission_001.kmz',
        createdAt: '2026-11-22T10:00:00.000Z',
        flightPattern: 'grid',
        altitude: 60
      });
      node.checklistDb.saveLog({
        log_id: 'chk_001',
        operator_name: 'Pilot A',
        signature: 'SIG_A',
        completed_items: [{ item_id: 'weather_brief', passed: true }],
        bypassed: true
      });
      node.authDb.createPilotUser({ username: 'pilot_a', displayName: 'Pilot A', password: 'Password123!' });

      // Simulate a OneDrive conflict file in the same directory
      const conflictPath = path.join(dir, 'missions-TABLET-TEST01.db');
      fs.writeFileSync(conflictPath, 'dummy-conflict-bytes');

      const status = node.backupMgr.getStorageStatus();
      assert.ok(status.totalDbBytes > 0);
      assert.equal(status.databases.missions.counts.missions, 1);
      assert.equal(status.databases.checklist.counts.logs, 1);
      assert.equal(status.databases.auth.counts.users, 1);
      assert.ok(status.estimatedScopeSizes.metadata.bytes > 0);
      assert.equal(status.conflictFiles.length, 1);
      assert.equal(status.conflictFiles[0].filename, 'missions-TABLET-TEST01.db');

      const compact = node.backupMgr.getCompactSummary();
      assert.equal(compact.missionsCount, 1);
      assert.equal(compact.checklistsCount, 1);
      assert.equal(compact.usersCount, 1);
      assert.ok(compact.totalBytes > 0);
    } finally {
      closeNodeCluster(node);
    }
  });

  it('creates an atomic hot backup ZIP (stripping auth_sessions) and restores via merge & replace', () => {
    const dirA = makeTempDir('aalaapi-bak-a-');
    const dirB = makeTempDir('aalaapi-bak-b-');
    const nodeA = createNodeCluster(dirA);
    const nodeB = createNodeCluster(dirB);
    try {
      nodeA.diagDb.saveDiagnostic({
        archive_id: 'arc_shared',
        uuid: 'mission_shared',
        filename: 'newer.kmz',
        createdAt: '2026-11-22T10:00:00.000Z',
        updatedAt: '2026-11-22T12:00:00.000Z',
        altitude: 80
      });
      nodeA.checklistDb.saveLog({
        log_id: 'chk_a1',
        operator_name: 'Pilot A',
        signature: 'SIG_A1',
        completed_items: [],
        bypassed: true
      });
      const userA = nodeA.authDb.createPilotUser({ username: 'pilot_a', displayName: 'Pilot A', password: 'Password123!' });
      nodeA.authDb.createSession(userA.userId, 'TestAgent');

      // Create backup from Node A
      const backupRes = nodeA.backupMgr.createBackup({ scope: 'metadata' });
      assert.equal(backupRes.success, true);
      assert.ok(fs.existsSync(backupRes.filePath));

      // Verify ZIP contains manifest + 3 DBs and auth_sessions was stripped
      const zipEntries = extractZipBuffer(fs.readFileSync(backupRes.filePath));
      assert.ok(zipEntries.has('manifest.json'));
      assert.ok(zipEntries.has('db/missions.db'));
      assert.ok(zipEntries.has('db/checklist.db'));
      assert.ok(zipEntries.has('db/auth.db'));

      // Node B has an older version of arc_shared + its own unique mission
      nodeB.diagDb.saveDiagnostic({
        archive_id: 'arc_shared',
        uuid: 'mission_shared',
        filename: 'older.kmz',
        createdAt: '2026-11-22T10:00:00.000Z',
        updatedAt: '2026-11-22T11:00:00.000Z',
        altitude: 40
      });
      nodeB.diagDb.saveDiagnostic({
        archive_id: 'arc_b_only',
        uuid: 'mission_b_only',
        filename: 'b_only.kmz',
        createdAt: '2026-11-22T10:30:00.000Z',
        updatedAt: '2026-11-22T10:30:00.000Z',
        altitude: 55
      });

      // Merge Node A backup into Node B
      const restoreRes = nodeB.backupMgr.restoreBackup(backupRes.filePath, { mode: 'merge' });
      assert.equal(restoreRes.success, true);
      assert.equal(restoreRes.mode, 'merge');
      assert.equal(restoreRes.merged.missions, 1); // arc_shared updated via LWW
      assert.equal(restoreRes.merged.checklistLogs, 1);
      assert.equal(restoreRes.merged.users, 1);

      // Verify Node B kept arc_b_only AND upgraded arc_shared to altitude 80
      const statsB = nodeB.backupMgr.getStorageStatus();
      assert.equal(statsB.databases.missions.counts.missions, 2);
      const sharedRow = nodeB.diagDb.db.prepare('SELECT altitude, filename FROM mission_diagnostics WHERE archive_id = ?').get('arc_shared');
      assert.equal(sharedRow.altitude, 80);
      assert.equal(sharedRow.filename, 'newer.kmz');
      // Verify auth_sessions were NOT restored from Node A
      assert.equal(statsB.databases.auth.counts.activeSessions, 0);

      // Test replace mode (should create automatic pre-restore safety backup)
      const replaceRes = nodeB.backupMgr.restoreBackup(backupRes.filePath, { mode: 'replace' });
      assert.equal(replaceRes.success, true);
      assert.ok(replaceRes.safetyBackup && replaceRes.safetyBackup.includes('pre-restore'));
      assert.equal(nodeB.backupMgr.getStorageStatus().databases.missions.counts.missions, 1);
    } finally {
      closeNodeCluster(nodeA);
      closeNodeCluster(nodeB);
    }
  });

  it('merges a standalone OneDrive conflict .db file and migrates data directory safely', () => {
    const dir = makeTempDir('aalaapi-mig-src-');
    const conflictDir = makeTempDir('aalaapi-mig-conf-');
    const targetDir = makeTempDir('aalaapi-mig-dst-');
    const primary = createNodeCluster(dir);
    const conflictNode = createNodeCluster(conflictDir);
    try {
      primary.diagDb.saveDiagnostic({ archive_id: 'arc_primary', uuid: 'u_p', createdAt: '2026-11-22T09:00:00.000Z' });
      conflictNode.diagDb.saveDiagnostic({ archive_id: 'arc_tablet', uuid: 'u_t', createdAt: '2026-11-22T09:30:00.000Z' });
      conflictNode.diagDb.checkpointWal();
      conflictNode.diagDb.close();

      const mergeRes = primary.backupMgr.mergeExternalSqliteFile(path.join(conflictDir, 'missions.db'));
      assert.equal(mergeRes.success, true);
      assert.equal(mergeRes.detectedType, 'missions');
      assert.equal(mergeRes.merged.missions, 1);
      assert.equal(primary.diagDb.getStats().counts.missions, 2);

      // Migrate dataDir to targetDir (saveToConfig: false in test)
      const migRes = primary.backupMgr.migrateDataDir(targetDir, { saveToConfig: false });
      assert.equal(migRes.success, true);
      assert.equal(path.resolve(migRes.dataDir), path.resolve(targetDir));
      assert.equal(primary.diagDb.getStats().counts.missions, 2);
      assert.ok(fs.existsSync(path.join(targetDir, 'missions.db')));
    } finally {
      closeNodeCluster(primary);
      closeNodeCluster(conflictNode);
      try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (_) {}
    }
  });

  it('performs live bidirectional Companion-to-Companion LAN delta sync over HTTP', async () => {
    const dirA = makeTempDir('aalaapi-sync-a-');
    const dirB = makeTempDir('aalaapi-sync-b-');
    const nodeA = createNodeCluster(dirA);
    const nodeB = createNodeCluster(dirB);

    // Spin up minimal HTTP server for Node B exposing /api/db/sync/delta
    const serverB = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/api/db/sync/delta' && req.method === 'GET') {
        const payload = nodeB.syncEngine.exportDelta({
          since: url.searchParams.get('since') || '',
          scope: url.searchParams.get('scope') || 'metadata'
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...payload }));
        return;
      }
      if (url.pathname === '/api/db/sync/delta' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const result = nodeB.syncEngine.applyDelta(JSON.parse(body || '{}'));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(result));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise(resolve => serverB.listen(0, '127.0.0.1', resolve));
    const portB = serverB.address().port;

    try {
      nodeA.diagDb.saveDiagnostic({ archive_id: 'arc_from_a', uuid: 'u_a', createdAt: '2026-11-22T10:00:00.000Z', altitude: 45 });
      nodeA.checklistDb.saveLog({ log_id: 'chk_from_a', operator_name: 'Pilot A', signature: 'SIG_A', completed_items: [], bypassed: true });

      nodeB.diagDb.saveDiagnostic({ archive_id: 'arc_from_b', uuid: 'u_b', createdAt: '2026-11-22T10:05:00.000Z', altitude: 75 });
      nodeB.checklistDb.saveLog({ log_id: 'chk_from_b', operator_name: 'Pilot B', signature: 'SIG_B', completed_items: [], bypassed: true });

      const syncRes = await nodeA.syncEngine.syncWithPeer(`http://127.0.0.1:${portB}`, { scope: 'metadata', peerName: 'NodeB' });
      assert.equal(syncRes.success, true);
      assert.equal(syncRes.pulled.missions, 1);
      assert.equal(syncRes.pulled.checklistLogs, 1);
      assert.equal(syncRes.pushed.missions, 1);
      assert.equal(syncRes.pushed.checklistLogs, 1);

      // Both nodes must now have 2 missions and 2 checklist logs
      assert.equal(nodeA.diagDb.getStats().counts.missions, 2);
      assert.equal(nodeB.diagDb.getStats().counts.missions, 2);
      assert.equal(nodeA.checklistDb.getStats().counts.logs, 2);
      assert.equal(nodeB.checklistDb.getStats().counts.logs, 2);
    } finally {
      await new Promise(resolve => serverB.close(resolve));
      closeNodeCluster(nodeA);
      closeNodeCluster(nodeB);
    }
  });

  it('queues offline client mutations and merges deltas cleanly in OfflineDbStore', async () => {
    const store = new OfflineDbStoreEngine();
    await store.queueOutboxMutation('checklistLogs', {
      log_id: 'chk_offline_1',
      operator_name: 'Field Pilot',
      signature: 'SIG_OFFLINE',
      timestamp: '2026-11-22T11:00:00.000Z'
    });

    const outbox = await store.getOutbox();
    assert.equal(outbox.length, 1);

    const merged = await store.mergeDelta({
      missions: [{ archive_id: 'arc_1', uuid: 'm_1', updated_at: '2026-11-22T12:00:00.000Z', altitude: 50 }],
      checklistLogs: [
        { log_id: 'chk_offline_1', operator_name: 'Tampered', signature: 'TAMPERED' },
        { log_id: 'chk_remote_2', operator_name: 'Desk Pilot', signature: 'SIG_2' }
      ]
    });
    assert.equal(merged.missions, 1);
    assert.equal(merged.checklists, 1); // chk_offline_1 was NOT overwritten (append-only)

    const stats = await store.getStorageStats();
    assert.equal(stats.counts.missions, 1);
    assert.equal(stats.counts.checklists, 2);
    assert.equal(stats.counts.pendingOutbox, 1);
    assert.ok(stats.estimatedBytes > 0);
  });

  it('enforces DELETE journal mode on cloud-synced paths and WAL on local paths (Issue #403)', () => {
    const tmpRoot = makeTempDir('aalaapi-journal-');
    const oneDriveDir = path.join(tmpRoot, 'OneDrive', 'AalaapiSky');
    const localDir = path.join(tmpRoot, 'LocalAppData', 'AalaapiSky');
    fs.mkdirSync(oneDriveDir, { recursive: true });
    fs.mkdirSync(localDir, { recursive: true });

    const cloudDb = new DiagnosticsDatabase(path.join(oneDriveDir, 'missions.db'));
    const localDb = new DiagnosticsDatabase(path.join(localDir, 'missions.db'));
    try {
      assert.equal(cloudDb.journalMode, 'DELETE');
      assert.equal(localDb.journalMode, 'WAL');
      assert.equal(cloudDb.getStats().integrityOk, true);
      assert.equal(localDb.getStats().integrityOk, true);
    } finally {
      try { cloudDb.close(); } catch (_) {}
      try { localDb.close(); } catch (_) {}
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
  });

  it('auto-recovers malformed missions.db on startup, preserves conflict copies, and restores archives (Issue #403)', () => {
    const dir = makeTempDir('aalaapi-corrupt-startup-');
    try {
      // Create a healthy OneDrive conflict copy in the same directory
      const conflictPath = path.join(dir, 'missions-TUF-laptop.db');
      const conflictDb = new DiagnosticsDatabase(conflictPath);
      conflictDb.saveDiagnostic({
        archive_id: 'arc_conflict_001',
        uuid: 'mission_conflict_001',
        filename: 'mission_conflict_001.kmz',
        createdAt: '2026-12-16T10:00:00.000Z',
        flightPattern: 'grid',
        altitude: 55
      });
      conflictDb.close();

      // Create a disk archive JSON
      const archivesDir = path.join(dir, 'mission_archives');
      fs.mkdirSync(archivesDir, { recursive: true });
      fs.writeFileSync(
        path.join(archivesDir, 'mission_arc_002_diag.json'),
        JSON.stringify({
          archive_id: 'arc_disk_002',
          uuid: 'mission_arc_002',
          filename: 'mission_arc_002.kmz',
          createdAt: '2026-12-16T11:00:00.000Z',
          flightPattern: 'orbit',
          altitude: 42
        }),
        'utf8'
      );

      // Write corrupted bytes to primary missions.db + stale -wal sidecar
      const primaryPath = path.join(dir, 'missions.db');
      fs.writeFileSync(primaryPath, Buffer.from('NOT_A_VALID_SQLITE_HEADER_CORRUPT_ONEDRIVE_MERGE'));
      fs.writeFileSync(`${primaryPath}-wal`, Buffer.from('STALE_WAL_BYTES'));

      // Initializing DiagnosticsDatabase must automatically quarantine, rebuild, merge conflict copy, and restore archive
      const recoveredDb = new DiagnosticsDatabase(primaryPath);
      try {
        const stats = recoveredDb.getStats();
        assert.equal(stats.integrityOk, true);
        assert.ok(stats.lastRecovery, 'Expected lastRecovery metadata');
        assert.equal(stats.lastRecovery.integrityOk, true);
        assert.equal(stats.counts.missions, 2);

        // Quarantined corrupt file must exist
        assert.ok(fs.existsSync(stats.lastRecovery.quarantinedPath), 'Quarantined corrupt DB must be preserved');

        // Conflict copy MUST remain intact on disk
        assert.ok(fs.existsSync(conflictPath), 'Conflict copy must be preserved untouched on disk');

        // Subsequent writes must succeed cleanly
        const writeRes = recoveredDb.saveDiagnostic({
          archive_id: 'arc_post_recovery',
          uuid: 'mission_post_recovery',
          createdAt: '2026-12-17T01:00:00.000Z',
          altitude: 60
        });
        assert.equal(writeRes.success, true);
        assert.equal(recoveredDb.getStats().counts.missions, 3);
      } finally {
        recoveredDb.close();
      }
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  });

  it('auto-recovers malformed auth.db and checklist.db and supports resilient migrateDataDir (Issue #403)', () => {
    const srcDir = makeTempDir('aalaapi-corrupt-migrate-src-');
    const dstDir = makeTempDir('aalaapi-corrupt-migrate-dst-');
    try {
      fs.writeFileSync(path.join(srcDir, 'missions.db'), Buffer.from('CORRUPT_MISSIONS_BYTES'));
      fs.writeFileSync(path.join(srcDir, 'auth.db'), Buffer.from('CORRUPT_AUTH_BYTES'));
      fs.writeFileSync(path.join(srcDir, 'checklist.db'), Buffer.from('CORRUPT_CHECKLIST_BYTES'));

      const node = createNodeCluster(srcDir);
      try {
        assert.equal(node.diagDb.getStats().integrityOk, true);
        assert.equal(node.authDb.getStats().integrityOk, true);
        assert.equal(node.checklistDb.getStats().integrityOk, true);

        const status = node.backupMgr.getStorageStatus();
        assert.equal(status.lastRecoveries.length, 3);

        const repairRes = node.backupMgr.repairDatabase('all');
        assert.equal(repairRes.success, true);
        assert.equal(repairRes.checked, 3);

        const migRes = node.backupMgr.migrateDataDir(dstDir, { saveToConfig: false });
        assert.equal(migRes.success, true);
        assert.equal(migRes.dataDir, dstDir);
        assert.ok(fs.existsSync(path.join(dstDir, 'missions.db')));
        assert.ok(fs.existsSync(path.join(dstDir, 'auth.db')));
        assert.ok(fs.existsSync(path.join(dstDir, 'checklist.db')));
      } finally {
        closeNodeCluster(node);
      }
    } finally {
      try { fs.rmSync(srcDir, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(dstDir, { recursive: true, force: true }); } catch (_) {}
    }
  });
});
