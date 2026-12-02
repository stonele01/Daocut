import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isClipProxyUrl,
  resolveSrcTransitionReconnect,
  shouldAutoPlayMedia,
  shouldRestartFromStart,
} from './source-preview-playback.ts';

test('isClipProxyUrl detects film-clip query parameter accurately', () => {
  assert.equal(isClipProxyUrl('/api/projects/p1/media?path=live.mp4&film-clip=610,645'), true);
  assert.equal(isClipProxyUrl('/api/projects/p1/media?path=live.mp4'), false);
  assert.equal(isClipProxyUrl(''), false);
});

test('scrub clearing preview range preserves position across clip-proxy -> full-source reload', () => {
  const reconnect = resolveSrcTransitionReconnect({
    prevSrc: '/api/projects/p1/media?path=live.mp4&film-clip=610,645',
    nextSrc: '/api/projects/p1/media?path=live.mp4',
    nextClipRange: null,
    preserveTimeSec: 412.5,
    desiredPlaying: false,
    isSameSeekCommand: false,
  });
  assert.deepEqual(reconnect, { time: 412.5, resume: false });

  // After dragging, autoPlay stays false while paused (until Space toggles)
  assert.equal(shouldAutoPlayMedia({
    hasMatchingSeekRequest: false,
    hasInteracted: true,
    desiredPlaying: false,
  }), false);
});

test('proxy-to-full transition with a brand-new SourceTimeline seek uses pendingSeekTimeSec instead of stale clock', () => {
  const reconnect = resolveSrcTransitionReconnect({
    prevSrc: '/api/projects/p1/media?path=live.mp4&film-clip=610,645',
    nextSrc: '/api/projects/p1/media?path=live.mp4',
    nextClipRange: null,
    preserveTimeSec: 615,
    desiredPlaying: false,
    isSameSeekCommand: false,
    pendingSeekTimeSec: 920,
  });
  assert.deepEqual(reconnect, { time: 920, resume: false });
});

test('shouldRestartFromStart never resets clip proxy or pending scrub/seek back to 00:00', () => {
  // Pending scrub or unapplied seek must not be wiped to 0 on Space
  assert.equal(shouldRestartFromStart({
    range: null,
    ended: false,
    currentTime: 30,
    duration: 30,
    readyState: 4,
    hasPendingSeekOrScrub: true,
    isClipProxy: false,
  }), false);

  // Proxy clip without range (about to switch back to full video) must not seek(0)
  assert.equal(shouldRestartFromStart({
    range: null,
    ended: true,
    currentTime: 645,
    duration: 645,
    readyState: 4,
    hasPendingSeekOrScrub: false,
    isClipProxy: true,
  }), false);

  // Unloaded metadata (readyState 0) must not seek(0)
  assert.equal(shouldRestartFromStart({
    range: null,
    ended: false,
    currentTime: 0,
    duration: 0,
    readyState: 0,
    hasPendingSeekOrScrub: false,
    isClipProxy: false,
  }), false);

  // Only true end of full loaded video restarts from 0
  assert.equal(shouldRestartFromStart({
    range: null,
    ended: false,
    currentTime: 119.96,
    duration: 120,
    readyState: 4,
    hasPendingSeekOrScrub: false,
    isClipProxy: false,
  }), true);
});
