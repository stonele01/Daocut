// @ts-check
/**
 * Skill-powered e-commerce director presets: multi-span keyword subtitle styling, dynamic camera
 * push/pull choreography, BGM volume ducking keyframes, floating visual cards, and cover tags.
 */
import { buildScalePushKeyframes } from './packaging-jianying-schema.mjs';

/** @typedef {'default' | 'skill-viral' | 'skill-editorial'} PackagingPresetName */

/** @type {Record<PackagingPresetName, any>} */
export const PACKAGING_PRESETS = Object.freeze({
  default: Object.freeze({
    name: 'default',
    templateSet: '01-电商带货',
    templateSlotHints: ['震惊', '爆款', '靠谱'],
    bgmName: '奢华生活 Stylish Funk01',
    bgmGain: 0.072875,
    sfxPreferred: Object.freeze({ pop: '啵1', swish: 'Swish', ding: '叮' }),
    coverLayout: '右侧价签',
    priceNote: null,
    subtitleHighlight: false,
    subtitlePalette: null,
    subtitlePop: false,
    elasticPop: false,
    bgmDucking: false,
    bgmDuckFloor: 0.02,
    bgmSurgeGain: 0.09,
    cameraStyle: 'subtle',
    enableVisualCards: false,
    visualTheme: 'viral',
    extraCutSwish: false,
  }),
  'skill-viral': Object.freeze({
    name: 'skill-viral',
    templateSet: '12-超级给力',
    templateSlotHints: ['注意', '超级给力', '强烈推荐'],
    bgmName: '时尚动感放克律动  Funk Caravan Main',
    bgmGain: 0.085,
    sfxPreferred: Object.freeze({
      hook: '综艺嘭字幕音效震撼出场',
      pop: '综艺点击 弹窗 弹出 声',
      swish: '“呼”的转场音效',
      ding: '金币散落',
      price: '金币散落',
      urgency: '叮叮叮',
    }),
    coverLayout: '左上价签',
    priceNote: '直播专享价',
    subtitleHighlight: true,
    subtitlePalette: Object.freeze({
      primary: [1, 0.88, 0.08],
      hot: [1, 0.32, 0.24],
      sizeDeltaPrimary: 1.6,
      sizeDeltaHot: 2.3,
    }),
    subtitlePop: true,
    elasticPop: true,
    bgmDucking: true,
    bgmDuckFloor: 0.015,
    bgmSurgeGain: 0.13,
    cameraStyle: 'viral',
    enableVisualCards: true,
    visualTheme: 'viral',
    extraCutSwish: true,
  }),
  'skill-editorial': Object.freeze({
    name: 'skill-editorial',
    templateSet: '22-好物测评',
    templateSlotHints: ['避坑预警', '硬核实测', '强烈推荐'],
    bgmName: '时尚节奏秀场音乐 - Beauty',
    bgmGain: 0.078,
    sfxPreferred: Object.freeze({
      hook: 'Magic reveal',
      pop: '仙尘音效',
      swish: 'Swish',
      ding: '叮铃～魔法音效',
      price: '叮铃～魔法音效',
      urgency: '打卡成功',
    }),
    coverLayout: '三标签',
    priceNote: null,
    subtitleHighlight: true,
    subtitlePalette: Object.freeze({
      primary: [1, 0.86, 0.34],
      hot: [0.42, 1, 0.78],
      sizeDeltaPrimary: 1.5,
      sizeDeltaHot: 2.0,
    }),
    subtitlePop: true,
    elasticPop: true,
    bgmDucking: true,
    bgmDuckFloor: 0.02,
    bgmSurgeGain: 0.115,
    cameraStyle: 'editorial',
    enableVisualCards: true,
    visualTheme: 'editorial',
    extraCutSwish: true,
  }),
});

/** @param {string | undefined | null} presetName */
export function resolvePackagingPreset(presetName) {
  if (presetName && Object.hasOwn(PACKAGING_PRESETS, presetName)) {
    return PACKAGING_PRESETS[/** @type {PackagingPresetName} */ (presetName)];
  }
  return PACKAGING_PRESETS.default;
}

