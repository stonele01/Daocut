import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDirectorCameraMotion,
  buildBgmDuckingKeyframes,
  buildSubtitleKeywordSpans,
  buildVisualCardPlan,
  deriveCoverTags,
  resolvePackagingPreset,
} from './packaging/packaging-director.mjs';
import {
  buildAudioVolumeKeyframes,
  buildElasticPopKeyframes,
  buildSubtitleMaterial,
} from './packaging/packaging-jianying-schema.mjs';
import { applyPackagingToJianyingDraft } from './packaging/packaging-jianying.mjs';

test('buildSubtitleKeywordSpans covers all code points contiguously and highlights hot/primary terms', () => {
  const text = '冬天的干纹细纹，今天只要89块9补贴20块钱';
  const spans = buildSubtitleKeywordSpans(text, resolvePackagingPreset('skill-viral').subtitlePalette);
  assert.ok(spans.length >= 4);
  assert.equal(spans[0].start, 0);
  const chars = [...text];
  assert.equal(spans[spans.length - 1].end, chars.length);
  for (let i = 1; i < spans.length; i++) {
    assert.equal(spans[i].start, spans[i - 1].end);
  }
  const rendered = spans.map(s => chars.slice(s.start, s.end).join('')).join('');
  assert.equal(rendered, text);
  const mat = buildSubtitleMaterial({ id: 'sub-1', text, fontId: 'f1', fontPath: '/tmp/f.ttf', styleSpans: spans });
  assert.equal(mat.is_rich_text, true);
  assert.equal(JSON.parse(mat.content).styles.length, spans.length);
});

test('buildElasticPopKeyframes and buildAudioVolumeKeyframes produce valid sorted keyframes', () => {
  const kfs = buildElasticPopKeyframes({ baseScaleX: 0.4, durationUs: 1_500_000 });
  assert.equal(kfs.length, 2);
  assert.deepEqual(kfs.map(k => k.property_type), ['KFTypeScaleX', 'KFTypeScaleY']);
  assert.equal(kfs[0].keyframe_list.length, 3);
  assert.ok(kfs[0].keyframe_list[1].values[0] > 0.4);
  assert.equal(kfs[0].keyframe_list[2].values[0], 0.4);

  const vol = buildAudioVolumeKeyframes([
    { timeOffsetUs: 500_000, volume: 0.08 },
    { timeOffsetUs: 200_000, volume: 0.015 },
    { timeOffsetUs: 200_000, volume: 0.02 },
  ]);
  assert.equal(vol.length, 1);
  assert.equal(vol[0].property_type, 'KFTypeVolume');
  assert.deepEqual(vol[0].keyframe_list.map(p => [p.time_offset, p.values[0]]), [[200_000, 0.02], [500_000, 0.08]]);
});

