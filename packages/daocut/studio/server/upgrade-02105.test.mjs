import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cleanNonCurrencyText,
  extractSpokenPrices,
  hasSpokenNumericPrice,
  parseChineseInt,
  parseSpokenAmountToken,
} from './spoken-price.mjs';
import { extractCurrentPriceAmount, resolveProductFinalPrice } from './product-final-price.mjs';
import { combineDiscoveryWindows } from './product-discovery.mjs';
import {
  classifyCandidateSpeaker,
  hasTrailingBecauseClause,
  healSemanticBreathingBlocks,
  isHostHighEnergyClaim,
  isVerifiedPhysicalCut,
  refineCandidateWithWords,
} from './speech-granularity.mjs';
import { inspectCompositionInput } from './structure-composition.mjs';
import { COMPLETE_SPEECH_SCHEMA } from './text-structure.mjs';
import { AI_STRUCTURE_ORDER_VERSION, validateAiStructureOrder } from './ai-structure-order.mjs';
import {
  checkAiPricedPreflight,
  EDITOR_GRADE_VERSION,
  flexibleInput,
  validateAiPricedResponse,
} from './ai-structure-priced.mjs';
import { AI_STRUCTURE_VERSION } from './ai-structure.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';

const TMP_BASE = join(process.env.TEMP || process.env.TMP || tmpdir(), 'daocut-02105-tests');

function makeCharWords(cues) {
  const words = [];
  for (const cue of cues) {
    const chars = [...String(cue.text ?? '')];
    if (!chars.length) continue;
    const step = (cue.endMs - cue.startMs) / chars.length;
    for (let i = 0; i < chars.length; i++) {
      words.push({
        text: chars[i],
        startMs: Math.round(cue.startMs + i * step),
        endMs: Math.round(cue.startMs + (i + 1) * step),
      });
    }
  }
  return words;
}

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

// =========================================================================
// 1. Spoken-Price Single Source of Truth + Adversarial False-Positive Traps
// =========================================================================
test('0.2.105 P1: spoken-price parses 中文块毛 / 幺 / 千 / 满减 accurately and blocks all adversarial traps', () => {
  // Positives
  assert.equal(parseChineseInt('一千零九十九'), 1099);
  assert.equal(parseChineseInt('一千三百九十九'), 1399);
  assert.equal(parseChineseInt('两千零八十'), 2080);
  assert.equal(parseChineseInt('一千五'), 1500);
  assert.equal(parseChineseInt('二百零五'), 205);
  assert.equal(parseChineseInt('二百五'), 250);
  assert.equal(parseChineseInt('幺五九'), 159);
  assert.equal(parseSpokenAmountToken('21块八'), 21.8);

  assert.equal(extractCurrentPriceAmount('九块九，九块九包邮！'), 9.9);
  assert.equal(extractCurrentPriceAmount('今天只要五块八！'), 5.8);
  assert.equal(extractCurrentPriceAmount('加绒喇叭牛仔裤今天幺五九上链接！'), 159);
  assert.equal(extractCurrentPriceAmount('幺九九！'), 199);
  assert.equal(extractCurrentPriceAmount('九十九上！'), 99);
  assert.equal(extractCurrentPriceAmount('自己看直播价格，一千零九十九。'), 1099);
  assert.equal(extractCurrentPriceAmount('一块。一块。'), 1);
  assert.equal(extractCurrentPriceAmount('21块八上车！'), 21.8);
  assert.equal(extractCurrentPriceAmount('纯牛皮的品牌订单，直接干到159，再减十块。'), 149);
  assert.equal(extractCurrentPriceAmount('六十九减十块。'), 59);
  assert.equal(extractCurrentPriceAmount('今天只要321块钱。'), 321);
  assert.equal(extractCurrentPriceAmount('九块'), 9);
  assert.equal(extractCurrentPriceAmount('只要九块'), 9);
  assert.equal(extractCurrentPriceAmount('五元'), 5);
  assert.equal(extractCurrentPriceAmount('一元'), 1);
  assert.equal(extractCurrentPriceAmount('两块钱'), 2);

  assert.equal(hasSpokenNumericPrice('九块九！'), true);
  assert.equal(hasSpokenNumericPrice('九块'), true);
  assert.equal(hasSpokenNumericPrice('五元'), true);
  assert.equal(hasSpokenNumericPrice('幺五九。'), true);
  assert.equal(hasSpokenNumericPrice('九十九上！'), true);

  // Adversarial traps: MUST return null / [] / false
  const traps = [
    '不要出什么幺蛾子',
    '老幺过来试穿一下',
    '姐妹们一块儿买更划算',
    '两件一块拍',
    '这件衣服用了两块布拼接',
    '这件衣服用了两 块布拼接',
    '给你们看三块面料',
    '给你们看三 块面料',
    '差不多两三块的样子',
    '一米七二也能穿得很好看',
    '一共17片面膜',
    '一共就一千三百件，一共就一千三，现在还有五百件',
    '他家这个鹅绒一吨150万。',
    '上300单准备！',
    '321一号链接赶紧拍！',
    '我数三个数，拼手速，321。',
    '9.9新品首发活动',
    '衣长55公分，胸围110',
    '95的羽绒充绒量很足',
    '一瓶100毫升能用很久',
    '平时外面卖两三百呢',
    '发货时间大概3-5天',
  ];
  for (const trap of traps) {
    assert.deepEqual(extractSpokenPrices(trap), [], `trap should extract zero prices: ${trap}`);
    assert.equal(extractCurrentPriceAmount(trap), null, `trap should yield null current price: ${trap}`);
    assert.equal(hasSpokenNumericPrice(trap), false, `trap should return hasSpokenNumericPrice=false: ${trap}`);
  }

  // Product discovery window boundary conflict check: 幺五九 vs 九块九 must NOT merge across windows
  const discCues = [
    { startMs: 0, endMs: 4000, text: '加绒喇叭牛仔裤今日特价幺五九。' },
    { startMs: 4000, endMs: 8000, text: '一条就发。' },
    { startMs: 8000, endMs: 12000, text: '接下来这个牛仔裤九块九秒杀！' },
    { startMs: 12000, endMs: 16000, text: '库存不多。' },
  ];
  const merged = combineDiscoveryWindows({
    sourceId: 's',
    runId: 'r',
    durationMs: 16000,
    cues: discCues,
    windows: [
      { index: 0, coreFirst: 0, coreLast: 1, firstCue: 0, lastCue: 1 },
      { index: 1, coreFirst: 2, coreLast: 3, firstCue: 2, lastCue: 3 },
    ],
    results: [
      {
        products: [{ key: 'a', name: '牛仔裤', variant: '', aliases: [], evidence: [0] }],
        ranges: [{ key: 'a', firstCue: 0, lastCue: 1, kind: 'lecture', reason: '原话明确讲解', evidence: [0], scopeStatus: 'confirmed' }],
        issues: [],
      },
      {
        products: [{ key: 'a', name: '牛仔裤', variant: '', aliases: [], evidence: [2] }],
        ranges: [{ key: 'a', firstCue: 2, lastCue: 3, kind: 'lecture', reason: '原话明确讲解', evidence: [2], scopeStatus: 'confirmed' }],
        issues: [],
      },
    ],
  });
  assert.equal(merged.intervals.length, 2, '159 and 9.9 windows must keep separate intervals');
});

