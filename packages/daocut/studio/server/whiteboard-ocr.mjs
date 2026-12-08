// @ts-check
/**
 * On-demand whiteboard & CTA OCR analyzer using DeepSeek-V4.1-Flash (`deepseek-flash`).
 * - Strictly triggered by whiteboard/countdown/price-reveal cues (0 triggers = 0 FFmpeg / 0 VLM calls).
 * - Extracts 4 frames per trigger (-0.5s, +0.5s, +0.6s after end, +2.0s after end), stitches up to 6 rows/sheet,
 *   caches under `<root>/.film/whiteboard-ocr/`, and fails open cleanly on media/VLM unavailability.
 * - Never promotes unpriced `tease_whiteboard_offscreen` events into confirmed final numeric price.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.mjs';
import { productSourcePath } from './product-transcription.mjs';
import { hasExplicitPriceSignal } from './speech-granularity.mjs';
import {
  buildLabeledCollageRgb,
  encodeContactSheetJpeg,
  extractRgbFrame,
} from './lightweight-visual-tags.mjs';

export const WHITEBOARD_OCR_VERSION = 'whiteboard-ocr-v1';
export const WB_STRONG_TRIGGER_RE = /(?:举牌|拿牌|看牌|看黑板|看白板|黑板|白板|小黑板|小白板|手牌|举着牌|三.*二.*一|3.*2.*1|破价|改价|截屏|看这啥价|看啥价)/u;
export const WB_MEDIUM_TRIGGER_RE = /(?:上链接看|进链接看|看价格|看惊喜|直接上链接|看小黄车|看左下角|看清没|(?:给你看|看这里).{0,8}(?:价格|价钱|多少钱|活动价|优惠|立减|到手|福利|数字|黑板|白板|牌板|手牌|几号|号链接|链接)|写(?:着|的是).{0,6}(?:[\d零一二三四五六七八九十两百千万]|元|块|折|价)|(?:举|拿|小|白|黑).{0,2}牌子)/u;
export const WB_TRIGGER_RE = new RegExp(`${WB_STRONG_TRIGGER_RE.source}|${WB_MEDIUM_TRIGGER_RE.source}`, 'u');
const WB_PAUSE_FALLBACK_RE = /(?:上链接|进链接|小黄车|几号链接|号链接|看价格|看惊喜|看[这那]?啥价)/u;
export const WB_ACTION_TYPES = Object.freeze([
  'explicit_whiteboard_price',
  'tease_whiteboard_offscreen',
  'link_push_cta',
  'countdown_cta',
  'none',
]);
const WB_ACTION_TYPE_SET = new Set(WB_ACTION_TYPES);

const sha256 = (/** @type {unknown} */ value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

const VLM_WHITEBOARD_SYSTEM_PROMPT = `你是电商直播切片【白板报价与举牌口令 OCR 审核员】。
输入拼图按行排布：每一行（#1、#2...）包含同一个时间窗口的 4 帧画面（F1=-0.5s、F2=+0.5s、F3=尾+0.6s、F4=尾+2.0s）。
输入 JSON 的 items 数组给出每行对应的台词文本与时间。

请严格识别画面中真实可见的白板/黑板/举牌文字与金额，返回严格 JSON：
{"results":[{"row":1,"hasWhiteboard":true,"whiteboardText":"原文","whiteboardPrice":399,"actionType":"explicit_whiteboard_price","usableAsPriceOrCtaClip":true,"visualNote":"简短客观依据"}]}

actionType 仅允许以下 5 个枚举之一：
1. explicit_whiteboard_price：画面白板/黑板/牌子上清晰写出可确认的当前成交价格数字（whiteboardPrice 为正数）。
2. tease_whiteboard_offscreen：主播提起白板/牌子但牌子背对镜头、被遮挡、或仅在引流预告且画面看不到明确数字（whiteboardPrice 必须为 null）。
3. link_push_cta：手势引导点击小黄车/明确号数链接促单（非空镜且非无关助播独自发呆）。
4. countdown_cta：主讲主播配合手势/镜头正脸进行 3-2-1 倒计时上链接。
5. none：无白板/非报价/无关或无效画面（usableAsPriceOrCtaClip 为 false）。`;

