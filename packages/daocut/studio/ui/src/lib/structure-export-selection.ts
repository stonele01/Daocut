/** Selection belongs to public plan IDs, never virtual row positions or the active timeline. */
export class StructureExportSelectionChangedError extends Error {}

export function toggleStructurePlan(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}
export function selectedStructurePlanIds(plans: readonly { id: string }[], selected: ReadonlySet<string>): string[] {
  return plans.filter(plan => selected.has(plan.id)).map(plan => plan.id);
}
import type { StructurePlanExportSummary } from './structure-workspace';

export interface StructureExportedPlanItem {
  planId: string;
  ordinal: number;
  summary: StructurePlanExportSummary;
}
export interface StructureBatchExportSelection {
  projectId: string;
  title: string;
  ordinals: number[];
  selectedPlanIds?: string[];
  exportedPlans?: StructureExportedPlanItem[];
  onExport: (options: StructureBatchExportOptions, overridePlanIds?: string[]) => Promise<void>;
}
export interface StructureBatchExportOptions { name: string; folder: string; destination: 'jianying' | 'folder'; mode?: 'separate' | 'combined'; exporterName?: string; exporterAccount?: string }
export interface StructureExportItem {
  id: string; planId: string; label: string; exportName?: string; origin?: 'private' | 'public' | 'mixed'; revision?: string;
  status: 'preparing' | 'waiting' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled';
  progress: number; error?: string; outputs: string[]; retryable: boolean;
}
export interface StructureExportBatch {
  id: string; createdAt: string; folder: string; name?: string; destination?: 'jianying' | 'folder'; storageFolder?: string;
  mode?: 'separate' | 'combined'; planCount?: number;
  status: 'preparing' | 'running' | 'complete' | 'failed' | 'interrupted' | 'cancelled';
  total: number; completed: number; failed: number; progress: number; items: StructureExportItem[];
}
