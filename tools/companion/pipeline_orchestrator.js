/**
 * tools/companion/pipeline_orchestrator.js
 * Aalaapi Sky - Unified Sequential Post-Flight 3D Pipeline Orchestrator (Issue #362)
 *
 * Orchestrates a one-click sequential Full 3D Pipeline on top of gpu_queue.js:
 *   Step 1/2: NodeODM Photogrammetry (Orthomosaic + DSM/DTM + Textured .GLB + LAZ)
 *   Step 2/2: 3DGS Splat Training (gsplat CUDA pipeline on the same clean photo set)
 *
 * Strictly executes steps sequentially through gpuQueue so CUDA VRAM never contends
 * on a single GPU, emits unified SSE events (pipeline-progress / pipeline-complete),
 * and forwards individual step SSE events so both deliverables bars auto-populate.
 */

const crypto = require('node:crypto');

const VALID_PIPELINE_STEPS = ['nodeodm', 'splat'];

function makePipelineId() {
  return `pipe_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function normalizeSteps(rawSteps) {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return ['nodeodm', 'splat'];
  }
  const seen = new Set();
  const out = [];
  for (const s of rawSteps) {
    const k = String(s || '').trim().toLowerCase();
    if (VALID_PIPELINE_STEPS.includes(k) && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out.length > 0 ? out : ['nodeodm', 'splat'];
}

function summarizeStepResult(stepKey, result) {
  if (!result || typeof result !== 'object') return null;
  if (stepKey === 'nodeodm') {
    return {
      mode: result.mode || 'live',
      taskUuid: result.taskUuid || result.task?.uuid || null,
      remoteCleaned: Boolean(result.remoteCleaned || result.autoCleaned),
      hasOrtho: Boolean(result.outputs?.orthophoto || result.deliverables?.orthophoto),
      hasDtm: Boolean(result.outputs?.dtm || result.deliverables?.dtm),
      hasDsm: Boolean(result.outputs?.dsm || result.deliverables?.dsm),
      hasGlb: Boolean(result.outputs?.texturedModelGlb || result.deliverables?.texturedModelGlb)
    };
  }
  if (stepKey === 'splat') {
    return {
      taskId: result.manifest?.taskId || result.task?.id || null,
      splatCount: Number(result.manifest?.splatCount || result.task?.splat_count || 0),
      qualityGrade: result.manifest?.quality?.grade || null,
      remoteCleaned: Boolean(result.remoteCleaned || result.manifest?.remoteCleaned),
      viewerEmbedUrl: result.viewerEmbedUrl || null
    };
  }
  return null;
}

function createPipelineOrchestrator(deps = {}) {
  const gpuQueue = deps.gpuQueue;
  const nodeodmClient = deps.nodeodmClient;
  const splatClient = deps.splatClient;
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : null;
  const onComplete = typeof deps.onComplete === 'function' ? deps.onComplete : null;
  const onNodeOdmProgress = typeof deps.onNodeOdmProgress === 'function' ? deps.onNodeOdmProgress : null;
  const onNodeOdmComplete = typeof deps.onNodeOdmComplete === 'function' ? deps.onNodeOdmComplete : null;
  const onSplatProgress = typeof deps.onSplatProgress === 'function' ? deps.onSplatProgress : null;
  const onSplatLog = typeof deps.onSplatLog === 'function' ? deps.onSplatLog : null;
  const onSplatComplete = typeof deps.onSplatComplete === 'function' ? deps.onSplatComplete : null;
  const stopCloudPodFn = typeof deps.stopCloudPodFn === 'function' ? deps.stopCloudPodFn : null;
  const maxRecent = Number.isFinite(deps.maxRecent) ? deps.maxRecent : 10;

  let activePipeline = null;
  const recentPipelines = [];

  function computeOverallProgress(pipe) {
    if (!pipe || !Array.isArray(pipe.enabledSteps) || pipe.enabledSteps.length === 0) return 0;
    let sum = 0;
    for (const key of pipe.enabledSteps) {
      const st = pipe.steps[key];
      if (!st) continue;
      if (st.status === 'completed' || st.status === 'failed' || st.status === 'skipped' || st.status === 'canceled') {
        sum += 100;
      } else {
        sum += Math.max(0, Math.min(100, Number(st.progress) || 0));
      }
    }
    return Math.max(0, Math.min(100, Math.round(sum / pipe.enabledSteps.length)));
  }

  function serializePipeline(pipe) {
    if (!pipe) return null;
    const stepsOut = {};
    for (const key of VALID_PIPELINE_STEPS) {
      const st = pipe.steps[key];
      stepsOut[key] = {
        enabled: Boolean(st?.enabled),
        status: st?.status || 'skipped',
        progress: Number.isFinite(Number(st?.progress)) ? Math.round(Number(st.progress)) : 0,
        stage: st?.stage || '',
        queueId: st?.queueId || null,
        taskId: st?.taskId || null,
        error: st?.error || null,
        remoteCleaned: Boolean(st?.remoteCleaned),
        summary: st?.summary || null
      };
    }
    return {
      pipelineId: pipe.pipelineId,
      missionUuid: pipe.missionUuid,
      missionName: pipe.missionName,
      status: pipe.status,
      enabledSteps: pipe.enabledSteps.slice(),
      stepIndex: pipe.stepIndex,
      totalSteps: pipe.enabledSteps.length,
      currentStep: pipe.currentStep || null,
      overallProgress: computeOverallProgress(pipe),
      stage: pipe.stage || '',
      activeQueueId: pipe.activeQueueId || null,
      continueOnError: Boolean(pipe.continueOnError),
      autoCleanNodeOdm: Boolean(pipe.autoCleanNodeOdm),
      autoCleanSplat: Boolean(pipe.autoCleanSplat),
      autoStopCloudPod: Boolean(pipe.autoStopCloudPod),
      cloudPodStopped: Boolean(pipe.cloudPodStopped),
      cloudPodShutdownResult: pipe.cloudPodShutdownResult || null,
      steps: stepsOut,
      startedAt: pipe.startedAt,
      updatedAt: pipe.updatedAt,
      finishedAt: pipe.finishedAt || null,
      durationMs: pipe.finishedAt
        ? Math.max(0, new Date(pipe.finishedAt).getTime() - new Date(pipe.startedAt).getTime())
        : Math.max(0, Date.now() - new Date(pipe.startedAt).getTime())
    };
  }

  function emitProgress(pipe) {
    if (!pipe) return;
    pipe.updatedAt = new Date().toISOString();
    if (!onProgress) return;
    try {
      onProgress(serializePipeline(pipe));
    } catch (_) {}
  }

  function emitComplete(pipe) {
    if (!pipe) return;
    pipe.finishedAt = pipe.finishedAt || new Date().toISOString();
    pipe.updatedAt = pipe.finishedAt;
    const snap = serializePipeline(pipe);
    recentPipelines.unshift(snap);
    if (recentPipelines.length > maxRecent) {
      recentPipelines.length = maxRecent;
    }
    if (activePipeline && activePipeline.pipelineId === pipe.pipelineId) {
      activePipeline = null;
    }
    if (!onComplete) return;
    try {
      onComplete(snap);
    } catch (_) {}
  }

  function runSingleStep(pipe, stepKey, stepIdx, payload) {
    return new Promise((resolve) => {
      const stepNum = stepIdx + 1;
      const totalSteps = pipe.enabledSteps.length;
      const stepLabel = stepKey === 'nodeodm' ? 'NodeODM' : '3DGS Splat';
      const stepState = pipe.steps[stepKey];

      if (pipe.cancelRequested) {
        stepState.status = 'canceled';
        stepState.stage = 'Canceled before start';
        emitProgress(pipe);
        resolve({ status: 'canceled' });
        return;
      }

      pipe.stepIndex = stepNum;
      pipe.currentStep = stepKey;
      stepState.status = 'queued';
      stepState.progress = 0;
      stepState.stage = `Step ${stepNum}/${totalSteps}: Queuing ${stepLabel}...`;
      pipe.stage = stepState.stage;
      emitProgress(pipe);

      const isOdm = stepKey === 'nodeodm';
      const stepSubPayload = isOdm
        ? Object.assign({}, payload.nodeodm || {})
        : Object.assign({}, payload.splat || {});

      const sharedPhotos = Array.isArray(payload.photos) ? payload.photos : [];
      const targetUrl = isOdm
        ? (stepSubPayload.nodeodmUrl || stepSubPayload.nodeOdmUrl || nodeodmClient?.getNodeOdmConfig?.()?.nodeodmUrl || nodeodmClient?.getNodeOdmConfig?.()?.nodeOdmUrl || 'http://127.0.0.1:3000')
        : (stepSubPayload.splatApiUrl || splatClient?.getSplatConfig?.()?.splatApiUrl || 'http://127.0.0.1:8100');

      const preset = isOdm
        ? (stepSubPayload.preset || 'survey-dsm-dtm')
        : (stepSubPayload.preset || splatClient?.getSplatConfig?.()?.preset || 'balanced');

      let settled = false;
      const finishStep = (outcome) => {
        if (settled) return;
        settled = true;
        pipe.activeQueueId = null;
        resolve(outcome);
      };

      const enq = gpuQueue.enqueue(
        {
          type: stepKey,
          targetUrl,
          missionUuid: pipe.missionUuid,
          label: `Pipeline ${stepNum}/${totalSteps}: ${stepLabel} — ${pipe.missionName}`,
          preset
        },
        async (entry) => {
          stepState.queueId = entry.queueId;
          pipe.activeQueueId = entry.queueId;
          stepState.status = 'running';
          stepState.stage = `Step ${stepNum}/${totalSteps}: Running ${stepLabel}...`;
          pipe.stage = stepState.stage;
          emitProgress(pipe);

          try {
            if (isOdm) {
              const odmTaskPayload = Object.assign(
                {
                  missionUuid: pipe.missionUuid,
                  flightName: pipe.missionName,
                  archivesRootDir: payload.archivesRootDir,
                  hostBase: payload.hostBase,
                  photos: sharedPhotos,
                  autoCleanNodeOdm: pipe.autoCleanNodeOdm
                },
                stepSubPayload,
                {
                  missionUuid: pipe.missionUuid,
                  archivesRootDir: payload.archivesRootDir,
                  hostBase: payload.hostBase
                }
              );
              const result = await nodeodmClient.submitNodeOdmTask(odmTaskPayload, (prog) => {
                const pct = Number.isFinite(Number(prog?.progress)) ? Number(prog.progress) : stepState.progress;
                stepState.progress = Math.max(0, Math.min(100, Math.round(pct)));
                if (prog?.taskUuid || prog?.id) stepState.taskId = String(prog.taskUuid || prog.id);
                const rawStage = String(prog?.stage || 'Processing NodeODM...');
                stepState.stage = rawStage;
                pipe.stage = `Step ${stepNum}/${totalSteps}: NodeODM — ${rawStage}`;
                gpuQueue.updateProgress(entry.queueId, {
                  progress: stepState.progress,
                  stage: rawStage,
                  taskId: stepState.taskId
                });
                if (onNodeOdmProgress) onNodeOdmProgress({ ...prog, queueId: entry.queueId, pipelineId: pipe.pipelineId });
                emitProgress(pipe);
              });

              if (pipe.cancelRequested || result?.canceled) {
                stepState.status = 'canceled';
                stepState.stage = 'Canceled';
                emitProgress(pipe);
                finishStep({ status: 'canceled', result });
                return { success: false, canceled: true };
              }
              if (result && result.success === false) {
                throw new Error(result.error || 'NodeODM step failed');
              }

              stepState.status = 'completed';
              stepState.progress = 100;
              stepState.remoteCleaned = Boolean(result?.remoteCleaned || result?.autoCleaned);
              stepState.summary = summarizeStepResult('nodeodm', result);
              stepState.stage = '✅ NodeODM Ready';
              pipe.stage = `Step ${stepNum}/${totalSteps}: ✅ NodeODM Complete`;
              if (onNodeOdmComplete && result && result.success !== false) {
                onNodeOdmComplete({ ...result, pipelineId: pipe.pipelineId });
              }
              emitProgress(pipe);
              finishStep({ status: 'completed', result });
              return result;
            }

            // Step: 3DGS Splat
            const splatTaskPayload = Object.assign(
              {
                missionUuid: pipe.missionUuid,
                missionName: pipe.missionName,
                archivesRootDir: payload.archivesRootDir,
                hostBase: payload.hostBase,
                photos: sharedPhotos,
                excludeQuarantined: true,
                autoDownloadAssets: true,
                autoCleanSplat: pipe.autoCleanSplat
              },
              stepSubPayload,
              {
                missionUuid: pipe.missionUuid,
                archivesRootDir: payload.archivesRootDir,
                hostBase: payload.hostBase
              }
            );
            const result = await splatClient.submitSplatTask(
              splatTaskPayload,
              (prog) => {
                const pct = Number.isFinite(Number(prog?.progress)) ? Number(prog.progress) : stepState.progress;
                stepState.progress = Math.max(0, Math.min(100, Math.round(pct)));
                if (prog?.taskId) stepState.taskId = String(prog.taskId);
                const rawStage = String(prog?.stage || 'Training 3DGS Splat...');
                stepState.stage = rawStage;
                pipe.stage = `Step ${stepNum}/${totalSteps}: 3DGS Splat — ${rawStage}`;
                gpuQueue.updateProgress(entry.queueId, {
                  progress: stepState.progress,
                  stage: rawStage,
                  taskId: stepState.taskId
                });
                if (onSplatProgress) onSplatProgress({ ...prog, queueId: entry.queueId, pipelineId: pipe.pipelineId });
                emitProgress(pipe);
              },
              (logEntry) => {
                if (onSplatLog) onSplatLog({ ...logEntry, pipelineId: pipe.pipelineId });
              }
            );

            if (pipe.cancelRequested || result?.canceled) {
              stepState.status = 'canceled';
              stepState.stage = 'Canceled';
              emitProgress(pipe);
              finishStep({ status: 'canceled', result });
              return { success: false, canceled: true };
            }
            if (result && result.success === false) {
              throw new Error(result.error || '3DGS Splat step failed');
            }

            stepState.status = 'completed';
            stepState.progress = 100;
            stepState.remoteCleaned = Boolean(result?.remoteCleaned || result?.manifest?.remoteCleaned);
            stepState.summary = summarizeStepResult('splat', result);
            stepState.stage = '✅ 3DGS Splat Ready';
            pipe.stage = `Step ${stepNum}/${totalSteps}: ✅ 3DGS Splat Complete`;
            if (onSplatComplete && result && result.success !== false) {
              onSplatComplete({ ...result, pipelineId: pipe.pipelineId });
            }
            emitProgress(pipe);
            finishStep({ status: 'completed', result });
            return result;
          } catch (err) {
            const errMsg = err?.message || `${stepLabel} failed`;
            if (pipe.cancelRequested) {
              stepState.status = 'canceled';
              stepState.stage = 'Canceled';
              emitProgress(pipe);
              finishStep({ status: 'canceled' });
              return { success: false, canceled: true };
            }
            stepState.status = 'failed';
            stepState.error = errMsg;
            stepState.stage = `❌ ${errMsg}`;
            pipe.stage = `Step ${stepNum}/${totalSteps}: ❌ ${stepLabel} failed (${errMsg})`;
            if (isOdm && onNodeOdmProgress) {
              onNodeOdmProgress({
                status: 'failed',
                queueId: entry.queueId,
                pipelineId: pipe.pipelineId,
                error: errMsg,
                stage: `❌ ${errMsg}`
              });
            } else if (!isOdm && onSplatProgress) {
              onSplatProgress({
                status: 'failed',
                queueId: entry.queueId,
                pipelineId: pipe.pipelineId,
                error: errMsg,
                stage: `❌ ${errMsg}`
              });
            }
            emitProgress(pipe);
            finishStep({ status: 'failed', error: errMsg });
            throw err;
          }
        },
        async (entry) => {
          if (isOdm && typeof nodeodmClient?.cancelNodeOdmTask === 'function') {
            await nodeodmClient.cancelNodeOdmTask(entry.taskId || undefined, { nodeOdmUrl: targetUrl });
          } else if (!isOdm && typeof splatClient?.cancelSplatTask === 'function') {
            await splatClient.cancelSplatTask(entry.taskId || undefined, { splatApiUrl: targetUrl });
          }
          finishStep({ status: 'canceled' });
        }
      );

      stepState.queueId = enq.item?.queueId || null;
      pipe.activeQueueId = stepState.queueId;
      emitProgress(pipe);
    });
  }

  function runPipeline(payload = {}) {
    const missionUuid = String(payload.missionUuid || `mission_${Date.now()}`).trim();
    const missionName = String(payload.missionName || payload.flightName || missionUuid).trim();
    const enabledSteps = normalizeSteps(payload.steps);
    const continueOnError = payload.continueOnError !== false;

    if (activePipeline) {
      if (activePipeline.missionUuid === missionUuid) {
        return {
          success: true,
          deduplicated: true,
          pipeline: serializePipeline(activePipeline)
        };
      }
      return {
        success: false,
        busy: true,
        error: `Another Full 3D Pipeline (${activePipeline.missionName}) is already running. Cancel it or wait for completion.`,
        pipeline: serializePipeline(activePipeline)
      };
    }

    const nowIso = new Date().toISOString();
    const pipe = {
      pipelineId: makePipelineId(),
      missionUuid,
      missionName,
      status: 'running',
      enabledSteps,
      stepIndex: 0,
      currentStep: enabledSteps[0] || null,
      stage: `Initializing Full 3D Pipeline (${enabledSteps.length} steps)...`,
      activeQueueId: null,
      continueOnError,
      autoCleanNodeOdm: Boolean(payload.autoCleanNodeOdm ?? payload.nodeodm?.autoCleanNodeOdm),
      autoCleanSplat: Boolean(payload.autoCleanSplat ?? payload.splat?.autoCleanSplat),
      autoStopCloudPod: Boolean(payload.autoStopCloudPod),
      cloudProfileId: payload.cloudProfileId || null,
      cloudPodStopped: false,
      cloudPodShutdownResult: null,
      cancelRequested: false,
      startedAt: nowIso,
      updatedAt: nowIso,
      finishedAt: null,
      steps: {
        nodeodm: {
          enabled: enabledSteps.includes('nodeodm'),
          status: enabledSteps.includes('nodeodm') ? 'pending' : 'skipped',
          progress: 0,
          stage: enabledSteps.includes('nodeodm') ? 'Waiting...' : 'Skipped',
          queueId: null,
          taskId: null,
          error: null,
          remoteCleaned: false,
          summary: null
        },
        splat: {
          enabled: enabledSteps.includes('splat'),
          status: enabledSteps.includes('splat') ? 'pending' : 'skipped',
          progress: 0,
          stage: enabledSteps.includes('splat') ? 'Waiting for NodeODM...' : 'Skipped',
          queueId: null,
          taskId: null,
          error: null,
          remoteCleaned: false,
          summary: null
        }
      }
    };

    activePipeline = pipe;
    emitProgress(pipe);

    // Kick off sequential step execution asynchronously so runPipeline returns immediately
    setImmediate(async () => {
      let succeededCount = 0;
      let failedCount = 0;

      for (let i = 0; i < pipe.enabledSteps.length; i++) {
        const stepKey = pipe.enabledSteps[i];
        if (pipe.cancelRequested) {
          pipe.steps[stepKey].status = 'canceled';
          pipe.steps[stepKey].stage = 'Canceled';
          continue;
        }
        if (failedCount > 0 && !pipe.continueOnError) {
          pipe.steps[stepKey].status = 'skipped';
          pipe.steps[stepKey].stage = 'Skipped due to earlier step failure';
          emitProgress(pipe);
          continue;
        }

        const outcome = await runSingleStep(pipe, stepKey, i, payload);
        if (outcome.status === 'completed') {
          succeededCount += 1;
        } else if (outcome.status === 'failed') {
          failedCount += 1;
        } else if (outcome.status === 'canceled') {
          pipe.cancelRequested = true;
        }
      }

      if (pipe.cancelRequested) {
        pipe.status = 'canceled';
        pipe.stage = '⏹ Full 3D Pipeline canceled';
      } else if (failedCount === 0 && succeededCount === pipe.enabledSteps.length) {
        pipe.status = 'completed';
        pipe.stage = '✅ Full 3D Pipeline Complete (NodeODM + 3DGS Splat Ready)';
      } else if (succeededCount > 0 && failedCount > 0) {
        pipe.status = 'partial';
        pipe.stage = `⚠️ Full 3D Pipeline finished with partial results (${succeededCount}/${pipe.enabledSteps.length} succeeded)`;
      } else {
        pipe.status = 'failed';
        pipe.stage = '❌ Full 3D Pipeline failed';
      }

      pipe.currentStep = null;
      pipe.activeQueueId = null;

      // Optional Cost Guard: stop ephemeral Cloud GPU pod once local deliverables are cached and queue is empty (Issue #363)
      if (
        pipe.autoStopCloudPod &&
        !pipe.cancelRequested &&
        succeededCount > 0 &&
        stopCloudPodFn
      ) {
        // Yield one tick so gpuQueue.pump()'s finally block clears the just-finished running entry
        await new Promise((r) => setImmediate(r));
        const qSnap = typeof gpuQueue?.getSnapshot === 'function' ? gpuQueue.getSnapshot() : { totalActive: 0, totalQueued: 0 };
        if ((qSnap.totalActive || 0) === 0 && (qSnap.totalQueued || 0) === 0) {
          try {
            const stopRes = await stopCloudPodFn(pipe.cloudProfileId || null, { reason: 'pipeline_complete_cost_guard' });
            pipe.cloudPodShutdownResult = stopRes || null;
            pipe.cloudPodStopped = Boolean(stopRes && stopRes.success);
            if (pipe.cloudPodStopped) {
              pipe.stage = `${pipe.stage} · 🛑 Cloud GPU Pod Stopped`;
            }
          } catch (stopErr) {
            pipe.cloudPodShutdownResult = { success: false, error: stopErr?.message || String(stopErr) };
          }
        }
      }

      emitProgress(pipe);
      emitComplete(pipe);
    });

    return {
      success: true,
      deduplicated: false,
      pipeline: serializePipeline(pipe)
    };
  }

  async function cancelPipeline(pipelineId = null) {
    if (!activePipeline) {
      return { success: false, error: 'No active Full 3D Pipeline to cancel' };
    }
    if (pipelineId && activePipeline.pipelineId !== pipelineId) {
      return { success: false, error: `Pipeline ${pipelineId} is not active` };
    }
    activePipeline.cancelRequested = true;
    activePipeline.stage = 'Canceling Full 3D Pipeline...';
    for (const key of activePipeline.enabledSteps) {
      if (activePipeline.steps[key].status === 'pending') {
        activePipeline.steps[key].status = 'canceled';
        activePipeline.steps[key].stage = 'Canceled';
      }
    }
    emitProgress(activePipeline);

    const queueIdToCancel = activePipeline.activeQueueId;
    if (queueIdToCancel && gpuQueue && typeof gpuQueue.cancel === 'function') {
      try {
        await gpuQueue.cancel(queueIdToCancel);
      } catch (_) {}
    }

    return {
      success: true,
      pipeline: serializePipeline(activePipeline)
    };
  }

  function getStatus(filter = {}) {
    const activeSnap = serializePipeline(activePipeline);
    let matched = activeSnap;
    if (filter.pipelineId) {
      if (activeSnap && activeSnap.pipelineId === filter.pipelineId) {
        matched = activeSnap;
      } else {
        matched = recentPipelines.find((p) => p.pipelineId === filter.pipelineId) || null;
      }
    } else if (filter.missionUuid) {
      if (activeSnap && activeSnap.missionUuid === filter.missionUuid) {
        matched = activeSnap;
      } else {
        matched = recentPipelines.find((p) => p.missionUuid === filter.missionUuid) || null;
      }
    }
    return {
      active: activeSnap,
      pipeline: matched,
      recent: recentPipelines.slice(0, maxRecent)
    };
  }

  return {
    runPipeline,
    cancelPipeline,
    getStatus
  };
}

module.exports = {
  VALID_PIPELINE_STEPS,
  createPipelineOrchestrator
};
