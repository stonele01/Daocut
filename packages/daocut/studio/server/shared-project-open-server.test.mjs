import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { startStudio } from './server.mjs';
import { createSharedAnalysis, sharedHash } from './shared-analysis.mjs';
import { AI_STRUCTURE_VERSION } from './ai-structure.mjs';
import { readProductAnalysis, updateProductAnalysis } from './product-analysis.mjs';
import { createSharedAnalysis as createLedger } from '../../../../apps/company-service/src/shared-analysis.mjs';
import { readExistingTranscriptArtifact } from './existing-transcript-artifact.mjs';
import { transcriptionLocation } from './product-transcription.mjs';
import { readTranscriptReview } from './transcript-review.mjs';
import { readFilmFile } from '../../src/film-doc.mjs';

test('creation API opens original ASR, AI products and all 40 historical candidates without models or shared writes', async t => {
  const base = resolve(import.meta.dirname, '../../../../.tmp/shared-open-20261106'); await mkdir(base, { recursive: true });
  const scratch = await mkdtemp(join(base, 'server-')); t.after(() => rm(scratch, { recursive: true, force: true }));
  const keys = ['DAOCUT_STUDIO_HOME', 'DAOCUT_LIBRARY'], old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  process.env.DAOCUT_STUDIO_HOME = join(scratch, 'home'); process.env.DAOCUT_LIBRARY = join(scratch, 'projects');
  t.after(() => { for (const key of keys) old[key] === undefined ? delete process.env[key] : process.env[key] = old[key]; });
  const assetPath = 'assets/live.mp4', durationMs = 1404879, libraryId = 'shared-open-integration';
  const sourceRoot = join(scratch, 'source'), donor = join(scratch, 'donor');
  for (const root of [sourceRoot, join(donor, 'assets')]) await mkdir(root, { recursive: true });
  await writeFile(join(sourceRoot, 'live.mp4'), 'same isolated source'); await writeFile(join(donor, assetPath), 'same isolated source');
  const source = { id: 'original', assetPath, durationMs }, tasks = new Map(), ops = []; let serial = 0, requests = 0;
  const coordinate = async (op, body) => {
    ops.push(op); const task = tasks.get(body.taskKey);
    if (op === 'catalog') return { results: [...tasks.values()].filter(v => v.status === 'complete' && v.catalog.sourceIdentity === body.sourceIdentity), coordinationId: 'isolated' };
    if (op === 'status') return { task: task ?? null, coordinationId: 'isolated' };
    if (op === 'claim') { if (task) return { acquired: false, task }; const value = { taskKey: body.taskKey, inputHash: body.inputHash, catalog: body.catalog, attemptId: `a${++serial}`, status: 'claimed' }; tasks.set(body.taskKey, value); return { acquired: true, task: value, coordinationId: 'isolated' }; }
    assert.equal(task.attemptId, body.attemptId);
    if (op === 'submitted') { task.status = 'submitted'; return { task, sendAllowed: true }; }
    if (op === 'complete') { task.status = 'complete'; task.result = body.result; return { task }; }
    throw Error(`Unexpected ${op}`);
  };
  const sharedOptions = { coordinate, settings: () => ({ enabled: true, resultRoots: [{ libraryId, root: join(scratch, 'results') }] }), readManifest: async () => ({ items: { [assetPath]: { libraryId, relativePath: 'live.mp4' } } }) };
  const store = createSharedAnalysis(sharedOptions);
  const raw = await transcriptionLocation(donor, source); await mkdir(raw.dir, { recursive: true });
  const segments = [
    { id: 'a', startMs: 0, endMs: 700500, coreStartMs: 0, coreEndMs: 700000, cues: [{ text: '前文', startMs: 120, endMs: 1000 }, { text: '接缝第一种', startMs: 699800, endMs: 700300 }] },
    { id: 'b', startMs: 699500, endMs: durationMs, coreStartMs: 700000, coreEndMs: durationMs, cues: [{ text: '接缝另一种', startMs: 300, endMs: 800 }, { text: '后文', startMs: 2000, endMs: 3000 }] },
  ].map(s => ({ ...s, status: 'complete', words: [] }));
  await writeFile(raw.path, JSON.stringify({ version: 1, status: 'complete', sourceId: source.id, assetPath, durationMs, fingerprint: raw.fingerprint, cues: [{ text: '原话', startMs: 120, endMs: 1000 }], words: [], segmented: true }));
  await writeFile(raw.path + '.segments.json', JSON.stringify({ version: 1, sourceId: source.id, durationMs, identity: 'original', segments }));
  const asr = await readExistingTranscriptArtifact(donor, source);
  const proposal = { version: 1, sourceId: source.id, products: [{ id: 'shampoo', name: '洗发水', sourceIds: [source.id] }, { id: 'other', name: '另一商品', sourceIds: [source.id] }], intervals: [{ id: 'i1', productId: 'shampoo', sourceId: source.id, startMs: 107450, endMs: 466400 }, { id: 'i2', productId: 'other', sourceId: source.id, startMs: 466400, endMs: durationMs }], unassigned: [] };
  const candidates = Array.from({ length: 40 }, (_, i) => ({ startMs: i < 8 ? 120 + i * 13000 : 107450 + (i - 8) * 10000, endMs: (i < 8 ? 120 + i * 13000 : 107450 + (i - 8) * 10000) + 700, text: `原始话术${i}`, tags: ['卖点'], cueRange: [i, i] }));
  for (const artifact of [
    { action: 'transcription', count: 4, payload: asr.payload },
    { action: 'discovery', count: 2, payload: { version: 1, kind: 'historical-ai-discovery', proposal } },
    { action: 'analysis', count: 40, scope: { startMs: 120, endMs: 466400 }, payload: { version: 1, kind: 'historical-ai-structure', scope: { startMs: 120, endMs: 466400 }, candidates } },
  ]) { const descriptor = await store.prepareExisting(donor, source, artifact), claim = await store.acquire(descriptor); await store.complete(donor, descriptor, claim.attemptId, artifact.payload); }
  const resultFiles = [...tasks.values()].map(v => join(scratch, 'results', v.result.path));
  const sharedBefore = await Promise.all(resultFiles.map(async file => ({ file, bytes: await readFile(file, 'utf8'), mtime: (await stat(file)).mtimeMs })));
  ops.length = 0;
  const forbidden = async () => { requests++; throw Error('MODEL FORBIDDEN'); }, probeSource = async () => ({ duration: durationMs / 1000 });
  const studio = await startStudio({ port: 0, openBrowser() {}, sharedAnalysis: sharedOptions, liveAnalysis: { probeSource, modelClient: forbidden, transcriber: forbidden }, productDiscovery: { probeSource, modelClient: forbidden } });
  t.after(() => studio.close());
  const api = async (path, method = 'GET', body) => { const response = await fetch(`${studio.origin}/api/${path}`, { method, headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value)); return value; };
  await api('shared-media/libraries', 'POST', { id: libraryId, name: 'isolated', root: sourceRoot });
  const input = { libraryId, videoPath: 'live.mp4', requestId: `open-${Date.now()}` };
  const [created, duplicate] = await Promise.all([api('shared-media/projects', 'POST', input), api('shared-media/projects', 'POST', input)]);
  assert.equal(created.project.id, duplicate.project.id); assert.equal(created.sharedRead.imported.analysis, 40); assert.equal(created.sharedRead.imported.discovery, 2); assert.equal(created.sharedRead.imported.transcription, 4);
  const project = created.project, data = (await api(`projects/${project.id}/product-analysis`)).analysis, localSource = data.sources[0];
  assert.equal(localSource.durationMs, durationMs); assert.equal(data.intervals.length, 2); assert.equal(data.intervals[0].startMs, 107450);
  assert.equal(data.candidates.length, 40); assert.equal(data.candidates.filter(c => c.startMs < 107450).length, 8);
  assert.equal(data.scopes.length, 1); assert.deepEqual([data.scopes[0].startMs, data.scopes[0].endMs], [120, 466400]);
  assert.equal(data.products.find(p => p.id === data.scopes[0].productId).name, '已有话术（商品待核对）');
  const review = await readTranscriptReview(project.path, localSource.id);
  assert.equal(review.pendingCount, 0);
  assert.equal(review.seams.length, 1);
  assert.equal(review.seams[0].status, 'automatic');
  assert.deepEqual(review.seams[0].left.map(c => c.text), ['接缝第一种']);
  assert.deepEqual(review.seams[0].right.map(c => c.text), ['接缝另一种']);
  const live = await api(`projects/${project.id}/live-analysis?sourceId=${localSource.id}&intervalId=${data.scopes[0].id}&productId=${data.scopes[0].productId}`);
  assert.equal(live.analysis.historicalEditable, true); assert.equal(live.analysis.stale, true);
  assert.deepEqual(readFilmFile(await readFile(join(project.path, 'film.html'), 'utf8')).doc.tracks, []);
  const stateBefore = await readFile(join(project.path, '.film/product-analysis.json'), 'utf8');
  assert.deepEqual((await api(`projects/${project.id}/product-workflow/shared-open`)).sharedRead, created.sharedRead);
  await api(`projects/${project.id}/product-analysis`); await api('shared-media/projects', 'POST', input);
  assert.equal(await readFile(join(project.path, '.film/product-analysis.json'), 'utf8'), stateBefore);
  for (const before of sharedBefore) { assert.equal(await readFile(before.file, 'utf8'), before.bytes); assert.equal((await stat(before.file)).mtimeMs, before.mtime); }
  assert.ok(ops.every(op => op === 'catalog'), JSON.stringify(ops)); assert.equal(requests, 0);
});

