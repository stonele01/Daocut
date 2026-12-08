import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeTextStructure, COMPLETE_SPEECH_SCHEMA, healMainLectureSubjectAttribution, TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_VERSION } from './text-structure.mjs';
import { analyzeSpeakers, hasExplicitPriceSignal, hasNumericPriceDigit, isHostConfirmedSpeech, isRescuableEmotionOpeningHook, isVerifiedPhysicalCut } from './speech-granularity.mjs';
import { createStructurePlanInputReader } from './structure-plans.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { createLiveAnalysis } from './live-analysis.mjs';
import { updateProductAnalysis } from './product-analysis.mjs';
import { resolveProductFinalPrice, computeProjectFinalPrices, findPricedZeroPlanProducts } from './product-final-price.mjs';
import { createAiPricedRequest, EDITOR_GRADE_VERSION, flexibleInput, isEligibleNoPriceSeedingLecture } from './ai-structure-priced.mjs';
import { inspectAiCuratedInput } from './ai-structure-curated.mjs';
import { extractUnorderedBodyIds } from './structure-composition.mjs';
import { combineDiscoveryWindows } from './product-discovery.mjs';

const TMP_BASE = join(process.env.TEMP || process.env.TMP || tmpdir(), 'daocut-02104-tests');

async function makeProject(t, { sourceId = 's1', productId = 'p1', intervalId = 'iv1', productName = '肯豆裤', cues, words = [], candidates = [] }) {
  await mkdir(TMP_BASE, { recursive: true });
  const root = await mkdtemp(join(TMP_BASE, 'proj-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'), { recursive: true });
  await mkdir(join(root, '.film', 'product-transcripts'), { recursive: true });
  const mediaPath = 'assets/live.mp4';
  const mediaAbs = join(root, mediaPath);
  await writeFile(mediaAbs, 'fake-mp4-data');
  const durationMs = cues.at(-1).endMs + 5000;
  const source = { id: sourceId, assetPath: mediaPath, durationMs };
  const probeSource = async () => ({ duration: durationMs / 1000 });
  await updateProductAnalysis(root, () => ({
    version: 1,
    sources: [source],
    products: [{ id: productId, name: productName, sourceIds: [sourceId] }],
    intervals: [{ id: intervalId, sourceId, productId, startMs: cues[0].startMs, endMs: cues.at(-1).endMs, scopeStatus: 'confirmed' }],
    scopes: [],
    candidates,
  }), probeSource);
  const txHash = sharedHash(mediaPath);
  await writeFile(join(root, '.film', 'product-transcripts', `${txHash}.json`), JSON.stringify({
    version: 1,
    sourceId,
    assetPath: mediaPath,
    durationMs,
    cues,
    words,
    segments: cues,
  }));
  return { root, source, durationMs, probeSource };
}

