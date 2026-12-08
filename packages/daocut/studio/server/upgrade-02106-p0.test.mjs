import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { AI_STRUCTURE_ORDER_VERSION, isPureNegativeComplaintOpening, validateAiStructureOrder } from './ai-structure-order.mjs';
import { EDITOR_GRADE_VERSION, flexibleInput, validateAiPricedResponse } from './ai-structure-priced.mjs';
import { combineDiscoveryWindows, DISCOVERY_PROMPT, PREVIOUS_V5_DISCOVERY_PROMPT } from './product-discovery.mjs';
import { extractCurrentPriceAmount, resolveProductFinalPrice } from './product-final-price.mjs';
import { isPureRestoreOriginalPriceQuote, isRestoreOriginalPriceClause } from './spoken-price.mjs';
import { COMPLETE_SPEECH_SCHEMA } from './text-structure.mjs';
import { sharedHash } from './shared-analysis.mjs';

const TMP_BASE = resolve(import.meta.dirname, '../../../../.tmp/p0-tests');

function makeCand(id, cueIndex, cue, roles, extraComp = {}, tags = null) {
  const defaultTags = roles.map(r => ({
    hook: '钩子',
    intro: '产品介绍',
    core: '卖点',
    price: '价格机制',
    offer: '福利机制',
    purchase: '行动指令',
    trust: '信任背书',
    story: '故事',
    pain: '痛点',
  }[r] ?? '卖点'));
  return {
    id,
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    startMs: cue.startMs,
    endMs: cue.endMs,
    text: cue.text,
    cueRange: [cueIndex, cueIndex],
    tags: tags ?? defaultTags,
    details: {
      composition: {
        contract: COMPLETE_SPEECH_SCHEMA,
        status: 'confirmed',
        roles,
        subject: { kind: 'self', evidence: [cueIndex] },
        requires: [],
        excludes: [],
        conditions: {},
        ...(roles.includes('core') ? { coreIds: [`core-${id}`], coreTier: 'primary' } : {}),
        ...(roles.includes('hook') && !roles.includes('purchase') ? { openingPolicy: 'curated-openings-v1', opening: { group: `grp-${id}`, followup: '承接后续卖点与报价' } } : {}),
        ...extraComp,
      },
    },
  };
}

function makeV12Input(cues, candidates, extraEngine = {}) {
  const startMs = cues[0]?.startMs ?? 0;
  const endMs = Math.max(...cues.map(c => c.endMs)) + 1000;
  const scope = { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs, endMs };
  return flexibleInput({
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    context: scope,
    scope,
    visibility: 'local',
    analysisVersion: 'saved-v12',
    semanticVersion: 'saved-v12',
    engineInput: {
      scope,
      sourceIdentity: 's1',
      cues,
      cueIndices: cues.map((_, i) => i),
      candidates,
      editorGradeRules: true,
      wholeLiveRules: true,
      flexibleClosing: true,
      legacyUnboundedSingleCut: true,
      ...extraEngine,
    },
  }, EDITOR_GRADE_VERSION);
}

