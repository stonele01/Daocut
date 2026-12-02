import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { transcribeProductSource, readProductTranscript, confirmProductTranscript, confirmCachedProductTranscript } from './product-transcription.mjs';
import { createProductWorkflow } from './product-workflow.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { AUDIO_SEGMENT_POLICY, LONG_AUDIO_SEGMENT_POLICY, audioSegmentManifestIdentity, planAudioSegments } from './transcription-segments.mjs';
import doubao, { DOUBAO_STANDARD_MODEL, resolveDoubaoAsrConfig } from './providers/doubao.mjs';

async function fixture(t) {
  const base = resolve(import.meta.dirname, '../../../../.tmp/transcript-seams-20261104/backend');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'asr-segments-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets', 'source.mp4'), 'synthetic source remains unchanged');
  return { root, source: { id: 'source', assetPath: 'assets/source.mp4', durationMs: 4000 } };
}
const row = (text, startMs = 200) => ({ index: [{ text, words: [{ token: text, start: startMs / 1000, end: (startMs + 600) / 1000 }], cues: [{ text, startMs, endMs: startMs + 600 }] }] });
const options = { getKey: async () => 'isolated-test-key', audioPolicy: { targetMs: 2000, overlapMs: 1000 }, readAudio: async (_path, _signal, range) => Buffer.from(range.id) };


test('audio segment cache resumes only explicit failed request and preserves completed work', async t => {
  const { root, source } = await fixture(t);
  const calls = [];
  let fail = true;
  const runProvider = async (_verb, args, ctx) => {
    const id = (await ctx.read()).toString(); calls.push(id);
    assert.match(args.requestId, /^[a-f0-9-]{36}$/);
    if (id === 'audio-2' && fail) throw Error('uncertain');
    // These cache tests place independent speech outside the overlapping context.
    return row(id, id === 'audio-2' ? 1600 : 200);
  };
  await assert.rejects(transcribeProductSource(root, source, { ...options, runProvider }), /may have begun/);
  await assert.rejects(readProductTranscript(root, source), { code: 'ASR_SUBMISSION_UNCERTAIN', message: /已保存 1\/2 段.*1 段提交状态不确定.*剩余 1 段/ });
  await assert.rejects(transcribeProductSource(root, source, { ...options, runProvider }), /may have been submitted/);
  assert.deepEqual(calls, ['audio-1', 'audio-2']);
  fail = false;
  const progress = [];
  const value = await transcribeProductSource(root, source, { ...options, runProvider, retryUncertain: true, onProgress: p => progress.push(p) });
  assert.deepEqual(progress, [
    { phase: 'extracting', currentSegment: 2, completedSegments: 1, totalSegments: 2 },
    { phase: 'transcribing', currentSegment: 2, completedSegments: 1, totalSegments: 2 },
  ]);
  assert.deepEqual(calls, ['audio-1', 'audio-2', 'audio-2']);
  assert.deepEqual(value.cues.map(c => c.startMs), [200, 3100]);
  const reopened = await readProductTranscript(root, source);
  assert.deepEqual(reopened.cues, value.cues);
  await transcribeProductSource(root, source, { ...options, runProvider });
  assert.equal(calls.length, 3);
  const cachePath = join(root, '.film', 'product-transcripts', createHash('sha256').update(source.id).digest('hex') + '.json.segments.json');
  const manifestText = await readFile(cachePath, 'utf8');
  const manifest = JSON.parse(manifestText);
  assert.ok(manifest.segments.every(s => s.status === 'complete' && s.requestId));
  assert.equal(manifest.segments[1].attempts.length, 2);
  assert.ok(!manifestText.includes('isolated-test-key'));
  assert.equal(await readFile(join(root, source.assetPath), 'utf8'), 'synthetic source remains unchanged');
});

test('missing duration is probed and real local FFmpeg extracts each planned MP3 window', async t => {
  const { root, source } = await fixture(t);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=5:d=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', '-y', join(root, source.assetPath)], { windowsHide: true });
  const durations = [];
  const result = await transcribeProductSource(root, { ...source, durationMs: null }, { getKey: options.getKey, audioPolicy: options.audioPolicy, runProvider: async (_verb, _args, ctx) => {
    const audio = join(root, `window-${durations.length}.mp3`);
    await writeFile(audio, await ctx.read());
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=sample_rate,channels', '-of', 'json', audio], { windowsHide: true, encoding: 'utf8' }));
    assert.equal(probe.streams[0].sample_rate, '16000'); assert.equal(probe.streams[0].channels, 1);
    durations.push(Number(probe.format.duration));
    return row(`window-${durations.length}`, durations.length === 2 ? 1600 : 200);
  } });
  assert.equal(durations.length, 2);
  assert.ok(durations.every(duration => duration >= 2.49 && duration < 2.7), JSON.stringify(durations));
  assert.deepEqual(result.cues.map(c => c.startMs), [200, 3100]);
});

