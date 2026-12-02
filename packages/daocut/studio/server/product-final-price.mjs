import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { healMainLectureSubjectAttribution } from './text-structure.mjs';

const sharedHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function parseChineseInt(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  let total = 0;
  let rest = s;
  const bai = rest.indexOf('百');
  if (bai >= 0) {
    const d = CN_DIGIT[rest.slice(0, bai)];
    if (d === undefined) return null;
    total += d * 100;
    rest = rest.slice(bai + 1);
    if (rest.startsWith('零')) rest = rest.slice(1);
    if (!rest) return total;
    if (rest.length === 1 && CN_DIGIT[rest] !== undefined && !s.includes('十')) return total + CN_DIGIT[rest] * 10;
  }
  const shi = rest.indexOf('十');
  if (shi >= 0) {
    const tens = shi === 0 ? 1 : CN_DIGIT[rest.slice(0, shi)];
    if (tens === undefined) return null;
    total += tens * 10;
    rest = rest.slice(shi + 1);
    if (!rest) return total;
  }
  if (rest.length === 1 && CN_DIGIT[rest] !== undefined) return total + CN_DIGIT[rest];
  if (!s.includes('十') && !s.includes('百') && [...s].every(ch => CN_DIGIT[ch] !== undefined)) {
    return Number([...s].map(ch => CN_DIGIT[ch]).join(''));
  }
  return null;
}

function parseSpokenAmountToken(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d+(?:\.\d{1,2})?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
  }
  const kuai = /^([零〇一二两三四五六七八九十百\d]+)\s*[块元]\s*([零〇一二两三四五六七八九\d])?(?:毛|角)?$/u.exec(s);
  if (kuai) {
    const whole = parseChineseInt(kuai[1]);
    if (whole === null || whole <= 0) return null;
    if (!kuai[2]) return whole;
    const dec = /^\d$/.test(kuai[2]) ? Number(kuai[2]) : CN_DIGIT[kuai[2]];
    if (dec === undefined) return null;
    return Number((whole + dec / 10).toFixed(2));
  }
  const clean = s.replace(/(?:块钱|块|元)$/u, '');
  const n = parseChineseInt(clean);
  return n !== null && n > 0 && n < 100000 ? n : null;
}