test('P0-1: PRIVATE_CANDIDATES deterministic heal replay allows untouched 0.2.100-103 data, blocks manual edits, and emits ALL_INTERVALS_PARTIAL_SKIPPED', async (t) => {
  const cues = [
    { startMs: 0, endMs: 2000, text: '这条肯豆裤显瘦又百搭', speaker: '1' },
    { startMs: 2100, endMs: 4100, text: '肯豆裤面料特别厚实', speaker: '1' },
    { startMs: 4200, endMs: 6200, text: '今天肯豆裤只要二二九', speaker: '1' },
    { startMs: 6300, endMs: 8300, text: '想买便宜的牛仔裤别处也有，我随便就能找到', speaker: '1' },
    { startMs: 8400, endMs: 10400, text: '肯豆裤今日二二九上车', speaker: '1' },
  ];
  const { root, source, probeSource } = await makeProject(t, { cues });
  const rawModel = {
    schema: COMPLETE_SPEECH_SCHEMA,
    candidates: [
      { firstCue: 0, lastCue: 0, tags: ['钩子', '卖点'], subject: { kind: 'self', evidence: [0] }, opening: { group: '版型', followup: '卖点与报价' } },
      { firstCue: 1, lastCue: 1, tags: ['卖点'], subject: { kind: 'self', evidence: [1] } },
      { firstCue: 2, lastCue: 2, tags: ['价格机制'], subject: { kind: 'self', evidence: [2] }, price: { kind: 'current', evidence: [2] } },
      { firstCue: 3, lastCue: 3, tags: ['卖点'], subject: { kind: 'other', evidence: [3] } },
      { firstCue: 4, lastCue: 4, tags: ['价格机制', '行动指令'], subject: { kind: 'self', evidence: [4] }, price: { kind: 'current', evidence: [4] } },
    ],
    issues: [],
  };
  const analyzed = await analyzeTextStructure({
    sourceId: source.id,
    productId: 'p1',
    intervalId: 'iv1',
    cues,
    rangeStartMs: 0,
    rangeEndMs: 10400,
    client: async () => rawModel,
  });
  // Simulate legacy 0.2.100-103 write-time heal in product-analysis.json while shared snapshot holds unhealed raw export
  const healedLocal = structuredClone(analyzed.candidates);
  healMainLectureSubjectAttribution(healedLocal, { productName: '肯豆裤', cues, scopeStatus: 'confirmed' });
  assert.equal(healedLocal[3].details.composition.subject.kind, 'self');
  assert.equal(analyzed.candidates[3].details.composition.subject.kind, 'other');

  await updateProductAnalysis(root, (data) => ({ ...data, candidates: healedLocal }), probeSource);

  const payload = {
    schema: COMPLETE_SPEECH_SCHEMA,
    version: TEXT_STRUCTURE_VERSION,
    candidates: analyzed.candidates.map(c => ({ cueRange: c.cueRange, tags: c.tags, details: c.details })),
    issues: analyzed.issues,
  };
  const taskKey = sharedHash({ source: { id: source.id }, action: 'analysis', scope: { startMs: 0, endMs: 10400 } });
  const sourceIdentity = sharedHash({ source: { id: source.id } });
  const snapshot = {
    action: 'analysis',
    taskKey,
    sourceIdentity,
    scope: { startMs: 0, endMs: 10400 },
    dataHash: sharedHash({ cues, cueIndices: [0, 1, 2, 3, 4] }),
    payload,
  };
  const sha256 = sharedHash(snapshot);
  await mkdir(join(root, '.film', 'shared-analysis'), { recursive: true });
  await writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
    sourceId: source.id,
    status: 'complete',
    descriptor: { taskKey, sourceIdentity, localScope: { productId: 'p1', intervalId: 'iv1' } },
    snapshot,
    result: { sha256 },
  }));

  const liveAnalysis = createLiveAnalysis();
  const reader = createStructurePlanInputReader({
    liveAnalysis,
    readTranscript: async () => ({ status: 'complete', cues, words: [] }),
  });
  const readOk = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: 'iv1' });
  assert.equal(readOk.visibility, 'shared');
  assert.equal(readOk.engineInput.candidates.length, 5);

  // Manual edit (1 tag / 1 char / non-heal subject edit) MUST STILL fail with PRIVATE_CANDIDATES
  const tamperedTag = structuredClone(healedLocal);
  tamperedTag[0].tags = [...tamperedTag[0].tags, '痛点'];
  await updateProductAnalysis(root, (data) => ({ ...data, candidates: tamperedTag }), probeSource);
  const readTamperedTag = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: 'iv1' });
  assert.equal(readTamperedTag.visibility, 'private');
  assert.ok(readTamperedTag.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));

  // Future version snapshot MUST NOT enter legacy heal replay
  const futurePayload = { ...payload, version: 'text-structure-v3' };
  const futureTaskKey = sharedHash({ source: { id: source.id }, action: 'analysis', scope: { startMs: 0, endMs: 10400 } });
  const futureSnapshot = { ...snapshot, taskKey: futureTaskKey, payload: futurePayload };
  await updateProductAnalysis(root, (data) => ({ ...data, candidates: healedLocal.map(c => ({ ...c, version: 'text-structure-v3' })) }), probeSource);
  await writeFile(join(root, '.film', 'shared-analysis', `${futureTaskKey}.json`), JSON.stringify({
    sourceId: source.id,
    status: 'complete',
    descriptor: { taskKey: futureTaskKey, sourceIdentity, localScope: { productId: 'p1', intervalId: 'iv1' } },
    snapshot: futureSnapshot,
    result: { sha256: sharedHash(futureSnapshot) },
  }));
  const readFutureVer = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: 'iv1' });
  assert.equal(readFutureVer.visibility, 'private');
  assert.ok(readFutureVer.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));

  // Restore legacy v2 shared ledger, then simulate 0.2.104+ run (writeTimeHealApplied: false) + manual subject edit matching healer output -> MUST STILL block!
  await writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
    sourceId: source.id,
    status: 'complete',
    descriptor: { taskKey, sourceIdentity, localScope: { productId: 'p1', intervalId: 'iv1' } },
    snapshot,
    result: { sha256 },
  }));
  await mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  await writeFile(join(root, '.film', 'live-analysis', `${sharedHash(source.id)}.json`), JSON.stringify({
    version: 1,
    analyses: { iv1: { status: 'complete', writeTimeHealApplied: false } },
  }));
  await updateProductAnalysis(root, (data) => ({ ...data, candidates: healedLocal }), probeSource);
  const readModernManualEdit = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: 'iv1' });
  assert.equal(readModernManualEdit.visibility, 'private');
  assert.ok(readModernManualEdit.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));
  await rm(join(root, '.film', 'live-analysis'), { recursive: true, force: true });

  // Snapshot-level 0.2.104+ marker (writeTimeHealApplied: false) WITHOUT live-analysis journal MUST ALSO block manual subject edit!
  const modernSharedPayload = { ...payload, writeTimeHealApplied: false };
  const modernSharedSnapshot = { ...snapshot, payload: modernSharedPayload };
  await writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
    sourceId: source.id,
    status: 'complete',
    descriptor: { taskKey, sourceIdentity, localScope: { productId: 'p1', intervalId: 'iv1' } },
    snapshot: modernSharedSnapshot,
    result: { sha256: sharedHash(modernSharedSnapshot) },
  }));
  const readModernNoJournal = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: 'iv1' });
  assert.equal(readModernNoJournal.visibility, 'private');
  assert.ok(readModernNoJournal.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));

  // Snapshot with missing/null schema MUST NOT enter legacy heal replay (strict schema check)
  const { schema: _dropSchema, ...noSchemaPayload } = payload;
  const noSchemaSnapshot = { ...snapshot, payload: noSchemaPayload };
  await writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
    sourceId: source.id,
    status: 'complete',
    descriptor: { taskKey, sourceIdentity, localScope: { productId: 'p1', intervalId: 'iv1' } },
    snapshot: noSchemaSnapshot,
    result: { sha256: sharedHash(noSchemaSnapshot) },
  }));
  const readMissingSchema = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: 'iv1' });
  assert.equal(readMissingSchema.visibility, 'private');
  assert.ok(readMissingSchema.issues.some(i => i.code === 'PRIVATE_CANDIDATES'));

  // Restore original v2 shared ledger so subsequent __all__ check tests legacy shared + partial skip
  await writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
    sourceId: source.id,
    status: 'complete',
    descriptor: { taskKey, sourceIdentity, localScope: { productId: 'p1', intervalId: 'iv1' } },
    snapshot,
    result: { sha256 },
  }));

  // Restore healedLocal and test __all__ partial skip warning + read-time resolveProductFinalPrice projection
  const unhealedAll = structuredClone(analyzed.candidates);
  unhealedAll[4].details.composition.subject.kind = 'other';
  const fp = resolveProductFinalPrice({ productId: 'p1', productName: '肯豆裤', candidates: unhealedAll });
  assert.equal(fp.status, 'priced');
  assert.equal(fp.display, '¥229');

  await updateProductAnalysis(root, (data) => ({
    ...data,
    candidates: healedLocal,
    intervals: [
      ...data.intervals,
      { id: 'iv2', sourceId: source.id, productId: 'p1', startMs: 11000, endMs: 12000, scopeStatus: 'uncertain' },
    ],
  }), probeSource);
  const allRes = await reader(root, { sourceId: source.id, productId: 'p1', intervalId: '__all__', includeAllIntervals: true });
  assert.equal(allRes.visibility, 'local');
  assert.ok(allRes.issues.some(i => i.code === 'ALL_INTERVALS_PARTIAL_SKIPPED'));
  assert.equal(allRes.compositionEvidence.skippedIntervalDetails.length, 1);
  assert.equal(allRes.compositionEvidence.skippedIntervalDetails[0].intervalId, 'iv2');
});

