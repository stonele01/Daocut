// @ts-check
/** Doubao recorded-speech recognition with the person's Volcengine Speech API key. */
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { billedBy, needed, noBalance, serviceUrl, sleep } from './common.mjs';

const NAME = 'Doubao';
export const DOUBAO_FLASH_MODEL = 'volc.bigasr.auc_turbo';
export const DOUBAO_FLASH_ENDPOINT = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash';
export const DOUBAO_STANDARD_MODEL = 'volc.seedasr.auc';
export const DOUBAO_STANDARD_SUBMIT_ENDPOINT = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit';
export const DOUBAO_STANDARD_QUERY_ENDPOINT = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/query';
const STANDARD_TIMEOUT_MS = 60 * 60_000;
const STANDARD_FAST_POLL_WINDOW_MS = 60_000;
const STANDARD_FAST_POLL_INTERVAL_MS = 5_000;
const STANDARD_SLOW_POLL_INTERVAL_MS = 12_000;
const AUDIO_FORMATS = new Set(['wav', 'ogg', 'mp3', 'm4a']);

/**
 * Parse hotword strings or arrays into a clean deduplicated list (max 100).
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseHotwords(raw) {
  const parts = Array.isArray(raw)
    ? raw.flatMap((item) => typeof item === 'string' ? item.split(/[\r\n,;，；]+/u) : [])
    : typeof raw === 'string' ? raw.split(/[\r\n,;，；]+/u) : [];
  const seen = new Set();
  for (const part of parts) {
    const clean = part.trim();
    if (clean && clean.length <= 64) seen.add(clean);
    if (seen.size >= 100) break;
  }
  return [...seen];
}

/**
 * Resolve Flash vs Standard 2.0 configuration with strict backward compatibility ('flash' default).
 * @param {any} [options]
 */
export function resolveDoubaoAsrConfig(options = {}) {
  const mode = options?.mode === 'standard' || options?.doubaoMode === 'standard' || options?.doubaoAsrMode === 'standard'
    ? 'standard'
    : 'flash';
  const rawId = typeof options?.resourceId === 'string' ? options.resourceId
    : typeof options?.doubaoResourceId === 'string' ? options.doubaoResourceId
    : typeof options?.doubaoAsrResourceId === 'string' ? options.doubaoAsrResourceId
    : '';
  const trimmedId = rawId.trim();
  const enableEmotion = Boolean(options?.enableEmotion ?? options?.doubaoEnableEmotion ?? options?.doubaoAsrEnableEmotion);
  const hotwords = parseHotwords(options?.hotwords ?? options?.doubaoHotwords ?? options?.doubaoAsrHotwords);
  if (mode === 'standard') {
    const resourceId = trimmedId && trimmedId !== DOUBAO_FLASH_MODEL ? trimmedId : DOUBAO_STANDARD_MODEL;
    const submitEndpoint = serviceUrl('DOUBAO_SUBMIT', options?.submitEndpoint || DOUBAO_STANDARD_SUBMIT_ENDPOINT);
    const queryEndpoint = serviceUrl('DOUBAO_QUERY', options?.queryEndpoint || DOUBAO_STANDARD_QUERY_ENDPOINT);
    return {
      mode: /** @type {const} */ ('standard'),
      resourceId,
      model: resourceId,
      endpoint: submitEndpoint,
      submitEndpoint,
      queryEndpoint,
      enableEmotion,
      hotwords,
    };
  }
  const resourceId = trimmedId && trimmedId !== DOUBAO_STANDARD_MODEL ? trimmedId : DOUBAO_FLASH_MODEL;
  const endpoint = serviceUrl('DOUBAO', options?.endpoint || DOUBAO_FLASH_ENDPOINT);
  return {
    mode: /** @type {const} */ ('flash'),
    resourceId,
    model: resourceId,
    endpoint,
    submitEndpoint: endpoint,
    queryEndpoint: null,
    enableEmotion,
    hotwords,
  };
}

/** Detect audio format suffix without re-encoding already-extracted audio.
 * @param {string} src @param {Buffer} bytes @param {unknown} [explicit] */
