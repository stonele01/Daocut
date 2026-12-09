/** Recheck the chronological price context, then select up to three distinct routes. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inspectAiRequiredInput, createAiRequiredRequest } from './ai-structure-required.mjs';
import { AI_STRUCTURE_VARIANTS_VERSION, validateAiStructureVariants, getAiVariantsCoverage } from './ai-structure-variants.mjs';
import { isStandaloneIsolatedMicroPatch, isSuspenseOrAnchorContrastHook } from './ai-structure-order.mjs';
import { extractCurrentPriceAmount } from './product-final-price.mjs';
import { applyPostVisualPlanGate } from './plan-visual-gate.mjs';
import { buildGlobalMaterialRotation, buildSiblingExclusionPool, computeCrossOpeningBodyOverlapLimit, CROSS_OPENING_MAX_BODY_OVERLAP_LONG, CROSS_OPENING_MAX_BODY_OVERLAP_SHORT, isRescuableAdvisoryPendingPrice, validateSiblingVariantExclusion, SIBLING_SUFFICIENT_CANDIDATES, SIBLING_MAX_POST_HOOK_OVERLAP_NORMAL, SIBLING_MAX_POST_HOOK_OVERLAP_SHORT } from './structure-composition.mjs';
import { classifyCoreTiers, hasNumericPriceDigit, isHostConfirmedSpeech, isLiveInteractionPurchaseFiller, isPriceComparisonText, isSoftAudienceRecommendation, isVisualTagRejected } from './speech-granularity.mjs';
import { isPureRestoreOriginalPriceQuote } from './spoken-price.mjs';
import { INLINE_TRANSCRIPT_V13_VERSION, INLINE_TRANSCRIPT_V13_PROMPT, INLINE_TRANSCRIPT_VERSION, INLINE_TRANSCRIPT_PROMPT, isInlineTranscriptVersion, encodeInlineStructureRequest, decodeInlineStructureValue, decodeInlinePriceAudit } from './ai-structure-inline.mjs';

export const AI_STRUCTURE_PRICED_VERSION = 'ai-structure-plans-v8';
export const AI_STRUCTURE_PRICED_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v8.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const FLEXIBLE_VERSION = 'ai-structure-plans-v9';
export const FLEXIBLE_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v9.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const MULTI_CORE_VERSION = 'ai-structure-plans-v10';
export const MULTI_CORE_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v10.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const WHOLE_LIVE_VERSION = 'ai-structure-plans-v11';
export const WHOLE_LIVE_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v11.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const EDITOR_GRADE_VERSION = 'ai-structure-plans-v12';
export const EDITOR_GRADE_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v12.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export { INLINE_TRANSCRIPT_V13_VERSION, INLINE_TRANSCRIPT_V13_PROMPT, INLINE_TRANSCRIPT_VERSION, INLINE_TRANSCRIPT_PROMPT, isInlineTranscriptVersion };
export const isEditorGradeVersion = version => version === EDITOR_GRADE_VERSION || isInlineTranscriptVersion(version);
export const isFlexibleVersion = version => version === FLEXIBLE_VERSION || version === MULTI_CORE_VERSION || version === WHOLE_LIVE_VERSION || isEditorGradeVersion(version);
export function flexibleInput(input, version = FLEXIBLE_VERSION) {
  return {
    ...input,
    engineInput: {
      ...input.engineInput,
      flexibleClosing: true,
      allowAdditionalCores: version === MULTI_CORE_VERSION || version === WHOLE_LIVE_VERSION || isEditorGradeVersion(version),
      wholeLiveRules: version === WHOLE_LIVE_VERSION || isEditorGradeVersion(version),
      optionalIntro: isEditorGradeVersion(version),
      editorGradeRules: isEditorGradeVersion(version),
      inlineTranscript: isInlineTranscriptVersion(version) ? version : false,
    },
  };
}
export const MAX_OPENING_VARIANTS = 3;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = message => { throw Object.assign(Error(message), { code: 'AI_STRUCTURE_INVALID_RESPONSE' }); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCurrent = item => item?.review?.price?.kind === 'current' && item.review.price.evidence?.length > 0;
const PROMOTE_LAUNCH_RE = /(?:上链接|改价|改成|改了?\s*(?:\d|[零一二两三四五六七八九十百幺])|清货|清仓|破价|只收你?|我卖|到手|(?:[零一二两三四五六七八九十百幺\d]+(?:块[零一二三四五六七八九\d]?|块钱|元)?)\s*上(?:$|[\s，,。！？!?]))/u;
const PROMOTE_ANCHOR_RE = /(?:专柜|线下|商场|平时|一直卖|原价|日常价|市场价|别人|外面|外边|同行|夜市|两三百|三四百|新品首发|卖过|老款|旧款|升级前|上一代|老版本)/u;
const PROMOTE_FUTURE_RE = /(?:还没想好|恢复正常价格|恢复原价|等会没券)/u;

/** Identify pure old-model / pre-upgrade reference quotes ("老款68。") that never carry a live-deal current offer. */
export function isPureOldModelReferenceQuote(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  return /(?:老款|旧款|升级前|上一代|老版本)/u.test(s)
    && !/(?:新款|升级款|升级后|第二代|二代|今天卖|现在卖|上链接|改价|改到|改成)/u.test(s);
}

/** Determine whether a visual tag carries a verified explicit whiteboard deal price. */
export function hasVerifiedWhiteboardCurrentPrice(cand, vt) {
  if (!cand || !vt || isVisualTagRejected(vt)) return false;
  const ev = vt.whiteboardEvent;
  if (!ev || ev.usableAsPriceOrCtaClip !== true) return false;
  if (ev.actionType !== 'explicit_whiteboard_price') return false;
  if (!Number.isFinite(ev.whiteboardPrice) || ev.whiteboardPrice <= 0) return false;
  return !isPureRestoreOriginalPriceQuote(cand.text);
}

/** Allow whole-lecture 03 audit to promote mislabeled reference quotes with explicit live-deal launch signals or verified whiteboard price. */
export function canPromoteReferenceToCurrent(cand, decision, range, vt = null) {
  const hasCueEvidence = Array.isArray(range) && Array.isArray(decision?.evidence)
    && decision.evidence.some(cue => cue >= range[0] && cue <= range[1]);
  if (!hasCueEvidence) return false;
  if (hasVerifiedWhiteboardCurrentPrice(cand, vt)) return true;
  const text = String(cand?.text ?? '').trim();
  if (!text || !hasNumericPriceDigit(text)) return false;
  if (isPureRestoreOriginalPriceQuote(text)) return false;
  if (!PROMOTE_LAUNCH_RE.test(text)) return false;
  if (PROMOTE_ANCHOR_RE.test(text) || PROMOTE_FUTURE_RE.test(text)) return false;
  return true;
}

function pricedVersion(engineInput) {
  if (engineInput.inlineTranscript) return typeof engineInput.inlineTranscript === 'string' ? engineInput.inlineTranscript : INLINE_TRANSCRIPT_VERSION;
  if (engineInput.editorGradeRules) return EDITOR_GRADE_VERSION;
  if (engineInput.wholeLiveRules) return WHOLE_LIVE_VERSION;
  if (engineInput.allowAdditionalCores) return MULTI_CORE_VERSION;
  return engineInput.flexibleClosing ? FLEXIBLE_VERSION : AI_STRUCTURE_PRICED_VERSION;
}

export function inspectAiPricedInput(engineInput) {
  const base = inspectAiRequiredInput(engineInput);
  const version = pricedVersion(engineInput);
  return { ...base, version,
    inputHash: hash(engineInput.localVisualHash ? [version, base.inputHash, engineInput.cues, engineInput.cueIndices, engineInput.localVisualHash] : [version, base.inputHash, engineInput.cues, engineInput.cueIndices]) };
}