test('P0-2: materialRotation uses full options.previous, offer/closing-purchase excluded from body overlap, greedy anchor fixed, tie-break prefers complete hook, and emotion opening hooks rescue', async () => {
  const cues = [
    { startMs: 0, endMs: 3000, text: '哇，我嘞个妈，显瘦不显瘦？', speaker: '2' },
    { startMs: 3100, endMs: 7100, text: '这个面料穿身上非常显瘦版型绝了', speaker: '1' },
    { startMs: 7200, endMs: 10200, text: '送一双运费险福利给你', speaker: '1' },
    { startMs: 10300, endMs: 13300, text: '今天直接二九九上车', speaker: '1' },
    { startMs: 13400, endMs: 16400, text: '穿三年不变形，直接一二三拼手速去拍', speaker: '1' },
    { startMs: 16500, endMs: 19500, text: '你以前穿的裤子根本就挑不起来。', speaker: '1' },
    { startMs: 19600, endMs: 24200, text: '这个鞋子最大的特点就是它很轻，鞋跟八公分非常舒服。', speaker: '1' },
  ];
  const makeCand = (id, idx, tags, roles, extra = {}) => ({
    id,
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    startMs: cues[idx].startMs,
    endMs: cues[idx].endMs,
    text: cues[idx].text,
    tags,
    cueRange: [idx, idx],
    details: {
      composition: {
        contract: COMPLETE_SPEECH_SCHEMA,
        status: 'confirmed',
        roles,
        subject: { kind: 'self', evidence: [idx] },
        requires: [],
        conditions: {},
        excludes: [],
        ...(roles.includes('core') ? { coreIds: [`c-${id}`], coreTier: 'primary' } : {}),
        ...extra,
      },
    },
  });
  const candidates = [
    makeCand('u0', 0, ['钩子', '卖点'], ['hook', 'core'], {
      status: 'pending',
      speaker: '2',
      speakerRole: 'offscreen_assistant',
      emotionHook: true,
      openingPolicy: 'curated-openings-v1',
      opening: { group: '显瘦效果', followup: '接版型与299报价' },
    }),
    makeCand('u1', 1, ['卖点'], ['core']),
    makeCand('u2', 2, ['福利机制'], ['offer']),
    makeCand('u3', 3, ['价格机制'], ['price'], { price: { kind: 'current', evidence: [3] } }),
    makeCand('u4', 4, ['卖点', '行动指令'], ['core', 'purchase']),
    makeCand('u5', 5, ['钩子', '卖点'], ['hook', 'core'], {
      openingPolicy: 'curated-openings-v1',
      opening: { group: '痛点对比', followup: '接舒适卖点' },
    }),
    makeCand('u6', 6, ['钩子', '卖点'], ['hook', 'core'], {
      openingPolicy: 'curated-openings-v1',
      opening: { group: '痛点对比', followup: '接舒适卖点' },
    }),
  ];
  // 1. 精品羽绒服 emotion hook rescue (and negative guards)
  assert.equal(isRescuableEmotionOpeningHook(candidates[0], candidates[0].details.composition), true);
  assert.equal(isHostConfirmedSpeech(candidates[0], candidates[0].details.composition), true);
  assert.equal(isHostConfirmedSpeech(candidates[0], candidates[0].details.composition, { vlmLabel: 'non_host_or_offscreen', visualReject: false }), false);
  assert.equal(isHostConfirmedSpeech({ ...candidates[0], text: '扣个1显瘦' }, candidates[0].details.composition), false);

  // 2. Same-group tie-break prefers complete 4.6s hook u6 over 3s fragment u5 starting with "你以前" (and even when both >=2s, closer to 4s / non-fragment)
  const shortFrag = { ...candidates[5], startMs: 16500, endMs: 18380 };
  const inputCurated = flexibleInput({
    source: { id: 's1', assetPath: 'assets/live.mp4' },
    context: { sourceId: 's1', productId: 'p1', intervalId: 'iv1' },
    engineInput: {
      sourceIdentity: 's-tie',
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 0, endMs: 25000 },
      cues,
      cueIndices: [0, 1, 2, 3, 4, 5, 6],
      candidates: [candidates[0], candidates[1], candidates[2], candidates[3], candidates[4], shortFrag, candidates[6]],
      editorGradeRules: true,
      wholeLiveRules: true,
    },
  }, EDITOR_GRADE_VERSION);
  const curated = inspectAiCuratedInput(inputCurated.engineInput);
  assert.ok(curated.openingIds.includes('u6'));
  assert.equal(curated.openingIds.includes('u5'), false);

  // 3. materialRotation populated even when options.previous has NO overlap with current target openingIds
  const req = createAiPricedRequest(inputCurated, {
    openingIds: ['u6'],
    previous: [['u0', 'u1', 'u2', 'u3', 'u4']],
  });
  const parsed = JSON.parse(req.input);
  assert.equal(parsed.previous, undefined);
  assert.ok(parsed.materialRotation);
  assert.equal(parsed.materialRotation.totalExistingPlans, 1);

  // 4. extractUnorderedBodyIds excludes pure offer (u2) and closing composite purchase+core (u4)
  const eligibleById = new Map(candidates.map(c => [c.id, { candidateId: c.id, review: c.details.composition }]));
  const bodyIds = extractUnorderedBodyIds(['u0', 'u1', 'u2', 'u3', 'u4'], { eligibleById });
  assert.deepEqual(bodyIds, ['u1']);

  // 5. isVerifiedPhysicalCut fixes greedy 4-char anchor jump on repeated phrases ("牛皮的，纯牛皮的。纯牛皮鞋。")
  const rawLine = { startMs: 1000, endMs: 5600, text: '哎，牛皮的，扣个1，纯牛皮的。纯牛皮鞋。' };
  const rawWords = [
    { text: '哎', startMs: 1000, endMs: 1200 },
    { text: '牛', startMs: 1300, endMs: 1550 },
    { text: '皮', startMs: 1550, endMs: 1800 },
    { text: '的', startMs: 1800, endMs: 2050 },
    { text: '扣', startMs: 2200, endMs: 2400 },
    { text: '个', startMs: 2400, endMs: 2600 },
    { text: '1', startMs: 2600, endMs: 2800 },
    { text: '纯', startMs: 3000, endMs: 3250 },
    { text: '牛', startMs: 3250, endMs: 3500 },
    { text: '皮', startMs: 3500, endMs: 3750 },
    { text: '的', startMs: 3750, endMs: 4000 },
    { text: '纯', startMs: 4100, endMs: 4450 },
    { text: '牛', startMs: 4450, endMs: 4800 },
    { text: '皮', startMs: 4800, endMs: 5200 },
    { text: '鞋', startMs: 5200, endMs: 5600 },
  ];
  const splitAnal = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: [rawLine],
    rangeStartMs: 1000,
    rangeEndMs: 5600,
    words: rawWords,
    prompt: TEXT_STRUCTURE_PROMPT,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(splitAnal.candidates.length, 2);
  for (const part of splitAnal.candidates) {
    assert.deepEqual(isVerifiedPhysicalCut(part, [rawLine], rawWords), { valid: true });
  }
  const pureSecond = splitAnal.candidates[1];
  assert.ok(pureSecond.text.includes('纯牛皮的'));
});

