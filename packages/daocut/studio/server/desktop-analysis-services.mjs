import { readFile } from 'node:fs/promises';
import { providersFile as defaultProvidersFile, providerKey } from './keys.mjs';
import { transcribeProductSource } from './product-transcription.mjs';
import doubao, { DOUBAO_FLASH_ENDPOINT, DOUBAO_STANDARD_QUERY_ENDPOINT, DOUBAO_STANDARD_SUBMIT_ENDPOINT, resolveDoubaoAsrConfig } from './providers/doubao.mjs';
import { resolveAudioSegmentPolicy } from './transcription-segments.mjs';
import { DEEPSEEK_TEXT_POLICY, DEEPSEEK_DISCOVERY_POLICY, DEEPSEEK_COMPOSITION_POLICY } from './text-structure.mjs';
export { createDeepSeekTextClient } from './text-structure.mjs';
export { createDeepSeekVisionClient } from './deepseek-vision-client.mjs';

const defaultInfo = (config) => ({ provider: 'doubao', name: '豆包录音转写', endpoint: config.endpoint, model: config.model, mode: config.mode });

/** Normal desktop wiring. Construction and inspection never submit a service request. */
export function createDesktopAnalysisServices({ textBridge, getCompanyAsrSettings, presignAsrAudio, fetchImpl = fetch, providersFile = defaultProvidersFile, env = process.env, readAudio, runProvider, mediaReview, visualReview } = {}) {
  async function audioConfig() {
    let settings;
    try { settings = JSON.parse(await readFile(typeof providersFile === 'function' ? providersFile() : providersFile, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('转写设置无法读取'); settings = {}; }
    // Same key precedence/off semantics as Providers, without readSettings' permission changes.
    settings = { ...settings, keys: settings.keys ?? {}, off: settings.off ?? [] };
    const companySettings = typeof getCompanyAsrSettings === 'function' ? await getCompanyAsrSettings().catch(() => null) : null;
    const useCompany = Boolean(companySettings && companySettings.updatedAt);
    const asrConfig = resolveDoubaoAsrConfig(useCompany
      ? {
        mode: companySettings.doubaoAsrMode,
        resourceId: companySettings.doubaoAsrResourceId,
        enableEmotion: companySettings.doubaoAsrEnableEmotion,
        hotwords: companySettings.doubaoAsrHotwords,
      }
      : settings.asrOptions ?? {});
    const key = providerKey(doubao, settings, env)?.key;
    const officialUrls = asrConfig.mode === 'standard'
      ? asrConfig.submitEndpoint === DOUBAO_STANDARD_SUBMIT_ENDPOINT && asrConfig.queryEndpoint === DOUBAO_STANDARD_QUERY_ENDPOINT
      : asrConfig.endpoint === DOUBAO_FLASH_ENDPOINT;
    const enabled = settings.use?.asr === 'doubao' && !!key && (runProvider || officialUrls);
    const tosConfigured = Boolean(useCompany && companySettings?.tosConfigured === true && asrConfig.mode === 'standard' && typeof presignAsrAudio === 'function');
    return {
      info: {
        ...defaultInfo(asrConfig),
        enabled: !!enabled,
        ...(tosConfigured ? { tosConfigured: true } : {}),
        ...(!enabled ? { error: '请在设置的服务中选择豆包转写并配置密钥' } : {}),
      },
      key,
      asrConfig,
      tosConfigured,
    };
  }
  const publicText = async () => await textBridge({ operation: 'public-config' });
  const policyFor = (purpose) => purpose === 'curated-composition'
    ? DEEPSEEK_COMPOSITION_POLICY
    : purpose === 'product-discovery'
      ? DEEPSEEK_DISCOVERY_POLICY
      : DEEPSEEK_TEXT_POLICY;
  const identity = (config, purpose) => config ? { provider: 'deepseek', endpoint: `${config.baseUrl.replace(/\/$/, '')}/responses`, model: config.model, ...policyFor(purpose), configurationId: config.id } : null;
  const modelClient = async ({ system, input, onReceipt, expectedIdentity, purpose }) => {
    const expectedConfig = await publicText();
    if (!expectedConfig) throw Object.assign(new Error('请在模型设置中选择一个直播文字分析模型'), { code: 'MODEL_CLIENT_UNAVAILABLE' });
    const currentIdentity = identity(expectedConfig, purpose);
    if (expectedIdentity && (Object.keys(expectedIdentity).length !== Object.keys(currentIdentity).length || Object.keys(currentIdentity).some(key => expectedIdentity[key] !== currentIdentity[key]))) throw Object.assign(new Error('文字模型配置已变化，请重新确认'), { code: 'MODEL_INPUT_CHANGED' });
    let result;
    try { result = await textBridge({ operation: 'execute', system, input, expectedConfig, ...(purpose ? { purpose } : {}) }); }
    catch (error) { if (error.receipt) await onReceipt?.(error.receipt); throw error; }
    if (result.receipt) await onReceipt?.(result.receipt);
    return result.value;
  };
  modelClient.getCacheIdentity = async ({ purpose } = {}) => identity(await publicText(), purpose);
  const transcribe = async (root, source, options = {}) => {
    const check = async () => {
      const current = await audioConfig();
      if (!current.info.enabled || (options.expectedService && ['provider', 'model', 'endpoint'].some(field => options.expectedService[field] !== current.info[field]))) throw Object.assign(new Error('转写服务配置已变化，音频未发送'), { code: 'ASR_NOT_SUBMITTED', reason: 'configuration' });
      return current;
    };
    const initial = await check();
    const audioPolicy = resolveAudioSegmentPolicy({ asrConfig: initial.asrConfig, tosConfigured: initial.tosConfigured });
    const prepareAudioUrl = initial.tosConfigured
      ? async ({ bytes, format = 'mp3', signal }) => {
        let presign;
        try {
          presign = await presignAsrAudio({
            contentType: format === 'mp3' ? 'audio/mpeg' : `audio/${format}`,
            ext: format,
          });
        } catch (error) {
          throw Object.assign(
            new Error(error instanceof Error && error.message ? error.message : '申请 TOS 上传签名失败'),
            { code: 'ASR_NOT_SUBMITTED', reason: 'upload' },
          );
        }
        if (!presign?.putUrl || !presign?.getUrl) {
          throw Object.assign(new Error('TOS 预签名响应不完整，音频未提交'), { code: 'ASR_NOT_SUBMITTED', reason: 'upload' });
        }
        const uploadSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) : AbortSignal.timeout(10 * 60_000);
        let putRes;
        try {
          putRes = await fetchImpl(presign.putUrl, {
            method: 'PUT',
            headers: { 'content-type': presign.contentType || 'audio/mpeg' },
            body: bytes,
            redirect: 'error',
            signal: uploadSignal,
          });
        } catch {
          throw Object.assign(new Error('音频上传至 TOS 临时存储失败，未触发识别计费'), { code: 'ASR_NOT_SUBMITTED', reason: 'upload' });
        }
        if (!putRes.ok) {
          throw Object.assign(new Error(`音频上传至 TOS 临时存储失败（HTTP ${putRes.status}）`), { code: 'ASR_NOT_SUBMITTED', reason: 'upload' });
        }
        return {
          getUrl: presign.getUrl,
          cleanup: presign.deleteUrl
            ? async () => {
              await fetchImpl(presign.deleteUrl, { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(30_000) }).catch(() => {});
            }
            : async () => {},
        };
      }
      : undefined;
    return transcribeProductSource(root, source, {
      retryUncertain: options.retryUncertain === true,
      asrConfig: initial.asrConfig,
      audioPolicy,
      ...(prepareAudioUrl ? { prepareAudioUrl } : {}),
      ...(Array.isArray(options.productNames) && options.productNames.length ? { productNames: options.productNames } : {}),
      getKey: async () => (await check()).key,
      onProgress: options.onProgress,
      ...(readAudio ? { readAudio } : {}),
      runProvider: async (...args) => {
        const current = await check();
        return (runProvider ?? doubao.run.bind(doubao))(args[0], { ...args[1], asrConfig: current.asrConfig }, args[2]);
      },
    });
  };
  const isDeepSeekVisual = cfg => Boolean(cfg && (/deepseek/i.test(String(cfg.model ?? '')) || /deepseek\.com/i.test(String(cfg.baseUrl ?? '')) || cfg.provider === 'deepseek'));
  const defaultVisualReview = typeof textBridge === 'function' ? {
    visionClient: async ({ system, input, images }) => {
      const expectedConfig = await textBridge({ operation: 'public-visual-config' }).catch(() => null);
      if (!isDeepSeekVisual(expectedConfig)) {
        throw Object.assign(new Error('未配置 DeepSeek 视觉模型，已切换本地视觉兜底'), { code: 'VISUAL_MODEL_UNAVAILABLE' });
      }
      return textBridge({ operation: 'execute-deepseek-vision', system, input, images, expectedConfig });
    },
  } : undefined;
  return {
    sharedAnalysis: { coordinate: (action, body) => textBridge({ operation: 'shared-coordinate', action, body }) },
    liveAnalysis: { transcribe, modelClient, mediaReview, ...(visualReview ?? defaultVisualReview ? { visualReview: visualReview ?? defaultVisualReview } : {}) }, productDiscovery: { modelClient }, requireAnalysisPlan: true,
    analysisServices: async () => {
      const [audio, text] = await Promise.all([audioConfig().catch(() => ({ info: { ...defaultInfo(resolveDoubaoAsrConfig()), enabled: false, error: '转写设置无法读取' } })), publicText()]);
      return { transcription: audio.info, text: text ? { ...identity(text), name: 'DeepSeek 文字分析', enabled: true, configId: text.id, ...(text.pricing ? { pricing: text.pricing } : {}) } : { provider: 'deepseek', name: 'DeepSeek 文字分析', enabled: false, error: '请在模型设置中选择一个直播文字分析模型（多个模型时需明确选择）' } };
    },
  };
}