export function createAiPricedRequest(input, options = {}) {
  const body = JSON.parse(createAiRequiredRequest(input, options).input);
  const candidates = new Map(input.engineInput.candidates.map(item => [item.id, item]));
  body.rules = { ...body.rules, maxVariantsPerOpening: MAX_OPENING_VARIANTS, priceContextRequired: true };
  if (input.engineInput.flexibleClosing) Object.assign(body.rules, { requiredRoles: ['intro', 'core'], currentPriceRequired: false, purchaseLast: body.units.some(unit => unit.roles.includes('purchase')), closingPriority: [['purchase'], ['offer', 'currentPrice'], ['core']] });
  if (input.engineInput.allowAdditionalCores) {
    body.rules.preferredMaxCoreUnits = body.rules.maxCoreUnits;
    delete body.rules.maxCoreUnits;
  }
  if (input.engineInput.wholeLiveRules) {
    body.rules.shortMinDurationMs = 13846;
    body.rules.shortMinSourceDurationMs = 18000;
    body.rules.allowTieredPrices = true;
    body.rules.dedupOverlappingAudio = true;
  }
  if (input.engineInput.editorGradeRules) {
    const inspected = inspectAiPricedInput(input.engineInput);
    const eligibleItems = inspected.reviewItems.filter(item => !item.issues.length);
    const maxPostHookOverlap = eligibleItems.length >= SIBLING_SUFFICIENT_CANDIDATES
      ? SIBLING_MAX_POST_HOOK_OVERLAP_NORMAL
      : SIBLING_MAX_POST_HOOK_OVERLAP_SHORT;
    Object.assign(body.rules, {
      requiredRoles: ['core'],
      optionalIntro: true,
      editorGradeRules: true,
      goldenFiveStageOrder: true,
      forbidMisplacedIntro: true,
      forbidInterleavedTimeJump: true,
      preferPricePushSequence: true,
      minDurationMs: 20000,
      maxDurationMs: 40000,
      minSourceDurationMs: 26000,
      maxSourceDurationMs: 52000,
      allowShorterWhenMaterialLimited: true,
      sharedCoreFission: true,
      maxPostHookOverlap,
      crossOpeningMaxBodyOverlap: computeCrossOpeningBodyOverlapLimit(eligibleItems, candidates),
      forbidSubsetDuplicate: true,
      preferDistinctClosingPurchase: true,
    });
  }
  const coreTiers = input.engineInput.editorGradeRules ? classifyCoreTiers(input.engineInput.candidates) : null;
  body.units = body.units.map(unit => {
    const candidate = candidates.get(unit.id);
    const auditTaggedPrice = input.engineInput.flexibleClosing && candidate.tags?.includes('价格机制') && !unit.roles.includes('price');
    const vt = candidate?.details?.visualTag ?? (input.visibility !== 'shared' ? input.lightVisualTags?.[unit.id] : undefined);
    return {
      ...unit,
      ...(input.engineInput.wholeLiveRules ? {
        startMs: candidate.startMs,
        endMs: candidate.endMs,
        ...(input.localIntervalIds?.[unit.id] ? { intervalId: input.localIntervalIds[unit.id] } : {}),
      } : {}),
      ...(coreTiers?.has(unit.id) ? { coreTier: coreTiers.get(unit.id) } : {}),
      ...(input.engineInput.editorGradeRules && candidate?.details?.composition?.emotionHook ? { emotionHook: true } : {}),
      ...(input.engineInput.editorGradeRules && (candidate?.details?.composition?.priceComparison || isPriceComparisonText(unit.text, unit.roles)) ? { priceComparison: true } : {}),
      ...(input.engineInput.editorGradeRules && vt ? {
        visualTag: {
          shotScale: vt.shotScale,
          actionDemo: vt.actionDemo,
          productCloseup: vt.productCloseup,
          ...(vt.vlmLabel ? { vlmLabel: vt.vlmLabel } : {}),
          ...(vt.visualPayoffExtended ? { visualPayoffExtended: true } : {}),
          ...(vt.whiteboardEvent?.usableAsPriceOrCtaClip ? {
            whiteboard: {
              actionType: vt.whiteboardEvent.actionType,
              ...(vt.whiteboardEvent.whiteboardPrice !== null && vt.whiteboardEvent.whiteboardPrice !== undefined ? { whiteboardPrice: vt.whiteboardEvent.whiteboardPrice } : {}),
              ...(vt.whiteboardEvent.whiteboardText ? { whiteboardText: vt.whiteboardEvent.whiteboardText } : {}),
              ...(vt.whiteboardEvent.teaseOnly ? { teaseOnly: true } : {}),
            },
          } : {}),
        },
      } : {}),
      ...(auditTaggedPrice ? { roles: [...unit.roles, 'price'] } : {}),
      cueRange: candidate.cueRange,
    };
  });
  if (input.engineInput.editorGradeRules) {
    const inspected = inspectAiPricedInput(input.engineInput);
    const eligibleItems = inspected.reviewItems.filter(item => !item.issues.length);
    const eligibleById = new Map(eligibleItems.map(item => [item.candidateId, item]));
    const coreIdSet = new Set(eligibleItems.filter(item => item.review.roles.includes('core')).map(item => item.candidateId));
    const singleTarget = body.openingIds.length === 1 ? body.openingIds[0] : null;
    const siblingExclusion = {};
    const priorPrices = options.previousPrices instanceof Map ? options.previousPrices
      : Array.isArray(options.previousPrices) && options.previousPrices.length
        ? new Map(options.previousPrices.filter(p => p && typeof p.id === 'string').map(p => [p.id, p]))
        : null;
    for (const openingId of body.openingIds) {
      const priorForOpening = (body.previous ?? []).filter(seq => Array.isArray(seq) && seq[0] === openingId);
      if (!priorForOpening.length) continue;
      const fissionBucket = { primary: 0, secondary: 0 };
      for (const seq of priorForOpening) {
        const hasPrimary = seq.some(id => coreIdSet.has(id) && coreTiers?.get(id) === 'primary');
        fissionBucket[hasPrimary ? 'primary' : 'secondary'] += 1;
      }
      const pool = buildSiblingExclusionPool({
        openingId,
        previousSequences: priorForOpening,
        eligibleItems,
        candidatesById: candidates,
        prices: priorPrices,
        coreTiers,
        fissionBucket,
      });
      siblingExclusion[openingId] = {
        excludedIds: [],
        usedClosingPurchaseIds: pool.usedClosingPurchaseIds,
        exemptPriceAnchorId: pool.exemptPriceAnchorId,
        exemptClosingPurchaseId: pool.exemptClosingPurchaseId,
        maxPostHookOverlap: pool.maxPostHookOverlap,
        physicallyFiltered: false,
      };
    }
    if (Object.keys(siblingExclusion).length) body.siblingExclusion = siblingExclusion;
    const allPrevious = Array.isArray(options.previous) && options.previous.length
      ? options.previous
      : (Array.isArray(body.previous) ? body.previous : []);
    if (allPrevious.length > 0) {
      const rot = buildGlobalMaterialRotation({
        previousSequences: allPrevious,
        eligibleItems,
        candidatesById: candidates,
        prices: priorPrices,
      });
      body.materialRotation = {
        totalExistingPlans: rot.totalExistingPlans,
        crossOpeningMaxBodyOverlap: rot.crossOpeningMaxBodyOverlap,
        freshBodyIds: rot.freshBodyIds.slice(0, 40),
        overheatedBodyIds: rot.overheatedBodyIds.slice(0, 20),
        leastUsedPriceIds: rot.leastUsedPriceIds.slice(0, 10),
        leastUsedPurchaseIds: rot.leastUsedPurchaseIds.slice(0, 10),
      };
    }
  }
  // Price changes and their conditions may be outside an isolated candidate.
  // Supply the whole selected lecture, with original cue IDs, before variable targets.
  const { units, rules, ...variable } = body;
  const transcript = input.engineInput.cues.map((cue, index) => [input.engineInput.cueIndices?.[index] ?? index, cue.text]);
  if (input.engineInput.flexibleClosing) {
    const indexByCue = new Map(transcript.map(([id], index) => [id, index]));
    for (const unit of units) {
      const [first, last] = unit.cueRange;
      const start = indexByCue.get(first), end = indexByCue.get(last);
      if (start === undefined || end === undefined || end - start !== last - first) continue;
      const original = transcript.slice(start, end + 1).map(([, text]) => text).join('');
      if (original === unit.text) delete unit.text;
    }
  }
  const request = input.engineInput.inlineTranscript
    ? encodeInlineStructureRequest({ rules, units, transcript, variable, engineInput: input.engineInput, version: pricedVersion(input.engineInput) })
    : { system: input.engineInput.editorGradeRules ? EDITOR_GRADE_PROMPT : input.engineInput.wholeLiveRules ? WHOLE_LIVE_PROMPT : input.engineInput.allowAdditionalCores ? MULTI_CORE_PROMPT : input.engineInput.flexibleClosing ? FLEXIBLE_PROMPT : AI_STRUCTURE_PRICED_PROMPT, input: JSON.stringify({ rules, units, transcript, ...variable }) };
  if (Buffer.byteLength(request.system + request.input, 'utf8') > 128000) {
    const error = Object.assign(Error('完整话术及报价上下文超过本轮输入预算，未截断素材或发送请求'), { code: 'AI_STRUCTURE_INPUT_TOO_LARGE' });
    throw Object.defineProperty(error, 'lookupRequest', { value: request });
  }
  return request;
}

