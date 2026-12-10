// @ts-check
/**
 * Direct FFmpeg export fast-path for plain video timelines (video/sound clips only, no CSS/overrides/burned subtitles).
 * Falls back to null whenever Chromium compositing or page rendering is required.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import { FRAMES_709, hardwarePixelFormat } from '../../../src/encoders.mjs';
import { FILM_FILE, clipFade, clipSpan, kindOf, readFilmFile } from '../../../src/film-doc.mjs';
import { exactRate, ffmpegRate } from '../../../src/rate.mjs';
import { filterScriptOption, kill as killProcess, mix, tempo } from '../../../src/shared.mjs';
import { inProject } from '../files.mjs';
import { probeSource } from '../nle.mjs';
import { tidy } from './export-fs.mjs';

const H264_709 = ['-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0'];
const MAX_DIRECT_INPUTS = 64;

/**
 * Inspect whether an export can bypass Chromium rendering and execute directly via FFmpeg.
 * @param {string} root
 * @param {{ kind: string, codec?: string, clip?: string, range?: [number, number], audio?: boolean, frame?: string }} ask
 * @param {{ clip: unknown, burn: unknown, stage: { w: number, h: number }, size: { w: number, h: number }, place: { vf: string }, signal?: AbortSignal }} ctx
 */
