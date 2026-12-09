import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { AI_STRUCTURE_VERSION, aiStructurePrompt, createAiStructureRequest, validateAiStructureResponse } from './ai-structure.mjs';
import { flexibleInput, inspectAiPricedInput } from './ai-structure-priced.mjs';
import { buildInlineUnitAliasMap, decodeInlineRequestMeta, decodeInlineStructureValue, encodeInlineStructureRequest, INLINE_TRANSCRIPT_VERSION } from './ai-structure-inline.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { withReviewedStructurePlans } from './reviewed-structure-plans.mjs';
import { computeProjectPlanAudit } from './product-final-price.mjs';
import { adoptScopedLiveCache, buildScopedLiveCache, validateScopedLiveCache } from './scoped-live-cache.mjs';
import { sharedHash } from './shared-analysis.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/inline-structure-tests');

function richFixture() {
  const scope = { sourceId: 's', productId: 'p', intervalId: 'i1', startMs: 0, endMs: 80000 };
  const baseComp = { contract: 'complete-speech-v1', status: 'confirmed', requires: [], excludes: [], conditions: {}, openingPolicy: 'curated-openings-v1' };
  const cues = [
    { startMs: 0, endMs: 10000, text: '原价一百二十九，今天破价只要五十九。' },
    { startMs: 10000, endMs: 21000, text: '因为包装微瑕才收这个价，头层牛皮防滑大底。' },
    { startMs: 21000, endMs: 26000, text: '防水防滑实测看细节，' },
    { startMs: 26000, endMs: 31000, text: '穿三年不坏。' },
    { startMs: 31000, endMs: 41000, text: '今天只要三十九块钱发两瓶。' },
    { startMs: 41000, endMs: 51000, text: '需要的直接点击一号链接拍下。' },
  ];
  const candidates = [
    {
      id: 'cand-old-price', sourceId: 's', productId: 'p', intervalId: 'i1', startMs: 0, endMs: 10000,
      text: '原价一百二十九，今天破价只要五十九。', cueRange: [10, 10], tags: ['钩子', '价格机制'],
      details: {
        composition: { ...baseComp, roles: ['hook', 'price'], price: { kind: 'superseded', evidence: [10], replacedBy: ['cand-new-price'] }, emotionHook: true, priceComparison: true, opening: { group: 'price-hook', followup: '交代现价与材质' }, conditions: { 规格: '单双' } },
        review: ['检查价格承接'],
      },
    },
    {
      id: 'cand-core-trimmed', sourceId: 's', productId: 'p', intervalId: 'i1', startMs: 11000, endMs: 21000,
      text: '头层牛皮防滑大底。', cueRange: [11, 11], tags: ['产品介绍', '卖点'],
      details: {
        composition: { ...baseComp, roles: ['intro', 'core'], requires: ['cand-old-price'] },
        granularity: { physicalCut: { mode: 'split-long-sentence', sourceStartMs: 10000, sourceEndMs: 21000, sourceText: '因为包装微瑕才收这个价，头层牛皮防滑大底。', cutStartMs: 11000, cutEndMs: 21000, cutText: '头层牛皮防滑大底。' } },
        visualTag: { shotScale: 'closeup', actionDemo: true, productCloseup: true, whiteboardEvent: { usableAsPriceOrCtaClip: true, actionType: 'explicit_whiteboard_price', whiteboardPrice: 39, whiteboardText: '39元两瓶' } },
      },
    },
    {
      id: 'cand-core-2', sourceId: 's', productId: 'p', intervalId: 'i1', startMs: 21000, endMs: 31000,
      text: '防水防滑实测看细节，穿三年不坏。', cueRange: [12, 13], tags: ['卖点'],
      details: { composition: { ...baseComp, roles: ['core'], excludes: ['cand-old-price'] } },
    },
    {
      id: 'cand-new-price', sourceId: 's', productId: 'p', intervalId: 'i1', startMs: 31000, endMs: 41000,
      text: '今天只要三十九块钱发两瓶。', cueRange: [14, 14], tags: ['价格机制', '福利机制'],
      details: { composition: { ...baseComp, roles: ['price', 'offer'], price: { kind: 'current', evidence: [14] } } },
    },
    {
      id: 'cand-buy', sourceId: 's', productId: 'p', intervalId: 'i1', startMs: 41000, endMs: 51000,
      text: '需要的直接点击一号链接拍下。', cueRange: [15, 15], tags: ['行动指令'],
      details: { composition: { ...baseComp, roles: ['purchase'] } },
    },
  ];
  return {
    source: { id: 's', assetPath: 'assets/live.mp4', durationMs: 80000 },
    context: scope,
    scope,
    visibility: 'local',
    analysisVersion: 'v-inline',
    semanticVersion: 'sem-inline',
    localIntervalIds: { 'cand-old-price': 'i1', 'cand-core-trimmed': 'i1', 'cand-core-2': 'i2', 'cand-new-price': 'i2', 'cand-buy': 'i2' },
    engineInput: {
      scope,
      sourceIdentity: 'synthetic-inline',
      candidates,
      cues,
      words: [
        { startMs: 10000, endMs: 11000, text: '因为包装微瑕才收这个价，' },
        { startMs: 11000, endMs: 21000, text: '头层牛皮防滑大底。' },
      ],
      cueIndices: [10, 11, 12, 13, 14, 15],
      legacyUnboundedSingleCut: true,
    },
    issues: [],
  };
}

