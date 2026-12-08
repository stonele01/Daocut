// @ts-check
/**
 * Visual keyframe tagger & Visual Payoff Lock:
 * - Supports DeepSeek-V4.1-Flash (`deepseek-flash`) multi-row collage visual review (`REF` + `#1..#4`).
 * - Provides 256x456 RGB local fallback classification when offline or VLM call fails.
 * - Verifies and extends visual payoff windows (`看上身/看这个型/看版型`) by 1.2s-2.5s (up to 5.5s total).
 * - Preserves deterministic 32x56 grayscale features (`computeFrameFeatures`) and disk caching.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.mjs';
import { productSourcePath } from './product-transcription.mjs';
import {
  detectVisualPayoffTrigger,
  isOffscreenAssistantCue,
  MAX_VISUAL_PAYOFF_CUT_MS,
} from './speech-granularity.mjs';

export const LIGHTWEIGHT_VISUAL_TAGS_VERSION = 'lightweight-visual-tags-v1';
const FRAME_W = 32;
const FRAME_H = 56;
const FRAME_BYTES = FRAME_W * FRAME_H;
export const RGB_FRAME_W = 256;
export const RGB_FRAME_H = 456;
const RGB_FRAME_BYTES = RGB_FRAME_W * RGB_FRAME_H * 3;
const DEFAULT_TIMEOUT_MS = 8000;
const BANNER_H = 26;

export const VLM_LABELS = Object.freeze([
  'closeup_showcase',
  'host_up_facing',
  'non_host_or_offscreen',
  'head_down_reject',
  'empty_shot',
]);
export const VLM_REJECT_LABELS = new Set(['non_host_or_offscreen', 'head_down_reject', 'empty_shot']);

const sha256 = (/** @type {unknown} */ value) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

/** @type {Record<string, number[]>} */
const FONT_5X7 = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  '#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  'A': [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'C': [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  'F': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  'H': [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  'M': [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  'O': [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'P': [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  'R': [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  'S': [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  'T': [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  'Y': [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
};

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
 * Extract a 256x456 RGB24 frame for VLM inspection and local color/skin analysis.
 * @param {string} inputPath
 * @param {number} timeSec
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Buffer>}
 */
export function extractRgbFrame(inputPath, timeSec, opts = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal } = opts;
  return new Promise((resolve, reject) => {
    execFile(
      'ffmpeg',
      [
        '-nostdin', '-v', 'error',
        '-ss', timeSec.toFixed(3),
        '-i', inputPath,
        '-frames:v', '1',
        '-vf', `scale=${RGB_FRAME_W}:${RGB_FRAME_H}:flags=bilinear,format=rgb24`,
        '-f', 'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 1024 * 1024, timeout: timeoutMs, signal, windowsHide: true },
      (error, stdout) => {
        if (error || !Buffer.isBuffer(stdout) || stdout.length < RGB_FRAME_BYTES) {
          reject(error || new Error('Empty RGB frame output'));
          return;
        }
        resolve(stdout.subarray(0, RGB_FRAME_BYTES));
      },
    );
  });
}

/**
 * Convert a 256x456 RGB24 buffer to a 32x56 grayscale buffer without invoking FFmpeg twice.
 * @param {Buffer} rgbBuf
 * @param {number} [srcW]
 * @param {number} [srcH]
 */
export function rgbToGray32x56(rgbBuf, srcW = RGB_FRAME_W, srcH = RGB_FRAME_H) {
  if (rgbBuf.length === FRAME_BYTES) return rgbBuf;
  const out = Buffer.allocUnsafe(FRAME_BYTES);
  const stepX = srcW / FRAME_W;
  const stepY = srcH / FRAME_H;
  for (let gy = 0; gy < FRAME_H; gy++) {
    const y0 = Math.floor(gy * stepY);
    const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * stepY));
    for (let gx = 0; gx < FRAME_W; gx++) {
      const x0 = Math.floor(gx * stepX);
      const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * stepX));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * srcW + x) * 3;
          sum += 0.299 * rgbBuf[idx] + 0.587 * rgbBuf[idx + 1] + 0.114 * rgbBuf[idx + 2];
          count += 1;
        }
      }
      out[gy * FRAME_W + gx] = Math.round(sum / Math.max(1, count));
    }
  }
  return out;
}

/**
 * Draw a crisp 2x-scaled 5x7 bitmap label inside a top banner strip on an RGB24 canvas.
 * @param {Buffer} canvas
 * @param {number} canvasW
 * @param {number} cellX
 * @param {number} cellY
 * @param {number} cellW
 * @param {string} label
 * @param {[number, number, number]} bg
 * @param {[number, number, number]} fg
 */
