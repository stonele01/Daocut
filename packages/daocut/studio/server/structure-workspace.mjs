import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureStructureDraft, listStructureDrafts, structureDraftContext } from './structure-drafts.mjs';
import { writeAtomic } from './atomic.mjs';
import { openProject } from './projects.mjs';
import { HttpError, json, readJson } from './http.mjs';
import { isSavedStructurePlanUsable } from './structure-plan-availability.mjs';
import { readProductAnalysis } from './product-analysis.mjs';
import { readExportHistory, summarizeExportHistory } from './structure-export-history.mjs';
import { withScopedLiveCacheRead } from './scoped-live-cache.mjs';

export function createStructureWorkspace({ plans, batches, exports: directExports, history = { read: async root => ({ doc: await readExportHistory(root) }) }, readAnalysis = readProductAnalysis, register = openProject, openFile = () => {}, reveal = () => {} }) {
  const assertOwner = async project => { if (await structureDraftContext(project.path)) throw new HttpError(409, '请从原工程打开公共方案'); };
  const summaryCache = new Map();
  const dirStamp = async dir => {
    try {
      const names = (await readdir(dir)).sort();
      const stats = await Promise.all(names.map(async n => `${n}:${(await stat(join(dir, n))).mtimeMs}`));
      return stats.join('|');
    } catch { return ''; }
  };
  const planFingerprint = async project => {
    const filmDir = join(project.path, '.film');
    const aMtime = await stat(join(filmDir, 'product-analysis.json')).then(s => s.mtimeMs).catch(() => 0);
    const [sp, sl, scoped] = await Promise.all([
      dirStamp(join(filmDir, 'ai-structure-plans')),
      dirStamp(join(filmDir, 'live-analysis')),
      dirStamp(join(filmDir, 'scoped-live-cache')),
    ]);
    return `${aMtime}#${sp}#${sl}#${scoped}`;
  };
  const draftsOf = async project => Promise.all((await listStructureDrafts(project.path)).map(async draft => ({ ...draft, projectId: (await readFile(join(draft.root, '.film/id'), 'utf8')).trim() })));
  async function read(project) {
    await assertOwner(project);
    const drafts = (await draftsOf(project)).map(({ meta, projectId }) => ({ projectId, planId: meta.planId, planVersion: meta.planVersion, scope: meta.scope, durationMs: meta.durationMs }));
    let selected = null;
    try { selected = JSON.parse(await readFile(join(project.path, '.film/structure-workspace.json'), 'utf8')).activeProjectId; }
    catch (error) { if (error.code !== 'ENOENT') throw new HttpError(409, '草稿选择记录无法读取，文件已保留'); }
    return { ownerId: project.id, activeProjectId: drafts.some(draft => draft.projectId === selected) ? selected : project.id, drafts };
  }
  async function select(project, projectId) {
    const current = await read(project);
    if (projectId && projectId !== project.id) {
      const draft = (await draftsOf(project)).find(draft => draft.projectId === projectId);
      if (!draft) throw new HttpError(404, '找不到此工程的个人草稿');
      projectId = (await register(draft.root)).id;
    }
    const activeProjectId = projectId || project.id;
    await writeAtomic(join(project.path, '.film/structure-workspace.json'), JSON.stringify({ version: 1, activeProjectId }));
    return { ...(await read(project)), activeProjectId };
  }
  async function edit(project, request) {
    await assertOwner(project);
    const state = await plans.status(project.path, request);
    const plan = isSavedStructurePlanUsable(state, request.planId) && state.taskKey === request.taskKey && ['shared', 'local'].includes(state.context?.visibility) && state.plans?.find(plan => plan.id === request.planId);
    if (!plan) throw new HttpError(409, '找不到此讲解段已保存的方案，请重新读取方案列表', { code: 'STRUCTURE_SELECTION_CHANGED' });
    const draft = await ensureStructureDraft(project.path, { parentProjectId: project.id, plan });
    return { project: await register(draft.root), meta: draft.meta };
  }
  async function overviewSummary(project) {
    await assertOwner(project);
    const fp = await planFingerprint(project);
    const cached = summaryCache.get(project.path);
    let planSummary;
    if (cached && cached.fp === fp) {
      planSummary = cached.value;
    } else {
      const { analysis } = await readAnalysis(project.path);
      const visibleProducts = (analysis.products ?? []).filter(p => !p.sharedLayoutHidden && !p.joinedInto);
      let productsWithoutFirstPlan = 0;
      let unusedCandidateOpenings = 0;
      const openingStatusCounts = {
        used: 0,
        unsubmitted: 0,
        submitted_pending: 0,
        request_failed: 0,
        model_empty: 0,
        rule_rejected: 0,
      };
      for (const product of visibleProducts) {
        const intervals = (analysis.intervals ?? [])
          .filter(i => i.productId === product.id && !i.sharedLayoutHidden && !i.joinedScopeIds?.length)
          .sort((a, b) => a.startMs - b.startMs);
        if (!intervals.length) {
          productsWithoutFirstPlan += 1;
          continue;
        }
        const req = intervals.length > 1
          ? { sourceId: intervals[0].sourceId, productId: product.id, intervalId: '__all__', includeAllIntervals: true }
          : { sourceId: intervals[0].sourceId, productId: product.id, intervalId: intervals[0].id };
        let state = null;
        try { state = await plans.status(project.path, req); } catch { state = null; }
        if (!(state?.plans?.length > 0)) productsWithoutFirstPlan += 1;
        for (const item of state?.coverage?.perOpening ?? []) {
          const st = item.status ?? (item.distinctCount > 0 ? 'used' : 'unsubmitted');
          if (Object.hasOwn(openingStatusCounts, st)) openingStatusCounts[st] += 1;
          if (st !== 'used') unusedCandidateOpenings += 1;
        }
      }
      planSummary = {
        productsTotal: visibleProducts.length,
        productsWithoutFirstPlan,
        unusedCandidateOpenings,
        openingStatusCounts,
      };
      summaryCache.set(project.path, { fp, value: planSummary });
    }
    let batchList = [];
    if (batches) {
      try { batchList = (await batches.list(project)).batches ?? []; } catch { batchList = []; }
    }
    const jobs = directExports?.list?.(project.id) ?? [];
    const exportStarted = batchList.length > 0 || jobs.length > 0;
    const unfinishedBatchFiles = batchList.flatMap(b => b.items ?? []).filter(i => i.status !== 'done' && i.status !== 'cancelled').length;
    const unfinishedDirectFiles = jobs.filter(j => j.status !== 'done' && j.status !== 'cancelled').length;
    return {
      ...planSummary,
      exportStarted,
      unfinishedExportFiles: unfinishedBatchFiles + unfinishedDirectFiles,
    };
  }
  async function route(req, res, project, rest, authorize = async () => {}) {
    if (rest === 'overview-summary' && req.method === 'GET') {
      json(res, 200, await withScopedLiveCacheRead(() => overviewSummary(project)));
      return true;
    }
    if (!rest.startsWith('structure-')) return false;
    const query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
    let body;
    if (batches && rest.startsWith('structure-exports')) {
      await assertOwner(project);
      const parts = rest.split('/');
      if (parts.length === 1 && req.method === 'GET') body = await batches.list(project);
      else if (parts.length === 1 && req.method === 'POST') body = await batches.create(project, await readJson(req));
      else if (parts.length === 3 && parts[2] === 'retry' && req.method === 'POST') body = await batches.retry(project, parts[1]);
      else if (parts.length === 3 && parts[2] === 'cancel' && req.method === 'POST') body = await batches.cancel(project, parts[1]);
      else if (parts.length === 3 && parts[2] === 'reveal' && req.method === 'POST') body = await batches.reveal(project, parts[1]);
      else return false;
    }
    else if (req.method === 'GET' && rest === 'structure-workspace') body = await read(project);
    else if (req.method === 'POST' && rest === 'structure-workspace/select') body = await select(project, (await readJson(req)).projectId);
    else if (req.method === 'POST' && rest === 'structure-drafts') body = await edit(project, await readJson(req));
    else if (req.method === 'GET' && rest === 'structure-plans') {
      await assertOwner(project);
      const state = await plans.status(project.path, query);
      const planIds = (state.plans ?? []).map(plan => plan.id);
      const { doc } = await history.read(project.path, { assetPath: state.plans?.[0]?.clips?.[0]?.assetPath, planIds });
      body = { ...state, exportHistory: summarizeExportHistory(doc, planIds) };
    }
    else if (req.method === 'GET' && rest === 'structure-export-history') {
      await assertOwner(project);
      const { doc, teamStatus } = await history.read(project.path);
      body = { history: summarizeExportHistory(doc), teamStatus };
    }
    else if (req.method === 'POST' && rest === 'structure-export-history/open-artifact') {
      await assertOwner(project);
      if (typeof history.resolveArtifactPath !== 'function') throw new HttpError(404, '当前环境不支持打开共享成片');
      const payload = await readJson(req);
      const mode = payload?.mode === 'reveal' ? 'reveal' : 'open';
      const file = await history.resolveArtifactPath(project.path, { planId: payload?.planId, recordId: payload?.recordId });
      if (mode === 'reveal') reveal(file);
      else openFile(file);
      body = { ok: true, mode, path: file };
    }
    else if (req.method === 'POST' && rest === 'structure-plans/generate') { await assertOwner(project); await authorize(); body = await plans.generate(project.path, await readJson(req)); }
    else if (req.method === 'POST' && rest === 'structure-plans/retry') { await assertOwner(project); await authorize(); body = await plans.retry(project.path, await readJson(req)); }
    else if (req.method === 'POST' && rest === 'structure-plans/recover') { await assertOwner(project); body = await plans.recover(project.path, await readJson(req)); }
    else if (req.method === 'POST' && rest === 'structure-plans/publish') { await assertOwner(project); await authorize(); body = await plans.publish(project.path, await readJson(req)); }
    else return false;
    json(res, 200, body); return true;
  }
  return { read, select, edit, overviewSummary, route };
}