/**
 * Find deduplicated whiteboard / CTA trigger windows inside lecture cues.
 * Returns `[]` immediately when no trigger matches (guarantees 0 VLM calls).
 * @param {Array<{ startMs?: number, endMs?: number, text?: string }>} [cues]
 * @param {{ scope?: { startMs?: number, endMs?: number } | null, minSpacingMs?: number, maxTriggers?: number }} [options]
 */
export function findWhiteboardOcrTriggers(cues = [], {
  scope = null,
  minSpacingMs = 4000,
  maxTriggers = 12,
} = {}) {
  if (!Array.isArray(cues) || !cues.length || maxTriggers <= 0) return [];
  const rawScopeStart = scope?.startMs;
  const rawScopeEnd = scope?.endMs;
  const scopeStart = typeof rawScopeStart === 'number' && Number.isFinite(rawScopeStart) ? rawScopeStart : -Infinity;
  const scopeEnd = typeof rawScopeEnd === 'number' && Number.isFinite(rawScopeEnd) ? rawScopeEnd : Infinity;

  const inScope = cues
    .filter((c) => typeof c?.startMs === 'number' && Number.isFinite(c.startMs) && typeof c?.endMs === 'number' && Number.isFinite(c.endMs) && c.endMs > scopeStart && c.startMs < scopeEnd)
    .sort((a, b) => Number(a.startMs) - Number(b.startMs));

  /** @type {Array<{ cueIndex: number, startMs: number, endMs: number, text: string, gapAfterMs: number, reason: string, priority: number }>} */
  const rawTriggers = [];
  for (let i = 0; i < inScope.length; i++) {
    const cue = inScope[i];
    const startMs = Math.max(scopeStart, Number(cue.startMs));
    const endMs = Math.min(scopeEnd, Number(cue.endMs));
    const text = String(cue.text ?? '').trim();
    if (!text) continue;
    const next = inScope[i + 1];
    const gapAfterMs = next ? Math.max(0, Number(next.startMs) - Number(cue.endMs)) : 0;
    const matchedStrong = WB_STRONG_TRIGGER_RE.test(text);
    const matchedMedium = !matchedStrong && WB_MEDIUM_TRIGGER_RE.test(text);
    const matchedPauseCta = !matchedStrong && !matchedMedium && gapAfterMs >= 2200 && WB_PAUSE_FALLBACK_RE.test(text);
    if (!matchedStrong && !matchedMedium && !matchedPauseCta) continue;
    const priority = matchedStrong ? 3 : matchedMedium ? 2 : 1;
    rawTriggers.push({
      cueIndex: i,
      startMs: Math.round(startMs),
      endMs: Math.round(endMs),
      text,
      gapAfterMs: Math.round(gapAfterMs),
      reason: matchedStrong || matchedMedium ? 'keyword' : 'pause_cta',
      priority,
    });
  }

  /** @type {typeof rawTriggers} */
  const deduped = [];
  for (const item of rawTriggers) {
    const prev = deduped.at(-1);
    if (prev && item.startMs - prev.startMs < minSpacingMs) {
      if (item.priority > prev.priority) deduped[deduped.length - 1] = item;
      continue;
    }
    deduped.push(item);
  }
  const ranked = deduped
    .slice()
    .sort((a, b) => b.priority - a.priority || a.startMs - b.startMs)
    .slice(0, maxTriggers)
    .sort((a, b) => a.startMs - b.startMs);
  return ranked.map(({ priority: _priority, ...rest }) => rest);
}

/**
 * Parse and validate one VLM whiteboard OCR result row.
 * Ensures unpriced `tease_whiteboard_offscreen` never fabricates a numeric price.
 * @param {any} entry
 * @param {{ startMs: number, endMs: number, text: string, reason?: string }} trigger
 */
