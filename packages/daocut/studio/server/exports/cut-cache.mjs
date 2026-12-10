// @ts-check
/**
 * Shared persistent `nle-cut-v1` media cut cache used by both manual Jianying/NLE exports and batch structure exports.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import { copyFile, link, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { renameSafely } from './export-fs.mjs';

export const __nleCutStats = {
  hits: 0,
  misses: 0,
  reset() { this.hits = 0; this.misses = 0; },
};

const NLE_CUT_CACHE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const nleCutCacheMaxBytes = () => {
  const raw = Number(process.env.DAOCUT_NLE_CUT_CACHE_MAX_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : 20 * 1024 ** 3;
};

/** @param {unknown} value */
export const shaOf = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** @param {string} file */
export async function hashCutFile(file) {
  const h = createHash('sha256');
  for await (const bytes of createReadStream(file)) h.update(bytes);
  return h.digest('hex');
}

/**
 * Canonical `nle-cut-v1` cache key shared between `exportNle` and `structure-export-media`.
 * @param {{ realPath: string, size: number, mtimeMs: number, sampled: string, from: number, to: number, encoderProfile: string, fps?: number }} spec
 */
export function cutCacheKey({ realPath, size, mtimeMs, sampled, from, to, encoderProfile, fps }) {
  return shaOf([
    'nle-cut-v1', realPath, size, mtimeMs, sampled,
    from.toFixed(6), to.toFixed(6), encoderProfile, fps ?? 30,
  ]);
}

/** @type {Set<string>} */
export const activeNleCutKeys = new Set();
/** @type {Map<string, Promise<void>>} */
const nlePruneLocks = new Map();

/** @param {string} dir @param {() => Promise<void>} work */
function runPruneSerialized(dir, work) {
  const prev = nlePruneLocks.get(dir) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(work).finally(() => { if (nlePruneLocks.get(dir) === next) nlePruneLocks.delete(dir); });
  nlePruneLocks.set(dir, next);
  return next;
}

/** @param {string} dir */
export async function pruneNleCutCache(dir) {
  return runPruneSerialized(dir, async () => {
    const names = await readdir(dir).catch(() => /** @type {string[]} */ ([]));
    if (!names.length) return;
    const now = Date.now();
    /** @type {{ media: string, receipt: string, size: number, stamp: number }[]} */
    const entries = [];
    let total = 0;
    for (const name of names) {
      if (name.includes('.part')) {
        const info = await stat(join(dir, name)).catch(() => null);
        if (info && now - info.mtimeMs > 60 * 60 * 1000) await rm(join(dir, name), { force: true }).catch(() => {});
        continue;
      }
      if (!/\.(mp4|m4a)$/i.test(name)) continue;
      const stem = name.slice(0, -4);
      if (activeNleCutKeys.has(stem)) continue;
      const media = join(dir, name), receipt = `${media}.json`;
      const info = await stat(media).catch(() => null);
      if (!info || !info.isFile()) continue;
      const stamp = Math.max(info.atimeMs || 0, info.mtimeMs || 0);
      if (now - stamp > NLE_CUT_CACHE_MAX_AGE_MS) {
        await Promise.all([rm(media, { force: true }).catch(() => {}), rm(receipt, { force: true }).catch(() => {})]);
        continue;
      }
      entries.push({ media, receipt, size: info.size, stamp });
      total += info.size;
    }
    const budget = nleCutCacheMaxBytes();
    if (total <= budget) return;
    entries.sort((a, b) => a.stamp - b.stamp);
    for (const entry of entries) {
      if (total <= budget) break;
      await Promise.all([rm(entry.media, { force: true }).catch(() => {}), rm(entry.receipt, { force: true }).catch(() => {})]);
      total -= entry.size;
    }
  });
}

/**
 * Look up a verified cut inside `cacheDir`. Returns `null` on miss or integrity mismatch.
 * @param {string} cacheDir @param {string} cacheKey @param {string} ext
 * @param {{ verifyHash?: boolean }} [options]
 */
export async function lookupCachedCut(cacheDir, cacheKey, ext, { verifyHash = true } = {}) {
  const cachedFile = join(cacheDir, `${cacheKey}${ext}`);
  const receiptFile = `${cachedFile}.json`;
  const receiptRaw = await readFile(receiptFile, 'utf8').catch(() => null);
  if (!receiptRaw) return null;
  try {
    const saved = JSON.parse(receiptRaw);
    const cachedInfo = await stat(cachedFile);
    if (saved?.key !== cacheKey || !cachedInfo.isFile() || cachedInfo.size !== saved.size || !saved.facts) return null;
    if (verifyHash && await hashCutFile(cachedFile) !== saved.sha256) return null;
    const now = new Date();
    await utimes(cachedFile, now, now).catch(() => {});
    return { cachedFile, facts: saved.facts, sha256: /** @type {string} */ (saved.sha256), size: /** @type {number} */ (saved.size) };
  } catch {
    return null;
  }
}

