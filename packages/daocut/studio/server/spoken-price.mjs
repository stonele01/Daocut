/** Single source of truth for parsing and validating Chinese/Arabic live-stream spoken price expressions. */

export const CN_DIGIT = Object.freeze({ 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 });
export const CN_DIGIT_WITH_YAO = Object.freeze({ ...CN_DIGIT, 幺: 1 });

const MEASUREMENT_UNIT_RE = /\d+(?:\.\d+)?\s*(?:公分|厘米|毫米|cm|mm|斤|公斤|kg|克|g|毫升|ml|码|号|°|度)/giu;
const DATE_ACTIVITY_RE = /9\.9\s*新品首发|双十[一二]/gu;
const COUNTDOWN_TOKEN_RE = /(?:(?:倒数|倒计时|数[三3]个数|拼手速|上链接|准备|最后)[，,、\s]*)?(?:3[，,、\s]*2[，,、\s]*1|三[，,、\s]*二[，,、\s]*一)(?=$|[，,。！？!；;\s]|上链接|链接|拍|抢|冲)/gu;
const COUNT_WORDS_RE = /数[三3]个数/gu;
const HEIGHT_SPOKEN_RE = /(?:身高)?(?:[一1]|两|2)\s*米\s*(?:零?[一二三四五六七八九\d]{1,2}|[四五六七八九]\d?)(?:[零〇一二三四五六七八九\d])?/gu;
const NON_CURRENCY_UNIT_RE = /(?<![块元])(?:[一两三四五六七八九十几]|\d+(?:\.\d+)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九]百(?:零?[一二两三四五六七八九十]*)?|[一二两三四五六七八九]千(?:零?[一二两三四五六七八九百十]*)?)\s*(?:多|几|号链接|号车|号|型|克|g|kg|毫安|W|瓦|ml|毫升|%|％|折|单|件|瓶|盒|袋|包|片|套|支|双|条|个|次|天|年|月|日|小时|分钟|秒(?!杀)|倍|岁|个人|人|位|名|粉丝|款|色|斤|公斤|公分|厘米|毫米|mm|cm|m|码|米(?![上\s，,。！？!])|白?鸭?鹅?绒|绒子|的羽绒|万)/giu;
const STOCK_PREFIX_RE = /(?:再加|再上|再贴|加|上|限|(?:一共|共)\s*(?:就)?|约|大概|好几|来了)\s*(?:\d+(?:\.\d+)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九]百(?:零?[一二两三四五六七八九十]*)?|[一二两三四五六七八九]千(?:零?[一二两三四五六七八九百十]*)?|[一二两三四五六七八九]+)(?=\s*(?:单|件|条|袋|包|片|瓶|盒|盒装|套|双|个|号|车|[，,。！？!\s]|$))/gu;

const AMOUNT_PATTERN = /(?:[零〇一二两三四五六七八九十百千幺\d]+\s*[块元]\s*[零〇一二两三四五六七八九\d](?:\s*(?:毛|角))?|(?:\d+(?:\.\d{1,2})?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九幺]千(?:[零〇]?[一二两三四五六七八九百十]{0,6})?|[一二两三四五六七八九幺]百(?:[零〇]?[一二两三四五六七八九十]{0,4})?|(?!三二一|一二三)[一二两三四五六七八九幺][零〇一二三四五六七八九]{2}(?![十百千\d]))(?:\s*(?:块钱?|元|米))?|(?<![零〇一二两三四五六七八九几十百千幺\d])[二两三四五六七八九]\s*块钱?|(?<![零〇一二两三四五六七八九几十百千幺\d])[一二两三四五六七八九]\s*元|一块(?:块钱?|元|钱)?)/gu;

