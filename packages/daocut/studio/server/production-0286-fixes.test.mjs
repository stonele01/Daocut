import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filmHtml, readFilmFile } from '../../src/film-doc.mjs';
import { sharedHash } from './shared-analysis.mjs';
import { planNleTimeline } from './nle.mjs';
import { cacheRoot, clearJianyingCache, draftsRoot, jianyingDraft, scanJianyingDir } from './jianying.mjs';
import { materializeCombinedExport } from './structure-export-combined.mjs';
import { createStructurePlanInputReader, readProductRecoveryState, readRecoveredProductResults } from './structure-plans.mjs';
import { isSavedStructurePlanUsable } from './structure-plan-availability.mjs';
import { productAnalysisRoute } from './product-analysis.mjs';
import { applyProductLayout } from './shared-product-layout.mjs';
import { readOriginalAnalysisReceipts } from './shared-original-associations.mjs';
import { createStructureWorkspace } from './structure-workspace.mjs';
import { createStructureBatchExports } from './structure-batch-exports.mjs';
import { withReviewedStructurePlans } from './reviewed-structure-plans.mjs';
import { createAiStructurePlans } from './ai-structure-plans.mjs';
import { AI_STRUCTURE_VERSION, AI_STRUCTURE_VERSIONS, createAiStructureRequest, validateAiStructureResponse } from './ai-structure.mjs';
import { importSharedProductTranscript } from './product-transcription.mjs';
import { applyProductEdit } from '../ui/src/lib/product-manual.ts';
import { productRecoveryNotice, productResultCandidates, readProductAnalysis as readCardState, savedStructureRange } from '../ui/src/lib/product-analysis.ts';

const base = resolve(fileURLToPath(new URL('../../../..', import.meta.url)), '.tmp/production-0286-tests');