test('0.2.106 P0-1: ai-structure-plans handles direct retry-required in status() and generateOne() without stalling in busy', async t => {
  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'retry-req-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, '.film'), { recursive: true });

  const cues = [
    { startMs: 0, endMs: 14000, text: '看这件纯羊毛小羊毛衣，非常厚实。' },
    { startMs: 14000, endMs: 28000, text: '专柜同款卖139，今天直接破价69块九。' },
    { startMs: 28000, endMs: 42000, text: '只有最后一波库存，赶紧去一号链接拍。' },
  ];
  const candidates = [
    makeCand('c-open', 0, cues[0], ['hook', 'core']),
    makeCand('c-price', 1, cues[1], ['price', 'core'], { price: { kind: 'current', evidence: [1] } }),
    makeCand('c-cta', 2, cues[2], ['purchase']),
  ];
  const material = makeV12Input(cues, candidates);
  material.visibility = 'shared';
  const scope = material.scope;

  let publishedPayload = null;
  const acquireCalls = [];
  const shared = {
    validateSource: async () => {},
    prepareExisting: async (_root, _source, artifact) => {
      const taskKey = sharedHash(artifact.payload);
      if (publishedPayload) {
        return { taskKey, mode: 'reuse', artifact, requestHash: artifact.payload.requestHash };
      }
      return {
        taskKey,
        mode: 'retry-required',
        interrupted: true,
        artifact,
        requestHash: artifact.payload.requestHash,
      };
    },
    acquire: async (descriptor, opts) => {
      acquireCalls.push({ mode: descriptor.mode, retryAcknowledged: opts?.retryAcknowledged });
      assert.equal(descriptor.mode, 'retry-required');
      assert.equal(opts?.retryAcknowledged, true);
      return { attemptId: 'retry-attempt-1' };
    },
    complete: async (_root, _descriptor, _attemptId, payload) => {
      publishedPayload = structuredClone(payload);
    },
    fail: async () => {},
    read: async () => ({ payload: structuredClone(publishedPayload) }),
  };

  let modelCalls = 0;
  const service = createAiStructurePlans({
    readInput: async () => structuredClone(material),
    modelIdentity: async () => ({ provider: 'mock', model: 'deepseek-chat', endpoint: 'https://mock.invalid' }),
    modelClient: async () => {
      modelCalls++;
      return {
        schema: EDITOR_GRADE_VERSION,
        prices: [{ id: 'c-price', kind: 'current', evidence: [1] }],
        plans: [['c-open', 'c-price', 'c-cta']],
      };
    },
    sharedAnalysis: shared,
  });
  t.after(async () => { await service.wait(); });

  const retryView = await service.status(root, { ...scope, rulesVersion: EDITOR_GRADE_VERSION });
  assert.equal(retryView.status, 'idle', 'retry-required must not stall in busy');
  assert.equal(retryView.confirmation?.enabled, true);
  assert.equal(retryView.confirmation?.retry, true);

  const running = await service.generate(root, {
    ...scope,
    rulesVersion: EDITOR_GRADE_VERSION,
    confirmed: true,
    confirmationId: retryView.confirmation.id,
  });
  assert.equal(running.status, 'running');
  await service.wait();

  const done = await service.status(root, { ...scope, rulesVersion: EDITOR_GRADE_VERSION });
  assert.equal(done.status, 'complete');
  assert.equal(done.plans.length, 1);
  assert.equal(modelCalls, 1);
  assert.equal(acquireCalls.length, 1);
  assert.deepEqual(acquireCalls[0], { mode: 'retry-required', retryAcknowledged: true });
});

