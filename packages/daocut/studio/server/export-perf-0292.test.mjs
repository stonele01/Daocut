import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { filmHtml } from '../../src/film-doc.mjs';
import { __mediaHashStats } from '../../src/shared-media-reference.mjs';
import { parseFilmSubtitleStyle } from './film-subtitle.mjs';
import { __nleCutStats, createExports } from './exports.mjs';
import { assertExportSources } from './export-source-guard.mjs';
import { writePrefs } from './prefs.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/perf-0292');

async function isolatedFixture(t) {
  await fs.mkdir(base, { recursive: true });
  const scratch = await fs.mkdtemp(join(base, 'export-'));
  const envNames = [
    'DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_SHARED_HOME', 'DAOCUT_LIBRARY',
    'DAOCUT_EXPORTS', 'DAOCUT_TRASH_DIR', 'DAOCUT_NLE_CUT_MIN_BYTES',
    'DAOCUT_EXPORT_FULL_HASH_MAX_BYTES', 'TEMP', 'TMP',
  ];
  const saved = Object.fromEntries(envNames.map(k => [k, process.env[k]]));
  process.env.DAOCUT_HOME = join(scratch, 'daocut-home');
  process.env.DAOCUT_STUDIO_HOME = join(scratch, 'studio-home');
  process.env.DAOCUT_SHARED_HOME = join(scratch, 'shared-home');
  process.env.DAOCUT_LIBRARY = join(scratch, 'library');
  process.env.DAOCUT_EXPORTS = join(scratch, 'exports');
  process.env.DAOCUT_TRASH_DIR = join(scratch, 'trash');
  process.env.TEMP = join(scratch, 'tmp');
  process.env.TMP = process.env.TEMP;
  await Promise.all(['daocut-home', 'studio-home', 'shared-home', 'library', 'exports', 'trash', 'tmp'].map(d => fs.mkdir(join(scratch, d), { recursive: true })));
  t.after(async () => {
    for (const k of envNames) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    assert.ok(scratch.startsWith(base + sep));
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }).catch(() => {});
  });
  return scratch;
}

function waitJob(manager, projectId, jobId) {
  return new Promise((done, fail) => {
    const deadline = setTimeout(() => fail(new Error(`export timed out: ${jobId}`)), 120_000);
    const poll = setInterval(() => {
      const job = manager.list(projectId).find(j => j.id === jobId);
      if (job && ['done', 'failed', 'cancelled'].includes(job.status)) {
        clearTimeout(deadline);
        clearInterval(poll);
        done(job);
      }
    }, 25);
  });
}

async function fullSha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

test('large legacy source skips full-file SHA-256 read and still rejects replacement', { timeout: 120_000 }, async t => {
  const scratch = await isolatedFixture(t);
  process.env.DAOCUT_EXPORT_FULL_HASH_MAX_BYTES = String(1024 * 1024); // 1 MiB threshold

  const root = join(scratch, 'proj');
  const library = join(scratch, 'shared-lib');
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.mkdir(library, { recursive: true });

  const target = join(library, 'big-live.mp4');
  // Generate a synthetic ~2.5-3.5 MiB mp4 (> 1 MiB threshold).
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x480:r=25:d=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=10',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2200k', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-y', target,
  ], { windowsHide: true });

  const info = await fs.stat(target);
  assert.ok(info.size > 1024 * 1024, `expected synthetic video > 1 MiB, got ${info.size}`);
  const legacyFullSha = await fullSha256(target);

  await fs.writeFile(join(root, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1,
    items: {
      'assets/big-live.mp4': {
        libraryId: 'lib-legacy-1',
        libraryName: 'Legacy Library',
        relativePath: 'big-live.mp4',
        mode: 'reference',
        sha256: legacyFullSha,
        size: info.size,
        mtimeMs: info.mtimeMs,
      },
    },
  }));
  await fs.writeFile(join(root, 'film.html'), filmHtml({
    stage: { w: 640, h: 480 },
    tracks: [{ clips: [{ id: 'c1', src: 'assets/big-live.mp4', time: [0, 2] }] }],
  }));
  writePrefs({ sharedMediaLibraries: [{ id: 'lib-legacy-1', name: 'Legacy Library', root: library }] });

  __mediaHashStats.reset();
  const verify1 = await assertExportSources(root, { kind: 'nle', format: 'jianying' });
  await verify1();
  assert.equal(__mediaHashStats.fullHashBytesRead, 0, 'must never stream full file for legacy hash above threshold');
  assert.equal(__mediaHashStats.fullHashCalls, 0);
  assert.ok(__mediaHashStats.sampledHashBytesRead > 0 && __mediaHashStats.sampledHashBytesRead <= 8 * 1024 * 1024);

  // Second check hits cached sampled binding with zero extra reads.
  __mediaHashStats.reset();
  const verify2 = await assertExportSources(root, { kind: 'nle', format: 'jianying' });
  await verify2();
  assert.equal(__mediaHashStats.fullHashBytesRead, 0);
  assert.equal(__mediaHashStats.sampledHashBytesRead, 0);

  // Full Jianying export on that same legacy large reference must also perform zero full-file hash reads.
  const drafts = join(scratch, 'JianyingPro Drafts');
  await fs.mkdir(drafts, { recursive: true });
  process.env.DAOCUT_NLE_CUT_MIN_BYTES = '1';
  __mediaHashStats.reset();
  const manager = createExports({
    captions: async () => ({ cues: [], style: parseFilmSubtitleStyle(null) }),
    drafts: app => (app === 'jianying' ? drafts : null),
  });
  const expJob = manager.start({ id: 'legacy-big-proj', name: 'Legacy Big', path: root }, { kind: 'nle', format: 'jianying', fps: 25, media: 'copy', subtitles: false });
  const expDone = await waitJob(manager, 'legacy-big-proj', expJob.id);
  assert.equal(expDone.status, 'done', expDone.error);
  assert.equal(__mediaHashStats.fullHashBytesRead, 0, 'full Jianying export on legacy large file must do 0 full-hash reads');

  // Replace with different size/content -> must be rejected.
  await fs.writeFile(target, Buffer.alloc(info.size + 128, 7));
  await assert.rejects(assertExportSources(root, { kind: 'nle', format: 'jianying' }), /变化|确认|身份|不一致/);
});

