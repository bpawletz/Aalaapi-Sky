/**
 * tools/companion/connection_pool.js
 * Aalaapi Sky - Distributed Bridge Connection Pooling & Cluster Scheduler (Issue #93)
 *
 * Implements:
 * 1. UpstreamSocketPool: Persistent HTTP/HTTPS Keep-Alive Agent socket reuse,
 *    socket lifecycle metrics, and dead/idle socket pruning.
 * 2. BridgeClusterPool: Multi-node bridge cluster registry, heartbeat RTT probing,
 *    dead node pruning/demotion, and Round-Robin / Lowest-RTT / Priority scheduling.
 */

const http = require('node:http');
const https = require('node:https');

const DEFAULT_KEEP_ALIVE_MS = 15000;
const DEFAULT_MAX_SOCKETS = 32;
const DEFAULT_MAX_FREE_SOCKETS = 16;
const DEFAULT_IDLE_TIMEOUT_MS = 30000;
const DEFAULT_PROBE_TIMEOUT_MS = 2000;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

function normalizeNodeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let cleaned = rawUrl.trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    return `${parsed.protocol}//${parsed.host}`;
  } catch (_) {
    return '';
  }
}

/**
 * Persistent HTTP/HTTPS upstream socket pool using Keep-Alive agents.
 * Eliminates repeated TCP/TLS handshakes for tile proxies, DEM elevation,
 * TFR/NOTAM feeds, and peer bridge delta syncs.
 */
class UpstreamSocketPool {
  constructor(options = {}) {
    this.keepAliveMsecs = options.keepAliveMsecs || DEFAULT_KEEP_ALIVE_MS;
    this.maxSockets = options.maxSockets || DEFAULT_MAX_SOCKETS;
    this.maxFreeSockets = options.maxFreeSockets || DEFAULT_MAX_FREE_SOCKETS;
    this.idleTimeoutMs = options.idleTimeoutMs || DEFAULT_IDLE_TIMEOUT_MS;

    this.httpAgent = new http.Agent({
      keepAlive: true,
      keepAliveMsecs: this.keepAliveMsecs,
      maxSockets: this.maxSockets,
      maxFreeSockets: this.maxFreeSockets,
      timeout: this.idleTimeoutMs
    });

    this.httpsAgent = new https.Agent({
      keepAlive: true,
      keepAliveMsecs: this.keepAliveMsecs,
      maxSockets: this.maxSockets,
      maxFreeSockets: this.maxFreeSockets,
      timeout: this.idleTimeoutMs,
      rejectUnauthorized: options.rejectUnauthorized !== undefined ? options.rejectUnauthorized : true
    });

    this.peerHttpsAgent = new https.Agent({
      keepAlive: true,
      keepAliveMsecs: this.keepAliveMsecs,
      maxSockets: this.maxSockets,
      maxFreeSockets: this.maxFreeSockets,
      timeout: this.idleTimeoutMs,
      rejectUnauthorized: false // Self-signed local LAN Companion certificates
    });

    this.metrics = {
      totalRequests: 0,
      reusedSockets: 0,
      createdSockets: 0,
      destroyedStaleSockets: 0,
      lastPruneAt: null
    };

    this._socketMeta = new WeakMap();
    this._wrapAgent(this.httpAgent);
    this._wrapAgent(this.httpsAgent);
    this._wrapAgent(this.peerHttpsAgent);
  }

  _wrapAgent(agent) {
    if (!agent || typeof agent.createConnection !== 'function') return;
    const origCreate = agent.createConnection.bind(agent);
    agent.createConnection = (...args) => {
      this.metrics.createdSockets++;
      const sock = origCreate(...args);
      if (sock) {
        this._socketMeta.set(sock, { createdAt: Date.now(), lastUsedAt: Date.now() });
        sock.on('data', () => {
          const m = this._socketMeta.get(sock);
          if (m) m.lastUsedAt = Date.now();
        });
      }
      return sock;
    };
  }

