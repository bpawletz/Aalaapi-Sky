const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const os = require('node:os');
const {
  MdnsService,
  DnsPacket,
  RR_TYPE,
  encodeDomainName,
  decodeDomainName,
  encodeTxtRecord,
  decodeTxtRecord,
  getLocalIpv4Addresses
} = require('./mdns_service.js');

test('encodeDomainName and decodeDomainName round-trip', () => {
  const domain = 'aalaapi-sky.local';
  const encoded = encodeDomainName(domain);
  assert.ok(Buffer.isBuffer(encoded));
  assert.strictEqual(encoded[0], 11); // length of 'aalaapi-sky'

  const decoded = decodeDomainName(encoded, 0);
  assert.strictEqual(decoded.name, domain);
  assert.strictEqual(decoded.bytesRead, encoded.length);
});

test('encodeDomainName and decodeDomainName handles root / empty', () => {
  const encoded = encodeDomainName('.');
  assert.strictEqual(encoded.length, 1);
  assert.strictEqual(encoded[0], 0);

  const decoded = decodeDomainName(encoded, 0);
  assert.strictEqual(decoded.name, '');
});

test('encodeTxtRecord and decodeTxtRecord round-trip', () => {
  const txtObj = {
    version: '1.215.0',
    httpPort: '8765',
    sbsPort: '30003',
    format: 'basestation'
  };

  const encoded = encodeTxtRecord(txtObj);
  assert.ok(Buffer.isBuffer(encoded));

  const decoded = decodeTxtRecord(encoded);
  assert.strictEqual(decoded.version, '1.215.0');
  assert.strictEqual(decoded.httpPort, '8765');
  assert.strictEqual(decoded.sbsPort, '30003');
  assert.strictEqual(decoded.format, 'basestation');
});

test('DnsPacket parse and encode round-trip for query and response', () => {
  const query = new DnsPacket({
    id: 1234,
    flags: 0x0000,
    questions: [
      { name: '_aalaapi-sky._tcp.local', type: RR_TYPE.PTR, class: 1 }
    ]
  });

  const queryBuf = query.encode();
  const parsedQuery = DnsPacket.parse(queryBuf);

  assert.strictEqual(parsedQuery.id, 1234);
  assert.strictEqual(parsedQuery.isResponse, false);
  assert.strictEqual(parsedQuery.questions.length, 1);
  assert.strictEqual(parsedQuery.questions[0].name, '_aalaapi-sky._tcp.local');
  assert.strictEqual(parsedQuery.questions[0].type, RR_TYPE.PTR);

  const response = new DnsPacket({
    id: 1234,
    flags: 0x8400,
    answers: [
      {
        name: '_aalaapi-sky._tcp.local',
        type: RR_TYPE.PTR,
        cacheFlush: false,
        ttl: 120,
        data: 'Aalaapi Sky Bridge._aalaapi-sky._tcp.local'
      },
      {
        name: 'aalaapi-sky.local',
        type: RR_TYPE.A,
        cacheFlush: true,
        ttl: 120,
        data: '192.168.1.100'
      },
      {
        name: 'Aalaapi Sky Bridge._aalaapi-sky._tcp.local',
        type: RR_TYPE.SRV,
        cacheFlush: true,
        ttl: 120,
        data: { priority: 0, weight: 0, port: 8765, target: 'aalaapi-sky.local' }
      },
      {
        name: 'Aalaapi Sky Bridge._aalaapi-sky._tcp.local',
        type: RR_TYPE.TXT,
        cacheFlush: true,
        ttl: 120,
        data: { version: '1.215.0', sbsPort: '30003' }
      }
    ]
  });

  const resBuf = response.encode();
  const parsedRes = DnsPacket.parse(resBuf);

  assert.strictEqual(parsedRes.isResponse, true);
  assert.strictEqual(parsedRes.answers.length, 4);

  const ptr = parsedRes.answers.find(a => a.type === RR_TYPE.PTR);
  assert.strictEqual(ptr.data, 'Aalaapi Sky Bridge._aalaapi-sky._tcp.local');

  const aRec = parsedRes.answers.find(a => a.type === RR_TYPE.A);
  assert.strictEqual(aRec.data, '192.168.1.100');

  const srv = parsedRes.answers.find(a => a.type === RR_TYPE.SRV);
  assert.strictEqual(srv.data.port, 8765);
  assert.strictEqual(srv.data.target, 'aalaapi-sky.local');

  const txt = parsedRes.answers.find(a => a.type === RR_TYPE.TXT);
  assert.strictEqual(txt.data.version, '1.215.0');
  assert.strictEqual(txt.data.sbsPort, '30003');
});

