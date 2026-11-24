/** Whole-live resumable orchestrator: transcribe -> discover -> parallel per-product analyze & immediate compose. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.mjs';
import { HttpError, json, readJson } from './http.mjs';
import { readProductAnalysis } from './product-analysis.mjs';

const PROGRESS_FILE = '.film/whole-live-progress.json';

async function readProgress(root) {
  try {
    const raw = JSON.parse(await readFile(join(root, PROGRESS_FILE), 'utf8'));
    if (raw?.version === 1) return raw;
  } catch (error) {
    if (error.code !== 'ENOENT') return null;
  }
  return null;
}

async function writeProgress(root, state) {
  const path = join(root, PROGRESS_FILE);
  await mkdir(join(root, '.film'), { recursive: true });
  await writeAtomic(path, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`);
}

export function createWholeLivePipeline({ productWorkflow, liveAnalysis, discovery, structurePlans, authorizeTask = async () => {} } = {}) {
  const activeRuns = new Map();
  const startingRuns = new Map();
  const pauseRequests = new Set();
  const stateLocks = new Map();

  const updateProgress = async (root, mutator) => {
    const prev = stateLocks.get(root) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      const current = (await readProgress(root)) ?? { version: 1, id: randomUUID(), status: 'idle', sources: {}, products: {} };
      await mutator(current);
      await writeProgress(root, current);
      return current;
    });
    stateLocks.set(root, next);
    return next.finally(() => { if (stateLocks.get(root) === next) stateLocks.delete(root); });
  };

  async function status(root) {
    const saved = await readProgress(root);
    const active = activeRuns.has(root);
    const pauseRequested = Boolean(saved?.pauseRequested || pauseRequests.has(root));
    if (!saved) return { status: 'idle', active: false, pauseRequested, sources: {}, products: {} };
    if (saved.status === 'running' && !active) {
      return { ...saved, status: 'interrupted', active: false, pauseRequested: false, resumable: true };
    }
    return { ...saved, active, ...(active ? { pauseRequested } : {}) };
  }

  async function pause(root) {
    if (!activeRuns.has(root) && !startingRuns.has(root)) return status(root);
    pauseRequests.add(root);
    await updateProgress(root, s => {
      if (s.status === 'running') s.pauseRequested = true;
    }).catch(() => {});
    return status(root);
  }

  async function runSourcePrepare(root, sourceId, { retryAcknowledged = false } = {}) {
    if (pauseRequests.has(root)) return false;
    const wf = await productWorkflow.status(root, sourceId);
    if (wf.transcription.status !== 'complete') {
      if (pauseRequests.has(root)) return false;
      await updateProgress(root, s => {
        s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), transcribe: 'running' };
      });
      try {
        const plan = await productWorkflow.plan(root, { sourceId, action: 'transcription', ...(wf.transcription.status === 'failed' ? { retry: true } : {}) });
        if (!plan.enabled) throw new HttpError(403, plan.error || '转写服务未配置');
        if (plan.retryRequired === true && retryAcknowledged !== true) {
          throw new HttpError(409, '转写任务状态不明确，需人工确认重试，未自动重发');
        }
        if (pauseRequests.has(root)) return false;
        await productWorkflow.execute(root, { confirmed: true, plan, retryAcknowledged: retryAcknowledged === true });
        await productWorkflow.wait(root, sourceId);
        const after = await productWorkflow.status(root, sourceId);
        if (after.transcription.status !== 'complete') throw new Error(after.transcription.error || '转写未完成');
        await updateProgress(root, s => { s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), transcribe: 'complete' }; });
      } catch (error) {
        await updateProgress(root, s => {
          s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), transcribe: error?.status === 409 ? 'retry_required' : 'failed', error: error.message };
        });
        throw error;
      }
    } else {
      await updateProgress(root, s => { s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), transcribe: 'complete' }; });
    }

    if (pauseRequests.has(root)) return false;
    const afterTranscribe = await productWorkflow.status(root, sourceId);
    if (!afterTranscribe.discoveryReady) {
      if (pauseRequests.has(root)) return false;
      await updateProgress(root, s => { s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), discover: 'running' }; });
      try {
        const dView = await discovery.view(root, sourceId);
        if (dView.status !== 'complete' || dView.stale) {
          const plan = await productWorkflow.plan(root, { sourceId, action: 'discovery', ...(dView.canRetry ? { retry: true } : {}) });
          if (!plan.enabled) throw new HttpError(403, plan.error || '拆品服务未配置');
          if (plan.retryRequired === true && retryAcknowledged !== true) {
            throw new HttpError(409, '拆品任务状态不明确，需人工确认重试，未自动重发');
          }
          if (pauseRequests.has(root)) return false;
          await productWorkflow.execute(root, { confirmed: true, plan, retryAcknowledged: retryAcknowledged === true });
          await productWorkflow.wait(root, sourceId);
        }
        const latestDiscovery = await discovery.view(root, sourceId);
        if (latestDiscovery.status !== 'complete') throw new Error(latestDiscovery.error || '拆品未完成');
        const { analysis } = await readProductAnalysis(root);
        if (!analysis.intervals.some(i => i.sourceId === sourceId) && latestDiscovery.proposal) {
          await discovery.apply(root, { sourceId, runId: latestDiscovery.runId, expected: analysis, replaceReviewed: true });
        }
        await updateProgress(root, s => { s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), discover: 'complete' }; });
      } catch (error) {
        await updateProgress(root, s => {
          s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), discover: error?.status === 409 ? 'retry_required' : 'failed', error: error.message };
        });
        throw error;
      }
    } else {
      await updateProgress(root, s => { s.sources[sourceId] = { ...(s.sources[sourceId] ?? {}), discover: 'complete' }; });
    }
    return true;
  }

  async function processProduct(root, product, intervals, { retryAcknowledged = false } = {}) {
    if (pauseRequests.has(root)) return;
    const sourceId = intervals[0].sourceId;
    const intervalIds = intervals.map(i => i.id);
    await updateProgress(root, s => {
      s.products[product.id] = {
        productId: product.id, name: product.name, sourceId, intervalIds,
        analyze: { status: 'running', completedIntervals: [], failedIntervals: {} },
        compose: s.products[product.id]?.compose ?? { status: 'idle', planCount: 0 },
      };
    });
    const completedIntervals = [];
    const failedIntervals = {};
    let analyzeRetryRequired = false;
    let pausedEarly = false;
    for (const interval of intervals) {
      if (pauseRequests.has(root)) { pausedEarly = true; break; }
      try {
        const live = await liveAnalysis.view(root, sourceId, interval.id, product.id);
        if (live.analysis.status === 'complete' && live.analysis.stale === false) {
          completedIntervals.push(interval.id);
          continue;
        }
        const plan = await productWorkflow.plan(root, {
          sourceId, action: 'analysis', productId: product.id, intervalId: interval.id,
          ...(live.analysis.status === 'failed' ? { retry: true } : {}),
        });
        if (!plan.enabled) throw new HttpError(403, plan.error || '话术分析服务不可用');
        if (plan.retryRequired === true && retryAcknowledged !== true) {
          analyzeRetryRequired = true;
          throw new HttpError(409, '话术分析任务状态不明确，需人工确认重试，未自动重发');
        }
        if (pauseRequests.has(root)) { pausedEarly = true; break; }
        await productWorkflow.execute(root, { confirmed: true, plan, retryAcknowledged: retryAcknowledged === true });
        await productWorkflow.wait(root, sourceId, product.id, interval.id);
        const after = await liveAnalysis.view(root, sourceId, interval.id, product.id);
        if (after.analysis.status !== 'complete') throw new Error(after.analysis.error || '话术分析未完成');
        completedIntervals.push(interval.id);
      } catch (error) {
        failedIntervals[interval.id] = error.message;
      }
      await updateProgress(root, s => {
        s.products[product.id].analyze = {
          status: completedIntervals.length === intervals.length ? 'complete' : (Object.keys(failedIntervals).length && !completedIntervals.length ? (analyzeRetryRequired ? 'retry_required' : 'failed') : 'running'),
          completedIntervals: [...completedIntervals],
          failedIntervals: { ...failedIntervals },
        };
      });
    }
    const analyzeStatus = pausedEarly && completedIntervals.length < intervals.length ? 'paused'
      : completedIntervals.length === intervals.length ? 'complete'
      : (completedIntervals.length > 0 ? 'partial' : (analyzeRetryRequired ? 'retry_required' : 'failed'));
    await updateProgress(root, s => {
      s.products[product.id].analyze = { status: analyzeStatus, completedIntervals, failedIntervals };
    });
    if (pausedEarly || pauseRequests.has(root)) {
      if (!completedIntervals.length) {
        await updateProgress(root, s => {
          s.products[product.id].compose = { status: 'paused', planCount: s.products[product.id].compose?.planCount ?? 0 };
        });
      }
      return;
    }
    if (!completedIntervals.length) {
      await updateProgress(root, s => {
        s.products[product.id].compose = { status: 'skipped', planCount: 0, error: analyzeRetryRequired ? '话术分析需人工确认重试' : '没有已完成的话术分析区间' };
      });
      return;
    }

    // Immediately compose this product while other products may still be analyzing.
    await updateProgress(root, s => {
      s.products[product.id].compose = { ...(s.products[product.id].compose ?? {}), status: 'running' };
    });
    const composeReq = intervals.length > 1
      ? { sourceId, productId: product.id, intervalId: '__all__', includeAllIntervals: true }
      : { sourceId, productId: product.id, intervalId: intervals[0].id };
    try {
      let current = await structurePlans.status(root, composeReq);
      if (current.status === 'failed' && current.recoverable) {
        current = await structurePlans.recover(root, { ...composeReq, taskKey: current.taskKey });
      }
      if (pauseRequests.has(root)) {
        await updateProgress(root, s => {
          s.products[product.id].compose = { status: current.plans?.length ? 'complete' : 'paused', planCount: current.plans?.length ?? 0 };
        });
        return;
      }
      if (current.status === 'failed' && current.retryable && current.confirmation?.enabled) {
        if (retryAcknowledged !== true) {
          await updateProgress(root, s => {
            s.products[product.id].compose = { status: 'retry_required', planCount: current.plans?.length ?? 0, error: '上次拼结构结果或费用状态不明确，需人工确认重试，未自动重发' };
          });
          return;
        }
        current = await structurePlans.retry(root, { ...composeReq, taskKey: current.taskKey, confirmed: true, confirmationId: current.confirmation.id });
        await structurePlans.wait();
        current = await structurePlans.status(root, composeReq);
      }
      if (current.confirmation?.enabled && !(current.status === 'complete' && (current.plans?.length ?? 0) > 0 && current.complete)) {
        if (current.confirmation.retry === true && retryAcknowledged !== true) {
          await updateProgress(root, s => {
            s.products[product.id].compose = { status: 'retry_required', planCount: current.plans?.length ?? 0, error: '上次拼结构结果或费用状态不明确，需人工确认重试，未自动重发' };
          });
          return;
        }
        if (pauseRequests.has(root)) {
          await updateProgress(root, s => {
            s.products[product.id].compose = { status: current.plans?.length ? 'complete' : 'paused', planCount: current.plans?.length ?? 0 };
          });
          return;
        }
        const gen = await structurePlans.generate(root, { ...composeReq, rulesVersion: current.version, taskKey: current.taskKey, confirmed: true, confirmationId: current.confirmation.id });
        if (gen.status === 'running') {
          await structurePlans.wait();
          current = await structurePlans.status(root, composeReq);
        } else {
          current = gen;
        }
      }
      await updateProgress(root, s => {
        s.products[product.id].compose = {
          status: current.status === 'complete' || (current.plans?.length ?? 0) > 0 ? 'complete' : 'failed',
          planCount: current.plans?.length ?? 0,
          ...(current.status !== 'complete' && current.issues?.length ? { error: current.issues[0].message } : {}),
        };
      });
    } catch (error) {
      await updateProgress(root, s => {
        s.products[product.id].compose = { status: 'failed', planCount: 0, error: error.message };
      });
    }
  }

  function start(root, { confirmed = false, retryAcknowledged = false, maxConcurrency = 3, sourceIds } = {}) {
    if (confirmed !== true) return Promise.reject(new HttpError(400, '请先确认整场分析请求'));
    if (activeRuns.has(root)) return status(root);
    const existingStart = startingRuns.get(root);
    if (existingStart) return existingStart;
    pauseRequests.delete(root);

    const boot = (async () => {
      if (activeRuns.has(root)) return status(root);
      await authorizeTask();
      const { analysis } = await readProductAnalysis(root);
      const targetSources = analysis.sources.filter(s => !sourceIds?.length || sourceIds.includes(s.id));
      if (!targetSources.length) throw new HttpError(400, '工程中没有可分析的视频来源');

      const runId = randomUUID();
      await updateProgress(root, s => {
        s.id = runId;
        s.status = 'running';
        delete s.error;
        delete s.pauseRequested;
        delete s.resumable;
        s.startedAt = s.startedAt ?? new Date().toISOString();
        delete s.finishedAt;
        s.sources ??= {};
        s.products ??= {};
      });

      const job = (async () => {
        try {
          for (const source of targetSources) {
            if (pauseRequests.has(root)) break;
            const prepared = await runSourcePrepare(root, source.id, { retryAcknowledged });
            if (!prepared) break;
          }
          if (!pauseRequests.has(root)) {
            const latest = (await readProductAnalysis(root)).analysis;
            const productsBySource = [];
            for (const source of targetSources) {
              const visibleProducts = latest.products.filter(p => !p.sharedLayoutHidden && !p.joinedInto && p.sourceIds.includes(source.id));
              for (const product of visibleProducts) {
                const intervals = latest.intervals
                  .filter(i => i.sourceId === source.id && i.productId === product.id && !i.sharedLayoutHidden && !i.joinedScopeIds?.length)
                  .sort((a, b) => a.startMs - b.startMs);
                if (intervals.length) productsBySource.push({ product, intervals });
              }
            }
            // Prioritize products without a first plan yet.
            const saved = await readProgress(root);
            productsBySource.sort((a, b) => {
              const aPlans = saved?.products?.[a.product.id]?.compose?.planCount ?? 0;
              const bPlans = saved?.products?.[b.product.id]?.compose?.planCount ?? 0;
              return (aPlans > 0 ? 1 : 0) - (bPlans > 0 ? 1 : 0);
            });
            const concurrency = Math.max(1, Math.min(8, Number(maxConcurrency) || 3));
            let cursor = 0;
            const worker = async () => {
              while (cursor < productsBySource.length) {
                if (pauseRequests.has(root)) return;
                const next = productsBySource[cursor++];
                if (next) await processProduct(root, next.product, next.intervals, { retryAcknowledged });
              }
            };
            await Promise.all(Array.from({ length: Math.min(concurrency, productsBySource.length) }, () => worker()));
          }
          const wasPaused = pauseRequests.has(root);
          pauseRequests.delete(root);
          await updateProgress(root, s => {
            delete s.pauseRequested;
            if (wasPaused) {
              s.status = 'paused';
              s.resumable = true;
              s.finishedAt = new Date().toISOString();
              return;
            }
            const productEntries = Object.values(s.products ?? {});
            const anySuccess = productEntries.some(p => p.compose?.status === 'complete' || p.analyze?.status === 'complete');
            const anyIncomplete = productEntries.some(p => p.analyze?.status !== 'complete' || (p.compose?.status && p.compose.status !== 'complete'));
            s.status = anyIncomplete ? (anySuccess ? 'partial' : 'failed') : 'complete';
            s.finishedAt = new Date().toISOString();
          });
        } catch (error) {
          pauseRequests.delete(root);
          await updateProgress(root, s => {
            delete s.pauseRequested;
            s.status = 'failed';
            s.error = error.message;
            s.finishedAt = new Date().toISOString();
          });
        } finally {
          activeRuns.delete(root);
        }
      })();

      activeRuns.set(root, job);
      void job.catch(() => {});
      return status(root);
    })().finally(() => {
      if (startingRuns.get(root) === boot) startingRuns.delete(root);
    });

    startingRuns.set(root, boot);
    return boot;
  }

  const route = async (req, res, root, rest) => {
    if (rest === 'whole-live/status' && req.method === 'GET') {
      json(res, 200, await status(root));
      return true;
    }
    if (rest === 'whole-live/start' && req.method === 'POST') {
      const body = await readJson(req);
      json(res, 200, await start(root, body));
      return true;
    }
    if (rest === 'whole-live/pause' && req.method === 'POST') {
      json(res, 200, await pause(root));
      return true;
    }
    return false;
  };

  return Object.assign(route, {
    start,
    pause,
    status,
    busy: root => activeRuns.has(root),
    wait: async root => { await activeRuns.get(root); },
  });
}
