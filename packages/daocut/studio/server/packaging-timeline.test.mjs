import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMainTrackClock,
  mapSourceSpanToMainTrack,
  planAudioTracks,
  planStickerTrack,
  resolveSubtitleDucking,
} from './packaging/packaging-timeline.mjs';

test('buildMainTrackClock derives exact calibrated 37,866,666 us clock and clamps BGM & full sticker', () => {
  // Simulate 0.2.107 jianyingDraft() calibrated Track 0 where cut #3 shortened by 1 frame (37.866666s total)
  const draftInfo = {
    fps: 30,
    duration: 37_866_666,
    materials: { videos: [{ id: 'v1', path: '/tmp/src.mp4' }] },
    tracks: [{
      type: 'video',
      segments: [
        { material_id: 'v1', speed: 1.3, target_timerange: { start: 0, duration: 10_000_000 }, source_timerange: { start: 0, duration: 13_000_000 } },
        { material_id: 'v1', speed: 1.3, target_timerange: { start: 10_000_000, duration: 15_000_000 }, source_timerange: { start: 20_000_000, duration: 19_500_000 } },
        { material_id: 'v1', speed: 1.3, target_timerange: { start: 25_000_000, duration: 12_866_666 }, source_timerange: { start: 50_000_000, duration: 16_726_666 } },
      ],
    }],
  };

  const clock = buildMainTrackClock(draftInfo);
  assert.equal(clock.totalDurationUs, 37_866_666);
  assert.equal(clock.cuts.length, 3);

  // Full-duration sticker strictly matches 37,866,666 us (never hardcoded 37.9s)
  const sticker = planStickerTrack({ totalDurationUs: clock.totalDurationUs, mode: 'full' });
  assert.deepEqual(sticker, [{ startUs: 0, durationUs: 37_866_666 }]);

  // Source span near end of cut #3 maps at 1.3x and clamps strictly inside cut #3 end
  const mappedPrice = mapSourceSpanToMainTrack({ startMs: 62_000, endMs: 68_000 }, clock.cuts, clock.fps);
  assert.equal(mappedPrice.length, 1);
  assert.equal(mappedPrice[0].endUs, 37_866_666);
  assert.ok(mappedPrice[0].startUs > 34_000_000 && mappedPrice[0].startUs < mappedPrice[0].endUs);

  // BGM and SFX clamp inside cut boundaries & 37,866,666 us total
  const audio = planAudioTracks({
    totalDurationUs: clock.totalDurationUs,
    highlightItems: [{ startUs: 9_800_000, durationUs: 1_200_000, cutEndUs: 10_000_000, sfx: 'pop' }],
    priceItems: [{ startUs: 37_500_000, durationUs: 366_666, cutEndUs: 37_866_666 }],
    bgmDurationUs: 145_000_000,
    sfxDurationsUs: { pop: 339_000, ding: 758_000 },
  });
  assert.equal(audio.bgm?.durationUs, 37_866_666);
  assert.equal(audio.bgm?.sourceStartUs, 6_000_000);
  assert.equal(audio.sfx.length, 2);
  // Pop SFX at 9.8s in cut #1 (ends at 10.0s) is clamped to <= 200,000 us so it never bleeds into cut #2!
  assert.equal(audio.sfx[0].durationUs, 200_000);
  // Ding SFX at 37.5s is clamped to 366,666 us so it never exceeds totalDurationUs
  assert.equal(audio.sfx[1].durationUs, 366_666);
});

test('buildMainTrackClock maps rebased selected-*.mp4 snapshots via planClips without double speed division', () => {
  const draftInfo = {
    fps: 30,
    duration: 5_000_000,
    materials: { videos: [{ id: 'v1', path: '/tmp/selected-1.mp4' }] },
    tracks: [{
      type: 'video',
      segments: [
        { material_id: 'v1', speed: 1.3, target_timerange: { start: 0, duration: 5_000_000 }, source_timerange: { start: 0, duration: 6_500_000 } },
      ],
    }],
  };
  const planClips = [{ startMs: 40_000, endMs: 46_500, assetPath: 'assets/live.mp4' }];
  const clock = buildMainTrackClock(draftInfo, undefined, planClips);
  const mapped = mapSourceSpanToMainTrack({ startMs: 41_300, endMs: 43_900, assetPath: 'assets/live.mp4' }, clock.cuts, 30);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].startUs, 1_000_000);
  assert.equal(mapped[0].endUs, 3_000_000);
});

test('resolveSubtitleDucking drops redundant fancy-covered subtitles but keeps condition and adjacent cues', () => {
  const subs = [
    { startUs: 0, durationUs: 433_333, text: '因为有的时候' },
    { startUs: 433_333, durationUs: 1_666_667, text: '冬天的干纹细纹' },
    { startUs: 5_400_000, durationUs: 566_667, text: '我们用的是' },
    { startUs: 5_966_667, durationUs: 1_466_666, text: '纯植物小分子油' },
    { startUs: 34_766_667, durationUs: 1_000_000, text: '所有打‘体验’的人' },
    { startUs: 35_766_667, durationUs: 866_666, text: '今天只要89块9' },
    { startUs: 36_633_333, durationUs: 1_266_667, text: '每一个人补贴20块钱' },
  ];
  const highlights = [
    { startUs: 433_333, durationUs: 1_666_667, text: '冬天的干纹细纹' },
    { startUs: 5_966_667, durationUs: 1_466_666, text: '纯植物小分子油' },
  ];
  const prices = [{ startUs: 35_766_667, durationUs: 866_666 }];

  const result = resolveSubtitleDucking(subs, highlights, prices);
  assert.deepEqual(result.map(r => r.text), [
    '因为有的时候',
    '我们用的是',
    '所有打‘体验’的人',
    '每一个人补贴20块钱',
  ]);

  // Also test combined condition+price cue trimming
  const combined = resolveSubtitleDucking(
    [{ startUs: 34_700_000, durationUs: 1_800_000, text: '所有打体验的人今天只要89块9' }],
    [],
    [{ startUs: 35_600_000, durationUs: 900_000 }],
  );
  assert.equal(combined.length, 1);
  assert.equal(combined[0].text, '所有打体验的人');
  assert.equal(combined[0].startUs + combined[0].durationUs, 35_600_000);
});