test('legacy transcript is preserved until explicitly confirmed and never triggers a paid fallback', async t => {
  const { root, source } = await fixture(t);
  await transcribeProductSource(root, source, { ...options, runProvider: async (_verb, _args, ctx) => row('legacy', (await ctx.read()).toString() === 'audio-2' ? 1600 : 200) });
  const path = join(root, '.film', 'product-transcripts', createHash('sha256').update(source.id).digest('hex') + '.json');
  const previous = JSON.parse(await readFile(path, 'utf8'));
  delete previous.fingerprint.ctimeMs; delete previous.fingerprint.path;
  await writeFile(path, JSON.stringify(previous));
  await assert.rejects(readProductTranscript(root, source), /provenance/);
  await assert.rejects(transcribeProductSource(root, source, { ...options, runProvider: () => assert.fail('not authorized') }), /provenance/);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), previous);
  await confirmCachedProductTranscript(root, source, { sourceConfirmed: true });
  assert.equal((await readProductTranscript(root, source)).cached, true);
});

test('short source changed while the provider was running is never accepted as a complete transcript', async t => {
  const { root, source } = await fixture(t);
  await assert.rejects(transcribeProductSource(root, source, { getKey: options.getKey, readAudio: async () => Buffer.from('audio'), runProvider: async () => {
    await writeFile(join(root, source.assetPath), 'source changed while submitted');
    return row('stale');
  } }), /Source changed/);
  await assert.rejects(readProductTranscript(root, source), { code: 'ASR_SUBMISSION_UNCERTAIN' });
});

test('concurrent segmented requests deduplicate while invalid local times never become complete', async t => {
  const { root, source } = await fixture(t);
  let calls = 0;
  const runProvider = async (_verb, _args, ctx) => { calls++; return row('合成', (await ctx.read()).toString() === 'audio-2' ? 1600 : 200); };
  const [a, b] = await Promise.all([transcribeProductSource(root, source, { ...options, runProvider }), transcribeProductSource(root, source, { ...options, runProvider })]);
  assert.deepEqual(a, b); assert.equal(calls, 2);
  assert.equal((await readdir(join(root, 'assets'))).length, 1);
  await writeFile(join(root, source.assetPath), 'changed');
  await assert.rejects(transcribeProductSource(root, source, { ...options, runProvider: async () => ({ index: [{ ...row('bad').index[0], cues: [{ text: 'bad', startMs: 200, endMs: 9999 }] }] }) }), /sentence-level/);
  await assert.rejects(readProductTranscript(root, source), { code: 'ASR_SUBMISSION_UNCERTAIN' });
});

test('VTT binding rejects wrong duration, invalid times and changed transcript instead of silent reuse', async t => {
  const { root, source } = await fixture(t);
  const path = join(root, 'assets', 'source.vtt');
  await writeFile(path, 'WEBVTT\n\n00:00.500 --> 00:00.400\n倒置\n');
  await assert.rejects(confirmProductTranscript(root, source, { sourceConfirmed: true }), /invalid/);
  await writeFile(path, 'WEBVTT\n\n00:00.100 --> 00:01.000\n原句\n');
  await assert.rejects(confirmProductTranscript(root, source), /explicitly confirmed/);
  await confirmProductTranscript(root, source, { sourceConfirmed: true });
  const bindingPath = join(root, '.film', 'product-transcripts', createHash('sha256').update(source.id).digest('hex') + '.json.vtt-binding.json');
  const before = await readFile(bindingPath, 'utf8');
  await assert.rejects(confirmProductTranscript(root, source, { sourceConfirmed: true, durationMs: 2000 }), /does not match/);
  assert.equal(await readFile(bindingPath, 'utf8'), before);
  assert.equal((await readProductTranscript(root, source)).cues[0].text, '原句');
  await assert.rejects(readProductTranscript(root, { ...source, durationMs: 2000 }), /confirmation/);
  await writeFile(path, 'WEBVTT\n\n00:00.100 --> 00:01.000\n改句\n');
  await assert.rejects(transcribeProductSource(root, source, { ...options, runProvider: () => assert.fail('not authorized') }), /confirmation/);
});

