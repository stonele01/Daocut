import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { createAiStructureRequest, validateAiStructureResponse, AI_STRUCTURE_VERSION } from './ai-structure.mjs';
import { aiStructurePrompt } from './ai-structure.mjs';
import { flexibleInput, getAiPricedCoverage, inspectAiPricedInput, WHOLE_LIVE_VERSION } from './ai-structure-priced.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { sharedHash } from './shared-analysis.mjs';

function fixture() {
  const rows = [
    ['今天介绍这款防脱洗发水', ['intro']],
    ['洗完头发蓬松，适合头皮出油的人', ['core']],
    ['今天69元一瓶，两瓶138', ['price']],
    ['今天六十九一瓶的，手速快只要三十九，一瓶39', ['price']],
    ['两瓶39加39是78，今天两瓶改成59，一瓶39', ['price']],
    ['想要的朋友现在就拍', ['purchase']],
    ['洗完梳起来顺滑，不容易打结', ['core']],
    ['清洗时泡沫细密，容易冲洗', ['core']],
    ['草本成分，味道清新', ['core']],
    ['需要的朋友点一号链接拍', ['purchase']],
  ];
  const scope = { sourceId: 's', productId: 'p', intervalId: 'i', startMs: 0, endMs: 100000 };
  const cues = rows.map(([text], index) => ({ text, startMs: index * 10000, endMs: (index + 1) * 10000 }));
  const candidates = rows.map(([, roles], index) => ({ ...cues[index], ...scope, startMs: cues[index].startMs, endMs: cues[index].endMs,
    id: `c${index}`, cueRange: [120 + index, 120 + index], tags: [], details: { composition: {
      contract: 'complete-speech-v1', status: 'confirmed', roles, requires: [], excludes: [], conditions: {},
      ...(roles.includes('price') ? { price: { kind: 'current', evidence: [0] } } : {}),
      openingPolicy: 'curated-openings-v1', ...(index === 0 ? { opening: { group: '防脱产品介绍', followup: '说明适合谁及价格' } } : {}),
    } } }));
  return { source: { id: 's', assetPath: 'assets/test.mp4' }, scope, context: scope, visibility: 'local',
    engineInput: { scope, sourceIdentity: 'fixture', cues, cueIndices: cues.map((_, index) => 120 + index), candidates, legacyUnboundedSingleCut: true }, issues: [] };
}
const prices = [
  { id: 'c2', kind: 'superseded', evidence: [122, 123, 124], replacedBy: ['c3', 'c4'] },
  { id: 'c3', kind: 'current', evidence: [123] },
  { id: 'c4', kind: 'current', evidence: [124] },
];
const validate = (input, plans, extra = {}, options) => validateAiStructureResponse(input, { schema: AI_STRUCTURE_VERSION, prices, plans, ...extra }, options);