function detectAudioFormat(src, bytes, explicit) {
  if (typeof explicit === 'string') {
    const clean = explicit.trim().replace(/^\./, '').toLowerCase();
    if (AUDIO_FORMATS.has(clean)) return clean;
  }
  const suffix = extname(String(src || '')).slice(1).toLowerCase();
  if (AUDIO_FORMATS.has(suffix)) return suffix;
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'm4a';
  return 'mp3';
}

/** Keep the complete JSON response, except any echoed request secrets. The archive receives its own copy.
 * @param {unknown} value @param {string[]} secrets @returns {unknown} */
function archivedBody(value, secrets) {
  if (typeof value === 'string') return secrets.filter(Boolean).reduce((text, secret) => text.split(secret).join('[redacted]'), value);
  if (Array.isArray(value)) return value.map(item => archivedBody(item, secrets));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [String(archivedBody(key, secrets)), archivedBody(item, secrets)]));
  return value;
}

/** @param {{ httpStatus?: number, status?: string | null, requestId: string }} info */
function flashQuotaError({ httpStatus, status, requestId }) {
  const detail = [httpStatus === 429 ? 'HTTP 429' : httpStatus ? `HTTP ${httpStatus}` : '', status ? `状态码 ${status}` : ''].filter(Boolean).join(' · ');
  return Object.assign(
    new Error(`豆包录音转写极速版并发或免费额度已耗尽（${detail || '429/45000292'}）。管理员可在公司网页后台或设置中切换至「标准版 2.0（volc.seedasr.auc）」后重试；本次请求编号：${requestId}。`),
    { code: 'DOUBAO_FLASH_QUOTA_EXHAUSTED', diagnostic: `极速版额度耗尽或限流（${detail || '45000292'}），建议切换至标准版 2.0` },
  );
}

/** Extract optional Seed-ASR 2.0 emotion / paralinguistic additions from an utterance.
 * @param {any} line */
function parseUtteranceAdditions(line) {
  const raw = line?.additions;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const emotion = typeof raw.emotion === 'string' && raw.emotion.trim() ? raw.emotion.trim().toLowerCase() : '';
  const rawEvents = Array.isArray(raw.events) ? raw.events
    : Array.isArray(raw.paralinguistic) ? raw.paralinguistic
    : Array.isArray(raw.sound_events) ? raw.sound_events : [];
  const events = [...new Set(rawEvents.map((/** @type {any} */ item) => typeof item === 'string' ? item.trim().toLowerCase() : typeof item?.type === 'string' ? item.type.trim().toLowerCase() : '').filter(Boolean))];
  const speechRate = Number.isFinite(Number(raw.speech_rate)) ? Number(raw.speech_rate) : undefined;
  const additions = {};
  if (emotion) additions.emotion = emotion;
  if (events.length) additions.events = events;
  if (speechRate !== undefined) additions.speechRate = speechRate;
  return {
    ...(emotion ? { emotion } : {}),
    ...(events.length ? { events } : {}),
    ...(Object.keys(additions).length ? { additions } : {}),
  };
}

/** Convert only actual service timestamps, in milliseconds, to Daocut words in seconds.
 * @param {any} body @param {string | null} status @param {{ allowUtteranceFallback?: boolean }} [options] */