function normalizeWhiteboardEvent(entry, trigger) {
  const actionType = WB_ACTION_TYPE_SET.has(entry?.actionType) ? entry.actionType : 'none';
  const rawPrice = Number(entry?.whiteboardPrice);
  const validPrice = Number.isFinite(rawPrice) && rawPrice > 0 && rawPrice < 100_000
    ? Math.round(rawPrice * 100) / 100
    : null;
  const whiteboardPrice = actionType === 'tease_whiteboard_offscreen' || actionType === 'none'
    ? null
    : validPrice;
  const usable = Boolean(
    entry?.usableAsPriceOrCtaClip === true
    && actionType !== 'none'
    && (actionType !== 'explicit_whiteboard_price' || whiteboardPrice !== null),
  );
  return {
    startMs: trigger.startMs,
    endMs: trigger.endMs,
    triggerText: trigger.text,
    hasWhiteboard: Boolean(entry?.hasWhiteboard),
    whiteboardText: typeof entry?.whiteboardText === 'string' ? entry.whiteboardText.trim() : '',
    whiteboardPrice,
    actionType,
    teaseOnly: actionType === 'tease_whiteboard_offscreen',
    usableAsPriceOrCtaClip: usable,
    visualNote: typeof entry?.visualNote === 'string' ? entry.visualNote.trim() : '',
  };
}

/**
 * Map usable whiteboard/CTA events onto overlapping candidate segments.
 * Each usable event binds exclusively to the single best matching candidate (requiring positive temporal overlap
 * or event center within +-400ms of the candidate span) so neighbor lines never steal a whiteboard price.
 * @param {Array<{ id: string, startMs: number, endMs: number }>} candidates
 * @param {Array<ReturnType<typeof normalizeWhiteboardEvent>>} events
 */
export function mapWhiteboardEventsToCandidates(candidates = [], events = []) {
  /** @type {Record<string, ReturnType<typeof normalizeWhiteboardEvent>>} */
  const byCandidateId = {};
  const usable = events.filter((ev) => ev && ev.usableAsPriceOrCtaClip === true);
  if (!usable.length || !Array.isArray(candidates) || !candidates.length) return byCandidateId;
  const rank = (/** @type {any} */ ev) => (ev.actionType === 'explicit_whiteboard_price' ? 4
    : ev.actionType === 'countdown_cta' ? 3
    : ev.actionType === 'link_push_cta' ? 2
    : ev.actionType === 'tease_whiteboard_offscreen' ? 1 : 0);

  /** @type {Map<any, { candId: string, overlapMs: number, distMs: number }>} */
  const ownerOfEvent = new Map();
  for (const ev of usable) {
    const evCenter = (ev.startMs + ev.endMs) / 2;
    let bestMatch = null;
    for (const cand of candidates) {
      if (!cand?.id || !Number.isFinite(cand.startMs) || !Number.isFinite(cand.endMs)) continue;
      const overlapMs = Math.max(0, Math.min(cand.endMs, ev.endMs) - Math.max(cand.startMs, ev.startMs));
      const centerInCand = evCenter >= cand.startMs - 400 && evCenter <= cand.endMs + 400;
      if (overlapMs <= 0 && !centerInCand) continue;
      const candCenter = (cand.startMs + cand.endMs) / 2;
      const distMs = Math.abs(evCenter - candCenter);
      if (!bestMatch || overlapMs > bestMatch.overlapMs || (overlapMs === bestMatch.overlapMs && distMs < bestMatch.distMs)) {
        bestMatch = { candId: cand.id, overlapMs, distMs };
      }
    }
    if (bestMatch) ownerOfEvent.set(ev, bestMatch);
  }

  for (const [ev, owner] of ownerOfEvent.entries()) {
    const existing = byCandidateId[owner.candId];
    if (!existing || rank(ev) > rank(existing)) {
      byCandidateId[owner.candId] = ev;
    }
  }
  return byCandidateId;
}

/**
 * Attach verified whiteboard/CTA events onto an existing `lightVisualTags` map.
 * Never overwrites or lifts an existing visual hard-reject (`empty_shot` / `head_down_reject` / `non_host_or_offscreen`).
 * @param {Record<string, any> | null | undefined} lightVisualTags
 * @param {{ byCandidateId?: Record<string, any> } | null | undefined} whiteboardResult
 * @returns {Record<string, any>}
 */
