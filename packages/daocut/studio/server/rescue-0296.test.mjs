import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readProductAnalysis } from './product-analysis.mjs';
import { AI_STRUCTURE_VERSION, validateAiStructureResponse } from './ai-structure.mjs';
import { flexibleInput } from './ai-structure-priced.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { createExistingAnalysisPublication } from './existing-analysis-publication.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { inspectLiveFolder } from './shared-live-folder.mjs';
import { buildScopedLiveCache, isScopedLiveCacheExpansion, validateScopedLiveCache } from './scoped-live-cache.mjs';
import { isDominantConfirmedProductLecture, needsProductScopeConfirmation, createStructurePlanInputReader } from './structure-plans.mjs';
import { canPromoteReferenceToCurrent } from './ai-structure-priced.mjs';
import { computeProjectFinalPrices, findPricedZeroPlanProducts, resolveProductFinalPrice } from './product-final-price.mjs';
import { canSafelyMoveOrDropClip, classifyCandidateSpeaker, hasNumericPriceDigit, healSemanticBreathingBlocks, isHostHighEnergyClaim, SELF_CORRECTION_RE } from './speech-granularity.mjs';
import { isRescuableAdvisoryPendingPrice } from './structure-composition.mjs';
import { isBlockingReviewNote, mergeCompleteSpeechDuplicate } from './text-structure.mjs';
import { createTeamExportHistory } from './team-export-history.mjs';
import { recordPlanExports, summarizeExportHistory } from './structure-export-history.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function makeTempBase() {
  return resolve(import.meta.dirname, '../../../../.tmp/rescue-0296-tests');
}

function makeEditorInput({ cues, candidates, localVisualTags } = {}) {
  const fullCues = cues ?? [
    { startMs: 0, endMs: 4000, text: '平时专柜卖200多，今天来直播间直接破价。' },
    { startMs: 4200, endMs: 12000, text: '它是高密精梳棉面料，吸汗透气不闷热，四季都能穿。' },
    { startMs: 12200, endMs: 18000, text: '肩线立体裁剪不挑肩型，单穿内搭都显瘦利落。' },
    { startMs: 18500, endMs: 24500, text: '今天清仓破价只要59块，直接带走两件装。' },
    { startMs: 25000, endMs: 31000, text: '一号链接库存只剩30单，家人们现在抓紧时间去拍！' },
  ];
  const fullCandidates = candidates ?? [
    { id: 'c0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 4000, text: fullCues[0].text, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['hook', 'price'], subject: { kind: 'self', evidence: [0] }, price: { kind: 'reference', evidence: [0] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'c1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 4200, endMs: 12000, text: fullCues[1].text, cueRange: [1, 1], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'primary', subject: { kind: 'self', evidence: [1] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'c2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 12200, endMs: 18000, text: fullCues[2].text, cueRange: [2, 2], tags: ['卖点'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['core'], coreTier: 'secondary', subject: { kind: 'self', evidence: [2] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'c3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 18500, endMs: 24500, text: fullCues[3].text, cueRange: [3, 3], tags: ['价格机制'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['price'], subject: { kind: 'self', evidence: [3] }, price: { kind: 'current', evidence: [3] }, conditions: {}, requires: [], excludes: [] } } },
    { id: 'c4', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 25000, endMs: 31000, text: fullCues[4].text, cueRange: [4, 4], tags: ['行动指令'], details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: ['purchase'], subject: { kind: 'self', evidence: [4] }, conditions: {}, requires: [], excludes: [] } } },
  ];
  return flexibleInput({
    source: { id: 'src-1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1' },
    engineInput: {
      sourceIdentity: 'src-id-1',
      scope: { sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 120000 },
      cues: fullCues,
      cueIndices: fullCues.map((_, i) => i),
      candidates: fullCandidates,
      legacyUnboundedSingleCut: true,
      ...(localVisualTags ? { localVisualTags } : {}),
    },
  }, AI_STRUCTURE_VERSION);
}

test('NAS .daocut-shared/exports fallback enables peer visibility, latestVideo summary and safe resolveArtifactPath without company-service', async t => {
  const base = makeTempBase();
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'nas-export-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });

  const oldHome = process.env.DAOCUT_STUDIO_HOME;
  process.env.DAOCUT_STUDIO_HOME = join(dir, 'studio-home');
  t.after(() => { if (oldHome === undefined) delete process.env.DAOCUT_STUDIO_HOME; else process.env.DAOCUT_STUDIO_HOME = oldHome; });

  const resultRoot = join(dir, 'shared-nas', '.daocut-shared');
  const rootA = join(dir, 'emp-a');
  const rootB = join(dir, 'emp-b');
  await mkdir(join(dir, 'studio-home'), { recursive: true });
  await mkdir(join(rootA, 'assets'), { recursive: true });
  await mkdir(join(rootB, 'assets'), { recursive: true });
  await mkdir(resultRoot, { recursive: true });

  await writeFile(join(dir, 'studio-home', 'prefs.json'), JSON.stringify({
    sharedAnalysis: { enabled: true, resultRoots: [{ libraryId: 'library-nas-001', root: resultRoot, coordinationId: 'c'.repeat(64) }] },
  }));
  const mediaItem = {
    mode: 'reference', libraryId: 'library-nas-001', libraryName: 'NAS', relativePath: 'live.mp4', size: 1000, mtimeMs: 1000, sha256: 'a'.repeat(64),
  };
  await writeFile(join(rootA, 'assets', '.daocut-source-media.json'), JSON.stringify({ version: 1, items: { 'assets/live.mp4': mediaItem } }));
  await writeFile(join(rootB, 'assets', '.daocut-source-media.json'), JSON.stringify({ version: 1, items: { 'assets/live.mp4': mediaItem } }));

  const renderedMp4 = join(dir, 'rendered-plan.mp4');
  await writeFile(renderedMp4, Buffer.from('00000020667479706d703432', 'hex'));

  // Company service completely unavailable (no sync handler / offline getUser returns null)
  const teamA = createTeamExportHistory({ getUser: async () => ({ name: 'Alice', username: 'alice' }), sync: async () => { throw Error('offline'); } });
  const teamB = createTeamExportHistory({ getUser: async () => ({ name: 'Bob', username: 'bob' }), sync: async () => { throw Error('offline'); } });
  t.after(() => { teamA.close(); teamB.close(); });

  const plan = {
    id: 'ai-plan-1',
    version: AI_STRUCTURE_VERSION,
    speed: 1.3,
    clips: [{ startMs: 0, endMs: 5000, text: '测试片段' }],
  };
  const pub = await teamA.publishArtifact(rootA, {
    assetPath: 'assets/live.mp4',
    plan,
    localFilePath: renderedMp4,
    exporter: { exporterName: 'Alice', exporterAccount: 'alice' },
    exportedAt: new Date().toISOString(),
  });
  assert.ok(pub?.kind === 'mp4');
  assert.match(pub.relPath, /^exports\/[a-f0-9]{16}\/ai-plan-1\/[a-f0-9]{16}\.mp4$/);

  const eventRow = {
    id: 'evt-nas-1',
    planId: 'ai-plan-1',
    exporterName: 'Alice',
    exporterAccount: 'alice',
    exportedAt: new Date().toISOString(),
    method: 'video',
    methodLabel: '成片',
    artifact: pub,
  };
  await recordPlanExports(rootA, [eventRow]);

  // Employee B (zero company-service connection!) reads NAS exports directly via fallback
  const readB = await teamB.read(rootB, { assetPath: 'assets/live.mp4', planIds: ['ai-plan-1'] });
  const summaryB = summarizeExportHistory(readB.doc, ['ai-plan-1']);
  assert.equal(summaryB['ai-plan-1'].count, 1);
  assert.equal(summaryB['ai-plan-1'].latestVideo?.artifact?.relPath, pub.relPath);
  const resolved = await teamB.resolveArtifactPath(rootB, { planId: 'ai-plan-1' });
  assert.ok(resolved.endsWith('.mp4'));
  await assert.rejects(teamB.resolveArtifactPath(rootB, { planId: '../escape' }), /暂无可用/);
});