/** Parse Chinese integer string (including contextual 幺=1 in multi-digit/hundred expressions) up to <100000. */
export function parseChineseInt(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  let total = 0;
  let rest = s;
  const qian = rest.indexOf('千');
  if (qian >= 0) {
    const d = CN_DIGIT_WITH_YAO[rest.slice(0, qian)];
    if (d === undefined) return null;
    total += d * 1000;
    const rawRest = rest.slice(qian + 1);
    const hasLeadingZero = /^[零〇]/u.test(rawRest);
    rest = rawRest.replace(/^[零〇]+/u, '');
    if (!rest) return total;
    if (rest.length === 1 && CN_DIGIT[rest] !== undefined && !rest.includes('百') && !rest.includes('十')) {
      return total + (hasLeadingZero ? CN_DIGIT[rest] : CN_DIGIT[rest] * 100);
    }
  }
  const bai = rest.indexOf('百');
  if (bai >= 0) {
    const d = CN_DIGIT_WITH_YAO[rest.slice(0, bai)];
    if (d === undefined) return null;
    total += d * 100;
    const rawRest = rest.slice(bai + 1);
    const hasLeadingZero = /^[零〇]/u.test(rawRest);
    rest = rawRest.replace(/^[零〇]+/u, '');
    if (!rest) return total;
    if (rest.length === 1 && CN_DIGIT[rest] !== undefined) {
      return total + (hasLeadingZero ? CN_DIGIT[rest] : CN_DIGIT[rest] * 10);
    }
  }
  const shi = rest.indexOf('十');
  if (shi >= 0) {
    const tens = shi === 0 ? 1 : CN_DIGIT[rest.slice(0, shi)];
    if (tens === undefined) return null;
    total += tens * 10;
    rest = rest.slice(shi + 1);
    if (!rest) return total;
  }
  if (rest.length === 1 && CN_DIGIT[rest] !== undefined) return total + CN_DIGIT[rest];
  if (!s.includes('十') && !s.includes('百') && !s.includes('千') && s.length >= 2 && [...s].every(ch => CN_DIGIT_WITH_YAO[ch] !== undefined)) {
    return Number([...s].map(ch => CN_DIGIT_WITH_YAO[ch]).join(''));
  }
  return null;
}

/** Parse Arabic/Chinese amount token with optional 块/元/毛/钱/米 suffix. */
export function parseSpokenAmountToken(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (/^\d+(?:\.\d{1,2})?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
  }
  const kuaiDec = /^([零〇一二两三四五六七八九十百千幺\d]+)\s*[块元]\s*([零〇一二两三四五六七八九\d])(?:\s*(?:毛|角))?$/u.exec(s);
  if (kuaiDec) {
    const whole = parseChineseInt(kuaiDec[1]);
    if (whole === null || whole <= 0) return null;
    const dec = /^\d$/.test(kuaiDec[2]) ? Number(kuaiDec[2]) : CN_DIGIT[kuaiDec[2]];
    if (dec === undefined) return null;
    const val = Number((whole + dec / 10).toFixed(2));
    return val > 0 && val < 100000 ? val : null;
  }
  const clean = s.replace(/(?:块钱?|元|米)$/u, '').trim();
  const n = parseChineseInt(clean);
  return n !== null && n > 0 && n < 100000 ? n : null;
}

/** Strip non-currency numbers (dates, heights, measurements, stock counts, countdowns, ranges) before amount extraction. */
export function cleanNonCurrencyText(text) {
  return String(text ?? '')
    .replace(DATE_ACTIVITY_RE, ' ')
    .replace(HEIGHT_SPOKEN_RE, ' ')
    .replace(MEASUREMENT_UNIT_RE, ' ')
    .replace(/\b20\d{2}\s*(?:年|款|新款|春季?|夏季?|秋季?|冬季?)/gu, ' ')
    .replace(/(?:衣长|袖长|肩宽|胸围|腰围|臀围|裤长|裙长|身高|体重|尺码|码数)\s*\d+(?:\.\d+)?/gu, ' ')
    .replace(/\d+[-~～]\d+\s*(?:块钱?|元|单|件)?/gu, ' ')
    .replace(/(?:[一二]两|两三|三四|四五|五六|六七|七八|八九)\s*(?:块|元|块钱?|十|[百千])/gu, ' ')
    .replace(/[一二两三四五六七八九]{2}[百千]/gu, ' ')
    .replace(STOCK_PREFIX_RE, ' ')
    .replace(NON_CURRENCY_UNIT_RE, ' ')
    .replace(COUNTDOWN_TOKEN_RE, ' ')
    .replace(COUNT_WORDS_RE, ' ')
    .replace(/(?<!\d)321(?=[，,。！!\s]|$|上链接|链接|拍|抢|冲)/gu, ' ')
    .replace(/三[、，,\s]*二[、，,\s]*一(?=[，,。！!\s]|$)/gu, ' ');
}

