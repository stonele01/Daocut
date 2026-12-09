import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AI_STRUCTURE_VERSION, validateAiStructureResponse } from './ai-structure.mjs';
import { decodeInlineRequestMeta } from './ai-structure-inline.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { createAiPricedRequest, flexibleInput, validateAiPricedResponse } from './ai-structure-priced.mjs';
import { alignSpeakersAcrossSegments, verifyAcousticSpeakerConsistency } from './audio-speaker-anchor.mjs';
import { createDesktopAnalysisServices } from './desktop-analysis-services.mjs';
import { createLiveAnalysis, structureTranscriptHash } from './live-analysis.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { createProductDiscovery } from './product-discovery-route.mjs';
import { combineDiscoveryWindows, discoverProducts, DISCOVERY_PROMPT, normProductVariant, PREVIOUS_V4_DISCOVERY_PROMPT } from './product-discovery.mjs';
import { extractCurrentPriceAmount, resolveProductFinalPrice } from './product-final-price.mjs';
import { adoptScopedLiveCache, buildScopedLiveCache, validateScopedLiveCache } from './scoped-live-cache.mjs';
import { sharedHash } from './shared-analysis.mjs';
import {
  analyzeSpeakers,
  classifyCandidateSpeaker,
  detectVisualActionCue,
  isCrossSegmentRescuedHost,
  isOffscreenAssistantCue,
} from './speech-granularity.mjs';
import {
  buildGlobalMaterialRotation,
  computeUnorderedBodyOverlap,
  inspectCompositionInput,
  validateSiblingVariantExclusion,
} from './structure-composition.mjs';
import {
  analyzeTextStructure,
  COMPLETE_SPEECH_SCHEMA,
  healMainLectureSubjectAttribution,
  PREVIOUS_V6_TEXT_STRUCTURE_PROMPT,
  TEXT_STRUCTURE_PROMPT,
  textResultCacheIdentity,
} from './text-structure.mjs';
import { createWholeLivePipeline } from './whole-live-pipeline.mjs';

const TMP_BASE = resolve(import.meta.dirname, '../../../../.tmp/upgrade-02100-tests');

function makeRichInput(extra = {}) {
  const cues = [];
  const candidates = [];
  let t = 0;
  const add = (id, text, roles, extraMeta = {}) => {
    const startMs = t;
    const endMs = t + 4500;
    t += 5000;
    const cueIdx = cues.length;
    cues.push({ startMs, endMs, text });
    const tags = roles.map(r => (
      r === 'hook' ? '钩子'
      : r === 'intro' ? '产品介绍'
      : r === 'pain' ? '痛点'
      : r === 'core' ? '卖点'
      : r === 'trust' ? '信任背书'
      : r === 'story' ? '故事'
      : r === 'price' ? '价格机制'
      : r === 'offer' ? '福利机制'
      : '行动指令'
    ));
    candidates.push({
      id,
      sourceId: 's1',
      productId: 'p1',
      intervalId: 'i1',
      startMs,
      endMs,
      text,
      tags,
      cueRange: [cueIdx, cueIdx],
      details: {
        composition: {
          contract: COMPLETE_SPEECH_SCHEMA,
          status: 'confirmed',
          roles,
          subject: { kind: 'self', evidence: [0] },
          ...(roles.includes('price') ? { price: { kind: 'current', evidence: [0] } } : {}),
          ...(roles.includes('core') ? { coreIds: [`core-${id}`], coreTier: extraMeta.coreTier ?? 'secondary' } : {}),
          requires: extraMeta.requires ?? [],
          conditions: {},
          excludes: [],
          ...(extraMeta.opening ? { openingPolicy: 'curated-openings-v1', opening: extraMeta.opening } : {}),
        },
      },
    });
  };

  add('h1', '你眼周是不是已经凹陷松垮了？', ['hook', 'pain'], { opening: { group: '眼周痛点', followup: '承接核心成分' } });
  add('h2', '二十年老国货眼霜今天给你看实测！', ['hook', 'trust'], { opening: { group: '实测背书', followup: '承接效果对比' } });
  add('h3', '专柜卖三百多今天我给你把价打下来！', ['hook', 'price'], { opening: { group: '价格对比', followup: '承接今日现价' } });
  add('i1', '这是我们第二代黄金多肽抗皱眼霜。', ['intro']);
  for (let k = 1; k <= 14; k++) {
    add(`c${k}`, `核心卖点与实测反馈第${k}条，温和不长脂肪粒直接吸收。`, ['core'], { coreTier: k <= 2 ? 'primary' : 'secondary' });
  }
  add('req_ctx', '看这张三天七天十五天拍照实测记录。', ['trust']);
  add('c_bound', '所以我才敢让你连续打卡十五天对比效果。', ['core'], { requires: ['req_ctx'] });
  add('p_cur1', '今天一瓶只要55块钱。', ['price']);
  add('p_cur2', '拍一发二到手两瓶还是55元。', ['price', 'offer']);
  add('cta1', '一号链接抓紧去拍！', ['purchase']);
  add('cta2', '拼手速抢最后三百单！', ['purchase']);

  return flexibleInput({
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: t + 10000 },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'i1' },
    visibility: 'local',
    analysisVersion: 'av-02100',
    semanticVersion: 'sv-02100',
    engineInput: {
      sourceIdentity: 'src-id-02100',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: t + 10000 },
      cues,
      cueIndices: cues.map((_, idx) => idx),
      candidates,
      editorGradeRules: true,
      wholeLiveRules: true,
      ...extra,
    },
  }, AI_STRUCTURE_VERSION);
}