const ANCHOR_CLAUSE_RE = /(?:专柜|线下|商场|平时|一直卖|一直的价格|从来没破|双十一|原价|日常价|市场价|外边|外面|别人|同行|人家卖|某音|对面平台|超市|夜市|楼下|恢复(?:正常价格?|原价|到?\s*(?:\d|[零〇一二两三四五六七八九十百])))/u;
const DEAL_MARKER_RE = /(?:改成|改价|改了?(?=\s*(?:\d|[零〇一二两三四五六七八九十百]))|清货|清仓|破价|只要|到手|合共|我卖|成交价|卖你|收你|补贴后)/gu;
const CHALLENGE_COMPARE_RE = /(?:谁能做到|别人都做不到|随便比|外面都买不到|外边都买不到)/u;
const NON_CURRENCY_TOKEN_RE = /(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(?:多|几|单|件|条|袋|包|瓶|盒|套|双|个人|人|公分|厘米|毫米|cm|mm|米|码|斤|公斤|kg|克|g|毫升|ml|%|折|号链接|号|天|年|倍|毫安|W|瓦)/giu;
const STOCK_PREFIX_TOKEN_RE = /(?:再加|加|再上|上|再贴|限|一共|共|约|大概|好几)\s*(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)/giu;
const DATE_ACTIVITY_RE = /9\.9\s*新品首发|双十[一二]/gu;
const COUNTDOWN_TOKEN_RE = /(?:(?:倒数|倒计时|数[三3]个数|拼手速|上链接|准备|最后)[，,、\s]*)?(?:3[，,、\s]*2[，,、\s]*1|三[，,、\s]*二[，,、\s]*一)(?=$|[，,。！？!；;\s]|上链接|链接|拍|抢|冲)/gu;
const COUNT_WORDS_RE = /数[三3]个数/gu;
const AMOUNT_TOKEN_RE = /(?:[零〇一二两三四五六七八九十百\d]+\s*[块元]\s*[零〇一二两三四五六七八九\d]|(?:\d+(?:\.\d{1,2})?|[一二两三四五六七八九]?十[一二两三四五六七八九]?|[一二两三四五六七八九]百(?:零?[一二两三四五六七八九十]*)?|[一二三四五六七八九][零〇一二三四五六七八九]{1,2}(?![十百\d]))(?:\s*(?:块钱|块|元))?)/gu;

function cleanNonCurrencyTokens(clause) {
  return String(clause ?? '')
    .replace(DATE_ACTIVITY_RE, ' ')
    .replace(COUNTDOWN_TOKEN_RE, ' ')
    .replace(COUNT_WORDS_RE, ' ')
    .replace(/\d+[-~～]\d+\s*(?:块钱|块|元|单|件)?/gu, ' ')
    .replace(/[一二两三四五六七八九]{2}百/gu, ' ')
    .replace(STOCK_PREFIX_TOKEN_RE, ' ')
    .replace(NON_CURRENCY_TOKEN_RE, ' ');
}

function extractAmountsFromClause(clause) {
  const cleaned = cleanNonCurrencyTokens(clause);
  const out = [];
  for (const match of cleaned.matchAll(AMOUNT_TOKEN_RE)) {
    const val = parseSpokenAmountToken(match[0]);
    if (val !== null) out.push({ amount: val, index: match.index ?? 0, text: match[0] });
  }
  return out;
}

const UNIT_BREAKDOWN_RE = /(?:划到|折合|折算|算下来|平均|合下来|均价|相当于)\s*(?:一|每)?\s*(?:片|条|件|袋|包|盒|瓶|支|双|个|克|斤|次)/u;
const MULTI_PACK_COUNT_RE = /(?:\d+|[二两三四五六七八九十百]+)\s*(?:双|片|条|件|袋|包|盒|瓶|支|个)/u;
const SINGLE_UNIT_HEAD_RE = /^一\s*(?:双|片|条|件|袋|包|盒|瓶|支|个)/u;
const SUBTRACTION_PRICE_RE = /(\d+(?:\.\d{1,2})?)\s*(?:块|元)?\s*(?:立减|直降|再减|减)\s*(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)?(?!\s*(?:个|件|条|片|单|人|%))/u;
const CROSS_SUBTRACTION_RE = /^(?:立减|直降|再减|减)\s*(\d+(?:\.\d{1,2})?)\s*(?:块钱|块|元)?$/u;

/**
 * Extract the current spoken deal price from a live-stream utterance.
 * Strips anchor/comparison clauses and non-currency counts; takes the last change in a price-change chain.
 */
export function extractCurrentPriceAmount(text) {
  const source = String(text ?? '').trim();
  if (!source) return null;
  const clauses = source.split(/[，,。！？!?；;]+/u).map(s => s.trim()).filter(Boolean);
  const candidates = [];
  let sawMultiPackOffer = false;
  for (const clause of clauses) {
    if (UNIT_BREAKDOWN_RE.test(clause)) continue;
    if (candidates.length && sawMultiPackOffer && SINGLE_UNIT_HEAD_RE.test(clause)) continue;
    if (CHALLENGE_COMPARE_RE.test(clause) && !/(?:改价|改成|改了|清货|清仓|破价|合共|我卖)/u.test(clause)) continue;
    DEAL_MARKER_RE.lastIndex = 0;
    const markers = [...clause.matchAll(DEAL_MARKER_RE)];
    if (ANCHOR_CLAUSE_RE.test(clause) && !markers.length) continue;
    const crossSub = CROSS_SUBTRACTION_RE.exec(clause);
    if (crossSub && candidates.length && candidates.at(-1) > Number(crossSub[1]) && Number(crossSub[1]) > 0) {
      candidates[candidates.length - 1] = Number((candidates.at(-1) - Number(crossSub[1])).toFixed(2));
      continue;
    }
    const sub = SUBTRACTION_PRICE_RE.exec(clause);
    if (sub && Number(sub[1]) > Number(sub[2]) && Number(sub[2]) > 0) {
      candidates.push(Number((Number(sub[1]) - Number(sub[2])).toFixed(2)));
      if (MULTI_PACK_COUNT_RE.test(clause)) sawMultiPackOffer = true;
      continue;
    }
    if (markers.length) {
      const last = markers.at(-1);
      const tail = clause.slice(last.index + last[0].length);
      const after = extractAmountsFromClause(tail);
      if (after.length) {
        candidates.push(after[0].amount);
        if (MULTI_PACK_COUNT_RE.test(clause)) sawMultiPackOffer = true;
        continue;
      }
    }
    const inClause = extractAmountsFromClause(clause);
    if (inClause.length && !ANCHOR_CLAUSE_RE.test(clause)) {
      candidates.push(inClause.at(-1).amount);
      if (MULTI_PACK_COUNT_RE.test(clause)) sawMultiPackOffer = true;
    }
  }
  if (candidates.length) return candidates.at(-1);
  return null;
}

export function formatFinalPrice(amount) {
  const rounded = Number(amount.toFixed(2));
  return Number.isInteger(rounded) ? `¥${rounded}` : `¥${rounded}`;
}

const STRONG_CHANGE_RE = /(?:改价|改成|改了?(?=\s*(?:\d|[零〇一二两三四五六七八九十百]))|清货|清仓|破价|补贴|合共|立减)/u;
const EXPLICIT_DEAL_IN_SCOPED_RE = /(?:今天.*?(?:只要|清货|清仓|到手)|改价|改成|改了?(?=\s*(?:\d|[零〇一二两三四五六七八九十百]))|合共.*?(?:\d|[一二三四五六七八九十]))/u;

function cloneCandForHeal(c) {
  return c?.details?.composition
    ? {
      ...c,
      details: {
        ...c.details,
        composition: { ...c.details.composition },
        ...(Array.isArray(c.details.review) ? { review: [...c.details.review] } : {}),
      },
    }
    : c;
}

/**
 * Project read-time subject healing per interval so confirmed intervals benefit while
 * uncertain intervals strictly preserve their raw attribution.
 */
function healConfirmedProductCandidates(candidates, { productName = '', scopeStatus = 'confirmed', scopeStatusByIntervalId = null } = {}) {
  if (!productName || !Array.isArray(candidates) || candidates.length < 4) return candidates;
  const byInterval = new Map();
  for (const cand of candidates) {
    const key = cand?.intervalId ?? '__default__';
    const list = byInterval.get(key) ?? [];
    list.push(cand);
    byInterval.set(key, list);
  }
  const healedByRef = new Map();
  for (const [ivId, group] of byInterval) {
    const ivStatus = scopeStatusByIntervalId instanceof Map
      ? scopeStatusByIntervalId.get(ivId)
      : (scopeStatusByIntervalId && typeof scopeStatusByIntervalId === 'object' ? scopeStatusByIntervalId[ivId] : undefined);
    const effectiveStatus = ivStatus ?? scopeStatus;
    if (effectiveStatus === 'uncertain' || group.length < 4) continue;
    const cloned = group.map(cloneCandForHeal);
    healMainLectureSubjectAttribution(cloned, { productName, scopeStatus: 'confirmed' });
    group.forEach((orig, idx) => healedByRef.set(orig, cloned[idx]));
  }
  return candidates.map(c => healedByRef.get(c) ?? c);
}

/**
 * Resolve ONLY the single final deal price for one product.
 * Never mixes reference/comparison/future/superseded prices into the result.
 */
export function resolveProductFinalPrice({
  productId,
  candidates = [],
  auditPricesByCandidateId = null,
  scopedPlans = [],
  productName = '',
  scopeStatus = 'confirmed',
  scopeStatusByIntervalId = null,
} = {}) {
  const pending = reason => ({ status: 'pending', amount: null, display: '待核价', reason });
  try {
    if (!productId || !Array.isArray(candidates) || !candidates.length) return pending('no-candidates');
    let own = candidates.filter(c => c && c.productId === productId && !c.archived);
    if (!own.length) return pending('no-candidates');
    own = healConfirmedProductCandidates(own, { productName, scopeStatus, scopeStatusByIntervalId });

    const auditDecisions = new Map();
    if (auditPricesByCandidateId instanceof Map) {
      for (const [id, dec] of auditPricesByCandidateId) auditDecisions.set(id, dec);
    }
    for (const plan of scopedPlans ?? []) {
      if (plan?.scope?.productId && plan.scope.productId !== productId) continue;
      for (const item of plan?.priceReview ?? []) {
        if (item?.id && !auditDecisions.has(item.id)) auditDecisions.set(item.id, item);
      }
    }

    const terminalCurrentIds = new Set();
    const supersededIds = new Set();
    for (const [id, dec] of auditDecisions) {
      if (dec?.kind === 'superseded') {
        supersededIds.add(id);
        for (const rep of dec.replacedBy ?? []) {
          if (auditDecisions.get(rep)?.kind === 'current') terminalCurrentIds.add(rep);
        }
      }
    }
    for (const id of supersededIds) terminalCurrentIds.delete(id);

    const hasAuditedCurrent = [...auditDecisions.values()].some(d => d?.kind === 'current');
    const anchorAmounts = new Set();
    const currentQuotes = [];
    for (const cand of own) {
      const comp = cand.details?.composition;
      if (comp?.subject?.kind === 'other' || comp?.subject?.kind === 'unknown') continue;
      const audit = auditDecisions.get(cand.id);
      const compKind = comp?.price?.kind;
      const hasCompEvidence = Array.isArray(comp?.price?.evidence) && comp.price.evidence.length > 0;

      let effectiveKind = null;
      let source = 'analysis';
      if (audit?.kind) {
        effectiveKind = audit.kind;
        source = scopedPlans?.length ? 'scoped-plan' : 'audit';
      } else if (compKind && hasCompEvidence) {
        effectiveKind = compKind;
        source = 'analysis';
      } else if (!hasAuditedCurrent && cand.origin === 'shared-scoped-live' && Array.isArray(cand.tags) && cand.tags.includes('价格机制')) {
        if (EXPLICIT_DEAL_IN_SCOPED_RE.test(cand.text) && !/还没想好|恢复正常价格/u.test(cand.text)) {
          effectiveKind = 'current';
          source = 'scoped-plan';
        }
      }

      if (effectiveKind === 'reference' || effectiveKind === 'superseded') {
        for (const a of extractAmountsFromClause(cand.text)) anchorAmounts.add(a.amount);
        continue;
      }
      if (effectiveKind !== 'current') continue;
      const amount = extractCurrentPriceAmount(cand.text);
      if (amount === null) continue;
      currentQuotes.push({
        candidateId: cand.id,
        startMs: Number(cand.startMs ?? 0),
        endMs: Number(cand.endMs ?? 0),
        cueEnd: Array.isArray(cand.cueRange) ? Number(cand.cueRange[1] ?? 0) : 0,
        text: String(cand.text ?? ''),
        amount,
        source,
        isTerminalAudit: terminalCurrentIds.has(cand.id),
        isStrongChange: STRONG_CHANGE_RE.test(cand.text) && !CHALLENGE_COMPARE_RE.test(cand.text),
        isChallengeCompare: CHALLENGE_COMPARE_RE.test(cand.text),
      });
    }

    if (!currentQuotes.length) return pending('no-current-price');
    const byLatest = (a, b) => b.startMs - a.startMs || b.cueEnd - a.cueEnd || b.endMs - a.endMs;

    // P1: Terminal replacements from formal 03 price audit
    const terminals = currentQuotes.filter(q => q.isTerminalAudit);
    if (terminals.length) {
      const uniqueAmounts = new Set(terminals.map(q => q.amount));
      if (uniqueAmounts.size === 1) {
        const picked = [...terminals].sort(byLatest)[0];
        return { status: 'priced', amount: picked.amount, display: formatFinalPrice(picked.amount), candidateId: picked.candidateId, startMs: picked.startMs, source: picked.source };
      }
    }

    // P2: Latest explicit price-drop / clearance quote (beats later re-mentions of old price)
    const strongChanges = currentQuotes.filter(q => q.isStrongChange).sort(byLatest);
    if (strongChanges.length) {
      const picked = strongChanges[0];
      return { status: 'priced', amount: picked.amount, display: formatFinalPrice(picked.amount), candidateId: picked.candidateId, startMs: picked.startMs, source: picked.source };
    }

    // P3: Latest non-challenge current quote
    const nonChallenge = currentQuotes.filter(q => !q.isChallengeCompare).sort(byLatest);
    const pool = nonChallenge.length ? nonChallenge : [...currentQuotes].sort(byLatest);
    const nonSupersededAnchor = pool.filter(q => !(q.isChallengeCompare && anchorAmounts.has(q.amount)));
    const picked = (nonSupersededAnchor[0] ?? pool[0]);
    return { status: 'priced', amount: picked.amount, display: formatFinalPrice(picked.amount), candidateId: picked.candidateId, startMs: picked.startMs, source: picked.source };
  } catch {
    return pending('fallback');
  }
}

async function readJsonSafe(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

/**
 * Compute final deal prices for every visible product in a project without altering persisted schemas.
 */
export async function computeProjectFinalPrices(root, analysis) {
  const result = Object.create(null);
  try {
    if (!analysis || !Array.isArray(analysis.products) || !Array.isArray(analysis.candidates)) return result;
    const candidatesByProduct = new Map();
    const publicIdToCandidate = new Map();
    for (const c of analysis.candidates) {
      if (!c?.productId) continue;
      const list = candidatesByProduct.get(c.productId) ?? [];
      list.push(c);
      candidatesByProduct.set(c.productId, list);
      if (Array.isArray(c.cueRange) && Number.isFinite(c.startMs) && Number.isFinite(c.endMs)) {
        const pubId = `cue-${sharedHash([c.cueRange, c.startMs, c.endMs, c.text]).slice(0, 24)}`;
        publicIdToCandidate.set(pubId, c);
      }
      publicIdToCandidate.set(c.id, c);
    }

    const auditByProduct = new Map();
    const journalsDir = join(root, '.film', 'ai-structure-plans');
    const jFiles = await readdir(journalsDir).catch(() => []);
    for (const file of jFiles) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const journal = await readJsonSafe(join(journalsDir, file));
      if (!journal || !Array.isArray(journal.rounds)) continue;
      for (const round of journal.rounds) {
        if (round?.status !== 'complete' || !Array.isArray(round?.result?.prices)) continue;
        for (const dec of round.result.prices) {
          const local = publicIdToCandidate.get(dec.id);
          if (!local?.productId) continue;
          const map = auditByProduct.get(local.productId) ?? new Map();
          const replacedBy = (dec.replacedBy ?? []).map(id => publicIdToCandidate.get(id)?.id).filter(Boolean);
          map.set(local.id, { ...dec, id: local.id, replacedBy });
          auditByProduct.set(local.productId, map);
        }
      }
    }

    const scopedPlansByProduct = new Map();
    const scopedDir = join(root, '.film', 'scoped-live-cache');
    const sFiles = await readdir(scopedDir).catch(() => []);
    for (const file of sFiles) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const rec = await readJsonSafe(join(scopedDir, file));
      const active = rec?.next ?? rec;
      const payload = active?.payload;
      if (!payload || !Array.isArray(payload.plans) || !Array.isArray(active.mapping)) continue;
      const portableToLocal = new Map(active.mapping);
      for (const plan of payload.plans) {
        const localPid = portableToLocal.get(plan.productId);
        if (!localPid) continue;
        const list = scopedPlansByProduct.get(localPid) ?? [];
        list.push({
          scope: { productId: localPid },
          priceReview: (plan.priceReview ?? []).map(item => ({
            ...item,
            id: portableToLocal.get(item.id) ?? item.id,
            replacedBy: (item.replacedBy ?? []).map(id => portableToLocal.get(id) ?? id),
          })),
        });
        scopedPlansByProduct.set(localPid, list);
      }
    }

    for (const p of analysis.products) {
      const allProductIntervals = [...(analysis.intervals ?? []), ...(analysis.scopes ?? [])].filter(i => i?.productId === p.id);
      const pIntervals = (analysis.intervals ?? []).filter(i => i.productId === p.id && !i.sharedLayoutHidden && !i.joinedScopeIds?.length);
      const scopeStatusByIntervalId = new Map(allProductIntervals.map(i => [i.id, i.scopeStatus ?? 'confirmed']));
      const scopeStatus = (!pIntervals.length || pIntervals.some(i => i.scopeStatus !== 'uncertain')) ? 'confirmed' : 'uncertain';
      result[p.id] = resolveProductFinalPrice({
        productId: p.id,
        candidates: candidatesByProduct.get(p.id) ?? [],
        auditPricesByCandidateId: auditByProduct.get(p.id) ?? null,
        scopedPlans: scopedPlansByProduct.get(p.id) ?? [],
        productName: p.name ?? '',
        scopeStatus,
        scopeStatusByIntervalId,
      });
    }
  } catch {
    return result;
  }
  return result;
}

