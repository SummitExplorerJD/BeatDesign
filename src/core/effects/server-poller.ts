import { and, asc, inArray, isNotNull, lt, ne } from 'drizzle-orm';
import { generationHistory } from '@/config/db/schema';
import { syncGeneration } from '@/core/effects/generation-sync';
import { EFFECTS_POLL_INTERVAL_MS } from '@/core/effects/runtime-config';
import { getDb } from '@/core/workspace-lib/db-adapter';

const activePollers = new Set<string>();

export type DueGenerationStatusPassResult = {
  checked: number;
  succeeded: number;
  failed: number;
};

export async function runGenerationStatusPass({
  wmTaskId,
  effectId,
}: {
  wmTaskId: string;
  effectId: number;
}) {
  return syncGeneration({ wmTaskId, effectId });
}

export async function runDueGenerationStatusPasses({ limit = 25 } = {}) {
  const db = await getDb();
  const rows = await db
    .select({ id: generationHistory.id, effectId: generationHistory.effectId })
    .from(generationHistory)
    .where(inArray(generationHistory.status, ['pending', 'processing']))
    .orderBy(asc(generationHistory.createdAt))
    .limit(limit);
  const result: DueGenerationStatusPassResult = { checked: 0, succeeded: 0, failed: 0 };
  for (const row of rows) {
    const synced = await syncGeneration({ wmTaskId: row.id, effectId: row.effectId });
    result.checked += 1;
    if (synced.ok && synced.generation.status === 'succeeded') result.succeeded += 1;
    if (!synced.ok || (synced.ok && synced.generation.status === 'failed')) result.failed += 1;
  }
  return result;
}

export async function resumeVideoPolling() {
  const db = await getDb();
  const rows = await db.select({ id: generationHistory.id, effectId: generationHistory.effectId,
    input: generationHistory.input }).from(generationHistory).where(and(
    inArray(generationHistory.status, ['pending', 'processing']),
    isNotNull(generationHistory.providerTaskId), lt(generationHistory.effectId, 0),
    ne(generationHistory.lifecyclePhase, 'tracking_paused')
  ));
  for (const row of rows) {
    const identity = (row.input as { _provider?: { id?: string; type?: number } })?._provider;
    if (identity?.id === 'openrouter' && identity.type === 1) {
      startBackendPollingForGeneration({ wmTaskId: row.id, effectId: row.effectId, resume: true });
    }
  }
}

export function startBackendPollingForGeneration({
  wmTaskId,
  effectId,
  resume = false,
}: {
  wmTaskId: string;
  effectId: number;
  resume?: boolean;
}) {
  if (activePollers.has(wmTaskId)) return;
  activePollers.add(wmTaskId);
  const poll = async () => {
    try {
      const result = await syncGeneration({ wmTaskId, effectId });
      if (!result.ok || result.generation.lifecyclePhase === 'tracking_paused' ||
        result.generation.status === 'succeeded' || result.generation.status === 'failed') {
        activePollers.delete(wmTaskId);
        return;
      }
    } catch (cause) {
      if (effectId >= 0) console.error('generation poll error:', cause);
    }
    schedule(interval);
  };
  const interval = effectId < 0 ? 30_000 : EFFECTS_POLL_INTERVAL_MS;
  function schedule(ms: number) {
    const timer = setTimeout(poll, ms);
    if (effectId < 0) timer.unref?.();
  }
  schedule(resume ? 0 : interval);
}
