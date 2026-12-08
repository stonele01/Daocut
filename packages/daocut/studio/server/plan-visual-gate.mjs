// @ts-check
/**
 * Post-visual hard gate, automatic missing-duration backfill (>=28s target), and 20-40s short-plan floor.
 * - Hook (clip[0]) visual rejection -> drop plan (`AI_VISUAL_HOOK_REJECTED`).
 * - Sole current-price visual rejection -> drop plan (`AI_VISUAL_PRICE_REJECTED`).
 * - Middle clip visual rejection -> strip rejected clip + dangling dependents, backfill 1-2 visually clean
 *   unused selling points respecting overlap/dedup rules toward >=28s (1.3x), or preserve logically
 *   complete short plans in 20-28s (`durationVariant: 'short'`). Drops broken plans <20s.
 */
import { createHash } from 'node:crypto';
import { MAX_EXTENDED_PAYOFF_CUT_MS, MAX_SINGLE_CUT_PACING_MS, refinePlanClipEdges } from './audio-cut-refiner.mjs';
import {
  hasDanglingTrailingConjunction,
  hasHeadlessCausalResultPrefix,
  hasIncompleteCausalSetup,
  hasTrailingBecauseClause,
  hasTrailingStutterClause,
  isHalfCountdownText,
  isNonSellingPointCareOrSchedule,
  isVisualTagRejected,
  UNSAFE_MOVE_PREFIX_RE,
} from './speech-granularity.mjs';
import { computePostHookOverlap } from './structure-composition.mjs';
import { isPureNegativeComplaintOpening } from './ai-structure-order.mjs';

export const PLAN_SPEED = 1.3;
export const BACKFILL_TARGET_DURATION_MS = 28_000;
export const SHORT_PLAN_MIN_DURATION_MS = 20_000;
export const BACKFILL_TARGET_SOURCE_MS = Math.round(BACKFILL_TARGET_DURATION_MS * PLAN_SPEED); // 36400
export const SHORT_PLAN_MIN_SOURCE_MS = Math.round(SHORT_PLAN_MIN_DURATION_MS * PLAN_SPEED);   // 26000
export const PLAN_MAX_SOURCE_MS = 52_000;

