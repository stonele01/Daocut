// @ts-check
/**
 * Post-calibration 8-track Jianying draft assembler for 0.2.107 auto-packaging.
 * Never alters Track 0 main video cuts or maintrack_adsorb; clamps all added layers to final main-track clock.
 */
import { randomUUID } from 'node:crypto';
import { BODY_ANCHORS, computeSafeTextScale, PACKAGING_CANVAS_REF, safeBoundsForCanvas } from './packaging-rules.mjs';
import { buildMainTrackClock, mapSourceSpanToMainTrack, planAudioTracks, planStickerTrack, resolveSubtitleDucking } from './packaging-timeline.mjs';

const uid = () => randomUUID().toUpperCase();
const hex = () => randomUUID().replace(/-/g, '');
const PHOTO_US = 10_800_000_000;

const baseClipTransform = (/** @type {number} */ scaleX, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ scaleY = scaleX) => ({
  alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, rotation3d: [],
  scale: { x: scaleX, y: scaleY }, transform: { x, y },
});

const baseSegment = (/** @type {Record<string, any>} */ fields) => ({
  enable_adjust: true, enable_color_correct_adjust: false, enable_color_curves: true, enable_color_match_adjust: false,
  enable_color_wheels: true, enable_lut: true, enable_smart_color_adjust: false, last_nonzero_volume: 1, reverse: false,
  track_attribute: 0, track_render_index: 0, visible: true, id: hex(), common_keyframes: [], keyframe_refs: [],
  speed: 1, volume: 1, is_tone_modify: false, ...fields,
});

const pushMetaMaterial = (/** @type {any} */ meta, /** @type {{ metetype: 'photo' | 'music', name: string, path: string, w?: number, h?: number, durationUs: number }} */ item) => {
  const localId = uid();
  const group = meta.draft_materials.find((/** @type {any} */ g) => g.type === 0);
  if (group && Array.isArray(group.value)) {
    group.value.push({
      ai_group_type: '', create_time: -1, duration: item.metetype === 'photo' ? PHOTO_US : item.durationUs, enter_from: 0,
      extra_info: item.name, file_Path: item.path, height: item.h ?? 0, id: localId, import_time: -1, import_time_ms: -1,
      item_source: 1, material_color_tag: '', md5: '', metetype: item.metetype,
      roughcut_time_range: { duration: -1, start: -1 }, sub_time_range: { duration: -1, start: -1 },
      type: 0, width: item.w ?? 0,
    });
  }
  return localId;
};

const makeSpeed = (/** @type {any} */ materials) => {
  const id = uid();
  materials.speeds.push({ curve_speed: null, id, mode: 0, speed: 1, type: 'speed' });
  return id;
};

/** @param {any} info @param {any} meta @param {any} cover */
function attachNativeCover(info, meta, cover) {
  const draftMatId = `${uid()}_material`;
  const innerDraftId = uid();
  const vidId = uid();
  const speedId = uid();
  info.cover = { type: 'image', cover_draft_id: draftMatId, sub_type: 'local' };
  info.static_cover_image_path = cover.finalCoverPath;
  meta.draft_cover = 'draft_cover.jpg';
  info.materials.drafts.push({
    draft_cover_path: '', type: 'composition', category_name: '', draft_config_path: '',
    id: draftMatId, category_id: '', precompile_combination: false, draft_file_path: '', name: '', formula_id: '',
    draft: {
      mixed_track_mode_on: false, path: '', source: 'default', keyframe_graph_list: [], is_drop_frame_timecode: false,
      color_space: -1, canvas_config: { height: 0, ratio: 'original', width: 0 }, duration: 0, relationships: [],
      free_render_index_mode_on: false, new_version: '125.0.0', update_time: 0, draft_type: 'video',
      keyframes: { handwrites: [], videos: [], effects: [], audios: [], adjusts: [], filters: [], stickers: [], texts: [] },
      id: innerDraftId, render_index_track_mode_on: false, fps: info.fps || 30,
      tracks: [{
        type: 'video', attribute: 0, flag: 0, id: uid(), is_default_name: true, name: '',
        segments: [baseSegment({
          id: uid(), material_id: vidId, target_timerange: { start: 0, duration: 3_000_000 },
          source_timerange: { start: 0, duration: 3_000_000 }, clip: baseClipTransform(1, 0, 0),
          extra_material_refs: [speedId], render_index: 101,
        })],
      }],
      materials: {
        speeds: [{ type: 'speed', speed: 1, mode: 0, id: speedId }],
        videos: [{
          id: vidId, path: cover.finalCoverPath, type: 'photo', width: cover.width, height: cover.height,
          duration: PHOTO_US, check_flag: 62978047, material_name: '', category_name: '', category_id: '',
          crop: { lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1, upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0 },
          crop_ratio: 'free', crop_scale: 1,
        }],
        texts: [], audios: [], audio_fades: [], effects: [], material_animations: [],
      },
      static_cover_image_path: '', create_time: 0, name: '',
    },
    combination_type: '', combination_id: '',
  });
}

