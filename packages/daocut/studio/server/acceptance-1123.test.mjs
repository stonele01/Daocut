// Isolated Milestone 3 acceptance suite covering 6 opening states, overview counters, and all 7 "11.23" scenarios.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { startStudio } from './server.mjs';
import { createProject } from './projects.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { combineDiscoveryWindows } from './product-discovery.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { createLiveAnalysis } from './live-analysis.mjs';
import { createProductDiscovery } from './product-discovery-route.mjs';
import { createProductWorkflow } from './product-workflow.mjs';
import { createStructurePlanInputReader } from './structure-plans.mjs';
import { createWholeLivePipeline } from './whole-live-pipeline.mjs';
import { writePrefs } from './prefs.mjs';
import { AI_STRUCTURE_VERSION } from './ai-structure.mjs';
import { confirmProductTranscript } from './product-transcription.mjs';

let scratch, oldEnv;
const cueToUnitId = (body, idx) => {
  if (body?.units) return body.units.find(u => Array.isArray(u.cueRange) && u.cueRange[0] === idx)?.id;
  let curCue = null;
  for (const line of String(body?.timeline ?? '').split('\n')) {
    const cm = /^(\d+)\|/u.exec(line);
    if (cm) { curCue = Number(cm[1]); continue; }
    const um = /^\s*<([^\s>]+)/u.exec(line);
    if (um && curCue === idx) return um[1];
  }
  return undefined;
};
const probe = async () => ({ duration: 120 });
const modelIdentity = { provider: 'deepseek', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' };

beforeEach(async () => {
  const base = resolve('.tmp/acceptance-1123');
  await mkdir(base, { recursive: true });
  scratch = await mkdtemp(join(base, 'case-'));
  oldEnv = Object.fromEntries(
    ['DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_EXPORTS', 'DAOCUT_TRASH_DIR', 'DAOCUT_SHARED_HOME', 'DAOCUT_NO_UPDATE_CHECK', 'TEMP', 'TMP']
      .map(k => [k, process.env[k]]),
  );
  Object.assign(process.env, {
    DAOCUT_HOME: join(scratch, 'home'),
    DAOCUT_STUDIO_HOME: join(scratch, 'studio-home'),
    DAOCUT_LIBRARY: join(scratch, 'projects'),
    DAOCUT_EXPORTS: join(scratch, 'exports'),
    DAOCUT_TRASH_DIR: join(scratch, 'trash'),
    DAOCUT_SHARED_HOME: join(scratch, 'shared-home'),
    DAOCUT_NO_UPDATE_CHECK: '1',
    TEMP: join(scratch, 'tmp'),
    TMP: join(scratch, 'tmp'),
  });
  await Promise.all(['home', 'studio-home', 'projects', 'exports', 'trash', 'shared-home', 'tmp'].map(d => mkdir(join(scratch, d), { recursive: true })));
});

afterEach(async () => {
  for (const [k, v] of Object.entries(oldEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  assert.ok(resolve(scratch).startsWith(resolve('.tmp/acceptance-1123') + sep));
  await rm(scratch, { recursive: true, force: true });
});

function msToVtt(ms) {
  const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
  const f = String(ms % 1000).padStart(3, '0');
  return `${h}:${m}:${s}.${f}`;
}

test('6 opening statuses include original quote/time/reason, prioritize unsubmitted refill, and auto-reuse saved pending receipt', async () => {
  await writePrefs({ providers: { model: { apiKey: 'sk-test', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' } } });
  const projPath = join(scratch, 'projects', 'six-states');
  const project = await createProject(projPath, { name: '六状态测试' });
  await mkdir(join(projPath, 'assets'), { recursive: true });
  await writeFile(join(projPath, 'assets/live.mp4'), 'synthetic-video');
  const cues = [
    { text: '开头一原话一', startMs: 0, endMs: 5000 },
    { text: '开头二模型空返回', startMs: 5000, endMs: 10000 },
    { text: '开头三被规则拒绝', startMs: 10000, endMs: 15000 },
    { text: '开头四尚未提交优先补发', startMs: 15000, endMs: 20000 },
    { text: '核心卖点先讲清产品来源与基础配料', startMs: 20000, endMs: 27000 },
    { text: '第二段完整展示细节与实测质感效果', startMs: 27000, endMs: 35000 },
    { text: '第三段日常使用体感反馈越看越喜欢', startMs: 35000, endMs: 42000 },
    { text: '现在下单享优惠立刻拍下', startMs: 42000, endMs: 50000 },
  ];
  await writeFile(join(projPath, 'assets/live.vtt'), `WEBVTT\n\n${cues.map((c, i) => `${i + 1}\n${msToVtt(c.startMs)} --> ${msToVtt(c.endMs)}\n${c.text}\n`).join('\n')}`);
  await writeProductAnalysis(projPath, {
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 120000 }],
    products: [{ id: 'p1', name: '豆浆', sourceIds: ['s1'] }],
    intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 50000, scopeStatus: 'confirmed' }],
    candidates: [],
    discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
  }, probe);

  const live = createLiveAnalysis({
    modelIdentity,
    probeSource: probe,
    readTranscript: async () => ({ cues, words: cues }),
    modelClient: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '开一', followup: '卖点' } },
        { firstCue: 1, lastCue: 1, tags: ['钩子'], subject: { kind: 'self', evidence: [1] }, opening: { group: '开二', followup: '卖点' } },
        { firstCue: 2, lastCue: 2, tags: ['钩子'], subject: { kind: 'self', evidence: [2] }, opening: { group: '开三', followup: '卖点' } },
        { firstCue: 3, lastCue: 3, tags: ['钩子'], subject: { kind: 'self', evidence: [3] }, opening: { group: '开四', followup: '卖点' } },
        { firstCue: 4, lastCue: 4, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [4] } },
        { firstCue: 5, lastCue: 5, tags: ['卖点'], subject: { kind: 'self', evidence: [5] } },
        { firstCue: 6, lastCue: 6, tags: ['卖点'], subject: { kind: 'self', evidence: [6] } },
        { firstCue: 7, lastCue: 7, tags: ['行动指令'], subject: { kind: 'self', evidence: [7] } },
      ],
      issues: [],
    }),
  });
  await live.startAnalysis(projPath, { sourceId: 's1', productId: 'p1', intervalId: 'i1' });
  await live.wait(projPath, 's1', 'p1', 'i1');
  const lv = await live.view(projPath, 's1', 'i1', 'p1');
  assert.equal(lv.analysis.status, 'complete', JSON.stringify(lv));

  const sentBatches = [];
  const plans = createAiStructurePlans({
    readInput: createStructurePlanInputReader({ liveAnalysis: live, readTranscript: async () => ({ cues, words: cues }) }),
    modelIdentity,
    modelClient: async req => {
      const parsed = JSON.parse(req.input);
      sentBatches.push(parsed.openingIds);
      const byCue = idx => cueToUnitId(parsed, idx);
      const oUsed = byCue(0);
      const oRej = byCue(2);
      const oUnsub = byCue(3);
      const uCore = byCue(4);
      const uCore2 = byCue(5);
      const uCore3 = byCue(6);
      const uBuy = byCue(7);
      if (oUnsub && parsed.openingIds.length === 1 && parsed.openingIds[0] === oUnsub) {
        return {
          schema: AI_STRUCTURE_VERSION,
          prices: [],
          plans: [[oUnsub, uCore, uCore2, uCore3, uBuy]],
        };
      }
      return {
        schema: AI_STRUCTURE_VERSION,
        prices: [],
        plans: [
          ...(oUsed ? [[oUsed, uCore, uCore2, uCore3, uBuy]] : []),
          ...(oRej ? [[oRej, uBuy]] : []), // rule_rejected: missing intro candidate (AI_REQUIRED_CONTENT), does not abort round
        ],
      };
    },
  });

  const req = { sourceId: 's1', productId: 'p1', intervalId: 'i1', rulesVersion: AI_STRUCTURE_VERSION };
  const s0 = await plans.status(projPath, req);
  assert.ok(s0.coverage, JSON.stringify(s0));
  assert.equal(s0.coverage.perOpening.length, 4);
  for (const entry of s0.coverage.perOpening) {
    assert.equal(entry.status, 'unsubmitted');
    assert.equal(entry.statusLabel, '尚未提交');
    assert.ok(entry.text && typeof entry.startMs === 'number' && typeof entry.endMs === 'number' && entry.reason);
  }

  // Simulate round 1 targeting first 3 openings only (leaving opening 4 unsubmitted),
  // plus round 2 failed & round 3 interrupted with saved response.
  const idleReq = await plans.status(projPath, req);
  await plans.generate(projPath, { ...req, confirmed: true, confirmationId: idleReq.confirmation.id });
  await plans.wait();

  const afterGen = await plans.status(projPath, req);
  const byText = Object.fromEntries(afterGen.coverage.perOpening.map(o => [o.text, o]));
  assert.equal(byText['开头一原话一'].status, 'used', JSON.stringify(afterGen.issues));
  assert.equal(byText['开头一原话一'].startMs, 0);
  assert.equal(byText['开头二模型空返回'].status, 'model_empty');
  assert.match(byText['开头二模型空返回'].reason, /未给出/);
  assert.equal(byText['开头三被规则拒绝'].status, 'rule_rejected');
  assert.match(byText['开头三被规则拒绝'].reason, /卖点|规则|重复|结构|不能/);

  // Inject an unsubmitted opening + a failed round opening + a submitted_pending opening into product-analysis + saved structure-plans
  const rawAnalysis = JSON.parse(await readFile(join(projPath, '.film/product-analysis.json'), 'utf8'));
  const usedCandidateIds = rawAnalysis.candidates.filter(c => c.tags.includes('钩子'));
  assert.equal(usedCandidateIds.length, 4);
  const oEmpty = byText['开头二模型空返回'];
  const oRej = byText['开头三被规则拒绝'];
  const oUnsub = byText['开头四尚未提交优先补发'];
  const spDir = join(projPath, '.film/ai-structure-plans');
  const spFile = join(spDir, (await readdir(spDir)).find(f => f.endsWith('.json')));
  const savedDoc = JSON.parse(await readFile(spFile, 'utf8'));
  const r0 = savedDoc.rounds[0];
  const r0Input = JSON.parse(r0.request.input);
  const byCueId = idx => cueToUnitId(r0Input, idx);
  const coreId = byCueId(4);
  const coreId2 = byCueId(5);
  const coreId3 = byCueId(6);
  const buyId = byCueId(7);
  const publicO2Id = byCueId(1);
  const publicO3Id = byCueId(2);
  const publicO4Id = byCueId(3);
  const toCanonicalOpening = aliasId => {
    const idx = (r0Input.openingIds ?? []).indexOf(aliasId);
    return idx >= 0 && Array.isArray(r0.openingIds) ? r0.openingIds[idx] : aliasId;
  };
  const canonO2Id = toCanonicalOpening(publicO2Id);
  const canonO3Id = toCanonicalOpening(publicO3Id);
  const canonO4Id = toCanonicalOpening(publicO4Id);
  const usedId = byText['开头一原话一'].openingId;
  // Convert oUnsub into genuinely unsubmitted by removing publicO4Id/canonO4Id/o4Id from every saved round + pass
  const o4Id = oUnsub.openingId;
  for (const r of savedDoc.rounds) {
    const parsedReq = JSON.parse(r.request.input);
    r.openingIds = (r.openingIds ?? []).filter(id => id !== canonO4Id && id !== publicO4Id && id !== o4Id);
    r.request = { ...r.request, input: JSON.stringify({ ...parsedReq, openingIds: (parsedReq.openingIds ?? []).filter(id => id !== publicO4Id && id !== canonO4Id && id !== o4Id) }) };
    if (r.result) {
      r.result.plans = (r.result.plans ?? []).filter(p => ![canonO4Id, publicO4Id, o4Id].includes(p.clips[0].candidateId));
      r.result.sequences = (r.result.sequences ?? []).filter(s => ![canonO4Id, publicO4Id, o4Id].includes(s[0]));
    }
  }
  savedDoc.pass.processedOpeningIds = savedDoc.pass.processedOpeningIds.filter(id => id !== canonO4Id && id !== publicO4Id && id !== o4Id);
  await writeFile(spFile, JSON.stringify(savedDoc, null, 2));

  // Verify now: used (`开头一`), model_empty (`开头二`), rule_rejected (`开头三`), unsubmitted (`开头四`)!
  const fourCheck = await plans.status(projPath, req);
  const fourByText = Object.fromEntries(fourCheck.coverage.perOpening.map(o => [o.text, o]));
  assert.equal(fourByText['开头一原话一'].status, 'used');
  assert.equal(fourByText['开头二模型空返回'].status, 'model_empty');
  assert.equal(fourByText['开头三被规则拒绝'].status, 'rule_rejected');
  assert.equal(fourByText['开头四尚未提交优先补发'].status, 'unsubmitted');

  // Test request_failed + submitted_pending + 0-cost auto-reuse on interrupted saved reply:
  savedDoc.rounds.push({
    status: 'failed',
    openingIds: [canonO2Id],
    error: '上游 504 超时',
    request: { ...r0.request, input: JSON.stringify({ ...r0Input, openingIds: [publicO2Id] }) },
  });
  savedDoc.rounds.push({
    status: 'running',
    submitted: true,
    openingIds: [canonO3Id],
    request: { ...r0.request, input: JSON.stringify({ ...r0Input, openingIds: [publicO3Id] }) },
    response: { schema: AI_STRUCTURE_VERSION, prices: [], plans: [[publicO3Id, coreId, coreId2, coreId3, buyId]] },
  });
  await writeFile(spFile, JSON.stringify(savedDoc, null, 2));

  const sixCheck = await plans.status(projPath, req);
  const sixByText = Object.fromEntries(sixCheck.coverage.perOpening.map(o => [o.text, o]));
  assert.equal(sixByText['开头一原话一'].status, 'used');
  assert.equal(sixByText['开头二模型空返回'].status, 'retry_pending');
  assert.match(sixByText['开头二模型空返回'].reason, /504/);
  assert.equal(sixByText['开头三被规则拒绝'].status, 'submitted_pending');
  assert.equal(sixByText['开头三被规则拒绝'].reason, '已保存模型返回，待恢复校验');
  assert.equal(sixByText['开头四尚未提交优先补发'].status, 'unsubmitted');

  // Recover the interrupted round at 0 extra model cost via fillMissingOpenings
  const callsBeforeRecover = sentBatches.length;
  const recovered = await plans.generate(projPath, { ...req, confirmed: true, confirmationId: 'recover', fillMissingOpenings: true, openingStatuses: ['unsubmitted'] });
  assert.equal(sentBatches.length, callsBeforeRecover, 'saved pending reply recovered with 0 extra model call');
  assert.equal(recovered.coverage.perOpening.find(o => o.text === '开头三被规则拒绝').status, 'used');

  // Prioritized refill targeting ONLY `unsubmitted` ('开头四')
  const refillReady = await plans.status(projPath, { ...req, fillMissingOpenings: true, openingStatuses: ['unsubmitted'] });
  assert.equal(refillReady.confirmation?.enabled, true);
  assert.deepEqual(refillReady.confirmation.openingStatuses, ['unsubmitted']);
  assert.equal(refillReady.confirmation.openingCount, 1);

  await plans.generate(projPath, { ...req, confirmed: true, confirmationId: refillReady.confirmation.id, fillMissingOpenings: true, openingStatuses: ['unsubmitted'] });
  await plans.wait();
  assert.deepEqual(sentBatches.at(-1), [publicO4Id], 'prioritized refill only sent the unsubmitted opening');
  const endCheck = await plans.status(projPath, req);
  assert.equal(endCheck.coverage.perOpening.find(o => o.text === '开头四尚未提交优先补发').status, 'used');
  void usedId;
});

