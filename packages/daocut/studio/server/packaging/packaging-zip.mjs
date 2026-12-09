// @ts-check
/**
 * Central-Directory-safe ZIP extractor (supports data-descriptor entries) and recursive draft path rewriter
 * (including double-escaped stringified JSON inside Jianying `content` / `base_content` fields).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

/**
 * Locate End of Central Directory (0x06054b50) and extract every file cleanly into `destDir`.
 * @param {string} zipPath
 * @param {string} destDir
 */
export async function extractZipEntries(zipPath, destDir) {
  const buf = await readFile(zipPath);
  /** @type {Record<string, string>} */
  const jsonEntries = {};
  await mkdir(destDir, { recursive: true });

  let eocdOffset = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error(`无效 ZIP 文件（缺少 EOCD）：${zipPath}`);

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries && cdOffset + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localOff = buf.readUInt32LE(cdOffset + 42);
    const rawName = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const safeRel = rawName.split('/').filter(p => p && p !== '.' && p !== '..').join('/');
    if (!safeRel || rawName.endsWith('/')) continue;
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;

    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) continue;

    const payload = buf.subarray(dataStart, dataEnd);
    const outBytes = method === 8 ? inflateRawSync(payload) : payload;
    const outPath = join(destDir, safeRel);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, outBytes);
    if (safeRel.endsWith('.json')) jsonEntries[safeRel] = outBytes.toString('utf8');
  }
  return jsonEntries;
}

/**
 * Recursively rewrite path prefixes, including double-escaped JSON strings in `content` / `base_content`.
 * @param {any} value
 * @param {string} fromPrefix
 * @param {string} toPrefix
 * @returns {any}
 */
export function rewriteDraftPaths(value, fromPrefix, toPrefix) {
  if (!fromPrefix || fromPrefix === toPrefix) return value;
  const fromSlash = fromPrefix.replace(/\\/g, '/');
  const toSlash = toPrefix.replace(/\\/g, '/');
  const replaceStr = (/** @type {string} */ s) => s
    .split(fromPrefix).join(toPrefix)
    .split(fromSlash).join(toSlash);

  if (typeof value === 'string') {
    if (value.startsWith('{') && value.includes('"styles"')) {
      try {
        return JSON.stringify(rewriteDraftPaths(JSON.parse(value), fromPrefix, toPrefix));
      } catch {
        return replaceStr(value);
      }
    }
    return replaceStr(value);
  }
  if (Array.isArray(value)) return value.map(item => rewriteDraftPaths(item, fromPrefix, toPrefix));
  if (value && typeof value === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteDraftPaths(v, fromPrefix, toPrefix);
    return out;
  }
  return value;
}
