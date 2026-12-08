#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildBaselineFromScan, checkArch, tightenBaseline } from './check-arch-rules.mjs';

const SKIP_DIR_RE = /(^|\/)(node_modules|dist|\.dev|\.release|\.git|\.tmp)\//;
const INTERESTING_RE = /\.(mjs|js|cjs|ts|tsx|txt|md|json|ps1|yml|yaml|html)$/;
const BASELINE_REL = 'scripts/arch-baseline.json';

function walkDir(dir, root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = relative(root, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (SKIP_DIR_RE.test(`${rel}/`)) continue;
      walkDir(full, root, out);
    } else if (entry.isFile() && !SKIP_DIR_RE.test(rel)) {
      out.push(rel);
    }
  }
  return out;
}

export function listWorkspaceFiles(root) {
  if (existsSync(join(root, '.git'))) {
    const res = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status === 0) {
      return [...new Set(res.stdout.split('\0').filter(Boolean))]
        .filter((f) => !SKIP_DIR_RE.test(f) && existsSync(join(root, f)) && statSync(join(root, f)).isFile())
        .sort();
    }
  }
  return walkDir(root, root).sort();
}

export function loadFilesMap(root) {
  const paths = listWorkspaceFiles(root);
  const files = new Map();
  for (const rel of paths) {
    if (!INTERESTING_RE.test(rel) && rel !== 'AGENTS.md' && rel !== 'GEMINI.md') continue;
    try {
      files.set(rel, readFileSync(join(root, rel), 'utf8'));
    } catch {
      // Skip unreadable entries
    }
  }
  return files;
}

function formatReport({ violations, infos, baseline }) {
  const lines = [];
  const byRule = new Map();
  for (const v of violations) {
    const arr = byRule.get(v.rule) || [];
    arr.push(v);
    byRule.set(v.rule, arr);
  }
  lines.push(`Architecture check: ${violations.length} violation(s), ${infos.length} cleared item(s).`);
  if (baseline) {
    const prodCount = baseline.prodPathCounts ? Object.keys(baseline.prodPathCounts).length : (baseline.prodPathAllow || []).length;
    lines.push(
      `Baseline counts -> largeFiles: ${Object.keys(baseline.largeFiles || {}).length}, versionNamedTests: ${(baseline.versionNamedTests || []).length}, prodPathCounts: ${prodCount}, layerAllow: ${(baseline.layerAllow || []).length}, orphanPromptAllow: ${(baseline.orphanPromptAllow || []).length}`,
    );
  }
  for (const [rule, list] of [...byRule.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`\n[${rule}] (${list.length})`);
    for (const item of list) lines.push(`  - ${item.file}: ${item.detail}`);
  }
  if (infos.length > 0) {
    lines.push(`\n[INFO] (${infos.length})`);
    for (const item of infos) lines.push(`  - ${item.file}: ${item.detail}`);
  }
  return lines.join('\n');
}

function main() {
  const { values: opts } = parseArgs({
    options: {
      dir: { type: 'string' },
      strict: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      'init-baseline': { type: 'boolean', default: false },
      'update-baseline': { type: 'boolean', default: false },
    },
  });

  const root = resolve(opts.dir ?? join(import.meta.dirname, '..'));
  const baselinePath = join(root, BASELINE_REL);
  const files = loadFilesMap(root);

  if (opts['init-baseline']) {
    if (existsSync(baselinePath)) {
      console.error(`Refusing --init-baseline: ${BASELINE_REL} already exists. Use --update-baseline to tighten.`);
      process.exit(1);
    }
    const scan = checkArch({ files, baseline: null });
    const next = buildBaselineFromScan(scan.candidates);
    writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    console.log(`Initialized ${BASELINE_REL}:`);
    console.log(`  largeFiles: ${Object.keys(next.largeFiles).length}`);
    console.log(`  versionNamedTests: ${next.versionNamedTests.length}`);
    console.log(`  prodPathCounts: ${Object.keys(next.prodPathCounts).length}`);
    for (const [p, c] of Object.entries(next.prodPathCounts)) console.log(`    * ${p} (${c})`);
    console.log(`  layerAllow: ${next.layerAllow.length}`);
    for (const e of next.layerAllow) console.log(`    * ${e}`);
    console.log(`  orphanPromptAllow: ${next.orphanPromptAllow.length}`);
    for (const p of next.orphanPromptAllow) console.log(`    * ${p}`);
    return;
  }

  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
  if (opts['update-baseline']) {
    if (!baseline) {
      console.error(`Cannot --update-baseline: ${BASELINE_REL} does not exist. Run --init-baseline first.`);
      process.exit(1);
    }
    const scan = checkArch({ files, baseline: null });
    const tightened = tightenBaseline(baseline, files, scan.candidates);
    writeFileSync(baselinePath, `${JSON.stringify(tightened, null, 2)}\n`, 'utf8');
    console.log(`Tightened ${BASELINE_REL}.`);
    return;
  }

  const result = checkArch({ files, baseline });
  if (opts.json) {
    console.log(JSON.stringify({ violations: result.violations, infos: result.infos }, null, 2));
  } else {
    console.log(formatReport({ ...result, baseline }));
  }
  if (opts.strict && result.violations.length > 0) {
    process.exit(1);
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isCli) main();
