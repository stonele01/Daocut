import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STRUCTURE_PLAN_SORT_STORAGE_KEY,
  nextExpandedOpenings,
  rankStructureOpeningGroups,
  readStructurePlanSortMode,
  scoreStructurePlan,
  writeStructurePlanSortMode,
} from './structure-plan-rank.ts';
import { groupStructurePlansByOpening, type StructurePlan, type StructurePlansState } from './structure-workspace.ts';

const scope = { sourceId: 's', productId: 'p', intervalId: 'i', startMs: 0, endMs: 60000 };

function makePlan(id: string, overrides: Partial<StructurePlan> = {}): StructurePlan {
  return {
    id,
    version: 'ai-structure-plans-v6',
    scope,
    speed: 1.3,
    durationMs: 36000,
    coreIds: ['core-a', 'core-b'],
    coreLabels: { 'core-a': '核心卖点A', 'core-b': '核心卖点B' },
    clips: [
      {
        candidateId: `${id}-open`,
        sourceId: 's',
        startMs: 0,
        endMs: 5200,
        text: '外面平时卖199元，今天直播间对比直接99元到手。',
        roles: ['hook', 'offer'],
        coreIds: [],
        speed: 1.3,
      },
      {
        candidateId: `${id}-c1`,
        sourceId: 's',
        startMs: 6000,
        endMs: 19000,
        text: '第一点面料透气不闷汗，夏天穿一整天都很清爽。',
        roles: ['core'],
        coreIds: ['core-a'],
        speed: 1.3,
      },
      {
        candidateId: `${id}-c2`,
        sourceId: 's',
        startMs: 20000,
        endMs: 33000,
        text: '第二点立体剪裁显瘦遮肉，洗完也不容易变形。',
        roles: ['core'],
        coreIds: ['core-b'],
        speed: 1.3,
      },
      {
        candidateId: `${id}-close`,
        sourceId: 's',
        startMs: 34000,
        endMs: 46800,
        text: '喜欢的直接点击下方小黄车拍下，今天还送运费险。',
        roles: ['purchase'],
        coreIds: [],
        speed: 1.3,
      },
    ],
    ...overrides,
  };
}

function makeState(plans: StructurePlan[], extra: Partial<StructurePlansState> = {}): StructurePlansState {
  return {
    status: 'complete',
    version: 'ai-structure-plans-v6',
    taskKey: 'task-1',
    plans,
    ...extra,
  };
}

test('storage helpers safely default to recommended, persist default, and survive throwing storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
  });
  try {
    assert.equal(readStructurePlanSortMode(), 'recommended');
    writeStructurePlanSortMode('default');
    assert.equal(store.get(STRUCTURE_PLAN_SORT_STORAGE_KEY), 'default');
    assert.equal(readStructurePlanSortMode(), 'default');
    writeStructurePlanSortMode('recommended');
    assert.equal(readStructurePlanSortMode(), 'recommended');

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem() { throw new Error('denied'); },
        setItem() { throw new Error('quota'); },
      },
    });
    assert.equal(readStructurePlanSortMode(), 'recommended');
    assert.doesNotThrow(() => writeStructurePlanSortMode('default'));
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }
});

test('ranking is strictly read-only and default mode preserves exact original order', () => {
  const crisp = makePlan('plan-crisp');
  const seeding = makePlan('plan-seeding', { noPriceSeeding: true });
  const bad = makePlan('plan-bad', {
    clips: [
      { ...crisp.clips[0]!, candidateId: 'bad-open', text: '普通介绍一下产品。', roles: ['intro'] },
      { ...crisp.clips[1]!, text: '我等会给你解释为什么那么蓬，然后' },
    ],
  });
  const plans = [bad, seeding, crisp];
  const state = makeState(plans);
  const rawGroups = groupStructurePlansByOpening(plans);
  const beforePlans = JSON.stringify(plans);
  const beforeGroups = JSON.stringify(rawGroups);

  const defaultResult = rankStructureOpeningGroups(rawGroups, state, 'default');
  assert.deepEqual(defaultResult.groups.map(g => g.plans[0]!.id), ['plan-bad', 'plan-seeding', 'plan-crisp']);

  const recommendedResult = rankStructureOpeningGroups(rawGroups, state, 'recommended');
  assert.equal(recommendedResult.groups[0]!.plans[0]!.id, 'plan-crisp');
  assert.equal(JSON.stringify(plans), beforePlans);
  assert.equal(JSON.stringify(rawGroups), beforeGroups);
});

