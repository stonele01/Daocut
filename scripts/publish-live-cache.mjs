import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { mediaContentHash } from '../packages/daocut/src/shared-media-reference.mjs';
import { buildScopedLiveCache } from '../packages/daocut/studio/server/scoped-live-cache.mjs';
import { importSharedProductTranscript, productSourcePath, readProductTranscript } from '../packages/daocut/studio/server/product-transcription.mjs';

const { values } = parseArgs({ options: {
  job: { type: 'string' }, media: { type: 'string' }, project: { type: 'string' },
  'studio-home': { type: 'string' }, publish: { type: 'boolean' }, expansion: { type: 'boolean' }, revision: { type: 'boolean' }, 'all-products': { type: 'boolean' }, help: { type: 'boolean' },
} });
const json = async file => JSON.parse(await readFile(file, 'utf8'));
async function optional(file) {
  try { return await json(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function stageProject(job, root, source, cached, stage) {
  await mkdir(join(stage, 'assets'));
  await mkdir(join(stage, '.film'));
  await copyFile(join(root, '.film', 'product-analysis.json'), join(stage, '.film', 'product-analysis.json'));
  let nativeDiscovery = false;
  for (const name of ['product-discovery', 'product-transcripts', 'ai-structure-plans', 'live-analysis']) {
    const dir = join(root, '.film', name);
    let files;
    try { files = await readdir(dir); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    await mkdir(join(stage, '.film', name));
    for (const file of files.filter(f => /^[a-f0-9]{64}\.json$/.test(f))) {
      await copyFile(join(dir, file), join(stage, '.film', name, file));
      if (name === 'product-discovery') nativeDiscovery = true;
    }
  }
  if (!nativeDiscovery) {
    const proof = join(stage, '.film', 'scoped-live-proof');
    await mkdir(proof);
    const files = (await readdir(job)).filter(file => /^01-receipt-\d+\.json$/.test(file));
    for (const file of [...files, '01-windows.json', '01-products-reviewed.json'])
      await copyFile(join(job, file), join(proof, file));
    const asr = basename(source.assetPath).replace(/\.[^.]+$/, '') + '-asr-full.json';
    await copyFile(join(job, asr), join(proof, 'asr.json'));
  }
  await writeFile(join(stage, 'assets', '.daocut-source-media.json'), JSON.stringify({version: 1, items: { [source.assetPath]: cached }}));
}
async function main() {
  if (values.help) {
    console.log('node scripts/publish-live-cache.mjs --job <跑批目录> --media <共享盘原片> [--project <底稿工程>] [--all-products | --expansion | --revision] [--publish --studio-home <已登录客户端的 StudioData>]');
    return;
  }
  if (!values.job || !values.media) throw Error('请指定 --job 与 --media；--help 显示用法');
  if ([values['all-products'], values.expansion, values.revision].filter(Boolean).length > 1) throw Error('首发、扩展与修订入口只能选一种');
  const job = resolve(values.job), media = resolve(values.media);
  const reference = await optional(join(job, 'project-reference.json'));
  const root = resolve(values.project ?? reference?.root ?? join(job, 'project'));
  const manifest = await json(join(root, 'assets', '.daocut-source-media.json'));
  const data = await json(join(root, '.film', 'product-analysis.json'));
  const matches = data.sources.filter(s => basename(s.assetPath) === basename(media));
  if (matches.length !== 1) throw Error('原片名称没有唯一匹配的底稿');
  const source = matches[0], cached = manifest.items[source.assetPath];
  // Resolve the original logical media reference using the batch's own library registry.
  const homes = [join(job, 'studio-state'), join(job, 'studio'), job];
  const originalHome = await Promise.all(homes.map(async home =>
    (await optional(join(home, 'prefs.json')))?.sharedMediaLibraries?.some(lib => lib.id === cached?.libraryId) ? home : null));
  const registry = originalHome.find(Boolean);
  if (!registry) throw Error('跑批目录缺少可识别原片的素材库登记');
  process.env.DAOCUT_STUDIO_HOME = registry;
  process.env.DAOCUT_SHARED_HOME = registry;
  if (!cached || cached.size !== (await stat(media)).size ||
      cached.sha256 !== await mediaContentHash(media, { identityKind: cached.identityKind })) throw Error('原片大小或内容指纹与底稿不符');
  const selection = values.expansion || values.revision || values['all-products'] ? null : await optional(join(job, 'latest-run-targets.json'));
  const productIds = selection ? selection.ids : [...new Set(data.intervals.filter(i => i.sourceId === source.id && !i.sharedLayoutHidden && !i.joinedScopeIds?.length).map(i => i.productId))];
  if (!Array.isArray(productIds) || !productIds.length) throw Error('交付商品清单缺失');
  const records = new Map();
  for (const file of await readdir(join(job, 'products'))) {
    if (!file.endsWith('.json')) continue;
    const record = await json(join(job, 'products', file)), id = record.productId ?? record.id;
    if (!productIds.includes(id)) continue;
    if (records.has(id) || !Array.isArray(record.plans)) throw Error('逐品结果重复或缺少方案列表');
    records.set(id, { productId: id, plans: record.plans });
  }
  if (records.size !== productIds.length) throw Error('逐品缓存尚未齐备');
  const input = { sourceId: source.id, productIds, results: productIds.map(id => records.get(id)) };
  const stage = await mkdtemp(join(await realpath(job), 'publication-'));
  try {
    await stageProject(job, root, source, cached, stage);
    await checkOrPublish({ job, media, source, cached, stage, input });
  } finally {
    // Only the random scratch directory created by this invocation can be removed.
    const target = await realpath(stage).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (target === stage && dirname(target) === await realpath(job)) await rm(target, { recursive: true });
  }
}
async function checkOrPublish({ job, media, source, cached, stage, input }) {
  const payload = await buildScopedLiveCache(stage, { ...input, allowMergedProducts: values.revision === true });
  console.log(JSON.stringify({ checked: true, media, ...payload.coverage, candidates: payload.candidates.length }));
  if (!values.publish) return;
  if (!values['studio-home']) throw Error('发布需要 --studio-home 指向已登录的正式客户端');
  const run = await json(join(values['studio-home'], 'run.json'));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(run.origin) || typeof run.key !== 'string' || !run.key) throw Error('客户端运行记录无效');
  async function api(path, body) {
    const response = await fetch(run.origin + path, { redirect: 'error', method: body ? 'POST' : 'GET',
      headers: { 'x-studio-key': run.key, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw Error(`HTTP ${response.status} ${typeof result.error === 'string' ? result.error : path}`);
    return result;
  }
  const minPatch = values.revision ? 101 : 94;
  const health = await api('/api/health');
  const [maj, min, pat] = String(health.version ?? '').split('.').map(Number);
  if (health.product !== 'daocut-studio' || !Number.isInteger(maj) || !Number.isInteger(min) || !Number.isInteger(pat)
    || maj < 0 || (maj === 0 && (min < 2 || (min === 2 && pat < minPatch)))) {
    throw Error(`请使用 0.2.${minPatch} 及以上版本的 Daocut 客户端（当前 ${health.version ?? '未知'}）`);
  }
  const sourceMoved = await realpath(media) !== await productSourcePath(stage, source.assetPath);
  const transcript = sourceMoved ? await readProductTranscript(stage, source) : null;
  const live = await api('/api/shared-media/live-folder', { folder: dirname(media), initialize: true, ...(values['all-products'] ? { independent: true } : {}) });
  const video = live.videos.find(row => row.name === basename(media) && row.size === cached.size);
  if (!video || !live.resultRoot || !live.library?.id) throw Error('正式共享目录未接入或无法定位原片');
  if (values['all-products'] && (live.library.managedFolder !== true || await realpath(live.library.root) !== await realpath(dirname(media)))) {
    throw Error('全品首发需要原片所在的独立直播库，请用支持独立初始化的 0.2.94 客户端');
  }
  await writeFile(join(stage, 'assets', '.daocut-source-media.json'), JSON.stringify({version: 1, items: {
    [source.assetPath]: { ...cached, libraryId: live.library.id, libraryName: live.library.name, relativePath: video.path, mtimeMs: video.mtimeMs },
  }}));
  if (sourceMoved) await verifyMovedStage({ stage, source, library: live.library, transcript, payload, input });
  // A retry must find the same Studio outbox after a network interruption.
  const digest = createHash('sha256').update(JSON.stringify([live.library.id, payload])).digest('hex');
  const publicationRoot = join(job, 'publication-' + digest);
  try { await rename(stage, publicationRoot); }
  catch (error) {
    if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) || !(await stat(publicationRoot)).isDirectory()) throw error;
    const saved = await json(join(publicationRoot, 'assets', '.daocut-source-media.json'));
    if (saved.items?.[source.assetPath]?.sha256 !== cached.sha256 || saved.items[source.assetPath].libraryId !== live.library.id)
      throw Error('此前发布工程的素材库或指纹已变化');
  }
  await writeFile(join(publicationRoot, '.film', 'scoped-live-publication-stage.json'), JSON.stringify({ version: 1 }));
  const { project } = await api('/api/projects', { path: publicationRoot, create: true });
  const result = await api('/api/projects/' + encodeURIComponent(project.id) + '/product-workflow/publish-scoped-live-cache', { ...input, ...(values.expansion ? {expansion: true} : {}), ...(values.revision ? {revision: true} : {}), confirmed: true });
  console.log(JSON.stringify({ published: result.published, taskKey: result.taskKey, coverage: result.coverage, requestCount: result.requestCount, resultRoot: live.resultRoot }));
}
async function verifyMovedStage({ stage, source, library, transcript, payload, input }) {
  const home = await mkdtemp(join(stage, '.binding-'));
  const keys = ['DAOCUT_STUDIO_HOME', 'DAOCUT_SHARED_HOME'];
  const previous = keys.map(key => process.env[key]);
  try {
    await writeFile(join(home, 'prefs.json'), JSON.stringify({ sharedMediaLibraries: [library] }));
    for (const key of keys) process.env[key] = home;
    if (transcript) {
      const data = { cues: transcript.cues, words: transcript.words ?? [] };
      if (!await readProductTranscript(stage, source)) await importSharedProductTranscript(stage, source, data, {
        schema: 'verified-publication-copy-v1', sha256: createHash('sha256').update(JSON.stringify(data)).digest('hex'),
      });
    }
    const verified = await buildScopedLiveCache(stage, { ...input, allowMergedProducts: values.revision === true });
    if (JSON.stringify(verified) !== JSON.stringify(payload)) throw Error('新目录副本复核所得的方案或话术与原缓存不一致，未发布');
  } finally {
    keys.forEach((key, index) => previous[index] === undefined ? delete process.env[key] : process.env[key] = previous[index]);
    // Only remove the registry scratch directory created above.
    if (dirname(await realpath(home)) === await realpath(stage)) await rm(home, { recursive: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
