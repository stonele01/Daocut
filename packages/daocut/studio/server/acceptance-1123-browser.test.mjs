// Isolated Playwright E2E regression covering restored original UI/settings, whole-live Intercept 1 (existing data guard & double-confirm reset), and Intercept 2 (cooperative pause & resume).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { startStudio } from './server.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { confirmProductTranscript } from './product-transcription.mjs';
import { writeProjectFilm } from './film.mjs';

const artifactRoot = resolve(process.env.DAOCUT_ACCEPTANCE_BROWSER_ROOT || resolve(import.meta.dirname, '../../../../.tmp/acceptance-1123-browser'));

test('0.2.91 browser E2E: restored original UI/settings, whole-live existing-data intercept, double-confirm reset, and cooperative pause/resume', { timeout: 60000 }, async () => {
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
  const pageErrors = [], forbiddenExports = [], wholeLiveCalls = [];
  let wholeLivePhase = 'idle'; // 'idle' | 'running' | 'paused' | 'complete'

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

    const projPath = join(scratch, 'library', 'live-0291-ui');
    const { project } = await api('/api/projects', 'POST', { path: projPath, name: '0.2.91整场拦截与暂停验收' });
    await mkdir(join(projPath, 'assets'), { recursive: true });
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=96x160:rate=5:duration=20',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=20',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y',
      join(projPath, 'assets/synthetic.mp4'),
    ], { windowsHide: true });
    await writeFile(join(projPath, 'assets/synthetic.vtt'), [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:10.000',
      '黑豆浆开场香浓丝滑',
      '',
      '00:00:10.000 --> 00:00:20.000',
      '配料表只有黑豆和冰糖',
      '',
    ].join('\n'));
    await confirmProductTranscript(projPath, { id: 's1', assetPath: 'assets/synthetic.mp4', durationMs: 20000 }, { durationMs: 20000, sourceConfirmed: true });
    await writeProductAnalysis(projPath, {
      version: 1,
      sources: [{ id: 's1', assetPath: 'assets/synthetic.mp4', durationMs: 20000 }],
      products: [{ id: 'p1', name: '豆浆', sourceIds: ['s1'] }],
      intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 20000, scopeStatus: 'confirmed' }],
      candidates: [],
      discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
    });
    await writeProjectFilm(projPath, { stage: { w: 96, h: 160 }, tracks: [{ clips: [{ id: 'clip-1', src: 'assets/synthetic.mp4', at: 0, time: [0, 5] }] }] });

    browser = await chromium.launch({
      executablePath: process.env.DAOCUT_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', err => pageErrors.push(err.message));

    // Inject mock company host to verify restored SettingsModal General + Company Service entry
    await page.addInitScript(() => {
      const companyState = {
        configured: true,
        serverUrl: 'https://192.168.10.32:4715',
        companyName: '稻田公司',
        status: 'signed-in',
        user: { id: 'u1', username: 'tester', name: '测试员工', role: 'employee', enabled: true },
        appVersion: '0.2.91',
      };
      window.daocutHost = {
        company: {
          state: async () => companyState,
          importProfile: async () => companyState,
          login: async () => companyState,
          logout: async () => ({ ...companyState, status: 'signed-out', user: undefined }),
          refresh: async () => companyState,
          submitFeedback: async () => ({ feedback: { id: 'f1', category: 'bug', title: '', description: '' } }),
          feedback: async () => ({ feedback: [] }),
          feedbackDetails: async () => ({ feedback: { id: 'f1', category: 'bug', title: '', description: '' } }),
          openAdmin: async () => {},
          onChange: () => () => {},
        },
      };
    });

    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (![studio.origin, studio.filmOrigin].includes(url.origin)) return route.abort();
      if (route.request().method() !== 'GET' && /\/(?:exports|structure-exports)(?:\/|$)/.test(url.pathname)) {
        forbiddenExports.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });

    let reportExistingOnStatus = true;
    let statusReadCount = 0;
    let mockEmptyProductAnalysis = false;
    await page.route(`**/api/projects/${project.id}/product-analysis`, route => {
      if (mockEmptyProductAnalysis && route.request().method() === 'GET') {
        return route.fulfill({ json: { analysis: { version: 1, sources: [{ id: 's1', assetPath: 'assets/live.mp4', durationMs: 12000 }], products: [], intervals: [], candidates: [] } } });
      }
      return route.continue();
    });
    await page.route(`**/api/projects/${project.id}/whole-live/**`, route => {
      const req = route.request();
      const url = new URL(req.url());
      const body = req.method() === 'GET' ? undefined : req.postDataJSON();
      wholeLiveCalls.push({ method: req.method(), path: url.pathname, body });
      if (req.method() === 'GET') statusReadCount++;
      const hasExisting = reportExistingOnStatus || statusReadCount >= 2;
      const existing = hasExisting ? {
        hasExisting: true,
        transcriptCount: 1,
        productCount: 1,
        intervalCount: 1,
        analyzedIntervalCount: 0,
        candidateCount: 0,
        planCount: 0,
      } : {
        hasExisting: false,
        transcriptCount: 0,
        productCount: 0,
        intervalCount: 0,
        analyzedIntervalCount: 0,
        candidateCount: 0,
        planCount: 0,
      };
      if (url.pathname.endsWith('/start')) {
        wholeLivePhase = 'running';
        return route.fulfill({
          json: {
            version: 1,
            id: 'wl-1',
            status: 'running',
            active: true,
            existing,
            sources: { s1: { transcribe: 'complete', discover: 'complete' } },
            products: { p1: { productId: 'p1', name: '豆浆', sourceId: 's1', intervalIds: ['i1'], analyze: { status: 'running', completedIntervals: [], failedIntervals: {} }, compose: { status: 'idle', planCount: 0 } } },
          },
        });
      }
      if (url.pathname.endsWith('/pause')) {
        wholeLivePhase = 'paused';
        return route.fulfill({
          json: {
            version: 1,
            id: 'wl-1',
            status: 'paused',
            active: false,
            resumable: true,
            existing,
            sources: { s1: { transcribe: 'complete', discover: 'complete' } },
            products: { p1: { productId: 'p1', name: '豆浆', sourceId: 's1', intervalIds: ['i1'], analyze: { status: 'paused', completedIntervals: [], failedIntervals: {} }, compose: { status: 'paused', planCount: 0 } } },
          },
        });
      }
      return route.fulfill({
        json: {
          status: wholeLivePhase,
          active: wholeLivePhase === 'running',
          existing,
          sources: wholeLivePhase === 'idle' ? {} : { s1: { transcribe: 'complete', discover: 'complete' } },
          products: wholeLivePhase === 'idle' ? {} : { p1: { productId: 'p1', name: '豆浆', sourceId: 's1', intervalIds: ['i1'], analyze: { status: wholeLivePhase === 'paused' ? 'paused' : 'running', completedIntervals: [], failedIntervals: {} }, compose: { status: wholeLivePhase === 'paused' ? 'paused' : 'idle', planCount: 0 } } },
        },
      });
    });

    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);

    // 1) Verify restored SettingsModal: General has NO 共享分析与素材映射, and 公司账号 entry is present
    const menuBtn = page.getByRole('button', { name: '设置', exact: true }).first();
    await menuBtn.waitFor();
    await menuBtn.click();
    const settingsDialog = page.getByRole('dialog');
    await settingsDialog.waitFor();
    assert.equal(await settingsDialog.getByText('共享分析与素材映射').count(), 0, 'General settings must remain original without 4955090 embedded section');
    const companyTab = settingsDialog.getByRole('button', { name: '公司账号', exact: true });
    await companyTab.waitFor();
    await companyTab.click();
    await settingsDialog.getByText('测试员工 · tester').waitFor();
    await settingsDialog.getByText('https://192.168.10.32:4715').waitFor();
    await settingsDialog.getByRole('button', { name: /完成|关闭|Done|Close/i }).click();
    await settingsDialog.waitFor({ state: 'hidden' });

    // 2) Verify 整场分析 is hidden when existing analysis is already present (0.2.102 safety guard) and NOT in topbar
    const titlebar = page.locator('[data-titlebar]');
    const plansAside = page.getByRole('complementary', { name: '公共结构方案' });
    await plansAside.waitFor();
    assert.equal(await titlebar.getByRole('button', { name: '整场分析', exact: true }).count(), 0, '整场分析 must not stay in top titlebar');
    assert.equal(await plansAside.getByRole('button', { name: '整场分析', exact: true }).count(), 0, '整场分析 must not appear in right aside');

    // 2b) Verify ExportTray hides internal batch jobs, shifts left when 公共方案 opens (no overlap), and snaps back when collapsed
    await page.route(`**/api/projects/${project.id}/exports`, route => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({
        json: {
          exports: [
            {
              id: 'manual-visible-job',
              project: project.id,
              name: '0.2.91整场拦截与暂停验收',
              label: '剪映草稿',
              kind: 'nle',
              status: 'running',
              phase: 'encoding',
              progress: 0.42,
              framesDone: 0,
              framesTotal: 0,
              rate: 0,
              etaMs: null,
              encoder: null,
              outputs: [],
              bytes: null,
              alpha: null,
              at: Date.now(),
              startedAt: Date.now(),
              finishedAt: null,
            },
            {
              id: 'internal-batch-snapshot-job',
              project: project.id,
              name: '内部批量快照',
              label: '内部批量快照不应该出现在托盘',
              kind: 'nle',
              status: 'running',
              phase: 'encoding',
              progress: 0.17,
              framesDone: 0,
              framesTotal: 0,
              rate: 0,
              etaMs: null,
              encoder: null,
              outputs: [],
              bytes: null,
              alpha: null,
              internal: true,
              at: Date.now(),
              startedAt: Date.now(),
              finishedAt: null,
            },
          ],
          folder: join(scratch, 'exports'),
          can: { h264: true, hevc: false, hevcAlpha: false, vp9: false, prores: false, mp3: true },
          drafts: { jianying: true, capcut: false },
          subtitles: 2,
        },
      });
    });
    await page.route(`**/api/projects/${project.id}/structure-exports`, route => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({
        json: {
          folder: join(scratch, 'exports'),
          jianyingFolder: join(scratch, 'exports'),
          batches: [{
            id: 'batch0000000000000000001',
            createdAt: new Date().toISOString(),
            status: 'running',
            folder: join(scratch, 'exports'),
            storageFolder: join(scratch, 'exports'),
            destination: 'jianying',
            name: '11.23zhib 2',
            mode: 'combined',
            planCount: 2,
            total: 1,
            completed: 0,
            failed: 0,
            progress: 0.17,
            items: [{ id: '000', planId: 'p1', label: '合并 2 条方案', exportName: '11.23zhib 2', status: 'running', progress: 0.17, outputs: [], retryable: false }],
          }],
        },
      });
    });
    await page.reload();
    await plansAside.waitFor();
    await plansAside.getByText('剪映批量导出 · 0/1').waitFor();
    const trayHeading = page.getByText('正在导出 1 项…');
    await trayHeading.waitFor();
    const trayCard = page.locator('div.fixed.bottom-4').filter({ hasText: '正在导出 1 项…' });
    await trayCard.getByText('剪映草稿', { exact: true }).waitFor();
    assert.equal(await trayCard.getByText('内部批量快照不应该出现在托盘').count(), 0, 'internal batch snapshot jobs must be hidden from ExportTray');
    const asideBox = await plansAside.boundingBox();
    const trayBoxOpen = await trayCard.boundingBox();
    assert.ok(asideBox && trayBoxOpen, 'both plansAside and ExportTray must be visible');
    assert.ok(trayBoxOpen.x + trayBoxOpen.width <= asideBox.x + 1, `ExportTray (${trayBoxOpen.x}+${trayBoxOpen.width}) must stay left of 公共方案 (${asideBox.x})`);
    await plansAside.getByRole('button', { name: '收起方案', exact: true }).click();
    await page.waitForTimeout(260);
    const trayBoxCollapsed = await trayCard.boundingBox();
    assert.ok(trayBoxCollapsed && trayBoxCollapsed.x > trayBoxOpen.x + 200, 'ExportTray must glide back right when 公共方案 collapses');
    await page.getByRole('button', { name: /公共方案/ }).click();
    await plansAside.waitFor();
    await page.unroute(`**/api/projects/${project.id}/exports`);
    await page.unroute(`**/api/projects/${project.id}/structure-exports`);

    // 3) Cooperative pause/resume in left 已有分析读取状态 card (0.2.102 layout)
    wholeLivePhase = 'paused';
    await page.reload();
    await page.getByRole('button', { name: '商品与结构', exact: true }).click();
    const leftStatusCard = page.getByLabel('已有分析读取状态', { exact: true });
    await leftStatusCard.waitFor();
    const resumeBtn = leftStatusCard.getByRole('button', { name: '继续分析', exact: true });
    await resumeBtn.waitFor();
    await resumeBtn.click();
    const pauseBtn = leftStatusCard.getByRole('button', { name: '暂停分析', exact: true });
    await pauseBtn.waitFor();
    const firstStartCall = wholeLiveCalls.find(c => c.method === 'POST' && c.path.endsWith('/start'));
    assert.equal(firstStartCall?.body?.mode, 'resume');

    await pauseBtn.click();
    assert.ok(wholeLiveCalls.some(c => c.method === 'POST' && c.path.endsWith('/whole-live/pause')));
    await resumeBtn.waitFor();
    await resumeBtn.click();
    await pauseBtn.waitFor();
    await pauseBtn.click();
    await resumeBtn.waitFor();
    const startCalls = wholeLiveCalls.filter(c => c.method === 'POST' && c.path.endsWith('/start'));
    assert.equal(startCalls.length, 2);
    assert.equal(startCalls[0].body.mode, 'resume');
    assert.equal(startCalls[1].body.mode, 'resume');

    // 4) Visible 整场分析 discovers existing results on status check -> protection dialog -> double confirmation for reset
    wholeLivePhase = 'idle';
    reportExistingOnStatus = false;
    statusReadCount = 0;
    mockEmptyProductAnalysis = true;
    await page.reload();
    await page.getByRole('button', { name: '商品与结构', exact: true }).click();
    const startBtn = page.getByLabel('已有分析读取状态', { exact: true }).getByRole('button', { name: '整场分析', exact: true });
    await startBtn.waitFor();
    await startBtn.click();
    const protectDialog = page.getByRole('dialog', { name: '已有分析成果保护', exact: true });
    await protectDialog.waitFor();
    await protectDialog.getByRole('button', { name: '取消', exact: true }).click();
    await protectDialog.waitFor({ state: 'hidden' });
    assert.equal(wholeLiveCalls.filter(c => c.method === 'POST' && c.path.endsWith('/start') && c.body?.mode === 'reset').length, 0, 'canceling protection dialog sends zero reset requests');

    statusReadCount = 0;
    await page.reload();
    await page.getByRole('button', { name: '商品与结构', exact: true }).click();
    await startBtn.waitFor();
    await startBtn.click();
    await protectDialog.waitFor();
    await protectDialog.getByRole('button', { name: '复用转写重新分析', exact: true }).click();
    const confirmResetDialog = page.getByRole('dialog', { name: '二次确认复用转写重新分析', exact: true });
    await confirmResetDialog.waitFor();
    assert.equal(wholeLiveCalls.filter(c => c.method === 'POST' && c.path.endsWith('/start') && c.body?.mode === 'reset').length, 0, 'first click only opens second confirmation');
    await confirmResetDialog.getByRole('button', { name: '确认复用转写并重跑', exact: true }).click();
    await confirmResetDialog.waitFor({ state: 'hidden' });
    const resetCalls = wholeLiveCalls.filter(c => c.method === 'POST' && c.path.endsWith('/start') && c.body?.mode === 'reset');
    assert.equal(resetCalls.length, 1, 'second confirmation submits exactly one reset request');
    assert.equal(resetCalls[0].body.confirmReset, true);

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
