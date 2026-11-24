import React from 'react';
import { api, type LiveAnalysisState, type ProductWorkflowStatus } from '@/api';

export interface SourceWorkflowState {
  liveState: LiveAnalysisState | null;
  workflowStatus: ProductWorkflowStatus | null;
  error: string;
  refreshNow: () => void;
}

const isWorkflowActive = (next: LiveAnalysisState | null, prepared: ProductWorkflowStatus | null) =>
  Boolean(
    next?.transcription.status === 'running'
    || Object.values(next?.analyses ?? (next?.analysis ? { selected: next.analysis } : {})).some((a) => a?.status === 'running')
    || prepared?.busy
    || prepared?.shared?.mode === 'busy'
    || prepared?.transcription.status === 'running'
    || prepared?.discovery.status === 'running',
  );

/**
 * Shared per-source live-analysis & workflow status poller.
 * Lifted above product switching so toggling product cards does not reset
 * status or cause candidate lists to flicker, stops when idle, and pauses when hidden.
 */
export function useSourceWorkflow({
  projectId,
  sourceId,
  refreshKey = 0,
  onAnalysisComplete,
}: {
  projectId: string;
  sourceId: string;
  refreshKey?: string | number;
  onAnalysisComplete: () => Promise<void>;
}): SourceWorkflowState {
  const [liveStateEntry, setLiveStateEntry] = React.useState<{ sourceKey: string; data: LiveAnalysisState } | null>(null);
  const [workflowStatusEntry, setWorkflowStatusEntry] = React.useState<{ sourceKey: string; data: ProductWorkflowStatus } | null>(null);
  const [errorEntry, setErrorEntry] = React.useState<{ sourceKey: string; message: string } | null>(null);
  const [manualTick, setManualTick] = React.useState(0);

  const sourceKey = `${projectId}:${sourceId}`;
  const sourceKeyRef = React.useRef(sourceKey);
  sourceKeyRef.current = sourceKey;
  const previousSourceRef = React.useRef(sourceKey);
  const refreshedRuns = React.useRef(new Set<string>());
  const onCompleteRef = React.useRef(onAnalysisComplete);
  onCompleteRef.current = onAnalysisComplete;

  React.useEffect(() => {
    if (previousSourceRef.current === sourceKey) return;
    previousSourceRef.current = sourceKey;
    setLiveStateEntry(null);
    setWorkflowStatusEntry(null);
    setErrorEntry(null);
  }, [sourceKey]);

  const syncCompleted = React.useCallback(async (next: LiveAnalysisState, prepared: ProductWorkflowStatus) => {
    const runs = Object.values(next.analyses ?? { selected: next.analysis })
      .filter((a) => a?.status === 'complete' && a.currentRunId && !refreshedRuns.current.has(a.currentRunId))
      .map((a) => a.currentRunId!);
    if (runs.length) {
      runs.forEach((id) => refreshedRuns.current.add(id));
      try { await onCompleteRef.current(); }
      catch (err) { runs.forEach((id) => refreshedRuns.current.delete(id)); throw err; }
    }
    const splitKey = prepared.discovery.runId && `discovery:${prepared.discovery.runId}`;
    if (prepared.discoveryReady && splitKey && !refreshedRuns.current.has(splitKey)) {
      refreshedRuns.current.add(splitKey);
      try { await onCompleteRef.current(); }
      catch (err) { refreshedRuns.current.delete(splitKey); throw err; }
    }
  }, []);

  React.useEffect(() => {
    if (!sourceId) {
      setLiveStateEntry(null);
      setWorkflowStatusEntry(null);
      setErrorEntry(null);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pollSeq = 0;

    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      if (!cancelled && document.visibilityState !== 'hidden') timer = setTimeout(poll, ms);
    };

    const poll = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      const seq = ++pollSeq;
      try {
        const [next, prepared] = await Promise.all([
          api.liveAnalysis(projectId, sourceId, undefined, { segments: false }),
          api.productWorkflowStatus(projectId, sourceId),
        ]);
        if (cancelled || seq !== pollSeq || sourceKeyRef.current !== sourceKey) return;
        setLiveStateEntry({ sourceKey, data: next });
        setWorkflowStatusEntry({ sourceKey, data: prepared });
        setErrorEntry(null);
        await syncCompleted(next, prepared);
        if (cancelled || seq !== pollSeq) return;
        if (isWorkflowActive(next, prepared)) {
          schedule(prepared.shared?.mode === 'busy' && !prepared.busy && next.transcription.status !== 'running' ? 3000 : 1200);
        }
      } catch (e) {
        if (!cancelled && seq === pollSeq && sourceKeyRef.current === sourceKey) {
          setErrorEntry({ sourceKey, message: e instanceof Error ? e.message : String(e) });
        }
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') schedule(0);
      else {
        if (timer) clearTimeout(timer);
        pollSeq += 1;
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [projectId, sourceId, sourceKey, refreshKey, manualTick, syncCompleted]);

  const refreshNow = React.useCallback(() => setManualTick((n) => n + 1), []);

  return {
    liveState: liveStateEntry?.sourceKey === sourceKey ? liveStateEntry.data : null,
    workflowStatus: workflowStatusEntry?.sourceKey === sourceKey ? workflowStatusEntry.data : null,
    error: errorEntry?.sourceKey === sourceKey ? errorEntry.message : '',
    refreshNow,
  };
}
