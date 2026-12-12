/**
 * tools/companion/gpu_queue.js
 * Aalaapi Sky - Unified Sequential GPU Processing Queue (Issue #362)
 *
 * Coordinates heavy GPU/CPU pipelines (NodeODM/WebODM photogrammetry + 3DGS Splat training)
 * so jobs targeting the same physical GPU host execute strictly FIFO (1 at a time),
 * preventing CUDA OOM and WSL2 RAM thrashing on single-GPU machines.
 *
 * Host-aware lanes:
 * - Localhost / 127.0.0.1 / ::1 URLs share the 'local' lane (max 1 concurrent job).
 * - Remote cloud GPU URLs (e.g., Vast.ai / RunPod) get their own 'remote:<host>' lane
 *   so local NodeODM and cloud 3DGS Splat can run in parallel automatically.
 */

const crypto = require('node:crypto');

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function resolveGpuLane(targetUrl) {
  const raw = String(targetUrl || '').trim();
  if (!raw) return 'local';
  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    const parsed = new URL(withProto);
    const host = String(parsed.hostname || '').toLowerCase();
    if (!host || LOCAL_HOSTNAMES.has(host)) return 'local';
    return `remote:${host}`;
  } catch (_) {
    return 'local';
  }
}

function makeQueueId() {
  return `q_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function createGpuQueue(options = {}) {
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : null;
  const dedupWindowMs = Number.isFinite(options.dedupWindowMs) ? options.dedupWindowMs : 2500;
  const maxRecent = Number.isFinite(options.maxRecent) ? options.maxRecent : 12;

  // Map<lane, { running: InternalEntry | null, pending: InternalEntry[] }>
  const lanes = new Map();
  const recent = [];

  function ensureLane(laneName) {
    const key = String(laneName || 'local');
    if (!lanes.has(key)) {
      lanes.set(key, { running: null, pending: [] });
    }
    return lanes.get(key);
  }

  function serializeEntry(entry, position = 0) {
    if (!entry) return null;
    return {
      queueId: entry.queueId,
      type: entry.type,
      lane: entry.lane,
      missionUuid: entry.missionUuid,
      label: entry.label,
      preset: entry.preset,
      taskId: entry.taskId || null,
      status: entry.status,
      position,
      progress: Number.isFinite(entry.progress) ? entry.progress : 0,
      stage: entry.stage || '',
      error: entry.error || null,
      enqueuedAt: entry.enqueuedAt,
      startedAt: entry.startedAt || null,
      finishedAt: entry.finishedAt || null
    };
  }

  function pushRecent(entry) {
    recent.unshift(serializeEntry(entry, 0));
    if (recent.length > maxRecent) {
      recent.length = maxRecent;
    }
  }

  function getSnapshot() {
    const running = [];
    const queued = [];
    const laneSummary = {};

    for (const [laneName, state] of lanes.entries()) {
      if (state.running) {
        running.push(serializeEntry(state.running, 0));
      }
      state.pending.forEach((entry, idx) => {
        queued.push(serializeEntry(entry, idx + 1));
      });
      if (state.running || state.pending.length > 0) {
        laneSummary[laneName] = {
          running: state.running ? state.running.queueId : null,
          pendingCount: state.pending.length
        };
      }
    }

    return {
      updatedAt: new Date().toISOString(),
      totalActive: running.length,
      totalQueued: queued.length,
      running,
      queued,
      recent: recent.slice(0, maxRecent),
      lanes: laneSummary
    };
  }

  function emitUpdate() {
    if (!onUpdate) return;
    try {
      onUpdate(getSnapshot());
    } catch (_) {}
  }

  function findEntry(queueId) {
    const id = String(queueId || '').trim();
    if (!id) return null;
    for (const [laneName, state] of lanes.entries()) {
      if (state.running && state.running.queueId === id) {
        return { laneName, state, entry: state.running, isRunning: true, index: -1 };
      }
      const idx = state.pending.findIndex((e) => e.queueId === id);
      if (idx >= 0) {
        return { laneName, state, entry: state.pending[idx], isRunning: false, index: idx };
      }
    }
    return null;
  }

  function pump(laneName) {
    const state = ensureLane(laneName);
    if (state.running || state.pending.length === 0) return;

    const next = state.pending.shift();
    if (!next || next.cancelRequested) {
      pump(laneName);
      return;
    }

    state.running = next;
    next.status = 'running';
    next.startedAt = new Date().toISOString();
    next.stage = next.stage || `Starting ${next.type === 'splat' ? '3DGS Splat' : 'NodeODM'}...`;
    emitUpdate();

    Promise.resolve()
      .then(() => next.runnerFn(next))
      .then((result) => {
        if (next.cancelRequested || next.status === 'canceled' || result?.canceled) {
          next.status = 'canceled';
          next.stage = 'Canceled';
        } else if (result && result.success === false) {
          next.status = 'failed';
          next.error = result.error || 'Processing task failed';
          next.stage = `❌ ${next.error}`;
        } else {
          next.status = 'completed';
          next.progress = 100;
          next.stage = next.type === 'splat' ? '✅ 3DGS Splat Ready' : '✅ NodeODM Ready';
        }
      })
      .catch((err) => {
        if (next.cancelRequested || next.status === 'canceled') {
          next.status = 'canceled';
          next.stage = 'Canceled';
        } else {
          next.status = 'failed';
          next.error = err?.message || String(err || 'Task failed');
          next.stage = `❌ ${next.error}`;
        }
      })
      .finally(() => {
        next.finishedAt = new Date().toISOString();
        if (state.running === next) {
          state.running = null;
        }
        pushRecent(next);
        emitUpdate();
        // Immediately advance to the next queued job in this lane
        if (state.pending.length > 0) {
          setImmediate(() => pump(laneName));
        }
      });
  }

  /**
   * Enqueue a NodeODM or 3DGS Splat job onto its host-specific GPU lane.
   * @param {object} meta - { type, targetUrl, lane, missionUuid, label, preset }
   * @param {Function} runnerFn - async (entry) => result
   * @param {Function} [cancelFn] - async (entry) => void (invoked only if canceled while running)
   */
  function enqueue(meta = {}, runnerFn, cancelFn = null) {
    if (typeof runnerFn !== 'function') {
      throw new Error('gpuQueue.enqueue requires a runnerFn function');
    }
    const lane = meta.lane || resolveGpuLane(meta.targetUrl);
    const state = ensureLane(lane);
    const type = String(meta.type || 'unknown').toLowerCase();
    const missionUuid = String(meta.missionUuid || '').trim();
    const preset = String(meta.preset || '').trim();
    const nowMs = Date.now();

    // Prevent accidental double-click duplicates within dedupWindowMs
    if (dedupWindowMs > 0 && missionUuid) {
      const candidates = [state.running, ...state.pending].filter(Boolean);
      const dup = candidates.find(
        (c) =>
          c.type === type &&
          c.missionUuid === missionUuid &&
          c.preset === preset &&
          (nowMs - c.enqueuedMs) < dedupWindowMs
      );
      if (dup) {
        const isRunning = state.running === dup;
        const pos = isRunning ? 0 : state.pending.indexOf(dup) + 1;
        return {
          deduplicated: true,
          queued: !isRunning,
          queuePosition: pos,
          item: serializeEntry(dup, pos)
        };
      }
    }

    const willQueue = Boolean(state.running || state.pending.length > 0);
    const activeLabel = state.running ? (state.running.label || state.running.type) : '';
    const queuePosition = willQueue ? state.pending.length + 1 : 0;

    const entry = {
      queueId: makeQueueId(),
      type,
      lane,
      missionUuid,
      label: String(meta.label || (type === 'splat' ? '3DGS Splat' : 'NodeODM')).trim(),
      preset,
      taskId: null,
      status: 'queued',
      progress: 0,
      stage: willQueue
        ? `⏳ Queued (#${queuePosition}${activeLabel ? ` behind ${activeLabel}` : ''})`
        : `Starting ${type === 'splat' ? '3DGS Splat' : 'NodeODM'}...`,
      error: null,
      enqueuedMs: nowMs,
      enqueuedAt: new Date(nowMs).toISOString(),
      startedAt: null,
      finishedAt: null,
      cancelRequested: false,
      runnerFn,
      cancelFn: typeof cancelFn === 'function' ? cancelFn : null
    };

    state.pending.push(entry);
    emitUpdate();

    if (!state.running) {
      // Kick off on next tick so enqueue() returns synchronously before runnerFn mutates state
      setImmediate(() => pump(lane));
    }

    return {
      deduplicated: false,
      queued: willQueue,
      queuePosition,
      item: serializeEntry(entry, queuePosition)
    };
  }

  function updateProgress(queueId, patch = {}) {
    const found = findEntry(queueId);
    if (!found) return false;
    const { entry } = found;
    let changed = false;
    if (patch.progress !== undefined && Number.isFinite(Number(patch.progress))) {
      const p = Math.max(0, Math.min(100, Math.round(Number(patch.progress))));
      if (entry.progress !== p) {
        entry.progress = p;
        changed = true;
      }
    }
    if (patch.stage !== undefined && String(patch.stage) !== entry.stage) {
      entry.stage = String(patch.stage);
      changed = true;
    }
    if (patch.taskId !== undefined && patch.taskId && patch.taskId !== entry.taskId) {
      entry.taskId = String(patch.taskId);
      changed = true;
    }
    if (changed) emitUpdate();
    return true;
  }

  async function cancel(queueId) {
    const found = findEntry(queueId);
    if (!found) {
      return { success: false, error: 'Queue item not found' };
    }
    const { state, entry, isRunning, index } = found;
    entry.cancelRequested = true;

    if (!isRunning) {
      state.pending.splice(index, 1);
      entry.status = 'canceled';
      entry.stage = 'Removed from queue';
      entry.finishedAt = new Date().toISOString();
      pushRecent(entry);
      emitUpdate();
      return {
        success: true,
        removed: true,
        wasRunning: false,
        item: serializeEntry(entry, 0)
      };
    }

    // Running item: invoke its backend cancel callback
    entry.status = 'canceled';
    entry.stage = 'Canceling...';
    emitUpdate();
    if (entry.cancelFn) {
      try {
        await entry.cancelFn(entry);
      } catch (_) {}
    }
    return {
      success: true,
      removed: true,
      wasRunning: true,
      item: serializeEntry(entry, 0)
    };
  }

  function moveUp(queueId) {
    const found = findEntry(queueId);
    if (!found || found.isRunning) {
      return { success: false, error: 'Only queued items can be reordered' };
    }
    if (found.index <= 0) {
      return { success: true, moved: false, item: serializeEntry(found.entry, 1) };
    }
    const { state, index } = found;
    const tmp = state.pending[index - 1];
    state.pending[index - 1] = state.pending[index];
    state.pending[index] = tmp;
    emitUpdate();
    return { success: true, moved: true, item: serializeEntry(found.entry, index) };
  }

  function clearPending(laneFilter = null) {
    let clearedCount = 0;
    const nowIso = new Date().toISOString();
    for (const [laneName, state] of lanes.entries()) {
      if (laneFilter && laneName !== laneFilter) continue;
      while (state.pending.length > 0) {
        const entry = state.pending.shift();
        entry.cancelRequested = true;
        entry.status = 'canceled';
        entry.stage = 'Cleared from queue';
        entry.finishedAt = nowIso;
        pushRecent(entry);
        clearedCount += 1;
      }
    }
    if (clearedCount > 0) emitUpdate();
    return { success: true, clearedCount };
  }

  return {
    enqueue,
    updateProgress,
    cancel,
    remove: cancel,
    moveUp,
    clearPending,
    getSnapshot,
    resolveGpuLane
  };
}

module.exports = {
  createGpuQueue,
  resolveGpuLane
};
