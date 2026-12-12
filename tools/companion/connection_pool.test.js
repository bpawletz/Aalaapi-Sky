const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  UpstreamSocketPool,
  BridgeClusterPool,
  normalizeNodeUrl
} = require('./connection_pool');

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.keepAliveTimeout = 5000;
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makePooledRequest(pool, url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const agent = pool.getAgent(parsed.protocol);
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname,
      method: 'GET',
      agent,
      headers: { Connection: 'keep-alive' }
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, reusedSocket: !!req.reusedSocket }));
    });
    pool.trackRequest(req);
    req.on('error', reject);
    req.end();
  });
}

test('normalizeNodeUrl strips trailing slashes and defaults to http', () => {
  assert.equal(normalizeNodeUrl('127.0.0.1:8765/'), 'http://127.0.0.1:8765');
  assert.equal(normalizeNodeUrl('https://192.168.1.50:8443///'), 'https://192.168.1.50:8443');
  assert.equal(normalizeNodeUrl(''), '');
  assert.equal(normalizeNodeUrl(null), '');
});

test('UpstreamSocketPool reuses Keep-Alive TCP sockets across consecutive requests', async () => {
  let connectionCount = 0;
  const mock = await startMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' });
    res.end(JSON.stringify({ ok: true }));
  });
  mock.server.on('connection', () => { connectionCount++; });

  const pool = new UpstreamSocketPool({ maxSockets: 8, maxFreeSockets: 4 });
  try {
    const r1 = await makePooledRequest(pool, `${mock.url}/health`);
    const r2 = await makePooledRequest(pool, `${mock.url}/health`);
    const r3 = await makePooledRequest(pool, `${mock.url}/health`);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(connectionCount, 1, 'Expected a single Keep-Alive TCP connection for 3 sequential requests');
    assert.equal(r2.reusedSocket, true);
    assert.equal(r3.reusedSocket, true);

    const stats = pool.getStats();
    assert.equal(stats.totalRequests, 3);
    assert.equal(stats.reusedSockets, 2);
    assert.ok(stats.reuseRatePercent >= 60, `Expected reuseRatePercent >= 60, got ${stats.reuseRatePercent}`);
  } finally {
    pool.destroy();
    await new Promise((r) => mock.server.close(r));
  }
});

test('UpstreamSocketPool.pruneDeadConnections destroys stale idle sockets', async () => {
  const mock = await startMockServer((req, res) => {
    res.writeHead(200, { Connection: 'keep-alive' });
    res.end('ok');
  });

  const pool = new UpstreamSocketPool({ idleTimeoutMs: 5000 });
  try {
    await makePooledRequest(pool, `${mock.url}/ping`);
    // Wait briefly so socket idle age exceeds maxIdleMs=5 while staying below Agent timeout
    await new Promise((r) => setTimeout(r, 25));
    const pruneRes = pool.pruneDeadConnections(5);
    assert.ok(pruneRes.pruned >= 1, `Expected at least 1 stale socket pruned, got ${pruneRes.pruned}`);
    const stats = pool.getStats();
    assert.ok(stats.destroyedStaleSockets >= 1);
  } finally {
    pool.destroy();
    await new Promise((r) => mock.server.close(r));
  }
});

test('BridgeClusterPool supports round-robin, lowest-rtt, and priority scheduling', () => {
  const cluster = new BridgeClusterPool({
    selfNodeId: 'local-1',
    selfUrl: 'http://127.0.0.1:8765',
    selfName: 'Local Node',
    strategy: 'round-robin'
  });

  cluster.upsertNode({
    url: 'http://192.168.1.20:8765',
    name: 'Peer A',
    priority: 2,
    status: 'healthy',
    rttMs: 12
  });
  cluster.upsertNode({
    url: 'http://192.168.1.21:8765',
    name: 'Peer B',
    priority: 3,
    status: 'healthy',
    rttMs: 4
  });

  // Round-robin cycles through all 3 healthy nodes
  const picks = [
    cluster.selectNextNode().url,
    cluster.selectNextNode().url,
    cluster.selectNextNode().url,
    cluster.selectNextNode().url
  ];
  assert.equal(new Set(picks.slice(0, 3)).size, 3, 'Round-robin should visit all 3 healthy nodes');
  assert.equal(picks[3], picks[0], 'Round-robin should wrap around cleanly');

  // Lowest-RTT selects self (1ms), or when excluding self selects Peer B (4ms)
  cluster.setStrategy('lowest-rtt');
  assert.equal(cluster.selectNextNode().url, 'http://127.0.0.1:8765');
  assert.equal(cluster.selectNextNode({ excludeSelf: true }).url, 'http://192.168.1.21:8765');

  // Priority selects lowest priority number (Peer A = 2 when excluding self)
  cluster.setStrategy('priority');
  assert.equal(cluster.selectNextNode({ excludeSelf: true }).url, 'http://192.168.1.20:8765');

  // Primary override promotes Peer B to priority 0
  const promoted = cluster.setPrimaryOverride('http://192.168.1.21:8765');
  assert.ok(promoted);
  assert.equal(cluster.selectNextNode().url, 'http://192.168.1.21:8765');

  cluster.destroy();
});

test('BridgeClusterPool probes nodes, measures RTT, and prunes dead nodes after consecutive failures', async () => {
  let peerHealthy = true;
  const cluster = new BridgeClusterPool({
    selfUrl: 'http://127.0.0.1:8765',
    maxConsecutiveFailures: 2,
    probeFn: async (url) => {
      if (url.includes('192.168.1.99') && !peerHealthy) {
        return { ok: false, rttMs: null, error: 'ECONNREFUSED' };
      }
      return { ok: true, rttMs: 14, version: '1.264.0', nodeId: 'peer-99' };
    }
  });

  cluster.upsertNode({
    url: 'http://192.168.1.99:8765',
    name: 'Field Relay',
    status: 'unknown',
    source: 'mdns'
  });

  // Healthy probe
  await cluster.probeAllNodes();
  let snap = cluster.getSnapshot();
  assert.equal(snap.activeNodes, 2);
  const healthyPeer = snap.nodes.find((n) => n.url === 'http://192.168.1.99:8765');
  assert.equal(healthyPeer.status, 'healthy');
  assert.equal(healthyPeer.rttMs, 14);

  // Fail twice -> dead -> pruned
  peerHealthy = false;
  await cluster.probeAllNodes();
  snap = cluster.getSnapshot();
  assert.equal(snap.nodes.find((n) => n.url === 'http://192.168.1.99:8765').status, 'degraded');

  await cluster.probeAllNodes();
  snap = cluster.getSnapshot();
  assert.equal(snap.nodes.find((n) => n.url === 'http://192.168.1.99:8765').status, 'dead');
  assert.equal(snap.activeNodes, 1);

  const pruneResult = cluster.pruneDeadNodes();
  assert.equal(pruneResult.removedNodes, 1);
  assert.equal(cluster.getSnapshot().totalNodes, 1);

  cluster.destroy();
});
