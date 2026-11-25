// @ts-check
/** Read-only checks at execution time. A queued export must not silently use a replaced shared original. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { readFilmFile } from '../../src/film-doc.mjs';
import { studioHomeDir } from '../../src/locations.mjs';
import { lookupCachedMediaHash, mediaContentHash, rememberExportTrustedReference, rememberVerifiedMediaHash, SAMPLED_MEDIA_IDENTITY } from '../../src/shared-media-reference.mjs';
import { inProject } from './files.mjs';
import { linkKind, rewriteLinks } from './page-links.mjs';
import { resolveSharedMedia, sharedMediaManifest, SHARED_MEDIA_MANIFEST } from './shared-media.mjs';

const LARGE_GUARD_CACHE_THRESHOLD = 16 * 1024 * 1024;
const DEFAULT_FULL_HASH_MAX_BYTES = 64 * 1024 * 1024;
const SAMPLE_BLOCK = 1024 * 1024;
const SAMPLE_COUNT = 8;

const fullHashMaxBytes = () => {
  const raw = Number(process.env.DAOCUT_EXPORT_FULL_HASH_MAX_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FULL_HASH_MAX_BYTES;
};
const abortError = () => Object.assign(new Error('cancelled'), { name: 'AbortError', code: 'ABORT_ERR' });

const digest = async (/** @type {string} */ path, /** @type {string | undefined} */ identityKind, /** @type {number} */ size, /** @type {{ onProgress?: (p: any) => void, signal?: AbortSignal }} */ options = {}) => {
  if (options.signal?.aborted) throw abortError();
  if (size > LARGE_GUARD_CACHE_THRESHOLD) return mediaContentHash(path, { identityKind, onProgress: options.onProgress, signal: options.signal });
  if (identityKind === SAMPLED_MEDIA_IDENTITY) {
    const hash = createHash('sha256');
    hash.update(`${SAMPLED_MEDIA_IDENTITY}\0${size}\0`);
    const file = await open(path, 'r');
    try {
      const count = size > SAMPLE_BLOCK * SAMPLE_COUNT ? SAMPLE_COUNT : 1;
      const length = count === 1 ? size : SAMPLE_BLOCK;
      const buffer = Buffer.alloc(length);
      for (let index = 0; index < count; index++) {
        if (options.signal?.aborted) throw abortError();
        const position = count === 1 ? 0 : Math.floor((size - SAMPLE_BLOCK) * index / (count - 1));
        let offset = 0;
        while (offset < length) {
          const result = await file.read(buffer, offset, length - offset, position + offset);
          if (!result.bytesRead) throw new Error('共享素材校验期间发生变化，导出已停止');
          offset += result.bytesRead;
        }
        hash.update(buffer);
      }
    } finally {
      await file.close();
    }
    return hash.digest('hex');
  }
  const hash = createHash('sha256');
  let bytesRead = 0;
  for await (const chunk of createReadStream(path, { signal: options.signal })) {
    hash.update(chunk);
    bytesRead += chunk.length;
    options.onProgress?.({ bytesRead, totalBytes: size, sourceBytes: size, cached: false, identityKind: 'sha256' });
  }
  return hash.digest('hex');
};

/**
 * Verify a saved source identity without streaming multi-hour originals for full SHA-256 digests.
 * Large files (> FULL_HASH_MAX_BYTES) with legacy unmarked SHA-256 records reuse cached full hashes if present,
 * otherwise check file size + sampled identity against a persistent binding in studioHome/cache/export-bindings-v1/.
 * @param {string} path @param {string} wantSha @param {string | undefined} identityKind
 * @param {import('node:fs').Stats} info @param {number | undefined} expectedSize
 * @param {{ onProgress?: (p: any) => void, signal?: AbortSignal, mismatchMessage?: string, allowSampledBinding?: boolean }} [options]
 */
