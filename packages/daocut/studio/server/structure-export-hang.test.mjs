import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { filmHtml, readFilmFile } from '../../src/film-doc.mjs';
import { createStructureBatchExports } from './structure-batch-exports.mjs';
import { probeSource } from './nle.mjs';
import { captureStructureExport, materializeStructureExport } from './structure-export-snapshot.mjs';
import { materializeCombinedExport } from './structure-export-combined.mjs';
import { ensureStructureDraft } from './structure-drafts.mjs';

const testRoot = resolve(import.meta.dirname, '../../../../.tmp/export-hang-tests');

test('cancelling an active export aborts materialize signal, unblocks queue tail, and reports materialize progress', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'batch-'));
  t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const projectRoot = join(scratch, 'project');
  const outputRoot = join(scratch, 'exports');
  await mkdir(join(projectRoot, '.film'), { recursive: true });
  await mkdir(outputRoot, { recursive: true });
  await writeFile(join(projectRoot, '.film/id'), 'proj-hang-1\n');

  const project = { id: 'proj-hang-1', name: '导出测试工程', path: projectRoot };
  const revision = 'a'.repeat(64);
  const plan = {
    id: 'plan-1',
    version: 1,
    speed: 1,
    durationMs: 10_000,
    scope: { intervalId: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 0, endMs: 10_000 },
    clips: [{ sourceId: 'src-1', startMs: 0, endMs: 10_000, text: '测试片段', roles: ['hook'], coreIds: ['c1'] }],
  };

  let firstAborted = false;
  let releaseFirst;
  const firstEntered = new Promise((r) => { releaseFirst = r; });
  let secondRan = false;
  const progressSeen = [];

  const exportsApi = {
    jobs: [],
    list(projectId) { return this.jobs.filter((j) => j.project === projectId); },
    cancel(jobId) {
      const job = this.jobs.find((j) => j.id === jobId);
      if (job) job.status = 'cancelled';
    },
    startSnapshot(proj, input) {
      const job = { id: `job-${this.jobs.length + 1}`, project: proj.id, status: 'done', progress: 1, outputs: [join(input.folder, 'draft_info.json')] };
      this.jobs.push(job);
      return job;
    },
  };

  let materializeCall = 0;
  const manager = createStructureBatchExports({
    plans: {
      status: async (_path, req) => ({
        status: 'complete',
        context: { visibility: 'local' },
        taskKey: req.taskKey,
        plans: [plan],
      }),
    },
    exports: exportsApi,
    outputRoot,
    pollMs: 10,
    capture: async (_proj, { itemRoot }) => {
      await mkdir(itemRoot, { recursive: true });
      return { root: itemRoot, revision, origin: 'public', fps: 30, media: [] };
    },
    materialize: async (snapshot, { signal, onProgress }) => {
      materializeCall++;
      if (materializeCall === 1) {
        onProgress?.(0.5);
        const listBefore = await manager.list(project);
        progressSeen.push(listBefore.batches[0]?.items[0]?.progress);
        releaseFirst();
        await new Promise((_res, rej) => {
          signal.addEventListener('abort', () => {
            firstAborted = true;
            rej(Object.assign(new Error('已取消'), { name: 'AbortError', code: 'ABORT_ERR' }));
          }, { once: true });
        });
      }
      onProgress?.(1);
      secondRan = true;
      return { ...snapshot, exportRoot: snapshot.root };
    },
  });
  t.after(() => manager.stop());

  const b1 = await manager.create(project, {
    requestId: 'batch_req_hang_001',
    taskKey: 'b'.repeat(64),
    planIds: ['plan-1'],
  });

  await firstEntered;
  assert.ok(progressSeen.some((p) => typeof p === 'number' && p > 0 && p <= 0.85), `expected materialize progress > 0, got ${JSON.stringify(progressSeen)}`);

  const cancelled = await manager.cancel(project, b1.id);
  assert.equal(cancelled.status, 'cancelled');
  await manager.wait(project, b1.id);
  assert.equal(firstAborted, true, 'abort signal must reach running materialize immediately');

  const b2 = await manager.create(project, {
    requestId: 'batch_req_hang_002',
    taskKey: 'b'.repeat(64),
    planIds: ['plan-1'],
  });
  const done2 = await manager.wait(project, b2.id);
  assert.equal(secondRan, true, 'subsequent batch must not hang behind cancelled batch');
  assert.equal(done2.status, 'complete');
});