export function doubaoResult(body, status, options = {}) {
  if (status !== '20000000') throw new Error('Doubao did not report recognition success. Check Speech service access and balance. Not retried.');
  const result = body?.result;
  if (!result || typeof result.text !== 'string' || !Array.isArray(result.utterances)) throw new Error('Doubao returned no transcript or utterance timestamps.');
  const words = [];
  const rawWords = [];
  const cues = [];
  let cuesValid = result.utterances.length > 0;
  let previousCue = -1;
  const duration = body?.audio_info?.duration;
  let previous = -1;
  for (const line of result.utterances) {
    const lineCueValid = !(typeof line?.text !== 'string' || !line.text.trim() || !Number.isFinite(line.start_time) || !Number.isFinite(line.end_time) || line.start_time < 0 || line.end_time <= line.start_time || line.start_time < previousCue || (typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && line.end_time > duration + 150));
    if (!lineCueValid) cuesValid = false;
    else {
      cues.push({ text: line.text, startMs: line.start_time, endMs: line.end_time, ...parseUtteranceAdditions(line) });
      previousCue = line.start_time;
    }
    if (!Array.isArray(line?.words)) {
      if (line?.words === undefined && lineCueValid) {
        const start = line.start_time / 1000, end = line.end_time / 1000;
        if (start >= previous) {
          words.push({ token: line.text.trim(), start, end });
          previous = start;
          continue;
        }
      }
      throw new Error('Doubao returned no word timestamps.');
    }
    if (!line.words.length && options?.allowUtteranceFallback && lineCueValid) {
      const start = line.start_time / 1000, end = line.end_time / 1000;
      if (start >= previous) {
        words.push({ token: line.text.trim(), start, end });
        previous = start;
        continue;
      }
    }
    for (const w of line.words) {
      rawWords.push(w);
      if (!w || typeof w.text !== 'string' || !w.text.trim()) continue;
      if (typeof w.start_time !== 'number' || typeof w.end_time !== 'number') throw new Error('Doubao returned nonnumeric timestamps.');
      const start = w.start_time / 1000, end = w.end_time / 1000;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start < previous
        || (typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && w.end_time > duration + 150)) throw new Error('Doubao returned invalid or out-of-range word timestamps.');
      words.push({ token: w.text, start, end });
      previous = start;
    }
  }
  // ITN can turn spoken words into numbers or symbols in result.text. Keep both service outputs as returned.
  if (!words.length) throw new Error('Doubao returned no word timestamps.');
  return { text: result.text, words, rawWords, cues: cuesValid ? cues : null };
}

