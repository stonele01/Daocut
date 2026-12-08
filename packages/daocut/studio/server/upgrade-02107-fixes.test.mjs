import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { createLiveAnalysis, structureTranscriptHash } from './live-analysis.mjs';
import { jianyingDraft } from './jianying.mjs';
import { planNleTimeline } from './nle.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { isAssistantOnlyCurrentPriceEvidence, trimFillerBoundaryCues } from './speech-granularity.mjs';
import { createStructurePlanInputReader, isDominantConfirmedProductLecture } from './structure-plans.mjs';
import { analyzeTextStructure, TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_VERSION } from './text-structure.mjs';
import { synthesizeWhiteboardGapCandidates } from './whiteboard-ocr.mjs';
import { shouldSkipBoundaryPreviewCompose } from './whole-live-pipeline.mjs';

test('0.2.107 Fix 1: isDominantConfirmedProductLecture allows comparison-heavy lectures while blocking cross-product mixes', () => {
  const product = { id: 'p1', name: '羽绒服' };
  const interval = {
    id: 'iv1',
    sourceId: 's1',
    productId: 'p1',
    startMs: 1_000_000,
    endMs: 1_600_000,
    scopeStatus: 'uncertain',
  };
  const makeCand = (idx, kind, withPrice = false, text = `第${idx}句讲这个羽绒服`) => ({
    id: `c-${idx}`,
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    startMs: idx < 50 ? 1_050_000 + idx * 1000 : 1_350_000 + idx * 1000,
    endMs: idx < 50 ? 1_050_500 + idx * 1000 : 1_350_500 + idx * 1000,
    text,
    details: {
      composition: {
        subject: { kind, evidence: [idx] },
        ...(withPrice ? { price: { kind: 'current', evidence: [idx] } } : {}),
      },
    },
  });

  // Positive: 87 self + 20 comparison + 17 other + 1 unknown (like 排骨第 2 段):
  // selfRatio = 87/124 = 70.2% >= 65%, onTopicRatio = 107/124 = 86.3% >= 80%, otherRatio = 17/124 = 13.7% <= 20%
  const comparisonHeavy = [
    ...Array.from({ length: 87 }, (_, i) => makeCand(i, 'self', i === 60)),
    ...Array.from({ length: 20 }, (_, i) => makeCand(87 + i, 'comparison', false, '波司登卖2000')),
    ...Array.from({ length: 17 }, (_, i) => makeCand(107 + i, 'other')),
    makeCand(124, 'unknown'),
  ];
  assert.equal(isDominantConfirmedProductLecture(product, interval, comparisonHeavy), true);

  // Negative 1: high otherRatio (65 self + 10 comparison + 25 other => otherRatio 25% > 20%) must still block
  const mixedOther = [
    ...Array.from({ length: 65 }, (_, i) => makeCand(i, 'self', i === 40)),
    ...Array.from({ length: 10 }, (_, i) => makeCand(65 + i, 'comparison')),
    ...Array.from({ length: 25 }, (_, i) => makeCand(75 + i, 'other')),
  ];
  assert.equal(isDominantConfirmedProductLecture(product, interval, mixedOther), false);

  // Negative 2: low selfRatio (50 self + 40 comparison + 10 other => selfRatio 50% < 65%) must still block
  const tooFewSelf = [
    ...Array.from({ length: 50 }, (_, i) => makeCand(i, 'self', i === 40)),
    ...Array.from({ length: 40 }, (_, i) => makeCand(50 + i, 'comparison')),
    ...Array.from({ length: 10 }, (_, i) => makeCand(90 + i, 'other')),
  ];
  assert.equal(isDominantConfirmedProductLecture(product, interval, tooFewSelf), false);

  // Negative 3: missing current price must still block
  const noPrice = [
    ...Array.from({ length: 87 }, (_, i) => makeCand(i, 'self', false)),
    ...Array.from({ length: 20 }, (_, i) => makeCand(87 + i, 'comparison', false)),
  ];
  assert.equal(isDominantConfirmedProductLecture(product, interval, noPrice), false);

  // Negative 4 (Codex P1-1): comparison-relaxed lecture with all self in first half and 0 self in second half must block
  const oneHalfOnly = [
    ...Array.from({ length: 65 }, (_, i) => ({
      ...makeCand(i, 'self', i === 10),
      startMs: 1_050_000 + i * 1000,
      endMs: 1_050_500 + i * 1000,
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      ...makeCand(65 + i, 'comparison', false, '波司登卖2000'),
      startMs: 1_350_000 + i * 1000,
      endMs: 1_350_500 + i * 1000,
    })),
    ...Array.from({ length: 15 }, (_, i) => ({
      ...makeCand(85 + i, 'other'),
      startMs: 1_380_000 + i * 1000,
      endMs: 1_380_500 + i * 1000,
    })),
  ];
  assert.equal(isDominantConfirmedProductLecture(product, interval, oneHalfOnly), false);
});

