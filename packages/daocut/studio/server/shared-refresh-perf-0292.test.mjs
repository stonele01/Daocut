import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { mediaContentHash, SAMPLED_MEDIA_IDENTITY, withMediaReferenceSnapshot } from '../../src/shared-media-reference.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { createSharedAnalysis, sharedHash } from './shared-analysis.mjs';
import { createExistingAnalysisPublication } from './existing-analysis-publication.mjs';
import { resumeSharedAnalyses } from './shared-project-open.mjs';
import { writePrefs } from './prefs.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/perf-0292');

async function isolatedFixture(t) {
  await fs.mkdir(base, { recursive: true });
  const scratch = await fs.mkdtemp(join(base, 'shared-'));
  const envNames = ['DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_SHARED_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_EXPORTS', 'DAOCUT_TRASH_DIR', 'TEMP', 'TMP'];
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

test('resumeSharedAnalyses with 20 pinned products calls catalog <= 1, skips historicalArtifact, and dedupes concurrent calls', { timeout: 60_000 }, async t => {
  const scratch = await isolatedFixture(t);
  const root = join(scratch, 'proj');
  const library = join(scratch, 'lib');
  const resultRoot = join(scratch, 'shared-results');
  await fs.mkdir(join(root, '.film', 'live-analysis'), { recursive: true });
  await fs.mkdir(join(root, '.film', 'shared-analysis'), { recursive: true });
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.mkdir(library, { recursive: true });
  await fs.mkdir(resultRoot, { recursive: true });

  const mediaFile = join(library, 'live.mp4');
  await fs.writeFile(mediaFile, Buffer.alloc(64 * 1024, 3));
  const info = await fs.stat(mediaFile);
  const sampledSha = await mediaContentHash(mediaFile, { identityKind: SAMPLED_MEDIA_IDENTITY });
  const libraryId = 'lib-shared-perf';
  const relativePath = 'live.mp4';
  const sourceId = 'src-1';

  writePrefs({
    sharedMediaLibraries: [{ id: libraryId, name: 'Perf Lib', root: library }],
    sharedAnalysis: { enabled: true, resultRoots: [{ libraryId, root: resultRoot, coordinationId: 'coord-1' }] },
  });

  await fs.writeFile(join(root, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1,
    items: {
      'assets/live.mp4': {
        libraryId, libraryName: 'Perf Lib', relativePath,
        mode: 'reference', identityKind: SAMPLED_MEDIA_IDENTITY,
        sha256: sampledSha, size: info.size, mtimeMs: info.mtimeMs,
      },
    },
  }));
  await fs.writeFile(join(root, 'film.html'), '<!doctype html><html><body></body></html>');

  const identity = { libraryId, relativePath, sha256: sampledSha, identityKind: SAMPLED_MEDIA_IDENTITY, size: info.size, durationMs: 600_000 };
  const sourceIdentityHash = sharedHash(identity);

  const products = [];
  const intervals = [];
  const liveAnalyses = {};
  const remoteRows = [];

  for (let i = 0; i < 20; i++) {
    const productId = `prod-${i}`;
    const intervalId = `int-${i}`;
    const scope = { startMs: i * 10_000, endMs: (i + 1) * 10_000 };
    const taskKey = sharedHash({ source: identity, action: 'analysis', scope });
    const dataHash = sharedHash({ cues: [{ startMs: scope.startMs, endMs: scope.endMs, text: `line-${i}` }] });
    const inputHash = sharedHash({ source: identity, action: 'analysis', scope, data: dataHash });
    const snapshot = {
      schema: 'daocut.shared-analysis.v1',
      taskKey,
      sourceIdentity: sourceIdentityHash,
      source: identity,
      action: 'analysis',
      scope,
      dataHash,
      inputHash,
      contract: null,
      payload: { candidates: [{ startMs: scope.startMs, endMs: scope.endMs, text: `line-${i}`, tags: ['卖点'], cueRange: [0, 0] }] },
    };
    const resultSha = sharedHash(snapshot);
    const result = { path: `results/${taskKey}/${resultSha}.json`, sha256: resultSha, schema: 'daocut.shared-analysis.v1' };
    const descriptor = {
      root, sourceId, libraryId, resultRoot, sourceIdentity: sourceIdentityHash, source: identity,
      action: 'analysis', scope, localScope: { intervalId, productId, ...scope },
      taskKey, familyKey: taskKey, coordinationId: 'coord-1',
      catalog: { sourceIdentity: sourceIdentityHash, action: 'analysis', scope, count: 0, provenance: { kind: 'shared-workflow-v1' } },
    };
    await fs.writeFile(join(root, '.film', 'shared-analysis', `${taskKey}.json`), JSON.stringify({
      sourceId, descriptor, coordinationId: 'coord-1', result, snapshot, status: 'complete',
    }));
    products.push({ id: productId, name: `商品-${i}`, sourceIds: [sourceId] });
    intervals.push({ id: intervalId, productId, sourceId, ...scope });
    liveAnalyses[intervalId] = { status: 'complete', sharedRef: { sha256: resultSha } };
    remoteRows.push({ taskKey, result, catalog: descriptor.catalog });
  }

  await writeProductAnalysis(root, {
    version: 1,
    sources: [{ id: sourceId, assetPath: 'assets/live.mp4', durationMs: 600_000 }],
    products,
    intervals,
    candidates: [],
  }, async () => ({ duration: 600 }));
  await fs.writeFile(join(root, '.film', 'live-analysis', `${sharedHash(sourceId)}.json`), JSON.stringify({
    version: 1, sourceId, analyses: liveAnalyses, attempts: {},
  }));

  let catalogCalls = 0;
  let historicalArtifactCalls = 0;
  const rawShared = createSharedAnalysis({
    coordinate: async (op) => {
      if (op === 'catalog') {
        catalogCalls++;
        // Small async delay to test concurrent single-flight coalescing.
        await new Promise(r => setTimeout(r, 30));
        return { results: remoteRows, coordinationId: 'coord-1' };
      }
      throw new Error(`unexpected coordinate op: ${op}`);
    },
  });
  const spiedShared = {
    ...rawShared,
    historicalArtifact: async (...args) => {
      historicalArtifactCalls++;
      return rawShared.historicalArtifact(...args);
    },
  };
  const publication = createExistingAnalysisPublication({ sharedAnalysis: spiedShared });
  publication.restoreCompositions = async (_root, _sourceId, expected) => {
    await spiedShared.history(root, { id: sourceId, assetPath: 'assets/live.mp4', durationMs: 600_000 });
    return { analysis: expected };
  };

  const t0 = performance.now();
  const [r1, r2] = await Promise.all([
    withMediaReferenceSnapshot(() => resumeSharedAnalyses(root, sourceId, publication)),
    withMediaReferenceSnapshot(() => resumeSharedAnalyses(root, sourceId, publication)),
  ]);
  const elapsedMs = Math.round(performance.now() - t0);

  assert.deepEqual(r1, r2);
  assert.equal(r1.readerRevision, 3);
  assert.equal(r1.skippedRecords, 20);
  assert.equal(r1.failedRecords, 0);
  assert.equal(catalogCalls, 1, `expected <= 1 catalog call across concurrent refresh + restoreCompositions, got ${catalogCalls}`);
  assert.equal(historicalArtifactCalls, 0, `expected 0 historicalArtifact calls for 20 present rows, got ${historicalArtifactCalls}`);
  console.log(`[perf-0292] 20-product concurrent shared refresh: ${elapsedMs}ms, catalogCalls=${catalogCalls}, historicalArtifactCalls=${historicalArtifactCalls}`);
});
