import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import doubao, {
  buildDoubaoRequestBody,
  DOUBAO_FLASH_MODEL,
  DOUBAO_STANDARD_MODEL,
  doubaoResult,
  mergeHotwords,
  resolveDoubaoAsrConfig,
} from './providers/doubao.mjs';
import { inspectAudioSeams } from './transcription-seams.mjs';
import { productTranscriptRange } from './product-transcript-range.mjs';
import {
  analyzeAcousticIntensity,
  analyzeSpeakers,
  classifyCandidateSpeaker,
  classifyCoreTiers,
  computeWordLevelTrim,
  detectEmotionHook,
  detectVisualActionCue,
  detectVisualPayoffTrigger,
  hasDanglingTrailingConjunction,
  isFillerText,
  isHeadlessNumericQuote,
  isOffscreenAssistantCue,
  isPriceComparisonText,
  isPriceQuestionOrAnchorText,
  isRoutineParameterText,
  isVerifiedPhysicalCut,
  MIN_CUT_DURATION_MS,
  MAX_CUT_DURATION_MS,
  MAX_COMPOUND_CLAUSE_CUT_MS,
  MAX_VISUAL_PAYOFF_CUT_MS,
  refineCandidateWithWords,
  trimFillerBoundaryCues,
} from './speech-granularity.mjs';
import {
  alignSpeakersAcrossSegments,
  measureCueAcousticProfile,
  verifyAcousticSpeakerConsistency,
} from './audio-speaker-anchor.mjs';
import { createDeepSeekVisionClient } from './deepseek-vision-client.mjs';
import { inspectCompositionInput } from './structure-composition.mjs';
import { analyzeTextStructure } from './text-structure.mjs';
import { buildInlineUnitAliasMap } from './ai-structure-inline.mjs';
import {
  applyVisualPayoffExtensions,
  classifyLocalRgbVisual,
  computeFrameFeatures,
  extractLightweightVisualTags,
  LIGHTWEIGHT_VISUAL_TAGS_VERSION,
  RGB_FRAME_H,
  RGB_FRAME_W,
  scorePlanVisualContinuity,
  scoreVisualTransition,
  signatureSimilarity,
} from './lightweight-visual-tags.mjs';
import {
  AI_STRUCTURE_VERSION,
  createAiStructureRequest,
  validateAiStructureResponse,
} from './ai-structure.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { inspectAiOrderInput, validateAiStructureOrder } from './ai-structure-order.mjs';
import { inspectAiCuratedInput } from './ai-structure-curated.mjs';
import { buildSiblingExclusionPool, computePostHookOverlap } from './structure-composition.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { structureTranscriptHash, createLiveAnalysis } from './live-analysis.mjs';
import { createStructurePlanInputReader } from './structure-plans.mjs';
import { flexibleInput, inspectAiPricedInput } from './ai-structure-priced.mjs';

const verifyTmpRoot = resolve(import.meta.dirname, '../../../../.tmp/verify-0294/test-runs');

function execFfmpeg(args) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile('ffmpeg', args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) rejectPromise(new Error(stderr || err.message));
      else resolvePromise({ stdout, stderr });
    });
  });
}

function makeEditorGradeFixture() {
  const scope = { sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 0, endMs: 165000 };
  const rows = [
    // c0: opener without purchase/core
    { id: 'c0', text: '平时专柜卖四五百，今天只收二十九块九包装费！', roles: ['price', 'hook'], startMs: 0, endMs: 8000, opening: { group: '价格对比钩子', followup: '紧接逼单或核心卖点' }, priceComparison: true },
    // c1: immediate purchase push right after price contrast
    { id: 'c1', text: '现在一号链接直接拍，只留前三十单！', roles: ['purchase'], startMs: 8000, endMs: 15000 },
    // c2: intro (optional in v12!)
    { id: 'c2', text: '这就是我们旗舰版全羊毛自发热羊羔绒外套', roles: ['intro'], startMs: 15000, endMs: 22000 },
    // c3: primary core #1 (earliest core in body)
    { id: 'c3', text: '采用百分百美丽诺全羊毛面料，专利自发热锁温抗起球实测有效', roles: ['core'], coreTier: 'primary', startMs: 22000, endMs: 31000 },
    // c4: pain (no price/core)
    { id: 'c4', text: '冬天出门冻得发抖，普通外套笨重还不保暖', roles: ['pain'], startMs: 31000, endMs: 39000 },
    // c5: secondary core #1
    { id: 'c5', text: '黑白米三个主推色百搭耐脏，小个子和高个子都能穿', roles: ['core'], coreTier: 'secondary', startMs: 39000, endMs: 47000 },
    // c6: secondary core #2
    { id: 'c6', text: '全包边立体走线肩线显瘦，平时遛娃干活机洗都不变形', roles: ['core'], coreTier: 'secondary', startMs: 47000, endMs: 56000 },
    // c7: secondary core #3
    { id: 'c7', text: '配长靴短靴都好看，九成九买家真实好评回购', roles: ['core'], coreTier: 'secondary', startMs: 56000, endMs: 65000 },
    // c8: emotional late hook from later in the raw stream
    { id: 'c8', text: '真没见过这么玩的，全网比完这个价格简直疯了！', roles: ['hook', 'price'], startMs: 90000, endMs: 97000, opening: { group: '高情绪钩子', followup: '顺接产品介绍或痛点卖点' }, emotionHook: true, priceComparison: true },
    // c9: closing purchase #1
    { id: 'c9', text: '想要的姐妹赶紧去拍，倒数五秒下架链接', roles: ['purchase'], startMs: 100000, endMs: 108000 },
    // c10: offer
    { id: 'c10', text: '今天下单再额外送你一条同款羊毛围巾', roles: ['offer'], startMs: 65000, endMs: 73000 },
    // c11: primary core #2
    { id: 'c11', text: '里外双层锁温工艺，零下十度照样暖和不怕风', roles: ['core'], coreTier: 'primary', startMs: 108000, endMs: 117000 },
    // c12: secondary core #4
    { id: 'c12', text: '立体裁剪微宽松不挑肩宽，苹果梨形身材都藏肉', roles: ['core'], coreTier: 'secondary', startMs: 117000, endMs: 126000 },
    // c13: secondary core #5
    { id: 'c13', text: '门襟隐形拉链顺滑不卡毛，细节质感拉满', roles: ['core'], coreTier: 'secondary', startMs: 126000, endMs: 135000 },
    // c14: closing purchase #2
    { id: 'c14', text: '最后一波库存直接冲，拍下立减立刻发走', roles: ['purchase'], startMs: 135000, endMs: 143000 },
    // c15: closing purchase #3
    { id: 'c15', text: '手慢没尺码了，看准颜色抓紧锁单', roles: ['purchase'], startMs: 143000, endMs: 151000 },
  ];

  const cues = rows.map((row) => ({ text: row.text, startMs: row.startMs, endMs: row.endMs }));
  const candidates = rows.map((row, idx) => ({
    id: row.id,
    sourceId: scope.sourceId,
    productId: scope.productId,
    intervalId: scope.intervalId,
    startMs: row.startMs,
    endMs: row.endMs,
    text: row.text,
    cueRange: [idx, idx],
    tags: [],
    details: {
      visualTag: {
        shotScale: idx % 2 === 0 ? 'closeup' : 'medium',
        actionDemo: idx === 3 || idx === 6,
        productCloseup: idx % 2 === 0,
        startSig: '0f0f0f0f0f0f0f0f',
        midSig: '0f0f0f0f0f0f0f0f',
        endSig: '0f0f0f0f0f0f0f0f',
      },
      composition: {
        contract: 'complete-speech-v1',
        status: 'confirmed',
        roles: row.roles,
        requires: [],
        excludes: [],
        conditions: {},
        ...(row.coreTier ? { coreTier: row.coreTier } : {}),
        ...(row.emotionHook ? { emotionHook: true } : {}),
        ...(row.priceComparison ? { priceComparison: true } : {}),
        ...(row.roles.includes('price') ? { price: { kind: 'current', evidence: [idx] } } : {}),
        openingPolicy: 'curated-openings-v1',
        ...(row.opening ? { opening: row.opening } : {}),
      },
    },
  }));

  return {
    source: { id: scope.sourceId, assetPath: 'assets/live-294.mp4' },
    scope,
    context: scope,
    visibility: 'local',
    engineInput: {
      scope,
      sourceIdentity: 'fixture-294',
      cues,
      cueIndices: cues.map((_, i) => i),
      candidates,
      legacyUnboundedSingleCut: true,
    },
    issues: [],
  };
}

const editorPrices = [
  { id: 'c0', kind: 'current', evidence: [0] },
  { id: 'c8', kind: 'current', evidence: [8] },
];

test('Doubao 2.0 ASR sends enable_emotion_detection & corpus.context out-of-the-box and preserves additions through seams', async (t) => {
  // Out-of-the-box Standard 2.0 full enhanced defaults + explicit flash switch
  const defaultCfg = resolveDoubaoAsrConfig();
  assert.equal(defaultCfg.mode, 'standard');
  assert.equal(defaultCfg.resourceId, DOUBAO_STANDARD_MODEL);
  assert.equal(defaultCfg.enableEmotion, true);
  assert.equal(defaultCfg.showSpeechRate, true);
  assert.equal(defaultCfg.showVolume, true);
  assert.equal(defaultCfg.enableSpeakerInfo, true);
  assert.deepEqual(defaultCfg.hotwords, []);

  // Optional 2.0 payload assertions
  const capturedBodies = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    capturedBodies.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') });
    if (req.url === '/submit') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end('{}');
      return;
    }
    if (req.url === '/query') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end(JSON.stringify({
        audio_info: { duration: 3000 },
        result: {
          text: '疯了今天只要29块9',
          utterances: [{
            text: '疯了今天只要29块9',
            start_time: 100,
            end_time: 2100,
            additions: { emotion: 'excited', events: ['exclamation'], speech_rate: 1.2 },
            words: [
              { text: '疯了', start_time: 100, end_time: 600 },
              { text: '今天只要29块9', start_time: 600, end_time: 2100 },
            ],
          }],
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  await mkdir(verifyTmpRoot, { recursive: true });
  const tempDir = await mkdtemp(join(verifyTmpRoot, 'doubao-294-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  await mkdir(join(tempDir, 'assets'), { recursive: true });
  const mp3Bytes = Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00test-mp3');
  const result = await doubao.run(
    'asr',
    {
      src: 'assets/clip.mp3',
      requestId: '22222222-3333-4444-8555-666666666666',
      asrConfig: resolveDoubaoAsrConfig({
        mode: 'standard',
        enableEmotion: true,
        hotwords: '美丽诺全羊毛, 重组胶原\n防脱洗发水',
        submitEndpoint: `http://127.0.0.1:${port}/submit`,
        queryEndpoint: `http://127.0.0.1:${port}/query`,
      }),
    },
    {
      key: 'synthetic-app-id:synthetic-token',
      signal: new AbortController().signal,
      timeoutMs: 10_000,
      fastPollIntervalMs: 5,
      slowPollIntervalMs: 5,
      read: async () => mp3Bytes,
      onResponse: async () => {},
    },
  );

  const submitReq = capturedBodies.find((c) => c.url === '/submit')?.body?.request;
  assert.equal(submitReq.enable_emotion_detection, true);
  assert.equal(submitReq.show_speech_rate, true);
  assert.equal(submitReq.show_volume, true);
  assert.equal(submitReq.enable_speaker_info, true);
  assert.equal(submitReq.enable_ddc, false);
  assert.equal(submitReq.enable_itn, true);
  assert.deepEqual(JSON.parse(submitReq.corpus.context), {
    hotwords: [{ word: '美丽诺全羊毛' }, { word: '重组胶原' }, { word: '防脱洗发水' }],
  });
  const resultCues = result.index[0].cues;
  assert.equal(resultCues[0].emotion, 'excited');
  assert.deepEqual(resultCues[0].events, ['exclamation']);
  assert.equal(resultCues[0].additions.speechRate, 1.2);
  assert.equal(result.index[0].words.length, 2);

  // When emotion/hotwords disabled, request omits those extra keys completely
  const plainParsed = doubaoResult({
    audio_info: { duration: 2000 },
    result: { text: '纯普通话术', utterances: [{ text: '纯普通话术', start_time: 0, end_time: 1500, words: [] }] },
  }, '20000000', { allowUtteranceFallback: true });
  assert.equal(plainParsed.cues[0].emotion, undefined);
  assert.equal(plainParsed.cues[0].events, undefined);

  // Audio seams preserve optional Seed-ASR 2.0 metadata
  const seamCheck = inspectAudioSeams([
    {
      id: 'seg-0',
      startMs: 0,
      endMs: 4000,
      coreStartMs: 0,
      coreEndMs: 2500,
      cues: resultCues,
      words: [],
    },
    {
      id: 'seg-1',
      startMs: 2200,
      endMs: 6000,
      coreStartMs: 2500,
      coreEndMs: 6000,
      cues: [{ text: '马上下单加赠围巾', startMs: 800, endMs: 2500, emotion: 'happy', events: ['cheering'] }],
      words: [],
    },
  ], 6000);
  const preservedExcited = [...seamCheck.outside, ...seamCheck.seams[0].proposed].find((c) => c.text.includes('疯了'));
  assert.equal(preservedExcited?.emotion, 'excited');
  assert.deepEqual(preservedExcited?.events, ['exclamation']);
});

test('speech-granularity trims filler boundaries while protecting emotion hooks, visual action demos, and word timestamps', () => {
  assert.equal(isFillerText('老铁们啊'), true);
  assert.equal(isFillerText('所以呢，就是说'), true);
  assert.equal(isFillerText('疯了！真没见过这么玩的！'), false);
  assert.equal(isFillerText('你看这个弹性'), false);
  assert.equal(isFillerText('到手29.9元'), false);

  const hybridEmotion = detectEmotionHook('太吓人了，平时四五百今天29.9', [{ emotion: 'excited', events: ['exclamation'] }]);
  assert.equal(hybridEmotion.isEmotionHook, true);
  assert.equal(hybridEmotion.source, 'hybrid');
  assert.ok(hybridEmotion.triggers.includes('asr:excited'));

  const visualProtect = detectVisualActionCue('你看这个弹性和包边细节', { actionDemo: false, productCloseup: true });
  assert.equal(visualProtect.actionProtected, true);
  assert.equal(visualProtect.reason, 'speech-and-visual-demo');

  // Trim leading/trailing pure filler cues while preserving emotion and visual action cues
  const cues = [
    { text: '老铁们啊' },
    { text: '全羊毛自发热保暖' },
    { text: '你看这个弹性' },
    { text: '所以呢' },
  ];
  const trimmed = trimFillerBoundaryCues({ firstCue: 0, lastCue: 3 }, cues);
  assert.deepEqual(trimmed, { firstCue: 1, lastCue: 2, trimmedLeadingCount: 1, trimmedTrailingCount: 1, trimmedAssistantEvidence: false });

  // Protect emotion cue at index 0
  const emotionCues = [{ text: '疯了！', emotion: 'excited' }, { text: '只要29块9' }, { text: '就是说' }];
  const keptEmotion = trimFillerBoundaryCues({ firstCue: 0, lastCue: 2 }, emotionCues);
  assert.equal(keptEmotion.firstCue, 0);
  assert.equal(keptEmotion.lastCue, 1);

  // Word-level filler trimming inside a cue
  const wordTrim = computeWordLevelTrim(
    [{ startMs: 1000, endMs: 4000, text: '家人们全羊毛自发热啊' }],
    [
      { text: '家人们', startMs: 1000, endMs: 1450 },
      { text: '全羊毛', startMs: 1450, endMs: 2500 },
      { text: '自发热', startMs: 2500, endMs: 3600 },
      { text: '啊', startMs: 3600, endMs: 4000 },
    ],
  );
  assert.deepEqual(wordTrim, {
    startMs: 1400,
    endMs: 3660,
    text: '全羊毛自发热',
    strippedLeading: ['家人们'],
    strippedTrailing: ['啊'],
  });

  // Price comparison & core tier classification
  assert.equal(isPriceComparisonText('平时专柜四五百，今天只收29.9元', ['price']), true);
  assert.equal(isPriceComparisonText('普通黑色很百搭', ['core']), false);

  const tiers = classifyCoreTiers([
    { id: 'p1', text: '专利重组胶原蛋白成分抗皱实测效果好', details: { composition: { roles: ['core'] } } },
    { id: 's1', text: '黑白两个颜色小个子高个子都百搭', details: { composition: { roles: ['core'] } } },
    { id: 's2', text: '加厚包边走线耐脏好清洗', details: { composition: { roles: ['core'] } } },
  ]);
  assert.equal(tiers.get('p1'), 'primary');
  assert.equal(tiers.get('s2'), 'secondary');
});

test('lightweight-visual-tags extracts deterministic FFmpeg keyframe tags, caches them cleanly, and scores transitions', async (t) => {
  await mkdir(verifyTmpRoot, { recursive: true });
  const workDir = await mkdtemp(join(verifyTmpRoot, 'visual-tags-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  await mkdir(join(workDir, 'assets'), { recursive: true });
  const videoPath = join(workDir, 'assets', 'synthetic.mp4');

  // Generate 3s synthetic test video cleanly via FFmpeg
  await execFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x280:rate=15:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    videoPath,
  ]);

  const candidates = [
    { id: 'v1', startMs: 100, endMs: 1200 },
    { id: 'v2', startMs: 1300, endMs: 2800 },
  ];
  const extracted = await extractLightweightVisualTags(workDir, { id: 's-vis', assetPath: 'assets/synthetic.mp4' }, candidates);
  assert.equal(extracted.version, LIGHTWEIGHT_VISUAL_TAGS_VERSION);
  assert.equal(extracted.status, 'complete');
  assert.ok(['closeup', 'medium', 'wide'].includes(extracted.tags.v1.shotScale));
  assert.match(extracted.tags.v1.startSig, /^[0-9a-f]{16}$/);
  assert.equal(extracted.tags.v1.sampleTimesMs.length, 3);

  // Cache hit works even when extractFrame throws
  const cached = await extractLightweightVisualTags(workDir, { id: 's-vis', assetPath: 'assets/synthetic.mp4' }, candidates, {
    extractFrame: async () => { throw new Error('should hit disk cache'); },
  });
  assert.deepEqual(cached, extracted);

  // Synthetic center-heavy closeup vs flat medium transition scoring
  const flatBuf = Buffer.alloc(32 * 56, 128);
  const closeupBuf = Buffer.alloc(32 * 56, 128);
  for (let y = 16; y < 40; y++) {
    for (let x = 10; x < 22; x++) {
      closeupBuf[y * 32 + x] = (x + y) % 2 === 0 ? 240 : 16;
    }
  }
  const closeupFeat = computeFrameFeatures(closeupBuf, closeupBuf, closeupBuf);
  const flatFeat = computeFrameFeatures(flatBuf, flatBuf, flatBuf);
  assert.equal(closeupFeat.shotScale, 'closeup');
  assert.equal(closeupFeat.actionDemo, true);
  assert.equal(signatureSimilarity(closeupFeat.midSig, closeupFeat.midSig), 1);

  const smoothScore = scoreVisualTransition(
    { sourceId: 's', startMs: 1000, endMs: 4000, visualTag: flatFeat },
    { sourceId: 's', startMs: 4500, endMs: 9000, visualTag: closeupFeat },
  );
  const jarringScore = scoreVisualTransition(
    { sourceId: 's', startMs: 1000, endMs: 4000, visualTag: { ...flatFeat, shotScale: 'medium', endSig: '0000000000000000' } },
    { sourceId: 's', startMs: 60000, endMs: 65000, visualTag: { ...flatFeat, shotScale: 'medium', startSig: 'ffffffffffffffff' } },
  );
  assert.ok(smoothScore > jarringScore, `expected smooth (${smoothScore}) > jarring (${jarringScore})`);
  assert.ok(scorePlanVisualContinuity([{ startMs: 0, endMs: 3000, visualTag: flatFeat }, { startMs: 3500, endMs: 7000, visualTag: closeupFeat }]) > 60);
});

test('v12 editor-grade rules enforce Golden 5-Stage order, optional intro, block-level core reordering, and forbid misplaced intro / interleaved jump', () => {
  const input = makeEditorGradeFixture();

  // Order inspection allows price-comparison + purchase combo as an opening in editorGradeRules
  const orderInspected = inspectAiOrderInput({ ...input.engineInput, editorGradeRules: true, flexibleClosing: true });
  assert.ok(orderInspected.openingIds.includes('c0'), 'price comparison opening c0 accepted');
  assert.ok(orderInspected.openingIds.includes('c8'), 'price comparison emotion hook c8 accepted');

  // Verify request payload advertises Golden 5-Stage v12 rules & enriched tags
  const reqBody = JSON.parse(createAiStructureRequest(input, { version: 'ai-structure-plans-v12' }).input);
  assert.equal(reqBody.rules.optionalIntro, true);
  assert.equal(reqBody.rules.goldenFiveStageOrder, true);
  assert.equal(reqBody.rules.forbidMisplacedIntro, true);
  assert.equal(reqBody.rules.forbidInterleavedTimeJump, true);
  assert.equal(reqBody.rules.minDurationMs, 20000);
  assert.equal(reqBody.rules.maxDurationMs, 40000);
  assert.equal(reqBody.rules.allowShorterWhenMaterialLimited, true);
  assert.equal(reqBody.units.find((u) => u.id === 'c8')?.emotionHook, true);
  assert.equal(reqBody.units.find((u) => u.id === 'c0')?.priceComparison, true);
  assert.equal(reqBody.units.find((u) => u.id === 'c3')?.coreTier, 'primary');
  assert.equal(reqBody.units.find((u) => u.id === 'c5')?.coreTier, 'secondary');

  // 1) Valid 3 variants for hook c0 (both primary-plus-secondary & secondary-multi, optional intro, <=35% overlap):
  const planA = ['c0', 'c3', 'c5', 'c9'];
  const planB = ['c0', 'c2', 'c11', 'c12', 'c10', 'c14'];
  const planC = ['c0', 'c4', 'c6', 'c7', 'c13', 'c15'];
  const okRes = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [planA, planB, planC],
  });
  assert.equal(okRes.plans.length, 3, `expected all 3 variants accepted; issues=${JSON.stringify(okRes.issues)}`);
  assert.ok(okRes.plans.some((p) => p.hasIntro === false && p.priceEarly === true));
  assert.ok(okRes.plans.some((p) => p.hasIntro === true && p.fissionRole === 'primary-plus-secondary'));
  assert.ok(okRes.plans.some((p) => p.fissionRole === 'secondary-multi'));

  // 2) No artificial 2+1 fission ban: a 3rd primary-plus-secondary plan with disjoint blocks passes cleanly
  const multiPrimaryOk = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [planA, planB, ['c0', 'c4', 'c11', 'c13', 'c15']],
  });
  assert.equal(multiPrimaryOk.plans.length, 3, `no primary ban; issues=${JSON.stringify(multiPrimaryOk.issues)}`);
  assert.equal(multiPrimaryOk.issues.some((i) => i.code === 'AI_FISSION_QUOTA_MISMATCH'), false);

  // 3) Opening hook may jump-cut from late raw timestamp (c8@90000ms), and distinct selling-point blocks may reorder (c5@39s -> c3@22s)
  const lateHookValid = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c8', 'c3', 'c5', 'c6', 'c9']],
  });
  assert.equal(lateHookValid.plans.length, 1, `late hook with body must pass: ${JSON.stringify(lateHookValid.issues)}`);

  const reorderedBlocksOk = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c8', 'c5', 'c3', 'c9']],
  });
  assert.equal(reorderedBlocksOk.plans.length, 1, `distinct selling-point block reordering (c5@39s -> c3@22s) must pass: ${JSON.stringify(reorderedBlocksOk.issues)}`);

  // 4) Misplaced pure intro after core -> AI_MISPLACED_INTRO; Stage 4 offer/price placed before Stage 3 core -> AI_MISPLACED_OFFER_OR_PRICE
  const misplacedIntro = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c8', 'c3', 'c2', 'c9']],
  });
  assert.equal(misplacedIntro.plans.length, 0);
  assert.ok(misplacedIntro.issues.some((i) => i.code === 'AI_MISPLACED_INTRO'));

  const misplacedOffer = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c8', 'c2', 'c10', 'c11', 'c12', 'c14']],
  });
  assert.equal(misplacedOffer.plans.length, 0);
  assert.ok(misplacedOffer.issues.some((i) => i.code === 'AI_MISPLACED_OFFER_OR_PRICE'));

  // 5) v11 backward compatibility: intro-free is NOT accepted in v11, and out-of-order mid-body remains allowed in v11
  const v11NoIntro = validateAiStructureResponse(input, {
    schema: 'ai-structure-plans-v11',
    prices: editorPrices,
    plans: [['c8', 'c5', 'c3', 'c9']],
  });
  assert.ok(v11NoIntro.issues.some((i) => i.code === 'AI_REQUIRED_CONTENT'));
  const v11ReversedValid = validateAiStructureResponse(input, {
    schema: 'ai-structure-plans-v11',
    prices: editorPrices,
    plans: [['c8', 'c2', 'c5', 'c3', 'c9']],
  });
  assert.equal(v11ReversedValid.plans.length, 1, `v11 reversed mid-body with intro must stay accepted: ${JSON.stringify(v11ReversedValid.issues)}`);
});