export function attachWhiteboardEventsToVisualTags(lightVisualTags, whiteboardResult) {
  const tags = lightVisualTags && typeof lightVisualTags === 'object' ? { ...lightVisualTags } : {};
  const byId = whiteboardResult?.byCandidateId;
  if (!byId || typeof byId !== 'object') return tags;
  for (const [candId, event] of Object.entries(byId)) {
    if (!event || event.usableAsPriceOrCtaClip !== true) continue;
    const existing = tags[candId] ?? {};
    tags[candId] = {
      ...existing,
      whiteboardEvent: event,
    };
  }
  return tags;
}

const WB_GAP_PRICE_NEXT_RE = /[\d零一二三四五六七八九十两百千万]|元|块|折|上链接|上车|去拍|直接拍/u;
const WB_GAP_CTA_RE = /(?:上链接|进链接|上车|去拍|直接拍|拍一单|买它|抢它)/u;
const joinCueText = (/** @type {Array<{ text?: string }>} */ lines) =>
  lines.reduce((text, line) => {
    const part = String(line?.text ?? '');
    return text + (/[A-Za-z]$/.test(text) && /^[A-Za-z]/.test(part) ? ' ' : '') + part;
  }, '');

/**
 * Retry a transient async operation with bounded delays while honoring AbortSignal.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ delaysMs?: number[], signal?: AbortSignal }} [options]
 * @returns {Promise<T>}
 */
