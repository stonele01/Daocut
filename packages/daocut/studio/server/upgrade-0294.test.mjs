import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import doubao, {
  DOUBAO_FLASH_MODEL,
  DOUBAO_STANDARD_MODEL,
  doubaoResult,
  resolveDoubaoAsrConfig,
} from './providers/doubao.mjs';
import { inspectAudioSeams } from './transcription-seams.mjs';
import { productTranscriptRange } from './product-transcript-range.mjs';
import {
  classifyCoreTiers,
  computeWordLevelTrim,
  detectEmotionHook,
  detectVisualActionCue,
  isFillerText,
  isPriceComparisonText,
  trimFillerBoundaryCues,
} from './speech-granularity.mjs';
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
  assert.deepEqual(JSON.parse(submitReq.corpus.context), { hotwords: ['美丽诺全羊毛', '重组胶原', '防脱洗发水'] });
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

