// @ts-check
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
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

/** @param {any} batch @param {string} id @param {string} projectId */
export function validLoadedBatch(batch, id, projectId) {
  return batch.version === 1 && batch.id === id && batch.projectId === projectId && Array.isArray(batch.items)
    && ['folder', 'jianying'].includes(batch.destination ?? 'folder')
    && ['separate', 'combined'].includes(batch.mode ?? 'separate')
    && typeof batch.outputBase === 'string' && batch.folder === storageFolderOf(batch.outputBase, id, batch.destination)
    && (batch.destination === 'jianying' ? batch.draftsFolder === batch.outputBase : (!batch.draftsFolder || batch.draftsFolder === batch.folder))
    && !batch.items.some((/** @type {any} */ item) => typeof item.id !== 'string' || !/^\d+$/.test(item.id) || (item.snapshot && resolve(item.snapshot.root) !== resolve(batch.folder, '_snapshots', item.id)));
}

/** @param {any} item @param {any} current */
export function applyBatchJobState(item, current) {
  if (!current) throw new Error('导出任务已中断，已固定版本仍然保留');
  if (current.status === 'done') { item.status = 'done'; item.progress = 1; item.outputs = [...(current.outputs ?? [])]; item.retryable = false; return 'done'; }
  if (current.status === 'failed') throw new Error(current.error || '剪映草稿导出失败');
  if (current.status === 'cancelled') { item.status = 'cancelled'; item.error = '已取消'; item.retryable = false; return 'cancelled'; }
  const rawProgress = Math.max(0, Math.min(1, current.progress || 0));
  const progress = Math.min(0.99, Math.round((0.85 + 0.15 * rawProgress) * 100) / 100);
  if (Math.abs(progress - item.progress) >= 0.02 || item.status !== current.status) {
    const statusChanged = item.status !== current.status;
    item.status = current.status === 'waiting' ? 'waiting' : 'running'; item.progress = Math.max(item.progress, progress);
    return statusChanged ? 'statusChanged' : 'pending';
  }
  return 'pending';
}

/** @param {any} item @param {any} job @param {any} receipts */
export function reconcileBatchItem(item, job, receipts) {
  if (job?.status === 'done') { Object.assign(item, { status: 'done', progress: 1, outputs: [...(job.outputs ?? [])], retryable: false }); delete item.error; return; }
  if (job && ['waiting', 'running'].includes(job.status)) { item.status = 'interrupted'; item.error = '原任务仍在导出，正在等待已有结果；未重复加入队列'; item.retryable = true; return; }
  if (receipts) {
    const matches = receipts.filter((/** @type {any} */ record) => record.receipt.itemId === item.id);
    if (matches.length === 1 && matches[0].valid && matches[0].receipt.revision === item.revision) { Object.assign(item, { status: 'done', progress: 1, outputs: matches[0].outputs, retryable: false }); delete item.error; return; }
    if (matches.length || (item.attempted === true || (item.attempted === undefined && item.jobId)) && !['failed', 'cancelled'].includes(job?.status)) {
      item.status = 'interrupted'; item.error = '上次导出结果尚不能确认，请核对本批导出目录；未自动重复导出'; item.retryable = false; return;
    }
  }
  if (job && ['failed', 'cancelled'].includes(job.status)) item.attempted = false;
  if (pending(item.status) || item.status === 'interrupted') {
    item.status = 'interrupted'; item.error = item.snapshot ? '上次导出已中断，可继续使用已固定版本' : '上次尚未完成版本保存，请重新勾选导出';
    item.retryable = Boolean(item.snapshot);
  }
}