test('Codex audit regressions: additions across sliced transcript ranges, partial visual tag caching, ASR-emotion wordTrim, strict 2+1 structure, shared hash isolation, and mixed core+purchase chronology', async (t) => {
  // 1) productTranscriptRange preserves additions on full cues and emotion/events/additions on sliced boundary cues
  const transcript = {
    cues: [
      { startMs: 0, endMs: 1000, text: '老铁你看', emotion: 'excited', events: ['exclamation'], additions: { speechRate: 1.1 } },
      { startMs: 1000, endMs: 3000, text: '全羊毛自发热', emotion: 'happy', events: ['cheering'], additions: { speechRate: 1.25 } },
    ],
    words: [
      { startMs: 0, endMs: 500, text: '老铁' },
      { startMs: 500, endMs: 1000, text: '你看' },
      { startMs: 1000, endMs: 2000, text: '全羊毛' },
      { startMs: 2000, endMs: 3000, text: '自发热' },
    ],
  };
  const ranged = productTranscriptRange(transcript, { startMs: 500, endMs: 3000 }, 3000);
  assert.equal(ranged.segments.length, 2);
  assert.equal(ranged.segments[0].text, '你看');
  assert.equal(ranged.segments[0].emotion, 'excited');
  assert.deepEqual(ranged.segments[0].events, ['exclamation']);
  assert.deepEqual(ranged.segments[0].additions, { speechRate: 1.1 });
  assert.deepEqual(ranged.segments[1].additions, { speechRate: 1.25 });

  // 2) lightweight-visual-tags never marks or caches partial failures as complete
  await mkdir(verifyTmpRoot, { recursive: true });
  const workDir = await mkdtemp(join(verifyTmpRoot, 'partial-vis-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  await mkdir(join(workDir, 'assets'), { recursive: true });
  await writeFile(join(workDir, 'assets', 'dummy.mp4'), Buffer.from('0000'));
  let failSecond = true;
  const fakeBuf = Buffer.alloc(32 * 56, 90);
  const partialRes = await extractLightweightVisualTags(
    workDir,
    { id: 's-partial', assetPath: 'assets/dummy.mp4' },
    [{ id: 'a', startMs: 0, endMs: 1000 }, { id: 'b', startMs: 1000, endMs: 2000 }],
    {
      extractFrame: async (_p, timeSec) => {
        if (failSecond && timeSec >= 1) throw new Error('transient decode fail');
        return fakeBuf;
      },
    },
  );
  assert.equal(partialRes.status, 'partial');
  assert.ok(partialRes.tags.a && !partialRes.tags.b);
  const cacheDir = join(workDir, '.film', 'lightweight-visual-tags');
  const cacheEntriesAfterPartial = await readdir(cacheDir).catch(() => []);
  assert.equal(cacheEntriesAfterPartial.length, 0, 'partial result must not write disk cache');

  const abortCtrl = new AbortController();
  const abortedRes = await extractLightweightVisualTags(
    workDir,
    { id: 's-partial', assetPath: 'assets/dummy.mp4' },
    [{ id: 'a', startMs: 0, endMs: 1000 }, { id: 'b', startMs: 1000, endMs: 2000 }],
    {
      concurrency: 1,
      signal: abortCtrl.signal,
      extractFrame: async (_p, timeSec) => {
        if (timeSec < 1) {
          abortCtrl.abort();
          return fakeBuf;
        }
        return fakeBuf;
      },
    },
  );
  assert.equal(abortedRes.status, 'partial');
  const cacheEntriesAfterAbort = await readdir(cacheDir).catch(() => []);
  assert.equal(cacheEntriesAfterAbort.length, 0, 'aborted extraction must not write disk cache');

  failSecond = false;
  const completedRes = await extractLightweightVisualTags(
    workDir,
    { id: 's-partial', assetPath: 'assets/dummy.mp4' },
    [{ id: 'a', startMs: 0, endMs: 1000 }, { id: 'b', startMs: 1000, endMs: 2000 }],
    { extractFrame: async () => fakeBuf },
  );
  assert.equal(completedRes.status, 'complete');
  assert.ok(completedRes.tags.a && completedRes.tags.b);
  assert.equal((await readdir(cacheDir)).length, 1, 'complete extraction persists disk cache');

  // 3) computeWordLevelTrim protects ASR emotion/event lines even without text keywords
  const protectedWordTrim = computeWordLevelTrim(
    [{ startMs: 1000, endMs: 4000, text: '家人们这个面料很舒服啊', emotion: 'excited', events: ['exclamation'] }],
    [
      { text: '家人们', startMs: 1000, endMs: 1500 },
      { text: '这个面料很舒服', startMs: 1500, endMs: 3500 },
      { text: '啊', startMs: 3500, endMs: 4000 },
    ],
  );
  assert.equal(protectedWordTrim, null);

  // 4) Golden 5-Stage Skeleton: intro placement (AI_MISPLACED_INTRO), block reordering vs interleaved jumping (AI_INTERLEAVED_TIME_JUMP),
  //    zero-purchase smart fallback, incomplete/short-material skipping, and closing purchase flexibility
  const input = makeEditorGradeFixture();
  const baseValid5Stage = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [
      ['c0', 'c2', 'c3', 'c9'], // hook -> intro -> core -> purchase
      ['c0', 'c5', 'c6', 'c14'], // hook -> (no intro) -> cores -> purchase
    ],
  });
  assert.equal(baseValid5Stage.plans.length, 2, `optional intro & flexible cores must pass: ${JSON.stringify(baseValid5Stage.issues)}`);

  const introAfterCore = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c3', 'c2', 'c9']],
  });
  assert.equal(introAfterCore.plans.length, 0);
  assert.ok(introAfterCore.issues.some((i) => i.code === 'AI_MISPLACED_INTRO'));

  // Intra-block & interleaved time jump check:
  // A1(22-25s, cue [3,3]), A2(26-29s, cue [4,4]) form one block; B(60-65s, cue [10,10]) & C(85-90s, cue [15,15]) are separate blocks.
  const blockFix = makeEditorGradeFixture();
  blockFix.engineInput.scope.endMs = 260000;
  const bc0 = blockFix.engineInput.cues.length;
  blockFix.engineInput.cues.push(
    { startMs: 175000, endMs: 178500, text: '美利奴全羊毛第一句' },
    { startMs: 179500, endMs: 183500, text: '美利奴全羊毛第二句紧接着讲透气' },
    { startMs: 210000, endMs: 216000, text: '包边走线防风领口细节' },
    { startMs: 240000, endMs: 246000, text: '多场景通勤约会都能穿' },
  );
  if (Array.isArray(blockFix.engineInput.cueIndices)) {
    blockFix.engineInput.cueIndices.push(bc0, bc0 + 1, bc0 + 2, bc0 + 3);
  }
  blockFix.engineInput.candidates.push(
    { id: 'blkA1', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 175000, endMs: 178500, text: '美利奴全羊毛第一句', cueRange: [bc0, bc0], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'primary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'blkA2', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 179500, endMs: 183500, text: '美利奴全羊毛第二句紧接着讲透气', cueRange: [bc0 + 1, bc0 + 1], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'primary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'blkB', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 210000, endMs: 216000, text: '包边走线防风领口细节', cueRange: [bc0 + 2, bc0 + 2], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'secondary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'blkC', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 240000, endMs: 246000, text: '多场景通勤约会都能穿', cueRange: [bc0 + 3, bc0 + 3], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'secondary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
  );
  // Distinct block reordering (blkB@210s -> blkA1@175s -> blkA2@179.5s -> blkC@240s) PASSES
  const reorderBlocksPass = validateAiStructureResponse(blockFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'blkB', 'blkA1', 'blkA2', 'blkC', 'c9']],
  });
  assert.equal(reorderBlocksPass.plans.length, 1, `block reordering must pass: ${JSON.stringify(reorderBlocksPass.issues)}`);
  // Interleaved A1 -> B -> A2 MUST fail with AI_INTERLEAVED_TIME_JUMP
  const interleavedFail = validateAiStructureResponse(blockFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'blkA1', 'blkB', 'blkA2', 'c9']],
  });
  assert.equal(interleavedFail.plans.length, 0);
  assert.ok(interleavedFail.issues.some((i) => i.code === 'AI_INTERLEAVED_TIME_JUMP'));
  // Intra-block reverse A2 -> A1 MUST fail with AI_INTERLEAVED_TIME_JUMP
  const intraReverseFail = validateAiStructureResponse(blockFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'blkA2', 'blkA1', 'c9']],
  });
  assert.equal(intraReverseFail.plans.length, 0);
  assert.ok(intraReverseFail.issues.some((i) => i.code === 'AI_INTERLEAVED_TIME_JUMP'));

  // Adjacent distinct selling points (<= 3s apart) reorder cleanly without false intra-block reversal,
  // while adjacent interleaved A1 -> B -> A2 (within <=20s sharing topic bigrams) is rejected with AI_INTERLEAVED_TIME_JUMP
  const adjBlockFix = makeEditorGradeFixture();
  adjBlockFix.engineInput.scope.endMs = 220000;
  const ac0 = adjBlockFix.engineInput.cues.length;
  adjBlockFix.engineInput.cues.push(
    { startMs: 170000, endMs: 173000, text: '美丽诺全羊毛面料保暖锁温。' },
    { startMs: 174000, endMs: 177000, text: '主推黑白米三色百搭显瘦。' },
    { startMs: 178000, endMs: 181000, text: '美丽诺全羊毛贴身穿不扎皮肤。' },
  );
  if (Array.isArray(adjBlockFix.engineInput.cueIndices)) {
    adjBlockFix.engineInput.cueIndices.push(ac0, ac0 + 1, ac0 + 2);
  }
  adjBlockFix.engineInput.candidates.push(
    { id: 'adjA1', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 170000, endMs: 173000, text: '美丽诺全羊毛面料保暖锁温。', cueRange: [ac0, ac0], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'primary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'adjB', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 174000, endMs: 177000, text: '主推黑白米三色百搭显瘦。', cueRange: [ac0 + 1, ac0 + 1], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'secondary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'adjA2', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 178000, endMs: 181000, text: '美丽诺全羊毛贴身穿不扎皮肤。', cueRange: [ac0 + 2, ac0 + 2], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'primary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
  );
  const adjReorderOk = validateAiStructureResponse(adjBlockFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'adjB', 'adjA1', 'adjA2', 'c9']],
  });
  assert.equal(adjReorderOk.plans.length, 1, `adjacent distinct blocks (B@174s -> A@170s) must reorder cleanly: ${JSON.stringify(adjReorderOk.issues)}`);
  const adjInterleavedFail = validateAiStructureResponse(adjBlockFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'adjA1', 'adjB', 'adjA2', 'c9']],
  });
  assert.equal(adjInterleavedFail.plans.length, 0);
  assert.ok(adjInterleavedFail.issues.some((i) => i.code === 'AI_INTERLEAVED_TIME_JUMP'), 'adjacent interleaved A1 -> B -> A2 must fail');

  // Zero valid host purchase (only offscreen_assistant / head_down_reject purchases) -> automatically skips AI_MISSING_CLOSING_PURCHASE
  // and closes cleanly with verified offer/current price, or core when neither exists
  const zeroPurchaseOfferFix = makeEditorGradeFixture();
  for (const cand of zeroPurchaseOfferFix.engineInput.candidates) {
    if (cand.details?.composition?.roles?.includes('purchase')) {
      cand.details.composition.speakerRole = 'offscreen_assistant';
      cand.details.composition.status = 'pending';
    }
  }
  const zeroPurchaseOfferOk = validateAiStructureResponse(zeroPurchaseOfferFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c2', 'c3', 'c10']], // ends with offer c10
  });
  assert.equal(zeroPurchaseOfferOk.plans.length, 1, `zero valid purchase must fall back to offer/price: ${JSON.stringify(zeroPurchaseOfferOk.issues)}`);
  assert.equal(zeroPurchaseOfferOk.issues.some((i) => i.code === 'AI_MISSING_CLOSING_PURCHASE'), false);

  // When zero valid purchase & zero post-hook offer/current price, closing with core succeeds; incomplete product plans:[] succeeds
  const zeroPurchaseCoreOnly = structuredClone(zeroPurchaseOfferFix);
  zeroPurchaseCoreOnly.engineInput.candidates = zeroPurchaseCoreOnly.engineInput.candidates.filter(
    (c) => c.id === 'c0' || (!c.details.composition.roles.includes('offer') && !c.details.composition.roles.includes('price')),
  );
  const zeroCoreRes = validateAiStructureResponse(zeroPurchaseCoreOnly, {
    schema: AI_STRUCTURE_VERSION,
    prices: [{ id: 'c0', kind: 'current', evidence: [0] }],
    plans: [['c0', 'c2', 'c3', 'c5']],
  });
  assert.equal(zeroCoreRes.plans.length, 1, `zero purchase + no post-hook offer/price closes on core: ${JSON.stringify(zeroCoreRes.issues)}`);
  const incompleteEmptyRes = validateAiStructureResponse(zeroPurchaseOfferFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [],
  });
  assert.equal(incompleteEmptyRes.plans.length, 0);
  assert.equal(incompleteEmptyRes.issues.length, 0);

  // Short-material product (< 30s, e.g. 14s source) passes cleanly without artificial padding
  const shortMatOk = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c3', 'c9']], // 5s + 9s + 4s = 18s (13.8s @1.3x)
  });
  assert.equal(shortMatOk.plans.length, 1, `short-material plan <30s must pass without padding: ${JSON.stringify(shortMatOk.issues)}`);

  // 5) Shared request & inputHash remain invariant when candidates lack details.visualTag and lightVisualTags differ;
  //    historical v11 inputHash matches bit-for-bit without localVisualHash, while local mode honors localVisualHash
  const stripVisualTag = (base) => {
    const clone = structuredClone(base);
    for (const c of clone.engineInput.candidates) delete c.details.visualTag;
    return clone;
  };
  const sharedBase = stripVisualTag(input);
  const sharedA = { ...sharedBase, visibility: 'shared', lightVisualTags: { c0: { shotScale: 'closeup', actionDemo: true, productCloseup: true } } };
  const sharedB = { ...sharedBase, visibility: 'shared', lightVisualTags: { c0: { shotScale: 'wide', actionDemo: false, productCloseup: false } } };
  const reqSharedA = createAiStructureRequest(sharedA, { version: 'ai-structure-plans-v12' });
  const reqSharedB = createAiStructureRequest(sharedB, { version: 'ai-structure-plans-v12' });
  assert.deepEqual(reqSharedA, reqSharedB);
  assert.equal(JSON.parse(reqSharedA.input).units.find((u) => u.id === 'c0')?.visualTag, undefined);
  assert.equal(
    inspectAiPricedInput(flexibleInput(sharedA, AI_STRUCTURE_VERSION).engineInput).inputHash,
    inspectAiPricedInput(flexibleInput(sharedB, AI_STRUCTURE_VERSION).engineInput).inputHash,
  );
  // Local mode picks up lightVisualTags when candidate.details.visualTag is absent
  const localReqWithTags = JSON.parse(createAiStructureRequest({ ...sharedBase, visibility: 'local', lightVisualTags: { c0: { shotScale: 'closeup', actionDemo: true, productCloseup: true } } }, { version: 'ai-structure-plans-v12' }).input);
  assert.equal(localReqWithTags.units.find((u) => u.id === 'c0')?.visualTag?.shotScale, 'closeup');
  // Historical v11 inputHash when localVisualHash is absent matches an explicit unset engineInput bit-for-bit
  const v11Unset = inspectAiPricedInput(flexibleInput(sharedBase, 'ai-structure-plans-v11').engineInput).inputHash;
  const v11WithNullExplicit = inspectAiPricedInput(flexibleInput({ ...sharedBase, engineInput: { ...sharedBase.engineInput, localVisualHash: undefined } }, 'ai-structure-plans-v11').engineInput).inputHash;
  assert.equal(v11Unset, v11WithNullExplicit);
  const localHashA = inspectAiPricedInput(flexibleInput({ ...sharedBase, engineInput: { ...sharedBase.engineInput, localVisualHash: 'aaa' } }, AI_STRUCTURE_VERSION).engineInput).inputHash;
  const localHashB = inspectAiPricedInput(flexibleInput({ ...sharedBase, engineInput: { ...sharedBase.engineInput, localVisualHash: 'bbb' } }, AI_STRUCTURE_VERSION).engineInput).inputHash;
  assert.notEqual(localHashA, localHashB);

  // 6) Closing purchase at an earlier raw timestamp is allowed under Golden 5-Stage Skeleton
  const flexibleClosingInput = makeEditorGradeFixture();
  flexibleClosingInput.engineInput.candidates[9].details.composition.roles = ['core', 'purchase'];
  flexibleClosingInput.engineInput.candidates[9].details.composition.coreTier = 'secondary';
  flexibleClosingInput.engineInput.candidates[9].startMs = 40000;
  flexibleClosingInput.engineInput.candidates[9].endMs = 46500;
  flexibleClosingInput.engineInput.cues[9].startMs = 40000;
  flexibleClosingInput.engineInput.cues[9].endMs = 46500;
  const flexClosingOk = validateAiStructureResponse(flexibleClosingInput, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c2', 'c3', 'c6', 'c9']],
  });
  assert.equal(flexClosingOk.plans.length, 1, `closing purchase at earlier timestamp must pass under Golden 5-Stage: ${JSON.stringify(flexClosingOk.issues)}`);
});

