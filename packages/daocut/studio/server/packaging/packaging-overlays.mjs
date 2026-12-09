// @ts-check
/**
 * Web-VFX transparent visual overlay card renderer for Skill-Powered Auto-Packaging.
 * Renders crisp 840x232 retina transparent PNG badges synced to hook, proof, and closing offer cues.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** @param {string} s */
const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** @param {{ badge: string, headline: string, theme: 'viral' | 'editorial', fontDataUrl: string | null }} opts */
function buildCardHtml({ badge, headline, theme, fontDataUrl }) {
  const isViral = theme !== 'editorial';
  const fontCss = fontDataUrl
    ? `@font-face { font-family: 'PackagingCardFont'; src: url('${fontDataUrl}'); font-display: swap; }`
    : '';
  const family = fontDataUrl ? `'PackagingCardFont', 'Microsoft YaHei', sans-serif` : `'Microsoft YaHei', sans-serif`;
  const shellBg = isViral
    ? 'linear-gradient(135deg, rgba(20, 14, 24, 0.94) 0%, rgba(44, 18, 22, 0.92) 100%)'
    : 'linear-gradient(135deg, rgba(13, 28, 26, 0.92) 0%, rgba(22, 34, 42, 0.90) 100%)';
  const accentGrad = isViral
    ? 'linear-gradient(180deg, #FF4D2E 0%, #FFB800 100%)'
    : 'linear-gradient(180deg, #52E5B7 0%, #F4CE6A 100%)';
  const chipBg = isViral ? 'linear-gradient(90deg, #FF4125 0%, #FF8C1A 100%)' : 'rgba(82, 229, 183, 0.16)';
  const chipColor = isViral ? '#FFFFFF' : '#7BF5CE';
  const chipBorder = isViral ? 'none' : '1px solid rgba(123, 245, 206, 0.45)';
  const cardBorder = isViral ? '1.5px solid rgba(255, 198, 66, 0.65)' : '1.5px solid rgba(244, 206, 106, 0.55)';

  return `<!doctype html><html><head><meta charset="utf-8"><style>
${fontCss}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 420px; height: 116px; background: transparent; overflow: hidden; font-family: ${family}; }
.wrap { width: 420px; height: 116px; padding: 10px 12px; display: flex; align-items: center; }
.card {
  position: relative; width: 100%; height: 92px; border-radius: 16px;
  background: ${shellBg}; border: ${cardBorder};
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45);
  display: flex; flex-direction: column; justify-content: center;
  padding: 10px 18px 10px 24px; overflow: hidden;
}
.bar { position: absolute; left: 0; top: 8px; bottom: 8px; width: 6px; border-radius: 0 6px 6px 0; background: ${accentGrad}; }
.chip {
  display: inline-flex; align-items: center; align-self: flex-start;
  padding: 2px 10px; border-radius: 999px; margin-bottom: 6px;
  background: ${chipBg}; color: ${chipColor}; border: ${chipBorder};
  font-size: 15px; font-weight: 800; letter-spacing: 0.5px; line-height: 1.25;
}
.headline {
  color: #FFFFFF; font-size: 25px; font-weight: 900; line-height: 1.15;
  white-space: nowrap; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.65);
}
</style></head><body>
<div class="wrap"><div class="card">
  <div class="bar"></div>
  <div class="chip">${escapeHtml(badge)}</div>
  <div id="hl" class="headline">${escapeHtml(headline)}</div>
</div></div>
<script>
window.__fitCard = async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const el = document.getElementById('hl');
  let fs = 25;
  while (el.getBoundingClientRect().width > 348 && fs > 15) {
    fs -= 0.8;
    el.style.fontSize = fs.toFixed(1) + 'px';
  }
};
</script></body></html>`;
}

/**
 * Render timed floating transparent PNG cards into `stagingDir/materials/包装贴片/`.
 * @param {{
 *   cards: { badge: string, headline: string, startUs: number, durationUs: number, anchor: any }[],
 *   fontPath?: string | null,
 *   visualTheme?: 'viral' | 'editorial',
 *   stagingDir: string,
 *   finalDir: string,
 *   launchBrowser?: () => Promise<import('playwright-core').Browser>,
 * }} opts
 */
export async function renderVisualCards({ cards, fontPath = null, visualTheme = 'viral', stagingDir, finalDir, launchBrowser }) {
  if (!Array.isArray(cards) || !cards.length || !launchBrowser) return [];

  let fontDataUrl = null;
  if (fontPath && existsSync(fontPath)) {
    const fBytes = await readFile(fontPath);
    const mime = fontPath.toLowerCase().endsWith('.otf') ? 'font/otf' : 'font/ttf';
    fontDataUrl = `data:${mime};base64,${fBytes.toString('base64')}`;
  }

  const out = [];
  let browser = null;
  try {
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 420, height: 116 }, deviceScaleFactor: 2 });
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const fileName = `card-${i + 1}.png`;
      const stagedPath = join(stagingDir, 'materials', '包装贴片', fileName);
      const finalPath = join(finalDir, 'materials', '包装贴片', fileName);
      await mkdir(dirname(stagedPath), { recursive: true });
      await page.setContent(buildCardHtml({ badge: card.badge, headline: card.headline, theme: visualTheme, fontDataUrl }), { waitUntil: 'load' });
      await page.evaluate(() => /** @type {any} */ (window).__fitCard());
      const pngBytes = await page.screenshot({ type: 'png', omitBackground: true });
      await writeFile(stagedPath, pngBytes);
      out.push({
        name: fileName,
        stagedPath,
        finalPath,
        width: 420,
        height: 116,
        startUs: card.startUs,
        durationUs: card.durationUs,
        anchor: card.anchor,
      });
    }
  } finally {
    await browser?.close();
  }
  return out;
}