test('v14 encodes single annotated timeline with short IDs while keeping v13 and v12 distinct', () => {
  assert.equal(AI_STRUCTURE_VERSION, INLINE_TRANSCRIPT_VERSION);
  assert.equal(AI_STRUCTURE_VERSION, 'ai-structure-plans-v14');
  const input = richFixture();

  const v14Req = createAiStructureRequest(input, {
    previous: [['cand-old-price', 'cand-core-trimmed', 'cand-new-price', 'cand-buy']],
  });
  const v14Body = JSON.parse(v14Req.input);
  assert.equal(v14Req.system, aiStructurePrompt('ai-structure-plans-v14'));
  assert.notEqual(v14Req.system, aiStructurePrompt('ai-structure-plans-v13'));
  assert.equal(Object.hasOwn(v14Body, 'units'), false);
  assert.equal(Object.hasOwn(v14Body, 'transcript'), false);
  assert.equal(typeof v14Body.timeline, 'string');
  assert.match(v14Body.timeline, /=== I0 ===/);
  assert.match(v14Body.timeline, /=== I1 ===/);
  assert.match(v14Body.timeline, /10\|原价一百二十九，今天破价只要五十九。/);
  assert.match(v14Body.timeline, /<U0 10s @0 hook,price emo cmp pr=superseded\(10\)->U3 open=\{"followup":"交代现价与材质"\} cond=\{"规格":"单双"\} note=\["检查价格承接"\] c=10>/);
  assert.match(v14Body.timeline, /<U1 10s @11 intro,core [PS] req=U0 vt=closeup,act,cu,wb\(explicit_whiteboard_price:39:39元两瓶\)> :: 头层牛皮防滑大底。/);
  assert.match(v14Body.timeline, /<U2 10s @21 core [PS] excl=U0 c=12-13>/);
  assert.match(v14Body.timeline, /<U3 10s @31 price,offer pr=current\(14\) c=14>/);
  assert.doesNotMatch(v14Body.timeline, /<U4 [^>]*\bc=/);
  assert.deepEqual(v14Body.openingIds, ['U0']);
  assert.deepEqual(v14Body.previous, [['U0', 'U1', 'U3', 'U4']]);
  assert.deepEqual(decodeInlineRequestMeta(input.engineInput, v14Body).openingIds, ['cand-old-price']);

  const v13Req = createAiStructureRequest(input, { version: 'ai-structure-plans-v13' });
  assert.equal(v13Req.system, aiStructurePrompt('ai-structure-plans-v13'));
  assert.equal(JSON.parse(v13Req.input).timeline, v14Body.timeline);

  const v12Req = createAiStructureRequest(input, { version: 'ai-structure-plans-v12' });
  const v12Body = JSON.parse(v12Req.input);
  assert.equal(Object.hasOwn(v12Body, 'timeline'), false);
  assert.equal(v12Body.units.length, 5);
  assert.equal(v12Body.transcript.length, 6);
});