test('0.2.106 P0-2: 01 discovery skips head warm-up and tail preview while merging same-product cross-story lectures', async () => {
  const v5Prompt = (await readFile(new URL('./prompts/01-discover-products-v5.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
  assert.equal(PREVIOUS_V5_DISCOVERY_PROMPT, v5Prompt);
  assert.match(DISCOVERY_PROMPT, /开场整场暖场\/福利预告介绍/);
  assert.match(DISCOVERY_PROMPT, /穿插较长的生活故事/);

  // 24-25: product B genuine short lecture
  const cuesExtra = [
    // 0-1: opening warm-up with future preview price/link (must still be skipped)
    { startMs: 1000, endMs: 10000, text: '刚开播我们先暖场，待会这款改到69，先给你们预告一下。' },
    { startMs: 10000, endMs: 20000, text: '先等一下人数，明天给你们上链接到手价99。' },
    // 2-3: product A part 1
    { startMs: 25000, endMs: 45000, text: '来第一款线条羽绒服，今年最新做的防风面料。' },
    { startMs: 45000, endMs: 65000, text: '上身特别显瘦，填充的是90白鸭绒。' },
    // 4-21: >3 minutes (~210s) story interlude in the middle of product A (must still merge!)
    ...Array.from({ length: 18 }, (_, k) => ({
      startMs: 65000 + k * 12000,
      endMs: 75000 + k * 12000,
      text: `我跟你们讲个昨天去工厂挑面料的故事第${k + 1}句。`,
    })),
    // 22-23: product A part 2
    { startMs: 290000, endMs: 315000, text: '说回这件线条羽绒服，今天只要399直接上链接！' },
    { startMs: 315000, endMs: 335000, text: '拼手速一号链接去拍，只有两百件。' },
    // 24: product B part 1
    { startMs: 350000, endMs: 375000, text: '下一款咱们看这个羊毛打底衫，贴身穿很舒服。' },
    // 25: transition explicitly mentioning another product showcase (must NOT merge across)
    { startMs: 375000, endMs: 390000, text: '先看一下旁边展示的另一款外套。' },
    // 26: product B part 2
    { startMs: 390000, endMs: 415000, text: '回到羊毛打底衫，今天破价99块，上链接赶紧抢！' },
    // 27-28: tail preview with future link/price (must still be skipped)
    { startMs: 1220000, endMs: 1245000, text: '最后预告一下明天给你们上链接的面包服，到手价199。' },
    { startMs: 1245000, endMs: 1265000, text: '下场一号链接给你们破价，今天不上了。' },
  ];

  const windows = [
    { index: 0, coreFirst: 0, coreLast: 12, firstCue: 0, lastCue: 15 },
    { index: 1, coreFirst: 13, coreLast: cuesExtra.length - 1, firstCue: 10, lastCue: cuesExtra.length - 1 },
  ];
  const results = [
    {
      products: [
        { key: 'warmup', name: '整场预告', variant: '', aliases: [], evidence: [0] },
        { key: 'line-down', name: '线条羽绒服', variant: '', aliases: [], evidence: [2] },
      ],
      ranges: [
        { key: 'warmup', firstCue: 0, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '开场暖场介绍', evidence: [0] },
        { key: 'line-down', firstCue: 2, lastCue: 3, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲解线条羽绒服', evidence: [2] },
        { key: null, firstCue: 4, lastCue: 12, kind: 'transition', reason: '穿插生活故事经历分享', evidence: [4] },
      ],
      issues: [],
    },
    {
      products: [
        { key: 'line-down', name: '线条羽绒服', variant: '', aliases: [], evidence: [22] },
        { key: 'wool-base', name: '羊毛打底衫', variant: '', aliases: [], evidence: [24] },
        { key: 'bread-coat', name: '面包服', variant: '', aliases: [], evidence: [27] },
      ],
      ranges: [
        { key: null, firstCue: 13, lastCue: 21, kind: 'transition', reason: '继续讲故事经历', evidence: [13] },
        { key: 'line-down', firstCue: 22, lastCue: 23, kind: 'lecture', scopeStatus: 'confirmed', reason: '继续线条羽绒服报价', evidence: [22] },
        { key: 'wool-base', firstCue: 24, lastCue: 24, kind: 'lecture', scopeStatus: 'confirmed', reason: '切换讲解羊毛打底衫', evidence: [24] },
        { key: null, firstCue: 25, lastCue: 25, kind: 'transition', reason: '展示另一款效果', evidence: [25] },
        { key: 'wool-base', firstCue: 26, lastCue: 26, kind: 'lecture', scopeStatus: 'confirmed', reason: '继续羊毛打底衫报价', evidence: [26] },
        { key: 'bread-coat', firstCue: 27, lastCue: 28, kind: 'lecture', scopeStatus: 'confirmed', reason: '下播前剧透预告面包服', evidence: [27] },
      ],
      issues: [],
    },
  ];

  const combined = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'run-p0',
    durationMs: 1280000,
    cues: cuesExtra,
    windows,
    results,
  });

  assert.equal(combined.products.some(p => p.name === '整场预告'), false, 'opening warm-up with future price/link should be skipped');
  assert.equal(combined.products.some(p => p.name === '面包服'), false, 'tail preview with future price/link should be skipped');
  assert.equal(combined.products.length, 2);

  const lineProd = combined.products.find(p => p.name === '线条羽绒服');
  const lineIntervals = combined.intervals.filter(iv => iv.productId === lineProd.id);
  assert.equal(lineIntervals.length, 1, 'same product separated by >3m story interlude must merge into 1 interval');
  assert.equal(lineIntervals[0].firstCue, 2);
  assert.equal(lineIntervals[0].lastCue, 23);

  const woolProd = combined.products.find(p => p.name === '羊毛打底衫');
  const woolIntervals = combined.intervals.filter(iv => iv.productId === woolProd.id);
  assert.equal(woolIntervals.length, 2, 'transition showing another product must NOT be bridged');

  // Verify a genuine opening pitch containing both "等会" and a comma-separated current-tense sell clause is NOT skipped
  const keepLiveFirst = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'run-p0-keep',
    durationMs: 600000,
    cues: [
      { startMs: 1000, endMs: 12000, text: '先等会别催，现在一号链接直接拍到手69！' },
      { startMs: 13000, endMs: 25000, text: '刚开播，今天这款只要69，先给大家讲一下它的面料。' },
      { startMs: 26000, endMs: 36000, text: '待会给你们上这款，今天只要69。' },
      { startMs: 40000, endMs: 60000, text: '第二款纯棉T恤99上链接！' },
    ],
    windows: [{ index: 0, coreFirst: 0, coreLast: 3, firstCue: 0, lastCue: 3 }],
    results: [{
      products: [
        { key: 'p1', name: '暖场实卖款', variant: '', aliases: [], evidence: [0] },
        { key: 'p2', name: '纯棉T恤', variant: '', aliases: [], evidence: [3] },
      ],
      ranges: [
        { key: 'p1', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '开场暖场顺便开拍', evidence: [0] },
        { key: 'p2', firstCue: 3, lastCue: 3, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲解T恤', evidence: [3] },
      ],
      issues: [],
    }],
  });
  assert.equal(keepLiveFirst.intervals.length, 2, 'current-tense live sell in opening must not be dropped');

  for (const liveOpenText of [
    '刚开播，今天这款只要69，先给大家讲一下它的面料。',
    '待会给你们上这款，今天只要69。',
    '先等一下人，现在69块9，纯棉面料很透气。',
    '刚开播，这款69块9，喜欢的拍它就行。',
    '先等一下人，给你们拍69块9。',
  ]) {
    const keptPriceOpen = combineDiscoveryWindows({
      sourceId: 's1',
      runId: 'run-p0-keep-price',
      durationMs: 600000,
      cues: [
        { startMs: 1000, endMs: 15000, text: liveOpenText },
        { startMs: 25000, endMs: 45000, text: '第二款羊毛裤199上链接！' },
      ],
      windows: [{ index: 0, coreFirst: 0, coreLast: 1, firstCue: 0, lastCue: 1 }],
      results: [{
        products: [
          { key: 'p1', name: '开场实卖款', variant: '', aliases: [], evidence: [0] },
          { key: 'p2', name: '羊毛裤', variant: '', aliases: [], evidence: [1] },
        ],
        ranges: [
          { key: 'p1', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '开场暖场介绍', evidence: [0] },
          { key: 'p2', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲解羊毛裤', evidence: [1] },
        ],
        issues: [],
      }],
    });
    assert.equal(keptPriceOpen.intervals.length, 2, `must NOT drop real opening sell: ${liveOpenText}`);
  }

  // Uncovered / unreturned middle gap without transition evidence must NOT be bridged by throughStoryBridge
  const unreturnedGapCues = [
    { startMs: 0, endMs: 10000, text: '第一段讲这个风衣外套，防风防水。' },
    ...Array.from({ length: 12 }, (_, k) => ({
      startMs: 15000 + k * 5000,
      endMs: 19000 + k * 5000,
      text: `中间未归属的未知内容第${k + 1}句，没有说换品词。`,
    })),
    { startMs: 100000, endMs: 115000, text: '风衣外套今天299上链接。' },
  ];
  const unbridged = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'run-p0-unbridged',
    durationMs: 120000,
    cues: unreturnedGapCues,
    windows: [
      { index: 0, coreFirst: 0, coreLast: 6, firstCue: 0, lastCue: 8 },
      { index: 1, coreFirst: 7, coreLast: 13, firstCue: 5, lastCue: 13 },
    ],
    results: [
      {
        products: [{ key: 'coat', name: '风衣外套', variant: '', aliases: [], evidence: [0] }],
        ranges: [{ key: 'coat', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲解风衣外套', evidence: [0] }],
        issues: [],
      },
      {
        products: [{ key: 'coat', name: '风衣外套', variant: '', aliases: [], evidence: [13] }],
        ranges: [{ key: 'coat', firstCue: 13, lastCue: 13, kind: 'lecture', scopeStatus: 'confirmed', reason: '继续讲解风衣外套', evidence: [13] }],
        issues: [],
      },
    ],
  });
  assert.equal(unbridged.intervals.length, 2, 'unreturned middle gap without story transition must NOT merge');
  assert.ok(unbridged.unassigned.some(u => u.firstCue === 1 && u.lastCue === 12), 'uncovered gap remains unassigned');

  // Single-interval opening warm-up and single-interval tail preview must also be filtered out
  const soleWarmup = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'run-p0-sole-warm',
    durationMs: 300000,
    cues: [{ startMs: 1000, endMs: 15000, text: '刚开播先暖场，先等一下人数，待会给你们讲好货。' }],
    windows: [{ index: 0, coreFirst: 0, coreLast: 0, firstCue: 0, lastCue: 0 }],
    results: [{
      products: [{ key: 'warm', name: '暖场预告', variant: '', aliases: [], evidence: [0] }],
      ranges: [{ key: 'warm', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '开场暖场介绍', evidence: [0] }],
      issues: [],
    }],
  });
  assert.equal(soleWarmup.intervals.length, 0);
  assert.equal(soleWarmup.products.length, 0);

  const soleTailPreview = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'run-p0-sole-tail',
    durationMs: 300000,
    cues: [{ startMs: 260000, endMs: 290000, text: '最后预告一下明天给你们上的面包服，今天不上了。' }],
    windows: [{ index: 0, coreFirst: 0, coreLast: 0, firstCue: 0, lastCue: 0 }],
    results: [{
      products: [{ key: 'tail', name: '面包服', variant: '', aliases: [], evidence: [0] }],
      ranges: [{ key: 'tail', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '下播前剧透预告', evidence: [0] }],
      issues: [],
    }],
  });
  assert.equal(soleTailPreview.intervals.length, 0);
  assert.equal(soleTailPreview.products.length, 0);

  // Warm-ups & previews mentioning bare "小黄车" or "平时卖699" without live buy action must still be skipped
  for (const warmupText of [
    '刚开播先暖场，商品都在小黄车，待会再讲。',
    '先等一下人数，这款平时卖699，待会给大家介绍。',
  ]) {
    const skipped = combineDiscoveryWindows({
      sourceId: 's1',
      runId: 'run-p0-skip-warm',
      durationMs: 600000,
      cues: [{ startMs: 1000, endMs: 15000, text: warmupText }],
      windows: [{ index: 0, coreFirst: 0, coreLast: 0, firstCue: 0, lastCue: 0 }],
      results: [{
        products: [{ key: 'warm', name: '暖场预告', variant: '', aliases: [], evidence: [0] }],
        ranges: [{ key: 'warm', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '开场暖场介绍', evidence: [0] }],
        issues: [],
      }],
    });
    assert.equal(skipped.intervals.length, 0, `must skip bare-cart/reference warm-up: ${warmupText}`);
    assert.equal(skipped.products.length, 0);
  }
  for (const tailText of [
    '商品都在小黄车，明天再讲，今天不上了。',
    '平时卖699，下播前预告一下明天上。',
  ]) {
    const skippedTail = combineDiscoveryWindows({
      sourceId: 's1',
      runId: 'run-p0-skip-tail',
      durationMs: 600000,
      cues: [
        { startMs: 100000, endMs: 150000, text: '第一款羊毛外套今天299上链接！' },
        { startMs: 560000, endMs: 590000, text: tailText },
      ],
      windows: [{ index: 0, coreFirst: 0, coreLast: 1, firstCue: 0, lastCue: 1 }],
      results: [{
        products: [
          { key: 'real', name: '羊毛外套', variant: '', aliases: [], evidence: [0] },
          { key: 'tail', name: '预告外套', variant: '', aliases: [], evidence: [1] },
        ],
        ranges: [
          { key: 'real', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲解羊毛外套', evidence: [0] },
          { key: 'tail', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '下播前剧透预告', evidence: [1] },
        ],
        issues: [],
      }],
    });
    assert.equal(skippedTail.intervals.length, 1, `must skip bare-cart/reference tail preview: ${tailText}`);
    assert.equal(skippedTail.products.some(p => p.name === '预告外套'), false);
  }
});

