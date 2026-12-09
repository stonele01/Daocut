import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_STRUCTURE_VERSION, createAiStructureRequest, validateAiStructureResponse } from './ai-structure.mjs';
import { inspectAiCompositionInput } from './structure-composition.mjs';

function makeCandidate({ id, sourceId = 's1', productId = 'p1', intervalId = 'i1', cueRange, cues, tags, roles, requires = [], conditions = {}, price, opening }) {
  const lines = cues.slice(cueRange[0], cueRange[1] + 1);
  return {
    id,
    sourceId,
    productId,
    intervalId,
    startMs: lines[0].startMs,
    endMs: lines.at(-1).endMs,
    text: lines.map(c => c.text).join(''),
    tags,
    cueRange,
    origin: 'ai-text',
    version: 'text-structure-v2',
    details: {
      subtypes: [],
      reason: '完整话术范围',
      evidence: ['ASR'],
      context: '',
      repetition: '',
      review: [],
      composition: {
        contract: 'complete-speech-v1',
        status: 'confirmed',
        roles,
        coreIds: roles.includes('core') ? [`core-${id}`] : [],
        requires,
        excludes: [],
        conditions,
        ...(price ? { price: { kind: price.kind, evidence: price.evidence.map(c => c - cueRange[0]) } } : {}),
        ...(opening ? { openingPolicy: 'curated-openings-v1', opening } : {}),
      },
    },
  };
}

test('2.1 cross-interval soy milk composition allows joining return segments while enforcing buy-gift condition', () => {
  assert.equal(AI_STRUCTURE_VERSION, 'ai-structure-plans-v13');
  const cues = [
    { startMs: 0, endMs: 14000, text: '豆浆口感特别丝滑顺口' }, // interval 1 (0-14s)
    { startMs: 14000, endMs: 28000, text: '防脱洗发水插播不属豆浆' }, // interleaved shampoo!
    { startMs: 28000, endMs: 42000, text: '20条装29.9元配料干净' }, // interval 2 (28-42s)
    { startMs: 42000, endMs: 50000, text: '今天刚才买到的' }, // interval 3 condition (42-50s)
    { startMs: 50000, endMs: 60000, text: '我送你一袋豆浆赶紧下单' }, // interval 3 gift+purchase (50-60s)
  ];
  const productCues = [cues[0], cues[2], cues[3], cues[4]];
  const productCueIndices = [0, 2, 3, 4];
  const c1 = makeCandidate({ id: 'soy-open', intervalId: 'i1', cueRange: [0, 0], cues, tags: ['钩子', '产品介绍', '卖点'], roles: ['hook', 'intro', 'core'], opening: { group: '豆浆口感', followup: '讲规格和价格' } });
  const c2 = makeCandidate({ id: 'soy-price', intervalId: 'i2', cueRange: [2, 2], cues, tags: ['价格机制', '卖点'], roles: ['price', 'core'], price: { kind: 'current', evidence: [2] } });
  const c3 = makeCandidate({ id: 'soy-cond', intervalId: 'i3', cueRange: [3, 3], cues, tags: ['福利机制'], roles: ['offer'] });
  const c4 = makeCandidate({ id: 'soy-gift', intervalId: 'i3', cueRange: [4, 4], cues, tags: ['福利机制', '行动指令'], roles: ['offer', 'purchase'], requires: ['soy-cond'] });

  const input = {
    source: { id: 's1', assetPath: 'assets/live.mp4', durationMs: 65000 },
    scope: { sourceId: 's1', productId: 'p1', intervalId: '__all__', startMs: 0, endMs: 60000 },
    context: { sourceId: 's1', productId: 'p1', intervalId: '__all__', startMs: 0, endMs: 60000 },
    visibility: 'local',
    engineInput: {
      sourceIdentity: 'src-soy',
      scope: { sourceId: 's1', productId: 'p1', intervalId: '__all__', startMs: 0, endMs: 60000 },
      scopes: [
        { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 14000 },
        { sourceId: 's1', productId: 'p1', intervalId: 'i2', startMs: 28000, endMs: 42000 },
        { sourceId: 's1', productId: 'p1', intervalId: 'i3', startMs: 42000, endMs: 60000 },
      ],
      candidates: [c1, c2, c3, c4],
      cues: productCues,
      cueIndices: productCueIndices,
      legacyUnboundedSingleCut: true,
    },
  };

  const inspected = inspectAiCompositionInput(input.engineInput);
  assert.equal(inspected.ready, true);
  assert.equal(inspected.issues.some(i => i.code === 'DEPENDENCY_OUTSIDE_SCOPE'), false);

  const req = createAiStructureRequest(input, { version: AI_STRUCTURE_VERSION });
  const body = JSON.parse(req.input);
  assert.equal(typeof body.timeline, 'string');
  const tags = [...body.timeline.matchAll(/^\s*<([^>]+)>/gmu)].map(m => m[1]);
  assert.ok(tags.length > 0 && tags.every(tag => /@\d+(?:\.\d+)?/u.test(tag)));
  const v12Body = JSON.parse(createAiStructureRequest(input, { version: 'ai-structure-plans-v12' }).input);
  assert.ok(v12Body.units.every(u => Number.isFinite(u.startMs) && Number.isFinite(u.endMs)));

  const valid = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [{ id: 'soy-price', kind: 'current', evidence: [2] }],
    plans: [['soy-open', 'soy-price', 'soy-cond', 'soy-gift']],
  });
  assert.equal(valid.plans.length, 1);
  assert.equal(valid.plans[0].durationVariant, 'standard');

  // Missing prerequisite condition ("今天刚才买到的") before "我送你一袋" must still be rejected!
  const missingCond = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [{ id: 'soy-price', kind: 'current', evidence: [2] }],
    plans: [['soy-open', 'soy-price', 'soy-gift']],
  });
  assert.equal(missingCond.plans.length, 0);
  assert.ok(missingCond.issues.some(i => i.code === 'AI_ORDER_CONTEXT'));
});