test('the current rule accepts three selling points within 30–40 seconds and keeps v9 strict', () => {
  // v12 Golden 5-Stage: all selling points (c1, c6, c7) precede the transaction price (c4), purchase closes.
  const input = fixture(), route = ['c0', 'c1', 'c6', 'c7', 'c4', 'c9'];
  for (const list of [input.engineInput.cues, input.engineInput.candidates]) {
    for (const [index, cue] of list.entries()) {
      cue.startMs = index * 8500;
      cue.endMs = cue.startMs + 6500;
    }
  }
  const first = input.engineInput.candidates[0], firstCue = input.engineInput.cues[0];
  const last = input.engineInput.candidates[9], lastCue = input.engineInput.cues[9];
  const setSpan = (candidate, cue, duration) => { candidate.endMs = cue.endMs = cue.startMs + duration; };
  const v10 = 'ai-structure-plans-v10';
  const validateV10 = (inp, plans) => validateAiStructureResponse(inp, { schema: v10, prices, plans });
  assert.equal(validate(input, [route]).plans[0]?.durationMs, 30000);
  const historical = 'ai-structure-plans-v9';
  assert.equal(validateAiStructureResponse(input, { schema: historical, prices, plans: [route] }).plans.length, 0);
  assert.equal(JSON.parse(createAiStructureRequest(input, { version: historical }).input).rules.maxCoreUnits, 2);
  const request = createAiStructureRequest(input);
  assert.equal(Object.hasOwn(JSON.parse(request.input).rules, 'maxCoreUnits'), false);
  assert.match(request.system, /优先.{0,12}1～2/);
  setSpan(first, firstCue, 6499);
  assert.ok(validateV10(input, [route]).issues.some(i => i.code === 'AI_ORDER_DURATION'));
  setSpan(first, firstCue, 6500);
  setSpan(last, lastCue, 19500);
  assert.equal(validate(input, [route]).plans[0]?.durationMs, 40000);
  setSpan(last, lastCue, 19501);
  assert.ok(validate(input, [route]).issues.some(i => i.code === 'AI_ORDER_DURATION'));
  setSpan(last, lastCue, 6500);
  assert.equal(validate(input, [['c0','c1','c6','c7','c2','c5']]).plans.length, 0, 'superseded quote only');
  assert.equal(validate(input, [['c0','c1','c6','c7','c4','c8']]).plans.length, 0, 'missing required purchase close');
  assert.equal(validate(input, [route, route]).plans.length, 1, 'one route per duplicate');
});

