// @ts-check
/**
 * Local FFmpeg PCM acoustic speaker anchoring & cross-segment voice consistency verification.
 * Pure Node.js + FFmpeg (16kHz mono PCM, autocorrelation F0 + 512-pt radix-2 FFT spectral centroid).
 * Zero external npm dependencies; fails open cleanly if media/FFmpeg is unavailable.
 */
import { execFile } from 'node:child_process';
import { ASR_SPEAKER_SEGMENT_MS, analyzeSpeakers, isOffscreenAssistantCue } from './speech-granularity.mjs';

const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 400; // 25ms
const HOP_SAMPLES = 160;   // 10ms
const FFT_SIZE = 512;
const MIN_LAG = Math.floor(SAMPLE_RATE / 457); // ~35
const MAX_LAG = Math.ceil(SAMPLE_RATE / 55);   // ~291

const HANN_WINDOW = (() => {
  const win = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FRAME_SAMPLES; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FRAME_SAMPLES - 1)));
  }
  return win;
})();

const BIT_REV = (() => {
  const rev = new Uint16Array(FFT_SIZE);
  const bits = Math.log2(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = r;
  }
  return rev;
})();

/** @param {number[]} values */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * In-place radix-2 Cooley-Tukey FFT on real input of length 512.
 * @param {Float64Array} re
 * @param {Float64Array} im
 */
function fft512(re, im) {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = BIT_REV[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let i = 0; i < FFT_SIZE; i += size) {
      for (let k = 0; k < half; k++) {
        const angle = step * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const idx1 = i + k;
        const idx2 = idx1 + half;
        const tr = wr * re[idx2] - wi * im[idx2];
        const ti = wr * im[idx2] + wi * re[idx2];
        re[idx2] = re[idx1] - tr;
        im[idx2] = im[idx1] - ti;
        re[idx1] += tr;
        im[idx1] += ti;
      }
    }
  }
}

/**
 * Extract single-channel 16kHz s16le PCM samples from a video/audio file in one FFmpeg pass.
 * @param {string} videoPath
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Int16Array>}
 */
/**
 * Extract 16kHz mono s16le PCM samples from a video/audio file via FFmpeg.
 * @param {string} videoPath
 * @param {{ timeoutMs?: number, signal?: AbortSignal, startMs?: number, endMs?: number }} [opts]
 * @returns {Promise<Int16Array>}
 */
export function extractAudioPcm16k(videoPath, opts = {}) {
  const { timeoutMs = 45_000, signal } = opts;
  const rawStart = Number(opts?.startMs);
  const rawEnd = Number(opts?.endMs);
  const hasRange = Number.isFinite(rawStart) && rawStart >= 0 && Number.isFinite(rawEnd) && rawEnd > rawStart;
  const args = [
    '-nostdin',
    '-v', 'error',
    ...(hasRange ? ['-ss', String(rawStart / 1000)] : []),
    '-i', videoPath,
    ...(hasRange ? ['-t', String((rawEnd - rawStart) / 1000)] : []),
    '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1',
  ];
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      args,
      { encoding: 'buffer', maxBuffer: 256 << 20, timeout: timeoutMs, signal, windowsHide: true },
      (err, stdout) => {
        if (err || !Buffer.isBuffer(stdout) || stdout.length < 2) {
          reject(err || new Error('Empty audio PCM output'));
          return;
        }
        const alignedBytes = stdout.length - (stdout.length % 2);
        const copy = Buffer.allocUnsafe(alignedBytes);
        stdout.copy(copy, 0, 0, alignedBytes);
        resolve(new Int16Array(copy.buffer, copy.byteOffset, alignedBytes / 2));
      },
    );
  });
}

/**
 * Compute F0 (Hz), spectral centroid (Hz), high-frequency ratio (>= 2kHz), and RMS (dBFS) for a cue span.
 * @param {Int16Array} pcm
 * @param {number} sampleRate
 * @param {number} startMs
 * @param {number} endMs
 */