test('Doubao 2.0 ASR enhanced parameters: speech_rate, volume, speaker diarization, enable_ddc: false, project product hotwords, graceful fallback, and acoustic/assistant ranking', async (t) => {
  // 1) Strict request lock & out-of-the-box 2.0 default vs explicit flash fallback
  const stdDefaultBody = buildDoubaoRequestBody(resolveDoubaoAsrConfig(), { audioBase64: 'AAAA', audioFormat: 'mp3', productNames: ['全羊毛马甲'] });
  assert.equal(stdDefaultBody.request.enable_ddc, false);
  assert.equal(stdDefaultBody.request.enable_itn, true);
  assert.equal(stdDefaultBody.request.enable_speaker_info, true);
  assert.equal(stdDefaultBody.request.enable_emotion_detection, true);
  assert.equal(stdDefaultBody.request.show_speech_rate, true);
  assert.equal(stdDefaultBody.request.show_volume, true);

  const flashBody = buildDoubaoRequestBody(resolveDoubaoAsrConfig({ mode: 'flash' }), { audioBase64: 'AAAA', audioFormat: 'mp3', productNames: ['全羊毛马甲'] });
  assert.equal(flashBody.request.enable_ddc, false);
  assert.equal(flashBody.request.enable_itn, true);
  assert.equal(Object.hasOwn(flashBody.request, 'enable_speaker_info'), false);
  assert.equal(Object.hasOwn(flashBody.request, 'show_speech_rate'), false);
  assert.equal(Object.hasOwn(flashBody.request, 'show_volume'), false);
  assert.equal(Object.hasOwn(flashBody.request, 'corpus'), false);

  const mergedWords = mergeHotwords('防脱洗发水, 美丽诺', ['全羊毛马甲', '防脱洗发水', '  ']);
  assert.deepEqual(mergedWords, ['防脱洗发水', '美丽诺', '全羊毛马甲']);

  const stdWithProducts = buildDoubaoRequestBody(
    resolveDoubaoAsrConfig({ mode: 'standard', enableEmotion: true, hotwords: '抗起球' }),
    { audioBase64: 'AAAA', audioFormat: 'mp3', productNames: ['美丽诺全羊毛马甲', '抗起球'] },
  );
  assert.equal(stdWithProducts.request.enable_emotion_detection, true);
  assert.equal(stdWithProducts.request.show_speech_rate, true);
  assert.equal(stdWithProducts.request.show_volume, true);
  assert.equal(stdWithProducts.request.enable_speaker_info, true);
  assert.equal(stdWithProducts.request.enable_ddc, false);
  assert.equal(stdWithProducts.request.enable_itn, true);
  assert.deepEqual(JSON.parse(stdWithProducts.request.corpus.context), {
    hotwords: [{ word: '抗起球' }, { word: '美丽诺全羊毛马甲' }],
  });

  // 2) Metadata propagation for speaker, volume, speechRate through doubaoResult -> seams -> productTranscriptRange (full + sliced)
  const parsed20 = doubaoResult({
    audio_info: { duration: 10000 },
    result: {
      text: '扣个1全羊毛29块9',
      utterances: [
        {
          text: '老铁们扣个1',
          start_time: 0,
          end_time: 1200,
          additions: { speaker: 'speaker_1', speech_rate: 3.1, volume: -20.5 },
          words: [{ text: '老铁们', start_time: 0, end_time: 600 }, { text: '扣个1', start_time: 600, end_time: 1200 }],
        },
        {
          text: '269改价29块9手速快点',
          start_time: 1500,
          end_time: 5000,
          additions: { speaker: 'speaker_0', emotion: 'excited', speech_rate: 6.2, volume: -7.5, events: ['exclamation'] },
          words: [{ text: '269改价', start_time: 1500, end_time: 2600 }, { text: '29块9手速快点', start_time: 2600, end_time: 5000 }],
        },
      ],
    },
  }, '20000000');
  assert.equal(parsed20.cues[0].speaker, 'speaker_1');
  assert.equal(parsed20.cues[0].volume, -20.5);
  assert.equal(parsed20.cues[1].speaker, 'speaker_0');
  assert.equal(parsed20.cues[1].speechRate, 6.2);
  assert.equal(parsed20.cues[1].volume, -7.5);

  const seamRes = inspectAudioSeams([
    { id: 's0', startMs: 0, endMs: 6000, coreStartMs: 0, coreEndMs: 5500, cues: parsed20.cues, words: [] },
    { id: 's1', startMs: 5200, endMs: 10000, coreStartMs: 5500, coreEndMs: 10000, cues: [{ text: '一号链接马上下单', startMs: 600, endMs: 2800, speaker: 'speaker_0', volume: -10.0, speechRate: 5.5 }], words: [] },
  ], 10000);
  const seamShout = seamRes.outside.find((c) => c.text.includes('269'));
  assert.equal(seamShout?.speaker, 'speaker_0');
  assert.equal(seamShout?.volume, -7.5);
  assert.equal(seamShout?.speechRate, 6.2);

  const slicedRange = productTranscriptRange({
    cues: parsed20.cues,
    words: parsed20.rawWords.map((w) => ({ text: w.text, startMs: w.start_time, endMs: w.end_time })),
  }, { startMs: 600, endMs: 5000 }, 5000);
  assert.equal(slicedRange.segments[0].text, '扣个1');
  assert.equal(slicedRange.segments[0].speaker, 'speaker_1');
  assert.equal(slicedRange.segments[1].speaker, 'speaker_0');
  assert.equal(slicedRange.segments[1].volume, -7.5);
  assert.equal(slicedRange.segments[1].speechRate, 6.2);

  // 3) Graceful submit-stage degradation on 45000001 / HTTP 400 with new providerRequestId while keeping outer requestId
  const submitCalls = [];
  const degradeServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    submitCalls.push({ url: req.url, reqId: req.headers['x-api-request-id'], body });
    if (req.url === '/submit') {
      if (submitCalls.length === 1) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '45000001', 'X-Api-Message': 'unsupported optional flags' }).end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end('{}');
      return;
    }
    if (req.url === '/query') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end(JSON.stringify({
        audio_info: { duration: 3000 },
        result: { text: '降级转写成功', utterances: [{ text: '降级转写成功', start_time: 100, end_time: 2100, words: [{ text: '降级转写成功', start_time: 100, end_time: 2100 }] }] },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => degradeServer.listen(0, '127.0.0.1', r));
  t.after(() => degradeServer.close());
  const { port: degradePort } = degradeServer.address();

  const outerReqId = '33333333-4444-4555-8666-777777777777';
  const degradedOut = await doubao.run('asr', {
    src: 'clip.mp3',
    requestId: outerReqId,
    productNames: ['防脱洗发水'],
    asrConfig: resolveDoubaoAsrConfig({
      mode: 'standard',
      enableEmotion: true,
      submitEndpoint: `http://127.0.0.1:${degradePort}/submit`,
      queryEndpoint: `http://127.0.0.1:${degradePort}/query`,
    }),
  }, {
    key: 'synthetic-key',
    signal: new AbortController().signal,
    fastPollIntervalMs: 5,
    slowPollIntervalMs: 5,
    read: async () => Buffer.from('ID3-test-audio'),
    onResponse: async () => {},
  });
  assert.equal(submitCalls.filter((c) => c.url === '/submit').length, 2);
  assert.equal(submitCalls[0].body.request.enable_speaker_info, true);
  assert.equal(submitCalls[1].body.request.enable_ddc, false);
  assert.equal(submitCalls[1].body.request.enable_speaker_info, undefined);
  assert.equal(submitCalls[1].body.request.corpus, undefined);
  assert.notEqual(submitCalls[1].reqId, outerReqId);
  assert.equal(submitCalls[2].reqId, submitCalls[1].reqId);
  assert.equal(degradedOut.receipt.requestId, outerReqId);
  assert.equal(degradedOut.receipt.degradedExtensions, true);

  // Never degrades on HTTP 402/429/5xx (even with 45000001 status header) or HTTP 400 with 20000000 acceptance
  let billingHits = 0;
  const billingServer = createServer((_req, res) => {
    billingHits += 1;
    res.writeHead(402, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '45000001' }).end('{}');
  });
  await new Promise((r) => billingServer.listen(0, '127.0.0.1', r));
  t.after(() => billingServer.close());
  await assert.rejects(
    doubao.run('asr', {
      src: 'clip.mp3',
      requestId: outerReqId,
      asrConfig: resolveDoubaoAsrConfig({ mode: 'standard', enableEmotion: true, submitEndpoint: `http://127.0.0.1:${billingServer.address().port}/submit` }),
    }, { key: 'k', signal: new AbortController().signal, read: async () => Buffer.from('ID3-test') }),
    /balance/i,
  );
  assert.equal(billingHits, 1, '402 with 45000001 status header must never trigger a fallback retry');

  let acceptedBadHttpHits = 0;
  const acceptedBadHttpServer = createServer((_req, res) => {
    acceptedBadHttpHits += 1;
    res.writeHead(400, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end('{}');
  });
  await new Promise((r) => acceptedBadHttpServer.listen(0, '127.0.0.1', r));
  t.after(() => acceptedBadHttpServer.close());
  await assert.rejects(
    doubao.run('asr', {
      src: 'clip.mp3',
      requestId: outerReqId,
      asrConfig: resolveDoubaoAsrConfig({ mode: 'standard', enableEmotion: true, submitEndpoint: `http://127.0.0.1:${acceptedBadHttpServer.address().port}/submit` }),
    }, { key: 'k', signal: new AbortController().signal, read: async () => Buffer.from('ID3-test') }),
    /submit HTTP 400/,
  );
  assert.equal(acceptedBadHttpHits, 1, 'HTTP 400 with status 20000000 must never retry');

  // structureTranscriptHash invalidates when Doubao 2.0 metadata changes while keeping plain hashes unchanged
  const plainHash = structureTranscriptHash({ cues: [{ startMs: 0, endMs: 1000, text: '测试' }], words: [] });
  const enrichedHash = structureTranscriptHash({ cues: [{ startMs: 0, endMs: 1000, text: '测试', speaker: 'spk_crew', volume: -10, speechRate: 5.5 }], words: [] });
  assert.notEqual(plainHash, enrichedHash);

  // 4) Speaker diarization identifies host vs offscreen assistant, marks assistant pending & blocks in order inspection
  const diarizedCues = [
    { startMs: 0, endMs: 12000, text: '平时专柜四五百，这个美丽诺全羊毛今天破价只收29块9', speaker: 'spk_host', volume: -19, speechRate: 3.4 },
    { startMs: 12000, endMs: 24000, text: '采用百分百美丽诺全羊毛，抗起球自发热非常保暖', speaker: 'spk_host', volume: -18, speechRate: 3.5 },
    { startMs: 24000, endMs: 36000, text: '黑白米三个主推色百搭显瘦，洗后不缩水', speaker: 'spk_host', volume: -18, speechRate: 3.6 },
    { startMs: 36000, endMs: 38000, text: '扣个1换好电池了321上链接', speaker: 'spk_crew', volume: -22, speechRate: 3.2 },
    { startMs: 38000, endMs: 46000, text: '原价269今天疯狂破价29块9，只留前二十单现在立刻一号链接抢', speaker: 'spk_host', volume: -8, speechRate: 5.8, emotion: 'excited', events: ['exclamation'] },
  ];
  const spkStats = analyzeSpeakers(diarizedCues);
  assert.equal(spkStats.enabled, true);
  assert.equal(spkStats.primarySpeaker, 'spk_host');
  assert.ok(spkStats.offscreenSpeakers.has('spk_crew'));
  assert.equal(classifyCandidateSpeaker([diarizedCues[0]], spkStats)?.speakerRole, 'host');
  assert.equal(classifyCandidateSpeaker([diarizedCues[3]], spkStats)?.speakerRole, 'offscreen_assistant');

  const acousticSurged = analyzeAcousticIntensity([diarizedCues[4]], diarizedCues);
  assert.equal(acousticSurged.highVolume, true);
  assert.equal(acousticSurged.fastSpeechRate, true);
  assert.equal(acousticSurged.acousticBoost, 35);

  // Single-speaker safe fallback
  assert.equal(analyzeSpeakers([{ startMs: 0, endMs: 3000, text: '测试' }]).enabled, false);

  const analyzed = await analyzeTextStructure({
    sourceId: 's-diar',
    productId: 'p-diar',
    intervalId: 'i-diar',
    cues: diarizedCues,
    rangeStartMs: 0,
    rangeEndMs: 46000,
    speakerStats: spkStats,
    baselineCues: diarizedCues,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['价格机制', '钩子'], price: { kind: 'current', evidence: [0] }, subject: { kind: 'self', evidence: [0] }, opening: { group: '价格开场', followup: '接卖点' } },
        { firstCue: 3, lastCue: 3, tags: ['钩子'], subject: { kind: 'self', evidence: [3] }, opening: { group: '杂音误选', followup: '不能进成片' } },
        { firstCue: 4, lastCue: 4, tags: ['价格机制', '逼单'], price: { kind: 'current', evidence: [4] }, subject: { kind: 'self', evidence: [4] }, opening: { group: '呐喊破价钩子', followup: '接卖点' } },
      ],
      issues: [],
    }),
  });
  const assistantCand = analyzed.candidates.find((c) => c.cueRange[0] === 3);
  const shoutCand = analyzed.candidates.find((c) => c.cueRange[0] === 4);
  assert.equal(assistantCand?.details?.composition?.speakerRole, 'offscreen_assistant');
  assert.equal(assistantCand?.details?.composition?.status, 'pending');
  assert.equal(shoutCand?.details?.composition?.highVolume, true);
  assert.equal(shoutCand?.details?.composition?.fastSpeechRate, true);
  assert.equal(shoutCand?.details?.composition?.climaxPush, true);
  assert.equal(shoutCand?.details?.composition?.acousticBoost, 35);

  const orderCheck = inspectAiOrderInput({
    scope: { sourceId: 's-diar', productId: 'p-diar', intervalId: 'i-diar', startMs: 0, endMs: 46000 },
    cues: diarizedCues,
    cueIndices: [0, 1, 2, 3, 4],
    candidates: analyzed.candidates,
    editorGradeRules: true,
    flexibleClosing: true,
  });
  assert.equal(orderCheck.openingIds.includes(assistantCand.id), false);
  assert.ok(orderCheck.issues.some((i) => i.code === 'AI_ORDER_OFFSCREEN_SPEAKER'));

  // 5) Acoustic shout hook + climax purchase boosts ranking in curated openings and v12 plans
  const curated = inspectAiCuratedInput({
    scope: { sourceId: 's-diar', productId: 'p-diar', intervalId: 'i-diar', startMs: 0, endMs: 46000 },
    cues: diarizedCues,
    cueIndices: [0, 1, 2, 3, 4],
    editorGradeRules: true,
    flexibleClosing: true,
    candidates: [
      { id: 'flat-price', sourceId: 's-diar', productId: 'p-diar', intervalId: 'i-diar', startMs: 0, endMs: 12000, text: diarizedCues[0].text, cueRange: [0, 0], tags: [], details: analyzed.candidates[0].details },
      { id: 'calm-core', sourceId: 's-diar', productId: 'p-diar', intervalId: 'i-diar', startMs: 12000, endMs: 24000, text: diarizedCues[1].text, cueRange: [1, 1], tags: [], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], requires: [], excludes: [], conditions: {} } } },
      { id: 'shout-price', sourceId: 's-diar', productId: 'p-diar', intervalId: 'i-diar', startMs: 38000, endMs: 46000, text: diarizedCues[4].text, cueRange: [4, 4], tags: [], details: shoutCand.details },
    ],
  });
  assert.equal(curated.openingIds[0], 'shout-price', 'acoustic shout price hook outranks flat price opening');

  // High-volume + fast-rate shout hook + climax purchase push boosts plan score ahead of calm alternative
  const scoredInput = makeEditorGradeFixture();
  scoredInput.engineInput.candidates[8].details.composition.acousticBoost = 35;
  scoredInput.engineInput.candidates[8].details.composition.highVolume = true;
  scoredInput.engineInput.candidates[8].details.composition.fastSpeechRate = true;
  scoredInput.engineInput.candidates[9].details.composition.climaxPush = true;
  scoredInput.engineInput.candidates[9].details.composition.acousticBoost = 27;
  const rankRes = validateAiStructureResponse(scoredInput, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [
      ['c0', 'c2', 'c3', 'c6', 'c10', 'c9'], // calm price opening + climax push
      ['c8', 'c4', 'c11', 'c12', 'c10', 'c9'], // shout price opening + distinct body + climax push
    ],
  });
  assert.equal(rankRes.plans.length, 2);
  assert.equal(rankRes.sequences[0][0], 'c8');
  assert.equal(rankRes.plans[0].acousticHookBoost, 35);
  assert.equal(rankRes.plans[0].climaxPurchasePush, true);
});

