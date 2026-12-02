import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import doubao, {
  DOUBAO_FLASH_ENDPOINT,
  DOUBAO_FLASH_MODEL,
  DOUBAO_STANDARD_MODEL,
  doubaoResult,
  resolveDoubaoAsrConfig,
} from './doubao.mjs';
import { readSettings } from '../keys.mjs';
import { createDesktopAnalysisServices } from '../desktop-analysis-services.mjs';
import { restoreProductTranscriptCache } from '../product-transcription.mjs';
import { startStudio } from '../server.mjs';

const testRoot = resolve(import.meta.dirname, '../../../../.tmp/doubao-standard-tests');

test('resolveDoubaoAsrConfig defaults out-of-the-box to Doubao 2.0 Standard full enhanced mode and supports explicit flash fallback', () => {
  const unset = resolveDoubaoAsrConfig();
  assert.equal(unset.mode, 'standard');
  assert.equal(unset.resourceId, DOUBAO_STANDARD_MODEL);
  assert.equal(unset.model, 'volc.seedasr.auc');
  assert.equal(unset.enableEmotion, true);
  assert.equal(unset.showSpeechRate, true);
  assert.equal(unset.showVolume, true);
  assert.equal(unset.enableSpeakerInfo, true);
  assert.ok(unset.queryEndpoint);

  const standardDefault = resolveDoubaoAsrConfig({ doubaoMode: 'standard' });
  assert.equal(standardDefault.mode, 'standard');
  assert.equal(standardDefault.resourceId, DOUBAO_STANDARD_MODEL);
  assert.equal(standardDefault.model, 'volc.seedasr.auc');
  assert.equal(standardDefault.enableEmotion, true);
  assert.equal(standardDefault.enableSpeakerInfo, true);

  const switchedBack = resolveDoubaoAsrConfig({ mode: 'flash', resourceId: DOUBAO_STANDARD_MODEL });
  assert.equal(switchedBack.mode, 'flash');
  assert.equal(switchedBack.resourceId, DOUBAO_FLASH_MODEL);
  assert.equal(switchedBack.endpoint, DOUBAO_FLASH_ENDPOINT);
  assert.equal(switchedBack.queryEndpoint, null);
  assert.equal(switchedBack.enableSpeakerInfo, false);
});

