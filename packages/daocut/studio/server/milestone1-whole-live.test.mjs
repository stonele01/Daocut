import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { combineDiscoveryWindows } from './product-discovery.mjs';
import { analyzeTextStructure, createDeepSeekTextClient, recoverDeepSeekTextResponse, salvageTruncatedJson } from './text-structure.mjs';
import { createLiveAnalysis } from './live-analysis.mjs';
import { createProductDiscovery } from './product-discovery-route.mjs';
import { createProductWorkflow } from './product-workflow.mjs';
import { createStructurePlanInputReader } from './structure-plans.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { createWholeLivePipeline } from './whole-live-pipeline.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { inspectLiveFolder, openLiveProject } from './shared-live-folder.mjs';
import { createProject } from './projects.mjs';
import { writePrefs } from './prefs.mjs';

let scratch, oldEnv;
const probe = async () => ({ duration: 120 });

beforeEach(async () => {
  const base = resolve('.tmp/milestone1');
  await mkdir(base, { recursive: true });
  scratch = await mkdtemp(join(base, 'm1-'));
  oldEnv = Object.fromEntries(['DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_TRASH_DIR', 'DAOCUT_SHARED_HOME'].map(k => [k, process.env[k]]));
  process.env.DAOCUT_HOME = join(scratch, 'home');
  process.env.DAOCUT_STUDIO_HOME = join(scratch, 'studio-home');
  process.env.DAOCUT_LIBRARY = join(scratch, 'projects');
  process.env.DAOCUT_TRASH_DIR = join(scratch, 'trash');
  process.env.DAOCUT_SHARED_HOME = join(scratch, 'shared-home');
});

afterEach(async () => {
  for (const [k, v] of Object.entries(oldEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  assert.ok(resolve(scratch).startsWith(resolve('.tmp/milestone1') + sep));
  await rm(scratch, { recursive: true, force: true });
});

test('1.1 same-live same-product merges across interleaved products and chitchat stays silently in original', () => {
  const cues = [
    { text: '豆浆口感特别丝滑', startMs: 0, endMs: 4000 },
    { text: '防脱洗发水今天买一送一', startMs: 4000, endMs: 8000 },
    { text: '豆浆配料干净20条装29.9', startMs: 8000, endMs: 12000 },
    { text: '去囤这个身体乳', startMs: 12000, endMs: 15000 },
    { text: '一瓶是150毫升', startMs: 15000, endMs: 18000 },
    { text: '寄行李箱运费挺贵的', startMs: 18000, endMs: 22000 },
    { text: '豆浆返场今天刚才买到的我送你一袋', startMs: 22000, endMs: 27000 },
  ];
  const output = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'run1',
    durationMs: 30000,
    cues,
    windows: [
      { index: 0, firstCue: 0, lastCue: 3, coreFirst: 0, coreLast: 3 },
      { index: 1, firstCue: 4, lastCue: 6, coreFirst: 4, coreLast: 6 },
    ],
    results: [
      {
        products: [
          { key: 'p1', name: '豆浆', variant: '', aliases: [], evidence: [0] },
          { key: 'p2', name: '防脱洗发水', variant: '', aliases: [], evidence: [1] },
          { key: 'p3', name: '身体乳', variant: '', aliases: [], evidence: [3] },
        ],
        ranges: [
          { key: 'p1', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '豆浆第一段', evidence: [0] },
          { key: 'p2', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '插讲洗发水', evidence: [1] },
          { key: 'p1', firstCue: 2, lastCue: 2, kind: 'lecture', scopeStatus: 'confirmed', reason: '豆浆第二段', evidence: [2] },
          { key: 'p3', firstCue: 3, lastCue: 3, kind: 'lecture', scopeStatus: 'confirmed', reason: '身体乳介绍', evidence: [3] },
        ],
        issues: [],
      },
      {
        products: [
          { key: 'p3_new', name: '身体乳', variant: '', aliases: [], evidence: [4] },
          { key: 'p_return', name: '豆浆（返场）', variant: '', aliases: [], evidence: [6], identityUncertain: true },
        ],
        ranges: [
          { key: 'p3_new', firstCue: 4, lastCue: 4, kind: 'lecture', scopeStatus: 'confirmed', reason: '身体乳规格', evidence: [4] },
          { key: null, firstCue: 5, lastCue: 5, kind: 'transition', reason: '行李箱运费闲聊', evidence: [5] },
          { key: 'p_return', firstCue: 6, lastCue: 6, kind: 'lecture', scopeStatus: 'confirmed', reason: '豆浆返场', evidence: [6] },
        ],
        issues: [],
      },
    ],
  });
  const soy = output.products.filter(p => p.name.startsWith('豆浆'));
  assert.equal(soy.length, 1, 'all 3 soy milk segments share one productId');
  const soyIntervals = output.intervals.filter(i => i.productId === soy[0].id);
  assert.equal(soyIntervals.length, 3, 'soy milk keeps 3 separate time intervals without swallowing shampoo');
  const bodyLotion = output.products.find(p => p.name === '身体乳');
  assert.ok(bodyLotion);
  assert.equal(output.unassigned.length, 0, 'luggage shipping chitchat does NOT enter pending confirmation queue');
  assert.ok(output.chitchat?.some(c => c.firstCue === 5 && c.lastCue === 5), 'chitchat stays silently in original');
});