test('word timestamps outside a short video cannot be accepted despite valid sentence cues', async t => {
  const { root, source } = await fixture(t);
  await assert.rejects(transcribeProductSource(root, source, { getKey: options.getKey, readAudio: async () => Buffer.from('audio'), runProvider: async () => {
    const result = row('bad word'); result.index[0].words[0].end = 100;
    return result;
  } }), /invalid timestamps/);
  await assert.rejects(readProductTranscript(root, source), { code: 'ASR_SUBMISSION_UNCERTAIN' });
});

test('segment success on disk resumes next segment without a second upload', async t => {
  const { root, source } = await fixture(t);
  const uploads = [];
  const runProvider = async (_verb, args, ctx) => {
    const id = (await ctx.read()).toString();
    uploads.push(id);
    if (id === 'audio-2') return row(id, 1600);
    await ctx.onResponse({ provider: 'doubao', model: 'volc.bigasr.auc_turbo', requestId: args.requestId, httpStatus: 200, serviceStatus: '20000000',
      body: { result: { text: id, utterances: [{ text: id, start_time: 200, end_time: 800, words: [{ text: id, start_time: 200, end_time: 800 }] }] } } });
    throw Error('interrupted after saving valid response');
  };
  const result = await transcribeProductSource(root, source, { ...options, runProvider });
  assert.equal(result.cues.length, 2);
  assert.deepEqual(uploads, ['audio-1', 'audio-2']);
});

