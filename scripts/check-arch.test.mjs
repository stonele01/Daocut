import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildBaselineFromScan, checkArch, tightenBaseline } from './check-arch-rules.mjs';

const makeLines = (n) => Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join('\n') + '\n';

test('flags new oversized source and test files, and allows within budget', () => {
  const files = new Map([
    ['packages/daocut/studio/server/ok.mjs', makeLines(400)],
    ['packages/daocut/studio/server/too-big.mjs', makeLines(401)],
    ['packages/daocut/studio/server/ok.test.mjs', makeLines(800)],
    ['packages/daocut/studio/server/too-big.test.mjs', makeLines(801)],
  ]);
  const res = checkArch({ files });
  assert.deepEqual(
    res.violations.map((v) => [v.rule, v.file]),
    [
      ['NEW_LARGE_FILE', 'packages/daocut/studio/server/too-big.mjs'],
      ['NEW_LARGE_FILE', 'packages/daocut/studio/server/too-big.test.mjs'],
    ],
  );
});

test('flags grandfathered file growth and tightens baseline only downward on shrink', () => {
  const initialFiles = new Map([
    ['packages/daocut/studio/server/legacy.mjs', makeLines(600)],
    ['packages/daocut/studio/server/shrink.mjs', makeLines(500)],
  ]);
  const base = buildBaselineFromScan(checkArch({ files: initialFiles }).candidates);

  const grownFiles = new Map([
    ['packages/daocut/studio/server/legacy.mjs', makeLines(605)],
    ['packages/daocut/studio/server/shrink.mjs', makeLines(420)],
  ]);
  const grownRes = checkArch({ files: grownFiles, baseline: base });
  assert.deepEqual(
    grownRes.violations.map((v) => [v.rule, v.file]),
    [['FILE_GREW', 'packages/daocut/studio/server/legacy.mjs']],
  );

  // Shrink below limit clears baseline and never loosens legacy.mjs (605 stays 600)
  const shrunkFiles = new Map([
    ['packages/daocut/studio/server/legacy.mjs', makeLines(605)],
    ['packages/daocut/studio/server/shrink.mjs', makeLines(380)],
  ]);
  const tightened = tightenBaseline(base, shrunkFiles, checkArch({ files: shrunkFiles }).candidates);
  assert.equal(tightened.largeFiles['packages/daocut/studio/server/legacy.mjs'], 600);
  assert.equal(tightened.largeFiles['packages/daocut/studio/server/shrink.mjs'], undefined);

  const afterClear = checkArch({ files: new Map([['packages/daocut/studio/server/shrink.mjs', makeLines(380)]]), baseline: base });
  assert.equal(afterClear.infos[0].rule, 'LARGE_FILE_CLEARED');
});

test('flags new version-named tests while allowing baseline entries', () => {
  const files = new Map([
    ['packages/daocut/studio/server/upgrade-0299.test.mjs', 'test();\n'],
    ['packages/daocut/studio/server/upgrade-02108.test.mjs', 'test();\n'],
    ['packages/daocut/studio/server/spoken-price.test.mjs', 'test();\n'],
  ]);
  const base = buildBaselineFromScan({
    largeFiles: {},
    versionNamedTests: ['packages/daocut/studio/server/upgrade-0299.test.mjs'],
    prodPathCounts: {},
    layerAllow: [],
    orphanPromptAllow: [],
  });
  const res = checkArch({ files, baseline: base });
  assert.deepEqual(
    res.violations.map((v) => [v.rule, v.file]),
    [['VERSION_NAMED_TEST', 'packages/daocut/studio/server/upgrade-02108.test.mjs']],
  );
});

test('flags hardcoded production paths in non-markdown files and skips check-arch self files', () => {
  const files = new Map([
    ['packages/daocut/studio/server/bad.mjs', "const p = 'D:\\\\OpenFilm\\\\Projects';\n"],
    ['scripts/check-arch-rules.mjs', "const p = 'D:\\\\OpenFilm\\\\Projects';\n"],
    ['docs/notes.md', 'Mention D:\\OpenFilm\\Projects in doc only\n'],
  ]);
  const res = checkArch({ files });
  assert.deepEqual(
    res.violations.map((v) => [v.rule, v.file]),
    [['PROD_PATH', 'packages/daocut/studio/server/bad.mjs']],
  );
});

