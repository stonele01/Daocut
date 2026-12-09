// @ts-check
/**
 * Real-frame extractor + Playwright cover renderer for 0.2.107 auto-packaging.
 * Defaults to 11.23 "右侧价签" layout, measures actual rendered text width, and writes
 * byte-identical JPEGs for Jianying's native cover + draft_cover.jpg + standalone publish image.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { kill as killProcess } from '../../../src/shared.mjs';
import { COVER_LAYOUTS, DEFAULT_COVER_LAYOUT, PACKAGING_CANVAS_REF } from './packaging-rules.mjs';

/**
 * Extract one clean real video frame from the calibrated main-track video segments.
 * Never picks a dark intro frame when mid-clip frames are available.
 * @param {{ cuts: { assetPath: string | null, sourceStartUs: number, sourceEndUs: number }[], stagingDir?: string, finalDir?: string, outputPath: string, signal?: AbortSignal }} opts
 */
export async function extractCandidateCoverFrame({ cuts, stagingDir, finalDir, outputPath, signal }) {
  let srcPath = null;
  let validCut = null;
  for (const c of cuts) {
    if (!(c.sourceEndUs > c.sourceStartUs) || !c.assetPath) continue;
    const stagedCandidate = finalDir && stagingDir && c.assetPath.startsWith(finalDir)
      ? c.assetPath.replace(finalDir, stagingDir)
      : null;
    if (existsSync(c.assetPath)) { srcPath = c.assetPath; validCut = c; break; }
    if (stagedCandidate && existsSync(stagedCandidate)) { srcPath = stagedCandidate; validCut = c; break; }
  }
  if (!validCut || !srcPath) {
    throw new Error('无法抽取封面真实帧：找不到可用的主轨视频素材');
  }
  const durSec = Math.max(0.2, (validCut.sourceEndUs - validCut.sourceStartUs) / 1e6);
  const seekSec = Math.max(0, validCut.sourceStartUs / 1e6 + Math.min(durSec * 0.3, 1.2));
  await mkdir(dirname(outputPath), { recursive: true });

  await new Promise((resolveDone, rejectFail) => {
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', String(seekSec.toFixed(3)), '-i', srcPath, '-frames:v', '1', '-q:v', '2', outputPath];
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    const onAbort = () => { killProcess(child); rejectFail(new Error('cancelled')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr?.on('data', (d) => { err += d; });
    child.on('error', (e) => { signal?.removeEventListener('abort', onAbort); rejectFail(e); });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0 && existsSync(outputPath)) resolveDone(undefined);
      else rejectFail(new Error(`封面抽帧失败：${err.trim() || `ffmpeg ${code}`}`));
    });
  });
  return outputPath;
}

/** @param {string} s */
const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Build self-contained HTML for cover composition & real-DOM width fitting.
 * Supports `右侧价签` (Phase 1 default) and gracefully handles the other 11.23 layouts.
 * @param {{ frameDataUrl: string, fontDataUrl: string | null, layout: string, title: string, subtitle: string | null, priceTag: string | null, width: number, height: number }} opts
 */