test('alias map shifts prefix to avoid collision when candidate IDs match U\\d+', () => {
  const map = buildInlineUnitAliasMap([{ id: 'U0' }, { id: 'U2' }, { id: 'real-3' }]);
  assert.equal(map.prefix, 'X');
  assert.equal(map.toAlias('U0'), 'X0');
  assert.equal(map.toReal('X0'), 'U0');
  assert.equal(map.toReal('U0'), 'U0');
});

test('v14 response and cross-round priceAudits decode short IDs cleanly to canonical IDs (and v13 stays strict)', () => {
  const input = richFixture();
  const res = validateAiStructureResponse(input, {
    schema: 'ai-structure-plans-v14',
    prices: [
      { id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] },
      { id: 'U3', kind: 'current', evidence: [14] },
    ],
    plans: [['U0', 'U1', 'U3', 'U4']],
  }, {
    priceAudits: [[
      { id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] },
      { id: 'U3', kind: 'current', evidence: [14] },
    ]],
  });
  assert.equal(res.plans.length, 1);
  assert.equal(res.plans[0].version, 'ai-structure-plans-v14');
  assert.deepEqual(res.sequences, [['cand-old-price', 'cand-core-trimmed', 'cand-new-price', 'cand-buy']]);
  assert.deepEqual(res.plans[0].clips.map(c => c.candidateId), ['cand-old-price', 'cand-core-trimmed', 'cand-new-price', 'cand-buy']);
  assert.deepEqual(res.plans[0].priceReview.map(p => p.id), ['cand-old-price', 'cand-new-price']);
  const resV13 = validateAiStructureResponse(input, {
    schema: 'ai-structure-plans-v13',
    prices: [{ id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] }, { id: 'U3', kind: 'current', evidence: [14] }],
    plans: [['U0', 'U1', 'U3', 'U4']],
  });
  assert.equal(resV13.plans[0].version, 'ai-structure-plans-v13');
});