test('0.2.106 P0-3a: spoken-price and product-final-price ignore restore-original-price quotes while keeping real drops', () => {
  assert.equal(isRestoreOriginalPriceClause('福利活动做完之后恢复原价改到59块9'), true);
  assert.equal(isRestoreOriginalPriceClause('福利结束前给你改到19块9'), false);
  assert.equal(isRestoreOriginalPriceClause('活动结束之前还能调到29块'), false);
  assert.equal(isPureRestoreOriginalPriceQuote('福利活动做完之后，我给你改到59块9，恢复原价。'), true);
  assert.equal(isPureRestoreOriginalPriceQuote('原价59.9，福利做完恢复原价59.9'), true);
  assert.equal(isPureRestoreOriginalPriceQuote('你给我改59改成19块九'), false);
  assert.equal(isPureRestoreOriginalPriceQuote('今天19块9福利结束恢复原价59块9'), false);

  assert.equal(extractCurrentPriceAmount('福利做完恢复原价改到59块9'), null);
  assert.equal(extractCurrentPriceAmount('原价59.9，福利做完恢复原价59.9'), null);
  assert.equal(extractCurrentPriceAmount('福利活动做完之后，我给你改到59块9，恢复原价。'), null);
  assert.equal(extractCurrentPriceAmount('今天直播间只要19块9福利结束以后恢复原价59块9'), 19.9);
  assert.equal(extractCurrentPriceAmount('现在改成19块9活动结束以后调回59块9'), 19.9);
  assert.equal(extractCurrentPriceAmount('今天只要十九块九福利结束以后恢复原价五十九块九'), 19.9);
  assert.equal(extractCurrentPriceAmount('福利结束前给你改到19块9'), 19.9);
  assert.equal(extractCurrentPriceAmount('你给我改59改成19块九'), 19.9);
  assert.equal(extractCurrentPriceAmount('平时59.9，福利做完恢复原价，今天19.9'), 19.9);

  const resolved = resolveProductFinalPrice({
    productId: 'p1',
    productName: '33厘米加大拖把头',
    candidates: [
      makeCand('c1', 0, { startMs: 0, endMs: 4000, text: '你给我改59改成19块九。' }, ['price'], { price: { kind: 'current', evidence: [0] } }),
      makeCand('c2', 1, { startMs: 8000, endMs: 12000, text: '福利活动做完之后，我给你改到59块9，恢复原价。' }, ['price'], { price: { kind: 'reference', evidence: [1] } }),
    ],
  });
  assert.equal(resolved.amount, 19.9);
  assert.equal(resolved.display, '¥19.9');
});

