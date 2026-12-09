// @ts-check
/**
 * Full native Jianying Pro material & keyframe schema builders so exported drafts preserve
 * 100% authentic text effects (check_flag: 47), subtitle styles, text templates, and scale motion.
 */
import { randomUUID } from 'node:crypto';

const uid = () => randomUUID().toUpperCase();
const round6 = (/** @type {number} */ n) => {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

/** Convert [r,g,b] 0..1 array into Jianying `#rrggbbaa` hex string. @param {number[]} rgb */
function rgbToHexRgba(rgb) {
  const toByte = (/** @type {number} */ v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255)))
    .toString(16)
    .padStart(2, '0');
  return `#${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}ff`;
}

const DEFAULT_FONT_INFO = Object.freeze({
  category_id: '', category_name: '', effect_id: '', file_uri: '',
  request_id: '', source_platform: 1, team_id: '', third_resource_id: '', title: '',
});

const makeKf = (/** @type {number} */ timeOffset, /** @type {number} */ val) => ({
  id: uid(), time_offset: timeOffset, values: [round6(val)], curveType: 'Line', graphID: '',
  left_control: { x: 0, y: 0 }, right_control: { x: 0, y: 0 }, string_value: '',
});

/**
 * Build a full native Jianying ordinary dialogue subtitle material (`type: 'subtitle'`),
 * optionally supporting multi-span rich-text keyword highlighting via `styleSpans`.
 * @param {{
 *   id: string,
 *   text: string,
 *   fontId: string,
 *   fontPath: string,
 *   fontSize?: number,
 *   strokeWidth?: number,
 *   styleSpans?: { start: number, end: number, color?: number[], sizeDelta?: number, strokeWidth?: number }[] | null,
 * }} opts
 */
export function buildSubtitleMaterial({ id, text, fontId, fontPath, fontSize = 9, strokeWidth = 0.04, styleSpans = null }) {
  const charsLen = [...text].length;
  const hasRichSpans = Array.isArray(styleSpans) && styleSpans.length > 0;
  const styles = hasRichSpans
    ? styleSpans.map((sp) => ({
        fill: { content: { render_type: 'solid', solid: { color: Array.isArray(sp.color) ? sp.color : [1, 1, 1] } } },
        font: { path: fontPath, id: fontId },
        strokes: [{ content: { render_type: 'solid', solid: { color: [0, 0, 0] } }, width: sp.strokeWidth ?? strokeWidth, mode: 0 }],
        size: Number((fontSize + (sp.sizeDelta ?? 0)).toFixed(2)),
        useLetterColor: true,
        range: [sp.start, sp.end],
      }))
    : [{
        fill: { content: { render_type: 'solid', solid: { color: [1, 1, 1] } } },
        font: { path: fontPath, id: fontId },
        strokes: [{ content: { render_type: 'solid', solid: { color: [0, 0, 0] } }, width: strokeWidth, mode: 0 }],
        size: fontSize,
        useLetterColor: true,
        range: [0, charsLen],
      }];
  const content = JSON.stringify({ text, styles });
  return {
    id, type: 'subtitle', sub_type: 0, add_type: 1, check_flag: 7, use_effect_default_color: true,
    typesetting: 0, alignment: 1, letter_spacing: 0, line_spacing: 0.02, line_feed: 1,
    line_max_width: 0.82, force_apply_line_max_width: false, oneline_cutoff: false,
    font_size: 8, text_size: 30, initial_scale: 1, fixed_width: -1, fixed_height: -1,
    bold_width: 0, italic_degree: 0, border_width: 0.08, border_alpha: 1, border_color: '', border_mode: 0,
    text_color: '#FFFFFF', text_alpha: 1, global_alpha: 1, layer_weight: 1,
    font_path: fontPath, font_id: '', font_name: '', font_resource_id: '', font_title: 'none',
    fonts: [], adjust_params: [], background_color: '', background_alpha: 1, background_style: 0,
    has_shadow: false, shadow_color: '', shadow_alpha: 0.9, shadow_angle: -45, shadow_distance: 5,
    shadow_smoothing: 0.45, shadow_point: { x: 0.636396103067893, y: -0.636396103067893 },
    is_rich_text: hasRichSpans && styleSpans.length > 1,
    is_words_linear: false, words: { text: [], start_time: [], end_time: [] },
    current_words: { text: [], start_time: [], end_time: [] }, combo_info: { text_templates: [] },
    recognize_text: text, translate_original_text: text, ssml_content: '',
    content, base_content: content,
  };
}