test('0.2.107 Fix 2: trims trailing assistant backchannel from host current-price quote while blocking assistant-only quotes', async () => {
  const cues = [
    { startMs: 0, endMs: 4000, text: '这双鞋我们等货等了整整两个月，纯牛皮加绒的。', speaker: '1' },
    { startMs: 4100, endMs: 8000, text: '线下专柜平时打完折都要四百零五块钱。', speaker: '1' },
    { startMs: 8100, endMs: 12000, text: '先上500单，链接帮我准备好了吗？', speaker: '1' },
    { startMs: 12100, endMs: 14800, text: '405改价128上。', speaker: '1' },
    { startMs: 15000, endMs: 16800, text: '一百二十八呀。', speaker: '2' },
    { startMs: 17000, endMs: 18500, text: '今天给你们多少钱？', speaker: '1' },
    { startMs: 18600, endMs: 20500, text: '一百九十九！', speaker: '2' },
  ];

  // Direct trim unit check
  const direct = trimFillerBoundaryCues(
    { firstCue: 3, lastCue: 4, price: { kind: 'current', evidence: [3, 4] }, subject: { kind: 'self', evidence: [3] } },
    cues,
    { speakerStats: { enabled: true, primarySpeaker: '1', segments: null } },
  );
  assert.deepEqual([direct.firstCue, direct.lastCue, direct.trimmedAssistantEvidence], [3, 3, true]);

  // Refuses trim when ONLY assistant spoke the price (cue 6)
  const refuseHostAskAssistAnswer = trimFillerBoundaryCues(
    { firstCue: 5, lastCue: 6, price: { kind: 'current', evidence: [6] }, subject: { kind: 'self', evidence: [5, 6] } },
    cues,
    { speakerStats: { enabled: true, primarySpeaker: '1', segments: null } },
  );
  assert.deepEqual([refuseHostAskAssistAnswer.firstCue, refuseHostAskAssistAnswer.lastCue, refuseHostAskAssistAnswer.trimmedAssistantEvidence], [5, 6, false]);

  // End-to-end analyzeTextStructure verification
  const out = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues,
    rangeStartMs: 0,
    rangeEndMs: 21_000,
    prompt: TEXT_STRUCTURE_PROMPT,
    version: TEXT_STRUCTURE_VERSION,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        {
          firstCue: 3,
          lastCue: 4,
          subject: { kind: 'self', evidence: [3, 4] },
          tags: ['价格机制', '行动指令'],
          price: { kind: 'current', evidence: [3, 4] },
        },
        {
          firstCue: 5,
          lastCue: 6,
          subject: { kind: 'self', evidence: [5, 6] },
          tags: ['价格机制'],
          price: { kind: 'current', evidence: [6] },
        },
        {
          firstCue: 6,
          lastCue: 6,
          subject: { kind: 'self', evidence: [6] },
          tags: ['价格机制'],
          price: { kind: 'current', evidence: [6] },
        },
      ],
      issues: [],
    }),
  });

  // Candidate 0: assistant trailing cue 4 trimmed away -> pure host cue 3 ("405改价128上。")
  assert.equal(out.candidates[0].text, '405改价128上。');
  assert.deepEqual(out.candidates[0].cueRange, [3, 3]);
  assert.equal(out.candidates[0].details.composition.speakerRole, 'host');
  assert.equal(out.candidates[0].details.composition.status, 'confirmed');
  assert.equal(out.candidates[0].details.composition.price.kind, 'current');
  assert.deepEqual(out.candidates[0].details.composition.price.evidence, [0]);

  // Candidate containing assistant-voiced "一百九十九" must NEVER become host or confirmed
  const assistantPriced = out.candidates.filter((c) => c.text.includes('一百九十九'));
  assert.ok(assistantPriced.length >= 1);
  assert.equal(
    assistantPriced.every((c) => c.details.composition.speakerRole === 'offscreen_assistant' && c.details.composition.status === 'pending'),
    true,
  );
  // Also no candidate covering cues [3, 4] should retain assistant cue 4 ("一百二十八呀。")
  assert.equal(out.candidates.some((c) => c.text.includes('一百二十八呀')), false);

  // Negative (Codex P1-2): host question + host offline/anchor price NOT in price.evidence + assistant current price -> must NOT trim
  const anchorNotEvCues = [
    { startMs: 0, endMs: 1500, text: '今天给你们多少钱？', speaker: '1' },
    { startMs: 1600, endMs: 3600, text: '线下原价405块钱。', speaker: '1' },
    { startMs: 3700, endMs: 5200, text: '一百九十九！', speaker: '2' },
  ];
  const refuseNonEvAnchor = trimFillerBoundaryCues(
    { firstCue: 0, lastCue: 2, price: { kind: 'current', evidence: [0, 2] }, subject: { kind: 'self', evidence: [0, 1] } },
    anchorNotEvCues,
    { speakerStats: { enabled: true, primarySpeaker: '1', segments: null } },
  );
  assert.deepEqual([refuseNonEvAnchor.firstCue, refuseNonEvAnchor.lastCue, refuseNonEvAnchor.trimmedAssistantEvidence], [0, 2, false]);

  // Negative (Codex P1-2b): even if anchor cue IS in price.evidence for price.kind === 'current', refuse trim when remaining host evidence is only offline/original price
  const refuseAnchorEv = trimFillerBoundaryCues(
    { firstCue: 0, lastCue: 2, price: { kind: 'current', evidence: [0, 1, 2] }, subject: { kind: 'self', evidence: [0, 1] } },
    anchorNotEvCues,
    { speakerStats: { enabled: true, primarySpeaker: '1', segments: null } },
  );
  assert.deepEqual([refuseAnchorEv.firstCue, refuseAnchorEv.lastCue, refuseAnchorEv.trimmedAssistantEvidence], [0, 2, false]);

  const anchorOut = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: anchorNotEvCues,
    rangeStartMs: 0,
    rangeEndMs: 6_000,
    prompt: TEXT_STRUCTURE_PROMPT,
    version: TEXT_STRUCTURE_VERSION,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        {
          firstCue: 0,
          lastCue: 2,
          subject: { kind: 'self', evidence: [0, 1] },
          tags: ['价格机制'],
          price: { kind: 'current', evidence: [0, 2] },
        },
      ],
      issues: [],
    }),
  });
  assert.equal(
    anchorOut.candidates.some(
      (c) => c.details?.composition?.speakerRole === 'host'
        && c.details?.composition?.status === 'confirmed'
        && c.details?.composition?.price?.kind === 'current',
    ),
    false,
  );

  // Positive (Codex r2 P1): mixed anchor + live deal in same host sentence must still allow assistant trim & host confirmed status
  const mixedAnchorDealCues = [
    { startMs: 0, endMs: 4200, text: '线下专柜四百零五，今天直播间一百二十八。', speaker: '1' },
    { startMs: 4300, endMs: 6000, text: '一百二十八上链接。', speaker: '2' },
  ];
  const mixedStats = { enabled: true, primarySpeaker: '1', segments: null };
  assert.equal(
    isAssistantOnlyCurrentPriceEvidence(mixedAnchorDealCues, [0, 1], mixedStats),
    false,
  );
  const trimMixedAnchorDeal = trimFillerBoundaryCues(
    { firstCue: 0, lastCue: 1, price: { kind: 'current', evidence: [0, 1] }, subject: { kind: 'self', evidence: [0] } },
    mixedAnchorDealCues,
    { speakerStats: mixedStats },
  );
  assert.deepEqual([trimMixedAnchorDeal.firstCue, trimMixedAnchorDeal.lastCue, trimMixedAnchorDeal.trimmedAssistantEvidence], [0, 0, true]);

  const mixedOut = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: mixedAnchorDealCues,
    rangeStartMs: 0,
    rangeEndMs: 6500,
    prompt: TEXT_STRUCTURE_PROMPT,
    version: TEXT_STRUCTURE_VERSION,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        {
          firstCue: 0,
          lastCue: 1,
          subject: { kind: 'self', evidence: [0] },
          tags: ['价格机制', '行动指令'],
          price: { kind: 'current', evidence: [0, 1] },
        },
      ],
      issues: [],
    }),
  });
  assert.equal(mixedOut.candidates.length, 1);
  assert.deepEqual(mixedOut.candidates[0].cueRange, [0, 0]);
  assert.equal(mixedOut.candidates[0].text, '线下专柜四百零五，今天直播间一百二十八。');
  assert.equal(mixedOut.candidates[0].details.composition.speakerRole, 'host');
  assert.equal(mixedOut.candidates[0].details.composition.status, 'confirmed');
  assert.equal(mixedOut.candidates[0].details.composition.price.kind, 'current');

  // Positive 2 (Codex r2 P1 unpunctuated): single-clause anchor + live-deal override ("线下专柜405改价128上。")
  const unpunctuatedMixedCues = [
    { startMs: 0, endMs: 3000, text: '线下专柜405改价128上。', speaker: '1' },
    { startMs: 3100, endMs: 4800, text: '一百二十八上链接。', speaker: '2' },
  ];
  assert.equal(isAssistantOnlyCurrentPriceEvidence(unpunctuatedMixedCues, [0, 1], mixedStats), false);
  const trimUnpunctuated = trimFillerBoundaryCues(
    { firstCue: 0, lastCue: 1, price: { kind: 'current', evidence: [0, 1] }, subject: { kind: 'self', evidence: [0] } },
    unpunctuatedMixedCues,
    { speakerStats: mixedStats },
  );
  assert.deepEqual([trimUnpunctuated.firstCue, trimUnpunctuated.lastCue, trimUnpunctuated.trimmedAssistantEvidence], [0, 0, true]);

  // Negative (Codex r2 deceptive single-clause anchor): live-deal keyword BEFORE anchor price must still block
  const deceptiveAnchorCues = [
    { startMs: 0, endMs: 3000, text: '今天直播间线下原价405块钱。', speaker: '1' },
    { startMs: 3100, endMs: 4800, text: '一百九十九！', speaker: '2' },
  ];
  assert.equal(isAssistantOnlyCurrentPriceEvidence(deceptiveAnchorCues, [0, 1], mixedStats), true);
  const refuseDeceptive = trimFillerBoundaryCues(
    { firstCue: 0, lastCue: 1, price: { kind: 'current', evidence: [0, 1] }, subject: { kind: 'self', evidence: [0] } },
    deceptiveAnchorCues,
    { speakerStats: mixedStats },
  );
  assert.deepEqual([refuseDeceptive.firstCue, refuseDeceptive.lastCue, refuseDeceptive.trimmedAssistantEvidence], [0, 1, false]);
});

