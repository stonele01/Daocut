import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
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
  isFillerText,
  isPriceComparisonText,
  trimFillerBoundaryCues,
} from './speech-granularity.mjs';
import { analyzeTextStructure } from './text-structure.mjs';
import {
  computeFrameFeatures,
  extractLightweightVisualTags,
  LIGHTWEIGHT_VISUAL_TAGS_VERSION,
  scorePlanVisualContinuity,
  scoreVisualTransition,
  signatureSimilarity,
} from './lightweight-visual-tags.mjs';
import {
  AI_STRUCTURE_VERSION,
  createAiStructureRequest,
  validateAiStructureResponse,
} from './ai-structure.mjs';
import { inspectAiOrderInput } from './ai-structure-order.mjs';
import { inspectAiCuratedInput } from './ai-structure-curated.mjs';
import { structureTranscriptHash } from './live-analysis.mjs';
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
  const scope = { sourceId: 'src-294', productId: 'prod-294', intervalId: 'int-294', startMs: 0, endMs: 140000 };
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
    // c5: secondary core #1 (must come chronologically after c3 when both are in body)
    { id: 'c5', text: '黑白米三个主推色百搭耐脏，小个子和高个子都能穿', roles: ['core'], coreTier: 'secondary', startMs: 39000, endMs: 47000 },
    // c6: secondary core #2
    { id: 'c6', text: '全包边立体走线肩线显瘦，平时遛娃干活机洗都不变形', roles: ['core'], coreTier: 'secondary', startMs: 47000, endMs: 56000 },
    // c7: secondary core #3
    { id: 'c7', text: '配长靴短靴都好看，九成九买家真实好评回购', roles: ['core'], coreTier: 'secondary', startMs: 56000, endMs: 65000 },
    // c8: emotional late hook from later in the raw stream
    { id: 'c8', text: '真没见过这么玩的，全网比完这个价格简直疯了！', roles: ['hook', 'price'], startMs: 90000, endMs: 97000, opening: { group: '高情绪钩子', followup: '顺接产品介绍或痛点卖点' }, emotionHook: true, priceComparison: true },
    // c9: closing purchase
    { id: 'c9', text: '想要的姐妹赶紧去拍，倒数五秒下架链接', roles: ['purchase'], startMs: 100000, endMs: 108000 },
    // c10: offer
    { id: 'c10', text: '今天下单再额外送你一条同款羊毛围巾', roles: ['offer'], startMs: 65000, endMs: 73000 },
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
    },
    issues: [],
  };
}

const editorPrices = [
  { id: 'c0', kind: 'current', evidence: [0] },
  { id: 'c8', kind: 'current', evidence: [8] },
];

