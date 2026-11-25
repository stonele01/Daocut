// @ts-check
/**
 * Lightweight FFmpeg start/mid/end keyframe visual tagger and transition continuity scorer.
 * Runs locally with zero image disk bloat and gracefully degrades to 'unavailable' on failure.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.mjs';
import { productSourcePath } from './product-transcription.mjs';

export const LIGHTWEIGHT_VISUAL_TAGS_VERSION = 'lightweight-visual-tags-v1';
const FRAME_W = 32;
const FRAME_H = 56;
const FRAME_BYTES = FRAME_W * FRAME_H;
const DEFAULT_TIMEOUT_MS = 6000;

const sha256 = (/** @type {unknown} */ value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

/**
 * @param {string} inputPath
 * @param {number} timeSec
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Buffer>}
 */
function execFfmpegFrame(inputPath, timeSec, opts = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal } = opts;
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      [
        '-nostdin', '-v', 'error',
        '-ss', timeSec.toFixed(3),
        '-i', inputPath,
        '-frames:v', '1',
        '-vf', `scale=${FRAME_W}:${FRAME_H},format=gray`,
        '-f', 'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 256 * 1024, timeout: timeoutMs, signal, windowsHide: true },
      (error, stdout) => {
        if (error || !Buffer.isBuffer(stdout) || stdout.length < FRAME_BYTES) {
          reject(error || new Error('Empty frame output'));
          return;
        }
        resolve(stdout.subarray(0, FRAME_BYTES));
      },
    );
  });
}

/**
 * Compute an 8x8 block gradient hash (16-hex char 64-bit signature) from a 32x56 grayscale frame.
 * @param {Buffer} buf
 */
function frameSignature(buf, width = FRAME_W, height = FRAME_H) {
  const cellW = Math.max(1, Math.floor(width / 8));
  const cellH = Math.max(1, Math.floor(height / 8));
  const blockMeans = [];
  for (let by = 0; by < 8; by++) {
    for (let bx = 0; bx < 8; bx++) {
      let sum = 0;
      let count = 0;
      for (let y = by * cellH; y < Math.min(height, (by + 1) * cellH); y++) {
        for (let x = bx * cellW; x < Math.min(width, (bx + 1) * cellW); x++) {
          sum += buf[y * width + x];
          count += 1;
        }
      }
      blockMeans.push(count ? sum / count : 0);
    }
  }
  const avg = blockMeans.reduce((s, v) => s + v, 0) / blockMeans.length;
  let bits = 0n;
  for (let i = 0; i < 64; i++) {
    if (blockMeans[i] >= avg) bits |= 1n << BigInt(i);
  }
  return bits.toString(16).padStart(16, '0');
}

/**
 * Measure edge gradient concentration in the central 50% vs outer border to estimate shot scale.
 * @param {Buffer} buf
 */
function centerEdgeRatio(buf, width = FRAME_W, height = FRAME_H) {
  const x0 = Math.floor(width * 0.25), x1 = Math.ceil(width * 0.75);
  const y0 = Math.floor(height * 0.25), y1 = Math.ceil(height * 0.75);
  let centerEnergy = 0, centerCount = 0;
  let totalEnergy = 0, totalCount = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const gx = Math.abs(buf[idx + 1] - buf[idx - 1]);
      const gy = Math.abs(buf[idx + width] - buf[idx - width]);
      const g = gx + gy;
      totalEnergy += g;
      totalCount += 1;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) {
        centerEnergy += g;
        centerCount += 1;
      }
    }
  }
  const avgCenter = centerCount ? centerEnergy / centerCount : 0;
  const avgTotal = totalCount ? totalEnergy / totalCount : 1;
  return avgTotal > 0 ? avgCenter / avgTotal : 1;
}

/**
 * @param {Buffer} a
 * @param {Buffer} b
 */
function meanAbsDiff(a, b) {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += Math.abs(a[i] - b[i]);
  return sum / (len * 255);
}