export async function verifySourceIdentity(path, wantSha, identityKind, info, expectedSize, options = {}) {
  if (options.signal?.aborted) throw abortError();
  const mismatch = options.mismatchMessage ?? '共享素材内容与工程保存的原片身份不一致，导出已停止';
  const allowBinding = options.allowSampledBinding === true;
  if (identityKind === SAMPLED_MEDIA_IDENTITY || !allowBinding || info.size <= fullHashMaxBytes()) {
    if (await digest(path, identityKind, info.size, options) !== wantSha) throw new Error(mismatch);
    return;
  }
  const cached = await lookupCachedMediaHash(path);
  if (cached.sha256) {
    if (cached.sha256 !== wantSha) throw new Error(mismatch);
    options.onProgress?.({ bytesRead: info.size, totalBytes: info.size, sourceBytes: info.size, cached: true, identityKind: 'sha256' });
    return;
  }
  if (Number.isFinite(expectedSize) && info.size !== expectedSize) throw new Error(mismatch);
  const resolved = await realpath(path);
  const sampledSha = await mediaContentHash(resolved, { identityKind: SAMPLED_MEDIA_IDENTITY, onProgress: options.onProgress, signal: options.signal });
  const dir = join(studioHomeDir(), 'cache', 'export-bindings-v1');
  const bindingFile = join(dir, `${createHash('sha256').update(JSON.stringify([wantSha, resolved])).digest('hex')}.json`);
  const existing = await readFile(bindingFile, 'utf8').then(JSON.parse).catch(() => null);
  if (existing?.version === 1 && existing.fullSha === wantSha) {
    if (existing.sampledSha !== sampledSha || existing.size !== info.size || (Number.isFinite(expectedSize) && existing.size !== expectedSize)) throw new Error(mismatch);
    return;
  }
  await mkdir(dir, { recursive: true });
  const tmp = `${bindingFile}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify({ version: 1, fullSha: wantSha, sampledSha, size: info.size, mtimeMs: info.mtimeMs }));
    await rename(tmp, bindingFile);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
  }
}
const json = async (/** @type {string} */ path) => {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined; throw new Error('共享素材身份记录无法读取，导出已停止，请先核对工程'); }
};
const unchanged = (/** @type {import('node:fs').Stats} */ a, /** @type {import('node:fs').Stats} */ b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;

/** Follow the existing page-link grammar, without rendering pages or repairing any media links.
 * Runtime-computed page paths cannot be enumerated statically: check all registered shared sources in that case.
 * @param {string} root @param {import('./exports.mjs').ExportAsk} ask @param {string[]} all
 */
async function dependencies(root, ask, all) {
  if (ask.kind === 'project') return new Set(all);
  const used = new Set(), seen = new Set(); let runtimePaths = false;
  async function visit(/** @type {string} */ path, clipOnly = false) {
    path = posix.normalize(path.replaceAll('\\', '/'));
    if (seen.has(path) || path.startsWith('../') || path.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(path)) return;
    seen.add(path); if (all.includes(path)) used.add(path);
    const kind = linkKind(path); if (!kind) return;
    const input = inProject(root, path); if (!input) return;
    let body;
    try { body = await readFile(input, 'utf8'); } catch { return; }
    const next = new Set();
    let structuredFilm = false;
    if (kind === 'html') {
      const { doc } = readFilmFile(body);
      if (doc) {
        structuredFilm = true;
        for (const track of doc.tracks) for (const clip of track.clips) {
          if (clipOnly && ask.kind === 'video' && ask.clip && clip.id !== ask.clip) continue;
          next.add(posix.join(posix.dirname(path), clip.src));
        }
      }
    }
    // A structured film's selected clips are the authority; scanning its HTML again would re-add unselected clips.
    if (!structuredFilm) {
      const links = rewriteLinks(body, kind, posix.dirname(path), posix.dirname(path), target => { next.add(target); return target; });
      // Custom page scripts may assign src, construct Audio, or fetch paths at runtime. Do not claim a static
      // URL grammar proves which registered originals they will use; conservatively check all for that page.
      if (links.unseen.length || kind === 'js' || (kind === 'html' && /<script\b/i.test(body))) runtimePaths = true;
    }
    for (const target of next) await visit(target);
  }
  const film = inProject(root, 'film.html');
  if (film && await stat(film).then(info => info.isFile(), () => false)) await visit('film.html', true);
  else await visit('index.html');
  return runtimePaths ? new Set(all) : used;
}

/** Strong identities already saved by the shared-analysis workflow; old projects may have none.
 * Conflicting saved identities are deliberately not guessed by picking the latest file.
 * @param {string} root @param {Record<string, import('./shared-media.mjs').SourceRecord>} sources @param {Set<string>} used
 */
async function savedHashes(root, sources, used) {
  /** @type {Map<string, Map<string, { sha256: string, identityKind: string | undefined, size: number | undefined }>>} */
  const out = new Map();
  const remember = (/** @type {string} */ asset, /** @type {string} */ sha256, /** @type {string | undefined} */ identityKind, /** @type {number | undefined} */ size) => {
    const key = `${identityKind ?? 'sha256'}:${sha256}`;
    let values = out.get(asset);
    if (!values) { values = new Map(); out.set(asset, values); }
    const prev = values.get(key);
    values.set(key, { sha256, identityKind, size: Number.isFinite(size) ? size : prev?.size });
  };
  for (const asset of used) if (['reference', 'verified-copy', 'project-reference'].includes(sources[asset]?.mode ?? '') && sources[asset].sha256) remember(asset, sources[asset].sha256, sources[asset].identityKind, sources[asset].size);
  const dir = join(root, '.film/shared-analysis');
  let names;
  try { names = await readdir(dir); } catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return out; throw error; }
  for (const name of names.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
    const saved = await json(join(dir, name)), identity = saved?.descriptor?.source;
    if (!identity) continue;
    for (const asset of used) {
      const source = sources[asset];
      if (identity.libraryId !== source.libraryId || identity.relativePath !== source.relativePath) continue;
      if (!/^[a-f0-9]{64}$/.test(identity.sha256)) throw new Error(`共享素材身份记录无效，导出已停止：${asset}`);
      remember(asset, identity.sha256, identity.identityKind, identity.size);
    }
  }
  return out;
}

/** Returns a cheap final check so a file changed during export is not published as a successful result.
 * This is a validation boundary, not a lock on an external NAS or a snapshot of its bytes.
 * @param {string} root @param {import('./exports.mjs').ExportAsk} ask
 * @param {{ onProgress?: (progress: { bytesRead: number, totalBytes: number, sourceBytes: number, cached: boolean, identityKind: string }) => void, signal?: AbortSignal }} [options]
 */
export async function assertExportSources(root, ask, options = {}) {
  if (options.signal?.aborted) throw abortError();
  if (ask.kind === 'subtitles' || (ask.kind === 'project' && ask.backup)) return async () => {};
  const raw = await json(join(root, SHARED_MEDIA_MANIFEST)); if (raw === undefined) return async () => {};
  const manifest = await sharedMediaManifest(root);
  if (raw?.version !== 1 || !raw.items || typeof raw.items !== 'object' || Array.isArray(raw.items)
    || Object.keys(raw.items).length !== Object.keys(manifest.items).length) throw new Error('共享素材清单无效，导出已停止，请先核对工程');
  const used = await dependencies(root, ask, Object.keys(manifest.items));
  if (!used.size) return async () => {};
  const expected = await savedHashes(root, manifest.items, used);
  /** @type {{ asset: string, path: string, info: import('node:fs').Stats }[]} */
  const checked = [];
  for (const asset of used) {
    if (options.signal?.aborted) throw abortError();
    let found;
    try { found = await resolveSharedMedia(root, asset, { verifyReferenceContent: false }); }
    catch (error) {
      const reason = /changed|confirmation/i.test(error instanceof Error ? error.message : '') ? '原片已变化，需要确认' : '原片不可用、未关联或链接不匹配';
      throw new Error(`共享素材导出已停止：${asset}；${reason}，请先在素材区核对来源`);
    }
    const hashes = expected.get(asset);
    const record = manifest.items[asset];
    const allowSampledBinding = ['reference', 'project-reference'].includes(record?.mode ?? '');
    if (hashes) {
      const shasByKind = new Map();
      for (const entry of hashes.values()) {
        const k = entry.identityKind ?? 'sha256';
        let set = shasByKind.get(k);
        if (!set) { set = new Set(); shasByKind.set(k, set); }
        set.add(entry.sha256);
      }
      for (const set of shasByKind.values()) {
        if (set.size > 1) throw new Error(`共享素材内容与工程保存的原片身份不一致（原片已变化），导出已停止：${asset}`);
      }
      for (const entry of hashes.values()) {
        await verifySourceIdentity(found.path, entry.sha256, entry.identityKind, found.info, entry.size, {
          onProgress: options.onProgress,
          signal: options.signal,
          allowSampledBinding,
          mismatchMessage: `共享素材内容与工程保存的原片身份不一致（原片已变化），导出已停止：${asset}`,
        });
      }
    }
    const after = await stat(found.path);
    if (!unchanged(found.info, after)) throw new Error(`共享素材校验期间发生变化，导出已停止：${asset}`);
    if (record && ['reference', 'project-reference'].includes(record.mode ?? '') && record.sha256 && hashes?.has(`${record.identityKind ?? 'sha256'}:${record.sha256}`)) {
      if (record.identityKind === SAMPLED_MEDIA_IDENTITY || after.size <= fullHashMaxBytes()) {
        rememberVerifiedMediaHash(found.path, after, record.identityKind, record.sha256);
      } else {
        // Large legacy records are trusted via size + sampled binding by product decision (0.2.92); keep them isolated from `hashes`.
        rememberExportTrustedReference(found.path, after, record.sha256);
      }
    }
    checked.push({ asset, path: found.path, info: after });
  }
  return async () => {
    for (const source of checked) {
      let current;
      try { current = await resolveSharedMedia(root, source.asset, { verifyReferenceContent: false }); } catch { throw new Error(`共享素材导出期间不可用或发生变化：${source.asset}`); }
      if (current.path !== source.path || !unchanged(current.info, source.info)) throw new Error(`共享素材导出期间发生变化：${source.asset}`);
    }
  };
}