const PRICE_SKU_QTY_RE = /(\d+|[一二两三四五六七八九十]+)\s*(?:条|双|件|盒|瓶|袋|套|个|包|只|支|罐|桶|片|贴)/u;
const PRICE_SKU_SIZE_RE = /(超大码|大码|中码|小码|均码|S码|M码|L码|XL|XXL)/iu;
const EXPLICIT_PRICE_CHANGE_RE = /(?:改价|破价|只要|降到|清仓|清货|改(?:\d|[一二两三四五六七八九十])|最后(?:\d|[一二两三四五六七八九十]))/u;

function isSameSkuSpecForPriceChange(oldUnit, curUnit) {
  const oldCond = oldUnit?.details?.composition?.conditions ?? {};
  const curCond = curUnit?.details?.composition?.conditions ?? {};
  for (const key of ['数量', '套餐', '档位', '规格', '尺码', 'quantity', 'pack', 'tier']) {
    if (Object.hasOwn(oldCond, key) && Object.hasOwn(curCond, key) && oldCond[key] !== curCond[key]) return false;
  }
  const oldQty = PRICE_SKU_QTY_RE.exec(String(oldUnit?.text ?? ''))?.[1];
  const curQty = PRICE_SKU_QTY_RE.exec(String(curUnit?.text ?? ''))?.[1];
  if (oldQty && curQty && oldQty !== curQty) return false;
  const oldSize = PRICE_SKU_SIZE_RE.exec(String(oldUnit?.text ?? ''))?.[1]?.toLowerCase();
  const curSize = PRICE_SKU_SIZE_RE.exec(String(curUnit?.text ?? ''))?.[1]?.toLowerCase();
  if (oldSize && curSize && oldSize !== curSize) return false;
  return true;
}

function healSupersededPricePointers(decisions, candidateById, inspected) {
  const reviewMap = new Map(inspected.reviewItems.map(item => [item.candidateId, item]));
  const currents = [...decisions.values()]
    .filter(item => item.kind === 'current')
    .sort((a, b) => (candidateById.get(a.id)?.startMs ?? 0) - (candidateById.get(b.id)?.startMs ?? 0));
  for (const decision of decisions.values()) {
    if (decision.kind !== 'superseded' || (Array.isArray(decision.replacedBy) && decision.replacedBy.length > 0)) continue;
    const oldCand = candidateById.get(decision.id);
    if (!oldCand) continue;
    const oldItem = reviewMap.get(decision.id);
    const oldUnit = { ...oldCand, details: { ...(oldCand.details ?? {}), ...(oldItem ? { composition: oldItem.review } : {}) } };
    const matched = currents.filter((cur) => {
      if (cur.id === decision.id) return false;
      const curCand = candidateById.get(cur.id);
      if (!curCand || curCand.startMs < oldCand.endMs) return false;
      const curItem = reviewMap.get(cur.id);
      const curUnit = { ...curCand, details: { ...(curCand.details ?? {}), ...(curItem ? { composition: curItem.review } : {}) } };
      return isSameSkuSpecForPriceChange(oldUnit, curUnit) && EXPLICIT_PRICE_CHANGE_RE.test(String(curCand.text ?? ''));
    });
    if (!matched.length) continue;
    const best = matched[0];
    decision.replacedBy = matched.map(item => item.id);
    decision.evidence = [...new Set([...decision.evidence, ...best.evidence])];
  }
}

function hasAbortedPriceTeaseWithoutCurrent(engineInput, decisions) {
  if (!engineInput?.editorGradeRules) return false;
  if ([...decisions.values()].some(d => d.kind === 'current')) return false;
  if ([...decisions.values()].some(d => d.kind === 'future')) return true;
  const textPool = [
    ...(engineInput.cues ?? []).map(cue => String(cue?.text ?? '')),
    ...(engineInput.candidates ?? []).map(cand => String(cand?.text ?? '')),
  ].join('\n');
  return /(?:还没想好要不要破价|没想好破不破价|拿\s*\d+\s*单宠|价格谈下来了|改价格(?!.*只要\d)|明天给你上|要下播|准备下播|等.{0,10}报价|报价.{0,8}等你|明天买|明天再(?:买|播|来)|你们累了吧)/u.test(textPool);
}

const SEEDING_REJECT_TEASER_RE = /(?:还没想好要不要破价|没想好破不破价|价格谈下来了|明天给你上|要下播|准备下播|等.{0,10}报价|报价.{0,8}等你|明天买|明天再(?:买|播|来)|你们累了吧)/u;

/**
 * Permit price-free "纯种草版" plans ONLY when a lecture has zero current/future deal quotes,
 * spans at least 60s with >=2 eligible selling points, and is not a price-tease/sign-off clip.
 */
export function isEligibleNoPriceSeedingLecture(engineInput, decisions, eligibleCores = []) {
  if (!engineInput?.editorGradeRules) return false;
  if ([...decisions.values()].some(d => d.kind === 'current' || d.kind === 'future')) return false;
  const hasRawCurrentOrFuture = (engineInput.candidates ?? []).some(c => {
    const kind = c?.details?.composition?.price?.kind;
    return kind === 'current' || kind === 'future';
  }) || (engineInput.semanticReview?.entries ?? []).some(entry => {
    const kind = entry?.price?.kind;
    return kind === 'current' || kind === 'future';
  });
  if (hasRawCurrentOrFuture) return false;
  const hasUnmarkedLiveDealPrice = (engineInput.candidates ?? []).some(c => {
    if (!c) return false;
    const comp = c?.details?.composition;
    if (comp?.subject?.kind === 'other' || comp?.speakerRole === 'offscreen_assistant') return false;
    const text = String(c.text ?? '').trim();
    return Boolean(
      text
      && hasNumericPriceDigit(text)
      && PROMOTE_LAUNCH_RE.test(text)
      && !PROMOTE_ANCHOR_RE.test(text)
      && !PROMOTE_FUTURE_RE.test(text),
    );
  });
  if (hasUnmarkedLiveDealPrice) return false;
  const scopeDur = Number.isFinite(engineInput.scope?.startMs) && Number.isFinite(engineInput.scope?.endMs)
    ? Math.max(0, engineInput.scope.endMs - engineInput.scope.startMs)
    : 0;
  if (scopeDur < 60_000 || eligibleCores.length < 2) return false;
  const textPool = [
    ...(engineInput.cues ?? []).map(cue => String(cue?.text ?? '')),
    ...(engineInput.candidates ?? []).map(cand => String(cand?.text ?? '')),
  ].join('\n');
  return !SEEDING_REJECT_TEASER_RE.test(textPool);
}

