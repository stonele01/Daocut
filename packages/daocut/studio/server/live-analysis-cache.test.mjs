import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { createLiveAnalysis } from './live-analysis.mjs';
import { readProductAnalysis, writeProductAnalysis } from './product-analysis.mjs';
import { createDeepSeekTextClient, TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_VERSION } from './text-structure.mjs';
import * as textStructureModule from './text-structure.mjs';

const probe = async () => ({ duration: 10 });
const details = { subtypes: [], reason: '原文功能', evidence: ['ASR'], context: '', repetition: '', review: [] };
const output = () => ({ candidates: [{ firstCue: 0, lastCue: 0, tags: ['卖点'], details }], issues: [] });
async function setup(t) {
  const base = resolve(import.meta.dirname, '../../../../.tmp/live-analysis-cache'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets/a.mp4'), 'synthetic');
  await writeProductAnalysis(root, { version: 1, sources: [{ id: 's', assetPath: 'assets/a.mp4', durationMs: 10000 }], products: [{ id: 'a', name: '商品甲', sourceIds: ['s'] }, { id: 'b', name: '商品乙', sourceIds: ['s'] }], intervals: [
    { id: 'a1', sourceId: 's', productId: 'a', startMs: 0, endMs: 2000 },
    { id: 'b1', sourceId: 's', productId: 'b', startMs: 2000, endMs: 4000 },
    { id: 'a2', sourceId: 's', productId: 'a', startMs: 4000, endMs: 6000 },
  ], candidates: [] }, probe);
  let calls = 0;
  const context = { root, cues: [{ text: '甲开场', startMs: 100, endMs: 900 }, { text: '乙讲解', startMs: 2100, endMs: 2900 }, { text: '甲返场', startMs: 4100, endMs: 4900 }], identity: { provider: 'mock', model: 'mock-v1', endpoint: 'https://example.invalid', parameters: { temperature: 0 } } };
  context.options = { modelIdentity: () => context.identity, readTranscript: async () => ({ cues: context.cues }), probeSource: probe, modelClient: async () => { calls++; return output(); } };
  context.calls = () => calls;
  context.route = createLiveAnalysis(context.options);
  return context;
}
async function request(route, root, method = 'GET', intervalId, body = {}) {
  const req = Readable.from(method === 'POST' ? [Buffer.from(JSON.stringify({ sourceId: 's', intervalId, confirmed: true, ...body }))] : []);
  req.method = method; req.url = `/?sourceId=s${intervalId ? `&intervalId=${encodeURIComponent(intervalId)}` : ''}`;
  let result;
  await route(req, { writeHead() {}, end(text) { result = JSON.parse(text); } }, root, method === 'GET' ? 'live-analysis' : 'live-analysis/analyze');
  return result;
}
async function finish(route, root, intervalId) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await request(route, root, 'GET', intervalId);
    if (result.analysis.status !== 'running') return result;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail('mock did not finish');
}
async function analyze(context, intervalId = 'a1', route = context.route, body) {
  await request(route, context.root, 'POST', intervalId, body);
  return finish(route, context.root, intervalId);
}

test('a confirmed transcript seam stays complete while speech analysis is running', async t => {
  const c = await setup(t), dir = join(c.root, '.film', 'live-analysis');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, createHash('sha256').update('s').digest('hex') + '.json'), JSON.stringify({ version: 2, sourceId: 's', transcription: { status: 'failed', code: 'ASR_BOUNDARY_REVIEW', localReviewRequired: true }, analysis: { status: 'idle' }, analyses: {}, results: {}, attempts: {} }));
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const route = createLiveAnalysis({ ...c.options, readTranscript: async () => ({ cues: c.cues, localReconciled: true }), modelClient: async () => { await held; return output(); } });
  try {
    await request(route, c.root, 'POST', 'a1');
    const state = await request(route, c.root, 'GET', 'a1');
    assert.equal(state.analysis.status, 'running');
    assert.equal(state.transcription.status, 'complete');
    assert.equal(state.transcription.code, undefined);
  } finally { release(); await finish(route, c.root, 'a1'); }
});

