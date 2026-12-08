/** Save the selected ranges, then hand their rebased edit to the existing Jianying exporter. */
import fs from 'node:fs/promises';
import { constants, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { clipSpan, kindOf, filmHtml, readFilmFile } from '../../src/film-doc.mjs';
import { broken, encoders, hardwareEncoder, hardwareOptions, hardwarePixelFormat } from '../../src/encoders.mjs';
import { kill as killProcess } from '../../src/shared.mjs';
import { mediaContentHash, SAMPLED_MEDIA_IDENTITY } from '../../src/shared-media-reference.mjs';
import { verifySourceIdentity } from './export-source-guard.mjs';
import { probeSource } from './nle.mjs';
import { clipCues } from './captions.mjs';
import { parseVtt, transcriptPath, translationsOf, vttOf } from './transcripts.mjs';

const DEFAULT_ENCODE_CONCURRENCY = Math.max(2, Math.min(4, Math.floor((cpus()?.length || 4) / 2)));

export const __structureExportStats = {
  encodes: 0,
  cacheHits: 0,
  lastEncoder: /** @type {string | null} */ (null),
  reset() { this.encodes = 0; this.cacheHits = 0; this.lastEncoder = null; },
};

export function createLimiter(limit = DEFAULT_ENCODE_CONCURRENCY) {
  const max = Math.max(1, Number(limit) || 1);
  let active = 0;
  const queue = [];
  return fn => new Promise((resolve, reject) => {
    const run = () => {
      active += 1;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => {
        active -= 1;
        if (queue.length) queue.shift()();
      });
    };
    if (active < max) run();
    else queue.push(run);
  });
}

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hashFile = async file => { const h = createHash('sha256'); for await (const bytes of createReadStream(file)) h.update(bytes); return h.digest('hex'); };
const optional = async file => fs.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
const sameSource = (info, saved) => ['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev'].every(key => info[key] === saved[key]);
const error = message => Object.assign(new Error(message), { code: 'STRUCTURE_EXPORT_MEDIA', status: 409 });
const abortError = () => Object.assign(new Error('已取消'), { name: 'AbortError', code: 'ABORT_ERR' });
const checkAborted = signal => { if (signal?.aborted) throw abortError(); };

async function checkSource(source, verifiedSources) {
  const info = await fs.stat(source.sourcePath);
  if (!sameSource(info, source.identity)) throw error('原片在排队期间发生变化，请重新选择方案导出');
  const verify = async () => {
    if (await mediaContentHash(source.sourcePath, { identityKind: SAMPLED_MEDIA_IDENTITY }) !== source.captureHash) throw error('原片内容已变化，未导出其他版本');
    // Old project references use a full digest. Reuse its verified cache or size+sampled binding without streaming multi-hour files.
    if (source.sha256 && !source.identityKind) {
      try {
        await verifySourceIdentity(source.sourcePath, source.sha256, undefined, info, source.identity?.size, {
          allowSampledBinding: source.mode !== 'verified-copy',
          mismatchMessage: '原片内容与保存的身份不一致',
        });
      } catch (err) {
        throw error(err instanceof Error ? err.message : String(err));
      }
    }
  };
  if (!verifiedSources) { await verify(); return; }
  const key = JSON.stringify([source.sourcePath, source.identity, source.captureHash, source.sha256 ?? null, source.identityKind ?? null, source.mode !== 'verified-copy']);
  let pending = verifiedSources.get(key);
  if (!pending) {
    pending = verify();
    verifiedSources.set(key, pending);
    void pending.catch(() => { if (verifiedSources.get(key) === pending) verifiedSources.delete(key); });
  }
  await pending;
}

/** @param {any} facts @param {{ exclude?: string[] }} [options] @returns {Promise<string | null>} */
export async function chooseHardwareEncoder(facts, { exclude = [] } = {}) {
  if (!facts?.hasVideo || (facts.w ?? 0) < 256 || (facts.h ?? 0) < 256) return null;
  const have = new Set(await encoders());
  for (const name of exclude) have.delete(name);
  return hardwareEncoder('h264', have);
}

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

