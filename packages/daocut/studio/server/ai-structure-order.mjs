/** Whole-speech ordering and opening coverage. No model, project writes or media operations. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  inspectAiCompositionInput,
  computePostHookOverlap,
  buildSiblingExclusionPool,
  validateSiblingVariantExclusion,
} from './structure-composition.mjs';
import { analyzeSpeakers, canSafelyMoveOrDropClip, hasDanglingTrailingConjunction, hasHardOrderControlDirective, hasHeadlessCausalResultPrefix, hasIncompleteCausalSetup, hasLiveDemoPromise, hasNumericPriceDigit, hasTrailingBecauseClause, hasTrailingStutterClause, healSemanticBreathingBlocks, isAttachedSpecOfferPatch, isHalfCountdownText, isHeadlessNumericQuote, isHostConfirmedSpeech, isLiveDemoShowcase, isLiveInteractionPurchaseFiller, isNonSellingPointCareOrSchedule, isPriceComparisonText, isSoftAudienceRecommendation, isVisualTagRejected, mergeAdjacentCleanClips, MIN_CUT_DURATION_MS, UNSAFE_MOVE_PREFIX_RE } from './speech-granularity.mjs';
import { hasSpokenNumericPrice } from './spoken-price.mjs';
import { scorePlanVisualContinuity } from './lightweight-visual-tags.mjs';
import { MAX_EXTENDED_PAYOFF_CUT_MS, MAX_SINGLE_CUT_PACING_MS, refinePlanClipEdges } from './audio-cut-refiner.mjs';

export { computePostHookOverlap, buildSiblingExclusionPool, validateSiblingVariantExclusion };

export const AI_STRUCTURE_ORDER_VERSION = 'ai-structure-plans-v4';
// Only the reader of verified historical rows supplies this in-memory set.
export const reviewedCoreSequences = Symbol('reviewedCoreSequences');
export const AI_STRUCTURE_ORDER_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v4.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();

const SUSPENSE_HOOK_RE = /(?:你猜.*多少钱|猜.*多少钱|花我\s*\d+|买.*花.*\d+|怎么这么便宜|为什么卖这?个?价|卖多少钱[？?])/u;

/**
 * Distinguish suspense/anchor-price contrast hooks ("刚买了一个口袋杯花我135" / "你猜多少钱")
 * that invite an immediate slot-2 reveal quote from self-contained hooks (like 007 "卖39我生意还干不").
 */
export function isSuspenseOrAnchorContrastHook(clip, priceDecisions) {
  if (!clip) return false;
  const dec = priceDecisions instanceof Map ? priceDecisions.get(clip.candidateId) : null;
  if (dec?.kind === 'current') return false;
  if (dec && ['reference', 'superseded'].includes(dec.kind)) return true;
  if (isPriceComparisonText(clip.text, clip.roles)) return true;
  return SUSPENSE_HOOK_RE.test(String(clip.text ?? ''));
}

/**
 * Return true when an eligible unit would unconditionally trigger AI_ISOLATED_MICRO_PATCH
 * (< 1000ms, <= 4 non-punctuation chars, and no contiguous same-source eligible neighbor within 1200ms).
 * Used to exclude un-closable micro-patches when counting usable closing purchases.
 */