/** Allow whole-lecture 03 audit to admit an unmarked candidate when it states a concrete numeric deal price (or shows an explicit whiteboard price). */
export function canAdmitUnmarkedCurrentQuote(cand, item, decision, indexSet, referencedAsReplacement, vt = null) {
  if (!cand || !item || decision?.kind !== 'current') return false;
  if (item.review?.subject?.kind === 'other' || item.review?.subject?.kind === 'unknown') return false;
  if (!Array.isArray(decision.evidence) || !decision.evidence.length || decision.evidence.some(idx => !Number.isSafeInteger(idx) || !indexSet.has(idx))) return false;
  const range = cand.cueRange;
  if (!Array.isArray(range) || !decision.evidence.some(cue => cue >= range[0] && cue <= range[1])) return false;
  if (hasVerifiedWhiteboardCurrentPrice(cand, vt)) return true;
  const text = String(cand.text ?? '').trim();
  if (!text || !hasNumericPriceDigit(text)) return false;
  if (PROMOTE_ANCHOR_RE.test(text) || PROMOTE_FUTURE_RE.test(text)) return false;
  return Boolean(
    referencedAsReplacement?.has(decision.id)
    || PROMOTE_LAUNCH_RE.test(text)
    || /(?:[零〇一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九幺]百[零〇一二两三四五六七八九十]{0,4}|[一二两三四五六七八九幺][零〇一二三四五六七八九]{1,2}|[一二两三四五六七八九]块[零一二三四五六七八九\d]|\d+(?:\.\d{1,2})?)(?:块钱?|元|块[零一二三四五六七八九\d]?)?[。！!]?$/u.test(text),
  );
}

/**
 * Deterministic pre-flight satisfiability gate for editor-grade priced composition.
 * Aborts with 0 paid calls when price candidates exist in the interval yet none of the eligible
 * pool units can legally satisfy `current` price and pure-seeding fallback does not apply.
 */
export function checkAiPricedPreflight(engineInput, inspected = null) {
  if (!engineInput?.editorGradeRules || !engineInput.flexibleClosing) return { satisfiable: true };
  const resolved = inspected ?? inspectAiPricedInput(engineInput);
  if (!resolved?.ready) return { satisfiable: true };
  const eligible = resolved.reviewItems.filter(item => !item.issues.length);
  const eligibleCores = eligible.filter(item => item.review.roles.includes('core'));
  const hasRawCurrent = (engineInput.candidates ?? []).some(c => c?.details?.composition?.price?.kind === 'current')
    || (engineInput.semanticReview?.entries ?? []).some(e => e?.price?.kind === 'current');
  const eligiblePriceItems = eligible.filter(item => item.review.roles.includes('price') || item.tags?.includes('价格机制'));
  if (!hasRawCurrent && !eligiblePriceItems.length) return { satisfiable: true };
  const candidatesById = new Map((engineInput.candidates ?? []).map(c => [c.id, c]));
  const indices = engineInput.cueIndices ?? (engineInput.cues ?? []).map((_, index) => index);
  const indexSet = new Set(indices);
  const hasPossibleCurrentInPool = eligible.some((item) => {
    if (isCurrent(item)) return true;
    const cand = candidatesById.get(item.candidateId);
    const vt = cand?.details?.visualTag ?? engineInput.localVisualTags?.[item.candidateId];
    const ev = Array.isArray(cand?.cueRange) && indexSet.has(cand.cueRange[0]) ? [cand.cueRange[0]] : (indices.length ? [indices[0]] : [0]);
    if (hasVerifiedWhiteboardCurrentPrice(cand, vt)) return true;
    if (item.review.roles.includes('price') || item.tags?.includes('价格机制')) {
      if (!item.review.price?.kind) return hasNumericPriceDigit(cand?.text) && !PROMOTE_ANCHOR_RE.test(String(cand?.text ?? '')) && !PROMOTE_FUTURE_RE.test(String(cand?.text ?? ''));
      if (canPromoteReferenceToCurrent(cand, { evidence: ev }, cand?.cueRange, vt)) return true;
    }
    return canAdmitUnmarkedCurrentQuote(cand, item, { id: item.candidateId, kind: 'current', evidence: ev }, indexSet, new Set(), vt);
  });
  if (hasPossibleCurrentInPool) return { satisfiable: true };
  if (isEligibleNoPriceSeedingLecture(engineInput, new Map(), eligibleCores)) return { satisfiable: true };
  const blockedCandidateIds = (engineInput.candidates ?? [])
    .filter(c => c?.details?.composition?.price?.kind === 'current' || c?.details?.composition?.roles?.includes('price'))
    .map(c => c.id);
  return {
    satisfiable: false,
    code: 'AI_PREFLIGHT_NO_CURRENT_PRICE_IN_POOL',
    message: '本段存在价格话术，但过滤后的可用候选池缺少可核对为当前成交价的完整话术（可能因助播/待复核/过短被剔除），已阻断空跑，未发起付费请求。',
    blockedCandidateIds,
  };
}

