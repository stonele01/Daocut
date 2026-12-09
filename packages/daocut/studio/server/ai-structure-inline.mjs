/** Single inline-tagged chronological transcript format and deterministic short-ID codec (v13/v14). */
import { readFile } from 'node:fs/promises';
import { normalizeVariantPlans } from './ai-structure-variants.mjs';

export const INLINE_TRANSCRIPT_V13_VERSION = 'ai-structure-plans-v13';
export const INLINE_TRANSCRIPT_V13_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v13.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const INLINE_TRANSCRIPT_V14_VERSION = 'ai-structure-plans-v14';
export const INLINE_TRANSCRIPT_V14_PROMPT = (await readFile(new URL('./prompts/03-compose-structure-v14.txt', import.meta.url), 'utf8')).replace(/\r\n/g, '\n').trim();
export const INLINE_TRANSCRIPT_VERSION = INLINE_TRANSCRIPT_V14_VERSION;
export const INLINE_TRANSCRIPT_PROMPT = INLINE_TRANSCRIPT_V14_PROMPT;
export const isInlineTranscriptVersion = version => version === INLINE_TRANSCRIPT_V14_VERSION || version === INLINE_TRANSCRIPT_V13_VERSION;
export const inlineTranscriptPrompt = version => (version === INLINE_TRANSCRIPT_V13_VERSION ? INLINE_TRANSCRIPT_V13_PROMPT : INLINE_TRANSCRIPT_V14_PROMPT);

