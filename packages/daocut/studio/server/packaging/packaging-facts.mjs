// @ts-check
/**
 * Zero-AI packaging fact extractor for 0.2.107.
 * Reuses resolveProductFinalPrice / extractCurrentPriceAmount / extractSpokenPrices without network or LLM calls.
 */
import { extractCurrentPriceAmount, formatFinalPrice, resolveProductFinalPrice } from '../product-final-price.mjs';
import { extractSpokenPrices } from '../spoken-price.mjs';

const MERGE_GAP_MS = 800;
const MEASURE_UNIT = '瓶|盒|袋|件|支|罐|斤|箱|份|套|包|组|桶|单|条|双|只|杯';
const ANCHOR_RE = /(?:原价|日常价|专柜价|吊牌价|市场价|官方价|指导价|平时|以前|之前|昨天|原定|外面卖|线下卖|正价|恢复(?:原价|正常)|也值|都值|本来要)/u;
const SUBSIDY_OR_COUPON_DELTA_RE = /(?:补贴|立减|直降|优惠|抵扣|再减|减)\s*\d+(?:\.\d+)?\s*(?:块钱?|元)?/u;
const UNIT_SUFFIX_RE = new RegExp(`(?:[/／每]|\\s+|块钱?|元)\\s*(?:([一1每])|([二两三四五六七八九十百\\d]+))?\\s*(${MEASURE_UNIT})`, 'u');
const UNIT_PREFIX_RE = new RegExp(`(?:([一1每])|([二两三四五六七八九十百\\d]+))\\s*(${MEASURE_UNIT})\\s*(?:(?:只要|到手|券后|破价|活动价|秒杀价|福利价|改[成到]|降[到成至]|清仓|仅需|现价|特价|今天|直接)\\s*)*(?:[¥￥]|\\d|[一二两三四五六七八九十])`, 'u');
const META_TAG_RE = /^(?:价格机制|福利机制|痛点引入|信任背书|催单逼单|开场|结尾|产品介绍|产品展示|材质工艺|对比测评|答疑|价格|报价|福利|赠品|核心卖点|使用场景|痛点|卖点|成分|功效|人群|场景|肤感)$/u;
const FILLER_PREFIX_RE = /^(?:(?:大家好|姐妹们|宝宝们|家人们|老铁们|同学们|今天给你们(?:带来|推荐)|今天带来|快看|你看|大家看|这款(?:是|真的)?|这个(?:是|真的)?|真的(?:是)?|非常|超级|特别|就是|强烈推荐|我们用的是|所以说)[，,：:\s]*)+/u;

const HIGHLIGHT_SLOTS = /** @type {const} */ ([
  { key: 'pain', matchRole: /pain|hook/, matchTag: /痛点|烦恼|干纹|粗糙|问题/, styleSlot: 'shock', sfx: null },
  { key: 'ingredient', matchRole: /ingredient|material|detail|selling/, matchTag: /成分|配方|材质|原料|植物|核心/, styleSlot: 'hot', sfx: 'pop' },
  { key: 'selling', matchRole: /selling|highlight|proof|benefit/, matchTag: /卖点|功效|效果|吸收|渗透|对比|体验/, styleSlot: 'shock', sfx: 'swish' },
  { key: 'spec', matchRole: /spec|selling|closing/, matchTag: /规格|容量|吸收|渗透|体验|质感|卖点/, styleSlot: 'reliable', sfx: null },
]);

/** @param {any} transcript */
function indexTranscript(transcript) {
  const list = Array.isArray(transcript)
    ? transcript
    : Array.isArray(transcript?.segments)
      ? transcript.segments
      : Array.isArray(transcript?.cues)
        ? transcript.cues
        : [];
  const cueIndices = Array.isArray(transcript?.cueIndices) ? transcript.cueIndices : null;
  /** @type {Map<number, { startMs: number, endMs: number, text: string }>} */
  const byIndex = new Map();
  for (let i = 0; i < list.length; i++) {
    const cue = list[i];
    if (!cue || !Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs)) continue;
    byIndex.set(cueIndices && Number.isInteger(cueIndices[i]) ? cueIndices[i] : i, cue);
  }
  return { byIndex, list };
}