function checkedPrices(input, prices, inspected) {
  const eligible = inspected.reviewItems.filter(item => !item.issues.length);
  const eligibleById = new Map(eligible.map(item => [item.candidateId, item]));
  const priceItems = eligible.filter(item => item.review.roles.includes('price') || (input.engineInput.flexibleClosing && item.tags?.includes('价格机制')));
  const byId = new Map(priceItems.map(item => [item.candidateId, item]));
  const ordinaryIds = input.engineInput.editorGradeRules && new Set(eligible.filter(item => !byId.has(item.candidateId)).map(item => item.candidateId));
  const indices = input.engineInput.cueIndices ?? input.engineInput.cues.map((_, index) => index);
  const indexSet = new Set(indices);
  const candidateById = new Map(input.engineInput.candidates.map(item => [item.id, item]));
  const decisions = new Map(), unconfirmed = new Set(), ignoredOrdinaryIds = new Set(), admittedQuoteIds = new Set(), missingSelfEvidence = [], issues = [];
  if (!Array.isArray(prices)) invalid('缺少整段讲解的报价核对，未接受仅凭旧现价标签生成的方案');
  const referencedAsReplacement = new Set();
  for (const row of prices) {
    if (record(row) && row.kind === 'superseded' && Array.isArray(row.replacedBy)) {
      for (const repId of row.replacedBy) if (typeof repId === 'string') referencedAsReplacement.add(repId);
    }
  }
  for (const rawDecision of prices) {
    const decision = record(rawDecision)
      ? { ...rawDecision, ...(Array.isArray(rawDecision.evidence) ? { evidence: [...rawDecision.evidence] } : {}), ...(Array.isArray(rawDecision.replacedBy) ? { replacedBy: [...rawDecision.replacedBy] } : {}) }
      : rawDecision;
    if (!record(decision) || Object.keys(decision).some(key => !['id', 'kind', 'evidence', 'replacedBy'].includes(key))) invalid('报价核对必须逐项引用本次讲解的真实话术和字幕编号，不得遗漏或重复');
    // A known ordinary unit may be quoted for context, but cannot acquire a price role from this reply
    // unless it explicitly states a concrete numeric deal price verified by cue evidence.
    if (ordinaryIds && ordinaryIds.has(decision.id)) {
      const ordCand = candidateById.get(decision.id);
      const ordVt = ordCand?.details?.visualTag ?? input.engineInput?.localVisualTags?.[decision.id];
      if (input.engineInput.flexibleClosing && !decisions.has(decision.id)
        && canAdmitUnmarkedCurrentQuote(ordCand, eligibleById.get(decision.id), decision, indexSet, referencedAsReplacement, ordVt)) {
        admittedQuoteIds.add(decision.id);
        decisions.set(decision.id, decision);
        continue;
      }
      ignoredOrdinaryIds.add(decision.id);
      continue;
    }
    if (!byId.has(decision.id) || decisions.has(decision.id)
      || !['current', 'reference', 'future', 'superseded', 'uncertain'].includes(decision.kind)
      || !Array.isArray(decision.evidence) || !decision.evidence.length
      || decision.evidence.some(index => !Number.isSafeInteger(index) || !indexSet.has(index))) invalid('报价核对必须逐项引用本次讲解的真实话术和字幕编号，不得遗漏或重复');
    const range = candidateById.get(decision.id).cueRange;
    if (!decision.evidence.some(cue => cue >= range[0] && cue <= range[1])) missingSelfEvidence.push({ id: decision.id, cueRange: [...range], cited: [...new Set(decision.evidence)] });
    if (decision.kind === 'current' && isPureRestoreOriginalPriceQuote(candidateById.get(decision.id)?.text)) {
      const hasOtherGenuineCurrent = prices.some(other => record(other) && other.id !== decision.id && other.kind === 'current'
        && Boolean(candidateById.get(other.id)?.text) && !isPureOldModelReferenceQuote(candidateById.get(other.id).text) && !isPureRestoreOriginalPriceQuote(candidateById.get(other.id).text));
      if (hasOtherGenuineCurrent) { decision.kind = 'reference'; delete decision.replacedBy; } else unconfirmed.add(decision.id);
    }
    const candObj = candidateById.get(decision.id);
    const candVt = candObj?.details?.visualTag ?? input.engineInput?.localVisualTags?.[decision.id];
    if (decision.kind === 'current' && !isCurrent(byId.get(decision.id))
      && !(input.engineInput.flexibleClosing && (!byId.get(decision.id).review.price?.kind || canPromoteReferenceToCurrent(candObj, decision, range, candVt)))) {
      const hasOtherGenuineCurrent = prices.some(other => record(other) && other.id !== decision.id && other.kind === 'current' && Boolean(candidateById.get(other.id)?.text) && !isPureOldModelReferenceQuote(candidateById.get(other.id).text));
      if (byId.get(decision.id).review.price?.kind === 'reference' && isPureOldModelReferenceQuote(candObj?.text) && hasOtherGenuineCurrent) { decision.kind = 'reference'; delete decision.replacedBy; } else unconfirmed.add(decision.id);
    }
    decisions.set(decision.id, decision);
  }
  if (missingSelfEvidence.length) throw Object.assign(Error('报价核对必须包含该话术自身的原字幕依据'), {
    code: 'AI_STRUCTURE_INVALID_RESPONSE',
    retryFeedback: { code: 'AI_PRICE_SELF_EVIDENCE', items: missingSelfEvidence,
      message: '请逐项核对列出的报价话术自身字幕编号，每项 prices.evidence 必须包含该话术自身 cueRange 范围内的至少一个整数字幕编号。' },
  });
  // Auto-backfill newly unblocked host high-energy or advisory-pending price claims before healing superseded pointers.
  for (const [id, item] of byId.entries()) {
    if (decisions.has(id)) continue;
    const cand = candidateById.get(id);
    const vt = cand?.details?.visualTag ?? input.engineInput?.localVisualTags?.[id];
    if ((isHostConfirmedSpeech(cand, item.review, vt) || isRescuableAdvisoryPendingPrice(cand, item.review, vt))
      && item.review?.price?.kind && Array.isArray(item.review.price.evidence) && item.review.price.evidence.length) {
      const synthesized = {
        id,
        kind: item.review.price.kind,
        evidence: item.review.price.evidence.filter(index => Number.isSafeInteger(index) && indexSet.has(index)),
        ...(Array.isArray(item.review.price.replacedBy) && item.review.price.replacedBy.length ? { replacedBy: item.review.price.replacedBy } : {}),
      };
      if (synthesized.evidence.length) decisions.set(id, synthesized);
    }
  }
  healSupersededPricePointers(decisions, candidateById, inspected);
  for (const decision of decisions.values()) {
    if (decision.kind === 'superseded') {
      if (!Array.isArray(decision.replacedBy) || !decision.replacedBy.length || decision.replacedBy.some(id => id === decision.id || (!byId.has(id) && !admittedQuoteIds.has(id)))) invalid('已改价话术必须指向库中实际的替代报价');
    } else if (decision.replacedBy?.length) invalid('仅已改价话术可以声明替代报价');
  }
  const missingIds = [...byId.keys()].filter(id => !decisions.has(id));
  if (missingIds.length > 0) {
    throw Object.assign(Error('报价核对未覆盖全部价格话术，未接受不完整的价格判断'), {
      code: 'AI_STRUCTURE_INVALID_RESPONSE',
      retryFeedback: { code: 'AI_PRICE_AUDIT_INCOMPLETE', missingIds,
        message: `上次 prices 漏掉 ${missingIds.join('、')}。请重新核对全部 ${byId.size} 条价格话术，每条各返回一项，包括未用于 plans 的参考价；依据原字幕独立判断，不沿用遗漏。` },
    });
  }
  const missingReplacementEvidence = [];
  for (const decision of decisions.values()) if (decision.kind === 'superseded') {
    const replacementIds = [...new Set(decision.replacedBy)];
    if (replacementIds.some(id => decisions.get(id)?.kind !== 'current')) invalid('替代报价必须是已核对的当前成交价，不能循环引用旧价');
    const ranges = replacementIds.map(id => candidateById.get(id).cueRange);
    if (!ranges.some(([start, end]) => decision.evidence.some(cue => cue >= start && cue <= end))) {
      missingReplacementEvidence.push({ id: decision.id, cited: [...new Set(decision.evidence)],
        replacements: replacementIds.map((id, i) => ({ id, cueRange: ranges[i] })) });
    }
    if (replacementIds.some(id => unconfirmed.has(id))) unconfirmed.add(decision.id);
  }
  if (missingReplacementEvidence.length) throw Object.assign(Error('改价判断缺少替代报价原话的字幕依据'), {
    code: 'AI_STRUCTURE_INVALID_RESPONSE',
    retryFeedback: { code: 'AI_PRICE_REPLACEMENT_EVIDENCE', items: missingReplacementEvidence,
      message: '请逐项重读原字幕，核实旧报价与替代报价的先后、商品及成交条件。若维持 superseded，请在旧报价本项的 evidence 内同时引用旧价原话和至少一个真实替代报价的对应字幕编号。若列出的替代关系不成立，请按原话修正 kind 和 replacedBy。' },
  });
  // One invalid price-role promotion must not erase independent valid routes.
  // Keep the model response intact and quarantine both that quote and any
  // replacement claim relying on it. Plans containing either remain unusable.
  for (const id of unconfirmed) {
    const decision = decisions.get(id);
    decisions.set(id, { id, kind: 'uncertain', evidence: [...decision.evidence] });
    issues.push({ code: 'AI_PRICE_ROLE_UNCONFIRMED', candidateId: id,
      message: '报价或其替代报价把参考价、拟改价当成了现价；相关方案未采用，其他独立有效方案保留。' });
  }
  return { decisions, issues, ignoredOrdinaryIds };
}

// Only a standalone, explicit CNY quote can corroborate a simple restatement
// without a second contextual audit. Mixed prices, quantities and qualifiers
// require the old-to-final relationship to be evidenced in an actual audit.
function simpleQuote(text) {
  const match = /^(?:对[，,]\s*)?(?:(就在此时此刻|此时此刻|今天|现在|我今天)[，, ]*)?(?:我们|我)?(改价|成交价|到手价|只要|卖|收你)?(\d+(?:\.\d{1,2})?|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])(块钱|块|元)?[。！! ]*$/u.exec(text.trim());
  if (!match || !match[4] && !match[1] && !match[2]) return undefined;
  const amount = match[3];
  if (/^\d/u.test(amount)) return Number(amount);
  const digits = '零一二三四五六七八九';
  if (!amount.includes('十')) return digits.indexOf(amount);
  const [tens, units] = amount.split('十');
  return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
}