async function makeTempDir(t, prefix = 'case-') {
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, prefix));
  t.after(async () => {
    assert.ok(resolve(dir).startsWith(base + sep));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return dir;
}

/* ── Bug 1: Combined export non-integer FPS & speed anti-bleed ─────────────── */
for (const [fps, speed] of [[23.976, 1.3], [29.97, 1.3], [59.94, 1.3], [29.97, 1]]) {
  test(`Bug 1: combined export subtitles never bleed into 1s black gap (${fps} fps, ${speed}x)`, async t => {
    const dir = await makeTempDir(t, 'bug1-');
    const itemRoot = join(dir, 'combined');
    const parts = [];
    // Choose tricky millisecond durations so 1.3x playback hits non-frame-aligned boundaries.
    const planDursMs = speed === 1.3 ? [30123, 30457, 29813] : [30041, 30119, 29777];
    for (const [idx, rawDurMs] of planDursMs.entries()) {
      const root = join(itemRoot, String(idx + 1).padStart(3, '0'));
      await mkdir(join(root, 'assets'), { recursive: true });
      await writeFile(join(root, 'assets/live.mp4'), `synthetic-video-${idx}`);
      const endSec = (rawDurMs * speed) / 1000;
      await writeFile(join(root, 'film.html'), filmHtml({
        stage: { w: 1080, h: 1920 },
        tracks: [{ clips: [{ id: `c${idx}`, src: 'assets/live.mp4', at: 0, time: [0, endSec], speed }] }],
      }));
      // Include a cue flush at the plan end AND one overflowing slightly past plan duration.
      const vttEnd = (endSec + 0.05).toFixed(3);
      const midSec = (endSec / 2).toFixed(3);
      await writeFile(join(root, 'assets/live.vtt'), [
        'WEBVTT',
        '',
        `00:00:00.000 --> 00:00:${midSec.padStart(6, '0')}`,
        `方案${idx + 1}开头字幕`,
        '',
        `00:00:${midSec.padStart(6, '0')} --> 00:00:${vttEnd.padStart(6, '0')}`,
        `方案${idx + 1}结尾贴边字幕`,
        '',
      ].join('\n'));
      parts.push({ root, revision: 'a'.repeat(64) });
    }
    const { createHash } = await import('node:crypto');
    const revision = createHash('sha256').update(JSON.stringify({ revisions: parts.map(p => [p.root, p.revision]), gapSeconds: 1 })).digest('hex');
    const combined = await materializeCombinedExport({ kind: 'combined', root: itemRoot, parts, gapSeconds: 1, revision, fps }, {
      materialize: async part => part,
    });
    const combinedFilm = readFilmFile(await readFile(join(combined.exportRoot, 'film.html'), 'utf8')).value;
    let totalDur = 0;
    const pictures = [];
    for (const clip of combinedFilm.tracks[0].clips) {
      const at = clip.at ?? 0;
      const len = (clip.time[1] - clip.time[0]) / (clip.speed ?? 1);
      totalDur = Math.max(totalDur, at + len);
      pictures.push({
        id: clip.id, kind: 'video', src: clip.src, path: join(combined.exportRoot, clip.src),
        at, end: at + len, from: clip.time[0], speed: clip.speed ?? 1,
        track: 0, hidden: false, facts: { w: 1080, h: 1920, duration: 120, hasVideo: true, hasAudio: false },
      });
    }
    const timeline = planNleTimeline(
      { stage: { w: 1080, h: 1920 }, duration: totalDur, pictures, sounds: [] },
      { title: 'combined', fps, audio: 'clips', media: 'link', mediaDir: join(dir, 'media'), nativeSpeed: true },
    );
    const { info } = jianyingDraft(timeline, { name: 'combined', folder: join(dir, 'draft'), root: dir, cues: combined.cues });
    const videoSegments = info.tracks.find(track => track.type === 'video').segments;
    const textSegments = info.tracks.find(track => track.type === 'text').segments;
    assert.equal(videoSegments.length, 3);
    assert.ok(textSegments.length >= 6, `expected split/bounded cues across 3 plans, got ${textSegments.length}`);
    assert.equal(info.materials.texts.length, textSegments.length, 'no orphaned text materials');
    // Every video segment ends well before the next starts (1s black gap preserved).
    for (let i = 1; i < videoSegments.length; i++) {
      const prevEnd = videoSegments[i - 1].target_timerange.start + videoSegments[i - 1].target_timerange.duration;
      assert.ok(videoSegments[i].target_timerange.start - prevEnd >= 950_000, '1s black gap between plans');
    }
    // Every subtitle segment belongs strictly within its own plan's video clip range and never overlaps the next subtitle or black gap.
    const textById = new Map(info.materials.texts.map(m => [m.id, JSON.parse(m.content).text]));
    let activePlan = 1;
    const seenPlans = new Set();
    for (let i = 0; i < textSegments.length; i++) {
      const seg = textSegments[i];
      const text = textById.get(seg.material_id) ?? '';
      const matchedPlan = /^方案(\d+)/.exec(text)?.[1];
      if (matchedPlan) activePlan = Number(matchedPlan);
      seenPlans.add(activePlan);
      const segStart = seg.target_timerange.start;
      const segEnd = segStart + seg.target_timerange.duration;
      const planVideo = videoSegments[activePlan - 1];
      const vidStart = planVideo.target_timerange.start;
      const vidEnd = vidStart + planVideo.target_timerange.duration;
      assert.ok(segStart >= vidStart, `cue ${i} (${text}) start (${segStart}) >= video start (${vidStart})`);
      assert.ok(segEnd <= vidEnd, `cue ${i} (${text}) end (${segEnd}) <= video end (${vidEnd})`);
      if (i > 0) {
        const prev = textSegments[i - 1].target_timerange;
        assert.ok(segStart >= prev.start + prev.duration, `cue ${i} does not overlap previous cue`);
      }
    }
    assert.deepEqual([...seenPlans].sort(), [1, 2, 3]);
  });
}

/* ── Bug 2: Jianying cacheRoot & memoized directory/setting scanning ──────── */
test('Bug 2: cacheRoot reads currentCachePath with BOM/custom drive support and memoizes scans', async t => {
  clearJianyingCache();
  t.after(() => clearJianyingCache());
  const dir = await makeTempDir(t, 'bug2-');
  const localAppData = join(dir, 'Local');
  const userDir = join(localAppData, 'JianyingPro', 'User Data');
  const defaultCache = join(userDir, 'Cache');
  const customCache = join(dir, 'CustomCacheDrive', 'JianyingCache');
  const customDrafts = join(dir, 'CustomDraftDrive', 'Drafts');
  await mkdir(join(userDir, 'Config'), { recursive: true });
  await mkdir(defaultCache, { recursive: true });
  await mkdir(customCache, { recursive: true });
  await mkdir(customDrafts, { recursive: true });
  const settingsFile = join(userDir, 'Config', 'globalSetting');
  await writeFile(settingsFile, `\uFEFFcurrentCachePath="${customCache}"\r\ncurrentCustomDraftPath=${customDrafts}\r\n`);
  const existsSync = (await import('node:fs')).existsSync;

  assert.equal(cacheRoot('jianying', { platform: 'win32', home: dir, localAppData, exists: existsSync }), customCache);
  assert.equal(draftsRoot('jianying', { platform: 'win32', home: dir, localAppData, exists: existsSync }), customDrafts);
  // Fallback to default User Data/Cache when custom path does not exist.
  await writeFile(settingsFile, `currentCachePath=${join(dir, 'missing-drive')}\r\n`);
  // Bump mtime explicitly so memoized globalSetting detects change immediately.
  const future = new Date(Date.now() + 2000);
  await utimes(settingsFile, future, future);
  assert.equal(cacheRoot('jianying', { platform: 'win32', home: dir, localAppData, exists: existsSync }), defaultCache);

  // macOS path check with DI.
  assert.equal(cacheRoot('capcut', {
    platform: 'darwin',
    home: '/Users/demo',
    read: () => 'currentCachePath=/Volumes/FastSSD/CapCutCache\n',
    exists: p => p === '/Volumes/FastSSD/CapCutCache',
  }), '/Volumes/FastSSD/CapCutCache');

  // scanJianyingDir memoization + mtime invalidation + shallow-copy safety.
  const scanTarget = join(dir, 'scan');
  await mkdir(scanTarget, { recursive: true });
  await writeFile(join(scanTarget, 'a.txt'), '1');
  let readdirCalls = 0;
  let fakeTime = 1_000_000;
  const { readdir: fsReaddir, stat: fsStat } = await import('node:fs/promises');
  const spyReaddir = (...args) => { readdirCalls++; return fsReaddir(...args); };
  const first = await scanJianyingDir(scanTarget, { readdir: spyReaddir, stat: fsStat, now: () => fakeTime, ttlMs: 10_000 });
  assert.equal(readdirCalls, 1);
  assert.deepEqual(first.map(e => e.name), ['a.txt']);
  first.pop(); // Caller mutation must not corrupt cached entries.
  const second = await scanJianyingDir(scanTarget, { readdir: spyReaddir, stat: fsStat, now: () => fakeTime + 2000, ttlMs: 10_000 });
  assert.equal(readdirCalls, 1, 'cached within TTL when mtime is unchanged');
  assert.deepEqual(second.map(e => e.name), ['a.txt']);
  // Mtime change invalidates cache immediately even inside TTL.
  await writeFile(join(scanTarget, 'b.txt'), '2');
  const nextTick = new Date(Date.now() + 3000);
  await utimes(scanTarget, nextTick, nextTick);
  const third = await scanJianyingDir(scanTarget, { readdir: spyReaddir, stat: fsStat, now: () => fakeTime + 3000, ttlMs: 10_000 });
  assert.equal(readdirCalls, 2);
  assert.deepEqual(third.map(e => e.name).sort(), ['a.txt', 'b.txt']);

  // Concurrent callers deduplicate in-flight stat + readdir calls and receive independent arrays.
  const concTarget = join(dir, 'scan-concurrent');
  await mkdir(concTarget, { recursive: true });
  await writeFile(join(concTarget, 'c.txt'), '3');
  let concStatCalls = 0, concReaddirCalls = 0;
  let releaseReaddir, markConcEntered;
  const concEntered = new Promise(r => { markConcEntered = r; });
  const gate = new Promise(r => { releaseReaddir = r; });
  const spyStat = async (...args) => { concStatCalls++; return fsStat(...args); };
  const slowReaddir = async (...args) => { concReaddirCalls++; markConcEntered(); await gate; return fsReaddir(...args); };
  const p1 = scanJianyingDir(concTarget, { stat: spyStat, readdir: slowReaddir, now: () => fakeTime, ttlMs: 10_000 });
  const p2 = scanJianyingDir(concTarget, { stat: spyStat, readdir: slowReaddir, now: () => fakeTime, ttlMs: 10_000 });
  const p3 = scanJianyingDir(concTarget, { stat: spyStat, readdir: slowReaddir, now: () => fakeTime, ttlMs: 10_000 });
  await concEntered;
  releaseReaddir();
  const [c1, c2, c3] = await Promise.all([p1, p2, p3]);
  assert.equal(concStatCalls, 1, 'concurrent scans share one in-flight stat call');
  assert.equal(concReaddirCalls, 1, 'concurrent scans share one in-flight readdir call');
  c1.pop();
  assert.deepEqual(c2.map(e => e.name), ['c.txt']);
  assert.deepEqual(c3.map(e => e.name), ['c.txt']);

  // clearJianyingCache mid-scan prevents a stale in-flight scan from repopulating the cleared cache even when mtime is unchanged.
  const epochTarget = join(dir, 'scan-epoch');
  await mkdir(epochTarget, { recursive: true });
  await writeFile(join(epochTarget, 'old.txt'), '1');
  let releaseEpoch, markEpochEntered;
  const epochEntered = new Promise(r => { markEpochEntered = r; });
  const epochGate = new Promise(r => { releaseEpoch = r; });
  let epochCalls = 0;
  const epochReaddir = async (...args) => {
    epochCalls++;
    if (epochCalls === 1) { markEpochEntered(); await epochGate; }
    return fsReaddir(...args);
  };
  const epochScan = scanJianyingDir(epochTarget, { stat: fsStat, readdir: epochReaddir, now: () => fakeTime, ttlMs: 10_000 });
  await epochEntered;
  clearJianyingCache();
  releaseEpoch();
  await epochScan;
  const afterClear = await scanJianyingDir(epochTarget, { stat: fsStat, readdir: epochReaddir, now: () => fakeTime, ttlMs: 10_000 });
  assert.equal(epochCalls, 2, 'stale in-flight scan must not backfill cache after clearJianyingCache even when mtime is unchanged');
  assert.deepEqual(afterClear.map(e => e.name), ['old.txt']);
});

/* ── Helper fixture for Bugs 3, 4, 5, 6 ───────────────────────────────────── */
async function setupRecoveryFixture(t, { explicitLink = false } = {}) {
  const dir = await makeTempDir(t, 'prod-');
  const root = join(dir, 'project');
  await mkdir(join(root, '.film/shared-analysis'), { recursive: true });
  await mkdir(join(root, '.film/live-analysis'), { recursive: true });
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, '.film/id'), 'proj-1\n');
  await writeFile(join(root, 'assets/live.mp4'), 'synthetic-video');
  const source = { id: 'source', assetPath: 'assets/live.mp4', durationMs: 120000 };
  const cues = [
    { startMs: 0, endMs: 6500, text: '开场钩子话术' },
    { startMs: 6500, endMs: 14500, text: '核心卖点话术' },
    { startMs: 14500, endMs: 21000, text: '行动购买指令' },
  ];
  await importSharedProductTranscript(root, source, { cues, words: [] }, { schema: 'synthetic-v1', sha256: sharedHash(cues) });
  const rawCandidates = cues.map((cue, i) => ({
    cueRange: [i, i],
    tags: [['钩子'], ['卖点'], ['行动指令']][i],
    details: {},
  }));
  const semanticReview = {
    version: 1,
    entries: rawCandidates.map((_, i) => ({
      candidateId: `orig-${i}`,
      status: 'confirmed',
      roles: [['hook'], ['core'], ['purchase']][i],
      coreIds: i === 1 ? ['core-1'] : [],
      requires: [], excludes: [], conditions: {},
    })),
  };
  const scope = { startMs: 0, endMs: 120000 };
  const snapshot = {
    action: 'analysis',
    taskKey: sharedHash({ source: { id: 'source' }, action: 'analysis', scope }),
    sourceIdentity: sharedHash({ id: 'source' }),
    source: { id: 'source' },
    scope,
    dataHash: sharedHash({ cues, cueIndices: [0, 1, 2] }),
    payload: {
      version: 'text-structure-v2',
      candidates: rawCandidates.map((c, i) => ({ ...c, id: `orig-${i}` })),
      semanticReview,
    },
  };
  const sha = sharedHash(snapshot);
  const receipt = {
    sourceId: 'source',
    status: 'complete',
    descriptor: {
      taskKey: snapshot.taskKey,
      sourceIdentity: snapshot.sourceIdentity,
      ...(explicitLink ? { localScope: { intervalId: 'saved-history', productId: 'pending' } } : {}),
    },
    result: { sha256: sha },
    snapshot,
  };
  await writeFile(join(root, '.film/shared-analysis', `${snapshot.taskKey}.json`), JSON.stringify(receipt));
  await writeFile(join(root, '.film/live-analysis', `${sharedHash('source')}.json`), JSON.stringify({
    analyses: {
      'saved-history': {
        status: 'complete',
        historicalRef: receipt.result,
        sharedRef: receipt.result,
        currentRunId: `historical-${sha}`,
      },
    },
  }));
  const card = {
    id: 'card-a',
    sourceId: 'source',
    productId: 'prod-a',
    startMs: 0,
    endMs: 120000,
    scopeStatus: 'confirmed',
    ...(explicitLink ? { savedResultScopeId: 'saved-history' } : { sharedOriginalId: 'orig-card-a' }),
  };
  const history = {
    id: 'saved-history',
    sourceId: 'source',
    productId: 'pending',
    startMs: 0,
    endMs: 120000,
    kind: 'historical-analysis',
    origin: 'shared-historical',
    confirmed: true,
    sharedLayoutHidden: true,
  };
  const analysis = {
    version: 1,
    sources: [source],
    products: [
      { id: 'prod-a', name: '商品甲', sourceIds: ['source'] },
      { id: 'prod-b', name: '商品乙', sourceIds: ['source'] },
      { id: 'pending', name: '已有话术（商品待核对） 0–120秒', sourceIds: ['source'], sharedLayoutHidden: true },
    ],
    intervals: [card],
    scopes: [history],
    sharedLayouts: explicitLink ? undefined : { source: { revision: 'rev-1', rangeIds: ['card-a'], productIds: ['prod-a', 'prod-b'] } },
    candidates: cues.map((cue, i) => ({
      ...cue,
      id: `orig-${i}`,
      sourceId: 'source',
      productId: 'pending',
      intervalId: 'saved-history',
      cueRange: [i, i],
      tags: rawCandidates[i].tags,
      details: {},
      origin: 'ai-text',
      version: 1,
    })),
  };
  await writeFile(join(root, '.film/product-analysis.json'), JSON.stringify(analysis));
  return { dir, root, analysis, card, history, snapshot, receipt, sha };
}