test('0.2.107 Fix 3: shouldSkipBoundaryPreviewCompose skips only short unpriced head/tail previews on long live videos', () => {
  const longDurMs = 9_969_000; // ~2h46m

  // Positive: head 31s unpriced & tail 60s unpriced -> skip
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [{ id: 'iv-head', startMs: 227_000, endMs: 258_000 }],
    sourceDurationMs: longDurMs,
    candidates: [{ intervalId: 'iv-head', text: '小云身上这个套装老厚了', details: {} }],
  }).skip, true);
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [{ id: 'iv-tail', startMs: 9_839_000, endMs: 9_899_000 }],
    sourceDurationMs: longDurMs,
    candidates: [{ intervalId: 'iv-tail', text: '价格还没谈妥，今天先不上', details: {} }],
  }).skip, true);

  // Negative 1: head 37s WITH real current price (e.g. 儿童马甲 ¥59) must NOT skip
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [{ id: 'iv-priced', startMs: 326_000, endMs: 363_000 }],
    sourceDurationMs: longDurMs,
    candidates: [{ intervalId: 'iv-priced', text: '五十九直接拍', details: { composition: { price: { kind: 'current' } } } }],
  }).skip, false);

  // Negative 2: mid-stream short unpriced interval must NOT skip
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [{ id: 'iv-mid', startMs: 4_000_000, endMs: 4_040_000 }],
    sourceDurationMs: longDurMs,
    candidates: [{ intervalId: 'iv-mid', text: '看一下面料细节', details: {} }],
  }).skip, false);

  // Negative 3: multi-interval product must NOT skip
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [
      { id: 'iv1', startMs: 227_000, endMs: 258_000 },
      { id: 'iv2', startMs: 5_000_000, endMs: 5_200_000 },
    ],
    sourceDurationMs: longDurMs,
    candidates: [],
  }).skip, false);

  // Negative 4: short <20m video (synthetic/test clips) must NOT skip
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [{ id: 'iv1', startMs: 0, endMs: 30_000 }],
    sourceDurationMs: 600_000,
    candidates: [],
  }).skip, false);

  // Negative 5: already has saved plans must NOT skip
  assert.equal(shouldSkipBoundaryPreviewCompose({
    intervals: [{ id: 'iv-head', startMs: 227_000, endMs: 258_000 }],
    sourceDurationMs: longDurMs,
    candidates: [],
    existingPlansCount: 2,
  }).skip, false);

  // Negative 6 (Codex P1-3): active, complete, recoverable, retryable, retry-confirm, or paid compose states must NOT skip
  for (const planState of [
    { status: 'running' },
    { status: 'complete', plans: [] },
    { recoverable: true },
    { retryable: true },
    { confirmation: { retry: true } },
    { requestCount: 1 },
    { plans: [{ id: 'p1' }] },
  ]) {
    assert.equal(shouldSkipBoundaryPreviewCompose({
      intervals: [{ id: 'iv-head', startMs: 227_000, endMs: 258_000 }],
      sourceDurationMs: longDurMs,
      candidates: [{ intervalId: 'iv-head', text: '小云身上这个套装老厚了', details: {} }],
      planState,
    }).skip, false);
  }
});