test('1.2 truncated JSON tail salvage recovers complete candidates/plans while refusing fabricated prices', async () => {
  const truncatedCandidates = '{"schema":"complete-speech-v1","candidates":[{"firstCue":0,"lastCue":1,"tags":["产品介绍","卖点"],"subject":{"kind":"self","evidence":[0]}},{"firstCue":2,"lastCue":3,"tags":["卖';
  const salvaged = salvageTruncatedJson(truncatedCandidates);
  assert.ok(salvaged?.salvaged);
  assert.equal(salvaged.value.candidates.length, 1);

  const trailingJunk = '{"schema":"complete-speech-v1","candidates":[{"firstCue":0,"lastCue":1,"tags":["产品介绍","卖点"],"subject":{"kind":"self","evidence":[0]}}]} trailing invalid text';
  assert.equal(salvageTruncatedJson(trailingJunk), null, 'completed root with trailing non-fence junk is rejected');

  const truncatedPrices = '{"schema":"ai-structure-plans-v10","prices":[{"id":"u1","kind":"current","evidence":[0]}';
  const config = async () => ({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', apiKey: 'test-key' });
  const clientBadPrice = createDeepSeekTextClient({
    getConfig: config,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'req-bad-price',
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [{ type: 'message', content: [{ type: 'output_text', text: truncatedPrices }] }],
      }),
    }),
  });
  await assert.rejects(clientBadPrice({ system: 's', input: 'i' }), { code: 'MODEL_INCOMPLETE' });

  let savedReceipt;
  const clientSalvage = createDeepSeekTextClient({
    getConfig: config,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'req-salvage',
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [{ type: 'message', content: [{ type: 'output_text', text: truncatedCandidates }] }],
      }),
    }),
  });
  const cues = [
    { startMs: 0, endMs: 1000, text: '这是身体乳' },
    { startMs: 1000, endMs: 2000, text: '一瓶150毫升' },
    { startMs: 2000, endMs: 3000, text: '今天特价' },
  ];
  const analyzed = await analyzeTextStructure({
    sourceId: 's1', productId: 'p1', intervalId: 'i1', cues, rangeStartMs: 0, rangeEndMs: 3000,
    client: req => clientSalvage({ ...req, onReceipt: async r => { savedReceipt = r; } }),
  });
  assert.equal(analyzed.partialRecovery, true);
  assert.equal(analyzed.candidates.length, 1);
  assert.equal(savedReceipt.partialRecovery, true);
  const offline = recoverDeepSeekTextResponse(savedReceipt, { system: analyzed ? (await import('./text-structure.mjs')).TEXT_STRUCTURE_PROMPT : '', input: JSON.stringify({ sourceId: 's1', productId: 'p1', intervalId: 'i1', rangeStartMs: 0, rangeEndMs: 3000, cues: cues.map((c, index) => ({ ...c, index })), cueIndexing: { base: 0, first: 0, last: 2, reference: 'cues.index', endInclusive: true } }) });
  assert.equal(offline.candidates.length, 1);
});

