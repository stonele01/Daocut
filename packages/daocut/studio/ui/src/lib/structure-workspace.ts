import type { ProductMediaReview } from './product-media-review';
import type { ProductVisualReview } from './product-visual-review';

export interface WholeLiveExistingSummary {
  hasExisting: boolean;
  transcriptCount: number;
  productCount: number;
  intervalCount: number;
  analyzedIntervalCount: number;
  candidateCount: number;
  planCount: number;
}
export interface WholeLiveProgress {
  id?: string;
  status: 'idle' | 'running' | 'paused' | 'complete' | 'partial' | 'failed' | 'interrupted';
  active?: boolean;
  pauseRequested?: boolean;
  resumable?: boolean;
  error?: string;
  totalProducts?: number;
  existing?: WholeLiveExistingSummary;
  sources: Record<string, { transcribe?: string; discover?: string; error?: string }>;
  products: Record<string, { productId: string; name: string; sourceId: string; intervalIds: string[]; analyze: { status: string; completedIntervals: string[]; failedIntervals: Record<string, string> }; compose: { status: string; planCount: number; error?: string } }>;
}

export interface SharedExportArtifact {
  kind: 'mp4';
  relPath: string;
  size: number;
  sha256: string;
  planRevision: string;
  durationMs?: number;
}
export interface StructurePlanExportRecord {
  id: string;
  exporterName: string;
  exporterAccount?: string;
  exportedAt: string;
  method: string;
  methodLabel: string;
  artifact?: SharedExportArtifact | null;
}
export interface StructurePlanExportSummary {
  count: number;
  latest: StructurePlanExportRecord;
  latestVideo?: StructurePlanExportRecord | null;
  records: StructurePlanExportRecord[];
}
export interface StructureScope { sourceId: string; productId: string; intervalId: string; startMs?: number; endMs?: number }
export interface StructurePlan {
  id: string; version?: string | number; scope: StructureScope; durationMs: number; speed: 1 | 1.3; coreIds: string[];
  coreLabels?: Record<string, string>; referenceDuration?: string; durationVariant?: 'standard' | 'short'; audioDeduped?: boolean; noPriceSeeding?: boolean;
  clips: { candidateId?: string; sourceId: string; assetPath?: string; startMs: number; endMs: number; text: string; roles: string[]; coreIds: string[]; speed?: 1 | 1.3 }[];
}
export interface StructurePlansState {
  status: 'idle' | 'running' | 'complete' | 'publish-pending' | 'busy' | 'unavailable' | 'failed';
  version?: string; currentRulesVersion?: string; savedVersions?: { version: string; taskKey: string }[];
  taskKey?: string; plans: StructurePlan[]; complete?: boolean; materialComplete?: boolean; allValidCombinationsEnumerated?: boolean;
  issues?: { code: string; message: string; candidateId?: string; text?: string; startMs?: number; endMs?: number }[]; stats?: Record<string, number>;
  context?: StructureScope & { visibility: string }; requestCount?: number;
  generationMethod?: 'ai'; canContinue?: boolean; recoverable?: boolean; retryable?: boolean;
  usablePlanIds?: string[];
  coverage?: { total: number; covered: number; openingCovered?: number; remainingIds: string[]; openingIds: string[]; excluded: { id: string; reason: string; startMs?: number; endMs?: number; text?: string }[]; targetVariants?: number | null; targetCounts?: Record<string, number>; totalVariants?: number; totalDistinctVariants?: number; remainingVariants?: number; perOpening?: { openingId: string; savedCount: number; distinctCount: number; remaining: number }[] };
  confirmation?: { enabled: boolean; retry?: boolean; fillMissingOpenings?: boolean; taskKey?: string; id?: string; rulesVersion?: string; message?: string; service?: { model?: string; provider?: string; endpoint?: string }; requestCount?: number; candidateCount?: number; transcriptSegments?: number; openingCount?: number; batchCount?: number; batchBasis?: string; continuation?: boolean; visibility?: string; targetVariants?: number | null; existingPlanCount?: number; plannedNewVariants?: number };
  mediaReview?: ProductMediaReview;
  mediaReviewOrigin?: 'shared' | 'local';
  visualReview?: ProductVisualReview;
  visualReviewOrigin?: 'shared' | 'local';
  visualReviewStale?: boolean;
  exportHistory?: Record<string, StructurePlanExportSummary>;
}
export interface StructureDraft { projectId: string; planId: string; planVersion: string | number; scope: StructureScope; durationMs: number }
export interface StructureWorkspaceState { ownerId: string; activeProjectId: string; drafts: StructureDraft[] }

/** Finished results are for viewing/export. Only start or resume unfinished work. */
export function needsStructureGeneration(state: StructurePlansState | null): boolean {
  return state?.status === 'idle' || !!(state?.status === 'complete' && state.canContinue && state.complete === false
    && (state.requestCount ?? 0) > 0 && state.coverage?.remainingIds.length);
}

