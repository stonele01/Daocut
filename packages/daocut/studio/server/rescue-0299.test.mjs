import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AI_STRUCTURE_VERSION, validateAiStructureResponse } from './ai-structure.mjs';
import { inspectAiOrderInput, isSuspenseOrAnchorContrastHook } from './ai-structure-order.mjs';
import { flexibleInput, isEligibleNoPriceSeedingLecture } from './ai-structure-priced.mjs';
import { classifyLocalRgbVisual } from './lightweight-visual-tags.mjs';
import { createLiveAnalysis } from './live-analysis.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { isNonSellingPointCareOrSchedule } from './speech-granularity.mjs';
import { PREVIOUS_V5_TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_PROMPT } from './text-structure.mjs';
import { createWholeLivePipeline } from './whole-live-pipeline.mjs';

const RGB_W = 256;
const RGB_H = 456;

function makeTempBase() {
  return resolve(import.meta.dirname, '../../../../.tmp/rescue-0299-tests');
}

function makeForwardLeanRgb() {
  const buf = Buffer.alloc(RGB_W * RGB_H * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = 20;
    buf[i + 1] = 20;
    buf[i + 2] = 30;
  }
  // Host leaning lower / sideways into the camera with a raised hand skin patch in y: 0.43..0.56, x: 0.15..0.55
  for (let y = Math.floor(RGB_H * 0.43); y < Math.floor(RGB_H * 0.56); y++) {
    for (let x = Math.floor(RGB_W * 0.15); x < Math.floor(RGB_W * 0.55); x++) {
      const idx = (y * RGB_W + x) * 3;
      buf[idx] = 215;
      buf[idx + 1] = 172;
      buf[idx + 2] = 148;
    }
  }
  return buf;
}

function makeEditorInput({ cues, candidates, words, localVisualTags, scopeEndMs = 180000, editorGradeRules = false, wholeLiveRules = false } = {}) {
  return flexibleInput({
    source: { id: 'src-1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1' },
    engineInput: {
      sourceIdentity: 'src-id-1',
      scope: { sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: scopeEndMs },
      cues,
      cueIndices: cues.map((_, i) => i),
      candidates,
      ...(editorGradeRules ? { editorGradeRules: true } : {}),
      ...(wholeLiveRules ? { wholeLiveRules: true } : {}),
      ...(words ? { words } : {}),
      ...(localVisualTags ? { localVisualTags } : {}),
    },
  }, AI_STRUCTURE_VERSION);
}

const comp = (roles, extra = {}) => ({
  contract: 'complete-speech-v1',
  status: 'confirmed',
  roles,
  subject: { kind: 'self', evidence: [0] },
  conditions: {},
  requires: [],
  excludes: [],
  ...(extra.opening ? { openingPolicy: 'curated-openings-v1', opening: extra.opening } : {}),
  ...(extra.price ? { price: extra.price } : {}),
});