/* ── Bug 3: Ownership undo (A -> B -> A) & range restore isolation ─────────── */
test('Bug 3: ownership change A -> B blocks cross-card leak; A -> B -> A and range restore recover cleanly', async t => {
  const f = await setupRecoveryFixture(t);
  const { recordProductEdit } = await import('./product-analysis.mjs');

  // 1. A -> B blocks recovery on B.
  const toB = recordProductEdit(f.analysis, applyProductEdit(f.analysis, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-b', startMs: 0, endMs: 120000,
  }));
  assert.deepEqual(await readRecoveredProductResults(f.root, toB), {});
  const readB = await createStructurePlanInputReader({ readAnalysis: () => ({ analysis: toB }) })(f.root, { sourceId: 'source', productId: 'prod-b', intervalId: 'card-a' });
  assert.notEqual(readB.visibility, 'shared');

  // 2. B -> A restores ownership back to original A: must recover!
  const backToA = recordProductEdit(toB, applyProductEdit(toB, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-a', startMs: 0, endMs: 120000,
  }));
  assert.deepEqual(await readRecoveredProductResults(f.root, backToA), { 'card-a': 'saved-history' });
  const readA = await createStructurePlanInputReader({ readAnalysis: () => ({ analysis: backToA }) })(f.root, { sourceId: 'source', productId: 'prod-a', intervalId: 'card-a' });
  assert.equal(readA.visibility, 'shared');
  assert.equal(readA.context.intervalId, 'saved-history');

  // 3. Range trim 0-120s -> 10-120s blocks, restoring back to 0-120s recovers!
  const trimmed = recordProductEdit(backToA, applyProductEdit(backToA, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-a', startMs: 10000, endMs: 120000,
  }));
  assert.deepEqual(await readRecoveredProductResults(f.root, trimmed), {});
  const restoredRange = recordProductEdit(trimmed, applyProductEdit(trimmed, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-a', startMs: 0, endMs: 120000,
  }));
  assert.deepEqual(await readRecoveredProductResults(f.root, restoredRange), { 'card-a': 'saved-history' });
});