/**
 * Compute deterministic visual features from start, mid, and end raw grayscale frames.
 * @param {Buffer} startBuf
 * @param {Buffer} midBuf
 * @param {Buffer} endBuf
 * @param {number} [width]
 * @param {number} [height]
 */
export function computeFrameFeatures(startBuf, midBuf, endBuf, width = FRAME_W, height = FRAME_H) {
  const startSig = frameSignature(startBuf, width, height);
  const midSig = frameSignature(midBuf, width, height);
  const endSig = frameSignature(endBuf, width, height);
  const d1 = meanAbsDiff(startBuf, midBuf);
  const d2 = meanAbsDiff(midBuf, endBuf);
  const motionDelta = Number(((d1 + d2) / 2).toFixed(4));
  const closeupRatio = Number(centerEdgeRatio(midBuf, width, height).toFixed(3));
  const shotScale = closeupRatio >= 1.25 ? 'closeup' : closeupRatio >= 0.85 ? 'medium' : 'wide';
  const productCloseup = shotScale === 'closeup';
  const actionDemo = motionDelta >= 0.12 || productCloseup;
  return { startSig, midSig, endSig, motionDelta, closeupRatio, shotScale, productCloseup, actionDemo };
}

/**
 * Hamming similarity in [0, 1] between two 16-hex-char 64-bit signatures.
 * @param {string} hexA
 * @param {string} hexB
 */
export function signatureSimilarity(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || !/^[0-9a-f]{16}$/i.test(hexA) || !/^[0-9a-f]{16}$/i.test(hexB)) return 0.5;
  let diff = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let ones = 0;
  while (diff > 0n) {
    diff &= diff - 1n;
    ones += 1;
  }
  return (64 - ones) / 64;
}

/**
 * Extract lightweight start/mid/end visual tags for candidates, caching results under `<root>/.film/lightweight-visual-tags/`.
 * Fails open with `{ status: 'unavailable', tags: {} }` on any media/tool error.
 * @param {string} root
 * @param {{ id: string, assetPath: string, durationMs?: number }} source
 * @param {Array<{ id: string, startMs: number, endMs: number }>} candidates
 * @param {{ extractFrame?: (inputPath: string, timeSec: number, opts?: any) => Promise<Buffer>, concurrency?: number, signal?: AbortSignal, timeoutMs?: number }} [options]
 */