/** @param {string} text @returns {string | null} */
function detectUnitPhrase(text) {
  const suf = UNIT_SUFFIX_RE.exec(text);
  if (suf) return suf[2] ? `${suf[2]}${suf[3]}` : suf[3];
  const pre = UNIT_PREFIX_RE.exec(text);
  if (pre) return pre[2] ? `${pre[2]}${pre[3]}` : pre[3];
  return null;
}

/**
 * Extract display price label only when spoken text states an active deal amount (never subsidy/anchor).
 * @param {string} text
 * @param {number | null} [expectedAmount]
 * @returns {{ amount: number, displayText: string, unit: string | null } | null}
 */
export function extractActiveSpokenPrice(text, expectedAmount = null) {
  const clean = String(text ?? '').trim();
  if (!clean) return null;
  const clauses = clean.split(/[，,。！!？?；;\n]+/u).map(s => s.trim()).filter(Boolean);
  for (let i = clauses.length - 1; i >= 0; i--) {
    const clause = clauses[i];
    if (ANCHOR_RE.test(clause) && !/(?:改成|改价|破价|只要|到手|现价|特价|券后)/u.test(clause)) continue;
    if (SUBSIDY_OR_COUPON_DELTA_RE.test(clause) && !/(?:补贴后|券后|到手|只要|改成|现价)/u.test(clause)) continue;
    const amt = extractCurrentPriceAmount(clause);
    if (amt == null || !Number.isFinite(amt)) continue;
    if (expectedAmount !== null && Math.abs(amt - expectedAmount) > 0.01) continue;
    const unit = detectUnitPhrase(clause);
    const base = formatFinalPrice(amt);
    return { amount: amt, unit, displayText: unit ? `${base}/${unit}` : base };
  }
  if (expectedAmount !== null) {
    const fallbackHits = extractSpokenPrices(clean);
    if (fallbackHits.some(h => Math.abs(h.amount - expectedAmount) <= 0.01)) {
      const unit = detectUnitPhrase(clean);
      const base = formatFinalPrice(expectedAmount);
      return { amount: expectedAmount, unit, displayText: unit ? `${base}/${unit}` : base };
    }
  }
  return null;
}

/** @param {string} raw @param {number} [maxLen] */
function cleanShortPhrase(raw, maxLen = 12) {
  const compact = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(FILLER_PREFIX_RE, '')
    .replace(/^[，,、。！!？?：:\s]+|[，,、。！!？?：:\s]+$/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!compact) return null;
  return compact.length <= maxLen ? compact : compact.slice(0, maxLen).trim();
}

/** @param {any} clip @param {Map<string, any>} candById */
function resolveClipCands(clip, candById) {
  const ids = [
    ...(typeof clip?.candidateId === 'string' ? [clip.candidateId] : []),
    ...(Array.isArray(clip?.candidateIds) ? clip.candidateIds : []),
  ];
  return ids.map(id => candById.get(id)).filter(Boolean);
}