  getAgent(protocol = 'http:', { allowSelfSigned = false } = {}) {
    if (String(protocol).toLowerCase().startsWith('https')) {
      return allowSelfSigned ? this.peerHttpsAgent : this.httpsAgent;
    }
    return this.httpAgent;
  }

  trackRequest(req) {
    this.metrics.totalRequests++;
    if (!req || typeof req.on !== 'function') return;
    req.on('socket', (socket) => {
      if (!socket) return;
      if (req.reusedSocket) {
        this.metrics.reusedSockets++;
      }
      const meta = this._socketMeta.get(socket);
      if (meta) {
        meta.lastUsedAt = Date.now();
      } else {
        this._socketMeta.set(socket, { createdAt: Date.now(), lastUsedAt: Date.now() });
      }
    });
  }

  _countAgentSockets(agent) {
    let active = 0;
    let free = 0;
    if (agent && agent.sockets) {
      for (const list of Object.values(agent.sockets)) {
        if (Array.isArray(list)) active += list.length;
      }
    }
    if (agent && agent.freeSockets) {
      for (const list of Object.values(agent.freeSockets)) {
        if (Array.isArray(list)) free += list.length;
      }
    }
    return { active, free };
  }

  /**
   * Prunes destroyed, closed, or stale idle sockets from all keep-alive agents.
   */
  pruneDeadConnections(maxIdleMs = this.idleTimeoutMs) {
    const now = Date.now();
    let pruned = 0;
    const agents = [this.httpAgent, this.httpsAgent, this.peerHttpsAgent];

    for (const agent of agents) {
      if (!agent || !agent.freeSockets) continue;
      for (const [key, list] of Object.entries(agent.freeSockets)) {
        if (!Array.isArray(list)) continue;
        for (const sock of [...list]) {
          const meta = this._socketMeta.get(sock);
          const idleMs = meta ? (now - meta.lastUsedAt) : 0;
          if (sock.destroyed || !sock.writable || idleMs > maxIdleMs) {
            try { sock.destroy(); } catch (_) {}
            pruned++;
          }
        }
        if (agent.freeSockets[key] && agent.freeSockets[key].length === 0) {
          delete agent.freeSockets[key];
        }
      }
    }

    this.metrics.destroyedStaleSockets += pruned;
    this.metrics.lastPruneAt = now;
    return { pruned, timestamp: now };
  }

  getStats() {
    const httpCounts = this._countAgentSockets(this.httpAgent);
    const httpsCounts = this._countAgentSockets(this.httpsAgent);
    const peerCounts = this._countAgentSockets(this.peerHttpsAgent);

    const activeSockets = httpCounts.active + httpsCounts.active + peerCounts.active;
    const freeSockets = httpCounts.free + httpsCounts.free + peerCounts.free;
    const total = this.metrics.totalRequests;
    const reuseRatePercent = total > 0
      ? Math.min(100, Math.round((this.metrics.reusedSockets / total) * 100))
      : 0;

    return {
      keepAliveMsecs: this.keepAliveMsecs,
      maxSockets: this.maxSockets,
      maxFreeSockets: this.maxFreeSockets,
      totalRequests: total,
      reusedSockets: this.metrics.reusedSockets,
      createdSockets: this.metrics.createdSockets,
      activeSockets,
      freeSockets,
      destroyedStaleSockets: this.metrics.destroyedStaleSockets,
      reuseRatePercent,
      lastPruneAt: this.metrics.lastPruneAt
    };
  }

  destroy() {
    try { this.httpAgent.destroy(); } catch (_) {}
    try { this.httpsAgent.destroy(); } catch (_) {}
    try { this.peerHttpsAgent.destroy(); } catch (_) {}
  }
}

/**
 * Multi-node Bridge Cluster Pool & Round-Robin Scheduler.
 * Manages local + peer bridge instances, heartbeat health probes, RTT metrics,
 * dead node pruning, and load distribution.
 */
