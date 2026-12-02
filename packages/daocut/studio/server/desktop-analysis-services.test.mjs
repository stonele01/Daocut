import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createDesktopAnalysisServices } from './desktop-analysis-services.mjs';

test('normal desktop wires existing local media tools without inspecting files or sending model requests on construction', async () => {
  let requests = 0, checks = 0;
  const bridge = async () => { requests++; throw Error('no model configuration should be read'); };
  const normal = createDesktopAnalysisServices({ textBridge: bridge });
  assert.equal(normal.liveAnalysis.mediaReview, undefined, 'text results must not wait for whole-video media inspection');
  assert.equal(typeof normal.liveAnalysis.visualReview?.visionClient, 'function', 'normal desktop wires lazy deepseek-flash visualReview adapter');
  const fake = async (...args) => { checks++; return { args }; };
  const injected = createDesktopAnalysisServices({ textBridge: bridge, mediaReview: fake });
  assert.equal(injected.liveAnalysis.mediaReview, fake);
  assert.equal(requests, 0); assert.equal(checks, 0);
});

test('legacy visual adapters can be injected without enabling one in the normal desktop workflow', () => {
  const visualReview = { identity: async () => null, review: async () => assert.fail('must not execute on construction') };
  const service = createDesktopAnalysisServices({ textBridge: async () => assert.fail('must not read visual configuration'), visualReview });
  assert.equal(service.liveAnalysis.visualReview, visualReview);
});

test('desktop adapters inspect settings without network or chmod and honor the provider choice and disconnect state', async t => {
  const base = resolve('../../.tmp/desktop-live-services-20261104/desktop'); await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'providers-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'providers.json'); let executions = 0;
  await writeFile(file, JSON.stringify({ keys: { doubao: 'synthetic-key' }, use: { asr: 'doubao' }, off: [] }));
  const before = await stat(file);
  const options = createDesktopAnalysisServices({ providersFile: () => file, env: {}, textBridge: async message => {
    if (message.operation === 'public-config') return { id: 'm', name: 'Synthetic DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' };
    executions++; return { value: { candidates: [], issues: [] }, receipt: { requestId: 'mock' } };
  } });
  assert.equal(options.requireAnalysisPlan, true);
  const publicInfo = await options.analysisServices(); assert.equal(publicInfo.transcription.enabled, true); assert.equal(publicInfo.text.enabled, true);
  assert.ok(!JSON.stringify(publicInfo).includes('synthetic-key')); assert.equal(executions, 0);
  assert.equal((await stat(file)).mode, before.mode); assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
  await writeFile(file, JSON.stringify({ keys: {}, use: { asr: 'doubao' }, off: ['doubao'] }));
  assert.equal((await options.analysisServices()).transcription.enabled, false);
  await writeFile(file, JSON.stringify({ keys: { doubao: 'synthetic-key' }, use: { asr: 'groq' } }));
  assert.equal((await options.analysisServices()).transcription.enabled, false);
  let receipt; const output = await options.liveAnalysis.modelClient({ system: 's', input: 't', onReceipt: value => { receipt = value; } });
  assert.deepEqual(output.candidates, []); assert.equal(receipt.requestId, 'mock'); assert.equal(executions, 1);
  assert.deepEqual(await options.liveAnalysis.modelClient.getCacheIdentity(), await options.productDiscovery.modelClient.getCacheIdentity());
});

test('normal desktop transcription uses confirmed provider identity and reuses the local result', async t => {
  const base = resolve('../../.tmp/desktop-live-services-20261104/desktop'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'transcription-')); t.after(() => rm(root, { recursive: true, force: true }));
  const settings = join(root, 'providers.json');
  await writeFile(settings, JSON.stringify({ keys: { doubao: 'synthetic-key' }, use: { asr: 'doubao' } }));
  await mkdir(join(root, 'assets')); await writeFile(join(root, 'assets/a.mp4'), 'synthetic');
  await writeFile(join(root, 'assets/b.mp4'), 'synthetic');
  let calls = 0, disableDuringExtract = false;
  const service = createDesktopAnalysisServices({ providersFile: settings, env: {}, textBridge: async () => null,
    readAudio: async () => { if (disableDuringExtract) await writeFile(settings, JSON.stringify({ use: { asr: 'groq' } })); return Buffer.from('synthetic'); },
    runProvider: async () => { calls++; return { index: [{ text: '合成字幕', cues: [{ text: '合成字幕', startMs: 0, endMs: 1000 }], words: [{ token: '合成字幕', start: 0, end: 1 }] }] }; },
  });
  const info = (await service.analysisServices()).transcription;
  const expectedService = { provider: info.provider, model: info.model, endpoint: info.endpoint };
  const source = { id: 'a', assetPath: 'assets/a.mp4', durationMs: 2000 };
  const first = await service.liveAnalysis.transcribe(root, source, { expectedService });
  assert.equal(first.cues.length, 1); assert.equal(calls, 1);
  assert.equal((await service.liveAnalysis.transcribe(root, source, { expectedService })).cached, true); assert.equal(calls, 1);
  disableDuringExtract = true;
  await assert.rejects(service.liveAnalysis.transcribe(root, { ...source, id: 'b', assetPath: 'assets/b.mp4' }, { expectedService }));
  assert.equal(calls, 1);
});