// =========================================================================
// 2. Speaker Strong vs Weak Evidence (offscreen_assistant vs host)
// =========================================================================
test('0.2.105 P2: primary speaker 7.84s 九块九 shout with acousticMismatch rescues while non-primary/anchor/weak traps stay blocked', () => {
  const speakerStats = { enabled: true, primarySpeaker: '1', primarySpeakers: new Set(['1']) };

  // Positive: 7.84s primary speaker shouting deal with acousticMismatch=true
  const posLines = [{
    startMs: 0,
    endMs: 7840,
    text: '多少钱？九块九，九块九买一盒，今天全部按九块九上车！',
    speaker: '1',
    acousticMismatch: true,
  }];
  const posClass = classifyCandidateSpeaker(posLines, speakerStats);
  assert.equal(posClass?.speakerRole === 'offscreen_assistant', false, 'primary speaker 7.84s deal must NOT become offscreen_assistant');

  // Adversarial trap 1: non-primary speaker ('2') shouting 九块九 with acousticMismatch
  const nonPrimaryLines = [{
    startMs: 0,
    endMs: 7840,
    text: '多少钱？九块九，九块九买一盒，今天全部按九块九上车！',
    speaker: '2',
    acousticMismatch: true,
  }];
  assert.equal(classifyCandidateSpeaker(nonPrimaryLines, speakerStats)?.speakerRole, 'offscreen_assistant');

  // Adversarial trap 2: primary speaker hesitant/restore phrase
  const restoreLines = [{
    startMs: 0,
    endMs: 4000,
    text: '先不上，恢复到79吧',
    speaker: '1',
    acousticMismatch: true,
  }];
  assert.equal(classifyCandidateSpeaker(restoreLines, speakerStats)?.speakerRole, 'offscreen_assistant');

  // Adversarial trap 3: short 800ms backchannel '嗯嗯'
  const backchannelLines = [{
    startMs: 0,
    endMs: 800,
    text: '嗯嗯',
    speaker: '1',
    acousticMismatch: true,
  }];
  assert.equal(classifyCandidateSpeaker(backchannelLines, speakerStats)?.speakerRole, 'offscreen_assistant');

  // Adversarial trap 4: hesitant primary speaker >=3s acousticMismatch must stay offscreen_assistant
  assert.equal(
    classifyCandidateSpeaker([{
      startMs: 0,
      endMs: 4200,
      text: '我觉得可能先等等吧。',
      speaker: '1',
      acousticMismatch: true,
    }], speakerStats)?.speakerRole,
    'offscreen_assistant',
  );

  // isHostHighEnergyClaim adversarial traps (ALL supply full valid roles/requires/conditions so precondition guards don't mask real logic!)
  assert.equal(
    isHostHighEnergyClaim(
      { text: '九块九！', startMs: 0, endMs: 1200 },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, emotionHook: true, speaker: '1', price: { kind: 'current' }, subject: { kind: 'self' } },
      { visualReject: true },
    ),
    false,
    'visualReject must block claim',
  );
  assert.equal(
    isHostHighEnergyClaim(
      { text: '九块九！', startMs: 0, endMs: 1200 },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, emotionHook: true, speaker: '1', price: { kind: 'current' }, subject: { kind: 'other' } },
      undefined,
    ),
    false,
    'subject=other must block claim',
  );
  assert.equal(
    isHostHighEnergyClaim(
      { text: '平时卖99', startMs: 0, endMs: 1200 },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, emotionHook: true, speaker: '1', price: { kind: 'reference' }, subject: { kind: 'self' } },
      undefined,
    ),
    false,
    'reference anchor must not be rescued as host high-energy deal claim',
  );
  assert.equal(
    isHostHighEnergyClaim(
      { text: '可能就是99吧', startMs: 0, endMs: 2500 },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, speaker: '1', price: { kind: 'current' }, subject: { kind: 'self' } },
      undefined,
    ),
    false,
    'hesitant bare numeric price without genuine high energy must stay blocked',
  );
  assert.equal(
    isHostHighEnergyClaim(
      { text: '对，九块九！', startMs: 0, endMs: 3000 },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, emotionHook: true, price: { kind: 'current' }, subject: { kind: 'self' } },
      undefined,
      {
        lines: [{ startMs: 0, endMs: 800, text: '对，', speaker: '1' }, { startMs: 800, endMs: 3000, text: '九块九！', speaker: '2' }],
        speakerStats,
      },
    ),
    false,
    'mixed primary-filler + speaker=2 quote must NOT be rescued as host',
  );
});