test('recommended mode ranks crisp price-contrast hook above fluff, empty promises, half sentences, ops chatter, and seeding', () => {
  const crisp = makePlan('crisp');
  const withOpening = (id: string, mutate: (base: StructurePlan) => StructurePlan['clips']) => {
    const base = makePlan(id);
    return { ...base, clips: mutate(base) };
  };
  const fluff = withOpening('fluff', b => [
    { ...b.clips[0]!, text: '姐妹们，听我说，你看啊，原价199今天只要99。' },
    ...b.clips.slice(1),
  ]);
  const emptyPromise = withOpening('empty-promise', b => [
    b.clips[0]!,
    { ...b.clips[1]!, text: '我等会给你解释为什么那么蓬松显脸小。' },
    ...b.clips.slice(2),
  ]);
  const trailingConj = withOpening('trailing-conj', b => [
    b.clips[0]!,
    { ...b.clips[1]!, text: '这款面料上身非常舒服，而且' },
    ...b.clips.slice(2),
  ]);
  const halfCountdown = withOpening('half-countdown', b => [
    ...b.clips.slice(0, 3),
    { ...b.clips[3]!, text: '库存不多了，三，二' },
  ]);
  const opsChatter = withOpening('ops-chatter', b => [
    b.clips[0]!,
    { ...b.clips[1]!, text: '等等后台卡了改一下链接再继续讲。' },
    ...b.clips.slice(2),
  ]);
  const seeding = makePlan('seeding', { noPriceSeeding: true });
  const duplicateClip = withOpening('dup', b => [
    b.clips[0]!,
    { ...b.clips[1]!, text: '第一点面料透气不闷汗，夏天穿一整天都很清爽。' },
    { ...b.clips[2]!, text: '第一点面料透气不闷汗，夏天穿一整天都很清爽！' },
    b.clips[3]!,
  ]);

  const crispRank = scoreStructurePlan(crisp, { usable: true });
  assert.equal(crispRank.tier, 'top');
  assert.deepEqual(crispRank.warnings, []);
  assert.ok(crispRank.highlights.includes('价格对比开头'));
  assert.ok(crispRank.highlights.includes('时长合规'));

  for (const [candidate, expectedWarning] of [
    [fluff, '开头略拖沓'],
    [emptyPromise, '含待解释承诺'],
    [trailingConj, '疑似半截句'],
    [halfCountdown, '疑似半截句'],
    [opsChatter, '含运营杂句'],
    [seeding, '无报价纯种草'],
    [duplicateClip, '口播重复'],
  ] as const) {
    const rank = scoreStructurePlan(candidate, { usable: true });
    assert.equal(rank.tier, 'check', `${candidate.id} should be check tier`);
    assert.ok(rank.warnings.includes(expectedWarning), `${candidate.id} missing warning ${expectedWarning}`);
    assert.ok(crispRank.score > rank.score, `crisp (${crispRank.score}) should outrank ${candidate.id} (${rank.score})`);
  }

  const allPlans = [seeding, opsChatter, halfCountdown, trailingConj, emptyPromise, fluff, duplicateClip, crisp];
  const ranked = rankStructureOpeningGroups(groupStructurePlansByOpening(allPlans), makeState(allPlans), 'recommended');
  assert.equal(ranked.groups[0]!.plans[0]!.id, 'crisp');
  assert.equal(ranked.groups.length, allPlans.length, 'demoted plans must never be deleted');
});

test('host sales patter, single greeting, and complete countdown are not penalized as defects', () => {
  const hostPatterPlan = makePlan('host-patter', {
    clips: [
      { ...makePlan('x').clips[0]!, text: '姐妹们，原价199今天只要99。' },
      { ...makePlan('x').clips[1]!, text: '喊运营把运费取消了，偏远地区也包邮，直接拍。' },
      makePlan('x').clips[2]!,
      { ...makePlan('x').clips[3]!, text: '准备好了吗，三，二，一，上车！' },
    ],
  });
  const rank = scoreStructurePlan(hostPatterPlan, { usable: true });
  assert.deepEqual(rank.warnings, []);
  assert.equal(rank.tier, 'top');
});

test('empty clips, unusable plans, and issue-referenced clips are demoted without deletion', () => {
  const empty = makePlan('empty', { clips: [] });
  assert.equal(scoreStructurePlan(empty).tier, 'check');

  const valid = makePlan('valid');
  const flagged = makePlan('flagged');
  const state: StructurePlansState = {
    status: 'failed',
    version: 'ai-structure-plans-v6',
    plans: [flagged, valid],
    usablePlanIds: ['valid'],
    issues: [{ code: 'AUDIO_CHECK', message: '核对', candidateId: 'flagged-c1' }],
  };
  const ranked = rankStructureOpeningGroups(groupStructurePlansByOpening(state.plans), state, 'recommended');
  assert.deepEqual(ranked.groups.map(g => g.plans[0]!.id), ['valid', 'flagged']);
  assert.ok(ranked.rankByPlanId.get('flagged')!.warnings.includes('暂不可导出'));
  assert.ok(ranked.rankByPlanId.get('flagged')!.warnings.includes('存在分析提示'));
});

