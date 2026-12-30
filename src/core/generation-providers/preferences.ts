import { z } from 'zod';
import { initialImageFavorites, openRouterDefaults, openRouterFavorites } from '@/config/openrouter-defaults';
import { getDefaultSelectableWorkspaceModel } from '@/core/effects/workspace-models';

const provider = z.enum(['beatapi', 'openrouter']);
const operation = z.enum(['image', 'video', 'videoEdit', 'videoUpscale']);
const modelId = z.string().max(200).regex(/^(?:openrouter:(?:image|video):[\w-][\w.-]*\/[\w-][\w.-]*|[\w-][\w.-]*)$/);
const preset = z.strictObject({
  endpoint: z.string().trim().min(1).max(160).optional(),
  options: z.partialRecord(z.enum(['aspect_ratio', 'quality', 'resolution', 'output_format', 'output_compression',
    'background', 'n', 'seed', 'duration', 'generate_audio', 'creativity', 'upscale_factor']),
    z.union([z.string().min(1).max(100), z.number(), z.boolean()])),
});
export const preferenceSchema = z.strictObject({
  provider,
  defaults: z.strictObject({
    beatapi: z.partialRecord(operation, modelId),
    openrouter: z.partialRecord(operation, modelId),
  }),
  favorites: z.array(modelId).max(1024),
  hidden: z.array(modelId).max(1024),
  presets: z.record(modelId, preset),
});

export const preferenceAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({ action: z.literal('provider'), provider }),
  z.strictObject({ action: z.literal('default'), modelId, operation }),
  z.strictObject({ action: z.literal('favorite'), modelId, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('hide'), modelId, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('preset'), modelId, preset: preset.nullable() }),
]);

export type GenerationPreferences = z.infer<typeof preferenceSchema>;
export type PreferenceAction = z.infer<typeof preferenceAction>;
export type Operation = z.infer<typeof operation>;
export type Provider = z.infer<typeof provider>;
export type Preset = z.infer<typeof preset>;

export function initialPreferences(): GenerationPreferences {
  return {
    provider: 'beatapi',
    defaults: {
      beatapi: {
        image: getDefaultSelectableWorkspaceModel('ai-image')?.id,
        video: getDefaultSelectableWorkspaceModel('ai-video')?.id,
      },
      openrouter: {
        image: 'openrouter:image:' + openRouterDefaults.image,
        video: 'openrouter:video:' + openRouterDefaults.video,
        videoEdit: 'openrouter:video:' + openRouterDefaults.videoEdit,
        videoUpscale: 'openrouter:video:' + openRouterDefaults.videoUpscale,
      },
    },
    favorites: openRouterFavorites.map(id =>
      (initialImageFavorites.includes(id) ? 'openrouter:image:' : 'openrouter:video:') + id),
    hidden: [], presets: {},
  };
}

export function catalogOperation(model: { kind: 'image' | 'video'; videoOperation?: string }): Operation {
  return model.videoOperation === 'edit' ? 'videoEdit' : model.videoOperation === 'upscale' ? 'videoUpscale' : model.kind;
}

export function orderModels<T extends { id: string }>(models: readonly T[], prefs: GenerationPreferences, current?: string) {
  const favorites = new Set(prefs.favorites);
  const hidden = new Set(prefs.hidden);
  return models.filter(m => m.id === current || !hidden.has(m.id))
    .sort((a, b) => Number(favorites.has(b.id)) - Number(favorites.has(a.id)));
}
