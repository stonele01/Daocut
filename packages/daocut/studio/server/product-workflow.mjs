/** Ordinary-project entry points. One preparation confirmation may cover sequential audio and product discovery. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { HttpError, json, readJson } from './http.mjs';
import { probe } from './derived.mjs';
import { readProductAnalysis, updateProductAnalysis } from './product-analysis.mjs';
import { hasSavedProductResult, readProductPreparationState, writeProductPreparationState } from './product-preparation.mjs';
import { confirmCachedProductTranscript, confirmProductTranscript, importSharedProductTranscript, productSourcePath, readProductTranscript } from './product-transcription.mjs';
import { productTranscriptRange } from './product-transcript-range.mjs';
import { AUDIO_SEGMENT_POLICY, matchesAudioSegmentManifest, planAudioSegments, resolveAudioSegmentPolicy, validateTranscriptCues } from './transcription-segments.mjs';
import { DOUBAO_FLASH_MODEL, DOUBAO_STANDARD_MODEL } from './providers/doubao.mjs';
import { parseVtt, transcriptPath } from './transcripts.mjs';
import { readable } from './files.mjs';
import { analyzeTextStructure } from './text-structure.mjs';
import { createExistingAnalysisPublication } from './existing-analysis-publication.mjs';
import { openNewSharedProject, readSharedProjectOpen, readSharedResumeProgress, refreshEmptySharedProject, resumeSharedAnalyses } from './shared-project-open.mjs';
import { importExistingTranscriptArtifact, readExistingTranscriptArtifact } from './existing-transcript-artifact.mjs';
import { createSharedProductLayout } from './shared-product-layout.mjs';
import { readScopedLiveCache } from './scoped-live-cache.mjs';
import { withMediaReferenceSnapshot } from '../../src/shared-media-reference.mjs';

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const sourceHash = value => createHash('sha256').update(value).digest('hex');
const actions = ['transcription', 'discovery', 'analysis'];
const cleanService = value => ({ enabled: value?.enabled === true, provider: String(value?.provider ?? ''), name: String(value?.name ?? value?.provider ?? '尚未配置'), model: String(value?.model ?? ''), endpoint: String(value?.endpoint ?? ''), ...(value?.error ? { error: String(value.error) } : {}) });
const serviceIdentity = value => ({ provider: value.provider, model: value.model, endpoint: value.endpoint });
const noCost = basis => ({ estimate: null, currency: null, uncertain: true, basis });

export function createProductWorkflow({ liveAnalysis, discovery, sharedAnalysis, analysisServices = async () => ({}), readTranscript = readProductTranscript, probeSource = probe, audioPolicy = AUDIO_SEGMENT_POLICY, authorizeTask = async () => {} } = {}) {
  const starting = new Map(), running = new Map(), preparing = new Map(), adopting = new Set();
  async function effectiveAudioPolicy(transcriptionService) {
    if (audioPolicy !== AUDIO_SEGMENT_POLICY) return audioPolicy;
    const svc = transcriptionService ?? (await analysisServices()).transcription;
    return resolveAudioSegmentPolicy({
      asrConfig: { mode: svc?.mode === 'flash' ? 'flash' : 'standard' },
      tosConfigured: svc?.tosConfigured === true,
    });
  }
  async function resolveActiveTranscriptionPolicy(root, source, transcriptionService, sourceInput, { cached = false } = {}) {
    const svc = transcriptionService ?? (await analysisServices()).transcription;
    let activeAudioPolicy = await effectiveAudioPolicy(svc);
    let audioSegments = planAudioSegments(source.durationMs, activeAudioPolicy);
    let reusedRequests = cached ? audioSegments.length : 0;
    const modelTag = svc?.mode === 'flash' ? (svc?.model || DOUBAO_FLASH_MODEL) : (svc?.model || DOUBAO_STANDARD_MODEL);
    let resolvedInput = sourceInput;
    if (!resolvedInput) {
      try { resolvedInput = await fingerprint(root, source); } catch { resolvedInput = null; }
    }
    if (resolvedInput) {
      try {
        const saved = JSON.parse(await readFile(join(root, '.film', 'product-transcripts', `${sourceHash(source.id)}.json.segments.json`), 'utf8'));
        const old = JSON.parse(await readFile(join(root, '.film', 'product-transcripts', `${sourceHash(source.id)}.json`), 'utf8'));
        if (old.sourceId === source.id && old.assetPath === source.assetPath && ['size', 'mtimeMs', 'ctimeMs', 'path'].every(field => old.fingerprint?.[field] === resolvedInput[field])) {
          if (activeAudioPolicy.version !== AUDIO_SEGMENT_POLICY.version) {
            const legacySegments = planAudioSegments(source.durationMs, AUDIO_SEGMENT_POLICY);
            if (matchesAudioSegmentManifest(saved, { source, fingerprint: old.fingerprint, plan: legacySegments, policy: AUDIO_SEGMENT_POLICY, modelTag, requireActiveSegment: true })) {
              activeAudioPolicy = AUDIO_SEGMENT_POLICY;
              audioSegments = legacySegments;
            }
          }
          if (cached) {
            reusedRequests = audioSegments.length;
          } else if (matchesAudioSegmentManifest(saved, { source, fingerprint: old.fingerprint, plan: audioSegments, policy: activeAudioPolicy, modelTag })) {
            reusedRequests = saved.segments.filter(item => item.status === 'complete').length;
          }
        }
      } catch { /* No completed segmented upload to reuse. */ }
    }
    return { activeAudioPolicy, audioSegments, reusedRequests };
  }
  const hasActiveKey = (map, root, sourceId) => {
    const sourceKey = `${root}\0${sourceId}`;
    const prefix = `${sourceKey}\0`;
    for (const k of map.keys()) if (k === sourceKey || k.startsWith(prefix)) return true;
    return false;
  };
  const workflowLockKey = (root, plan) => plan?.action === 'analysis' && plan.productId && plan.intervalId
    ? `${root}\0${plan.sourceId}\0${plan.productId}\0${plan.intervalId}`
    : `${root}\0${plan?.sourceId}`;
  const existingPublication = createExistingAnalysisPublication({ liveAnalysis, discovery, sharedAnalysis, importNormal: importDiscoveredShared, probeSource });
  const productLayout = createSharedProductLayout({ shared: sharedAnalysis, probeSource });
  existingPublication.restoreLayout = (root, sourceId) => productLayout.sync(root, sourceId);
  existingPublication.preferredResults = (root, sourceId) => productLayout.preferredResults(root, sourceId);
  const withReadScope = work => withMediaReferenceSnapshot(() => (sharedAnalysis?.withReadScope ? sharedAnalysis.withReadScope(work) : work()));
  async function syncProductLayout(root, publish = false) {
    return withReadScope(async () => {
      const before = (await readProductAnalysis(root)).analysis;
      for (const source of before.sources) await productLayout.sync(root, source.id, { publish });
      return { changed: hash(before) !== hash((await readProductAnalysis(root)).analysis) };
    });
  }
  async function sourceFor(root, sourceId) {
    const { analysis } = await readProductAnalysis(root);
    const source = analysis.sources.find(item => item.id === sourceId);
    if (!source) throw new HttpError(404, '请选择工程中的直播视频');
    return { source, analysis };
  }
  async function fingerprint(root, source) {
    const path = await realpath(await productSourcePath(root, source.assetPath)), info = await stat(path);
    return { sourceId: source.id, assetPath: source.assetPath, durationMs: source.durationMs, path, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino };
  }
  async function registerSource(root, body) {
    if (typeof body?.assetPath !== 'string' || !body.assetPath || body.assetPath.includes('\\')) throw new HttpError(400, '请选择工程中的视频文件');
    const assetPath = posix.normalize(body.assetPath);
    await productSourcePath(root, assetPath);
    const durationMs = Math.floor((await probeSource(root, assetPath)).duration * 1000);
    if (!Number.isFinite(durationMs) || durationMs <= 0) throw new HttpError(400, '无法读取视频时长');
    const result = await updateProductAnalysis(root, analysis => {
      const existing = analysis.sources.find(item => item.assetPath === assetPath);
      if (existing) {
        if (existing.durationMs === null) existing.durationMs = durationMs;
        else if (Math.abs(existing.durationMs - durationMs) > 1) throw new HttpError(409, '视频时长已变化，保留原工程结果，请先核对素材关联');
      } else {
        if (analysis.sources.some(item => item.id === assetPath)) throw new HttpError(409, '素材身份与已有来源冲突，保留原工程记录，请先核对素材');
        // A plain video already uses its asset path as the source-take identity.
        // Registering analysis metadata must not hide those saved private edits.
        analysis.sources.push({ id: assetPath, assetPath, durationMs });
      }
      return analysis;
    }, probeSource, { preserveHistory: true });
    return { ...result, source: result.analysis.sources.find(item => item.assetPath === assetPath) };
  }
  async function bindingFor(root, source) {
    try {
      const vttPath = transcriptPath(source.assetPath), body = await readFile(await readable(root, vttPath), 'utf8');
      const cues = validateTranscriptCues(parseVtt(body).lines, source.durationMs);
      return { kind: 'vtt', assetPath: source.assetPath, transcriptPath: vttPath, durationMs: source.durationMs, cueCount: cues.length, coverage: cues.map(cue => [cue.startMs, cue.endMs]), identity: hash({ source: await fingerprint(root, source), body }) };
    } catch { /* No valid local sidecar to associate. */ }
    try {
      const value = JSON.parse(await readFile(join(root, '.film', 'product-transcripts', `${sourceHash(source.id)}.json`), 'utf8'));
      const current = await fingerprint(root, source);
      if (value.status !== 'complete' || value.assetPath !== source.assetPath || value.fingerprint?.size !== current.size || value.fingerprint?.mtimeMs !== current.mtimeMs) return undefined;
      const cues = validateTranscriptCues(value.cues, source.durationMs);
      return { kind: 'cache', assetPath: source.assetPath, durationMs: source.durationMs, cueCount: cues.length, coverage: cues.map(cue => [cue.startMs, cue.endMs]), identity: hash({ source: current, value }) };
    } catch { return undefined; }
  }
  async function status(root, sourceId, { includeSegments = true } = {}) {
    const { source, analysis } = await sourceFor(root, sourceId);
    const [live, split, scopedCache] = await Promise.all([liveAnalysis.view(root, sourceId, undefined, undefined, undefined, { includeSegments }), discovery.view(root, sourceId), readScopedLiveCache(root, sourceId)]);
    if (scopedCache) return { source, ready: true, discoveryReady: true, phase: 'ready', transcription: live.transcription, discovery: split, scopedCache: scopedCache.coverage };
    const ready = analysis.intervals.some(item => item.sourceId === sourceId);
    const applied = !!split.runId && (analysis.discoveryApplied ?? []).some(item => item.sourceId === sourceId && item.runId === split.runId);
    // A manually assigned range permits editing, but is not evidence that discovery ran.
    const discoveryReady = ready && split.status === 'complete' && applied;
    const unapplied = split.status === 'complete' && split.proposal && !applied;
    const needsReview = hasSavedProductResult(analysis, sourceId) && (!ready || !!unapplied);
    const binding = live.transcription.status !== 'complete' ? await bindingFor(root, source) : undefined;
    let shared = await sharedAnalysis?.status(root, sourceId);
    if (shared?.mode === 'retry-required') {
      try {
        const recovery = await plan(root, { sourceId, action: shared.action, ...shared.scope, newVersion: shared.newVersion === true });
        if (recovery.shared?.taskKey === shared.taskKey && recovery.shared.recoverCached) shared = { ...shared, ...recovery.shared };
      } catch { /* Leave the durable uncertain status visible until input and company can be verified. */ }
    }
    if (shared?.mode === 'local-review' && live.transcription.status === 'complete') shared = { ...shared, mode: 'local-only', reason: '本机转写已核对，可继续本机拆品；人工接缝修正不共享，其他同事的转写仍需核对' };
    const layoutState = await readFile(join(root, '.film', `shared-layout-${sourceHash(sourceId)}.json`), 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const preparation = await readProductPreparationState(root, sourceId);
    if (preparation?.status === 'running' && !preparing.has(`${root}\0${sourceId}`)) Object.assign(preparation, { status: 'failed', error: '转写拆品已中断，已完成的结果会复用，请点击继续。' });
    const sharingWarning = layoutState?.pending ? `商品关联待补存：${layoutState.error}。点击刷新共享分析和方案可免费重试保存`
      : analysis.sharedLayouts?.[sourceId]?.keepLocalRanges ? '本机和共享的商品关联不同，当前使用本机范围，共享分析仍可读取。' : undefined;
    return { ...(sharingWarning ? { sharingWarning } : {}), source, ready, discoveryReady, needsReview, busy: hasActiveKey(starting, root, sourceId) || hasActiveKey(running, root, sourceId) || preparing.has(`${root}\0${sourceId}`), phase: discoveryReady ? 'ready' : live.transcription.status === 'complete' ? 'discovery' : 'transcription', transcription: live.transcription, discovery: split, ...(preparation ? { preparation } : {}), ...(binding ? { binding } : {}), ...(shared ? { shared } : {}) };
  }
  const sharedPublic = descriptor => descriptor ? Object.fromEntries(['mode', 'taskKey', 'attemptId', 'status', 'reason', 'result', 'coordinationId', 'familyKey', 'newVersion', 'recoverCached'].filter(k => descriptor[k] !== undefined).map(k => [k, descriptor[k]])) : undefined;
  async function sharedFor(root, source, analysis, action, scope, rerun, newVersion = false, sourceInput = null) {
    if (!sharedAnalysis) return null;
    let transcript = null;
    try { transcript = await readTranscript(root, source); } catch (error) { if (action !== 'transcription') throw error; }
    const manual = (analysis.manualEdits ?? []).filter(edit => edit.action === 'manual-save' && edit.sourceIds.includes(source.id));
    // A manually selected range still produces an original AI result. Share
    // that first result by source/time and original transcript, without sharing
    // private product edits or replacing a different range's existing result.
    const localOnly = transcript?.localReconciled ? '人工确认或修改的转写仅用于本机分析，不上传共享底稿' : rerun && action !== 'analysis' ? '明确重新拆品仅生成本机新版本，共享首版不变' : action === 'discovery' && manual.length ? '人工商品修改只保存在本机，新拆品不会覆盖共享首版' : undefined;
    const selectedTranscript = action === 'analysis' ? productTranscriptRange(transcript, scope, source.durationMs) : null;
    const data = action === 'transcription' ? null : selectedTranscript ? { cues: selectedTranscript.segments, cueIndices: selectedTranscript.cueIndices } : transcript?.cues;
    // Reuse/recovery publishes the original paid judgment under its original
    // rules. Only an explicitly new run uses the current prompt contract.
    const existingContract = !rerun && !newVersion
      ? action === 'analysis' ? await liveAnalysis.existingSharedContract?.(root, source.id, scope)
        : action === 'discovery' ? await discovery.existingSharedContract?.(root, source.id) : null
      : null;
    const transcriptionService = action === 'transcription' ? (await analysisServices()).transcription : null;
    const activeAudioPolicy = action === 'transcription'
      ? (await resolveActiveTranscriptionPolicy(root, source, transcriptionService, sourceInput)).activeAudioPolicy
      : audioPolicy;
    const contract = existingContract ?? (action === 'transcription' ? { service: serviceIdentity(cleanService(transcriptionService)), audioPolicy: activeAudioPolicy, audio: 'mp3-16k-mono-32k' } : action === 'analysis' ? await liveAnalysis.sharedContract() : await discovery.sharedContract());
    if (rerun && action === 'analysis' && !newVersion && !localOnly) {
      const previous = await sharedAnalysis.prepare(root, source, { action, scope, data, contract });
      if (previous?.mode === 'reuse') {
        await sharedAnalysis.read(root, previous);
        return { ...await sharedAnalysis.prepare(root, source, { action, scope, data, contract, newVersion: true }), activateOnComplete: true };
      }
    }
    const descriptor = await sharedAnalysis.prepare(root, source, { action, scope, data, contract, localOnly, newVersion });
    return rerun && action === 'analysis' && descriptor?.newVersion ? { ...descriptor, activateOnComplete: true } : descriptor;
  }
  async function applyFirstDiscovery(root, sourceId, before) {
    const result = await discovery.view(root, sourceId);
    if (result.status !== 'complete' || result.stale !== false || hasSavedProductResult(before, sourceId)) return;
    const latest = (await readProductAnalysis(root)).analysis;
    if (!hasSavedProductResult(latest, sourceId)) await discovery.apply(root, { sourceId, runId: result.runId, expected: latest, replaceReviewed: false });
  }
  async function importShared(root, source, descriptor, scope) {
    const saved = await sharedAnalysis.read(root, descriptor), ref = descriptor.result;
    if (descriptor.action === 'transcription') {
      if (saved.payload.kind === 'original-asr-segments') await importExistingTranscriptArtifact(root, source, saved.payload, ref);
      else await importSharedProductTranscript(root, source, saved.payload, ref);
    }
    else if (descriptor.action === 'discovery') {
      const before = (await readProductAnalysis(root)).analysis;
      await discovery.importShared(root, source.id, saved.payload, ref);
      await applyFirstDiscovery(root, source.id, before);
    } else await liveAnalysis.importShared(root, source.id, scope, saved.payload, ref);
  }
  /** Read a completed normal result through the existing importers, with no provider entry point. */
  async function importDiscoveredShared(root, selection, body) {
    const { source, snapshot, result } = selection, payload = snapshot.payload;
    if (snapshot.action === 'transcription') {
      if (payload.kind === 'original-asr-segments') {
        const imported = await importExistingTranscriptArtifact(root, source, payload, result, { expectedSourceFingerprint: selection.localSourceFingerprint });
        return { ...imported, needsReview: imported.reviewRequired };
      }
      await importSharedProductTranscript(root, source, payload, result);
      return { imported: true };
    }
    const transcript = await readTranscript(root, source);
    if (snapshot.action === 'discovery') {
      if (hash(transcript?.cues) !== snapshot.dataHash) throw new HttpError(409, '共享拆品输入与当前字幕不同，已有修改保留');
      const imported = await discovery.importShared(root, source.id, payload, result);
      return { imported: true, runId: imported.runId, count: imported.proposal?.intervals.length ?? 0 };
    }
    const reference = payload.association;
    const restoreIndependent = async () => {
      // Older public results contain exact cue provenance but no product link.
      // Restore that paid result in its own scope; never guess a product by overlap.
      const selected = productTranscriptRange(transcript, snapshot.scope, source.durationMs);
      if (hash({ cues: selected.segments, cueIndices: selected.cueIndices }) !== snapshot.dataHash) throw new HttpError(409, '共享话术输入与当前字幕不同，已有修改保留');
      if (!Array.isArray(payload.candidates)) throw new HttpError(409, '共享话术格式不兼容');
      const candidates = payload.candidates.map(candidate => {
        const first = selected.cueIndices.indexOf(candidate.cueRange?.[0]), last = selected.cueIndices.indexOf(candidate.cueRange?.[1]);
        if (first < 0 || last < first) throw new HttpError(409, '共享话术字幕范围不属于原分析输入');
        const lines = selected.segments.slice(first, last + 1);
        return { ...candidate, startMs: Math.min(...lines.map(cue => cue.startMs)), endMs: Math.max(...lines.map(cue => cue.endMs)),
          text: lines.reduce((text, cue) => text + (/[A-Za-z]$/.test(text) && /^[A-Za-z]/.test(cue.text) ? ' ' : '') + cue.text, '') };
      });
      const imported = await liveAnalysis.importHistorical(root, source.id, { version: 1, kind: 'historical-ai-structure', scope: snapshot.scope, candidates }, result, {
        productId: body.productId, productName: body.productId ? undefined : body.productName || '已有话术（商品待核对）',
        expectedAnalysis: body.expectedAnalysis, expectedSourceFingerprint: selection.localSourceFingerprint,
        sourceSha: selection.descriptor.source.sha256, sharedWorkflow: payload, preserveVersion: body.preserveVersion === true,
      });
      return { ...imported, ...(!imported.reusedOriginal ? { needsReview: true, reason: '已有话术已完整读取；原记录缺少商品关联，保留为独立分析范围，可核对商品后使用。已有结构方案仍复用原共享底稿。' } : {}) };
    };
    if (!reference || body.preservePrevious) return restoreIndependent();
    const { analysis } = await readProductAnalysis(root), split = await discovery.view(root, source.id);
    if (analysis.sharedLayouts?.[source.id]) return restoreIndependent();
    if (split.runId !== `shared-${reference.discoverySha}` || !(analysis.discoveryApplied ?? []).some(item => item.sourceId === source.id && item.runId === split.runId)) return restoreIndependent();
    const products = analysis.products.filter(p => p.key === reference.productKey && p.sourceIds.includes(source.id));
    const ranges = analysis.intervals.filter(i => i.sourceId === source.id && products.some(p => p.id === i.productId) && i.firstCue === reference.firstCue && i.lastCue === reference.lastCue && i.startMs === snapshot.scope?.startMs && i.endMs === snapshot.scope?.endMs);
    if (ranges.length !== 1) return restoreIndependent();
    const range = ranges[0], scope = { intervalId: range.id, productId: range.productId, startMs: range.startMs, endMs: range.endMs, lectureOnly: true };
    const selected = productTranscriptRange(transcript, scope, source.durationMs);
    if (hash({ cues: selected.segments, cueIndices: selected.cueIndices }) !== snapshot.dataHash) throw new HttpError(409, '共享话术输入与当前字幕不同，已有修改保留');
    const imported = await liveAnalysis.importShared(root, source.id, scope, payload, result, { expectedAnalysis: body.expectedAnalysis });
    return { imported: true, count: payload.candidates.length, analysis: imported.committedAnalysis };
  }
  async function sharedScopeAssociation(root, source, analysis, scope) {
    const split = await discovery.view(root, source.id);
    const range = split.proposal?.intervals.find(i => i.id === scope.intervalId && i.productId === scope.productId && i.startMs === scope.startMs && i.endMs === scope.endMs);
    if (!range || !(analysis.discoveryApplied ?? []).some(item => item.sourceId === source.id && item.runId === split.runId)) return undefined;
    const descriptor = await sharedFor(root, source, analysis, 'discovery', null, false);
    if (descriptor?.mode !== 'reuse') return undefined;
    const saved = await sharedAnalysis.read(root, descriptor);
    if (split.runId !== `shared-${descriptor.result.sha256}`) {
      const original = await discovery.exportShared(root, source.id);
      const fields = value => ({ completed: value.completed, maxBytes: value.maxBytes, contextCues: value.contextCues, ...(value.cueEncoding ? { cueEncoding: value.cueEncoding } : {}), version: value.version });
      if (hash(fields(original)) !== hash(fields(saved.payload))) return undefined;
    }
    const product = split.proposal.products.find(p => p.id === range.productId);
    return { discoverySha: descriptor.result.sha256, productKey: product.key, firstCue: range.firstCue, lastCue: range.lastCue };
  }
  async function publishResult(root, source, current, descriptor, attemptId, recover = false) {
    const latest = await sharedFor(root, source, (await readProductAnalysis(root)).analysis, current.action, current.scope, false, current.newVersion);
    if (!latest || latest.sourceIdentity !== descriptor.sourceIdentity || latest.dataHash !== descriptor.dataHash || latest.inputHash !== descriptor.inputHash) throw new HttpError(409, '素材、转写、范围或服务配置已变化，结果不会发布成旧直播的共享底稿');
    let payload;
    if (current.action === 'transcription') {
      const transcript = await readTranscript(root, source);
      if (!transcript || transcript.localReconciled) throw new HttpError(409, '人工转写不能作为共享 AI 原始底稿');
      payload = { cues: transcript.cues, words: transcript.words ?? [] };
    } else payload = await (current.action === 'analysis' ? liveAnalysis.exportShared(root, source.id, current.intervalId, current.newVersion ? descriptor.taskKey : undefined) : discovery.exportShared(root, source.id, current.newVersion ? descriptor.taskKey : undefined));
    if (current.action === 'analysis') payload.association = await sharedScopeAssociation(root, source, (await readProductAnalysis(root)).analysis, current.scope);
    payload.count = current.action === 'transcription' ? payload.cues.length : current.action === 'analysis' ? payload.candidates.length : (await discovery.view(root, source.id)).proposal?.intervals.length ?? 0;
    if (recover) await sharedAnalysis.recover(root, descriptor, payload, current.service);
    else await sharedAnalysis.complete(root, descriptor, attemptId, payload, current.service);
    await activatePublishedAnalysis(root, source, descriptor);
    if (current.action !== 'transcription') await productLayout.sync(root, source.id, { publish: true }).catch(() => {}); // Durable pending state is shown separately; the paid result is already complete.
  }
  async function activatePublishedAnalysis(root, source, descriptor) {
    if (descriptor.action === 'analysis' && descriptor.activateOnComplete && descriptor.newVersion) {
      const selection = await sharedAnalysis.adoption(root, source.id, descriptor.familyKey, descriptor.taskKey, descriptor.baseResultSha256);
      await importDiscoveredShared(root, { source, descriptor: selection.descriptor, snapshot: selection.currentSnapshot, result: selection.currentResult },
        { productId: descriptor.localScope.productId, preservePrevious: true, preserveVersion: true });
      const runId = selection.snapshot.payload.originalRunId;
      await sharedAnalysis.pendingAdoption(root, selection, runId);
      await liveAnalysis.activateSharedDraft(root, source.id, descriptor.localScope, descriptor.taskKey, selection.result, selection.currentSnapshot);
      await sharedAnalysis.commitAdoption(root, selection);
    }
  }
  async function plan(root, request) {
    const { action, sourceId } = request;
    if (!actions.includes(action)) throw new HttpError(400, '请选择转写、商品拆分或单段结构分析');
    const { source, analysis } = await sourceFor(root, sourceId);
    let newVersion = request.newVersion === true || request.newVersion === 'true';
    const rerun = request.rerun === true || request.rerun === 'true';
    const retry = !rerun && (request.retry === true || request.retry === 'true');
    const publicServices = await analysisServices();
    const service = cleanService(action === 'transcription' ? publicServices.transcription : publicServices.text);
    const prepare = request.prepare === true || request.prepare === 'true';
    if (prepare && action === 'analysis') throw new HttpError(400, '转写拆品不包含商品话术分析');
    const nextStage = prepare && action === 'transcription' ? { service: cleanService(publicServices.text), contractIdentity: hash(await discovery.sharedContract()) } : undefined;
    let sourceInput;
    try { sourceInput = await fingerprint(root, source); }
    catch (error) {
      if (action !== 'transcription') throw error;
      throw new HttpError(409, '无法读取原视频。请检查工程中的原片能否播放、共享盘是否已连接，然后刷新。');
    }
    let cached = false, totalRequests = 0, reusedRequests = 0, transcriptSegments = 0, retryRequired = false, inputIdentity, generation, scope, audioSegments, windows, visual, error, localReviewRequired = false;
    if (action === 'transcription') {
      const live = await liveAnalysis.view(root, sourceId);
      generation = { id: live.transcription.confirmationId ?? null, status: live.transcription.status };
      cached = live.transcription.status === 'complete';
      retryRequired = live.transcription.status === 'failed' || live.transcription.status === 'running';
      localReviewRequired = live.transcription.code === 'ASR_BOUNDARY_REVIEW';
      const binding = !cached && await bindingFor(root, source);
      if (binding) error = '检测到待关联的同源字幕，请先核对来源后复用；未发送音频';
      if (localReviewRequired || live.transcription.code === 'ASR_READ_BLOCKED') error = live.transcription.error;
      const resolved = await resolveActiveTranscriptionPolicy(root, source, publicServices.transcription, sourceInput, { cached });
      const activeAudioPolicy = resolved.activeAudioPolicy;
      audioSegments = resolved.audioSegments;
      totalRequests = audioSegments.length;
      reusedRequests = resolved.reusedRequests;
      inputIdentity = hash({ sourceInput, policy: activeAudioPolicy, audio: 'mp3-16k-mono-32k' });
    } else if (action === 'discovery') {
      const prepared = await discovery.plan(root, sourceId, { retry, rerun: rerun || newVersion });
      ({ cached, totalRequests, reusedRequests, transcriptSegments, retryRequired, inputIdentity, generation, windows } = prepared);
      if (prepared.rerunRequired && !rerun && !newVersion) error = '来源或配置已变化，请明确重新拆品';
    } else {
      const interval = [...analysis.intervals, ...(analysis.scopes ?? []).filter(item => item.kind === 'confirmed-inspection')].find(item => item.id === request.intervalId && item.productId === request.productId && item.sourceId === sourceId);
      if (!interval) throw new HttpError(409, '请先选择一个有效商品讲解段');
      scope = { sourceId, productId: interval.productId, intervalId: interval.id, startMs: interval.startMs, endMs: interval.endMs, lectureOnly: interval.kind !== 'confirmed-inspection' };
      const live = await liveAnalysis.view(root, sourceId, interval.id, interval.productId, scope, { rerun: rerun || newVersion });
      generation = { id: live.analysis.confirmationId ?? live.analysis.attemptId ?? null, status: live.analysis.status };
      inputIdentity = live.analysisPlan?.inputIdentity;
      totalRequests = live.analysisPlan?.requestCount ?? 0; transcriptSegments = live.analysisPlan?.transcriptSegments ?? 0;
      visual = live.analysisPlan?.visual;
      totalRequests += visual?.requestCount ?? 0;
      cached = live.analysis.status === 'complete' && live.analysis.stale === false && !rerun && !newVersion;
      retryRequired = live.analysis.status === 'failed' || live.analysis.status === 'running';
      reusedRequests = cached ? totalRequests : retry && live.analysis.cacheIdentity === inputIdentity ? live.analysis.progress?.completedWindows ?? 0 : 0;
      error = live.analysisPlan?.error;
      if (!inputIdentity) error ??= '当前商品段转写或模型配置不可用';
    }
    const sharedDescriptor = await sharedFor(root, source, analysis, action, scope, rerun, newVersion, sourceInput);
    if (sharedDescriptor?.newVersion) newVersion = true;
    if (newVersion && sharedDescriptor?.mode === 'retry-required' && await sharedAnalysis.recoverable(root, sharedDescriptor)) {
      try {
        if (action === 'analysis') await liveAnalysis.exportShared(root, sourceId, scope.intervalId, sharedDescriptor.taskKey);
        else if (action === 'discovery') await discovery.exportShared(root, sourceId, sharedDescriptor.taskKey);
        else throw Error('ASR new version unavailable');
        cached = true;
      } catch { /* No completed draft for this exact version; keep explicit retry. */ }
    }
    if (cached && sharedDescriptor?.mode === 'retry-required' && await sharedAnalysis.recoverable(root, sharedDescriptor)) Object.assign(sharedDescriptor, { mode: 'publish-pending', recoverCached: true, reason: '本机分析已完成，补保存原任务不会重新请求模型' });
    const shared = sharedPublic(sharedDescriptor);
    if (newVersion && (action === 'transcription' || !sharedDescriptor || sharedDescriptor.mode === 'local-only')) error = action === 'transcription' ? '当前支持复用与采用已有完整转写版本，尚未接通强制生成新转写' : '本机人工输入不能发布共享新版，请使用未修改的共享底稿';
    if (shared?.mode === 'reuse') { cached = true; reusedRequests = totalRequests; retryRequired = false; error = undefined; }
    if (shared?.mode === 'busy') error = shared.reason;
    if (shared?.mode === 'retry-required') retryRequired = true;
    if (shared?.mode === 'publish-pending') { cached = true; reusedRequests = totalRequests; retryRequired = false; error = undefined; }
    if (shared?.mode === 'local-review') { reusedRequests = totalRequests; localReviewRequired = true; error = shared.reason; }
    if (nextStage) {
      if (!nextStage.service.enabled) error = nextStage.service.error || '拆品服务尚未配置，未开始转写拆品';
      const split = await discovery.view(root, sourceId);
      if (split.status === 'running') error = '此视频正在拆品，请等待完成';
      if (split.status === 'failed') retryRequired = true;
    }
    const waitingForShared = shared?.mode === 'busy';
    if (visual && (cached || waitingForShared)) visual = { ...visual, requestCount: 0 };
    const requestCount = waitingForShared ? 0 : Math.max(0, totalRequests - reusedRequests);
    let cost = cached ? { estimate: 0, currency: null, uncertain: false, basis: shared?.mode === 'reuse' ? '复用首次共享结果，不发起新模型请求' : '复用工程内已有结果，不发起新服务请求' }
      : noCost(action === 'transcription' ? `按本次实际上传音频时长计费；音频采用 MP3、16kHz、单声道。未取得当前账号有效单价，无法可靠估价。含重叠的计划音频共 ${audioSegments.reduce((sum, item) => sum + item.endMs - item.startMs, 0) / 1000} 秒，已完成分段不重传。` : '按实际输入与输出 token 计费；当前没有可核验的账号有效单价与最终输出长度，无法可靠估价。请求次数按现有分窗计划计算。');
    if (!cached && visual?.requestCount) cost.basis += ` 另含 ${visual.requestCount} 次画面理解请求，最多发送 ${visual.maxImages} 张本次讲解抽帧拼图。`;
    if (nextStage) cost = noCost('本次包含整条视频转写和随后商品识别，已完成结果会复用；新增音频与文字请求按服务实际用量计费。');
    if (waitingForShared) cost = { estimate: 0, currency: null, uncertain: false, basis: '等待读取共享结果，本次新增请求 0 次。' };
    return { identity: hash({ action, sourceId, inputIdentity, generation, service: serviceIdentity(service), retry, rerun, newVersion, shared, ...(prepare ? { prepare, nextStage } : {}), ...(visual ? { visual } : {}) }), action, sourceId, source: { assetPath: source.assetPath, durationMs: source.durationMs }, ...(scope ? { scope, productId: scope.productId, intervalId: scope.intervalId } : {}), retry, rerun, newVersion, service, ...(prepare ? { prepare, nextStage } : {}), enabled: (cached || service.enabled) && !error && !localReviewRequired, cached, requestCount, totalRequests, reusedRequests, transcriptSegments, retryRequired, inputIdentity, ...(shared ? { shared } : {}), ...(audioSegments ? { audioSegments } : {}), ...(windows ? { windows } : {}), ...(visual ? { visual } : {}), cost, ...(error ? { error } : {}), ...(localReviewRequired ? { localReviewRequired } : {}) };
  }
  async function executeInner(root, body) {
    if (body.plan?.prepare === true) return executePreparation(root, body);
    if (body?.confirmed !== true || !body.plan || typeof body.plan.identity !== 'string') throw new HttpError(400, '请确认本次服务、发送内容及请求费用');
    const requested = body.plan;
    const current = await plan(root, requested);
    if (current.identity !== requested.identity) throw new HttpError(409, '素材、转写、范围或服务配置已变化，请重新核对本次请求');
    if (!current.enabled) throw new HttpError(403, current.error || current.service.error || '服务尚未配置，未发送请求');
    if (current.retryRequired && (!(current.retry || current.rerun) || body.retryAcknowledged !== true)) throw new HttpError(409, '上次请求失败或提交状态不确定，请核查记录并明确重试或重新分析');
    const { sourceId, action } = current;
    const { source, analysis } = await sourceFor(root, sourceId);
    const descriptor = await sharedFor(root, source, analysis, action, current.scope, current.rerun, current.newVersion);
    if (descriptor?.attemptId !== current.shared?.attemptId || (!current.shared?.recoverCached && descriptor?.mode !== current.shared?.mode)) throw new HttpError(409, '共享任务已变化，请重新确认');
    if (current.shared?.recoverCached) { await publishResult(root, source, current, descriptor, descriptor.attemptId, true); return { plan: current, accepted: true, sourceId }; }
    if (descriptor?.mode === 'publish-pending') return { plan: current, state: await publishShared(root, { sourceId, taskKey: descriptor.taskKey, confirmed: true }) };
    if (descriptor?.mode === 'reuse') {
      if (!current.newVersion) await importShared(root, source, descriptor, current.scope);
      return { plan: current, accepted: true, sourceId };
    }
    if (current.cached && descriptor?.mode !== 'publish') return { plan: current, accepted: true, sourceId };
    await authorizeTask();
    if ((await plan(root, requested)).identity !== current.identity) throw new HttpError(409, '素材或服务在确认后发生变化，未发送请求');
    const key = workflowLockKey(root, current);
    const sharedAttempt = descriptor && ['publish', 'retry-required'].includes(descriptor.mode) ? await sharedAnalysis.acquire(descriptor, { retryAcknowledged: body.retryAcknowledged === true }) : null;
    if (current.cached) {
      await publishResult(root, source, current, descriptor, sharedAttempt.attemptId);
      return { plan: current, accepted: true, sourceId };
    }
    let completion, discoveryActivity;
    try {
    if (sharedAttempt) {
      const latest = await sharedFor(root, source, (await readProductAnalysis(root)).analysis, action, current.scope, false, current.newVersion);
      if (!latest || latest.sourceIdentity !== descriptor.sourceIdentity || latest.dataHash !== descriptor.dataHash || latest.inputHash !== descriptor.inputHash) throw new HttpError(409, '共享领取后输入发生变化，未发送模型请求');
    }
    if (action === 'transcription') {
      const source = (await sourceFor(root, sourceId)).source;
      const input = await fingerprint(root, source);
      await liveAnalysis.startTranscription(root, sourceId, current.retry && body.retryAcknowledged === true, serviceIdentity(current.service), `${input.size}:${input.mtimeMs}:${input.ctimeMs}:${input.ino}`);
      completion = liveAnalysis.wait(root, sourceId);
    } else if (action === 'analysis') {
      await liveAnalysis.startAnalysis(root, { ...current.scope, sourceId, rerun: current.rerun || current.newVersion, ...(current.newVersion ? { draftKey: descriptor.taskKey } : {}), retryFailed: current.retry, expectedInputIdentity: current.inputIdentity, ...(current.visual?.enabled && current.visual.requestCount ? { expectedVisualIdentity: current.visual.identity } : {}) });
      completion = liveAnalysis.wait(root, sourceId, current.scope?.productId, current.scope?.intervalId);
    } else {
      const before = (await readProductAnalysis(root)).analysis;
      const localRetry = current.retry && ['failed', 'running'].includes((await discovery.view(root, sourceId)).status);
      if (sharedAttempt) discoveryActivity = await sharedAnalysis.watchDiscovery(descriptor, sharedAttempt.attemptId);
      await discovery.start(root, { sourceId, retry: localRetry, rerun: current.rerun || current.newVersion, ...(current.newVersion ? { draftKey: descriptor.taskKey } : {}), expectedInputIdentity: current.inputIdentity }, discoveryActivity?.check);
      completion = (async () => {
        await discovery.wait(root, sourceId);
        if (!current.newVersion) await applyFirstDiscovery(root, sourceId, before);
      })();
    }
    } catch (error) {
      try { if (sharedAttempt) await sharedAnalysis.fail(descriptor, sharedAttempt.attemptId).catch(() => {}); }
      finally { await discoveryActivity?.stop(); }
      throw error;
    }
    if (sharedAttempt) completion = Promise.resolve(completion).then(async () => {
      try {
        const reviewRequired = action === 'transcription' && (await liveAnalysis.view(root, sourceId)).transcription.code === 'ASR_BOUNDARY_REVIEW';
        if (reviewRequired) {
          let artifact;
          try { artifact = await readExistingTranscriptArtifact(root, source); } catch { /* Preserve the existing review lock when raw segments are not complete/verified. */ }
          if (artifact) await sharedAnalysis.complete(root, descriptor, sharedAttempt.attemptId, { ...artifact.payload, count: artifact.summary.rawCueCount }, current.service);
          else await sharedAnalysis.markReview(descriptor, sharedAttempt.attemptId);
        }
        else await publishResult(root, source, current, descriptor, sharedAttempt.attemptId);
      }
      catch { if (!['publish-pending', 'local-review'].includes((await sharedAnalysis.status(root, sourceId))?.mode)) await sharedAnalysis.fail(descriptor, sharedAttempt.attemptId); }
    });
    const settled = Promise.resolve(completion).finally(() => discoveryActivity?.stop()).catch(() => {}).finally(() => { if (running.get(key)?.promise === settled) running.delete(key); });
    running.set(key, { identity: current.identity, promise: settled });
    return { plan: current, accepted: true, sourceId };
  }
  async function executePreparation(root, body) {
    if (body.confirmed !== true) throw new HttpError(400, '请确认本次转写拆品');
    const current = await plan(root, body.plan);
    if (current.identity !== body.plan.identity) throw new HttpError(409, '素材或服务配置已变化，请重新确认转写拆品');
    if (!current.enabled) throw new HttpError(403, current.error || '转写拆品服务尚未配置');
    if (current.retryRequired && (!current.retry || body.retryAcknowledged !== true)) throw new HttpError(409, '上次请求未完成，请明确重试');
    const firstPlan = await plan(root, { ...current, prepare: false });
    if (firstPlan.inputIdentity !== current.inputIdentity || hash(firstPlan.shared ?? null) !== hash(current.shared ?? null) || hash(serviceIdentity(firstPlan.service)) !== hash(serviceIdentity(current.service))) throw new HttpError(409, '共享任务、素材或服务配置已变化，请重新确认转写拆品');
    const sourceId = current.sourceId, key = `${root}\0${sourceId}`;
    const before = (await readProductAnalysis(root)).analysis;
    const state = { version: 1, id: randomUUID(), sourceId, createdAt: new Date().toISOString(), status: 'running', phase: current.action };
    const work = (async () => {
      try {
        await writeProductPreparationState(root, state);
        const stage = async next => {
          await executeInner(root, { confirmed: true, plan: next, retryAcknowledged: body.retryAcknowledged });
          await running.get(key)?.promise;
        };
        await stage(firstPlan);
        if (current.action === 'transcription') {
          const live = await liveAnalysis.view(root, sourceId);
          if (live.transcription.status !== 'complete') throw new HttpError(409, live.transcription.error || '转写未完成，拆品尚未开始');
          const check = await plan(root, { sourceId, action: 'transcription' });
          if (check.inputIdentity !== current.inputIdentity || hash(await discovery.sharedContract()) !== current.nextStage.contractIdentity) throw new HttpError(409, '素材或拆品服务配置已变化，已保存转写，请重新确认拆品');
          state.phase = 'discovery'; await writeProductPreparationState(root, state);
          const next = await plan(root, { sourceId, action: 'discovery', retry: current.retry });
          if (hash(serviceIdentity(next.service)) !== hash(serviceIdentity(current.nextStage.service))) throw new HttpError(409, '拆品服务已变化，请重新确认');
          await stage(next);
        }
        const split = await discovery.view(root, sourceId);
        if (split.status !== 'complete' || split.stale !== false) throw new HttpError(409, split.error || '拆品未完成，已有结果保留');
        await applyFirstDiscovery(root, sourceId, before);
        state.status = 'complete'; state.phase = 'ready';
      } catch (error) {
        state.status = 'failed'; state.error = error instanceof HttpError ? error.message : '转写拆品未完成，已完成的结果保留，请查看任务状态后继续。';
      }
      state.finishedAt = new Date().toISOString();
      await writeProductPreparationState(root, state);
    })().finally(() => preparing.delete(key));
    preparing.set(key, { identity: current.identity, promise: work });
    void work.catch(() => {});
    return { plan: current, accepted: true, sourceId };
  }
  async function execute(root, body) {
    if (body?.confirmed !== true || !actions.includes(body.plan?.action) || typeof body.plan?.sourceId !== 'string') throw new HttpError(400, '请先确认本阶段请求');
    const sourceKey = `${root}\0${body.plan.sourceId}`;
    const key = workflowLockKey(root, body.plan), identity = body.plan.identity;
    if (adopting.has(sourceKey)) throw new HttpError(409, '当前正在采用共享版本，请等待保存完成');
    // The same confirmed plan (same lock key + identity) joins the in-flight work first; only a different task is blocked.
    const pending = starting.get(key);
    if (pending) { if (pending.identity !== identity) throw new HttpError(409, '此素材已有其他任务'); return pending.promise; }
    const active = running.get(key);
    if (active) { if (active.identity !== identity) throw new HttpError(409, '此素材已有其他任务'); return { accepted: true, sourceId: body.plan.sourceId }; }
    const sourceBlocked = body.plan.action === 'analysis'
      ? (starting.has(sourceKey) || running.has(sourceKey))
      : (hasActiveKey(starting, root, body.plan.sourceId) || hasActiveKey(running, root, body.plan.sourceId));
    if (sourceBlocked) throw new HttpError(409, '此素材已有其他任务');
    const preparation = preparing.get(sourceKey);
    if (preparation) { if (preparation.identity !== identity) throw new HttpError(409, '此素材正在转写拆品'); return { accepted: true, sourceId: body.plan.sourceId }; }
    const promise = executeInner(root, body).finally(() => starting.delete(key));
    starting.set(key, { identity, promise }); return promise;
  }
  async function bindTranscript(root, body) {
    if (body?.sourceConfirmed !== true || !['vtt', 'cache'].includes(body.kind)) throw new HttpError(400, '请先核对字幕来源、时长和覆盖范围');
    const { source } = await sourceFor(root, body.sourceId), binding = await bindingFor(root, source);
    if (!binding || binding.kind !== body.kind || binding.identity !== body.identity) throw new HttpError(409, '素材或字幕已变化，请重新核对');
    await (body.kind === 'vtt' ? confirmProductTranscript : confirmCachedProductTranscript)(root, source, { sourceConfirmed: true, durationMs: source.durationMs });
    return status(root, source.id);
  }
  async function publishShared(root, body) {
    if (body?.confirmed !== true || !sharedAnalysis) throw new HttpError(400, '请确认补保存共享结果');
    const { source, analysis } = await sourceFor(root, body.sourceId);
    const pending = await sharedAnalysis.status(root, body.sourceId);
    if (pending?.taskKey === body.taskKey && pending.mode === 'retry-required') {
      const recovery = await plan(root, { sourceId: source.id, action: pending.action, ...pending.scope, newVersion: pending.newVersion === true });
      if (recovery.shared?.recoverCached) {
        const descriptor = await sharedFor(root, source, analysis, recovery.action, recovery.scope, false, recovery.newVersion);
        await publishResult(root, source, recovery, descriptor, descriptor.attemptId, true);
        return status(root, source.id);
      }
    }
    const descriptor = pending?.taskKey === body.taskKey && pending.newVersion
      ? await sharedFor(root, source, analysis, pending.action, pending.scope, false, true) : null;
    await sharedAnalysis.publish(root, body.sourceId, body.taskKey);
    if (descriptor) await activatePublishedAnalysis(root, source, descriptor);
    await productLayout.sync(root, source.id, { publish: true }).catch(() => {});
    return status(root, body.sourceId);
  }
  async function sharedVersions(root, sourceId) {
    const { source, analysis } = await sourceFor(root, sourceId);
    if (!sharedAnalysis) return { groups: [] };
    const applied = [...(analysis.discoveryApplied ?? [])];
    const pendingAdoptions = await sharedAnalysis.pendingAdoptions(root, sourceId);
    for (const pending of pendingAdoptions) {
      try {
        if (pending.descriptor.action === 'analysis') {
          const scope = pending.descriptor.localScope, live = await liveAnalysis.view(root, sourceId, scope.intervalId, scope.productId, scope);
          if (live.analysis.currentRunId === pending.runId) applied.push({ sourceId, runId: pending.runId });
        } else if (pending.descriptor.action === 'transcription') {
          const transcript = await readTranscript(root, source);
          if (!transcript?.localReconciled && hash({ cues: transcript?.cues, words: transcript?.words ?? [] }) === hash(pending.snapshot.payload)) applied.push({ sourceId, runId: pending.runId });
        }
      } catch { /* A pending adoption stays pinned until its effective results can be verified. */ }
    }
    await sharedAnalysis.reconcileAdoptions(root, sourceId, applied, source);
    if (pendingAdoptions.some(pending => applied.some(item => item.sourceId === sourceId && item.runId === pending.runId))) await productLayout.sync(root, sourceId, { publish: true }).catch(() => {});
    return sharedAnalysis.versions(root, sourceId);
  }
  async function adoptShared(root, body) {
    const key = `${root}\0${body?.sourceId}`;
    if (adopting.has(key) || hasActiveKey(starting, root, body?.sourceId) || hasActiveKey(running, root, body?.sourceId) || preparing.has(key)) throw new HttpError(409, '当前直播正在保存或分析，请稍后采用新版');
    adopting.add(key);
    try { return await adoptSharedReserved(root, body); } finally { adopting.delete(key); }
  }
  async function adoptSharedReserved(root, body) {
    if (body?.confirmed !== true || !sharedAnalysis || !actions.includes(body.action)) throw new HttpError(400, '请明确确认采用共享版本');
    const key = `${root}\0${body.sourceId}`;
    if (hasActiveKey(starting, root, body.sourceId) || hasActiveKey(running, root, body.sourceId) || preparing.has(key)) throw new HttpError(409, '当前直播任务未结束，请稍后采用新版');
    const { source, analysis } = await sourceFor(root, body.sourceId);
    const catalog = await sharedVersions(root, source.id);
    const group = catalog.groups.find(g => g.action === body.action && (g.intervalId ?? null) === (body.intervalId ?? null));
    if (!group) throw new HttpError(409, '此直播或商品段没有可采用的共享版本');
    const selection = await sharedAnalysis.adoption(root, source.id, group.familyKey, body.versionTaskKey, body.expectedCurrentSha);
    await sharedAnalysis.validateSource(root, source, selection.descriptor);
    const transcript = body.action !== 'transcription' ? await readTranscript(root, source) : null;
    const selected = body.action === 'analysis' ? productTranscriptRange(transcript, group.scope, source.durationMs) : null;
    const data = body.action === 'transcription' ? null : selected ? { cues: selected.segments, cueIndices: selected.cueIndices } : transcript.cues;
    if (hash(data) !== selection.snapshot.dataHash) throw new HttpError(409, '新版输入与当前转写或商品范围不同；请保留人工修改并先核对');
    const manual = (analysis.manualEdits ?? []).some(edit => edit.action === 'manual-save' && edit.sourceIds.includes(source.id));
    if (body.action === 'discovery') {
      const imported = await discovery.importShared(root, source.id, selection.snapshot.payload, selection.result, { adopt: true });
      if (manual) {
        await sharedAnalysis.pendingAdoption(root, selection, imported.runId);
        return { needsReview: true, runId: imported.runId, reason: '新版拆品建议待核对；人工修改和旧绑定保留，请核对差异后明确应用', state: await status(root, source.id) };
      }
      await sharedAnalysis.pendingAdoption(root, selection, imported.runId);
      await discovery.apply(root, { sourceId: source.id, runId: imported.runId, expected: analysis, replaceReviewed: true });
    } else if (body.action === 'analysis') {
      const baselinePayload = selection.currentSnapshot.payload;
      const baseline = await analyzeTextStructure({ sourceId: source.id, productId: group.productId, intervalId: group.intervalId, cues: selected.segments, rangeStartMs: group.scope.startMs, rangeEndMs: group.scope.endMs, version: baselinePayload.version, client: async () => ({ candidates: baselinePayload.candidates.map(c => ({ firstCue: selected.cueIndices.indexOf(c.cueRange[0]), lastCue: selected.cueIndices.indexOf(c.cueRange[1]), tags: c.tags, details: c.details })), issues: baselinePayload.issues }) });
      for (const candidate of baseline.candidates) candidate.cueRange = candidate.cueRange.map(index => selected.cueIndices[index]);
      const structure = candidates => candidates.map(c => ({ cueRange: c.cueRange, tags: [...c.tags].sort(), details: c.details, text: c.text, startMs: c.startMs, endMs: c.endMs })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      const localStructureChanged = hash(structure(analysis.candidates.filter(c => c.intervalId === group.intervalId))) !== hash(structure(baseline.candidates));
      if (manual || localStructureChanged) return { needsReview: true, reason: '本直播存在人工商品或结构修改，暂不自动合并新版结构；旧结果和修改已保留' };
      await sharedAnalysis.pendingAdoption(root, selection, `shared-${selection.result.sha256}`);
      await liveAnalysis.importShared(root, source.id, group.scope, selection.snapshot.payload, selection.result, { adopt: true });
    } else {
      const existing = await readTranscript(root, source);
      if (existing?.localReconciled) return { needsReview: true, reason: '字幕有人工接缝修正，不能用共享转写静默覆盖；当前版本保留' };
      await sharedAnalysis.pendingAdoption(root, selection, `transcript-${selection.result.sha256}`);
      await importSharedProductTranscript(root, source, selection.snapshot.payload, selection.result, { adopt: true });
    }
    await sharedAnalysis.commitAdoption(root, selection);
    return { adopted: true, state: await status(root, source.id), ...(body.action === 'transcription' ? { warning: '转写已变化，现有拆品和结构可能需要核对或明确重新分析；未自动请求模型' } : {}) };
  }
  const route = async (req, res, root, rest) => {
    if (!rest.startsWith('product-workflow/')) return false;
    const params = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    if (req.method === 'GET' && rest === 'product-workflow/shared-open') {
      let sharedRead = await readSharedProjectOpen(root);
      try {
        if (!sharedRead?.scopedCache) {
          const synced = await syncProductLayout(root);
          if (synced.changed && sharedRead) sharedRead = { ...sharedRead, readerRevision: 2 };
        }
      } catch (error) {
        sharedRead = { ...(sharedRead ?? { imported: {}, requestCount: 0 }), readerRevision: 2, status: 'review-required', warnings: [error.message] };
      }
      json(res, 200, { sharedRead }); return true;
    }
    if (req.method === 'GET' && rest === 'product-workflow/resume-shared/progress') {
      json(res, 200, readSharedResumeProgress(root, params.sourceId)); return true;
    }
    if (req.method === 'POST' && rest === 'product-workflow/resume-shared') {
      const body = await readJson(req);
      if (body.confirmed !== true) throw new HttpError(400, '请确认补齐已有共享分析');
      if ([...starting.keys(), ...running.keys(), ...preparing.keys()].some(key => key.startsWith(`${root}\0`))) throw new HttpError(409, '当前任务运行中，完成后再补齐共享分析');
      json(res, 200, await withReadScope(() => resumeSharedAnalyses(root, body.sourceId, existingPublication))); return true;
    }
    if (req.method === 'GET' && rest === 'product-workflow/existing-results') { json(res, 200, await existingPublication.inventory(root, params.sourceId)); return true; }
    if (req.method === 'GET' && rest === 'product-workflow/shared-history') { json(res, 200, await existingPublication.catalog(root, params.sourceId)); return true; }
    if (req.method === 'GET' && rest === 'product-workflow/shared-history-preview') { json(res, 200, await existingPublication.preview(root, params)); return true; }
    if (req.method === 'POST' && rest === 'product-workflow/publish-scoped-live-cache') {
      await authorizeTask();
      json(res, 200, await existingPublication.publishScopedLiveCache(root, await readJson(req, 16 << 20))); return true;
    }
    if (req.method === 'POST' && ['existing-publication-plan', 'publish-existing', 'import-history'].some(suffix => rest === `product-workflow/${suffix}`)) {
      const body = await readJson(req), operation = rest.endsWith('/existing-publication-plan') ? existingPublication.plan : rest.endsWith('/publish-existing') ? existingPublication.publish : existingPublication.importResult;
      json(res, 200, await operation(root, body)); return true;
    }
    if (req.method === 'GET' && rest === 'product-workflow/status') { json(res, 200, await status(root, params.sourceId, { includeSegments: false })); return true; }
    if (req.method === 'GET' && rest === 'product-workflow/plan') { json(res, 200, await plan(root, params)); return true; }
    if (req.method === 'GET' && rest === 'product-workflow/shared-versions') { json(res, 200, await sharedVersions(root, params.sourceId)); return true; }
    if (req.method === 'POST' && rest === 'product-workflow/adopt-shared') { json(res, 200, await adoptShared(root, await readJson(req))); return true; }
    if (req.method === 'POST' && rest === 'product-workflow/publish-shared') { json(res, 200, await publishShared(root, await readJson(req))); return true; }
    if (req.method === 'POST' && ['product-workflow/source', 'product-workflow/execute', 'product-workflow/bind-transcript'].includes(rest)) {
      const body = await readJson(req);
      json(res, 200, await (rest.endsWith('/source') ? registerSource : rest.endsWith('/execute') ? execute : bindTranscript)(root, body)); return true;
    }
    return false;
  };
  return Object.assign(route, { syncProductLayout, resumeSharedProject: (root, sourceId) => withReadScope(() => resumeSharedAnalyses(root, sourceId, existingPublication)), openSharedProject: (root, input) => withReadScope(() => openNewSharedProject(root, input, { registerSource, publication: existingPublication, discovery })), refreshSharedProject: root => withReadScope(() => refreshEmptySharedProject(root, { registerSource, publication: existingPublication, discovery })), registerSource, status, plan, execute, bindTranscript, publishShared, sharedVersions, adoptShared, busy: root => [...starting.keys(), ...running.keys(), ...preparing.keys()].some(key => key.startsWith(`${root}\0`)), wait: async (root, sourceId, productId, intervalId) => {
    if (productId && intervalId) {
      const key = `${root}\0${sourceId}\0${productId}\0${intervalId}`;
      await starting.get(key)?.promise;
      await running.get(key)?.promise;
      return;
    }
    const sourceKey = `${root}\0${sourceId}`, prefix = `${sourceKey}\0`;
    await Promise.all([...starting.entries()].filter(([k]) => k === sourceKey || k.startsWith(prefix)).map(([, v]) => v.promise));
    await preparing.get(sourceKey)?.promise;
    await Promise.all([...running.entries()].filter(([k]) => k === sourceKey || k.startsWith(prefix)).map(([, v]) => v.promise));
  } });
}
