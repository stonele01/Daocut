import { createHash } from 'node:crypto';
import { DISCOVER_PRODUCTS_PROMPT, PREVIOUS_DISCOVER_PRODUCTS_PROMPT, PREVIOUS_CHAT_DISCOVER_PRODUCTS_PROMPT, PREVIOUS_BOUNDARY_DISCOVER_PRODUCTS_PROMPT, PREVIOUS_V4_DISCOVER_PRODUCTS_PROMPT, PREVIOUS_V5_DISCOVER_PRODUCTS_PROMPT, PREVIOUS_V6_DISCOVER_PRODUCTS_PROMPT } from './approved-prompts.mjs';
import { extractSpokenPrices } from './spoken-price.mjs';
import { extractCurrentPriceAmount } from './product-final-price.mjs';
import { DEFAULT_DISCOVERY_CONTEXT_CUES, DEFAULT_DISCOVERY_MAX_BYTES, DISCOVERY_CUE_ENCODING, LEGACY_DISCOVERY_CUE_ENCODING, LEGACY_DISCOVERY_MAX_BYTES, buildDiscoveryRequestInput, compatibleDiscoveryWindowPolicies, discoveryCueByteSize, discoverySharedContractFields, discoveryWindowPolicyIdentity, formatCompactDiscoveryCue, normalizeDiscoveryCueEncoding } from './product-discovery-encoding.mjs';
export { DEFAULT_DISCOVERY_CONTEXT_CUES, DEFAULT_DISCOVERY_MAX_BYTES, DISCOVERY_CUE_ENCODING, LEGACY_DISCOVERY_CUE_ENCODING, LEGACY_DISCOVERY_MAX_BYTES, buildDiscoveryRequestInput, compatibleDiscoveryWindowPolicies, discoverySharedContractFields, discoveryWindowPolicyIdentity, formatCompactDiscoveryCue };
export const DISCOVERY_VERSION = 'product-discovery-v1';
export const PREVIOUS_DISCOVERY_PROMPT = `你只检查直播转写，没有检查原音或画面。识别完整商品讲解，不将简短提及、闲聊、过渡、混讲当作完整讲解。相同商品返场保留独立范围，不包住中间其他商品。不同规格或套装、证据不足的别名不能强行合并。时间由程序按原片 cue 恢复，只输出输入中的全局 cue 索引。跨窗口可以引用上下文，不能臆造窗口外索引。已知商品只供核对：复用 key 必须同名同规格；不同叫法合并必须给 matchKey、matchEvidence 和 matchReason，规格不明则 identityUncertain:true。所有 evidence 是输入中的 cue 索引。输出 JSON {products:[{key,name,variant:"",aliases:[{name,evidence:[0]}],evidence:[0],identityUncertain:false,matchKey?,matchEvidence?:[0],matchReason?:""}],ranges:[{key:"商品key或null",firstCue:0,lastCue:1,kind:"lecture|mixed|mention|uncertain|transition",reason:"依据",evidence:[0]}],issues:["问题"]}。lecture 才可关联商品，其他内容 key 必须 null。每个范围至少有一句证据。名称不明确或身份存疑可保留待确认商品，但必须说明。不得声称看到了画面或确认了画面内容。`;
export const PREVIOUS_CONTEXT_DISCOVERY_PROMPT = PREVIOUS_DISCOVER_PRODUCTS_PROMPT;
export const PREVIOUS_CHAT_DISCOVERY_PROMPT = PREVIOUS_CHAT_DISCOVER_PRODUCTS_PROMPT;
export const PREVIOUS_BOUNDARY_DISCOVERY_PROMPT = PREVIOUS_BOUNDARY_DISCOVER_PRODUCTS_PROMPT;
export const PREVIOUS_V4_DISCOVERY_PROMPT = PREVIOUS_V4_DISCOVER_PRODUCTS_PROMPT;
export const PREVIOUS_V5_DISCOVERY_PROMPT = PREVIOUS_V5_DISCOVER_PRODUCTS_PROMPT;
export const PREVIOUS_V6_DISCOVERY_PROMPT = PREVIOUS_V6_DISCOVER_PRODUCTS_PROMPT;
export const DISCOVERY_PROMPT = DISCOVER_PRODUCTS_PROMPT;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id = (kind, value) => `${kind}-${hash(value).slice(0, 24)}`;
const text = value => typeof value === 'string' && value.trim().length > 0;
const norm = value => value.trim().toLocaleLowerCase().replace(/\s+/g, ' ');
const normProductName = value => norm(value).replace(/[（(]?\s*(?:第[一二三四五六七八九十百\d]+[轮波场次]|返场|补讲|加场)\s*[）)]?$/gu, '').replace(/\s+/g, ' ').trim();
const NON_SKINCARE_UNIT_RE = /(?:食用油|花生油|菜籽油|玉米油|大豆油|调和油|橄榄油|香油|麻油|酱油|蚝油|机油|润滑油|柴油|汽油|饮料|饮品|牛奶|酸奶|羊奶|豆奶|洗衣|洗洁|洁厕|牙膏)/u;
const SKINCARE_UNIT_EQUIV_RE = /(?:面霜|眼霜|颈霜|防晒霜|防晒乳|素颜霜|隔离霜|护手霜|护足霜|身体霜|润肤霜|晚霜|日霜|凝胶霜|精华油|美容油|护肤油|山茶花油|山茶油|玫瑰果油|角鲨烷油|卸妆油|兰花油|牡丹籽油|纯油护肤|纯油|精华液|精华乳|精华露|精华|肌底液|原液|贵妇膏|润肤膏|万用膏|唇膏|润唇膏|护肤|乳液|水乳|拍拍乳|身体乳|润肤乳|洁面乳|洗面奶|洁颜蜜|卸妆膏|保湿水|爽肤水|化妆水|柔肤水|面膜|眼膜|发膜|手膜|足膜|冻膜|泥膜|涂抹膜)/u;
export const isSkincareUnitEquivProduct = (productName = '', variant = '') => {
  const name = String(productName ?? '');
  if (/单位不一致/u.test(String(variant ?? ''))) return true;
  if (NON_SKINCARE_UNIT_RE.test(name)) return false;
  return SKINCARE_UNIT_EQUIV_RE.test(name);
};
export const normProductVariant = (value, productName = '') => {
  const base = norm(String(value ?? ''))
    .replace(/[（(][^）)]*单位不一致[^）)]*[）)]/gu, '')
    .replace(/(\d+(?:\.\d+)?)\s*(?:克|g)/giu, '$1g')
    .replace(/(\d+(?:\.\d+)?)\s*(?:毫升|ml)/giu, isSkincareUnitEquivProduct(productName, value) ? '$1g' : '$1ml');
  return base
    .replace(/(\d+(?:\.\d+)?(?:g|ml))\s*[/／、]\s*\1/giu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
};
const invalid = message => { throw Object.assign(new Error(message), { code: 'DISCOVERY_INVALID_RESULT' }); };

export function validateDiscoveryCues(cues, durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Array.isArray(cues) || !cues.length) invalid('缺少可核验的原片时长或转写');
  return cues.map((cue, index) => {
    if (!text(cue?.text) || !Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs) || cue.startMs < 0 || cue.endMs <= cue.startMs || cue.endMs > durationMs || (index && cue.startMs < cues[index - 1].startMs)) invalid('转写时间无效或超出原片，未发送模型');
    return { index, startMs: cue.startMs, endMs: cue.endMs, text: cue.text };
  });
}

