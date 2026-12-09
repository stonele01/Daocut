// @ts-check
/**
 * Auto-packaging orchestrator attached post-jianyingDraft() in exports.mjs.
 * Reads saved project artifacts + calibrated Track 0 cuts, stages assets, renders cover, and assembles 8 tracks.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractPackagingFacts } from './packaging-facts.mjs';
import { buildMainTrackClock, mapSourceSpanToMainTrack } from './packaging-timeline.mjs';
import { resolvePackagingAssetRoot, stagePackagingAssets } from './packaging-assets.mjs';
import { extractCandidateCoverFrame, renderPackagingCover } from './packaging-cover.mjs';
import { applyPackagingToJianyingDraft } from './packaging-jianying.mjs';
import { buildVisualCardPlan, deriveCoverTags, resolvePackagingPreset } from './packaging-director.mjs';
import { renderVisualCards } from './packaging-overlays.mjs';
import { DEFAULT_COVER_LAYOUT } from './packaging-rules.mjs';

/** @param {unknown} value @returns {boolean} */
export function isValidPackagingOption(value) {
  return value === undefined || typeof value === 'boolean' || (Boolean(value) && typeof value === 'object' && !Array.isArray(value));
}

/** @param {string} filePath */
async function readJsonOptional(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Load packaging facts from snapshot `.film/packaging-context.json` or fallback project artifacts.
 * @param {string} projectRoot
 * @param {any} askPackaging
 * @param {string} fallbackName
 */
async function loadPackagingContext(projectRoot, askPackaging, fallbackName) {
  const cfg = typeof askPackaging === 'object' && askPackaging !== null ? askPackaging : {};
  const savedCtx = cfg.context ?? await readJsonOptional(join(projectRoot, '.film', 'packaging-context.json'));
  const analysis = savedCtx?.analysis ?? await readJsonOptional(join(projectRoot, '.film', 'product-analysis.json'));
  const plan = savedCtx?.plan ?? cfg.plan ?? { title: savedCtx?.productName ?? fallbackName, clips: [] };
  const transcript = savedCtx?.transcript ?? cfg.transcript ?? null;
  const facts = cfg.facts ?? extractPackagingFacts({
    plan,
    analysis,
    transcript,
    finalPrice: savedCtx?.finalPrice,
    productName: cfg.productName ?? savedCtx?.productName ?? fallbackName,
  });
  return { cfg, plan, facts };
}

/** @param {any} draftInfo */
function readSubtitlePreviewItems(draftInfo) {
  const subTrack = Array.isArray(draftInfo?.tracks) ? draftInfo.tracks.find((/** @type {any} */ t) => t?.type === 'text') : null;
  if (!subTrack) return [];
  const textsById = new Map((draftInfo?.materials?.texts ?? []).map((/** @type {any} */ t) => [t.id, t]));
  return (subTrack.segments ?? []).map((/** @type {any} */ seg) => {
    const mat = textsById.get(seg.material_id);
    const parsed = mat ? JSON.parse(mat.content) : { text: '' };
    return { startUs: seg.target_timerange.start, durationUs: seg.target_timerange.duration, text: String(parsed.text ?? '') };
  });
}

/**
 * Execute full 0.2.107 auto-packaging on top of an already-calibrated Jianying draft.
 * @param {{
 *   draft: { info: any, meta: any },
 *   timeline: any,
 *   projectRoot: string,
 *   stagingDir: string,
 *   finalDir: string,
 *   ask: any,
 *   signal?: AbortSignal,
 *   launchBrowser: () => Promise<import('playwright-core').Browser>,
 * }} opts
 */
export async function applyExportPackaging({
  draft,
  timeline,
  projectRoot,
  stagingDir,
  finalDir,
  ask,
  signal,
  launchBrowser,
}) {
  const { cfg, plan, facts } = await loadPackagingContext(projectRoot, ask.packaging, draft.info?.name ?? '好物推荐');
  const preset = resolvePackagingPreset(cfg.preset);
  const planClips = Array.isArray(plan?.clips) ? plan.clips : [];
  const resolvedRoot = resolvePackagingAssetRoot(cfg.assetRoot);
  if (!resolvedRoot.available || !resolvedRoot.root) {
    throw new Error(`自动包装素材包不可用（缺少：${resolvedRoot.missing.join('、')}）`);
  }

  const stagedAssets = await stagePackagingAssets({
    assetRoot: resolvedRoot.root,
    stagingDir,
    finalDir,
    templateSetName: cfg.templateSet ?? preset.templateSet,
    templateSlotHints: cfg.templateSlotHints ?? preset.templateSlotHints,
    bgmName: cfg.bgmName ?? preset.bgmName,
    sfxPreferred: cfg.sfxPreferred ?? preset.sfxPreferred,
    needPrice: facts.priceEvents.length > 0,
  });

  const { fps, cuts, totalDurationUs } = buildMainTrackClock(draft.info, timeline, planClips);
  const subtitleItems = readSubtitlePreviewItems(draft.info);
  const coverLayout = cfg.coverLayout ?? preset.coverLayout ?? DEFAULT_COVER_LAYOUT;

  let cover = null;
  if (cfg.cover !== false) {
    const framePath = join(stagingDir, '.cover-frame.jpg');
    await extractCandidateCoverFrame({ cuts, stagingDir, finalDir, outputPath: framePath, launchBrowser, signal });
    const canvas = draft.info?.canvas_config ?? { width: 720, height: 1280 };
    const coverTags = cfg.coverTags ?? (coverLayout === '三标签' ? deriveCoverTags(facts, subtitleItems) : null);
    cover = await renderPackagingCover({
      framePath,
      layout: coverLayout,
      title: facts.cover.title,
      subtitle: facts.cover.subtitle,
      priceTag: facts.cover.priceTag,
      priceNote: cfg.priceNote ?? preset.priceNote ?? null,
      coverTags,
      fontPath: stagedAssets.coverFont,
      canvas: { width: canvas.width || 720, height: canvas.height || 1280 },
      stagingDir,
      finalDir,
      publishOutPath: cfg.publishCoverPath ?? join(stagingDir, '发布封面.jpg'),
      launchBrowser,
    });
    // Clean up temporary extracted frame before staging -> final atomic rename
    await import('node:fs/promises').then(fs => fs.rm(framePath, { force: true }).catch(() => {}));
  }

  /** @type {any[]} */
  let visualCards = [];
  if (preset.enableVisualCards && cfg.visualCards !== false) {
    const hlMapped = (facts.highlightEvents ?? []).flatMap((/** @type {any} */ hl) =>
      mapSourceSpanToMainTrack(hl, cuts, fps).map(m => ({ ...m, ...hl })),
    );
    const prMapped = (facts.priceEvents ?? []).flatMap((/** @type {any} */ pr) =>
      mapSourceSpanToMainTrack(pr, cuts, fps).map(m => ({ ...m, ...pr })),
    );
    const cardPlan = buildVisualCardPlan({
      productName: facts.cover.title,
      facts,
      highlightItems: hlMapped,
      priceItems: prMapped,
      subtitleItems,
      totalDurationUs,
      preset,
    });
    visualCards = await renderVisualCards({
      cards: cardPlan,
      fontPath: stagedAssets.coverFont,
      visualTheme: preset.visualTheme,
      stagingDir,
      finalDir,
      launchBrowser,
    });
  }

  return applyPackagingToJianyingDraft(draft, {
    timeline,
    planClips,
    facts,
    stagedAssets,
    cover,
    visualCards,
    preset,
    stickerMode: cfg.stickerMode === 'spans' ? 'spans' : 'full',
    dynamicMotion: cfg.dynamicMotion !== false,
  });
}

export {
  extractPackagingFacts,
  buildMainTrackClock,
  resolvePackagingAssetRoot,
  stagePackagingAssets,
  applyPackagingToJianyingDraft,
};