test('0.2.99 #1: blocks negative care warnings and off-topic schedule lines as selling points while keeping positive durability', () => {
  assert.equal(isNonSellingPointCareOrSchedule('这个价格不能机洗不能机洗，不能机洗。'), true);
  assert.equal(isNonSellingPointCareOrSchedule('这件衣服必须干洗，水温别超25度。'), true);
  assert.equal(isNonSellingPointCareOrSchedule('我们那个不是棉裤，明天来。'), true);
  assert.equal(isNonSellingPointCareOrSchedule('这批库存明天给你上，待会儿删链接。'), true);
  assert.equal(isNonSellingPointCareOrSchedule('机洗不变形，直接丢洗衣机洗。'), false);
  assert.equal(isNonSellingPointCareOrSchedule('机洗的话它是不会掉的，不起球不掉毛。'), false);

  const cues = [
    { startMs: 0, endMs: 12000, text: '不能机洗不能机洗。' },
    { startMs: 12500, endMs: 25000, text: '我们那个不是棉裤，明天来。' },
    { startMs: 25500, endMs: 40000, text: '机洗不变形，穿一整季都挺括。' },
  ];
  const candidates = [
    { id: 'c1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[0].text, startMs: 0, endMs: 12000, cueRange: [0, 0], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'c2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[1].text, startMs: 12500, endMs: 25000, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'c3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[2].text, startMs: 25500, endMs: 40000, cueRange: [2, 2], tags: ['卖点'], details: { composition: comp(['core']) } },
  ];
  const fx = makeEditorInput({ cues, candidates });
  const inspected = inspectAiOrderInput(fx.engineInput);
  const c1Issues = inspected.reviewItems.find(r => r.candidateId === 'c1')?.issues ?? [];
  const c2Issues = inspected.reviewItems.find(r => r.candidateId === 'c2')?.issues ?? [];
  const c3Issues = inspected.reviewItems.find(r => r.candidateId === 'c3')?.issues ?? [];
  assert.ok(c1Issues.some(i => i.code === 'AI_ORDER_NON_SELLING_POINT'));
  assert.ok(c2Issues.some(i => i.code === 'AI_ORDER_NON_SELLING_POINT'));
  assert.equal(c3Issues.length, 0);
  assert.equal(inspected.eligibleCount, 1);
  assert.deepEqual(inspected.openingIds, ['c3']);
});

test('0.2.99 #2: forward-lean / raised-hand camera gesture with low top skin ratio is NOT flagged as head_down_reject', () => {
  const leanFrame = makeForwardLeanRgb();
  const result = classifyLocalRgbVisual([leanFrame, leanFrame, leanFrame], { shotScale: 'medium', productCloseup: false });
  assert.equal(result.vlmLabel, 'host_up_facing');
  assert.equal(result.visualReject, false);
});

test('0.2.99 #3: suspense/price-contrast hook allows immediate reveal in slot 2 (+25 bonus) while independent hook flows normally', () => {
  const cues = [
    { startMs: 0, endMs: 8000, text: '我前两天刚买了一个这种口袋杯，花我135。' },
    { startMs: 8200, endMs: 14000, text: '品牌给你发货，你知道我们谈到多少钱吗？七十九。' },
    { startMs: 14200, endMs: 25000, text: '316L母婴级内胆，长效保温24小时。' },
    { startMs: 25200, endMs: 36000, text: '防漏硅胶密封圈，倒置放包里也不漏水。' },
    { startMs: 36200, endMs: 41000, text: '今天79到手，只有50单库存，拍完下架。' },
    { startMs: 41200, endMs: 52000, text: '食品级304外胆防烫不凝水珠，拿在手里刚刚好。' },
    { startMs: 52200, endMs: 63000, text: '车载杯架完美卡位，单手一键弹盖喝水超顺手。' },
    { startMs: 63200, endMs: 70000, text: '一号链接赶紧锁定名额，手慢就没了！' },
  ];
  const candidates = [
    { id: 'c0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[0].text, startMs: 0, endMs: 8000, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: comp(['hook', 'price'], { opening: { group: '悬念对比', followup: '报价' }, price: { kind: 'reference', evidence: [0] } }) } },
    { id: 'c1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[1].text, startMs: 8200, endMs: 14000, cueRange: [1, 1], tags: ['价格机制'], details: { composition: comp(['price'], { price: { kind: 'current', evidence: [1] } }) } },
    { id: 'c2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[2].text, startMs: 14200, endMs: 25000, cueRange: [2, 2], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'c3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[3].text, startMs: 25200, endMs: 36000, cueRange: [3, 3], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'c4', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[4].text, startMs: 36200, endMs: 41000, cueRange: [4, 4], tags: ['逼单'], details: { composition: comp(['purchase'], { price: { kind: 'current', evidence: [4] } }) } },
    { id: 'c5', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[5].text, startMs: 41200, endMs: 52000, cueRange: [5, 5], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'c6', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[6].text, startMs: 52200, endMs: 63000, cueRange: [6, 6], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'c7', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[7].text, startMs: 63200, endMs: 70000, cueRange: [7, 7], tags: ['逼单'], details: { composition: comp(['purchase']) } },
  ];
  assert.equal(isSuspenseOrAnchorContrastHook(candidates[0], [{ id: 'c0', kind: 'reference', evidence: [0] }]), true);

  const fx = makeEditorInput({ cues, candidates, editorGradeRules: true, wholeLiveRules: true });
  const prices = [
    { id: 'c0', kind: 'reference', evidence: [0] },
    { id: 'c1', kind: 'current', evidence: [1] },
    { id: 'c4', kind: 'current', evidence: [4] },
  ];

  // Put delayed plan first in model output, immediate reveal second — ranking must sort immediate reveal to #1
  const validated = validateAiStructureResponse(fx, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [
      ['c0', 'c5', 'c6', 'c1', 'c7'],
      ['c0', 'c1', 'c2', 'c3', 'c4'],
    ],
  });

  assert.equal(validated.issues.length, 0, JSON.stringify(validated.issues));
  assert.equal(validated.plans.length, 2);
  assert.deepEqual(validated.plans[0].clips.map(c => c.candidateId), ['c0', 'c1', 'c2', 'c3', 'c4']);
  assert.equal(validated.plans[0].hookImmediateReveal, true);
  assert.equal(validated.plans[1].hookImmediateReveal, false);

  // Independent hook (self-contained price contrast) still works normally without immediate slot-2 reveal
  const indCues = [
    { startMs: 0, endMs: 10000, text: '怎么做的这个价格呀？你卖这个裤子卖39，我生意还干不？' },
    { startMs: 10200, endMs: 20500, text: '高腰微喇剪裁拉长腿部线条，小个子也能穿。' },
    { startMs: 20800, endMs: 31000, text: '内里奥粒绒密实保暖，冬天一条过冬不臃肿。' },
    { startMs: 31200, endMs: 41000, text: '今天39元到手，三二一上车，拍完不补。' },
  ];
  const indCandidates = [
    { id: 'ic0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: indCues[0].text, startMs: 0, endMs: 10000, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: comp(['hook', 'price'], { opening: { group: '独立钩子', followup: '卖点' }, price: { kind: 'current', evidence: [0] } }) } },
    { id: 'ic1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: indCues[1].text, startMs: 10200, endMs: 20500, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'ic2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: indCues[2].text, startMs: 20800, endMs: 31000, cueRange: [2, 2], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 'ic3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: indCues[3].text, startMs: 31200, endMs: 41000, cueRange: [3, 3], tags: ['逼单'], details: { composition: comp(['purchase'], { price: { kind: 'current', evidence: [3] } }) } },
  ];
  const indInput = makeEditorInput({ cues: indCues, candidates: indCandidates, editorGradeRules: true, wholeLiveRules: true });
  const indRes = validateAiStructureResponse(indInput, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'ic0', kind: 'current', evidence: [0] },
      { id: 'ic3', kind: 'current', evidence: [3] },
    ],
    plans: [['ic0', 'ic1', 'ic2', 'ic3']],
  });
  assert.equal(indRes.issues.length, 0, JSON.stringify(indRes.issues));
  assert.equal(indRes.plans.length, 1);
  assert.equal(indRes.plans[0].hookImmediateReveal, false);
});

test('0.2.99 #4: No-Price Seeding admits long quote-free lectures (>=60s & >=2 cores), strips ref prices, and blocks short/teaser clips', () => {
  const cues = [
    { startMs: 0, endMs: 13000, text: '这条微喇裤一穿上腿直接长十厘米。' },
    { startMs: 13500, endMs: 27000, text: '高腰收腹不勒肚子，梨形身材穿出直角肩同款好比例。' },
    { startMs: 27500, endMs: 41000, text: '加厚糯米绒锁温透气，零下五度单穿都不钻风。' },
    { startMs: 41500, endMs: 52000, text: '去年实体店类似款卖199，今天不聊价格先看版型细节。' },
  ];
  const candidates = [
    { id: 's0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[0].text, startMs: 0, endMs: 13000, cueRange: [0, 0], tags: ['钩子'], details: { composition: comp(['hook'], { opening: { group: '种草开场', followup: '卖点' } }) } },
    { id: 's1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[1].text, startMs: 13500, endMs: 27000, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 's2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[2].text, startMs: 27500, endMs: 41000, cueRange: [2, 2], tags: ['卖点'], details: { composition: comp(['core']) } },
    { id: 's3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', text: cues[3].text, startMs: 41500, endMs: 52000, cueRange: [3, 3], tags: ['价格机制'], details: { composition: comp(['price'], { price: { kind: 'reference', evidence: [3] } }) } },
  ];
  const longInput = makeEditorInput({ cues, candidates, scopeEndMs: 96000, editorGradeRules: true, wholeLiveRules: true });
  const prices = [{ id: 's3', kind: 'reference', evidence: [3] }];

  assert.equal(isEligibleNoPriceSeedingLecture(longInput.engineInput, prices, [candidates[1], candidates[2]]), true);

  // Strictly reject if a plan leaks the reference quote (even in a 2-core plan whose duration fits <=52s)
  const leakedRes = validateAiStructureResponse(longInput, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['s0', 's1', 's3']],
  });
  assert.equal(leakedRes.plans.length, 0);
  assert.ok(leakedRes.issues.some(i => i.code === 'AI_PRICE_NOT_CURRENT'), JSON.stringify(leakedRes.issues));

  // Admit clean quote-free seeding plan with noPriceSeeding: true
  const seededRes = validateAiStructureResponse(longInput, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['s0', 's1', 's2']],
  });
  assert.equal(seededRes.issues.length, 0, JSON.stringify(seededRes.issues));
  assert.equal(seededRes.plans.length, 1);
  assert.equal(seededRes.plans[0].noPriceSeeding, true);

  // Reject seeding plan with <2 cores on an otherwise eligible seeding lecture
  const oneCoreRes = validateAiStructureResponse(longInput, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['s0', 's1']],
  });
  assert.equal(oneCoreRes.plans.length, 0);
  assert.ok(oneCoreRes.issues.some(i => i.code === 'AI_SEEDING_INSUFFICIENT_CORES'), JSON.stringify(oneCoreRes.issues));

  // Block short (<60s) and teaser/sign-off lectures both at eligibility gate and end-to-end validator
  const shortCues = [
    { startMs: 0, endMs: 6000, text: cues[0].text },
    { startMs: 6200, endMs: 13000, text: cues[1].text },
    { startMs: 13200, endMs: 20000, text: cues[2].text },
    { startMs: 20200, endMs: 24500, text: cues[3].text },
  ];
  const shortCandidates = candidates.map((c, idx) => ({
    ...c,
    startMs: shortCues[idx].startMs,
    endMs: shortCues[idx].endMs,
  }));
  const shortInput = makeEditorInput({ cues: shortCues, candidates: shortCandidates, scopeEndMs: 25000, editorGradeRules: true, wholeLiveRules: true });
  assert.equal(isEligibleNoPriceSeedingLecture(shortInput.engineInput, prices, [shortCandidates[1], shortCandidates[2]]), false);
  const shortRes = validateAiStructureResponse(shortInput, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['s0', 's1', 's2']],
  });
  assert.equal(shortRes.plans.length, 0);
  assert.ok(shortRes.issues.some(i => i.code === 'AI_PRICE_NOT_CURRENT'), JSON.stringify(shortRes.issues));

  const teaserInput = makeEditorInput({
    cues: [
      ...cues,
      { startMs: 55500, endMs: 62000, text: '这款我还没想好要不要破价，明天给你上链接。' },
    ],
    candidates,
    scopeEndMs: 96000,
    editorGradeRules: true,
    wholeLiveRules: true,
  });
  assert.equal(isEligibleNoPriceSeedingLecture(teaserInput.engineInput, prices, [candidates[1], candidates[2]]), false);
  const teaserRes = validateAiStructureResponse(teaserInput, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['s0', 's1', 's2']],
  });
  assert.equal(teaserRes.plans.length, 0);
  assert.ok(teaserRes.issues.some(i => i.code === 'AI_PRICE_NOT_CURRENT'), JSON.stringify(teaserRes.issues));

  // Block real 052 sign-off / waiting-for-quote wording ("一会等我敏姐来了给你们报价。明天买行吗？")
  const signOffInput = makeEditorInput({
    cues: [
      ...cues,
      { startMs: 55500, endMs: 62000, text: '一会等我敏姐来了给你们报价。明天买行吗？' },
    ],
    candidates,
    scopeEndMs: 96000,
    editorGradeRules: true,
    wholeLiveRules: true,
  });
  assert.equal(isEligibleNoPriceSeedingLecture(signOffInput.engineInput, prices, [candidates[1], candidates[2]]), false);
  const signOffRes = validateAiStructureResponse(signOffInput, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['s0', 's1', 's2']],
  });
  assert.equal(signOffRes.plans.length, 0);
  assert.ok(signOffRes.issues.some(i => i.code === 'AI_PRICE_NOT_CURRENT'), JSON.stringify(signOffRes.issues));
});

