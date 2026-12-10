import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { filmHtml } from '../../src/film-doc.mjs';
import { __nleCutStats, createExports } from './exports.mjs';
import { createStructureBatchExports } from './structure-batch-exports.mjs';
import { __structureExportStats } from './structure-export-media.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/export-cut-cache-tests');
const digest = (v) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');

async function fixture(t) {
  await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(join(base, 'case-'));
  const root = join(dir, 'project');
  const out = join(dir, 'exports');
  const envNames = ['DAOCUT_STUDIO_HOME', 'DAOCUT_EXPORTS', 'DAOCUT_NLE_CUT_MIN_BYTES', 'TEMP', 'TMP'];
  const saved = Object.fromEntries(envNames.map((k) => [k, process.env[k]]));
  process.env.DAOCUT_STUDIO_HOME = join(dir, 'studio');
  process.env.DAOCUT_EXPORTS = out;
  process.env.DAOCUT_NLE_CUT_MIN_BYTES = '1';
  process.env.TEMP = join(dir, 'tmp');
  process.env.TMP = process.env.TEMP;
  await Promise.all(['studio', 'exports', 'tmp', 'project/assets', 'project/.film'].map((d) => fs.mkdir(join(dir, d), { recursive: true })));
  t.after(async () => {
    for (const k of envNames) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    assert.ok(dir.startsWith(base + sep));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 }).catch(() => {});
  });
  return { dir, root, out };
}

test('batch exports populate shared nle-cut cache for subsequent overlapping batches and manual Jianying exports', { timeout: 120_000 }, async (t) => {
  const f = await fixture(t);
  const video = join(f.root, 'assets', 'live.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=25:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video,
  ], { windowsHide: true });

  const project = { id: 'shared-cut-proj', name: 'SharedCut', path: f.root };
  const scope = { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 0, endMs: 6000 };
  await fs.writeFile(join(f.root, '.film/id'), `${project.id}\n`);
  await fs.writeFile(join(f.root, '.film/settings.json'), JSON.stringify({ fps: 25 }));
  await fs.writeFile(join(f.root, 'assets/live.vtt'), 'WEBVTT\n\n00:00:00.500 --> 00:00:02.500\n共享缓存字幕一\n\n00:00:03.000 --> 00:00:05.000\n共享缓存字幕二\n');
  await fs.writeFile(join(f.root, '.film/product-analysis.json'), JSON.stringify({
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 6000 }],
    products: [{ id: 'p1', name: '商品' }],
    intervals: [{ ...scope, id: 'iv1' }],
    candidates: [],
  }));
  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 240 },
    tracks: [{
      clips: [
        { id: 'm1', src: 'assets/live.mp4', at: 0, time: [0.5, 2.5], speed: 1 },
        { id: 'm2', src: 'assets/live.mp4', at: 2, time: [3.0, 5.0], speed: 1 },
      ],
    }],
  }));

  const plans = [
    {
      id: 'plan-1', version: 'v1', scope, speed: 1, durationMs: 4000,
      clips: [
        { sourceId: 's1', startMs: 500, endMs: 2500, text: '共享缓存字幕一', roles: ['hook'], coreIds: [] },
        { sourceId: 's1', startMs: 3000, endMs: 5000, text: '共享缓存字幕二', roles: ['core'], coreIds: [] },
      ],
    },
    {
      id: 'plan-2', version: 'v1', scope, speed: 1, durationMs: 2000,
      clips: [
        { sourceId: 's1', startMs: 3000, endMs: 5000, text: '共享缓存字幕二', roles: ['core'], coreIds: [] },
      ],
    },
  ];
  const taskKey = digest(plans);
  const drafts = join(f.out, 'drafts');
  await fs.mkdir(drafts, { recursive: true });

  const exporter = createExports({ drafts: (app) => (app === 'jianying' ? drafts : null) });
  const manager = createStructureBatchExports({
    plans: { status: async () => ({ status: 'complete', taskKey, context: { ...scope, visibility: 'shared' }, plans }) },
    exports: exporter,
    outputRoot: () => f.out,
    draftsRoot: () => drafts,
  });

  // Batch 1 (cold): encodes 2 unique cuts and populates .film/cache/nle-cuts
  __structureExportStats.reset();
  const b1 = await manager.create(project, { ...scope, taskKey, planIds: ['plan-1'], requestId: randomUUID(), destination: 'jianying', folder: drafts });
  const done1 = await manager.wait(project, b1.id);
  assert.equal(done1.status, 'complete');
  assert.ok(__structureExportStats.encodes >= 2, `expected >=2 cold encodes, got ${__structureExportStats.encodes}`);

  // Batch 2 (new batch directory, overlapping cut): must hit shared nle-cuts with 0 encodes
  __structureExportStats.reset();
  const b2 = await manager.create(project, { ...scope, taskKey, planIds: ['plan-2'], requestId: randomUUID(), destination: 'jianying', folder: drafts });
  const done2 = await manager.wait(project, b2.id);
  assert.equal(done2.status, 'complete');
  assert.equal(__structureExportStats.encodes, 0);
  assert.equal(__structureExportStats.cacheHits, 1);

  // Manual Jianying export on same cuts: must hit shared nle-cuts with 0 misses and 0 encodes
  __nleCutStats.reset();
  __structureExportStats.reset();
  const mJob = exporter.start(project, { kind: 'nle', format: 'jianying', fps: 25, media: 'copy', subtitles: true });
  const mDone = await exporter.waitFor(mJob.id);
  assert.equal(mDone.status, 'done', mDone.error);
  assert.equal(__nleCutStats.misses, 0);
  assert.equal(__nleCutStats.hits, 2);
  assert.equal(__structureExportStats.encodes, 0);

  await manager.stop();
  await exporter.stopAll();
});

