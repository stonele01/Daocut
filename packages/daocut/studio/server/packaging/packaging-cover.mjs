// @ts-check
/**
 * Multi-frame sharpness/exposure/chest-clearance cover frame selector + crisp Playwright renderer.
 * Removes muddy dark scrims and reproduces Jianying's crisp drop-shadow look on 11.23 layouts.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { kill as killProcess } from '../../../src/shared.mjs';
import { COVER_LAYOUTS, DEFAULT_COVER_LAYOUT, PACKAGING_CANVAS_REF } from './packaging-rules.mjs';

/** @param {string} srcPath @param {number} seekSec @param {string} outPath @param {AbortSignal} [signal] */
function ffmpegFrameAt(srcPath, seekSec, outPath, signal) {
  return new Promise((resolveDone, rejectFail) => {
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', String(seekSec.toFixed(3)), '-i', srcPath, '-frames:v', '1', '-q:v', '2', outPath];
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    const onAbort = () => { killProcess(child); rejectFail(new Error('cancelled')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr?.on('data', (d) => { err += d; });
    child.on('error', (e) => { signal?.removeEventListener('abort', onAbort); rejectFail(e); });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0 && existsSync(outPath)) resolveDone(outPath);
      else rejectFail(new Error(`封面抽帧失败：${err.trim() || `ffmpeg ${code}`}`));
    });
  });
}

/**
 * Extract up to 6 candidate real frames across Track 0 cuts and score sharpness, exposure & chest clearance.
 * Falls back cleanly to a single frame if browser scoring is skipped.
 * @param {{ cuts: { assetPath: string | null, sourceStartUs: number, sourceEndUs: number }[], stagingDir?: string, finalDir?: string, outputPath: string, launchBrowser?: () => Promise<import('playwright-core').Browser>, signal?: AbortSignal }} opts
 */
export async function extractCandidateCoverFrame({ cuts, stagingDir, finalDir, outputPath, launchBrowser, signal }) {
  /** @type {{ srcPath: string, seekSec: number }[]} */
  const spots = [];
  for (const c of cuts) {
    if (!(c.sourceEndUs > c.sourceStartUs) || !c.assetPath) continue;
    const stagedCandidate = finalDir && stagingDir && c.assetPath.startsWith(finalDir)
      ? c.assetPath.replace(finalDir, stagingDir)
      : null;
    const srcPath = existsSync(c.assetPath) ? c.assetPath : (stagedCandidate && existsSync(stagedCandidate) ? stagedCandidate : null);
    if (!srcPath) continue;
    const durSec = Math.max(0.25, (c.sourceEndUs - c.sourceStartUs) / 1e6);
    spots.push({ srcPath, seekSec: Math.max(0, c.sourceStartUs / 1e6 + Math.min(durSec * 0.45, 1.4)) });
  }
  if (!spots.length) throw new Error('无法抽取封面真实帧：找不到可用的主轨视频素材');

  await mkdir(dirname(outputPath), { recursive: true });
  const maxCands = Math.min(6, spots.length);
  const pickedSpots = [];
  for (let i = 0; i < maxCands; i++) {
    const idx = maxCands === 1 ? 0 : Math.round((i * (spots.length - 1)) / (maxCands - 1));
    pickedSpots.push(spots[idx]);
  }
  if (pickedSpots.length === 1 || !launchBrowser) {
    await ffmpegFrameAt(pickedSpots[0].srcPath, pickedSpots[0].seekSec, outputPath, signal);
    return outputPath;
  }

  const candPaths = [];
  for (let i = 0; i < pickedSpots.length; i++) {
    const p = `${outputPath}.cand-${i}.jpg`;
    await ffmpegFrameAt(pickedSpots[i].srcPath, pickedSpots[i].seekSec, p, signal);
    candPaths.push(p);
  }

  let bestPath = candPaths[0];
  let browser = null;
  try {
    const dataUrls = await Promise.all(candPaths.map(async p => `data:image/jpeg;base64,${(await readFile(p)).toString('base64')}`));
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    const scores = await page.evaluate(async (urls) => {
      const results = [];
      const canvas = document.createElement('canvas');
      canvas.width = 180;
      canvas.height = 320;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return urls.map(() => 0);
      for (const url of urls) {
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
        ctx.drawImage(img, 0, 0, 180, 320);
        const { data } = ctx.getImageData(0, 0, 180, 320);
        let lumSum = 0;
        let sharpSum = 0;
        let sharpN = 0;
        let chestEdge = 0;
        let chestN = 0;
        for (let y = 32; y < 290; y++) {
          for (let x = 16; x < 164; x++) {
            const idx = (y * 180 + x) * 4;
            const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            const lumR = 0.299 * data[idx + 4] + 0.587 * data[idx + 5] + 0.114 * data[idx + 6];
            const lumD = 0.299 * data[idx + 720] + 0.587 * data[idx + 721] + 0.114 * data[idx + 722];
            const grad = Math.abs(lum - lumR) + Math.abs(lum - lumD);
            if (y <= 170) {
              lumSum += lum;
              sharpSum += grad;
              sharpN++;
            } else if (y >= 175 && y <= 265) {
              chestEdge += grad;
              chestN++;
            }
          }
        }
        const meanLum = lumSum / Math.max(1, sharpN);
        const sharpness = sharpSum / Math.max(1, sharpN);
        const chestClutter = chestEdge / Math.max(1, chestN);
        const exposurePenalty = meanLum < 55 ? (55 - meanLum) * 0.7 : meanLum > 220 ? (meanLum - 220) * 0.7 : 0;
        // Prefer crisp face/subject upper half, bright natural exposure, and clean lower-chest zone for typography
        results.push(sharpness * 1.4 - chestClutter * 0.35 - exposurePenalty);
      }
      return results;
    }, dataUrls);
    let bestIdx = 0;
    for (let i = 1; i < scores.length; i++) if (scores[i] > scores[bestIdx]) bestIdx = i;
    bestPath = candPaths[bestIdx];
  } catch {
    bestPath = candPaths[0];
  } finally {
    await browser?.close();
  }
  await copyFile(bestPath, outputPath);
  await Promise.all(candPaths.map(p => rm(p, { force: true }).catch(() => {})));
  return outputPath;
}

