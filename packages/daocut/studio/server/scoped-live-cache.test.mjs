import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { AI_STRUCTURE_VERSION } from './ai-structure.mjs';
import { readProductAnalysis } from './product-analysis.mjs';
import { combineDiscoveryWindows, discoveryWindows, validateDiscoveryCues } from './product-discovery.mjs';
import { adoptScopedLiveCache, buildScopedLiveCache, isScopedLiveCacheExpansion, readScopedLiveCache, validateScopedLiveCache, withScopedLiveCacheRead } from './scoped-live-cache.mjs';
import { sharedHash } from './shared-analysis.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/scoped-live-cache-test');
async function project(t, source, analysis, bytes = 'same synthetic media content') {
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'project-'));
  t.after(async () => { assert.ok(resolve(root).startsWith(base + sep)); await rm(root, { recursive: true, force: true }); });
  await mkdir(join(root, 'assets'));
  await mkdir(join(root, '.film'));
  await writeFile(join(root, source.assetPath), bytes);
  await writeFile(join(root, '.film', 'product-analysis.json'), JSON.stringify(analysis));
  return root;
}

test('portable live cache proves original plan and candidate, imports an exact source with new IDs and preserves private work', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('No network'); });
  const source = { id: 'sender-source', assetPath: 'assets/source.mp4', durationMs: 6000 };
  const products = [{ id: 'sender-product', name: '原片商品', sourceIds: [source.id], apiKey: 'not public' }, { id: 'out-of-scope', name: '未选商品', sourceIds: [source.id] }];
  const intervals = [{ id: 'sender-interval', sourceId: source.id, productId: products[0].id, startMs: 0, endMs: 3000 }, { id: 'second-interval', sourceId: source.id, productId: products[1].id, startMs: 3000, endMs: 6000 }];
  const candidate = { id: 'sender-candidate', sourceId: source.id, productId: products[0].id, intervalId: intervals[0].id, startMs: 0, endMs: 2000,
    text: '去买价十元', tags: ['钩子', '价格机制', '行动指令'], cueRange: [0, 0], runId: 'ai-run', origin: 'ai-text', version: 'text-structure-v2', details: { privateDraft: 'not public' } };
  const { runId, ...originalCandidate } = candidate;
  const root = await project(t, source, { version: 1, sources: [source], products, intervals, candidates: [candidate], discoveryApplied: [{ sourceId: source.id, runId: 'discovery-run' }] });
  for (const [folder, file, value] of [
    ['product-discovery', sharedHash(JSON.stringify(source.id)), { sourceId: source.id, runs: [{ id: 'discovery-run', status: 'complete', proposal: { sourceId: source.id, products, intervals } }] }],
    ['live-analysis', sharedHash(source.id), { analyses: { [intervals[0].id]: { status: 'complete', currentRunId: runId } }, attempts: { [runId]: { id: runId, status: 'complete', windows: [{ status: 'complete', output: { candidates: [originalCandidate], issues: [] } }] } } }],
  ]) {
    await mkdir(join(root, '.film', folder));
    await writeFile(join(root, '.film', folder, `${file}.json`), JSON.stringify(value));
  }
  const plan = { id: 'v12-plan', version: AI_STRUCTURE_VERSION,
    scope: { sourceId: source.id, productId: products[0].id, intervalId: intervals[0].id, startMs: 0, endMs: 3000 },
    durationMs: 2000 / 1.3, sourceDurationMs: 2000, speed: 1.3, durationVariant: 'short', coreIds: [], coreLabels: {},
    clips: [{ ...candidate, assetPath: source.assetPath, candidateId: candidate.id, roles: ['hook', 'price', 'purchase'], coreIds: [] }], priceReview: [{ id: candidate.id, kind: 'current', evidence: [0] }], privateDraft: 'not public' };
  const publicId = `cue-${sharedHash([candidate.cueRange, candidate.startMs, candidate.endMs, candidate.text]).slice(0, 24)}`;
  const originalPlan = { ...plan, scope: { ...plan.scope, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' },
    clips: plan.clips.map(clip => ({ ...clip, candidateId: publicId })), priceReview: [{ ...plan.priceReview[0], id: publicId }] };
  const taskKey = 'a'.repeat(64);
  await mkdir(join(root, '.film', 'ai-structure-plans'));
  await writeFile(join(root, '.film', 'ai-structure-plans', `${taskKey}.json`), JSON.stringify({ key: taskKey, sourceId: source.id, version: AI_STRUCTURE_VERSION,
    rounds: [{ status: 'complete', receipt: { httpStatus: 200, rawText: 'not public' }, result: { plans: [originalPlan] } }] }));
  const build = value => buildScopedLiveCache(root, { sourceId: source.id, productIds: [products[0].id], results: [{ productId: products[0].id, plans: [value] }] });
  const payload = await build(plan);
  assert.deepEqual(payload.coverage, { products: 2, intervals: 2, selectedProducts: 1, plans: 1 });
  assert.doesNotMatch(JSON.stringify(payload), /not public|privateDraft|apiKey|sender-|source\.mp4/);
  await assert.rejects(build({ ...plan, clips: plan.clips.map(clip => ({ ...clip, text: '替换台词' })) }), /原始正式完成记录不一致/u);
  assert.throws(() => validateScopedLiveCache({ ...payload, privateDraft: 'secret' }), /顶层字段/u);
  assert.throws(() => validateScopedLiveCache({ ...payload, plans: [{ ...payload.plans[0], clips: [{ ...payload.plans[0].clips[0], endMs: 3500 }] }] }), /切点越界/u);

  const dest = { id: 'recipient-source', assetPath: 'assets/renamed.mp4', durationMs: 6000 };
  const empty = { version: 1, sources: [dest], products: [{ id: 'placeholder', name: '原素材', sourceIds: [dest.id] }], intervals: [], candidates: [] };
  const target = await project(t, dest, empty);
  const probeSource = async () => ({ duration: 6 });
  const view = await adoptScopedLiveCache(target, dest.id, payload, { expectedAnalysis: empty, probeSource });
  assert.equal(view.coverage.candidates, 1);
  assert.equal(view.plans[0].clips[0].assetPath, dest.assetPath);
  assert.equal(view.plans[0].clips[0].sourceId, dest.id);
  assert.equal(view.plans[0].scope.productId, view.productIds[0]);
  assert.equal(view.plans[0].priceReview[0].id, view.plans[0].clips[0].candidateId);
  await withScopedLiveCacheRead(async () => {
    const first = readScopedLiveCache(target, dest.id);
    assert.equal(readScopedLiveCache(target, dest.id), first);
    assert.deepEqual(await first, view);
  });
  assert.deepEqual(await adoptScopedLiveCache(target, dest.id, payload, { probeSource }), view);

  const expanded = structuredClone(payload);
  expanded.selectedProductIds.push('p-2');
  expanded.coverage.selectedProducts++;
  expanded.coverage.plans++;
  expanded.candidates[0].id = 'c-2';
  expanded.plans[0].clips[0].candidateIds = ['c-2'];
  expanded.plans[0].priceReview[0].id = 'c-2';
  expanded.candidates.push({ ...payload.candidates[0], id: 'c-1', intervalId: 'i-2', startMs: 3000, endMs: 5000, text: '第二个商品' });
  expanded.plans.push({ ...payload.plans[0], id: 'new-v12-plan', productId: 'p-2', intervalId: 'i-2', startMs: 3000, endMs: 6000,
    clips: [{ ...payload.plans[0].clips[0], startMs: 3000, endMs: 5000, text: '第二个商品' }], priceReview: [] });
  assert.ok(isScopedLiveCacheExpansion(payload, expanded));
  assert.equal(isScopedLiveCacheExpansion(expanded, payload), false);
  const changedOldPlan = structuredClone(expanded);
  changedOldPlan.plans[0].clips[0].text = '私下替换了已有台词';
  assert.equal(isScopedLiveCacheExpansion(payload, changedOldPlan), false);
  const wrongShape = structuredClone(expanded);
  wrongShape.candidates[0].text = '私下替换了已有候选';
  assert.equal(isScopedLiveCacheExpansion(payload, wrongShape), false);
  const oldLayout = (await readProductAnalysis(target)).analysis;
  // A late probe failure must leave the last adopted cache readable, even
  // though the staged replacement sidecar has already been written.
  await assert.rejects(adoptScopedLiveCache(target, dest.id, expanded, { basePayload: payload, probeSource: async () => { throw Error('failed probe'); } }), /cannot probe/u);
  assert.deepEqual(await readScopedLiveCache(target, dest.id), view);
  let guarded = 0;
  const extended = await adoptScopedLiveCache(target, dest.id, expanded, { basePayload: payload, expectedAnalysis: oldLayout, probeSource, beforeCommit: () => { guarded++; } });
  assert.equal(guarded, 1);
  assert.deepEqual(extended.plans[0], view.plans[0]);
  assert.deepEqual(extended.productIds.slice(0, 1), view.productIds);
  assert.equal(extended.coverage.plans, 2);
  assert.deepEqual(await readScopedLiveCache(target, dest.id), extended);
  const extendedLayout = (await readProductAnalysis(target)).analysis;
  assert.deepEqual(extendedLayout.products, oldLayout.products);
  assert.deepEqual(extendedLayout.intervals, oldLayout.intervals);
  assert.deepEqual(extendedLayout.candidates[0], oldLayout.candidates[0]);
  const appended = structuredClone(expanded);
  appended.plans.push({ ...appended.plans[0], id: 'appended-plan', durationVariant: 'standard' });
  appended.coverage.plans++;
  assert.ok(isScopedLiveCacheExpansion(expanded, appended));
  assert.equal(isScopedLiveCacheExpansion(expanded, expanded), false);
  assert.equal(isScopedLiveCacheExpansion(expanded, { ...appended, plans: [...appended.plans].reverse() }), false);
  assert.equal(isScopedLiveCacheExpansion(expanded, { ...appended, candidates: appended.candidates.map(row => ({ ...row, text: '个人改写' })) }), false);
  const withPlans = await adoptScopedLiveCache(target, dest.id, appended, { basePayload: expanded, probeSource });
  assert.deepEqual(withPlans.plans.slice(0, extended.plans.length), extended.plans);
  assert.deepEqual((await readProductAnalysis(target)).analysis, extendedLayout);
  assert.deepEqual(await readScopedLiveCache(target, dest.id), withPlans);
  await assert.rejects(adoptScopedLiveCache(target, dest.id, payload, { probeSource }), /严格扩展/u);
  const { analysis } = await readProductAnalysis(target);
  analysis.candidates[0].text = '个人修改';
  await writeFile(join(target, '.film', 'product-analysis.json'), JSON.stringify(analysis));
  assert.equal(await readScopedLiveCache(target, dest.id), null);
  await assert.rejects(adoptScopedLiveCache(target, dest.id, expanded, { probeSource }), /个人调整/u);
  assert.match(await readFile(join(target, '.film', 'product-analysis.json'), 'utf8'), /个人修改/u);

  const wrong = await project(t, dest, empty, 'different synthetic media');
  await assert.rejects(adoptScopedLiveCache(wrong, dest.id, payload, { probeSource }), /原片身份不一致/u);
});

