/**
 * src/bridge/BridgePoolManager.js
 * Aalaapi Sky - Distributed Bridge Client Connection Pooling, Cluster Discovery,
 * Round-Robin Spatial Proxy Load Balancing & Seamless Failover Router (Issue #93).
 *
 * Cross-Platform Architecture:
 * - Desktop / Browser: Pools local & LAN Companion Bridges, distributes concurrent
 *   map tile & spatial proxy fetches round-robin, and fails over automatically.
 * - Android Native: Uses Platform.discoverCompanionBridges() / Platform.probeBridgePoolNodes()
 *   (Kotlin NsdManager + Keep-Alive HTTP Pool) and includes the built-in Android Native
 *   Field Link (`android://native-bridge`) as a resilient local fallback node.
 */

const BRIDGE_POOL_STORAGE_KEY = 'aalaapi_bridge_pool_config_v1';
const BRIDGE_POOL_FAILOVER_STATE_KEY = 'aalaapi_bridge_pool_failover_snapshot';
const ANDROID_NATIVE_NODE_URL = 'android://native-bridge';

function normalizeBridgePoolUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed === ANDROID_NATIVE_NODE_URL) return ANDROID_NATIVE_NODE_URL;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    return `${parsed.protocol}//${parsed.host}`;
  } catch (_) {
    return '';
  }
}

class BridgePoolManagerEngine {
  constructor() {
    this.nodes = new Map(); // normalizedUrl -> node object
    this.strategy = 'round-robin'; // 'round-robin' | 'lowest-rtt' | 'priority'
    this.primaryOverrideUrl = null;
    this.activePrimaryUrl = null;
    this._rrCursor = 0;
    this._failoverInProgress = false;
    this.failoverCount = 0;
    this.lastFailoverAt = null;
    this.lastServerSocketStats = null;
    this.isDashboardOpen = false;
    this._uiWired = false;

    this._loadPersistedConfig();
    this._ensureDefaultNodes();
  }

  _getPlatform() {
    if (typeof window !== 'undefined' && window.Platform) return window.Platform;
    if (typeof Platform !== 'undefined' && Platform) return Platform;
    return null;
  }

  _isNativeAndroid() {
    const plat = this._getPlatform();
    return Boolean(plat && typeof plat.isNativeAndroid === 'function' && plat.isNativeAndroid());
  }

  _getCurrentApiBase() {
    if (typeof getCompanionApiBase === 'function') {
      return normalizeBridgePoolUrl(getCompanionApiBase()) || 'http://127.0.0.1:8765';
    }
    return 'http://127.0.0.1:8765';
  }