// UTF-8 bytes are a deterministic payload budget, not a claim about tokenizer counts.
export function discoveryWindows(cues, { maxBytes = DEFAULT_DISCOVERY_MAX_BYTES, contextCues = DEFAULT_DISCOVERY_CONTEXT_CUES, cueEncoding = DISCOVERY_CUE_ENCODING } = {}) {
  if (!Number.isInteger(maxBytes) || maxBytes < 256 || !Number.isInteger(contextCues) || contextCues < 0 || contextCues > 20) throw new Error('无效分窗设置');
  const encoding = normalizeDiscoveryCueEncoding(cueEncoding);
  const size = cue => discoveryCueByteSize(cue, encoding);
  if (cues.some(cue => size(cue) > maxBytes)) invalid('单条字幕超过文字窗口预算，需要先人工检查字幕边界');
  const windows = [];
  for (let first = 0; first < cues.length;) {
    let end = first, used = 2;
    while (end < cues.length && used + size(cues[end]) <= maxBytes) used += size(cues[end++]);
    if (end === first) invalid('文字窗口预算不足');
    let from = first, to = end;
    for (let n = 0; n < contextCues; n++) {
      if (from > 0 && used + size(cues[from - 1]) <= maxBytes) { from--; used += size(cues[from]); }
      if (to < cues.length && used + size(cues[to]) <= maxBytes) { used += size(cues[to]); to++; }
    }
    // Reserve modest context without using time-based fixed cuts.
    if (first > 0 && from === first && end - first > 1) {
      end--; to = end; used = 2 + cues.slice(first, end).reduce((sum, cue) => sum + size(cue), 0);
      while (from > Math.max(0, first - contextCues) && used + size(cues[from - 1]) <= maxBytes) { from--; used += size(cues[from]); }
    }
    windows.push({ index: windows.length, coreFirst: first, coreLast: end - 1, firstCue: from, lastCue: to - 1, cues: cues.slice(from, to), bytes: used });
    first = end;
  }
  return windows;
}

