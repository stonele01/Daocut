import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { filmHtml } from '../../src/film-doc.mjs';
import { parseFilmSubtitleStyle } from './film-subtitle.mjs';
import { createExports } from './exports.mjs';
import { planDirectVideoExport } from './exports/direct-video-export.mjs';
import { probeSource } from './nle.mjs';

const base = resolve(import.meta.dirname, '../../../../.tmp/direct-video-export-tests');

async function fixture(t) {
  await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(join(base, 'case-'));
  const root = join(dir, 'project');
  const outDir = join(dir, 'exports');
  const envNames = ['DAOCUT_STUDIO_HOME', 'DAOCUT_EXPORTS', 'TEMP', 'TMP'];
  const saved = Object.fromEntries(envNames.map((k) => [k, process.env[k]]));
  process.env.DAOCUT_STUDIO_HOME = join(dir, 'studio');
  process.env.DAOCUT_EXPORTS = outDir;
  process.env.TEMP = join(dir, 'tmp');
  process.env.TMP = process.env.TEMP;
  await Promise.all(['studio', 'exports', 'tmp', 'project/assets'].map((d) => fs.mkdir(join(dir, d), { recursive: true })));
  t.after(async () => {
    for (const k of envNames) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    assert.ok(dir.startsWith(base + sep));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 }).catch(() => {});
  });
  return { dir, root, outDir };
}

function waitJob(manager, projectId, jobId) {
  return new Promise((done, fail) => {
    const deadline = setTimeout(() => fail(new Error(`timeout: ${jobId}`)), 90_000);
    const poll = setInterval(() => {
      const job = manager.list(projectId).find((j) => j.id === jobId);
      if (job && ['done', 'failed', 'cancelled'].includes(job.status)) {
        clearTimeout(deadline);
        clearInterval(poll);
        done(job);
      }
    }, 20);
  });
}

function dominantRgb(file, atSec) {
  const buf = execFileSync('ffmpeg', [
    '-v', 'error', '-ss', String(atSec), '-i', file, '-frames:v', '1',
    '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ], { windowsHide: true });
  assert.equal(buf.length, 3);
  const [r, g, b] = buf;
  return r > g + 70 && r > b + 70 ? 'red' : g > r + 70 && g > b + 70 ? 'green' : b > r + 70 && b > g + 70 ? 'blue' : `rgb(${r},${g},${b})`;
}

function makeColorSource(file) {
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=25:d=1.3',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=25:d=1.3',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=25:d=1.3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3.9',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart',
    file,
  ], { windowsHide: true });
}

test('direct video export handles multi-clip 1.3x cuts, BT.709 color tags, framing, range, silent, and sidecar', { timeout: 120_000 }, async (t) => {
  const f = await fixture(t);
  const src = join(f.root, 'assets', 'colors.mp4');
  makeColorSource(src);
  // Swap order: blue first (at 0..1s), then red (at 1..2s), each 1.3x
  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [{
      clips: [
        { id: 'c-blue', src: 'assets/colors.mp4', at: 0, time: [2.6, 3.9], speed: 1.3 },
        { id: 'c-red', src: 'assets/colors.mp4', at: 1, time: [0, 1.3], speed: 1.3 },
      ],
    }],
  }));

  const manager = createExports({
    captions: async () => ({ cues: [{ startMs: 0, durMs: 900, text: '直出字幕' }], style: parseFilmSubtitleStyle(null) }),
  });
  const project = { id: 'direct-1', name: 'Direct Video', path: f.root };

  const j1 = manager.start(project, { kind: 'video', codec: 'h264', fps: 25, quality: 'high', hardware: false, sidecar: 'srt' });
  const d1 = await waitJob(manager, project.id, j1.id);
  assert.equal(d1.status, 'done', d1.error);
  assert.equal(d1.outputs.length, 2);
  assert.ok(d1.outputs[1].endsWith('.srt'));

  const facts1 = await probeSource(d1.out, true);
  assert.ok(Math.abs(facts1.duration - 2.0) < 0.08, `duration=${facts1.duration}`);
  assert.equal(facts1.w, 320);
  assert.equal(facts1.h, 180);
  assert.equal(facts1.hasAudio, true);
  assert.equal(dominantRgb(d1.out, 0.4), 'blue');
  assert.equal(dominantRgb(d1.out, 1.4), 'red');

  const colorInfo = execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_space,color_primaries,color_transfer',
    '-of', 'csv=p=0', d1.out,
  ], { encoding: 'utf8', windowsHide: true }).trim();
  assert.equal(colorInfo, 'bt709,bt709,bt709');

  // Test range + framing + audio: false
  const j2 = manager.start(project, { kind: 'video', codec: 'h264', fps: 25, frame: '1:1', fill: 'contain', shortEdge: 120, range: [0.8, 1.8], audio: false, hardware: false });
  const d2 = await waitJob(manager, project.id, j2.id);
  assert.equal(d2.status, 'done', d2.error);
  const facts2 = await probeSource(d2.out, true);
  assert.ok(Math.abs(facts2.duration - 1.0) < 0.08, `ranged duration=${facts2.duration}`);
  assert.equal(facts2.w, 120);
  assert.equal(facts2.h, 120);
  assert.equal(facts2.hasAudio, false);
  await manager.stopAll();
});

