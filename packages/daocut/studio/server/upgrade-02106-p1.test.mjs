import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  ANTI_INTRUSION_LOCK_MS,
  alignCutEdgeWithLocks,
  computeCutBoundaryDiagnostics,
  computeFrameRmsDb,
  extractAudioFrameRmsDb,
  findNearestNeighborWords,
  hasHalfCountdownRisk,
  MAX_SINGLE_CUT_PACING_MS,
  refinePlanClipEdges,
} from './audio-cut-refiner.mjs';
import { verifyAcousticSpeakerConsistency } from './audio-speaker-anchor.mjs';
import {
  checkAiPricedPreflight,
  createAiPricedRequest,
  EDITOR_GRADE_VERSION,
  flexibleInput,
  hasVerifiedWhiteboardCurrentPrice,
  validateAiPricedResponse,
} from './ai-structure-priced.mjs';
import {
  computeCrossOpeningBodyOverlapLimit,
  CROSS_OPENING_MAX_BODY_OVERLAP_LONG,
  CROSS_OPENING_MAX_BODY_OVERLAP_SHORT,
  validateSiblingVariantExclusion,
} from './structure-composition.mjs';
import { AI_STRUCTURE_ORDER_VERSION, inspectAiOrderInput, validateAiStructureOrder } from './ai-structure-order.mjs';
import { jianyingDraft } from './jianying.mjs';
import {
  extractLightweightVisualTags,
  RGB_FRAME_H,
  RGB_FRAME_W,
  VLM_LABELS,
  VLM_REJECT_LABELS,
} from './lightweight-visual-tags.mjs';
import { planNleTimeline } from './nle.mjs';
import { applyPostVisualPlanGate, reconcilePlanVisualAndBackfill } from './plan-visual-gate.mjs';
import {
  analyzeSpeakers,
  computeWordLevelTrim,
  isHalfCountdownText,
  isHostConfirmedSpeech,
  isVerifiedWhiteboardOrCtaEvent,
  isVisualTagRejected,
  mergeAdjacentCleanClips,
} from './speech-granularity.mjs';
import { analyzeTextStructure, COMPLETE_SPEECH_SCHEMA, TEXT_STRUCTURE_VERSION } from './text-structure.mjs';
import { createStructurePlanInputReader } from './structure-plans.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { createLiveAnalysis, structureTranscriptHash, withSavedAnalysisSupplements, withSavedVisualPayoff } from './live-analysis.mjs';
import { updateProductAnalysis } from './product-analysis.mjs';
import {
  attachWhiteboardEventsToVisualTags,
  extractWhiteboardOcrEvents,
  findWhiteboardOcrTriggers,
  mapWhiteboardEventsToCandidates,
  synthesizeWhiteboardGapCandidates,
  WB_TRIGGER_RE,
} from './whiteboard-ocr.mjs';

const TMP_BASE = resolve(import.meta.dirname, '../../../../.tmp/p1-tests');

function execFfmpeg(args) {
  return new Promise((resolvePromise, reject) => {
    execFile('ffmpeg', args, { windowsHide: true, timeout: 15_000 }, (err) => {
      if (err) reject(err);
      else resolvePromise();
    });
  });
}

function makeSolidRgb(r, g, b) {
  const buf = Buffer.alloc(RGB_FRAME_W * RGB_FRAME_H * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
  }
  return buf;
}

function makeCand(id, cueIndex, cue, roles, extraComp = {}, tags = null, visualTag = undefined) {
  const defaultTags = roles.map((r) => ({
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
        ...extraComp,
      },
      ...(visualTag ? { visualTag } : {}),
    },
  };
}

function makeEditorInput({ cues, candidates, words, localVisualTags, postPlanVisualVerdicts, enableAcousticEdgeLock, audioRmsDb }) {
  return flexibleInput({
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'iv1' },
    engineInput: {
      sourceIdentity: 's1-ident',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 0, endMs: 180_000 },
      cues,
      cueIndices: cues.map((_, idx) => idx),
      candidates,
      ...(words ? { words } : {}),
      ...(localVisualTags ? { localVisualTags } : {}),
      ...(postPlanVisualVerdicts ? { postPlanVisualVerdicts } : {}),
      ...(enableAcousticEdgeLock !== undefined ? { enableAcousticEdgeLock } : {}),
      ...(audioRmsDb ? { audioRmsDb } : {}),
    },
  }, EDITOR_GRADE_VERSION);
}

