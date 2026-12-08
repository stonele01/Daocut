import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { filmHtml } from '../../src/film-doc.mjs';
import { ensureStructureDraft, listStructureDrafts } from './structure-drafts.mjs';
import { createStructureBatchExports } from './structure-batch-exports.mjs';
import { createExports } from './exports.mjs';

const run = promisify(execFile);
const base = resolve(import.meta.dirname, '../../../../.tmp/structure-batch-integration');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const protectedBytes = async (root, files) => Promise.all(files.map(async file => [file, digest(await readFile(join(root, file)))]));

for (const destination of ['folder', 'jianying']) test(`selected public and private plans export separate real Jianying drafts from frozen edits and one media copy (${destination})`, { timeout: 60000 }, async t => {
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'case-')), root = join(dir, 'project'), output = join(dir, 'exports');
  const envKeys = ['TMP', 'TEMP', 'TMPDIR', 'DAOCUT_STUDIO_HOME', 'DAOCUT_EXPORTS'];
  const oldEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  await mkdir(join(dir, 'tmp')); await mkdir(join(dir, 'studio')); await mkdir(join(root, 'assets'), { recursive: true }); await mkdir(join(root, '.film'));
  process.env.TMP = process.env.TEMP = process.env.TMPDIR = join(dir, 'tmp');
  process.env.DAOCUT_STUDIO_HOME = join(dir, 'studio'); process.env.DAOCUT_EXPORTS = output;
  let manager, exporter;
  t.after(async () => {
    await manager?.stop(); await exporter?.stopAll();
    for (const key of envKeys) { if (oldEnv[key] === undefined) delete process.env[key]; else process.env[key] = oldEnv[key]; }
    assert.ok(resolve(dir).startsWith(base + sep)); await rm(dir, { recursive: true, force: true });
  });
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('Real model or external network forbidden');
    return realFetch(input, options);
  });
  await run('ffmpeg', [
    '-v', 'error', '-nostdin',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=25:d=0.6',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=25:d=0.6',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=25:d=0.8',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=2',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart',
    join(root, 'assets/live.mp4'),
  ], { windowsHide: true, timeout: 15000 });
  const project = { id: 'integration-parent', name: '合成结构视频', path: root };
  const scope = { sourceId: 'source', productId: 'product', intervalId: 'lecture', startMs: 0, endMs: 2000 };
  await writeFile(join(root, '.film/id'), `${project.id}\n`);
  await writeFile(join(root, '.film/settings.json'), JSON.stringify({ fps: 25 }));
  await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'existing-parent', src: 'assets/live.mp4', time: [0, 0.8] }] }] }));
  await writeFile(join(root, 'assets/live.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:00.400\n公共钩子\n\n00:00:00.600 --> 00:00:01.000\n公共卖点\n\n00:00:01.400 --> 00:00:01.800\n公共逼单\n');
  await writeFile(join(root, '.film/product-analysis.json'), JSON.stringify({ version: 1, sources: [{ id: 'source', assetPath: 'assets/live.mp4', durationMs: 2000 }], products: [{ id: 'product', name: '模拟商品' }], intervals: [{ ...scope, id: 'lecture' }], candidates: [] }));
  const plan = id => ({ id, version: 'fixture-v1', scope, speed: 1, durationMs: 1200, clips: [
    { sourceId: 'source', startMs: 0, endMs: 400, text: '公共钩子', roles: ['hook'], coreIds: [] },
    { sourceId: 'source', startMs: 600, endMs: 1000, text: '公共卖点', roles: ['core'], coreIds: ['core'] },
    { sourceId: 'source', startMs: 1400, endMs: 1800, text: '公共逼单', roles: ['purchase'], coreIds: [] },
  ] });
  const plans = [plan('plan-a'), plan('plan-b'), plan('plan-c')];
  const taskKey = digest(JSON.stringify(plans)), publicFile = '.film/mock-public-plans.json';
  const publicState = { status: 'complete', taskKey, context: { ...scope, visibility: 'shared' }, plans };
  await writeFile(join(root, publicFile), JSON.stringify(publicState));
  const draftB = await ensureStructureDraft(root, { parentProjectId: project.id, plan: plans[1] });
  const draftC = await ensureStructureDraft(root, { parentProjectId: project.id, plan: plans[2] });
  const editedB = filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [
    { id: 'private-core', src: 'assets/live.mp4', at: 0, time: [0.64, 1.0] },
    { id: 'private-hook', src: 'assets/live.mp4', at: 0.36, time: [0.04, 0.4] },
    { id: 'private-close', src: 'assets/live.mp4', at: 0.72, time: [1.4, 1.76] },
  ] }] });
  const privateVtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:00.400\n私人钩子B\n\n00:00:00.600 --> 00:00:01.000\n私人卖点B\n\n00:00:01.400 --> 00:00:01.800\n私人逼单B\n';
  await writeFile(join(draftB.root, 'film.html'), editedB); await writeFile(join(draftB.root, 'assets/live.vtt'), privateVtt);
  const protectedFiles = ['film.html', 'assets/live.mp4', 'assets/live.vtt', '.film/settings.json', '.film/product-analysis.json', publicFile];
  const before = await protectedBytes(root, protectedFiles);
  const cFiles = ['film.html', 'assets/live.vtt', '.film/settings.json', '.film/subtitles.json', '.film/structure-draft.json'];
  const cBefore = await protectedBytes(draftC.root, cFiles);
  let installationLookups = 0;
  exporter = createExports({ drafts: () => { installationLookups++; throw Error('Must never inspect or write installed Jianying drafts'); } });
  const chosenFolder = join(output, '用户指定输出');
  await mkdir(chosenFolder, { recursive: true });
  await mkdir(join(chosenFolder, '其他人已有草稿')); await writeFile(join(chosenFolder, '其他人已有草稿', 'draft_info.json'), 'unchanged colleague draft');
  manager = createStructureBatchExports({ plans: { status: async () => json(join(root, publicFile)) }, exports: exporter, outputRoot: () => output, draftsRoot: () => chosenFolder, pollMs: 20 });
  const created = await manager.create(project, { ...scope, taskKey, planIds: ['plan-b', 'plan-a'], requestId: randomUUID(), name: '验收随行杯', folder: chosenFolder, destination });
  assert.equal(destination === 'jianying' ? created.folder : dirname(created.folder), chosenFolder);
  assert.equal(created.storageFolder, destination === 'jianying' ? join(chosenFolder, '.daocut-structure-batches', created.id) : created.folder);
  assert.equal(created.total, 2); assert.deepEqual(created.items.map(item => item.planId), ['plan-a', 'plan-b']);
  assert.deepEqual(created.items.map(item => item.origin), ['public', 'private']);
  const laterFilm = filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'later', src: 'assets/live.mp4', time: [0, 1.8] }] }] });
  await writeFile(join(draftB.root, 'film.html'), laterFilm); await writeFile(join(draftB.root, 'assets/live.vtt'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.800\n导出后继续编辑\n');
  const finished = await manager.wait(project, created.id);
  assert.equal(finished.status, 'complete', JSON.stringify(finished.items)); assert.equal(finished.completed, 2);
  assert.equal(installationLookups, 0);
  assert.equal(exporter.list(project.id).length, 2);
  const drafts = await Promise.all(finished.items.map(async item => {
    assert.ok(item.outputs[0].endsWith('draft_info.json'), 'real export output is a file, not the draft directory');
    const folder = dirname(item.outputs[0]), info = await json(item.outputs[0]);
    assert.deepEqual(await json(join(folder, 'draft_content.json')), info);
    return { folder, info };
  }));
  assert.notEqual(drafts[0].folder, drafts[1].folder); assert.notEqual(drafts[0].info.id, drafts[1].info.id);
  assert.deepEqual(drafts.map(draft => basename(draft.folder)), ['验收随行杯_方案001', '验收随行杯_方案002']);
  assert.deepEqual(drafts.map(draft => draft.info.name), ['验收随行杯_方案001', '验收随行杯_方案002']);
  if (destination === 'jianying') assert.ok(drafts.every(draft => dirname(draft.folder) === chosenFolder), 'draft folders are direct children listed by Jianying');
  assert.equal(await readFile(join(chosenFolder, '其他人已有草稿', 'draft_info.json'), 'utf8'), 'unchanged colleague draft');
  const videos = info => info.tracks.filter(track => track.type === 'video').flatMap(track => track.segments).sort((a, b) => a.target_timerange.start - b.target_timerange.start);
  const materialById = info => new Map(info.materials.videos.map(item => [item.id, item]));
  assert.deepEqual(videos(drafts[0].info).map(segment => segment.source_timerange), [{ start: 0, duration: 400000 }, { start: 0, duration: 400000 }, { start: 0, duration: 400000 }]);
  assert.deepEqual(videos(drafts[1].info).map(segment => segment.source_timerange), [{ start: 0, duration: 360000 }, { start: 0, duration: 360000 }, { start: 0, duration: 360000 }]);
  const dominantColor = async file => {
    const { stdout } = await run('ffmpeg', ['-v', 'error', '-nostdin', '-ss', '0.1', '-i', file, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true, encoding: 'buffer', timeout: 10000 });
    assert.equal(stdout.length, 3, `expected 1 RGB pixel from ${file}`);
    const [r, g, b] = stdout;
    return r > g + 80 && r > b + 80 ? 'red' : g > r + 80 && g > b + 80 ? 'green' : b > r + 80 && b > g + 80 ? 'blue' : `rgb(${r},${g},${b})`;
  };
  const expectedOrder = [
    { snap: '001', ranges: ['0,0.4', '0.6,1', '1.4,1.8'], captions: ['公共钩子', '公共卖点', '公共逼单'], colors: ['red', 'green', 'blue'] },
    { snap: '002', ranges: ['0.64,1', '0.04,0.4', '1.4,1.76'], captions: ['私人卖点B', '私人钩子B', '私人逼单B'], colors: ['green', 'red', 'blue'] },
  ];
  const text = info => info.materials.texts.map(item => JSON.parse(item.content).text).join(' ');
  assert.match(text(drafts[0].info), /公共钩子/); assert.doesNotMatch(text(drafts[0].info), /私人|导出后/);
  assert.match(text(drafts[1].info), /私人卖点B/); assert.match(text(drafts[1].info), /私人钩子B/); assert.doesNotMatch(text(drafts[1].info), /公共|导出后/);
  assert.deepEqual((await readdir(join(finished.storageFolder, '_snapshots'))).sort(), ['001', '002']);
  const mediaFiles = (await readdir(join(finished.storageFolder, '_media'))).filter(name => name.endsWith('.mp4'));
  assert.equal(mediaFiles.length, 6, `all 6 distinct cuts materialize under _media (${mediaFiles.length})`);
  const mediaInos = new Set(await Promise.all(mediaFiles.map(async name => (await stat(join(finished.storageFolder, '_media', name))).ino)));
  const originalInfo = await stat(join(root, 'assets/live.mp4'));
  for (const [index, draft] of drafts.entries()) {
    const spec = expectedOrder[index];
    const snapRoot = resolve(finished.storageFolder, '_snapshots', spec.snap);
    const snapFilm = await readFile(join(snapRoot, 'film.html'), 'utf8');
    const foundRanges = [...snapFilm.matchAll(/assets\/live\.mp4#t=([0-9.,]+)/g)].map(match => match[1]);
    assert.deepEqual(foundRanges, spec.ranges, `snapshot ${spec.snap} preserves exact original source ranges in order`);
    const expectedDir = resolve(snapRoot, 'selected-export', 'assets');
    const mats = materialById(draft.info);
    const orderedMats = videos(draft.info).map(segment => mats.get(segment.material_id));
    assert.deepEqual(orderedMats.map(material => basename(material.path)), ['selected-1.mp4', 'selected-2.mp4', 'selected-3.mp4'], `draft ${spec.snap} segments reference materialized cuts in exact order`);
    for (let i = 0; i < orderedMats.length; i++) {
      const material = orderedMats[i];
      assert.equal(dirname(resolve(material.path)), expectedDir);
      const info = await stat(material.path);
      assert.ok(mediaInos.has(info.ino), 'draft video must hard-link to _media cut');
      assert.notEqual(info.ino, originalInfo.ino);
      const cutVtt = await readFile(join(expectedDir, `selected-${i + 1}.vtt`), 'utf8');
      assert.match(cutVtt, new RegExp(spec.captions[i]), `cut ${i + 1} in draft ${spec.snap} carries expected source speech`);
      assert.equal(await dominantColor(material.path), spec.colors[i], `cut ${i + 1} in draft ${spec.snap} decodes to expected source color`);
    }
  }
  assert.deepEqual(await protectedBytes(root, protectedFiles), before); assert.deepEqual(await protectedBytes(draftC.root, cFiles), cBefore);
  assert.equal(await readFile(join(draftB.root, 'film.html'), 'utf8'), laterFilm);
  assert.equal((await listStructureDrafts(root)).length, 2, 'public A export does not create a visible personal draft');
});
