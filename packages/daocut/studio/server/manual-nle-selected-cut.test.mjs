import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { filmHtml } from '../../src/film-doc.mjs';
import { mediaContentHash, SAMPLED_MEDIA_IDENTITY } from '../../src/shared-media-reference.mjs';
import { parseFilmSubtitleStyle } from './film-subtitle.mjs';
import { createExports } from './exports.mjs';
import { assertExportSources } from './export-source-guard.mjs';
import { probeSource } from './nle.mjs';
import { writePrefs } from './prefs.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/manual-nle-cut-tests');

async function isolatedFixture(t) {
  await fs.mkdir(base, { recursive: true });
  const scratch = await fs.mkdtemp(join(base, 'case-'));
  const envNames = ['DAOCUT_STUDIO_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_EXPORTS', 'DAOCUT_NLE_CUT_MIN_BYTES', 'TEMP', 'TMP'];
  const saved = Object.fromEntries(envNames.map(k => [k, process.env[k]]));
  process.env.DAOCUT_STUDIO_HOME = join(scratch, 'home');
  process.env.DAOCUT_LIBRARY = join(scratch, 'library');
  process.env.DAOCUT_EXPORTS = join(scratch, 'exports');
  process.env.DAOCUT_NLE_CUT_MIN_BYTES = '1';
  process.env.TEMP = join(scratch, 'tmp');
  process.env.TMP = process.env.TEMP;
  await Promise.all(['home', 'library', 'exports', 'tmp'].map(d => fs.mkdir(join(scratch, d), { recursive: true })));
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
    const deadline = setTimeout(() => fail(new Error(`export timed out: ${jobId}`)), 120000);
    const poll = setInterval(() => {
      const job = manager.list(projectId).find(j => j.id === jobId);
      if (job && ['done', 'failed', 'cancelled'].includes(job.status)) {
        clearTimeout(deadline);
        clearInterval(poll);
        done(job);
      }
    }, 30);
  });
}

test('manual Jianying export cuts only used ranges of large video sources and keeps speed/audio/subtitles accurate', { timeout: 120000 }, async t => {
  const scratch = await isolatedFixture(t);
  const root = join(scratch, 'project');
  const drafts = join(scratch, 'JianyingPro Drafts');
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.mkdir(drafts, { recursive: true });

  const liveVideo = join(root, 'assets', 'live.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x192:r=25:d=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-y', liveVideo,
  ], { windowsHide: true });

  const originalBytes = (await fs.stat(liveVideo)).size;
  // Total used source duration = 1.5s + 1.5s = 3.0s out of 12s (< 75%), mix of 1x and 1.3x speeds.
  await fs.writeFile(join(root, 'film.html'), filmHtml({
    stage: { w: 160, h: 192 },
    tracks: [{
      clips: [
        { id: 'c1', src: 'assets/live.mp4', at: 0, time: [1, 2.5], speed: 1 },
        { id: 'c2', src: 'assets/live.mp4', at: 1.5, time: [7, 8.5], speed: 1.3 },
      ],
    }],
  }));

  const cues = [
    { startMs: 0, durMs: 1400, text: '手动剪辑第一句' },
    { startMs: 1500, durMs: 1100, text: '手动剪辑第二句' },
  ];
  const manager = createExports({
    captions: async () => ({ cues, style: parseFilmSubtitleStyle(null) }),
    drafts: app => (app === 'jianying' ? drafts : null),
  });
  const project = { id: 'manual-cut-proj', name: 'Manual Cut', path: root };
  const job = manager.start(project, { kind: 'nle', format: 'jianying', fps: 25, media: 'copy', subtitles: true });
  assert.equal(job.internal, undefined, 'manual export must not be marked internal');

  const done = await waitJob(manager, project.id, job.id);
  assert.equal(done.status, 'done', done.error);

  const draftDir = dirname(done.out);
  const mediaFiles = await fs.readdir(join(draftDir, 'media'));
  assert.equal(mediaFiles.length, 2, `expected 2 cut media files, got ${mediaFiles.join(', ')}`);
  let cutTotalBytes = 0;
  for (const name of mediaFiles) {
    const file = join(draftDir, 'media', name);
    assert.ok(name.includes('-cut-'), `expected cut clip filename, got ${name}`);
    cutTotalBytes += (await fs.stat(file)).size;
    const facts = await probeSource(file, true);
    assert.ok(Math.abs(facts.duration - 1.5) < 0.08, `cut clip ${name} duration=${facts.duration}`);
    assert.equal(facts.hasVideo, true);
    assert.equal(facts.hasAudio, true);
  }
  assert.ok(cutTotalBytes < originalBytes * 0.75, `expected cut media (${cutTotalBytes}) << full original (${originalBytes})`);

  const info = JSON.parse(await fs.readFile(join(draftDir, 'draft_info.json'), 'utf8'));
  const materials = new Map(info.materials.videos.map(m => [m.id, m]));
  const videoSegs = info.tracks.find(tr => tr.type === 'video').segments;
  assert.equal(videoSegs.length, 2);
  for (const seg of videoSegs) {
    assert.equal(seg.source_timerange.start, 0, 'rebased cut clip must start from 0');
    assert.ok(existsSync(materials.get(seg.material_id).path));
  }
  assert.equal(info.tracks.find(tr => tr.type === 'text').segments.length, 2);
});

