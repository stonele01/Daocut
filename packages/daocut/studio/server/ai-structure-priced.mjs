/** Recheck the chronological price context, then select up to three distinct routes. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inspectAiRequiredInput, createAiRequiredRequest } from './ai-structure-required.mjs';
import { AI_STRUCTURE_VARIANTS_VERSION, validateAiStructureVariants, getAiVariantsCoverage } from './ai-structure-variants.mjs';
import {
  buildSiblingExclusionPool,
  validateSiblingVariantExclusion,
  SIBLING_SUFFICIENT_CANDIDATES,
  SIBLING_MAX_POST_HOOK_OVERLAP_NORMAL,
  SIBLING_MAX_POST_HOOK_OVERLAP_SHORT,
} from './structure-composition.mjs';
import { classifyCoreTiers, hasNumericPriceDigit, isPriceComparisonText } from './speech-granularity.mjs';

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
export const isFlexibleVersion = version => version === FLEXIBLE_VERSION || version === MULTI_CORE_VERSION || version === WHOLE_LIVE_VERSION || version === EDITOR_GRADE_VERSION;
export function flexibleInput(input, version = FLEXIBLE_VERSION) {
  return {
    ...input,
    engineInput: {
      ...input.engineInput,
      flexibleClosing: true,
      allowAdditionalCores: version === MULTI_CORE_VERSION || version === WHOLE_LIVE_VERSION || version === EDITOR_GRADE_VERSION,
      wholeLiveRules: version === WHOLE_LIVE_VERSION || version === EDITOR_GRADE_VERSION,
      optionalIntro: version === EDITOR_GRADE_VERSION,
      editorGradeRules: version === EDITOR_GRADE_VERSION,
    },
  };
}
export const MAX_OPENING_VARIANTS = 3;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = message => { throw Object.assign(Error(message), { code: 'AI_STRUCTURE_INVALID_RESPONSE' }); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCurrent = item => item?.review?.price?.kind === 'current' && item.review.price.evidence?.length > 0;

function pricedVersion(engineInput) {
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
      bodyChronologicalCoreOrder: true,
      strictPostHookChronology: true,
      preferPricePushSequence: true,
      fissionRatio: { primaryPlusSecondary: 2, secondaryMulti: 1 },
      minDurationMs: 20000,
      minSourceDurationMs: 26000,
      siblingMutualExclusion: true,
      maxPostHookOverlap,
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
    for (const openingId of body.openingIds) {
      const priorForOpening = (body.previous ?? []).filter(seq => Array.isArray(seq) && seq[0] === openingId);
      if (!priorForOpening.length) continue;
      const fissionBucket = { primary: 0, secondary: 0 };
      for (const seq of priorForOpening) {
        const hasPrimary = seq.some(id => coreIdSet.has(id) && coreTiers?.get(id) === 'primary');
        fissionBucket[hasPrimary ? 'primary' : 'secondary'] += 1;
      }
      const priorPrices = options.previousPrices instanceof Map
        ? options.previousPrices
        : Array.isArray(options.previousPrices) && options.previousPrices.length
          ? new Map(options.previousPrices.filter(p => p && typeof p.id === 'string').map(p => [p.id, p]))
          : null;
      const pool = buildSiblingExclusionPool({
        openingId,
        previousSequences: priorForOpening,
        eligibleItems,
        candidatesById: candidates,
        prices: priorPrices,
        coreTiers,
        fissionBucket,
      });
      const physicallyFiltered = Boolean(singleTarget === openingId && pool.physicalExclusionActive);
      if (physicallyFiltered) {
        const blockedSet = new Set([...pool.excludedIds, ...pool.dependentExcludedIds]);
        body.units = body.units.flatMap(unit => {
          if (!blockedSet.has(unit.id) || unit.id === openingId) return [unit];
          const item = eligibleById.get(unit.id);
          const isPriceAuditUnit = unit.roles.includes('price') || Boolean(item?.tags?.includes('价格机制'));
          if (isPriceAuditUnit) return [{ ...unit, cooldownExcludedFromPlans: true }];
          return [];
        });
      }
      siblingExclusion[openingId] = {
        excludedIds: [...pool.excludedIds, ...pool.dependentExcludedIds],
        usedClosingPurchaseIds: pool.usedClosingPurchaseIds,
        exemptPriceAnchorId: pool.exemptPriceAnchorId,
        exemptClosingPurchaseId: pool.exemptClosingPurchaseId,
        maxPostHookOverlap: pool.maxPostHookOverlap,
        physicallyFiltered,
      };
    }
    if (Object.keys(siblingExclusion).length) body.siblingExclusion = siblingExclusion;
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
  const system = input.engineInput.editorGradeRules ? EDITOR_GRADE_PROMPT : input.engineInput.wholeLiveRules ? WHOLE_LIVE_PROMPT : input.engineInput.allowAdditionalCores ? MULTI_CORE_PROMPT : input.engineInput.flexibleClosing ? FLEXIBLE_PROMPT : AI_STRUCTURE_PRICED_PROMPT;
  const request = { system, input: JSON.stringify({ rules, units, transcript, ...variable }) };
  if (Buffer.byteLength(request.system + request.input, 'utf8') > 128000) throw Object.assign(Error('完整话术及报价上下文超过本轮输入预算，未截断素材或发送请求'), { code: 'AI_STRUCTURE_INPUT_TOO_LARGE' });
  return request;
}

function checkedPrices(input, prices, inspected) {
  const priceItems = inspected.reviewItems.filter(item => !item.issues.length && (item.review.roles.includes('price') || (input.engineInput.flexibleClosing && item.tags?.includes('价格机制'))));
  const byId = new Map(priceItems.map(item => [item.candidateId, item]));
  const indices = input.engineInput.cueIndices ?? input.engineInput.cues.map((_, index) => index);
  const indexSet = new Set(indices);
  const candidateById = new Map(input.engineInput.candidates.map(item => [item.id, item]));
  const decisions = new Map(), unconfirmed = new Set(), issues = [];
  if (!Array.isArray(prices)) invalid('缺少整段讲解的报价核对，未接受仅凭旧现价标签生成的方案');
  for (const decision of prices) {
    if (!record(decision) || Object.keys(decision).some(key => !['id', 'kind', 'evidence', 'replacedBy'].includes(key))
      || !byId.has(decision.id) || decisions.has(decision.id)
      || !['current', 'reference', 'future', 'superseded', 'uncertain'].includes(decision.kind)
      || !Array.isArray(decision.evidence) || !decision.evidence.length
      || decision.evidence.some(index => !Number.isSafeInteger(index) || !indexSet.has(index))) invalid('报价核对必须逐项引用本次讲解的真实话术和字幕编号，不得遗漏或重复');
    if (decision.kind === 'current' && !isCurrent(byId.get(decision.id))
      && !(input.engineInput.flexibleClosing && !byId.get(decision.id).review.price?.kind)) unconfirmed.add(decision.id);
    const range = candidateById.get(decision.id).cueRange;
    if (!decision.evidence.some(cue => cue >= range[0] && cue <= range[1])) invalid('报价核对必须包含该话术自身的原字幕依据');
    if (decision.kind === 'superseded') {
      if (!Array.isArray(decision.replacedBy) || !decision.replacedBy.length || decision.replacedBy.some(id => id === decision.id || !byId.has(id))) invalid('已改价话术必须指向库中实际的替代报价');
    } else if (decision.replacedBy?.length) invalid('仅已改价话术可以声明替代报价');
    decisions.set(decision.id, decision);
  }
  if (decisions.size !== byId.size) {
    const missingIds = [...byId.keys()].filter(id => !decisions.has(id));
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
  return { decisions, issues };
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
  const checked = validateAiStructureVariants(input, { schema: AI_STRUCTURE_VARIANTS_VERSION, plans: sequences }, { openingIds: targets, previous: options.previous ?? [] });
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
  const inspected = inspectAiPricedInput(input.engineInput);
  const priceCheck = checkedPrices(input, value.prices, inspected), prices = priceCheck.decisions;
  const checked = checkedContent(input, value.plans, inspected, options);
  const history = getAiVariantsCoverage(input, options.previous ?? [], { openingIds: options.openingIds ?? inspected.openingIds, targetVariants: MAX_OPENING_VARIANTS });
  const plans = [], sequences = [], issues = [...priceCheck.issues, ...checked.issues], counts = new Map(history.perOpening.map(item => [item.openingId, item.distinctCount]));
  const flexible = input.engineInput.flexibleClosing;
  const hasCurrent = [...prices.values()].some(price => price.kind === 'current');
  const eligible = inspected.reviewItems.filter(item => !item.issues.length);
  const hasPurchase = eligible.some(item => item.review.roles.includes('purchase'));
  const offerIds = new Set(eligible.filter(item => item.review.roles.includes('offer') && (!prices.has(item.candidateId) || prices.get(item.candidateId).kind === 'current')).map(item => item.candidateId));
  const units = new Map(input.engineInput.candidates.map(item => [item.id, item]));
  const cueText = new Map(input.engineInput.cues.map((cue, i) => [input.engineInput.cueIndices?.[i] ?? i, cue.text]));
  const audits = [];
  for (const audit of options.priceAudits ?? []) {
    try { audits.push(checkedPrices(input, audit, inspected).decisions); }
    catch { /* An incomplete audit cannot support another plan. */ }
  }
  const editorGrade = Boolean(input.engineInput.editorGradeRules);
  const coreTiers = editorGrade ? classifyCoreTiers(input.engineInput.candidates) : null;
  const eligibleCores = editorGrade ? eligible.filter(item => item.review.roles.includes('core')) : [];
  const primaryCoresCount = eligibleCores.filter(item => coreTiers.get(item.candidateId) === 'primary').length;
  const secondaryCoresCount = eligibleCores.filter(item => coreTiers.get(item.candidateId) === 'secondary').length;
  const enforceFissionRatio = editorGrade && primaryCoresCount >= 1 && secondaryCoresCount >= 2;
  const hasExplicitCoreTiers = editorGrade && input.engineInput.candidates.some(c => ['primary', 'secondary'].includes(c?.details?.composition?.coreTier));
  const coreIdSet = new Set(eligibleCores.map(item => item.candidateId));
  const hasNumericCurrentPricePool = editorGrade && [...prices.entries()].some(([id, dec]) => dec.kind === 'current' && hasNumericPriceDigit(units.get(id)?.text));
  const hasMultiCorePlan = editorGrade && [...(options.previous ?? []), ...checked.sequences].some(seq => Array.isArray(seq) && seq.filter(id => coreIdSet.has(id)).length >= 2);
  const enforceSecondaryCap = enforceFissionRatio && (hasExplicitCoreTiers || hasMultiCorePlan);
  const fissionCounts = new Map();
  const siblingsByOpening = new Map();
  if (editorGrade) {
    for (const seq of options.previous ?? []) {
      if (!Array.isArray(seq) || !seq.length) continue;
      if (!siblingsByOpening.has(seq[0])) siblingsByOpening.set(seq[0], []);
      siblingsByOpening.get(seq[0]).push(seq);
      if (enforceFissionRatio) {
        const bucket = fissionCounts.get(seq[0]) ?? { primary: 0, secondary: 0 };
        const hasPrimary = seq.some(id => coreTiers.get(id) === 'primary');
        bucket[hasPrimary ? 'primary' : 'secondary'] += 1;
        fissionCounts.set(seq[0], bucket);
      }
    }
  }
  for (const [index, sequence] of checked.sequences.entries()) {
    const reject = (code, message) => issues.push({ code, openingId: sequence[0], message });
    const selected = sequence.filter(id => prices.has(id));
    if ((!flexible || hasCurrent || selected.length) && !selected.some(id => prices.get(id).kind === 'current')) { reject('AI_PRICE_NOT_CURRENT', '方案没有经整段上下文核对的当前成交报价，已改价、参考价及拟改价不能代替。'); continue; }
    if (selected.some(id => ['future', 'uncertain'].includes(prices.get(id).kind))) { reject('AI_PRICE_UNRESOLVED', '方案包含尚未确定或尚未生效的报价。'); continue; }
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
    if (flexible && !hasPurchase) {
      const last = sequence.at(-1), roles = checked.reviews.get(last).review.roles;
      const validEnd = offerIds.size || hasCurrent ? offerIds.has(last) || prices.get(last)?.kind === 'current' : roles.includes('core');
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
      const primaryCoreIds = [...new Set(sequence.filter(id => coreIdSet.has(id) && coreTiers.get(id) === 'primary'))];
      const secondaryCoreIds = [...new Set(sequence.filter(id => coreIdSet.has(id) && coreTiers.get(id) === 'secondary'))];
      const hasPrimary = primaryCoreIds.length > 0;
      const fissionRole = hasPrimary ? 'primary-plus-secondary' : 'secondary-multi';
      const bucket = fissionCounts.get(sequence[0]) ?? { primary: 0, secondary: 0 };
      if (enforceFissionRatio) {
        if (enforceSecondaryCap && fissionRole === 'primary-plus-secondary' && secondaryCoreIds.length < 1) {
          reject('AI_FISSION_QUOTA_MISMATCH', '「主要卖点+补充次要卖点」路线须至少包含1个次要卖点（不能仅用单一主卖点）。'); continue;
        }
        if (enforceSecondaryCap && fissionRole === 'secondary-multi' && secondaryCoreIds.length < 2) {
          reject('AI_FISSION_QUOTA_MISMATCH', '「多维次要卖点变阵」路线须包含至少2个不同次要卖点（不能仅用单一弱卖点）。'); continue;
        }
        if (fissionRole === 'primary-plus-secondary' && bucket.primary >= 2) {
          reject('AI_FISSION_QUOTA_MISMATCH', '同一好钩子裂变的3条方案中至多2条围绕「主要卖点+补充次要卖点」，另外1条请使用「多维次要卖点灵活拼接变阵」。'); continue;
        }
        if (enforceSecondaryCap && fissionRole === 'secondary-multi' && bucket.secondary >= 1) {
          reject('AI_FISSION_QUOTA_MISMATCH', '同一好钩子裂变的3条方案中至多1条为「多维次要卖点变阵」，其余方案请围绕「主要卖点+补充次要卖点」展开。'); continue;
        }
      }
      const sibCheck = validateSiblingVariantExclusion({
        sequence,
        priorSiblings: siblingsByOpening.get(sequence[0]) ?? [],
        eligibleItems: eligible,
        candidatesById: units,
        prices,
        coreTiers,
        fissionBucket: bucket,
      });
      if (!sibCheck.ok) {
        reject(sibCheck.code, sibCheck.message);
        continue;
      }
      if (enforceFissionRatio) {
        bucket[hasPrimary ? 'primary' : 'secondary'] += 1;
        fissionCounts.set(sequence[0], bucket);
      }
      if (!siblingsByOpening.has(sequence[0])) siblingsByOpening.set(sequence[0], []);
      siblingsByOpening.get(sequence[0]).push(sequence);
      const hasIntro = sequence.some(id => checked.reviews.get(id)?.review.roles.includes('intro'));
      const priceEarly = sequence.slice(0, 2).some(id => prices.get(id)?.kind === 'current' || isPriceComparisonText(units.get(id)?.text, checked.reviews.get(id)?.review.roles));
      const pricePushMatched = sequence.some((id, idx) => idx > 0 && checked.reviews.get(id)?.review.roles.includes('purchase') && (prices.has(sequence[idx - 1]) || checked.reviews.get(sequence[idx - 1])?.review.roles.includes('price')));
      const openingAcousticBoost = checked.reviews.get(sequence[0])?.review.acousticBoost ?? 0;
      const climaxPurchasePush = sequence.some((id) => {
        const rev = checked.reviews.get(id)?.review;
        return rev?.roles.includes('purchase') && (rev.climaxPush || rev.highVolume || rev.fastSpeechRate || (rev.acousticBoost ?? 0) >= 15);
      });
      editorMeta = {
        hasIntro, priceEarly, pricePushMatched, bodyChronological: true, fissionRole,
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
      + (plan.pricePushMatched ? 25 : 0)
      + (plan.climaxPurchasePush ? 15 : 0)
      + Math.round((plan.acousticHookBoost ?? 0) * 0.5)
      + Math.round((plan.visualContinuityScore ?? 70) * 0.2);
    const ranked = plans.map((plan, idx) => ({ plan, sequence: sequences[idx], idx, score: scorePlan(plan) }))
      .sort((a, b) => b.score - a.score || a.idx - b.idx);
    plans.splice(0, plans.length, ...ranked.map(item => item.plan));
    sequences.splice(0, sequences.length, ...ranked.map(item => item.sequence));
  }
  if (priceCheck.issues.length && !plans.length) invalid('参考价或拟改价被当成现价，且本批没有可独立保留的有效方案；原回复保留，不自动重发');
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