test('lookahead materialization isolates per-item errors and keeps strict single-active ordered dispatch', async (t) => {
  const f = await fixture(t);
  const project = { id: 'lookahead-proj', name: 'Lookahead', path: f.root };
  const scope = { sourceId: 's1', productId: 'p1', intervalId: 'iv1', startMs: 0, endMs: 10000 };
  await fs.writeFile(join(f.root, '.film/id'), project.id);
  const plans = [1, 2, 3, 4].map((i) => ({ id: `plan-${i}`, version: 1, scope, durationMs: 2000, clips: [] }));
  const taskKey = digest(plans);

  let activeJobs = 0, maxActive = 0;
  const dispatched = [], materialized = [];
  const jobs = [];
  const exportsMock = {
    startSnapshot(proj, ask) {
      activeJobs++;
      maxActive = Math.max(maxActive, activeJobs);
      dispatched.push(proj.name);
      const job = { id: `j-${dispatched.length}`, project: proj.id, status: 'running', progress: 0.5, outputs: [] };
      jobs.push(job);
      setTimeout(() => { activeJobs--; job.status = 'done'; job.progress = 1; job.outputs = [join(f.out, `${job.id}/draft_info.json`)]; }, 15);
      return { ...job };
    },
    list: (pid) => jobs.filter((j) => j.project === pid).map((j) => ({ ...j })),
    cancel() {},
  };

  const manager = createStructureBatchExports({
    plans: { status: async () => ({ status: 'complete', taskKey, context: { ...scope, visibility: 'shared' }, plans }) },
    exports: exportsMock,
    outputRoot: () => f.out,
    pollMs: 5,
    capture: async (_proj, { plan, itemRoot }) => {
      await fs.mkdir(itemRoot, { recursive: true });
      await fs.writeFile(join(itemRoot, 'film.html'), plan.id);
      return { root: itemRoot, revision: digest(plan.id), origin: 'public', sourceProjectId: project.id, planId: plan.id, fps: 30, media: [] };
    },
    materialize: async (snapshot) => {
      materialized.push(snapshot.planId);
      if (snapshot.planId === 'plan-2') throw new Error('simulated prep failure on item 2');
      return snapshot;
    },
  });

  const batch = await manager.create(project, { ...scope, taskKey, planIds: plans.map((p) => p.id), requestId: randomUUID() });
  const done = await manager.wait(project, batch.id);
  assert.equal(maxActive, 1);
  assert.equal(done.completed, 3);
  assert.equal(done.failed, 1);
  assert.equal(done.items[1].status, 'failed');
  assert.match(done.items[1].error, /simulated prep failure/);
  assert.deepEqual(dispatched, ['Lookahead_方案001', 'Lookahead_方案003', 'Lookahead_方案004']);
  assert.ok(materialized.length === 4);
  await manager.stop();
});