export function combineDiscoveryWindows({ sourceId, runId, durationMs, cues, windows, results }) {
  validateDiscoveryCues(cues, durationMs);
  if (!text(sourceId) || !text(runId) || !Array.isArray(results) || results.length !== windows.length) invalid('拆品批次不完整');
  const products = [], ranges = [], unassigned = [], chitchat = [], issues = [];
  const known = new Map();
  const knownByName = new Map();
  const skippedChatBridges = new Set();
  // A short acknowledgement or brief pause omitted at a transport boundary is not a product
  // change. Never bridge substantive text, a long silence or an assigned range.
  const continuous = (last, first) => {
    if (first <= last) return true;
    if (first === last + 1) return cues[first].startMs - cues[last].endMs <= 5000;
    const gap = cues.slice(last + 1, first);
    return first - last <= 4 && cues[first].startMs - cues[last].endMs <= 2000
      && gap.every(cue => /^(?:嗯+|啊+|哦+|呃+|对|对的|是|是的|好的|好|没错)[。！!，,？?\s]*$/u.test(cue.text.trim()));
  };
  const extractRangeDealPrices = (firstCue, lastCue) => {
    const out = [];
    const anchorRe = /(?:以前买|平时|原价|专柜|商场|市场价|别人|人家|外面|外边|同行|单独(?:一个|一条|卖)|如果我不实在|卖\d+行吗)/u;
    const nonMainItemRe = /(?:报错|减\s*(?:\d|[一二两三四五六七八九十])|补\s*(?:\d|[一二两三四五六七八九十])|腰带|赠品|送的|现金券|优惠券|小礼品|行吗)/u;
    const launchRe = /(?:改价?|改成|改到|直接改|抖音|只要|到手|补贴|破价|清货|清仓|我卖|定价|卖你|收你|上链接|(?:\d+(?:\.\d{1,2})?|[一二两三四五六七八九]?十[一二三四五六七八九]?)(?:块钱?|元|块[零一二三四五六七八九\d]?)?\s*上|[一二两三四五六七八九]块[零一二三四五六七八九\d]|(?!一二三|三二一)[一二三四五六七八九幺][零〇一二三四五六七八九]{2}(?![十百\d])(?:块钱?|元)?)/u;
    for (let i = Math.max(0, firstCue); i <= Math.min(cues.length - 1, lastCue); i++) {
      for (const rawClause of String(cues[i]?.text ?? '').split(/[，,。！？!?；;]+/u)) {
        const clause = rawClause.trim();
        if (!clause || nonMainItemRe.test(clause)) continue;
        if (anchorRe.test(clause) && !/(?:改价?|改成|改到|直接改|今天只要|到手|补贴|破价)/u.test(clause)) continue;
        if (!launchRe.test(clause)) continue;
        for (const item of extractSpokenPrices(clause)) {
          if (item.amount > 0 && item.amount < 50000) out.push(item.amount);
        }
      }
    }
    return out;
  };
  const hasConflictingBoundaryStyleOrPrice = (oldRange, nextRange, prevVariant = '', nextVariant = '') => {
    const pv = String(prevVariant ?? ''), nv = String(nextVariant ?? '');
    if ((/长款/u.test(pv) && /短款/u.test(nv)) || (/短款/u.test(pv) && /长款/u.test(nv))) return true;
    if ((/单里/u.test(pv) && /加绒/u.test(nv) && !/单里/u.test(nv)) || (/加绒/u.test(pv) && !/单里/u.test(pv) && /单里/u.test(nv))) return true;
    if ((/阔腿/u.test(pv) && /刺绣/u.test(nv)) || (/刺绣/u.test(pv) && /阔腿/u.test(nv))) return true;
    if (!oldRange || !nextRange) return false;
    const oldPrices = extractRangeDealPrices(oldRange.firstCue, oldRange.lastCue);
    const nextPrices = extractRangeDealPrices(nextRange.firstCue, nextRange.lastCue);
    if (!oldPrices.length || !nextPrices.length) return false;
    const pOld = oldPrices.at(-1), pNext = nextPrices.at(-1);
    return Math.max(pOld, pNext) / Math.min(pOld, pNext) > 1.3;
  };
  const switchProduct = { test(value) {
    const pattern = /过品|过款|换品|(?:切换|换)(?:到)?(?:下(?:一个|一款|一件)|另(?:一个|一款|一件)|一(?:个|款|件)|款|商品|产品)|下(?:一个|一款|一件)|接下来(?:看|讲|介绍)|开始介绍另一/gu;
    for (const match of value.matchAll(pattern)) {
      const before = value.slice(0, match.index).split(/[。！!？?；;]/u).at(-1);
      const after = value.slice(match.index + match[0].length);
      // Preview, negation and a different colour/size are not an actual switch.
      const qualifier = [...before.matchAll(/等会儿?|一会儿?|待会儿?|稍后|等下|后面|先不|不要|别|还没|不(?:要)?急着|想不想|要不要/gu)].at(-1);
      if (qualifier && !/(?:现在|马上|这就)(?:开始|我们|咱们|来)?[，,、\s]*$/u.test(before.slice(qualifier.index + qualifier[0].length))) continue;
      if (/^\s*(?:颜色|色号|尺码|码数|规格|问题|话题|福利)/u.test(after)) continue;
      return true;
    }
    return false;
  } };
  // A transition may mean a product switch, not just chat. Only bridge an
  // explicitly described conversational interruption; other transitions stay separate.
  const chatTransition = range => range.kind === 'transition'
    && (
      /闲聊|聊天|感谢|互动|寒暄|杂谈|日常|运费|行李箱|快递|故事|经历|分享|背景|穿插|插曲/u.test(range.reason)
      || ((range.lastCue - range.firstCue) <= 15
        && Number.isInteger(range.firstCue) && Number.isInteger(range.lastCue)
        && cues[range.firstCue] && cues[range.lastCue]
        && (cues[range.lastCue].endMs - cues[range.firstCue].startMs) <= 25_000
        && /计数|拿货|衔接|互动|停顿|稍等|未展开/u.test(range.reason))
    )
    && !cues.slice(range.firstCue, range.lastCue + 1).some(cue => switchProduct.test(cue.text))
    && !/换品|换款|切换|转入|返场|结束.*讲解|讲解.*结束|下一个|下一款|另一|其他|下[一]?[款个件]/u.test(range.reason);
  const chatGap = (last, first) => {
    const gap = cues.slice(last + 1, first);
    const acknowledgement = /^(?:嗯+|啊+|哦+|呃+|对|对的|是|是的|好的|好|没错)[。！!，,？?\s]*$/u;
    return gap.some(cue => text(cue.text) && !acknowledgement.test(cue.text.trim())) && !gap.some(cue => switchProduct.test(cue.text));
  };
  // An uncertain garment description can still span a colour demonstration at the exact cut.
  const continuesColourDemo = (old, next) => old.scopeStatus === 'uncertain' && next.scopeStatus === 'confirmed'
    && old.lastCue + 1 === next.firstCue
    && cues[next.firstCue].startMs - cues[old.lastCue].endMs <= 2000
    && cues.slice(Math.max(old.firstCue, old.lastCue - 2), old.lastCue + 1).some(cue => /(?:颜色|色号).*(?:看|展示)|(?:看|展示).*颜色/u.test(cue.text))
    && /颜色|色号/u.test(cues[next.firstCue].text)
    && !cues.slice(Math.max(old.firstCue, old.lastCue - 2), next.firstCue + 1).some(cue => switchProduct.test(cue.text));
  const evidenceFor = (indices, window) => {
    if (!Array.isArray(indices) || !indices.length || indices.some(n => !Number.isInteger(n) || n < window.firstCue || n > window.lastCue)) invalid('拆品证据不属于当前转写窗口');
    return [...new Set(indices)].map(n => ({ cue: n, text: cues[n].text, startMs: cues[n].startMs, endMs: cues[n].endMs }));
  };
  for (let w = 0; w < windows.length; w++) {
    const window = windows[w], result = results[w];
    if (!result || !Array.isArray(result.products) || !Array.isArray(result.ranges) || !Array.isArray(result.issues) || result.issues.some(x => typeof x !== 'string')) invalid('拆品结果格式无效');
    const local = new Map();
    const prevWindowConfirmed = w > 0 ? ranges.filter(old => old.windowIndices.at(-1) === w - 1 && old.scopeStatus === 'confirmed').sort((a, b) => a.lastCue - b.lastCue) : [];
    const prevTrailingRange = prevWindowConfirmed.at(-1);
    const prevTrailingProduct = prevTrailingRange && !ranges.some(r => r.windowIndices.at(-1) === w - 1 && r.firstCue > prevTrailingRange.lastCue)
      && !unassigned.some(u => u.windowIndices?.at(-1) === w - 1 && u.firstCue > prevTrailingRange.lastCue)
      ? products.find(p => p.id === prevTrailingRange.productId)
      : undefined;
    const firstWindowLecture = (result.ranges ?? []).filter(r => r && r.kind === 'lecture').sort((a, b) => a.firstCue - b.firstCue)[0];
    for (const item of result.products) {
      if (!text(item?.key) || !text(item.name) || typeof item.variant !== 'string' || local.has(item.key) || !Array.isArray(item.aliases) || (item.identityUncertain !== undefined && typeof item.identityUncertain !== 'boolean')) invalid('商品身份或别名格式无效');
      if (item.nameUncertain !== undefined && typeof item.nameUncertain !== 'boolean') invalid('名称状态无效');
      let rawEvidence = item.evidence;
      if (!Array.isArray(rawEvidence) || !rawEvidence.length) {
        const rangeEvidence = (result.ranges ?? [])
          .filter(r => r && r.kind === 'lecture' && r.key === item.key && Array.isArray(r.evidence))
          .flatMap(r => r.evidence);
        const aliasEvidence = item.aliases.flatMap(a => Array.isArray(a?.evidence) ? a.evidence : []);
        const fallback = [...new Set([...rangeEvidence, ...aliasEvidence])].filter(n => Number.isInteger(n) && n >= window.firstCue && n <= window.lastCue);
        if (fallback.length) rawEvidence = fallback;
      }
      const evidence = evidenceFor(rawEvidence, window);
      const aliases = item.aliases.map(alias => {
        if (!text(alias?.name)) invalid('商品别名无效');
        return { name: alias.name, evidence: evidenceFor(alias.evidence, window) };
      });
      const baseKey = item.key.replace(/@\d+$/u, '');
      const nameKey = !item.nameUncertain && normProductName(item.name) ? `${normProductName(item.name)}\0${normProductVariant(item.variant, item.name)}` : null;
      let previous = known.get(item.matchKey ?? item.key) ?? (baseKey !== item.key ? known.get(baseKey) : undefined) ?? (nameKey ? knownByName.get(nameKey) : undefined);
      // Window boundaries are transport details, not evidence of a new sale.
      // A continuous confirmed lecture keeps its identity even if the model
      // changes a key/name/specification in the next batch. Keep observations.
      const boundary = w > 0 && ranges.findLast(old => old.windowIndices.at(-1) === w - 1
        && continuous(old.lastCue, windows[w - 1].coreLast + 1)
        && result.ranges.some(next => next.key === item.key && next.kind === 'lecture' && next.scopeStatus === 'confirmed'
          && (old.scopeStatus === 'confirmed' || (previous?.id === old.productId && previous.key === item.key && norm(previous.name) === norm(item.name)
            && text(item.variant) && norm(previous.variant) === norm(item.variant) && old.lastCue === windows[w - 1].coreLast
            && next.firstCue === window.coreFirst && continuesColourDemo(old, next)))
          && next.firstCue <= window.coreFirst && next.lastCue >= window.coreFirst && continuous(old.lastCue, next.firstCue)
          && !hasConflictingBoundaryStyleOrPrice(old, next, products.find(p => p.id === old.productId)?.variant, item.variant)
          && !cues.slice(Math.min(old.lastCue, next.firstCue), Math.max(old.lastCue, next.firstCue) + 1).some(cue => switchProduct.test(cue.text))
          && ![...unassigned, ...result.ranges.filter(other => other !== next)].some(other => other.kind !== 'lecture' && !chatTransition(other) && other.firstCue <= Math.max(old.lastCue, next.firstCue) && other.lastCue >= Math.min(old.lastCue, next.firstCue))
          && !result.ranges.some(other => other !== next && other.kind === 'lecture' && other.key !== next.key && other.firstCue <= window.coreFirst && other.lastCue >= window.coreFirst)));
      const boundaryPrevious = boundary && products.find(product => product.id === boundary.productId);
      if (boundaryPrevious) previous = boundaryPrevious;
      const productNames = product => [product.name, ...(product.aliases ?? []).map(alias => alias.name)].map(norm);
      const sameProductNameFamily = (prevProd, nextItem, nextAliases) => {
        const a = normProductName(prevProd.name), b = normProductName(nextItem.name);
        if (a && a === b) return true;
        const aCompact = a.replace(/\s+/g, ''), bCompact = b.replace(/\s+/g, '');
        if (!aCompact || !bCompact) return false;
        if (nextAliases.some(alias => { const al = normProductName(alias.name).replace(/\s+/g, ''); return al.length >= 3 && al === aCompact; })) return true;
        if ((prevProd.aliases ?? []).some(alias => { const al = normProductName(alias.name).replace(/\s+/g, ''); return al.length >= 3 && al === bCompact; })) return true;
        const sharedCategoryTail = aCompact.length >= 2 && bCompact.length >= 2 && aCompact.slice(-2) === bCompact.slice(-2);
        if (sharedCategoryTail && aCompact.length >= 3 && bCompact.length >= 3 && (aCompact.includes(bCompact) || bCompact.includes(aCompact))) return true;
        if (prevProd.nameUncertain || nextItem.nameUncertain) {
          const [shortName, longName] = aCompact.length <= bCompact.length ? [aCompact, bCompact] : [bCompact, aCompact];
          if (shortName.length >= 3 && shortName.slice(0, 2) === longName.slice(0, 2) && shortName.slice(-2) === longName.slice(-2)) {
            let pos = 0;
            for (const ch of shortName) {
              pos = longName.indexOf(ch, pos);
              if (pos < 0) return false;
              pos += 1;
            }
            return true;
          }
        }
        return false;
      };
      const sameSpec = Boolean(previous && normProductVariant(previous.variant, previous.name) === normProductVariant(item.variant, item.name));
      const sameName = Boolean(sameSpec && normProductName(previous.name) === normProductName(item.name));
      const sameNameFamily = Boolean(previous && sameProductNameFamily(previous, item, aliases));
      const sameLiveProduct = Boolean(sameSpec && !item.nameUncertain && !previous.nameUncertain && (sameName || (nameKey && knownByName.get(nameKey) === previous)));
      const sameKeyNamedSpecReturn = Boolean(sameSpec && item.key === previous.key && sameNameFamily && normProductVariant(item.variant, item.name).length > 0);
      const explicit = previous && item.matchKey && text(item.matchReason) && Array.isArray(item.matchEvidence) && item.matchEvidence.length;
      if (explicit) evidenceFor(item.matchEvidence, window);
      // The model can keep the same sale across a transport window even when its
      // formal product name is unknown. This is not evidence for merging a later return.
      const adjacentLecture = previous && item.key === previous.key
        && ranges.some(old => old.productId === previous.id && old.scopeStatus === 'confirmed' && old.windowIndices.at(-1) === w - 1
          && continuous(old.lastCue, windows[w - 1].coreLast + 1)
          && result.ranges.some(next => next.key === item.key && next.kind === 'lecture' && next.scopeStatus === 'confirmed'
            && continuous(old.lastCue, next.firstCue) && next.lastCue >= window.coreFirst
            && !hasConflictingBoundaryStyleOrPrice(old, next, previous.variant, item.variant)
            && !switchProduct.test(`${cues[old.lastCue].text} ${cues[next.firstCue].text}`)
            && ![...unassigned, ...result.ranges.filter(other => other !== next)].some(other => other.firstCue > old.lastCue && other.firstCue < next.firstCue)));
      // Compare the same measurement, not an unlabelled bag of numbers: an
      // outfit's length does not contradict its fill weight. Approximate spoken
      // quantities retain their stated precision (150多克 includes 153克).
      const measurements = (value, productName = '') => {
        const found = new Map();
        const equiv = isSkincareUnitEquivProduct(productName, value);
        const patterns = [
          ['fill', /充绒(?:量)?\s*(\d+(?:\.\d+)?)(多)?\s*(?:克|g)/giu],
          ['loft', /蓬松度\s*(\d+(?:\.\d+)?)(多)?/gu],
          ['length', /衣长\s*(\d+(?:\.\d+)?)(多)?\s*(?:公分|厘米|cm)/giu],
          ['down', /绒子含量\s*(\d+(?:\.\d+)?)(多)?\s*%/gu],
          ['down', /(\d+(?:\.\d+)?)(多)?\s*%\s*绒子/gu],
          ...(equiv
            ? [['netContent', /(?<!充绒(?:量)?\s*)(\d+(?:\.\d+)?)(多)?\s*(?:毫升|ml|克|g)/giu]]
            : [
                ['volume', /(?<!充绒(?:量)?\s*)(\d+(?:\.\d+)?)(多)?\s*(?:毫升|ml)/giu],
                ['weight', /(?<!充绒(?:量)?\s*)(\d+(?:\.\d+)?)(多)?\s*(?:克|g)/giu],
              ]),
        ];
        for (const [key, pattern] of patterns) for (const match of value.matchAll(pattern)) {
          const amount = Number(match[1]);
          found.set(key, [amount, amount + (match[2] ? (amount % 100 === 0 ? 99 : 9) : 0)]);
        }
        return found;
      };
      const oldMeasures = measurements(previous?.variant ?? '', previous?.name ?? item.name), newMeasures = measurements(item.variant, item.name);
      const compatibleVariant = previous && !/另一(?:款|个|套)|不同规格|另一个规格/u.test(`${previous.variant} ${item.variant}`)
        && ![...oldMeasures].some(([key, [min, max]]) => newMeasures.has(key)
          && (newMeasures.get(key)[0] > max || newMeasures.get(key)[1] < min));
      const continuation = adjacentLecture && (norm(previous.variant) === norm(item.variant) || norm(previous.name) === norm(item.name) && compatibleVariant);
      const chatContinuation = previous && compatibleVariant && item.key === previous.key && sameNameFamily
        && ranges.some(old => old.productId === previous.id && old.scopeStatus === 'confirmed' && old.windowIndices.at(-1) === w - 1
          && result.ranges.some(next => next.key === item.key && next.kind === 'lecture' && next.scopeStatus === 'confirmed' && next.lastCue >= window.coreFirst && chatGap(old.lastCue, next.firstCue)
            && !hasConflictingBoundaryStyleOrPrice(old, next, previous.variant, item.variant)
            && !ranges.some(other => other.productId !== old.productId && other.firstCue < next.firstCue && other.lastCue > old.lastCue)
            && !result.ranges.some(other => other !== next && other.kind === 'lecture' && other.key !== item.key && other.firstCue < next.firstCue && other.lastCue > old.lastCue)
            && !switchProduct.test(`${cues[old.lastCue].text} ${cues[next.firstCue].text}`)
            && ![...unassigned, ...result.ranges].some(other => other.kind !== 'lecture' && !chatTransition(other) && other.firstCue < next.firstCue && other.lastCue > old.lastCue)));
      const continuesUncertainSeam = Boolean(
        w > 0
        && previous
        && compatibleVariant
        && item.key === previous.key
        && normProductName(previous.name) === normProductName(item.name)
        && ranges.some(old => old.productId === previous.id
          && old.scopeStatus === 'confirmed'
          && old.windowIndices.at(-1) === w - 1
          && continuous(old.lastCue, windows[w - 1].coreLast + 1)
          && result.ranges.some(next => next.key === item.key && next.kind === 'lecture' && next.scopeStatus === 'uncertain'
            && next.firstCue <= window.coreFirst && next.lastCue >= window.coreFirst
            && continuous(old.lastCue, next.firstCue)
            && !hasConflictingBoundaryStyleOrPrice(old, next, previous.variant, item.variant)
            && !cues.slice(Math.max(old.firstCue, old.lastCue - 2), old.lastCue + 1).some(cue => /(?:删了|下链接|改到9999|售罄|卖完了|过款)/u.test(cue.text))
            && !cues.slice(next.firstCue, Math.min(next.lastCue, next.firstCue + 2) + 1).some(cue => /(?:再来一个|下一款|另一款|换一个|换款)/u.test(cue.text))
            && !cues.slice(Math.min(old.lastCue, next.firstCue), Math.max(old.lastCue, next.firstCue) + 1).some(cue => switchProduct.test(cue.text))
            && ![...unassigned, ...result.ranges.filter(other => other !== next)].some(other => other.kind !== 'lecture' && !chatTransition(other) && other.firstCue <= Math.max(old.lastCue, next.firstCue) && other.lastCue >= Math.min(old.lastCue, next.firstCue))
            && !result.ranges.some(other => other !== next && other.kind === 'lecture' && other.key !== next.key && other.firstCue <= window.coreFirst && other.lastCue >= window.coreFirst))),
      );
      const ambiguousBoundary = adjacentLecture && !continuation && norm(previous.name) === norm(item.name) && norm(previous.variant) !== norm(item.variant);
      if (ambiguousBoundary) {
        const warning = '相邻窗口可能是同一次商品讲解，但规格描述不同；请核对后连接，已有分析将按原范围保留';
        if (!previous.review.includes(warning)) previous.review.push(warning);
        issues.push(warning);
      }
      const overlapContinuation = previous && compatibleVariant && (productNames(previous).includes(norm(item.name)) || baseKey !== item.key && baseKey === previous.key)
        && ranges.some(old => old.productId === previous.id && old.scopeStatus === 'confirmed' && old.windowIndices.at(-1) === w - 1
          && result.ranges.some(next => next.key === item.key && next.kind === 'lecture' && next.scopeStatus === 'confirmed'
            && next.firstCue <= old.lastCue && next.lastCue >= old.lastCue
            && !cues.slice(next.firstCue, old.lastCue + 1).some(cue => switchProduct.test(cue.text))
            && !ranges.some(other => other.productId !== old.productId && other.firstCue <= old.lastCue && other.lastCue >= next.firstCue)
            && !result.ranges.some(other => other !== next && other.kind === 'lecture' && other.key !== item.key && other.firstCue <= old.lastCue && other.lastCue >= next.firstCue)
            && !result.ranges.some(other => other.kind === 'mixed' && other.firstCue <= old.lastCue && other.lastCue >= next.firstCue)
            && !unassigned.some(other => other.kind === 'mixed' && other.firstCue <= old.lastCue && other.lastCue >= next.firstCue)));
      const trailingNext = !previous && prevTrailingProduct && prevTrailingRange
        && item.nameUncertain === true && item.key !== prevTrailingProduct.key
        && firstWindowLecture?.key === item.key
        && firstWindowLecture.scopeStatus === 'confirmed'
        && firstWindowLecture.firstCue > prevTrailingRange.lastCue + 1
        && (firstWindowLecture.firstCue - prevTrailingRange.lastCue - 1) <= 40
        && firstWindowLecture.lastCue >= window.coreFirst
        && (cues[firstWindowLecture.firstCue].startMs - cues[prevTrailingRange.lastCue].endMs) <= 90_000
        && !cues.slice(prevTrailingRange.lastCue, firstWindowLecture.firstCue + 1).some(cue => switchProduct.test(cue.text))
        && !ranges.some(other => other.firstCue > prevTrailingRange.lastCue && other.firstCue < firstWindowLecture.firstCue)
        && ![...unassigned, ...result.ranges].some(other => other !== firstWindowLecture && other.kind !== 'lecture' && !chatTransition(other)
          && other.firstCue < firstWindowLecture.firstCue && other.lastCue > prevTrailingRange.lastCue)
        ? firstWindowLecture
        : null;
      const trailingMeasures = trailingNext ? measurements(prevTrailingProduct.variant ?? '', prevTrailingProduct.name) : null;
      const trailingCompatible = trailingNext
        && !/另一(?:款|个|套)|不同规格|另一个规格/u.test(`${prevTrailingProduct.variant} ${item.variant}`)
        && ![...trailingMeasures].some(([key, [min, max]]) => newMeasures.has(key)
          && (newMeasures.get(key)[0] > max || newMeasures.get(key)[1] < min));
      const trailingChatContinuation = Boolean(trailingNext && trailingCompatible);
      if (trailingChatContinuation) {
        previous = prevTrailingProduct;
        skippedChatBridges.add(`${prevTrailingProduct.id}:${prevTrailingRange.lastCue}:${trailingNext.firstCue}`);
        const gapFirst = prevTrailingRange.lastCue + 1;
        const gapLast = trailingNext.firstCue - 1;
        if (gapFirst <= gapLast && !chitchat.some(c => c.firstCue === gapFirst && c.lastCue === gapLast)) {
          chitchat.push({
            sourceId,
            startMs: cues[gapFirst].startMs,
            endMs: Math.max(...cues.slice(gapFirst, gapLast + 1).map(c => c.endMs)),
            firstCue: gapFirst,
            lastCue: gapLast,
            windowIndices: [w - 1, w],
            evidence: [{ cue: gapFirst, text: cues[gapFirst].text, startMs: cues[gapFirst].startMs, endMs: cues[gapFirst].endMs }],
            reason: '跨窗口延续同品讲解，自动跳过中间闲聊',
            review: ['仅依据转写，画面待核实'],
            origin: 'ai-discovery',
            discoveryRunId: runId,
            kind: 'transition',
          });
        }
      }
      const adjacentBoundaryConflict = Boolean(
        w > 0 && previous && ranges.some(old => old.productId === previous.id && old.windowIndices.at(-1) === w - 1
          && result.ranges.some(next => next.key === item.key && next.kind === 'lecture'
            && next.firstCue >= old.lastCue && next.firstCue - old.lastCue <= 30
            && hasConflictingBoundaryStyleOrPrice(old, next, previous.variant, item.variant))),
      );
      const merge = !adjacentBoundaryConflict && (boundaryPrevious || continuation || chatContinuation || continuesUncertainSeam || trailingChatContinuation || overlapContinuation || sameLiveProduct || sameKeyNamedSpecReturn || (previous && !item.nameUncertain && !previous.nameUncertain && !item.identityUncertain && !previous.identityUncertain && normProductVariant(previous.variant, previous.name) === normProductVariant(item.variant, item.name) && (sameName || explicit)));
      if (merge) {
        if (continuesUncertainSeam) {
          const warning = '跨窗口续讲存在局部不确定片段，已同卡合并并保留独立区间供校验';
          if (!previous.review.includes(warning)) previous.review.push(warning);
        }
        if (boundaryPrevious && (norm(previous.name) !== norm(item.name) || normProductVariant(previous.variant, previous.name) !== normProductVariant(item.variant, item.name))) {
          previous.identityUncertain = true;
          const warning = '跨批次连续讲解未发现实际换品信号，保留同一讲解；名称或规格差异待核对';
          if (!previous.review.includes(warning)) previous.review.push(warning);
        }
        if ((boundaryPrevious || chatContinuation || trailingChatContinuation || continuation || overlapContinuation) && normProductVariant(previous.variant, previous.name) !== normProductVariant(item.variant, item.name)) {
          previous.variantObservations ??= [];
          previous.variantObservations.push({ variant: item.variant, evidence });
          const warning = '同一讲解中的规格描述有差异，原话已保留，请核对具体规格';
          if (!previous.review.includes(warning)) previous.review.push(warning);
        }
        if (norm(previous.name) !== norm(item.name)) {
          if (previous.nameUncertain && !item.nameUncertain) {
            aliases.push({ name: previous.name, evidence: previous.evidence.slice(0, 3), ...(text(item.matchReason) ? { reason: item.matchReason } : {}) });
            previous.name = item.name;
            previous.nameUncertain = false;
          } else {
            aliases.push({ name: item.name, evidence, reason: item.matchReason });
          }
        }
        previous.aliases.push(...aliases.filter(alias => !previous.aliases.some(old => norm(old.name) === norm(alias.name))));
        previous.evidence.push(...evidence);
        if (explicit) previous.mergeEvidence.push({ reason: item.matchReason, evidence: evidenceFor(item.matchEvidence, window) });
        known.set(item.key, previous);
        if (!previous.nameUncertain) {
          const variantKey = normProductVariant(previous.variant, previous.name);
          if (normProductName(previous.name)) knownByName.set(`${normProductName(previous.name)}\0${variantKey}`, previous);
          for (const alias of previous.aliases ?? []) {
            const aliasKey = normProductName(alias.name);
            if (aliasKey.length >= 3) knownByName.set(`${aliasKey}\0${variantKey}`, previous);
          }
        }
      } else {
        const collision = Boolean(previous);
        previous = { id: id('product', [sourceId, item.key, collision ? w : '', item.name, item.variant]), key: collision ? `${item.key}@${w}` : item.key, name: item.name, variant: item.variant, sourceIds: [sourceId], aliases, evidence, mergeEvidence: [], identityUncertain: Boolean(item.identityUncertain || collision), ...(item.nameUncertain !== undefined ? { nameUncertain: item.nameUncertain } : {}), review: ['仅依据转写，画面待核实', ...(item.identityUncertain || collision ? ['商品身份或规格待确认，未自动归并'] : []), ...(ambiguousBoundary ? ['相邻窗口可能是同一次商品讲解，但规格描述不同；请核对后连接，已有分析将按原范围保留'] : [])], origin: 'ai-discovery', discoveryRunId: runId };
        products.push(previous);
        known.set(previous.key, previous);
        if (!previous.nameUncertain && normProductName(previous.name)) knownByName.set(`${normProductName(previous.name)}\0${normProductVariant(previous.variant, previous.name)}`, previous);
      }
      local.set(item.key, previous);
    }
    for (const range of result.ranges) {
      if (!range || !Number.isInteger(range.firstCue) || !Number.isInteger(range.lastCue) || range.firstCue < window.firstCue || range.lastCue > window.lastCue || range.lastCue < range.firstCue || !['lecture', 'mixed', 'mention', 'uncertain', 'transition'].includes(range.kind) || !text(range.reason)) invalid('讲解范围或时间索引无效');
      const evidence = evidenceFor(range.evidence, window);
      if (range.lastCue < window.coreFirst || range.firstCue > window.coreLast) continue;
      if (range.scopeStatus !== undefined && !['confirmed', 'uncertain'].includes(range.scopeStatus)) invalid('商品讲解归属状态无效');
      const base = { ...(range.scopeStatus ? { scopeStatus: range.scopeStatus } : {}), sourceId, startMs: cues[range.firstCue].startMs, endMs: Math.max(...cues.slice(range.firstCue, range.lastCue + 1).map(c => c.endMs)), firstCue: range.firstCue, lastCue: range.lastCue, windowIndices: [w], evidence, reason: range.reason, review: ['仅依据转写，画面待核实'], origin: 'ai-discovery', discoveryRunId: runId };
      if (range.kind === 'lecture') {
        const product = local.get(range.key);
        if (!product) invalid('讲解引用无效商品');
        ranges.push({ ...base, productId: product.id });
      } else {
        if (range.key !== null) invalid('未确认内容不得强行归属商品');
        const entry = { ...base, kind: range.kind };
        if (chatTransition(entry)) chitchat.push(entry);
        else unassigned.push(entry);
      }
    }
    issues.push(...result.issues);
  }
  // A disputed context cue must not discard minutes of otherwise confirmed speech.
  // Keep only the disputed overlap unassigned; old, unconfirmed ranges still need review in full.
  const conflicts = new Map();
  const conflict = (index, other) => {
    const range = ranges[index];
    if (range.firstCue > other.lastCue || other.firstCue > range.lastCue) return;
    const spans = conflicts.get(index) ?? [];
    spans.push([Math.max(range.firstCue, other.firstCue), Math.min(range.lastCue, other.lastCue)]);
    conflicts.set(index, spans);
  };
  for (let a = 0; a < ranges.length; a++) for (let b = a + 1; b < ranges.length; b++) if (ranges[a].productId !== ranges[b].productId) { conflict(a, ranges[b]); conflict(b, ranges[a]); }
  ranges.forEach((range, index) => unassigned.forEach(item => conflict(index, item)));
  const fragment = (range, firstCue, lastCue) => ({ ...range, firstCue, lastCue, startMs: cues[firstCue].startMs,
    endMs: Math.max(...cues.slice(firstCue, lastCue + 1).map(cue => cue.endMs)),
    evidence: range.evidence.filter(item => item.cue >= firstCue && item.cue <= lastCue) });
  const accepted = ranges.flatMap((range, index) => {
    if (!conflicts.has(index)) return [range];
    const spans = range.scopeStatus === 'confirmed' ? conflicts.get(index).sort((a, b) => a[0] - b[0]) : [[range.firstCue, range.lastCue]];
    const cuts = [];
    for (const span of spans) {
      const previous = cuts.at(-1);
      if (previous && span[0] <= previous[1] + 1) previous[1] = Math.max(previous[1], span[1]);
      else cuts.push([...span]);
    }
    const kept = [];
    const keep = (first, last) => {
      const part = fragment(range, first, last);
      part.review = [...part.review, '相邻边界有归属冲突，本段保留原模型已确认的非冲突内容'];
      if (!part.evidence.length) {
        part.scopeStatus = 'uncertain';
        part.evidence = [{ cue: first, text: cues[first].text, startMs: cues[first].startMs, endMs: cues[first].endMs }];
      }
      kept.push(part);
    };
    let first = range.firstCue;
    for (const [start, end] of cuts) {
      if (start > first) keep(first, start - 1);
      const { productId: ignored, ...base } = fragment(range, start, end);
      unassigned.push({ ...base, kind: 'mixed', scopeStatus: 'uncertain', reason: '跨窗口商品归属冲突，需人工核对' });
      first = end + 1;
    }
    if (first <= range.lastCue) keep(first, range.lastCue);
    return kept;
  }).sort((a, b) => a.firstCue - b.firstCue || a.lastCue - b.lastCue);
  // A model may switch product keys or use a shorter name at a window edge.
  // Flag likely continuity for review; names alone cannot prove matching SKUs.
  const sharedName = (left, right) => {
    const a = norm(left).replace(/\s+/g, ''), b = norm(right).replace(/\s+/g, '');
    for (let n = 0; n <= a.length - 3; n++) if (b.includes(a.slice(n, n + 3))) return true;
    return false;
  };
  for (let index = 1; index < accepted.length; index++) {
    const old = accepted[index - 1], next = accepted[index];
    if (old.productId === next.productId || old.scopeStatus !== 'confirmed' || next.scopeStatus !== 'confirmed' || old.windowIndices.at(-1) + 1 !== next.windowIndices[0] || !continuous(old.lastCue, next.firstCue)) continue;
    const first = products.find(product => product.id === old.productId), second = products.find(product => product.id === next.productId);
    if (!first || !second || !sharedName(first.name, second.name)) continue;
    const warning = '相邻窗口可能是同一次商品讲解，但名称或规格不同；请核对后连接，已有分析将按原范围保留';
    for (const product of [first, second]) if (!product.review.includes(warning)) product.review.push(warning);
    issues.push(warning);
  }
  const isGapCoveredByStoryOrChat = (lastCue, firstCue) => {
    if (firstCue <= lastCue + 1) return true;
    const ackRe = /^(?:嗯+|啊+|哦+|呃+|对|对的|是|是的|好的|好|没错)[。！!，,？?\s]*$/u;
    for (let idx = lastCue + 1; idx < firstCue; idx++) {
      if (ackRe.test(String(cues[idx]?.text ?? '').trim())) continue;
      const covered = chitchat.some(c => c.kind === 'transition' && c.firstCue <= idx && c.lastCue >= idx);
      if (!covered) return false;
    }
    return true;
  };
  const merged = [];
  for (const range of accepted) {
    const prev = merged.findLast(old => {
      if (old.productId !== range.productId) return false;
      if (skippedChatBridges.has(`${old.productId}:${old.lastCue}:${range.firstCue}`)) return false;
      if (cues.slice(Math.min(old.lastCue, range.firstCue), Math.max(old.lastCue, range.firstCue) + 1).some(cue => switchProduct.test(cue.text))) return false;
      const adjacent = old.windowIndices.at(-1) + 1 === range.windowIndices[0] && (old.scopeStatus === 'confirmed' && range.scopeStatus === 'confirmed' || continuesColourDemo(old, range))
        && !switchProduct.test(`${cues[old.lastCue].text} ${cues[range.firstCue].text}`);
      const sameWindow = old.windowIndices.at(-1) === range.windowIndices[0]
        && old.scopeStatus !== 'uncertain' && range.scopeStatus !== 'uncertain'
        && continuous(old.lastCue, range.firstCue)
        && !switchProduct.test(`${cues[old.lastCue].text} ${cues[range.firstCue].text}`)
        && !accepted.some(other => other.productId !== old.productId && other.firstCue < range.firstCue && other.lastCue > old.lastCue);
      const shortUncoveredGap = range.firstCue > old.lastCue
        && (range.firstCue - old.lastCue - 1) <= 5
        && (cues[range.firstCue].startMs - cues[old.lastCue].endMs) <= 15_000;
      const gapCovered = isGapCoveredByStoryOrChat(old.lastCue, range.firstCue);
      const throughChat = (adjacent || old.windowIndices.at(-1) === range.windowIndices[0] && old.scopeStatus === 'confirmed' && range.scopeStatus === 'confirmed') && chatGap(old.lastCue, range.firstCue)
        && (shortUncoveredGap || gapCovered)
        && !accepted.some(other => other.productId !== old.productId && other.firstCue < range.firstCue && other.lastCue > old.lastCue)
        && !unassigned.some(other => !chatTransition(other) && other.firstCue < range.firstCue && other.lastCue > old.lastCue);
      const throughStoryBridge = old.scopeStatus === 'confirmed' && range.scopeStatus === 'confirmed'
        && gapCovered
        && !hasConflictingBoundaryStyleOrPrice(old, range, products.find(p => p.id === old.productId)?.variant, products.find(p => p.id === range.productId)?.variant)
        && !cues.slice(old.lastCue, range.firstCue + 1).some(cue => switchProduct.test(cue.text))
        && !accepted.some(other => other.productId !== old.productId && other.firstCue < range.firstCue && other.lastCue > old.lastCue)
        && !unassigned.some(other => !chatTransition(other) && other.firstCue < range.firstCue && other.lastCue > old.lastCue);
      return throughChat || throughStoryBridge || (range.firstCue <= old.lastCue || sameWindow || adjacent && continuous(old.lastCue, range.firstCue)) && !unassigned.some(u => u.firstCue <= range.firstCue && u.lastCue >= old.lastCue);
    });
    if (prev) {
      const mergedGapMs = range.firstCue > prev.lastCue ? cues[range.firstCue].startMs - cues[prev.lastCue].endMs : 0;
      prev.lastCue = Math.max(prev.lastCue, range.lastCue);
      prev.endMs = Math.max(prev.endMs, range.endMs);
      prev.windowIndices = [...new Set([...prev.windowIndices, ...range.windowIndices])];
      prev.evidence.push(...range.evidence);
      if (mergedGapMs > 180_000) {
        const note = '同一商品跨较长故事间隔连续合并，请核对中间区间是否全为同品内容';
        if (!prev.review.includes(note)) prev.review.push(note);
      }
      if (prev.scopeStatus === 'uncertain' || range.scopeStatus === 'uncertain') prev.scopeStatus = 'uncertain';
      else if (prev.scopeStatus !== range.scopeStatus) delete prev.scopeStatus;
    }
    else merged.push({ ...range });
  }
  const intervalIds = new Set();
  const rawIntervals = merged.map(range => ({ ...range, id: id('interval', [sourceId, range.productId, range.firstCue, range.lastCue]) })).filter(range => { if (intervalIds.has(range.id)) return false; intervalIds.add(range.id); return true; });
  const LIVE_SELL_ACTION_RE = /(?:上链接|(?:去|在|上|看|点)?(?:一号链接|二号链接|小黄车)(?:里|里面|上)?(?:直接|赶紧|去|来)?(?:拍|抢|下单|锁单)|拼手速|321|三二一|改价|改到|改成|直接拍|赶紧抢|下单|锁单|拍下|拍一发|到手价|成交价|破价|(?:喜欢的?|需要的?|想要的?)拍|拍(?:它|这个|这件|这款|一下)|给你们拍)/u;
  const LECTURE_SUBSTANCE_RE = /(?:面料|材质|成分|版型|尺码|含量|填充|克重|白鸭绒|鹅绒|纯棉|羊毛|羊绒|牛皮|纯牛皮|显瘦|加厚|防风|防泼水|透气|亲肤|弹力|工艺|走线|刺绣|毛巾绣|保质期|送.*赠)/u;
  const FUTURE_PREVIEW_CLAUSE_RE = /(?:明天|下次|下场|下回|待会|一会|等会|下播前?|预告|剧透)[^，,。！？!?；;]*(?:[，,]\s*(?!现在|马上|今天|赶紧|拼手速)(?:到手价?|破价|改到|改成|上链接|一号链接|二号链接|小黄车)[^，,。！？!?；;]*)?/gu;
  const hasCurrentLiveSellAction = (txt) => {
    const nonFuture = String(txt ?? '').replace(FUTURE_PREVIEW_CLAUSE_RE, ' ');
    if (LIVE_SELL_ACTION_RE.test(nonFuture)) return true;
    if (LECTURE_SUBSTANCE_RE.test(nonFuture)) return true;
    return extractCurrentPriceAmount(nonFuture) !== null;
  };
  const ENDING_PREVIEW_RE = /(?:明天(?:给你们|再)?(?:上|讲|播|来)|下(?:次|场|回)(?:给你们|再)?(?:上|讲|播)|下播前?(?:预告|剧透)|(?:预告|剧透)一下|留到明天|改天再(?:讲|上|播)|今天不上了|先不上了)/u;
  const OPENING_WARMUP_RE = /(?:刚开播|先暖场|开场(?:预告|暖场|福利)|今天(?:整场)?预告|待会(?:给你们)?(?:上|讲)|一会(?:给你们)?(?:上|讲)|等会(?:给你们)?(?:上|讲)|先把人数|先等一下人|开播福利预告)/u;
  const skippedBoundaryProductIds = new Set();
  const orderedIntervalIndices = rawIntervals
    .map((iv, idx) => ({ iv, idx }))
    .sort((a, b) => a.iv.firstCue - b.iv.firstCue || a.iv.lastCue - b.iv.lastCue)
    .map(entry => entry.idx);
  const droppedIntervalIndices = new Set();
  if (orderedIntervalIndices.length >= 1) {
    const firstIdx = orderedIntervalIndices[0];
    const firstIv = rawIntervals[firstIdx];
    const firstText = cues.slice(firstIv.firstCue, firstIv.lastCue + 1).map(c => c.text).join('');
    if (firstIv.startMs <= 180_000
      && (firstIv.endMs - firstIv.startMs) <= 60_000
      && (OPENING_WARMUP_RE.test(firstText) || /暖场|开场预告|整场预告/u.test(firstIv.reason ?? ''))
      && !hasCurrentLiveSellAction(firstText)) {
      droppedIntervalIndices.add(firstIdx);
      skippedBoundaryProductIds.add(firstIv.productId);
      chitchat.push({
        sourceId,
        startMs: firstIv.startMs,
        endMs: firstIv.endMs,
        firstCue: firstIv.firstCue,
        lastCue: firstIv.lastCue,
        windowIndices: firstIv.windowIndices,
        evidence: firstIv.evidence,
        reason: '开场暖场预告，跳过分析与拼结构',
        review: ['仅依据转写，画面待核实'],
        origin: 'ai-discovery',
        discoveryRunId: runId,
        kind: 'transition',
      });
    }
    const lastIdx = orderedIntervalIndices.at(-1);
    if (lastIdx !== undefined && !droppedIntervalIndices.has(lastIdx)) {
      const lastIv = rawIntervals[lastIdx];
      const lastText = cues.slice(lastIv.firstCue, lastIv.lastCue + 1).map(c => c.text).join('');
      if ((lastIv.endMs - lastIv.startMs) <= 90_000
        && (durationMs - lastIv.startMs) <= Math.max(180_000, durationMs * 0.12)
        && (ENDING_PREVIEW_RE.test(lastText) || /预告|剧透|下播/u.test(lastIv.reason ?? ''))
        && !hasCurrentLiveSellAction(lastText)) {
        droppedIntervalIndices.add(lastIdx);
        skippedBoundaryProductIds.add(lastIv.productId);
        chitchat.push({
          sourceId,
          startMs: lastIv.startMs,
          endMs: lastIv.endMs,
          firstCue: lastIv.firstCue,
          lastCue: lastIv.lastCue,
          windowIndices: lastIv.windowIndices,
          evidence: lastIv.evidence,
          reason: '结尾预告片段，跳过分析与拼结构',
          review: ['仅依据转写，画面待核实'],
          origin: 'ai-discovery',
          discoveryRunId: runId,
          kind: 'transition',
        });
      }
    }
  }
  const intervals = droppedIntervalIndices.size
    ? rawIntervals.filter((_, idx) => !droppedIntervalIndices.has(idx))
    : rawIntervals;
  const finalProducts = skippedBoundaryProductIds.size
    ? products.filter(p => !skippedBoundaryProductIds.has(p.id) || intervals.some(iv => iv.productId === p.id))
    : products;
  const seen = new Set();
  const pending = unassigned.filter(range => { const key = JSON.stringify([range.firstCue, range.lastCue, range.kind]); if (seen.has(key)) return false; seen.add(key); return true; }).map(range => ({ ...range, id: id('unassigned', [sourceId, range.firstCue, range.lastCue, range.kind]) }));
  const silentChitchat = chitchat.map(range => ({ ...range, id: id('chitchat', [sourceId, range.firstCue, range.lastCue, range.kind]) }));
  // Uncovered cues stay explicitly unassigned; a successful job does not imply complete recognition.
  // Pure chitchat stays silently in the original video and never enters the pending queue.
  let start = null;
  for (let n = 0; n <= cues.length; n++) {
    const covered = n === cues.length || [...intervals, ...pending, ...silentChitchat].some(r => r.firstCue <= n && r.lastCue >= n);
    if (!covered && start === null) start = n;
    if (covered && start !== null) {
      pending.push({ id: id('unassigned', [sourceId, start, n - 1, 'uncovered']), sourceId, startMs: cues[start].startMs, endMs: Math.max(...cues.slice(start, n).map(c => c.endMs)), firstCue: start, lastCue: n - 1, kind: 'uncertain', reason: '模型未归属的转写，待人工确认', evidence: [], review: ['画面待核实'], origin: 'ai-discovery', discoveryRunId: runId }); start = null;
    }
  }
  return { runId, sourceId, version: DISCOVERY_VERSION, products: finalProducts, intervals, unassigned: pending.sort((a, b) => a.startMs - b.startMs), ...(silentChitchat.length ? { chitchat: silentChitchat.sort((a, b) => a.startMs - b.startMs) } : {}), issues: [...new Set([...issues, '仅检查转写，未检查原音及画面'])], windows: windows.length };
}