/**
 * Build a full native Jianying inner text material for a `text_template` (`check_flag: 47` enables flower styles).
 * @param {{ id: string, text: string, blueprint: any }} opts
 */
export function buildFancyInnerTextMaterial({ id, text, blueprint }) {
  const charsLen = [...text].length;
  const color = Array.isArray(blueprint.color) ? blueprint.color : [1, 0.97647, 0.11765];
  const content = JSON.stringify({
    text,
    styles: [{
      fill: { content: { render_type: 'solid', solid: { color } } },
      ...(blueprint.fontId && blueprint.fontFinalPath ? { font: { id: blueprint.fontId, path: blueprint.fontFinalPath } } : {}),
      size: blueprint.fontSize,
      ...(blueprint.flowerId && blueprint.flowerFinalPath ? { effectStyle: { id: blueprint.flowerId, path: blueprint.flowerFinalPath } } : {}),
      italic: blueprint.italicDegree > 0,
      range: [0, charsLen],
    }],
  });
  return {
    id, type: 'text', sub_type: 0, add_type: 0, check_flag: 47, use_effect_default_color: true,
    typesetting: 0, alignment: 1, letter_spacing: 0, line_spacing: 0.02, line_feed: 1,
    line_max_width: 0.82, force_apply_line_max_width: false, oneline_cutoff: false,
    font_size: blueprint.fontSize, text_size: 30, initial_scale: 1, fixed_width: -1, fixed_height: -1,
    bold_width: blueprint.boldWidth ?? 0.008, italic_degree: blueprint.italicDegree ?? 10,
    border_width: 0, border_alpha: 0, border_color: '', border_mode: 0,
    text_color: rgbToHexRgba(color), text_alpha: 1, global_alpha: 1, layer_weight: 1,
    font_path: blueprint.fontFinalPath || '', font_id: '', font_name: '', font_resource_id: '', font_title: 'none',
    fonts: blueprint.fontId && blueprint.fontFinalPath
      ? [{ ...DEFAULT_FONT_INFO, id: uid(), path: blueprint.fontFinalPath, resource_id: blueprint.fontId }]
      : [],
    adjust_params: [], background_color: '', background_alpha: 1, background_style: 0,
    has_shadow: false, shadow_color: '', shadow_alpha: 0, shadow_angle: -45, shadow_distance: 5,
    shadow_smoothing: 0, shadow_point: { x: 0, y: 0 },
    is_rich_text: false, is_words_linear: false, words: { text: [], start_time: [], end_time: [] },
    current_words: { text: [], start_time: [], end_time: [] }, combo_info: { text_templates: [] },
    recognize_text: '', translate_original_text: '', ssml_content: '',
    content, base_content: content,
  };
}

/**
 * Build a full native Jianying `text_template` material entry matching Jianying Pro 5.9+ expectations.
 * @param {{ id: string, innerTextId: string, extraRefs: string[], durationUs: number, blueprint: any }} opts
 */