test('A → B → A independent ranges and input versions survive reopen without calls on GET or cached POST', async t => {
  const c = await setup(t);
  const ids = {};
  for (const interval of ['a1', 'b1', 'a2']) {
    const result = await analyze(c, interval);
    assert.equal(result.analysis.status, 'complete');
    ids[interval] = result.analysis.currentRunId;
  }
  assert.equal(c.calls(), 3);
  const reopened = createLiveAnalysis(c.options);
  for (const interval of ['a1', 'b1', 'a2', 'a1']) {
    const result = await request(reopened, c.root, 'GET', interval);
    assert.equal(result.analysis.currentRunId, ids[interval]);
    assert.equal(result.analysis.stale, false);
    for (const id of Object.keys(ids)) assert.equal(result.analyses[id].currentRunId, ids[id]);
    assert.equal((await request(reopened, c.root, 'POST', interval)).analysis.currentRunId, ids[interval]);
  }
  assert.equal(c.calls(), 3);
  const saved = (await readProductAnalysis(c.root)).analysis;
  assert.deepEqual(saved.intervals.map(x => [x.productId, x.startMs, x.endMs]), [['a', 0, 2000], ['b', 2000, 4000], ['a', 4000, 6000]]);
  assert.equal(saved.candidates.length, 3);
});

test('each cache identity component invalidates without making a model request', async t => {
  const mutations = {
    'asset path': async c => { await writeFile(join(c.root, 'assets/b.mp4'), 'synthetic'); const data = (await readProductAnalysis(c.root)).analysis; data.sources[0].assetPath = 'assets/b.mp4'; await writeProductAnalysis(c.root, data, probe); },
    'same size source with restored mtime': async c => { const path = join(c.root, 'assets/a.mp4'), before = await stat(path); await new Promise(r => setTimeout(r, 20)); await writeFile(path, 'different'); await utimes(path, before.atime, before.mtime); assert.equal((await stat(path)).size, before.size); },
    'source duration': async c => { const data = (await readProductAnalysis(c.root)).analysis; data.sources[0].durationMs = 12000; await writeProductAnalysis(c.root, data, async () => ({ duration: 12 })); },
    'range start': async c => { const data = (await readProductAnalysis(c.root)).analysis; data.intervals[0].startMs = 50; await writeProductAnalysis(c.root, data, probe); },
    'range end': async c => { const data = (await readProductAnalysis(c.root)).analysis; data.intervals[0].endMs = 1900; await writeProductAnalysis(c.root, data, probe); },
    'range product': async c => { const data = (await readProductAnalysis(c.root)).analysis; data.intervals[0].productId = 'b'; data.candidates[0].productId = 'b'; await writeProductAnalysis(c.root, data, probe); },
    'transcript outside selected range': async c => { c.cues[2].text = '修改返场原话'; },
    'actual prompt': async c => { c.route = createLiveAnalysis({ ...c.options, structurePrompt: `${TEXT_STRUCTURE_PROMPT}\n新规则` }); },
    'algorithm version': async c => { c.route = createLiveAnalysis({ ...c.options, structureVersion: `${TEXT_STRUCTURE_VERSION}-next` }); },
    'model': async c => { c.identity.model = 'mock-v2'; },
    'endpoint': async c => { c.identity.endpoint = 'https://other.invalid'; },
    'request parameters': async c => { c.identity.parameters.temperature = 1; },
  };
  for (const [name, mutate] of Object.entries(mutations)) await t.test(name, async t => {
    const c = await setup(t);
    assert.equal((await analyze(c)).analysis.status, 'complete');
    await mutate(c);
    for (let i = 0; i < 2; i++) {
      const state = await request(c.route, c.root, 'GET', 'a1');
      assert.equal(state.analysis.status, 'idle'); assert.equal(state.analysis.stale, true);
    }
    assert.equal(c.calls(), 1, 'inspection must not resend stale input');
  });
});