export async function discoverProducts({ sourceId, runId, durationMs, cues: input, client, maxBytes, contextCues, cueEncoding = DISCOVERY_CUE_ENCODING, completed = [], onWindow = async () => {} }) {
  const cues = validateDiscoveryCues(input, durationMs), encoding = normalizeDiscoveryCueEncoding(cueEncoding), windows = discoveryWindows(cues, { maxBytes, contextCues, cueEncoding: encoding });
  if (typeof client !== 'function') throw new Error('商品识别服务未启用');
  const results = [...completed];
  if (results.length > windows.length) invalid('保存的分窗状态不匹配');
  for (let n = results.length; n < windows.length; n++) {
    const window = windows[n];
    const knownProducts = [];
    const partial = results.length ? combineDiscoveryWindows({ sourceId, runId, durationMs, cues, windows: windows.slice(0, n), results }) : null;
    const validatedProducts = partial?.products ?? [];
    for (const { key, name, variant, nameUncertain, identityUncertain } of validatedProducts) {
      const entry = { key, name, variant, ...(nameUncertain !== undefined ? { nameUncertain } : {}), identityUncertain };
      // Keep prior identity context bounded separately from the cue payload budget.
      if (Buffer.byteLength(JSON.stringify([...knownProducts, entry]), 'utf8') > 8000) break;
      knownProducts.push(entry);
    }
    let previousWindowTrailingProduct;
    if (n > 0 && partial) {
      const prevWin = windows[n - 1], lastRange = partial.intervals.filter(r => r.windowIndices?.at(-1) === n - 1 && r.scopeStatus === 'confirmed').sort((a, b) => a.lastCue - b.lastCue).at(-1);
      if (lastRange && lastRange.lastCue >= prevWin.coreFirst && !partial.intervals.some(r => r.firstCue > lastRange.lastCue) && !partial.unassigned.some(u => u.firstCue > lastRange.lastCue && u.firstCue <= prevWin.coreLast)) {
        const p = validatedProducts.find(prod => prod.id === lastRange.productId);
        if (p) previousWindowTrailingProduct = { key: p.key, name: p.name, variant: p.variant, lastCue: lastRange.lastCue };
      }
    }
    const result = await client({ system: DISCOVERY_PROMPT, input: buildDiscoveryRequestInput({ sourceId, durationMs, window, knownProducts, previousWindowTrailingProduct, cueEncoding: encoding }) });
    // Validate each reply before persisting it as a completed paid window.
    combineDiscoveryWindows({ sourceId, runId, durationMs, cues, windows: [window], results: [result] });
    results.push(result);
    await onWindow({ index: n, windows: windows.length, results: structuredClone(results) });
  }
  return combineDiscoveryWindows({ sourceId, runId, durationMs, cues, windows, results });
}