test('2.2 jujube two-tier pricing ("一袋15.9" + "三袋39.9") coexists while conflicting prices for same tier fail', () => {
  const cues = [
    { startMs: 0, endMs: 14000, text: '新疆红枣核小肉厚特别甜' },
    { startMs: 14000, endMs: 28000, text: '想尝鲜的拍一袋只要15.9元' },
    { startMs: 28000, endMs: 42000, text: '囤货直接拍三袋到手39.9元更划算' },
    { startMs: 42000, endMs: 50000, text: '点击下方小黄车立刻抢' },
    { startMs: 50000, endMs: 60000, text: '这一袋改成39.9元' },
  ];
  const c0 = makeCandidate({ id: 'z-open', cueRange: [0, 0], cues, tags: ['钩子', '产品介绍', '卖点'], roles: ['hook', 'intro', 'core'], opening: { group: '红枣卖点', followup: '报两档价格' } });
  const c1 = makeCandidate({ id: 'z-t1', cueRange: [1, 1], cues, tags: ['价格机制'], roles: ['price'], price: { kind: 'current', evidence: [1] }, conditions: { 数量: '1袋', price: 15.9 } });
  const c2 = makeCandidate({ id: 'z-t3', cueRange: [2, 2], cues, tags: ['价格机制'], roles: ['price'], price: { kind: 'current', evidence: [2] }, conditions: { 数量: '3袋', price: 39.9 } });
  const c3 = makeCandidate({ id: 'z-close', cueRange: [3, 3], cues, tags: ['行动指令'], roles: ['purchase'] });
  const cBad = makeCandidate({ id: 'z-bad', cueRange: [4, 4], cues, tags: ['价格机制'], roles: ['price'], price: { kind: 'current', evidence: [4] }, conditions: { 数量: '1袋', price: 39.9 } });

  const input = {
    source: { id: 's1', assetPath: 'assets/live.mp4', durationMs: 65000 },
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 60000 },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 60000 },
    visibility: 'local',
    engineInput: {
      sourceIdentity: 'src-z',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 60000 },
      candidates: [c0, c1, c2, c3, cBad],
      cues,
      cueIndices: [0, 1, 2, 3, 4],
      legacyUnboundedSingleCut: true,
    },
  };

  const ok = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'z-t1', kind: 'current', evidence: [1] },
      { id: 'z-t3', kind: 'current', evidence: [2] },
      { id: 'z-bad', kind: 'current', evidence: [4] },
    ],
    plans: [['z-open', 'z-t1', 'z-t3', 'z-close']],
  });
  assert.equal(ok.plans.length, 1, 'two-tier offer (1 bag 15.9 + 3 bags 39.9) passes');

  // Same pack ("1袋") with conflicting prices (15.9 vs 39.9) must still fail!
  const swapped = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'z-t1', kind: 'current', evidence: [1] },
      { id: 'z-t3', kind: 'current', evidence: [2] },
      { id: 'z-bad', kind: 'current', evidence: [4] },
    ],
    plans: [['z-open', 'z-t1', 'z-bad', 'z-close']],
  });
  assert.equal(swapped.plans.length, 0);
  assert.ok(swapped.issues.some(i => i.code === 'AI_ORDER_PRICE_METADATA'));
});

