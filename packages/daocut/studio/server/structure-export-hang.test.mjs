import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createStructureBatchExports } from './structure-batch-exports.mjs';
import { probeSource } from './nle.mjs';
import { materializeStructureExport } from './structure-export-snapshot.mjs';
import { materializeCombinedExport } from './structure-export-combined.mjs';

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