test('createAiStructurePlans executes v14 retry feedback and reuses saved v12 & v13 local tasks with 0 calls', async t => {
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(async () => { assert.ok(resolve(root).startsWith(base + sep)); await rm(root, { recursive: true, force: true }); });
  const input = richFixture();
  const requests = [];
  const service = createAiStructurePlans({
    readInput: async () => structuredClone(input),
    modelIdentity: async () => ({ provider: 'mock', model: 'mock-v13', endpoint: 'https://mock.invalid' }),
    modelClient: async req => {
      const body = JSON.parse(req.input);
      requests.push(body);
      return {
        schema: 'ai-structure-plans-v14',
        prices: requests.length === 1
          ? [{ id: 'U3', kind: 'current', evidence: [14] }]
          : [{ id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] }, { id: 'U3', kind: 'current', evidence: [14] }],
        plans: [['U0', 'U1', 'U3', 'U4']],
      };
    },
  });
  const s0 = await service.status(root, input.scope);
  await service.generate(root, { ...input.scope, confirmed: true, confirmationId: s0.confirmation.id });
  await service.wait();
  const failed = await service.status(root, input.scope);
  assert.equal(failed.status, 'failed');
  const retryPreview = await service.retry(root, { ...input.scope, taskKey: failed.taskKey });
  await service.retry(root, { ...input.scope, taskKey: failed.taskKey, confirmed: true, confirmationId: retryPreview.confirmation.id });
  await service.wait();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].feedback.at(-1).missingIds, ['U0']);
  const done = await service.status(root, input.scope);
  assert.equal(done.status, 'complete');
  assert.equal(done.version, 'ai-structure-plans-v14');
  assert.deepEqual(done.plans[0].clips.map(c => c.candidateId), ['cand-old-price', 'cand-core-trimmed', 'cand-new-price', 'cand-buy']);

  // Seed a v12 result in another clean dir and confirm zero-call reuse
  const rootV12 = await mkdtemp(join(base, 'v12-'));
  t.after(() => rm(rootV12, { recursive: true, force: true }));
  const v12Input = flexibleInput(input, 'ai-structure-plans-v12');
  const v12Key = sharedHash({
    kind: 'ai-structure-plans-v12',
    prompt: aiStructurePrompt('ai-structure-plans-v12'),
    analysis: v12Input.analysisVersion,
    semantic: v12Input.semanticVersion,
    input: inspectAiPricedInput(v12Input.engineInput).inputHash,
    visibility: v12Input.visibility,
  });
  const v12Req = createAiStructureRequest(v12Input, { version: 'ai-structure-plans-v12' });
  const v12Value = {
    schema: 'ai-structure-plans-v12',
    prices: [{ id: 'cand-old-price', kind: 'superseded', evidence: [10, 14], replacedBy: ['cand-new-price'] }, { id: 'cand-new-price', kind: 'current', evidence: [14] }],
    plans: [['cand-old-price', 'cand-core-trimmed', 'cand-new-price', 'cand-buy']],
  };
  await mkdir(join(rootV12, '.film/ai-structure-plans'), { recursive: true });
  await writeFile(join(rootV12, '.film/ai-structure-plans', `${v12Key}.json`), JSON.stringify({
    key: v12Key, version: 'ai-structure-plans-v12', sourceId: input.source.id,
    rounds: [{ status: 'complete', submitted: true, request: v12Req, response: v12Value, result: validateAiStructureResponse(v12Input, v12Value) }],
  }));
  const readerV13 = createAiStructurePlans({
    readInput: async () => structuredClone(input),
    modelIdentity: async () => ({ provider: 'mock', model: 'mock-v12', endpoint: 'https://mock.invalid' }),
    modelClient: async () => { throw Error('must reuse saved v12 without calling model'); },
  });
  const reused = await readerV13.status(rootV12, input.scope);
  assert.equal(reused.status, 'complete');
  assert.equal(reused.version, 'ai-structure-plans-v12');
  assert.equal(reused.currentRulesVersion, 'ai-structure-plans-v14');
  assert.equal(reused.plans.length, 1);

  // Saved v13 task also reuses with 0 calls and preserves exact v13 version under default v14 reader
  const rootV13 = await mkdtemp(join(base, 'v13-'));
  t.after(() => rm(rootV13, { recursive: true, force: true }));
  const v13Input = flexibleInput(input, 'ai-structure-plans-v13');
  const v13Key = sharedHash({
    kind: 'ai-structure-plans-v13',
    prompt: aiStructurePrompt('ai-structure-plans-v13'),
    analysis: v13Input.analysisVersion,
    semantic: v13Input.semanticVersion,
    input: inspectAiPricedInput(v13Input.engineInput).inputHash,
    visibility: v13Input.visibility,
  });
  const v13Req = createAiStructureRequest(v13Input, { version: 'ai-structure-plans-v13' });
  const v13Value = {
    schema: 'ai-structure-plans-v13',
    prices: [{ id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] }, { id: 'U3', kind: 'current', evidence: [14] }],
    plans: [['U0', 'U1', 'U3', 'U4']],
  };
  await mkdir(join(rootV13, '.film/ai-structure-plans'), { recursive: true });
  await writeFile(join(rootV13, '.film/ai-structure-plans', `${v13Key}.json`), JSON.stringify({
    key: v13Key, version: 'ai-structure-plans-v13', sourceId: input.source.id,
    rounds: [{ status: 'complete', submitted: true, request: v13Req, response: v13Value, result: validateAiStructureResponse(v13Input, v13Value) }],
  }));
  const reusedV13 = await readerV13.status(rootV13, input.scope);
  assert.equal(reusedV13.status, 'complete');
  assert.equal(reusedV13.version, 'ai-structure-plans-v13');
  assert.equal(reusedV13.currentRulesVersion, 'ai-structure-plans-v14');
  assert.equal(reusedV13.plans.length, 1);
});