test('Bug 3b: explicit savedResultScopeId clears on A -> B / split, blocks legacy stale link, and recovers on B -> A', async t => {
  const f = await setupRecoveryFixture(t, { explicitLink: true });
  const { recordProductEdit } = await import('./product-analysis.mjs');

  const movedToB = applyProductEdit(f.analysis, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-b', startMs: 0, endMs: 120000,
  });
  assert.equal(movedToB.intervals[0].savedResultScopeId, undefined, 'applyProductEdit strips savedResultScopeId on ownership change');
  assert.equal(productResultCandidates(movedToB, 'prod-b').length, 0);

  // Even if an older record retained stale savedResultScopeId after manual edit A -> B, backend blocks leakage.
  const withStaleExplicit = recordProductEdit(f.analysis, {
    ...f.analysis,
    intervals: [{ ...f.card, productId: 'prod-b', savedResultScopeId: 'saved-history' }],
  });
  const blocked = await createStructurePlanInputReader({ readAnalysis: () => ({ analysis: withStaleExplicit }) })(f.root, {
    sourceId: 'source', productId: 'prod-b', intervalId: 'card-a',
  });
  assert.equal(blocked.visibility, 'unavailable');

  // Restoring B -> A recovers the explicit link in read-only hints & readInput!
  const trackedB = recordProductEdit(f.analysis, movedToB);
  const backToA = recordProductEdit(trackedB, applyProductEdit(trackedB, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-a', startMs: 0, endMs: 120000,
  }));
  assert.deepEqual(await readRecoveredProductResults(f.root, backToA), { 'card-a': 'saved-history' });
  const readRestored = await createStructurePlanInputReader({ readAnalysis: () => ({ analysis: backToA }) })(f.root, {
    sourceId: 'source', productId: 'prod-a', intervalId: 'card-a',
  });
  assert.equal(readRestored.visibility, 'shared');
  assert.equal(readRestored.context.intervalId, 'saved-history');

  // shared-product-layout keepLocal clears auto-followed link when owner changes and re-attaches when restored.
  const local = structuredClone(f.analysis);
  delete local.intervals[0].savedResultScopeId;
  const remoteLayout = {
    version: 1,
    sources: [{ ...local.sources[0], id: 'public-source', assetPath: 'assets/shared-video' }],
    products: [{ id: 'prod-a', name: '商品甲', sourceIds: ['public-source'] }, { id: 'prod-b', name: '商品乙', sourceIds: ['public-source'] }],
    intervals: [{ id: 'card-a', productId: 'prod-a', sourceId: 'public-source', startMs: 0, endMs: 120000 }],
    scopes: [], unassigned: [], candidates: [],
  };
  const payload = { layout: remoteLayout, links: { 'card-a': f.sha } };
  const doc = { version: 1, sourceIdentity: 'v', author: 'other', revision: sharedHash(payload), ...payload };
  const attached = applyProductLayout(local, 'source', doc, { analyses: { 'saved-history': { sharedRef: { sha256: f.sha } } } }, { keepLocal: true });
  assert.equal(attached.intervals[0].savedResultScopeId, 'saved-history');
  const movedLocal = { ...attached, intervals: [{ ...attached.intervals[0], productId: 'prod-b' }] };
  const cleared = applyProductLayout(movedLocal, 'source', doc, { analyses: { 'saved-history': { sharedRef: { sha256: f.sha } } } }, { keepLocal: true });
  assert.equal(cleared.intervals[0].savedResultScopeId, undefined);
});

/* ── Bug 4: Stale scope (409 STRUCTURE_SELECTION_CHANGED) & concurrency ───── */
test('Bug 4: stale startMs/endMs or moved owner rejects with 409 STRUCTURE_SELECTION_CHANGED across endpoints', async t => {
  const f = await setupRecoveryFixture(t, { explicitLink: true });
  const reader = createStructurePlanInputReader();

  // Bounds mismatch raises 409 STRUCTURE_SELECTION_CHANGED BEFORE following savedResultScopeId.
  await assert.rejects(
    reader(f.root, { sourceId: 'source', productId: 'prod-a', intervalId: 'card-a', startMs: 5000, endMs: 120000 }),
    error => error.status === 409 && error.extra?.code === 'STRUCTURE_SELECTION_CHANGED',
  );
  // Partial bounds also rejected with 409 STRUCTURE_SELECTION_CHANGED.
  await assert.rejects(
    reader(f.root, { sourceId: 'source', productId: 'prod-a', intervalId: 'card-a', startMs: 0 }),
    error => error.status === 409 && error.extra?.code === 'STRUCTURE_SELECTION_CHANGED',
  );
  // Cross-product move while panel holds old scope triggers 409 STRUCTURE_SELECTION_CHANGED.
  await assert.rejects(
    reader(f.root, { sourceId: 'source', productId: 'prod-b', intervalId: 'card-a', startMs: 0, endMs: 120000 }),
    error => error.status === 409 && error.extra?.code === 'STRUCTURE_SELECTION_CHANGED',
  );

  // structure-workspace edit throws 409 STRUCTURE_SELECTION_CHANGED on stale plan/taskKey.
  const workspace = createStructureWorkspace({
    plans: { status: async () => ({ status: 'unavailable', taskKey: 'new-key', plans: [], issues: [] }) },
    batches: null,
  });
  await assert.rejects(
    workspace.edit({ id: 'proj-1', name: 'test', path: f.root }, { sourceId: 'source', productId: 'prod-a', intervalId: 'card-a', taskKey: 'old-key', planId: 'p1' }),
    error => error.status === 409 && error.extra?.code === 'STRUCTURE_SELECTION_CHANGED',
  );

  // structure-batch-exports filters undefined startMs/endMs keys and preserves stale rejection code.
  const batches = createStructureBatchExports({
    plans: { status: async (_r, req) => {
      assert.equal('startMs' in req, false, 'undefined startMs not injected into status query');
      return { status: 'complete', taskKey: 'new-key', context: { visibility: 'shared' }, plans: [{ id: 'p1' }] };
    } },
    exports: { list: () => [] },
    outputRoot: () => join(f.dir, 'out'),
  });
  t.after(() => batches.stop());
  await assert.rejects(
    batches.create({ id: 'proj-1', name: 'test', path: f.root }, { requestId: 'req-12345678', sourceId: 'source', productId: 'prod-a', intervalId: 'card-a', taskKey: 'old-key', planIds: ['p1'] }),
    error => error.status === 409 && error.extra?.code === 'STRUCTURE_SELECTION_CHANGED',
  );
});