test('doubao Standard 2.0 submits once, polls query with same UUID without X-Api-Sequence, preserves dynamic format, and accepts utterance fallback', async (t) => {
  const calls = [];
  let queryCount = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    calls.push({ url: req.url, headers: req.headers, body: JSON.parse(rawBody || '{}') });

    if (req.url === '/submit') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' });
      res.end('{}');
      return;
    }
    if (req.url === '/query') {
      queryCount++;
      if (queryCount === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000001' });
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' });
      res.end(JSON.stringify({
        audio_info: { duration: 4000 },
        result: {
          text: '标准版两秒试听效果很好',
          utterances: [{ text: '标准版两秒试听效果很好', start_time: 100, end_time: 1900, words: [] }],
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const archived = [];
  const wavHeader = Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt '), Buffer.alloc(16)]);
  const requestId = '11111111-2222-4333-8444-555555555555';
  const result = await doubao.run(
    'asr',
    {
      src: 'lecture.wav',
      requestId,
      asrConfig: {
        mode: 'standard',
        resourceId: DOUBAO_STANDARD_MODEL,
        submitEndpoint: `http://127.0.0.1:${port}/submit`,
        queryEndpoint: `http://127.0.0.1:${port}/query`,
      },
    },
    {
      key: 'synthetic-doubao-key',
      signal: new AbortController().signal,
      timeoutMs: 10_000,
      fastPollIntervalMs: 5,
      slowPollIntervalMs: 5,
      read: async () => wavHeader,
      onResponse: async (payload) => { archived.push(payload); },
    },
  );

  assert.equal(calls.length, 3, 'one submit + two query polls');
  const [submit, q1, q2] = calls;
  assert.equal(submit.url, '/submit');
  assert.equal(submit.headers['x-api-key'], 'synthetic-doubao-key');
  assert.equal(submit.headers['x-api-resource-id'], 'volc.seedasr.auc');
  assert.equal(submit.headers['x-api-request-id'], requestId);
  assert.equal(submit.headers['x-api-sequence'], '-1');
  assert.equal(submit.body.audio.format, 'wav');
  assert.equal(submit.body.audio.data, wavHeader.toString('base64'));
  assert.equal(submit.body.request.model_name, 'bigmodel');
  assert.equal(submit.body.request.show_utterances, true);

  for (const query of [q1, q2]) {
    assert.equal(query.url, '/query');
    assert.equal(query.headers['x-api-request-id'], requestId);
    assert.equal(query.headers['x-api-resource-id'], 'volc.seedasr.auc');
    assert.equal(query.headers['x-api-sequence'], undefined);
    assert.deepEqual(query.body, {});
  }

  assert.equal(result.receipt.mode, 'standard');
  assert.equal(result.receipt.format, 'wav');
  assert.equal(result.receipt.model, 'volc.seedasr.auc');
  assert.equal(result.index[0].cues.length, 1);
  assert.equal(result.index[0].words[0].token, '标准版两秒试听效果很好');
  assert.equal(archived.length, 1);
  assert.equal(archived[0].model, 'volc.seedasr.auc');

  assert.throws(() => doubaoResult({
    result: { text: 'abc', utterances: [{ text: 'abc', start_time: 0, end_time: 500, words: [] }] },
  }, '20000000'));
});

test('flash 429 and 45000292 raise DOUBAO_FLASH_QUOTA_EXHAUSTED with admin switch hint', async (t) => {
  const prevFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = prevFetch; });

  globalThis.fetch = async () => new Response('{}', {
    status: 429,
    headers: { 'content-type': 'application/json', 'X-Api-Status-Code': '45000292' },
  });

  await assert.rejects(
    doubao.run('asr', { src: 'clip.ogg', requestId: '11111111-2222-4333-8444-666666666666', asrConfig: { mode: 'flash' } }, {
      key: 'synthetic-key',
      signal: new AbortController().signal,
      read: async () => Buffer.from('OggS-fake-audio-bytes'),
    }),
    (err) => err.code === 'DOUBAO_FLASH_QUOTA_EXHAUSTED'
      && /HTTP 429/.test(err.message)
      && /标准版 2\.0/.test(err.message)
      && /volc\.seedasr\.auc/.test(err.message),
  );
});

test('PUT /api/providers/doubao/options saves ASR mode without clearing or altering saved doubao key', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'opts-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const oldHome = process.env.DAOCUT_STUDIO_HOME;
  process.env.DAOCUT_STUDIO_HOME = join(scratch, 'studio-home');
  t.after(() => { oldHome === undefined ? delete process.env.DAOCUT_STUDIO_HOME : process.env.DAOCUT_STUDIO_HOME = oldHome; });

  await mkdir(process.env.DAOCUT_STUDIO_HOME, { recursive: true });
  await writeFile(join(process.env.DAOCUT_STUDIO_HOME, 'providers.json'), JSON.stringify({
    keys: { doubao: 'existing-secret-key-kept' },
    use: { asr: 'doubao' },
  }));

  const studio = await startStudio({ port: 0, openBrowser() {} });
  t.after(() => studio.close());

  const put = await fetch(`${studio.origin}/api/providers/doubao/options`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-studio-key': studio.key },
    body: JSON.stringify({ doubaoMode: 'standard', doubaoResourceId: 'volc.seedasr.auc' }),
  });
  assert.equal(put.status, 200);
  const putJson = await put.json();
  assert.deepEqual(putJson.asrOptions, { doubaoMode: 'standard', doubaoResourceId: 'volc.seedasr.auc', doubaoEnableEmotion: true });

  const settings = await readSettings();
  assert.equal(settings.keys.doubao, 'existing-secret-key-kept');
  assert.equal(settings.use.asr, 'doubao');
  assert.deepEqual(settings.asrOptions, { doubaoMode: 'standard', doubaoResourceId: 'volc.seedasr.auc' });
});

test('desktop-analysis-services defaults fresh environment to Doubao 2.0 Standard and respects company override / explicit flash fallback', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'desktop-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const providersFile = join(scratch, 'providers.json');
  await writeFile(providersFile, JSON.stringify({
    keys: { doubao: 'synthetic-key' },
    use: { asr: 'doubao' },
  }));

  let modeFromCompany = { doubaoAsrMode: 'standard', doubaoAsrResourceId: '', doubaoAsrEnableEmotion: true, updatedAt: null };
  const services = createDesktopAnalysisServices({
    providersFile,
    env: {},
    textBridge: async () => null,
    getCompanyAsrSettings: async () => modeFromCompany,
  });
  const freshDefault = (await services.analysisServices()).transcription;
  assert.equal(freshDefault.enabled, true);
  assert.equal(freshDefault.mode, 'standard');
  assert.equal(freshDefault.model, 'volc.seedasr.auc');

  await writeFile(providersFile, JSON.stringify({
    keys: { doubao: 'synthetic-key' },
    use: { asr: 'doubao' },
    asrOptions: { doubaoMode: 'flash', doubaoResourceId: '' },
  }));

  modeFromCompany = { doubaoAsrMode: 'standard', doubaoAsrResourceId: 'volc.seedasr.auc', doubaoAsrEnableEmotion: true, updatedAt: '2026-11-24T00:00:00Z' };
  const stdStatus = (await services.analysisServices()).transcription;
  assert.equal(stdStatus.enabled, true);
  assert.equal(stdStatus.mode, 'standard');
  assert.equal(stdStatus.model, 'volc.seedasr.auc');

  modeFromCompany = null;
  const fallbackStatus = (await services.analysisServices()).transcription;
  assert.equal(fallbackStatus.enabled, true);
  assert.equal(fallbackStatus.mode, 'flash');
  assert.equal(fallbackStatus.model, DOUBAO_FLASH_MODEL);

  const fp = { size: 123, mtimeMs: 456, ctimeMs: 789, path: 'assets/live.mp4' };
  const reqId = '11111111-2222-4333-8444-777777777777';
  const restored = restoreProductTranscriptCache({
    version: 1,
    status: 'pending',
    segmented: false,
    sourceId: 's1',
    assetPath: 'assets/live.mp4',
    durationMs: 5000,
    fingerprint: fp,
    requestId: reqId,
    attempts: [{ requestId: reqId }],
  }, {
    provider: 'doubao',
    model: 'volc.seedasr.auc',
    requestId: reqId,
    httpStatus: 200,
    serviceStatus: '20000000',
    sourceId: 's1',
    assetPath: 'assets/live.mp4',
    sourceFingerprint: fp,
    body: {
      audio_info: { duration: 4500 },
      result: { text: '测试标准版恢复', utterances: [{ text: '测试标准版恢复', start_time: 0, end_time: 1200, words: [] }] },
    },
  });
  assert.equal(restored.status, 'complete');
  assert.equal(restored.cues.length, 1);
  assert.equal(restored.cues[0].text, '测试标准版恢复');
});

