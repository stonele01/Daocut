// @ts-check
/**
 * Post-calibration 8-track Jianying draft assembler for 0.2.107 auto-packaging.
 * Uses full native schemas (check_flag: 47), calibrated template scales, and subtle scale push-in keyframes
 * while keeping Track 0 zero-gap timeranges & maintrack_adsorb 100% untouched.
 */
import { randomUUID } from 'node:crypto';
import { BODY_ANCHORS, computeSafeTextScale, computeTemplateClipScale, PACKAGING_CANVAS_REF, safeBoundsForCanvas } from './packaging-rules.mjs';
import { buildMainTrackClock, mapSourceSpanToMainTrack, planAudioTracks, planStickerTrack, resolveSubtitleDucking } from './packaging-timeline.mjs';
import {
  buildAudioVolumeKeyframes,
  buildElasticPopKeyframes,
  buildFancyInnerTextMaterial,
  buildFancyTemplateMaterial,
  buildPriceTextMaterial,
  buildSubtitleMaterial,
} from './packaging-jianying-schema.mjs';
import {
  applyDirectorCameraMotion,
  buildBgmDuckingKeyframes,
  buildSubtitleKeywordSpans,
  resolvePackagingPreset,
} from './packaging-director.mjs';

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

const FULL_CROP = Object.freeze({ lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1, upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0 });

