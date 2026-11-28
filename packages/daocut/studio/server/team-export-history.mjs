import { copyFile, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { readPrefs } from './prefs.mjs';
import { sharedMediaManifest } from './shared-media.mjs';
import {
  acknowledgeExports,
  computePlanExportRevision,
  normalizeExportArtifact,
  readExportHistory,
  recordPlanExports,
} from './structure-export-history.mjs';
import { HttpError } from './http.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = ({ planId, id }) => JSON.stringify([planId, id]);
const inside = (root, target) => {
  const rel = relative(root, target);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
};

async function fileSha256(filePath) {
  const digest = createHash('sha256');
  await new Promise((ok, fail) => {
    const stream = createReadStream(filePath);
    stream.on('data', chunk => digest.update(chunk));
    stream.on('end', ok);
    stream.on('error', fail);
  });
  return digest.digest('hex');
}

async function copyFileAtomic(sourceFile, destFile) {
  await mkdir(dirname(destFile), { recursive: true });
  const tempFile = join(dirname(destFile), `.tmp-${randomUUID()}.mp4`);
  try {
    await copyFile(sourceFile, tempFile);
    const handle = await open(tempFile, 'r+').catch(() => null);
    if (handle) {
      try { await handle.sync(); } finally { await handle.close(); }
    }
    await rename(tempFile, destFile);
  } catch (error) {
    await unlink(tempFile).catch(() => {});
    throw error;
  }
}

async function writeTextAtomic(destFile, text) {
  await mkdir(dirname(destFile), { recursive: true });
  const tempFile = join(dirname(destFile), `.tmp-${randomUUID()}.json`);
  try {
    const handle = await open(tempFile, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tempFile, destFile);
  } catch (error) {
    await unlink(tempFile).catch(() => {});
    throw error;
  }
}

async function projectMedia(root) {
  const fullPrefs = readPrefs();
  const prefs = fullPrefs.sharedAnalysis, sources = new Map();
  const { items } = await sharedMediaManifest(root);
  for (const [asset, ref] of Object.entries(items)) {
    const rootEntry = prefs.resultRoots.find(row => row.libraryId === ref.libraryId);
    const libEntry = fullPrefs.sharedMediaLibraries.find(row => row.id === ref.libraryId);
    const coordinationId = prefs.enabled ? rootEntry?.coordinationId : undefined;
    const resultRoot = rootEntry?.root ?? (libEntry?.managedFolder ? join(libEntry.root, '.daocut-shared') : undefined);
    if ((!coordinationId && !resultRoot) || !ref.sha256 || ref.mode === 'project-reference') continue;
    const media = hash([ref.identityKind ?? 'sha256', ref.sha256, ref.size]);
    sources.set(asset, {
      media,
      ...(coordinationId ? { coordinationId, key: coordinationId + '/' + media } : {}),
      ...(resultRoot ? { resultRoot } : {}),
    });
  }
  return sources;
}

function mergeRecord(plans, planId, record) {
  const rows = plans[planId] ?? [];
  const next = [record, ...rows.filter(row => row.id !== record.id)];
  plans[planId] = next.sort((a, b) => b.exportedAt.localeCompare(a.exportedAt) || a.id.localeCompare(b.id)).slice(0, 50);
}

/** The local journal remains the export receipt and the retry source. The service assigns employee names. */
export function createTeamExportHistory({ sync, getUser }) {
  const caches = new Map(), scheduled = new Map(), nasScanCache = new Map();
  let closed = false;
  const binding = async (root, assetPath) => sync && assetPath ? (await projectMedia(root)).get(assetPath)?.key : undefined;

  async function scanSharedArtifacts(resultRoot, media) {
    if (!resultRoot || !media) return Object.create(null);
    const cacheKey = `${resultRoot}\0${media}`;
    const cached = nasScanCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 2000) return cached.plans;
    const plans = Object.create(null);
    try {
      const rootReal = await realpath(resultRoot);
      const mediaDir = join(rootReal, 'exports', media.slice(0, 16));
      const planDirs = await readdir(mediaDir, { withFileTypes: true }).catch(() => []);
      for (const entry of planDirs) {
        if (!entry.isDirectory()) continue;
        const planDir = join(mediaDir, entry.name);
        const files = await readdir(planDir, { withFileTypes: true }).catch(() => []);
        for (const file of files) {
          if (!file.isFile() || !file.name.endsWith('.json')) continue;
          try {
            const raw = JSON.parse(await readFile(join(planDir, file.name), 'utf8'));
            if (!raw || raw.version !== 1 || raw.media !== media || typeof raw.planId !== 'string' || !raw.planId) continue;
            const artifact = normalizeExportArtifact(raw.artifact);
            if (!artifact) continue;
            const mp4Target = resolve(rootReal, ...artifact.relPath.split('/'));
            const mp4Real = await realpath(mp4Target).catch(() => null);
            if (!mp4Real || !inside(rootReal, mp4Real)) continue;
            const info = await stat(mp4Real).catch(() => null);
            if (!info?.isFile() || info.size !== artifact.size) continue;
            const exportedAt = typeof raw.exportedAt === 'string' && raw.exportedAt ? raw.exportedAt : new Date(info.mtimeMs).toISOString();
            const exporterName = typeof raw.exporterName === 'string' && raw.exporterName.trim() ? raw.exporterName.trim().slice(0, 60) : '同事';
            const id = typeof raw.id === 'string' && raw.id
              ? raw.id
              : `nas:${media.slice(0, 16)}:${raw.planId}:${artifact.planRevision.slice(0, 16)}`;
            mergeRecord(plans, raw.planId, {
              id,
              exporterName,
              ...(typeof raw.exporterAccount === 'string' && raw.exporterAccount.trim() ? { exporterAccount: raw.exporterAccount.trim().slice(0, 60) } : {}),
              exportedAt,
              method: 'video',
              methodLabel: typeof raw.methodLabel === 'string' && raw.methodLabel ? raw.methodLabel : '导出成片',
              artifact,
            });
          } catch { /* ignore single corrupt sidecar */ }
        }
      }
    } catch { /* resultRoot unreachable or read error */ }
    nasScanCache.set(cacheKey, { at: Date.now(), plans });
    return plans;
  }

  async function publishArtifact(root, { assetPath, plan, exporter, exportedAt, localFilePath }) {
    if (!root || !assetPath || !plan?.id || !localFilePath) return null;
    try {
      const mediaMap = await projectMedia(root);
      const source = mediaMap.get(assetPath);
      if (!source?.resultRoot || !source?.media) return null;
      const localInfo = await stat(localFilePath).catch(() => null);
      if (!localInfo?.isFile() || localInfo.size <= 0 || localInfo.size > 4 * 1024 * 1024 * 1024) return null;
      const sha256 = await fileSha256(localFilePath);
      const planRevision = computePlanExportRevision(plan);
      const safePlanId = String(plan.id).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'plan';
      const relPath = `exports/${source.media.slice(0, 16)}/${safePlanId}/${planRevision.slice(0, 16)}.mp4`;
      const rootReal = await realpath(source.resultRoot);
      const destMp4 = resolve(rootReal, ...relPath.split('/'));
      if (!inside(rootReal, destMp4)) return null;
      const existingInfo = await stat(destMp4).catch(() => null);
      if (!existingInfo?.isFile() || existingInfo.size !== localInfo.size || (await fileSha256(destMp4)) !== sha256) {
        await copyFileAtomic(localFilePath, destMp4);
      }
      const durationMs = Number.isFinite(plan.durationMs) && plan.durationMs >= 0 ? Math.round(plan.durationMs) : undefined;
      const artifact = normalizeExportArtifact({
        kind: 'mp4',
        relPath,
        size: localInfo.size,
        sha256,
        planRevision,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      if (!artifact) return null;
      const sidecarPath = destMp4.replace(/\.mp4$/, '.json');
      const sidecar = {
        version: 1,
        id: `nas:${source.media.slice(0, 16)}:${plan.id}:${planRevision.slice(0, 16)}`,
        media: source.media,
        planId: plan.id,
        exporterName: String(exporter?.exporterName ?? '').trim().slice(0, 60) || '本机员工',
        ...(exporter?.exporterAccount ? { exporterAccount: String(exporter.exporterAccount).trim().slice(0, 60) } : {}),
        exportedAt: exportedAt || new Date().toISOString(),
        method: 'video',
        methodLabel: '导出成片',
        artifact,
      };
      await writeTextAtomic(sidecarPath, JSON.stringify(sidecar, null, 2) + '\n');
      nasScanCache.delete(`${source.resultRoot}\0${source.media}`);
      return artifact;
    } catch {
      // Read-only shared folders or temporarily disconnected shares must never fail local export.
      return null;
    }
  }

  async function pull(source, entries) {
    let cache = caches.get(source.key);
    if (!cache) {
      cache = { after: 0, plans: Object.create(null), acknowledged: new Set(), tail: Promise.resolve() };
      caches.set(source.key, cache);
    }
    const work = cache.tail.then(async () => {
      const pending = entries.filter(row => !cache.acknowledged.has(identity(row)));
      let sent = 0, more;
      do {
        const records = pending.slice(sent, sent + 64);
        const reply = await sync({ coordinationId: source.coordinationId, media: source.media, after: cache.after, records });
        if (!Array.isArray(reply?.rows) || (reply.more && !reply.rows.length)) throw Error('公司导出记录响应无效');
        for (const { seq, planId, ...record } of reply.rows) {
          if (!Number.isSafeInteger(seq) || seq <= cache.after) throw Error('公司导出记录顺序无效');
          mergeRecord(cache.plans, planId, record);
          cache.after = seq;
        }
        for (const row of records) cache.acknowledged.add(identity(row));
        sent += records.length;
        more = reply.more;
      } while (sent < pending.length || more);
      return cache.plans;
    });
    cache.tail = work.catch(() => {});
    return work;
  }

  async function read(root, { assetPath, planIds = [], retryLogin = true } = {}) {
    const local = await readExportHistory(root);
    const media = await projectMedia(root);
    if (!media.size) return { doc: local };
    const user = getUser ? await getUser().catch(() => null) : null;
    const verified = new Set(planIds);
    let legacySource;
    const syncSources = [...media.values()].filter(s => s.coordinationId && s.key);
    const onlySource = syncSources.length === 1 ? syncSources[0] : null;
    const known = caches.get(onlySource?.key)?.acknowledged;
    if (sync && onlySource && user?.username && Object.entries(local.plans).some(([planId, rows]) =>
      rows.some(r => !r.teamKey && r.exporterAccount === user.username && !known?.has(identity({ planId, id: r.id }))))) {
      try {
        const opened = JSON.parse(await readFile(join(root, '.film/shared-open.json'), 'utf8'));
        const analysis = JSON.parse(await readFile(join(root, '.film/product-analysis.json'), 'utf8'));
        if (analysis.sources?.length === 1 && analysis.sources[0].id === opened.sourceId)
          legacySource = media.get(analysis.sources[0].assetPath)?.key;
      } catch { /* Older multi-source projects backfill when the corresponding plans are opened. */ }
    }
    let unavailable = false;
    const merged = { version: 1, plans: Object.assign(Object.create(null), local.plans) };
    const distinctSources = new Map([...media.values()].map(s => [s.key ?? `nas:${s.media}`, s]));
    for (const source of distinctSources.values()) {
      if (sync && source.coordinationId && source.key) {
        const own = row => user?.username && row.exporterAccount === user.username && (!row.exporterId || row.exporterId === user.id);
        const queued = (local.pending ?? []).filter(r => r.teamKey === source.key && own(r));
        const entries = new Map(queued.map(row => [identity(row), row]));
        for (const [planId, rows] of Object.entries(local.plans)) {
          if (legacySource !== source.key && !(verified.has(planId) && media.get(assetPath)?.key === source.key)) continue;
          for (const row of rows) if (!row.teamKey && own(row)) entries.set(identity({ ...row, planId }), { ...row, planId });
        }
        let team;
        try {
          team = await pull(source, [...entries.values()].map(({ planId, id, exporterAccount, exportedAt, method, methodLabel, artifact }) =>
            ({ planId, id, exporterAccount, exportedAt, method, methodLabel, ...(artifact ? { artifact } : {}) })));
          if (queued.length) await acknowledgeExports(root, source.key, new Set(queued.map(identity)));
        } catch (error) {
          unavailable = true;
          if (error.code === 'TEAM_HISTORY_OFFLINE') team = caches.get(source.key)?.plans;
        }
        for (const [planId, rows] of Object.entries(team ?? {})) {
          const byId = new Map((merged.plans[planId] ?? []).map(row => [row.id, row]));
          for (const row of rows) byId.set(row.id, row);
          merged.plans[planId] = [...byId.values()].sort((a, b) => b.exportedAt.localeCompare(a.exportedAt) || a.id.localeCompare(b.id)).slice(0, 50);
        }
      }
      if (source.resultRoot && source.media) {
        const nasPlans = await scanSharedArtifacts(source.resultRoot, source.media);
        for (const [planId, rows] of Object.entries(nasPlans)) {
          const existing = [...(merged.plans[planId] ?? [])];
          for (const nasRow of rows) {
            const matchIdx = existing.findIndex(r => r.id === nasRow.id || (
              !r.artifact && ['video', 'social'].includes(r.method)
              && ((r.exporterAccount && nasRow.exporterAccount && r.exporterAccount === nasRow.exporterAccount)
                || r.exporterName === nasRow.exporterName)
              && Math.abs(Date.parse(r.exportedAt) - Date.parse(nasRow.exportedAt)) <= 120_000
            ));
            if (matchIdx >= 0) {
              existing[matchIdx] = { ...existing[matchIdx], artifact: existing[matchIdx].artifact ?? nasRow.artifact };
            } else if (!existing.some(r => r.artifact?.planRevision === nasRow.artifact.planRevision && r.artifact?.sha256 === nasRow.artifact.sha256)) {
              existing.push(nasRow);
            }
          }
          merged.plans[planId] = existing.sort((a, b) => b.exportedAt.localeCompare(a.exportedAt) || a.id.localeCompare(b.id)).slice(0, 50);
        }
      }
    }
    if (sync && !unavailable && !user && retryLogin && local.pending?.length) {
      const restored = await getUser().catch(() => null);
      if (restored?.username && local.pending.some(r => r.exporterAccount === restored.username))
        return read(root, { assetPath, planIds, retryLogin: false });
    }
    return { doc: merged, ...(sync ? { teamStatus: unavailable ? 'unavailable' : 'current' } : {}) };
  }

  async function resolveArtifactPath(root, { planId, recordId } = {}) {
    if (!planId || typeof planId !== 'string') throw new HttpError(400, '缺少方案标识');
    const media = await projectMedia(root);
    const roots = [...new Set([...media.values()].map(s => s.resultRoot).filter(Boolean))];
    if (!roots.length) throw new HttpError(404, '当前工程未接入共享直播目录');
    const { doc } = await read(root, { planIds: [planId] });
    const rows = doc?.plans?.[planId] ?? [];
    const target = recordId
      ? rows.find(r => r.id === recordId && r.artifact?.kind === 'mp4')
      : rows.find(r => r.artifact?.kind === 'mp4');
    if (!target?.artifact) throw new HttpError(404, '该方案暂无可用的共享成片');
    for (const resultRoot of roots) {
      try {
        const rootReal = await realpath(resultRoot);
        const candidate = resolve(rootReal, ...target.artifact.relPath.split('/'));
        const candidateReal = await realpath(candidate);
        if (!inside(rootReal, candidateReal)) continue;
        const info = await stat(candidateReal);
        if (info.isFile() && info.size === target.artifact.size) return candidateReal;
      } catch { /* try next root */ }
    }
    throw new HttpError(404, '共享盘成片文件不存在或未挂载，请检查共享目录访问权限');
  }

  function schedule(root) {
    if (closed) return;
    const existing = scheduled.get(root);
    if (existing) { existing.dirty = true; return; }
    const state = { dirty: false, timer: null };
    scheduled.set(root, state);
    const run = async () => {
      if (closed) return;
      state.dirty = false;
      const result = await read(root).catch(() => ({ teamStatus: 'unavailable' }));
      if (closed) return;
      if (state.dirty || result.teamStatus === 'unavailable') {
        state.timer = setTimeout(run, state.dirty ? 0 : 15000);
        state.timer.unref();
      } else scheduled.delete(root);
    };
    void run();
  }
  async function record(root, entries, teamKey) {
    await recordPlanExports(root, teamKey ? entries.map(row => ({ ...row, teamKey })) : entries);
    if (teamKey) schedule(root);
  }
  function close() {
    closed = true;
    for (const state of scheduled.values()) clearTimeout(state.timer);
    scheduled.clear();
    nasScanCache.clear();
  }
  return { read, record, binding, publishArtifact, resolveArtifactPath, close };
}