test('doubao Standard 2.0 falls back to Flash only on explicit 2.0 permission denial (403/45000010/45000030), never on 401/402/429', async (t) => {
  const hits = [];
  let submitStatus = 403;
  let apiCode = '45000010';
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    hits.push({ url: req.url, resourceId: req.headers['x-api-resource-id'], reqId: req.headers['x-api-request-id'], body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') });
    if (req.url === '/submit') {
      res.writeHead(submitStatus, { 'Content-Type': 'application/json', 'X-Api-Status-Code': apiCode, 'X-Api-Message': 'no 2.0 permission' }).end('{}');
      return;
    }
    if (req.url === '/flash') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' }).end(JSON.stringify({
        audio_info: { duration: 2500 },
        result: { text: '回退极速版成功', utterances: [{ text: '回退极速版成功', start_time: 0, end_time: 2000, words: [{ text: '回退极速版成功', start_time: 0, end_time: 2000 }] }] },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const archived = [];
  const outerId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const cfg = resolveDoubaoAsrConfig({
    submitEndpoint: `http://127.0.0.1:${port}/submit`,
    queryEndpoint: `http://127.0.0.1:${port}/query`,
    endpoint: `http://127.0.0.1:${port}/flash`,
  });
  const out = await doubao.run('asr', { src: 'clip.mp3', requestId: outerId, asrConfig: cfg }, {
    key: 'synthetic-key',
    signal: new AbortController().signal,
    read: async () => Buffer.from('ID3-test-audio'),
    onResponse: async (p) => archived.push(p),
  });
  assert.equal(hits.filter((h) => h.url === '/submit').length, 2, 'Level-1 strips optional flags then basic submit fails');
  assert.equal(hits.filter((h) => h.url === '/flash').length, 1, 'Level-2 falls back once to flash');
  assert.equal(hits.at(-1).resourceId, DOUBAO_FLASH_MODEL);
  assert.equal(out.receipt.mode, 'flash');
  assert.equal(out.receipt.requestId, outerId);
  assert.equal(out.receipt.degradedExtensions, true);
  assert.equal(out.receipt.degradedToFlash, true);
  assert.equal(archived[0].degradedToFlash, true);

  // Never degrades to Flash on 401/402/429
  for (const [code, xCode] of [[401, '45000001'], [402, '45000001'], [429, '45000292']]) {
    hits.length = 0;
    submitStatus = code;
    apiCode = xCode;
    await assert.rejects(
      doubao.run('asr', { src: 'clip.mp3', requestId: outerId, asrConfig: cfg }, {
        key: 'synthetic-key',
        signal: new AbortController().signal,
        read: async () => Buffer.from('ID3-test-audio'),
      }),
    );
    assert.equal(hits.filter((h) => h.url === '/flash').length, 0, `HTTP ${code} must never trigger flash fallback`);
  }
});

test('doubao Standard 2.0 supports TOS audio.url, redacts presign URLs, fires onSubmitted on 20000000, supports query-only resume, and cleans up only on terminal query', async (t) => {
  const hits = [];
  let submitStatus = 200;
  let submitCode = '20000000';
  let queryMode = 'complete';
  const signedGetUrl = 'https://bucket.tos-s3-cn-beijing.volces.com/daocut-asr-temp/test.mp3?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef';
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    hits.push({ url: req.url, requestId: req.headers['x-api-request-id'], body });
    if (req.url === '/submit') {
      res.writeHead(submitStatus, { 'Content-Type': 'application/json', 'X-Api-Status-Code': submitCode });
      res.end('{}');
      return;
    }
    if (req.url === '/query') {
      if (queryMode === 'pending-forever') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000001' });
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' });
      res.end(JSON.stringify({
        echoUrl: signedGetUrl,
        audio_info: { duration: 2000 },
        result: {
          text: 'URL 直传测试',
          utterances: [{ text: 'URL 直传测试', start_time: 0, end_time: 1000, words: [{ text: 'URL', start_time: 0, end_time: 400 }, { text: '直传测试', start_time: 400, end_time: 1000 }] }],
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const cfg = resolveDoubaoAsrConfig({
    submitEndpoint: `http://127.0.0.1:${port}/submit`,
    queryEndpoint: `http://127.0.0.1:${port}/query`,
    endpoint: `http://127.0.0.1:${port}/flash`,
  });

  // 1) Normal TOS audio.url run: submits URL, fires onSubmitted, redacts URL, cleans up on query finish
  const outerId = '11111111-2222-4333-8444-555555555555';
  const submittedEvents = [];
  const archived = [];
  let cleanupCount = 0;
  const res1 = await doubao.run('asr', {
    src: 'long.mp3',
    requestId: outerId,
    asrConfig: cfg,
    audioUrl: signedGetUrl,
    cleanupAudioUrl: async () => { cleanupCount++; },
  }, {
    key: 'synthetic-key',
    signal: new AbortController().signal,
    fastPollIntervalMs: 5,
    slowPollIntervalMs: 5,
    onSubmitted: async (ev) => submittedEvents.push(ev),
    onResponse: async (p) => archived.push(p),
  });
  assert.equal(res1.index[0].text, 'URL 直传测试');
  assert.equal(hits.filter((h) => h.url === '/submit').length, 1);
  assert.deepEqual(hits[0].body.audio, { url: signedGetUrl, format: 'mp3' });
  assert.equal(submittedEvents.length, 1);
  assert.equal(submittedEvents[0].providerRequestId, outerId);
  assert.equal(cleanupCount, 1);
  assert.equal(JSON.stringify(archived).includes('X-Amz-Signature'), false);
  assert.equal(archived[0].body.echoUrl, '[redacted]');

  // 2) Abort during /query does NOT delete TOS object
  hits.length = 0;
  queryMode = 'pending-forever';
  let abortCleanupCount = 0;
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  await assert.rejects(doubao.run('asr', {
    src: 'long.mp3',
    requestId: outerId,
    asrConfig: cfg,
    audioUrl: signedGetUrl,
    cleanupAudioUrl: async () => { abortCleanupCount++; },
  }, {
    key: 'synthetic-key',
    signal: ac.signal,
    fastPollIntervalMs: 5,
    slowPollIntervalMs: 5,
  }));
  assert.equal(abortCleanupCount, 0);
  await new Promise((r) => setTimeout(r, 25));

  // 3) Resume via resumeProviderRequestId skips /submit and finishes via /query
  hits.length = 0;
  queryMode = 'complete';
  const providerId = '22222222-3333-4444-8555-666666666666';
  const res3 = await doubao.run('asr', {
    src: 'long.mp3',
    requestId: outerId,
    resumeProviderRequestId: providerId,
    asrConfig: cfg,
  }, {
    key: 'synthetic-key',
    signal: new AbortController().signal,
    fastPollIntervalMs: 5,
    slowPollIntervalMs: 5,
    read: async () => assert.fail('resumeProviderRequestId must not read audio bytes'),
  });
  assert.equal(hits.filter((h) => h.url === '/submit').length, 0);
  assert.equal(hits.filter((h) => h.url === '/query' && h.requestId === providerId).length, 1);
  assert.equal(res3.receipt.providerRequestId, providerId);

  // 4) Flash fallback is disabled when audioUrl is present even on 403/45000010
  hits.length = 0;
  submitStatus = 403;
  submitCode = '45000010';
  let termCleanupCount = 0;
  await assert.rejects(doubao.run('asr', {
    src: 'long.mp3',
    requestId: outerId,
    asrConfig: cfg,
    audioUrl: signedGetUrl,
    cleanupAudioUrl: async () => { termCleanupCount++; },
  }, { key: 'synthetic-key', signal: new AbortController().signal }));
  assert.equal(hits.filter((h) => h.url === '/flash').length, 0);
  assert.equal(termCleanupCount, 1);

  // 5) Uncertain HTTP 5xx and service status 5xxxxxxx preserve providerRequestId (no onSubmitRejected) and do NOT delete TOS audio
  for (const [httpCode, svcCode] of [[503, '55000000'], [200, '55000001']]) {
    hits.length = 0;
    submitStatus = httpCode;
    submitCode = svcCode;
    let uncertainCleanupCount = 0;
    const submittingIds = [];
    const rejectedIds = [];
    await assert.rejects(doubao.run('asr', {
      src: 'long.mp3',
      requestId: outerId,
      asrConfig: cfg,
      audioUrl: signedGetUrl,
      cleanupAudioUrl: async () => { uncertainCleanupCount++; },
    }, {
      key: 'synthetic-key',
      signal: new AbortController().signal,
      onSubmitting: async (ev) => submittingIds.push(ev.providerRequestId),
      onSubmitRejected: async (ev) => rejectedIds.push(ev.providerRequestId),
    }));
    assert.deepEqual(submittingIds, [outerId]);
    assert.deepEqual(rejectedIds, []);
    assert.equal(uncertainCleanupCount, 0);
  }
});
