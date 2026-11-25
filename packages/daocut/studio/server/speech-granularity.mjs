// @ts-check
/** Pure sentence-level granularity, filler trimming, emotion-hook preservation, visual-action protection, and core-tier classification. */

const STRIP_PUNCT = /^[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+|[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+$/gu;

const FILLER_EXACT_RE = /^(?:(?:老铁们?|家人们|姐妹们|兄弟们|朋友们|宝宝们|老粉们?|新粉们?|大家|你们|咱们)(?:啊|呀|哈|呢|哇|看|听我说|你看|注意看)?|(?:所以|就是说?|那个|那什么|然后|对吧|行吧|好吧|是不是|真的|其实)(?:呢|呀|啊|哈|哦)?|我(?:跟你|跟你们|给你|给你们|问|就问|先)说(?:一下|哈|啊)?|你看(?:呀|啊|哈)?|给我(?:拿个|拿一下|上一?下)?(?:样板|样品|链接)?|换好电池了|扣个[1一]|打个[1一]|上\d+单(?:然后上衣服)?|好的|是的|嗯+|啊+|哦+|哈+|对+|行+|来+|来了)$/u;

const LEADING_FILLER_TOKEN_RE = /^(?:老铁们?|家人们|姐妹们|兄弟们|朋友们|老粉|大家|所以呢|就是说|那个|那什么|然后呢|哎呀|你看|我跟你说|我问你|啊|嗯|哦|对|好|来)$/u;
const TRAILING_FILLER_TOKEN_RE = /^(?:啊|呀|哈|呢|吧|哦|哇|嗯|嘛)$/u;

const EMOTION_PHRASE_RE = /(?:疯了|都?颤抖|真没见过这么玩|不服就干|别气我(?:了)?|太吓人(?:了)?|可遇不可求|绝了|炸了|牛的打牛|有多牛|赚死了|白捡一样?|一毛(?:钱)?不赚|大?破价|闭眼冲|必买(?:呀)?|抢疯了?|太夸张了?|吓你一跳|服了|太牛了?)/gu;

const ASR_HIGH_EMOTION = new Set(['excited', 'angry', 'surprised', 'happy', 'enthusiastic', 'urgent']);
const ASR_HIGH_EVENTS = new Set(['laughter', 'exclamation', 'cheering', 'gasp', 'scream', 'applause']);

const VISUAL_ACTION_RE = /(?:(?:你看|看看|看这|看下|摸摸?|拉一?拉|扯一?扯|涂了?|试一?试|测一?测|展示|特写).{0,10}(?:弹性|弹力|区别|纹路|饱满|包边|走线|厚度|毛|绒|面料|水分|油分|上身|版型|细节|好评|截图|报告|对比|色沉)|给你(?:试|看)一下|你摸摸|看区别|看这里|立马饱满|这是涂了的手|这是没涂|上身的感觉|多顺多亮)/u;

const PRICE_COMPARISON_RE = /(?:原价|平时|专柜|实体店|全网比|价格对比|对比价格|市场价|平时卖|四五百|五六百|人家卖|别人卖|他们卖|外面卖|同行(?:拿货|卖)?|比.{0,8}(?:便宜|划算|值))|(?:269|251|219|150|129|79|77|69).{0,24}(?:70|69|59|39|29|25|只收|包装钱|改价|清货)/u;

const PRIMARY_CORE_RE = /(?:专利|重组|胶原|成分|防脱|特证|全羊毛|美丽诺|自发热|加绒|加厚|不起球|抗皱|淡纹|修护|舒缓|保湿|爆水|防水|防风|显瘦|遮副乳|不用发膜|顺滑|四五百|五六百|PK|实测|效果)/u;
const SECONDARY_CORE_RE = /(?:颜色|主推色?|白色|黑色|米色|尺码|卡码|男生|小男孩|小个子|高个子|梨形|洗|弄不脏|耐脏|包边|走线|肩线|长度|公分|干活|看小孩|溜娃|百搭|靴子|香味|调香|回购|评价|99%|销量第?一|保时捷|宾利)/u;

const cleanSpan = (/** @type {unknown} */ text) => String(text ?? '').replace(STRIP_PUNCT, '').trim();

/**
 * Return true when text is purely conversational filler or stage-crew chitchat.
 * @param {string} text
 */
export function isFillerText(text) {
  const clean = cleanSpan(text);
  if (!clean) return true;
  if (EMOTION_PHRASE_RE.test(clean)) {
    EMOTION_PHRASE_RE.lastIndex = 0;
    return false;
  }
  EMOTION_PHRASE_RE.lastIndex = 0;
  if (VISUAL_ACTION_RE.test(clean)) return false;
  if (/\d+(?:\.\d+)?\s*(?:元|块|折|件|瓶|袋|盒|单|斤|克|毫升|ml|公分|cm|度|%)/iu.test(clean)) return false;
  if (FILLER_EXACT_RE.test(clean)) return true;
  const parts = clean.split(/[，,。！？!?；;、\s]+/u).map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => FILLER_EXACT_RE.test(part));
}

/**
 * Detect emotion hook using both Seed-ASR 2.0 emotion/event labels and text cues.
 * @param {string} text
 * @param {Array<{ emotion?: string, events?: string[], additions?: { emotion?: string, events?: string[] } }>} [cues]
 */
export function detectEmotionHook(text, cues = []) {
  const sourceText = String(text ?? '');
  const triggers = [];
  let asrEmotion = '';
  for (const cue of cues) {
    const emotion = String(cue?.emotion ?? cue?.additions?.emotion ?? '').trim().toLowerCase();
    if (emotion && ASR_HIGH_EMOTION.has(emotion)) {
      asrEmotion = emotion;
      triggers.push(`asr:${emotion}`);
    }
    const events = [
      ...(Array.isArray(cue?.events) ? cue.events : []),
      ...(Array.isArray(cue?.additions?.events) ? cue.additions.events : []),
    ];
    for (const ev of events) {
      const clean = String(ev ?? '').trim().toLowerCase();
      if (clean && ASR_HIGH_EVENTS.has(clean)) triggers.push(`asr-event:${clean}`);
    }
  }
  EMOTION_PHRASE_RE.lastIndex = 0;
  const textMatches = [...sourceText.matchAll(EMOTION_PHRASE_RE)].map((m) => m[0]);
  EMOTION_PHRASE_RE.lastIndex = 0;
  for (const phrase of textMatches) triggers.push(`phrase:${phrase}`);
  const exclamations = sourceText.match(/[！!]/gu)?.length ?? 0;
  if (exclamations >= 2 || /[！!]{2,}/u.test(sourceText)) triggers.push('punctuation:exclamation');

  const uniqueTriggers = [...new Set(triggers)];
  const hasAsr = uniqueTriggers.some((t) => t.startsWith('asr'));
  const hasText = uniqueTriggers.some((t) => !t.startsWith('asr'));
  const source = hasAsr && hasText ? 'hybrid' : hasAsr ? 'asr' : hasText ? 'text' : 'none';
  return {
    isEmotionHook: uniqueTriggers.length > 0,
    emotion: asrEmotion || (hasText ? 'high-arousal' : null),
    triggers: uniqueTriggers,
    source,
  };
}

/**
 * Detect whether a segment depends on or demonstrates visual product actions so it is protected from trimming.
 * @param {string} text
 * @param {{ actionDemo?: boolean, productCloseup?: boolean } | null} [visualTag]
 */
export function detectVisualActionCue(text, visualTag = null) {
  const sourceText = String(text ?? '');
  const textMatched = VISUAL_ACTION_RE.test(sourceText);
  const visualMatched = Boolean(visualTag?.actionDemo || visualTag?.productCloseup);
  return {
    actionProtected: textMatched || visualMatched,
    ...(textMatched && visualMatched ? { reason: 'speech-and-visual-demo' }
      : textMatched ? { reason: 'speech-visual-demo' }
      : visualMatched ? { reason: 'visual-action-closeup' }
      : {}),
  };
}

/**
 * Trim pure conversational filler cues at the start/end of a multi-cue candidate without harming emotion hooks, visual demos, or cited evidence.
 * @param {{ firstCue: number, lastCue: number, price?: { evidence?: number[] }, subject?: { evidence?: number[] } }} item
 * @param {Array<{ text: string, emotion?: string, events?: string[] }>} cues
 * @param {{ protectEmotion?: boolean, protectAction?: boolean }} [options]
 */
export function trimFillerBoundaryCues(item, cues, { protectEmotion = true, protectAction = true } = {}) {
  let firstCue = item.firstCue;
  let lastCue = item.lastCue;
  if (!Number.isInteger(firstCue) || !Number.isInteger(lastCue) || firstCue >= lastCue) {
    return { firstCue, lastCue, trimmedLeadingCount: 0, trimmedTrailingCount: 0 };
  }
  const protectedCues = new Set([
    ...(Array.isArray(item.price?.evidence) ? item.price.evidence : []),
    ...(Array.isArray(item.subject?.evidence) ? item.subject.evidence : []),
  ]);
  const canTrimCue = (/** @type {number} */ index) => {
    if (protectedCues.has(index)) return false;
    const cue = cues[index];
    if (!cue || !isFillerText(cue.text)) return false;
    if (protectEmotion && detectEmotionHook(cue.text, [cue]).isEmotionHook) return false;
    if (protectAction && detectVisualActionCue(cue.text).actionProtected) return false;
    return true;
  };
  let trimmedLeadingCount = 0;
  let trimmedTrailingCount = 0;
  while (firstCue < lastCue && canTrimCue(firstCue)) {
    firstCue += 1;
    trimmedLeadingCount += 1;
  }
  while (lastCue > firstCue && canTrimCue(lastCue)) {
    lastCue -= 1;
    trimmedTrailingCount += 1;
  }
  return { firstCue, lastCue, trimmedLeadingCount, trimmedTrailingCount };
}

/**
 * Compute optional word-level millisecond trim bounds inside a candidate when word timestamps are present.
 * Never mutates the candidate's authoritative cue boundaries; stores suggestion in granularity metadata.
 * @param {Array<{ startMs: number, endMs: number, text: string, emotion?: string, events?: string[], additions?: { emotion?: string, events?: string[] } }>} lines
 * @param {Array<{ text?: string, token?: string, startMs?: number, endMs?: number, start?: number, end?: number }>} [words]
 * @param {{ protectEmotion?: boolean, protectAction?: boolean }} [options]
 */
export function computeWordLevelTrim(lines, words = [], { protectEmotion = true, protectAction = true } = {}) {
  if (!Array.isArray(lines) || !lines.length || !Array.isArray(words) || !words.length) return null;
  const spanStart = Math.min(...lines.map((c) => c.startMs));
  const spanEnd = Math.max(...lines.map((c) => c.endMs));
  const spanText = lines.map((c) => c.text).join('');
  if (protectEmotion && detectEmotionHook(spanText, lines).isEmotionHook) return null;
  if (protectAction && detectVisualActionCue(spanText).actionProtected) return null;

  const normalized = words
    .map((w) => ({
      text: String(w.text ?? w.token ?? ''),
      startMs: Number.isFinite(w.startMs) ? Number(w.startMs) : Math.round(Number(w.start) * 1000),
      endMs: Number.isFinite(w.endMs) ? Number(w.endMs) : Math.round(Number(w.end) * 1000),
    }))
    .filter((w) => w.text.trim() && Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.startMs >= spanStart && w.endMs <= spanEnd);
  if (normalized.length < 2) return null;

  let head = 0;
  let tail = normalized.length - 1;
  const strippedLeading = [];
  const strippedTrailing = [];
  while (head < tail && LEADING_FILLER_TOKEN_RE.test(cleanSpan(normalized[head].text))) {
    strippedLeading.push(normalized[head].text);
    head += 1;
  }
  while (tail > head && TRAILING_FILLER_TOKEN_RE.test(cleanSpan(normalized[tail].text))) {
    strippedTrailing.push(normalized[tail].text);
    tail -= 1;
  }
  if (!strippedLeading.length && !strippedTrailing.length) return null;
  const kept = normalized.slice(head, tail + 1);
  const trimmedText = kept.map((w) => w.text).join('').trim();
  if (cleanSpan(trimmedText).length < 2) return null;
  const firstKept = kept[0];
  const lastKept = kept[kept.length - 1];
  if (!firstKept || !lastKept) return null;
  return {
    startMs: firstKept.startMs,
    endMs: lastKept.endMs,
    text: trimmedText,
    strippedLeading,
    strippedTrailing,
  };
}

/**
 * Identify price-comparison / price-drop anchor statements suitable for top-priority hooks.
 * @param {string} text
 * @param {string[]} [roles]
 */
export function isPriceComparisonText(text, roles = []) {
  const sourceText = String(text ?? '');
  if (!roles.includes('price') && !roles.includes('offer') && !/\d/u.test(sourceText)) return false;
  return PRICE_COMPARISON_RE.test(sourceText);
}

/**
 * Classify `core` candidates into `'primary'` (core buying reason) vs `'secondary'` (supplementary detail/angle).
 * Respects any explicit `coreTier` already present on candidate composition metadata.
 * @param {Array<{ id: string, text: string, startMs?: number, tags?: string[], details?: any }>} candidates
 * @returns {Map<string, 'primary' | 'secondary'>}
 */
export function classifyCoreTiers(candidates = []) {
  const result = new Map();
  const cores = candidates.filter((c) => {
    const roles = c?.details?.composition?.roles ?? [];
    return roles.includes('core') || c?.tags?.includes('卖点');
  });
  if (!cores.length) return result;

  const scored = cores.map((c, index) => {
    const explicit = c?.details?.composition?.coreTier;
    const text = String(c?.text ?? '');
    const roles = c?.details?.composition?.roles ?? [];
    const primaryHits = text.match(new RegExp(PRIMARY_CORE_RE.source, 'gu'))?.length ?? 0;
    const secondaryHits = text.match(new RegExp(SECONDARY_CORE_RE.source, 'gu'))?.length ?? 0;
    let score = primaryHits * 3 - secondaryHits * 2;
    if (roles.includes('intro')) score += 1;
    if (roles.includes('pain')) score += 1;
    const topicKey = cleanSpan(text).replace(/[0-9a-zA-Z]+/gu, '#').slice(0, 14) || c.id;
    return { id: c.id, index, startMs: c.startMs ?? index, explicit, score, topicKey };
  });

  const hasExplicitPrimary = scored.some((item) => item.explicit === 'primary');
  const maxPrimaryTopics = scored.length >= 4 ? 2 : 1;
  const rankedTopics = [...scored]
    .sort((a, b) => b.score - a.score || a.startMs - b.startMs || a.index - b.index);
  const primaryTopics = new Set();
  if (!hasExplicitPrimary) {
    for (const item of rankedTopics) {
      if (item.explicit === 'secondary') continue;
      if (primaryTopics.size >= maxPrimaryTopics) break;
      primaryTopics.add(item.topicKey);
    }
  }

  for (const item of scored) {
    if (item.explicit === 'primary' || item.explicit === 'secondary') {
      result.set(item.id, item.explicit);
    } else if (hasExplicitPrimary) {
      result.set(item.id, 'secondary');
    } else {
      result.set(item.id, primaryTopics.has(item.topicKey) ? 'primary' : 'secondary');
    }
  }
  return result;
}