test('probeSource respects pre-aborted signal immediately', async () => {
  const ac = new AbortController();
  ac.abort();
  const facts = await probeSource('D:/does-not-exist/clip.mp4', true, { signal: ac.signal, timeoutMs: 50 });
  assert.deepEqual(facts, {});
});

test('v1 materializeStructureExport respects abort signal and copyFileAbortable works when not aborted', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'v1-abort-'));
  t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const snapRoot = join(scratch, 'snap');
  const mediaRoot = join(scratch, 'media');
  const sourcePath = join(scratch, 'source.mp4');
  const payload = Buffer.alloc(8192, 7);
  await mkdir(join(snapRoot, '.film'), { recursive: true });
  await writeFile(sourcePath, payload);
  const info = await stat(sourcePath);
  const sourceHash = createHash('sha256').update(payload).digest('hex');

  const filmPath = join(snapRoot, 'film.html');
  const filmBytes = Buffer.from('<!doctype html><video src="assets/source.mp4"></video>');
  await writeFile(filmPath, filmBytes);
  const snapshot = {
    version: 1,
    root: snapRoot,
    revision: 'c'.repeat(64),
    origin: 'public',
    files: [{ path: 'film.html', sha256: createHash('sha256').update(filmBytes).digest('hex'), size: filmBytes.length }],
    media: [{
      assetPath: 'assets/source.mp4',
      sourcePath,
      sha256: sourceHash,
      identity: { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, ino: info.ino, dev: info.dev },
    }],
  };
  await writeFile(join(snapRoot, '.film/structure-export-snapshot.json'), JSON.stringify(snapshot));

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => materializeStructureExport(snapshot, { mediaRoot, signal: aborted.signal }),
    { name: 'AbortError', code: 'ABORT_ERR' },
  );
  assert.deepEqual(await readdir(scratch).then(items => items.includes('media')), false);

  const active = new AbortController();
  const result = await materializeStructureExport(snapshot, { mediaRoot, signal: active.signal });
  assert.equal(result.frozenMedia.length, 1);
  assert.equal(result.frozenMedia[0].sha256, sourceHash);
});

test('materializeCombinedExport aborts cleanly after materialize cancellation without partial combined output', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'combined-abort-'));
  t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const combinedRoot = join(scratch, 'combined');
  const partRoot = join(combinedRoot, '001');
  await mkdir(partRoot, { recursive: true });
  const partRevision = 'd'.repeat(64);
  const gapSeconds = 1;
  const revision = createHash('sha256').update(JSON.stringify({ revisions: [[partRoot, partRevision]], gapSeconds })).digest('hex');
  const snapshot = {
    kind: 'combined',
    root: combinedRoot,
    parts: [{ root: partRoot, revision: partRevision, fps: 30, origin: 'public' }],
    gapSeconds,
    revision,
    fps: 30,
    origin: 'public',
  };

  const ac = new AbortController();
  await assert.rejects(
    () => materializeCombinedExport(snapshot, {
      signal: ac.signal,
      materialize: async (part) => {
        ac.abort();
        return { ...part, exportRoot: partRoot };
      },
    }),
    { name: 'AbortError', code: 'ABORT_ERR' },
  );
  const entries = await readdir(combinedRoot);
  assert.deepEqual(entries, ['001']);
});

