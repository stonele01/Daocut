import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sharedHash as hash } from './shared-analysis.mjs';
import { createSharedProductLayout } from './shared-product-layout.mjs';
import { productResultCandidates } from '../ui/src/lib/product-analysis.ts';

for (const separate of [false, true]) test(separate ? 'a pending personal cut reads a different shared cut as history' : 'an existing result reconnects to its named range in place', async t => {
  const base = resolve(import.meta.dirname, '../../../../.tmp/layout-reconcile-tests');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const film = join(root, '.film'), remote = join(root, 'remote');
  for (const folder of [remote, join(film, 'shared-analysis'), join(film, 'live-analysis')]) await mkdir(folder, { recursive: true });
  const json = (file, value) => writeFile(file, JSON.stringify(value));
  const source = { id: 's', assetPath: 'assets/video', durationMs: 100 };
  const product = { id: 'p', name: 'Product', sourceIds: ['s'] };
  const interval = { id: 'lecture', productId: 'p', sourceId: 's', startMs: 5, endMs: 90 };
  const history = { ...interval, id: 'saved', productId: 'recovered', origin: 'shared-historical', kind: 'historical-analysis', confirmed: true };
  if (separate) Object.assign(history, { startMs: 0, endMs: 100 });
  const snapshot = { action: 'analysis', taskKey: 'task', sourceIdentity: 'video', scope: { startMs: history.startMs, endMs: history.endMs }, payload: {} };
  const sha = hash(snapshot);
  const file = join(film, 'product-analysis.json'), status = join(film, `shared-layout-${hash('s')}.json`);
  const candidate = { id: 'phrase', intervalId: history.id, productId: history.productId, sourceId: 's', startMs: 10, endMs: 20, text: 'saved', tags: [], origin: 'ai-text', version: 1 };
  const local = { version: 1, sources: [source], products: [product, { ...product, id: 'recovered', name: 'Recovered' }], intervals: [interval], scopes: [history], candidates: [candidate] };
  await json(file, local);
  await json(join(film, 'live-analysis', hash('s') + '.json'), { analyses: { saved: { sharedRef: { sha256: sha } } } });
  const record = { sourceId: 's', status: 'complete', descriptor: { taskKey: 'task', sourceIdentity: 'video' }, result: { sha256: sha }, snapshot };
  if (!separate) record.descriptor.localScope = { intervalId: interval.id, productId: product.id };
  const remoteRange = { ...interval, sourceId: 'public-source', startMs: history.startMs, endMs: history.endMs, id: separate ? 'whole' : interval.id };
  const layout = { version: 1, sources: [{ ...source, id: 'public-source', assetPath: 'assets/shared-video' }], products: [{ ...product, sourceIds: ['public-source'] }], intervals: [remoteRange], scopes: [], unassigned: [], candidates: [] };
  const payload = { layout, links: { [remoteRange.id]: sha } };
  // A cloned project on a second computer can have the same absolute path.
  const head = { version: 1, sourceIdentity: 'video', author: separate ? hash([resolve(root), 's']) : 'other', revision: hash(payload), ...payload };
  const receipt = separate ? { pending: true } : { revision: hash({ layout, links: {} }), pending: false };
  await json(status, receipt);
  const headFile = join(remote, 'current.json');
  await json(headFile, head);
  const sync = createSharedProductLayout({ shared: { layoutLocation: async () => ({ sourceIdentity: 'video', directory: remote }) } }).sync;
  await assert.rejects(sync(root, 's'), /尚未完整共享/);
  assert.deepEqual(JSON.parse(await readFile(file)), local);
  await json(join(film, 'shared-analysis', sha + '.json'), record);
  const { analysis } = await sync(root, 's');
  assert.deepEqual(analysis.intervals, [separate ? interval : { ...interval, savedResultScopeId: history.id }]);
  assert.deepEqual(analysis.candidates, local.candidates);
  assert.deepEqual(analysis.scopes, local.scopes);
  assert.equal(analysis.sharedLayouts.s.keepLocalRanges, true, 'private scopes stay local even when the active range is identical');
  assert.deepEqual(productResultCandidates(analysis, 'p').map(c => c.id), separate ? [] : ['phrase']);
  assert.deepEqual((await sync(root, 's')).analysis, analysis);
  assert.equal(JSON.parse(await readFile(status)).pending, false);
  assert.deepEqual((await sync(root, 's', { publish: true })).analysis, analysis);
  assert.deepEqual(JSON.parse(await readFile(headFile)), head);

  if (!separate) {
    const newer = { ...snapshot, payload: { originalRunId: 'newer' } };
    const newSha = hash(newer), newScope = { ...history, id: 'new-result' };
    const withHistory = structuredClone(analysis);
    withHistory.scopes.push(newScope);
    withHistory.candidates.push({ ...candidate, id: 'new-phrase', intervalId: newScope.id });
    await json(file, withHistory);
    await json(join(film, 'shared-analysis', newSha + '.json'), { ...record, snapshot: newer, result: { sha256: newSha } });
    await json(join(film, 'live-analysis', hash('s') + '.json'), { analyses: {
      saved: { sharedRef: { sha256: sha } }, 'new-result': { sharedRef: { sha256: newSha } },
    } });
    const updated = { layout, links: { [remoteRange.id]: newSha } };
    await json(headFile, { ...head, ...updated, revision: hash(updated) });
    const refreshed = (await sync(root, 's')).analysis;
    assert.deepEqual(refreshed.candidates, withHistory.candidates);
    assert.deepEqual(refreshed.intervals, [{ ...interval, savedResultScopeId: newScope.id }]);
    assert.deepEqual(productResultCandidates(refreshed, 'p').map(c => c.id), ['new-phrase']);
  }
});
