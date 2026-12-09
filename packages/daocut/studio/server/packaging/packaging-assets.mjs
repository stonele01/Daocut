// @ts-check
/**
 * Local packaging asset-pack resolver, universal zip extractor (for all 22 text template packs
 * & 40 audio files), staging copier, and recursive path rewriter (including stringified text JSON).
 */
import { existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { studioHomeDir } from '../../../src/locations.mjs';
import { probeSource } from '../nle.mjs';
import { extractZipEntries, rewriteDraftPaths } from './packaging-zip.mjs';

export { extractZipEntries, rewriteDraftPaths };

const AUDIO_EXT_RE = /\.(m4a|mp3|wav|aac)$/i;

/** @param {string} [explicitDir] */
export function resolvePackagingAssetRoot(explicitDir = undefined) {
  const candidates = [
    explicitDir,
    process.env.DAOCUT_PACKAGING_ASSETS,
    join(studioHomeDir(), 'packaging-assets'),
  ].filter((v) => typeof v === 'string' && v.trim());

  const root = candidates.length ? resolve(/** @type {string} */ (candidates[0])) : null;
  if (!root || !existsSync(root)) {
    return {
      root,
      available: false,
      missing: ['未配置本机自动包装素材包目录（请设置 DAOCUT_PACKAGING_ASSETS 或传入 assetRoot）'],
    };
  }
  const missing = [];
  for (const sub of ['文字模板', '背景音乐', '音效', '通用素材']) {
    if (!existsSync(join(root, sub))) missing.push(sub);
  }
  return { root, available: missing.length === 0, missing };
}

/* ZIP extractor moved to ./packaging-zip.mjs */

/** @param {string} dir @returns {Promise<string[]>} */
async function listMediaFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter(e => e.isFile() && AUDIO_EXT_RE.test(e.name))
    .map(e => join(dir, e.name))
    .sort((a, b) => a.localeCompare(b));
}

/** @param {string} dir @param {string[]} patterns */
function findFileRecursive(dir, patterns) {
  if (!existsSync(dir)) return null;
  const stack = [dir];
  while (stack.length) {
    const cur = /** @type {string} */ (stack.pop());
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, entry.name);
      if (entry.isDirectory()) { stack.push(p); continue; }
      if (patterns.some(pat => entry.name.toLowerCase().includes(pat.toLowerCase()))) return p;
    }
  }
  return null;
}

/** @param {string} srcDir @param {string} dstDir */
async function copyTree(srcDir, dstDir) {
  await mkdir(dstDir, { recursive: true });
  for (const entry of await readdir(srcDir, { withFileTypes: true })) {
    const s = join(srcDir, entry.name);
    const d = join(dstDir, entry.name);
    if (entry.isDirectory()) await copyTree(s, d);
    else if (entry.isFile()) await copyFile(s, d);
  }
}

/**
 * Scan the entire packaging library (all 22 template sets, 40 BGMs, 40 SFX, fonts, flame, sticker).
 * @param {string} assetRoot
 */
export async function scanPackagingLibrary(assetRoot) {
  const tplRoot = join(assetRoot, '文字模板');
  const setEntries = await readdir(tplRoot, { withFileTypes: true }).catch(() => []);
  const templateSets = [];
  for (const entry of setEntries.filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = join(tplRoot, entry.name);
    if (existsSync(join(dir, '套装.json')) && existsSync(join(dir, '配套资源.json'))) {
      templateSets.push({ id: entry.name, dir, manifestPath: join(dir, '套装.json'), depsPath: join(dir, '配套资源.json') });
    }
  }
  const bgmFiles = await listMediaFiles(join(assetRoot, '背景音乐'));
  const sfxFiles = await listMediaFiles(join(assetRoot, '音效'));
  const commonDir = join(assetRoot, '通用素材');
  return {
    assetRoot,
    templateSets,
    bgmFiles,
    sfxFiles,
    common: {
      flamePng: findFileRecursive(commonDir, ['固定火焰价贴.png', '火焰']),
      stickerGif: findFileRecursive(commonDir, ['福利返场.gif', '手慢无.gif', '.gif']),
      subtitleFont: findFileRecursive(commonDir, ['新青年']),
      priceFont: findFileRecursive(commonDir, ['锐智体']),
      coverFont: findFileRecursive(commonDir, ['本墨今宋', '抖音美好体']),
      quoteResourcesDir: existsSync(join(commonDir, '报价')) ? join(commonDir, '报价') : null,
    },
  };
}

