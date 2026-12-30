import { z } from 'zod';
import type { CatalogModel } from './capabilities';
import { amount, usd } from './pricing';

export function videoEstimate(rates: CatalogModel['rates'], resolution: string, duration: number,
  hasVideo: boolean, audio?: boolean, images = 0) {
  if (hasVideo || !resolution || !Number.isSafeInteger(duration) || duration <= 0) return null;
  const seconds = /^(duration_seconds(?:_with(?:out)?_audio)?|cents_per_(?:video_output_second|second_output)|video_output_seconds)(?:_([0-9]+p|[24]k))?$/;
  const image = /^(?:reference_images|input_images|cents_per_image_input)$/;
  const minimum = 'minimum_cents_per_generation';
  if (rates.some(r => !seconds.test(r.sku) && !image.test(r.sku) && r.sku !== minimum &&
    !/^input_video_seconds_([0-9]+p|4k)$/.test(r.sku))) return null;
  const resolutionRates = rates.filter(r => {
    const match = seconds.exec(r.sku);
    return match && (!match[2] || match[2] === resolution.toLowerCase());
  });
  const audioRates = resolutionRates.filter(r => r.sku.includes('_audio'));
  if (audioRates.length && audio === undefined) return null;
  const candidates = audioRates.length
    ? audioRates.filter(r => r.sku.includes(audio ? '_with_audio' : '_without_audio'))
    : resolutionRates;
  if (candidates.length !== 1) return null;
  const rate = amount(candidates[0].usd);
  if (rate === null) return null;
  let total = rate * BigInt(duration);
  let floor = 0n;
  for (const item of rates.filter(r => image.test(r.sku) || r.sku === minimum)) {
    const price = amount(item.usd);
    if (price === null) return null;
    if (item.sku === minimum) floor = price;
    else total += price * BigInt(images);
  }
  return { rate: usd(rate), total: usd(total < floor ? floor : total) };
}

export const videoOptions = z.strictObject({
  duration: z.number().int().positive(),
  resolution: z.string().min(1),
  aspect_ratio: z.string().min(1).optional(),
  generate_audio: z.boolean().optional(),
  seed: z.number().int().min(0).max(2147483647).optional(),
  frames: z.array(z.enum(['first_frame', 'last_frame'])).max(2).default([]),
});

const editOptions = videoOptions.pick({ frames: true, aspect_ratio: true, seed: true });
const upscaleOptions = z.strictObject({
  creativity: z.union([z.literal(0), z.literal(1)]),
  upscale_factor: z.number().min(1).max(5),
});

export function upscaleRange(model: CatalogModel, creativity: number) {
  const rule = model.parameterSchema.upscale_factor;
  return { min: Math.max(1, rule?.min ?? 1), max: Math.min(creativity === 0 ? 3 : 5, rule?.max ?? 5) };
}

export function validateVideoOptions(model: CatalogModel, options: unknown) {
  if (model.videoOperation === 'upscale') {
    const parsed = upscaleOptions.safeParse(options);
    if (!parsed.success) throw new Error('invalid_parameters');
    const { creativity, upscale_factor } = parsed.data;
    const range = upscaleRange(model, creativity);
    if (!model.parameterSchema.creativity?.values?.includes(creativity) ||
        upscale_factor < range.min || upscale_factor > range.max) throw new Error('invalid_parameters');
    return { operation: 'upscale' as const, fields: parsed.data, frames: [] };
  }
  if (model.videoOperation === 'edit') {
    const parsed = editOptions.safeParse(options);
    if (!parsed.success) throw new Error('invalid_parameters');
    const { frames, ...fields } = parsed.data;
    validateFields(model, fields, frames);
    return { operation: 'edit' as const, fields, frames };
  }
  const parsed = videoOptions.safeParse(options);
  if (!parsed.success) throw new Error('invalid_parameters');
  const { frames, ...fields } = parsed.data;
  validateFields(model, fields, frames);
  return { operation: 'generate' as const, fields, frames };
}

function validateFields(model: CatalogModel, fields: Record<string, number | string | boolean>, frames: string[]) {
  for (const [key, value] of Object.entries(fields)) {
    const rule = model.parameterSchema[key];
    if (!rule || (rule.values ? !rule.values.includes(value) :
      key === 'seed' ? rule.type !== 'integer' :
      key === 'generate_audio' ? rule.type !== 'boolean' : true) ||
      (typeof value === 'number' && (value < (rule.min ?? 0) || value > (rule.max ?? Infinity)))) {
      throw new Error('invalid_parameters');
    }
  }
  if (new Set(frames).size !== frames.length || frames.some(frame => !model.frames.includes(frame))) {
    throw new Error('invalid_references');
  }
}