test('resolveProductFinalPrice extracts single current final deal price only and falls back cleanly', () => {
  const lizhi = resolveProductFinalPrice({
    productId: 'p-lizhi',
    candidates: [
      { id: 'u1', productId: 'p-lizhi', text: '平时卖129一条的荔枝裤', startMs: 0, endMs: 3000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [0] } } } },
      { id: 'u2', productId: 'p-lizhi', text: '今天清仓改79块9带走', startMs: 4000, endMs: 7000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [1] } } } },
    ],
    auditPricesByCandidateId: new Map([
      ['u1', { id: 'u1', kind: 'superseded', replacedBy: ['u2'], evidence: [0, 1] }],
      ['u2', { id: 'u2', kind: 'current', replacedBy: [], evidence: [1] }],
    ]),
  });
  assert.equal(lizhi.status, 'priced');
  assert.equal(lizhi.amount, 79.9);
  assert.equal(lizhi.display, '¥79.9');

  const suwei = resolveProductFinalPrice({
    productId: 'p-suwei',
    candidates: [
      { id: 's1', productId: 'p-suwei', text: '专柜200多平时一直99', startMs: 0, endMs: 3000, details: { composition: { roles: ['price'], price: { kind: 'reference', evidence: [0] } } } },
      { id: 's2', productId: 'p-suwei', text: '清货只要59一件', startMs: 4000, endMs: 7000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [1] } } } },
    ],
    auditPricesByCandidateId: new Map([
      ['s1', { id: 's1', kind: 'reference', replacedBy: [], evidence: [0] }],
      ['s2', { id: 's2', kind: 'current', replacedBy: [], evidence: [1] }],
    ]),
  });
  assert.equal(suwei.status, 'priced');
  assert.equal(suwei.display, '¥59');

  const pending = resolveProductFinalPrice({
    productId: 'p-aborted',
    candidates: [
      { id: 'a1', productId: 'p-aborted', text: '这个面料平时89，今天还没想好破不破价', startMs: 0, endMs: 4000, details: { composition: { roles: ['price'], price: { kind: 'future', evidence: [0] } } } },
    ],
  });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.display, '待核价');

  // Subtraction ("179减20" -> 159), per-unit breakdown guard ("一百五十八...划到一片9块钱" -> 158, "29块钱10双，一双羊毛袜两块九" -> 29), and "改了99 / 九九也送腰带"
  const sub = resolveProductFinalPrice({
    productId: 'p-sub',
    candidates: [
      { id: 'sub1', productId: 'p-sub', text: '每一个人179减20有运费险。', startMs: 0, endMs: 3000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [0] } } } },
    ],
  });
  assert.equal(sub.display, '¥159');

  const crossSub = resolveProductFinalPrice({
    productId: 'p-csub',
    candidates: [
      { id: 'cs1', productId: 'p-csub', text: '每一个人179减20有运费险。', startMs: 0, endMs: 3000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [0] } } } },
      { id: 'cs2', productId: 'p-csub', origin: 'shared-scoped-live', tags: ['价格机制'], text: '嗯，呃，改179，减20。', startMs: 4000, endMs: 6000 },
    ],
    auditPricesByCandidateId: new Map([['cs1', { id: 'cs1', kind: 'current', replacedBy: [], evidence: [0] }]]),
  });
  assert.equal(crossSub.display, '¥159');

  const mask = resolveProductFinalPrice({
    productId: 'p-mask',
    candidates: [
      { id: 'm1', productId: 'p-mask', text: '一百五十八。一五八，而且不是给你发一盒，是给你发三盒，一共17片。', startMs: 0, endMs: 4000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [0] } } } },
      { id: 'm2', productId: 'p-mask', text: '划到一片9块钱。', startMs: 4100, endMs: 6000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [1] } } } },
    ],
  });
  assert.equal(mask.display, '¥158');

  const socks = resolveProductFinalPrice({
    productId: 'p-socks',
    candidates: [
      { id: 'sk1', productId: 'p-socks', text: '直接改价格，29块钱10双，一双羊毛袜两块九，纯发福利。', startMs: 0, endMs: 4000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [0] } } } },
    ],
  });
  assert.equal(socks.display, '¥29');

  const standaloneSingle = resolveProductFinalPrice({
    productId: 'p-single',
    candidates: [
      { id: 'sg1', productId: 'p-single', text: '一件只要59。', startMs: 0, endMs: 3000, details: { composition: { roles: ['price'], price: { kind: 'current', evidence: [0] } } } },
    ],
  });
  assert.equal(standaloneSingle.display, '¥59');

  const changed = resolveProductFinalPrice({
    productId: 'p-changed',
    candidates: [
      { id: 'ch1', productId: 'p-changed', origin: 'shared-scoped-live', tags: ['价格机制'], text: '我今天改了99，九九也送腰带。', startMs: 0, endMs: 4000 },
    ],
  });
  assert.equal(changed.display, '¥99');
});

test('computeProjectFinalPrices reads scoped-live-cache { next, previous } envelope', async t => {
  const base = makeTempBase();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'fp-next-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.film', 'scoped-live-cache'), { recursive: true });

  const localPid = 'scoped-123-p-1';
  const localCid = 'scoped-123-c-1';
  const analysis = {
    version: 1,
    sources: [{ id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 30000 }],
    products: [{ id: localPid, name: '双头快充线', sourceIds: ['src-1'] }],
    intervals: [{ id: 'i-loc', productId: localPid, sourceId: 'src-1', startMs: 0, endMs: 25000 }],
    candidates: [{ id: localCid, productId: localPid, intervalId: 'i-loc', sourceId: 'src-1', origin: 'shared-scoped-live', version: 'text-structure-v2', startMs: 1000, endMs: 5000, text: '二十八块八还有线的。', tags: ['价格机制'], cueRange: [0, 0] }],
  };
  await writeFile(join(root, '.film', 'scoped-live-cache', `${'b'.repeat(64)}.json`), JSON.stringify({
    next: {
      payload: {
        plans: [{
          productId: 'p-1',
          priceReview: [{ id: 'c-1', kind: 'current', replacedBy: [], evidence: [0] }],
        }],
      },
      mapping: [['p-1', localPid], ['c-1', localCid]],
      checksum: '0'.repeat(64),
    },
    previous: null,
  }));

  const finalPrices = await computeProjectFinalPrices(root, analysis);
  assert.equal(finalPrices[localPid]?.status, 'priced');
  assert.equal(finalPrices[localPid]?.display, '¥28.8');
});

