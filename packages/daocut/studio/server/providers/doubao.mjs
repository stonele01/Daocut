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
 * Merge manual hotwords and product names into a clean deduplicated list (max 100).
 * @param {...unknown} inputs
 * @returns {string[]}
 */
export function mergeHotwords(...inputs) {
  const seen = new Set();
  const pushItem = (/** @type {unknown} */ raw) => {
    const parts = Array.isArray(raw)
      ? raw.flatMap((item) => {
        if (typeof item === 'string') return item.split(/[\r\n,;，；]+/u);
        if (item && typeof item === 'object' && typeof (/** @type {any} */ (item)).word === 'string') {
          return (/** @type {any} */ (item)).word.split(/[\r\n,;，；]+/u);
        }
        return [];
      })
      : typeof raw === 'string' ? raw.split(/[\r\n,;，；]+/u) : [];
    for (const part of parts) {
      const clean = part.trim();
      if (clean && clean.length <= 64) seen.add(clean);
      if (seen.size >= 100) return;
    }
  };
  for (const input of inputs) {
    pushItem(input);
    if (seen.size >= 100) break;
  }
  return [...seen];
}

/**
 * Resolve optional boolean with fallback to default value.
 * @param {unknown} explicit
 * @param {boolean} fallback
 */
const resolveOptBool = (explicit, fallback) => typeof explicit === 'boolean' ? explicit : fallback;

/**
 * Resolve Flash vs Standard 2.0 configuration.
 * Out-of-the-box defaults to Doubao 2.0 Standard ('volc.seedasr.auc') with full enhanced metadata
 * (emotion/events, speaker diarization, speech rate, volume, enable_ddc: false, enable_itn: true).
 * Explicit 'flash' still routes cleanly to the legacy sync endpoint.
 * @param {any} [options]
 */
export function resolveDoubaoAsrConfig(options = {}) {
  const explicitFlash = options?.mode === 'flash' || options?.doubaoMode === 'flash' || options?.doubaoAsrMode === 'flash';
  const mode = explicitFlash ? 'flash' : 'standard';
  const rawId = typeof options?.resourceId === 'string' ? options.resourceId
    : typeof options?.doubaoResourceId === 'string' ? options.doubaoResourceId
    : typeof options?.doubaoAsrResourceId === 'string' ? options.doubaoAsrResourceId
    : '';
  const trimmedId = rawId.trim();
  const enableEmotion = resolveOptBool(options?.enableEmotion ?? options?.doubaoEnableEmotion ?? options?.doubaoAsrEnableEmotion, mode === 'standard');
  const showSpeechRate = resolveOptBool(options?.showSpeechRate ?? options?.doubaoShowSpeechRate ?? options?.doubaoAsrShowSpeechRate, mode === 'standard' ? enableEmotion : false);
  const showVolume = resolveOptBool(options?.showVolume ?? options?.doubaoShowVolume ?? options?.doubaoAsrShowVolume, mode === 'standard' ? enableEmotion : false);
  const enableSpeakerInfo = resolveOptBool(options?.enableSpeakerInfo ?? options?.doubaoEnableSpeakerInfo ?? options?.doubaoAsrEnableSpeakerInfo, mode === 'standard' ? enableEmotion : false);
  const hotwords = mergeHotwords(options?.hotwords ?? options?.doubaoHotwords ?? options?.doubaoAsrHotwords, options?.productNames);
  const rawFlashUrl = options?.flashEndpoint || (options?.endpoint && options.endpoint !== options?.submitEndpoint ? options.endpoint : '');
  const flashEndpoint = serviceUrl('DOUBAO', rawFlashUrl || DOUBAO_FLASH_ENDPOINT);
  const allowFlashFallback = options?.allowFlashFallback !== false;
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
      flashEndpoint,
      allowFlashFallback,
      enableEmotion,
      showSpeechRate,
      showVolume,
      enableSpeakerInfo,
      hotwords,
    };
  }
  const resourceId = trimmedId && trimmedId !== DOUBAO_STANDARD_MODEL ? trimmedId : DOUBAO_FLASH_MODEL;
  return {
    mode: /** @type {const} */ ('flash'),
    resourceId,
    model: resourceId,
    endpoint: flashEndpoint,
    submitEndpoint: flashEndpoint,
    queryEndpoint: null,
    flashEndpoint,
    allowFlashFallback,
    enableEmotion,
    showSpeechRate,
    showVolume,
    enableSpeakerInfo,
    hotwords,
  };
}