/**
 * Safely materialize a cached cut into `destPart` under `activeNleCutKeys`, returning null if missing or raced.
 * @param {string} cacheDir @param {string} cacheKey @param {string} ext @param {string} destPart
 */
export async function useCachedCut(cacheDir, cacheKey, ext, destPart) {
  activeNleCutKeys.add(cacheKey);
  try {
    const hit = await lookupCachedCut(cacheDir, cacheKey, ext);
    if (!hit) return null;
    try { await link(hit.cachedFile, destPart); }
    catch (e) {
      const code = /** @type {NodeJS.ErrnoException} */ (e).code ?? '';
      if (code === 'ENOENT') return null;
      if (!['EXDEV', 'EPERM', 'ENOTSUP'].includes(code)) throw e;
      try { await copyFile(hit.cachedFile, destPart, fsConstants.COPYFILE_EXCL); }
      catch (copyErr) {
        if (/** @type {NodeJS.ErrnoException} */ (copyErr).code === 'ENOENT') return null;
        throw copyErr;
      }
    }
    return hit;
  } finally {
    activeNleCutKeys.delete(cacheKey);
  }
}

/**
 * Atomically store an already-encoded cut file into `cacheDir` (hard-linking when possible).
 * @param {string} cacheDir @param {string} cacheKey @param {string} ext @param {string} sourceFile
 * @param {{ size: number, sha256: string, facts: Record<string, any> }} meta
 */
export async function storeCachedCut(cacheDir, cacheKey, ext, sourceFile, { size, sha256, facts }) {
  activeNleCutKeys.add(cacheKey);
  const cachedFile = join(cacheDir, `${cacheKey}${ext}`);
  const receiptFile = `${cachedFile}.json`;
  const part = join(cacheDir, `${cacheKey}.${randomUUID()}.part${ext}`);
  const partReceipt = `${part}.json`;
  try {
    await mkdir(cacheDir, { recursive: true });
    try { await link(sourceFile, part); }
    catch (e) {
      if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EEXIST'].includes(/** @type {NodeJS.ErrnoException} */ (e).code ?? '')) throw e;
      await copyFile(sourceFile, part, fsConstants.COPYFILE_EXCL);
    }
    const payload = { key: cacheKey, size, sha256, facts };
    await writeFile(partReceipt, JSON.stringify(payload), 'utf8');
    await renameSafely(part, cachedFile);
    await renameSafely(partReceipt, receiptFile);
    return { cachedFile, facts, sha256, size };
  } finally {
    activeNleCutKeys.delete(cacheKey);
    await rm(part, { force: true }).catch(() => {});
    await rm(partReceipt, { force: true }).catch(() => {});
  }
}

/**
 * Deduplicate in-flight cut lookup/encode per `cacheKey` within a single job/batch.
 * @param {{ cacheDir: string, cacheKey: string, ext: string, inflightCuts: Map<string, Promise<{ cachedFile: string, facts: any }>>, encodePart: (partPath: string) => Promise<any>, signal?: AbortSignal, stats?: typeof __nleCutStats }} opts
 */
export async function resolveOrEncodeCut({ cacheDir, cacheKey, ext, inflightCuts, encodePart, signal, stats = __nleCutStats }) {
  activeNleCutKeys.add(cacheKey);
  try {
    let workCut = inflightCuts.get(cacheKey);
    if (!workCut) {
      workCut = (async () => {
        const hit = await lookupCachedCut(cacheDir, cacheKey, ext);
        if (hit) {
          stats.hits++;
          return { cachedFile: hit.cachedFile, facts: hit.facts };
        }
        stats.misses++;
        const cachedFile = join(cacheDir, `${cacheKey}${ext}`);
        const receiptFile = `${cachedFile}.json`;
        const part = join(cacheDir, `${cacheKey}.${randomUUID()}.part${ext}`);
        const partReceipt = `${part}.json`;
        try {
          const cutFacts = await encodePart(part);
          if (signal?.aborted) throw new Error('cancelled');
          const partInfo = await stat(part);
          const partSha = await hashCutFile(part);
          const payload = { key: cacheKey, size: partInfo.size, sha256: partSha, facts: cutFacts };
          await writeFile(partReceipt, JSON.stringify(payload), 'utf8');
          await renameSafely(part, cachedFile);
          await renameSafely(partReceipt, receiptFile);
          return { cachedFile, facts: cutFacts };
        } finally {
          await rm(part, { force: true }).catch(() => {});
          await rm(partReceipt, { force: true }).catch(() => {});
        }
      })();
      inflightCuts.set(cacheKey, workCut);
      void workCut.catch(() => { if (inflightCuts.get(cacheKey) === workCut) inflightCuts.delete(cacheKey); });
    }
    return await workCut;
  } finally {
    activeNleCutKeys.delete(cacheKey);
  }
}