test('physical word trimming, <=6.5s compound-clause splitting, intra-control excision, speakerless backchannel removal, price-anchor hook protection, and >=650ms floor', async (t) => {
  // 1) Physical word trim directly overwrites startMs/endMs/text (with breath padding) and passes structure-composition verification
  const trimCues = [
    { startMs: 1000, endMs: 4200, text: '对，主推颜色是黑。' },
  ];
  const trimWords = [
    { text: '对', startMs: 1000, endMs: 1250 },
    { text: '主', startMs: 1400, endMs: 1650 },
    { text: '推', startMs: 1650, endMs: 1900 },
    { text: '颜', startMs: 1900, endMs: 2150 },
    { text: '色', startMs: 2150, endMs: 2400 },
    { text: '是', startMs: 2400, endMs: 2650 },
    { text: '黑', startMs: 2650, endMs: 3000 },
  ];
  const trimmedRes = await analyzeTextStructure({
    sourceId: 's-phys',
    productId: 'p-phys',
    intervalId: 'i-phys',
    cues: trimCues,
    rangeStartMs: 0,
    rangeEndMs: 5000,
    words: trimWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } },
      ],
      issues: [],
    }),
  });
  assert.equal(trimmedRes.candidates.length, 1);
  const tCand = trimmedRes.candidates[0];
  assert.equal(tCand.text, '主推颜色是黑。');
  assert.equal(tCand.startMs, 1350, 'must physically advance startMs with 50ms breath pad before trimmed word');
  assert.equal(tCand.endMs, 3000);
  assert.ok(tCand.details.granularity?.physicalCut);
  assert.equal(isVerifiedPhysicalCut(tCand, trimCues, trimWords).valid, true);

  // Tamper rejection still works on physically trimmed candidates
  assert.deepEqual(
    isVerifiedPhysicalCut({ ...tCand, startMs: tCand.startMs + 1 }, trimCues, trimWords),
    { valid: false, reason: 'BOUNDARY_UNVERIFIED' },
  );
  assert.deepEqual(
    isVerifiedPhysicalCut({ ...tCand, text: '主推颜色是黑新增原片没有的话' }, trimCues, trimWords),
    { valid: false, reason: 'BOUNDARY_UNVERIFIED' },
  );

  // Composition accepts physicalCut when purchase & hook exist (and receives authoritative words)
  const compCheck = inspectCompositionInput({
    scope: { sourceId: 's-phys', productId: 'p-phys', intervalId: 'i-phys', startMs: 0, endMs: 8000 },
    cues: [
      ...trimCues,
      { startMs: 4500, endMs: 6500, text: '今天直接下单立减二十' },
    ],
    words: trimWords,
    candidates: [
      tCand,
      {
        id: 'buy-1',
        sourceId: 's-phys',
        productId: 'p-phys',
        intervalId: 'i-phys',
        startMs: 4500,
        endMs: 6500,
        text: '今天直接下单立减二十',
        cueRange: [1, 1],
        tags: ['行动指令'],
        details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['purchase'], coreIds: [], requires: [], excludes: [], conditions: {} } },
      },
    ],
  });
  assert.equal(compCheck.ready, true, JSON.stringify(compCheck.issues));

  // 2) Compound-clause (>6.5s) splitting + intra-sentence crowd-control chatter excision + speakerless backchannel removal
  const longCues = [
    { startMs: 0, endMs: 4200, text: '你们得答应我一个事情，等我明天卖的时候，我卖一百二十九，你不要在公屏上带节奏。' },
    { startMs: 4400, endMs: 8600, text: '如果你能答应，我今天请你用，我只收包装钱。' },
    { startMs: 8800, endMs: 11200, text: '嗯，只收包装钱，可以吗？' },
    { startMs: 12000, endMs: 12450, text: '直接去拍。' },
    { startMs: 13800, endMs: 18600, text: '是的，刷新去拍就可以了啊，现在是59块9到手是两瓶啊，老铁。' },
  ];
  const makeCharWords = (cues) => cues.flatMap((c) => {
    const chars = [...c.text.replace(/[\s，,。！？!?]/gu, '')];
    const step = (c.endMs - c.startMs) / Math.max(1, chars.length);
    return chars.map((ch, idx) => ({
      text: ch,
      startMs: Math.round(c.startMs + idx * step),
      endMs: Math.round(c.startMs + (idx + 1) * step),
    }));
  });
  const longWords = makeCharWords(longCues);
  const longRes = await analyzeTextStructure({
    sourceId: 's-long',
    productId: 'p-long',
    intervalId: 'i-long',
    cues: longCues,
    rangeStartMs: 0,
    rangeEndMs: 20000,
    words: longWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 2, tags: ['价格机制', '钩子'], price: { kind: 'current', evidence: [2] }, subject: { kind: 'self', evidence: [0] }, opening: { group: '包装价钩子', followup: '接卖点' } },
        { firstCue: 3, lastCue: 4, tags: ['价格机制', '逼单'], price: { kind: 'current', evidence: [4] }, subject: { kind: 'self', evidence: [4] } },
      ],
      issues: [],
    }),
  });
  assert.ok(longRes.candidates.length >= 2);
  for (const c of longRes.candidates) {
    assert.ok((c.endMs - c.startMs) <= MAX_COMPOUND_CLAUSE_CUT_MS, `cut <= 6.5s, got ${c.endMs - c.startMs}ms: ${c.text}`);
    assert.ok((c.endMs - c.startMs) >= MIN_CUT_DURATION_MS, `cut >= 650ms, got ${c.endMs - c.startMs}ms: ${c.text}`);
    assert.doesNotMatch(c.text, /答应我|带节奏|可以吗|老铁$/);
  }
  const pushCut = longRes.candidates.find((c) => /59块9/.test(c.text));
  assert.ok(pushCut, 'retains 59.9 push clip');
  assert.doesNotMatch(pushCut.text, /^是的/, 'strips speakerless backchannel "是的" at cut boundary');

  // 3) Hook priority & headless numeric protection & flash-frame >=650ms drop: 长度是62公分 not priceComparison, "70。70。" requires question anchor
  assert.equal(isPriceComparisonText('长度是62公分，而且下面能收边，因为在专柜里。', ['core', 'trust']), false);
  assert.equal(isRoutineParameterText('长度是62公分，而且下面能收边，因为在专柜里。'), true);
  assert.equal(isHeadlessNumericQuote('70。70。'), true);
  assert.equal(isPriceQuestionOrAnchorText('你知道我今天我清货给你们清了多少钱吗？'), true);

  const vestMicroCues = [
    { startMs: 0, endMs: 1800, text: '主推颜色是黑。' },
    { startMs: 2000, endMs: 2240, text: '黑色。' },
    { startMs: 3000, endMs: 6160, text: '长度是62公分，而且下面能收边，因为在专柜里。' },
    { startMs: 7000, endMs: 9560, text: '你知道我今天我清货给你们清了多少钱吗？' },
    { startMs: 9560, endMs: 9880, text: '多少米？', speaker: 'spk_crew' },
    { startMs: 9920, endMs: 11280, text: '70。70。', speaker: 'spk_host' },
    { startMs: 12000, endMs: 15000, text: '里面全部都是美利奴全羊毛，赶紧一二号链接抢。', speaker: 'spk_host' },
  ];
  const spkVest = analyzeSpeakers(vestMicroCues.map((c) => ({ ...c, speaker: c.speaker ?? 'spk_host' })));
  const vestRes = await analyzeTextStructure({
    sourceId: 's-v',
    productId: 'p-v',
    intervalId: 'i-v',
    cues: vestMicroCues.map((c) => ({ ...c, speaker: c.speaker ?? 'spk_host' })),
    rangeStartMs: 0,
    rangeEndMs: 16000,
    speakerStats: spkVest,
    words: makeCharWords(vestMicroCues),
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 1, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [1] } },
        { firstCue: 2, lastCue: 2, tags: ['卖点'], subject: { kind: 'self', evidence: [2] }, opening: { group: '常规尺码', followup: '接卖点' } },
        { firstCue: 5, lastCue: 5, tags: ['价格机制', '钩子'], price: { kind: 'current', evidence: [5] }, subject: { kind: 'self', evidence: [5] }, opening: { group: '无头数字', followup: '接卖点' } },
        { firstCue: 6, lastCue: 6, tags: ['卖点', '行动指令'], subject: { kind: 'self', evidence: [6] } },
      ],
      issues: [],
    }),
  });
  assert.equal(vestRes.candidates.some((c) => c.text === '黑色。'), false, '0.24s flash-frame cut must be dropped');
  const barePriceCand = vestRes.candidates.find((c) => /70/.test(c.text));
  assert.ok(barePriceCand, '70.70 candidate preserved');
  assert.equal(barePriceCand.details.composition.opening, undefined, 'headless 70.70 cannot open on its own');
  assert.equal(barePriceCand.details.composition.requires.length, 1, '70.70 requires preceding rhetorical question anchor');
  const curatedVest = inspectAiCuratedInput({
    scope: { sourceId: 's-v', productId: 'p-v', intervalId: 'i-v', startMs: 0, endMs: 16000 },
    cues: vestMicroCues.map((c) => ({ ...c, speaker: c.speaker ?? 'spk_host' })),
    cueIndices: [0, 1, 2, 3, 4, 5, 6],
    candidates: vestRes.candidates,
    editorGradeRules: true,
    flexibleClosing: true,
  });
  const topOpeningText = vestRes.candidates.find((c) => c.id === curatedVest.openingIds[0])?.text ?? '';
  assert.match(topOpeningText, /多少钱/, 'rhetorical price-drop question outranks routine length sentence for cut #1');

  // 4) Codex audit regressions: dual metadata+candidate tamper rejected, split 62公分 doesn't fabricate price.evidence,
  //    Post-pass A preserves conditions/review, Post-pass B drops <650ms price cues & prunes dangling requires, and 2-word >5s clause splits
  const dualTampered = {
    ...tCand,
    startMs: 2000,
    endMs: 2250,
    text: '颜色',
    details: {
      ...tCand.details,
      granularity: {
        physicalCut: {
          mode: 'word-trimmed',
          sourceStartMs: 1000,
          sourceEndMs: 4200,
          sourceText: '对，主推颜色是黑。',
          cutStartMs: 2000,
          cutEndMs: 2250,
          cutText: '颜色',
          strippedLeading: ['对', '主推'],
          strippedTrailing: ['是', '黑'],
        },
      },
    },
  };
  assert.deepEqual(isVerifiedPhysicalCut(dualTampered, trimCues), { valid: false, reason: 'BOUNDARY_UNVERIFIED' });

  // Split cue where cue 0 is price, cue 1 is filler, and cue 2 is garment length 62公分 -> cue 2 must not fabricate price.evidence
  const splitPriceCues = [
    { startMs: 0, endMs: 2500, text: '今天只要59元。' },
    { startMs: 2550, endMs: 2750, text: '老铁们啊。' },
    { startMs: 2800, endMs: 5200, text: '衣长62公分适合小个子。' },
  ];
  const splitPriceRes = await analyzeTextStructure({
    sourceId: 's-sp',
    productId: 'p-sp',
    intervalId: 'i-sp',
    cues: splitPriceCues,
    rangeStartMs: 0,
    rangeEndMs: 6000,
    words: makeCharWords(splitPriceCues),
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{
        firstCue: 0,
        lastCue: 2,
        tags: ['价格机制', '卖点'],
        price: { kind: 'current', evidence: [0] },
        subject: { kind: 'self', evidence: [0] },
      }],
      issues: [],
    }),
  });
  const lengthCut = splitPriceRes.candidates.find((c) => /62公分/.test(c.text));
  assert.ok(lengthCut);
  assert.equal(lengthCut.details.composition.roles.includes('price'), false, 'garment length cue must not fabricate price role');
  assert.equal(lengthCut.details.composition.price, undefined);

  // Post-pass A contiguous merge keeps conditions & review disputes intact; Post-pass B drops <650ms price & prunes <650ms anchor
  const anchorCondCues = [
    { startMs: 0, endMs: 1800, text: '原价269的一个马甲。' },
    { startMs: 1900, endMs: 3200, text: '70。70。' },
    { startMs: 4000, endMs: 5800, text: '美利奴全羊毛保暖。' },
    { startMs: 5900, endMs: 6300, text: '只要59元。' }, // < 650ms price cue -> must NOT wipe price into preceding core
    { startMs: 7000, endMs: 7450, text: '卖多少钱？' }, // < 650ms anchor separated by filler from 70.70
    { startMs: 7500, endMs: 7750, text: '多少米？' },
    { startMs: 7800, endMs: 8800, text: '70。70。' },
  ];
  const anchorCondRes = await analyzeTextStructure({
    sourceId: 's-ac',
    productId: 'p-ac',
    intervalId: 'i-ac',
    cues: anchorCondCues,
    rangeStartMs: 0,
    rangeEndMs: 9000,
    words: makeCharWords(anchorCondCues),
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 1, lastCue: 1, tags: ['价格机制'], price: { kind: 'current', evidence: [1] }, subject: { kind: 'self', evidence: [1] }, conditions: { 颜色: '黑色' }, review: ['待核对尺码'] },
        { firstCue: 2, lastCue: 2, tags: ['卖点'], subject: { kind: 'self', evidence: [2] } },
        { firstCue: 3, lastCue: 3, tags: ['价格机制'], price: { kind: 'current', evidence: [3] }, subject: { kind: 'self', evidence: [3] } },
        { firstCue: 6, lastCue: 6, tags: ['价格机制'], price: { kind: 'current', evidence: [6] }, subject: { kind: 'self', evidence: [6] } },
      ],
      issues: [],
    }),
  });
  const mergedHook = anchorCondRes.candidates.find((c) => /269/.test(c.text) && /70/.test(c.text));
  assert.ok(mergedHook, 'contiguous anchor merged with headless quote');
  assert.deepEqual(mergedHook.details.composition.conditions, { 颜色: '黑色' });
  assert.equal(mergedHook.details.composition.status, 'pending');
  assert.ok(mergedHook.details.review.includes('待核对尺码'));
  const coreAfterShortPrice = anchorCondRes.candidates.find((c) => /美利奴全羊毛保暖/.test(c.text));
  assert.equal(coreAfterShortPrice?.details?.composition?.roles.includes('price'), false, '<650ms price fragment must not corrupt core contract');
  assert.equal(anchorCondRes.candidates.some((c) => c.cueRange[0] === 6), false, 'headless numeric quote whose <650ms anchor was dropped must not retain dangling requires');

  // Default refineCandidateWithWords preserves semantic continuity (>4.2s unsplit); explicit maxCutMs still splits when requested
  const twoWordUnbounded = refineCandidateWithWords(
    [{ startMs: 0, endMs: 6200, text: '前面卖点很长，后面材质很厚。' }],
    [
      { text: '前面卖点很长', startMs: 0, endMs: 3100 },
      { text: '后面材质很厚', startMs: 3100, endMs: 6200 },
    ],
  );
  assert.equal(twoWordUnbounded.length, 1);
  assert.equal(twoWordUnbounded[0].endMs - twoWordUnbounded[0].startMs, 6200);
  const twoWordSplit = refineCandidateWithWords(
    [{ startMs: 0, endMs: 6200, text: '前面卖点很长，后面材质很厚。' }],
    [
      { text: '前面卖点很长', startMs: 0, endMs: 3100 },
      { text: '后面材质很厚', startMs: 3100, endMs: 6200 },
    ],
    { maxCutMs: MAX_CUT_DURATION_MS },
  );
  assert.equal(twoWordSplit.length, 2);
  assert.ok(twoWordSplit.every((s) => (s.endMs - s.startMs) <= MAX_CUT_DURATION_MS));

  // Cross-machine exportShared / importShared preserves physicalCut and fallback disambiguation
  await mkdir(verifyTmpRoot, { recursive: true });
  const projA = await mkdtemp(join(verifyTmpRoot, 'phys-a-'));
  const projB = await mkdtemp(join(verifyTmpRoot, 'phys-b-'));
  t.after(() => Promise.all([rm(projA, { recursive: true, force: true }), rm(projB, { recursive: true, force: true })]));
  const sharedCues = [
    { startMs: 0, endMs: 3000, text: '对，美利奴全羊毛保暖。' },
    { startMs: 3200, endMs: 5200, text: '今天只要29块9点击购买。' },
  ];
  const sharedWords = makeCharWords(sharedCues);
  for (const r of [projA, projB]) {
    await mkdir(join(r, 'assets'), { recursive: true });
    await mkdir(join(r, '.film'), { recursive: true });
    await writeFile(join(r, 'assets/src.mp4'), 'mock');
    await writeFile(join(r, '.film/product-analysis.json'), JSON.stringify({
      version: 1,
      sources: [{ id: 's1', assetPath: 'assets/src.mp4', durationMs: 6000 }],
      products: [{ id: 'p1', name: '测试品', sourceIds: ['s1'] }],
      intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 6000 }],
      candidates: [],
    }));
  }
  const liveOpts = {
    modelIdentity: 'mock-phys',
    probeSource: async () => ({ duration: 6 }),
    readTranscript: async () => ({ cues: sharedCues, words: sharedWords }),
    modelClient: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['卖点', '钩子'], subject: { kind: 'self', evidence: [0] } },
        { firstCue: 1, lastCue: 1, tags: ['价格机制', '行动指令'], price: { kind: 'current', evidence: [1] }, subject: { kind: 'self', evidence: [1] } },
      ],
      issues: [],
    }),
  };
  const liveA = createLiveAnalysis(liveOpts);
  await liveA.startAnalysis(projA, { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 6000, lectureOnly: true });
  await liveA.wait(projA, 's1');
  const exported = await liveA.exportShared(projA, 's1', 'i1');
  const trimmedExport = exported.candidates.find((c) => c.cueRange[0] === 0);
  assert.ok(trimmedExport?.details?.granularity?.physicalCut, 'exported candidate retains physicalCut');
  const readerA = createStructurePlanInputReader({ readTranscript: liveOpts.readTranscript, liveAnalysis: liveA });
  const inputA = await readerA(projA, { sourceId: 's1', productId: 'p1', intervalId: 'i1' });
  assert.equal(inputA.visibility, 'local');
  assert.equal(inputA.issues.length, 0);
  assert.equal(inputA.engineInput.candidates[0].text, '美利奴全羊毛保暖。');
  assert.ok(inputA.engineInput.semanticReview.entries.every((e) => typeof e.candidateId === 'string' && e.candidateId.startsWith('cue-')));

  const liveB = createLiveAnalysis(liveOpts);
  const importedB = await liveB.importShared(projB, 's1', { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 6000 }, exported, { sha256: 'b'.repeat(64) }, { adopt: true });
  const importedCand = importedB.committedAnalysis.candidates.find((c) => c.cueRange[0] === 0);
  assert.equal(importedCand?.text, '美利奴全羊毛保暖。', 'importShared must restore trimmed physicalCut text');
  const importedCheck = inspectCompositionInput({
    scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 6000 },
    cues: sharedCues,
    words: sharedWords,
    candidates: importedB.committedAnalysis.candidates,
  });
  assert.equal(importedCheck.ready, true, JSON.stringify(importedCheck.issues));

  // Regression 1: Post-pass A evidence offset when anchor cue != 0 (candidate at cue index 2 merged with anchor cue 1)
  const postPassACues = [
    { startMs: 0, endMs: 1200, text: '欢迎进来' },
    { startMs: 1300, endMs: 3200, text: '原价一百多的今天多少钱' },
    { startMs: 3300, endMs: 4200, text: '70。70。' },
  ];
  const postPassARes = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    cues: postPassACues,
    rangeStartMs: 0,
    rangeEndMs: 4200,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 2, lastCue: 2, tags: ['价格机制'], subject: { kind: 'self', evidence: [2] }, price: { kind: 'current', evidence: [2] } },
      ],
      issues: [],
    }),
  });
  assert.equal(postPassARes.candidates.length, 1);
  assert.deepEqual(postPassARes.candidates[0].cueRange, [1, 2]);
  assert.deepEqual(postPassARes.candidates[0].details.composition.subject.evidence, [1]);
  assert.deepEqual(postPassARes.candidates[0].details.composition.price.evidence, [1]);
  assert.equal(postPassARes.candidates[0].details.composition.opening?.group, '设问破价钩子');

  // Regression 2: Post-pass B preserves coreTier when merging <650ms core cue into preceding intro cue
  const postPassBCues = [
    { startMs: 0, endMs: 2200, text: '美利奴羊毛马甲' },
    { startMs: 2300, endMs: 2750, text: '不起球' },
  ];
  const postPassBRes = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'i1',
    cues: postPassBCues,
    rangeStartMs: 0,
    rangeEndMs: 3000,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['产品介绍'], subject: { kind: 'self', evidence: [0] } },
        { firstCue: 1, lastCue: 1, tags: ['卖点'], coreTier: 'primary', subject: { kind: 'self', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  assert.equal(postPassBRes.candidates.length, 1);
  assert.equal(postPassBRes.candidates[0].details.composition.coreTier, 'primary');
  assert.ok(postPassBRes.candidates[0].details.composition.roles.includes('core'));
  assert.equal(postPassBRes.candidates[0].details.composition.coreIds.length, 1);

  // Regression 3: Single-group internal excision sets mode='split-and-excised' and forged internal omission is rejected
  const singleExciseCues = [{ startMs: 0, endMs: 3000, text: '家人们，扣个1，美利奴全羊毛。' }];
  const singleExciseWords = makeCharWords(singleExciseCues);
  const singleExciseRes = refineCandidateWithWords(singleExciseCues, singleExciseWords);
  assert.equal(singleExciseRes.length, 1);
  assert.equal(singleExciseRes[0].mode, 'split-and-excised');
  assert.ok(singleExciseRes[0].strippedInternal.some((s) => s.includes('扣个1')));
  assert.equal(isVerifiedPhysicalCut({
    startMs: singleExciseRes[0].startMs,
    endMs: singleExciseRes[0].endMs,
    text: singleExciseRes[0].text,
    details: {
      granularity: {
        physicalCut: {
          mode: singleExciseRes[0].mode,
          sourceStartMs: 0,
          sourceEndMs: 3000,
          sourceText: singleExciseCues[0].text,
          cutStartMs: singleExciseRes[0].startMs,
          cutEndMs: singleExciseRes[0].endMs,
          cutText: singleExciseRes[0].text,
          strippedLeading: singleExciseRes[0].strippedLeading,
          strippedTrailing: singleExciseRes[0].strippedTrailing,
          strippedInternal: singleExciseRes[0].strippedInternal,
        },
      },
    },
  }, singleExciseCues, singleExciseWords).valid, true);
  // Codex P1 regression: forged suffix split claiming cue-start timestamps is rejected with or without words
  const suffixTamperCues = [{ startMs: 0, endMs: 3000, text: 'CORE70PRICEBUY' }];
  const suffixTamperCand = {
    startMs: 0,
    endMs: 1200,
    text: 'PRICEBUY',
    details: {
      granularity: {
        physicalCut: {
          mode: 'split-long-sentence',
          sourceStartMs: 0,
          sourceEndMs: 3000,
          sourceText: 'CORE70PRICEBUY',
          cutStartMs: 0,
          cutEndMs: 1200,
          cutText: 'PRICEBUY',
          strippedLeading: [],
          strippedTrailing: [],
          strippedInternal: [],
        },
      },
    },
  };
  assert.deepEqual(isVerifiedPhysicalCut(suffixTamperCand, suffixTamperCues), { valid: false, reason: 'BOUNDARY_UNVERIFIED' });
  assert.deepEqual(isVerifiedPhysicalCut(suffixTamperCand, suffixTamperCues, makeCharWords(suffixTamperCues)), { valid: false, reason: 'BOUNDARY_UNVERIFIED' });
  const forgedSourceCues = [{ startMs: 0, endMs: 3000, text: '美利奴羊毛70块买一送一' }];
  for (const mode of ['split-and-excised', 'split-long-sentence']) {
    assert.deepEqual(isVerifiedPhysicalCut({
      startMs: 0,
      endMs: 2800,
      text: '美利奴羊毛买一送一',
      details: {
        granularity: {
          physicalCut: {
            mode,
            sourceStartMs: 0,
            sourceEndMs: 3000,
            sourceText: forgedSourceCues[0].text,
            cutStartMs: 0,
            cutEndMs: 2800,
            cutText: '美利奴羊毛买一送一',
            strippedLeading: [],
            strippedTrailing: [],
            strippedInternal: [],
          },
        },
      },
    }, forgedSourceCues), { valid: false, reason: 'BOUNDARY_UNVERIFIED' });
  }

  // Codex P1 regression (word-trimmed without words): forged sub-cue timestamps must be rejected
  const trimTamperCues = [{ startMs: 0, endMs: 3000, text: '对，COREPRICEBUY' }];
  const trimTamperCand = {
    startMs: 0,
    endMs: 1200,
    text: 'COREPRICEBUY',
    details: {
      granularity: {
        physicalCut: {
          mode: 'word-trimmed',
          sourceStartMs: 0,
          sourceEndMs: 3000,
          sourceText: '对，COREPRICEBUY',
          cutStartMs: 0,
          cutEndMs: 1200,
          cutText: 'COREPRICEBUY',
          strippedLeading: ['对'],
          strippedTrailing: [],
        },
      },
    },
  };
  assert.deepEqual(isVerifiedPhysicalCut(trimTamperCand, trimTamperCues), { valid: false, reason: 'BOUNDARY_UNVERIFIED' });
  assert.deepEqual(isVerifiedPhysicalCut(trimTamperCand, trimTamperCues, []), { valid: false, reason: 'BOUNDARY_UNVERIFIED' });

  // Regression 4: Shared cueRange split cuts exported via exportShared + includeAllIntervals forward words & map 1-to-1
  const projSplitA = await mkdtemp(join(verifyTmpRoot, 'phys-split-a-'));
  t.after(() => rm(projSplitA, { recursive: true, force: true }));
  const splitSharedCues = [
    { startMs: 0, endMs: 7000, text: '这件美利奴羊毛马甲质感非常厚实，不要在公屏上带节奏，今天破价只要七十九块钱。' },
    { startMs: 7500, endMs: 10000, text: '马上点击购买下单带走。' },
  ];
  const splitSharedWords = makeCharWords(splitSharedCues);
  await mkdir(join(projSplitA, 'assets'), { recursive: true });
  await mkdir(join(projSplitA, '.film'), { recursive: true });
  await writeFile(join(projSplitA, 'assets/src.mp4'), 'mock');
  await writeFile(join(projSplitA, '.film/product-analysis.json'), JSON.stringify({
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/src.mp4', durationMs: 10500 }],
    products: [{ id: 'p1', name: '测试品', sourceIds: ['s1'] }],
    intervals: [
      { id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 7200 },
      { id: 'i2', sourceId: 's1', productId: 'p1', startMs: 7300, endMs: 10500 },
    ],
    candidates: [],
  }));
  const liveSplitOpts = {
    modelIdentity: 'mock-phys-split',
    probeSource: async () => ({ duration: 10.5 }),
    readTranscript: async () => ({ cues: splitSharedCues, words: splitSharedWords }),
    modelClient: async ({ input }) => {
      const parsed = JSON.parse(input);
      if (parsed.intervalId === 'i1') {
        return {
          schema: 'complete-speech-v1',
          candidates: [
            { firstCue: 0, lastCue: 0, tags: ['卖点', '价格机制'], price: { kind: 'current', evidence: [0] }, subject: { kind: 'self', evidence: [0] } },
          ],
          issues: [],
        };
      }
      return {
        schema: 'complete-speech-v1',
        candidates: [
          { firstCue: 0, lastCue: 0, tags: ['行动指令'], subject: { kind: 'self', evidence: [0] } },
        ],
        issues: [],
      };
    },
  };
  const liveSplitA = createLiveAnalysis(liveSplitOpts);
  await liveSplitA.startAnalysis(projSplitA, { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 7200, lectureOnly: true });
  await liveSplitA.wait(projSplitA, 's1');
  await liveSplitA.startAnalysis(projSplitA, { sourceId: 's1', productId: 'p1', intervalId: 'i2', startMs: 7300, endMs: 10500, lectureOnly: true });
  await liveSplitA.wait(projSplitA, 's1');
  const readerSplitA = createStructurePlanInputReader({ readTranscript: liveSplitOpts.readTranscript, liveAnalysis: liveSplitA });
  const splitInputA = await readerSplitA(projSplitA, { sourceId: 's1', productId: 'p1', intervalId: 'i1' });
  assert.equal(splitInputA.engineInput.candidates.length, 2);
  const splitPublicIds = splitInputA.engineInput.candidates.map((c) => c.id);
  const splitReviewIds = splitInputA.engineInput.semanticReview.entries.map((e) => e.candidateId);
  assert.equal(splitReviewIds.length, 2);
  assert.equal(new Set(splitReviewIds).size, 2);
  assert.deepEqual([...splitReviewIds].sort(), [...splitPublicIds].sort());

  // Multi-interval "__all__" (includeAllIntervals) forwards words so inspectCompositionInput verifies intra-cue physical splits
  const allIntervalsInput = await readerSplitA(projSplitA, { sourceId: 's1', productId: 'p1', includeAllIntervals: true });
  assert.ok(Array.isArray(allIntervalsInput.engineInput.words) && allIntervalsInput.engineInput.words.length > 0);
  const allIntervalsCheck = inspectCompositionInput(allIntervalsInput.engineInput);
  assert.equal(allIntervalsCheck.ready, true, JSON.stringify(allIntervalsCheck.issues));

  // Real 11.23 regressions: (a) 92.51 <4-char prefix before excised "对", (b) "好吧，" & "吧哈" stripped tokens, (c) multi-cue narrowed split bounds
  const shortPrefixCues = [{ startMs: 92510, endMs: 95990, text: '全羊毛，对你用羽绒服，哎，买棉的，这个都得150。' }];
  const shortPrefixWords = makeCharWords(shortPrefixCues);
  const shortPrefixRes = await analyzeTextStructure({
    sourceId: 's-1123a',
    productId: 'p-1123a',
    intervalId: 'i-1123a',
    cues: shortPrefixCues,
    rangeStartMs: 92510,
    rangeEndMs: 95990,
    words: shortPrefixWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['卖点', '价格机制'], price: { kind: 'current', evidence: [0] }, subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(shortPrefixRes.candidates.length, 1);
  assert.equal(isVerifiedPhysicalCut(shortPrefixRes.candidates[0], shortPrefixCues, shortPrefixWords).valid, true);

  const fillerTokensCues = [
    { startMs: 0, endMs: 2200, text: '好吧，这瓶能用多久？' },
    { startMs: 2500, endMs: 6000, text: '你自己看评论吧哈，你不用听我怎么说。' },
  ];
  const fillerTokensWords = makeCharWords(fillerTokensCues);
  const fillerTokensRes = await analyzeTextStructure({
    sourceId: 's-1123b',
    productId: 'p-1123b',
    intervalId: 'i-1123b',
    cues: fillerTokensCues,
    rangeStartMs: 0,
    rangeEndMs: 6000,
    words: fillerTokensWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] } },
        { firstCue: 1, lastCue: 1, tags: ['信任背书'], subject: { kind: 'self', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  assert.equal(fillerTokensRes.candidates.length, 2);
  assert.equal(isVerifiedPhysicalCut(fillerTokensRes.candidates[0], [fillerTokensCues[0]], fillerTokensWords).valid, true);
  assert.equal(isVerifiedPhysicalCut(fillerTokensRes.candidates[1], [fillerTokensCues[1]], fillerTokensWords).valid, true);

  const multiNarrowCues = [
    { startMs: 44200, endMs: 47360, text: '长度是62公分，而且下面能收边，因为在专柜里。' },
    { startMs: 47720, endMs: 48100, text: '是的。' },
  ];
  const multiNarrowWords = makeCharWords(multiNarrowCues);
  const multiNarrowRes = await analyzeTextStructure({
    sourceId: 's-1123c',
    productId: 'p-1123c',
    intervalId: 'i-1123c',
    cues: multiNarrowCues,
    rangeStartMs: 44200,
    rangeEndMs: 48100,
    words: multiNarrowWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(multiNarrowRes.candidates.length, 1);
  assert.ok(multiNarrowRes.candidates[0].endMs <= multiNarrowCues[0].endMs, 'narrowed sub-cue endMs must stay <= cueA.endMs');
  assert.equal(isVerifiedPhysicalCut(multiNarrowRes.candidates[0], [multiNarrowCues[0]], multiNarrowWords).valid, true);

  // Codex Chunk B P1 regressions: multi-char leading phrase "你看" stays intact & empty narrowed control cue is dropped
  const niKanCues = [{ startMs: 0, endMs: 2500, text: '你看这个面料弹性' }];
  const niKanWords = makeCharWords(niKanCues);
  const niKanRes = await analyzeTextStructure({
    sourceId: 's-nikan',
    productId: 'p-nikan',
    intervalId: 'i-nikan',
    cues: niKanCues,
    rangeStartMs: 0,
    rangeEndMs: 2500,
    words: niKanWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(niKanRes.candidates.length, 1);
  assert.equal(niKanRes.candidates[0].text, '这个面料弹性');
  assert.equal(isVerifiedPhysicalCut(niKanRes.candidates[0], niKanCues, niKanWords).valid, true);

  const actionControlCues = [
    { startMs: 0, endMs: 2000, text: '你看这个面料弹性' },
    { startMs: 3200, endMs: 4800, text: '大家答应我一个事情' },
  ];
  const actionControlWords = makeCharWords(actionControlCues);
  const actionControlRes = await analyzeTextStructure({
    sourceId: 's-actctrl',
    productId: 'p-actctrl',
    intervalId: 'i-actctrl',
    cues: actionControlCues,
    rangeStartMs: 0,
    rangeEndMs: 4800,
    words: actionControlWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(actionControlRes.candidates.length, 1);
  assert.equal(actionControlRes.candidates[0].text, '这个面料弹性');
  assert.equal(isVerifiedPhysicalCut(actionControlRes.candidates[0], [actionControlCues[0]], actionControlWords).valid, true);
});

function makeLargeSiblingFixture({ singleShortPriceAnchor = false } = {}) {
  const scope = { sourceId: 'src-sib', productId: 'prod-sib', intervalId: 'int-sib', startMs: 0, endMs: 260000 };
  const rows = [
    // Opening hook (no price role if singleShortPriceAnchor so u1 is the sole <=3.0s current price anchor!)
    {
      id: 'u0',
      text: singleShortPriceAnchor ? '家里穿真舒服，今天必须闭眼带走' : '专柜五百多，今天破价直接降到底！',
      roles: singleShortPriceAnchor ? ['hook'] : ['hook', 'price'],
      startMs: 0,
      endMs: 5000,
      ...(singleShortPriceAnchor ? {} : { isCurrentPrice: true }),
    },
    { id: 'u1', text: '今天只要29块9', roles: ['price'], isCurrentPrice: true, startMs: 5000, endMs: 7500 },
    { id: 'u2', text: '马上拍一号链接抢', roles: ['purchase'], startMs: 7500, endMs: 11500 },
    { id: 'u3', text: '这件采用高支美丽诺全羊毛面料保暖锁温', roles: ['core'], coreTier: 'primary', startMs: 12000, endMs: 22000 },
    { id: 'u4', text: '内里立体羊羔绒亲肤软糯不扎脖子', roles: ['core'], coreTier: 'secondary', startMs: 23000, endMs: 32000 },
    { id: 'u5', text: '秋天冷空气一来普通打底衫根本抗不住寒风', roles: ['pain'], startMs: 33000, endMs: 41000 },
    { id: 'u6', text: '双层锁边走线非常工整耐磨不容易脱线', roles: ['core'], coreTier: 'secondary', startMs: 42000, endMs: 51000 },
    { id: 'u7', text: '水洗机洗实测不变形不起球掉毛', roles: ['core'], coreTier: 'primary', startMs: 52000, endMs: 62000 },
    { id: 'u8', text: '三个百搭高级色系随便配大衣羽绒服都很显瘦', roles: ['core'], coreTier: 'secondary', startMs: 63000, endMs: 72000 },
    { id: 'u9', text: '肩宽手臂围做得微宽松不挑身形微胖姐妹也能穿', roles: ['core'], coreTier: 'secondary', startMs: 73000, endMs: 82000 },
    { id: 'u10', text: '质感厚实得像毛呢大衣一样挺括有型', roles: ['core'], coreTier: 'secondary', startMs: 83000, endMs: 92000 },
    { id: 'u11', text: '平时上班通勤接娃买菜穿这件直接出门就够了', roles: ['core'], coreTier: 'secondary', startMs: 93000, endMs: 102000 },
    { id: 'u12', text: '线下专柜同款吊牌实拍给你们看过一模一样', roles: ['trust'], startMs: 103000, endMs: 111000 },
    { id: 'u13', text: '今天额外加赠一条同色系防风小围巾', roles: ['offer'], startMs: 112000, endMs: 120000 },
    { id: 'u14', text: '现在下方小黄车直接拍立减发顺丰', roles: ['purchase'], startMs: 121000, endMs: 127000 },
    { id: 'u15', text: '倒计时十秒赶紧去抢这一波库存', roles: ['purchase'], startMs: 128000, endMs: 134000 },
    { id: 'u16', text: '前五十单全部优先安排今天发货', roles: ['purchase'], startMs: 135000, endMs: 141000 },
    { id: 'u17', text: '老顾客回购三件四件给全家囤着穿', roles: ['trust'], startMs: 142000, endMs: 150000 },
    { id: 'u18', text: '领口袖口高弹罗纹收口久穿不松垮', roles: ['core'], coreTier: 'secondary', startMs: 151000, endMs: 160000 },
    { id: 'u19', text: '轻盈无压感外面叠穿棉服一点也不臃肿', roles: ['core'], coreTier: 'secondary', startMs: 161000, endMs: 170000 },
    { id: 'u20', text: '今天没抢到明天马上恢复原价二百九，而且品质丝毫不打折', roles: singleShortPriceAnchor ? ['price'] : ['core', 'price'], ...(singleShortPriceAnchor ? {} : { coreTier: 'secondary' }), isCurrentPrice: !singleShortPriceAnchor, startMs: 171000, endMs: 179000 },
    { id: 'u21', text: '最后十件余量拍完直接下架链接', roles: ['purchase'], startMs: 180000, endMs: 186000 },
  ];
  const cues = rows.map((r) => ({ text: r.text, startMs: r.startMs, endMs: r.endMs }));
  const candidates = rows.map((r, idx) => ({
    id: r.id,
    sourceId: scope.sourceId,
    productId: scope.productId,
    intervalId: scope.intervalId,
    startMs: r.startMs,
    endMs: r.endMs,
    text: r.text,
    cueRange: [idx, idx],
    tags: r.roles.includes('price') ? ['价格机制'] : [],
    details: {
      composition: {
        contract: 'complete-speech-v1',
        status: 'confirmed',
        roles: r.roles,
        requires: [],
        excludes: [],
        conditions: {},
        ...(r.coreTier ? { coreTier: r.coreTier } : {}),
        ...(r.roles.includes('price') ? { price: { kind: r.isCurrentPrice ? 'current' : 'reference', evidence: [idx] } } : {}),
        openingPolicy: 'curated-openings-v1',
        ...(r.id === 'u0' ? { opening: { group: '高情绪钩子', followup: '顺接' } } : {}),
      },
    },
  }));
  return {
    source: { id: scope.sourceId, assetPath: 'assets/sib.mp4' },
    scope,
    context: scope,
    visibility: 'local',
    engineInput: {
      scope,
      sourceIdentity: 'fixture-sib',
      cues,
      cueIndices: cues.map((_, i) => i),
      candidates,
      legacyUnboundedSingleCut: true,
    },
    issues: [],
  };
}

test('v12 sibling rules: abolished cooldown pool, shared cores, exact/subset/order duplicate gate, <=75% postHookOverlap gate, closing rotation, and auto-refinement', async (t) => {
  const input22 = makeLargeSiblingFixture({ singleShortPriceAnchor: false });
  const prices22 = [
    { id: 'u0', kind: 'current', evidence: [0] },
    { id: 'u1', kind: 'current', evidence: [1] },
    { id: 'u20', kind: 'current', evidence: [20] },
  ];

  // Plan 1: primary(u3) + secondary(u4) + trust(u12) + close(u14)
  const seq1 = ['u0', 'u3', 'u4', 'u12', 'u14'];
  // Plan 2: disjoint primary(u7) + secondary(u8) + offer(u13) + close(u15) -> 0% postHookOverlap
  const seq2 = ['u0', 'u7', 'u8', 'u13', 'u15'];
  // Plan 3: disjoint secondary-multi (u9, u10, u11) + trust(u17) + close(u16) -> 0% postHookOverlap
  const seq3 = ['u0', 'u9', 'u10', 'u11', 'u16'];

  const clean3 = validateAiStructureResponse(input22, {
    schema: AI_STRUCTURE_VERSION,
    prices: prices22,
    plans: [seq1, seq2, seq3],
  });
  assert.equal(clean3.plans.length, 3, `expected 3 disjoint siblings; issues=${JSON.stringify(clean3.issues)}`);
  for (const p of clean3.plans) {
    assert.ok((p.postHookMaxOverlap ?? 0) <= 0.35);
  }
  assert.deepEqual(computePostHookOverlap(seq1, seq2, new Map(input22.engineInput.candidates.map((c) => [c.id, c]))).ratio, 0);

  // 1) Hard cooldown pool is abolished: sibling variants share core selling points, so no unit is physically removed.
  const reqNext = JSON.parse(createAiStructureRequest(input22, { version: 'ai-structure-plans-v12', openingIds: ['u0'], previous: [seq1] }).input);
  const unitIds = new Set(reqNext.units.map((u) => u.id));
  for (const id of ['u0', 'u3', 'u4', 'u12', 'u14']) assert.ok(unitIds.has(id), `${id} stays usable for sibling variants`);
  assert.equal(reqNext.siblingExclusion?.u0?.physicallyFiltered, false);
  assert.deepEqual(reqNext.siblingExclusion?.u0?.excludedIds, []);
  assert.deepEqual(reqNext.siblingExclusion?.u0?.usedClosingPurchaseIds, ['u14'], 'closing rotation still tracks the used closing purchase');
  assert.equal(reqNext.siblingExclusion?.u0?.maxPostHookOverlap, 0.75);

  // Sole <=3.0s price anchor exemption is still reported
  const singleAnchorInput = makeLargeSiblingFixture({ singleShortPriceAnchor: true });
  const reqAnchor = JSON.parse(createAiStructureRequest(singleAnchorInput, { version: 'ai-structure-plans-v12', openingIds: ['u0'], previous: [['u0', 'u1', 'u3', 'u4', 'u14']] }).input);
  assert.ok(reqAnchor.units.some((u) => u.id === 'u1'), 'sole <=3.0s price anchor u1 remains usable');
  assert.equal(reqAnchor.siblingExclusion?.u0?.exemptPriceAnchorId, 'u1');

  // A previously used core+price unit stays a normal unit (no cooldown marker)
  const reqMultiPriceCooldown = JSON.parse(createAiStructureRequest(input22, { version: 'ai-structure-plans-v12', openingIds: ['u0'], previous: [['u0', 'u3', 'u4', 'u20', 'u14']] }).input);
  const sharedPriceUnit = reqMultiPriceCooldown.units.find((u) => u.id === 'u20');
  assert.ok(sharedPriceUnit);
  assert.equal(sharedPriceUnit.cooldownExcludedFromPlans, undefined);

  // 2) Duplicate rules: exact repeat, identical post-hook order, and strict subset are rejected
  const { validateSiblingVariantExclusion } = await import('./structure-composition.mjs');
  const sibEligible = input22.engineInput.candidates.map((c) => ({ candidateId: c.id, startMs: c.startMs, endMs: c.endMs, text: c.text, review: c.details.composition }));
  const sibById = new Map(input22.engineInput.candidates.map((c) => [c.id, c]));
  const exactRepeat = validateSiblingVariantExclusion({ sequence: seq1, priorSiblings: [seq1], eligibleItems: sibEligible, candidatesById: sibById });
  assert.equal(exactRepeat.ok, false);
  assert.equal(exactRepeat.code, 'AI_VARIANT_SUBSET_DUPLICATE');
  // Three identical consecutive cuts are now allowed when the remaining overlap stays <= 75%
  const longPrev = ['u0', 'u3', 'u4', 'u6', 'u7', 'u8', 'u14'];
  const threeConsecutiveOk = validateSiblingVariantExclusion({ sequence: ['u0', 'u3', 'u4', 'u6', 'u9', 'u10', 'u11', 'u15'], priorSiblings: [longPrev], eligibleItems: sibEligible, candidatesById: sibById });
  assert.equal(threeConsecutiveOk.ok, true, `3 shared consecutive cuts under 75% must pass: ${JSON.stringify(threeConsecutiveOk)}`);

  const subsetInput = structuredClone(input22);
  const subsetAttempt = validateAiStructureResponse(subsetInput, {
    schema: AI_STRUCTURE_VERSION,
    prices: prices22,
    plans: [['u0', 'u3', 'u4', 'u6', 'u9', 'u15']], // shares u3+u4+u6 = 28s of min(43s, 34s) -> 82.4% > 75%
  }, { previous: [['u0', 'u3', 'u4', 'u6', 'u14']] });
  assert.equal(subsetAttempt.plans.length, 0);
  assert.ok(subsetAttempt.issues.some((i) => i.code === 'AI_VARIANT_OVERLAP_EXCEEDED'));

  const strictSubsetAttempt = validateAiStructureResponse(makeEditorGradeFixture(), {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c2', 'c3', 'c6', 'c14']], // strict subset of previous post-hook (without c10)
  }, { previous: [['c0', 'c2', 'c3', 'c6', 'c10', 'c14']] });
  assert.equal(strictSubsetAttempt.plans.length, 0);
  assert.ok(strictSubsetAttempt.issues.some((i) => i.code === 'AI_VARIANT_SUBSET_DUPLICATE'));

  // 3) Post-hook overlap <= 75% passes (38.5% formerly rejected), > 75% is rejected
  const overlapUnder75 = validateAiStructureResponse(input22, {
    schema: AI_STRUCTURE_VERSION,
    prices: prices22,
    plans: [['u0', 'u3', 'u7', 'u15']], // shares u3(10s) out of 26s -> 38.5% <= 75%
  }, { previous: [['u0', 'u3', 'u6', 'u8', 'u14']] });
  assert.equal(overlapUnder75.issues.some((i) => i.code === 'AI_VARIANT_OVERLAP_EXCEEDED'), false);
  assert.equal(overlapUnder75.plans.length, 1, `<=75% sibling overlap must pass: ${JSON.stringify(overlapUnder75.issues)}`);

  const shortFix = makeEditorGradeFixture();
  const shortUnder75 = validateAiStructureResponse(shortFix, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c2', 'c3', 'c6', 'c14']], // shares c3(9s) out of 24s -> 37.5% <= 75%
  }, { previous: [['c0', 'c1', 'c3', 'c5']] });
  assert.equal(shortUnder75.issues.some((i) => i.code === 'AI_VARIANT_OVERLAP_EXCEEDED'), false);

  // 4) Closing purchase diversity: reusing same closing u14 while u15/u16 unused -> AI_VARIANT_CLOSING_DUPLICATE
  const dupClosing = validateAiStructureResponse(input22, {
    schema: AI_STRUCTURE_VERSION,
    prices: prices22,
    plans: [['u0', 'u7', 'u8', 'u9', 'u10', 'u14']], // post-hook overlaps ONLY on u14 (6/33 = 18.2% <= 35%) -> caught by closing diversity!
  }, { previous: [['u0', 'u3', 'u4', 'u5', 'u14']] });
  assert.equal(dupClosing.plans.length, 0);
  assert.ok(dupClosing.issues.some((i) => i.code === 'AI_VARIANT_CLOSING_DUPLICATE'));

  // 5) Former SIBLING_POOL_CONFLICT is abolished: reusing a body unit (u12) used by a sibling is allowed at <= 75% overlap
  const sharedBodyReuse = validateAiStructureResponse(input22, {
    schema: AI_STRUCTURE_VERSION,
    prices: prices22,
    plans: [['u0', 'u7', 'u12', 'u18', 'u19', 'u21']], // u12(8s)/41s = 19.5% <= 75%, distinct closing u21
  }, { previous: [['u0', 'u4', 'u6', 'u10', 'u12', 'u14']] });
  assert.equal(sharedBodyReuse.issues.some((i) => i.code === 'AI_VARIANT_SIBLING_POOL_CONFLICT'), false);
  assert.equal(sharedBodyReuse.issues.some((i) => i.code.startsWith('AI_VARIANT_')), false, `shared body reuse must not trip variant gates: ${JSON.stringify(sharedBodyReuse.issues)}`);

  // 6) validateAiStructureOrder batch check with editorGradeRules + allowAdditionalCores
  const orderBatchCheck = validateAiStructureOrder(
    { ...input22, engineInput: { ...input22.engineInput, editorGradeRules: true, flexibleClosing: true, wholeLiveRules: true, allowAdditionalCores: true } },
    { schema: 'ai-structure-plans-v4', plans: [['u0', 'u3', 'u4', 'u5', 'u14'], ['u0', 'u7', 'u8', 'u9', 'u10', 'u14']] },
  );
  assert.equal(orderBatchCheck.plans.length, 1);
  assert.ok(orderBatchCheck.issues.some((i) => i.code === 'AI_VARIANT_CLOSING_DUPLICATE'));

  // 7) createAiStructurePlans v12 auto-refinement pass: attempt 1 returns 1 valid + 1 >75% overlapping plan -> attempt 2 gets overlap feedback
  //    (all units stay available, no physical exclusion) and completes 3 variants.
  await mkdir(verifyTmpRoot, { recursive: true });
  const sibProj = await mkdtemp(join(verifyTmpRoot, 'sib-plans-'));
  t.after(() => rm(sibProj, { recursive: true, force: true }));
  const calls = [];
  const plansSvc = createAiStructurePlans({
    readInput: async () => input22,
    modelIdentity: { provider: 'deepseek', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' },
    modelClient: async ({ input: rawReq }) => {
      const parsed = JSON.parse(rawReq);
      calls.push(parsed);
      if (calls.length === 1) {
        return {
          schema: AI_STRUCTURE_VERSION,
          prices: prices22,
          plans: [
            seq1,
            ['u0', 'u3', 'u4', 'u12', 'u9', 'u15'], // shares u3+u4+u12 = 27s of 33s -> 81.8% > 75% -> rejected!
          ],
        };
      }
      // Attempt 2: seq1 body units remain available (no cooldown pool), feedback carries the overlap rejection
      const u3Alias = buildInlineUnitAliasMap(input22.engineInput.candidates).toAlias('u3');
      assert.match(parsed.timeline, new RegExp(`<${u3Alias} \\b`), 'attempt 2 keeps shared core u3 available');
      assert.ok(parsed.feedback?.some((f) => f.code === 'AI_VARIANT_OVERLAP_EXCEEDED'));
      return {
        schema: AI_STRUCTURE_VERSION,
        prices: prices22,
        plans: [seq2, seq3],
      };
    },
  });
  const initStatus = await plansSvc.status(sibProj, { sourceId: input22.scope.sourceId, productId: input22.scope.productId, intervalId: input22.scope.intervalId });
  await plansSvc.generate(sibProj, { sourceId: input22.scope.sourceId, productId: input22.scope.productId, intervalId: input22.scope.intervalId, confirmed: true, confirmationId: initStatus.confirmation.id });
  await plansSvc.wait();
  const finalStatus = await plansSvc.status(sibProj, { sourceId: input22.scope.sourceId, productId: input22.scope.productId, intervalId: input22.scope.intervalId });
  assert.equal(calls.length, 2);
  assert.equal(finalStatus.plans.length, 3, `expected auto-refinement to complete 3 plans; status=${JSON.stringify(finalStatus.issues)}`);

  // 8) Codex P1/P2 regressions:
  //    a) mid-body purchase + closing purchase never leave 0 reachable purchases
  //    b) dependent `requires` closure preserves sole reachable core & current price anchor
  //    c) shared-mode Peer B replays v12 sibling-refinement round (with previousPrices) cleanly with 0 model calls
  const p1Eligible = input22.engineInput.candidates.map((c) => ({
    candidateId: c.id,
    startMs: c.startMs,
    endMs: c.endMs,
    review: c.details.composition,
  }));
  const candMap = new Map(input22.engineInput.candidates.map((c) => [c.id, c]));
  // Filter to only 2 purchases (u2 midPurchase + u14 closingPurchase) to verify anti-deadlock preservation
  const twoPurchaseItems = p1Eligible.filter((i) => !['u15', 'u16', 'u21'].includes(i.candidateId)).map((i) => structuredClone(i));
  // Pad back to >=20 items using extra core items so physical exclusion stays active
  for (let k = 0; k < 3; k++) {
    const id = `extra-core-${k}`;
    twoPurchaseItems.push({
      candidateId: id,
      startMs: 200000 + k * 5000,
      endMs: 204000 + k * 5000,
      review: { status: 'confirmed', roles: ['core'], coreTier: 'secondary', requires: [], excludes: [], conditions: {} },
    });
  }
  const poolMidPurchase = buildSiblingExclusionPool({
    openingId: 'u0',
    previousSequences: [['u0', 'u2', 'u3', 'u4', 'u14']],
    eligibleItems: twoPurchaseItems,
    candidatesById: candMap,
  });
  const blockedMidSet = new Set([...poolMidPurchase.excludedIds, ...poolMidPurchase.dependentExcludedIds]);
  const reachablePurchases = twoPurchaseItems.filter((i) => i.candidateId !== 'u0' && i.review.roles.includes('purchase') && !blockedMidSet.has(i.candidateId));
  assert.ok(reachablePurchases.length > 0, 'mid-body + closing purchases must never leave zero reachable purchase candidates');
  assert.deepEqual(poolMidPurchase.unusedPurchaseIds, [], 'cooled mid-body purchase u2 must never be reported as an unused closing alternative');

  // b1) Sole core depending on cooled non-core unit (`cooledTrust`) -> core guard unexcludes `cooledTrust` via requires closure
  const baseNonCore = twoPurchaseItems.filter((i) => !i.review.roles.includes('core') && !i.review.roles.includes('price')).slice();
  const cooledTrust = { candidateId: 'cooledTrust', startMs: 12000, endMs: 18000, review: { status: 'confirmed', roles: ['trust'], requires: [], excludes: [], conditions: {} } };
  const soleDepCore = { candidateId: 'soleCore', startMs: 20000, endMs: 28000, review: { status: 'confirmed', roles: ['core'], coreTier: 'secondary', requires: ['cooledTrust'], excludes: [], conditions: {} } };
  const depCoreEligible = [
    ...baseNonCore,
    cooledTrust,
    soleDepCore,
    ...Array.from({ length: 20 }, (_, k) => ({ candidateId: `fill-core-${k}`, startMs: 220000 + k * 2000, endMs: 221500 + k * 2000, review: { status: 'confirmed', roles: ['pain'], requires: [], excludes: [], conditions: {} } })),
  ];
  const depCoreMap = new Map(depCoreEligible.map((i) => [i.candidateId, { id: i.candidateId, startMs: i.startMs, endMs: i.endMs, sourceId: 'src-sib' }]));
  const depCorePool = buildSiblingExclusionPool({
    openingId: 'u0',
    previousSequences: [['u0', 'cooledTrust', 'u14']],
    eligibleItems: depCoreEligible,
    candidatesById: depCoreMap,
  });
  const depCoreBlocked = new Set([...depCorePool.excludedIds, ...depCorePool.dependentExcludedIds]);
  assert.equal(depCoreBlocked.has('soleCore'), false, 'dependent core depending on cooled trust must stay reachable');

  // b2) Sole current-price anchor depending on cooled non-price unit (`cooledTrust`) -> price guard unexcludes `cooledTrust` via requires closure
  const soleDepPrice = { candidateId: 'solePrice', startMs: 30000, endMs: 37000, review: { status: 'confirmed', roles: ['price'], price: { kind: 'current', evidence: [1] }, requires: ['cooledTrust'], excludes: [], conditions: {} } };
  const spareCore = { candidateId: 'spareCore', startMs: 38000, endMs: 45000, review: { status: 'confirmed', roles: ['core'], coreTier: 'secondary', requires: [], excludes: [], conditions: {} } };
  const depPriceEligible = [
    ...baseNonCore,
    cooledTrust,
    spareCore,
    soleDepPrice,
    ...Array.from({ length: 20 }, (_, k) => ({ candidateId: `fill-price-${k}`, startMs: 220000 + k * 2000, endMs: 221500 + k * 2000, review: { status: 'confirmed', roles: ['pain'], requires: [], excludes: [], conditions: {} } })),
  ];
  const depPriceMap = new Map(depPriceEligible.map((i) => [i.candidateId, { id: i.candidateId, startMs: i.startMs, endMs: i.endMs, sourceId: 'src-sib' }]));
  const depPricePool = buildSiblingExclusionPool({
    openingId: 'u0',
    previousSequences: [['u0', 'cooledTrust', 'u14']],
    eligibleItems: depPriceEligible,
    candidatesById: depPriceMap,
  });
  const depPriceBlocked = new Set([...depPricePool.excludedIds, ...depPricePool.dependentExcludedIds]);
  assert.equal(depPriceBlocked.has('solePrice'), false, 'dependent sole current-price anchor depending on cooled trust must stay reachable');

  // c) Shared-mode Peer B deterministic replay parity across v12 sibling-refinement rounds with previousPrices
  const sharedA = await mkdtemp(join(verifyTmpRoot, 'sib-shared-a-'));
  const sharedB = await mkdtemp(join(verifyTmpRoot, 'sib-shared-b-'));
  t.after(() => rm(sharedA, { recursive: true, force: true }));
  t.after(() => rm(sharedB, { recursive: true, force: true }));
  const tasks = new Map();
  const ledger = [];
  let peerCalls = 0;
  const sharedCoord = {
    validateSource: async () => {},
    prepareExisting: async (_r, _s, req) => {
      const taskKey = sharedHash(req.payload);
      const found = tasks.get(taskKey);
      if (found?.snapshot) return { mode: 'reuse', taskKey, result: { sha256: found.sha256 }, snapshot: found.snapshot };
      return { mode: 'publish', taskKey };
    },
    acquire: async (d) => {
      tasks.set(d.taskKey, {});
      return { attemptId: `att-${d.taskKey.slice(0, 8)}` };
    },
    complete: async (_r, d, _att, payload) => {
      const snapshot = { dataHash: d.taskKey, payload: structuredClone(payload) };
      const sha256 = sharedHash(snapshot);
      tasks.set(d.taskKey, { snapshot, sha256 });
      ledger.push({ taskKey: d.taskKey, sha256, snapshot });
    },
    fail: async () => {},
    read: async (_r, d) => tasks.get(d.taskKey)?.snapshot,
    history: async () => ({
      results: ledger.map((e) => ({
        taskKey: e.taskKey,
        result: { sha256: e.sha256 },
        catalog: { action: 'structure-plans', scope: { startMs: 0, endMs: 260000 }, provenance: { inputRevision: 'rev-1' } },
      })),
    }),
    historicalArtifact: async (_r, _s, taskKey) => {
      const entry = tasks.get(taskKey);
      return { descriptor: { taskKey }, result: { sha256: entry.sha256 }, snapshot: entry.snapshot };
    },
  };
  const sharedInput = {
    ...input22,
    visibility: 'shared',
    analysisVersion: 'rev-1',
    baselineDescriptor: { taskKey: 'base', result: { sha256: 'b'.repeat(64) } },
  };
  const svcA = createAiStructurePlans({
    readInput: async () => sharedInput,
    modelIdentity: { provider: 'deepseek', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' },
    sharedAnalysis: sharedCoord,
    modelClient: async () => {
      peerCalls += 1;
      if (peerCalls === 1) return { schema: AI_STRUCTURE_VERSION, prices: prices22, plans: [seq1, ['u0', 'u3', 'u4', 'u12', 'u9', 'u15']] }; // 81.8% > 75% -> refinement round
      return { schema: AI_STRUCTURE_VERSION, prices: prices22, plans: [seq2, seq3] };
    },
  });
  const initShared = await svcA.status(sharedA, { sourceId: sharedInput.scope.sourceId, productId: sharedInput.scope.productId, intervalId: sharedInput.scope.intervalId });
  await svcA.generate(sharedA, { sourceId: sharedInput.scope.sourceId, productId: sharedInput.scope.productId, intervalId: sharedInput.scope.intervalId, confirmed: true, confirmationId: initShared.confirmation.id });
  await svcA.wait();
  assert.equal(ledger.length, 2, 'shared peer A publishes both round 1 and sibling-refinement round 2');

  const svcB = createAiStructurePlans({
    readInput: async () => sharedInput,
    modelIdentity: { provider: 'deepseek', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' },
    sharedAnalysis: sharedCoord,
    modelClient: async () => { throw new Error('Peer B must replay both shared v12 rounds without calling model'); },
  });
  const replayedB = await svcB.status(sharedB, { sourceId: sharedInput.scope.sourceId, productId: sharedInput.scope.productId, intervalId: sharedInput.scope.intervalId });
  assert.equal(replayedB.plans.length, 3, `Peer B must deterministically import all 3 shared plans: ${JSON.stringify(replayedB.issues)}`);
});

test('0.2.94 four fixes: 100% non-primary speaker hard lock + F0/centroid anchoring, deepseek-flash collage & visual payoff, strict chronology & dangling conjunction', async (t) => {
  // 1) 100% Non-primary speaker hard lock (even >35% share and 5s+ assistant sentences)
  const twoSpeakerCues = [
    { startMs: 0, endMs: 6000, text: '主讲主播讲解核心面料', speaker: 'spk_1' },
    { startMs: 6000, endMs: 12000, text: '主讲主播讲解价格对比', speaker: 'spk_1' },
    { startMs: 12000, endMs: 20000, text: '助播代讲八秒钟完整长句也要百分百拦截', speaker: 'spk_2' },
  ];
  const spkLock = analyzeSpeakers(twoSpeakerCues);
  assert.equal(spkLock.enabled, true);
  assert.equal(spkLock.primarySpeaker, 'spk_1');
  assert.ok(spkLock.offscreenSpeakers.has('spk_2'), 'all non-primary speakers must be blocked regardless of duration share');
  assert.equal(isOffscreenAssistantCue(twoSpeakerCues[2], spkLock), true);
  assert.equal(classifyCandidateSpeaker([twoSpeakerCues[2]], spkLock)?.speakerRole, 'offscreen_assistant');

  // Acoustic F0 & spectral centroid anchoring on synthetic PCM (16kHz sine tones)
  const sr = 16000;
  const totalSec = 10;
  const pcm = new Int16Array(sr * totalSec);
  const fillSine = (startSec, endSec, f0, amp) => {
    const i0 = Math.floor(startSec * sr);
    const i1 = Math.min(pcm.length, Math.floor(endSec * sr));
    for (let i = i0; i < i1; i++) {
      const t = i / sr;
      pcm[i] = Math.round(amp * 32767 * (0.75 * Math.sin(2 * Math.PI * f0 * t) + 0.25 * Math.sin(2 * Math.PI * 2 * f0 * t)));
    }
  };
  // 0..8s: host at ~230Hz, amp 0.45; 8..10s: male/off-mic assistant at ~105Hz, amp 0.08
  fillSine(0, 8, 230, 0.45);
  fillSine(8, 10, 105, 0.08);
  const synCues = [
    { startMs: 0, endMs: 1800, text: '第一句主讲', speaker: 'spk_1', segmentId: 0 },
    { startMs: 2000, endMs: 3800, text: '第二句主讲', speaker: 'spk_1', segmentId: 0 },
    { startMs: 4000, endMs: 5800, text: '第三句主讲', speaker: 'spk_2', segmentId: 1 }, // drifted speaker ID in segment 1, same 230Hz voice!
    { startMs: 6000, endMs: 7800, text: '第四句主讲', speaker: 'spk_2', segmentId: 1 },
    { startMs: 8000, endMs: 9900, text: '低沉助播串麦', speaker: 'spk_1', segmentId: 0 }, // same label spk_1, but 105Hz & -15dB!
  ];
  const profiles = synCues.map((c) => measureCueAcousticProfile(pcm, sr, c.startMs, c.endMs));
  assert.ok(profiles[0].f0Hz && Math.abs(profiles[0].f0Hz - 230) < 25, `expected ~230Hz F0, got ${profiles[0].f0Hz}`);
  assert.ok(profiles[4].f0Hz && Math.abs(profiles[4].f0Hz - 105) < 20, `expected ~105Hz F0, got ${profiles[4].f0Hz}`);
  const aligned = alignSpeakersAcrossSegments(synCues, profiles);
  assert.ok(aligned.alignedCount >= 2, 'drifted segment 1 spk_2 aligned back to spk_1');
  assert.equal(aligned.cues[2].speaker, 'spk_1');
  const verified = verifyAcousticSpeakerConsistency(aligned.cues, profiles, analyzeSpeakers(aligned.cues));
  assert.ok(verified.mismatchIndices.includes(4), 'low-pitched quiet off-mic voice flagged as acousticMismatch');
  assert.equal(verified.mismatchIndices.includes(0), false);
  assert.equal(isOffscreenAssistantCue(verified.cues[4], analyzeSpeakers(verified.cues)), true);

  // Octave-jump immunity: 2x harmonic (440Hz vs 220Hz) at normal volume & similar spectral centroid must NOT be flagged
  const octCues = [
    { startMs: 0, endMs: 1800, text: '主讲一', speaker: 'spk_1' },
    { startMs: 2000, endMs: 3800, text: '主讲二', speaker: 'spk_1' },
    { startMs: 4000, endMs: 5800, text: '主讲三', speaker: 'spk_1' },
    { startMs: 6000, endMs: 7800, text: '主讲四', speaker: 'spk_1' },
    { startMs: 8000, endMs: 9900, text: '直接去拍小黄车一号链接', speaker: 'spk_1' },
  ];
  const octProfiles = [
    { rmsDb: -12, f0Hz: 220, centroidHz: 950, highFreqRatio: 0.25, voicedFrames: 12 },
    { rmsDb: -12, f0Hz: 222, centroidHz: 960, highFreqRatio: 0.25, voicedFrames: 12 },
    { rmsDb: -11.5, f0Hz: 218, centroidHz: 940, highFreqRatio: 0.25, voicedFrames: 12 },
    { rmsDb: -12, f0Hz: 220, centroidHz: 955, highFreqRatio: 0.25, voicedFrames: 12 },
    { rmsDb: -11.8, f0Hz: 440, centroidHz: 1020, highFreqRatio: 0.26, voicedFrames: 12 },
  ];
  const octVerified = verifyAcousticSpeakerConsistency(octCues, octProfiles, analyzeSpeakers(octCues));
  assert.equal(octVerified.mismatchIndices.includes(4), false, 'pure octave harmonic at normal volume must not trigger acousticMismatch');

  // Split ['卖点', '行动指令'] across excised filler cue strips spurious purchase from non-CTA sub-cuts while keeping CTA sub-cut
  const splitCtaCues = [
    { startMs: 0, endMs: 2200, text: '怪不得这么轻便，' },
    { startMs: 2220, endMs: 2280, text: '那个。' },
    { startMs: 2300, endMs: 5500, text: '小黄车一号链接直接去拍。' },
  ];
  const splitCtaWords = splitCtaCues.flatMap((c) => {
    const chars = [...c.text.replace(/[\s，,。！？!?]/gu, '')];
    const step = (c.endMs - c.startMs) / chars.length;
    return chars.map((ch, idx) => ({ text: ch, startMs: Math.round(c.startMs + idx * step), endMs: Math.round(c.startMs + (idx + 1) * step) }));
  });
  const splitCtaRes = await analyzeTextStructure({
    sourceId: 's-cta',
    productId: 'p-cta',
    intervalId: 'i-cta',
    cues: splitCtaCues,
    rangeStartMs: 0,
    rangeEndMs: 6000,
    words: splitCtaWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 2, tags: ['卖点', '行动指令'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  const nonCtaSub = splitCtaRes.candidates.find((c) => /轻便/.test(c.text));
  const ctaSub = splitCtaRes.candidates.find((c) => /一号链接/.test(c.text));
  assert.ok(nonCtaSub && ctaSub);
  assert.equal(nonCtaSub.details.composition.roles.includes('purchase'), false, 'non-CTA sub-cut must not inherit purchase');
  assert.equal(ctaSub.details.composition.roles.includes('purchase'), true, 'explicit CTA sub-cut must retain purchase');

  // 2) Dangling trailing conjunction elimination + natural semantic cut length (>4.2s kept unsplit)
  const makeCharWords = (cues) => cues.flatMap((c) => {
    const chars = [...c.text.replace(/[\s，,。！？!?]/gu, '')];
    const step = (c.endMs - c.startMs) / Math.max(1, chars.length);
    return chars.map((ch, idx) => ({
      text: ch,
      startMs: Math.round(c.startMs + idx * step),
      endMs: Math.round(c.startMs + (idx + 1) * step),
    }));
  });
  assert.equal(hasDanglingTrailingConjunction('你自己看评论，你不用听我怎么说，因为。'), true);
  assert.equal(hasDanglingTrailingConjunction('你自己看评论，你不用听我怎么说。'), false);
  const danglingCues = [
    { startMs: 0, endMs: 3200, text: '你自己看评论，你不用听我怎么说，因为。' },
    { startMs: 3500, endMs: 8500, text: '我们只卖了一次，而且全部都是真实反馈，今天给你们直接按成本价上车。' },
  ];
  const danglingWords = makeCharWords(danglingCues);
  const danglingRes = await analyzeTextStructure({
    sourceId: 's-dang',
    productId: 'p-dang',
    intervalId: 'i-dang',
    cues: danglingCues,
    rangeStartMs: 0,
    rangeEndMs: 9000,
    words: danglingWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['信任背书'], subject: { kind: 'self', evidence: [0] } },
        { firstCue: 1, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  const fixedTrust = danglingRes.candidates.find((c) => /不用听我怎么说/.test(c.text));
  assert.ok(fixedTrust);
  assert.equal(hasDanglingTrailingConjunction(fixedTrust.text), false, `dangling '因为' must be stripped, got: ${fixedTrust.text}`);
  assert.equal(isVerifiedPhysicalCut(fixedTrust, [danglingCues[0]], danglingWords).valid, true);
  const fullSemanticSell = danglingRes.candidates.find((c) => /全部都是真实反馈/.test(c.text));
  assert.ok(fullSemanticSell && (fullSemanticSell.endMs - fullSemanticSell.startMs) === 5000, 'natural 5s semantic clause <=6.5s stays unsplit');

  // Bloated >6.5s multi-sentence compound candidate splits cleanly at natural sentence boundary without dangling half-clauses
  const bloatedCues = [
    { startMs: 0, endMs: 4000, text: '第一句讲美丽诺全羊毛防风保暖非常厚实，' },
    { startMs: 4200, endMs: 8500, text: '第二句讲袖口走线工整而且机洗不变形。' },
  ];
  const bloatedWords = makeCharWords(bloatedCues);
  const bloatedRes = await analyzeTextStructure({
    sourceId: 's-bloat', productId: 'p-bloat', intervalId: 'i-bloat',
    cues: bloatedCues, rangeStartMs: 0, rangeEndMs: 9000, words: bloatedWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(bloatedRes.candidates.length, 2, 'bloated >6.5s 2-sentence pack must split into 2 clean semantic sub-cuts');
  for (const c of bloatedRes.candidates) {
    assert.equal(hasDanglingTrailingConjunction(c.text), false);
    assert.ok((c.endMs - c.startMs) <= 6500);
    assert.equal(isVerifiedPhysicalCut(c, bloatedCues.slice(c.cueRange[0], c.cueRange[1] + 1), bloatedWords).valid, true);
  }

  // VTT-only (no word timings) multi-cue candidate >6.5s stays unsplit; words-backed >6.5s skips split points ending in dangling conjunctions
  const vttOnlyLongCues = [
    { startMs: 0, endMs: 4200, text: '第一段没有逐词时间戳的四点二秒字幕。' },
    { startMs: 4300, endMs: 8800, text: '第二段同样没有逐词时间戳的四点五秒字幕。' },
  ];
  const vttOnlyRes = await analyzeTextStructure({
    sourceId: 's-vtt-only', productId: 'p-vtt', intervalId: 'i-vtt',
    cues: vttOnlyLongCues, rangeStartMs: 0, rangeEndMs: 9000,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(vttOnlyRes.candidates.length, 1, 'VTT-only multi-cue candidate >6.5s must remain unsplit');

  const safeSplitCue = { startMs: 0, endMs: 8000, text: '前面说清楚为什么这么好因为后面紧接着继续补充全羊毛细节很暖和' };
  const safeSplitWords = [
    { text: '前面说清楚', startMs: 0, endMs: 1800 },
    { text: '为什么这么好', startMs: 1800, endMs: 3600 },
    { text: '因为', startMs: 3600, endMs: 4400 },
    { text: '后面紧接着继续补充', startMs: 4400, endMs: 6200 },
    { text: '全羊毛细节很暖和', startMs: 6200, endMs: 8000 },
  ];
  const safeSplitRes = refineCandidateWithWords([safeSplitCue], safeSplitWords);
  assert.ok(safeSplitRes.length >= 2);
  assert.equal(safeSplitRes.some((s) => hasDanglingTrailingConjunction(s.text)), false, 'splitClauseWithPause must skip split index leaving dangling 因为');

  // Fallback without words blocks unclosed dangling clause via AI_ORDER_DANGLING_CLAUSE
  const noWordRes = await analyzeTextStructure({
    sourceId: 's-nw',
    productId: 'p-nw',
    intervalId: 'i-nw',
    cues: [{ startMs: 0, endMs: 3000, text: '你自己看评论，因为。' }],
    rangeStartMs: 0,
    rangeEndMs: 3500,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['信任背书'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(noWordRes.candidates[0].details.composition.danglingClause, true);
  const orderDangling = inspectAiOrderInput({
    scope: { sourceId: 's-nw', productId: 'p-nw', intervalId: 'i-nw', startMs: 0, endMs: 3500 },
    cues: [{ startMs: 0, endMs: 3000, text: '你自己看评论，因为。' }],
    cueIndices: [0],
    candidates: noWordRes.candidates,
    editorGradeRules: true,
    flexibleClosing: true,
  });
  assert.ok(orderDangling.issues.some((i) => i.code === 'AI_ORDER_DANGLING_CLAUSE'));

  // 3) DeepSeek vision client (Chat Completions + Responses auto fallback + secret redaction)
  let visionCalls = 0;
  const dsVision = createDeepSeekVisionClient({
    allowCustomEndpoint: true,
    getConfig: async () => ({ apiKey: 'ds-secret-test-key', baseUrl: 'https://mock-ds.local', model: 'deepseek-flash' }),
    fetch: async (url, init) => {
      visionCalls += 1;
      const body = JSON.parse(init.body);
      if (String(url).endsWith('/chat/completions')) {
        assert.equal(body.messages[1].content[1].type, 'image_url');
        assert.ok(body.messages[1].content[1].image_url.url.startsWith('data:image/jpeg;base64,'));
        return new Response(JSON.stringify({ error: { message: 'use responses' } }), { status: 404 });
      }
      assert.ok(String(url).endsWith('/responses'));
      assert.equal(body.input[1].content[1].type, 'input_image');
      assert.ok(body.input[1].content[1].image_url.startsWith('data:image/jpeg;base64,'));
      return new Response(JSON.stringify({
        id: 'resp-vision-1',
        output: [{ content: [{ type: 'output_text', text: '{"results":[{"row":1,"label":"closeup_showcase","reason":"手背涂抹特写"}]}' }] }],
      }), { status: 200 });
    },
  });
  const visionReply = await dsVision({
    system: 'sys',
    input: 'inp',
    images: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/4AAQ' }],
  });
  assert.equal(visionCalls, 2);
  assert.equal(visionReply.results[0].label, 'closeup_showcase');

  // 4) Visual review collage + head_down_reject / non_host_or_offscreen rejection + local RGB fallback + Visual Payoff Lock
  await mkdir(verifyTmpRoot, { recursive: true });
  const visDir = await mkdtemp(join(verifyTmpRoot, 'vlm-payoff-'));
  t.after(() => rm(visDir, { recursive: true, force: true }));
  await mkdir(join(visDir, 'assets'), { recursive: true });
  await writeFile(join(visDir, 'assets', 'v.mp4'), 'synthetic-video');
  const makeSolidRgb = (r, g, b) => {
    const buf = Buffer.alloc(RGB_FRAME_W * RGB_FRAME_H * 3);
    for (let i = 0; i < buf.length; i += 3) { buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; }
    return buf;
  };
  const vCands = [
    { id: 'vc1', sourceId: 'sv', productId: 'pv', intervalId: 'iv', startMs: 0, endMs: 3200, text: '这个我可以留一件，你自己看这个型。', cueRange: [0, 0] },
    { id: 'vc2', sourceId: 'sv', productId: 'pv', intervalId: 'iv', startMs: 5600, endMs: 8200, text: '看这低头玩手机助播', cueRange: [1, 1] },
    { id: 'vc3', sourceId: 'sv', productId: 'pv', intervalId: 'iv', startMs: 9000, endMs: 11800, text: '这是涂了的手，看区别', cueRange: [2, 2] },
    { id: 'vc4', sourceId: 'sv', productId: 'pv', intervalId: 'iv', startMs: 12000, endMs: 14800, text: '助播闭嘴中景画外音', cueRange: [3, 3] },
  ];
  const vlmTagged = await extractLightweightVisualTags(visDir, { id: 'sv', assetPath: 'assets/v.mp4', durationMs: 20000 }, vCands, {
    extractRgbFrame: async () => makeSolidRgb(140, 120, 110),
    encodeCollage: async () => Buffer.from('fake-jpeg'),
    visionClient: async () => ({
      results: [
        { row: 1, label: 'host_up_facing', reason: '主讲抬头看镜头' },
        { row: 2, label: 'head_down_reject', reason: '全程低头看手机' },
        { row: 3, label: 'closeup_showcase', reason: '手背涂抹特写' },
        { row: 4, label: 'non_host_or_offscreen', reason: '中景闭嘴非主讲' },
      ],
    }),
  });
  assert.equal(vlmTagged.tags.vc1.visualReject, false);
  assert.equal(vlmTagged.tags.vc2.visualReject, true);
  assert.equal(vlmTagged.tags.vc3.vlmLabel, 'closeup_showcase');
  assert.equal(vlmTagged.tags.vc3.productCloseup, true);
  assert.equal(vlmTagged.tags.vc4.visualReject, true);

  let rejectedCalls = 0;
  await extractLightweightVisualTags(visDir, { id: 'rejected', assetPath: 'assets/v.mp4', durationMs: 20000 }, [vCands[0]], {
    extractRgbFrame: async () => makeSolidRgb(140, 120, 110),
    encodeCollage: async () => Buffer.from('fake-jpeg'),
    visionClient: async () => { rejectedCalls++; throw Object.assign(Error('unauthorized'), { httpStatus: 401 }); },
  });
  assert.equal(rejectedCalls, 1, 'one permanent rejection consumes one collage request');

  // Local 256x456 RGB fallback detects head-down (zero top face skin) vs closeup
  const darkHeadDown = makeSolidRgb(20, 20, 30);
  const localFbReject = classifyLocalRgbVisual([darkHeadDown, darkHeadDown, darkHeadDown], { shotScale: 'medium', productCloseup: false });
  assert.equal(localFbReject.vlmLabel, 'head_down_reject');
  assert.equal(localFbReject.visualReject, true);

  // AI_ORDER_VISUAL_REJECT blocks vc2 & vc4, and tail CTA opening is blocked from openingIds
  const vCues = [
    { startMs: 0, endMs: 3200, text: '这个我可以留一件，你自己看这个型。' },
    { startMs: 5600, endMs: 8200, text: '看这低头玩手机助播' },
    { startMs: 9000, endMs: 11800, text: '这是涂了的手，看区别' },
    { startMs: 12000, endMs: 14800, text: '助播闭嘴中景画外音' },
    { startMs: 185000, endMs: 189000, text: '刷新去拍就可以了，现在是59块9到手两瓶' },
  ];
  const tailCands = [
    ...vCands.map((c) => ({
      ...c,
      tags: ['卖点'],
      details: {
        visualTag: vlmTagged.tags[c.id],
        composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], requires: [], excludes: [], conditions: {}, openingPolicy: 'curated-openings-v1', opening: { group: c.id, followup: '接' } },
      },
    })),
    {
      id: 'vc_tail',
      sourceId: 'sv',
      productId: 'pv',
      intervalId: 'iv',
      startMs: 185000,
      endMs: 189000,
      text: '刷新去拍就可以了，现在是59块9到手两瓶',
      cueRange: [4, 4],
      tags: ['价格机制', '行动指令'],
      details: {
        composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['price', 'purchase'], price: { kind: 'current', evidence: [4] }, requires: [], excludes: [], conditions: {} },
      },
    },
  ];
  const orderVisCheck = inspectAiOrderInput({
    scope: { sourceId: 'sv', productId: 'pv', intervalId: 'iv', startMs: 0, endMs: 200000 },
    cues: vCues,
    cueIndices: [0, 1, 2, 3, 4],
    candidates: tailCands,
    editorGradeRules: true,
    flexibleClosing: true,
  });
  assert.ok(orderVisCheck.reviewItems.find((i) => i.candidateId === 'vc2')?.issues.some((x) => x.code === 'AI_ORDER_VISUAL_REJECT'));
  assert.equal(orderVisCheck.reviewItems.find((i) => i.candidateId === 'vc4')?.issues.some((x) => x.code === 'AI_ORDER_VISUAL_REJECT'), true);
  assert.equal(orderVisCheck.openingIds.includes('vc_tail'), false, 'tail wrap-up CTA must not enter openingIds');

  // Same opening.group keeps higher-scoring price-comparison hook instead of shorter generic trailing clause
  const groupedOpeningCheck = inspectAiCuratedInput({
    scope: { sourceId: 'sg', productId: 'pg', intervalId: 'ig', startMs: 0, endMs: 20000 },
    cues: [
      { startMs: 0, endMs: 3200, text: '卖269的东西，几百的，' },
      { startMs: 3200, endMs: 4300, text: '你自己看有多好。' },
      { startMs: 5000, endMs: 8000, text: '全羊毛面料保暖。' },
      { startMs: 9000, endMs: 12000, text: '直接去拍。' },
    ],
    cueIndices: [0, 1, 2, 3],
    candidates: [
      {
        id: 'op-price',
        sourceId: 'sg', productId: 'pg', intervalId: 'ig',
        startMs: 0, endMs: 3200, text: '卖269的东西，几百的，', cueRange: [0, 0], tags: ['价格机制', '钩子'],
        details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['price', 'hook'], price: { kind: 'reference', evidence: [0] }, requires: [], excludes: [], conditions: {}, openingPolicy: 'curated-openings-v1', opening: { group: '269好几百品质', followup: '接卖点' } } },
      },
      {
        id: 'op-short',
        sourceId: 'sg', productId: 'pg', intervalId: 'ig',
        startMs: 3200, endMs: 4300, text: '你自己看有多好。', cueRange: [1, 1], tags: ['钩子'],
        details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['hook'], requires: [], excludes: [], conditions: {}, openingPolicy: 'curated-openings-v1', opening: { group: '269好几百品质', followup: '接卖点' } } },
      },
      {
        id: 'op-core',
        sourceId: 'sg', productId: 'pg', intervalId: 'ig',
        startMs: 5000, endMs: 8000, text: '全羊毛面料保暖。', cueRange: [2, 2], tags: ['卖点'],
        details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'primary', requires: [], excludes: [], conditions: {} } },
      },
      {
        id: 'op-buy',
        sourceId: 'sg', productId: 'pg', intervalId: 'ig',
        startMs: 9000, endMs: 12000, text: '直接去拍。', cueRange: [3, 3], tags: ['行动指令'],
        details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['purchase'], requires: [], excludes: [], conditions: {} } },
      },
    ],
    editorGradeRules: true,
    flexibleClosing: true,
  });
  assert.equal(groupedOpeningCheck.openingIds[0], 'op-price', 'same opening.group must prefer price-comparison hook over shorter generic phrase');

  // Visual Payoff Lock extends "你自己看这个型" by 1.2s-2.5s (up to 5.5s) and passes isVerifiedPhysicalCut
  assert.equal(detectVisualPayoffTrigger('这个我可以留一件，你自己看这个型。').hasVisualPayoffTrigger, true);
  const payoffCand = structuredClone(tailCands[0]);
  const payoffRes = await applyVisualPayoffExtensions(visDir, { id: 'sv', assetPath: 'assets/v.mp4', durationMs: 20000 }, [payoffCand], {
    cues: vCues,
    lightVisualTags: vlmTagged.tags,
    scopeEndMs: 20000,
    extractRgbFrame: async () => makeSolidRgb(160, 130, 120),
    encodeCollage: async () => Buffer.from('fake-jpeg'),
    visionClient: async () => ({ payoffValid: true, recommendedExtendMs: 2000, shotType: 'upper_body_showcase', reason: '主播展示上身版型' }),
  });
  assert.equal(payoffRes.extensions.length, 1);
  assert.equal(payoffCand.endMs, 5200);
  assert.ok((payoffCand.endMs - payoffCand.startMs) <= MAX_VISUAL_PAYOFF_CUT_MS);
  assert.equal(payoffCand.details.granularity.visualPayoff.extensionMs, 2000);
  assert.equal(isVerifiedPhysicalCut(payoffCand, [vCues[0]]).valid, true);
  // Tampering with visualPayoff is rejected
  assert.equal(isVerifiedPhysicalCut({ ...payoffCand, endMs: 5201 }, [vCues[0]]).valid, false);
});

test('identical-interval role-split twins deduplicate VLM calls and inherit visualReject', async (t) => {
  const { extractLightweightVisualTags, propagateIdenticalIntervalVisualVerdicts } = await import('./lightweight-visual-tags.mjs');
  const tmpDir = await mkdtemp(join(tmpdir(), 'daocut-twin-visual-'));
  t.after(async () => { await rm(tmpDir, { recursive: true, force: true }); });
  await mkdir(join(tmpDir, 'assets'), { recursive: true });
  await writeFile(join(tmpDir, 'assets', 'clip.mp4'), Buffer.from('stub-video-bytes'));

  const makeRgb = (r, g, b) => {
    const buf = Buffer.alloc(256 * 456 * 3);
    for (let i = 0; i < buf.length; i += 3) {
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b;
    }
    return buf;
  };
  const twinA = { id: 'twin-a', startMs: 113100, endMs: 115500, text: '不要占订单' };
  const twinB = { id: 'twin-b', startMs: 113120, endMs: 115520, text: '不要占订单' };
  const normal = { id: 'host-ok', startMs: 5000, endMs: 7000, text: '看面料细节' };

  let vlmCallItemsCount = 0;
  const res = await extractLightweightVisualTags(
    tmpDir,
    { id: 'src-twin', assetPath: 'assets/clip.mp4' },
    [normal, twinA, twinB],
    {
      extractRgbFrame: async (_p, timeSec) => (timeSec >= 110 ? makeRgb(30, 30, 30) : makeRgb(210, 190, 170)),
      encodeCollage: async () => Buffer.from('jpeg-stub'),
      visionClient: async (req) => {
        const parsed = JSON.parse(req.input);
        vlmCallItemsCount += parsed.items.length;
        return {
          results: parsed.items.map((it) => ({
            row: it.row,
            label: /不要占订单/.test(it.text) ? 'head_down_reject' : 'host_up_facing',
            reason: /不要占订单/.test(it.text) ? '低头看手机' : '抬头讲解',
          })),
        };
      },
    },
  );
  assert.equal(vlmCallItemsCount, 2, 'twins within 150ms must only send one representative to VLM');
  assert.equal(res.tags['twin-a']?.visualReject, true);
  assert.equal(res.tags['twin-b']?.visualReject, true);
  assert.equal(res.tags['twin-b']?.vlmLabel, 'head_down_reject');

  // Direct propagation safeguard when disparate labels exist on identical intervals
  const manualTags = {
    'twin-a': { vlmLabel: 'head_down_reject', visualReject: true, visualReason: '低头废镜头' },
    'twin-b': { vlmLabel: 'host_up_facing', visualReject: false },
  };
  propagateIdenticalIntervalVisualVerdicts([twinA, twinB], manualTags);
  assert.equal(manualTags['twin-b'].visualReject, true);
  assert.equal(manualTags['twin-b'].vlmLabel, 'head_down_reject');
});

test('Codex audit hardening: twin cooldown, octave+centroid alignment, exact >4200ms cap, CTA-only split fallback, offline payoff & tail CTA', async (t) => {
  // 1) buildSiblingExclusionPool cools overlapping role-split twin candidates & twin closing purchases
  const fillerItems = Array.from({ length: 30 }, (_, idx) => ({
    candidateId: `filler-${idx}`,
    sourceId: 's',
    startMs: 50000 + idx * 3000,
    endMs: 52500 + idx * 3000,
    review: { roles: ['core'] },
  }));
  const eligibleItems = [
    { candidateId: 'h0', sourceId: 's', startMs: 0, endMs: 3000, review: { roles: ['hook'] } },
    { candidateId: 'core-a', sourceId: 's', startMs: 10000, endMs: 13000, review: { roles: ['core'] } },
    { candidateId: 'twin-trust', sourceId: 's', startMs: 10020, endMs: 13000, review: { roles: ['trust'] } },
    { candidateId: 'core-b', sourceId: 's', startMs: 20000, endMs: 23000, review: { roles: ['core'] } },
    { candidateId: 'p1', sourceId: 's', startMs: 30000, endMs: 32500, review: { roles: ['purchase'] } },
    { candidateId: 'p1-twin', sourceId: 's', startMs: 30000, endMs: 32500, review: { roles: ['purchase'] } },
    { candidateId: 'p2', sourceId: 's', startMs: 40000, endMs: 42000, review: { roles: ['purchase'] } },
    ...fillerItems,
  ];
  const candMap = new Map(eligibleItems.map((x) => [x.candidateId, x]));
  const pool = buildSiblingExclusionPool({
    openingId: 'h0',
    previousSequences: [['h0', 'core-a', 'p1']],
    eligibleItems,
    candidatesById: candMap,
  });
  assert.deepEqual(pool.excludedIds, [], 'core/pain/trust cooldown is abolished: no body unit is excluded');
  assert.deepEqual(pool.dependentExcludedIds, []);
  assert.equal(pool.physicalExclusionActive, false);
  assert.ok(pool.usedClosingPurchaseIds.includes('p1-twin'), 'overlapping twin closing purchase must be marked used');
  assert.deepEqual(pool.unusedPurchaseIds, ['p2']);

  // 2) alignSpeakersAcrossSegments enforces centroid match even when F0 matches & supports octave jumps when centroid matches
  const { alignSpeakersAcrossSegments } = await import('./audio-speaker-anchor.mjs');
  const alignCues = [
    { startMs: 0, endMs: 2000, text: 'ref1', speaker: '1', segmentId: 'w0' },
    { startMs: 2000, endMs: 4000, text: 'ref2', speaker: '1', segmentId: 'w0' },
    { startMs: 4000, endMs: 5000, text: 'ref-other', speaker: '2', segmentId: 'w0' },
    // Segment w1: label '1' has same F0 (190Hz) as ref1, but bright centroid (2900 vs 1100); label '2' is octave-doubled host (380Hz, centroid 1120)
    { startMs: 5000, endMs: 7000, text: 'other-person', speaker: '1', segmentId: 'w1' },
    { startMs: 7000, endMs: 9000, text: 'host-oct', speaker: '2', segmentId: 'w1' },
  ];
  const alignProfiles = [
    { f0Hz: 190, centroidHz: 1100, rmsDb: -16, highFreqRatio: 0.2, voicedFrames: 8 },
    { f0Hz: 192, centroidHz: 1110, rmsDb: -16, highFreqRatio: 0.2, voicedFrames: 8 },
    { f0Hz: 260, centroidHz: 2400, rmsDb: -16, highFreqRatio: 0.4, voicedFrames: 8 },
    { f0Hz: 190, centroidHz: 2900, rmsDb: -16, highFreqRatio: 0.45, voicedFrames: 8 },
    { f0Hz: 380, centroidHz: 1120, rmsDb: -15, highFreqRatio: 0.22, voicedFrames: 8 },
  ];
  const aligned = alignSpeakersAcrossSegments(alignCues, alignProfiles);
  assert.notEqual(aligned.cues[3].speaker, '1', 'label 1 with incompatible centroid must be remapped away');
  assert.equal(aligned.cues[4].speaker, '1', 'octave-shifted host with matching centroid must align to primary speaker 1');

  // 3) CTA-only split fallback across excised filler does not reintroduce 行动指令 on non-CTA half
  const ctaOnlyRes = await analyzeTextStructure({
    sourceId: 's-cta', productId: 'p-cta', intervalId: 'i-cta',
    rangeStartMs: 0, rangeEndMs: 6000,
    cues: [
      { startMs: 0, endMs: 2200, text: '怪不得这么轻便，' },
      { startMs: 2220, endMs: 2280, text: '那个。' },
      { startMs: 2300, endMs: 5500, text: '直接去拍。' },
    ],
    words: [
      { startMs: 0, endMs: 1000, text: '怪不得' }, { startMs: 1000, endMs: 2200, text: '这么轻便' },
      { startMs: 2220, endMs: 2280, text: '那个' },
      { startMs: 2300, endMs: 3800, text: '直接' }, { startMs: 3800, endMs: 5500, text: '去拍' },
    ],
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{
        firstCue: 0, lastCue: 2, tags: ['行动指令'],
        subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [],
      }],
      issues: [],
    }),
  });
  const nonCtaClause = ctaOnlyRes.candidates.find((c) => /轻便/.test(c.text));
  assert.ok(nonCtaClause && !nonCtaClause.tags.includes('行动指令') && nonCtaClause.tags.includes('卖点'));

  // 4) Natural >4.2s semantic candidate is accepted under editorGradeRules (no AI_ORDER_CLIP_TOO_LONG) and passes isVerifiedPhysicalCut
  const longCue = { startMs: 0, endMs: 5800, text: '这是一段超过四点二秒的纯口播完整语义测试句子' };
  const longCand = { id: 'long1', sourceId: 'sl', productId: 'pl', intervalId: 'il', startMs: 0, endMs: 5800, text: longCue.text, cueRange: [0, 0], tags: ['卖点'], details: { composition: { status: 'confirmed', roles: ['core'], subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } };
  assert.equal(isVerifiedPhysicalCut(longCand, [longCue], null).valid, true);
  const longOrder = inspectAiOrderInput({
    scope: { sourceId: 'sl', productId: 'pl', intervalId: 'il', startMs: 0, endMs: 20000 },
    cues: [longCue],
    words: [
      { startMs: 0, endMs: 2800, text: '这是一段超过四点二秒的' },
      { startMs: 2800, endMs: 5800, text: '纯口播完整语义测试句子' },
    ],
    candidates: [longCand], editorGradeRules: true, flexibleClosing: true,
  });
  assert.equal(longOrder.issues.some((i) => i.code === 'AI_ORDER_CLIP_TOO_LONG'), false);

  // 5) Offline visual payoff fallback rejects static host_up_facing without closeup_showcase
  const { applyVisualPayoffExtensions } = await import('./lightweight-visual-tags.mjs');
  const tmpPay = await mkdtemp(join(tmpdir(), 'daocut-payoff-fb-'));
  t.after(async () => { await rm(tmpPay, { recursive: true, force: true }); });
  await mkdir(join(tmpPay, 'assets'), { recursive: true });
  await writeFile(join(tmpPay, 'assets', 'p.mp4'), Buffer.from('stub'));
  const skinRgb = Buffer.alloc(256 * 456 * 3);
  for (let i = 0; i < skinRgb.length; i += 3) { skinRgb[i] = 220; skinRgb[i + 1] = 175; skinRgb[i + 2] = 145; }
  const offlinePay = await applyVisualPayoffExtensions(
    tmpPay, { id: 'sp', assetPath: 'assets/p.mp4', durationMs: 20000 },
    [{ id: 'pc1', startMs: 1000, endMs: 3200, text: '你自己看这个型', details: {} }],
    { extractRgbFrame: async () => skinRgb },
  );
  assert.equal(offlinePay.extensions.length, 0, 'offline local fallback must not extend static host_up_facing');

  // 6) Tail CTA disqualification catches unpunctuated "你们现在刷新去拍两瓶", short scopes (>=40s), & curated openings
  const tailCues = [
    { startMs: 0, endMs: 3000, text: '平时专柜卖269' },
    { startMs: 12000, endMs: 15000, text: '你们现在刷新去拍两瓶' },
    { startMs: 52000, endMs: 55000, text: '是的，刷新去拍两瓶' },
    { startMs: 56000, endMs: 58500, text: '最后十单赶紧抢' },
  ];
  const tailCands = [
    { id: 't0', sourceId: 'st', productId: 'pt', intervalId: 'it', startMs: 0, endMs: 3000, text: tailCues[0].text, cueRange: [0, 0], tags: ['价格机制'], details: { composition: { status: 'confirmed', openingPolicy: 'curated-openings-v1', opening: { group: 'p', followup: 'next' }, roles: ['price'], subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'tMid', sourceId: 'st', productId: 'pt', intervalId: 'it', startMs: 12000, endMs: 15000, text: tailCues[1].text, cueRange: [1, 1], tags: ['钩子'], details: { composition: { status: 'confirmed', openingPolicy: 'curated-openings-v1', opening: { group: 'm', followup: 'next' }, roles: ['hook'], subject: { kind: 'self', evidence: [1] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 't1', sourceId: 'st', productId: 'pt', intervalId: 'it', startMs: 52000, endMs: 55000, text: tailCues[2].text, cueRange: [2, 2], tags: ['钩子'], details: { composition: { status: 'confirmed', openingPolicy: 'curated-openings-v1', opening: { group: 'q', followup: 'next' }, roles: ['hook'], subject: { kind: 'self', evidence: [2] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 't2', sourceId: 'st', productId: 'pt', intervalId: 'it', startMs: 56000, endMs: 58500, text: tailCues[3].text, cueRange: [3, 3], tags: ['钩子'], details: { composition: { status: 'confirmed', openingPolicy: 'curated-openings-v1', opening: { group: 'r', followup: 'next' }, roles: ['hook'], subject: { kind: 'self', evidence: [3] }, conditions: {}, requires: [], excludes: [] } } },
  ];
  const tailCurated = inspectAiCuratedInput({
    scope: { sourceId: 'st', productId: 'pt', intervalId: 'it', startMs: 0, endMs: 60000 },
    cues: tailCues, candidates: tailCands, editorGradeRules: true, flexibleClosing: true,
  });
  assert.deepEqual(tailCurated.openingIds, ['t0']);
});

test('0.2.94 editorial hardening: closing purchase & no premature CTA, scarce closing/numeric-price exemption, 4.36s semantic hook, & stutter-tail trim', async (t) => {
  const { hasNumericPriceDigit, hasTrailingStutterClause, MAX_OPENING_HOOK_CUT_MS } = await import('./speech-granularity.mjs');
  const { validateSiblingVariantExclusion } = await import('./structure-composition.mjs');
  assert.equal(hasNumericPriceDigit('卖269的东西，几百的，你自己看有多好。'), true);
  assert.equal(hasNumericPriceDigit('70。70。'), true);
  assert.equal(hasNumericPriceDigit('才卖的今天那个59的价格，'), true);
  assert.equal(hasNumericPriceDigit('这是清货清来的，才做的这么便宜'), false);
  assert.equal(hasNumericPriceDigit('我今天请你用，我只收包装钱。'), false);
  assert.equal(hasNumericPriceDigit('再贴300单，上500件，321一号链接'), false);
  assert.equal(hasTrailingStutterClause('你现在买那个价格就收了你一个包装钱，而且今天是发。'), true);
  assert.equal(hasTrailingStutterClause('你现在买那个价格就收了你一个包装钱。'), false);

  // 1) Stutter tail "而且今天是发。" stripped cleanly by wordTrim & validated by isVerifiedPhysicalCut
  const stutterCues = [
    { startMs: 292400, endMs: 296560, text: '是的，你现在买那个价格就收了你一个包装钱，而且今天是发。' },
  ];
  const stutterWords = [
    { startMs: 292400, endMs: 292480, text: '是' }, { startMs: 292480, endMs: 292680, text: '的' },
    { startMs: 292880, endMs: 293080, text: '你' }, { startMs: 293080, endMs: 293200, text: '现' },
    { startMs: 293200, endMs: 293280, text: '在' }, { startMs: 293280, endMs: 293440, text: '买' },
    { startMs: 293440, endMs: 293560, text: '那' }, { startMs: 293560, endMs: 293640, text: '个' },
    { startMs: 293640, endMs: 293720, text: '价' }, { startMs: 293720, endMs: 293800, text: '格' },
    { startMs: 293800, endMs: 293960, text: '就' }, { startMs: 293960, endMs: 294080, text: '收' },
    { startMs: 294080, endMs: 294200, text: '了' }, { startMs: 294200, endMs: 294280, text: '你' },
    { startMs: 294280, endMs: 294400, text: '一' }, { startMs: 294400, endMs: 294520, text: '个' },
    { startMs: 294520, endMs: 294720, text: '包' }, { startMs: 294720, endMs: 294880, text: '装' },
    { startMs: 294920, endMs: 295160, text: '钱' }, { startMs: 295400, endMs: 295600, text: '而' },
    { startMs: 295600, endMs: 295760, text: '且' }, { startMs: 295760, endMs: 295960, text: '今' },
    { startMs: 295960, endMs: 296080, text: '天' }, { startMs: 296080, endMs: 296320, text: '是' },
    { startMs: 296320, endMs: 296560, text: '发' },
  ];
  const stutterRes = await analyzeTextStructure({
    sourceId: 's-st', productId: 'p-st', intervalId: 'i-st',
    rangeStartMs: 292000, rangeEndMs: 297000,
    cues: stutterCues, words: stutterWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['价格机制', '福利机制'], subject: { kind: 'self', evidence: [0] }, price: { kind: 'current', evidence: [0] }, conditions: {}, requires: [], excludes: [] }],
      issues: [],
    }),
  });
  assert.equal(stutterRes.candidates.length, 1);
  assert.equal(hasTrailingStutterClause(stutterRes.candidates[0].text), false);
  assert.ok(stutterRes.candidates[0].text.endsWith('包装钱'));
  assert.equal(isVerifiedPhysicalCut(stutterRes.candidates[0], stutterCues, stutterWords).valid, true);

  // 2) Full 4.36s opening hook survives unsplit (all semantic cuts <= 6.5s stay unsplit)
  const hookCues = [{ startMs: 2560, endMs: 6920, text: '卖269的东西，好几百的，你自己看有多好。' }];
  const hookWords = [
    { startMs: 2560, endMs: 3200, text: '卖269' }, { startMs: 3200, endMs: 4200, text: '的东西，' },
    { startMs: 4200, endMs: 5600, text: '好几百的，' }, { startMs: 5600, endMs: 6920, text: '你自己看有多好。' },
  ];
  const hookRes = await analyzeTextStructure({
    sourceId: 's-hk', productId: 'p-hk', intervalId: 'i-hk',
    rangeStartMs: 2000, rangeEndMs: 7500, cues: hookCues, words: hookWords,
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['价格机制', '钩子'], subject: { kind: 'self', evidence: [0] }, price: { kind: 'reference', evidence: [0] }, opening: { group: '高反差', followup: '卖点' }, conditions: {}, requires: [], excludes: [] }],
      issues: [],
    }),
  });
  assert.equal(hookRes.candidates.length, 1);
  assert.equal(hookRes.candidates[0].endMs - hookRes.candidates[0].startMs, 4360);
  assert.ok((hookRes.candidates[0].endMs - hookRes.candidates[0].startMs) <= MAX_OPENING_HOOK_CUT_MS);

  // 3) Codex regressions: valid negative verbs must NOT be stripped ("这个颜色今天不卖。"), non-price numbers stay ignored,
  //    genuine core+purchase with CTA text is allowed mid-body, and zero tail purchases yields null closing exemption.
  assert.equal(hasNumericPriceDigit('2026新款今天首发'), false);
  assert.equal(hasNumericPriceDigit('直播间已经来了269人'), false);
  assert.equal(hasNumericPriceDigit('衣长70胸围100'), false);
  assert.equal(hasNumericPriceDigit('9.9'), true);
  assert.equal(hasNumericPriceDigit('9.9上车'), true);
  assert.equal(hasNumericPriceDigit('原来9.9'), true);
  assert.equal(hasTrailingStutterClause('这个颜色今天不卖。'), false);
  const negVerbRes = await analyzeTextStructure({
    sourceId: 's-neg', productId: 'p-neg', intervalId: 'i-neg',
    rangeStartMs: 0, rangeEndMs: 3000,
    cues: [{ startMs: 0, endMs: 2400, text: '这个颜色今天不卖。' }],
    words: [
      { startMs: 0, endMs: 500, text: '这个' }, { startMs: 500, endMs: 1000, text: '颜色' },
      { startMs: 1000, endMs: 1500, text: '今天' }, { startMs: 1500, endMs: 1900, text: '不' },
      { startMs: 1900, endMs: 2400, text: '卖' },
    ],
    client: async () => ({
      schema: 'complete-speech-v1',
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] }],
      issues: [],
    }),
  });
  assert.equal(negVerbRes.candidates[0].text, '这个颜色今天不卖。');

  // 4) AI_MISSING_CLOSING_PURCHASE, AI_PREMATURE_PURCHASE_CTA (vs genuine core+purchase), AI_MISSING_NUMERIC_CURRENT_PRICE, and zero tail purchase
  const f = makeEditorGradeFixture();
  const noClose = validateAiStructureResponse(f, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c2', 'c3', 'c5', 'c6']],
  });
  assert.ok(noClose.issues.some((i) => i.code === 'AI_MISSING_CLOSING_PURCHASE'));

  // Premature pure CTA c1 at part 1 before body cores -> AI_PREMATURE_PURCHASE_CTA
  const premature = validateAiStructureResponse(f, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c1', 'c3', 'c5', 'c9']],
  });
  assert.ok(premature.issues.some((i) => i.code === 'AI_PREMATURE_PURCHASE_CTA'));

  // Genuine core+purchase containing CTA phrases without product keyword whitelisting (e.g. "真皮大容量，买完了告诉我") is allowed mid-body,
  // while a mid-body pure CTA between cores (hook -> core -> 上300 -> core2 -> purchase) is rejected.
  const genuineCoreCta = makeEditorGradeFixture();
  genuineCoreCta.engineInput.candidates[3].text = '真皮大容量，买完了告诉我';
  genuineCoreCta.engineInput.cues[3].text = '真皮大容量，买完了告诉我';
  genuineCoreCta.engineInput.candidates[3].details.composition.roles = ['core', 'purchase'];
  genuineCoreCta.engineInput.candidates[3].details.composition.coreTier = 'primary';
  const genuineCoreCtaOk = validateAiStructureResponse(genuineCoreCta, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c3', 'c5', 'c9']],
  });
  assert.equal(genuineCoreCtaOk.plans.length, 1, `genuine core+purchase should pass: ${JSON.stringify(genuineCoreCtaOk.issues)}`);

  const midPureCtaFixture = makeEditorGradeFixture();
  midPureCtaFixture.engineInput.candidates[3].startMs = 22000;
  midPureCtaFixture.engineInput.candidates[3].endMs = 31000;
  midPureCtaFixture.engineInput.candidates[4].text = '上300上300';
  midPureCtaFixture.engineInput.cues[4].text = '上300上300';
  midPureCtaFixture.engineInput.candidates[4].details.composition.roles = ['purchase'];
  const midPureCtaRejected = validateAiStructureResponse(midPureCtaFixture, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c3', 'c4', 'c5', 'c9']],
  });
  assert.ok(midPureCtaRejected.issues.some((i) => i.code === 'AI_PREMATURE_PURCHASE_CTA'));

  // Hook with reference numeric price ("129") lacking numeric current price ("59") -> AI_MISSING_NUMERIC_CURRENT_PRICE; with numeric current ("59") -> passes;
  // Non-price numeric hook (e.g. "2026新款今天首发") without audited non-current price kind -> NOT flagged.
  const numFixture = makeEditorGradeFixture();
  numFixture.engineInput.candidates[14].startMs = 159500;
  numFixture.engineInput.candidates[14].endMs = 164500;
  numFixture.engineInput.cues[14].startMs = 159500;
  numFixture.engineInput.cues[14].endMs = 164500;
  const cIdx0 = numFixture.engineInput.cues.length;
  numFixture.engineInput.cues.push(
    { startMs: 145000, endMs: 148000, text: '明天卖一百二十九，' },
    { startMs: 154500, endMs: 157000, text: '我今天只收包装钱。' },
    { startMs: 157500, endMs: 159500, text: '才卖今天那个59的价格，' },
    { startMs: 148000, endMs: 150500, text: '2026新款今天首发，闭眼入' },
  );
  if (Array.isArray(numFixture.engineInput.cueIndices)) {
    numFixture.engineInput.cueIndices.push(cIdx0, cIdx0 + 1, cIdx0 + 2, cIdx0 + 3);
  }
  numFixture.engineInput.candidates.push(
    {
      id: 'pRefHook', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294',
      startMs: 145000, endMs: 148000, text: '明天卖一百二十九，', cueRange: [cIdx0, cIdx0], tags: ['钩子', '价格机制'],
      details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', openingPolicy: 'curated-openings-v1', opening: { group: '原价悬念', followup: '卖点' }, roles: ['price', 'hook'], price: { kind: 'reference', evidence: [0] }, subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } },
    },
    {
      id: 'pVagueCur', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294',
      startMs: 154500, endMs: 157000, text: '我今天只收包装钱。', cueRange: [cIdx0 + 1, cIdx0 + 1], tags: ['价格机制'],
      details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['price'], price: { kind: 'current', evidence: [0] }, subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } },
    },
    {
      id: 'pNumCur', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294',
      startMs: 157500, endMs: 159500, text: '才卖今天那个59的价格，', cueRange: [cIdx0 + 2, cIdx0 + 2], tags: ['价格机制'],
      details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['price'], price: { kind: 'current', evidence: [0] }, subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } },
    },
    {
      id: 'pNonPriceHook', sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294',
      startMs: 148000, endMs: 150500, text: '2026新款今天首发，闭眼入', cueRange: [cIdx0 + 3, cIdx0 + 3], tags: ['钩子'],
      details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', openingPolicy: 'curated-openings-v1', opening: { group: '新款', followup: '卖点' }, roles: ['hook'], subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } },
    },
  );
  const numPrices = [
    ...editorPrices,
    { id: 'pRefHook', kind: 'reference', evidence: [cIdx0] },
    { id: 'pVagueCur', kind: 'current', evidence: [cIdx0 + 1] },
    { id: 'pNumCur', kind: 'current', evidence: [cIdx0 + 2] },
  ];
  const missingNumPrice = validateAiStructureResponse(numFixture, {
    schema: AI_STRUCTURE_VERSION,
    prices: numPrices,
    plans: [['pRefHook', 'c2', 'c3', 'c5', 'pVagueCur', 'c14']],
  });
  assert.ok(missingNumPrice.issues.some((i) => i.code === 'AI_MISSING_NUMERIC_CURRENT_PRICE'));

  const withNumPrice = validateAiStructureResponse(numFixture, {
    schema: AI_STRUCTURE_VERSION,
    prices: numPrices,
    plans: [['pRefHook', 'c2', 'c3', 'c5', 'pNumCur', 'c14']],
  });
  assert.equal(withNumPrice.plans.length, 1, `plan with numeric current price must pass: ${JSON.stringify(withNumPrice.issues)}`);

  const nonPriceHookOk = validateAiStructureResponse(numFixture, {
    schema: AI_STRUCTURE_VERSION,
    prices: numPrices,
    plans: [['pNonPriceHook', 'c2', 'c3', 'c5', 'pVagueCur', 'c14']],
  });
  assert.equal(nonPriceHookOk.plans.length, 1, `non-price numeric hook must not require numeric price: ${JSON.stringify(nonPriceHookOk.issues)}`);

  // Test scarce closing purchase, scarce numeric price anchor, & zero-tail purchase no-fallback
  const scarceItems = Array.from({ length: 36 }, (_, idx) => ({
    candidateId: `sc-${idx}`, sourceId: 's', startMs: idx * 3000, endMs: idx * 3000 + 2000,
    text: `卖点片段${idx}`,
    review: { roles: idx === 0 ? ['hook'] : ['core'] },
  }));
  // Add ONE numeric current price + ONE vague current price + ONE single tail closing purchase (2.3s)
  scarceItems.push(
    { candidateId: 'price-vague', sourceId: 's', startMs: 120000, endMs: 122200, text: '只收包装钱', review: { roles: ['price'], price: { kind: 'current' } } },
    { candidateId: 'price-59', sourceId: 's', startMs: 125000, endMs: 126800, text: '才卖今天59的价格', review: { roles: ['price'], price: { kind: 'current' } } },
    { candidateId: 'close-tail', sourceId: 's', startMs: 140000, endMs: 142300, text: '再贴300单以后没有了', review: { roles: ['purchase'] } },
  );
  const scarceById = new Map(scarceItems.map((x) => [x.candidateId, x]));
  const sPool = buildSiblingExclusionPool({
    openingId: 'sc-0',
    previousSequences: [['sc-0', 'sc-1', 'sc-2', 'sc-3', 'sc-4', 'price-59', 'close-tail']],
    eligibleItems: scarceItems,
    candidatesById: scarceById,
  });
  assert.equal(sPool.exemptPriceAnchorId, 'price-59', 'only numeric current price anchor must be exempted when scarce');
  assert.equal(sPool.exemptClosingPurchaseId, 'close-tail', 'sole tail host closing purchase (<=2.6s) must be exempted when tail purchases < 3');
  const sibOk = validateSiblingVariantExclusion({
    sequence: ['sc-0', 'sc-10', 'sc-11', 'sc-12', 'sc-13', 'price-59', 'close-tail'],
    priorSiblings: [['sc-0', 'sc-1', 'sc-2', 'sc-3', 'sc-4', 'price-59', 'close-tail']],
    eligibleItems: scarceItems,
    candidatesById: scarceById,
  });
  assert.equal(sibOk.ok, true, `scarce exempt anchors must allow sibling completion: ${JSON.stringify(sibOk)}`);

  // Zero host purchases -> exemptClosingPurchaseId is null; when an eligible <=2.6s host purchase exists anywhere, it is exempted when < 3 exist
  const zeroPurchasePool = buildSiblingExclusionPool({
    openingId: 'sc-0',
    previousSequences: [['sc-0', 'sc-1']],
    eligibleItems: scarceItems.slice(0, 10),
    candidatesById: scarceById,
  });
  assert.equal(zeroPurchasePool.exemptClosingPurchaseId, null, 'zero eligible host purchases yields null exemptClosingPurchaseId');
  const earlyPurchasePool = buildSiblingExclusionPool({
    openingId: 'sc-0',
    previousSequences: [['sc-0', 'sc-1']],
    eligibleItems: [
      ...scarceItems.slice(0, 10),
      { candidateId: 'early-cta', sourceId: 's', startMs: 1000, endMs: 2500, text: '准备321', review: { roles: ['purchase'] } },
    ],
    candidatesById: scarceById,
  });
  assert.equal(earlyPurchasePool.exemptClosingPurchaseId, 'early-cta', 'eligible host purchase anywhere is allowed under Golden 5-Stage');

  // Visual Payoff Lock extends >4.2s semantic clip (e.g. 5.0s -> 7.0s) cleanly
  const tmpPayLong = await mkdtemp(join(verifyTmpRoot, 'payoff-long-'));
  t.after(() => rm(tmpPayLong, { recursive: true, force: true }));
  await mkdir(join(tmpPayLong, 'assets'), { recursive: true });
  await writeFile(join(tmpPayLong, 'assets', 'p.mp4'), Buffer.from('stub'));
  const longPayoffCue = { startMs: 1000, endMs: 6000, text: '大家看这个美利奴全羊毛版型和手感，自己看这个型。' };
  const longPayoffCand = { id: 'lp1', startMs: 1000, endMs: 6000, text: longPayoffCue.text, cueRange: [0, 0], details: {} };
  const { applyVisualPayoffExtensions: applyPayoffExt } = await import('./lightweight-visual-tags.mjs');
  const rgbStub = Buffer.alloc(256 * 456 * 3, 140);
  const longPayoffRes = await applyPayoffExt(
    tmpPayLong, { id: 'sp-l', assetPath: 'assets/p.mp4', durationMs: 20000 }, [longPayoffCand],
    {
      cues: [longPayoffCue],
      scopeEndMs: 20000,
      extractRgbFrame: async () => rgbStub,
      encodeCollage: async () => Buffer.from('fake-jpeg'),
      visionClient: async () => ({ payoffValid: true, recommendedExtendMs: 2000, shotType: 'upper_body_showcase', reason: '上身版型展示' }),
    },
  );
  assert.equal(longPayoffRes.extensions.length, 1);
  assert.equal(longPayoffCand.endMs, 8000);
  assert.equal(MAX_VISUAL_PAYOFF_CUT_MS, 30000);
  assert.equal(isVerifiedPhysicalCut(longPayoffCand, [longPayoffCue]).valid, true);
});


