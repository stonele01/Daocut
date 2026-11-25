import { api, type SharedProjectOpen } from '@/api';

export type SharedResumeReport = SharedProjectOpen & { skippedRecords: number; failedRecords: number };

const inflight = new Map<string, Promise<SharedResumeReport>>();

export function hasInflightSharedResume(projectId: string, sourceId: string): boolean {
  return inflight.has(`${projectId}:${sourceId}`);
}

/**
 * Single-flight wrapper for `resumeSharedAnalyses` across ProductPanel and ExistingAnalysisSharing.
 * If another caller/tab already holds the server lock (409 "正在读取共享结果"), waits for progress to settle and retries cleanly.
 */
export function resumeSharedWithSingleFlight(projectId: string, sourceId: string): Promise<SharedResumeReport> {
  const key = `${projectId}:${sourceId}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const run = (async () => {
    const deadline = Date.now() + 60_000;
    while (true) {
      try {
        return await api.resumeSharedAnalyses(projectId, sourceId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('正在读取共享结果') || Date.now() >= deadline) throw error;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 500));
          const progress = await api.resumeSharedProgress(projectId, sourceId).catch(() => ({ active: false }));
          if (!progress.active) break;
        }
      }
    }
  })().finally(() => {
    if (inflight.get(key) === run) inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}
