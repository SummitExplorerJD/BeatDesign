import { desc, eq } from 'drizzle-orm';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import { z } from 'zod';
import { config, generationHistory as history, project } from '@/config/db/schema';
import { getDb } from '@/core/workspace-lib/db-adapter';
import { amount, chargeReview, usd } from './pricing';

const name = 'openrouter.spending.v1';
const limit = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/).nullable();
const settings = z.strictObject({
  monthly: limit, maximum: limit, confirm: z.boolean(),
  projects: z.record(z.string().regex(/^[\w-]{1,128}$/), limit),
});
export const usageAction = z.union([
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({ action: z.literal('save'), settings, revision: z.number().int().nonnegative() }),
]);
type Settings = z.infer<typeof settings>;
type Reader = Pick<LibSQLDatabase, 'select'>;
const saved = z.strictObject({ settings, revision: z.number().int().nonnegative() });

async function readSettings(db: Reader): Promise<z.infer<typeof saved>> {
  const [row] = await db.select().from(config).where(eq(config.name, name));
  return row ? saved.parse(JSON.parse(row.value ?? '')) : {
    revision: 0, settings: { monthly: null, maximum: null, confirm: false, projects: {} },
  };
}

const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? v as Record<string, unknown> : {};
const label = (v: unknown) => typeof v === 'string' ? v.slice(0, 256) : '';
const money = (v: unknown) => {
  const value = amount(v);
  return value === null ? null : usd(value);
};

async function entries(db: Reader) {
  const rows = await db.select({
    id: history.id, projectId: history.projectId, created: history.createdAt, status: history.status,
    remote: history.providerTaskId, input: history.input, output: history.output, error: history.error,
  }).from(history).orderBy(desc(history.createdAt));
  return rows.map(row => {
    const input = object(row.input);
    const provider = object(input._provider);
    const output = object(row.output);
    const open = provider.id === 'openrouter';
    const usage = open ? object(output.usage) : {};
    const uncertain = output.submissionState === 'uncertain' ||
      (row.error === 'submission_uncertain' && usage.cost == null) ||
      (row.error === 'retrieval_failed' && output.remoteStatus !== 'completed');
    const reserved = row.status === 'pending' || row.status === 'processing' || uncertain;
    return {
      id: row.id, projectId: row.projectId, date: row.created.toISOString(), status: row.status,
      remote: row.remote, generationId: open ? label(output.generationId) : '',
      provider: label(provider.id) || 'beatapi', model: label(provider.modelId),
      endpoint: open ? label(input.endpoint) : '',
      operation: open ? label(input.operation) : label(provider.modelId).split(':')[0],
      estimated: open ? money(input.estimatedCostUsd) : null, actual: money(usage.cost),
      reserved, completed: row.status === 'succeeded' || output.remoteStatus === 'completed',
      usage: Object.fromEntries(['prompt_tokens', 'completion_tokens', 'total_tokens', 'video_tokens', 'is_byok']
        .filter(key => typeof usage[key] === 'number' || typeof usage[key] === 'boolean')
        .map(key => [key, String(usage[key])])),
    };
  });
}
type Entry = Awaited<ReturnType<typeof entries>>[number];

export function withinBudget(policy: Settings, projectId: string, estimate: unknown, now: Date,
  rows: Pick<Entry, 'provider' | 'reserved' | 'completed' | 'estimated' | 'actual' | 'date' | 'projectId'>[]) {
  const monthly = amount(policy.monthly);
  const local = amount(policy.projects[projectId]);
  const maximum = amount(policy.maximum);
  if (monthly === null && local === null && maximum === null) return true;
  const next = amount(estimate);
  if (next === null || (maximum !== null && next > maximum)) return false;
  let monthTotal = next;
  let localTotal = next;
  const month = now.toISOString().slice(0, 7);
  for (const row of rows) {
    if (row.provider !== 'openrouter') continue;
    const inMonth = monthly !== null && (row.reserved || row.date.startsWith(month));
    const inProject = local !== null && row.projectId === projectId;
    if (!inMonth && !inProject) continue;
    const actual = amount(row.actual);
    const quoted = amount(row.estimated);
    let charge = actual;
    if (row.reserved) {
      if (quoted === null) return false;
      charge = actual !== null && actual > quoted ? actual : quoted;
    } else if (charge === null) {
      if (!row.completed) continue;
      if (quoted === null) return false;
      charge = quoted;
    }
    if (inMonth) monthTotal += charge;
    if (inProject) localTotal += charge;
  }
  return (monthly === null || monthTotal <= monthly) && (local === null || localTotal <= local);
}

export async function reviewBudget(db: Reader, projectId: string, input: Record<string, unknown>, now = new Date()) {
  const { settings } = await readSettings(db);
  const rows = settings.monthly !== null || settings.projects[projectId] != null ? await entries(db) : [];
  return chargeReview(input, settings.confirm, !withinBudget(settings, projectId, input.estimatedCostUsd, now, rows));
}

export class BudgetError extends Error {}

export async function generationUsage(action: z.infer<typeof usageAction>) {
  const db: LibSQLDatabase = await getDb();
  if (action.action === 'save') {
    await db.transaction(async tx => {
      if ((await readSettings(tx)).revision !== action.revision) throw new BudgetError('stale');
      const value = JSON.stringify({ settings: action.settings, revision: action.revision + 1 });
      await tx.insert(config).values({ name, value }).onConflictDoUpdate({ target: config.name, set: { value } });
    });
  }
  return { ...await readSettings(db), rows: await entries(db),
    projects: await db.select({ id: project.id, name: project.name }).from(project) };
}

export type UsageReport = Awaited<ReturnType<typeof generationUsage>>;