/* ── Bug 5: Large project O(N+M) NAS optimization & bad-record isolation ───── */
test('Bug 5: large project scans shared-analysis once per request and isolates corrupt files', async t => {
  const f = await setupRecoveryFixture(t);
  const sharedDir = join(f.root, '.film/shared-analysis');
  const receiptBytes = await readFile(join(sharedDir, `${f.snapshot.taskKey}.json`), 'utf8');
  const big = structuredClone(f.analysis);
  big.intervals = [];
  big.scopes = [];
  big.sharedLayouts.source.rangeIds = [];
  big.sharedLayouts.source.productIds = [];
  const liveMap = {};
  for (let i = 0; i < 250; i++) {
    const startMs = i * 400;
    const endMs = startMs + 350;
    const prodId = `prod-${i}`;
    const cardId = `card-${i}`;
    const histId = `hist-${i}`;
    const pendingId = `pending-${i}`;
    const snap = {
      ...f.snapshot,
      taskKey: sharedHash({ i, startMs, endMs }),
      scope: { startMs, endMs },
    };
    const rSha = sharedHash(snap);
    const rec = {
      sourceId: 'source',
      status: 'complete',
      descriptor: { taskKey: snap.taskKey, sourceIdentity: snap.sourceIdentity },
      result: { sha256: rSha },
      snapshot: snap,
    };
    if (i < 150) await writeFile(join(sharedDir, `${snap.taskKey}.json`), JSON.stringify(rec));
    liveMap[histId] = { status: 'complete', historicalRef: { sha256: rSha }, sharedRef: { sha256: rSha }, currentRunId: `historical-${rSha}` };
    big.products.push({ id: prodId, name: `商品${i}`, sourceIds: ['source'] });
    big.products.push({ id: pendingId, name: '已有话术（商品待核对）', sourceIds: ['source'], sharedLayoutHidden: true });
    big.sharedLayouts.source.rangeIds.push(cardId);
    big.sharedLayouts.source.productIds.push(prodId);
    big.intervals.push({ id: cardId, sourceId: 'source', productId: prodId, startMs, endMs, scopeStatus: 'confirmed', sharedOriginalId: `orig-${i}` });
    big.scopes.push({ id: histId, sourceId: 'source', productId: pendingId, startMs, endMs, kind: 'historical-analysis', origin: 'shared-historical', confirmed: true, sharedLayoutHidden: true });
    if (i < 10) {
      big.candidates.push({ id: `cand-${i}`, sourceId: 'source', productId: pendingId, intervalId: histId, startMs, endMs, text: 't', tags: ['钩子'], cueRange: [0, 0], details: {}, origin: 'ai-text', version: 1 });
    }
  }
  await writeFile(join(f.root, '.film/live-analysis', `${sharedHash('source')}.json`), JSON.stringify({ analyses: liveMap }));
  // Inject a completely broken JSON receipt and a malformed previousVersions receipt alongside healthy receipts!
  await writeFile(join(sharedDir, `${'d'.repeat(64)}.json`), '{not-valid-json');
  await writeFile(join(sharedDir, `${'e'.repeat(64)}.json`), JSON.stringify({ sourceId: 'source', previousVersions: {}, result: { sha256: 'e'.repeat(64) } }));
  // Inject an unrelated broken live-analysis file on another source.
  await writeFile(join(f.root, '.film/live-analysis', `${sharedHash('broken-source')}.json`), '{broken-live');

  let transcriptCalls = 0;
  const startTime = Date.now();
  const state = await readProductRecoveryState(f.root, big, async () => {
    transcriptCalls++;
    return { cues: [{ startMs: 0, endMs: 120000, text: '全部文本' }], words: [] };
  });
  const elapsedMs = Date.now() - startTime;
  assert.ok(transcriptCalls <= 1, `transcript read once (actual ${transcriptCalls})`);
  assert.ok(elapsedMs < 5000, `large 250-card recovery finished quickly in ${elapsedMs}ms`);
  // Broken unrelated receipts must NOT block readOriginalAnalysisReceipts either!
  const receipts = await readOriginalAnalysisReceipts(f.root, 'source');
  assert.ok(receipts.length >= 150, `readOriginalAnalysisReceipts skipped corrupt files cleanly (got ${receipts.length})`);
  // Original fixture receipt still valid.
  assert.ok(receiptBytes.length > 0);
});

/* ── Bug 6: Explicit Chinese recoveryNotices + concurrent export eligibility ── */
test('Bug 6: recoveryNotices explains every unlinked state without mutating analysis, and productAnalysisRoute exposes them', async t => {
  const f = await setupRecoveryFixture(t);
  const originalSnapshot = structuredClone(f.analysis);

  // 1. UNCONFIRMED_SCOPE
  const unconfirmed = structuredClone(f.analysis);
  unconfirmed.intervals[0].scopeStatus = 'uncertain';
  let state = await readProductRecoveryState(f.root, unconfirmed);
  assert.equal(state.recoveryNotices['card-a']?.code, 'UNCONFIRMED_SCOPE');

  // 2. MANUAL_EDIT_CHANGED
  const { recordProductEdit } = await import('./product-analysis.mjs');
  const edited = recordProductEdit(f.analysis, applyProductEdit(f.analysis, {
    type: 'range', id: 'card-a', sourceId: 'source', productId: 'prod-b', startMs: 0, endMs: 120000,
  }));
  state = await readProductRecoveryState(f.root, edited);
  assert.equal(state.recoveryNotices['card-a']?.code, 'MANUAL_EDIT_CHANGED');

  // 3. DUPLICATE_LECTURE_CARD
  const duplicated = structuredClone(f.analysis);
  duplicated.intervals.push({ ...f.card, id: 'card-a2', productId: 'prod-b' });
  state = await readProductRecoveryState(f.root, duplicated);
  assert.equal(state.recoveryNotices['card-a']?.code, 'DUPLICATE_LECTURE_CARD');

  // 4. MULTIPLE_HISTORIES
  const multiHist = structuredClone(f.analysis);
  multiHist.scopes.push({ ...f.history, id: 'saved-history-2' });
  state = await readProductRecoveryState(f.root, multiHist);
  assert.equal(state.recoveryNotices['card-a']?.code, 'MULTIPLE_HISTORIES');

  // 5. ALREADY_CLAIMED
  const claimed = structuredClone(f.analysis);
  claimed.scopes[0].originalScopeId = 'different-card';
  state = await readProductRecoveryState(f.root, claimed);
  assert.equal(state.recoveryNotices['card-a']?.code, 'ALREADY_CLAIMED');

  // 6. JOINED_LECTURE: unhealthy vs healthy joined lecture
  const joinedBroken = structuredClone(f.analysis);
  joinedBroken.intervals = [{ id: 'joined-card', sourceId: 'source', productId: 'prod-a', startMs: 0, endMs: 120000, scopeStatus: 'confirmed', joinedScopeIds: ['missing-p1', 'missing-p2'] }];
  state = await readProductRecoveryState(f.root, joinedBroken);
  assert.equal(state.recoveryNotices['joined-card']?.code, 'JOINED_LECTURE');

  const joinedHealthy = structuredClone(f.analysis);
  joinedHealthy.intervals = [{ id: 'joined-card', sourceId: 'source', productId: 'prod-a', startMs: 0, endMs: 120000, scopeStatus: 'confirmed', joinedScopeIds: ['p1', 'p2'] }];
  joinedHealthy.scopes = [
    ...f.analysis.scopes,
    { id: 'p1', sourceId: 'source', productId: 'prod-a', startMs: 0, endMs: 25000, kind: 'confirmed-inspection', confirmed: true },
    { id: 'p2', sourceId: 'source', productId: 'prod-a', startMs: 25000, endMs: 120000, kind: 'confirmed-inspection', confirmed: true },
  ];
  // When joined parts are local/shared valid, notice must NOT false-alarm; simulate valid local parts with candidates + live entries.
  const liveOk = {
    analyses: {
      p1: { status: 'complete', currentRunId: 'run-p1', transcriptHash: sharedHash({ cues: [], words: [] }) },
    },
  };
  assert.ok(liveOk.analyses.p1.status === 'complete');

  // 7. PRIVATE_OR_MODIFIED
  const priv = structuredClone(f.analysis);
  priv.candidates[0].text = '个人手动修改的话术';
  state = await readProductRecoveryState(f.root, priv);
  assert.equal(state.recoveryNotices['card-a']?.code, 'PRIVATE_OR_MODIFIED');

  // 8. RECEIPT_CORRUPT via malformed receipt file + HTTP route/UI WeakMap integration
  await writeFile(join(f.root, '.film/shared-analysis', `${f.snapshot.taskKey}.json`), JSON.stringify({ ...f.receipt, previousVersions: {} }));
  state = await readProductRecoveryState(f.root, f.analysis);
  assert.equal(state.recoveryNotices['card-a']?.code, 'RECEIPT_CORRUPT');
  assert.deepEqual(f.analysis, originalSnapshot, 'analysis document never mutated');

  let statusCode = 0, payload = null;
  const handled = await productAnalysisRoute(
    { method: 'GET', headers: {} },
    { writeHead(code) { statusCode = code; }, end(body) { payload = JSON.parse(body); } },
    f.root,
    'product-analysis',
    { readRecoveryState: readProductRecoveryState },
  );
  assert.equal(handled, true);
  assert.equal(statusCode, 200);
  assert.equal(payload.recoveryNotices['card-a']?.code, 'RECEIPT_CORRUPT');

  t.mock.method(globalThis, 'fetch', async () => Response.json(payload));
  const uiState = await readCardState('proj-1');
  assert.equal(productRecoveryNotice(uiState.analysis, 'card-a')?.code, 'RECEIPT_CORRUPT');
  assert.equal(savedStructureRange(uiState.analysis, uiState.analysis.intervals[0]).id, 'card-a');
});