test('0.2.94 regression: a sole soft audience-fit "purchase" never deadlocks v12 closing into zero plans', () => {
  const softText = '包括法令纹、川字纹的人去买它';
  const f = makeEditorGradeFixture();
  for (const cand of f.engineInput.candidates) {
    if (!cand.details.composition.roles.includes('purchase') || cand.id === 'c9') continue;
    cand.details.composition.speakerRole = 'offscreen_assistant';
    cand.details.composition.status = 'pending';
  }
  const c9 = f.engineInput.candidates.find((c) => c.id === 'c9');
  c9.text = softText; f.engineInput.cues[9].text = softText;
  // Inspection excludes the weak line from purchase eligibility with the same criterion as AI_WEAK_CLOSING_PURCHASE
  const inspected = inspectAiOrderInput(flexibleInput(f, AI_STRUCTURE_VERSION).engineInput);
  assert.ok(inspected.reviewItems.find((i) => i.candidateId === 'c9').issues.some((i) => i.code === 'AI_WEAK_CLOSING_PURCHASE'));
  // Smart fallback: the plan closes on the verified offer instead of being forced into an always-rejected purchase ending
  const ok = validateAiStructureResponse(f, { schema: AI_STRUCTURE_VERSION, prices: editorPrices, plans: [['c0', 'c2', 'c3', 'c10']] });
  assert.equal(ok.plans.length, 1, `soft-only purchase must fall back to offer closing: ${JSON.stringify(ok.issues)}`);
  assert.equal(ok.issues.some((i) => i.code === 'AI_MISSING_CLOSING_PURCHASE'), false);
  const weakEnd = validateAiStructureResponse(f, { schema: AI_STRUCTURE_VERSION, prices: editorPrices, plans: [['c0', 'c2', 'c3', 'c9']] });
  assert.equal(weakEnd.plans.length, 0, 'the weak line itself still cannot close a plan');

  // A compound soft line keeps its substantive role but loses the purchase role
  const compound = makeEditorGradeFixture();
  const c5 = compound.engineInput.candidates.find((c) => c.id === 'c5');
  c5.text = `黑白米三色百搭，${softText}`; compound.engineInput.cues[5].text = c5.text;
  c5.details.composition.roles = ['core', 'purchase'];
  const compoundInspected = inspectAiOrderInput(flexibleInput(compound, AI_STRUCTURE_VERSION).engineInput);
  const compoundItem = compoundInspected.reviewItems.find((i) => i.candidateId === 'c5');
  assert.deepEqual(compoundItem.review.roles, ['core']);
  assert.equal(compoundItem.issues.length, 0);
});