async function withTransientRetry(fn, { delaysMs = [], signal } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    if (signal?.aborted) throw lastError ?? new Error('Aborted');
    try {
      const value = await fn();
      if (signal?.aborted) throw new Error('Aborted');
      return value;
    } catch (error) {
      lastError = error;
      if (signal?.aborted || attempt >= delaysMs.length) break;
      const delayMs = delaysMs[attempt];
      if (delayMs > 0) {
        await new Promise((resolve) => {
          const onAbort = () => {
            clearTimeout(timer);
            resolve(undefined);
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve(undefined);
          }, delayMs);
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
    }
  }
  throw lastError;
}

/**
 * Synthesize missing whole-cue current-price candidates when verified `explicit_whiteboard_price` events
 * fall in an omitted raw gap not covered by any existing candidate. Never mutates `candidates`.
 * @param {Array<any>} candidates
 * @param {{ events?: Array<any>, byCandidateId?: Record<string, any> } | null | undefined} whiteboardResult
 * @param {{
 *   cues?: Array<{ startMs: number, endMs: number, text?: string, speaker?: string | number }>,
 *   cueIndices?: number[],
 *   sourceId?: string,
 *   productId?: string,
 *   intervalId?: string,
 *   scope?: { startMs?: number, endMs?: number } | null,
 *   version?: string,
 * }} [options]
 * @returns {{ synthesized: Array<any>, byCandidateIdAdditions: Record<string, any> }}
 */
export function synthesizeWhiteboardGapCandidates(candidates = [], whiteboardResult = null, {
  cues = [],
  cueIndices = [],
  sourceId = '',
  productId = '',
  intervalId = '',
  scope = null,
  version = 'text-structure-v2',
} = {}) {
  if (!Array.isArray(cues) || !cues.length || !Array.isArray(cueIndices) || cueIndices.length !== cues.length) {
    return { synthesized: [], byCandidateIdAdditions: {} };
  }
  const events = Array.isArray(whiteboardResult?.events) ? whiteboardResult.events : [];
  if (!events.length) {
    return { synthesized: [], byCandidateIdAdditions: {} };
  }
  const boundEvents = new Set(Object.values(whiteboardResult?.byCandidateId ?? {}));
  const rawScopeStart = scope?.startMs;
  const rawScopeEnd = scope?.endMs;
  const scopeStart = typeof rawScopeStart === 'number' && Number.isFinite(rawScopeStart) ? rawScopeStart : -Infinity;
  const scopeEnd = typeof rawScopeEnd === 'number' && Number.isFinite(rawScopeEnd) ? rawScopeEnd : Infinity;
  /** @type {Array<{ startMs: number, endMs: number }>} */
  const occupied = (Array.isArray(candidates) ? candidates : [])
    .filter((c) => Number.isFinite(c?.startMs) && Number.isFinite(c?.endMs))
    .map((c) => ({ startMs: Number(c.startMs), endMs: Number(c.endMs) }));
  const overlapsOccupied = (/** @type {number} */ s, /** @type {number} */ e) =>
    occupied.some((span) => Math.min(span.endMs, e) > Math.max(span.startMs, s));

  /** @type {Array<any>} */
  const synthesized = [];
  /** @type {Record<string, any>} */
  const byCandidateIdAdditions = {};

  for (const ev of events) {
    if (!ev || boundEvents.has(ev)) continue;
    const price = Number(ev.whiteboardPrice);
    if (ev.actionType !== 'explicit_whiteboard_price' || ev.usableAsPriceOrCtaClip !== true || ev.teaseOnly === true || !Number.isFinite(price) || price <= 0) {
      continue;
    }
    const idx = cues.findIndex((c) => Number.isFinite(c?.startMs) && Math.abs(Number(c.startMs) - Number(ev.startMs)) <= 50);
    if (idx < 0) continue;
    const firstCue = cues[idx];
    if (!Number.isFinite(firstCue?.startMs) || !Number.isFinite(firstCue?.endMs) || firstCue.endMs <= firstCue.startMs) continue;
    if (overlapsOccupied(firstCue.startMs, firstCue.endMs)) continue;

    let lastIdx = idx;
    const nextCue = cues[idx + 1];
    if (nextCue && Number.isFinite(nextCue.startMs) && Number.isFinite(nextCue.endMs) && nextCue.endMs > nextCue.startMs) {
      const gapMs = nextCue.startMs - firstCue.endMs;
      const mergedDurMs = nextCue.endMs - firstCue.startMs;
      const nextText = String(nextCue.text ?? '');
      if (gapMs >= -50 && gapMs <= 800 && mergedDurMs <= 4000
        && nextCue.endMs <= scopeEnd
        && !overlapsOccupied(firstCue.startMs, nextCue.endMs)
        && (hasExplicitPriceSignal(nextText) || WB_GAP_PRICE_NEXT_RE.test(nextText))) {
        lastIdx = idx + 1;
      }
    }

    const spanLines = cues.slice(idx, lastIdx + 1);
    const startMs = Math.min(...spanLines.map((c) => Number(c.startMs)));
    const endMs = Math.max(...spanLines.map((c) => Number(c.endMs)));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < scopeStart || endMs > scopeEnd || endMs <= startMs) continue;
    const firstGlobal = cueIndices[idx];
    const lastGlobal = cueIndices[lastIdx];
    if (!Number.isInteger(firstGlobal) || !Number.isInteger(lastGlobal) || firstGlobal > lastGlobal) continue;

    const text = joinCueText(spanLines);
    if (!text) continue;
    const localEv = spanLines.map((_, offset) => offset);
    const hasCta = WB_GAP_CTA_RE.test(text);
    const id = `wb-${sha256([sourceId, productId, intervalId, firstGlobal, lastGlobal, price]).slice(0, 24)}`;
    const cand = {
      id,
      sourceId,
      productId,
      intervalId,
      startMs,
      endMs,
      text,
      tags: hasCta ? ['价格机制', '行动指令'] : ['价格机制'],
      origin: 'ai-text',
      version: version || 'text-structure-v2',
      details: {
        subtypes: [],
        reason: '白板识别补齐漏提报价片段',
        evidence: ['ASR', 'whiteboard_ocr'],
        context: '',
        repetition: '',
        review: [],
        composition: {
          contract: 'complete-speech-v1',
          status: 'confirmed',
          roles: hasCta ? ['price', 'purchase'] : ['price'],
          subject: { kind: 'self', evidence: localEv },
          price: { kind: 'current', evidence: localEv },
          coreIds: [],
          emotionHook: false,
          speaker: String(firstCue.speaker ?? '1'),
          speakerRole: 'host',
          priceComparison: false,
          requires: [],
          conditions: {},
          excludes: [],
          openingPolicy: 'curated-openings-v1',
          whiteboardSynthesized: true,
          whiteboardPrice: price,
        },
      },
      cueRange: [firstGlobal, lastGlobal],
      windowIndices: [],
    };
    synthesized.push(cand);
    byCandidateIdAdditions[id] = ev;
    occupied.push({ startMs, endMs });
  }
  return { synthesized, byCandidateIdAdditions };
}