/** @param {string} s */
const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Build crisp HTML cover matching all 5 11.23 layouts (no dark scrim, sharp shadows & badges).
 * @param {{ frameDataUrl: string, fontDataUrl: string | null, layout: string, title: string, subtitle: string | null, priceTag: string | null, priceNote?: string | null, coverTags?: string[] | null, width: number, height: number }} opts
 */
function buildCoverHtml({ frameDataUrl, fontDataUrl, layout, title, subtitle, priceTag, priceNote = null, coverTags = null, width, height }) {
  const cfg = /** @type {any} */ (COVER_LAYOUTS)[layout] ?? COVER_LAYOUTS[DEFAULT_COVER_LAYOUT];
  const sx = width / PACKAGING_CANVAS_REF.width;
  const sy = height / PACKAGING_CANVAS_REF.height;
  const titlePt = cfg.title ?? { x: 360, y: 791, maxWidth: 604, fontSize: 72, color: '#FFFFFF', italic: true };
  const subPt = cfg.subtitle ?? { x: 360, y: 948, maxWidth: 604, fontSize: 82, color: '#FFE202', italic: true };
  const tagPt = cfg.priceTag ?? { x: 504, y: 668, maxWidth: 320, fontSize: 44, color: '#FFDF09', italic: true };
  const fontCss = fontDataUrl
    ? `@font-face { font-family: 'PackagingCoverFont'; src: url('${fontDataUrl}'); font-display: swap; }`
    : '';
  const family = fontDataUrl ? `'PackagingCoverFont', 'Microsoft YaHei', sans-serif` : `'Microsoft YaHei', sans-serif`;

  const lineHtml = (/** @type {string} */ id, /** @type {any} */ pt, /** @type {string} */ txt) =>
    `<div id="${id}" class="line" data-max="${Math.round(pt.maxWidth * sx)}" style="left:${(pt.x * sx).toFixed(1)}px;top:${(pt.y * sy).toFixed(1)}px;font-size:${Math.round(pt.fontSize * sx)}px;color:${pt.color};${pt.italic ? 'font-style:italic;' : ''}">${escapeHtml(txt)}</div>`;

  let bodyNodes = '';
  if (layout === '双短词') {
    const lk = cfg.leftKeyword;
    const rs = cfg.rightShort;
    const leftTxt = subtitle || title;
    const rightTxt = (priceTag ? priceTag.replace(/[【】]/g, '') : '') || coverTags?.[0] || '口碑爆款';
    bodyNodes = `${lineHtml('cover-left', lk, leftTxt)}${lineHtml('cover-right', rs, rightTxt)}${lineHtml('cover-title', titlePt, title)}`;
  } else {
    bodyNodes = `${lineHtml('cover-title', titlePt, title)}${subtitle ? lineHtml('cover-subtitle', subPt, subtitle) : ''}`;
    if (layout === '左上价签' && priceTag) {
      const cleanPrice = priceTag.replace(/[【】]/g, '');
      const noteTxt = priceNote || '直播福利价';
      bodyNodes += `<div class="tl-badge" style="left:${Math.round(44 * sx)}px;top:${Math.round(176 * sy)}px;">
        <div class="tl-note">${escapeHtml(noteTxt)}</div>
        <div id="cover-price" class="line tl-price" data-max="${Math.round(280 * sx)}" style="position:relative;left:auto;top:auto;transform:none;font-size:${Math.round(58 * sx)}px;">${escapeHtml(cleanPrice)}</div>
      </div>`;
    } else if (layout === '三标签' && Array.isArray(cfg.tags)) {
      const pills = (coverTags && coverTags.length ? coverTags : [subtitle || '口碑爆款', priceTag?.replace(/[【】]/g, '') || '限时福利', '闭眼冲']).slice(0, 3);
      bodyNodes += pills.map((txt, idx) => {
        const pt = cfg.tags[idx] ?? cfg.tags[cfg.tags.length - 1];
        return `<div class="pill-tag" data-max="${Math.round((pt.maxWidth + 14) * sx)}" style="left:${(pt.x * sx).toFixed(1)}px;top:${(pt.y * sy).toFixed(1)}px;">${escapeHtml(txt)}</div>`;
      }).join('');
    } else if (priceTag && cfg.priceTag) {
      bodyNodes += lineHtml('cover-price', tagPt, priceTag);
    }
  }

  return `<!doctype html><html><head><meta charset="utf-8"><style>
${fontCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: #000; font-family: ${family}; }
.stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; }
.bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center; }
.line {
  position: absolute; transform: translate(-50%, -50%); white-space: nowrap; font-weight: 800; line-height: 1.05; text-align: center;
  text-shadow: -5px 4px 0 rgba(0,0,0,0.92), -2px 2px 8px rgba(0,0,0,0.82);
  -webkit-text-stroke: 1.8px rgba(0,0,0,0.75); paint-order: stroke fill;
}
.tl-badge {
  position: absolute; transform: rotate(-4deg); padding: 10px 18px 12px; border-radius: 16px;
  background: linear-gradient(135deg, rgba(22,12,18,0.88), rgba(45,16,20,0.86));
  border: 2.5px solid #FFD836; box-shadow: -6px 6px 0 rgba(0,0,0,0.82), 0 8px 20px rgba(0,0,0,0.45);
  display: inline-flex; flex-direction: column; align-items: flex-start; gap: 4px;
}
.tl-note {
  padding: 3px 10px; border-radius: 999px; font-size: ${Math.round(24 * sx)}px; font-weight: 900; color: #FFFFFF;
  background: linear-gradient(90deg, #FF3B22 0%, #FF8A00 100%); box-shadow: 0 2px 6px rgba(0,0,0,0.4);
}
.tl-price { color: #FFE31A; font-style: italic; text-align: left; }
.pill-tag {
  position: absolute; transform: translate(-50%, -50%); white-space: nowrap; font-weight: 900; font-size: ${Math.round(30 * sx)}px;
  padding: 9px 16px; border-radius: 999px; color: #FFE638;
  background: linear-gradient(135deg, rgba(14,26,24,0.9), rgba(26,38,44,0.88));
  border: 2px solid rgba(255,214,68,0.88); box-shadow: -4px 4px 0 rgba(0,0,0,0.85), 0 6px 14px rgba(0,0,0,0.45);
}
</style></head><body>
<div class="stage"><img class="bg" src="${frameDataUrl}" />${bodyNodes}</div>
<script>
window.__fitCover = async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const metrics = {};
  for (const el of document.querySelectorAll('.line')) {
    const maxW = Number(el.dataset.max || 600);
    let fs = parseFloat(getComputedStyle(el).fontSize) || 48;
    let rect = el.getBoundingClientRect();
    while (rect.width > maxW && fs > 22) {
      fs = Math.max(22, fs * (maxW / rect.width) * 0.96);
      el.style.fontSize = fs.toFixed(1) + 'px';
      rect = el.getBoundingClientRect();
    }
    if (getComputedStyle(el).position === 'absolute') {
      const pad = 24;
      if (rect.right > ${width} - pad) { el.style.left = ((parseFloat(el.style.left) || 0) - (rect.right - (${width} - pad))).toFixed(1) + 'px'; rect = el.getBoundingClientRect(); }
      if (rect.left < pad) { el.style.left = ((parseFloat(el.style.left) || 0) + (pad - rect.left)).toFixed(1) + 'px'; rect = el.getBoundingClientRect(); }
    }
    if (el.id) metrics[el.id] = { width: Math.round(rect.width), left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom), fontSize: Number(fs.toFixed(1)) };
  }
  for (const tag of document.querySelectorAll('.pill-tag')) {
    const maxW = Number(tag.dataset.max || 176);
    let fs = parseFloat(getComputedStyle(tag).fontSize) || 28;
    let rect = tag.getBoundingClientRect();
    while (rect.width > maxW && fs > 17) {
      fs = Math.max(17, fs - 1.2);
      tag.style.fontSize = fs.toFixed(1) + 'px';
      rect = tag.getBoundingClientRect();
    }
  }
  return metrics;
};
</script></body></html>`;
}

