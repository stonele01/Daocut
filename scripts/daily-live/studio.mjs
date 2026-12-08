import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function connectStudio(home) {
  const { origin, key } = JSON.parse(await readFile(join(home, 'run.json'), 'utf8'));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || typeof key !== 'string' || !key.trim()) {
    throw Error('指定 Studio 的 run.json 缺少回环地址或启动密钥');
  }
  async function api(path, body) {
    const response = await fetch(origin + path, {
      redirect: 'error', method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(10 * 60_000),
      headers: { 'x-studio-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw Error(`Studio ${path} 返回 HTTP ${response.status}`);
    return response.json();
  }
  const health = await api('/api/health');
  if (health.product !== 'daocut-studio' || health.version !== '0.2.102') {
    throw Error('此任务配置要求 Daocut Studio 0.2.102');
  }
  return api;
}

function summarize(progress, status = progress.status) {
  const products = Object.values(progress.products ?? {});
  const existing = progress.existing;
  return {
    status, studioStatus: progress.status, sources: progress.sources, existing,
    products: products.length || existing?.productCount || 0,
    plans: Math.max(existing?.planCount || 0, products.reduce((n, p) => n + (p.compose?.planCount || 0), 0)),
    pricedZeroPlanAudit: progress.pricedZeroPlanAudit ?? null, error: progress.error,
    incomplete: products.filter(p => p.analyze?.status !== 'complete' || p.compose?.status !== 'complete')
      .map(p => ({ name: p.name, analyze: p.analyze?.status, failedIntervals: p.analyze?.failedIntervals, compose: p.compose })),
  };
}

export async function analyze({ api, job, save, resume = false, wait = sleep, observeOnly = false }) {
  let shared;
  // Reconcile an outstanding start against its original project, even if the source site is down.
  if (!job.startIntent && !job.observedRun) {
    let folder;
    for (let attempt = 0; attempt < 12; attempt++) {
      folder = await api('/api/shared-media/live-folder', { folder: job.folder, initialize: true });
      if (folder.status === 'ready') break;
      if (folder.status !== 'needs-initialization') throw Error('直播目录状态异常');
      await wait(5000);
    }
    const video = folder.videos?.find(v => v.name === job.fileName && v.size === job.media.size);
    if (folder.status !== 'ready' || folder.warnings?.length || !video?.path) throw Error('直播目录未就绪或原片不匹配');
    const opened = await api('/api/shared-media/live-project', { folder: job.folder,
      videoPath: video.path, requestId: job.requestId, ...(job.projectId && { projectId: job.projectId }) });
    if (opened.status !== 'opened' || !opened.project?.id || (job.projectId && opened.project.id !== job.projectId)) {
      throw Error('无法唯一确定录播工程，请在 Studio 核对');
    }
    job.projectId = opened.project.id;
    shared = opened.sharedRead;
    job.sharedRead = shared && { status: shared.status, warnings: shared.warnings, requestCount: shared.requestCount };
    await save();
  }
  const base = '/api/projects/' + encodeURIComponent(job.projectId) + '/whole-live';
  let progress = await api(base + '/status?includeExisting=1');
  if (typeof progress.existing?.hasExisting !== 'boolean') throw Error('Studio 未返回已有成果检查');
  const complete = ['complete', 'partial', 'failed'];
  if (complete.includes(progress.status)) return summarize(progress);
  if (progress.status !== 'running') {
    const read = shared ?? job.sharedRead;
    if (!['ready', 'empty'].includes(read?.status) || read.requestCount !== 0 || read.warnings?.length) {
      throw Error('共享成果读取状态需要核对');
    }
    const interrupted = ['paused', 'interrupted'].includes(progress.status);
    const existing = progress.existing;
    if (interrupted && !resume) return summarize(progress);
    if (interrupted && (existing.planCount > 0 || existing.analyzedIntervalCount > 0 || existing.candidateCount > 0)) {
      return summarize(progress, 'review-existing');
    }
    if (!interrupted && progress.status !== 'idle') throw Error('无法识别整场分析状态');
    if (!interrupted && (existing.hasExisting || read.status === 'ready')) {
      return summarize(progress, (existing.analyzedIntervalCount || existing.planCount) ? 'existing' : 'review-existing');
    }
    if (observeOnly) throw Error('历史启动尚未得到终态，只读补查未发送启动请求');
    const mode = interrupted ? 'resume' : 'fresh';
    if (mode === 'resume' && (!progress.resumable || !progress.id || job.startIntent?.fromRun === progress.id)) {
      throw Error('续跑状态或上次续跑请求尚需核对');
    }
    if (mode === 'fresh' && (resume || job.startIntent || job.observedRun)) throw Error('已有启动记录或当前不满足续跑条件，请核对原工程');
    // Commit intent BEFORE the only potentially billable HTTP request.
    job.startIntent = { mode, fromRun: progress.id ?? null, at: new Date().toISOString() };
    await save();
    try {
      progress = await api(base + '/start', { confirmed: true, mode, maxConcurrency: 5 });
    } catch (error) {
      // A timeout or conflict can arrive after Studio accepted the request. Only read from here.
      const checked = await api(base + '/status?includeExisting=1');
      if (checked.status !== 'running' && !complete.includes(checked.status)) {
        throw Error(`启动结果待核对，已保留请求记录（${error.message}）`);
      }
      progress = checked;
    }
  }
  if (progress.status === 'running') {
    job.observedRun = true;
    await save();
  }
  let failures = 0;
  while (progress.status === 'running') {
    await wait(15_000);
    try {
      progress = await api(base + '/status');
      failures = 0;
    } catch (error) {
      if (++failures >= 4) throw error;
    }
  }
  if (![...complete, 'interrupted', 'paused'].includes(progress.status)) throw Error('启动后状态待核对');
  return summarize(progress);
}
