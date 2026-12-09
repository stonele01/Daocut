// @ts-check
/**
 * Calibrated layout coordinates, safe bounding boxes, cover layout tables, and audio mix defaults
 * for 0.2.107 auto-packaging. All 720x1280 values follow the verified golden draft & 11.23 cover masters.
 */

export const PACKAGING_CANVAS_REF = Object.freeze({ width: 720, height: 1280, fps: 30 });

/** Visible pixel safe zone on 720x1280 (leaves clearance for platform right bar and bottom caption). */
export const SAFE_BOUNDS_REF = Object.freeze({ left: 0, top: 0, right: 611, bottom: 1054 });

/** Maximum horizontal ratio for highlight fancy text (60% -> 432px on 720px wide canvas). */
export const FANCY_MAX_WIDTH_RATIO = 0.6;

/** Body overlay anchors calibrated in Jianying panel coords (px from center) + normalized clip transforms. */
export const BODY_ANCHORS = Object.freeze({
  sticker: Object.freeze({
    panelX: -251,
    panelY: -350,
    scale: 0.56,
    transform: Object.freeze({ x: -251 / 720, y: -350 / 1280 }),
    renderIndex: 2100,
  }),
  flame: Object.freeze({
    panelX: 0,
    panelY: 0,
    scale: 1,
    transform: Object.freeze({ x: 0, y: 0 }),
    visibleBox: Object.freeze({ cx: 360, cy: 881, w: 244, h: 79 }),
    renderIndex: 4100,
  }),
  subtitle: Object.freeze({
    panelX: 0,
    panelY: -580,
    fontSize: 9,
    scale: 1.08,
    transform: Object.freeze({ x: 0, y: -580 / 1280 }),
    strokeWidth: 0.04,
    renderIndex: 6100,
  }),
  fancyText: Object.freeze({
    panelX: 0,
    panelY: -550,
    fontSize: 15,
    baseScale: 0.32,
    transform: Object.freeze({ x: 0, y: -550 / 1280 }),
    renderIndex: 8100,
  }),
  priceText: Object.freeze({
    panelX: 0,
    panelY: -432,
    fontSize: 15,
    scale: 1.48,
    transform: Object.freeze({ x: 0, y: -432 / 1280 }),
    renderIndex: 10100,
  }),
});

/** Verified audio mix defaults from golden draft. */
export const AUDIO_MIX_DEFAULTS = Object.freeze({
  bgm: Object.freeze({
    preferredName: '奢华生活 Stylish Funk01',
    sourceStartUs: 6_000_000,
    gain: 0.072875,
    fadeInUs: 300_000,
    fadeOutUs: 700_000,
  }),
  sfx: Object.freeze({
    pop: Object.freeze({ preferredName: '啵1', gain: 0.265 }),
    swish: Object.freeze({ preferredName: 'Swish', gain: 0.4 }),
    ding: Object.freeze({ preferredName: '叮', gain: 0.275 }),
  }),
});

export const DEFAULT_COVER_LAYOUT = '右侧价签';

/**
 * 11.23 five cover master center coordinates on 720x1280.
 * Stored uniformly so Phase 2 can unlock all 5 layouts without refactoring.
 */
export const COVER_LAYOUTS = Object.freeze({
  三标签: Object.freeze({
    name: '三标签',
    title: Object.freeze({ x: 371, y: 786, maxWidth: 604, fontSize: 64, color: '#FFFFFF', italic: false }),
    subtitle: Object.freeze({ x: 360, y: 905, maxWidth: 580, fontSize: 40, color: '#FFE202', italic: false }),
    tags: Object.freeze([
      Object.freeze({ x: 151, y: 1068, maxWidth: 164 }),
      Object.freeze({ x: 359, y: 1070, maxWidth: 164 }),
      Object.freeze({ x: 567, y: 1069, maxWidth: 164 }),
    ]),
    priceTag: null,
  }),
  右侧价签: Object.freeze({
    name: '右侧价签',
    title: Object.freeze({ x: 360, y: 791, maxWidth: 604, fontSize: 72, color: '#FFFFFF', italic: true }),
    subtitle: Object.freeze({ x: 360, y: 948, maxWidth: 604, fontSize: 82, color: '#FFE202', italic: true }),
    priceTag: Object.freeze({ x: 504, y: 668, maxWidth: 320, fontSize: 44, color: '#FFDF09', italic: true }),
    safeHorizontalRange: Object.freeze([58, 662]),
    faceMarginRatio: 0.03,
  }),
  双短词: Object.freeze({
    name: '双短词',
    leftKeyword: Object.freeze({ x: 209, y: 708, maxWidth: 268, fontSize: 88, color: '#FFFFFF', italic: true }),
    rightShort: Object.freeze({ x: 520, y: 724, maxWidth: 268, fontSize: 84, color: '#FFE202', italic: true }),
    title: Object.freeze({ x: 366, y: 872, maxWidth: 604, fontSize: 70, color: '#FFFFFF', italic: true }),
    priceTag: Object.freeze({ x: 520, y: 724, maxWidth: 268, fontSize: 84, color: '#FFE202', italic: true }),
  }),
  左上价签: Object.freeze({
    name: '左上价签',
    title: Object.freeze({ x: 360, y: 827, maxWidth: 604, fontSize: 70, color: '#FFFFFF', italic: false }),
    subtitle: Object.freeze({ x: 360, y: 986, maxWidth: 580, fontSize: 48, color: '#FFE202', italic: false }),
    priceNote: Object.freeze({ x: 183, y: 226, maxWidth: 180 }),
    priceTag: Object.freeze({ x: 156, y: 306, maxWidth: 172, fontSize: 64, color: '#FFDF09', italic: true }),
  }),
  上下双行: Object.freeze({
    name: '上下双行',
    title: Object.freeze({ x: 360, y: 708, maxWidth: 604, fontSize: 72, color: '#FFFFFF', italic: true }),
    subtitle: Object.freeze({ x: 360, y: 889, maxWidth: 604, fontSize: 72, color: '#FFE202', italic: true }),
    priceTag: null,
  }),
});