export async function extractLightweightVisualTags(root, source, candidates, options = {}) {
  if (!root || !source?.assetPath || !Array.isArray(candidates) || !candidates.length) {
    return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };
  }
  const extractFrame = options.extractFrame ?? execFfmpegFrame;
  const concurrency = Math.max(1, Math.min(6, options.concurrency ?? 3));
  let inputPath, info;
  try {
    inputPath = await productSourcePath(root, source.assetPath);
    info = await stat(inputPath);
    if (!info.isFile()) return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };
  } catch {
    return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };
  }

  const fingerprint = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  const spans = candidates.map((c) => ({ id: c.id, startMs: c.startMs, endMs: c.endMs }));
  const cacheKey = sha256({ version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, sourceId: source.id, fingerprint, spans });
  let cacheFile = null;
  try {
    const base = await realpath(root);
    const cacheDir = join(base, '.film', 'lightweight-visual-tags');
    cacheFile = join(cacheDir, `${cacheKey}.json`);
    const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
    if (cached?.version === LIGHTWEIGHT_VISUAL_TAGS_VERSION && cached.status === 'complete' && cached.tags) {
      return cached;
    }
  } catch { /* cache miss or unreadable; recompute */ }

  /** @type {Record<string, any>} */
  const validCandidates = candidates.filter((c) => Number.isFinite(c?.startMs) && Number.isFinite(c?.endMs) && c.endMs > c.startMs);
  if (!validCandidates.length) return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };
  /** @type {Record<string, any>} */
  const tags = {};
  let nextIdx = 0;
  let successCount = 0;
  const worker = async () => {
    while (nextIdx < validCandidates.length) {
      if (options.signal?.aborted) return;
      const c = validCandidates[nextIdx++];
      const durationMs = c.endMs - c.startMs;
      const tStart = (c.startMs + Math.min(80, durationMs * 0.15)) / 1000;
      const tMid = (c.startMs + durationMs * 0.5) / 1000;
      const tEnd = Math.max(c.startMs / 1000, (c.endMs - Math.min(80, durationMs * 0.15)) / 1000);
      try {
        const [f1, f2, f3] = await Promise.all([
          extractFrame(inputPath, tStart, { timeoutMs: options.timeoutMs, signal: options.signal }),
          extractFrame(inputPath, tMid, { timeoutMs: options.timeoutMs, signal: options.signal }),
          extractFrame(inputPath, tEnd, { timeoutMs: options.timeoutMs, signal: options.signal }),
        ]);
        tags[c.id] = {
          ...computeFrameFeatures(f1, f2, f3),
          sampleTimesMs: [Math.round(tStart * 1000), Math.round(tMid * 1000), Math.round(tEnd * 1000)],
        };
        successCount += 1;
      } catch {
        // Degrade gracefully per segment without interrupting text pipeline.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, validCandidates.length) }, worker));
  if (!successCount) return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };
  const isComplete = !options.signal?.aborted && successCount === validCandidates.length;
  const result = { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: isComplete ? 'complete' : 'partial', sourceId: source.id, tags };
  if (cacheFile && isComplete) {
    try {
      await mkdir(join(await realpath(root), '.film', 'lightweight-visual-tags'), { recursive: true });
      await writeAtomic(cacheFile, `${JSON.stringify(result)}\n`);
    } catch { /* non-fatal */ }
  }
  return result;
}

/**
 * Score transition smoothness [0, 100] between two consecutive clips based on timeline proximity,
 * boundary frame similarity, and shot-scale switching.
 * @param {{ startMs?: number, endMs?: number, sourceId?: string, visualTag?: any }} prev
 * @param {{ startMs?: number, endMs?: number, sourceId?: string, visualTag?: any }} next
 */
export function scoreVisualTransition(prev, next) {
  if (!prev || !next) return 75;
  let score = 60;
  const sameSource = !prev.sourceId || !next.sourceId || prev.sourceId === next.sourceId;
  const gapMs = sameSource && typeof prev.endMs === 'number' && Number.isFinite(prev.endMs) && typeof next.startMs === 'number' && Number.isFinite(next.startMs)
    ? next.startMs - prev.endMs
    : null;
  if (gapMs !== null && gapMs >= 0 && gapMs <= 4000) {
    score += 24;
  } else if (gapMs !== null && gapMs > 4000 && gapMs <= 15000) {
    score += 12;
  }
  const a = prev.visualTag;
  const b = next.visualTag;
  if (a && b) {
    const sim = signatureSimilarity(a.endSig, b.startSig);
    score += Math.round((sim - 0.5) * 32);
    if (a.shotScale && b.shotScale) {
      if (a.shotScale !== b.shotScale && (a.shotScale === 'closeup' || b.shotScale === 'closeup')) {
        // Cutting between host medium/wide shot and product closeup masks jump-cuts naturally.
        score += 10;
      } else if (a.shotScale === b.shotScale && sim < 0.45 && (gapMs === null || gapMs > 12000 || gapMs < 0)) {
        score -= 14;
      }
    }
  }
  return Math.max(0, Math.min(100, Math.round(score)));
}

/**
 * Compute average transition continuity score [0, 100] across a clip sequence.
 * @param {Array<{ startMs?: number, endMs?: number, sourceId?: string, visualTag?: any }>} clips
 */
export function scorePlanVisualContinuity(clips = []) {
  if (!Array.isArray(clips) || clips.length <= 1) return 85;
  let total = 0;
  for (let i = 1; i < clips.length; i++) {
    total += scoreVisualTransition(clips[i - 1], clips[i]);
  }
  return Math.round(total / (clips.length - 1));
}
