const test = require('node:test');
const assert = require('node:assert/strict');
const { createGpuQueue, resolveGpuLane } = require('./gpu_queue');

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('resolveGpuLane maps localhost/loopback to local and cloud hosts to remote lanes', () => {
  assert.equal(resolveGpuLane('http://127.0.0.1:3000'), 'local');
  assert.equal(resolveGpuLane('http://localhost:8100'), 'local');
  assert.equal(resolveGpuLane('http://[::1]:8100'), 'local');
  assert.equal(resolveGpuLane(''), 'local');
  assert.equal(resolveGpuLane('https://gpu-pod-42.vast.ai:8100'), 'remote:gpu-pod-42.vast.ai');
  assert.equal(resolveGpuLane('https://abc123.runpod.net'), 'remote:abc123.runpod.net');
});

test('strict FIFO serialization on local lane prevents NodeODM + 3DGS Splat GPU collision', async () => {
  const events = [];
  const snapshots = [];
  const queue = createGpuQueue({
    dedupWindowMs: 0,
    onUpdate: (snap) => snapshots.push(snap)
  });

  const job1Gate = deferred();
  const job2Gate = deferred();

  const r1 = queue.enqueue(
    { type: 'nodeodm', targetUrl: 'http://127.0.0.1:3000', missionUuid: 'm1', label: 'NodeODM Flight 61', preset: 'fast-ortho' },
    async () => {
      events.push('nodeodm:start');
      await job1Gate.promise;
      events.push('nodeodm:end');
      return { success: true };
    }
  );
  assert.equal(r1.queued, false);
  assert.equal(r1.queuePosition, 0);

  // Wait one tick so job1 enters running state
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ['nodeodm:start']);

  const r2 = queue.enqueue(
    { type: 'splat', targetUrl: 'http://127.0.0.1:8100', missionUuid: 'm1', label: '3DGS Splat Flight 61', preset: 'balanced' },
    async () => {
      events.push('splat:start');
      await job2Gate.promise;
      events.push('splat:end');
      return { success: true };
    }
  );
  assert.equal(r2.queued, true);
  assert.equal(r2.queuePosition, 1);

  await new Promise((r) => setTimeout(r, 20));
  // Splat MUST NOT have started while NodeODM is still running
  assert.deepEqual(events, ['nodeodm:start']);
  const midSnap = queue.getSnapshot();
  assert.equal(midSnap.totalActive, 1);
  assert.equal(midSnap.totalQueued, 1);
  assert.equal(midSnap.running[0].type, 'nodeodm');
  assert.equal(midSnap.queued[0].type, 'splat');

  // Finish NodeODM -> Splat should start automatically
  job1Gate.resolve();
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(events, ['nodeodm:start', 'nodeodm:end', 'splat:start']);

  job2Gate.resolve();
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(events, ['nodeodm:start', 'nodeodm:end', 'splat:start', 'splat:end']);

  const endSnap = queue.getSnapshot();
  assert.equal(endSnap.totalActive, 0);
  assert.equal(endSnap.totalQueued, 0);
  assert.equal(endSnap.recent.length, 2);
  assert.ok(snapshots.length >= 4);
});

test('host-aware lanes allow local NodeODM and remote cloud Splat to run in parallel', async () => {
  const started = [];
  const queue = createGpuQueue({ dedupWindowMs: 0 });
  const g1 = deferred();
  const g2 = deferred();

  queue.enqueue(
    { type: 'nodeodm', targetUrl: 'http://127.0.0.1:3000', missionUuid: 'm1', label: 'Local ODM' },
    async () => { started.push('local-odm'); await g1.promise; return { success: true }; }
  );
  queue.enqueue(
    { type: 'splat', targetUrl: 'https://pod-1.vast.ai:8100', missionUuid: 'm1', label: 'Cloud Splat' },
    async () => { started.push('cloud-splat'); await g2.promise; return { success: true }; }
  );

  await new Promise((r) => setTimeout(r, 25));
  assert.equal(started.length, 2);
  assert.ok(started.includes('local-odm'));
  assert.ok(started.includes('cloud-splat'));
  assert.equal(queue.getSnapshot().totalActive, 2);

  g1.resolve();
  g2.resolve();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(queue.getSnapshot().totalActive, 0);
});

test('queue management: delete queued item, reorder with moveUp, cancel running item, and error resilience', async () => {
  const ran = [];
  let cancelCalled = false;
  const queue = createGpuQueue({ dedupWindowMs: 0 });
  const g1 = deferred();

  const j1 = queue.enqueue(
    { type: 'splat', targetUrl: 'http://127.0.0.1:8100', missionUuid: 'm1', label: 'Job 1' },
    async () => { ran.push('j1'); await g1.promise; throw new Error('Simulated crash'); },
    async () => { cancelCalled = true; g1.resolve(); }
  );
  await new Promise((r) => setImmediate(r));

  const j2 = queue.enqueue(
    { type: 'nodeodm', targetUrl: 'http://127.0.0.1:3000', missionUuid: 'm2', label: 'Job 2 (to delete)' },
    async () => { ran.push('j2'); return { success: true }; }
  );
  const j3 = queue.enqueue(
    { type: 'splat', targetUrl: 'http://127.0.0.1:8100', missionUuid: 'm3', label: 'Job 3' },
    async () => { ran.push('j3'); return { success: true }; }
  );
  const j4 = queue.enqueue(
    { type: 'nodeodm', targetUrl: 'http://127.0.0.1:3000', missionUuid: 'm4', label: 'Job 4 (moved up)' },
    async () => { ran.push('j4'); return { success: true }; }
  );

  // Delete Job 2 while queued — must never run
  const delRes = await queue.remove(j2.item.queueId);
  assert.equal(delRes.success, true);
  assert.equal(delRes.wasRunning, false);

  // Move Job 4 ahead of Job 3
  const moveRes = queue.moveUp(j4.item.queueId);
  assert.equal(moveRes.success, true);
  assert.equal(moveRes.moved, true);
  assert.equal(queue.getSnapshot().queued[0].queueId, j4.item.queueId);
  assert.equal(queue.getSnapshot().queued[1].queueId, j3.item.queueId);

  // Cancel running Job 1 -> should invoke cancelFn and advance to Job 4 then Job 3
  const cancelRes = await queue.cancel(j1.item.queueId);
  assert.equal(cancelRes.success, true);
  assert.equal(cancelRes.wasRunning, true);
  assert.equal(cancelCalled, true);

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(ran, ['j1', 'j4', 'j3']);
  assert.equal(queue.getSnapshot().totalActive, 0);
  assert.equal(queue.getSnapshot().totalQueued, 0);
});