test('P0-3: short Chinese/mixed quotes (九十九上！/21块八/59，呃，/89) survive normalization and block noPriceSeeding fallback', async () => {
  assert.equal(hasNumericPriceDigit('九十九上！'), true);
  assert.equal(hasExplicitPriceSignal('九十九上！'), true);
  assert.equal(hasNumericPriceDigit('八十九，哇！'), true);
  assert.equal(hasExplicitPriceSignal('八十九，哇！'), true);
  assert.equal(hasNumericPriceDigit('二九九'), true);
  assert.equal(hasNumericPriceDigit('抖音七十九。'), true);
  assert.equal(hasNumericPriceDigit('21块八。'), true);
  assert.equal(hasNumericPriceDigit('95绒'), false);
  assert.equal(hasNumericPriceDigit('321'), false);
  assert.equal(hasNumericPriceDigit('三二一，上链接'), false);
  assert.equal(hasNumericPriceDigit('160斤'), false);

  // Micro-filler inside "59，呃，先做个福利哈。" must not split "59，" below 650ms
  const cues59 = [{ startMs: 0, endMs: 1800, text: '59，呃，先做个福利哈。', speaker: '1' }];
  const words59 = [
    { text: '59', startMs: 0, endMs: 560 },
    { text: '呃', startMs: 600, endMs: 720 },
    { text: '先', startMs: 760, endMs: 920 },
    { text: '做', startMs: 920, endMs: 1120 },
    { text: '个', startMs: 1120, endMs: 1280 },
    { text: '福', startMs: 1280, endMs: 1480 },
    { text: '利', startMs: 1480, endMs: 1680 },
    { text: '哈', startMs: 1680, endMs: 1800 },
  ];
  const res59 = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: cues59,
    rangeStartMs: 0,
    rangeEndMs: 1800,
    words: words59,
    prompt: TEXT_STRUCTURE_PROMPT,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [{ firstCue: 0, lastCue: 0, tags: ['价格机制'], subject: { kind: 'self', evidence: [0] }, price: { kind: 'current', evidence: [0] } }],
      issues: [],
    }),
  });
  assert.equal(res59.candidates.length, 1);
  assert.equal(res59.candidates[0].details.composition.price?.kind, 'current');
  assert.ok(res59.candidates[0].tags.includes('价格机制'));

  // price.evidence protected for colloquial Chinese/mixed quote ("21块八。")
  const cues218 = [
    { startMs: 0, endMs: 1600, text: '我这里便宜，22块9改价。', speaker: '1' },
    { startMs: 1640, endMs: 2400, text: '21块八。', speaker: '1' },
    { startMs: 2440, endMs: 3400, text: '21块八。', speaker: '1' },
    { startMs: 3500, endMs: 5000, text: '果肉特别饱满多汁', speaker: '1' },
  ];
  const stats = analyzeSpeakers(cues218);
  const res218 = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: cues218,
    rangeStartMs: 0,
    rangeEndMs: 5000,
    speakerStats: stats,
    prompt: TEXT_STRUCTURE_PROMPT,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [{ firstCue: 0, lastCue: 2, tags: ['价格机制', '钩子'], subject: { kind: 'self', evidence: [0] }, price: { kind: 'current', evidence: [0, 1] } }],
      issues: [],
    }),
  });
  assert.equal(res218.candidates.length, 1);
  assert.ok(res218.candidates[0].text.includes('21块八'));
  assert.equal(res218.candidates[0].details.composition.price?.kind, 'current');

  // Post-pass A anchor merge ("直接改价" + "八十九。") & Post-pass B <650ms current quote merge
  const cues89A = [
    { startMs: 0, endMs: 2000, text: '这条高克重毛呢裤直接改价', speaker: '1' },
    { startMs: 2400, endMs: 2980, text: '八十九。', speaker: '1' },
  ];
  const res89A = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: cues89A,
    rangeStartMs: 0,
    rangeEndMs: 2980,
    prompt: TEXT_STRUCTURE_PROMPT,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [
        { firstCue: 1, lastCue: 1, tags: ['价格机制'], subject: { kind: 'self', evidence: [1] }, price: { kind: 'current', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  assert.equal(res89A.candidates.length, 1);
  assert.ok(res89A.candidates[0].text.includes('直接改价'));
  assert.equal(res89A.candidates[0].details.composition.price?.kind, 'current');

  const cues89B = [
    { startMs: 0, endMs: 2000, text: '这条高克重毛呢裤特别保暖', speaker: '1' },
    { startMs: 2400, endMs: 2980, text: '八十九。', speaker: '1' },
  ];
  const res89B = await analyzeTextStructure({
    sourceId: 's1',
    productId: 'p1',
    intervalId: 'iv1',
    cues: cues89B,
    rangeStartMs: 0,
    rangeEndMs: 2980,
    prompt: TEXT_STRUCTURE_PROMPT,
    client: async () => ({
      schema: COMPLETE_SPEECH_SCHEMA,
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } },
        { firstCue: 1, lastCue: 1, tags: ['价格机制'], subject: { kind: 'self', evidence: [1] }, price: { kind: 'current', evidence: [1] } },
      ],
      issues: [],
    }),
  });
  assert.equal(res89B.candidates.length, 1);
  assert.equal(res89B.candidates[0].details.composition.price?.kind, 'current');
  assert.ok(res89B.candidates[0].tags.includes('价格机制'));
  assert.deepEqual(res89B.candidates[0].details.composition.price.evidence, [1]);

  // isEligibleNoPriceSeedingLecture rejects lectures containing unmarked "九十九上！"
  const eligible = isEligibleNoPriceSeedingLecture({
    editorGradeRules: true,
    scope: { startMs: 0, endMs: 120_000 },
    cues: [{ text: '九十九上！' }],
    candidates: [
      { id: 'c1', text: '商场品质不掉毛', tags: ['卖点'], details: { composition: { roles: ['core'], subject: { kind: 'self' } } } },
      { id: 'c2', text: '双面可用', tags: ['卖点'], details: { composition: { roles: ['core'], subject: { kind: 'self' } } } },
      { id: 'c3', text: '九十九上！', tags: ['卖点'], details: { composition: { roles: ['core'], subject: { kind: 'self' }, speakerRole: 'host' } } },
    ],
  }, new Map(), [{ candidateId: 'c1' }, { candidateId: 'c2' }]);
  assert.equal(eligible, false);
});