test('scoped-live-cache validates and adopts both saved v12 and new v13 snapshots', async t => {
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'scoped-'));
  t.after(async () => { assert.ok(resolve(root).startsWith(base + sep)); await rm(root, { recursive: true, force: true }); });
  const source = { id: 's-v12', assetPath: 'assets/source.mp4', durationMs: 6000 };
  const product = { id: 'p-1', name: '测试品', sourceIds: [source.id] };
  const interval = { id: 'i-1', sourceId: source.id, productId: product.id, startMs: 0, endMs: 3000 };
  const candidate = { id: 'c-local', sourceId: source.id, productId: product.id, intervalId: interval.id, startMs: 0, endMs: 2000, text: '今天只要十元', tags: ['钩子', '价格机制', '行动指令'], cueRange: [0, 0], runId: 'run-v12', origin: 'ai-text', version: 'text-structure-v2' };
  const { runId, ...baseCand } = candidate;
  await mkdir(join(root, 'assets'));
  await mkdir(join(root, '.film/ai-structure-plans'), { recursive: true });
  await mkdir(join(root, '.film/product-discovery'), { recursive: true });
  await mkdir(join(root, '.film/live-analysis'), { recursive: true });
  await writeFile(join(root, source.assetPath), 'synthetic bytes');
  await writeFile(join(root, '.film/product-analysis.json'), JSON.stringify({ version: 1, sources: [source], products: [product], intervals: [interval], candidates: [candidate], discoveryApplied: [{ sourceId: source.id, runId: 'd1' }] }));
  await writeFile(join(root, '.film/product-discovery', `${sharedHash(JSON.stringify(source.id))}.json`), JSON.stringify({ sourceId: source.id, runs: [{ id: 'd1', status: 'complete', proposal: { sourceId: source.id, products: [product], intervals: [interval] } }] }));
  await writeFile(join(root, '.film/live-analysis', `${sharedHash(source.id)}.json`), JSON.stringify({ analyses: { [interval.id]: { status: 'complete', currentRunId: runId } }, attempts: { [runId]: { id: runId, status: 'complete', windows: [{ status: 'complete', output: { candidates: [baseCand], issues: [] } }] } } }));
  const publicCandId = `cue-${sharedHash([candidate.cueRange, candidate.startMs, candidate.endMs, candidate.text]).slice(0, 24)}`;
  const planV12 = { id: 'legacy-v12-plan', version: 'ai-structure-plans-v12', scope: { sourceId: source.id, productId: product.id, intervalId: interval.id, startMs: 0, endMs: 3000 }, durationMs: 2000 / 1.3, sourceDurationMs: 2000, speed: 1.3, durationVariant: 'short', coreIds: [], coreLabels: {}, clips: [{ ...candidate, assetPath: source.assetPath, candidateId: candidate.id, roles: ['hook', 'price', 'purchase'], coreIds: [] }], priceReview: [{ id: candidate.id, kind: 'current', evidence: [0] }] };
  const originalPlan = { ...planV12, scope: { ...planV12.scope, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' }, clips: planV12.clips.map(c => ({ ...c, candidateId: publicCandId })), priceReview: [{ ...planV12.priceReview[0], id: publicCandId }] };
  const taskKey = 'b'.repeat(64);
  await writeFile(join(root, '.film/ai-structure-plans', `${taskKey}.json`), JSON.stringify({ key: taskKey, sourceId: source.id, version: 'ai-structure-plans-v12', rounds: [{ status: 'complete', receipt: { httpStatus: 200 }, result: { plans: [originalPlan] } }] }));

  const v12Payload = await buildScopedLiveCache(root, { sourceId: source.id, productIds: [product.id], results: [{ productId: product.id, plans: [planV12] }] });
  assert.equal(validateScopedLiveCache(v12Payload).plans[0].version, 'ai-structure-plans-v12');

  const destRoot = await mkdtemp(join(base, 'scoped-dest-'));
  t.after(() => rm(destRoot, { recursive: true, force: true }));
  const dest = { id: 'dest-src', assetPath: 'assets/dest.mp4', durationMs: 6000 };
  await mkdir(join(destRoot, 'assets'));
  await mkdir(join(destRoot, '.film'));
  await writeFile(join(destRoot, dest.assetPath), 'synthetic bytes');
  const empty = { version: 1, sources: [dest], products: [{ id: 'placeholder', name: 'x', sourceIds: [dest.id] }], intervals: [], candidates: [] };
  await writeFile(join(destRoot, '.film/product-analysis.json'), JSON.stringify(empty));
  const adopted = await adoptScopedLiveCache(destRoot, dest.id, v12Payload, { expectedAnalysis: empty, probeSource: async () => ({ duration: 6 }) });
  assert.equal(adopted.plans[0].version, 'ai-structure-plans-v12');
  assert.equal(adopted.plans[0].id, 'legacy-v12-plan');
  assert.deepEqual(decodeInlineStructureValue(richFixture().engineInput, { schema: 'ai-structure-plans-v13', plans: [['cand-old-price']] }).plans, [['cand-old-price']]);

  // Actual status reopen under default & explicit saved rulesVersion/taskKey must return cached v12 with 0 model calls!
  const readerSvc = createAiStructurePlans({ modelClient: async () => { throw Error('scoped cache reopen must not call model'); } });
  const cacheScope = { sourceId: dest.id, productId: adopted.plans[0].scope.productId, intervalId: adopted.plans[0].scope.intervalId };
  const defaultOpen = await readerSvc.status(destRoot, cacheScope);
  assert.equal(defaultOpen.status, 'complete');
  assert.equal(defaultOpen.version, 'ai-structure-plans-v12');
  assert.equal(defaultOpen.currentRulesVersion, 'ai-structure-plans-v14');
  assert.deepEqual(defaultOpen.savedVersions, [{ version: 'ai-structure-plans-v12', taskKey: defaultOpen.taskKey }]);
  assert.equal(defaultOpen.plans[0].id, adopted.plans[0].id);
  const explicitReopen = await readerSvc.status(destRoot, { ...cacheScope, rulesVersion: defaultOpen.version, taskKey: defaultOpen.taskKey });
  assert.equal(explicitReopen.taskKey, defaultOpen.taskKey);
  assert.equal(explicitReopen.plans[0].id, adopted.plans[0].id);
});