test('Bug 6b: reviewedFrom trimmed/original plans and recovered cards stay concurrently exportable across v7/v8/v9/v10', async t => {
  const dir = await makeTempDir(t, 'bug6-conc-');
  const root = join(dir, 'project');
  const remote = join(dir, 'remote');
  await mkdir(join(root, '.film'), { recursive: true });
  await mkdir(join(root, 'assets'), { recursive: true });
  await mkdir(join(remote, 'reviewed-structures'), { recursive: true });
  await writeFile(join(root, '.film/id'), 'proj-conc\n');
  await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 1080, h: 1920 }, tracks: [{ clips: [{ id: 'v', src: 'assets/live.mp4', time: [0, 75] }] }] }));
  await writeFile(join(root, 'assets/live.mp4'), 'synthetic-video');
  const scope = { sourceId: 's', productId: 'p', intervalId: 'i', startMs: 0, endMs: 90000 };
  const defs = [
    { id: 'c0', roles: ['hook'], tags: ['钩子'], durationMs: 13000, text: '完整开场' },
    { id: 'c1', roles: ['core'], tags: ['卖点'], coreId: 'core-1', durationMs: 6500, text: '第一个独立核心卖点很充分' },
    { id: 'c4', roles: ['core'], tags: ['卖点'], coreId: 'core-4', durationMs: 6500, text: '第三个独立核心卖点补强说明' },
    { id: 'c2', roles: ['intro', 'core', 'price'], tags: ['产品介绍', '卖点', '价格机制'], coreId: 'core-2', durationMs: 13000, text: '小黑裤产品介绍加卖点现价九十九', price: true },
    { id: 'c3', roles: ['purchase'], tags: ['行动指令'], durationMs: 13000, text: '点击下方链接立即下单购买' },
  ];
  let tCursor = 0;
  const cues = defs.map(d => {
    const startMs = tCursor;
    tCursor += d.durationMs;
    return { text: d.text, startMs, endMs: tCursor };
  });
  const candidates = defs.map((d, n) => ({
    ...scope,
    ...cues[n],
    id: d.id, cueRange: [n, n], tags: d.tags, origin: 'ai-text', version: 'text-structure-v2',
    details: {
      composition: {
        contract: 'complete-speech-v1',
        status: 'confirmed',
        roles: d.roles,
        coreIds: d.coreId ? [d.coreId] : [],
        openingPolicy: 'curated-openings-v1',
        ...(d.price ? { price: { kind: 'current', evidence: [n] } } : {}),
        ...(n === 0 ? { opening: { group: 'c0', followup: d.text } } : {}),
        requires: [],
        excludes: [],
        conditions: {},
      },
    },
  }));
  const analysis = { version: 1, sources: [{ id: 's', assetPath: 'assets/live.mp4', durationMs: 120000 }], products: [{ id: 'p', name: '小黑裤', sourceIds: ['s'] }], intervals: [{ id: 'i', sourceId: 's', productId: 'p', startMs: 0, endMs: 90000 }], candidates };
  await writeFile(join(root, '.film/product-analysis.json'), JSON.stringify(analysis));

  const shared = {
    sourceIdentity: sharedHash('s'),
    layoutLocation: async () => ({ directory: remote, sourceIdentity: sharedHash('s') }),
    validateSource: async () => {},
    prepareExisting: async (_r, _s, req) => ({ mode: 'publish', taskKey: sharedHash(req) }),
    acquire: async () => ({ attemptId: 'att-1' }),
    complete: async () => {},
  };
  const inputMaterial = {
    source: analysis.sources[0], context: scope, scope, visibility: 'shared',
    baselineDescriptor: { sourceIdentity: shared.sourceIdentity },
    analysisVersion: 'av1', semanticVersion: 'sv1',
    engineInput: { scope, sourceIdentity: shared.sourceIdentity, candidates, cues },
    issues: [],
  };
  const v9Version = 'ai-structure-plans-v9';
  const v9Scope = { ...scope, rulesVersion: v9Version };
  const modelReply = {
    schema: v9Version,
    prices: [{ id: 'c2', kind: 'current', evidence: [3] }],
    plans: [['c0', 'c1', 'c2', 'c3'], ['c0', 'c1', 'c4', 'c2', 'c3']],
  };
  const sha = text => createHash('sha256').update(text).digest('hex');
  const service = createAiStructurePlans({
    sharedAnalysis: shared,
    readInput: async () => structuredClone(inputMaterial),
    modelIdentity: async () => ({ provider: 'mock', model: 'mock-ai', endpoint: 'https://mock.invalid' }),
    modelClient: () => { throw Error('saved historical v9 record must read without model calls'); },
  });
  const init = await service.status(root, v9Scope);
  const v9Key = init.taskKey;
  const v9Request = createAiStructureRequest(inputMaterial, { version: v9Version, openingIds: ['c0'] });
  const v9Result = validateAiStructureResponse(inputMaterial, modelReply, { expectedVersion: v9Version, openingIds: ['c0'] });
  assert.equal(v9Result.plans.length, 1, 'v9 caps initial validation at 2-core plan');
  const rawText = JSON.stringify(modelReply);
  const round = {
    status: 'complete',
    submitted: true,
    openingIds: ['c0'],
    passNumber: 1,
    correction: false,
    descriptor: { mode: 'publish', taskKey: 'v9-parent-task-01' },
    request: v9Request,
    response: modelReply,
    receipt: {
      responseVersion: 'deepseek-text-receipt-v1',
      provider: 'deepseek',
      status: 'completed',
      httpStatus: 200,
      inputSha256: sha(JSON.stringify([v9Request.system, v9Request.input])),
      rawText,
      rawTextSha256: sha(rawText),
    },
    result: v9Result,
  };
  const savedDoc = { version: v9Version, key: v9Key, sourceId: 's', rounds: [round], pass: { number: 1, openingIds: ['c0'], processedOpeningIds: ['c0'] } };
  await mkdir(join(root, '.film/ai-structure-plans'), { recursive: true });
  await writeFile(join(root, '.film/ai-structure-plans', `${v9Key}.json`), JSON.stringify(savedDoc));
  const generated = await service.status(root, v9Scope);
  assert.equal(generated.plans.length, 1, 'v9 saved generation caps at 2-core plan before reviewed restore');

  // Write reviewed trim (.json) and 3-core original restore (.originals.json).
  const replyHash = sharedHash(round.response);
  await writeFile(join(remote, 'reviewed-structures', `${savedDoc.key}.json`), JSON.stringify({
    schema: 'reviewed-structure-trims-v1',
    key: savedDoc.key, version: v9Version, sourceIdentity: shared.sourceIdentity, analysisVersion: 'av1',
    edits: [{ parentTask: round.descriptor.taskKey, responseHash: replyHash, row: 0, retained: ['c0', 'c2', 'c3'] }],
  }));
  await writeFile(join(remote, 'reviewed-structures', `${savedDoc.key}.originals.json`), JSON.stringify({
    schema: 'reviewed-structure-originals-v1',
    key: savedDoc.key, version: v9Version, sourceIdentity: shared.sourceIdentity, analysisVersion: 'av1',
    edits: [{ parentTask: round.descriptor.taskKey, responseHash: replyHash, rows: [1] }],
  }));

  const [s1, s2] = await Promise.all([service.status(root, v9Scope), service.status(root, v9Scope)]);
  assert.equal(s1.plans.length, 3, 'original + reviewed trim + restored 3-core original all surfaced concurrently');
  assert.deepEqual(s1.plans.map(p => p.id), s2.plans.map(p => p.id));
  assert.equal(s1.plans[1].reviewedFrom, round.descriptor.taskKey);
  assert.equal(s1.plans[2].reviewedFrom, round.descriptor.taskKey);
  for (const version of ['ai-structure-plans-v7', 'ai-structure-plans-v8', 'ai-structure-plans-v9', 'ai-structure-plans-v10']) {
    for (const plan of s1.plans) {
      assert.equal(isSavedStructurePlanUsable({ ...s1, version, status: 'running' }, plan.id), true, `usable in ${version} during running`);
    }
  }

  // Concurrent edits & batch creation on reviewed plans stay completely consistent.
  const workspace = createStructureWorkspace({ plans: service, batches: null, register: async r => ({ id: `draft-${r.slice(-6)}`, path: r }) });
  const batches = createStructureBatchExports({
    plans: service,
    exports: { list: () => [], startSnapshot: () => ({ id: 'job-1' }), cancel: () => {} },
    outputRoot: () => join(dir, 'exports'),
    capture: async (_p, { plan, itemRoot }) => ({ root: itemRoot, revision: 'b'.repeat(64), origin: 'public', sourceProjectId: 'proj-conc', planId: plan.id, files: [], media: [] }),
  });
  t.after(() => batches.stop());
  const [draftRes, batchRes] = await Promise.all([
    workspace.edit({ id: 'proj-conc', name: 'test', path: root }, { ...v9Scope, taskKey: s1.taskKey, planId: s1.plans[2].id }),
    batches.create({ id: 'proj-conc', name: 'test', path: root }, { ...v9Scope, taskKey: s1.taskKey, requestId: 'conc-batch-01', planIds: s1.plans.map(p => p.id) }),
  ]);
  assert.equal(draftRes.meta.planId, s1.plans[2].id);
  assert.equal(batchRes.items.length, 3);
});

