/** Save the selected ranges, then hand their rebased edit to the existing Jianying exporter. */
import fs from 'node:fs/promises';
import { constants, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { cpus } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { clipSpan, kindOf, filmHtml, readFilmFile } from '../../src/film-doc.mjs';
import { mediaContentHash, SAMPLED_MEDIA_IDENTITY } from '../../src/shared-media-reference.mjs';
import { verifySourceIdentity } from './export-source-guard.mjs';
import { probeSource } from './nle.mjs';
import { cutCacheKey, storeCachedCut, useCachedCut } from './exports/cut-cache.mjs';
import { __structureExportStats, chooseHardwareEncoder, coversRange, encodeVerifiedRange, transcriptForClip } from './exports/media-cut-helpers.mjs';

export { __structureExportStats, chooseHardwareEncoder, encodeVerifiedRange };

const DEFAULT_ENCODE_CONCURRENCY = Math.max(2, Math.min(6, Math.floor((cpus()?.length || 4) / 2)));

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

async function segment(source, range, facts, mediaRoot, options = {}) {
  checkAborted(options.signal);
  await checkSource(source, options.verifiedSources);
  const key = sha([range ? 'selected-media-v2' : 'selected-media-v1', source.sourcePath, source.identity, source.captureHash, range]);
  const ext = range ? (facts.hasVideo ? '.mp4' : '.m4a') : extname(source.assetPath);
  const target = join(mediaRoot, `${key}${ext}`), receiptFile = target + '.json';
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

  let nleKey = null, hwBefore = null;
  if (range && options.sharedCutCacheDir) {
    hwBefore = options.hardware === false ? null : await chooseHardwareEncoder(facts, { exclude: options.excludeEncoders });
    nleKey = cutCacheKey({
      realPath: source.sourcePath, size: source.identity.size, mtimeMs: source.identity.mtimeMs,
      sampled: source.captureHash, from: range.from, to: range.to, encoderProfile: hwBefore || 'x264-superfast', fps: facts.fps,
    });
    const part = join(mediaRoot, `${key}.${randomUUID()}.part${ext}`);
    try {
      const hit = await useCachedCut(options.sharedCutCacheDir, nleKey, ext, part);
      if (hit) {
        checkAborted(options.signal);
        await checkSource(source, options.verifiedSources);
        const saved = { key, sha256: hit.sha256, size: hit.size, range, facts: hit.facts };
        await fs.rename(part, target);
        await fs.writeFile(receiptFile, JSON.stringify(saved), { flag: 'wx' });
        __structureExportStats.cacheHits += 1;
        return { ...saved, path: target, info: await fs.stat(target) };
      }
    } finally { await fs.rm(part, { force: true }); }
  }

  const part = join(mediaRoot, `${key}.${randomUUID()}.part${extname(target)}`);
  try {
    const cutFacts = range ? await encodeVerifiedRange(source, range, facts, part, options) : null;
    if (!range) await fs.copyFile(source.sourcePath, part, constants.COPYFILE_EXCL);
    checkAborted(options.signal);
    await checkSource(source, options.verifiedSources);
    const partSha = await hashFile(part), partSize = (await fs.stat(part)).size;
    const saved = { key, sha256: partSha, size: partSize, range, ...(cutFacts ? { facts: cutFacts } : {}) };
    await fs.rename(part, target);
    await fs.writeFile(receiptFile, JSON.stringify(saved), { flag: 'wx' });
    if (range && options.sharedCutCacheDir && cutFacts) {
      const usedHw = options.hardware === false ? null : await chooseHardwareEncoder(facts, { exclude: options.excludeEncoders });
      const actualKey = usedHw === hwBefore && nleKey ? nleKey : cutCacheKey({
        realPath: source.sourcePath, size: source.identity.size, mtimeMs: source.identity.mtimeMs,
        sampled: source.captureHash, from: range.from, to: range.to, encoderProfile: usedHw || 'x264-superfast', fps: facts.fps,
      });
      await storeCachedCut(options.sharedCutCacheDir, actualKey, ext, target, { size: partSize, sha256: partSha, facts: cutFacts }).catch(() => {});
    }
    return { ...saved, path: target, info: await fs.stat(target) };
  } finally { await fs.rm(part, { force: true }); }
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

export async function materializeSelectedMedia(snapshot, { mediaRoot, mediaCache, factsCache = new Map(), verifiedSources = new Map(), transcriptCache, sourceHints, sharedCutCacheDir, limiter, concurrency = DEFAULT_ENCODE_CONCURRENCY, validateSnapshot, signal, onProgress, encodeTimeoutMs }) {
  checkAborted(signal);
  const root = resolve(mediaRoot); await fs.mkdir(root, { recursive: true });
  let exportRoot = join(snapshot.root, 'selected-export');
  const previous = await preparedReceipt(exportRoot, snapshot.revision);
  if (previous) {
    if (previous.verifiedTrackTimes || await legacyRangesCovered(exportRoot, { signal })) { onProgress?.(1); return { ...snapshot, exportRoot, ...(previous.factsByAsset ? { factsByAsset: previous.factsByAsset } : {}) }; }
    // Keep the frozen edit and old media intact while repairing a previously accepted late video track.
    exportRoot = join(snapshot.root, 'selected-export-recut');
    const recutPrev = await preparedReceipt(exportRoot, snapshot.revision);
    if (recutPrev) { onProgress?.(1); return { ...snapshot, exportRoot, ...(recutPrev.factsByAsset ? { factsByAsset: recutPrev.factsByAsset } : {}) }; }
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
    const knownHashes = new Map();
    await Promise.all(snapshot.files.filter(f => f.path.startsWith('.film/')).map(async file => {
      await fs.mkdir(dirname(join(stage, file.path)), { recursive: true });
      await fs.copyFile(join(snapshot.root, file.path), join(stage, file.path));
      if (file.sha256) knownHashes.set(file.path, file.sha256);
    }));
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
    const factsByAsset = {};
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
          work = runLimited(() => segment(source, range, facts, root, { signal: workSignal, encodeTimeoutMs, verifiedSources, sourceHints, sharedCutCacheDir }));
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
        if (moving && saved.facts) factsByAsset[asset] = saved.facts;
        if (moving) await transcriptForClip(snapshot, source, asset, span, stage, { transcriptCache, knownHashes });
        doneClips++;
        onProgress?.(totalClips ? doneClips / totalClips : 1);
      } catch (err) {
        localController.abort();
        throw err;
      }
    }));

    const filmBytes = Buffer.from(filmHtml(film, originalFilm), 'utf8');
    await fs.writeFile(join(stage, 'film.html'), filmBytes);
    knownHashes.set('film.html', createHash('sha256').update(filmBytes).digest('hex'));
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
    await fs.writeFile(join(stage, '.film/selected-export.json'), JSON.stringify({ revision: snapshot.revision, verifiedTrackTimes: true, files, ...(Object.keys(factsByAsset).length ? { factsByAsset } : {}) }));
    await fs.rename(stage, exportRoot);
    return { ...snapshot, exportRoot, ...(Object.keys(factsByAsset).length ? { factsByAsset } : {}) };
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
    await fs.rm(stage, { recursive: true, force: true });
  }
}