  _loadPersistedConfig() {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(BRIDGE_POOL_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && ['round-robin', 'lowest-rtt', 'priority'].includes(parsed.strategy)) {
        this.strategy = parsed.strategy;
      }
      if (parsed && typeof parsed.primaryOverrideUrl === 'string') {
        this.primaryOverrideUrl = normalizeBridgePoolUrl(parsed.primaryOverrideUrl) || null;
      }
      if (parsed && Array.isArray(parsed.nodes)) {
        for (const n of parsed.nodes) {
          this.addOrUpdateNode(n, { persist: false });
        }
      }
    } catch (_) {}
  }

  _persistConfig() {
    if (typeof localStorage === 'undefined') return;
    try {
      const payload = {
        strategy: this.strategy,
        primaryOverrideUrl: this.primaryOverrideUrl,
        nodes: this.listNodes().map(n => ({
          nodeId: n.nodeId,
          name: n.name,
          url: n.url,
          priority: n.priority,
          enabled: n.enabled,
          source: n.source,
          isNativeAndroid: n.isNativeAndroid
        }))
      };
      localStorage.setItem(BRIDGE_POOL_STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {}
  }

  _ensureDefaultNodes() {
    const primaryBase = this._getCurrentApiBase();
    if (primaryBase && !this.nodes.has(primaryBase)) {
      this.addOrUpdateNode({
        nodeId: 'primary-local',
        name: primaryBase.includes('127.0.0.1') || primaryBase.includes('localhost') ? 'Local Companion Bridge' : primaryBase.replace(/^https?:\/\//, ''),
        url: primaryBase,
        priority: 1,
        enabled: true,
        status: 'standby',
        source: 'default'
      }, { persist: false });
    }
    if (!this.activePrimaryUrl) {
      this.activePrimaryUrl = primaryBase;
    }

    if (this._isNativeAndroid() && !this.nodes.has(ANDROID_NATIVE_NODE_URL)) {
      this.addOrUpdateNode({
        nodeId: 'android-native-field-link',
        name: 'Android Native Field Link (USB-C / BLE)',
        url: ANDROID_NATIVE_NODE_URL,
        priority: 99,
        enabled: true,
        status: 'healthy',
        rttMs: 1,
        source: 'android-native',
        isNativeAndroid: true
      }, { persist: false });
    }
  }

  addOrUpdateNode(nodeInput = {}, { persist = true } = {}) {
    const url = normalizeBridgePoolUrl(nodeInput.url);
    if (!url) return null;

    const existing = this.nodes.get(url);
    const isNative = Boolean(nodeInput.isNativeAndroid || url === ANDROID_NATIVE_NODE_URL);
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
      existing.updatedAt = now;
      if (persist) this._persistConfig();
      return existing;
    }

    const record = {
      nodeId: String(nodeInput.nodeId || `bridge_${url.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 24)}`),
      name: String(nodeInput.name || (isNative ? 'Android Native Field Link' : url.replace(/^https?:\/\//i, ''))),
      url,
      version: String(nodeInput.version || ''),
      priority: typeof nodeInput.priority === 'number' && !isNaN(nodeInput.priority)
        ? Math.max(1, Math.round(nodeInput.priority))
        : (this.nodes.size + 1),
      enabled: nodeInput.enabled !== false,
      status: nodeInput.status || (isNative ? 'healthy' : 'standby'),
      rttMs: typeof nodeInput.rttMs === 'number' && isFinite(nodeInput.rttMs) ? Math.max(0, Math.round(nodeInput.rttMs)) : null,
      consecutiveFailures: 0,
      dispatchedCount: 0,
      source: nodeInput.source || 'manual',
      isNativeAndroid: isNative,
      lastSeenAt: nodeInput.status === 'healthy' ? now : null,
      updatedAt: now
    };

    this.nodes.set(url, record);
    if (persist) this._persistConfig();
    return record;
  }

  removeNode(url) {
    const clean = normalizeBridgePoolUrl(url);
    if (!clean || clean === ANDROID_NATIVE_NODE_URL) return false;
    const deleted = this.nodes.delete(clean);
    if (deleted) {
      if (this.primaryOverrideUrl === clean) this.primaryOverrideUrl = null;
      this._persistConfig();
      this.renderDashboardUI();
    }
    return deleted;
  }

  setNodeEnabled(url, enabled) {
    const clean = normalizeBridgePoolUrl(url);
    const node = this.nodes.get(clean);
    if (!node) return false;
    node.enabled = Boolean(enabled);
    this._persistConfig();
    this.renderDashboardUI();
    return true;
  }

  setStrategy(strategy) {
    if (!['round-robin', 'lowest-rtt', 'priority'].includes(strategy)) return this.strategy;
    this.strategy = strategy;
    this._persistConfig();
    this.renderDashboardUI();
    return this.strategy;
  }

  setPrimaryNode(url, { reconnect = true } = {}) {
    const clean = normalizeBridgePoolUrl(url);
    const node = this.nodes.get(clean);
    if (!node) return false;

    this.primaryOverrideUrl = clean;
    this.activePrimaryUrl = clean;
    node.enabled = true;
    node.priority = 1;

    let rank = 2;
    for (const other of this.listNodes()) {
      if (other.url !== clean) {
        other.priority = other.isNativeAndroid ? 99 : rank++;
      }
    }

    this._persistConfig();

    if (reconnect && !node.isNativeAndroid) {
      this.serializeStateForFailover('manual-primary-switch', clean);
      if (typeof setCompanionApiBase === 'function') {
        setCompanionApiBase(clean);
      }
      if (typeof reconnectAllCompanionStreams === 'function') {
        reconnectAllCompanionStreams();
      }
    }
    this.renderDashboardUI();
    return true;
  }

  listNodes() {
    this._ensureDefaultNodes();
    return Array.from(this.nodes.values()).sort((a, b) => {
      if (this.primaryOverrideUrl) {
        if (a.url === this.primaryOverrideUrl) return -1;
        if (b.url === this.primaryOverrideUrl) return 1;
      }
      if (a.priority !== b.priority) return a.priority - b.priority;
      const rttA = a.rttMs !== null ? a.rttMs : 999999;
      const rttB = b.rttMs !== null ? b.rttMs : 999999;
      return rttA - rttB;
    });
  }

  getHealthyHttpNodes() {
    return this.listNodes().filter(n => !n.isNativeAndroid && n.enabled && n.status === 'healthy');
  }

  getActiveNodesCount() {
    return this.listNodes().filter(n => n.enabled && n.status === 'healthy').length;
  }

  /**
   * Selects the next healthy HTTP bridge base URL for concurrent spatial / map tile proxy requests.
   * Implements Round-Robin, Lowest-RTT, or Priority scheduling.
   */
  getNextProxyNodeUrl() {
    const healthy = this.getHealthyHttpNodes();
    if (healthy.length === 0) {
      return this._getCurrentApiBase();
    }
    if (healthy.length === 1 || this.strategy === 'priority') {
      healthy[0].dispatchedCount++;
      return healthy[0].url;
    }
    if (this.strategy === 'lowest-rtt') {
      const best = [...healthy].sort((a, b) => (a.rttMs ?? 999999) - (b.rttMs ?? 999999))[0];
      best.dispatchedCount++;
      return best.url;
    }

    // Default: Round-Robin distribution across healthy pooled nodes
    const idx = this._rrCursor % healthy.length;
    this._rrCursor = (this._rrCursor + 1) % healthy.length;
    const chosen = healthy[idx];
    chosen.dispatchedCount++;
    return chosen.url;
  }

  /**
   * Serializes mission planning state, map center/zoom cache offsets, and alert parameters
   * cleanly prior to switching pooled endpoints.
   */
  serializeStateForFailover(reason = 'failover', targetUrl = '') {
    try {
      if (typeof saveAllSettingsToLocalStorage === 'function') {
        saveAllSettingsToLocalStorage();
      }
      const snapshot = {
        reason,
        fromUrl: this.activePrimaryUrl || this._getCurrentApiBase(),
        toUrl: targetUrl,
        timestamp: Date.now(),
        mapOffset: (typeof map !== 'undefined' && map && typeof map.getCenter === 'function')
          ? {
              lat: map.getCenter().lat,
              lng: map.getCenter().lng,
              zoom: typeof map.getZoom === 'function' ? map.getZoom() : null
            }
          : null,
        adsbMuted: (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager)
          ? Boolean(AdsbAirspaceManager.audioMuted)
          : false
      };
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BRIDGE_POOL_FAILOVER_STATE_KEY, JSON.stringify(snapshot));
      }
      return snapshot;
    } catch (_) {
      return null;
    }
  }

  /**
   * Event-driven seamless failover when the primary endpoint drops.
   * Steps down to the next healthy prioritized HTTP bridge (or Android Native Field Link on Android).
   */
  async handlePrimaryConnectionFailure(failedUrl = null) {
    if (this._failoverInProgress) return { switched: false, reason: 'in-progress' };
    this._failoverInProgress = true;
    try {
      const currentUrl = normalizeBridgePoolUrl(failedUrl || this.activePrimaryUrl || this._getCurrentApiBase());
      const failedNode = this.nodes.get(currentUrl);
      if (failedNode && !failedNode.isNativeAndroid) {
        failedNode.consecutiveFailures = (failedNode.consecutiveFailures || 0) + 1;
        failedNode.status = failedNode.consecutiveFailures >= 2 ? 'unreachable' : 'degraded';
      }

      // Candidate fallback HTTP nodes (enabled, not the failed node)
      const candidates = this.listNodes().filter(n => !n.isNativeAndroid && n.enabled && n.url !== currentUrl);

      if (candidates.length > 0) {
        const probeRes = await this.probeClusterNodes(candidates.map(c => c.url), 1500);
        const healthyCandidate = this.listNodes().find(
          n => !n.isNativeAndroid && n.enabled && n.status === 'healthy' && n.url !== currentUrl
        );

        if (healthyCandidate) {
          this.serializeStateForFailover('primary-tcp-drop', healthyCandidate.url);
          this.activePrimaryUrl = healthyCandidate.url;
          this.failoverCount++;
          this.lastFailoverAt = Date.now();

          if (typeof setCompanionApiBase === 'function') {
            setCompanionApiBase(healthyCandidate.url);
          }
          if (typeof reconnectAllCompanionStreams === 'function') {
            reconnectAllCompanionStreams();
          }
          if (typeof showToast === 'function') {
            showToast(`🔄 Bridge Failover: Switched to ${healthyCandidate.name} (${healthyCandidate.rttMs || '?'} ms)`, 'info', 4500);
          }
          this.renderDashboardUI();
          return { switched: true, targetUrl: healthyCandidate.url, mode: 'http-failover', probeRes };
        }
      }

      // On Android Native, gracefully step down to local Android Native Field Link
      if (this._isNativeAndroid() && this.nodes.has(ANDROID_NATIVE_NODE_URL)) {
        const nativeNode = this.nodes.get(ANDROID_NATIVE_NODE_URL);
        if (nativeNode && nativeNode.enabled && this.activePrimaryUrl !== ANDROID_NATIVE_NODE_URL) {
          this.serializeStateForFailover('android-native-fallback', ANDROID_NATIVE_NODE_URL);
          this.activePrimaryUrl = ANDROID_NATIVE_NODE_URL;
          this.failoverCount++;
          this.lastFailoverAt = Date.now();
          if (typeof updateNativeAndroidStatusUI === 'function') {
            updateNativeAndroidStatusUI();
          }
          this.renderDashboardUI();
          return { switched: true, targetUrl: ANDROID_NATIVE_NODE_URL, mode: 'android-native' };
        }
      }

      this.renderDashboardUI();
      return { switched: false, reason: 'no-healthy-fallback' };
    } finally {
      this._failoverInProgress = false;
    }
  }

  /**
   * Probes specified URLs (or all known HTTP pool nodes) for health & RTT via Platform adapter.
   */
  async probeClusterNodes(targetUrls = null, timeoutMs = 1500) {
    const urls = Array.isArray(targetUrls)
      ? targetUrls.map(normalizeBridgePoolUrl).filter(u => u && u !== ANDROID_NATIVE_NODE_URL)
      : this.listNodes().filter(n => !n.isNativeAndroid).map(n => n.url);

    if (urls.length === 0) return { success: true, count: 0, results: [] };

    let res;
    const plat = this._getPlatform();
    if (plat && typeof plat.probeBridgePoolNodes === 'function') {
      res = await plat.probeBridgePoolNodes(urls, timeoutMs);
    } else {
      res = { success: true, count: 0, results: [] };
    }

    if (res && Array.isArray(res.results)) {
      const now = Date.now();
      for (const item of res.results) {
        const clean = normalizeBridgePoolUrl(item.url);
        if (!clean) continue;
        const node = this.nodes.get(clean) || this.addOrUpdateNode({ url: clean, source: 'probe' }, { persist: false });
        if (!node) continue;
        if (item.ok) {
          node.status = 'healthy';
          node.rttMs = typeof item.rttMs === 'number' ? item.rttMs : node.rttMs;
          node.consecutiveFailures = 0;
          node.lastSeenAt = now;
          if (item.version) node.version = item.version;
          if (item.nodeId) node.nodeId = item.nodeId;
        } else {
          node.consecutiveFailures = (node.consecutiveFailures || 0) + 1;
          node.status = item.status || 'unreachable';
        }
      }
      this._persistConfig();
      this.renderDashboardUI();
    }
    return res;
  }

  /**
   * Automated Gateway Cluster Discovery:
   * Scans mDNS/Bonjour via Platform adapter + probes local/LAN candidate bridge ports.
   */
  async discoverClusterNodes(timeoutMs = 2200) {
    const currentBase = this._getCurrentApiBase();
    const discoveredUrls = new Set([currentBase]);

    // 1. Platform mDNS / Bonjour discovery (uses AndroidMdnsDiscovery on Android or /api/bridge/discover on Desktop)
    try {
      if (typeof Platform !== 'undefined' && typeof Platform.discoverCompanionBridges === 'function') {
        const disc = await Platform.discoverCompanionBridges(timeoutMs, currentBase);
        if (disc && Array.isArray(disc.bridges)) {
          for (const b of disc.bridges) {
            const host = b.address || b.host;
            const port = b.port || b.httpPort || 8765;
            const u = normalizeBridgePoolUrl(b.url || (host ? `http://${host}:${port}` : ''));
            if (u) {
              discoveredUrls.add(u);
              this.addOrUpdateNode({
                nodeId: b.nodeId || b.txt?.nodeId,
                name: b.name || host,
                url: u,
                version: b.version || b.txt?.version || '',
                rttMs: typeof b.rttMs === 'number' ? b.rttMs : undefined,
                status: b.status || 'standby',
                source: 'mdns'
              }, { persist: false });
            }
          }
        }
      }
    } catch (_) {}

    // 2. Localhost multi-instance port sniff (8765, 8767) if not on Android Native
    if (!this._isNativeAndroid()) {
      ['http://127.0.0.1:8765', 'http://127.0.0.1:8767'].forEach(u => discoveredUrls.add(u));
    }

    // 3. Probe all candidate nodes to measure live RTT and verify health
    const probeResults = await this.probeClusterNodes(Array.from(discoveredUrls), 1400);

    // Prune auto-sniffed unreachable localhost ports that were never saved
    for (const [u, n] of this.nodes.entries()) {
      if (n.source === 'probe' && n.status === 'unreachable' && u !== currentBase) {
        this.nodes.delete(u);
      }
    }

    this._persistConfig();
    this.renderDashboardUI();
    return {
      success: true,
      activeNodes: this.getActiveNodesCount(),
      nodes: this.listNodes(),
      probeResults
    };
  }

  /**
   * Consumes SSE-pushed server pool telemetry from `/api/status` or `/api/status/stream`.
   */
  onServerPoolUpdate(serverPoolData, sourceBaseUrl = null) {
    const base = normalizeBridgePoolUrl(sourceBaseUrl || this._getCurrentApiBase());
    const primaryNode = this.nodes.get(base) || this.addOrUpdateNode({ url: base, source: 'primary' }, { persist: false });
    if (primaryNode) {
      primaryNode.status = 'healthy';
      primaryNode.consecutiveFailures = 0;
      primaryNode.lastSeenAt = Date.now();
      if (primaryNode.rttMs === null) primaryNode.rttMs = 2;
      this.activePrimaryUrl = base;
    }

    if (serverPoolData && typeof serverPoolData === 'object') {
      if (serverPoolData.sockets) {
        this.lastServerSocketStats = serverPoolData.sockets;
      }
      if (Array.isArray(serverPoolData.nodes)) {
        for (const n of serverPoolData.nodes) {
          const u = normalizeBridgePoolUrl(n.url);
          if (!u) continue;
          const existing = this.nodes.get(u);
          this.addOrUpdateNode({
            nodeId: n.nodeId,
            name: n.name,
            url: u,
            version: n.version,
            status: n.status || (existing ? existing.status : 'healthy'),
            rttMs: typeof n.rttMs === 'number' ? n.rttMs : (existing ? existing.rttMs : undefined),
            source: existing ? existing.source : (n.source || 'cluster-sse')
          }, { persist: false });
        }
      }
    }

    this.renderDashboardUI();
  }

  // ─── Cluster Dashboard Overlay & Target Priority UI ────────────────────────

  toggleDashboard(forceState = null) {
    const panel = typeof document !== 'undefined' ? document.getElementById('bridge-pool-dashboard-panel') : null;
    if (!panel) return false;
    const nextOpen = typeof forceState === 'boolean' ? forceState : panel.classList.contains('hidden');
    this.isDashboardOpen = nextOpen;
    panel.classList.toggle('hidden', !nextOpen);
    const toggleBtn = document.getElementById('bridge-pool-dashboard-toggle-btn');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    if (nextOpen) {
      this.renderDashboardUI();
    }
    return nextOpen;
  }

  renderDashboardUI() {
    if (typeof document === 'undefined') return;

    const nodes = this.listNodes();
    const activeCount = nodes.filter(n => n.enabled && n.status === 'healthy').length;
    const rtts = nodes.filter(n => n.enabled && n.status === 'healthy' && typeof n.rttMs === 'number').map(n => n.rttMs);
    const avgRtt = rtts.length > 0 ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null;

    // 1. Update Footer Status Indicator Bar (#bridge-pool-footer-bar)
    const countLabel = document.getElementById('bridge-pool-active-count-text');
    const rttBadge = document.getElementById('bridge-pool-rtt-badge');
    const poolDot = document.getElementById('bridge-pool-status-dot');

    if (countLabel) {
      countLabel.textContent = `Bridge Pool: ${activeCount} Active ${activeCount === 1 ? 'Node' : 'Nodes'}`;
    }
    if (rttBadge) {
      rttBadge.textContent = avgRtt !== null ? `${avgRtt} ms` : '-- ms';
    }
    if (poolDot) {
      poolDot.style.background = activeCount >= 2 ? '#22c55e' : (activeCount === 1 ? '#38bdf8' : '#64748b');
    }

    // 2. Update Popover Pool Summary Metric
    const reuseEl = document.getElementById('bridge-pool-socket-reuse-text');
    if (reuseEl) {
      const nativeMetrics = (typeof Platform !== 'undefined' && typeof Platform.getNativePoolMetrics === 'function')
        ? Platform.getNativePoolMetrics()
        : null;
      if (this.lastServerSocketStats) {
        reuseEl.textContent = `Keep-Alive Reuse: ${this.lastServerSocketStats.reuseRatePercent || 0}% (${this.lastServerSocketStats.freeSockets || 0} warm)`;
      } else if (nativeMetrics && nativeMetrics.keepAlive) {
        reuseEl.textContent = `Android Keep-Alive Pool (${nativeMetrics.maxConnections || 16} max)`;
      } else {
        reuseEl.textContent = `Strategy: ${this.strategy}`;
      }
    }

    const stratSelect = document.getElementById('bridge-pool-strategy-select');
    if (stratSelect && stratSelect.value !== this.strategy) {
      stratSelect.value = this.strategy;
    }

    // 3. Render Node List inside Dashboard Panel
    const listEl = document.getElementById('bridge-pool-nodes-list');
    if (!listEl) return;

    if (nodes.length === 0) {
      listEl.innerHTML = '<div style="font-size:0.7rem; color:var(--text-muted); padding:6px;">No bridge nodes indexed yet. Click Scan Cluster or add a node URL.</div>';
      return;
    }

    const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s || '')) : String(s || '').replace(/</g, '&lt;').replace(/>/g, '&gt;'));

    listEl.innerHTML = nodes.map((n) => {
      const isPrimary = n.url === this.activePrimaryUrl || n.url === this.primaryOverrideUrl;
      const dotColor = n.status === 'healthy' ? '#22c55e' : (n.status === 'degraded' ? '#f59e0b' : (n.status === 'standby' ? '#38bdf8' : '#ef4444'));
      const roleBadge = n.isNativeAndroid
        ? '<span style="font-size:0.58rem; padding:1px 4px; border-radius:3px; background:rgba(34,197,94,0.18); color:#4ade80; font-weight:700;">ANDROID</span>'
        : (isPrimary
          ? '<span style="font-size:0.58rem; padding:1px 4px; border-radius:3px; background:rgba(56,189,248,0.2); color:#38bdf8; font-weight:700;">PRIMARY</span>'
          : '<span style="font-size:0.58rem; padding:1px 4px; border-radius:3px; background:rgba(148,163,184,0.18); color:#cbd5e1; font-weight:600;">POOL</span>');
      const rttLabel = typeof n.rttMs === 'number' ? `${n.rttMs} ms` : (n.status === 'unreachable' ? 'offline' : '--');

      return `
        <div class="bridge-pool-node-row" data-node-url="${esc(n.url)}" style="display:flex; align-items:center; justify-content:space-between; gap:6px; padding:5px 7px; background:rgba(0,0,0,0.28); border:1px solid ${isPrimary ? 'rgba(56,189,248,0.4)' : 'rgba(255,255,255,0.07)'}; border-radius:6px; font-size:0.68rem;">
          <div style="display:flex; align-items:center; gap:6px; min-width:0; flex:1;">
            <input type="checkbox" class="bridge-pool-node-toggle" data-node-url="${esc(n.url)}" ${n.enabled ? 'checked' : ''} title="Include node in active cluster pool" style="accent-color:#06b6d4; cursor:pointer; flex-shrink:0;" />
            <span style="width:7px; height:7px; border-radius:50%; background:${dotColor}; flex-shrink:0;" title="Status: ${esc(n.status)}"></span>
            <div style="min-width:0; overflow:hidden;">
              <div style="display:flex; align-items:center; gap:4px; flex-wrap:wrap;">
                <strong style="color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:135px;" title="${esc(n.name)}">${esc(n.name)}</strong>
                ${roleBadge}
              </div>
              <div style="font-size:0.6rem; color:var(--text-muted); font-family:monospace; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(n.url)}</div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
            <span style="font-family:monospace; font-size:0.64rem; color:${n.status === 'healthy' ? '#4ade80' : '#94a3b8'}; min-width:36px; text-align:right;">${rttLabel}</span>
            ${!isPrimary ? `<button type="button" class="btn-secondary bridge-pool-set-primary-btn" data-node-url="${esc(n.url)}" style="padding:1px 5px; font-size:0.6rem; line-height:1.2;" title="Promote to Primary Bridge">Primary</button>` : ''}
            ${!n.isNativeAndroid && nodes.length > 1 ? `<button type="button" class="btn-secondary bridge-pool-remove-node-btn" data-node-url="${esc(n.url)}" style="padding:1px 4px; font-size:0.6rem; line-height:1.2; color:#f87171;" title="Remove node from pool">✕</button>` : ''}
          </div>
        </div>`;
    }).join('');

    listEl.querySelectorAll('.bridge-pool-node-toggle').forEach(chk => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        this.setNodeEnabled(chk.getAttribute('data-node-url'), chk.checked);
      });
    });

    listEl.querySelectorAll('.bridge-pool-set-primary-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setPrimaryNode(btn.getAttribute('data-node-url'), { reconnect: true });
      });
    });

    listEl.querySelectorAll('.bridge-pool-remove-node-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.removeNode(btn.getAttribute('data-node-url'));
      });
    });
  }

  wireUiEvents() {
    if (this._uiWired || typeof document === 'undefined') return;
    this._uiWired = true;

    const toggleBtn = document.getElementById('bridge-pool-dashboard-toggle-btn');
    const footerBar = document.getElementById('bridge-pool-footer-bar');
    const closeBtn = document.getElementById('bridge-pool-dashboard-close-btn');
    const scanBtn = document.getElementById('bridge-pool-scan-btn');
    const strategySel = document.getElementById('bridge-pool-strategy-select');
    const addInput = document.getElementById('bridge-pool-add-input');
    const addBtn = document.getElementById('bridge-pool-add-btn');

    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleDashboard();
      });
    }

    if (footerBar) {
      footerBar.addEventListener('click', (e) => {
        if (e.target && e.target.closest('#bridge-pool-dashboard-toggle-btn')) return;
        e.stopPropagation();
        this.toggleDashboard();
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleDashboard(false);
      });
    }

    if (strategySel) {
      strategySel.value = this.strategy;
      strategySel.addEventListener('change', (e) => {
        e.stopPropagation();
        this.setStrategy(strategySel.value);
      });
    }

    if (scanBtn) {
      scanBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        scanBtn.disabled = true;
        const orig = scanBtn.textContent;
        scanBtn.textContent = '⏳ Scanning...';
        try {
          const res = await this.discoverClusterNodes(2200);
          if (typeof showToast === 'function') {
            showToast(`🔍 Cluster Scan: ${res.activeNodes} active bridge node(s) ready`, 'info', 3000);
          }
        } finally {
          scanBtn.disabled = false;
          scanBtn.textContent = orig;
        }
      });
    }

    if (addBtn && addInput) {
      const handleAdd = async (e) => {
        if (e) e.stopPropagation();
        const raw = addInput.value.trim();
        if (!raw) return;
        const node = this.addOrUpdateNode({ url: raw, source: 'manual' });
        if (node) {
          addInput.value = '';
          this.renderDashboardUI();
          await this.probeClusterNodes([node.url], 1500);
        }
      };
      addBtn.addEventListener('click', handleAdd);
      addInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleAdd(e);
        }
      });
    }

    this.renderDashboardUI();
  }
}

const BridgePoolManager = new BridgePoolManagerEngine();

if (typeof window !== 'undefined') {
  window.BridgePoolManager = BridgePoolManager;
  window.BridgePoolManagerEngine = BridgePoolManagerEngine;
} else if (typeof global !== 'undefined') {
  global.BridgePoolManager = BridgePoolManager;
  global.BridgePoolManagerEngine = BridgePoolManagerEngine;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    BridgePoolManagerEngine,
    BridgePoolManager,
    normalizeBridgePoolUrl,
    ANDROID_NATIVE_NODE_URL
  };
}