test('offline discovery proof replays original boundaries and permits only evidenced repair', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('No network'); });
  const source = { id: 'batch-source', assetPath: 'assets/source.mp4', durationMs: 6000 };
  const cues = validateDiscoveryCues([{ startMs: 0, endMs: 3000, text: '这是带绒打底衫' }], source.durationMs);
  const runId = 'offline-discovery';
  const result = { products: [{ key: 'p', name: '带绒打底衫', variant: '', aliases: [], evidence: [0] }],
    ranges: [{ key: 'p', firstCue: 0, lastCue: 0, kind: 'lecture', reason: '商品介绍', evidence: [0] }], issues: [] };
  const original = structuredClone(result);
  delete original.products[0].evidence;
  const rawText = JSON.stringify(original);
  const reviewed = combineDiscoveryWindows({ sourceId: source.id, runId, durationMs: source.durationMs, cues, windows: discoveryWindows(cues), results: [result] });
  const root = await project(t, source, { version: 1, sources: [source], products: reviewed.products, intervals: reviewed.intervals, candidates: [] });
  await mkdir(join(root, '.film', 'live-analysis'));
  await mkdir(join(root, '.film', 'ai-structure-plans'));
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash(source.id)}.json`), '{}');
  const dir = join(root, '.film', 'scoped-live-proof');
  await mkdir(dir);
  const windowsPath = join(dir, '01-windows.json');
  for (const [path, value] of [
    [windowsPath, { id: runId, results: [result] }],
    [join(dir, '01-products-reviewed.json'), reviewed],
    [join(dir, '01-receipt-1.json'), { provider: 'deepseek', httpStatus: 200, status: 'completed', rawText, rawTextSha256: sharedHash(rawText) }],
    [join(dir, 'asr.json'), { result: { utterances: cues.map(row => ({ start_time: row.startMs, end_time: row.endMs, text: row.text })) } }],
  ]) await writeFile(path, JSON.stringify(value));
  const productId = reviewed.products[0].id;
  const build = () => buildScopedLiveCache(root, { sourceId: source.id, productIds: [productId], results: [{ productId, plans: [] }] });
  assert.deepEqual((await build()).coverage, { products: 1, intervals: 1, selectedProducts: 1, plans: 0 });
  result.ranges[0].reason = '被改写的范围';
  await writeFile(windowsPath, JSON.stringify({ id: runId, results: [result] }));
  await assert.rejects(build(), /离线复核改变了原始回包/u);
});

test('reviewedOfflineDiscovery falls back to 24KB json-cues-v1 when proof omits policy', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('No network'); });
  const source = { id: 'legacy-proof-src', assetPath: 'assets/source.mp4', durationMs: 200000 };
  const longCues = Array.from({ length: 160 }, (_, i) => ({ index: i, startMs: i * 1000, endMs: i * 1000 + 900, text: `第${i}句这是一条测试老版本两万四千字节分窗的直播转写内容`.repeat(2) }));
  const legacyWins = discoveryWindows(longCues, { maxBytes: 24000, contextCues: 3, cueEncoding: 'json-cues-v1' });
  assert.ok(legacyWins.length >= 2);
  const runId = 'legacy-proof-run';
  const results = legacyWins.map((w, idx) => ({
    products: [{ key: `p${idx}`, name: `测试品${idx}`, variant: '', aliases: [], evidence: [w.coreFirst] }],
    ranges: [{ key: `p${idx}`, firstCue: w.coreFirst, lastCue: w.coreLast, kind: 'lecture', scopeStatus: 'confirmed', reason: '完整讲解', evidence: [w.coreFirst] }],
    issues: [],
  }));
  const reviewed = combineDiscoveryWindows({ sourceId: source.id, runId, durationMs: source.durationMs, cues: longCues, windows: legacyWins, results });
  const root = await project(t, source, { version: 1, sources: [source], products: reviewed.products, intervals: reviewed.intervals, candidates: [] });
  await mkdir(join(root, '.film', 'live-analysis'));
  await mkdir(join(root, '.film', 'ai-structure-plans'));
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash(source.id)}.json`), '{}');
  const dir = join(root, '.film', 'scoped-live-proof');
  await mkdir(dir);
  await writeFile(join(dir, '01-windows.json'), JSON.stringify({ id: runId, results }));
  await writeFile(join(dir, '01-products-reviewed.json'), JSON.stringify(reviewed));
  await writeFile(join(dir, 'asr.json'), JSON.stringify({ result: { utterances: longCues.map(row => ({ start_time: row.startMs, end_time: row.endMs, text: row.text })) } }));
  for (let i = 0; i < results.length; i++) {
    const rawText = JSON.stringify(results[i]);
    await writeFile(join(dir, `01-receipt-${i + 1}.json`), JSON.stringify({ provider: 'deepseek', httpStatus: 200, status: 'completed', rawText, rawTextSha256: sharedHash(rawText) }));
  }
  const built = await buildScopedLiveCache(root, { sourceId: source.id, productIds: [reviewed.products[0].id], results: [{ productId: reviewed.products[0].id, plans: [] }] });
  assert.equal(built.coverage.products, 1);
});