function drawCellBanner(canvas, canvasW, cellX, cellY, cellW, label, bg, fg) {
  for (let dy = 0; dy < BANNER_H; dy++) {
    const rowStart = ((cellY + dy) * canvasW + cellX) * 3;
    for (let dx = 0; dx < cellW; dx++) {
      const idx = rowStart + dx * 3;
      canvas[idx] = bg[0];
      canvas[idx + 1] = bg[1];
      canvas[idx + 2] = bg[2];
    }
  }
  const scale = 2;
  const upper = String(label ?? '').toUpperCase();
  let cursorX = cellX + 8;
  const startY = cellY + 6;
  for (const ch of upper) {
    if (cursorX + 6 * scale >= cellX + cellW) break;
    const glyph = FONT_5X7[ch] ?? FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits & (1 << (4 - col))) === 0) continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = cursorX + col * scale + sx;
            const py = startY + row * scale + sy;
            const idx = (py * canvasW + px) * 3;
            canvas[idx] = fg[0];
            canvas[idx + 1] = fg[1];
            canvas[idx + 2] = fg[2];
          }
        }
      }
    }
    cursorX += 6 * scale;
  }
}

/**
 * Build an RGB24 grid collage from rows of labeled RGB24 tiles (`RGB_FRAME_W x RGB_FRAME_H` each).
 * @param {Array<{ tiles: Array<{ label: string, rgb: Buffer, isRef?: boolean }> }>} rows
 */
export function buildLabeledCollageRgb(rows) {
  const maxCols = Math.max(1, ...rows.map((r) => r.tiles.length));
  const width = maxCols * RGB_FRAME_W;
  const height = rows.length * RGB_FRAME_H;
  const canvas = Buffer.alloc(width * height * 3, 24);
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const tiles = rows[rIdx].tiles;
    const baseY = rIdx * RGB_FRAME_H;
    for (let cIdx = 0; cIdx < tiles.length; cIdx++) {
      const tile = tiles[cIdx];
      const baseX = cIdx * RGB_FRAME_W;
      for (let y = 0; y < RGB_FRAME_H; y++) {
        const srcOff = y * RGB_FRAME_W * 3;
        const dstOff = ((baseY + y) * width + baseX) * 3;
        tile.rgb.copy(canvas, dstOff, srcOff, srcOff + RGB_FRAME_W * 3);
      }
      /** @type {[number, number, number]} */
      const bg = tile.isRef ? [22, 130, 62] : [20, 26, 36];
      drawCellBanner(canvas, width, baseX, baseY, RGB_FRAME_W, tile.label, bg, [255, 255, 255]);
    }
  }
  return { rgb: canvas, width, height };
}

/**
 * Encode raw RGB24 buffer to compact JPEG via FFmpeg pipe.
 * @param {Buffer} rgbBuf
 * @param {number} width
 * @param {number} height
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Buffer>}
 */
