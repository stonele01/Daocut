import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { createLiveAnalysis } from './live-analysis.mjs';
import { createProductDiscovery } from './product-discovery-route.mjs';
import { createProductWorkflow } from './product-workflow.mjs';
import { readProductAnalysis, writeProductAnalysis } from './product-analysis.mjs';
import { createDeepSeekTextClient, TEXT_STRUCTURE_PROMPT, textStructureWindows } from './text-structure.mjs';
import { createHash } from 'node:crypto';
import * as textStructureModule from './text-structure.mjs';

const details = { subtypes: [], reason: '模拟原话证据', evidence: ['ASR'], context: '', repetition: '', review: [] };
const probe = async () => ({ duration: 100 });
const policy = { maxInputBytes: Buffer.byteLength(TEXT_STRUCTURE_PROMPT) + 1700, contextCues: 1 };
const cues = Array.from({ length: 7 }, (_, i) => ({ startMs: 10000 + i * 1000, endMs: 10500 + i * 1000, text: `${i}${'测试讲解内容'.repeat(35)}` }));
const args = { sourceId: 's', productId: 'a', intervalId: 'a1', rangeStartMs: 10000, rangeEndMs: 18000, cues, prompt: TEXT_STRUCTURE_PROMPT, ...policy };
async function request(route, root, method = 'GET', body = {}) {
  const req = Readable.from(method === 'POST' ? [Buffer.from(JSON.stringify({ sourceId: 's', intervalId: 'a1', productId: 'a', confirmed: true, ...body }))] : []);
  req.method = method; req.url = '/?sourceId=s&intervalId=a1&productId=a';
  let result;
  await route(req, { writeHead() {}, end(text) { result = JSON.parse(text); } }, root, method === 'GET' ? 'live-analysis' : 'live-analysis/analyze');
  return result;
}
async function finish(route, root) {
  for (let i = 0; i < 300; i++) {
    const result = await request(route, root);
    if (result.analysis.status !== 'running') return result;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('mock windows did not finish');
}
async function setup(t) {
  const base = resolve(import.meta.dirname, '../../../../.tmp/live-analysis-windows'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets/a.mp4'), 'synthetic');
  await writeFile(join(root, 'film.html'), 'untouched film fixture');
  await writeProductAnalysis(root, { version: 1, sources: [{ id: 's', assetPath: 'assets/a.mp4', durationMs: 100000 }], products: [{ id: 'a', name: '商品甲', sourceIds: ['s'] }], intervals: [{ id: 'a1', sourceId: 's', productId: 'a', startMs: 10000, endMs: 18000 }], candidates: [] }, probe);
  const allCues = [{ startMs: 500, endMs: 1000, text: '选中范围之外' }, ...cues];
  return { root, options: { modelIdentity: 'isolated-window-mock-v1', readTranscript: async () => ({ cues: allCues }), probeSource: probe, structureWindowPolicy: policy, structureWindowConcurrency: 1 } };
}
const modelOutput = input => ({ candidates: JSON.parse(input).cues.flatMap((cue, i) => [
  { firstCue: i, lastCue: i, tags: ['卖点'], details },
  ...(cue.text.startsWith('1') ? [{ firstCue: i, lastCue: i, tags: ['痛点'], details }] : []),
]), issues: [] });

test('indexed input migration preserves the unnumbered paid receipt and its exact old request', async t => {
  const c = await setup(t); let calls = 0;
  const client = createDeepSeekTextClient({ getConfig: async () => ({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'synthetic' }), fetch: async (_url, options) => {
    calls++;
    const input = JSON.parse(options.body).input[1].content;
    assert.equal(JSON.parse(input).cueIndexing, undefined);
    assert.ok(JSON.parse(input).cues.every(cue => cue.index === undefined));
    return { ok: true, status: 200, json: async () => ({ id: 'legacy-receipt', status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(modelOutput(input)) }] }] }) };
  } });
  const options = { ...c.options, structureWindowPolicy: { maxInputBytes: 100000, contextCues: 0 } };
  const old = createLiveAnalysis({ ...options, structureCueEncoding: textStructureModule.LEGACY_TEXT_CUE_ENCODING, modelClient: async req => { await client(req); throw Object.assign(Error('saved before interruption'), { code: 'MODEL_NETWORK' }); } });
  await request(old, c.root, 'POST'); const failed = await finish(old, c.root);
  const journal = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const saved = JSON.parse(await readFile(journal, 'utf8'));
  delete saved.attempts[failed.analysis.attemptId].cueEncoding; // Actual pre-fix journals lack this field.
  await writeFile(journal, JSON.stringify(saved));
  const receiptBefore = saved.attempts[failed.analysis.attemptId].windows[0].receipt;
  const reopened = createLiveAnalysis({ ...options, modelClient: () => assert.fail('migration must recover the paid reply offline') });
  await request(reopened, c.root, 'POST'); const done = await finish(reopened, c.root);
  assert.equal(done.analysis.status, 'complete'); assert.equal(calls, 1);
  assert.equal(done.analysis.cacheIdentity, failed.analysis.cacheIdentity);
  assert.deepEqual(JSON.parse(await readFile(journal, 'utf8')).attempts[done.analysis.attemptId].windows[0].receipt, receiptBefore);
  const contract = await reopened.existingSharedContract(c.root, 's', { intervalId: 'a1', productId: 'a' });
  assert.equal(contract.cueEncoding, undefined, 'old publication keeps its original identity');
  assert.equal((await reopened.sharedContract()).cueEncoding, textStructureModule.TEXT_CUE_ENCODING);
  let newInput;
  const fresh = createLiveAnalysis({ ...options, modelClient: async ({ input }) => { newInput = JSON.parse(input); return modelOutput(input); } });
  await request(fresh, c.root, 'POST', { rerun: true }); const newRun = await finish(fresh, c.root);
  assert.equal(newRun.analysis.status, 'complete');
  assert.notEqual(newRun.analysis.cacheIdentity, done.analysis.cacheIdentity);
  assert.deepEqual(newInput.cues.map(cue => cue.index), cues.map((_, index) => index));
  assert.equal(newInput.cueIndexing.base, 0);
});