export async function planDirectVideoExport(root, ask, { clip, burn, stage, size, place, signal }) {
  const codec = ask.codec ?? 'h264';
  if (ask.kind !== 'video' || (codec !== 'h264' && codec !== 'hevc') || clip || burn) return null;
  const filmFile = join(root, FILM_FILE);
  if (!existsSync(filmFile)) return null;
  const { doc } = readFilmFile(readFileSync(filmFile, 'utf8'));
  if (!doc || !Array.isArray(doc.tracks)) return null;

  /** @type {{ trackIndex: number, muted: boolean, clip: any, path: string }[]} */
  const rawVideos = [];
  /** @type {{ trackIndex: number, muted: boolean, clip: any, path: string }[]} */
  const rawSounds = [];
  for (const [trackIndex, track] of doc.tracks.entries()) {
    if (track.hidden) continue;
    for (const row of track.clips) {
      const kind = kindOf(row);
      if (kind !== 'video' && kind !== 'sound') return null;
      if (row.class || row.style || row.box || row.overrides?.length || clipFade(row)) return null;
      if (/^[a-z][a-z0-9+.-]+:/i.test(row.src)) return null;
      const path = inProject(root, row.src.replace(/^\/+/, ''));
      if (!path || !existsSync(path)) return null;
      if (kind === 'video') rawVideos.push({ trackIndex, muted: Boolean(track.muted), clip: row, path });
      else rawSounds.push({ trackIndex, muted: Boolean(track.muted), clip: row, path });
    }
  }
  if (!rawVideos.length || rawVideos.length > MAX_DIRECT_INPUTS) return null;

  const uniquePaths = [...new Set([...rawVideos.map((v) => v.path), ...rawSounds.map((s) => s.path)])];
  /** @type {Map<string, import('../nle.mjs').SourceFacts>} */
  const factsMap = new Map();
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(8, uniquePaths.length) }, async () => {
    while (cursor < uniquePaths.length) {
      if (signal?.aborted) throw new Error('cancelled');
      const path = uniquePaths[cursor++];
      factsMap.set(path, await probeSource(path, true, { signal }));
    }
  }));

  /** @type {{ path: string, at: number, end: number, from: number, to: number, speed: number, volume: number, muted: boolean, facts: import('../nle.mjs').SourceFacts }[]} */
  const videos = [];
  let filmEnd = 0;
  for (const item of rawVideos) {
    const facts = factsMap.get(item.path) ?? {};
    if (!facts.hasVideo || facts.alpha || facts.formatName === 'mpegts' || !(facts.duration && facts.duration > 0)) return null;
    let span;
    try { span = clipSpan(item.clip, facts.duration, item.clip.id); } catch { return null; }
    const at = item.clip.at ?? 0;
    const end = at + span.length;
    if (at < -1e-4 || !(span.length > 0)) return null;
    filmEnd = Math.max(filmEnd, end);
    const vol = /** @type {{ volume?: number }} */ (item.clip).volume ?? 1;
    videos.push({ path: item.path, at: Math.max(0, at), end, from: span.from, to: span.to, speed: span.speed, volume: vol, muted: item.muted || vol <= 0, facts });
  }
  videos.sort((a, b) => a.at - b.at);
  for (let i = 1; i < videos.length; i++) {
    if (videos[i].at < videos[i - 1].end - 1e-4) return null;
  }

  /** @type {{ file: string, at: number, from: number, to: number, speed: number, volume: number, channels: number }[]} */
  const sounds = [];
  for (const item of rawSounds) {
    const facts = factsMap.get(item.path) ?? {};
    let span;
    try { span = clipSpan(item.clip, facts.duration, item.clip.id); } catch { return null; }
    const at = item.clip.at ?? 0;
    const end = at + span.length;
    if (at < -1e-4 || !(span.length > 0)) return null;
    filmEnd = Math.max(filmEnd, end);
    const vol = /** @type {{ volume?: number }} */ (item.clip).volume ?? 1;
    if (!item.muted && facts.hasAudio && vol > 0) {
      sounds.push({ file: item.path, at, from: span.from, to: span.to, speed: span.speed, volume: vol, channels: facts.channels ?? 2 });
    }
  }
  if (!(filmEnd > 0)) return null;

  const [rangeFrom, rangeTo] = ask.range ? [ask.range[0], Math.min(ask.range[1], filmEnd)] : [0, filmEnd];
  const totalDuration = rangeTo - rangeFrom;
  if (!(totalDuration > 0.001)) return null;

  /** @type {({ kind: 'clip', path: string, at: number, dur: number, srcFrom: number, srcTo: number, speed: number, volume: number, muted: boolean, facts: import('../nle.mjs').SourceFacts } | { kind: 'gap', at: number, dur: number })[]} */
  const timeline = [];
  let cur = 0;
  for (const v of videos) {
    const s0 = Math.max(v.at, rangeFrom);
    const s1 = Math.min(v.end, rangeTo);
    if (s1 - s0 <= 1e-4) continue;
    const relAt = s0 - rangeFrom;
    if (relAt - cur > 0.002) timeline.push({ kind: 'gap', at: cur, dur: relAt - cur });
    else if (relAt > cur) cur = relAt;
    const dur = s1 - s0;
    const skip = s0 - v.at;
    const srcFrom = v.from + skip * v.speed;
    const srcTo = v.from + (s1 - v.at) * v.speed;
    timeline.push({ kind: 'clip', path: v.path, at: relAt, dur, srcFrom, srcTo, speed: v.speed, volume: v.volume, muted: v.muted, facts: v.facts });
    cur = relAt + dur;
  }
  if (!timeline.some((t) => t.kind === 'clip')) return null;
  if (totalDuration - cur > 0.002) timeline.push({ kind: 'gap', at: cur, dur: totalDuration - cur });

  /** @type {{ file: string, at: number, from: number, to: number, speed: number, volume: number, channels: number }[]} */
  const mixClips = [];
  if (ask.audio !== false) {
    for (const v of videos) {
      if (v.muted || !v.facts.hasAudio) continue;
      const s0 = Math.max(v.at, rangeFrom), s1 = Math.min(v.end, rangeTo);
      if (s1 - s0 <= 1e-4) continue;
      mixClips.push({ file: v.path, at: s0 - rangeFrom, from: v.from + (s0 - v.at) * v.speed, to: v.from + (s1 - v.at) * v.speed, speed: v.speed, volume: v.volume, channels: v.facts.channels ?? 2 });
    }
    for (const s of sounds) {
      const s0 = Math.max(s.at, rangeFrom), s1 = Math.min(s.at + (s.to - s.from) / s.speed, rangeTo);
      if (s1 - s0 <= 1e-4) continue;
      mixClips.push({ file: s.file, at: s0 - rangeFrom, from: s.from + (s0 - s.at) * s.speed, to: s.from + (s1 - s.at) * s.speed, speed: s.speed, volume: s.volume, channels: s.channels });
    }
  }

  const inlineAudio = ask.audio !== false
    && sounds.length === 0
    && mixClips.length > 0
    && timeline.every((seg) => seg.kind === 'gap' || (!seg.muted && seg.facts.hasAudio));

  return { codec, stage, size, place, totalDuration, timeline, mixClips, inlineAudio };
}