/** @param {any} materials @param {{ text: string, startUs: number, durationUs: number, blueprint: any, maxWidthPx: number }} opts */
function addFancyTemplateMaterial(materials, { text, startUs, durationUs, blueprint, maxWidthPx }) {
  const tplMatId = uid();
  const innerTextId = uid();
  const flowerEffectId = uid();
  const animRefId = uid();
  const charsLen = [...text].length;

  const contentObj = {
    text,
    styles: [{
      fill: { content: { render_type: 'solid', solid: { color: blueprint.color } } },
      ...(blueprint.fontId && blueprint.fontFinalPath ? { font: { id: blueprint.fontId, path: blueprint.fontFinalPath } } : {}),
      size: blueprint.fontSize,
      ...(blueprint.flowerId && blueprint.flowerFinalPath ? { effectStyle: { id: blueprint.flowerId, path: blueprint.flowerFinalPath } } : {}),
      italic: blueprint.italicDegree > 0,
      range: [0, charsLen],
    }],
  };
  const contentJson = JSON.stringify(contentObj);
  materials.texts.push({
    id: innerTextId, type: 'text', typesetting: 0, alignment: 1, letter_spacing: 0, line_spacing: 0.02, line_feed: 1,
    line_max_width: 0.82, force_apply_line_max_width: false, check_flag: 7, global_alpha: 1,
    font_size: blueprint.fontSize, bold_width: blueprint.boldWidth, italic_degree: blueprint.italicDegree,
    font_path: blueprint.fontFinalPath || '', content: contentJson, base_content: contentJson,
    fonts: blueprint.fontId ? [{ id: uid(), path: blueprint.fontFinalPath, resource_id: blueprint.fontId, source_platform: 1 }] : [],
  });
  const extraRefs = [];
  if (blueprint.flowerId && blueprint.flowerFinalPath) {
    materials.effects.push({
      id: flowerEffectId, type: 'text_effect', resource_id: blueprint.flowerId, path: blueprint.flowerFinalPath,
      source_platform: 1, apply_target_type: 0, platform: 'all', visible: true, adjust_params: [],
    });
    extraRefs.push(flowerEffectId);
  }
  const animEntries = (blueprint.anims ?? []).map((/** @type {any} */ a) => ({
    id: '', type: a.type, resource_id: a.resourceId, path: a.path, material_type: 'sticker', platform: 'all',
    source_platform: 1, start: a.type === 'loop' ? Math.min(500_000, Math.floor(durationUs / 2)) : 0,
    duration: Math.min(a.loopDurationUs || a.durationUs, durationUs),
  }));
  if (animEntries.length) {
    materials.material_animations.push({ id: animRefId, type: 'sticker_animation', animations: animEntries, multi_language_current: 'none' });
    extraRefs.push(animRefId);
  }
  materials.text_templates.push({
    id: tplMatId, type: 'text_template', effect_id: blueprint.templateId, resource_id: blueprint.templateId,
    name: blueprint.name, category_name: blueprint.categoryName, path: blueprint.templateFinalPath,
    source_platform: 1, platform: 'all', version: '1.0.0', check_flag: 7,
    resources: blueprint.resources.map((/** @type {any} */ r) => ({ ...r, source_platform: 1 })),
    text_info_resources: [{
      id: uid(), text_material_id: innerTextId, extra_material_refs: [...extraRefs], order_in_layer: 1,
      attach_info: {
        original_size_width: blueprint.origSize[0], original_size_height: blueprint.origSize[1],
        duration: durationUs, start_time: 0,
        clip: baseClipTransform(blueprint.innerScale[0], 0, 0, blueprint.innerScale[1]),
      },
    }],
  });
  const innerMult = Math.max(1.5, blueprint.innerScale[0] / 3.5);
  const clipScale = computeSafeTextScale(text, {
    baseScale: BODY_ANCHORS.fancyText.baseScale / innerMult * 1.15,
    maxWidthPx: maxWidthPx,
    pxPerCharAtUnitScale: 165 * innerMult,
    minScale: 0.16,
  });
  return baseSegment({
    id: uid(), material_id: tplMatId, target_timerange: { start: startUs, duration: durationUs },
    source_timerange: null, extra_material_refs: [...extraRefs],
    clip: baseClipTransform(clipScale, BODY_ANCHORS.fancyText.transform.x, BODY_ANCHORS.fancyText.transform.y),
    uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.fancyText.renderIndex,
  });
}

