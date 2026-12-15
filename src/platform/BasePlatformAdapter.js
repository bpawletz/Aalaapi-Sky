/**
 * Aalaapi Sky - Base Platform Adapter (Common Web & Companion Bridge Defaults)
 *
 * Defines the shared platform interface and standard browser/Companion implementations.
 * Platform-specific subclasses (WindowsDesktopAdapter, AndroidPlatformAdapter, IosPlatformAdapter)
 * extend this class and override only the capabilities that differ on their operating system.
 */

class BasePlatformAdapter {
  constructor(id = 'web') {
    this.id = id;
  }

  /**
   * Returns legacy sync platform identifier ('android' | 'ios' | 'chromeos' | 'desktop')
   */
  getSyncPlatform() {
    if (this.id === 'android') return 'android';
    if (this.id === 'ios') return 'ios';
    if (this.id === 'chromeos') return 'chromeos';
    return 'desktop';
  }

  isNativeContainer() {
    return false;
  }

  isNativeAndroid() {
    return false;
  }

  isNativeIos() {
    return false;
  }

  supportsWebUsbDirect() {
    return this.id === 'android' || this.id === 'chromeos';
  }

  getSyncTransportLabel() {
    return 'Aalaapi Companion Bridge (REST / SSE)';
  }

  /**
   * Convert a string, Blob, Uint8Array, or ArrayBuffer into a Base64 string.
   */
  async blobToBase64(blobOrData) {
    if (typeof blobOrData === 'string') {
      if (typeof btoa === 'function') {
        return btoa(unescape(encodeURIComponent(blobOrData)));
      }
      if (typeof Buffer !== 'undefined') {
        return Buffer.from(blobOrData, 'utf8').toString('base64');
      }
      return '';
    }
    if (typeof Blob !== 'undefined' && blobOrData instanceof Blob) {
      const buffer = await blobOrData.arrayBuffer();
      return this._bytesToBase64(new Uint8Array(buffer));
    }
    if (blobOrData instanceof Uint8Array || blobOrData instanceof ArrayBuffer) {
      const bytes = blobOrData instanceof ArrayBuffer ? new Uint8Array(blobOrData) : blobOrData;
      return this._bytesToBase64(bytes);
    }
    return '';
  }