class BridgeClusterPool {
  constructor(options = {}) {
    this.selfNodeId = options.selfNodeId || 'local-bridge';
    this.selfUrl = normalizeNodeUrl(options.selfUrl || `http://127.0.0.1:${options.port || 8765}`);
    this.selfName = options.selfName || 'Primary Companion Bridge';
    this.selfVersion = options.selfVersion || '';
    this.upstreamPool = options.upstreamPool || new UpstreamSocketPool();
    this.probeFn = typeof options.probeFn === 'function' ? options.probeFn : null;
    this.strategy = ['round-robin', 'lowest-rtt', 'priority'].includes(options.strategy)
      ? options.strategy
      : 'round-robin';
    this.maxConsecutiveFailures = options.maxConsecutiveFailures || DEFAULT_MAX_CONSECUTIVE_FAILURES;

    this.nodes = new Map();
    this._rrIndex = 0;

    if (this.selfUrl) {
      this.upsertNode({
        nodeId: this.selfNodeId,
        name: this.selfName,
        url: this.selfUrl,
        version: this.selfVersion,
        isSelf: true,
        priority: 1,
        enabled: true,
        status: 'healthy',
        rttMs: 1,
        source: 'local'
      });
    }
  }

  upsertNode(nodeInput = {}) {
    const cleanUrl = normalizeNodeUrl(nodeInput.url);
    if (!cleanUrl) return null;

    const existing = this.nodes.get(cleanUrl);
    const now = Date.now();

    if (existing) {
      if (nodeInput.nodeId) existing.nodeId = String(nodeInput.nodeId);
      if (nodeInput.name) existing.name = String(nodeInput.name);
      if (nodeInput.version !== undefined) existing.version = String(nodeInput.version || '');
      if (typeof nodeInput.enabled === 'boolean') existing.enabled = nodeInput.enabled;
      if (typeof nodeInput.priority === 'number' && !isNaN(nodeInput.priority)) {
        existing.priority = Math.max(1, Math.round(nodeInput.priority));
      }
      if (nodeInput.status) existing.status = nodeInput.status;
      if (typeof nodeInput.rttMs === 'number' && isFinite(nodeInput.rttMs)) {
        existing.rttMs = Math.max(0, Math.round(nodeInput.rttMs));
      }
      if (nodeInput.source) existing.source = nodeInput.source;
      if (nodeInput.isSelf) existing.isSelf = true;
      existing.updatedAt = now;
      return existing;
    }

    const record = {
      nodeId: String(nodeInput.nodeId || `node_${Buffer.from(cleanUrl).toString('base64url').slice(0, 12)}`),
      name: String(nodeInput.name || cleanUrl.replace(/^https?:\/\//i, '')),
      url: cleanUrl,
      version: String(nodeInput.version || ''),
      isSelf: Boolean(nodeInput.isSelf || cleanUrl === this.selfUrl),
      priority: typeof nodeInput.priority === 'number' && !isNaN(nodeInput.priority)
        ? Math.max(1, Math.round(nodeInput.priority))
        : (this.nodes.size + 1),
      enabled: nodeInput.enabled !== false,
      status: nodeInput.status || (nodeInput.isSelf ? 'healthy' : 'standby'),
      rttMs: typeof nodeInput.rttMs === 'number' && isFinite(nodeInput.rttMs) ? Math.max(0, Math.round(nodeInput.rttMs)) : null,
      consecutiveFailures: 0,
      dispatchedCount: 0,
      source: nodeInput.source || 'manual',
      lastHeartbeatAt: nodeInput.isSelf ? now : null,
      updatedAt: now
    };

    this.nodes.set(cleanUrl, record);
    return record;
  }

  removeNode(urlOrId) {
    if (!urlOrId) return false;
    const clean = normalizeNodeUrl(urlOrId);
    if (clean && this.nodes.has(clean)) {
      const target = this.nodes.get(clean);
      if (target && target.isSelf) return false;
      return this.nodes.delete(clean);
    }
    for (const [k, v] of this.nodes.entries()) {
      if (v.nodeId === urlOrId && !v.isSelf) {
        return this.nodes.delete(k);
      }
    }
    return false;
  }

  setStrategy(strategy) {
    if (['round-robin', 'lowest-rtt', 'priority'].includes(strategy)) {
      this.strategy = strategy;
    }
    return this.strategy;
  }

  setPrimaryOverride(urlOrId) {
    const clean = normalizeNodeUrl(urlOrId);
    let target = clean ? this.nodes.get(clean) : null;
    if (!target) {
      for (const n of this.nodes.values()) {
        if (n.nodeId === urlOrId) {
          target = n;
          break;
        }
      }
    }
    if (!target) return null;

    target.priority = 1;
    target.enabled = true;
    let rank = 2;
    for (const n of this.listNodes()) {
      if (n.url !== target.url) {
        n.priority = rank++;
      }
    }
    return target;
  }

  listNodes() {
    return Array.from(this.nodes.values()).sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      const rttA = a.rttMs !== null ? a.rttMs : 999999;
      const rttB = b.rttMs !== null ? b.rttMs : 999999;
      return rttA - rttB;
    });
  }