export function isStandaloneIsolatedMicroPatch(item, eligibleItems = [], byId = null, fallbackSourceId = '', { closingOnly = false } = {}) {
  if (!item || isAttachedSpecOfferPatch(item.text)) return false;
  const dur = (item.endMs ?? 0) - (item.startMs ?? 0);
  const cleanLen = String(item.text ?? '').replace(/[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu, '').length;
  if (!(dur < 1000 && cleanLen <= 4)) return false;
  if (dur >= MIN_CUT_DURATION_MS && item.review?.price?.kind === 'current' && hasNumericPriceDigit(item.text)) return false;
  const selfId = item.candidateId ?? item.id;
  const selfSourceId = byId?.get(selfId)?.sourceId ?? item.sourceId ?? fallbackSourceId;
  const hasContiguousEligibleNeighbor = (eligibleItems ?? []).some((other) => {
    const otherId = other?.candidateId ?? other?.id;
    if (!other || otherId === selfId) return false;
    const otherSourceId = byId?.get(otherId)?.sourceId ?? other.sourceId ?? fallbackSourceId;
    if (selfSourceId && otherSourceId && otherSourceId !== selfSourceId) return false;
    const contiguousPrev = item.startMs >= other.endMs && (item.startMs - other.endMs) <= 1200;
    const contiguousNext = other.startMs >= item.endMs && (other.startMs - item.endMs) <= 1200;
    return closingOnly ? contiguousPrev : (contiguousPrev || contiguousNext);
  });
  return !hasContiguousEligibleNeighbor;
}
const SPEED = 1.3;
const STANDARD_MIN_SOURCE_MS = 39000;
const SHORT_MIN_SOURCE_MS = 18000;
const MAX_SOURCE_MS = 52000;
const TIER_CONDITION_KEYS = new Set(['数量', '套餐', '档位', '组合', '份数', '袋数', '瓶数', '盒数', 'quantity', 'pack', 'tier']);
const joinQuotes = lines => lines.reduce((text, line) => text + (/[A-Za-z]$/.test(text) && /^[A-Za-z]/.test(line.text) ? ' ' : '') + line.text, '');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.length > 0;
const canonical = value => Array.isArray(value) ? value.map(canonical) : record(value)
  ? Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const unique = values => [...new Set(values)];
const within = (inner, outer) => inner.startMs >= outer.startMs && inner.endMs <= outer.endMs;
const overlaps = (a, b) => a.startMs < b.endMs && b.startMs < a.endMs;
const invalid = message => { throw Object.assign(Error(message), { code: 'AI_STRUCTURE_INVALID_RESPONSE' }); };
const tagFor = { hook: '钩子', story: '故事', pain: '痛点', core: '卖点', intro: '产品介绍', display: '产品演示', price: '价格机制', offer: '福利机制', trust: '信任背书', purchase: '行动指令' };
const genericNotes = new Set(['仅依据 ASR；画面、声音和句级边界待核实', '未检查原音及画面']);
const notesFor = item => (item.details?.review ?? []).filter(note => nonempty(note) && !genericNotes.has(note));

const TAIL_CTA_OPENING_RE = /(?:对[，,]*)?(?:刷新|直接)去拍|^(?:赶紧|快|马上)?去拍|不要占订单|下一个了|在小黄车.*?(?:拍|链接)/u;
const NEGATED_POSITIVE_COMPLAINT_RE = /(?:不会再?|没有|绝不会?|决不会?|不易|不容易|不怎么|不轻易|拒绝|告别|不|没)(?:[、，,\s]*(?:轻易|容易|怎么|那么|这么|太|很|越来?越|越洗越|越穿越|会|再|一直)?(?:像砖头|沉|重|难穿|磨脚|臭脚|难吃|踩雷|避雷|翻车|显胖|显肚子|起球|起褶子?|缩水|发硬|掉色|透风|漏绒|钻绒|扎人|刺挠))+/gu;
const NEGATIVE_COMPLAINT_RE = /(?<![不没别无非])(?:像砖头|沉死了|重死了|难穿|磨脚|臭脚|难吃|太难吃|太难穿|垃圾货?|全扔了|都扔了|扔掉|踩雷|避雷|翻车|智商税|丑死了|显胖|显肚子|起球|起褶子?|缩水|发硬|掉色|透风|漏绒|钻绒|扎人|刺挠|白花钱)/u;
const NEGATIVE_OPENING_REVERSAL_RE = /(?:(?:但|但是|可是|不过|然而|反而|咱|我们|这款|这个|我(?:家|设计|做|给|手里)).{0,14}(?:不|没|很轻|很软|很厚|舒服|显瘦|正版|退货|赔|包退|放心|完全不一样|纯|真)|(?:别人|别家|外面|外边|市面|电商|以前买).{0,18}(?:咱|我们|这款|我这|我手里)|退货[，,。！!]*(?:立马退|包退|我承担|补运费))/u;

/** Reject standalone pure-negative complaint openings that sound like trashing our own product without an immediate reversal. */
export function isPureNegativeComplaintOpening(text) {
  const source = String(text ?? '').trim();
  if (!source) return false;
  const cleaned = source.replace(NEGATED_POSITIVE_COMPLAINT_RE, '');
  if (!NEGATIVE_COMPLAINT_RE.test(cleaned)) return false;
  return !NEGATIVE_OPENING_REVERSAL_RE.test(source);
}
const TOPIC_STOPWORD_RE = /(?:我们|你们|大家|老铁|家人|姐妹|兄弟|宝贝|宝宝|这个|那个|这些|那些|这种|那种|一个|一样|一下|一点|什么|怎么|为什么|因为|所以|而且|但是|不过|如果|要是|就是|还是|或者|以及|并且|另外|然后|其实|真的|非常|特别|比较|有点|这么|那么|可以|能够|应该|必须|一定|自己|现在|今天|明天|以前|之后|时候|地方|东西|产品|商品|这里|那里|的话|知道|觉得|感觉|看看|你看|穿上去?|穿着|穿上|买回去?|拍回去?|回去|里面|外面|上面|下面|旁边|前面|后面|颜色|款式|尺码|价格|划算|便宜|好看|舒服|舒适|宝妈|孕妇|胖子|瘦子|身材|体重|身高|直播间)/gu;
const CONTINUATION_START_RE = /^(?:因为|所以|而且|但是|但|不过|另外|还有|并且|以及|同时|它|这)/u;

function extractTopicBigrams(text) {
  const cleaned = String(text ?? '')
    .replace(TOPIC_STOPWORD_RE, ' ')
    .replace(/[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu, ' ')
    .trim();
  const bigrams = new Set();
  for (const seg of cleaned.split(/\s+/u)) {
    const chars = [...seg];
    if (/^[A-Za-z0-9]+$/u.test(seg)) {
      if (seg.length >= 2) bigrams.add(seg.toLowerCase());
      continue;
    }
    for (let i = 0; i < chars.length - 1; i++) {
      bigrams.add(chars[i] + chars[i + 1]);
    }
  }
  return bigrams;
}

const SAME_BLOCK_TOPIC_WINDOW_MS = 10000;

/** Two clips speak about the same selling-point topic when they share >= 3 content bigrams covering >= 30% of the smaller one. */
function hasSameTopic(aBigrams, bBigrams) {
  const minSize = Math.min(aBigrams.size, bBigrams.size);
  if (minSize < 3) return false;
  let intersect = 0;
  for (const bg of aBigrams) if (bBigrams.has(bg)) intersect += 1;
  return intersect >= 3 && intersect / minSize >= 0.35;
}

function hasSharedTopicBigram(aBigrams, bBigrams) {
  if (!aBigrams.size || !bBigrams.size) return false;
  for (const bg of aBigrams) {
    if (bBigrams.has(bg)) return true;
  }
  return false;
}

/**
 * Disqualify tail-end CTA wrap-ups and explicit "刷新去拍/直接去拍/不要占订单" directives from opening hooks
 * regardless of assigned role or whether the product lecture is shorter than 120s.
 */
export function isDisqualifiedTailOpening(item, scope) {
  const text = String(item?.text ?? '').trim();
  if (TAIL_CTA_OPENING_RE.test(text)) return true;
  const scopeDur = Number.isFinite(scope?.startMs) && Number.isFinite(scope?.endMs) ? Math.max(0, scope.endMs - scope.startMs) : 0;
  const isTailZone = scopeDur >= 40_000 && Number.isFinite(item?.startMs) && ((item.startMs - scope.startMs) / scopeDur >= 0.85);
  if (!isTailZone) return false;
  const roles = item?.review?.roles ?? [];
  return roles.includes('purchase') || /(?:去拍|小黄车|一号链接|赶紧抢|下单)/u.test(text);
}

export function inspectAiOrderInput(engineInput) {
  const inspected = inspectAiCompositionInput(engineInput);
  const issues = inspected.issues.filter(issue => !issue.code.startsWith('MISSING_'));
  const reviewItems = structuredClone(inspected.reviewItems);
  const candidates = engineInput.candidates ?? [], cues = engineInput.cues ?? [];
  const indices = engineInput.cueIndices ?? cues.map((_, index) => index);
  const counts = new Map();
  for (const candidate of candidates) counts.set(candidate.id, (counts.get(candidate.id) ?? 0) + 1);
  for (const item of reviewItems) {
    const candidate = candidates.find(candidate => candidate.id === item.candidateId);
    const add = (code, message) => {
      const issue = { code, message, candidateId: item.candidateId, startMs: item.startMs, endMs: item.endMs };
      item.issues.push(issue); issues.push(issue);
    };
    if (counts.get(item.candidateId) !== 1) add('AI_ORDER_DUPLICATE_ID', '话术编号重复，不能确认取用的是哪一段。');
    const vt = candidate?.details?.visualTag ?? engineInput.localVisualTags?.[item.candidateId];
    if (item.review?.speakerRole === 'offscreen_assistant' && !isHostConfirmedSpeech(candidate, item.review, vt)) {
      add('AI_ORDER_OFFSCREEN_SPEAKER', '助播/场控插话（offscreen_assistant），不能作为主讲述话术或开头进入成片。');
    }
    if (isVisualTagRejected(vt)) {
      add('AI_ORDER_VISUAL_REJECT', `画面审片未通过（${vt.vlmLabel || 'visual_reject'}：${vt.visualReason || '助播出镜/场外画外音、空镜或全程低头废镜头'}），已一票否决剔除。`);
    }
    if (engineInput.editorGradeRules && engineInput.legacyUnboundedSingleCut !== true) {
      const dur = Number(item.endMs) - Number(item.startMs);
      const isExtended = Boolean(vt?.visualPayoffExtended || candidate?.details?.granularity?.visualPayoff);
      const maxAllowed = isExtended ? MAX_EXTENDED_PAYOFF_CUT_MS : MAX_SINGLE_CUT_PACING_MS;
      if (Number.isFinite(dur) && dur > maxAllowed) {
        add('AI_SINGLE_CUT_TOO_LONG', `单刀原片时长 ${(dur / 1000).toFixed(2)}s 超过节奏上限（${(maxAllowed / 1000).toFixed(0)}s），需在句边界拆短后使用。`);
      }
    }
    const nextContiguousCue = cues
      .filter(c => Number.isFinite(c?.startMs) && c.startMs >= item.endMs - 20 && (c.startMs - item.endMs) <= 1500 && String(c?.text ?? '').trim())
      .sort((a, b) => a.startMs - b.startMs)[0];
    if (engineInput.editorGradeRules && (item.review?.danglingClause === true || hasDanglingTrailingConjunction(item.text) || hasTrailingStutterClause(item.text) || hasIncompleteCausalSetup(item.text) || isHalfCountdownText(item.text, nextContiguousCue?.text))) {
      add('AI_ORDER_DANGLING_CLAUSE', '句尾残留悬空连词、口误半截残词、半截倒计时或未完因果引导句（如“因为/而且今天是发/三走”），不能作为独立片段进入成片。');
    }
    if (engineInput.editorGradeRules && item.review?.roles?.includes('purchase') && isLiveInteractionPurchaseFiller(item.text)) {
      // A compound line ("真皮大容量，买完了告诉我") keeps its substantive roles but never counts as a closing purchase.
      const remaining = item.review.roles.filter(role => role !== 'purchase');
      if (remaining.length) item.review.roles = remaining;
      else add('AI_LIVE_INTERACTION_CLOSING', '直播间公屏互动留人垫话（如“买完了在公屏告诉我/再给你说惊喜”）禁止作为切片逼单入片。');
    }
    if (engineInput.editorGradeRules && item.review?.roles?.includes('purchase') && isSoftAudienceRecommendation(item.text)) {
      // Same criterion as AI_WEAK_CLOSING_PURCHASE: a soft audience-fit line never counts as a closing purchase.
      // Demote it (keep its substantive roles) so legacy caches cannot force a purchase ending that is always rejected.
      const remaining = item.review.roles.filter(role => role !== 'purchase');
      if (remaining.length) item.review.roles = remaining;
      else add('AI_WEAK_CLOSING_PURCHASE', '泛人群推荐句（“XX的人去买它”）缺少紧迫购买动作，不能作为购买逼单收尾。');
    }
    if (engineInput.editorGradeRules && !item.review?.roles?.includes('purchase') && hasHardOrderControlDirective(item.text)) {
      add('AI_PREMATURE_PURCHASE_CTA', '含“不要占订单/手机调到最快/一共XX件…/踢出未付款”等强控场订单指令，严禁伪装成中段卖点进入候选池。');
    }
    if (engineInput.editorGradeRules && item.review?.roles?.includes('core') && isNonSellingPointCareOrSchedule(item.text)) {
      const remaining = item.review.roles.filter(role => role !== 'core');
      if (remaining.length && !/(?:明天来|明天给你上|删掉)/u.test(String(item.text ?? ''))) {
        item.review.roles = remaining;
      } else {
        add('AI_ORDER_NON_SELLING_POINT', '洗护限制提醒或公屏排期预告句，不作为核心卖点进入成片。');
      }
    }
    if (engineInput.editorGradeRules && (item.endMs - item.startMs) < MIN_CUT_DURATION_MS) add('AI_ORDER_CLIP_TOO_SHORT', `片段不足 ${MIN_CUT_DURATION_MS}ms（原速），存在闪帧碎刀风险，不能进入主成片。`);
    const range = candidate?.cueRange;
    const first = Array.isArray(range) ? indices.indexOf(range[0]) : -1;
    const last = Array.isArray(range) ? indices.indexOf(range[1]) : -1;
    if (!Array.isArray(range) || range.length !== 2 || first < 0 || last < first
      || indices.slice(first, last + 1).some((value, index, slice) => index > 0 && value !== slice[index - 1] + 1)) {
      add('AI_ORDER_CUE_RANGE', '完整话术缺少连续、可回查的原字幕编号，不能猜测或重新切范围。');
    }
  }
  const eligible = reviewItems.filter(item => !item.issues.length);
  const scope = engineInput.scope;
  const openingIds = eligible.filter(item => item.review.roles.length
    && (!engineInput.editorGradeRules || (!isHeadlessNumericQuote(item.text) && !isDisqualifiedTailOpening(item, scope) && !isPureNegativeComplaintOpening(item.text)))
    && (!item.review.roles.includes('purchase') || (engineInput.editorGradeRules && (item.review.roles.includes('price') || item.review.roles.includes('offer')) && !isDisqualifiedTailOpening(item, scope)))
    && !item.review.requires.length).map(item => item.candidateId);
  if (!openingIds.length) issues.push({ code: 'AI_ORDER_OPENING_REQUIRED', message: '没有已确认且无需前置话术的非逼单开头。' });
  if (!eligible.some(item => item.review.roles.includes('core'))) issues.push({ code: 'AI_ORDER_CORE_REQUIRED', message: '没有已确认的完整卖点话术。' });
  if (!engineInput.flexibleClosing && !eligible.some(item => item.review.roles.includes('purchase'))) issues.push({ code: 'AI_ORDER_PURCHASE_REQUIRED', message: '没有已确认的购买逼单结尾。' });
  return { ...inspected, version: AI_STRUCTURE_ORDER_VERSION, inputHash: hash([AI_STRUCTURE_ORDER_VERSION, SPEED, inspected.inputHash, reviewItems.map(item => [item.candidateId, item.issues])]),
    ready: openingIds.length > 0 && !issues.some(issue => ['SCOPE_INVALID', 'AI_ORDER_CORE_REQUIRED', 'AI_ORDER_PURCHASE_REQUIRED'].includes(issue.code)),
    materialComplete: inspected.materialComplete && !issues.length, eligibleCount: eligible.length, openingIds, issues, reviewItems };
}

function visualFor(input) {
  if (input.visibility !== 'shared' && input.visualReviewStale) return { status: 'stale', issues: ['已有看图记录不适用于当前话术。'] };
  return input.visibility === 'shared' ? input.compositionEvidence?.visualReview : input.visualReview;
}

export function createAiOrderRequest(input, { previous = [], openingIds = [], feedback = [] } = {}) {
  const inspected = inspectAiOrderInput(input.engineInput);
  if (!Array.isArray(openingIds) || openingIds.some(id => !inspected.openingIds.includes(id))) invalid('请求的开头不属于本次已确认完整话术。');
  if (!Array.isArray(previous) || !Array.isArray(feedback)) invalid('已有方案或补充反馈格式无效。');
  const targets = unique(openingIds.length ? openingIds : inspected.openingIds);
  const visual = visualFor(input);
  const units = inspected.reviewItems.filter(item => !item.issues.length).map(item => {
    const review = item.review;
    const evidence = visual?.status === 'complete' ? visual.entries?.filter(entry => within(item, entry)) : [];
    return { id: item.candidateId, text: item.text, roles: review.roles, durationMs: item.endMs - item.startMs,
      ...(input.engineInput.wholeLiveRules ? { startMs: item.startMs, endMs: item.endMs, ...(input.localIntervalIds?.[item.candidateId] ? { intervalId: input.localIntervalIds[item.candidateId] } : {}) } : {}),
      ...(review.subject ? { subject: review.subject.kind } : {}),
      requires: review.requires, excludes: review.excludes ?? [], conditions: review.conditions,
      ...(notesFor(item).length ? { notes: notesFor(item) } : {}),
      ...(evidence?.length ? { visual: evidence.map(entry => ({ productMatch: entry.productMatch, display: entry.display, observation: entry.observation, issues: entry.issues })) } : {}) };
  });
  const body = { rules: { speed: SPEED, minDurationMs: 30000, maxDurationMs: 40000, minCoreUnits: 1, maxCoreUnits: 2, purchaseLast: true },
    openingIds: targets, units, previous, feedback,
    ...(visual ? { visualReview: { status: visual.status, issues: visual.issues ?? [] } } : {}) };
  const request = { system: AI_STRUCTURE_ORDER_PROMPT, input: JSON.stringify(body) };
  if (!input.engineInput.flexibleClosing && Buffer.byteLength(request.system + request.input, 'utf8') > 128000) throw Object.assign(Error('本轮完整话术与覆盖记录超过输入预算，请缩小本轮开头范围；未截断话术或发送请求'), { code: 'AI_STRUCTURE_INPUT_TOO_LARGE' });
  return request;
}

function checkFormat(value) {
  if (!record(value) || value.schema !== AI_STRUCTURE_ORDER_VERSION || !Array.isArray(value.plans)
    || Object.keys(value).some(key => !['schema', 'plans'].includes(key))
    || value.plans.some(sequence => !Array.isArray(sequence) || !sequence.length || sequence.some(id => !nonempty(id)))) {
    invalid('AI 排序仅可返回 schema 和 plans；每条 plans 是完整话术编号字符串的有序数组，不得返回时间、标签、新台词或完成声明。');
  }
}

function dedupSequenceClips(sequence, byId, reviews, engine, inspected) {
  const work = [];
  for (let part = 0; part < sequence.length; part++) {
    const id = sequence[part], candidate = byId.get(id), item = reviews.get(id);
    if (!candidate || !item || item.issues.length || !item.review) return { ok: true, items: null, audioDeduped: false };
    work.push({
      origPart: part, id, candidate, item,
      startMs: candidate.startMs, endMs: candidate.endMs,
      cueRange: [...(candidate.cueRange ?? [])], text: candidate.text,
      dropped: false, trimmed: false,
    });
  }
  const cues = engine.cues ?? [];
  const cueIndices = engine.cueIndices ?? cues.map((_, idx) => idx);
  let audioDeduped = false;
  for (let i = 0; i < work.length; i++) {
    const a = work[i];
    if (a.dropped) continue;
    for (let j = i + 1; j < work.length; j++) {
      const b = work[j];
      if (b.dropped || a.candidate.sourceId !== b.candidate.sourceId || !overlaps(a, b)) continue;
      const aContainsB = a.startMs <= b.startMs && a.endMs >= b.endMs;
      const bContainsA = b.startMs <= a.startMs && b.endMs >= a.endMs;
      if (aContainsB || bContainsA) {
        const long = aContainsB ? a : b, short = aContainsB ? b : a;
        const shortRequired = work.some(w => !w.dropped && w !== short && w.item.review.requires.includes(short.id));
        const longRequired = work.some(w => !w.dropped && w !== long && w.item.review.requires.includes(long.id));
        if (shortRequired && longRequired) {
          return { ok: false, part: j, id: b.id, message: '两段完全重叠的原话均为其他片段的前置条件，无法自动去重。' };
        }
        const longExtraRoles = long.item.review.roles.filter(r => !short.item.review.roles.includes(r)
          && !work.some(w => !w.dropped && w !== long && w !== short && w.item.review.roles.includes(r)));
        const longExtraConditions = Object.keys(long.item.review.conditions).length > Object.keys(short.item.review.conditions).length;
        const longCanOpen = inspected.openingIds.includes(long.id) && !long.item.review.roles.includes('purchase');
        const shortCanOpen = inspected.openingIds.includes(short.id);
        const keepLong = longRequired || (!shortRequired && (longExtraRoles.length > 0 || longExtraConditions || (long.origPart === 0 && !shortCanOpen)));
        if (keepLong && !shortRequired) {
          if (short.origPart === 0 && !longCanOpen) {
            // Short is the opening and long includes purchase or requires; keep short instead.
            long.dropped = true;
          } else {
            short.dropped = true;
            if (short.origPart === 0) long.promoteToFront = true;
          }
        } else if (!longRequired) {
          long.dropped = true;
        } else {
          return { ok: false, part: j, id: b.id, message: '完全重叠的长短两段存在必要依赖冲突，请换一句搭配。' };
        }
        audioDeduped = true;
        continue;
      }
      // Partial overlap: trim overlapped leading cues from the chronologically later clip.
      const earlier = a.startMs <= b.startMs ? a : b;
      const later = a.startMs <= b.startMs ? b : a;
      const keptIndices = [], keptCues = [];
      for (let idx = 0; idx < cueIndices.length; idx++) {
        const cueId = cueIndices[idx], cue = cues[idx];
        if (!cue) continue;
        if (cueId >= later.cueRange[0] && cueId <= later.cueRange[1] && cueId > earlier.cueRange[1] && cue.startMs >= earlier.endMs) {
          keptIndices.push(cueId);
          keptCues.push(cue);
        }
      }
      if (!keptCues.length) {
        return { ok: false, part: later.origPart, id: later.id, message: '裁去重叠原声后该片段无剩余完整字幕，请换一句搭配。' };
      }
      const trimmedText = joinQuotes(keptCues).trim();
      if (trimmedText.length < 2 || /^[，。！？；：、,.\s]+$/u.test(trimmedText)) {
        return { ok: false, part: later.origPart, id: later.id, message: '裁去重叠原声后会导致断句不完整，请换一句搭配。' };
      }
      if (later.item.review.roles.includes('price') && later.item.review.price?.evidence?.length) {
        const baseCue = later.candidate.cueRange[0];
        const keptSet = new Set(keptIndices);
        const hasPriceEvidence = later.item.review.price.evidence.some(offset => keptSet.has(baseCue + offset));
        if (!hasPriceEvidence) {
          return { ok: false, part: later.origPart, id: later.id, message: '裁去重叠原声会丢失报价依据，请换一句搭配。' };
        }
      }
      later.cueRange = [keptIndices[0], keptIndices.at(-1)];
      later.startMs = keptCues[0].startMs;
      later.endMs = Math.max(...keptCues.map(c => c.endMs));
      later.text = trimmedText;
      later.trimmed = true;
      audioDeduped = true;
    }
  }
  const kept = work.filter(w => !w.dropped);
  if (kept.some(w => w.promoteToFront)) {
    const promoted = kept.find(w => w.promoteToFront);
    const idx = kept.indexOf(promoted);
    if (idx > 0) { kept.splice(idx, 1); kept.unshift(promoted); }
  }
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      if (kept[i].candidate.sourceId === kept[j].candidate.sourceId && overlaps(kept[i], kept[j])) {
        return { ok: false, part: kept[j].origPart, id: kept[j].id, message: '同条方案仍存在无法安全裁切的重叠原片范围。' };
      }
    }
  }
  return { ok: true, items: kept, audioDeduped };
}

