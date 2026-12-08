/** Shared plans reuse the public ledger; verified local analyses keep plans in their own project. */
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readProductAnalysis } from './product-analysis.mjs';
import { productSourcePath, readProductTranscript } from './product-transcription.mjs';
import { extractAudioFrameRmsDb } from './audio-cut-refiner.mjs';
import { productTranscriptRange } from './product-transcript-range.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { writeAtomic } from './atomic.mjs';
import { HttpError } from './http.mjs';
import { inspectCompositionInput, enumerateStructureCompositions, STRUCTURE_COMPOSITION_VERSION } from './structure-composition.mjs';
import { mediaReviewCandidatesHash, validateProductMediaReview } from './product-media-review.mjs';
import { visualReviewCandidatesHash, validateProductVisualReview } from './product-visual-review.mjs';
import { structureTranscriptHash, withSavedAnalysisSupplements } from './live-analysis.mjs';
import { hasNumericPriceDigit, isVerifiedPhysicalCut } from './speech-granularity.mjs';
import { combineTextStructureWindows, healMainLectureSubjectAttribution } from './text-structure.mjs';

const schema = 'daocut.structure-plans.v1';
const LEGACY_HEAL_REPLAY_VERSIONS = new Set(['text-structure-v1', 'text-structure-v2']);
const hex = /^[a-f0-9]{64}$/;
const issue = (code, message) => ({ code, message });
const read = async path => { try { return JSON.parse(await readFile(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw new HttpError(409, '结构方案记录无法读取，原文件已保留'); } };
const fileFor = (root, key) => { if (!hex.test(key)) throw new HttpError(400, '结构方案标识无效'); return join(root, '.film', 'structure-plans', `${key}.json`); };
const save = async (root, key, value) => { await mkdir(join(root, '.film', 'structure-plans'), { recursive: true }); await writeAtomic(fileFor(root, key), `${JSON.stringify(value)}\n`); };
const bounds = value => ({ startMs: value.startMs, endMs: value.endMs });
const joinText = lines => lines.reduce((text, line) => text + (/[A-Za-z]$/.test(text) && /^[A-Za-z]/.test(line.text) ? ' ' : '') + line.text, '');
function stripLocalVisualDetails(details) {
  if (!details || typeof details !== 'object') return {};
  if (!('visualTag' in details)) return details;
  const { visualTag: _ignored, ...rest } = details;
  return rest;
}
const canonicalCandidate = candidate => ({ cueRange: candidate.cueRange, tags: [...candidate.tags].sort(), details: stripLocalVisualDetails(candidate.details), composition: candidate.composition });
const LEGACY_MERGE_CONFLICT_NOTES = new Set([
  '同一话术在分窗结果中的商品归属不一致',
  '同一话术在分窗结果中的价格归属不一致',
]);

function isSubsetNumberArray(sub, sup) {
  if (sub === undefined) return true;
  if (!Array.isArray(sub) || !Array.isArray(sup)) return false;
  const supSet = new Set(sup);
  return sub.every(item => supSet.has(item));
}

function isLegacyEvidenceSectionUpgrade(localSec, origSec) {
  if (!localSec && !origSec) return true;
  if (!localSec || !origSec || typeof localSec !== 'object' || typeof origSec !== 'object') return false;
  const { evidence: localEv, contextEvidence: localCtx, ...localRest } = localSec;
  const { evidence: origEv, contextEvidence: origCtx, ...origRest } = origSec;
  if (sharedHash(localRest) !== sharedHash(origRest)) return false;
  return isSubsetNumberArray(localEv, origEv) && isSubsetNumberArray(localCtx, origCtx);
}

/**
 * Match a legacy local `product-analysis.json` candidate against a live-analysis window export
 * upgraded by `mergeCompleteSpeechDuplicate`, permitting only removal of pre-0.2.97 false-conflict
 * notes (`同一话术在分窗结果中的商品/价格归属不一致`) and evidence-array unioning.
 */
function isLegacyDuplicateConflictUpgrade(localCandidate, originalCandidate) {
  if (localCandidate?.origin !== 'ai-text' || !originalCandidate) return false;
  if (sharedHash(localCandidate.cueRange ?? null) !== sharedHash(originalCandidate.cueRange ?? null)) return false;
  if (sharedHash([...(localCandidate.tags ?? [])].sort()) !== sharedHash([...(originalCandidate.tags ?? [])].sort())) return false;
  if (sharedHash(localCandidate.composition ?? null) !== sharedHash(originalCandidate.composition ?? null)) return false;

  const { review: localReview = [], composition: localComp, ...localRest } = localCandidate.details ?? {};
  const { review: origReview = [], composition: origComp, ...origRest } = originalCandidate.details ?? {};
  if (sharedHash(localRest) !== sharedHash(origRest)) return false;
  if (!Array.isArray(localReview) || !Array.isArray(origReview)) return false;
  const origReviewSet = new Set(origReview);
  if (!origReview.every(note => localReview.includes(note))) return false;
  const removedConflictNotes = localReview.filter(note => !origReviewSet.has(note));
  if (!removedConflictNotes.length || !removedConflictNotes.every(note => LEGACY_MERGE_CONFLICT_NOTES.has(note))) return false;

  if (!localComp || !origComp || localComp.contract !== 'complete-speech-v1' || origComp.contract !== 'complete-speech-v1') return false;
  if (localComp.status !== 'pending' || !['confirmed', 'pending'].includes(origComp.status)) return false;
  const { status: _ls, subject: localSubj, price: localPrice, ...localCompRest } = localComp;
  const { status: _os, subject: origSubj, price: origPrice, ...origCompRest } = origComp;
  if (sharedHash(localCompRest) !== sharedHash(origCompRest)) return false;
  return isLegacyEvidenceSectionUpgrade(localSubj, origSubj) && isLegacyEvidenceSectionUpgrade(localPrice, origPrice);
}
const lectureKey = (sourceId, startMs, endMs) => `${sourceId}\0${startMs}\0${endMs}`;
const sameLectureOf = (a, b) => a?.sourceId === b?.sourceId && a?.startMs === b?.startMs && a?.endMs === b?.endMs;
const recoveredOwnerPattern = /^已有话术（商品待核对）(?: \d+–\d+秒)?$/;

function buildAnalysisIndex(analysis) {
  const productsById = new Map((analysis.products ?? []).map(p => [p.id, p]));
  const allRanges = [...(analysis.intervals ?? []), ...(analysis.scopes ?? [])];
  const allRangesById = new Map();
  for (const r of allRanges) if (!allRangesById.has(r.id)) allRangesById.set(r.id, r);
  const visibleIntervalsByLecture = new Map();
  for (const r of analysis.intervals ?? []) {
    if (r.sharedLayoutHidden) continue;
    const key = lectureKey(r.sourceId, r.startMs, r.endMs);
    let list = visibleIntervalsByLecture.get(key);
    if (!list) { list = []; visibleIntervalsByLecture.set(key, list); }
    list.push(r);
  }
  const historiesByLecture = new Map();
  for (const r of analysis.scopes ?? []) {
    if (r.origin !== 'shared-historical') continue;
    const key = lectureKey(r.sourceId, r.startMs, r.endMs);
    let list = historiesByLecture.get(key);
    if (!list) { list = []; historiesByLecture.set(key, list); }
    list.push(r);
  }
  const claimedHistoryIds = new Map();
  for (const r of allRanges) {
    if (r.sharedLayoutHidden || !r.savedResultScopeId) continue;
    let claimers = claimedHistoryIds.get(r.savedResultScopeId);
    if (!claimers) { claimers = new Set(); claimedHistoryIds.set(r.savedResultScopeId, claimers); }
    claimers.add(r.id);
  }
  const candidatesByInterval = new Map();
  const candidatesByScope = new Map();
  for (const c of analysis.candidates ?? []) {
    const ik = `${c.sourceId}\0${c.intervalId}`;
    let ilist = candidatesByInterval.get(ik);
    if (!ilist) { ilist = []; candidatesByInterval.set(ik, ilist); }
    ilist.push(c);
    const sk = `${c.sourceId}\0${c.productId}\0${c.intervalId}`;
    let slist = candidatesByScope.get(sk);
    if (!slist) { slist = []; candidatesByScope.set(sk, slist); }
    slist.push(c);
  }
  // Record the earliest pre-manual-save state per card ID so undo/restore (A -> B -> A or range restore) recovers cleanly.
  const manualBaselines = new Map();
  for (const edit of analysis.manualEdits ?? []) {
    if (edit?.action !== 'manual-save') continue;
    const beforeMap = new Map();
    for (const r of edit.before?.intervals ?? []) if (r?.id) beforeMap.set(r.id, r);
    const touchedIds = new Set(beforeMap.keys());
    for (const r of edit.after?.intervals ?? []) if (r?.id) touchedIds.add(r.id);
    for (const id of touchedIds) {
      if (!manualBaselines.has(id)) manualBaselines.set(id, { edited: true, baseline: beforeMap.get(id) ?? null });
    }
  }
  return { productsById, allRanges, allRangesById, visibleIntervalsByLecture, historiesByLecture, claimedHistoryIds, candidatesByInterval, candidatesByScope, manualBaselines };
}

function getAnalysisIndex(analysis, cache) {
  let index = cache?.indexMap?.get(analysis);
  if (!index) {
    index = buildAnalysisIndex(analysis);
    if (cache?.indexMap) cache.indexMap.set(analysis, index);
  }
  return index;
}

function manualEditBaseline(analysis, cardId, index) {
  return index.manualBaselines.get(cardId) ?? { edited: false, baseline: null };
}

function createReadCache() {
  return {
    analysisPromise: null,
    indexMap: new WeakMap(),
    liveBySource: new Map(),
    sharedByRoot: new Map(),
    transcriptBySource: new Map(),
  };
}

async function loadLiveAnalysis(root, sourceId, cache) {
  let work = cache.liveBySource.get(sourceId);
  if (!work) {
    work = readFile(join(root, '.film', 'live-analysis', `${sharedHash(sourceId)}.json`), 'utf8')
      .then(text => ({ data: JSON.parse(text), error: null }))
      .catch(error => error?.code === 'ENOENT' ? { data: null, error: null } : { data: null, error });
    cache.liveBySource.set(sourceId, work);
  }
  return work;
}

async function loadSharedReceipts(root, cache) {
  let work = cache.sharedByRoot.get(root);
  if (!work) {
    work = (async () => {
      const dir = join(root, '.film', 'shared-analysis');
      const names = await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      const byLecture = new Map();
      const corruptFiles = [];
      for (const name of names.filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
        let rawRecord;
        try { rawRecord = JSON.parse(await readFile(join(dir, name), 'utf8')); }
        catch (error) { corruptFiles.push({ name, error }); continue; }
        if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)
          || (rawRecord.previousVersions !== undefined && (!Array.isArray(rawRecord.previousVersions)
            || rawRecord.previousVersions.some(v => !v || typeof v !== 'object' || Array.isArray(v))))) {
          corruptFiles.push({ name, sourceId: rawRecord?.sourceId, sha256: rawRecord?.result?.sha256, error: new Error('结构方案历史记录格式无效') });
          continue;
        }
        const entries = [
          rawRecord,
          ...(rawRecord.previousVersions ?? []).map(version => ({ ...version, sourceId: rawRecord.sourceId, status: 'complete' })),
        ];
        for (const saved of entries) {
          const snapshot = saved?.snapshot;
          if (!saved?.sourceId || saved.status !== 'complete' || snapshot?.action !== 'analysis'
            || !Number.isFinite(snapshot.scope?.startMs) || !Number.isFinite(snapshot.scope?.endMs)) continue;
          const sha = saved.result?.sha256;
          const validIntegrity = Boolean(saved.result && typeof sha === 'string'
            && sharedHash(snapshot) === sha
            && snapshot.taskKey === saved.descriptor?.taskKey
            && snapshot.sourceIdentity === saved.descriptor?.sourceIdentity);
          const validDetachedSnapshot = Boolean(
            !saved.descriptor?.localScope
            && snapshot.sourceIdentity === sharedHash(snapshot.source ?? null)
            && snapshot.taskKey === sharedHash({ source: snapshot.source, action: 'analysis', scope: bounds(snapshot.scope) })
          );
          const k = lectureKey(saved.sourceId, snapshot.scope.startMs, snapshot.scope.endMs);
          let list = byLecture.get(k);
          if (!list) { list = []; byLecture.set(k, list); }
          list.push({ saved, sha, fileName: name, validIntegrity, validDetachedSnapshot });
        }
      }
      return { byLecture, corruptFiles };
    })();
    cache.sharedByRoot.set(root, work);
  }
  return work;
}

