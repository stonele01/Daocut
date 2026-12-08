import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runDaily, runScheduled } from './run.mjs';
import { analyze, connectStudio } from './studio.mjs';
import { resolveReplay, shanghaiDate, verifyVideo } from './media.mjs';

const date = '2026-12-01';
const existing = { hasExisting: false, analyzedIntervalCount: 0, planCount: 0, candidateCount: 0 };
const idle = { status: 'idle', existing };
const complete = { status: 'complete', products: { p: { analyze: { status: 'complete' },
  compose: { status: 'complete', planCount: 2 } } }, pricedZeroPlanAudit: [{ productId: 'zero' }] };
const opened = { status: 'opened', project: { id: 'p' }, sharedRead: { status: 'empty', warnings: [], requestCount: 0 } };
const folder = { status: 'ready', videos: [{ name: 'video.mp4', path: 'nested/video.mp4', size: 100 }] };
const wait = async () => {};

async function temp() {
  const base = resolve('.tmp');
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, 'daily-live-test-'));
}

function mock(preflight, { open = opened, start = () => ({ status: 'running' }), poll = complete } = {}) {
  const calls = [];
  const api = async (path, body) => {
    calls.push({ path, body });
    if (path.endsWith('/live-folder')) return folder;
    if (path.endsWith('/live-project')) return open;
    if (path.endsWith('?includeExisting=1')) return preflight;
    if (path.endsWith('/start')) return start();
    if (path.endsWith('/status')) return poll;
    assert.fail(path);
  };
  const job = { fileName: 'video.mp4', folder: 'mock', media: { size: 100 }, requestId: 'stable-id' };
  return { job, api, calls, wait, save: async () => {} };
}
test('running, existing, partial, failed and complete never submit a start', async () => {
  for (const state of [{ status: 'running' }, complete, { status: 'partial' }, { status: 'failed' },
    { ...idle, existing: { hasExisting: true, planCount: 2 } }]) {
    const ctx = mock({ existing, ...state });
    const result = await analyze(ctx);
    assert.equal(result.status, ({ running: 'complete', idle: 'existing' })[state.status] || state.status);
    assert.equal(ctx.calls.filter(c => c.path.endsWith('/start')).length, 0);
    assert.equal(ctx.calls[1].body.videoPath, 'nested/video.mp4');
  }
});
test('requires complete inspection, unambiguous project and a clean shared read', async () => {
  for (const ctx of [mock({ status: 'idle' }), mock(idle, { open: { status: 'choose-project' } }),
    mock(idle, { open: { ...opened, sharedRead: { status: 'review-required' } } }),
    mock(idle, { open: { ...opened, sharedRead: null } })]) {
    await assert.rejects(analyze(ctx));
    assert(!ctx.calls.some(c => c.path.endsWith('/start')));
  }
});
test('uncertain start writes intent first, then only reads on repeated invocations', async () => {
  let persisted;
  const ctx = mock(idle, { start: () => { assert.equal(persisted.startIntent.mode, 'fresh'); throw Error('timeout'); } });
  ctx.save = async () => { persisted = structuredClone(ctx.job); };
  await assert.rejects(analyze(ctx), /启动结果待核对/);
  await assert.rejects(analyze({ ...ctx, job: persisted }), /已有启动记录/);
  assert.equal(ctx.calls.filter(c => c.path.endsWith('/start')).length, 1);
});
test('only explicit interrupted resume, no second resume for the same run', async () => {
  const interrupted = { ...idle, status: 'interrupted', resumable: true, id: 'old' };
  const ctx = mock(interrupted);
  assert.equal((await analyze(ctx)).status, 'interrupted');
  await analyze({ ...ctx, resume: true });
  assert.deepEqual(ctx.calls.find(c => c.path.endsWith('/start')).body, { confirmed: true, mode: 'resume', maxConcurrency: 5 });
  await assert.rejects(analyze({ ...ctx, resume: true }), /续跑状态/);
  const rich = mock({ ...interrupted, existing: { hasExisting: true, analyzedIntervalCount: 1 } });
  assert.equal((await analyze({ ...rich, resume: true })).status, 'review-existing');
  assert(!rich.calls.some(c => c.path.endsWith('/start')));
});
test('isolated MP4, HTTP Studio, durable report, concurrent launch and completed replay', async t => {
  const root = await temp();
  const clip = join(root, 'synthetic.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=96x64:r=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:v', 'mpeg4', '-c:a', 'aac', clip], { windowsHide: true });
  const cfg = { stateRoot: join(root, 'ledger'), studioHome: join(root, 'studio'), downloadRoot: join(root, 'recordings'),
    dateOffsetDays: 0, dateField: 'timestamp', uploaderId: 'fixture', pageTemplate: 'http://example.invalid/{date}' };
  await mkdir(cfg.studioHome);
  let starts = 0, downloads = 0;
  const media = { identity: 'test/123', seconds: 2, download: async part => { downloads++; await copyFile(clip, part); } };
  const server = createServer(async (req, res) => {
    assert.equal(req.headers['x-studio-key'], 'fixture-key');
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const job = JSON.parse(await readFile(join(cfg.stateRoot, date + '.json')));
    let reply;
    switch (req.url) {
      case '/api/health': reply = { product: 'daocut-studio', version: '0.2.102' }; break;
      case '/api/shared-media/live-folder':
        assert.equal(body.initialize, true);
        assert.equal((await stat(join(body.folder, job.fileName))).size, job.media.size);
        reply = { status: 'ready', videos: [{ name: job.fileName, path: job.fileName, size: job.media.size }] }; break;
      case '/api/shared-media/live-project': reply = opened; break;
      case '/api/projects/p/whole-live/status?includeExisting=1': reply = idle; break;
      case '/api/projects/p/whole-live/start':
        assert.deepEqual(body, { confirmed: true, mode: 'fresh', maxConcurrency: 5 });
        assert.equal(job.startIntent.mode, 'fresh');
        starts++; reply = { status: 'running' }; break;
      case '/api/projects/p/whole-live/status': reply = complete; break;
      default: assert.fail(req.url);
    }
    res.end(JSON.stringify(reply));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => server.close(done)));
  await writeFile(join(cfg.studioHome, 'run.json'), JSON.stringify({ origin: 'http://127.0.0.1:' + server.address().port, key: 'fixture-key' }));
  const opts = { date, source: async () => media, wait };
  const pair = await Promise.allSettled([runDaily(cfg, opts), runDaily(cfg, opts)]);
  assert.equal(pair.filter(r => r.reason?.code === 'EADDRINUSE').length, 1, JSON.stringify(pair));
  const done = await runDaily(cfg, { ...opts, source: () => assert.fail('duplicate discovery') });
  assert.equal(done.result.plans, 2);
  assert.deepEqual(done.result.pricedZeroPlanAudit, complete.pricedZeroPlanAudit);
  assert.equal(starts, 1); assert.equal(downloads, 1);
  await assert.rejects(verifyVideo(clip, 10), /未通过/);
  const truncated = join(root, 'truncated.part');
  await writeFile(truncated, (await readFile(clip)).subarray(0, 1500));
  await assert.rejects(verifyVideo(truncated, 2));
  await writeFile(join(cfg.studioHome, 'run.json'), JSON.stringify({ origin: 'https://example.invalid', key: 'test' }));
  await assert.rejects(connectStudio(cfg.studioHome), /回环/);
});

