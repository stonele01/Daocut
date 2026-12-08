import { posix } from 'node:path';

export const DEFAULT_LIMITS = Object.freeze({ source: 400, test: 800, agentsLines: 120, agentsBytes: 8192, handoffLines: 300 });
const CODE_EXT_RE = /\.(mjs|js|cjs|ts|tsx)$/;
const TESTISH_RE = /(\.test\.[cm]?[jt]sx?$|(^|\/)(test|tests|fixtures?|__fixtures__)\/)/;
const VERSION_TEST_RE = /(^|[-_])(rescue|upgrade|acceptance|milestone\d*)([-_.]|$)|(^|[-_])\d{4,5}([-_.]|$)/i;
const PROD_PATH_RE = /[A-Za-z]:[\\/]{1,2}(?:OpenFilm|Daocut[\\/]{1,2}(?:CompanyData|App))\b|\\\\SynologyNAS1/gi;
const IMPORT_REF_RE = /(?:import|export)\s+(?:[^'"`;]*?\s+from\s+)?['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)|require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
const PROMPT_TXT_RE = /^packages\/daocut\/studio\/server\/prompts\/([^/]+\.txt)$/;
const SERVER_MJS_RE = /^packages\/daocut\/studio\/server\/.*\.mjs$/;

export function countLines(text) {
  if (!text) return 0;
  let count = text.split(/\r?\n/).length;
  if (text.endsWith('\n')) count--;
  return count;
}

export function isTestFile(relPath) {
  return TESTISH_RE.test(relPath);
}

export function isCodeFile(relPath) {
  return CODE_EXT_RE.test(relPath) && !relPath.endsWith('.d.ts');
}

function normalizeLf(text) {
  return text.replace(/\r\n/g, '\n');
}

function resolveLayerViolation(fromPath, relTarget) {
  const dir = posix.dirname(fromPath);
  const resolved = posix.normalize(posix.join(dir, relTarget));
  if (fromPath.startsWith('packages/daocut/studio/ui/') && resolved.startsWith('packages/daocut/studio/server/')) {
    return `${fromPath} -> ${resolved}`;
  }
  if (fromPath.startsWith('packages/shared/') && (resolved.startsWith('apps/') || resolved.startsWith('packages/daocut/'))) {
    return `${fromPath} -> ${resolved}`;
  }
  if (fromPath.startsWith('apps/company-service/') && resolved.startsWith('packages/daocut/studio/')) {
    return `${fromPath} -> ${resolved}`;
  }
  return null;
}

export function checkArch({ files, baseline = null, limits = null }) {
  const mergedLimits = { ...DEFAULT_LIMITS, ...(baseline?.limits || {}), ...(limits || {}) };
  const largeBase = baseline?.largeFiles || {};
  const versionAllow = new Set(baseline?.versionNamedTests || []);
  const prodCountsBase = baseline?.prodPathCounts || Object.fromEntries((baseline?.prodPathAllow || []).map((p) => [p, Infinity]));
  const layerAllow = new Set(baseline?.layerAllow || []);
  const orphanAllow = new Set(baseline?.orphanPromptAllow || []);

  const violations = [];
  const infos = [];
  const candidates = { largeFiles: {}, versionNamedTests: [], prodPathCounts: {}, layerAllow: [], orphanPromptAllow: [] };

  const serverMjsContents = [];
  const promptFiles = [];

  for (const [relPath, text] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (SERVER_MJS_RE.test(relPath)) serverMjsContents.push(text);
    const pm = PROMPT_TXT_RE.exec(relPath);
    if (pm) promptFiles.push({ relPath, name: pm[1] });

    if (isCodeFile(relPath)) {
      const lines = countLines(text);
      const limit = isTestFile(relPath) ? mergedLimits.test : mergedLimits.source;
      const baseLines = largeBase[relPath];
      if (lines > limit) {
        candidates.largeFiles[relPath] = lines;
        if (baseLines === undefined) {
          violations.push({ rule: 'NEW_LARGE_FILE', file: relPath, detail: `${lines} lines > limit ${limit}`, grandfatherable: true });
        } else if (lines > baseLines) {
          violations.push({ rule: 'FILE_GREW', file: relPath, detail: `${lines} lines > baseline ${baseLines} (+${lines - baseLines})`, grandfatherable: true });
        }
      } else if (baseLines !== undefined) {
        infos.push({ rule: 'LARGE_FILE_CLEARED', file: relPath, detail: `${lines} lines <= limit ${limit}; can drop from baseline` });
      }

      if (isTestFile(relPath)) {
        const baseName = posix.basename(relPath);
        if (VERSION_TEST_RE.test(baseName)) {
          candidates.versionNamedTests.push(relPath);
          if (!versionAllow.has(relPath)) {
            violations.push({ rule: 'VERSION_NAMED_TEST', file: relPath, detail: 'use domain-based test name instead of version/milestone name', grandfatherable: true });
          }
        }
      }

      IMPORT_REF_RE.lastIndex = 0;
      let im;
      while ((im = IMPORT_REF_RE.exec(text)) !== null) {
        const ref = im[1] || im[2] || im[3];
        const edge = resolveLayerViolation(relPath, ref);
        if (edge) {
          if (!candidates.layerAllow.includes(edge)) candidates.layerAllow.push(edge);
          if (!layerAllow.has(edge)) {
            violations.push({ rule: 'LAYER', file: relPath, detail: `forbidden cross-layer import: ${edge}`, grandfatherable: true });
          }
        }
      }
    }

    // guard files contain the patterns themselves
    if (!relPath.endsWith('.md') && !relPath.startsWith('scripts/check-arch')) {
      PROD_PATH_RE.lastIndex = 0;
      const hits = [...text.matchAll(PROD_PATH_RE)].map((m) => m[0]);
      if (hits.length > 0) {
        candidates.prodPathCounts[relPath] = hits.length;
        const baseCount = prodCountsBase[relPath];
        if (baseCount === undefined) {
          violations.push({ rule: 'PROD_PATH', file: relPath, detail: `hardcoded prod path (${[...new Set(hits)].join(', ')})`, grandfatherable: true });
        } else if (hits.length > baseCount) {
          violations.push({ rule: 'PROD_PATH_GREW', file: relPath, detail: `${hits.length} hardcoded prod path(s) > baseline ${baseCount} (+${hits.length - baseCount})`, grandfatherable: true });
        }
      } else if (prodCountsBase[relPath] !== undefined) {
        infos.push({ rule: 'PROD_PATH_CLEARED', file: relPath, detail: 'hardcoded prod paths cleared; can drop from baseline' });
      }
    }
  }

  for (const { relPath, name } of promptFiles) {
    const referenced = serverMjsContents.some((src) => src.includes(name));
    if (!referenced) {
      candidates.orphanPromptAllow.push(relPath);
      if (!orphanAllow.has(relPath)) {
        violations.push({ rule: 'ORPHAN_PROMPT', file: relPath, detail: `${name} is not referenced in studio/server/**/*.mjs`, grandfatherable: true });
      }
    }
  }

  const agentsText = files.get('AGENTS.md');
  const geminiText = files.get('GEMINI.md');
  const handoffText = files.get('docs/HANDOFF-CURRENT.md');
  const hasGovernanceRoot = files.has('package.json') || agentsText !== undefined || geminiText !== undefined || handoffText !== undefined;
  if (hasGovernanceRoot) {
    for (const reqFile of ['AGENTS.md', 'GEMINI.md', 'docs/HANDOFF-CURRENT.md']) {
      if (files.get(reqFile) === undefined) {
        violations.push({ rule: 'MISSING_GOVERNANCE_DOC', file: reqFile, detail: `required governance document ${reqFile} is missing`, grandfatherable: false });
      }
    }
  }
  if (agentsText !== undefined && geminiText !== undefined && normalizeLf(agentsText) !== normalizeLf(geminiText)) {
    violations.push({ rule: 'RULES_DRIFT', file: 'GEMINI.md', detail: 'AGENTS.md and GEMINI.md differ after LF normalization', grandfatherable: false });
  }

  if (agentsText !== undefined) {
    const lines = countLines(agentsText);
    const bytes = Buffer.byteLength(agentsText, 'utf8');
    if (lines > mergedLimits.agentsLines || bytes > mergedLimits.agentsBytes) {
      violations.push({ rule: 'DOC_BUDGET', file: 'AGENTS.md', detail: `${lines}L/${bytes}B exceeds ${mergedLimits.agentsLines}L/${mergedLimits.agentsBytes}B`, grandfatherable: false });
    }
  }

  if (handoffText !== undefined) {
    const lines = countLines(handoffText);
    if (lines > mergedLimits.handoffLines) {
      violations.push({ rule: 'DOC_BUDGET', file: 'docs/HANDOFF-CURRENT.md', detail: `${lines}L exceeds ${mergedLimits.handoffLines}L`, grandfatherable: false });
    }
  }

  return { violations, infos, candidates };
}

export function buildBaselineFromScan(candidates, limits = { source: 400, test: 800 }) {
  const sortedLarge = Object.fromEntries(Object.entries(candidates.largeFiles).sort(([a], [b]) => a.localeCompare(b)));
  const sortedProd = Object.fromEntries(Object.entries(candidates.prodPathCounts || {}).sort(([a], [b]) => a.localeCompare(b)));
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    limits,
    largeFiles: sortedLarge,
    versionNamedTests: [...new Set(candidates.versionNamedTests)].sort(),
    prodPathCounts: sortedProd,
    layerAllow: [...new Set(candidates.layerAllow)].sort(),
    orphanPromptAllow: [...new Set(candidates.orphanPromptAllow)].sort(),
  };
}

