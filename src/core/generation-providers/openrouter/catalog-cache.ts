import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { getBeatDesignDataRoot } from '@/config/data-root';

export type CachePolicy = { autoRefresh: boolean; ttlHours: number };
export const defaultPolicy: CachePolicy = { autoRefresh: true, ttlHours: 24 };

type Snapshot<T> = { updatedAt: number; data: T };
const pending = new Map<string, Promise<unknown>>();

async function read<T>(path: string, schema: z.ZodType<T>): Promise<Snapshot<T> | null> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    const time = z.number().int().positive().max(Date.now()).parse(raw.updatedAt);
    return { updatedAt: time, data: schema.parse(raw.data) };
  } catch {
    return null;
  }
}

async function persist(path: string, snapshot: unknown) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function cached<T>(key: string, schema: z.ZodType<T>, policy: CachePolicy,
  force: boolean, load: (previous: T | undefined) => Promise<T>) {
  const dir = join(getBeatDesignDataRoot(), 'cache', 'openrouter', 'v1');
  const path = join(dir, key + '.json');
  const previous = await read(path, schema);
  const expired = !previous || Date.now() - previous.updatedAt >= policy.ttlHours * 3600000;
  if (!force && (!expired || !policy.autoRefresh)) {
    return { snapshot: previous, expired, failed: false };
  }
  try {
    let task = pending.get(path) as Promise<Snapshot<T>> | undefined;
    if (!task) {
      task = (async () => {
        const data = schema.parse(await load(previous?.data));
        const snapshot = { updatedAt: Date.now(), data };
        await mkdir(dir, { recursive: true });
        await persist(path, snapshot);
        return snapshot;
      })().finally(() => pending.delete(path));
      pending.set(path, task);
    }
    return { snapshot: await task, expired: false, failed: false };
  } catch {
    // Never overwrite the last valid response on HTTP, validation or disk failures.
    return { snapshot: previous, expired, failed: true };
  }
}