// =========================================================================
// 3. Mutator-Validator Contracts, Micro-Patch, split-and-excised & Dangling Fragments
// =========================================================================
test('0.2.105 P3: inverted causal closing CTA, 720ms numeric current micro-patch, contiguous split-and-excised, and dangling fragments', () => {
  // 3a: Inverted causal closing CTA (加绒喇叭牛仔裤 + short complete predicates) must NOT trigger hasTrailingBecauseClause
  const invertedCtaText = '拼手速，只给大家一波这个价格，因为这个裤子我想改天好好剧透一下';
  assert.equal(hasTrailingBecauseClause(invertedCtaText), false, 'complete inverted causal CTA is not trailing-because');
  assert.equal(hasTrailingBecauseClause('赶紧拍，因为便宜'), false);
  assert.equal(hasTrailingBecauseClause('现在拍，因为价格便宜'), false);
  assert.equal(hasTrailingBecauseClause('抓紧上车，因为库存不多'), false);
  assert.equal(hasTrailingBecauseClause('今天破价29，因为这批专柜尾货'), true, 'genuine incomplete noun-only because setup must still be flagged');
  assert.equal(hasTrailingBecauseClause('赶紧拍，因为最后'), true, 'truncated trailing 因为最后 must be flagged');
  assert.equal(hasTrailingBecauseClause('赶紧拍，因为最后一批'), false);
  assert.equal(hasTrailingBecauseClause('你自己看评论，因为。'), true);
  assert.equal(hasTrailingBecauseClause('长度是62公分，而且下面能收边，因为在专柜里。'), true);

  const cues3a = [
    { startMs: 0, endMs: 5000, text: '这条加绒喇叭牛仔裤版型显腿长。' },
    { startMs: 5500, endMs: 12000, text: '高弹复合加绒穿到零下十度不显胖。' },
    { startMs: 12500, endMs: 16500, text: '今天只要159块钱。' },
    { startMs: 17000, endMs: 22550, text: invertedCtaText },
    { startMs: 24000, endMs: 26500, text: '介绍一下。' },
  ];
  const cands3a = [
    makeCand('c0', 0, cues3a[0], ['hook', 'intro']),
    makeCand('c1', 1, cues3a[1], ['core']),
    makeCand('c2', 2, cues3a[2], ['price'], { price: { kind: 'current', evidence: [2] } }),
    makeCand('c3', 3, cues3a[3], ['purchase']),
    makeCand('c4', 4, cues3a[4], ['hook']),
  ];
  const byId3a = new Map(cands3a.map(c => [c.id, c]));
  const reviews3a = new Map(cands3a.map(c => [c.id, { candidateId: c.id, review: c.details.composition }]));
  const healed3a = healSemanticBreathingBlocks(
    ['c0', 'c1', 'c2', 'c3'].map(id => ({ candidateId: id })),
    { engine: { scope: { sourceId: 's1' }, cues: cues3a, cueIndices: [0, 1, 2, 3, 4], candidates: cands3a }, byId: byId3a, reviews: reviews3a, eligibleItems: cands3a },
  );
  assert.equal(healed3a.ok, true);
  assert.deepEqual(healed3a.entries.map(e => e.candidateId), ['c0', 'c1', 'c2', 'c3'], 'must NOT append unrelated 介绍一下 after closing purchase');
  const orderRes3a = validateAiStructureOrder(makeV12Input(cues3a, cands3a), { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['c0', 'c1', 'c2', 'c3']] });
  assert.equal(orderRes3a.plans.length, 1, JSON.stringify(orderRes3a.issues));

  // 3b: Micro-patch floor (720ms "九十九上！" passes, 320ms / non-numeric / reference / 690ms "抓紧时间。" blocked)
  const makeMicroTest = (text, durMs, roles, priceObj, m1Roles = ['core']) => {
    const cues = [
      { startMs: 0, endMs: 4500, text: '超厚牛奶绒专柜床盖。' },
      { startMs: 5000, endMs: 11000, text: '双面加厚机洗不变形。' },
      { startMs: 13000, endMs: 13000 + durMs, text },
      { startMs: 15800, endMs: 21500, text: '最后三百单赶紧去拍！' },
    ];
    const cands = [
      makeCand('m0', 0, cues[0], ['hook', 'intro']),
      makeCand('m1', 1, cues[1], m1Roles),
      makeCand('m2', 2, cues[2], roles, priceObj ? { price: priceObj } : {}),
      makeCand('m3', 3, cues[3], ['purchase']),
    ];
    const prices = new Map([['m2', { id: 'm2', kind: priceObj?.kind ?? 'current', evidence: [2] }]]);
    return validateAiStructureOrder(makeV12Input(cues, cands), { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['m0', 'm1', 'm2', 'm3']] }, { priceDecisions: prices });
  };
  assert.equal(makeMicroTest('九十九上！', 720, ['price'], { kind: 'current', evidence: [2] }).plans.length, 1, '720ms numeric current price must pass');
  assert.ok(makeMicroTest('九块九。', 320, ['price'], { kind: 'current', evidence: [2] }).issues.length > 0, '320ms below MIN_CUT_DURATION_MS must still fail');
  assert.equal(makeMicroTest('超值！', 720, ['core'], null, ['trust']).issues[0]?.code, 'AI_ISOLATED_MICRO_PATCH');
  assert.equal(makeMicroTest('99元', 720, ['price'], { kind: 'reference', evidence: [2] }).issues[0]?.code, 'AI_ISOLATED_MICRO_PATCH');
  assert.equal(makeMicroTest('抓紧时间。', 690, ['core'], null, ['trust']).issues[0]?.code, 'AI_ISOLATED_MICRO_PATCH');

  // 3c: split-and-excised / split-long-sentence contiguous tail (大咖鹅 639 cue)
  const cues639 = [{
    startMs: 2978950,
    endMs: 2997930,
    text: '一定穿那种薄薄的，哎，当你穿在身上那一刻，一点重量都没有，但是就是非常的保暖，主要今天价格便宜哈，今天是634块钱，本来是899，因为是清货的，只有1000来件，我们直接破到了639。',
  }];
  const words639 = makeCharWords(cues639);
  const refined639 = refineCandidateWithWords(cues639, words639);
  const seg639 = refined639.find(s => s.text.includes('639'));
  assert.ok(seg639, '639 tail segment must be emitted by refineCandidateWithWords');
  const cand639New = {
    startMs: seg639.startMs,
    endMs: seg639.endMs,
    text: seg639.text,
    details: {
      granularity: {
        physicalCut: {
          mode: seg639.mode,
          sourceStartMs: cues639[0].startMs,
          sourceEndMs: cues639[0].endMs,
          sourceText: cues639[0].text,
          cutStartMs: seg639.startMs,
          cutEndMs: seg639.endMs,
          cutText: seg639.text,
          strippedLeading: seg639.strippedLeading,
          strippedTrailing: seg639.strippedTrailing,
          strippedInternal: seg639.strippedInternal,
        },
      },
    },
  };
  assert.equal(isVerifiedPhysicalCut(cand639New, cues639, words639).valid, true, 'newly produced 639 cut must verify');
  // Legacy 0.2.104 saved split-and-excised shape must also verify without re-transcribing
  assert.equal(isVerifiedPhysicalCut({ ...cand639New, startMs: cand639New.startMs + 50 }, cues639, words639).valid, false);
  assert.equal(isVerifiedPhysicalCut({ ...cand639New, text: '我们直接破到了599。' }, cues639, words639).valid, false);
  // Also verify contiguous slice with polluted sibling strippedInternal (no word boundary drift)
  const candPollutedNoWords = {
    startMs: cues639[0].startMs,
    endMs: cues639[0].endMs,
    text: cues639[0].text,
    details: {
      granularity: {
        physicalCut: {
          mode: 'split-and-excised',
          sourceStartMs: cues639[0].startMs,
          sourceEndMs: cues639[0].endMs,
          sourceText: cues639[0].text,
          cutStartMs: cues639[0].startMs,
          cutEndMs: cues639[0].endMs,
          cutText: cues639[0].text,
          strippedLeading: [],
          strippedTrailing: [],
          strippedInternal: ['哈', '今天是634块钱，本来是899，因为是清货的，'],
        },
      },
    },
  };
  assert.equal(isVerifiedPhysicalCut(candPollutedNoWords, cues639).valid, true);
  assert.equal(isVerifiedPhysicalCut({ ...cand639New, details: { granularity: { physicalCut: { ...cand639New.details.granularity.physicalCut, strippedInternal: ['哈', '今天是634块钱，本来是899，因为是清货的，'] } } } }, cues639, words639).valid, true, 'legacy contiguous split-and-excised with sibling strippedInternal must verify');

  // 3d: Bare lead-in fragment ("我我可以这样讲") and dangling predicate tail ("拍立减是" / "我不多")
  const fragCues = [
    { startMs: 0, endMs: 4000, text: '第一款大咖鹅羽绒服。' },
    { startMs: 4100, endMs: 5600, text: '我我可以这样讲' },
    { startMs: 5650, endMs: 9200, text: '90高蓬松鹅绒比普通羽绒轻薄保暖。' },
    { startMs: 12000, endMs: 15200, text: '这个补贴是怎么领的？拍立减是' },
    { startMs: 15300, endMs: 18500, text: '拍下去直接立减不用等返现。' },
    { startMs: 20000, endMs: 24000, text: '今天破价639元直接上！' },
    { startMs: 25000, endMs: 29000, text: '最后三百件赶紧抢！' },
  ];
  const fragCands = [
    makeCand('f0', 0, fragCues[0], ['hook', 'intro']),
    makeCand('f1', 1, fragCues[1], ['core', 'hook']),
    makeCand('f2', 2, fragCues[2], ['core']),
    makeCand('f3', 3, fragCues[3], ['offer']),
    makeCand('f4', 4, fragCues[4], ['offer']),
    makeCand('f5', 5, fragCues[5], ['price'], { price: { kind: 'current', evidence: [5] } }),
    makeCand('f6', 6, fragCues[6], ['purchase']),
  ];
  const fragInput = makeV12Input(fragCues, fragCands);
  const badLeadinStandalone = validateAiStructureOrder(fragInput, { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['f0', 'f1', 'f4', 'f5', 'f6']] });
  assert.equal(badLeadinStandalone.issues.some(i => i.code === 'AI_INCOMPLETE_LEADIN_FRAGMENT'), true, 'standalone 我我可以这样讲 must be rejected');
  const badDanglingTail = validateAiStructureOrder(fragInput, { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['f0', 'f2', 'f3', 'f5', 'f6']] });
  assert.equal(badDanglingTail.issues.some(i => i.code === 'AI_DANGLING_INCOMPLETE_CLAUSE'), true, 'un-chained 拍立减是 must be rejected');
  // Even at interval end (no cue after) OR followed <=1500ms by non-adjacent cue (gap >1 in cueRange), dangling fragment must still reject
  const endCues = [
    { startMs: 0, endMs: 4000, text: '第一款大咖鹅羽绒服。' },
    { startMs: 4100, endMs: 9200, text: '90高蓬松鹅绒。' },
    { startMs: 9500, endMs: 13500, text: '破价639元直接上！' },
    { startMs: 14000, endMs: 17000, text: '最后三百件赶紧抢！' },
    { startMs: 18000, endMs: 21000, text: '这个补贴是怎么领的？拍立减是' },
  ];
  const endCands = [
    makeCand('ec0', 0, endCues[0], ['hook', 'intro']),
    makeCand('ec1', 1, endCues[1], ['core']),
    makeCand('ec2', 2, endCues[2], ['price'], { price: { kind: 'current', evidence: [2] } }),
    makeCand('ec3', 3, endCues[3], ['purchase']),
    makeCand('ec4', 4, endCues[4], ['offer']),
  ];
  const endFail = validateAiStructureOrder(makeV12Input(endCues, endCands), { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['ec0', 'ec1', 'ec2', 'ec4', 'ec3']] });
  assert.equal(endFail.issues.some(i => i.code === 'AI_DANGLING_INCOMPLETE_CLAUSE'), true, 'dangling tail at interval end must reject');
  // Non-adjacent jump within 1500ms (cue 3 -> cue 5) must reject too
  const jumpCues = [
    { startMs: 0, endMs: 4000, text: '第一款大咖鹅。' },
    { startMs: 4100, endMs: 9200, text: '90高蓬松鹅绒。' },
    { startMs: 10000, endMs: 13000, text: '破价639元。' },
    { startMs: 14000, endMs: 16500, text: '这个补贴就这些，我不多' },
    { startMs: 16550, endMs: 17200, text: '一共就1300张。' },
    { startMs: 17300, endMs: 21000, text: '小黄车赶紧抢！' },
  ];
  const jumpCands = [
    makeCand('jc0', 0, jumpCues[0], ['hook', 'intro']),
    makeCand('jc1', 1, jumpCues[1], ['core']),
    makeCand('jc2', 2, jumpCues[2], ['price'], { price: { kind: 'current', evidence: [2] } }),
    makeCand('jc3', 3, jumpCues[3], ['offer']),
    makeCand('jc4', 5, jumpCues[5], ['purchase']),
  ];
  const jumpFail = validateAiStructureOrder(makeV12Input(jumpCues, jumpCands), { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['jc0', 'jc1', 'jc2', 'jc3', 'jc4']] });
  assert.equal(jumpFail.issues.some(i => i.code === 'AI_DANGLING_INCOMPLETE_CLAUSE'), true, 'skipping intermediate cue within 1500ms must still reject');
  // When chained to contiguous continuation cue, both pass!
  const goodChained = validateAiStructureOrder(fragInput, { schema: AI_STRUCTURE_ORDER_VERSION, plans: [['f1', 'f2', 'f3', 'f4', 'f5', 'f6']] });
  assert.equal(goodChained.plans.length, 1, JSON.stringify(goodChained.issues));
});