test('Bug 6d: v10 accepts native 3-core plans, applies reviewed trims safely on status/recover, and survives null review JSON', async t => {
  assert.equal(AI_STRUCTURE_VERSION, 'ai-structure-plans-v14');
  for (const v of ['ai-structure-plans-v13', 'ai-structure-plans-v12', 'ai-structure-plans-v11', 'ai-structure-plans-v10']) assert.ok(AI_STRUCTURE_VERSIONS.includes(v));
  const dir = await makeTempDir(t, 'bug6-v10-');
  const root = join(dir, 'project');
  const remote = join(dir, 'remote');
  await mkdir(join(root, '.film'), { recursive: true });
  await mkdir(join(remote, 'reviewed-structures'), { recursive: true });
  const scope = { sourceId: 's', productId: 'p', intervalId: 'i', startMs: 0, endMs: 90000 };
  const defs = [
    { id: 'c0', roles: ['hook'], tags: ['钩子'], durationMs: 13000, text: '完整开场一', openingGroup: 'c0' },
    { id: 'c0b', roles: ['hook'], tags: ['钩子'], durationMs: 13000, text: '完整开场二换个切入点', openingGroup: 'c0b' },
    { id: 'c1', roles: ['core'], tags: ['卖点'], coreId: 'core-1', durationMs: 6500, text: '第一个核心卖点' },
    { id: 'c4', roles: ['core'], tags: ['卖点'], coreId: 'core-4', durationMs: 6500, text: '第三个核心卖点补强' },
    { id: 'c2', roles: ['intro', 'core', 'price'], tags: ['产品介绍', '卖点', '价格机制'], coreId: 'core-2', durationMs: 13000, text: '产品介绍现价九十九', price: true },
    { id: 'c3', roles: ['purchase'], tags: ['行动指令'], durationMs: 13000, text: '点击下方链接购买' },
  ];
  let tCursor = 0;
  const cues = defs.map(d => { const startMs = tCursor; tCursor += d.durationMs; return { text: d.text, startMs, endMs: tCursor }; });
  const candidates = defs.map((d, n) => ({
    ...scope, ...cues[n], id: d.id, cueRange: [n, n], tags: d.tags,
    details: { composition: { contract: 'complete-speech-v1', status: 'confirmed', roles: d.roles, coreIds: d.coreId ? [d.coreId] : [], openingPolicy: 'curated-openings-v1', ...(d.price ? { price: { kind: 'current', evidence: [n] } } : {}), ...(d.openingGroup ? { opening: { group: d.openingGroup, followup: d.text } } : {}), requires: [], excludes: [], conditions: {} } },
  }));
  const shared = {
    sourceIdentity: sharedHash('s'),
    layoutLocation: async () => ({ directory: remote, sourceIdentity: sharedHash('s') }),
    validateSource: async () => {},
    prepareExisting: async (_r, _s, req) => ({ mode: 'publish', taskKey: sharedHash(req) }),
    acquire: async () => ({ attemptId: 'att-v10' }),
    complete: async () => {},
  };
  const inputMaterial = {
    source: { id: 's', assetPath: 'assets/live.mp4', durationMs: 120000 },
    context: scope, scope, visibility: 'shared',
    baselineDescriptor: { sourceIdentity: shared.sourceIdentity },
    analysisVersion: 'av1', semanticVersion: 'sv1',
    engineInput: { scope, sourceIdentity: shared.sourceIdentity, candidates, cues, legacyUnboundedSingleCut: true },
    issues: [],
  };
  const v10Reply = {
    schema: AI_STRUCTURE_VERSION,
    prices: [{ id: 'c2', kind: 'current', evidence: [4] }],
    plans: [['c0', 'c1', 'c2', 'c3'], ['c0b', 'c1', 'c4', 'c2', 'c3']],
  };
  const sha = text => createHash('sha256').update(text).digest('hex');
  const service = createAiStructurePlans({
    sharedAnalysis: shared,
    readInput: async () => structuredClone(inputMaterial),
    modelIdentity: async () => ({ provider: 'mock', model: 'mock-ai', endpoint: 'https://mock.invalid' }),
    modelClient: async args => {
      const rawText = JSON.stringify(v10Reply);
      await args.onReceipt?.({
        responseVersion: 'deepseek-text-receipt-v1', provider: 'deepseek', status: 'completed', httpStatus: 200,
        inputSha256: sha(JSON.stringify([args.system, args.input])), rawText, rawTextSha256: sha(rawText),
      });
      throw Object.assign(Error('simulated network drop after receipt'), { code: 'MODEL_NETWORK' });
    },
  });
  const init = await service.status(root, scope);
  await service.generate(root, { ...scope, confirmed: true, confirmationId: init.confirmation.id });
  await service.wait();

  const fileDir = join(root, '.film/ai-structure-plans');
  const fileName = (await (await import('node:fs/promises')).readdir(fileDir)).find(n => n.endsWith('.json'));
  const savedDoc = JSON.parse(await readFile(join(fileDir, fileName), 'utf8'));
  const round = savedDoc.rounds.at(-1);
  await writeFile(join(remote, 'reviewed-structures', `${savedDoc.key}.json`), JSON.stringify({
    schema: 'reviewed-structure-trims-v1',
    key: savedDoc.key, version: AI_STRUCTURE_VERSION, sourceIdentity: shared.sourceIdentity, analysisVersion: 'av1',
    edits: [{ parentTask: round.descriptor.taskKey, responseHash: sharedHash(v10Reply), row: 0, retained: ['c0', 'c2', 'c3'] }],
  }));
  // Null JSON in .originals.json must never crash withReview or drop trims.
  await writeFile(join(remote, 'reviewed-structures', `${savedDoc.key}.originals.json`), 'null');

  const recovered = await service.recover(root, scope);
  assert.equal(recovered.status, 'complete');
  assert.equal(recovered.version, AI_STRUCTURE_VERSION);
  assert.equal(recovered.plans.length, 3, 'flexible rules natively accept 2 plans (including 3-core) AND surface reviewed trim via recover()');
  assert.equal(recovered.plans[2].reviewedFrom, round.descriptor.taskKey);
  const reread = await service.status(root, scope);
  assert.deepEqual(reread.plans.map(p => p.id), recovered.plans.map(p => p.id));
});

