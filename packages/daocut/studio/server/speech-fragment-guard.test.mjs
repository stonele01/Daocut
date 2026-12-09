import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createLiveAnalysis } from './live-analysis.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { isVerifiedPhysicalCut, refineCandidateWithWords } from './speech-granularity.mjs';
import { PREVIOUS_V7_TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_PROMPT } from './text-structure.mjs';

const toWords = tokens => tokens.map(([text, startMs, endMs]) => ({ text, startMs, endMs }));

test('refineCandidateWithWords drops aborted self-repair stub while keeping verifiable surviving sibling', () => {
  const lines = [{ startMs: 3990730, endMs: 3993890, text: '裤子的外，呃，里面，这裤子的里面哈，对。' }];
  const words = toWords([
    ['裤', 3990730, 3990890], ['子', 3990890, 3990970], ['的', 3990970, 3991130], ['外', 3991170, 3991410],
    ['呃', 3991450, 3991730],
    ['里', 3991770, 3991930], ['面', 3991930, 3992090],
    ['这', 3992570, 3992650], ['裤', 3992770, 3992930], ['子', 3992930, 3993010],
    ['的', 3993010, 3993210], ['里', 3993210, 3993370], ['面', 3993370, 3993490],
    ['哈', 3993530, 3993690], ['对', 3993850, 3993890],
  ]);
  const refined = refineCandidateWithWords(lines, words);
  assert.deepEqual(refined.map(r => r.text), ['里面，这裤子的里面']);
  const cand = {
    startMs: refined[0].startMs,
    endMs: refined[0].endMs,
    text: refined[0].text,
    details: {
      granularity: {
        physicalCut: {
          mode: refined[0].mode,
          sourceStartMs: lines[0].startMs,
          sourceEndMs: lines[0].endMs,
          sourceText: lines[0].text,
          cutStartMs: refined[0].startMs,
          cutEndMs: refined[0].endMs,
          cutText: refined[0].text,
          strippedLeading: refined[0].strippedLeading,
          strippedTrailing: refined[0].strippedTrailing,
          strippedInternal: refined[0].strippedInternal,
        },
      },
    },
  };
  assert.deepEqual(isVerifiedPhysicalCut(cand, lines, words), { valid: true });
});

test('refineCandidateWithWords drops filler-interjection stub cluster before selling point', () => {
  const lines = [{ startMs: 9384810, endMs: 9393330, text: '啊，你可以，哎呀，就是，真滑溜，你看看，你看看，这个是我要给我妈妈买的，我就要回老家也能穿。' }];
  const words = toWords([
    ['啊', 9384810, 9384970],
    ['你', 9385170, 9385290], ['可', 9385290, 9385330], ['以', 9385330, 9385490],
    ['哎', 9385730, 9385850], ['呀', 9385850, 9385970],
    ['就', 9386170, 9386330], ['是', 9386330, 9386450],
    ['真', 9386730, 9386970], ['滑', 9387090, 9387250], ['溜', 9387370, 9387410],
    ['你', 9387530, 9387650], ['看', 9387650, 9387770], ['看', 9387810, 9387930],
    ['你', 9388730, 9388810], ['看', 9388850, 9388970], ['看', 9389010, 9389130],
    ['这', 9389530, 9389730], ['个', 9389730, 9389810], ['是', 9389810, 9390010],
    ['我', 9390010, 9390330], ['要', 9390330, 9390490], ['给', 9390490, 9390650],
    ['我', 9390650, 9390770], ['妈', 9390770, 9390890], ['妈', 9390970, 9391050],
    ['买', 9391050, 9391250], ['的', 9391250, 9391490],
    ['我', 9392090, 9392290], ['就', 9392330, 9392410], ['要', 9392410, 9392490],
    ['回', 9392530, 9392690], ['老', 9392690, 9392810], ['家', 9392810, 9392930],
    ['也', 9392930, 9393050], ['能', 9393050, 9393170], ['穿', 9393170, 9393330],
  ]);
  const refined = refineCandidateWithWords(lines, words);
  assert.equal(refined.some(r => r.text.includes('你可以')), false);
  assert.ok(refined.some(r => r.text.includes('真滑溜')));
  assert.ok(refined.some(r => r.text.includes('我就要回老家也能穿')));
});