const ALIAS_PREFIXES = ['U', 'X', 'K', 'U_', 'X_'];
const ALIAS_RE_BY_PREFIX = prefix => new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\d+$`, 'u');

/** Build deterministic bidirectional maps between real candidate IDs and compact short aliases (`U0`, `U1`, ...). */
export function buildInlineUnitAliasMap(candidates = []) {
  const realIds = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const id = candidate?.id;
    if (typeof id === 'string' && id && !seen.has(id)) {
      seen.add(id);
      realIds.push(id);
    }
  }
  let prefix = ALIAS_PREFIXES.find(p => !realIds.some(id => ALIAS_RE_BY_PREFIX(p).test(id)));
  for (let n = 0; !prefix; n++) {
    const cand = `UNIT_${n}_`;
    if (!realIds.some(id => ALIAS_RE_BY_PREFIX(cand).test(id))) prefix = cand;
  }
  const realToAlias = new Map();
  const aliasToReal = new Map();
  realIds.forEach((id, index) => {
    const alias = `${prefix}${index}`;
    realToAlias.set(id, alias);
    aliasToReal.set(alias, id);
  });
  return {
    prefix,
    realToAlias,
    aliasToReal,
    toAlias: id => realToAlias.get(id) ?? id,
    toReal: id => aliasToReal.get(id) ?? id,
  };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function formatVisualTag(vt) {
  if (!vt || typeof vt !== 'object') return '';
  const parts = [];
  if (vt.shotScale) parts.push(vt.shotScale);
  if (vt.actionDemo) parts.push('act');
  if (vt.productCloseup) parts.push('cu');
  if (vt.vlmLabel) parts.push(`vlm=${vt.vlmLabel}`);
  if (vt.visualPayoffExtended) parts.push('payoff');
  if (vt.whiteboard) {
    const wb = vt.whiteboard;
    const detail = [wb.actionType, wb.whiteboardPrice ?? '', wb.whiteboardText ?? '', wb.teaseOnly ? 'tease' : '']
      .filter(v => v !== '' && v !== undefined && v !== null)
      .join(':');
    parts.push(`wb(${detail})`);
  }
  return parts.length ? `vt=${parts.join(',')}` : '';
}

const fmtSec = ms => String(Number((ms / 1000).toFixed(3)));

function formatUnitAnnotation(unit, alias, toAlias, intervalIndex, cueIdSet) {
  const parts = [alias];
  if (Number.isFinite(unit.durationMs)) parts.push(`${fmtSec(unit.durationMs)}s`);
  if (Number.isFinite(unit.startMs)) parts.push(`@${fmtSec(unit.startMs)}`);
  if (Array.isArray(unit.roles) && unit.roles.length) parts.push(unit.roles.join(','));
  if (unit.coreTier) parts.push(unit.coreTier === 'primary' ? 'P' : unit.coreTier === 'secondary' ? 'S' : String(unit.coreTier));
  if (unit.emotionHook) parts.push('emo');
  if (unit.priceComparison) parts.push('cmp');
  if (unit.subject && unit.subject !== 'self') parts.push(`subj=${unit.subject}`);
  if (unit.price?.kind) {
    const rawEv = Array.isArray(unit.price.evidence) ? unit.price.evidence : [];
    const validEv = cueIdSet?.size ? rawEv.filter(c => Number.isSafeInteger(c) && cueIdSet.has(c)) : rawEv;
    const ev = validEv.length ? `(${validEv.join(',')})` : '';
    const rep = Array.isArray(unit.price.replacedBy) && unit.price.replacedBy.length ? `->${unit.price.replacedBy.map(toAlias).join(',')}` : '';
    parts.push(`pr=${unit.price.kind}${ev}${rep}`);
  }
  if (unit.opening && typeof unit.opening === 'object') parts.push(`open=${JSON.stringify(unit.opening)}`);
  if (unit.conditions && typeof unit.conditions === 'object' && Object.keys(unit.conditions).length) parts.push(`cond=${JSON.stringify(unit.conditions)}`);
  if (Array.isArray(unit.requires) && unit.requires.length) parts.push(`req=${unit.requires.map(toAlias).join(',')}`);
  if (Array.isArray(unit.excludes) && unit.excludes.length) parts.push(`excl=${unit.excludes.map(toAlias).join(',')}`);
  if (Array.isArray(unit.visual) && unit.visual.length) parts.push(`vis=${JSON.stringify(unit.visual)}`);
  const visual = formatVisualTag(unit.visualTag);
  if (visual) parts.push(visual);
  if (Array.isArray(unit.notes) && unit.notes.length) parts.push(`note=${JSON.stringify(unit.notes)}`);
  const isPriceUnit = Boolean(unit.price?.kind) || (Array.isArray(unit.roles) && unit.roles.includes('price'));
  if (Array.isArray(unit.cueRange) && unit.cueRange.length === 2 && (unit.cueRange[1] !== unit.cueRange[0] || isPriceUnit)) {
    parts.push(unit.cueRange[1] === unit.cueRange[0] ? `c=${unit.cueRange[0]}` : `c=${unit.cueRange[0]}-${unit.cueRange[1]}`);
  }
  if (intervalIndex && !unit.intervalId) parts.push(intervalIndex);
  const tag = `<${parts.join(' ')}>`;
  return typeof unit.text === 'string' ? `  ${tag} :: ${unit.text}` : `  ${tag}`;
}

function buildTokenReplacer(idMap, mapFn) {
  const keys = [...idMap.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!keys.length) return msg => msg;
  const re = new RegExp(`(?<![A-Za-z0-9_-])(?:${keys.map(escapeRegExp).join('|')})(?![A-Za-z0-9_-])`, 'gu');
  return msg => msg.replace(re, match => mapFn(match));
}

function remapFeedbackValue(value, idMap, mapFn, replaceMsg = buildTokenReplacer(idMap, mapFn)) {
  if (typeof value === 'string') return mapFn(value);
  if (Array.isArray(value)) return value.map(item => remapFeedbackValue(item, idMap, mapFn, replaceMsg));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k === 'code' ? v : k === 'message' && typeof v === 'string' ? replaceMsg(v) : remapFeedbackValue(v, idMap, mapFn, replaceMsg);
    }
    if (out.code === 'AI_PRICE_AUDIT_INCOMPLETE' && Array.isArray(out.missingIds) && typeof out.message === 'string') {
      out.message = out.message.replace(/^上次 prices 漏掉 [^。]+/u, `上次 prices 漏掉 ${out.missingIds.join('、')}`);
    }
    return out;
  }
  return value;
}

function transformVariableFields(variable, mapFn, idMap) {
  const replaceMsg = buildTokenReplacer(idMap, mapFn);
  const out = {};
  for (const [key, value] of Object.entries(variable ?? {})) {
    if (key === 'openingIds' && Array.isArray(value)) {
      out[key] = value.map(mapFn);
    } else if (key === 'previous' && Array.isArray(value)) {
      out[key] = value.map(seq => (Array.isArray(seq) ? seq.map(mapFn) : seq));
    } else if (key === 'targetCounts' && value && typeof value === 'object') {
      out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [mapFn(k), v]));
    } else if (key === 'siblingExclusion' && value && typeof value === 'object') {
      const remapped = {};
      for (const [openId, entry] of Object.entries(value)) {
        if (!entry || typeof entry !== 'object') { remapped[mapFn(openId)] = entry; continue; }
        remapped[mapFn(openId)] = {
          ...entry,
          ...(Array.isArray(entry.excludedIds) ? { excludedIds: entry.excludedIds.map(mapFn) } : {}),
          ...(Array.isArray(entry.usedClosingPurchaseIds) ? { usedClosingPurchaseIds: entry.usedClosingPurchaseIds.map(mapFn) } : {}),
          ...(typeof entry.exemptPriceAnchorId === 'string' ? { exemptPriceAnchorId: mapFn(entry.exemptPriceAnchorId) } : {}),
          ...(typeof entry.exemptClosingPurchaseId === 'string' ? { exemptClosingPurchaseId: mapFn(entry.exemptClosingPurchaseId) } : {}),
        };
      }
      out[key] = remapped;
    } else if (key === 'materialRotation' && value && typeof value === 'object') {
      out[key] = {
        ...value,
        ...(Array.isArray(value.freshBodyIds) ? { freshBodyIds: value.freshBodyIds.map(mapFn) } : {}),
        ...(Array.isArray(value.overheatedBodyIds) ? { overheatedBodyIds: value.overheatedBodyIds.map(mapFn) } : {}),
        ...(Array.isArray(value.leastUsedPriceIds) ? { leastUsedPriceIds: value.leastUsedPriceIds.map(mapFn) } : {}),
        ...(Array.isArray(value.leastUsedPurchaseIds) ? { leastUsedPurchaseIds: value.leastUsedPurchaseIds.map(mapFn) } : {}),
      };
    } else if (key === 'feedback' && Array.isArray(value)) {
      out[key] = value.map(item => remapFeedbackValue(item, idMap, mapFn, replaceMsg));
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** Encode Step 03 v13/v14 request using a single inline-tagged chronological transcript and short unit IDs. */
export function encodeInlineStructureRequest({ rules, units, transcript, variable, engineInput, version = INLINE_TRANSCRIPT_VERSION }) {
  const map = buildInlineUnitAliasMap(engineInput?.candidates ?? units);
  const byFirstCue = new Map();
  const intervalLabels = new Map();
  const labelForInterval = (intervalId) => {
    if (!intervalId) return null;
    if (!intervalLabels.has(intervalId)) intervalLabels.set(intervalId, `I${intervalLabels.size}`);
    return intervalLabels.get(intervalId);
  };
  for (const unit of units) {
    const firstCue = Array.isArray(unit.cueRange) ? unit.cueRange[0] : undefined;
    if (!byFirstCue.has(firstCue)) byFirstCue.set(firstCue, []);
    byFirstCue.get(firstCue).push(unit);
  }
  const cueIdSet = new Set(transcript.map(([cueId]) => cueId));
  const lines = [];
  let activeInterval = null;
  for (const [cueId, text] of transcript) {
    const attached = byFirstCue.get(cueId) ?? [];
    for (const unit of attached) {
      const iv = labelForInterval(unit.intervalId);
      if (iv && iv !== activeInterval) {
        activeInterval = iv;
        lines.push(`=== ${iv} ===`);
      }
      break;
    }
    lines.push(`${cueId}|${text}`);
    for (const unit of attached) {
      lines.push(formatUnitAnnotation(unit, map.toAlias(unit.id), map.toAlias, undefined, cueIdSet));
    }
  }
  for (const [firstCue, attached] of byFirstCue.entries()) {
    if (cueIdSet.has(firstCue)) continue;
    for (const unit of attached) {
      const iv = labelForInterval(unit.intervalId);
      if (iv && iv !== activeInterval) {
        activeInterval = iv;
        lines.push(`=== ${iv} ===`);
      }
      lines.push(formatUnitAnnotation(unit, map.toAlias(unit.id), map.toAlias, undefined, cueIdSet));
    }
  }
  const remappedVariable = transformVariableFields(variable, map.toAlias, map.realToAlias);
  return {
    system: inlineTranscriptPrompt(version),
    input: JSON.stringify({ rules, timeline: lines.join('\n'), ...remappedVariable }),
  };
}

/** Decode a single `prices` audit array from short aliases (`U0`) back to canonical candidate IDs. */
export function decodeInlinePriceAudit(engineInput, prices) {
  if (!Array.isArray(prices)) return prices;
  const { toReal } = buildInlineUnitAliasMap(engineInput?.candidates ?? []);
  return prices.map(row => (row && typeof row === 'object' && !Array.isArray(row)
    ? {
      ...row,
      ...(typeof row.id === 'string' ? { id: toReal(row.id) } : {}),
      ...(Array.isArray(row.replacedBy) ? { replacedBy: row.replacedBy.map(id => (typeof id === 'string' ? toReal(id) : id)) } : {}),
    }
    : row));
}

/** Decode a v13 model response from short unit aliases back to canonical candidate IDs (pure non-mutating). */
export function decodeInlineStructureValue(engineInput, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { toReal } = buildInlineUnitAliasMap(engineInput?.candidates ?? []);
  return {
    ...value,
    ...(Array.isArray(value.prices) ? { prices: decodeInlinePriceAudit(engineInput, value.prices) } : {}),
    ...(Array.isArray(value.plans)
      ? { plans: normalizeVariantPlans(value.plans).map(row => (Array.isArray(row) ? row.map(id => (typeof id === 'string' ? toReal(id) : id)) : row)) }
      : {}),
  };
}

/** Decode metadata unit references from a parsed v13 request body back to canonical candidate IDs. */
export function decodeInlineRequestMeta(engineInput, parsed) {
  if (!parsed || typeof parsed !== 'object' || typeof parsed.timeline !== 'string') return parsed;
  const map = buildInlineUnitAliasMap(engineInput?.candidates ?? []);
  return transformVariableFields(parsed, map.toReal, map.aliasToReal);
}