const pushImageMaterial = (/** @type {any} */ materials, /** @type {any} */ meta, /** @type {{ name: string, path: string, w: number, h: number, type: 'photo' | 'gif' }} */ item) => {
  const matId = uid();
  const localId = pushMetaMaterial(meta, { metetype: 'photo', name: item.name, path: item.path, w: item.w, h: item.h, durationUs: PHOTO_US });
  materials.videos.push({
    id: matId, local_material_id: localId, material_id: '', material_name: item.name, path: item.path, type: item.type,
    width: item.w, height: item.h, duration: PHOTO_US, check_flag: 62978047, has_audio: false,
    crop: { ...FULL_CROP }, crop_ratio: 'free', crop_scale: 1,
  });
  return matId;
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

/** @param {any} materials @param {{ text: string, startUs: number, durationUs: number, blueprint: any, maxWidthPx: number, elasticPop?: boolean }} opts */
function addFancyTemplateSegment(materials, { text, startUs, durationUs, blueprint, maxWidthPx, elasticPop = false }) {
  const tplMatId = uid();
  const innerTextId = uid();
  const flowerEffectId = uid();
  const animRefId = uid();

  materials.texts.push(buildFancyInnerTextMaterial({ id: innerTextId, text, blueprint }));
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
  materials.text_templates.push(buildFancyTemplateMaterial({ id: tplMatId, innerTextId, extraRefs, durationUs, blueprint }));

  const clipScale = computeTemplateClipScale(text, { innerScaleX: blueprint.innerScale[0], maxWidthPx });
  const kfs = elasticPop ? buildElasticPopKeyframes({ baseScaleX: clipScale, durationUs, startRatio: 0.62, peakRatio: 1.12, popInUs: 180_000 }) : [];
  return baseSegment({
    id: uid(), material_id: tplMatId, target_timerange: { start: startUs, duration: durationUs },
    source_timerange: null, extra_material_refs: [...extraRefs],
    clip: baseClipTransform(clipScale, BODY_ANCHORS.fancyText.transform.x, BODY_ANCHORS.fancyText.transform.y),
    ...(kfs.length ? { common_keyframes: kfs } : {}),
    uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.fancyText.renderIndex,
  });
}

/**
 * Apply complete 8+ track director-grade packaging onto an already-calibrated `{ info, meta }` Jianying draft.
 * @param {{ info: any, meta: any }} draft
 * @param {{ timeline?: any, planClips?: any[], facts: any, stagedAssets: any, cover?: any, visualCards?: any[], preset?: any, stickerMode?: 'full' | 'spans', dynamicMotion?: boolean }} ctx
 */
export function applyPackagingToJianyingDraft(draft, ctx) {
  const { info, meta } = draft;
  const { facts, stagedAssets, cover } = ctx;
  const preset = ctx.preset ?? resolvePackagingPreset('default');
  const { fps, cuts, totalDurationUs } = buildMainTrackClock(info, ctx.timeline, ctx.planClips);
  const canvas = info.canvas_config ?? PACKAGING_CANVAS_REF;
  const safe = safeBoundsForCanvas(canvas);
  const materials = info.materials;

  const highlightItems = (facts.highlightEvents ?? []).flatMap((/** @type {any} */ hl) =>
    mapSourceSpanToMainTrack(hl, cuts, fps).map(mapped => ({ ...mapped, ...hl })),
  );
  const priceItems = (facts.priceEvents ?? []).flatMap((/** @type {any} */ pr) =>
    mapSourceSpanToMainTrack(pr, cuts, fps).map(mapped => ({ ...mapped, ...pr })),
  );

  // Upgrade Track 3 ordinary dialogue subtitles with full native schema, rich-text highlights & ducking
  let urgencyUs = null;
  const subTrackIdx = info.tracks.findIndex((/** @type {any} */ t) => t?.type === 'text');
  if (subTrackIdx >= 0) {
    const subTrack = info.tracks[subTrackIdx];
    const textsById = new Map((materials.texts ?? []).map((/** @type {any} */ t) => [t.id, t]));
    const subEntries = (subTrack.segments ?? []).map((/** @type {any} */ seg) => {
      const mat = textsById.get(seg.material_id);
      const parsed = mat ? JSON.parse(mat.content) : { text: '' };
      return { seg, mat, startUs: seg.target_timerange.start, durationUs: seg.target_timerange.duration, text: String(parsed.text ?? '') };
    });
    const urgencyCue = [...subEntries].reverse().find((/** @type {any} */ s) => /(?:补贴\d+|只存在\d+秒)/.test(s.text));
    urgencyUs = urgencyCue ? urgencyCue.startUs : null;
    const kept = resolveSubtitleDucking(subEntries, highlightItems, priceItems);
    const keepIds = new Set(kept.map((/** @type {any} */ k) => k.mat?.id).filter(Boolean));
    materials.texts = (materials.texts ?? []).filter((/** @type {any} */ t) => keepIds.has(t.id));

    subTrack.name = '对白字幕';
    subTrack.segments = kept.map((/** @type {any} */ item) => {
      const styleSpans = preset.subtitleHighlight ? buildSubtitleKeywordSpans(item.text, preset.subtitlePalette) : null;
      const subScale = computeSafeTextScale(item.text, { baseScale: BODY_ANCHORS.subtitle.scale, maxWidthPx: safe.right - 80, pxPerCharAtUnitScale: 34, minScale: 0.72 });
      const matId = item.mat?.id ?? uid();
      const fullSub = buildSubtitleMaterial({
        id: matId, text: item.text, fontId: stagedAssets.subtitleFont.id, fontPath: stagedAssets.subtitleFont.finalPath,
        fontSize: BODY_ANCHORS.subtitle.fontSize, strokeWidth: BODY_ANCHORS.subtitle.strokeWidth, styleSpans,
      });
      const existingIdx = materials.texts.findIndex((/** @type {any} */ t) => t.id === matId);
      if (existingIdx >= 0) materials.texts[existingIdx] = fullSub;
      else materials.texts.push(fullSub);
      const popKfs = preset.subtitlePop && styleSpans && styleSpans.length > 1
        ? buildElasticPopKeyframes({ baseScaleX: subScale, durationUs: item.durationUs, startRatio: 0.88, peakRatio: 1.05, popInUs: 130_000 })
        : [];
      return {
        ...item.seg,
        material_id: matId,
        target_timerange: { start: item.startUs, duration: item.durationUs },
        clip: baseClipTransform(subScale, BODY_ANCHORS.subtitle.transform.x, BODY_ANCHORS.subtitle.transform.y),
        ...(popKfs.length ? { common_keyframes: popKfs } : {}),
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

  if (ctx.dynamicMotion !== false && videoTracks[0]?.segments?.length) {
    applyDirectorCameraMotion(videoTracks[0].segments, {
      highlightCutIndices: highlightItems.map((/** @type {any} */ h) => h.cutIndex),
      priceCutIndices: priceItems.map((/** @type {any} */ p) => p.cutIndex),
      cameraStyle: preset.cameraStyle ?? 'subtle',
    });
  }

  // Optional floating transparent Web-VFX cards
  if (Array.isArray(ctx.visualCards) && ctx.visualCards.length) {
    const cardSegs = ctx.visualCards.map((/** @type {any} */ card) => {
      const matId = pushImageMaterial(materials, meta, { name: card.name, path: card.finalPath, w: card.width, h: card.height, type: 'photo' });
      const kfs = buildElasticPopKeyframes({ baseScaleX: card.anchor.scale, durationUs: card.durationUs, startRatio: 0.76, peakRatio: 1.06, popInUs: 170_000 });
      return baseSegment({
        id: uid(), material_id: matId, target_timerange: { start: card.startUs, duration: card.durationUs },
        source_timerange: { start: 0, duration: card.durationUs }, extra_material_refs: [makeSpeed(materials)],
        clip: baseClipTransform(card.anchor.scale, card.anchor.transform.x, card.anchor.transform.y),
        ...(kfs.length ? { common_keyframes: kfs } : {}),
        uniform_scale: { on: true, value: 1 }, render_index: card.anchor.renderIndex, volume: 0,
      });
    });
    newDecorTracks.push({ attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '视觉卡片 · 技能贴片', type: 'video', segments: cardSegs });
  }

  // Track 1: Full-duration (default) or span-bounded 手慢无 sticker
  const stickerSpans = planStickerTrack({ totalDurationUs, mode: ctx.stickerMode ?? 'full' });
  if (stickerSpans.length && stagedAssets.sticker) {
    const matId = pushImageMaterial(materials, meta, { name: stagedAssets.sticker.name, path: stagedAssets.sticker.finalPath, w: stagedAssets.sticker.width, h: stagedAssets.sticker.height, type: 'gif' });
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

  // Track 2 & Track 5: Fixed-width flame PNG + editable price text (check_flag: 47)
  if (priceItems.length && stagedAssets.flame && stagedAssets.quote) {
    const flameMatId = pushImageMaterial(materials, meta, { name: stagedAssets.flame.name, path: stagedAssets.flame.finalPath, w: stagedAssets.flame.width, h: stagedAssets.flame.height, type: 'photo' });
    newDecorTracks.push({
      attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '报价底图 · 火焰定宽', type: 'video',
      segments: priceItems.map((/** @type {any} */ pr) => {
        const kfs = preset.elasticPop ? buildElasticPopKeyframes({ baseScaleX: BODY_ANCHORS.flame.scale, durationUs: pr.durationUs, startRatio: 0.72, peakRatio: 1.08, popInUs: 170_000 }) : [];
        return baseSegment({
          id: uid(), material_id: flameMatId, target_timerange: { start: pr.startUs, duration: pr.durationUs },
          source_timerange: { start: 0, duration: pr.durationUs }, extra_material_refs: [makeSpeed(materials)],
          clip: baseClipTransform(BODY_ANCHORS.flame.scale, BODY_ANCHORS.flame.transform.x, BODY_ANCHORS.flame.transform.y),
          ...(kfs.length ? { common_keyframes: kfs } : {}),
          uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.flame.renderIndex, volume: 0,
        });
      }),
    });

    const priceSegs = priceItems.map((/** @type {any} */ pr) => {
      const txtId = uid();
      const extraRefs = [];
      materials.texts.push(buildPriceTextMaterial({ id: txtId, text: pr.displayText, quote: stagedAssets.quote, fontSize: BODY_ANCHORS.priceText.fontSize }));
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
      const kfs = preset.elasticPop ? buildElasticPopKeyframes({ baseScaleX: pScale, durationUs: pr.durationUs, startRatio: 0.62, peakRatio: 1.12, popInUs: 180_000 }) : [];
      return baseSegment({
        id: uid(), material_id: txtId, target_timerange: { start: pr.startUs, duration: pr.durationUs },
        source_timerange: null, extra_material_refs: extraRefs,
        clip: baseClipTransform(pScale, BODY_ANCHORS.priceText.transform.x, BODY_ANCHORS.priceText.transform.y),
        ...(kfs.length ? { common_keyframes: kfs } : {}),
        uniform_scale: { on: true, value: 1 }, render_index: BODY_ANCHORS.priceText.renderIndex,
      });
    });
    newTextTracks.push({ attribute: 0, flag: 0, id: uid(), is_default_name: false, name: '报价金额 · 可改字', type: 'text', segments: priceSegs });
  }

  // Track 4: Native text_templates highlights (check_flag: 47 + calibrated scale + optional elastic pop)
  if (highlightItems.length) {
    const hlSegs = highlightItems.map((/** @type {any} */ hl) => {
      const bp = stagedAssets.slotBlueprints[hl.styleSlot] ?? stagedAssets.slotBlueprints.shock;
      return addFancyTemplateSegment(materials, {
        text: hl.text, startUs: hl.startUs, durationUs: hl.durationUs, blueprint: bp,
        maxWidthPx: safe.maxFancyWidth, elasticPop: Boolean(preset.elasticPop),
      });
    });
    newTextTracks.unshift({ attribute: 0, flag: 0, id: uid(), is_default_name: false, name: `${stagedAssets.templateSetName} · 同套三款`, type: 'text', segments: hlSegs });
  }

  // Track 6 & Track 7: BGM (with optional pre-price ducking keyframes) + Multi-Category SFX
  const audioPlan = planAudioTracks({
    totalDurationUs, highlightItems, priceItems,
    bgmDurationUs: stagedAssets.bgm?.durationUs,
    bgmGain: preset.bgmGain,
    sfxDurationsUs: {
      hook: stagedAssets.sfx?.hook?.durationUs, pop: stagedAssets.sfx?.pop?.durationUs,
      swish: stagedAssets.sfx?.swish?.durationUs, ding: stagedAssets.sfx?.ding?.durationUs,
      price: stagedAssets.sfx?.price?.durationUs, urgency: stagedAssets.sfx?.urgency?.durationUs,
    },
    cuts,
    urgencyUs,
    enableHookSfx: Boolean(stagedAssets.sfx?.hook),
    extraCutSwish: Boolean(preset.extraCutSwish),
  });
  if (audioPlan.bgm && stagedAssets.bgm) {
    const bgmMatId = uid();
    const fadeId = uid();
    const localId = pushMetaMaterial(meta, { metetype: 'music', name: stagedAssets.bgm.fileName, path: stagedAssets.bgm.finalPath, durationUs: stagedAssets.bgm.durationUs });
    materials.audios.push({ id: bgmMatId, local_material_id: localId, music_id: bgmMatId, name: stagedAssets.bgm.name, path: stagedAssets.bgm.finalPath, type: 'extract_music', source_platform: 1, category_name: 'local', duration: stagedAssets.bgm.durationUs, check_flag: 1, wave_points: [] });
    materials.audio_fades.push({ id: fadeId, type: 'audio_fade', fade_in_duration: audioPlan.bgm.fadeInUs, fade_out_duration: audioPlan.bgm.fadeOutUs, fade_type: 0 });
    const bgmVolKfs = buildAudioVolumeKeyframes(buildBgmDuckingKeyframes({ bgmDurationUs: audioPlan.bgm.durationUs, baseGain: audioPlan.bgm.gain, priceItems, preset }));
    newAudioTracks.push({
      attribute: 0, flag: 0, id: uid(), is_default_name: false, name: `背景乐 · ${stagedAssets.bgm.name}`, type: 'audio',
      segments: [baseSegment({
        id: uid(), material_id: bgmMatId, target_timerange: { start: audioPlan.bgm.startUs, duration: audioPlan.bgm.durationUs },
        source_timerange: { start: audioPlan.bgm.sourceStartUs, duration: audioPlan.bgm.sourceDurationUs },
        volume: audioPlan.bgm.gain, last_nonzero_volume: audioPlan.bgm.gain,
        ...(bgmVolKfs.length ? { common_keyframes: bgmVolKfs } : {}),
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
      const matKey = asset.finalPath || ev.kind;
      let matId = sfxMatIds.get(matKey);
      if (!matId) {
        matId = uid();
        const localId = pushMetaMaterial(meta, { metetype: 'music', name: asset.fileName, path: asset.finalPath, durationUs: asset.durationUs });
        materials.audios.push({ id: matId, local_material_id: localId, music_id: matId, name: asset.name, path: asset.finalPath, type: 'extract_music', source_platform: 1, category_name: 'local', duration: asset.durationUs, check_flag: 1, wave_points: [] });
        sfxMatIds.set(matKey, matId);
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
    info, meta,
    report: { totalDurationUs, cutCount: cuts.length, trackCount: info.tracks.length, highlightCount: highlightItems.length, priceCount: priceItems.length, sfxCount: audioPlan.sfx.length, hasCover: Boolean(cover), warnings: facts.warnings ?? [] },
  };
}