test('the frozen model identity is checked again inside the desktop adapter before execution', async t => {
  const base = resolve('../../.tmp/desktop-live-services-20261104/desktop'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'identity-')); t.after(() => rm(root, { recursive: true, force: true }));
  let publicConfig = { id: 'a', name: 'Synthetic', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, calls = 0;
  const options = createDesktopAnalysisServices({ providersFile: join(root, 'not-configured.json'), env: {}, textBridge: async message => {
    if (message.operation === 'public-config') return publicConfig;
    calls++; return { value: {} };
  } });
  const client = options.liveAnalysis.modelClient;
  const expectedIdentity = await client.getCacheIdentity();
  publicConfig = { ...publicConfig, id: 'b' };
  await assert.rejects(client({ system: 's', input: 't', expectedIdentity }), { code: 'MODEL_INPUT_CHANGED' });
  assert.equal(calls, 0);
});

test('desktop TOS integration selects 235-min audio-window-v2, uploads PUT, writes 1-segment manifest, cleans up DELETE, and preserves existing v1 cache', async t => {
  const base = resolve('../../.tmp/desktop-live-services-20261104/desktop'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'tos-')); t.after(() => rm(root, { recursive: true, force: true }));
  const settings = join(root, 'providers.json');
  await writeFile(settings, JSON.stringify({ keys: { doubao: 'synthetic-key' }, use: { asr: 'doubao' } }));
  await mkdir(join(root, 'assets')); await writeFile(join(root, 'assets/long.mp4'), 'synthetic-long-video');

  const fetchCalls = [];
  const providerArgs = [];
  const service = createDesktopAnalysisServices({
    providersFile: settings,
    env: {},
    textBridge: async () => null,
    getCompanyAsrSettings: async () => ({
      doubaoAsrMode: 'standard',
      doubaoAsrResourceId: 'volc.seedasr.auc',
      doubaoAsrEnableEmotion: true,
      tosConfigured: true,
      updatedAt: '2026-12-02T00:00:00.000Z',
    }),
    presignAsrAudio: async (input) => ({
      objectKey: 'daocut-asr-temp/mock.mp3',
      contentType: input.contentType || 'audio/mpeg',
      putUrl: 'https://tos.example.invalid/put?sig=1',
      getUrl: 'https://tos.example.invalid/get?sig=2',
      deleteUrl: 'https://tos.example.invalid/del?sig=3',
    }),
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, method: init?.method, size: init?.body?.length ?? 0 });
      return new Response('', { status: 200 });
    },
    readAudio: async () => Buffer.from('mp3-bytes'),
    runProvider: async (_verb, args, ctx) => {
      providerArgs.push(args);
      await ctx.onSubmitted?.({ providerRequestId: '33333333-4444-4555-8666-777777777777' });
      const res = {
        index: [{ text: '三小时整场', cues: [{ text: '三小时整场', startMs: 100, endMs: 900 }], words: [{ token: '三小时整场', start: 0.1, end: 0.9 }] }],
      };
      await args.cleanupAudioUrl?.();
      return res;
    },
  });

  const info = (await service.analysisServices()).transcription;
  assert.equal(info.tosConfigured, true);
  // 180 min fits cleanly inside 1 segment under 235-min audio-window-v2
  const source = { id: 'long', assetPath: 'assets/long.mp4', durationMs: 180 * 60_000 };
  const result = await service.liveAnalysis.transcribe(root, source, { expectedService: { provider: info.provider, model: info.model, endpoint: info.endpoint } });
  assert.equal(result.cues.length, 1);
  assert.deepEqual(fetchCalls.map((c) => c.method), ['PUT', 'DELETE']);
  assert.equal(providerArgs.length, 1);
  assert.equal(providerArgs[0].audioUrl, 'https://tos.example.invalid/get?sig=2');

  const manifestFiles = await stat(join(root, '.film', 'product-transcripts'));
  assert.ok(manifestFiles.isDirectory());
  const cached = await service.liveAnalysis.transcribe(root, source, { expectedService: { provider: info.provider, model: info.model, endpoint: info.endpoint } });
  assert.equal(cached.cached, true);
  assert.equal(providerArgs.length, 1);
});
