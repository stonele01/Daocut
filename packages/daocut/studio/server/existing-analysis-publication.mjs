/** Existing AI artifacts only. No provider, task-start or generic workflow executor is available here. */
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { HttpError } from './http.mjs';
import { readProductAnalysis } from './product-analysis.mjs';
import { hasSavedProductResult } from './product-preparation.mjs';
import { productSourcePath, readProductTranscript } from './product-transcription.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { structureTranscriptHash } from './live-analysis.mjs';
import { restoreSharedCompositionScopes } from './shared-composition-scopes.mjs';
import { readExistingTranscriptArtifact, readHistoricalTranscriptInput, extractOriginalTranscriptScope } from './existing-transcript-artifact.mjs';
import { adoptScopedLiveCache, buildScopedLiveCache, isScopedLiveCacheExpansion, readScopedLiveCache, validateScopedLiveCache } from './scoped-live-cache.mjs';
const scopedKind = 'scoped-live-cache-v1';
const expansionKind = 'scoped-live-cache-expansion-v1';
const revisionKind = 'scoped-live-cache-revision-v1';
const scopedRows = (history, kind) => history.results.filter(row => row.catalog?.action === 'structure-plans' && row.catalog.scope === null && row.catalog.provenance?.kind === kind);
const hashId = id => createHash('sha256').update(id).digest('hex');
const read = async path => { try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw new HttpError(409, '已有分析文件无法完整读取，没有重新分析'); } };
const noCache = () => new HttpError(409, '没有可发布的完整原始 AI 结果，没有重新分析');
const pick = (value, keys) => Object.fromEntries(keys.filter(k => value?.[k] !== undefined).map(k => [k, value[k]]));
const receipt = value => value ? pick(value, ['provider', 'model', 'requestId', 'httpStatus', 'status']) : undefined;
const details = value => pick(value, ['subtypes', 'reason', 'evidence', 'context', 'repetition', 'review']);
const evidence = values => (values ?? []).map(v => typeof v === 'string' ? v : pick(v, ['cue', 'text', 'startMs', 'endMs']));
function originalProposal(value) {
  const range = item => ({ ...pick(item, ['id', 'sourceId', 'productId', 'startMs', 'endMs', 'firstCue', 'lastCue', 'windowIndices', 'reason', 'review', 'origin', 'discoveryRunId', 'kind']), evidence: evidence(item.evidence) });
  return { ...pick(value, ['runId', 'sourceId', 'version', 'issues', 'windows']),
    products: value.products.map(p => ({ ...pick(p, ['id', 'key', 'name', 'variant', 'sourceIds', 'identityUncertain', 'review', 'origin', 'discoveryRunId']), evidence: evidence(p.evidence), aliases: (p.aliases ?? []).map(a => ({ ...pick(a, ['name', 'reason']), evidence: evidence(a.evidence) })), mergeEvidence: (p.mergeEvidence ?? []).map(a => ({ reason: a.reason, evidence: evidence(a.evidence) })) })),
    intervals: value.intervals.map(range), unassigned: (value.unassigned ?? []).map(range) };
}
const bounds = value => ({ startMs: value.startMs, endMs: value.endMs });
async function inputProvenance(root, source, saved, scope) {
  const output = { inputHashKind: 'whole-transcript-with-words-v1', inputStatus: 'historical-unverified' };
  try {
    const transcript = await readProductTranscript(root, source);
    if (!saved.transcriptHash || structureTranscriptHash(transcript) !== saved.transcriptHash) return output;
    const selected = await readHistoricalTranscriptInput(root, source, scope);
    Object.assign(output, { inputStatus: 'verified-local-snapshot', scopeInputHash: selected.hash, scopeInputOrigin: selected.origin });
    try { const raw = await readExistingTranscriptArtifact(root, source), original = extractOriginalTranscriptScope(raw.payload, scope); output.originalAsrMatch = original.hash === selected.hash; } catch { output.originalAsrMatch = null; }
  } catch { /* A historical result remains viewable without claiming its old input can be reconstructed. */ }
  return output;
}
export function createExistingAnalysisPublication({ sharedAnalysis: shared, liveAnalysis, discovery, importNormal, probeSource } = {}) {
  const scopedPublications = new Map();
  async function sourceFor(root, id) { const { analysis } = await readProductAnalysis(root), source = analysis.sources.find(s => s.id === id); if (!source) throw new HttpError(404, '来源不存在'); return { source, analysis }; }
  const completedCount = (catalog, payload) => catalog?.provenance?.kind !== 'shared-workflow-v1' ? catalog?.count : Number.isSafeInteger(payload.count) && payload.count >= 0 ? payload.count : payload.cues?.length ?? payload.candidates?.length ?? payload.segments?.reduce((n, part) => n + (part.cues?.length ?? 0), 0) ?? 0;
  async function artifacts(root, source, warnings = []) {
    const results = [];
    const live = await read(join(root, '.film/live-analysis', `${hashId(source.id)}.json`));
    for (const [runId, attempt] of Object.entries(live?.attempts ?? {})) {
      const saved = [...Object.values(live.analyses ?? {}), ...Object.values(live.results ?? {})].find(s => s.attemptId === runId && s.status === 'complete');
      if (!saved || attempt.status !== 'complete' || !attempt.windows?.length || attempt.windows.some(w => w.status !== 'complete' || !Array.isArray(w.output?.candidates))) continue;
      const candidates = [], seen = new Set();
      for (const w of attempt.windows) for (const c of w.output.candidates) {
        if (!Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.startMs < saved.rangeStartMs || c.endMs > saved.rangeEndMs || c.endMs <= c.startMs || typeof c.text !== 'string' || !Array.isArray(c.tags)) throw noCache();
        const item = { startMs: c.startMs, endMs: c.endMs, text: c.text, tags: c.tags, details: details(c.details ?? {}), cueRange: c.cueRange }, key = sharedHash([item.cueRange ?? bounds(item), [...item.tags].sort()]);
        if (!seen.has(key)) { seen.add(key); candidates.push(item); }
      }
      const scope = { startMs: saved.rangeStartMs, endMs: saved.rangeEndMs };
      const provenance = { kind: 'historical-ai-output', rangeOrigin: 'original-analysis-input', model: receipt(attempt.windows.find(w => w.receipt)?.receipt)?.model ?? null, inputRevision: saved.transcriptHash ?? null, originalCacheIdentity: saved.cacheIdentity ?? null, ...(await inputProvenance(root, source, saved, scope)), warning: '原分析输入范围仅作为历史依据，不代表自动商品切点，不修改同事商品范围' };
      results.push({ action: 'analysis', runId, intervalId: saved.intervalId, scope, count: candidates.length, provenance, proof: saved.sourceFingerprint, payload: { version: 1, kind: 'historical-ai-structure', scope, candidates, issues: saved.issues ?? [], originalRunId: runId, provenance, receipts: attempt.windows.map(w => receipt(w.receipt)).filter(Boolean) } });
    }
    const discoveryDir = join(root, '.film/product-discovery');
    for (const name of await readdir(discoveryDir).catch(e => { if (e.code === 'ENOENT') return []; throw e; })) {
      if (!/^[a-f0-9]+\.json$/.test(name)) continue;
      const state = await read(join(discoveryDir, name)); if (state?.sourceId !== source.id) continue;
      for (const run of state.runs ?? []) if (run.status === 'complete' && run.proposal && Array.isArray(run.completed) && run.completed.length) {
        const provenance = { kind: 'original-ai-discovery', originalInputHash: run.inputHash ?? null, originalContractHash: run.contractHash ?? null, inputStatus: 'historical-unverified', warning: '这是当时保存的 AI 原始建议；原输入可能包含本机字幕核对，不声明与同事当前字幕一致' };
        results.push({ action: 'discovery', runId: run.id, scope: null, count: run.proposal.intervals?.length ?? 0, provenance, proof: run.fingerprint, payload: { version: 1, kind: 'historical-ai-discovery', proposal: originalProposal(run.proposal), originalRunId: run.id, provenance } });
      }
    }
    try {
      const value = await readExistingTranscriptArtifact(root, source);
      results.push({ action: 'transcription', runId: `asr-${value.identity}`, scope: null, count: value.summary.rawCueCount, provenance: value.provenance, payload: value.payload, proof: value.sourceFingerprint, transcriptIdentity: value.identity });
    } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND' && !(e instanceof HttpError) && !/转写|字幕|分段|transcript|cache|ENOENT/i.test(e.message)) throw e; warnings.push('原始 ASR 分段记录缺失、不完整或来源未能核对，未列为可共享转写；已有字幕不冒充原始模型结果'); }
    return results;
  }
  async function inventory(root, sourceId) {
    const { source } = await sourceFor(root, sourceId);
    const warnings = [], values = await artifacts(root, source, warnings);
    return { source, warnings, results: values.map(({ payload, proof, transcriptIdentity, ...item }) => ({ ...item, canPublish: true, requestCount: 0 })) };
  }
  async function material(root, request) {
    if (!shared) throw new HttpError(409, '共享任务协调服务未接通，没有重新分析');
    const { source } = await sourceFor(root, request.sourceId);
    const item = (await artifacts(root, source)).find(a => a.action === request.action && a.runId === request.runId && (!request.intervalId || a.intervalId === request.intervalId));
    if (!item) throw noCache();
    const descriptor = await shared.prepareExisting(root, source, item);
    const restoration = await read(join(root, '.film/restore-provenance.json'));
    const provenance = await read(join(root, '.film/source-provenance.json'));
    const restoredSource = restoration?.sources?.find(s => s.sourceId === source.id);
    const restoredSha = descriptor.source.identityKind
      ? (restoredSource?.identityKind === descriptor.source.identityKind ? restoredSource.identitySha256 : undefined)
      : restoredSource?.contentHash;
    const recordedSha = restoredSha ?? ((provenance?.sourceId === source.id || provenance?.assetPath === source.assetPath) ? provenance.sha256 : undefined);
    const resolvedPath = await realpath(await productSourcePath(root, source.assetPath)), info = await stat(resolvedPath);
    const fingerprint = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
    const discoveryFingerprint = sharedHash({ sourceId: source.id, assetPath: source.assetPath, resolvedPath, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino, durationMs: source.durationMs });
    const proofMatches = typeof item.proof === 'string' ? item.proof === (item.action === 'discovery' ? discoveryFingerprint : fingerprint) : item.proof && item.proof.size === info.size && item.proof.mtimeMs === info.mtimeMs && item.proof.ctimeMs === info.ctimeMs;
    if (recordedSha ? recordedSha !== descriptor.source.sha256 : !proofMatches) throw new HttpError(409, '原分析与当前原片的身份依据不足或不一致，没有重新分析');
    const frozen = { source: { sourceId: source.id, assetPath: source.assetPath, durationMs: source.durationMs, sha256: descriptor.source.sha256 }, target: { root: descriptor.resultRoot, libraryId: descriptor.libraryId, companyId: descriptor.coordinationId ?? null }, action: item.action, runId: item.runId, intervalId: item.intervalId ?? null, scope: item.scope, count: item.count, canPublish: descriptor.mode !== 'busy', reason: descriptor.reason ?? null, warnings: ['仅发布已有原始结果，不发布私人取用、商品修改或成片'], provenance: item.provenance, requestCount: 0, payloadHash: sharedHash(item.payload), taskKey: descriptor.taskKey };
    return { source, item, descriptor, plan: { ...frozen, identity: sharedHash(frozen) } };
  }
  async function plan(root, request) { return (await material(root, request)).plan; }
  async function publish(root, body) {
    if (body?.confirmed !== true || !body.plan) throw new HttpError(400, '请确认发布已有结果');
    const current = await material(root, { ...body.plan, sourceId: body.plan.source?.sourceId });
    if (current.plan.identity !== body.plan.identity) throw new HttpError(409, '原片、原结果或共享目标已变化，没有发布也没有重新分析');
    if (!current.plan.canPublish) throw new HttpError(409, current.plan.reason);
    const { source, item, descriptor } = current;
    if (descriptor.mode === 'publish-pending') await shared.publish(root, source.id, descriptor.taskKey);
    else if (descriptor.mode === 'publish-resume') await shared.resumeExisting(root, descriptor, item.payload);
    else if (descriptor.mode !== 'reuse') { const claim = await shared.acquire(descriptor); await shared.complete(root, descriptor, claim.attemptId, item.payload); }
    return { published: true, requestCount: 0, taskKey: descriptor.taskKey };
  }
  async function publishScopedLiveCache(root, body) {
    if (body?.confirmed !== true || !Array.isArray(body.productIds) || !Array.isArray(body.results)) throw new HttpError(400, '请确认发布已有整场结果并指定商品和方案');
    if (body.expansion === true && body.revision === true) throw new HttpError(400, '扩展与修订不能同时指定');
    if (!shared) throw new HttpError(409, '共享协调服务未接通');
    const { sourceId, productIds, results, expansion, revision } = body;
    const { source } = await sourceFor(root, sourceId);
    const payload = await buildScopedLiveCache(root, { sourceId, productIds, results, allowMergedProducts: revision === true });
    const key = sharedHash([root, source.id, payload, expansion === true, revision === true]);
    const pending = scopedPublications.get(key);
    if (pending) return pending;
    const work = (async () => {
      const history = await shared.history(root, source);
      const [base, ...otherBases] = scopedRows(history, scopedKind);
      const extensions = scopedRows(history, expansionKind);
      const revisions = scopedRows(history, revisionKind);
      if (otherBases.length) throw new HttpError(409, '此原片已有多个整场基础缓存，发布前需核对原记录');
      let provenance = { kind: scopedKind };
      if (revision === true) {
        if (!base || payload.coverage.selectedProducts !== payload.coverage.products) {
          throw new HttpError(409, '修订必须基于已有整场基础缓存并完整覆盖当前商品');
        }
        const basePayload = await readScopedArtifact(root, source, base);
        const expChain = await resolveExpansionChain(root, source, base, basePayload, extensions);
        const expTip = expChain.at(-1);
        const anchorRow = expTip.row ?? base;
        const anchorPayload = expTip.payload;
        const revChain = await resolveRevisionChain(root, source, anchorRow, anchorPayload, revisions);
        const tip = revChain.at(-1);
        if (sharedHash(basePayload.source) !== sharedHash(payload.source)) {
          throw new HttpError(409, '修订原片身份与基础缓存不一致');
        }
        const targetHash = sharedHash(payload);
        if (tip.row !== anchorRow && sharedHash(tip.payload) === targetHash) {
          provenance = tip.row.catalog.provenance;
        } else if (tip.row === anchorRow && sharedHash(anchorPayload) === targetHash) {
          throw new HttpError(409, '修订内容与当前最新版本相同，无需重复发布');
        } else {
          provenance = {
            kind: revisionKind,
            originalCacheIdentity: tip.row.taskKey,
          };
        }
      } else if (expansion === true) {
        if (!base || payload.coverage.selectedProducts !== payload.coverage.products || revisions.length) {
          throw new HttpError(409, revisions.length
            ? '此原片已发布整场修订版本，请使用修订入口更新缓存'
            : '扩展必须完整覆盖商品、保留基础缓存，并新增商品交付或方案');
        }
        const basePayload = await readScopedArtifact(root, source, base);
        const chain = await resolveExpansionChain(root, source, base, basePayload, extensions);
        const tip = chain.at(-1);
        const tipHash = sharedHash(tip.payload);
        const targetHash = sharedHash(payload);
        if (tip.row && tipHash === targetHash) {
          provenance = tip.row.catalog.provenance;
        } else {
          if (!isScopedLiveCacheExpansion(tip.payload, payload)) {
            throw new HttpError(409, '扩展必须完整覆盖商品、保留基础缓存，并新增商品交付或方案');
          }
          provenance = {
            kind: expansionKind,
            originalCacheIdentity: tip.row ? tip.row.result.sha256 : base.result.sha256,
          };
        }
      } else if (base && sharedHash(await readScopedArtifact(root, source, base)) !== sharedHash(payload)) {
        throw new HttpError(409, '此原片已有整场基础缓存，请用扩展入口保留旧版读取');
      }
      const artifact = { action: 'structure-plans', scope: null, count: payload.plans.length, provenance, payload };
      const descriptor = await shared.prepareExisting(root, source, artifact);
      const { sha256, size, durationMs, identityKind } = descriptor.source;
      const recorded = payload.source;
      if (recorded.sha256 !== sha256 || recorded.size !== size || recorded.durationMs !== durationMs || recorded.identityKind !== (identityKind ?? 'sha256')) throw new HttpError(409, '原片与共享协调记录的身份不一致，未发布');
      if (descriptor.mode === 'busy') throw new HttpError(409, descriptor.reason);
      if (descriptor.mode === 'publish-pending') await shared.publish(root, source.id, descriptor.taskKey);
      else if (descriptor.mode === 'publish-resume') await shared.resumeExisting(root, descriptor, payload);
      else if (descriptor.mode !== 'reuse') {
        const claim = await shared.acquire(descriptor);
        await shared.complete(root, descriptor, claim.attemptId, payload);
      }
      return { published: true, requestCount: 0, taskKey: descriptor.taskKey, coverage: { ...payload.coverage, candidates: payload.candidates.length } };
    })().finally(() => scopedPublications.delete(key));
    scopedPublications.set(key, work);
    return work;
  }
  async function resolveExpansionChain(root, source, base, basePayload, extensions) {
    const chain = [{ row: null, payload: basePayload }];
    if (!extensions.length) return chain;
    const pool = [...extensions];
    while (pool.length) {
      const prevSha = chain.at(-1).row ? chain.at(-1).row.result.sha256 : base.result.sha256;
      const matches = pool.filter(row => row.catalog.provenance?.originalCacheIdentity === prevSha);
      if (matches.length !== 1) throw new HttpError(409, '扩展的基础版本不明确');
      const next = matches[0];
      pool.splice(pool.indexOf(next), 1);
      const nextPayload = await readScopedArtifact(root, source, next);
      if (nextPayload.coverage.selectedProducts !== nextPayload.coverage.products || !isScopedLiveCacheExpansion(chain.at(-1).payload, nextPayload)) {
        throw new HttpError(409, '扩展未完整保留基础缓存');
      }
      chain.push({ row: next, payload: nextPayload });
    }
    return chain;
  }
  async function resolveRevisionChain(root, source, anchorRow, anchorPayload, revisions) {
    const chain = [{ row: anchorRow, payload: anchorPayload }];
    if (!revisions.length) return chain;
    const pool = [...revisions];
    while (pool.length) {
      const prevTaskKey = chain.at(-1).row.taskKey;
      const matches = pool.filter(row => row.catalog.provenance?.originalCacheIdentity === prevTaskKey);
      if (matches.length !== 1) throw new HttpError(409, '修订的基础版本不明确');
      const next = matches[0];
      pool.splice(pool.indexOf(next), 1);
      const nextPayload = await readScopedArtifact(root, source, next);
      if (nextPayload.coverage.selectedProducts !== nextPayload.coverage.products
        || sharedHash(nextPayload.source) !== sharedHash(anchorPayload.source)) {
        throw new HttpError(409, '修订缓存与基础原片或商品覆盖不完整');
      }
      chain.push({ row: next, payload: nextPayload });
    }
    return chain;
  }
  async function readScopedArtifact(root, source, row) {
    const { snapshot, descriptor } = await shared.historicalArtifact(root, source, row.taskKey, row.result.sha256);
    const payload = validateScopedLiveCache(snapshot.payload);
    if (descriptor.contract?.kind !== 'existing-ai-v1' || snapshot.dataHash !== sharedHash(payload) || row.catalog.count !== payload.plans.length) throw new HttpError(409, '整场共享缓存的发布记录校验失败');
    return payload;
  }
  async function restoreScopedLiveCache(root, sourceId, expectedAnalysis, unchanged) {
    const local = await readScopedLiveCache(root, sourceId);
    await unchanged();
    if (!shared) return local;
    if (!local && hasSavedProductResult(expectedAnalysis, sourceId)) return null;
    const { source } = await sourceFor(root, sourceId);
    let history;
    try { history = await shared.history(root, source); }
    catch (error) {
      if (!local) throw error;
      await unchanged();
      return local;
    }
    await unchanged();
    const [base, ...otherBases] = scopedRows(history, scopedKind);
    if (!base) return local;
    if (otherBases.length) {
      if (local) return { ...local, warning: '原片有多个整场基础缓存，保留本机已有版本' };
      throw new HttpError(409, '此原片有多个整场共享缓存版本，未自动采用');
    }
    const [extension, ...otherExtensions] = scopedRows(history, expansionKind);
    const revisions = scopedRows(history, revisionKind);
    const adopt = async (payload, basePayload, allowRevision = false) => {
      await unchanged();
      return adoptScopedLiveCache(root, sourceId, payload, { expectedAnalysis, probeSource, basePayload, allowRevision, beforeCommit: unchanged });
    };
    if (!extension && !revisions.length && local) return local;
    let basePayload;
    try { basePayload = await readScopedArtifact(root, source, base); }
    catch (error) {
      if (!local) throw error;
      await unchanged();
      return { ...local, warning: '基础共享缓存暂不能核验，保留本机已有版本' };
    }
    if (!extension && !revisions.length) return adopt(basePayload);
    let expChain = [{ row: null, payload: basePayload }], expTip = basePayload;
    if (extension) {
      try {
        expChain = await resolveExpansionChain(root, source, base, basePayload, [extension, ...otherExtensions]);
        expTip = expChain.at(-1).payload;
      } catch (error) {
        await unchanged();
        const kept = local ?? await adopt(basePayload);
        return { ...kept, warning: '共享扩展未通过核验，继续使用基础缓存' };
      }
    }
    if (!revisions.length) {
      if (local?.payloadHash) {
        const tipHash = sharedHash(expTip);
        if (local.payloadHash === tipHash) {
          await unchanged();
          return local;
        }
        const matchedBase = expChain.slice(0, -1).find(item => sharedHash(item.payload) === local.payloadHash);
        if (!matchedBase) {
          await unchanged();
          const kept = local;
          return { ...kept, warning: '共享扩展未通过核验，继续使用基础缓存' };
        }
        await unchanged();
        return adopt(expTip, matchedBase.payload, false);
      }
      await unchanged();
      return adopt(expTip);
    }
    let latest, fullChain;
    try {
      const expEnd = expChain.at(-1);
      const revChain = await resolveRevisionChain(root, source, expEnd.row ?? base, expEnd.payload, revisions);
      fullChain = [...expChain, ...revChain.slice(1)];
      latest = fullChain.at(-1).payload;
      if (local?.payloadHash === sharedHash(latest)) {
        await unchanged();
        return local;
      }
      if (local?.payloadHash) {
        const matchedBase = fullChain.slice(0, -1).find(item => sharedHash(item.payload) === local.payloadHash);
        if (!matchedBase) throw new HttpError(409, '本机已采用的版本与最新修订链不兼容');
        await unchanged();
        return adopt(latest, matchedBase.payload, true);
      }
    } catch (error) {
      await unchanged();
      const kept = local ?? await adopt(expTip);
      return { ...kept, warning: '共享修订版未通过核验，继续使用已有缓存' };
    }
    await unchanged();
    return adopt(latest, undefined, true);
  }
  async function catalog(root, sourceId, { verifyCounts = true } = {}) {
    const { source } = await sourceFor(root, sourceId); if (!shared) throw new HttpError(409, '共享协调服务未接通');
    const state = await shared.history(root, source);
    const results = [], warnings = [];
    for (const item of state.results) {
      if (item.catalog?.action === 'structure-plans') continue;
      const row = { taskKey: item.taskKey, resultSha: item.result.sha256, ...item.catalog, requestCount: 0 };
      if (row.provenance?.kind === 'shared-workflow-v1') {
        if (!verifyCounts) {
          row.count = undefined;
        } else {
          try {
            const { snapshot } = await shared.historicalArtifact(root, source, item.taskKey, item.result.sha256);
            row.count = completedCount(item.catalog, snapshot.payload);
          } catch (error) {
            // Keep the row for an explicit import error, and continue listing
            // other completed results. Never reinterpret this as an empty cache.
            warnings.push(`已有结果 ${item.taskKey.slice(0, 8)} 暂不能读取：${error.message}`);
          }
        }
      }
      results.push(row);
    }
    return { results, warnings };
  }
  async function selection(root, body) {
    const { source } = await sourceFor(root, body.sourceId); if (!shared) throw new HttpError(409, '共享协调服务未接通');
    const selected = await shared.historicalArtifact(root, source, body.taskKey, body.resultSha);
    if (selected.descriptor.action === 'structure-plans') throw new HttpError(409, '结构方案请从生成结构视频入口读取，不作为拆品或话术导入');
    return { source, ...selected };
  }
  async function preview(root, body) { const value = await selection(root, body), payload = value.snapshot.payload; return { taskKey: body.taskKey, resultSha: body.resultSha, action: value.descriptor.action, scope: value.descriptor.scope, count: completedCount(value.descriptor.catalog, payload), provenance: payload.provenance ?? value.descriptor.catalog?.provenance, candidates: payload.candidates, proposal: payload.proposal, transcript: payload.kind === 'original-asr-segments' ? payload : undefined, canImport: true, reason: null, requestCount: 0 }; }
  async function importResult(root, body) {
    if (body?.confirmed !== true) throw new HttpError(400, '请确认采用已有历史结果');
    const value = await selection(root, body), payload = value.snapshot.payload;
    if (value.descriptor.catalog?.provenance?.kind === 'shared-workflow-v1') {
      if (!importNormal) throw new HttpError(409, '普通共享结果导入尚未接通');
      const imported = await importNormal(root, value, body);
      await shared.pinHistorical(root, value.source, value);
      return { count: completedCount(value.descriptor.catalog, payload), ...imported, requestCount: 0 };
    }
    if (value.descriptor.action === 'analysis') {
      if (!liveAnalysis?.importHistorical) throw new HttpError(409, '历史候选导入尚未接通');
      const imported = await liveAnalysis.importHistorical(root, value.source.id, payload, value.result, { productId: body.productId, productName: body.productName, sourceSha: value.descriptor.source.sha256, expectedSourceFingerprint: value.localSourceFingerprint, expectedAnalysis: body.expectedAnalysis });
      await shared.pinHistorical(root, value.source, value);
      return { ...imported, requestCount: 0 };
    } else if (value.descriptor.action === 'transcription') {
      const { importExistingTranscriptArtifact } = await import('./existing-transcript-artifact.mjs');
      const imported = await importExistingTranscriptArtifact(root, value.source, payload, value.result, { expectedSourceFingerprint: value.localSourceFingerprint });
      await shared.pinHistorical(root, value.source, value);
      return { ...imported, needsReview: imported.reviewRequired, requestCount: 0 };
    } else {
      if (!discovery?.importHistorical) throw new HttpError(409, '历史拆品建议导入尚未接通');
      const imported = await discovery.importHistorical(root, value.source.id, payload, value.result, { expectedSourceFingerprint: value.localSourceFingerprint });
      await shared.pinHistorical(root, value.source, value);
      return { imported: true, needsReview: true, runId: imported.runId, reason: '原始 AI 商品建议已保存，请在拆品建议中核对并明确采用；没有替换当前商品和人工范围', requestCount: 0 };
    }
  }
  return { inventory, plan, publish, publishScopedLiveCache, restoreScopedLiveCache, catalog, preview, importResult,
    withReadScope: work => (shared?.withReadScope ? shared.withReadScope(work) : work()),
    restoreCompositions: async (root, sourceId, expected) => {
      const { source } = await sourceFor(root, sourceId);
      return restoreSharedCompositionScopes(root, source, expected, shared);
    } };
}