test('MdnsService catalog generates correct DNS-SD and SBS records', () => {
  const service = new MdnsService({
    hostname: 'aalaapi-sky',
    port: 8765,
    httpsPort: 8766,
    hasHttps: true,
    rtmpPort: 1935,
    adsbPort: 30003,
    adsbHost: '127.0.0.1',
    adsbEnabled: true,
    version: '1.215.0'
  });

  const records = service.getAdvertisedRecords(120);
  assert.ok(Array.isArray(records));
  assert.ok(records.length >= 10);

  // Verify A record for aalaapi-sky.local
  const hostA = records.find(r => r.name === 'aalaapi-sky.local' && r.type === RR_TYPE.A);
  assert.ok(hostA);

  // Verify master bridge service
  const bridgePtr = records.find(r => r.name === '_aalaapi-sky._tcp.local' && r.type === RR_TYPE.PTR);
  assert.ok(bridgePtr);

  // Verify HTTP & HTTPS services
  const httpPtr = records.find(r => r.name === '_http._tcp.local' && r.type === RR_TYPE.PTR);
  assert.ok(httpPtr);
  const httpsPtr = records.find(r => r.name === '_https._tcp.local' && r.type === RR_TYPE.PTR);
  assert.ok(httpsPtr);

  // Verify RTMP service
  const rtmpPtr = records.find(r => r.name === '_rtmp._tcp.local' && r.type === RR_TYPE.PTR);
  assert.ok(rtmpPtr);

  // Verify dump1090 & SBS service records
  const sbsPtr = records.find(r => r.name === '_sbs._tcp.local' && r.type === RR_TYPE.PTR);
  assert.ok(sbsPtr);
  const dumpPtr = records.find(r => r.name === '_dump1090._tcp.local' && r.type === RR_TYPE.PTR);
  assert.ok(dumpPtr);

  const sbsSrv = records.find(r => r.name.includes('_sbs._tcp.local') && r.type === RR_TYPE.SRV);
  assert.ok(sbsSrv);
  assert.strictEqual(sbsSrv.data.port, 30003);

  const sbsTxt = records.find(r => r.name.includes('_sbs._tcp.local') && r.type === RR_TYPE.TXT);
  assert.ok(sbsTxt);
  assert.strictEqual(sbsTxt.data.format, 'basestation');
  assert.strictEqual(sbsTxt.data.protocol, 'sbs1');
});

test('MdnsService.generateAvahiServiceXml produces valid XML', () => {
  const xml = MdnsService.generateAvahiServiceXml(30003);
  assert.ok(xml.includes('<type>_sbs._tcp</type>'));
  assert.ok(xml.includes('<port>30003</port>'));
  assert.ok(xml.includes('<type>_dump1090._tcp</type>'));
  assert.ok(xml.includes('<txt-record>format=basestation</txt-record>'));
});

test('MdnsService _handleMessage sends RFC 6762 direct unicast response to ephemeral querier (Closes #315)', () => {
  const service = new MdnsService({
    hostname: 'aalaapi-sky',
    port: 8765,
    instanceName: 'Test Bridge'
  });

  const query = new DnsPacket({
    id: 9999,
    flags: 0x0000,
    questions: [
      { name: '_aalaapi-sky._tcp.local', type: RR_TYPE.PTR, class: 1 }
    ]
  });

  const sentPackets = [];
  service.socket = {
    send: (buf, offset, len, port, address, cb) => {
      sentPackets.push({ port, address, buf: buf.slice(offset, offset + len) });
      if (cb) cb();
    }
  };

  // Simulate query from an ephemeral UDP port (e.g. 54321) on 127.0.0.1
  const rinfo = { address: '127.0.0.1', port: 54321 };
  service._handleMessage(query.encode(), rinfo);

  // Assert both multicast (224.0.0.251:5353) and direct unicast (127.0.0.1:54321) were dispatched
  assert.strictEqual(sentPackets.length, 2);

  const multicastSend = sentPackets.find(p => p.port === 5353 && p.address === '224.0.0.251');
  assert.ok(multicastSend, 'Must send multicast announcement to 224.0.0.251:5353');

  const unicastSend = sentPackets.find(p => p.port === 54321 && p.address === '127.0.0.1');
  assert.ok(unicastSend, 'Must send RFC 6762 unicast response to ephemeral querier at 127.0.0.1:54321');

  const parsed = DnsPacket.parse(unicastSend.buf);
  assert.strictEqual(parsed.id, 9999);
  assert.strictEqual(parsed.isResponse, true);
  const ptr = parsed.answers.find(a => a.type === RR_TYPE.PTR);
  assert.ok(ptr);
  assert.strictEqual(ptr.name, '_aalaapi-sky._tcp.local');
});