test('11.23 all 7 acceptance rows end-to-end + overview counters + manual export tracking', async () => {
  let coatComposeCalls = 0;
  const studio = await startStudio({
    port: 0,
    openBrowser() {},
    authorizeTask: async () => {},
    liveAnalysis: {
      modelIdentity,
      modelClient: async req => {
        const parsed = JSON.parse(req.input);
        if (req.system?.includes('live') || parsed.intervalId && !parsed.openingIds) {
          if (parsed.intervalId === 'i-soy-1') {
            return {
              schema: 'complete-speech-v1',
              candidates: [
                { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '豆浆开', followup: '卖点' } },
                { firstCue: 1, lastCue: 1, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [1] } },
                { firstCue: 2, lastCue: 2, tags: ['卖点'], subject: { kind: 'self', evidence: [2] } },
                { firstCue: 3, lastCue: 3, tags: ['卖点'], subject: { kind: 'self', evidence: [3] } },
              ],
              issues: [],
            };
          }
          if (parsed.intervalId === 'i-soy-2') {
            return {
              schema: 'complete-speech-v1',
              candidates: [
                { firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } },
                { firstCue: 1, lastCue: 1, tags: ['行动指令'], subject: { kind: 'self', evidence: [1] } },
              ],
              issues: [],
            };
          }
          if (parsed.intervalId === 'i-jujube') {
            return {
              schema: 'complete-speech-v1',
              candidates: [
                { firstCue: 0, lastCue: 0, tags: ['钩子', '价格机制'], subject: { kind: 'self', evidence: [0] }, opening: { group: '枣开', followup: '卖点' }, price: { kind: 'current', evidence: [0] } },
                { firstCue: 1, lastCue: 1, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [1] } },
                { firstCue: 2, lastCue: 2, tags: ['行动指令'], subject: { kind: 'self', evidence: [2] } },
              ],
              issues: [],
            };
          }
          return {
            schema: 'complete-speech-v1',
            candidates: [
              { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '外套开', followup: '卖点' } },
              { firstCue: 1, lastCue: 2, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [1] } },
              { firstCue: 2, lastCue: 3, tags: ['行动指令'], subject: { kind: 'self', evidence: [3] } },
            ],
            issues: [],
          };
        }
        const byCue = idx => cueToUnitId(parsed, idx);
        if (byCue(0)) {
          return {
            schema: AI_STRUCTURE_VERSION,
            prices: [],
            plans: [[byCue(0), byCue(1), byCue(2), byCue(3), byCue(4), byCue(5)]],
          };
        }
        if (byCue(6)) {
          const hookId = byCue(6);
          return {
            schema: AI_STRUCTURE_VERSION,
            prices: [{ id: hookId, kind: 'current', evidence: [6] }],
            plans: [[hookId, byCue(7), byCue(8)]],
          };
        }
        coatComposeCalls += 1;
        return {
          schema: AI_STRUCTURE_VERSION,
          prices: [],
          plans: [[byCue(9), byCue(10), byCue(11)]],
        };
      },
    },
  });
  try {
    const api = async (path, method = 'GET', body) => {
      const res = await fetch(studio.origin + path, {
        method,
        headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const data = await res.json();
      assert.equal(res.status, 200, JSON.stringify(data));
      return data;
    };

    // Row 1 & Row 2: discovery cross-lecture merge + chitchat silence + condition clause
    const cues1123 = [
      { text: '这款黑豆浆口感非常香浓', startMs: 0, endMs: 5000 },
      { text: '防脱洗发水今天下单买一送一', startMs: 5000, endMs: 10000 },
      { text: '豆浆配料表只有黑豆20条装29.9', startMs: 10000, endMs: 18000 },
      { text: '顺便说个身体乳一瓶150毫升', startMs: 18000, endMs: 24000 },
      { text: '待会儿寄行李箱运费挺贵的哈哈哈', startMs: 24000, endMs: 30000 },
      { text: '豆浆返场今天刚才买到的', startMs: 30000, endMs: 36000 },
      { text: '我送你一袋豆浆正装', startMs: 36000, endMs: 42000 },
    ];
    const discovered = combineDiscoveryWindows({
      sourceId: 's1',
      runId: 'd-run',
      durationMs: 45000,
      cues: cues1123,
      windows: [
        { index: 0, firstCue: 0, lastCue: 3, coreFirst: 0, coreLast: 3 },
        { index: 1, firstCue: 4, lastCue: 6, coreFirst: 4, coreLast: 6 },
      ],
      results: [
        {
          products: [
            { key: 'soy', name: '豆浆', variant: '', aliases: [], evidence: [0] },
            { key: 'shampoo', name: '洗发水', variant: '', aliases: [], evidence: [1] },
            { key: 'lotion', name: '身体乳', variant: '', aliases: [], evidence: [3] },
          ],
          ranges: [
            { key: 'soy', firstCue: 0, lastCue: 0, kind: 'lecture', scopeStatus: 'confirmed', reason: '豆浆开场', evidence: [0] },
            { key: 'shampoo', firstCue: 1, lastCue: 1, kind: 'lecture', scopeStatus: 'confirmed', reason: '洗发水', evidence: [1] },
            { key: 'soy', firstCue: 2, lastCue: 2, kind: 'lecture', scopeStatus: 'confirmed', reason: '豆浆卖点', evidence: [2] },
            { key: 'lotion', firstCue: 3, lastCue: 3, kind: 'lecture', scopeStatus: 'confirmed', reason: '身体乳', evidence: [3] },
          ],
          issues: [],
        },
        {
          products: [{ key: 'soy2', name: '豆浆（返场）', variant: '', aliases: [], evidence: [5, 6] }],
          ranges: [
            { key: null, firstCue: 4, lastCue: 4, kind: 'transition', reason: '寄行李箱运费闲聊', evidence: [4] },
            { key: 'soy2', firstCue: 5, lastCue: 6, kind: 'lecture', scopeStatus: 'confirmed', reason: '豆浆返场', evidence: [5, 6] },
          ],
          issues: [],
        },
      ],
    });
    const soyProd = discovered.products.find(p => p.name === '豆浆');
    assert.ok(soyProd);
    assert.equal(discovered.intervals.filter(i => i.productId === soyProd.id).length, 3);
    assert.equal(discovered.unassigned.length, 0);
    assert.equal(discovered.chitchat.length, 1);

    // Seed real project on disk matching startStudio's default transcript + liveAnalysis reader
    await writePrefs({ providers: { model: { apiKey: 'sk-test', model: 'deepseek-chat', endpoint: 'https://api.deepseek.com/responses' } } });
    const projPath = join(scratch, 'projects', '1123-live');
    await mkdir(join(projPath, 'assets'), { recursive: true });
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=96x160:rate=5:duration=100',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=100',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y',
      join(projPath, 'assets/live1123.mp4'),
    ], { windowsHide: true });

    const allCues = [
      // 豆浆 (intervals i-soy-1, i-soy-2)
      { text: '豆浆黑豆香气扑鼻', startMs: 0, endMs: 5000 },
      { text: '豆浆纯黑豆研磨配料干净', startMs: 5000, endMs: 12000 },
      { text: '喝着非常顺滑饱腹感特别强', startMs: 12000, endMs: 19000 },
      { text: '每天早上喝一杯营养满格', startMs: 19000, endMs: 25000 },
      { text: '今天刚才买到的', startMs: 30000, endMs: 34000 },
      { text: '我送你一袋豆浆正装', startMs: 34000, endMs: 39000 },
      // 枣 (two-tier + ~20s short)
      { text: '新疆大红枣一袋只要15.9元想多囤选三袋组合只要39.9元', startMs: 40000, endMs: 48000 },
      { text: '每一颗红枣都是树上自然风干肉厚核小清甜不腻老人孩子都爱吃', startMs: 48000, endMs: 56000 },
      { text: '拍一袋或者三袋组合装都包邮到家', startMs: 56000, endMs: 60000 },
      // 皮毛一体外套 (partial overlap on shared middle cue 72-76s: core=[68..76s], buy=[72..80s])
      { text: '这件皮毛一体外套版型超显瘦', startMs: 60000, endMs: 68000 },
      { text: '防风保暖而且不显臃肿', startMs: 68000, endMs: 72000 },
      { text: '冬季出门穿它一件就够了特别暖和', startMs: 72000, endMs: 76000 },
      { text: '今天下单立减一百直接拍', startMs: 76000, endMs: 80000 },
    ];
    await writeFile(join(projPath, 'assets/live1123.vtt'), `WEBVTT\n\n${allCues.map((c, idx) => `${idx + 1}\n${msToVtt(c.startMs)} --> ${msToVtt(c.endMs)}\n${c.text}\n`).join('\n')}`);
    const created = await api('/api/projects', 'POST', { path: projPath, name: '11.23整场验收' });
    const projectId = created.project.id;

    await confirmProductTranscript(projPath, { id: 's1', assetPath: 'assets/live1123.mp4', durationMs: 100000 }, { durationMs: 100000, sourceConfirmed: true });

    await writeProductAnalysis(projPath, {
      version: 1,
      sources: [{ id: 's1', assetPath: 'assets/live1123.mp4', durationMs: 100000 }],
      products: [
        { id: 'p-soy', name: '豆浆', sourceIds: ['s1'] },
        { id: 'p-jujube', name: '红枣', sourceIds: ['s1'] },
        { id: 'p-coat', name: '皮毛一体外套', sourceIds: ['s1'] },
      ],
      intervals: [
        { id: 'i-soy-1', sourceId: 's1', productId: 'p-soy', startMs: 0, endMs: 26000, scopeStatus: 'confirmed' },
        { id: 'i-soy-2', sourceId: 's1', productId: 'p-soy', startMs: 30000, endMs: 39500, scopeStatus: 'confirmed' },
        { id: 'i-jujube', sourceId: 's1', productId: 'p-jujube', startMs: 40000, endMs: 60000, scopeStatus: 'confirmed' },
        { id: 'i-coat', sourceId: 's1', productId: 'p-coat', startMs: 60000, endMs: 96500, scopeStatus: 'confirmed' },
      ],
      candidates: [],
      discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
    });

    // Run liveAnalysis with the same modelIdentity so startStudio recognizes the analyses seamlessly
    const diskLive = createLiveAnalysis({
      modelIdentity,
      modelClient: async req => {
        const parsed = JSON.parse(req.input);
        if (parsed.intervalId === 'i-soy-1') {
          return {
            schema: 'complete-speech-v1',
            candidates: [
              { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '豆浆开', followup: '卖点' } },
              { firstCue: 1, lastCue: 1, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [1] } },
              { firstCue: 2, lastCue: 2, tags: ['卖点'], subject: { kind: 'self', evidence: [2] } },
              { firstCue: 3, lastCue: 3, tags: ['卖点'], subject: { kind: 'self', evidence: [3] } },
            ],
            issues: [],
          };
        }
        if (parsed.intervalId === 'i-soy-2') {
          return {
            schema: 'complete-speech-v1',
            candidates: [
              { firstCue: 0, lastCue: 0, tags: ['卖点'], subject: { kind: 'self', evidence: [0] } },
              { firstCue: 1, lastCue: 1, tags: ['行动指令'], subject: { kind: 'self', evidence: [1] } },
            ],
            issues: [],
          };
        }
        if (parsed.intervalId === 'i-jujube') {
          return {
            schema: 'complete-speech-v1',
            candidates: [
              { firstCue: 0, lastCue: 0, tags: ['钩子', '价格机制'], subject: { kind: 'self', evidence: [0] }, opening: { group: '枣开', followup: '卖点' }, price: { kind: 'current', evidence: [0] } },
              { firstCue: 1, lastCue: 1, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [1] } },
              { firstCue: 2, lastCue: 2, tags: ['行动指令'], subject: { kind: 'self', evidence: [2] } },
            ],
            issues: [],
          };
        }
        return {
          schema: 'complete-speech-v1',
          candidates: [
            { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '外套开', followup: '卖点' } },
            { firstCue: 1, lastCue: 2, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [1] } },
            { firstCue: 2, lastCue: 3, tags: ['行动指令'], subject: { kind: 'self', evidence: [3] } },
          ],
          issues: [],
        };
      },
    });
    for (const [productId, intervalId] of [['p-soy', 'i-soy-1'], ['p-soy', 'i-soy-2'], ['p-jujube', 'i-jujube'], ['p-coat', 'i-coat']]) {
      await diskLive.startAnalysis(projPath, { sourceId: 's1', productId, intervalId });
      await diskLive.wait(projPath, 's1', productId, intervalId);
    }

    // Overview before composing: 3 products without first plan, 3 unused openings, exportStarted=false
    const ovBefore = await api(`/api/projects/${projectId}/overview-summary`);
    assert.equal(ovBefore.productsTotal, 3);
    assert.equal(ovBefore.productsWithoutFirstPlan, 3);
    if (ovBefore.unusedCandidateOpenings !== 3) {
      const dbg = await api(`/api/projects/${projectId}/structure-plans?sourceId=s1&productId=p-jujube&intervalId=i-jujube`);
      assert.equal(ovBefore.unusedCandidateOpenings, 3, JSON.stringify({ ovBefore, dbg }));
    }
    assert.equal(ovBefore.exportStarted, false);
    assert.equal(ovBefore.unfinishedExportFiles, 0);

    const listFast = await api('/api/projects');
    const listedFast = listFast.projects.find(p => p.id === projectId);
    assert.ok(listedFast, 'default GET /api/projects returns project quickly');
    assert.equal(listedFast.overview, undefined, 'default GET /api/projects skips expensive overview scan');

    const listBefore = await api('/api/projects?includeOverview=1');
    const listed = listBefore.projects.find(p => p.id === projectId);
    assert.equal(listed.overview.productsWithoutFirstPlan, 3);
    assert.equal(listed.overview.unusedCandidateOpenings, 3);

    // Compose via startStudio HTTP routes so structure-exports sees the exact studio state
    const waitStructure = async query => {
      for (let i = 0; i < 40; i += 1) {
        const st = await api(`/api/projects/${projectId}/structure-plans?${query}`);
        if (st.status !== 'running') return st;
        await new Promise(r => setTimeout(r, 40));
      }
      throw new Error(`Timed out waiting structure plans: ${query}`);
    };

    const soyQuery = 'sourceId=s1&productId=p-soy&intervalId=__all__&includeAllIntervals=true';
    const soyIdle = await api(`/api/projects/${projectId}/structure-plans?${soyQuery}`);
    await api(`/api/projects/${projectId}/structure-plans/generate`, 'POST', { sourceId: 's1', productId: 'p-soy', intervalId: '__all__', includeAllIntervals: true, confirmed: true, confirmationId: soyIdle.confirmation.id });
    const soyDone = await waitStructure(soyQuery);
    assert.equal(soyDone.plans.length, 1);
    assert.ok(soyDone.plans[0].clips.some(c => c.text.includes('今天刚才买到的')));

    const jQuery = 'sourceId=s1&productId=p-jujube&intervalId=i-jujube';
    const jIdle = await api(`/api/projects/${projectId}/structure-plans?${jQuery}`);
    await api(`/api/projects/${projectId}/structure-plans/generate`, 'POST', { sourceId: 's1', productId: 'p-jujube', intervalId: 'i-jujube', confirmed: true, confirmationId: jIdle.confirmation.id });
    const jDone = await waitStructure(jQuery);
    assert.equal(jDone.plans.length, 1);
    assert.equal(jDone.plans[0].durationVariant, 'short', '20s cohesive sequence accepted as short variant');

    const coatQuery = 'sourceId=s1&productId=p-coat&intervalId=i-coat';
    const coatIdle = await api(`/api/projects/${projectId}/structure-plans?${coatQuery}`);
    await api(`/api/projects/${projectId}/structure-plans/generate`, 'POST', { sourceId: 's1', productId: 'p-coat', intervalId: 'i-coat', confirmed: true, confirmationId: coatIdle.confirmation.id });
    const coatDone = await waitStructure(coatQuery);
    assert.equal(coatDone.plans.length, 1, JSON.stringify(coatDone.issues));
    assert.equal(coatDone.plans[0].audioDeduped, true);
    assert.equal(coatDone.plans[0].clips[1].endMs, 76000);
    assert.equal(coatDone.plans[0].clips[2].startMs, 76000, 'partial boundary overlap trimmed without touching candidates');

    const ovAfterCompose = await api(`/api/projects/${projectId}/overview-summary`);
    assert.equal(ovAfterCompose.productsWithoutFirstPlan, 0);
    assert.equal(ovAfterCompose.unusedCandidateOpenings, 0);
    assert.equal(ovAfterCompose.exportStarted, false, 'whole-live completion must NOT start export');
    assert.equal(ovAfterCompose.unfinishedExportFiles, 0);

    // Row 6: interrupted WholeLivePipeline resume reuses completed products without re-calling coat
    await writeFile(join(projPath, '.film/whole-live-progress.json'), JSON.stringify({
      version: 1,
      id: 'interrupted-run',
      status: 'running',
      sources: { s1: { transcribe: 'complete', discover: 'complete' } },
      products: {
        'p-soy': { productId: 'p-soy', name: '豆浆', sourceId: 's1', intervalIds: ['i-soy-1', 'i-soy-2'], analyze: { status: 'complete', completedIntervals: ['i-soy-1', 'i-soy-2'], failedIntervals: {} }, compose: { status: 'complete', planCount: 1 } },
      },
    }));
    const pipeline = createWholeLivePipeline({
      productWorkflow: {
        status: async () => ({ transcription: { status: 'complete' }, discoveryReady: true }),
        plan: async () => ({ enabled: true }),
        execute: async () => {},
        wait: async () => {},
      },
      liveAnalysis: diskLive,
      discovery: { view: async () => ({ status: 'complete', stale: false }) },
      structurePlans: createAiStructurePlans({
        readInput: createStructurePlanInputReader({ liveAnalysis: diskLive }),
        modelIdentity,
        modelClient: async () => { coatComposeCalls += 1; throw new Error('Should reuse completed plans'); },
      }),
    });
    assert.equal((await pipeline.status(projPath)).status, 'interrupted');
    const coatBeforeResume = coatComposeCalls;
    await pipeline.start(projPath, { confirmed: true, mode: 'resume' });
    await pipeline.wait(projPath);
    assert.equal((await pipeline.status(projPath)).status, 'complete');
    assert.equal(coatComposeCalls, coatBeforeResume, 'completed plans reused on resume without re-calling model');

    // Row 7: manual structure batch export exposes unfinishedExportFiles > 0 -> 0 after done
    const batchRes = await api(`/api/projects/${projectId}/structure-exports`, 'POST', {
      requestId: 'batch_1123_export_1',
      sourceId: 's1',
      productId: 'p-jujube',
      intervalId: 'i-jujube',
      taskKey: jDone.taskKey,
      planIds: [jDone.plans[0].id],
      destination: 'folder',
      mode: 'separate',
    });
    assert.ok(batchRes.id ?? batchRes.batch?.id);
    const ovExporting = await api(`/api/projects/${projectId}/overview-summary`);
    assert.equal(ovExporting.exportStarted, true);
    // Poll batch until done; verify unfinishedExportFiles drops to 0
    for (let i = 0; i < 40; i += 1) {
      const list = await api(`/api/projects/${projectId}/structure-exports`);
      if (list.batches[0].items.every(it => it.status === 'done')) break;
      await new Promise(r => setTimeout(r, 150));
    }
    const ovExportDone = await api(`/api/projects/${projectId}/overview-summary`);
    assert.equal(ovExportDone.exportStarted, true);
    assert.equal(ovExportDone.unfinishedExportFiles, 0);
  } finally {
    await studio.close();
  }
});