/**
 * Build Volcengine Seed-ASR / BigModel ASR request payload.
 * Explicitly locks `enable_ddc: false` and `enable_itn: true` to preserve exact word-level mouth-sync bounds.
 * @param {ReturnType<typeof resolveDoubaoAsrConfig>} config
 * @param {{ audioBase64?: string, audioUrl?: string, audioFormat: string, productNames?: unknown, disableOptionalExtensions?: boolean }} params
 */
export function buildDoubaoRequestBody(config, { audioBase64 = '', audioUrl = '', audioFormat, productNames, disableOptionalExtensions = false }) {
  /** @type {Record<string, any>} */
  const request = {
    model_name: 'bigmodel',
    enable_itn: true,
    enable_punc: true,
    enable_ddc: false,
    show_utterances: true,
  };
  if (config.mode === 'standard' && !disableOptionalExtensions) {
    if (config.enableEmotion) request.enable_emotion_detection = true;
    if (config.showSpeechRate) request.show_speech_rate = true;
    if (config.showVolume) request.show_volume = true;
    if (config.enableSpeakerInfo) request.enable_speaker_info = true;
    const mergedHotwords = mergeHotwords(config.hotwords, productNames);
    if (mergedHotwords.length) {
      request.corpus = {
        context: JSON.stringify({ hotwords: mergedHotwords.map((word) => ({ word })) }),
      };
    }
  }
  return {
    user: { uid: 'daocut-local' },
    audio: audioUrl ? { url: audioUrl, format: audioFormat } : { data: audioBase64, format: audioFormat },
    request,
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

/** Extract optional Seed-ASR 2.0 emotion / paralinguistic / acoustic / speaker additions from an utterance.
 * @param {any} line */
function parseUtteranceAdditions(line) {
  const raw = line?.additions && typeof line.additions === 'object' && !Array.isArray(line.additions) ? line.additions : {};
  const emotion = typeof raw.emotion === 'string' && raw.emotion.trim() ? raw.emotion.trim().toLowerCase() : '';
  const rawEvents = Array.isArray(raw.events) ? raw.events
    : Array.isArray(raw.paralinguistic) ? raw.paralinguistic
    : Array.isArray(raw.sound_events) ? raw.sound_events : [];
  const events = [...new Set(rawEvents.map((/** @type {any} */ item) => typeof item === 'string' ? item.trim().toLowerCase() : typeof item?.type === 'string' ? item.type.trim().toLowerCase() : '').filter(Boolean))];
  const rawRate = raw.speech_rate ?? raw.speechRate ?? line?.speech_rate ?? line?.speechRate;
  const speechRate = rawRate !== null && rawRate !== undefined && rawRate !== '' && Number.isFinite(Number(rawRate)) ? Number(rawRate) : undefined;
  const rawVolume = raw.volume ?? raw.Volume ?? line?.volume;
  const volume = rawVolume !== null && rawVolume !== undefined && rawVolume !== '' && Number.isFinite(Number(rawVolume)) ? Number(rawVolume) : undefined;
  const rawSpeaker = raw.speaker ?? raw.speaker_id ?? line?.speaker ?? line?.speaker_id;
  const speaker = typeof rawSpeaker === 'string' && rawSpeaker.trim()
    ? rawSpeaker.trim()
    : typeof rawSpeaker === 'number' && Number.isFinite(rawSpeaker)
      ? String(rawSpeaker)
      : '';
  /** @type {Record<string, any>} */
  const additions = {};
  if (emotion) additions.emotion = emotion;
  if (events.length) additions.events = events;
  if (speechRate !== undefined) additions.speechRate = speechRate;
  if (volume !== undefined) additions.volume = volume;
  if (speaker) additions.speaker = speaker;
  return {
    ...(emotion ? { emotion } : {}),
    ...(events.length ? { events } : {}),
    ...(speechRate !== undefined ? { speechRate } : {}),
    ...(volume !== undefined ? { volume } : {}),
    ...(speaker ? { speaker } : {}),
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

/** @param {any} ctx @param {ReturnType<typeof resolveDoubaoAsrConfig>} config @param {string} src @param {Buffer} bytes @param {string} audioFormat @param {string} outerRequestId @param {{ activeRequestId?: string, degradedExtensions?: boolean, degradedToFlash?: boolean, degradedReason?: string }} [fallbackMeta] */
async function runFlash(ctx, config, src, bytes, audioFormat, outerRequestId, fallbackMeta = {}) {
  const activeId = fallbackMeta.activeRequestId ?? outerRequestId;
  const flashEndpoint = config.flashEndpoint || config.endpoint || DOUBAO_FLASH_ENDPOINT;
  const flashConfig = {
    ...config,
    mode: /** @type {const} */ ('flash'),
    resourceId: config.mode === 'flash' ? config.resourceId : DOUBAO_FLASH_MODEL,
    model: config.mode === 'flash' ? config.model : DOUBAO_FLASH_MODEL,
    endpoint: flashEndpoint,
    submitEndpoint: flashEndpoint,
    queryEndpoint: null,
    enableEmotion: false,
    showSpeechRate: false,
    showVolume: false,
    enableSpeakerInfo: false,
  };
  const audioBase64 = bytes.toString('base64');
  const secrets = [ctx.key, audioBase64];
  const response = await postWithReconnect(() => fetch(flashConfig.endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(180_000)]),
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': ctx.key, 'X-Api-Resource-Id': flashConfig.resourceId, 'X-Api-Request-Id': activeId, 'X-Api-Sequence': '-1' },
    body: JSON.stringify(buildDoubaoRequestBody(flashConfig, { audioBase64, audioFormat })),
  }), ctx, activeId, '');
  const status = response.headers.get('X-Api-Status-Code');
  let body;
  if (response.ok || ctx.onResponse) {
    try { body = await response.json(); }
    catch {
      if (response.ok) throw Object.assign(new Error(`Doubao response could not be read and may have charged. Check the console before retrying. Request id: ${activeId}. Not retried.`), { diagnostic: '服务回包未能完整读取' });
      // A non-JSON HTTP error still preserves the existing safe HTTP/balance error below.
    }
  }
  const extraMeta = {
    ...(activeId !== outerRequestId ? { providerRequestId: activeId } : {}),
    ...(fallbackMeta.degradedExtensions ? { degradedExtensions: true } : {}),
    ...(fallbackMeta.degradedToFlash ? { degradedToFlash: true } : {}),
    ...(fallbackMeta.degradedReason ? { degradedReason: fallbackMeta.degradedReason } : {}),
  };
  if (ctx.onResponse && body !== undefined) {
    // Await local persistence before validation. Propagate save errors unchanged; never resend a paid request.
    await ctx.onResponse({
      provider: 'doubao', model: flashConfig.resourceId, requestId: outerRequestId,
      ...extraMeta,
      httpStatus: response.status,
      serviceStatus: /** @type {string | null} */ (archivedBody(status, secrets)),
      body: archivedBody(body, secrets),
    });
  }
  if (response.status === 429 || status === '45000292' || body?.header?.code === 45000292 || body?.code === 45000292) {
    throw flashQuotaError({ httpStatus: response.status, status, requestId: activeId });
  }
  if (!response.ok) {
    if (response.status === 402) throw Object.assign(noBalance(NAME), { diagnostic: '服务返回 HTTP 402（余额或计费问题）' });
    throw Object.assign(new Error(`Doubao HTTP ${response.status}. Use a Volcengine Speech API key with flash recognition access (not an Ark chat key), and check the balance. Request id: ${activeId}. Not retried.`), { diagnostic: '服务返回 HTTP ' + response.status });
  }
  let result;
  try { result = doubaoResult(body, status); } catch (error) { throw Object.assign(/** @type {Error} */ (error), { diagnostic: status === '20000000' ? '服务回包缺少有效转写或时间戳' : '服务未返回成功状态' + (/^\d{8}$/.test(status ?? '') ? '（' + status + '）' : '') }); }
  return {
    files: [], index: [{ src, ...result, transcribed: true }],
    receipt: {
      provider: 'doubao', model: flashConfig.resourceId, mode: 'flash', format: audioFormat, src, text: result.text, words: result.words.length, requestId: outerRequestId,
      ...extraMeta,
    },
    cost: billedBy(NAME),
  };
}

/** @param {Record<string, unknown>} args @param {any} ctx @param {ReturnType<typeof resolveDoubaoAsrConfig>} config @param {string} src @param {Buffer | null} bytes @param {string} audioFormat @param {string} requestId @param {{ resumeProviderRequestId?: string, audioUrl?: string, cleanupAudioUrl?: (() => Promise<void>) | null }} [options] */
async function runStandard(args, ctx, config, src, bytes, audioFormat, requestId, options = {}) {
  const anyCtx = /** @type {any} */ (ctx);
  const timeoutMs = Number.isFinite(ctx?.timeoutMs) && ctx.timeoutMs > 0 ? ctx.timeoutMs : STANDARD_TIMEOUT_MS;
  const fastMs = Number.isFinite(ctx?.fastPollIntervalMs) && ctx.fastPollIntervalMs > 0 ? ctx.fastPollIntervalMs : STANDARD_FAST_POLL_INTERVAL_MS;
  const slowMs = Number.isFinite(ctx?.slowPollIntervalMs) && ctx.slowPollIntervalMs > 0 ? ctx.slowPollIntervalMs : STANDARD_SLOW_POLL_INTERVAL_MS;
  const fastWindowMs = Number.isFinite(ctx?.fastPollWindowMs) && ctx.fastPollWindowMs >= 0 ? ctx.fastPollWindowMs : STANDARD_FAST_POLL_WINDOW_MS;
  const resumeId = typeof options?.resumeProviderRequestId === 'string' && /^[a-f0-9-]{36}$/i.test(options.resumeProviderRequestId)
    ? options.resumeProviderRequestId
    : '';
  let audioUrl = typeof options?.audioUrl === 'string' && options.audioUrl ? options.audioUrl : '';
  /** @type {(() => Promise<void>) | null} */
  let cleanupAudioUrl = typeof options?.cleanupAudioUrl === 'function' ? options.cleanupAudioUrl : null;
  const prepareFn = /** @type {((input: { bytes: Buffer, format: string, signal: AbortSignal }) => Promise<{ getUrl?: string, cleanup?: () => Promise<void> }>) | undefined} */ (args?.prepareAudioUrl ?? anyCtx?.prepareAudioUrl);
  if (!resumeId && !audioUrl && typeof prepareFn === 'function') {
    if (!bytes?.length) throw new Error('Doubao requires non-empty audio. No audio was uploaded.');
    const prepared = await prepareFn({ bytes, format: audioFormat, signal: ctx.signal });
    audioUrl = typeof prepared?.getUrl === 'string' ? prepared.getUrl : '';
    if (typeof prepared?.cleanup === 'function') cleanupAudioUrl = prepared.cleanup;
  }
  const safeCleanup = async () => {
    if (!cleanupAudioUrl) return;
    const fn = cleanupAudioUrl;
    cleanupAudioUrl = null;
    await fn().catch(() => {});
  };

  const audioBase64 = resumeId || audioUrl ? '' : (bytes ? bytes.toString('base64') : '');
  const secrets = [ctx.key, audioBase64, audioUrl].filter(Boolean);
  const productNames = args?.productNames ?? anyCtx?.productNames;
  const submitWith = async (/** @type {string} */ activeId, /** @type {boolean} */ disableOptionalExtensions) => {
    if (typeof anyCtx?.onSubmitting === 'function') {
      await anyCtx.onSubmitting({ providerRequestId: activeId, requestId, model: config.resourceId });
    }
    const reqBody = buildDoubaoRequestBody(config, { audioBase64, audioUrl, audioFormat, productNames, disableOptionalExtensions });
    const res = await postWithReconnect(() => fetch(config.submitEndpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(180_000)]),
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': ctx.key,
        'X-Api-Resource-Id': config.resourceId,
        'X-Api-Request-Id': activeId,
        'X-Api-Sequence': '-1',
      },
      body: JSON.stringify(reqBody),
    }), ctx, activeId, 'standard submit ');
    return { res, reqBody };
  };

  let activeRequestId = resumeId || requestId;
  let degradedExtensions = false;
  let degradedReason = '';

  if (!resumeId) {
    let { res: submitRes, reqBody } = await submitWith(activeRequestId, false);
    let submitStatus = submitRes.headers.get('X-Api-Status-Code');
    let submitMessage = submitRes.headers.get('X-Api-Message') || '';
    const hasOptionalExtensions = Boolean(
      reqBody.request.enable_emotion_detection
      || reqBody.request.show_speech_rate
      || reqBody.request.show_volume
      || reqBody.request.enable_speaker_info
      || reqBody.request.corpus,
    );

    const canDegradeSubmit = hasOptionalExtensions
      && submitStatus !== '20000000'
      && submitRes.status !== 401
      && submitRes.status !== 402
      && submitRes.status !== 429
      && submitRes.status < 500
      && (submitRes.status === 400 || submitRes.status === 403 || submitStatus === '45000001' || submitStatus === '45000010');
    if (canDegradeSubmit) {
      if (typeof anyCtx?.onSubmitRejected === 'function') {
        await anyCtx.onSubmitRejected({ providerRequestId: activeRequestId, requestId, httpStatus: submitRes.status, serviceStatus: submitStatus });
      }
      degradedExtensions = true;
      degradedReason = submitMessage || (submitStatus ? `status ${submitStatus}` : `HTTP ${submitRes.status}`);
      activeRequestId = randomUUID();
      ({ res: submitRes, reqBody } = await submitWith(activeRequestId, true));
      submitStatus = submitRes.headers.get('X-Api-Status-Code');
      submitMessage = submitRes.headers.get('X-Api-Message') || '';
    }

    const canDegradeToFlash = config.allowFlashFallback !== false
      && !audioUrl
      && Boolean(bytes && bytes.length <= 20_000_000)
      && config.resourceId === DOUBAO_STANDARD_MODEL
      && submitStatus !== '20000000'
      && submitRes.status !== 401
      && submitRes.status !== 402
      && submitRes.status !== 429
      && submitRes.status < 500
      && (submitRes.status === 403 || submitStatus === '45000010' || submitStatus === '45000030');
    if (canDegradeToFlash && bytes) {
      if (typeof anyCtx?.onSubmitRejected === 'function') {
        await anyCtx.onSubmitRejected({ providerRequestId: activeRequestId, requestId, httpStatus: submitRes.status, serviceStatus: submitStatus });
      }
      const flashReason = submitMessage || (submitStatus ? `status ${submitStatus}` : `HTTP ${submitRes.status}`);
      return runFlash(ctx, config, src, bytes, audioFormat, requestId, {
        activeRequestId: randomUUID(),
        degradedExtensions: true,
        degradedToFlash: true,
        degradedReason: degradedReason || flashReason,
      });
    }

    if (!submitRes.ok) {
      const definiteReject = submitRes.status < 500;
      if (definiteReject) {
        if (typeof anyCtx?.onSubmitRejected === 'function') {
          await anyCtx.onSubmitRejected({ providerRequestId: activeRequestId, requestId, httpStatus: submitRes.status, serviceStatus: submitStatus });
        }
        await safeCleanup();
      }
      if (submitRes.status === 402) throw Object.assign(noBalance(NAME), { diagnostic: '服务返回 HTTP 402（余额或计费问题）' });
      throw Object.assign(new Error(`Doubao Standard 2.0 submit HTTP ${submitRes.status}${submitMessage ? ` (${submitMessage})` : ''}. Request id: ${activeRequestId}. Not retried.`), { diagnostic: `标准版 2.0 提交返回 HTTP ${submitRes.status}` });
    }
    if (submitStatus !== '20000000') {
      const uncertainServerError = /^5\d{7}$/.test(submitStatus ?? '');
      if (!uncertainServerError) {
        if (typeof anyCtx?.onSubmitRejected === 'function') {
          await anyCtx.onSubmitRejected({ providerRequestId: activeRequestId, requestId, httpStatus: submitRes.status, serviceStatus: submitStatus });
        }
        await safeCleanup();
      }
      throw Object.assign(new Error(`Doubao Standard 2.0 submit returned status ${submitStatus || 'unknown'}${submitMessage ? ` (${submitMessage})` : ''}. Request id: ${activeRequestId}. Not retried.`), { diagnostic: `标准版 2.0 提交未受理（${submitStatus || '未知状态'}）` });
    }
    if (typeof anyCtx?.onSubmitted === 'function') {
      await anyCtx.onSubmitted({ providerRequestId: activeRequestId, requestId, model: config.resourceId });
    }
  }

  const queryEndpoint = config.queryEndpoint ?? DOUBAO_STANDARD_QUERY_ENDPOINT;
  const queryHeaders = {
    'Content-Type': 'application/json',
    'X-Api-Key': ctx.key,
    'X-Api-Resource-Id': config.resourceId,
    'X-Api-Request-Id': activeRequestId,
  };
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  for (;;) {
    const elapsed = Date.now() - startedAt;
    const waitMs = elapsed < fastWindowMs ? fastMs : slowMs;
    await sleep(Math.min(waitMs, Math.max(1, deadline - Date.now())), ctx.signal);
    const queryRes = await postWithReconnect(() => fetch(queryEndpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(60_000)]),
      headers: queryHeaders,
      body: '{}',
    }), ctx, activeRequestId, 'standard query ');
    const queryStatus = queryRes.headers.get('X-Api-Status-Code');
    const queryMessage = queryRes.headers.get('X-Api-Message') || '';
    if (!queryRes.ok) {
      if (queryRes.status === 402) throw Object.assign(noBalance(NAME), { diagnostic: '服务返回 HTTP 402（余额或计费问题）' });
      throw Object.assign(new Error(`Doubao Standard 2.0 query HTTP ${queryRes.status}${queryMessage ? ` (${queryMessage})` : ''}. Request id: ${activeRequestId}. Not retried.`), { diagnostic: `标准版 2.0 查询返回 HTTP ${queryRes.status}` });
    }
    if (queryStatus === '20000001' || queryStatus === '20000002') {
      if (Date.now() >= deadline) {
        throw Object.assign(new Error(`豆包标准版 2.0 轮询超时（已超过 ${Math.round(timeoutMs / 60_000)} 分钟）；任务已提交，请在控制台核查。请求编号：${activeRequestId}。`), { diagnostic: '标准版 2.0 轮询超时（60 分钟上限）' });
      }
      continue;
    }
    let body;
    try { body = await queryRes.json(); }
    catch {
      await safeCleanup();
      throw Object.assign(new Error(`Doubao response could not be read and may have charged. Check the console before retrying. Request id: ${activeRequestId}. Not retried.`), { diagnostic: '标准版 2.0 查询回包未能完整读取' });
    }
    if (ctx.onResponse && body !== undefined) {
      await ctx.onResponse({
        provider: 'doubao', model: config.resourceId, requestId,
        ...(activeRequestId !== requestId ? { providerRequestId: activeRequestId } : {}),
        ...(degradedExtensions ? { degradedExtensions: true, degradedReason } : {}),
        httpStatus: queryRes.status,
        serviceStatus: /** @type {string | null} */ (archivedBody(queryStatus, secrets)),
        body: archivedBody(body, secrets),
      });
    }
    await safeCleanup();
    let result;
    try { result = doubaoResult(body, queryStatus, { allowUtteranceFallback: true }); }
    catch (error) {
      throw Object.assign(/** @type {Error} */ (error), { diagnostic: queryStatus === '20000000' ? '服务回包缺少有效转写或时间戳' : `服务未返回成功状态${/^\d{8}$/.test(queryStatus ?? '') ? `（${queryStatus}）` : ''}` });
    }
    return {
      files: [], index: [{ src, ...result, transcribed: true }],
      receipt: {
        provider: 'doubao', model: config.resourceId, mode: 'standard', format: audioFormat, src, text: result.text, words: result.words.length, requestId,
        ...(activeRequestId !== requestId ? { providerRequestId: activeRequestId } : {}),
        ...(degradedExtensions ? { degradedExtensions: true, degradedReason } : {}),
      },
      cost: billedBy(NAME),
    };
  }
}