export function buildFancyTemplateMaterial({ id, innerTextId, extraRefs, durationUs, blueprint }) {
  return {
    id, type: 'text_template', text_template_resource_type: 'text_template',
    effect_id: blueprint.templateId, resource_id: blueprint.templateId,
    name: blueprint.name, category_name: blueprint.categoryName, category_id: '10577',
    path: blueprint.templateFinalPath, source_platform: 1, platform: 'all', version: '1.0.0',
    sub_type: 0, render_mode: 0, check_flag: 7, is_3d: false, is_lyric_effect: false,
    is_ai_emoji: false, is_dynamic_build: false, is_pre_rendered: false, is_uneven_animation: false,
    material_text_ranges: [], non_text_info_resources: [], text_to_audio_ids: [],
    merge_content: '', preview_time: 0, request_id: '', third_resource_id: '', formula_id: '',
    lyric_group_id: '', text_template_preset_resource_id: '',
    origin_word_info: { end_time: 0, keyword_ranges: [], start_time: 0, words: [], text: '' },
    current_word_info: { end_time: 0, keyword_ranges: [], start_time: 0, words: [], text: '' },
    ai_generate_task_info: { interaction_type: -1, resource_id: '', effect_id: '', bind_segment_id: '', path: '', request_id: '' },
    aigc_type: 'none',
    aigc_config: { font_item: { ...DEFAULT_FONT_INFO, id: uid(), path: '', source_platform: 0 }, prompt: '', model: '', seed: 0 },
    resources: blueprint.resources.map((/** @type {any} */ r) => ({ ...r, source_platform: 1 })),
    text_info_resources: [{
      id: uid(), text_material_id: innerTextId, extra_material_refs: [...extraRefs],
      order_in_layer: 1, clip_type: '', capital: '', layout_params: '', word_index: [],
      lyric_keyframes: [], lyric_keyframe_tracks: [],
      attach_info: {
        original_size_width: blueprint.origSize[0],
        original_size_height: blueprint.origSize[1],
        duration: durationUs,
        start_time: 0,
        clip: {
          alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, rotation3d: [],
          scale: { x: blueprint.innerScale[0], y: blueprint.innerScale[1] }, transform: { x: 0, y: 0 },
        },
      },
    }],
  };
}

/**
 * Build a full native Jianying editable price text material (`check_flag: 47` + 锐智体 + 宠粉价 effect).
 * @param {{ id: string, text: string, quote: any, fontSize?: number }} opts
 */
export function buildPriceTextMaterial({ id, text, quote, fontSize = 15 }) {
  const charsLen = [...text].length;
  const content = JSON.stringify({
    text,
    styles: [{
      fill: { content: { render_type: 'solid', solid: { color: [0.831372559070587, 0.8392156958580017, 0.898039221763611] } } },
      font: { path: quote.fontFinalPath, id: quote.fontId },
      size: fontSize,
      ...(quote.flowerFinalPath ? { effectStyle: { path: quote.flowerFinalPath, id: quote.flowerId } } : {}),
      italic: true,
      range: [0, charsLen],
    }],
  });
  return {
    id, type: 'text', sub_type: 0, add_type: 0, check_flag: 47, use_effect_default_color: true,
    typesetting: 0, alignment: 1, letter_spacing: 0, line_spacing: 0.02, line_feed: 1,
    line_max_width: 0.82, force_apply_line_max_width: false, oneline_cutoff: false,
    font_size: fontSize, text_size: 30, initial_scale: 1, fixed_width: -1, fixed_height: -1,
    bold_width: 0.008, italic_degree: 10,
    border_width: 0, border_alpha: 0, border_color: '', border_mode: 0,
    text_color: '#d4d6e5ff', text_alpha: 1, global_alpha: 1, layer_weight: 1,
    font_path: '', font_id: '', font_name: '', font_resource_id: '', font_title: 'none',
    fonts: [{ ...DEFAULT_FONT_INFO, id: uid(), path: quote.fontFinalPath, resource_id: quote.fontId }],
    adjust_params: [], background_color: '', background_alpha: 1, background_style: 0,
    has_shadow: false, shadow_color: '', shadow_alpha: 0, shadow_angle: -45, shadow_distance: 5,
    shadow_smoothing: 0, shadow_point: { x: 0, y: 0 },
    is_rich_text: false, is_words_linear: false, words: { text: [], start_time: [], end_time: [] },
    current_words: { text: [], start_time: [], end_time: [] }, combo_info: { text_templates: [] },
    recognize_text: '', translate_original_text: '', ssml_content: '',
    content, base_content: '',
  };
}