test('multiple prompt versions remain separately reusable', async t => {
  const c = await setup(t), first = await analyze(c);
  const changed = createLiveAnalysis({ ...c.options, structurePrompt: `${TEXT_STRUCTURE_PROMPT}\n新规则` });
  const second = await analyze(c, 'a1', changed);
  assert.notEqual(second.analysis.currentRunId, first.analysis.currentRunId);
  assert.equal((await request(c.route, c.root, 'GET', 'a1')).analysis.currentRunId, first.analysis.currentRunId);
  await request(c.route, c.root, 'POST', 'a1');
  assert.equal(c.calls(), 2);
});

test('successful reanalysis archives the previous automatic run without mixing catalogues', async t => {
  const c = await setup(t), first = await analyze(c), other = await analyze(c, 'b1');
  const before = (await readProductAnalysis(c.root)).analysis;
  const previous = before.candidates.filter(item => item.runId === first.analysis.currentRunId);
  const next = await analyze(c, 'a1', c.route, { rerun: true });
  assert.equal(next.analysis.status, 'complete');
  const saved = (await readProductAnalysis(c.root)).analysis;
  assert.deepEqual(saved.archivedCandidates, previous);
  assert.deepEqual(saved.candidates.map(item => item.runId), [other.analysis.currentRunId, next.analysis.currentRunId]);
  assert.deepEqual(saved.intervals, before.intervals);
  const calls = c.calls(); await request(c.route, c.root, 'POST', 'a1');
  assert.equal(c.calls(), calls, 'reading or reopening the result must not resend analysis');
  assert.equal((await readProductAnalysis(c.root)).analysis.archivedCandidates.length, previous.length);
});

test('reanalysis preserves manually edited old candidates and manually added material', async t => {
  const c = await setup(t); await analyze(c);
  const before = (await readProductAnalysis(c.root)).analysis;
  before.candidates[0].text = '人工修正原话';
  before.candidates.push({ ...before.candidates[0], id: 'manual-candidate', origin: 'manual', runId: undefined });
  delete before.candidates.at(-1).runId;
  await writeProductAnalysis(c.root, before, probe);
  await analyze(c, 'a1', c.route, { rerun: true });
  const saved = (await readProductAnalysis(c.root)).analysis;
  assert.deepEqual(saved.candidates.slice(0, 2), before.candidates);
  assert.equal(saved.archivedCandidates?.length ?? 0, 0);
  assert.equal(saved.candidates.length, 3);
});

test('missing model identity and legacy state are readable but never treated as current', async t => {
  const c = await setup(t), first = await analyze(c);
  const unknown = createLiveAnalysis({ ...c.options, modelIdentity: undefined });
  assert.equal((await request(unknown, c.root, 'GET', 'a1')).analysis.stale, true);
  await assert.rejects(request(unknown, c.root, 'POST', 'a1'), /模型配置身份未确认/);
  const stateFile = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const state = JSON.parse(await readFile(stateFile, 'utf8'));
  delete state.analysis.cacheIdentity;
  await writeFile(stateFile, JSON.stringify({ version: 1, sourceId: 's', transcription: state.transcription, analysis: state.analysis }));
  const reopened = createLiveAnalysis(c.options), legacy = await request(reopened, c.root, 'GET', 'a1');
  assert.equal(legacy.analysis.currentRunId, first.analysis.currentRunId);
  assert.equal(legacy.analysis.stale, true); assert.equal(c.calls(), 1);
  assert.equal((await analyze(c, 'a1', reopened)).analysis.status, 'complete');
  assert.equal(c.calls(), 2);
});

test('a failed explicit rerun does not invalidate another completed range', async t => {
  const c = await setup(t);
  const first = await analyze(c, 'a1'), second = await analyze(c, 'b1');
  let failures = 0;
  const route = createLiveAnalysis({ ...c.options, modelClient: async () => { failures++; throw Object.assign(Error('private'), { code: 'MODEL_TIMEOUT' }); } });
  const result = await analyze(c, 'b1', route, { rerun: true });
  assert.equal(result.analysis.status, 'failed');
  assert.equal(result.analyses.a1.currentRunId, first.analysis.currentRunId);
  assert.equal(result.analyses.a1.stale, false);
  assert.equal((await request(route, c.root, 'GET', 'a1')).analysis.status, 'complete');
  assert.equal(failures, 1);
  assert.deepEqual((await readProductAnalysis(c.root)).analysis.candidates.map(x => x.runId), [first.analysis.currentRunId, second.analysis.currentRunId]);
});