// Older shared layouts omitted the result link when the import had a separate,
// generated owner. The underlying workflow keys a lecture by source and exact range.
function inspectDetachedHistory(analysis, card, index = buildAnalysisIndex(analysis)) {
  const key = lectureKey(card.sourceId, card.startMs, card.endMs);
  const histories = index.historiesByLecture.get(key) ?? [];
  const sameIntervals = index.visibleIntervalsByLecture.get(key) ?? [];
  const baseState = manualEditBaseline(analysis, card.id, index);
  const manualChanged = baseState.edited && (!baseState.baseline || !sameLectureOf(baseState.baseline, card) || baseState.baseline.productId !== card.productId);
  if (card.kind || card.joinedScopeIds?.length || card.savedResultScopeId || card.sharedLayoutHidden) return null;
  if (card.scopeStatus !== 'confirmed') {
    return histories.length > 0 ? { status: 'reason', code: 'UNCONFIRMED_SCOPE', message: '该讲解段商品归属尚未确认，已有历史话术已保留；确认归属后可关联查看。' } : null;
  }
  const layout = analysis.sharedLayouts?.[card.sourceId];
  if (!card.sharedOriginalId || !layout?.rangeIds?.includes(card.id) || !layout.productIds?.includes(card.productId)) {
    if (histories.length > 0 && manualChanged) {
      return { status: 'reason', code: 'MANUAL_EDIT_CHANGED', message: '该讲解段已修改商品归属或时间范围，未自动套用其他商品的已有话术；恢复原归属与范围后可重新关联。' };
    }
    return null;
  }
  if (manualChanged) {
    return histories.length > 0 ? { status: 'reason', code: 'MANUAL_EDIT_CHANGED', message: '该讲解段已修改商品归属或时间范围，未自动套用其他商品的已有话术；恢复原归属与范围后可重新关联。' } : null;
  }
  if (sameIntervals.length !== 1) {
    return histories.length > 0 ? { status: 'reason', code: 'DUPLICATE_LECTURE_CARD', message: '当前视频同一时段存在多张商品讲解卡，为防串卡未自动关联历史话术；请在「待确认的已有分析」中核对。' } : null;
  }
  if (histories.length > 1) {
    return { status: 'reason', code: 'MULTIPLE_HISTORIES', message: '同一时间段存在多份历史分析版本，无法唯一确定默认结果；请在「待确认的已有分析」中核对。' };
  }
  if (!histories.length) return null;
  const history = histories[0], owner = index.productsById.get(history.productId);
  if (history.originalScopeId && history.originalScopeId !== card.id) {
    return { status: 'reason', code: 'ALREADY_CLAIMED', message: '该时段历史话术已对应另一张原始讲解卡，未自动关联到当前卡。' };
  }
  if (history.kind !== 'historical-analysis' || !history.confirmed || !history.sharedLayoutHidden || history.savedResultScopeId
    || !owner?.sharedLayoutHidden || owner.joinedInto || !recoveredOwnerPattern.test(owner.name)) return null;
  const claimers = index.claimedHistoryIds.get(history.id);
  if (claimers && [...claimers].some(id => id !== card.id)) {
    return { status: 'reason', code: 'ALREADY_CLAIMED', message: '该时段历史话术已被其他商品卡使用，未自动关联到当前卡。' };
  }
  return { status: 'matched', history };
}

function detachedHistory(analysis, card, index = buildAnalysisIndex(analysis)) {
  const result = inspectDetachedHistory(analysis, card, index);
  return result?.status === 'matched' ? result.history : undefined;
}

function noticeFromInput(input) {
  const first = input?.issues?.[0];
  if (!first) return null;
  if (first.code === 'PUBLIC_BASELINE_CORRUPT' || first.code === 'LOCAL_ANALYSIS_CORRUPT') {
    return { code: 'RECEIPT_CORRUPT', message: '对应的历史分析或回执文件损坏，暂未自动关联；请检查「待确认的已有分析」或刷新共享分析。' };
  }
  if (first.code === 'PUBLIC_BASELINE_REQUIRED' || first.code === 'PUBLIC_BASELINE_INVALID') {
    return { code: 'RECEIPT_MISSING_OR_AMBIGUOUS', message: '找到对应时段的已有分析，但共享回执缺失或存在多个版本，需核对后启用。' };
  }
  if (['PRIVATE_TRANSCRIPT', 'PRIVATE_CANDIDATES', 'TRANSCRIPT_REQUIRED', 'CUE_PROVENANCE_REQUIRED', 'LOCAL_ANALYSIS_REQUIRED'].includes(first.code)) {
    return { code: 'PRIVATE_OR_MODIFIED', message: '本机字幕、话术范围或分析状态与原记录不一致，为防覆盖个人修改未自动关联。' };
  }
  return null;
}