// Item 1: 20-min ASR chunk speaker-ID switch
test('Item 1: analyzeSpeakers buckets per 20-min ASR chunk so speaker ID renumbering never kills host', () => {
  const cues = [
    // Chunk 0 (0..20m): host = spk3 (120s), assistant = spk1 (10s)
    { startMs: 1_000_000, endMs: 1_060_000, speaker: '3', text: '眼霜前半段主讲第一句' },
    { startMs: 1_061_000, endMs: 1_121_000, speaker: '3', text: '眼霜前半段主讲第二句' },
    { startMs: 1_130_000, endMs: 1_140_000, speaker: '1', text: '扣个1' },
    // Seam around 20:00 (1,200,000ms)
    { startMs: 1_197_000, endMs: 1_201_000, speaker: '3', text: '免费体验这一瓶' },
    { startMs: 1_201_200, endMs: 1_204_000, speaker: '1', text: '拼手速上链接' },
    // Chunk 1 (20m..40m): host = spk1 (150s), assistant = spk2 (12s)
    { startMs: 1_210_000, endMs: 1_285_000, speaker: '1', text: '眼霜后半段主讲第一句' },
    { startMs: 1_290_000, endMs: 1_365_000, speaker: '1', text: '眼霜后半段主讲第二句' },
    { startMs: 1_370_000, endMs: 1_382_000, speaker: '2', text: '拿个样板' },
  ];

  const stats = analyzeSpeakers(cues);
  assert.equal(stats.enabled, true);
  assert.equal(stats.segments.get('0').primarySpeaker, '3');
  assert.equal(stats.segments.get('1').primarySpeaker, '1');

  // Pre-20m host spk3 and post-20m host spk1 are BOTH primary speakers
  assert.equal(isOffscreenAssistantCue(cues[0], stats), false);
  assert.equal(isOffscreenAssistantCue(cues[3], stats), false);
  assert.equal(isOffscreenAssistantCue(cues[5], stats), false);
  // Real offscreen assistants in each chunk remain blocked
  assert.equal(isOffscreenAssistantCue(cues[2], stats), true);
  assert.equal(isOffscreenAssistantCue(cues[7], stats), true);

  assert.equal(classifyCandidateSpeaker([cues[0]], stats)?.speakerRole, 'host');
  assert.equal(classifyCandidateSpeaker([cues[5]], stats)?.speakerRole, 'host');
  assert.equal(classifyCandidateSpeaker([cues[2]], stats)?.speakerRole, 'offscreen_assistant');

  // Single-speaker renumbering across 20m boundary (chunk 0 only spk3, chunk 1 only spk1) -> safely disabled
  const singlePerChunk = [
    { startMs: 1_000_000, endMs: 1_060_000, speaker: '3', text: '前半段单人' },
    { startMs: 1_210_000, endMs: 1_280_000, speaker: '1', text: '后半段单人换编号' },
  ];
  const singleStats = analyzeSpeakers(singlePerChunk);
  assert.equal(singleStats.enabled, false);
  assert.equal(singleStats.segments.size, 2);
  // P1 #3: legacy 0.2.99 offscreen candidate from a single-speaker cross-chunk switch is still rescued!
  const singleLegacyOffscreen = {
    id: 'c-single-old',
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    startMs: singlePerChunk[0].startMs,
    endMs: singlePerChunk[0].endMs,
    text: singlePerChunk[0].text,
    tags: ['卖点'],
    cueRange: [0, 0],
    details: {
      review: ['助播/场控插话（offscreen_assistant），已自动剔除出主成片与钩子候选'],
      composition: {
        contract: COMPLETE_SPEECH_SCHEMA,
        status: 'pending',
        roles: ['core'],
        speakerRole: 'offscreen_assistant',
        subject: { kind: 'self', evidence: [0] },
        requires: [],
        conditions: {},
        excludes: [],
      },
    },
  };
  assert.equal(isCrossSegmentRescuedHost(singleLegacyOffscreen, singleLegacyOffscreen.details.composition, [singlePerChunk[0]], singleStats), true);

  // Saved 0.2.99 candidate mislabeled offscreen_assistant is rescued in structure-composition.mjs
  const savedOldCand = {
    id: 'c-old',
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    startMs: cues[0].startMs,
    endMs: cues[0].endMs,
    text: cues[0].text,
    tags: ['卖点'],
    cueRange: [0, 0],
    details: {
      review: ['助播/场控插话（offscreen_assistant），已自动剔除出主成片与钩子候选'],
      composition: {
        contract: COMPLETE_SPEECH_SCHEMA,
        status: 'pending',
        roles: ['core'],
        speakerRole: 'offscreen_assistant',
        subject: { kind: 'self', evidence: [0] },
        requires: [],
        conditions: {},
        excludes: [],
      },
    },
  };
  assert.equal(isCrossSegmentRescuedHost(savedOldCand, savedOldCand.details.composition, [cues[0]], stats), true);
  const inspected = inspectCompositionInput({
    sourceIdentity: 's1',
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 990_000, endMs: 1_400_000 },
    cues,
    cueIndices: cues.map((_, i) => i),
    candidates: [savedOldCand],
  });
  assert.equal(inspected.reviewItems[0].issues.length, 0);
  assert.equal(inspected.reviewItems[0].review.speakerRole, 'host');

  // Saved photo comparison candidate previously blocked by offscreen_assistant + single-eye trial advisory note is also rescued
  const photoMislabeledCand = {
    id: 'c-photo-old',
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    startMs: cues[1].startMs,
    endMs: cues[1].endMs,
    text: '三天拍个照片，七天拍个照片，十五天拍个照片，看眼睛变化',
    tags: ['信任背书'],
    cueRange: [1, 1],
    details: {
      review: [
        '拍照对象依赖前文“一个眼睛涂一个不涂”的单眼试用语境。',
        '助播/场控插话（offscreen_assistant），已自动剔除出主成片与钩子候选',
      ],
      composition: {
        contract: COMPLETE_SPEECH_SCHEMA,
        status: 'pending',
        roles: ['trust'],
        speakerRole: 'offscreen_assistant',
        subject: { kind: 'self', evidence: [0] },
        requires: [],
        conditions: {},
        excludes: [],
      },
    },
  };
  assert.equal(isCrossSegmentRescuedHost(photoMislabeledCand, photoMislabeledCand.details.composition, [cues[1]], stats), true);

  // Acoustic alignSpeakersAcrossSegments splits contiguous 20m chunks even with <10m gap
  const profiles = cues.map((c) => {
    const isHost = (c.startMs < 1_200_000 && c.speaker === '3') || (c.startMs >= 1_200_000 && c.speaker === '1');
    return { rmsDb: isHost ? -16 : -26, f0Hz: isHost ? 210 : 140, centroidHz: isHost ? 1800 : 1050, highFreqRatio: 0.22, voicedFrames: 8 };
  });
  const aligned = alignSpeakersAcrossSegments(cues, profiles);
  assert.ok(aligned.alignedCount > 0);
  assert.equal(aligned.cues[0].speaker, '1');
  const verified = verifyAcousticSpeakerConsistency(aligned.cues, profiles, analyzeSpeakers(aligned.cues));
  assert.equal(verified.cues[0].acousticMismatch, undefined);
});

// Item 2: 02 before/after photo comparison prompt, visual cue protection & V6 backward compatibility
test('Item 2: 02 prompt strengthens photo comparisons and preserves V6 cache compatibility', async (t) => {
  assert.match(TEXT_STRUCTURE_PROMPT, /看看以前什么样/);
  assert.match(TEXT_STRUCTURE_PROMPT, /三天七天十五天拍照实测/);
  assert.equal(detectVisualActionCue('我让他给你看看他以前什么样，三天拍个照片，七天拍个照片，十五天拍个照片').actionProtected, true);
  assert.notEqual(TEXT_STRUCTURE_PROMPT, PREVIOUS_V6_TEXT_STRUCTURE_PROMPT);

  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'v6-compat-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'live.mp4'), 'synthetic-video');
  const source = { id: 's1', assetPath: 'assets/live.mp4', durationMs: 30000 };
  const product = { id: 'p1', name: '黄金多肽眼霜', sourceIds: ['s1'] };
  const interval = { id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 10000 };
  await writeProductAnalysis(root, { version: 1, sources: [source], products: [product], intervals: [interval], candidates: [] }, async () => ({ duration: 30 }));
  const transcript = { cues: [{ startMs: 0, endMs: 5000, text: '看看以前什么样，对比现在的眼睛' }], words: [] };
  const identity = { provider: 'deepseek', endpoint: 'https://api.deepseek.com/responses', model: 'deepseek-flash', maxOutputTokens: 65536, reasoningEffort: 'high', outputFormat: 'json_object' };

  const laV6 = createLiveAnalysis({
    prompt: PREVIOUS_V6_TEXT_STRUCTURE_PROMPT,
    modelIdentity: identity,
    readTranscript: async () => transcript,
    probeSource: async () => ({ duration: 30 }),
    modelClient: async () => ({ schema: COMPLETE_SPEECH_SCHEMA, candidates: [{ firstCue: 0, lastCue: 0, tags: ['钩子', '信任背书'], subject: { kind: 'self', evidence: [0] } }], issues: [] }),
  });
  await laV6.startAnalysis(root, { sourceId: 's1', productId: 'p1', intervalId: 'i1' });
  await laV6.wait(root, 's1', 'p1', 'i1');

  const laNew = createLiveAnalysis({
    modelIdentity: identity,
    readTranscript: async () => transcript,
    probeSource: async () => ({ duration: 30 }),
    modelClient: async () => { throw new Error('must not call paid model on V6 cache'); },
  });
  const viewed = await laNew.view(root, 's1', 'i1', 'p1');
  assert.equal(viewed.analysis.status, 'complete');
  assert.equal(viewed.analysis.stale, false);
  assert.equal(structureTranscriptHash(transcript).length, 64);
});