function hasDistinctTier(leftConditions, rightConditions) {
  for (const key of TIER_CONDITION_KEYS) {
    if (Object.hasOwn(leftConditions, key) && Object.hasOwn(rightConditions, key) && leftConditions[key] !== rightConditions[key]) {
      return true;
    }
  }
  return false;
}

function checkedSequences(input, sequences, inspected, options = {}) {
  const engine = input.engineInput, scope = engine.scope;
  const byId = new Map((engine.candidates ?? []).map(candidate => [candidate.id, candidate]));
  const reviews = new Map(inspected.reviewItems.map(item => [item.candidateId, item]));
  const eligibleItems = inspected.reviewItems.filter(item => !item.issues.length);
  const priceDecisions = options.priceDecisions instanceof Map ? options.priceDecisions : null;
  const siblingsByOpening = new Map();
  const allAcceptedSequences = [];
  if (engine.editorGradeRules) {
    for (const prev of options.previous ?? []) {
      if (!Array.isArray(prev) || !prev.length) continue;
      allAcceptedSequences.push(prev);
      if (!siblingsByOpening.has(prev[0])) siblingsByOpening.set(prev[0], []);
      siblingsByOpening.get(prev[0]).push(prev);
    }
  }
  const plans = [], accepted = [], issues = [], seen = new Set();
  const visual = visualFor(input);
  sequences.forEach((sequence, row) => {
    const reject = (code, message, part, candidateId) => issues.push({ code, message: `AI 方案 ${row + 1}${part === undefined ? '' : ` 第 ${part + 1} 段`}：${message}`, row,
      ...(part === undefined ? {} : { part }), ...(candidateId ? { candidateId } : {}), openingId: sequence[0] });
    if (new Set(sequence).size !== sequence.length) { reject('AI_ORDER_REPEAT', '同一条方案重复使用了话术编号。'); return; }
    let activeEntries = sequence.map((id, part) => ({ origPart: part, id, candidate: byId.get(id), item: reviews.get(id), startMs: byId.get(id)?.startMs, endMs: byId.get(id)?.endMs, cueRange: byId.get(id)?.cueRange, text: byId.get(id)?.text, trimmed: false }));
    let audioDeduped = false;
    if (engine.wholeLiveRules) {
      const dedup = dedupSequenceClips(sequence, byId, reviews, engine, inspected);
      if (!dedup.ok) { reject('AI_ORDER_OVERLAP', dedup.message, dedup.part, dedup.id); return; }
      if (dedup.items) { activeEntries = dedup.items; audioDeduped = dedup.audioDeduped; }
    }
    if (engine.editorGradeRules) {
      const healed = healSemanticBreathingBlocks(activeEntries, { engine, byId, reviews, eligibleItems, maxTotalMs: MAX_SOURCE_MS });
      if (!healed.ok) { reject(healed.code ?? 'AI_UNCORRECTED_MOUTH_SLIP', healed.message, healed.part, healed.id); return; }
      activeEntries = healed.entries;
    }
    const clips = [], chosen = [];
    for (let part = 0; part < activeEntries.length; part++) {
      const entry = activeEntries[part];
      const id = entry.id, candidate = entry.candidate, item = entry.item, review = item?.review;
      if (!candidate || !item || item.issues.length || !review) {
        reject('AI_ORDER_UNIT', !candidate ? `话术编号 ${id} 不属于本次素材。` : notesFor(item ?? {}).join('；') || item?.issues.map(issue => issue.message).join('；') || '这条话术尚未核对完整。', entry.origPart, id); return;
      }
      if (!part && !inspected.openingIds.includes(id) && !(audioDeduped && inspected.openingIds.includes(sequence[0]))) {
        if (engine.editorGradeRules && isPureNegativeComplaintOpening(entry.text)) {
          reject('AI_NEGATIVE_COMPLAINT_OPENING', '禁止用纯负面吐槽单独作第 1 刀开头（听感像自黑产品），请换用正向/反差钩子，或将其放至正文痛点位。', entry.origPart, id); return;
        }
        reject('AI_ORDER_OPENING', '开头必须是已确认、非购买逼单且无需前置话术的完整单元。', entry.origPart, id); return;
      }
      if (engine.editorGradeRules) {
        if (part > 0 && part < activeEntries.length - 1 && hasHardOrderControlDirective(entry.text)) {
          reject('AI_PREMATURE_PURCHASE_CTA', '正片中段严禁混入含“不要占订单/一共XX件/一号链接直接拍/踢出未付款”等强控场与订单操作指令的片段（无论是否兼标卖点），请移出中段。', entry.origPart, id); return;
        }
        if (part > 0 && hasHeadlessCausalResultPrefix(entry.text)) {
          const prev = clips.at(-1);
          const priorCauseSatisfied = Boolean(prev) && (
            (prev.sourceId === (candidate.sourceId ?? scope.sourceId) && entry.startMs >= prev.endMs && (entry.startMs - prev.endMs) <= 6000)
            || /(?:包装裂了|包装钱|清货|破损|撤柜|补贴|亏本|赔钱|工厂直发)/u.test(String(prev.text ?? ''))
          );
          if (!priorCauseSatisfied) {
            reject('AI_HEADLESS_CAUSAL_RESULT', '句首含强因果承接词（如“才卖的/才做的/所以才”），紧邻前一句缺少对应真实降价/原因前因（如“因为包装裂了，我就收你个包装钱”），严禁无头单取或拿无关“因为”蒙混。', entry.origPart, id); return;
          }
        }
        if (part > 0 && part < activeEntries.length - 1 && review.roles.includes('purchase')) {
          const hasSubstantiveRole = review.roles.some(r => ['core', 'pain', 'intro', 'offer', 'story'].includes(r));
          const residualBody = String(entry.text ?? '')
            .replace(/[\s，,。！？!?；;、"'”’（）()]/gu, '')
            .replace(/(?:上\s*\d+|再贴\s*\d*\s*单|买完了|在公屏|公屏上?|告诉我|刷新去拍|刷新|直接去拍|赶紧抢|手速|准备|倒数|321|一号链接|小黄车|链接|你?们?|大家|家人们?|姐妹们?|老铁们?|把|去|的|了|吧|吗|啊)/gu, '');
          const isPureCtaControl = !hasSubstantiveRole || residualBody.length < 4;
          // 2-cut closing zone (`part === length - 2` immediately followed by the final closing `purchase` or a closing-micro-bound quote) is allowed.
          const inTwoCutClosingZone = part === activeEntries.length - 2 && Boolean(activeEntries.at(-1)?.item?.review?.roles?.includes('purchase') || activeEntries.at(-1)?.closingMicroBoundWithPrevPurchase === true);
          const hasPriorCore = activeEntries.slice(0, part).some(prev => prev?.item?.review?.roles?.includes('core'));
          if (isPureCtaControl && !(inTwoCutClosingZone && hasPriorCore)) {
            reject('AI_PREMATURE_PURCHASE_CTA', '正片前中段（除最后 1~2 刀收尾区外）严禁插入纯促单/控场喊话（如“上300/买完了告诉我”），请把购买逼单统一放在结尾收尾。', entry.origPart, id); return;
          }
        }
      } else {
        const purchaseAfterPrice = false;
        if (review.roles.includes('purchase') && part !== activeEntries.length - 1 && !purchaseAfterPrice) { reject('AI_ORDER_STRUCTURE', '购买逼单只能放在最后，避免买前就急着催单。', entry.origPart, id); return; }
      }
      if (clips.some(clip => clip.sourceId === candidate.sourceId && overlaps(clip, entry))) { reject('AI_ORDER_OVERLAP', '同条方案选用了重叠原片范围。', entry.origPart, id); return; }
      if (review.requires.some(required => !chosen.some(previous => previous.candidateId === required))) { reject('AI_ORDER_CONTEXT', '所需前文必须以完整话术放在本段之前。', entry.origPart, id); return; }
      if (review.roles.includes('display') && !(visual?.status === 'complete' && visual.entries?.some(v => within(entry, v)
        && v.productMatch === 'match' && v.display === 'shown' && v.evidenceTimesMs?.some(ms => ms >= entry.startMs && ms < entry.endMs)))) {
        reject('AI_ORDER_DISPLAY', '缺少覆盖此完整话术的有效商品展示证据。', entry.origPart, id); return;
      }
      for (const previous of chosen) {
        if ((review.excludes ?? []).includes(previous.candidateId) || (previous.review.excludes ?? []).includes(id)) { reject('AI_ORDER_EXCLUDED', '已有记录明确这两段不能合用。', entry.origPart, id); return; }
        const tieredPair = engine.wholeLiveRules && hasDistinctTier(previous.review.conditions, review.conditions);
        const conflict = Object.entries(review.conditions).find(([key, value]) => {
          if (!Object.hasOwn(previous.review.conditions, key)) return false;
          if (engine.wholeLiveRules && (key === 'priceStage' || key === '报价阶段')) return false;
          const old = previous.review.conditions[key];
          if (tieredPair && (TIER_CONDITION_KEYS.has(key) || key === 'price')) return false;
          // Presence of a coupon or gift does not contradict a more specific
          // name. Two different specifics and explicit absence still conflict.
          if (['coupon', 'gift'].includes(key) && ((old === true && typeof value === 'string' && value.trim()) || (value === true && typeof old === 'string' && old.trim()))) return false;
          return old !== value;
        });
        if (conflict) {
          const [key, value] = conflict, old = previous.review.conditions[key];
          reject(key === 'price' ? 'AI_ORDER_PRICE_METADATA' : 'AI_ORDER_CONDITIONS', key === 'price'
            ? `话术 ${previous.candidateId} 与 ${id} 的旧 price 元数据为 ${JSON.stringify(old)} / ${JSON.stringify(value)}，尚未区分现价、参考价或拟改价；请核对具体价格角色，不能据此断言原话报价矛盾。`
            : `话术 ${previous.candidateId} 与 ${id} 的已记录条件 ${key} 不同（${JSON.stringify(old)} / ${JSON.stringify(value)}）。`, entry.origPart, id); return;
        }
      }
      const vt = candidate.details?.visualTag ?? input.lightVisualTags?.[id];
      const coreIds = review.roles.includes('core') ? [`speech-${hash([engine.sourceIdentity ?? scope.sourceId, entry.startMs, entry.endMs, entry.text]).slice(0, 24)}`] : [];
      clips.push({ candidateId: id, parentCandidateId: id, candidateIds: [id], sourceId: candidate.sourceId ?? scope.sourceId,
        ...(nonempty(input.source?.assetPath ?? candidate.assetPath) ? { assetPath: input.source?.assetPath ?? candidate.assetPath } : {}),
        startMs: entry.startMs, endMs: entry.endMs, text: entry.text, tags: unique(review.roles.map(role => tagFor[role])),
        roles: [...review.roles], coreIds, cueRange: [...entry.cueRange], parentCueRange: [...candidate.cueRange], conditions: { ...review.conditions },
        ...(vt ? { visualTag: vt } : {}),
        ...(entry.trimmed ? { audioTrimmed: true } : {}),
        ...(entry.closingMicroPairHead ? { closingMicroPairHead: true } : {}),
        ...(entry.closingMicroBoundWithPrevPurchase ? { closingMicroBoundWithPrevPurchase: true } : {}),
        ...(entry.closingMicroBoundGapMs ? { closingMicroBoundGapMs: entry.closingMicroBoundGapMs } : {}),
        speed: SPEED, semanticReview: 'ai-selected-unit', continuousActionVerified: false, speechVerified: false });
      chosen.push(item);
    }
    if (engine.editorGradeRules) {
      const isPureIntro = clip => clip.roles.includes('intro') && !clip.roles.some(r => ['core', 'pain', 'story', 'trust', 'price', 'offer', 'purchase'].includes(r));
      const isAnchorReferenceClip = clip => {
        const decision = priceDecisions?.get(clip.candidateId);
        if (decision?.kind === 'reference') return true;
        if (decision?.kind === 'current') return false;
        return !clip.roles.includes('offer') && isPriceComparisonText(clip.text, clip.roles);
      };
      const isPureStage4OfferOrPrice = clip => clip.roles.some(r => r === 'offer' || r === 'price')
        && !clip.roles.some(r => ['core', 'pain', 'trust', 'story', 'intro', 'purchase'].includes(r))
        && !isAnchorReferenceClip(clip);
      const isStage3 = clip => clip.roles.some(r => ['core', 'pain', 'trust', 'story'].includes(r)) && !isPureIntro(clip);
      for (let idx = 1; idx < clips.length; idx++) {
        if (isPureIntro(clips[idx])) {
          const allPrevHaveIntro = !clips.slice(1, idx).some(prev => !prev.roles.includes('intro'));
          const prevImmediateHookSetup = idx <= 2
            && clips[idx - 1].sourceId === clips[idx].sourceId
            && clips[idx].startMs >= clips[idx - 1].endMs
            && (clips[idx].startMs - clips[idx - 1].endMs) <= 3000
            && (clips[idx - 1].roles.includes('hook') || clips[idx - 1].roles.includes('pain') || clips[idx - 1].roles.includes('story'))
            && !clips[idx - 1].roles.every(r => r === 'core');
          if (!allPrevHaveIntro && !prevImmediateHookSetup) {
            reject(
              'AI_MISPLACED_INTRO',
              '产品介绍（intro）只能紧接在第 1 刀钩子之后、所有痛点与卖点之前，严禁后置到卖点后面或片子中后段。',
              idx,
              clips[idx].candidateId,
            );
            return;
          }
        }
        if (isStage3(clips[idx]) && !(idx === clips.length - 1 && clips[idx].roles.includes('purchase'))) {
          const earlierStage4 = clips.slice(1, idx).find(prev => isPureStage4OfferOrPrice(prev));
          if (earlierStage4) {
            const offerIdx = clips.indexOf(earlierStage4);
            const immediateSuspenseReveal = offerIdx === 1 && isSuspenseOrAnchorContrastHook(clips[0], priceDecisions);
            const hasPriorSubstantive = clips.slice(0, offerIdx).some(c => c.roles.some(r => ['core', 'pain', 'trust'].includes(r)) && !isPureStage4OfferOrPrice(c));
            const trailingStage3 = clips.slice(offerIdx + 1).filter(c => isStage3(c));
            const chronologicalAfterOffer = trailingStage3.length <= 3 && trailingStage3.every(c => c.sourceId === earlierStage4.sourceId && c.startMs >= earlierStage4.startMs);
            if (!immediateSuspenseReveal && !(hasPriorSubstantive && chronologicalAfterOffer)) {
              reject(
                'AI_MISPLACED_OFFER_OR_PRICE',
                '福利与价格机制（offer/price）必须放在痛点与卖点（Stage ③）讲透之后集中交代，不能插在卖点之前。',
                offerIdx,
                earlierStage4.candidateId,
              );
              return;
            }
          }
        }
      }
      const collectStage3 = () => {
        const list = [], partIdx = new Map();
        for (let idx = 1; idx < clips.length; idx++) {
          const clip = clips[idx];
          if (isPureIntro(clip)) continue;
          if (idx === clips.length - 1 && clip.roles.includes('purchase')) continue;
          if (clip.roles.some(r => ['core', 'pain', 'trust', 'story'].includes(r))) {
            list.push(clip);
            partIdx.set(clip, idx);
          }
        }
        return { stage3Clips: list, stage3PartIdx: partIdx };
      };
      const buildBlockMap = (list) => {
        const bySource = new Map();
        for (const clip of list) {
          const src = clip.sourceId ?? '__default__';
          if (!bySource.has(src)) bySource.set(src, []);
          bySource.get(src).push(clip);
        }
        const blockKeyByClip = new Map();
        for (const [src, srcList] of bySource.entries()) {
          const sorted = srcList.slice().sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
          const parent = sorted.map((_, idx) => idx);
          const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
          const union = (x, y) => {
            const rx = find(x), ry = find(y);
            if (rx !== ry) parent[ry] = rx;
          };
          const bigramsOf = sorted.map(clip => extractTopicBigrams(clip.text));
          for (let i = 0; i < sorted.length; i++) {
            const prev = sorted[i];
            for (let j = i + 1; j < sorted.length; j++) {
              const cur = sorted[j];
              const gapMs = cur.startMs - prev.endMs;
              if (gapMs > SAME_BLOCK_TOPIC_WINDOW_MS) break;
              const closeCues = !Array.isArray(prev.cueRange) || !Array.isArray(cur.cueRange)
                || (cur.cueRange[0] - prev.cueRange[1]) <= 1;
              const sameOrOverlapCue = Array.isArray(prev.cueRange) && Array.isArray(cur.cueRange)
                && cur.cueRange[0] <= prev.cueRange[1];
              const requiresLink = Boolean(reviews.get(cur.candidateId)?.review?.requires?.includes(prev.candidateId)
                || reviews.get(prev.candidateId)?.review?.requires?.includes(cur.candidateId));
              const continuationCur = j === i + 1 && gapMs <= 2000 && closeCues
                && CONTINUATION_START_RE.test(String(cur.text ?? '').trim());
              if (sameOrOverlapCue || requiresLink || continuationCur || hasSameTopic(bigramsOf[i], bigramsOf[j])) {
                union(i, j);
              }
            }
          }
          for (let i = 0; i < sorted.length; i++) blockKeyByClip.set(sorted[i], `${src}::${find(i)}`);
        }
        return blockKeyByClip;
      };
      const hasStage3JumpViolation = (list, blockMap) => {
        const closed = new Set();
        let active = null;
        let lastEnd = -Infinity;
        for (const c of list) {
          const bk = blockMap.get(c);
          if (bk !== active) {
            if (closed.has(bk)) return true;
            if (active !== null) closed.add(active);
            active = bk;
            lastEnd = c.endMs;
          } else {
            if (c.startMs < lastEnd) return true;
            lastEnd = Math.max(lastEnd, c.endMs);
          }
        }
        return false;
      };
      let { stage3Clips, stage3PartIdx } = collectStage3();
      if (stage3Clips.length > 1) {
        let blockKeyByClip = buildBlockMap(stage3Clips);
        if (stage3Clips.length === 3) {
          let swapped = false;
          for (let s = 1; s < stage3Clips.length; s++) {
            const left = stage3Clips[s - 1], right = stage3Clips[s];
            const idxL = stage3PartIdx.get(left), idxR = stage3PartIdx.get(right);
            if (idxR === idxL + 1 && blockKeyByClip.get(left) === blockKeyByClip.get(right)
              && right.startMs < left.startMs && (left.endMs - right.startMs) <= 15000
              && canSafelyMoveOrDropClip(clips, idxL, reviews) && canSafelyMoveOrDropClip(clips, idxR, reviews)) {
              const trial = clips.slice();
              [trial[idxL], trial[idxR]] = [trial[idxR], trial[idxL]];
              const causalSafe = !trial.some((c, ti) => (ti > 0 && hasHeadlessCausalResultPrefix(c.text)
                && !(trial[ti - 1].sourceId === c.sourceId && c.startMs >= trial[ti - 1].endMs && (c.startMs - trial[ti - 1].endMs) <= 6000))
                || (hasTrailingBecauseClause(c.text) && (!trial[ti + 1] || trial[ti + 1].sourceId !== c.sourceId || trial[ti + 1].startMs < c.endMs || (trial[ti + 1].startMs - c.endMs) > 1500)));
              if (causalSafe) {
                [clips[idxL], clips[idxR]] = [clips[idxR], clips[idxL]];
                [chosen[idxL], chosen[idxR]] = [chosen[idxR], chosen[idxL]];
                [activeEntries[idxL], activeEntries[idxR]] = [activeEntries[idxR], activeEntries[idxL]];
                swapped = true;
              }
            }
          }
          if (swapped) {
            ({ stage3Clips, stage3PartIdx } = collectStage3());
            blockKeyByClip = buildBlockMap(stage3Clips);
          }
        } else if (stage3Clips.length >= 4 && hasStage3JumpViolation(stage3Clips, blockKeyByClip)) {
          const firstStage4Idx = clips.findIndex((c, idx) => idx > 0 && isPureStage4OfferOrPrice(c));
          const stage3Boundary = firstStage4Idx >= 0 ? firstStage4Idx : clips.length;
          const healableStage3 = stage3Clips.filter(c => stage3PartIdx.get(c) < stage3Boundary);
          if (healableStage3.length >= 2) {
            const slotIndices = healableStage3.map(c => stage3PartIdx.get(c));
            const blockOrder = [];
            const byBlock = new Map();
            for (const c of healableStage3) {
              const bk = blockKeyByClip.get(c);
              if (!byBlock.has(bk)) { byBlock.set(bk, []); blockOrder.push(bk); }
              byBlock.get(bk).push(c);
            }
            const reorderedStage3 = [];
            for (const bk of blockOrder) {
              const group = byBlock.get(bk).slice().sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
              reorderedStage3.push(...group);
            }
            const changedOrder = reorderedStage3.some((c, k) => c !== healableStage3[k]);
            if (changedOrder) {
              const origIndexByClip = new Map(clips.map((c, idx) => [c, idx]));
              const trialClips = clips.slice();
              const trialChosen = chosen.slice();
              const trialEntries = activeEntries.slice();
              for (let k = 0; k < slotIndices.length; k++) {
                const srcIdx = origIndexByClip.get(reorderedStage3[k]);
                const dstIdx = slotIndices[k];
                trialClips[dstIdx] = clips[srcIdx];
                trialChosen[dstIdx] = chosen[srcIdx];
                trialEntries[dstIdx] = activeEntries[srcIdx];
              }
              const trialPosById = new Map(trialClips.map((c, idx) => [c.candidateId, idx]));
              const requiresSafe = trialClips.every((c, ti) => (reviews.get(c.candidateId)?.review?.requires ?? []).every(reqId => {
                const reqPos = trialPosById.get(reqId);
                return reqPos === undefined || reqPos < ti;
              }));
              const causalPrefixSafe = trialClips.every((c, ti) => {
                if (ti === 0) return true;
                const txt = String(c.text ?? '').trim();
                if (!UNSAFE_MOVE_PREFIX_RE.test(txt) && !hasHeadlessCausalResultPrefix(txt)) return true;
                const origIdx = origIndexByClip.get(c);
                const prevTrial = trialClips[ti - 1];
                if (origIdx > 0 && prevTrial === clips[origIdx - 1]) return true;
                return prevTrial.sourceId === c.sourceId && c.startMs >= prevTrial.endMs && (c.startMs - prevTrial.endMs) <= 6000;
              });
              const trailingBecauseSafe = clips.every((c, origIdx) => {
                if (!hasTrailingBecauseClause(c.text)) return true;
                const origNext = clips[origIdx + 1];
                const hadImmediate = origNext && origNext.sourceId === c.sourceId && origNext.startMs >= c.endMs && (origNext.startMs - c.endMs) <= 1500;
                if (!hadImmediate) return true;
                const ti = trialPosById.get(c.candidateId);
                const trialNext = trialClips[ti + 1];
                return Boolean(trialNext && trialNext.sourceId === c.sourceId && trialNext.startMs >= c.endMs && (trialNext.startMs - c.endMs) <= 1500);
              });
              const atomicPairSafe = activeEntries.every((e, ei) => {
                const nextE = activeEntries[ei + 1];
                if (!e?.atomicCorrectionPair || !nextE?.atomicCorrectionPair) return true;
                const ti = trialEntries.indexOf(e);
                return ti >= 0 && trialEntries[ti + 1] === nextE;
              });
              const demoPromiseSafe = clips.every((c, origIdx) => {
                if (!hasLiveDemoPromise(c.text)) return true;
                const isShowcaseAfter = (cand) => Boolean(cand && cand.sourceId === c.sourceId && cand.startMs >= c.endMs && (cand.startMs - c.endMs) <= 35000 && isLiveDemoShowcase(cand.text, cand.visualTag));
                const hadShowcase = isShowcaseAfter(clips[origIdx + 1]) || isShowcaseAfter(clips[origIdx + 2]);
                if (!hadShowcase) return true;
                const ti = trialPosById.get(c.candidateId);
                return isShowcaseAfter(trialClips[ti + 1]) || isShowcaseAfter(trialClips[ti + 2]);
              });
              if (requiresSafe && causalPrefixSafe && trailingBecauseSafe && atomicPairSafe && demoPromiseSafe) {
                const collectTrialStage3 = () => {
                  const list = [];
                  for (let idx = 1; idx < trialClips.length; idx++) {
                    const clip = trialClips[idx];
                    if (isPureIntro(clip)) continue;
                    if (idx === trialClips.length - 1 && clip.roles.includes('purchase')) continue;
                    if (clip.roles.some(r => ['core', 'pain', 'trust', 'story'].includes(r))) list.push(clip);
                  }
                  return list;
                };
                const trialStage3 = collectTrialStage3();
                const trialBlockMap = buildBlockMap(trialStage3);
                if (!hasStage3JumpViolation(trialStage3, trialBlockMap)) {
                  clips.splice(0, clips.length, ...trialClips);
                  chosen.splice(0, chosen.length, ...trialChosen);
                  activeEntries.splice(0, activeEntries.length, ...trialEntries);
                  ({ stage3Clips, stage3PartIdx } = collectStage3());
                  blockKeyByClip = buildBlockMap(stage3Clips);
                }
              }
            }
          }
        }
        const closedBlocks = new Set();
        let activeBlockKey = null;
        let lastEndMsInBlock = -Infinity;
        for (const clip of stage3Clips) {
          const blockKey = blockKeyByClip.get(clip);
          const partIdx = stage3PartIdx.get(clip);
          if (blockKey !== activeBlockKey) {
            if (closedBlocks.has(blockKey)) {
              reject(
                'AI_INTERLEAVED_TIME_JUMP',
                `禁止在同一卖点块中途插入其他卖点后再跳回原卖点块（A上半句 → B → A下半句夹心横跳），冲突片段 ${clip.candidateId}。`,
                partIdx,
                clip.candidateId,
              );
              return;
            }
            if (activeBlockKey !== null) closedBlocks.add(activeBlockKey);
            activeBlockKey = blockKey;
            lastEndMsInBlock = clip.endMs;
          } else {
            if (clip.startMs < lastEndMsInBlock) {
              reject(
                'AI_INTERLEAVED_TIME_JUMP',
                `同一卖点块内部连续多句必须严格按原片时间先后顺序顺剪，禁止块内倒序（${clip.candidateId}@${clip.startMs}ms < ${lastEndMsInBlock}ms）。`,
                partIdx,
                clip.candidateId,
              );
              return;
            }
            lastEndMsInBlock = Math.max(lastEndMsInBlock, clip.endMs);
          }
        }
      }
    }
    const coreIds = unique(clips.flatMap(clip => clip.coreIds));
    const validPurchaseCount = inspected.reviewItems.filter(item => !item.issues.length && item.candidateId !== sequence[0] && item.review.roles.includes('purchase')
      && !(engine.editorGradeRules && (isSoftAudienceRecommendation(item.text) || isLiveInteractionPurchaseFiller(item.text)
        || isStandaloneIsolatedMicroPatch(item, eligibleItems, byId, scope.sourceId, { closingOnly: true })
        || (item.review.roles.includes('intro') && item.review.roles.includes('core')
          && !/(?:去拍|下单|锁单|抢|秒|倒数|下架|手慢|库存|小黄车)[。！？!~～\s]*$/u.test(String(item.text ?? '')))))).length;
    const needsPurchase = !engine.flexibleClosing || validPurchaseCount > 0;
    const endsWithPurchase = Boolean(
      clips.at(-1)?.roles.includes('purchase')
      || (activeEntries.at(-1)?.closingMicroBoundWithPrevPurchase === true && clips.at(-2)?.roles.includes('purchase')),
    );
    if (engine.editorGradeRules && needsPurchase && !endsWithPurchase) {
      reject('AI_MISSING_CLOSING_PURCHASE', '每条成片的最后 1 刀必须用购买逼单（purchase）收尾，严禁停在卖点或好评上直接结束。', clips.length - 1, clips.at(-1)?.candidateId); return;
    }
    if (engine.editorGradeRules && clips.length > 0 && (isSoftAudienceRecommendation(clips.at(-1).text) || isLiveInteractionPurchaseFiller(clips.at(-1).text))) {
      reject('AI_WEAK_CLOSING_PURCHASE', '最后 1 刀禁止使用泛人群推荐句（“XX的人去买它”）或公屏互动垫话收尾，请改用明确紧迫的购买逼单（如“再贴300单，以后不会再有这个价格了”）。', clips.length - 1, clips.at(-1)?.candidateId); return;
    }
    if (engine.editorGradeRules) {
      for (let idx = 1; idx < clips.length; idx++) {
        const clip = clips[idx];
        const prev = clips[idx - 1];
        if (isAttachedSpecOfferPatch(clip.text)) {
          const prevIsStage4 = prev.roles.some(r => r === 'price' || r === 'offer');
          if (!prevIsStage4) {
            reject('AI_MISPLACED_SPEC_PATCH', '依附型核心规格补丁（如“发两瓶。”）严禁孤立乱放，必须紧贴在价格/福利报价句（如 59 元或只收包装钱）正后方顺接连播。', idx, clip.candidateId); return;
          }
          continue;
        }
        const dur = clip.endMs - clip.startMs;
        const cleanLen = String(clip.text ?? '').replace(/[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu, '').length;
        const priceKind = priceDecisions?.has(clip.candidateId)
          ? priceDecisions.get(clip.candidateId)?.kind
          : reviews.get(clip.candidateId)?.review?.price?.kind;
        const isCurrentNumericPriceMicro = dur >= MIN_CUT_DURATION_MS && priceKind === 'current' && hasNumericPriceDigit(clip.text);
        const isVerifiedShortPriceOrOfferPatch = dur >= MIN_CUT_DURATION_MS
          && clip.roles.some(r => r === 'price' || r === 'offer')
          && (
            (priceKind === 'current' && (hasNumericPriceDigit(clip.text) || hasSpokenNumericPrice(clip.text)))
            || (clip.roles.includes('offer') && /(?:送|赠|半价|立减|直降|再减|买一|拍一发|第二件|两件|三件|两瓶|三瓶)/u.test(String(clip.text ?? '')))
            || (priceKind === undefined && clip.roles.includes('price') && hasSpokenNumericPrice(clip.text))
          );
        const nextClip = clips[idx + 1];
        const isContiguousSameSource = (prev.sourceId === clip.sourceId && clip.startMs >= prev.endMs && (clip.startMs - prev.endMs) <= 1200)
          || (Boolean(nextClip) && nextClip.sourceId === clip.sourceId && nextClip.startMs >= clip.endMs && (nextClip.startMs - clip.endMs) <= 1200)
          || Boolean(activeEntries[idx]?.breathingBound);
        if (dur < 1000 && cleanLen <= 4 && !isContiguousSameSource && !isCurrentNumericPriceMicro && !isVerifiedShortPriceOrOfferPatch) {
          reject('AI_ISOLATED_MICRO_PATCH', '严禁单独切出不足 1.0 秒且仅 3～4 字的孤立超短补丁词，避免听感跳针。', idx, clip.candidateId); return;
        }
        if (idx > 0 && idx < clips.length - 1 && dur < 1200 && cleanLen <= 8 && !isContiguousSameSource && !isCurrentNumericPriceMicro && !isVerifiedShortPriceOrOfferPatch) {
          reject('AI_ISOLATED_MID_CLIP', '禁止在正片中段孤立插入不足 1.2 秒且无原片承接的超短跳切句（如“我不卖电商货”），避免上下文逻辑断裂。', idx, clip.candidateId); return;
        }
      }
      const BARE_LEADIN_FILLER_RE = /^(?:(?:我+|咱+|其实)?(?:可以|就)?(?:这样|这么)(?:跟?(?:你|你们|大家|老铁|姐妹们)?)?(?:讲|说|告诉你)|(?:我+|咱+|其实)(?:跟?(?:你|你们|大家|老铁|姐妹们))(?:讲|说|告诉你)|实话(?:跟你|跟你们)?(?:讲|说)|我跟你说|听我说)[，,。！？!~～\s]*$/u;
      const DANGLING_TRUNCATED_TAIL_RE = /(?:(?:拍立减|补贴|这个|就是|主要是|特别是)是|我不多|我就不多)[，,、\s]*$/u;
      for (let i = 0; i < clips.length; i++) {
        const cur = clips[i];
        const nextClip = clips[i + 1];
        const followsImmediately = Boolean(nextClip)
          && nextClip.sourceId === cur.sourceId
          && nextClip.startMs >= cur.endMs
          && (nextClip.startMs - cur.endMs) <= 1500;
        const adjacentCueContinuation = followsImmediately
          && (!Array.isArray(cur.cueRange) || !Array.isArray(nextClip?.cueRange)
            || (nextClip.cueRange[0] >= cur.cueRange[0] && nextClip.cueRange[0] <= cur.cueRange[1] + 1));
        if (hasLiveDemoPromise(cur.text)) {
          const next1 = clips[i + 1];
          const next2 = clips[i + 2];
          const isValidShowcaseNext = (cand) => Boolean(cand)
            && cand.sourceId === cur.sourceId
            && cand.startMs >= cur.endMs
            && (cand.startMs - cur.endMs) <= 35000
            && isLiveDemoShowcase(cand.text, cand.visualTag);
          const next1InWindowTransition = Boolean(next1)
            && next1.sourceId === cur.sourceId
            && next1.startMs >= cur.endMs
            && (next1.startMs - cur.endMs) <= 35000;
          if (!isValidShowcaseNext(next1) && !(next1InWindowTransition && isValidShowcaseNext(next2))) {
            reject('AI_UNFULFILLED_DEMO_PROMISE', '该段明确承诺了现场实验/测试（如“给你做个实验/现场看实验”），紧邻下一刀（最多隔1句同窗口过渡句）必须顺接原片后方 35 秒内的实测对比画面（closeup_showcase 或“看区别/涂了的手/现在的手”），严禁喊完做实验却跳去几分钟外的无关卖点。', i, cur.candidateId); return;
          }
        }
        if (BARE_LEADIN_FILLER_RE.test(String(cur.text ?? '').trim()) && !adjacentCueContinuation) {
          reject('AI_INCOMPLETE_LEADIN_FRAGMENT', '禁止单独切出无实质内容的纯说话引子碎片（如“我我可以这样讲”），必须在下一刀紧接紧邻正片句或直接删除。', i, cur.candidateId); return;
        }
        if (DANGLING_TRUNCATED_TAIL_RE.test(String(cur.text ?? '').trim()) && !adjacentCueContinuation) {
          reject('AI_DANGLING_INCOMPLETE_CLAUSE', '禁止停在被截断的残缺谓语/半句话上（如“拍立减是”、“我不多”），必须紧接紧邻后续原话连播或更换完整候选。', i, cur.candidateId); return;
        }
        if (hasTrailingBecauseClause(cur.text)) {
          const hasEligibleImmediateFollowup = eligibleItems.some(item => (
            item.candidateId !== cur.candidateId
            && (byId.get(item.candidateId)?.sourceId ?? scope.sourceId) === cur.sourceId
            && item.startMs >= cur.endMs
            && (item.startMs - cur.endMs) <= 1500
          ));
          if (hasEligibleImmediateFollowup) {
            if (!followsImmediately) {
              reject('AI_UNFINISHED_TRAILING_BECAUSE', '该段末尾以“，因为……”铺垫因句收尾且原片紧邻 1.5 秒内有结论句（如“只卖了一次，里面都有反馈，99%的好评。”），必须在下一刀紧接该原片紧邻结论句连播，严禁停在半截“因为”上。', i, cur.candidateId); return;
            }
          }
        }
      }
      const redundantPhrasePatterns = [/包装钱/u, /拍一发二/u, /买一送一/u];
      const isSoleNumericCurrent = (targetClip) => {
        const dec = priceDecisions?.get(targetClip.candidateId);
        if (dec?.kind !== 'current' || !hasNumericPriceDigit(targetClip.text)) return false;
        return clips.filter(c => c !== targetClip && priceDecisions?.get(c.candidateId)?.kind === 'current' && hasNumericPriceDigit(c.text)).length === 0;
      };
      const tryDropRedundant = (dropIdx) => {
        if (dropIdx <= 0 || dropIdx >= clips.length - 1) return false;
        const dropClip = clips[dropIdx];
        if (isSoleNumericCurrent(dropClip)) return false;
        if (!canSafelyMoveOrDropClip(clips, dropIdx, reviews)) return false;
        const remainMs = clips.reduce((sum, c, k) => (k === dropIdx ? sum : sum + c.endMs - c.startMs), 0);
        const minMs = engine.editorGradeRules ? 5000 : (engine.wholeLiveRules ? SHORT_MIN_SOURCE_MS : STANDARD_MIN_SOURCE_MS);
        if (remainMs < minMs) return false;
        clips.splice(dropIdx, 1);
        chosen.splice(dropIdx, 1);
        activeEntries.splice(dropIdx, 1);
        return true;
      };
      for (let i = 0; i < clips.length; i++) {
        for (let j = i + 1; j < clips.length; j++) {
          const left = clips[i];
          const right = clips[j];
          const sharedPhrase = redundantPhrasePatterns.find(re => re.test(String(left.text ?? '')) && re.test(String(right.text ?? '')));
          if (sharedPhrase) {
            if (tryDropRedundant(j)) { j -= 1; continue; }
            reject('AI_PLAN_REDUNDANT_REPEAT', '同一方案内存在车轱辘同义复述（如重复强调“收包装钱”），严禁同义反复，请删除重复句。', j, right.candidateId); return;
          }
          const leftOfferOrPrice = left.roles.some(r => r === 'offer' || r === 'price');
          const rightOfferOrPrice = right.roles.some(r => r === 'offer' || r === 'price');
          if (leftOfferOrPrice && rightOfferOrPrice && !hasNumericPriceDigit(right.text)) {
            const bgA = extractTopicBigrams(left.text);
            const bgB = extractTopicBigrams(right.text);
            const minSize = Math.min(bgA.size, bgB.size);
            if (minSize >= 2) {
              let intersect = 0;
              for (const bg of bgA) if (bgB.has(bg)) intersect += 1;
              if (intersect / minSize >= 0.6) {
                if (tryDropRedundant(j)) { j -= 1; continue; }
                reject('AI_PLAN_REDUNDANT_REPEAT', '同一方案内福利/价格区存在车轱辘同义复述，严禁同义反复，请删除重复句。', j, right.candidateId); return;
              }
            }
          }
        }
      }
    }
    const hasValidPurchase = endsWithPurchase;
    const exceedsCoreLimit = !engine.allowAdditionalCores && coreIds.length > 2 && !input[reviewedCoreSequences]?.has(JSON.stringify(sequence));
    if ((needsPurchase && !hasValidPurchase) || coreIds.length < 1 || exceedsCoreLimit
      || chosen.some(item => !item.review.roles.length && !chosen.some(other => other.review.requires.includes(item.candidateId)))) {
      const message = engine.allowAdditionalCores
        ? '至少需要一个完整卖点；有购买逼单时须放在最后收尾，无作用的上下文只能供有明确依赖的后文使用。'
        : '需要1～2个完整卖点及最后的购买逼单；无作用的上下文只能供有明确依赖的后文使用。';
      reject('AI_ORDER_STRUCTURE', message); return;
    }
    const sourceDurationMs = clips.reduce((sum, clip) => sum + clip.endMs - clip.startMs, 0), durationMs = sourceDurationMs / SPEED;
    const minSourceMs = engine.editorGradeRules ? 5000 : (engine.wholeLiveRules ? SHORT_MIN_SOURCE_MS : STANDARD_MIN_SOURCE_MS);
    if (sourceDurationMs < minSourceMs || sourceDurationMs > MAX_SOURCE_MS) {
      reject('AI_ORDER_DURATION', engine.editorGradeRules
        ? `完整原话按1.3倍速为${(durationMs / 1000).toFixed(2)}秒，目标为30～40秒（原片有效总长不超过52秒）；未截话、改时间或补空白。`
        : engine.wholeLiveRules
          ? `完整原话按1.3倍速为${(durationMs / 1000).toFixed(2)}秒，标准版需30～40秒、短版需原片至少18秒；未截话、改时间或补空白。`
          : `完整原话按1.3倍速为${(durationMs / 1000).toFixed(2)}秒，需要30～40秒；未截话、改时间或补空白。`);
      return;
    }
    const durationVariant = sourceDurationMs < STANDARD_MIN_SOURCE_MS ? 'short' : 'standard';
    const rawCleanClips = clips.map(({ visualTag, closingMicroBoundGapMs, closingMicroPairHead, closingMicroBoundWithPrevPurchase, ...rest }) => rest);
    const mergedClips = engine.editorGradeRules
      ? mergeAdjacentCleanClips(clips.map(({ visualTag, ...rest }) => rest), {
        words: engine.words ?? [],
        cues: engine.cues ?? [],
        speakerStats: analyzeSpeakers(engine.cues ?? []),
        candidatesById: byId,
        maxTotalDurationMs: MAX_SOURCE_MS,
        maxClipDurationMs: MAX_SINGLE_CUT_PACING_MS,
      maxExtendedClipDurationMs: MAX_EXTENDED_PAYOFF_CUT_MS,
      })
      : rawCleanClips;
    const cleanClips = (engine.enableAcousticEdgeLock === true || engine.audioRmsDb) && (engine.words?.length || engine.audioRmsDb)
      ? refinePlanClipEdges(mergedClips, {
        words: engine.words ?? [],
        rmsDb: engine.audioRmsDb ?? null,
        scope,
        scopes: engine.scopes ?? null,
      })
      : mergedClips;
    if (engine.editorGradeRules && engine.legacyUnboundedSingleCut !== true) {
      const overlongClip = cleanClips.find((clip) => {
        const cap = (clip.visualPayoffExtended || byId.get(clip.candidateId)?.details?.visualTag?.visualPayoffExtended || byId.get(clip.candidateId)?.details?.granularity?.visualPayoff)
          ? MAX_EXTENDED_PAYOFF_CUT_MS
          : MAX_SINGLE_CUT_PACING_MS;
        return (clip.endMs - clip.startMs) > cap;
      });
      if (overlongClip) {
        reject('AI_SINGLE_CUT_TOO_LONG', `单刀时长 ${((overlongClip.endMs - overlongClip.startMs) / 1000).toFixed(2)}s 超过单刀节奏上限（8s），请选用短句或拆分。`, clips.findIndex(c => c.candidateId === overlongClip.candidateId), overlongClip.candidateId);
        return;
      }
    }
    const playback = [];
    for (const clip of cleanClips) {
      if (playback.at(-1)?.[1] === clip.startMs) playback.at(-1)[1] = clip.endMs;
      else playback.push([clip.startMs, clip.endMs]);
    }
    const id = `ai-${hash([AI_STRUCTURE_ORDER_VERSION, engine.sourceIdentity ?? scope.sourceId, scope.startMs, scope.endMs, SPEED, playback])}`;
    if (seen.has(id)) return;
    const healedSequence = activeEntries.map(entry => entry.id);
    if (engine.editorGradeRules) {
      const priorSiblings = siblingsByOpening.get(healedSequence[0]) ?? [];
      if (priorSiblings.length || allAcceptedSequences.length) {
        const sibCheck = validateSiblingVariantExclusion({
          sequence: healedSequence,
          priorSiblings,
          allPriorSequences: allAcceptedSequences,
          eligibleItems,
          candidatesById: byId,
          prices: priceDecisions,
        });
        if (!sibCheck.ok) {
          reject(sibCheck.code, sibCheck.message);
          return;
        }
      }
    }
    seen.add(id); clips[0].roles = unique(['hook', ...clips[0].roles]); cleanClips[0].roles = unique(['hook', ...cleanClips[0].roles]);
    if (engine.editorGradeRules) {
      if (!siblingsByOpening.has(healedSequence[0])) siblingsByOpening.set(healedSequence[0], []);
      siblingsByOpening.get(healedSequence[0]).push([...healedSequence]);
      allAcceptedSequences.push([...healedSequence]);
    }
    const visualContinuityScore = engine.editorGradeRules ? scorePlanVisualContinuity(clips) : undefined;
    const finalSourceDurationMs = cleanClips.reduce((sum, clip) => sum + (clip.endMs - clip.startMs), 0);
    const finalDurationMs = finalSourceDurationMs / SPEED;
    const coreLabels = Object.fromEntries(cleanClips.flatMap(clip => clip.coreIds.map(coreId => [coreId, clip.text.length > 24 ? `${clip.text.slice(0, 24)}…` : clip.text])));
    const healedCoreIds = unique(cleanClips.flatMap(clip => clip.coreIds));
    plans.push({ id, version: AI_STRUCTURE_ORDER_VERSION, generationMethod: 'ai', inputHash: inspected.inputHash, scope: { ...scope }, clips: cleanClips, coreIds: healedCoreIds, coreLabels,
      durationMs: finalDurationMs, sourceDurationMs: finalSourceDurationMs, speed: SPEED,
      ...(engine.wholeLiveRules ? { durationVariant, referenceDuration: durationVariant === 'short' ? 'short' : 'reference', ...(audioDeduped ? { audioDeduped: true } : {}), ...(cleanClips[0].candidateId !== sequence[0] ? { openingId: sequence[0] } : {}) } : { referenceDuration: 'reference' }),
      ...(visualContinuityScore !== undefined ? { visualContinuityScore } : {}),
      continuousActionVerified: false, speechVerified: false,
      structure: cleanClips.map(clip => ({ candidateId: clip.candidateId, roles: [...clip.roles], coreIds: [...clip.coreIds] })) });
    accepted.push(healedSequence);
  });
  return { plans, sequences: accepted, issues };
}

function coverageFor(inspected, sequences) {
  const coveredIds = new Set(sequences.map(sequence => sequence[0]).filter(id => inspected.openingIds.includes(id)));
  return { total: inspected.openingIds.length, covered: coveredIds.size, remainingIds: inspected.openingIds.filter(id => !coveredIds.has(id)), openingIds: [...inspected.openingIds],
    excluded: inspected.reviewItems.filter(item => !inspected.openingIds.includes(item.candidateId)).map(item => ({ id: item.candidateId,
      reason: item.issues.length ? notesFor(item).join('；') || item.issues.map(issue => issue.message).join('；')
        : item.review.roles.includes('purchase') ? '完整话术包含购买逼单，只能用作结尾。'
          : item.review.requires.length ? `需要前置话术：${item.review.requires.join('、')}` : '没有可作为开头的已确认结构作用。' })) };
}

export function validateAiStructureOrder(input, value, options = {}) {
  checkFormat(value);
  const inspected = inspectAiOrderInput(input.engineInput), result = checkedSequences(input, value.plans, inspected, options);
  const coverage = coverageFor(inspected, result.sequences);
  return { ...result, modelComplete: coverage.total > 0 && coverage.remainingIds.length === 0, allValidCombinationsEnumerated: false };
}

/** Revalidate persisted sequences; arbitrary first IDs never count as covered. */
export function getAiOrderCoverage(input, sequences) {
  checkFormat({ schema: AI_STRUCTURE_ORDER_VERSION, plans: sequences });
  const inspected = inspectAiOrderInput(input.engineInput);
  return coverageFor(inspected, checkedSequences(input, sequences, inspected).sequences);
}
