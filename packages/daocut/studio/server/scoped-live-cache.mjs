import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { mediaContentHash, mediaEditingIdentity } from '../../src/shared-media-reference.mjs';
import { AI_STRUCTURE_VERSION, isEditorGradeVersion } from './ai-structure.mjs';
import { writeAtomic } from './atomic.mjs';
import { HttpError } from './http.mjs';
import { withSavedAnalysisSupplements } from './live-analysis.mjs';
import { readProductAnalysis, updateProductAnalysis } from './product-analysis.mjs';
import { LEGACY_DISCOVERY_CUE_ENCODING, LEGACY_DISCOVERY_MAX_BYTES, DEFAULT_DISCOVERY_MAX_BYTES, combineDiscoveryWindows, discoveryWindows, validateDiscoveryCues } from './product-discovery.mjs';
import { productTranscriptRange } from './product-transcript-range.mjs';
import { productSourcePath, readProductTranscript } from './product-transcription.mjs';
import { isVerifiedPhysicalCut } from './speech-granularity.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { sharedMediaManifest } from './shared-media.mjs';
import { combineTextStructureWindows } from './text-structure.mjs';

const schema = 'daocut.scoped-live-cache.v1';
const fail = message => { throw new HttpError(409, `整场共享缓存：${message}`); };
const need = (condition, message) => { if (!condition) fail(message); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const shape = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const shapeWithOptional = (value, required, optional = []) => object(value)
  && required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const string = value => typeof value === 'string' && value.trim().length > 0;
const list = value => Array.isArray(value) && value.every(string);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => /^[a-f0-9]{64}$/u.test(value ?? '');
const clipIds = clip => clip.candidateIds ?? [clip.parentCandidateId ?? clip.candidateId];
const times = row => ({ startMs: row.startMs, endMs: row.endMs });
const span = (row, max) => integer(row.startMs) && integer(row.endMs) && row.startMs < row.endMs && row.endMs <= max;
const encloses = (outer, inner) => outer && outer.startMs <= inner.startMs && inner.endMs <= outer.endMs;
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const directory = root => join(root, '.film', 'scoped-live-cache');
const localFile = (root, sourceId) => join(directory(root), `${sharedHash(sourceId)}.json`);
const reads = new AsyncLocalStorage();
export const withScopedLiveCacheRead = read => reads.getStore() ? read() : reads.run(new Map(), read);
const idMap = (rows, field, label) => {
  need(Array.isArray(rows) && rows.every(row => object(row) && string(row[field])), `${label}格式无效`);
  const map = new Map(rows.map(row => [row[field], row]));
  need(map.size === rows.length, `${label}有重复标识`);
  return map;
};

/** Strict portable whitelist. Project paths, notes, settings and model responses are not part of this contract. */
export function validateScopedLiveCache(payload) {
  need(shape(payload, ['schema', 'source', 'coverage', 'selectedProductIds', 'products', 'intervals', 'candidates', 'plans']) && payload.schema === schema, '版本或顶层字段无效');
  const { source, coverage } = payload;
  need(shape(source, ['sha256', 'size', 'durationMs', 'identityKind']) && digest(source.sha256)
    && integer(source.size) && source.size > 0 && integer(source.durationMs) && source.durationMs > 0
    && ['sha256', 'sampled-sha256-v1'].includes(source.identityKind), '素材身份无效');
  const products = idMap(payload.products, 'id', '商品');
  const intervals = idMap(payload.intervals, 'id', '讲解段');
  const candidates = idMap(payload.candidates, 'id', '候选');
  const plans = idMap(payload.plans, 'id', '方案');
  need(list(payload.selectedProductIds), '待发布商品清单无效');
  const selected = new Set(payload.selectedProductIds);
  need(selected.size > 0 && selected.size === payload.selectedProductIds.length && [...selected].every(id => products.has(id)), '发布商品未完整对应拆品');
  need(shape(coverage, ['products', 'intervals', 'selectedProducts', 'plans']) && coverage.products === products.size
    && coverage.intervals === intervals.size && coverage.selectedProducts === selected.size && coverage.plans === plans.size, '覆盖统计与数据不一致');
  for (const row of products.values()) need(shape(row, ['id', 'name']) && /^p-\d+$/u.test(row.id) && string(row.name), '商品字段无效');
  for (const row of intervals.values()) need(shape(row, ['id', 'productId', 'startMs', 'endMs']) && /^i-\d+$/u.test(row.id) && products.has(row.productId) && span(row, source.durationMs), '讲解段越界或归属无效');
  need([...products.keys()].every(id => [...intervals.values()].some(row => row.productId === id)), '商品缺少对应讲解段');
  for (const row of candidates.values()) {
    const interval = intervals.get(row.intervalId);
    need(shape(row, ['id', 'intervalId', 'startMs', 'endMs', 'text', 'tags', 'cueRange']) && /^c-\d+$/u.test(row.id)
      && selected.has(interval?.productId) && span(row, source.durationMs) && encloses(interval, row) && string(row.text) && list(row.tags)
      && Array.isArray(row.cueRange) && row.cueRange.length === 2 && row.cueRange.every(integer) && row.cueRange[0] <= row.cueRange[1], '话术候选字段或归属无效');
  }
  for (const plan of plans.values()) {
    need(shapeWithOptional(plan, ['id', 'version', 'productId', 'intervalId', 'startMs', 'endMs', 'durationMs', 'sourceDurationMs', 'speed', 'durationVariant', 'clips', 'priceReview', 'coreIds', 'coreLabels'], ['noPriceSeeding', 'hookImmediateReveal']) && /^[a-zA-Z0-9_-]+$/u.test(plan.id)
      && isEditorGradeVersion(plan.version) && selected.has(plan.productId) && span(plan, source.durationMs)
      && Number.isFinite(plan.durationMs) && plan.durationMs > 0 && integer(plan.sourceDurationMs) && Number.isFinite(plan.speed) && plan.speed > 0
      && ['short', 'standard', 'long'].includes(plan.durationVariant) && list(plan.coreIds) && object(plan.coreLabels)
      && (plan.noPriceSeeding === undefined || typeof plan.noPriceSeeding === 'boolean')
      && (plan.hookImmediateReveal === undefined || typeof plan.hookImmediateReveal === 'boolean')
      && Object.entries(plan.coreLabels).every(([id, label]) => plan.coreIds.includes(id) && string(label)), '方案基础字段无效');
    const allowed = [...intervals.values()].filter(row => row.productId === plan.productId && (plan.intervalId === '__all__' ? encloses(plan, row) : row.id === plan.intervalId));
    need(allowed.length > 0 && plan.startMs === Math.min(...allowed.map(row => row.startMs)) && plan.endMs === Math.max(...allowed.map(row => row.endMs)), '方案作用域与商品讲解段不一致');
    need(Array.isArray(plan.clips) && plan.clips.length > 0 && Array.isArray(plan.priceReview), '方案缺少有效逐刀数据');
    for (const clip of plan.clips) {
      need(shape(clip, ['candidateIds', 'startMs', 'endMs', 'text', 'roles', 'tags', 'coreIds']) && list(clip.candidateIds) && clip.candidateIds.length > 0
        && new Set(clip.candidateIds).size === clip.candidateIds.length && span(clip, source.durationMs) && string(clip.text) && list(clip.roles) && list(clip.tags)
        && list(clip.coreIds) && allowed.some(interval => encloses(interval, clip) && clip.candidateIds.every(id => candidates.get(id)?.intervalId === interval.id)), '方案切点越界或不属于该商品');
    }
    const review = idMap(plan.priceReview, 'id', '报价核对');
    for (const item of review.values()) need(shape(item, ['id', 'kind', 'evidence', 'replacedBy']) && allowed.some(range => candidates.get(item.id)?.intervalId === range.id)
      && ['current', 'reference', 'future', 'superseded', 'uncertain'].includes(item.kind) && Array.isArray(item.evidence) && item.evidence.length > 0 && item.evidence.every(integer)
      && list(item.replacedBy) && item.replacedBy.every(id => id !== item.id && review.get(id)?.kind === 'current')
      && ((item.kind === 'superseded') === (item.replacedBy.length > 0)), '报价核对来源无效');
  }
  return payload;
}

async function sourceIdentity(root, source, expectedKind) {
  const path = await productSourcePath(root, source.assetPath);
  const { size } = await stat(path);
  const reference = (await sharedMediaManifest(root)).items[source.assetPath];
  const identityKind = expectedKind ?? (reference?.sha256 ? reference.identityKind ?? 'sha256' : undefined);
  const identity = identityKind ? { identityKind, sha256: await mediaContentHash(path, { identityKind: identityKind === 'sha256' ? undefined : identityKind }) } : await mediaEditingIdentity(path);
  return { sha256: identity.sha256, size, durationMs: source.durationMs, identityKind: identity.identityKind ?? 'sha256' };
}

const checkedCandidate = candidate => ({ ...times(candidate), text: candidate.text, tags: candidate.tags, cueRange: candidate.cueRange });
const publicCandidateId = candidate => `cue-${sharedHash([candidate.cueRange, candidate.startMs, candidate.endMs, candidate.text]).slice(0, 24)}`;
const projectPlan = (plan, productId, intervalId, mapCandidate) => {
  const reviewIds = new Set((plan.priceReview ?? []).map(item => mapCandidate(item.id)).filter(Boolean));
  return {
    id: plan.id, version: plan.version, productId, intervalId, ...times(plan.scope), durationMs: plan.durationMs, sourceDurationMs: plan.sourceDurationMs,
    speed: plan.speed, durationVariant: plan.durationVariant, coreIds: plan.coreIds ?? [], coreLabels: plan.coreLabels ?? {},
    ...(plan.noPriceSeeding === true ? { noPriceSeeding: true } : {}),
    ...(plan.hookImmediateReveal === true ? { hookImmediateReveal: true } : {}),
    clips: plan.clips.map(clip => ({ candidateIds: clipIds(clip).map(mapCandidate), ...times(clip), text: clip.text, roles: clip.roles, tags: clip.tags ?? [], coreIds: clip.coreIds ?? [] })),
    priceReview: (plan.priceReview ?? []).map(item => {
      const id = mapCandidate(item.id);
      const mappedReplacedBy = (item.replacedBy ?? []).map(mapCandidate).filter(rep => rep && rep !== id && reviewIds.has(rep));
      return { id, kind: item.kind, evidence: item.evidence, replacedBy: item.kind === 'superseded' ? mappedReplacedBy : [] };
    }),
  };
};

function reviewedOfflineDiscovery(source, proof) {
  const { runId, results, receipts, reviewed, policy } = proof;
  const cues = validateDiscoveryCues(proof.cues, source.durationMs);
  const windows = discoveryWindows(cues, { ...policy, maxBytes: policy?.maxBytes ?? (policy?.cueEncoding ? DEFAULT_DISCOVERY_MAX_BYTES : LEGACY_DISCOVERY_MAX_BYTES), cueEncoding: policy?.cueEncoding ?? LEGACY_DISCOVERY_CUE_ENCODING });
  need(string(runId) && runId === reviewed?.runId && reviewed.sourceId === source.id && Array.isArray(results) && Array.isArray(receipts)
    && results.length === windows.length && receipts.length === windows.length, '离线拆品原始分窗或回包不完整');
  for (const [index, receipt] of receipts.entries()) {
    need(receipt?.provider === 'deepseek' && receipt.httpStatus === 200 && receipt.status === 'completed' && string(receipt.rawText)
      && sharedHash(receipt.rawText) === receipt.rawTextSha256, '离线拆品回包校验失败');
    const original = JSON.parse(receipt.rawText), result = results[index];
    if (sharedHash(original) === sharedHash(result)) continue;
    need(original.products.length === result.products.length, '离线复核改变了原始商品数');
    const repaired = { ...result, products: result.products.map((item, i) => {
      if (Object.hasOwn(original.products[i], 'evidence')) return item;
      const { evidence, ...unchanged } = item;
      return unchanged;
    }) };
    need(sharedHash(original) === sharedHash(repaired), '离线复核改变了原始回包的商品或讲解边界');
  }
  const base = combineDiscoveryWindows({ sourceId: source.id, runId, durationMs: source.durationMs, cues, windows, results });
  const rawProducts = idMap(base.products, 'id', '离线原始商品');
  const rawIntervals = idMap(base.intervals, 'id', '离线原始讲解');
  const renames = new Map();
  for (const group of reviewed.reviewedGroups ?? []) {
    const [first, ...rest] = group.original ?? [];
    need(rawProducts.get(first?.id)?.key === group.key && rest.length > 0 && Array.isArray(group.evidence) && group.evidence.length > 0
      && group.evidence.every(item => integer(item.cue) && cues[item.cue]?.text === item.text), '离线商品归并缺少原始依据');
    for (const item of [first, ...rest]) {
      need(rawProducts.get(item?.id)?.key === item.key && !renames.has(item.id), '离线商品归并未对应唯一原商品');
      renames.set(item.id, first.id);
    }
  }
  need(Array.isArray(reviewed.products) && reviewed.products.every(row => rawProducts.has(row.id) && (!renames.has(row.id) || renames.get(row.id) === row.id))
    && Array.isArray(reviewed.intervals) && reviewed.intervals.length === rawIntervals.size
    && reviewed.intervals.every(row => { const raw = rawIntervals.get(row.id); return raw && raw.startMs === row.startMs && raw.endMs === row.endMs
      && (renames.get(raw.productId) ?? raw.productId) === row.productId; }), '离线复核改变了原始商品范围');
  return reviewed;
}

async function readOfflineDiscoveryProof(root) {
  const dir = join(root, '.film', 'scoped-live-proof');
  const { id, results, policy } = await readJson(join(dir, '01-windows.json'));
  need(Array.isArray(results) && results.length > 0 && results.length <= 500, '离线拆品分窗数无效');
  const [reviewed, sourceReply, ...receipts] = await Promise.all([
    readJson(join(dir, '01-products-reviewed.json')), readJson(join(dir, 'asr.json')),
    ...results.map((_, index) => readJson(join(dir, `01-receipt-${index + 1}.json`))),
  ]);
  need(Array.isArray(sourceReply.result?.utterances), '离线拆品缺少原始转写');
  return { runId: id, results, policy, reviewed, receipts,
    cues: sourceReply.result.utterances.map(row => ({ startMs: row.start_time, endMs: row.end_time, text: row.text })) };
}

/** Build from a completed source run and caller-selected plan IDs. Caller data must match the formal journals exactly. */
export async function buildScopedLiveCache(root, { sourceId, productIds, results, offlineDiscovery, allowMergedProducts = false }) {
  const { analysis } = await readProductAnalysis(root);
  const source = analysis.sources.find(item => item.id === sourceId);
  need(source, '原片未登记');
  const intervals = analysis.intervals.filter(row => row.sourceId === sourceId && !row.sharedLayoutHidden && !row.joinedScopeIds?.length);
  const sourceProducts = new Set(intervals.map(row => row.productId));
  const products = analysis.products.filter(row => sourceProducts.has(row.id) && row.sourceIds.includes(sourceId) && !row.joinedInto);
  const discoveryRun = analysis.discoveryApplied?.findLast(row => row.sourceId === sourceId)?.runId;
  const discovery = await readJson(join(root, '.film', 'product-discovery', `${sharedHash(JSON.stringify(sourceId))}.json`))
    .catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  const proposal = discovery ? discovery.runs?.find(run => run.id === discoveryRun && run.status === 'complete')?.proposal
    : reviewedOfflineDiscovery(source, offlineDiscovery ?? await readOfflineDiscoveryProof(root));
  const originalIntervals = new Map((proposal?.intervals ?? []).map(row => [row.id, row]));
  const originalProducts = new Map((proposal?.products ?? []).map(row => [row.id, row.name]));
  const productById = new Map(analysis.products.map(row => [row.id, row]));
  const activeProductIds = new Set(products.map(row => row.id));
  const mergedTo = new Map();
  if (allowMergedProducts) {
    const byOrigProd = new Map();
    for (const orig of proposal?.intervals ?? []) {
      if (productById.has(orig.productId)) continue;
      const listForOrig = byOrigProd.get(orig.productId) ?? [];
      listForOrig.push(orig);
      byOrigProd.set(orig.productId, listForOrig);
    }
    const activeIntervalsById = new Map(intervals.map(row => [row.id, row]));
    for (const [origProdId, origList] of byOrigProd) {
      const currentTargets = new Set(origList.map(o => activeIntervalsById.get(o.id)?.productId).filter(Boolean));
      if (currentTargets.size !== 1 || origList.some(o => !activeIntervalsById.has(o.id))) continue;
      const targetId = [...currentTargets][0];
      const targetProd = productById.get(targetId);
      const origName = originalProducts.get(origProdId);
      if (!productById.has(origProdId) && activeProductIds.has(targetId) && originalProducts.has(origProdId) && originalProducts.has(targetId)
        && targetProd?.aliases?.some(a => a.name === origName && Array.isArray(a.evidence) && a.evidence.includes('人工确认合并'))) {
        mergedTo.set(origProdId, targetId);
      }
    }
  }
  const sameOwner = (originalProductId, currentProductId) => originalProductId === currentProductId
    || (allowMergedProducts && mergedTo.get(originalProductId) === currentProductId);
  need((!discovery || discovery.sourceId === sourceId) && proposal?.sourceId === sourceId && intervals.length === originalIntervals.size
    && products.every(row => originalProducts.get(row.id) === row.name)
    && intervals.every(row => { const original = originalIntervals.get(row.id); return original && sameOwner(original.productId, row.productId) && original.startMs === row.startMs && original.endMs === row.endMs; }),
  '商品或讲解范围与已采用的原始拆品记录不一致');
  const productMap = new Map(products.map((row, index) => [row.id, `p-${index + 1}`]));
  const intervalMap = new Map(intervals.map((row, index) => [row.id, `i-${index + 1}`]));
  need(list(productIds), '发布清单无效');
  const selected = new Set(productIds);
  need(selected.size === productIds.length && selected.size > 0 && [...selected].every(id => productMap.has(id)), '发布清单中存在未知或重复商品');
  const byProduct = idMap(results, 'productId', '逐品结果');
  need(byProduct.size === selected.size && [...selected].every(id => Array.isArray(byProduct.get(id)?.plans)), '逐品结果与所选清单不一致');
  const live = await readJson(join(root, '.film', 'live-analysis', `${sharedHash(sourceId)}.json`));
  const originals = new Map();
  for (const range of intervals.filter(row => selected.has(row.productId))) {
    const record = live.analyses?.[range.id], attempt = live.attempts?.[record?.currentRunId];
    if (record?.status !== 'complete' || attempt?.status !== 'complete' || !attempt.windows?.every(window => window.status === 'complete' && window.output)) continue;
    const merged = combineTextStructureWindows({ outputs: attempt.windows.map(window => window.output), sourceId, intervalId: range.id, cues: [] });
    for (const row of withSavedAnalysisSupplements(merged.candidates, attempt.visualPayoffCandidates, attempt.whiteboardSynthesizedCandidates)) {
      if (row.sourceId === sourceId && sameOwner(row.productId, range.productId) && row.intervalId === range.id) originals.set(`${attempt.id}\0${row.id}`, row);
    }
  }
  const local = [];
  const ranges = new Map(intervals.map(range => [range.id, range]));
  let transcript;
  for (const row of analysis.candidates) {
    if (row.sourceId !== sourceId || !selected.has(row.productId) || !ranges.has(row.intervalId) || row.origin !== 'ai-text') continue;
    const original = originals.get(`${row.runId}\0${row.id}`);
    if (!original || original.intervalId !== row.intervalId || !sameOwner(original.productId, row.productId)) continue;
    if (sharedHash(checkedCandidate(row)) === sharedHash(checkedCandidate(original))) { local.push(row); continue; }
    // An invalid trimmed cut may have been restored to the entire original
    // line. Only that exact ASR line is portable, never a local rewrite.
    const physical = original.details?.granularity?.physicalCut;
    if (!physical || row.text !== physical.sourceText || row.startMs !== physical.sourceStartMs || row.endMs !== physical.sourceEndMs
      || sharedHash(row.tags) !== sharedHash(original.tags) || sharedHash(row.cueRange) !== sharedHash(original.cueRange)
      || sharedHash(row.details?.granularity?.physicalCut) !== sharedHash(physical)) continue;
    transcript ??= await readProductTranscript(root, source);
    const selectedRange = productTranscriptRange(transcript, ranges.get(row.intervalId), source.durationMs);
    const first = selectedRange.cueIndices.indexOf(row.cueRange[0]);
    const last = selectedRange.cueIndices.indexOf(row.cueRange[1]);
    if (first >= 0 && last >= first && isVerifiedPhysicalCut(row, selectedRange.segments.slice(first, last + 1), transcript?.words).valid) local.push(row);
  }
  const candidateMap = new Map(local.map((row, index) => [row.id, `c-${index + 1}`]));
  const candidateById = new Map(local.map(row => [row.id, row]));
  const journalPath = join(root, '.film', 'ai-structure-plans');
  const journals = new Map();
  for (const file of await readdir(journalPath)) {
    if (!/^[a-f0-9]{64}\.json$/u.test(file)) continue;
    const journal = await readJson(join(journalPath, file));
    if (!isEditorGradeVersion(journal.version) || journal.sourceId !== sourceId || journal.key !== file.slice(0, -5)) continue;
    for (const round of journal.rounds ?? []) {
      if (round.status !== 'complete' || (round.receipt?.httpStatus !== 200 && !round.response)) continue;
      for (const plan of round.result?.plans ?? []) {
        const entries = journals.get(plan.id) ?? [];
        entries.push(plan);
        journals.set(plan.id, entries);
      }
    }
  }
  const plans = [];
  for (const [productId, result] of byProduct) {
    const mapJournal = new Map(local.filter(row => row.productId === productId).map(row => [publicCandidateId(row), candidateMap.get(row.id)]));
    for (const plan of result.plans) {
      need(plan.scope?.sourceId === sourceId && plan.scope.productId === productId && plan.clips?.every(clip => clip.sourceId === sourceId && clip.assetPath === source.assetPath
        && clipIds(clip).every(id => candidateById.get(id)?.productId === productId)), '方案夹带其他素材或未经核验的话术');
      const portable = projectPlan(plan, productMap.get(productId), plan.scope.intervalId === '__all__' ? '__all__' : intervalMap.get(plan.scope.intervalId), id => candidateMap.get(id) ?? mapJournal.get(id));
      need(journals.get(plan.id)?.some(original => original.scope?.sourceId === 'public-source' && original.scope.productId === 'public-product'
        && sharedHash(projectPlan(original, portable.productId, portable.intervalId, id => mapJournal.get(id))) === sharedHash(portable)), `方案 ${plan.id} 与原始正式完成记录不一致`);
      plans.push(portable);
    }
  }
  return validateScopedLiveCache({ schema, source: await sourceIdentity(root, source),
    coverage: { products: products.length, intervals: intervals.length, selectedProducts: selected.size, plans: plans.length },
    selectedProductIds: productIds.map(id => productMap.get(id)), products: products.map(row => ({ id: productMap.get(row.id), name: row.name })),
    intervals: intervals.map(row => ({ id: intervalMap.get(row.id), productId: productMap.get(row.productId), ...times(row) })),
    candidates: local.map(row => ({ id: candidateMap.get(row.id), intervalId: intervalMap.get(row.intervalId), ...checkedCandidate(row) })), plans });
}

const sourceLayout = (analysis, sourceId) => ({
  products: analysis.products.filter(row => row.sourceIds.includes(sourceId)),
  intervals: analysis.intervals.filter(row => row.sourceId === sourceId),
  candidates: analysis.candidates.filter(row => row.sourceId === sourceId),
  scopes: (analysis.scopes ?? []).filter(row => row.sourceId === sourceId),
  unassigned: (analysis.unassigned ?? []).filter(row => row.sourceId === sourceId),
  manualEdits: (analysis.manualEdits ?? []).filter(row => row.sourceIds.includes(sourceId)),
  discoveryApplied: (analysis.discoveryApplied ?? []).filter(row => row.sourceId === sourceId),
});

const same = (a, b) => sharedHash(a) === sharedHash(b);
const stableRows = rows => [...rows].sort((a, b) => a.id.localeCompare(b.id));
const candidateSignature = ({ id, ...candidate }) => sharedHash(candidate);

/** Return next→base candidate identities for a strict expansion. */
function expansionMap(base, next) {
  validateScopedLiveCache(base);
  validateScopedLiveCache(next);
  if (!same(base.source, next.source) || !same(stableRows(base.products), stableRows(next.products))
    || !same(stableRows(base.intervals), stableRows(next.intervals))) return null;
  const before = new Set(base.selectedProductIds), after = new Set(next.selectedProductIds);
  if (after.size < before.size || [...before].some(id => !after.has(id))) return null;
  const addsProducts = after.size > before.size;
  if (!addsProducts && next.plans.length <= base.plans.length) return null;
  const owners = new Map(next.intervals.map(row => [row.id, row.productId]));
  const groups = Map.groupBy(next.candidates.filter(row => before.has(owners.get(row.intervalId))), candidateSignature);
  const candidateIds = new Map();
  if ([...groups.values()].reduce((count, rows) => count + rows.length, 0) !== base.candidates.length) return null;
  for (const candidate of base.candidates) {
    const group = groups.get(candidateSignature(candidate));
    if (group?.length !== 1 || candidateIds.has(group[0].id)) return null;
    candidateIds.set(group[0].id, candidate.id);
  }
  const oldPlans = new Map(next.plans.filter(plan => before.has(plan.productId)).map(plan => [plan.id, plan]));
  if (oldPlans.size < base.plans.length) return null;
  const nextPlansByProduct = Map.groupBy(oldPlans.values(), plan => plan.productId);
  for (const [productId, plans] of Map.groupBy(base.plans, plan => plan.productId)) {
    const nextPlans = nextPlansByProduct.get(productId);
    if (!nextPlans || !same(plans.map(plan => plan.id), nextPlans.slice(0, plans.length).map(plan => plan.id))) return null;
  }
  for (const old of base.plans) {
    const plan = oldPlans.get(old.id);
    if (!plan || !same(old, { ...plan, clips: plan.clips.map(clip => ({ ...clip, candidateIds: clip.candidateIds.map(id => candidateIds.get(id)) })),
      priceReview: plan.priceReview.map(item => ({ ...item, id: candidateIds.get(item.id), replacedBy: item.replacedBy.map(id => candidateIds.get(id)) })) })) return null;
  }
  return candidateIds;
}

export function isScopedLiveCacheExpansion(basePayload, nextPayload) {
  try { return expansionMap(basePayload, nextPayload) !== null; }
  catch { return false; }
}

function localIdMap(payload, source, overrides = new Map()) {
  const ref = sharedHash([source.id, sharedHash(payload)]).slice(0, 30);
  return new Map([...payload.products, ...payload.intervals, ...payload.candidates].map(({ id }) => [id, overrides.get(id) ?? `scoped-${ref}-${id}`]));
}

function mapped(payload, source, ids = localIdMap(payload, source)) {
  const id = portable => ids.get(portable);
  const intervals = payload.intervals.map(({ id: key, productId, ...range }) => ({ ...range, id: id(key), productId: id(productId), sourceId: source.id }));
  const byInterval = new Map(payload.intervals.map(row => [row.id, row]));
  const byCandidate = new Map(payload.candidates.map(row => [row.id, row]));
  const layout = {
    products: payload.products.map(({ id: key, name }) => ({ id: id(key), name, sourceIds: [source.id] })),
    intervals,
    candidates: payload.candidates.map(({ id: key, intervalId, ...row }) => ({ ...row, id: id(key), intervalId: id(intervalId), productId: id(byInterval.get(intervalId).productId), sourceId: source.id, origin: 'shared-scoped-live', version: 'text-structure-v2' })),
  };
  const plans = payload.plans.map(({ productId, intervalId, startMs, endMs, clips, priceReview, ...rest }) => ({
    ...rest, generationMethod: 'ai', scope: { sourceId: source.id, productId: id(productId), intervalId: intervalId === '__all__' ? intervalId : id(intervalId), startMs, endMs },
    clips: clips.map(({ candidateIds, ...clip }) => ({ ...clip, candidateId: id(candidateIds[0]), parentCandidateId: id(candidateIds[0]),
      candidateIds: candidateIds.map(id), intervalId: id(byCandidate.get(candidateIds[0]).intervalId), sourceId: source.id, assetPath: source.assetPath })),
    priceReview: priceReview.map(({ id: key, replacedBy, ...item }) => ({ ...item, id: id(key), ...(replacedBy.length ? { replacedBy: replacedBy.map(id) } : {}) })),
  }));
  return { layout, view: { sourceId: source.id, payloadHash: sharedHash(payload), productIds: payload.selectedProductIds.map(id), plans, coverage: { ...payload.coverage, candidates: payload.candidates.length } } };
}

function importedLayoutMatches(analysis, sourceId, layout) {
  return sharedHash(sourceLayout(analysis, sourceId)) === sharedHash({ ...layout, scopes: [], unassigned: [], manualEdits: [], discoveryApplied: [] });
}

const emptyLayout = current => current.products.length <= 1 && current.products.every(row => row.sourceIds.length === 1 && !row.joinedInto)
  && ['intervals', 'candidates', 'scopes', 'unassigned', 'manualEdits', 'discoveryApplied'].every(key => current[key].length === 0);

function encodeLocal(payload, ids) {
  const mapping = [...ids];
  return { payload, mapping, checksum: sharedHash([payload, mapping]) };
}

function decodeLocal(record, source) {
  const legacy = shape(record, ['payload', 'checksum']);
  need((legacy || shape(record, ['payload', 'mapping', 'checksum']))
    && sharedHash(legacy ? record.payload : [record.payload, record.mapping]) === record.checksum, '本机共享副本校验失败');
  const payload = validateScopedLiveCache(record.payload);
  if (legacy) return { payload, ids: localIdMap(payload, source), record };
  const defaults = localIdMap(payload, source);
  need(Array.isArray(record.mapping) && record.mapping.length === defaults.size && record.mapping.every(row => Array.isArray(row)
    && row.length === 2 && defaults.has(row[0]) && typeof row[1] === 'string' && /^scoped-[a-f0-9]{30}-[pic]-\d+$/u.test(row[1])
    && row[0][0] === row[1].split('-')[2]), '本机共享映射无效');
  const ids = new Map(record.mapping);
  need(ids.size === defaults.size && new Set(ids.values()).size === ids.size, '本机共享映射含重复标识');
  return { payload, ids, record };
}

async function savedLocal(root, source) {
  const saved = await readJson(localFile(root, source.id)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!saved) return [];
  return (shape(saved, ['next', 'previous']) ? [saved.next, saved.previous].filter(Boolean) : [saved]).map(record => decodeLocal(record, source));
}

function committedLocal(records, analysis, source) {
  return records.find(record => importedLayoutMatches(analysis, source.id, mapped(record.payload, source, record.ids).layout));
}

/** Adopt an empty source, extend an expansion, or install a clean revision under the native edit queue. */
export async function adoptScopedLiveCache(root, sourceId, payload, { expectedAnalysis, probeSource, basePayload, allowRevision = false, beforeCommit } = {}) {
  validateScopedLiveCache(payload);
  if (basePayload !== undefined) {
    need(allowRevision ? same(basePayload.source, payload.source) : isScopedLiveCacheExpansion(basePayload, payload), '新缓存没有完整保留发布基线');
  }
  const file = localFile(root, sourceId);
  let view;
  await updateProductAnalysis(root, async analysis => {
    if (expectedAnalysis !== undefined) need(sharedHash(analysis) === sharedHash(expectedAnalysis), '已有工程修改，未采用共享缓存');
    const source = analysis.sources.find(item => item.id === sourceId);
    need(source, '本机原片未登记');
    need(sharedHash(await sourceIdentity(root, source, payload.source.identityKind)) === sharedHash(payload.source), '本机原片与共享缓存的原片身份不一致');
    const records = await savedLocal(root, source);
    const previous = committedLocal(records, analysis, source);
    if (previous && same(previous.payload, payload)) {
      view = mapped(payload, source, previous.ids).view;
      return analysis;
    }
    let ids;
    if (previous) {
      if (basePayload !== undefined) need(same(previous.payload, basePayload), '本机已采用的缓存与发布基线不同，未覆盖');
      if (allowRevision) {
        ids = localIdMap(payload, source);
      } else {
        const candidateIds = expansionMap(previous.payload, payload);
        need(candidateIds, '新缓存不是本机未修改布局的严格扩展，未覆盖');
        const overrides = new Map([...payload.products, ...payload.intervals].map(row => [row.id, previous.ids.get(row.id)]));
        for (const [next, base] of candidateIds) overrides.set(next, previous.ids.get(base));
        ids = localIdMap(payload, source, overrides);
      }
    } else {
      need(emptyLayout(sourceLayout(analysis, sourceId)), '本机已有拆品、分析或个人调整，未覆盖');
      ids = localIdMap(payload, source);
    }
    const data = mapped(payload, source, ids);
    view = data.view;
    await beforeCommit?.();
    // Keep the previously committed layout readable if layout saving fails
    // after the replacement sidecar is durable.
    await mkdir(directory(root), { recursive: true });
    await writeAtomic(file, `${JSON.stringify({ next: encodeLocal(payload, ids), previous: previous?.record ?? null })}\n`);
    return { ...analysis, products: [...analysis.products.filter(row => !row.sourceIds.includes(sourceId)), ...data.layout.products],
      intervals: [...analysis.intervals.filter(row => row.sourceId !== sourceId), ...data.layout.intervals],
      candidates: [...analysis.candidates.filter(row => row.sourceId !== sourceId), ...data.layout.candidates] };
  }, probeSource, { preserveHistory: true });
  reads.getStore()?.delete(file);
  return view;
}

/** Stale, uncommitted or personally edited layouts do not expose shared plans. */
export function readScopedLiveCache(root, sourceId) {
  const request = reads.getStore();
  if (!request) return readCurrent(root, sourceId);
  const key = localFile(root, sourceId);
  if (!request.has(key)) request.set(key, readCurrent(root, sourceId));
  return request.get(key);
}

async function readCurrent(root, sourceId) {
  const { analysis } = await readProductAnalysis(root);
  const source = analysis.sources.find(item => item.id === sourceId);
  if (!source) return null;
  const committed = committedLocal(await savedLocal(root, source), analysis, source);
  if (!committed || !same(await sourceIdentity(root, source, committed.payload.source.identityKind), committed.payload.source)) return null;
  return mapped(committed.payload, source, committed.ids).view;
}