test('a reviewed first-window checkpoint resumes without repeating its request or claiming the missing window is complete', async t => {
  const c = await setup(t), legacy = textStructureModule.LEGACY_TEXT_CUE_ENCODING;
  const legacyArgs = { ...args, cueEncoding: legacy }, windows = textStructureWindows(legacyArgs);
  assert.ok(windows.length > 1);
  const old = createLiveAnalysis({ ...c.options, structureCueEncoding: legacy, modelClient: async () => { throw Object.assign(Error('rejected saved response fixture'), { code: 'MODEL_CONSTRAINT' }); } });
  await request(old, c.root, 'POST'); const failed = await finish(old, c.root);
  const journal = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const saved = JSON.parse(await readFile(journal, 'utf8')), entry = saved.attempts[failed.analysis.attemptId].windows[0];
  delete saved.attempts[failed.analysis.attemptId].cueEncoding;
  const windowArgs = { ...legacyArgs, cues: windows[0].cues };
  const req = textStructureModule.textStructureRequest(windowArgs);
  const original = { schema: 'complete-speech-v1', candidates: [{ firstCue: 1, lastCue: windows[0].cues.length, tags: ['卖点'] }], issues: [] };
  const rawText = JSON.stringify(original);
  entry.receipt = { provider: 'deepseek', status: 'completed', httpStatus: 200, responseVersion: 'deepseek-text-receipt-v1', rawText,
    rawTextSha256: createHash('sha256').update(rawText).digest('hex'), inputSha256: createHash('sha256').update(JSON.stringify([req.system, req.input])).digest('hex') };
  const recovered = textStructureModule.recoverDeepSeekTextResponse(entry.receipt, req);
  const corrected = { ...recovered, candidates: recovered.candidates.map(candidate => ({ ...candidate, firstCue: candidate.firstCue - 1, lastCue: candidate.lastCue - 1 })) };
  entry.output = await textStructureModule.analyzeTextStructure({ ...windowArgs, client: async () => corrected });
  for (const candidate of entry.output.candidates) candidate.cueRange = candidate.cueRange.map(index => index + 1);
  entry.status = 'complete'; delete entry.error;
  entry.indexCorrection = { offset: -1, reviewed: true, rawTextSha256: entry.receipt.rawTextSha256 };
  await writeFile(journal, JSON.stringify(saved));
  let missingCalls = 0;
  const reopened = createLiveAnalysis({ ...c.options, modelClient: async ({ input }) => {
    missingCalls++;
    assert.equal(JSON.parse(input).cues[0].text, windows[1].cues[0].text, 'only the previously unrequested window may reach the model');
    throw Object.assign(Error('synthetic stop at the missing window'), { code: 'MODEL_NETWORK' });
  } });
  await request(reopened, c.root); assert.equal(missingCalls, 0, 'reading a recovered checkpoint sends nothing');
  await request(reopened, c.root, 'POST'); const pending = await finish(reopened, c.root);
  assert.equal(missingCalls, 1); assert.equal(pending.analysis.status, 'failed');
  assert.equal(pending.analysis.progress.completedWindows, 1);
  assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, 0, 'partial recovery is not published as full analysis');
  const final = JSON.parse(await readFile(journal, 'utf8')).attempts[failed.analysis.attemptId].windows[0];
  assert.equal(final.requests, 1); assert.equal(final.receipt.rawText, rawText);
  assert.deepEqual(final.indexCorrection, entry.indexCorrection);
});

