import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AI_STRUCTURE_VERSION, validateAiStructureResponse } from './ai-structure.mjs';
import { canAdmitUnmarkedCurrentQuote, flexibleInput } from './ai-structure-priced.mjs';
import { inspectAiOrderInput } from './ai-structure-order.mjs';
import { computeProjectPlanAudit, summarizeZeroPlanBlockers } from './product-final-price.mjs';
import { sharedHash } from './shared-analysis.mjs';
import {
  classifyCandidateSpeaker,
  healSemanticBreathingBlocks,
  isHostConfirmedSpeech,
  isVisuallyVerifiedHostSpeech,
} from './speech-granularity.mjs';
import { inspectAiCompositionInput, isRescuableAdvisoryPendingPrice } from './structure-composition.mjs';
import { createWholeLivePipeline } from './whole-live-pipeline.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function makeTempBase() {
  return resolve(import.meta.dirname, '../../../../.tmp/rescue-0298-tests');
}

function makeEditorInput({ cues, candidates, words, localVisualTags } = {}) {
  return flexibleInput({
    source: { id: 'src-1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1' },
    engineInput: {
      sourceIdentity: 'src-id-1',
      scope: { sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 180000 },
      cues,
      cueIndices: cues.map((_, i) => i),
      candidates,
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
  ...(extra.opening ? { openingPolicy: 'curated-openings-v1' } : {}),
  ...extra,
});

test('Root cause 1: visually verified host speech is rescued while visual rejects, crew chatter, and non-visual offscreen remain blocked', () => {
  const baseReview = {
    contract: 'complete-speech-v1',
    speakerRole: 'offscreen_assistant',
    status: 'pending',
    roles: ['core'],
    subject: { kind: 'self', evidence: [0] },
    requires: [],
    conditions: {},
    excludes: [],
  };
  const cand = {
    id: 'c-host',
    startMs: 1000,
    endMs: 4200,
    text: '这个版型显瘦又透气，四季都能穿。',
    details: { review: ['助播/场控插话（offscreen_assistant），已自动剔除出主成片与钩子候选', '仅依据 ASR；画面、声音和句级边界待核实'] },
  };

  // Passing visual review rescues host speech
  assert.equal(isVisuallyVerifiedHostSpeech(cand, baseReview, { vlmLabel: 'host_up_facing', visualReject: false }), true);
  assert.equal(isHostConfirmedSpeech(cand, baseReview, { vlmLabel: 'closeup_showcase', visualReject: false }), true);

  // Without visual tag -> strictly false (keeps legacy non-visual offscreen_assistant tests intact)
  assert.equal(isVisuallyVerifiedHostSpeech(cand, baseReview, undefined), false);

  // Visual rejection -> strictly false
  assert.equal(isVisuallyVerifiedHostSpeech(cand, baseReview, { vlmLabel: 'non_host_or_offscreen', visualReject: true }), false);
  assert.equal(isVisuallyVerifiedHostSpeech(cand, baseReview, { vlmLabel: 'head_down_reject', visualReject: true }), false);

  // Crew chatter / backchannel -> strictly false even with host_up_facing
  assert.equal(isVisuallyVerifiedHostSpeech({ ...cand, text: '先不上，改好了吗？' }, baseReview, { vlmLabel: 'host_up_facing', visualReject: false }), false);
  assert.equal(isVisuallyVerifiedHostSpeech({ ...cand, startMs: 1000, endMs: 1400, text: '好的' }, baseReview, { vlmLabel: 'host_up_facing', visualReject: false }), false);

  // Blocking review note (e.g. ASR missing words) -> strictly false
  assert.equal(isVisuallyVerifiedHostSpeech({
    ...cand,
    details: { review: ['疑似ASR漏词，语义不完整'] },
  }, baseReview, { vlmLabel: 'host_up_facing', visualReject: false }), false);

  // Integration through inspectAiCompositionInput, inspectAiOrderInput, and isRescuableAdvisoryPendingPrice
  const cues = [
    { startMs: 0, endMs: 4000, text: '平时卖129的微喇加绒裤。' },
    { startMs: 4200, endMs: 8200, text: '高弹显瘦不贴腿，得劲！' },
    { startMs: 8500, endMs: 12000, text: '今天清货只要59块。' },
    { startMs: 12200, endMs: 15500, text: '一号链接赶紧去拍！' },
  ];
  const cands = [
    { id: 'c0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 4000, text: cues[0].text, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: comp(['hook', 'price'], { price: { kind: 'reference', evidence: [0] }, opening: { group: '对比开场', followup: '卖点' } }) } },
    { id: 'c1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 4200, endMs: 8200, text: cues[1].text, cueRange: [1, 1], tags: ['卖点'], details: { review: ['助播/场控插话（offscreen_assistant），已自动剔除出主成片与钩子候选'], composition: { ...baseReview, roles: ['core'] } } },
    { id: 'c2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 8500, endMs: 12000, text: cues[2].text, cueRange: [2, 2], tags: ['价格机制'], details: { review: ['助播/场控插话（offscreen_assistant），已自动剔除出主成片与钩子候选'], composition: { ...baseReview, roles: ['price'], price: { kind: 'current', evidence: [2] } } } },
    { id: 'c3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 12200, endMs: 15500, text: cues[3].text, cueRange: [3, 3], tags: ['行动指令'], details: { composition: comp(['purchase']) } },
  ];
  assert.equal(isRescuableAdvisoryPendingPrice(cands[2], cands[2].details.composition, { vlmLabel: 'host_up_facing', visualReject: false }), true);
  const fx = makeEditorInput({
    cues,
    candidates: cands,
    localVisualTags: {
      c1: { vlmLabel: 'host_up_facing', visualReject: false },
      c2: { vlmLabel: 'closeup_showcase', visualReject: false },
    },
  });
  const compInspected = inspectAiCompositionInput(fx.engineInput);
  assert.equal(compInspected.ready, true, JSON.stringify(compInspected.issues));
  const orderInspected = inspectAiOrderInput(fx.engineInput);
  assert.equal(orderInspected.eligibleCount, 4, JSON.stringify(orderInspected.issues));

  // Single-speaker acousticMismatch with emotion surge is preserved as host; quiet backchannel remains blocked
  const excitedSpk = classifyCandidateSpeaker(
    [{ startMs: 0, endMs: 2500, text: '太吓人了，这个面料绝了！', speaker: '1', acousticMismatch: true, emotion: 'excited' }],
    null,
  );
  assert.equal(excitedSpk, null);
  const quietSpk = classifyCandidateSpeaker(
    [{ startMs: 0, endMs: 800, text: '嗯嗯', speaker: '1', acousticMismatch: true }],
    null,
  );
  assert.equal(quietSpk?.speakerRole, 'offscreen_assistant');
});

test('Root cause 2A: <1.0s sole closing purchase micro-patch binds with adjacent <=1.5s price quote (011 一码通内衣 pattern)', () => {
  const cues = [
    { startMs: 0, endMs: 4200, text: '一码通内衣平时卖49块9，今天看下有多牛。' },
    { startMs: 4500, endMs: 10500, text: '整件高弹固定杯不跑杯，大胸小胸都能穿。' },
    { startMs: 11000, endMs: 11690, text: '抓紧时间。' },
    { startMs: 12210, endMs: 14510, text: '上链接，39块9，买完了跟我说一声' },
  ];
  const cands = [
    { id: 'u0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 4200, text: cues[0].text, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: comp(['hook', 'price'], { price: { kind: 'reference', evidence: [0] }, opening: { group: '对比开场', followup: '卖点' } }) } },
    { id: 'u1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 4500, endMs: 10500, text: cues[1].text, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'primary' }) } },
    { id: 'u2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 11000, endMs: 11690, text: cues[2].text, cueRange: [2, 2], tags: ['行动指令'], details: { composition: comp(['purchase']) } },
    { id: 'u3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 12210, endMs: 14510, text: cues[3].text, cueRange: [3, 3], tags: ['价格机制'], details: { composition: comp(['price'], { price: { kind: 'current', evidence: [3] } }) } },
  ];
  const words = [
    { text: '抓', startMs: 11000, endMs: 11170 },
    { text: '紧', startMs: 11170, endMs: 11340 },
    { text: '时', startMs: 11340, endMs: 11510 },
    { text: '间', startMs: 11510, endMs: 11690 },
    { text: '上', startMs: 12210, endMs: 12410 },
    { text: '链', startMs: 12410, endMs: 12610 },
    { text: '接', startMs: 12610, endMs: 12810 },
    { text: '39', startMs: 12910, endMs: 13200 },
    { text: '块', startMs: 13200, endMs: 13400 },
    { text: '9', startMs: 13400, endMs: 13600 },
  ];
  const fx = makeEditorInput({ cues, candidates: cands, words });
  const prices = [
    { id: 'u0', kind: 'reference', evidence: [0] },
    { id: 'u3', kind: 'current', evidence: [3] },
  ];
  // Model proposes u0 -> u1 -> u3 -> u2 OR u0 -> u1 -> u2 (missing u3 or u2@690ms last):
  const res = validateAiStructureResponse(fx, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['u0', 'u1', 'u3', 'u2']],
  });
  assert.equal(res.plans.length, 1, JSON.stringify(res.issues));
  assert.equal(res.plans[0].clips.at(-1).roles.includes('purchase'), true);
  assert.equal(res.plans[0].clips.at(-1).roles.includes('price'), true);
  assert.equal(res.plans[0].clips.at(-1).closingMicroBoundGapMs, undefined);

  // Also works when model puts u3 earlier or omits u3 after u2 (011 exact shape: u2@690ms followed 520ms later by u3)
  const resAfter = validateAiStructureResponse(fx, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['u0', 'u1', 'u2']],
  });
  assert.equal(resAfter.plans.length, 1, JSON.stringify(resAfter.issues));
  assert.equal(resAfter.plans[0].clips.at(-1).text.includes('抓紧时间'), true);
  assert.equal(resAfter.plans[0].clips.at(-1).text.includes('39块9'), true);
  assert.equal(resAfter.plans[0].clips.at(-1).roles.includes('purchase'), true);
  assert.equal(resAfter.plans[0].clips.at(-1).roles.includes('price'), true);
});

test('Root cause 2B: admits unmarked numeric current price quote in superseded replacement (11.25 #14 挂挡内衣 58 -> 39)', () => {
  const cues = [
    { startMs: 0, endMs: 4000, text: '这个内衣叫挂挡内衣，专门给胸部下垂外扩人穿的。' },
    { startMs: 4500, endMs: 10500, text: '固定杯不跑杯，多档位可调节，宝妈特别适合。' },
    { startMs: 11000, endMs: 13000, text: '五十八上。五十八。' },
    { startMs: 13500, endMs: 17000, text: '所有喜欢这个，提挂挡内衣的，三十九。' },
    { startMs: 17500, endMs: 21000, text: '卡码去拍大码，库存不多赶紧去抢！' },
  ];
  const cands = [
    { id: 'g0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 4000, text: cues[0].text, cueRange: [0, 0], tags: ['钩子', '产品介绍'], details: { composition: comp(['hook', 'intro'], { opening: { group: '品类开场', followup: '卖点' } }) } },
    { id: 'g1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 4500, endMs: 10500, text: cues[1].text, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'primary' }) } },
    { id: 'g2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 11000, endMs: 13000, text: cues[2].text, cueRange: [2, 2], tags: ['价格机制'], details: { composition: comp(['price'], { price: { kind: 'reference', evidence: [2] } }) } },
    // Marked only as ['钩子'] by 02 (no '价格机制' tag!), yet explicitly quotes "三十九。"
    { id: 'g3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 13500, endMs: 17000, text: cues[3].text, cueRange: [3, 3], tags: ['钩子'], details: { composition: comp(['hook']) } },
    { id: 'g4', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 17500, endMs: 21000, text: cues[4].text, cueRange: [4, 4], tags: ['行动指令'], details: { composition: comp(['purchase']) } },
  ];
  const fx = makeEditorInput({ cues, candidates: cands });
  const res = validateAiStructureResponse(fx, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'g2', kind: 'superseded', evidence: [2, 3], replacedBy: ['g3'] },
      { id: 'g3', kind: 'current', evidence: [3] },
    ],
    plans: [['g0', 'g1', 'g3', 'g4']],
  });
  assert.equal(res.plans.length, 1, JSON.stringify(res.issues));
  assert.equal(res.prices.find(p => p.id === 'g3')?.kind, 'current');
  assert.equal(res.prices.find(p => p.id === 'g2')?.replacedBy?.[0], 'g3');

  // Non-numeric ordinary candidate must still be rejected by canAdmitUnmarkedCurrentQuote
  assert.equal(canAdmitUnmarkedCurrentQuote(cands[1], { candidateId: 'g1', review: cands[1].details.composition }, { id: 'g1', kind: 'current', evidence: [1] }, new Set([0, 1, 2, 3, 4]), new Set()), false);
});

test('Root cause 2C: Stage 3 block-coalescing & chronological sort heals multi-clip sandwich/reversal jumps while keeping causal locks strict', () => {
  const cues = [
    { startMs: 0, endMs: 4000, text: '平时卖四五百的面料今天两位数！' },
    { startMs: 10000, endMs: 14000, text: '它是18织点纱工艺做出来的面料，' },
    { startMs: 14200, endMs: 18500, text: '这种点纱工艺怎么洗都不会掉色。' },
    { startMs: 18700, endMs: 22500, text: '而且点纱工艺手感特别柔软细腻。' },
    { startMs: 40000, endMs: 44000, text: '主推颜色就是经典百搭黑色。' },
    { startMs: 60000, endMs: 64000, text: '今天清仓只要135块直接带走。' },
    { startMs: 65000, endMs: 69000, text: '一号链接库存有限，拼手速去拍！' },
  ];
  const cands = [
    { id: 'j0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 4000, text: cues[0].text, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: comp(['hook', 'price'], { price: { kind: 'reference', evidence: [0] }, opening: { group: '对比开场', followup: '卖点' } }) } },
    { id: 'j1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 10000, endMs: 14000, text: cues[1].text, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'primary' }) } },
    { id: 'j2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 14200, endMs: 18500, text: cues[2].text, cueRange: [2, 2], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'primary' }) } },
    { id: 'j3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 18700, endMs: 22500, text: cues[3].text, cueRange: [3, 3], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'secondary' }) } },
    { id: 'j4', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 40000, endMs: 44000, text: cues[4].text, cueRange: [4, 4], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'secondary' }) } },
    { id: 'j5', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 60000, endMs: 64000, text: cues[5].text, cueRange: [5, 5], tags: ['价格机制'], details: { composition: comp(['price'], { price: { kind: 'current', evidence: [5] } }) } },
    { id: 'j6', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 65000, endMs: 69000, text: cues[6].text, cueRange: [6, 6], tags: ['行动指令'], details: { composition: comp(['purchase']) } },
  ];
  const fx = makeEditorInput({ cues, candidates: cands });
  const prices = [
    { id: 'j0', kind: 'reference', evidence: [0] },
    { id: 'j5', kind: 'current', evidence: [5] },
  ];
  // Sandwich + intra-block reversal across 4 Stage-3 clips: j2 -> j1 -> j4 -> j3
  const healed = validateAiStructureResponse(fx, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['j0', 'j2', 'j1', 'j4', 'j3', 'j5', 'j6']],
  });
  assert.equal(healed.plans.length, 1, JSON.stringify(healed.issues));
  assert.deepEqual(healed.sequences[0], ['j0', 'j1', 'j2', 'j3', 'j4', 'j5', 'j6']);
});

test('Step 3: summarizeZeroPlanBlockers, computeProjectPlanAudit, and whole-live-pipeline 1x auto-rescue close the priced-zero-plan loop', async t => {
  const base = makeTempBase();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'loop-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // 1) summarizeZeroPlanBlockers
  const summary = summarizeZeroPlanBlockers([
    { code: 'AI_ISOLATED_MICRO_PATCH', message: '严禁单独切出不足 1.0 秒且仅 3～4 字的孤立超短补丁词' },
  ]);
  assert.match(summary.reason, /不足 1 秒/);
  assert.deepEqual(summary.blockerCodes, ['AI_ISOLATED_MICRO_PATCH']);
  assert.equal(summary.retryFeedback.length, 1);

  // 2) computeProjectPlanAudit
  const pid = 'prod-zero';
  const pidOk = 'prod-ok';
  const analysis = {
    version: 1,
    sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 60000 }],
    products: [
      { id: pid, name: '一码通内衣', sourceIds: ['src-1'] },
      { id: pidOk, name: '素维打底衫', sourceIds: ['src-1'] },
    ],
    intervals: [
      { id: 'int-1', productId: pid, sourceId: 'src-1', startMs: 0, endMs: 25000 },
      { id: 'int-2', productId: pidOk, sourceId: 'src-1', startMs: 26000, endMs: 55000 },
    ],
    candidates: [
      { id: 'cz1', productId: pid, intervalId: 'int-1', sourceId: 'src-1', origin: 'ai-text', version: 'text-structure-v2', startMs: 1000, endMs: 4000, text: '只要39块9', tags: ['价格机制'], cueRange: [0, 0], details: { composition: { price: { kind: 'current', evidence: [0] } } } },
      { id: 'co1', productId: pidOk, intervalId: 'int-2', sourceId: 'src-1', origin: 'ai-text', version: 'text-structure-v2', startMs: 27000, endMs: 31000, text: '只要59块', tags: ['价格机制'], cueRange: [1, 1], details: { composition: { price: { kind: 'current', evidence: [1] } } } },
    ],
  };
  await mkdir(join(root, '.film', 'ai-structure-plans'), { recursive: true });
  await mkdir(join(root, '.film', 'scoped-live-cache'), { recursive: true });
  await writeFile(join(root, '.film', 'product-analysis.json'), JSON.stringify(analysis));

  const jKey = 'a'.repeat(64);
  await writeFile(join(root, '.film', 'ai-structure-plans', `${jKey}.json`), JSON.stringify({
    key: jKey,
    rounds: [{
      status: 'complete',
      request: { input: JSON.stringify({ units: [{ id: `cue-${sharedHash([[0, 0], 1000, 4000, '只要39块9']).slice(0, 24)}` }] }) },
      result: { plans: [], issues: [{ code: 'AI_ISOLATED_MICRO_PATCH', message: '不足1.0秒' }] },
    }],
  }));
  await writeFile(join(root, '.film', 'scoped-live-cache', `${'b'.repeat(64)}.json`), JSON.stringify({
    next: {
      payload: { plans: [{ id: 'plan-ok-1', productId: 'p-2', clips: [] }] },
      mapping: [['p-2', pidOk]],
    },
  }));

  const finalPrices = {
    [pid]: { status: 'priced', amount: 39.9, display: '¥39.9' },
    [pidOk]: { status: 'priced', amount: 59, display: '¥59' },
  };
  const audit = await computeProjectPlanAudit(root, analysis, finalPrices);
  assert.equal(audit[pid]?.needsReview, true);
  assert.equal(audit[pid]?.planCount, 0);
  assert.match(audit[pid]?.reason ?? '', /不足 1 秒/);
  assert.equal(audit[pidOk]?.needsReview, false);
  assert.equal(audit[pidOk]?.planCount, 1);

  // 3) whole-live-pipeline automatic 1x rescue on priced zero-plan item
  const calls = [];
  let currentPlans = [];
  const fakeStructurePlans = {
    status: async (_r, req) => {
      calls.push({ op: 'status', fill: Boolean(req.fillMissingOpenings), extraFeedback: req.extraFeedback });
      if (req.fillMissingOpenings) {
        return { status: 'complete', taskKey: 'tk-1', version: AI_STRUCTURE_VERSION, plans: currentPlans, issues: [], confirmation: { enabled: true, id: 'conf-rescue' } };
      }
      if (!calls.some(c => c.op === 'generate')) {
        return { status: 'idle', taskKey: 'tk-1', version: AI_STRUCTURE_VERSION, plans: [], issues: [], confirmation: { enabled: true, id: 'conf-init' } };
      }
      return {
        status: 'complete',
        taskKey: 'tk-1',
        version: AI_STRUCTURE_VERSION,
        plans: currentPlans,
        issues: currentPlans.length ? [] : [{ code: 'AI_ISOLATED_MICRO_PATCH', message: '收尾不足1秒' }],
        confirmation: { enabled: false },
      };
    },
    generate: async (_r, req) => {
      calls.push({ op: 'generate', fill: Boolean(req.fillMissingOpenings), extraFeedback: req.extraFeedback });
      if (req.fillMissingOpenings) {
        currentPlans = [{ id: 'rescued-plan-1', clips: [] }];
      }
      return {
        status: 'complete',
        taskKey: 'tk-1',
        version: AI_STRUCTURE_VERSION,
        plans: currentPlans,
        issues: currentPlans.length ? [] : [{ code: 'AI_ISOLATED_MICRO_PATCH', message: '收尾不足1秒' }],
      };
    },
    wait: async () => {},
  };
  const pipeline = createWholeLivePipeline({
    productWorkflow: {
      status: async () => ({ transcription: { status: 'complete' }, discoveryReady: true }),
    },
    liveAnalysis: {
      view: async () => ({ analysis: { status: 'complete', stale: false } }),
    },
    discovery: { view: async () => ({ status: 'complete' }) },
    structurePlans: fakeStructurePlans,
  });
  await pipeline.start(root, { confirmed: true, mode: 'resume', maxConcurrency: 1 });
  await pipeline.wait(root);
  const progress = JSON.parse(await readFile(join(root, '.film', 'whole-live-progress.json'), 'utf8'));
  const rescueCall = calls.find(c => c.op === 'generate' && c.fill);
  assert.ok(rescueCall, 'expected exactly 1 automatic fillMissingOpenings rescue generate call');
  assert.ok(Array.isArray(rescueCall.extraFeedback) && rescueCall.extraFeedback[0].code === 'AI_ISOLATED_MICRO_PATCH');
  assert.equal(progress.products[pid]?.compose?.planCount, 1);
  assert.equal(progress.products[pid]?.compose?.autoRescue?.attempted, true);
  assert.equal(progress.products[pid]?.compose?.autoRescue?.afterPlans, 1);
  assert.equal(progress.pricedZeroPlanAudit?.length, 0);
});

test('0.2.98 Step 1A: <1s price micro-patch binds adjacent <=1500ms nextItem and redundant <1s core micro-patch drops cleanly', () => {
  const cues = [
    { startMs: 0, endMs: 12000, text: '很多姐妹买加绒裤都怕胯宽腿粗显臃肿。' },
    { startMs: 12500, endMs: 25000, text: '微喇剪裁把小腿线条拉长，高腰收腹显瘦。' },
    { startMs: 30000, endMs: 30760, text: '加厚绒的。' },
    { startMs: 40000, endMs: 40690, text: '149。' },
    { startMs: 41760, endMs: 43210, text: '我的手，我的心都在颤。' },
    { startMs: 50000, endMs: 56000, text: '一号链接家人们直接去拍，有运费险试穿。' },
  ];
  const cand = (idx, id, roles, extra = {}) => ({
    id,
    sourceId: 'src-1',
    productId: 'prod-1',
    intervalId: 'int-1',
    startMs: cues[idx].startMs,
    endMs: cues[idx].endMs,
    text: cues[idx].text,
    cueRange: [idx, idx],
    tags: roles,
    details: { composition: comp(roles, extra) },
  });
  const candidates = [
    cand(0, 'hook-0', ['hook', 'pain'], { opening: { group: '痛点开场', followup: '卖点' } }),
    cand(1, 'core-1', ['core'], { coreTier: 'primary' }),
    cand(2, 'core-micro', ['core']),
    cand(3, 'price-149', ['price', 'hook'], { price: { kind: 'current', evidence: [3] } }),
    cand(4, 'hook-tremble', ['hook']),
    cand(5, 'buy-5', ['purchase']),
  ];
  const fx = makeEditorInput({ cues, candidates });
  const res = validateAiStructureResponse(
    fx,
    {
      schema: AI_STRUCTURE_VERSION,
      prices: [{ id: 'price-149', kind: 'current', evidence: [3] }],
      plans: [['hook-0', 'core-1', 'core-micro', 'price-149', 'buy-5']],
    },
    { expectedVersion: AI_STRUCTURE_VERSION, openingIds: ['hook-0'] },
  );
  assert.equal(res.issues.length, 0, `Unexpected issues: ${JSON.stringify(res.issues)}`);
  assert.equal(res.plans.length, 1);
  const clipIds = res.plans[0].clips.map(c => c.candidateId);
  assert.equal(clipIds.includes('core-micro'), false, 'unbindable redundant <1s core micro-patch should drop');
  assert.equal(clipIds.includes('price-149'), true, 'price micro-patch should stay');
  assert.equal(clipIds.includes('hook-tremble'), true, 'adjacent 1070ms nextItem should bind after 149 price micro-patch');
});
