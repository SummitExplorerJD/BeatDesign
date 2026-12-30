import { z } from 'zod';
import { openRouterDefaults, openRouterFavorites } from '@/config/openrouter-defaults';
import type { GenerationModelDescriptor } from '../model-catalog';

export const modelId = z.string().max(175).regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/);
const text = z.string().trim().min(1).max(256);
const scalar = z.union([text, z.number(), z.boolean()]);
const constraint = z.object({
  type: text,
  values: z.array(scalar).nonempty().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  default: scalar.optional(),
  min_edge: z.number().optional(),
  max_pixels: z.number().optional(),
  unit: text.optional(),
}).refine(p => (p.type !== 'enum' || p.values) &&
  (p.min === undefined || p.max === undefined || p.min <= p.max));
const parameters = z.record(z.string().regex(/^[a-z][a-z0-9_]*$/i), constraint);
const decimal = z.union([z.string().regex(/^\d+(?:\.\d+)?(?:e-?\d+)?$/i), z.number().nonnegative()]).transform(String);
const modalities = z.array(z.object({
  type: text,
  supported_inputs: z.record(text, z.union([constraint, z.object({
    value: z.number().nonnegative(), unit: text,
  })])).nullish(),
}));
const outputs = z.array(z.object({ type: text, supported_parameters: parameters.nullish() }));
const base = z.object({
  id: modelId,
  name: text,
  input_modalities: modalities,
  required_input_modalities: z.array(text).nullish(),
  output_modalities: outputs,
  supported_parameters: parameters.nullish(),
  supports_streaming: z.boolean().nullish(),
  allowed_passthrough_parameters: z.array(text).nullish(),
  pricing_skus: z.record(text, decimal).nullish(),
  default_resolution: text.nullish(),
  supported_frame_images: z.array(text).nullish(),
  supported_tasks: z.array(text).nullish(),
});

export const modelList = z.object({
  data: z.array(base).nonempty().refine(rows => new Set(rows.map(r => r.id)).size === rows.length),
});

export const imageEndpoints = z.object({
  id: modelId,
  endpoints: z.array(z.object({
    provider_name: text,
    provider_slug: text,
    provider_tag: text.nullish(),
    input_image_role: text.nullish(),
    supported_parameters: parameters,
    output_modalities: outputs.optional(),
    allowed_passthrough_parameters: z.array(text).nullish(),
    pricing: z.array(z.object({
      billable: text, unit: text, cost_usd: decimal, variant: text.nullish(),
    })).nullish(),
  }).transform(endpoint => {
    // The legacy seed flag indicates support. The output schema describes the value.
    const image = endpoint.output_modalities?.find(m => m.type === 'image');
    const fields = { ...endpoint.supported_parameters, ...image?.supported_parameters };
    if (fields.seed?.type === 'boolean') fields.seed = { type: 'integer' };
    return { ...endpoint, supported_parameters: fields };
  })),
});

export type PublishedModel = z.infer<typeof base>;
export type MediaKind = 'image' | 'video';

// Decimal shifts keep fractional cents intact. Unrecognized SKUs stay unpriced.
function videoRate([sku, value]: [string, string]) {
  const cents = /^(?:minimum_)?cents_per_/.test(sku);
  const dollars = /^(?:(?:long_)?(?:reference_)?duration_seconds|input_video_seconds|video_(?:input_seconds|output_seconds|tokens)|input_images|reference_images)(?:_|$)/.test(sku);
  let usd: string | null = dollars ? value : null;
  if (cents && /^\d+(?:\.\d+)?$/.test(value)) {
    const [whole, fraction = ''] = value.split('.');
    const digits = whole.padStart(3, '0');
    usd = digits.slice(0, -2) + '.' + digits.slice(-2) + fraction;
  }
  return { sku, value, usd };
}