test('Doubao 2.0 ASR sends enable_emotion_detection & corpus.context only when configured and preserves additions through seams', async (t) => {
  // Backward compatible defaults
  const defaultCfg = resolveDoubaoAsrConfig();
  assert.equal(defaultCfg.mode, 'flash');
  assert.equal(defaultCfg.resourceId, DOUBAO_FLASH_MODEL);
  assert.equal(defaultCfg.enableEmotion, false);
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
  assert.deepEqual(trimmed, { firstCue: 1, lastCue: 2, trimmedLeadingCount: 1, trimmedTrailingCount: 1 });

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
    startMs: 1450,
    endMs: 3600,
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

test('v12 editor-grade rules enforce price+push hooks, optional intro, 2+1 fission quota, and strict mid-body startMs chronology', () => {
  const input = makeEditorGradeFixture();

  // Order inspection allows price-comparison + purchase combo as an opening in editorGradeRules
  const orderInspected = inspectAiOrderInput({ ...input.engineInput, editorGradeRules: true, flexibleClosing: true });
  assert.ok(orderInspected.openingIds.includes('c0'), 'price comparison opening c0 accepted');
  assert.ok(orderInspected.openingIds.includes('c8'), 'price comparison emotion hook c8 accepted');

  // Verify request payload advertises v12 rules & enriched tags
  const reqBody = JSON.parse(createAiStructureRequest(input).input);
  assert.equal(reqBody.rules.optionalIntro, true);
  assert.equal(reqBody.rules.bodyChronologicalCoreOrder, true);
  assert.deepEqual(reqBody.rules.fissionRatio, { primaryPlusSecondary: 2, secondaryMulti: 1 });
  assert.equal(reqBody.units.find((u) => u.id === 'c8')?.emotionHook, true);
  assert.equal(reqBody.units.find((u) => u.id === 'c0')?.priceComparison, true);
  assert.equal(reqBody.units.find((u) => u.id === 'c3')?.coreTier, 'primary');
  assert.equal(reqBody.units.find((u) => u.id === 'c5')?.coreTier, 'secondary');

  // 1) Valid 2+1 fission plans for hook c0:
  // Plan A: intro-free, price(c0) -> immediate purchase(c1) -> primary(c3) -> secondary(c5) (29s sourceMs >= 26s)
  // Plan B: with intro(c2), c0 -> intro(c2) -> primary(c3) -> secondary(c6) -> offer(c10) -> close purchase(c9)
  // Plan C: multi-secondary route (no primary!), c0 -> c4(pain) -> c5(sec) -> c6(sec) -> c7(sec) -> c9
  const planA = ['c0', 'c1', 'c3', 'c5'];
  const planB = ['c0', 'c2', 'c3', 'c6', 'c10', 'c9'];
  const planC = ['c0', 'c4', 'c5', 'c6', 'c7', 'c9'];
  const okRes = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [planA, planB, planC],
  });
  assert.equal(okRes.plans.length, 3, `expected all 3 2+1 fission plans accepted; issues=${JSON.stringify(okRes.issues)}`);
  assert.ok(okRes.plans.some((p) => p.hasIntro === false && p.pricePushMatched === true && p.priceEarly === true));
  assert.ok(okRes.plans.some((p) => p.hasIntro === true && p.fissionRole === 'primary-plus-secondary'));
  assert.ok(okRes.plans.some((p) => p.fissionRole === 'secondary-multi'));
  // Price comparison + immediate purchase hook plan ranks at top
  assert.equal(okRes.plans[0].pricePushMatched, true);

  // 2) Violation: 3rd primary-plus-secondary plan violates 2+1 quota -> AI_FISSION_QUOTA_MISMATCH
  const thirdPrimary = ['c0', 'c2', 'c3', 'c7', 'c9'];
  const quotaViolation = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [planA, planB, thirdPrimary],
  });
  assert.equal(quotaViolation.plans.length, 2);
  assert.ok(quotaViolation.issues.some((i) => i.code === 'AI_FISSION_QUOTA_MISMATCH'));

  // 3) Opening hook may jump-cut from late raw timestamp (c8@90000ms), while mid-body stays chronological (c3@22s -> c5@39s -> c9@100s)
  const lateHookValid = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c8', 'c3', 'c5', 'c6', 'c9']],
  });
  assert.equal(lateHookValid.plans.length, 1, `late hook with chronological body must pass: ${JSON.stringify(lateHookValid.issues)}`);

  // 4) Mid-body out-of-order (c5@39000ms BEFORE c3@22000ms) -> rejected with AI_BODY_CHRONOLOGY_VIOLATION
  const outOfOrderBody = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c8', 'c5', 'c3', 'c9']],
  });
  assert.equal(outOfOrderBody.plans.length, 0);
  assert.ok(outOfOrderBody.issues.some((i) => i.code === 'AI_BODY_CHRONOLOGY_VIOLATION'));

  // 5) v11 backward compatibility: intro-free is NOT accepted in v11, and out-of-order mid-body was allowed in v11
  const v11NoIntro = validateAiStructureResponse(input, {
    schema: 'ai-structure-plans-v11',
    prices: editorPrices,
    plans: [['c8', 'c5', 'c3', 'c9']],
  });
  assert.ok(v11NoIntro.issues.some((i) => i.code === 'AI_REQUIRED_CONTENT'));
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

  // 4) v12 strictly validates 2+1 fission structure (rejects primary-without-secondary and single-secondary)
  const input = makeEditorGradeFixture();
  const primaryOnlyBad = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [
      ['c0', 'c1', 'c2', 'c3', 'c4', 'c10'], // primary c3 only (no secondary!) -> must fail when multi-tier active
      ['c0', 'c2', 'c3', 'c6', 'c10', 'c9'],
    ],
  });
  assert.ok(primaryOnlyBad.issues.some((i) => i.code === 'AI_FISSION_QUOTA_MISMATCH'));
  assert.equal(primaryOnlyBad.plans.length, 1);

  const singleSecondaryBad = validateAiStructureResponse(input, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [
      ['c0', 'c1', 'c2', 'c4', 'c5', 'c9'], // only 1 secondary core (c5) -> must fail (>=2 required for secondary-multi)
      ['c0', 'c2', 'c3', 'c6', 'c10', 'c9'],
    ],
  });
  assert.ok(singleSecondaryBad.issues.some((i) => i.code === 'AI_FISSION_QUOTA_MISMATCH'));
  assert.equal(singleSecondaryBad.plans.length, 1);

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
  const reqSharedA = createAiStructureRequest(sharedA);
  const reqSharedB = createAiStructureRequest(sharedB);
  assert.deepEqual(reqSharedA, reqSharedB);
  assert.equal(JSON.parse(reqSharedA.input).units.find((u) => u.id === 'c0')?.visualTag, undefined);
  assert.equal(
    inspectAiPricedInput(flexibleInput(sharedA, AI_STRUCTURE_VERSION).engineInput).inputHash,
    inspectAiPricedInput(flexibleInput(sharedB, AI_STRUCTURE_VERSION).engineInput).inputHash,
  );
  // Local mode picks up lightVisualTags when candidate.details.visualTag is absent
  const localReqWithTags = JSON.parse(createAiStructureRequest({ ...sharedBase, visibility: 'local', lightVisualTags: { c0: { shotScale: 'closeup', actionDemo: true, productCloseup: true } } }).input);
  assert.equal(localReqWithTags.units.find((u) => u.id === 'c0')?.visualTag?.shotScale, 'closeup');
  // Historical v11 inputHash when localVisualHash is absent matches an explicit unset engineInput bit-for-bit
  const v11Unset = inspectAiPricedInput(flexibleInput(sharedBase, 'ai-structure-plans-v11').engineInput).inputHash;
  const v11WithNullExplicit = inspectAiPricedInput(flexibleInput({ ...sharedBase, engineInput: { ...sharedBase.engineInput, localVisualHash: undefined } }, 'ai-structure-plans-v11').engineInput).inputHash;
  assert.equal(v11Unset, v11WithNullExplicit);
  const localHashA = inspectAiPricedInput(flexibleInput({ ...sharedBase, engineInput: { ...sharedBase.engineInput, localVisualHash: 'aaa' } }, AI_STRUCTURE_VERSION).engineInput).inputHash;
  const localHashB = inspectAiPricedInput(flexibleInput({ ...sharedBase, engineInput: { ...sharedBase.engineInput, localVisualHash: 'bbb' } }, AI_STRUCTURE_VERSION).engineInput).inputHash;
  assert.notEqual(localHashA, localHashB);

  // 6) Mixed core+purchase opening followup (at openingEndIdx) and closing CTA both avoid false AI_BODY_CHRONOLOGY_VIOLATION
  const mixedClosingInput = makeEditorGradeFixture();
  mixedClosingInput.engineInput.candidates[9].details.composition.roles = ['core', 'purchase'];
  mixedClosingInput.engineInput.candidates[9].details.composition.coreTier = 'secondary';
  mixedClosingInput.engineInput.candidates[9].startMs = 40000;
  mixedClosingInput.engineInput.candidates[9].endMs = 46500;
  mixedClosingInput.engineInput.cues[9].startMs = 40000;
  mixedClosingInput.engineInput.cues[9].endMs = 46500;
  const mixedClosingOk = validateAiStructureResponse(mixedClosingInput, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c2', 'c3', 'c6', 'c9']],
  });
  assert.equal(mixedClosingOk.plans.length, 1, `mixed core+purchase closing must not trigger chronology violation: ${JSON.stringify(mixedClosingOk.issues)}`);

  const mixedFollowupInput = makeEditorGradeFixture();
  // Opening price (c0) -> immediate core+purchase jump-cut follow-up (c1 at 75000ms) -> mid-body c3 (22000ms) -> c5 (39000ms)
  mixedFollowupInput.engineInput.candidates[1].details.composition.roles = ['core', 'purchase'];
  mixedFollowupInput.engineInput.candidates[1].details.composition.coreTier = 'secondary';
  mixedFollowupInput.engineInput.candidates[1].startMs = 75000;
  mixedFollowupInput.engineInput.candidates[1].endMs = 83000;
  mixedFollowupInput.engineInput.cues[1].startMs = 75000;
  mixedFollowupInput.engineInput.cues[1].endMs = 83000;
  const mixedFollowupOk = validateAiStructureResponse(mixedFollowupInput, {
    schema: AI_STRUCTURE_VERSION,
    prices: editorPrices,
    plans: [['c0', 'c1', 'c3', 'c5']],
  });
  assert.equal(mixedFollowupOk.plans.length, 1, `mixed core+purchase opening followup must not trigger chronology violation: ${JSON.stringify(mixedFollowupOk.issues)}`);
});

test('Doubao 2.0 ASR enhanced parameters: speech_rate, volume, speaker diarization, enable_ddc: false, project product hotwords, graceful fallback, and acoustic/assistant ranking', async (t) => {
  // 1) Strict request lock & backward compatibility
  const flashBody = buildDoubaoRequestBody(resolveDoubaoAsrConfig(), { audioBase64: 'AAAA', audioFormat: 'mp3', productNames: ['全羊毛马甲'] });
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
      ['c8', 'c2', 'c3', 'c6', 'c10', 'c9'], // shout price opening + climax push
    ],
  });
  assert.equal(rankRes.plans.length, 2);
  assert.equal(rankRes.sequences[0][0], 'c8');
  assert.equal(rankRes.plans[0].acousticHookBoost, 35);
  assert.equal(rankRes.plans[0].climaxPurchasePush, true);
});