test('replay resolver rejects a wrong date, live broadcast, playlist and wrong account; retries reuse the same staging area', async () => {
  const root = await temp();
  const cfg = { pageTemplate: 'https://example.invalid/{date}', uploaderId: 'owner' };
  const info = { id: '12', extractor_key: 'demo', uploader_id: 'owner', live_status: 'was_live',
    duration: 300, release_timestamp: Date.parse(date + 'T00:05:00+08:00') / 1000, webpage_url: 'https://example.invalid/12' };
  for (const patch of [{ live_status: 'post_live' }, { entries: [] }, { uploader_id: 'other' }, { release_timestamp: 1 }, { duration: null }]) {
    await assert.rejects(resolveReplay(cfg, date, async () => JSON.stringify({ ...info, ...patch })));
  }
  const paths = [];
  const replay = await resolveReplay(cfg, date, async (_config, args) => {
    if (args.includes('--dump-single-json')) return JSON.stringify(info);
    paths.push(args[args.indexOf('-o') + 1]);
    assert(args.includes('--abort-on-unavailable-fragments'));
    if (paths.length === 1) throw Error('download interrupted');
    await writeFile(paths[1].replace('%(ext)s', 'mp4'), 'fixture');
    return 'demo/12';
  });
  const part = join(root, 'test.mp4.part');
  await assert.rejects(replay.download(part), /download interrupted/);
  await replay.download(part);
  assert.equal(paths[0], paths[1]);
  assert.equal(await readFile(part, 'utf8'), 'fixture');
});