test('P0-4: 01 discovery merges 0-cue <=5s & continuesUncertainSeam & short transitions while blocking >30% deal-price splits', async () => {
  // 1. continuesUncertainSeam merges 加绒毛毛外套 (p23 + p23@8) while keeping 2 intervals
  const seamCues = [
    { startMs: 0, endMs: 2000, text: '这个加绒毛毛外套很厚' },
    { startMs: 2400, endMs: 4400, text: '黑色有点粘毛，我不主推黑，39块9' },
  ];
  const seamOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r1',
    durationMs: 6000,
    cues: seamCues,
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 1, coreFirst: 1, coreLast: 1 }],
    results: [
      { products: [{ key: 'p23', name: '加绒毛毛外套', variant: '', aliases: [], evidence: [0] }], ranges: [{ key: 'p23', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '讲厚度', evidence: [0] }], issues: [] },
      { products: [{ key: 'p23', name: '加绒毛毛外套', variant: '', aliases: [], evidence: [1] }], ranges: [{ key: 'p23', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'uncertain', reason: '延续上一窗p23', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(seamOut.products.length, 1);
  assert.equal(seamOut.intervals.length, 2);

  // 2. Short non-switching transition merges 专柜床盖 (p34 + p34@21)
  const bedCues = [
    { startMs: 0, endMs: 2000, text: '专柜带床边的床盖很板正' },
    { startMs: 3000, endMs: 8000, text: '看多少人扣的一来，有600了' },
    { startMs: 9000, endMs: 12000, text: '带床裙的99，紫绿粉三色' },
  ];
  const bedOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r2',
    durationMs: 15000,
    cues: bedCues,
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 2, coreFirst: 1, coreLast: 2 }],
    results: [
      { products: [{ key: 'p34', name: '专柜床盖（带床裙/床边）', variant: '竖条坑', aliases: [], evidence: [0] }], ranges: [{ key: 'p34', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '床盖', evidence: [0] }], issues: [] },
      {
        products: [{ key: 'p34', name: '专柜床盖（带床裙/床边）', variant: '婴儿绒', aliases: [], evidence: [2] }],
        ranges: [
          { key: null, firstCue: 1, lastCue: 1, kind: 'transition', scopeStatus: 'confirmed', reason: '计数与拿货衔接，未展开', evidence: [1] },
          { key: 'p34', firstCue: 2, lastCue: 2, kind: 'lecture', scopeStatus: 'confirmed', reason: '继续讲床盖', evidence: [2] },
        ],
        issues: [],
      },
    ],
  });
  assert.equal(bedOut.products.length, 1);
  assert.equal(bedOut.intervals.length, 1);

  // 3. 0-cue 2.8s gap merges 男士羽绒服, while 纸片人暖暖套装 (79 vs 199) MUST stay split
  const suitCues = [
    { startMs: 0, endMs: 2000, text: '这套暖暖套装灰米黑酒红抖音七十九。' },
    { startMs: 5580, endMs: 8000, text: '这套灰蓝弯刀裤套装直接改199上。' },
  ];
  const suitOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r3',
    durationMs: 10000,
    cues: suitCues,
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 1, coreFirst: 1, coreLast: 1 }],
    results: [
      { products: [{ key: 'p40', name: '纸片人暖暖套装', variant: '灰/米白/黑/酒红', aliases: [], evidence: [0] }], ranges: [{ key: 'p40', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '79套装', evidence: [0] }], issues: [] },
      { products: [{ key: 'p40', name: '纸片人暖暖套装', variant: '灰/蓝两色', aliases: [], evidence: [1] }], ranges: [{ key: 'p40', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '199套装', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(suitOut.products.length, 2);

  // 4. Unit-suffixed deal prices (79元 vs 199块) must trigger >30% split guard too
  const unitCues = [
    { startMs: 0, endMs: 2000, text: '这套灰米黑套装今天79元上。' },
    { startMs: 3000, endMs: 5500, text: '这套灰蓝弯刀裤套装直接改199块上。' },
  ];
  const unitOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r4',
    durationMs: 8000,
    cues: unitCues,
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 1, coreFirst: 1, coreLast: 1 }],
    results: [
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰米', aliases: [], evidence: [0] }], ranges: [{ key: 'p41', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '79元款', evidence: [0] }], issues: [] },
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰蓝', aliases: [], evidence: [1] }], ranges: [{ key: 'p41', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '199块款', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(unitOut.products.length, 2);

  // 4b. Chinese digit-by-digit spoken 3-digit quotes (七十九上 vs 一九九上) must also trigger >30% split guard
  const cnSpokenCues = [
    { startMs: 0, endMs: 2000, text: '这套灰米黑套装七十九上。' },
    { startMs: 3000, endMs: 5500, text: '这套灰蓝弯刀裤套装一九九上。' },
  ];
  const cnSpokenOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r4b',
    durationMs: 8000,
    cues: cnSpokenCues,
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 1, coreFirst: 1, coreLast: 1 }],
    results: [
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰米', aliases: [], evidence: [0] }], ranges: [{ key: 'p41', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '79款', evidence: [0] }], issues: [] },
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰蓝', aliases: [], evidence: [1] }], ranges: [{ key: 'p41', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '199款', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(cnSpokenOut.products.length, 2);

  // 4c. Bare 3-digit Chinese spoken quote without "上" (七十九上 vs 二二九) must also trigger >30% split guard
  const bareCnSpokenOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r4c',
    durationMs: 8000,
    cues: [
      { startMs: 0, endMs: 2000, text: '这套灰米黑套装七十九上。' },
      { startMs: 3000, endMs: 5500, text: '这套灰蓝弯刀裤套装二二九。' },
    ],
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 1, coreFirst: 1, coreLast: 1 }],
    results: [
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰米', aliases: [], evidence: [0] }], ranges: [{ key: 'p41', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '79款', evidence: [0] }], issues: [] },
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰蓝', aliases: [], evidence: [1] }], ranges: [{ key: 'p41', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '229款', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(bareCnSpokenOut.products.length, 2);

  // 4d. Standard Chinese hundreds with 零 ("直接改价一百零九" == 109, not 190) vs "一九九上" (199) splits into 2 products
  const zeroHundredOut = combineDiscoveryWindows({
    sourceId: 's1',
    runId: 'r4d',
    durationMs: 8000,
    cues: [
      { startMs: 0, endMs: 2000, text: '这套灰蓝弯刀裤套装一九九上。' },
      { startMs: 3000, endMs: 5500, text: '这套灰米黑套装直接改价一百零九。' },
    ],
    windows: [{ firstCue: 0, lastCue: 1, coreFirst: 0, coreLast: 0 }, { firstCue: 0, lastCue: 1, coreFirst: 1, coreLast: 1 }],
    results: [
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰蓝', aliases: [], evidence: [0] }], ranges: [{ key: 'p41', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '199款', evidence: [0] }], issues: [] },
      { products: [{ key: 'p41', name: '暖暖套装', variant: '灰米', aliases: [], evidence: [1] }], ranges: [{ key: 'p41', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '109款', evidence: [1] }], issues: [] },
    ],
  });
  assert.equal(zeroHundredOut.products.length, 2);

  // 5. Mixed confirmed + uncertain (including hidden/joined) intervals in product-final-price: uncertain candidates NEVER get healed
  const mixedAnalysis = {
    products: [{ id: 'p-mix', name: '肯豆裤', sourceIds: ['s1'] }],
    intervals: [
      { id: 'iv-c', sourceId: 's1', productId: 'p-mix', startMs: 0, endMs: 1000, scopeStatus: 'confirmed' },
      { id: 'iv-u-hidden', sourceId: 's1', productId: 'p-mix', startMs: 2000, endMs: 10000, scopeStatus: 'uncertain', sharedLayoutHidden: true },
      { id: 'iv-u-joined', sourceId: 's1', productId: 'p-mix', startMs: 11000, endMs: 13000, scopeStatus: 'uncertain', joinedScopeIds: ['iv-c', 'iv-u-hidden'], joinedGapConfirmed: true },
    ],
    candidates: [
      { id: 'mc1', sourceId: 's1', productId: 'p-mix', intervalId: 'iv-c', startMs: 0, endMs: 1000, text: '肯豆裤面料很好', tags: ['卖点'], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION, details: { composition: { subject: { kind: 'self', evidence: [0] } } } },
      { id: 'mu1', sourceId: 's1', productId: 'p-mix', intervalId: 'iv-u-hidden', startMs: 2000, endMs: 4000, text: '今天肯豆裤只要二二九', tags: ['价格机制'], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION, details: { composition: { subject: { kind: 'other', evidence: [1] }, price: { kind: 'current', evidence: [1] } } } },
      { id: 'mu2', sourceId: 's1', productId: 'p-mix', intervalId: 'iv-u-hidden', startMs: 4100, endMs: 6000, text: '肯豆裤今天二二九上车', tags: ['卖点'], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION, details: { composition: { subject: { kind: 'self', evidence: [2] } } } },
      { id: 'mu3', sourceId: 's1', productId: 'p-mix', intervalId: 'iv-u-hidden', startMs: 6100, endMs: 8000, text: '肯豆裤版型真好', tags: ['卖点'], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION, details: { composition: { subject: { kind: 'self', evidence: [3] } } } },
      { id: 'mu4', sourceId: 's1', productId: 'p-mix', intervalId: 'iv-u-hidden', startMs: 8100, endMs: 10000, text: '肯豆裤赶紧拍', tags: ['行动指令'], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION, details: { composition: { subject: { kind: 'self', evidence: [4] } } } },
      { id: 'mj1', sourceId: 's1', productId: 'p-mix', intervalId: 'iv-u-joined', startMs: 11000, endMs: 13000, text: '今天只要一九九', tags: ['价格机制'], origin: 'ai-text', version: TEXT_STRUCTURE_VERSION, details: { composition: { subject: { kind: 'other', evidence: [5] }, price: { kind: 'current', evidence: [5] } } } },
    ],
  };
  const mixedFp = await computeProjectFinalPrices(join(TMP_BASE, 'nonexistent-root'), mixedAnalysis);
  assert.equal(mixedFp['p-mix'].status, 'pending');
  const zeroFlagged = findPricedZeroPlanProducts(mixedAnalysis, mixedFp, new Map());
  assert.equal(zeroFlagged.length, 0);
});