// =========================================================================
// 4. Stale / Misspoken Current Price Guard (699 -> 639 vs Multi-Size Guard)
// =========================================================================
test('0.2.105 P4: AI_PRICE_STALE_SUPERSEDED blocks stale 699-only plans while preserving multi-size & multi-condition quotes', () => {
  // 4a: 大咖鹅 pattern: 699 at 2799s followed by 639破价 at 2994s
  const cuesA = [
    { startMs: 0, endMs: 4000, text: '第一款大咖鹅羽绒服。' },
    { startMs: 5000, endMs: 11000, text: '充绒将近300克高蓬松90鹅绒。' },
    { startMs: 2799000, endMs: 2802000, text: '补贴到手699补贴到手。' },
    { startMs: 2994000, endMs: 2997000, text: '只有1000来件，我们直接破到了639。' },
    { startMs: 3005000, endMs: 3010000, text: '最后三百件赶紧抢！' },
  ];
  const candsA = [
    makeCand('a0', 0, cuesA[0], ['hook', 'intro']),
    makeCand('a1', 1, cuesA[1], ['core']),
    makeCand('a2', 2, cuesA[2], ['price', 'offer'], { price: { kind: 'current', evidence: [2] } }),
    makeCand('a3', 3, cuesA[3], ['price'], { price: { kind: 'current', evidence: [3] } }),
    makeCand('a4', 4, cuesA[4], ['purchase']),
  ];
  const inpA = makeV12Input(cuesA, candsA);
  const priceTableA = [
    { id: 'a2', kind: 'current', evidence: [2] },
    { id: 'a3', kind: 'current', evidence: [3] },
  ];
  const staleRes = validateAiPricedResponse(inpA, { schema: EDITOR_GRADE_VERSION, prices: priceTableA, plans: [['a0', 'a1', 'a2', 'a4']] });
  assert.equal(staleRes.plans.length, 0);
  assert.equal(staleRes.issues.some(i => i.code === 'AI_PRICE_STALE_SUPERSEDED'), true, '699-only plan must fail AI_PRICE_STALE_SUPERSEDED');

  const finalRes = validateAiPricedResponse(inpA, { schema: EDITOR_GRADE_VERSION, prices: priceTableA, plans: [['a0', 'a1', 'a3', 'a4']] });
  assert.equal(finalRes.plans.length, 1, JSON.stringify(finalRes.issues));

  // 4a2: "这款今天699" + "这款最终改价639" must NOT be exempted by bare 款/色; and same price under DIFFERENT conditions must NOT clear stale
  const cuesStaleCond = [
    { startMs: 0, endMs: 4000, text: '第一款大咖鹅羽绒服。' },
    { startMs: 5000, endMs: 11000, text: '充绒将近300克高蓬松90鹅绒。' },
    { startMs: 12000, endMs: 16000, text: '这款今天699。' },
    { startMs: 17000, endMs: 21000, text: '这款最终改价639。' },
    { startMs: 22000, endMs: 26000, text: '换两件套639。' },
    { startMs: 27000, endMs: 31000, text: '最后三百件赶紧抢！' },
  ];
  const candsStaleCond = [
    makeCand('sc0', 0, cuesStaleCond[0], ['hook', 'intro']),
    makeCand('sc1', 1, cuesStaleCond[1], ['core']),
    makeCand('sc2', 2, cuesStaleCond[2], ['price'], { price: { kind: 'current', evidence: [2] } }),
    makeCand('sc3', 3, cuesStaleCond[3], ['price'], { price: { kind: 'current', evidence: [3] } }),
    makeCand('sc4', 4, cuesStaleCond[4], ['price'], { price: { kind: 'current', evidence: [4] }, conditions: { '数量': '两件' } }),
    makeCand('sc5', 5, cuesStaleCond[5], ['purchase']),
  ];
  const inpStaleCond = makeV12Input(cuesStaleCond, candsStaleCond);
  const priceTableSC = [
    { id: 'sc2', kind: 'current', evidence: [2] },
    { id: 'sc3', kind: 'current', evidence: [3] },
    { id: 'sc4', kind: 'current', evidence: [4] },
  ];
  assert.equal(
    validateAiPricedResponse(inpStaleCond, { schema: EDITOR_GRADE_VERSION, prices: priceTableSC, plans: [['sc0', 'sc1', 'sc2', 'sc5']] }).issues.some(i => i.code === 'AI_PRICE_STALE_SUPERSEDED'),
    true,
    '这款今天699 must trigger AI_PRICE_STALE_SUPERSEDED',
  );
  assert.equal(
    validateAiPricedResponse(inpStaleCond, { schema: EDITOR_GRADE_VERSION, prices: priceTableSC, plans: [['sc0', 'sc1', 'sc2', 'sc4', 'sc5']] }).issues.some(i => i.code === 'AI_PRICE_STALE_SUPERSEDED'),
    true,
    'same price 639 under different offerConditions must NOT satisfy stale guard',
  );
  assert.equal(
    validateAiPricedResponse(inpStaleCond, { schema: EDITOR_GRADE_VERSION, prices: priceTableSC, plans: [['sc0', 'sc1', 'sc3', 'sc5']] }).plans.length,
    1,
  );

  // 4b: Adversarial multi-size product ("140~180码69" + "最小码49块9") must NOT trigger AI_PRICE_STALE_SUPERSEDED
  const cuesB = [
    { startMs: 0, endMs: 4000, text: '儿童绵羊毛保暖套装。' },
    { startMs: 5000, endMs: 11000, text: '里面是100%纯绵羊毛柔软透气。' },
    { startMs: 12000, endMs: 16000, text: '140到180的码破到了69块钱。' },
    { startMs: 17000, endMs: 21000, text: '最小码直接破到了49块9上链接。' },
    { startMs: 22000, endMs: 26000, text: '按身高拍就行，库存不多！' },
  ];
  const candsB = [
    makeCand('b0', 0, cuesB[0], ['hook', 'intro']),
    makeCand('b1', 1, cuesB[1], ['core']),
    makeCand('b2', 2, cuesB[2], ['price'], { price: { kind: 'current', evidence: [2] } }),
    makeCand('b3', 3, cuesB[3], ['price'], { price: { kind: 'current', evidence: [3] } }),
    makeCand('b4', 4, cuesB[4], ['purchase']),
  ];
  const inpB = makeV12Input(cuesB, candsB);
  const priceTableB = [
    { id: 'b2', kind: 'current', evidence: [2] },
    { id: 'b3', kind: 'current', evidence: [3] },
  ];
  const multiSizeRes = validateAiPricedResponse(inpB, { schema: EDITOR_GRADE_VERSION, prices: priceTableB, plans: [['b0', 'b1', 'b2', 'b4']] });
  assert.equal(multiSizeRes.plans.length, 1, JSON.stringify(multiSizeRes.issues));

  // 4c: Adversarial different offerConditions ("拍1件99" vs "拍2件79") must NOT trigger false stale
  const cuesC = [
    { startMs: 0, endMs: 4000, text: '深海鱼油软胶囊。' },
    { startMs: 5000, endMs: 11000, text: '高纯度DHA搭配EPA一瓶顶三瓶。' },
    { startMs: 12000, endMs: 16000, text: '今天破到了99元。' },
    { startMs: 17000, endMs: 21000, text: '补贴到手79元一盒。' },
    { startMs: 22000, endMs: 26000, text: '需要拍的抓紧拍！' },
  ];
  const candsC = [
    makeCand('d0', 0, cuesC[0], ['hook', 'intro']),
    makeCand('d1', 1, cuesC[1], ['core']),
    makeCand('d2', 2, cuesC[2], ['price'], { price: { kind: 'current', evidence: [2] }, conditions: { '数量': '单瓶' } }),
    makeCand('d3', 3, cuesC[3], ['price'], { price: { kind: 'current', evidence: [3] }, conditions: { '数量': '两瓶装' } }),
    makeCand('d4', 4, cuesC[4], ['purchase']),
  ];
  const inpC = makeV12Input(cuesC, candsC);
  const diffCondRes = validateAiPricedResponse(inpC, {
    schema: EDITOR_GRADE_VERSION,
    prices: [{ id: 'd2', kind: 'current', evidence: [2] }, { id: 'd3', kind: 'current', evidence: [3] }],
    plans: [['d0', 'd1', 'd2', 'd4']],
  });
  assert.equal(diffCondRes.plans.length, 1, JSON.stringify(diffCondRes.issues));
});

