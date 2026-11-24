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

test('resolveDoubaoAsrConfig defaults to flash for backward compatibility and resolves standard 2.0 options', () => {
  const unset = resolveDoubaoAsrConfig();
  assert.equal(unset.mode, 'flash');
  assert.equal(unset.resourceId, DOUBAO_FLASH_MODEL);
  assert.equal(unset.endpoint, DOUBAO_FLASH_ENDPOINT);
  assert.equal(unset.queryEndpoint, null);

  const standardDefault = resolveDoubaoAsrConfig({ doubaoMode: 'standard' });
  assert.equal(standardDefault.mode, 'standard');
  assert.equal(standardDefault.resourceId, DOUBAO_STANDARD_MODEL);
  assert.equal(standardDefault.model, 'volc.seedasr.auc');

  const switchedBack = resolveDoubaoAsrConfig({ mode: 'flash', resourceId: DOUBAO_STANDARD_MODEL });
  assert.equal(switchedBack.mode, 'flash');
  assert.equal(switchedBack.resourceId, DOUBAO_FLASH_MODEL);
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
    doubao.run('asr', { src: 'clip.ogg', requestId: '11111111-2222-4333-8444-666666666666' }, {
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
  assert.deepEqual(putJson.asrOptions, { doubaoMode: 'standard', doubaoResourceId: 'volc.seedasr.auc' });

  const settings = await readSettings();
  assert.equal(settings.keys.doubao, 'existing-secret-key-kept');
  assert.equal(settings.use.asr, 'doubao');
  assert.deepEqual(settings.asrOptions, { doubaoMode: 'standard', doubaoResourceId: 'volc.seedasr.auc' });
});

test('desktop-analysis-services prioritizes company ASR settings over local fallback and restores standard 2.0 receipt', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'desktop-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const providersFile = join(scratch, 'providers.json');
  await writeFile(providersFile, JSON.stringify({
    keys: { doubao: 'synthetic-key' },
    use: { asr: 'doubao' },
    asrOptions: { doubaoMode: 'flash', doubaoResourceId: '' },
  }));

  let modeFromCompany = { doubaoAsrMode: 'standard', doubaoAsrResourceId: 'volc.seedasr.auc', updatedAt: '2026-11-24T00:00:00Z' };
  const services = createDesktopAnalysisServices({
    providersFile,
    env: {},
    textBridge: async () => null,
    getCompanyAsrSettings: async () => modeFromCompany,
  });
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
