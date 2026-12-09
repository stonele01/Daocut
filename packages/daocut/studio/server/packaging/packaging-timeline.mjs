// @ts-check
/**
 * Calibrated main-track clock mapper, subtitle ducking solver, and audio/sticker planner.
 * Strictly reads post-calibration Jianying main video track segments (zero hardcoded durations or double speed division).
 */
import { AUDIO_MIX_DEFAULTS } from './packaging-rules.mjs';

/**
 * Snap microseconds to exact frame grid on the draft's fps.
 * @param {number} us
 * @param {number} fps
 */
export function snapUsToFrame(us, fps) {
  const frame = Math.round((Math.max(0, us) * fps) / 1e6);
  return Math.round((frame * 1e6) / fps);
}

/**
 * Extract calibrated cut segments & authoritative total duration from jianyingDraft() output.
 * Supports both direct source-range drafts and rebased `selected-*.mp4` snapshot drafts via `planClips`.
 * @param {any} draftInfo
 * @param {import('../nle.mjs').NleTimeline} [timeline]
 * @param {any[]} [planClips]
 */
export function buildMainTrackClock(draftInfo, timeline = undefined, planClips = []) {
  const fps = Number(draftInfo?.fps) > 0 ? Number(draftInfo.fps) : (timeline?.rate?.fps ?? 30);
  const mainTrack = Array.isArray(draftInfo?.tracks)
    ? draftInfo.tracks.find((/** @type {any} */ t) => t?.type === 'video')
    : null;
  const rawSegs = Array.isArray(mainTrack?.segments) ? mainTrack.segments : [];
  const videosById = new Map((draftInfo?.materials?.videos ?? []).map((/** @type {any} */ v) => [v.id, v]));

  const cuts = rawSegs.map((/** @type {any} */ seg, /** @type {number} */ index) => {
    const tStart = Number(seg?.target_timerange?.start) || 0;
    const tDur = Number(seg?.target_timerange?.duration) || 0;
    const sStart = Number(seg?.source_timerange?.start) || 0;
    const sDur = Number(seg?.source_timerange?.duration) || 0;
    const speed = Number(seg?.speed) > 0 ? Number(seg.speed) : 1;
    const mat = videosById.get(seg?.material_id);
    const planClip = Array.isArray(planClips) ? planClips[index] : null;
    const rebasedSelected = planClip && Number.isFinite(planClip.startMs) && sStart === 0 && planClip.startMs > 0;
    const origSourceStartUs = rebasedSelected ? Math.round(planClip.startMs * 1000) : sStart;
    const origSourceEndUs = origSourceStartUs + (sDur || Math.round(tDur * speed));
    const origAssetPath = rebasedSelected ? (planClip.assetPath ?? mat?.path ?? null) : (mat?.path ?? null);
    return {
      index,
      materialId: seg?.material_id ?? null,
      assetPath: mat?.path ?? null,
      origAssetPath,
      targetStartUs: tStart,
      targetEndUs: tStart + tDur,
      targetDurUs: tDur,
      sourceStartUs: sStart,
      sourceEndUs: sStart + (sDur || Math.round(tDur * speed)),
      origSourceStartUs,
      origSourceEndUs,
      speed,
    };
  });

  const last = cuts.at(-1);
  const totalDurationUs = last ? last.targetEndUs : Math.max(0, Number(draftInfo?.duration) || 0);
  return { fps, cuts, totalDurationUs };
}

/**
 * Project a source-media span `[startMs, endMs]` onto the calibrated main track cuts.
 * Splits cleanly across cut boundaries and snaps edges to frame boundaries within each cut.
 * @param {{ startMs: number, endMs: number, assetPath?: string | null }} span
 * @param {ReturnType<typeof buildMainTrackClock>['cuts']} cuts
 * @param {number} fps
 */
export function mapSourceSpanToMainTrack(span, cuts, fps) {
  const reqStartUs = Math.round((Number(span?.startMs) || 0) * 1000);
  const reqEndUs = Math.round((Number(span?.endMs) || 0) * 1000);
  if (!(reqEndUs > reqStartUs)) return [];

  /** @type {{ startUs: number, endUs: number, durationUs: number, cutIndex: number, cutEndUs: number }[]} */
  const out = [];
  for (const cut of cuts) {
    const cutPath = cut.origAssetPath ?? cut.assetPath;
    if (span.assetPath && cutPath) {
      const a = span.assetPath.replace(/\\/g, '/').toLowerCase();
      const b = cutPath.replace(/\\/g, '/').toLowerCase();
      if (a !== b && a.split('/').pop() !== b.split('/').pop()) continue;
    }
    const ovStart = Math.max(reqStartUs, cut.origSourceStartUs);
    const ovEnd = Math.min(reqEndUs, cut.origSourceEndUs);
    if (ovEnd <= ovStart) continue;
    const rawStartUs = cut.targetStartUs + Math.round((ovStart - cut.origSourceStartUs) / cut.speed);
    const rawEndUs = cut.targetStartUs + Math.round((ovEnd - cut.origSourceStartUs) / cut.speed);
    const startUs = Math.max(cut.targetStartUs, Math.min(cut.targetEndUs, snapUsToFrame(rawStartUs, fps)));
    const endUs = Math.max(startUs, Math.min(cut.targetEndUs, snapUsToFrame(rawEndUs, fps)));
    if (endUs > startUs) {
      out.push({ startUs, endUs, durationUs: endUs - startUs, cutIndex: cut.index, cutEndUs: cut.targetEndUs });
    }
  }
  return out;
}