test('applyPackagingToJianyingDraft supports skill-viral and skill-editorial without altering Track 0 gaps', () => {
  const makeDraft = () => ({
    info: {
      fps: 30,
      duration: 12_000_000,
      canvas_config: { width: 720, height: 1280 },
      tracks: [
        {
          type: 'video',
          segments: [
            { id: 'c1', material_id: 'v1', target_timerange: { start: 0, duration: 4_000_000 }, source_timerange: { start: 0, duration: 5_200_000 }, speed: 1.3, clip: { scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } }, extra_material_refs: [] },
            { id: 'c2', material_id: 'v2', target_timerange: { start: 4_000_000, duration: 4_000_000 }, source_timerange: { start: 0, duration: 5_200_000 }, speed: 1.3, clip: { scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } }, extra_material_refs: [] },
            { id: 'c3', material_id: 'v3', target_timerange: { start: 8_000_000, duration: 4_000_000 }, source_timerange: { start: 0, duration: 5_200_000 }, speed: 1.3, clip: { scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } }, extra_material_refs: [] },
          ],
        },
        {
          type: 'text',
          segments: [
            { id: 's1', material_id: 't1', target_timerange: { start: 400_000, duration: 1_500_000 }, render_index: 6100 },
            { id: 's2', material_id: 't2', target_timerange: { start: 8_200_000, duration: 1_800_000 }, render_index: 6100 },
            { id: 's3', material_id: 't3', target_timerange: { start: 10_200_000, duration: 1_500_000 }, render_index: 6100 },
          ],
        },
      ],
      materials: {
        videos: [
          { id: 'v1', path: '/tmp/a.mp4', type: 'video' },
          { id: 'v2', path: '/tmp/b.mp4', type: 'video' },
          { id: 'v3', path: '/tmp/c.mp4', type: 'video' },
        ],
        texts: [
          { id: 't1', type: 'subtitle', content: JSON.stringify({ text: '冬天的干纹细纹，纯植物小分子油' }) },
          { id: 't2', type: 'subtitle', content: JSON.stringify({ text: '今天只要89块9' }) },
          { id: 't3', type: 'subtitle', content: JSON.stringify({ text: '每一个人补贴20块钱' }) },
        ],
        audios: [], audio_fades: [], effects: [], material_animations: [], speeds: [], text_templates: [], drafts: [],
      },
    },
    meta: { draft_materials: [{ type: 0, value: [] }], tm_duration: 0 },
  });

  const facts = {
    cover: { title: '奢润时光兰花油', subtitle: '纯植物小分子油', priceTag: '【89.9元】' },
    highlightEvents: [{ text: '纯植物小分子油', styleSlot: 'shock', sfx: 'pop', startMs: 600, endMs: 2_600, assetPath: '/tmp/b.mp4' }],
    priceEvents: [{ displayText: '¥89.9', startMs: 800, endMs: 3_200, assetPath: '/tmp/c.mp4' }],
    warnings: [],
  };
  const stagedAssets = {
    templateSetName: '12-超级给力',
    slotBlueprints: {
      shock: {
        templateId: 'tpl1', name: '注意', categoryName: '12-超级给力', templateFinalPath: '/tmp/tpl1',
        fontId: 'f1', fontFinalPath: '/tmp/f1.ttf', flowerId: 'fl1', flowerFinalPath: '/tmp/fl1',
        color: [1, 1, 0], fontSize: 15, italicDegree: 10, boldWidth: 0.008, origSize: [180, 88], innerScale: [3.2, 3.2], resources: [], anims: [],
      },
    },
    subtitleFont: { id: 'sf', finalPath: '/tmp/sf.ttf' },
    sticker: { finalPath: '/tmp/st.gif', name: 'st.gif', width: 200, height: 200 },
    flame: { finalPath: '/tmp/fl.png', name: 'fl.png', width: 720, height: 1280 },
    quote: { fontId: 'qf', fontFinalPath: '/tmp/qf.ttf', flowerId: 'qfl', flowerFinalPath: '/tmp/qfl' },
    bgm: { name: 'Funk', fileName: 'funk.m4a', finalPath: '/tmp/funk.m4a', durationUs: 40_000_000 },
    sfx: {
      hook: { name: 'hook', fileName: 'h.mp3', finalPath: '/tmp/h.mp3', durationUs: 600_000 },
      pop: { name: 'pop', fileName: 'p.mp3', finalPath: '/tmp/p.mp3', durationUs: 400_000 },
      swish: { name: 'swish', fileName: 'sw.mp3', finalPath: '/tmp/sw.mp3', durationUs: 400_000 },
      price: { name: 'price', fileName: 'pr.mp3', finalPath: '/tmp/pr.mp3', durationUs: 500_000 },
      urgency: { name: 'urgency', fileName: 'ur.mp3', finalPath: '/tmp/ur.mp3', durationUs: 500_000 },
    },
  };

  for (const presetName of /** @type {const} */ (['skill-viral', 'skill-editorial'])) {
    const preset = resolvePackagingPreset(presetName);
    const cards = buildVisualCardPlan({
      productName: '奢润时光兰花油',
      facts,
      highlightItems: [{ text: '纯植物小分子油', startUs: 3_461_538, durationUs: 1_538_462, cutIndex: 1 }],
      priceItems: [{ displayText: '¥89.9', startUs: 8_153_846, durationUs: 1_692_308, cutIndex: 2 }],
      subtitleItems: [{ text: '每一个人补贴20块钱' }],
      totalDurationUs: 12_000_000,
      preset,
    });
    assert.ok(cards.length >= 2);
    const visualCards = cards.map((c, idx) => ({ ...c, name: `card-${idx + 1}.png`, finalPath: `/tmp/card-${idx + 1}.png`, width: 420, height: 116 }));
    const draft = makeDraft();
    applyPackagingToJianyingDraft(draft, { facts, stagedAssets, visualCards, preset });

    const segs0 = draft.info.tracks[0].segments;
    assert.deepEqual(segs0.map(s => s.target_timerange.start), [0, 4_000_000, 8_000_000]);
    assert.ok(segs0[0].common_keyframes.some(k => k.property_type === 'KFTypeScaleX'));
    const cardTrack = draft.info.tracks.find(t => t.name === '视觉卡片 · 技能贴片');
    assert.ok(cardTrack && cardTrack.segments.length === visualCards.length);
    const bgmTrack = draft.info.tracks.find(t => t.type === 'audio' && t.name.startsWith('背景乐'));
    assert.ok(bgmTrack.segments[0].common_keyframes.some(k => k.property_type === 'KFTypeVolume'));
    const tags = deriveCoverTags(facts);
    assert.equal(tags.length, 3);
  }
});

test('applyDirectorCameraMotion & buildBgmDuckingKeyframes respect subtle defaults', () => {
  const segs = [{ target_timerange: { start: 0, duration: 1_000_000 }, clip: { scale: { x: 1, y: 1 } } }];
  applyDirectorCameraMotion(segs, { priceCutIndices: [], cameraStyle: 'subtle' });
  assert.ok(segs[0].common_keyframes.length === 2);
  assert.deepEqual(buildBgmDuckingKeyframes({ bgmDurationUs: 5_000_000, baseGain: 0.08, priceItems: [], preset: resolvePackagingPreset('default') }), []);
});