/** @type {import('./contract.mjs').Provider} */
export default {
  id: 'doubao', name: NAME, env: 'DOUBAO_ASR_API_KEY', speechFormat: 'mp3',
  keysUrl: 'https://console.volcengine.com/speech/app',
  billingUrl: 'https://console.volcengine.com/finance/overview/',
  verbs: ['asr'], models: { asr: [{ id: DOUBAO_STANDARD_MODEL, name: '标准版 2.0 (volc.seedasr.auc)' }, { id: DOUBAO_FLASH_MODEL, name: '极速版 (volc.bigasr.auc_turbo)' }] },
  async run(verb, args, ctx) {
    if (verb !== 'asr') throw new Error(`${NAME} does not do ${verb}.`);
    const src = needed(args, 'src');
    const anyCtx = /** @type {any} */ (ctx);
    const config = resolveDoubaoAsrConfig(args?.asrConfig ?? anyCtx?.asrConfig);
    const requestId = typeof args.requestId === 'string' && /^[a-f0-9-]{36}$/i.test(args.requestId) ? args.requestId : randomUUID();
    const resumeProviderRequestId = typeof args?.resumeProviderRequestId === 'string' && /^[a-f0-9-]{36}$/i.test(args.resumeProviderRequestId)
      ? args.resumeProviderRequestId
      : '';
    const explicitAudioUrl = typeof args?.audioUrl === 'string' && args.audioUrl ? args.audioUrl : '';
    const cleanupAudioUrl = typeof args?.cleanupAudioUrl === 'function'
      ? args.cleanupAudioUrl
      : (typeof anyCtx?.cleanupAudioUrl === 'function' ? anyCtx.cleanupAudioUrl : null);

    if (config.mode === 'standard' && (resumeProviderRequestId || explicitAudioUrl)) {
      const audioFormat = detectAudioFormat(src, Buffer.alloc(0), args?.audioFormat ?? anyCtx?.audioFormat);
      return runStandard(args, ctx, config, src, null, audioFormat, requestId, {
        resumeProviderRequestId,
        audioUrl: explicitAudioUrl,
        cleanupAudioUrl,
      });
    }

    const bytes = Buffer.from(await ctx.read(src));
    const hasPrepareAudioUrl = config.mode === 'standard' && typeof (args?.prepareAudioUrl ?? anyCtx?.prepareAudioUrl) === 'function';
    const maxBytes = hasPrepareAudioUrl ? 500_000_000 : 100_000_000;
    if (!bytes.length || bytes.length >= maxBytes) {
      throw new Error(`Doubao requires audio smaller than ${hasPrepareAudioUrl ? '500 MB' : '100 MB'}. No audio was uploaded.`);
    }
    const audioFormat = detectAudioFormat(src, bytes, args?.audioFormat ?? anyCtx?.audioFormat);
    if (config.mode === 'standard') return runStandard(args, ctx, config, src, bytes, audioFormat, requestId);
    return runFlash(ctx, config, src, bytes, audioFormat, requestId);
  },
};