test('0.2.99 #5: whole-live mode=reset preserves .film/product-transcripts and permanently reuses ASR without calling transcribe', async t => {
  await mkdir(makeTempBase(), { recursive: true });
  const root = await mkdtemp(join(makeTempBase(), 'asr-reuse-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });

  await mkdir(join(root, '.film', 'product-transcripts'), { recursive: true });
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  await writeFile(join(root, '.film', 'product-transcripts', 'prod-1.json'), JSON.stringify({ text: 'cached asr' }));
  await writeFile(join(root, '.film', 'live-analysis', 'old.json'), JSON.stringify({ stale: true }));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'live.mp4'), 'synthetic-video');
  await writeProductAnalysis(root, {
    version: 1,
    sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 60000 }],
    products: [{ id: 'prod-1', name: '测试品', sourceIds: ['src-1'] }],
    intervals: [{ id: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 0, endMs: 60000, scopeStatus: 'confirmed' }],
    candidates: [],
    discoveryApplied: [{ sourceId: 'src-1', runId: 'run-0' }],
  }, async () => ({ duration: 60 }));

  let transcribeCalls = 0;
  let discoverCalls = 0;
  let discoveryDone = false;
  const pipeline = createWholeLivePipeline({
    productWorkflow: {
      status: async () => ({ transcription: { status: 'complete' }, discoveryReady: discoveryDone }),
      plan: async (_r, req) => ({ enabled: true, req }),
      execute: async (_r, { plan }) => {
        if (plan.req.action === 'transcription') transcribeCalls += 1;
        if (plan.req.action === 'discovery') {
          discoverCalls += 1;
          discoveryDone = true;
          await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'live.mp4'), 'synthetic-video');
  await writeProductAnalysis(root, {
            version: 1,
            sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 60000 }],
            products: [{ id: 'prod-1', name: '测试品', sourceIds: ['src-1'] }],
            intervals: [{ id: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 0, endMs: 60000, scopeStatus: 'confirmed' }],
            candidates: [],
            discoveryApplied: [{ sourceId: 'src-1', runId: 'run-1' }],
          }, async () => ({ duration: 60 }));
        }
      },
      wait: async () => {},
    },
    discovery: {
      view: async () => discoveryDone
        ? { status: 'complete', products: [{ id: 'prod-1', name: '测试品', intervals: [{ id: 'int-1' }] }] }
        : { status: 'idle', products: [] },
    },
    liveAnalysis: {
      analyze: async () => {},
      wait: async () => {},
      view: async () => ({ analysis: { status: 'complete', stale: false } }),
    },
    structurePlans: {
      status: async () => ({ status: 'complete', taskKey: 'tk-r', version: AI_STRUCTURE_VERSION, plans: [{ id: 'p-r', clips: [] }], issues: [] }),
      generate: async () => ({ status: 'complete', taskKey: 'tk-r', version: AI_STRUCTURE_VERSION, plans: [{ id: 'p-r', clips: [] }], issues: [] }),
      wait: async () => {},
    },
  });

  await pipeline.start(root, { confirmed: true, confirmReset: true, mode: 'reset', maxConcurrency: 1 });
  await pipeline.wait(root);

  assert.equal(transcribeCalls, 0, 'ASR must be reused, never re-transcribed on reset');
  assert.equal(discoverCalls, 1, 'product discovery should run cleanly on reset');
  assert.equal((await pipeline.status(root)).totalProducts, 1);
  const cachedAsr = JSON.parse(await readFile(join(root, '.film', 'product-transcripts', 'prod-1.json'), 'utf8'));
  assert.equal(cachedAsr.text, 'cached asr');
});

