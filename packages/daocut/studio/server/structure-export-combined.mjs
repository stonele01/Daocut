/** Assemble frozen selected edits, then use the ordinary Jianying export queue once. */
import fs from 'node:fs/promises';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { clipSpan, filmHtml, kindOf, readFilmFile } from '../../src/film-doc.mjs';
import { subtitlesForExport } from './captions.mjs';
import { filmSubtitleShown } from './film-subtitle.mjs';
import { createLimiter } from './structure-export-media.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const COMBINED_PLAN_GAP_SECONDS = 5;
const planGapSeconds = COMBINED_PLAN_GAP_SECONDS;
const revisionOf = (parts, gapSeconds) => {
  const revisions = parts.map(part => [part.root, part.revision]);
  // Batches saved before timeline gaps were introduced must still resume their original edit.
  return hash(gapSeconds === undefined ? revisions : { revisions, gapSeconds });
};
const abortError = () => Object.assign(new Error('已取消'), { name: 'AbortError', code: 'ABORT_ERR' });
const checkAborted = signal => { if (signal?.aborted) throw abortError(); };
const hashFile = async (file, signal) => {
  checkAborted(signal);
  const h = createHash('sha256');
  try {
    for await (const bytes of createReadStream(file, signal ? { signal } : undefined)) {
      checkAborted(signal);
      h.update(bytes);
    }
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw abortError();
    throw error;
  }
  return h.digest('hex');
};
async function copyFileAbortable(src, dest, signal) {
  checkAborted(signal);
  if (!signal) { await fs.copyFile(src, dest, constants.COPYFILE_EXCL); return; }
  await pipeline(createReadStream(src, { signal }), createWriteStream(dest, { flags: 'wx' }), { signal }).catch((error) => {
    if (error?.name === 'AbortError' || signal.aborted) throw abortError();
    throw error;
  });
}

export async function captureCombinedExport(project, { selected, itemRoot, capture, captureCache }) {
  const parts = [];
  for (const { plan, ordinal } of selected) {
    const root = join(itemRoot, String(ordinal).padStart(3, '0'));
    const snapshot = await capture(project, { plan, itemRoot: root, captureCache });
    if (resolve(snapshot.root) !== resolve(root) || !snapshot.revision) throw Error('导出快照身份无效');
    parts.push(snapshot);
  }
  return { kind: 'combined', root: itemRoot, parts, gapSeconds: planGapSeconds, revision: revisionOf(parts, planGapSeconds), fps: parts[0].fps,
    origin: parts.every(part => part.origin === parts[0].origin) ? parts[0].origin : 'mixed' };
}

