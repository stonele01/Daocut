import { createServer } from 'node:net';
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { writeAtomic } from '../../packages/daocut/studio/server/atomic.mjs';
import { digest, resolveReplay, shanghaiDate, verifyVideo } from './media.mjs';
import { analyze, connectStudio } from './studio.mjs';

const optional = async promise => {
  try { return await promise; } catch (error) { if (error.code !== 'ENOENT') throw error; }
};
const successful = status => status === 'complete' || status === 'existing';

// One local Windows runner owns each account/date. Windows releases the pipe on exit or crash.
async function locked(name, work) {
  const server = createServer(socket => socket.destroy());
  const id = digest(name.toLowerCase());
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\daocut-daily-' + id : '\0daocut-daily-' + id;
  await new Promise((done, fail) => server.once('error', fail).listen(address, done));
  try { return await work(); } finally { await new Promise(done => server.close(done)); }
}

function validateConfig(c) {
  for (const key of ['stateRoot', 'downloadRoot', 'studioHome']) {
    if (typeof c[key] !== 'string' || !isAbsolute(c[key])) throw Error(`请配置 ${key} 的绝对路径`);
  }
  if (![0, -1].includes(c.dateOffsetDays) || !['release_timestamp', 'timestamp'].includes(c.dateField) ||
      typeof c.pageTemplate !== 'string' || !c.pageTemplate || !c.uploaderId) throw Error('请配置回放页、账号和直播日期规则');
  if (!['YYYY-MM-DD', 'MM.DD', 'YYYY/MM.DD'].includes(c.folderFormat ?? 'YYYY-MM-DD')) throw Error('请核对日期目录格式');
  if (!['https:', 'http:'].includes(new URL(c.pageTemplate.replaceAll('{date}', '2000-01-01')).protocol)) throw Error('请配置 HTTP(S) 回放页');
}

export async function runDaily(config, { date, resume = false, source = resolveReplay, connect = connectStudio, wait, observeOnly = false } = {}) {
  validateConfig(config);
  date ??= shanghaiDate(Date.now() + config.dateOffsetDays * 86400_000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date) throw Error('直播日期必须为 YYYY-MM-DD');
  await mkdir(config.stateRoot, { recursive: true });
  const stateRoot = await realpath(config.stateRoot);
  const ledger = join(stateRoot, date + '.json');
  return locked(ledger, async () => {
    const raw = await optional(readFile(ledger, 'utf8'));
    const subfolder = (config.folderFormat ?? 'YYYY-MM-DD').replace('YYYY', date.slice(0, 4))
      .replace('MM', date.slice(5, 7)).replace('DD', date.slice(8, 10));
    const folder = join(config.downloadRoot, subfolder);
    const job = raw === undefined ? { date, folder, studioHome: config.studioHome, uploaderId: config.uploaderId } : JSON.parse(raw);
    if (job.date !== date || job.folder !== folder || job.studioHome !== config.studioHome || job.uploaderId !== config.uploaderId) {
      throw Error('配置与原任务不一致，请使用原账本、目录、账号与 Studio');
    }
    if (successful(job.result?.status) || (observeOnly && job.result && !job.error)) return job;
    const save = () => writeAtomic(ledger, JSON.stringify(job, null, 2) + '\n', { flush: true });
    try {
      delete job.error;
      if (observeOnly && (!job.projectId || !(job.startIntent || job.observedRun))) throw Error('缺少可补查的原工程');
      if (!(job.projectId && (job.startIntent || job.observedRun))) {
        await prepareMedia();
      }
      const api = await connect(config.studioHome);
      job.result = await analyze({ api, job, save, resume, wait, observeOnly });
      if (job.result.studioStatus !== 'idle' || job.result.existing?.hasExisting) job.observedRun = true;
      job.checkedAt = new Date().toISOString();
      await save();
      return job;
    } catch (error) {
      job.error = error.message;
      job.checkedAt = new Date().toISOString();
      await save();
      throw error;
    }

    async function prepareMedia() {
      let replay;
      const discover = async () => {
        replay = await source(config, date);
        if (!replay.identity || !Number.isFinite(replay.seconds) || replay.seconds <= 0) throw Error('缺少场次或时长');
        if (job.identity && (job.identity !== replay.identity || job.expectedSeconds !== replay.seconds)) throw Error('同日期回放身份或时长发生变化');
        const id = digest(replay.identity);
        const binding = join(stateRoot, id + '.date');
        try { await writeFile(binding, date, { flag: 'wx', flush: true }); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if ((await readFile(binding, 'utf8')) !== date) throw Error('该平台场次已绑定其他直播日期');
        }
        Object.assign(job, { identity: replay.identity, expectedSeconds: replay.seconds,
          requestId: id, fileName: 'live-' + id.slice(0, 20) + '.mp4' });
        await save();
      };
      if (!job.identity) await discover();
      const file = join(folder, job.fileName);
      const part = file + '.part';
      const published = await optional(stat(file));
      if (!published) {
        if (job.projectId) throw Error('已打开工程的原片缺失，请核对目录');
        await mkdir(folder, { recursive: true });
        if ((await readdir(folder)).some(name => /\.(mp4|mov|m4v|mkv|webm|flv|ts|m2ts|avi)$/i.test(name))) {
          throw Error('目标目录已有其他视频，请先核对是否为同场历史录播');
        }
        if (!(await optional(stat(part)))) {
          if (!replay) await discover();
          await replay.download(part);
        }
        job.media = await verifyVideo(part, job.expectedSeconds, config.ffprobe);
        await save();
        await rename(part, file);
      } else if (!job.media || published.size !== job.media.size || Math.abs(published.mtimeMs - job.media.mtimeMs) > 2) {
        throw Error('已有正式文件与校验记录不符，请核对原片');
      }
    }
  });
}