test('Jianying export reuses persistent NLE cut cache on second export', { timeout: 120_000 }, async t => {
  const scratch = await isolatedFixture(t);
  process.env.DAOCUT_NLE_CUT_MIN_BYTES = '1';

  const root = join(scratch, 'proj');
  const drafts = join(scratch, 'JianyingPro Drafts');
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.mkdir(drafts, { recursive: true });

  const liveVideo = join(root, 'assets', 'live.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x192:r=25:d=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', '-y', liveVideo,
  ], { windowsHide: true });

  await fs.writeFile(join(root, 'film.html'), filmHtml({
    stage: { w: 160, h: 192 },
    tracks: [{
      clips: [
        { id: 'c1', src: 'assets/live.mp4', at: 0, time: [1, 3], speed: 1 },
        { id: 'c2', src: 'assets/live.mp4', at: 2, time: [6, 8], speed: 1.3 },
      ],
    }],
  }));

  const manager = createExports({
    captions: async () => ({ cues: [{ startMs: 0, durMs: 1200, text: '缓存测试' }], style: parseFilmSubtitleStyle(null) }),
    drafts: app => (app === 'jianying' ? drafts : null),
  });
  const project = { id: 'cache-proj', name: 'Cut Cache', path: root };

  __nleCutStats.reset();
  const t0 = performance.now();
  const job1 = manager.start(project, { kind: 'nle', format: 'jianying', fps: 25, media: 'copy', subtitles: true });
  const done1 = await waitJob(manager, project.id, job1.id);
  const ms1 = Math.round(performance.now() - t0);
  assert.equal(done1.status, 'done', done1.error);
  assert.equal(__nleCutStats.misses, 2);
  assert.equal(__nleCutStats.hits, 0);

  __nleCutStats.reset();
  const t1 = performance.now();
  const job2 = manager.start(project, { kind: 'nle', format: 'jianying', fps: 25, media: 'copy', subtitles: true });
  const done2 = await waitJob(manager, project.id, job2.id);
  const ms2 = Math.round(performance.now() - t1);
  assert.equal(done2.status, 'done', done2.error);
  assert.equal(__nleCutStats.misses, 0, 'second export must hit cut cache with 0 ffmpeg encodes');
  assert.equal(__nleCutStats.hits, 2);
  assert.ok(existsSync(join(dirname(done2.out), 'draft_info.json')));
  console.log(`[perf-0292] Jianying cut export: cold=${ms1}ms (2 encodes), cached=${ms2}ms (0 encodes, 2 cache hits)`);
});

test('interactive export is not blocked behind a running internal batch export', { timeout: 30_000 }, async t => {
  const scratch = await isolatedFixture(t);
  const root = join(scratch, 'proj');
  const batchFolder = join(scratch, 'batch-out');
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.mkdir(batchFolder, { recursive: true });
  await fs.writeFile(join(root, 'assets', 'clip.mp4'), 'placeholder');
  await fs.writeFile(join(root, 'film.html'), filmHtml({
    stage: { w: 160, h: 90 },
    tracks: [{ clips: [{ id: 'c1', src: 'assets/clip.mp4', time: [0, 1] }] }],
  }));

  let releaseBatch, batchEntered;
  const holdBatch = new Promise(r => { releaseBatch = r; });
  const batchReady = new Promise(r => { batchEntered = r; });
  let firstCall = true;
  const manager = createExports({
    captions: async () => {
      if (firstCall) {
        firstCall = false;
        batchEntered();
        await holdBatch;
      }
      return { cues: [{ startMs: 0, durMs: 1000, text: 'hello' }], style: parseFilmSubtitleStyle(null) };
    },
  });

  const project = { id: 'lane-proj', name: 'Lane Test', path: root };
  const snap = manager.startSnapshot(project, { kind: 'nle', format: 'jianying', media: 'link', folder: batchFolder });
  await batchReady;
  assert.equal(snap.internal, true);

  const interactive = manager.start(project, { kind: 'subtitles', format: 'srt' });
  assert.equal(interactive.status, 'running', 'interactive job must start immediately despite running internal batch job');
  const doneInteractive = await waitJob(manager, project.id, interactive.id);
  assert.equal(doneInteractive.status, 'done', doneInteractive.error);

  releaseBatch();
  await manager.stopAll();
});