  getHealthyNodes() {
    return this.listNodes().filter(n => n.enabled && n.status === 'healthy');
  }

  /**
   * Selects the next healthy node according to the active load-balancing strategy.
   */
  selectNextNode(options = {}) {
    const strategy = options.strategy || this.strategy;
    let healthy = this.getHealthyNodes();
    if (options.excludeSelf) {
      healthy = healthy.filter(n => !n.isSelf);
    }
    if (healthy.length === 0) {
      let enabled = this.listNodes().filter(n => n.enabled);
      if (options.excludeSelf) {
        enabled = enabled.filter(n => !n.isSelf);
      }
      return enabled[0] || null;
    }

    let chosen = null;
    if (strategy === 'lowest-rtt') {
      chosen = [...healthy].sort((a, b) => (a.rttMs ?? 999999) - (b.rttMs ?? 999999))[0];
    } else if (strategy === 'priority') {
      chosen = healthy[0];
    } else {
      // Round-Robin
      const idx = this._rrIndex % healthy.length;
      this._rrIndex = (this._rrIndex + 1) % healthy.length;
      chosen = healthy[idx];
    }

    if (chosen) {
      chosen.dispatchedCount++;
    }
    return chosen;
  }

  /**
   * Executes a single HTTP/HTTPS heartbeat probe against a target node URL.
   */
  async probeNode(url, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
    const cleanUrl = normalizeNodeUrl(url);
    const node = this.nodes.get(cleanUrl);
    if (!node) return null;

    if (node.isSelf) {
      node.status = 'healthy';
      node.rttMs = 1;
      node.consecutiveFailures = 0;
      node.lastHeartbeatAt = Date.now();
      return node;
    }

    const start = Date.now();
    try {
      let probeRes;
      if (this.probeFn) {
        probeRes = await this.probeFn(cleanUrl, timeoutMs);
      } else {
        probeRes = await this._httpHealthProbe(cleanUrl, timeoutMs);
      }

      if (probeRes && probeRes.ok) {
        node.status = 'healthy';
        node.rttMs = typeof probeRes.rttMs === 'number' ? probeRes.rttMs : Math.max(1, Date.now() - start);
        node.consecutiveFailures = 0;
        node.lastHeartbeatAt = Date.now();
        if (probeRes.version) node.version = probeRes.version;
        if (probeRes.nodeId) node.nodeId = probeRes.nodeId;
      } else {
        throw new Error(probeRes?.error || 'Unhealthy response');
      }
    } catch (_) {
      node.consecutiveFailures = (node.consecutiveFailures || 0) + 1;
      node.status = node.consecutiveFailures >= this.maxConsecutiveFailures ? 'dead' : 'degraded';
      node.lastHeartbeatAt = Date.now();
    }

    return node;
  }