test('0.2.94 regression: adjacent independent selling points without sentence punctuation reorder freely; continuation stays one block', () => {
  const build = (second) => {
    const fx = makeEditorGradeFixture();
    fx.engineInput.scope.endMs = 220000;
    const base = fx.engineInput.cues.length;
    const rows = [
      { id: 'adjX', startMs: 170000, endMs: 173000, text: '这个面料是新疆长绒棉的' },
      { id: 'adjY', startMs: 173300, endMs: 176500, text: second },
    ];
    rows.forEach((row, k) => {
      fx.engineInput.cues.push({ startMs: row.startMs, endMs: row.endMs, text: row.text });
      fx.engineInput.cueIndices.push(base + k);
      fx.engineInput.candidates.push({ id: row.id, sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: row.startMs, endMs: row.endMs, text: row.text, cueRange: [base + k, base + k], tags: ['卖点'],
        details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'secondary', subject: { kind: 'self', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } });
    });
    return fx;
  };
  // Distinct topics 300ms apart, Doubao-style text without 。！？ -> independent blocks, reversed order passes
  const independent = validateAiStructureResponse(build('颜色有黑白灰三种可以选'), { schema: AI_STRUCTURE_VERSION, prices: editorPrices, plans: [['c0', 'adjY', 'adjX', 'c9']] });
  assert.equal(independent.issues.some((i) => i.code === 'AI_INTERLEAVED_TIME_JUMP'), false, JSON.stringify(independent.issues));
  assert.equal(independent.plans.length, 1);
  // A clause opening with a continuation connector belongs to the previous point -> reversing it is rejected
  const continuation = validateAiStructureResponse(build('而且洗了不缩水不起球'), { schema: AI_STRUCTURE_VERSION, prices: editorPrices, plans: [['c0', 'adjY', 'adjX', 'c9']] });
  assert.ok(continuation.issues.some((i) => i.code === 'AI_INTERLEAVED_TIME_JUMP'));
  const inOrder = validateAiStructureResponse(build('而且洗了不缩水不起球'), { schema: AI_STRUCTURE_VERSION, prices: editorPrices, plans: [['c0', 'adjX', 'adjY', 'c9']] });
  assert.equal(inOrder.plans.length, 1, JSON.stringify(inOrder.issues));
});

