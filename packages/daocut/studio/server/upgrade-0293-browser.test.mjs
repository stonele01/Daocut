// Playwright E2E regression for 0.2.93 UI positioning, non-overlapping layouts, and team export history confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startStudio } from './server.mjs';
import { writeProductAnalysis } from './product-analysis.mjs';
import { confirmProductTranscript } from './product-transcription.mjs';
import { writeProjectFilm } from './film.mjs';

const tmpRoot = resolve(import.meta.dirname, '../../../../.tmp/verify-0293/browser');

function rectsOverlap(a, b, tolerance = 1) {
  if (!a || !b) return false;
  return !(
    a.right <= b.left + tolerance ||
    a.left >= b.right - tolerance ||
    a.bottom <= b.top + tolerance ||
    a.top >= b.bottom - tolerance
  );
}

test('0.2.93 browser E2E: whole-live placement, zero UI overlap across viewports, export history badges, and skip-exported modal', { timeout: 90000 }, async () => {
  await mkdir(tmpRoot, { recursive: true });
  const scratch = await mkdtemp(join(tmpRoot, 'ui-'));
  const keys = ['DAOCUT_HOME', 'DAOCUT_STUDIO_HOME', 'DAOCUT_SHARED_HOME', 'DAOCUT_LIBRARY', 'DAOCUT_EXPORTS', 'DAOCUT_TRASH_DIR', 'DAOCUT_NO_UPDATE_CHECK', 'OPENFILM_HOME', 'OPENFILM_LIBRARY', 'OPENFILM_EXPORTS', 'TEMP', 'TMP'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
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
  delete process.env.OPENFILM_HOME;
  delete process.env.OPENFILM_LIBRARY;
  delete process.env.OPENFILM_EXPORTS;
  await Promise.all(['home', 'studio', 'shared', 'library', 'exports', 'trash', 'tmp'].map(d => mkdir(join(scratch, d), { recursive: true })));

  let studio, browser;
  const pageErrors = [], batchPosts = [];

  try {
    const editorDir = resolve(process.env.DAOCUT_STRUCTURE_UI || resolve(import.meta.dirname, '../ui/dist'));
    studio = await startStudio({ port: 0, editorDir, openBrowser() {}, authorizeTask: async () => {} });
    const api = async (path, method = 'GET', body) => {
      const res = await fetch(`${studio.origin}${path}`, {
        method,
        headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data = await res.json();
      assert.equal(res.status, 200, JSON.stringify(data));
      return data;
    };

    const projPath = join(scratch, 'library', 'ui-0293');
    const { project } = await api('/api/projects', 'POST', { path: projPath, name: '0.2.93界面与协同验收' });
    await mkdir(join(projPath, 'assets'), { recursive: true });
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=navy:size=96x160:rate=10:duration=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', join(projPath, 'assets/synthetic.mp4'),
    ], { windowsHide: true });
    await writeFile(join(projPath, 'assets/synthetic.vtt'), [
      'WEBVTT', '',
      '00:00:00.000 --> 00:00:03.000', '这是黄金三秒开头', '',
      '00:00:03.000 --> 00:00:08.000', '核心卖点非常清晰', '',
      '00:00:08.000 --> 00:00:11.000', '现在下单立即发货', '',
    ].join('\n'));
    await confirmProductTranscript(projPath, { id: 's1', assetPath: 'assets/synthetic.mp4', durationMs: 12000 }, { durationMs: 12000, sourceConfirmed: true });
    const scope = { sourceId: 's1', productId: 'p1', intervalId: 'i1', startMs: 0, endMs: 12000 };
    const clips = [
      { candidateId: 'c1', sourceId: 's1', assetPath: 'assets/synthetic.mp4', startMs: 0, endMs: 3000, text: '这是黄金三秒开头', roles: ['hook'], coreIds: [] },
      { candidateId: 'c2', sourceId: 's1', assetPath: 'assets/synthetic.mp4', startMs: 3000, endMs: 8000, text: '核心卖点非常清晰', roles: ['core'], coreIds: ['k1'] },
      { candidateId: 'c3', sourceId: 's1', assetPath: 'assets/synthetic.mp4', startMs: 8000, endMs: 11000, text: '现在下单立即发货', roles: ['purchase'], coreIds: [] },
    ];
    await writeProductAnalysis(projPath, {
      version: 1,
      sources: [{ id: 's1', assetPath: 'assets/synthetic.mp4', durationMs: 12000 }],
      products: [{ id: 'p1', name: '防重叠测试商品', sourceIds: ['s1'] }],
      intervals: [{ id: 'i1', sourceId: 's1', productId: 'p1', startMs: 0, endMs: 12000, scopeStatus: 'confirmed' }],
      candidates: clips.map((c, idx) => ({ ...c, id: c.candidateId, productId: 'p1', intervalId: 'i1', cueRange: [idx, idx], tags: ['卖点'], origin: 'test', version: 1 })),
      discoveryApplied: [{ sourceId: 's1', runId: 'run-1' }],
    });
    await writeProjectFilm(projPath, { stage: { w: 96, h: 160 }, tracks: [{ clips: [{ id: 'f1', src: 'assets/synthetic.mp4', at: 0, time: [0, 2] }] }] });

    const plans = [
      { id: 'plan-exported-1', version: 'ai-structure-plans-v10', scope, speed: 1.3, durationMs: 8461, coreIds: ['k1'], coreLabels: { k1: '卖点' }, clips },
      { id: 'plan-unexported-2', version: 'ai-structure-plans-v10', scope, speed: 1.3, durationMs: 8461, coreIds: ['k1'], coreLabels: { k1: '卖点' }, clips },
      { id: 'plan-exported-3', version: 'ai-structure-plans-v10', scope, speed: 1.3, durationMs: 8461, coreIds: ['k1'], coreLabels: { k1: '卖点' }, clips },
    ];
    const exportHistory = {
      'plan-exported-1': {
        count: 2,
        latest: { id: 'h1', exporterName: '张三', exporterAccount: 'zhangsan', exportedAt: '2026-11-25T09:15:00.000Z', method: 'jianying-batch-separate', methodLabel: '剪映草稿' },
        records: [
          { id: 'h1', exporterName: '张三', exporterAccount: 'zhangsan', exportedAt: '2026-11-25T09:15:00.000Z', method: 'jianying-batch-separate', methodLabel: '剪映草稿' },
          { id: 'h0', exporterName: '王五', exporterAccount: 'wangwu', exportedAt: '2026-11-25T08:00:00.000Z', method: 'video', methodLabel: '导出成片' },
        ],
      },
      'plan-exported-3': {
        count: 1,
        latest: { id: 'h2', exporterName: '李四', exporterAccount: 'lisi', exportedAt: '2026-11-25T10:30:00.000Z', method: 'jianying-batch-combined', methodLabel: '剪映合并草稿' },
        records: [
          { id: 'h2', exporterName: '李四', exporterAccount: 'lisi', exportedAt: '2026-11-25T10:30:00.000Z', method: 'jianying-batch-combined', methodLabel: '剪映合并草稿' },
        ],
      },
    };
    const batches = [{
      id: 'batch0000000000000000001',
      createdAt: new Date().toISOString(),
      status: 'running',
      folder: join(scratch, 'exports/out-1'),
      storageFolder: join(scratch, 'exports/out-1'),
      destination: 'jianying',
      mode: 'combined',
      planCount: 2,
      total: 1,
      completed: 0,
      failed: 0,
      progress: 0.48,
      items: [{ id: '000', planId: 'plan-exported-1', label: '合并 2 条方案', exportName: '测试合并工程', status: 'running', progress: 0.48, outputs: [], retryable: false }],
    }];

    browser = await chromium.launch({
      executablePath: process.env.DAOCUT_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.addInitScript(() => {
      const companyState = {
        configured: true,
        serverUrl: 'https://192.168.10.32:4715',
        companyName: '稻田公司',
        status: 'signed-in',
        user: { id: 'u-me', username: 'zhaoliu', name: '赵六', role: 'employee', enabled: true },
        appVersion: '0.2.93',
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
      return route.continue();
    });
    await page.route('**/live-analysis**', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { transcription: { status: 'complete', segments: [] }, analysis: { status: 'complete', intervalId: 'i1', productId: 'p1', rangeStartMs: 0, rangeEndMs: 12000, stale: false } } })
      : route.fulfill({ status: 409, json: { error: 'blocked' } }));
    await page.route('**/structure-plans**', route => route.fulfill({
      json: {
        status: 'complete',
        version: 'ai-structure-plans-v10',
        currentRulesVersion: 'ai-structure-plans-v11',
        taskKey: 'task-ui-0293',
        context: { ...scope, visibility: 'shared' },
        plans,
        usablePlanIds: plans.map(p => p.id),
        complete: true,
        materialComplete: true,
        allValidCombinationsEnumerated: true,
        issues: [],
        requestCount: 0,
        exportHistory,
      },
    }));
    await page.route(`**/api/projects/${project.id}/structure-export-history`, route => route.fulfill({ json: { history: exportHistory, teamStatus: 'current' } }));
    await page.route(`**/api/projects/${project.id}/structure-exports**`, route => {
      const req = route.request();
      if (req.method() === 'GET') {
        return route.fulfill({ json: { batches, folder: join(scratch, 'exports'), jianyingFolder: join(scratch, 'jy-drafts') } });
      }
      const body = req.postDataJSON();
      batchPosts.push(body);
      return route.fulfill({ json: batches[0] });
    });

    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    const productMode = page.getByRole('button', { name: '商品与结构', exact: true });
    await productMode.waitFor();
    await productMode.click();
    const productCard = page.locator('[data-product-card="p1"]');
    await productCard.waitFor();
    await productCard.getByRole('button', { name: '拼结构', exact: true }).click();

    const panel = page.getByRole('complementary', { name: '公共结构方案' });
    await panel.locator('[data-structure-plan="plan-exported-1"]').waitFor();

    // Check layout geometry at both 1280x720 and 1440x900
    for (const vp of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(120);

      const geometry = await page.evaluate(() => {
        const box = el => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const aside = document.querySelector('aside[aria-label="公共结构方案"]');
        const btns = [...aside.querySelectorAll('button')];
        const findBtn = text => btns.find(b => b.textContent?.trim() === text);
        const spans = [...aside.querySelectorAll('span')];
        const speedSpan = spans.find(s => s.textContent?.includes('倍速'));
        const outerSummary = [...aside.querySelectorAll('summary')].find(s => s.textContent?.includes('剪映批量导出'));
        const innerSummary = [...aside.querySelectorAll('summary')].find(s => s.textContent?.includes('导出中'));
        const progressEl = aside.querySelector('progress[aria-label="批量导出进度"]');
        const titlebarWholeLive = [...document.querySelectorAll('[data-titlebar] button')].filter(b => b.textContent?.includes('整场分析'));
        return {
          titlebarWholeLiveCount: titlebarWholeLive.length,
          aside: box(aside),
          recompose: box(findBtn('按当前规则重拼')),
          wholeLive: box(findBtn('整场分析')),
          speedSpan: box(speedSpan),
          refreshBtn: box(findBtn('刷新读取')),
          selectAllBtn: box(findBtn('全选全部方案')),
          outerSummary: box(outerSummary),
          innerSummary: box(innerSummary),
          progress: box(progressEl),
        };
      });

      assert.equal(geometry.titlebarWholeLiveCount, 0, '整场分析 must not be in topbar');
      assert.ok(geometry.recompose && geometry.wholeLive, '按当前规则重拼 and 整场分析 must both exist');
      assert.ok(geometry.wholeLive.top >= geometry.recompose.bottom - 1, `整场分析 must sit below 按当前规则重拼 at ${vp.width}x${vp.height}`);
      assert.ok(!rectsOverlap(geometry.speedSpan, geometry.refreshBtn), `1.3x label and 刷新读取 must not overlap at ${vp.width}x${vp.height}`);
      assert.ok(!rectsOverlap(geometry.wholeLive, geometry.speedSpan), `整场分析 and speed row must not overlap at ${vp.width}x${vp.height}`);
      assert.ok(!rectsOverlap(geometry.speedSpan, geometry.selectAllBtn), `speed row and 全选全部方案 must not overlap at ${vp.width}x${vp.height}`);
      assert.ok(!rectsOverlap(geometry.outerSummary, geometry.innerSummary), `展开批次导出 summary and batch summary must not overlap at ${vp.width}x${vp.height}`);
      assert.ok(!rectsOverlap(geometry.innerSummary, geometry.progress), `batch summary and progress bar must not overlap at ${vp.width}x${vp.height}`);
      assert.ok(geometry.progress.top >= geometry.innerSummary.bottom - 1, `progress bar must be strictly below inner summary at ${vp.width}x${vp.height}`);
    }

    // Verify exportHistory badges
    const badge1 = panel.locator('[data-structure-plan="plan-exported-1"] [data-plan-exported="true"]');
    await badge1.waitFor();
    const badge1Text = await badge1.innerText();
    assert.match(badge1Text, /已导出 · 张三（\d{2}-\d{2} \d{2}:\d{2}）/);
    assert.match(badge1Text, /共2次/);
    assert.equal(await panel.locator('[data-structure-plan="plan-unexported-2"] [data-plan-exported="true"]').count(), 0);

    // A teammate completes another export while the same cards stay open.
    const exported = exportHistory['plan-exported-1'];
    const latest = { ...exported.latest, id: 'other-client', exporterName: '同事乙', exportedAt: '2026-11-25T11:30:00.000Z' };
    exportHistory['plan-exported-1'] = { count: 3, latest, records: [latest, ...exported.records] };
    await badge1.filter({ hasText: '同事乙' }).waitFor({ timeout: 7000 });
    assert.match(await badge1.innerText(), /共3次/);

    // Check plan 1 (exported) + plan 2 (unexported), test "skip exported"
    await panel.locator('[data-structure-plan="plan-exported-1"]').getByRole('checkbox', { name: '选择方案 1 导出' }).check();
    await panel.locator('[data-structure-plan="plan-unexported-2"]').getByRole('checkbox', { name: '选择方案 2 导出' }).check();
    const exportBtn = page.getByRole('button', { name: '导出', exact: true });
    await exportBtn.click();
    const exportDialog = page.getByRole('dialog', { name: '导出', exact: true });
    await exportDialog.waitFor();
    await exportDialog.getByRole('button', { name: '批量导出 2 份剪映草稿', exact: true }).click();

    const dupDialog = page.getByRole('dialog', { name: '已导出方案提醒', exact: true });
    await dupDialog.waitFor();
    await dupDialog.getByText('方案 001', { exact: true }).waitFor();
    await dupDialog.getByRole('button', { name: /跳过已导出项，仅导出未导出方案/ }).click();
    await dupDialog.waitFor({ state: 'hidden' });
    await exportDialog.waitFor({ state: 'hidden' });

    assert.equal(batchPosts.length, 1);
    assert.deepEqual(batchPosts[0].planIds, ['plan-unexported-2']);
    assert.equal(batchPosts[0].exporterName, '赵六');

    // Re-check plan 1 + plan 2, test "re-export all"
    await panel.locator('[data-structure-plan="plan-exported-1"]').getByRole('checkbox', { name: '选择方案 1 导出' }).check();
    await panel.locator('[data-structure-plan="plan-unexported-2"]').getByRole('checkbox', { name: '选择方案 2 导出' }).check();
    await exportBtn.click();
    await exportDialog.waitFor();
    await exportDialog.getByRole('button', { name: '批量导出 2 份剪映草稿', exact: true }).click();
    await dupDialog.waitFor();
    await dupDialog.getByRole('button', { name: '仍全部重新导出', exact: true }).click();
    await dupDialog.waitFor({ state: 'hidden' });
    await exportDialog.waitFor({ state: 'hidden' });

    assert.equal(batchPosts.length, 2);
    assert.deepEqual(batchPosts[1].planIds, ['plan-exported-1', 'plan-unexported-2']);
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
});