/**
 * Extract on-demand whiteboard OCR & CTA verification events using DeepSeek-Flash contact sheets.
 * Always fails open on missing media or API issues and skips with 0 VLM calls when no cues trigger.
 * @param {string} root
 * @param {{ id: string, assetPath: string, durationMs?: number }} source
 * @param {Array<{ id: string, startMs: number, endMs: number, text?: string }>} candidates
 * @param {{
 *   cues?: Array<{ startMs?: number, endMs?: number, text?: string }>,
 *   scope?: { startMs?: number, endMs?: number } | null,
 *   visionClient?: (req: { system: string, input: string, images: Array<{ type: 'image', mimeType: string, data: string }> }) => Promise<any>,
 *   extractRgb?: (inputPath: string, timeSec: number, opts?: any) => Promise<Buffer>,
 *   encodeCollage?: (rgb: Buffer, width: number, height: number, opts?: any) => Promise<Buffer>,
 *   minSpacingMs?: number,
 *   maxTriggers?: number,
 *   rowsPerSheet?: number,
 *   timeoutMs?: number,
 *   extractRetryDelaysMs?: number[],
 *   vlmRetryDelaysMs?: number[],
 *   signal?: AbortSignal,
 * }} [options]
 */
export async function extractWhiteboardOcrEvents(root, source, candidates = [], options = {}) {
  const visionClient = options.visionClient;
  const triggers = findWhiteboardOcrTriggers(options.cues ?? [], {
    scope: options.scope ?? null,
    minSpacingMs: options.minSpacingMs ?? 4000,
    maxTriggers: options.maxTriggers ?? 12,
  });
  if (!triggers.length) {
    return { version: WHITEBOARD_OCR_VERSION, status: 'skipped_no_triggers', triggers: [], events: [], byCandidateId: {} };
  }
  if (!root || !source?.assetPath || typeof visionClient !== 'function') {
    return { version: WHITEBOARD_OCR_VERSION, status: 'unavailable', triggers, events: [], byCandidateId: {} };
  }

  let inputPath;
  let info;
  try {
    inputPath = await productSourcePath(root, source.assetPath);
    info = await stat(inputPath);
    if (!info.isFile()) {
      return { version: WHITEBOARD_OCR_VERSION, status: 'unavailable', triggers, events: [], byCandidateId: {} };
    }
  } catch {
    return { version: WHITEBOARD_OCR_VERSION, status: 'unavailable', triggers, events: [], byCandidateId: {} };
  }

  const fingerprint = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  const cacheKey = sha256({
    version: WHITEBOARD_OCR_VERSION,
    sourceId: source.id,
    fingerprint,
    triggers: triggers.map((t) => [t.startMs, t.endMs, t.text]),
  });
  let cacheFile = null;
  try {
    const base = await realpath(root);
    const cacheDir = join(base, '.film', 'whiteboard-ocr');
    cacheFile = join(cacheDir, `${cacheKey}.json`);
    const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
    if (cached?.version === WHITEBOARD_OCR_VERSION && cached.status === 'complete' && Array.isArray(cached.events)) {
      return {
        ...cached,
        byCandidateId: mapWhiteboardEventsToCandidates(candidates, cached.events),
      };
    }
  } catch { /* cache miss */ }

  const extractRgb = options.extractRgb ?? extractRgbFrame;
  const encodeCollage = options.encodeCollage ?? encodeContactSheetJpeg;
  const rowsPerSheet = Math.max(1, Math.min(6, options.rowsPerSheet ?? 6));
  const maxDurMs = Number.isFinite(source.durationMs) && Number(source.durationMs) > 0 ? Number(source.durationMs) : Number.MAX_SAFE_INTEGER;
  const clampSec = (/** @type {number} */ ms) => Math.max(0, Math.min(maxDurMs - 100, ms)) / 1000;

  /** @type {Array<{ trigger: any, frames: Buffer[] }>} */
  const extractedRows = [];
  for (const trigger of triggers) {
    if (options.signal?.aborted) break;
    const timesSec = [
      clampSec(trigger.startMs - 500),
      clampSec(trigger.startMs + 500),
      clampSec(trigger.endMs + 600),
      clampSec(trigger.endMs + 2000),
    ];
    try {
      const frames = await Promise.all(timesSec.map((sec) => withTransientRetry(
        () => extractRgb(inputPath, sec, { timeoutMs: options.timeoutMs, signal: options.signal }),
        { delaysMs: options.extractRetryDelaysMs ?? [500], signal: options.signal },
      )));
      if (frames.length === 4) extractedRows.push({ trigger, frames });
    } catch { /* skip unreadable frame window */ }
  }
  if (options.signal?.aborted || !extractedRows.length) {
    return { version: WHITEBOARD_OCR_VERSION, status: 'unavailable', triggers, events: [], byCandidateId: {} };
  }

  /** @type {Array<ReturnType<typeof normalizeWhiteboardEvent>>} */
  const events = [];
  let vlmSuccessSheets = 0;
  for (let i = 0; i < extractedRows.length; i += rowsPerSheet) {
    if (options.signal?.aborted) break;
    const batch = extractedRows.slice(i, i + rowsPerSheet);
    const rows = batch.map(({ frames }, idx) => ({
      tiles: [
        { label: `#${idx + 1} F1`, rgb: frames[0] },
        { label: `#${idx + 1} F2`, rgb: frames[1] },
        { label: `#${idx + 1} F3`, rgb: frames[2] },
        { label: `#${idx + 1} F4`, rgb: frames[3] },
      ],
    }));
    try {
      const collage = buildLabeledCollageRgb(rows);
      const jpegBuf = await encodeCollage(collage.rgb, collage.width, collage.height, { signal: options.signal });
      const itemsMeta = batch.map(({ trigger }, idx) => ({
        row: idx + 1,
        startMs: trigger.startMs,
        endMs: trigger.endMs,
        text: trigger.text,
      }));
      const parsed = await withTransientRetry(
        () => visionClient({
          system: VLM_WHITEBOARD_SYSTEM_PROMPT,
          input: JSON.stringify({ items: itemsMeta }),
          images: [{ type: 'image', mimeType: 'image/jpeg', data: jpegBuf.toString('base64') }],
          ...(options.signal ? { signal: options.signal } : {}),
        }),
        { delaysMs: options.vlmRetryDelaysMs ?? [1000, 2500], signal: options.signal },
      );
      if (options.signal?.aborted) break;
      if (!parsed || !Array.isArray(parsed.results)) continue;
      vlmSuccessSheets += 1;
      const byRow = new Map();
      for (const entry of parsed.results) {
        if (Number.isInteger(entry?.row)) byRow.set(entry.row, entry);
      }
      for (let idx = 0; idx < batch.length; idx++) {
        const hit = byRow.get(idx + 1);
        if (hit) events.push(normalizeWhiteboardEvent(hit, batch[idx].trigger));
      }
    } catch { /* fail open on VLM sheet error */ }
  }

  if (options.signal?.aborted || vlmSuccessSheets === 0) {
    return { version: WHITEBOARD_OCR_VERSION, status: 'unavailable', triggers, events: [], byCandidateId: {} };
  }

  const byCandidateId = mapWhiteboardEventsToCandidates(candidates, events);
  const result = {
    version: WHITEBOARD_OCR_VERSION,
    status: 'complete',
    triggers,
    events,
    byCandidateId,
  };
  if (cacheFile) {
    try {
      await mkdir(join(cacheFile, '..'), { recursive: true });
      await writeAtomic(cacheFile, JSON.stringify({ version: WHITEBOARD_OCR_VERSION, status: 'complete', triggers, events }));
    } catch { /* best-effort cache write */ }
  }
  return result;
}