test('configuration or input changed during execution cannot commit candidates', async t => {
  for (const kind of ['model', 'path', 'range', 'transcript']) await t.test(kind, async t => {
    const c = await setup(t); let release, entered;
    const started = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; });
    const route = createLiveAnalysis({ ...c.options, modelClient: async () => { entered(); await gate; return output(); } });
    await request(route, c.root, 'POST', 'a1'); await started;
    if (kind === 'model') c.identity.model = 'changed';
    if (kind === 'transcript') c.cues[0].text = '已修改';
    if (kind === 'range' || kind === 'path') {
      const data = (await readProductAnalysis(c.root)).analysis;
      if (kind === 'range') data.intervals[0].endMs = 1900;
      else { await writeFile(join(c.root, 'assets/b.mp4'), 'synthetic'); data.sources[0].assetPath = 'assets/b.mp4'; }
      await writeProductAnalysis(c.root, data, probe);
    }
    release();
    assert.equal((await finish(route, c.root, 'a1')).analysis.status, 'failed');
    assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, 0);
  });
});

test('public model identity inspection never decrypts credentials or sends a request', async t => {
  const c = await setup(t); let credentialReads = 0, network = 0;
  const client = createDeepSeekTextClient({ getConfig: async () => { credentialReads++; throw Error('must not decrypt'); }, getPublicConfig: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'example-model', apiKey: 'must-not-be-returned' }), fetch: async () => { network++; } });
  const publicIdentity = await client.getCacheIdentity();
  assert.deepEqual(publicIdentity, { provider: 'deepseek', endpoint: 'https://api.deepseek.com/v1/responses', model: 'example-model', maxOutputTokens: 65536, reasoningEffort: 'medium', outputFormat: 'json_object' });
  const route = createLiveAnalysis({ ...c.options, modelIdentity: undefined, modelClient: client });
  await request(route, c.root, 'GET', 'a1'); await request(route, c.root, 'GET', 'b1');
  assert.equal(credentialReads, 0); assert.equal(network, 0);
});

test('public model metadata must match the execution configuration before any request', async () => {
  let network = 0;
  const client = createDeepSeekTextClient({ getConfig: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'changed-model', apiKey: 'synthetic-key' }), getPublicConfig: async () => ({ baseUrl: 'https://api.deepseek.com/v1', model: 'original-model' }), fetch: async () => { network++; } });
  await assert.rejects(client({ system: 'synthetic', input: '{}' }), error => error.code === 'MODEL_INPUT_CHANGED');
  assert.equal(network, 0);
});

test('high default reuses completed low-reasoning analysis without rewriting or regenerating saved data', async t => {
  const c = await setup(t);
  c.identity = { provider: 'deepseek', endpoint: 'https://api.deepseek.com/responses', model: 'deepseek-flash', maxOutputTokens: 16384, reasoningEffort: 'low', configurationId: 'synthetic' };
  const first = await analyze(c);
  const file = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const before = await readFile(file, 'utf8');
  c.identity = { ...c.identity, maxOutputTokens: 32768, reasoningEffort: 'high', outputFormat: 'json_object' };
  const reopened = createLiveAnalysis(c.options);
  const state = await request(reopened, c.root, 'GET', 'a1');
  assert.equal(state.analysis.status, 'complete'); assert.equal(state.analysis.stale, false);
  assert.equal(state.analysis.currentRunId, first.analysis.currentRunId);
  await request(reopened, c.root, 'POST', 'a1');
  assert.equal(c.calls(), 1);
  assert.equal(await readFile(file, 'utf8'), before);
  c.identity.maxOutputTokens = 65536;
  const increased = await request(reopened, c.root, 'GET', 'a1');
  assert.equal(increased.analysis.stale, false);
  assert.equal(increased.analysis.currentRunId, first.analysis.currentRunId);
  c.identity.reasoningEffort = 'none';
  assert.equal((await request(reopened, c.root, 'GET', 'a1')).analysis.stale, true, 'a reasoning-mode change is not merely a budget upgrade');
});