test('0.2.106 P1-A: acoustic valley alignment, >=20ms anti-intrusion lock, half-countdown detection, and <=8s clip merge cap', async (t) => {
  // 1) Synthetic 16kHz PCM with loud prevWord [0..1000ms], silence valley [1020..1080ms], cut speech [1080..4500ms], loud nextWord [4540..5000ms]
  const sampleRate = 16000;
  const totalSec = 5.5;
  const pcm = new Int16Array(Math.floor(sampleRate * totalSec));
  const fillTone = (startMs, endMs, amp) => {
    const i0 = Math.floor((startMs / 1000) * sampleRate);
    const i1 = Math.min(pcm.length, Math.floor((endMs / 1000) * sampleRate));
    for (let i = i0; i < i1; i++) {
      pcm[i] = Math.round(amp * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
    }
  };
  fillTone(0, 1000, 14000);
  fillTone(1080, 4500, 12000);
  fillTone(4540, 5000, 14000);

  const rmsDb = computeFrameRmsDb(pcm, sampleRate, 10);
  assert.ok(rmsDb.length >= 500);
  const words = [
    { text: '前', startMs: 500, endMs: 800 },
    { text: '词', startMs: 800, endMs: 1000 },
    { text: '本', startMs: 1080, endMs: 1400 },
    { text: '句', startMs: 4100, endMs: 4500 },
    { text: '下', startMs: 4540, endMs: 4800 },
  ];

  // Tight continuous-speech gap (40ms to nextWord) + comfortable head gap (80ms from prevWord)
  const diag = computeCutBoundaryDiagnostics(
    { startMs: 1080, endMs: 4500, text: '这件羊毛衣版型正，' },
    { words, rmsDb },
  );
  assert.equal(diag.prevWordGapMs, 80);
  assert.equal(diag.nextWordGapMs, 40);
  assert.equal(diag.continuousSpeechTail, true);
  assert.ok(diag.tailAudioEnergyDb !== null && diag.tailAudioEnergyDb > -24);
  assert.equal(diag.danglingTailRisk, true);

  const aligned = alignCutEdgeWithLocks(
    { startMs: 1080, endMs: 4500, text: '这件羊毛衣版型正' },
    { words, rmsDb },
  );
  // Head can step back into [1000+20 .. 1080-50] = [1020..1030], NEVER < 1020 (20ms prevWord lock)
  assert.ok(aligned.startMs >= 1000 + ANTI_INTRUSION_LOCK_MS, `startMs=${aligned.startMs} violated >=20ms prev lock`);
  assert.ok(aligned.startMs <= 1080, 'head should not trim forward into cut speech');
  // Tail can step into [4500 .. 4540-20] = [4500..4520], NEVER > 4520 (20ms nextWord lock)
  assert.ok(aligned.endMs <= 4540 - ANTI_INTRUSION_LOCK_MS, `endMs=${aligned.endMs} violated <=nextWord-20ms lock`);

  // When gap is already < 20ms (10ms), lock preserves boundary strictly without eating cut's own words
  const tightWords = [
    { text: '前', startMs: 900, endMs: 1070 },
    { text: '这', startMs: 1080, endMs: 1500 },
    { text: '完', startMs: 4100, endMs: 4500 },
    { text: '走', startMs: 4510, endMs: 4800 },
  ];
  const locked = alignCutEdgeWithLocks({ startMs: 1080, endMs: 4500 }, { words: tightWords, rmsDb });
  assert.equal(locked.startMs, 1080);
  assert.equal(locked.endMs, 4500);
  assert.equal(locked.lockedByPrevWord, true);
  assert.equal(locked.lockedByNextWord, true);

  // Edge-only: refinePlanClipEdges preserves exact clip count (never splits one clip into sub-clips)
  const refined = refinePlanClipEdges([{ sourceId: 's1', startMs: 1080, endMs: 4500, text: 'test' }], { words, rmsDb });
  assert.equal(refined.length, 1);

  // 2) Half-countdown detection vs complete countdowns / numeric prices
  assert.equal(isHalfCountdownText('准备好了直接三走！'), true);
  assert.equal(isHalfCountdownText('给大家倒数三'), true);
  assert.equal(isHalfCountdownText('准备三、', '二、一，上链接！'), true);
  assert.equal(isHalfCountdownText('三、二、一，上链接！'), false);
  assert.equal(isHalfCountdownText('今天只要399三件带回家。'), false);
  assert.equal(hasHalfCountdownRisk('准备三，', 3000, [{ startMs: 3200, endMs: 4000, text: '二、一，上链接！' }]), true);

  // 3) Real FFmpeg synthetic MP4 -> extractAudioFrameRmsDb + fail-open on missing file
  await mkdir(TMP_BASE, { recursive: true });
  const workDir = await mkdtemp(join(TMP_BASE, 'ffmpeg-rms-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const mp4Path = join(workDir, 'tone.mp4');
  await execFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:a', 'aac',
    mp4Path,
  ]);
  const extracted = await extractAudioFrameRmsDb(mp4Path);
  assert.ok(extracted && extracted.rmsDb.length >= 180, 'should extract ~200 10ms RMS frames from real MP4');
  assert.equal(await extractAudioFrameRmsDb(join(workDir, 'nonexistent.mp4')), null);

  // 4) Single-cut <=8000ms cap during mergeAdjacentCleanClips (while preserving visualPayoffExtended)
  const merged = mergeAdjacentCleanClips(
    [
      { candidateId: 'c1', sourceId: 's1', startMs: 0, endMs: 4500, text: '第一段卖点。', roles: ['core'], tags: [], coreIds: ['k1'] },
      { candidateId: 'c2', sourceId: 's1', startMs: 4600, endMs: 9200, text: '第二段卖点。', roles: ['core'], tags: [], coreIds: ['k2'] },
    ],
    {
      words: [
        { text: '点', startMs: 4100, endMs: 4500 },
        { text: '第', startMs: 4600, endMs: 4900 },
      ],
      maxClipDurationMs: MAX_SINGLE_CUT_PACING_MS,
    },
  );
  assert.equal(merged.length, 2, 'must not merge 4.5s + 4.6s (>8s) into a single >8s cut');

  // 5) Half-countdown candidate blocked by inspectAiOrderInput / validateAiStructureOrder under editorGradeRules
  const cuesHalf = [
    { startMs: 0, endMs: 3800, text: '这件羊毛衫不起球、不缩水，上身贼好看！' },
    { startMs: 4200, endMs: 9000, text: '高支美丽奴精纺工艺，贴身穿一点不扎人。' },
    { startMs: 9500, endMs: 11000, text: '来拼手速三走！' },
    { startMs: 11200, endMs: 13500, text: '二、一，直接拍39块9！' },
  ];
  const halfInput = {
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'iv1' },
    engineInput: {
      sourceIdentity: 's1-id',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 0, endMs: 180_000 },
      cues: cuesHalf,
      cueIndices: [0, 1, 2, 3],
      editorGradeRules: true,
      flexibleClosing: true,
      candidates: [
        makeCand('h0', 0, cuesHalf[0], ['hook', 'core'], { opening: { group: '材质', followup: '细讲' }, openingPolicy: 'curated-openings-v1' }),
        makeCand('h1', 1, cuesHalf[1], ['core']),
        makeCand('h2', 2, cuesHalf[2], ['purchase']),
        makeCand('h3', 3, cuesHalf[3], ['price'], { price: { kind: 'current', evidence: [3] } }),
      ],
    },
  };
  const inspectedHalf = inspectAiOrderInput(halfInput.engineInput);
  assert.ok(inspectedHalf.issues.some((i) => i.code === 'AI_ORDER_DANGLING_CLAUSE' && i.candidateId === 'h2'));
  const halfOrder = validateAiStructureOrder(halfInput, {
    schema: AI_STRUCTURE_ORDER_VERSION,
    plans: [['h0', 'h1', 'h3', 'h2']],
  });
  assert.equal(halfOrder.plans.length, 0);
  assert.ok(halfOrder.issues.some((i) => i.code === 'AI_ORDER_UNIT' && i.candidateId === 'h2'));

  // 6) Raw overlong single cut (>8000ms, e.g. 8001ms & 11000ms) is strictly rejected UNCONDITIONALLY by default
  //    under editorGradeRules even with NO words, NO postPlanVisualVerdicts, NO audioRmsDb, and NO enableAcousticEdgeLock,
  //    while visualPayoffExtended allows up to 12000ms and rejects >12000ms (e.g. 12500ms).
  const overlongCues = [
    { startMs: 0, endMs: 5000, text: '这件羊毛衫不起球、不缩水，上身贼好看！' },
    { startMs: 5500, endMs: 13501, text: '八秒零零一长句测试，高支美丽奴精纺工艺整段讲得比较长不拆直接切入成片。' },
    { startMs: 14000, endMs: 25000, text: '十一秒长句测试，高支美丽奴精纺工艺搭配羊绒质感洗完也不变形。' },
    { startMs: 26000, endMs: 35000, text: '九秒动作延展核心卖点，给你拉近看弹性细节非常棒。' },
    { startMs: 36000, endMs: 48500, text: '十二秒半动作延展也超限测试，整段演示实在太长超过了十二秒上界。' },
    { startMs: 49000, endMs: 56000, text: '水洗不变形，立体肩线显瘦又保暖。' },
    { startMs: 57000, endMs: 64000, text: '全包边走线，穿三五年都跟新的一样。' },
    { startMs: 65000, endMs: 72000, text: '现在直接39块9一件带走！' },
    { startMs: 73000, endMs: 79500, text: '手慢无尺码，一号链接赶紧拍！' },
  ];
  const overlongInput = {
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'iv1' },
    engineInput: {
      sourceIdentity: 's1-long',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 0, endMs: 180_000 },
      cues: overlongCues,
      cueIndices: overlongCues.map((_, i) => i),
      editorGradeRules: true,
      flexibleClosing: true,
      candidates: [
        makeCand('l0', 0, overlongCues[0], ['hook', 'core'], { opening: { group: '材质', followup: '细讲' }, openingPolicy: 'curated-openings-v1' }),
        makeCand('l1', 1, overlongCues[1], ['core']),
        makeCand('l2', 2, overlongCues[2], ['core']),
        makeCand('l3-ext9', 3, overlongCues[3], ['core'], {}, null, { vlmLabel: 'closeup_showcase', visualReject: false, visualPayoffExtended: true }),
        makeCand('l4-ext125', 4, overlongCues[4], ['core'], {}, null, { vlmLabel: 'closeup_showcase', visualReject: false, visualPayoffExtended: true }),
        makeCand('l5-core', 5, overlongCues[5], ['core']),
        makeCand('l6-core', 6, overlongCues[6], ['core']),
        makeCand('l7-price', 7, overlongCues[7], ['price'], { price: { kind: 'current', evidence: [7] } }),
        makeCand('l8-buy', 8, overlongCues[8], ['purchase']),
      ],
    },
  };
  const inspectedLong = inspectAiOrderInput(overlongInput.engineInput);
  assert.ok(inspectedLong.issues.some((i) => i.code === 'AI_SINGLE_CUT_TOO_LONG' && i.candidateId === 'l1'));
  assert.ok(inspectedLong.issues.some((i) => i.code === 'AI_SINGLE_CUT_TOO_LONG' && i.candidateId === 'l2'));
  assert.equal(inspectedLong.issues.some((i) => i.candidateId === 'l3-ext9'), false, '9s visualPayoffExtended <= 12s must be allowed');
  assert.ok(inspectedLong.issues.some((i) => i.code === 'AI_SINGLE_CUT_TOO_LONG' && i.candidateId === 'l4-ext125'), '12.5s > 12s cap must still reject');
  const rejectedLongOrder = validateAiStructureOrder(overlongInput, {
    schema: AI_STRUCTURE_ORDER_VERSION,
    plans: [['l0', 'l1', 'l5-core', 'l6-core', 'l7-price', 'l8-buy']],
  });
  assert.equal(rejectedLongOrder.plans.length, 0);
  assert.ok(rejectedLongOrder.issues.some((i) => i.code === 'AI_ORDER_UNIT' && i.candidateId === 'l1'));

  // End-to-end validateAiPricedResponse with NO words, NO postPlanVisualVerdicts, NO audioRmsDb, NO enableAcousticEdgeLock:
  const pricedLongFx = makeEditorInput({ cues: overlongCues, candidates: overlongInput.engineInput.candidates });
  const pricedLongPrices = [{ id: 'l7-price', kind: 'current', evidence: [7] }];
  const pricedRejected8001 = validateAiPricedResponse(pricedLongFx, {
    schema: EDITOR_GRADE_VERSION,
    prices: pricedLongPrices,
    plans: [['l0', 'l1', 'l5-core', 'l6-core', 'l7-price', 'l8-buy']],
  });
  assert.equal(pricedRejected8001.plans.length, 0, '8001ms cut must be rejected unconditionally in validateAiPricedResponse');
  const pricedAllowedExt9 = validateAiPricedResponse(pricedLongFx, {
    schema: EDITOR_GRADE_VERSION,
    prices: pricedLongPrices,
    plans: [['l0', 'l3-ext9', 'l5-core', 'l6-core', 'l7-price', 'l8-buy']],
  });
  assert.equal(pricedAllowedExt9.plans.length, 1, `9s visualPayoffExtended <= 12s should pass: ${JSON.stringify(pricedAllowedExt9.issues)}`);
});