/**
 * Audit active products to flag any item that has a verified deal price (or explicit current-price
 * candidates) yet produced 0 structure plans, preventing silent missed rescues in batch runs.
 */
export function findPricedZeroPlanProducts(analysis, finalPrices, plansByProductId) {
  const flagged = [];
  if (!analysis || !Array.isArray(analysis.products)) return flagged;
  const activeProductIds = new Set(
    (analysis.intervals ?? [])
      .filter(i => !i.sharedLayoutHidden && !i.joinedScopeIds?.length)
      .map(i => i.productId),
  );
  for (const p of analysis.products) {
    if (p.joinedInto || (activeProductIds.size > 0 && !activeProductIds.has(p.id))) continue;
    const planCount = plansByProductId instanceof Map
      ? (plansByProductId.get(p.id)?.length ?? 0)
      : (plansByProductId?.[p.id]?.length ?? 0);
    if (planCount > 0) continue;
    const fp = finalPrices?.[p.id];
    const allProductIntervals = [...(analysis.intervals ?? []), ...(analysis.scopes ?? [])].filter(i => i?.productId === p.id);
    const pIntervals = (analysis.intervals ?? []).filter(i => i.productId === p.id && !i.sharedLayoutHidden && !i.joinedScopeIds?.length);
    const scopeStatusByIntervalId = new Map(allProductIntervals.map(i => [i.id, i.scopeStatus ?? 'confirmed']));
    const scopeStatus = (!pIntervals.length || pIntervals.some(i => i.scopeStatus !== 'uncertain')) ? 'confirmed' : 'uncertain';
    const rawOwnCands = (analysis.candidates ?? []).filter(c => c.productId === p.id && !c.archived);
    const ownCands = healConfirmedProductCandidates(rawOwnCands, {
      productName: p.name ?? '',
      scopeStatus,
      scopeStatusByIntervalId,
    });
    const currentCands = ownCands.filter(c =>
      c.details?.composition?.price?.kind === 'current'
      && c.details?.composition?.subject?.kind !== 'other'
      && c.details?.composition?.subject?.kind !== 'unknown',
    );
    if (fp?.status === 'priced' || currentCands.length > 0) {
      flagged.push({
        productId: p.id,
        name: p.name,
        finalPrice: fp?.display ?? '待核价',
        currentPriceCandidateCount: currentCands.length,
      });
    }
  }
  return flagged;
}