test('shortened prompt reuses old completed analysis without rewriting its saved results', async t => {
  const c = await setup(t), legacy = textStructureModule.LEGACY_TEXT_STRUCTURE_PROMPT ?? TEXT_STRUCTURE_PROMPT;
  const old = createLiveAnalysis({ ...c.options, structurePrompt: legacy });
  const first = await analyze(c, 'a1', old);
  const file = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const before = await readFile(file, 'utf8');
  const reopened = createLiveAnalysis(c.options), state = await request(reopened, c.root, 'GET', 'a1');
  assert.equal(state.analysis.status, 'complete'); assert.equal(state.analysis.stale, false);
  assert.equal(state.analysis.currentRunId, first.analysis.currentRunId);
  await request(reopened, c.root, 'POST', 'a1');
  assert.equal(c.calls(), 1); assert.equal(await readFile(file, 'utf8'), before);
});

for (const promptName of ['PREVIOUS_ATTRIBUTED_TEXT_STRUCTURE_PROMPT', 'PREVIOUS_CURATED_TEXT_STRUCTURE_PROMPT', 'PREVIOUS_TEXT_STRUCTURE_PROMPT', 'PREVIOUS_FULL_TEXT_STRUCTURE_PROMPT', 'PREVIOUS_SENTENCE_TEXT_STRUCTURE_PROMPT']) test(`current prompt reuses ${promptName} without rewriting its old identity`, async t => {
  const c = await setup(t), previous = textStructureModule[promptName];
  assert.equal(typeof previous, 'string'); assert.notEqual(previous, TEXT_STRUCTURE_PROMPT);
  const old = createLiveAnalysis({ ...c.options, structurePrompt: previous });
  const completed = await analyze(c, 'a1', old);
  const file = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const before = await readFile(file, 'utf8');
  const reopened = createLiveAnalysis(c.options), state = await reopened.view(c.root, 's', 'a1', 'a', { lectureOnly: true, startMs: 0, endMs: 2000 });
  assert.equal(state.analysis.status, 'complete'); assert.equal(state.analysis.stale, false);
  assert.equal(state.analysis.cacheIdentity, completed.analysis.cacheIdentity);
  assert.notEqual(state.analysisPlan.inputIdentity, completed.analysis.cacheIdentity, 'the new prompt retains its own identity rather than masquerading as the old prompt');
  const contract = await reopened.existingSharedContract(c.root, 's', { intervalId: 'a1', productId: 'a' });
  assert.equal(contract.prompt, createHash('sha256').update(textStructureModule.textStructureCachePrompt(previous)).digest('hex'));
  assert.notEqual(contract.prompt, (await reopened.sharedContract()).prompt, 'publication preserves the original prompt contract');
  assert.equal((await request(reopened, c.root, 'POST', 'a1')).analysis.currentRunId, completed.analysis.currentRunId);
  assert.equal(c.calls(), 1); assert.equal(await readFile(file, 'utf8'), before);
  const custom = createLiveAnalysis({ ...c.options, structurePrompt: `${TEXT_STRUCTURE_PROMPT}\n未审阅的新要求` });
  assert.equal((await request(custom, c.root, 'GET', 'a1')).analysis.stale, true, 'unknown prompt variants do not inherit the migration exception');
  c.cues[0].text = '已修正的甲开场';
  assert.equal((await request(reopened, c.root, 'GET', 'a1')).analysis.stale, true, 'transcript changes still invalidate old evidence');
  await assert.rejects(reopened.existingSharedContract(c.root, 's', { intervalId: 'a1', productId: 'a' }), /原始请求身份/);
  assert.equal(c.calls(), 1);
});

