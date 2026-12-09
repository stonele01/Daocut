// @ts-check
/** Pure sentence-level granularity, filler trimming, emotion-hook preservation, visual-action protection, and core-tier classification. */
import { hasSpokenNumericPrice, stripRestoreOriginalPriceSpans } from './spoken-price.mjs';
import { isAbortedSplitFragment } from './speech-fragment-guard.mjs';

const STRIP_PUNCT = /^[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+|[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+$/gu;
const ALL_PUNCT_RE = /[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu;

export const MIN_CUT_DURATION_MS = 650;
export const TARGET_CUT_MIN_MS = 1000;
export const TARGET_CUT_MAX_MS = 3800;
export const MAX_CUT_DURATION_MS = 4200;
export const MAX_COMPOUND_CLAUSE_CUT_MS = 6500;
export const MAX_OPENING_HOOK_CUT_MS = 4600;
export const MAX_VISUAL_PAYOFF_CUT_MS = 30000;
export const HEAD_BREATH_PAD_MS = 50;
export const TAIL_BREATH_PAD_MS = 60;

export const TRAILING_DANGLING_CONJ_RE = /^(?:因为|所以|而且|但是|但|可是|如果|要是|虽然|不过|然后|并且|或者|以及)$/u;
export const DANGLING_CLAUSE_TAIL_RE = /(?:^|[，,。！？!?；;、\s]|就是|这是)(?:因为|所以|而且|但是|但|可是|如果|要是|虽然|不过|然后|并且|或者|以及)[，,。！？!?；;、\s"'”’）)]*$/u;
const STUTTER_CLAUSE_CORE = '(?:(?:而且|并且|另外|然后)(?:今天|现在|这里|咱)?(?:是|就是|就|还|要|都|给)?|(?:今天|现在|这里|咱)(?:是|就是|要))(?:发|送|给|卖)';
export const TRAILING_STUTTER_CLAUSE_RE = new RegExp(`^${STUTTER_CLAUSE_CORE}$`, 'u');
export const STUTTER_TAIL_FULL_RE = new RegExp(`(?:^|[，,。！？!?；;、\\s])${STUTTER_CLAUSE_CORE}[，,。！？!?；;、\\s"'”’）)]*$`, 'u');
export const VISUAL_PAYOFF_RE = /(?:看上身|上身效果|看这个型|看版型|看区别|看效果|给你们试|给你试|摸一下|摸摸|看细节|拉近看|自己看(?:这个|一下)?(?:型|版型|上身|效果|区别|细节|颜色))/u;

const FILLER_EXACT_RE = /^(?:(?:老铁们?|家人们|姐妹们|兄弟们|朋友们|宝宝们|老粉们?|新粉们?|大家|你们|咱们)(?:啊|呀|哈|呢|哇|看|听我说|你看|注意看)?|(?:所以|就是说?|那个|那什么|然后|对吧|行吧|好吧|是不是|真的|其实)(?:呢|呀|啊|哈|哦)?|我(?:跟你|跟你们|给你|给你们|问|就问|先)说(?:一下|哈|啊)?|你看(?:呀|啊|哈)?|给我(?:拿个|拿一下|上一?下)?(?:样板|样品|链接)?|换好电池了|扣个[1一]|打个[1一]|上\d+单(?:然后上衣服)?|好的|是的|嗯+|啊+|哦+|哈+|对+|行+|来+|来了)$/u;

const LEADING_FILLER_TOKEN_RE = /^(?:(?:老铁们?|家人们|姐妹们|兄弟们|朋友们|老粉|大家|所以|就是|那个|那什么|然后|哎呀|你看|我说|我都|我跟你说|我问你|是的|对的|好的|对吧|行吧|可以|来|来了|对|好|啊|嗯|哦|呃|呀|哈)+(?:啊|呢|呀|哦|的|说)?)$/u;
const TRAILING_FILLER_TOKEN_RE = /^(?:老铁们?|姐妹们?|家人们?|可以吗|好不好|行不行|是不是|对不对|啊|呀|哈|呢|吧|哦|哇|嗯|嘛)+$/u;
const INTRA_CONTROL_FILLER_RE = /^(?:(?:你们|大家|姐妹们?|老铁们?|家人们?)(?:得|要)?答应我一?个事情?|如果?(?:你|你们?|大家)?能答应|要是(?:你|你们?|大家)?答应|(?:你|你们?|大家|家人们?|老铁们?|姐妹们?)?(?:不要|别)在公屏上?(?:带节奏|刷|吵)|公屏上?(?:扣|打)(?:个?[1一689]|好|收到了?)|扣个?[1一689]|打个?[1一689]|换好?电池了?|拿个?样板|拿一?下(?:样品|链接)|点点?(?:关注|赞|小红心)|分享一?下|可以吗|行不行|好不好|是不是|对不对|懂不懂|明白吗|我看?一看?|我都|我说|我就给老铁说|我跟?你们?说|我跟你讲|然后呢?|所以呢?|就是说?|那个|那什么|而且的话|对吧|老铁们?|姐妹们?|家人们?|兄弟们?|宝宝们?|啊+|嗯+|哦+|呃+|哈+)$/u;
const STANDALONE_BACKCHANNEL_RE = /^(?:是的|对|对的|对是的|嗯|嗯嗯|好的|好|行|没有|方便|可以|多少米|是|对啊|是啊|没错|真的|哦|啊|来了|来|上了|没问题|然后呢)$/u;

const EMOTION_PHRASE_RE = /(?:疯了|都?颤抖|真没见过这么玩|不服就干|别气我(?:了)?|太吓人(?:了)?|可遇不可求|绝了|炸了|牛的打牛|有多牛|赚死了|白捡一样?|一毛(?:钱)?不赚|大?破价|闭眼冲|必买(?:呀)?|抢疯了?|太夸张了?|吓你一跳|服了|太牛了?|我嘞个妈|我的妈呀?|显瘦不显瘦|太显瘦了?|真显瘦|好显瘦|好板正)/gu;

export const ASR_HIGH_EMOTION = new Set(['excited', 'angry', 'surprised', 'happy', 'enthusiastic', 'urgent']);
const ASR_HIGH_EVENTS = new Set(['laughter', 'exclamation', 'cheering', 'gasp', 'scream', 'applause']);
const OFFSCREEN_ASSISTANT_RE = /(?:扣个?[1一]|打个?[1一]|换好?电池|拿个?样板|拿一?下(?:样品|链接)|3[、，,]?2[、，,]?1[，,]?上链接|已经?上了|改好了|加库存|上\d+单|链接上好|准备好了)/u;

export const VISUAL_REJECT_LABELS = new Set(['head_down_reject', 'non_host_or_offscreen', 'empty_shot']);
const VISUAL_EVENT_EXEMPT_ACTIONS = new Set(['explicit_whiteboard_price', 'link_push_cta', 'countdown_cta']);

/**
 * Determine whether a candidate or clip visual tag is hard-rejected (empty shot, offscreen/assistant, or head-down).
 * @param {any} vt
 * @returns {boolean}
 */
export function isVisualTagRejected(vt) {
  return Boolean(vt && (vt.visualReject === true || VISUAL_REJECT_LABELS.has(vt.vlmLabel)));
}

/**
 * Determine whether a visual tag carries a verified whiteboard price or on-camera countdown/CTA event.
 * Never exempts visually rejected clips or unpriced `tease_whiteboard_offscreen` teasers.
 * @param {any} vt
 * @returns {boolean}
 */
export function isVerifiedWhiteboardOrCtaEvent(vt) {
  if (!vt || isVisualTagRejected(vt)) return false;
  const ev = vt.whiteboardEvent;
  return Boolean(ev && ev.usableAsPriceOrCtaClip === true && !ev.teaseOnly && VISUAL_EVENT_EXEMPT_ACTIONS.has(ev.actionType));
}

/**
 * Detect severed half-countdown fragments ("三走", "倒数三", or ending mid-countdown at "三/二"
 * when the immediate next cue completes the countdown) without matching complete "三二一上链接" or "399".
 * @param {string | undefined | null} text
 * @param {string | undefined | null} [nextCueText]
 * @returns {boolean}
 */
export function isHalfCountdownText(text, nextCueText = '') {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (/(?:三|3)\s*走[，,。！!\s]*$/u.test(s) && !/(?:三|3)[，,、\s]*(?:二|2)[，,、\s]*(?:一|1)/u.test(s)) {
    return true;
  }
  const hasCompleteCountdown = /(?:(?:三|3)[，,、\s]*(?:二|2)[，,、\s]*(?:一|1)|3\s*2\s*1|三二一)/u.test(s);
  if (hasCompleteCountdown) return false;
  const endsWithPartialCountdown = /(?:倒数\s*(?:(?:三|3)(?:[，,、\s]*(?:二|2))?)|(?:^|[，,。！？!?\s])(?:三|3)[，,、\s]+(?:二|2))[，,、\s"'”’）)]*$/u.test(s);
  if (endsWithPartialCountdown) return true;
  const endsWithBareCountdownStep = /(?<![一二两三四五六七八九十百千万\d])(?:三|3|二|2)[，,、\s"'”’）)]*$/u.test(s);
  if (endsWithBareCountdownStep && nextCueText) {
    const next = String(nextCueText).trim();
    if (/^(?:[，,、\s]*(?:二|2|一|1|走|上链接|上车|开抢))(?:[，,、。\s！!]|$)/u.test(next)) {
      return true;
    }
  }
  return false;
}

/** @param {number[]} values */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Measure volume & speech-rate surges relative to baseline cues (or absolute fallback thresholds).
 * @param {Array<{ volume?: number, speechRate?: number, additions?: { volume?: number, speechRate?: number } }>} [cues]
 * @param {Array<{ volume?: number, speechRate?: number, additions?: { volume?: number, speechRate?: number } }>} [baselineCues]
 */
export function analyzeAcousticIntensity(cues = [], baselineCues = []) {
  const num = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isFinite(v) ? v : null;
  const volumes = cues.map((c) => num(c?.volume ?? c?.additions?.volume)).filter((v) => v !== null);
  const rates = cues.map((c) => num(c?.speechRate ?? c?.additions?.speechRate)).filter((v) => v !== null);
  const baseVolumes = baselineCues.map((c) => num(c?.volume ?? c?.additions?.volume)).filter((v) => v !== null);
  const baseRates = baselineCues.map((c) => num(c?.speechRate ?? c?.additions?.speechRate)).filter((v) => v !== null);
  const baseVol = baseVolumes.length >= 2 ? median(baseVolumes) : null;
  const baseRate = baseRates.length >= 2 ? median(baseRates) : null;

  const maxVolume = volumes.length ? Math.max(...volumes) : null;
  const maxSpeechRate = rates.length ? Math.max(...rates) : null;
  const highVolume = maxVolume !== null && (
    baseVol !== null
      ? maxVolume >= baseVol + 3.0
      : (maxVolume <= 0 ? maxVolume >= -14 : maxVolume >= 70)
  );
  const fastSpeechRate = maxSpeechRate !== null && (
    baseRate !== null && baseRate > 0
      ? maxSpeechRate >= baseRate * 1.18
      : maxSpeechRate >= 4.8
  );
  const acousticBoost = (highVolume ? 15 : 0) + (fastSpeechRate ? 12 : 0) + (highVolume && fastSpeechRate ? 8 : 0);
  return { highVolume, fastSpeechRate, acousticBoost, maxVolume, maxSpeechRate };
}

export const ASR_SPEAKER_SEGMENT_MS = 20 * 60_000;

/** @param {any} cue @param {number} [segmentMs] */
function speakerBucketForCue(cue, segmentMs = ASR_SPEAKER_SEGMENT_MS) {
  if (cue?.segmentId !== undefined && cue?.segmentId !== null && String(cue.segmentId).trim()) {
    return `seg:${String(cue.segmentId).trim()}`;
  }
  const startMs = Number.isFinite(cue?.startMs) ? Number(cue.startMs) : 0;
  const endMs = Number.isFinite(cue?.endMs) ? Number(cue.endMs) : startMs;
  const mid = endMs > startMs ? (startMs + endMs) / 2 : startMs;
  return String(Math.floor(Math.max(0, mid) / segmentMs));
}

/**
 * Analyze Seed-ASR 2.0 speaker diarization statistics per 20-min ASR segment (or recording).
 * Returns `enabled: false` safely when fewer than 2 distinct speakers exist within every segment.
 * Locks each segment's `primarySpeaker` independently so cross-chunk speaker ID renumbering never kills the host.
 * @param {Array<{ startMs?: number, endMs?: number, segmentId?: string | number, speaker?: string, acousticMismatch?: boolean, additions?: { speaker?: string } }>} [cues]
 * @param {{ segmentMs?: number }} [options]
 */
export function analyzeSpeakers(cues = [], { segmentMs = ASR_SPEAKER_SEGMENT_MS } = {}) {
  /** @type {Map<string, { durationMs: number, cueCount: number, firstStartMs: number }>} */
  const stats = new Map();
  /** @type {Map<string, Map<string, { durationMs: number, cueCount: number, firstStartMs: number }>>} */
  const bucketStats = new Map();
  let totalLabeledMs = 0;
  for (const cue of cues) {
    if (cue?.acousticMismatch) continue;
    const raw = cue?.speaker ?? cue?.additions?.speaker;
    const speaker = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
    if (!speaker) continue;
    const startMs = Number.isFinite(cue?.startMs) ? Number(cue.startMs) : 0;
    const endMs = Number.isFinite(cue?.endMs) ? Number(cue.endMs) : startMs;
    const dur = Math.max(250, endMs - startMs);
    const prev = stats.get(speaker) ?? { durationMs: 0, cueCount: 0, firstStartMs: startMs };
    prev.durationMs += dur;
    prev.cueCount += 1;
    prev.firstStartMs = Math.min(prev.firstStartMs, startMs);
    stats.set(speaker, prev);

    const bucket = speakerBucketForCue(cue, segmentMs);
    let segMap = bucketStats.get(bucket);
    if (!segMap) { segMap = new Map(); bucketStats.set(bucket, segMap); }
    const segPrev = segMap.get(speaker) ?? { durationMs: 0, cueCount: 0, firstStartMs: startMs };
    segPrev.durationMs += dur;
    segPrev.cueCount += 1;
    segPrev.firstStartMs = Math.min(segPrev.firstStartMs, startMs);
    segMap.set(speaker, segPrev);
    totalLabeledMs += dur;
  }

  /** @type {Map<string, { enabled: boolean, primarySpeaker: string, offscreenSpeakers: Set<string>, speakerDurations: Record<string, number>, totalLabeledMs: number, dominantShare: number, diarizationDegraded: boolean }>} */
  const segments = new Map();
  const degradedBuckets = [];
  let anyBucketMultiSpeaker = false;
  for (const [bucket, segMap] of bucketStats.entries()) {
    const segRanked = [...segMap.entries()].sort((a, b) => b[1].durationMs - a[1].durationMs || a[1].firstStartMs - b[1].firstStartMs);
    if (!segRanked.length) continue;
    const segEnabled = segRanked.length >= 2;
    if (segEnabled) anyBucketMultiSpeaker = true;
    const segPrimary = segRanked[0][0];
    const segOffscreen = new Set(segRanked.slice(1).map(([id]) => id));
    const segDurations = Object.fromEntries(segRanked.map(([id, info]) => [id, info.durationMs]));
    const segTotal = segRanked.reduce((sum, [, info]) => sum + info.durationMs, 0);
    const dominantShare = segTotal > 0 ? Number((segRanked[0][1].durationMs / segTotal).toFixed(4)) : 1;
    const diarizationDegraded = segTotal >= 120_000 && (segRanked.length < 2 || dominantShare >= 0.90);
    if (diarizationDegraded) degradedBuckets.push(bucket);
    segments.set(bucket, { enabled: segEnabled, primarySpeaker: segPrimary, offscreenSpeakers: segOffscreen, speakerDurations: segDurations, totalLabeledMs: segTotal, dominantShare, diarizationDegraded });
  }
  const diarizationDegraded = degradedBuckets.length > 0;

  if (!stats.size || totalLabeledMs <= 0 || (!anyBucketMultiSpeaker && stats.size < 2) || !anyBucketMultiSpeaker) {
    return {
      enabled: false,
      primarySpeaker: /** @type {string | null} */ (null),
      speakerDurations: /** @type {Record<string, number>} */ ({}),
      totalLabeledMs,
      offscreenSpeakers: new Set(),
      segments,
      segmentMs,
      diarizationDegraded,
      degradedBuckets,
    };
  }
  const ranked = [...stats.entries()].sort((a, b) => b[1].durationMs - a[1].durationMs || a[1].firstStartMs - b[1].firstStartMs);
  const primarySpeaker = ranked[0][0];
  const offscreenSpeakers = new Set(ranked.slice(1).map(([id]) => id));
  const speakerDurations = Object.fromEntries(ranked.map(([id, info]) => [id, info.durationMs]));
  return { enabled: true, primarySpeaker, speakerDurations, totalLabeledMs, offscreenSpeakers, segments, segmentMs, diarizationDegraded, degradedBuckets };
}

/**
 * Check whether a labeled cue matches the primary speaker of its own 20-min ASR segment (including 10s seam overlap).
 * @param {any} cue
 * @param {ReturnType<typeof analyzeSpeakers> | null} speakerStats
 * @param {string} speaker
 */
function isPrimarySpeakerForCue(cue, speakerStats, speaker) {
  if (!speakerStats?.segments?.size) return speaker === speakerStats?.primarySpeaker;
  const segMs = speakerStats.segmentMs ?? ASR_SPEAKER_SEGMENT_MS;
  const bucket = speakerBucketForCue(cue, segMs);
  const seg = speakerStats.segments.get(bucket);
  if (seg && speaker === seg.primarySpeaker) return true;
  if (cue?.segmentId === undefined || cue?.segmentId === null) {
    const startMs = Number.isFinite(cue?.startMs) ? Number(cue.startMs) : 0;
    const endMs = Number.isFinite(cue?.endMs) ? Number(cue.endMs) : startMs;
    const mid = endMs > startMs ? (startMs + endMs) / 2 : startMs;
    const idx = Number(bucket);
    if (Number.isFinite(idx)) {
      const rem = mid % segMs;
      if (segMs - rem <= 5000 && speakerStats.segments.get(String(idx + 1))?.primarySpeaker === speaker) return true;
      if (rem <= 5000 && idx > 0 && speakerStats.segments.get(String(idx - 1))?.primarySpeaker === speaker) return true;
    }
  }
  return false;
}

/**
 * Determine whether an individual cue belongs to a non-primary speaker or acoustically mismatched voice.
 * 100% hard-blocks every non-primary speaker cue regardless of utterance duration or text length.
 * @param {{ text?: string, startMs?: number, endMs?: number, segmentId?: string | number, speaker?: string, acousticMismatch?: boolean, additions?: { speaker?: string } }} cue
 * @param {ReturnType<typeof analyzeSpeakers> | null} [speakerStats]
 */
export function isOffscreenAssistantCue(cue, speakerStats = null) {
  if (!cue) return false;
  if (cue.acousticMismatch === true) return true;
  if (!speakerStats?.enabled) return false;
  const raw = cue.speaker ?? cue.additions?.speaker;
  const speaker = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  return Boolean(speaker && !isPrimarySpeakerForCue(cue, speakerStats, speaker));
}

/**
 * Classify a candidate segment's dominant speaker (`host` or `offscreen_assistant`).
 * Any candidate dominated by a non-primary speaker or >=35% non-primary/mismatched audio is blocked as `offscreen_assistant`.
 * @param {Array<{ text?: string, startMs?: number, endMs?: number, segmentId?: string | number, speaker?: string, acousticMismatch?: boolean, emotion?: string, events?: string[], volume?: number, speechRate?: number, additions?: { speaker?: string, emotion?: string, events?: string[], volume?: number, speechRate?: number } }>} lines
 * @param {ReturnType<typeof analyzeSpeakers> | null} [speakerStats]
 */
export function classifyCandidateSpeaker(lines = [], speakerStats = null) {
  if (!Array.isArray(lines) || !lines.length) return null;
  let totalDuration = 0;
  let acousticMismatchDuration = 0;
  for (const cue of lines) {
    const dur = Number.isFinite(cue?.startMs) && Number.isFinite(cue?.endMs) ? Math.max(250, Number(cue.endMs) - Number(cue.startMs)) : 250;
    totalDuration += dur;
    if (cue?.acousticMismatch === true) acousticMismatchDuration += dur;
  }
  if (totalDuration > 0 && acousticMismatchDuration / totalDuration >= 0.35) {
    const joinedText = lines.map(c => String(c?.text ?? '').trim()).join('');
    const hasLabeledPrimarySpeaker = Boolean(speakerStats?.enabled) && lines.some((c) => {
      const sp = String(c?.speaker ?? c?.additions?.speaker ?? '').trim();
      return Boolean(sp && isPrimarySpeakerForCue(c, speakerStats, sp));
    });
    const noOtherSpeaker = !speakerStats?.enabled || lines.every((c) => {
      const sp = String(c?.speaker ?? c?.additions?.speaker ?? '').trim();
      return !sp || isPrimarySpeakerForCue(c, speakerStats, sp);
    });
    const hasConfirmedNumericDeal = hasSpokenNumericPrice(joinedText)
      && !/(?:先不上|恢复到|恢复原价|还没想好|报错|改好了吗|^(?:可能|也许|大概|好像)|(?:可能|也许|大概|好像).{0,8}(?:[0-9一二两三四五六七八九十百千幺]|吧[，,。！!?？\s]*$))/u.test(joinedText);
    const isHighEnergyHostShout = noOtherSpeaker
      && !OFFSCREEN_EXCLUSION_RE.test(joinedText)
      && !isStandaloneBackchannelClause(joinedText, totalDuration)
      && (HOST_HIGH_ENERGY_CLAIM_RE.test(joinedText)
        || detectEmotionHook(joinedText, lines).isEmotionHook
        || hasConfirmedNumericDeal);
    if (!isHighEnergyHostShout) {
      return {
        speaker: speakerStats?.primarySpeaker ? `${speakerStats.primarySpeaker}_acoustic_mismatch` : 'acoustic_mismatch',
        isPrimarySpeaker: false,
        isOffscreenAssistant: true,
        speakerRole: /** @type {const} */ ('offscreen_assistant'),
      };
    }
  }
  if (!speakerStats?.enabled) return null;
  /** @type {Map<string, number>} */
  const perSpeaker = new Map();
  let labeledDuration = 0;
  let nonPrimaryDuration = 0;
  let primaryDuration = 0;
  let dominantPrimarySpeaker = null;
  for (const cue of lines) {
    const raw = cue?.speaker ?? cue?.additions?.speaker;
    const speaker = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
    if (!speaker) continue;
    const dur = Number.isFinite(cue?.startMs) && Number.isFinite(cue?.endMs) ? Math.max(250, Number(cue.endMs) - Number(cue.startMs)) : 250;
    labeledDuration += dur;
    perSpeaker.set(speaker, (perSpeaker.get(speaker) ?? 0) + dur);
    if (isPrimarySpeakerForCue(cue, speakerStats, speaker)) {
      primaryDuration += dur;
      dominantPrimarySpeaker ??= speaker;
    } else {
      nonPrimaryDuration += dur;
    }
  }
  if (!labeledDuration || !perSpeaker.size) return null;
  const dominantSpeaker = [...perSpeaker.entries()].sort((a, b) => b[1] - a[1])[0][0];
  if (nonPrimaryDuration / labeledDuration >= 0.35 || primaryDuration <= nonPrimaryDuration) {
    return {
      speaker: dominantSpeaker,
      isPrimarySpeaker: false,
      isOffscreenAssistant: true,
      speakerRole: /** @type {const} */ ('offscreen_assistant'),
    };
  }
  return {
    speaker: dominantPrimarySpeaker ?? dominantSpeaker,
    isPrimarySpeaker: true,
    isOffscreenAssistant: false,
    speakerRole: /** @type {const} */ ('host'),
  };
}

const LIVE_DEAL_OVERRIDE_RE = /(?:今天|现在|本场|直播间|福利价?|破价|清货|清仓|补贴|到手|只要|特价|改价|改成|改到|立减|直降)/gu;
const UNCONFIRMED_PRICE_BLOCK_RE = /(?:恢复到?|恢复原价|还没想好|报错|改好了吗|先不上)/u;

/**
 * Return true when at least one non-assistant cue states an effective current-deal numeric price
 * (ignoring post-promo restore spans and pure offline/original anchor clauses, while preserving
 * mixed anchor+deal utterances such as "线下专柜四百零五，今天直播间一百二十八。" or "线下专柜405改价128上。").
 * @param {Array<{ text?: string }>} hostEvCues
 */
function hasEffectiveHostCurrentDealPrice(hostEvCues) {
  for (const cue of hostEvCues) {
    const stripped = stripRestoreOriginalPriceSpans(String(cue?.text ?? '').trim());
    if (!stripped) continue;
    const clauses = stripped.split(/[，,。！？!?；;]+/u).map((s) => s.trim()).filter(Boolean);
    for (const clause of clauses) {
      if (!hasSpokenNumericPrice(clause)) continue;
      if (!ANCHOR_ONLY_HIGH_ENERGY_BLOCK_RE.test(clause)) return true;
      if (UNCONFIRMED_PRICE_BLOCK_RE.test(clause)) continue;
      for (const m of clause.matchAll(LIVE_DEAL_OVERRIDE_RE)) {
        const tail = clause.slice((m.index ?? 0) + m[0].length);
        if (tail && !ANCHOR_ONLY_HIGH_ENERGY_BLOCK_RE.test(tail) && hasSpokenNumericPrice(tail)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Return true when a `price.kind === 'current'` evidence slice includes an offscreen-assistant cue
 * and no non-assistant evidence cue states an effective current-deal numeric price.
 * @param {Array<{ text?: string, startMs?: number, endMs?: number, segmentId?: string | number, speaker?: string, acousticMismatch?: boolean, additions?: { speaker?: string } }>} lines
 * @param {number[]} evidenceOffsets
 * @param {ReturnType<typeof analyzeSpeakers> | null} [speakerStats]
 */
export function isAssistantOnlyCurrentPriceEvidence(lines, evidenceOffsets, speakerStats = null) {
  if (!speakerStats?.enabled || !Array.isArray(lines) || !Array.isArray(evidenceOffsets) || !evidenceOffsets.length) return false;
  const evCues = evidenceOffsets.map((off) => lines[off]).filter(Boolean);
  if (!evCues.length) return false;
  if (!evCues.some((c) => isOffscreenAssistantCue(c, speakerStats))) return false;
  const hostEvCues = evCues.filter((c) => !isOffscreenAssistantCue(c, speakerStats));
  return !hasEffectiveHostCurrentDealPrice(hostEvCues);
}

const VISUAL_ACTION_RE = /(?:(?:你看|看看|看这|看下|摸摸?|拉一?拉|扯一?扯|涂了?|试一?试|测一?测|展示|特写).{0,10}(?:弹性|弹力|区别|纹路|饱满|包边|走线|厚度|毛|绒|面料|水分|油分|上身|版型|细节|好评|截图|报告|对比|色沉)|给你(?:试|看)一下|你摸摸|看区别|看这里|立马饱满|这是涂了的手|这是没涂|上身的感觉|多顺多亮|以前什么样|看这张照片|找.{0,6}照片|前后对比|对比现在|拍照(?:实测|对比|记录)|三天.{0,6}七天|七天.{0,6}十五天)/u;

const MEASUREMENT_UNIT_RE = /\d+(?:\.\d+)?\s*(?:公分|厘米|毫米|cm|mm|斤|公斤|kg|克|g|毫升|ml|码|号|°|度)/giu;
const PRICE_COMPARISON_RE = /(?:全网比|价格对比|对比价格|市场价|平时卖|四五百|五六百|人家卖|别人卖|他们卖|外面卖|同行(?:拿货|卖)?|比.{0,8}(?:便宜|划算|值)|(?:\d+(?:\.\d+)?|[零一二三四五六七八九十百千]+).{0,24}(?:只收|包装钱|改价|破价|清货(?:价)?|恢复到|到手))|(?:原价|专柜价?|平时|清货|多少钱|多少米|269|251|219|150|129|79|77|69|59|39|29)(?=.*?(?:\d+(?:\.\d+)?\s*(?:元|块|钱|米|折)|[一二三四五六七八九]?十[一二三四五六七八九]?|百|70|69|59|39|29|25|只收|包装钱|改价|破价|清货))/u;

const PRIMARY_CORE_RE = /(?:专利|重组|胶原|成分|防脱|特证|全羊毛|美丽诺|自发热|加绒|加厚|不起球|抗皱|淡纹|修护|舒缓|保湿|爆水|防水|防风|显瘦|遮副乳|不用发膜|顺滑|四五百|五六百|PK|实测|效果)/u;
const SECONDARY_CORE_RE = /(?:颜色|主推色?|白色|黑色|米色|尺码|卡码|男生|小男孩|小个子|高个子|梨形|洗|弄不脏|耐脏|包边|走线|肩线|长度|公分|干活|看小孩|溜娃|百搭|靴子|香味|调香|回购|评价|99%|销量第?一|保时捷|宾利)/u;

const cleanSpan = (/** @type {unknown} */ text) => String(text ?? '').replace(STRIP_PUNCT, '').trim();

/**
 * Return true when text is purely conversational filler or stage-crew chitchat.
 * @param {string} text
 */
export function isFillerText(text) {
  const clean = cleanSpan(text);
  if (!clean) return true;
  if (EMOTION_PHRASE_RE.test(clean)) {
    EMOTION_PHRASE_RE.lastIndex = 0;
    return false;
  }
  EMOTION_PHRASE_RE.lastIndex = 0;
  if (VISUAL_ACTION_RE.test(clean)) return false;
  if (/\d+(?:\.\d+)?\s*(?:元|块|折|件|瓶|袋|盒|单|斤|克|毫升|ml|公分|cm|度|%)/iu.test(clean)) return false;
  if (FILLER_EXACT_RE.test(clean)) return true;
  const parts = clean.split(/[，,。！？!?；;、\s]+/u).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => FILLER_EXACT_RE.test(part));
}

/**
 * Detect emotion/climax hook using Seed-ASR 2.0 emotion/event labels, acoustic surges (volume + speech rate), and text cues.
 * @param {string} text
 * @param {Array<{ emotion?: string, events?: string[], volume?: number, speechRate?: number, additions?: { emotion?: string, events?: string[], volume?: number, speechRate?: number } }>} [cues]
 * @param {Array<{ volume?: number, speechRate?: number, additions?: { volume?: number, speechRate?: number } }>} [baselineCues]
 */
export function detectEmotionHook(text, cues = [], baselineCues = []) {
  const sourceText = String(text ?? '');
  const triggers = [];
  let asrEmotion = '';
  for (const cue of cues) {
    const emotion = String(cue?.emotion ?? cue?.additions?.emotion ?? '').trim().toLowerCase();
    if (emotion && ASR_HIGH_EMOTION.has(emotion)) {
      asrEmotion = emotion;
      triggers.push(`asr:${emotion}`);
    }
    const events = [
      ...(Array.isArray(cue?.events) ? cue.events : []),
      ...(Array.isArray(cue?.additions?.events) ? cue.additions.events : []),
    ];
    for (const ev of events) {
      const clean = String(ev ?? '').trim().toLowerCase();
      if (clean && ASR_HIGH_EVENTS.has(clean)) triggers.push(`asr-event:${clean}`);
    }
  }
  EMOTION_PHRASE_RE.lastIndex = 0;
  const textMatches = [...sourceText.matchAll(EMOTION_PHRASE_RE)].map((m) => m[0]);
  EMOTION_PHRASE_RE.lastIndex = 0;
  for (const phrase of textMatches) triggers.push(`phrase:${phrase}`);
  const exclamations = sourceText.match(/[！!]/gu)?.length ?? 0;
  if (exclamations >= 2 || /[！!]{2,}/u.test(sourceText)) triggers.push('punctuation:exclamation');

  const acoustic = analyzeAcousticIntensity(cues, baselineCues);
  if (acoustic.highVolume) triggers.push('acoustic:high-volume');
  if (acoustic.fastSpeechRate) triggers.push('acoustic:fast-rate');

  const uniqueTriggers = [...new Set(triggers)];
  const hasAsr = uniqueTriggers.some((t) => t.startsWith('asr') || t.startsWith('acoustic:'));
  const hasText = uniqueTriggers.some((t) => !t.startsWith('asr') && !t.startsWith('acoustic:'));
  const isShoutHook = Boolean((acoustic.highVolume && acoustic.fastSpeechRate) || (acoustic.highVolume && (hasAsr || hasText)));
  const source = hasAsr && hasText ? 'hybrid' : hasAsr ? 'asr' : hasText ? 'text' : 'none';
  return {
    isEmotionHook: uniqueTriggers.length > 0,
    isShoutHook,
    acousticBoost: acoustic.acousticBoost,
    emotion: asrEmotion || (isShoutHook ? 'high-arousal' : hasText ? 'high-arousal' : null),
    triggers: uniqueTriggers,
    source,
  };
}

/**
 * Detect whether a segment depends on or demonstrates visual product actions so it is protected from trimming.
 * @param {string} text
 * @param {{ actionDemo?: boolean, productCloseup?: boolean } | null} [visualTag]
 */
export function detectVisualActionCue(text, visualTag = null) {
  const sourceText = String(text ?? '');
  const textMatched = VISUAL_ACTION_RE.test(sourceText);
  const visualMatched = Boolean(visualTag?.actionDemo || visualTag?.productCloseup);
  return {
    actionProtected: textMatched || visualMatched,
    ...(textMatched && visualMatched ? { reason: 'speech-and-visual-demo' }
      : textMatched ? { reason: 'speech-visual-demo' }
      : visualMatched ? { reason: 'visual-action-closeup' }
      : {}),
  };
}

/**
 * Detect visual payoff promise phrases (e.g. "看上身", "看这个型", "看版型") that require post-utterance visual display verification.
 * @param {string} text
 */
export function detectVisualPayoffTrigger(text) {
  const sourceText = String(text ?? '');
  const match = VISUAL_PAYOFF_RE.exec(sourceText);
  return {
    hasVisualPayoffTrigger: Boolean(match),
    matchedPhrase: match ? match[0] : null,
  };
}

/**
 * Return true when text ends with a dangling conjunction/connector such as "……，因为。".
 * @param {string} text
 */
export function hasDanglingTrailingConjunction(text) {
  const sourceText = String(text ?? '').trim();
  if (!sourceText) return false;
  return DANGLING_CLAUSE_TAIL_RE.test(sourceText);
}

/**
 * Return true when text ends with an objectless stutter/aborted offer clause such as "……，而且今天是发。".
 * @param {string} text
 */
export function hasTrailingStutterClause(text) {
  const sourceText = String(text ?? '').trim();
  if (!sourceText) return false;
  return STUTTER_TAIL_FULL_RE.test(sourceText);
}

/**
 * Detect incomplete causal lead-in fragments such as "我给你解释下原因，因为我们里面用的这个胶原，"
 * that end mid-cause without a concluding result clause.
 * @param {string} text
 */
export function hasIncompleteCausalSetup(text) {
  const sourceText = String(text ?? '').trim();
  if (!sourceText) return false;
  if (/(?:而且什么|还有什么|然后呢|所以呢)[？?！!。，,\s]*$/u.test(sourceText)) return true;
  if (/(?:因为|之所以)[^。！？!?]{1,12}(?:真的是|就是|它是|都是|真是)[。！？!?，,、\s]*$/u.test(sourceText)) return true;
  if (/[。！？!?]/u.test(sourceText) && !/[，,、]\s*$/u.test(sourceText)) return false;
  if (/(?:所以|因此|才卖|才做|才给|才会|直接)/u.test(sourceText)) return false;
  return /(?:解释一?下原因|原因(?:就是|是)?|之所以|因为[^。！？!?]{1,22})[，,、]\s*$/u.test(sourceText);
}

/**
 * Detect embedded urgent CTA clauses spoken mid-sentence inside a selling-point cue
 * (e.g. "你自己抓紧时间把手机给我调到最快的状态") so they are cleanly split out as `purchase` rather than discarded.
 * @param {string} text
 */
export function isEmbeddedUrgentCtaClause(text) {
  return /(?:抓紧(?:时间)?把?手机.{0,4}调到最快|手速调到最快|手机.{0,4}调到最快(?:的状态)?)/u.test(String(text ?? ''));
}

/**
 * Detect attached core spec/offer patches (e.g. "发两瓶。") that cannot stand alone
 * and must immediately follow a price/offer quote in Stage ④.
 * @param {string} text
 */
export function isAttachedSpecOfferPatch(text) {
  return /^(?:发[两二三四五六七八九十\d]+[瓶盒袋支件套]|拍一发[二两三四\d]|买一送一|到手[两二三四\d]+[瓶盒袋支件套])[。！!，,\s]*$/u.test(String(text ?? '').trim());
}

/**
 * Detect explicit promises of a live product experiment/comparison demo (e.g. "给你做个实验/现场看实验").
 * @param {string} text
 */
export function hasLiveDemoPromise(text) {
  return /(?:给你|给你们)?做个?(?:实验|测试|对比)|现场看(?:实验|测试|对比)/u.test(String(text ?? ''));
}

/**
 * Detect an actual visual/verbal demo showcase cut matching closeup showcase or comparison wording.
 * @param {string} text
 * @param {{ vlmLabel?: string, productCloseup?: boolean } | null} [visualTag]
 */
export function isLiveDemoShowcase(text, visualTag = null) {
  return Boolean(
    visualTag?.vlmLabel === 'closeup_showcase'
    || visualTag?.productCloseup === true
    || /(?:看区别|涂了的手|现在的手|这是用的|这是没用的|立马饱满|纹也浅了|现场看区别)/u.test(String(text ?? '')),
  );
}

/**
 * Detect trailing causal setup clauses ("……，因为……") that lack an immediate concluding statement
 * (excluding clauses that already resolve with 所以/因此/才).
 * @param {string} text
 */
/**
 * Detect genuine incomplete trailing causal setups ("……，因为……") lacking an immediate resolution
 * while leaving complete inverted causal sentences ("拼手速……，因为这个裤子我想改天好好剧透一下") intact.
 * @param {string} text
 */
export function hasTrailingBecauseClause(text) {
  const sourceText = String(text ?? '').trim();
  if (!sourceText) return false;
  const match = /[，,、]\s*因为([^。！？!?]{0,18})[。！？!?，,\s]*$/u.exec(sourceText);
  if (!match) return false;
  const after = match[1].trim();
  if (/(?:所以|因此|才)/u.test(after)) return false;
  const afterClean = after.replace(ALL_PUNCT_RE, '');
  const prefixClean = sourceText.slice(0, match.index).replace(ALL_PUNCT_RE, '');
  if (!afterClean.length) return true;
  if (/(?:的话|的时候|这个|那个|这种|那种|因为|但是|可是|而且|并且|所以|就是|它是|他是|我们|你们|大家|在专柜里?|这批|这款|这件)$/u.test(afterClean)) return true;
  if (/(?:便宜|划算|超值|好用|好看|舒服|合算|保真|不多|不够|有限|快没了|最后(?:一批|一次|一轮|一波)|只剩最后(?:\d+|[一二两三四五六七八九十]+)(?:件|单|个|盒|套)|真好|很厚|保暖|显瘦|显白|清货|清仓|亏本|赔钱|停产|断码|撤柜)$/u.test(afterClean)) return false;
  if (prefixClean.length < 4 || afterClean.length <= 6) return true;
  return false;
}

/**
 * Detect headless causal result prefixes (e.g. "才卖的/才做的/所以才") that cannot stand without a prior cause.
 * @param {string} text
 */
export function hasHeadlessCausalResultPrefix(text) {
  return /^(?:才卖的|才做的|才给的|才会|所以才|因此才|怪不得|难怪|之所以|正因为这样)/u.test(String(text ?? '').trim());
}

/**
 * Detect live-room public-screen interaction fillers (e.g. "买完了在公屏上告诉我，再给你说惊喜")
 * that work during a livestream but feel abrupt as sliced short-video endings.
 * @param {string} text
 */
export function isLiveInteractionPurchaseFiller(text) {
  return /(?:公屏上?(?:告诉我|扣|打|说)|买完了(?:在公屏)?告诉我|拍完了?(?:扣|打|告诉我)|再给你说惊喜|扣已拍|打已拍|扣个?[1一689])/u.test(String(text ?? ''));
}

/**
 * Detect soft audience-fit recommendations without urgent CTA signals (e.g. "包括法令纹、川字纹的人去买它").
 * @param {string} text
 */
export function isSoftAudienceRecommendation(text) {
  const sourceText = String(text ?? '');
  if (!/(?:包括|有).{1,18}的人(?:去买|可以买|去拍|买它)/u.test(sourceText)) return false;
  return !/(?:单|件|链接|小黄车|刷新|抢|改价|恢复|不会再有|抓紧|直接拍|赶紧拍|马上拍|321)/u.test(sourceText);
}

/**
 * Identify urgent limited-quota/time closing CTAs voiced by the host (e.g. "再贴300单，以后不会再有这个价格了").
 * @param {string} text
 */
export function isUrgentHostClosingCta(text) {
  const sourceText = String(text ?? '');
  if (!sourceText || isLiveInteractionPurchaseFiller(sourceText)) return false;
  return /(?:再贴\s*\d+\s*单|最后\s*\d+\s*(?:单|件|份)|以后不会再有这个价|错过今天|手慢无|抢完(?:就没了|恢复原价|下架)|直接去拍|刷新去拍|赶紧抢|在小黄车.*?(?:链接|拍)|手机.{0,4}调到最快|手速调到最快)/u.test(sourceText);
}

/**
 * Detect hard order/room-control directives (e.g. "不要占订单/一共500件.../一号链接直接拍/踢出未付款")
 * that must not be disguised as mid-roll `core` selling points.
 * @param {string} text
 */
export function hasHardOrderControlDirective(text) {
  return /(?:不要占订单|别占订单|不拍别占|抓紧(?:时间)?把?手机.{0,4}调到最快|手机.{0,4}调到最快|一号链接直接拍|二号链接直接拍|小黄车.{0,6}链接直接拍|一共\s*\d+\s*(?:件|单|份).{0,14}(?:抢完|占订单|没了|一定买)|踢出未付款|清未付款|清理未付款|不要拍完不付)/u.test(String(text ?? ''));
}

/**
 * Trim pure conversational filler cues or offscreen assistant/crew interjections at the start/end of a multi-cue candidate without harming emotion hooks, visual demos, or cited evidence.
 * @param {{ firstCue: number, lastCue: number, price?: { kind?: string, evidence?: number[] }, subject?: { evidence?: number[] } }} item
 * @param {Array<{ text: string, startMs?: number, endMs?: number, emotion?: string, events?: string[], volume?: number, speechRate?: number, speaker?: string, additions?: { emotion?: string, events?: string[], volume?: number, speechRate?: number, speaker?: string } }>} cues
 * @param {{ protectEmotion?: boolean, protectAction?: boolean, speakerStats?: ReturnType<typeof analyzeSpeakers> | null, hasWindowContext?: boolean }} [options]
 */
export function trimFillerBoundaryCues(item, cues, { protectEmotion = true, protectAction = true, speakerStats = null, hasWindowContext = false } = {}) {
  let firstCue = item.firstCue;
  let lastCue = item.lastCue;
  if (!Number.isInteger(firstCue) || !Number.isInteger(lastCue) || firstCue >= lastCue) {
    return { firstCue, lastCue, trimmedLeadingCount: 0, trimmedTrailingCount: 0, trimmedAssistantEvidence: false };
  }
  const protectedCues = new Set([
    ...(Array.isArray(item.price?.evidence) ? item.price.evidence : []),
    ...(Array.isArray(item.subject?.evidence) ? item.subject.evidence : []),
  ]);
  const canTrimCue = (/** @type {number} */ index) => {
    if (protectedCues.has(index)) return false;
    const cue = cues[index];
    if (!cue) return false;
    if (isOffscreenAssistantCue(cue, speakerStats)) return true;
    if (!isFillerText(cue.text)) return false;
    if (protectEmotion && detectEmotionHook(cue.text, [cue]).isEmotionHook) return false;
    if (protectAction && detectVisualActionCue(cue.text).actionProtected) return false;
    return true;
  };
  const canTrimProtectedAssistantBoundary = (/** @type {number} */ index, /** @type {number} */ nextFirst, /** @type {number} */ nextLast) => {
    if (nextFirst > nextLast) return false;
    const cue = cues[index];
    if (!cue || !isOffscreenAssistantCue(cue, speakerStats)) return false;
    const rem = cues.slice(nextFirst, nextLast + 1);
    if (!rem.some((c) => !isOffscreenAssistantCue(c, speakerStats))) return false;
    if (Array.isArray(item.price?.evidence) && item.price.evidence.length > 0) {
      const remPriceEv = item.price.evidence.filter((/** @type {number} */ i) => i >= nextFirst && i <= nextLast);
      const remHostPriceCues = remPriceEv
        .map((/** @type {number} */ i) => cues[i])
        .filter((c) => Boolean(c && !isOffscreenAssistantCue(c, speakerStats)));
      if (!remHostPriceCues.length) return false;
      if (item.price?.kind === 'current') {
        if (!hasEffectiveHostCurrentDealPrice(remHostPriceCues)) return false;
      } else if (!remHostPriceCues.some((c) => hasSpokenNumericPrice(String(c?.text ?? '')))) {
        return false;
      }
    }
    if (Array.isArray(item.subject?.evidence) && item.subject.evidence.length > 0 && !hasWindowContext) {
      const remSubjEv = item.subject.evidence.filter((/** @type {number} */ i) => i >= nextFirst && i <= nextLast);
      if (!remSubjEv.length) return false;
    }
    return true;
  };
  let trimmedLeadingCount = 0;
  let trimmedTrailingCount = 0;
  let trimmedAssistantEvidence = false;
  while (firstCue < lastCue) {
    if (canTrimCue(firstCue)) {
      firstCue += 1;
      trimmedLeadingCount += 1;
    } else if (protectedCues.has(firstCue) && canTrimProtectedAssistantBoundary(firstCue, firstCue + 1, lastCue)) {
      firstCue += 1;
      trimmedLeadingCount += 1;
      trimmedAssistantEvidence = true;
    } else {
      break;
    }
  }
  while (lastCue > firstCue) {
    if (canTrimCue(lastCue)) {
      lastCue -= 1;
      trimmedTrailingCount += 1;
    } else if (protectedCues.has(lastCue) && canTrimProtectedAssistantBoundary(lastCue, firstCue, lastCue - 1)) {
      lastCue -= 1;
      trimmedTrailingCount += 1;
      trimmedAssistantEvidence = true;
    } else {
      break;
    }
  }
  return { firstCue, lastCue, trimmedLeadingCount, trimmedTrailingCount, trimmedAssistantEvidence };
}

/**
 * Detect standalone backchannel / crew interjection phrases even when speaker diarization is disabled.
 * @param {string} text
 * @param {number} [durationMs]
 */
export function isStandaloneBackchannelClause(text, durationMs = 0) {
  const clean = cleanSpan(text).replace(ALL_PUNCT_RE, '');
  if (!clean) return true;
  if (durationMs > 1800) return false;
  if (EMOTION_PHRASE_RE.test(clean)) { EMOTION_PHRASE_RE.lastIndex = 0; return false; }
  EMOTION_PHRASE_RE.lastIndex = 0;
  return STANDALONE_BACKCHANNEL_RE.test(clean);
}

/**
 * Detect intra-sentence live-room crowd-control chatter or filler clauses that can be physically excised.
 * Preserves any clause containing price digits/terms, product attributes, emotion phrases, or visual demos.
 * @param {string} text
 */
export function isIntraControlOrFillerClause(text) {
  const clean = cleanSpan(text);
  if (!clean) return true;
  const compact = clean.replace(ALL_PUNCT_RE, '');
  if (!compact) return true;
  if (EMOTION_PHRASE_RE.test(compact)) { EMOTION_PHRASE_RE.lastIndex = 0; return false; }
  EMOTION_PHRASE_RE.lastIndex = 0;
  if (VISUAL_ACTION_RE.test(compact)) return false;
  if (INTRA_CONTROL_FILLER_RE.test(compact)) return true;
  if (STANDALONE_BACKCHANNEL_RE.test(compact)) return true;
  if (FILLER_EXACT_RE.test(clean)) return true;
  return false;
}

/**
 * Identify context-less short numeric quotes (e.g. "70。70。", "129块钱。") that must stay paired with a question/price anchor.
 * @param {string} text
 */
export function isHeadlessNumericQuote(text) {
  const compact = cleanSpan(text).replace(ALL_PUNCT_RE, '');
  if (!compact || compact.length > 12) return false;
  if (!/(?:\d|[零一二三四五六七八九十百千万])/u.test(compact)) return false;
  return /^(?:(?:只要|仅|就)?(?:[\d.]+|[零一二三四五六七八九十百千万两]+)(?:块钱?[\d零一二三四五六七八九]*|元|米|折)?)+$/u.test(compact);
}

/**
 * Identify rhetorical price questions or reference price anchors that pair with a following price drop.
 * @param {string} text
 */
export function isPriceQuestionOrAnchorText(text) {
  const source = String(text ?? '');
  if (/(?:多少钱|多少米|清了多少|卖多少|几折|猜一?猜.*多少)/u.test(source)) return true;
  const withoutMeasures = source.replace(MEASUREMENT_UNIT_RE, ' ');
  return /(?:原价|专柜价|专柜(?:里)?卖|平时卖?|市场价|今天.*清货|明天.*卖|四五百|五六百|\d+(?:\.\d+)?\s*(?:块钱?|元)的一?个)/u.test(withoutMeasures);
}

/**
 * Identify routine specification/color/length chatter that should rank below price-drop & high-emotion hooks for cut #1.
 * @param {string} text
 */
export function isRoutineParameterText(text) {
  const source = String(text ?? '');
  if (isPriceComparisonText(source) || isPriceQuestionOrAnchorText(source)) return false;
  if (detectEmotionHook(source).isEmotionHook) return false;
  return /(?:长度是|公分|厘米|尺码|主推颜色|颜色是?[黑白米红蓝绿]|均码|码数)/u.test(source);
}

/** @typedef {{ text: string, startMs: number, endMs: number }} WordToken */
/** @typedef {{ cueOffset: number, text: string, startMs: number, endMs: number, words: WordToken[], hasTerminalPunct: boolean, excised?: boolean, trimmedLead?: boolean, trimmedTrail?: boolean }} ClauseSpan */

/**
 * @param {Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }>} [words]
 * @param {number} [startMs]
 * @param {number} [endMs]
 * @returns {WordToken[]}
 */
function normalizeWordsInRange(words = [], startMs = 0, endMs = Number.MAX_SAFE_INTEGER) {
  /** @type {WordToken[]} */
  const out = [];
  for (const w of words) {
    const text = String(w?.text ?? w?.token ?? '');
    const s = Number.isFinite(w?.startMs) ? Number(w.startMs) : Math.round(Number(w?.start) * 1000);
    const e = Number.isFinite(w?.endMs) ? Number(w.endMs) : Math.round(Number(w?.end) * 1000);
    if (!text.trim() || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    if (s < startMs - 40 || e > endMs + 40) continue;
    out.push({ text, startMs: Math.max(startMs, s), endMs: Math.min(endMs, e) });
  }
  out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return out;
}

/** @param {WordToken[]} keptWords @param {boolean} [allowEdgeFillerOnShout] */
function stripLeadingTrailingWordTokens(keptWords, allowEdgeFillerOnShout = true) {
  if (keptWords.length < 2) return { words: keptWords, strippedLeading: /** @type {string[]} */ ([]), strippedTrailing: /** @type {string[]} */ ([]) };
  let head = 0;
  let tail = keptWords.length - 1;
  /** @type {string[]} */
  const strippedLeading = [];
  /** @type {string[]} */
  const strippedTrailing = [];
  if (allowEdgeFillerOnShout) {
    let advanced = true;
    while (head < tail && advanced) {
      advanced = false;
      const maxSpan = Math.min(8, tail - head);
      for (let len = maxSpan; len >= 1; len--) {
        const joined = keptWords.slice(head, head + len).map((w) => w.text).join('').replace(ALL_PUNCT_RE, '');
        if (joined && LEADING_FILLER_TOKEN_RE.test(joined)) {
          const nextTok = keptWords[head + len];
          const nextClean = nextTok ? String(nextTok.text ?? '').replace(ALL_PUNCT_RE, '') : '';
          const gapToNext = nextTok ? Math.max(0, nextTok.startMs - keptWords[head + len - 1].endMs) : Infinity;
          // Preserve verbs/pronouns when attached to an aspect or complement particle (e.g., "我说了..." -> keep "我说").
          if (/(?:说|看|都|对|好|来)$/u.test(joined) && /^[了过着的不没完到出起得住]/u.test(nextClean) && gapToNext < 180) {
            continue;
          }
          strippedLeading.push(joined);
          head += len;
          advanced = true;
          break;
        }
      }
    }
    let retreated = true;
    while (tail > head && retreated) {
      retreated = false;
      const maxSpan = Math.min(8, tail - head);
      for (let len = maxSpan; len >= 1; len--) {
        const joined = keptWords.slice(tail - len + 1, tail + 1).map((w) => w.text).join('').replace(ALL_PUNCT_RE, '');
        if (joined && (TRAILING_FILLER_TOKEN_RE.test(joined) || TRAILING_DANGLING_CONJ_RE.test(joined) || TRAILING_STUTTER_CLAUSE_RE.test(joined))) {
          strippedTrailing.unshift(joined);
          tail -= len;
          retreated = true;
          break;
        }
      }
    }
  }
  return { words: keptWords.slice(head, tail + 1), strippedLeading, strippedTrailing };
}

/**
 * Compute word-level millisecond trim bounds inside a candidate when word timestamps are present,
 * including multi-token filler matching (for single-char word tokenization) and natural 50/60ms breath padding.
 * @param {Array<{ startMs: number, endMs: number, text: string, emotion?: string, events?: string[], additions?: { emotion?: string, events?: string[] } }>} lines
 * @param {Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }>} [words]
 * @param {{ protectEmotion?: boolean, protectAction?: boolean, headPadMs?: number, tailPadMs?: number }} [options]
 */
export function computeWordLevelTrim(lines, words = [], {
  protectEmotion = true,
  protectAction = true,
  headPadMs = HEAD_BREATH_PAD_MS,
  tailPadMs = TAIL_BREATH_PAD_MS,
} = {}) {
  if (!Array.isArray(lines) || !lines.length || !Array.isArray(words) || !words.length) return null;
  const spanStart = Math.min(...lines.map((c) => c.startMs));
  const spanEnd = Math.max(...lines.map((c) => c.endMs));
  const spanText = lines.map((c) => c.text).join('');
  const emo = detectEmotionHook(spanText, lines);
  const hasPhraseOrAsrEmotion = emo.triggers.some((t) => t.startsWith('phrase:') || t.startsWith('asr:'));
  if (protectEmotion && hasPhraseOrAsrEmotion) return null;
  if (protectAction && detectVisualActionCue(spanText).actionProtected) return null;

  const normalized = normalizeWordsInRange(words, spanStart, spanEnd);
  if (normalized.length < 2) return null;

  const { words: kept, strippedLeading, strippedTrailing } = stripLeadingTrailingWordTokens(normalized, true);
  if (!strippedLeading.length && !strippedTrailing.length) return null;
  const trimmedText = kept.map((w) => w.text).join('').trim();
  if (cleanSpan(trimmedText).replace(ALL_PUNCT_RE, '').length < 2) return null;
  const firstKept = kept[0];
  const lastKept = kept[kept.length - 1];
  if (!firstKept || !lastKept) return null;
  const startMs = Math.max(spanStart, strippedLeading.length ? firstKept.startMs - headPadMs : firstKept.startMs);
  const endMs = Math.min(spanEnd, strippedTrailing.length ? lastKept.endMs + tailPadMs : lastKept.endMs);
  if (endMs <= startMs) return null;
  return {
    startMs,
    endMs,
    text: trimmedText,
    strippedLeading,
    strippedTrailing,
  };
}

/** @param {ClauseSpan} clause @param {number} maxMs @returns {ClauseSpan[]} */
function splitClauseWithPause(clause, maxMs) {
  const words = clause.words ?? [];
  if (words.length < 2 || (clause.endMs - clause.startMs) <= maxMs) return [clause];
  const totalStart = clause.startMs;
  const totalEnd = clause.endMs;
  const targetMid = totalStart + (totalEnd - totalStart) / 2;
  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 1; i < words.length; i++) {
    const leftDur = words[i - 1].endMs - totalStart;
    const rightDur = totalEnd - words[i].startMs;
    if (leftDur < MIN_CUT_DURATION_MS || rightDur < MIN_CUT_DURATION_MS) continue;
    const leftText = words.slice(0, i).map((w) => w.text).join('');
    if (hasDanglingTrailingConjunction(leftText) || hasTrailingStutterClause(leftText)) continue;
    const gap = Math.max(0, words[i].startMs - words[i - 1].endMs);
    const centerDist = Math.abs(((words[i - 1].endMs + words[i].startMs) / 2) - targetMid);
    const score = gap * 2 - centerDist * 0.25;
    if (score > bestScore) { bestScore = score; bestIdx = i; }
  }
  if (bestIdx <= 0) return [clause];
  const leftWords = words.slice(0, bestIdx);
  const rightWords = words.slice(bestIdx);
  const left = {
    ...clause,
    words: leftWords,
    text: leftWords.map((w) => w.text).join(''),
    startMs: leftWords[0].startMs,
    endMs: leftWords[leftWords.length - 1].endMs,
  };
  const right = {
    ...clause,
    words: rightWords,
    text: rightWords.map((w) => w.text).join(''),
    startMs: rightWords[0].startMs,
    endMs: rightWords[rightWords.length - 1].endMs,
  };
  return [...splitClauseWithPause(left, maxMs), ...splitClauseWithPause(right, maxMs)];
}

/**
 * @param {Array<{ startMs: number, endMs: number, text: string }>} lines
 * @param {Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }>} allWords
 * @returns {ClauseSpan[]}
 */
function alignClausesToWords(lines, allWords) {
  /** @type {ClauseSpan[]} */
  const clauses = [];
  for (let cueOffset = 0; cueOffset < lines.length; cueOffset++) {
    const line = lines[cueOffset];
    const rawText = String(line.text ?? '');
    const lineWords = normalizeWordsInRange(allWords, line.startMs, line.endMs);
    const rawClauses = rawText.split(/(?<=[。！？!?；;，,])/u).map((s) => s.trim()).filter(Boolean);
    if (!rawClauses.length) continue;
    if (lineWords.length < 2) {
      clauses.push({
        cueOffset,
        text: rawText,
        startMs: line.startMs,
        endMs: line.endMs,
        words: [],
        hasTerminalPunct: /[。！？!?；;]$/.test(rawText.trim()),
      });
      continue;
    }
    // Map each clause sequentially onto lineWords using character-length alignment
    // with exact first/last char synchronization where unambiguous.
    const cleanedClauses = rawClauses.map((part) => part.replace(ALL_PUNCT_RE, ''));
    const totalWordChars = lineWords.reduce((sum, w) => sum + w.text.replace(ALL_PUNCT_RE, '').length, 0);
    const totalClauseChars = cleanedClauses.reduce((sum, c) => sum + c.length, 0) || 1;
    let wordCursor = 0;
    let consumedClauseChars = 0;
    for (let idx = 0; idx < rawClauses.length; idx++) {
      const part = rawClauses[idx];
      const targetLen = cleanedClauses[idx].length;
      if (idx === rawClauses.length - 1 || wordCursor >= lineWords.length) {
        const slice = lineWords.slice(wordCursor);
        if (slice.length) {
          clauses.push({
            cueOffset,
            text: part,
            startMs: slice[0].startMs,
            endMs: slice[slice.length - 1].endMs,
            words: slice,
            hasTerminalPunct: /[。！？!?；;]$/.test(part),
          });
        }
        wordCursor = lineWords.length;
        continue;
      }
      consumedClauseChars += targetLen;
      const expectedCharPos = Math.round((consumedClauseChars / totalClauseChars) * totalWordChars);
      let acc = 0;
      for (let k = 0; k < wordCursor; k++) acc += lineWords[k].text.replace(ALL_PUNCT_RE, '').length;
      let endIdx = wordCursor;
      while (endIdx < lineWords.length - (rawClauses.length - 1 - idx) && acc < expectedCharPos) {
        acc += lineWords[endIdx].text.replace(ALL_PUNCT_RE, '').length;
        endIdx += 1;
      }
      // Fine-tune within ±2 tokens if exact suffix character matches
      const lastChar = cleanedClauses[idx].slice(-1);
      if (lastChar && endIdx > wordCursor) {
        for (const delta of [0, -1, 1, -2, 2]) {
          const cand = endIdx + delta;
          if (cand > wordCursor && cand <= lineWords.length - (rawClauses.length - 1 - idx)) {
            const tok = lineWords[cand - 1].text.replace(ALL_PUNCT_RE, '');
            if (tok.endsWith(lastChar)) { endIdx = cand; break; }
          }
        }
      }
      if (endIdx <= wordCursor) endIdx = Math.min(lineWords.length, wordCursor + 1);
      const slice = lineWords.slice(wordCursor, endIdx);
      wordCursor = endIdx;
      clauses.push({
        cueOffset,
        text: part,
        startMs: slice[0].startMs,
        endMs: slice[slice.length - 1].endMs,
        words: slice,
        hasTerminalPunct: /[。！？!?；;]$/.test(part),
      });
    }
  }
  return clauses;
}

/**
 * Physically split long segments (> maxCutMs) at natural clause/word boundaries,
 * excise intra-sentence crowd-control chatter & speakerless short backchannels,
 * strip boundary filler words with breath padding, and guarantee non-overlapping timestamps.
 *
 * @param {Array<{ startMs: number, endMs: number, text: string, emotion?: string, events?: string[], speaker?: string, acousticMismatch?: boolean, additions?: { emotion?: string, events?: string[], speaker?: string } }>} lines
 * @param {Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }>} [words]
 * @param {{ maxCutMs?: number, targetCutMs?: number, headPadMs?: number, tailPadMs?: number, isActionProtected?: boolean, speakerStats?: ReturnType<typeof analyzeSpeakers> | null, protectedCueOffsets?: Set<number> | null, preservePriceMicroFiller?: boolean }} [options]
 */
export function refineCandidateWithWords(lines, words = [], {
  maxCutMs = MAX_COMPOUND_CLAUSE_CUT_MS,
  targetCutMs = Number.MAX_SAFE_INTEGER,
  headPadMs = HEAD_BREATH_PAD_MS,
  tailPadMs = TAIL_BREATH_PAD_MS,
  isActionProtected = false,
  speakerStats = null,
  protectedCueOffsets = null,
  preservePriceMicroFiller = true,
} = {}) {
  if (!Array.isArray(lines) || !lines.length) return [];
  const rawStart = Math.min(...lines.map((c) => c.startMs));
  const rawEnd = Math.max(...lines.map((c) => c.endMs));
  const rawText = lines.reduce((t, c) => t + (/[A-Za-z]$/.test(t) && /^[A-Za-z]/.test(c.text) ? ' ' : '') + c.text, '');
  const hasWords = Array.isArray(words) && words.length > 0;
  const aligned = alignClausesToWords(lines, words);
  if (!aligned.length) return [];

  /** @type {string[]} */
  const strippedLeading = [];
  /** @type {string[]} */
  const strippedTrailing = [];
  /** @type {string[]} */
  const strippedInternal = [];

  // 1) Classify clauses & strip edge fillers / dangling conjunctions per clause
  /** @type {ClauseSpan[]} */
  const atomic = [];
  for (let idx = 0; idx < aligned.length; idx++) {
    const clause = aligned[idx];
    const dur = clause.endMs - clause.startMs;
    const cue = lines[clause.cueOffset];
    const isAssistant = isOffscreenAssistantCue(cue, speakerStats);
    const isProtectedPriceCue = Boolean(
      isAssistant
      && protectedCueOffsets instanceof Set
      && protectedCueOffsets.has(clause.cueOffset)
      && !OFFSCREEN_EXCLUSION_RE.test(clause.text)
      && !isStandaloneBackchannelClause(clause.text, dur)
      && hasNumericPriceDigit(clause.text),
    );
    const prevInSameCue = idx > 0 && aligned[idx - 1].cueOffset === clause.cueOffset ? aligned[idx - 1] : null;
    const nextInSameCue = idx < aligned.length - 1 && aligned[idx + 1].cueOffset === clause.cueOffset ? aligned[idx + 1] : null;
    const isPriceAdjacentMicroFiller = Boolean(
      preservePriceMicroFiller !== false
      && idx > 0 && idx < aligned.length - 1
      && !isAssistant
      && dur <= 300
      && cleanSpan(clause.text).replace(ALL_PUNCT_RE, '').length <= 2
      && ((prevInSameCue && hasNumericPriceDigit(prevInSameCue.text)) || (nextInSameCue && hasNumericPriceDigit(nextInSameCue.text))),
    );
    const isDanglingOnly = TRAILING_DANGLING_CONJ_RE.test(cleanSpan(clause.text))
      || (idx === aligned.length - 1 && TRAILING_STUTTER_CLAUSE_RE.test(cleanSpan(clause.text)));
    const clauseProtected = detectVisualActionCue(clause.text).actionProtected;
    const isFillerOrControl = (isAssistant && !isProtectedPriceCue) || isDanglingOnly || (!clauseProtected && !isPriceAdjacentMicroFiller && (
      isIntraControlOrFillerClause(clause.text)
      || isStandaloneBackchannelClause(clause.text, dur)
    ));
    if (isFillerOrControl) {
      if (!isAssistant) {
        if (idx === 0) strippedLeading.push(clause.text);
        else if (idx === aligned.length - 1) strippedTrailing.push(clause.text);
        else strippedInternal.push(clause.text);
      }
      atomic.push({ ...clause, excised: true });
      continue;
    }
    /** @type {ClauseSpan} */
    let workClause = { ...clause, excised: false, trimmedLead: false, trimmedTrail: false };
    if (workClause.words.length >= 2) {
      const trimmed = stripLeadingTrailingWordTokens(workClause.words, true);
      if (trimmed.strippedLeading.length || trimmed.strippedTrailing.length) {
        const cleanLeftText = trimmed.words.map((w) => w.text).join('').trim();
        if (cleanSpan(cleanLeftText).replace(ALL_PUNCT_RE, '').length >= 2) {
          if (trimmed.strippedLeading.length) {
            const leadTokens = trimmed.strippedLeading.filter((t) => t.replace(ALL_PUNCT_RE, '').length > 0);
            (idx === 0 ? strippedLeading : strippedInternal).push(...leadTokens);
          }
          if (trimmed.strippedTrailing.length) {
            const trailTokens = trimmed.strippedTrailing.filter((t) => t.replace(ALL_PUNCT_RE, '').length > 0);
            (idx === aligned.length - 1 ? strippedTrailing : strippedInternal).push(...trailTokens);
          }
          // Preserve trailing punctuation from clause.text when only leading tokens were stripped
          const punctSuffix = !trimmed.strippedTrailing.length ? (/([。！？!?；;，,]+)$/u.exec(clause.text)?.[1] ?? '') : '';
          workClause = {
            ...workClause,
            words: trimmed.words,
            text: cleanLeftText + punctSuffix,
            startMs: trimmed.words[0].startMs,
            endMs: trimmed.words[trimmed.words.length - 1].endMs,
            trimmedLead: trimmed.strippedLeading.length > 0,
            trimmedTrail: trimmed.strippedTrailing.length > 0,
          };
        }
      }
    }
    const hasBoundedCutLimit = Number.isFinite(maxCutMs) && maxCutMs < Number.MAX_SAFE_INTEGER;
    if (hasBoundedCutLimit && (workClause.endMs - workClause.startMs) > maxCutMs) {
      const subParts = splitClauseWithPause(workClause, maxCutMs);
      for (const sp of subParts) {
        if (sp.words.length >= 2) {
          const subTrim = stripLeadingTrailingWordTokens(sp.words, true);
          if (subTrim.strippedLeading.length || subTrim.strippedTrailing.length) {
            const subClean = subTrim.words.map((w) => w.text).join('').trim();
            if (cleanSpan(subClean).replace(ALL_PUNCT_RE, '').length >= 2) {
              if (subTrim.strippedLeading.length) strippedInternal.push(...subTrim.strippedLeading.filter((t) => t.replace(ALL_PUNCT_RE, '').length > 0));
              if (subTrim.strippedTrailing.length) (idx === aligned.length - 1 ? strippedTrailing : strippedInternal).push(...subTrim.strippedTrailing.filter((t) => t.replace(ALL_PUNCT_RE, '').length > 0));
              atomic.push({
                ...sp,
                words: subTrim.words,
                text: subClean,
                startMs: subTrim.words[0].startMs,
                endMs: subTrim.words[subTrim.words.length - 1].endMs,
                trimmedLead: sp.trimmedLead || subTrim.strippedLeading.length > 0,
                trimmedTrail: sp.trimmedTrail || subTrim.strippedTrailing.length > 0,
              });
              continue;
            }
          }
        }
        atomic.push(sp);
      }
    } else {
      atomic.push(workClause);
    }
  }

  // Filter out dangling condition prefixes (e.g. "如果能答应") if paired promise chatter was excised
  const finalAtomic = atomic.map((cl) => {
    if (!cl.excised && /^(?:如果(?:你|你们)?能答应|要是答应)/u.test(cleanSpan(cl.text)) && strippedLeading.some((s) => /答应/.test(s))) {
      strippedInternal.push(cl.text);
      return { ...cl, excised: true };
    }
    return cl;
  });

  // 2) Pack contiguous kept clauses without bridging across excised control/filler clauses, embedded urgent CTA clauses, or exceeding maxCutMs
  /** @type {Array<{ items: ClauseSpan[], startMs: number, endMs: number, isEmbeddedCta?: boolean }>} */
  const groups = [];
  /** @type {{ items: ClauseSpan[], startMs: number, endMs: number, isEmbeddedCta?: boolean } | null} */
  let current = null;
  const flush = () => { if (current) { groups.push(current); current = null; } };
  for (let i = 0; i < finalAtomic.length; i++) {
    const cl = finalAtomic[i];
    if (cl.excised) { flush(); continue; }
    const clIsEmbeddedCta = isEmbeddedUrgentCtaClause(cl.text);
    if (!current) {
      current = { items: [cl], startMs: cl.startMs, endMs: cl.endMs, isEmbeddedCta: clIsEmbeddedCta };
      continue;
    }
    if (Boolean(current.isEmbeddedCta) !== clIsEmbeddedCta) {
      flush();
      current = { items: [cl], startMs: cl.startMs, endMs: cl.endMs, isEmbeddedCta: clIsEmbeddedCta };
      continue;
    }
    const prev = current.items[current.items.length - 1];
    const curDur = current.endMs - current.startMs;
    const gapBetween = cl.startMs - prev.endMs;
    const combinedSpan = cl.endMs - current.startMs;
    const enforceDurationCap = Number.isFinite(maxCutMs) && maxCutMs < Number.MAX_SAFE_INTEGER;
    const enforceTargetCap = Number.isFinite(targetCutMs) && targetCutMs < Number.MAX_SAFE_INTEGER;
    const wouldExceedMax = enforceDurationCap && combinedSpan > maxCutMs;
    const wouldExceedTarget = enforceTargetCap && hasWords && !isActionProtected && combinedSpan > targetCutMs && curDur >= TARGET_CUT_MIN_MS;
    const wouldExceedTargetAfterSentence = enforceTargetCap && hasWords && prev.hasTerminalPunct && combinedSpan > targetCutMs;
    const largePause = enforceTargetCap && gapBetween >= 1100;
    if (wouldExceedMax || wouldExceedTarget || wouldExceedTargetAfterSentence || largePause) {
      flush();
      current = { items: [cl], startMs: cl.startMs, endMs: cl.endMs, isEmbeddedCta: clIsEmbeddedCta };
    } else {
      current.items.push(cl);
      current.endMs = Math.max(current.endMs, cl.endMs);
    }
  }
  flush();
  if (!groups.length) return [];

  // Post-pack guard: ensure no group ends with a dangling conjunction or aborted stutter clause
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    while (g.items.length > 1) {
      const tailText = cleanSpan(g.items[g.items.length - 1].text);
      if (!TRAILING_DANGLING_CONJ_RE.test(tailText) && !TRAILING_STUTTER_CLAUSE_RE.test(tailText)) break;
      const tailCl = g.items.pop();
      if (!tailCl) break;
      g.endMs = Math.max(...g.items.map((x) => x.endMs));
      if (gIdx === groups.length - 1) strippedTrailing.unshift(tailCl.text);
      else strippedInternal.push(tailCl.text);
    }
  }

  // Drop incomplete causal setups and aborted tiny filler-split stubs from sibling groups
  const formatGroupText = (/** @type {{ items: Array<{ text: string }> }} */ g) => g.items.map((item) => item.text).reduce((/** @type {string} */ acc, /** @type {string} */ s) =>
    !acc ? s : acc + (/[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(s) ? ' ' : /[。！？!?；;，,]$/.test(acc) ? '' : '，') + s, '').trim();
  const totalOrigGroups = groups.length;
  const origIndices = groups.map((_, idx) => idx);
  let droppedSiblingGroups = 0;
  if (groups.length > 1) {
    const guardFns = { hasExplicitPriceSignal, hasExplicitPurchaseSignal, isAttachedSpecOfferPatch, isActionProtected: (/** @type {string} */ t) => detectVisualActionCue(t).actionProtected || detectVisualPayoffTrigger(t).hasVisualPayoffTrigger };
    for (let gIdx = groups.length - 1; gIdx >= 0; gIdx--) {
      const g = groups[gIdx];
      if (hasIncompleteCausalSetup(formatGroupText(g)) || isAbortedSplitFragment(formatGroupText(g), g.endMs - g.startMs, guardFns)) {
        droppedSiblingGroups += 1;
        groups.splice(gIdx, 1);
        origIndices.splice(gIdx, 1);
      }
    }
    if (!groups.length) return [];
  }

  // If no modifications occurred at all and original span <= maxCutMs, return unmodified verbatim single segment
  const totalRemoved = strippedLeading.length + strippedTrailing.length + strippedInternal.length;
  if (groups.length === 1 && droppedSiblingGroups === 0 && totalRemoved === 0 && (rawEnd - rawStart) <= maxCutMs) {
    return [{
      startMs: rawStart,
      endMs: rawEnd,
      text: rawText,
      firstCueOffset: 0,
      lastCueOffset: lines.length - 1,
      mode: 'exact',
      strippedLeading,
      strippedTrailing,
      strippedInternal,
    }];
  }

  // 3) Compute natural padded cut bounds per group, guaranteed strictly non-overlapping inside [rawStart, rawEnd]
  const hasSplit = (groups.length + droppedSiblingGroups) > 1;
  const rawResults = groups.map((g, gIdx) => {
    const first = g.items[0];
    const last = g.items[g.items.length - 1];
    const prevEnd = gIdx > 0 ? groups[gIdx - 1].endMs : rawStart;
    const nextStart = gIdx < groups.length - 1 ? groups[gIdx + 1].startMs : rawEnd;
    const hasDroppedBefore = origIndices[gIdx] > (gIdx > 0 ? origIndices[gIdx - 1] + 1 : 0);
    const hasDroppedAfter = (gIdx < groups.length - 1 ? origIndices[gIdx + 1] : totalOrigGroups) > origIndices[gIdx] + 1;
    const needHeadPad = g.startMs > rawStart && (first.trimmedLead || gIdx > 0 || hasDroppedBefore || strippedLeading.length > 0);
    const needTailPad = g.endMs < rawEnd && (last.trimmedTrail || gIdx < groups.length - 1 || hasDroppedAfter || strippedTrailing.length > 0);
    const minAllowedStart = gIdx === 0 ? rawStart : Math.floor((prevEnd + g.startMs) / 2);
    const maxAllowedEnd = gIdx === groups.length - 1 ? rawEnd : Math.ceil((g.endMs + nextStart) / 2);
    let cutStart = needHeadPad ? Math.max(minAllowedStart, g.startMs - headPadMs) : g.startMs;
    let cutEnd = needTailPad ? Math.min(maxAllowedEnd, g.endMs + tailPadMs) : g.endMs;
    if ((cutEnd - cutStart) > maxCutMs) {
      cutStart = Math.max(rawStart, g.startMs);
      cutEnd = Math.min(rawEnd, g.endMs);
    }
    let text = formatGroupText(g);
    if ((gIdx === groups.length - 1 && strippedTrailing.length > 0) || g.items[g.items.length - 1]?.trimmedTrail || g.isEmbeddedCta || (groups.length > 1 && gIdx < groups.length - 1) || hasDroppedAfter) {
      text = text.replace(/[，,、]+$/u, '').trim();
    }
    return {
      startMs: cutStart,
      endMs: Math.max(cutStart + 1, cutEnd),
      text,
      firstCueOffset: Math.min(...g.items.map((x) => x.cueOffset)),
      lastCueOffset: Math.max(...g.items.map((x) => x.cueOffset)),
      mode: hasSplit && strippedInternal.length ? 'split-and-excised'
        : hasSplit ? 'split-long-sentence'
        : strippedInternal.length ? 'split-and-excised'
        : totalRemoved > 0 ? 'word-trimmed'
        : 'exact',
      ...(g.isEmbeddedCta ? { isEmbeddedCta: true } : {}),
      hasWordTimestamps: hasWords,
      strippedLeading,
      strippedTrailing,
      strippedInternal,
    };
  });
  for (let i = 1; i < rawResults.length; i++) {
    if (rawResults[i].startMs < rawResults[i - 1].endMs) {
      rawResults[i].startMs = rawResults[i - 1].endMs;
      if (rawResults[i].endMs <= rawResults[i].startMs) rawResults[i].endMs = rawResults[i].startMs + 1;
    }
  }
  return rawResults;
}

/**
 * Detect genuine price signal in text after stripping physical measurement units (like "62公分").
 * @param {string} text
 */
export function hasExplicitPriceSignal(text) {
  const stripped = String(text ?? '').replace(MEASUREMENT_UNIT_RE, ' ');
  return /(?:\d+(?:\.\d+)?\s*(?:块钱?|元|折|米)|只收|包装钱|原价|现价|特价|改价|降价|清货|破价|到手|一百|二百|三百|四百|五百|一二|多少钱|多少米)/u.test(stripped)
    || /\d{2,}/u.test(stripped)
    // ASR often writes prices in Chinese numerals: 三十九元 / 六十九块钱 / 九块九 (but not 一块儿 / 一块布).
    || /(?:[零一二两三四五六七八九十百千万]{2,}\s*(?:块钱?|元|毛)|[一二两三四五六七八九十]\s*(?:块钱|元)|[一二两三四五六七八九]块[一二三四五六七八九])/u.test(stripped)
    || hasNumericPriceDigit(text);
}

/**
 * Detect whether text states a concrete numeric price digit (excluding order counts like "300单/500件" or vague "这么便宜/只收包装钱").
 * @param {string} text
 */
export function hasNumericPriceDigit(text) {
  return hasSpokenNumericPrice(text);
}

/**
 * Detect explicit order/CTA cues so split non-CTA sub-cuts do not spuriously inherit `purchase`.
 * @param {string} text
 */
export function hasExplicitPurchaseSignal(text) {
  return /(?:去拍|直接拍|赶紧拍|快拍|抢|下单|锁单|占订单|小黄车|一号链接|二号链接|链接|上车|手速|调到最快|准备|321|拍下|买它|买黑|冲|带走|刷新去拍|付款|只留前)/u.test(String(text ?? ''));
}

const PHYSICAL_CUT_MODES = new Set(['word-trimmed', 'split-long-sentence', 'split-and-excised']);
const VALID_STRIPPED_EDGE = (/** @type {string} */ s, /** @type {boolean} */ leading) => {
  const clean = cleanSpan(s).replace(ALL_PUNCT_RE, '');
  if (!clean) return false;
  return (leading
    ? LEADING_FILLER_TOKEN_RE.test(clean)
    : (TRAILING_FILLER_TOKEN_RE.test(clean) || TRAILING_DANGLING_CONJ_RE.test(clean) || TRAILING_STUTTER_CLAUSE_RE.test(clean)))
    || INTRA_CONTROL_FILLER_RE.test(clean)
    || STANDALONE_BACKCHANNEL_RE.test(clean)
    || FILLER_EXACT_RE.test(clean);
};

/**
 * Verify a candidate's timestamps & text against its underlying subtitle cues, accepting
 * exact cue boundaries/text, audited `details.granularity.physicalCut` records, or audited
 * `details.granularity.visualPayoff` extensions (where `endMs` extends 500–2500ms past `baseEndMs`
 * up to `MAX_VISUAL_PAYOFF_CUT_MS` for visual demonstration fulfillment).
 * @param {{ startMs?: number, endMs?: number, text?: string, details?: any }} candidate
 * @param {Array<{ startMs: number, endMs: number, text: string }>} lines
 * @param {Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }> | null} [words]
 * @param {{ maxDurationMs?: number | null }} [options]
 * @returns {{ valid: boolean, reason?: 'BOUNDARY_UNVERIFIED' | 'QUOTE_MISMATCH' }}
 */
export function isVerifiedPhysicalCut(candidate, lines, words = undefined, options = {}) {
  if (!candidate || !Array.isArray(lines) || !lines.length) return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
  const maxDurationMs = Number.isFinite(options?.maxDurationMs) ? Number(options.maxDurationMs) : null;
  const vp = candidate.details?.granularity?.visualPayoff;
  if (vp !== undefined) {
    if (
      !vp || typeof vp !== 'object' || Array.isArray(vp)
      || !VISUAL_PAYOFF_RE.test(String(candidate.text ?? ''))
      || !Number.isSafeInteger(vp.baseEndMs)
      || !Number.isSafeInteger(vp.extendedEndMs)
      || !Number.isSafeInteger(vp.extensionMs)
      || candidate.endMs !== vp.extendedEndMs
      || vp.extensionMs !== vp.extendedEndMs - vp.baseEndMs
      || vp.extensionMs < 500 || vp.extensionMs > 2500
      || !Number.isSafeInteger(candidate.startMs)
      || Number(vp.baseEndMs) <= Number(candidate.startMs)
      || (Number(candidate.endMs) - Number(candidate.startMs)) > MAX_VISUAL_PAYOFF_CUT_MS
    ) {
      return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
    }
    const nextGranularity = { ...(candidate.details?.granularity ?? {}) };
    delete nextGranularity.visualPayoff;
    const nextDetails = { ...(candidate.details ?? {}) };
    if (Object.keys(nextGranularity).length) nextDetails.granularity = nextGranularity;
    else delete nextDetails.granularity;
    return isVerifiedPhysicalCut({ ...candidate, endMs: vp.baseEndMs, details: nextDetails }, lines, words, options);
  }
  const rawStart = Math.min(...lines.map((c) => c.startMs));
  const rawEnd = Math.max(...lines.map((c) => c.endMs));
  const rawText = lines.reduce((text, line) => text + (/[A-Za-z]$/.test(text) && /^[A-Za-z]/.test(line.text) ? ' ' : '') + line.text, '');
  if (maxDurationMs !== null && typeof candidate.startMs === 'number' && typeof candidate.endMs === 'number'
    && Number.isFinite(candidate.startMs) && Number.isFinite(candidate.endMs)
    && (candidate.endMs - candidate.startMs) > maxDurationMs) {
    return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
  }
  if (candidate.startMs === rawStart && candidate.endMs === rawEnd && candidate.text === rawText) {
    return { valid: true };
  }
  const pc = candidate.details?.granularity?.physicalCut;
  if (!pc || typeof pc !== 'object') {
    if (candidate.startMs === rawStart && candidate.endMs === rawEnd && candidate.text !== rawText) {
      return { valid: false, reason: 'QUOTE_MISMATCH' };
    }
    return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
  }
  if (
    !PHYSICAL_CUT_MODES.has(pc.mode)
    || pc.sourceStartMs !== rawStart
    || pc.sourceEndMs !== rawEnd
    || pc.sourceText !== rawText
    || candidate.startMs !== pc.cutStartMs
    || candidate.endMs !== pc.cutEndMs
    || candidate.text !== pc.cutText
    || !Number.isSafeInteger(candidate.startMs)
    || !Number.isSafeInteger(candidate.endMs)
    || candidate.startMs === undefined
    || candidate.endMs === undefined
    || candidate.startMs < rawStart
    || candidate.endMs > rawEnd
    || (candidate.endMs - candidate.startMs) < 250
  ) {
    return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
  }
  const normCut = String(candidate.text ?? '').replace(ALL_PUNCT_RE, '');
  const normRaw = rawText.replace(ALL_PUNCT_RE, '');
  if (normCut.length < 2) return { valid: false, reason: 'QUOTE_MISMATCH' };
  const isContiguousSlice = normRaw.includes(normCut);
  if (pc.mode === 'word-trimmed') {
    const leadList = Array.isArray(pc.strippedLeading) ? pc.strippedLeading : [];
    const trailList = Array.isArray(pc.strippedTrailing) ? pc.strippedTrailing : [];
    if (leadList.some((/** @type {string} */ s) => !VALID_STRIPPED_EDGE(s, true))
      || trailList.some((/** @type {string} */ s) => !VALID_STRIPPED_EDGE(s, false))) {
      return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
    }
    const rebuilt = leadList.join('').replace(ALL_PUNCT_RE, '') + normCut + trailList.join('').replace(ALL_PUNCT_RE, '');
    if (rebuilt !== normRaw) return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
  } else {
    const internalList = Array.isArray(pc.strippedInternal) ? pc.strippedInternal : [];
    const leadList = Array.isArray(pc.strippedLeading) ? pc.strippedLeading : [];
    const trailList = Array.isArray(pc.strippedTrailing) ? pc.strippedTrailing : [];
    if (leadList.some((/** @type {string} */ s) => !VALID_STRIPPED_EDGE(s, true))
      || trailList.some((/** @type {string} */ s) => !VALID_STRIPPED_EDGE(s, false))
      || (!isContiguousSlice && internalList.some((/** @type {string} */ s) => !VALID_STRIPPED_EDGE(s, true) && !VALID_STRIPPED_EDGE(s, false)))) {
      return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
    }
    if (!isContiguousSlice) {
      // Match normCut onto contiguous blocks inside normRaw and ensure every skipped internal slice
      // is explicitly declared in strippedInternal (and validated as filler/backchannel/control).
      const expectedGaps = internalList.map((/** @type {string} */ s) => s.replace(ALL_PUNCT_RE, '')).filter(Boolean);
      const leadPrefix = leadList.join('').replace(ALL_PUNCT_RE, '');
      let rawCursor = 0;
      let cutCursor = 0;
      let gapMatchIdx = 0;
      while (cutCursor < normCut.length) {
        let anchor = '';
        let foundAt = -1;
        if (cutCursor === 0 && leadPrefix && normRaw.startsWith(leadPrefix) && normCut[0] === normRaw[leadPrefix.length]) {
          anchor = normCut[0];
          foundAt = leadPrefix.length;
        } else if (normRaw[rawCursor] === normCut[cutCursor]) {
          anchor = normCut[cutCursor];
          foundAt = rawCursor;
        } else if (cutCursor > 0 && gapMatchIdx < expectedGaps.length && normRaw.startsWith(expectedGaps[gapMatchIdx], rawCursor)) {
          const skipLen = expectedGaps[gapMatchIdx].length;
          if (normRaw[rawCursor + skipLen] === normCut[cutCursor]) {
            anchor = normCut[cutCursor];
            foundAt = rawCursor + skipLen;
          }
        }
        if (foundAt < 0) {
          // Find earliest match starting at or after rawCursor (longest prefix among earliest positions)
          const maxAnchorLen = Math.min(4, normCut.length - cutCursor);
          let bestPos = Infinity;
          let bestAnchor = '';
          for (let len = maxAnchorLen; len >= 1; len--) {
            const probe = normCut.slice(cutCursor, cutCursor + len);
            const idx = normRaw.indexOf(probe, rawCursor);
            if (idx >= 0 && idx < bestPos) {
              bestPos = idx;
              bestAnchor = probe;
            }
          }
          if (Number.isFinite(bestPos)) {
            foundAt = bestPos;
            anchor = bestAnchor;
          }
        }
        if (foundAt < 0) return { valid: false, reason: 'QUOTE_MISMATCH' };
        if (cutCursor > 0 && foundAt > rawCursor) {
          const gap = normRaw.slice(rawCursor, foundAt);
          if (!expectedGaps.length) return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
          let remainingGap = gap;
          while (remainingGap.length > 0 && gapMatchIdx < expectedGaps.length) {
            if (remainingGap.startsWith(expectedGaps[gapMatchIdx])) {
              remainingGap = remainingGap.slice(expectedGaps[gapMatchIdx].length);
            }
            gapMatchIdx += 1;
          }
          if (remainingGap.length > 0) return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
        }
        let matchedLen = anchor.length;
        while (
          cutCursor + matchedLen < normCut.length
          && foundAt + matchedLen < normRaw.length
          && normCut[cutCursor + matchedLen] === normRaw[foundAt + matchedLen]
        ) {
          matchedLen += 1;
        }
        rawCursor = foundAt + matchedLen;
        cutCursor += matchedLen;
      }
    }
  }
  const coveringWords = Array.isArray(words)
    ? words.filter((w) => {
      const ws = Number(w?.startMs ?? w?.start);
      const we = Number(w?.endMs ?? w?.end);
      return Number.isFinite(ws) && Number.isFinite(we) && typeof (w?.text ?? w?.token) === 'string' && we > rawStart && ws < rawEnd;
    })
    : [];
  if (coveringWords.length > 0) {
    const isShortAction = detectVisualActionCue(rawText).actionProtected;
    const matchesSegment = (/** @type {any} */ seg) => seg.startMs === candidate.startMs
      && seg.endMs === candidate.endMs
      && seg.text === candidate.text
      && (seg.mode === pc.mode || (isContiguousSlice && pc.mode === 'split-and-excised' && seg.mode === 'split-long-sentence'));
    const authoritative = refineCandidateWithWords(lines, coveringWords, { isActionProtected: isShortAction });
    if (!authoritative.some(matchesSegment)) {
      const legacyAuth = Array.isArray(pc.strippedInternal) && pc.strippedInternal.length
        ? refineCandidateWithWords(lines, coveringWords, { isActionProtected: isShortAction, preservePriceMicroFiller: false })
        : [];
      if (!legacyAuth.some(matchesSegment)) {
        return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
      }
    }
    return { valid: true };
  }
  // Without authoritative word timestamps, no physicalCut mode can reconstruct sub-cue timings;
  // only allow exact contiguous whole-cue slices of `lines`.
  let matchesExactCueSlice = false;
  for (let i = 0; i < lines.length && !matchesExactCueSlice; i++) {
    for (let j = i; j < lines.length; j++) {
      const sub = lines.slice(i, j + 1);
      const subStart = Math.min(...sub.map((c) => c.startMs));
      const subEnd = Math.max(...sub.map((c) => c.endMs));
      const subText = sub.reduce((text, line) => text + (/[A-Za-z]$/.test(text) && /^[A-Za-z]/.test(line.text) ? ' ' : '') + line.text, '');
      if (candidate.startMs === subStart && candidate.endMs === subEnd && candidate.text === subText) {
        matchesExactCueSlice = true;
        break;
      }
    }
  }
  if (!matchesExactCueSlice) return { valid: false, reason: 'BOUNDARY_UNVERIFIED' };
  return { valid: true };
}

/**
 * Identify price-comparison / price-drop anchor statements suitable for top-priority hooks.
 * @param {string} text
 * @param {string[]} [roles]
 */
export function isPriceComparisonText(text, roles = []) {
  const sourceText = String(text ?? '');
  const stripped = sourceText.replace(MEASUREMENT_UNIT_RE, ' ');
  if (!roles.includes('price') && !roles.includes('offer') && !/\d/u.test(stripped) && !/(?:多少钱|多少米|清了多少|四五百|五六百)/u.test(stripped)) return false;
  return PRICE_COMPARISON_RE.test(stripped);
}

/**
 * Classify `core` candidates into `'primary'` (core buying reason) vs `'secondary'` (supplementary detail/angle).
 * Respects any explicit `coreTier` already present on candidate composition metadata.
 * @param {Array<{ id: string, text: string, startMs?: number, tags?: string[], details?: any }>} candidates
 * @returns {Map<string, 'primary' | 'secondary'>}
 */
export function classifyCoreTiers(candidates = []) {
  const result = new Map();
  const cores = candidates.filter((c) => {
    const roles = c?.details?.composition?.roles ?? [];
    return roles.includes('core') || c?.tags?.includes('卖点');
  });
  if (!cores.length) return result;

  const scored = cores.map((c, index) => {
    const explicit = c?.details?.composition?.coreTier;
    const text = String(c?.text ?? '');
    const roles = c?.details?.composition?.roles ?? [];
    const primaryHits = text.match(new RegExp(PRIMARY_CORE_RE.source, 'gu'))?.length ?? 0;
    const secondaryHits = text.match(new RegExp(SECONDARY_CORE_RE.source, 'gu'))?.length ?? 0;
    let score = primaryHits * 3 - secondaryHits * 2;
    if (roles.includes('intro')) score += 1;
    if (roles.includes('pain')) score += 1;
    const topicKey = cleanSpan(text).replace(/[0-9a-zA-Z]+/gu, '#').slice(0, 14) || c.id;
    return { id: c.id, index, startMs: c.startMs ?? index, explicit, score, topicKey };
  });

  const hasExplicitPrimary = scored.some((item) => item.explicit === 'primary');
  const maxPrimaryTopics = scored.length >= 4 ? 2 : 1;
  const rankedTopics = [...scored]
    .sort((a, b) => b.score - a.score || a.startMs - b.startMs || a.index - b.index);
  const primaryTopics = new Set();
  if (!hasExplicitPrimary) {
    for (const item of rankedTopics) {
      if (item.explicit === 'secondary') continue;
      if (primaryTopics.size >= maxPrimaryTopics) break;
      primaryTopics.add(item.topicKey);
    }
  }

  for (const item of scored) {
    if (item.explicit === 'primary' || item.explicit === 'secondary') {
      result.set(item.id, item.explicit);
    } else if (hasExplicitPrimary) {
      result.set(item.id, 'secondary');
    } else {
      result.set(item.id, primaryTopics.has(item.topicKey) ? 'primary' : 'secondary');
    }
  }
  return result;
}

export const ZERO_GAP_MERGE_MAX_MS = 650;

/**
 * Merge adjacent clips in a composition plan when they are contiguous or separated by
 * `<= 650ms` in the same source/interval with zero excised filler words, chatter, or
 * assistant interjections inside the gap (using Doubao word-level ASR timestamps).
 *
 * @template {{
 *   candidateId: string,
 *   parentCandidateId?: string,
 *   candidateIds?: string[],
 *   sourceId: string,
 *   assetPath?: string,
 *   startMs: number,
 *   endMs: number,
 *   text: string,
 *   tags?: string[],
 *   roles?: string[],
 *   coreIds?: string[],
 *   cueRange?: [number, number],
 *   parentCueRange?: [number, number],
 *   conditions?: Record<string, any>,
 *   audioTrimmed?: boolean,
 * }} T
 * @param {T[]} clips
 * @param {{
 *   words?: Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }>,
 *   cues?: Array<{ text?: string, startMs?: number, endMs?: number, speaker?: string, acousticMismatch?: boolean, additions?: { speaker?: string } }>,
 *   speakerStats?: ReturnType<typeof analyzeSpeakers> | null,
 *   candidatesById?: Map<string, any> | null,
 *   maxGapMs?: number,
 *   maxTotalDurationMs?: number,
 *   maxClipDurationMs?: number,
 *   maxExtendedClipDurationMs?: number,
 * }} [options]
 * @returns {T[]}
 */
export function mergeAdjacentCleanClips(clips, {
  words = [],
  cues = [],
  speakerStats = null,
  candidatesById = null,
  maxGapMs = ZERO_GAP_MERGE_MAX_MS,
  maxTotalDurationMs = Infinity,
  maxClipDurationMs = Infinity,
  maxExtendedClipDurationMs = 12000,
} = {}) {
  if (!Array.isArray(clips) || clips.length <= 1) return clips;
  const hasWordTimings = Array.isArray(words) && words.length > 0;
  const normalizedWords = /** @type {Array<{ startMs: number, endMs: number }>} */ (hasWordTimings
    ? words.map((w) => {
      const wText = String(w?.text ?? w?.token ?? '').replace(ALL_PUNCT_RE, '').trim();
      const s = Number.isFinite(w?.startMs) ? Number(w.startMs) : Math.round(Number(w?.start) * 1000);
      const e = Number.isFinite(w?.endMs) ? Number(w.endMs) : Math.round(Number(w?.end) * 1000);
      return wText && Number.isFinite(s) && Number.isFinite(e) && e > s ? { startMs: s, endMs: e } : null;
    }).filter(Boolean)
    : []);

  let totalDurationMs = clips.reduce((sum, clip) => sum + (clip.endMs - clip.startMs), 0);

  /** @param {any} prev @param {any} next */
  const canMergePair = (prev, next) => {
    if (!prev || !next) return false;
    if (prev.sourceId !== next.sourceId) return false;
    if ((prev.assetPath ?? null) !== (next.assetPath ?? null)) return false;
    const prevCand = candidatesById?.get(prev.candidateIds?.at(-1) ?? prev.candidateId);
    const nextCand = candidatesById?.get(next.candidateIds?.[0] ?? next.candidateId);
    if (next.closingMicroPairHead === true && !prev.roles?.some((/** @type {string} */ r) => r === 'price' || r === 'offer')) {
      return false;
    }
    if (prevCand?.intervalId && nextCand?.intervalId && prevCand.intervalId !== nextCand.intervalId) return false;
    const gapMs = next.startMs - prev.endMs;
    const pairMaxGapMs = Math.max(maxGapMs, Number(next.closingMicroBoundGapMs) || 0);
    if (!Number.isFinite(gapMs) || gapMs < 0 || gapMs > pairMaxGapMs) return false;
    if (totalDurationMs + gapMs > maxTotalDurationMs) return false;
    if (Number.isFinite(maxClipDurationMs)) {
      const isExtended = Boolean(prev.visualPayoffExtended || next.visualPayoffExtended);
      const effectiveCap = isExtended ? Math.max(maxClipDurationMs, maxExtendedClipDurationMs) : maxClipDurationMs;
      if ((next.endMs - prev.startMs) > effectiveCap) return false;
    }
    if (gapMs === 0) return true;
    if (!normalizedWords.length) return false;

    // 1) Reject merge if any non-punctuation word falls inside the source gap
    for (const w of normalizedWords) {
      const mid = (w.startMs + w.endMs) / 2;
      if ((mid > prev.endMs && mid < next.startMs) || (w.startMs < next.startMs - 30 && w.endMs > prev.endMs + 30)) {
        return false;
      }
    }
    // 2) Reject merge if physical trimming explicitly excised edge filler around the gap
    if (prevCand?.details?.granularity?.physicalCut?.strippedTrailing?.length) return false;
    if (nextCand?.details?.granularity?.physicalCut?.strippedLeading?.length) return false;
    // 3) Reject merge if any cue inside the gap is an offscreen assistant or non-empty text
    for (const cue of cues ?? []) {
      const cueStart = Number(cue?.startMs), cueEnd = Number(cue?.endMs);
      if (!Number.isFinite(cueStart) || !Number.isFinite(cueEnd)) continue;
      if (cueEnd <= prev.endMs || cueStart >= next.startMs) continue;
      if (isOffscreenAssistantCue(cue, speakerStats)) return false;
      if (cueStart >= prev.endMs && cueEnd <= next.startMs && cleanSpan(cue.text).replace(ALL_PUNCT_RE, '').length > 0) {
        return false;
      }
    }
    return true;
  };

  /** @type {Array<any>} */
  const merged = [];
  for (const rawClip of clips) {
    const clip = {
      ...rawClip,
      candidateIds: [...(rawClip.candidateIds ?? [rawClip.candidateId])],
      roles: [...(rawClip.roles ?? [])],
      tags: [...(rawClip.tags ?? [])],
      coreIds: [...(rawClip.coreIds ?? [])],
      ...(Array.isArray(rawClip.cueRange) ? { cueRange: [...rawClip.cueRange] } : {}),
      ...(Array.isArray(rawClip.parentCueRange) ? { parentCueRange: [...rawClip.parentCueRange] } : {}),
      ...(rawClip.conditions ? { conditions: { ...rawClip.conditions } } : {}),
    };
    const prev = merged[merged.length - 1];
    if (prev && canMergePair(prev, clip)) {
      const gapMs = clip.startMs - prev.endMs;
      totalDurationMs += gapMs;
      const prevText = String(prev.text ?? '').trim();
      const nextText = String(clip.text ?? '').trim();
      const sep = !prevText || !nextText ? ''
        : /[A-Za-z0-9]$/.test(prevText) && /^[A-Za-z0-9]/.test(nextText) ? ' '
        : /[。！？!?；;，,]$/.test(prevText) ? '' : '，';
      prev.endMs = clip.endMs;
      prev.text = `${prevText}${sep}${nextText}`;
      prev.candidateIds = [...new Set([...prev.candidateIds, ...clip.candidateIds])];
      prev.roles = [...new Set([...prev.roles, ...clip.roles])];
      prev.tags = [...new Set([...prev.tags, ...clip.tags])];
      prev.coreIds = [...new Set([...prev.coreIds, ...clip.coreIds])];
      if (Array.isArray(prev.cueRange) && Array.isArray(clip.cueRange)) {
        prev.cueRange = [Math.min(prev.cueRange[0], clip.cueRange[0]), Math.max(prev.cueRange[1], clip.cueRange[1])];
      }
      if (Array.isArray(prev.parentCueRange) && Array.isArray(clip.parentCueRange)) {
        prev.parentCueRange = [Math.min(prev.parentCueRange[0], clip.parentCueRange[0]), Math.max(prev.parentCueRange[1], clip.parentCueRange[1])];
      }
      if (clip.conditions) prev.conditions = { ...(prev.conditions ?? {}), ...clip.conditions };
      if (clip.audioTrimmed) prev.audioTrimmed = true;
      /** @type {any} */ (prev).zeroGapMerged = true;
    } else {
      merged.push(clip);
    }
  }
  return merged.map(({ closingMicroBoundGapMs, closingMicroPairHead, closingMicroBoundWithPrevPurchase, ...clip }) => clip);
}

export const SELF_CORRECTION_RE = /^(?:(?:哎呀|哎哟)[，,！!、\s]*(?:说错话?了|讲错了|喊错了|搞错了|报错了|口误|不对|不是的?)|不对|啊不对|不是的?(?:[，,]|发|是)|说错话?了|讲错了|喊错了|搞错了|报错了|口误)/u;

const POSITIVE_WASH_CLAIM_RE = /(?:机洗不(?:会|带)?变形|机洗不(?:会|易)?掉|正常机洗|可以机洗|放心机洗|羊毛洗的功能是可以机洗)/u;
const NEGATIVE_CARE_LIMIT_RE = /(?:(?:这?个价格)?不(?:能|可|可以|要|准)机洗|禁止机洗|不能水洗|必须(?:得)?干洗|只能干洗|水温别超|不能暴晒|易缩水)/u;
const OFF_TOPIC_SCHEDULE_RE = /(?:^我们那个不是棉裤[，,。！!\s]*明天来|(?:^|[，,])明天来[啊呀哦]?[，,。！!\s]*$|明天给你上|下场给你上|把.*(?:链接|这个).*删掉)/u;

/**
 * Identify care-restriction warnings ("不能机洗") or off-topic chat schedule lines ("明天来")
 * that must never be promoted into core selling points.
 * @param {string | undefined | null} text
 */
export function isNonSellingPointCareOrSchedule(text) {
  const s = String(text ?? '').trim();
  if (!s) return false;
  if (OFF_TOPIC_SCHEDULE_RE.test(s)) return true;
  if (NEGATIVE_CARE_LIMIT_RE.test(s) && !POSITIVE_WASH_CLAIM_RE.test(s)) return true;
  return false;
}

const OFFSCREEN_EXCLUSION_RE = /(?:先不上|恢复到|改好了吗|改好了没|老板|扣个?[1一]|打个?[1一]|换好?电池|拿个?样板|拿一?下(?:样品|链接)|杂音|找我们啊|好了[，,]?过款了|多少米[？?]?$)/u;
const OFFSCREEN_REVIEW_NOTE_RE = /助播\/场控插话|offscreen_assistant/u;
const ADVISORY_NOTE_SELF_RE = /(?:仅依据\s*ASR|未检查原音及画面|库存还是名额|现场操作指令|数量关系不明确|依存前文|对比基准|拍照.{0,8}依赖前文|单眼试用语境)/u;
const HOST_HIGH_ENERGY_CLAIM_RE = /(?:我卖|我给你|改价|改了?\s*(?:\d|[零一二两三四五六七八九十百幺])|清货|清仓|只收你|直接给你(?:干|做|拍|上)\s*(?:\d|[零一二两三四五六七八九十百幺])|(?:今天)?刷新去拍|谈到了.{0,12}(?:\d+|[零一二两三四五六七八九十百幺]+)(?:块钱?|元)|合共.*上|一号链接.*(?:老铁|家人们?|姐妹们?|去拍|直接拍)|(?:上链接|拼手速).*(?:三|二|一|一号链接)|(?:[零一二两三四五六七八九十百幺\d]+(?:块[零一二三四五六七八九\d]?|块钱|元)?)\s*(?:上|清)(?:$|[\s，,。！？!?]))/u;
const HOST_HIGH_ENERGY_SIGNAL_TEXT_RE = /(?:我卖\d|一号链接.*去拍|直接给你(?:干|做|拍|上)\s*(?:\d|[零一二两三四五六七八九十百幺])|(?:今天)?刷新去拍|谈到了.{0,12}(?:\d+|[零一二两三四五六七八九十百幺]+)(?:块钱?|元)|改价\s*(?:\d|[零一二两三四五六七八九十百幺])|(?:上链接|拼手速).*(?:三|二|一|一号链接)|(?:[零一二两三四五六七八九十百幺\d]+(?:块[零一二三四五六七八九\d]?|块钱|元)?)\s*上(?:$|[\s，,。！？!?]))/u;
const ANCHOR_ONLY_HIGH_ENERGY_BLOCK_RE = /(?:专柜|线下|商场|平时|一直卖|原价|日常价|市场价|别人|外面|外边|同行|夜市|恢复到?|恢复原价|还没想好|报错|改好了吗|先不上)/u;
export const UNSAFE_MOVE_PREFIX_RE = /^(?:所以|因此|而且|并且|甚至|但是|但|不过|而是|要不然|否则|然后|同时|另外|还有|以及|它这个|这也是为什么|正因为|那这样的话)/u;

/**
 * Determine whether an item tagged `offscreen_assistant` is actually an excited
 * main host deal/CTA line rather than background assistant chatter.
 * @param {any} candidate
 * @param {any} review
 * @param {any} [vt]
 * @param {{ lines?: any[], speakerStats?: ReturnType<typeof analyzeSpeakers> | null } | null} [speakerContext]
 * @returns {boolean}
 */
export function isHostHighEnergyClaim(candidate, review, vt, speakerContext = null) {
  if (!review || review.speakerRole !== 'offscreen_assistant') return false;
  if (isVisualTagRejected(vt)) return false;
  if (review.subject?.kind === 'other') return false;
  if (!Array.isArray(review.roles) || !review.roles.length) return false;
  if (!Array.isArray(review.requires) || review.conditions == null || typeof review.conditions !== 'object' || Array.isArray(review.conditions)) return false;
  if (speakerContext?.speakerStats?.enabled) {
    const stats = speakerContext.speakerStats;
    const contextLines = Array.isArray(speakerContext.lines) ? speakerContext.lines : [];
    const labeled = contextLines.length
      ? contextLines.map((/** @type {any} */ c) => ({ cue: c, sp: String(c?.speaker ?? c?.additions?.speaker ?? '').trim() })).filter((/** @type {{ sp: string }} */ x) => x.sp)
      : (typeof review.speaker === 'string' && review.speaker.trim() && !review.speaker.endsWith('_acoustic_mismatch')
        ? [{ cue: candidate, sp: review.speaker.trim() }]
        : []);
    if (labeled.length > 0 && labeled.some((/** @type {{ cue: any, sp: string }} */ { cue, sp }) => !isPrimarySpeakerForCue(cue, stats, sp))) {
      return false;
    }
  }
  const text = String(candidate?.text ?? '').trim();
  if (!text || OFFSCREEN_EXCLUSION_RE.test(text)) return false;
  if (/(?:^(?:可能|也许|大概|好像)|(?:可能|也许|大概|好像).{0,8}(?:\d|[零一二两三四五六七八九十百千幺]|吧[。！!？?\s]*$))/u.test(text)) return false;
  const isDecisiveBarePriceShout = hasSpokenNumericPrice(text)
    && !ANCHOR_ONLY_HIGH_ENERGY_BLOCK_RE.test(text)
    && review.price?.kind !== 'reference'
    && /^(?:(?:[一两三四五六七八九十]+[双件盒瓶袋条套][，,！!]*\s*)?(?:[零〇一二两三四五六七八九十百千幺\d]+(?:块[零一二三四五六七八九\d]?|块钱?|元|米)?[。！!、\s]*)+)$/u.test(text);
  const hasGenuineEnergy = review.emotionHook === true
    || review.highVolume === true
    || review.fastSpeechRate === true
    || (Number.isFinite(review.acousticBoost) && review.acousticBoost >= 8)
    || review.emotion === 'angry'
    || review.emotion === 'excited'
    || HOST_HIGH_ENERGY_SIGNAL_TEXT_RE.test(text)
    || isDecisiveBarePriceShout;
  if (!hasGenuineEnergy) return false;
  const isStandaloneCurrentQuote = review.price?.kind === 'current'
    && (/(?:^\s*\d+(?:\.\d{1,2})?(?:块钱?|元)?[。！! ]*$|(?:\d+(?:\.\d{1,2})?)\s*就是.{0,8}(?:价格|价))/u.test(text)
      || (hasSpokenNumericPrice(text) && !ANCHOR_ONLY_HIGH_ENERGY_BLOCK_RE.test(text)));
  if (isStandaloneCurrentQuote) return true;
  const hasSpokenDeal = hasSpokenNumericPrice(text) && !ANCHOR_ONLY_HIGH_ENERGY_BLOCK_RE.test(text) && review.price?.kind !== 'reference';
  return HOST_HIGH_ENERGY_CLAIM_RE.test(text) || hasSpokenDeal;
}

/**
 * Determine whether an item tagged `offscreen_assistant` (due to mic/position shift)
 * is visually confirmed as the on-camera host/closeup with no crew chatter or blocking notes.
 * @param {any} candidate
 * @param {any} review
 * @param {any} [vt]
 * @returns {boolean}
 */
export function isVisuallyVerifiedHostSpeech(candidate, review, vt) {
  if (!review || review.speakerRole !== 'offscreen_assistant') return false;
  if (!vt || vt.visualReject === true || !['host_up_facing', 'closeup_showcase'].includes(vt.vlmLabel)) return false;
  if (review.subject?.kind === 'other' || review.subject?.kind === 'unknown') return false;
  if (!Array.isArray(review.roles) || !review.roles.length) return false;
  if (!Array.isArray(review.requires) || review.conditions == null || typeof review.conditions !== 'object' || Array.isArray(review.conditions)) return false;
  const text = String(candidate?.text ?? '').trim();
  const dur = Math.max(0, Number(candidate?.endMs ?? 0) - Number(candidate?.startMs ?? 0));
  if (!text || OFFSCREEN_EXCLUSION_RE.test(text) || isStandaloneBackchannelClause(text, dur)) return false;
  const notes = Array.isArray(candidate?.details?.review) ? candidate.details.review : [];
  const hasBlockingNote = notes.some((/** @type {unknown} */ n) => typeof n === 'string' && n.trim() && !OFFSCREEN_REVIEW_NOTE_RE.test(n) && !ADVISORY_NOTE_SELF_RE.test(n));
  if (hasBlockingNote) return false;
  return true;
}

/**
 * Rescue saved candidates previously mislabeled `offscreen_assistant` solely due to a 20-min ASR chunk speaker-ID switch.
 * Verifies per-segment speaker dominance alongside visual & blocking-note guards without re-running 02.
 * @param {any} candidate
 * @param {any} review
 * @param {any[]} lines
 * @param {ReturnType<typeof analyzeSpeakers> | null} speakerStats
 * @param {any} [vt]
 * @returns {boolean}
 */
export function isCrossSegmentRescuedHost(candidate, review, lines, speakerStats, vt) {
  if (!review || review.speakerRole !== 'offscreen_assistant') return false;
  if (!speakerStats || (speakerStats.segments?.size ?? 0) < 2) return false;
  if (!Array.isArray(lines) || !lines.length) return false;
  if (isVisualTagRejected(vt)) return false;
  if (review.subject?.kind === 'other' || review.subject?.kind === 'unknown') return false;
  if (!Array.isArray(review.roles) || !review.roles.length) return false;
  if (!Array.isArray(review.requires) || review.conditions == null || typeof review.conditions !== 'object' || Array.isArray(review.conditions)) return false;
  const text = String(candidate?.text ?? '').trim();
  const dur = Math.max(0, Number(candidate?.endMs ?? 0) - Number(candidate?.startMs ?? 0));
  if (!text || OFFSCREEN_EXCLUSION_RE.test(text) || isStandaloneBackchannelClause(text, dur)) return false;
  const notes = Array.isArray(candidate?.details?.review) ? candidate.details.review : [];
  const hasBlockingNote = notes.some((/** @type {unknown} */ n) => typeof n === 'string' && n.trim() && !OFFSCREEN_REVIEW_NOTE_RE.test(n) && !ADVISORY_NOTE_SELF_RE.test(n));
  if (hasBlockingNote) return false;
  if (speakerStats.enabled) {
    const reclassified = classifyCandidateSpeaker(lines, speakerStats);
    return reclassified?.speakerRole === 'host';
  }
  // When every 20-min chunk has only one distinct speaker (`enabled === false`), legacy 0.2.99
  // caches that were mislabeled `offscreen_assistant` across chunk speaker-ID switches can
  // still be verified directly against each segment's sole `primarySpeaker`.
  let totalDur = 0;
  let mismatchDur = 0;
  let labeledDur = 0;
  let primaryDur = 0;
  for (const cue of lines) {
    const d = Number.isFinite(cue?.startMs) && Number.isFinite(cue?.endMs) ? Math.max(250, Number(cue.endMs) - Number(cue.startMs)) : 250;
    totalDur += d;
    if (cue?.acousticMismatch === true) mismatchDur += d;
    const raw = cue?.speaker ?? cue?.additions?.speaker;
    const speaker = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
    if (!speaker) continue;
    labeledDur += d;
    if (isPrimarySpeakerForCue(cue, speakerStats, speaker)) primaryDur += d;
  }
  if (totalDur > 0 && mismatchDur / totalDur >= 0.35) return false;
  return labeledDur > 0 && (primaryDur / labeledDur) >= 0.65;
}

/**
 * Rescue an explicit curated emotion opening hook spoken by an on-camera co-host/model
 * (e.g. "哇，我嘞个妈，显瘦不显瘦？") when VLM does not flag offscreen/head-down rejection.
 * @param {any} candidate
 * @param {any} review
 * @param {any} [vt]
 * @returns {boolean}
 */
export function isRescuableEmotionOpeningHook(candidate, review, vt) {
  if (!review || review.speakerRole !== 'offscreen_assistant') return false;
  if (review.openingPolicy !== 'curated-openings-v1' || !review.opening || typeof review.opening !== 'object') return false;
  if (review.subject?.kind !== 'self') return false;
  if (!Array.isArray(review.roles) || !review.roles.length) return false;
  if (!Array.isArray(review.requires) || review.conditions == null || typeof review.conditions !== 'object' || Array.isArray(review.conditions)) return false;
  if (isVisualTagRejected(vt)) return false;
  const text = String(candidate?.text ?? '').trim();
  const compact = text.replace(ALL_PUNCT_RE, '');
  const dur = Math.max(0, Number(candidate?.endMs ?? 0) - Number(candidate?.startMs ?? 0));
  if (!text || compact.length < 6 || OFFSCREEN_EXCLUSION_RE.test(text) || isStandaloneBackchannelClause(text, dur)) return false;
  const notes = Array.isArray(candidate?.details?.review) ? candidate.details.review : [];
  const hasBlockingNote = notes.some((/** @type {unknown} */ n) => typeof n === 'string' && n.trim() && !OFFSCREEN_REVIEW_NOTE_RE.test(n) && !ADVISORY_NOTE_SELF_RE.test(n));
  if (hasBlockingNote) return false;
  const emo = detectEmotionHook(text);
  return Boolean((review.emotionHook === true || emo.isEmotionHook) && emo.triggers.some((t) => t.startsWith('phrase:')));
}

/**
 * Unified host rescue predicate: an excited host deal/CTA claim, visually verified on-camera host speech,
 * or a curated non-rejected emotion opening hook.
 * @param {any} candidate
 * @param {any} review
 * @param {any} [vt]
 * @param {{ lines?: any[], speakerStats?: ReturnType<typeof analyzeSpeakers> | null } | null} [speakerContext]
 * @returns {boolean}
 */
export function isHostConfirmedSpeech(candidate, review, vt, speakerContext = null) {
  if (vt?.whiteboardEvent?.teaseOnly === true || vt?.whiteboardEvent?.actionType === 'tease_whiteboard_offscreen') {
    return false;
  }
  if (isHostHighEnergyClaim(candidate, review, vt, speakerContext)
    || isVisuallyVerifiedHostSpeech(candidate, review, vt)
    || isRescuableEmotionOpeningHook(candidate, review, vt)) {
    return true;
  }
  if (isVerifiedWhiteboardOrCtaEvent(vt)
    && review?.speakerRole === 'offscreen_assistant'
    && review.subject?.kind !== 'other'
    && Array.isArray(review.roles) && review.roles.length > 0
    && !OFFSCREEN_EXCLUSION_RE.test(String(candidate?.text ?? ''))) {
    return true;
  }
  return false;
}

/**
 * Safety lock preventing causal connectors, continuation lines, dangling setups,
 * or `requires`-linked units from being reordered or dropped during self-healing.
 * @param {any[]} entries
 * @param {number} index
 * @param {Map<string, any>} [reviews]
 * @returns {boolean}
 */
export function canSafelyMoveOrDropClip(entries, index, reviews) {
  if (!Array.isArray(entries) || index < 0 || index >= entries.length) return false;
  const entry = entries[index];
  if (!entry) return false;
  const text = String(entry.text ?? '').trim();
  if (!text) return false;
  if (UNSAFE_MOVE_PREFIX_RE.test(text)
    || hasHeadlessCausalResultPrefix(text)
    || hasTrailingBecauseClause(text)
    || isHeadlessNumericQuote(text)) {
    return false;
  }
  const id = entry.id ?? entry.candidateId;
  const review = reviews?.get(id)?.review;
  const idsInEntries = new Set(entries.map((/** @type {any} */ item) => item?.id ?? item?.candidateId).filter(Boolean));
  if (Array.isArray(review?.requires) && review.requires.some((/** @type {string} */ reqId) => idsInEntries.has(reqId))) {
    return false;
  }
  for (let i = index + 1; i < entries.length; i++) {
    const later = entries[i];
    const laterId = later?.id ?? later?.candidateId;
    const laterReview = reviews?.get(laterId)?.review;
    if (Array.isArray(laterReview?.requires) && laterReview.requires.includes(id)) return false;
  }
  const next = entries[index + 1];
  if (next) {
    const nextText = String(next.text ?? '').trim();
    if (UNSAFE_MOVE_PREFIX_RE.test(nextText) || hasHeadlessCausalResultPrefix(nextText)) return false;
  }
  const prev = entries[index - 1];
  if (prev && hasTrailingBecauseClause(String(prev.text ?? '').trim())) return false;
  return true;
}

/**
 * Deterministically bind immediate mouth-slip corrections, complete trailing "因为..."
 * half-sentences, and heal <1.2s breathing patches without synthesizing fake candidate IDs.
 * @param {any[]} entries
 * @param {{ engine?: any, byId?: Map<string, any>, reviews?: Map<string, any>, eligibleItems?: any[], maxTotalMs?: number }} [options]
 * @returns {{ ok: boolean, entries?: any[], code?: string, part?: number, id?: string, message?: string }}
 */
export function healSemanticBreathingBlocks(entries, { engine, byId, reviews, eligibleItems, maxTotalMs = 52000 } = {}) {
  const sourceEntries = Array.isArray(entries) ? entries.map((/** @type {any} */ entry) => ({ ...entry })) : [];
  if (!sourceEntries.length) return { ok: true, entries: sourceEntries };
  const byIdMap = byId instanceof Map ? byId : new Map((engine?.candidates ?? []).map((/** @type {any} */ c) => [c.id, c]));
  const eligible = Array.isArray(eligibleItems) ? eligibleItems : [];
  const candidates = Array.isArray(engine?.candidates) ? engine.candidates : [];
  const totalMs = (/** @type {any[]} */ list) => list.reduce((/** @type {number} */ sum, /** @type {any} */ item) => sum + Math.max(0, (item.endMs ?? 0) - (item.startMs ?? 0)), 0);
  const overlapsAny = (/** @type {any[]} */ list, /** @type {any} */ cand, ignoreIdx = -1) => list.some((/** @type {any} */ item, /** @type {number} */ idx) => idx !== ignoreIdx
    && (item.candidate?.sourceId ?? engine?.scope?.sourceId) === (cand.sourceId ?? engine?.scope?.sourceId)
    && item.startMs < cand.endMs && cand.startMs < item.endMs);
  const vtOk = (/** @type {any} */ cand) => {
    const vt = cand?.details?.visualTag ?? engine?.localVisualTags?.[cand?.id];
    return !isVisualTagRejected(vt);
  };
  const makeEntry = (/** @type {any} */ item, /** @type {number} */ origPart) => {
    const cand = byIdMap.get(item.candidateId);
    return {
      origPart,
      id: item.candidateId,
      candidate: cand,
      item,
      startMs: cand?.startMs ?? item.startMs,
      endMs: cand?.endMs ?? item.endMs,
      cueRange: cand?.cueRange,
      text: cand?.text ?? item.text,
      trimmed: false,
    };
  };

  const work = sourceEntries.slice();

  // 1) Bind immediate mouth-slip corrections ("69四条" + "哎呀，说错话了，发五条").
  for (let i = 0; i < work.length; i++) {
    const cur = work[i];
    const src = cur.candidate?.sourceId ?? engine?.scope?.sourceId;
    const rawSelfCorrectionAfter = candidates.find((/** @type {any} */ cand) => cand.id !== cur.id
      && (cand.sourceId ?? engine?.scope?.sourceId) === src
      && cand.startMs >= cur.endMs
      && (cand.startMs - cur.endMs) <= 1500
      && SELF_CORRECTION_RE.test(String(cand.text ?? '').trim()));
    if (rawSelfCorrectionAfter) {
      const next = work[i + 1];
      if (next && next.id === rawSelfCorrectionAfter.id) {
        cur.atomicCorrectionPair = true;
        next.atomicCorrectionPair = true;
      } else {
        const eligibleFix = eligible.find((/** @type {any} */ item) => item.candidateId === rawSelfCorrectionAfter.id);
        const candFix = eligibleFix && byIdMap.get(eligibleFix.candidateId);
        const alreadyInWork = work.some((/** @type {any} */ entry) => entry.id === rawSelfCorrectionAfter.id);
        if (!eligibleFix || !candFix || !vtOk(candFix) || alreadyInWork
          || overlapsAny(work, candFix) || totalMs(work) + (candFix.endMs - candFix.startMs) > maxTotalMs) {
          return { ok: false, code: 'AI_UNCORRECTED_MOUTH_SLIP', part: cur.origPart ?? i, id: cur.id, message: '口误报价与紧邻更正句必须成对出现，禁止单取错误半句。' };
        }
        const inserted = { ...makeEntry(eligibleFix, cur.origPart ?? i), atomicCorrectionPair: true, breathingBound: true };
        cur.atomicCorrectionPair = true;
        work.splice(i + 1, 0, inserted);
      }
      i += 1;
      continue;
    }
    if (SELF_CORRECTION_RE.test(String(cur.text ?? '').trim())) {
      const prev = work[i - 1];
      const prevSrc = prev?.candidate?.sourceId ?? engine?.scope?.sourceId;
      const precededInWork = Boolean(prev) && prevSrc === src && cur.startMs >= prev.endMs && (cur.startMs - prev.endMs) <= 1500;
      if (!precededInWork) {
        return { ok: false, code: 'AI_UNCORRECTED_MOUTH_SLIP', part: cur.origPart ?? i, id: cur.id, message: '口误更正句不能脱离紧邻前句单独切出。' };
      }
      prev.atomicCorrectionPair = true;
      cur.atomicCorrectionPair = true;
    }
  }

  // 2) Auto-complete trailing "因为..." half-sentences from immediate non-reject followup within <=1500ms.
  // Never append an unrelated non-purchase next-topic cut after an already closing CTA.
  for (let i = 0; i < work.length; i++) {
    const cur = work[i];
    if (!hasTrailingBecauseClause(cur.text)) continue;
    const src = cur.candidate?.sourceId ?? engine?.scope?.sourceId;
    const next = work[i + 1];
    const nextSrc = next?.candidate?.sourceId ?? engine?.scope?.sourceId;
    if (next && nextSrc === src && next.startMs >= cur.endMs && (next.startMs - cur.endMs) <= 1500) continue;
    const isFinalClosingPurchase = i === work.length - 1 && Boolean(cur.item?.review?.roles?.includes('purchase'));
    const candidatesAfter = eligible
      .filter((/** @type {any} */ item) => item.candidateId !== cur.id
        && (byIdMap.get(item.candidateId)?.sourceId ?? engine?.scope?.sourceId) === src
        && item.startMs >= cur.endMs && (item.startMs - cur.endMs) <= 1500)
      .sort((/** @type {any} */ a, /** @type {any} */ b) => a.startMs - b.startMs || a.endMs - b.endMs);
    const follow = candidatesAfter[0];
    const followCand = follow && byIdMap.get(follow.candidateId);
    const followOkForFinalCta = !isFinalClosingPurchase
      || Boolean(follow?.review?.roles?.includes('purchase'))
      || /^(?:所以|因此|才|就|只卖|里面都有|99%|好评)/u.test(String(followCand?.text ?? '').trim());
    if (follow && followCand && followOkForFinalCta && vtOk(followCand)
      && !work.some((/** @type {any} */ entry) => entry.id === follow.candidateId)
      && !overlapsAny(work, followCand)
      && totalMs(work) + (followCand.endMs - followCand.startMs) <= maxTotalMs) {
      work.splice(i + 1, 0, {
        ...makeEntry(follow, cur.origPart ?? i),
        breathingBound: true,
        ...(isFinalClosingPurchase ? { closingMicroBoundWithPrevPurchase: true } : {}),
      });
    }
  }

  // 3) Bind <1200ms short breathing patches with contiguous same-source neighbors (<=1200ms).
  for (let i = 1; i < work.length; i++) {
    const cur = work[i];
    const prev = work[i - 1];
    const next = work[i + 1];
    const src = cur.candidate?.sourceId ?? engine?.scope?.sourceId;
    const prevSame = prev && (prev.candidate?.sourceId ?? engine?.scope?.sourceId) === src && cur.startMs >= prev.endMs && (cur.startMs - prev.endMs) <= 1200;
    const nextSame = next && (next.candidate?.sourceId ?? engine?.scope?.sourceId) === src && next.startMs >= cur.endMs && (next.startMs - cur.endMs) <= 1200;
    if (prevSame || nextSame) {
      cur.breathingBound = true;
      continue;
    }
    const dur = (cur.endMs ?? 0) - (cur.startMs ?? 0);
    const cleanLen = String(cur.text ?? '').replace(/[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu, '').length;
    if (dur < 1000 && cleanLen <= 4 && i < work.length - 1) {
      const roles = cur.item?.review?.roles ?? [];
      const isPriceMicro = roles.includes('price');
      const maxGap = isPriceMicro ? 1500 : 1200;
      const preItem = eligible
        .filter((/** @type {any} */ item) => item.candidateId !== cur.id
          && (byIdMap.get(item.candidateId)?.sourceId ?? engine?.scope?.sourceId) === src
          && item.endMs <= cur.startMs && (cur.startMs - item.endMs) <= maxGap
          && (item.endMs - item.startMs) <= 4500)
        .sort((/** @type {any} */ a, /** @type {any} */ b) => b.endMs - a.endMs)[0];
      const preCand = preItem && byIdMap.get(preItem.candidateId);
      const preRoles = preItem?.review?.roles ?? [];
      const canUsePre = Boolean(
        preItem && preCand && vtOk(preCand)
        && !preRoles.includes('purchase')
        && !work.some((/** @type {any} */ entry) => entry.id === preItem.candidateId)
        && !overlapsAny(work, preCand)
        && totalMs(work) + (preCand.endMs - preCand.startMs) <= maxTotalMs,
      );
      if (canUsePre) {
        work.splice(i, 0, { ...makeEntry(preItem, cur.origPart ?? i), breathingBound: true });
        cur.breathingBound = true;
        if ((cur.startMs - preItem.endMs) > 1200) cur.closingMicroBoundGapMs = 1500;
        i += 1;
        continue;
      }

      const nextCandidates = eligible
        .filter((/** @type {any} */ item) => {
          if (item.candidateId === cur.id) return false;
          if ((byIdMap.get(item.candidateId)?.sourceId ?? engine?.scope?.sourceId) !== src) return false;
          if (item.startMs < cur.endMs || (item.startMs - cur.endMs) > maxGap) return false;
          if ((item.endMs - item.startMs) > 4500) return false;
          const nextRoles = item.review?.roles ?? [];
          if (nextRoles.includes('purchase')) return false;
          const nextCand = byIdMap.get(item.candidateId);
          return Boolean(
            nextCand && vtOk(nextCand)
            && !work.some((/** @type {any} */ entry) => entry.id === item.candidateId)
            && !overlapsAny(work, nextCand)
            && totalMs(work) + (nextCand.endMs - nextCand.startMs) <= maxTotalMs,
          );
        })
        .sort((/** @type {any} */ a, /** @type {any} */ b) => {
          if (isPriceMicro) {
            const aStage3OrIntro = (a.review?.roles ?? []).some((/** @type {string} */ r) => ['core', 'pain', 'trust', 'story', 'intro'].includes(r)) ? 1 : 0;
            const bStage3OrIntro = (b.review?.roles ?? []).some((/** @type {string} */ r) => ['core', 'pain', 'trust', 'story', 'intro'].includes(r)) ? 1 : 0;
            if (aStage3OrIntro !== bStage3OrIntro) return aStage3OrIntro - bStage3OrIntro;
          }
          return a.startMs - b.startMs;
        });
      const nextItem = nextCandidates[0];
      if (nextItem) {
        cur.breathingBound = true;
        work.splice(i + 1, 0, {
          ...makeEntry(nextItem, cur.origPart ?? i),
          breathingBound: true,
          ...((nextItem.startMs - cur.endMs) > 1200 ? { closingMicroBoundGapMs: 1500 } : {}),
        });
        i += 1;
        continue;
      }

      const isCriticalRole = roles.includes('price') || roles.includes('offer') || roles.includes('purchase');
      const hasOtherCore = !roles.includes('core')
        || work.some((/** @type {any} */ entry, /** @type {number} */ idx) => idx !== i && entry.item?.review?.roles?.includes('core'));
      const hasOtherIntro = !roles.includes('intro') || Boolean(engine?.optionalIntro)
        || work.some((/** @type {any} */ entry, /** @type {number} */ idx) => idx !== i && entry.item?.review?.roles?.includes('intro'));
      const hasDependent = work.some((/** @type {any} */ entry, /** @type {number} */ idx) => idx !== i && entry.item?.review?.requires?.includes(cur.id));
      if (!isCriticalRole && hasOtherCore && hasOtherIntro && !hasDependent && canSafelyMoveOrDropClip(work, i, reviews)) {
        work.splice(i, 1);
        i -= 1;
      }
    }
  }

  // 4) Bind <1000ms closing `purchase` micro-patch with an adjacent (<=1500ms) `price` or `offer` quote.
  if (work.length >= 2) {
    const lastIdx = work.length - 1;
    const cur = work[lastIdx];
    const curRoles = cur.item?.review?.roles ?? [];
    const curDur = (cur.endMs ?? 0) - (cur.startMs ?? 0);
    const curCleanLen = String(cur.text ?? '').replace(/[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu, '').length;
    if (curRoles.includes('purchase') && curDur < 1000 && curCleanLen <= 4) {
      const src = cur.candidate?.sourceId ?? engine?.scope?.sourceId;
      const isEligiblePriceOrOffer = (/** @type {any} */ item) => {
        if (!item || item.candidateId === cur.id) return false;
        const roles = item.review?.roles ?? [];
        if (!roles.includes('price') && !roles.includes('offer')) return false;
        const cand = byIdMap.get(item.candidateId);
        return Boolean(cand && (cand.sourceId ?? engine?.scope?.sourceId) === src && vtOk(cand));
      };
      const beforeAdj = eligible
        .filter((/** @type {any} */ item) => isEligiblePriceOrOffer(item) && item.endMs <= cur.startMs && (cur.startMs - item.endMs) <= 1500)
        .sort((/** @type {any} */ a, /** @type {any} */ b) => b.endMs - a.endMs)[0];
      const afterAdj = eligible
        .filter((/** @type {any} */ item) => isEligiblePriceOrOffer(item) && item.startMs >= cur.endMs && (item.startMs - cur.endMs) <= 1500)
        .sort((/** @type {any} */ a, /** @type {any} */ b) => a.startMs - b.startMs)[0];
      if (beforeAdj) {
        const prevEntry = work[lastIdx - 1];
        if (prevEntry?.id === beforeAdj.candidateId) {
          cur.breathingBound = true;
          cur.closingMicroBoundGapMs = 1500;
        } else {
          const beforeCand = byIdMap.get(beforeAdj.candidateId);
          if (beforeCand && !work.some((/** @type {any} */ e) => e.id === beforeAdj.candidateId)
            && !overlapsAny(work, beforeCand)
            && totalMs(work) + (beforeCand.endMs - beforeCand.startMs) <= maxTotalMs) {
            work.splice(lastIdx, 0, { ...makeEntry(beforeAdj, cur.origPart ?? lastIdx), breathingBound: true });
            cur.breathingBound = true;
            cur.closingMicroBoundGapMs = 1500;
          }
        }
      } else if (afterAdj) {
        const existingIdx = work.findIndex((/** @type {any} */ e) => e.id === afterAdj.candidateId);
        if (existingIdx >= 0) {
          const hasLaterDependent = work.slice(existingIdx + 1).some((/** @type {any} */ e) => e.item?.review?.requires?.includes(afterAdj.candidateId));
          if (existingIdx > 0 && existingIdx < lastIdx && !hasLaterDependent
            && (existingIdx === lastIdx - 1 || canSafelyMoveOrDropClip(work, existingIdx, reviews))) {
            const [moved] = work.splice(existingIdx, 1);
            cur.breathingBound = true;
            cur.closingMicroPairHead = true;
            work.push({ ...moved, breathingBound: true, closingMicroBoundWithPrevPurchase: true, closingMicroBoundGapMs: 1500 });
          }
        } else {
          const afterCand = byIdMap.get(afterAdj.candidateId);
          if (afterCand && !overlapsAny(work, afterCand)
            && totalMs(work) + (afterCand.endMs - afterCand.startMs) <= maxTotalMs) {
            cur.breathingBound = true;
            cur.closingMicroPairHead = true;
            work.push({ ...makeEntry(afterAdj, cur.origPart ?? lastIdx), breathingBound: true, closingMicroBoundWithPrevPurchase: true, closingMicroBoundGapMs: 1500 });
          }
        }
      }
    }
  }

  return { ok: true, entries: work };
}
