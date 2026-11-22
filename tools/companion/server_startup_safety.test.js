/**
 * tools/companion/server_startup_safety.test.js
 *
 * Regression tests for Windows Companion Bridge startup safety (Issue #320):
 * - Option B passive/throttled RF scanner defaults & CLI/env/config overrides
 * - Safe-mode behavior (--safe-mode / AALAAPI_SAFE_MODE)
 * - Win32CompanionDriver.parseNetstatListeningPids exact port match & System PID (0/4) protection
 * - Synchronous flushed startup breadcrumb logging
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  resolveScannerConfig,
  resetStartupBreadcrumbLog,
  logStartupBreadcrumb
} = require('./server.js');
const { parseNetstatListeningPids } = require('./drivers/Win32CompanionDriver.js');

test('resolveScannerConfig() defaults to Option B (enabled, passive BLE, no extended ads, passive Wi-Fi 15s)', () => {
  const cfg = resolveScannerConfig([], {}, {});
  assert.equal(cfg.safeMode, false);
  assert.equal(cfg.enableBle, true);
  assert.equal(cfg.enableWifi, true);
  assert.equal(cfg.bleMode, 'passive');
  assert.equal(cfg.bleExtended, false);
  assert.equal(cfg.wifiMode, 'passive');
  assert.equal(cfg.wifiIntervalMs, 15000);
});

test('resolveScannerConfig() honors --safe-mode and AALAAPI_SAFE_MODE=1', () => {
  const cliSafe = resolveScannerConfig(['--safe-mode', '--ble-active', '--wifi-active-scan'], {}, {});
  assert.equal(cliSafe.safeMode, true);
  assert.equal(cliSafe.enableBle, false);
  assert.equal(cliSafe.enableWifi, false);
  assert.equal(cliSafe.bleMode, 'passive');
  assert.equal(cliSafe.bleExtended, false);
  assert.equal(cliSafe.wifiMode, 'passive');

  const envSafe = resolveScannerConfig([], { AALAAPI_SAFE_MODE: '1' }, {});
  assert.equal(envSafe.safeMode, true);
  assert.equal(envSafe.enableBle, false);
  assert.equal(envSafe.enableWifi, false);
});

test('resolveScannerConfig() honors --no-ble, --no-wifi, active opt-ins, and clamped --wifi-interval', () => {
  const disabled = resolveScannerConfig(['--no-ble', '--no-wifi'], {}, {});
  assert.equal(disabled.enableBle, false);
  assert.equal(disabled.enableWifi, false);

  const activeOptIn = resolveScannerConfig(
    ['--ble-active', '--ble-extended', '--wifi-active-scan', '--wifi-interval=25000'],
    {},
    {}
  );
  assert.equal(activeOptIn.bleMode, 'active');
  assert.equal(activeOptIn.bleExtended, true);
  assert.equal(activeOptIn.wifiMode, 'active');
  assert.equal(activeOptIn.wifiIntervalMs, 25000);

  // Interval lower bound clamp (3500ms) and upper bound clamp (300000ms)
  assert.equal(resolveScannerConfig(['--wifi-interval=500'], {}, {}).wifiIntervalMs, 3500);
  assert.equal(resolveScannerConfig(['--wifi-interval=9999999'], {}, {}).wifiIntervalMs, 300000);
});

test('parseNetstatListeningPids() matches exact port boundary and excludes System PIDs (0, 4) and self', () => {
  const sample = [
    '  TCP    0.0.0.0:8765           0.0.0.0:0              LISTENING       4',
    '  TCP    0.0.0.0:8765           0.0.0.0:0              LISTENING       0',
    '  TCP    0.0.0.0:8765           0.0.0.0:0              LISTENING       1234',
    '  TCP    0.0.0.0:8765           0.0.0.0:0              LISTENING       5678',
    '  TCP    0.0.0.0:87650          0.0.0.0:0              LISTENING       9999',
    '  TCP    127.0.0.1:8765         127.0.0.1:54321        ESTABLISHED     7777'
  ].join('\r\n');

  const pids = parseNetstatListeningPids(sample, 8765, 1234);
  assert.deepEqual(pids, ['5678']);
});

test('Startup breadcrumb logger writes and flushes boot and phase entries cleanly', () => {
  const tmpFile = path.join(os.tmpdir(), `aalaapi_breadcrumb_${Date.now()}.log`);
  try {
    resetStartupBreadcrumbLog(tmpFile);
    logStartupBreadcrumb('TEST_PHASE', 'ok=true', tmpFile);
    const content = fs.readFileSync(tmpFile, 'utf8');
    assert.ok(content.includes('[BOOT] Aalaapi Sky Bridge'));
    assert.ok(content.includes('[TEST_PHASE] ok=true'));
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) {}
  }
});
