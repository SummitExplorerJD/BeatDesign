import { desc, eq } from 'drizzle-orm';
import { imageOptionNames } from '@/core/generation-providers/openrouter/image-parameters';
import { amount, usd } from '@/core/generation-providers/openrouter/pricing';

import { generationHistory } from '@/config/db/schema';
import {
  getWorkspaceEffectRegistryEntry,
  getWorkspaceEffectRegistryEntryByEffectId,
} from '@/core/effects/effect-registry';
import { resolveOutputMedia } from '@/core/effects/output-media';
import {
  isVideoAnalysisEffectId,
  resolveVideoAnalysisText,
} from '@/core/effects/video-analysis';
import { getDb } from '@/core/workspace-lib/db-adapter';

import type { GenerationStatus } from './record-generation';

export type ProjectGenerationItem = {
  providerId?: string;
  operation?: string | null;
  assetIds?: string[];
  estimatedCostUsd?: string | null;
  actualCostUsd?: string | null;
  videoSettings?: { options: Record<string, string>; frames: string[]; referenceIds: string[] };
  videoTracking?: { paused: boolean; progress: number | null; retrying: boolean };
  imageSettings?: { endpoint: string; options: Record<string, string | number> };
  id: string;
  status: GenerationStatus;
  prompt: string | null;
  modelId: string | null;
  modelName: string | null;
  mediaType: 'image' | 'video' | 'analysis';
  resultUrl: string | null;
  resultText: string | null;
  paramsLabel: string | null;
  aspectRatio: string | null;
  outputQuality: string | null;
  mode: string | null;
  duration: string | null;
  referenceImages: string[];
  referenceVideos: string[];
  error: string | null;
  createdAt: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const readString = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const readUrlList = (...values: unknown[]) => {
  const urls: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      urls.push(value.trim());
      continue;
    }
    if (Array.isArray(value)) {
      urls.push(
        ...value.filter(
          (item): item is string => typeof item === 'string' && Boolean(item.trim())
        ).map((item) => item.trim())
      );
    }
  }
  return [...new Set(urls)];
};

const formatParamsLabel = (input: Record<string, unknown> | null) => {
  if (!input) return null;
  const mode =
    input.mode === 'fast'
      ? 'Fast'
      : input.mode === 'lite'
        ? 'Lite'
        : input.mode === 'quality'
          ? 'Quality'
          : null;
  const duration = readString(input.wmDuration);
  const aspectRatio = readString(input.aspect_ratio);
  const quality = readString(input.wmOutputQuality)?.toUpperCase() ?? null;
  const parts = [
    mode,
    duration,
    aspectRatio,
    quality,
  ].filter(
    (value): value is string => Boolean(value)
  );
  return parts.length > 0 ? parts.join(' · ') : null;
};

type ProjectGenerationRow = {
  lifecyclePhase?: string | null;
  id: string;
  status: string;
  submittedPrompt: string | null;
  effectId: number;
  input: unknown;
  output: unknown;
  error: string | null;
  createdAt: Date | string;
};

export const toProjectGenerationItem = (
  row: ProjectGenerationRow
): ProjectGenerationItem => {
  const input = asRecord(row.input);
  const providerIdentity = asRecord(input?._provider);
  const recordedModelId = readString(providerIdentity?.modelId);
  const entry = recordedModelId
    ? getWorkspaceEffectRegistryEntry(recordedModelId)
    : getWorkspaceEffectRegistryEntryByEffectId(row.effectId);
  const isAnalysis =
    recordedModelId === 'video-analysis' || isVideoAnalysisEffectId(row.effectId);
  const media = resolveOutputMedia(row.output);
  const progress = asRecord(row.output)?.progress;
  const assetIds = asRecord(row.output)?.assetIds;
  const actual = amount(asRecord(asRecord(row.output)?.usage)?.cost);
  const estimate = amount(input?.estimatedCostUsd);
  const analysisModelName =
    input?.analysis_depth === 'deep'
      ? 'Video Analysis Pro'
      : 'Video Analysis Standard';
  const createdAt =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : new Date(row.createdAt).toISOString();

  return {
    id: row.id,
    ...(providerIdentity?.id === 'openrouter' ? {
      providerId: 'openrouter',
      operation: readString(input?.operation),
      estimatedCostUsd: estimate === null ? null : usd(estimate),
      actualCostUsd: actual === null ? null : usd(actual),
      assetIds: Array.isArray(assetIds) ? assetIds.filter(id => typeof id === 'string') : [],
    } : {}),
    ...(providerIdentity?.id === 'openrouter' && providerIdentity.type === 1 ? {
      videoSettings: {
        options: Object.fromEntries(['duration', 'resolution', 'aspect_ratio', 'generate_audio', 'seed', 'creativity', 'upscale_factor']
          .filter(key => input?.[key] != null).map(key => [key, String(input?.[key])])),
        frames: readUrlList(input?.frames),
        referenceIds: Array.isArray(input?.referenceIds) ? input.referenceIds.filter(id => typeof id === 'string') : [],
      },
      videoTracking: { paused: row.lifecyclePhase === 'tracking_paused',
        progress: typeof progress === 'number' ? progress : null,
        retrying: !!asRecord(row.output)?.trackingError },
    } : {}),
    ...(providerIdentity?.id === 'openrouter' && providerIdentity.type === 2 && typeof input?.endpoint === 'string'
      ? { imageSettings: {
          endpoint: input.endpoint,
          options: Object.fromEntries(Object.entries(input).filter((entry): entry is [string, string | number] =>
            imageOptionNames.some(key => key === entry[0]) &&
            (typeof entry[1] === 'string' || typeof entry[1] === 'number'))),
        } } : {}),
    status: row.status as GenerationStatus,
    prompt: row.submittedPrompt,
    modelId:
      recordedModelId ??
      readString(input?.model) ??
      entry?.id ??
      (isAnalysis ? 'video-analysis' : null),
    modelName: entry?.name ?? readString(providerIdentity?.name) ?? (isAnalysis ? analysisModelName : null),
    mediaType: isAnalysis
      ? 'analysis'
      : entry?.workspaceType === 'ai-image' || providerIdentity?.type === 2
        ? 'image'
        : 'video',
    resultUrl: media.resultUrl,
    resultText: resolveVideoAnalysisText(row.output),
    paramsLabel: formatParamsLabel(input),
    aspectRatio: readString(input?.aspect_ratio),
    outputQuality: readString(input?.wmOutputQuality),
    mode: readString(input?.mode),
    duration: readString(input?.wmDuration),
    referenceImages: readUrlList(
      input?.image_urls,
      input?.image_url,
      input?.last_frame
    ),
    referenceVideos: readUrlList(input?.video_urls, input?.video_url),
    error: row.error,
    createdAt,
  };
};

export const toChronologicalProjectGenerationItems = (
  newestFirstRows: ProjectGenerationRow[]
) => [...newestFirstRows].reverse().map(toProjectGenerationItem);

export async function listProjectGenerations(projectId: string, limit = 80) {
  const db = await getDb();
  const rows = await db
    .select({
      id: generationHistory.id,
      lifecyclePhase: generationHistory.lifecyclePhase,
      status: generationHistory.status,
      submittedPrompt: generationHistory.submittedPrompt,
      effectId: generationHistory.effectId,
      input: generationHistory.input,
      output: generationHistory.output,
      error: generationHistory.error,
      createdAt: generationHistory.createdAt,
    })
    .from(generationHistory)
    .where(eq(generationHistory.projectId, projectId))
    .orderBy(desc(generationHistory.createdAt))
    .limit(limit);

  return toChronologicalProjectGenerationItems(rows);
}
