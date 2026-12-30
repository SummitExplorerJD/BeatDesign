/** Initial preferences only. Discovery never substitutes unavailable models. */
export const openRouterDefaults = {
  image: 'black-forest-labs/flux.2-klein-4b',
  video: 'alibaba/wan-3.0',
  videoEdit: 'runway/aleph-2',
  videoUpscale: 'black-forest-labs/flux-video-upscale',
} as const;

export const initialImageFavorites: readonly string[] = [
  openRouterDefaults.image,
  'google/gemini-nano-banana-3',
  'openai/gpt-image-2.6-sunburst',
  'black-forest-labs/flux-3-1-image',
];

export const openRouterFavorites: readonly string[] = [
  ...Object.values(openRouterDefaults),
  ...initialImageFavorites.slice(1),
  'bytedance/seedance-2.0-mini',
  'bytedance/seedance-2.6-flash',
  'bytedance/seedance-2.6',
];