async function encode(source, range, facts, part, preroll, { signal, encodeTimeoutMs, videoEncoder = null, faststart = true, fpsMode = 'passthrough', tailPad = 0 } = {}) {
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
    const finish = (fn, arg) => {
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
      finish(reject, error('选段编码超时，已中止 ffmpeg；请检查原片是否损坏或网络盘读取卡顿后重试'));
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr.on('data', bytes => { message = (message + bytes).slice(-6000); });
    child.on('error', err => {
      if (aborted) return finish(reject, abortError());
      if (timedOut) return finish(reject, error('选段编码超时，已中止 ffmpeg；请检查原片是否损坏或网络盘读取卡顿后重试'));
      finish(reject, err);
    });
    child.on('close', code => {
      if (aborted) return finish(reject, abortError());
      if (timedOut) return finish(reject, error('选段编码超时，已中止 ffmpeg；请检查原片是否损坏或网络盘读取卡顿后重试'));
      if (code === 0) return finish(done);
      return finish(reject, Object.assign(error(`选段保存失败：${message.trim() || `ffmpeg ${code}`}`), /space left|disk.*full/i.test(message) ? { code: 'ENOSPC' } : {}, { isFfmpegFailure: true }));
    });
  });
}

function coversRange(actual, duration, fps, tailPad = 0) {
  const upperTolerance = tailPad + Math.max(0.08, 2 / (fps || 30));
  const videoStartMax = Math.max(0.02, 0.65 / (fps || 30));
  const audioStartMax = Math.max(0.04, 1.5 / (fps || 30));
  return Number.isFinite(actual.duration)
    && actual.duration >= duration - 0.015
    && actual.duration <= duration + upperTolerance
    && actual.trackTimes?.length > 0
    && actual.trackTimes.every(track => {
      const startOk = track.kind === 'video'
        ? track.start >= -0.03 && track.start <= videoStartMax
        : Math.abs(track.start) <= audioStartMax;
      return startOk
        && track.duration >= duration - 0.015
        && track.start + track.duration >= duration - 0.015
        && track.start + track.duration <= duration + upperTolerance;
    });
}

export async function encodeVerifiedRange(source, range, facts, part, options = {}) {
  const duration = range.to - range.from;
  const tailPad = Number.isFinite(facts.duration) ? Math.min(0.034, Math.max(0, facts.duration - range.to)) : 0;
  // Transport streams may seek to an inter frame. Decode ahead of the cut to obtain its references.
  const windows = facts.formatName === 'mpegts' ? [4, 15, 60] : [0, 10, 60];
  let hw = options.hardware === false ? null : await chooseHardwareEncoder(facts, { exclude: options.excludeEncoders });
  let actual;
  let swProbed = false;
  const matchesTracks = probed => probed.hasVideo === facts.hasVideo && probed.hasAudio === facts.hasAudio && coversRange(probed, duration, facts.fps, tailPad);
  const runAndProbe = async (preroll, videoEncoder, fpsMode = 'passthrough') => {
    __structureExportStats.encodes += 1;
    __structureExportStats.lastEncoder = videoEncoder || 'libx264';
    await encode(source, range, facts, part, preroll, { ...options, videoEncoder, fpsMode, tailPad });
    const probed = await probeSource(part, true, { signal: options.signal });
    checkAborted(options.signal);
    return probed;
  };
  for (const preroll of new Set(windows.map(seconds => Math.min(range.from, seconds)))) {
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
        if (!err?.isFfmpegFailure || options.signal?.aborted || err?.code === 'ENOSPC') throw err;
        broken(hw);
        hw = null;
        actual = await runAndProbe(preroll, null);
      }
    } else {
      actual = await runAndProbe(preroll, null);
    }
    if (matchesTracks(actual)) return actual;
  }
  if (facts.hasVideo) {
    // VFR frame-drop gaps at cut start leave passthrough starting late even with preroll; fall back to CFR resampling.
    const cfrWindows = facts.formatName === 'mpegts' ? [15, 60] : [10, 60];
    for (const preroll of new Set(cfrWindows.map(seconds => Math.min(range.from, seconds)))) {
      checkAborted(options.signal);
      if (hw) {
        try {
          actual = await runAndProbe(preroll, hw, 'cfr');
          if (matchesTracks(actual)) return actual;
        } catch (err) {
          if (!err?.isFfmpegFailure || options.signal?.aborted || err?.code === 'ENOSPC') throw err;
          broken(hw);
          hw = null;
        }
      }
      actual = await runAndProbe(preroll, null, 'cfr');
      if (matchesTracks(actual)) return actual;
    }
  }
  const tracks = actual?.trackTimes?.map(t => `${t.kind === 'video' ? '视频' : '音频'} ${t.start.toFixed(3)}–${(t.start + t.duration).toFixed(3)} 秒`).join('，') || '未读到音视频轨';
  throw error(`${source.assetPath}（${range.from}–${range.to} 秒）选段时长或音画轨道不符：预期 ${duration.toFixed(3)} 秒，实际${tracks}`);
}