/**
 * Build Jianying native scale push-in or pull-back keyframes (`KFTypeScaleX` + `KFTypeScaleY`) without touching timeranges.
 * @param {{ baseScaleX: number, baseScaleY?: number, durationUs: number, boost?: number, startBoost?: number }} opts
 */
export function buildScalePushKeyframes({ baseScaleX, baseScaleY = baseScaleX, durationUs, boost = 1.065, startBoost = 1 }) {
  if (!(durationUs >= 400_000)) return [];
  const endOffset = Math.min(durationUs, Math.max(350_000, Math.round(durationUs * 0.78)));
  const makeTrack = (/** @type {'KFTypeScaleX' | 'KFTypeScaleY'} */ propertyType, /** @type {number} */ baseVal) => ({
    id: uid(),
    material_id: '',
    property_type: propertyType,
    keyframe_list: [
      makeKf(0, baseVal * startBoost),
      makeKf(endOffset, baseVal * boost),
    ],
  });
  return [makeTrack('KFTypeScaleX', baseScaleX), makeTrack('KFTypeScaleY', baseScaleY)];
}

/**
 * Build 3-point elastic bounce pop-in keyframes (`KFTypeScaleX` + `KFTypeScaleY`) for overlays/cards/text.
 * @param {{ baseScaleX: number, baseScaleY?: number, durationUs: number, startRatio?: number, peakRatio?: number, popInUs?: number }} opts
 */
export function buildElasticPopKeyframes({
  baseScaleX,
  baseScaleY = baseScaleX,
  durationUs,
  startRatio = 0.62,
  peakRatio = 1.12,
  popInUs = 180_000,
}) {
  if (!(durationUs >= 160_000)) return [];
  const clampedPop = Math.max(70_000, Math.min(popInUs, Math.floor(durationUs * 0.45)));
  const peakUs = Math.min(clampedPop - 10_000, Math.max(30_000, Math.round(clampedPop * 0.56)));
  const makeTrack = (/** @type {'KFTypeScaleX' | 'KFTypeScaleY'} */ propertyType, /** @type {number} */ baseVal) => ({
    id: uid(),
    material_id: '',
    property_type: propertyType,
    keyframe_list: [
      makeKf(0, baseVal * startRatio),
      makeKf(peakUs, baseVal * peakRatio),
      makeKf(clampedPop, baseVal),
    ],
  });
  return [makeTrack('KFTypeScaleX', baseScaleX), makeTrack('KFTypeScaleY', baseScaleY)];
}

/**
 * Build native Jianying volume ducking/automation keyframes (`KFTypeVolume`) for BGM segments.
 * @param {{ timeOffsetUs: number, volume: number }[]} points
 */
export function buildAudioVolumeKeyframes(points) {
  if (!Array.isArray(points)) return [];
  /** @type {Map<number, number>} */
  const deduped = new Map();
  for (const pt of points) {
    if (!Number.isFinite(pt?.timeOffsetUs) || !Number.isFinite(pt?.volume)) continue;
    const t = Math.max(0, Math.round(pt.timeOffsetUs));
    const v = Math.max(0, Math.min(2, pt.volume));
    deduped.set(t, v);
  }
  const sorted = [...deduped.entries()].sort((a, b) => a[0] - b[0]);
  if (sorted.length < 2) return [];
  return [{
    id: uid(),
    material_id: '',
    property_type: 'KFTypeVolume',
    keyframe_list: sorted.map(([t, v]) => makeKf(t, v)),
  }];
}