test('codex regressions: exhaustive alias prefix, ms precision, grouped plans, feedback remap, lookupRequest, shared review, and malformed price audit', async t => {
  // 1) Prefix exhaustion & collision-free decode when all default prefixes are taken
  const occupied = buildInlineUnitAliasMap([{ id: 'U0' }, { id: 'X0' }, { id: 'K0' }, { id: 'U_0' }, { id: 'X_0' }, { id: 'UNIT_0' }]);
  assert.equal(occupied.prefix, 'UNIT_0_');
  assert.equal(occupied.toAlias('U0'), 'UNIT_0_0');
  assert.equal(occupied.toReal('UNIT_0_0'), 'U0');
  assert.equal(occupied.toReal('UNIT_0'), 'UNIT_0');

  // 2) Short ID prose & structured feedback round-trip + siblingExclusion decode
  const shortUnits = [{ id: 'p', roles: ['hook'] }, { id: 'p1', roles: ['price'] }];
  const encReq = JSON.parse(encodeInlineStructureRequest({
    rules: {}, units: shortUnits, transcript: [[0, 'a']], engineInput: { candidates: shortUnits },
    variable: {
      openingIds: ['p'],
      siblingExclusion: { p: { excludedIds: ['p1'], exemptPriceAnchorId: 'p1' } },
      feedback: [{
        code: 'AI_PRICE_AUDIT_INCOMPLETE', openingId: 'p', missingIds: ['p1'],
        message: '上次 prices 漏掉 p1。请核对 prices p1 plans',
      }],
    },
  }).input);
  assert.equal(encReq.feedback[0].openingId, 'U0');
  assert.deepEqual(encReq.feedback[0].missingIds, ['U1']);
  assert.equal(encReq.feedback[0].message, '上次 prices 漏掉 U1。请核对 prices U1 plans');
  const decMeta = decodeInlineRequestMeta({ candidates: shortUnits }, encReq);
  assert.equal(decMeta.feedback[0].openingId, 'p');
  assert.deepEqual(decMeta.feedback[0].missingIds, ['p1']);
  assert.equal(decMeta.feedback[0].message, '上次 prices 漏掉 p1。请核对 prices p1 plans');
  assert.deepEqual(decMeta.siblingExclusion.p, { excludedIds: ['p1'], exemptPriceAnchorId: 'p1' });

  // 3) Grouped response normalization & millisecond precision (9510ms / @11.49 preserved without 0.1s loss)
  const inp = richFixture();
  inp.engineInput.candidates[1].startMs = 11490; inp.engineInput.candidates[1].endMs = 21000;
  inp.engineInput.candidates[1].details.granularity.physicalCut.cutStartMs = 11490;
  inp.engineInput.candidates[1].details.granularity.physicalCut.cutEndMs = 21000;
  inp.engineInput.words = [{ startMs: 10000, endMs: 11490, text: '因为包装微瑕才收这个价，' }, { startMs: 11490, endMs: 21000, text: '头层牛皮防滑大底。' }];
  const preciseReq = JSON.parse(createAiStructureRequest(inp).input);
  assert.match(preciseReq.timeline, /<U1 9\.51s @11\.49 /);
  const grouped = validateAiStructureResponse(inp, {
    schema: 'ai-structure-plans-v13',
    prices: [{ id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] }, { id: 'U3', kind: 'current', evidence: [14] }],
    plans: [[['U0', 'U1', 'U3', 'U4']]],
  });
  assert.equal(grouped.plans.length, 1);

  // 4) Oversized v12 request error carries non-enumerable lookupRequest so lookupOnly works cleanly
  const padded = structuredClone(richFixture());
  padded.engineInput.cues[2].text = `防水防滑实测看细节${'好'.repeat(40000)}，`;
  padded.engineInput.candidates[2].text = padded.engineInput.cues[2].text + padded.engineInput.cues[3].text;
  assert.throws(() => createAiStructureRequest(padded, { version: 'ai-structure-plans-v12' }), err => err.code === 'AI_STRUCTURE_INPUT_TOO_LARGE' && Boolean(err.lookupRequest?.input));

  // 5) Shared review trims resolve semanticReview.entries + malformed raw prices do not crash project audit
  await mkdir(base, { recursive: true });
  const revRoot = await mkdtemp(join(base, 'rev-'));
  const remote = await mkdtemp(join(base, 'remote-'));
  t.after(async () => { await rm(revRoot, { recursive: true, force: true }); await rm(remote, { recursive: true, force: true }); });
  await mkdir(join(remote, 'reviewed-structures'), { recursive: true });
  await mkdir(join(revRoot, '.film/ai-structure-plans'), { recursive: true });
  const sharedInp = flexibleInput(richFixture(), 'ai-structure-plans-v13');
  sharedInp.visibility = 'shared';
  sharedInp.engineInput.candidates.forEach(c => { if (c.id === 'cand-core-2') c.details = {}; });
  sharedInp.engineInput.semanticReview = { version: 1, entries: richFixture().engineInput.candidates.map(c => ({ ...c.details.composition, excludes: [], candidateId: c.id })) };
  const shReq = createAiStructureRequest(sharedInp);
  const shReply = { schema: 'ai-structure-plans-v13', prices: [{ id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] }, { id: 'U3', kind: 'current', evidence: [14] }], plans: [['U0', 'U1', 'U2', 'U3', 'U4']] };
  const shResult = validateAiStructureResponse(sharedInp, shReply, { expectedVersion: 'ai-structure-plans-v13' });
  const shKey = 'c'.repeat(64);
  const round = { status: 'complete', descriptor: { taskKey: 't-shared' }, request: shReq, response: shReply, result: shResult };
  await writeFile(join(remote, 'reviewed-structures', `${shKey}.json`), JSON.stringify({
    schema: 'reviewed-structure-trims-v1', key: shKey, version: 'ai-structure-plans-v13', sourceIdentity: sharedInp.engineInput.sourceIdentity, analysisVersion: sharedInp.analysisVersion,
    edits: [{ parentTask: 't-shared', responseHash: sharedHash(shReply), row: 0, retained: ['U0', 'U1', 'U3', 'U4'] }],
  }));
  const reviewedState = await withReviewedStructurePlans(
    { root: revRoot, key: shKey, version: 'ai-structure-plans-v13', input: sharedInp, saved: { rounds: [round] } },
    { coverage: { perOpening: [{ openingId: 'cand-old-price', savedCount: 1, distinctCount: 1 }] }, plans: shResult.plans, issues: [], usablePlanIds: shResult.plans.map(p => p.id) },
    { layoutLocation: async () => ({ directory: remote, sourceIdentity: sharedInp.engineInput.sourceIdentity }) },
    () => shResult.sequences, r => r.response, (m, rep, req, prev) => validateAiStructureResponse(m.input, rep, { previous: prev }),
  );
  assert.equal(reviewedState.plans.length, 2);

  const analysisDoc = {
    version: 1, sources: [sharedInp.source], products: [{ id: 'p', name: 'P', sourceIds: ['s'] }], intervals: [{ id: 'i1', sourceId: 's', productId: 'p', startMs: 0, endMs: 80000 }], candidates: sharedInp.engineInput.candidates,
  };
  await writeFile(join(revRoot, '.film/ai-structure-plans', `${shKey}.json`), JSON.stringify({
    version: 'ai-structure-plans-v13', key: shKey, sourceId: 's', rounds: [{ status: 'failed', openingIds: ['cand-old-price'], error: 'bad reply', response: { schema: 'ai-structure-plans-v13', prices: 'invalid', plans: [] } }],
  }));
  const audit = await computeProjectPlanAudit(revRoot, analysisDoc);
  assert.match(audit.p.reason, /bad reply/);

  // 6) Suppress stale window-local pr evidence & retry AI_PRICE_SELF_EVIDENCE end-to-end with short IDs
  const staleInp = richFixture();
  staleInp.engineInput.candidates[3].details.composition.price = { kind: 'current', evidence: [0] };
  const staleBody = JSON.parse(createAiStructureRequest(staleInp).input);
  assert.match(staleBody.timeline, /<U3 10s @31 price,offer pr=current c=14>/);

  const retryRoot = await mkdtemp(join(base, 'self-ev-retry-'));
  t.after(() => rm(retryRoot, { recursive: true, force: true }));
  const retryInp = richFixture();
  const calls = [];
  const svc = createAiStructurePlans({
    readInput: async () => retryInp,
    modelIdentity: 'test',
    modelClient: async args => {
      const body = JSON.parse(args.input);
      calls.push(body);
      return {
        schema: 'ai-structure-plans-v14',
        prices: [
          { id: 'U0', kind: 'superseded', evidence: [10, 14], replacedBy: ['U3'] },
          { id: 'U3', kind: 'current', evidence: [calls.length === 1 ? 15 : 14] },
        ],
        plans: [['U0', 'U1', 'U3', 'U4']],
      };
    },
  });
  const st0 = await svc.status(retryRoot, { ...retryInp.scope, rulesVersion: AI_STRUCTURE_VERSION });
  await svc.generate(retryRoot, { ...retryInp.scope, rulesVersion: AI_STRUCTURE_VERSION, confirmed: true, confirmationId: st0.confirmation.id });
  await svc.wait();
  const failed = await svc.status(retryRoot, { ...retryInp.scope, rulesVersion: AI_STRUCTURE_VERSION });
  assert.equal(failed.status, 'failed');
  const prev = await svc.retry(retryRoot, { ...retryInp.scope, rulesVersion: AI_STRUCTURE_VERSION, taskKey: failed.taskKey });
  await svc.retry(retryRoot, { ...retryInp.scope, rulesVersion: AI_STRUCTURE_VERSION, taskKey: failed.taskKey, confirmed: true, confirmationId: prev.confirmation.id });
  await svc.wait();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].feedback.at(-1).code, 'AI_PRICE_SELF_EVIDENCE');
  assert.deepEqual(calls[1].feedback.at(-1).items, [{ id: 'U3', cueRange: [14, 14], cited: [15] }]);
  const done = await svc.status(retryRoot, { ...retryInp.scope, rulesVersion: AI_STRUCTURE_VERSION });
  assert.equal(done.complete, true);
  assert.equal(done.plans.length, 1);
});