export async function runScheduled(config, options = {}) {
  validateConfig(config);
  const date = shanghaiDate(Date.now() + config.dateOffsetDays * 86400_000);
  const pending = [];
  const files = (await optional(readdir(config.stateRoot))) ?? [];
  for (const file of files.filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name) && name < date + '.json')) {
    pending.push((async () => {
      const job = JSON.parse(await readFile(join(config.stateRoot, file), 'utf8'));
      if (job.projectId && (job.startIntent || job.observedRun) && (!job.result || job.error)) {
        // Only a GET against the saved project is permitted for older dates.
        try { return await runDaily(config, { ...options, date: file.slice(0, 10), observeOnly: true }); }
        catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
      }
    })());
  }
  return Promise.allSettled([runDaily(config, { ...options, date }), ...pending]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: {
      config: { type: 'string' }, date: { type: 'string' }, resume: { type: 'boolean' },
      'check-config': { type: 'boolean' }, 'check-source': { type: 'boolean' },
    } });
    if (!values.config || (values.resume && !values.date)) throw Error('需要 --config 配置路径，人工 --resume 还需指定 --date');
    const config = JSON.parse((await readFile(values.config, 'utf8')).replace(/^\uFEFF/, ''));
    if (values['check-config']) { validateConfig(config); process.exit(0); }
    if (values['check-source']) {
      validateConfig(config);
      const date = values.date ?? shanghaiDate(Date.now() + config.dateOffsetDays * 86400_000);
      const { identity, seconds } = await resolveReplay(config, date);
      console.log(JSON.stringify({ date, identity, seconds }));
      process.exit(0);
    }
    const runs = values.date ? [{ status: 'fulfilled', value: await runDaily(config, values) }] : await runScheduled(config);
    for (const run of runs) {
      if (run.status === 'rejected') { console.error(run.reason.message); process.exitCode = 1; continue; }
      const job = run.value;
      if (!job) continue;
      console.log(JSON.stringify({ date: job.date, file: join(job.folder, job.fileName), projectId: job.projectId, ...job.result }, null, 2));
      if (!successful(job.result.status) && !process.exitCode) process.exitCode = 2;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