export function describeModel(model: PublishedModel, kind: MediaKind, missingSince?: number) {
  const output = model.output_modalities.find(m => m.type === kind);
  const parameterSchema = { ...model.supported_parameters, ...output?.supported_parameters };
  const inputs = model.input_modalities.map(m => m.type);
  const required = model.required_input_modalities ?? [];
  const frames = model.supported_frame_images ?? [];
  const tasks = model.supported_tasks ?? [];
  const unsupported = !output || !inputs.length ||
    required.some(m => !inputs.includes(m) || !['text', 'image', 'video', 'audio'].includes(m)) ||
    !Object.keys(parameterSchema).length;
  const formats = parameterSchema.output_format?.values;
  const raster = !formats || formats.some(v => ['png', 'jpeg', 'webp'].includes(String(v)));
  // These dedicated video models do not advertise a task selector.
  const sourceVideo = kind === 'video' && !tasks.length && inputs.includes('video') &&
    required.length === 1 && required[0] === 'video';
  const edit = sourceVideo && model.id === openRouterDefaults.videoEdit && inputs.includes('text') &&
    parameterSchema.aspect_ratio?.type === 'enum';
  const upscale = sourceVideo && model.id === openRouterDefaults.videoUpscale &&
    parameterSchema.upscale_factor?.type === 'range' && parameterSchema.creativity?.type === 'enum' &&
    parameterSchema.creativity.values?.some(value => value === 0 || value === 1);
  const videoOperation = edit ? 'edit' as const : upscale ? 'upscale' as const : 'generate' as const;
  const video = kind === 'video' && inputs.includes('text') && required.every(m => m === 'text') &&
    (!tasks.length || tasks.includes('generate')) && !parameterSchema.upscale_factor &&
    model.id !== openRouterDefaults.videoEdit && model.id !== openRouterDefaults.videoUpscale &&
    parameterSchema.duration?.values?.some(v => typeof v === 'number' && Number.isInteger(v) && v > 0) &&
    parameterSchema.resolution?.values?.some(v => typeof v === 'string');
  const reason = missingSince !== undefined ? 'missing' as const
    : unsupported || (kind === 'image' && (!raster || !inputs.includes('text') ||
      required.some(m => m !== 'text' && m !== 'image'))) ? 'unsupported' as const
    : kind === 'image' ? 'image' as const : video || edit || upscale ? 'video' as const : 'pending' as const;
  const defaultParameters = Object.fromEntries(Object.entries(parameterSchema)
    .filter(([, p]) => p.default !== undefined).map(([key, p]) => [key, p.default]));
  if (model.default_resolution) defaultParameters.resolution = model.default_resolution;
  return {
    id: 'openrouter:' + kind + ':' + model.id,
    providerId: 'openrouter',
    upstreamModelId: model.id,
    name: model.name,
    kind,
    // Catalog visibility alone never authorizes submission.
    available: reason === 'image' || reason === 'video',
    reason,
    missingSince,
    favorite: openRouterFavorites.includes(model.id),
    initialDefault: Object.entries(openRouterDefaults).find(([, id]) => id === model.id)?.[0],
    inputs,
    outputs: model.output_modalities.map(m => m.type),
    required,
    frames,
    tasks,
    streaming: model.supports_streaming ?? false,
    videoEditing: tasks.includes('edit') || model.id === openRouterDefaults.videoEdit,
    videoOperation: kind === 'video' ? videoOperation : undefined,
    videoUpscaling: Boolean(parameterSchema.upscale_factor) || model.id === openRouterDefaults.videoUpscale,
    parameterSchema,
    defaultParameters,
    referenceSchema: Object.fromEntries(model.input_modalities.map(m => [m.type, m.supported_inputs ?? {}])),
    extraParameters: model.allowed_passthrough_parameters ?? [],
    rates: Object.entries(model.pricing_skus ?? {}).map(videoRate),
  } satisfies GenerationModelDescriptor & Record<string, unknown>;
}

export type CatalogModel = ReturnType<typeof describeModel>;
