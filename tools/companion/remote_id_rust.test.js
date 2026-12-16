const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  createSyntheticOdidPayload,
  parseRemoteIdPayload
} = require('./remote_id_decoder.js');

function findRustBinary() {
  const binName = process.platform === 'win32' ? 'aalaapi-remote-id.exe' : 'aalaapi-remote-id';
  const candidates = [
    process.env.AALAAPI_REMOTE_ID_BIN || null,
    path.resolve(__dirname, '../../rust/aalaapi-remote-id/target/release', binName),
    path.resolve(__dirname, '../../rust/aalaapi-remote-id/target/debug', binName),
    path.join(__dirname, binName)
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

test('Rust aalaapi-remote-id source crate exists with Cargo.toml and odid.rs', () => {
  const crateDir = path.resolve(__dirname, '../../rust/aalaapi-remote-id');
  assert.ok(fs.existsSync(path.join(crateDir, 'Cargo.toml')), 'Cargo.toml should exist');
  assert.ok(fs.existsSync(path.join(crateDir, 'src/odid.rs')), 'src/odid.rs should exist');
  assert.ok(fs.existsSync(path.join(crateDir, 'src/ble.rs')), 'src/ble.rs should exist');
  assert.ok(fs.existsSync(path.join(crateDir, 'src/wifi.rs')), 'src/wifi.rs should exist');
  assert.ok(fs.existsSync(path.join(crateDir, 'src/main.rs')), 'src/main.rs should exist');
});

test('Rust aalaapi-remote-id decode matches JS remote_id_decoder.js field-for-field', (t) => {
  const bin = findRustBinary();
  if (!bin) {
    t.skip('Compiled aalaapi-remote-id binary not present in this environment (run npm run remoteid:build)');
    return;
  }

  const synthBuf = createSyntheticOdidPayload({
    uasId: '1581F6N8C234567890AB',
    lat: 41.3215,
    lon: -88.9950,
    alt: 60,
    speed: 4.5,
    heading: 90,
    opLat: 41.3213,
    opLon: -88.9951
  });
  const hexPayload = synthBuf.toString('hex');

  const jsMsgs = parseRemoteIdPayload(hexPayload);
  const stdout = execFileSync(bin, ['decode', hexPayload], { encoding: 'utf8' });
  const rustMsgs = JSON.parse(stdout);

  assert.equal(rustMsgs.length, jsMsgs.length, 'Message count should match');
  assert.deepEqual(rustMsgs[0], jsMsgs[0], 'Basic ID message should match JS decoder');
  assert.deepEqual(rustMsgs[1], jsMsgs[1], 'Location message should match JS decoder');
  assert.deepEqual(rustMsgs[2], jsMsgs[2], 'System message should match JS decoder');

  // Also test BLE Service Data framing (UUID 0xFFFA + 0x0D + counter)
  const bleFrameHex = 'FAFF0D01' + hexPayload;
  const jsBleMsgs = parseRemoteIdPayload(bleFrameHex, '16');
  const rustBleMsgs = JSON.parse(
    execFileSync(bin, ['decode', bleFrameHex, '--type=16'], { encoding: 'utf8' })
  );
  assert.deepEqual(rustBleMsgs, jsBleMsgs, 'BLE Service Data 0xFFFA decoding should match JS decoder');
});