/** @param {string} richText */
function parseRichTextMeta(richText) {
  const flowerId = /<effectStyle[^>]*\bid="([^"]+)"/.exec(richText)?.[1] ?? null;
  const fontId = /<font[^>]*\bid="([^"]+)"/.exec(richText)?.[1] ?? null;
  const colorMatch = /<color=\(([^)]+)\)>/.exec(richText);
  const color = colorMatch
    ? colorMatch[1].split(',').slice(0, 3).map((n) => {
        const v = Number(n.trim());
        return Number.isFinite(v) ? v : 1;
      })
    : [1, 0.97647, 0.11765];
  const size = Number(/<size=([\d.]+)>/.exec(richText)?.[1] ?? 15) || 15;
  return { flowerId, fontId, color, size };
}

/** Pick 3 distinct single-slot sub-templates from a template set manifest. @param {any} manifest @param {string[]} [requestedSlotNames] */
function pickThreeSetItems(manifest, requestedSlotNames = ['震惊', '爆款', '靠谱']) {
  const allItems = Array.isArray(manifest?.子款) ? manifest.子款 : [];
  const singleSlot = allItems.filter((/** @type {any} */ it) => !Array.isArray(it?.默认文案) || it.默认文案.length <= 1);
  const pool = singleSlot.length >= 3 ? singleSlot : allItems;
  /** @type {any[]} */
  const chosen = [];
  for (const hint of requestedSlotNames) {
    const found = pool.find((/** @type {any} */ it) => String(it?.名称 ?? '').includes(hint) && !chosen.includes(it));
    if (found) chosen.push(found);
  }
  for (const it of [...pool, ...allItems]) {
    if (chosen.length >= 3) break;
    if (!chosen.includes(it)) chosen.push(it);
  }
  return { shock: chosen[0], hot: chosen[1] ?? chosen[0], reliable: chosen[2] ?? chosen[0] };
}

/** @param {string[]} list @param {string} preferred @param {number} [fallbackIdx] */
function pickAudioFile(list, preferred, fallbackIdx = 0) {
  if (!list.length) return null;
  const needle = preferred.toLowerCase();
  return list.find(p => basename(p).toLowerCase().includes(needle)) ?? list[fallbackIdx % list.length];
}

/**
 * Copy required packaging assets for one draft into `stagingDir` and return final-path descriptors.
 * @param {{
 *   assetRoot: string,
 *   stagingDir: string,
 *   finalDir: string,
 *   templateSetName?: string,
 *   templateSlotHints?: string[],
 *   bgmName?: string,
 *   sfxPreferred?: Record<string, string>,
 *   needPrice?: boolean,
 * }} opts
 */
