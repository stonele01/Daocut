export interface ClipRange {
  startMs: number;
  endMs: number;
  label?: string;
}

export interface PlaybackReconnectState {
  time: number;
  resume: boolean;
}

export function isClipProxyUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url, 'http://localhost').searchParams.has('film-clip');
  } catch {
    return url.includes('film-clip=');
  }
}

export function resolveSrcTransitionReconnect(params: {
  prevSrc: string;
  nextSrc: string;
  nextClipRange: ClipRange | null;
  preserveTimeSec: number;
  desiredPlaying: boolean;
  isSameSeekCommand: boolean;
  pendingSeekTimeSec?: number | null;
}): PlaybackReconnectState | null {
  const {
    prevSrc,
    nextSrc,
    nextClipRange,
    preserveTimeSec,
    desiredPlaying,
    isSameSeekCommand,
    pendingSeekTimeSec,
  } = params;
  const clampedPreserve = Number.isFinite(preserveTimeSec) ? Math.max(0, preserveTimeSec) : 0;

  if (nextClipRange && isSameSeekCommand) {
    return {
      time: Math.max(nextClipRange.startMs / 1000, Math.min(clampedPreserve, nextClipRange.endMs / 1000)),
      resume: desiredPlaying,
    };
  }

  if (isClipProxyUrl(prevSrc) && !isClipProxyUrl(nextSrc)) {
    const target = Number.isFinite(pendingSeekTimeSec) && pendingSeekTimeSec != null
      ? Math.max(0, pendingSeekTimeSec)
      : clampedPreserve;
    return {
      time: target,
      resume: desiredPlaying,
    };
  }

  return null;
}

export function shouldRestartFromStart(params: {
  range: ClipRange | null;
  ended: boolean;
  currentTime: number;
  duration: number;
  readyState: number;
  hasPendingSeekOrScrub: boolean;
  isClipProxy: boolean;
}): boolean {
  const { range, ended, currentTime, duration, readyState, hasPendingSeekOrScrub, isClipProxy } = params;
  if (range || hasPendingSeekOrScrub || isClipProxy) return false;
  if (readyState < 1 || !Number.isFinite(duration) || duration <= 0) return false;
  return ended || currentTime >= duration - 0.05;
}

export function shouldAutoPlayMedia(params: {
  hasMatchingSeekRequest: boolean;
  hasInteracted: boolean;
  desiredPlaying: boolean;
}): boolean {
  const { hasMatchingSeekRequest, hasInteracted, desiredPlaying } = params;
  if (hasInteracted) return desiredPlaying;
  return !hasMatchingSeekRequest;
}
