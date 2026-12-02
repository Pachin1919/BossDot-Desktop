import type { AppConfig, JobAnalysis, PendingItem } from './types';
import { platformEnabled, sortedEnabledPlatforms, type JobPlatform } from './platforms';

let claimed = false;
export function claimBatchScreen(): boolean {
  if (claimed) return false;
  claimed = true;
  return true;
}
export function releaseBatchScreen(): void { claimed = false; }

export interface BatchScreenProgress {
  total: number;
  completed: number;
  screened: number;
  drafted: number;
  local: number;
  templates: number;
  detailsNeeded: number;
  skipped: number;
  failed: number;
}

export function needsBatchScreening(item: PendingItem): boolean {
  if (!['pending', 'approved'].includes(item.status) || item.hrRejectedAt || item.riskBlocked) return false;
  if (!item.analysis) return true;
  if (item.analysis.decision !== 'recommend' && item.analysis.decision !== 'cautious') return false;
  return !item.analysis.hardBlocks?.length && !String(item.deliveryGreeting || item.analysis.greeting || '').trim();
}

// Default to enabled channels and their configured order. Explicit IDs opt in
// to specific saved jobs, including a job from a currently disabled channel.
export function selectBatchCandidates(items: PendingItem[], config: Pick<AppConfig, 'platforms'>, requested?: Set<string> | null): PendingItem[] {
  const order = sortedEnabledPlatforms(config);
  const platform = (item: PendingItem) => (item.job?.platform || 'boss') as JobPlatform;
  const rank = (item: PendingItem) => {
    const index = order.indexOf(platform(item));
    return index < 0 ? order.length : index;
  };
  return items.filter((item) => needsBatchScreening(item)
    && (requested ? requested.has(item.id) : platformEnabled(config, platform(item))))
    .sort((a, b) => rank(a) - rank(b));
}

// Process saved jobs without approving or sending. Re-read after every await so edits,
// deletions, status changes and existing greetings cannot be overwritten.
export async function batchScreenJobs(options: {
  ids: string[];
  concurrency: number;
  getItem: (id: string) => PendingItem | undefined;
  update: (id: string, patch: Partial<PendingItem>) => void;
  screen: (item: PendingItem) => Promise<JobAnalysis>;
  draft: (item: PendingItem, analysis: JobAnalysis) => Promise<{ text: string; template: boolean }>;
  cancelled?: () => boolean;
  onProgress?: (progress: BatchScreenProgress) => void;
}): Promise<BatchScreenProgress> {
  const ids = [...new Set(options.ids)];
  const progress: BatchScreenProgress = { total: ids.length, completed: 0, screened: 0, drafted: 0, local: 0, templates: 0, detailsNeeded: 0, skipped: 0, failed: 0 };
  let next = 0;
  const emit = () => options.onProgress?.({ ...progress });
  const worker = async () => {
    while (next < ids.length && !options.cancelled?.()) {
      const id = ids[next++];
      try {
        const original = options.getItem(id);
        if (!original || !needsBatchScreening(original)) { progress.skipped++; continue; }
        if (!String(original.job.description || '').trim()) { progress.detailsNeeded++; continue; }
        let current = original;
        let analysis = current.analysis;
        if (!analysis) {
          let result = await options.screen(current);
          if (/以下为筛选摘要|完整\s*(?:JD|要求|职责).{0,15}为准|完整\s*JD\s*以/i.test(current.job.description || '')) {
            result = { ...result, risks: [...new Set([...(result.risks || []), '当前岗位资料为摘要，完整职责和要求仍需核对。'])] };
          }
          const latest = options.getItem(id);
          if (options.cancelled?.() || !latest || latest.job !== current.job || latest.status !== current.status || latest.analysis || !needsBatchScreening(latest)) {
            progress.skipped++;
            continue;
          }
          options.update(id, { analysis: result });
          progress.screened++;
          if (result.scoreSource === 'local') progress.local++;
          current = options.getItem(id) as PendingItem;
          analysis = current?.analysis;
        }
        if (!current || !analysis || options.cancelled?.() || !needsBatchScreening(current)) continue;
        const draft = await options.draft(current, analysis);
        const latest = options.getItem(id);
        if (options.cancelled?.() || !latest || latest.job !== current.job || latest.status !== current.status || latest.analysis !== analysis || !needsBatchScreening(latest)) {
          progress.skipped++;
          continue;
        }
        if (!draft.text.trim()) { progress.failed++; continue; }
        options.update(id, { deliveryGreeting: draft.text.trim() });
        progress.drafted++;
        if (draft.template) progress.templates++;
      } catch {
        progress.failed++;
      } finally {
        progress.completed++;
        emit();
      }
    }
  };
  emit();
  const concurrency = Math.max(1, Math.min(8, Math.floor(Number(options.concurrency) || 1)));
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, () => worker()));
  return progress;
}