async function segment(source, range, facts, mediaRoot, options = {}) {
  checkAborted(options.signal);
  await checkSource(source, options.verifiedSources);
  const key = sha([range ? 'selected-media-v2' : 'selected-media-v1', source.sourcePath, source.identity, source.captureHash, range]);
  const target = join(mediaRoot, `${key}${range ? facts.hasVideo ? '.mp4' : '.m4a' : extname(source.assetPath)}`), receiptFile = target + '.json';
  const receiptText = await optional(receiptFile);
  if (receiptText) {
    const saved = JSON.parse(receiptText), info = await fs.stat(target);
    if (saved.key !== key || info.size !== saved.size || await hashFile(target) !== saved.sha256) throw error('已保存选段发生变化，未覆盖已有文件');
    __structureExportStats.cacheHits += 1;
    return { ...saved, path: target, info };
  }
  const exists = await fs.stat(target).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  if (exists) throw error('选段文件缺少完成记录，请重新建立导出批次');
  const space = await fs.statfs(mediaRoot), available = Number(space.bsize) * Number(space.bavail);
  const estimated = range ? Math.ceil((range.to - range.from) * (facts.hasVideo ? Math.max(1e6, (facts.w || 1920) * (facts.h || 1080) * (facts.fps || 30) * 0.25) / 8 + 24000 : 24000)) : source.identity.size;
  if (available < estimated + 16 * 1024 ** 2) throw Object.assign(error(`导出磁盘空间不足：所用片段预计需要 ${(estimated / 1e6).toFixed(1)} MB，当前可用 ${(available / 1e6).toFixed(1)} MB。请释放空间后继续。`), { code: 'ENOSPC' });
  const part = join(mediaRoot, `${key}.${randomUUID()}.part${extname(target)}`);
  try {
    if (range) {
      await encodeVerifiedRange(source, range, facts, part, options);
    } else await fs.copyFile(source.sourcePath, part, constants.COPYFILE_EXCL);
    checkAborted(options.signal);
    await checkSource(source, options.verifiedSources);
    const saved = { key, sha256: await hashFile(part), size: (await fs.stat(part)).size, range };
    await fs.rename(part, target);
    await fs.writeFile(receiptFile, JSON.stringify(saved), { flag: 'wx' });
    return { ...saved, path: target, info: await fs.stat(target) };
  } finally { await fs.rm(part, { force: true }); }
}

