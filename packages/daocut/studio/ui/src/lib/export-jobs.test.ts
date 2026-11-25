import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endedHeadline, formatFilmTime, mergeExportJobs, type ExportJob, type ExportJobStatus } from './export-jobs.ts';

test('the dialog\'s times: tenths only where the time is not a whole second', () => {
  assert.equal(formatFilmTime(7500), '0:07.5');
  assert.equal(formatFilmTime(11_500), '0:11.5');
  assert.equal(formatFilmTime(12_000), '0:12');
  assert.equal(formatFilmTime(4000), '0:04');
  assert.equal(formatFilmTime(3333), '0:03.3');
  assert.equal(formatFilmTime(59_960), '1:00');
  assert.equal(formatFilmTime(3_725_400), '1:02:05.4');
});

const job = (status: ExportJobStatus) => ({ status }) as ExportJob;
const words = (key: string) => key.replace('exportTray.', '');
const headline = (...statuses: ExportJobStatus[]) => endedHeadline(statuses.map(job), words);

test('the tray says how the exports ended: cancelled is not finished, and a mix says each part', () => {
  assert.deepEqual(headline('done', 'done'), { tone: 'ok', text: 'finished' });
  assert.deepEqual(headline('cancelled'), { tone: 'muted', text: 'cancelledOne' });
  assert.deepEqual(headline('cancelled', 'cancelled'), { tone: 'muted', text: 'cancelledAll' });
  assert.deepEqual(headline('failed'), { tone: 'err', text: 'failedOne' });
  assert.deepEqual(headline('failed', 'failed'), { tone: 'err', text: 'failedAll' });
  assert.deepEqual(headline('done', 'cancelled', 'cancelled'), { tone: 'ok', text: 'countDone, countCancelled' });
  assert.deepEqual(headline('cancelled', 'failed'), { tone: 'err', text: 'countCancelled, countFailed' });
  assert.deepEqual(headline('done', 'cancelled', 'failed'), { tone: 'err', text: 'countDone, countCancelled, countFailed' });
});

function makeJob(overrides: Partial<ExportJob> = {}): ExportJob {
  return {
    id: 'job-1',
    project: 'proj-1',
    name: 'Test',
    label: '剪映草稿',
    kind: 'nle',
    status: 'waiting',
    phase: null,
    progress: 0,
    framesDone: 0,
    framesTotal: 0,
    rate: 0,
    etaMs: null,
    encoder: null,
    outputs: [],
    bytes: null,
    alpha: null,
    at: 1000,
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

test('mergeExportJobs never downgrades running/ended jobs, keeps terminal state sticky, and preserves order', () => {
  const running = makeJob({ id: 'j1', status: 'running', phase: 'preparing', progress: 0.02, startedAt: 1010 });
  const waiting2 = makeJob({ id: 'j2', status: 'waiting', progress: 0 });
  const staleWaiting = makeJob({ id: 'j1', status: 'waiting', phase: null, progress: 0 });
  const merged = mergeExportJobs([running, waiting2], [staleWaiting]);
  assert.deepEqual(merged.map((j) => j.id), ['j1', 'j2']);
  assert.equal(merged[0]!.status, 'running');

  const done = makeJob({ id: 'j1', status: 'done', progress: 1, outputs: ['/tmp/out'], finishedAt: 2000 });
  const staleRunning = makeJob({ id: 'j1', status: 'running', phase: 'encoding', progress: 0.5 });
  const staleFailed = makeJob({ id: 'j1', status: 'failed', error: 'stale' });
  const mergedEnded = mergeExportJobs([done, waiting2], [staleRunning, staleFailed]);
  assert.equal(mergedEnded[0]!.status, 'done');
  assert.equal(mergedEnded[0]!.progress, 1);

  const sseUpdateJ2 = makeJob({ id: 'j2', status: 'running', phase: 'encoding', progress: 0.4 });
  const updatedInPlace = mergeExportJobs([done, waiting2], [sseUpdateJ2]);
  assert.deepEqual(updatedInPlace.map((j) => j.id), ['j1', 'j2']);
  assert.equal(updatedInPlace[1]!.progress, 0.4);
});