test('0.2.106 P0-3b: ai-structure-priced rejects price anchor pileup and demotes restore-original quotes', () => {
  const cues = [
    { startMs: 0, endMs: 4500, text: '哎我要为了老铁得罪全世界了，你看这个小羊毛衣。' },
    { startMs: 7000, endMs: 15000, text: '非常厚实，毛巾绣立体工艺，相当于别人两件。' },
    { startMs: 18000, endMs: 28000, text: '我们是分尺码的正版，里面加厚绒不透风，穿三五年都没问题。' },
    { startMs: 31000, endMs: 34500, text: '别人卖仿版均码都卖69块钱。' },
    { startMs: 37000, endMs: 40500, text: '专柜平时都是卖139块钱的。' },
    { startMs: 43000, endMs: 46500, text: '福利活动做完恢复原价改到109块钱。' },
    { startMs: 49000, endMs: 52500, text: '今天破价69块九行吗？69块。' },
    { startMs: 55000, endMs: 59000, text: '最后一波拼手速一号链接直接抢！' },
  ];
  const candidates = [
    makeCand('hook1', 0, cues[0], ['hook']),
    makeCand('hookRef', 3, cues[3], ['hook', 'price'], { price: { kind: 'reference', evidence: [3] } }),
    makeCand('core1', 1, cues[1], ['core'], { coreTier: 'primary' }),
    makeCand('core2', 2, cues[2], ['core'], { coreTier: 'secondary' }),
    makeCand('ref1', 3, cues[3], ['price'], { price: { kind: 'reference', evidence: [3] } }),
    makeCand('ref2', 4, cues[4], ['price'], { price: { kind: 'reference', evidence: [4] } }),
    makeCand('restore1', 5, cues[5], ['price'], { price: { kind: 'current', evidence: [5] } }),
    makeCand('cur1', 6, cues[6], ['price'], { price: { kind: 'current', evidence: [6] } }),
    makeCand('cta1', 7, cues[7], ['purchase']),
  ];
  const input = makeV12Input(cues, candidates);

  // 1) Consecutive / multi-anchor pileup rejected
  const pileup = validateAiPricedResponse(input, {
    schema: EDITOR_GRADE_VERSION,
    prices: [
      { id: 'hookRef', kind: 'reference', evidence: [3] },
      { id: 'ref1', kind: 'reference', evidence: [3] },
      { id: 'ref2', kind: 'reference', evidence: [4] },
      { id: 'restore1', kind: 'reference', evidence: [5] },
      { id: 'cur1', kind: 'current', evidence: [6] },
    ],
    plans: [
      ['hook1', 'core1', 'core2', 'ref1', 'ref2', 'cur1', 'cta1'],
      ['hookRef', 'core1', 'ref2', 'core2', 'restore1', 'cur1', 'cta1'],
    ],
  });
  assert.equal(pileup.plans.length, 0);
  assert.ok(pileup.issues.some(i => i.code === 'AI_PRICE_ANCHOR_PILEUP'));

  // 2) Restore-original quote mistakenly marked current gets demoted to reference when genuine current exists;
  //    hook reference + 1 body reference + 1 current passes cleanly
  const clean = validateAiPricedResponse(input, {
    schema: EDITOR_GRADE_VERSION,
    prices: [
      { id: 'hookRef', kind: 'reference', evidence: [3] },
      { id: 'ref1', kind: 'reference', evidence: [3] },
      { id: 'ref2', kind: 'reference', evidence: [4] },
      { id: 'restore1', kind: 'current', evidence: [5] },
      { id: 'cur1', kind: 'current', evidence: [6] },
    ],
    plans: [
      ['hook1', 'core1', 'core2', 'ref2', 'cur1', 'cta1'],
      ['hookRef', 'core1', 'core2', 'ref2', 'cur1', 'cta1'],
      ['hook1', 'core1', 'core2', 'restore1', 'cta1'],
    ],
  });
  assert.equal(clean.plans.length, 2);
  const seqs = clean.plans.map(p => p.clips.map(c => c.candidateId));
  assert.ok(seqs.some(s => JSON.stringify(s) === JSON.stringify(['hook1', 'core1', 'core2', 'ref2', 'cur1', 'cta1'])));
  assert.ok(seqs.some(s => JSON.stringify(s) === JSON.stringify(['hookRef', 'core1', 'core2', 'ref2', 'cur1', 'cta1'])));
  assert.equal(clean.prices.find(p => p.id === 'restore1')?.kind, 'reference');
});