/** @param {() => Promise<Response>} send @param {any} ctx @param {string} requestId @param {string} phaseLabel */
async function postWithReconnect(send, ctx, requestId, phaseLabel) {
  for (let attempt = 0; ; attempt++) {
    try { return await send(); }
    catch (cause) {
      const failure = /** @type {{ cause?: { code?: string }, name?: string } | null} */ (cause);
      const code = failure?.cause?.code ?? '';
      const beforeConnection = ['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
      if (attempt === 0 && beforeConnection && !ctx.signal.aborted) continue;
      const diagnostic = beforeConnection ? `连接服务失败（${code}）` : ctx.signal.aborted ? '客户端中止请求' : failure?.name === 'TimeoutError' ? '等待服务响应超时' : '网络请求中断' + (code === 'ECONNRESET' ? '（连接被重置）' : '');
      throw Object.assign(new Error(`Doubao ${phaseLabel}was interrupted or timed out and may have charged. Check the console before retrying. Request id: ${requestId}. Not retried.`), { diagnostic });
    }
  }
}

/** @param {Record<string, unknown>} args @param {any} ctx @param {ReturnType<typeof resolveDoubaoAsrConfig>} config @param {string} src @param {Buffer} bytes @param {string} audioFormat @param {string} requestId */
async function runStandard(args, ctx, config, src, bytes, audioFormat, requestId) {
  const timeoutMs = Number.isFinite(ctx?.timeoutMs) && ctx.timeoutMs > 0 ? ctx.timeoutMs : STANDARD_TIMEOUT_MS;
  const fastMs = Number.isFinite(ctx?.fastPollIntervalMs) && ctx.fastPollIntervalMs > 0 ? ctx.fastPollIntervalMs : STANDARD_FAST_POLL_INTERVAL_MS;
  const slowMs = Number.isFinite(ctx?.slowPollIntervalMs) && ctx.slowPollIntervalMs > 0 ? ctx.slowPollIntervalMs : STANDARD_SLOW_POLL_INTERVAL_MS;
  const fastWindowMs = Number.isFinite(ctx?.fastPollWindowMs) && ctx.fastPollWindowMs >= 0 ? ctx.fastPollWindowMs : STANDARD_FAST_POLL_WINDOW_MS;
  const secrets = [ctx.key, bytes.toString('base64')];
  const baseHeaders = {
    'Content-Type': 'application/json',
    'X-Api-Key': ctx.key,
    'X-Api-Resource-Id': config.resourceId,
    'X-Api-Request-Id': requestId,
  };
  const submitRes = await postWithReconnect(() => fetch(config.submitEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(180_000)]),
    headers: { ...baseHeaders, 'X-Api-Sequence': '-1' },
    body: JSON.stringify({
      user: { uid: 'daocut-local' },
      audio: { data: bytes.toString('base64'), format: audioFormat },
      request: {
        model_name: 'bigmodel', enable_itn: true, enable_punc: true, enable_ddc: false, show_utterances: true,
        ...(config.enableEmotion ? { enable_emotion_detection: true } : {}),
        ...(config.hotwords?.length ? { corpus: { context: JSON.stringify({ hotwords: config.hotwords }) } } : {}),
      },
    }),
  }), ctx, requestId, 'standard submit ');

  const submitStatus = submitRes.headers.get('X-Api-Status-Code');
  const submitMessage = submitRes.headers.get('X-Api-Message') || '';
  if (!submitRes.ok) {
    if (submitRes.status === 402) throw Object.assign(noBalance(NAME), { diagnostic: '服务返回 HTTP 402（余额或计费问题）' });
    throw Object.assign(new Error(`Doubao Standard 2.0 submit HTTP ${submitRes.status}${submitMessage ? ` (${submitMessage})` : ''}. Request id: ${requestId}. Not retried.`), { diagnostic: `标准版 2.0 提交返回 HTTP ${submitRes.status}` });
  }
  if (submitStatus !== '20000000') {
    throw Object.assign(new Error(`Doubao Standard 2.0 submit returned status ${submitStatus || 'unknown'}${submitMessage ? ` (${submitMessage})` : ''}. Request id: ${requestId}. Not retried.`), { diagnostic: `标准版 2.0 提交未受理（${submitStatus || '未知状态'}）` });
  }

  const queryEndpoint = config.queryEndpoint ?? DOUBAO_STANDARD_QUERY_ENDPOINT;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  for (;;) {
    const elapsed = Date.now() - startedAt;
    const waitMs = elapsed < fastWindowMs ? fastMs : slowMs;
    await sleep(Math.min(waitMs, Math.max(1, deadline - Date.now())), ctx.signal);
    const queryRes = await postWithReconnect(() => fetch(queryEndpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(60_000)]),
      headers: baseHeaders,
      body: '{}',
    }), ctx, requestId, 'standard query ');
    const queryStatus = queryRes.headers.get('X-Api-Status-Code');
    const queryMessage = queryRes.headers.get('X-Api-Message') || '';
    if (!queryRes.ok) {
      if (queryRes.status === 402) throw Object.assign(noBalance(NAME), { diagnostic: '服务返回 HTTP 402（余额或计费问题）' });
      throw Object.assign(new Error(`Doubao Standard 2.0 query HTTP ${queryRes.status}${queryMessage ? ` (${queryMessage})` : ''}. Request id: ${requestId}. Not retried.`), { diagnostic: `标准版 2.0 查询返回 HTTP ${queryRes.status}` });
    }
    if (queryStatus === '20000001' || queryStatus === '20000002') {
      if (Date.now() >= deadline) {
        throw Object.assign(new Error(`豆包标准版 2.0 轮询超时（已超过 ${Math.round(timeoutMs / 60_000)} 分钟）；任务已提交，请在控制台核查。请求编号：${requestId}。`), { diagnostic: '标准版 2.0 轮询超时（60 分钟上限）' });
      }
      continue;
    }
    let body;
    try { body = await queryRes.json(); }
    catch {
      throw Object.assign(new Error(`Doubao response could not be read and may have charged. Check the console before retrying. Request id: ${requestId}. Not retried.`), { diagnostic: '标准版 2.0 查询回包未能完整读取' });
    }
    if (ctx.onResponse && body !== undefined) {
      await ctx.onResponse({
        provider: 'doubao', model: config.resourceId, requestId, httpStatus: queryRes.status,
        serviceStatus: /** @type {string | null} */ (archivedBody(queryStatus, secrets)),
        body: archivedBody(body, secrets),
      });
    }
    let result;
    try { result = doubaoResult(body, queryStatus, { allowUtteranceFallback: true }); }
    catch (error) {
      throw Object.assign(/** @type {Error} */ (error), { diagnostic: queryStatus === '20000000' ? '服务回包缺少有效转写或时间戳' : `服务未返回成功状态${/^\d{8}$/.test(queryStatus ?? '') ? `（${queryStatus}）` : ''}` });
    }
    return {
      files: [], index: [{ src, ...result, transcribed: true }],
      receipt: { provider: 'doubao', model: config.resourceId, mode: 'standard', format: audioFormat, src, text: result.text, words: result.words.length, requestId },
      cost: billedBy(NAME),
    };
  }
}