test('0.2.94 regression: vision 429 backs off and recovers; text 429/503 backoff retries only rate limits', async () => {
  let calls = 0;
  const ok = { id: 'chat-1', choices: [{ message: { content: '{"results":[{"row":1,"label":"closeup_showcase","reason":"特写"}]}' } }] };
  const client = (statuses) => createDeepSeekVisionClient({
    allowCustomEndpoint: true,
    apiFormat: 'chat',
    getConfig: async () => ({ apiKey: 'synthetic-key', baseUrl: 'https://mock-ds.local', model: 'deepseek-flash' }),
    fetch: async () => {
      const status = statuses[calls] ?? 200; calls += 1;
      if (status !== 200) return new Response('{"error":"busy"}', { status, headers: { 'retry-after': '0.01' } });
      return new Response(JSON.stringify(ok), { status: 200 });
    },
  });
  const req = { system: 'sys', input: 'inp', images: [{ type: 'image', mimeType: 'image/jpeg', data: '/9j/4AAQ' }] };
  const recovered = await client([429, 503])(req);
  assert.equal(calls, 3, 'two rate-limited replies then success');
  assert.equal(recovered.results[0].label, 'closeup_showcase');
  calls = 0;
  await assert.rejects(client([500])(req), (err) => err.code === 'MODEL_HTTP' && err.httpStatus === 500);
  assert.equal(calls, 1, 'non rate-limit errors are not retried');
  calls = 0;
  await assert.rejects(client([429, 429, 429, 429])(req), (err) => err.code === 'MODEL_HTTP' && err.httpStatus === 429);
  assert.equal(calls, 4, 'bounded to 3 retries');

  const { runWithRateLimitBackoff } = await import('./text-structure.mjs');
  let textCalls = 0;
  const value = await runWithRateLimitBackoff(async () => { textCalls += 1; if (textCalls < 3) throw Object.assign(Error('busy'), { httpStatus: 429 }); return 'done'; }, { baseDelayMs: 1 });
  assert.equal(value, 'done'); assert.equal(textCalls, 3);
  textCalls = 0;
  await assert.rejects(runWithRateLimitBackoff(async () => { textCalls += 1; throw Object.assign(Error('bad json'), { code: 'MODEL_INVALID_JSON' }); }, { baseDelayMs: 1 }), /bad json/);
  assert.equal(textCalls, 1, 'non rate-limit text errors are never resent');
  textCalls = 0;
  await assert.rejects(runWithRateLimitBackoff(async () => { textCalls += 1; throw Object.assign(Error('busy'), { httpStatus: 503 }); }, { baseDelayMs: 1, maxRetries: 2 }), /busy/);
  assert.equal(textCalls, 3);
});
