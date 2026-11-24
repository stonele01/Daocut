import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openNewSharedProject, readSharedProjectOpen, resumeSharedAnalyses } from './shared-project-open.mjs';
import { readProductRecoveryState } from './structure-plans.mjs';
import { readProductAnalysis, writeProductAnalysis } from './product-analysis.mjs';

const testRoot = resolve(import.meta.dirname, '../../../../.tmp/p1a-warning-tests');

test('shared-project-open formats multi-version warnings with product name + time range and deduplicates repeated warnings', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const root = await mkdtemp(join(testRoot, 'open-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const source = { id: 'src-1', assetPath: 'assets/live.mp4', durationMs: 300_000 };
  const product = { id: 'prod-1', name: '奶绒四件套', sourceIds: ['src-1'] };
  const interval = { id: 'int-1', productId: 'prod-1', sourceId: 'src-1', startMs: 65_000, endMs: 125_000, scopeStatus: 'confirmed' };
  await writeFile(join(root, 'film.html'), '<film></film>');
  await writeProductAnalysis(root, { version: 1, sources: [source], products: [product], intervals: [interval], candidates: [] }, () => ({ duration: 300 }));

  const scope = { startMs: 65_000, endMs: 125_000 };
  const publication = {
    catalog: async () => ({
      results: [
        { taskKey: 'a'.repeat(64), resultSha: '1'.repeat(64), action: 'analysis', scope },
        { taskKey: 'b'.repeat(64), resultSha: '2'.repeat(64), action: 'analysis', scope },
      ],
    }),
    preferredResults: async () => new Set(),
  };

  const report = await resumeSharedAnalyses(root, 'src-1', publication);
  assert.equal(report.status, 'review-required');
  assert.equal(report.skippedRecords, 2);
  assert.equal(report.warnings.length, 1, 'duplicate multi-version warning should be deduplicated');
  assert.match(report.warnings[0], /奶绒四件套 01:05–02:05/);
  assert.match(report.warnings[0], /版本/);
  assert.doesNotMatch(report.warnings[0], /已有分析记录|请刷新读取已有分析/);

  await writeFile(join(root, '.film/shared-open.json'), JSON.stringify({
    version: 1,
    sourceId: 'src-1',
    sharedRead: { status: 'opening', warnings: ['已有前置提示'] },
  }));
  const interrupted = await readSharedProjectOpen(root);
  assert.equal(interrupted.status, 'review-required');
  assert.equal(interrupted.warnings.length, 2);
  assert.match(interrupted.warnings[1], /版本.*拆品|拆品.*版本/);

  const emptyRoot = await mkdtemp(join(testRoot, 'multi-src-'));
  t.after(() => rm(emptyRoot, { recursive: true, force: true }));
  await mkdir(join(emptyRoot, 'assets'), { recursive: true });
  await writeFile(join(emptyRoot, 'assets/a.mp4'), 'video-a');
  const initialAnalysis = {
    version: 1,
    sources: [{ id: 'src-a', assetPath: 'assets/a.mp4', durationMs: 120_000 }],
    products: [],
    intervals: [],
    candidates: [],
  };
  await writeProductAnalysis(emptyRoot, initialAnalysis, () => ({ duration: 120 }));
  const expectedAnalysis = (await readProductAnalysis(emptyRoot)).analysis;
  const discoveredAnalysis = {
    ...expectedAnalysis,
    products: [{ id: 'p-a', name: '云朵盖毯', sourceIds: ['src-a'] }],
    intervals: [{ id: 'i-a', productId: 'p-a', sourceId: 'src-a', startMs: 0, endMs: 30_000 }],
  };
  const opened = await openNewSharedProject(emptyRoot, { assetPath: 'assets/a.mp4', sourceId: 'src-a', expectedAnalysis }, {
    registerSource: async () => ({ analysis: expectedAnalysis }),
    publication: {
      catalog: async () => ({
        results: [
          { taskKey: 'c'.repeat(64), resultSha: '3'.repeat(64), action: 'transcription' },
          { taskKey: 'd'.repeat(64), resultSha: '4'.repeat(64), action: 'transcription' },
          { taskKey: '0'.repeat(64), resultSha: '7'.repeat(64), action: 'discovery' },
          { taskKey: 'e'.repeat(64), resultSha: '5'.repeat(64), action: 'analysis', scope: { startMs: 0, endMs: 30_000 } },
          { taskKey: 'f'.repeat(64), resultSha: '6'.repeat(64), action: 'analysis', scope: { startMs: 0, endMs: 30_000 } },
        ],
      }),
      importResult: async () => ({ runId: 'r1' }),
      preferredResults: async () => new Set(),
    },
    discovery: {
      apply: async () => ({ analysis: discoveredAnalysis }),
    },
  });
  assert.equal(opened.status, 'review-required', JSON.stringify(opened));
  assert.ok(opened.warnings.some((w) => /转写存在 2 个历史版本/.test(w) && /版本/.test(w)), JSON.stringify(opened.warnings));
  assert.ok(opened.warnings.some((w) => /云朵盖毯 00:00–00:30 存在 2 个历史版本/.test(w) && /版本/.test(w)), JSON.stringify(opened.warnings));
});

test('readProductRecoveryState names concrete product + clock range and card actions for detached histories', async (t) => {
  await mkdir(testRoot, { recursive: true });
  const root = await mkdtemp(join(testRoot, 'recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const analysis = {
    version: 1,
    sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 240_000 }],
    products: [{ id: 'p1', name: '磨毛床笠', sourceIds: ['s1'] }],
    intervals: [
      { id: 'card-unconfirmed', productId: 'p1', sourceId: 's1', startMs: 10_000, endMs: 70_000, scopeStatus: 'pending' },
      { id: 'card-multi', productId: 'p1', sourceId: 's1', startMs: 80_000, endMs: 140_000, scopeStatus: 'confirmed' },
    ],
    scopes: [
      { id: 'hist-u1', kind: 'historical-analysis', origin: 'shared-historical', productId: 'p1', sourceId: 's1', startMs: 10_000, endMs: 70_000, confirmed: true },
      { id: 'hist-m1', kind: 'historical-analysis', origin: 'shared-historical', productId: 'p1', sourceId: 's1', startMs: 80_000, endMs: 140_000, confirmed: true },
      { id: 'hist-m2', kind: 'historical-analysis', origin: 'shared-historical', productId: 'p1', sourceId: 's1', startMs: 80_000, endMs: 140_000, confirmed: true },
    ],
    candidates: [],
  };
  const { recoveryNotices } = await readProductRecoveryState(root, analysis);
  assert.match(recoveryNotices['card-unconfirmed'].message, /磨毛床笠 00:10–01:10/);
  assert.match(recoveryNotices['card-unconfirmed'].message, /版本/);
  assert.match(recoveryNotices['card-multi'].message, /磨毛床笠 01:20–02:20/);
  assert.match(recoveryNotices['card-multi'].message, /版本/);
  for (const notice of Object.values(recoveryNotices)) {
    assert.doesNotMatch(notice.message, /待确认的已有分析|已有分析记录|请刷新读取已有分析/);
  }
});

test('runtime files contain no removed button names or stale copy', async () => {
  const files = [
    resolve(import.meta.dirname, './shared-project-open.mjs'),
    resolve(import.meta.dirname, './structure-plans.mjs'),
    resolve(import.meta.dirname, '../ui/src/components/ProjectView.tsx'),
    resolve(import.meta.dirname, '../ui/src/components/StructureWorkspace.tsx'),
  ];
  for (const file of files) {
    const content = await readFile(file, 'utf8');
    assert.doesNotMatch(content, /已有分析记录|请刷新读取已有分析/, file);
  }
});