/**
 * Render byte-identical cover JPEGs into staging (`Resources/cover/<uuid>.jpg`, `draft_cover.jpg`, and standalone publish JPG).
 * @param {{ framePath: string, layout?: string, title: string, subtitle?: string | null, priceTag?: string | null, priceNote?: string | null, coverTags?: string[] | null, fontPath?: string | null, canvas?: { width: number, height: number }, stagingDir: string, finalDir: string, publishOutPath?: string | null, launchBrowser: () => Promise<import('playwright-core').Browser> }} opts
 */
export async function renderPackagingCover({
  framePath, layout = DEFAULT_COVER_LAYOUT, title, subtitle = null, priceTag = null, priceNote = null, coverTags = null, fontPath = null,
  canvas = { width: 720, height: 1280 }, stagingDir, finalDir, publishOutPath = null, launchBrowser,
}) {
  const frameBytes = await readFile(framePath);
  const frameDataUrl = `data:image/jpeg;base64,${frameBytes.toString('base64')}`;
  let fontDataUrl = null;
  if (fontPath && existsSync(fontPath)) {
    const fBytes = await readFile(fontPath);
    const mime = fontPath.toLowerCase().endsWith('.otf') ? 'font/otf' : 'font/ttf';
    fontDataUrl = `data:${mime};base64,${fBytes.toString('base64')}`;
  }
  const html = buildCoverHtml({ frameDataUrl, fontDataUrl, layout, title, subtitle, priceTag, priceNote, coverTags, width: canvas.width, height: canvas.height });

  let browser = null;
  let metrics = {};
  /** @type {Buffer} */
  let jpegBytes;
  try {
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: canvas.width, height: canvas.height }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    metrics = await page.evaluate(() => /** @type {any} */ (window).__fitCover());
    jpegBytes = await page.screenshot({ type: 'jpeg', quality: 92 });
  } finally {
    await browser?.close();
  }

  const coverUuid = randomUUID().toUpperCase();
  const stagedCoverPath = join(stagingDir, 'Resources', 'cover', `${coverUuid}.jpg`);
  const finalCoverPath = join(finalDir, 'Resources', 'cover', `${coverUuid}.jpg`);
  const draftCoverPath = join(stagingDir, 'draft_cover.jpg');
  await mkdir(dirname(stagedCoverPath), { recursive: true });
  await writeFile(stagedCoverPath, jpegBytes);
  await writeFile(draftCoverPath, jpegBytes);
  const publishPath = publishOutPath || join(stagingDir, '发布封面.jpg');
  if (publishPath !== draftCoverPath && publishPath !== stagedCoverPath) {
    await mkdir(dirname(publishPath), { recursive: true });
    await copyFile(stagedCoverPath, publishPath);
  }
  const info = await stat(stagedCoverPath);
  return { coverUuid, layout, stagedCoverPath, finalCoverPath, draftCoverPath, publishCoverPath: publishPath, bytes: info.size, width: canvas.width, height: canvas.height, metrics };
}