const BLOCKER_SUMMARY_MAP = [
  ['AI_ISOLATED_MICRO_PATCH', '收尾逼单或补丁片段不足 1 秒且未与紧邻报价粘合'],
  ['AI_MISSING_CLOSING_PURCHASE', '缺少有效的收尾购买逼单话术'],
  ['AI_INTERLEAVED_TIME_JUMP', '部分卖点存在块间夹心横跳或同块倒序'],
  ['AI_ORDER_OFFSCREEN_SPEAKER', '部分主播口播被误判为场外助播导致有效素材不足'],
  ['AI_ORDER_VISUAL_REJECT', '候选片段画面审片未通过（低头/非主播）'],
  ['AI_PRICE_NOT_CURRENT', '报价核对未确认当前成交实价'],
  ['AI_PRICE_SUPERSEDED', '旧报价替代链路或成交价指向不明确'],
  ['AI_PRICE_ROLE_UNCONFIRMED', '参考价/拟改价与当前成交价角色待核实'],
  ['AI_ORDER_DURATION', '可用话术总时长未满足成片时长范围'],
  ['UNCONFIRMED_PRODUCT_SCOPE', '商品讲解范围或归属尚待确认'],
  ['PRIVATE_CANDIDATES', '本地话术与共享基线存在差异，需重新匹配'],
  ['AI_MISSING_NUMERIC_CURRENT_PRICE', '原价钩子后缺少带明确数字的今日成交实价'],
];