test('2.3 coherent ~24s complete explanation passes as short variant while incomplete or <18s rejects', () => {
  const cues = [
    { startMs: 0, endMs: 8000, text: '这是我们的便携保温杯' },
    { startMs: 8000, endMs: 16000, text: '316不锈钢内胆保热12小时' },
    { startMs: 16000, endMs: 24000, text: '今天到手39块点击下方下单' },
  ];
  const c0 = makeCandidate({ id: 's-open', cueRange: [0, 0], cues, tags: ['钩子', '产品介绍'], roles: ['hook', 'intro'], opening: { group: '保温杯', followup: '讲材质和价格' } });
  const c1 = makeCandidate({ id: 's-core', cueRange: [1, 1], cues, tags: ['卖点'], roles: ['core'] });
  const c2 = makeCandidate({ id: 's-close', cueRange: [2, 2], cues, tags: ['价格机制', '行动指令'], roles: ['price', 'purchase'], price: { kind: 'current', evidence: [2] } });

  const input = {
    source: { id: 's1', assetPath: 'assets/live.mp4', durationMs: 30000 },
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 24000 },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 24000 },
    visibility: 'local',
    engineInput: {
      sourceIdentity: 'src-short',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 24000 },
      candidates: [c0, c1, c2],
      cues,
      cueIndices: [0, 1, 2],
    },
  };

  const shortOk = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [{ id: 's-close', kind: 'current', evidence: [2] }],
    plans: [['s-open', 's-core', 's-close']],
  });
  assert.equal(shortOk.plans.length, 1);
  assert.equal(shortOk.plans[0].durationVariant, 'short');
  assert.equal(shortOk.plans[0].sourceDurationMs, 24000);

  // Too short (<18s) still rejects
  const tiny = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [{ id: 's-close', kind: 'current', evidence: [2] }],
    plans: [['s-open', 's-close']], // 16000ms
  });
  assert.equal(tiny.plans.length, 0);
  assert.ok(tiny.issues.some(i => i.code === 'AI_ORDER_STRUCTURE' || i.code === 'AI_ORDER_DURATION'));
});