for (const mode of ['complete', 'missing-window', 'invalid-response']) test(`offline recovery never calls a provider: ${mode}`, async t => {
  const c = await setup(t); let calls = 0;
  const options = { ...c.options, ...(mode === 'missing-window' ? {} : { structureWindowPolicy: { maxInputBytes: 100000, contextCues: 0 } }) };
  const first = createLiveAnalysis({ ...options, modelClient: async req => {
    calls++;
    const response = mode === 'invalid-response' ? { candidates: [{ firstCue: 999, lastCue: 999, tags: ['卖点'], details }], issues: [] } : modelOutput(req.input);
    const rawText = JSON.stringify(response), hash = v => createHash('sha256').update(v).digest('hex');
    await req.onReceipt({ provider: 'deepseek', status: 'completed', httpStatus: 200, responseVersion: 'deepseek-text-receipt-v1', rawText,
      rawTextSha256: hash(rawText), inputSha256: hash(JSON.stringify([req.system, req.input])) });
    throw Object.assign(Error('old parser rejected this saved response'), { code: 'MODEL_CONSTRAINT' });
  } });
  await request(first, c.root, 'POST'); const failed = await finish(first, c.root);
  const journal = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const before = JSON.parse(await readFile(journal, 'utf8')).attempts[failed.analysis.attemptId];
  const reopened = createLiveAnalysis({ ...options, modelClient: () => { calls++; assert.fail('offline recovery called a provider'); } });
  const req = Readable.from([Buffer.from(JSON.stringify({ sourceId: 's', intervalId: 'a1', productId: 'a', confirmed: true, startMs: 10000, endMs: 18000, lectureOnly: true }))]); req.method = 'POST';
  assert.equal(await reopened(req, { writeHead() {}, end() {} }, c.root, 'live-analysis/recover'), true);
  const result = await finish(reopened, c.root);
  assert.equal(calls, 1);
  assert.equal(result.analysis.status, mode === 'complete' ? 'complete' : 'failed');
  const after = JSON.parse(await readFile(journal, 'utf8')).attempts[failed.analysis.attemptId];
  assert.deepEqual(after.windows[0].receipt, before.windows[0].receipt);
  assert.equal(after.windows.reduce((n,w)=>n+w.requests,0), 1);
  if (mode === 'missing-window') {
    assert.equal(after.windows[0].status, 'complete');
    assert.equal(after.windows[1].requests, 0);
    assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, 0);
    assert.match(result.analysis.error, /未发送模型请求/);
  }
});

test('structure windows use complete cue boundaries, bounded bytes and overlapping context', () => {
  const windows = textStructureWindows(args);
  assert.ok(windows.length > 1);
  assert.equal(windows[0].firstCue, 0);
  assert.equal(windows.at(-1).lastCue, cues.length - 1);
  for (const [i, window] of windows.entries()) {
    assert.ok(window.bytes <= policy.maxInputBytes);
    assert.deepEqual(window.cues, cues.slice(window.firstCue, window.lastCue + 1));
    if (i) assert.equal(window.firstCue, windows[i - 1].lastCue);
  }
  assert.throws(() => textStructureWindows({ ...args, cues: [{ ...cues[0], text: '超长'.repeat(20000) }] }), /预算/);
});

test('failed second window survives reopen and explicit retry reuses completed output', async t => {
  const c = await setup(t), windows = textStructureWindows(args), calls = [];
  let fail = true;
  const modelClient = async ({ input }) => {
    const first = Number(JSON.parse(input).cues[0].text.slice(0, 1)); calls.push(first);
    if (fail && first === windows[1].firstCue) throw Object.assign(Error('mock interruption'), { code: 'MODEL_TIMEOUT' });
    return modelOutput(input);
  };
  let route = createLiveAnalysis({ ...c.options, modelClient });
  await request(route, c.root, 'POST');
  const failed = await finish(route, c.root);
  assert.equal(failed.analysis.status, 'failed');
  assert.equal(failed.analysis.progress.completedWindows, 1);
  assert.equal(failed.analysis.progress.totalWindows, windows.length);
  assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, 0, 'partial windows are not valid candidates');
  fail = false;
  route = createLiveAnalysis({ ...c.options, modelClient });
  await request(route, c.root); await request(route, c.root);
  assert.equal(calls.length, 2, 'GET/reopen never retry');
  await request(route, c.root, 'POST');
  const done = await finish(route, c.root);
  assert.equal(done.analysis.status, 'complete');
  assert.equal(done.analysis.progress.completedWindows, windows.length);
  assert.equal(done.analysis.progress.resumedWindows, 1);
  assert.equal(calls.filter(first => first === 0).length, 1, 'completed first window is not billed again');
  assert.equal(calls.length, windows.length + 1);
  const candidates = (await readProductAnalysis(c.root)).analysis.candidates;
  assert.equal(candidates.length, cues.length + 1, 'same cue/tag duplicates removed; different tags retained');
  assert.deepEqual(candidates.filter(x => x.tags[0] === '卖点').map(x => x.cueRange), cues.map((_, i) => [i + 1, i + 1]), 'indices refer to the full source transcript');
  assert.deepEqual(candidates.filter(x => x.tags[0] === '卖点').map(x => [x.startMs, x.endMs]), cues.map(x => [x.startMs, x.endMs]));
  assert.equal(await readFile(join(c.root, 'film.html'), 'utf8'), 'untouched film fixture');
  await request(route, c.root, 'POST'); assert.equal(calls.length, windows.length + 1);
});

test('changed window policy invalidates completion without resending', async t => {
  const c = await setup(t); let calls = 0;
  const modelClient = async ({ input }) => { calls++; return modelOutput(input); };
  const first = createLiveAnalysis({ ...c.options, modelClient });
  await request(first, c.root, 'POST'); assert.equal((await finish(first, c.root)).analysis.status, 'complete');
  const before = calls;
  const changed = createLiveAnalysis({ ...c.options, modelClient, structureWindowPolicy: { ...policy, contextCues: 0 } });
  const state = await request(changed, c.root);
  assert.equal(state.analysis.stale, true); assert.equal(calls, before);
});