test('missing price retry sends precise feedback once, preserves raw history, and another computer imports it without a call', async t => {
  const base = resolve(import.meta.dirname, '../../../../.tmp/priced-retry'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(async () => { assert.ok(resolve(root).startsWith(base + sep)); await rm(root, { recursive: true, force: true }); });
  const input = fixture(); input.visibility = 'shared';
  const results = new Map(), descriptors = new Map(), calls = [];
  const shared = {
    validateSource: async () => {},
    prepareExisting: async (_root, _source, artifact) => {
      const taskKey = sharedHash(artifact.payload), descriptor = { taskKey, dataHash: taskKey, catalog: { action: artifact.action, scope: artifact.scope }, mode: results.has(taskKey) ? 'reuse' : 'publish' };
      descriptors.set(taskKey, descriptor); return descriptor;
    },
    acquire: async () => ({ attemptId: 'test' }), fail: async () => {},
    complete: async (_root, descriptor, _attempt, payload) => results.set(descriptor.taskKey, structuredClone(payload)),
    history: async () => ({ results: [...results.keys()].map(taskKey => ({ taskKey, catalog: descriptors.get(taskKey).catalog, result: { sha256: taskKey } })) }),
    historicalArtifact: async (_root, _source, taskKey) => ({ descriptor: descriptors.get(taskKey), result: { sha256: taskKey }, snapshot: { dataHash: taskKey, payload: results.get(taskKey) } }),
    read: async (_root, descriptor) => ({ payload: results.get(descriptor.taskKey) }),
  };
  const modelClient = async args => {
    calls.push({ system: args.system, body: JSON.parse(args.input) });
    return { schema: AI_STRUCTURE_VERSION, prices: calls.length === 1 ? prices.slice(1) : prices, plans: [['c0', 'c1', 'c4', 'c5']] };
  };
  const options = { readInput: async () => input, sharedAnalysis: shared, modelIdentity: 'test', modelClient };
  const service = createAiStructurePlans(options), selection = { ...input.scope, rulesVersion: AI_STRUCTURE_VERSION };
  const initial = await service.status(root, selection);
  await service.generate(root, { ...selection, confirmed: true, confirmationId: initial.confirmation.id }); await service.wait();
  const failed = await service.status(root, selection); assert.equal(failed.status, 'failed'); assert.equal(failed.plans.length, 0);
  const file = join(root, '.film/ai-structure-plans', failed.taskKey + '.json'), before = JSON.parse(await readFile(file, 'utf8'));
  const request = { ...selection, taskKey: failed.taskKey }, preview = await service.retry(root, request);
  assert.equal(calls.length, 1); assert.equal(preview.confirmation.requestCount, 1);
  const submitted = { ...request, confirmed: true, confirmationId: preview.confirmation.id };
  await Promise.all([service.retry(root, submitted), service.retry(root, submitted)]); await service.wait();
  assert.equal(calls.length, 2); assert.equal(calls[1].system, calls[0].system);
  const feedback = calls[1].body.feedback.at(-1); assert.equal(feedback.code, 'AI_PRICE_AUDIT_INCOMPLETE'); assert.deepEqual(feedback.missingIds, ['U2']);
  const { feedback: _feedback, ...retryBody } = calls[1].body, { feedback: _oldFeedback, ...oldBody } = calls[0].body;
  assert.deepEqual(retryBody, oldBody, 'only validation feedback changes; material, targets and prior plans remain identical');
  const after = JSON.parse(await readFile(file, 'utf8')); assert.deepEqual(after.rounds.slice(0, 1), before.rounds);
  const done = await service.status(root, request); assert.equal(done.complete, true); assert.equal(done.plans.length, 1);
  const readerRoot = join(root, 'other-computer'), reader = createAiStructurePlans({ ...options, modelClient: async () => { throw Error('must reuse'); } });
  const imported = await reader.status(readerRoot, selection);
  assert.equal(imported.complete, true); assert.deepEqual(imported.plans.map(p => p.id), done.plans.map(p => p.id));
  assert.equal(calls.length, 2);
});

test('old current labels do not override the contextual price review, and a price contrast must end in its corrected quote', () => {
  const input = fixture();
  assert.equal(validate(input, [['c0', 'c1', 'c2', 'c5']]).plans.length, 0);
  assert.equal(validate(input, [['c0', 'c1', 'c4', 'c5']]).plans.length, 1);
  assert.equal(validate(input, [['c0', 'c1', 'c2', 'c4', 'c5']]).plans.length, 1);
  assert.equal(validate(input, [['c0', 'c1', 'c4', 'c2', 'c5']]).plans.length, 0);
  assert.throws(() => validate(input, [], { prices: undefined }), /报价核对/);
  assert.throws(() => validate(input, [], { prices: prices.slice(1) }), /全部价格/);
  assert.throws(() => validate(input, [], { prices: prices.map(p => p.id === 'c2' ? { ...p, replacedBy: ['c2'] } : p) }), /替代报价/);
  assert.throws(() => validate(input, [], { prices: prices.map(p => ({ ...p, evidence: [999] })) }), /真实/);
  assert.throws(() => validate(input, [], { prices: prices.map(p => p.id === 'c2' ? { ...p, evidence: [122, 122], replacedBy: ['c3', 'c4', 'c3'] } : p) }), error => {
    assert.match(error.message, /字幕依据/);
    assert.equal(error.retryFeedback.code, 'AI_PRICE_REPLACEMENT_EVIDENCE');
    assert.deepEqual(error.retryFeedback.items, [{ id: 'c2', cited: [122],
      replacements: [{ id: 'c3', cueRange: [123, 123] }, { id: 'c4', cueRange: [124, 124] }] }]);
    return true;
  });
  const request = JSON.parse(createAiStructureRequest(input).input);
  assert.match(request.timeline, new RegExp(`124\\|${input.engineInput.cues[4].text}`));
  assert.equal(request.rules.maxVariantsPerOpening, 3);
  const v12Req = JSON.parse(createAiStructureRequest(input, { version: 'ai-structure-plans-v12' }).input);
  assert.deepEqual(v12Req.transcript[4], [124, input.engineInput.cues[4].text]);
  assert.deepEqual(v12Req.units.find(unit => unit.id === 'c2').cueRange, [122, 122]);
});

test('v12 discards a price-audit row for an eligible ordinary unit without changing its normal use', () => {
  const input = fixture();
  const route = ['c0', 'c1', 'c4', 'c5'];
  const mistaken = { id: 'c1', kind: 'current', evidence: [121, 999] };
  const raw = { schema: AI_STRUCTURE_VERSION, prices: [...prices, mistaken], plans: [route] };
  const saved = structuredClone(raw);
  const baseline = validate(input, [route]);
  const fixed = validateAiStructureResponse(input, raw);
  assert.equal(fixed.plans.length, 1);
  assert.deepEqual(fixed.plans, baseline.plans);
  assert.deepEqual(fixed.sequences, [route], 'the ordinary selling point stays in the same plan');
  assert.deepEqual(fixed.prices, baseline.prices);
  assert.deepEqual(fixed.issues.filter(issue => issue.code === 'AI_NON_QUOTE_ROW_IGNORED').map(issue => issue.candidateId), ['c1']);
  assert.deepEqual(raw, saved, 'do not rewrite the stored model response');
  assert.equal(validate(input, [['c0', 'c1', 'c8', 'c5']], { prices: [...prices, mistaken] }).plans.length, 0,
    'an ordinary unit cannot substitute for the required current quote');
  assert.doesNotThrow(() => validate(input, [], { prices: [...prices, mistaken] }), 'an ignored ordinary row does not create a batch failure');
});

test('ordinary-row tolerance leaves true quote uniqueness and original evidence strict', () => {
  const input = fixture();
  const extra = { id: 'c1', kind: 'current', evidence: [121] };
  const check = table => validate(input, [], { prices: [...table, extra] });
  assert.throws(() => check(prices.slice(1)), /全部价格/);
  assert.throws(() => check([...prices, prices[2]]), /不得遗漏或重复/);
  assert.throws(() => check(prices.map(row => row.id === 'c4' ? { ...row, evidence: [999] } : row)), /真实话术和字幕编号/);
  assert.throws(() => check(prices.map(row => row.id === 'c4' ? { ...row, evidence: [123] } : row)), error => {
    assert.match(error.message, /自身的原字幕依据/);
    assert.equal(error.retryFeedback.code, 'AI_PRICE_SELF_EVIDENCE');
    assert.deepEqual(error.retryFeedback.items, [{ id: 'c4', cueRange: [124, 124], cited: [123] }]);
    return true;
  });
  assert.throws(() => check(prices.map(row => row.id === 'c2' ? { ...row, replacedBy: ['c1'] } : row)), /实际的替代报价/);
  assert.throws(() => check([...prices, { ...extra, id: 'unknown' }]), /真实话术和字幕编号/);
  assert.throws(() => validateAiStructureResponse(input, { schema: 'ai-structure-plans-v10', prices: [...prices, extra], plans: [] }), /不得遗漏或重复/,
    'older stored contracts are interpreted under their original rule');
});

test('different currently valid specifications are not automatically replaced by a later or lower number', () => {
  const input = fixture();
  input.engineInput.candidates[2].details.composition.conditions = { 规格: '大瓶' };
  input.engineInput.candidates[3].details.composition.conditions = { 规格: '小瓶' };
  const separate = prices.map(p => p.id === 'c2' ? { id: 'c2', kind: 'current', evidence: [122] } : p);
  assert.equal(validate(input, [['c0', 'c1', 'c2', 'c5']], { prices: separate }).plans.length, 1);
  assert.equal(validate(input, [['c0', 'c1', 'c2', 'c3', 'c5']], { prices: separate }).plans.length, 0, 'conflicting specifications cannot become one offer');
});

test('a misclassified reference quote blocks dependent plans without discarding independent valid plans', () => {
  const input = fixture();
  input.engineInput.candidates[3].details.composition.price.kind = 'reference';
  const response = { schema: AI_STRUCTURE_VERSION, prices: structuredClone(prices), plans: [
    ['c0', 'c1', 'c4', 'c5'],
    ['c0', 'c1', 'c3', 'c4', 'c5'],
    ['c0', 'c1', 'c2', 'c4', 'c5'],
  ] };
  const original = structuredClone(response);
  const result = validateAiStructureResponse(input, response);
  assert.deepEqual(result.sequences, [['c0', 'c1', 'c4', 'c5']]);
  assert.equal(result.prices.find(p => p.id === 'c3').kind, 'uncertain');
  assert.equal(result.prices.find(p => p.id === 'c2').kind, 'uncertain');
  assert.ok(result.issues.some(i => i.code === 'AI_PRICE_ROLE_UNCONFIRMED'));
  assert.deepEqual(response, original, 'the saved model response remains untouched');
  assert.throws(() => validateAiStructureResponse(input, { ...response, plans: response.plans.slice(1) }), /没有可独立保留/,
    'an entirely invalid batch remains failed so the workflow cannot turn it into an automatic coverage retry');
});

test('a verified saved response is rechecked without changing the original result or calling the model', async t => {
  const base = resolve(import.meta.dirname, '../../../../.tmp/priced-recheck'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(async () => { assert.ok(resolve(root).startsWith(base + sep)); await rm(root, { recursive: true, force: true }); });
  const input = fixture(); input.analysisVersion = 'original-analysis'; input.semanticVersion = 'original-semantics';
  input.engineInput.candidates[0].details.composition.conditions = { coupon: true };
  input.engineInput.candidates[1].details.composition.conditions = { coupon: '20元券' };
  const request = createAiStructureRequest(input, { version: AI_STRUCTURE_VERSION });
  const response = { schema: AI_STRUCTURE_VERSION, prices, plans: [['c0', 'c1', 'c4', 'c5']] };
  const checked = validateAiStructureResponse(input, response, { expectedVersion: AI_STRUCTURE_VERSION });
  assert.equal(checked.plans.length, 1);
  const rawText = JSON.stringify(response), digest = value => createHash('sha256').update(value).digest('hex');
  const receipt = { responseVersion: 'deepseek-text-receipt-v1', provider: 'deepseek', status: 'completed', httpStatus: 200,
    rawText, rawTextSha256: digest(rawText), inputSha256: digest(JSON.stringify([request.system, request.input])) };
  const original = { ...checked, plans: [], sequences: [], issues: [{ code: 'AI_ORDER_CONDITIONS', message: '旧校验误判' }] };
  const key = sharedHash({ kind: AI_STRUCTURE_VERSION, prompt: aiStructurePrompt(AI_STRUCTURE_VERSION), analysis: input.analysisVersion,
    semantic: input.semanticVersion, input: inspectAiPricedInput(flexibleInput(input, AI_STRUCTURE_VERSION).engineInput).inputHash, visibility: input.visibility });
  const dir = join(root, '.film/ai-structure-plans'); await mkdir(dir, { recursive: true });
  const file = join(dir, `${key}.json`), bytes = JSON.stringify({ version: AI_STRUCTURE_VERSION, key, sourceId: input.source.id,
    rounds: [{ status: 'complete', submitted: true, request, response, receipt, result: original }] });
  await writeFile(file, bytes);
  let calls = 0;
  const service = createAiStructurePlans({ readInput: async () => input, modelClient: async () => { calls++; throw Error('must not call model'); } });
  const result = await service.status(root, input.scope);
  assert.equal(result.plans.length, 1);
  assert.equal(calls, 0);
  assert.equal(await readFile(file, 'utf8'), bytes);
});

test('three substantive routes per opening across rounds, no extra route for a different closing, and shortages are allowed', () => {
  const input = fixture(), routes = [1, 6, 7, 8].map(core => ['c0', `c${core}`, 'c4', 'c5']);
  const validateV11 = (inp, plans, extra = {}, options) => validateAiStructureResponse(inp, { schema: WHOLE_LIVE_VERSION, prices, plans, ...extra }, options);
  const first = validateV11(input, [...routes, ['c0', 'c1', 'c4', 'c9']]);
  assert.equal(first.plans.length, 3);
  assert.ok(first.issues.some(issue => issue.code === 'AI_VARIANT_NOT_DISTINCT'));
  assert.ok(first.issues.some(issue => issue.code === 'AI_OPENING_VARIANT_LIMIT'));
  assert.equal(validateV11(input, [routes[3]], {}, { previous: first.sequences }).plans.length, 0);
  const short = validateV11(input, [routes[0]]);
  assert.equal(short.plans.length, 1);
  assert.equal(short.modelComplete, true, 'one feasible route is not a failed round');
  assert.equal(getAiPricedCoverage(flexibleInput(input, WHOLE_LIVE_VERSION), first.sequences).perOpening[0].distinctCount, 3);
  assert.equal(validateV11(input, [['c0', 'c4', 'c5']]).plans.length, 0, 'no selling point and too short');
});

test('fallback closing accepts verified unit price, benefit, or price-free core', () => {
  const input = fixture(), engine = input.engineInput;
  const validateV11 = (inp, plans, extra = {}) => validateAiStructureResponse(inp, { schema: WHOLE_LIVE_VERSION, prices, plans, ...extra });
  engine.candidates = engine.candidates.filter(c => ['c0', 'c1', 'c3', 'c6'].includes(c.id));
  const price = engine.candidates.find(c => c.id === 'c3');
  price.text = engine.cues[3].text = '十九块九，到手二十四包，一包卫生纸八毛钱';
  delete price.details.composition.price;
  const quote = [{ id: 'c3', kind: 'current', evidence: [123] }];
  const plan = ['c0', 'c1', 'c6', 'c3'];
  assert.ok(inspectAiPricedInput(flexibleInput(input, WHOLE_LIVE_VERSION).engineInput).ready);
  assert.equal(validateV11(input, [plan], { prices: quote }).plans.length, 1);
  assert.equal(validateV11(input, [['c0','c1','c3','c6']], { prices: quote }).plans.length, 0);
  price.tags = ['价格机制'];
  price.details.composition.roles = ['trust'];
  const body = JSON.parse(createAiStructureRequest(input, { version: WHOLE_LIVE_VERSION }).input);
  assert.equal(body.rules.purchaseLast, false);
  assert.ok(body.units.find(unit => unit.id === 'c3').roles.includes('price'));
  assert.equal(validateV11(input, [plan], { prices: quote }).plans.length, 1);
  assert.throws(() => validateV11(input, [plan], { prices: [] }), /全部价格/);
  price.tags = [];
  price.text = engine.cues[3].text = '下单还额外赠送一个收纳袋';
  price.details.composition.roles = ['offer'];
  assert.equal(validateV11(input, [plan], { prices: [] }).plans.length, 1);
  price.text = engine.cues[3].text = '有多个老顾客回购';
  price.details.composition.roles = ['trust'];
  assert.equal(validateV11(input, [['c0','c1','c3','c6']], { prices: [] }).plans.length, 1);
  assert.equal(validateAiStructureResponse(input, {schema:'ai-structure-plans-v8', plans:[plan], prices:[]}).plans.length, 0);
});

test('v9 references exact transcript text, preserves differing wording, and v8 retains its original request', () => {
  const input = fixture();
  const legacy = JSON.parse(createAiStructureRequest(input, {version: 'ai-structure-plans-v8'}).input);
  assert.ok(legacy.units.every(unit => typeof unit.text === 'string'));
  const modern = JSON.parse(createAiStructureRequest(input, { version: 'ai-structure-plans-v9' }).input);
  assert.ok(modern.units.length > 0 && modern.units.every(unit => !Object.hasOwn(unit, 'text')));
  assert.deepEqual(modern.transcript, legacy.transcript);
  const changed = input.engineInput.candidates[0];
  const first = input.engineInput.cues[0];
  const split = Math.floor((first.startMs + first.endMs) / 2);
  input.engineInput.cues.splice(0, 1, { ...first, text: 'Brand', endMs: split }, { ...first, text: 'Name', startMs: split });
  input.engineInput.cueIndices.unshift(119);
  changed.cueRange = [119, 120];
  changed.text = 'Brand Name';
  const revised = JSON.parse(createAiStructureRequest(input, { version: 'ai-structure-plans-v9' }).input);
  assert.equal(revised.units.find(unit => unit.id === changed.id).text, changed.text);
  const v13Revised = JSON.parse(createAiStructureRequest(input).input);
  assert.match(v13Revised.timeline, /:: Brand Name/);
});

test('v9 applies the input limit to the compact request including the full transcript', () => {
  const input = fixture(), engine = input.engineInput, first = engine.candidates[0];
  first.text = engine.cues[0].text = '衣'.repeat(11000);
  for (let i = 0; i < 6; i++) engine.candidates.push({ ...first, id: 'overlap-' + i });
  assert.throws(() => createAiStructureRequest(input, { version: 'ai-structure-plans-v8' }), { code: 'AI_STRUCTURE_INPUT_TOO_LARGE' });
  assert.ok(JSON.parse(createAiStructureRequest(input, { version: 'ai-structure-plans-v9' }).input).units.length >= 6);
  assert.match(JSON.parse(createAiStructureRequest(input).input).timeline, /<U\d+/);
  first.text = engine.cues[0].text = '衣'.repeat(45000);
  assert.throws(() => createAiStructureRequest(input), { code: 'AI_STRUCTURE_INPUT_TOO_LARGE' });
});

test('v9 accepts an equivalent final offer after the old price, preserving amount, terms and order', () => {
  const input = fixture(), { candidates, cues } = input.engineInput;
  const plan = ['c0', 'c1', 'c2', 'c4', 'c5'];
  const one = [{ ...prices[0], replacedBy: ['c3'], evidence: [122,123] }, ...prices.slice(1)];
  const quote = (idx, text) => { candidates[idx].text = cues[idx].text = text; };
  quote(3, '现在改价九十九块钱。'); quote(4, '我今天卖99元。');
  const check = (plans, audits = []) => validate(input, plans, { prices: one }, { priceAudits: audits });
  assert.equal(check([plan]).plans.length, 1);
  assert.equal(check([['c0','c1','c4','c2','c5']]).plans.length, 0);
  candidates[3].details.composition.conditions = { 名额: '前1000人' };
  assert.equal(check([plan], [prices]).plans.length, 0);
  candidates[4].details.composition.conditions = { 名额: '前2000人' };
  assert.equal(check([plan], [prices]).plans.length, 0);
  candidates[4].details.composition.conditions = { 名额: '前1000人' };
  quote(4, '我今天卖89元。');
  assert.equal(check([plan], [prices]).plans.length, 0);
  quote(4, '我今天99是因为今天有活动。');
  assert.equal(check([plan]).plans.length, 0);
  const accepted = check([plan], [prices]).plans;
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].priceReview[0].equivalentFinalId, 'c4');
  assert.equal(check([plan], [[{ ...one[0], replacedBy: ['c4'], evidence: [122,123] }, ...one.slice(1)]]).plans.length, 0);
});
test('read-only recovery uses a second verified audit of the same material', async t => {
  const base = resolve('.tmp/price-equivalence');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = fixture();
  input.engineInput.candidates[3].text = input.engineInput.cues[3].text = '现在改价九十九块钱。';
  input.engineInput.candidates[4].text = input.engineInput.cues[4].text = '我今天99是因为做活动。';
  const makeRound = (replacement, sequences) => {
    const request = createAiStructureRequest(input);
    const response = { schema: AI_STRUCTURE_VERSION, prices: [
      { ...prices[0], replacedBy: [replacement], evidence: [122, replacement === 'c3' ? 123 : 124] }, ...prices.slice(1)
    ], plans: sequences };
    const result = validateAiStructureResponse(input, response);
    const rawText = JSON.stringify(response);
    const digest = value => createHash('sha256').update(value).digest('hex');
    return { status: 'complete', request, submitted: true, response, result,
      receipt: { responseVersion: 'deepseek-text-receipt-v1', provider: 'deepseek', status: 'completed', httpStatus: 200,
        rawText, rawTextSha256: digest(rawText), inputSha256: digest(JSON.stringify([request.system, request.input])) } };
  };
  const original = makeRound('c3', [['c0','c1','c2','c4','c5']]);
  assert.equal(original.result.plans.length, 0);
  const peer = makeRound('c4', []);
  const service = createAiStructurePlans({ readInput: async () => input, modelClient: () => assert.fail('no paid call') });
  const {taskKey} = await service.status(root, input.scope);
  const dir = join(root, '.film/ai-structure-plans'); await mkdir(dir, { recursive: true });
  const path = join(dir, taskKey + '.json');
  const data = { version: AI_STRUCTURE_VERSION, key: taskKey, sourceId: input.source.id, rounds: [original, peer] };
  const bytes = JSON.stringify(data); await writeFile(path, bytes);
  const recovered = await service.status(root, input.scope);
  assert.equal(recovered.plans.length, 1);
  assert.equal(await readFile(path, 'utf8'), bytes);
  peer.receipt.rawTextSha256 = 'invalid';
  await writeFile(path, JSON.stringify(data));
  assert.equal((await service.status(root, input.scope)).plans.length, 0);
});

