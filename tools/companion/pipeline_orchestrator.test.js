/**
 * tools/companion/pipeline_orchestrator.test.js
 * Unit tests for the Unified Sequential Post-Flight 3D Pipeline Orchestrator (Issue #362)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGpuQueue } = require('./gpu_queue.js');
const { createPipelineOrchestrator } = require('./pipeline_orchestrator.js');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

test('pipeline_orchestrator executes NodeODM then 3DGS Splat strictly sequentially with unified SSE progress', async () => {
  const gpuQueue = createGpuQueue({ dedupWindowMs: 0 });
  const activeSteps = [];
  const timeline = [];
  const progressEvents = [];
  const completedPayloads = [];
  let odmCompleted = false;
  let splatCompleted = false;

  const mockNodeOdm = {
    getNodeOdmConfig: () => ({ nodeodmUrl: 'http://127.0.0.1:3000' }),
    submitNodeOdmTask: async (payload, onProgress) => {
      assert.equal(activeSteps.length, 0, 'NodeODM must not overlap with another GPU step');
      activeSteps.push('nodeodm');
      timeline.push('nodeodm:start');
      onProgress({ progress: 40, stage: 'Running OpenSfM', taskUuid: 'odm-1' });
      await sleep(25);
      onProgress({ progress: 100, stage: 'Done', taskUuid: 'odm-1' });
      timeline.push('nodeodm:end');
      activeSteps.pop();
      return { success: true, mode: 'live', taskUuid: 'odm-1', remoteCleaned: Boolean(payload.autoCleanNodeOdm) };
    },
    cancelNodeOdmTask: async () => ({ success: true })
  };

  const mockSplat = {
    getSplatConfig: () => ({ splatApiUrl: 'http://127.0.0.1:8100', preset: 'balanced' }),
    submitSplatTask: async (payload, onProgress, onLog) => {
      assert.equal(activeSteps.length, 0, '3DGS Splat must not start until NodeODM releases the GPU');
      activeSteps.push('splat');
      timeline.push('splat:start');
      onLog({ message: '[Worker] Starting gsplat training...' });
      onProgress({ progress: 50, stage: 'Training 7500/15000', taskId: 'splat-1' });
      await sleep(25);
      onProgress({ progress: 100, stage: 'Exporting', taskId: 'splat-1' });
      timeline.push('splat:end');
      activeSteps.pop();
      return {
        success: true,
        remoteCleaned: Boolean(payload.autoCleanSplat),
        manifest: { taskId: 'splat-1', splatCount: 250000, quality: { grade: 'good' }, remoteCleaned: Boolean(payload.autoCleanSplat) }
      };
    },
    cancelSplatTask: async () => ({ success: true })
  };

  let resolveDone;
  const donePromise = new Promise((r) => { resolveDone = r; });

  const orchestrator = createPipelineOrchestrator({
    gpuQueue,
    nodeodmClient: mockNodeOdm,
    splatClient: mockSplat,
    onProgress: (snap) => progressEvents.push(snap),
    onComplete: (snap) => {
      completedPayloads.push(snap);
      resolveDone(snap);
    },
    onNodeOdmComplete: () => { odmCompleted = true; },
    onSplatComplete: () => { splatCompleted = true; }
  });

  const start = orchestrator.runPipeline({
    missionUuid: 'mission_pipe_1',
    missionName: 'Test Field Mission',
    autoCleanNodeOdm: true,
    autoCleanSplat: true,
    photos: [{ filename: 'DJI_0001.JPG' }, { filename: 'DJI_0002.JPG' }, { filename: 'DJI_0003.JPG' }]
  });

  assert.equal(start.success, true);
  assert.equal(start.deduplicated, false);
  assert.ok(start.pipeline.pipelineId.startsWith('pipe_'));

  // Duplicate trigger for same mission must deduplicate
  const dup = orchestrator.runPipeline({ missionUuid: 'mission_pipe_1' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.pipeline.pipelineId, start.pipeline.pipelineId);

  const finalSnap = await donePromise;
  assert.deepEqual(timeline, ['nodeodm:start', 'nodeodm:end', 'splat:start', 'splat:end']);
  assert.equal(finalSnap.status, 'completed');
  assert.equal(finalSnap.overallProgress, 100);
  assert.equal(finalSnap.steps.nodeodm.status, 'completed');
  assert.equal(finalSnap.steps.nodeodm.remoteCleaned, true);
  assert.equal(finalSnap.steps.splat.status, 'completed');
  assert.equal(finalSnap.steps.splat.remoteCleaned, true);
  assert.equal(odmCompleted, true);
  assert.equal(splatCompleted, true);
  assert.ok(progressEvents.some((e) => e.currentStep === 'nodeodm' && e.overallProgress >= 20 && e.overallProgress < 50));
  assert.ok(progressEvents.some((e) => e.currentStep === 'splat' && e.overallProgress >= 75));
  assert.equal(completedPayloads.length, 1);
  assert.equal(orchestrator.getStatus().active, null);
  assert.equal(orchestrator.getStatus({ pipelineId: start.pipeline.pipelineId }).pipeline.status, 'completed');
});

test('pipeline_orchestrator cancelPipeline stops Step 1 and never starts Step 2', async () => {
  const gpuQueue = createGpuQueue({ dedupWindowMs: 0 });
  let odmCanceled = false;
  let splatStarted = false;

  const mockNodeOdm = {
    getNodeOdmConfig: () => ({ nodeodmUrl: 'http://127.0.0.1:3000' }),
    submitNodeOdmTask: async () => {
      await sleep(200);
      return { success: true };
    },
    cancelNodeOdmTask: async () => {
      odmCanceled = true;
      return { success: true };
    }
  };

  const mockSplat = {
    getSplatConfig: () => ({ splatApiUrl: 'http://127.0.0.1:8100' }),
    submitSplatTask: async () => {
      splatStarted = true;
      return { success: true };
    },
    cancelSplatTask: async () => ({ success: true })
  };

  let resolveDone;
  const donePromise = new Promise((r) => { resolveDone = r; });

  const orchestrator = createPipelineOrchestrator({
    gpuQueue,
    nodeodmClient: mockNodeOdm,
    splatClient: mockSplat,
    onComplete: (snap) => resolveDone(snap)
  });

  const start = orchestrator.runPipeline({ missionUuid: 'mission_cancel_test' });
  await sleep(30);

  const cancelRes = await orchestrator.cancelPipeline(start.pipeline.pipelineId);
  assert.equal(cancelRes.success, true);

  const finalSnap = await donePromise;
  assert.equal(odmCanceled, true, 'Active NodeODM step must receive cancel signal');
  assert.equal(splatStarted, false, '3DGS Splat must never start after pipeline cancel');
  assert.equal(finalSnap.status, 'canceled');
  assert.equal(finalSnap.steps.splat.status, 'canceled');
});

test('pipeline_orchestrator supports continueOnError (partial) and fail-fast (failed) modes', async () => {
  const gpuQueue = createGpuQueue({ dedupWindowMs: 0 });

  const failingOdm = {
    getNodeOdmConfig: () => ({ nodeodmUrl: 'http://127.0.0.1:3000' }),
    submitNodeOdmTask: async () => { throw new Error('NodeODM offline'); },
    cancelNodeOdmTask: async () => ({ success: true })
  };
  const passingSplat = {
    getSplatConfig: () => ({ splatApiUrl: 'http://127.0.0.1:8100' }),
    submitSplatTask: async () => ({ success: true, manifest: { taskId: 's-ok', splatCount: 90000 } }),
    cancelSplatTask: async () => ({ success: true })
  };

  // Mode A: continueOnError = true (default) => partial completion
  let resolveA;
  const doneA = new Promise((r) => { resolveA = r; });
  const orchA = createPipelineOrchestrator({
    gpuQueue,
    nodeodmClient: failingOdm,
    splatClient: passingSplat,
    onComplete: (snap) => resolveA(snap)
  });
  orchA.runPipeline({ missionUuid: 'mission_partial', continueOnError: true });
  const snapA = await doneA;
  assert.equal(snapA.status, 'partial');
  assert.equal(snapA.steps.nodeodm.status, 'failed');
  assert.equal(snapA.steps.splat.status, 'completed');

  // Mode B: continueOnError = false => fail-fast skips Step 2
  let resolveB;
  const doneB = new Promise((r) => { resolveB = r; });
  const orchB = createPipelineOrchestrator({
    gpuQueue,
    nodeodmClient: failingOdm,
    splatClient: passingSplat,
    onComplete: (snap) => resolveB(snap)
  });
  orchB.runPipeline({ missionUuid: 'mission_failfast', continueOnError: false });
  const snapB = await doneB;
  assert.equal(snapB.status, 'failed');
  assert.equal(snapB.steps.nodeodm.status, 'failed');
  assert.equal(snapB.steps.splat.status, 'skipped');
});

test('pipeline_orchestrator invokes Cost Guard stopCloudPodFn when autoStopCloudPod is enabled (Issue #363)', async () => {
  const gpuQueue = createGpuQueue({ dedupWindowMs: 0 });
  const stoppedCalls = [];

  const mockSplat = {
    getSplatConfig: () => ({ splatApiUrl: 'https://rpod99-8100.proxy.runpod.net', preset: 'fast' }),
    submitSplatTask: async () => ({ success: true, manifest: { taskId: 's-cloud-1', splatCount: 120000 } }),
    cancelSplatTask: async () => ({ success: true })
  };

  let resolveDone;
  const donePromise = new Promise((r) => { resolveDone = r; });

  const orch = createPipelineOrchestrator({
    gpuQueue,
    splatClient: mockSplat,
    stopCloudPodFn: async (profileId, opts) => {
      stoppedCalls.push({ profileId, opts });
      return { success: true, provider: 'runpod', podId: 'rpod99' };
    },
    onComplete: (snap) => resolveDone(snap)
  });

  orch.runPipeline({
    missionUuid: 'mission_cloud_stop',
    steps: ['splat'],
    autoStopCloudPod: true,
    cloudProfileId: 'cloud-runpod'
  });

  const snap = await donePromise;
  assert.equal(snap.status, 'completed');
  assert.equal(snap.cloudPodStopped, true);
  assert.equal(stoppedCalls.length, 1);
  assert.equal(stoppedCalls[0].profileId, 'cloud-runpod');
});