test('output budget upgrade preserves completed windows and retries only after an explicit action', async t => {
  const c = await setup(t), calls = [];
  let fail = true;
  let identity = { provider: 'deepseek', endpoint: 'https://api.deepseek.com/responses', model: 'deepseek-flash', maxOutputTokens: 16384, reasoningEffort: 'low' };
  const modelClient = async ({ input, expectedIdentity }) => {
    calls.push(JSON.parse(input).cues[0].text);
    if (fail && calls.length === 2) throw Object.assign(Error('synthetic cap'), { code: 'MODEL_INCOMPLETE' });
    if (!fail) assert.equal(expectedIdentity.maxOutputTokens, 32768, 'new requests use the actual new policy');
    return modelOutput(input);
  };
  const options = { ...c.options, modelIdentity: () => identity, modelClient };
  let route = createLiveAnalysis(options);
  await request(route, c.root, 'POST'); const failed = await finish(route, c.root);
  assert.equal(failed.analysis.status, 'failed'); assert.equal(failed.analysis.progress.completedWindows, 1);
  fail = false; identity = { ...identity, maxOutputTokens: 32768, outputFormat: 'json_object' };
  route = createLiveAnalysis(options);
  const state = await route.view(c.root, 's', 'a1', 'a', { lectureOnly: true, startMs: 10000, endMs: 18000 });
  assert.equal(calls.length, 2); assert.equal(state.analysis.status, 'failed');
  assert.equal(state.analysis.cacheIdentity, state.analysisPlan.inputIdentity);
  await request(route, c.root, 'POST', { retryFailed: true, lectureOnly: true, startMs: 10000, endMs: 18000 });
  const done = await finish(route, c.root);
  assert.equal(done.analysis.status, 'complete'); assert.equal(done.analysis.progress.resumedWindows, 1);
  assert.equal(calls.filter(value => value === cues[0].text).length, 1);
  assert.equal(await readFile(join(c.root, 'film.html'), 'utf8'), 'untouched film fixture');
});

test('a candidate spanning a window boundary keeps full-source cue indices and absolute times', async t => {
  const c = await setup(t);
  const route = createLiveAnalysis({ ...c.options, modelClient: async ({ input }) => ({ candidates: JSON.parse(input).cues.length > 1 ? [{ firstCue: 0, lastCue: 1, tags: ['卖点'], details }] : [], issues: [] }) });
  await request(route, c.root, 'POST'); assert.equal((await finish(route, c.root)).analysis.status, 'complete');
  const candidates = (await readProductAnalysis(c.root)).analysis.candidates;
  const boundary = candidates.find(candidate => candidate.cueRange[0] === 2 && candidate.cueRange[1] === 3);
  assert.ok(boundary);
  assert.deepEqual([boundary.startMs, boundary.endMs], [11000, 12500]);
  assert.equal(boundary.text, cues[1].text + cues[2].text);
});

test('a terminated process leaves completed windows reusable and pending windows require explicit retry', async t => {
  const c = await setup(t), windows = textStructureWindows(args);
  const moduleUrl = new URL('./live-analysis.mjs', import.meta.url).href;
  const worker = `import {createLiveAnalysis} from ${JSON.stringify(moduleUrl)};
    import {Readable} from 'node:stream';
    process.on('message', async data => {
      let calls = 0;
      const route = createLiveAnalysis({modelIdentity:'isolated-window-mock-v1', structureWindowPolicy:data.policy, structureWindowConcurrency:1, probeSource:async()=>({duration:100}), readTranscript:async()=>({cues:data.cues}), modelClient:async({input})=>{
        calls++; process.send({window:calls});
        if(calls===2) await new Promise(()=>{});
        return {candidates:JSON.parse(input).cues.map((cue,i)=>({firstCue:i,lastCue:i,tags:['卖点'],details:data.details})),issues:[]};
      }});
      const req=Readable.from([Buffer.from(JSON.stringify({sourceId:'s',productId:'a',intervalId:'a1',confirmed:true}))]); req.method='POST';req.url='/';
      await route(req,{writeHead(){},end(){}},data.root,'live-analysis/analyze');
    });`;
  let child = spawn(process.execPath, ['--input-type=module', '-e', worker], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  t.after(async () => { if (child) { const exit = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exit; } });
  const secondWindow = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('worker did not reach the second window')), 5000);
    child.on('message', message => { if (message.window === 2) { clearTimeout(timeout); resolve(); } });
    child.once('error', reject);
  });
  child.send({ root: c.root, cues: (await c.options.readTranscript()).cues, policy, details });
  await secondWindow;
  const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited; child = null;
  const calls = [];
  const route = createLiveAnalysis({ ...c.options, modelClient: async ({ input }) => { calls.push(Number(JSON.parse(input).cues[0].text.slice(0, 1))); return modelOutput(input); } });
  const stopped = await request(route, c.root);
  assert.equal(stopped.analysis.status, 'failed'); assert.match(stopped.analysis.error, /中断/);
  assert.equal(stopped.analysis.progress.completedWindows, 1); assert.equal(calls.length, 0);
  await request(route, c.root, 'POST');
  const done = await finish(route, c.root);
  assert.equal(done.analysis.status, 'complete'); assert.equal(done.analysis.progress.resumedWindows, 1);
  assert.equal(calls.length, windows.length - 1); assert.ok(!calls.includes(0));
});

