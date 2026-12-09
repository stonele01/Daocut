// @ts-check
/** Structural guard rejecting aborted tiny sibling fragments produced when splitting around excised fillers. */

const ALL_PUNCT_RE = /[\s，,。！？!?；;：:、“”"'‘’（）()~～…·—-]+/gu;
const TOKEN_SPLIT_RE = /[\s，,。！？!?；;：:、~～…·—-]+/u;

const SPLIT_FILLER_TOKEN_RE = /^(?:啊+|呃+|嗯+|哦+|哈+|呀+|呢+|吧+|哎呀+|哎哟+|唉|喂|你看+|你看看|你可以|我可以|就是说?|那个|那什么|其实|然后|所以|对吧|对对对?|是的|好的|行吧|可以|来+|来了|姐妹们|家人们|老铁们|兄弟们|宝宝们|朋友们)$/u;
const CONTENT_PREDICATE_OR_ACTION_RE = /[不没很真好太更超加含穿洗暖厚软滑弹瘦大小长短宽紧防抗耐送发拍抢卖买折值]/u;
const DANGLING_MODIFIER_END_RE = /(?:的(?:[外里内上下前后左右边面头])?|这个|那个|这种|那种|它的|我的|把那个|给你们?)$/u;

/**
 * Determine whether a sub-group emitted after multi-way filler splitting is an aborted stub fragment
 * (such as `"裤子的外"` or `"你可以，哎呀"`) rather than a usable standalone selling point.
 * @param {string} text
 * @param {number} durMs
 * @param {{
 *   hasExplicitPriceSignal?: (t: string) => boolean,
 *   hasExplicitPurchaseSignal?: (t: string) => boolean,
 *   isAttachedSpecOfferPatch?: (t: string) => boolean,
 *   isActionProtected?: (t: string) => boolean,
 * }} [guards]
 * @returns {boolean}
 */
export function isAbortedSplitFragment(text, durMs, guards = {}) {
  const raw = String(text ?? '').trim();
  const cleanText = raw.replace(ALL_PUNCT_RE, '');
  const cleanLen = cleanText.length;
  if (!cleanLen) return true;
  if (
    guards.hasExplicitPriceSignal?.(raw)
    || guards.hasExplicitPurchaseSignal?.(raw)
    || guards.isAttachedSpecOfferPatch?.(raw)
    || guards.isActionProtected?.(raw)
  ) {
    return false;
  }
  if ((Number.isFinite(durMs) && durMs >= 1400) || cleanLen >= 7) return false;

  const tokens = raw.split(TOKEN_SPLIT_RE).filter(Boolean);
  if (tokens.length > 0 && tokens.every((tok) => SPLIT_FILLER_TOKEN_RE.test(tok))) return true;

  const hasDigit = /\d/u.test(cleanText);
  const hasContentSignal = CONTENT_PREDICATE_OR_ACTION_RE.test(cleanText);
  if (!hasDigit && !hasContentSignal) {
    if (cleanLen <= 6 && (!Number.isFinite(durMs) || durMs < 1300) && DANGLING_MODIFIER_END_RE.test(cleanText)) {
      return true;
    }
    if (cleanLen <= 3 && (!Number.isFinite(durMs) || durMs < 1000)) {
      return true;
    }
  }
  return false;
}