function isContextualSingleKuai(cleaned, index, tokenText) {
  const compactToken = tokenText.replace(/\s+/gu, '');
  if (!/^[一二两三四五六七八九]块$/u.test(compactToken)) return true;
  const after = cleaned.slice(index + tokenText.length);
  if (/^\s*(?:儿|买|拍|穿|搭|用|来|去|走|看|带|送|拼|抢|吃|喝|睡|布|面料|皮|板|片|料|玉|糖|饼|巧克力|电池|砖|表|头|膏|皂|糕|点|地|区|块)/u.test(after)) return false;
  if (compactToken !== '一块') return true;
  const before = cleaned.slice(0, index);
  const standalone = /^(?:\s*[，,。！？!\s]*(?:一块)\s*[，,。！？!\s]*)+$/u.test(cleaned);
  if (standalone) return true;
  if (/(?:卖|只要|到手|收你?|改价?|改成|改到|价格|特价|福利|上链接|清货|破价|直接)[，,\s]*(?:个|到|是)?\s*$/u.test(before)) return true;
  return /^\s*(?:钱|上|清|[，,。！？!])/u.test(after) && /(?:^|[，,。！？!\s])$/u.test(before.slice(-1) || '');
}

/**
 * Extract concrete currency amounts mentioned in live speech text.
 * Guards against standalone `幺`, non-currency `一块儿`, heights (`一米七二`), stock counts (`上300单`), and dates (`9.9新品首发`).
 * @param {string} text
 * @returns {Array<{ amount: number, index: number, text: string }>}
 */
export function extractSpokenPrices(text) {
  const cleaned = cleanNonCurrencyText(text);
  const out = [];
  for (const match of cleaned.matchAll(AMOUNT_PATTERN)) {
    const raw = match[0];
    const index = match.index ?? 0;
    if (!isContextualSingleKuai(cleaned, index, raw.trim())) continue;
    // Reject isolated 1-digit Arabic tokens without currency/price verb context ("上 3", "个 5").
    if (/^\d$/.test(raw.trim())) {
      const before = cleaned.slice(Math.max(0, index - 8), index);
      const after = cleaned.slice(index + raw.length, index + raw.length + 4);
      const hasPriceCue = /(?:卖|只要|到手|价格|现价|特价|原价|改价?|改成|改到|收你?|值|亏)\s*(?:个|到|是)?\s*$/u.test(before)
        || /^\s*(?:块钱?|元|米|块)/u.test(after);
      if (!hasPriceCue) continue;
    }
    const val = parseSpokenAmountToken(raw);
    if (val !== null) out.push({ amount: val, index, text: raw });
  }
  return out;
}

/**
 * Return true when text states a concrete numeric/Chinese spoken price expression.
 * Covers `59`, `9.9`, `九块九`, `五十九`, `九十九上`, `幺五九`, `二九九`, `一块钱` while blocking counts/heights/idioms.
 * @param {string} text
 * @returns {boolean}
 */
export function hasSpokenNumericPrice(text) {
  const cleaned = cleanNonCurrencyText(text);
  const extracted = extractSpokenPrices(text);
  if (extracted.length > 0) return true;
  if (/(?:卖|只要|到手|价格|恢复到?|改回到?|原价|原本|原来|现价|特价|降价|收你|都要?|得|值|亏|搞个)\s*(?:个|到|是|才)?\s*\d+(?:\.\d{1,2})?/u.test(cleaned)) {
    return true;
  }
  return false;
}

