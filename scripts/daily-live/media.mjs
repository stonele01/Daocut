import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const execute = promisify(execFile);
export const digest = text => createHash('sha256').update(text).digest('hex');
export const shanghaiDate = time => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(time);

async function downloader(config, args, timeout) {
  const common = ['--ignore-config', '--no-cache-dir', '--no-playlist', '--playlist-end', '1',
    '--no-progress', '--quiet', '--no-warnings', '--socket-timeout', '45'];
  if (config.cookiesFromBrowser) common.push('--cookies-from-browser', config.cookiesFromBrowser);
  try {
    const { stdout } = await execute(config.ytDlp || 'yt-dlp', [...common, ...args], {
      timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    return stdout.trim();
  } catch (error) {
    // Downloader diagnostics may contain signed media URLs or cookies.
    const failure = Error(`回放解析或下载失败（yt-dlp ${error.code ?? error.signal}），请核对网址、登录和下载工具`);
    failure.transferUncertain = Boolean(error.killed || error.signal);
    throw failure;
  }
}

export async function resolveReplay(config, date, run = downloader) {
  const page = new URL(config.pageTemplate.replaceAll('{date}', date));
  if (!['https:', 'http:'].includes(page.protocol)) throw Error('需要 HTTP(S) 回放页面');
  const info = JSON.parse(await run(config, ['--dump-single-json', '--', page.href], 180_000));
  if (!info || info.entries || info.live_status !== 'was_live' || !info.webpage_url ||
      !/^[\w.-]+$/.test(info.id ?? '') || !/^[\w.:-]+$/.test(info.extractor_key ?? '') || !config.uploaderId ||
      info.uploader_id !== config.uploaderId || !Number.isFinite(info.duration) || info.duration <= 0) {
    throw Error('页面未提供指定账号的一场已结束回放、稳定场次编号与完整时长');
  }
  const timestamp = info[config.dateField || 'release_timestamp'];
  if (!Number.isFinite(timestamp) || shanghaiDate(timestamp * 1000) !== date) throw Error('来源时间与目标直播日期不符');
  return { identity: info.extractor_key + '/' + info.id, seconds: info.duration, async download(part) {
    // yt-dlp may need separate audio/video and FFmpeg remuxing. Keep every intermediate
    // below a hidden same-volume directory, outside Studio's live-folder video listing.
    const stage = join(dirname(part), '.' + basename(part));
    await mkdir(stage, { recursive: true });
    // This marker outlives an abruptly killed Node parent. A surviving yt-dlp or
    // FFmpeg must finish before another process can reuse its fragment files.
    const marker = join(stage, 'transfer.lock');
    try { await writeFile(marker, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' }); }
    catch (error) {
      if (error.code === 'EEXIST') throw Error('上次下载进程待核对，请检查暂存目录的 transfer.lock');
      throw error;
    }
    const args = ['--abort-on-unavailable-fragments', '--part', '--remux-video', 'mp4',
      '--merge-output-format', 'mp4', '--match-filter', `id = ${info.id} & extractor_key = ${info.extractor_key} & live_status = was_live`,
      '--print', 'after_move:%(extractor_key)s/%(id)s', '-o', join(stage, 'replay.%(ext)s')];
    if (config.ffmpegLocation) args.push('--ffmpeg-location', config.ffmpegLocation);
    try {
      const downloaded = await run(config, [...args, '--', info.webpage_url], 12 * 3600_000);
      if (downloaded !== info.extractor_key + '/' + info.id) throw Error('下载场次与预检不一致');
      await rename(join(stage, 'replay.mp4'), part);
    } catch (error) {
      if (!error.transferUncertain) await rm(marker);
      throw error;
    }
    await rm(marker);
    await rmdir(stage).catch(error => { if (error.code !== 'ENOTEMPTY') throw error; });
  } };
}

export async function verifyVideo(file, expected, ffprobe = 'ffprobe') {
  const { stdout, stderr } = await execute(ffprobe, ['-v', 'error', '-count_packets',
    '-show_streams', '-show_format', '-of', 'json', file], { windowsHide: true, timeout: 6 * 3600_000 });
  const { streams, format } = JSON.parse(stdout);
  const tolerance = Math.min(3, expected * 0.02);
  const matches = value => Number(value) > 0 && Math.abs(Number(value) - expected) <= tolerance;
  const track = type => streams.some(s => s.codec_type === type && !s.disposition?.attached_pic &&
    Number(s.nb_read_packets) > 0 && matches(s.duration));
  if (stderr.trim() || !format.format_name.split(',').includes('mp4') || !matches(format.duration) ||
      !track('video') || !track('audio')) throw Error('MP4 封装、音视频包或音视频时长未通过整场校验');
  const { size, mtimeMs } = await stat(file);
  return { size, mtimeMs, durationSeconds: Number(format.duration) };
}