const CONDITION_OR_UNIT_RE = /(?:补贴|立减|满\s*\d+|拍\s*\d+|买\s*\d+|第[二三23]件|打[‘'"]?[^’'"]+[’'"]?的人|每个人|每单|毫升|ml|克|g|瓶|盒|袋|元|块)/u;
const PRICE_CLAUSE_RE = /(?:(?:今天|现在|破价|活动价|秒杀价|福利价|到手|只要|改成|现价|特价).*?(?:[¥￥]|\d|[一二两三四五六七八九十百])|(?:[¥￥]?\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(?:块钱?|元)(?:\s*一?[瓶盒袋件支])?)/u;
const LEADING_CONDITION_BEFORE_PRICE_RE = /^(.*?(?:的人|下单|拍下|进直播间|粉丝|宝宝|姐妹|老铁))\s*(?:今天|现在|只要|到手|破价|改成|现价|特价|全[场网]?)/u;

/** @param {string} s */
function normalizeTextChars(s) {
  return String(s ?? '').replace(/[\s，,。！!？?；;：:'"‘’“”]/gu, '');
}

/**
 * Compute whether subtitle text is covered by an overlapping fancy text while preserving extra conditions/units.
 * @param {string} subText
 * @param {string} fancyText
 */
function isCoveredByFancyText(subText, fancyText) {
  const a = normalizeTextChars(subText);
  const b = normalizeTextChars(fancyText);
  if (!a || !b) return false;
  if (CONDITION_OR_UNIT_RE.test(subText)) return false;
  return b.includes(a) || (a === b);
}

/**
 * Duck ordinary subtitles only where an overlapping highlight fancy text already says the exact phrase,
 * and prevent spoken price lines from colliding with the price flame while preserving leading/trailing conditions.
 * @param {{ startUs: number, durationUs: number, text: string }[]} subtitleItems
 * @param {{ startUs: number, durationUs: number, text: string }[]} highlightItems
 * @param {{ startUs: number, durationUs: number }[]} [priceItems]
 */
export function resolveSubtitleDucking(subtitleItems, highlightItems, priceItems = []) {
  const kept = [];
  for (const sub of subtitleItems) {
    const subEnd = sub.startUs + sub.durationUs;
    const hitHl = highlightItems.find((hl) => {
      const hlEnd = hl.startUs + hl.durationUs;
      return Math.min(subEnd, hlEnd) - Math.max(sub.startUs, hl.startUs) > 40_000;
    });
    if (hitHl && isCoveredByFancyText(sub.text, hitHl.text)) {
      continue;
    }
    const hitPrice = priceItems.find((pr) => {
      const prEnd = pr.startUs + pr.durationUs;
      return Math.min(subEnd, prEnd) - Math.max(sub.startUs, pr.startUs) > 40_000;
    });
    if (hitPrice) {
      const hasPriceSpeech = PRICE_CLAUSE_RE.test(sub.text) || /^[¥￥\d.块元]+$/u.test(normalizeTextChars(sub.text));
      const hasSubsidyOnly = /补贴|送|再送|拍一发|小样|立减|满\d+减/.test(sub.text) && !PRICE_CLAUSE_RE.test(sub.text);
      if (hasPriceSpeech && !hasSubsidyOnly) {
        const condMatch = LEADING_CONDITION_BEFORE_PRICE_RE.exec(sub.text);
        if (condMatch && condMatch[1].trim().length >= 3) {
          const condText = condMatch[1].trim();
          const trimmedEnd = Math.min(subEnd, hitPrice.startUs);
          if (trimmedEnd - sub.startUs >= 150_000) {
            kept.push({ ...sub, durationUs: trimmedEnd - sub.startUs, text: condText });
          } else {
            kept.push({ ...sub, text: condText });
          }
        }
        continue;
      }
    }
    kept.push(sub);
  }
  return kept;
}

/**
 * Build full-duration (default) or span-bounded sticker placements clamped to totalDurationUs.
 * @param {{ totalDurationUs: number, mode?: 'full' | 'spans', spans?: { startUs: number, durationUs: number }[] }} opts
 */
export function planStickerTrack({ totalDurationUs, mode = 'full', spans = [] }) {
  if (!(totalDurationUs > 0)) return [];
  if (mode === 'spans' && spans.length) {
    return spans
      .map((s) => {
        const startUs = Math.max(0, Math.min(totalDurationUs, s.startUs));
        const endUs = Math.max(startUs, Math.min(totalDurationUs, startUs + s.durationUs));
        return { startUs, durationUs: endUs - startUs };
      })
      .filter((s) => s.durationUs > 0);
  }
  return [{ startUs: 0, durationUs: totalDurationUs }];
}

/** @typedef {'hook' | 'pop' | 'swish' | 'ding' | 'price' | 'urgency'} PackagingSfxKind */

const SFX_GAINS = Object.freeze({
  hook: 0.36,
  pop: AUDIO_MIX_DEFAULTS.sfx.pop.gain,
  swish: AUDIO_MIX_DEFAULTS.sfx.swish.gain,
  ding: AUDIO_MIX_DEFAULTS.sfx.ding.gain,
  price: 0.38,
  urgency: 0.3,
});

/**
 * Plan BGM (clamped to calibrated main track end) and multi-category per-event SFX (never bleeding across cuts).
 * @param {{
 *   totalDurationUs: number,
 *   highlightItems: { startUs: number, durationUs: number, cutEndUs: number, sfx: 'pop' | 'swish' | null }[],
 *   priceItems: { startUs: number, durationUs: number, cutEndUs: number }[],
 *   bgmDurationUs?: number,
 *   bgmGain?: number,
 *   sfxDurationsUs?: Partial<Record<PackagingSfxKind, number>>,
 *   cuts?: { targetStartUs: number, targetEndUs: number }[],
 *   urgencyUs?: number | null,
 *   enableHookSfx?: boolean,
 *   extraCutSwish?: boolean,
 * }} opts
 */
export function planAudioTracks({
  totalDurationUs,
  highlightItems,
  priceItems,
  bgmDurationUs = 120_000_000,
  bgmGain = AUDIO_MIX_DEFAULTS.bgm.gain,
  sfxDurationsUs = {},
  cuts = [],
  urgencyUs = null,
  enableHookSfx = false,
  extraCutSwish = false,
}) {
  if (!(totalDurationUs > 0)) return { bgm: null, sfx: [] };
  const bgmCfg = AUDIO_MIX_DEFAULTS.bgm;
  const available = Math.max(0, bgmDurationUs - bgmCfg.sourceStartUs);
  const bgmPlayDur = Math.min(totalDurationUs, available || bgmDurationUs);
  const bgm = bgmPlayDur > 0
    ? {
        startUs: 0,
        durationUs: bgmPlayDur,
        sourceStartUs: available >= bgmPlayDur ? bgmCfg.sourceStartUs : 0,
        sourceDurationUs: bgmPlayDur,
        gain: bgmGain,
        fadeInUs: Math.min(bgmCfg.fadeInUs, Math.floor(bgmPlayDur / 3)),
        fadeOutUs: Math.min(bgmCfg.fadeOutUs, Math.floor(bgmPlayDur / 2)),
      }
    : null;

  /** @type {{ kind: PackagingSfxKind, startUs: number, durationUs: number, gain: number }[]} */
  const sfx = [];
  const pushSfx = (/** @type {PackagingSfxKind} */ kind, /** @type {number} */ startUs, /** @type {number} */ cutEndUs, /** @type {number | undefined} */ gainOverride = undefined) => {
    const defDur = sfxDurationsUs[kind] ?? 450_000;
    const maxAllowed = Math.min(totalDurationUs, cutEndUs) - startUs;
    const durationUs = Math.min(defDur, maxAllowed);
    if (durationUs <= 30_000) return;
    if (sfx.some(x => Math.abs(x.startUs - startUs) < 120_000)) return;
    sfx.push({ kind, startUs, durationUs, gain: gainOverride ?? SFX_GAINS[kind] ?? 0.28 });
  };

  if (enableHookSfx && cuts.length && sfxDurationsUs.hook) {
    pushSfx('hook', 0, cuts[0].targetEndUs, SFX_GAINS.hook);
  }
  for (const hl of highlightItems) {
    if (hl.sfx) pushSfx(hl.sfx, hl.startUs, hl.cutEndUs, undefined);
  }
  for (const pr of priceItems) {
    const kind = sfxDurationsUs.price ? 'price' : 'ding';
    pushSfx(kind, pr.startUs, pr.cutEndUs, undefined);
  }
  if (Number.isFinite(urgencyUs) && /** @type {number} */ (urgencyUs) >= 0) {
    const uStart = /** @type {number} */ (urgencyUs);
    const uCut = cuts.find(c => uStart >= c.targetStartUs && uStart < c.targetEndUs) ?? cuts.at(-1);
    const uKind = sfxDurationsUs.urgency ? 'urgency' : 'ding';
    pushSfx(uKind, uStart, uCut?.targetEndUs ?? totalDurationUs, undefined);
  }
  if (extraCutSwish && cuts.length > 1) {
    for (let i = 1; i < cuts.length; i++) {
      const c = cuts[i];
      if (sfx.some(x => Math.abs(x.startUs - c.targetStartUs) < 2_200_000)) continue;
      pushSfx('swish', c.targetStartUs, c.targetEndUs, 0.24);
    }
  }
  sfx.sort((a, b) => a.startUs - b.startUs);
  return { bgm, sfx };
}