test('flags cross-layer imports across ui->server, shared->apps, service->studio', () => {
  const files = new Map([
    ['packages/daocut/studio/ui/src/foo.ts', "import { x } from '../../server/bar.mjs';\n"],
    ['packages/shared/src/bad.ts', "import { y } from '../../../apps/desktop/src/a.mjs';\n"],
    ['apps/company-service/src/bad.mjs', "import { z } from '../../../packages/daocut/studio/server/x.mjs';\n"],
  ]);
  const res = checkArch({ files });
  assert.equal(res.violations.length, 3);
  assert.ok(res.violations.every((v) => v.rule === 'LAYER'));
});

test('flags AGENTS.md / GEMINI.md drift, missing governance docs, baseline limits, and doc budgets', () => {
  const files = new Map([
    ['AGENTS.md', makeLines(121)],
    ['GEMINI.md', makeLines(10)],
    ['docs/HANDOFF-CURRENT.md', makeLines(301)],
  ]);
  const res = checkArch({ files });
  assert.deepEqual(
    res.violations.map((v) => [v.rule, v.file]),
    [
      ['RULES_DRIFT', 'GEMINI.md'],
      ['DOC_BUDGET', 'AGENTS.md'],
      ['DOC_BUDGET', 'docs/HANDOFF-CURRENT.md'],
    ],
  );

  const missingFiles = new Map([['AGENTS.md', makeLines(5)], ['package.json', '{}']]);
  const missingRes = checkArch({ files: missingFiles });
  assert.deepEqual(
    missingRes.violations.map((v) => [v.rule, v.file]),
    [
      ['MISSING_GOVERNANCE_DOC', 'GEMINI.md'],
      ['MISSING_GOVERNANCE_DOC', 'docs/HANDOFF-CURRENT.md'],
    ],
  );

  const customBase = buildBaselineFromScan(
    { largeFiles: {}, versionNamedTests: [], prodPathCounts: {}, layerAllow: [], orphanPromptAllow: [] },
    { source: 10, test: 20 },
  );
  const limRes = checkArch({ files: new Map([['packages/daocut/studio/server/a.mjs', makeLines(11)]]), baseline: customBase });
  assert.deepEqual(limRes.violations.map((v) => v.rule), ['NEW_LARGE_FILE']);
});

test('flags prodPathCounts growth inside already-baselined files and tightens downward', () => {
  const initFiles = new Map([['apps/company-service/src/service.mjs', "const a = 'D:\\\\OpenFilm\\\\A';\n"]]);
  const base = buildBaselineFromScan(checkArch({ files: initFiles }).candidates);
  const grew = new Map([['apps/company-service/src/service.mjs', "const a = 'D:\\\\OpenFilm\\\\A';\nconst b = 'D:\\\\OpenFilm\\\\B';\n"]]);
  const res = checkArch({ files: grew, baseline: base });
  assert.deepEqual(res.violations.map((v) => [v.rule, v.file]), [['PROD_PATH_GREW', 'apps/company-service/src/service.mjs']]);
  const tightened = tightenBaseline(base, grew, checkArch({ files: grew }).candidates);
  assert.equal(tightened.prodPathCounts['apps/company-service/src/service.mjs'], 1);
});

test('flags unreferenced prompt txt files in studio/server/prompts', () => {
  const files = new Map([
    ['packages/daocut/studio/server/approved-prompts.mjs', "const a = read('01-discover.txt');\n"],
    ['packages/daocut/studio/server/prompts/01-discover.txt', 'prompt\n'],
    ['packages/daocut/studio/server/prompts/01-orphan.txt', 'unused\n'],
  ]);
  const res = checkArch({ files });
  assert.deepEqual(
    res.violations.map((v) => [v.rule, v.file]),
    [['ORPHAN_PROMPT', 'packages/daocut/studio/server/prompts/01-orphan.txt']],
  );
});

test('CLI --init-baseline refuses to overwrite an existing baseline file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'daocut-check-arch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'arch-baseline.json'), '{"version":1}\n', 'utf8');
  const scriptPath = resolve(import.meta.dirname, 'check-arch.mjs');

  assert.throws(() => {
    execFileSync(process.execPath, [scriptPath, '--dir', dir, '--init-baseline'], { encoding: 'utf8', stdio: 'pipe' });
  }, /already exists/);
});