const HOT_KW_RE = /(?:补贴\d+块钱?|只存在\d+秒|[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:块钱?|元|折|斤|岁|毫升|ml|倍|秒|个|瓶|盒|袋|D|G))/giu;
const PRIMARY_KW_RE = /(?:干纹细纹|纯植物|小分子油?|脸糙|毛孔粗大|毛孔巨细腻|不闷痘|一点都不油|敏敏肌|大牌|大肚子|哺乳期|烂脸|6D胶原|八种植萃|精华油|精华水|脸是紧的|抗皱|紧致|提亮|舒缓|淡纹|渗透力更强|爆品|补贴|体验|手慢无)/gu;

/**
 * Partition subtitle text into contiguous Unicode code-point spans highlighting prices/metrics (hot)
 * and hero benefits/pain points (primary), leaving remaining words crisp white.
 * @param {string} text
 * @param {{ primary?: number[], hot?: number[], sizeDeltaPrimary?: number, sizeDeltaHot?: number } | null} [palette]
 */
export function buildSubtitleKeywordSpans(text, palette = null) {
  const str = String(text ?? '');
  const chars = [...str];
  if (!chars.length) return [];

  /** @type {number[]} */
  const utf16ToCp = new Array(str.length + 1);
  let cpIdx = 0;
  for (let i = 0; i < str.length;) {
    utf16ToCp[i] = cpIdx;
    const code = str.codePointAt(i) ?? 0;
    const step = code > 0xffff ? 2 : 1;
    if (step === 2) utf16ToCp[i + 1] = cpIdx;
    i += step;
    cpIdx++;
  }
  utf16ToCp[str.length] = cpIdx;

  /** @type {{ start: number, end: number, kind: 'hot' | 'primary' }[]} */
  const rawMatches = [];
  const collect = (/** @type {RegExp} */ re, /** @type {'hot' | 'primary'} */ kind) => {
    re.lastIndex = 0;
    for (let m = re.exec(str); m; m = re.exec(str)) {
      const start = utf16ToCp[m.index];
      const end = utf16ToCp[m.index + m[0].length];
      if (end > start) rawMatches.push({ start, end, kind });
    }
  };
  collect(HOT_KW_RE, 'hot');
  collect(PRIMARY_KW_RE, 'primary');
  if (!rawMatches.length) return [];

  rawMatches.sort((a, b) => (a.start - b.start) || ((a.kind === 'hot' ? 0 : 1) - (b.kind === 'hot' ? 0 : 1)) || (b.end - a.end));
  /** @type {typeof rawMatches} */
  const chosen = [];
  let cursor = 0;
  for (const m of rawMatches) {
    if (m.start < cursor) continue;
    chosen.push(m);
    cursor = m.end;
  }

  const pal = palette ?? PACKAGING_PRESETS['skill-viral'].subtitlePalette;
  /** @type {{ start: number, end: number, color: number[], sizeDelta: number, strokeWidth: number }[]} */
  const spans = [];
  let pos = 0;
  for (const m of chosen) {
    if (m.start > pos) {
      spans.push({ start: pos, end: m.start, color: [1, 1, 1], sizeDelta: 0, strokeWidth: 0.04 });
    }
    const isHot = m.kind === 'hot';
    spans.push({
      start: m.start,
      end: m.end,
      color: isHot ? [...pal.hot] : [...pal.primary],
      sizeDelta: isHot ? pal.sizeDeltaHot : pal.sizeDeltaPrimary,
      strokeWidth: 0.048,
    });
    pos = m.end;
  }
  if (pos < chars.length) {
    spans.push({ start: pos, end: chars.length, color: [1, 1, 1], sizeDelta: 0, strokeWidth: 0.04 });
  }
  return spans;
}

/**
 * Apply camera push-in / pull-back keyframes on Track 0 cuts without changing timeranges or speed.
 * @param {any[]} mainSegs
 * @param {{ highlightCutIndices?: number[], priceCutIndices?: number[], cameraStyle?: 'subtle' | 'viral' | 'editorial' }} opts
 */