test('a changed transcript cannot reuse the successful windows of a failed attempt', async t => {
  const c = await setup(t); let transcript = await c.options.readTranscript(), requests = 0;
  const options = { ...c.options, readTranscript: async () => transcript };
  const first = createLiveAnalysis({ ...options, modelClient: async ({ input }) => { requests++; if (requests === 2) throw Object.assign(Error(), { code: 'MODEL_TIMEOUT' }); return modelOutput(input); } });
  await request(first, c.root, 'POST'); assert.equal((await finish(first, c.root)).analysis.status, 'failed');
  transcript = structuredClone(transcript); transcript.cues[1].text += '已修正';
  const calls = [];
  const next = createLiveAnalysis({ ...options, modelClient: async ({ input }) => { calls.push(Number(JSON.parse(input).cues[0].text.slice(0, 1))); return modelOutput(input); } });
  await request(next, c.root, 'POST'); const done = await finish(next, c.root);
  assert.equal(done.analysis.status, 'complete'); assert.equal(done.analysis.progress.resumedWindows, 0);
  assert.equal(calls[0], 0);
});

test('small sample preserves the exact single request input contract', () => {
  const sample = Array.from({ length: 49 }, (_, i) => ({ text: `合成${i}`, startMs: i * 1000, endMs: i * 1000 + 500 }));
  const windows = textStructureWindows({ ...args, cues: sample, rangeStartMs: 0, rangeEndMs: 50000, maxInputBytes: undefined, contextCues: undefined });
  assert.equal(windows.length, 1);
  assert.deepEqual(windows[0].cues, sample);
});

test('completed provider text survives interruption and explicit resume saves it without another model call', async t => {
  const c = await setup(t);
  let calls = 0;
  const client = createDeepSeekTextClient({ getConfig: async () => ({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'synthetic' }), fetch: async (_url, options) => {
    calls++;
    const input = JSON.parse(options.body).input[1].content;
    return { ok: true, status: 200, json: async () => ({ id: 'synthetic-saved', status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(modelOutput(input)) }] }] }) };
  } });
  const options = { ...c.options, structureWindowPolicy: { maxInputBytes: 100000, contextCues: 0 } };
  const interrupted = createLiveAnalysis({ ...options, modelClient: async request => {
    await client(request);
    throw Object.assign(Error('simulate interruption after receipt save'), { code: 'MODEL_NETWORK' });
  } });
  await request(interrupted, c.root, 'POST');
  assert.equal((await finish(interrupted, c.root)).analysis.status, 'failed');
  assert.equal(calls, 1);
  const reopened = createLiveAnalysis({ ...options, modelClient: () => assert.fail('saved complete response must not be resubmitted') });
  await request(reopened, c.root);
  await request(reopened, c.root, 'POST');
  const done = await finish(reopened, c.root);
  assert.equal(done.analysis.status, 'complete');
  assert.equal(done.analysis.progress.requestAttempts, 1);
  assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, cues.length + 1);
  assert.equal(await readFile(join(c.root, 'film.html'), 'utf8'), 'untouched film fixture');
});

test('explicit retry can replace an unusable completed reply while preserving it; reopen alone cannot resend', async t => {
  for (const invalid of ['{', '   \n ', 'null', JSON.stringify({ schema: 'complete-speech-v1', candidates: [{ firstCue: 999, lastCue: 999, tags: ['卖点'] }], issues: [] })]) await t.test(invalid === '{' ? 'invalid JSON' : !invalid.trim() ? 'official JSON-mode whitespace-only response' : invalid === 'null' ? 'JSON null' : 'invalid cue reference', async t => {
    const c = await setup(t);
    let calls = 0;
    const client = createDeepSeekTextClient({ getConfig: async () => ({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'synthetic' }), fetch: async (_url, options) => {
      calls++;
      const input = JSON.parse(options.body).input[1].content;
      return { ok: true, status: 200, json: async () => ({ id: `synthetic-${calls}`, status: 'completed', output: [{ content: [{ type: 'output_text', text: calls === 1 ? invalid : JSON.stringify(modelOutput(input)) }] }] }) };
    } });
    const options = { ...c.options, structureWindowPolicy: { maxInputBytes: 100000, contextCues: 0 }, modelClient: client };
    const first = createLiveAnalysis(options);
    await request(first, c.root, 'POST');
    assert.equal((await finish(first, c.root)).analysis.status, 'failed');
    const reopened = createLiveAnalysis(options);
    await request(reopened, c.root);
    assert.equal(calls, 1);
    const scope = { startMs: 10000, endMs: 18000, lectureOnly: true };
    await assert.rejects(request(reopened, c.root, 'POST', scope), { status: 409 });
    assert.equal(calls, 1, 'a retry without explicit acknowledgement remains blocked');
    await request(reopened, c.root, 'POST', { ...scope, retryFailed: true });
    const done = await finish(reopened, c.root);
    assert.equal(done.analysis.status, 'complete');
    assert.equal(calls, 2, 'only an explicit retry replaces a result that cannot be recovered');
    const stateFile = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
    const saved = JSON.parse(await readFile(stateFile, 'utf8'));
    const window = Object.values(saved.attempts)[0].windows[0];
    assert.equal(window.previousReceipts[0].rawText, invalid);
    assert.equal(await readFile(join(c.root, 'film.html'), 'utf8'), 'untouched film fixture');
  });
});

