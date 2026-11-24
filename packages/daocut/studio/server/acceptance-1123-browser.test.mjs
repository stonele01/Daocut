// Isolated Playwright E2E regression covering 11.23 overview counters, whole-live trigger, 6 opening states, short/dedup badges, and prioritized unsubmitted refill.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { startStudio } from './server.mjs';
import { openProject } from './projects.mjs';
import { ensureStructureDraft } from './structure-drafts.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { confirmProductTranscript } from './product-transcription.mjs';
import { writeProjectFilm } from './film.mjs';
import { AI_STRUCTURE_VERSION } from './ai-structure.mjs';

const artifactRoot = resolve(process.env.DAOCUT_ACCEPTANCE_BROWSER_ROOT || resolve(import.meta.dirname, '../../../../.tmp/acceptance-1123-browser'));

test('11.23 browser E2E: home/project counters, whole-live no auto-export, 6 opening states, short/dedup badges, and prioritized refill', { timeout: 60000 }, async () => {
  await mkdir(artifactRoot, { recursive: true });
  const scratch = await mkdtemp(join(artifactRoot, 'case-'));
  const envNames = ['DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_SHARED_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_EXPORTS', 'DAOCUT_TRASH_DIR', 'DAOCUT_NO_UPDATE_CHECK', 'TEMP', 'TMP'];
  const savedEnv = Object.fromEntries(envNames.map(k => [k, process.env[k]]));
  Object.assign(process.env, {
    DAOCUT_HOME: join(scratch, 'home'),
    DAOCUT_STUDIO_HOME: join(scratch, 'studio'),
    DAOCUT_SHARED_HOME: join(scratch, 'shared'),
    DAOCUT_LIBRARY: join(scratch, 'library'),
    DAOCUT_EXPORTS: join(scratch, 'exports'),
    DAOCUT_TRASH_DIR: join(scratch, 'trash'),
    DAOCUT_NO_UPDATE_CHECK: '1',
    TEMP: join(scratch, 'tmp'),
    TMP: join(scratch, 'tmp'),
  });
  await Promise.all(['home', 'studio', 'shared', 'library', 'exports', 'trash', 'tmp'].map(d => mkdir(join(scratch, d), { recursive: true })));

  let studio, browser, page;
  const pageErrors = [], forbiddenExports = [], structureRequests = [], wholeLiveCalls = [];
  let wholeLivePhase = 'idle'; // 'idle' | 'running' | 'paused' | 'complete'
  let exportStarted = false;
  let unfinishedExportFiles = 0;
  let refillSubmitted = false;

  try {
    const editorDir = resolve(process.env.DAOCUT_STRUCTURE_UI || resolve(import.meta.dirname, '../ui/dist'));
    studio = await startStudio({
      port: 0,
      editorDir,
      openBrowser() {},
      authorizeTask: async () => {},
    });
    const api = async (path, method = 'GET', body) => {
      const response = await fetch(studio.origin + path, {
        method,
        headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const data = await response.json();
      assert.equal(response.status, 200, JSON.stringify(data));
      return data;
    };

    const projPath = join(scratch, 'library', 'live-1123-ui');
    const { project } = await api('/api/projects', 'POST', { path: projPath, name: '11.23整场浏览器验收' });
    await mkdir(join(projPath, 'assets'), { recursive: true });
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=96x160:rate=5:duration=35',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=35',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y',
      join(projPath, 'assets/synthetic.mp4'),
    ], { windowsHide: true });
    await writeFile(join(projPath, 'assets/synthetic.vtt'), [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:05.000',
      '黑豆浆开场香浓丝滑',
      '',
      '00:00:05.000 --> 00:00:18.000',
      '配料表只有黑豆和冰糖早上喝一杯很舒服',
      '',
      '00:00:18.000 --> 00:00:25.000',
      '今天刚才买到的我送你一袋正装',
      '',
    ].join('\n'));
    await confirmProductTranscript(projPath, { id: 's1', assetPath: 'assets/synthetic.mp4', durationMs: 35000 }, { durationMs: 35000, sourceConfirmed: true });
    await writeProductAnalysis(projPath, {
      version: 1,
      sources: [{ id: 's1', assetPath: 'assets/synthetic.mp4', durationMs: 35000 }],
      products: [{ id: 'p1', name: '豆浆', sourceIds: ['s1'] }],
      intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 25000, scopeStatus: 'confirmed' }],
      candidates: [],
      discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
    });
    await writeProjectFilm(projPath, { stage: { w: 96, h: 160 }, tracks: [{ clips: [{ id: 'clip-1', src: 'assets/synthetic.mp4', at: 0, time: [0, 5] }] }] });

    const shortPlan = {
      id: 'plan-1123-short-dedup',
      version: AI_STRUCTURE_VERSION,
      scope: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 25000 },
      speed: 1,
      durationMs: 25000,
      durationVariant: 'short',
      audioDeduped: true,
      coreIds: ['core'],
      clips: [
        { sourceId: 's1', assetPath: 'assets/synthetic.mp4', candidateId: 'o1', startMs: 0, endMs: 5000, text: '黑豆浆开场香浓丝滑', roles: ['hook'], coreIds: [], speed: 1 },
        { sourceId: 's1', assetPath: 'assets/synthetic.mp4', candidateId: 'c1', startMs: 5000, endMs: 18000, text: '配料表只有黑豆和冰糖早上喝一杯很舒服', roles: ['core', 'intro'], coreIds: ['core'], speed: 1 },
        { sourceId: 's1', assetPath: 'assets/synthetic.mp4', candidateId: 'b1', startMs: 18000, endMs: 25000, text: '今天刚才买到的我送你一袋正装', roles: ['purchase'], coreIds: [], speed: 1 },
      ],
    };
    const ensuredDraft = await ensureStructureDraft(projPath, { parentProjectId: project.id, plan: shortPlan });
    const draftProj = await openProject(ensuredDraft.root);
    await api(`/api/projects/${project.id}/structure-workspace/select`, 'POST', { projectId: draftProj.id });
    const perOpening = [
      { openingId: 'o1', savedCount: 1, distinctCount: 1, remaining: 0, status: 'used', statusLabel: '已用', text: '黑豆浆开场香浓丝滑', startMs: 0, endMs: 5000, reason: '已生成 1 种结构方案' },
      { openingId: 'o2', savedCount: 0, distinctCount: 0, remaining: 1, status: 'unsubmitted', statusLabel: '尚未提交', text: '配料干净零添加开场', startMs: 5000, endMs: 9000, reason: '尚未提交拼结构请求' },
      { openingId: 'o3', savedCount: 0, distinctCount: 0, remaining: 1, status: 'submitted_pending', statusLabel: '已提交未收到结果', text: '配料干净零糖高蛋白', startMs: 9000, endMs: 13000, reason: '已保存模型返回，待恢复校验' },
      { openingId: 'o4', savedCount: 0, distinctCount: 0, remaining: 1, status: 'request_failed', statusLabel: '请求失败', text: '返场特惠今天最后波', startMs: 13000, endMs: 17000, reason: '上游模型 504 超时' },
      { openingId: 'o5', savedCount: 0, distinctCount: 0, remaining: 1, status: 'model_empty', statusLabel: '模型没给方案', text: '每天早上来一杯热豆浆', startMs: 17000, endMs: 21000, reason: '模型输出截断，已抢救前部方案；该开头本次未出方案' },
      { openingId: 'o6', savedCount: 0, distinctCount: 0, remaining: 1, status: 'rule_rejected', statusLabel: '提案被规则拒绝', text: '只说一句买它不给卖点', startMs: 21000, endMs: 25000, reason: '缺少产品介绍' },
    ];
    const overviewPayload = () => ({
      productsTotal: 2,
      productsWithoutFirstPlan: wholeLivePhase === 'complete' ? 0 : 1,
      unusedCandidateOpenings: refillSubmitted ? 4 : 5,
      openingStatusCounts: { used: refillSubmitted ? 2 : 1, unsubmitted: refillSubmitted ? 0 : 1, submitted_pending: 1, request_failed: 1, model_empty: 1, rule_rejected: 1 },
      exportStarted,
      unfinishedExportFiles,
    });

    browser = await chromium.launch({
      executablePath: process.env.DAOCUT_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (![studio.origin, studio.filmOrigin].includes(url.origin)) return route.abort();
      if (route.request().method() !== 'GET' && /\/(?:exports|structure-exports)(?:\/|$)/.test(url.pathname)) {
        forbiddenExports.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });

    await page.route(`**/api/projects/${project.id}/overview-summary**`, route => route.fulfill({ json: overviewPayload() }));
    await page.route('**/api/projects', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const resp = await route.fetch();
      const body = await resp.json();
      for (const p of body.projects ?? []) {
        if (p.id === project.id) p.overview = overviewPayload();
      }
      await route.fulfill({ status: resp.status(), json: body });
    });
    await page.route(`**/api/projects/${project.id}/whole-live/**`, route => {
      const url = new URL(route.request().url());
      wholeLiveCalls.push({ method: route.request().method(), path: url.pathname });
      if (url.pathname.endsWith('/start')) {
        wholeLivePhase = wholeLivePhase === 'idle' ? 'running' : 'complete';
        return route.fulfill({ json: {
          version: 1,
          id: 'wl-1',
          status: wholeLivePhase,
          active: wholeLivePhase === 'running',
          sources: { s1: { transcribe: 'complete', discover: 'complete' } },
          products: { p1: { productId: 'p1', name: '豆浆', sourceId: 's1', intervalIds: ['i1'], analyze: { status: wholeLivePhase === 'complete' ? 'complete' : 'running', completedIntervals: [], failedIntervals: {} }, compose: { status: wholeLivePhase === 'complete' ? 'complete' : 'idle', planCount: wholeLivePhase === 'complete' ? 1 : 0 } } },
        } });
      }
      if (url.pathname.endsWith('/pause')) {
        wholeLivePhase = 'paused';
        return route.fulfill({ json: {
          version: 1,
          id: 'wl-1',
          status: 'paused',
          active: false,
          resumable: true,
          sources: { s1: { transcribe: 'complete', discover: 'complete' } },
          products: { p1: { productId: 'p1', name: '豆浆', sourceId: 's1', intervalIds: ['i1'], analyze: { status: 'paused', completedIntervals: [], failedIntervals: {} }, compose: { status: 'paused', planCount: 0 } } },
        } });
      }
      return route.fulfill({ json: {
        status: wholeLivePhase,
        active: wholeLivePhase === 'running',
        sources: wholeLivePhase === 'idle' ? {} : { s1: { transcribe: 'complete', discover: 'complete' } },
        products: wholeLivePhase === 'idle' ? {} : { p1: { productId: 'p1', name: '豆浆', sourceId: 's1', intervalIds: ['i1'], analyze: { status: wholeLivePhase === 'complete' ? 'complete' : 'running', completedIntervals: [], failedIntervals: {} }, compose: { status: wholeLivePhase === 'complete' ? 'complete' : 'idle', planCount: wholeLivePhase === 'complete' ? 1 : 0 } } },
      } });
    });
    await page.route('**/live-analysis**', route => route.fulfill({
      json: { transcription: { status: 'complete', segments: [] }, analysis: { status: 'complete', intervalId: 'i1', productId: 'p1', rangeStartMs: 0, rangeEndMs: 25000, stale: false, currentRunId: 'run-1' } },
    }));
    await page.route('**/structure-plans**', route => {
      const req = route.request();
      const url = new URL(req.url());
      const body = req.method() === 'GET' ? undefined : req.postDataJSON();
      structureRequests.push({ method: req.method(), path: url.pathname, search: url.search, body });
      if (req.method() === 'GET') {
        return route.fulfill({
          json: {
            version: AI_STRUCTURE_VERSION,
            currentRulesVersion: AI_STRUCTURE_VERSION,
            savedVersions: [{ version: AI_STRUCTURE_VERSION, taskKey: 'task-v11' }],
            status: 'complete',
            taskKey: 'task-v11',
            context: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 25000, visibility: 'local' },
            plans: [shortPlan],
            usablePlanIds: [shortPlan.id],
            complete: true,
            canContinue: true,
            generationMethod: 'ai',
            issues: [],
            coverage: {
              total: 6,
              covered: refillSubmitted ? 6 : 5,
              openingCovered: refillSubmitted ? 2 : 1,
              openingIds: perOpening.map(o => o.openingId),
              remainingIds: [],
              excluded: [],
              perOpening,
            },
            confirmation: {
              id: 'conf-unsubmitted',
              rulesVersion: AI_STRUCTURE_VERSION,
              enabled: true,
              continuation: true,
              fillMissingOpenings: true,
              openingStatuses: ['unsubmitted'],
              openingCount: 1,
              batchCount: 1,
              requestCount: 1,
              existingPlanCount: 1,
              service: { model: 'deepseek-chat', endpoint: 'https://invalid.example' },
              visibility: 'local',
            },
          },
        });
      }
      if (url.pathname.endsWith('/generate')) {
        refillSubmitted = true;
        return route.fulfill({ json: { status: 'complete', taskKey: 'task-v11', version: AI_STRUCTURE_VERSION, currentRulesVersion: AI_STRUCTURE_VERSION, plans: [shortPlan], usablePlanIds: [shortPlan.id], complete: true, issues: [], context: { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 25000, visibility: 'local' }, coverage: { total: 6, covered: 6, openingCovered: 2, openingIds: perOpening.map(o => o.openingId), remainingIds: [], excluded: [], perOpening } } });
      }
      return route.fulfill({ status: 409, json: { error: 'Unexpected mutation' } });
    });

    // 1) Open project and open Projects home popover to verify home-card counters
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    const projectsBtn = page.locator('button[aria-label="项目"], button[aria-label="Projects"]');
    await projectsBtn.waitFor();
    await projectsBtn.click();
    const homeOverview = page.getByTestId(`home-overview-${project.id}`);
    await homeOverview.waitFor();
    assert.match(await homeOverview.innerText(), /待出首条方案商品 1/);
    assert.match(await homeOverview.innerText(), /未用候选开头 5/);
    await homeOverview.locator('..').locator('button').first().click();
    await homeOverview.waitFor({ state: 'hidden' });

    // 2) Verify project topbar counters, confirmation interception, cooperative pause & resume without auto-export
    const counters = page.getByTestId('project-overview-counters');
    await counters.waitFor();
    assert.match(await counters.innerText(), /待出首条方案商品\s*1/);
    assert.match(await counters.innerText(), /未用候选开头\s*5/);
    assert.equal(await page.getByTestId('unfinished-export-counter').count(), 0, 'unfinished export counter hidden before export starts');

    const startBtn = page.locator('button[data-action="whole-live-analyze"]');
    await startBtn.click();
    const wlDialog = page.getByRole('dialog', { name: '确认整场分析' });
    await wlDialog.waitFor();
    assert.equal(wholeLiveCalls.filter(c => c.path.endsWith('/start')).length, 0, 'must open confirmation dialog before calling /start');
    await wlDialog.getByRole('button', { name: '取消', exact: true }).click();
    await wlDialog.waitFor({ state: 'hidden' });
    assert.equal(wholeLiveCalls.filter(c => c.path.endsWith('/start')).length, 0, 'cancelling confirmation sends 0 /start requests');

    await startBtn.click();
    await wlDialog.waitFor();
    await wlDialog.getByRole('button', { name: '确认开始', exact: true }).click();
    const pauseBtn = page.locator('button[data-action="whole-live-pause"]');
    await pauseBtn.waitFor();
    assert.match(await page.getByTestId('whole-live-progress-pill').innerText(), /分析 0\/1 · 拼结构 0\/1/);

    await pauseBtn.click();
    await page.waitForFunction(() => document.querySelector('button[data-action="whole-live-analyze"]')?.textContent?.includes('继续整场分析'));
    assert.ok(wholeLiveCalls.some(c => c.method === 'POST' && c.path.endsWith('/whole-live/pause')));

    await startBtn.click();
    await wlDialog.waitFor();
    await wlDialog.getByRole('button', { name: '确认继续', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-testid="project-overview-counters"]')?.textContent?.includes('待出首条方案商品 0'));
    assert.equal(wholeLiveCalls.filter(c => c.method === 'POST' && c.path.endsWith('/whole-live/start')).length, 2);
    assert.equal(forbiddenExports.length, 0, 'whole-live completion must never trigger auto-export');

    // 3) Inspect StructureWorkspace: 6 opening statuses, short/dedup badges, prioritized unsubmitted refill
    const panel = page.getByRole('complementary', { name: '本机结构方案' });
    await panel.locator(`[data-structure-plan="${shortPlan.id}"]`).waitFor();
    assert.match(await panel.locator(`[data-structure-plan="${shortPlan.id}"]`).innerText(), /短版/);
    assert.match(await panel.locator(`[data-structure-plan="${shortPlan.id}"]`).innerText(), /已去重/);

    const statusDetails = panel.locator('details[data-opening-status-panel]');
    await statusDetails.locator('summary').click();
    for (const [st, expectedText] of [
      ['used', '已用'],
      ['unsubmitted', '尚未提交'],
      ['submitted_pending', '已提交未收到结果'],
      ['request_failed', '请求失败'],
      ['model_empty', '模型没给方案'],
      ['rule_rejected', '提案被规则拒绝'],
    ]) {
      const row = statusDetails.locator(`[data-opening-status="${st}"]`);
      await row.waitFor();
      assert.match(await row.innerText(), new RegExp(expectedText));
    }
    assert.match(await statusDetails.locator('[data-opening-status="request_failed"]').innerText(), /00:13–00:17/);
    assert.match(await statusDetails.locator('[data-opening-status="request_failed"]').innerText(), /上游模型 504 超时/);
    assert.match(await statusDetails.locator('[data-opening-status="rule_rejected"]').innerText(), /缺少产品介绍/);

    await panel.getByRole('button', { name: /优先补尚未提交/ }).click();
    const confirmDialog = page.getByRole('dialog', { name: '确认 AI 拼结构' });
    await confirmDialog.waitFor();
    const genResponse = page.waitForResponse(resp => resp.url().includes('/structure-plans/generate') && resp.request().method() === 'POST');
    await confirmDialog.getByRole('button', { name: '确认 AI 拼结构', exact: true }).click();
    await genResponse;
    assert.ok(structureRequests.some(r => r.method === 'GET' && r.search.includes('openingStatuses=unsubmitted')), 'prioritized refill UI button must query openingStatuses=unsubmitted');
    const genCall = structureRequests.find(r => r.method === 'POST' && r.path.endsWith('/generate'));
    assert.ok(genCall, 'prioritized refill submitted /generate');
    assert.equal(genCall.body.fillMissingOpenings, true);
    assert.deepEqual(genCall.body.openingStatuses, ['unsubmitted']);

    // 4) Unfinished export counter appears ONLY after export starts
    exportStarted = true;
    unfinishedExportFiles = 2;
    await page.reload();
    await page.getByTestId('unfinished-export-counter').waitFor();
    assert.match(await page.getByTestId('unfinished-export-counter').innerText(), /未写完视频文件\s*2/);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(forbiddenExports, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const k of envNames) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (scratch) {
      assert.ok(resolve(scratch).startsWith(artifactRoot + sep));
      await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }).catch(() => {});
    }
  }
});
