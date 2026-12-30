import type { CatalogModel } from './capabilities';
import type { ImagePrices } from './catalog';

export type ImageEndpoint = NonNullable<ImagePrices['snapshot']>['data']['endpoints'][number];
export type ImageOptions = Record<string, string | number>;
export const rasterFormats = ['png', 'jpeg', 'webp'];
export const imageOptionNames = ['aspect_ratio', 'resolution', 'quality', 'background', 'output_format',
  'output_compression', 'seed', 'n', 'negative_prompt'] as const;

// Only advertise controls understood by the adapter and this exact endpoint.
export function imageControls(endpoint: ImageEndpoint) {
  return Object.entries(endpoint.supported_parameters).filter(([key, rule]) =>
    imageOptionNames.some(name => name === key) && (rule.type === 'enum' || rule.type === 'range' ||
      rule.type === 'integer' || (key === 'negative_prompt' && rule.type === 'string'))
  ).map(([key, rule]) => ({
    key, ...rule,
    values: rule.values?.filter(value => key !== 'output_format' || rasterFormats.includes(String(value))),
  }));
}

export function referenceLimits(model: CatalogModel, endpoint: ImageEndpoint) {
  const field = endpoint.supported_parameters.input_references;
  const aggregate = model.parameterSchema.input_references;
  const input = model.referenceSchema.image;
  const edge = input?.side_length;
  const pixels = input?.max_pixels;
  const refs = input?.references;
  return {
    min: Math.max(model.required.includes('image') ? 1 : 0, field?.min ?? 0, aggregate?.min ?? 0,
      refs && 'min' in refs ? refs.min ?? 0 : 0),
    max: model.inputs.includes('image') ? Math.min(16, field?.max ?? 0, aggregate?.max ?? 16,
      refs && 'max' in refs ? refs.max ?? 16 : 16) : 0,
    edge: Math.max(field?.min_edge ?? 1, aggregate?.min_edge ?? 1, edge && 'min' in edge ? edge.min ?? 1 : 1),
    pixels: Math.min(field?.max_pixels ?? Infinity, aggregate?.max_pixels ?? Infinity,
      pixels && 'value' in pixels ? pixels.value : Infinity),
  };
}

export function supportsImageEndpoint(endpoint: ImageEndpoint) {
  const formats = endpoint.supported_parameters.output_format?.values;
  return Boolean(endpoint.provider_tag && (!formats || formats.some(v => rasterFormats.includes(String(v)))));
}

export function validateImageOptions(model: CatalogModel, endpoint: ImageEndpoint,
  parameters: Record<string, unknown>, count: number): ImageOptions {
  const { min, max } = referenceLimits(model, endpoint);
  if (!supportsImageEndpoint(endpoint) || count < min || count > max) throw new Error('invalid_references');
  const controls = imageControls(endpoint);
  const result: ImageOptions = {};
  for (const [name, value] of Object.entries(parameters)) {
    const rule = controls.find(c => c.key === name);
    if (!rule) throw new Error('invalid_parameters');
    if (rule.type === 'enum') {
      if (typeof value !== 'string' || !rule.values?.includes(value)) throw new Error('invalid_parameters');
    } else if (name === 'negative_prompt') {
      if (typeof value !== 'string' || value.length > 5000) throw new Error('invalid_parameters');
    } else if (typeof value !== 'number' || !Number.isSafeInteger(value) ||
      value < (rule.min ?? 0) || value > (rule.max ?? 2147483647)) throw new Error('invalid_parameters');
    result[name] = value;
  }
  if (result.n !== undefined && (Number(result.n) < 1 || Number(result.n) > 10)) throw new Error('invalid_parameters');
  if (result.output_compression !== undefined && !['jpeg', 'webp'].includes(String(result.output_format))) {
    throw new Error('invalid_parameters');
  }
  return result;
}