test('MdnsService does NOT advertise _sbs/_dump1090 for remote adsbHost or when adsbEnabled is false (Closes #321)', () => {
  // Remote IPv4 host must never be re-advertised as a phantom local SBS service
  const remoteSvc = new MdnsService({
    hostname: 'aalaapi-sky',
    port: 8765,
    adsbPort: 30002,
    adsbHost: '10.0.0.99',
    adsbEnabled: true,
    version: '1.255.1'
  });
  const remoteRecords = remoteSvc.getAdvertisedRecords(120);
  assert.strictEqual(
    remoteRecords.some(r => r.name === '_sbs._tcp.local' || r.name === '_dump1090._tcp.local'),
    false,
    'Remote adsbHost must not emit _sbs._tcp.local or _dump1090._tcp.local PTR records'
  );
  assert.strictEqual(
    remoteRecords.some(r => r.type === RR_TYPE.SRV && r.data && r.data.target === '10.0.0.99'),
    false,
    'Raw remote IP must never be placed in an SRV target'
  );

  // Disabled local service must also omit _sbs/_dump1090 records
  const disabledSvc = new MdnsService({
    hostname: 'aalaapi-sky',
    port: 8765,
    adsbPort: 30003,
    adsbHost: '127.0.0.1',
    adsbEnabled: false,
    version: '1.255.1'
  });
  const disabledRecords = disabledSvc.getAdvertisedRecords(120);
  assert.strictEqual(
    disabledRecords.some(r => r.name === '_sbs._tcp.local' || r.name === '_dump1090._tcp.local'),
    false,
    'Disabled ADS-B service must not advertise _sbs or _dump1090 records'
  );
});

test('MdnsService & getLocalIpv4Addresses gracefully survive os.networkInterfaces() ERR_SYSTEM_ERROR after sleep/wake (Closes #430)', async () => {
  const origNetworkInterfaces = os.networkInterfaces;
  const sleepWakeErr = new Error('A system error occurred: uv_interface_addresses returned Unknown system error 2 (Unknown system error 2)');
  sleepWakeErr.code = 'ERR_SYSTEM_ERROR';
  sleepWakeErr.syscall = 'uv_interface_addresses';

  os.networkInterfaces = () => {
    throw sleepWakeErr;
  };

  try {
    // 1. Direct helper returns empty array instead of throwing
    assert.deepStrictEqual(getLocalIpv4Addresses(), []);

    // 2. getAdvertisedRecords falls back to 127.0.0.1 instead of crashing
    const service = new MdnsService({
      hostname: 'aalaapi-sky',
      port: 8765,
      instanceName: 'Sleep Wake Bridge'
    });
    const records = service.getAdvertisedRecords(120);
    const aRec = records.find(r => r.name === 'aalaapi-sky.local' && r.type === RR_TYPE.A);
    assert.ok(aRec, 'Should still emit fallback A record');
    assert.strictEqual(aRec.data, '127.0.0.1');

    // 3. Incoming mDNS query handled cleanly without uncaught exception
    const sentPackets = [];
    service.socket = {
      send: (buf, offset, len, port, address, cb) => {
        sentPackets.push({ port, address });
        if (cb) cb();
      }
    };
    const query = new DnsPacket({
      id: 4242,
      flags: 0x0000,
      questions: [{ name: '_aalaapi-sky._tcp.local', type: RR_TYPE.PTR, class: 1 }]
    });
    assert.doesNotThrow(() => {
      service._handleMessage(query.encode(), { address: '127.0.0.1', port: 54321 });
    });
    assert.ok(sentPackets.length >= 1, 'Should still answer incoming mDNS query with fallback record');

    // 4. Active discover resolves cleanly without throwing
    const found = await MdnsService.discover({ serviceType: '_aalaapi-sky._tcp.local', timeoutMs: 40 });
    assert.ok(Array.isArray(found));
  } finally {
    os.networkInterfaces = origNetworkInterfaces;
  }
});