test('0.2.106 P1-B: on-demand whiteboard OCR, 0-call Kailas skip, 321 visual exemption, and explicit price admission without tease promotion', async (t) => {
  await mkdir(TMP_BASE, { recursive: true });
  const workDir = await mkdtemp(join(TMP_BASE, 'wb-ocr-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  await mkdir(join(workDir, 'assets'), { recursive: true });
  await writeFile(join(workDir, 'assets', 'wb.mp4'), 'synthetic-video');

  // 1) Pure storytelling lecture (Kailas-like): zero triggers -> 0 VLM calls
  const storyCues = [
    { startMs: 0, endMs: 4000, text: '这件羽绒服是九零白鹅绒填充，穿上去特别轻。' },
    { startMs: 4200, endMs: 8500, text: '防风面料做过防泼水处理，下小雨也不用担心。' },
  ];
  assert.deepEqual(findWhiteboardOcrTriggers(storyCues), []);
  let vlmCalls = 0;
  const skippedRes = await extractWhiteboardOcrEvents(
    workDir,
    { id: 's-story', assetPath: 'assets/wb.mp4', durationMs: 20_000 },
    [],
    {
      cues: storyCues,
      visionClient: async () => {
        vlmCalls += 1;
        return { results: [] };
      },
    },
  );
  assert.equal(skippedRes.status, 'skipped_no_triggers');
  assert.equal(vlmCalls, 0);

  // 2) Whiteboard + 321 countdown + tease triggers -> contact sheet OCR + cache hit
  const wbCues = [
    { startMs: 1000, endMs: 4500, text: '看黑板，今天就是这个价，直接拍就行。' },
    { startMs: 12000, endMs: 14500, text: '3、2、1，上链接！' },
    { startMs: 22000, endMs: 25000, text: '先举牌给你瞄一眼，等会看看卖不卖。' },
  ];
  const wbCands = [
    makeCand('wb-price', 0, wbCues[0], ['price'], { price: { kind: 'reference', evidence: [0] } }),
    makeCand('wb-cta', 1, wbCues[1], ['purchase'], { speakerRole: 'offscreen_assistant', status: 'pending' }),
    makeCand('wb-tease', 2, wbCues[2], ['offer']),
  ];

  const solid = makeSolidRgb(120, 120, 120);
  const ocrRes = await extractWhiteboardOcrEvents(
    workDir,
    { id: 's-wb', assetPath: 'assets/wb.mp4', durationMs: 40_000 },
    wbCands,
    {
      cues: wbCues,
      extractRgb: async () => solid,
      encodeCollage: async () => Buffer.from('jpeg-bytes'),
      visionClient: async () => {
        vlmCalls += 1;
        return {
          results: [
            { row: 1, hasWhiteboard: true, whiteboardText: '特价 399', whiteboardPrice: 399, actionType: 'explicit_whiteboard_price', usableAsPriceOrCtaClip: true, visualNote: '白板明确写出399' },
            { row: 2, hasWhiteboard: false, whiteboardText: '', whiteboardPrice: null, actionType: 'countdown_cta', usableAsPriceOrCtaClip: true, visualNote: '主播正脸手势321上链接' },
            // Adversarially supply a number on a tease_whiteboard_offscreen row; normalizer must strip price to null!
            { row: 3, hasWhiteboard: true, whiteboardText: '背面牌子', whiteboardPrice: 999, actionType: 'tease_whiteboard_offscreen', usableAsPriceOrCtaClip: true, visualNote: '牌子遮挡引流' },
          ],
        };
      },
    },
  );
  assert.equal(ocrRes.status, 'complete');
  assert.equal(vlmCalls, 1);
  assert.equal(ocrRes.byCandidateId['wb-price'].whiteboardPrice, 399);
  assert.equal(ocrRes.byCandidateId['wb-cta'].actionType, 'countdown_cta');
  assert.equal(ocrRes.byCandidateId['wb-tease'].whiteboardPrice, null, 'tease_whiteboard_offscreen must null out whiteboardPrice');
  assert.equal(ocrRes.byCandidateId['wb-tease'].teaseOnly, true);

  // Second call hits disk cache with 0 additional VLM calls
  const cachedOcr = await extractWhiteboardOcrEvents(
    workDir,
    { id: 's-wb', assetPath: 'assets/wb.mp4', durationMs: 40_000 },
    wbCands,
    {
      cues: wbCues,
      extractRgb: async () => { throw new Error('should read cache'); },
      encodeCollage: async () => { throw new Error('should read cache'); },
      visionClient: async () => { throw new Error('should not call VLM on cache hit'); },
    },
  );
  assert.equal(cachedOcr.status, 'complete');
  assert.equal(cachedOcr.byCandidateId['wb-price'].whiteboardPrice, 399);

  // 3) Attach events to visual tags without lifting an existing visualReject
  const mergedTags = attachWhiteboardEventsToVisualTags(
    {
      'wb-price': { vlmLabel: 'closeup_showcase', visualReject: false },
      'wb-cta': { vlmLabel: 'host_up_facing', visualReject: false },
      'wb-tease': { vlmLabel: 'empty_shot', visualReject: true },
    },
    ocrRes,
  );
  assert.equal(isVerifiedWhiteboardOrCtaEvent(mergedTags['wb-cta']), true);
  assert.equal(isVerifiedWhiteboardOrCtaEvent(mergedTags['wb-tease']), false, 'visualReject must still beat whiteboard OCR');
  // P1 hardening: tease_whiteboard_offscreen even with non-rejected visual (host_up_facing) & offscreen_assistant MUST stay blocked!
  const teaseNonRejectVt = {
    vlmLabel: 'host_up_facing',
    visualReject: false,
    whiteboardEvent: { ...ocrRes.byCandidateId['wb-tease'], usableAsPriceOrCtaClip: true, teaseOnly: true },
  };
  assert.equal(isVerifiedWhiteboardOrCtaEvent(teaseNonRejectVt), false, 'tease_whiteboard_offscreen cannot qualify as verified CTA');
  const teaseAssistantCand = makeCand('wb-tease-off', 2, wbCues[2], ['purchase'], { speakerRole: 'offscreen_assistant', status: 'pending' });
  assert.equal(isHostConfirmedSpeech(teaseAssistantCand, teaseAssistantCand.details.composition, teaseNonRejectVt), false, 'tease_whiteboard_offscreen must NEVER rescue offscreen_assistant');

  // P2 hardening: whiteboard event binds exclusively to the best overlapping candidate without leaking onto adjacent unrelated lines within 1s
  const tightAdjacent = [
    { id: 'adj-a', startMs: 1000, endMs: 4200 },
    { id: 'adj-b', startMs: 4700, endMs: 8000 },
  ];
  const exclusiveMap = mapWhiteboardEventsToCandidates(tightAdjacent, [ocrRes.events[0]]);
  assert.ok(exclusiveMap['adj-a']);
  assert.equal(exclusiveMap['adj-b'], undefined, 'neighbor candidate within 1s must not steal explicit_whiteboard_price');

  assert.equal(isHostConfirmedSpeech(wbCands[1], wbCands[1].details.composition, mergedTags['wb-cta']), true, '321 countdown backed by visual event rescues offscreen_assistant tag');
  assert.equal(isHostConfirmedSpeech(wbCands[1], wbCands[1].details.composition, { ...mergedTags['wb-cta'], vlmLabel: 'empty_shot', visualReject: true }), false);

  // 4) Preflight & validateAiPricedResponse admit explicit_whiteboard_price (399), never tease_whiteboard_offscreen
  assert.equal(hasVerifiedWhiteboardCurrentPrice(wbCands[0], mergedTags['wb-price']), true);
  assert.equal(hasVerifiedWhiteboardCurrentPrice(wbCands[2], { vlmLabel: 'host_up_facing', visualReject: false, whiteboardEvent: ocrRes.byCandidateId['wb-tease'] }), false);

  const cuesAll = [
    { startMs: 0, endMs: 4000, text: '高密防水棉服穿十年都不变形！' },
    { startMs: 4500, endMs: 11000, text: '里面是三百克保暖内胆，大风天直接扛住。' },
    { startMs: 12000, endMs: 16000, text: '看黑板，今天就是这个价，直接拍就行。' },
    { startMs: 16500, endMs: 19500, text: '3、2、1，上链接！' },
  ];
  const fullCands = [
    makeCand('p-hook', 0, cuesAll[0], ['hook', 'core'], { opening: { group: '耐用', followup: '细节' }, openingPolicy: 'curated-openings-v1' }, null, { vlmLabel: 'host_up_facing', visualReject: false }),
    makeCand('p-core', 1, cuesAll[1], ['core'], { coreTier: 'primary' }, null, { vlmLabel: 'closeup_showcase', visualReject: false }),
    makeCand('p-wb', 2, cuesAll[2], ['price'], { price: { kind: 'reference', evidence: [2] } }, null, {
      vlmLabel: 'closeup_showcase',
      visualReject: false,
      whiteboardEvent: ocrRes.byCandidateId['wb-price'],
    }),
    makeCand('p-cta', 3, cuesAll[3], ['purchase'], { speakerRole: 'offscreen_assistant', status: 'pending' }, null, {
      vlmLabel: 'host_up_facing',
      visualReject: false,
      whiteboardEvent: ocrRes.byCandidateId['wb-cta'],
    }),
  ];
  const pricedFx = makeEditorInput({ cues: cuesAll, candidates: fullCands });
  assert.equal(checkAiPricedPreflight(pricedFx.engineInput).satisfiable, true);
  const pricedRes = validateAiPricedResponse(pricedFx, {
    schema: EDITOR_GRADE_VERSION,
    prices: [{ id: 'p-wb', kind: 'current', evidence: [2] }],
    plans: [['p-hook', 'p-core', 'p-wb', 'p-cta']],
  });
  assert.equal(pricedRes.plans.length, 1, JSON.stringify(pricedRes.issues));
  assert.equal(pricedRes.plans[0].clips.at(-1).roles.includes('purchase'), true);
});

test('0.2.106 P1-C: ASR diarization degradation, empty_shot hard reject, post-visual backfill >=28s & 20-40s short floor', async (t) => {
  // 1) Diarization degradation detection (98.4% single speaker bucket like 12.2 audio-1)
  const degradedCues = [];
  for (let i = 0; i < 40; i++) {
    degradedCues.push({ startMs: i * 4000, endMs: i * 4000 + 3800, speaker: i === 2 ? '2' : '1', text: '讲解句子' });
  }
  const degradedStats = analyzeSpeakers(degradedCues);
  assert.equal(degradedStats.diarizationDegraded, true);
  assert.deepEqual(degradedStats.degradedBuckets, ['0']);

  const balancedCues = [];
  for (let i = 0; i < 40; i++) {
    balancedCues.push({ startMs: i * 4000, endMs: i * 4000 + 3800, speaker: i % 3 === 0 ? '2' : '1', text: '讲解句子' });
  }
  assert.equal(analyzeSpeakers(balancedCues).diarizationDegraded, false);

  // Acoustic check catches off-mic/vocal shift on degraded bucket
  const profiles = degradedCues.map((_, idx) => (idx === 5
    ? { rmsDb: -22, f0Hz: 115, centroidHz: 900, highFreqRatio: 0.08, voicedFrames: 8 }
    : { rmsDb: -12, f0Hz: 210, centroidHz: 1850, highFreqRatio: 0.28, voicedFrames: 12 }));
  const acousticRes = verifyAcousticSpeakerConsistency(degradedCues, profiles, degradedStats);
  assert.ok(acousticRes.mismatchIndices.includes(5));
  assert.equal(acousticRes.cues[5].diarizationDegradedCue, true);

  // 2) VLM empty_shot classification & hard reject
  assert.ok(VLM_LABELS.includes('empty_shot'));
  assert.ok(VLM_REJECT_LABELS.has('empty_shot'));
  assert.equal(isVisualTagRejected({ vlmLabel: 'empty_shot', visualReject: false }), true);

  await mkdir(TMP_BASE, { recursive: true });
  const visDir = await mkdtemp(join(TMP_BASE, 'empty-shot-'));
  t.after(() => rm(visDir, { recursive: true, force: true }));
  await mkdir(join(visDir, 'assets'), { recursive: true });
  await writeFile(join(visDir, 'assets', 'v.mp4'), 'synthetic-video');
  const vCands = [
    { id: 'c-ok', startMs: 0, endMs: 3000, text: '主讲抬头' },
    { id: 'c-empty', startMs: 4000, endMs: 7000, text: '场外无人空沙发' },
  ];
  const solid = makeSolidRgb(135, 115, 105);
  const vRes = await extractLightweightVisualTags(visDir, { id: 'sv-empty', assetPath: 'assets/v.mp4', durationMs: 20_000 }, vCands, {
    extractRgbFrame: async () => solid,
    encodeCollage: async () => Buffer.from('jpeg-bytes'),
    visionClient: async () => ({
      results: [
        { row: 1, label: 'host_up_facing', reason: '主讲出镜' },
        { row: 2, label: 'empty_shot', reason: '中帧为空沙发背景无人' },
      ],
    }),
  });
  assert.equal(vRes.tags['c-ok'].visualReject, false);
  assert.equal(vRes.tags['c-empty'].vlmLabel, 'empty_shot');
  assert.equal(vRes.tags['c-empty'].visualReject, true);

  // 3) Post-visual gate + backfill + 20-40s short floor (all single cuts strictly <= 8000ms)
  const gateCues = [
    { startMs: 0, endMs: 5500, text: '纯牛皮小白鞋今天直接给姐妹们福利价！' },                  // 5.5s hook
    { startMs: 6000, endMs: 13500, text: '助播空镜：待会我帮你拿个样板过来。' },                // 7.5s middle clip (empty_shot rejected)
    { startMs: 14000, endMs: 21800, text: '整张头层小牛皮鞋面搭配乳胶回弹鞋垫。' },         // 7.8s primary core
    { startMs: 22200, endMs: 25400, text: '内里采用透气猪皮吸汗不闷脚。' },                   // 3.2s secondary core
    { startMs: 26000, endMs: 33000, text: '它的橡胶防滑大底抓地特别稳雨天也不打滑。' },       // 7.0s unused clean backfill core
    { startMs: 34000, endMs: 41000, text: '尺码正码正拍今天只卖129块钱。' },                 // 7.0s price
    { startMs: 42000, endMs: 48000, text: '手慢无现在就去一号链接直接抢！' },               // 6.0s purchase
  ];
  const gateCands = [
    makeCand('g0', 0, gateCues[0], ['hook', 'intro']),
    makeCand('g1', 1, gateCues[1], ['core'], { coreTier: 'secondary' }),
    makeCand('g2', 2, gateCues[2], ['core'], { coreTier: 'primary' }),
    makeCand('g2b', 3, gateCues[3], ['core'], { coreTier: 'secondary' }),
    makeCand('g3', 4, gateCues[4], ['core'], { coreTier: 'secondary' }),
    makeCand('g4', 5, gateCues[5], ['price'], { price: { kind: 'current', evidence: [5] } }),
    makeCand('g5', 6, gateCues[6], ['purchase']),
  ];
  const byId = new Map(gateCands.map((c) => [c.id, c]));
  const reviews = new Map(gateCands.map((c) => [c.id, { candidateId: c.id, review: c.details.composition }]));
  const eligibleItems = gateCands.map((c) => ({ candidateId: c.id, startMs: c.startMs, endMs: c.endMs, text: c.text, review: c.details.composition }));
  const priceDecisions = new Map([['g4', { id: 'g4', kind: 'current', evidence: [5] }]]);

  const mkPlan = (id, ids) => {
    const clips = ids.map((cid) => {
      const c = byId.get(cid);
      return { candidateId: cid, candidateIds: [cid], sourceId: c.sourceId, productId: c.productId, intervalId: c.intervalId, startMs: c.startMs, endMs: c.endMs, text: c.text, roles: c.details.composition.roles, tags: c.tags, coreIds: [cid], assetPath: 'assets/live.mp4' };
    });
    const src = clips.reduce((s, c) => s + (c.endMs - c.startMs), 0);
    return { id, clips, sourceDurationMs: src, durationMs: src / 1.3, speed: 1.3 };
  };

  // (a) Middle clip g1 rejected -> remaining 5.5+7.8+3.2+7+6 = 29.5s (22.7s@1.3x < 28s) -> auto-backfills g3 -> 36.5s (28.1s@1.3x >= 28s) standard
  const backfilled = applyPostVisualPlanGate([mkPlan('plan-a', ['g0', 'g1', 'g2', 'g2b', 'g4', 'g5'])], {
    visualTags: { g0: { vlmLabel: 'host_up_facing', visualReject: false }, g1: { vlmLabel: 'empty_shot', visualReject: true }, g3: { vlmLabel: 'closeup_showcase', visualReject: false } },
    eligibleItems,
    candidatesById: byId,
    priceDecisions,
    reviews,
    requireCurrentPrice: true,
  });
  assert.equal(backfilled.plans.length, 1);
  assert.equal(backfilled.stats.repaired, 1);
  assert.ok(backfilled.plans[0].clips.some((c) => c.candidateId === 'g3'), 'must auto-backfill unused clean g3');
  assert.equal(backfilled.plans[0].durationVariant, 'standard');
  assert.ok(backfilled.plans[0].durationMs >= 28_000);
  assert.ok(backfilled.plans[0].clips.every((c) => (c.endMs - c.startMs) <= MAX_SINGLE_CUT_PACING_MS));

  // (b) Hook rejected -> immediate drop
  const hookDropped = reconcilePlanVisualAndBackfill(mkPlan('plan-hook', ['g0', 'g2', 'g2b', 'g4', 'g5']), {
    visualTags: { g0: { vlmLabel: 'empty_shot', visualReject: true } },
    eligibleItems,
    candidatesById: byId,
    priceDecisions,
    reviews,
    requireCurrentPrice: true,
  });
  assert.equal(hookDropped.ok, false);
  assert.equal(hookDropped.code, 'AI_VISUAL_HOOK_REJECTED');

  // (c) Sole current price rejected -> immediate drop
  const priceDropped = reconcilePlanVisualAndBackfill(mkPlan('plan-price', ['g0', 'g2', 'g2b', 'g4', 'g5']), {
    visualTags: { g4: { vlmLabel: 'non_host_or_offscreen', visualReject: true } },
    eligibleItems,
    candidatesById: byId,
    priceDecisions,
    reviews,
    requireCurrentPrice: true,
  });
  assert.equal(priceDropped.ok, false);
  assert.equal(priceDropped.code, 'AI_VISUAL_PRICE_REJECTED');

  // (d) Middle clip rejected leaving 22.7s@1.3x with NO backfill available -> keep as short (20-28s complete logic floor)
  const shortKept = reconcilePlanVisualAndBackfill(mkPlan('plan-short', ['g0', 'g1', 'g2', 'g2b', 'g4', 'g5']), {
    visualTags: { g1: { vlmLabel: 'empty_shot', visualReject: true }, g3: { vlmLabel: 'empty_shot', visualReject: true } },
    eligibleItems,
    candidatesById: byId,
    priceDecisions,
    reviews,
    requireCurrentPrice: true,
  });
  assert.equal(shortKept.ok, true);
  assert.equal(shortKept.plan.durationVariant, 'short');
  assert.equal(shortKept.plan.visualBackfillShort, true);
  assert.ok(shortKept.plan.durationMs >= 20_000 && shortKept.plan.durationMs < 28_000);

  // (e) Middle clip rejected leaving <20s (14.2s@1.3x) -> drop
  const tooShortDropped = reconcilePlanVisualAndBackfill(mkPlan('plan-tiny', ['g0', 'g1', 'g4', 'g5']), {
    visualTags: { g1: { vlmLabel: 'empty_shot', visualReject: true }, g2: { vlmLabel: 'head_down_reject', visualReject: true }, g2b: { vlmLabel: 'empty_shot', visualReject: true }, g3: { vlmLabel: 'empty_shot', visualReject: true } },
    eligibleItems,
    candidatesById: byId,
    priceDecisions,
    reviews,
    requireCurrentPrice: true,
  });
  assert.equal(tooShortDropped.ok, false);
  assert.equal(tooShortDropped.code, 'AI_VISUAL_BACKFILL_SHORT_DROP');

  // (f) Plan containing an existing >8s single cut (9s) in final clips is strictly rejected (unless visualPayoffExtended <= 12s)
  const overlongClip = {
    candidateId: 'over-9s', candidateIds: ['over-9s'], sourceId: 's1', productId: 'p1', intervalId: 'iv1',
    startMs: 50_000, endMs: 59_000, text: '超长单刀九秒测试。', roles: ['core'], tags: ['卖点'], coreIds: ['over-9s'],
  };
  const overlongPlan = {
    id: 'plan-over-9s',
    clips: [...mkPlan('base', ['g0', 'g2', 'g4', 'g5']).clips.slice(0, 1), overlongClip, ...mkPlan('base', ['g0', 'g2', 'g4', 'g5']).clips.slice(2)],
    sourceDurationMs: 27_500,
    durationMs: 27_500 / 1.3,
    speed: 1.3,
  };
  const rejectedOverlong = reconcilePlanVisualAndBackfill(overlongPlan, { eligibleItems, candidatesById: byId, priceDecisions, reviews });
  assert.equal(rejectedOverlong.ok, false);
  assert.equal(rejectedOverlong.code, 'AI_SINGLE_CUT_TOO_LONG');

  const extendedOverlongPlan = {
    ...overlongPlan,
    id: 'plan-ext-9s',
    clips: overlongPlan.clips.map((c) => (c.candidateId === 'over-9s' ? { ...c, visualPayoffExtended: true } : c)),
  };
  assert.equal(reconcilePlanVisualAndBackfill(extendedOverlongPlan, { eligibleItems, candidatesById: byId, priceDecisions, reviews }).ok, true);
});

test('0.2.106 P1 Regression: edge-locked & backfilled plan exports clean 0.2.105-compatible Jianying draft_content', () => {
  const cues = [
    { startMs: 1080, endMs: 4500, text: '看这双纯牛皮小白鞋，今天福利价！' },
    { startMs: 6000, endMs: 12000, text: '整张头层小牛皮踩下去像踩云朵。' },
  ];
  const words = [
    { text: '前', startMs: 900, endMs: 1000 },
    { text: '看', startMs: 1080, endMs: 1300 },
    { text: '鞋', startMs: 4100, endMs: 4500 },
    { text: '别', startMs: 4580, endMs: 4900 },
  ];
  const alignedClips = refinePlanClipEdges([
    { candidateId: 'j1', sourceId: 's1', assetPath: '/p/live.mp4', startMs: cues[0].startMs, endMs: cues[0].endMs, text: cues[0].text },
    { candidateId: 'j2', sourceId: 's1', assetPath: '/p/live.mp4', startMs: cues[1].startMs, endMs: cues[1].endMs, text: cues[1].text },
  ], { words });
  assert.equal(alignedClips.length, 2);

  const speed = 1.3;
  const facts = { w: 1080, h: 1920, duration: 20, hasVideo: true, hasAudio: true, channels: 2, sampleRate: 48000 };
  let timelineCursor = 0;
  const pictures = alignedClips.map((c, idx) => {
    const srcDurSec = (c.endMs - c.startMs) / 1000;
    const outDurSec = srcDurSec / speed;
    const at = timelineCursor;
    timelineCursor += outDurSec;
    return {
      id: c.candidateId,
      kind: 'video',
      src: 'live.mp4',
      path: c.assetPath,
      at,
      end: timelineCursor,
      from: c.startMs / 1000,
      speed,
      track: 0,
      hidden: false,
      facts,
      index: idx,
    };
  });
  const sounds = alignedClips.map((c, idx) => {
    const p = pictures[idx];
    return {
      id: c.candidateId,
      src: 'live.mp4',
      path: c.assetPath,
      at: p.at,
      from: p.from,
      to: c.endMs / 1000,
      speed,
      volume: 1,
      enabled: true,
      role: 'footage',
      picture: c.candidateId,
      facts,
    };
  });
  const nle = planNleTimeline({ stage: { w: 1080, h: 1920 }, duration: timelineCursor, pictures, sounds }, { title: 'P1Draft', fps: 30, audio: 'clips', media: 'copy', nativeSpeed: true, mediaDir: '/drafts/P1Draft/media' });
  const { info, meta } = jianyingDraft(nle, { name: 'P1Draft', folder: '/drafts/P1Draft', root: '/drafts', now: 1_700_000_000_000 });
  assert.ok(info.tracks.length >= 1);
  assert.equal(info.tracks[0].type, 'video');
  assert.equal(info.tracks[0].segments.length, 2);
  assert.equal(info.tracks[0].segments[0].speed, 1.3);
  assert.equal(meta.draft_name, 'P1Draft');
  for (const seg of info.tracks[0].segments) {
    assert.equal(seg.acousticEdgeAligned, undefined, 'custom metadata must never leak into Jianying segments');
    assert.ok(seg.source_timerange.duration > 0);
  }
});

test('0.2.106 post-E2E fixes: verb-particle filler guard, dynamic overlap & 20s target, scoped acoustic RMS offset, expanded WB triggers', async () => {
  // 1. Guard leading filler trim when attached to grammatical aspect particle ("我说了..." must NOT lose "我说")
  const verbLine = [{ startMs: 213640, endMs: 216640, text: '我说了给你放福利，你自己拼手速就可以了' }];
  const verbWords = [
    { text: '我', startMs: 213640, endMs: 213760 },
    { text: '说', startMs: 213800, endMs: 213920 },
    { text: '了', startMs: 213920, endMs: 214000 },
    { text: '给', startMs: 214040, endMs: 214120 },
    { text: '你', startMs: 214120, endMs: 214240 },
    { text: '放', startMs: 214240, endMs: 214360 },
    { text: '福', startMs: 214360, endMs: 214440 },
    { text: '利', startMs: 214440, endMs: 214520 },
    { text: '你', startMs: 214600, endMs: 214680 },
    { text: '自', startMs: 214680, endMs: 214760 },
    { text: '己', startMs: 214760, endMs: 214840 },
    { text: '拼', startMs: 214900, endMs: 215000 },
    { text: '手', startMs: 215000, endMs: 215120 },
    { text: '速', startMs: 215120, endMs: 215200 },
    { text: '就', startMs: 215280, endMs: 215360 },
    { text: '可', startMs: 215360, endMs: 215440 },
    { text: '以', startMs: 215440, endMs: 215520 },
    { text: '了', startMs: 215520, endMs: 215600 },
  ];
  const keptVerb = computeWordLevelTrim(verbLine, verbWords);
  assert.equal(keptVerb, null, 'must keep "我说" when immediately followed by particle "了"');

  const pureFillerLine = [{ startMs: 1000, endMs: 3600, text: '老铁们，这件打底真自发热' }];
  const pureFillerWords = [
    { text: '老', startMs: 1000, endMs: 1120 },
    { text: '铁', startMs: 1120, endMs: 1240 },
    { text: '们', startMs: 1240, endMs: 1360 },
    { text: '这', startMs: 1600, endMs: 1700 },
    { text: '件', startMs: 1700, endMs: 1800 },
    { text: '打', startMs: 1800, endMs: 1920 },
    { text: '底', startMs: 1920, endMs: 2040 },
    { text: '真', startMs: 2100, endMs: 2220 },
    { text: '自', startMs: 2220, endMs: 2340 },
    { text: '发', startMs: 2340, endMs: 2460 },
    { text: '热', startMs: 2460, endMs: 2600 },
  ];
  const trimmedFiller = computeWordLevelTrim(pureFillerLine, pureFillerWords);
  assert.ok(trimmedFiller && trimmedFiller.strippedLeading.includes('老铁们'), 'ordinary leading filler still stripped');

  // 2. Dynamic cross-opening overlap threshold (0.65 for <90s substantive pool, 0.55 for >=90s) + 20-40s target in editorGradeRules
  const shortBodyItems = Array.from({ length: 22 }, (_, i) => ({
    candidateId: `sc${i}`,
    startMs: i * 3000,
    endMs: i * 3000 + 2500, // 22 * 2.5s = 55s (< 90s even though count >= 20)
    review: { roles: i % 5 === 0 ? ['hook', 'core'] : ['core'] },
  }));
  const shortById = new Map(shortBodyItems.map((x) => [x.candidateId, x]));
  assert.equal(computeCrossOpeningBodyOverlapLimit(shortBodyItems, shortById), CROSS_OPENING_MAX_BODY_OVERLAP_SHORT);

  const longBodyItems = Array.from({ length: 12 }, (_, i) => ({
    candidateId: `lc${i}`,
    startMs: i * 10000,
    endMs: i * 10000 + 8000, // 12 * 8s = 96s (>= 90s even though count < 20!)
    review: { roles: ['core'] },
  }));
  const longById = new Map(longBodyItems.map((x) => [x.candidateId, x]));
  assert.equal(computeCrossOpeningBodyOverlapLimit(longBodyItems, longById), CROSS_OPENING_MAX_BODY_OVERLAP_LONG);

  const shortReordered = validateSiblingVariantExclusion({
    sequence: ['sc0', 'sc1', 'sc2', 'sc3'],
    allPriorSequences: [['sc5', 'sc3', 'sc2', 'sc1']],
    eligibleItems: shortBodyItems,
    candidatesById: shortById,
  });
  assert.equal(shortReordered.ok, false, 'pure hook-swap/reorder must still be blocked');
  assert.equal(shortReordered.code, 'AI_VARIANT_CROSS_OPENING_OVERLAP');

  const shortCues = [
    { startMs: 0, endMs: 4000, text: '89的打底今天只要29块9！' },
    { startMs: 4200, endMs: 8200, text: '无痕自发热贴身穿特别暖和。' },
    { startMs: 8400, endMs: 12400, text: '一号链接拼手速赶紧抢！' },
  ];
  const shortEngine = makeEditorInput({
    cues: shortCues,
    candidates: [
      makeCand('e0', 0, shortCues[0], ['hook', 'price'], { price: { kind: 'current', evidence: [0] }, openingPolicy: 'curated-openings-v1', opening: { group: '价格钩子', followup: '展开核心卖点和材质' } }),
      makeCand('e1', 1, shortCues[1], ['core'], { coreTier: 'primary' }),
      makeCand('e2', 2, shortCues[2], ['purchase']),
    ],
  });
  const reqBody = JSON.parse(createAiPricedRequest(shortEngine, { openingIds: ['e0'] }).input);
  assert.equal(reqBody.rules.minDurationMs, 20000);
  assert.equal(reqBody.rules.minSourceDurationMs, 26000);

  // 3. Scoped extractAudioFrameRmsDb offsetMs alignment
  await mkdir(TMP_BASE, { recursive: true });
  const scopedWork = await mkdtemp(join(TMP_BASE, 'scoped-rms-'));
  try {
    const mp4 = join(scopedWork, 'tone.mp4');
    await execFfmpeg([
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x240:r=25:d=4',
      '-f', 'lavfi', '-i', 'aevalsrc=0.4*sin(2*PI*440*t)*gt(t\\,2.2)*lt(t\\,3.6):s=16000:d=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mp4,
    ]);
    const scopedCurve = await extractAudioFrameRmsDb(mp4, { startMs: 1500, endMs: 3900 });
    assert.ok(scopedCurve && scopedCurve.offsetMs === 1500 && scopedCurve.rmsDb.length >= 200);
    const diag = computeCutBoundaryDiagnostics(
      { startMs: 2200, endMs: 3200, text: '今天只要29' },
      { rmsDb: scopedCurve, words: [{ text: '天', startMs: 2200, endMs: 2400 }, { text: '晚', startMs: 3260, endMs: 3400 }] },
    );
    assert.ok(diag.tailAudioEnergyDb !== null && diag.tailAudioEnergyDb > -24, `expected high energy inside tone at 3200ms, got ${diag.tailAudioEnergyDb}`);
    const refined = refinePlanClipEdges(
      [{ candidateId: 'r0', startMs: 2200, endMs: 3150, text: '测试片段', roles: ['core'] }],
      { rmsDb: scopedCurve, words: [{ text: '前', startMs: 1800, endMs: 2100 }, { text: '字', startMs: 2200, endMs: 3150 }, { text: '后', startMs: 3300, endMs: 3500 }], scope: { startMs: 1500, endMs: 3900 } },
    );
    assert.ok(refined[0].startMs >= 2120 && refined[0].endMs <= 3280, 'edge lock respects >=20ms anti-intrusion with offsetMs curve');
  } finally {
    await rm(scopedWork, { recursive: true, force: true });
  }

  // 4. Expanded whiteboard triggers match real 12.2 hidden-price cues, stay silent on bare product demos, and prioritize explicit whiteboards past 12th slot
  assert.ok(WB_TRIGGER_RE.test('399上链接看价格哈'));
  assert.ok(WB_TRIGGER_RE.test('上链接看惊喜哈'));
  assert.ok(WB_TRIGGER_RE.test('进链接看这啥价'));
  assert.ok(WB_TRIGGER_RE.test('看左下角小黄车'));
  assert.ok(WB_TRIGGER_RE.test('给你看这个活动价'));
  assert.ok(WB_TRIGGER_RE.test('看这里到手多少钱'));
  assert.ok(WB_TRIGGER_RE.test('写的是399元'));
  assert.equal(WB_TRIGGER_RE.test('给你看下这件衣服的走线'), false);
  assert.equal(WB_TRIGGER_RE.test('给你看这个牌子的品牌故事'), false);
  assert.equal(WB_TRIGGER_RE.test('看这里型号很齐全'), false);
  assert.equal(WB_TRIGGER_RE.test('看这里袖口是不是很细腻'), false);
  assert.equal(WB_TRIGGER_RE.test('我们这个牌子做了十年品质很稳'), false);
  assert.equal(WB_TRIGGER_RE.test('上面写的是品牌故事'), false);

  const brandFillerWithTrailingMedium = [
    ...Array.from({ length: 12 }, (_, i) => ({
      startMs: i * 5000,
      endMs: i * 5000 + 2000,
      text: `给你看这个牌子的品牌故事第${i + 1}段`,
    })),
    { startMs: 65_000, endMs: 68_000, text: '写的是399元' },
  ];
  const mediumRetained = findWhiteboardOcrTriggers(brandFillerWithTrailingMedium);
  assert.equal(mediumRetained.length, 1);
  assert.equal(mediumRetained[0].startMs, 65_000);

  const saturatedCues = [
    ...Array.from({ length: 12 }, (_, i) => ({
      startMs: i * 5000,
      endMs: i * 5000 + 2000,
      text: `我们这个牌子给你看看上链接看这里第${i + 1}段`,
    })),
    { startMs: 65_000, endMs: 68_000, text: '看黑板写着399直接上链接' },
  ];
  const prioritized = findWhiteboardOcrTriggers(saturatedCues);
  assert.ok(prioritized.some((t) => t.startMs === 65_000), 'strong explicit whiteboard trigger at slot 13 must not be crowded out');

  // 5. Idempotent refinePlanClipEdges never double-shifts an already-aligned clip
  const onceAligned = refinePlanClipEdges(
    [{ candidateId: 'idem0', startMs: 1000, endMs: 4000, text: '测试', roles: ['core'] }],
    { words: [], rmsDb: null, scope: { startMs: 0, endMs: 10_000 } },
  );
  const twiceAligned = refinePlanClipEdges(onceAligned, { words: [], rmsDb: null, scope: { startMs: 0, endMs: 10_000 } });
  assert.deepEqual(twiceAligned, onceAligned, 'second refinePlanClipEdges pass must be a strict no-op');
});

test('0.2.106 P1 fix: local details.visualTag / whiteboardEvent never triggers PRIVATE_CANDIDATES while real manual edits still block', async (t) => {
  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'wb-priv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'), { recursive: true });
  await mkdir(join(root, '.film', 'product-transcripts'), { recursive: true });
  await mkdir(join(root, '.film', 'shared-analysis'), { recursive: true });

  const cues = [
    { startMs: 0, endMs: 2500, text: '排骨版羽绒服充绒很足', speaker: '1' },
    { startMs: 2600, endMs: 5200, text: '今天359元上链接给到大家', speaker: '1' },
  ];
  const sourceId = 's-wb';
  const productId = 'p-wb';
  const intervalId = 'iv-wb';
  const mediaPath = 'assets/live.mp4';
  const durationMs = 10_000;
  const source = { id: sourceId, assetPath: mediaPath, durationMs };
  const probeSource = async () => ({ duration: durationMs / 1000 });
  const txHash = sharedHash(mediaPath);
  await writeFile(join(root, '.film', 'product-transcripts', `${txHash}.json`), JSON.stringify({
    version: 1,
    sourceId,
    assetPath: mediaPath,
    durationMs,
    cues,
    words: [],
    segments: cues,
  }));

  const analyzed = await analyzeTextStructure({
    sourceId,
    productId,
    intervalId,
    cues,
    rangeStartMs: 0,
    rangeEndMs: 5200,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['钩子', '卖点'], subject: { kind: 'self', evidence: [0] }, opening: { group: '面料', followup: '报价' } },
        { firstCue: 1, lastCue: 1, tags: ['价格机制', '行动指令'], subject: { kind: 'self', evidence: [1] }, price: { kind: 'current', evidence: [1] } },
      ],
      issues: [],
    }),
  });

  // Simulate pre-fix product-analysis.json where details.visualTag.whiteboardEvent was persisted locally
  const localWithVisualTag = structuredClone(analyzed.candidates);
  const wbEvent = { startMs: 2600, endMs: 5200, hasWhiteboard: true, whiteboardText: '359', whiteboardPrice: 359, actionType: 'explicit_whiteboard_price', teaseOnly: false, usableAsPriceOrCtaClip: true };
  localWithVisualTag[1].details.visualTag = { vlmLabel: 'host_up_facing', visualReject: false, whiteboardEvent: wbEvent };
  await updateProductAnalysis(root, () => ({
    version: 1,
    sources: [source],
    products: [{ id: productId, name: '排骨版羽绒服', sourceIds: [sourceId] }],
    intervals: [{ id: intervalId, sourceId, productId, startMs: 0, endMs: 5200, scopeStatus: 'confirmed' }],
    scopes: [],
    candidates: localWithVisualTag,
  }), probeSource);

  // Clean portable shared-analysis snapshot (no details.visualTag)
  const payload = {
    schema: COMPLETE_SPEECH_SCHEMA,
    version: TEXT_STRUCTURE_VERSION,
    candidates: analyzed.candidates.map(c => ({ cueRange: c.cueRange, tags: c.tags, details: c.details })),
    issues: analyzed.issues,
  };
  const taskKey = sharedHash({ source: { id: sourceId }, action: 'analysis', scope: { startMs: 0, endMs: 5200 } });
  const sourceIdentity = sharedHash({ source: { id: sourceId } });
  const snapshot = {
    action: 'analysis',
    taskKey,
    sourceIdentity,
    scope: { startMs: 0, endMs: 5200 },
    dataHash: sharedHash({ cues, cueIndices: [0, 1] }),
    payload,
  };
  const sha256 = sharedHash(snapshot);
  await writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
    sourceId,
    status: 'complete',
    descriptor: { taskKey, sourceIdentity, localScope: { productId, intervalId } },
    snapshot,
    result: { sha256 },
  }));

  const readShared = await createStructurePlanInputReader({
    liveAnalysis: createLiveAnalysis(),
    readTranscript: async () => ({ status: 'complete', cues, words: [] }),
  })(root, { sourceId, productId, intervalId });
  assert.equal(readShared.visibility, 'shared');
  assert.equal(readShared.issues.some(i => i.code === 'PRIVATE_CANDIDATES'), false);
  assert.equal(readShared.engineInput.localVisualTags, undefined);

  // Real manual edit to tags or non-visual details MUST STILL fail with PRIVATE_CANDIDATES
  const manualTagEdit = structuredClone(localWithVisualTag);
  manualTagEdit[0].tags = [...manualTagEdit[0].tags, '痛点'];
  await updateProductAnalysis(root, (data) => ({ ...data, candidates: manualTagEdit }), probeSource);
  const blockedTag = await createStructurePlanInputReader({
    liveAnalysis: createLiveAnalysis(),
    readTranscript: async () => ({ status: 'complete', cues, words: [] }),
  })(root, { sourceId, productId, intervalId });
  assert.equal(blockedTag.visibility, 'private');
  assert.ok(blockedTag.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));

  const manualContextEdit = structuredClone(localWithVisualTag);
  manualContextEdit[0].details = { ...(manualContextEdit[0].details ?? {}), context: '用户手改补充语境' };
  await updateProductAnalysis(root, (data) => ({ ...data, candidates: manualContextEdit }), probeSource);
  const blockedCtx = await createStructurePlanInputReader({
    liveAnalysis: createLiveAnalysis(),
    readTranscript: async () => ({ status: 'complete', cues, words: [] }),
  })(root, { sourceId, productId, intervalId });
  assert.equal(blockedCtx.visibility, 'private');
  assert.ok(blockedCtx.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));

  // Without shared-analysis snapshot (local baseline path), whiteboardOcr.byCandidateId still propagates into localVisualTags
  await updateProductAnalysis(root, () => ({
    version: 1,
    sources: [source],
    products: [{ id: productId, name: '排骨版羽绒服', sourceIds: [sourceId] }],
    intervals: [{ id: intervalId, sourceId, productId, startMs: 0, endMs: 5200, scopeStatus: 'confirmed' }],
    scopes: [],
    candidates: localWithVisualTag,
  }), probeSource);
  await rm(join(root, '.film', 'shared-analysis', `${taskKey}.json`), { force: true });
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash(sourceId)}.json`), JSON.stringify({
    analyses: {
      [intervalId]: {
        status: 'complete',
        currentRunId: 'run-wb-1',
        cacheIdentity: 'cache-wb-1',
        transcriptHash: structureTranscriptHash({ cues, words: [] }),
        whiteboardOcr: { events: [wbEvent], byCandidateId: { [localWithVisualTag[1].id]: wbEvent } },
      },
    },
    attempts: {},
  }));
  const readLocal = await createStructurePlanInputReader({
    liveAnalysis: {
      view: async () => ({ analysis: { status: 'complete', stale: false, currentRunId: 'run-wb-1' } }),
      exportShared: async () => payload,
    },
    readTranscript: async () => ({ status: 'complete', cues, words: [] }),
  })(root, { sourceId, productId, intervalId });
  assert.equal(readLocal.visibility, 'local');
  const mappedPubId = readLocal.engineInput.candidates.find(c => c.cueRange?.[0] === 1)?.id;
  assert.equal(readLocal.engineInput.localVisualTags?.[mappedPubId]?.whiteboardEvent?.whiteboardPrice, 359);
});

test('0.2.106 P1 fix: refinePlanClipEdges clamps clips to enclosing child interval in scopes', () => {
  const aligned = refinePlanClipEdges(
    [{ candidateId: 'child2', startMs: 2927410, endMs: 2931845, text: '测试片段', roles: ['core'] }],
    {
      words: [],
      rmsDb: null,
      scope: { startMs: 2777030, endMs: 3217500 },
      scopes: [
        { startMs: 2777030, endMs: 2919539 },
        { startMs: 2927410, endMs: 3217500 },
      ],
    },
  );
  assert.ok(aligned[0].startMs >= 2927410, `expected startMs >= 2927410, got ${aligned[0].startMs}`);
  assert.ok(aligned[0].endMs <= 3217500, `expected endMs <= 3217500, got ${aligned[0].endMs}`);
});

test('0.2.106 P1 fix: validateAiPricedResponse keeps multi-interval (__all__) edge lock inside owning child scope', async () => {
  const cues = [
    { startMs: 10_000, endMs: 15_000, text: '第一段儿童马甲厚实保暖', speaker: '1' },
    { startMs: 15_500, endMs: 21_000, text: '第一段三防面料耐脏耐穿', speaker: '1' },
    { startMs: 99_500, endMs: 100_000, text: '过场闲聊不要越界', speaker: '1' },
    { startMs: 100_000, endMs: 107_000, text: '第二段儿童马甲立领护脖设计特别舒服', speaker: '1' },
    { startMs: 107_200, endMs: 114_200, text: '第二段防风袖口加绒内里不跑绒不钻绒', speaker: '1' },
    { startMs: 114_400, endMs: 121_400, text: '第二段水洗不结块机洗也完全没问题', speaker: '1' },
    { startMs: 121_600, endMs: 128_600, text: '第二段今天儿童马甲三十九块九直接上链接去拍', speaker: '1' },
  ];
  const candidates = [
    makeCand('c0', 0, cues[0], ['hook', 'core'], { opening: { group: '厚实', followup: '面料' }, openingPolicy: 'curated-openings-v1' }),
    makeCand('c1', 1, cues[1], ['core'], { coreTier: 'primary' }),
    makeCand('c3', 3, cues[3], ['hook', 'core'], { opening: { group: '立领', followup: '防风与报价' }, openingPolicy: 'curated-openings-v1' }),
    makeCand('c4', 4, cues[4], ['core'], { coreTier: 'primary' }),
    makeCand('c5', 5, cues[5], ['core'], { coreTier: 'secondary' }),
    makeCand('c6', 6, cues[6], ['price', 'purchase'], { price: { kind: 'current', evidence: [6] } }),
  ];
  const flex = makeEditorInput({ cues, candidates, words: [], enableAcousticEdgeLock: true });
  flex.engineInput.scope = { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 10_000, endMs: 128_600 };
  flex.engineInput.scopes = [
    { sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture', startMs: 10_000, endMs: 21_000 },
    { sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture', startMs: 100_000, endMs: 128_600 },
  ];
  const res = validateAiPricedResponse(flex, {
    schema: EDITOR_GRADE_VERSION,
    prices: [{ id: 'c6', kind: 'current', evidence: [6] }],
    plans: [['c3', 'c4', 'c5', 'c6']],
  });
  assert.equal(res.plans.length, 1, JSON.stringify(res.issues));
  const child2FirstClip = res.plans[0].clips[0];
  assert.ok(child2FirstClip.startMs >= 100_000, `child2 clip must stay >= 100000 even with acoustic edge lock, got ${child2FirstClip.startMs}`);
  assert.ok(child2FirstClip.endMs <= 128_600, `child2 clip must stay <= 128600, got ${child2FirstClip.endMs}`);
});

test('0.2.106 P1 fix: withSavedVisualPayoff restores extension even when saved visualPayoffCandidates carried legacy visualTag', () => {
  const baseCand = {
    id: 'vp1',
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    startMs: 1000,
    endMs: 4000,
    text: '看我手里的拉链细节',
    cueRange: [0, 0],
    tags: ['卖点'],
    details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], subject: { kind: 'self', evidence: [0] }, coreIds: [], requires: [], conditions: {}, excludes: [] } },
  };
  const savedLegacy = {
    ...structuredClone(baseCand),
    endMs: 5200,
    details: {
      ...structuredClone(baseCand.details),
      granularity: { visualPayoff: { baseEndMs: 4000, extendedEndMs: 5200, extensionMs: 1200, trigger: 'look' } },
      composition: { ...structuredClone(baseCand.details.composition), actionProtected: true, visualPayoffExtended: true },
      visualTag: { actionDemo: true, visualPayoffExtended: true, whiteboardEvent: { actionType: 'explicit_whiteboard_price', whiteboardPrice: 359 } },
    },
  };
  const [restored] = withSavedVisualPayoff([baseCand], [savedLegacy]);
  assert.equal(restored.endMs, 5200, 'visualPayoff must still restore even when saved details carried legacy visualTag');
});

test('0.2.106 P1 fix: whiteboard OCR retries transient extract/VLM failures and synthesizes missing omitted gap price candidates', async (t) => {
  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'wb-gap-synth-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'live.mp4'), 'stub');

  let rgbCalls = 0;
  let vlmCalls = 0;
  const cues = [
    { startMs: 10_000, endMs: 14_000, text: '不要359其实299都很便宜', speaker: '1' },
    { startMs: 14_080, endMs: 15_100, text: '改价格。', speaker: '1' },
    { startMs: 15_150, endMs: 15_550, text: '一九九。', speaker: '1' },
    { startMs: 15_600, endMs: 19_000, text: '纯交朋友还有运费险', speaker: '1' },
  ];
  const ocr = await extractWhiteboardOcrEvents(
    root,
    { id: 's-wb-retry', assetPath: 'assets/live.mp4', durationMs: 30_000 },
    [],
    {
      cues,
      scope: { startMs: 10_000, endMs: 19_000 },
      extractRetryDelaysMs: [1],
      vlmRetryDelaysMs: [1, 1],
      extractRgb: async () => {
        rgbCalls += 1;
        if (rgbCalls === 1) throw new Error('transient smb hiccup');
        return Buffer.alloc(RGB_FRAME_W * RGB_FRAME_H * 3, 128);
      },
      encodeCollage: async () => Buffer.from('fake-jpeg'),
      visionClient: async () => {
        vlmCalls += 1;
        if (vlmCalls === 1) throw new Error('transient 429');
        return {
          results: [{
            row: 1,
            hasWhiteboard: true,
            whiteboardText: '359 划掉 199',
            whiteboardPrice: 199,
            actionType: 'explicit_whiteboard_price',
            usableAsPriceOrCtaClip: true,
            visualNote: '白板手写改价199',
          }],
        };
      },
    },
  );
  assert.equal(ocr.status, 'complete');
  assert.ok(rgbCalls >= 5 && vlmCalls === 2);

  // Gap between cand0 (10000..14000) and cand3 (15600..19000): cues 1+2 (14080..15550) were omitted by 02
  const existing = [
    { id: 'c0', startMs: 10_000, endMs: 14_000, text: cues[0].text, cueRange: [100, 100], tags: ['价格机制'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['price'], subject: { kind: 'self', evidence: [0] }, price: { kind: 'reference', evidence: [0] }, coreIds: [], requires: [], conditions: {}, excludes: [] } } },
    { id: 'c3', startMs: 15_600, endMs: 19_000, text: cues[3].text, cueRange: [103, 103], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], subject: { kind: 'self', evidence: [0] }, coreIds: [], requires: [], conditions: {}, excludes: [] } } },
  ];
  // Also ensure tease_whiteboard_offscreen does NOT synthesize a fake price candidate
  const ocrWithTease = {
    ...ocr,
    events: [
      ...ocr.events,
      { startMs: 14_080, endMs: 15_100, whiteboardPrice: null, actionType: 'tease_whiteboard_offscreen', teaseOnly: true, usableAsPriceOrCtaClip: true },
    ],
  };
  const { synthesized, byCandidateIdAdditions } = synthesizeWhiteboardGapCandidates(existing, ocrWithTease, {
    cues,
    cueIndices: [100, 101, 102, 103],
    sourceId: 's-wb-retry',
    productId: 'p1',
    intervalId: 'iv1',
    scope: { startMs: 10_000, endMs: 19_000 },
    version: TEXT_STRUCTURE_VERSION,
  });
  assert.equal(synthesized.length, 1);
  assert.deepEqual(synthesized[0].cueRange, [101, 102]);
  assert.equal(synthesized[0].text, '改价格。一九九。');
  assert.equal(synthesized[0].startMs, 14_080);
  assert.equal(synthesized[0].endMs, 15_550);
  assert.equal(synthesized[0].details.composition.price.kind, 'current');
  assert.equal(byCandidateIdAdditions[synthesized[0].id]?.whiteboardPrice, 199);

  // withSavedAnalysisSupplements preserves synthesized candidates identically for portable exportShared
  const supplemented = withSavedAnalysisSupplements(existing, undefined, synthesized);
  assert.equal(supplemented.length, 3);
  assert.equal(supplemented[1].id, synthesized[0].id);

  // Codex P1 fix: synthesized candidate extended by visualPayoff preserves extension when rebuilt via withSavedAnalysisSupplements
  const payoffExtendedSynth = {
    ...structuredClone(synthesized[0]),
    endMs: 17_200,
    details: {
      ...structuredClone(synthesized[0].details),
      granularity: { visualPayoff: { baseEndMs: synthesized[0].endMs, extendedEndMs: 17_200, extensionMs: 17_200 - synthesized[0].endMs, trigger: 'look' } },
      composition: { ...structuredClone(synthesized[0].details.composition), actionProtected: true, visualPayoffExtended: true },
    },
  };
  const rebuiltPayoff = withSavedAnalysisSupplements(existing, [payoffExtendedSynth], synthesized);
  const rebuiltSynth = rebuiltPayoff.find((c) => c.id === synthesized[0].id);
  assert.equal(rebuiltSynth?.endMs, 17_200, 'synthesized candidate must retain visualPayoff extension in portable snapshot');
  assert.equal(rebuiltSynth?.details?.composition?.visualPayoffExtended, true);

  // Codex P2 fix: aborted signal during visionClient stops whiteboard OCR cleanly without returning 'complete'
  const ac = new AbortController();
  const abortedOcr = await extractWhiteboardOcrEvents(
    root,
    { id: 's-wb-abort', assetPath: 'assets/live.mp4', durationMs: 30_000 },
    [],
    {
      cues: [{ startMs: 14_080, endMs: 15_550, text: '看效果，看白板199元', speaker: '1' }],
      scope: { startMs: 10_000, endMs: 19_000 },
      signal: ac.signal,
      extractRgb: async () => Buffer.alloc(RGB_FRAME_W * RGB_FRAME_H * 3, 128),
      encodeCollage: async () => Buffer.from('fake-jpeg'),
      visionClient: async () => {
        ac.abort();
        return { results: [{ row: 1, hasWhiteboard: true, whiteboardPrice: 199, actionType: 'explicit_whiteboard_price', usableAsPriceOrCtaClip: true }] };
      },
    },
  );
  assert.equal(abortedOcr.status, 'unavailable', 'aborted OCR must not return complete or write cache');
  assert.equal(abortedOcr.events.length, 0);
});
