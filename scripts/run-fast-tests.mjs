#!/usr/bin/env node
/**
 * Fast, zero-browser, zero-FFmpeg test runner for local development and CI.
 * Runs scripts, @daocut/shared, @daocut/desktop (non-FFmpeg), and all fast
 * packages/daocut suites inside an isolated environment.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const DAOCUT_TEST_DIRS = [
  ['src', /\.test\.mjs$/],
  ['studio', /\.test\.mjs$/],
  ['studio/server', /\.test\.mjs$/],
  ['studio/server/providers', /\.test\.mjs$/],
  ['studio/ui/src/editor', /\.test\.ts$/],
  ['studio/ui/src/lib', /\.test\.ts$/],
  ['studio/ui/src/components', /\.test\.ts$/],
];

const DESKTOP_TEST_DIRS = [
  ['src', /\.test\.mjs$/],
  ['scripts', /\.test\.mjs$/],
];

const DESKTOP_EXCLUDE = new Set([
  'src/company-offline-browser.test.mjs',
  'src/company-quota-http.test.mjs',
  'src/visual-review-desktop-e2e.test.mjs',
  'src/ffmpeg-runtime.test.mjs',
  'scripts/publish-lan-update.test.mjs',
]);

const HEAVY_CONTENT_RE = /playwright|chromium|browser-pool|renderFilm|\bstageOf\b|execFileSync\(\s*['"]ff(?:mpeg|probe)|execFile\(\s*['"]ff(?:mpeg|probe)|spawn(?:Sync)?\(\s*['"]ff(?:mpeg|probe)|\b(?:exec|run)\(\s*['"]ff(?:mpeg|probe)|\bfetchFfmpeg\b|\bffmpeg\(|from\s+['"][^'"]*company-service|from\s+['"][^'"]*\/(?:render|timeline|look|seekable|exports|derived|pageframes)\.mjs['"]|from\s+['"][^'"]*\/stage\.js['"]/;

const DAOCUT_EXTRA_EXCLUDE = new Set([
  'src/encoders.test.mjs',
  'src/host-clock.test.mjs',
  'src/process-cancellation.test.mjs',
  'src/render-cancel-stages.test.mjs',
  'src/render-encoder-close.test.mjs',
  'src/seekable-cancellation.test.mjs',
  'src/shared.test.mjs',
  'studio/client.test.mjs',
  'studio/selection-toolbar.test.mjs',
  'studio/server/cover.test.mjs',
  'studio/server/existing-analysis-publication.test.mjs',
  'studio/server/export-audio-cancellation.test.mjs',
  'studio/server/history.test.mjs',
  'studio/server/main.test.mjs',
  'studio/server/product-analysis-demo.test.mjs',
  'studio/server/server.test.mjs',
  'studio/server/shared-project-open-server.test.mjs',
]);

function discoverTests(baseDir, dirSpecs) {
  const found = [];
  for (const [sub, pattern] of dirSpecs) {
    const dir = join(baseDir, sub);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir).sort()) {
      if (pattern.test(entry)) found.push(`${sub}/${entry}`);
    }
  }
  return found;
}

function buildIsolatedEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('OPENFILM_') || key.startsWith('DAOCUT_COMPANY_')) delete env[key];
  }
  const isolatedRoot = env.RUNNER_TEMP
    ? join(env.RUNNER_TEMP, 'daocut-test-fast')
    : join(ROOT, '.tmp', 'test-fast');
  const tempDir = join(isolatedRoot, 'temp');
  const companyData = join(isolatedRoot, 'company-data');
  const companyUpdates = join(isolatedRoot, 'company-updates');
  const companyTestRoot = join(isolatedRoot, 'company-test');
  const overrides = {
    DAOCUT_HOME: join(isolatedRoot, 'desktop'),
    DAOCUT_STUDIO_HOME: join(isolatedRoot, 'studio'),
    DAOCUT_SHARED_HOME: join(isolatedRoot, 'shared'),
    DAOCUT_LIBRARY: join(isolatedRoot, 'projects'),
    DAOCUT_EXPORTS: join(isolatedRoot, 'exports'),
    DAOCUT_TRASH_DIR: join(isolatedRoot, 'trash'),
    DAOCUT_COMPANY_TEST_ROOT: companyTestRoot,
    DAOCUT_COMPANY_DATA: companyData,
    DAOCUT_COMPANY_UPDATES: companyUpdates,
    TEMP: tempDir,
    TMP: tempDir,
  };
  for (const [key, value] of Object.entries(overrides)) {
    env[key] = value;
  }
  for (const dir of [tempDir, companyData, companyUpdates, companyTestRoot]) {
    mkdirSync(dir, { recursive: true });
  }
  env.ELECTRON_SKIP_BINARY_DOWNLOAD = '1';
  env.DAOCUT_NO_UPDATE_CHECK = '1';
  return env;
}

function runSuite(label, cwd, args, env) {
  const started = Date.now();
  console.log(`\n=== [test:fast] ${label} ===`);
  const res = spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (res.status !== 0) {
    console.error(`[test:fast] FAILED: ${label} (exit ${res.status ?? 1}, ${elapsed}s)`);
    process.exit(res.status ?? 1);
  }
  console.log(`[test:fast] PASS: ${label} (${elapsed}s)`);
}

function main() {
  const env = buildIsolatedEnv();
  const totalStart = Date.now();

  runSuite('scripts (1 file)', ROOT, [
    '--test', '--test-concurrency=1',
    'scripts/check-arch.test.mjs',
  ], env);

  const sharedDir = join(ROOT, 'packages', 'shared');
  const sharedTests = discoverTests(sharedDir, [['src', /\.test\.ts$/]]);
  runSuite(`@daocut/shared (${sharedTests.length} files)`, sharedDir, [
    '--import', 'tsx', '--test', '--test-concurrency=1',
    ...sharedTests,
  ], env);

  const desktopDir = join(ROOT, 'apps', 'desktop');
  const desktopTests = discoverTests(desktopDir, DESKTOP_TEST_DIRS)
    .filter((file) => !DESKTOP_EXCLUDE.has(file));
  runSuite(`@daocut/desktop (${desktopTests.length} files)`, desktopDir, [
    '--test', '--test-timeout=60000',
    ...desktopTests,
  ], env);

  const daocutDir = join(ROOT, 'packages', 'daocut');
  const daocutTests = discoverTests(daocutDir, DAOCUT_TEST_DIRS).filter((file) => {
    if (file.includes('-browser.test.') || DAOCUT_EXTRA_EXCLUDE.has(file)) return false;
    const text = readFileSync(join(daocutDir, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    return !HEAVY_CONTENT_RE.test(text);
  });
  runSuite(`packages/daocut fast (${daocutTests.length} files)`, daocutDir, [
    '--test', '--test-concurrency=4', '--test-timeout=60000',
    ...daocutTests,
  ], env);

  const totalSec = ((Date.now() - totalStart) / 1000).toFixed(1);
  console.log(`\n[test:fast] ALL PASSED (${1 + sharedTests.length + desktopTests.length + daocutTests.length} files in ${totalSec}s)`);
}

main();