function buildCoverHtml({ frameDataUrl, fontDataUrl, layout, title, subtitle, priceTag, width, height }) {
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

  return `<!doctype html><html><head><meta charset="utf-8"><style>
${fontCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: #000; font-family: ${family}; }
.stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; }
.bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center; }
.scrim { position: absolute; left: 0; right: 0; bottom: 0; height: 55%; background: linear-gradient(to top, rgba(0,0,0,0.48) 0%, rgba(0,0,0,0.18) 55%, rgba(0,0,0,0) 100%); pointer-events: none; }
.line {
  position: absolute;
  transform: translate(-50%, -50%);
  white-space: nowrap;
  font-weight: 800;
  line-height: 1.05;
  text-align: center;
  text-shadow: -3px 0 6px rgba(0,0,0,0.92), 0 3px 10px rgba(0,0,0,0.85);
  -webkit-text-stroke: 1.5px rgba(0,0,0,0.55);
  paint-order: stroke fill;
}
</style></head><body>
<div class="stage">
  <img class="bg" src="${frameDataUrl}" />
  <div class="scrim"></div>
  <div id="cover-title" class="line" data-max="${Math.round(titlePt.maxWidth * sx)}" style="left:${(titlePt.x * sx).toFixed(1)}px;top:${(titlePt.y * sy).toFixed(1)}px;font-size:${Math.round(titlePt.fontSize * sx)}px;color:${titlePt.color};${titlePt.italic ? 'font-style:italic;' : ''}">${escapeHtml(title)}</div>
  ${subtitle ? `<div id="cover-subtitle" class="line" data-max="${Math.round(subPt.maxWidth * sx)}" style="left:${(subPt.x * sx).toFixed(1)}px;top:${(subPt.y * sy).toFixed(1)}px;font-size:${Math.round(subPt.fontSize * sx)}px;color:${subPt.color};${subPt.italic ? 'font-style:italic;' : ''}">${escapeHtml(subtitle)}</div>` : ''}
  ${priceTag ? `<div id="cover-price" class="line" data-max="${Math.round(tagPt.maxWidth * sx)}" style="left:${(tagPt.x * sx).toFixed(1)}px;top:${(tagPt.y * sy).toFixed(1)}px;font-size:${Math.round(tagPt.fontSize * sx)}px;color:${tagPt.color};${tagPt.italic ? 'font-style:italic;' : ''}">${escapeHtml(priceTag)}</div>` : ''}
</div>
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
    const pad = 24;
    if (rect.right > ${width} - pad) {
      const curLeft = parseFloat(el.style.left) || 0;
      el.style.left = (curLeft - (rect.right - (${width} - pad))).toFixed(1) + 'px';
      rect = el.getBoundingClientRect();
    }
    if (rect.left < pad) {
      const curLeft = parseFloat(el.style.left) || 0;
      el.style.left = (curLeft + (pad - rect.left)).toFixed(1) + 'px';
      rect = el.getBoundingClientRect();
    }
    metrics[el.id] = { width: Math.round(rect.width), left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom), fontSize: Number(fs.toFixed(1)) };
  }
  return metrics;
};
</script></body></html>`;
}

/**
 * Render byte-identical cover JPEGs into staging (`Resources/cover/<uuid>.jpg`, `draft_cover.jpg`, and standalone publish JPG).
 * @param {{
 *   framePath: string,
 *   layout?: string,
 *   title: string,
 *   subtitle?: string | null,
 *   priceTag?: string | null,
 *   fontPath?: string | null,
 *   canvas?: { width: number, height: number },
 *   stagingDir: string,
 *   finalDir: string,
 *   publishOutPath?: string | null,
 *   launchBrowser: () => Promise<import('playwright-core').Browser>,
 * }} opts
 */
export async function renderPackagingCover({
  framePath,
  layout = DEFAULT_COVER_LAYOUT,
  title,
  subtitle = null,
  priceTag = null,
  fontPath = null,
  canvas = { width: 720, height: 1280 },
  stagingDir,
  finalDir,
  publishOutPath = null,
  launchBrowser,
}) {
  const frameBytes = await readFile(framePath);
  const frameDataUrl = `data:image/jpeg;base64,${frameBytes.toString('base64')}`;
  let fontDataUrl = null;
  if (fontPath && existsSync(fontPath)) {
    const fBytes = await readFile(fontPath);
    const mime = fontPath.toLowerCase().endsWith('.otf') ? 'font/otf' : 'font/ttf';
    fontDataUrl = `data:${mime};base64,${fBytes.toString('base64')}`;
  }
  const html = buildCoverHtml({ frameDataUrl, fontDataUrl, layout, title, subtitle, priceTag, width: canvas.width, height: canvas.height });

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
  return {
    coverUuid,
    layout,
    stagedCoverPath,
    finalCoverPath,
    draftCoverPath,
    publishCoverPath: publishPath,
    bytes: info.size,
    width: canvas.width,
    height: canvas.height,
    metrics,
  };
}

/** @param {string} p */
export function coverFileUrl(p) {
  return pathToFileURL(p).href;
}