/** @type {import('./contract.mjs').Provider} */
export default {
  id: 'doubao', name: NAME, env: 'DOUBAO_ASR_API_KEY', speechFormat: 'mp3',
  keysUrl: 'https://console.volcengine.com/speech/app',
  billingUrl: 'https://console.volcengine.com/finance/overview/',
  verbs: ['asr'], models: { asr: [{ id: DOUBAO_FLASH_MODEL, name: '极速版 (volc.bigasr.auc_turbo)' }, { id: DOUBAO_STANDARD_MODEL, name: '标准版 2.0 (volc.seedasr.auc)' }] },
  async run(verb, args, ctx) {
    if (verb !== 'asr') throw new Error(`${NAME} does not do ${verb}.`);
    const src = needed(args, 'src');
    const anyCtx = /** @type {any} */ (ctx);
    const config = resolveDoubaoAsrConfig(args?.asrConfig ?? anyCtx?.asrConfig);
    const bytes = Buffer.from(await ctx.read(src));
    if (!bytes.length || bytes.length >= 100_000_000) throw new Error('Doubao requires audio smaller than 100 MB. No audio was uploaded.');
    const audioFormat = detectAudioFormat(src, bytes, args?.audioFormat ?? anyCtx?.audioFormat);
    const requestId = typeof args.requestId === 'string' && /^[a-f0-9-]{36}$/i.test(args.requestId) ? args.requestId : randomUUID();
    if (config.mode === 'standard') return runStandard(args, ctx, config, src, bytes, audioFormat, requestId);

    const response = await postWithReconnect(() => fetch(config.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(180_000)]),
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': ctx.key, 'X-Api-Resource-Id': config.resourceId, 'X-Api-Request-Id': requestId, 'X-Api-Sequence': '-1' },
      body: JSON.stringify({ user: { uid: 'daocut-local' }, audio: { data: bytes.toString('base64'), format: audioFormat }, request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true, enable_ddc: false, show_utterances: true } }),
    }), ctx, requestId, '');
    const status = response.headers.get('X-Api-Status-Code');
    let body;
    if (response.ok || ctx.onResponse) {
      try { body = await response.json(); }
      catch {
        if (response.ok) throw Object.assign(new Error(`Doubao response could not be read and may have charged. Check the console before retrying. Request id: ${requestId}. Not retried.`), { diagnostic: '服务回包未能完整读取' });
        // A non-JSON HTTP error still preserves the existing safe HTTP/balance error below.
      }
    }
    if (ctx.onResponse && body !== undefined) {
      // Await local persistence before validation. Propagate save errors unchanged; never resend a paid request.
      await ctx.onResponse({ provider: 'doubao', model: config.resourceId, requestId, httpStatus: response.status,
        serviceStatus: /** @type {string | null} */ (archivedBody(status, [ctx.key, bytes.toString('base64')])),
        body: archivedBody(body, [ctx.key, bytes.toString('base64')]) });
    }
    if (response.status === 429 || status === '45000292' || body?.header?.code === 45000292 || body?.code === 45000292) {
      throw flashQuotaError({ httpStatus: response.status, status, requestId });
    }
    if (!response.ok) {
      if (response.status === 402) throw Object.assign(noBalance(NAME), { diagnostic: '服务返回 HTTP 402（余额或计费问题）' });
      throw Object.assign(new Error(`Doubao HTTP ${response.status}. Use a Volcengine Speech API key with flash recognition access (not an Ark chat key), and check the balance. Request id: ${requestId}. Not retried.`), { diagnostic: '服务返回 HTTP ' + response.status });
    }
    let result;
    try { result = doubaoResult(body, status); } catch (error) { throw Object.assign(/** @type {Error} */ (error), { diagnostic: status === '20000000' ? '服务回包缺少有效转写或时间戳' : '服务未返回成功状态' + (/^\d{8}$/.test(status ?? '') ? '（' + status + '）' : '') }); }
    return { files: [], index: [{ src, ...result, transcribed: true }],
      receipt: { provider: 'doubao', model: config.resourceId, mode: 'flash', format: audioFormat, src, text: result.text, words: result.words.length, requestId }, cost: billedBy(NAME) };
  },
};