// Item 3: Global flexible cross-opening rotation, dynamic overheat cool-down, and unordered body overlap
test('Item 3: cross-opening unordered overlap rejects pure reorder while cooling allows 50-plan generation', () => {
  const input = makeRichInput();
  const inspected = inspectCompositionInput(input.engineInput);
  const eligible = inspected.reviewItems.filter(i => !i.issues.length);
  const byId = new Map(input.engineInput.candidates.map(c => [c.id, c]));
  const h3Cue = byId.get('h3').cueRange[0];
  const p1Cue = byId.get('p_cur1').cueRange[0];
  const p2Cue = byId.get('p_cur2').cueRange[0];
  const prices = new Map([
    ['h3', { id: 'h3', kind: 'reference', evidence: [h3Cue] }],
    ['p_cur1', { id: 'p_cur1', kind: 'current', evidence: [p1Cue] }],
    ['p_cur2', { id: 'p_cur2', kind: 'current', evidence: [p2Cue] }],
  ]);

  // Same body + only reordered across different openings -> blocked by AI_VARIANT_CROSS_OPENING_OVERLAP
  const seqA = ['h1', 'i1', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'p_cur1', 'cta1'];
  const seqReorderedDifferentHook = ['h2', 'i1', 'c6', 'c5', 'c4', 'c3', 'c2', 'c1', 'p_cur2', 'cta2'];
  const res = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'h3', kind: 'reference', evidence: [h3Cue] },
      { id: 'p_cur1', kind: 'current', evidence: [p1Cue] },
      { id: 'p_cur2', kind: 'current', evidence: [p2Cue] },
    ],
    plans: [seqA, seqReorderedDifferentHook],
  });
  assert.equal(res.plans.length, 1);
  assert.ok(res.issues.some(i => i.code === 'AI_VARIANT_CROSS_OPENING_OVERLAP'));

  // Hook<->body reuse + requires-bound + price/purchase stripped -> allowed when remaining body <= 48%
  const seqCrossOk = ['h2', 'h1', 'c7', 'c8', 'c9', 'c10', 'c11', 'req_ctx', 'c_bound', 'p_cur1', 'cta1'];
  const ov = computeUnorderedBodyOverlap(seqA, seqCrossOk, { eligibleById: new Map(eligible.map(i => [i.candidateId, i])), candidatesById: byId, prices });
  assert.ok(ov.ratio <= 0.48, `expected <= 48%, got ${ov.ratio}`);
  const okCheck = validateSiblingVariantExclusion({
    sequence: seqCrossOk,
    allPriorSequences: [seqA],
    eligibleItems: eligible,
    candidatesById: byId,
    prices,
  });
  assert.equal(okCheck.ok, true);

  // Dynamic overheat: c1 used 4 times out of 4 plans -> overheated; after 12 other plans dilute avg & share -> cooled down!
  const hotPrior = [
    ['h1', 'c1', 'c2', 'p_cur1', 'cta1'],
    ['h2', 'c1', 'c3', 'p_cur2', 'cta2'],
    ['h3', 'c1', 'c4', 'p_cur1', 'cta1'],
    ['h1', 'c1', 'c5', 'p_cur2', 'cta2'],
  ];
  const rotHot = buildGlobalMaterialRotation({ previousSequences: hotPrior, eligibleItems: eligible, candidatesById: byId, prices });
  assert.ok(rotHot.overheatedBodyIds.includes('c1'));
  assert.ok(rotHot.freshBodyIds.includes('c6'));

  const cooledPrior = [...hotPrior];
  for (let k = 0; k < 14; k++) {
    cooledPrior.push(['h2', `c${(k % 8) + 6}`, `c${((k + 1) % 8) + 6}`, 'p_cur2', 'cta2']);
  }
  const rotCooled = buildGlobalMaterialRotation({ previousSequences: cooledPrior, eligibleItems: eligible, candidatesById: byId, prices });
  assert.equal(rotCooled.overheatedBodyIds.includes('c1'), false, 'c1 should cool down once share drops and average rises');

  // Request includes materialRotation metadata
  const reqBody = decodeInlineRequestMeta(input.engineInput, JSON.parse(createAiPricedRequest(input, { previous: hotPrior }).input));
  assert.ok(reqBody.materialRotation && reqBody.materialRotation.freshBodyIds.includes('c6') && reqBody.materialRotation.overheatedBodyIds.includes('c1'));

  // Short-lecture cross-opening overlap control (< 20 candidates, <= 60%)
  const shortBodyOnly = eligible.filter(item => ['h1', 'h2', 'c1', 'c2', 'c3', 'c4', 'c5', 'p_cur1', 'cta1'].includes(item.candidateId));
  const shortReject = validateSiblingVariantExclusion({
    sequence: ['h2', 'c1', 'c2', 'c3', 'p_cur1', 'cta1'],
    allPriorSequences: [['h1', 'c1', 'c2', 'c3', 'c4', 'p_cur1', 'cta1']],
    eligibleItems: shortBodyOnly,
    candidatesById: byId,
    prices,
  });
  assert.equal(shortReject.ok, false);
  assert.equal(shortReject.code, 'AI_VARIANT_CROSS_OPENING_OVERLAP');
  const shortPass = validateSiblingVariantExclusion({
    sequence: ['h2', 'c3', 'c4', 'c5', 'p_cur1', 'cta1'],
    allPriorSequences: [['h1', 'c1', 'c2', 'p_cur1', 'cta1']],
    eligibleItems: shortBodyOnly,
    candidatesById: byId,
    prices,
  });
  assert.equal(shortPass.ok, true);
});