async function transcriptForClip(snapshot, source, asset, span, directory) {
  const original = await optional(join(snapshot.root, transcriptPath(source.assetPath)));
  if (!original) return;
  const parsed = parseVtt(original), alt = new Map(), languages = await translationsOf(snapshot.root, source.assetPath);
  for (const language of languages) for (const line of parseVtt(await fs.readFile(join(snapshot.root, transcriptPath(source.assetPath, language)), 'utf8')).lines) alt.set(line.startMs, { ...alt.get(line.startMs), [language]: line.text });
  // Use the existing caption cutter, including words, translations and manual subtitle cuts.
  const cues = clipCues(parsed.lines, { fromMs: span.from * 1000, startMs: 0, durMs: span.length * 1000, speed: span.speed }, { alt, cut: parsed.cut });
  const lines = language => cues.map(cue => {
    let index = 0;
    const marks = !language && cue.words?.map(word => { const at = cue.text.indexOf(word.text, index); index = Math.max(index, at + word.text.length); return { index: Math.max(0, at), startMs: Math.round(word.startMs * span.speed) }; });
    return { text: language ? cue.alt?.[language] ?? '' : cue.text, startMs: Math.round(cue.startMs * span.speed), endMs: Math.round((cue.startMs + cue.durMs) * span.speed), ...(marks ? { marks } : {}) };
  }).filter(line => line.text);
  await fs.writeFile(join(directory, transcriptPath(asset)), vttOf(lines(), { speaker: parsed.speaker, cut: true }));
  for (const language of languages) await fs.writeFile(join(directory, transcriptPath(asset, language)), vttOf(lines(language), { cut: true }));
}

async function preparedReceipt(exportRoot, revision) {
  const saved = await optional(join(exportRoot, '.film/selected-export.json'));
  if (!saved) return null;
  const receipt = JSON.parse(saved);
  if (receipt.revision !== revision) throw error('选段导出版本已变化');
  for (const file of receipt.files) if (await hashFile(join(exportRoot, file.path)) !== file.sha256) throw error('已保存的选段导出内容已变化');
  return receipt;
}

async function legacyRangesCovered(exportRoot, options = {}) {
  const film = readFilmFile(await fs.readFile(join(exportRoot, 'film.html'), 'utf8')).value;
  for (const clip of film.tracks.flatMap(track => track.clips)) {
    checkAborted(options.signal);
    if (!['video', 'sound'].includes(kindOf(clip))) continue;
    const facts = await probeSource(join(exportRoot, clip.src), true, { signal: options.signal });
    checkAborted(options.signal);
    if (!coversRange(facts, clip.time[1] - clip.time[0], facts.fps)) return false;
  }
  return true;
}

