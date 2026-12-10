// @ts-check
/**
 * Media cut encoding, VFR/CFR verification, and clip transcript rebasing helpers for structure exports.
 */
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { broken, encoders, hardwareEncoder, hardwareOptions, hardwarePixelFormat } from '../../../src/encoders.mjs';
import { kill as killProcess } from '../../../src/shared.mjs';
import { diskFull } from './export-fs.mjs';
import { probeSource } from '../nle.mjs';
import { clipCues } from '../captions.mjs';
import { parseVtt, transcriptPath, translationsOf, vttOf } from '../transcripts.mjs';

export const __structureExportStats = {
  encodes: 0,
  cacheHits: 0,
  lastEncoder: /** @type {string | null} */ (null),
  reset() { this.encodes = 0; this.cacheHits = 0; this.lastEncoder = null; },
};

const abortError = () => Object.assign(new Error('已取消'), { name: 'AbortError', code: 'ABORT_ERR' });
const cutError = (/** @type {string} */ message) => Object.assign(new Error(message), { code: 'STRUCTURE_EXPORT_MEDIA', status: 409 });
const checkAborted = (/** @type {AbortSignal | undefined} */ signal) => { if (signal?.aborted) throw abortError(); };
const optionalText = async (/** @type {string} */ file) => fs.readFile(file, 'utf8').catch((/** @type {NodeJS.ErrnoException} */ e) => {
  if (e.code === 'ENOENT') return null;
  throw e;
});

/** @param {any} facts @param {{ exclude?: string[] }} [options] @returns {Promise<string | null>} */
export async function chooseHardwareEncoder(facts, { exclude = [] } = {}) {
  if (!facts?.hasVideo || (facts.w ?? 0) < 256 || (facts.h ?? 0) < 256) return null;
  const have = new Set(await encoders());
  for (const name of exclude) have.delete(name);
  return hardwareEncoder('h264', have);
}

/** @param {unknown} rawFps @param {unknown} [rFps] */
function formatCfrRate(rawFps, rFps = undefined) {
  for (const candidate of [rFps, rawFps]) {
    const fps = Number(candidate);
    if (!Number.isFinite(fps) || fps < 1 || fps > 240) continue;
    for (const base of [24, 30, 60]) {
      if (Math.abs(fps - (base * 1000) / 1001) < 0.01) return `${base * 1000}/1001`;
    }
    const rounded = Math.round(fps);
    if (Math.abs(fps - rounded) < 0.01) return String(rounded);
  }
  const fps = Number(rawFps);
  if (!Number.isFinite(fps) || fps < 1 || fps > 240) return '30';
  return String(Math.round(fps * 1000) / 1000);
}