test('scoped live cache retains visualPayoff-extended synthesized whiteboard candidates across build, validate and adopt', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('No network'); });
  const source = { id: 'sender-source', assetPath: 'assets/source.mp4', durationMs: 6000 };
  const products = [{ id: 'sender-product', name: '羽绒服', sourceIds: [source.id] }];
  const intervals = [{ id: 'sender-interval', sourceId: source.id, productId: products[0].id, startMs: 0, endMs: 4000 }];
  const synthBase = {
    id: 'wb-synth-1',
    sourceId: source.id,
    productId: products[0].id,
    intervalId: intervals[0].id,
    startMs: 0,
    endMs: 2000,
    text: '看效果199元带走',
    tags: ['钩子', '价格机制', '行动指令'],
    cueRange: [0, 0],
    origin: 'ai-text',
    version: 'text-structure-v2',
    details: {
      composition: {
        contract: 'complete-speech-v1',
        status: 'confirmed',
        roles: ['hook', 'price', 'purchase'],
        actionProtected: false,
        visualPayoffExtended: false,
      },
    },
  };
  const synthExtended = {
    ...structuredClone(synthBase),
    endMs: 2800,
    details: {
      ...structuredClone(synthBase.details),
      granularity: { visualPayoff: { baseEndMs: 2000, extendedEndMs: 2800, extensionMs: 800, trigger: 'look' } },
      composition: { ...structuredClone(synthBase.details.composition), actionProtected: true, visualPayoffExtended: true },
    },
  };
  const runId = 'ai-run';
  const localCandidate = { ...structuredClone(synthExtended), runId };
  const root = await project(t, source, {
    version: 1,
    sources: [source],
    products,
    intervals,
    candidates: [localCandidate],
    discoveryApplied: [{ sourceId: source.id, runId: 'discovery-run' }],
  });
  for (const [folder, file, value] of [
    ['product-discovery', sharedHash(JSON.stringify(source.id)), { sourceId: source.id, runs: [{ id: 'discovery-run', status: 'complete', proposal: { sourceId: source.id, products, intervals } }] }],
    ['live-analysis', sharedHash(source.id), {
      analyses: { [intervals[0].id]: { status: 'complete', currentRunId: runId } },
      attempts: {
        [runId]: {
          id: runId,
          status: 'complete',
          windows: [{ status: 'complete', output: { candidates: [], issues: [] } }],
          whiteboardSynthesizedCandidates: [synthBase],
          visualPayoffCandidates: [synthExtended],
        },
      },
    }],
  ]) {
    await mkdir(join(root, '.film', folder));
    await writeFile(join(root, '.film', folder, `${file}.json`), JSON.stringify(value));
  }
  const plan = {
    id: 'v12-wb-plan',
    version: AI_STRUCTURE_VERSION,
    scope: { sourceId: source.id, productId: products[0].id, intervalId: intervals[0].id, startMs: 0, endMs: 4000 },
    durationMs: 2800 / 1.3,
    sourceDurationMs: 2800,
    speed: 1.3,
    durationVariant: 'short',
    coreIds: [],
    coreLabels: {},
    clips: [{ ...synthExtended, assetPath: source.assetPath, candidateId: synthBase.id, roles: ['hook', 'price', 'purchase'], coreIds: [] }],
    priceReview: [{ id: synthBase.id, kind: 'current', evidence: [0] }],
  };
  const publicId = `cue-${sharedHash([synthExtended.cueRange, synthExtended.startMs, synthExtended.endMs, synthExtended.text]).slice(0, 24)}`;
  const originalPlan = {
    ...plan,
    scope: { ...plan.scope, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' },
    clips: plan.clips.map(clip => ({ ...clip, candidateId: publicId })),
    priceReview: [{ ...plan.priceReview[0], id: publicId }],
  };
  const taskKey = 'b'.repeat(64);
  await mkdir(join(root, '.film', 'ai-structure-plans'));
  await writeFile(join(root, '.film', 'ai-structure-plans', `${taskKey}.json`), JSON.stringify({
    key: taskKey,
    sourceId: source.id,
    version: AI_STRUCTURE_VERSION,
    rounds: [{ status: 'complete', receipt: { httpStatus: 200, rawText: 'ok' }, result: { plans: [originalPlan] } }],
  }));
  const payload = await buildScopedLiveCache(root, {
    sourceId: source.id,
    productIds: [products[0].id],
    results: [{ productId: products[0].id, plans: [plan] }],
  });
  validateScopedLiveCache(payload);
  assert.equal(payload.candidates.length, 1);
  assert.equal(payload.candidates[0].endMs, 2800);
  assert.equal(payload.plans[0].clips[0].endMs, 2800);
  const dest = { id: 'recipient-source', assetPath: 'assets/renamed.mp4', durationMs: 6000 };
  const target = await project(t, dest, { version: 1, sources: [dest], products: [{ id: 'placeholder', name: '原素材', sourceIds: [dest.id] }], intervals: [], candidates: [] });
  const view = await adoptScopedLiveCache(target, dest.id, payload, { probeSource: async () => ({ duration: 6 }) });
  assert.equal(view.coverage.candidates, 1);
  assert.equal(view.plans[0].clips[0].endMs, 2800);
});