test('uniform equal-score plans preserve exact original order across 256 plans and synthetic-plan-a/b', () => {
  const batch = Array.from({ length: 256 }, (_, i) => makePlan(`batch-ui-plan-${i + 1}`, {
    clips: makePlan(`batch-ui-plan-${i + 1}`).clips.map((c, ci) => ({
      ...c,
      candidateId: `opening-${i}-clip-${ci}`,
    })),
  }));
  const rankedBatch = rankStructureOpeningGroups(groupStructurePlansByOpening(batch), makeState(batch), 'recommended');
  assert.deepEqual(rankedBatch.groups.map(g => g.plans[0]!.id), batch.map(p => p.id));

  const syntheticA: StructurePlan = {
    id: 'synthetic-plan-a',
    version: 'fixture-v1',
    scope,
    speed: 1,
    durationMs: 7000,
    coreIds: ['synthetic-core'],
    coreLabels: { 'synthetic-core': '合成核心购买理由' },
    clips: [
      { candidateId: 'h-a', sourceId: 's', startMs: 0, endMs: 2000, text: '这是合成钩子甲', roles: ['hook'], coreIds: [] },
      { candidateId: 'core', sourceId: 's', startMs: 4000, endMs: 7000, text: '这是合成核心购买理由', roles: ['core'], coreIds: ['synthetic-core'] },
      { candidateId: 'close', sourceId: 's', startMs: 12000, endMs: 14000, text: '需要的点击购买', roles: ['purchase'], coreIds: [] },
    ],
  };
  const syntheticB: StructurePlan = {
    ...syntheticA,
    id: 'synthetic-plan-b',
    clips: [
      { ...syntheticA.clips[0]!, candidateId: 'h-b', startMs: 8000, endMs: 10000, text: '这是合成钩子乙' },
      syntheticA.clips[1]!,
      syntheticA.clips[2]!,
    ],
  };
  const rankedSynthetic = rankStructureOpeningGroups(
    groupStructurePlansByOpening([syntheticA, syntheticB]),
    makeState([syntheticA, syntheticB]),
    'recommended',
  );
  assert.deepEqual(rankedSynthetic.groups.map(g => g.plans[0]!.id), ['synthetic-plan-a', 'synthetic-plan-b']);
});

test('structure-rules-entry-browser fixture keeps opening-0 first and opening-1 second', () => {
  const clips = [
    { sourceId: 's', candidateId: 'c0', startMs: 0, endMs: 2000, text: '完整钩子', roles: ['hook'], coreIds: [], speed: 1.3 as const },
    { sourceId: 's', candidateId: 'c1', startMs: 4000, endMs: 7000, text: '完整卖点', roles: ['core'], coreIds: ['core'], speed: 1.3 as const },
    { sourceId: 's', candidateId: 'c2', startMs: 8000, endMs: 10000, text: '现在下单', roles: ['purchase'], coreIds: [], speed: 1.3 as const },
  ];
  const seedPlans: StructurePlan[] = Array.from({ length: 70 }, (_, i) => ({
    id: i ? `seed-plan-${i + 1}` : 'new-plan',
    version: 'ai-structure-plans-v4',
    scope: { sourceId: 's', productId: 'p', intervalId: 'i', startMs: 0, endMs: 12000 },
    speed: 1.3,
    durationMs: 7000 / 1.3,
    coreIds: ['core'],
    clips: [
      {
        ...clips[0]!,
        candidateId: `opening-${i}`,
        roles: ['hook', i === 0 ? 'offer' : i === 1 ? 'pain' : 'core'],
        text: i === 0 ? '原价99元现在只要59元' : i === 1 ? '干燥起皮先看这里' : `完整卖点开头${i + 1}`,
      },
      ...clips.slice(1),
    ],
  }));

  const ranked = rankStructureOpeningGroups(groupStructurePlansByOpening(seedPlans), makeState(seedPlans), 'recommended');
  assert.equal(ranked.groups[0]!.openingId, 'opening-0');
  assert.equal(ranked.groups[1]!.openingId, 'opening-1');
  assert.equal(ranked.groups[2]!.openingId, 'opening-2');
});

test('within-group ranking promotes higher scoring variant while preserving ties', () => {
  const weakVariant = makePlan('v-weak', {
    clips: [
      makePlan('x').clips[0]!,
      { ...makePlan('x').clips[1]!, text: '我等会给你解释原理' },
      makePlan('x').clips[2]!,
      makePlan('x').clips[3]!,
    ],
  });
  const strongVariant = makePlan('v-strong', {
    clips: [
      { ...makePlan('x').clips[0]! },
      ...makePlan('x').clips.slice(1),
    ],
  });
  // Same opening candidateId so they merge into one opening group
  strongVariant.clips[0] = { ...weakVariant.clips[0]! };
  const plans = [weakVariant, strongVariant];
  const ranked = rankStructureOpeningGroups(groupStructurePlansByOpening(plans), makeState(plans), 'recommended');
  assert.equal(ranked.groups.length, 1);
  assert.deepEqual(ranked.groups[0]!.plans.map(p => p.id), ['v-strong', 'v-weak']);
});

test('nextExpandedOpenings preserves opened groups across sort changes and resets on task change', () => {
  const groups = [{ key: 'g1' }, { key: 'g2' }, { key: 'g3' }];
  const reordered = [{ key: 'g2' }, { key: 'g3' }, { key: 'g1' }];
  const kept = nextExpandedOpenings(new Set(['g1', 'g3']), reordered, false);
  assert.deepEqual([...kept], ['g1', 'g3']);
  const reset = nextExpandedOpenings(kept, reordered, true);
  assert.deepEqual([...reset], ['g2']);
});