  _httpHealthProbe(baseUrl, timeoutMs) {
    return new Promise((resolve) => {
      let parsed;
      try {
        parsed = new URL('/health', baseUrl);
      } catch (err) {
        return resolve({ ok: false, error: err.message });
      }

      const start = Date.now();
      const lib = parsed.protocol === 'https:' ? https : http;
      const agent = this.upstreamPool.getAgent(parsed.protocol, { allowSelfSigned: true });

      const req = lib.request({
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname,
        method: 'GET',
        timeout: timeoutMs,
        agent,
        headers: { Accept: 'application/json' }
      }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const rttMs = Math.max(1, Date.now() - start);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            let parsedJson = {};
            try { parsedJson = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
            resolve({
              ok: true,
              rttMs,
              version: parsedJson.version || '',
              nodeId: parsedJson.nodeId || ''
            });
          } else {
            resolve({ ok: false, rttMs, error: `HTTP ${res.statusCode}` });
          }
        });
      });

      this.upstreamPool.trackRequest(req);

      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, error: 'timeout' });
      });
      req.on('error', (err) => {
        resolve({ ok: false, error: err.code || err.message });
      });
      req.end();
    });
  }

  async probeAllNodes(timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
    const urls = Array.from(this.nodes.keys());
    await Promise.all(urls.map(u => this.probeNode(u, timeoutMs)));
    return this.getSnapshot();
  }

  /**
   * Prunes dead/unresponsive non-self nodes from the active cluster array
   * and triggers upstream dead socket pruning.
   */
  pruneDeadNodes() {
    let removedNodes = 0;
    for (const [url, node] of this.nodes.entries()) {
      if (!node.isSelf && (node.status === 'dead' || node.consecutiveFailures >= this.maxConsecutiveFailures)) {
        this.nodes.delete(url);
        removedNodes++;
      }
    }
    const socketPrune = this.upstreamPool.pruneDeadConnections();
    return {
      removedNodes,
      prunedSockets: socketPrune.pruned,
      activeNodes: this.getHealthyNodes().length
    };
  }

  mergeDiscoveredNodes(discoveredBridges = []) {
    if (!Array.isArray(discoveredBridges)) return 0;
    let added = 0;
    for (const b of discoveredBridges) {
      const host = b.address || b.host;
      const port = b.port || b.httpPort || 8765;
      const url = normalizeNodeUrl(b.url || (host ? `http://${host}:${port}` : ''));
      if (!url) continue;
      const existed = this.nodes.has(url);
      this.upsertNode({
        nodeId: b.txt?.nodeId || b.nodeId,
        name: b.name || host || url,
        url,
        version: b.version || b.txt?.version || '',
        status: existed ? undefined : 'healthy',
        source: 'mdns'
      });
      if (!existed) added++;
    }
    return added;
  }

  getSnapshot() {
    const all = this.listNodes();
    const healthy = all.filter(n => n.enabled && n.status === 'healthy');
    const rtts = healthy.map(n => n.rttMs).filter(v => typeof v === 'number');
    const avgRttMs = rtts.length > 0 ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : 0;

    return {
      strategy: this.strategy,
      activeNodes: healthy.length,
      totalNodes: all.length,
      avgRttMs,
      sockets: this.upstreamPool.getStats(),
      nodes: all.map(n => ({
        nodeId: n.nodeId,
        name: n.name,
        url: n.url,
        version: n.version,
        isSelf: n.isSelf,
        priority: n.priority,
        enabled: n.enabled,
        status: n.status,
        rttMs: n.rttMs,
        consecutiveFailures: n.consecutiveFailures,
        dispatchedCount: n.dispatchedCount,
        source: n.source,
        lastHeartbeatAt: n.lastHeartbeatAt
      }))
    };
  }

  destroy() {
    if (this.upstreamPool && typeof this.upstreamPool.destroy === 'function') {
      this.upstreamPool.destroy();
    }
  }
}

module.exports = {
  UpstreamSocketPool,
  BridgeClusterPool,
  normalizeNodeUrl
};