export function measureCueAcousticProfile(pcm, sampleRate, startMs, endMs) {
  const totalSamples = pcm.length;
  const i0 = Math.max(0, Math.floor((startMs / 1000) * sampleRate));
  const i1 = Math.min(totalSamples, Math.ceil((endMs / 1000) * sampleRate));
  if (i1 <= i0) {
    return { rmsDb: -120, f0Hz: null, centroidHz: null, highFreqRatio: null, voicedFrames: 0 };
  }

  const minLag = Math.max(10, Math.floor(sampleRate / 457));
  const maxLag = Math.min(FRAME_SAMPLES - 16, Math.ceil(sampleRate / 55));

  let cueSumSq = 0;
  for (let i = i0; i < i1; i++) {
    const s = pcm[i] / 32768;
    cueSumSq += s * s;
  }
  const cueRms = Math.sqrt(cueSumSq / (i1 - i0));
  const rmsDb = Number((20 * Math.log10(Math.max(cueRms, 1e-6))).toFixed(2));

  /** @type {number[]} */
  const f0s = [];
  /** @type {number[]} */
  const centroids = [];
  /** @type {number[]} */
  const highRatios = [];
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const binHz = sampleRate / FFT_SIZE;

  for (let start = i0; start + FRAME_SAMPLES <= i1; start += HOP_SAMPLES) {
    let frameSumSq = 0;
    for (let n = 0; n < FRAME_SAMPLES; n++) {
      const s = pcm[start + n] / 32768;
      frameSumSq += s * s;
    }
    const frameRms = Math.sqrt(frameSumSq / FRAME_SAMPLES);
    const frameDb = 20 * Math.log10(Math.max(frameRms, 1e-6));
    if (frameDb < -42) continue;

    // 1) Autocorrelation F0 over [55Hz, 457Hz]
    let bestLag = -1;
    let bestCorr = 0;
    /** @type {Array<{ lag: number, corr: number }>} */
    const lagCorrs = [];
    for (let lag = minLag; lag <= maxLag; lag++) {
      const nCount = FRAME_SAMPLES - lag;
      let num = 0;
      let denA = 0;
      let denB = 0;
      for (let n = 0; n < nCount; n++) {
        const a = pcm[start + n] / 32768;
        const b = pcm[start + n + lag] / 32768;
        num += a * b;
        denA += a * a;
        denB += b * b;
      }
      const den = Math.sqrt(denA * denB);
      const corr = den > 1e-12 ? num / den : 0;
      lagCorrs.push({ lag, corr });
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }
    if (bestCorr >= 0.45 && bestLag > 0) {
      // Prefer the earliest strong peak (>= 0.85 * bestCorr and >= 0.45) to reduce subharmonic octave-halving errors.
      const threshold = Math.max(0.45, bestCorr * 0.85);
      let chosenLag = bestLag;
      for (let k = 1; k < lagCorrs.length - 1; k++) {
        const cur = lagCorrs[k];
        if (cur.corr >= threshold && cur.corr >= lagCorrs[k - 1].corr && cur.corr >= lagCorrs[k + 1].corr) {
          chosenLag = cur.lag;
          break;
        }
      }
      f0s.push(sampleRate / chosenLag);
    }

    // 2) 512-point FFT spectral centroid & high-frequency energy ratio (>= 2000Hz)
    re.fill(0);
    im.fill(0);
    for (let n = 0; n < FRAME_SAMPLES; n++) {
      re[n] = (pcm[start + n] / 32768) * HANN_WINDOW[n];
    }
    fft512(re, im);
    let weightedSum = 0;
    let totalEnergy = 0;
    let highEnergy = 0;
    const halfBins = FFT_SIZE >> 1;
    for (let k = 1; k < halfBins; k++) {
      const mag2 = re[k] * re[k] + im[k] * im[k];
      const freq = k * binHz;
      totalEnergy += mag2;
      weightedSum += freq * mag2;
      if (freq >= 2000) highEnergy += mag2;
    }
    if (totalEnergy > 1e-12) {
      centroids.push(weightedSum / totalEnergy);
      highRatios.push(highEnergy / totalEnergy);
    }
  }

  const f0Med = median(f0s);
  const centMed = median(centroids);
  const highMed = median(highRatios);
  return {
    rmsDb,
    f0Hz: f0Med !== null ? Number(f0Med.toFixed(1)) : null,
    centroidHz: centMed !== null ? Number(centMed.toFixed(1)) : null,
    highFreqRatio: highMed !== null ? Number(highMed.toFixed(4)) : null,
    voicedFrames: f0s.length,
  };
}

/**
 * Align drifted local speaker IDs across multi-segment ASR runs using acoustic vocal profiles.
 * @param {Array<any>} cues
 * @param {Array<ReturnType<typeof measureCueAcousticProfile>>} profiles
 */
