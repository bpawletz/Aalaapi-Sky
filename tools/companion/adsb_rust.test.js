const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { AdsbAirspaceTracker } = require('./adsb_tracker.js');

function findRustAdsbBinary() {
  const binName = process.platform === 'win32' ? 'aalaapi-adsb.exe' : 'aalaapi-adsb';
  const candidates = [
    process.env.AALAAPI_ADSB_BIN || null,
    path.resolve(__dirname, '../../rust/aalaapi-adsb/target/release', binName),
    path.resolve(__dirname, '../../rust/aalaapi-adsb/target/debug', binName),
    path.join(__dirname, binName)
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

test('Rust aalaapi-adsb crate files exist', () => {
  const crateDir = path.resolve(__dirname, '../../rust/aalaapi-adsb');
  assert.ok(fs.existsSync(path.join(crateDir, 'Cargo.toml')));
  assert.ok(fs.existsSync(path.join(crateDir, 'src/modes.rs')));
  assert.ok(fs.existsSync(path.join(crateDir, 'src/demod.rs')));
  assert.ok(fs.existsSync(path.join(crateDir, 'src/rtlsdr.rs')));
  assert.ok(fs.existsSync(path.join(crateDir, 'src/net.rs')));
  assert.ok(fs.existsSync(path.join(crateDir, 'src/main.rs')));
});

test('Rust aalaapi-adsb decode produces valid JSON and SBS-1 consumed by AdsbAirspaceTracker', (t) => {
  const bin = findRustAdsbBinary();
  if (!bin) {
    t.skip('Compiled aalaapi-adsb binary not present (run npm run adsb:build)');
    return;
  }

  // 1. Callsign DF17 frame
  const callsignOut = JSON.parse(
    execFileSync(bin, ['decode', '*8D4840D6202CC371C32CE0576098;'], { encoding: 'utf8' })
  );
  assert.equal(callsignOut.frame.icao, '4840D6');
  assert.equal(callsignOut.frame.callsign, 'KLM1023');
  assert.ok(callsignOut.sbs && callsignOut.sbs.startsWith('MSG,1,1,1,4840D6,'));

  // 2. Airborne position frame decoded with local CPR reference
  const posOut = JSON.parse(
    execFileSync(bin, ['decode', '8D40621D58C382D690C8AC2863A7', '--ref-lat=52.25', '--ref-lon=3.92'], { encoding: 'utf8' })
  );
  assert.equal(posOut.frame.icao, '40621D');
  assert.equal(posOut.frame.altitudeFt, 38000);
  assert.ok(Math.abs(posOut.frame.latitude - 52.2572) < 0.01);
  assert.ok(Math.abs(posOut.frame.longitude - 3.9194) < 0.01);
  assert.ok(posOut.sbs && posOut.sbs.startsWith('MSG,3,1,1,40621D,'));

  // 3. Airborne velocity frame
  const velOut = JSON.parse(
    execFileSync(bin, ['decode', '8D485020994409940838175B284F'], { encoding: 'utf8' })
  );
  assert.equal(velOut.frame.icao, '485020');
  assert.ok(Math.abs(velOut.frame.groundspeedKts - 159.2) < 0.5);
  assert.ok(velOut.sbs && velOut.sbs.startsWith('MSG,4,1,1,485020,'));

  // 4. Feed Rust-generated SBS-1 lines directly into JS AdsbAirspaceTracker
  const tracker = new AdsbAirspaceTracker({ log: () => {} });
  tracker.parseSbsMessage(callsignOut.sbs);
  tracker.parseSbsMessage(posOut.sbs);
  tracker.parseSbsMessage(velOut.sbs);

  const ac1 = tracker.aircraft.get('4840D6');
  assert.ok(ac1, 'Callsign aircraft should be tracked');
  assert.equal(ac1.callsign, 'KLM1023');

  const ac2 = tracker.aircraft.get('40621D');
  assert.ok(ac2, 'Position aircraft should be tracked');
  assert.equal(ac2.altitude, 38000);
  assert.ok(Math.abs(ac2.latitude - 52.2572) < 0.01);
  assert.ok(Math.abs(ac2.longitude - 3.9194) < 0.01);

  const ac3 = tracker.aircraft.get('485020');
  assert.ok(ac3, 'Velocity aircraft should be tracked');
  assert.equal(ac3.speed, 159);
  assert.equal(ac3.track, 183);
});

test('shouldStartRustAdsb checks hw.detected + driverStatus=ready and prioritizes local dongle unless locked', () => {
  const { shouldStartRustAdsb } = require('./server.js');
  // Ready local dongle overrides unlocked LAN host
  assert.deepEqual(
    shouldStartRustAdsb({ detected: true, driverStatus: 'ready' }, { adsbHost: 'Z83.local', adsbLocked: false }, 'aalaapi-adsb.exe'),
    { start: true, reason: 'ready' }
  );
  // Missing WinUSB driver reports needs_zadig cleanly
  assert.deepEqual(
    shouldStartRustAdsb({ detected: true, driverStatus: 'needs_zadig' }, { adsbHost: '127.0.0.1', adsbLocked: false }, 'aalaapi-adsb.exe'),
    { start: false, reason: 'needs_zadig' }
  );
  // Locked remote host does not get overridden
  assert.deepEqual(
    shouldStartRustAdsb({ detected: true, driverStatus: 'ready' }, { adsbHost: 'Z83.local', adsbLocked: true }, 'aalaapi-adsb.exe'),
    { start: false, reason: 'locked_remote' }
  );
});
