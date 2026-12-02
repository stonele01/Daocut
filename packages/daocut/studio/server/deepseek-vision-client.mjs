// @ts-check
/**
 * Multimodal DeepSeek-V4.1-Flash (`deepseek-flash`) vision client supporting both
 * OpenAI-compatible Chat Completions (`image_url` data URI) and Responses API (`input_image`).
 */

/**
 * @param {string} code
 * @param {string} message
 * @param {Record<string, any>} [extra]
 */
const failure = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** @param {unknown} text */
function stripCodeFence(text) {
  const raw = String(text ?? '').trim();
  const match = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)(?:\r?\n```\s*)?$/i.exec(raw);
  return (match ? match[1] : raw).trim();
}

/** @param {unknown} text */
function parseJsonResponse(text) {
  const cleaned = stripCodeFence(text);
  if (!cleaned) throw failure('MODEL_INVALID_JSON', '视觉模型返回为空');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch { /* fall through */ }
    }
    throw failure('MODEL_INVALID_JSON', '视觉模型返回 JSON 无效');
  }
}

/**
 * @param {string} baseUrl
 * @param {boolean} allowCustomEndpoint
 */
function validateEndpoint(baseUrl, allowCustomEndpoint) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw failure('MODEL_CLIENT_UNAVAILABLE', 'DeepSeek 视觉模型地址无效');
  }
  if (allowCustomEndpoint) {
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw failure('MODEL_CLIENT_UNAVAILABLE', 'DeepSeek 视觉模型地址协议无效');
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  }
  if (
    url.protocol !== 'https:'
    || url.hostname !== 'api.deepseek.com'
    || url.username || url.password || url.port
    || !['', '/', '/v1', '/v1/'].includes(url.pathname)
    || url.search || url.hash
  ) {
    throw failure('MODEL_CLIENT_UNAVAILABLE', 'DeepSeek 视觉模型地址无效');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** @param {any} body */
function extractChatText(body) {
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((/** @type {any} */ part) => part?.type === 'text' && typeof part.text === 'string')
      .map((/** @type {any} */ part) => part.text)
      .join('');
  }
  return '';
}

/** @param {any} body */
function extractResponsesText(body) {
  const output = Array.isArray(body?.output) ? body.output : [];
  return output
    .flatMap((/** @type {any} */ item) => Array.isArray(item?.content) ? item.content : [])
    .filter((/** @type {any} */ part) => part?.type === 'output_text' && typeof part.text === 'string')
    .map((/** @type {any} */ part) => part.text)
    .join('');
}

/**
 * Build a DeepSeek vision client (`deepseek-flash` / V4.1 multimodal).
 * @param {{
 *   getConfig: () => Promise<{ apiKey: string, baseUrl?: string, model?: string, format?: 'chat' | 'responses' }>,
 *   fetch?: typeof fetch,
 *   apiFormat?: 'auto' | 'chat' | 'responses',
 *   timeoutMs?: number,
 *   maxOutputTokens?: number,
 *   reasoningEffort?: 'low' | 'medium' | 'high',
 *   allowCustomEndpoint?: boolean,
 * }} options
 */
export function createDeepSeekVisionClient({
  getConfig,
  fetch: fetchImpl = globalThis.fetch,
  apiFormat = 'auto',
  timeoutMs = 90_000,
  maxOutputTokens = 2048,
  reasoningEffort = 'low',
  allowCustomEndpoint = false,
}) {
  if (typeof getConfig !== 'function' || typeof fetchImpl !== 'function') {
    throw new Error('需要注入 DeepSeek 视觉配置读取器和 fetch');
  }

  /**
   * @param {{
   *   system: string,
   *   input: string,
   *   images: Array<{ type: 'image', mimeType: string, data: string }>,
   *   onReceipt?: (receipt: any) => Promise<void> | void,
   * }} req
   */
  return async function invokeVision({ system, input, images, onReceipt }) {
    let config;
    try {
      config = await getConfig();
    } catch {
      throw failure('MODEL_CLIENT_UNAVAILABLE', 'DeepSeek 视觉模型配置不可用');
    }
    const apiKey = typeof config?.apiKey === 'string' ? config.apiKey.trim() : '';
    const model = typeof config?.model === 'string' && config.model.trim() ? config.model.trim() : 'deepseek-flash';
    if (!apiKey || !/^[a-zA-Z0-9._-]+$/.test(model)) {
      throw failure('MODEL_CLIENT_UNAVAILABLE', 'DeepSeek 视觉模型配置不可用');
    }
    const base = validateEndpoint(config?.baseUrl ?? 'https://api.deepseek.com', allowCustomEndpoint);
    if (typeof system !== 'string' || typeof input !== 'string' || !Array.isArray(images) || !images.length) {
      throw failure('MODEL_INVALID_INPUT', '视觉模型输入图像或提示词无效');
    }
    for (const img of images) {
      if (!img || typeof img.data !== 'string' || !img.data.length || !['image/jpeg', 'image/png', 'image/webp'].includes(img.mimeType)) {
        throw failure('MODEL_INVALID_INPUT', '视觉模型图像格式无效');
      }
    }

    const redact = (/** @type {unknown} */ s) => String(s ?? '').split(apiKey).join('[redacted]');
    const preferred = apiFormat === 'chat' || apiFormat === 'responses'
      ? apiFormat
      : config?.format === 'responses'
        ? 'responses'
        : 'chat';
    /** @type {Array<'chat' | 'responses'>} */
    const order = apiFormat === 'auto'
      ? (preferred === 'chat' ? ['chat', 'responses'] : ['responses', 'chat'])
      : [preferred];

    /** @param {'chat' | 'responses'} fmt */
    const runOne = async (fmt) => {
      const endpoint = fmt === 'chat' ? `${base}/chat/completions` : `${base}/responses`;
      const payload = fmt === 'chat'
        ? {
          model,
          max_tokens: maxOutputTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            {
              role: 'user',
              content: [
                { type: 'text', text: input },
                ...images.map((img) => ({
                  type: 'image_url',
                  image_url: { url: `data:${img.mimeType};base64,${img.data}` },
                })),
              ],
            },
          ],
        }
        : {
          model,
          max_output_tokens: maxOutputTokens,
          reasoning: { effort: reasoningEffort },
          text: { format: { type: 'json_object' } },
          input: [
            { role: 'system', content: system },
            {
              role: 'user',
              content: [
                { type: 'input_text', text: input },
                ...images.map((img) => ({
                  type: 'input_image',
                  image_url: `data:${img.mimeType};base64,${img.data}`,
                })),
              ],
            },
          ],
        };

      for (let retry = 0; ; retry++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        timer.unref?.();
        let shouldRetryAfterMs = 0;
        try {
          let res;
          try {
            res = await fetchImpl(endpoint, {
              method: 'POST',
              redirect: 'error',
              signal: controller.signal,
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${apiKey}`,
              },
              body: JSON.stringify(payload),
            });
          } catch (/** @type {any} */ err) {
            throw controller.signal.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError'
              ? failure('MODEL_TIMEOUT', '视觉模型请求超时')
              : failure('MODEL_NETWORK', redact(err?.message || '视觉模型网络请求失败'));
          }
          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            if ((res.status === 429 || res.status === 503) && retry < 3) {
              const headerSec = Number(res.headers?.get?.('retry-after'));
              shouldRetryAfterMs = Number.isFinite(headerSec) && headerSec > 0
                ? Math.min(30_000, Math.round(headerSec * 1000))
                : Math.min(12_000, 1000 * (2 ** retry)) + Math.floor(Math.random() * 300);
            } else {
              throw failure('MODEL_HTTP', `视觉模型 HTTP ${res.status}: ${redact(errBody.slice(0, 240))}`, { httpStatus: res.status });
            }
          } else {
            const body = await res.json().catch(() => {
              throw failure('MODEL_INVALID_JSON', '视觉模型响应非 JSON');
            });
            const rawText = fmt === 'chat' ? extractChatText(body) : extractResponsesText(body);
            const parsed = parseJsonResponse(rawText);
            const receipt = {
              provider: 'deepseek',
              model,
              apiFormat: fmt,
              endpoint,
              requestId: typeof body?.id === 'string' ? redact(body.id.slice(0, 200)) : null,
              httpStatus: res.status,
              usage: body?.usage ?? null,
            };
            await onReceipt?.(receipt);
            return parsed;
          }
        } finally {
          clearTimeout(timer);
        }
        await new Promise((resolve) => {
          const wait = setTimeout(resolve, shouldRetryAfterMs);
          wait.unref?.();
        });
      }
    };

    let lastErr;
    for (let i = 0; i < order.length; i++) {
      try {
        return await runOne(order[i]);
      } catch (/** @type {any} */ err) {
        lastErr = err;
        const canFallback = i + 1 < order.length
          && err?.code === 'MODEL_HTTP'
          && [400, 404, 422].includes(Number(err?.httpStatus));
        if (!canFallback) throw err;
      }
    }
    throw lastErr;
  };
}