test('approved full prompt resumes old windows with their previous compatible prompt after an explicit retry', async t => {
  const c = await setup(t), legacy = textStructureModule.LEGACY_TEXT_STRUCTURE_PROMPT ?? TEXT_STRUCTURE_PROMPT;
  let fail = true; const calls = [];
  const modelClient = async ({ input, system }) => {
    calls.push({ first: JSON.parse(input).cues[0].text, system });
    if (fail && calls.length === 2) throw Object.assign(Error('synthetic output exhaustion'), { code: 'MODEL_INCOMPLETE' });
    return modelOutput(input);
  };
  const options = { ...c.options, modelClient, structureWindowPolicy: { maxInputBytes: Buffer.byteLength(legacy) + 1700, contextCues: 1 } };
  const old = createLiveAnalysis({ ...options, structurePrompt: legacy });
  await request(old, c.root, 'POST'); assert.equal((await finish(old, c.root)).analysis.progress.completedWindows, 1);
  const journal = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const oldState = JSON.parse(await readFile(journal, 'utf8'));
  for (const attempt of Object.values(oldState.attempts)) delete attempt.prompt;
  await writeFile(journal, JSON.stringify(oldState)); // actual pre-upgrade journals did not save the prompt text
  fail = false; const reopened = createLiveAnalysis(options);
  await request(reopened, c.root); assert.equal(calls.length, 2);
  await request(reopened, c.root, 'POST', { retryFailed: true, lectureOnly: true, startMs: 10000, endMs: 18000 });
  const done = await finish(reopened, c.root);
  assert.equal(done.analysis.status, 'complete'); assert.equal(done.analysis.progress.resumedWindows, 1);
  assert.equal(calls.filter(value => value.first === cues[0].text).length, 1);
  assert.ok(calls.slice(2).every(value => value.system === legacy), 'resuming a paid attempt preserves the exact prompt recorded for that attempt');
  assert.equal(await readFile(join(c.root, 'film.html'), 'utf8'), 'untouched film fixture');
});

for (const promptName of ['PREVIOUS_TEXT_STRUCTURE_PROMPT', 'PREVIOUS_FULL_TEXT_STRUCTURE_PROMPT']) test(`prompt migration recovers ${promptName} receipt without any additional request`, async t => {
  const c = await setup(t), previous = textStructureModule[promptName];
  assert.equal(typeof previous, 'string'); assert.notEqual(previous, TEXT_STRUCTURE_PROMPT);
  let calls = 0;
  const client = createDeepSeekTextClient({ getConfig: async () => ({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'synthetic' }), fetch: async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body); assert.equal(body.input[0].content, previous);
    return { ok: true, status: 200, json: async () => ({ id: 'saved-before-prompt-upgrade', status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(modelOutput(body.input[1].content)) }] }] }) };
  } });
  const options = { ...c.options, structureWindowPolicy: { maxInputBytes: 100000, contextCues: 0 } };
  const old = createLiveAnalysis({ ...options, structurePrompt: previous, modelClient: async request => {
    await client(request); throw Object.assign(Error('interrupt after receipt'), { code: 'MODEL_NETWORK' });
  } });
  await request(old, c.root, 'POST'); const failed = await finish(old, c.root);
  assert.equal(failed.analysis.status, 'failed'); assert.equal(calls, 1);
  const stateFile = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const oldState = JSON.parse(await readFile(stateFile, 'utf8'));
  for (const attempt of Object.values(oldState.attempts)) delete attempt.prompt;
  await writeFile(stateFile, JSON.stringify(oldState));
  const before = await readFile(stateFile, 'utf8');
  const reopened = createLiveAnalysis({ ...options, modelClient: () => assert.fail('the stored paid response must be recovered with its original prompt') });
  const selected = { lectureOnly: true, startMs: 10000, endMs: 18000 };
  const state = await reopened.view(c.root, 's', 'a1', 'a', selected);
  assert.equal(state.analysis.status, 'failed'); assert.equal(state.analysisPlan.inputIdentity, failed.analysis.cacheIdentity);
  assert.equal(await readFile(stateFile, 'utf8'), before, 'read-only inspection must not rewrite receipts');
  await assert.rejects(request(reopened, c.root, 'POST', selected), { status: 409 });
  await request(reopened, c.root, 'POST', { ...selected, retryFailed: true, expectedInputIdentity: state.analysisPlan.inputIdentity });
  const done = await finish(reopened, c.root);
  assert.equal(done.analysis.status, 'complete'); assert.equal(done.analysis.stale, false);
  assert.equal(done.analysis.cacheIdentity, failed.analysis.cacheIdentity);
  assert.equal(done.analysis.attemptId, failed.analysis.attemptId);
  assert.equal(done.analysis.progress.requestAttempts, 1); assert.equal(calls, 1);
  const saved = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(saved.attempts[done.analysis.attemptId].windows[0].recoveredFromResponse, true);
  assert.equal(await readFile(join(c.root, 'film.html'), 'utf8'), 'untouched film fixture');
});