test('consecutive explicit retries replace prior price-audit feedback instead of stacking stale entries', async t => {
  const base = resolve(import.meta.dirname, '../../../../.tmp/priced-retry-chain');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(async () => { assert.ok(resolve(root).startsWith(base + sep)); await rm(root, { recursive: true, force: true }); });
  const input = fixture();
  let calls = 0;
  const requests = [];
  const service = createAiStructurePlans({
    readInput: async () => input,
    modelIdentity: { model: 'mock' },
    modelClient: async args => {
      calls += 1;
      requests.push(JSON.parse(args.input));
      if (calls === 1) return { schema: AI_STRUCTURE_VERSION, prices: prices.slice(1), plans: [] };
      if (calls === 2) return { schema: AI_STRUCTURE_VERSION, prices: prices.map(p => p.id === 'c2' ? { ...p, evidence: [122] } : p), plans: [] };
      return { schema: AI_STRUCTURE_VERSION, prices, plans: [['c0', 'c1', 'c2', 'c4', 'c5']] };
    },
  });
  const init = await service.status(root, input.scope);
  await service.generate(root, { ...input.scope, confirmed: true, confirmationId: init.confirmation.id });
  await service.wait();
  const r1Preview = await service.retry(root, { ...input.scope, taskKey: init.taskKey });
  await service.retry(root, { ...input.scope, taskKey: init.taskKey, confirmed: true, confirmationId: r1Preview.confirmation.id });
  await service.wait();
  assert.deepEqual(requests[1].feedback.map(f => f.code), ['AI_PRICE_AUDIT_INCOMPLETE']);
  const r2Preview = await service.retry(root, { ...input.scope, taskKey: init.taskKey });
  await service.retry(root, { ...input.scope, taskKey: init.taskKey, confirmed: true, confirmationId: r2Preview.confirmation.id });
  await service.wait();
  assert.deepEqual(requests[2].feedback.map(f => f.code), ['AI_PRICE_REPLACEMENT_EVIDENCE']);
  const done = await service.status(root, input.scope);
  assert.equal(done.status, 'complete');
  assert.equal(done.plans.length, 1);
});
