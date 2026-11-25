/** Shared team export history for structure plans, persisted atomically inside `.film/`. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeAtomic } from './atomic.mjs';

export const STRUCTURE_EXPORT_HISTORY_FILE = '.film/structure-export-history.json';
const MAX_RECORDS_PER_PLAN = 50;
const writeLocks = new Map();

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const exportedAt = typeof raw.exportedAt === 'string' && raw.exportedAt ? raw.exportedAt : null;
  const exporterName = typeof raw.exporterName === 'string' && raw.exporterName.trim() ? raw.exporterName.trim().slice(0, 60) : null;
  if (!exportedAt || !exporterName) return null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : `${exportedAt}:${exporterName}:${raw.method ?? ''}`;
  const exporterAccount = typeof raw.exporterAccount === 'string' && raw.exporterAccount.trim()
    ? raw.exporterAccount.trim().slice(0, 60)
    : undefined;
  const method = typeof raw.method === 'string' && raw.method ? raw.method : 'export';
  const methodLabel = typeof raw.methodLabel === 'string' && raw.methodLabel ? raw.methodLabel : '导出';
  return {
    id,
    exporterName,
    ...(exporterAccount ? { exporterAccount } : {}),
    exportedAt,
    method,
    methodLabel,
  };
}

export async function readExportHistory(root) {
  try {
    const raw = JSON.parse(await readFile(join(root, STRUCTURE_EXPORT_HISTORY_FILE), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1 || !raw.plans || typeof raw.plans !== 'object' || Array.isArray(raw.plans)) {
      return { version: 1, plans: {} };
    }
    const plans = {};
    for (const [planId, list] of Object.entries(raw.plans)) {
      if (!planId || !Array.isArray(list)) continue;
      const valid = list.map(normalizeRecord).filter(Boolean);
      if (valid.length) plans[planId] = valid;
    }
    return { version: 1, plans };
  } catch {
    return { version: 1, plans: {} };
  }
}

export async function recordPlanExports(root, entries) {
  if (!Array.isArray(entries) || !entries.length) return readExportHistory(root);
  const key = resolve(root);
  const prev = writeLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const doc = await readExportHistory(root);
    let changed = false;
    for (const entry of entries) {
      if (!entry || typeof entry.planId !== 'string' || !entry.planId) continue;
      const record = normalizeRecord({
        id: entry.id || randomUUID(),
        exporterName: String(entry.exporterName ?? '').trim().slice(0, 60) || '本机员工',
        exporterAccount: entry.exporterAccount,
        exportedAt: entry.exportedAt || new Date().toISOString(),
        method: entry.method || 'export',
        methodLabel: entry.methodLabel || '导出',
      });
      if (!record) continue;
      const existing = doc.plans[entry.planId] ?? [];
      if (existing.some(item => item.id === record.id)) continue;
      const merged = [record, ...existing]
        .sort((a, b) => b.exportedAt.localeCompare(a.exportedAt))
        .slice(0, MAX_RECORDS_PER_PLAN);
      doc.plans[entry.planId] = merged;
      changed = true;
    }
    if (changed) {
      await mkdir(join(root, '.film'), { recursive: true });
      await writeAtomic(join(root, STRUCTURE_EXPORT_HISTORY_FILE), `${JSON.stringify(doc, null, 2)}\n`);
    }
    return doc;
  });
  writeLocks.set(key, next);
  try { return await next; } finally { if (writeLocks.get(key) === next) writeLocks.delete(key); }
}

export function summarizeExportHistory(doc, planIds) {
  const plans = doc?.plans && typeof doc.plans === 'object' ? doc.plans : {};
  const keys = planIds ? [...new Set(planIds)] : Object.keys(plans);
  const out = {};
  for (const planId of keys) {
    const list = Array.isArray(plans[planId]) ? plans[planId].map(normalizeRecord).filter(Boolean) : [];
    if (!list.length) continue;
    list.sort((a, b) => b.exportedAt.localeCompare(a.exportedAt));
    out[planId] = {
      count: list.length,
      latest: list[0],
      records: list,
    };
  }
  return out;
}