const RESTORE_PRICE_TOKEN = '(?:(?:\\d+|[零〇一二两三四五六七八九十百千幺]+)\\s*[块元]\\s*[零〇一二三四五六七八九\\d](?:\\s*(?:毛|角))?|\\d+(?:\\.\\d{1,2})?(?:\\s*(?:块钱?|元|米))?|[零〇一二两三四五六七八九十百千幺]+(?:\\s*(?:块钱?|元|米))?)';
const RESTORE_ORIGINAL_PRICE_RE = /(?:恢复(?:正常价格?|原价|日常价|到\s*(?:原价|正常价|日常价|\d|[零〇一二两三四五六七八九十百千幺]))|(?:改回|调回|涨回|回到|升回)\s*(?:原价|正常价|日常价|\d|[零〇一二两三四五六七八九十百千幺])|(?:福利|活动|补贴|秒杀)(?:结束|做完|过了|停了|完了)(?!\s*(?:前|之前))(?:以后|之后|了)?[，,\s]*(?:我给你|给你们|就|直接|立刻|马上)?\s*(?:恢复|改回|调回|涨回|回到|升回|(?:改到|改成|调到)[^，,。！？!?]{0,12}(?:原价|正常价|日常价)|.{0,18}恢复(?:正常价格?|原价|日常价)))/u;
const RESTORE_SPAN_RE = new RegExp(
  `(?:(?:福利|活动|补贴|秒杀)(?:结束|做完|过了|停了|完了)(?!\\s*(?:前|之前))(?:以后|之后|了)?[，,\\s]*(?:我给你|给你们|就|直接|立刻|马上)?\\s*(?:(?:恢复|改回|调回|涨回|回到|升回)\\s*(?:到\\s*)?(?:(?:原价|正常价|日常价)(?:\\s*(?:改到|调到|改成|到|成)?\\s*${RESTORE_PRICE_TOKEN})?|${RESTORE_PRICE_TOKEN})|(?:改到|改成|调到)\\s*${RESTORE_PRICE_TOKEN}(?:[，,\\s]*(?:恢复|改回|调回)(?:正常价格?|原价|日常价))?)|(?:恢复\\s*(?:到\\s*)?(?:(?:原价|正常价|日常价)(?:\\s*(?:改到|调到|改成|到|成)?\\s*${RESTORE_PRICE_TOKEN})?|${RESTORE_PRICE_TOKEN})|(?:改回|调回|涨回|回到|升回)\\s*(?:到\\s*)?(?:(?:原价|正常价|日常价)(?:\\s*(?:改到|调到|改成|到|成)?\\s*${RESTORE_PRICE_TOKEN})?|${RESTORE_PRICE_TOKEN})))`,
  'gu',
);

/** Return true when a clause describes restoring original/normal price after a promo ends. */
export function isRestoreOriginalPriceClause(clause) {
  return RESTORE_ORIGINAL_PRICE_RE.test(String(clause ?? ''));
}

/** Strip restore-to-original-price sub-spans while preserving preceding/following live promo clauses in unpunctuated ASR. */
export function stripRestoreOriginalPriceSpans(text) {
  const source = String(text ?? '').trim();
  if (!source || !RESTORE_ORIGINAL_PRICE_RE.test(source)) return source;
  return source.replace(RESTORE_SPAN_RE, '，').replace(/^[，,\s]+|[，,\s]+$/gu, '');
}

/**
 * Return true when an utterance states a post-promo restore-to-original price
 * without any independent current promo drop clause.
 */
export function isPureRestoreOriginalPriceQuote(text) {
  const source = String(text ?? '').trim();
  if (!source || !RESTORE_ORIGINAL_PRICE_RE.test(source)) return false;
  const remaining = stripRestoreOriginalPriceSpans(source);
  if (!remaining) return true;
  const clauses = remaining.split(/[，,。！？!?；;]+/u).map(s => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (!extractSpokenPrices(clause).length) continue;
    const anchorOnly = /(?:专柜|线下|商场|平时|原价|日常价|市场价)/u.test(clause)
      && !/(?:今天|现在|本场|直播间|福利价?|破价|清货|清仓|补贴|到手|只要|特价|改价|改成|改到|立减|直降)/u.test(clause);
    if (!anchorOnly) return false;
  }
  return true;
}