/**
 * Apply complete 8-track packaging onto an already-calibrated `{ info, meta }` Jianying draft.
 * @param {{ info: any, meta: any }} draft
 * @param {{ timeline?: any, planClips?: any[], facts: any, stagedAssets: any, cover?: any, stickerMode?: 'full' | 'spans' }} ctx
 */
export function applyPackagingToJianyingDraft(draft, ctx) {
  const { info, meta } = draft;
  const { facts, stagedAssets, cover } = ctx;
  const { fps, cuts, totalDurationUs } = buildMainTrackClock(info, ctx.timeline, ctx.planClips);
  const canvas = info.canvas_config ?? PACKAGING_CANVAS_REF;
  const safe = safeBoundsForCanvas(canvas);
  const materials = info.materials;

  // Map source-time events onto calibrated Track 0 cuts
  const highlightItems = (facts.highlightEvents ?? []).flatMap((/** @type {any} */ hl) =>
    mapSourceSpanToMainTrack(hl, cuts, fps).map(mapped => ({ ...mapped, ...hl })),
  );
  const priceItems = (facts.priceEvents ?? []).flatMap((/** @type {any} */ pr) =>
    mapSourceSpanToMainTrack(pr, cuts, fps).map(mapped => ({ ...mapped, ...pr })),
  );

  // Duck existing subtitle track & style with 新青年体
  const subTrackIdx = info.tracks.findIndex((/** @type {any} */ t) => t?.type === 'text');
  if (subTrackIdx >= 0) {
    const subTrack = info.tracks[subTrackIdx];
    const textsById = new Map((materials.texts ?? []).map((/** @type {any} */ t) => [t.id, t]));
    const subEntries = (subTrack.segments ?? []).map((/** @type {any} */ seg) => {
      const mat = textsById.get(seg.material_id);
      const parsed = mat ? JSON.parse(mat.content) : { text: '' };
      return { seg, mat, startUs: seg.target_timerange.start, durationUs: seg.target_timerange.duration, text: String(parsed.text ?? '') };
    });
    const kept = resolveSubtitleDucking(subEntries, highlightItems, priceItems);
    subTrack.name = '对白字幕';
    subTrack.segments = kept.map((/** @type {any} */ item) => {
      const charsLen = [...item.text].length;
      const subScale = computeSafeTextScale(item.text, { baseScale: BODY_ANCHORS.subtitle.scale, maxWidthPx: safe.right - 80, pxPerCharAtUnitScale: 34, minScale: 0.72 });
      const content = JSON.stringify({
        text: item.text,
        styles: [{
          fill: { content: { render_type: 'solid', solid: { color: [1, 1, 1] } } },
          font: { id: stagedAssets.subtitleFont.id, path: stagedAssets.subtitleFont.finalPath },
          strokes: [{ content: { render_type: 'solid', solid: { color: [0, 0, 0] } }, width: BODY_ANCHORS.subtitle.strokeWidth, mode: 0 }],
          size: BODY_ANCHORS.subtitle.fontSize, useLetterColor: true, range: [0, charsLen],
        }],
      });
      if (item.mat) {
        item.mat.font_size = 8;
        item.mat.font_path = stagedAssets.subtitleFont.finalPath;
        item.mat.content = content;
        item.mat.base_content = content;
      }
      return {
        ...item.seg,
        clip: baseClipTransform(subScale, BODY_ANCHORS.subtitle.transform.x, BODY_ANCHORS.subtitle.transform.y),
        render_index: BODY_ANCHORS.subtitle.renderIndex,
      };
    });
  }

  const videoTracks = info.tracks.filter((/** @type {any} */ t) => t.type === 'video');
  const existingAudioTracks = info.tracks.filter((/** @type {any} */ t) => t.type === 'audio');
  const textTracks = info.tracks.filter((/** @type {any} */ t) => t.type === 'text');
  const newDecorTracks = [];
  const newTextTracks = [];
  const newAudioTracks = [];

  // Track 1: Full-duration (default) or span-bounded 手慢无 sticker
  const stickerSpans = planStickerTrack({ totalDurationUs, mode: ctx.stickerMode ?? 'full' });
  if (stickerSpans.length && stagedAssets.sticker) {
    const matId = uid();
    const localId = pushMetaMaterial(meta, { metetype: 'photo', name: stagedAssets.sticker.name, path: stagedAssets.sticker.finalPath, w: stagedAssets.sticker.width, h: stagedAssets.sticker.height, durationUs: PHOTO_US });
    materials.videos.push({
      id: matId, local_material_id: localId, material_id: '', material_name: stagedAssets.sticker.name,
      path: stagedAssets.sticker.finalPath, type: 'gif', width: stagedAssets.sticker.width, height: stagedAssets.sticker.height,
      duration: PHOTO_US, check_flag: 62978047, has_audio: false,
      crop: { lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1, upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0 },
      crop_ratio: 'free', crop_scale: 1,
    });
    newDecorTracks.push({
      attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '福利贴纸 · 手慢无', type: 'video',
      segments: stickerSpans.map(sp => baseSegment({
        id: uid(), material_id: matId, target_timerange: { start: sp.startUs, duration: sp.durationUs },
        source_timerange: { start: 0, duration: sp.durationUs }, extra_material_refs: [makeSpeed(materials)],
        clip: baseClipTransform(BODY_ANCHORS.sticker.scale, BODY_ANCHORS.sticker.transform.x, BODY_ANCHORS.sticker.transform.y),
        uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.sticker.renderIndex, volume: 0,
      })),
    });
  }

  // Track 2 & Track 5: Fixed-width flame PNG + editable price text
  if (priceItems.length && stagedAssets.flame && stagedAssets.quote) {
    const flameMatId = uid();
    const localId = pushMetaMaterial(meta, { metetype: 'photo', name: stagedAssets.flame.name, path: stagedAssets.flame.finalPath, w: stagedAssets.flame.width, h: stagedAssets.flame.height, durationUs: PHOTO_US });
    materials.videos.push({
      id: flameMatId, local_material_id: localId, material_id: '', material_name: stagedAssets.flame.name,
      path: stagedAssets.flame.finalPath, type: 'photo', width: stagedAssets.flame.width, height: stagedAssets.flame.height,
      duration: PHOTO_US, check_flag: 62978047, has_audio: false,
      crop: { lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1, upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0 },
      crop_ratio: 'free', crop_scale: 1,
    });
    newDecorTracks.push({
      attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '报价底图 · 火焰定宽', type: 'video',
      segments: priceItems.map((/** @type {any} */ pr) => baseSegment({
        id: uid(), material_id: flameMatId, target_timerange: { start: pr.startUs, duration: pr.durationUs },
        source_timerange: { start: 0, duration: pr.durationUs }, extra_material_refs: [makeSpeed(materials)],
        clip: baseClipTransform(BODY_ANCHORS.flame.scale, BODY_ANCHORS.flame.transform.x, BODY_ANCHORS.flame.transform.y),
        uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.flame.renderIndex, volume: 0,
      })),
    });

    const priceSegs = priceItems.map((/** @type {any} */ pr) => {
      const txtId = uid();
      const extraRefs = [];
      const contentJson = JSON.stringify({
        text: pr.displayText,
        styles: [{
          fill: { content: { render_type: 'solid', solid: { color: [0.831372559, 0.839215696, 0.898039222] } } },
          font: { path: stagedAssets.quote.fontFinalPath, id: stagedAssets.quote.fontId },
          size: BODY_ANCHORS.priceText.fontSize,
          ...(stagedAssets.quote.flowerFinalPath ? { effectStyle: { path: stagedAssets.quote.flowerFinalPath, id: stagedAssets.quote.flowerId } } : {}),
          italic: true, range: [0, [...pr.displayText].length],
        }],
      });
      materials.texts.push({
        id: txtId, type: 'text', typesetting: 0, alignment: 1, font_size: BODY_ANCHORS.priceText.fontSize,
        bold_width: 0.008, italic_degree: 10, check_flag: 47, global_alpha: 1, line_max_width: 0.82,
        content: contentJson, base_content: '',
        fonts: [{ id: uid(), path: stagedAssets.quote.fontFinalPath, resource_id: stagedAssets.quote.fontId, source_platform: 1 }],
      });
      if (stagedAssets.quote.flowerFinalPath) {
        const effId = uid();
        materials.effects.push({ id: effId, type: 'text_effect', resource_id: stagedAssets.quote.flowerId, path: stagedAssets.quote.flowerFinalPath, source_platform: 1, apply_target_type: 0, platform: 'all', visible: true, adjust_params: [] });
        extraRefs.push(effId);
      }
      const animItems = [stagedAssets.quote.inAnim && { ...stagedAssets.quote.inAnim, type: 'in' }, stagedAssets.quote.loopAnim && { ...stagedAssets.quote.loopAnim, type: 'loop' }].filter(Boolean);
      if (animItems.length) {
        const animId = uid();
        materials.material_animations.push({
          id: animId, type: 'sticker_animation', multi_language_current: 'none',
          animations: animItems.map(a => ({ id: '', type: a.type, resource_id: a.resourceId, path: a.path, material_type: 'sticker', platform: 'all', source_platform: 1, start: 0, duration: Math.min(a.durationUs, pr.durationUs) })),
        });
        extraRefs.push(animId);
      }
      const pScale = computeSafeTextScale(pr.displayText, { baseScale: BODY_ANCHORS.priceText.scale, maxWidthPx: Math.round(canvas.width * 0.36), pxPerCharAtUnitScale: 42, minScale: 0.72 });
      return baseSegment({
        id: uid(), material_id: txtId, target_timerange: { start: pr.startUs, duration: pr.durationUs },
        source_timerange: null, extra_material_refs: extraRefs,
        clip: baseClipTransform(pScale, BODY_ANCHORS.priceText.transform.x, BODY_ANCHORS.priceText.transform.y),
        uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.priceText.renderIndex,
      });
    });
    newTextTracks.push({ attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '报价金额 · 可改字', type: 'text', segments: priceSegs });
  }

  // Track 4: Native text_templates highlights
  if (highlightItems.length) {
    const hlSegs = highlightItems.map((/** @type {any} */ hl) => {
      const bp = stagedAssets.slotBlueprints[hl.styleSlot] ?? stagedAssets.slotBlueprints.shock;
      return addFancyTemplateMaterial(materials, { text: hl.text, startUs: hl.startUs, durationUs: hl.durationUs, blueprint: bp, maxWidthPx: safe.maxFancyWidth });
    });
    newTextTracks.unshift({ attribute: 0, flag: 0, id: uid(), is_default_name: false, name: `${stagedAssets.templateSetName} · 同套三款`, type: 'text', segments: hlSegs });
  }

  // Track 6 & Track 7: BGM + SFX
  const audioPlan = planAudioTracks({
    totalDurationUs,
    highlightItems,
    priceItems,
    bgmDurationUs: stagedAssets.bgm?.durationUs,
    sfxDurationsUs: {
      pop: stagedAssets.sfx?.pop?.durationUs,
      swish: stagedAssets.sfx?.swish?.durationUs,
      ding: stagedAssets.sfx?.ding?.durationUs,
    },
  });
  if (audioPlan.bgm && stagedAssets.bgm) {
    const bgmMatId = uid();
    const fadeId = uid();
    const localId = pushMetaMaterial(meta, { metetype: 'music', name: stagedAssets.bgm.fileName, path: stagedAssets.bgm.finalPath, durationUs: stagedAssets.bgm.durationUs });
    materials.audios.push({ id: bgmMatId, local_material_id: localId, music_id: bgmMatId, name: stagedAssets.bgm.name, path: stagedAssets.bgm.finalPath, type: 'extract_music', source_platform: 1, category_name: 'local', duration: stagedAssets.bgm.durationUs, check_flag: 1, wave_points: [] });
    materials.audio_fades.push({ id: fadeId, type: 'audio_fade', fade_in_duration: audioPlan.bgm.fadeInUs, fade_out_duration: audioPlan.bgm.fadeOutUs, fade_type: 0 });
    newAudioTracks.push({
      attribute: 0, flag: 0, id: uid(), is_default_name: false, name: `背景乐 · ${stagedAssets.bgm.name}`, type: 'audio',
      segments: [baseSegment({
        id: uid(), material_id: bgmMatId, target_timerange: { start: audioPlan.bgm.startUs, duration: audioPlan.bgm.durationUs },
        source_timerange: { start: audioPlan.bgm.sourceStartUs, duration: audioPlan.bgm.sourceDurationUs },
        volume: audioPlan.bgm.gain, last_nonzero_volume: audioPlan.bgm.gain,
        extra_material_refs: [makeSpeed(materials), fadeId], clip: null, hdr_settings: null, render_index: 8100,
      })],
    });
  }
  if (audioPlan.sfx.length) {
    /** @type {Map<string, string>} */
    const sfxMatIds = new Map();
    const sfxSegs = [];
    for (const ev of audioPlan.sfx) {
      const asset = stagedAssets.sfx?.[ev.kind];
      if (!asset) continue;
      let matId = sfxMatIds.get(ev.kind);
      if (!matId) {
        matId = uid();
        const localId = pushMetaMaterial(meta, { metetype: 'music', name: asset.fileName, path: asset.finalPath, durationUs: asset.durationUs });
        materials.audios.push({ id: matId, local_material_id: localId, music_id: matId, name: asset.name, path: asset.finalPath, type: 'extract_music', source_platform: 1, category_name: 'local', duration: asset.durationUs, check_flag: 1, wave_points: [] });
        sfxMatIds.set(ev.kind, matId);
      }
      sfxSegs.push(baseSegment({
        id: uid(), material_id: matId, target_timerange: { start: ev.startUs, duration: ev.durationUs },
        source_timerange: { start: 0, duration: ev.durationUs }, volume: ev.gain, last_nonzero_volume: ev.gain,
        extra_material_refs: [makeSpeed(materials)], clip: null, hdr_settings: null, render_index: 10100,
      }));
    }
    if (sfxSegs.length) newAudioTracks.push({ attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '重点提示音', type: 'audio', segments: sfxSegs });
  }

  info.tracks = [...videoTracks, ...newDecorTracks, ...textTracks, ...newTextTracks, ...existingAudioTracks, ...newAudioTracks];
  if (cover) attachNativeCover(info, meta, cover);
  info.duration = totalDurationUs;
  meta.tm_duration = totalDurationUs;

  return {
    info,
    meta,
    report: {
      totalDurationUs,
      cutCount: cuts.length,
      trackCount: info.tracks.length,
      highlightCount: highlightItems.length,
      priceCount: priceItems.length,
      sfxCount: audioPlan.sfx.length,
      hasCover: Boolean(cover),
      warnings: facts.warnings ?? [],
    },
  };
}