/** Read-only recovery links and non-persisted diagnostic notices for skipped auto-association. */
export async function readProductRecoveryState(root, analysis, readTranscript = readProductTranscript) {
  const recoveredResults = {};
  const recoveryNotices = {};
  if (!analysis || !Array.isArray(analysis.intervals)) return { recoveredResults, recoveryNotices };
  const cache = createReadCache();
  cache.analysisPromise = Promise.resolve({ analysis });
  const index = getAnalysisIndex(analysis, cache);
  const reader = createStructurePlanInputReader({
    readAnalysis: () => ({ analysis }),
    readTranscript: (dir, source) => {
      if (!cache.transcriptBySource.has(source.id)) cache.transcriptBySource.set(source.id, readTranscript(dir, source));
      return cache.transcriptBySource.get(source.id);
    },
  });
  for (const card of analysis.intervals) {
    if (card.sharedLayoutHidden) continue;
    const ownCandidates = index.candidatesByScope.get(`${card.sourceId}\0${card.productId}\0${card.id}`);
    if (ownCandidates?.length) continue;
    const key = lectureKey(card.sourceId, card.startMs, card.endMs);
    const sameIntervals = index.visibleIntervalsByLecture.get(key) ?? [];
    const histories = index.historiesByLecture.get(key) ?? [];
    const sameProductHistories = histories.filter(h => h.productId === card.productId && h.kind === 'historical-analysis' && h.confirmed);
    const baseState = manualEditBaseline(analysis, card.id, index);
    if (card.joinedScopeIds?.length) {
      const partHasHistory = card.joinedScopeIds.some(id => {
        const part = index.allRangesById.get(id);
        return part && (Boolean(part.savedResultScopeId) || Boolean(detachedHistory(analysis, part, index)));
      });
      if (partHasHistory || histories.length > 0) {
        try {
          const input = await reader(root, { sourceId: card.sourceId, productId: card.productId, intervalId: card.id }, false, cache);
          if (!['shared', 'local'].includes(input.visibility)) {
            recoveryNotices[card.id] = { code: 'JOINED_LECTURE', message: input.issues?.[0]?.message ?? '连接后的讲解需先读取并核对各原范围的已保存分析，未自动合并套用旧结构。' };
          }
        } catch {
          recoveryNotices[card.id] = { code: 'RECEIPT_CORRUPT', message: '连接讲解的部分历史分析记录损坏或无法读取，未自动关联。' };
        }
      }
      continue;
    }
    if (card.savedResultScopeId) {
      if (baseState.edited && (!baseState.baseline || !sameLectureOf(baseState.baseline, card) || baseState.baseline.productId !== card.productId)) {
        recoveryNotices[card.id] = { code: 'MANUAL_EDIT_CHANGED', message: '该讲解段已修改商品归属或时间范围，未继续沿用原商品的已有话术；恢复原归属与范围后可重新关联。' };
      }
      continue;
    }
    const restoredLinkId = baseState.edited && baseState.baseline?.savedResultScopeId
      && sameLectureOf(baseState.baseline, card) && baseState.baseline.productId === card.productId && sameIntervals.length === 1
      ? baseState.baseline.savedResultScopeId : null;
    if (restoredLinkId) {
      try {
        const input = await reader(root, { sourceId: card.sourceId, productId: card.productId, intervalId: card.id }, false, cache);
        if (input.visibility === 'shared' && input.context.intervalId === restoredLinkId) {
          recoveredResults[card.id] = restoredLinkId;
          continue;
        }
        const mapped = noticeFromInput(input);
        if (mapped) { recoveryNotices[card.id] = mapped; continue; }
      } catch {
        recoveryNotices[card.id] = { code: 'RECEIPT_CORRUPT', message: '关联的原始分析记录无法读取或已损坏，暂未自动关联。' };
        continue;
      }
    }
    const detached = inspectDetachedHistory(analysis, card, index);
    if (detached?.status === 'reason') {
      recoveryNotices[card.id] = { code: detached.code, message: detached.message };
      continue;
    }
    if (detached?.status === 'matched') {
      try {
        const input = await reader(root, { sourceId: card.sourceId, productId: card.productId, intervalId: card.id }, false, cache);
        if (input.visibility === 'shared' && input.context.intervalId === detached.history.id) {
          recoveredResults[card.id] = detached.history.id;
        } else {
          const mapped = noticeFromInput(input);
          if (mapped) recoveryNotices[card.id] = mapped;
        }
      } catch {
        recoveryNotices[card.id] = { code: 'RECEIPT_CORRUPT', message: '关联的原始分析记录无法读取或已损坏，暂未自动关联。' };
      }
      continue;
    }
    if (sameProductHistories.length > 1) {
      recoveryNotices[card.id] = { code: 'MULTIPLE_HISTORIES', message: '当前商品同时间段存在多份历史分析，未自动覆盖，请核对使用哪一版。' };
    } else if (sameProductHistories.length === 1) {
      try {
        const input = await reader(root, { sourceId: card.sourceId, productId: card.productId, intervalId: card.id }, false, cache);
        if (input.visibility !== 'shared' && input.visibility !== 'local') {
          const mapped = noticeFromInput(input);
          if (mapped) recoveryNotices[card.id] = mapped;
        }
      } catch {
        recoveryNotices[card.id] = { code: 'RECEIPT_CORRUPT', message: '该时段历史分析或回执文件无法读取，未自动关联。' };
      }
    }
  }
  return { recoveredResults, recoveryNotices };
}

/** Read-only display hints, kept outside the editable product document. */
export async function readRecoveredProductResults(root, analysis, readTranscript = readProductTranscript) {
  const { recoveredResults } = await readProductRecoveryState(root, analysis, readTranscript);
  return recoveredResults;
}

const PROP_PRICE_CN_RE = /(?:[零一二两三四五六七八九十百千万]+\s*[块元])/u;

function extractDistinctProductTerms(name) {
  return String(name ?? '')
    .replace(/(?:抖音|工厂|清仓|清货|爆款|热卖|新款|特价|福利|推荐|同款|男女|通用|装|件|条|套|支|盒|瓶|袋)/gu, ' ')
    .match(/[\u4e00-\u9fa5]{2,4}|[a-z0-9]{2,}/giu) ?? [];
}

/**
 * Unblock `scopeStatus === 'uncertain'` lectures that are genuinely dominated by the current product
 * (>= 8 self units, >= 75% self ratio, valid current price, coherent halves), while keeping mixed no-price segments blocked.
 */
export function isDominantConfirmedProductLecture(product, interval, candidates = []) {
  if (!product || !interval || interval.scopeStatus !== 'uncertain') return false;
  const scoped = (candidates ?? []).filter(c => c.sourceId === interval.sourceId && c.intervalId === interval.id && c.productId === product.id);
  if (scoped.length < 8) return false;
  const selfUnits = scoped.filter(c => c.details?.composition?.subject?.kind === 'self');
  const comparisonUnits = scoped.filter(c => c.details?.composition?.subject?.kind === 'comparison');
  const otherUnits = scoped.filter(c => c.details?.composition?.subject?.kind === 'other');
  const attributed = scoped.filter(c => ['self', 'comparison', 'other'].includes(c.details?.composition?.subject?.kind));
  const selfRatio = attributed.length ? (selfUnits.length / attributed.length) : 0;
  const onTopicRatio = attributed.length ? ((selfUnits.length + comparisonUnits.length) / attributed.length) : 0;
  const otherRatio = attributed.length ? (otherUnits.length / attributed.length) : 1;
  const usedComparisonRelaxation = selfRatio < 0.75;
  const ratioOk = !usedComparisonRelaxation || (onTopicRatio >= 0.80 && selfRatio >= 0.65 && otherRatio <= 0.20);
  if (selfUnits.length < 8 || !attributed.length || !ratioOk) return false;
  const hasCurrent = scoped.some(c => ['self', 'comparison'].includes(c.details?.composition?.subject?.kind)
    && c.details?.composition?.price?.kind === 'current'
    && Array.isArray(c.details.composition.price.evidence) && c.details.composition.price.evidence.length > 0);
  if (!hasCurrent) return false;
  const mid = interval.startMs + Math.floor((interval.endMs - interval.startMs) / 2);
  const firstHalfSelf = selfUnits.filter(c => c.startMs < mid);
  const secondHalfSelf = selfUnits.filter(c => c.startMs >= mid);
  if (usedComparisonRelaxation && (firstHalfSelf.length < 2 || secondHalfSelf.length < 2)) return false;
  if (firstHalfSelf.length >= 2 && secondHalfSelf.length >= 2) {
    const terms = extractDistinctProductTerms(product.name);
    if (terms.length) {
      const firstHits = firstHalfSelf.some(c => terms.some(t => String(c.text ?? '').includes(t)));
      const secondHits = secondHalfSelf.some(c => terms.some(t => String(c.text ?? '').includes(t)));
      if (!firstHits && !secondHits) return true;
      return firstHits && secondHits;
    }
  }
  return true;
}

function buildUncertainCrossProductRejectIds(product, interval, candidates, analysis) {
  if (interval?.scopeStatus !== 'uncertain') return [];
  const ownTerms = new Set(extractDistinctProductTerms(product?.name));
  const adjacentIntervals = (analysis?.intervals ?? [])
    .filter(item => item.sourceId === interval.sourceId && item.productId !== product.id && item.endMs <= interval.startMs && (interval.startMs - item.endMs) <= 120_000)
    .sort((a, b) => b.endMs - a.endMs);
  const adjNames = adjacentIntervals.map(item => analysis.products?.find(p => p.id === item.productId)?.name).filter(Boolean);
  const adjTerms = [...new Set(adjNames.flatMap(extractDistinctProductTerms).filter(t => t.length >= 2 && !ownTerms.has(t)))];
  const boundaryMs = interval.startMs + 35_000;
  const rejectIds = [];
  for (const cand of candidates) {
    const subj = cand.details?.composition?.subject?.kind;
    const text = String(cand.text ?? '');
    if (subj === 'unknown' && (hasNumericPriceDigit(text) || PROP_PRICE_CN_RE.test(text))) {
      rejectIds.push(cand.id);
      continue;
    }
    if (cand.startMs < boundaryMs && adjTerms.length && adjTerms.some(t => text.includes(t)) && ![...ownTerms].some(t => text.includes(t))) {
      rejectIds.push(cand.id);
    }
  }
  return rejectIds;
}

/** Public inputs stay hash-pinned. A completed local result can compose locally, never authorize publication. */
export function needsProductScopeConfirmation(product, interval, candidates = []) {
  // A saved interval already represents an assigned lecture (legacy discovery
  // kept mixed/uncertain ranges in unassigned). Product identity uncertainty
  // controls naming/merging, not whether this lecture may be composed locally.
  if (!product || !interval) return true;
  if (interval.scopeStatus !== 'uncertain') return false;
  return !isDominantConfirmedProductLecture(product, interval, candidates);
}

const MAX_SCOPED_AUDIO_RMS_CACHE = 32;
const MAX_SCOPED_AUDIO_RMS_SPAN_MS = 15 * 60_000;
const scopedAudioRmsCache = new Map();