export function applyDirectorCameraMotion(mainSegs, { highlightCutIndices = [], priceCutIndices = [], cameraStyle = 'subtle' }) {
  const priceSet = new Set(priceCutIndices);
  const hlSet = new Set(highlightCutIndices);
  const cfg = cameraStyle === 'viral'
    ? { hookBoost: 1.13, priceBoost: 1.15, hlPush: [1.04, 1.11], hlPull: [1.12, 1.03], oddStatic: 1.06 }
    : cameraStyle === 'editorial'
      ? { hookBoost: 1.10, priceBoost: 1.12, hlPush: [1.02, 1.09], hlPull: [1.09, 1.02], oddStatic: 1.03 }
      : { hookBoost: 1.065, priceBoost: 1.065, hlPush: null, hlPull: null, oddStatic: 1.03 };

  let hlStep = 0;
  for (let i = 0; i < mainSegs.length; i++) {
    const seg = mainSegs[i];
    const baseX = Number(seg?.clip?.scale?.x) || 1;
    const baseY = Number(seg?.clip?.scale?.y) || baseX;
    const dur = seg?.target_timerange?.duration ?? 0;

    if (i === 0 || priceSet.has(i)) {
      const kfs = buildScalePushKeyframes({
        baseScaleX: baseX,
        baseScaleY: baseY,
        durationUs: dur,
        startBoost: 1,
        boost: i === 0 ? cfg.hookBoost : cfg.priceBoost,
      });
      if (kfs.length) seg.common_keyframes = kfs;
    } else if (cfg.hlPush && cfg.hlPull && hlSet.has(i)) {
      const [sB, eB] = (hlStep++ % 2 === 0) ? cfg.hlPush : cfg.hlPull;
      const kfs = buildScalePushKeyframes({ baseScaleX: baseX, baseScaleY: baseY, durationUs: dur, startBoost: sB, boost: eB });
      if (kfs.length) seg.common_keyframes = kfs;
    } else if (i % 2 === 1 && seg?.clip?.scale) {
      seg.clip.scale = { x: Number((baseX * cfg.oddStatic).toFixed(6)), y: Number((baseY * cfg.oddStatic).toFixed(6)) };
    }
  }
}

/**
 * Build BGM pre-price dip & surge volume automation points (`KFTypeVolume`) for high-retention drops.
 * @param {{ bgmDurationUs: number, baseGain: number, priceItems: { startUs: number, durationUs: number }[], preset: any }} opts
 */
export function buildBgmDuckingKeyframes({ bgmDurationUs, baseGain, priceItems, preset }) {
  if (!preset?.bgmDucking || !Array.isArray(priceItems) || !priceItems.length || bgmDurationUs < 2_000_000) {
    return [];
  }
  const points = [
    { timeOffsetUs: 0, volume: baseGain * 1.2 },
    { timeOffsetUs: Math.min(1_500_000, Math.floor(bgmDurationUs * 0.25)), volume: baseGain },
  ];
  for (const pr of priceItems) {
    const prStart = Math.max(200_000, pr.startUs);
    const prEnd = Math.min(bgmDurationUs, pr.startUs + pr.durationUs);
    points.push({ timeOffsetUs: Math.max(0, prStart - 450_000), volume: baseGain });
    points.push({ timeOffsetUs: Math.max(0, prStart - 150_000), volume: preset.bgmDuckFloor ?? 0.015 });
    points.push({ timeOffsetUs: Math.min(bgmDurationUs, prStart + 120_000), volume: preset.bgmSurgeGain ?? 0.12 });
    points.push({ timeOffsetUs: Math.min(bgmDurationUs, prEnd + 600_000), volume: baseGain });
  }
  return points;
}

const CARD_ANCHOR = Object.freeze({
  panelX: -145,
  panelY: 455,
  scale: 0.92,
  transform: Object.freeze({ x: -145 / 720, y: 455 / 1280 }),
  renderIndex: 3100,
});

/**
 * Plan up to 3 top-safe floating visual cards synchronized to Hook, Proof/Ingredient, and Closing Offer.
 * @param {{ productName: string, facts: any, highlightItems: any[], priceItems: any[], subtitleItems: any[], totalDurationUs: number, preset: any }} opts
 */