/**
 * Condense structure-plan validation issues and per-opening rejection states into
 * a human-readable blocker explanation plus structured retry feedback for rescue runs.
 */
export function summarizeZeroPlanBlockers(issues = [], coverage = null) {
  const codeSet = new Set();
  const messages = [];
  const retryFeedback = [];
  const seenFeedback = new Set();

  for (const issue of Array.isArray(issues) ? issues : []) {
    if (!issue) continue;
    if (typeof issue.code === 'string' && issue.code) codeSet.add(issue.code);
    if (typeof issue.message === 'string' && issue.message.trim()) {
      const key = `${issue.code ?? ''}:${issue.message}`;
      if (!seenFeedback.has(key) && retryFeedback.length < 6) {
        seenFeedback.add(key);
        retryFeedback.push({
          ...(issue.code ? { code: issue.code } : {}),
          ...(issue.openingId ? { openingId: issue.openingId } : {}),
          message: issue.message.trim(),
        });
      }
      if (messages.length < 3) messages.push(issue.message.trim());
    }
  }

  for (const item of Array.isArray(coverage?.perOpening) ? coverage.perOpening : []) {
    if (!item || item.distinctCount > 0) continue;
    if (item.status && item.status !== 'used' && typeof item.reason === 'string' && item.reason.trim()) {
      const key = `opening:${item.openingId ?? ''}:${item.reason}`;
      if (!seenFeedback.has(key) && retryFeedback.length < 6) {
        seenFeedback.add(key);
        retryFeedback.push({
          code: `OPENING_${String(item.status).toUpperCase()}`,
          ...(item.openingId ? { openingId: item.openingId } : {}),
          message: item.reason.trim(),
        });
      }
    }
  }

  const friendlyParts = [];
  for (const [code, label] of BLOCKER_SUMMARY_MAP) {
    if (codeSet.has(code) && !friendlyParts.includes(label)) friendlyParts.push(label);
  }
  let reason = friendlyParts.slice(0, 2).join('；');
  if (!reason && messages.length) reason = messages[0];
  if (!reason) reason = '已识别成交价但尚未生成合规方案，可点击一键补拼';
  return {
    reason,
    blockerCodes: [...codeSet],
    retryFeedback,
  };
}