const hash = (/** @type {unknown} */ value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const BODY_ROLES = new Set(['core', 'pain', 'trust', 'story', 'intro', 'display']);
const CLOSING_ROLES = new Set(['price', 'offer', 'purchase']);

/**
 * Resolve merged visual tag for a clip or candidate ID.
 * @param {any} clip
 * @param {Record<string, any>} visualTags
 * @param {Map<string, any>} candidatesById
 */
function resolveClipVisualRejected(clip, visualTags, candidatesById) {
  const ids = Array.isArray(clip?.candidateIds) && clip.candidateIds.length
    ? clip.candidateIds
    : (clip?.candidateId ? [clip.candidateId] : []);
  for (const id of ids) {
    const cand = candidatesById.get(id);
    const vt = visualTags?.[id] ?? cand?.details?.visualTag ?? clip?.visualTag;
    if (isVisualTagRejected(vt)) return { rejected: true, vt, rejectedId: id };
  }
  if (clip?.visualTag && isVisualTagRejected(clip.visualTag)) {
    return { rejected: true, vt: clip.visualTag, rejectedId: clip.candidateId };
  }
  return { rejected: false, vt: null, rejectedId: null };
}

/** @param {any} clip */
function idsOfClip(clip) {
  return Array.isArray(clip?.candidateIds) && clip.candidateIds.length
    ? clip.candidateIds
    : (clip?.candidateId ? [clip.candidateId] : []);
}

/** @param {any} a @param {any} b */
function clipsOverlapOnSource(a, b) {
  if (!a || !b) return false;
  if ((a.sourceId ?? null) !== (b.sourceId ?? null)) return false;
  return Number(a.startMs) < Number(b.endMs) && Number(b.startMs) < Number(a.endMs);
}

/**
 * Reconcile one plan against visual hard-reject verdicts, auto-backfilling up to 2 clean selling
 * points toward 28s (1.3x) or keeping logically complete short plans down to 20s (1.3x).
 * @param {any} plan
 * @param {{
 *   visualTags?: Record<string, any>,
 *   eligibleItems?: any[],
 *   candidatesById?: Map<string, any>,
 *   priceDecisions?: Map<string, any>,
 *   reviews?: Map<string, any>,
 *   priorSequences?: string[][],
 *   maxOverlap?: number,
 *   requireCurrentPrice?: boolean,
 *   words?: any[],
 *   audioRmsDb?: Float32Array | number[] | null,
 *   scope?: { startMs?: number, endMs?: number } | null,
 *   scopes?: Array<{ startMs?: number, endMs?: number }> | null,
 *   applyEdgeLock?: boolean,
 *   legacyUnboundedSingleCut?: boolean,
 * }} [context]
 */
export function reconcilePlanVisualAndBackfill(plan, context = {}) {
  const {
    visualTags = {},
    eligibleItems = [],
    candidatesById = new Map(),
    priceDecisions = new Map(),
    reviews = new Map(),
    priorSequences = [],
    maxOverlap = 0.45,
    requireCurrentPrice = false,
    words = [],
    audioRmsDb = null,
    scope = null,
    scopes = null,
    applyEdgeLock = false,
    legacyUnboundedSingleCut = false,
  } = context;

  const origClips = Array.isArray(plan?.clips) ? plan.clips : [];
  if (!origClips.length) {
    return { ok: false, code: 'AI_VISUAL_EMPTY_PLAN', message: '方案没有任何有效片段，已淘汰。' };
  }
  const maxClipCap = (/** @type {any} */ clip) => {
    const ids = idsOfClip(clip);
    const hasPayoff = Boolean(clip?.visualPayoffExtended || ids.some((/** @type {string} */ id) => visualTags?.[id]?.visualPayoffExtended || candidatesById.get(id)?.details?.visualTag?.visualPayoffExtended || candidatesById.get(id)?.details?.granularity?.visualPayoff));
    return hasPayoff ? MAX_EXTENDED_PAYOFF_CUT_MS : MAX_SINGLE_CUT_PACING_MS;
  };
  const clipDurationExceeded = (/** @type {any} */ clip) => !legacyUnboundedSingleCut && (Number(clip.endMs) - Number(clip.startMs)) > maxClipCap(clip);

  const clipChecks = origClips.map((/** @type {any} */ clip) => resolveClipVisualRejected(clip, visualTags, candidatesById));
  const anyRejected = clipChecks.some((/** @type {{ rejected: boolean }} */ c) => c.rejected);
  if (!anyRejected) {
    const edgeClips = applyEdgeLock ? refinePlanClipEdges(origClips, { words, rmsDb: audioRmsDb, scope, scopes }) : origClips;
    if (edgeClips.some(clipDurationExceeded)) {
      return { ok: false, code: 'AI_SINGLE_CUT_TOO_LONG', openingId: origClips[0]?.candidateId, message: '方案包含超过 8s 单刀节奏上限的片段，已拒绝。' };
    }
    if (!applyEdgeLock) {
      return { ok: true, plan, repaired: false, addedCandidateIds: [], droppedCandidateIds: [] };
    }
    const geometryChanged = edgeClips.some((/** @type {any} */ c, /** @type {number} */ idx) => c.startMs !== origClips[idx].startMs || c.endMs !== origClips[idx].endMs);
    const srcDur = edgeClips.reduce((/** @type {number} */ sum, /** @type {any} */ c) => sum + Math.max(0, c.endMs - c.startMs), 0);
    const nextId = geometryChanged
      ? `ai-${hash([plan.id, 'edge-lock-v1', edgeClips.map((/** @type {any} */ c) => [c.startMs, c.endMs])])}`
      : plan.id;
    return {
      ok: true,
      plan: { ...plan, id: nextId, clips: edgeClips, sourceDurationMs: srcDur, durationMs: srcDur / PLAN_SPEED },
      repaired: false,
      addedCandidateIds: [],
      droppedCandidateIds: [],
    };
  }

  // Rule 1: Hook hard veto
  if (clipChecks[0].rejected) {
    return {
      ok: false,
      code: 'AI_VISUAL_HOOK_REJECTED',
      openingId: origClips[0]?.candidateId,
      message: `第 1 刀开头未通过视觉硬门禁（${clipChecks[0].vt?.vlmLabel || 'visual_reject'}），已淘汰该方案。`,
    };
  }

  // Rule 2: Strip rejected middle clips & any dangling dependents / headless causal continuations
  /** @type {Set<string>} */
  const droppedSet = new Set();
  /** @type {boolean[]} */
  const dropMask = clipChecks.map((/** @type {{ rejected: boolean }} */ c) => c.rejected);
  origClips.forEach((/** @type {any} */ clip, /** @type {number} */ idx) => {
    if (dropMask[idx]) {
      for (const id of idsOfClip(clip)) droppedSet.add(id);
    }
  });

  let propagate = true;
  while (propagate) {
    propagate = false;
    for (let i = 0; i < origClips.length; i++) {
      if (dropMask[i]) continue;
      const clip = origClips[i];
      const ids = idsOfClip(clip);
      const rev = reviews.get(clip.candidateId)?.review ?? candidatesById.get(clip.candidateId)?.details?.composition;
      const deps = Array.isArray(rev?.requires) ? rev.requires : [];
      const lostDependency = deps.some((/** @type {string} */ reqId) => droppedSet.has(reqId));
      const prevWasDropped = i > 0 && dropMask[i - 1];
      const headlessAfterDrop = prevWasDropped && (
        UNSAFE_MOVE_PREFIX_RE.test(String(clip.text ?? '').trim())
        || hasHeadlessCausalResultPrefix(String(clip.text ?? '').trim())
      );
      if (lostDependency || headlessAfterDrop) {
        if (i === 0) {
          return {
            ok: false,
            code: 'AI_VISUAL_HOOK_REJECTED',
            openingId: origClips[0]?.candidateId,
            message: '第 1 刀开头依赖已被视觉剔除的镜头，已淘汰该方案。',
          };
        }
        dropMask[i] = true;
        for (const id of ids) droppedSet.add(id);
        propagate = true;
      }
    }
  }

  /** @type {any[]} */
  const keptClips = origClips.filter((/** @type {any} */ _, /** @type {number} */ idx) => !dropMask[idx]).map((/** @type {any} */ clip) => ({ ...clip }));
  const droppedCandidateIds = [...droppedSet];

  // Rule 3: Sole current price veto
  const hasSurvivingCurrentPrice = keptClips.some((/** @type {any} */ clip) => idsOfClip(clip).some((/** @type {string} */ id) => priceDecisions.get(id)?.kind === 'current'));
  if (requireCurrentPrice && !hasSurvivingCurrentPrice) {
    return {
      ok: false,
      code: 'AI_VISUAL_PRICE_REJECTED',
      openingId: origClips[0]?.candidateId,
      message: '方案唯一当前成交报价镜头未通过视觉硬门禁，已淘汰该方案。',
    };
  }

  // Rule 4: Auto-backfill toward >=28s (1.3x) when visually rejected middle clips leave duration too short
  let sourceDurationMs = keptClips.reduce((/** @type {number} */ sum, /** @type {any} */ clip) => sum + Math.max(0, clip.endMs - clip.startMs), 0);
  /** @type {string[]} */
  const addedCandidateIds = [];
  if (sourceDurationMs < BACKFILL_TARGET_SOURCE_MS && eligibleItems.length > 0) {
    const usedIds = new Set(keptClips.flatMap((/** @type {any} */ clip) => idsOfClip(clip)));
    const usedInPrior = new Set((priorSequences ?? []).flat());
    const keptTexts = keptClips.map((/** @type {any} */ c) => String(c.text ?? ''));
    const existingSeq = keptClips.flatMap((/** @type {any} */ c) => idsOfClip(c));

    // Find insertion index before the trailing price/offer/purchase stage
    let insertIdx = keptClips.length;
    for (let i = 1; i < keptClips.length; i++) {
      const roles = keptClips[i].roles ?? [];
      if (roles.some((/** @type {string} */ r) => CLOSING_ROLES.has(r))) {
        insertIdx = i;
        break;
      }
    }

    /** @type {Array<{ id: string, item: any, cand: any, rev: any }>} */
    const rawPool = [];
    for (const item of eligibleItems) {
      const id = item?.candidateId ?? item?.id;
      const cand = candidatesById.get(id);
      if (id && cand) rawPool.push({ id, item, cand, rev: item.review ?? cand.details?.composition });
    }
    const candidatesPool = rawPool
      .filter(({ id, cand, rev }) => {
        if (usedIds.has(id) || droppedSet.has(id)) return false;
        const vt = visualTags?.[id] ?? cand.details?.visualTag;
        if (isVisualTagRejected(vt)) return false;
        const dur = cand.endMs - cand.startMs;
        if (!(dur >= 1200 && dur <= MAX_SINGLE_CUT_PACING_MS)) return false;
        const roles = Array.isArray(rev?.roles) ? rev.roles : [];
        if (!roles.some((/** @type {string} */ r) => BODY_ROLES.has(r))) return false;
        if (roles.includes('purchase') || roles.includes('price')) return false;
        const pKind = priceDecisions.get(id)?.kind ?? rev?.price?.kind;
        if (['reference', 'future', 'uncertain', 'superseded'].includes(pKind)) return false;
        const text = String(cand.text ?? '').trim();
        if (!text || isPureNegativeComplaintOpening(text) || isNonSellingPointCareOrSchedule(text)) return false;
        if (UNSAFE_MOVE_PREFIX_RE.test(text) || hasHeadlessCausalResultPrefix(text) || hasTrailingBecauseClause(text)) return false;
        if (hasDanglingTrailingConjunction(text) || hasTrailingStutterClause(text) || hasIncompleteCausalSetup(text) || isHalfCountdownText(text)) return false;
        const deps = Array.isArray(rev?.requires) ? rev.requires : [];
        if (deps.some((/** @type {string} */ reqId) => !usedIds.has(reqId))) return false;
        if (keptClips.some((/** @type {any} */ existing) => clipsOverlapOnSource(existing, cand))) return false;
        if (keptTexts.some((/** @type {string} */ t) => t === text)) return false;
        return true;
      })
      .sort((a, b) => {
        const aFresh = usedInPrior.has(a.id) ? 1 : 0;
        const bFresh = usedInPrior.has(b.id) ? 1 : 0;
        if (aFresh !== bFresh) return aFresh - bFresh;
        const aVt = visualTags?.[a.id] ?? a.cand.details?.visualTag;
        const bVt = visualTags?.[b.id] ?? b.cand.details?.visualTag;
        const aVis = aVt?.vlmLabel === 'closeup_showcase' ? 0 : aVt?.vlmLabel === 'host_up_facing' ? 1 : 2;
        const bVis = bVt?.vlmLabel === 'closeup_showcase' ? 0 : bVt?.vlmLabel === 'host_up_facing' ? 1 : 2;
        if (aVis !== bVis) return aVis - bVis;
        const aDur = a.cand.endMs - a.cand.startMs;
        const bDur = b.cand.endMs - b.cand.startMs;
        const aDist = Math.abs(aDur - 4200);
        const bDist = Math.abs(bDur - 4200);
        if (aDist !== bDist) return aDist - bDist;
        return a.cand.startMs - b.cand.startMs;
      });

    for (const entry of candidatesPool) {
      if (addedCandidateIds.length >= 2 || sourceDurationMs >= BACKFILL_TARGET_SOURCE_MS) break;
      const { id, cand, rev } = entry;
      const candDur = cand.endMs - cand.startMs;
      if (sourceDurationMs + candDur > PLAN_MAX_SOURCE_MS) continue;
      if (keptClips.some((/** @type {any} */ existing) => clipsOverlapOnSource(existing, cand))) continue;

      const candidateSeq = [...existingSeq.slice(0, insertIdx), id, ...existingSeq.slice(insertIdx)];
      if (Array.isArray(priorSequences) && priorSequences.length > 0) {
        const violatesOverlap = priorSequences.some((priorSeq) => {
          const ov = computePostHookOverlap(candidateSeq, priorSeq, candidatesById);
          return ov.ratio > maxOverlap || ov.isSubset;
        });
        if (violatesOverlap) continue;
      }

      const newClip = {
        candidateId: id,
        candidateIds: [id],
        sourceId: cand.sourceId,
        productId: cand.productId,
        intervalId: cand.intervalId,
        startMs: cand.startMs,
        endMs: cand.endMs,
        text: cand.text,
        roles: [...(rev?.roles ?? ['core'])],
        tags: [...(cand.tags ?? [])],
        coreIds: [...(rev?.coreIds ?? [])],
        ...(Array.isArray(cand.cueRange) ? { cueRange: [...cand.cueRange] } : {}),
        ...(cand.assetPath ? { assetPath: cand.assetPath } : {}),
        ...(rev?.conditions ? { conditions: { ...rev.conditions } } : {}),
        visualBackfilled: true,
      };
      // Keep body clips ordered chronologically at the insertion boundary when appropriate
      let targetPos = insertIdx;
      while (targetPos > 1 && keptClips[targetPos - 1].startMs > newClip.startMs && !keptClips[targetPos - 1].roles?.some((/** @type {string} */ r) => CLOSING_ROLES.has(r))) {
        targetPos -= 1;
      }
      keptClips.splice(targetPos, 0, newClip);
      insertIdx += 1;
      existingSeq.splice(targetPos, 0, id);
      usedIds.add(id);
      addedCandidateIds.push(id);
      sourceDurationMs += candDur;
    }
  }

  const finalClips = applyEdgeLock
    ? refinePlanClipEdges(keptClips, { words, rmsDb: audioRmsDb, scope, scopes })
    : keptClips;
  if (finalClips.some(clipDurationExceeded)) {
    return {
      ok: false,
      code: 'AI_SINGLE_CUT_TOO_LONG',
      openingId: origClips[0]?.candidateId,
      message: '修整后仍存在超过 8s 单刀节奏上限的片段，已拒绝。',
    };
  }
  sourceDurationMs = finalClips.reduce((/** @type {number} */ sum, /** @type {any} */ clip) => sum + Math.max(0, clip.endMs - clip.startMs), 0);
  const durationMs = sourceDurationMs / PLAN_SPEED;

  // Rule 5: Logical completeness & 20-40s short-plan floor
  const hasCore = finalClips.some((/** @type {any} */ clip) => Array.isArray(clip.roles) && clip.roles.includes('core'));
  if (!hasCore || finalClips.length < 2 || sourceDurationMs < SHORT_PLAN_MIN_SOURCE_MS) {
    return {
      ok: false,
      code: 'AI_VISUAL_BACKFILL_SHORT_DROP',
      openingId: origClips[0]?.candidateId,
      message: `视觉剔除中段刀并自动补刀后仅 ${(durationMs / 1000).toFixed(1)}s（低于 20s 逻辑完整下限或缺少卖点），已淘汰该方案。`,
    };
  }

  const isShortVariant = sourceDurationMs < BACKFILL_TARGET_SOURCE_MS;
  const playback = finalClips.map((/** @type {any} */ c) => [c.startMs, c.endMs]);
  const repairedId = `ai-${hash([plan.id, 'visual-gate-v1', playback])}`;
  const coreIds = [...new Set(finalClips.flatMap((/** @type {any} */ c) => c.coreIds ?? []))];

  const repairedPlan = {
    ...plan,
    id: repairedId,
    clips: finalClips,
    coreIds,
    sourceDurationMs,
    durationMs,
    durationVariant: isShortVariant ? 'short' : 'standard',
    referenceDuration: isShortVariant ? 'short' : 'reference',
    visualRepaired: true,
    ...(isShortVariant ? { visualBackfillShort: true } : {}),
  };

  return {
    ok: true,
    plan: repairedPlan,
    repaired: true,
    addedCandidateIds,
    droppedCandidateIds,
  };
}

/**
 * Run post-visual hard gate + backfill across all plans in a batch/product.
 * @param {any[]} plans
 * @param {{
 *   visualTags?: Record<string, any>,
 *   eligibleItems?: any[],
 *   candidatesById?: Map<string, any>,
 *   priceDecisions?: Map<string, any>,
 *   reviews?: Map<string, any>,
 *   priorSequences?: string[][],
 *   maxOverlap?: number,
 *   requireCurrentPrice?: boolean,
 *   words?: any[],
 *   audioRmsDb?: Float32Array | number[] | null,
 *   scope?: { startMs?: number, endMs?: number } | null,
 *   scopes?: Array<{ startMs?: number, endMs?: number }> | null,
 *   applyEdgeLock?: boolean,
 *   legacyUnboundedSingleCut?: boolean,
 * }} [context]
 */
export function applyPostVisualPlanGate(plans = [], context = {}) {
  /** @type {any[]} */
  const keptPlans = [];
  /** @type {any[]} */
  const issues = [];
  const priorSequences = [...(context.priorSequences ?? [])];
  let repaired = 0;
  let dropped = 0;
  let shortKept = 0;

  for (const plan of plans ?? []) {
    const res = reconcilePlanVisualAndBackfill(plan, { ...context, priorSequences });
    if (!res.ok) {
      dropped += 1;
      issues.push({
        code: res.code,
        openingId: res.openingId ?? plan?.clips?.[0]?.candidateId,
        planId: plan?.id,
        message: res.message,
      });
      continue;
    }
    if (res.repaired) repaired += 1;
    if (res.plan.durationVariant === 'short') shortKept += 1;
    keptPlans.push(res.plan);
    priorSequences.push(res.plan.clips.flatMap((/** @type {any} */ c) => idsOfClip(c)));
  }

  return {
    plans: keptPlans,
    issues,
    stats: {
      total: (plans ?? []).length,
      kept: keptPlans.length,
      repaired,
      dropped,
      shortKept,
    },
  };
}