async function readScopedAudioRms(root, source, scope) {
  const startMs = Number(scope?.startMs);
  const endMs = Number(scope?.endMs);
  if (!root || !source?.assetPath || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  const spanStart = Math.max(0, Math.floor(startMs - 500));
  const spanEnd = Math.ceil(endMs + 500);
  if (spanEnd - spanStart > MAX_SCOPED_AUDIO_RMS_SPAN_MS) return null;
  let absPath;
  try {
    absPath = await productSourcePath(root, source.assetPath);
  } catch {
    return null;
  }
  const cacheKey = `${absPath}\0${spanStart}\0${spanEnd}`;
  if (scopedAudioRmsCache.has(cacheKey)) {
    const hit = scopedAudioRmsCache.get(cacheKey);
    scopedAudioRmsCache.delete(cacheKey);
    scopedAudioRmsCache.set(cacheKey, hit);
    return hit;
  }
  const pending = extractAudioFrameRmsDb(absPath, {
    startMs: spanStart,
    endMs: spanEnd,
    timeoutMs: 20_000,
  }).catch(() => null).then((res) => {
    if (!res) scopedAudioRmsCache.delete(cacheKey);
    return res;
  });
  scopedAudioRmsCache.set(cacheKey, pending);
  while (scopedAudioRmsCache.size > MAX_SCOPED_AUDIO_RMS_CACHE) {
    const oldestKey = scopedAudioRmsCache.keys().next().value;
    if (oldestKey === undefined) break;
    scopedAudioRmsCache.delete(oldestKey);
  }
  return pending;
}

export function createStructurePlanInputReader({ readAnalysis = readProductAnalysis, readTranscript = readProductTranscript, liveAnalysis } = {}) {
  return async function readInput(root, request, detached = false, cache = createReadCache()) {
    cache.analysisPromise ??= Promise.resolve(readAnalysis(root));
    const { analysis } = await cache.analysisPromise;
    const index = getAnalysisIndex(analysis, cache);
    const source = analysis.sources.find(item => item.id === request?.sourceId);
    if (!source) throw new HttpError(404, '找不到原片');
    if ((request?.includeAllIntervals === true || request?.intervalId === '__all__') && request?.productId) {
      const product = index.productsById.get(request.productId)?.sourceIds.includes(source.id) ? index.productsById.get(request.productId) : undefined;
      const productIntervals = (analysis.intervals ?? [])
        .filter(item => item.sourceId === source.id && item.productId === request.productId && !item.sharedLayoutHidden && !item.joinedScopeIds?.length)
        .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
      if (!product || !productIntervals.length) {
        return { source, context: { sourceId: source.id, productId: request.productId, intervalId: '__all__' }, visibility: 'unavailable', issues: [issue('UNCONFIRMED_PRODUCT_SCOPE', '请先在左侧选择一个已保存的商品讲解段')] };
      }
      if (productIntervals.length === 1) {
        return readInput(root, { ...request, intervalId: productIntervals[0].id, includeAllIntervals: false }, detached, cache);
      }
      const parts = await Promise.all(productIntervals.map(part => readInput(root, { sourceId: source.id, productId: part.productId, intervalId: part.id }, detached, cache)));
      const readyParts = parts.filter(part => ['local', 'shared'].includes(part.visibility) && part.engineInput);
      if (!readyParts.length) {
        return { source, context: { sourceId: source.id, productId: product.id, intervalId: '__all__' }, visibility: 'unavailable', issues: parts.flatMap(p => p.issues ?? []) };
      }
      const readyIntervals = readyParts.map(part => part.scope);
      const scope = { sourceId: source.id, productId: product.id, intervalId: '__all__', startMs: readyIntervals[0].startMs, endMs: readyIntervals.at(-1).endMs };
      const context = { ...scope, intervalIds: readyIntervals.map(item => item.intervalId) };
      const combinedSegments = [], combinedCueIndices = [], seenCueIndices = new Set();
      for (const part of readyParts) {
        const segs = part.engineInput.cues ?? [], idxs = part.engineInput.cueIndices ?? [];
        for (let k = 0; k < idxs.length; k++) {
          if (seenCueIndices.has(idxs[k])) continue;
          seenCueIndices.add(idxs[k]);
          combinedSegments.push(segs[k]);
          combinedCueIndices.push(idxs[k]);
        }
      }
      const order = combinedCueIndices.map((cueIdx, i) => ({ cueIdx, seg: combinedSegments[i] })).sort((a, b) => a.cueIdx - b.cueIdx);
      const segments = order.map(x => x.seg), cueIndices = order.map(x => x.cueIdx);
      const allCandidates = readyParts.flatMap(part => part.engineInput.candidates);
      const entries = readyParts.flatMap(part => part.engineInput.semanticReview?.entries ?? []);
      const coreLabels = Object.assign({}, ...readyParts.map(part => part.engineInput.semanticReview?.coreLabels ?? {}));
      const semanticReview = { version: 1, entries, ...(Object.keys(coreLabels).length ? { coreLabels } : {}) };
      const allIssues = readyParts.flatMap(part => part.engineInput.analysisIssues ?? []);
      const currentPrice = allCandidates.some(item => item.tags.includes('价格机制') && item.details?.composition?.price?.kind === 'current' && item.details.composition.price.evidence?.length);
      const purchase = allCandidates.some(item => item.tags.includes('行动指令') || item.tags.includes('逼单'));
      const analysisIssues = allIssues.filter(message => !(currentPrice && purchase && /^本窗口未出现当前实际成交价、上链接或改价指令/.test(message)));
      const localCandidateIds = Object.assign({}, ...readyParts.map(part => part.localCandidateIds));
      const localIntervalIds = {};
      for (const part of readyParts) for (const c of part.engineInput.candidates) localIntervalIds[c.id] = part.context.intervalId;
      const combinedWords = readyParts.find(part => Array.isArray(part.engineInput?.words))?.engineInput?.words;
      const audioRmsDb = await readScopedAudioRms(root, source, scope);
      const enableAcousticEdgeLock = Boolean(audioRmsDb || (Array.isArray(combinedWords) && combinedWords.length));
      const skippedParts = parts.filter(p => !readyParts.includes(p));
      const skippedIntervalDetails = skippedParts.map(p => ({
        intervalId: p.context?.intervalId,
        visibility: p.visibility,
        issues: p.issues ?? [],
      })).filter(item => item.intervalId);
      const readyIssues = readyParts.flatMap(part => part.issues ?? []);
      if (skippedParts.length > 0) {
        const codes = [...new Set(skippedParts.flatMap(p => (p.issues ?? []).map(i => i.code)).filter(Boolean))].join('、') || 'UNAVAILABLE';
        readyIssues.push(issue('ALL_INTERVALS_PARTIAL_SKIPPED', `已跳过 ${skippedParts.length} 个不可用讲解段（${codes}），请检查商品范围或话术基线`));
      }
      return {
        source, scope, context, visibility: 'local',
        analysisVersion: sharedHash(readyParts.map(part => part.analysisVersion)),
        semanticVersion: sharedHash(semanticReview),
        compositionEvidence: { segmentIssues: allIssues, skippedIntervals: skippedParts.map(p => p.context?.intervalId).filter(Boolean), ...(skippedIntervalDetails.length ? { skippedIntervalDetails } : {}) },
        engineInput: {
          sourceIdentity: sharedHash(readyParts.map(part => part.engineInput.sourceIdentity)),
          scope: { ...bounds(scope), sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' },
          scopes: readyIntervals.map(item => ({ sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture', startMs: item.startMs, endMs: item.endMs })),
          candidates: allCandidates, cues: segments, cueIndices,
          ...(Array.isArray(combinedWords) ? { words: combinedWords } : {}),
          ...(enableAcousticEdgeLock ? { enableAcousticEdgeLock: true } : {}),
          ...(audioRmsDb ? { audioRmsDb } : {}),
          semanticReview,
          ...(analysisIssues.length ? { analysisIssues } : {}),
        },
        localCandidateIds, localIntervalIds, issues: readyIssues,
      };
    }
    const parent = index.allRanges.find(item => (!request.joinedParentId || item.id === request.joinedParentId) && item.joinedScopeIds?.includes(request.intervalId));
    const interval = [...(analysis.intervals ?? []), ...(analysis.scopes ?? []).filter(item => parent || item.kind === 'historical-analysis')].find(item => item.id === request.intervalId && item.sourceId === source.id && item.productId === request.productId);
    const hasStart = request?.startMs !== undefined;
    const hasEnd = request?.endMs !== undefined;
    if (hasStart || hasEnd) {
      if (interval) {
        const validBound = key => ['number', 'string'].includes(typeof request[key])
          && String(request[key]).trim() !== '' && Number.isFinite(Number(request[key])) && Number(request[key]) === interval[key];
        if (!hasStart || !hasEnd || !validBound('startMs') || !validBound('endMs')) {
          throw new HttpError(409, '商品讲解范围已变化，请刷新当前段；未继续旧范围生成', { code: 'STRUCTURE_SELECTION_CHANGED' });
        }
      } else if (analysis.intervals?.some(item => item.id === request.intervalId && item.sourceId === source.id)) {
        throw new HttpError(409, '商品归属或讲解范围已变化，请刷新当前段；未继续旧范围生成', { code: 'STRUCTURE_SELECTION_CHANGED' });
      }
    }
    const liveResult = await loadLiveAnalysis(root, source.id, cache);
    const product = index.productsById.get(request.productId)?.sourceIds.includes(source.id) ? index.productsById.get(request.productId) : undefined;
    const context = { sourceId: source.id, productId: request.productId, intervalId: request.intervalId, ...(interval ? bounds(interval) : {}) };
    const unavailable = (code, message, visibility = 'unavailable') => ({ source, context, visibility, issues: [issue(code, message)] });
    if (liveResult.error) return unavailable('LOCAL_ANALYSIS_CORRUPT', '当前视频的分析状态文件损坏或无法读取，请核对或刷新；原文件已保留');
    const live = liveResult.data;
    if (interval?.savedResultScopeId && !live?.analyses?.[interval.id]) {
      const baseState = manualEditBaseline(analysis, interval.id, index);
      if (baseState.edited && (!baseState.baseline || !sameLectureOf(baseState.baseline, interval) || baseState.baseline.productId !== interval.productId)) {
        return unavailable('PUBLIC_BASELINE_REQUIRED', '此讲解曾修改商品归属或范围，不能沿用原商品的旧关联，请核对后重新选择');
      }
      const saved = index.allRanges.find(r => r.id === interval.savedResultScopeId && r.sourceId === source.id && r.startMs === interval.startMs && r.endMs === interval.endMs);
      if (!saved || saved.savedResultScopeId) throw new HttpError(409, '原分析关联无效，已有结果保留');
      return readInput(root, { ...request, intervalId: saved.id, productId: saved.productId }, detached, cache);
    }
    if (!interval || !product) return unavailable('UNCONFIRMED_PRODUCT_SCOPE', '请先选择一个已保存的商品讲解段');
    const scopeCandidates = index.candidatesByScope.get(`${source.id}\0${product.id}\0${interval.id}`) ?? [];
    if (needsProductScopeConfirmation(product, interval, scopeCandidates)) return unavailable('UNCONFIRMED_PRODUCT_SCOPE', '这段讲解的商品归属尚未确认，请核对商品范围；现有话术已保留。' + ((product.review ?? []).filter(note => !note.includes('仅依据转写')).join('；')));
    const scope = { ...context, ...bounds(interval) };
    const candidates = scopeCandidates;
    const ownIntervalCandidates = index.candidatesByInterval.get(`${source.id}\0${interval.id}`) ?? [];
    const hasWholeAnalysis = !!live?.analyses?.[interval.id] || ownIntervalCandidates.length > 0;
    const crossRejectLocalIds = interval.scopeStatus === 'uncertain' ? buildUncertainCrossProductRejectIds(product, interval, scopeCandidates, analysis) : [];
    if (!hasWholeAnalysis && !interval.kind && !interval.joinedScopeIds?.length && !interval.savedResultScopeId) {
      // Reading another machine's result can give it a history ID while the
      // product card keeps its discovery ID. Only follow one exact, pinned copy.
      const historical = (analysis.scopes ?? []).filter(s => s.kind === 'historical-analysis' && s.origin === 'shared-historical' && s.confirmed
        && s.productId === product.id && s.sourceId === source.id && s.startMs === interval.startMs && s.endMs === interval.endMs);
      const baseState = manualEditBaseline(analysis, interval.id, index);
      const restoredSaved = !historical.length && baseState.edited && baseState.baseline?.savedResultScopeId
        && sameLectureOf(baseState.baseline, interval) && baseState.baseline.productId === interval.productId
        && (index.visibleIntervalsByLecture.get(lectureKey(source.id, interval.startMs, interval.endMs))?.length ?? 0) === 1
        ? index.allRangesById.get(baseState.baseline.savedResultScopeId) : undefined;
      const saved = historical.length ? (historical.length === 1 && historical[0])
        : (restoredSaved && restoredSaved.sourceId === source.id && restoredSaved.startMs === interval.startMs && restoredSaved.endMs === interval.endMs
          && !restoredSaved.savedResultScopeId && !([...(index.claimedHistoryIds.get(restoredSaved.id) ?? [])].some(id => id !== interval.id))
          ? restoredSaved : detachedHistory(analysis, interval, index));
      if (saved) {
        const entry = live?.analyses?.[saved.id], otherOwner = saved.productId !== product.id;
        const sha = entry?.sharedRef?.sha256;
        const restoredFromExplicit = !historical.length && saved === restoredSaved;
        if (!saved.savedResultScopeId && (restoredFromExplicit || entry?.status === 'complete' && (sha || entry.historicalRef?.sha256))
          && (!otherOwner || restoredFromExplicit || hex.test(sha ?? '') && entry.currentRunId === `historical-${sha}` && entry.historicalRef?.sha256 === sha)
          && (index.candidatesByScope.get(`${source.id}\0${saved.productId}\0${saved.id}`)?.length ?? 0) > 0) {
          const original = await readInput(root, { ...request, intervalId: saved.id, productId: saved.productId }, otherOwner && !restoredFromExplicit, cache);
          if (original.visibility === 'shared') return original;
          if (!restoredFromExplicit && (original.visibility === 'private' || otherOwner)) return original;
        }
      }
    }
    if (interval.joinedScopeIds?.length && !hasWholeAnalysis) {
      const parts = await Promise.all(interval.joinedScopeIds.map(intervalId => {
        const part = index.allRangesById.get(intervalId);
        return readInput(root, { sourceId: source.id, productId: part?.productId, intervalId, joinedParentId: interval.id }, false, cache);
      }));
      const unavailablePart = parts.find(part => !['local', 'shared'].includes(part.visibility) || !part.engineInput);
      if (unavailablePart) return unavailable('JOINED_ANALYSIS_REQUIRED', `连接讲解中的原范围尚未完成或无法核验：${unavailablePart.issues?.map(item => item.message).join('；') || '请先核对'}；不会重新提交已有结果`);
      if (interval.analysisRevision && sharedHash(parts.map(part => part.analysisVersion)) !== interval.analysisRevision) return unavailable('PUBLIC_BASELINE_INVALID', '已有拼结构绑定的原分析版本已变化，请核对；没有重新生成');
      let selected, transcript;
      try {
        if (!cache.transcriptBySource.has(source.id)) cache.transcriptBySource.set(source.id, readTranscript(root, source));
        transcript = await cache.transcriptBySource.get(source.id);
        selected = productTranscriptRange(transcript, scope, source.durationMs);
      } catch { return unavailable('TRANSCRIPT_REQUIRED', '连接讲解的字幕或来源待核对，不能确认完整原话'); }
      const allCandidates = parts.flatMap(part => part.engineInput.candidates);
      if (new Set(allCandidates.map(item => item.id)).size !== allCandidates.length) return unavailable('JOINED_CANDIDATE_CONFLICT', '连接讲解的原话身份重复，请先核对；已有结果未更改');
      const entries = parts.flatMap(part => part.engineInput.semanticReview?.entries ?? []);
      const coreLabels = {};
      for (const part of parts) for (const [key, value] of Object.entries(part.engineInput.semanticReview?.coreLabels ?? {})) {
        if (Object.hasOwn(coreLabels, key) && sharedHash(coreLabels[key]) !== sharedHash(value)) return unavailable('JOINED_SEMANTIC_CONFLICT', '连接讲解的语义标注冲突，请先核对；已有结果未更改');
        coreLabels[key] = value;
      }
      const semanticReview = { version: 1, entries, ...(Object.keys(coreLabels).length ? { coreLabels } : {}) };
      const segmentIssues = parts.flatMap(part => part.engineInput.analysisIssues ?? []);
      const currentPrice = allCandidates.some(item => item.tags.includes('价格机制') && item.details?.composition?.price?.kind === 'current' && item.details.composition.price.evidence?.length);
      const purchase = allCandidates.some(item => item.tags.includes('行动指令') || item.tags.includes('逼单'));
      // A window-local absence can be resolved by evidenced material in the
      // joined lecture; preserve the original notice in compositionEvidence.
      const analysisIssues = segmentIssues.filter(message => !(currentPrice && purchase && /^本窗口未出现当前实际成交价、上链接或改价指令/.test(message)));
      const audioRmsDb = await readScopedAudioRms(root, source, scope);
      const enableAcousticEdgeLock = Boolean(audioRmsDb || (Array.isArray(transcript?.words) && transcript.words.length));
      const publishJoined = interval.shareJoinedPlans === true && parts.every(part => part.visibility === 'shared' && part.baselineDescriptor) && !transcript.localReconciled;
      if (interval.shareJoinedPlans === true && !publishJoined) return unavailable('JOINED_PUBLIC_ANALYSIS_REQUIRED', '请先把连接范围的两段原分析补存到共享盘；当前不能完整核验共享底稿，未改成本机付费生成');
      return { source, scope, context, visibility: publishJoined ? 'shared' : 'local', ...(publishJoined ? { baselineDescriptors: parts.map(part => part.baselineDescriptor) } : {}), analysisVersion: sharedHash(parts.map(part => part.analysisVersion)), semanticVersion: sharedHash(semanticReview),
        compositionEvidence: { segmentIssues },
        engineInput: { sourceIdentity: sharedHash(parts.map(part => part.engineInput.sourceIdentity)), scope: { ...bounds(scope), sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' }, candidates: allCandidates, cues: selected.segments, cueIndices: selected.cueIndices, ...(Array.isArray(transcript?.words) ? { words: transcript.words } : {}), ...(enableAcousticEdgeLock ? { enableAcousticEdgeLock: true } : {}), ...(audioRmsDb ? { audioRmsDb } : {}), semanticReview, ...(analysisIssues.length ? { analysisIssues } : {}) },
        localCandidateIds: Object.assign({}, ...parts.map(part => part.localCandidateIds)), issues: parts.flatMap(part => part.issues ?? []) };
    }
    const entry = live?.analyses?.[interval.id];
    const liveRef = entry?.sharedRef?.sha256 ?? (interval.kind === 'historical-analysis' ? entry?.historicalRef?.sha256 : undefined);
    const { byLecture, corruptFiles } = await loadSharedReceipts(root, cache);
    const lectureEntries = byLecture.get(lectureKey(source.id, scope.startMs, scope.endMs)) ?? [];
    const matches = [];
    for (const item of lectureEntries) {
      const saved = item.saved;
      const ownScope = saved.descriptor?.localScope;
      if (detached && (item.sha !== liveRef || ownScope || !item.validDetachedSnapshot)) {
        return unavailable('PUBLIC_BASELINE_REQUIRED', '此讲解的原始结果归属或版本需要核对，请查看已有分析记录');
      }
      if (!(liveRef === item.sha || ownScope?.intervalId === interval.id && ownScope?.productId === product.id)) continue;
      if (!item.validIntegrity) return unavailable('PUBLIC_BASELINE_INVALID', '公共话术底稿校验失败，不能生成或覆盖已有结果');
      if (!matches.some(existing => existing.result.sha256 === item.sha)) matches.push(saved);
    }
    const pinned = liveRef ? matches.filter(item => item.result.sha256 === liveRef) : matches;
    if (pinned.length > 1 || liveRef && !pinned.length) {
      const corrupt = liveRef && !pinned.length && corruptFiles.some(c => c.sha256 === liveRef || c.sourceId === source.id || !c.sourceId);
      if (corrupt) return unavailable('PUBLIC_BASELINE_CORRUPT', '此讲解段绑定的公共话术底稿文件损坏或无法读取，请检查回执文件');
      return unavailable('PUBLIC_BASELINE_REQUIRED', pinned.length ? '此讲解段有多个公共版本，需先固定要使用的版本' : '此讲解段绑定的公共话术底稿暂不可读取，请恢复已有结果');
    }
    let transcript, selected;
    try {
      if (!cache.transcriptBySource.has(source.id)) cache.transcriptBySource.set(source.id, readTranscript(root, source));
      transcript = await cache.transcriptBySource.get(source.id);
      selected = productTranscriptRange(transcript, scope, source.durationMs);
    } catch { return unavailable('TRANSCRIPT_REQUIRED', '本段原始字幕或来源待核对，不能确认完整原话'); }
    let baseline = pinned[0];
    const visibility = baseline ? 'shared' : 'local';
    if (!baseline) {
      if (!liveAnalysis) return unavailable('PUBLIC_BASELINE_REQUIRED', '此讲解段尚未绑定可核验的公共话术底稿');
      const verified = (await liveAnalysis.view(root, source.id, interval.id, product.id, { ...scope, lectureOnly: !parent && !interval.kind })).analysis;
      const saved = live?.analyses?.[interval.id];
      if (verified.status !== 'complete' || verified.stale || !saved?.currentRunId || verified.currentRunId !== saved.currentRunId
        || saved.status !== 'complete' || saved.transcriptHash !== structureTranscriptHash(transcript)) {
        return unavailable('LOCAL_ANALYSIS_REQUIRED', verified.error ?? '本次讲解还没有完整保存且与当前素材一致的分析结果，请先核对分析状态；不会自动重新分析');
      }
      let payload;
      try { payload = await liveAnalysis.exportShared(root, source.id, interval.id); }
      catch (error) { return unavailable('LOCAL_ANALYSIS_REQUIRED', `本机原始分析记录暂不可用于拼结构：${error.message}；请恢复已有结果`); }
      baseline = { result: { sha256: sharedHash({ visibility: 'local', cacheIdentity: saved.cacheIdentity, runId: saved.currentRunId, payload }) },
        snapshot: { payload, dataHash: sharedHash({ cues: selected.segments, cueIndices: selected.cueIndices }),
          sourceIdentity: sharedHash({ visibility: 'local', sourceId: source.id, sourceFingerprint: saved.planSourceFingerprint ?? saved.sourceFingerprint }) } };
    }
    const snapshot = baseline.snapshot;
    const baselineLabel = visibility === 'local' ? '已保存的原始分析' : '公共底稿';
    if (visibility === 'shared' && transcript?.localReconciled) return unavailable('PRIVATE_TRANSCRIPT', '个人修正的字幕留在自己的工程，不能自动发布公共方案', 'private');
    if (sharedHash({ cues: selected.segments, cueIndices: selected.cueIndices }) !== snapshot.dataHash) return unavailable('PRIVATE_TRANSCRIPT', `当前字幕与${baselineLabel}的输入不同，请核对；不会覆盖个人修改`, 'private');
    const raw = snapshot.payload?.candidates;
    if (!Array.isArray(raw) || raw.length !== candidates.length) return unavailable('PRIVATE_CANDIDATES', `本机话术与${baselineLabel}不同，请核对；不会覆盖个人增删`, 'private');
    const candidateMap = new Map(), rawIndexMap = new Map(), publicCandidates = [], excluded = new Set(), matchedIds = new Set();
    const savedAnalysis = live?.analyses?.[interval.id];
    const savedAttempt = savedAnalysis?.attemptId && live?.attempts?.[savedAnalysis.attemptId];
    let originalsById;
    let healedOriginalsById;
    let healedRaw;
    const ensureHealedRaw = () => {
      if (healedRaw !== undefined) return healedRaw;
      const snapVersion = snapshot.payload?.version;
      const snapSchema = snapshot.payload?.schema;
      if (
        interval.scopeStatus === 'uncertain'
        || snapshot.payload?.writeTimeHealApplied === false
        || savedAnalysis?.writeTimeHealApplied === false
        || !LEGACY_HEAL_REPLAY_VERSIONS.has(snapVersion)
        || snapSchema !== 'complete-speech-v1'
        || !candidates.every(c => c.origin === 'ai-text' && LEGACY_HEAL_REPLAY_VERSIONS.has(c.version))
      ) {
        healedRaw = null;
        return healedRaw;
      }
      healedRaw = raw.map((original) => {
        const clone = structuredClone(original);
        const origFirst = original?.cueRange?.[0], origLast = original?.cueRange?.[1];
        const sIdx = Number.isInteger(origFirst) ? selected.cueIndices.indexOf(origFirst) : -1;
        const eIdx = Number.isInteger(origLast) ? selected.cueIndices.indexOf(origLast) : -1;
        const spanLines = sIdx >= 0 && eIdx >= sIdx ? selected.segments.slice(sIdx, eIdx + 1) : [];
        const pc = original?.details?.granularity?.physicalCut;
        clone.text = original?.text ?? pc?.cutText ?? (spanLines.length ? joinText(spanLines) : '');
        clone.startMs = Number.isFinite(original?.startMs) ? original.startMs : (pc?.cutStartMs ?? (spanLines.length ? Math.min(...spanLines.map(c => c.startMs)) : 0));
        clone.endMs = Number.isFinite(original?.endMs) ? original.endMs : (pc?.cutEndMs ?? (spanLines.length ? Math.max(...spanLines.map(c => c.endMs)) : 0));
        return clone;
      });
      healMainLectureSubjectAttribution(healedRaw, {
        productName: product.name,
        cues: selected.segments,
        scopeStatus: interval.scopeStatus ?? 'confirmed',
      });
      return healedRaw;
    };
    for (const [rawIndex, original] of raw.entries()) {
      let found = candidates.filter(c => sharedHash(canonicalCandidate(c)) === sharedHash(canonicalCandidate(original)));
      let upgradedFromConflict = false;
      let matchedViaHeal = false;
      if (!found.length && visibility === 'local') {
        found = candidates.filter(c => !matchedIds.has(c.id) && isLegacyDuplicateConflictUpgrade(c, original));
        if (found.length === 1) upgradedFromConflict = true;
      }
      if (!found.length) {
        const healedCandidate = ensureHealedRaw()?.[rawIndex];
        if (healedCandidate) {
          found = candidates.filter(c => !matchedIds.has(c.id)
            && sharedHash(canonicalCandidate(c)) === sharedHash(canonicalCandidate(healedCandidate))
            && (typeof original?.text !== 'string' || c.text === original.text)
            && (!Number.isFinite(original?.startMs) || c.startMs === original.startMs)
            && (!Number.isFinite(original?.endMs) || c.endMs === original.endMs));
          if (found.length === 1) matchedViaHeal = true;
        }
      }
      if (found.length !== 1 || matchedIds.has(found[0].id)) return unavailable('PRIVATE_CANDIDATES', `本机话术标签或语义与${baselineLabel}不同，请核对；不会覆盖个人修改`, 'private');
      const candidate = found[0], [first, last] = candidate.cueRange ?? [];
      matchedIds.add(candidate.id);
      const start = selected.cueIndices.indexOf(first), end = selected.cueIndices.indexOf(last);
      if (start < 0 || end < start) return unavailable('CUE_PROVENANCE_REQUIRED', '话术缺少可靠字幕范围，不能确认完整原话');
      const lines = selected.segments.slice(start, end + 1);
      const publicId = `cue-${sharedHash([candidate.cueRange, candidate.startMs, candidate.endMs, candidate.text]).slice(0, 24)}`;
      if (!isVerifiedPhysicalCut(candidate, lines, transcript?.words).valid) {
        // A local cut may be unusable even when the current project still holds
        // the exact cut saved by AI. Rebuild the same merged result as the
        // portable baseline, including only independently verified visual extensions.
        if (!originalsById && savedAttempt?.status === 'complete'
          && savedAttempt.id === savedAnalysis.currentRunId && savedAttempt.windows?.every(window => window.status === 'complete' && window.output)) {
          const merged = combineTextStructureWindows({ outputs: savedAttempt.windows.map(window => window.output), sourceId: source.id,
            intervalId: interval.id, cues: [], version: snapshot.payload.version });
          originalsById = new Map(withSavedAnalysisSupplements(merged.candidates, savedAttempt.visualPayoffCandidates, savedAttempt.whiteboardSynthesizedCandidates).map(saved => [saved.id, saved]));
        }
        if (matchedViaHeal && originalsById && !healedOriginalsById) {
          const healedList = [...originalsById.values()].map(item => structuredClone(item));
          healMainLectureSubjectAttribution(healedList, {
            productName: product.name,
            cues: selected.segments,
            scopeStatus: interval.scopeStatus ?? 'confirmed',
          });
          healedOriginalsById = new Map(healedList.map(item => [item.id, item]));
        }
        const saved = (matchedViaHeal ? healedOriginalsById : originalsById)?.get(candidate.id);
        const fromJournal = candidate.origin === 'ai-text' && candidate.runId === savedAnalysis?.currentRunId
          && saved?.sourceId === source.id && saved?.productId === product.id && saved?.intervalId === interval.id
          && saved.text === candidate.text && saved.startMs === candidate.startMs && saved.endMs === candidate.endMs
          && (sharedHash(canonicalCandidate(saved)) === sharedHash(canonicalCandidate(candidate))
            || (upgradedFromConflict && isLegacyDuplicateConflictUpgrade(candidate, saved)));
        const rawStart = Math.min(...lines.map(c => c.startMs));
        const rawEnd = Math.max(...lines.map(c => c.endMs));
        const rawText = joinText(lines);
        const origPc = original?.details?.granularity?.physicalCut;
        const origVp = original?.details?.granularity?.visualPayoff;
        const matchesAuditedPc = Boolean(origPc && typeof origPc === 'object')
          && candidate.text === origPc.cutText
          && candidate.startMs === origPc.cutStartMs
          && (candidate.endMs === origPc.cutEndMs
            || (Boolean(origVp && typeof origVp === 'object')
              && Number.isSafeInteger(origVp.extendedEndMs)
              && candidate.endMs === origVp.extendedEndMs
              && origVp.baseEndMs === origPc.cutEndMs));
        const matchesPureVisualPayoff = !origPc
          && Boolean(origVp && typeof origVp === 'object')
          && Number.isSafeInteger(origVp.baseEndMs)
          && Number.isSafeInteger(origVp.extendedEndMs)
          && origVp.baseEndMs === rawEnd
          && candidate.startMs === rawStart
          && candidate.text === rawText
          && candidate.endMs === origVp.extendedEndMs;
        const fromSharedBaselineCut = visibility === 'shared'
          && (candidate.origin === 'ai-text' || candidate.origin === 'shared-scoped-live')
          && (matchesAuditedPc || matchesPureVisualPayoff);
        if (!fromJournal && !fromSharedBaselineCut) return unavailable('PRIVATE_CANDIDATES', `话术原话或起止时间与${baselineLabel}不同，请核对；不会覆盖个人修改`, 'private');
        excluded.add(publicId);
      }
      candidateMap.set(candidate.id, publicId); if (original.id) candidateMap.set(original.id, publicId);
      rawIndexMap.set(rawIndex, publicId);
      publicCandidates.push({ id: publicId, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture', ...bounds(candidate), text: candidate.text, tags: candidate.tags, details: original.details ?? {}, cueRange: candidate.cueRange, origin: 'ai-text', version: snapshot.payload.version });
    }
    const originalReview = snapshot.payload.semanticReview ?? { version: 1, entries: raw.flatMap((c, rawIndex) => {
      const composition = c.composition ?? c.details?.composition;
      const startMs = Number.isFinite(c.startMs) ? c.startMs : c.details?.granularity?.physicalCut?.cutStartMs;
      return composition ? [{ ...composition, _rawIndex: rawIndex, ...(Number.isFinite(startMs) ? { startMs } : {}), candidateId: c.id, cueRange: c.cueRange }] : [];
    }) };
    const mappedEntries = (originalReview.entries ?? []).map(({ _rawIndex, ...entry }) => {
      const originalCandidate = entry.cueRange && raw.find(c => sharedHash(c.cueRange) === sharedHash(entry.cueRange) && (!Number.isFinite(entry.startMs) || (c.startMs ?? c.details?.granularity?.physicalCut?.cutStartMs) === entry.startMs));
      const origStart = Number.isFinite(originalCandidate?.startMs)
        ? originalCandidate.startMs
        : originalCandidate?.details?.granularity?.physicalCut?.cutStartMs;
      const publicId = (Number.isInteger(_rawIndex) && rawIndexMap.get(_rawIndex))
        || (entry.candidateId && candidateMap.get(entry.candidateId))
        || (originalCandidate && publicCandidates.find(c => sharedHash(c.cueRange) === sharedHash(originalCandidate.cueRange) && (!Number.isFinite(origStart) || c.startMs === origStart))?.id);
      return { ...entry, candidateId: publicId ?? entry.candidateId, requires: Array.isArray(entry.requires) ? entry.requires.map(id => candidateMap.get(id) ?? id) : entry.requires, excludes: Array.isArray(entry.excludes) ? entry.excludes.map(id => candidateMap.get(id) ?? id) : entry.excludes };
    });
    let added;
    do {
      added = false;
      for (const entry of mappedEntries) {
        if (!entry.candidateId || excluded.has(entry.candidateId) || !Array.isArray(entry.requires) || !entry.requires.some(id => excluded.has(id))) continue;
        excluded.add(entry.candidateId);
        added = true;
      }
    } while (added);
    const entries = mappedEntries.filter(entry => !excluded.has(entry.candidateId));
    const semanticReview = { version: originalReview.version, entries, ...(originalReview.coreLabels ? { coreLabels: originalReview.coreLabels } : {}) };
    let semanticVersion = sharedHash(semanticReview);
    const completeSpeech = snapshot.payload.schema === 'complete-speech-v1' || entries.some(entry => entry.contract === 'complete-speech-v1');
    // Preserve incomplete-reading/ambiguity reports. The standard ASR-only notice
    // describes evidence, not whether enumeration of the supplied text is done.
    const analysisIssues = completeSpeech && Array.isArray(snapshot.payload.issues)
      ? snapshot.payload.issues.filter(value => typeof value === 'string' && value.trim() && value !== '未检查原音及画面') : [];
    const localReview = savedAnalysis?.localMediaReview && savedAnalysis.mediaReviewForRun === savedAnalysis.currentRunId
      && savedAnalysis.mediaReviewCandidatesHash === mediaReviewCandidatesHash(candidates)
      && (!liveRef || liveRef === baseline.result.sha256) ? savedAnalysis.mediaReview : undefined;
    const checked = localReview ?? snapshot.payload.mediaReview;
    const mediaFields = checked ? { mediaReview: validateProductMediaReview(checked, scope), mediaReviewOrigin: localReview ? 'local' : visibility } : {};
    const localVisual = savedAnalysis?.localVisualReview && savedAnalysis.visualReviewForRun === savedAnalysis.currentRunId
      && (savedAnalysis.visualReviewCandidatesHash ?? savedAnalysis.visualReview?.candidatesHash) === visualReviewCandidatesHash(candidates)
      && (!liveRef || liveRef === baseline.result.sha256) ? savedAnalysis.visualReview : undefined;
    const visual = localVisual ?? snapshot.payload.visualReview;
    const visualFields = visual ? { visualReview: validateProductVisualReview(visual, scope), visualReviewOrigin: localVisual ? 'local' : visibility, visualReviewStale: typeof visual.productName === 'string' && visual.productName !== product.name } : {};
    const rawLightVisual = visibility !== 'shared' && savedAnalysis?.lightVisualTags?.status === 'complete' ? savedAnalysis.lightVisualTags.tags : null;
    const rawWhiteboardByCand = visibility !== 'shared' ? savedAnalysis?.whiteboardOcr?.byCandidateId : null;
    const lightVisualTags = (rawLightVisual || rawWhiteboardByCand) ? Object.fromEntries(candidates.flatMap(c => {
      const vt = rawLightVisual?.[c.id];
      const wb = rawWhiteboardByCand?.[c.id];
      const mergedVt = (vt || wb) ? { ...(vt ?? {}), ...(wb ? { whiteboardEvent: wb } : {}) } : null;
      const pubId = candidateMap.get(c.id);
      return mergedVt && pubId && !excluded.has(pubId) ? [[pubId, mergedVt]] : [];
    })) : undefined;
    const hasLightVisual = Boolean(lightVisualTags && Object.keys(lightVisualTags).length);
    const crossRejectPubIds = crossRejectLocalIds
      .map(id => candidateMap.get(id))
      .filter(pubId => pubId && !excluded.has(pubId));
    const localCandidates = publicCandidates.filter(candidate => !excluded.has(candidate.id));
    const audioRmsDb = await readScopedAudioRms(root, source, scope);
    const enableAcousticEdgeLock = Boolean(audioRmsDb || (Array.isArray(transcript?.words) && transcript.words.length));
    if (visibility === 'local' && interval.scopeStatus !== 'uncertain') {
      healMainLectureSubjectAttribution(localCandidates, {
        productName: product.name,
        cues: selected.segments,
        scopeStatus: interval.scopeStatus ?? 'confirmed',
      });
      const entryByCandId = new Map(semanticReview.entries.map(item => [item.candidateId, item]));
      let semanticChanged = false;
      for (const cand of localCandidates) {
        const comp = cand?.details?.composition;
        const semEntry = entryByCandId.get(cand.id);
        if (!comp || !semEntry) continue;
        if (semEntry.subject?.kind !== comp.subject?.kind || semEntry.status !== comp.status) {
          if (comp.subject) semEntry.subject = structuredClone(comp.subject);
          if (comp.status) semEntry.status = comp.status;
          semanticChanged = true;
        }
      }
      if (semanticChanged) semanticVersion = sharedHash(semanticReview);
    }
    return { source, scope, context, ...mediaFields, ...visualFields, ...(hasLightVisual ? { lightVisualTags } : {}), visibility, analysisVersion: baseline.result.sha256, semanticVersion, baselineDescriptor: baseline.descriptor,
      compositionEvidence: { mediaReview: snapshot.payload.mediaReview, visualReview: snapshot.payload.visualReview },
      engineInput: { sourceIdentity: snapshot.sourceIdentity, scope: { ...bounds(scope), sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' }, candidates: localCandidates, cues: selected.segments, cueIndices: selected.cueIndices, ...(Array.isArray(transcript?.words) ? { words: transcript.words } : {}), ...(enableAcousticEdgeLock ? { enableAcousticEdgeLock: true } : {}), ...(audioRmsDb ? { audioRmsDb } : {}), semanticReview, ...(hasLightVisual ? { localVisualHash: sharedHash(lightVisualTags), localVisualTags: lightVisualTags } : {}), ...(crossRejectPubIds.length ? { crossProductFilter: { rejectIds: crossRejectPubIds } } : {}), ...(analysisIssues.length ? { analysisIssues } : {}) },
      localCandidateIds: Object.fromEntries(candidates.flatMap(c => { const id = candidateMap.get(c.id); return excluded.has(id) ? [] : [[id, c.id]]; })),
      issues: excluded.size ? [issue('LOCAL_INVALID_PHYSICAL_CUT', `已跳过 ${excluded.size} 条无法通过逐字切点校验或依赖这些切点的本地话术，原结果已保留`)] : [] };
  };
}

export function localize(value, input) {
  if (Array.isArray(value)) return value.map(item => localize(item, input));
  if (!value || typeof value !== 'object') return value;
  const clipIntervalId = typeof value.candidateId === 'string' && input.localIntervalIds?.[value.candidateId];
  const localized = Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    key === 'sourceId' ? input.source.id : key === 'productId' ? input.context.productId : key === 'intervalId' ? (clipIntervalId || input.context.intervalId) :
      key === 'candidateId' || key === 'parentCandidateId' || key === 'id' ? input.localCandidateIds?.[item] ?? localize(item, input) :
        key === 'candidateIds' && Array.isArray(item) ? item.map(id => input.localCandidateIds?.[id] ?? id) : localize(item, input)]));
  if (typeof value.candidateId === 'string' && typeof value.sourceId === 'string' && Number.isFinite(value.startMs) && Number.isFinite(value.endMs)) localized.assetPath = input.source.assetPath;
  return localized;
}

export function createStructurePlans({ sharedAnalysis, readInput = createStructurePlanInputReader(), inspectInput = inspectCompositionInput, compose = enumerateStructureCompositions, rulesVersion = STRUCTURE_COMPOSITION_VERSION, pageSize = 50, stepBudget = 10000 } = {}) {
  const active = new Map();
  const payloadOf = saved => ({ schema, inputHash: saved.inputHash, plans: saved.plans, complete: true, materialComplete: saved.materialComplete === true, allValidCombinationsEnumerated: saved.allValidCombinationsEnumerated === true, issues: saved.issues, stats: saved.stats, analysisVersion: saved.analysisVersion, semanticVersion: saved.semanticVersion, rulesVersion: saved.rulesVersion });
  const contextOf = input => ({ ...input.context, visibility: input.visibility, analysisVersion: input.analysisVersion, semanticVersion: input.semanticVersion, rulesVersion });
  const view = (saved, input) => ({ status: saved.status, taskKey: saved.taskKey, plans: localize(saved.plans ?? [], input), complete: saved.complete === true, allValidCombinationsEnumerated: saved.allValidCombinationsEnumerated === true, materialComplete: input.inspected?.materialComplete === true, reviewItems: localize(input.inspected?.reviewItems ?? [], input), issues: saved.issues ?? [], stats: saved.stats ?? {}, context: contextOf(input), requestCount: 0,
    ...(input.mediaReview ? { mediaReview: input.mediaReview, mediaReviewOrigin: input.mediaReviewOrigin } : {}),
    ...(input.visualReview ? { visualReview: input.visualReview, visualReviewOrigin: input.visualReviewOrigin, visualReviewStale: input.visualReviewStale } : {}) });
  async function material(root, request) {
    const input = await readInput(root, request);
    if (!['shared', 'local'].includes(input.visibility)) return { input, blocked: { status: 'unavailable', complete: false, plans: [], issues: input.issues, context: contextOf(input), requestCount: 0 } };
    const inspected = inspectInput(input.engineInput);
    input.inspected = inspected;
    const issues = [...(input.issues ?? []), ...(inspected.issues ?? [])];
    if (inspected.ready === false) return { input, blocked: view({ status: 'unavailable', issues }, input) };
    if (input.visibility === 'shared' && !sharedAnalysis) return { input, blocked: { status: 'unavailable', complete: false, plans: [], issues: [...issues, issue('SHARING_REQUIRED', '公共方案协调服务尚未接通')], context: contextOf(input), requestCount: 0 } };
    const keyInput = { kind: schema, ...(input.visibility === 'local' ? { visibility: 'local' } : {}), sourceIdentity: input.engineInput.sourceIdentity, scope: bounds(input.scope), analysisVersion: input.analysisVersion, semanticVersion: input.semanticVersion, rulesVersion, inputHash: inspected.inputHash };
    const localKey = sharedHash(keyInput), saved = await read(fileFor(root, localKey));
    if (saved && (saved.schema !== schema || saved.localKey !== localKey || saved.inputHash !== inspected.inputHash)) throw new HttpError(409, '结构方案输入身份变化，已保留旧方案');
    return { input, inspected, issues, keyInput, localKey, saved };
  }
  async function prepare(root, value) {
    const { input, keyInput } = value;
    for (const descriptor of input.baselineDescriptors ?? [input.baselineDescriptor]) await sharedAnalysis.validateSource(root, input.source, descriptor);
    return sharedAnalysis.prepareExisting(root, input.source, { action: 'structure-plans', scope: bounds(input.scope), count: 0, provenance: { kind: 'structure-plans-v1', inputRevision: input.analysisVersion }, payload: keyInput });
  }
  async function reuse(root, value, descriptor) {
    const snapshot = await sharedAnalysis.read(root, descriptor), payload = snapshot.payload;
    if (payload?.schema !== schema || payload.inputHash !== value.inspected.inputHash || payload.complete !== true || !Array.isArray(payload.plans)) throw new HttpError(409, '公共结构方案格式或输入不匹配，未重新生成');
    const saved = { ...payload, localKey: value.localKey, taskKey: descriptor.taskKey, status: 'complete', descriptor, sourceId: value.input.source.id };
    await save(root, value.localKey, saved);
    return view(saved, value.input);
  }
  async function status(root, request) {
    const value = await material(root, request);
    if (value.blocked) return value.blocked;
    if (value.saved) return view(value.saved, value.input);
    if (value.input.visibility === 'local') return view({ taskKey: value.localKey, status: 'idle', issues: value.issues }, value.input);
    const descriptor = await prepare(root, value);
    if (descriptor.mode === 'reuse') return reuse(root, value, descriptor);
    return view({ taskKey: descriptor.taskKey, status: descriptor.mode === 'publish' ? 'idle' : descriptor.mode === 'publish-pending' ? 'publish-pending' : 'busy', issues: value.issues }, value.input);
  }
  async function generateOne(root, request) {
    const value = await material(root, request);
    if (value.blocked) return value.blocked;
    let saved = value.saved;
    if (saved && ['complete', 'publish-pending'].includes(saved.status)) return view(saved, value.input);
    const local = value.input.visibility === 'local';
    const descriptor = local ? undefined : await prepare(root, value);
    if (descriptor?.mode === 'reuse') return reuse(root, value, descriptor);
    if (!saved) {
      if (!local && descriptor.mode !== 'publish') return view({ taskKey: descriptor.taskKey, status: descriptor.mode === 'publish-pending' ? 'publish-pending' : 'busy', issues: value.issues }, value.input);
      let claim;
      try { if (!local) claim = await sharedAnalysis.acquire(descriptor); }
      catch (error) {
        const current = await prepare(root, value);
        if (current.mode === 'reuse') return reuse(root, value, current);
        if (current.mode !== 'publish') return view({ taskKey: current.taskKey, status: 'busy', issues: value.issues }, value.input);
        throw error;
      }
      saved = { schema, localKey: value.localKey, taskKey: local ? value.localKey : descriptor.taskKey, visibility: value.input.visibility, inputHash: value.inspected.inputHash, sourceId: value.input.source.id, analysisVersion: value.input.analysisVersion, semanticVersion: value.input.semanticVersion, rulesVersion, materialComplete: value.inspected.materialComplete === true, descriptor, attemptId: claim?.attemptId, status: 'running', plans: [], cursor: null, complete: false, issues: value.issues, stats: {} };
      await save(root, value.localKey, saved);
    } else if (!local && (descriptor.mode !== 'publish-resume' || descriptor.attemptId !== saved.attemptId)) {
      return view({ ...saved, status: 'busy', issues: [...saved.issues, issue('TASK_CHANGED', '公共任务状态已变化，未继续生成')] }, value.input);
    }
    let next = saved;
    if (!saved.complete) {
      const batch = await compose(value.input.engineInput, { cursor: saved.cursor, limit: pageSize, stepBudget });
      const known = new Set(saved.plans.map(plan => plan.id));
      next = { ...saved, plans: [...saved.plans, ...batch.plans.filter(plan => !known.has(plan.id))], cursor: batch.cursor, complete: batch.complete, allValidCombinationsEnumerated: batch.allValidCombinationsEnumerated === true, issues: batch.issues ?? saved.issues, stats: batch.stats ?? saved.stats };
      await save(root, value.localKey, next);
    }
    if (next.complete) {
      const payload = payloadOf(next);
      try { if (!local) await sharedAnalysis.complete(root, next.descriptor, next.attemptId, payload); next.status = 'complete'; }
      catch { next.status = 'publish-pending'; }
      await save(root, value.localKey, next);
    }
    return view(next, value.input);
  }
  function generate(root, request) {
    const key = JSON.stringify([root, request?.sourceId, request?.productId, request?.intervalId]);
    if (active.has(key)) return active.get(key);
    const pending = generateOne(root, request).finally(() => active.delete(key)); active.set(key, pending); return pending;
  }
  async function publish(root, body) {
    if (body?.confirmed !== true || !hex.test(body.taskKey ?? '')) throw new HttpError(400, '请确认补保存已有公共方案');
    const dir = join(root, '.film', 'structure-plans');
    const names = await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    for (const name of names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
      const saved = await read(join(dir, name));
      if (saved?.taskKey !== body.taskKey || saved.sourceId !== body.sourceId || saved.status !== 'publish-pending') continue;
      try { await sharedAnalysis.publish(root, body.sourceId, body.taskKey); }
      catch (error) {
        if (!saved.complete || !/没有可补保存的本机 AI 结果/.test(error.message)) throw error;
        // The completed cursor was saved before publication. Rebuild only its outbox, never the plans.
        await sharedAnalysis.complete(root, saved.descriptor, saved.attemptId, payloadOf(saved));
      }
      saved.status = 'complete'; await save(root, saved.localKey, saved);
      return { status: 'complete', taskKey: body.taskKey, complete: true, requestCount: 0 };
    }
    throw new HttpError(409, '没有可补保存的公共结构方案');
  }
  return { status, generate, publish };
}