/**
 * Compute per-product zero-plan audit status (`planCount`, `needsReview`, `reason`, `blockerCodes`)
 * across scoped-live-cache, ai-structure-plans journals, and whole-live-progress without altering schemas.
 */
export async function computeProjectPlanAudit(root, analysis, finalPrices) {
  const result = Object.create(null);
  try {
    if (!analysis || !Array.isArray(analysis.products) || !Array.isArray(analysis.candidates)) return result;
    const publicIdToProductId = new Map();
    const currentCountByProduct = new Map();
    for (const c of analysis.candidates) {
      if (!c?.productId || c.archived) continue;
      if (c.details?.composition?.price?.kind === 'current') {
        currentCountByProduct.set(c.productId, (currentCountByProduct.get(c.productId) ?? 0) + 1);
      }
      if (Array.isArray(c.cueRange) && Number.isFinite(c.startMs) && Number.isFinite(c.endMs)) {
        const pubId = `cue-${sharedHash([c.cueRange, c.startMs, c.endMs, c.text]).slice(0, 24)}`;
        publicIdToProductId.set(pubId, c.productId);
      }
      publicIdToProductId.set(c.id, c.productId);
    }

    const planIdsByProduct = new Map();
    const addPlanId = (pid, planId) => {
      if (!pid || !planId) return;
      let set = planIdsByProduct.get(pid);
      if (!set) { set = new Set(); planIdsByProduct.set(pid, set); }
      set.add(planId);
    };

    const scopedDir = join(root, '.film', 'scoped-live-cache');
    for (const file of await readdir(scopedDir).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const rec = await readJsonSafe(join(scopedDir, file));
      const active = rec?.next ?? rec;
      const payload = active?.payload;
      if (!payload || !Array.isArray(payload.plans) || !Array.isArray(active.mapping)) continue;
      const portableToLocal = new Map(active.mapping);
      for (const plan of payload.plans) {
        const localPid = portableToLocal.get(plan.productId);
        if (localPid && plan.id) addPlanId(localPid, plan.id);
      }
    }

    const issuesByProduct = new Map();
    const journalsDir = join(root, '.film', 'ai-structure-plans');
    for (const file of await readdir(journalsDir).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const journal = await readJsonSafe(join(journalsDir, file));
      if (!journal || !Array.isArray(journal.rounds)) continue;
      let pid = null;
      for (const round of journal.rounds) {
        for (const plan of round?.result?.plans ?? []) {
          const cid = plan?.clips?.[0]?.candidateId ?? plan?.clips?.[0]?.candidateIds?.[0];
          const found = publicIdToProductId.get(cid);
          if (found) { pid = found; addPlanId(found, plan.id); }
        }
        if (!pid) {
          for (const pr of round?.response?.prices ?? round?.result?.prices ?? []) {
            const found = publicIdToProductId.get(pr?.id);
            if (found) { pid = found; break; }
          }
        }
        if (!pid && typeof round?.request?.input === 'string') {
          try {
            const parsed = JSON.parse(round.request.input);
            for (const u of parsed?.units ?? []) {
              const found = publicIdToProductId.get(u?.id);
              if (found) { pid = found; break; }
            }
          } catch { /* ignore malformed input */ }
        }
      }
      if (pid) {
        const lastRound = journal.rounds.at(-1);
        const rIssues = [...(lastRound?.result?.issues ?? [])];
        if (typeof lastRound?.error === 'string' && lastRound.error.trim()) {
          rIssues.push({ code: 'AI_STRUCTURE_FAILED', message: lastRound.error.trim() });
        }
        if (rIssues.length) issuesByProduct.set(pid, rIssues);
      }
    }

    const progress = await readJsonSafe(join(root, '.film', 'whole-live-progress.json'));
    const activeProductIds = new Set(
      (analysis.intervals ?? [])
        .filter(i => !i.sharedLayoutHidden && !i.joinedScopeIds?.length)
        .map(i => i.productId),
    );

    for (const p of analysis.products) {
      if (p.joinedInto || p.sharedLayoutHidden) continue;
      if (activeProductIds.size > 0 && !activeProductIds.has(p.id)) continue;
      const planCount = planIdsByProduct.get(p.id)?.size ?? 0;
      const fp = finalPrices?.[p.id];
      const hasCurrentCand = (currentCountByProduct.get(p.id) ?? 0) > 0;
      const needsReview = planCount === 0 && (fp?.status === 'priced' || hasCurrentCand);
      const pProg = progress?.products?.[p.id];
      const pIssues = [...(issuesByProduct.get(p.id) ?? [])];
      if (pProg?.compose?.error && !pIssues.some(i => i.message === pProg.compose.error)) {
        pIssues.push({ code: 'AI_STRUCTURE_FAILED', message: pProg.compose.error });
      }
      if (needsReview) {
        const summary = summarizeZeroPlanBlockers(pIssues);
        result[p.id] = {
          planCount: 0,
          needsReview: true,
          reason: summary.reason,
          blockerCodes: summary.blockerCodes,
          autoRescued: Boolean(pProg?.compose?.autoRescue?.attempted),
        };
      } else {
        result[p.id] = { planCount, needsReview: false };
      }
    }
  } catch {
    return result;
  }
  return result;
}
