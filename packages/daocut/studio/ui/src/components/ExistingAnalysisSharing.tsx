import { displayStructureTags } from '@/lib/product-structure-tags';
import React from 'react';
import { api, type SharedMediaLibrary } from '@/api';
import { readProductAnalysis, sourceTime, type Product } from '@/lib/product-analysis';
import type { ExistingResult, ExistingPublicationPlan, SharedHistoricalResult, SharedHistoricalPreview } from '@/lib/existing-analysis-types';

const button = 'rounded border border-[var(--border)] px-2 py-1 text-[11px] transition duration-150 hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-40';
const names = { transcription: '转写原始结果', discovery: '商品识别原始结果', analysis: '话术原始结果' };
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const rangeOf = (result: { scope?: { startMs: number; endMs: number } }) => result.scope ? `${sourceTime(result.scope.startMs)} – ${sourceTime(result.scope.endMs)}` : '整场';

/** Publishing saved artifacts is deliberately separate from the paid workflow API. */
export function ExistingAnalysisSharing({ projectId, sourceId, sourcePath, durationMs, refreshKey = 0, onChanged, onLocate, embedded = false, initialMode = 'all', focusProductId }: {
  projectId: string; sourceId: string; sourcePath: string; durationMs: number | null; refreshKey?: string | number; onChanged: () => Promise<void>;
  onLocate: (sourceId: string, ms: number, candidateId?: string, play?: boolean) => void;
  embedded?: boolean; initialMode?: 'all' | 'publish' | 'history' | 'bind'; focusProductId?: string;
}) {
  const [open, setOpen] = React.useState(embedded);
  const [results, setResults] = React.useState<ExistingResult[]>([]);
  const [history, setHistory] = React.useState<SharedHistoricalResult[] | null>(null);
  const [products, setProducts] = React.useState<Product[]>([]);
  const [warnings, setWarnings] = React.useState<string[]>([]);
  const [plan, setPlan] = React.useState<ExistingPublicationPlan | null>(null);
  const [retry, setRetry] = React.useState<ExistingPublicationPlan | null>(null);
  const [preview, setPreview] = React.useState<SharedHistoricalPreview | null>(null);
  const [productId, setProductId] = React.useState('');
  const [productName, setProductName] = React.useState('');
  const [assetPath, setAssetPath] = React.useState('');
  const [libraries, setLibraries] = React.useState<SharedMediaLibrary[]>([]);
  const [libraryId, setLibraryId] = React.useState('');
  const [videoPath, setVideoPath] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [message, setMessage] = React.useState('');
  const submitting = React.useRef(false);
  const active = React.useRef(true);
  const scope = JSON.stringify([projectId, sourceId, sourcePath, durationMs]);
  const currentScope = React.useRef(scope); currentScope.current = scope;
  const loadSerial = React.useRef(0);
  const isCurrent = () => active.current && currentScope.current === scope;
  React.useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  React.useEffect(() => {
    loadSerial.current++;
    submitting.current = false;
    setBusy(false); setResults([]); setHistory(null); setProducts([]); setWarnings([]);
    setPlan(null); setRetry(null); setPreview(null); setProductId(''); setProductName('');
    setLibraryId(''); setVideoPath(''); setError(''); setMessage('');
  }, [scope]);
  const perform = async (work: () => Promise<void>) => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true); setError(''); setMessage('');
    try { await work(); }
    catch (reason) { if (isCurrent()) setError(messageOf(reason)); }
    finally { if (isCurrent()) { submitting.current = false; setBusy(false); } }
  };
  const loadHistory = async () => {
    if (durationMs == null || durationMs <= 0) { if (isCurrent()) setHistory(null); return; }
    const serial = ++loadSerial.current;
    const next = await api.sharedAnalysisHistory(projectId, sourceId);
    if (!isCurrent() || serial !== loadSerial.current) return;
    setHistory(next.results); setWarnings(next.warnings ?? []);
  };
  const load = async (withHistory = false) => {
    const serial = ++loadSerial.current;
    const [saved, current, prefs] = await Promise.all([api.existingAnalysisResults(projectId, sourceId), readProductAnalysis(projectId), api.prefs()]);
    if (!isCurrent() || serial !== loadSerial.current) return;
    setResults(saved.results); setWarnings(saved.warnings ?? []);
    setProducts(current.analysis.products.filter(product => product.sourceIds.includes(sourceId)));
    setAssetPath(current.analysis.sources.find(source => source.id === sourceId)?.assetPath ?? '');
    setLibraries(prefs.sharedMediaLibraries);
    if (withHistory && prefs.sharedAnalysis.enabled) await loadHistory();
  };
  React.useEffect(() => {
    if (focusProductId) setProductId(focusProductId);
  }, [focusProductId]);
  React.useEffect(() => {
    let cancelled = false;
    if (open || embedded) void load(true).catch(reason => { if (!cancelled && isCurrent()) setError(messageOf(reason)); });
    return () => { cancelled = true; loadSerial.current++; };
  }, [open, embedded, scope, refreshKey]);
  const publish = (frozen: ExistingPublicationPlan) => perform(async () => {
    setPlan(null); setRetry(frozen);
    await api.publishExistingAnalysis(projectId, frozen);
    if (isCurrent()) { setRetry(null); setMessage('已有结果已共享，未发送模型请求'); }
  });
  const inspect = (result: SharedHistoricalResult) => perform(async () => {
    const next = await api.previewSharedHistory(projectId, { sourceId, taskKey: result.taskKey, resultSha: result.resultSha });
    if (isCurrent()) { setPreview(next); setProductId(''); setProductName(''); }
  });
  const adopt = () => perform(async () => {
    if (!preview || !preview.canImport || (preview.action === 'analysis' && (!productId || (productId === '__new' && !productName.trim())))) return;
    const result = await api.importSharedHistory(projectId, { sourceId, taskKey: preview.taskKey, resultSha: preview.resultSha, confirmed: true,
      ...(preview.action !== 'analysis' ? {} : productId === '__new' ? { productName: productName.trim() } : { productId }) });
    if (!isCurrent()) return;
    await onChanged();
    if (isCurrent()) {
      setMessage(result.needsReview ? result.reason || '结果已保存，请核对后采用；个人修改保留' : preview.action === 'analysis' ? '历史结果已导入，商品讲解边界和成片未改变' : '已有结果已导入，个人修改与成片保留');
      setPreview(null);
    }
  });
  const showResume = !embedded || initialMode === 'all';
  const showBind = !embedded || initialMode === 'bind' || initialMode === 'all';
  const showPublish = !embedded || initialMode === 'publish' || initialMode === 'all';
  const showHistory = !embedded || initialMode === 'history' || initialMode === 'all';
  const content = <div className="space-y-2 text-[11.5px]">
    {showBind && <details open={embedded && initialMode === 'bind'} className="space-y-2 rounded border border-[var(--border)] p-2">
      <summary className="cursor-pointer transition-colors hover:text-[var(--accent)]">关联已有本机视频与共享原片</summary>
      <p className="break-all text-[var(--text-muted)]">本机视频：{assetPath}</p><p className="text-[var(--text-muted)]">选择同一份共享原片。将完整比对两份内容，只保存关联，不搬动视频。</p>
      <label className="block">原片所在素材库<select className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface)] p-1.5" value={libraryId} disabled={busy} onChange={event => setLibraryId(event.target.value)}><option value="">请选择素材库</option>{libraries.map(library => <option key={library.id} value={library.id}>{library.name}</option>)}</select></label>
      <label className="block">共享原片路径<input className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface)] p-1.5" value={videoPath} disabled={busy} placeholder="素材库内相对路径或完整路径" onChange={event => setVideoPath(event.target.value)} /></label>
      {!libraries.length && <p className="text-[var(--text-muted)]">请先通过顶部「+ 添加视频」或在「设置 → 通用」中配置共享位置。</p>}
      <button className={button} disabled={busy || !assetPath || !libraryId || !videoPath.trim()} onClick={() => void perform(async () => { await api.bindSharedMediaCopy(projectId, { assetPath, libraryId, videoPath: videoPath.trim(), confirmed: true }); if (isCurrent()) { setPlan(null); setRetry(null); setMessage('原片内容一致，关联已保存在本机'); await loadHistory(); } })}>核对内容并关联</button>
    </details>}
    {!embedded && <div className="flex flex-wrap gap-1"><button className={button} disabled={busy} onClick={() => void perform(() => load(true))}>重新读取已有结果</button><button className={button} disabled={busy || durationMs == null || durationMs <= 0} onClick={() => void perform(loadHistory)}>查看同事已有结果</button></div>}
    {embedded && <div className="flex flex-wrap gap-1">{showPublish && <button className={button} disabled={busy} onClick={() => void perform(() => load(false))}>刷新可发布结果</button>}{showHistory && <button className={button} disabled={busy || durationMs == null || durationMs <= 0} onClick={() => void perform(loadHistory)}>刷新同事历史版本</button>}</div>}
    {(durationMs == null || durationMs <= 0) && <p role="status" className="text-[var(--text-muted)]">视频信息尚未准备好，完成后会自动读取已有共享结果。</p>}
    {busy && <p role="status" className="text-[var(--text-muted)]">正在读取或保存已有结果…</p>}
    {warnings.map((text, i) => <p key={i} className="text-[var(--warn)]">{text}</p>)}
    {showPublish && !busy && !results.length && <p className="text-[var(--text-muted)]">当前没有可发布的完整原始结果。</p>}
    {showPublish && results.map((result, i) => <div key={`${result.action}:${result.runId}:${i}`} className="space-y-1 border-t border-[var(--border)] pt-2">
      <p>{names[result.action]} · {rangeOf(result)}{result.count === undefined ? '' : ` · ${result.count} 条`}</p>
      {result.reason && <p className="text-[var(--warn)]">{result.reason}</p>}
      <button type="button" className={button} disabled={busy || !result.canPublish} onClick={() => void perform(async () => { const next = await api.existingPublicationPlan(projectId, { sourceId, action: result.action, runId: result.runId, intervalId: result.intervalId }); if (isCurrent()) { setPlan(next); setRetry(null); } })}>查看发布清单</button>
    </div>)}
    {showPublish && plan && <div role="dialog" aria-label="确认发布已有结果" className="space-y-2 rounded border border-[var(--accent)] p-2 animate-in fade-in duration-150">
      <p className="font-medium">{names[plan.action]} · {rangeOf(plan)}{plan.count === undefined ? '' : ` · ${plan.count} 条`}</p>
      <p>新增转写和模型请求：0 次</p>
      <details className="text-[10.5px] text-[var(--text-muted)]">
        <summary className="cursor-pointer transition hover:text-[var(--text)]">详情（共享目录与原片摘要）</summary>
        <p className="mt-1 break-all">共享目录：{plan.target.root}</p>
        <p className="mt-0.5 break-all">原片标识 {plan.source.sha256.slice(0, 16)} · {plan.provenance.model || '模型来源未确认'}</p>
      </details>
      {plan.action === 'transcription' && <p>共享原始分段文字和时间，可能含接缝重复。本机字幕修正不共享，导入后可在软件内核对接缝。</p>}
      {plan.provenance.warning && <p className="text-[var(--warn)]">{plan.provenance.warning}</p>}
      {(plan.warnings ?? []).map((text, i) => <p key={i} className="text-[var(--warn)]">{text}</p>)}
      {plan.reason && <p>{plan.reason}</p>}
      <div className="flex gap-1"><button className={button} disabled={busy || !plan.canPublish} onClick={() => void publish(plan)}>确认发布</button><button className={button} disabled={busy} onClick={() => setPlan(null)}>暂不发布</button></div>
    </div>}
    {showPublish && retry && !busy && <button className={button} onClick={() => void publish(retry)}>仅重试保存此结果</button>}
    {showHistory && history && <div className="space-y-2 border-t border-[var(--border)] pt-2"><p className="font-medium">同事已保存的历史版本</p>{!history.length && <p className="text-[var(--text-muted)]">尚无可读取的共享结果。</p>}{history.map(result => <div key={`${result.taskKey}:${result.resultSha}`} className="flex items-center justify-between gap-2 rounded border border-[var(--border)] p-2"><div><p>{names[result.action]} · {rangeOf(result)}{result.count === undefined ? '' : ` · ${result.count} 条`}</p></div><button className={button} disabled={busy} onClick={() => void inspect(result)}>对比 / 预览</button></div>)}</div>}
    {showHistory && preview && <section aria-label="历史结果预览" className="space-y-2 rounded border border-[var(--accent)]/40 p-2 animate-in fade-in duration-150">
      <p className="font-medium">{names[preview.action]} · {rangeOf(preview)}</p>
      {preview.action === 'transcription' && <p className="text-[var(--text-muted)]">这是原始分段转写，不包含对方的本机字幕修正。</p>}
      <p className="text-[var(--text-muted)]">按当时分析范围保留完整结果。导入话术只新增历史分析范围，不改变商品讲解边界。</p>
      <details className="text-[10.5px] text-[var(--text-muted)]">
        <summary className="cursor-pointer transition hover:text-[var(--text)]">详情（版本摘要与备注）</summary>
        <p className="mt-1 break-all">版本摘要 {preview.resultSha.slice(0, 12)} · 任务 {preview.taskKey.slice(0, 12)}</p>
        {preview.provenance?.warning && <p className="mt-0.5 text-[var(--warn)]">{preview.provenance.warning}</p>}
      </details>
      {(preview.warnings ?? []).map((text, i) => <p key={i} className="text-[var(--warn)]">{text}</p>)}
      {preview.reason && <p>{preview.reason}</p>}
      {preview.candidates && <div className="max-h-56 space-y-2 overflow-y-auto">{preview.candidates.map((candidate, i) => <button key={i} className="block w-full border-t border-[var(--border)] py-1 text-left transition hover:text-[var(--accent)] active:scale-[.99]" onClick={() => onLocate(sourceId, candidate.startMs)}><span className="block">{candidate.text}</span><span className="text-[var(--text-muted)]">{sourceTime(candidate.startMs)} – {sourceTime(candidate.endMs)} · {displayStructureTags(candidate.tags).join('、')}</span></button>)}</div>}
      {preview.proposal && <p>商品：{preview.proposal.products.map(product => product.name).join('、')} · {preview.proposal.intervals.length} 个范围。导入后仍需在「拆品」菜单核对并采用。</p>}
      {preview.action === 'analysis' && <><label className="block">关联本机商品<select aria-label="关联本机商品" className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface)] p-1.5" value={productId} disabled={busy} onChange={event => setProductId(event.target.value)}><option value="">请选择，不自动归属</option>{products.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}<option value="__new">新建本机商品…</option></select></label>{productId === '__new' && <label className="block">本机商品名称<input className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--surface)] p-1.5" value={productName} disabled={busy} onChange={event => setProductName(event.target.value)} /></label>}</>}
      <button type="button" className={button} disabled={busy || !preview.canImport || (preview.action === 'analysis' && (!productId || (productId === '__new' && !productName.trim())))} onClick={() => void adopt()}>{preview.action === 'analysis' ? '导入为历史分析范围' : '导入已有结果'}</button>
    </section>}
    {message && <p role="status">{message}</p>}{error && <p role="alert" className="text-red-400">{error}</p>}
  </div>;
  return <section aria-label="已有分析结果共享" className="space-y-2 text-[11px] transition-all duration-150">
    {showResume && <button type="button" className={button} disabled={busy || durationMs == null || durationMs <= 0} onClick={() => void perform(async () => {
      const report = await api.resumeSharedAnalyses(projectId, sourceId);
      if (!isCurrent()) return;
      setWarnings(report.warnings); setMessage(`补齐 ${report.imported.analysis} 条话术，已读记录 ${report.skippedRecords} 份，未读成功 ${report.failedRecords} 份；未重新分析`);
      await onChanged();
    })}>补齐共享分析（不重新分析）</button>}
    {!open && message && <p role="status">{message}</p>}
    {!open && error && <p role="alert">{error}</p>}
    {!open && warnings.map((warning, index) => <p key={index} className="text-[var(--warn)]">{warning}</p>)}
    {embedded ? content : <>
      <button type="button" className={button} disabled={busy} aria-expanded={open} onClick={() => setOpen(value => !value)}>发布已有分析结果</button>
      <div className={`grid transition-[grid-template-rows,opacity] duration-150 ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`} inert={!open}>
        <div className="min-h-0 overflow-hidden"><div className="rounded border border-[var(--border)] p-2">{content}</div></div>
      </div>
    </>}
  </section>;
}