export async function stagePackagingAssets({
  assetRoot,
  stagingDir,
  finalDir,
  templateSetName = '01-电商带货',
  templateSlotHints = ['震惊', '爆款', '靠谱'],
  bgmName = '奢华生活 Stylish Funk01',
  sfxPreferred = undefined,
  needPrice = true,
}) {
  const lib = await scanPackagingLibrary(assetRoot);
  const setEntry = lib.templateSets.find(s => s.id === templateSetName || s.id.includes(templateSetName)) ?? lib.templateSets[0];
  if (!setEntry) throw new Error('自动包装素材包内缺少可用文字模板套装');
  if (!lib.common.subtitleFont) throw new Error('自动包装素材包缺少字幕字体（新青年体）');
  if (!lib.common.stickerGif) throw new Error('自动包装素材包缺少福利贴纸 GIF');

  const manifest = JSON.parse(await readFile(setEntry.manifestPath, 'utf8'));
  const deps = JSON.parse(await readFile(setEntry.depsPath, 'utf8'));
  const depById = new Map(deps.map((/** @type {any} */ d) => [String(d.资源ID), d]));
  const slotItems = pickThreeSetItems(manifest, templateSlotHints);

  const textResStage = join(stagingDir, 'Resources', '文字');
  const textResFinal = join(finalDir, 'Resources', '文字');
  await mkdir(textResStage, { recursive: true });
  const extractedDeps = new Set();
  /** @type {Record<string, any>} */
  const slotBlueprints = {};

  for (const [slotKey, item] of Object.entries(slotItems)) {
    if (!item) continue;
    const tplId = String(item.资源ID);
    const tplZip = join(setEntry.dir, item.文件);
    const tplOutDir = join(textResStage, tplId);
    const jsonMap = await extractZipEntries(tplZip, tplOutDir);
    const contentRaw = jsonMap['content.json'] ?? await readFile(join(tplOutDir, 'content.json'), 'utf8');
    const contentJson = JSON.parse(contentRaw);
    const child = Array.isArray(contentJson.children) ? contentJson.children[0] : null;
    const rich = parseRichTextMeta(child?.text_params?.richText ?? '');

    /** @type {{ panel: string, resource_id: string, path: string }[]} */
    const resources = [];
    const anims = [];
    let fontFinalPath = '';
    let flowerFinalPath = '';

    for (const ref of item.剪映引用的依赖 ?? []) {
      const rid = String(ref.resource_id);
      const dep = depById.get(rid);
      if (!dep) continue;
      const depOutDir = join(textResStage, rid);
      if (!extractedDeps.has(rid)) {
        const depZip = join(setEntry.dir, String(dep.文件).replace(/\\/g, '/'));
        if (existsSync(depZip)) {
          await extractZipEntries(depZip, depOutDir);
          extractedDeps.add(rid);
        }
      }
      if (!existsSync(depOutDir)) continue;
      let resFinalPath = join(textResFinal, rid);
      if (ref.type === 'fonts') {
        const fontFile = findFileRecursive(depOutDir, ['.ttf', '.otf']);
        if (fontFile) {
          resFinalPath = join(textResFinal, rid, basename(fontFile));
          fontFinalPath = resFinalPath;
        }
      }
      if (ref.type === 'flower' || rid === rich.flowerId) flowerFinalPath = resFinalPath;
      resources.push({ panel: String(ref.type), resource_id: rid, path: resFinalPath });
    }
    for (const anim of child?.anims ?? []) {
      const aid = String(anim.anim_resource_id);
      if (!aid) continue;
      const dep = depById.get(aid);
      if (dep && !extractedDeps.has(aid)) {
        const depZip = join(setEntry.dir, String(dep.文件).replace(/\\/g, '/'));
        if (existsSync(depZip)) { await extractZipEntries(depZip, join(textResStage, aid)); extractedDeps.add(aid); }
      }
      if (existsSync(join(textResStage, aid))) {
        anims.push({
          type: anim.anim_type || 'in',
          resourceId: aid,
          path: join(textResFinal, aid),
          durationUs: Math.max(100_000, Math.round((Number(anim.duration) || 0.5) * 1e6)),
          loopDurationUs: Math.round((Number(anim.loop_duration) || 0) * 1e6),
        });
      }
    }
    slotBlueprints[slotKey] = {
      templateId: tplId,
      name: String(item.名称 ?? tplId),
      categoryName: String(manifest?.套装 ?? templateSetName),
      templateFinalPath: join(textResFinal, tplId),
      fontId: rich.fontId ?? resources.find(r => r.panel === 'fonts')?.resource_id ?? '',
      fontFinalPath,
      flowerId: rich.flowerId ?? resources.find(r => r.panel === 'flower')?.resource_id ?? '',
      flowerFinalPath,
      color: rich.color,
      fontSize: rich.size,
      italicDegree: Number(child?.text_params?.italicDegree ?? 10),
      boldWidth: Number(child?.text_params?.boldValue ?? 0.008),
      origSize: [Number(child?.original_size?.[0] ?? 180), Number(child?.original_size?.[1] ?? 88)],
      innerScale: [Number(child?.scale?.[0] ?? 3), Number(child?.scale?.[1] ?? 3)],
      resources,
      anims,
    };
  }

  // Copy subtitle font
  const subFontStaged = join(stagingDir, 'Resources', '字幕', basename(lib.common.subtitleFont));
  const subFontFinal = join(finalDir, 'Resources', '字幕', basename(lib.common.subtitleFont));
  await mkdir(dirname(subFontStaged), { recursive: true });
  await copyFile(lib.common.subtitleFont, subFontStaged);

  // Copy sticker GIF
  const stickerName = basename(lib.common.stickerGif);
  const stickerStaged = join(stagingDir, 'materials', '贴纸', stickerName);
  const stickerFinal = join(finalDir, 'materials', '贴纸', stickerName);
  await mkdir(dirname(stickerStaged), { recursive: true });
  await copyFile(lib.common.stickerGif, stickerStaged);
  const stickerFacts = /** @type {import('../nle.mjs').SourceFacts} */ (await probeSource(stickerStaged, false).catch(() => ({})));

  // Copy flame & quote resources when needed
  let flame = null;
  let quote = null;
  if (needPrice) {
    if (!lib.common.flamePng || !lib.common.quoteResourcesDir || !lib.common.priceFont) {
      throw new Error('自动包装素材包缺少报价火焰底图、锐智体或报价花字资源');
    }
    const flameName = basename(lib.common.flamePng);
    const flameStaged = join(stagingDir, 'materials', flameName);
    const flameFinal = join(finalDir, 'materials', flameName);
    await copyFile(lib.common.flamePng, flameStaged);
    const flameFacts = /** @type {import('../nle.mjs').SourceFacts} */ (await probeSource(flameStaged, false).catch(() => ({})));
    flame = { stagedPath: flameStaged, finalPath: flameFinal, name: flameName, width: flameFacts.w ?? 720, height: flameFacts.h ?? 1280 };

    const quoteStage = join(stagingDir, 'Resources', '报价');
    const quoteFinal = join(finalDir, 'Resources', '报价');
    await copyTree(lib.common.quoteResourcesDir, quoteStage);
    const priceFontFile = findFileRecursive(quoteStage, ['.ttf', '.otf']);
    const flowerDir = findFileRecursive(join(quoteStage, 'artistEffect'), ['effectStyle.json']);
    const inAnimDir = findFileRecursive(join(quoteStage, 'effect', '7078586233030447629'), ['config.json']);
    const loopAnimDir = findFileRecursive(join(quoteStage, 'effect', '7051843475892867598'), ['config.json']);
    quote = {
      fontId: '7501238022352933413',
      fontFinalPath: priceFontFile ? priceFontFile.replace(quoteStage, quoteFinal) : join(quoteFinal, basename(lib.common.priceFont)),
      flowerId: '7568698556744273177',
      flowerFinalPath: flowerDir ? dirname(flowerDir).replace(quoteStage, quoteFinal) : null,
      inAnim: inAnimDir ? { resourceId: '7078586233030447629', path: dirname(inAnimDir).replace(quoteStage, quoteFinal), durationUs: 500_000 } : null,
      loopAnim: loopAnimDir ? { resourceId: '7051843475892867598', path: dirname(loopAnimDir).replace(quoteStage, quoteFinal), durationUs: 400_000 } : null,
    };
  }

  // Copy BGM & SFX
  const soundsStage = join(stagingDir, 'materials', '声音');
  const soundsFinal = join(finalDir, 'materials', '声音');
  await mkdir(soundsStage, { recursive: true });
  const stagedAudioCache = new Map();
  const stageAudio = async (/** @type {string | null} */ src) => {
    if (!src) return null;
    if (stagedAudioCache.has(src)) return stagedAudioCache.get(src);
    const name = basename(src);
    const stagedPath = join(soundsStage, name);
    await copyFile(src, stagedPath);
    const info = /** @type {import('../nle.mjs').SourceFacts} */ (await probeSource(stagedPath, false).catch(() => ({})));
    const desc = {
      name: name.replace(extname(name), ''),
      fileName: name,
      stagedPath,
      finalPath: join(soundsFinal, name),
      durationUs: Math.round((info.duration ?? 30) * 1e6),
    };
    stagedAudioCache.set(src, desc);
    return desc;
  };
  const bgm = await stageAudio(pickAudioFile(lib.bgmFiles, bgmName, 0));
  const sfxEntries = Object.entries({ pop: '啵1', swish: 'Swish', ding: '叮', ...(sfxPreferred ?? {}) });
  /** @type {Record<string, any>} */
  const sfx = {};
  for (let i = 0; i < sfxEntries.length; i++) {
    const [key, hint] = sfxEntries[i];
    if (!hint) continue;
    sfx[key] = await stageAudio(pickAudioFile(lib.sfxFiles, String(hint), i));
  }

  return {
    templateSetName: String(manifest?.套装 ?? templateSetName),
    slotBlueprints,
    subtitleFont: { id: '6740435892441190919', finalPath: subFontFinal },
    coverFont: lib.common.coverFont,
    sticker: { stagedPath: stickerStaged, finalPath: stickerFinal, name: stickerName, width: stickerFacts.w ?? 2250, height: stickerFacts.h ?? 4000 },
    flame,
    quote,
    bgm,
    sfx,
    availableSetsCount: lib.templateSets.length,
    availableBgmCount: lib.bgmFiles.length,
    availableSfxCount: lib.sfxFiles.length,
  };
}

/* rewriteDraftPaths moved to ./packaging-zip.mjs */