test('output-limit diagnosis survives reopen, retains partial text and reads old receipts without resubmitting', async t => {
  const c = await setup(t);
  let calls = 0;
  const client = createDeepSeekTextClient({ getConfig: async () => ({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'synthetic' }), fetch: async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ id: 'synthetic-limit', status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { output_tokens: 16384 }, output: [{ content: [{ type: 'output_text', text: '{"candidates":[' }] }] }) };
  } });
  const route = createLiveAnalysis({ ...c.options, modelClient: client });
  await request(route, c.root, 'POST');
  const failed = await finish(route, c.root);
  assert.match(failed.analysis.error, /达到输出上限.*思考.*标签/);
  const stateFile = join(c.root, '.film/live-analysis', `${createHash('sha256').update('s').digest('hex')}.json`);
  const state = JSON.parse(await readFile(stateFile, 'utf8'));
  const receipt = Object.values(state.attempts)[0].windows[0].receipt;
  assert.equal(receipt.rawText, '{"candidates":[');
  for (const field of ['rawText', 'rawTextSha256', 'inputSha256', 'responseVersion', 'maxOutputTokens', 'incompleteReason']) delete receipt[field];
  state.analyses.a1.error = '模型响应未完成或达到输出上限';
  await writeFile(stateFile, JSON.stringify(state));
  const before = await readFile(stateFile, 'utf8');
  const reopened = createLiveAnalysis({ ...c.options, modelClient: client });
  assert.match((await request(reopened, c.root)).analysis.error, /达到输出上限.*思考.*标签/);
  assert.equal(await readFile(stateFile, 'utf8'), before);
  assert.equal(calls, 1);
  assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, 0);
  await request(reopened, c.root, 'POST');
  assert.equal((await finish(reopened, c.root)).analysis.status, 'failed');
  const retried = JSON.parse(await readFile(stateFile, 'utf8'));
  const window = Object.values(retried.attempts)[0].windows[0];
  assert.deepEqual(window.previousReceipts, [receipt], 'an explicitly approved retry retains the prior paid receipt');
  assert.equal(window.receipt.rawText, '{"candidates":[');
  assert.equal(calls, 2, 'only the explicit retry submits one additional request');
});

test('0.2.94 four-window concurrency: a failure dispatches no new window, in-flight windows are saved, reopen sends nothing, retry reuses completed windows', async t => {
  const c = await setup(t);
  // One cue per window -> 7 windows, more than the 4 concurrent workers.
  const onePerWindow = { maxInputBytes: Buffer.byteLength(TEXT_STRUCTURE_PROMPT) + 1000, contextCues: 0 };
  const windows = textStructureWindows({ ...args, ...onePerWindow });
  assert.ok(windows.length >= 6, `fixture needs more windows than workers: ${windows.length}`);
  const options = { ...c.options, structureWindowPolicy: onePerWindow, structureWindowConcurrency: 4 };
  const calls = [];
  let fail = true, inFlight = 0, maxInFlight = 0;
  const modelClient = async ({ input }) => {
    const first = Number(JSON.parse(input).cues[0].text.slice(0, 1)); calls.push(first);
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (fail && first === windows[0].firstCue) throw Object.assign(Error('mock window failure'), { code: 'MODEL_TIMEOUT' });
      await new Promise(resolve => setTimeout(resolve, 40));
      return modelOutput(input);
    } finally { inFlight--; }
  };
  let route = createLiveAnalysis({ ...options, modelClient });
  await request(route, c.root, 'POST');
  const failed = await finish(route, c.root);
  assert.equal(failed.analysis.status, 'failed');
  assert.ok(maxInFlight <= 4, `at most 4 windows in flight (saw ${maxInFlight})`);
  assert.ok(calls.length <= 4, `windows after the failure are never dispatched (calls=${JSON.stringify(calls)})`);
  const firstRun = [...calls];
  assert.equal(failed.analysis.progress.completedWindows, firstRun.length - 1, 'in-flight windows that finished are kept as complete');
  assert.equal((await readProductAnalysis(c.root)).analysis.candidates.length, 0, 'partial windows are not published');
  fail = false;
  route = createLiveAnalysis({ ...options, modelClient });
  await request(route, c.root); await request(route, c.root);
  assert.equal(calls.length, firstRun.length, 'GET/reopen never retries');
  await request(route, c.root, 'POST');
  const done = await finish(route, c.root);
  assert.equal(done.analysis.status, 'complete');
  assert.equal(done.analysis.progress.resumedWindows, firstRun.length - 1);
  const retried = calls.slice(firstRun.length);
  for (const finishedWindow of firstRun.filter(first => first !== windows[0].firstCue)) {
    assert.equal(retried.includes(finishedWindow), false, `completed window ${finishedWindow} is not billed again`);
  }
  assert.equal(retried.length, windows.length - (firstRun.length - 1), 'retry requests only the failed and never-dispatched windows');
});

