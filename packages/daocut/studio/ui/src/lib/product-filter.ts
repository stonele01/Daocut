import { parseSourceTime, productFinalPrice, sourceTime, type Product, type ProductAnalysis } from './product-analysis';
import { productRangeSummary } from './product-manual';

function normalizeWidthAndCase(text: string): string {
  return text
    .trim()
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/：/g, ':')
    .replace(/￥/g, '¥')
    .toLowerCase();
}

function formatHms(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function filterProducts(
  products: readonly Product[],
  rawQuery: string,
  analysis: ProductAnalysis,
): Product[] {
  const q = normalizeWidthAndCase(rawQuery);
  if (!q) return [...products];

  // Branch A: start time / time range query (e.g. "01:06", "01:06:32", "21:35")
  if (/^\d{1,2}:\d{1,2}(?::\d{1,2})?$/.test(q)) {
    const parts = q.split(':');
    const padded = parts.map(p => p.padStart(2, '0')).join(':');
    const targetMs = parts.length === 3 ? parseSourceTime(q) : null;
    const shortAsHmsMs = parts.length === 2 ? parseSourceTime(`${q}:00`) : null;
    const shortAsMmSsMs = parts.length === 2 ? parseSourceTime(`00:${q}`) : null;
    return products.filter(p => {
      const ranges = productRangeSummary(analysis, p.id).ranges;
      if (!ranges.length) return false;
      for (const r of ranges) {
        const hms = formatHms(r.startMs);
        const st = sourceTime(r.startMs);
        if (hms.startsWith(padded) || hms.slice(3).startsWith(padded) || st.startsWith(q)) return true;
        if (targetMs !== null && targetMs >= r.startMs - 60_000 && targetMs <= r.endMs) return true;
        if (shortAsHmsMs !== null && shortAsHmsMs >= r.startMs - 60_000 && shortAsHmsMs <= r.endMs) return true;
        if (shortAsMmSsMs !== null && shortAsMmSsMs >= r.startMs - 30_000 && shortAsMmSsMs <= r.endMs) return true;
      }
      return false;
    });
  }

  // Branch B: exact final deal price numeric query (never matches reference/comparison prices or pending)
  const priceMatch = /^¥?\s*(\d+(?:\.\d+)?)$/.exec(q);
  if (priceMatch) {
    const targetAmount = Number(priceMatch[1]);
    if (!Number.isFinite(targetAmount)) return [];
    return products.filter(p => {
      const fp = productFinalPrice(analysis, p.id);
      return fp.status === 'priced' && Math.abs(fp.amount - targetAmount) < 1e-6;
    });
  }

  // Branch C: product name / alias multi-token AND substring filter
  const tokens = q.split(/\s+/).filter(Boolean);
  return products.filter(p => {
    const haystack = normalizeWidthAndCase([
      p.name,
      ...(p.aliases ?? []).map(a => a.name),
    ].join(' '));
    return tokens.every(tok => haystack.includes(tok));
  });
}
