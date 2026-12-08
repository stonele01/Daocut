import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startStudio } from './server.mjs';
import { captureCombinedExport, COMBINED_PLAN_GAP_SECONDS, materializeCombinedExport } from './structure-export-combined.mjs';
import { readExportHistory, recordPlanExports, STRUCTURE_EXPORT_HISTORY_FILE, summarizeExportHistory } from './structure-export-history.mjs';
import { ensureStructureDraft } from './structure-drafts.mjs';
import { openProject } from './projects.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { confirmProductTranscript } from './product-transcription.mjs';
import { createLiveAnalysis } from './live-analysis.mjs';
import { AI_STRUCTURE_VERSION } from './ai-structure.mjs';
import { writeProjectFilm } from './film.mjs';
import { readFilmFile } from '../../src/film-doc.mjs';

const tmpRoot = resolve(import.meta.dirname, '../../../../.tmp/verify-0293/tests');

function withIsolatedEnv(scratch, fn) {
  const keys = ['DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_SHARED_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_EXPORTS', 'DAOCUT_TRASH_DIR', 'DAOCUT_NO_UPDATE_CHECK', 'OPENFILM_HOME', 'OPENFILM_LIBRARY', 'OPENFILM_EXPORTS', 'TEMP', 'TMP'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  Object.assign(process.env, {
    DAOCUT_HOME: join(scratch, 'home'),
    DAOCUT_STUDIO_HOME: join(scratch, 'studio'),
    DAOCUT_SHARED_HOME: join(scratch, 'shared'),
    DAOCUT_LIBRARY: join(scratch, 'library'),
    DAOCUT_EXPORTS: join(scratch, 'exports'),
    DAOCUT_TRASH_DIR: join(scratch, 'trash'),
    DAOCUT_NO_UPDATE_CHECK: '1',
    TEMP: join(scratch, 'tmp'),
    TMP: join(scratch, 'tmp'),
  });
  delete process.env.OPENFILM_HOME;
  delete process.env.OPENFILM_LIBRARY;
  delete process.env.OPENFILM_EXPORTS;
  return Promise.resolve().then(fn).finally(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

test('0.2.93 cold-start optimization: default GET /api/projects and whole-live/status skip deep scans', { timeout: 60000 }, async () => {
  await mkdir(tmpRoot, { recursive: true });
  const scratch = await mkdtemp(join(tmpRoot, 'cold-'));
  await Promise.all(['home', 'studio', 'shared', 'library', 'exports', 'trash', 'tmp'].map(d => mkdir(join(scratch, d), { recursive: true })));

  let studio;
  try {
    await withIsolatedEnv(scratch, async () => {
      studio = await startStudio({ port: 0, openBrowser() {}, authorizeTask: async () => {} });
      const api = async (path, method = 'GET', body) => {
        const res = await fetch(`${studio.origin}${path}`, {
          method,
          headers: { 'x-studio-key': studio.key, ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const data = await res.json();
        assert.equal(res.status, 200, `${path}: ${JSON.stringify(data)}`);
        return data;
      };

      const created = [];
      for (let i = 0; i < 10; i++) {
        const p = join(scratch, 'library', `proj-${i}`);
        const { project } = await api('/api/projects', 'POST', { path: p, name: `工程 ${i}` });
        await mkdir(join(p, '.film'), { recursive: true });
        await writeFile(join(p, '.film/product-analysis.json'), JSON.stringify({
          version: 1,
          sources: [{ id: 's1', assetPath: 'assets/a.mp4', durationMs: 20000 }],
          products: [{ id: `p${i}`, name: `商品 ${i}`, sourceIds: ['s1'] }],
          intervals: [{ id: `iv${i}`, sourceId: 's1', productId: `p${i}`, startMs: 0, endMs: 20000 }],
          candidates: [],
        }));
        created.push(project);
      }

      const fastList = await api('/api/projects');
      assert.equal(fastList.projects.length, 10);
      assert.ok(fastList.projects.every(p => p.overview === undefined), 'default /api/projects must omit overview');

      const fullList = await api('/api/projects?includeOverview=1');
      assert.equal(fullList.projects.length, 10);
      assert.ok(fullList.projects.every(p => p.overview && p.overview.productsWithoutFirstPlan === 1));

      const firstId = created[0].id;
      const fastStatus = await api(`/api/projects/${firstId}/whole-live/status`);
      assert.equal(fastStatus.status, 'idle');
      assert.equal(fastStatus.existing, undefined, 'default whole-live/status skips inspectExisting scan');

      const fullStatus = await api(`/api/projects/${firstId}/whole-live/status?includeExisting=1`);
      assert.equal(fullStatus.existing?.productCount, 1);
      assert.equal(fullStatus.existing?.intervalCount, 1);

      const inspected = await api(`/api/projects/${firstId}/whole-live/inspect`);
      assert.equal(inspected.productCount, 1);
    });
  } finally {
    await studio?.close();
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
});

test('0.2.93 combined Jianying export gap is 5 seconds (5x) while keeping 1s snapshot backward compatibility', { timeout: 60000 }, async () => {
  assert.equal(COMBINED_PLAN_GAP_SECONDS, 5);
  await mkdir(tmpRoot, { recursive: true });
  const scratch = await mkdtemp(join(tmpRoot, 'gap-'));
  try {
    const media = join(scratch, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=96x160:rate=10:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', media,
    ], { windowsHide: true });

    const makePart = async (dir) => {
      await mkdir(join(dir, 'assets'), { recursive: true });
      await writeFile(join(dir, 'assets/clip.mp4'), await readFile(media));
      await writeProjectFilm(dir, {
        stage: { w: 96, h: 160 },
        tracks: [{ clips: [{ id: 'c1', src: 'assets/clip.mp4', at: 0, time: [0, 3] }] }],
      });
    };

    const batchRoot = join(scratch, 'batch-5s');
    const part1 = join(batchRoot, '001');
    const part2 = join(batchRoot, '002');
    await makePart(part1);
    await makePart(part2);

    const snapshot = await captureCombinedExport({ path: scratch }, {
      selected: [{ plan: { id: 'p1' }, ordinal: 1 }, { plan: { id: 'p2' }, ordinal: 2 }],
      itemRoot: batchRoot,
      capture: async (_proj, { itemRoot }) => ({
        root: itemRoot,
        revision: `rev-${itemRoot.split(/[\\/]/).at(-1)}`,
        fps: 30,
        origin: 'public',
      }),
    });
    assert.equal(snapshot.gapSeconds, 5);

    const materialized = await materializeCombinedExport(snapshot, {
      materialize: async (part) => part,
    });
    const film = readFilmFile(await readFile(join(materialized.exportRoot, 'film.html'), 'utf8')).value;
    assert.equal(film.tracks[0].clips.length, 2);
    assert.equal(film.tracks[0].clips[0].at ?? 0, 0);
    assert.equal(film.tracks[0].clips[1].at, 8, 'plan 2 starts at plan1(3s) + gap(5s) = 8s');

    // Legacy 1s gap compatibility
    const legacyRoot = join(scratch, 'batch-1s');
    const l1 = join(legacyRoot, '001');
    const l2 = join(legacyRoot, '002');
    await makePart(l1);
    await makePart(l2);
    const legacyParts = [
      { root: l1, revision: 'rev-1', fps: 30, origin: 'public' },
      { root: l2, revision: 'rev-2', fps: 30, origin: 'public' },
    ];
    const legacyRev = createHash('sha256').update(JSON.stringify({ revisions: legacyParts.map(p => [p.root, p.revision]), gapSeconds: 1 })).digest('hex');
    const legacyOut = await materializeCombinedExport({ kind: 'combined', root: legacyRoot, parts: legacyParts, gapSeconds: 1, revision: legacyRev, fps: 30 }, {
      materialize: async (part) => part,
    });
    const legacyFilm = readFilmFile(await readFile(join(legacyOut.exportRoot, 'film.html'), 'utf8')).value;
    assert.equal(legacyFilm.tracks[0].clips[1].at, 4, 'legacy 1s snapshot still places plan 2 at 3s + 1s = 4s');
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
});

test('0.2.93 exportHistory atomic store, batch/direct recording, and API endpoints', { timeout: 60000 }, async () => {
  await mkdir(tmpRoot, { recursive: true });
  const scratch = await mkdtemp(join(tmpRoot, 'hist-'));
  await Promise.all(['home', 'studio', 'shared', 'library', 'exports', 'trash', 'tmp'].map(d => mkdir(join(scratch, d), { recursive: true })));

  let studio;
  try {
    // 1) Unit test atomic concurrent writes, dedup, malformed resilience
    const unitRoot = join(scratch, 'unit-proj');
    await mkdir(join(unitRoot, '.film'), { recursive: true });
    await writeFile(join(unitRoot, STRUCTURE_EXPORT_HISTORY_FILE), '{corrupted-json');
    const fallbackDoc = await readExportHistory(unitRoot);
    assert.deepEqual(fallbackDoc, { version: 1, plans: {} });

    await Promise.all([
      recordPlanExports(unitRoot, [
        { id: 'r1', planId: 'plan-a', exporterName: '张三', exporterAccount: 'zhangsan', exportedAt: '2026-11-25T08:00:00.000Z', method: 'jianying-batch-separate', methodLabel: '剪映草稿' },
      ]),
      recordPlanExports(unitRoot, [
        { id: 'r2', planId: 'plan-a', exporterName: '李四', exporterAccount: 'lisi', exportedAt: '2026-11-25T09:30:00.000Z', method: 'video', methodLabel: '导出成片' },
        { id: 'r1', planId: 'plan-a', exporterName: '张三', exportedAt: '2026-11-25T08:00:00.000Z', method: 'jianying-batch-separate', methodLabel: '剪映草稿' },
      ]),
    ]);
    const summary = summarizeExportHistory(await readExportHistory(unitRoot), ['plan-a', 'plan-b']);
    assert.equal(summary['plan-a'].count, 2);
    assert.equal(summary['plan-a'].latest.exporterName, '李四');
    assert.equal(summary['plan-b'], undefined);

    // 2) Server integration: batch export & direct draft export record history via getCompanyUser
    await withIsolatedEnv(scratch, async () => {
      let currentUser = { id: 'u-1', username: 'alice', name: '爱丽丝' };
      const modelIdentity = { provider: 'deepseek', endpoint: 'https://api.deepseek.com/responses', model: 'deepseek-chat' };
      const modelClient = async (req) => {
        if (req.purpose === 'curated-composition') {
          const parsed = JSON.parse(req.input);
          const byCue = idx => parsed.units.find(u => Array.isArray(u.cueRange) && u.cueRange[0] === idx)?.id;
          return {
            schema: AI_STRUCTURE_VERSION,
            prices: [],
            plans: [
              [byCue(0), byCue(2), byCue(3), byCue(4)],
              [byCue(1), byCue(2), byCue(3), byCue(4)],
            ].filter(seq => seq.every(Boolean)),
          };
        }
        return {
          schema: 'complete-speech-v1',
          candidates: [
            { firstCue: 0, lastCue: 0, tags: ['钩子'], subject: { kind: 'self', evidence: [0] }, opening: { group: '开1', followup: '卖点' } },
            { firstCue: 1, lastCue: 1, tags: ['钩子'], subject: { kind: 'self', evidence: [1] }, opening: { group: '开2', followup: '卖点' } },
            { firstCue: 2, lastCue: 2, tags: ['产品介绍', '卖点'], subject: { kind: 'self', evidence: [2] } },
            { firstCue: 3, lastCue: 3, tags: ['卖点'], subject: { kind: 'self', evidence: [3] } },
            { firstCue: 4, lastCue: 4, tags: ['行动指令'], subject: { kind: 'self', evidence: [4] } },
          ],
          issues: [],
        };
      };
      studio = await startStudio({
        port: 0,
        openBrowser() {},
        authorizeTask: async () => {},
        getCompanyUser: async () => currentUser,
        liveAnalysis: { modelIdentity, modelClient },
      });
      const api = async (path, method = 'GET', body) => {
        const res = await fetch(`${studio.origin}${path}`, {
          method,
          headers: { 'x-studio-key': studio.key, ...(body ? { 'content-type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const data = await res.json();
        assert.equal(res.status, 200, `${path}: ${JSON.stringify(data)}`);
        return data;
      };

      const projPath = join(scratch, 'library', 'collab-proj');
      const { project } = await api('/api/projects', 'POST', { path: projPath, name: '协同导出测试' });
      await mkdir(join(projPath, 'assets'), { recursive: true });
      execFileSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:size=96x160:rate=10:duration=28',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=28',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', join(projPath, 'assets/live.mp4'),
      ], { windowsHide: true });
      await writeFile(join(projPath, 'assets/live.vtt'), [
        'WEBVTT', '',
        '00:00:00.000 --> 00:00:05.000', '开头一吸引人', '',
        '00:00:05.000 --> 00:00:10.000', '开头二同样精彩', '',
        '00:00:10.000 --> 00:00:16.000', '核心卖点非常扎实详细说明材质', '',
        '00:00:16.000 --> 00:00:22.000', '做工细节与日常穿着体验都在线', '',
        '00:00:22.000 --> 00:00:27.000', '现在下单马上发出', '',
      ].join('\n'));
      await confirmProductTranscript(projPath, { id: 's1', assetPath: 'assets/live.mp4', durationMs: 28000 }, { durationMs: 28000, sourceConfirmed: true });
      const scope = { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 28000 };
      await writeProductAnalysis(projPath, {
        version: 1,
        sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 28000 }],
        products: [{ id: 'p1', name: '商品1', sourceIds: ['s1'] }],
        intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 28000, scopeStatus: 'confirmed' }],
        candidates: [],
      });
      await writeProjectFilm(projPath, { stage: { w: 96, h: 160 }, tracks: [{ clips: [{ id: 'f1', src: 'assets/live.mp4', at: 0, time: [0, 2] }] }] });

      const diskLive = createLiveAnalysis({ modelIdentity, modelClient });
      await diskLive.startAnalysis(projPath, { sourceId: 's1', productId: 'p1', intervalId: 'i1' });
      await diskLive.wait(projPath, 's1', 'p1', 'i1');

      const idle = await api(`/api/projects/${project.id}/structure-plans?sourceId=s1&productId=p1&intervalId=i1`);
      await api(`/api/projects/${project.id}/structure-plans/generate`, 'POST', {
        ...scope, confirmed: true, confirmationId: idle.confirmation.id,
      });
      let composed;
      for (let i = 0; i < 40; i++) {
        composed = await api(`/api/projects/${project.id}/structure-plans?sourceId=s1&productId=p1&intervalId=i1`);
        if (composed.status !== 'running') break;
        await new Promise(r => setTimeout(r, 50));
      }
      assert.equal(composed.plans.length, 2, JSON.stringify(composed.issues));
      const [plan1, plan2] = composed.plans;
      const taskKey = composed.taskKey;

      // Batch export plan1 (combined mode) as Alice
      const outDir = join(scratch, 'batch-out');
      await api(`/api/projects/${project.id}/structure-exports`, 'POST', {
        ...scope,
        taskKey,
        planIds: [plan1.id],
        requestId: 'req-batch-hist-001',
        destination: 'folder',
        folder: outDir,
        mode: 'combined',
        name: '测试批',
      });

      for (let i = 0; i < 60; i++) {
        const list = await api(`/api/projects/${project.id}/structure-exports`);
        if (list.batches[0]?.status === 'complete') break;
        await new Promise(r => setTimeout(r, 150));
      }

      const histAfterBatch = await api(`/api/projects/${project.id}/structure-export-history`);
      assert.equal(histAfterBatch.history[plan1.id]?.count, 1);
      assert.equal(histAfterBatch.history[plan1.id]?.latest.exporterName, '爱丽丝');
      assert.equal(histAfterBatch.history[plan1.id]?.latest.methodLabel, '剪映合并草稿');

      // Direct draft export for plan2 as Bob
      currentUser = { id: 'u-2', username: 'bob', name: '鲍勃' };
      const draft = await ensureStructureDraft(projPath, { parentProjectId: project.id, plan: plan2 });
      const draftProject = await openProject(draft.root);
      const expRes = await api(`/api/projects/${draftProject.id}/exports`, 'POST', { kind: 'nle', format: 'jianying', media: 'link', folder: join(scratch, 'direct-nle') });
      currentUser = { id: 'other', username: 'other', name: '另一位员工' };
      for (let i = 0; i < 60; i++) {
        const jobs = await api(`/api/projects/${draftProject.id}/exports`);
        const match = jobs.exports.find(j => j.id === expRes.export.id);
        if (match?.status === 'done') break;
        await new Promise(r => setTimeout(r, 100));
      }
      for (let i = 0; i < 20; i++) {
        const h = await api(`/api/projects/${project.id}/structure-export-history`);
        if (h.history[plan2.id]?.count === 1) break;
        await new Promise(r => setTimeout(r, 100));
      }

      const plansResp = await api(`/api/projects/${project.id}/structure-plans?sourceId=s1&productId=p1&intervalId=i1`);
      assert.equal(plansResp.exportHistory[plan1.id]?.latest.exporterName, '爱丽丝');
      assert.equal(plansResp.exportHistory[plan2.id]?.latest.exporterName, '鲍勃');
      assert.equal(plansResp.exportHistory[plan2.id]?.latest.methodLabel, '剪映草稿');
    });
  } finally {
    await studio?.close();
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
});
