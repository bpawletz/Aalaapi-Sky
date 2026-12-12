/**
 * src/state/OfflineDbStore.js
 * Unified Browser & Android WebView IndexedDB Offline Cache + Mutation Outbox.
 * Stores local replicas of Companion SQLite tables (missions, photos, checklists, users)
 * and queues offline field mutations for automatic bidirectional sync upon reconnect.
 */

const OFFLINE_COMPANION_DB_NAME = 'AalaapiSkyOfflineDB';
const OFFLINE_COMPANION_DB_VERSION = 1;
const OFFLINE_STORES = ['missions', 'photos', 'checklists', 'users', 'sync_meta', 'mutation_outbox'];

function isRecordNewer(incoming, existing) {
  if (!existing) return true;
  const incTime = incoming?.updated_at || incoming?.created_at || incoming?.timestamp || '';
  const extTime = existing?.updated_at || existing?.created_at || existing?.timestamp || '';
  if (!extTime) return true;
  if (!incTime) return false;
  if (incTime > extTime) return true;
  if (incTime < extTime) return false;
  return String(incoming?.origin_node_id || '') > String(existing?.origin_node_id || '');
}

class OfflineDbStoreEngine {
  constructor() {
    this._dbPromise = null;
    // In-memory fallback for environments without IndexedDB (e.g. Node unit tests)
    this._mem = {};
    for (const s of OFFLINE_STORES) {
      this._mem[s] = new Map();
    }
  }

  hasIndexedDb() {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  }