function offerConditions(unit) {
  return Object.entries(unit.details?.composition?.conditions ?? {}).filter(([key, value]) => {
    if (key === 'priceStage' || key === '报价阶段') return false;
    // Shopping advice can accompany a price without restricting eligibility.
    if (/仅限|必须|才(?:能|是|有)|起购|专享/u.test(unit.text)) return true;
    if (key === '尺码' && typeof value === 'string' && /^卡码买[大小]$/u.test(value) && unit.text.includes(value)) return false;
    if (key === '颜色' && typeof value === 'string' && unit.text.includes('不知道买什么就买' + value.replace(/色$/u, ''))) return false;
    if (key === '建议数量' && /建议/u.test(unit.text)) return false;
    return true;
  }).sort(([a], [b]) => a.localeCompare(b));
}

// For corroborated offers read only the candidate's own quoted evidence.
function currentAmount(unit, decision, cueText) {
  const amounts = new Set();
  for (const index of decision.evidence) {
    if (index < unit.cueRange[0] || index > unit.cueRange[1]) continue;
    const line = cueText.get(index);
    if (!line) continue;
    const amount = simpleQuote(line.split('是因为')[0]);
    if (amount !== undefined) amounts.add(amount);
  }
  return amounts.size === 1 ? [...amounts][0] : undefined;
}

function equivalentFinal(old, finalId, units, prices, audits, cueText) {
  if (prices.get(finalId)?.kind !== 'current') return false;
  const final = units.get(finalId);
  const finalTerms = Object.fromEntries(offerConditions(final));
  if (offerConditions(units.get(old.id)).some(([key, value]) => finalTerms[key] !== value)) return false;
  const terms = JSON.stringify(offerConditions(final));
  const eligible = old.replacedBy.map(id => units.get(id)).filter(unit => JSON.stringify(offerConditions(unit)) === terms);
  if (!eligible.length) return false;
  const quote = simpleQuote(final.text);
  // If the entire audited lecture has just one unambiguous offer, alternate
  // standalone statements of that offer need no further receipt.
  if (quote !== undefined && [...prices.values()].filter(price => price.kind === 'current').every(price => {
    const unit = units.get(price.id);
    return simpleQuote(unit.text) === quote && JSON.stringify(offerConditions(unit)) === terms;
  })) return true;
  const amount = currentAmount(final, prices.get(finalId), cueText);
  if (amount === undefined) return false;
  return audits.some(audit => {
    const other = audit.get(old.id);
    return other?.kind === 'superseded' && other.replacedBy.includes(finalId) && audit.get(finalId)?.kind === 'current'
      && eligible.some(unit => audit.get(unit.id)?.kind === 'current' && currentAmount(unit, prices.get(unit.id), cueText) === amount)
      && other.evidence.some(index => index >= final.cueRange[0] && index <= final.cueRange[1]);
  });
}

function checkedContent(input, sequences, inspected, options = {}) {
  const targets = options.openingIds ?? inspected.openingIds;
  if (!Array.isArray(targets) || targets.some(id => !inspected.openingIds.includes(id))) invalid('请求开头不属于本次优选结果');
  const checked = validateAiStructureVariants(input, { schema: AI_STRUCTURE_VARIANTS_VERSION, plans: sequences }, { openingIds: targets, previous: options.previous ?? [], priceDecisions: options.priceDecisions });
  const reviews = new Map(inspected.reviewItems.map(item => [item.candidateId, item]));
  const plans = [], accepted = [], issues = [...checked.issues];
  checked.sequences.forEach((sequence, index) => {
    if ((!input.engineInput.optionalIntro && !sequence.some(id => reviews.get(id)?.review.roles.includes('intro'))) || (!input.engineInput.flexibleClosing && !sequence.some(id => isCurrent(reviews.get(id))))) {
      issues.push({ code: 'AI_REQUIRED_CONTENT', openingId: sequence[0], message: '方案缺少产品介绍或实际成交报价；福利、参考价不能替代报价。' }); return;
    }
    plans.push(checked.plans[index]); accepted.push(sequence);
  });
  return { plans, sequences: accepted, issues, reviews };
}