/**
 * Scale reference safe bounds proportionally to target canvas dimensions.
 * @param {{ width: number, height: number }} canvas
 */
export function safeBoundsForCanvas(canvas = PACKAGING_CANVAS_REF) {
  const sx = canvas.width / PACKAGING_CANVAS_REF.width;
  const sy = canvas.height / PACKAGING_CANVAS_REF.height;
  return {
    left: Math.round(SAFE_BOUNDS_REF.left * sx),
    top: Math.round(SAFE_BOUNDS_REF.top * sy),
    right: Math.round(SAFE_BOUNDS_REF.right * sx),
    bottom: Math.round(SAFE_BOUNDS_REF.bottom * sy),
    maxFancyWidth: Math.round(canvas.width * FANCY_MAX_WIDTH_RATIO),
  };
}

/**
 * Estimate visible width units of a string (CJK = 1.0, narrow/ASCII = 0.58).
 * @param {string} text
 */
export function visualCharUnits(text) {
  let units = 0;
  for (const ch of String(text ?? '').trim()) {
    units += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.0 : 0.58;
  }
  return Math.max(1, units);
}

/**
 * Compute a safe uniform clip scale for an overlay text so its visible box stays within maxWidthPx.
 * @param {string} text
 * @param {{ baseScale: number, maxWidthPx: number, pxPerCharAtUnitScale: number, minScale?: number }} opts
 */
export function computeSafeTextScale(text, { baseScale, maxWidthPx, pxPerCharAtUnitScale, minScale = 0.14 }) {
  const units = visualCharUnits(text);
  const estAtBase = units * pxPerCharAtUnitScale * baseScale;
  if (estAtBase <= maxWidthPx) return Number(baseScale.toFixed(4));
  const fitted = baseScale * (maxWidthPx / estAtBase);
  return Number(Math.max(minScale, fitted).toFixed(4));
}

/**
 * Compute outer clip scale for a Jianying native `text_template` given its internal `attach_info` scale.
 * Naturally produces ~0.25 for 7-char 震惊 (inner 3.535), ~0.39 for 7-char 爆款单品 (inner 2.244),
 * ~0.32–0.34 for 5-char short hooks, while capping total visible width <= maxWidthPx (60% canvas width).
 * @param {string} text
 * @param {{ innerScaleX: number, maxWidthPx: number }} opts
 */
export function computeTemplateClipScale(text, { innerScaleX, maxWidthPx }) {
  const units = visualCharUnits(text);
  const targetWidthPx = Math.min(maxWidthPx * 0.89, 385);
  const netScale = Math.max(0.55, Math.min(1.18, targetWidthPx / (units * 61.5)));
  const outer = netScale / Math.max(1, innerScaleX);
  return Number(Math.max(0.16, Math.min(0.48, outer)).toFixed(4));
}

/**
 * Validate whether an overlay bounding box fits within calibrated safe bounds.
 * @param {{ left: number, top: number, right: number, bottom: number }} box
 * @param {{ width: number, height: number }} [canvas]
 */
export function validateOverlayBounds(box, canvas = PACKAGING_CANVAS_REF) {
  const safe = safeBoundsForCanvas(canvas);
  const violations = [];
  if (box.left < safe.left) violations.push(`left ${box.left} < ${safe.left}`);
  if (box.top < safe.top) violations.push(`top ${box.top} < ${safe.top}`);
  if (box.right > safe.right) violations.push(`right ${box.right} > ${safe.right}`);
  if (box.bottom > safe.bottom) violations.push(`bottom ${box.bottom} > ${safe.bottom}`);
  return { ok: violations.length === 0, safe, violations };
}
