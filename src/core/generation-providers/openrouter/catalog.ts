import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getConfig, saveConfigs } from '@/modules/config/service';
import { openRouterFavorites } from '@/config/openrouter-defaults';
import { cached, defaultPolicy, type CachePolicy } from './catalog-cache';
import { describeModel, imageEndpoints, modelId, modelList, type MediaKind } from './capabilities';
import { getOpenRouterJson } from './client';

export const policySchema = z.object({
  autoRefresh: z.boolean(),
  ttlHours: z.number().int().min(1).max(168),
}).strict();

export async function getCatalogPolicy(): Promise<CachePolicy> {
  const [auto, ttl] = await Promise.all([
    getConfig('OPENROUTER_CATALOG_AUTO_REFRESH'), getConfig('OPENROUTER_CATALOG_TTL_HOURS'),
  ]);
  const hours = policySchema.shape.ttlHours.safeParse(Number(ttl));
  return { autoRefresh: auto !== 'false', ttlHours: hours.success ? hours.data : defaultPolicy.ttlHours };
}

export async function setCatalogPolicy(policy: CachePolicy) {
  const validated = policySchema.parse(policy);
  await saveConfigs({
    OPENROUTER_CATALOG_AUTO_REFRESH: String(validated.autoRefresh),
    OPENROUTER_CATALOG_TTL_HOURS: String(validated.ttlHours),
  });
}

const snapshotSchema = modelList.safeExtend({
  missing: z.record(modelId, z.number().int().positive()),
});

async function getMedia(kind: MediaKind, policy: CachePolicy, force: boolean) {
  const result = await cached(kind, snapshotSchema, policy, force, async previous => {
    const { data } = await getOpenRouterJson(`/${kind}s/models`, modelList);
    if (!data.every(row => row.output_modalities.some(output => output.type === kind))) {
      throw new Error('Unexpected output modality');
    }
    const ids = new Set(data.map(m => m.id));
    const missing: Record<string, number> = {};
    for (const old of previous?.data ?? []) {
      if (!ids.has(old.id)) {
        missing[old.id] = previous?.missing[old.id] ?? Date.now();
        data.push(old);
      }
    }
    return { data, missing };
  });
  const { snapshot, failed, expired } = result;
  const rows = snapshot?.data;
  return {
    kind, failed, expired, updatedAt: snapshot?.updatedAt ?? null,
    models: rows?.data.map(row => describeModel(row, kind, rows.missing[row.id])) ?? [],
  };
}

export async function discoverOpenRouterModels(policy: CachePolicy, force = false) {
  const groups = await Promise.all([getMedia('image', policy, force), getMedia('video', policy, force)]);
  const models = groups.flatMap(g => g.models).sort((a, b) =>
    Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name));
  const missingFavorites = openRouterFavorites.filter(id =>
    !models.some(m => m.upstreamModelId === id));
  return {
    policy, models, missingFavorites,
    sources: groups.map(({ kind, failed, expired, updatedAt }) => ({ kind, failed, expired, updatedAt })),
  };
}

export async function getImagePrices(id: string, policy: CachePolicy, force = false) {
  modelId.parse(id);
  const images = await getMedia('image', { ...policy, autoRefresh: false }, false);
  const model = images.models.find(m => m.upstreamModelId === id);
  if (!model) throw new Error('Unknown model');
  const schema = imageEndpoints.refine(result => result.id === id);
  const key = 'image-' + createHash('sha256').update(id).digest('hex');
  const active = !model.missingSince;
  return cached(key, schema, { ...policy, autoRefresh: active && policy.autoRefresh },
    active && force, () => getOpenRouterJson(`/images/models/${id}/endpoints`, schema));
}

export type Catalog = Awaited<ReturnType<typeof discoverOpenRouterModels>>;
export type ImagePrices = Awaited<ReturnType<typeof getImagePrices>>;