test('1.3 whole-live pipeline runs products in parallel, isolates failures, and composes ready products immediately', async () => {
  const root = await mkdtemp(join(scratch, 'proj-'));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets/live.mp4'), 'synthetic-video');
  const cues = Array.from({ length: 12 }, (_, idx) => ({
    startMs: idx * 5000,
    endMs: (idx + 1) * 5000,
    text: idx < 6 ? `甲商品介绍卖点价格${idx}` : `乙商品介绍卖点价格${idx}`,
  }));
  const transcript = { cues, words: cues };
  await writeProductAnalysis(root, {
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 60000 }],
    products: [
      { id: 'p_fail', name: '甲商品', sourceIds: ['s1'] },
      { id: 'p_ok', name: '乙商品', sourceIds: ['s1'] },
    ],
    intervals: [
      { id: 'i_fail', sourceId: 's1', productId: 'p_fail', startMs: 0, endMs: 30000, scopeStatus: 'confirmed' },
      { id: 'i_ok', sourceId: 's1', productId: 'p_ok', startMs: 30000, endMs: 60000, scopeStatus: 'confirmed' },
    ],
    candidates: [],
    discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
  }, probe);

  const modelIdentity = { provider: 'deepseek', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' };
  const live = createLiveAnalysis({
    modelIdentity,
    readTranscript: async () => transcript,
    probeSource: probe,
    modelClient: async req => {
      const parsed = JSON.parse(req.input);
      if (parsed.productId === 'p_fail') {
        throw Object.assign(new Error('HTTP 402'), { code: 'MODEL_HTTP', httpStatus: 402 });
      }
      if (parsed.intervalId === 'i_ok') {
        return {
          schema: 'complete-speech-v1',
          candidates: [
            { firstCue: 0, lastCue: 2, tags: ['产品介绍', '卖点', '钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '乙介绍', followup: '讲价格' } },
            { firstCue: 3, lastCue: 4, tags: ['价格机制'], subject: { kind: 'self', evidence: [3] }, price: { kind: 'current', evidence: [3] } },
            { firstCue: 5, lastCue: 5, tags: ['行动指令'], subject: { kind: 'self', evidence: [5] } },
          ],
          issues: [],
        };
      }
      // Structure composition call for p_ok
      const timeline = String(parsed.timeline ?? '');
      const entries = [];
      let curCue = null;
      for (const line of timeline.split('\n')) {
        const cm = /^(\d+)\|/u.exec(line);
        if (cm) { curCue = Number(cm[1]); continue; }
        const um = /^\s*<([^\s>]+)\s+\S+\s+\S+\s+([^\s>]+)/u.exec(line);
        if (um && curCue !== null) entries.push({ id: um[1], cue: curCue, roles: um[2].split(',') });
      }
      const priceEntry = entries.find(u => u.roles.includes('price'));
      return {
        schema: 'ai-structure-plans-v13',
        prices: priceEntry ? [{ id: priceEntry.id, kind: 'current', evidence: [9] }] : [],
        plans: [entries.map(u => u.id)],
      };
    },
  });
  const discovery = createProductDiscovery({
    modelIdentity,
    readTranscript: async () => transcript,
    probeSource: probe,
    modelClient: async () => ({ products: [], ranges: [], issues: [] }),
  });
  // Seed discovery complete state so discoveryReady is true
  const { createHash } = await import('node:crypto');
  await mkdir(join(root, '.film', 'product-discovery'), { recursive: true });
  // Instead, pass discovery mock via productWorkflow:
  const wf = createProductWorkflow({
    liveAnalysis: live,
    discovery: Object.assign(discovery, {
      view: async () => ({ status: 'complete', runId: 'run-1', stale: false, enabled: true }),
    }),
    readTranscript: async () => transcript,
    probeSource: probe,
    analysisServices: async () => ({
      transcription: { enabled: true, provider: 'mock', name: 'MockASR', model: 'm', endpoint: 'http://localhost' },
      text: { enabled: true, provider: 'deepseek', name: 'DeepSeek', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' },
    }),
  });
  const structurePlans = createAiStructurePlans({
    readInput: createStructurePlanInputReader({ liveAnalysis: live, readTranscript: async () => transcript }),
    modelIdentity,
    modelClient: async req => {
      const parsed = JSON.parse(req.input);
      const entries = [];
      let curCue = null;
      for (const line of String(parsed.timeline ?? '').split('\n')) {
        const cm = /^(\d+)\|/u.exec(line);
        if (cm) { curCue = Number(cm[1]); continue; }
        const um = /^\s*<([^\s>]+)\s+\S+\s+\S+\s+([^\s>]+)/u.exec(line);
        if (um && curCue !== null) entries.push({ id: um[1], cue: curCue, roles: um[2].split(',') });
      }
      const priceUnit = entries.find(u => u.roles.includes('price'));
      return {
        schema: 'ai-structure-plans-v13',
        prices: priceUnit ? [{ id: priceUnit.id, kind: 'current', evidence: [priceUnit.cue] }] : [],
        plans: [entries.map(u => u.id)],
      };
    },
  });
  // Make sure structure composition passes 39000ms duration by having 6 cues * 5000ms = 30s -> wait, in M1 default v10 requires 39s-52s, let's adjust cues to 8000ms each!
  const longCues = Array.from({ length: 12 }, (_, idx) => ({
    startMs: idx * 8000,
    endMs: (idx + 1) * 8000,
    text: idx < 6 ? `甲商品${idx}` : `乙商品${idx}`,
  }));
  transcript.cues = longCues;
  transcript.words = longCues;
  await writeProductAnalysis(root, {
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 96000 }],
    products: [
      { id: 'p_fail', name: '甲商品', sourceIds: ['s1'] },
      { id: 'p_ok', name: '乙商品', sourceIds: ['s1'] },
    ],
    intervals: [
      { id: 'i_fail', sourceId: 's1', productId: 'p_fail', startMs: 0, endMs: 48000, scopeStatus: 'confirmed' },
      { id: 'i_ok', sourceId: 's1', productId: 'p_ok', startMs: 48000, endMs: 96000, scopeStatus: 'confirmed' },
    ],
    candidates: [],
    discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
  }, probe);

  let authCount = 0;
  const pipeline = createWholeLivePipeline({ productWorkflow: wf, liveAnalysis: live, discovery, structurePlans, authorizeTask: async () => { authCount += 1; } });
  // Intercept 1: calling start() without mode:'resume' on a project with existing products/intervals must be blocked with 409.
  await assert.rejects(
    pipeline.start(root, { confirmed: true, maxConcurrency: 2 }),
    err => err.status === 409 && err.extra?.code === 'WHOLE_LIVE_EXISTING_DATA' && err.extra?.existing?.productCount === 2,
  );
  assert.equal(authCount, 0, 'blocked start must not authorize or incur cost');

  const [r1, r2] = await Promise.all([
    pipeline.start(root, { confirmed: true, mode: 'resume', maxConcurrency: 2 }),
    pipeline.start(root, { confirmed: true, mode: 'resume', maxConcurrency: 2 }),
  ]);
  assert.equal(r1.id, r2.id, 'concurrent start calls deduplicate to one run');
  assert.equal(authCount, 1, 'concurrent start calls authorize only once');
  await pipeline.wait(root);
  const progress = await pipeline.status(root);
  assert.equal(progress.status, 'partial');
  assert.equal(progress.products.p_fail.analyze.status, 'failed');
  assert.equal(progress.products.p_ok.analyze.status, 'complete');
  assert.equal(progress.products.p_ok.compose.status, 'complete');
  assert.equal(progress.products.p_ok.compose.planCount, 1);

  // Uncertain retryRequired tasks must pause instead of silently self-acknowledging.
  let executedRetry = false;
  const retryGuard = createWholeLivePipeline({
    productWorkflow: {
      status: async () => ({ transcription: { status: 'complete' }, discoveryReady: true }),
      plan: async () => ({ enabled: true, retryRequired: true }),
      execute: async () => { executedRetry = true; },
      wait: async () => {},
    },
    liveAnalysis: { view: async () => ({ transcription: { status: 'complete' }, analysis: { status: 'failed', stale: false } }) },
    discovery: { view: async () => ({ status: 'complete', stale: false }) },
    structurePlans,
  });
  await retryGuard.start(root, { confirmed: true, mode: 'resume' });
  await retryGuard.wait(root);
  const guardProgress = await retryGuard.status(root);
  assert.equal(executedRetry, false, 'uncertain retry never auto-executes without explicit retryAcknowledged');
  assert.equal(guardProgress.status, 'failed');
  assert.equal(guardProgress.products.p_fail.analyze.status, 'retry_required');

  // Cooperative pause stops scheduling remaining items at safe boundaries, then resumes without re-running completed work.
  const pauseCalls = [];
  let releaseFirst;
  const firstEntered = new Promise(r => { releaseFirst = r; });
  let continueFirst;
  const holdFirst = new Promise(r => { continueFirst = r; });
  const pausePipe = createWholeLivePipeline({
    productWorkflow: {
      status: async () => ({ transcription: { status: 'complete' }, discoveryReady: true }),
      plan: async (_r, req) => ({ enabled: true, req }),
      execute: async (_r, { plan }) => {
        pauseCalls.push(plan.req.productId);
        if (plan.req.productId === 'p_fail') { releaseFirst(); await holdFirst; }
      },
      wait: async () => {},
    },
    liveAnalysis: { view: async (_r, _s, iid) => ({ transcription: { status: 'complete' }, analysis: { status: pauseCalls.includes(iid === 'i_fail' ? 'p_fail' : 'p_ok') ? 'complete' : 'idle', stale: false } }) },
    discovery: { view: async () => ({ status: 'complete', stale: false }) },
    structurePlans,
  });
  await pausePipe.start(root, { confirmed: true, mode: 'resume', maxConcurrency: 1 });
  await firstEntered;
  const duringPause = await pausePipe.pause(root);
  assert.equal(duringPause.pauseRequested, true);
  continueFirst();
  await pausePipe.wait(root);
  const pausedState = await pausePipe.status(root);
  assert.equal(pausedState.status, 'paused');
  assert.equal(pausedState.resumable, true);
  assert.deepEqual(pauseCalls, ['p_fail'], 'second product must not dispatch after pause requested');

  // Resuming from paused state completes remaining product without re-running p_fail.
  await pausePipe.start(root, { confirmed: true, mode: 'resume', maxConcurrency: 1 });
  await pausePipe.wait(root);
  assert.deepEqual(pauseCalls, ['p_fail', 'p_ok'], 'resume dispatches only remaining product');

  // Reset guard requires confirmReset: true and safely preserves sources while clearing derived artifacts.
  await assert.rejects(
    pausePipe.start(root, { confirmed: true, mode: 'reset' }),
    err => err.status === 409 && err.extra?.code === 'WHOLE_LIVE_RESET_CONFIRM_REQUIRED',
  );
  const inspectBeforeReset = await pausePipe.inspectExisting(root);
  assert.equal(inspectBeforeReset.hasExisting, true);

  // If authorizeTask fails during confirmed reset, existing artifacts must remain intact.
  const authFailResetPipe = createWholeLivePipeline({
    productWorkflow: { status: async () => ({ transcription: { status: 'idle' }, discoveryReady: false }) },
    liveAnalysis: { view: async () => ({ transcription: { status: 'idle' }, analysis: { status: 'idle', stale: false } }) },
    discovery: { view: async () => ({ status: 'idle', stale: false }) },
    structurePlans,
    authorizeTask: async () => { throw new Error('auth denied'); },
  });
  await assert.rejects(
    authFailResetPipe.start(root, { confirmed: true, mode: 'reset', confirmReset: true }),
    /auth denied/,
  );
  assert.equal((await authFailResetPipe.inspectExisting(root)).productCount, 2, 'failed authorization must not delete existing products');

  let resetTranscriptCalls = 0;
  const resetPipe = createWholeLivePipeline({
    productWorkflow: {
      status: async () => ({ transcription: { status: 'idle' }, discoveryReady: false }),
      plan: async (_r, req) => ({ enabled: true, req }),
      execute: async (_r, { plan }) => {
        if (plan.req.action === 'transcription') resetTranscriptCalls += 1;
      },
      wait: async () => {},
    },
    liveAnalysis: { view: async () => ({ transcription: { status: 'idle' }, analysis: { status: 'idle', stale: false } }) },
    discovery: { view: async () => ({ status: 'idle', stale: false }) },
    structurePlans,
  });
  await resetPipe.start(root, { confirmed: true, mode: 'reset', confirmReset: true });
  await resetPipe.wait(root);
  const resetStatus = await resetPipe.status(root);
  assert.equal(resetStatus.status, 'failed');
  const afterResetData = JSON.parse(await readFile(join(root, '.film/product-analysis.json'), 'utf8'));
  assert.equal(afterResetData.sources.length, 1, 'reset preserves video sources');
  assert.equal(afterResetData.products.length, 0, 'reset clears derived products');
  assert.equal(afterResetData.intervals.length, 0, 'reset clears derived intervals');
  assert.equal(afterResetData.candidates.length, 0, 'reset clears derived candidates');
  assert.ok(resetTranscriptCalls >= 1, 'reset triggers fresh pipeline from transcription');
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(join(root, '.film/ai-structure-plans')), false, 'reset clears derived structure plans directory');
});

test('1.4 reopening same live folder prefers existing analyzed project instead of opening empty duplicate', async () => {
  const folder = join(scratch, '1123直播');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'live.mp4'), 'synthetic-live-stream-bytes');
  const coordinate = async () => ({ task: null, coordinationId: 'a'.repeat(64) });
  const live = await inspectLiveFolder({ folder, initialize: true }, { coordinate });
  const first = await openLiveProject({ folder, videoPath: live.videos[0].path, requestId: 'open-first-m1' }, { coordinate });
  await writeProductAnalysis(first.project.path, {
    version: 1,
    sources: [{ id: 's1', assetPath: first.asset, durationMs: 60000 }],
    products: [{ id: 'p1', name: '豆浆', sourceIds: ['s1'] }],
    intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 60000 }],
    candidates: [],
  }, probe);
  // Create an empty same-name project in library so there are two projects; reopening folder must restore the analyzed one.
  await createProject('1123直播');
  const reopened = await openLiveProject({ folder, videoPath: live.videos[0].path, requestId: 'open-again-m1' }, { coordinate });
  assert.equal(reopened.reused, true);
  assert.equal(reopened.project.id, first.project.id);
});