for (const fullBase of [false, true]) test(`scoped company cache accepts ${fullBase ? 'plan-only' : 'additional-product'} expansion and preserves local edits`, async t => {
  const base = resolve(import.meta.dirname, '../../../../.tmp/shared-open-20261106'); await mkdir(base, { recursive: true });
  const scratch = await mkdtemp(join(base, 'scoped-server-')); t.after(() => rm(scratch, { recursive: true, force: true }));
  for (const [key, subdir] of [['DAOCUT_STUDIO_HOME', 'home'], ['DAOCUT_LIBRARY', 'projects']]) {
    const previous = process.env[key]; process.env[key] = join(scratch, subdir);
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const Database = createRequire(new URL('../../../../apps/company-service/package.json', import.meta.url))('better-sqlite3');
  const db = new Database(':memory:'); t.after(() => db.close());
  db.exec("CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES('publisher'),('viewer')");
  const ledger = createLedger(db), coordinationId = '1'.repeat(64), ops = [];
  let actor = 'viewer', authorize = false, requests = 0;
  const coordinate = async (op, { expectedCoordinatorId, ...body }) => {
    if (expectedCoordinatorId) assert.equal(expectedCoordinatorId, coordinationId);
    ops.push(op);
    return { ...ledger[op](actor, body), coordinationId };
  };
  const folder = join(scratch, 'live'); await mkdir(folder); await writeFile(join(folder, 'input.mp4'), 'synthetic source');
  const probeSource = async () => ({ duration: 30 });
  const forbidden = async () => { requests++; throw Error('Unexpected provider call'); };
  const studio = await startStudio({ port: 0, openBrowser() {}, sharedAnalysis: { coordinate },
    authorizeTask: async () => { if (!authorize) throw Error('Company sign-in required'); },
    liveAnalysis: { probeSource, transcriber: forbidden, modelClient: forbidden }, productDiscovery: { probeSource, modelClient: forbidden } });
  t.after(() => studio.close());
  const api = async (path, method = 'GET', body, code = 200) => {
    const response = await fetch(`${studio.origin}/api/${path}`, { method, headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json(); assert.equal(response.status, code, JSON.stringify(value)); return value;
  };
  await api('shared-media/live-folder', 'POST', { folder, initialize: true });
  const open = (requestId, more) => api('shared-media/live-project', 'POST', { folder, videoPath: 'input.mp4', requestId: `${requestId}-${fullBase ? 'plans' : 'products'}`, ...more });
  const before = await open('scope-empty');
  assert.equal(before.sharedRead.status, 'empty');
  const productUrl = id => `projects/${id}`;
  await api(`${productUrl(before.project.id)}/product-workflow/publish-scoped-live-cache`, 'POST', {}, 403);
  authorize = true;
  await api(`${productUrl(before.project.id)}/product-workflow/publish-scoped-live-cache`, 'POST', {}, 400);
  actor = 'publisher';
  const donor = await open('scope-donor', { createNew: true });
  const { analysis: original } = await readProductAnalysis(donor.project.path);
  const source = original.sources[0], productId = 'p-original', laterId = 'p-later';
  const products = [{ id: productId, name: '缓存商品', sourceIds: [source.id] }, { id: laterId, name: '补交商品', sourceIds: [source.id] }];
  const intervals = [{ id: 'i-original-1', sourceId: source.id, productId, startMs: 1000, endMs: 10000 }, { id: 'i-original-2', sourceId: source.id, productId, startMs: 15000, endMs: 25000 },
    { id: 'i-later', sourceId: source.id, productId: laterId, startMs: 25000, endMs: 30000 }];
  const candidates = intervals.map((interval, index) => ({ sourceId: source.id, productId: interval.productId, intervalId: interval.id, id: `candidate-${index}`, origin: 'ai-text',
    runId: `run-${index}`, version: 'text-structure-v2', startMs: interval.startMs, endMs: [5000, 20000, 29000][index],
    text: ['第一刀真实台词', '第二刀真实台词', '补交商品真实台词'][index], tags: [index === 1 ? '卖点' : '钩子'], cueRange: [index, index] }));
  await updateProductAnalysis(donor.project.path, current => ({ ...current, products, intervals, candidates, discoveryApplied: [{ sourceId: source.id, runId: 'split' }] }), probeSource, { preserveHistory: true });
  const scope = { sourceId: source.id, productId, intervalId: '__all__', startMs: 1000, endMs: 25000 };
  const clips = candidates.map(({ id, ...candidate }, index) => ({ ...candidate, assetPath: source.assetPath, candidateId: id, roles: [index === 1 ? 'core' : 'hook'], coreIds: [] }));
  const plan = { id: 'synthetic-v12', version: AI_STRUCTURE_VERSION, scope, durationMs: 9000, sourceDurationMs: 9000, speed: 1, durationVariant: 'short',
    clips: clips.slice(0, 2), priceReview: [], coreIds: [], coreLabels: {} };
  const singleLecture = { ...plan, id: 'one-lecture-v12', scope: { ...scope, intervalId: intervals[0].id, endMs: intervals[0].endMs },
    durationMs: 4000, sourceDurationMs: 4000, clips: plan.clips.slice(0, 1) };
  const selectedPlans = [plan, singleLecture];
  const expansionPlan = { ...singleLecture, id: 'expansion-v12', scope: { sourceId: source.id, productId: laterId, intervalId: intervals[2].id, startMs: intervals[2].startMs, endMs: intervals[2].endMs }, clips: [clips[2]] };
  const originalPlans = [...selectedPlans, expansionPlan].map(saved => ({ ...saved, scope: { ...saved.scope, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' },
    clips: saved.clips.map(clip => ({ ...clip, candidateId: `cue-${sharedHash([clip.cueRange, clip.startMs, clip.endMs, clip.text]).slice(0, 24)}` })) }));
  const journalKey = 'a'.repeat(64);
  for (const [dir, key, value] of [
    ['product-discovery', sharedHash(JSON.stringify(source.id)), { sourceId: source.id, runs: [{ id: 'split', status: 'complete', proposal: { sourceId: source.id, products, intervals } }] }],
    ['live-analysis', sharedHash(source.id), { analyses: Object.fromEntries(candidates.map(row => [row.intervalId, { status: 'complete', currentRunId: row.runId }])),
      attempts: Object.fromEntries(candidates.map(({ runId, ...row }) => [runId, { id: runId, status: 'complete', windows: [{ status: 'complete', output: { candidates: [row], issues: [] } }] }])) }],
    ['ai-structure-plans', journalKey, { key: journalKey, sourceId: source.id, version: AI_STRUCTURE_VERSION, rounds: [{ status: 'complete', receipt: { httpStatus: 200 }, result: { plans: originalPlans } }] }],
  ]) {
    const path = join(donor.project.path, '.film', dir); await mkdir(path, { recursive: true });
    await writeFile(join(path, `${key}.json`), JSON.stringify(value));
  }
  const publish = ({ expansion = false, full = fullBase, laterPlans = expansion || !fullBase ? [expansionPlan] : [], basePlans = selectedPlans, code = 200 } = {}) => api(`${productUrl(donor.project.id)}/product-workflow/publish-scoped-live-cache`, 'POST', {
    sourceId: source.id, productIds: full ? [productId, laterId] : [productId], results: [{ productId, plans: basePlans }, ...(full ? [{ productId: laterId, plans: laterPlans }] : [])], confirmed: true, expansion,
  }, code);
  const [published, duplicate] = await Promise.all([publish(), publish()]);
  assert.deepEqual(duplicate, published); assert.deepEqual(await publish(), published);
  assert.deepEqual(published.coverage, { products: 2, intervals: 3, selectedProducts: fullBase ? 2 : 1, plans: 2, candidates: fullBase ? 3 : 2 });
  assert.equal(ops.filter(op => op === 'claim').length, 1); assert.equal(ops.filter(op => op === 'complete').length, 1);
  actor = 'viewer'; ops.length = 0;
  const refreshed = await open('scope-refresh', { projectId: before.project.id });
  const created = await open('scope-created', { createNew: true });
  const changed = await open('scope-private', { createNew: true });
  const originalLocals = new Map();
  for (const entry of [refreshed, created]) {
    const project = productUrl(entry.project.id);
    assert.equal(entry.sharedRead.status, 'ready');
    assert.deepEqual(entry.sharedRead.scopedCache, published.coverage);
    const { analysis: data } = await api(`${project}/product-analysis`);
    assert.equal(data.products[0].name, '缓存商品'); assert.equal(data.candidates.length, published.coverage.candidates);
    const localFile = join(entry.project.path, '.film', 'scoped-live-cache', `${sharedHash(data.sources[0].id)}.json`);
    const local = JSON.parse(await readFile(localFile, 'utf8'));
    const payload = local.next?.payload ?? local.payload;
    await writeFile(localFile, JSON.stringify({ payload, checksum: sharedHash(payload) }));
    const scope = new URLSearchParams({ sourceId: data.sources[0].id, productId: data.products[0].id, intervalId: '__all__' });
    const plans = await api(`${project}/structure-plans?${scope}`);
    assert.equal(plans.status, 'complete'); assert.equal(plans.requestCount, 0); assert.equal(plans.context.visibility, 'shared');
    assert.deepEqual(plans.plans.map(plan => plan.id), selectedPlans.map(plan => plan.id));
    const lectureScope = new URLSearchParams(scope); lectureScope.set('intervalId', data.intervals[0].id);
    assert.deepEqual((await api(`${project}/structure-plans?${lectureScope}`)).plans.map(plan => plan.id), [singleLecture.id]);
    lectureScope.set('intervalId', data.intervals[1].id);
    assert.deepEqual((await api(`${project}/structure-plans?${lectureScope}`)).plans, []);
    assert.deepEqual(plans.plans[0].clips.map(clip => [clip.assetPath, clip.intervalId]), data.intervals.slice(0, 2).map(interval => [data.sources[0].assetPath, interval.id]));
    const draft = await api(`${project}/structure-drafts`, 'POST', { ...Object.fromEntries(scope), taskKey: plans.taskKey, planId: plans.plans[0].id });
    assert.equal(draft.meta.planId, plans.plans[0].id);
    originalLocals.set(entry.project.id, { data, scope, taskKey: plans.taskKey, draftId: draft.project.id });
    assert.deepEqual((await api(`${project}/product-workflow/shared-open`)).sharedRead, entry.sharedRead);
    assert.equal((await api(`${project}/product-workflow/status?sourceId=${encodeURIComponent(data.sources[0].id)}`)).phase, 'ready');
    assert.equal((await api(`${project}/overview-summary`)).productsWithoutFirstPlan, 1);
  }
  await updateProductAnalysis(changed.project.path, current => { current.products[0].name = '私有商品名'; return current; }, probeSource);
  assert.ok(ops.every(op => ['status', 'catalog'].includes(op)), JSON.stringify(ops));
  actor = 'publisher';
  await publish({ expansion: true, full: fullBase, laterPlans: [], code: 409 }); await publish({ full: true, laterPlans: [expansionPlan], code: 409 });
  await publish({ expansion: true, full: true, basePlans: [singleLecture], code: 409 });
  const expanded = await publish({ expansion: true, full: true });
  assert.deepEqual(await publish({ expansion: true, full: true }), expanded);
  assert.deepEqual(expanded.coverage, { products: 2, intervals: 3, selectedProducts: 2, plans: 3, candidates: 3 });
  assert.notEqual(expanded.taskKey, published.taskKey);
  const catalog = JSON.parse(db.prepare('SELECT metadata FROM company_shared_analysis_catalog WHERE taskKey = ?').get(expanded.taskKey).metadata);
  const originalResult = JSON.parse(db.prepare('SELECT result FROM company_shared_analysis WHERE taskKey = ?').get(published.taskKey).result);
  assert.equal(catalog.provenance.kind, 'scoped-live-cache-expansion-v1');
  assert.equal(catalog.provenance.originalCacheIdentity, originalResult.sha256);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM company_shared_analysis_catalog WHERE json_extract(metadata, '$.provenance.kind') = 'scoped-live-cache-v1'").get().count, 1);
  actor = 'viewer'; ops.length = 0;
  const changeCatalog = db.prepare('UPDATE company_shared_analysis_catalog SET metadata = ? WHERE taskKey = ?');
  changeCatalog.run(JSON.stringify({ ...catalog, provenance: { ...catalog.provenance, originalCacheIdentity: '0'.repeat(64) } }), expanded.taskKey);
  const fallback = await open('scope-invalid-expansion', { createNew: true });
  assert.deepEqual(fallback.sharedRead.scopedCache, published.coverage);
  assert.match(fallback.sharedRead.warnings.join(' '), /未通过核验/);
  changeCatalog.run(JSON.stringify(catalog), expanded.taskKey);
  const newOpen = await open('scope-new-expansion', { createNew: true });
  const reopened = await open('scope-reopen-expansion', { projectId: refreshed.project.id });
  const manuallyRefreshed = await api(`${productUrl(created.project.id)}/product-workflow/resume-shared`, 'POST', { sourceId: originalLocals.get(created.project.id).data.sources[0].id, confirmed: true });
  for (const report of [newOpen.sharedRead, reopened.sharedRead, manuallyRefreshed]) assert.deepEqual(report.scopedCache, expanded.coverage);
  for (const entry of [refreshed, created]) {
    const { data: old, scope, taskKey, draftId } = originalLocals.get(entry.project.id), project = productUrl(entry.project.id);
    const { analysis: data } = await api(`${project}/product-analysis`);
    assert.deepEqual(data.products, old.products);
    assert.deepEqual(data.intervals, old.intervals);
    const oldCandidateIds = new Set(old.candidates.map(candidate => candidate.id));
    assert.deepEqual(data.candidates.filter(candidate => oldCandidateIds.has(candidate.id)), old.candidates);
    if (fullBase) assert.deepEqual(data, old);
    const originalPlans = await api(`${project}/structure-plans?${scope}`);
    assert.equal(originalPlans.taskKey, taskKey);
    assert.equal((await api(`${project}/structure-drafts`, 'POST', { ...Object.fromEntries(scope), taskKey, planId: selectedPlans[0].id })).project.id, draftId);
    const addedScope = new URLSearchParams({ sourceId: data.sources[0].id, productId: data.products[1].id, intervalId: data.intervals[2].id });
    assert.deepEqual((await api(`${project}/structure-plans?${addedScope}`)).plans.map(plan => plan.id), [expansionPlan.id]);
    assert.equal((await api(`${project}/overview-summary`)).productsWithoutFirstPlan, 0);
  }
  const privateReopened = await open('scope-private-reopen', { projectId: changed.project.id });
  assert.deepEqual(privateReopened.sharedRead.scopedCache, published.coverage);
  const privateData = (await readProductAnalysis(changed.project.path)).analysis;
  assert.equal(privateData.products[0].name, '私有商品名'); assert.equal(privateData.candidates.length, published.coverage.candidates);
  assert.ok(ops.every(op => ['status', 'catalog'].includes(op)), JSON.stringify(ops)); assert.equal(requests, 0);
});