export function alignSpeakersAcrossSegments(cues = [], profiles = []) {
  if (!Array.isArray(cues) || cues.length < 2 || profiles.length !== cues.length) {
    return { cues, alignedCount: 0 };
  }
  const hasExplicitSeg = cues.some((c) => c?.segmentId !== undefined && c?.segmentId !== null);
  /** @type {string[]} */
  const segIds = [];
  let autoSeg = 0;
  for (let i = 0; i < cues.length; i++) {
    if (hasExplicitSeg) {
      segIds.push(String(cues[i]?.segmentId ?? '0'));
    } else {
      if (i > 0 && (Number(cues[i]?.startMs ?? 0) - Number(cues[i - 1]?.endMs ?? 0)) >= 600_000) {
        autoSeg += 1;
      }
      const startMs = Number(cues[i]?.startMs ?? 0);
      const endMs = Number(cues[i]?.endMs ?? startMs);
      const mid = endMs > startMs ? (startMs + endMs) / 2 : startMs;
      const timeBucket = Math.floor(Math.max(0, mid) / ASR_SPEAKER_SEGMENT_MS);
      segIds.push(`${timeBucket}:${autoSeg}`);
    }
  }
  const distinctSegs = [...new Set(segIds)];
  if (distinctSegs.length < 2) return { cues, alignedCount: 0 };

  /** @type {Map<string, Map<string, { durationMs: number, f0s: number[], centroids: number[] }>>} */
  const perSegSpeaker = new Map();
  for (let i = 0; i < cues.length; i++) {
    const rawSpk = cues[i]?.speaker ?? cues[i]?.additions?.speaker;
    const spk = typeof rawSpk === 'string' && rawSpk.trim() ? rawSpk.trim() : '';
    if (!spk) continue;
    const seg = segIds[i];
    let segMap = perSegSpeaker.get(seg);
    if (!segMap) { segMap = new Map(); perSegSpeaker.set(seg, segMap); }
    let entry = segMap.get(spk);
    if (!entry) { entry = { durationMs: 0, f0s: [], centroids: [] }; segMap.set(spk, entry); }
    entry.durationMs += Math.max(250, Number(cues[i]?.endMs ?? 0) - Number(cues[i]?.startMs ?? 0));
    const p = profiles[i];
    if (p?.voicedFrames >= 3 && p.f0Hz && p.centroidHz) {
      entry.f0s.push(p.f0Hz);
      entry.centroids.push(p.centroidHz);
    }
  }

  // Reference segment: the one with the longest total labeled duration.
  let refSeg = null;
  let refDur = -1;
  for (const [seg, map] of perSegSpeaker.entries()) {
    const sum = [...map.values()].reduce((acc, v) => acc + v.durationMs, 0);
    if (sum > refDur) { refDur = sum; refSeg = seg; }
  }
  if (!refSeg) return { cues, alignedCount: 0 };
  const refRanked = [...(perSegSpeaker.get(refSeg)?.entries() ?? [])].sort((a, b) => b[1].durationMs - a[1].durationMs);
  if (!refRanked.length) return { cues, alignedCount: 0 };
  const [refPrimaryId, refPrimaryStats] = refRanked[0];
  const refF0 = median(refPrimaryStats.f0s);
  const refCentroid = median(refPrimaryStats.centroids);
  if (!refF0 || !refCentroid) return { cues, alignedCount: 0 };

  /** @param {number} f0 @param {number} cent */
  const voiceDistance = (f0, cent) => {
    const rawSemi = 12 * Math.abs(Math.log2(f0 / refF0));
    const centRatio = Math.abs(cent - refCentroid) / refCentroid;
    const isOctave = Math.abs(rawSemi - 12) <= 1.8 && centRatio <= 0.25;
    return { rawSemi, effSemi: isOctave ? 0 : rawSemi, centRatio };
  };

  /** @type {Map<string, Map<string, string>>} */
  const remap = new Map();
  for (const [seg, map] of perSegSpeaker.entries()) {
    if (seg === refSeg) continue;
    const segMap = new Map();
    const entries = [...map.entries()];
    // Skip alignment only when refPrimaryId in this segment matches BOTH F0 (octave-aware) AND spectral centroid.
    const rawPrimaryEntry = map.get(refPrimaryId);
    const rawPrimaryF0 = rawPrimaryEntry ? median(rawPrimaryEntry.f0s) : null;
    const rawPrimaryCent = rawPrimaryEntry ? median(rawPrimaryEntry.centroids) : null;
    const rawPrimaryDist = rawPrimaryF0 !== null && rawPrimaryCent !== null ? voiceDistance(rawPrimaryF0, rawPrimaryCent) : null;
    const rawPrimaryMatches = rawPrimaryDist !== null && rawPrimaryDist.effSemi <= 3.5 && rawPrimaryDist.centRatio <= 0.40;
    if (rawPrimaryMatches) continue;
    let bestCand = null;
    let bestDist = Infinity;
    for (const [spk, info] of entries) {
      const f0 = median(info.f0s);
      const cent = median(info.centroids);
      if (!f0 || !cent) continue;
      const { effSemi, centRatio } = voiceDistance(f0, cent);
      if (effSemi <= 3.2 && centRatio <= 0.35) {
        const dist = effSemi + centRatio * 5;
        if (dist < bestDist) { bestDist = dist; bestCand = spk; }
      }
    }
    if (bestCand && bestCand !== refPrimaryId) {
      // Swap labels inside this segment if refPrimaryId was assigned to someone else, or promote bestCand.
      if (map.has(refPrimaryId)) segMap.set(refPrimaryId, `${refPrimaryId}_drifted_${seg}`);
      segMap.set(bestCand, refPrimaryId);
      remap.set(seg, segMap);
    }
  }

  if (!remap.size) return { cues, alignedCount: 0 };
  let alignedCount = 0;
  const out = cues.map((cue, i) => {
    const segMap = remap.get(segIds[i]);
    if (!segMap) return cue;
    const rawSpk = String(cue?.speaker ?? cue?.additions?.speaker ?? '').trim();
    const mapped = segMap.get(rawSpk);
    if (!mapped || mapped === rawSpk) return cue;
    alignedCount += 1;
    const next = { ...cue, speaker: mapped };
    if (next.additions && typeof next.additions === 'object') {
      next.additions = { ...next.additions, speaker: mapped };
    }
    return next;
  });
  return { cues: out, alignedCount };
}

