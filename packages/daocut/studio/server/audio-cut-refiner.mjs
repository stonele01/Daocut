// @ts-check
/**
 * Edge-only acoustic cut refiner & boundary diagnostics.
 * - Computes 10ms PCM RMS dBFS curves from FFmpeg 16kHz mono PCM (failing open cleanly).
 * - Diagnoses prev/next word gaps, continuous-speech tail energy, and half-countdown risk.
 * - Aligns cut start/end edges to acoustic valleys in [-80..-50ms] / [+50..+80ms] subject to
 *   hard >=20ms anti-intrusion locks against neighboring words.
 * - Strictly edge-only: never splits a single cut into multiple sub-clips.
 */
import { extractAudioPcm16k } from './audio-speaker-anchor.mjs';
import {
  hasDanglingTrailingConjunction,
  hasIncompleteCausalSetup,
  hasTrailingStutterClause,
  isHalfCountdownText,
} from './speech-granularity.mjs';

export const ANTI_INTRUSION_LOCK_MS = 20;
export const HEAD_SEARCH_MIN_MS = 50;
export const HEAD_SEARCH_MAX_MS = 80;
export const TAIL_SEARCH_MIN_MS = 50;
export const TAIL_SEARCH_MAX_MS = 80;
export const CONTINUOUS_TAIL_GAP_MS = 120;
export const CONTINUOUS_TAIL_ENERGY_DB = -24;
export const MAX_SINGLE_CUT_PACING_MS = 8000;
export const MAX_EXTENDED_PAYOFF_CUT_MS = 12000;

const ALL_PUNCT_RE = /[\s，,。！？!?；;：:、“”"'‘’（）()【】\[\]《》~～…·—-]+/gu;

/**
 * Compute per-frame RMS dBFS array from 16kHz mono s16le PCM samples.
 * @param {Int16Array} pcm
 * @param {number} [sampleRate]
 * @param {number} [frameMs]
 * @returns {Float32Array}
 */
export function computeFrameRmsDb(pcm, sampleRate = 16000, frameMs = 10) {
  if (!pcm || !pcm.length || !Number.isFinite(sampleRate) || sampleRate <= 0 || !Number.isFinite(frameMs) || frameMs <= 0) {
    return new Float32Array(0);
  }
  const samplesPerFrame = Math.max(1, Math.round((sampleRate * frameMs) / 1000));
  const frameCount = Math.floor(pcm.length / samplesPerFrame);
  const out = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * samplesPerFrame;
    const end = start + samplesPerFrame;
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const s = pcm[i] / 32768;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / samplesPerFrame);
    out[f] = 20 * Math.log10(Math.max(rms, 1e-6));
  }
  return out;
}

/**
 * Extract 10ms RMS dBFS frame curve for a video/audio source; fails open with `null`.
 * Supports optional `{ startMs, endMs }` windowed extraction, returning `offsetMs` matching `startMs`.
 * @param {string} videoPath
 * @param {{ timeoutMs?: number, signal?: AbortSignal, frameMs?: number, pcm?: Int16Array, startMs?: number, endMs?: number }} [opts]
 * @returns {Promise<{ frameMs: number, sampleRate: number, offsetMs: number, rmsDb: Float32Array } | null>}
 */
export async function extractAudioFrameRmsDb(videoPath, opts = {}) {
  const rawFrameMs = Number(opts?.frameMs);
  const frameMs = Number.isFinite(rawFrameMs) && rawFrameMs > 0 ? rawFrameMs : 10;
  const rawStartMs = Number(opts?.startMs);
  const rawEndMs = Number(opts?.endMs);
  const hasRange = Number.isFinite(rawStartMs) && rawStartMs >= 0 && Number.isFinite(rawEndMs) && rawEndMs > rawStartMs;
  const offsetMs = hasRange ? Math.round(rawStartMs) : 0;
  try {
    const pcm = opts.pcm ?? await extractAudioPcm16k(videoPath, {
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      ...(hasRange ? { startMs: offsetMs, endMs: rawEndMs } : {}),
    });
    if (!pcm || !pcm.length) return null;
    const rmsDb = computeFrameRmsDb(pcm, 16000, frameMs);
    if (!rmsDb.length) return null;
    return { frameMs, sampleRate: 16000, offsetMs, rmsDb };
  } catch {
    return null;
  }
}