/**
 * Execute a planned direct FFmpeg video export.
 * @param {{ plan: NonNullable<Awaited<ReturnType<typeof planDirectVideoExport>>>, fps?: number, encoder: string, format: { video: string[], tag?: string[] }, part: string, scratch: string, signal: AbortSignal, onProgress?: (done: number, total: number) => void }} opts
 */
export async function runDirectVideoExport({ plan, fps, encoder, format, part, scratch, signal, onProgress }) {
  if (signal.aborted) throw new Error('cancelled');
  const rate = exactRate(Number(fps ?? 30));
  const fpsStr = ffmpegRate(rate);
  const totalFrames = Math.max(1, Math.round(plan.totalDuration * rate.fps));
  const quantizedTotal = totalFrames / rate.fps;

  const useMixFile = plan.mixClips.length > 0 && !plan.inlineAudio;
  const mixedAudioFile = useMixFile ? join(scratch, 'direct-audio.m4a') : null;
  if (mixedAudioFile) {
    await mix(plan.mixClips, quantizedTotal, mixedAudioFile, ['-c:a', 'aac', '-b:a', '192k'], { signal });
  }
  if (signal.aborted) throw new Error('cancelled');

  /** @type {string[]} */
  const inputs = [];
  /** @type {string[]} */
  const filterLines = [];
  /** @type {string[]} */
  const vConcatLabels = [];
  /** @type {string[]} */
  const aConcatLabels = [];
  let inputIdx = 0;

  for (const [i, seg] of plan.timeline.entries()) {
    const f0 = Math.round(seg.at * rate.fps);
    const f1 = Math.round((seg.at + seg.dur) * rate.fps);
    const frameCount = Math.max(1, f1 - f0);
    const qDurStr = String(Number((frameCount / rate.fps).toFixed(6)));
    if (seg.kind === 'gap') {
      filterLines.push(`color=c=black:s=${plan.size.w}x${plan.size.h}:r=${fpsStr}:d=${qDurStr},trim=end_frame=${frameCount},setpts=PTS-STARTPTS,format=yuv420p,setsar=1[v${i}]`);
      vConcatLabels.push(`[v${i}]`);
      if (plan.inlineAudio) {
        filterLines.push(`anullsrc=r=48000:cl=stereo:d=${qDurStr},atrim=0:${qDurStr},asetpts=PTS-STARTPTS[a${i}]`);
        aConcatLabels.push(`[a${i}]`);
      }
      continue;
    }

    const idx = inputIdx++;
    const seek = Math.max(0, seg.srcFrom);
    const readDur = (seg.srcTo - seg.srcFrom) + 0.1;
    if (seek > 0) inputs.push('-ss', String(Number(seek.toFixed(6))));
    inputs.push('-t', String(Number(readDur.toFixed(6))), '-i', seg.path);

    const sameStage = seg.facts.w === plan.stage.w && seg.facts.h === plan.stage.h;
    const fitStage = sameStage ? '' : `scale=w=${plan.stage.w}:h=${plan.stage.h}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${plan.stage.w}:${plan.stage.h}:(ow-iw)/2:(oh-ih)/2:color=black,`;
    const skipPlace = sameStage && plan.size.w === plan.stage.w && plan.size.h === plan.stage.h && plan.place.vf === `scale=${plan.size.w}:${plan.size.h}:flags=lanczos`;
    const placeFilter = skipPlace ? '' : `${plan.place.vf},`;
    const speedExpr = Math.abs(seg.speed - 1) > 1e-6 ? `setpts=(PTS-STARTPTS)/${Number(seg.speed.toFixed(6))},` : 'setpts=PTS-STARTPTS,';
    filterLines.push(`[${idx}:v:0]${fitStage}${placeFilter}setsar=1,${speedExpr}fps=${fpsStr}:round=near,trim=end_frame=${frameCount},setpts=PTS-STARTPTS,format=yuv420p[v${i}]`);
    vConcatLabels.push(`[v${i}]`);

    if (plan.inlineAudio) {
      const aSpeed = Math.abs(seg.speed - 1) > 1e-6 ? `${tempo(seg.speed)},` : '';
      const aVol = Math.abs(seg.volume - 1) > 1e-6 ? `volume=${Number(seg.volume.toFixed(6))},` : '';
      const upmix = seg.facts.channels === 1 ? 'pan=stereo|c0=c0|c1=c0,' : '';
      filterLines.push(`[${idx}:a:0]asetpts=PTS-STARTPTS,${aSpeed}${aVol}${upmix}aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,apad,atrim=0:${qDurStr},asetpts=PTS-STARTPTS[a${i}]`);
      aConcatLabels.push(`[a${i}]`);
    }
  }

  let audioInputIdx = -1;
  if (mixedAudioFile) {
    audioInputIdx = inputIdx++;
    inputs.push('-i', mixedAudioFile);
  }

  const pixFmt = hardwarePixelFormat(encoder);
  const colorTail = `scale=out_color_matrix=bt709:out_range=tv,format=${pixFmt},${FRAMES_709}`;
  if (vConcatLabels.length === 1) {
    filterLines.push(`${vConcatLabels[0]}${colorTail}[vout]`);
  } else {
    filterLines.push(`${vConcatLabels.join('')}concat=n=${vConcatLabels.length}:v=1:a=0[vcat];[vcat]${colorTail}[vout]`);
  }
  if (plan.inlineAudio) {
    if (aConcatLabels.length === 1) filterLines.push(`${aConcatLabels[0]}anull[aout]`);
    else filterLines.push(`${aConcatLabels.join('')}concat=n=${aConcatLabels.length}:v=0:a=1[aout]`);
  }

  const scriptFile = join(scratch, 'direct-video.filter');
  await writeFile(scriptFile, filterLines.join(';\n'), 'utf8');
  const scriptFlag = await filterScriptOption();
  const tagArgs = plan.codec === 'h264' ? H264_709 : (format.tag ?? []);
  const audioArgs = plan.inlineAudio
    ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k']
    : mixedAudioFile
      ? ['-map', `${audioInputIdx}:a:0`, '-c:a', 'copy']
      : ['-an'];

  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
    ...inputs,
    scriptFlag, scriptFile,
    '-map', '[vout]', ...format.video, ...tagArgs,
    ...audioArgs,
    '-movflags', '+faststart', '-sn', '-dn',
    part,
  ];

  const startedAt = Date.now();
  try {
    await new Promise((done, fail) => {
      if (signal.aborted) return fail(new Error('cancelled'));
      const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      try { if (proc.pid) setPriority(proc.pid, 10); } catch { /* ignore */ }
      let err = '', stdoutBuf = '', lastDone = 0;
      const kill = () => killProcess(proc);
      signal.addEventListener('abort', kill, { once: true });
      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          const m = /^out_time_us=(\d+)/.exec(line);
          if (!m) continue;
          const sec = Number(m[1]) / 1e6;
          const doneFrames = Math.max(lastDone, Math.min(totalFrames, Math.round(sec * rate.fps)));
          if (doneFrames > lastDone) {
            lastDone = doneFrames;
            onProgress?.(doneFrames, totalFrames);
          }
        }
      });
      proc.stderr.on('data', (d) => { err = (err + d).slice(-6000); });
      proc.on('error', (e) => {
        signal.removeEventListener('abort', kill);
        fail(new Error(`ffmpeg: ${/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT' ? 'not found on the PATH' : e.message}`));
      });
      proc.on('close', (code) => {
        signal.removeEventListener('abort', kill);
        if (signal.aborted) return fail(new Error('cancelled'));
        if (code === 0) {
          if (Date.now() >= startedAt) onProgress?.(totalFrames, totalFrames);
          return done(undefined);
        }
        return fail(new Error(`ffmpeg: ${err.trim() || `exit ${code}`}`));
      });
    });
  } finally {
    await tidy(scriptFile);
    if (mixedAudioFile) await tidy(mixedAudioFile);
  }
}
