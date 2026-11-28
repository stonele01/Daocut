/** Shared team export history for structure plans, persisted atomically inside `.film/`. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeAtomic } from './atomic.mjs';

export const STRUCTURE_EXPORT_HISTORY_FILE = '.film/structure-export-history.json';
const MAX_RECORDS_PER_PLAN = 50;
const writeLocks = new Map();
const REL_MP4_RE = /^exports\/[a-f0-9]{16}\/[A-Za-z0-9._-]{1,128}\/[a-f0-9]{16}\.mp4$/;

export function computePlanExportRevision(plan) {
  return createHash('sha256').update(JSON.stringify({
    version: plan?.version ?? 'ai-structure-plans-v12',
    speed: Number(plan?.speed ?? 1.3),
    clips: (plan?.clips ?? []).map(c => [c?.startMs ?? 0, c?.endMs ?? 0, String(c?.text ?? '')]),
  })).digest('hex');
}

export function normalizeExportArtifact(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.kind !== 'mp4' || typeof raw.relPath !== 'string' || !REL_MP4_RE.test(raw.relPath) || raw.relPath.includes('..')) return null;
  if (!Number.isSafeInteger(raw.size) || raw.size <= 0) return null;
  if (typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)) return null;
  if (typeof raw.planRevision !== 'string' || !/^[a-f0-9]{64}$/.test(raw.planRevision)) return null;
  const durationMs = Number.isSafeInteger(raw.durationMs) && raw.durationMs >= 0 ? raw.durationMs : undefined;
  return {
    kind: 'mp4',
    relPath: raw.relPath,
    size: raw.size,
    sha256: raw.sha256,
    planRevision: raw.planRevision,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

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
  const artifact = normalizeExportArtifact(raw.artifact);
  return {
    id,
    exporterName,
    ...(typeof raw.teamKey === 'string' ? { teamKey: raw.teamKey } : {}),
    ...(typeof raw.exporterId === 'string' ? { exporterId: raw.exporterId } : {}),
    ...(exporterAccount ? { exporterAccount } : {}),
    exportedAt,
    method,
    methodLabel,
    ...(artifact ? { artifact } : {}),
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
    const pending = Array.isArray(raw.pending) ? raw.pending.filter(row => row?.teamKey && row.planId && normalizeRecord(row)) : [];
    return { version: 1, plans, ...(pending.length ? { pending } : {}) };
  } catch {
    return { version: 1, plans: {} };
  }
}

async function updateHistory(root, update) {
  const key = resolve(root), prev = writeLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const doc = await readExportHistory(root);
    if (update(doc)) {
      await mkdir(join(root, '.film'), { recursive: true });
      await writeAtomic(join(root, STRUCTURE_EXPORT_HISTORY_FILE), JSON.stringify(doc) + '\n');
    }
    return doc;
  });
  writeLocks.set(key, next);
  try { return await next; } finally { if (writeLocks.get(key) === next) writeLocks.delete(key); }
}

export function recordPlanExports(root, entries) {
  if (!Array.isArray(entries) || !entries.length) return readExportHistory(root);
  return updateHistory(root, doc => {
    let changed = false;
    for (const entry of entries) {
      if (!entry || typeof entry.planId !== 'string' || !entry.planId) continue;
      const record = normalizeRecord({
        id: entry.id || randomUUID(),
        teamKey: entry.teamKey,
        exporterId: entry.exporterId,
        exporterName: String(entry.exporterName ?? '').trim().slice(0, 60) || '本机员工',
        exporterAccount: entry.exporterAccount,
        exportedAt: entry.exportedAt || new Date().toISOString(),
        method: entry.method || 'export',
        methodLabel: entry.methodLabel || '导出',
        ...(entry.artifact ? { artifact: entry.artifact } : {}),
      });
      if (!record) continue;
      const existing = doc.plans[entry.planId] ?? [];
      if (existing.some(item => item.id === record.id)) continue;
      const merged = [record, ...existing]
        .sort((a, b) => b.exportedAt.localeCompare(a.exportedAt))
        .slice(0, MAX_RECORDS_PER_PLAN);
      doc.plans[entry.planId] = merged;
      if (record.teamKey && record.exporterAccount) {
        (doc.pending ??= []).push({ ...record, planId: entry.planId });
      }
      changed = true;
    }
    return changed;
  });
}

export function acknowledgeExports(root, teamKey, ids) {
  return updateHistory(root, doc => {
    if (!doc.pending) return false;
    const remaining = doc.pending.filter(row => row.teamKey !== teamKey || !ids.has(JSON.stringify([row.planId, row.id])));
    if (remaining.length === doc.pending.length) return false;
    if (remaining.length) doc.pending = remaining;
    else delete doc.pending;
    return true;
  });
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
      latestVideo: list.find(item => item.artifact?.kind === 'mp4') ?? null,
      records: list,
    };
  }
  return out;
}
