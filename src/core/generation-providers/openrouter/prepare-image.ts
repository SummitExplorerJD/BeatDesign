import { imageQuote } from './pricing';
import { createHash } from 'node:crypto';
import type { AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import type { PreparedProviderGeneration } from '../contracts';
import { discoverOpenRouterModels, getCatalogPolicy, getImagePrices } from './catalog';
import { referenceLimits, validateImageOptions } from './image-parameters';
import { readImageReferences } from './image-media';

export async function prepareImageGeneration(request: AssetFirstGenerationRequest): Promise<PreparedProviderGeneration> {
  const { projectId, mode, modelId, references, parameters } = request;
  if (mode !== 'image' || references.some(r => r.deliveryUrl || !['reference', 'source', 'style'].includes(r.role))) {
    throw new Error('invalid_references');
  }
  // Use the same catalog snapshot the user reviewed. Precheck never contacts a provider.
  const policy = { ...await getCatalogPolicy(), autoRefresh: false };
  const catalog = await discoverOpenRouterModels(policy);
  const model = catalog.models.find(m => m.id === modelId && m.kind === 'image' && m.available);
  if (!model || catalog.sources.find(s => s.kind === 'image')?.expired) throw new Error('refresh_catalog');
  const prices = await getImagePrices(model.upstreamModelId, policy);
  const { endpoint: tag, ...options } = parameters;
  const endpoint = prices.snapshot?.data.endpoints.find(e => e.provider_tag === tag);
  if (!endpoint || prices.expired || typeof tag !== 'string' || !tag) throw new Error('refresh_catalog');
  const prompt = request.prompt.trim();
  const fields = validateImageOptions(model, endpoint, options, references.length);
  const referenceIds = references.map(r => r.assetId);
  const refs = await readImageReferences(projectId, referenceIds, referenceLimits(model, endpoint));
  const input = {
    estimatedCostUsd: imageQuote(endpoint.pricing, fields, refs),
    ...fields, prompt, endpoint: tag, image_urls: refs.map(r => r.url),
    operation: refs.length ? 'image-edit' : 'text-to-image',
  };
  // Legacy numeric column only. The logical ID and full request digest authorize the call.
  const id = -1 - createHash('sha256').update(modelId).digest().readUIntBE(0, 6);
  return {
    effect: {
      id, type: 2, provider: 'openrouter', model: model.upstreamModelId, name: model.name,
      inputSchema: endpoint.supported_parameters, linkName: modelId, description: null,
      version: null, platform: 'openrouter', api: null,
    },
    modelId, input, referenceIds,
    adapterInput: { fields, prompt, tag, refs },
    fingerprint: createHash('sha256').update(JSON.stringify({
      request, hashes: refs.map(r => r.hash), endpoint,
    })).digest('hex'),
  };
}