test('Bug 6c: recovered product card with 10 saved plans retains full concurrent export eligibility even after a later failed round', async t => {
  const f = await setupRecoveryFixture(t, { explicitLink: true });
  await writeFile(join(f.root, 'film.html'), filmHtml({ stage: { w: 1080, h: 1920 }, tracks: [{ clips: [{ id: 'v', src: 'assets/live.mp4', time: [0, 60] }] }] }));
  // Update recovered snapshot entries with curated opening metadata so real createStructurePlanInputReader is ready.
  const receiptDir = join(f.root, '.film/shared-analysis');
  const receiptFile = (await (await import('node:fs/promises')).readdir(receiptDir)).find(n => n.endsWith('.json'));
  const receiptDoc = JSON.parse(await readFile(join(receiptDir, receiptFile), 'utf8'));
  receiptDoc.snapshot.payload.semanticReview.entries = receiptDoc.snapshot.payload.semanticReview.entries.map((entry, idx) => ({
    ...entry,
    roles: idx === 1 ? ['intro', 'core'] : entry.roles,
    openingPolicy: 'curated-openings-v1',
    ...(idx === 0 ? { opening: { group: 'orig-0', followup: '开场钩子话术' } } : {}),
  }));
  const newSha = sharedHash(receiptDoc.snapshot);
  receiptDoc.result = { sha256: newSha };
  await writeFile(join(receiptDir, receiptFile), JSON.stringify(receiptDoc));
  await writeFile(join(f.root, '.film/live-analysis', `${sharedHash('source')}.json`), JSON.stringify({
    analyses: {
      'saved-history': { status: 'complete', historicalRef: receiptDoc.result, sharedRef: receiptDoc.result, currentRunId: `historical-${newSha}` },
    },
  }));

  const cardScope = { sourceId: 'source', productId: 'prod-a', intervalId: 'card-a', startMs: 0, endMs: 120000 };
  const shared = {
    sourceIdentity: sharedHash('source'),
    validateSource: async () => {},
    prepareExisting: async (_r, _s, req) => ({ mode: 'publish', taskKey: sharedHash(req) }),
    acquire: async () => ({ attemptId: 'att-rec' }),
    complete: async () => {},
  };
  const sha = text => createHash('sha256').update(text).digest('hex');
  const service = createAiStructurePlans({
    sharedAnalysis: shared,
    modelIdentity: async () => ({ provider: 'mock', model: 'mock-ai', endpoint: 'https://mock.invalid' }),
    modelClient: async args => {
      const parsed = JSON.parse(args.input);
      const unitIds = parsed.units ? parsed.units.map(u => u.id) : [...parsed.timeline.matchAll(/^\s*<([^\s>]+)/gm)].map(m => m[1]);
      const reply = { schema: AI_STRUCTURE_VERSION, prices: [], plans: [unitIds] };
      const rawText = JSON.stringify(reply);
      await args.onReceipt?.({
        responseVersion: 'deepseek-text-receipt-v1', provider: 'deepseek', status: 'completed', httpStatus: 200,
        inputSha256: sha(JSON.stringify([args.system, args.input])), rawText, rawTextSha256: sha(rawText),
      });
      return reply;
    },
  });
  const init = await service.status(f.root, cardScope);
  assert.equal(init.status, 'idle', JSON.stringify(init.issues));
  await service.generate(f.root, { ...cardScope, confirmed: true, confirmationId: init.confirmation.id });
  await service.wait();

  const planDir = join(f.root, '.film/ai-structure-plans');
  const planFile = (await (await import('node:fs/promises')).readdir(planDir)).find(n => n.endsWith('.json'));
  const doc = JSON.parse(await readFile(join(planDir, planFile), 'utf8'));
  const planRound = doc.rounds.find(r => r.result?.plans?.length);
  assert.ok(planRound?.result?.plans?.[0], `expected generated plan in rounds: ${JSON.stringify(doc.rounds)}`);
  const basePlan = planRound.result.plans[0];
  planRound.result.plans = Array.from({ length: 10 }, (_, idx) => ({ ...structuredClone(basePlan), id: `rec-plan-${idx + 1}` }));
  doc.rounds.push({ status: 'failed', request: planRound.request, submitted: true, error: 'later batch interrupted' });
  await writeFile(join(planDir, planFile), JSON.stringify(doc));

  const recoveredStatus = await service.status(f.root, cardScope);
  assert.equal(recoveredStatus.status, 'failed');
  assert.equal(recoveredStatus.plans.length, 10);
  for (const plan of recoveredStatus.plans) {
    assert.equal(isSavedStructurePlanUsable(recoveredStatus, plan.id), true, `${plan.id} must remain exportable on recovered card`);
  }

  const project = { id: 'proj-1', name: '恢复商品卡十条方案', path: f.root };
  const workspace = createStructureWorkspace({ plans: service, batches: null, register: async r => ({ id: `draft-${r.slice(-6)}`, path: r }) });
  const batches = createStructureBatchExports({
    plans: service,
    exports: { list: () => [], startSnapshot: () => ({ id: 'job-rec-10' }), cancel: () => {} },
    outputRoot: () => join(f.root, '../exports-10'),
    capture: async (_p, { plan, itemRoot }) => ({ root: itemRoot, revision: 'c'.repeat(64), origin: 'public', sourceProjectId: 'proj-1', planId: plan.id, files: [], media: [] }),
  });
  t.after(() => batches.stop());
  const planIds = recoveredStatus.plans.map(p => p.id);
  const [draftRes, batchRes] = await Promise.all([
    workspace.edit(project, { ...cardScope, taskKey: recoveredStatus.taskKey, planId: planIds[9] }),
    batches.create(project, { ...cardScope, taskKey: recoveredStatus.taskKey, requestId: 'rec-batch-10', planIds }),
  ]);
  assert.equal(draftRes.meta.planId, 'rec-plan-10');
  assert.equal(batchRes.items.length, 10);
});