export function buildVisualCardPlan({ productName, facts, highlightItems, priceItems, subtitleItems, totalDurationUs, preset }) {
  if (!preset?.enableVisualCards || !(totalDurationUs >= 6_000_000)) return [];
  const isViral = preset.visualTheme !== 'editorial';
  const cards = [];

  const firstHl = highlightItems[0];
  const hookDur = Math.min(3_800_000, Math.floor(totalDurationUs * 0.24));
  cards.push({
    badge: isViral ? '必看痛点' : '硬核测评',
    headline: (firstHl?.text || facts?.cover?.title || productName).slice(0, 12),
    startUs: 0,
    durationUs: hookDur,
    anchor: CARD_ANCHOR,
  });

  const firstPriceStart = priceItems[0]?.startUs ?? totalDurationUs;
  const midHl = highlightItems[1] ?? highlightItems[0];
  const midStart = Math.max(hookDur + 600_000, midHl?.startUs ?? Math.round(totalDurationUs * 0.34));
  const midEnd = Math.min(midStart + 3_200_000, firstPriceStart - 300_000);
  if (midEnd - midStart >= 1_200_000) {
    const subParts = [facts?.cover?.subtitle, highlightItems[2]?.text].filter(Boolean);
    const headline = subParts.length >= 2 ? `${subParts[0]} · ${subParts[1]}`.slice(0, 16) : (midHl?.text || facts?.cover?.subtitle || productName).slice(0, 14);
    cards.push({
      badge: isViral ? '核心成分' : '实力卖点',
      headline,
      startUs: midStart,
      durationUs: midEnd - midStart,
      anchor: CARD_ANCHOR,
    });
  }

  const urgencyCue = [...(subtitleItems ?? [])].reverse().find(s => /(?:补贴\d+|只存在\d+秒|抢|秒杀|福利)/.test(String(s?.text ?? '')));
  const priceLabel = priceItems[0]?.displayText || facts?.cover?.priceTag?.replace(/[【】]/g, '') || '';
  const offerText = urgencyCue
    ? `${String(urgencyCue.text).replace(/[，。！？\s]+$/g, '').slice(0, 9)}${priceLabel ? ` · ${priceLabel}` : ''}`
    : (priceLabel ? `到手好价 · ${priceLabel}` : `${productName.slice(0, 8)}福利价`);
  const card2End = cards[1] ? cards[1].startUs + cards[1].durationUs : hookDur;
  const offerStart = Math.max(card2End + 400_000, priceItems[0]?.startUs ?? (totalDurationUs - 3_400_000));
  const offerEnd = Math.min(totalDurationUs, offerStart + 3_200_000);
  if (offerEnd - offerStart >= 1_000_000) {
    cards.push({
      badge: isViral ? '限时福利' : '限时专享',
      headline: offerText.slice(0, 16),
      startUs: offerStart,
      durationUs: offerEnd - offerStart,
      anchor: CARD_ANCHOR,
    });
  }
  return cards;
}

/**
 * Derive 3 concise cover pill tags for the `三标签` layout from facts & subtitle cues.
 * @param {any} facts
 * @param {{ text: string }[]} [subtitleItems]
 */
export function deriveCoverTags(facts, subtitleItems = []) {
  /** @type {string[]} */
  const tags = [];
  for (const hl of facts?.highlightEvents ?? []) {
    const clean = String(hl?.text ?? '').replace(/[^\u4e00-\u9fffa-zA-Z0-9]/g, '').slice(0, 6);
    if (clean.length >= 2 && !tags.includes(clean)) tags.push(clean);
    if (tags.length >= 2) break;
  }
  if (tags.length < 2) {
    for (const s of subtitleItems) {
      const m = /(不闷痘|敏敏肌可用|细腻毛孔|紧致淡纹|精华油水|6D胶原)/.exec(String(s?.text ?? ''));
      if (m && !tags.includes(m[1])) tags.push(m[1]);
      if (tags.length >= 2) break;
    }
  }
  const priceRaw = String(facts?.cover?.priceTag ?? '').replace(/[【】]/g, '').trim();
  if (priceRaw) tags.push(priceRaw.slice(0, 7));
  while (tags.length < 3) tags.push(['必囤好物', '口碑爆款', '限时福利'][tags.length]);
  return tags.slice(0, 3);
}