export function canUpgradeStructureRules(state: StructurePlansState | null): boolean {
  return !!(state?.currentRulesVersion && state.version && state.version !== state.currentRulesVersion
    && !state.savedVersions?.some(item => item.version === state.currentRulesVersion)
    && !['running', 'busy'].includes(state.status));
}

export function canFillMissingOpenings(state: StructurePlansState | null): boolean {
  return !!(state?.status === 'complete' && state.complete === true && state.coverage
    && state.coverage.openingCovered != null && state.coverage.openingCovered < state.coverage.total
    && state.confirmation?.enabled);
}

export { isSavedStructurePlanUsable } from '../../../server/structure-plan-availability.mjs';

/** Group the same source opening across saved rule versions, without renumbering plans. */
export function groupStructurePlansByOpening<T extends Pick<StructurePlan, 'id' | 'scope' | 'clips'>>(plans: readonly T[]): { key: string; openingId?: string; plans: T[] }[] {
  const groups = new Map<string, { key: string; openingId?: string; plans: T[] }>();
  for (const plan of plans) {
    const clip = plan.clips[0], scope = plan.scope;
    const key = JSON.stringify([scope.sourceId, scope.productId, scope.intervalId, clip
      ? clip.candidateId ? ['candidate', clip.candidateId] : ['source-range', clip.sourceId, clip.startMs, clip.endMs]
      : ['missing-opening', plan.id]]);
    let group = groups.get(key);
    if (!group) { group = { key, openingId: clip?.candidateId, plans: [] }; groups.set(key, group); }
    group.plans.push(plan);
  }
  return [...groups.values()];
}

/** Group by selling-point identity only. Every distinct playable sequence remains available. */
export function groupStructurePlans<T extends { id: string; coreIds: string[] }>(plans: readonly T[]): { key: string; plans: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const plan of plans) { const key = [...plan.coreIds].sort().join('\u0000'); const rows = groups.get(key) ?? []; rows.push(plan); groups.set(key, rows); }
  return [...groups].map(([key, rows]) => ({ key, plans: rows }));
}
export function structureGroupLabel(plan: Pick<StructurePlan, 'coreIds' | 'coreLabels'>): string {
  return [...plan.coreIds].sort().map(id => plan.coreLabels?.[id]?.trim() || id).join('＋');
}
type PreviewClip = Pick<StructurePlan['clips'][number], 'startMs' | 'endMs' | 'speed'>;
type PreviewPlan = { speed?: StructurePlan['speed']; clips: PreviewClip[] };
export const structureClipSpeed = (plan: Pick<PreviewPlan, 'speed'>, clip: Pick<PreviewClip, 'speed'>) => clip.speed ?? plan.speed ?? 1;
export const structureSpeedLabel = (plan: Pick<PreviewPlan, 'speed'>) => (plan.speed ?? 1) === 1 ? '原速' : `${plan.speed} 倍速`;
export const previewClipDuration = (plan: Pick<PreviewPlan, 'speed'>, clip: PreviewClip) => (clip.endMs - clip.startMs) / structureClipSpeed(plan, clip);
export const previewClipOffset = (plan: PreviewPlan, clipIndex: number) => plan.clips.slice(0, clipIndex).reduce((sum, clip) => sum + previewClipDuration(plan, clip), 0);

/** Sequence time is after playback speed; source boundaries always remain original milliseconds. */
export function previewPosition(plan: PreviewPlan, timeMs: number) {
  let offsetMs = 0;
  for (let index = 0; index < plan.clips.length; index += 1) {
    const clip = plan.clips[index]!, duration = previewClipDuration(plan, clip);
    if (timeMs < offsetMs + duration || index === plan.clips.length - 1) return { index, sourceMs: clip.startMs + Math.max(0, Math.min(duration, timeMs - offsetMs)) * structureClipSpeed(plan, clip), offsetMs };
    offsetMs += duration;
  }
  return { index: 0, sourceMs: 0, offsetMs: 0 };
}
export const structureRole = (role: string) => ({ hook: '钩子', story: '故事', intro: '产品介绍', display: '产品展示', core: '卖点', purchase: '购买逼单', pain: '痛点', price: '价格机制', offer: '福利机制', trust: '信任背书', context: '必要上下文' }[role] ?? role);

export function wholeLiveControlMode({ loaded = true, status, hasExisting, hasNormalAnalysis }: { loaded?: boolean; status?: string | null; hasExisting?: boolean; hasNormalAnalysis: boolean }): 'running' | 'resume' | 'start' | 'hidden' {
  if (!loaded) return 'hidden';
  if (status === 'running') return 'running';
  if (status === 'paused' || status === 'interrupted') return 'resume';
  if (!hasNormalAnalysis && !hasExisting && !['complete', 'partial'].includes(status ?? '')) return 'start';
  return 'hidden';
}