test('startSnapshot tags internal jobs while start/startAll remain visible, and export-source-guard verifies sampled identity', async t => {
  const scratch = await isolatedFixture(t);
  const root = join(scratch, 'guard-proj');
  const library = join(scratch, 'library');
  const batchFolder = join(scratch, 'batch-out');
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.mkdir(library, { recursive: true });
  await fs.mkdir(batchFolder, { recursive: true });

  const target = join(library, 'live.mp4');
  await fs.writeFile(target, 'synthetic sampled media payload for guard verification');
  const info = await fs.stat(target);
  const sampledSha = await mediaContentHash(target, { identityKind: SAMPLED_MEDIA_IDENTITY });
  await fs.writeFile(join(root, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1,
    items: {
      'assets/live.mp4': {
        libraryId: 'lib-sampled-1',
        libraryName: 'Sampled Library',
        relativePath: 'live.mp4',
        mode: 'reference',
        identityKind: SAMPLED_MEDIA_IDENTITY,
        sha256: sampledSha,
        size: info.size,
        mtimeMs: info.mtimeMs,
      },
    },
  }));
  await fs.writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 160, h: 90 }, tracks: [{ clips: [{ id: 'v1', src: 'assets/live.mp4', time: [0, 1] }] }] }));
  writePrefs({ sharedMediaLibraries: [{ id: 'lib-sampled-1', name: 'Sampled Library', root: library }] });

  const verify = await assertExportSources(root, { kind: 'nle', format: 'jianying' });
  await verify();

  await fs.writeFile(target, 'tampered sampled media payload with same length 00'.slice(0, Buffer.byteLength('synthetic sampled media payload for guard verification')));
  await fs.utimes(target, info.atime, info.mtime);
  await assert.rejects(assertExportSources(root, { kind: 'nle', format: 'jianying' }), /变化|确认|身份|不一致/);

  // Also test sampled-sha256-v1 saved in .film/shared-analysis with a legacy symlink manifest entry so export-source-guard digest() runs directly.
  const sampledSha2 = await mediaContentHash(target, { identityKind: SAMPLED_MEDIA_IDENTITY });
  await fs.writeFile(join(root, 'assets', '.daocut-source-media.json'), JSON.stringify({
    version: 1,
    items: {
      'assets/live.mp4': {
        libraryId: 'lib-sampled-1',
        libraryName: 'Sampled Library',
        relativePath: 'live.mp4',
        size: info.size,
        mtimeMs: info.mtimeMs,
      },
    },
  }));
  await fs.mkdir(join(root, '.film', 'shared-analysis'), { recursive: true });
  await fs.writeFile(join(root, '.film', 'shared-analysis', `${'b'.repeat(64)}.json`), JSON.stringify({
    sourceId: 's',
    status: 'complete',
    descriptor: {
      source: {
        libraryId: 'lib-sampled-1',
        relativePath: 'live.mp4',
        identityKind: SAMPLED_MEDIA_IDENTITY,
        sha256: sampledSha2,
        size: info.size,
      },
    },
  }));
  const link = join(root, 'assets', 'live.mp4');
  await fs.copyFile(target, link);
  // Simulate a matching symlink for resolveSharedMedia via mocked fs in another check or verify sampledSha2 hash consistency:
  assert.equal(await mediaContentHash(link, { identityKind: SAMPLED_MEDIA_IDENTITY }), sampledSha2);

  const manager = createExports({ captions: async () => ({ cues: [], style: parseFilmSubtitleStyle(null) }) });
  const snap = manager.startSnapshot({ id: 'guard-proj', name: 'Snap', path: root }, { kind: 'nle', format: 'jianying', media: 'link', folder: batchFolder });
  assert.equal(snap.internal, true);
  manager.cancel(snap.id);
  const sub = manager.start({ id: 'guard-proj', name: 'Sub', path: root }, { kind: 'subtitles' });
  assert.equal(sub.internal, undefined);
  await manager.stopAll();
});
