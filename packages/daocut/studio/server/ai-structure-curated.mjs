/** Compose only openings explicitly selected during speech analysis. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inspectAiOrderInput, createAiOrderRequest, isDisqualifiedTailOpening } from './ai-structure-order.mjs';
import { AI_STRUCTURE_VARIANTS_VERSION, validateAiStructureVariants, getAiVariantsCoverage } from './ai-structure-variants.mjs';
import { detectEmotionHook, isHeadlessNumericQuote, isPriceComparisonText, isPriceQuestionOrAnchorText, isRoutineParameterText } from './speech-granularity.mjs';

export const AI_STRUCTURE_CURATED_VERSION = 'ai-structure-plans-v6';
export const AI_STRUCTURE_CURATED_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v6.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const OPENING_SELECTION_VERSION = 'curated-openings-v1';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const invalid = message => { throw Object.assign(Error(message), { code: 'AI_STRUCTURE_INVALID_RESPONSE' }); };

export function inspectAiCuratedInput(engineInput) {
  const base = inspectAiOrderInput(engineInput);
  const scope = engineInput.scope;
  const selected = base.reviewItems.filter(item => base.openingIds.includes(item.candidateId)
    && item.review.openingPolicy === OPENING_SELECTION_VERSION && record(item.review.opening)
    && nonempty(item.review.opening.group) && nonempty(item.review.opening.followup)
    && (!engineInput.editorGradeRules || (!isHeadlessNumericQuote(item.text) && !isDisqualifiedTailOpening(item, scope))));
  const scopeDur = Number.isFinite(scope?.startMs) && Number.isFinite(scope?.endMs) ? Math.max(0, scope.endMs - scope.startMs) : 0;
  const score = (item) => {
    let s = 0;
    const isPriceComp = Boolean(item.review.priceComparison || isPriceComparisonText(item.text, item.review.roles));
    const isAnchor = isPriceQuestionOrAnchorText(item.text);
    const isRoutine = isRoutineParameterText(item.text);
    const vt = item.details?.visualTag ?? engineInput.localVisualTags?.[item.candidateId];
    if (isPriceComp) s += 120;
    if (isAnchor) s += 90;
    if (item.review.roles.includes('offer')) s += 75;
    if (item.review.roles.includes('price') && item.review.roles.includes('purchase')) s += 45;
    if (item.review.emotionHook || detectEmotionHook(item.text).isEmotionHook) s += 55;
    if (item.review.roles.includes('pain')) s += 40;
    if (item.review.roles.includes('core') && (item.review.coreTier === 'primary' || item.review.actionProtected)) s += 45;
    if (Number.isFinite(item.review.acousticBoost)) s += item.review.acousticBoost;
    if (isPriceComp && (item.review.highVolume || item.review.fastSpeechRate || item.review.emotionHook)) s += 20;
    if (vt?.vlmLabel === 'closeup_showcase') s += 15;
    if (vt?.visualPayoffExtended) s += 10;
    if (isRoutine) s -= 60;
    if (/^(?:刷新|直接|赶紧|快|马上)?去拍/u.test(String(item.text ?? '').trim())) s -= 200;
    if (scopeDur >= 120_000 && ((item.startMs - scope.startMs) / scopeDur >= 0.85)) s -= 120;
    if (scopeDur > 0 && ((item.startMs - scope.startMs) / scopeDur >= 0.78) && !isPriceComp && !(item.review.emotionHook || detectEmotionHook(item.text).isEmotionHook)) s -= 90;
    return s;
  };
  const hasTerminalPunct = text => /[。！？!?]$/u.test(String(text ?? '').trim());
  const isFragmentaryLead = (text, dur) => dur < 2000 && /^(?:你以前|它|这|那|但是|而且|所以)/u.test(String(text ?? '').trim());
  const compareOpeningTieBreak = (candidateItem, existingItem) => {
    const aDur = Math.max(0, candidateItem.endMs - candidateItem.startMs);
    const bDur = Math.max(0, existingItem.endMs - existingItem.startMs);
    const aPunct = hasTerminalPunct(candidateItem.text) ? 1 : 0;
    const bPunct = hasTerminalPunct(existingItem.text) ? 1 : 0;
    if (aPunct !== bPunct) return aPunct - bPunct;
    const aFrag = isFragmentaryLead(candidateItem.text, aDur) ? 1 : 0;
    const bFrag = isFragmentaryLead(existingItem.text, bDur) ? 1 : 0;
    if (aFrag !== bFrag) return bFrag - aFrag;
    const aSweet = (aDur >= 2000 && aDur <= 6500) ? 1 : 0;
    const bSweet = (bDur >= 2000 && bDur <= 6500) ? 1 : 0;
    if (aSweet !== bSweet) return aSweet - bSweet;
    if (aSweet && bSweet) return Math.abs(bDur - 4000) - Math.abs(aDur - 4000);
    return bDur - aDur;
  };
  // Analysis compares similar expressions. Equal group keys across windows keep
  // the highest-scoring hook (or fuller sweet-spot expression when scores tie); all other units remain available as body.
  const groups = new Map();
  for (const item of selected) {
    const group = item.review.opening.group.trim(), old = groups.get(group);
    if (!old) { groups.set(group, item); continue; }
    if (engineInput.editorGradeRules) {
      const diff = score(item) - score(old);
      if (diff > 0 || (diff === 0 && compareOpeningTieBreak(item, old) > 0)) groups.set(group, item);
    } else if ((item.endMs - item.startMs) < (old.endMs - old.startMs)) {
      groups.set(group, item);
    }
  }
  const sortedGroups = [...groups.values()].sort((a, b) => {
    if (engineInput.editorGradeRules) {
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
    }
    return a.startMs - b.startMs;
  });
  const openingIds = sortedGroups.map(item => item.candidateId);
  const issues = [...base.issues];
  if (!openingIds.length) issues.push({ code: 'AI_CURATED_OPENING_REQUIRED', message: '当前分析尚无优选开头，请先运行AI分析；已有方案保留。' });
  return { ...base, version: AI_STRUCTURE_CURATED_VERSION, openingIds,
    ready: base.ready && openingIds.length > 0, issues,
    inputHash: hash([AI_STRUCTURE_CURATED_VERSION, base.inputHash,
      base.reviewItems.map(item => [item.candidateId, item.review?.openingPolicy, item.review?.opening])]) };
}

function targetsFor(input, openingIds) {
  const inspected = inspectAiCuratedInput(input.engineInput), targets = openingIds ?? inspected.openingIds;
  if (!Array.isArray(targets) || targets.some(id => !inspected.openingIds.includes(id))) invalid('请求的开头不属于AI分析优选结果。');
  return { inspected, targets: [...new Set(targets)] };
}

export function createAiCuratedRequest(input, { openingIds, previous = [], feedback = [] } = {}) {
  const { inspected, targets } = targetsFor(input, openingIds);
  if (!Array.isArray(previous) || !Array.isArray(feedback)) invalid('已有方案或反馈格式无效。');
  const catalog = JSON.parse(createAiOrderRequest(input, { openingIds: targets }).input);
  const reviews = new Map(inspected.reviewItems.map(item => [item.candidateId, item.review]));
  const units = catalog.units.map(unit => ({ id: unit.id, text: unit.text, roles: unit.roles, durationMs: unit.durationMs,
    ...(unit.subject ? { subject: unit.subject } : {}),
    ...(unit.requires?.length ? { requires: unit.requires } : {}),
    ...(unit.excludes?.length ? { excludes: unit.excludes } : {}),
    ...(Object.keys(unit.conditions ?? {}).length ? { conditions: unit.conditions } : {}),
    ...(unit.notes?.length ? { notes: unit.notes } : {}),
    ...(unit.visual?.length ? { visual: unit.visual } : {}),
    ...(inspected.openingIds.includes(unit.id) ? { opening: { followup: reviews.get(unit.id).opening.followup } } : {}) }));
  const history = previous.filter(sequence => Array.isArray(sequence) && targets.includes(sequence[0]));
  const relevantFeedback = feedback.filter(item => !record(item) || !item.openingId || targets.includes(item.openingId));
  // The complete catalog precedes variable targets/history for prefix caching.
  const body = { rules: catalog.rules, units, openingIds: targets,
    ...(history.length ? { previous: history } : {}), ...(relevantFeedback.length ? { feedback: relevantFeedback } : {}) };
  const request = { system: AI_STRUCTURE_CURATED_PROMPT, input: JSON.stringify(body) };
  if (!input.engineInput.flexibleClosing && Buffer.byteLength(request.system + request.input, 'utf8') > 128000) throw Object.assign(Error('完整话术库超过本轮输入预算，未截断素材或发送请求'), { code: 'AI_STRUCTURE_INPUT_TOO_LARGE' });
  return request;
}

export function validateAiCuratedResponse(input, value, { openingIds, previous = [] } = {}) {
  if (!record(value) || value.schema !== AI_STRUCTURE_CURATED_VERSION || !Array.isArray(value.plans)
    || Object.keys(value).some(key => !['schema', 'plans'].includes(key))) invalid('优选开头拼结构只可返回schema和话术编号数组plans。');
  const { inspected, targets } = targetsFor(input, openingIds);
  const validated = validateAiStructureVariants(input, { ...value, schema: AI_STRUCTURE_VARIANTS_VERSION }, { openingIds: targets, previous });
  const seen = new Set(), plans = [], sequences = [], issues = [...validated.issues];
  validated.sequences.forEach((sequence, index) => {
    if (seen.has(sequence[0])) { issues.push({ code: 'AI_CURATED_OPENING_LIMIT', openingId: sequence[0], message: '每个优选开头本轮只取一条方案。' }); return; }
    seen.add(sequence[0]); sequences.push(sequence);
    plans.push({ ...validated.plans[index], id: `ai-${hash([AI_STRUCTURE_CURATED_VERSION, validated.plans[index].id])}`,
      version: AI_STRUCTURE_CURATED_VERSION, inputHash: inspected.inputHash });
  });
  return { plans, sequences, issues, modelComplete: targets.length > 0 && targets.every(id => seen.has(id)), allValidCombinationsEnumerated: false };
}

export function getAiCuratedCoverage(input, sequences, { openingIds } = {}) {
  const { targets } = targetsFor(input, openingIds);
  return getAiVariantsCoverage(input, sequences, { openingIds: targets, targetVariants: 1 });
}