/** @param {{ clip: any, cands: any[], cueIndex: ReturnType<typeof indexTranscript>, expectedAmount: number | null, revEntries: any[] }} args */
function resolveClipPriceSpans({ clip, cands, cueIndex, expectedAmount, revEntries }) {
  const indices = new Set();
  for (const rev of revEntries) {
    for (const idx of rev.evidence ?? []) if (Number.isInteger(idx)) indices.add(idx);
  }
  if (!indices.size) {
    for (const c of cands) {
      const p = c?.composition?.price ?? c?.details?.composition?.price;
      if (p?.kind === 'current' && Array.isArray(p.evidence)) {
        const base = Array.isArray(c.cueRange) && Number.isInteger(c.cueRange[0]) ? c.cueRange[0] : 0;
        for (const off of p.evidence) if (Number.isInteger(off)) indices.add(base + off);
      }
    }
  }
  const cues = indices.size
    ? [...indices].map(i => cueIndex.byIndex.get(i)).filter(Boolean)
    : cueIndex.list.filter((/** @type {any} */ c) => c.endMs > clip.startMs && c.startMs < clip.endMs);
  const bounded = cues
    .map((/** @type {any} */ c) => ({ startMs: Math.max(clip.startMs, c.startMs), endMs: Math.min(clip.endMs, c.endMs), text: String(c.text ?? '') }))
    .filter((/** @type {any} */ c) => c.endMs > c.startMs)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.startMs - b.startMs);

  /** @type {{ startMs: number, endMs: number, displayText: string, amount: number, sourceId: string | null, assetPath: string | null }[]} */
  const spans = [];
  for (let i = 0; i < bounded.length; i++) {
    const cur = bounded[i];
    let hit = extractActiveSpokenPrice(cur.text, expectedAmount);
    let endMs = cur.endMs;
    if (!hit && i + 1 < bounded.length && bounded[i + 1].startMs - cur.endMs <= MERGE_GAP_MS) {
      const merged = extractActiveSpokenPrice(`${cur.text} ${bounded[i + 1].text}`, expectedAmount);
      if (merged) { hit = merged; endMs = bounded[i + 1].endMs; i += 1; }
    }
    if (hit) {
      spans.push({
        startMs: cur.startMs, endMs, displayText: hit.displayText, amount: hit.amount,
        sourceId: clip.sourceId ?? null, assetPath: clip.assetPath ?? null,
      });
    }
  }
  if (!spans.length && clip.text) {
    const fallback = extractActiveSpokenPrice(clip.text, expectedAmount);
    if (fallback) {
      spans.push({
        startMs: clip.startMs, endMs: clip.endMs, displayText: fallback.displayText, amount: fallback.amount,
        sourceId: clip.sourceId ?? null, assetPath: clip.assetPath ?? null,
      });
    }
  }
  return spans;
}

/** @param {any[]} clips @param {Map<string, any>} candById @param {ReturnType<typeof indexTranscript>} cueIndex */
function extractHighlights(clips, candById, cueIndex) {
  /** @type {{ id: string, category: string, styleSlot: 'shock' | 'hot' | 'reliable', sfx: 'pop' | 'swish' | null, text: string, startMs: number, endMs: number, sourceId: string | null, assetPath: string | null }[]} */
  const highlights = [];
  const usedClipIndices = new Set();
  for (const slot of HIGHLIGHT_SLOTS) {
    if (highlights.length >= 4) break;
    for (let ci = 0; ci < clips.length; ci++) {
      if (usedClipIndices.has(ci)) continue;
      const clip = clips[ci];
      if (!clip || !(clip.endMs > clip.startMs)) continue;
      const roles = Array.isArray(clip.roles) ? clip.roles : [];
      if (roles.includes('price') && !roles.some((/** @type {any} */ r) => slot.matchRole.test(String(r)))) continue;
      const cands = resolveClipCands(clip, candById);
      const tags = cands.flatMap(c => Array.isArray(c.tags) ? c.tags : []);
      const explicitPhrase = typeof clip.highlightText === 'string'
        ? clip.highlightText
        : cands.map(c => c?.details?.highlight ?? c?.details?.sellingPoint).find(v => typeof v === 'string' && v.trim());
      const roleHit = roles.some((/** @type {any} */ r) => slot.matchRole.test(String(r)));
      const tagHit = Boolean(explicitPhrase) && tags.some((/** @type {any} */ t) => slot.matchTag.test(String(t)));
      const matchesRole = roleHit || tagHit || (slot.key === 'pain' && ci === 0 && Boolean(explicitPhrase));
      if (!matchesRole) continue;
      const cueRange = cands[0]?.cueRange;
      const scopedCues = Array.isArray(cueRange) && cueRange.length === 2
        ? Array.from({ length: Math.max(0, cueRange[1] - cueRange[0] + 1) }, (_, idx) => cueIndex.byIndex.get(cueRange[0] + idx)).filter(Boolean)
        : cueIndex.list.filter((/** @type {any} */ c) => c.endMs > clip.startMs && c.startMs < clip.endMs);
      const cueHit = scopedCues.find((/** @type {any} */ c) => !explicitPhrase || String(c.text ?? '').includes(explicitPhrase)) ?? scopedCues[0];
      const text = cleanShortPhrase(explicitPhrase ?? cueHit?.text ?? clip.text, 9);
      if (!text || text.length < 2) continue;
      usedClipIndices.add(ci);
      highlights.push({
        id: `hl-${highlights.length + 1}`,
        category: slot.key,
        styleSlot: slot.styleSlot,
        sfx: slot.sfx,
        text,
        startMs: cueHit ? Math.max(clip.startMs, cueHit.startMs) : clip.startMs,
        endMs: cueHit ? Math.min(clip.endMs, cueHit.endMs) : clip.endMs,
        sourceId: clip.sourceId ?? null,
        assetPath: clip.assetPath ?? null,
      });
      break;
    }
  }
  return highlights;
}

