import { GENERATION_REQUEST_VERSION, type AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import { getDb } from '@/core/workspace-lib/db-adapter';
import {
  getActiveGenerationProviderId, getGenerationModelDescriptor, listGenerationModelDescriptors,
  listGenerationProviders, preflightAssetFirstGeneration,
} from '@/core/generation-providers';
import { discoverOpenRouterModels, getCatalogPolicy, getImagePrices } from '@/core/generation-providers/openrouter/catalog';
import { imageControls } from '@/core/generation-providers/openrouter/image-parameters';
import { reviewBudget } from '@/core/generation-providers/openrouter/budget';

export function providers() {
  return listGenerationProviders().filter(p => p.id !== 'mock').map(({ id, label, supports }) => ({
    id, label, supports, default: id === getActiveGenerationProviderId(),
    submission: id === 'openrouter' ? 'interactive_review' : 'reviewed_canvas',
  }));
}

export async function models(providerId: string, kind?: string) {
  if (providerId === 'beatapi') {
    return listGenerationModelDescriptors().filter(m => !kind || m.kind === kind);
  }
  if (providerId !== 'openrouter') throw new Error('Unsupported generation provider.');
  const catalog = await discoverOpenRouterModels(await getCatalogPolicy());
  if (catalog.sources.filter(s => !kind || s.kind === kind).some(s => s.updatedAt === null)) {
    throw new Error('refresh_catalog');
  }
  return catalog.models.filter(m => !kind || m.kind === kind).map(m => ({
    ...m, catalogExpired: catalog.sources.find(s => s.kind === m.kind)?.expired ?? true,
  }));
}

export async function modelDetails(id: string) {
  if (!id.startsWith('openrouter:')) {
    const model = getGenerationModelDescriptor(id);
    if (!model) throw new Error('Generation model not found.');
    return model;
  }
  const policy = await getCatalogPolicy();
  const catalog = await discoverOpenRouterModels(policy);
  const model = catalog.models.find(m => m.id === id);
  if (!model) throw new Error('Generation model not found. Check the OpenRouter catalog.');
  const catalogExpired = catalog.sources.find(s => s.kind === model.kind)?.expired ?? true;
  if (model.kind === 'video') return { ...model, catalogExpired };
  const prices = await getImagePrices(model.upstreamModelId, policy);
  return {
    ...model, catalogExpired, pricesExpired: prices.expired,
    endpoints: prices.snapshot?.data.endpoints.map(endpoint => ({
      endpoint: endpoint.provider_tag, name: endpoint.provider_name,
      controls: imageControls(endpoint), references: endpoint.supported_parameters.input_references,
      pricing: endpoint.pricing ?? null,
    })) ?? [],
  };
}

// No upload intent, credentials, adapter input, approval token or reservation crosses MCP.
export async function prepareDraft(input: Omit<AssetFirstGenerationRequest, 'version'>) {
  try {
    if (!input.modelId.startsWith('openrouter:')) throw new Error('invalid_parameters');
    const { dynamic, generation } = await preflightAssetFirstGeneration({
      ...input, version: GENERATION_REQUEST_VERSION,
    });
    if (!dynamic) throw new Error('invalid_parameters');
    const charge = await reviewBudget(await getDb(), generation.projectId, dynamic.input);
    return {
      draft: generation, providerId: 'openrouter', charge, currency: 'USD',
      estimatedCostUsd: dynamic.input.estimatedCostUsd ?? null,
      decision: charge.blocked ? 'budget_blocked' : 'interactive_review_required',
      submitted: false,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    if (['invalid_parameters', 'invalid_references', 'invalid_image', 'invalid_prompt', 'invalid_video_source',
      'external_storage_required', 'refresh_catalog', 'OpenRouter is not configured'].includes(reason)) {
      throw new Error(reason);
    }
    throw new Error('Could not validate OpenRouter draft.');
  }
}