/**
 * Verify per-cue acoustic consistency against the primary host's vocal baseline (F0 + spectral centroid + RMS).
 * Flags only unambiguous vocal shifts (`acousticMismatch: true`) so excited shouting hooks are never falsely blocked.
 * @param {Array<any>} cues
 * @param {Array<ReturnType<typeof measureCueAcousticProfile>>} profiles
 * @param {ReturnType<typeof analyzeSpeakers> | null} [speakerStats]
 */
export function verifyAcousticSpeakerConsistency(cues = [], profiles = [], speakerStats = null) {
  if (!Array.isArray(cues) || !cues.length || profiles.length !== cues.length) {
    return { cues, primaryProfile: null, mismatchIndices: /** @type {number[]} */ ([]) };
  }
  const primaryId = speakerStats?.enabled ? speakerStats.primarySpeaker : null;
  /** @type {number[]} */
  const baseF0s = [];
  /** @type {number[]} */
  const baseCentroids = [];
  /** @type {number[]} */
  const baseRmsList = [];
  /** @type {number[]} */
  const baseHighFreqs = [];

  for (let i = 0; i < cues.length; i++) {
    if (speakerStats?.enabled && isOffscreenAssistantCue(cues[i], speakerStats)) continue;
    const rawSpk = String(cues[i]?.speaker ?? cues[i]?.additions?.speaker ?? '').trim();
    if (!speakerStats?.enabled && primaryId && rawSpk && rawSpk !== primaryId) continue;
    const p = profiles[i];
    if (!p || p.voicedFrames < 4 || p.f0Hz === null || p.centroidHz === null) continue;
    baseF0s.push(p.f0Hz);
    baseCentroids.push(p.centroidHz);
    baseRmsList.push(p.rmsDb);
    if (p.highFreqRatio !== null) baseHighFreqs.push(p.highFreqRatio);
  }

  if (baseF0s.length < 4) {
    const annotated = cues.map((c, i) => ({ ...c, acoustic: profiles[i] }));
    return { cues: annotated, primaryProfile: null, mismatchIndices: /** @type {number[]} */ ([]) };
  }

  const baseF0 = /** @type {number} */ (median(baseF0s));
  const baseCentroid = /** @type {number} */ (median(baseCentroids));
  const baseRms = /** @type {number} */ (median(baseRmsList));
  const baseHighFreq = median(baseHighFreqs) ?? 0.2;
  const primaryProfile = {
    f0Hz: Number(baseF0.toFixed(1)),
    centroidHz: Number(baseCentroid.toFixed(1)),
    rmsDb: Number(baseRms.toFixed(2)),
    highFreqRatio: Number(baseHighFreq.toFixed(4)),
    sampleCount: baseF0s.length,
  };

  /** @type {number[]} */
  const mismatchIndices = [];
  const segMs = speakerStats?.segmentMs ?? ASR_SPEAKER_SEGMENT_MS;
  const cueBucket = (/** @type {any} */ cue) => {
    if (cue?.segmentId !== undefined && cue?.segmentId !== null && String(cue.segmentId).trim()) {
      return `seg:${String(cue.segmentId).trim()}`;
    }
    const s = Number.isFinite(cue?.startMs) ? Number(cue.startMs) : 0;
    const e = Number.isFinite(cue?.endMs) ? Number(cue.endMs) : s;
    const mid = e > s ? (s + e) / 2 : s;
    return String(Math.floor(Math.max(0, mid) / segMs));
  };
  const out = cues.map((cue, i) => {
    const p = profiles[i];
    if (!p) return cue;
    const segInfo = speakerStats?.segments?.get(cueBucket(cue));
    const isDegraded = Boolean(segInfo?.diarizationDegraded || (!segInfo && speakerStats?.diarizationDegraded));
    const f0DeltaSemitones = p.f0Hz && baseF0 > 0 ? 12 * Math.abs(Math.log2(p.f0Hz / baseF0)) : 0;
    const centroidRatio = p.centroidHz && baseCentroid > 0 ? Math.abs(p.centroidHz - baseCentroid) / baseCentroid : 0;
    const isOctaveHarmonic = Math.abs(f0DeltaSemitones - 12) <= 1.8 && p.rmsDb > baseRms - 6.0 && centroidRatio < 0.45;
    // When ASR speaker diarization has collapsed into a single dominant speaker (e.g. >=90% share),
    // tighten vocal-shift and off-mic thresholds slightly so assistant interjections are caught without blocking normal host shouts.
    const f0Limit = p.rmsDb > baseRms ? (isDegraded ? 6.0 : 7.0) : (isDegraded ? 4.5 : 5.5);
    const centroidThresh = isDegraded ? 0.36 : 0.45;
    const rmsDropVocal = isDegraded ? 7.0 : 9.0;
    const rmsDropOffmic = isDegraded ? 10.0 : 12.0;
    const condVocalShift = p.voicedFrames >= 4
      && !isOctaveHarmonic
      && f0DeltaSemitones >= f0Limit
      && (centroidRatio >= centroidThresh || p.rmsDb <= baseRms - rmsDropVocal);
    const condMuffledOffmic = p.voicedFrames >= 3
      && p.rmsDb <= baseRms - rmsDropOffmic
      && (p.highFreqRatio ?? baseHighFreq) < baseHighFreq * 0.65;
    const mismatch = condVocalShift || condMuffledOffmic;
    if (mismatch) mismatchIndices.push(i);
    return {
      ...cue,
      acoustic: p,
      ...(isDegraded ? { diarizationDegradedCue: true } : {}),
      ...(mismatch ? { acousticMismatch: true } : {}),
    };
  });

  return { cues: out, primaryProfile, mismatchIndices };
}