test('default 96 KB instance resumes an interrupted 32 KB multi-window attempt with original window boundaries', async t => {
  const c = await setup(t);
  const longCues = Array.from({ length: 40 }, (_, i) => ({ startMs: 10000 + i * 100, endMs: 10050 + i * 100, text: `${i}:${'话术分段内容'.repeat(40)}` }));
  const legacyWindows = textStructureWindows({ ...args, cues: longCues, maxInputBytes: 32768, contextCues: 2 });
  assert.ok(legacyWindows.length > 1);
  assert.equal(textStructureWindows({ ...args, cues: longCues, maxInputBytes: undefined, contextCues: undefined }).length, 1);

  let fail = true;
  const calls = [];
  const options = {
    ...c.options,
    readTranscript: async () => ({ cues: longCues }),
    modelClient: async ({ input }) => {
      const firstText = JSON.parse(input).cues[0].text;
      const firstIndex = Number(firstText.split(':')[0]);
      calls.push(firstIndex);
      if (fail && firstIndex === legacyWindows[1].firstCue) throw Object.assign(Error('mock 32 KB interruption'), { code: 'MODEL_TIMEOUT' });
      return modelOutput(input);
    },
  };
  const legacyRoute = createLiveAnalysis({ ...options, structureWindowPolicy: { maxInputBytes: 32768, contextCues: 2 } });
  await request(legacyRoute, c.root, 'POST');
  const failed = await finish(legacyRoute, c.root);
  assert.equal(failed.analysis.status, 'failed');
  assert.equal(failed.analysis.progress.completedWindows, 1);
  assert.equal(failed.analysis.progress.totalWindows, legacyWindows.length);

  fail = false;
  const { structureWindowPolicy: _ignored, ...defaultOptions } = options;
  const defaultRoute = createLiveAnalysis(defaultOptions);
  const planView = await defaultRoute.view(c.root, 's', 'a1', 'a', { lectureOnly: true, startMs: 10000, endMs: 18000 });
  assert.equal(planView.analysisPlan.requestCount, legacyWindows.length);
  assert.equal(planView.analysisPlan.inputIdentity, failed.analysis.cacheIdentity);
  await request(defaultRoute, c.root, 'POST');
  const done = await finish(defaultRoute, c.root);
  assert.equal(done.analysis.status, 'complete');
  assert.equal(done.analysis.progress.resumedWindows, 1);
  assert.equal(done.analysis.progress.totalWindows, legacyWindows.length);
  assert.equal(calls.filter(index => index === 0).length, 1);
  assert.equal(calls.length, legacyWindows.length + 1);
});

test('workflow plan distinguishes retry (32 KB resume) from rerun (fresh 96 KB) after a failed 32 KB attempt', async t => {
  const c = await setup(t);
  const longCues = Array.from({ length: 40 }, (_, i) => ({ startMs: 10000 + i * 100, endMs: 10050 + i * 100, text: `${i}:${'话术分段内容'.repeat(40)}` }));
  const legacyWindows = textStructureWindows({ ...args, cues: longCues, maxInputBytes: 32768, contextCues: 2 });
  assert.ok(legacyWindows.length > 1);
  assert.equal(textStructureWindows({ ...args, cues: longCues, maxInputBytes: undefined, contextCues: undefined }).length, 1);

  let fail = true, seenRequests = 0;
  const service = { transcription: { enabled: true, provider: 'doubao', name: '豆包', endpoint: 'https://openspeech.bytedance.com/flash', model: 'volc' }, text: { enabled: true, provider: 'deepseek', name: 'DeepSeek', endpoint: 'https://api.deepseek.com/responses', model: 'deepseek-flash' } };
  const readTranscript = async () => ({ cues: longCues });
  const modelClient = async ({ input }) => {
    seenRequests++;
    const firstIndex = Number(JSON.parse(input).cues[0].text.split(':')[0]);
    if (fail && firstIndex === legacyWindows[1].firstCue) throw Object.assign(Error('mock 32 KB fail'), { code: 'MODEL_TIMEOUT' });
    return modelOutput(input);
  };
  const legacyLive = createLiveAnalysis({ ...c.options, structureWindowPolicy: { maxInputBytes: 32768, contextCues: 2 }, readTranscript, modelIdentity: () => service.text, modelClient });
  await request(legacyLive, c.root, 'POST');
  const failed = await finish(legacyLive, c.root);
  assert.equal(failed.analysis.status, 'failed');
  assert.equal(failed.analysis.progress.completedWindows, 1);

  fail = false;
  const { structureWindowPolicy: _ignored, ...defaultOpts } = c.options;
  const defaultLive = createLiveAnalysis({ ...defaultOpts, readTranscript, modelIdentity: () => service.text, modelClient });
  const workflow = createProductWorkflow({ liveAnalysis: defaultLive, discovery: createProductDiscovery({ modelIdentity: () => service.text, modelClient, readTranscript, probeSource: probe }), analysisServices: async () => service, readTranscript, probeSource: probe });

  const retryPlan = await workflow.plan(c.root, { sourceId: 's', productId: 'a', intervalId: 'a1', action: 'analysis', retry: true });
  assert.equal(retryPlan.totalRequests, legacyWindows.length);
  assert.equal(retryPlan.reusedRequests, 1);
  assert.equal(retryPlan.requestCount, legacyWindows.length - 1);
  assert.equal(retryPlan.inputIdentity, failed.analysis.cacheIdentity);

  const rerunPlan = await workflow.plan(c.root, { sourceId: 's', productId: 'a', intervalId: 'a1', action: 'analysis', rerun: true });
  assert.equal(rerunPlan.totalRequests, 1);
  assert.equal(rerunPlan.reusedRequests, 0);
  assert.equal(rerunPlan.requestCount, 1);
  assert.notEqual(rerunPlan.inputIdentity, failed.analysis.cacheIdentity);

  const beforeExec = seenRequests;
  await workflow.execute(c.root, { confirmed: true, retryAcknowledged: true, plan: rerunPlan });
  await workflow.wait(c.root, 's');
  assert.equal(seenRequests - beforeExec, 1);
  const after = await defaultLive.view(c.root, 's', 'a1', 'a', { lectureOnly: true, startMs: 10000, endMs: 18000 });
  assert.equal(after.analysis.status, 'complete');
  assert.equal(after.analysis.cacheIdentity, rerunPlan.inputIdentity);
});
