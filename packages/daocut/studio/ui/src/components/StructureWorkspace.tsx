import * as React from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ChevronDown, FolderOpen, ListVideo, Play, X } from 'lucide-react';
import { api, ApiError, projectEvents } from '@/api';
import { requestFeedback } from '@/lib/feedback-request';
import { studioHost, useHostPanel, type HostCompanyUser } from '@/lib/host';
import { canFillMissingOpenings, canUpgradeStructureRules, groupStructurePlansByOpening, isSavedStructurePlanUsable, needsStructureGeneration, structureRole, wholeLiveControlMode, type StructurePlan, type StructurePlanExportSummary, type StructurePlansState, type StructureScope, type StructureWorkspaceState, type WholeLiveProgress } from '@/lib/structure-workspace';
import { readProductAnalysis, sourceTime } from '@/lib/product-analysis';
import { structureDraftLabel, structurePlanCard } from '@/lib/structure-plan-card';
import { ProjectView } from './ProjectView';
import { VirtualList } from './VirtualList';
import { StructureExportBatches } from './StructureExportBatches';
import { selectedStructurePlanIds, toggleStructurePlan, StructureExportSelectionChangedError, type StructureBatchExportSelection, type StructureBatchExportOptions } from '@/lib/structure-export-selection';
import { nextExpandedOpenings, readStructurePlanSortMode, writeStructurePlanSortMode, rankStructureOpeningGroups, type StructurePlanSortMode } from '@/lib/structure-plan-rank';
import { StructurePlanToolbar } from './StructurePlanToolbar';

export interface StructureEditorBridge {
  ownerId: string; scope: StructureScope | null; rightWidth: number; preview: StructurePlan | null; previewFolder: string;
  previewRequest: { clipIndex: number; requestId: number };
  onScope: (scope: StructureScope | null) => void; onCompose: (scope: StructureScope, generate?: boolean) => void;
  onClosePreview: () => void; onShowPlans: () => void; registerSave: (save: () => Promise<void>) => () => void;
  registerProductRefresh?: (refresh: () => Promise<StructureScope | null>) => () => void;
  onReturnToProject: () => void;
  onAnalysisUpdated?: () => void;
  draftLabel?: string;
  batchExport?: StructureBatchExportSelection;
  renderWholeLiveControl?: (hasNormalAnalysis: boolean) => React.ReactNode;
}
const button = 'rounded border border-[var(--border)] px-2 py-1 text-[12px] transition duration-150 hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-40';
const scopeKey = (scope: StructureScope | null) => scope ? `${scope.sourceId}:${scope.productId}:${scope.intervalId}:${scope.startMs ?? ''}:${scope.endMs ?? ''}` : '';
const formatExportTime = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const planPollKey = (state: StructurePlansState | null) => state ? JSON.stringify([
  state.status, state.version, state.currentRulesVersion, state.taskKey, state.complete, state.recoverable, state.retryable, state.canContinue,
  state.savedVersions?.map(item => `${item.version}:${item.taskKey}`),
  state.plans.map(plan => plan.id), state.coverage?.covered, state.coverage?.openingCovered, state.coverage?.remainingIds,
  state.usablePlanIds, state.issues?.map(issue => [issue.code, issue.message]), state.confirmation, state.context?.visibility,
]) : '';

function StructureComposeConfirmation({ plan, onConfirm, onClose }: { plan: NonNullable<StructurePlansState['confirmation']>; onConfirm: () => void; onClose: () => void }) {
  const dialog = React.useRef<HTMLDivElement>(null), cancel = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => { const previous = document.activeElement as HTMLElement | null; cancel.current?.focus(); return () => previous?.focus?.(); }, []);
  return createPortal(<div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4 animate-in fade-in duration-150" onClick={onClose}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="确认 AI 拼结构" className="w-full max-w-[420px] rounded-xl border border-[var(--border)] bg-[var(--dock-pane)] p-4 text-[12px] text-[var(--text)] shadow-xl animate-in fade-in zoom-in-95 duration-150" onClick={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
      if (event.key === 'Tab') { const buttons = dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'); if (!buttons?.length) return; const first = buttons[0]!, last = buttons[buttons.length - 1]!; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } }
    }}>
      <strong className="text-[14px]">{plan.retry ? '重试失败批次' : '拼结构'}</strong>
      <p className="mt-3">{plan.retry ? '只重新请求这一个失败批次，已有方案保留。' : '根据当前商品的话术生成视频方案，完成后可预览和导出。'}</p>
      {plan.openingCount != null && <p className="mt-2">本次处理 {plan.openingCount} 个开头。</p>}
      <p className="mt-2 text-[var(--text-muted)]">本次最多调用模型 {plan.requestCount ?? 1} 次，可能产生费用。完成后自动保存。</p>
      {!plan.enabled && <p role="alert" className="mt-3 text-[var(--warn)]">{plan.message}</p>}
      <div className="mt-4 flex gap-2"><button className={`${button} min-h-9 flex-1 bg-[var(--accent)] text-[var(--accent-text,#fff)]`} disabled={!plan.enabled || !plan.id} onClick={onConfirm}>确认 AI 拼结构</button><button ref={cancel} className={`${button} min-h-9 px-4`} onClick={onClose}>取消</button></div>
    </div>
  </div>, document.body);
}