export function encodeContactSheetJpeg(rgbBuf, width, height, opts = {}) {
  const { timeoutMs = 15_000, signal } = opts;
  return new Promise((resolve, reject) => {
    const child = execFile(
      'ffmpeg',
      [
        '-nostdin', '-v', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`,
        '-i', 'pipe:0',
        '-frames:v', '1', '-q:v', '4',
        '-f', 'image2', '-vcodec', 'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, timeout: timeoutMs, signal, windowsHide: true },
      (error, stdout) => {
        if (error || !Buffer.isBuffer(stdout) || !stdout.length) {
          reject(error || new Error('Empty JPEG output'));
          return;
        }
        resolve(stdout);
      },
    );
    child.stdin?.end(rgbBuf);
  });
}

/**
 * Compute 64-bin 4x4x4 RGB torso histogram in y=[42%,66%], x=[25%,75%].
 * @param {Buffer} rgbBuf
 * @param {number} [w]
 * @param {number} [h]
 */
function torsoHistogram(rgbBuf, w = RGB_FRAME_W, h = RGB_FRAME_H) {
  const hist = new Float64Array(64);
  const x0 = Math.floor(w * 0.25), x1 = Math.ceil(w * 0.75);
  const y0 = Math.floor(h * 0.42), y1 = Math.ceil(h * 0.66);
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * w + x) * 3;
      const br = rgbBuf[idx] >> 6;
      const bg = rgbBuf[idx + 1] >> 6;
      const bb = rgbBuf[idx + 2] >> 6;
      hist[(br << 4) | (bg << 2) | bb] += 1;
      total += 1;
    }
  }
  if (total > 0) {
    for (let i = 0; i < 64; i++) hist[i] /= total;
  }
  return hist;
}

/** @param {Float64Array} a @param {Float64Array} b */
function histCosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const den = Math.sqrt(na * nb);
  return den > 1e-12 ? dot / den : 1;
}

/** @param {number} r @param {number} g @param {number} b */
function isSkinRgb(r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return y > 60 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

/** @param {Buffer} rgbBuf @param {number} [w] @param {number} [h] */
function bandSkinStats(rgbBuf, w = RGB_FRAME_W, h = RGB_FRAME_H) {
  /** @param {number} xStart @param {number} xEnd @param {number} yStart @param {number} yEnd */
  const measureBand = (xStart, xEnd, yStart, yEnd) => {
    let skin = 0, count = 0;
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * w + x) * 3;
        if (isSkinRgb(rgbBuf[idx], rgbBuf[idx + 1], rgbBuf[idx + 2])) skin += 1;
        count += 1;
      }
    }
    return count ? skin / count : 0;
  };
  return {
    topFaceSkin: measureBand(Math.floor(w * 0.22), Math.ceil(w * 0.78), Math.floor(h * 0.12), Math.ceil(h * 0.42)),
    wideUpperSkin: measureBand(Math.floor(w * 0.08), Math.ceil(w * 0.92), Math.floor(h * 0.12), Math.ceil(h * 0.58)),
    lowerHandSkin: measureBand(Math.floor(w * 0.10), Math.ceil(w * 0.90), Math.floor(h * 0.55), Math.ceil(h * 0.90)),
  };
}

/**
 * Offline 256x456 RGB fallback visual classifier when VLM is unavailable or fails.
 * @param {Buffer[]} rgbFrames
 * @param {any} grayFeat
 * @param {Float64Array | null} [refTorsoHist]
 */
export function classifyLocalRgbVisual(rgbFrames, grayFeat, refTorsoHist = null) {
  if (!Array.isArray(rgbFrames) || !rgbFrames.length || rgbFrames[0].length < RGB_FRAME_BYTES) {
    return {
      vlmLabel: grayFeat?.productCloseup ? 'closeup_showcase' : 'host_up_facing',
      visualReject: false,
      visualSource: 'local-rgb-fallback',
      visualReason: '仅灰阶几何兜底',
    };
  }
  const stats = rgbFrames.map((f) => bandSkinStats(f));
  const maxFaceSkin = Math.max(...stats.map((s) => s.topFaceSkin));
  const maxWideUpperSkin = Math.max(...stats.map((s) => s.wideUpperSkin));
  const avgHandSkin = stats.reduce((s, x) => s + x.lowerHandSkin, 0) / stats.length;
  const midHist = torsoHistogram(rgbFrames[Math.floor(rgbFrames.length / 2)]);
  const torsoSim = refTorsoHist ? histCosine(midHist, refTorsoHist) : 1;

  if (grayFeat?.shotScale === 'closeup' || (avgHandSkin >= 0.16 && maxFaceSkin < 0.05)) {
    return {
      vlmLabel: 'closeup_showcase',
      visualReject: false,
      visualSource: 'local-rgb-fallback',
      visualReason: '本地RGB判定为近景特写或手部涂抹/产品展示',
    };
  }
  if (refTorsoHist && torsoSim < 0.22 && maxFaceSkin >= 0.04) {
    return {
      vlmLabel: 'non_host_or_offscreen',
      visualReject: true,
      visualSource: 'local-rgb-fallback',
      visualReason: `本地RGB躯干直方图与基准主播差异过大(${torsoSim.toFixed(2)})`,
    };
  }
  if (maxFaceSkin < 0.032 && avgHandSkin < 0.12) {
    if (maxWideUpperSkin >= 0.032) {
      return {
        vlmLabel: 'host_up_facing',
        visualReject: false,
        visualSource: 'local-rgb-fallback',
        visualReason: '本地RGB检测到前倾或近景互动人脸/手势，未凭顶部窄框误判低头',
      };
    }
    return {
      vlmLabel: 'head_down_reject',
      visualReject: true,
      visualSource: 'local-rgb-fallback',
      visualReason: `本地RGB头部及上中区域均无正脸肤色占比(${maxFaceSkin.toFixed(3)})，判定为低头或未面向镜头`,
    };
  }
  return {
    vlmLabel: 'host_up_facing',
    visualReject: false,
    visualSource: 'local-rgb-fallback',
    visualReason: '本地RGB检测到正常正脸出镜',
  };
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
 * Select representative early/mid primary-speaker non-closeup frames as the `REF` host anchor.
 * @param {Array<{ id: string, startMs: number, endMs: number, details?: any }>} candidates
 * @param {Record<string, any>} grayTags
 */
function selectHostReferenceCandidate(candidates, grayTags) {
  const valid = candidates.filter((c) => {
    const t = grayTags[c.id];
    if (!t) return false;
    return c.details?.composition?.speakerRole !== 'offscreen_assistant';
  });
  if (!valid.length) return null;
  const maxEnd = Math.max(...valid.map((c) => c.endMs));
  const earlyMid = valid.filter((c) => c.startMs <= maxEnd * 0.65);
  const pool = earlyMid.length >= 2 ? earlyMid : valid;
  const nonCloseup = pool.filter((c) => grayTags[c.id]?.shotScale !== 'closeup');
  const peers = nonCloseup.length ? nonCloseup : pool;
  let best = peers[0];
  let bestSim = -1;
  for (const a of peers) {
    let sum = 0;
    for (const b of peers) {
      if (a === b) continue;
      sum += signatureSimilarity(grayTags[a.id].midSig, grayTags[b.id].midSig);
    }
    const avg = peers.length > 1 ? sum / (peers.length - 1) : 1;
    if (avg > bestSim) { bestSim = avg; best = a; }
  }
  return best;
}

/**
 * Group candidates sharing identical or near-identical source time spans (`<= toleranceMs` on both ends).
 * @param {Array<{ id: string, startMs: number, endMs: number }>} candidates
 * @param {number} [toleranceMs]
 */
function groupIdenticalIntervalCandidates(candidates, toleranceMs = 150) {
  /** @type {Array<{ rep: any, members: any[] }>} */
  const groups = [];
  for (const cand of candidates ?? []) {
    if (!cand || !Number.isFinite(cand.startMs) || !Number.isFinite(cand.endMs)) continue;
    const hit = groups.find(
      (g) => Math.abs(g.rep.startMs - cand.startMs) <= toleranceMs
        && Math.abs(g.rep.endMs - cand.endMs) <= toleranceMs,
    );
    if (hit) hit.members.push(cand);
    else groups.push({ rep: cand, members: [cand] });
  }
  return groups;
}

/**
 * Propagate visual verdicts (especially `visualReject: true` / `head_down_reject` / `non_host_or_offscreen`)
 * across all candidates sharing the same `[startMs, endMs]` interval so a role-split twin cannot slip past
 * a VLM rejection under another role tag.
 * @param {Array<{ id: string, startMs: number, endMs: number }>} candidates
 * @param {Record<string, any>} tags
 * @param {number} [toleranceMs]
 */
export function propagateIdenticalIntervalVisualVerdicts(candidates, tags, toleranceMs = 150) {
  if (!Array.isArray(candidates) || !tags || typeof tags !== 'object') return tags;
  const groups = groupIdenticalIntervalCandidates(candidates, toleranceMs);
  for (const { members } of groups) {
    if (members.length < 2) continue;
    const rejected = members
      .map((m) => tags[m.id])
      .find((t) => t && (t.visualReject === true || VLM_REJECT_LABELS.has(t.vlmLabel)));
    if (rejected) {
      for (const m of members) {
        tags[m.id] = {
          ...(tags[m.id] ?? {}),
          vlmLabel: rejected.vlmLabel,
          visualReject: true,
          ...(rejected.visualSource ? { visualSource: rejected.visualSource } : {}),
          ...(rejected.visualReason ? { visualReason: rejected.visualReason } : {}),
        };
      }
      continue;
    }
    const sourceTag = members
      .map((m) => tags[m.id])
      .find((t) => t && typeof t.vlmLabel === 'string');
    if (sourceTag) {
      for (const m of members) {
        const cur = tags[m.id] ?? {};
        if (!cur.vlmLabel) {
          tags[m.id] = {
            ...cur,
            vlmLabel: sourceTag.vlmLabel,
            visualReject: Boolean(sourceTag.visualReject),
            ...(sourceTag.visualSource ? { visualSource: sourceTag.visualSource } : {}),
            ...(sourceTag.visualReason ? { visualReason: sourceTag.visualReason } : {}),
            ...(sourceTag.vlmLabel === 'closeup_showcase'
              ? { productCloseup: true, actionDemo: true, shotScale: 'closeup' }
              : {}),
          };
        }
      }
    }
  }
  return tags;
}

const VLM_COLLAGE_SYSTEM_PROMPT = `你是电商直播切片视觉审片专家。输入一张拼图，每行 3 帧（S=开头、M=中段、E=结尾）：
- 最上方绿色标记为 REF 的行，是本场「主讲主播」的基准参考形象。
- 下方标记为 #1、#2... 的每一行是待审查的候选片段，输入 JSON 的 items 数组给出每行对应的台词文本。

请严格结合 REF 主播形象和每行 S/M/E 三帧画面，将每一行精确分类为以下 5 个 label 之一：
1. closeup_showcase：商品近景特写、手背涂抹/试用对比、瓶身/包装/面料纹理特写、清晰上手展示细节，或试穿模特穿戴本品主推色/版型上身展示配合主播讲解（合法高优保留）。
2. host_up_facing：画面人物与 REF 主讲主播为同一人，且有正脸抬头看镜头/面对观众正常互动讲解（合法放行）。
3. non_host_or_offscreen：出镜人明显换成了助播/另一位工作人员（非本品试穿展示模特配合镜头，而是助播在中帧(M)或整段接管镜头、独白垫话或旁侧闲置），或人物在镜头中全程闭嘴呆站未说话（说明当前说话声是场外画外音）（一票否决剔除，不得降级放行）。
4. head_down_reject：画面人物虽出镜，但在 S/M/E 三帧均全程埋头（只能看到头顶或发旋，双眼全程向下看台面、手机或手卡，完全不看镜头），才判为 head_down_reject；若主播仅前倾俯身靠近镜头、举手互动或三帧中任意一帧有抬头正脸看镜头互动，一律判为 host_up_facing 放行。
5. empty_shot：画面为空镜头/空沙发/纯背景道具/无人出镜，或中帧(M)主播明显已离场离开镜头仅剩空背景（一票否决剔除，不得降级放行）。

只返回 JSON：
{"results":[{"row":1,"label":"host_up_facing","reason":"简短客观视觉依据"}]}`;

const VLM_PAYOFF_SYSTEM_PROMPT = `你是电商直播画面兑现审片专家。主讲主播刚说了一句视觉引导台词（如“看这个型/看上身/看版型/看区别/看效果/摸一下/拉近看”）。
输入拼图包含：
- REF（绿标）：主讲主播基准形象
- CUR-E：当前台词结束瞬间帧
- F1/F2/F3：台词结束后紧随的 +0.6s / +1.5s / +2.4s 原片画面帧

请判断紧随窗口（F1/F2/F3）是否存在真实有效的商品上身/版型/试穿/近景特写展示动作（且不是全程低头看手机/看台面的废画面，也不是已切走换成无关助播）。
只返回 JSON：
{"payoffValid":true,"recommendedExtendMs":2000,"shotType":"upper_body_showcase","reason":"简短依据"}
recommendedExtendMs 必须在 1200 到 2500 之间；若无有效展示或人物低头/换人则 payoffValid 为 false。`;

/**
 * Extract start/mid/end visual tags for candidates, caching results under `<root>/.film/lightweight-visual-tags/`.
 * When `options.visionClient` is provided, performs DeepSeek-V4.1-Flash multi-row collage visual review with
 * local 256x456 RGB fallback on network/API failure.
 * Fails open with `{ status: 'unavailable', tags: {} }` on media errors.
 * @param {string} root
 * @param {{ id: string, assetPath: string, durationMs?: number }} source
 * @param {Array<{ id: string, startMs: number, endMs: number, text?: string, details?: any }>} candidates
 * @param {{
 *   extractFrame?: (inputPath: string, timeSec: number, opts?: any) => Promise<Buffer>,
 *   extractRgbFrame?: (inputPath: string, timeSec: number, opts?: any) => Promise<Buffer>,
 *   encodeCollage?: (rgb: Buffer, w: number, h: number, opts?: any) => Promise<Buffer>,
 *   visionClient?: (req: { system: string, input: string, images: Array<{ type: 'image', mimeType: string, data: string }> }) => Promise<any>,
 *   enableLocalRgbFallback?: boolean,
 *   concurrency?: number,
 *   vlmConcurrency?: number,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function extractLightweightVisualTags(root, source, candidates, options = {}) {
  if (!root || !source?.assetPath || !Array.isArray(candidates) || !candidates.length) {
    return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };
  }
  const hasVision = typeof options.visionClient === 'function';
  const useRgbPipeline = hasVision || options.enableLocalRgbFallback === true || typeof options.extractRgbFrame === 'function';
  const extractFrame = options.extractFrame ?? (useRgbPipeline ? (options.extractRgbFrame ?? extractRgbFrame) : execFfmpegFrame);
  const encodeCollage = options.encodeCollage ?? encodeContactSheetJpeg;
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 4));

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
  const cacheMode = hasVision ? 'deepseek-flash-v4' : options.enableLocalRgbFallback ? 'local-rgb-v4' : 'offline-v1';
  const cacheKey = sha256({ version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, cacheMode, sourceId: source.id, fingerprint, spans });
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

  /** @type {Array<{ id: string, startMs: number, endMs: number, text?: string, details?: any }>} */
  const validCandidates = candidates.filter((c) => Number.isFinite(c?.startMs) && Number.isFinite(c?.endMs) && c.endMs > c.startMs);
  if (!validCandidates.length) return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };

  /** @type {Record<string, any>} */
  const tags = {};
  /** @type {Map<string, Buffer[]>} */
  const rgbMap = new Map();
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
        const isRgb = f1.length >= RGB_FRAME_BYTES && f2.length >= RGB_FRAME_BYTES && f3.length >= RGB_FRAME_BYTES;
        const g1 = isRgb ? rgbToGray32x56(f1) : f1;
        const g2 = isRgb ? rgbToGray32x56(f2) : f2;
        const g3 = isRgb ? rgbToGray32x56(f3) : f3;
        tags[c.id] = {
          ...computeFrameFeatures(g1, g2, g3),
          sampleTimesMs: [Math.round(tStart * 1000), Math.round(tMid * 1000), Math.round(tEnd * 1000)],
        };
        if (isRgb) {
          rgbMap.set(c.id, [f1.subarray(0, RGB_FRAME_BYTES), f2.subarray(0, RGB_FRAME_BYTES), f3.subarray(0, RGB_FRAME_BYTES)]);
        }
        successCount += 1;
      } catch {
        // Degrade gracefully per segment without interrupting text pipeline.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, validCandidates.length) }, worker));
  if (!successCount) return { version: LIGHTWEIGHT_VISUAL_TAGS_VERSION, status: 'unavailable', tags: {} };

  // Run DeepSeek-V4.1-Flash collage classification or local 256x456 RGB fallback when enabled.
  if (useRgbPipeline && rgbMap.size > 0 && !options.signal?.aborted) {
    const refCand = selectHostReferenceCandidate(validCandidates, tags);
    const refRgb = refCand ? rgbMap.get(refCand.id) : null;
    const refTorsoHist = refRgb ? torsoHistogram(refRgb[1]) : null;
    const extractedList = validCandidates.filter((c) => rgbMap.has(c.id));
    // Deduplicate identical-interval twins so VLM classifies one representative per time window
    // and every role-split twin receives the exact same verdict.
    const twinGroups = groupIdenticalIntervalCandidates(extractedList, 150);
    const dedupList = twinGroups.map((g) => g.rep);
    const membersByRepId = new Map(twinGroups.map((g) => [g.rep.id, g.members]));

    /** @param {string} repId */
    const copyTagToMembers = (repId) => {
      const repTag = tags[repId];
      if (!repTag) return;
      for (const member of membersByRepId.get(repId) ?? []) {
        if (member.id === repId) continue;
        tags[member.id] = {
          ...tags[member.id],
          vlmLabel: repTag.vlmLabel,
          visualReject: Boolean(repTag.visualReject),
          ...(repTag.visualSource ? { visualSource: repTag.visualSource } : {}),
          ...(repTag.visualReason ? { visualReason: repTag.visualReason } : {}),
          ...(repTag.vlmLabel === 'closeup_showcase'
            ? { productCloseup: true, actionDemo: true, shotScale: 'closeup' }
            : {}),
        };
      }
    };

    if (typeof options.visionClient === 'function') {
      const visionClient = options.visionClient;
      const batchSize = 4;
      /** @type {Array<typeof dedupList>} */
      const batches = [];
      for (let i = 0; i < dedupList.length; i += batchSize) {
        batches.push(dedupList.slice(i, i + batchSize));
      }
      const vlmConcurrency = Math.max(1, Math.min(4, options.vlmConcurrency ?? 4));
      let batchCursor = 0;
      const vlmWorker = async () => {
        while (batchCursor < batches.length) {
          if (options.signal?.aborted) return;
          const batch = batches[batchCursor++];
          /** @type {Array<{ tiles: Array<{ label: string, rgb: Buffer, isRef?: boolean }> }>} */
          const rows = [];
          if (refRgb) {
            rows.push({
              tiles: [
                { label: 'REF-S', rgb: refRgb[0], isRef: true },
                { label: 'REF-M', rgb: refRgb[1], isRef: true },
                { label: 'REF-E', rgb: refRgb[2], isRef: true },
              ],
            });
          }
          batch.forEach((cand, idx) => {
            const frames = rgbMap.get(cand.id) ?? [];
            if (frames.length < 3) return;
            const rowNum = idx + 1;
            rows.push({
              tiles: [
                { label: `#${rowNum} S`, rgb: frames[0] },
                { label: `#${rowNum} M`, rgb: frames[1] },
                { label: `#${rowNum} E`, rgb: frames[2] },
              ],
            });
          });
          try {
            const collage = buildLabeledCollageRgb(rows);
            const jpegBuf = await encodeCollage(collage.rgb, collage.width, collage.height, { signal: options.signal });
            const itemsMeta = batch.map((cand, idx) => ({
              row: idx + 1,
              text: String(cand.text ?? ''),
              durationMs: cand.endMs - cand.startMs,
            }));
            const parsed = await visionClient({
              system: VLM_COLLAGE_SYSTEM_PROMPT,
              input: JSON.stringify({ hasReferenceRow: Boolean(refRgb), items: itemsMeta }),
              images: [{ type: 'image', mimeType: 'image/jpeg', data: jpegBuf.toString('base64') }],
            });
            if (!parsed) throw new Error('vision_empty_response');
            const byRow = new Map();
            for (const entry of Array.isArray(parsed?.results) ? parsed.results : []) {
              if (Number.isInteger(entry?.row) && VLM_LABELS.includes(entry?.label)) {
                byRow.set(entry.row, entry);
              }
            }
            for (let idx = 0; idx < batch.length; idx++) {
              const cand = batch[idx];
              const hit = byRow.get(idx + 1);
              if (hit) {
                const isReject = VLM_REJECT_LABELS.has(hit.label);
                tags[cand.id] = {
                  ...tags[cand.id],
                  vlmLabel: hit.label,
                  visualReject: isReject,
                  visualSource: 'deepseek-flash',
                  visualReason: typeof hit.reason === 'string' ? hit.reason : '',
                  ...(hit.label === 'closeup_showcase' ? { productCloseup: true, actionDemo: true, shotScale: 'closeup' } : {}),
                };
              } else {
                const fb = classifyLocalRgbVisual(rgbMap.get(cand.id) ?? [], tags[cand.id], refTorsoHist);
                tags[cand.id] = { ...tags[cand.id], ...fb };
              }
              copyTagToMembers(cand.id);
            }
          } catch {
            // Fall back cleanly to local 256x456 RGB classifier on VLM failure/rate-limit.
            for (const cand of batch) {
              const fb = classifyLocalRgbVisual(rgbMap.get(cand.id) ?? [], tags[cand.id], refTorsoHist);
              tags[cand.id] = { ...tags[cand.id], ...fb };
              copyTagToMembers(cand.id);
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(vlmConcurrency, batches.length) }, vlmWorker));
    } else {
      for (const cand of dedupList) {
        const fb = classifyLocalRgbVisual(rgbMap.get(cand.id) ?? [], tags[cand.id], refTorsoHist);
        tags[cand.id] = { ...tags[cand.id], ...fb };
        copyTagToMembers(cand.id);
      }
    }
    const fallbackRejectReps = dedupList.filter(
      (cand) => tags[cand.id]?.visualSource === 'local-rgb-fallback' && tags[cand.id]?.vlmLabel === 'head_down_reject',
    );
    if (fallbackRejectReps.length) {
      const hasAnyFaceBaseline = dedupList.some((cand) => (rgbMap.get(cand.id) ?? []).some((f) => bandSkinStats(f).topFaceSkin >= 0.032));
      if (!hasAnyFaceBaseline) {
        for (const cand of fallbackRejectReps) {
          tags[cand.id] = {
            ...tags[cand.id],
            vlmLabel: 'host_up_facing',
            visualReject: false,
            visualSource: 'local-rgb-fallback',
            visualReason: '离线RGB未检测到全片人脸基线，保守放行',
          };
          copyTagToMembers(cand.id);
        }
      }
    }
  }

  propagateIdenticalIntervalVisualVerdicts(validCandidates, tags, 150);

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
 * Verify and physically extend visual payoff promise segments (e.g. "看上身 / 看这个型 / 看版型")
 * into the immediately following 0.5s-3.5s display window (total cut duration up to 5.5s).
 * Writes audited `details.granularity.visualPayoff` so `isVerifiedPhysicalCut` continues to validate.
 * @param {string} root
 * @param {{ id: string, assetPath: string, durationMs?: number }} source
 * @param {Array<any>} candidates
 * @param {{
 *   cues?: Array<{ startMs: number, endMs: number, text?: string, speaker?: string, acousticMismatch?: boolean }>,
 *   speakerStats?: any,
 *   lightVisualTags?: Record<string, any>,
 *   scopeEndMs?: number,
 *   extractRgbFrame?: (inputPath: string, timeSec: number, opts?: any) => Promise<Buffer>,
 *   encodeCollage?: (rgb: Buffer, w: number, h: number, opts?: any) => Promise<Buffer>,
 *   visionClient?: (req: { system: string, input: string, images: Array<{ type: 'image', mimeType: string, data: string }> }) => Promise<any>,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} [options]
 */
export async function applyVisualPayoffExtensions(root, source, candidates, options = {}) {
  /** @type {Array<any>} */
  const extensions = [];
  if (!root || !source?.assetPath || !Array.isArray(candidates) || !candidates.length) {
    return { extensions };
  }
  let inputPath;
  try {
    inputPath = await productSourcePath(root, source.assetPath);
    const info = await stat(inputPath);
    if (!info.isFile()) return { extensions };
  } catch {
    return { extensions };
  }

  const getRgb = options.extractRgbFrame ?? extractRgbFrame;
  const encodeCollage = options.encodeCollage ?? encodeContactSheetJpeg;
  const lightTags = options.lightVisualTags ?? {};
  const scopeEndMs = Number.isFinite(options.scopeEndMs)
    ? Number(options.scopeEndMs)
    : Number.isFinite(source.durationMs)
      ? Number(source.durationMs)
      : Number.MAX_SAFE_INTEGER;
  const cues = Array.isArray(options.cues) ? options.cues : [];

  const nonRejected = candidates.filter((c) => {
    const tag = lightTags[c.id] ?? c.details?.visualTag;
    return c.details?.composition?.speakerRole !== 'offscreen_assistant'
      && tag?.visualReject !== true
      && !VLM_REJECT_LABELS.has(tag?.vlmLabel);
  });
  const refCand = selectHostReferenceCandidate(nonRejected, lightTags);
  let refRgb = null;
  if (refCand) {
    try {
      const refMidSec = (refCand.startMs + (refCand.endMs - refCand.startMs) * 0.5) / 1000;
      refRgb = await getRgb(inputPath, refMidSec, { timeoutMs: options.timeoutMs, signal: options.signal });
    } catch { /* non-fatal */ }
  }
  const refTorsoHist = refRgb && refRgb.length >= RGB_FRAME_BYTES ? torsoHistogram(refRgb) : null;

  for (const cand of nonRejected) {
    if (options.signal?.aborted) break;
    const trigger = detectVisualPayoffTrigger(cand.text);
    if (!trigger.hasVisualPayoffTrigger) continue;
    if (cand.details?.granularity?.visualPayoff) continue;

    // Never extend across an assistant utterance or beyond MAX_VISUAL_PAYOFF_CUT_MS.
    const nextAssistantCue = cues.find((cue) => cue.startMs >= cand.endMs && isOffscreenAssistantCue(cue, options.speakerStats));
    const assistantCapMs = nextAssistantCue ? nextAssistantCue.startMs : Number.MAX_SAFE_INTEGER;
    const capEndMs = Math.min(scopeEndMs, assistantCapMs, cand.endMs + 2500, cand.startMs + MAX_VISUAL_PAYOFF_CUT_MS);
    const availableMs = capEndMs - cand.endMs;
    if (availableMs < 1200) continue;

    const probeOffsets = [600, 1500, 2400];
    const probeTimesMs = probeOffsets
      .map((off) => cand.endMs + off)
      .filter((t) => t <= capEndMs - 50);
    if (!probeTimesMs.length) probeTimesMs.push(Math.min(capEndMs - 50, cand.endMs + Math.floor(availableMs / 2)));

    try {
      const curEndSec = Math.max(0, (cand.endMs - 60) / 1000);
      const curEndRgb = await getRgb(inputPath, curEndSec, { timeoutMs: options.timeoutMs, signal: options.signal });
      const followRgbs = await Promise.all(
        probeTimesMs.map((ms) => getRgb(inputPath, ms / 1000, { timeoutMs: options.timeoutMs, signal: options.signal })),
      );

      let payoffValid = false;
      let recommendedExtendMs = 2000;
      let shotType = 'visual_showcase';
      let reason = '';
      let visualSource = 'local-rgb-fallback';

      if (typeof options.visionClient === 'function') {
        try {
          const tiles = [];
          if (refRgb) tiles.push({ label: 'REF', rgb: refRgb, isRef: true });
          tiles.push({ label: 'CUR-E', rgb: curEndRgb });
          followRgbs.forEach((rgb, idx) => {
            const deltaSec = ((probeTimesMs[idx] - cand.endMs) / 1000).toFixed(1);
            tiles.push({ label: `F${idx + 1}+${deltaSec}`, rgb });
          });
          const collage = buildLabeledCollageRgb([{ tiles }]);
          const jpeg = await encodeCollage(collage.rgb, collage.width, collage.height, { signal: options.signal });
          const parsed = await options.visionClient({
            system: VLM_PAYOFF_SYSTEM_PROMPT,
            input: JSON.stringify({
              spokenText: cand.text,
              triggerPhrase: trigger.matchedPhrase,
              baseDurationMs: cand.endMs - cand.startMs,
              maxExtendMs: Math.min(2500, availableMs),
              probeOffsetsMs: probeTimesMs.map((t) => t - cand.endMs),
            }),
            images: [{ type: 'image', mimeType: 'image/jpeg', data: jpeg.toString('base64') }],
          });
          if (typeof parsed?.payoffValid === 'boolean') {
            payoffValid = parsed.payoffValid;
            recommendedExtendMs = Number.isFinite(Number(parsed.recommendedExtendMs)) ? Number(parsed.recommendedExtendMs) : 2000;
            shotType = typeof parsed.shotType === 'string' && parsed.shotType.trim() ? parsed.shotType.trim() : 'visual_showcase';
            reason = typeof parsed.reason === 'string' ? parsed.reason : '';
            visualSource = 'deepseek-flash';
          }
        } catch {
          // Fall back to local RGB verification below
        }
      }

      if (visualSource !== 'deepseek-flash') {
        const gStart = rgbToGray32x56(curEndRgb);
        const gMid = rgbToGray32x56(followRgbs[Math.floor(followRgbs.length / 2)]);
        const gEnd = rgbToGray32x56(followRgbs[followRgbs.length - 1]);
        const feat = computeFrameFeatures(gStart, gMid, gEnd);
        const cls = classifyLocalRgbVisual(followRgbs, feat, refTorsoHist);
        payoffValid = !cls.visualReject && cls.vlmLabel === 'closeup_showcase';
        recommendedExtendMs = Math.min(2200, availableMs);
        shotType = cls.vlmLabel;
        reason = cls.visualReason;
      }

      if (!payoffValid) continue;
      let extensionMs = Math.max(1200, Math.min(2500, Math.round(recommendedExtendMs), availableMs));
      const newEndMs = cand.endMs + extensionMs;
      if ((newEndMs - cand.startMs) > MAX_VISUAL_PAYOFF_CUT_MS || extensionMs < 1200) continue;

      const baseEndMs = cand.endMs;
      cand.endMs = newEndMs;
      cand.details ??= {};
      cand.details.granularity ??= {};
      cand.details.granularity.visualPayoff = {
        triggerPhrase: trigger.matchedPhrase,
        baseEndMs,
        extendedEndMs: newEndMs,
        extensionMs,
        shotType,
        reason,
        source: visualSource,
      };
      if (cand.details.composition) {
        cand.details.composition.actionProtected = true;
        cand.details.composition.visualPayoffExtended = true;
      }
      if (lightTags[cand.id]) {
        lightTags[cand.id] = {
          ...lightTags[cand.id],
          actionDemo: true,
          visualPayoffExtended: true,
          ...(shotType === 'closeup_showcase' ? { productCloseup: true } : {}),
        };
      }
      if (cand.details.visualTag) {
        cand.details.visualTag = {
          ...cand.details.visualTag,
          actionDemo: true,
          visualPayoffExtended: true,
        };
      }
      extensions.push({
        candidateId: cand.id,
        text: cand.text,
        triggerPhrase: trigger.matchedPhrase,
        startMs: cand.startMs,
        baseEndMs,
        extendedEndMs: newEndMs,
        extensionMs,
        shotType,
        reason,
        source: visualSource,
      });
    } catch {
      // Fail open on individual segment frame extraction error.
    }
  }

  return { extensions };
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