test('direct video export mixes separate audio tracks and handles timeline gaps', { timeout: 120_000 }, async (t) => {
  const f = await fixture(t);
  const src = join(f.root, 'assets', 'colors.mp4');
  const bgm = join(f.root, 'assets', 'bgm.wav');
  makeColorSource(src);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=3', bgm], { windowsHide: true });

  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [
      { clips: [{ id: 'v1', src: 'assets/colors.mp4', at: 0, time: [0, 0.8] }, { id: 'v2', src: 'assets/colors.mp4', at: 1.2, time: [1.3, 2.1] }] },
      { clips: [{ id: 'a1', src: 'assets/bgm.wav', at: 0, time: [0, 2.0], volume: 0.5 }] },
    ],
  }));

  const manager = createExports({ captions: async () => ({ cues: [], style: parseFilmSubtitleStyle(null) }) });
  const job = manager.start({ id: 'direct-mix', name: 'Mixed', path: f.root }, { kind: 'video', codec: 'h264', fps: 25, hardware: false });
  const done = await waitJob(manager, 'direct-mix', job.id);
  assert.equal(done.status, 'done', done.error);
  const facts = await probeSource(done.out, true);
  assert.ok(Math.abs(facts.duration - 2.0) < 0.08, `gap+mix duration=${facts.duration}`);
  assert.equal(facts.hasAudio, true);
  assert.equal(dominantRgb(done.out, 0.3), 'red');
  assert.equal(dominantRgb(done.out, 1.5), 'green');
  await manager.stopAll();
});

test('planDirectVideoExport returns null for styled, overlapping, page, or burned-subtitle asks', async (t) => {
  const f = await fixture(t);
  const src = join(f.root, 'assets', 'colors.mp4');
  makeColorSource(src);
  await fs.writeFile(join(f.root, 'overlay.html'), '<!doctype html><body>hi</body>');

  const ctx = { clip: null, burn: null, stage: { w: 320, h: 180 }, size: { w: 320, h: 180 }, place: { vf: 'scale=320:180:flags=lanczos' } };
  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [{ clips: [{ id: 'c1', src: 'assets/colors.mp4', time: [0, 1], style: 'opacity:0.5' }] }],
  }));
  assert.equal(await planDirectVideoExport(f.root, { kind: 'video', codec: 'h264' }, ctx), null);

  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [{ clips: [{ id: 'c1', src: 'assets/colors.mp4', time: [0, 1] }, { id: 'p1', src: 'overlay.html', time: [0, 1] }] }],
  }));
  assert.equal(await planDirectVideoExport(f.root, { kind: 'video', codec: 'h264' }, ctx), null);

  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [{ clips: [{ id: 'c1', src: 'assets/colors.mp4', time: [0, 1] }] }],
  }));
  assert.equal(await planDirectVideoExport(f.root, { kind: 'video', codec: 'vp9' }, ctx), null);
  assert.equal(await planDirectVideoExport(f.root, { kind: 'video', codec: 'h264' }, { ...ctx, burn: { dir: f.root } }), null);
  const eligible = await planDirectVideoExport(f.root, { kind: 'video', codec: 'h264' }, ctx);
  assert.ok(eligible && eligible.inlineAudio === true);
});

test('cancelling a direct video export leaves no output file', { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const src = join(f.root, 'assets', 'colors.mp4');
  makeColorSource(src);
  await fs.writeFile(join(f.root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [{ clips: Array.from({ length: 6 }, (_, i) => ({ id: `c-${i}`, src: 'assets/colors.mp4', at: i * 3, time: [0, 3] })) }],
  }));
  const manager = createExports({ captions: async () => ({ cues: [], style: parseFilmSubtitleStyle(null) }) });
  const job = manager.start({ id: 'direct-cancel', name: 'CancelTest', path: f.root }, { kind: 'video', codec: 'h264', hardware: false });
  manager.cancel(job.id);
  const ended = await waitJob(manager, 'direct-cancel', job.id);
  assert.equal(ended.status, 'cancelled');
  assert.equal(existsSync(join(f.outDir, 'CancelTest.mp4')), false);
  await manager.stopAll();
});

test('direct video export keeps A/V aligned across non-frame-aligned 1.3x clips and mono audio', { timeout: 90_000 }, async (t) => {
  const f = await fixture(t);
  const src = join(f.root, 'assets', 'mono.mp4');
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
    '-ac', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src,
  ], { windowsHide: true });

  // 8 non-frame-aligned 1.3x clips: each 1.39s source -> 1.069231s timeline
  const clips = [];
  let at = 0;
  for (let i = 0; i < 8; i++) {
    const from = i * 1.4;
    const to = from + 1.39;
    clips.push({ id: `n-${i}`, src: 'assets/mono.mp4', at, time: [from, to], speed: 1.3 });
    at += (to - from) / 1.3;
  }
  await fs.writeFile(join(f.root, 'film.html'), filmHtml({ stage: { w: 160, h: 90 }, tracks: [{ clips }] }));

  const manager = createExports({ captions: async () => ({ cues: [], style: parseFilmSubtitleStyle(null) }) });
  const job = manager.start({ id: 'direct-drift', name: 'DriftTest', path: f.root }, { kind: 'video', codec: 'h264', fps: 30, hardware: false });
  const done = await waitJob(manager, 'direct-drift', job.id);
  assert.equal(done.status, 'done', done.error);
  const facts = await probeSource(done.out, true);
  const vTrack = facts.trackTimes.find((tr) => tr.kind === 'video');
  const aTrack = facts.trackTimes.find((tr) => tr.kind === 'audio');
  assert.ok(vTrack && aTrack);
  assert.ok(Math.abs(vTrack.duration - at) < 0.04, `video duration=${vTrack.duration} expected=${at}`);
  assert.ok(Math.abs(vTrack.duration - aTrack.duration) < 0.05, `A/V drift: video=${vTrack.duration} audio=${aTrack.duration}`);
  assert.equal(facts.channels, 2);
  await manager.stopAll();
});