export function StructureWorkspace({ projectId, onProject, onLeave }: { projectId: string; onProject: (id: string) => void; onLeave: () => void }) {
  const [workspace, setWorkspace] = React.useState<StructureWorkspaceState | null>(null);
  const [scope, setScope] = React.useState<StructureScope | null>(null);
  const currentScope = React.useRef(scope); currentScope.current = scope;
  const [plans, setPlans] = React.useState<StructurePlansState | null>(null);
  const [readingPlans, setReadingPlans] = React.useState(false);
  const [rulesVersion, setRulesVersion] = React.useState<string | undefined>();
  const currentRules = React.useRef<string | undefined>(undefined);
  const [preview, setPreview] = React.useState<StructurePlan | null>(null);
  const [previewRequest, setPreviewRequest] = React.useState({ clipIndex: 0, requestId: 0 });
  const openPreview = (plan: StructurePlan, clipIndex = 0) => {
    setPreviewRequest(previous => ({ clipIndex, requestId: previous.requestId + 1 }));
    setPreview(plan);
  };
  const closePreview = React.useCallback(() => setPreview(null), []);
  const acceptPlans = React.useCallback((next: StructurePlansState, requestedVersion?: string) => {
    const version = next.version ?? requestedVersion;
    if (currentRules.current !== version) { setPreview(null); setOpeningTypeFilter(''); }
    currentRules.current = version; setRulesVersion(version);
    if (next.exportHistory) {
      setExportHistory(previous => {
        const merged = { ...previous };
        for (const [id, summary] of Object.entries(next.exportHistory ?? {})) {
          const old = previous[id];
          if (!old || old.latest.exportedAt < summary.latest.exportedAt ||
              old.latest.exportedAt === summary.latest.exportedAt && old.count < summary.count) merged[id] = summary;
        }
        return JSON.stringify(previous) === JSON.stringify(merged) ? previous : merged;
      });
    }
    setPlans(previous => planPollKey(previous) === planPollKey(next) ? previous : next);
  }, []);
  const [exportHistory, setExportHistory] = React.useState<Record<string, StructurePlanExportSummary>>({});
  const [companyUser, setCompanyUser] = React.useState<HostCompanyUser | null>(null);
  const [folder, setFolder] = React.useState('');
  const [projectTitle, setProjectTitle] = React.useState('结构视频');
  const [error, setError] = React.useState(''), [working, setWorking] = React.useState(false), [switching, setSwitching] = React.useState(false);
  const [plansOpen, setPlansOpen] = React.useState(true);
  const [openingTypeFilter, setOpeningTypeFilter] = React.useState('');
  const [sortMode, setSortMode] = React.useState<StructurePlanSortMode>(() => readStructurePlanSortMode());
  const changeSortMode = React.useCallback((next: StructurePlanSortMode) => { setSortMode(next); writeStructurePlanSortMode(next); }, []);
  const [expandedOpenings, setExpandedOpenings] = React.useState<Set<string>>(() => new Set());
  const [selectedPlans, setSelectedPlans] = React.useState<Set<string>>(() => new Set());
  const [batchRevision, setBatchRevision] = React.useState(0);
  const [batchPreparing, setBatchPreparing] = React.useState(false);
  const [confirmation, setConfirmation] = React.useState<{ scope: StructureScope; plan: NonNullable<StructurePlansState['confirmation']> } | null>(null);
  const [wholeLive, setWholeLive] = React.useState<WholeLiveProgress | null>(null);
  const [wholeLiveChecking, setWholeLiveChecking] = React.useState(false);
  const [wholeLiveStarting, setWholeLiveStarting] = React.useState(false);
  const [wholeLivePausing, setWholeLivePausing] = React.useState(false);
  const [wholeLiveNotice, setWholeLiveNotice] = React.useState('');
  const [wholeLiveDialog, setWholeLiveDialog] = React.useState<null | 'fresh' | 'existing' | 'confirm-reset'>(null);
  const [localCounts, setLocalCounts] = React.useState<{ productCount: number; intervalCount: number }>({ productCount: 0, intervalCount: 0 });
  const prevWholeLiveStatusRef = React.useRef<WholeLiveProgress['status'] | null>(null);
  const composeAfterSelection = React.useRef('');
  const submitLock = React.useRef(false);
  const listContainer = React.useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = React.useState(300);
  const pendingExport = React.useRef<{ signature: string; requestId: string } | null>(null);
  const host = useHostPanel();
  // The existing Layout menu owns the host chat. Preserve its saved state on entry;
  // only explicitly opening plans switches away from it, without remounting the chat.
  const plansVisible = plansOpen && !host?.open;
  const save = React.useRef<() => Promise<void>>(async () => {});
  const productRefresh = React.useRef<(() => Promise<StructureScope | null>) | null>(null);
  const active = workspace?.activeProjectId ?? projectId;
  const request = React.useRef(0), generation = React.useRef(0);
  const switchLock = React.useRef(false);
  const hostSet = React.useRef(host?.setOpen); hostSet.current = host?.setOpen;
  const registerSave = React.useCallback((next: () => Promise<void>) => { save.current = next; return () => { if (save.current === next) save.current = async () => {}; }; }, []);
  const registerProductRefresh = React.useCallback((next: () => Promise<StructureScope | null>) => {
    productRefresh.current = next;
    return () => { if (productRefresh.current === next) productRefresh.current = null; };
  }, []);
  const isSelectionChanged = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409 && e.body?.code === 'STRUCTURE_SELECTION_CHANGED';
  const showPlans = React.useCallback(() => { hostSet.current?.(false); setPlansOpen(true); }, []);
  const [teamHistoryUnavailable, setTeamHistoryUnavailable] = React.useState(false);
  const refreshHistory = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    let alive = true, reading = false, again = false;
    let timer: number | undefined;
    const refresh = async () => {
      if (!alive || document.visibilityState !== 'visible') return;
      if (reading) { again = true; return; }
      reading = true;
      window.clearTimeout(timer);
      let delay = 3_000;
      try {
        const { history, teamStatus } = await api.structureExportHistory(projectId);
        if (!alive) return;
        setTeamHistoryUnavailable(teamStatus === 'unavailable');
        setExportHistory(previous => JSON.stringify(previous) === JSON.stringify(history) ? previous : history);
        if (!teamStatus) delay = 15_000;
      } catch {
        if (alive) setTeamHistoryUnavailable(true);
      } finally {
        reading = false;
        if (alive) {
          timer = window.setTimeout(refresh, again ? 0 : delay);
          again = false;
        }
      }
    };
    refreshHistory.current = refresh;
    setExportHistory({});
    setTeamHistoryUnavailable(false);
    void refresh();
    const stopEvents = projectEvents(projectId, event => {
      if (event.type === 'structure-export-history') void refresh();
    });
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false;
      refreshHistory.current = () => {};
      stopEvents();
      document.removeEventListener('visibilitychange', refresh);
      window.clearTimeout(timer);
    };
  }, [projectId]);
  React.useEffect(() => { if (batchRevision > 0) refreshHistory.current(); }, [batchRevision]);
  React.useEffect(() => {
    const company = studioHost?.company;
    if (!company) return;
    let alive = true;
    void company.state().then(s => { if (alive) setCompanyUser(s.status === 'signed-in' ? s.user ?? null : null); }).catch(() => {});
    const unsub = company.onChange(s => { if (alive) setCompanyUser(s.status === 'signed-in' ? s.user ?? null : null); });
    return () => { alive = false; unsub(); };
  }, []);
  React.useEffect(() => { setSelectedPlans(new Set()); pendingExport.current = null; }, [projectId, scopeKey(scope), plans?.taskKey]);
  React.useLayoutEffect(() => {
    const element = listContainer.current; if (!element) return;
    const resize = new ResizeObserver(() => setListHeight(Math.max(40, element.clientHeight - 12)));
    resize.observe(element); return () => resize.disconnect();
  }, []);
  React.useEffect(() => {
    if (!switching) return;
    const block = (event: KeyboardEvent) => { event.preventDefault(); event.stopImmediatePropagation(); };
    window.addEventListener('keydown', block, true);
    return () => window.removeEventListener('keydown', block, true);
  }, [switching]);
  const setAddress = (id: string) => { const url = new URL(location.href); if (id === projectId) url.searchParams.delete('structureDraft'); else url.searchParams.set('structureDraft', id); history.replaceState(null, '', `${url.pathname}${url.search}`); };
  React.useEffect(() => {
    let alive = true;
    void api.structureWorkspace(projectId).then(async current => {
      if (current.activeProjectId !== projectId) current = await api.selectStructureDraft(projectId, current.activeProjectId);
      if (!alive) return;
      setWorkspace(current); setAddress(current.activeProjectId);
      const draft = current.drafts.find(item => item.projectId === current.activeProjectId); if (draft) setScope(draft.scope);
    }).catch(e => { if (alive) { setError(String(e.message ?? e)); setWorkspace({ ownerId: projectId, activeProjectId: projectId, drafts: [] }); } });
    void api.film(projectId).then(value => { if (alive) { setFolder(value.folder); setProjectTitle(value.project.name); } }).catch(e => { if (alive) setError(String(e.message ?? e)); });
    return () => { alive = false; generation.current += 1; request.current += 1; };
  }, [projectId]);
  const onScope = React.useCallback((next: StructureScope | null) => {
    if (scopeKey(currentScope.current) !== scopeKey(next)) { request.current += 1; generation.current += 1; currentScope.current = next; }
    setScope(previous => scopeKey(previous) === scopeKey(next) ? previous : next);
  }, []);
  const handleSelectionChanged = async (fallbackScope: StructureScope, version?: string) => {
    pendingExport.current = null;
    setSelectedPlans(new Set());
    setConfirmation(null);
    const fresh = productRefresh.current ? await productRefresh.current() : fallbackScope;
    if (!fresh) {
      onScope(null);
      setPlans(null);
      return { message: '商品讲解范围或归属已变化，已刷新商品列表；未执行或重发原操作。', refreshedScope: null as StructureScope | null };
    }
    const changedScope = scopeKey(fresh) !== scopeKey(currentScope.current);
    if (changedScope) onScope(fresh);
    const next = await api.structurePlans(projectId, fresh, version);
    if (!changedScope || scopeKey(currentScope.current) === scopeKey(fresh)) acceptPlans(next, version);
    return { message: '方案保存位置、范围或版本已更新，已自动刷新最新数据；未执行或重发原操作。', refreshedScope: fresh };
  };
  const refreshPlans = async (selected: StructureScope, version = currentRules.current) => {
    const token = ++request.current; setReadingPlans(true);
    try { const next = await api.structurePlans(projectId, selected, version); if (token === request.current && scopeKey(currentScope.current) === scopeKey(selected)) { acceptPlans(next, version); setError(''); } }
    catch (e) {
      if (token !== request.current) return;
      if (isSelectionChanged(e)) {
        try { const { message } = await handleSelectionChanged(selected, version); if (token === request.current) setError(message); }
        catch (readError) { if (token === request.current) setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
    }
    finally { if (token === request.current) setReadingPlans(false); }
  };
  React.useEffect(() => {
    const token = ++request.current; generation.current += 1; setWorking(false); setPlans(null); setPreview(null); setOpeningTypeFilter(''); setConfirmation(null); currentRules.current = undefined; setRulesVersion(undefined);
    setReadingPlans(!!scope);
    if (!scope) return;
    const composeOnLoad = composeAfterSelection.current === scopeKey(scope); composeAfterSelection.current = '';
    void api.structurePlans(projectId, scope).then(value => { if (request.current !== token) return; setReadingPlans(false); acceptPlans(value); if (composeOnLoad && value.confirmation && needsStructureGeneration(value)) setConfirmation({ scope, plan: value.confirmation }); }, async e => {
      if (request.current !== token) return;
      setReadingPlans(false);
      if (isSelectionChanged(e)) {
        try { const { message } = await handleSelectionChanged(scope); setError(message); }
        catch (readError) { setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
        return;
      }
      setError(String(e.message ?? e));
    });
  }, [projectId, scopeKey(scope)]);
  // Once submitted, polling and reopening only read progress; they never resubmit AI work.
  React.useEffect(() => {
    const key = scopeKey(scope);
    if (!scope || plans?.status !== 'running') return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined, delay = 1000, unchanged = 0, pollSeq = 0;
    let lastKey = planPollKey(plans);
    const schedule = (ms: number) => { clearTimeout(timer); if (alive && document.visibilityState !== 'hidden') timer = setTimeout(poll, ms); };
    const poll = async () => {
      if (!alive || document.visibilityState === 'hidden') return;
      const seq = ++pollSeq;
      try {
        const next = await api.structurePlans(projectId, scope, rulesVersion);
        if (!alive || seq !== pollSeq || currentRules.current !== rulesVersion || scopeKey(currentScope.current) !== key) return;
        const nextKey = planPollKey(next);
        if (nextKey === lastKey) {
          unchanged += 1;
          delay = unchanged < 4 ? 1000 : unchanged < 6 ? 2000 : 5000;
        } else {
          unchanged = 0;
          delay = 1000;
        }
        lastKey = nextKey;
        acceptPlans(next, rulesVersion);
        if (next.status === 'running') schedule(delay);
      } catch (e) {
        if (!alive || seq !== pollSeq) return;
        if (isSelectionChanged(e)) {
          try { const { message } = await handleSelectionChanged(scope, rulesVersion); if (alive && seq === pollSeq) setError(message); }
          catch (readError) { if (alive && seq === pollSeq) setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
          return;
        }
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') schedule(0);
      else { clearTimeout(timer); pollSeq += 1; }
    };
    document.addEventListener('visibilitychange', onVisible);
    schedule(delay);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [projectId, scopeKey(scope), plans?.status, rulesVersion, acceptPlans]);
  const compose = async (selected: StructureScope, generate = true) => {
    showPlans(); setError('');
    // A card click carries the exact lecture even if React has not yet applied its selection.
    if (scopeKey(currentScope.current) !== scopeKey(selected)) { composeAfterSelection.current = generate ? scopeKey(selected) : ''; onScope(selected); return; }
    const token = ++generation.current; request.current += 1; setWorking(true); setReadingPlans(true);
    try {
      const next = await api.structurePlans(projectId, selected);
      if (generation.current !== token) return;
      const needsConfirmation = generate && needsStructureGeneration(next) && next.confirmation;
      // Read current analysis/results without submitting another generation.
      acceptPlans(next);
      if (needsConfirmation) setConfirmation({ scope: selected, plan: next.confirmation! });
    } catch (e) {
      if (generation.current !== token) return;
      if (isSelectionChanged(e)) {
        try { const { message } = await handleSelectionChanged(selected); if (generation.current === token) setError(message); }
        catch (readError) { if (generation.current === token) setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
    finally { if (generation.current === token) { setWorking(false); setReadingPlans(false); } }
  };
  const requestLatestRules = async () => {
    const selected = scope, latest = plans?.currentRulesVersion;
    if (!selected || !latest) return;
    const token = ++generation.current; request.current += 1; setWorking(true); setError('');
    try {
      const next = await api.structurePlans(projectId, selected, latest);
      if (generation.current !== token || scopeKey(currentScope.current) !== scopeKey(selected)) return;
      if (next.status === 'idle' && next.confirmation?.enabled) setConfirmation({ scope: selected, plan: next.confirmation });
      else if (next.confirmation && !next.confirmation.enabled && next.confirmation.message) setError(next.confirmation.message);
      else acceptPlans(next, latest);
    } catch (e) {
      if (generation.current !== token) return;
      if (isSelectionChanged(e)) {
        try { const { message } = await handleSelectionChanged(selected, latest); if (generation.current === token) setError(message); }
        catch (readError) { if (generation.current === token) setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
    finally { if (generation.current === token) setWorking(false); }
  };
  const requestMissingOpenings = async () => {
    const selected = scope, version = currentRules.current;
    if (!selected) return;
    const token = ++generation.current; request.current += 1; setWorking(true); setError('');
    try {
      const next = await api.structurePlans(projectId, selected, version, { fillMissingOpenings: true });
      if (generation.current !== token || scopeKey(currentScope.current) !== scopeKey(selected)) return;
      if (next.confirmation?.enabled) setConfirmation({ scope: selected, plan: next.confirmation });
      else if (next.confirmation?.message) setError(next.confirmation.message);
      else acceptPlans(next, version);
    } catch (e) {
      if (generation.current !== token) return;
      if (isSelectionChanged(e)) {
        try { const { message } = await handleSelectionChanged(selected, version); if (generation.current === token) setError(message); }
        catch (readError) { if (generation.current === token) setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
    finally { if (generation.current === token) setWorking(false); }
  };
  const confirmComposition = async () => {
    if (!confirmation?.plan.id || submitLock.current) return;
    submitLock.current = true;
    const selected = confirmation.scope, plan = confirmation.plan, version = plan.rulesVersion ?? currentRules.current, token = ++generation.current;
    setConfirmation(null); setWorking(true); setError('');
    try { const next = plan.retry && plan.taskKey ? await api.retryStructurePlans(projectId, selected, plan.taskKey, version, plan.id!) : await api.generateStructurePlans(projectId, selected, plan.id!, !!plan.continuation, version, !!plan.fillMissingOpenings); if (generation.current === token) acceptPlans(next, version); }
    catch (e) {
      if (generation.current === token) {
        if (isSelectionChanged(e)) {
          try { const { message } = await handleSelectionChanged(selected, version); if (generation.current === token) setError(message); }
          catch (readError) { if (generation.current === token) setError(`范围或版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
        } else {
          await refreshPlans(selected, version);
          if (generation.current === token) setError(e instanceof Error ? e.message : String(e));
        }
      }
    }
    finally { submitLock.current = false; if (generation.current === token) setWorking(false); }
  };
  const switchTo = async (id: string | null) => {
    if (switchLock.current) return; switchLock.current = true; setSwitching(true); setError('');
    try { await save.current(); const next = await api.selectStructureDraft(projectId, id); const selected = next.drafts.find(draft => draft.projectId === next.activeProjectId); if (selected) onScope(selected.scope); setPreview(null); setWorkspace(next); setAddress(next.activeProjectId); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { switchLock.current = false; setSwitching(false); }
  };
  const edit = async (plan: StructurePlan) => {
    if (!scope || !plans?.taskKey || !isSavedStructurePlanUsable(plans, plan.id) || switchLock.current) return; switchLock.current = true; setSwitching(true); setError('');
    try {
      await save.current();
      const draft = await api.editStructurePlan(projectId, scope, plans.taskKey, plan.id);
      const next = await api.selectStructureDraft(projectId, draft.project.id);
      setPreview(null); setWorkspace(next); setAddress(next.activeProjectId);
    } catch (e) {
      if (isSelectionChanged(e)) {
        try { const { message } = await handleSelectionChanged(scope); setError(message); }
        catch (readError) { setError(`方案版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}`); }
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
    finally { switchLock.current = false; setSwitching(false); }
  };
  const rawGroups = React.useMemo(() => groupStructurePlansByOpening(plans?.plans ?? []), [plans?.plans]);
  const { groups, rankByPlanId } = React.useMemo(() => rankStructureOpeningGroups(rawGroups, plans, sortMode), [rawGroups, plans, sortMode]);
  const expandedScopeRef = React.useRef('');
  React.useEffect(() => {
    const key = `${scopeKey(scope)}:${plans?.taskKey ?? ''}:${plans?.version ?? ''}`;
    const reset = expandedScopeRef.current !== key;
    expandedScopeRef.current = key;
    setExpandedOpenings(prev => nextExpandedOpenings(prev, groups, reset));
  }, [scope, plans?.taskKey, plans?.version, groups]);
  const openingTypeCounts = React.useMemo(() => { const counts = new Map<string, number>(); for (const group of groups) { const type = structurePlanCard(group.plans[0]!).openingType; counts.set(type, (counts.get(type) ?? 0) + 1); } return [...counts.entries()].map(([type, count]) => ({ type, count })); }, [groups]);
  const shownGroups = openingTypeFilter ? groups.filter(group => structurePlanCard(group.plans[0]!).openingType === openingTypeFilter) : groups;
  const localPlans = plans?.context?.visibility === 'local';
  const planTitle = localPlans ? '本机方案' : '公共方案';
  const shown = shownGroups.flatMap(group => group.plans);
  type OpeningGroup = typeof groups[number];
  type PlanRow = { kind: 'opening'; key: string; group: OpeningGroup } | { kind: 'plan'; key: string; plan: StructurePlan };
  const rows: PlanRow[] = shownGroups.flatMap(group => [
    { kind: 'opening' as const, key: `opening:${group.key}`, group },
    ...(expandedOpenings.has(group.key) ? group.plans.map(plan => ({ kind: 'plan' as const, key: `plan:${plan.id}`, plan })) : []),
  ]);
  const usablePlans = (plans?.plans ?? []).filter(plan => isSavedStructurePlanUsable(plans, plan.id));
  const autoSelectPlans = usablePlans.filter(plan => !plan.noPriceSeeding);
  const autoSelectShown = shown.filter(plan => !plan.noPriceSeeding && isSavedStructurePlanUsable(plans, plan.id));
  const selectedIds = selectedStructurePlanIds(usablePlans, selectedPlans);
  const exportSelected = async (options: StructureBatchExportOptions, overridePlanIds?: string[]) => {
    const targetIds = overridePlanIds ?? selectedIds;
    if (!scope || !plans?.taskKey || !targetIds.length || targetIds.some(id => !isSavedStructurePlanUsable(plans, id)) || switchLock.current) throw new Error('请等待保存完成后，重新勾选已保存的方案');
    switchLock.current = true; setSwitching(true); setBatchPreparing(true); setError('');
    const exporterName = options.exporterName || companyUser?.name || companyUser?.username || undefined;
    const exporterAccount = options.exporterAccount || companyUser?.username || undefined;
    const payloadOptions: StructureBatchExportOptions = {
      ...options,
      ...(exporterName ? { exporterName } : {}),
      ...(exporterAccount ? { exporterAccount } : {}),
    };
    const selection = { scope: { ...scope }, taskKey: plans.taskKey, planIds: [...targetIds] };
    const signature = JSON.stringify({ ...selection, ...payloadOptions });
    if (pendingExport.current?.signature !== signature) pendingExport.current = { signature, requestId: crypto.randomUUID() };
    const requestId = pendingExport.current.requestId;
    try {
      await save.current();
      await api.exportStructurePlans(projectId, selection.scope, selection.taskKey, selection.planIds, requestId, payloadOptions);
      setSelectedPlans(new Set()); pendingExport.current = null;
    } catch (e) {
      if (isSelectionChanged(e)) {
        // The server rejected this request before creating a batch. Refresh only
        // the saved results; never replay an export or a paid generation request.
        pendingExport.current = null;
        try {
          await handleSelectionChanged(selection.scope);
        } catch (readError) {
          const message = `方案版本已变化，重新读取失败：${readError instanceof Error ? readError.message : String(readError)}。本次未导出，请稍后重新打开方案。`;
          setError(message); throw new Error(message);
        }
        const message = '方案保存位置或版本已更新，已重新读取已有结果；请重新勾选后导出。本次未导出，也未重新分析。';
        setError(message); throw new StructureExportSelectionChangedError(message);
      }
      setError(e instanceof Error ? e.message : String(e)); throw e;
    }
    finally { setBatchRevision(value => value + 1); switchLock.current = false; setSwitching(false); setBatchPreparing(false); }
  };
  const activeDraft = workspace?.drafts.find(item => item.projectId === active);
  const draftLabel = activeDraft ? structureDraftLabel(activeDraft.planId, plans?.plans ?? []) : undefined;
  const composeRef = React.useRef(compose); composeRef.current = compose;
  const switchToRef = React.useRef(switchTo); switchToRef.current = switchTo;
  const refreshRef = React.useRef(refreshPlans); refreshRef.current = refreshPlans;
  const exportRef = React.useRef(exportSelected); exportRef.current = exportSelected;
  const onComposeStable = React.useCallback((selected: StructureScope, generate?: boolean) => void composeRef.current(selected, generate), []);
  const onReturnStable = React.useCallback(() => void switchToRef.current(null), []);
  const onAnalysisUpdatedStable = React.useCallback(() => { const selected = currentScope.current; if (selected) void refreshRef.current(selected); }, []);
  const acceptWholeLive = React.useCallback((next: WholeLiveProgress, notifyOnFinish: boolean) => {
    const prev = prevWholeLiveStatusRef.current;
    prevWholeLiveStatusRef.current = next.status;
    setWholeLive(next);
    if (notifyOnFinish && prev === 'running' && next.status !== 'running') {
      void productRefresh.current?.().then(refreshed => {
        if (refreshed) void refreshRef.current(refreshed);
        else if (currentScope.current) void refreshRef.current(currentScope.current);
      }).catch(() => {
        if (currentScope.current) void refreshRef.current(currentScope.current);
      });
      if (next.status === 'complete') setWholeLiveNotice('整场分析与拼结构已完成（未自动导出）');
      else if (next.status === 'partial') setWholeLiveNotice('整场分析部分完成，已保留已完成进度');
      else if (next.status === 'paused') setWholeLiveNotice('整场分析已暂停，已完成进度已保留');
      else if (next.status === 'failed') setError(next.error || '整场分析未完成');
    }
  }, []);
  React.useEffect(() => {
    let cancelled = false;
    setWholeLive(null);
    prevWholeLiveStatusRef.current = null;
    setWholeLiveNotice('');
    void api.wholeLiveStatus(projectId, { includeExisting: true }).then(next => { if (!cancelled) acceptWholeLive(next, false); }).catch(() => {});
    return () => { cancelled = true; };
  }, [projectId, acceptWholeLive]);
  React.useEffect(() => {
    if (wholeLive?.status !== 'running') return undefined;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void api.wholeLiveStatus(projectId).then(next => { if (!cancelled) acceptWholeLive(next, true); }).catch(() => {});
    }, 1500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [projectId, wholeLive?.status, acceptWholeLive]);
  const startWholeLiveMode = React.useCallback(async (mode: 'fresh' | 'resume' | 'reset', confirmReset = false) => {
    if (wholeLiveStarting) return;
    setWholeLiveStarting(true); setError(''); setWholeLiveNotice('');
    try {
      const next = await api.startWholeLive(projectId, { mode, ...(confirmReset ? { confirmReset: true } : {}) });
      setWholeLiveDialog(null);
      acceptWholeLive(next, false);
    } catch (e) {
      if (e instanceof ApiError && e.body?.code === 'WHOLE_LIVE_EXISTING_DATA') {
        void api.wholeLiveStatus(projectId, { includeExisting: true }).then(latest => acceptWholeLive(latest, false)).catch(() => {});
        setWholeLiveDialog('existing');
      } else if (e instanceof ApiError && e.body?.code === 'WHOLE_LIVE_RESET_CONFIRM_REQUIRED') {
        setWholeLiveDialog('confirm-reset');
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setWholeLiveStarting(false);
    }
  }, [projectId, acceptWholeLive, wholeLiveStarting]);
  const pauseWholeLive = React.useCallback(async () => {
    if (wholeLivePausing) return;
    setWholeLivePausing(true); setError('');
    try {
      const next = await api.pauseWholeLive(projectId);
      acceptWholeLive(next, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWholeLivePausing(false);
    }
  }, [projectId, acceptWholeLive, wholeLivePausing]);
  const handleWholeLiveClick = React.useCallback(async () => {
    if (wholeLiveChecking || wholeLiveStarting) return;
    if (wholeLive?.status === 'running') { await pauseWholeLive(); return; }
    if (wholeLive?.status === 'paused' || wholeLive?.status === 'interrupted') { await startWholeLiveMode('resume'); return; }
    setWholeLiveChecking(true); setError(''); setWholeLiveNotice('');
    try {
      const [latest, localRes] = await Promise.all([
        api.wholeLiveStatus(projectId, { includeExisting: true }),
        readProductAnalysis(projectId).catch(() => null),
      ]);
      acceptWholeLive(latest, false);
      if (latest.status === 'running') return;
      const local = localRes?.analysis;
      const visibleProducts = local?.products.filter(p => !p.sharedLayoutHidden && !p.joinedInto) ?? [];
      const visibleIntervals = local?.intervals.filter(i => !i.sharedLayoutHidden && !i.joinedScopeIds?.length) ?? [];
      const hasRealProducts = visibleProducts.length > 0 && (
        visibleIntervals.length > 0
        || (local?.discoveryApplied?.length ?? 0) > 0
        || (local?.manualEdits?.length ?? 0) > 0
        || visibleProducts.length > 1
      );
      const productCount = hasRealProducts ? visibleProducts.length : 0;
      const intervalCount = visibleIntervals.length;
      setLocalCounts({ productCount, intervalCount });
      const localHasData = Boolean(local && (hasRealProducts || intervalCount > 0 || local.candidates.length > 0));
      if (latest.existing?.hasExisting || localHasData) setWholeLiveDialog('existing');
      else setWholeLiveDialog('fresh');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWholeLiveChecking(false);
    }
  }, [projectId, acceptWholeLive, pauseWholeLive, startWholeLiveMode, wholeLive?.status, wholeLiveChecking, wholeLiveStarting]);
  const existingCounts = React.useMemo(() => {
    const ex = wholeLive?.existing;
    return {
      transcriptCount: ex?.transcriptCount ?? 0,
      productCount: Math.max(ex?.productCount ?? 0, localCounts.productCount),
      intervalCount: Math.max(ex?.intervalCount ?? 0, localCounts.intervalCount),
      analyzedIntervalCount: ex?.analyzedIntervalCount ?? 0,
      planCount: ex?.planCount ?? 0,
    };
  }, [wholeLive?.existing, localCounts]);
  const onExportStable = React.useCallback((options: StructureBatchExportOptions, overridePlanIds?: string[]) => exportRef.current(options, overridePlanIds), []);
  const bridgeOrdinals = React.useMemo(() => {
    if (!selectedIds.length) return null;
    const idSet = new Set(selectedIds);
    return (plans?.plans ?? []).flatMap((plan, index) => idSet.has(plan.id) ? [index + 1] : []);
  }, [plans?.plans, selectedIds]);
  const exportedSelectedPlans = React.useMemo(() => {
    if (!selectedIds.length) return [];
    const idSet = new Set(selectedIds);
    return (plans?.plans ?? []).flatMap((plan, index) => {
      if (!idSet.has(plan.id)) return [];
      const summary = exportHistory[plan.id];
      return summary ? [{ planId: plan.id, ordinal: index + 1, summary }] : [];
    });
  }, [plans?.plans, selectedIds, exportHistory]);
  const batchExport = React.useMemo<StructureBatchExportSelection | undefined>(
    () => bridgeOrdinals ? { projectId, title: projectTitle, ordinals: bridgeOrdinals, selectedPlanIds: selectedIds, exportedPlans: exportedSelectedPlans, onExport: onExportStable } : undefined,
    [projectId, projectTitle, bridgeOrdinals, selectedIds, exportedSelectedPlans, onExportStable],
  );
  const onProjectRef = React.useRef(onProject);
  onProjectRef.current = onProject;
  const onLeaveRef = React.useRef(onLeave);
  onLeaveRef.current = onLeave;
  const onProjectStable = React.useCallback((id: string) => onProjectRef.current(id), []);
  const onLeaveStable = React.useCallback(() => onLeaveRef.current(), []);
  const renderWholeLiveControl = React.useCallback((hasNormalAnalysis: boolean): React.ReactNode => {
    const mode = wholeLiveControlMode({ loaded: Boolean(wholeLive), status: wholeLive?.status, hasExisting: wholeLive?.existing?.hasExisting, hasNormalAnalysis });
    const showProgress = Boolean(wholeLive && (mode === 'running' || mode === 'resume'));
    if (mode === 'hidden' && !showProgress && !wholeLiveNotice) return null;
    const srcList = Object.values(wholeLive?.sources ?? {});
    const prodList = Object.values(wholeLive?.products ?? {});
    const transcribeDone = srcList.length > 0 && srcList.every(s => s.transcribe === 'complete');
    const discoverDone = srcList.length > 0 && srcList.every(s => s.discover === 'complete');
    const totalProds = Math.max(Number(wholeLive?.totalProducts) || 0, prodList.length);
    const analyzedProds = prodList.filter(p => p.analyze?.status === 'complete').length;
    const composedProds = prodList.filter(p => ['complete', 'failed', 'skipped'].includes(p.compose?.status)).length;
    const totalPlans = prodList.reduce((sum, p) => sum + (Number(p.compose?.planCount) || 0), 0);
    const pct = wholeLive?.status === 'complete'
      ? 100
      : totalProds > 0
        ? Math.min(100, Math.round(((transcribeDone ? 10 : 3) + (discoverDone ? 10 : 0) + ((analyzedProds + composedProds) / (totalProds * 2)) * 80)))
        : (discoverDone ? 20 : transcribeDone ? 10 : 3);
    return <>
      {mode === 'running' && (
        <button
          type="button"
          disabled={wholeLivePausing || Boolean(wholeLive?.pauseRequested)}
          onClick={() => void pauseWholeLive()}
          className={`${button} w-full`}
        >
          {(wholeLivePausing || wholeLive?.pauseRequested) ? '正在暂停…' : '暂停分析'}
        </button>
      )}
      {mode === 'resume' && (
        <button
          type="button"
          disabled={wholeLiveStarting}
          onClick={() => void startWholeLiveMode('resume')}
          className={`${button} w-full border-[var(--accent)]/40 bg-[var(--accent)]/12 text-[var(--accent)]`}
        >
          {wholeLiveStarting ? '正在继续…' : '继续分析'}
        </button>
      )}
      {mode === 'start' && (
        <button
          type="button"
          disabled={wholeLiveChecking || wholeLiveStarting}
          onClick={() => void handleWholeLiveClick()}
          className={`${button} w-full`}
        >
          {wholeLiveChecking ? '检测中…' : '整场分析'}
        </button>
      )}
      {showProgress && (
        <div role="status" aria-label="整场分析进度" className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[11px]">
          <div className="flex items-center justify-between gap-2 text-[var(--text)]">
            <span>{transcribeDone ? '转写 ✔' : '转写…'} · {discoverDone ? `拆品 ✔ (${totalProds}品)` : '拆品…'}</span>
            <span className="tabular-nums text-[var(--text-muted)]">{pct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
            <div className="h-full rounded-full bg-[var(--accent)] transition-all duration-300" style={{ width: `${pct}%` }} />
          </div>
          <p className="tabular-nums text-[10.5px] text-[var(--text-muted)]">
            话术与画面 {analyzedProds}/{totalProds} · 拼结构 {composedProds}/{totalProds} · 已出 {totalPlans} 条
          </p>
        </div>
      )}
      {wholeLiveNotice && <p role="status" className="text-[var(--text-muted)]">{wholeLiveNotice}</p>}
    </>;
  }, [wholeLive, wholeLiveChecking, wholeLiveStarting, wholeLivePausing, wholeLiveNotice, handleWholeLiveClick, pauseWholeLive, startWholeLiveMode]);
  const rightWidth = plansVisible ? 350 : 0;
  const bridge = React.useMemo<StructureEditorBridge>(() => ({
    ownerId: projectId, scope, rightWidth, preview, previewRequest, previewFolder: folder,
    onScope, onCompose: onComposeStable, onClosePreview: closePreview, onShowPlans: showPlans,
    registerSave, registerProductRefresh, onReturnToProject: onReturnStable, onAnalysisUpdated: onAnalysisUpdatedStable,
    draftLabel, batchExport, renderWholeLiveControl,
  }), [projectId, scope, rightWidth, preview, previewRequest, folder, onScope, onComposeStable, closePreview, showPlans, registerSave, registerProductRefresh, onReturnStable, onAnalysisUpdatedStable, draftLabel, batchExport, renderWholeLiveControl]);
  return <div data-active-structure-draft={active} inert={Boolean(confirmation || wholeLiveDialog)}>
    {workspace && <div inert={switching} aria-busy={switching}><ProjectView key={active} projectId={active} onProject={onProjectStable} onLeave={onLeaveStable} structure={bridge} /></div>}
    {!workspace && <div className="p-6 text-[13px]">正在读取工程与个人草稿…</div>}
    <aside aria-label={localPlans ? '本机结构方案' : '公共结构方案'} className={`fixed z-40 flex flex-col rounded-xl border border-[var(--border)] bg-[var(--dock-pane)] text-[var(--text)] shadow-lg transition-all duration-200 ${plansVisible ? 'opacity-100' : 'pointer-events-none translate-x-4 opacity-0'}`} style={{ top: 40, right: 8, bottom: 8, width: 334 }} aria-hidden={!plansVisible} inert={!plansVisible}>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] p-3"><ListVideo size={16} /><strong className="flex-1 text-[13px]">{planTitle}</strong><button aria-label="收起方案" className={button} onClick={() => setPlansOpen(false)}><X size={14} /></button></div>
      <div className="shrink-0 border-b border-[var(--border)] p-3 text-[12px]">
        {workspace && workspace.drafts.length > 0 ? <div className="flex items-center gap-1"><span className="shrink-0 text-[11px] text-[var(--text-muted)]">当前编辑</span><select aria-label="我的独立草稿" className="min-w-0 flex-1 rounded bg-[var(--surface)] p-1" value={active} disabled={switching} onChange={e => void switchTo(e.target.value)}><option value={projectId}>已有成片</option>{workspace.drafts.map(draft => <option key={draft.projectId} value={draft.projectId}>{structureDraftLabel(draft.planId, plans?.plans ?? [])}</option>)}</select>{activeDraft && <button className={button} disabled={switching} onClick={() => void switchTo(null)}>返回已有成片</button>}</div> : <p className="text-[11px] text-[var(--text-muted)]">当前编辑：已有成片</p>}
      </div>
      <div className="shrink-0 space-y-2 border-b border-[var(--border)] p-3 text-[12px]">
        {!scope ? <p>先在左侧选择一次商品讲解</p> : <>
          {plans?.status === 'unavailable' && <p role="alert" className="text-[var(--warn)]">暂时不能拼结构：{plans.issues?.[0]?.message ?? '当前话术信息不足，请核对已有分析'}</p>}
          <p className="font-medium" role="status">{readingPlans ? '正在读取已有方案…' : `${groups.length} 个开头 · ${plans?.plans.length ?? 0} 条方案`}</p>
          {plans?.coverage && <div role="status" aria-label="开头覆盖进度" className="text-[11px] text-[var(--text-muted)] animate-in fade-in duration-150">{['ai-structure-plans-v5', 'ai-structure-plans-v6', 'ai-structure-plans-v7', 'ai-structure-plans-v8', 'ai-structure-plans-v9', 'ai-structure-plans-v10', 'ai-structure-plans-v11', 'ai-structure-plans-v12', 'ai-structure-plans-v13', 'ai-structure-plans-v14'].includes(plans.version ?? '') ? <><p>本轮已处理 {plans.coverage.total - plans.coverage.remainingIds.length}/{plans.coverage.total} 个开头</p>{!!plans.coverage.remainingIds.length && <p className="mt-1">待补充 {plans.coverage.remainingIds.length} 个开头</p>}{plans.coverage.openingCovered != null && plans.coverage.openingCovered < plans.coverage.total && <p className="mt-1">其中 {plans.coverage.total - plans.coverage.openingCovered} 个开头暂未生成可用方案</p>}</> : <><p>开头已覆盖 {plans.coverage.covered}/{plans.coverage.total}</p>{plans.coverage.remainingIds.length > 0 ? <p className="mt-1">还有 {plans.coverage.remainingIds.length} 个开头未生成有效方案</p> : plans.coverage.total > 0 && <p className="mt-1">全部可用开头已有有效方案</p>}</>}</div>}
          {needsStructureGeneration(plans) && <button className={`${button} w-full border-transparent bg-[var(--accent)] text-[var(--accent-text,#fff)] hover:brightness-110`} disabled={working || switching} onClick={() => void compose(scope)}>{working ? '正在读取…' : plans?.status === 'idle' ? '拼结构' : '继续拼结构'}</button>}
          {canUpgradeStructureRules(plans) && <button className={`${button} w-full`} disabled={working || switching} onClick={() => void requestLatestRules()}>按当前规则重拼</button>}
          {canFillMissingOpenings(plans) && <button className={`${button} w-full`} disabled={working || switching} onClick={() => void requestMissingOpenings()}>补充未出方案的开头</button>}
          {plans?.status === 'busy' && <p>公共任务正在处理或等待恢复，未重复生成</p>}
          {plans?.status === 'running' && <p className="text-[var(--text-muted)]">AI 正在拼结构，返回后自动保存；切换或重开只读取进度，不重复发送</p>}
          {plans?.status === 'failed' && <p role="alert" className="text-[var(--warn)]">本次生成失败，已有方案已保留</p>}
          {plans?.status === 'failed' && plans.recoverable && <button className={button} disabled={working} onClick={async () => { const selected = scope, version = currentRules.current, token = ++generation.current; setWorking(true); try { const next = await api.recoverStructurePlans(projectId, selected, version); if (token === generation.current) acceptPlans(next, version); } catch (e) { if (token === generation.current) { if (isSelectionChanged(e)) { try { const { message } = await handleSelectionChanged(selected, version); if (token === generation.current) setError(message); } catch (err) { if (token === generation.current) setError(String(err)); } } else setError(String(e)); } } finally { if (token === generation.current) setWorking(false); } }}>恢复已保存返回</button>}
          {plans?.status === 'failed' && plans.retryable && plans.taskKey && <button className={`${button} ml-2`} disabled={working} onClick={async () => { const selected = scope, version = currentRules.current, token = ++generation.current; setWorking(true); try { const next = await api.retryStructurePlans(projectId, selected, plans.taskKey!, version); if (token === generation.current) { acceptPlans(next, version); if (next.confirmation?.retry) setConfirmation({ scope: selected, plan: next.confirmation }); } } catch (e) { if (token === generation.current) { if (isSelectionChanged(e)) { try { const { message } = await handleSelectionChanged(selected, version); if (token === generation.current) setError(message); } catch (err) { if (token === generation.current) setError(String(err)); } } else setError(String(e)); } } finally { if (token === generation.current) setWorking(false); } }}>重试失败批次</button>}
          {plans?.status === 'publish-pending' && <p className="text-[var(--warn)]">本机结果已保留，公共保存尚未完成；补存只保存已有结果</p>}
          {plans?.status === 'publish-pending' && <button className={button} disabled={working} onClick={async () => { const selected = scope, token = ++generation.current; setWorking(true); try { await api.publishStructurePlans(projectId, selected.sourceId, plans.taskKey!); if (token === generation.current) await refreshPlans(selected); } catch (e) { if (token === generation.current) setError(String(e)); } finally { if (token === generation.current) setWorking(false); } }}>补存已有公共结果</button>}
        </>}
        {error && <p role="alert" className="text-[var(--warn)]">{error}</p>}
        {(error || ['failed', 'unavailable', 'publish-pending'].includes(plans?.status ?? '')) && <button className={button} onClick={() => requestFeedback([error || '结构方案未完成', ...(plans?.issues ?? []).map(issue => issue.message)].join('\n'), 'structure')}>反馈问题</button>}
      </div>
      <StructurePlanToolbar buttonClass={button} hasScope={!!scope} working={working} switching={switching} sortMode={sortMode} speedHint={plans?.plans.length && plans.plans.every(plan => plan.speed === 1) ? '原速 · 保留完整表达' : '1.3 倍速 · 30～40 秒'} totalGroups={groups.length} totalPlans={plans?.plans.length ?? 0} openingTypeFilter={openingTypeFilter} openingTypeCounts={openingTypeCounts} canSelectAll={!!autoSelectPlans.length} canSelectFiltered={!!autoSelectShown.length} hasSelection={!!selectedIds.length} onRefresh={() => scope && void refreshPlans(scope)} onOpeningTypeFilter={setOpeningTypeFilter} onSortMode={changeSortMode} onSelectAll={() => setSelectedPlans(new Set(autoSelectPlans.map(plan => plan.id)))} onSelectFiltered={() => setSelectedPlans(previous => new Set([...previous, ...autoSelectShown.map(plan => plan.id)]))} onClearSelection={() => setSelectedPlans(new Set())} />
      <div ref={listContainer} className="min-h-0 flex-1 overflow-hidden px-3 pb-3">
        <VirtualList label="结构方案列表" items={rows} itemKey={row => row.key} estimateHeight={row => row.kind === 'opening' ? 62 : 190} gap={8} maxHeight={listHeight} renderItem={row => {
          if (row.kind === 'opening') {
            const group = row.group, card = structurePlanCard(group.plans[0]!), expanded = expandedOpenings.has(group.key);
            const distinctCount = plans?.coverage?.perOpening?.find(item => item.openingId === group.openingId)?.distinctCount;
            return <button type="button" data-opening-group={group.openingId ?? group.key} aria-label={`${expanded ? '收起' : '展开'}开头 ${card.title}`} aria-expanded={expanded} title={card.fullHook} className="flex w-full items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg-hover)] p-2.5 text-left transition duration-150 hover:border-[var(--accent)] active:scale-[0.99] animate-in fade-in slide-in-from-top-1" onClick={() => setExpandedOpenings(previous => { const next = new Set(previous); if (next.has(group.key)) next.delete(group.key); else next.add(group.key); return next; })}><ChevronDown size={14} className={`shrink-0 transition-transform duration-150 ${expanded ? '' : '-rotate-90'}`} /><strong className="min-w-0 flex-1 line-clamp-2 text-[12px] leading-4">{card.title}</strong><span className="shrink-0 text-[11px] tabular-nums text-[var(--text-muted)]">{distinctCount != null ? `${distinctCount} 种结构` : `${group.plans.length} 条`}</span></button>;
          }
          const plan = row.plan;
          const number = (plans?.plans.findIndex(item => item.id === plan.id) ?? 0) + 1;
          const card = structurePlanCard(plan), selected = preview?.id === plan.id;
          const exported = exportHistory[plan.id];
          const exportTime = exported ? formatExportTime(exported.latest.exportedAt) : '';
          const exportTitle = exported ? exported.records.slice(0, 6).map(r => `${r.exporterName} · ${r.methodLabel}（${formatExportTime(r.exportedAt)}）`).join('\n') : undefined;
          return <article data-structure-plan={plan.id} className={`ml-3 flex min-h-[176px] flex-col rounded-lg border p-2.5 transition-all duration-200 animate-in fade-in slide-in-from-top-1 ${selected ? 'border-[var(--accent)]' : 'border-[var(--border)] hover:border-[var(--text-dim)]'}`} style={{ background: selected ? 'color-mix(in srgb, var(--accent) 12%, var(--dock-pane))' : 'var(--surface)' }}>
            <label className="mb-2 flex cursor-pointer items-center gap-2 text-[11px]">
              <input type="checkbox" aria-label={`选择方案 ${number} 导出`} checked={selectedIds.includes(plan.id)} disabled={switching || !isSavedStructurePlanUsable(plans, plan.id)} onChange={() => setSelectedPlans(previous => toggleStructurePlan(previous, plan.id))} className="h-3.5 w-3.5 accent-[var(--accent)] transition" />
              <span className="flex-1">方案 {String(number).padStart(3, '0')}</span>{sortMode === 'recommended' && rankByPlanId.get(plan.id)?.tier === 'top' && <span data-plan-rank="top" title={rankByPlanId.get(plan.id)!.highlights.join(' · ') || '综合评分靠前'} className="rounded bg-[var(--accent)]/15 px-1 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">推荐</span>}<span className="font-semibold tabular-nums">{card.durationLabel}</span>
            </label>
            {exported && <div className="mb-1.5 flex max-w-full flex-wrap items-center gap-1.5">
              <div data-plan-exported="true" title={exportTitle} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded bg-[var(--accent)]/12 px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                <span className="truncate">已导出 · {exported.latest.exporterName}{exportTime ? `（${exportTime}）` : ''}</span>
                {exported.count > 1 && <span className="shrink-0 tabular-nums opacity-85">· 共{exported.count}次</span>}
              </div>
              {exported.latestVideo?.artifact && <div className="inline-flex shrink-0 items-center gap-1">
                <button type="button" title="直接播放共享成片" aria-label={`播放方案 ${number} 已导出成片`} onClick={() => void api.openStructureExportArtifact(projectId, plan.id, 'open', exported.latestVideo?.id).catch(err => setError(err instanceof Error ? err.message : String(err)))} className="inline-flex h-5 items-center gap-0.5 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 text-[10px] text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"><Play size={9} />播放</button>
                <button type="button" title="在文件夹中定位共享成片" aria-label={`定位方案 ${number} 已导出成片`} onClick={() => void api.openStructureExportArtifact(projectId, plan.id, 'reveal', exported.latestVideo?.id).catch(err => setError(err instanceof Error ? err.message : String(err)))} className="inline-flex h-5 items-center gap-0.5 rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 text-[10px] text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"><FolderOpen size={9} />定位</button>
              </div>}
            </div>}
            {plan.noPriceSeeding && <div className="mb-1.5">
              <span data-plan-no-price-seeding="true" title="本讲解段无成交报价，已剔除所有价格句，仅作纯种草/待补价底稿，默认不加入一键全选导出" className="inline-flex items-center rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-500">无报价·纯种草版</span>
            </div>}
            <p className="line-clamp-2 text-[11px] leading-4 text-[var(--text-muted)]" title={card.fullCoreQuotes}>{card.subtitle}</p>
            <div aria-label="方案结构" className="mt-2.5 flex gap-1 overflow-x-auto pb-0.5">
              {card.blocks.map((block, index) => <button type="button" key={index} aria-label={`预览方案 ${number} 第 ${index + 1} 段 ${block.fullLabel}`} title={`点击预览 · ${block.fullLabel} · ${(block.durationMs / 1000).toFixed(1)}秒`} onClick={() => openPreview(plan, index)} className="flex h-6 min-w-[40px] items-center justify-center rounded-sm px-1 text-[9px] text-[var(--text-muted)] transition duration-150 hover:brightness-125 active:scale-95 focus-visible:outline-2 focus-visible:outline-[var(--accent)]" style={{ flexGrow: block.durationMs, flexBasis: 0, background: `color-mix(in srgb, ${block.color} 23%, transparent)` }}>{block.label}</button>)}
            </div>
            {!card.durationInRange && <p className="mt-1 text-[10px] text-[var(--warn)]">{card.durationHint}</p>}
            <details className="group mt-1.5 text-[10px] text-[var(--text-muted)]">
              <summary className="cursor-pointer rounded py-0.5 transition hover:text-[var(--text)]">完整原话与来源 · {plan.clips.length}段</summary>
              <div className="mt-1 max-h-60 overflow-auto border-t border-[var(--border)] pb-1 animate-in fade-in slide-in-from-top-1 duration-150"><p className="mt-1">{card.coreCount} 个卖点 · {card.speedLabel} · {card.summary}</p>{plan.clips.map((clip, index) => <button type="button" key={index} aria-label={`预览原话 ${number} 第 ${index + 1} 段`} title="点击跳到这段原片" onClick={() => openPreview(plan, index)} className="mt-2 block w-full rounded text-left text-[11px] leading-relaxed transition duration-150 hover:bg-[var(--bg-hover)] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"><span className="mb-0.5 block text-[var(--text-dim)]">{clip.roles.map(structureRole).join('/')} · {sourceTime(clip.startMs)}–{sourceTime(clip.endMs)}{clip.assetPath ? ` · ${clip.assetPath}` : ''}</span>{clip.text}</button>)}</div>
            </details>
            <div className="mt-auto grid grid-cols-2 gap-2 pt-2">
              <button aria-label={`预览方案 ${number}`} aria-pressed={selected} className={`${button} flex h-7 items-center justify-center gap-1 text-[10px]`} onClick={() => openPreview(plan)}>{selected ? <><span className="h-1 w-1 rounded-full bg-[var(--accent)]" />正在预览</> : <><Play size={11} />预览方案</>}</button>
              <button className={`${button} flex h-7 items-center justify-center gap-1 border-transparent bg-[var(--accent)] text-[10px] font-medium text-[var(--accent-text,#fff)] hover:brightness-110`} disabled={switching || !isSavedStructurePlanUsable(plans, plan.id)} onClick={() => void edit(plan)}>编辑副本<ArrowUpRight size={11} /></button>
            </div>
          </article>;
        }} />
      </div>
      <div className="shrink-0 border-t border-[var(--border)] p-3 text-[11px]">
        <p aria-live="polite" className="mb-2">已选 {selectedIds.length} 条</p>
        <p className="text-[var(--text-muted)]">{batchPreparing ? '正在保存并固定版本…' : '勾选或全选后，点击右上角「导出」命名并导出'}</p>
        <p className="mt-1 text-[var(--text-muted)]">优先使用个人草稿 · 可分别导出或合并到一个工程</p>
      </div>
      {teamHistoryUnavailable && <p role="status" className="px-3 text-xs text-[var(--text-muted)]">团队导出记录暂未同步，连接恢复后会自动更新。</p>}
      <StructureExportBatches projectId={projectId} revision={batchRevision} />
    </aside>
    {!plansVisible && !host?.open && <button className={`${button} fixed right-3 top-10 z-50 bg-[var(--surface)]`} onClick={showPlans}><ListVideo size={14} className="mr-1 inline" />{planTitle}</button>}
    {confirmation && <StructureComposeConfirmation {...confirmation} onConfirm={() => void confirmComposition()} onClose={() => setConfirmation(null)} />}
    {wholeLiveDialog === 'existing' && createPortal(
      <div className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150" role="dialog" aria-modal="true" aria-label="已有分析成果保护" onClick={() => setWholeLiveDialog(null)}>
        <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--dock-pane)] p-4 text-[var(--text)] shadow-2xl" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between gap-2 pb-2">
            <h2 className="text-[14px] font-semibold">检测到当前工程已有分析成果</h2>
            <button type="button" aria-label="关闭" onClick={() => setWholeLiveDialog(null)} className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"><X size={15} /></button>
          </div>
          <div className="space-y-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            <p>为防止误触覆盖或重复扣费，请选择处理方式：</p>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[11.5px] tabular-nums text-[var(--text)]">
              转写字幕 {existingCounts.transcriptCount} 份 · 已识别商品 {existingCounts.productCount} 个 · 讲解段 {existingCounts.intervalCount} 段（已分析 {existingCounts.analyzedIntervalCount} 段）· 已有方案 {existingCounts.planCount} 条
            </div>
          </div>
          <div className="mt-4 flex flex-col gap-2">
            <button type="button" disabled={wholeLiveStarting} onClick={() => void startWholeLiveMode('resume')} className="inline-flex h-8 w-full items-center justify-center rounded-lg bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-text,#fff)] hover:brightness-110 disabled:opacity-60">
              从断点续跑 / 补全缺失项
            </button>
            <button type="button" disabled={wholeLiveStarting} onClick={() => setWholeLiveDialog('confirm-reset')} className="inline-flex h-8 w-full items-center justify-center rounded-lg border border-[var(--warn)]/50 px-3 text-[12px] font-medium text-[var(--warn)] hover:bg-[var(--warn)]/10 disabled:opacity-60">
              复用转写重新分析
            </button>
            <button type="button" onClick={() => setWholeLiveDialog(null)} className="inline-flex h-8 w-full items-center justify-center rounded-lg border border-[var(--border)] px-3 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]">
              取消
            </button>
          </div>
        </div>
      </div>,
      document.body,
    )}
    {wholeLiveDialog === 'confirm-reset' && createPortal(
      <div className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150" role="dialog" aria-modal="true" aria-label="二次确认复用转写重新分析" onClick={() => setWholeLiveDialog(null)}>
        <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--dock-pane)] p-4 text-[var(--text)] shadow-2xl" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between gap-2 pb-2">
            <h2 className="text-[14px] font-semibold text-[var(--warn)]">二次确认：复用转写重新分析</h2>
            <button type="button" aria-label="关闭" onClick={() => setWholeLiveDialog(null)} className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"><X size={15} /></button>
          </div>
          <div className="space-y-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            <p>将保留并直接复用已有<strong className="font-medium text-[var(--text)]">语音转写（ASR）</strong>，仅清空商品拆品、话术分析与拼接方案并重新分析（不会重复消耗转写费用；原始视频文件会保留）。</p>
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button type="button" disabled={wholeLiveStarting} onClick={() => setWholeLiveDialog('existing')} className="inline-flex h-8 items-center rounded-lg border border-[var(--border)] px-3 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]">返回上一步</button>
            <button type="button" disabled={wholeLiveStarting} onClick={() => void startWholeLiveMode('reset', true)} className="inline-flex h-8 items-center rounded-lg bg-[var(--warn)] px-3 text-[12px] font-medium text-white hover:brightness-110 disabled:opacity-60">{wholeLiveStarting ? '正在清理…' : '确认复用转写并重跑'}</button>
          </div>
        </div>
      </div>,
      document.body,
    )}
    {wholeLiveDialog === 'fresh' && createPortal(
      <div className="fixed inset-0 z-[10050] flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150" role="dialog" aria-modal="true" aria-label="确认开始整场分析" onClick={() => setWholeLiveDialog(null)}>
        <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--dock-pane)] p-4 text-[var(--text)] shadow-2xl" onClick={e => e.stopPropagation()}>
          <div className="flex items-center justify-between gap-2 pb-2">
            <h2 className="text-[14px] font-semibold">确认开始整场分析</h2>
            <button type="button" aria-label="关闭" onClick={() => setWholeLiveDialog(null)} className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"><X size={15} /></button>
          </div>
          <div className="space-y-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            <p>将按顺序执行：<strong className="font-medium text-[var(--text)]">转写 → 拆品 → 并发话术分析 → 逐品拼结构</strong>。</p>
            <p>过程中可随时点击「暂停分析」，完成后<strong className="font-medium text-[var(--text)]">不会自动导出</strong>视频或剪映草稿。</p>
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button type="button" disabled={wholeLiveStarting} onClick={() => setWholeLiveDialog(null)} className="inline-flex h-8 items-center rounded-lg border border-[var(--border)] px-3 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]">取消</button>
            <button type="button" disabled={wholeLiveStarting} onClick={() => void startWholeLiveMode('fresh')} className="inline-flex h-8 items-center rounded-lg bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-text,#fff)] hover:brightness-110 disabled:opacity-60">{wholeLiveStarting ? '正在启动…' : '确认开始'}</button>
          </div>
        </div>
      </div>,
      document.body,
    )}
  </div>;
}