test('queued 20000000 providerRequestId resumes directly via query without re-extracting audio or re-uploading to TOS', async t => {
  const { root } = await fixture(t);
  const longSource = { id: 'long-source', assetPath: 'assets/source.mp4', durationMs: 30 * 60_000 };
  const longPolicy = { version: 'audio-window-v2', targetMs: 235 * 60_000, overlapMs: 10_000 };
  const providerUuid = '44444444-5555-4666-8777-888888888888';
  let extractCalls = 0;
  let presignCalls = 0;
  let resumeCalls = 0;

  await assert.rejects(
    transcribeProductSource(root, longSource, {
      getKey: options.getKey,
      audioPolicy: longPolicy,
      readAudio: async () => { extractCalls++; return Buffer.from('mp3-data'); },
      prepareAudioUrl: async () => { presignCalls++; return { getUrl: 'https://tos.invalid/1.mp3', cleanup: async () => {} }; },
      runProvider: async (_verb, args, ctx) => {
        assert.equal(args.audioUrl, 'https://tos.invalid/1.mp3');
        await ctx.onSubmitted({ providerRequestId: providerUuid });
        throw Object.assign(new Error('network drop during poll'), { diagnostic: '轮询网络中断' });
      },
    }),
    /may have begun/,
  );
  assert.equal(extractCalls, 1);
  assert.equal(presignCalls, 1);

  const resumed = await transcribeProductSource(root, longSource, {
    getKey: options.getKey,
    audioPolicy: longPolicy,
    retryUncertain: true,
    readAudio: async () => { extractCalls++; return Buffer.from('should-not-run'); },
    prepareAudioUrl: async () => { presignCalls++; throw new Error('must not re-upload on resume'); },
    runProvider: async (_verb, args) => {
      resumeCalls++;
      assert.equal(args.resumeProviderRequestId, providerUuid);
      return row('续传成功', 500);
    },
  });
  assert.equal(extractCalls, 1);
  assert.equal(presignCalls, 1);
  assert.equal(resumeCalls, 1);
  assert.equal(resumed.cues[0].text, '续传成功');

  const manifestPath = join(root, '.film', 'product-transcripts', createHash('sha256').update(longSource.id).digest('hex') + '.json.segments.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(manifest.segments.length, 1);
  assert.equal(manifest.segments[0].status, 'complete');
  assert.equal(manifest.segments[0].providerRequestId, providerUuid);
});

test('workflow shared contract resolves existing v1 segment manifest before preparing task even when v2 TOS is enabled', async t => {
  const { root } = await fixture(t);
  const longSource = { id: 'long-v1', assetPath: 'assets/source.mp4', durationMs: 30 * 60_000 };
  await writeProductAnalysis(root, { version: 1, sources: [longSource], products: [], intervals: [], candidates: [] }, async () => ({ duration: 30 * 60 }));

  const videoPath = await realpath(join(root, 'assets', 'source.mp4'));
  const st = await stat(videoPath);
  const fp = { path: videoPath, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs };
  const legacySegments = planAudioSegments(longSource.durationMs, AUDIO_SEGMENT_POLICY);
  assert.equal(legacySegments.length, 2);

  // Compute historical v1 identity with original baseline serialization formula (not the new helper),
  // preserving non-canonical property order { path, size, mtimeMs, ctimeMs } stored in old.fingerprint.
  const validLegacyIdentity = createHash('sha256').update(JSON.stringify({
    sourceId: longSource.id,
    assetPath: longSource.assetPath,
    fingerprint: fp,
    durationMs: longSource.durationMs,
    plan: legacySegments,
    policyVersion: AUDIO_SEGMENT_POLICY.version,
    model: DOUBAO_STANDARD_MODEL,
    audio: 'mp3-16k-mono-32k',
  })).digest('hex');
  assert.equal(validLegacyIdentity, audioSegmentManifestIdentity({
    source: longSource,
    fingerprint: fp,
    plan: legacySegments,
    policy: AUDIO_SEGMENT_POLICY,
    modelTag: DOUBAO_STANDARD_MODEL,
  }));

  const hashId = createHash('sha256').update(longSource.id).digest('hex');
  await mkdir(join(root, '.film', 'product-transcripts'), { recursive: true });
  await writeFile(join(root, '.film', 'product-transcripts', `${hashId}.json`), JSON.stringify({
    version: 1,
    status: 'pending',
    sourceId: longSource.id,
    assetPath: longSource.assetPath,
    durationMs: longSource.durationMs,
    fingerprint: fp,
    segmented: true,
  }));
  await writeFile(join(root, '.film', 'product-transcripts', `${hashId}.json.segments.json`), JSON.stringify({
    version: 1,
    identity: validLegacyIdentity,
    sourceId: longSource.id,
    durationMs: longSource.durationMs,
    segments: legacySegments.map((seg, idx) => ({ ...seg, status: idx === 0 ? 'complete' : 'pending' })),
  }));

  const preparedContracts = [];
  const workflow = createProductWorkflow({
    probeSource: async () => ({ duration: 30 * 60 }),
    analysisServices: async () => ({
      transcription: { enabled: true, provider: 'doubao', model: DOUBAO_STANDARD_MODEL, endpoint: 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit', mode: 'standard', tosConfigured: true },
      text: { enabled: false, provider: 'deepseek', model: '', endpoint: '' },
    }),
    liveAnalysis: {
      view: async () => ({ transcription: { status: 'failed', retryRequired: true } }),
    },
    discovery: { view: async () => ({ status: 'idle' }) },
    sharedAnalysis: {
      prepare: async (_root, _source, opts) => {
        preparedContracts.push(opts.contract);
        return { mode: 'publish', taskKey: 't1', sourceIdentity: 's1', dataHash: 'd1', inputHash: createHash('sha256').update(JSON.stringify(opts.contract)).digest('hex') };
      },
    },
  });

  const planned = await workflow.plan(root, { action: 'transcription', sourceId: longSource.id, retry: true });
  assert.equal(planned.audioSegments.length, 2);
  assert.equal(planned.totalRequests, 2);
  assert.equal(planned.reusedRequests, 1);
  assert.equal(preparedContracts.length, 1);
  assert.equal(preparedContracts[0].audioPolicy.version, AUDIO_SEGMENT_POLICY.version);
  assert.notEqual(preparedContracts[0].audioPolicy.version, LONG_AUDIO_SEGMENT_POLICY.version);

  // Mismatched/stale manifest identity must NOT downgrade shared contract or count completed segments as reusable
  await writeFile(join(root, '.film', 'product-transcripts', `${hashId}.json.segments.json`), JSON.stringify({
    version: 1,
    identity: 'wrong-or-corrupted-identity',
    sourceId: longSource.id,
    durationMs: longSource.durationMs,
    segments: legacySegments.map((seg, idx) => ({ ...seg, status: idx === 0 ? 'complete' : 'pending' })),
  }));
  const fallbackV2 = await workflow.plan(root, { action: 'transcription', sourceId: longSource.id, retry: true });
  assert.equal(fallbackV2.audioSegments.length, 1);
  assert.equal(fallbackV2.totalRequests, 1);
  assert.equal(fallbackV2.reusedRequests, 0);
  assert.equal(preparedContracts.at(-1).audioPolicy.version, LONG_AUDIO_SEGMENT_POLICY.version);
});

test('uncertain submit with lost response after extension degrade persists fresh providerRequestId before submit and resumes via query only', async t => {
  const { root } = await fixture(t);
  const longSource = { id: 'uncertain-submit-socket', assetPath: 'assets/source.mp4', durationMs: 30 * 60_000 };
  const longPolicy = { version: 'audio-window-v2', targetMs: 235 * 60_000, overlapMs: 10_000 };
  const seenSubmits = [];
  const seenQueries = [];
  let submitCount = 0;

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const reqId = String(req.headers['x-api-request-id'] || '');
      if (req.url === '/submit') {
        submitCount++;
        seenSubmits.push(reqId);
        if (submitCount === 1) {
          // Optional extension rejected -> triggers fresh UUID degraded submit
          res.writeHead(400, { 'X-Api-Status-Code': '45000001', 'X-Api-Message': 'unsupported extension' });
          res.end('{}');
          return;
        }
        // Second submit accepted server-side, then response socket drops before 20000000 reaches client!
        req.socket.destroy();
        return;
      }
      if (req.url === '/query') {
        seenQueries.push(reqId);
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Api-Status-Code': '20000000' });
        res.end(JSON.stringify({
          audio_info: { duration: 1000 },
          result: {
            text: '丢包后只查恢复',
            utterances: [{ text: '丢包后只查恢复', start_time: 100, end_time: 700, words: [{ text: '丢包后只查恢复', start_time: 100, end_time: 700 }] }],
          },
        }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => server.close());
  const port = server.address().port;
  const asrConfig = resolveDoubaoAsrConfig({
    mode: 'standard',
    submitEndpoint: `http://127.0.0.1:${port}/submit`,
    queryEndpoint: `http://127.0.0.1:${port}/query`,
    enableEmotion: true,
    allowFlashFallback: false,
  });

  let extractCalls = 0;
  let presignCalls = 0;
  const lifecycleEvents = [];
  await assert.rejects(
    transcribeProductSource(root, longSource, {
      getKey: async () => 'synthetic-key',
      audioPolicy: longPolicy,
      asrConfig,
      readAudio: async () => { extractCalls++; return Buffer.from('mp3-data'); },
      prepareAudioUrl: async () => { presignCalls++; return { getUrl: 'https://tos.invalid/1.mp3', cleanup: async () => {} }; },
      runProvider: (verb, args, ctx) => doubao.run(verb, args, {
        ...ctx,
        fastPollIntervalMs: 5,
        slowPollIntervalMs: 5,
        onSubmitting: async (ev) => { lifecycleEvents.push(['submitting', ev.providerRequestId]); await ctx.onSubmitting?.(ev); },
        onSubmitRejected: async (ev) => { lifecycleEvents.push(['rejected', ev.providerRequestId]); await ctx.onSubmitRejected?.(ev); },
        onSubmitted: async (ev) => { lifecycleEvents.push(['submitted', ev.providerRequestId]); await ctx.onSubmitted?.(ev); },
      }),
    }),
    /may have begun/,
  );
  assert.equal(extractCalls, 1);
  assert.equal(presignCalls, 1);
  assert.equal(seenSubmits.length, 2);
  const degradedProviderId = seenSubmits[1];
  assert.notEqual(seenSubmits[0], degradedProviderId);
  assert.deepEqual(lifecycleEvents, [
    ['submitting', seenSubmits[0]],
    ['rejected', seenSubmits[0]],
    ['submitting', degradedProviderId],
  ]);

  const manifestPath = join(root, '.film', 'product-transcripts', `${createHash('sha256').update(longSource.id).digest('hex')}.json.segments.json`);
  const savedManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(savedManifest.segments[0].status, 'pending');
  assert.equal(savedManifest.segments[0].providerRequestId, degradedProviderId);

  const resumed = await transcribeProductSource(root, longSource, {
    getKey: async () => 'synthetic-key',
    audioPolicy: longPolicy,
    asrConfig,
    retryUncertain: true,
    readAudio: async () => { extractCalls++; throw new Error('must not extract audio on query-only resume'); },
    prepareAudioUrl: async () => { presignCalls++; throw new Error('must not upload to TOS on query-only resume'); },
    runProvider: (verb, args, ctx) => doubao.run(verb, args, { ...ctx, fastPollIntervalMs: 5, slowPollIntervalMs: 5 }),
  });
  assert.equal(extractCalls, 1);
  assert.equal(presignCalls, 1);
  assert.equal(seenSubmits.length, 2);
  assert.deepEqual(seenQueries, [degradedProviderId]);
  assert.equal(resumed.cues[0].text, '丢包后只查恢复');
});