export function validateAiPricedResponse(input, value, options = {}) {
  if (!record(value) || value.schema !== pricedVersion(input.engineInput) || !Array.isArray(value.plans)
    || Object.keys(value).some(key => !['schema', 'prices', 'plans'].includes(key))) invalid('新版拼结构只返回schema、prices报价核对和plans编号数组');
  if (input.engineInput.inlineTranscript) value = decodeInlineStructureValue(input.engineInput, value);
  const inspected = inspectAiPricedInput(input.engineInput);
  const priceCheck = checkedPrices(input, value.prices, inspected), prices = priceCheck.decisions;
  const checked = checkedContent(input, value.plans, inspected, { ...options, priceDecisions: prices });
  const abortedPriceTease = hasAbortedPriceTeaseWithoutCurrent(input.engineInput, prices);
  const history = getAiVariantsCoverage(input, options.previous ?? [], { openingIds: options.openingIds ?? inspected.openingIds, targetVariants: MAX_OPENING_VARIANTS });
  const plans = [], sequences = [], issues = [...priceCheck.issues, ...checked.issues], counts = new Map(history.perOpening.map(item => [item.openingId, item.distinctCount]));
  const flexible = input.engineInput.flexibleClosing;
  const hasCurrent = [...prices.values()].some(price => price.kind === 'current');
  const eligible = inspected.reviewItems.filter(item => !item.issues.length);
  const editorGradeClosing = Boolean(input.engineInput.editorGradeRules);
  const units = new Map(input.engineInput.candidates.map(item => [item.id, item]));
  // Same criterion as AI_WEAK_CLOSING_PURCHASE / AI_LIVE_INTERACTION_CLOSING / AI_ISOLATED_MICRO_PATCH: un-closable lines never count as a usable closing purchase.
  const purchaseEligibleIds = new Set(eligible.filter(item => item.review.roles.includes('purchase')
    && !(editorGradeClosing && (isSoftAudienceRecommendation(item.text) || isLiveInteractionPurchaseFiller(item.text)
      || isStandaloneIsolatedMicroPatch(item, eligible, units, input.engineInput.scope?.sourceId, { closingOnly: true })
      || (item.review.roles.includes('intro') && item.review.roles.includes('core')
        && !/(?:去拍|下单|锁单|抢|秒|倒数|下架|手慢|库存|小黄车)[。！？!~～\s]*$/u.test(String(item.text ?? '')))))).map(item => item.candidateId));
  const offerIds = new Set(eligible.filter(item => item.review.roles.includes('offer') && (!prices.has(item.candidateId) || prices.get(item.candidateId).kind === 'current')).map(item => item.candidateId));
  const currentPriceIds = new Set([...prices.entries()].filter(([, p]) => p.kind === 'current').map(([id]) => id));
  const cueText = new Map(input.engineInput.cues.map((cue, i) => [input.engineInput.cueIndices?.[i] ?? i, cue.text]));
  const audits = [];
  for (const audit of options.priceAudits ?? []) {
    try { audits.push(checkedPrices(input, input.engineInput.inlineTranscript ? decodeInlinePriceAudit(input.engineInput, audit) : audit, inspected).decisions); }
    catch { /* An incomplete audit cannot support another plan. */ }
  }
  const editorGrade = Boolean(input.engineInput.editorGradeRules);
  const coreTiers = editorGrade ? classifyCoreTiers(input.engineInput.candidates) : null;
  const eligibleCores = editorGrade ? eligible.filter(item => item.review.roles.includes('core')) : [];
  const coreIdSet = new Set(eligibleCores.map(item => item.candidateId));
  const noPriceSeedingEligible = editorGrade && !hasCurrent && isEligibleNoPriceSeedingLecture(input.engineInput, prices, eligibleCores);
  const hasNumericCurrentPricePool = editorGrade && [...prices.entries()].some(([id, dec]) => dec.kind === 'current' && hasNumericPriceDigit(units.get(id)?.text));
  const siblingsByOpening = new Map();
  const allAcceptedSequences = [];
  if (editorGrade) {
    for (const seq of options.previous ?? []) {
      if (!Array.isArray(seq) || !seq.length) continue;
      allAcceptedSequences.push(seq);
      if (!siblingsByOpening.has(seq[0])) siblingsByOpening.set(seq[0], []);
      siblingsByOpening.get(seq[0]).push(seq);
    }
  }
  const staleCurrentToNewer = new Map();
  if (editorGrade) {
    const MULTI_SPEC_TIER_RE = /(?:[SMLXL\d]+码|最大码|最小码|大号|小号|单买|拍[两2三3]|两件|三件|组合|套装|升级款|普通款|基础款|经典款|加绒款|薄款|厚款|长款|短款)/u;
    const PRICE_BREAK_CORRECTION_RE = /(?:破到了?|补贴到手|改价|改成|改了?\s*(?:\d|[零〇一二两三四五六七八九十百千幺])|直降|直接干到|最终)/u;
    const currentWithAmount = [];
    for (const [id, dec] of prices.entries()) {
      if (dec.kind !== 'current') continue;
      const u = units.get(id);
      if (!u) continue;
      const amt = extractCurrentPriceAmount(u.text);
      if (!(amt > 0)) continue;
      currentWithAmount.push({
        id,
        amt,
        startMs: u.startMs,
        endMs: u.endMs,
        text: String(u.text ?? ''),
        condKey: JSON.stringify(offerConditions(u)),
      });
    }
    for (const a of currentWithAmount) {
      if (MULTI_SPEC_TIER_RE.test(a.text)) continue;
      let bestNewer = null;
      for (const b of currentWithAmount) {
        if (b.id === a.id || b.condKey !== a.condKey) continue;
        if (b.startMs > a.endMs && b.amt < a.amt && PRICE_BREAK_CORRECTION_RE.test(b.text) && !MULTI_SPEC_TIER_RE.test(b.text) && !isPureRestoreOriginalPriceQuote(b.text)) {
          if (!bestNewer || b.startMs > bestNewer.startMs) bestNewer = b;
        }
      }
      if (bestNewer) staleCurrentToNewer.set(a.id, bestNewer);
    }
  }
  for (const [index, sequence] of checked.sequences.entries()) {
    const reject = (code, message) => issues.push({ code, openingId: sequence[0], message });
    const selected = sequence.filter(id => prices.has(id));
    const isNoPriceSeedingPlan = noPriceSeedingEligible && selected.length === 0;
    if (!isNoPriceSeedingPlan && (abortedPriceTease || !flexible || hasCurrent || selected.length || (editorGrade && !noPriceSeedingEligible && prices.size > 0)) && !selected.some(id => prices.get(id).kind === 'current')) { reject('AI_PRICE_NOT_CURRENT', '方案没有经整段上下文核对的当前成交报价，已改价、参考价及拟改价不能代替。'); continue; }
    if (isNoPriceSeedingPlan && sequence.filter(id => coreIdSet.has(id)).length < 2) {
      reject('AI_SEEDING_INSUFFICIENT_CORES', '无报价纯种草方案至少需要 2 个完整卖点支撑。');
      continue;
    }
    if (selected.some(id => ['future', 'uncertain'].includes(prices.get(id).kind))) { reject('AI_PRICE_UNRESOLVED', '方案包含尚未确定或尚未生效的报价。'); continue; }
    if (editorGrade && staleCurrentToNewer.size > 0) {
      let staleHit = null;
      for (let i = 0; i < sequence.length; i++) {
        const newer = staleCurrentToNewer.get(sequence[i]);
        if (!newer) continue;
        const later = sequence.slice(i + 1);
        const followedByNewer = later.some(nextId => nextId === newer.id
          || (prices.get(nextId)?.kind === 'current'
            && extractCurrentPriceAmount(units.get(nextId)?.text) === newer.amt
            && JSON.stringify(offerConditions(units.get(nextId))) === newer.condKey));
        if (!followedByNewer) { staleHit = { id: sequence[i], newer }; break; }
      }
      if (staleHit) {
        reject('AI_PRICE_STALE_SUPERSEDED', `报价“${units.get(staleHit.id)?.text ?? staleHit.id}”后续已在同条件下破价/更正为 ¥${staleHit.newer.amt}（${staleHit.newer.id}），请将旧价标为 superseded 并改选最终成交价。`);
        continue;
      }
    }
    const evidence = new Map();
    const missingFinal = selected.some((id, i) => {
      const old = prices.get(id);
      if (old.kind !== 'superseded') return false;
      const later = selected.slice(i + 1);
      if (later.some(next => old.replacedBy.includes(next))) return false;
      const alternative = flexible && later.find(next => equivalentFinal(old, next, units, prices, audits, cueText));
      if (!alternative) return true;
      evidence.set(id, { ...old, equivalentFinalId: alternative });
      return false;
    });
    if (missingFinal) {
      reject('AI_PRICE_SUPERSEDED', '旧报价后缺少已核实的最终报价。请核对后续原话，同商品、规格、数量、名额和用券条件下的等价成交报价都可列入 replacedBy，各自引用字幕；也可直接选最终报价。'); continue;
    }
    const hasValidPostHookPurchase = [...purchaseEligibleIds].some(id => id !== sequence[0]);
    if (flexible && !hasValidPostHookPurchase) {
      const last = sequence.at(-1), roles = checked.reviews.get(last).review.roles;
      const hasPostHookOfferOrCurrent = [...offerIds].some(id => id !== sequence[0]) || [...currentPriceIds].some(id => id !== sequence[0]);
      const validEnd = hasPostHookOfferOrCurrent
        ? offerIds.has(last) || prices.get(last)?.kind === 'current'
        : roles.includes('core');
      if (!validEnd) { reject('AI_CLOSING_FALLBACK', '缺少催单时请用已确认福利或成交报价收尾，两者均无时用完整卖点收尾。'); continue; }
    }
    const count = counts.get(sequence[0]) ?? 0;
    if (count >= MAX_OPENING_VARIANTS) { reject('AI_OPENING_VARIANT_LIMIT', '同一个开头累计最多保留3条有实质区别的方案。'); continue; }
    let editorMeta = {};
    if (editorGrade) {
      const hookPriceKind = prices.get(sequence[0])?.kind;
      const hookIsAuditedNonCurrentPrice = ['reference', 'future', 'superseded'].includes(hookPriceKind);
      const hookHasNumericPrice = hasNumericPriceDigit(units.get(sequence[0])?.text);
      const sequenceHasNumericCurrent = sequence.some((id) => prices.get(id)?.kind === 'current' && hasNumericPriceDigit(units.get(id)?.text));
      if (hasNumericCurrentPricePool && hookIsAuditedNonCurrentPrice && hookHasNumericPrice && !sequenceHasNumericCurrent) {
        reject('AI_MISSING_NUMERIC_CURRENT_PRICE', '第 1 刀钩子抛出了原价/对比高价数字，但方案正片与结尾缺少明确数字的今日成交实价（如 70 / 59），请在方案中补充今日成交数字实价锚点。');
        continue;
      }
      const anchorPositions = [];
      const purePriceIds = [];
      for (let pos = 0; pos < sequence.length; pos++) {
        const pid = sequence[pos];
        const pKind = prices.get(pid)?.kind;
        if (pKind === 'reference' || pKind === 'superseded') anchorPositions.push(pos);
        if (prices.has(pid) && !checked.reviews.get(pid)?.review?.roles?.includes('core')) purePriceIds.push(pid);
      }
      const hasConsecutiveAnchors = anchorPositions.some((pos, idx) => idx > 0 && anchorPositions[idx - 1] === pos - 1);
      const postHookAnchors = anchorPositions.filter(pos => pos > 0).length;
      const distinctPurePriceConds = new Set(purePriceIds.map(pid => JSON.stringify(offerConditions(units.get(pid)))));
      const excessivePurePriceClips = purePriceIds.length > 3 && distinctPurePriceConds.size < 3;
      if (hasConsecutiveAnchors || postHookAnchors > 1 || anchorPositions.length > 2 || excessivePurePriceClips) {
        reject('AI_PRICE_ANCHOR_PILEUP', '禁止在成片中连续堆叠参考价/对比价片段；除第 1 刀钩子外正文最多保留 1 个价格锚点，且不得连续堆价。');
        continue;
      }
      const primaryCoreIds = [...new Set(sequence.filter(id => coreIdSet.has(id) && coreTiers.get(id) === 'primary'))];
      const hasPrimary = primaryCoreIds.length > 0;
      const fissionRole = hasPrimary ? 'primary-plus-secondary' : 'secondary-multi';
      const sibCheck = validateSiblingVariantExclusion({
        sequence,
        priorSiblings: siblingsByOpening.get(sequence[0]) ?? [],
        allPriorSequences: allAcceptedSequences,
        eligibleItems: eligible,
        candidatesById: units,
        prices,
        coreTiers,
      });
      if (!sibCheck.ok) {
        reject(sibCheck.code, sibCheck.message);
        continue;
      }
      if (!siblingsByOpening.has(sequence[0])) siblingsByOpening.set(sequence[0], []);
      siblingsByOpening.get(sequence[0]).push(sequence);
      allAcceptedSequences.push(sequence);
      const hasIntro = sequence.some(id => checked.reviews.get(id)?.review.roles.includes('intro'));
      const priceEarly = sequence.slice(0, 2).some(id => prices.get(id)?.kind === 'current' || isPriceComparisonText(units.get(id)?.text, checked.reviews.get(id)?.review.roles));
      const hookImmediateReveal = Boolean(
        sequence.length >= 2
        && isSuspenseOrAnchorContrastHook(units.get(sequence[0]) ? { candidateId: sequence[0], text: units.get(sequence[0]).text, roles: checked.reviews.get(sequence[0])?.review.roles ?? [] } : null, prices)
        && (prices.get(sequence[1])?.kind === 'current' || checked.reviews.get(sequence[1])?.review.roles.includes('offer')),
      );
      const pricePushMatched = sequence.some((id, idx) => idx > 0 && checked.reviews.get(id)?.review.roles.includes('purchase') && (prices.has(sequence[idx - 1]) || checked.reviews.get(sequence[idx - 1])?.review.roles.includes('price')));
      const openingAcousticBoost = checked.reviews.get(sequence[0])?.review.acousticBoost ?? 0;
      const climaxPurchasePush = sequence.some((id) => {
        const rev = checked.reviews.get(id)?.review;
        return rev?.roles.includes('purchase') && (rev.climaxPush || rev.highVolume || rev.fastSpeechRate || (rev.acousticBoost ?? 0) >= 15);
      });
      editorMeta = {
        hasIntro, priceEarly, hookImmediateReveal, pricePushMatched, bodyChronological: true, fissionRole,
        ...(isNoPriceSeedingPlan ? { noPriceSeeding: true } : {}),
        ...(sibCheck.maxOverlap !== undefined ? { postHookMaxOverlap: Number(sibCheck.maxOverlap.toFixed(4)) } : {}),
        ...(openingAcousticBoost > 0 ? { acousticHookBoost: openingAcousticBoost } : {}),
        ...(climaxPurchasePush ? { climaxPurchasePush: true } : {}),
      };
    }
    counts.set(sequence[0], count + 1);
    plans.push({ ...checked.plans[index], ...editorMeta, id: `ai-${hash([inspected.version, checked.plans[index].id, selected.map(id => prices.get(id))])}`,
      version: inspected.version, inputHash: inspected.inputHash, priceReview: selected.map(id => evidence.get(id) ?? prices.get(id)) });
    sequences.push(sequence);
  }
  if (editorGrade && plans.length > 1) {
    const scorePlan = (plan) => (plan.priceEarly ? 30 : 0)
      + (plan.hookImmediateReveal ? 25 : 0)
      + (plan.pricePushMatched ? 25 : 0)
      + (plan.climaxPurchasePush ? 15 : 0)
      + Math.round((plan.acousticHookBoost ?? 0) * 0.5)
      + Math.round((plan.visualContinuityScore ?? 70) * 0.2);
    const ranked = plans.map((plan, idx) => ({ plan, sequence: sequences[idx], idx, score: scorePlan(plan) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    plans.splice(0, plans.length, ...ranked.map(item => item.plan));
    sequences.splice(0, sequences.length, ...ranked.map(item => item.sequence));
  }
  if (editorGrade) {
    const mergedVisualTags = {
      ...(input.engineInput.localVisualTags ?? {}),
      ...(input.engineInput.postPlanVisualVerdicts ?? {}),
    };
    const gate = applyPostVisualPlanGate(plans, {
      visualTags: mergedVisualTags,
      eligibleItems: eligible,
      candidatesById: units,
      priceDecisions: prices,
      reviews: checked.reviews,
      priorSequences: options.previous ?? [],
      maxOverlap: eligible.length >= SIBLING_SUFFICIENT_CANDIDATES ? SIBLING_MAX_POST_HOOK_OVERLAP_NORMAL : SIBLING_MAX_POST_HOOK_OVERLAP_SHORT,
      requireCurrentPrice: hasCurrent && !noPriceSeedingEligible,
      words: input.engineInput.words ?? [],
      audioRmsDb: input.engineInput.audioRmsDb ?? null,
      scope: input.engineInput.scope ?? null,
      scopes: input.engineInput.scopes ?? null,
      applyEdgeLock: Boolean(input.engineInput.enableAcousticEdgeLock || input.engineInput.audioRmsDb),
      legacyUnboundedSingleCut: input.engineInput.legacyUnboundedSingleCut === true,
    });
    plans.splice(0, plans.length, ...gate.plans);
    sequences.splice(0, sequences.length, ...gate.plans.map(plan => plan.clips.flatMap(clip => clip.candidateIds ?? [clip.candidateId])));
    issues.push(...gate.issues);
  }
  if (priceCheck.issues.length && !plans.length) invalid('参考价或拟改价被当成现价，且本批没有可独立保留的有效方案；原回复保留，不自动重发');
  for (const id of priceCheck.ignoredOrdinaryIds) issues.push({ code: 'AI_NON_QUOTE_ROW_IGNORED', candidateId: id,
    message: '该话术没有报价核对资格，已从报价表剥离，普通候选身份保留。' });
  const targets = options.openingIds ?? inspected.openingIds;
  return { plans, sequences, issues, prices: [...prices.values()], modelComplete: targets.every(id => sequences.some(sequence => sequence[0] === id)), allValidCombinationsEnumerated: false };
}

// Only persisted, already price-validated sequences enter progress counts. A new
// response must always pass validateAiPricedResponse above before it is saved.
export function getAiPricedCoverage(input, sequences, options = {}) {
  const inspected = inspectAiPricedInput(input.engineInput);
  const checked = checkedContent(input, sequences, inspected, options);
  return getAiVariantsCoverage(input, checked.sequences, { openingIds: options.openingIds ?? inspected.openingIds, targetVariants: MAX_OPENING_VARIANTS });
}