// =========================================================================
// 5. Pre-flight Gate (0 LLM Calls) & 2-Round Early Stop
// =========================================================================
test('0.2.105 P5: preflight blocks zero-current priced pools at 0 model calls, allows eligible seeding, and early-stops at 2 identical empty rounds', async (t) => {
  // 5a: Price lecture where all current candidates were filtered out (e.g., all offscreen_assistant / short)
  const blockedCues = [
    { startMs: 0, endMs: 15000, text: '液体钙高吸收配方。', speaker: '1' },
    { startMs: 15000, endMs: 30000, text: '儿童老人都能补钙不刺激肠胃。', speaker: '1' },
    { startMs: 30000, endMs: 34000, text: '九块九上链接！', speaker: '2' },
    { startMs: 34000, endMs: 49000, text: '小黄车一号链接赶紧拍！', speaker: '1' },
  ];
  const blockedCands = [
    makeCand('p0', 0, blockedCues[0], ['hook', 'intro']),
    makeCand('p1', 1, blockedCues[1], ['core']),
    makeCand('p2', 2, blockedCues[2], ['price'], { status: 'pending', speakerRole: 'offscreen_assistant', price: { kind: 'current', evidence: [2] } }),
    makeCand('p3', 3, blockedCues[3], ['purchase']),
  ];
  const blockedInp = makeV12Input(blockedCues, blockedCands);
  const pfBlocked = checkAiPricedPreflight(blockedInp.engineInput);
  assert.equal(pfBlocked.satisfiable, false);
  assert.equal(pfBlocked.code, 'AI_PREFLIGHT_NO_CURRENT_PRICE_IN_POOL');
  assert.deepEqual(pfBlocked.blockedCandidateIds, ['p2']);

  await mkdir(TMP_BASE, { recursive: true });
  const rootBlocked = await mkdtemp(join(TMP_BASE, 'pf-block-'));
  t.after(() => rm(rootBlocked, { recursive: true, force: true }));
  await mkdir(join(rootBlocked, '.film'), { recursive: true });
  let modelCallsBlocked = 0;
  const svcBlocked = createAiStructurePlans({
    readInput: async () => structuredClone(blockedInp),
    modelIdentity: async () => ({ provider: 'mock', model: 'fake', endpoint: 'https://mock.invalid' }),
    modelClient: async () => { modelCallsBlocked++; return { schema: AI_STRUCTURE_VERSION, prices: [], plans: [] }; },
  });
  const genBlocked = await svcBlocked.generate(rootBlocked, blockedInp.scope);
  assert.equal(genBlocked.status, 'unavailable');
  assert.equal(modelCallsBlocked, 0, 'preflight must block before making ANY LLM request');

  // 5b: Eligible pure seeding lecture (>=60s, >=2 cores, zero raw current/future/launch prices) passes preflight
  const seedCues = [
    { startMs: 0, endMs: 18000, text: '这件鹅绒服的蓬松度真的很高。' },
    { startMs: 18000, endMs: 36000, text: '三层防钻绒工艺久穿不跑绒。' },
    { startMs: 36000, endMs: 54000, text: '防风防水面料雨雪天也能穿。' },
    { startMs: 54000, endMs: 65000, text: '喜欢的先点关注收藏。' },
  ];
  const seedCands = [
    makeCand('s0', 0, seedCues[0], ['hook', 'intro']),
    makeCand('s1', 1, seedCues[1], ['core']),
    makeCand('s2', 2, seedCues[2], ['core']),
    makeCand('s3', 3, seedCues[3], ['trust']),
  ];
  assert.equal(checkAiPricedPreflight(makeV12Input(seedCues, seedCands).engineInput).satisfiable, true);

  // 5c: 2-consecutive identical single-code zero-plan early stop (3 openings => 6-round budget, stops early at requestCount === 2)
  const earlyCues = [
    { startMs: 0, endMs: 12000, text: '经典风衣显瘦百搭。' },
    { startMs: 12000, endMs: 24000, text: '双层防风领口通勤出门贼体面。' },
    { startMs: 24000, endMs: 36000, text: '上身立显肩颈线条完全不压身高。' },
    { startMs: 36000, endMs: 50000, text: '防风防泼水高支斜纹面料。' },
    { startMs: 50000, endMs: 65000, text: '平时专柜卖599。' },
    { startMs: 65000, endMs: 80000, text: '今天破价299上链接。' },
    { startMs: 80000, endMs: 95000, text: '小黄车直接拍！' },
  ];
  const earlyCands = [
    makeCand('e0', 0, earlyCues[0], ['hook', 'intro']),
    makeCand('e0b', 1, earlyCues[1], ['hook', 'intro']),
    makeCand('e0c', 2, earlyCues[2], ['hook', 'intro']),
    makeCand('e1', 3, earlyCues[3], ['core']),
    makeCand('e2', 4, earlyCues[4], ['price'], { price: { kind: 'reference', evidence: [4] } }),
    makeCand('e3', 5, earlyCues[5], ['price'], { price: { kind: 'current', evidence: [5] } }),
    makeCand('e4', 6, earlyCues[6], ['purchase']),
  ];
  const earlyInp = makeV12Input(earlyCues, earlyCands);
  const rootEarly = await mkdtemp(join(TMP_BASE, 'early-stop-'));
  t.after(() => rm(rootEarly, { recursive: true, force: true }));
  await mkdir(join(rootEarly, '.film'), { recursive: true });
  let modelCallsEarly = 0;
  const svcEarly = createAiStructurePlans({
    readInput: async () => structuredClone(earlyInp),
    modelIdentity: async () => ({ provider: 'mock', model: 'fake', endpoint: 'https://mock.invalid' }),
    modelClient: async () => {
      modelCallsEarly++;
      return {
        schema: AI_STRUCTURE_VERSION,
        prices: [{ id: 'e2', kind: 'reference', evidence: [4] }, { id: 'e3', kind: 'current', evidence: [5] }],
        plans: [['e0', 'e1', 'e2', 'e4'], ['e0b', 'e1', 'e2', 'e4'], ['e0c', 'e1', 'e2', 'e4']],
      };
    },
  });
  assert.equal(inspectCompositionInput(earlyInp.engineInput).ready, true);
  const preStatus = await svcEarly.status(rootEarly, earlyInp.scope);
  let earlyStatus = await svcEarly.generate(rootEarly, { ...earlyInp.scope, confirmed: true, confirmationId: preStatus.confirmation.id });
  while (earlyStatus.status === 'running') {
    await new Promise(r => setTimeout(r, 10));
    earlyStatus = await svcEarly.status(rootEarly, earlyInp.scope);
  }
  assert.equal(modelCallsEarly, 2, `must early-stop at 2 consecutive identical single-code zero-plan rounds, got ${modelCallsEarly}`);
  assert.ok(earlyStatus.plans.length === 0);
});