  open() {
    if (!this.hasIndexedDb()) return Promise.resolve(null);
    if (this._dbPromise) return this._dbPromise;

    this._dbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(OFFLINE_COMPANION_DB_NAME, OFFLINE_COMPANION_DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains('missions')) db.createObjectStore('missions', { keyPath: 'archive_id' });
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'composite_id' });
          if (!db.objectStoreNames.contains('checklists')) db.createObjectStore('checklists', { keyPath: 'log_id' });
          if (!db.objectStoreNames.contains('users')) db.createObjectStore('users', { keyPath: 'user_id' });
          if (!db.objectStoreNames.contains('sync_meta')) db.createObjectStore('sync_meta', { keyPath: 'key' });
          if (!db.objectStoreNames.contains('mutation_outbox')) db.createObjectStore('mutation_outbox', { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this._dbPromise = null;
          reject(req.error || new Error('Failed to open AalaapiSkyOfflineDB'));
        };
      } catch (err) {
        this._dbPromise = null;
        resolve(null);
      }
    });
    return this._dbPromise;
  }

  _keyFor(storeName, rec) {
    if (!rec || typeof rec !== 'object') return null;
    if (storeName === 'missions') return rec.archive_id || (rec.uuid ? `${rec.uuid}_${rec.created_at || ''}` : null);
    if (storeName === 'photos') return rec.composite_id || (rec.mission_uuid && rec.photo_id ? `${rec.mission_uuid}::${rec.photo_id}` : null);
    if (storeName === 'checklists') return rec.log_id || rec.logId || null;
    if (storeName === 'users') return rec.user_id || rec.userId || null;
    if (storeName === 'sync_meta') return rec.key || null;
    if (storeName === 'mutation_outbox') return rec.id || null;
    return null;
  }

  async getAll(storeName) {
    if (!OFFLINE_STORES.includes(storeName)) return [];
    const db = await this.open();
    if (!db) {
      return Array.from(this._mem[storeName].values());
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch (_) {
        resolve([]);
      }
    });
  }

  async getOne(storeName, key) {
    if (!OFFLINE_STORES.includes(storeName) || !key) return null;
    const db = await this.open();
    if (!db) {
      return this._mem[storeName].get(key) || null;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async putOne(storeName, record) {
    if (!OFFLINE_STORES.includes(storeName) || !record) return false;
    const key = this._keyFor(storeName, record);
    if (!key) return false;

    const normalized = { ...record };
    if (storeName === 'missions' && !normalized.archive_id) normalized.archive_id = key;
    if (storeName === 'photos' && !normalized.composite_id) normalized.composite_id = key;
    if (storeName === 'checklists' && !normalized.log_id) normalized.log_id = key;
    if (storeName === 'users' && !normalized.user_id) normalized.user_id = key;

    const db = await this.open();
    if (!db) {
      this._mem[storeName].set(key, normalized);
      return true;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(normalized);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  /**
   * Merges incoming delta records into the local offline store using LWW semantics
   * (append-only for signed Part 107 checklists).
   */
  async mergeDelta(deltaPayload = {}) {
    const incoming = deltaPayload.delta || deltaPayload;
    const applied = { missions: 0, photos: 0, checklists: 0, users: 0 };

    const mergeStore = async (storeName, rows, appendOnly = false) => {
      if (!Array.isArray(rows) || rows.length === 0) return 0;
      let count = 0;
      for (const row of rows) {
        const key = this._keyFor(storeName, row);
        if (!key) continue;
        const existing = await this.getOne(storeName, key);
        if (appendOnly) {
          if (!existing) {
            await this.putOne(storeName, row);
            count++;
          }
        } else if (!existing || isRecordNewer(row, existing)) {
          await this.putOne(storeName, row);
          count++;
        }
      }
      return count;
    };

    applied.missions = await mergeStore('missions', incoming.missions, false);
    applied.photos = await mergeStore('photos', incoming.photos, false);
    applied.checklists = await mergeStore('checklists', incoming.checklistLogs || incoming.checklists, true);
    applied.users = await mergeStore('users', incoming.users, false);

    return applied;
  }

  async queueOutboxMutation(table, record) {
    if (!table || !record) return null;
    const item = {
      id: `mut_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      table,
      record: {
        ...record,
        updated_at: record.updated_at || new Date().toISOString()
      },
      queuedAt: new Date().toISOString()
    };
    await this.putOne('mutation_outbox', item);
    // Also mirror immediately into local offline store so offline UI sees it right away
    if (table === 'missions') await this.putOne('missions', item.record);
    if (table === 'checklistLogs') await this.putOne('checklists', item.record);
    if (table === 'photos') await this.putOne('photos', item.record);
    return item;
  }

  async getOutbox() {
    return await this.getAll('mutation_outbox');
  }

  async removeOutboxIds(ids = []) {
    if (!Array.isArray(ids) || ids.length === 0) return 0;
    const db = await this.open();
    if (!db) {
      let removed = 0;
      for (const id of ids) {
        if (this._mem.mutation_outbox.delete(id)) removed++;
      }
      return removed;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('mutation_outbox', 'readwrite');
        const store = tx.objectStore('mutation_outbox');
        for (const id of ids) store.delete(id);
        tx.oncomplete = () => resolve(ids.length);
        tx.onerror = () => resolve(0);
      } catch (_) {
        resolve(0);
      }
    });
  }

  async getSyncCursor(nodeId) {
    if (!nodeId) return null;
    const rec = await this.getOne('sync_meta', `cursor:${nodeId}`);
    return rec ? rec.value : null;
  }

  async setSyncCursor(nodeId, isoTimestamp) {
    if (!nodeId) return false;
    return await this.putOne('sync_meta', {
      key: `cursor:${nodeId}`,
      value: isoTimestamp,
      updatedAt: new Date().toISOString()
    });
  }

  async clearAll() {
    const db = await this.open();
    if (!db) {
      for (const s of OFFLINE_STORES) this._mem[s].clear();
      return true;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_STORES, 'readwrite');
        for (const s of OFFLINE_STORES) tx.objectStore(s).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
  }

  async getStorageStats() {
    const [missions, photos, checklists, users, outbox] = await Promise.all([
      this.getAll('missions'),
      this.getAll('photos'),
      this.getAll('checklists'),
      this.getAll('users'),
      this.getAll('mutation_outbox')
    ]);

    let estimatedBytes = 0;
    try {
      estimatedBytes = JSON.stringify({ missions, photos, checklists, users, outbox }).length;
    } catch (_) {}

    let browserQuota = null;
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        browserQuota = {
          usageBytes: est.usage || 0,
          quotaBytes: est.quota || 0
        };
      } catch (_) {}
    }

    return {
      counts: {
        missions: missions.length,
        photos: photos.length,
        checklists: checklists.length,
        users: users.length,
        pendingOutbox: outbox.length
      },
      estimatedBytes,
      browserQuota
    };
  }
}

const OfflineDbStore = new OfflineDbStoreEngine();

if (typeof window !== 'undefined') {
  window.OfflineDbStore = OfflineDbStore;
} else if (typeof global !== 'undefined') {
  global.OfflineDbStore = OfflineDbStore;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { OfflineDbStoreEngine, OfflineDbStore, isRecordNewer };
}