test('v11 multi-interval (__all__) draft and export snapshot support cross-interval clips, parallel cutting, and shared caches', { timeout: 60000 }, async (t) => {
  await mkdir(testRoot, { recursive: true });
  const scratch = await mkdtemp(join(testRoot, 'multi-interval-'));
  t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const projectRoot = join(scratch, 'project');
  await mkdir(join(projectRoot, '.film'), { recursive: true });
  await mkdir(join(projectRoot, 'assets'), { recursive: true });
  const mediaPath = join(projectRoot, 'assets/live.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x96:r=25:d=8',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', mediaPath,
  ], { windowsHide: true });

  await writeFile(join(projectRoot, '.film/id'), 'proj-v11-multi\n');
  await writeFile(join(projectRoot, 'film.html'), filmHtml({ stage: { w: 128, h: 96 }, tracks: [] }));
  await writeFile(join(projectRoot, '.film/product-analysis.json'), JSON.stringify({
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 8000 }],
    products: [{ id: 'p1', name: '豆浆', sourceIds: ['s1'] }],
    intervals: [
      { id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 2500 },
      { id: 'i2', sourceId: 's1', productId: 'p1', startMs: 5000, endMs: 7500 },
    ],
    candidates: [],
  }));

  const multiPlan = {
    id: 'plan-v11-all',
    version: 'ai-structure-plans-v11',
    speed: 1,
    durationMs: 3000,
    scope: { sourceId: 's1', productId: 'p1', intervalId: '__all__', startMs: 0, endMs: 7500 },
    clips: [
      { sourceId: 's1', intervalId: 'i1', startMs: 500, endMs: 2000, text: '豆浆第一段开场', roles: ['hook'], coreIds: [] },
      { sourceId: 's1', intervalId: 'i2', startMs: 5500, endMs: 7000, text: '豆浆返场补价格', roles: ['price'], coreIds: ['c1'] },
    ],
  };

  // Out-of-interval clip (in gap 2500..5000) must be rejected by both draft and snapshot capture.
  const badPlan = {
    ...multiPlan,
    id: 'plan-v11-bad',
    clips: [
      { sourceId: 's1', intervalId: 'i1', startMs: 500, endMs: 2000, text: 'ok', roles: ['hook'], coreIds: [] },
      { sourceId: 's1', intervalId: 'i2', startMs: 3000, endMs: 4500, text: 'gap', roles: ['price'], coreIds: [] },
    ],
  };
  await assert.rejects(() => ensureStructureDraft(projectRoot, { parentProjectId: 'proj-v11-multi', plan: badPlan }), /商品讲解段/);
  await assert.rejects(() => captureStructureExport({ id: 'proj-v11-multi', path: projectRoot }, { plan: badPlan, itemRoot: join(scratch, 'bad-snap') }), /片段边界/);

  // Public capture + parallel materialization with shared factsCache & verifiedSources
  const mediaRoot = join(scratch, 'media');
  const captureCache = { sampledHashes: new Map(), derivedTranscripts: new Map() };
  const snap1 = await captureStructureExport({ id: 'proj-v11-multi', path: projectRoot }, { plan: multiPlan, itemRoot: join(scratch, 'snap-1'), captureCache });
  const factsCache = new Map();
  const verifiedSources = new Map();
  const mat1 = await materializeStructureExport(snap1, { mediaRoot, mediaCache: new Map(), factsCache, verifiedSources });
  assert.equal(factsCache.size, 1, 'shared factsCache deduplicates probeSource per unique source');
  assert.equal(verifiedSources.size, 1, 'shared verifiedSources deduplicates mediaContentHash per source');
  const outFilm = readFilmFile(await readFile(join(mat1.exportRoot, 'film.html'), 'utf8')).value;
  assert.deepEqual(outFilm.tracks[0].clips.map(c => c.src), ['assets/selected-1.mp4', 'assets/selected-2.mp4']);
  assert.deepEqual(outFilm.tracks[0].clips.map(c => c.time), [[0, 1.5], [0, 1.5]]);

  // Private draft creation for __all__ plan also succeeds
  const draft = await ensureStructureDraft(projectRoot, { parentProjectId: 'proj-v11-multi', plan: multiPlan });
  assert.equal(draft.meta.scope.intervalId, '__all__');

  // Even with populated verifiedSources cache, file stat tampering is caught immediately
  const snap2 = await captureStructureExport({ id: 'proj-v11-multi', path: projectRoot }, { plan: multiPlan, itemRoot: join(scratch, 'snap-2') });
  await appendFile(mediaPath, 'tampered');
  await assert.rejects(() => materializeStructureExport(snap2, { mediaRoot, mediaCache: new Map(), factsCache, verifiedSources }), /发生变化/);
});