test('next daily invocation reconciles a prior paid start through GET even without NAS or source', async () => {
  const root = await temp(), priorDate = '2000-01-02';
  const cfg = { stateRoot: root, downloadRoot: join(root, 'nas'), studioHome: join(root, 'studio'),
    dateOffsetDays: 0, dateField: 'timestamp', pageTemplate: 'https://example.invalid', uploaderId: 'test' };
  const saved = { date: priorDate, folder: join(cfg.downloadRoot, priorDate), studioHome: cfg.studioHome,
    uploaderId: 'test', projectId: 'p', startIntent: { mode: 'fresh' }, error: 'timeout' };
  const oldLedger = join(root, priorDate + '.json');
  await writeFile(oldLedger, JSON.stringify(saved));
  const runs = await runScheduled(cfg, { source: async (_cfg, targetDate) => {
    assert.equal(targetDate, shanghaiDate(Date.now())); throw Error('today source unavailable');
  }, connect: async () => async (path, body) => {
    assert.equal(body, undefined); assert.equal(path, '/api/projects/p/whole-live/status?includeExisting=1');
    return { ...complete, existing: { hasExisting: true } };
  } });
  assert.equal(runs[0].reason.message, 'today source unavailable');
  assert.equal(JSON.parse(await readFile(oldLedger)).result.status, 'complete');
  await writeFile(oldLedger, JSON.stringify(saved));
  let entered, release;
  const observing = new Promise(done => { entered = done; });
  const finish = new Promise(done => { release = done; });
  const owner = runDaily(cfg, { date: priorDate, connect: async () => async () => {
    entered(); await finish; return { ...complete, existing };
  } });
  await observing;
  try {
    const overlapping = await runScheduled(cfg, { source: async () => { throw Error('unavailable'); } });
    assert.deepEqual(overlapping.slice(1), [{ status: 'fulfilled', value: undefined }]);
  } finally { release(); await owner; }
});

test('bad downloads stay in .part; preexisting NAS videos prevent downloading; neither opens Studio', async () => {
  const root = await temp();
  const cfg = { stateRoot: join(root, 'ledger'), studioHome: join(root, 'studio'), downloadRoot: join(root, 'recordings'),
    dateOffsetDays: 0, dateField: 'timestamp', pageTemplate: 'https://example.invalid', uploaderId: 'test', folderFormat: 'MM.DD' };
  let downloads = 0, connections = 0;
  const opts = { date, source: async () => ({ identity: 'test/broken', seconds: 60,
    download: async part => { downloads++; await writeFile(part, 'incomplete'); } }),
    connect: async () => { connections++; throw Error('unexpected call'); } };
  await assert.rejects(runDaily(cfg, opts), /ffprobe/i);
  const job = JSON.parse(await readFile(join(cfg.stateRoot, date + '.json')));
  assert.equal(job.folder, join(cfg.downloadRoot, '12.01'));
  assert.equal(await readFile(join(job.folder, job.fileName + '.part'), 'utf8'), 'incomplete');
  await assert.rejects(stat(join(job.folder, job.fileName)), { code: 'ENOENT' });
  const next = join(cfg.downloadRoot, '12.02');
  await mkdir(next);
  await writeFile(join(next, '旧文件名.mp4'), 'existing');
  await assert.rejects(runDaily(cfg, { ...opts, date: '2026-12-02',
    source: async () => ({ ...(await opts.source()), identity: 'test/other' }) }), /已有其他视频/);
  assert.equal(connections, 0); assert.equal(downloads, 1);
});
