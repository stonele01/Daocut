// @ts-check
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { HttpError } from './http.mjs';

export const batchHash = (/** @type {unknown} */ value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const validBatchId = (/** @type {unknown} */ id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);
export const pending = (/** @type {string} */ status) => ['preparing', 'waiting', 'running'].includes(status);
export const terminal = (/** @type {string} */ status) => ['done', 'failed', 'cancelled'].includes(status);
export const within = (/** @type {string} */ root, /** @type {string} */ path) => {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
};

export const readBatchJson = async (/** @type {string} */ path) => {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (/** @type {any} */ error) { if (error.code === 'ENOENT') return null; throw new HttpError(409, '批量导出记录无法读取，原记录已保留'); }
};
export const storageFolderOf = (/** @type {string} */ root, /** @type {string} */ id, /** @type {string} */ destination) =>
  destination === 'jianying' ? join(root, '.daocut-structure-batches', id) : join(root, `结构视频-${id}`);

const receiptName = '.daocut-structure-export.json';
const draftFiles = ['draft_info.json', 'draft_content.json', 'draft_meta_info.json'];

export const draftsFolderOf = (/** @type {any} */ batch) => batch.draftsFolder ?? batch.folder;

/**
 * Read only this batch's direct output directories. A receipt is committed together
 * with its draft, so a completed output can survive a lost batch-ledger write.
 * @param {any} batch
 */
export async function completionReceipts(batch) {
  const output = draftsFolderOf(batch);
  const directories = await readdir(output, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const found = [];
  for (const entry of directories.filter(entry => entry.isDirectory() && !['_media', '_snapshots', '.daocut-structure-batches'].includes(entry.name) && !/^\..+\.partial-\d+-[a-f0-9]{12}$/.test(entry.name))) {
    const folder = join(output, entry.name);
    let receipt;
    try { receipt = JSON.parse(await readFile(join(folder, receiptName), 'utf8')); }
    catch { continue; }
    if (receipt?.batchId !== batch.id) continue;
    let valid = receipt.version === 1;
    try {
      if (!within(await realpath(output), await realpath(folder))) valid = false;
      for (const name of draftFiles) {
        const bytes = await readFile(join(folder, name));
        if (createHash('sha256').update(bytes).digest('hex') !== receipt.files?.[name]) valid = false;
        JSON.parse(bytes.toString('utf8'));
      }
    } catch { valid = false; }
    found.push({ receipt, valid, outputs: draftFiles.map(name => join(folder, name)) });
  }
  return found;
}

/** @param {any} batch */
export function totals(batch) {
  batch.total = batch.items.length;
  batch.completed = batch.items.filter((/** @type {any} */ item) => item.status === 'done').length;
  batch.failed = batch.items.filter((/** @type {any} */ item) => item.status === 'failed').length;
  batch.progress = batch.total ? batch.items.reduce((/** @type {number} */ sum, /** @type {any} */ item) => sum + (terminal(item.status) ? 1 : item.progress || 0), 0) / batch.total : 0;
  if (batch.cancelRequested) batch.status = 'cancelled';
  else if (batch.items.some((/** @type {any} */ item) => item.status === 'interrupted')) batch.status = 'interrupted';
  else if (batch.items.some((/** @type {any} */ item) => item.status === 'preparing')) batch.status = 'preparing';
  else if (batch.items.some((/** @type {any} */ item) => pending(item.status))) batch.status = 'running';
  else batch.status = batch.completed === batch.total ? 'complete' : 'failed';
  return batch;
}

/** @param {any} batch */
export function view(batch) {
  totals(batch);
  return structuredClone({
    id: batch.id, createdAt: batch.createdAt, status: batch.status, folder: draftsFolderOf(batch), storageFolder: batch.folder, destination: batch.destination ?? 'folder', name: batch.name,
    mode: batch.mode ?? 'separate', planCount: batch.planCount ?? batch.items.length,
    total: batch.total, completed: batch.completed, failed: batch.failed, progress: batch.progress,
    items: batch.items.map((/** @type {any} */ { id, planId, label, exportName, origin, revision, sourceProjectId, status, progress, error, outputs, retryable, jobId }) =>
      ({ id, planId, label, exportName, origin, revision, sourceProjectId, status, progress, error, outputs, retryable, jobId })),
  });
}