test('2.4 shearling coat overlapping audio auto-dedups cleanly before audit while preserving candidates', () => {
  const cues = [
    { startMs: 0, endMs: 12000, text: '这件皮毛一体外套版型正' }, // cue 0 (12s)
    { startMs: 12000, endMs: 22000, text: '穿起来又保暖又显瘦' }, // cue 1 (10s) -> shared short core!
    { startMs: 22000, endMs: 34000, text: '羊剪绒面料不掉毛还防风' }, // cue 2 (12s)
    { startMs: 34000, endMs: 44000, text: '今天只要299拍一发一' }, // cue 3 (10s)
    { startMs: 44000, endMs: 52000, text: '小黄车一号链接直接拍' }, // cue 4 (8s)
  ];
  const cOpen = makeCandidate({ id: 'coat-open', cueRange: [0, 0], cues, tags: ['钩子', '产品介绍'], roles: ['hook', 'intro'], opening: { group: '外套版型', followup: '讲保暖显瘦' } });
  const cShort = makeCandidate({ id: 'coat-short', cueRange: [1, 1], cues, tags: ['卖点'], roles: ['core'] });
  const cLong = makeCandidate({ id: 'coat-long', cueRange: [1, 2], cues, tags: ['卖点'], roles: ['core'] }); // full-containment of cShort!
  const cPrice = makeCandidate({ id: 'coat-price', cueRange: [3, 3], cues, tags: ['价格机制'], roles: ['price'], price: { kind: 'current', evidence: [3] } });
  const cClose = makeCandidate({ id: 'coat-close', cueRange: [4, 4], cues, tags: ['行动指令'], roles: ['purchase'] });
  // Partial overlap candidate [2, 3] overlapping cLong [1, 2] on cue 2
  const cPartial = makeCandidate({ id: 'coat-partial', cueRange: [2, 3], cues, tags: ['卖点', '价格机制'], roles: ['core', 'price'], price: { kind: 'current', evidence: [3] } });

  const input = {
    source: { id: 's1', assetPath: 'assets/live.mp4', durationMs: 60000 },
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 52000 },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 52000 },
    visibility: 'local',
    engineInput: {
      sourceIdentity: 'src-coat',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 52000 },
      candidates: [cOpen, cShort, cLong, cPrice, cClose, cPartial],
      cues,
      cueIndices: [0, 1, 2, 3, 4],
      legacyUnboundedSingleCut: true,
    },
  };

  // Full containment: cShort + cLong in same plan -> auto-deduped so "保暖、显瘦" plays once
  const fullDedup = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'coat-price', kind: 'current', evidence: [3] },
      { id: 'coat-partial', kind: 'current', evidence: [3] },
    ],
    plans: [['coat-open', 'coat-short', 'coat-long', 'coat-price', 'coat-close']],
  });
  assert.equal(fullDedup.plans.length, 1);
  assert.equal(fullDedup.plans[0].audioDeduped, true);
  // v12 merges contiguous zero-gap clips, so check coverage instead of clip boundaries: 12–22s is heard exactly once.
  assert.equal(fullDedup.plans[0].clips.filter(c => c.startMs < 22000 && c.endMs > 12000).length, 1, 'contained audio only plays once');
  assert.ok(fullDedup.plans[0].clips.some(c => (c.candidateIds ?? [c.candidateId]).includes('coat-short') || (c.candidateIds ?? [c.candidateId]).includes('coat-long')));

  // Original candidates remain intact for another version using cLong directly!
  assert.equal(cShort.startMs, 12000);
  assert.equal(cLong.endMs, 34000);

  // Partial overlap: cShort (12-22s) + cPartial (22-44s no overlap) vs cLong (12-34s) + cPartial (22-44s, overlaps cue 2)
  const partialDedup = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'coat-price', kind: 'current', evidence: [3] },
      { id: 'coat-partial', kind: 'current', evidence: [3] },
    ],
    plans: [['coat-open', 'coat-long', 'coat-partial', 'coat-close']],
  });
  assert.equal(partialDedup.plans.length, 1);
  assert.equal(partialDedup.plans[0].audioDeduped, true);
  const partialClips = partialDedup.plans[0].clips;
  const trimmedClip = partialClips.find(c => (c.candidateIds ?? [c.candidateId]).includes('coat-partial'));
  assert.ok(trimmedClip, 'trimmed coat-partial stays in the plan (possibly merged with its contiguous predecessor)');
  assert.equal(trimmedClip.audioTrimmed, true);
  assert.equal(partialClips.filter(c => c.startMs < 34000 && c.endMs > 22000).length, 1, 'overlapped cue 2 trimmed off later clip and heard once');
  assert.equal(partialClips.reduce((sum, c) => sum + c.endMs - c.startMs, 0), 12000 + 32000 + 8000, 'no duplicated audio after trimming');
});