test('0.2.106 P0-4: ai-structure-order blocks standalone pure negative openings and isolated <1.2s mid-clips while allowing adverbial negations and short Chinese offers', () => {
  assert.equal(isPureNegativeComplaintOpening('很多榴莲鞋真的像个砖头一样，一个鞋子两三斤沉死了。'), true);
  assert.equal(isPureNegativeComplaintOpening('说实话，你买了，你满心期待的等着，结果我收到货全扔了。'), true);
  assert.equal(isPureNegativeComplaintOpening('就那种会显得你的肚子很大，然后还会起褶子，还会缩水发硬。'), true);
  assert.equal(isPureNegativeComplaintOpening('首先第一点，姐们它很软，它不发硬，它很厚，一条过冬。'), false);
  assert.equal(isPureNegativeComplaintOpening('不会起褶子、缩水、发硬，上身特别软。'), false);
  assert.equal(isPureNegativeComplaintOpening('不容易起球'), false);
  assert.equal(isPureNegativeComplaintOpening('不会轻易掉色'), false);
  assert.equal(isPureNegativeComplaintOpening('不怎么显胖'), false);
  assert.equal(isPureNegativeComplaintOpening('没有那么难穿'), false);
  assert.equal(isPureNegativeComplaintOpening('绝不会越洗越发硬'), false);
  assert.equal(isPureNegativeComplaintOpening('回到家不是一百五十块钱的品质，退货，立马退哈！'), false);

  const cues = [
    { startMs: 0, endMs: 4200, text: '很多榴莲鞋真的像个砖头一样，一个鞋子两三斤沉死了。' },
    { startMs: 5000, endMs: 11000, text: '我设计的这双鞋首先第一点就是它很轻，运动鞋发泡大底。' },
    { startMs: 12000, endMs: 14800, text: '这双鞋穿起来特别稳，跟高五公分还显腿长。' },
    { startMs: 15000, endMs: 29000, text: '里面加了一层软弹气垫，一天走一万多步都不累脚不磨脚。' },
    { startMs: 40000, endMs: 40930, text: '我不卖电商货。' },
    { startMs: 45000, endMs: 45900, text: '立减十元' },
    { startMs: 48000, endMs: 48950, text: '第二件半价' },
    { startMs: 52000, endMs: 62000, text: '今天直播间直接破价188，再承担来回运费，一号链接拍！' },
  ];
  const candidates = [
    makeCand('neg-hook', 0, cues[0], ['hook', 'pain']),
    makeCand('pos-hook', 1, cues[1], ['hook', 'core']),
    makeCand('pos-hook-2', 2, cues[2], ['hook', 'core']),
    makeCand('core-body', 3, cues[3], ['core'], { coreTier: 'secondary' }),
    makeCand('mid-short', 4, cues[4], ['trust']),
    makeCand('offer-1', 5, cues[5], ['offer']),
    makeCand('offer-2', 6, cues[6], ['offer']),
    makeCand('close-cta', 7, cues[7], ['price', 'purchase'], { price: { kind: 'current', evidence: [7] } }),
  ];
  const input = makeV12Input(cues, candidates);

  // Slot 0 negative complaint blocked, and isolated 930ms non-price mid-clip blocked
  const resBad = validateAiStructureOrder(input, {
    schema: AI_STRUCTURE_ORDER_VERSION,
    plans: [
      ['neg-hook', 'pos-hook', 'core-body', 'close-cta'],
      ['pos-hook', 'core-body', 'mid-short', 'close-cta'],
      ['pos-hook', 'neg-hook', 'core-body', 'offer-1', 'close-cta'],
      ['pos-hook-2', 'core-body', 'offer-2', 'close-cta'],
    ],
  });
  assert.ok(resBad.issues.some(i => i.code === 'AI_NEGATIVE_COMPLAINT_OPENING'));
  assert.ok(resBad.issues.some(i => i.code === 'AI_ISOLATED_MID_CLIP'));
  assert.equal(resBad.plans.length, 2, 'negative line allowed as slot-2 pain and short Chinese offer patches allowed');
  assert.deepEqual(resBad.plans[0].clips.map(c => c.candidateId), ['pos-hook', 'neg-hook', 'core-body', 'offer-1', 'close-cta']);
  assert.deepEqual(resBad.plans[1].clips.map(c => c.candidateId), ['pos-hook-2', 'core-body', 'offer-2', 'close-cta']);
});
