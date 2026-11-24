import React from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, GitBranch, MoreHorizontal, RefreshCw, Scissors, X } from 'lucide-react';
import { api, type LiveAnalysisState, type SharedProjectOpen } from '@/api';
import type { SharedVersionsState } from '@/lib/product-workflow-types';
import { productId, sourceTime, visibleProducts, savedStructureRange, structureRequestRange, productAnalysisRange, productResultRanges, productResultCandidates, productRecoveryNotice, isRecoveredProduct, type ProductAnalysis, type ProductInterval } from '@/lib/product-analysis';
import { structureColor } from '@/lib/structure-colors';
import { displayStructureTag, displayStructureTags, hasStructureTag, productStructureTags } from '@/lib/product-structure-tags';
import type { WorkspaceResource } from '@/lib/workspace-resources';
import { applyProductEdit, productRangeSummary } from '@/lib/product-manual';
import { useSourceWorkflow, type SourceWorkflowState } from '@/lib/use-source-workflow';
import { Popover } from './Popover';
import { ProductRanges } from './ProductRanges';
import { ProductDiscovery } from './ProductDiscovery';
import { ProductSharedVersions } from './ProductSharedVersions';
import { ExistingAnalysisSharing } from './ExistingAnalysisSharing';
import { TranscriptSeamReview } from './TranscriptSeamReview';
import { VirtualList } from './VirtualList';
import { ProductWorkflowConfirmation } from './ProductWorkflowConfirmation';
import type { StructureScope } from '@/lib/structure-workspace';

export interface ProductPanelProps {
  onCompose?: (scope: StructureScope, generate?: boolean) => void;
  onReturnToProject?: () => void;
  analysis: ProductAnalysis; history: ProductAnalysis | null; files: readonly WorkspaceResource[];
  selectedProductId: string | null; tag: string; onTagChange: (tag: string) => void; canDragCandidate: (id: string) => boolean; onSelectProduct: (id: string) => void;
  rangeSelection: { sourceId: string; intervalId: string };
  onRangeSelectionChange: (selection: { sourceId: string; intervalId: string }) => void;
  onSave: (next: ProductAnalysis) => Promise<void>; onRestore: () => Promise<void>;
  onLocate: (sourceId: string, ms: number, candidateId?: string, play?: boolean) => void;
  onAddCandidate: (id: string) => void;
  onOpenAddVideo?: () => void;
  onOpenSettings?: () => void;
  onDragCandidate: (id: string, event: React.DragEvent) => void; onDragCandidateEnd: () => void;
  projectId: string; onAnalysisComplete: () => Promise<void>; currentSourcePath?: string;
  candidateUnavailable: (candidate: ProductAnalysis['candidates'][number]) => boolean;
  candidateHistorical: (candidate: ProductAnalysis['candidates'][number]) => boolean;
}

const btn = 'rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text)] transition duration-150 hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-40';
const menuBtn = 'flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text)] transition hover:bg-[var(--bg-hover)] disabled:opacity-40';
const tags = productStructureTags;

type WholeVideoAction = (sourceId: string) => React.ReactNode;

