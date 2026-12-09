import type { StructurePlanSortMode } from '@/lib/structure-plan-rank';

export interface StructurePlanToolbarProps {
  buttonClass: string;
  hasScope: boolean;
  speedHint: string;
  working: boolean;
  switching: boolean;
  totalGroups: number;
  totalPlans: number;
  openingTypeFilter: string;
  openingTypeCounts: readonly { type: string; count: number }[];
  sortMode: StructurePlanSortMode;
  canSelectAll: boolean;
  canSelectFiltered: boolean;
  hasSelection: boolean;
  onRefresh: () => void;
  onOpeningTypeFilter: (value: string) => void;
  onSortMode: (mode: StructurePlanSortMode) => void;
  onSelectAll: () => void;
  onSelectFiltered: () => void;
  onClearSelection: () => void;
}

const SORT_TOOLTIP = '仅调整界面展示顺序，不改动保存的方案编号、导出绑定或共享缓存';
const SORT_OPTIONS: readonly [StructurePlanSortMode, string][] = [
  ['recommended', '好片优先'],
  ['default', '默认顺序'],
];

export function StructurePlanToolbar(props: StructurePlanToolbarProps) {
  const {
    buttonClass, hasScope, speedHint, working, switching, totalGroups, totalPlans,
    openingTypeFilter, openingTypeCounts, sortMode, canSelectAll, canSelectFiltered,
    hasSelection, onRefresh, onOpeningTypeFilter, onSortMode, onSelectAll, onSelectFiltered, onClearSelection,
  } = props;
  const showControls = hasScope || openingTypeCounts.length > 1 || totalPlans > 1;
  if (!showControls && totalPlans === 0) return null;

  const sortButtonClass = (active: boolean) =>
    `rounded px-2 py-0.5 text-[11px] transition ${active
      ? 'bg-[var(--accent)] font-medium text-[var(--accent-text,#fff)]'
      : 'text-[var(--text-muted)] hover:text-[var(--text)]'}`;

  return (
    <>
      {showControls && (
        <div className="shrink-0 space-y-2 border-b border-[var(--border)] px-3 py-2 text-[12px]">
          {hasScope && (
            <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] leading-4 text-[var(--text-muted)]">
              <span className="min-w-0 flex-1 truncate" title={speedHint}>{speedHint}</span>
              <button type="button" className={`${buttonClass} shrink-0 whitespace-nowrap`} disabled={working} onClick={onRefresh}>
                刷新读取
              </button>
            </div>
          )}
          {openingTypeCounts.length > 1 && (
            <select
              aria-label="按开头类型筛选"
              className="w-full rounded bg-[var(--surface)] p-1 transition"
              value={openingTypeFilter}
              onChange={event => onOpeningTypeFilter(event.target.value)}
            >
              <option value="">全部开头 · {totalGroups} 组</option>
              {openingTypeCounts.map(({ type, count }) => (
                <option key={type} value={type}>{type} · {count} 组</option>
              ))}
            </select>
          )}
          {totalPlans > 1 && (
            <div className="flex items-center justify-between gap-2 text-[11px]" title={SORT_TOOLTIP}>
              <span className="text-[var(--text-muted)]">方案排序</span>
              <div role="group" aria-label="方案排序" className="inline-flex rounded border border-[var(--border)] bg-[var(--surface)] p-0.5">
                {SORT_OPTIONS.map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    data-sort-mode={mode}
                    aria-pressed={sortMode === mode}
                    className={sortButtonClass(sortMode === mode)}
                    onClick={() => onSortMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {totalPlans > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-3 py-2 text-[11px]">
          <button className={buttonClass} disabled={switching || !canSelectAll} onClick={onSelectAll}>全选全部方案</button>
          {openingTypeFilter && (
            <button className={buttonClass} disabled={switching || !canSelectFiltered} onClick={onSelectFiltered}>全选筛选结果</button>
          )}
          <button className={buttonClass} disabled={switching || !hasSelection} onClick={onClearSelection}>清空选择</button>
        </div>
      )}
    </>
  );
}