/** Strip standalone subsidy/coupon-delta clauses from candidate copies before invoking final-price resolver. @param {any[]} candidates */
function sanitizeCandidatesForPriceResolution(candidates) {
  return candidates.map((c) => {
    if (!c || typeof c.text !== 'string') return c;
    const cleanedClauses = String(c.text)
      .split(/([，,。！!？?；;\n]+)/u)
      .filter((/** @type {string} */ part, /** @type {number} */ idx) => {
        if (idx % 2 === 1) return true;
        const t = part.trim();
        if (!t) return false;
        return !(SUBSIDY_OR_COUPON_DELTA_RE.test(t) && !/(?:补贴后|券后|到手|只要|改成|现价)/u.test(t));
      })
      .join('')
      .replace(/^[，,。！!？?；;\s]+|[，,。！!？?；;\s]+$/gu, '');
    return cleanedClauses && cleanedClauses !== c.text ? { ...c, text: cleanedClauses } : c;
  });
}

/**
 * Extract zero-AI packaging facts (verified price events, highlight fancy texts, cover copy, warnings).
 * @param {{ plan?: any, analysis?: any, transcript?: any, finalPrice?: any, productName?: string }} [input]
 */
export function extractPackagingFacts(input = {}) {
  const plan = input.plan ?? {};
  const analysis = input.analysis ?? null;
  const cueIndex = indexTranscript(input.transcript);
  const clips = Array.isArray(plan.clips) ? plan.clips : Array.isArray(plan.blocks) ? plan.blocks : [];
  const candidates = Array.isArray(analysis?.candidates) ? analysis.candidates : [];
  const candById = new Map(candidates.filter((/** @type {any} */ c) => typeof c?.id === 'string').map((/** @type {any} */ c) => [c.id, c]));

  const productId = typeof plan?.scope?.productId === 'string' ? plan.scope.productId : null;
  const productObj = productId && Array.isArray(analysis?.products)
    ? analysis.products.find((/** @type {any} */ p) => p?.id === productId)
    : null;
  const resolvedName = cleanShortPhrase(input.productName ?? plan.coverTitle ?? productObj?.name ?? plan.productName ?? plan.title, 20) || '好物推荐';

  const finalPrice = input.finalPrice ?? (/** @type {(...args: any[]) => any} */ (resolveProductFinalPrice))({
    productId: productId ?? undefined,
    candidates: sanitizeCandidatesForPriceResolution(candidates),
    scopedPlans: productId ? [plan] : [],
    productName: resolvedName,
  });
  const verifiedAmount = finalPrice?.status === 'priced' && Number.isFinite(finalPrice.amount) ? finalPrice.amount : null;

  const reviews = Array.isArray(plan.priceReview) ? plan.priceReview : [];
  const reviewedIds = new Set(reviews.map((/** @type {any} */ r) => r?.id ?? r?.candidateId).filter(Boolean));
  const currentById = new Map();
  for (const r of reviews) {
    const id = r?.id ?? r?.candidateId;
    if (id && r.kind === 'current') currentById.set(id, [...(currentById.get(id) ?? []), r]);
  }

  /** @type {{ id: string, startMs: number, endMs: number, displayText: string, amount: number, sourceId: string | null, assetPath: string | null, verified: boolean }[]} */
  const priceEvents = [];
  /** @type {{ code: string, message: string }[]} */
  const warnings = [];
  let sawExplicitPriceSignal = false;

  for (const clip of clips) {
    if (!clip || !(clip.endMs > clip.startMs)) continue;
    const cands = resolveClipCands(clip, candById);
    const ids = cands.map(c => c.id);
    const hasRev = ids.some(id => reviewedIds.has(id));
    const revEntries = ids.flatMap(id => currentById.get(id) ?? []);
    const hasCurrentComp = cands.some(c => (c?.composition?.price ?? c?.details?.composition?.price)?.kind === 'current');
    const isPriceRole = Array.isArray(clip.roles) && clip.roles.includes('price');
    if (isPriceRole || revEntries.length || hasCurrentComp) sawExplicitPriceSignal = true;
    if (hasRev && !revEntries.length) continue;
    if (!hasRev && !hasCurrentComp && !isPriceRole) continue;
    for (const span of resolveClipPriceSpans({ clip, cands, cueIndex, expectedAmount: verifiedAmount, revEntries })) {
      priceEvents.push({ id: `price-${priceEvents.length + 1}`, ...span, verified: verifiedAmount !== null });
    }
  }

  if (sawExplicitPriceSignal && !priceEvents.length) {
    warnings.push({ code: 'PRICE_EVENT_MISSING_REVIEW', message: '检测到明确报价线索但未定位到可用落点，请人工复核' });
  }
  if (verifiedAmount === null && priceEvents.length === 0 && finalPrice?.status === 'pending') {
    warnings.push({ code: 'PRICE_PENDING', message: '商品尚未完成核价，正文及封面不展示价格标签' });
  }

  const highlightEvents = extractHighlights(clips, candById, cueIndex);
  const allPlanCands = clips.flatMap((/** @type {any} */ cl) => resolveClipCands(cl, candById));
  const nonMetaTag = allPlanCands.flatMap((/** @type {any} */ c) => Array.isArray(c.tags) ? c.tags : [])
    .map((/** @type {unknown} */ t) => String(t ?? '').replace(/^#/, '').trim())
    .find((/** @type {string} */ t) => t && !META_TAG_RE.test(t));
  const coverSubtitle = cleanShortPhrase(
    plan.coverSubtitle
    ?? allPlanCands.map((/** @type {any} */ c) => c?.details?.sellingPoint ?? c?.details?.hook).find(Boolean)
    ?? nonMetaTag
    ?? [...highlightEvents].sort((a, b) => a.text.length - b.text.length).find(h => h.text.length >= 4 && h.text.length <= 6)?.text
    ?? highlightEvents[0]?.text,
    10,
  ) ?? '直播精选';
  const coverPriceText = verifiedAmount !== null && priceEvents.length > 0
    ? (() => {
        const raw = priceEvents[0].displayText.replace(/^¥/, '');
        if (raw.includes('/')) {
          const [amtPart, unitPart] = raw.split('/');
          return `【${amtPart}元/${unitPart}】`;
        }
        return `【${raw}元】`;
      })()
    : null;

  return {
    productName: resolvedName,
    finalPrice,
    priceEvents,
    highlightEvents,
    cover: {
      title: resolvedName,
      subtitle: coverSubtitle,
      priceTag: coverPriceText,
    },
    warnings,
  };
}