test('refineCandidateWithWords preserves valid short selling-point, spec-patch, price, and action splits', () => {
  const cases = [
    {
      text: '今天破价59，就是，发两瓶。',
      words: toWords([
        ['今', 0, 150], ['天', 150, 300], ['破', 300, 450], ['价', 450, 600], ['5', 600, 750], ['9', 750, 900],
        ['就', 1000, 1150], ['是', 1150, 1300],
        ['发', 1500, 1700], ['两', 1700, 1900], ['瓶', 1900, 2100],
      ]),
      expectKeep: '发两瓶',
    },
    {
      text: '这个版型显瘦，就是，加羊毛的。',
      words: toWords([
        ['这', 0, 150], ['个', 150, 300], ['版', 300, 450], ['型', 450, 600], ['显', 600, 750], ['瘦', 750, 900],
        ['就', 1000, 1150], ['是', 1150, 1300],
        ['加', 1500, 1700], ['羊', 1700, 1900], ['毛', 1900, 2100], ['的', 2100, 2300],
      ]),
      expectKeep: '加羊毛的',
    },
    {
      text: '平时卖三百多，呃，男的清货价格99。',
      words: toWords([
        ['平', 0, 200], ['时', 200, 400], ['卖', 400, 600], ['三', 600, 800], ['百', 800, 1000], ['多', 1000, 1200],
        ['呃', 1300, 1500],
        ['男', 1700, 1850], ['的', 1850, 1950], ['清', 1950, 2050], ['货', 2050, 2150], ['价', 2150, 2250], ['格', 2250, 2350], ['9', 2350, 2450], ['9', 2450, 2550],
      ]),
      expectKeep: '男的清货价格99',
    },
    {
      text: '里面加了石墨烯，对，能穿到零下20度。',
      words: toWords([
        ['里', 0, 200], ['面', 200, 400], ['加', 400, 600], ['了', 600, 800], ['石', 800, 1000], ['墨', 1000, 1200], ['烯', 1200, 1400],
        ['对', 1500, 1700],
        ['能', 1900, 2050], ['穿', 2050, 2200], ['到', 2200, 2350], ['零', 2350, 2500], ['下', 2500, 2650], ['2', 2650, 2800], ['0', 2800, 2950], ['度', 2950, 3100],
      ]),
      expectKeep: '能穿到零下20度',
    },
    {
      text: '面料特别柔软，呃，看版型，啊，直接拍。',
      words: toWords([
        ['面', 0, 250], ['料', 250, 500], ['特', 500, 750], ['别', 750, 1000], ['柔', 1000, 1250], ['软', 1250, 1500],
        ['呃', 1600, 1800],
        ['看', 2000, 2200], ['版', 2200, 2400], ['型', 2400, 2600],
        ['啊', 2700, 2900],
        ['直', 3100, 3300], ['接', 3300, 3500], ['拍', 3500, 3700],
      ]),
      expectKeep: '看版型',
      alsoKeep: '直接拍',
    },
  ];
  for (const c of cases) {
    const startMs = c.words[0].startMs;
    const endMs = c.words.at(-1).endMs;
    const refined = refineCandidateWithWords([{ startMs, endMs, text: c.text }], c.words);
    assert.ok(refined.some(r => r.text.includes(c.expectKeep)), `expected ${c.expectKeep} in ${JSON.stringify(refined.map(r => r.text))}`);
    if (c.alsoKeep) {
      assert.ok(refined.some(r => r.text.includes(c.alsoKeep)), `expected ${c.alsoKeep} in ${JSON.stringify(refined.map(r => r.text))}`);
    }
  }
});

test('refineCandidateWithWords applies tail breath pad when a trailing aborted sibling group is dropped', () => {
  const lines = [{ startMs: 0, endMs: 4000, text: '里面加了高密度绵羊毛，呃，裤子的外。' }];
  const words = toWords([
    ['里', 0, 200], ['面', 200, 400], ['加', 400, 600], ['了', 600, 800], ['高', 800, 1000], ['密', 1000, 1200], ['度', 1200, 1400], ['绵', 1400, 1600], ['羊', 1600, 1800], ['毛', 1800, 2000],
    ['呃', 2300, 2500],
    ['裤', 2800, 2950], ['子', 2950, 3100], ['的', 3100, 3250], ['外', 3250, 3400],
  ]);
  const refined = refineCandidateWithWords(lines, words);
  assert.equal(refined.length, 1);
  assert.equal(refined[0].text, '里面加了高密度绵羊毛');
  assert.equal(refined[0].startMs, 0);
  assert.equal(refined[0].endMs, 2060);
});

test('preserves 0.2.100-0.2.107 Step 02 prompt cache compatibility via PREVIOUS_V7_*', async t => {
  assert.notEqual(PREVIOUS_V7_TEXT_STRUCTURE_PROMPT, TEXT_STRUCTURE_PROMPT);
  const base = resolve(import.meta.dirname, '../../../../.tmp/v7-compat-tests');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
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
    products: [{ id: 'prod-1', name: '羊毛保暖裤', sourceIds: ['src-1'] }],
    intervals: [{ id: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 0, endMs: 30000, scopeStatus: 'confirmed' }],
    candidates: [],
    discoveryApplied: [{ sourceId: 'src-1', runId: 'run-0' }],
  }, async () => ({ duration: 30 }));

  const modelIdentity = { provider: 'deepseek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/responses', maxOutputTokens: 65536, reasoningEffort: 'medium', outputFormat: 'json_object' };
  const transcript = {
    cues: [
      { startMs: 0, endMs: 12000, text: '高腰羊毛保暖裤非常厚实。' },
      { startMs: 12500, endMs: 25000, text: '今天清货价59块钱，赶紧去拍。' },
    ],
    words: [{ text: '高腰', startMs: 0, endMs: 500 }, { text: '今天', startMs: 12500, endMs: 13000 }],
  };
  const readTranscript = async () => ({ ...transcript, cached: true });
  const probeSource = async () => ({ duration: 30 });

  const legacyLive = createLiveAnalysis({
    structurePrompt: PREVIOUS_V7_TEXT_STRUCTURE_PROMPT,
    modelIdentity,
    readTranscript,
    probeSource,
    modelClient: async () => ({
      schema: 'complete-speech-v1',
      candidates: [
        { firstCue: 0, lastCue: 0, tags: ['钩子', '卖点'], subject: { kind: 'self', evidence: [0] }, opening: { group: '材质开场', followup: '讲价格' } },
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