/**
 * Full acoustic speaker anchoring pipeline for a source video and its cues.
 * Fails open cleanly if FFmpeg extraction fails.
 * @param {string} videoPath
 * @param {Array<any>} cues
 * @param {{ speakerStats?: ReturnType<typeof analyzeSpeakers> | null, timeoutMs?: number, signal?: AbortSignal, pcm?: Int16Array }} [opts]
 */
export async function analyzeAudioSpeakers(videoPath, cues = [], opts = {}) {
  if (!Array.isArray(cues) || !cues.length) {
    return { cues, primaryProfile: null, alignedCount: 0, mismatchIndices: /** @type {number[]} */ ([]), profiles: [] };
  }
  try {
    const pcm = opts.pcm ?? await extractAudioPcm16k(videoPath, { timeoutMs: opts.timeoutMs, signal: opts.signal });
    const profiles = cues.map((c) => measureCueAcousticProfile(pcm, SAMPLE_RATE, Number(c.startMs ?? 0), Number(c.endMs ?? 0)));
    const aligned = alignSpeakersAcrossSegments(cues, profiles);
    const speakerStats = opts.speakerStats ?? analyzeSpeakers(aligned.cues);
    const verified = verifyAcousticSpeakerConsistency(aligned.cues, profiles, speakerStats);
    return {
      cues: verified.cues,
      primaryProfile: verified.primaryProfile,
      alignedCount: aligned.alignedCount,
      mismatchIndices: verified.mismatchIndices,
      profiles,
    };
  } catch {
    return { cues, primaryProfile: null, alignedCount: 0, mismatchIndices: /** @type {number[]} */ ([]), profiles: [] };
  }
}