  _bytesToBase64(bytes) {
    if (typeof btoa === 'function') {
      let binary = '';
      const chunk = 8192;
      for (let i = 0; i < bytes.length; i += chunk) {
        const sub = bytes.subarray(i, i + chunk);
        binary += String.fromCharCode.apply(null, sub);
      }
      return btoa(binary);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes).toString('base64');
    }
    return '';
  }

  // ─── 1. File Export / Download ──────────────────────────────────────────────
  async saveFile(blobOrData, filename, mimeType = 'application/octet-stream') {
    if (typeof document === 'undefined' || !document.createElement) {
      return { success: false, method: 'none', filename };
    }
    const blob = (typeof Blob !== 'undefined' && blobOrData instanceof Blob)
      ? blobOrData
      : new Blob([blobOrData], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      if (link.parentNode) link.parentNode.removeChild(link);
      URL.revokeObjectURL(url);
    }, 150);
    return { success: true, method: 'browser-download', filename };
  }

  // ─── 2. Static Bundled Asset Loading ────────────────────────────────────────
  async readAsset(assetPath, timeoutMs = 4000) {
    if (typeof fetch === 'undefined') return null;
    try {
      const cleanPath = assetPath.startsWith('./') || assetPath.startsWith('/') ? assetPath : `./${assetPath}`;
      const options = {};
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        options.signal = AbortSignal.timeout(timeoutMs);
      }
      const res = await fetch(cleanPath, options);
      if (res.ok) {
        if (typeof res.text === 'function') {
          return await res.text();
        }
        if (typeof res.json === 'function') {
          const parsed = await res.json();
          return typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
        }
      }
    } catch (_) {}
    return null;
  }

  async readAssetJson(assetPath, timeoutMs = 4000) {
    const raw = await this.readAsset(assetPath, timeoutMs);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  // ─── 3. Geolocation ─────────────────────────────────────────────────────────
  hasLocationSupport() {
    return Boolean(typeof navigator !== 'undefined' && navigator.geolocation);
  }

  requestLocation(onSuccess, onError, options = { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }) {
    if (!this.hasLocationSupport()) {
      if (typeof onError === 'function') onError('Location not supported');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (typeof onSuccess === 'function') {
          onSuccess({
            lat: position.coords.latitude,
            lon: position.coords.longitude
          });
        }
      },
      (error) => {
        if (typeof onError === 'function') {
          onError(error && error.code === 1 ? 'Location permission denied' : 'Location unavailable');
        }
      },
      options
    );
  }

  // ─── 4. Voice Advisory / Text-to-Speech ─────────────────────────────────────
  hasNativeTts() {
    return false;
  }

  hasSpeechSupport() {
    return this.hasNativeTts() || Boolean(typeof window !== 'undefined' && window.speechSynthesis);
  }

  speak(text, rate = 1.05, pitch = 1.0) {
    if (typeof window === 'undefined' || !window.speechSynthesis) {
      return false;
    }
    const UtteranceCtor = window.SpeechSynthesisUtterance || (typeof SpeechSynthesisUtterance !== 'undefined' ? SpeechSynthesisUtterance : null);
    if (!UtteranceCtor) return false;
    try {
      if (window.speechSynthesis.paused && typeof window.speechSynthesis.resume === 'function') {
        try { window.speechSynthesis.resume(); } catch (_) {}
      }

      const dispatchSpeech = () => {
        try {
          const utterance = new UtteranceCtor(text);
          utterance.rate = rate;
          utterance.pitch = pitch;
          utterance.volume = 0.9;

          if (typeof window.speechSynthesis.getVoices === 'function') {
            try {
              const voices = window.speechSynthesis.getVoices();
              if (voices && voices.length > 0) {
                const localEn = voices.filter(v => v.lang && v.lang.toLowerCase().startsWith('en') && v.localService);
                const candidatePool = localEn.length > 0 ? localEn : voices.filter(v => v.lang && v.lang.toLowerCase().startsWith('en'));
                const preferred = candidatePool.find(v => (
                  v.name.includes('David') || v.name.includes('Zira') || v.name.includes('Mark') || v.name.includes('Google') || v.default
                )) || candidatePool[0] || voices[0];
                if (preferred) utterance.voice = preferred;
              }
            } catch (_) {}
          }

          if (typeof window !== 'undefined') {
            if (!window._aalaapiActiveUtterances) window._aalaapiActiveUtterances = new Set();
            window._aalaapiActiveUtterances.add(utterance);
          }

          utterance.onend = () => {
            if (typeof window !== 'undefined' && window._aalaapiActiveUtterances) {
              window._aalaapiActiveUtterances.delete(utterance);
            }
          };
          utterance.onerror = () => {
            if (typeof window !== 'undefined' && window._aalaapiActiveUtterances) {
              window._aalaapiActiveUtterances.delete(utterance);
            }
          };

          window.speechSynthesis.speak(utterance);
        } catch (_) {}
      };

      const isBusy = Boolean(window.speechSynthesis.speaking || window.speechSynthesis.pending);
      if (isBusy && typeof window.speechSynthesis.cancel === 'function') {
        try { window.speechSynthesis.cancel(); } catch (_) {}
        setTimeout(dispatchSpeech, 40);
      } else {
        dispatchSpeech();
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  stopSpeaking() {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        if (window._aalaapiActiveUtterances) window._aalaapiActiveUtterances.clear();
      } catch (_) {}
    }
  }

  // ─── 5. Screen Wake Lock ────────────────────────────────────────────────────
  setKeepScreenOn(_enabled) {
    // Standard browser wakeLock is managed via navigator.wakeLock Sentinel in ScreenAwakeManager / DigitalTwin
    return false;
  }

  // ─── 6. Keychain / Secret Storage & CORS-Free HTTP ──────────────────────────
  getDjiApiKey() {
    if (typeof localStorage !== 'undefined') {
      try {
        const val = localStorage.getItem('aalaapi_dji_api_key');
        if (val) return val.trim();
      } catch (_) {}
    }
    return '';
  }

  setDjiApiKey(key) {
    const cleaned = (key || '').trim();
    if (typeof localStorage !== 'undefined') {
      try {
        if (cleaned) {
          localStorage.setItem('aalaapi_dji_api_key', cleaned);
        } else {
          localStorage.removeItem('aalaapi_dji_api_key');
        }
        return true;
      } catch (_) {}
    }
    return false;
  }

  async fetchHttpJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }

  postHttpNative(_url, _bodyStr, _headersObj) {
    return null;
  }

  // ─── 7. Flight Controller Sync & Flight Logs ────────────────────────────────
  pushKmzToController(_kmzBase64, _uuid) {
    return { handled: false };
  }

  pullKmzFromController(_uuid = '') {
    return { handled: false };
  }

  getControllerSlots() {
    return { handled: false };
  }

  pullLatestLogFromController() {
    return { handled: false };
  }

  listControllerLogs(_limit = 30, _forceRefresh = false) {
    return null;
  }

  pullControllerLog(_filename, _handle = null) {
    return null;
  }

  listSavedFlights() {
    return null;
  }

  getSavedFlightTelemetry(_flightId) {
    return null;
  }

  // ─── 8. Native Airspace Sockets (ADS-B & mDNS) ──────────────────────────────
  getNativeAdsbStatus() {
    return null;
  }

  setNativeAdsbServer(_host, _port) {
    return false;
  }

  async probeAdsbHost(targetHost, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/config/adsb/probe?host=${encodeURIComponent(targetHost)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }

  async discoverMdnsServers(timeoutMs = 2000, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/airspace/discover?timeout=${encodeURIComponent(timeoutMs)}`);
    return await res.json();
  }

  async discoverCompanionBridges(timeoutMs = 2500, apiBase = 'http://127.0.0.1:8765') {
    // 1. Query /api/bridge/discover on the configured/connected bridge
    try {
      const res = await fetch(`${apiBase}/api/bridge/discover?timeout=${encodeURIComponent(timeoutMs)}`);
      if (res.ok) {
        const json = await res.json();
        if (json && Array.isArray(json.bridges) && json.bridges.length > 0) return json;
      }
    } catch (_) {}

    // 2. Query mDNS domain aalaapi-sky.local:8765/api/discovery
    try {
      const res = await fetch(`http://aalaapi-sky.local:8765/api/discovery`);
      if (res.ok) {
        const json = await res.json();
        return {
          success: true,
          count: 1,
          bridges: [{
            name: 'Aalaapi Sky Companion Bridge',
            host: 'aalaapi-sky.local',
            address: 'aalaapi-sky.local',
            port: 8765,
            httpPort: 8765,
            version: json.version || '',
            url: 'http://aalaapi-sky.local:8765'
          }]
        };
      }
    } catch (_) {}

    // 3. Fallback to local 127.0.0.1
    try {
      const res = await fetch(`http://127.0.0.1:8765/api/discovery`);
      if (res.ok) {
        const json = await res.json();
        return {
          success: true,
          count: 1,
          bridges: [{
            name: 'Local Aalaapi Companion Bridge',
            host: '127.0.0.1',
            address: '127.0.0.1',
            port: 8765,
            httpPort: 8765,
            version: json.version || '',
            url: 'http://127.0.0.1:8765'
          }]
        };
      }
    } catch (_) {}

    return { success: true, count: 0, bridges: [] };
  }

  // ─── 9. Instant OpenCV Field Preview Stitcher (Issue #305) ─────────────────
  async runFieldStitch(payload, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/stitch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async getFieldStitchStatus(missionUuid, mode = 'scans', apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/stitch?missionUuid=${encodeURIComponent(missionUuid)}&mode=${encodeURIComponent(mode)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 10. OpenCV Image Quality, Blur & Feature Density Triage Gate (Issue #304) ─
  async runPhotoTriage(payload, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async setPhotoQuarantine(payload, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/triage/quarantine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 11. OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector (Issue #303) ──────
  async runFiducialDetection(payload, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/fiducials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async getFiducialDetectionReport(missionUuid, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/fiducials?missionUuid=${encodeURIComponent(missionUuid)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 12. Direct NodeODM / WebODM REST Client (Issue #308) ───────────────────
  async probeNodeOdmServer(options = {}, apiBase = 'http://127.0.0.1:8765') {
    const q = options.nodeodmUrl ? `?url=${encodeURIComponent(options.nodeodmUrl)}` : '';
    const res = await fetch(`${apiBase}/api/process/nodeodm/info${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 12b. Local 3DGS Splat Service Client (Issue #361) ─────────────────────
  async probeSplatServer(options = {}, apiBase = 'http://127.0.0.1:8765') {
    const q = options.splatApiUrl ? `?url=${encodeURIComponent(options.splatApiUrl)}` : '';
    const res = await fetch(`${apiBase}/api/process/splat/info${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async saveSplatConfig(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/splat/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async submitSplatTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/splat/task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async getSplatTaskStatus(missionUuid, options = {}, apiBase = 'http://127.0.0.1:8765') {
    const params = new URLSearchParams();
    if (missionUuid) params.set('missionUuid', missionUuid);
    if (options && options.theme) params.set('theme', options.theme);
    const q = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`${apiBase}/api/process/splat/task${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async selectSplatRun(missionUuid, taskId, options = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/splat/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        missionUuid,
        taskId,
        theme: options && options.theme
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async cancelSplatTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/splat/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async deleteSplatTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/splat/task`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async getGpuQueue(apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/queue`, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async cancelGpuQueueItem(queueId, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/queue/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queueId })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async moveGpuQueueItemUp(queueId, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/queue/move-up`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queueId })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async clearGpuQueue(lane = null, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/queue/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lane ? { lane } : {})
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 12c. Unified Sequential Full 3D Pipeline (NodeODM -> 3DGS Splat, Issue #362) ───
  async runFullPipeline(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/pipeline/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 409) throw new Error(data.error || `HTTP ${res.status}: ${res.statusText}`);
    return data;
  }

  async getPipelineStatus(options = {}, apiBase = 'http://127.0.0.1:8765') {
    const params = new URLSearchParams();
    if (options.pipelineId) params.set('pipelineId', options.pipelineId);
    if (options.missionUuid) params.set('missionUuid', options.missionUuid);
    const q = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`${apiBase}/api/process/pipeline/status${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async cancelFullPipeline(pipelineId = null, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/pipeline/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pipelineId ? { pipelineId } : {})
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 12d. Cloud GPU Compute Profiles & Cost Guard (Vast.ai / RunPod, Issue #363) ───
  async getGpuProfiles(apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/gpu-profiles`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async saveGpuProfile(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/gpu-profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async activateGpuProfile(profileId, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/gpu-profiles/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async deleteGpuProfile(profileId, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/gpu-profiles`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async shutdownCloudGpuPod(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/gpu-profiles/shutdown-pod`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async saveNodeOdmConfig(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/nodeodm/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async submitNodeOdmTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/nodeodm/task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async getNodeOdmTaskStatus(missionUuid, apiBase = 'http://127.0.0.1:8765') {
    const q = missionUuid ? `?missionUuid=${encodeURIComponent(missionUuid)}` : '';
    const res = await fetch(`${apiBase}/api/process/nodeodm/task${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async cancelNodeOdmTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/nodeodm/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async getNodeOdmTaskOutput(options = {}, apiBase = 'http://127.0.0.1:8765') {
    const params = new URLSearchParams();
    if (options.taskUuid) params.set('taskUuid', options.taskUuid);
    if (options.line !== undefined) params.set('line', String(options.line));
    const q = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`${apiBase}/api/process/nodeodm/output${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async authenticateWebOdm(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/webodm/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  }

  async listWebOdmProjects(options = {}, apiBase = 'http://127.0.0.1:8765') {
    const q = options.webodmUrl ? `?url=${encodeURIComponent(options.webodmUrl)}` : '';
    const res = await fetch(`${apiBase}/api/process/webodm/projects${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async importNodeOdmToWebOdm(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/webodm/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  }

  async restartNodeOdmTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/nodeodm/restart`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  }

  async removeNodeOdmTask(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/process/nodeodm/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  }

  async listNodeOdmTasks(options = {}, apiBase = 'http://127.0.0.1:8765') {
    const q = options.nodeodmUrl ? `?url=${encodeURIComponent(options.nodeodmUrl)}` : '';
    const res = await fetch(`${apiBase}/api/process/nodeodm/tasks${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  // ─── 13. Distributed Bridge Connection Pooling & Cluster Probing (Issue #93) ─
  async fetchBridgePoolStatus(apiBase = 'http://127.0.0.1:8765', probe = false) {
    const q = probe ? '?probe=1' : '';
    const res = await fetch(`${apiBase}/api/bridge/pool${q}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async updateBridgePoolConfig(payload = {}, apiBase = 'http://127.0.0.1:8765') {
    const res = await fetch(`${apiBase}/api/bridge/pool`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  }

  async probeBridgePoolNodes(urls = [], timeoutMs = 1500) {
    const list = Array.isArray(urls) ? urls.filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)) : [];
    const results = await Promise.all(list.map(async (baseUrl) => {
      const clean = baseUrl.replace(/\/+$/, '');
      const start = Date.now();
      try {
        const opts = { cache: 'no-store' };
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          opts.signal = AbortSignal.timeout(timeoutMs);
        }
        const res = await fetch(`${clean}/health`, opts);
        const rttMs = Math.max(1, Date.now() - start);
        if (res.ok) {
          let json = {};
          try { json = await res.json(); } catch (_) {}
          return {
            url: clean,
            ok: true,
            status: 'healthy',
            statusCode: res.status,
            rttMs,
            version: json.version || '',
            nodeId: json.nodeId || ''
          };
        }
        return { url: clean, ok: false, status: 'degraded', statusCode: res.status, rttMs };
      } catch (err) {
        return { url: clean, ok: false, status: 'unreachable', error: err?.message || 'Probe failed' };
      }
    }));
    return { success: true, count: results.length, results };
  }

  getNativePoolMetrics() {
    return null;
  }

  setNativeAdsbServerPool(_hosts = []) {
    return false;
  }
}

if (typeof window !== 'undefined') {
  window.BasePlatformAdapter = BasePlatformAdapter;
}
if (typeof global !== 'undefined') {
  global.BasePlatformAdapter = BasePlatformAdapter;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { BasePlatformAdapter };
}