test('0.2.107 Fix 4: shared baseline allows pure visualPayoff, shared-scoped-live, and whiteboardSynthesized round-trip while blocking genuine manual edits', async (t) => {
  const tmpBase = resolve(import.meta.dirname, '../../../../.tmp/p1-fix-tests');
  await mkdir(tmpBase, { recursive: true });
  const root = await mkdtemp(join(tmpBase, 'shared-baseline-'));
  t.after(async () => {
    assert.ok(root.startsWith(tmpBase + sep));
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, '.film', 'shared-analysis'), { recursive: true });
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });

  const cues = [
    { startMs: 0, endMs: 2000, text: '看上身效果，特别显瘦。', speaker: '1' },
    { startMs: 4000, endMs: 6500, text: '今天一百九十九直接拍。', speaker: '1' },
  ];
  const transcript = { cues, words: [] };
  const source = { id: 's-1', assetPath: 'assets/live.mp4', durationMs: 12000 };
  const vpObj = { triggerPhrase: '看上身效果', baseEndMs: 2000, extendedEndMs: 3500, extensionMs: 1500, shotType: 'closeup_showcase', reason: '展示上身版型', source: 'deepseek-flash' };
  const c0Base = {
    cueRange: [0, 0],
    tags: ['卖点'],
    details: {
      subtypes: [],
      reason: '上身效果展示',
      evidence: ['ASR'],
      context: '完整',
      repetition: '首次',
      review: ['仅依据 ASR；画面、声音和句级边界待核实'],
      granularity: { visualPayoff: vpObj },
      composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], subject: { kind: 'self', evidence: [0] }, coreIds: ['core-1'], requires: [], conditions: {}, excludes: [], speakerRole: 'host', openingPolicy: 'curated-openings-v1', actionProtected: true, visualPayoffExtended: true },
    },
  };
  const { synthesized } = synthesizeWhiteboardGapCandidates([], {
    events: [{ actionType: 'explicit_whiteboard_price', usableAsPriceOrCtaClip: true, teaseOnly: false, whiteboardPrice: 199, startMs: 4000, endMs: 6500 }],
    byCandidateId: {},
  }, { cues, cueIndices: [0, 1], sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', scope: { startMs: 0, endMs: 10000 } });
  assert.equal(synthesized.length, 1);
  const c1Base = { cueRange: [1, 1], tags: synthesized[0].tags, details: synthesized[0].details };

  const snapshot = {
    action: 'analysis',
    scope: { startMs: 0, endMs: 10000 },
    taskKey: 'tk-1',
    sourceIdentity: 'src-ident-1',
    dataHash: sharedHash({ cues, cueIndices: [0, 1] }),
    payload: { version: TEXT_STRUCTURE_VERSION, schema: 'complete-speech-v1', candidates: [c0Base, c1Base], issues: [] },
  };
  const receiptSha = sharedHash(snapshot);
  await writeFile(join(root, '.film', 'shared-analysis', `${'a'.repeat(64)}.json`), JSON.stringify({
    sourceId: 's-1',
    status: 'complete',
    descriptor: { taskKey: 'tk-1', sourceIdentity: 'src-ident-1', localScope: { productId: 'p-1', intervalId: 'i-1' } },
    snapshot,
    result: { sha256: receiptSha },
  }));

  // 1) Pure visualPayoff (no physicalCut) + shared-scoped-live origin MUST pass without PRIVATE_CANDIDATES
  const localValid = [
    { id: 'loc-0', sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 0, endMs: 3500, text: cues[0].text, tags: c0Base.tags, details: c0Base.details, cueRange: [0, 0], origin: 'shared-scoped-live', version: TEXT_STRUCTURE_VERSION },
    { id: 'loc-1', sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 4000, endMs: 6500, text: cues[1].text, tags: c1Base.tags, details: c1Base.details, cueRange: [1, 1], origin: 'shared-scoped-live', version: TEXT_STRUCTURE_VERSION },
  ];
  // Force c0Base to trigger fromSharedBaselineCut (e.g., if words exist or visualPayoff baseEndMs check fails physicalCut) by tampering visualPayoff check? No, test both normal AND fallback path where words are present!
  const writeLocalState = async (candidates) => {
    await writeProductAnalysis(root, {
      version: 1,
      sources: [source],
      products: [{ id: 'p-1', name: '羽绒服', sourceIds: ['s-1'] }],
      intervals: [{ id: 'i-1', productId: 'p-1', sourceId: 's-1', startMs: 0, endMs: 10000, scopeStatus: 'confirmed' }],
      candidates,
      discoveryApplied: [{ sourceId: 's-1', runId: 'run-0' }],
    }, async () => ({ duration: 12 }));
    await writeFile(join(root, '.film', 'live-analysis', `${sharedHash('s-1')}.json`), JSON.stringify({
      version: 1,
      analyses: { 'i-1': { status: 'complete', currentRunId: 'run-1', sharedRef: { sha256: receiptSha }, transcriptHash: structureTranscriptHash(transcript) } },
      attempts: { 'run-1': { id: 'run-1', status: 'complete', windows: [] } },
    }));
  };
  await writeLocalState(localValid);
  const readInput = createStructurePlanInputReader({ readTranscript: async () => transcript });
  const validRes = await readInput(root, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
  assert.equal(validRes.visibility, 'shared');
  assert.equal(validRes.issues.some(i => i.code === 'PRIVATE_CANDIDATES'), false);

  // Even when a pure visualPayoff fails isVerifiedPhysicalCut (e.g. non-matching trigger phrase), fromSharedBaselineCut MUST pass if it matches the audited shared baseline,
  // AND genuine manual edits to text/tags/startMs/endMs/forged visualPayoff MUST STILL fail with PRIVATE_CANDIDATES!
  const c0NoTrigger = structuredClone(c0Base);
  c0NoTrigger.details.granularity.visualPayoff.triggerPhrase = '自定义';
  const cuesNoTrigger = [{ startMs: 0, endMs: 2000, text: '面料很厚实，穿起来舒服。', speaker: '1' }, cues[1]];
  const snapNoTrigger = {
    action: 'analysis',
    scope: { startMs: 0, endMs: 10000 },
    taskKey: 'tk-1',
    sourceIdentity: 'src-ident-1',
    dataHash: sharedHash({ cues: cuesNoTrigger, cueIndices: [0, 1] }),
    payload: { version: TEXT_STRUCTURE_VERSION, schema: 'complete-speech-v1', candidates: [c0NoTrigger, c1Base], issues: [] },
  };
  const shaNoTrigger = sharedHash(snapNoTrigger);
  await writeFile(join(root, '.film', 'shared-analysis', `${'a'.repeat(64)}.json`), JSON.stringify({
    sourceId: 's-1',
    status: 'complete',
    descriptor: { taskKey: 'tk-1', sourceIdentity: 'src-ident-1', localScope: { productId: 'p-1', intervalId: 'i-1' } },
    snapshot: snapNoTrigger,
    result: { sha256: shaNoTrigger },
  }));
  await writeProductAnalysis(root, {
    version: 1,
    sources: [source],
    products: [{ id: 'p-1', name: '羽绒服', sourceIds: ['s-1'] }],
    intervals: [{ id: 'i-1', productId: 'p-1', sourceId: 's-1', startMs: 0, endMs: 10000, scopeStatus: 'confirmed' }],
    candidates: [
      { id: 'loc-0', sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 0, endMs: 3500, text: cuesNoTrigger[0].text, tags: c0NoTrigger.tags, details: c0NoTrigger.details, cueRange: [0, 0], origin: 'shared-scoped-live', version: TEXT_STRUCTURE_VERSION },
      localValid[1],
    ],
    discoveryApplied: [{ sourceId: 's-1', runId: 'run-0' }],
  }, async () => ({ duration: 12 }));
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash('s-1')}.json`), JSON.stringify({
    version: 1,
    analyses: { 'i-1': { status: 'complete', currentRunId: 'run-1', sharedRef: { sha256: shaNoTrigger }, transcriptHash: structureTranscriptHash({ cues: cuesNoTrigger, words: [] }) } },
    attempts: { 'run-1': { id: 'run-1', status: 'complete', windows: [] } },
  }));
  const pureVpRes = await createStructurePlanInputReader({ readTranscript: async () => ({ cues: cuesNoTrigger, words: [] }) })(root, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
  assert.equal(pureVpRes.visibility, 'shared');
  assert.equal(pureVpRes.issues.some(i => i.code === 'PRIVATE_CANDIDATES'), false);

  // Negative checks: manual edits to text, tags, startMs, endMs, speakerRole/priceRole, cueRange, or forged visualPayoff MUST be blocked!
  const negCases = [
    c => { c[0].text = '人工改写的话术'; },
    c => { c[0].tags = ['卖点', '行动指令']; },
    c => { c[0].startMs = 50; },
    c => { c[0].endMs = 3600; },
    c => { c[0].endMs = 3500; c[0].details.granularity.visualPayoff.extendedEndMs = 3600; },
    c => { c[0].details.composition.speakerRole = 'offscreen_assistant'; },
    c => { c[1].details.composition.price.kind = 'reference'; },
    c => { c[0].cueRange = [0, 1]; },
    c => { delete c[0].cueRange; },
  ];
  for (const mutate of negCases) {
    const tampered = structuredClone([
      { id: 'loc-0', sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 0, endMs: 3500, text: cuesNoTrigger[0].text, tags: c0NoTrigger.tags, details: c0NoTrigger.details, cueRange: [0, 0], origin: 'shared-scoped-live', version: TEXT_STRUCTURE_VERSION },
      localValid[1],
    ]);
    mutate(tampered);
    await writeProductAnalysis(root, {
      version: 1,
      sources: [source],
      products: [{ id: 'p-1', name: '羽绒服', sourceIds: ['s-1'] }],
      intervals: [{ id: 'i-1', productId: 'p-1', sourceId: 's-1', startMs: 0, endMs: 10000, scopeStatus: 'confirmed' }],
      candidates: tampered,
      discoveryApplied: [{ sourceId: 's-1', runId: 'run-0' }],
    }, async () => ({ duration: 12 }));
    const blocked = await createStructurePlanInputReader({ readTranscript: async () => ({ cues: cuesNoTrigger, words: [] }) })(root, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
    assert.equal(blocked.visibility, 'private');
    assert.equal(blocked.issues.some(i => i.code === 'PRIVATE_CANDIDATES'), true);
  }

  // 2) importShared round-trip with whiteboardSynthesizedCandidates must NOT throw MODEL_CONSTRAINT or trigger PRIVATE_CANDIDATES
  const impRoot = await mkdtemp(join(tmpBase, 'wb-import-'));
  t.after(async () => {
    assert.ok(impRoot.startsWith(tmpBase + sep));
    await rm(impRoot, { recursive: true, force: true });
  });
  await mkdir(join(impRoot, '.film', 'shared-analysis'), { recursive: true });
  await mkdir(join(impRoot, 'assets'), { recursive: true });
  await writeFile(join(impRoot, 'assets', 'live.mp4'), 'synthetic-video');
  await writeProductAnalysis(impRoot, {
    version: 1,
    sources: [source],
    products: [{ id: 'p-1', name: '羽绒服', sourceIds: ['s-1'] }],
    intervals: [{ id: 'i-1', productId: 'p-1', sourceId: 's-1', startMs: 0, endMs: 10000, scopeStatus: 'confirmed' }],
    candidates: [],
    discoveryApplied: [{ sourceId: 's-1', runId: 'run-0' }],
  }, async () => ({ duration: 12 }));
  const route = createLiveAnalysis({ probeSource: async () => ({ duration: 12 }), readTranscript: async () => transcript });
  const importRes = await route.importShared(impRoot, 's-1', { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 0, endMs: 10000, lectureOnly: true }, snapshot.payload, { sha256: receiptSha });
  assert.equal(importRes.analysis?.status, 'complete');
  assert.equal(importRes.committedAnalysis.candidates.length, 2);
  await writeFile(join(impRoot, '.film', 'shared-analysis', `${'b'.repeat(64)}.json`), JSON.stringify({
    sourceId: 's-1',
    status: 'complete',
    descriptor: { taskKey: 'tk-1', sourceIdentity: 'src-ident-1', localScope: { productId: 'p-1', intervalId: 'i-1' } },
    snapshot,
    result: { sha256: receiptSha },
  }));
  const postImportRead = await createStructurePlanInputReader({ readTranscript: async () => transcript })(impRoot, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
  assert.equal(postImportRead.visibility, 'shared');
  assert.equal(postImportRead.issues.some(i => i.code === 'PRIVATE_CANDIDATES'), false);

  // 3) activateSharedDraft round-trip when previousSnapshot carries whiteboardSynthesizedCandidates
  const liveStateFile = join(impRoot, '.film', 'live-analysis', `${sharedHash('s-1')}.json`);
  const impState = JSON.parse(await readFile(liveStateFile, 'utf8'));
  const fpImp = impState.analyses['i-1'].sourceFingerprint;
  const tHashImp = impState.analyses['i-1'].transcriptHash;
  const snapshot2 = { ...snapshot, taskKey: 'tk-2' };
  const activateSha = sharedHash(snapshot2);
  await writeFile(join(impRoot, '.film', 'shared-analysis', `${'c'.repeat(64)}.json`), JSON.stringify({
    sourceId: 's-1',
    status: 'complete',
    descriptor: { taskKey: 'tk-2', sourceIdentity: 'src-ident-1', localScope: { productId: 'p-1', intervalId: 'i-1' } },
    snapshot: snapshot2,
    result: { sha256: activateSha },
  }));
  await writeFile(liveStateFile, JSON.stringify({
    ...impState,
    sharedDrafts: {
      'draft-k1': {
        status: 'complete',
        attemptId: 'att-draft-1',
        rangeStartMs: 0,
        rangeEndMs: 10000,
        sourceFingerprint: fpImp,
        transcriptHash: tHashImp,
        sharedRef: { sha256: activateSha },
      },
    },
    attempts: {
      ...(impState.attempts ?? {}),
      'att-draft-1': {
        id: 'att-draft-1',
        status: 'complete',
        windows: [{ status: 'complete', output: { schema: 'complete-speech-v1', candidates: [{ id: 'c0-att', sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 0, endMs: 3500, text: cues[0].text, tags: c0Base.tags, details: c0Base.details, cueRange: [0, 0], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION }], issues: [] } }],
        whiteboardSynthesizedCandidates: synthesized,
      },
    },
  }));
  await route.activateSharedDraft(
    impRoot,
    's-1',
    { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1', startMs: 0, endMs: 10000, lectureOnly: true },
    'draft-k1',
    { sha256: activateSha },
    snapshot,
  );
  const postActivateRead = await createStructurePlanInputReader({ readTranscript: async () => transcript })(impRoot, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
  assert.equal(postActivateRead.visibility, 'shared');
  assert.equal(postActivateRead.issues.some(i => i.code === 'PRIVATE_CANDIDATES'), false);
});

test('0.2.107 Fix 5: Jianying 1.3x single-plan timeline has zero inter-clip gaps, exact material bounds, and maintrack_adsorb=true', () => {
  const clips = [
    { dur: 3.55, actualDur: 3.55 },
    { dur: 1.36, actualDur: 1.36 },
    { dur: 5.26, actualDur: 5.26 },
    { dur: 2.62, actualDur: 2.62 },
    { dur: 4.98, actualDur: 4.971633 },
    { dur: 4.21, actualDur: 4.21 },
    { dur: 3.66, actualDur: 3.66 },
    { dur: 2.58, actualDur: 2.58 },
  ];
  let atMs = 0;
  const speed = 1.3;
  const pictures = clips.map((c, i) => {
    const at = Math.round((atMs / (1000 * speed)) * 1000) / 1000; // simulates film.html toMs rounding
    atMs += Math.round(c.dur * 1000);
    const end = Math.round((atMs / (1000 * speed)) * 1000) / 1000;
    return {
      id: `structure-${i + 1}`,
      kind: 'video',
      src: `assets/selected-${i + 1}.mp4`,
      path: `/tmp/selected-${i + 1}.mp4`,
      at,
      end,
      from: 0,
      speed,
      track: 0,
      hidden: false,
      facts: { w: 912, h: 1920, duration: c.actualDur, fps: 29.629, rFps: 29.97, hasVideo: true, hasAudio: true },
    };
  });
  const tl = planNleTimeline(
    { stage: { w: 912, h: 1920 }, duration: atMs / (1000 * speed), pictures, sounds: [] },
    { title: '12.3-plan', fps: 30, audio: 'clips', media: 'link', mediaDir: '/tmp/media', nativeSpeed: true },
  );
  assert.equal(tl.video.length, 1, 'toMs rounding must not split contiguous clips into multiple lanes');
  const { info } = jianyingDraft(tl, { name: '12.3-plan', folder: '/tmp/d', root: '/tmp' });
  assert.equal(info.config.maintrack_adsorb, true);
  const segs = info.tracks[0].segments;
  assert.equal(segs.length, 8);
  assert.equal(segs[0].target_timerange.start, 0);
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const mat = info.materials.videos.find(m => m.id === seg.material_id);
    assert.ok(seg.source_timerange.start + seg.source_timerange.duration <= mat.duration, `clip ${i + 1} source exceeds material duration`);
    assert.ok(Math.abs(seg.source_timerange.duration - Math.round(seg.target_timerange.duration * speed)) <= 1, `clip ${i + 1} source/target speed invariant`);
    if (i > 0) {
      const prevEnd = segs[i - 1].target_timerange.start + segs[i - 1].target_timerange.duration;
      assert.equal(seg.target_timerange.start, prevEnd, `clip ${i + 1} must have 0 us gap from previous clip`);
    }
  }

  // Codex r1 P1 regression: sub-1-frame tail clip (`from=1.000, actualDur=1.020, dur=0.040, speed=1.3`) + touching follow-up
  const tailTl = planNleTimeline(
    {
      stage: { w: 912, h: 1920 },
      duration: 1.54,
      pictures: [
        { id: 'tail-sub1f', kind: 'video', src: 'assets/tail.mp4', path: '/tmp/tail.mp4', at: 0, end: 0.04, from: 1.0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 1.02, fps: 30, hasVideo: true, hasAudio: false } },
        { id: 'tail-next', kind: 'video', src: 'assets/next.mp4', path: '/tmp/next.mp4', at: 0.04, end: 1.54, from: 0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 3.0, fps: 30, hasVideo: true, hasAudio: false } },
      ],
      sounds: [],
    },
    { title: 'tail-clamp', fps: 30, audio: 'clips', media: 'link', mediaDir: '/tmp/media', nativeSpeed: true },
  );
  const { info: tailInfo } = jianyingDraft(tailTl, { name: 'tail-clamp', folder: '/tmp/d', root: '/tmp' });
  const tailSegs = tailInfo.tracks[0].segments;
  assert.equal(tailSegs.length, 2);
  assert.equal(tailSegs[0].target_timerange.start, 0);
  assert.ok(tailSegs[0].target_timerange.duration < 33333, 'sub-1-frame remaining source must shrink target_timerange below 1 frame');
  assert.equal(tailSegs[0].source_timerange.duration, Math.round(tailSegs[0].target_timerange.duration * 1.3));
  assert.ok(tailSegs[0].source_timerange.start + tailSegs[0].source_timerange.duration <= 1_020_000);
  assert.equal(tailSegs[1].target_timerange.start, tailSegs[0].target_timerange.start + tailSegs[0].target_timerange.duration);

  // Direct jianyingDraft guard: 0-remaining-source clip at track boundary is dropped cleanly without opening a gap
  const zeroDropTl = {
    title: 'zero-drop',
    width: 912,
    height: 1920,
    rate: { fps: 30, ntsc: false },
    durationFrames: 60,
    files: [
      { id: 'f1', path: '/tmp/empty.mp4', durationFrames: 30, durationUs: 1_000_000, video: { w: 912, h: 1920, still: false }, audio: false },
      { id: 'f2', path: '/tmp/next.mp4', durationFrames: 90, durationUs: 3_000_000, video: { w: 912, h: 1920, still: false }, audio: false },
    ],
    video: [{
      name: 'Track 1',
      enabled: true,
      clips: [
        { id: 'z1', name: 'empty', fileId: 'f1', start: 0, end: 15, in: 30, out: 31, enabled: true, speed: 1.3, sourceRange: { from: 1.0, to: 1.02 } },
        { id: 'z2', name: 'next', fileId: 'f2', start: 15, end: 60, in: 0, out: 58, enabled: true, speed: 1.3, sourceRange: { from: 0, to: 1.95 } },
      ],
    }],
    audio: [],
  };
  const { info: zeroDropInfo } = jianyingDraft(zeroDropTl, { name: 'zero-drop', folder: '/tmp/d', root: '/tmp' });
  const zeroSegs = zeroDropInfo.tracks[0].segments;
  assert.equal(zeroSegs.length, 1);
  assert.equal(zeroSegs[0].target_timerange.start, 0);
  assert.equal(zeroDropInfo.config.maintrack_adsorb, true);

  // Codex r2 P1 regression: sub-1-frame video + subtitles must NOT exceed actual video/draft duration
  const sub1fWithSubsTl = planNleTimeline(
    {
      stage: { w: 912, h: 1920 },
      duration: 0.04,
      pictures: [
        { id: 'tail-only', kind: 'video', src: 'assets/tail.mp4', path: '/tmp/tail.mp4', at: 0, end: 0.04, from: 1.0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 1.02, fps: 30, hasVideo: true, hasAudio: false } },
      ],
      sounds: [],
    },
    { title: 'tail-sub-only', fps: 30, audio: 'clips', media: 'link', mediaDir: '/tmp/media', nativeSpeed: true },
  );
  const { info: sub1fSubsInfo } = jianyingDraft(sub1fWithSubsTl, {
    name: 'tail-sub-only',
    folder: '/tmp/d',
    root: '/tmp',
    cues: [{ startMs: 0, durMs: 40, text: '尾句' }],
  });
  assert.equal(sub1fSubsInfo.duration, 15384);
  for (const t of sub1fSubsInfo.tracks.filter(t => t.type === 'text')) {
    for (const seg of t.segments) {
      assert.ok(seg.target_timerange.start + seg.target_timerange.duration <= sub1fSubsInfo.duration);
    }
  }

  // Normal clip + touching sub-1-frame tail clip with subtitles: subtitles clamped cleanly inside info.duration
  const multiTailSubsTl = planNleTimeline(
    {
      stage: { w: 912, h: 1920 },
      duration: 1.04,
      pictures: [
        { id: 'lead', kind: 'video', src: 'assets/lead.mp4', path: '/tmp/lead.mp4', at: 0, end: 1.0, from: 0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 2.0, fps: 30, hasVideo: true, hasAudio: false } },
        { id: 'tail-sub1f-2', kind: 'video', src: 'assets/tail.mp4', path: '/tmp/tail.mp4', at: 1.0, end: 1.04, from: 1.0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 1.02, fps: 30, hasVideo: true, hasAudio: false } },
      ],
      sounds: [],
    },
    { title: 'multi-tail-subs', fps: 30, audio: 'clips', media: 'link', mediaDir: '/tmp/media', nativeSpeed: true },
  );
  const { info: multiTailSubsInfo } = jianyingDraft(multiTailSubsTl, {
    name: 'multi-tail-subs',
    folder: '/tmp/d',
    root: '/tmp',
    cues: [{ startMs: 0, durMs: 1200, text: '长字幕' }],
  });
  assert.equal(multiTailSubsInfo.duration, 1_015_384);
  const subTracks2 = multiTailSubsInfo.tracks.filter(t => t.type === 'text');
  assert.equal(subTracks2.length, 1);
  for (const seg of subTracks2[0].segments) {
    assert.ok(seg.target_timerange.start + seg.target_timerange.duration <= multiTailSubsInfo.duration);
  }

  // Combined 2-plan timeline with 5s gap preserves 5_000_000us gap and maintrack_adsorb=false
  const combinedTl = planNleTimeline(
    {
      stage: { w: 912, h: 1920 },
      duration: 9.0,
      pictures: [
        { id: 'p1', kind: 'video', src: 'assets/s1.mp4', path: '/tmp/s1.mp4', at: 0, end: 2.0, from: 0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 4.0, fps: 30, hasVideo: true, hasAudio: false } },
        { id: 'p2', kind: 'video', src: 'assets/s2.mp4', path: '/tmp/s2.mp4', at: 7.0, end: 9.0, from: 0, speed: 1.3, track: 0, hidden: false, facts: { w: 912, h: 1920, duration: 4.0, fps: 30, hasVideo: true, hasAudio: false } },
      ],
      sounds: [],
    },
    { title: 'combined', fps: 30, audio: 'clips', media: 'link', mediaDir: '/tmp/media', nativeSpeed: true },
  );
  const { info: combinedInfo } = jianyingDraft(combinedTl, { name: 'combined', folder: '/tmp/d', root: '/tmp' });
  assert.equal(combinedInfo.config.maintrack_adsorb, false);
  const combinedSegs = combinedInfo.tracks[0].segments;
  assert.equal(combinedSegs.length, 2);
  assert.equal(combinedSegs[1].target_timerange.start - (combinedSegs[0].target_timerange.start + combinedSegs[0].target_timerange.duration), 5_000_000);
});