/**
 * Normalize either a plain `Float32Array | number[]` RMS curve or a scoped `{ rmsDb, offsetMs, frameMs }` object.
 * @param {any} rmsInput
 * @param {number} [defaultFrameMs]
 * @returns {{ values: Float32Array | number[] | null, offsetMs: number, frameMs: number }}
 */
function resolveRmsCurve(rmsInput, defaultFrameMs = 10) {
  if (!rmsInput) return { values: null, offsetMs: 0, frameMs: defaultFrameMs };
  if (rmsInput.rmsDb && typeof rmsInput.rmsDb.length === 'number') {
    const fm = Number.isFinite(rmsInput.frameMs) && rmsInput.frameMs > 0 ? Number(rmsInput.frameMs) : defaultFrameMs;
    const off = Number.isFinite(rmsInput.offsetMs) && rmsInput.offsetMs >= 0 ? Number(rmsInput.offsetMs) : 0;
    return { values: rmsInput.rmsDb.length ? rmsInput.rmsDb : null, offsetMs: off, frameMs: fm };
  }
  if (typeof rmsInput.length === 'number') {
    return { values: rmsInput.length ? rmsInput : null, offsetMs: 0, frameMs: defaultFrameMs };
  }
  return { values: null, offsetMs: 0, frameMs: defaultFrameMs };
}

/**
 * Normalize ASR word timings and filter pure punctuation tokens.
 * @param {Array<any>} [words]
 * @returns {Array<{ text: string, startMs: number, endMs: number }>}
 */