export async function materializeCombinedExport(snapshot, { materialize, signal, onProgress, ...options }) {
  const isAbort = e => e?.name === 'AbortError' || e?.code === 'ABORT_ERR' || signal?.aborted;
  checkAborted(signal);
  if (!snapshot.parts?.length || snapshot.revision !== revisionOf(snapshot.parts, snapshot.gapSeconds)
    || snapshot.parts.some(part => resolve(dirname(part.root)) !== resolve(snapshot.root) || !/^\d+$/.test(part.root.split(/[\\/]/).at(-1)))) throw Error('合并导出版本不匹配');
  // Reuse range extraction, verification and the same media cache across parts with bounded concurrency.
  const factsCache = options.factsCache ?? new Map();
  const verifiedSources = options.verifiedSources ?? new Map();
  const transcriptCache = options.transcriptCache ?? new Map();
  const sourceHints = options.sourceHints ?? new Map();
  const limiter = options.limiter ?? createLimiter();
  const localController = new AbortController();
  const onExternalAbort = () => localController.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  if (signal?.aborted) localController.abort();

  const prepared = new Array(snapshot.parts.length);
  const partProgress = new Array(snapshot.parts.length).fill(0);
  try {
    let cursor = 0;
    const partConcurrency = Math.min(4, snapshot.parts.length);
    const worker = async () => {
      while (cursor < snapshot.parts.length) {
        const partIndex = cursor++;
        const part = snapshot.parts[partIndex];
        checkAborted(localController.signal);
        try {
          prepared[partIndex] = await materialize(part, {
            ...options,
            factsCache,
            verifiedSources,
            transcriptCache,
            sourceHints,
            limiter,
            signal: localController.signal,
            onProgress: p => {
              partProgress[partIndex] = Math.max(partProgress[partIndex], Math.max(0, Math.min(1, Number(p) || 0)));
              onProgress?.(partProgress.reduce((sum, v) => sum + v, 0) / snapshot.parts.length);
            },
          }) ?? part;
          partProgress[partIndex] = 1;
          onProgress?.(partProgress.reduce((sum, v) => sum + v, 0) / snapshot.parts.length);
        } catch (error) {
          localController.abort();
          if (isAbort(error)) throw error?.name === 'AbortError' && error?.code === 'ABORT_ERR' ? error : abortError();
          throw Object.assign(new Error(`方案 ${part.root.split(/[\\/]/).at(-1)}：${error.message}`, { cause: error }), { code: error.code, status: error.status });
        }
      }
    };
    await Promise.all(Array.from({ length: partConcurrency }, () => worker()));
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
  }
  checkAborted(signal);
  const recut = prepared.some(part => part.exportRoot === join(part.root, 'selected-export-recut'));
  const exportRoot = join(snapshot.root, recut ? 'combined-export-recut' : 'combined-export');
  const stage = `${exportRoot}.preparing-${randomUUID()}`;
  await fs.mkdir(join(stage, 'assets'), { recursive: true });
  try {
    const tracks = [], cues = [], sources = new Map(), factsByAsset = {};
    let canvas, offset = 0, serial = 0;
    for (const [index, part] of prepared.entries()) {
      checkAborted(signal);
      if (index > 0) offset += snapshot.gapSeconds ?? 0;
      const planStartSec = offset;
      const root = part.exportRoot ?? part.root;
      const film = readFilmFile(await fs.readFile(join(root, 'film.html'), 'utf8')).value;
      if (!film) throw Error('固定方案无法读取');
      canvas ??= film.stage;
      let duration = 0;
      for (const [trackIndex, track] of film.tracks.entries()) {
        // Share a lane only when its visibility/audio flags match; otherwise keep the saved state.
        const laneKey = JSON.stringify([trackIndex, Boolean(track.hidden), Boolean(track.muted)]);
        let lane = tracks.find(value => value.key === laneKey);
        if (!lane) { lane = { key: laneKey, trackIndex, ...track, clips: [] }; tracks.push(lane); }
        for (const original of track.clips) {
          checkAborted(signal);
          const clip = structuredClone(original), span = clipSpan(clip);
          duration = Math.max(duration, (clip.at ?? 0) + span.length);
          const source = join(root, clip.src);
          let asset = sources.get(source);
          if (!asset) {
            asset = `assets/selected-${++serial}${extname(clip.src)}`;
            try { await fs.link(source, join(stage, asset)); }
            catch (e) { if (!['EXDEV', 'EPERM', 'ENOTSUP'].includes(e.code)) throw e; await copyFileAbortable(source, join(stage, asset), signal); }
            sources.set(source, asset);
            if (part.factsByAsset?.[original.src]) factsByAsset[asset] = part.factsByAsset[original.src];
          }
          clip.id = `plan-${index + 1}-${clip.id}`; clip.src = asset;
          clip.at = Math.round(((clip.at ?? 0) + planStartSec) * 1e6) / 1e6;
          if (kindOf(clip) !== 'sound' && (canvas.w !== film.stage.w || canvas.h !== film.stage.h)) {
            const scale = Math.min(canvas.w / film.stage.w, canvas.h / film.stage.h);
            const box = clip.box ?? { x: 0, y: 0, w: film.stage.w, h: film.stage.h };
            clip.box = { ...box, x: box.x * scale + (canvas.w - film.stage.w * scale) / 2, y: box.y * scale + (canvas.h - film.stage.h * scale) / 2,
              w: (box.w ?? film.stage.w) * scale, h: (box.h ?? film.stage.h) * scale };
          }
          lane.clips.push(clip);
        }
      }
      if (!(duration > 0)) throw Error('所选方案为空，未导出不完整的合并工程');
      const planEndSec = planStartSec + duration;
      const captions = await subtitlesForExport(root, part.factsByAsset ? { duration: async (src) => part.factsByAsset[src]?.duration } : undefined);
      for (const cue of filmSubtitleShown(captions.cues, captions.style)) {
        const localStartSec = Math.max(0, cue.startMs / 1000);
        const localEndSec = Math.min(duration, (cue.startMs + cue.durMs) / 1000);
        if (!(localEndSec > localStartSec)) continue;
        const startSec = planStartSec + localStartSec;
        const endSec = planStartSec + localEndSec;
        cues.push({
          ...cue,
          startMs: startSec * 1000,
          durMs: (endSec - startSec) * 1000,
          startSec,
          endSec,
          boundsSec: [planStartSec, planEndSec],
          ...(cue.words ? {
            words: cue.words.map(word => {
              const wStart = Math.max(localStartSec, Math.min(localEndSec, word.startMs / 1000));
              const wEnd = Math.max(wStart, Math.min(localEndSec, (word.startMs + (word.durMs ?? 0)) / 1000));
              return { ...word, startMs: (planStartSec + wStart) * 1000, ...(word.durMs !== undefined ? { durMs: (wEnd - wStart) * 1000 } : {}) };
            }),
          } : {}),
        });
      }
      offset = planEndSec;
    }
    checkAborted(signal);
    await fs.writeFile(join(stage, 'film.html'), filmHtml({ stage: canvas, tracks: tracks.sort((a, b) => a.trackIndex - b.trackIndex).map(({ key, trackIndex, ...track }) => track) }));
    const saved = JSON.stringify({ revision: snapshot.revision, cues });
    await fs.writeFile(join(stage, 'combined.json'), saved);
    checkAborted(signal);
    // An interrupted attempt may already have assembled the same edit. Do not overwrite it.
    try { await fs.rename(stage, exportRoot); }
    catch (e) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(e.code)) throw e;
      checkAborted(signal);
      if (await fs.readFile(join(exportRoot, 'combined.json'), 'utf8') !== saved
        || await fs.readFile(join(exportRoot, 'film.html'), 'utf8') !== await fs.readFile(join(stage, 'film.html'), 'utf8')) throw Error('已保存的合并工程发生变化，请重新建立导出批次');
      for (const [source, asset] of sources) {
        checkAborted(signal);
        if (await hashFile(join(exportRoot, asset), signal) !== await hashFile(source, signal)) throw Error('已保存的合并素材发生变化，请重新建立导出批次');
      }
    }
    return { ...snapshot, exportRoot, cues, ...(Object.keys(factsByAsset).length ? { factsByAsset } : {}) };
  } finally { await fs.rm(stage, { recursive: true, force: true }); }
}
