import { structurePlanCard } from './structure-plan-card.ts';
import {
  isSavedStructurePlanUsable,
  previewClipDuration,
  type StructurePlan,
  type StructurePlansState,
} from './structure-workspace.ts';

export type StructurePlanSortMode = 'recommended' | 'default';

export const STRUCTURE_PLAN_SORT_STORAGE_KEY = 'daocut.structurePlanSortMode.v1';

export interface StructurePlanRank {
  score: number;
  tier: 'top' | 'normal' | 'check';
  highlights: string[];
  warnings: string[];
}

export interface StructureOpeningGroup<T extends StructurePlan = StructurePlan> {
  key: string;
  openingId?: string;
  plans: T[];
}

const LEADING_FILLER_RE = /^(?:(?:姐妹们?|家人们|朋友们|老铁们?|宝子们?|宝宝们?|大家)[呀啊哈嘛呢吧]?|我要问问你|我问你|我跟你说|你看[呀啊哈嘛呢]?|(?:姐妹)?给你(?:看|展示)一下[呀啊哈]?|给大家看|听我说|我告诉你[呀啊哈]?)$/u;
const EMPTY_PROMISE_RE = /(?:等会|待会|一会儿|稍后|马上|回头|接下来)(?:我)?给你(?:解释|说说|讲讲|看|展示)|我先不说|后面再告诉你/u;
const DANGLING_TAIL_RE = /(?:然后|但是|不过|而且|因为|所以|如果|虽然|就是说|也就是说|包括|比如|像这种|的话|而且它|但是它)[，,、\s]*$/u;
const HALF_COUNTDOWN_RE = /(?:三|3)\s*[，,、]?\s*(?:二|2)[，,、\s]*$/u;
const OPS_CHATTER_RE = /(?:后台|运营|助播).{0,6}(?:改一下|调一下|上错|卡了|掉线|链接错了|改库存|放一下|切一下画面)/u;

/** Read persisted plan sort mode safely; defaults to `'recommended'`. */
export function readStructurePlanSortMode(): StructurePlanSortMode {
  try {
    return globalThis.localStorage?.getItem(STRUCTURE_PLAN_SORT_STORAGE_KEY) === 'default'
      ? 'default'
      : 'recommended';
  } catch {
    return 'recommended';
  }
}

/** Persist plan sort mode safely in localStorage without throwing in restricted contexts. */
export function writeStructurePlanSortMode(mode: StructurePlanSortMode): void {
  try {
    globalThis.localStorage?.setItem(STRUCTURE_PLAN_SORT_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors (private mode / SSR / restricted host).
  }
}

function hasWarmupFluff(text: string): boolean {
  const segments = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/[，,。！？!?；;：:]+/u)
    .map(part => part.trim())
    .filter(Boolean);
  let leadingFillers = 0;
  for (const segment of segments) {
    if (!LEADING_FILLER_RE.test(segment)) break;
    leadingFillers += 1;
    if (leadingFillers >= 2) return true;
  }
  return false;
}

function hasDuplicateClipText(clips: readonly StructurePlan['clips'][number][]): boolean {
  const seen = new Set<string>();
  for (const clip of clips) {
    const normalized = clip.text.replace(/[\s，,。！？!?；;：:、]+/gu, '');
    if (normalized.length < 8) continue;
    if (seen.has(normalized)) return true;
    seen.add(normalized);
  }
  return false;
}