export function normalizeTimedWords(words = []) {
  if (!Array.isArray(words) || !words.length) return [];
  /** @type {Array<{ text: string, startMs: number, endMs: number }>} */
  const out = [];
  for (const w of words) {
    const text = String(w?.text ?? w?.token ?? '').trim();
    if (!text.replace(ALL_PUNCT_RE, '')) continue;
    const startMs = Number.isFinite(w?.startMs) ? Number(w.startMs) : Math.round(Number(w?.start) * 1000);
    const endMs = Number.isFinite(w?.endMs) ? Number(w.endMs) : Math.round(Number(w?.end) * 1000);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    out.push({ text, startMs, endMs });
  }
  return out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/**
 * Locate nearest preceding and following non-punctuation words relative to `[cutStartMs, cutEndMs]`.
 * @param {number} cutStartMs
 * @param {number} cutEndMs
 * @param {Array<any>} [words]
 */
export function findNearestNeighborWords(cutStartMs, cutEndMs, words = []) {
  const normalized = normalizeTimedWords(words);
  /** @type {{ text: string, startMs: number, endMs: number } | null} */
  let prevWord = null;
  /** @type {{ text: string, startMs: number, endMs: number } | null} */
  let nextWord = null;
  for (const w of normalized) {
    if (w.endMs <= cutStartMs + 10 && w.startMs < cutStartMs) {
      prevWord = w;
    } else if (!nextWord && w.startMs >= cutEndMs - 10 && w.endMs > cutEndMs) {
      nextWord = w;
      break;
    }
  }
  return {
    prevWord,
    nextWord,
    prevWordGapMs: prevWord ? Math.max(0, Math.round(cutStartMs - prevWord.endMs)) : null,
    nextWordGapMs: nextWord ? Math.max(0, Math.round(nextWord.startMs - cutEndMs)) : null,
  };
}

/**
 * Power-domain RMS energy (dBFS) over `[startMs, endMs]`, or `null` when unavailable.
 * Averages linear power so a 10-20ms trailing silence frame never artificially drags -12dB speech below -24dB.
 * @param {Float32Array | number[] | null | undefined} rmsDb
 * @param {number} startMs
 * @param {number} endMs
 * @param {number} [frameMs]
 * @returns {number | null}
 */
export function meanRmsDbInWindow(rmsDb, startMs, endMs, frameMs = 10) {
  const { values, offsetMs, frameMs: resolvedFrameMs } = resolveRmsCurve(rmsDb, frameMs);
  if (!values || !values.length || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  const f0 = Math.max(0, Math.floor((startMs - offsetMs) / resolvedFrameMs));
  const f1 = Math.min(values.length - 1, Math.floor((endMs - offsetMs) / resolvedFrameMs));
  if (f1 < f0) return null;
  let sumPower = 0;
  let count = 0;
  for (let i = f0; i <= f1; i++) {
    const db = values[i];
    if (Number.isFinite(db)) {
      sumPower += Math.pow(10, db / 10);
      count += 1;
    }
  }
  if (count === 0) return null;
  const meanDb = 10 * Math.log10(Math.max(sumPower / count, 1e-12));
  return Number(meanDb.toFixed(2));
}

/**
 * Find the timestamp (ms) of the lowest acoustic RMS energy inside `[searchStartMs, searchEndMs]`.
 * Prefers frames nearest to `fallbackMs` when energies tie.
 * @param {any} rmsDb
 * @param {number} searchStartMs
 * @param {number} searchEndMs
 * @param {number} fallbackMs
 * @param {number} [frameMs]
 */
function findLowestEnergyMs(rmsDb, searchStartMs, searchEndMs, fallbackMs, frameMs = 10) {
  const { values, offsetMs, frameMs: resolvedFrameMs } = resolveRmsCurve(rmsDb, frameMs);
  const lo = Math.round(searchStartMs);
  const hi = Math.round(searchEndMs);
  if (hi <= lo) return Math.round(fallbackMs);
  if (!values || !values.length) return Math.round(Math.min(hi, Math.max(lo, fallbackMs)));
  const f0 = Math.max(0, Math.floor((lo - offsetMs) / resolvedFrameMs));
  const f1 = Math.min(values.length - 1, Math.floor((hi - offsetMs) / resolvedFrameMs));
  if (f1 < f0) return Math.round(Math.min(hi, Math.max(lo, fallbackMs)));
  let bestFrame = -1;
  let bestDb = Infinity;
  let bestDist = Infinity;
  for (let i = f0; i <= f1; i++) {
    const db = values[i];
    if (!Number.isFinite(db)) continue;
    const centerMs = offsetMs + i * resolvedFrameMs + resolvedFrameMs / 2;
    const dist = Math.abs(centerMs - fallbackMs);
    if (db < bestDb - 0.15 || (Math.abs(db - bestDb) <= 0.15 && dist < bestDist)) {
      bestDb = db;
      bestFrame = i;
      bestDist = dist;
    }
  }
  if (bestFrame < 0) return Math.round(Math.min(hi, Math.max(lo, fallbackMs)));
  const candidateMs = Math.round(offsetMs + bestFrame * resolvedFrameMs + resolvedFrameMs / 2);
  return Math.max(lo, Math.min(hi, candidateMs));
}

/**
 * Detect severed countdown risk ("三走", "倒数三", or cut ending at "三/二" while next cue/word finishes within 1.5s).
 * Never false-positives on complete countdowns ("三、二、一，上链接") or ordinary quantities ("399", "三件").
 * @param {string} cutText
 * @param {number} cutEndMs
 * @param {Array<any>} [cues]
 * @param {Array<any>} [words]
 */
export function hasHalfCountdownRisk(cutText, cutEndMs, cues = [], words = []) {
  const text = String(cutText ?? '').trim();
  if (!text) return false;
  let nextText = '';
  if (Array.isArray(cues) && cues.length && Number.isFinite(cutEndMs)) {
    const nextCue = cues
      .filter((c) => Number.isFinite(c?.startMs) && c.startMs >= cutEndMs - 20 && (c.startMs - cutEndMs) <= 1500 && String(c?.text ?? '').trim())
      .sort((a, b) => a.startMs - b.startMs)[0];
    if (nextCue) nextText = String(nextCue.text ?? '').trim();
  }
  if (!nextText && Array.isArray(words) && words.length && Number.isFinite(cutEndMs)) {
    const normalized = normalizeTimedWords(words);
    const trailingWords = normalized.filter((w) => w.startMs >= cutEndMs - 20 && (w.startMs - cutEndMs) <= 1500).slice(0, 6);
    if (trailingWords.length) nextText = trailingWords.map((w) => w.text).join('');
  }
  return isHalfCountdownText(text, nextText);
}

/**
 * Compute per-cut boundary risk diagnostics matching the anti-truncation benchmark metrics.
 * @param {{ startMs: number, endMs: number, text?: string }} cut
 * @param {{ cues?: Array<any>, words?: Array<any>, rmsDb?: Float32Array | number[] | null, frameMs?: number }} [options]
 */
export function computeCutBoundaryDiagnostics(cut, { cues = [], words = [], rmsDb = null, frameMs = 10 } = {}) {
  const startMs = Number(cut?.startMs ?? 0);
  const endMs = Number(cut?.endMs ?? startMs);
  const text = String(cut?.text ?? '').trim();
  const { prevWord, nextWord, prevWordGapMs, nextWordGapMs } = findNearestNeighborWords(startMs, endMs, words);
  const tailAudioEnergyDb = meanRmsDbInWindow(rmsDb, endMs - 60, endMs + 20, frameMs);
  const continuousSpeechTail = nextWordGapMs !== null
    && nextWordGapMs < CONTINUOUS_TAIL_GAP_MS
    && (tailAudioEnergyDb === null || tailAudioEnergyDb > CONTINUOUS_TAIL_ENERGY_DB);
  const halfCountdownRisk = hasHalfCountdownRisk(text, endMs, cues, words);
  const trailingConjunction = hasDanglingTrailingConjunction(text);
  const trailingStutter = hasTrailingStutterClause(text);
  const incompleteCausal = hasIncompleteCausalSetup(text);
  const continuousOpenClause = continuousSpeechTail && !/[。！？!?]\s*$/u.test(text);
  const danglingTailRisk = Boolean(
    halfCountdownRisk
    || trailingConjunction
    || trailingStutter
    || incompleteCausal
    || continuousOpenClause,
  );
  /** @type {string[]} */
  const reasons = [];
  if (halfCountdownRisk) reasons.push('half_countdown');
  if (trailingConjunction) reasons.push('dangling_conjunction');
  if (trailingStutter) reasons.push('trailing_stutter');
  if (incompleteCausal) reasons.push('incomplete_causal_setup');
  if (continuousSpeechTail) reasons.push('continuous_speech_tail');
  return {
    prevWord,
    nextWord,
    prevWordGapMs,
    nextWordGapMs,
    tailAudioEnergyDb,
    continuousSpeechTail,
    halfCountdownRisk,
    danglingTailRisk,
    reasons,
  };
}

/**
 * Align cut start/end edges using acoustic valleys while enforcing >=20ms anti-intrusion locks
 * against previous/next neighbor words. Strictly edge-only: never splits a single clip.
 * @param {{ startMs: number, endMs: number, text?: string }} cut
 * @param {{ words?: Array<any>, rmsDb?: Float32Array | number[] | null, frameMs?: number, minStartMs?: number, maxEndMs?: number }} [options]
 */
export function alignCutEdgeWithLocks(cut, {
  words = [],
  rmsDb = null,
  frameMs = 10,
  minStartMs = 0,
  maxEndMs = Infinity,
} = {}) {
  const origStart = Math.round(Number(cut?.startMs ?? 0));
  const origEnd = Math.round(Math.max(origStart + 1, Number(cut?.endMs ?? origStart + 1)));
  const { prevWord, nextWord, prevWordGapMs, nextWordGapMs } = findNearestNeighborWords(origStart, origEnd, words);

  // Hard anti-intrusion bounds
  const hardMinStart = Math.max(
    minStartMs,
    prevWord ? prevWord.endMs + ANTI_INTRUSION_LOCK_MS : minStartMs,
  );
  const hardMaxEnd = Math.min(
    maxEndMs,
    nextWord ? nextWord.startMs - ANTI_INTRUSION_LOCK_MS : maxEndMs,
  );

  // Head edge: never move forward past origStart (avoid eating the first word);
  // only search left into silence gap if gap >= 20ms and within [-80..-50ms] clamped by hardMinStart.
  const { values: rmsValues } = resolveRmsCurve(rmsDb, frameMs);
  let alignedStartMs = origStart;
  let lockedByPrevWord = false;
  if (prevWord && origStart - prevWord.endMs < ANTI_INTRUSION_LOCK_MS) {
    alignedStartMs = origStart;
    lockedByPrevWord = true;
  } else if (hardMinStart < origStart) {
    const earliest = Math.max(origStart - HEAD_SEARCH_MAX_MS, hardMinStart);
    const latest = Math.max(earliest, Math.min(origStart, origStart - HEAD_SEARCH_MIN_MS));
    if (rmsValues && rmsValues.length) {
      alignedStartMs = findLowestEnergyMs(rmsDb, earliest, latest, Math.max(earliest, origStart - HEAD_SEARCH_MIN_MS), frameMs);
    } else if (origStart - earliest >= HEAD_SEARCH_MIN_MS) {
      alignedStartMs = latest;
    } else {
      alignedStartMs = origStart;
    }
    if (prevWord && alignedStartMs === hardMinStart) lockedByPrevWord = true;
  }
  alignedStartMs = Math.max(minStartMs, Math.min(origStart, Math.round(alignedStartMs)));

  // Tail edge: never move backward past origEnd (avoid eating the last word);
  // if gap < 20ms, leave intact; otherwise search acoustic valley bounded by hardMaxEnd.
  let alignedEndMs = origEnd;
  let lockedByNextWord = false;
  const tailAudioEnergyDb = meanRmsDbInWindow(rmsDb, origEnd - 60, origEnd + 20, frameMs);
  if (nextWord && nextWord.startMs - origEnd < ANTI_INTRUSION_LOCK_MS) {
    alignedEndMs = origEnd;
    lockedByNextWord = true;
  } else if (hardMaxEnd > origEnd) {
    const maxSafeEnd = Math.min(origEnd + TAIL_SEARCH_MAX_MS, hardMaxEnd);
    const isTightContinuousTail = nextWordGapMs !== null
      && nextWordGapMs < CONTINUOUS_TAIL_GAP_MS
      && (tailAudioEnergyDb === null || tailAudioEnergyDb > CONTINUOUS_TAIL_ENERGY_DB);
    if (isTightContinuousTail) {
      const searchHi = Math.min(maxSafeEnd, origEnd + 40);
      alignedEndMs = rmsValues && rmsValues.length
        ? findLowestEnergyMs(rmsDb, origEnd, searchHi, searchHi, frameMs)
        : Math.max(origEnd, searchHi);
      if (nextWord && alignedEndMs === hardMaxEnd) lockedByNextWord = true;
    } else {
      const minSafeEnd = Math.min(maxSafeEnd, origEnd + TAIL_SEARCH_MIN_MS);
      if (rmsValues && rmsValues.length) {
        alignedEndMs = findLowestEnergyMs(rmsDb, minSafeEnd, maxSafeEnd, minSafeEnd, frameMs);
      } else if (maxSafeEnd >= origEnd + TAIL_SEARCH_MIN_MS) {
        alignedEndMs = minSafeEnd;
      } else {
        alignedEndMs = origEnd;
      }
      if (nextWord && alignedEndMs === hardMaxEnd) lockedByNextWord = true;
    }
  }
  alignedEndMs = Math.min(maxEndMs, Math.max(origEnd, Math.round(alignedEndMs)));
  if (alignedEndMs <= alignedStartMs) {
    alignedStartMs = origStart;
    alignedEndMs = origEnd;
  }

  return {
    startMs: alignedStartMs,
    endMs: alignedEndMs,
    headShiftMs: alignedStartMs - origStart,
    tailShiftMs: alignedEndMs - origEnd,
    prevWordGapMs,
    nextWordGapMs,
    tailAudioEnergyDb,
    lockedByPrevWord,
    lockedByNextWord,
  };
}

/**
 * Apply edge-only acoustic alignment + >=20ms neighbor-word lock across a plan's clip list.
 * Guarantees same-source clips remain non-overlapping and never leaks non-standard fields onto clip core geometry.
 * @template {{ startMs: number, endMs: number, text?: string, sourceId?: string, acousticEdgeAligned?: boolean, visualPayoffExtended?: boolean }} T
 * @param {T[]} clips
 * @param {{ words?: Array<any>, rmsDb?: Float32Array | number[] | null, frameMs?: number, scope?: { startMs?: number, endMs?: number } | null, scopes?: Array<{ startMs?: number, endMs?: number }> | null }} [options]
 * @returns {T[]}
 */
export function refinePlanClipEdges(clips, { words = [], rmsDb = null, frameMs = 10, scope = null, scopes = null } = {}) {
  if (!Array.isArray(clips) || !clips.length) return clips;
  const rawScopeStart = scope?.startMs;
  const rawScopeEnd = scope?.endMs;
  const scopeStart = typeof rawScopeStart === 'number' && Number.isFinite(rawScopeStart) ? rawScopeStart : 0;
  const scopeEnd = typeof rawScopeEnd === 'number' && Number.isFinite(rawScopeEnd) ? rawScopeEnd : Infinity;
  const validScopes = Array.isArray(scopes)
    ? scopes.filter((s) => Number.isFinite(Number(s?.startMs)) && Number.isFinite(Number(s?.endMs)) && Number(s.endMs) > Number(s.startMs))
    : [];
  const normalizedWords = normalizeTimedWords(words);

  /** @type {T[]} */
  const out = clips.map((clip) => ({ ...clip }));
  for (let i = 0; i < out.length; i++) {
    const clip = out[i];
    if (clip?.acousticEdgeAligned === true) continue;
    if (!Number.isFinite(clip?.startMs) || !Number.isFinite(clip?.endMs) || clip.endMs <= clip.startMs) continue;
    let minStartMs = scopeStart;
    let maxEndMs = scopeEnd;
    for (const s of validScopes) {
      const sStart = Number(s.startMs);
      const sEnd = Number(s.endMs);
      if (clip.startMs >= sStart && clip.endMs <= sEnd) {
        if (sStart > minStartMs) minStartMs = sStart;
        if (sEnd < maxEndMs) maxEndMs = sEnd;
      }
    }
    for (let j = 0; j < out.length; j++) {
      if (j === i) continue;
      const other = out[j];
      if (!other || (other.sourceId ?? null) !== (clip.sourceId ?? null)) continue;
      if (other.endMs <= clip.startMs && other.endMs > minStartMs) minStartMs = other.endMs;
      if (other.startMs >= clip.endMs && other.startMs < maxEndMs) maxEndMs = other.startMs;
    }
    const clipCapMs = clip.visualPayoffExtended ? MAX_EXTENDED_PAYOFF_CUT_MS : MAX_SINGLE_CUT_PACING_MS;
    const origDur = clip.endMs - clip.startMs;
    const effectiveMaxEnd = origDur <= clipCapMs ? Math.min(maxEndMs, clip.startMs + clipCapMs) : maxEndMs;
    const aligned = alignCutEdgeWithLocks(clip, {
      words: normalizedWords,
      rmsDb,
      frameMs,
      minStartMs,
      maxEndMs: effectiveMaxEnd,
    });
    if (origDur <= clipCapMs && (aligned.endMs - aligned.startMs) > clipCapMs) {
      aligned.startMs = clip.startMs;
      aligned.endMs = Math.min(aligned.endMs, clip.startMs + clipCapMs);
      aligned.headShiftMs = 0;
      aligned.tailShiftMs = aligned.endMs - clip.endMs;
    }
    clip.startMs = aligned.startMs;
    clip.endMs = aligned.endMs;
    if (aligned.headShiftMs !== 0 || aligned.tailShiftMs !== 0) {
      clip.acousticEdgeAligned = true;
    }
  }
  return out;
}