test('0.2.103 medium default reuses completed high-reasoning analysis and shared contract with zero new model calls', async t => {
  const c = await setup(t);
  c.identity = {
    provider: 'deepseek',
    endpoint: 'https://api.deepseek.com/responses',
    model: 'deepseek-flash',
    maxOutputTokens: 65536,
    reasoningEffort: 'high',
    outputFormat: 'json_object',
    configurationId: 'synthetic',
  };
  const oldRoute = createLiveAnalysis(c.options);
  const first = await analyze(c, 'a1', oldRoute);
  const oldShared = await oldRoute.sharedContract();
  const file = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const before = await readFile(file, 'utf8');

  c.identity = { ...c.identity, ...textStructureModule.DEEPSEEK_TEXT_POLICY };
  const reopened = createLiveAnalysis(c.options);
  const reopenedShared = await reopened.sharedContract();
  assert.deepEqual(reopenedShared, oldShared);

  const state = await request(reopened, c.root, 'GET', 'a1');
  assert.equal(state.analysis.status, 'complete');
  assert.equal(state.analysis.stale, false);
  assert.equal(state.analysis.currentRunId, first.analysis.currentRunId);

  const postState = await request(reopened, c.root, 'POST', 'a1');
  assert.equal(postState.analysis.currentRunId, first.analysis.currentRunId);
  assert.equal(c.calls(), 1);
  assert.equal(await readFile(file, 'utf8'), before);
});

test('96 KB default reuses completed 32 KB analysis without rewriting, while rerun and custom policies stay distinct', async t => {
  const c = await setup(t);
  const legacyRoute = createLiveAnalysis({ ...c.options, structureWindowPolicy: { maxInputBytes: 32768, contextCues: 2 } });
  const completed = await analyze(c, 'a1', legacyRoute);
  assert.equal(completed.analysis.status, 'complete');
  const file = join(c.root, '.film', 'live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const before = await readFile(file, 'utf8');

  const defaultRoute = createLiveAnalysis(c.options);
  const viewed = await defaultRoute.view(c.root, 's', 'a1', 'a', { lectureOnly: true, startMs: 0, endMs: 2000 });
  assert.equal(viewed.analysis.status, 'complete');
  assert.equal(viewed.analysis.stale, false);
  assert.equal(viewed.analysis.cacheIdentity, completed.analysis.cacheIdentity);
  assert.notEqual(viewed.analysisPlan.inputIdentity, completed.analysis.cacheIdentity);
  assert.equal((await defaultRoute.existingSharedContract(c.root, 's', { intervalId: 'a1', productId: 'a' })).windowPolicy.maxInputBytes, 32768);
  assert.equal((await defaultRoute.sharedContract()).windowPolicy.maxInputBytes, 98304);
  const postCached = await request(defaultRoute, c.root, 'POST', 'a1');
  assert.equal(postCached.analysis.currentRunId, completed.analysis.currentRunId);
  assert.equal(c.calls(), 1);
  assert.equal(await readFile(file, 'utf8'), before);

  const customContext = createLiveAnalysis({ ...c.options, structureWindowPolicy: { maxInputBytes: 98304, contextCues: 0 } });
  assert.equal((await request(customContext, c.root, 'GET', 'a1')).analysis.stale, true);
  const customBudget = createLiveAnalysis({ ...c.options, structureWindowPolicy: { maxInputBytes: 65536, contextCues: 2 } });
  assert.equal((await request(customBudget, c.root, 'GET', 'a1')).analysis.stale, true);
  assert.equal(c.calls(), 1);

  const rerun = await analyze(c, 'a1', defaultRoute, { rerun: true });
  assert.equal(rerun.analysis.status, 'complete');
  assert.equal(c.calls(), 2);
  assert.notEqual(rerun.analysis.cacheIdentity, completed.analysis.cacheIdentity);
  assert.equal((await defaultRoute.existingSharedContract(c.root, 's', { intervalId: 'a1', productId: 'a' })).windowPolicy.maxInputBytes, 98304);
});