export async function materializeSelectedMedia(snapshot, { mediaRoot, mediaCache, factsCache = new Map(), verifiedSources = new Map(), limiter, concurrency = DEFAULT_ENCODE_CONCURRENCY, validateSnapshot, signal, onProgress, encodeTimeoutMs }) {
  checkAborted(signal);
  const root = resolve(mediaRoot); await fs.mkdir(root, { recursive: true });
  let exportRoot = join(snapshot.root, 'selected-export');
  const previous = await preparedReceipt(exportRoot, snapshot.revision);
  if (previous) {
    if (previous.verifiedTrackTimes || await legacyRangesCovered(exportRoot, { signal })) { onProgress?.(1); return { ...snapshot, exportRoot }; }
    // Keep the frozen edit and old media intact while repairing a previously accepted late video track.
    exportRoot = join(snapshot.root, 'selected-export-recut');
    if (await preparedReceipt(exportRoot, snapshot.revision)) { onProgress?.(1); return { ...snapshot, exportRoot }; }
  }
  const localController = new AbortController();
  const onExternalAbort = () => localController.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  if (signal?.aborted) localController.abort();
  const workSignal = localController.signal;
  const stage = `${exportRoot}.preparing-${randomUUID()}`;
  await fs.mkdir(join(stage, '.film'), { recursive: true }); await fs.mkdir(join(stage, 'assets'));
  try {
    const originalFilm = await fs.readFile(join(snapshot.root, 'film.html'), 'utf8'), film = readFilmFile(originalFilm).value;
    if (!film) throw error('固定方案无法读取');
    for (const file of snapshot.files.filter(f => f.path.startsWith('.film/'))) { await fs.mkdir(dirname(join(stage, file.path)), { recursive: true }); await fs.copyFile(join(snapshot.root, file.path), join(stage, file.path)); }
    const allClips = film.tracks.flatMap(track => track.clips);
    const totalClips = allClips.length;
    const uniqueSources = new Map();
    for (const clip of allClips) {
      const source = snapshot.media.find(s => s.assetPath === clip.src);
      if (!source) throw error('固定方案缺少片段原片');
      uniqueSources.set(source.sourcePath, source);
    }
    const probeCached = sourcePath => {
      let pending = factsCache.get(sourcePath);
      if (!pending) {
        pending = probeSource(sourcePath, true, { signal: workSignal });
        factsCache.set(sourcePath, pending);
        void pending.catch(() => { if (factsCache.get(sourcePath) === pending) factsCache.delete(sourcePath); });
      }
      return pending;
    };
    await Promise.all([...uniqueSources.keys()].map(probeCached));
    checkAborted(workSignal);

    const runLimited = limiter ?? createLimiter(concurrency);
    const knownHashes = new Map();
    let serial = 0, doneClips = 0;
    const tasks = [];
    for (const clip of allClips) {
      checkAborted(workSignal);
      const source = uniqueSources.get(snapshot.media.find(s => s.assetPath === clip.src).sourcePath);
      const moving = ['video', 'sound'].includes(kindOf(clip));
      const facts = await probeCached(source.sourcePath);
      const span = clipSpan(clip, facts.duration), range = moving ? { from: span.from, to: span.to } : null;
      const ext = range ? (facts.hasVideo ? '.mp4' : '.m4a') : extname(source.assetPath);
      const asset = `assets/selected-${++serial}${ext}`;
      if (moving) clip.time = [0, span.to - span.from];
      clip.src = asset;
      tasks.push({ clip, source, moving, span, range, facts, asset });
    }

    await Promise.all(tasks.map(async ({ source, moving, span, range, facts, asset }) => {
      try {
        checkAborted(workSignal);
        const key = JSON.stringify([root, source.sourcePath, source.identity, source.captureHash, range]);
        let work = mediaCache.get(key);
        if (!work) {
          work = runLimited(() => segment(source, range, facts, root, { signal: workSignal, encodeTimeoutMs, verifiedSources }));
          mediaCache.set(key, work);
          void work.catch(e => { if (e.code !== 'ENOSPC' && mediaCache.get(key) === work) mediaCache.delete(key); });
        }
        const saved = await work;
        checkAborted(workSignal);
        const info = await fs.stat(saved.path);
        if (['size', 'mtimeMs', 'ino', 'dev'].some(k => info[k] !== saved.info[k])) throw error('已保存选段发生变化');
        try { await fs.link(saved.path, join(stage, asset)); }
        catch (e) { if (!['EXDEV', 'EPERM', 'ENOTSUP'].includes(e.code)) throw e; await fs.copyFile(saved.path, join(stage, asset), constants.COPYFILE_EXCL); }
        if (saved.sha256) knownHashes.set(asset, saved.sha256);
        if (moving) await transcriptForClip(snapshot, source, asset, span, stage);
        doneClips++;
        onProgress?.(totalClips ? doneClips / totalClips : 1);
      } catch (err) {
        localController.abort();
        throw err;
      }
    }));

    await fs.writeFile(join(stage, 'film.html'), filmHtml(film, originalFilm));
    await validateSnapshot(snapshot, workSignal);
    for (const source of snapshot.media) await checkSource(source, verifiedSources);
    const files = [];
    async function visit(dir, prefix = '') {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const rel = prefix + entry.name;
        if (entry.isDirectory()) await visit(join(dir, entry.name), rel + '/');
        else {
          const sha256 = knownHashes.get(rel) ?? await hashFile(join(dir, entry.name));
          files.push({ path: rel, sha256 });
        }
      }
    }
    await visit(stage);
    await fs.writeFile(join(stage, '.film/selected-export.json'), JSON.stringify({ revision: snapshot.revision, verifiedTrackTimes: true, files }));
    await fs.rename(stage, exportRoot);
    return { ...snapshot, exportRoot };
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
    await fs.rm(stage, { recursive: true, force: true });
  }
}
