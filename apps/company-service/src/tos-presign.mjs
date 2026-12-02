import { createHash, createHmac, randomUUID } from 'node:crypto';

export const DEFAULT_TOS_ENDPOINT = 'tos-s3-cn-beijing.volces.com';
export const DEFAULT_TOS_REGION = 'cn-beijing';
export const DEFAULT_TOS_PREFIX = 'daocut-asr-temp/';
export const TOS_PUT_TTL_SECONDS = 900;
export const TOS_GET_TTL_SECONDS = 4 * 3600;
export const TOS_DELETE_TTL_SECONDS = 6 * 3600;

const ALLOWED_AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a']);

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hmacSha256(key, value) {
  return createHmac('sha256', key).update(value).digest();
}

export function formatAmzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export function maskSecretValue(value) {
  const raw = String(value || '');
  if (!raw) return '';
  if (raw.length <= 8) return `${raw.slice(0, 2)}****`;
  return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
}

export function normalizeTosEndpoint(raw) {
  return String(raw ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
}

export function normalizeTosPrefix(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!cleaned) return '';
  return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
}

export function validateTosConfigFields(input, existing = null) {
  const endpoint = input.tosEndpoint !== undefined ? normalizeTosEndpoint(input.tosEndpoint) : normalizeTosEndpoint(existing?.tosEndpoint ?? '');
  const region = input.tosRegion !== undefined ? String(input.tosRegion ?? '').trim() : String(existing?.tosRegion ?? '').trim();
  const bucket = input.tosBucket !== undefined ? String(input.tosBucket ?? '').trim().toLowerCase() : String(existing?.tosBucket ?? '').trim().toLowerCase();
  const prefix = input.tosPrefix !== undefined ? normalizeTosPrefix(input.tosPrefix) : normalizeTosPrefix(existing?.tosPrefix ?? '');
  const clearCredentials = input.tosClearCredentials === true;
  const nextAk = clearCredentials ? '' : (input.tosAccessKeyId !== undefined && String(input.tosAccessKeyId).trim() ? String(input.tosAccessKeyId).trim() : String(existing?.tosAccessKeyId ?? '').trim());
  const nextSk = clearCredentials ? '' : (input.tosSecretAccessKey !== undefined && String(input.tosSecretAccessKey).trim() ? String(input.tosSecretAccessKey).trim() : String(existing?.tosSecretAccessKey ?? '').trim());
  if (input.tosEnabled !== undefined && typeof input.tosEnabled !== 'boolean') {
    throw new Error('TOS 启用状态必须为布尔值');
  }
  const enabled = input.tosEnabled !== undefined ? input.tosEnabled : Boolean(existing?.tosEnabled);

  if (endpoint && !/^[a-zA-Z0-9.-]{3,128}$/.test(endpoint)) throw new Error('TOS Endpoint 格式不正确，应为类似 tos-s3-cn-beijing.volces.com 的域名');
  if (region && !/^[a-z0-9-]{2,32}$/.test(region)) throw new Error('TOS Region 格式不正确，例如 cn-beijing');
  if (bucket && !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('TOS Bucket 名称格式不正确');
  if (prefix && (prefix.includes('..') || prefix.length > 128 || !/^[a-zA-Z0-9._/-]+$/.test(prefix))) throw new Error('TOS 对象前缀仅支持字母、数字、点、下划线、短横线和斜杠');
  if ((nextAk && /\s/.test(nextAk)) || nextAk.length > 128) throw new Error('AccessKey ID 格式不正确');
  if ((nextSk && /\s/.test(nextSk)) || nextSk.length > 256) throw new Error('SecretAccessKey 格式不正确');

  const effectiveEndpoint = endpoint || (enabled ? DEFAULT_TOS_ENDPOINT : '');
  const effectiveRegion = region || (enabled ? DEFAULT_TOS_REGION : '');
  const configured = Boolean(effectiveEndpoint && effectiveRegion && bucket && nextAk && nextSk);
  if (enabled && !configured) {
    throw new Error('启用 TOS 长音频直传需完整填写 Endpoint、Region、Bucket 及 AccessKey / SecretKey');
  }

  return {
    tosEnabled: enabled,
    tosEndpoint: effectiveEndpoint,
    tosRegion: effectiveRegion,
    tosBucket: bucket,
    tosPrefix: prefix,
    tosAccessKeyId: nextAk,
    tosSecretAccessKey: nextSk,
    tosConfigured: enabled && configured,
  };
}

export function presignS3Url({
  method,
  endpoint,
  region,
  bucket,
  key,
  accessKeyId,
  secretAccessKey,
  expiresSeconds = 900,
  now = new Date(),
}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const cleanEndpoint = normalizeTosEndpoint(endpoint);
  const cleanKey = String(key || '').replace(/^\/+/, '');
  if (!cleanEndpoint || !region || !bucket || !cleanKey || !accessKeyId || !secretAccessKey) {
    throw new Error('缺少 TOS S3 预签名所需参数');
  }
  const host = `${bucket}.${cleanEndpoint}`;
  const canonicalUri = `/${cleanKey.split('/').map(encodeRfc3986).join('/')}`;
  const { amzDate, dateStamp } = formatAmzDate(now);
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const ttl = Math.max(1, Math.min(7 * 24 * 3600, Math.floor(Number(expiresSeconds) || 900)));

  const queryParams = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(ttl)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  const canonicalQuery = queryParams
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = `${upperMethod}\n${canonicalUri}\n${canonicalQuery}\nhost:${host}\n\nhost\nUNSIGNED-PAYLOAD`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function createAsrAudioPresignSet(credentials, { contentType = 'audio/mpeg', ext = 'mp3', userId = 'user', now = new Date() } = {}) {
  const endpoint = normalizeTosEndpoint(credentials?.tosEndpoint) || DEFAULT_TOS_ENDPOINT;
  const region = String(credentials?.tosRegion || '').trim() || DEFAULT_TOS_REGION;
  const bucket = String(credentials?.tosBucket || '').trim().toLowerCase();
  const prefix = normalizeTosPrefix(credentials?.tosPrefix ?? DEFAULT_TOS_PREFIX);
  const accessKeyId = String(credentials?.tosAccessKeyId || '').trim();
  const secretAccessKey = String(credentials?.tosSecretAccessKey || '').trim();
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('TOS 凭证或存储桶未完整配置');
  }
  const safeExt = ALLOWED_AUDIO_EXTS.has(String(ext || '').toLowerCase()) ? String(ext).toLowerCase() : 'mp3';
  const safeUser = String(userId || 'user').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'user';
  const { dateStamp } = formatAmzDate(now);
  const objectKey = `${prefix}${dateStamp}/${safeUser}/${randomUUID()}.${safeExt}`;
  const resolvedType = typeof contentType === 'string' && /^audio\/[a-z0-9.+-]+$/i.test(contentType.trim()) ? contentType.trim() : 'audio/mpeg';

  const base = { endpoint, region, bucket, key: objectKey, accessKeyId, secretAccessKey, now };
  return {
    objectKey,
    contentType: resolvedType,
    headers: { 'content-type': resolvedType },
    putUrl: presignS3Url({ ...base, method: 'PUT', expiresSeconds: TOS_PUT_TTL_SECONDS }),
    getUrl: presignS3Url({ ...base, method: 'GET', expiresSeconds: TOS_GET_TTL_SECONDS }),
    deleteUrl: presignS3Url({ ...base, method: 'DELETE', expiresSeconds: TOS_DELETE_TTL_SECONDS }),
    expiresAt: new Date(now.getTime() + TOS_GET_TTL_SECONDS * 1000).toISOString(),
  };
}

export async function testTosBucketAccess(credentials, { fetchImpl = fetch, now = new Date() } = {}) {
  const endpoint = normalizeTosEndpoint(credentials?.tosEndpoint) || DEFAULT_TOS_ENDPOINT;
  const region = String(credentials?.tosRegion || '').trim() || DEFAULT_TOS_REGION;
  const bucket = String(credentials?.tosBucket || '').trim().toLowerCase();
  const prefix = normalizeTosPrefix(credentials?.tosPrefix ?? DEFAULT_TOS_PREFIX);
  const accessKeyId = String(credentials?.tosAccessKeyId || '').trim();
  const secretAccessKey = String(credentials?.tosSecretAccessKey || '').trim();
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('请先完整填写 TOS 存储桶名称和 AccessKey / SecretKey');
  }
  const probeKey = `${prefix}healthcheck/${randomUUID()}.txt`;
  const base = { endpoint, region, bucket, key: probeKey, accessKeyId, secretAccessKey, expiresSeconds: 120, now };
  const putUrl = presignS3Url({ ...base, method: 'PUT' });
  const getUrl = presignS3Url({ ...base, method: 'GET' });
  const deleteUrl = presignS3Url({ ...base, method: 'DELETE' });

  let primaryError = null;
  try {
    const putRes = await fetchImpl(putUrl, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'daocut-tos-probe' });
    if (!putRes.ok) {
      primaryError = new Error(`TOS 写入探针失败（HTTP ${putRes.status}），请检查桶名、Endpoint、Region 或 PutObject 权限`);
    } else {
      const getRes = await fetchImpl(getUrl, { method: 'GET' });
      if (!getRes.ok || (await getRes.text()) !== 'daocut-tos-probe') {
        primaryError = new Error(`TOS 读取探针失败（HTTP ${getRes.status}），请检查 GetObject 权限`);
      }
    }
  } catch (error) {
    primaryError = error instanceof Error ? error : new Error('TOS 读写探针失败，请检查权限或网络连接');
  } finally {
    try {
      const delRes = await fetchImpl(deleteUrl, { method: 'DELETE' });
      if (!delRes.ok && !primaryError) {
        primaryError = new Error(`TOS 清理探针失败（HTTP ${delRes.status}），请检查 DeleteObject 权限`);
      }
    } catch (error) {
      if (!primaryError) {
        primaryError = error instanceof Error ? error : new Error('TOS 清理探针失败，请检查 DeleteObject 权限');
      }
    }
  }
  if (primaryError) throw primaryError;

  return {
    endpoint,
    region,
    bucket,
    prefix,
    checkedAt: new Date().toISOString(),
  };
}