// Item 4: scoped-live-cache preserves noPriceSeeding & hookImmediateReveal
test('Item 4: scoped-live-cache serializes, validates, and adopts noPriceSeeding & hookImmediateReveal', async (t) => {
  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'scoped-flags-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'source.mp4'), 'synthetic-media-flags');

  const source = { id: 's1', assetPath: 'assets/source.mp4', durationMs: 10000 };
  const product = { id: 'p1', name: '护肤油', sourceIds: ['s1'] };
  const interval = { id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 10000 };
  const cand = {
    id: 'cand1',
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    startMs: 0,
    endMs: 4000,
    text: '核心纯油成分不堵毛孔',
    tags: ['钩子', '卖点'],
    cueRange: [0, 0],
    runId: 'run1',
    origin: 'ai-text',
    version: 'text-structure-v2',
  };
  await mkdir(join(root, '.film', 'product-discovery'), { recursive: true });
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  await mkdir(join(root, '.film', 'ai-structure-plans'), { recursive: true });
  await writeFile(join(root, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1,
    sources: [source],
    products: [product],
    intervals: [interval],
    candidates: [cand],
    discoveryApplied: [{ sourceId: 's1', runId: 'd1' }],
  }));
  await writeFile(join(root, '.film', 'product-discovery', `${sharedHash(JSON.stringify('s1'))}.json`), JSON.stringify({
    sourceId: 's1',
    runs: [{ id: 'd1', status: 'complete', proposal: { sourceId: 's1', products: [product], intervals: [interval] } }],
  }));
  const { runId, ...origCand } = cand;
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash('s1')}.json`), JSON.stringify({
    analyses: { i1: { status: 'complete', currentRunId: 'run1' } },
    attempts: { run1: { id: 'run1', status: 'complete', windows: [{ status: 'complete', output: { candidates: [origCand], issues: [] } }] } },
  }));

  const publicId = `cue-${sharedHash([cand.cueRange, cand.startMs, cand.endMs, cand.text]).slice(0, 24)}`;
  const plan = {
    id: 'plan-seeding-1',
    version: AI_STRUCTURE_VERSION,
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 10000 },
    durationMs: 4000 / 1.3,
    sourceDurationMs: 4000,
    speed: 1.3,
    durationVariant: 'short',
    coreIds: [],
    coreLabels: {},
    noPriceSeeding: true,
    hookImmediateReveal: true,
    clips: [{ ...cand, assetPath: 'assets/source.mp4', candidateId: 'cand1', roles: ['hook', 'core'], coreIds: [] }],
    priceReview: [],
  };
  const publicPlan = {
    ...plan,
    scope: { ...plan.scope, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' },
    clips: [{ ...plan.clips[0], candidateId: publicId }],
  };
  await writeFile(join(root, '.film', 'ai-structure-plans', `${'b'.repeat(64)}.json`), JSON.stringify({
    key: 'b'.repeat(64),
    sourceId: 's1',
    version: AI_STRUCTURE_VERSION,
    rounds: [{ status: 'complete', receipt: { httpStatus: 200 }, result: { plans: [publicPlan] } }],
  }));

  const payload = await buildScopedLiveCache(root, { sourceId: 's1', productIds: ['p1'], results: [{ productId: 'p1', plans: [plan] }] });
  assert.equal(payload.plans[0].noPriceSeeding, true);
  assert.equal(payload.plans[0].hookImmediateReveal, true);
  validateScopedLiveCache(payload);

  // Backward compatibility: omitting both optional fields still validates cleanly
  const legacyPayload = structuredClone(payload);
  delete legacyPayload.plans[0].noPriceSeeding;
  delete legacyPayload.plans[0].hookImmediateReveal;
  validateScopedLiveCache(legacyPayload);

  // Round-trip adopt preserves flags
  const destRoot = await mkdtemp(join(TMP_BASE, 'scoped-adopt-'));
  t.after(() => rm(destRoot, { recursive: true, force: true }));
  await mkdir(join(destRoot, 'assets'), { recursive: true });
  await mkdir(join(destRoot, '.film'), { recursive: true });
  await writeFile(join(destRoot, 'assets', 'copy.mp4'), 'synthetic-media-flags');
  const destSource = { id: 's2', assetPath: 'assets/copy.mp4', durationMs: 10000 };
  const empty = { version: 1, sources: [destSource], products: [{ id: 'placeholder', name: '原片', sourceIds: ['s2'] }], intervals: [], candidates: [] };
  await writeFile(join(destRoot, '.film', 'product-analysis.json'), JSON.stringify(empty));
  const adopted = await adoptScopedLiveCache(destRoot, 's2', payload, { expectedAnalysis: empty, probeSource: async () => ({ duration: 10 }) });
  assert.equal(adopted.plans[0].noPriceSeeding, true);
  assert.equal(adopted.plans[0].hookImmediateReveal, true);
});

// Items 5 & 6: 01 cross-window chitchat continuation, missing top-level evidence autofill, and 50ml == 50g
test('Items 5 & 6: 01 bridges chitchat across windows, autofills missing evidence, and unifies 50ml == 50g', async () => {
  const cues = [
    { startMs: 0, endMs: 5000, text: '这是我们的牡丹籽油纯油配方。' },
    { startMs: 5000, endMs: 10000, text: '给300个人体验吧。' },
    { startMs: 12000, endMs: 18000, text: '直播间现在17000个人哈哈哈。' },
    { startMs: 25000, endMs: 32000, text: '我不管了，129改价119，两瓶用一年。' },
    { startMs: 32000, endMs: 38000, text: '纯油配方不加一滴水。' },
  ];
  const seenInputs = [];
  const windows = [
    { firstCue: 0, lastCue: 2, coreFirst: 0, coreLast: 1 },
    { firstCue: 1, lastCue: 4, coreFirst: 2, coreLast: 4 },
  ];
  const combined = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r1',
    durationMs: 40000,
    cues,
    windows,
    results: [
      {
        products: [{ key: 'p31', name: '牡丹籽油', variant: '', aliases: [], evidence: [0] }],
        ranges: [{ key: 'p31', firstCue: 0, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲牡丹籽油', evidence: [0, 1] }],
        issues: [],
      },
      {
        // Missing top-level `evidence` + generic nameUncertain product after chitchat
        products: [{ key: 'p32', name: '纯油护肤品', variant: '30毫升/瓶，两瓶装', aliases: [], nameUncertain: true, identityUncertain: true }],
        ranges: [{ key: 'p32', firstCue: 3, lastCue: 4, kind: 'lecture', scopeStatus: 'confirmed', reason: '纯油报价', evidence: [3, 4] }],
        issues: [],
      },
    ],
  });
  assert.equal(combined.products.length, 1);
  assert.equal(combined.products[0].name, '牡丹籽油');
  assert.equal(combined.intervals.length, 2);
  assert.ok(combined.chitchat.some(c => c.firstCue === 2 && c.lastCue === 2));

  // Explicit switch phrase still keeps two separate products
  const switchedCues = cues.map((c, idx) => idx === 2 ? { ...c, text: '好了，换下一个商品。' } : c);
  const switched = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r1',
    durationMs: 40000,
    cues: switchedCues,
    windows,
    results: [
      { products: [{ key: 'p31', name: '牡丹籽油', variant: '', aliases: [], evidence: [0] }], ranges: [{ key: 'p31', firstCue: 0, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲牡丹籽油', evidence: [0] }], issues: [] },
      { products: [{ key: 'p32', name: '纯油护肤品', variant: '30ml', aliases: [], nameUncertain: true }], ranges: [{ key: 'p32', firstCue: 3, lastCue: 4, kind: 'lecture', scopeStatus: 'confirmed', reason: '新商品', evidence: [3] }], issues: [] },
    ],
  });
  assert.equal(switched.products.length, 2);

  // discoverProducts passes previousWindowTrailingProduct to window >= 1
  await discoverProducts({
    sourceId: 's1',
    runId: 'r1',
    durationMs: 40000,
    cues,
    maxBytes: 420, contextCues: 1, cueEncoding: 'json-cues-v1',
    client: async ({ input }) => {
      const parsed = JSON.parse(input);
      seenInputs.push(parsed);
      if (seenInputs.length === 1) {
        return { products: [{ key: 'p1', name: '牡丹籽油', variant: '', aliases: [], evidence: [0] }], ranges: [{ key: 'p1', firstCue: parsed.coreFirst, lastCue: parsed.coreLast, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲解', evidence: [parsed.coreFirst] }], issues: [] };
      }
      return { products: [{ key: 'p1', name: '牡丹籽油', variant: '', aliases: [], evidence: [parsed.coreFirst] }], ranges: [{ key: 'p1', firstCue: parsed.coreFirst, lastCue: parsed.coreLast, kind: 'lecture', scopeStatus: 'confirmed', reason: '继续', evidence: [parsed.coreFirst] }], issues: [] };
    },
  });
  assert.ok(seenInputs.length >= 2);
  assert.equal(seenInputs[0].previousWindowTrailingProduct, undefined);
  assert.equal(seenInputs[1].previousWindowTrailingProduct?.name, '牡丹籽油');

  // Item 6: 50毫升 == 50克 merges skincare 葡萄籽面霜 into 1 card, while non-skincare (e.g. 洗衣液 500ml vs 500g) & 50g vs 20g stay separate
  assert.equal(normProductVariant('50毫升/50克正装（原话单位不一致）'), '50g正装');
  assert.equal(normProductVariant('50毫升正装', '葡萄籽面霜'), '50g正装');
  assert.equal(normProductVariant('50克正装', '葡萄籽面霜'), '50g正装');
  assert.equal(normProductVariant('500ml', '强效洗衣液'), '500ml');
  assert.equal(normProductVariant('500g', '强效洗衣液'), '500g');
  assert.equal(normProductVariant('500ml', '食用油'), '500ml');
  assert.equal(normProductVariant('500g', '食用油'), '500g');
  assert.equal(normProductVariant('500ml', '汽车机油'), '500ml');
  assert.equal(normProductVariant('500g', '汽车机油'), '500g');
  assert.equal(normProductVariant('500ml', '牛奶乳饮料'), '500ml');
  assert.equal(normProductVariant('500g', '牛奶乳饮料'), '500g');
  assert.equal(normProductVariant('30ml', '兰花油'), '30g');
  assert.equal(normProductVariant('30ml', '贵妇膏'), '30g');
  const detergentCues = [
    { startMs: 0, endMs: 5000, text: '这是洗衣液500ml瓶装。' },
    { startMs: 15000, endMs: 20000, text: '换下一个，看洗衣液500g袋装。' },
  ];
  const detergentSep = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r-det',
    durationMs: 30000,
    cues: detergentCues,
    windows: [
      { firstCue: 0, lastCue: 0, coreFirst: 0, coreLast: 0 },
      { firstCue: 1, lastCue: 1, coreFirst: 1, coreLast: 1 },
    ],
    results: [
      { products: [{ key: 'd1', name: '强效洗衣液', variant: '500ml', aliases: [], evidence: [0] }], ranges: [{ key: 'd1', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '500ml', evidence: [0] }], issues: [] },
      { products: [{ key: 'd2', name: '强效洗衣液', variant: '500g', aliases: [], evidence: [1] }], ranges: [{ key: 'd2', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '500g', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(detergentSep.products.length, 2);
  const creamCues = [
    { startMs: 0, endMs: 5000, text: '这是葡萄籽面霜50克50毫升。' },
    { startMs: 5000, endMs: 10000, text: '涂脸特别滋润。' },
    { startMs: 12000, endMs: 18000, text: '再来葡萄籽面霜50克正装。' },
    { startMs: 20000, endMs: 24000, text: '好了，换下一个商品。' },
    { startMs: 25000, endMs: 32000, text: '这是葡萄籽面霜20克小样装。' },
  ];
  const creamMerged = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r1',
    durationMs: 40000,
    cues: creamCues,
    windows: [
      { firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 1 },
      { firstCue: 2, lastCue: 2, coreFirst: 2, coreLast: 2 },
      { firstCue: 3, lastCue: 4, coreFirst: 3, coreLast: 4 },
    ],
    results: [
      { products: [{ key: 'p3', name: '葡萄籽面霜', variant: '50毫升/50克正装（原话单位不一致）', aliases: [], evidence: [0], nameUncertain: true, identityUncertain: true }], ranges: [{ key: 'p3', firstCue: 0, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '第1段', evidence: [0] }], issues: [] },
      { products: [{ key: 'p3', name: '葡萄籽面霜', variant: '50克正装', aliases: [], evidence: [2], nameUncertain: true, identityUncertain: true }], ranges: [{ key: 'p3', firstCue: 2, lastCue: 2, kind: 'lecture', scopeStatus: 'confirmed', reason: '第2段', evidence: [2] }], issues: [] },
      { products: [{ key: 'p3', name: '葡萄籽面霜', variant: '20克装', aliases: [], evidence: [4], nameUncertain: true, identityUncertain: true }], ranges: [{ key: 'p3', firstCue: 4, lastCue: 4, kind: 'lecture', scopeStatus: 'confirmed', reason: '20克', evidence: [4] }], issues: [] },
    ],
  });
  assert.equal(creamMerged.products.length, 2);
  assert.deepEqual(
    creamMerged.intervals.filter(i => i.productId === creamMerged.products[0].id).map(i => [i.firstCue, i.lastCue]),
    [[0, 2]],
  );
  assert.equal(creamMerged.intervals.filter(i => i.productId === creamMerged.products[1].id).length, 1);
});

// Item 7: Chinese "对比" stripping + 3 safety locks on main-product attribution
test('Item 7: 02 strips Chinese 对比 on comparison and applies 3 subject attribution safety locks', async () => {
  const cues = [
    { startMs: 0, endMs: 4000, text: '千元竞品卖两千，我们直接复配同等配方。' },
    { startMs: 4000, endMs: 8000, text: '别人推不开，我们免拍打。' },
  ];
  const parsed = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    cues,
    rangeStartMs: 0,
    rangeEndMs: 10000,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['钩子', '对比', '卖点'], subject: { kind: 'comparison', evidence: [0] }, coreTier: 'primary' },
        { firstCue: 1, lastCue: 1, tags: ['对比'], subject: { kind: 'comparison', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  assert.equal(parsed.candidates.length, 2);
  assert.deepEqual(parsed.candidates[0].tags, ['钩子', '卖点']);
  assert.deepEqual(parsed.candidates[1].tags, []);

  // 3 safety locks on 兰花油
  const makeCand = (id, s, e, cueIdx, text, kind, opts = {}) => ({
    id,
    startMs: s,
    endMs: e,
    cueRange: [cueIdx, cueIdx],
    text,
    tags: opts.tags ?? ['卖点'],
    details: {
      review: kind === 'unknown' ? ['这句话说的是哪个商品尚不明确，暂不自动拼接'] : [],
      composition: {
        status: kind === 'unknown' ? 'pending' : 'confirmed',
        subject: { kind, evidence: [cueIdx] },
        roles: opts.roles ?? ['core'],
        ...(opts.priceKind ? { price: { kind: opts.priceKind, evidence: [cueIdx] } } : {}),
        requires: [],
        conditions: {},
        excludes: [],
      },
    },
  });
  const lhyCands = [
    makeCand('1', 1000, 4000, 0, '兰花油平时卖89一瓶', 'self', { tags: ['价格机制'], roles: ['price'], priceKind: 'reference' }),
    makeCand('2', 5000, 8000, 1, '我们的兰花油用的是纯植物小分子油', 'self'),
    makeCand('3', 9000, 12000, 2, '兰花油40克装用一年', 'self'),
    makeCand('4', 13000, 16000, 3, '因为用了牡丹籽油和极源面霜，还想要兰花油的体验吗？', 'unknown'),
    makeCand('5', 17000, 20000, 4, '山茶油来，再给300个体验。', 'other'),
    makeCand('6', 21000, 24000, 5, '89一瓶，每天只给1000个名额', 'other', { tags: ['价格机制'], roles: ['price'], priceKind: 'reference' }),
    makeCand('7', 25000, 28000, 6, '上链接，59块9一瓶，正常89', 'unknown', { tags: ['价格机制'], roles: ['price'], priceKind: 'current' }),
    makeCand('8', 29000, 32000, 7, '兰花油发两瓶体验装', 'self'),
    // Lock 3: real foreign category & unrelated price must remain blocked!
    makeCand('9', 33000, 36000, 8, '下面这款防脱洗发水今天卖199元两瓶', 'other', { tags: ['价格机制'], roles: ['price'], priceKind: 'current' }),
    makeCand('10', 37000, 40000, 9, '防脱洗发水还送梳子', 'other'),
  ];
  healMainLectureSubjectAttribution(lhyCands, { productName: '兰花油', scopeStatus: 'confirmed' });
  assert.equal(lhyCands[3].details.composition.subject.kind, 'self');
  assert.equal(lhyCands[3].details.composition.status, 'confirmed');
  assert.equal(lhyCands[4].details.composition.subject.kind, 'self');
  assert.equal(lhyCands[5].details.composition.subject.kind, 'self');
  assert.equal(lhyCands[6].details.composition.subject.kind, 'self');
  assert.equal(lhyCands[6].details.composition.status, 'confirmed');
  // Lock 3 intact
  assert.equal(lhyCands[8].details.composition.subject.kind, 'other');
  assert.equal(lhyCands[9].details.composition.subject.kind, 'other');

  // Lock 3 hardened: inside an active 45s/25-cue bridge after a co-mention pairing sentence,
  // a cheaper foreign product outside the legacy 22-word list (e.g. 护手霜 19.9 / 洗面奶 39 < 89)
  // MUST stay blocked as `other` AND immediately close the bridge so subsequent nameless lines stay unhealed.
  const bridgePoisonCands = [
    makeCand('b1', 1000, 4000, 0, '兰花油平时卖89一瓶', 'self', { tags: ['价格机制'], roles: ['price'], priceKind: 'reference' }),
    makeCand('b2', 5000, 8000, 1, '我们的兰花油用的是纯植物小分子油', 'self'),
    makeCand('b3', 9000, 12000, 2, '兰花油40克装用一年', 'self'),
    makeCand('b4', 13000, 16000, 3, '因为用了牡丹籽油和极源面霜，还想要兰花油的体验吗？', 'unknown'),
    makeCand('b5', 17000, 20000, 4, '上链接，59块9一瓶，正常89', 'unknown', { tags: ['价格机制'], roles: ['price'], priceKind: 'current' }),
    makeCand('b6', 21000, 24000, 5, '护手霜今天只要19块9，上链接', 'other', { tags: ['价格机制'], roles: ['price'], priceKind: 'current' }),
    makeCand('b7', 25000, 28000, 6, '拍一发二只要19块9滋润不油腻', 'unknown', { tags: ['价格机制'], roles: ['price'], priceKind: 'current' }),
    makeCand('b8', 29000, 32000, 7, '洗面奶今天39，拍1号链接', 'other', { tags: ['价格机制'], roles: ['price'], priceKind: 'current' }),
  ];
  healMainLectureSubjectAttribution(bridgePoisonCands, { productName: '兰花油', scopeStatus: 'confirmed' });
  // Positive: nameless main-product deal quote right after pairing sentence still heals cleanly
  assert.equal(bridgePoisonCands[3].details.composition.subject.kind, 'self');
  assert.equal(bridgePoisonCands[4].details.composition.subject.kind, 'self');
  assert.equal(bridgePoisonCands[4].details.composition.status, 'confirmed');
  // Counter-examples: foreign cheaper SKUs remain blocked and immediately shut down the bridge
  assert.equal(bridgePoisonCands[5].details.composition.subject.kind, 'other');
  assert.equal(bridgePoisonCands[6].details.composition.subject.kind, 'unknown');
  assert.equal(bridgePoisonCands[6].details.composition.status, 'pending');
  assert.equal(bridgePoisonCands[7].details.composition.subject.kind, 'other');

  // P0 #1: transition cues that contain the main product name + switch/foreign SKU ("兰花油讲完了，下面这款防脱洗发水")
  // MUST NOT bypass foreign-SKU scan, MUST stay `other/pending`, and MUST NOT open bridge for follow-up lines!
  const switchTransitionCands = [
    makeCand('sw1', 1000, 4000, 0, '兰花油平时卖89一瓶', 'self', { tags: ['价格机制'], roles: ['price'], priceKind: 'reference' }),
    makeCand('sw2', 5000, 8000, 1, '我们的兰花油用的是纯植物小分子油', 'self'),
    makeCand('sw3', 9000, 12000, 2, '兰花油40克装用一年', 'self'),
    makeCand('sw4', 13000, 16000, 3, '兰花油讲完了，下面这款防脱洗发水', 'other'),
    makeCand('sw5', 17000, 20000, 4, '今天给大家看核心成分', 'unknown'),
  ];
  healMainLectureSubjectAttribution(switchTransitionCands, { productName: '兰花油', scopeStatus: 'confirmed' });
  assert.equal(switchTransitionCands[3].details.composition.subject.kind, 'other');
  assert.equal(switchTransitionCands[4].details.composition.subject.kind, 'unknown');
  assert.equal(switchTransitionCands[4].details.composition.status, 'pending');

  // R2 P0 residual: same-suffix switch without "了" ("兰花油讲完，山茶油来") & non-pairing mixed line ("兰花油挺好的，山茶油来")
  // MUST NOT be treated as co-mention pairing or open a bridge for following unknown lines!
  for (const mixedText of ['兰花油讲完，山茶油来', '兰花油挺好的，山茶油来']) {
    const mixedCands = [
      makeCand('mx1', 1000, 4000, 0, '兰花油平时卖89一瓶', 'self', { tags: ['价格机制'], roles: ['price'], priceKind: 'reference' }),
      makeCand('mx2', 5000, 8000, 1, '我们的兰花油用的是纯植物小分子油', 'self'),
      makeCand('mx3', 9000, 12000, 2, '兰花油40克装用一年', 'self'),
      makeCand('mx4', 13000, 16000, 3, mixedText, 'other'),
      makeCand('mx5', 17000, 20000, 4, '今天给大家看核心成分', 'unknown'),
    ];
    healMainLectureSubjectAttribution(mixedCands, { productName: '兰花油', scopeStatus: 'confirmed' });
    assert.equal(mixedCands[3].details.composition.subject.kind, 'other', mixedText);
    assert.equal(mixedCands[4].details.composition.subject.kind, 'unknown', mixedText);
    assert.equal(mixedCands[4].details.composition.status, 'pending', mixedText);
  }
});

// Item 8: Old-model price demotion (肌底液 ¥78) + block 321 countdown (葡萄籽面霜 ¥29.9)
test('Item 8: old-model quote demotes safely without blocking ¥78 and 321 countdown is stripped from price', () => {
  const cues = [
    { startMs: 0, endMs: 4000, text: '这是我们第二代肌底液。' },
    { startMs: 4000, endMs: 8000, text: '核心抗初老精华好吸收。' },
    { startMs: 8000, endMs: 12000, text: '老款68。' },
    { startMs: 12000, endMs: 16000, text: '新款78，今天直接上链接78块钱。' },
    { startMs: 16000, endMs: 20000, text: '一号链接赶紧去拍！' },
  ];
  const cands = cues.map((cue, idx) => ({
    id: `j${idx}`,
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    startMs: cue.startMs,
    endMs: cue.endMs,
    text: cue.text,
    tags: idx === 0 ? ['钩子', '产品介绍'] : idx === 1 ? ['卖点'] : idx >= 2 && idx <= 3 ? ['价格机制'] : ['行动指令'],
    cueRange: [idx, idx],
    details: {
      composition: {
        contract: COMPLETE_SPEECH_SCHEMA,
        status: 'confirmed',
        roles: idx === 0 ? ['hook', 'intro'] : idx === 1 ? ['core'] : idx >= 2 && idx <= 3 ? ['price'] : ['purchase'],
        subject: { kind: 'self', evidence: [idx] },
        ...(idx === 2 ? { price: { kind: 'reference', evidence: [2] } } : {}),
        ...(idx === 3 ? { price: { kind: 'current', evidence: [3] } } : {}),
        ...(idx === 1 ? { coreIds: ['c1'], coreTier: 'primary' } : {}),
        requires: [],
        conditions: {},
        excludes: [],
        ...(idx === 0 ? { openingPolicy: 'curated-openings-v1', opening: { group: '二代介绍', followup: '承接成分和78现价' } } : {}),
      },
    },
  }));
  const input = flexibleInput({
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'i1' },
    engineInput: {
      sourceIdentity: 's-jdy',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 25000 },
      cues,
      cueIndices: [0, 1, 2, 3, 4],
      candidates: cands,
      editorGradeRules: true,
      wholeLiveRules: true,
    },
  }, AI_STRUCTURE_VERSION);

  // Even if model mislabels "老款68。" as current, it demotes cleanly to reference and ¥78 plan passes!
  const res = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'j2', kind: 'current', evidence: [2] },
      { id: 'j3', kind: 'current', evidence: [3] },
    ],
    plans: [['j0', 'j1', 'j3', 'j4']],
  });
  assert.equal(res.plans.length, 1);
  assert.equal(res.prices.find(p => p.id === 'j2').kind, 'reference');
  assert.equal(res.issues.some(i => i.code === 'AI_PRICE_ROLE_UNCONFIRMED'), false);

  // 321 countdown & restore-price anchor never become ¥321 or ¥89
  assert.equal(extractCurrentPriceAmount('我数三个数，拼手速，321。'), null);
  assert.equal(extractCurrentPriceAmount('三二一，上链接！'), null);
  assert.equal(extractCurrentPriceAmount('今天只要321块钱。'), 321);
  assert.equal(extractCurrentPriceAmount('89的东西改成了29块九，恢复29，恢复89。'), 29.9);
  const priceRes = resolveProductFinalPrice({
    productId: 'p_cream',
    candidates: [
      { id: 'c1', productId: 'p_cream', startMs: 1000, endMs: 4000, text: '89的东西50克只收你29块九', tags: ['价格机制'], details: { composition: { subject: { kind: 'self' }, price: { kind: 'current', evidence: [0] } } } },
      { id: 'c2', productId: 'p_cream', startMs: 5000, endMs: 8000, text: '我数三个数，拼手速，321。', tags: ['价格机制', '行动指令'], details: { composition: { subject: { kind: 'self' }, price: { kind: 'current', evidence: [1] } } } },
    ],
  });
  assert.equal(priceRes.status, 'priced');
  assert.equal(priceRes.display, '¥29.9');
});

// Item 9: Per-task structurePlans.wait(), concurrency=5, and discovery reasoningEffort='medium'
test('Item 9: structurePlans.wait awaits only target task, whole-live defaults concurrency=5, and 01 uses medium effort', async (t) => {
  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'wait-isolation-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const slowInput = makeRichInput();
  const fastScope = { sourceId: 's1', productId: 'p2', intervalId: 'i2', startMs: 0, endMs: 120000 };
  const fastInput = makeRichInput({ scope: fastScope });
  fastInput.scope = fastScope;
  fastInput.context = { sourceId: 's1', productId: 'p2', intervalId: 'i2' };
  fastInput.engineInput.candidates = fastInput.engineInput.candidates.map(c => ({ ...c, productId: 'p2', intervalId: 'i2' }));
  let slowEntered = false;
  let releaseSlow;
  const slowGate = new Promise(r => { releaseSlow = r; });

  const plansSvc = createAiStructurePlans({
    readInput: async (_r, req) => req.productId === 'p1'
      ? { ...slowInput, analysisVersion: 'av1', semanticVersion: 'sv1', visibility: 'local' }
      : { ...fastInput, analysisVersion: 'av2', semanticVersion: 'sv2', visibility: 'local' },
    modelIdentity: { provider: 'deepseek', endpoint: 'https://api.deepseek.com/responses', model: 'deepseek-flash', maxOutputTokens: 65536, reasoningEffort: 'high', outputFormat: 'json_object' },
    modelClient: async ({ input }) => {
      const parsed = JSON.parse(input);
      if (!slowEntered) {
        slowEntered = true;
        await slowGate;
      }
      const h3u = parsed.units.find(u => u.id === 'h3');
      const u1 = parsed.units.find(u => u.id === 'p_cur1');
      const u2 = parsed.units.find(u => u.id === 'p_cur2');
      return {
        schema: AI_STRUCTURE_VERSION,
        prices: [
          { id: 'h3', kind: 'reference', evidence: [h3u.cueRange[0]] },
          { id: 'p_cur1', kind: 'current', evidence: [u1.cueRange[0]] },
          { id: 'p_cur2', kind: 'current', evidence: [u2.cueRange[0]] },
        ],
        plans: [['h1', 'i1', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'p_cur1', 'cta1']],
      };
    },
  });

  const s1 = await plansSvc.status(root, { sourceId: 's1', productId: 'p1', intervalId: 'i1' });
  const s2 = await plansSvc.status(root, { sourceId: 's1', productId: 'p2', intervalId: 'i2' });
  await plansSvc.generate(root, { sourceId: 's1', productId: 'p1', intervalId: 'i1', rulesVersion: s1.version, taskKey: s1.taskKey, confirmed: true, confirmationId: s1.confirmation.id });
  await plansSvc.generate(root, { sourceId: 's1', productId: 'p2', intervalId: 'i2', rulesVersion: s2.version, taskKey: s2.taskKey, confirmed: true, confirmationId: s2.confirmation.id });

  // Waiting specifically for p2 completes immediately without hanging on slow p1!
  const raced = await Promise.race([
    plansSvc.wait({ root, sourceId: 's1', productId: 'p2', intervalId: 'i2', taskKey: s2.taskKey }).then(() => 'fast-done'),
    new Promise(r => setTimeout(() => r('timed-out'), 500)),
  ]);
  assert.equal(raced, 'fast-done');
  releaseSlow();
  await plansSvc.wait();

  // Whole-live default concurrency = 5
  const rootConc = await mkdtemp(join(TMP_BASE, 'conc5-'));
  t.after(() => rm(rootConc, { recursive: true, force: true }));
  await mkdir(join(rootConc, 'assets'), { recursive: true });
  await writeFile(join(rootConc, 'assets', 'live.mp4'), 'synthetic');
  const products = Array.from({ length: 6 }, (_, i) => ({ id: `prod${i}`, name: `品${i}`, sourceIds: ['s1'] }));
  const intervals = Array.from({ length: 6 }, (_, i) => ({ id: `iv${i}`, sourceId: 's1', productId: `prod${i}`, startMs: i * 1000, endMs: (i + 1) * 1000 }));
  await writeProductAnalysis(rootConc, { version: 1, sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 10000 }], products, intervals, candidates: [], discoveryApplied: [{ sourceId: 's1', runId: 'd1' }] }, async () => ({ duration: 10 }));
  let activeAnalyze = 0;
  let maxConcurrent = 0;
  let releaseAll;
  const barrier = new Promise(r => { releaseAll = r; });
  const pipeline = createWholeLivePipeline({
    liveAnalysis: {
      view: async (_r, _s, ivId) => ({
        transcription: { status: 'complete' },
        analysis: { status: activeAnalyze >= 5 || releaseAll.done ? 'complete' : 'idle', stale: false, intervalId: ivId },
      }),
    },
    productDiscovery: { view: async () => ({ status: 'complete' }) },
    productWorkflow: {
      status: async () => ({ transcription: { status: 'complete' }, discoveryReady: true }),
      plan: async () => ({ enabled: true, retryRequired: false }),
      execute: async () => {},
      wait: async () => {
        activeAnalyze += 1;
        maxConcurrent = Math.max(maxConcurrent, activeAnalyze);
        if (activeAnalyze >= 5) {
          releaseAll.done = true;
          releaseAll();
        } else {
          await Promise.race([barrier, new Promise(r => setTimeout(r, 400))]);
        }
        activeAnalyze -= 1;
      },
    },
    structurePlans: {
      status: async () => ({ status: 'complete', complete: true, plans: [{ id: 'x' }] }),
      wait: async () => {},
    },
  });
  await pipeline.start(rootConc, { confirmed: true, mode: 'resume' });
  await pipeline.wait(rootConc);
  assert.equal(maxConcurrent, 5);

  // 01 product discovery routes with purpose='product-discovery' -> reasoningEffort='medium' & preserves cache compatibility
  const svc = createDesktopAnalysisServices({
    textBridge: async (msg) => msg.operation === 'public-config' ? { id: 'cfg1', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' } : { value: { products: [], ranges: [], issues: [] } },
  });
  const discId = await svc.productDiscovery.modelClient.getCacheIdentity({ purpose: 'product-discovery' });
  assert.equal(discId.reasoningEffort, 'medium');
  assert.equal(
    sharedHash(textResultCacheIdentity(discId)),
    sharedHash(textResultCacheIdentity({ ...discId, reasoningEffort: 'high' })),
  );

  // Route forwards purpose='product-discovery'
  const seenPurposes = [];
  const rootDisc = await mkdtemp(join(TMP_BASE, 'disc-purpose-'));
  t.after(() => rm(rootDisc, { recursive: true, force: true }));
  await mkdir(join(rootDisc, 'assets'), { recursive: true });
  await writeFile(join(rootDisc, 'assets', 'live.mp4'), 'synthetic');
  await writeProductAnalysis(rootDisc, { version: 1, sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 5000 }], products: [{ id: 'p', name: '待拆', sourceIds: ['s1'] }], intervals: [], candidates: [] }, async () => ({ duration: 5 }));
  const discRoute = createProductDiscovery({
    readTranscript: async () => ({ cues: [{ startMs: 0, endMs: 4000, text: '测试商品' }] }),
    probeSource: async () => ({ duration: 5 }),
    modelIdentity: async (opts) => { seenPurposes.push(['id', opts?.purpose]); return discId; },
    modelClient: async (req) => {
      seenPurposes.push(['call', req.purpose]);
      return { products: [{ key: 'p1', name: '测试品', variant: '', aliases: [], evidence: [0] }], ranges: [{ key: 'p1', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: 'test', evidence: [0] }], issues: [] };
    },
  });
  await discRoute.start(rootDisc, { confirmed: true, sourceId: 's1' });
  for (let i = 0; i < 20; i++) {
    const v = await discRoute.view(rootDisc, 's1');
    if (v.status === 'complete') break;
    await new Promise(r => setTimeout(r, 20));
  }
  assert.ok(seenPurposes.some(([k, p]) => k === 'id' && p === 'product-discovery'));
  assert.ok(seenPurposes.some(([k, p]) => k === 'call' && p === 'product-discovery'));
  assert.equal(typeof PREVIOUS_V4_DISCOVERY_PROMPT, 'string');
  assert.notEqual(DISCOVERY_PROMPT, PREVIOUS_V4_DISCOVERY_PROMPT);
});

test('Isolated <1s micro-patch purchase does not deadlock closing validation when no normal purchase exists', () => {
  const inputNormal = makeRichInput();
  const candsNormal = inputNormal.engineInput.candidates;
  const h3 = candsNormal.find(c => c.id === 'h3');
  const pCur1 = candsNormal.find(c => c.id === 'p_cur1');
  const pCur2 = candsNormal.find(c => c.id === 'p_cur2');
  const baseAuditPrices = [
    { id: 'h3', kind: 'reference', evidence: [h3.cueRange[0]] },
    { id: 'p_cur1', kind: 'current', evidence: [pCur1.cueRange[0]] },
    { id: 'p_cur2', kind: 'current', evidence: [pCur2.cueRange[0]] },
  ];

  // Construct micro-patch-only variant by shrinking cta1 to 730ms 4-char standalone '拼手速来！' and removing cta2
  const microCands = candsNormal
    .filter(c => c.id !== 'cta2')
    .map(c => c.id === 'cta1'
      ? { ...c, startMs: pCur2.endMs + 5000, endMs: pCur2.endMs + 5730, text: '拼手速来！' }
      : c);
  const microCues = inputNormal.engineInput.cues.map((cue, idx) => idx === microCands.find(c => c.id === 'cta1').cueRange[0]
    ? { startMs: pCur2.endMs + 5000, endMs: pCur2.endMs + 5730, text: '拼手速来！' }
    : cue);
  const inputMicroOnly = flexibleInput({
    ...inputNormal,
    engineInput: {
      ...inputNormal.engineInput,
      cues: microCues,
      candidates: microCands,
    },
  }, AI_STRUCTURE_VERSION);

  const resMicro = validateAiPricedResponse(inputMicroOnly, {
    schema: AI_STRUCTURE_VERSION,
    prices: baseAuditPrices,
    plans: [['h1', 'i1', 'c1', 'c2', 'c3', 'c4', 'c5', 'p_cur2']],
  });
  assert.equal(resMicro.issues.some(i => i.code === 'AI_MISSING_CLOSING_PURCHASE'), false);
  assert.equal(resMicro.plans.length, 1);

  // Normal >= 1000ms purchase still enforces AI_MISSING_CLOSING_PURCHASE
  const resMissing = validateAiPricedResponse(inputNormal, {
    schema: AI_STRUCTURE_VERSION,
    prices: baseAuditPrices,
    plans: [['h1', 'i1', 'c1', 'c2', 'c3', 'c4', 'c5', 'p_cur2']],
  });
  assert.ok(resMissing.issues.some(i => i.code === 'AI_MISSING_CLOSING_PURCHASE'));

  // P1 #4: sole <1s purchase with ONLY a trailing neighbor (gap <= 1200ms AFTER it, no predecessor within 1200ms)
  // cannot safely close a sequence at the very end -> treated as isolated so fallback closing succeeds cleanly
  const c1Item = candsNormal.find(c => c.id === 'c1');
  const trailingMicroCands = candsNormal
    .filter(c => c.id !== 'cta2')
    .map(c => c.id === 'cta1'
      ? { ...c, startMs: c1Item.startMs - 1100, endMs: c1Item.startMs - 370, text: '拼手速来！' } // 730ms, trailing neighbor at +370ms, gap from prev > 2000ms
      : c);
  const trailingMicroCues = inputNormal.engineInput.cues.map((cue, idx) => idx === trailingMicroCands.find(c => c.id === 'cta1').cueRange[0]
    ? { startMs: c1Item.startMs - 1100, endMs: c1Item.startMs - 370, text: '拼手速来！' }
    : cue);
  const inputTrailingOnly = flexibleInput({
    ...inputNormal,
    engineInput: {
      ...inputNormal.engineInput,
      cues: trailingMicroCues,
      candidates: trailingMicroCands,
    },
  }, AI_STRUCTURE_VERSION);
  const resTrailingOnly = validateAiPricedResponse(inputTrailingOnly, {
    schema: AI_STRUCTURE_VERSION,
    prices: baseAuditPrices,
    plans: [['h1', 'i1', 'c1', 'c2', 'c3', 'c4', 'c5', 'p_cur2']],
  });
  assert.equal(resTrailingOnly.issues.some(i => i.code === 'AI_MISSING_CLOSING_PURCHASE'), false);
  assert.equal(resTrailingOnly.plans.length, 1);
});

test('01 combineDiscoveryWindows stitches truncated same-key name refinements (e.g. 双参次抛 -> 双参紧致亮肤次抛) and keeps differing specs split', () => {
  const cues = [
    { startMs: 0, endMs: 2000, text: '双参次抛很好用。' },
    { startMs: 2000, endMs: 4000, text: '先免费体验。' },
    { startMs: 4000, endMs: 5000, text: '行了，别叨叨了。' },
    { startMs: 5000, endMs: 6000, text: '每一个人。' },
    { startMs: 6000, endMs: 8000, text: '双参紧致亮肤次抛两盒158。' },
    { startMs: 10000, endMs: 12000, text: '换个品，这是折叠收纳筐。' },
    { startMs: 20000, endMs: 22000, text: '悬油类双参次抛返场啦。' },
    { startMs: 30000, endMs: 32000, text: '江南印象小油珠精华油100毫升。' },
    { startMs: 40000, endMs: 42000, text: '小油珠精华油100毫升返场。' },
    { startMs: 50000, endMs: 52000, text: '洁颜蜜200毫升大瓶装。' },
    { startMs: 60000, endMs: 62000, text: '洁颜蜜50克体验装。' },
    { startMs: 70000, endMs: 72000, text: '双参面霜悬油类。' },
  ];
  const windows = [
    { index: 0, coreFirst: 0, coreLast: 2, firstCue: 0, lastCue: 2 },
    { index: 1, coreFirst: 3, coreLast: 11, firstCue: 2, lastCue: 11 },
  ];
  const results = [
    {
      products: [
        { key: 'p9', name: '双参次抛', variant: '悬油类', aliases: [], evidence: [0], nameUncertain: true, identityUncertain: false },
      ],
      ranges: [
        { key: 'p9', firstCue: 0, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲双参次抛', evidence: [0, 1] },
      ],
      issues: [],
    },
    {
      products: [
        { key: 'p9', name: '双参紧致亮肤次抛', variant: '悬油类', aliases: [], evidence: [4], nameUncertain: false, identityUncertain: false },
        { key: 'p10', name: '折叠收纳筐', variant: '', aliases: [], evidence: [5], nameUncertain: false, identityUncertain: false },
        { key: 'p7', name: '江南印象小油珠精华油', variant: '100毫升', aliases: [{ name: '小油珠', evidence: [7] }], evidence: [7], nameUncertain: true, identityUncertain: false },
        { key: 'p24', name: '洁颜蜜', variant: '200毫升/50克体验装', aliases: [], evidence: [9], nameUncertain: false, identityUncertain: false },
      ],
      ranges: [
        { key: 'p9', firstCue: 4, lastCue: 4, kind: 'lecture', scopeStatus: 'confirmed', reason: '双参改价158', evidence: [4] },
        { key: 'p10', firstCue: 5, lastCue: 5, kind: 'lecture', scopeStatus: 'confirmed', reason: '收纳筐', evidence: [5] },
        { key: 'p7', firstCue: 7, lastCue: 7, kind: 'lecture', scopeStatus: 'confirmed', reason: '小油珠1', evidence: [7] },
        { key: 'p24', firstCue: 9, lastCue: 9, kind: 'lecture', scopeStatus: 'confirmed', reason: '洁颜蜜200ml', evidence: [9] },
      ],
      issues: [],
    },
  ];
  const merged = combineDiscoveryWindows({ sourceId: 's1', runId: 'r1', durationMs: 80000, cues, windows, results });
  const shuang = merged.products.filter(p => /双参/.test(p.name));
  assert.equal(shuang.length, 1);
  assert.equal(shuang[0].name, '双参紧致亮肤次抛');
  assert.equal(shuang[0].nameUncertain, false);
  assert.ok(shuang[0].aliases.some(a => a.name === '双参次抛'));
  const shuangIvs = merged.intervals.filter(i => i.productId === shuang[0].id);
  assert.equal(shuangIvs.length, 1);
  assert.equal(shuangIvs[0].firstCue, 0);
  assert.equal(shuangIvs[0].lastCue, 4);

  // Return window + upgraded alias key change + differing category/alias + differing variant
  const cues3 = cues.slice();
  const w3 = [
    { index: 0, coreFirst: 0, coreLast: 2, firstCue: 0, lastCue: 2 },
    { index: 1, coreFirst: 3, coreLast: 5, firstCue: 2, lastCue: 5 },
    { index: 2, coreFirst: 6, coreLast: 7, firstCue: 6, lastCue: 7 },
    { index: 3, coreFirst: 8, coreLast: 9, firstCue: 8, lastCue: 9 },
    { index: 4, coreFirst: 10, coreLast: 11, firstCue: 10, lastCue: 11 },
  ];
  const r3 = [
    results[0],
    {
      products: [
        { key: 'p9', name: '双参紧致亮肤次抛', variant: '悬油类', aliases: [], evidence: [4], nameUncertain: false, identityUncertain: false },
        { key: 'p10', name: '折叠收纳筐', variant: '', aliases: [], evidence: [5], nameUncertain: false, identityUncertain: false },
      ],
      ranges: [
        { key: 'p9', firstCue: 4, lastCue: 4, kind: 'lecture', scopeStatus: 'confirmed', reason: '双参158', evidence: [4] },
        { key: 'p10', firstCue: 5, lastCue: 5, kind: 'lecture', scopeStatus: 'confirmed', reason: '收纳筐', evidence: [5] },
      ],
      issues: [],
    },
    {
      products: [
        { key: 'p9_new', name: '双参次抛', variant: '悬油类', aliases: [], evidence: [6], nameUncertain: false, identityUncertain: false },
        { key: 'p7', name: '江南印象小油珠精华油', variant: '100毫升', aliases: [{ name: '小油珠', evidence: [7] }], evidence: [7], nameUncertain: true, identityUncertain: false },
      ],
      ranges: [
        { key: 'p9_new', firstCue: 6, lastCue: 6, kind: 'lecture', scopeStatus: 'confirmed', reason: '换key用旧名返场', evidence: [6] },
        { key: 'p7', firstCue: 7, lastCue: 7, kind: 'lecture', scopeStatus: 'confirmed', reason: '小油珠1', evidence: [7] },
      ],
      issues: [],
    },
    {
      products: [
        { key: 'p7', name: '小油珠精华油', variant: '100毫升', aliases: [{ name: '小油珠', evidence: [8] }], evidence: [8], nameUncertain: true, identityUncertain: false },
        { key: 'p24', name: '洁颜蜜', variant: '200毫升/50克体验装', aliases: [], evidence: [9], nameUncertain: false, identityUncertain: false },
      ],
      ranges: [
        { key: 'p7', firstCue: 8, lastCue: 8, kind: 'lecture', scopeStatus: 'confirmed', reason: '小油珠2', evidence: [8] },
        { key: 'p24', firstCue: 9, lastCue: 9, kind: 'lecture', scopeStatus: 'confirmed', reason: '洁颜蜜1', evidence: [9] },
      ],
      issues: [],
    },
    {
      products: [
        { key: 'p24', name: '洁颜蜜', variant: '50克体验装', aliases: [], evidence: [10], nameUncertain: false, identityUncertain: false },
        { key: 'p9', name: '双参面霜', variant: '悬油类', aliases: [], evidence: [11], nameUncertain: true, identityUncertain: false },
      ],
      ranges: [
        { key: 'p24', firstCue: 10, lastCue: 10, kind: 'lecture', scopeStatus: 'confirmed', reason: '洁颜蜜50g', evidence: [10] },
        { key: 'p9', firstCue: 11, lastCue: 11, kind: 'lecture', scopeStatus: 'confirmed', reason: '面霜非次抛', evidence: [11] },
      ],
      issues: [],
    },
  ];
  const combined = combineDiscoveryWindows({ sourceId: 's1', runId: 'r1', durationMs: 80000, cues: cues3, windows: w3, results: r3 });
  const shuangSerum = combined.products.filter(p => /次抛/.test(p.name));
  assert.equal(shuangSerum.length, 1);
  assert.equal(shuangSerum[0].name, '双参紧致亮肤次抛');
  assert.equal(combined.intervals.filter(i => i.productId === shuangSerum[0].id).length, 2);
  assert.equal(combined.products.filter(p => p.name.includes('小油珠')).length, 1);
  assert.equal(combined.products.filter(p => p.name === '洁颜蜜').length, 2, 'differing variants must stay split');
  assert.equal(combined.products.filter(p => p.name === '双参面霜').length, 1, 'differing category must not merge');

  // Shared 2-char series alias ('双参') across differing categories ('双参精华' vs '双参面霜') must stay split
  const categoryConflict = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r-cat',
    durationMs: 20000,
    cues: [
      { startMs: 0, endMs: 2000, text: '双参精华50毫升' },
      { startMs: 2000, endMs: 4000, text: '换品看面霜' },
      { startMs: 4000, endMs: 6000, text: '双参面霜50毫升' },
    ],
    windows: [
      { index: 0, coreFirst: 0, coreLast: 0, firstCue: 0, lastCue: 1 },
      { index: 1, coreFirst: 1, coreLast: 2, firstCue: 1, lastCue: 2 },
    ],
    results: [
      {
        products: [{ key: 'p9', name: '双参精华', variant: '50毫升', aliases: [{ name: '双参', evidence: [0] }], evidence: [0], nameUncertain: true }],
        ranges: [{ key: 'p9', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '精华', evidence: [0] }],
        issues: [],
      },
      {
        products: [{ key: 'p9', name: '双参面霜', variant: '50毫升', aliases: [{ name: '双参', evidence: [2] }], evidence: [2], nameUncertain: true }],
        ranges: [{ key: 'p9', firstCue: 2, lastCue: 2, kind: 'lecture', scopeStatus: 'confirmed', reason: '面霜', evidence: [2] }],
        issues: [],
      },
    ],
  });
  assert.equal(categoryConflict.products.length, 2, 'differing categories sharing 2-char alias must not merge');
});
