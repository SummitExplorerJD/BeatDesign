import { createServerOnlyFn } from '@tanstack/react-start';
import { getConfig } from '@/modules/config/service';
import { OpenRouterAdapter } from '@/core/adapters/openrouter-adapter';
import { prepareImageGeneration } from './openrouter/prepare-image';
import { prepareVideoGeneration } from './openrouter/prepare-video';
import type { GenerationProviderDefinition } from './contracts';

export const openRouterProvider: GenerationProviderDefinition = {
  id: 'openrouter',
  label: 'OpenRouter',
  supports: ['image', 'video'],
  modelBindings: [],
  discoverModels: createServerOnlyFn(async () => {
    const { discoverOpenRouterModels, getCatalogPolicy } = await import('./openrouter/catalog');
    return (await discoverOpenRouterModels(await getCatalogPolicy())).models;
  }),
  assertConfigured: createServerOnlyFn(async () => {
    if (!(await getConfig('OPENROUTER_API_KEY'))) {
      throw new Error('OpenRouter is not configured');
    }
  }),
  prepareGeneration: createServerOnlyFn((request) =>
    request.mode === 'video' ? prepareVideoGeneration(request) : prepareImageGeneration(request)),
  createAdapter: createServerOnlyFn((effect) => new OpenRouterAdapter(effect)),
};