test('0.2.99 #6: preserves 0.2.98 02-prompt compatibility via PREVIOUS_V5_* so existing 02 caches stay complete and non-stale', async t => {
  assert.notEqual(PREVIOUS_V5_TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_PROMPT);
  await mkdir(makeTempBase(), { recursive: true });
  const root = await mkdtemp(join(makeTempBase(), 'v5-compat-'));
  const oldStudio = process.env.DAOCUT_STUDIO_HOME;
  const oldShared = process.env.DAOCUT_SHARED_HOME;
  process.env.DAOCUT_STUDIO_HOME = join(root, 'studio');
  process.env.DAOCUT_SHARED_HOME = join(root, 'studio');
  t.after(async () => {
    if (oldStudio === undefined) delete process.env.DAOCUT_STUDIO_HOME;
    else process.env.DAOCUT_STUDIO_HOME = oldStudio;
    if (oldShared === undefined) delete process.env.DAOCUT_SHARED_HOME;
    else process.env.DAOCUT_SHARED_HOME = oldShared;
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'live.mp4'), 'synthetic-video');
  await writeProductAnalysis(root, {
    version: 1,
    sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 30000 }],
    products: [{ id: 'prod-1', name: '微喇加绒裤', sourceIds: ['src-1'] }],
    intervals: [{ id: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 0, endMs: 30000, scopeStatus: 'confirmed' }],
    candidates: [],
    discoveryApplied: [{ sourceId: 'src-1', runId: 'run-0' }],
  }, async () => ({ duration: 30 }));

  const modelIdentity = { provider: 'deepseek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/responses', maxOutputTokens: 65536, reasoningEffort: 'high', outputFormat: 'json_object' };
  const transcript = {
    cues: [
      { startMs: 0, endMs: 12000, text: '这条加绒裤高腰显瘦不臃肿。' },
      { startMs: 12500, endMs: 25000, text: '今天只要59块钱，一号链接抓紧时间拍！' },
    ],
    words: [
      { text: '这条', startMs: 0, endMs: 500 },
      { text: '今天', startMs: 12500, endMs: 13000 },
    ],
  };
  const readTranscript = async () => ({ ...transcript, cached: true });
  const probeSource = async () => ({ duration: 30 });

  const legacyLive = createLiveAnalysis({
    structurePrompt: PREVIOUS_V5_TEXT_STRUCTURE_PROMPT,
    modelIdentity,
    readTranscript,
    probeSource,
    modelClient: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['钩子', '卖点'], subject: { kind: 'self', evidence: [0] }, opening: { group: '显瘦开场', followup: '讲价格' } },
        { firstCue: 1, lastCue: 1, tags: ['价格机制', '行动指令'], subject: { kind: 'self', evidence: [1] }, price: { kind: 'current', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  await legacyLive.startAnalysis(root, { sourceId: 'src-1', intervalId: 'int-1', productId: 'prod-1', startMs: 0, endMs: 30000, lectureOnly: true });
  await legacyLive.wait(root, 'src-1', 'prod-1', 'int-1');

  const currentLive = createLiveAnalysis({
    modelIdentity,
    readTranscript,
    probeSource,
    modelClient: async () => { throw new Error('must not re-run 02 model'); },
  });
  const viewed = await currentLive.view(root, 'src-1', 'int-1', 'prod-1', { startMs: 0, endMs: 30000, lectureOnly: true });
  assert.equal(viewed.analysis.status, 'complete', JSON.stringify(viewed.analysis));
  assert.equal(viewed.analysis.stale, false);
});

test('0.2.99 #7: brand-new project with 1 empty placeholder product does not trigger WHOLE_LIVE_EXISTING_DATA 409', async t => {
  await mkdir(makeTempBase(), { recursive: true });
  const root = await mkdtemp(join(makeTempBase(), 'empty-placeholder-'));
  const oldStudio = process.env.DAOCUT_STUDIO_HOME;
  const oldShared = process.env.DAOCUT_SHARED_HOME;
  process.env.DAOCUT_STUDIO_HOME = join(root, 'studio');
  process.env.DAOCUT_SHARED_HOME = join(root, 'studio');
  t.after(async () => {
    if (oldStudio === undefined) delete process.env.DAOCUT_STUDIO_HOME;
    else process.env.DAOCUT_STUDIO_HOME = oldStudio;
    if (oldShared === undefined) delete process.env.DAOCUT_SHARED_HOME;
    else process.env.DAOCUT_SHARED_HOME = oldShared;
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'assets', 'live.mp4'), 'synthetic-video');
  await writeProductAnalysis(root, {
    version: 1,
    sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: null }],
    products: [{ id: 'prod-default', name: '11.27整场', sourceIds: ['src-1'] }],
    intervals: [],
    candidates: [],
  }, async () => ({ duration: 60 }));

  let transcribed = false;
  let discoveryDone = false;
  const pipeline = createWholeLivePipeline({
    productWorkflow: {
      status: async () => transcribed
        ? { transcription: { status: 'complete' }, discoveryReady: discoveryDone }
        : { transcription: { status: 'idle' }, discoveryReady: false },
      plan: async (_root, input) => ({ enabled: true, action: input.action, sourceId: input.sourceId }),
      execute: async (_root, { plan }) => {
        if (plan.action === 'transcription') {
          transcribed = true;
          return;
        }
        if (plan.action === 'discovery' && !discoveryDone) {
          discoveryDone = true;
          await writeProductAnalysis(root, {
            version: 1,
            sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 60000 }],
            products: [{ id: 'prod-1', name: '测试品', sourceIds: ['src-1'] }],
            intervals: [{ id: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 0, endMs: 60000, scopeStatus: 'confirmed' }],
            candidates: [],
            discoveryApplied: [{ sourceId: 'src-1', runId: 'run-1' }],
          }, async () => ({ duration: 60 }));
        }
      },
      wait: async () => {},
    },
    discovery: {
      view: async () => discoveryDone
        ? { status: 'complete', products: [{ id: 'prod-1', name: '测试品', intervals: [{ id: 'int-1' }] }] }
        : { status: 'idle', products: [] },
    },
    liveAnalysis: {
      analyze: async () => {},
      wait: async () => {},
      view: async () => ({ analysis: { status: 'complete', stale: false } }),
    },
    structurePlans: {
      status: async () => ({ status: 'complete', taskKey: 'tk-fresh', version: AI_STRUCTURE_VERSION, plans: [{ id: 'p-1', clips: [] }], issues: [] }),
      generate: async () => ({ status: 'complete', taskKey: 'tk-fresh', version: AI_STRUCTURE_VERSION, plans: [{ id: 'p-1', clips: [] }], issues: [] }),
      wait: async () => {},
    },
  });

  const before = await pipeline.status(root, { includeExisting: true });
  assert.equal(before.existing.hasExisting, false);
  assert.equal(before.existing.productCount, 0);

  await pipeline.start(root, { confirmed: true, mode: 'fresh', maxConcurrency: 1 });
  await pipeline.wait(root);
  const after = await pipeline.status(root);
  assert.equal(after.status, 'complete');
  assert.equal(after.totalProducts, 1);
});