test('V12 self-heal fixes intro-after-intro-core, reference anchor, mid-offer specs, mouth-slips, trailing because, 1.2s blocks, dedup and superseded pointers without breaking hard lines', () => {
  // 1) 054 intro-after-[intro,core] + 051 reference anchor & mid-offer + 046 mouth-slip pair + <1200ms block + trailing "因为" + redundant repeat dedup
  const cues = [
    { startMs: 0, endMs: 4000, text: '夜市一个25块钱的糖葫芦今天来看价格。' }, // 0: reference price anchor
    { startMs: 4200, endMs: 9000, text: '这是我们正宗手工熬糖的奶皮子糖葫芦。' }, // 1: intro+core
    { startMs: 9200, endMs: 13500, text: '配料干净小朋友都能吃，' }, // 2: pure intro
    { startMs: 14000, endMs: 19000, text: '顺丰冷链直接给你送到家，' }, // 3: core
    { startMs: 19200, endMs: 22200, text: '买回去都说好，因为这批专柜尾货' }, // 4: trailing because
    { startMs: 22800, endMs: 27000, text: '全网回购率99%以上而且无差评。' }, // 5: 600ms immediate completion
    { startMs: 27500, endMs: 32500, text: '今天清仓只要59块钱，只收包装钱！' }, // 6: current price
    { startMs: 32600, endMs: 33400, text: '69四条' }, // 7: 800ms mouth-slip
    { startMs: 34400, endMs: 35600, text: '哎呀，说错话了，发五条！' }, // 8: 1000ms later self-correction
    { startMs: 36000, endMs: 39500, text: '今天依然只收包装钱给到家人们。' }, // 9: redundant repeat to auto-drop cleanly
    { startMs: 40000, endMs: 44000, text: '一号链接库存只剩30单，赶紧去拍！' }, // 10: purchase
  ];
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
  const cands = cues.map((cue, idx) => ({
    id: `h${idx}`, sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1',
    startMs: cue.startMs, endMs: cue.endMs, text: cue.text, cueRange: [idx, idx], tags: [],
    details: { composition: comp(
      idx === 0 ? ['hook', 'price'] :
      idx === 1 ? ['intro', 'core'] :
      idx === 2 ? ['intro'] :
      idx === 3 ? ['core'] :
      idx === 4 ? ['core'] :
      idx === 5 ? ['trust'] :
      idx === 6 ? ['price'] :
      idx === 7 ? ['offer'] :
      idx === 8 ? ['offer'] :
      idx === 9 ? ['offer'] :
      ['purchase'],
      idx === 0 ? { price: { kind: 'reference', evidence: [0] }, opening: { group: '价格锚点开场', followup: '接产品介绍和卖点' } } :
      idx === 6 ? { price: { kind: 'current', evidence: [6] } } : {},
    ) },
  }));
  const fx = makeEditorInput({ cues, candidates: cands });
  const prices = [
    { id: 'h0', kind: 'reference', evidence: [0] },
    { id: 'h6', kind: 'current', evidence: [6] },
  ];
  // Omitting h5 (leaving trailing because h4 dangling), omitting h8 (leaving mouth slip h7 uncorrected), and including redundant h9 -> self-heal repairs cleanly!
  const healed = validateAiStructureResponse(fx, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['h0', 'h1', 'h2', 'h3', 'h4', 'h6', 'h7', 'h9', 'h10']],
  });
  assert.equal(healed.plans.length, 1, JSON.stringify(healed.issues));
  assert.deepEqual(healed.sequences[0], ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h10']);

  // 2) Mouth-slip whose correction cue was visually rejected must be blocked (never ship "69四条" alone!)
  const blockedSlipFx = makeEditorInput({
    cues,
    candidates: cands,
    localVisualTags: { h8: { visualReject: true, vlmLabel: 'head_down_reject' } },
  });
  const blockedSlip = validateAiStructureResponse(blockedSlipFx, {
    schema: AI_STRUCTURE_VERSION,
    prices,
    plans: [['h0', 'h1', 'h2', 'h3', 'h6', 'h7', 'h10']],
  });
  assert.equal(blockedSlip.plans.length, 0);
  assert.ok(blockedSlip.issues.some(i => i.code === 'AI_UNCORRECTED_MOUTH_SLIP'));

  // 3) Causal safety lock: never move/drop a clip starting with "所以/而且"
  const locked = [
    { id: 'a', text: '它是高密精梳棉的，' },
    { id: 'b', text: '所以穿在身上完全不扎皮肤。' },
  ];
  assert.equal(canSafelyMoveOrDropClip(locked, 1, new Map()), false);
  assert.equal(healSemanticBreathingBlocks([{ id: 'x', text: '随便' }]).ok, true);

  // 4) healPriceAuditPointers auto-links same-SKU superseded->current when empty, rejects cross-SKU, keeps aborted price tease at 0 plans
  const priceHealCues = [
    { startMs: 0, endMs: 5000, text: '平时专柜这条荔枝裤卖129块，' },
    { startMs: 6000, endMs: 14000, text: '高弹力冰丝凉感垂顺显瘦，穿两年不变形。' },
    { startMs: 15000, endMs: 20000, text: '今天清仓改价79块9两条带走！' },
    { startMs: 21000, endMs: 26000, text: '一号链接库存有限，姐妹们直接去拍！' },
  ];
  const priceHealFx = makeEditorInput({
    cues: priceHealCues,
    candidates: [
      { id: 'p0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 5000, text: priceHealCues[0].text, cueRange: [0, 0], tags: ['钩子', '价格机制'], details: { composition: comp(['hook', 'price'], { price: { kind: 'superseded', evidence: [0] }, opening: { group: '原价对比开场', followup: '接卖点' } }) } },
      { id: 'p1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 6000, endMs: 14000, text: priceHealCues[1].text, cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'primary' }) } },
      { id: 'p2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 15000, endMs: 20000, text: priceHealCues[2].text, cueRange: [2, 2], tags: ['价格机制'], details: { composition: comp(['price'], { price: { kind: 'current', evidence: [2] } }) } },
      { id: 'p3', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 21000, endMs: 26000, text: priceHealCues[3].text, cueRange: [3, 3], tags: ['行动指令'], details: { composition: comp(['purchase']) } },
    ],
  });
  const healedSuperseded = validateAiStructureResponse(priceHealFx, {
    schema: AI_STRUCTURE_VERSION,
    prices: [
      { id: 'p0', kind: 'superseded', evidence: [0], replacedBy: [] },
      { id: 'p2', kind: 'current', evidence: [2] },
    ],
    plans: [['p0', 'p1', 'p2', 'p3']],
  });
  assert.equal(healedSuperseded.plans.length, 1);
  assert.deepEqual(healedSuperseded.prices.find(p => p.id === 'p0')?.replacedBy, ['p2']);

  // Aborted price tease with no current price -> strictly 0 plans
  const abortedFx = makeEditorInput({
    cues: [
      { startMs: 0, endMs: 5000, text: '平时卖89，今天还没想好要不要破价呢！' },
      { startMs: 6000, endMs: 15000, text: '纯棉高弹面料质感特别好，显瘦又透气。' },
      { startMs: 16000, endMs: 21000, text: '一号链接库存只剩30单，赶紧去拍！' },
    ],
    candidates: [
      { id: 'ab0', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 0, endMs: 5000, text: '平时卖89，今天还没想好要不要破价呢！', cueRange: [0, 0], tags: ['钩子'], details: { composition: comp(['hook'], { opening: { group: '铺垫开场', followup: '接卖点' } }) } },
      { id: 'ab1', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 6000, endMs: 15000, text: '纯棉高弹面料质感特别好，显瘦又透气。', cueRange: [1, 1], tags: ['卖点'], details: { composition: comp(['core'], { coreTier: 'primary' }) } },
      { id: 'ab2', sourceId: 'src-1', productId: 'prod-1', intervalId: 'int-1', startMs: 16000, endMs: 21000, text: '一号链接库存只剩30单，赶紧去拍！', cueRange: [2, 2], tags: ['行动指令'], details: { composition: comp(['purchase']) } },
    ],
  });
  const abortedRes = validateAiStructureResponse(abortedFx, { schema: AI_STRUCTURE_VERSION, prices: [], plans: [['ab0', 'ab1', 'ab2']] });
  assert.equal(abortedRes.plans.length, 0);
  assert.ok(abortedRes.issues.some(i => i.code === 'AI_PRICE_NOT_CURRENT'));

  // Host high-energy claim rescues 79.9 while blocking genuine assistant chatter
  assert.equal(isHostHighEnergyClaim(
    { text: '改七十九块九。七十九块九。' },
    { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, emotion: 'angry', acousticBoost: 12 },
    {},
  ), true);
  assert.equal(isHostHighEnergyClaim(
    { text: '先不上，恢复到79吧' },
    { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, acousticBoost: 15 },
    {},
  ), false);
});

test('isDominantConfirmedProductLecture unblocks prop/callback dominant lectures (048/050) while blocking mixed no-price segments (026)', () => {
  const interval = { id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 100000, scopeStatus: 'uncertain' };
  const product = { id: 'p1', name: '双头快充线' };
  const goodCands = Array.from({ length: 10 }, (_, i) => ({
    sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: i * 10000, endMs: i * 10000 + 8000,
    text: `这根双头快充线第${i}段`,
    details: { composition: { subject: { kind: i === 0 ? 'comparison' : 'self' }, ...(i === 8 ? { price: { kind: 'current', evidence: [8] } } : {}) } },
  }));
  assert.equal(isDominantConfirmedProductLecture(product, interval, goodCands), true);
  assert.equal(needsProductScopeConfirmation(product, interval, goodCands), false);

  const noPriceCands = goodCands.map(c => ({ ...c, details: { composition: { subject: c.details.composition.subject } } }));
  assert.equal(isDominantConfirmedProductLecture(product, interval, noPriceCands), false);
  assert.equal(needsProductScopeConfirmation(product, interval, noPriceCands), true);
});

test('shared-live-folder allows unauthenticated read-only mount (keeps mismatch 409) and multi-step scoped-live-cache expansion upgrades chained clients', async t => {
  const base = makeTempBase();
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'shared-409-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });

  const oldHome = process.env.DAOCUT_STUDIO_HOME;
  const oldShared = process.env.DAOCUT_SHARED_HOME;
  process.env.DAOCUT_STUDIO_HOME = join(dir, 'home');
  process.env.DAOCUT_SHARED_HOME = join(dir, 'home');
  t.after(() => {
    if (oldHome === undefined) delete process.env.DAOCUT_STUDIO_HOME; else process.env.DAOCUT_STUDIO_HOME = oldHome;
    if (oldShared === undefined) delete process.env.DAOCUT_SHARED_HOME; else process.env.DAOCUT_SHARED_HOME = oldShared;
  });
  await mkdir(join(dir, 'home'), { recursive: true });
  await writeFile(join(dir, 'home', 'prefs.json'), '{}');

  const liveFolder = join(dir, 'live-1124');
  await mkdir(join(liveFolder, '.daocut-shared'), { recursive: true });
  await writeFile(join(liveFolder, '11.24.mp4'), 'synthetic-video');
  const coordA = 'a'.repeat(64);
  await writeFile(join(liveFolder, '.daocut-shared', 'manifest.json'), JSON.stringify({
    version: 1, libraryId: 'lib-test-001', name: '11.24整场', resultPath: '.daocut-shared', coordinationId: coordA,
  }));

  // 1) Offline / logged-out client (coordinate undefined or throws 401) still mounts read-only!
  const ro = await inspectLiveFolder(
    { folder: liveFolder, initialize: false },
    { coordinate: async () => { throw Object.assign(Error('请先登录公司账号'), { status: 401 }); } },
  );
  assert.equal(ro.status, 'ready');
  assert.equal(ro.library?.id, 'lib-test-001');
  assert.ok(ro.warnings.some(w => w.includes('只读模式')));

  // 2) Different company coordinationId still strictly rejects with 409
  await assert.rejects(
    inspectLiveFolder({ folder: liveFolder, initialize: false }, { coordinate: async () => ({ coordinationId: 'b'.repeat(64) }) }),
    /另一公司服务/,
  );

  // 3) Multi-step superset expansion chain (base -> ext1 -> ext2) upgrades clients cleanly
  const source = { sha256: 'e'.repeat(64), size: 5000, durationMs: 60000, identityKind: 'sha256' };
  const makePayload = (plans) => validateScopedLiveCache({
    schema: 'daocut.scoped-live-cache.v1',
    source,
    coverage: { products: 2, intervals: 2, selectedProducts: 2, plans: plans.length },
    selectedProductIds: ['p-1', 'p-2'],
    products: [{ id: 'p-1', name: '品1' }, { id: 'p-2', name: '品2' }],
    intervals: [{ id: 'i-1', productId: 'p-1', startMs: 0, endMs: 25000 }, { id: 'i-2', productId: 'p-2', startMs: 26000, endMs: 55000 }],
    candidates: [
      { id: 'c-1', intervalId: 'i-1', startMs: 1000, endMs: 8000, text: '品1卖点59块', tags: ['卖点'], cueRange: [0, 0] },
      { id: 'c-2', intervalId: 'i-2', startMs: 27000, endMs: 35000, text: '品2卖点79块', tags: ['卖点'], cueRange: [1, 1] },
    ],
    plans,
  });
  const planA = {
    id: 'ai-plan-a', version: AI_STRUCTURE_VERSION, productId: 'p-1', intervalId: 'i-1',
    startMs: 0, endMs: 25000, durationMs: 5384, sourceDurationMs: 7000, speed: 1.3, durationVariant: 'short',
    clips: [{ candidateIds: ['c-1'], startMs: 1000, endMs: 8000, text: '品1卖点59块', roles: ['core'], tags: ['卖点'], coreIds: ['core-1'] }],
    priceReview: [], coreIds: ['core-1'], coreLabels: { 'core-1': '品1' },
  };
  const planB = {
    ...planA, id: 'ai-plan-b', productId: 'p-2', intervalId: 'i-2', startMs: 26000, endMs: 55000,
    clips: [{ candidateIds: ['c-2'], startMs: 27000, endMs: 35000, text: '品2卖点79块', roles: ['core'], tags: ['卖点'], coreIds: ['core-2'] }],
    coreIds: ['core-2'], coreLabels: { 'core-2': '品2' },
  };
  const planC = { ...planB, id: 'ai-plan-c', durationVariant: 'standard' };
  const basePayload = makePayload([planA]);
  const ext1 = makePayload([planA, planB]);
  const ext2 = makePayload([planA, planB, planC]);
  assert.ok(isScopedLiveCacheExpansion(basePayload, ext1));
  assert.ok(isScopedLiveCacheExpansion(ext1, ext2));

  // Verify publish() in ai-structure-plans handles publish-pending missing descriptor or 409s safely when unconfirmed/missing
  const plansSvc = createAiStructurePlans({});
  await assert.rejects(plansSvc.publish(dir, { confirmed: true, taskKey: 'f'.repeat(64), sourceId: 'missing' }), /没有可补保存/);
});

test('publishScopedLiveCache and resolveExpansionChain use company-service allowed provenance keys across 3+ versions', async t => {
  const baseDir = makeTempBase();
  await mkdir(baseDir, { recursive: true });
  const scratch = await mkdtemp(join(baseDir, 'pub-chain-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const ALLOWED_PROVENANCE_KEYS = new Set([
    'kind', 'rangeOrigin', 'model', 'inputRevision', 'originalCacheIdentity', 'warning',
    'originalInputHash', 'originalContractHash', 'legacyReview', 'localReconciled',
    'effectiveInput', 'rawManifestHash', 'inputStatus', 'inputHashKind',
    'scopeInputHash', 'scopeInputOrigin', 'originalAsrMatch',
  ]);

  const home = join(scratch, 'home');
  const libRoot = join(scratch, 'lib');
  const root = join(scratch, 'proj');
  const prevHome = process.env.DAOCUT_STUDIO_HOME;
  const prevShared = process.env.DAOCUT_SHARED_HOME;
  process.env.DAOCUT_STUDIO_HOME = home;
  process.env.DAOCUT_SHARED_HOME = home;
  t.after(() => {
    if (prevHome === undefined) delete process.env.DAOCUT_STUDIO_HOME; else process.env.DAOCUT_STUDIO_HOME = prevHome;
    if (prevShared === undefined) delete process.env.DAOCUT_SHARED_HOME; else process.env.DAOCUT_SHARED_HOME = prevShared;
  });

  await mkdir(home, { recursive: true });
  await mkdir(libRoot, { recursive: true });
  await mkdir(join(root, 'assets'), { recursive: true });
  const videoBytes = 'synthetic video';
  await writeFile(join(libRoot, 'live.mp4'), videoBytes);
  await writeFile(join(root, 'assets', 'live.mp4'), videoBytes);
  const videoSha = createHash('sha256').update(videoBytes).digest('hex');
  await writeFile(join(home, 'prefs.json'), JSON.stringify({ sharedMediaLibraries: [{ id: 'lib-1', name: 'lib', root: libRoot }] }));

  const sourceId = 'src-chain-1';
  const source = { id: sourceId, assetPath: 'assets/live.mp4', durationMs: 90000 };
  const products = [{ id: 'p-1', name: '品1', sourceIds: [sourceId] }, { id: 'p-2', name: '品2', sourceIds: [sourceId] }];
  const intervals = [
    { id: 'i-1', productId: 'p-1', sourceId, startMs: 0, endMs: 40000 },
    { id: 'i-2', productId: 'p-2', sourceId, startMs: 45000, endMs: 85000 },
  ];
  const candidates = [
    { id: 'c-1', intervalId: 'i-1', sourceId, productId: 'p-1', origin: 'ai-text', runId: 'run-1', version: 'text-structure-v2', startMs: 1000, endMs: 8000, text: '品1卖点59块', tags: ['卖点'], cueRange: [0, 0] },
    { id: 'c-2', intervalId: 'i-2', sourceId, productId: 'p-2', origin: 'ai-text', runId: 'run-2', version: 'text-structure-v2', startMs: 46000, endMs: 54000, text: '品2卖点79块', tags: ['卖点'], cueRange: [1, 1] },
  ];
  const analysis = { version: 1, sources: [source], products, intervals, candidates, discoveryApplied: [{ sourceId, runId: 'split-1' }] };
  await mkdir(join(root, '.film', 'product-discovery'), { recursive: true });
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  await mkdir(join(root, '.film', 'ai-structure-plans'), { recursive: true });
  await writeFile(join(root, '.film', 'product-analysis.json'), JSON.stringify(analysis));
  await writeFile(join(root, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1,
    items: { [source.assetPath]: { libraryId: 'lib-1', relativePath: 'live.mp4', sha256: videoSha, size: 15, mtimeMs: Date.now() } },
  }));
  await writeFile(join(root, '.film', 'product-discovery', `${sharedHash(JSON.stringify(sourceId))}.json`), JSON.stringify({
    sourceId, runs: [{ id: 'split-1', status: 'complete', proposal: { sourceId, products, intervals } }],
  }));
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash(sourceId)}.json`), JSON.stringify({
    analyses: Object.fromEntries(candidates.map(c => [c.intervalId, { status: 'complete', currentRunId: c.runId }])),
    attempts: Object.fromEntries(candidates.map(({ runId, ...c }) => [runId, { id: runId, status: 'complete', windows: [{ status: 'complete', output: { candidates: [c], issues: [] } }] }])),
  }));

  const makePlan = (id, interval, clip, durationVariant = 'short') => ({
    id, version: AI_STRUCTURE_VERSION,
    scope: { sourceId, productId: interval.productId, intervalId: interval.id, startMs: interval.startMs, endMs: interval.endMs },
    durationMs: 5384, sourceDurationMs: 7000, speed: 1.3, durationVariant,
    clips: [{ ...clip, assetPath: source.assetPath, candidateId: clip.id, roles: ['core'], coreIds: ['core-1'] }],
    priceReview: [], coreIds: ['core-1'], coreLabels: { 'core-1': '卖点' },
  });
  const planA = makePlan('ai-plan-a', intervals[0], candidates[0]);
  const planB = makePlan('ai-plan-b', intervals[1], candidates[1]);
  const planC = makePlan('ai-plan-c', intervals[1], candidates[1], 'standard');

  const journalKey = 'a'.repeat(64);
  const originalPlans = [planA, planB, planC].map(p => ({
    ...p,
    scope: { ...p.scope, sourceId: 'public-source', productId: 'public-product', intervalId: 'public-lecture' },
    clips: p.clips.map(c => ({ ...c, candidateId: `cue-${sharedHash([c.cueRange, c.startMs, c.endMs, c.text]).slice(0, 24)}` })),
  }));
  await writeFile(join(root, '.film', 'ai-structure-plans', `${journalKey}.json`), JSON.stringify({
    key: journalKey, sourceId, version: AI_STRUCTURE_VERSION,
    rounds: [{ status: 'complete', receipt: { httpStatus: 200 }, result: { plans: originalPlans } }],
  }));

  const stored = new Map();
  let seq = 0;
  const checkAllowed = (prov) => {
    for (const k of Object.keys(prov ?? {})) {
      assert.ok(ALLOWED_PROVENANCE_KEYS.has(k), `disallowed provenance key: ${k}`);
    }
  };
  const shared = {
    history: async () => ({
      results: [...stored.values()].map(x => ({ taskKey: x.taskKey, catalog: x.catalog, result: { sha256: x.resultSha } })),
    }),
    prepareExisting: async (_root, _source, artifact) => {
      checkAllowed(artifact.provenance);
      const payloadHash = sharedHash(artifact.payload);
      const taskKey = sharedHash({
        action: artifact.action,
        payloadHash,
        ...(artifact.provenance?.kind === 'scoped-live-cache-revision-v1'
          ? { originalCacheIdentity: artifact.provenance.originalCacheIdentity }
          : {}),
      });
      return {
        root, sourceId, libraryId: 'lib-1', resultRoot: root,
        source: { sha256: videoSha, size: 15, durationMs: 90000, identityKind: 'sha256' },
        action: artifact.action, scope: artifact.scope ?? null, dataHash: payloadHash,
        inputHash: sharedHash({ payloadHash, catalog: artifact.provenance }), taskKey,
        contract: { kind: 'existing-ai-v1' },
        catalog: { sourceIdentity: sharedHash('e'), action: artifact.action, scope: artifact.scope ?? null, count: artifact.count, provenance: artifact.provenance },
        mode: stored.has(taskKey) ? 'reuse' : 'publish',
      };
    },
    acquire: async (desc) => {
      checkAllowed(desc.catalog.provenance);
      return { attemptId: `att-${++seq}` };
    },
    complete: async (_root, desc, _attemptId, payload) => {
      const resultSha = sharedHash(payload);
      stored.set(desc.taskKey, {
        taskKey: desc.taskKey,
        catalog: structuredClone(desc.catalog),
        descriptor: { contract: { kind: 'existing-ai-v1' } },
        snapshot: { dataHash: sharedHash(payload), payload: structuredClone(payload) },
        resultSha,
      });
    },
    historicalArtifact: async (_root, _source, taskKey) => stored.get(taskKey),
  };

  const pub = createExistingAnalysisPublication({ sharedAnalysis: shared, probeSource: async () => ({ duration: 90 }) });
  const r0 = await pub.publishScopedLiveCache(root, { sourceId, productIds: ['p-1', 'p-2'], results: [{ productId: 'p-1', plans: [planA] }, { productId: 'p-2', plans: [] }], confirmed: true });
  assert.equal(r0.published, true);
  const r1 = await pub.publishScopedLiveCache(root, { sourceId, productIds: ['p-1', 'p-2'], results: [{ productId: 'p-1', plans: [planA] }, { productId: 'p-2', plans: [planB] }], expansion: true, confirmed: true });
  assert.equal(r1.published, true);
  const r2 = await pub.publishScopedLiveCache(root, { sourceId, productIds: ['p-1', 'p-2'], results: [{ productId: 'p-1', plans: [planA] }, { productId: 'p-2', plans: [planB, planC] }], expansion: true, confirmed: true });
  assert.equal(r2.published, true);

  const values = [...stored.values()];
  assert.equal(values.length, 3);
  assert.equal(values[1].catalog.provenance.originalCacheIdentity, values[0].resultSha);
  assert.equal(values[2].catalog.provenance.originalCacheIdentity, values[1].resultSha);

  const readerRoot = join(scratch, 'reader');
  const readerSource = { id: sourceId, assetPath: 'assets/live.mp4', durationMs: 90000 };
  const readerAnalysis = { version: 1, sources: [readerSource], products: [], intervals: [], candidates: [] };
  await mkdir(join(readerRoot, '.film'), { recursive: true });
  await mkdir(join(readerRoot, 'assets'), { recursive: true });
  await writeFile(join(readerRoot, 'assets', 'live.mp4'), videoBytes);
  await writeFile(join(readerRoot, '.film', 'product-analysis.json'), JSON.stringify(readerAnalysis));
  await writeFile(join(readerRoot, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1,
    items: { [readerSource.assetPath]: { libraryId: 'lib-1', relativePath: 'live.mp4', sha256: videoSha, size: 15, mtimeMs: Date.now() } },
  }));
  const restored = await pub.restoreScopedLiveCache(readerRoot, sourceId, readerAnalysis, async () => {});
  assert.equal(restored?.warning, undefined);
  assert.equal(restored?.coverage?.plans, 3);
  assert.equal(restored?.plans?.length, 3);

  // 0.2.101: clean revision replaces plans AND merges products (2 -> 1),
  // upgrades existing unedited readers, adopts cleanly on blank readers,
  // protects manual edits, and stays invisible to legacy 0.2.99 readers.
  const revStage = join(scratch, 'rev-stage');
  await mkdir(join(revStage, '.film', 'product-discovery'), { recursive: true });
  await mkdir(join(revStage, '.film', 'live-analysis'), { recursive: true });
  await mkdir(join(revStage, '.film', 'ai-structure-plans'), { recursive: true });
  await mkdir(join(revStage, 'assets'), { recursive: true });
  await writeFile(join(revStage, 'assets', 'live.mp4'), videoBytes);
  const mergedProducts = [{ id: 'p-1', name: '品1', sourceIds: [sourceId], aliases: [{ name: '品2', evidence: ['人工确认合并'] }] }];
  const mergedIntervals = intervals.map(iv => ({ ...iv, productId: 'p-1' }));
  const mergedCandidates = candidates.map(c => ({ ...c, productId: 'p-1' }));
  await writeFile(join(revStage, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1, sources: [source], products: mergedProducts, intervals: mergedIntervals, candidates: mergedCandidates,
    discoveryApplied: [{ sourceId, runId: 'split-1' }],
  }));
  await writeFile(join(revStage, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1, items: { [source.assetPath]: { libraryId: 'lib-1', relativePath: 'live.mp4', sha256: videoSha, size: 15, mtimeMs: Date.now() } },
  }));
  await writeFile(join(revStage, '.film', 'product-discovery', `${sharedHash(JSON.stringify(sourceId))}.json`), JSON.stringify({
    sourceId, runs: [{ id: 'split-1', status: 'complete', proposal: { sourceId, products, intervals } }],
  }));
  await writeFile(join(revStage, '.film', 'live-analysis', `${sharedHash(sourceId)}.json`), JSON.stringify({
    analyses: Object.fromEntries(candidates.map(c => [c.intervalId, { status: 'complete', currentRunId: c.runId }])),
    attempts: Object.fromEntries(candidates.map(({ runId, ...c }) => [runId, { id: runId, status: 'complete', windows: [{ status: 'complete', output: { candidates: [c], issues: [] } }] }])),
  }));
  const mergedAllPlan = {
    id: 'ai-plan-merged-1', version: AI_STRUCTURE_VERSION,
    scope: { sourceId, productId: 'p-1', intervalId: '__all__', startMs: 0, endMs: 85000 },
    durationMs: 9230, sourceDurationMs: 12000, speed: 1.3, durationVariant: 'short',
    clips: candidates.map(c => ({ ...c, assetPath: source.assetPath, candidateId: c.id, roles: ['core'], coreIds: ['core-1'] })),
    priceReview: [], coreIds: ['core-1'], coreLabels: { 'core-1': '卖点' },
  };
  const mergedOrigPlan = {
    ...mergedAllPlan,
    scope: { ...mergedAllPlan.scope, sourceId: 'public-source', productId: 'public-product', intervalId: '__all__' },
    clips: mergedAllPlan.clips.map(c => ({ ...c, candidateId: `cue-${sharedHash([c.cueRange, c.startMs, c.endMs, c.text]).slice(0, 24)}` })),
  };
  await writeFile(join(revStage, '.film', 'ai-structure-plans', `${journalKey}.json`), JSON.stringify({
    key: journalKey, sourceId, version: AI_STRUCTURE_VERSION,
    rounds: [{ status: 'complete', receipt: { httpStatus: 200 }, result: { plans: [mergedOrigPlan] } }],
  }));
  // Publishing a merged product without manual merge evidence ('人工确认合并') or without revision must fail;
  // real manual merge + revision succeeds cleanly & is idempotent.
  await writeFile(join(revStage, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1, sources: [source],
    products: [{ id: 'p-1', name: '品1', sourceIds: [sourceId], aliases: [{ name: '品2', evidence: ['AI识别别名'] }] }],
    intervals: mergedIntervals, candidates: mergedCandidates,
    discoveryApplied: [{ sourceId, runId: 'split-1' }],
  }));
  await assert.rejects(
    pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], revision: true, confirmed: true }),
    /不一致/u,
  );
  await writeFile(join(revStage, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1, sources: [source],
    products: [
      { id: 'p-1', name: '品1', sourceIds: [sourceId], aliases: [{ name: '品2', evidence: ['人工确认合并'] }] },
      { id: 'p-2', name: '品2', sourceIds: [sourceId], joinedInto: 'p-1' },
    ],
    intervals: mergedIntervals, candidates: mergedCandidates,
    discoveryApplied: [{ sourceId, runId: 'split-1' }],
  }));
  await assert.rejects(
    pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], revision: true, confirmed: true }),
    /不一致/u,
  );
  await writeFile(join(revStage, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1, sources: [source], products: mergedProducts, intervals: mergedIntervals, candidates: mergedCandidates,
    discoveryApplied: [{ sourceId, runId: 'split-1' }],
  }));
  await assert.rejects(
    pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], expansion: true, confirmed: true }),
    /不一致/u,
  );
  const revRes = await pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], revision: true, confirmed: true });
  assert.equal(revRes.published, true);
  assert.deepEqual(revRes.coverage, { products: 1, intervals: 2, selectedProducts: 1, plans: 1, candidates: 2 });
  const revDup = await pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], revision: true, confirmed: true });
  assert.equal(revDup.taskKey, revRes.taskKey);
  assert.equal([...stored.values()].length, 4);
  assert.equal([...stored.values()][3].catalog.provenance.kind, 'scoped-live-cache-revision-v1');
  assert.equal([...stored.values()][3].catalog.provenance.originalCacheIdentity, values[2].taskKey);

  // Fresh blank reader adopts revision directly with 0 model requests
  const blankRevRoot = join(scratch, 'blank-rev-reader');
  await mkdir(join(blankRevRoot, '.film'), { recursive: true });
  await mkdir(join(blankRevRoot, 'assets'), { recursive: true });
  await writeFile(join(blankRevRoot, 'assets', 'live.mp4'), videoBytes);
  await writeFile(join(blankRevRoot, '.film', 'product-analysis.json'), JSON.stringify(readerAnalysis));
  await writeFile(join(blankRevRoot, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1, items: { [readerSource.assetPath]: { libraryId: 'lib-1', relativePath: 'live.mp4', sha256: videoSha, size: 15, mtimeMs: Date.now() } },
  }));
  const blankRev = await pub.restoreScopedLiveCache(blankRevRoot, sourceId, readerAnalysis, async () => {});
  assert.equal(blankRev?.warning, undefined);
  assert.deepEqual(blankRev?.coverage, { products: 1, intervals: 2, selectedProducts: 1, plans: 1, candidates: 2 });
  assert.equal(blankRev?.plans?.[0]?.id, 'ai-plan-merged-1');

  // Existing unedited project on previous expansion upgrades seamlessly to revision
  const readerBeforeUpgrade = (await readProductAnalysis(readerRoot)).analysis;
  const upgraded = await pub.restoreScopedLiveCache(readerRoot, sourceId, readerBeforeUpgrade, async () => {});
  assert.equal(upgraded?.warning, undefined);
  assert.deepEqual(upgraded?.coverage, { products: 1, intervals: 2, selectedProducts: 1, plans: 1, candidates: 2 });
  assert.equal((await readProductAnalysis(readerRoot)).analysis.products.length, 1);

  // Personally edited project is protected and never overwritten
  const editedReaderRoot = join(scratch, 'edited-reader');
  await mkdir(join(editedReaderRoot, '.film'), { recursive: true });
  await mkdir(join(editedReaderRoot, 'assets'), { recursive: true });
  await writeFile(join(editedReaderRoot, 'assets', 'live.mp4'), videoBytes);
  const manualAnalysis = {
    version: 1, sources: [readerSource],
    products: [{ id: 'manual-p', name: '手工保留品', sourceIds: [sourceId] }],
    intervals: [{ ...intervals[0], id: 'manual-i', productId: 'manual-p' }],
    candidates: [{ ...candidates[0], id: 'manual-c', productId: 'manual-p', intervalId: 'manual-i', text: '手工原话不得被覆盖' }],
  };
  await writeFile(join(editedReaderRoot, '.film', 'product-analysis.json'), JSON.stringify(manualAnalysis));
  await writeFile(join(editedReaderRoot, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1, items: { [readerSource.assetPath]: { libraryId: 'lib-1', relativePath: 'live.mp4', sha256: videoSha, size: 15, mtimeMs: Date.now() } },
  }));
  const untouched = await pub.restoreScopedLiveCache(editedReaderRoot, sourceId, manualAnalysis, async () => {});
  assert.equal(untouched, null);
  assert.match(await readFile(join(editedReaderRoot, '.film', 'product-analysis.json'), 'utf8'), /手工原话不得被覆盖/u);

  // Simulated legacy 0.2.99 reader ignores revision rows and keeps reading expansion (3 plans) cleanly
  const legacyPub = createExistingAnalysisPublication({
    sharedAnalysis: {
      ...shared,
      history: async () => ({
        results: [...stored.values()]
          .filter(x => x.catalog.provenance.kind !== 'scoped-live-cache-revision-v1')
          .map(x => ({ taskKey: x.taskKey, catalog: x.catalog, result: { sha256: x.resultSha } })),
      }),
    },
    probeSource: async () => ({ duration: 90 }),
  });
  const legacyBlankRoot = join(scratch, 'legacy-blank-reader');
  await mkdir(join(legacyBlankRoot, '.film'), { recursive: true });
  await mkdir(join(legacyBlankRoot, 'assets'), { recursive: true });
  await writeFile(join(legacyBlankRoot, 'assets', 'live.mp4'), videoBytes);
  await writeFile(join(legacyBlankRoot, '.film', 'product-analysis.json'), JSON.stringify(readerAnalysis));
  await writeFile(join(legacyBlankRoot, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1, items: { [readerSource.assetPath]: { libraryId: 'lib-1', relativePath: 'live.mp4', sha256: videoSha, size: 15, mtimeMs: Date.now() } },
  }));
  const legacyView = await legacyPub.restoreScopedLiveCache(legacyBlankRoot, sourceId, readerAnalysis, async () => {});
  assert.equal(legacyView?.warning, undefined);
  assert.equal(legacyView?.coverage?.plans, 3);

  // Anchor no-op check when no revision exists yet
  const anchorOnlyStored = new Map([...stored.entries()].slice(0, 3));
  const anchorOnlyPub = createExistingAnalysisPublication({
    sharedAnalysis: {
      ...shared,
      history: async () => ({ results: [...anchorOnlyStored.values()].map(x => ({ taskKey: x.taskKey, catalog: x.catalog, result: { sha256: x.resultSha } })) }),
      prepareExisting: async (r, s, a) => ({ ...(await shared.prepareExisting(r, s, a)), mode: anchorOnlyStored.has(sharedHash({ action: a.action, payloadHash: sharedHash(a.payload), ...(a.provenance?.kind === 'scoped-live-cache-revision-v1' ? { originalCacheIdentity: a.provenance.originalCacheIdentity } : {}) })) ? 'reuse' : 'publish' }),
      historicalArtifact: async (_r, _s, taskKey) => anchorOnlyStored.get(taskKey),
    },
    probeSource: async () => ({ duration: 90 }),
  });
  await assert.rejects(
    anchorOnlyPub.publishScopedLiveCache(root, { sourceId, productIds: ['p-1', 'p-2'], results: [{ productId: 'p-1', plans: [planA] }, { productId: 'p-2', plans: [planB, planC] }], revision: true, confirmed: true }),
    /无需重复发布/u,
  );

  // Rollback chains: A -> B -> C -> B -> D and rollback back to anchor A
  const mergedPlanC = { ...mergedAllPlan, id: 'ai-plan-merged-c', durationMs: 9300 };
  const mergedPlanD = { ...mergedAllPlan, id: 'ai-plan-merged-d', durationMs: 9400 };
  await writeFile(join(revStage, '.film', 'ai-structure-plans', `${journalKey}.json`), JSON.stringify({
    key: journalKey, sourceId, version: AI_STRUCTURE_VERSION,
    rounds: [{
      status: 'complete',
      receipt: { httpStatus: 200 },
      result: {
        plans: [
          mergedOrigPlan,
          { ...mergedOrigPlan, id: 'ai-plan-merged-c', durationMs: 9300 },
          { ...mergedOrigPlan, id: 'ai-plan-merged-d', durationMs: 9400 },
        ],
      },
    }],
  }));
  const revC = await pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedPlanC] }], revision: true, confirmed: true });
  assert.equal([...stored.values()].length, 5);
  assert.equal([...stored.values()][4].catalog.provenance.originalCacheIdentity, revRes.taskKey);

  const revBackB = await pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], revision: true, confirmed: true });
  assert.equal([...stored.values()].length, 6);
  assert.notEqual(revBackB.taskKey, revRes.taskKey);
  assert.equal([...stored.values()][5].catalog.provenance.originalCacheIdentity, revC.taskKey);
  const revBackBDup = await pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedAllPlan] }], revision: true, confirmed: true });
  assert.equal(revBackBDup.taskKey, revBackB.taskKey);
  assert.equal([...stored.values()].length, 6);

  const upgradedBackB = await pub.restoreScopedLiveCache(blankRevRoot, sourceId, (await readProductAnalysis(blankRevRoot)).analysis, async () => {});
  assert.equal(upgradedBackB?.warning, undefined);
  assert.equal(upgradedBackB?.plans?.[0]?.id, 'ai-plan-merged-1');

  const revD = await pub.publishScopedLiveCache(revStage, { sourceId, productIds: ['p-1'], results: [{ productId: 'p-1', plans: [mergedPlanD] }], revision: true, confirmed: true });
  assert.equal([...stored.values()].length, 7);
  assert.equal([...stored.values()][6].catalog.provenance.originalCacheIdentity, revBackB.taskKey);
  const upgradedD = await pub.restoreScopedLiveCache(blankRevRoot, sourceId, (await readProductAnalysis(blankRevRoot)).analysis, async () => {});
  assert.equal(upgradedD?.warning, undefined);
  assert.equal(upgradedD?.plans?.[0]?.id, 'ai-plan-merged-d');

  // Rollback back to anchor A when tip !== anchorRow succeeds cleanly
  const revBackA = await pub.publishScopedLiveCache(root, { sourceId, productIds: ['p-1', 'p-2'], results: [{ productId: 'p-1', plans: [planA] }, { productId: 'p-2', plans: [planB, planC] }], revision: true, confirmed: true });
  assert.equal(revBackA.published, true);
  assert.equal([...stored.values()].length, 8);
  assert.equal([...stored.values()][7].catalog.provenance.originalCacheIdentity, revD.taskKey);
  const upgradedBackA = await pub.restoreScopedLiveCache(blankRevRoot, sourceId, (await readProductAnalysis(blankRevRoot)).analysis, async () => {});
  assert.equal(upgradedBackA?.warning, undefined);
  assert.equal(upgradedBackA?.coverage?.plans, 3);
  assert.equal((await readProductAnalysis(blankRevRoot)).analysis.products.length, 2);
});

test('0.2.97 permanent fixes: window merge, advisory notes, host shout unblocking, reference promotion and zero-plan audit', () => {
  // Bug 1: mergeCompleteSpeechDuplicate keeps confirmed when price/subject kind match even if evidence arrays differ
  const prevCand = {
    id: 'w1', text: '素维品牌的，99一直卖99，今天清货59。',
    details: {
      review: ['仅依据 ASR；画面、声音和句级边界待核实'],
      composition: {
        contract: 'complete-speech-v1', status: 'confirmed',
        roles: ['hook', 'price'], conditions: {}, requires: [], excludes: [],
        subject: { kind: 'self', evidence: [0] },
        price: { kind: 'current', evidence: [0] },
      },
    },
  };
  const nextSameKind = {
    id: 'w2', text: prevCand.text,
    details: {
      review: ['仅依据 ASR；画面、声音和句级边界待核实'],
      composition: {
        contract: 'complete-speech-v1', status: 'confirmed',
        roles: ['hook', 'price'], conditions: {}, requires: [], excludes: [],
        subject: { kind: 'self', evidence: [0, 1] },
        price: { kind: 'current', evidence: [0, 2] },
      },
    },
  };
  mergeCompleteSpeechDuplicate(prevCand, nextSameKind);
  assert.equal(prevCand.details.composition.status, 'confirmed');
  assert.deepEqual(prevCand.details.composition.price.evidence, [0, 2]);
  assert.deepEqual(prevCand.details.composition.subject.evidence, [0, 1]);

  const conflictRight = structuredClone(nextSameKind);
  conflictRight.details.composition.price.kind = 'reference';
  mergeCompleteSpeechDuplicate(prevCand, conflictRight);
  assert.equal(prevCand.details.composition.status, 'pending');

  // Bug 2: blocking vs advisory review notes & isRescuableAdvisoryPendingPrice
  assert.equal(isBlockingReviewNote('仅依据 ASR；画面、声音和句级边界待核实'), false);
  assert.equal(isBlockingReviewNote('‘1000个人’指库存还是名额不明，‘上链接’为现场操作指令'), false);
  assert.equal(isBlockingReviewNote('‘一个’的具体规格与后文‘六双19.9’的数量关系不明确'), false);
  assert.equal(isBlockingReviewNote('同一话术在分窗结果中的商品归属不一致'), true);
  assert.equal(isBlockingReviewNote('cue29中‘固定杯，无’疑似ASR漏词，影响完整语义确认。'), true);

  assert.equal(isRescuableAdvisoryPendingPrice(
    { text: '素维品牌的，99一直卖99，从来没破过价，包括双十一都是99，今天清货59。', details: { review: ['仅依据 ASR；画面、声音和句级边界待核实', '同一话术在分窗结果中的成交价归属不一致'] } },
    { status: 'pending', speakerRole: 'host', roles: ['hook', 'price'], requires: [], conditions: {}, subject: { kind: 'self' }, price: { kind: 'current', evidence: [0] } },
    null,
  ), true);
  assert.equal(isRescuableAdvisoryPendingPrice(
    { text: '一个都要卖39，我们只收你19块9。', details: { review: ['‘一个’的具体规格与后文‘六双19.9’的数量关系不明确'] } },
    { status: 'pending', speakerRole: 'host', roles: ['price', 'hook'], requires: [], conditions: {}, subject: { kind: 'self' }, price: { kind: 'current', evidence: [0] } },
    null,
  ), true);
  assert.equal(isRescuableAdvisoryPendingPrice(
    { text: '今天清货59', details: { review: ['这句话说的是哪个商品尚不明确'] } },
    { status: 'pending', speakerRole: 'host', roles: ['price'], requires: [], conditions: {}, subject: { kind: 'unknown' }, price: { kind: 'current', evidence: [0] } },
    null,
  ), false);

  // Bug 3: hasNumericPriceDigit & high-energy host shout unblocking vs assistant/visual reject
  assert.equal(hasNumericPriceDigit('五十九。'), true);
  assert.equal(hasNumericPriceDigit('五十八上。五十八。'), true);
  assert.equal(hasNumericPriceDigit('一块。一块。'), true);
  assert.equal(hasNumericPriceDigit('一块儿买'), false);
  for (const shout of ['六双！十九块九。', '五十九。', '一块。一块。', '五十八上。五十八。', '上链接拼手速来，准备三！二！一号链接。']) {
    assert.equal(isHostHighEnergyClaim(
      { text: shout },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, subject: { kind: 'self' } },
      null,
    ), true, `expected host shout rescue for: ${shout}`);
    assert.equal(isHostHighEnergyClaim(
      { text: shout },
      { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, subject: { kind: 'self' } },
      { visualReject: true, vlmLabel: 'non_host_or_offscreen' },
    ), false);
  }
  assert.equal(isHostHighEnergyClaim(
    { text: '改好了吗先不上' },
    { speakerRole: 'offscreen_assistant', roles: ['price'], requires: [], conditions: {}, subject: { kind: 'self' } },
    null,
  ), false);
  const spk = classifyCandidateSpeaker([{ text: '五十九。', startMs: 0, endMs: 800, acousticMismatch: true }], null);
  assert.equal(spk, null);

  // Bug 4: canPromoteReferenceToCurrent unlocks explicit launch while blocking anchor/generic prices
  assert.equal(canPromoteReferenceToCurrent({ text: '五十八上。五十八。' }, { evidence: [20] }, [20, 21]), true);
  assert.equal(canPromoteReferenceToCurrent({ text: '你现在羊毛裤那种薄的都卖129了' }, { evidence: [5] }, [5, 5]), false);
  assert.equal(canPromoteReferenceToCurrent({ text: '一直的价格都是89块钱' }, { evidence: [3] }, [3, 3]), false);

  // Fix 5: findPricedZeroPlanProducts flags priced zero-plan items accurately
  const audited = findPricedZeroPlanProducts(
    {
      products: [
        { id: 'p-miss', name: '素维打底衫' },
        { id: 'p-ok', name: '荔枝裤' },
        { id: 'p-no-price', name: '驼绒裤（男款）' },
      ],
      intervals: [
        { id: 'i1', productId: 'p-miss' },
        { id: 'i2', productId: 'p-ok' },
        { id: 'i3', productId: 'p-no-price' },
      ],
      candidates: [],
    },
    {
      'p-miss': { status: 'priced', display: '¥59' },
      'p-ok': { status: 'priced', display: '¥79.9' },
      'p-no-price': { status: 'pending', display: '待核价' },
    },
    new Map([['p-miss', []], ['p-ok', [{ id: 'pl-1' }]], ['p-no-price', []]]),
  );
  assert.deepEqual(audited, [{ productId: 'p-miss', name: '素维打底衫', finalPrice: '¥59', currentPriceCandidateCount: 0 }]);

  // Fix 5 (0.2.97): SELF_CORRECTION_RE must not falsely treat enthusiastic "哎呀..." praise as a mouth-slip
  assert.equal(SELF_CORRECTION_RE.test('哎呀，好穿到没朋友，那个穿吧，改价39块九。'), false);
  assert.equal(SELF_CORRECTION_RE.test('哎呀，说错话了，发五条'), true);
  assert.equal(SELF_CORRECTION_RE.test('不对，重来，发五条'), true);
});

test('0.2.97 createStructurePlanInputReader upgrades legacy false-conflict local candidates without bypassing real edits', async t => {
  await mkdir(makeTempBase(), { recursive: true });
  const root = await mkdtemp(join(makeTempBase(), 'legacy-conflict-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  const source = { id: 's-1', assetPath: 'assets/live.mp4', durationMs: 24000, sourceFingerprint: 'fp-1' };
  const cues = [
    { startMs: 0, endMs: 4000, text: '这件素维打底衫真的巨软巨舒服。' },
    { startMs: 4200, endMs: 9000, text: '高支精梳棉亲肤透气不扎人。' },
    { startMs: 9200, endMs: 14000, text: '今天清货直接只要59块钱。' },
    { startMs: 14200, endMs: 19000, text: '库存不多抓紧在一号链接下单。' },
  ];
  const makeCand = (idx, text, tags, comp, review) => ({
    id: `c-${idx}`,
    sourceId: 's-1',
    productId: 'p-1',
    intervalId: 'i-1',
    startMs: cues[idx].startMs,
    endMs: cues[idx].endMs,
    text,
    cueRange: [idx, idx],
    tags,
    origin: 'ai-text',
    version: 1,
    runId: 'run-1',
    details: {
      subtypes: [],
      reason: '完整话术',
      evidence: ['ASR'],
      review,
      composition: comp,
    },
  });
  const c0Local = makeCand(0, cues[0].text, ['钩子', '卖点'], {
    contract: 'complete-speech-v1', status: 'pending', roles: ['hook', 'core'],
    subject: { kind: 'self', evidence: [0], contextEvidence: [3] },
    requires: [], conditions: {}, excludes: [],
  }, ['仅依据 ASR；画面、声音和句级边界待核实', '同一话术在分窗结果中的商品归属不一致']);
  const c0Orig = makeCand(0, cues[0].text, ['钩子', '卖点'], {
    contract: 'complete-speech-v1', status: 'confirmed', roles: ['hook', 'core'],
    subject: { kind: 'self', evidence: [0], contextEvidence: [1, 3] },
    requires: [], conditions: {}, excludes: [],
  }, ['仅依据 ASR；画面、声音和句级边界待核实']);

  const mkRest = (idx, tags, roles, extra = {}) => makeCand(idx, cues[idx].text, tags, {
    contract: 'complete-speech-v1', status: 'confirmed', roles,
    subject: { kind: 'self', evidence: [idx] }, requires: [], conditions: {}, excludes: [], ...extra,
  }, ['仅依据 ASR；画面、声音和句级边界待核实']);

  const localCandidates = [c0Local, mkRest(1, ['卖点'], ['core']), mkRest(2, ['价格机制'], ['price'], { price: { kind: 'current', evidence: [2] } }), mkRest(3, ['行动指令'], ['purchase'])];
  const upgradedCandidates = [c0Orig, ...localCandidates.slice(1)];

  await writeFile(join(root, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1,
    sources: [source],
    products: [{ id: 'p-1', name: '素维打底衫', sourceIds: ['s-1'] }],
    intervals: [{ id: 'i-1', sourceId: 's-1', productId: 'p-1', startMs: 0, endMs: 19000 }],
    candidates: localCandidates,
  }));

  const transcript = { sourceId: 's-1', cues, words: [] };
  const liveState = {
    sourceId: 's-1',
    analyses: {
      'i-1': {
        intervalId: 'i-1',
        status: 'complete',
        currentRunId: 'run-1',
        attemptId: 'run-1',
        transcriptHash: sharedHash({
          cues: cues.map(c => ({ startMs: c.startMs, endMs: c.endMs, text: c.text })),
          cueIndices: [0, 1, 2, 3],
        }),
        sourceFingerprint: 'fp-1',
      },
    },
    attempts: {
      'run-1': { id: 'run-1', status: 'complete', windows: [] },
    },
  };
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash('s-1')}.json`), JSON.stringify(liveState));

  const stubLive = {
    view: async () => ({ analysis: { status: 'complete', stale: false, currentRunId: 'run-1' } }),
    exportShared: async () => ({
      version: 1,
      schema: 'complete-speech-v1',
      candidates: upgradedCandidates.map(({ text: _t, startMs: _s, endMs: _e, ...rest }) => rest),
      issues: [],
    }),
  };

  // Update transcriptHash with real live-analysis helper by trying once or importing structureTranscriptHash
  const { structureTranscriptHash } = await import('./live-analysis.mjs');
  liveState.analyses['i-1'].transcriptHash = structureTranscriptHash(transcript);
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash('s-1')}.json`), JSON.stringify(liveState));

  const readInput = createStructurePlanInputReader({ readTranscript: async () => transcript, liveAnalysis: stubLive });
  const input = await readInput(root, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
  assert.equal(input.visibility, 'local');
  const upgradedC0 = input.engineInput.candidates.find(c => c.cueRange[0] === 0);
  assert.equal(upgradedC0.details.composition.status, 'confirmed');
  assert.deepEqual(upgradedC0.details.review, ['仅依据 ASR；画面、声音和句级边界待核实']);

  // Real manual tag edit MUST still be blocked with PRIVATE_CANDIDATES
  localCandidates[0].tags = ['痛点'];
  await writeFile(join(root, '.film', 'product-analysis.json'), JSON.stringify({
    version: 1,
    sources: [source],
    products: [{ id: 'p-1', name: '素维打底衫', sourceIds: ['s-1'] }],
    intervals: [{ id: 'i-1', sourceId: 's-1', productId: 'p-1', startMs: 0, endMs: 19000 }],
    candidates: localCandidates,
  }));
  const edited = await readInput(root, { sourceId: 's-1', productId: 'p-1', intervalId: 'i-1' });
  assert.equal(edited.visibility, 'private');
  assert.ok(edited.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));
});