/** Pure deterministic quality scorer for read-only display ranking (never mutates `plan`). */
export function scoreStructurePlan(
  plan: StructurePlan,
  options?: { usable?: boolean; issueCandidateIds?: ReadonlySet<string> },
): StructurePlanRank {
  if (!plan.clips.length) {
    return { score: -100, tier: 'check', highlights: [], warnings: ['缺少片段'] };
  }

  const card = structurePlanCard(plan);
  const opening = plan.clips[0]!;
  const highlights: string[] = [];
  const warnings: string[] = [];
  let score = 0;

  if (card.openingType === '价格对比') {
    score += 26;
    highlights.push('价格对比开头');
  } else if (card.openingType === '价格福利') {
    score += 16;
    highlights.push('价格福利开头');
  } else if (card.openingType === '痛点共鸣' || card.openingType === '故事经历') {
    score += 10;
  } else {
    score += 4;
  }

  const openingSeconds = previewClipDuration(plan, opening) / 1000;
  if (openingSeconds >= 2.0 && openingSeconds <= 8.5) score += 8;
  else if (openingSeconds > 12.0) score -= 8;
  else if (openingSeconds < 1.2) score -= 10;

  if (hasWarmupFluff(opening.text)) {
    score -= 10;
    warnings.push('开头略拖沓');
  }

  const totalSeconds = plan.durationMs / 1000;
  const nearMax = plan.speed === 1.3 ? 45 : 55;
  if (card.durationInRange) {
    score += 14;
    highlights.push('时长合规');
  } else if (totalSeconds >= 25 && totalSeconds <= nearMax) {
    score += 4;
  } else if (totalSeconds < 22 || totalSeconds > 55) {
    score -= 12;
  }

  if (card.coreCount >= 2) score += 10;
  else if (card.coreCount === 1) score += 5;
  else score -= 12;

  if (plan.clips.slice(-2).some(clip => clip.roles.includes('purchase'))) score += 8;
  if (plan.clips.some(clip => clip.roles.includes('offer') || clip.roles.includes('price'))) score += 6;

  if (!plan.noPriceSeeding) score += 10;
  else warnings.push('无报价纯种草');

  if (plan.clips.some(clip => EMPTY_PROMISE_RE.test(clip.text))) {
    score -= 18;
    warnings.push('含待解释承诺');
  }
  if (plan.clips.some(clip => DANGLING_TAIL_RE.test(clip.text) || HALF_COUNTDOWN_RE.test(clip.text))) {
    score -= 16;
    warnings.push('疑似半截句');
  }
  if (plan.clips.some(clip => OPS_CHATTER_RE.test(clip.text))) {
    score -= 14;
    warnings.push('含运营杂句');
  }
  if (hasDuplicateClipText(plan.clips)) {
    score -= 14;
    warnings.push('口播重复');
  }
  if (options?.usable === false) {
    score -= 30;
    warnings.push('暂不可导出');
  }
  if (options?.issueCandidateIds?.size && plan.clips.some(clip => clip.candidateId && options.issueCandidateIds!.has(clip.candidateId))) {
    score -= 10;
    warnings.push('存在分析提示');
  }

  const tier: StructurePlanRank['tier'] = warnings.length > 0
    ? 'check'
    : score >= 52
      ? 'top'
      : 'normal';
  return { score, tier, highlights, warnings };
}

/** Pure stable ranking of opening groups and plans within each group (never mutates inputs). */
export function rankStructureOpeningGroups<T extends StructurePlan>(
  groups: readonly StructureOpeningGroup<T>[],
  plansState: StructurePlansState | null,
  mode: StructurePlanSortMode,
): {
  groups: StructureOpeningGroup<T>[];
  rankByPlanId: Map<string, StructurePlanRank>;
} {
  const originalIndex = new Map<string, number>();
  (plansState?.plans ?? []).forEach((plan, index) => {
    originalIndex.set(plan.id, index);
  });

  const issueCandidateIds = new Set(
    (plansState?.issues ?? [])
      .map(issue => issue.candidateId)
      .filter((id): id is string => Boolean(id)),
  );

  const rankByPlanId = new Map<string, StructurePlanRank>();
  for (const group of groups) {
    for (const plan of group.plans) {
      rankByPlanId.set(
        plan.id,
        scoreStructurePlan(plan, {
          usable: isSavedStructurePlanUsable(plansState, plan.id),
          issueCandidateIds,
        }),
      );
    }
  }

  if (mode === 'default') {
    return {
      groups: groups.map(group => ({ ...group, plans: [...group.plans] })),
      rankByPlanId,
    };
  }

  const indexOf = (planId: string) => originalIndex.get(planId) ?? Number.MAX_SAFE_INTEGER;

  const ranked = groups.map((group, groupIndex) => {
    const sortedPlans = [...group.plans].sort((a, b) => {
      const scoreDiff = rankByPlanId.get(b.id)!.score - rankByPlanId.get(a.id)!.score;
      return scoreDiff || (indexOf(a.id) - indexOf(b.id));
    });
    const bestScore = sortedPlans.length ? rankByPlanId.get(sortedPlans[0]!.id)!.score : -Infinity;
    const minIndex = group.plans.reduce((min, plan) => Math.min(min, indexOf(plan.id)), Number.MAX_SAFE_INTEGER);
    return {
      group: { ...group, plans: sortedPlans },
      bestScore,
      minIndex,
      groupIndex,
    };
  });

  ranked.sort((a, b) =>
    (b.bestScore - a.bestScore)
    || (a.minIndex - b.minIndex)
    || (a.groupIndex - b.groupIndex));

  return {
    groups: ranked.map(item => item.group),
    rankByPlanId,
  };
}

/** Preserve expanded groups across sort changes; reset to the first group on scope/task change. */
export function nextExpandedOpenings(
  previous: ReadonlySet<string>,
  groups: readonly { key: string }[],
  reset: boolean,
): Set<string> {
  if (!reset) {
    const kept = [...previous].filter(key => groups.some(group => group.key === key));
    if (kept.length) return new Set(kept);
  }
  return new Set(groups[0] ? [groups[0].key] : []);
}
