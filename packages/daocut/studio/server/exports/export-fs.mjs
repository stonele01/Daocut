// @ts-check
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readdir, rename, rm, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { PROJECT_PARTS, TOOL_DIR } from '../projects.mjs';
import { exportsRoot } from '../../../src/locations.mjs';
import { mediaReferences, prepareMediaReferences, resolveMediaReference } from '../../../src/shared-media-reference.mjs';

export class ExportError extends Error {
  /** @param {string} message @param {number} status */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Whether an error is the disk being full, in ffmpeg's words or the system's (a Mac, Linux, Windows). @param {unknown} e */
export const diskFull = (e) => /** @type {{ code?: unknown }} */ (e)?.code === 'ENOSPC'
  || /no space left on device|not enough space on the disk|\bENOSPC\b/i.test(e instanceof Error ? e.message : String(e));

/** @param {string} text */
export const safeName = (text) => {
  /* no dot or space at the end (Windows drops them, and the file is not found under the name it was made with) */
  const name = text.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '') || 'Daocut';
  /* names Windows keeps for devices, whatever follows their first dot */
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name) ? name.replace(/^[^.]*/, (m) => `${m} film`) : name;
};

/** A name in `dir` that is free: `name.ext`, else `name 2.ext`… */
export function freeFile(/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ ext) {
  let candidate = join(dir, `${name}${ext}`);
  for (let n = 2; existsSync(candidate); n++) candidate = join(dir, `${name} ${n}${ext}`);
  return candidate;
}

/**
 * Where a file is written until it is whole: beside its name, hidden, and renamed to it once made, so a stop or a crash
 * midway never leaves a file under the export's name that looks made. It names the process writing it (`sweep`).
 * @param {string} out @param {string} id
 */
export const partialOf = (out, id) => { const ext = extname(out); return join(dirname(out), `.${basename(out, ext)}.partial-${process.pid}-${id}${ext}`); };

/**
 * A rename that rides out Windows: a file that a virus scanner, the search indexer or an editor watching its folder holds
 * for a moment refuses to move (EPERM, EACCES, EBUSY), and is let go a moment later. Tried again for a few seconds, as
 * tools on Windows do; any other error, or a hold that lasts, is the error.
 * @param {string} from @param {string} to
 */
export async function renameSafely(from, to) {
  for (let i = 1; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      if (i >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes(/** @type {NodeJS.ErrnoException} */ (e).code ?? '')) throw e;
      await new Promise((r) => setTimeout(r, i * 100));
    }
  }
}

/** Scratch removed if it can be: what something still holds is left behind, never failing an export that is made. @param {string} path */
export const tidy = (path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});

/* what an export makes on its way, each named with the process making it: a half-made file or draft beside the made
   ones, a project's export scratch, a render's parts, a seek copy being written (src/seekable.mjs) */
export const LEFT = {
  output: /^\..+\.partial-(\d+)-[0-9a-f]+/,
  scratch: /^(?:clip|burn|nle)-(\d+)-[0-9a-f]+$/,
  parts: /^\.parts-(\d+)$/,
  copy: /\.part-(\d+)-[0-9a-f]+\.\w+$/,
};

/** Whether a process is running (one this user may not signal is). @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/**
 * What exports Studio could not finish left in `dir` (it was ended partway: forced to quit, crashed, the computer
 * shut down): each entry `pattern` names whose process (its first group) has ended.
 * @param {string} dir @param {RegExp} pattern @param {Set<string> | null} [skipNames]
 */
export async function sweep(dir, pattern, skipNames = null) {
  const names = await readdir(dir).catch(() => /** @type {string[]} */ ([]));
  await Promise.all(names.map((name) => {
    if (skipNames?.size && [...skipNames].some((id) => name.includes(id))) return undefined;
    const pid = Number(pattern.exec(name)?.[1]);
    return pid && pid !== process.pid && !alive(pid) ? tidy(join(dir, name)) : undefined;
  }));
}

/** Never in a project's export, wherever they are: another tool's repository or packages, and the Finder's notes. */
const NOT_THE_PROJECT = new Set(['.git', 'node_modules', '.DS_Store']);