function PanelDialog({ title, subtitle, onClose, children, maxWidth = 520 }: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  maxWidth?: number;
}) {
  const cardRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[10100] flex items-center justify-center bg-black/40 p-4 animate-in fade-in duration-150" onClick={onClose}>
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ maxWidth }}
        className="flex max-h-[84vh] w-full flex-col rounded-xl border border-[var(--border)] bg-[var(--dock-pane)] text-[12px] text-[var(--text)] shadow-xl animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold">{title}</h3>
            {subtitle && <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">{subtitle}</p>}
          </div>
          <button type="button" aria-label={`关闭${title}`} className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function ProductPanel(props: ProductPanelProps) {
  const [sharedOpen, setSharedOpen] = React.useState<SharedProjectOpen | null>(null);
  const [sharedError, setSharedError] = React.useState('');
  const [refresh, setRefresh] = React.useState(0);
  const [reading, setReading] = React.useState(false);
  const [wholeRequest, setWholeRequest] = React.useState<{ sourceId: string; productId: string; intervalId: string } | null>(null);
  const [savingScope, setSavingScope] = React.useState(false);
  const saving = React.useRef(false);

  const primarySourceId = props.analysis.sources.length === 1 ? props.analysis.sources[0]!.id : props.rangeSelection.sourceId;
  const activeProduct = props.analysis.products.find((p) => p.id === props.selectedProductId);
  const activeProductRanges = React.useMemo(
    () => [...productResultRanges(props.analysis, props.selectedProductId ?? '')].sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.startMs - b.startMs),
    [props.analysis, props.selectedProductId],
  );
  const selectedRange = activeProductRanges.find((r) => r.id === props.rangeSelection.intervalId && r.sourceId === props.rangeSelection.sourceId);
  const analysisRange = productAnalysisRange(props.analysis, props.selectedProductId ?? '', selectedRange);
  const workflowSourceId = analysisRange?.sourceId ?? activeProduct?.sourceIds[0] ?? primarySourceId;

  const workflow = useSourceWorkflow({
    projectId: props.projectId,
    sourceId: workflowSourceId,
    refreshKey: refresh,
    onAnalysisComplete: props.onAnalysisComplete,
  });

  const [sharedVersions, setSharedVersions] = React.useState<SharedVersionsState | null>(null);
  React.useEffect(() => {
    if (!workflowSourceId) { setSharedVersions(null); return; }
    let active = true;
    void api.sharedAnalysisVersions(props.projectId, workflowSourceId)
      .then((value) => { if (active) setSharedVersions(value); })
      .catch(() => {});
    return () => { active = false; };
  }, [props.projectId, workflowSourceId, refresh, workflow.workflowStatus?.transcription.status]);

  const wholeVideoAction: WholeVideoAction = (id) => {
    const data = props.analysis, source = data.sources.find(s => s.id === id);
    const linked = data.products.filter(p => p.sourceIds.includes(id));
    if (!source?.durationMs || props.onReturnToProject || linked.length > 1 ||
        [...data.intervals, ...(data.scopes ?? []), ...(data.unassigned ?? []), ...data.candidates].some(r => r.sourceId === id)) return null;
    const begin = async () => {
      if (saving.current) return;
      saving.current = true; setSavingScope(true); setSharedError('');
      try {
        const intervalId = productId(), owner = linked[0]?.id ?? productId();
        const next = applyProductEdit(data, { type: 'range', id: intervalId, sourceId: id, productId: owner,
          startMs: 0, endMs: source.durationMs!, ...(linked.length ? {} : { newProductName: source.assetPath.split('/').pop() || '整条视频' }) });
        await props.onSave(next);
        props.onSelectProduct(owner);
        props.onRangeSelectionChange({ sourceId: id, intervalId });
        setWholeRequest({ sourceId: id, productId: owner, intervalId });
      } catch (e) { setSharedError(e instanceof Error ? e.message : String(e)); }
      finally { saving.current = false; setSavingScope(false); }
    };
    return <button type="button" className={btn} disabled={savingScope || !!wholeRequest} onClick={() => void begin()}>分析整条视频</button>;
  };

  const attempted = React.useRef(new Set<string>());
  const identity = `${props.projectId}:${primarySourceId}`;
  const currentIdentity = React.useRef(identity); currentIdentity.current = identity;
  const updated = React.useRef(props.onAnalysisComplete); updated.current = props.onAnalysisComplete;
  const resume = async () => {
    if (!primarySourceId) return;
    setReading(true); setSharedError('');
    try {
      const report = await api.resumeSharedAnalyses(props.projectId, primarySourceId);
      if (currentIdentity.current !== identity) return;
      setSharedOpen(report);
      await updated.current();
      setRefresh((n) => n + 1);
    } catch (error) { if (currentIdentity.current === identity) setSharedError(error instanceof Error ? error.message : String(error)); }
    finally { if (currentIdentity.current === identity) setReading(false); }
  };

  React.useEffect(() => {
    const readReport = (event: Event) => {
      const targetProject = (event as CustomEvent<{ projectId?: string }>).detail?.projectId;
      if (!targetProject || targetProject === props.projectId) setRefresh(value => value + 1);
    };
    window.addEventListener('refresh-product-analysis', readReport);
    return () => window.removeEventListener('refresh-product-analysis', readReport);
  }, [props.projectId]);

  React.useEffect(() => {
    let active = true;
    setSharedError(''); setReading(false);
    void api.sharedProjectOpen(props.projectId).then(async result => {
      if (!active) return;
      setSharedOpen(result.sharedRead);
      const key = `${props.projectId}:${primarySourceId}`;
      // Upgrade incomplete old readers using saved artifacts only. The server
      // preserves edits and never invokes ASR or the model through this route.
      if (result.sharedRead && result.sharedRead.readerRevision !== 3 && primarySourceId && !attempted.current.has(key)) {
        attempted.current.add(key);
        await resume();
      }
    }, error => {
      if (active) setSharedError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [props.projectId, primarySourceId, refresh]);

  const showSharedAlert = Boolean(sharedError || sharedOpen?.warnings.length || sharedOpen?.status === 'unavailable' || sharedOpen?.status === 'review-required');

  return <>
    {showSharedAlert && (
      <div aria-label="共享读取提示" role="status" className="shrink-0 border-b border-[var(--border)] bg-[var(--bg-hover)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-muted)] transition duration-150">
        {sharedOpen?.warnings.map((warning, index) => <p key={index} className="text-[var(--warn)]">{warning}</p>)}
        {!sharedOpen?.warnings.length && sharedOpen && sharedOpen.status !== 'ready' && sharedOpen.status !== 'empty' && (
          <p>{sharedOpen.status === 'review-required' ? '部分共享结果待核对，请点击商品卡「版本」徽标或顶部「拆品」菜单查看' : '共享结果暂未读取，请点击右侧刷新或在「拆品」菜单检查'}</p>
        )}
        {sharedError && <p className="text-[var(--warn)]">读取共享状态失败：{sharedError}</p>}
        <div className="mt-1 flex items-center gap-2">
          {primarySourceId && <button type="button" className={btn} disabled={reading} onClick={() => void resume()}>{reading ? '刷新中…' : '补齐 / 刷新共享结果'}</button>}
        </div>
      </div>
    )}
    {wholeRequest && <ProductWorkflowConfirmation key={wholeRequest.intervalId} projectId={props.projectId} request={{ ...wholeRequest, action: 'analysis' }} onClose={() => setWholeRequest(null)} onDone={async () => { setWholeRequest(null); await props.onAnalysisComplete(); setRefresh(n => n + 1); }} />}
    <ProductPanelContent
      {...props}
      workflow={workflow}
      workflowSourceId={workflowSourceId}
      primarySourceId={primarySourceId}
      sharedVersions={sharedVersions}
      readingShared={reading}
      onResumeShared={resume}
      onRefreshAll={() => { setRefresh(n => n + 1); workflow.refreshNow(); }}
      wholeVideoAction={wholeVideoAction}
    />
  </>;
}

function ProductPanelContent({
  files, currentSourcePath, analysis, selectedProductId, rangeSelection: selected,
  onRangeSelectionChange: setSelection, onSelectProduct, onSave, onLocate, onAddCandidate,
  onDragCandidate, onDragCandidateEnd, onOpenAddVideo, onOpenSettings, projectId,
  onAnalysisComplete, candidateUnavailable, tag, onTagChange, canDragCandidate, onCompose,
  onReturnToProject, workflow, workflowSourceId, primarySourceId, sharedVersions,
  readingShared, onResumeShared, onRefreshAll, wholeVideoAction,
}: ProductPanelProps & {
  workflow: SourceWorkflowState;
  workflowSourceId: string;
  primarySourceId: string;
  sharedVersions: SharedVersionsState | null;
  readingShared: boolean;
  onResumeShared: () => Promise<void>;
  onRefreshAll: () => void;
  wholeVideoAction: WholeVideoAction;
}) {
  const [error, setError] = React.useState('');
  const [renamingProductId, setRenamingProductId] = React.useState<string | null>(null);
  const [productName, setProductName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [confirm, setConfirm] = React.useState<'transcribe' | 'analyze' | 'rerun' | null>(null);
  const [starting, setStarting] = React.useState(false);

  const [discoveryMenuOpen, setDiscoveryMenuOpen] = React.useState(false);
  const [cardMenuFor, setCardMenuFor] = React.useState<string | null>(null);
  const [discoveryModalOpen, setDiscoveryModalOpen] = React.useState(false);
  const [seamModalOpen, setSeamModalOpen] = React.useState(false);
  const [seamReviewRequest, setSeamReviewRequest] = React.useState(0);
  const [transcriptModalSourceId, setTranscriptModalSourceId] = React.useState<string | null>(null);
  const [transcriptSegmentsState, setTranscriptSegmentsState] = React.useState<{
    sourceId: string;
    segments: LiveAnalysisState['transcription']['segments'];
    loading: boolean;
    error: string;
  } | null>(null);
  const [pendingMenuAnalyze, setPendingMenuAnalyze] = React.useState<{
    projectId: string;
    productId: string;
    sourceId: string;
    intervalId: string;
  } | null>(null);
  const [versionModalProductId, setVersionModalProductId] = React.useState<string | null>(null);
  const [sharingModal, setSharingModal] = React.useState<{ mode: 'publish' | 'bind' | 'history'; productId?: string } | null>(null);

  const [showRecovered, setShowRecovered] = React.useState(() => {
    const item = analysis.products.find(p => p.id === selectedProductId);
    return !!item && isRecoveredProduct(item);
  });
  const candidatesSection = React.useRef<HTMLElement>(null);
  const [candidateScope, setCandidateScope] = React.useState<'range' | 'product'>('product');
  const [draggedCandidate, setDraggedCandidate] = React.useState<string>();

  const prevProductRef = React.useRef(selectedProductId);
  React.useEffect(() => {
    if (prevProductRef.current === selectedProductId) return;
    prevProductRef.current = selectedProductId;
    setRenamingProductId(null);
    setError('');
    setNotice('');
    setConfirm(null);
    setPendingMenuAnalyze(cur => (cur && cur.productId === selectedProductId ? cur : null));
  }, [selectedProductId]);

  const product = analysis.products.find((p) => p.id === selectedProductId);
  const ranges = React.useMemo(
    () => [...productResultRanges(analysis, selectedProductId ?? '')].sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.startMs - b.startMs),
    [analysis, selectedProductId],
  );
  const selectRange = (range: ProductInterval) => {
    setSelection({ sourceId: range.sourceId, intervalId: range.id });
    onLocate(range.sourceId, range.startMs);
  };
  const nameOfSource = React.useCallback((id: string) => analysis.sources.find((s) => s.id === id)?.assetPath ?? '来源不可用', [analysis.sources]);
  const saveName = async () => {
    if (!product || busy) return;
    const nextName = productName.trim();
    if (!nextName) { setError('商品名称不能为空。'); return; }
    if (nextName === product.name) { setRenamingProductId(null); setError(''); return; }
    setError(''); setNotice(''); setBusy(true);
    try {
      await onSave(applyProductEdit(analysis, { type: 'rename', productId: product.id, name: nextName }));
      if (!isRecoveredProduct({ ...product, name: nextName })) setShowRecovered(false);
      setRenamingProductId(null); setNotice('已保存');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const selectedRange = ranges.find(range => range.id === selected.intervalId && range.sourceId === selected.sourceId);
  const savedRange = selectedRange && savedStructureRange(analysis, selectedRange);
  const analysisRange = productAnalysisRange(analysis, selectedProductId ?? '', selectedRange);
  const selectedIds = React.useMemo(
    () => new Set([selectedRange?.id, savedRange?.id, ...(selectedRange?.joinedScopeIds ?? []), ...(savedRange?.joinedScopeIds ?? [])]),
    [selectedRange, savedRange],
  );

  // U4: Memoized candidate lists & tag counts
  const allCandidates = React.useMemo(
    () => (product ? productResultCandidates(analysis, product.id) : []),
    [analysis, product],
  );
  const candidates = React.useMemo(
    () => allCandidates.filter(c => candidateScope === 'product' || (c.sourceId === selected.sourceId && selectedIds.has(c.intervalId))),
    [allCandidates, candidateScope, selected.sourceId, selectedIds],
  );
  const recoveryNotice = !candidates.length ? productRecoveryNotice(analysis, selectedRange?.id ?? analysisRange?.id) : undefined;
  const recovered = !!savedRange && (savedRange.id !== selectedRange?.id || savedRange.kind === 'historical-analysis');
  const showSavedAnalysis = () => { setCandidateScope('product'); onTagChange('全部'); candidatesSection.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
  const activeTag = displayStructureTag(tag);
  const filtered = React.useMemo(
    () => candidates.filter((c) => hasStructureTag(c.tags, tag)),
    [candidates, tag],
  );
  const tagCounts = React.useMemo(
    () => Object.fromEntries(['全部', ...tags].map((t) => [t, t === '全部' ? candidates.length : candidates.filter((c) => hasStructureTag(c.tags, t)).length])) as Record<string, number>,
    [candidates],
  );
  const isDemo = React.useMemo(() => candidates.some((candidate) => candidate.origin === 'demo-data'), [candidates]);

  const candidateCounts = React.useMemo(() => new Map(analysis.products.map(p => [p.id, productResultCandidates(analysis, p.id).length])), [analysis]);
  const products = React.useMemo(() => visibleProducts(analysis), [analysis]);
  const pendingProducts = React.useMemo(() => products.filter(isRecoveredProduct), [products]);
  const shownProducts = React.useMemo(
    () => (showRecovered ? pendingProducts : products.filter(p => !isRecoveredProduct(p))),
    [showRecovered, pendingProducts, products],
  );
  const toggleRecovered = () => {
    if (showRecovered && product && isRecoveredProduct(product)) {
      const first = products.find(p => !isRecoveredProduct(p));
      if (first) onSelectProduct(first.id);
    }
    setShowRecovered(value => !value);
  };

  // Workflow state for the active source (lifted above product cards via useSourceWorkflow)
  const state = workflow.liveState;
  const preparation = workflow.workflowStatus;
  const intervalId = analysisRange?.id ?? '';
  const selectedAnalysis = state?.analyses?.[intervalId] ?? (state?.analysis.intervalId === intervalId ? state.analysis : undefined);
  const runningAnalysis = Object.values(state?.analyses ?? (state?.analysis ? { selected: state.analysis } : {})).find(a => a?.status === 'running');
  const selectedComplete = selectedAnalysis?.status === 'complete'
    && selectedAnalysis?.intervalId === analysisRange?.id
    && !selectedAnalysis?.stale
    && selectedAnalysis?.rangeStartMs === analysisRange?.startMs
    && selectedAnalysis?.rangeEndMs === analysisRange?.endMs;
  const analyzing = starting || !!runningAnalysis;
  const rangeLabel = analysisRange ? `${sourceTime(analysisRange.startMs)} – ${sourceTime(analysisRange.endMs)}` : '请先点选商品段';
  const historical = analysisRange?.kind === 'historical-analysis';
  const needsTranscript = !!state && state.transcription.status !== 'complete';
  const reviewTranscript = needsTranscript && !!(state?.transcription.boundaryReview || state?.transcription.code === 'ASR_BOUNDARY_REVIEW');
  const transcribing = state?.transcription.status === 'running';
  const preparing = transcribing || preparation?.preparation?.status === 'running' || preparation?.discovery.status === 'running';
  const reviewDiscovery = !needsTranscript && !!preparation?.needsReview;
  const prepared = !needsTranscript && !!preparation?.discoveryReady && !reviewDiscovery;
  const readBlocked = state?.transcription.code === 'ASR_READ_BLOCKED';
  const actionLabel = historical ? '历史结果' : runningAnalysis ? '分析中…' : selectedComplete ? '重新分析' : starting ? '提交中…' : selectedAnalysis?.status === 'failed' ? '重试分析' : '分析';
  const transcriptLabel = readBlocked ? '重新检查原片和字幕' : reviewTranscript ? '核对转写' : reviewDiscovery ? '核对拆品' : transcribing ? '转写中…' : preparing ? '拆品中…' : needsTranscript ? state?.transcription.status === 'failed' ? '重试转写' : '转写' : '继续拆品';

  const source = analysis.sources.find(item => item.id === workflowSourceId);
  const dailyEntry = !!analysis.sources.length && !analysis.intervals.length && !analysis.candidates.length;
  const scopeKey = `${projectId}:${workflowSourceId}:${analysisRange?.id ?? ''}:${analysisRange?.startMs ?? ''}:${analysisRange?.endMs ?? ''}`;
  const currentScopeRef = React.useRef(scopeKey);
  currentScopeRef.current = scopeKey;

  const requestFinished = async () => {
    const submittedScope = scopeKey;
    setStarting(true); setError('');
    try {
      await onAnalysisComplete();
      onRefreshAll();
      if (currentScopeRef.current === submittedScope) setConfirm(null);
    } catch (e) {
      if (currentScopeRef.current === submittedScope) {
        setError(e instanceof Error ? e.message : String(e));
        setConfirm(null);
      }
    } finally { setStarting(false); }
  };

  const versionInfoForProduct = (p: ProductAnalysis['products'][number]) => {
    const pRanges = productResultRanges(analysis, p.id);
    const intervalSet = new Set(pRanges.map(r => r.id));
    const groups = (sharedVersions?.groups ?? []).filter(g => g.action === 'analysis' && (g.productId === p.id || (g.intervalId && intervalSet.has(g.intervalId))));
    const maxGroupCount = groups.reduce((max, g) => Math.max(max, g.versions.length), 0);
    const updateAvailable = groups.some(g => g.updateAvailable);
    const historicalCount = pRanges.filter(r => r.kind === 'historical-analysis').length;
    const hasResults = (candidateCounts.get(p.id) ?? 0) > 0;
    const count = Math.max(maxGroupCount, historicalCount + (hasResults && maxGroupCount === 0 ? 1 : 0));
    return { count, updateAvailable, hasAny: count > 0 || (sharedVersions?.groups?.length ?? 0) > 0 };
  };

  const primaryActionBtn = (!selectedRange && state?.transcription.status === 'complete' && !analyzing && !preparation?.busy && !confirm ? wholeVideoAction(workflowSourceId) : null) ?? (
    <button
      type="button"
      className="h-7 flex-1 rounded border border-[var(--accent)] bg-[var(--accent)] px-2.5 text-[11px] font-medium text-[var(--accent-text,#fff)] transition duration-150 hover:brightness-110 active:scale-95 disabled:opacity-45"
      aria-label={`${actionLabel} ${rangeLabel}`}
      title={needsTranscript ? '请先完成整条原视频的转写' : `${selectedComplete ? '重新分析此商品段' : '仅分析此商品段'}：${rangeLabel}`}
      disabled={historical || !state || needsTranscript || analyzing || preparation?.busy || !!confirm || !analysisRange}
      onClick={() => setConfirm(selectedComplete ? 'rerun' : 'analyze')}
    >
      {actionLabel}
    </button>
  );

  const modalProduct = analysis.products.find(p => p.id === (versionModalProductId ?? sharingModal?.productId));
  const modalProductRanges = modalProduct ? productResultRanges(analysis, modalProduct.id) : [];
  const modalSourceId = modalProduct
    ? (modalProduct.id === selectedProductId ? workflowSourceId : (modalProductRanges[0]?.sourceId ?? modalProduct.sourceIds[0] ?? workflowSourceId))
    : workflowSourceId;
  const modalSource = analysis.sources.find(s => s.id === modalSourceId);

  React.useEffect(() => {
    if (!transcriptModalSourceId) {
      setTranscriptSegmentsState(null);
      return;
    }
    let active = true;
    const cached = transcriptModalSourceId === workflowSourceId ? state?.transcription.segments : undefined;
    if (cached?.length) {
      setTranscriptSegmentsState({ sourceId: transcriptModalSourceId, segments: cached, loading: false, error: '' });
      return () => { active = false; };
    }
    setTranscriptSegmentsState({ sourceId: transcriptModalSourceId, segments: [], loading: true, error: '' });
    void api.liveAnalysis(projectId, transcriptModalSourceId)
      .then((full) => {
        if (!active) return;
        setTranscriptSegmentsState({ sourceId: transcriptModalSourceId, segments: full.transcription.segments, loading: false, error: '' });
      })
      .catch((e) => {
        if (!active) return;
        setTranscriptSegmentsState({ sourceId: transcriptModalSourceId, segments: [], loading: false, error: e instanceof Error ? e.message : String(e) });
      });
    return () => { active = false; };
  }, [projectId, transcriptModalSourceId]);

  React.useEffect(() => {
    if (!pendingMenuAnalyze) return;
    if (pendingMenuAnalyze.projectId !== projectId || pendingMenuAnalyze.productId !== selectedProductId) {
      setPendingMenuAnalyze(null);
      return;
    }
    if (workflowSourceId !== pendingMenuAnalyze.sourceId || !state || !preparation) return;
    setPendingMenuAnalyze(null);
    if (historical || !analysisRange) {
      setNotice('当前仅保存了历史话术范围，暂不支持直接重分析。');
      return;
    }
    if (needsTranscript) {
      setError('该商品所属原视频尚未完成转写，请先在上方完成整条视频转写。');
      return;
    }
    if (analyzing || preparation.busy) {
      setNotice('当前视频已有任务运行中，请等待完成后再试。');
      return;
    }
    setConfirm(selectedComplete ? 'rerun' : 'analyze');
  }, [pendingMenuAnalyze, projectId, selectedProductId, workflowSourceId, state, preparation, historical, analysisRange, needsTranscript, analyzing, selectedComplete]);

  React.useEffect(() => {
    if ((confirm === 'analyze' || confirm === 'rerun') && state && (needsTranscript || historical || !analysisRange)) {
      setConfirm(null);
      if (needsTranscript) setError('该商品所属原视频尚未完成转写，请先在上方完成整条视频转写。');
    }
  }, [confirm, state, needsTranscript, historical, analysisRange]);

  const modalSegments = transcriptSegmentsState?.sourceId === transcriptModalSourceId ? transcriptSegmentsState.segments : [];
  const modalLoadingSegments = transcriptSegmentsState?.sourceId === transcriptModalSourceId && transcriptSegmentsState.loading;
  const modalSegmentsError = transcriptSegmentsState?.sourceId === transcriptModalSourceId ? transcriptSegmentsState.error : '';
  const needsPreparationStrip = !onReturnToProject && source && state && preparation && (!prepared || preparing || readBlocked || reviewTranscript || reviewDiscovery || state.transcription.status === 'failed' || (preparation.preparation?.status === 'failed' && !(preparation.preparation.phase === 'transcription' && !needsTranscript)));

  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto text-[12px] text-[var(--text)]">
    {!onReturnToProject && !source && (
      <div className="shrink-0 border-b border-[var(--border)] px-3 py-2.5">
        <p className="text-[11px] text-[var(--text-muted)]">尚未关联直播视频</p>
        {onOpenAddVideo && <button type="button" className={`${btn} mt-1.5 w-full`} onClick={onOpenAddVideo}>+ 添加视频并准备拆品</button>}
      </div>
    )}

    {needsPreparationStrip && source && (
      <section aria-label="原视频转写" className="shrink-0 space-y-1.5 border-b border-[var(--border)] bg-[var(--bg-hover)]/50 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] text-[var(--text-muted)]" title={source.assetPath}>
            {source.assetPath.split(/[\\/]/).at(-1)}{source.durationMs ? ` · ${sourceTime(source.durationMs)}` : ''}
          </span>
          <button
            type="button"
            className="h-7 shrink-0 rounded bg-[var(--accent)] px-2.5 text-[11px] font-medium text-[var(--accent-text,#fff)] transition hover:brightness-110 active:scale-95 disabled:opacity-45"
            aria-label={`${transcriptLabel} ${source.assetPath}`}
            disabled={!!(analyzing || preparing || confirm)}
            onClick={() => {
              if (readBlocked) onRefreshAll();
              else if (reviewTranscript) { setSeamModalOpen(true); setSeamReviewRequest(n => n + 1); }
              else if (reviewDiscovery) setDiscoveryModalOpen(true);
              else setConfirm('transcribe');
            }}
          >
            {transcriptLabel}
          </button>
        </div>
        {!readBlocked && (
          <p role="status" className="text-[10.5px] text-[var(--text-muted)]">
            {reviewTranscript ? '分段转写已完成，请核对交界处字幕。' : reviewDiscovery ? '商品识别已完成，请核对建议与当前范围差异。' : transcribing ? '正在转写整条视频，完成后保存字幕。' : preparing ? '正在识别商品，完成后显示商品列表。' : !needsTranscript ? '转写已完成，可分析商品或从「拆品 ▾」继续拆分。' : '先将整条视频转成文字，再按商品分析。'}
          </p>
        )}
        {transcribing && state?.transcription.progress && (
          <p role="status" className="text-[10.5px]">
            {state.transcription.progress.phase === 'extracting' ? '正在准备音频' : '正在识别音频'} · 第 {state.transcription.progress.currentSegment}/{state.transcription.progress.totalSegments} 段 · 已完成 {state.transcription.progress.completedSegments} 段
          </p>
        )}
        {state?.transcription.status === 'failed' && !reviewTranscript && state.transcription.error && <p role="alert" className="text-[10.5px] text-[var(--warn)]">{state.transcription.error}</p>}
        {!reviewTranscript && preparation?.preparation?.status === 'failed' && !(preparation.preparation.phase === 'transcription' && !needsTranscript) && <p role="alert" className="text-[10.5px] text-[var(--warn)]">{preparation.preparation.error}</p>}
      </section>
    )}

    <div className="shrink-0 border-b border-[var(--border)] px-3 pb-3 pt-2.5">
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <strong className="flex-1 text-[12.5px]">{showRecovered ? '待确认的已有分析' : '商品'}</strong>
        {pendingProducts.length > 0 && (
          <button type="button" className={btn} aria-expanded={showRecovered} onClick={toggleRecovered}>
            {showRecovered ? '返回商品列表' : `待确认 ${pendingProducts.length}`}
          </button>
        )}
        {!onReturnToProject && (
          <Popover
            open={discoveryMenuOpen}
            onOpenChange={setDiscoveryMenuOpen}
            align="end"
            trigger={
              <button
                type="button"
                aria-label="拆品菜单"
                aria-haspopup="menu"
                aria-expanded={discoveryMenuOpen}
                className={`${btn} inline-flex h-7 items-center gap-1 px-2`}
                onClick={() => setDiscoveryMenuOpen(v => !v)}
              >
                <Scissors size={12} />
                <span>拆品</span>
                <ChevronDown size={12} />
              </button>
            }
          >
            <div role="menu" aria-label="拆品菜单" className="w-52 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-lg)]">
              {source && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuBtn}
                  disabled={!!(analyzing || preparing || confirm)}
                  onClick={() => {
                    setDiscoveryMenuOpen(false);
                    if (readBlocked) onRefreshAll();
                    else if (reviewTranscript) { setSeamModalOpen(true); setSeamReviewRequest(n => n + 1); }
                    else if (reviewDiscovery) setDiscoveryModalOpen(true);
                    else setConfirm('transcribe');
                  }}
                >
                  <span>{transcriptLabel}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className={menuBtn}
                onClick={() => { setDiscoveryMenuOpen(false); setDiscoveryModalOpen(true); }}
              >
                <span>拆品建议与状态…</span>
              </button>
              {source && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuBtn}
                  onClick={() => { setDiscoveryMenuOpen(false); setSeamModalOpen(true); setSeamReviewRequest(n => n + 1); }}
                >
                  <span>核对字幕接缝…</span>
                </button>
              )}
              {primarySourceId && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuBtn}
                  disabled={readingShared}
                  onClick={() => { setDiscoveryMenuOpen(false); void onResumeShared(); }}
                >
                  <span>{readingShared ? '正在补齐共享分析…' : '补齐共享分析（不重跑）'}</span>
                </button>
              )}
              {source && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuBtn}
                  onClick={() => { setDiscoveryMenuOpen(false); setSharingModal({ mode: 'bind' }); }}
                >
                  <span>关联共享原片…</span>
                </button>
              )}
              {source && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuBtn}
                  onClick={() => { setDiscoveryMenuOpen(false); setTranscriptModalSourceId(source.id); }}
                >
                  <span>查看整场转写文本…</span>
                </button>
              )}
              <div className="my-1 border-t border-[var(--border)]" />
              {onOpenSettings && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuBtn}
                  onClick={() => { setDiscoveryMenuOpen(false); onOpenSettings(); }}
                >
                  <span>共享目录设置…</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className={menuBtn}
                onClick={() => { setDiscoveryMenuOpen(false); onRefreshAll(); }}
              >
                <span>刷新状态</span>
                <RefreshCw size={12} className="text-[var(--text-muted)]" />
              </button>
            </div>
          </Popover>
        )}
      </div>

      {showRecovered && <p className="mb-2 text-[11px] text-[var(--text-muted)]">这些原分析尚未对应到当前商品，内容已保留，可点卡确认归属或切换版本。</p>}

      {state && !selectedRange && wholeVideoAction(workflowSourceId) && (
        <div className="mb-2">{wholeVideoAction(workflowSourceId)}</div>
      )}

      <VirtualList
        items={shownProducts}
        itemKey={p => p.id}
        estimateHeight={p => p.id === selectedProductId ? 132 : 84}
        label="商品列表"
        maxHeight={300}
        pinnedKey={selectedProductId ?? undefined}
        revealKey={selectedProductId ?? undefined}
        renderItem={p => {
          const cardSelected = p.id === selectedProductId;
          const summary = productRangeSummary(analysis, p.id);
          const displayName = isRecoveredProduct(p) ? '已有分析（商品待确认）' : p.name;
          const original = isRecoveredProduct(p) ? [...analysis.intervals, ...(analysis.scopes ?? [])].find(range => range.productId === p.id) : undefined;
          const ver = versionInfoForProduct(p);
          const count = candidateCounts.get(p.id) ?? 0;
          const pRanges = productResultRanges(analysis, p.id);
          const pSourceId = pRanges[0]?.sourceId ?? p.sourceIds[0] ?? workflowSourceId;
          const pFirstInterval = cardSelected && selectedRange ? selectedRange : pRanges[0];
          const pAnalysisRange = productAnalysisRange(analysis, p.id, pFirstInterval);
          const pHistorical = pAnalysisRange?.kind === 'historical-analysis';
          const pSameWorkflowSource = pSourceId === workflowSourceId;
          const pAnalysis = pSameWorkflowSource && pAnalysisRange ? (state?.analyses?.[pAnalysisRange.id] ?? (state?.analysis.intervalId === pAnalysisRange.id ? state.analysis : undefined)) : undefined;
          const pComplete = pSameWorkflowSource
            ? (pAnalysis?.status === 'complete'
              && pAnalysis?.intervalId === pAnalysisRange?.id
              && !pAnalysis?.stale
              && pAnalysis?.rangeStartMs === pAnalysisRange?.startMs
              && pAnalysis?.rangeEndMs === pAnalysisRange?.endMs)
            : count > 0;

          return (
            <div
              key={p.id}
              data-product-card={p.id}
              className={`flex min-w-0 shrink-0 flex-col gap-2 rounded-lg border p-2.5 transition duration-150 ${cardSelected ? 'border-[var(--accent)] bg-[var(--accent)]/8' : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]/40 hover:bg-[var(--bg-hover)]'}`}
            >
              {cardSelected && renamingProductId === p.id ? <>
                <input autoFocus aria-label="商品名称" value={productName} disabled={busy} onChange={(e) => setProductName(e.target.value)} onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); void saveName(); } else if (e.key === 'Escape') { setRenamingProductId(null); setError(''); } }} className="h-8 w-full min-w-0 rounded-md border border-[var(--accent)] bg-[var(--dock-pane)] px-2 text-[12.5px] outline-none" />
                <div className="flex gap-1.5">
                  <button type="button" className={`${btn} h-7 flex-1`} disabled={busy} onClick={() => void saveName()}>保存</button>
                  <button type="button" className={`${btn} h-7 flex-1`} disabled={busy} onClick={() => { setRenamingProductId(null); setError(''); }}>取消</button>
                </div>
                <details open className="border-t border-[var(--border)] pt-2 text-[11px] text-[var(--text-muted)]">
                  <summary className="cursor-pointer transition-colors hover:text-[var(--accent)]">归属与人工修正</summary>
                  <ProductRanges analysis={analysis} productId={selectedProductId} selectedIntervalId={selected.intervalId} onSelectRange={selectRange} onSave={onSave} onLocate={onLocate} />
                </details>
              </> : <>
                <div className="flex items-start gap-1.5">
                  <button
                    type="button"
                    aria-pressed={cardSelected}
                    className="flex min-w-0 flex-1 flex-col gap-1 text-left transition active:scale-[.99]"
                    onClick={() => onSelectProduct(p.id)}
                  >
                    <span className="w-full break-words text-[13px] font-medium leading-4" title={`${displayName} · ${p.sourceIds.length} 个视频`}>
                      {displayName}
                    </span>
                    {original && <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">{sourceTime(original.startMs)} – {sourceTime(original.endMs)}</span>}
                    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] leading-4 text-[var(--text-muted)]">
                      <span>{summary.count ? `${summary.count} 段` : '未分段'}{summary.count > 0 ? ` · ${sourceTime(summary.totalMs)}` : ''}</span>
                      {count > 0 && <span className="font-medium text-[var(--accent)]">{count} 条话术</span>}
                    </span>
                  </button>

                  {!onReturnToProject && (
                    <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        aria-label={`版本管理：${displayName}`}
                        title="查看对比与切换历史版本"
                        onClick={() => { if (!cardSelected) onSelectProduct(p.id); setVersionModalProductId(p.id); }}
                        className={`relative inline-flex h-6 items-center gap-1 rounded border px-1.5 text-[10.5px] transition hover:border-[var(--accent)] hover:bg-[var(--bg-hover)] ${ver.updateAvailable ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border)] text-[var(--text-muted)]'}`}
                      >
                        <GitBranch size={10} />
                        <span>{ver.count > 0 ? `版本 ${ver.count}` : '版本'}</span>
                        {ver.updateAvailable && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden />}
                      </button>

                      <Popover
                        open={cardMenuFor === p.id}
                        onOpenChange={(open) => setCardMenuFor(open ? p.id : null)}
                        align="end"
                        trigger={
                          <button
                            type="button"
                            aria-label={`更多操作：${displayName}`}
                            aria-haspopup="menu"
                            aria-expanded={cardMenuFor === p.id}
                            onClick={() => setCardMenuFor(cur => cur === p.id ? null : p.id)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded border border-[var(--border)] text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                          >
                            <MoreHorizontal size={12} />
                          </button>
                        }
                      >
                        <div role="menu" aria-label={`${displayName}更多操作`} className="w-44 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-lg)]">
                          {pSourceId && (
                            <button
                              type="button"
                              role="menuitem"
                              className={menuBtn}
                              onClick={() => {
                                setCardMenuFor(null);
                                if (!cardSelected) onSelectProduct(p.id);
                                setTranscriptModalSourceId(pSourceId);
                              }}
                            >
                              <span>查看转写文本</span>
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            className={menuBtn}
                            disabled={pHistorical || !pAnalysisRange || (pSameWorkflowSource && (!state || needsTranscript || analyzing || preparation?.busy))}
                            onClick={() => {
                              setCardMenuFor(null);
                              if (!cardSelected) onSelectProduct(p.id);
                              if (pFirstInterval) setSelection({ sourceId: pFirstInterval.sourceId, intervalId: pFirstInterval.id });
                              if (pSameWorkflowSource && state) {
                                setConfirm(pComplete ? 'rerun' : 'analyze');
                              } else {
                                setPendingMenuAnalyze({ projectId, productId: p.id, sourceId: pSourceId, intervalId: pAnalysisRange?.id ?? '' });
                              }
                            }}
                          >
                            <span>{pComplete ? '重新分析' : '分析话术'}</span>
                          </button>
                          {pSourceId && (
                            <button
                              type="button"
                              role="menuitem"
                              className={menuBtn}
                              onClick={() => {
                                setCardMenuFor(null);
                                if (!cardSelected) onSelectProduct(p.id);
                                setSharingModal({ mode: 'publish', productId: p.id });
                              }}
                            >
                              <span>发布到共享盘…</span>
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            className={menuBtn}
                            disabled={busy}
                            onClick={() => {
                              setCardMenuFor(null);
                              if (!cardSelected) onSelectProduct(p.id);
                              setProductName(p.name);
                              setError('');
                              setRenamingProductId(p.id);
                            }}
                          >
                            <span>改名 / 归属</span>
                          </button>
                        </div>
                      </Popover>
                    </div>
                  )}
                </div>

                {cardSelected && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-2">
                    {onReturnToProject
                      ? <button type="button" className={btn} onClick={onReturnToProject}>返回工程分析</button>
                      : recovered && allCandidates.length && !analysisRange?.joinedScopeIds?.length
                        ? <button type="button" className={`${btn} h-7 flex-1`} onClick={showSavedAnalysis}>查看已有分析</button>
                        : primaryActionBtn}
                    {onCompose && (
                      <button
                        type="button"
                        className={`${btn} h-7 px-2.5`}
                        disabled={!analysisRange}
                        onClick={() => {
                          const range = analysisRange;
                          if (range) {
                            const saved = structureRequestRange(analysis, range);
                            onCompose({ sourceId: saved.sourceId, productId: saved.productId, intervalId: saved.id, startMs: saved.startMs, endMs: saved.endMs });
                          }
                        }}
                      >
                        拼结构
                      </button>
                    )}
                  </div>
                )}
              </>}
            </div>
          );
        }}
      />

      {workflowSourceId && !state && !workflow.error && <p className="mt-2 text-[10.5px] text-[var(--text-muted)]">正在读取任务状态…</p>}
      {runningAnalysis && (
        <p role="status" className="mt-2 text-[11px] text-[var(--accent)]">
          分析中… · {runningAnalysis.rangeStartMs !== undefined && runningAnalysis.rangeEndMs !== undefined ? `${sourceTime(runningAnalysis.rangeStartMs)} – ${sourceTime(runningAnalysis.rangeEndMs)}` : '已提交范围'} · 切换商品不影响后台任务
        </p>
      )}
      {historical && <p className="mt-2 text-[10.5px] text-[var(--text-muted)]">当前为保存的历史话术范围，可直接预览和选材；不代表当前商品切点。</p>}
      {workflow.error && <p role="alert" className="mt-2 text-red-500">{workflow.error} <button type="button" className={btn} onClick={onRefreshAll}>重试读取</button></p>}
      {selectedAnalysis?.status === 'failed' && selectedAnalysis?.error && <p role="alert" className="mt-2 text-red-500">{selectedAnalysis.error}</p>}
      {confirm && state && workflowSourceId && (confirm === 'transcribe' || (!needsTranscript && !historical && !!analysisRange)) && (
        <ProductWorkflowConfirmation
          key={`${scopeKey}:${confirm}`}
          projectId={projectId}
          request={{
            sourceId: workflowSourceId,
            action: confirm === 'transcribe' ? (needsTranscript ? 'transcription' : 'discovery') : 'analysis',
            ...(confirm === 'transcribe' && !needsTranscript ? { prepare: true } : {}),
            ...(confirm !== 'transcribe' && analysisRange ? { productId: analysisRange.productId, intervalId: analysisRange.id } : {}),
            rerun: confirm === 'rerun',
            retry: confirm === 'transcribe'
              ? (needsTranscript ? state.transcription.status === 'failed' : preparation?.discovery.status === 'failed')
              : (confirm !== 'rerun' && selectedAnalysis?.status === 'failed'),
          }}
          onDone={requestFinished}
          onClose={() => { setConfirm(null); onRefreshAll(); }}
        />
      )}
    </div>

    {notice && <p role="status" className="mx-3 my-2 shrink-0 text-[var(--text-muted)]">{notice}</p>}
    {error && <p role="alert" className="mx-3 my-2 shrink-0 text-red-500">{error}</p>}

    {!product ? (
      <p className="px-3 py-3 text-[var(--text-muted)]">选择商品开始整理</p>
    ) : (
      <section ref={candidatesSection} className="flex min-h-[180px] flex-1 flex-col border-t border-[var(--border)] px-3 py-2.5" aria-label="候选片段" title="按住候选片段可拖到下方成片时间线">
        <div className="mb-1.5 flex items-center gap-2">
          <h3 className="flex-1 font-medium">候选片段</h3>
          <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">{filtered.length} / {candidates.length}</span>
        </div>
        <div className="mb-2 flex flex-wrap gap-1" aria-label="候选显示范围">
          <button type="button" aria-pressed={candidateScope === 'range'} className={`${btn} ${candidateScope === 'range' ? 'border-[var(--accent)] text-[var(--accent)]' : ''}`} onClick={() => setCandidateScope('range')}>当前段</button>
          <button type="button" aria-pressed={candidateScope === 'product'} className={`${btn} ${candidateScope === 'product' ? 'border-[var(--accent)] text-[var(--accent)]' : ''}`} onClick={() => setCandidateScope('product')}>该商品全部讲解</button>
        </div>
        {ranges.filter(range => range.kind === 'historical-analysis' || (range.kind === 'confirmed-inspection' && analysis.intervals.some(interval => interval.joinedScopeIds?.includes(range.id)))).map(range => (
          <div key={range.id} className="mb-2 flex gap-1 transition duration-150">
            <button type="button" className={`${btn} min-w-0 flex-1 text-left`} aria-pressed={selected.intervalId === range.id} onClick={() => selectRange(range)}>
              {range.kind === 'historical-analysis' ? '历史话术' : '原分析范围'} · {sourceTime(range.startMs)} – {sourceTime(range.endMs)}
            </button>
            {onCompose && (
              <button type="button" className={btn} onClick={() => {
                const saved = savedStructureRange(analysis, range);
                onCompose({ sourceId: saved.sourceId, productId: saved.productId, intervalId: saved.id, startMs: saved.startMs, endMs: saved.endMs }, false);
              }}>查看旧结构</button>
            )}
          </div>
        ))}
        <div className="mb-2 flex flex-wrap gap-1">
          {['全部', ...tags].map((t) => {
            const count = tagCounts[t] ?? 0;
            return (
              <button
                type="button"
                key={t}
                aria-pressed={activeTag === t}
                className={`${btn} ${activeTag === t ? 'ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--surface)]' : 'text-[var(--text-muted)]'}`}
                style={t === '全部' || activeTag !== t ? undefined : { backgroundColor: structureColor(t).bg, color: structureColor(t).text, borderColor: structureColor(t).border }}
                onClick={() => onTagChange(t)}
              >
                {t} {count}
              </button>
            );
          })}
        </div>
        {isDemo ? <p className="mb-2 rounded border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-2 py-1.5 text-[10.5px] leading-relaxed text-[var(--text-muted)]">演示数据：原话、标签和区间均为合成示例，不是实际视频分析。</p> : null}
        {!candidates.length ? (
          <>
            {recoveryNotice && <p role="status" data-recovery-notice={recoveryNotice.code} className="mb-2 rounded border border-[var(--border)] bg-[var(--bg-hover)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text)]">{recoveryNotice.message}</p>}
            <p className="text-[var(--text-muted)]">{candidateScope === 'range' ? '当前段暂无候选片段。' : '当前商品暂无候选片段。'}</p>
          </>
        ) : !filtered.length ? (
          <p className="text-[var(--text-muted)]">此标签暂无候选片段。</p>
        ) : (
          <VirtualList
            key={`${selected.sourceId}:${selected.intervalId}:${candidateScope}:${tag}`}
            items={filtered}
            itemKey={c => c.id}
            estimateHeight={() => 140}
            label="结构候选列表"
            maxHeight={380}
            gap={6}
            pinnedKey={draggedCandidate}
            renderItem={c => (
              <article
                data-candidate-card={c.id}
                draggable={canDragCandidate(c.id)}
                title={canDragCandidate(c.id) ? '按住片段拖到下方成片时间线；点击原话可定位播放' : '点击原话可定位播放'}
                onDragStart={(event) => { setDraggedCandidate(c.id); onDragCandidate(c.id, event); }}
                onDragEnd={() => { setDraggedCandidate(undefined); onDragCandidateEnd(); }}
                className="rounded border border-[var(--border)] bg-[var(--surface)] p-2"
              >
                <button type="button" className="block w-full text-left transition hover:text-[var(--accent)]" onClick={() => onLocate(c.sourceId, c.startMs, c.id)}>
                  <span className="block leading-relaxed">{c.text || '候选片段'}</span>
                  <span className="mt-1 block truncate text-[10.5px] text-[var(--text-muted)]" title={nameOfSource(c.sourceId)}>
                    {nameOfSource(c.sourceId)} · {sourceTime(c.startMs)} – {sourceTime(c.endMs)}
                  </span>
                </button>
                {candidateUnavailable(c) && <p className="mt-1 text-[10px] text-[var(--warn)]">当前商品话术状态待核对，点商品卡「版本」或「分析」确认</p>}
                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {displayStructureTags(c.tags).map((item) => (
                      <span key={item} className="rounded border px-1.5 py-0.5 text-[10px]" style={{ backgroundColor: structureColor(item).bg, color: structureColor(item).text, borderColor: structureColor(item).border }}>
                        {item}
                      </span>
                    ))}
                  </div>
                  <button type="button" className={`${btn} h-6 shrink-0 whitespace-nowrap`} disabled={candidateUnavailable(c)} onClick={() => onAddCandidate(c.id)}>
                    加入成片
                  </button>
                </div>
              </article>
            )}
          />
        )}
      </section>
    )}

    {!onReturnToProject && discoveryModalOpen && (
      <PanelDialog title="拆品与素材状态" subtitle={source?.assetPath.split(/[\\/]/).at(-1)} onClose={() => setDiscoveryModalOpen(false)} maxWidth={560}>
        <ProductDiscovery
          embedded
          externalStatus={preparation}
          wholeVideoAction={wholeVideoAction}
          primaryAction
          projectId={projectId}
          files={files}
          currentSourcePath={currentSourcePath}
          analysis={analysis}
          dailyEntry={dailyEntry}
          onApplied={async () => { await onAnalysisComplete(); onRefreshAll(); }}
          onLocate={onLocate}
        />
      </PanelDialog>
    )}

    {seamModalOpen && workflowSourceId && (
      <PanelDialog title="字幕接缝核对" subtitle={source?.assetPath.split(/[\\/]/).at(-1)} onClose={() => setSeamModalOpen(false)} maxWidth={580}>
        <TranscriptSeamReview
          projectId={projectId}
          sourceId={workflowSourceId}
          refreshKey={`${state?.transcription.status ?? ''}:${seamReviewRequest}`}
          openRequest={seamReviewRequest}
          onLocate={onLocate}
          onSaved={async () => { await onAnalysisComplete(); onRefreshAll(); setSeamModalOpen(false); }}
        />
      </PanelDialog>
    )}

    {transcriptModalSourceId && (
      <PanelDialog title="查看转写文本" subtitle={analysis.sources.find(s => s.id === transcriptModalSourceId)?.assetPath.split(/[\\/]/).at(-1)} onClose={() => setTranscriptModalSourceId(null)} maxWidth={600}>
        {modalLoadingSegments && !modalSegments.length ? (
          <p className="text-[var(--text-muted)]">正在加载转写文本…</p>
        ) : modalSegmentsError ? (
          <p role="alert" className="text-red-500">{modalSegmentsError}</p>
        ) : !modalSegments.length ? (
          <p className="text-[var(--text-muted)]">当前暂无转写分段文字。</p>
        ) : (
          <div className="space-y-1">
            <p className="mb-2 text-[11px] text-[var(--text-muted)]">点击任意分句可跳到对应时间位置播放。</p>
            {modalSegments.map((s, i) => (
              <button
                type="button"
                key={`${s.startMs}-${i}`}
                className="block w-full rounded border-t border-[var(--border)] px-2 py-1.5 text-left transition hover:bg-[var(--bg-hover)]"
                onClick={() => { onLocate(transcriptModalSourceId, s.startMs); }}
              >
                <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">{sourceTime(s.startMs)} – {sourceTime(s.endMs)}</span>
                <span className="mt-0.5 block text-[12px] leading-relaxed">{s.text}</span>
              </button>
            ))}
          </div>
        )}
      </PanelDialog>
    )}

    {versionModalProductId && modalSourceId && (
      <PanelDialog title={`版本对比与切换 · ${modalProduct?.name ?? '商品'}`} onClose={() => setVersionModalProductId(null)} maxWidth={560}>
        <div className="space-y-4">
          <ProductSharedVersions
            embedded
            projectId={projectId}
            sourceId={modalSourceId}
            focusIntervalId={modalProductRanges[0]?.id}
            refreshKey={sharedVersions ? sharedVersions.groups.map(g => `${g.familyKey}:${g.versions.length}`).join(',') : 'none'}
            onChanged={async () => { await onAnalysisComplete(); onRefreshAll(); }}
          />
          {modalSource && (
            <div className="border-t border-[var(--border)] pt-3">
              <ExistingAnalysisSharing
                embedded
                initialMode="history"
                focusProductId={versionModalProductId}
                projectId={projectId}
                sourceId={modalSource.id}
                sourcePath={modalSource.assetPath}
                durationMs={modalSource.durationMs}
                onLocate={onLocate}
                onChanged={async () => { await onAnalysisComplete(); onRefreshAll(); }}
              />
            </div>
          )}
        </div>
      </PanelDialog>
    )}

    {sharingModal && modalSource && (
      <PanelDialog
        title={sharingModal.mode === 'publish' ? `发布到共享盘 · ${modalProduct?.name ?? ''}` : '关联共享原片'}
        subtitle={modalSource.assetPath.split(/[\\/]/).at(-1)}
        onClose={() => setSharingModal(null)}
        maxWidth={540}
      >
        <ExistingAnalysisSharing
          embedded
          initialMode={sharingModal.mode}
          focusProductId={sharingModal.productId}
          projectId={projectId}
          sourceId={modalSource.id}
          sourcePath={modalSource.assetPath}
          durationMs={modalSource.durationMs}
          onLocate={onLocate}
          onChanged={async () => { await onAnalysisComplete(); onRefreshAll(); }}
        />
      </PanelDialog>
    )}
  </div>;
}