export function tightenBaseline(existing, files, candidates) {
  const limits = existing?.limits || { source: 400, test: 800 };
  const nextLarge = {};
  for (const [relPath, oldLines] of Object.entries(existing?.largeFiles || {})) {
    if (!files.has(relPath)) continue;
    const currentLines = candidates.largeFiles[relPath];
    if (currentLines !== undefined) {
      nextLarge[relPath] = Math.min(oldLines, currentLines);
    }
  }
  const prevProd = existing?.prodPathCounts || Object.fromEntries((existing?.prodPathAllow || []).map((p) => [p, Infinity]));
  const nextProd = {};
  for (const [relPath, oldCount] of Object.entries(prevProd)) {
    if (!files.has(relPath)) continue;
    const curCount = candidates.prodPathCounts?.[relPath];
    if (curCount !== undefined) {
      nextProd[relPath] = Math.min(oldCount, curCount);
    }
  }
  const candVersion = new Set(candidates.versionNamedTests);
  const candLayer = new Set(candidates.layerAllow);
  const candOrphan = new Set(candidates.orphanPromptAllow);

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    limits,
    largeFiles: Object.fromEntries(Object.entries(nextLarge).sort(([a], [b]) => a.localeCompare(b))),
    versionNamedTests: (existing?.versionNamedTests || []).filter((p) => files.has(p) && candVersion.has(p)).sort(),
    prodPathCounts: Object.fromEntries(Object.entries(nextProd).sort(([a], [b]) => a.localeCompare(b))),
    layerAllow: (existing?.layerAllow || []).filter((e) => candLayer.has(e)).sort(),
    orphanPromptAllow: (existing?.orphanPromptAllow || []).filter((p) => files.has(p) && candOrphan.has(p)).sort(),
  };
}
