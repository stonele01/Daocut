import { createHash } from 'node:crypto';
import { inspectAudioSeams, resolveAudioSeams } from './transcription-seams.mjs';
// Audio windows are independent of text/model windows. All persisted times are source milliseconds.
export const AUDIO_SEGMENT_POLICY = { version: 'audio-window-v1', targetMs: 20 * 60_000, overlapMs: 10_000 };
export const LONG_AUDIO_SEGMENT_POLICY = { version: 'audio-window-v2', targetMs: 235 * 60_000, overlapMs: 10_000 };
export const KNOWN_AUDIO_SEGMENT_POLICIES = [AUDIO_SEGMENT_POLICY, LONG_AUDIO_SEGMENT_POLICY];

const FINGERPRINT_KEYS = new Set(['size', 'mtimeMs', 'ctimeMs', 'path']);

export function audioSegmentFingerprint(sourceInput) {
  if (!sourceInput || typeof sourceInput !== 'object') return null;
  const { size, mtimeMs, ctimeMs, path } = sourceInput;
  if (!Number.isFinite(size) || !Number.isFinite(mtimeMs) || !Number.isFinite(ctimeMs) || typeof path !== 'string' || !path) return null;
  const picked = {};
  for (const key of Object.keys(sourceInput)) {
    if (FINGERPRINT_KEYS.has(key)) picked[key] = sourceInput[key];
  }
  return picked;
}

export function audioSegmentManifestIdentity({ source, fingerprint, plan, policy, modelTag, audio = 'mp3-16k-mono-32k' }) {
  const cleanFingerprint = audioSegmentFingerprint(fingerprint);
  if (!source?.id || !source?.assetPath || !cleanFingerprint || !Array.isArray(plan)) return null;
  return createHash('sha256').update(JSON.stringify({
    sourceId: source.id,
    assetPath: source.assetPath,
    fingerprint: cleanFingerprint,
    durationMs: source.durationMs,
    plan,
    policyVersion: policy?.version || AUDIO_SEGMENT_POLICY.version,
    model: modelTag,
    audio,
  })).digest('hex');
}

export function matchesAudioSegmentManifest(manifest, { source, fingerprint, plan, policy, modelTag, requireActiveSegment = false }) {
  const expectedIdentity = audioSegmentManifestIdentity({ source, fingerprint, plan, policy, modelTag });
  if (!expectedIdentity || !manifest || manifest.version !== 1 || manifest.identity !== expectedIdentity) return false;
  if (manifest.sourceId !== source.id || manifest.durationMs !== source.durationMs) return false;
  if (!Array.isArray(manifest.segments) || manifest.segments.length !== plan.length) return false;
  if (!manifest.segments.every((s, i) => ['idle', 'pending', 'complete'].includes(s?.status)
    && ['id', 'startMs', 'endMs', 'coreStartMs', 'coreEndMs'].every(field => s[field] === plan[i][field]))) return false;
  if (requireActiveSegment && !manifest.segments.some(s => s.status === 'complete' || s.status === 'pending')) return false;
  return true;
}

export function resolveAudioSegmentPolicy({ asrConfig, tosConfigured = false } = {}) {
  const mode = asrConfig?.mode === 'flash' ? 'flash' : 'standard';
  if (mode === 'standard' && tosConfigured === true) return LONG_AUDIO_SEGMENT_POLICY;
  return AUDIO_SEGMENT_POLICY;
}

export function planAudioSegments(durationMs, { targetMs = AUDIO_SEGMENT_POLICY.targetMs, overlapMs = AUDIO_SEGMENT_POLICY.overlapMs } = {}) {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(targetMs) || targetMs <= 0 || !Number.isFinite(overlapMs) || overlapMs < 0 || overlapMs >= targetMs) throw new Error('Invalid audio segmentation policy.');
  const segments = [];
  for (let at = 0; at < durationMs; at += targetMs) {
    const end = Math.min(durationMs, at + targetMs);
    segments.push({ id: `audio-${segments.length + 1}`, coreStartMs: at, coreEndMs: end, startMs: Math.max(0, at - overlapMs / 2), endMs: Math.min(durationMs, end + overlapMs / 2) });
  }
  return segments;
}

export function validateTranscriptCues(cues, durationMs = Infinity) {
  if (!Array.isArray(cues) || !cues.length || cues.some((c, i) => !c || typeof c.text !== 'string' || !c.text.trim() || !Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.startMs < 0 || c.startMs >= c.endMs || c.endMs > durationMs || (i && c.startMs < cues[i - 1].startMs))) throw new Error('Transcription has no valid sentence timestamps; sentence-level location is unavailable.');
  return cues;
}

/** Assemble validated absolute timestamps; raw provider segments remain available for optional correction. */
export function mergeAudioSegments(segments, durationMs) {
  return mergeAudioTranscript(segments, durationMs).cues;
}

export function mergeAudioTranscript(segments, durationMs) {
  const inspection = inspectAudioSeams(segments, durationMs);
  return { cues: resolveAudioSeams(inspection, {}), words: inspection.words };
}