/** @param {{ sourcePath: string, assetPath: string }} source @param {{ from: number, to: number }} range @param {any} facts @param {string} part @param {number} preroll @param {any} [opts] */
async function encodeRange(source, range, facts, part, preroll, { signal, encodeTimeoutMs, videoEncoder = null, faststart = false, fpsMode = 'passthrough', tailPad = 0 } = {}) {
  checkAborted(signal);
  const fps = facts.fps || 30;
  const bits = Math.max(6_000_000, Math.min(24_000_000, Math.round((facts.w || 1080) * (facts.h || 1920) * fps * 0.22)));
  const fpsArgs = fpsMode === 'cfr' ? ['-fps_mode', 'cfr', '-r', formatCfrRate(fps, facts.rFps)] : ['-fps_mode', 'passthrough'];
  const video = facts.hasVideo
    ? [
      '-map', '0:v:0',
      ...(videoEncoder
        ? hardwareOptions(videoEncoder, bits, { gop: Math.max(15, Math.round(fps * 2)), forcedIdr: true })
        : ['-c:v', 'libx264', '-preset', 'superfast', '-crf', '18', '-threads', '2']),
      '-pix_fmt', videoEncoder ? hardwarePixelFormat(videoEncoder) : 'yuv420p', ...fpsArgs,
    ]
    : ['-vn'];
  const audio = facts.hasAudio ? ['-map', '0:a:0', '-af', 'aresample=48000:async=1:first_pts=0,apad', '-c:a', 'aac', '-b:a', '192k'] : ['-an'];
  const timeoutMs = Number.isFinite(encodeTimeoutMs) && encodeTimeoutMs > 0
    ? encodeTimeoutMs
    : Math.min(900_000, Math.max(180_000, Math.ceil((range.to - range.from + preroll) * 10_000)));
  await new Promise((done, reject) => {
    const seek = Math.max(0, range.from - preroll);
    const child = spawn('ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-y', ...(seek > 0 ? ['-ss', String(seek)] : []), '-i', source.sourcePath,
      ...(range.from > seek ? ['-ss', String(range.from - seek)] : []),
      '-t', String(range.to - range.from + tailPad), ...video, ...audio, '-sn', '-dn', ...(faststart ? ['-movflags', '+faststart'] : []), part], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let message = '', settled = false, timedOut = false, aborted = false;
    const finish = (/** @type {(v?: any) => void} */ fn, /** @type {any} */ arg = undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(arg);
    };
    const onAbort = () => { aborted = true; killProcess(child); finish(reject, abortError()); };
    const timer = setTimeout(() => {
      timedOut = true;
      killProcess(child);
      finish(reject, cutError('选段编码超时，已中止 ffmpeg；请检查原片是否损坏或网络盘读取卡顿后重试'));
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', (bytes) => { message = (message + bytes).slice(-6000); });
    child.on('error', (err) => {
      if (aborted) return finish(reject, abortError());
      if (timedOut) return finish(reject, cutError('选段编码超时，已中止 ffmpeg；请检查原片是否损坏或网络盘读取卡顿后重试'));
      finish(reject, err);
    });
    child.on('close', (code) => {
      if (aborted) return finish(reject, abortError());
      if (timedOut) return finish(reject, cutError('选段编码超时，已中止 ffmpeg；请检查原片是否损坏或网络盘读取卡顿后重试'));
      if (code === 0) return finish(done);
      return finish(reject, Object.assign(cutError(`选段保存失败：${message.trim() || `ffmpeg ${code}`}`), diskFull(message) ? { code: 'ENOSPC' } : {}, { isFfmpegFailure: true }));
    });
  });
}

/** @param {any} actual @param {number} duration @param {number | undefined} fps @param {number} [tailPad] */
export function coversRange(actual, duration, fps, tailPad = 0) {
  const upperTolerance = tailPad + Math.max(0.08, 2 / (fps || 30));
  const videoStartMax = Math.max(0.02, 0.65 / (fps || 30));
  const audioStartMax = Math.max(0.04, 1.5 / (fps || 30));
  return Number.isFinite(actual.duration)
    && actual.duration >= duration - 0.015
    && actual.duration <= duration + upperTolerance
    && actual.trackTimes?.length > 0
    && actual.trackTimes.every((/** @type {{ kind: string, start: number, duration: number }} */ track) => {
      const startOk = track.kind === 'video'
        ? track.start >= -0.03 && track.start <= videoStartMax
        : Math.abs(track.start) <= audioStartMax;
      return startOk
        && track.duration >= duration - 0.015
        && track.start + track.duration >= duration - 0.015
        && track.start + track.duration <= duration + upperTolerance;
    });
}

/** Whether passthrough failed only due to a late-starting VFR video frame drop gap. */
function isLateVideoStartOnly(/** @type {any} */ actual, /** @type {number} */ duration, /** @type {number | undefined} */ fps) {
  const videoStartMax = Math.max(0.02, 0.65 / (fps || 30));
  const audioStartMax = Math.max(0.04, 1.5 / (fps || 30));
  const v = actual?.trackTimes?.find((/** @type {{ kind: string }} */ t) => t.kind === 'video');
  const a = actual?.trackTimes?.find((/** @type {{ kind: string }} */ t) => t.kind === 'audio');
  if (!v || v.start <= videoStartMax) return false;
  return !a || (Math.abs(a.start) <= audioStartMax && a.duration >= duration - 0.015);
}

/** @param {{ sourcePath: string, assetPath: string }} source @param {{ from: number, to: number }} range @param {any} facts @param {string} part @param {any} [options] */
export async function encodeVerifiedRange(source, range, facts, part, options = {}) {
  const duration = range.to - range.from;
  const tailPad = Number.isFinite(facts.duration) ? Math.min(0.034, Math.max(0, facts.duration - range.to)) : 0;
  // Transport streams may seek to an inter frame. Decode ahead of the cut to obtain its references.
  const windows = facts.formatName === 'mpegts' ? [4, 15, 60] : [0, 10, 60];
  let hw = options.hardware === false ? null : await chooseHardwareEncoder(facts, { exclude: options.excludeEncoders });
  let actual;
  let swProbed = false;
  const matchesTracks = (/** @type {any} */ probed) => probed.hasVideo === facts.hasVideo && probed.hasAudio === facts.hasAudio && coversRange(probed, duration, facts.fps, tailPad);
  const runAndProbe = async (/** @type {number} */ preroll, /** @type {string | null} */ videoEncoder, /** @type {'passthrough' | 'cfr'} */ fpsMode = 'passthrough') => {
    __structureExportStats.encodes += 1;
    __structureExportStats.lastEncoder = videoEncoder || 'libx264';
    await encodeRange(source, range, facts, part, preroll, { ...options, videoEncoder, fpsMode, tailPad });
    const probed = await probeSource(part, true, { signal: options.signal });
    checkAborted(options.signal);
    return probed;
  };
  const sourceHint = options.sourceHints?.get(source.sourcePath);
  if (!sourceHint?.preferCfr) {
    for (const preroll of new Set(windows.map((seconds) => Math.min(range.from, seconds)))) {
      checkAborted(options.signal);
      if (hw) {
        try {
          actual = await runAndProbe(preroll, hw);
          if (matchesTracks(actual)) return actual;
          if (!swProbed) {
            swProbed = true;
            const sw = await runAndProbe(preroll, null);
            actual = sw;
            if (matchesTracks(sw)) {
              broken(hw);
              hw = null;
              return sw;
            }
          }
        } catch (err) {
          if (!/** @type {any} */ (err)?.isFfmpegFailure || options.signal?.aborted || /** @type {any} */ (err)?.code === 'ENOSPC') throw err;
          if (hw) broken(hw);
          hw = null;
          actual = await runAndProbe(preroll, null);
        }
      } else {
        actual = await runAndProbe(preroll, null);
      }
      if (matchesTracks(actual)) return actual;
      // Classic VFR drop-frame gap: jump straight to CFR instead of burning 10s+60s passthrough retries.
      if (facts.hasVideo && isLateVideoStartOnly(actual, duration, facts.fps)) break;
    }
  }
  if (facts.hasVideo) {
    // VFR frame-drop gaps at cut start leave passthrough starting late even with preroll; fall back to CFR resampling.
    const cfrWindows = facts.formatName === 'mpegts' ? [4, 15, 60] : [2, 10, 60];
    for (const preroll of new Set(cfrWindows.map((seconds) => Math.min(range.from, seconds)))) {
      checkAborted(options.signal);
      if (hw) {
        try {
          actual = await runAndProbe(preroll, hw, 'cfr');
          if (matchesTracks(actual)) { options.sourceHints?.set(source.sourcePath, { preferCfr: true }); return actual; }
        } catch (err) {
          if (!/** @type {any} */ (err)?.isFfmpegFailure || options.signal?.aborted || /** @type {any} */ (err)?.code === 'ENOSPC') throw err;
          if (hw) broken(hw);
          hw = null;
        }
      }
      actual = await runAndProbe(preroll, null, 'cfr');
      if (matchesTracks(actual)) { options.sourceHints?.set(source.sourcePath, { preferCfr: true }); return actual; }
    }
  }
  const tracks = actual?.trackTimes?.map((/** @type {{ kind: string, start: number, duration: number }} */ t) => `${t.kind === 'video' ? '视频' : '音频'} ${t.start.toFixed(3)}–${(t.start + t.duration).toFixed(3)} 秒`).join('，') || '未读到音视频轨';
  throw cutError(`${source.assetPath}（${range.from}–${range.to} 秒）选段时长或音画轨道不符：预期 ${duration.toFixed(3)} 秒，实际${tracks}`);
}

/**
 * Rebase transcript and translation VTTs for a cut clip, caching parsed source transcripts across the batch.
 * @param {any} snapshot @param {any} source @param {string} asset @param {{ from: number, length: number, speed: number }} span @param {string} directory
 * @param {{ transcriptCache?: Map<string, Promise<{ parsed: any, alt: Map<number, any>, languages: string[] } | null>>, knownHashes?: Map<string, string> }} [options]
 */
export async function transcriptForClip(snapshot, source, asset, span, directory, { transcriptCache, knownHashes } = {}) {
  const loadTranscript = async () => {
    const vttRel = transcriptPath(source.assetPath);
    const original = await optionalText(join(snapshot.root, vttRel));
    if (!original) return null;
    const parsed = parseVtt(original), alt = new Map(), languages = await translationsOf(snapshot.root, source.assetPath);
    for (const language of languages) {
      const langText = await fs.readFile(join(snapshot.root, transcriptPath(source.assetPath, language)), 'utf8');
      for (const line of parseVtt(langText).lines) alt.set(line.startMs, { ...alt.get(line.startMs), [language]: line.text });
    }
    return { parsed, alt, languages };
  };
  let data;
  if (transcriptCache) {
    const vttRel = transcriptPath(source.assetPath);
    const snapVttSha = snapshot.files?.find((/** @type {{ path: string }} */ f) => f.path === vttRel)?.sha256;
    const langShas = snapshot.files?.filter((/** @type {{ path: string }} */ f) => f.path.startsWith(vttRel.slice(0, -4) + '.') && f.path !== vttRel).map((/** @type {{ path: string, sha256: string }} */ f) => `${f.path}:${f.sha256}`).join('|') ?? '';
    const cacheKey = snapVttSha ? `${snapVttSha}|${langShas}` : `${snapshot.root}|${source.assetPath}`;
    let pending = transcriptCache.get(cacheKey);
    if (!pending) {
      pending = loadTranscript();
      transcriptCache.set(cacheKey, pending);
      void pending.catch(() => { if (transcriptCache.get(cacheKey) === pending) transcriptCache.delete(cacheKey); });
    }
    data = await pending;
  } else {
    data = await loadTranscript();
  }
  if (!data) return;
  const { parsed, alt, languages } = data;
  // Use the existing caption cutter, including words, translations and manual subtitle cuts.
  const cues = clipCues(parsed.lines, { fromMs: span.from * 1000, startMs: 0, durMs: span.length * 1000, speed: span.speed }, { alt, cut: parsed.cut });
  const lines = (/** @type {string} */ language = '') => cues.map((cue) => {
    let index = 0;
    const marks = !language && cue.words?.map((word) => {
      const at = cue.text.indexOf(word.text, index);
      index = Math.max(index, at + word.text.length);
      return { index: Math.max(0, at), startMs: Math.round(word.startMs * span.speed) };
    });
    return { text: language ? cue.alt?.[language] ?? '' : cue.text, startMs: Math.round(cue.startMs * span.speed), endMs: Math.round((cue.startMs + cue.durMs) * span.speed), ...(marks ? { marks } : {}) };
  }).filter((line) => line.text);
  const writeAndRecord = async (/** @type {string} */ rel, /** @type {string} */ content) => {
    const buf = Buffer.from(content, 'utf8');
    await fs.writeFile(join(directory, rel), buf);
    if (knownHashes) knownHashes.set(rel, createHash('sha256').update(buf).digest('hex'));
  };
  await writeAndRecord(transcriptPath(asset), vttOf(lines(), { speaker: parsed.speaker, cut: true }));
  for (const language of languages) await writeAndRecord(transcriptPath(asset, language), vttOf(lines(language), { cut: true }));
}