/**
 * The files of the project at `root` its export takes, with their names in it ('/' between folders): its work (every
 * file but those of `.film/` and NOT_THE_PROJECT; a link to a file is followed, so the export has the media itself, a
 * link to a folder is not) with the subtitles' style, and the parts of `.film/` asked. Never the project's id (a copy
 * gets its own) nor its cache. `skip`: a folder not to take (where the export is being written, when it is inside).
 * @param {string} root @param {readonly typeof PROJECT_PARTS[number][]} parts @param {string} [skip]
 * @returns {Promise<{ name: string, file: string, size: number }[]>}
 */
export async function projectFiles(root, parts, skip) {
  await prepareMediaReferences(root);
  /** @type {{ name: string, file: string, size: number }[]} */
  const files = [];
  const walk = async (/** @type {string} */ dir, /** @type {string} */ rel) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      const path = join(dir, entry.name);
      if (NOT_THE_PROJECT.has(entry.name) || (!rel && entry.name === TOOL_DIR) || path === skip) continue;
      const info = await stat(path).catch(() => null);
      if (info?.isDirectory() && !entry.isSymbolicLink()) await walk(path, name);
      else if (info?.isFile()) files.push({ name, file: path, size: info.size });
    }
  };
  await walk(root, '');
  const references = mediaReferences(root);
  if (Object.keys(references).length) {
    // Ordinary project exports carry media bytes, unlike complete personal backups which retain references.
    const manifestAt = files.findIndex(file => file.name === 'assets/.daocut-source-media.json');
    if (manifestAt >= 0) files.splice(manifestAt, 1);
    for (const asset of Object.keys(references)) {
      const source = resolveMediaReference(root, asset);
      if (!source) throw new ExportError('Shared media reference is unavailable');
      files.push({ name: asset, file: source.path, size: source.info.size });
    }
  }
  const style = join(root, TOOL_DIR, 'subtitles.json');
  if (existsSync(style)) files.push({ name: `${TOOL_DIR}/subtitles.json`, file: style, size: statSync(style).size });
  const settings = join(root, TOOL_DIR, 'settings.json');
  if (existsSync(settings)) files.push({ name: `${TOOL_DIR}/settings.json`, file: settings, size: statSync(settings).size });
  for (const part of parts) await walk(join(root, TOOL_DIR, part), `${TOOL_DIR}/${part}`);
  return files;
}

/**
 * How big the project at `root` is in its export: its work, and each part of `.film/` it has (null: none), in bytes.
 * @param {string} root @returns {Promise<{ work: number } & Record<typeof PROJECT_PARTS[number], number | null>>}
 */
export async function projectSizes(root) {
  const sum = (/** @type {{ size: number }[]} */ files) => files.reduce((n, f) => n + f.size, 0);
  /** @type {{ work: number } & Record<typeof PROJECT_PARTS[number], number | null>} */
  const sizes = { work: sum(await projectFiles(root, [])), history: null, chat: null, logs: null };
  for (const part of PROJECT_PARTS) {
    if (!existsSync(join(root, TOOL_DIR, part))) continue;
    sizes[part] = sum((await projectFiles(root, [part])).filter((f) => f.name.startsWith(`${TOOL_DIR}/${part}/`)));
  }
  return sizes;
}

/** Where to write: the folder asked (absolute, or under ~), else the exports folder. @param {unknown} folder */
export function folderOf(folder) {
  if (folder === undefined || folder === null || folder === '') return exportsRoot();
  if (typeof folder !== 'string') throw new ExportError('folder: a path');
  const path = folder === '~' ? homedir() : folder.startsWith('~/') ? join(homedir(), folder.slice(2)) : folder;
  if (!isAbsolute(path)) throw new ExportError('folder: a full path, like ~/Movies/Exports');
  if (existsSync(path) && !statSync(path).isDirectory()) throw new ExportError('folder: that is a file, not a folder');
  return resolve(path);
}

/**
 * Whether a folder takes a new folder: one is made in it and removed. False when it refuses (EPERM, EACCES on
 * Windows when security software or the folder's permissions say no) or is not there.
 * @param {string} dir
 */
export async function writableFolder(dir) {
  try {
    await rmdir(await mkdtemp(join(dir, '.daocut-')));
    return true;
  } catch {
    return false;
  }
}
