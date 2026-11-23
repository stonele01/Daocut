/** Share confirmed product topology separately from immutable AI results.
 * Recovery scopes and candidate IDs stay intact for existing private drafts. */
import { mkdir, readFile, rmdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sharedHash } from './shared-analysis.mjs';
import { readProductAnalysis, updateProductAnalysis, validateProductAnalysis } from './product-analysis.mjs';
import { writeAtomic } from './atomic.mjs';
import { HttpError } from './http.mjs';
import { associateOriginalAnalyses, readOriginalAnalysisReceipts } from './shared-original-associations.mjs';

const read = async path => { try { return JSON.parse(await readFile(path, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const ranges = a => [...a.intervals, ...(a.scopes ?? [])];
const failure = message => new HttpError(409, `商品关联同步：${message}；已有结果保留，没有重新分析`);
const identity = (root, sourceId) => sharedHash([resolve(root), sourceId]);
const clean = item => Object.fromEntries(Object.entries(item).filter(([key]) => !['sharedLayoutHidden', 'sharedOriginalId', 'savedResultScopeId', 'originalScopeId'].includes(key)));

export async function exportProductLayout(root, sourceId, analysis) {
  const source = analysis.sources.find(s => s.id === sourceId);
  const live = await read(join(root, '.film/live-analysis', `${sharedHash(sourceId)}.json`));
  const records = await readOriginalAnalysisReceipts(root, sourceId);
  const selected = ranges(analysis).filter(r => r.sourceId === sourceId && !r.sharedLayoutHidden && !r.originalScopeId);
  const ids = new Map([...analysis.products, ...selected].map(r => [r.id, r.sharedOriginalId ?? r.id]));
  const aliasesOnly = new Set(analysis.products.filter(p => ranges(analysis).some(r => r.productId === p.id && r.originalScopeId) && !selected.some(r => r.productId === p.id)).map(p => p.id));
  const products = analysis.products.filter(p => p.sourceIds.includes(sourceId) && !p.sharedLayoutHidden && !aliasesOnly.has(p.id)).map(p => ({ ...clean(p), id: ids.get(p.id), sourceIds: ['public-source'], ...(p.joinedInto ? { joinedInto: ids.get(p.joinedInto) } : {}) }));
  const links = {};
  for (const range of selected) {
    const actual = range.savedResultScopeId && !live?.analyses?.[range.id] ? ranges(analysis).find(r => r.id === range.savedResultScopeId) : range;
    const saved = live?.analyses?.[actual?.id];
    const selectedRef = saved?.sharedRef?.sha256 ?? saved?.historicalRef?.sha256;
    const runRefs = records.filter(r => r.snapshot.payload?.originalRunId && r.snapshot.payload.originalRunId === saved?.currentRunId);
    const refs = selectedRef ? records.filter(r => r.result.sha256 === selectedRef) : runRefs.length ? runRefs
      : records.filter(r => r.descriptor?.localScope?.intervalId === actual?.id);
    const exact = [...new Set(refs.filter(r => r.snapshot.scope?.startMs === range.startMs && r.snapshot.scope?.endMs === range.endMs).map(r => r.result.sha256))];
    if (exact.length === 1) links[ids.get(range.id)] = exact[0];
    else if (analysis.candidates.some(c => c.intervalId === actual?.id)) throw failure(`范围 ${range.id} 的原始结果尚未完整共享`);
  }
  const convert = r => ({ ...clean(r), id: ids.get(r.id), productId: ids.get(r.productId), sourceId: 'public-source', ...(r.joinedScopeIds ? { joinedScopeIds: r.joinedScopeIds.map(id => ids.get(id)) } : {}) });
  const layout = { version: 1, sources: [{ ...source, id: 'public-source', assetPath: 'assets/shared-video' }], products,
    intervals: analysis.intervals.filter(r => selected.includes(r)).map(convert), scopes: (analysis.scopes ?? []).filter(r => selected.includes(r)).map(convert),
    unassigned: (analysis.unassigned ?? []).filter(r => r.sourceId === sourceId).map(r => ({ ...clean(r), id: r.sharedOriginalId ?? r.id, sourceId: 'public-source' })), candidates: [] };
  validateProductAnalysis(layout);
  return { layout, links };
}

function resultTargets(analysis, sourceId, document, live) {
  const all = ranges(analysis);
  const target = new Map();
  for (const [id, sha] of Object.entries(document.links)) {
    const original = ranges(document.layout).find(r => r.id === id);
    const matched = all.filter(r => {
      const result = live?.analyses?.[r.id];
      return original && r.sourceId === sourceId && r.startMs === original.startMs && r.endMs === original.endMs
        && typeof sha === 'string' && (result?.sharedRef?.sha256 ?? result?.historicalRef?.sha256) === sha;
    });
    const matches = matched.filter(r => !r.originalScopeId || !matched.some(o => o.id === r.originalScopeId));
    if (matches.length !== 1) throw failure(`原分析 ${id} 尚未完整读取`);
    target.set(id, matches[0].id);
  }
  return target;
}

export function applyProductLayout(analysis, sourceId, document, live, { keepLocal = false } = {}) {
  validateProductAnalysis(document.layout);
  const next = structuredClone(analysis);
  const prefix = id => `layout-${sharedHash([sourceId, document.revision, id])}`;
  const all = ranges(next);
  const target = resultTargets(next, sourceId, document, live);
  if (keepLocal) {
    const followed = {};
    const previouslyFollowed = analysis.sharedLayouts?.[sourceId]?.followed ?? {};
    const localRanges = all.filter(r => r.sourceId === sourceId && !r.sharedLayoutHidden && !r.originalScopeId);
    for (const display of localRanges) {
      const id = display.sharedOriginalId ?? display.id;
      const saved = target.get(id);
      const wasFollowed = Boolean(display.savedResultScopeId && display.savedResultScopeId === previouslyFollowed[display.id]);
      if (display.savedResultScopeId && !wasFollowed) continue;
      if (!saved || saved === display.id || live?.analyses?.[display.id] || next.candidates.some(c => c.intervalId === display.id)) {
        if (wasFollowed) delete display.savedResultScopeId;
        continue;
      }
      const incoming = ranges(document.layout).find(r => r.id === id);
      const product = next.products.find(p => p.id === display.productId);
      if (incoming && product && incoming.productId === (product.sharedOriginalId ?? product.id)
        && incoming.startMs === display.startMs && incoming.endMs === display.endMs) {
        display.savedResultScopeId = saved;
        followed[display.id] = saved;
      } else if (wasFollowed) {
        delete display.savedResultScopeId;
      }
    }
    // A separate personal cut can read shared results, but cannot replace the team's default on refresh/save.
    next.sharedLayouts = { ...next.sharedLayouts, [sourceId]: { revision: document.revision, followed } };
    return next;
  }
  // Retain every old scope and its owner; private drafts continue referencing them.
  // Keep earlier display IDs too: a private composed draft can reference a
  // joined display range even when that range has no candidates of its own.
  next.scopes ??= [];
  const retained = next.intervals.filter(r => r.sourceId === sourceId);
  next.intervals = next.intervals.filter(r => r.sourceId !== sourceId);
  for (const r of retained) {
    next.scopes.push({ ...r, kind: 'historical-analysis', confirmed: true,
      ...(r.joinedScopeIds?.length ? { origin: 'shared-composition', analysisRevision: r.analysisRevision ?? sharedHash(r.joinedScopeIds.map(id => {
        const part = all.find(p => p.id === id);
        return live?.analyses?.[part?.savedResultScopeId ?? id]?.sharedRef?.sha256;
      })) } : {}), sharedLayoutHidden: true });
  }
  for (const p of next.products) if (p.sourceIds.length === 1 && p.sourceIds[0] === sourceId) p.sharedLayoutHidden = true;
  for (const r of next.scopes) if (r.sourceId === sourceId) r.sharedLayoutHidden = true;
  const convert = r => ({ ...r, id: prefix(r.id), sharedOriginalId: r.id, productId: prefix(r.productId), sourceId,
    ...(r.joinedScopeIds ? { joinedScopeIds: r.joinedScopeIds.map(prefix) } : {}), ...(target.has(r.id) ? { savedResultScopeId: target.get(r.id) } : {}) });
  const incoming = document.layout;
  const incomingProducts = new Set(incoming.products.map(p => prefix(p.id)));
  const incomingRanges = new Set(ranges(incoming).map(r => prefix(r.id)));
  // Returning to a previously published layout reuses its stable references.
  next.products = next.products.filter(p => !incomingProducts.has(p.id));
  next.scopes = next.scopes.filter(r => !incomingRanges.has(r.id));
  next.products.push(...incoming.products.map(p => ({ ...p, id: prefix(p.id), sharedOriginalId: p.id, sourceIds: [sourceId], ...(p.joinedInto ? { joinedInto: prefix(p.joinedInto) } : {}) })));
  next.intervals.push(...incoming.intervals.map(convert));
  next.scopes.push(...(incoming.scopes ?? []).map(convert));
  // Bind joined entries to the existing composition, identified by ordered result hashes.
  for (const r of ranges(next).filter(r => !r.sharedLayoutHidden && r.sharedOriginalId && r.joinedScopeIds?.length)) {
    if (r.savedResultScopeId) continue;
    const parts = r.joinedScopeIds.map(id => ranges(next).find(p => p.id === id)?.savedResultScopeId);
    const matches = all.filter(p => p.sourceId === sourceId && p.joinedScopeIds?.length === 2 && p.joinedScopeIds.every((id, i) => id === parts[i]));
    if (matches.length === 1) r.savedResultScopeId = matches[0].id;
  }
  next.unassigned = [...(next.unassigned ?? []).filter(r => r.sourceId !== sourceId), ...(incoming.unassigned ?? []).map(r => ({ ...r, id: prefix(r.id), sharedOriginalId: r.id, sourceId }))];
  next.sharedLayouts = { ...next.sharedLayouts, [sourceId]: { revision: document.revision, productIds: incoming.products.map(p => prefix(p.id)), rangeIds: ranges(incoming).map(r => prefix(r.id)) } };
  validateProductAnalysis(next);
  return next;
}

export function createSharedProductLayout({ shared, probeSource } = {}) {
  const active = new Map();
  async function operation(root, sourceId, { publish, receipt }) {
    let { analysis } = await readProductAnalysis(root);
    const source = analysis.sources.find(s => s.id === sourceId);
    const journal = await read(join(root, '.film/live-analysis', `${sharedHash(sourceId)}.json`));
    const records = await readOriginalAnalysisReceipts(root, sourceId);
    const associated = associateOriginalAnalyses(analysis, sourceId, journal, records);
    if (sharedHash(associated) !== sharedHash(analysis)) {
      const saved = await updateProductAnalysis(root, current => {
        if (sharedHash(current) !== sharedHash(analysis)) throw failure('读取期间工程已修改');
        return associated;
      }, probeSource, { preserveHistory: true });
      analysis = saved.analysis;
    }
    if (!source || !shared?.layoutLocation) return { analysis };
    const location = await shared.layoutLocation(root, source);
    if (!location) return { analysis };
    const file = join(location.directory, 'current.json'), current = await read(file);
    if (current && (current.version !== 1 || current.sourceIdentity !== location.sourceIdentity || current.revision !== sharedHash({ layout: current.layout, links: current.links }))) throw failure('共享关联校验失败');
    const base = analysis.sharedLayouts?.[sourceId];
    const localRevision = base?.revision ?? receipt?.revision;
    if (current && base?.keepLocalRanges && base.revision === current.revision) return { analysis, revision: current.revision };
    if (publish && (!current || localRevision === current.revision)) {
      if (!analysis.products.some(p => p.sourceIds.includes(sourceId))) return { analysis };
      const payload = await exportProductLayout(root, sourceId, analysis), revision = sharedHash(payload);
      if (revision === current?.revision) return { analysis, revision };
      await mkdir(location.directory, { recursive: true });
      const lock = join(location.directory, 'write-lock');
      try { await mkdir(lock); } catch (e) { if (e.code === 'EEXIST') throw failure('另一台正在保存关联，请稍后补存'); throw e; }
      try {
        if (sharedHash((await readProductAnalysis(root)).analysis) !== sharedHash(analysis)) throw failure('保存期间本机工程发生变化');
        if ((await read(file))?.revision !== current?.revision) throw failure('共享关联在保存期间已更新');
        const document = { version: 1, sourceIdentity: location.sourceIdentity, author: identity(root, sourceId), revision, ...payload };
        await writeAtomic(join(location.directory, `${revision}.json`), JSON.stringify(document));
        await writeAtomic(file, JSON.stringify(document));
      } finally { await rmdir(lock); }
      if (analysis.sharedLayouts?.[sourceId]) {
        const saved = await updateProductAnalysis(root, a => {
          if (sharedHash(a) !== sharedHash(analysis)) throw failure('保存期间本机工程发生变化');
          a.sharedLayouts[sourceId].revision = revision;
          return a;
        }, probeSource, { preserveHistory: true });
        return { ...saved, revision };
      }
      return { analysis, revision };
    }
    if (!current || localRevision === current.revision) return { analysis, revision: current?.revision };
    const live = journal ?? { analyses: {} };
    // Original publishers have local-scope receipts rather than imported live refs.
    const own = await exportProductLayout(root, sourceId, analysis);
    const hasLocalResults = analysis.intervals.some(r => {
      const entry = journal?.analyses?.[r.id];
      return r.sourceId === sourceId && entry?.attemptId && !entry.sharedRef && !entry.historicalRef
        && analysis.candidates.some(c => c.intervalId === r.id);
    });
    if (!base && current.author === identity(root, sourceId) && sharedHash(own) === current.revision) return { analysis, revision: current.revision };
    const keepLocal = Boolean(base?.keepLocalRanges || publish || (localRevision ? sharedHash(own) !== localRevision
      : hasLocalResults || analysis.manualEdits?.some(edit => edit.action === 'manual-save' && edit.sourceIds.includes(sourceId))));
    if (keepLocal) {
      for (const [id, sha] of Object.entries(current.links)) {
        const range = ranges(current.layout).find(r => r.id === id);
        if (!records.some(r => r.result.sha256 === sha && r.snapshot.scope?.startMs === range?.startMs
          && r.snapshot.scope?.endMs === range?.endMs)) throw failure(`原分析 ${id} 尚未完整读取`);
      }
    }
    for (const r of ranges(analysis).filter(r => r.sourceId === sourceId)) {
      const sha = own.links[r.sharedOriginalId ?? r.id];
      const entry = live.analyses?.[r.id];
      if (sha && !r.savedResultScopeId && !entry?.sharedRef && !entry?.historicalRef
        && (entry?.status === 'complete' || analysis.candidates.some(c => c.intervalId === r.id))) {
        live.analyses ??= {}; live.analyses[r.id] = { ...live.analyses[r.id], sharedRef: { sha256: sha } };
      }
    }
    const saved = await updateProductAnalysis(root, async a => {
      if (sharedHash(a) !== sharedHash(analysis)) throw failure('读取期间工程已修改');
      const next = applyProductLayout(a, sourceId, current, live, { keepLocal });
      if (keepLocal) next.sharedLayouts[sourceId].keepLocalRanges = sharedHash(await exportProductLayout(root, sourceId, next)) !== current.revision;
      if ((await read(file))?.revision !== current.revision) throw failure('读取期间共享关联已更新');
      return next;
    }, probeSource, { preserveHistory: true });
    return { ...saved, revision: current.revision };
  }
  function sync(root, sourceId, options) {
    const key = `${root}\0${sourceId}`, previous = active.get(key) ?? Promise.resolve();
    const statusFile = join(root, '.film', `shared-layout-${sharedHash(sourceId)}.json`);
    const work = previous.catch(() => {}).then(async () => {
      const pending = await read(statusFile), publish = options?.publish || pending?.pending === true;
      try {
        const result = await operation(root, sourceId, { publish, receipt: pending });
        if (result.revision && (pending?.revision !== result.revision || pending.pending)) {
          await writeAtomic(statusFile, JSON.stringify({ pending: false, revision: result.revision }));
        }
        return result;
      } catch (error) {
        if (publish) await writeAtomic(statusFile, JSON.stringify({ ...pending, pending: true, error: error.message }));
        throw error;
      }
    }).finally(() => { if (active.get(key) === work) active.delete(key); });
    active.set(key, work); return work;
  }
  async function preferredResults(root, sourceId) {
    const { analysis } = await readProductAnalysis(root), source = analysis.sources.find(s => s.id === sourceId);
    if (!source || !shared?.layoutLocation) return new Set();
    const location = await shared.layoutLocation(root, source);
    if (!location) return new Set();
    const current = await read(join(location.directory, 'current.json'));
    if (!current) return new Set();
    if (current.version !== 1 || current.sourceIdentity !== location.sourceIdentity || current.revision !== sharedHash({ layout: current.layout, links: current.links })) throw failure('共享关联校验失败');
    return new Set(Object.values(current.links));
  }
  return { sync, preferredResults };
}
