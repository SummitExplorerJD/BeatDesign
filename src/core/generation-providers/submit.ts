import { readFile, stat } from 'node:fs/promises';
import { reviewBudget } from './openrouter/budget';
import { getDb } from '@/core/workspace-lib/db-adapter';

import {
  normalizeAssetFirstGenerationRequest,
  type AssetFirstGenerationRequest,
} from '@/core/commands/generation-contract';
import { compileAssetFirstGenerationInput } from '@/core/commands/generation-compiler';
import {
  claimGenerationUploadSlot,
  boundIntentId,
  completeGenerationUploadSlot,
  failGenerationUploadIntent,
  issueGenerationUploadIntent,
  releaseGenerationUploadSlot,
  getGenerationUploadIntentEffectId,
} from '@/core/effects/generation-upload-intent';
import { submitEffectGeneration } from '@/core/effects/submit-generation';
import { resolveLocalProjectAssetPath } from '@/core/projects/local-project-assets';
import {
  getProjectAssetById,
  linkGenerationAsset,
} from '@/core/workspace-lib/assets/user-assets';
import { uploadManagedGenerationInput } from '@/core/workspace-storage/managed-generation-input';
import { getProject } from '@/core/projects/projects';
import { getGenerationPromptConstraints, validateGenerationPrompt } from '@/core/effects/validation';

import {
  getGenerationModelDescriptor,
  validateGenerationModelInput,
} from './model-catalog';
import {
  getActiveGenerationProvider,
  getGenerationProvider,
  getGenerationModelBinding,
} from './registry';
import {
  getProviderGenerationAssetUrl,
  needsManagedGenerationReferenceUpload,
} from './reference-delivery';

const getReferenceContentType = (asset: {
  type: 'image' | 'video' | 'audio';
  mimeType: string | null;
}) => {
  if (asset.mimeType?.trim()) return asset.mimeType.split(';')[0].trim();
  if (asset.type === 'video') return 'video/mp4';
  if (asset.type === 'audio') return 'audio/mpeg';
  return 'image/png';
};

async function prepareGenerationReferences({
  generation,
  intentId,
}: {
  generation: AssetFirstGenerationRequest;
  intentId: string;
}) {
  const assets = new Map<
    string,
    NonNullable<Awaited<ReturnType<typeof getProjectAssetById>>>
  >();
  for (const reference of generation.references) {
    if (assets.has(reference.assetId)) continue;
    const asset = await getProjectAssetById({
      projectId: generation.projectId,
      assetId: reference.assetId,
    });
    if (!asset) {
      throw new Error(
        `Asset ${reference.assetId} does not belong to this project.`
      );
    }
    assets.set(reference.assetId, asset);
  }

  const localAssets = [...assets.values()].filter(
    needsManagedGenerationReferenceUpload
  );
  const deliveryUrls = new Map<string, string>();
  for (const asset of assets.values()) {
    const providerUrl = getProviderGenerationAssetUrl(asset);
    if (providerUrl) deliveryUrls.set(asset.id, providerUrl);
  }
  for (const asset of localAssets) {
    if (asset.storageProvider !== 'local') {
      throw new Error(
        `Asset ${asset.id} does not have a public delivery URL or a readable local file.`
      );
    }
    const filePath = resolveLocalProjectAssetPath({ objectKey: asset.objectKey });
    const fileInfo = await stat(filePath);
    if (!fileInfo.isFile()) {
      throw new Error(`Local file for asset ${asset.id} is unavailable.`);
    }
    const slotId = await claimGenerationUploadSlot({
      intentId,
      projectId: generation.projectId,
    });
    if (!slotId) {
      throw new Error('Generation upload authorization is invalid or expired.');
    }
    try {
      const contentType = getReferenceContentType(asset);
      const bytes = await readFile(filePath);
      const body = new Blob([bytes], { type: contentType });
      const uploaded = await uploadManagedGenerationInput({
        body,
        filename: asset.filename || `${asset.id}.${asset.type}`,
        contentType,
      });
      const completed = await completeGenerationUploadSlot({
        intentId,
        upload: {
          slotId,
          provider: uploaded.provider,
          bucket: uploaded.bucket,
          key: uploaded.key,
          url: uploaded.url,
          filename: asset.filename || `${asset.id}.${asset.type}`,
          mimeType: contentType,
          sizeBytes: body.size,
        },
      });
      if (!completed) {
        throw new Error(
          'Generation upload authorization expired before completion.'
        );
      }
      deliveryUrls.set(asset.id, uploaded.url);
    } catch (error) {
      await releaseGenerationUploadSlot({ intentId, slotId }).catch(
        () => undefined
      );
      throw error;
    }
  }

  return {
    generation: {
      ...generation,
      references: generation.references.map((reference) => ({
        ...reference,
        ...(deliveryUrls.has(reference.assetId)
          ? { deliveryUrl: deliveryUrls.get(reference.assetId) }
          : {}),
      })),
    },
    authorizedDeliveryUrls: [...deliveryUrls.values()],
  };
}

export async function preflightAssetFirstGeneration(source: unknown) {
  const generation = normalizeAssetFirstGenerationRequest(source);
  const project = await getProject({ projectId: generation.projectId });
  if (!project || project.status !== 'active') throw new Error('Project not found');
  const namespace = generation.modelId.split(':')[0];
  if (generation.modelId.includes(':')) {
    const dynamic = getGenerationProvider(namespace);
    if (!dynamic?.prepareGeneration) throw new Error('Unsupported generation provider');
    const validation = validateGenerationPrompt(generation.prompt, getGenerationPromptConstraints({ modelId: generation.modelId }));
    if (!validation.ok && generation.prompt.trim()) throw new Error('invalid_prompt');
    await dynamic.assertConfigured?.();
    const prepared = await dynamic.prepareGeneration(generation);
    if (!prepared.promptOptional && !generation.prompt.trim()) throw new Error('invalid_prompt');
    if (prepared.effect.provider !== namespace || prepared.modelId !== generation.modelId) throw new Error('Provider mismatch');
    return { generation, dynamic: prepared, binding: { effectId: prepared.effect.id }, expectedUploadCount: 0 };
  }
  const provider = getActiveGenerationProvider();
  const binding = getGenerationModelBinding({
    modelId: generation.modelId,
    providerId: provider.id,
  });
  if (!binding) {
    throw new Error(
      `Model ${generation.modelId} is not available from ${provider.label}.`
    );
  }
  const descriptor = getGenerationModelDescriptor(generation.modelId);
  if (!descriptor || descriptor.kind !== generation.mode) {
    throw new Error(
      `Model ${generation.modelId} does not support ${generation.mode} generation.`
    );
  }
  const prompt = validateGenerationPrompt(generation.prompt, getGenerationPromptConstraints({ modelId: generation.modelId }));
  if (!prompt.ok) throw new Error(prompt.code === 'PROMPT_TOO_LONG' ? `Prompt must be ${prompt.maxChars} characters or fewer.` : 'Prompt is required.');
  const uniqueAssets = new Map<
    string,
    Awaited<ReturnType<typeof getProjectAssetById>>
  >();
  for (const reference of generation.references) {
    if (!uniqueAssets.has(reference.assetId)) {
      uniqueAssets.set(
        reference.assetId,
        await getProjectAssetById({
          projectId: generation.projectId,
          assetId: reference.assetId,
        })
      );
    }
  }
  const expectedUploadCount = [...uniqueAssets.values()].filter(
    (asset) => asset && needsManagedGenerationReferenceUpload(asset)
  ).length;
  const validationUrls: string[] = [];
  for (const [assetId, asset] of uniqueAssets) {
    if (!asset) throw new Error(`Asset ${assetId} does not belong to this project.`);
    if (needsManagedGenerationReferenceUpload(asset)) {
      if (asset.storageProvider !== 'local') throw new Error(`Asset ${assetId} is unavailable.`);
      const file = await stat(resolveLocalProjectAssetPath({ objectKey: asset.objectKey }));
      if (!file.isFile()) throw new Error(`Local file for asset ${assetId} is unavailable.`);
    }
  }
  // Validation uses inert URLs; no file leaves the workspace during preflight.
  const validationRequest = {
    ...generation,
    references: generation.references.map((reference, index) => {
      const asset = uniqueAssets.get(reference.assetId)!;
      const extension = asset.type === 'video' ? 'mp4' : asset.type === 'audio' ? 'mp3' : 'png';
      const deliveryUrl = `https://validation.invalid/reference-${index}.${extension}`;
      validationUrls.push(deliveryUrl);
      return { ...reference, deliveryUrl };
    }),
  };
  const input = await compileAssetFirstGenerationInput({ generation: validationRequest, generationIntentId: '', authorizedDeliveryUrls: validationUrls });
  validateGenerationModelInput({ modelId: generation.modelId, input });
  await provider.assertConfigured?.();
  return { generation, binding, expectedUploadCount };
}

export async function createAssetFirstGenerationIntent(source: unknown) {
  return (await reviewAssetFirstGeneration(source)).uploadIntentToken;
}

export async function reviewAssetFirstGeneration(source: unknown) {
  const prepared = await preflightAssetFirstGeneration(source);
  const charge = prepared.dynamic
    ? await getDb().then(db => reviewBudget(db, prepared.generation.projectId, prepared.dynamic!.input))
      .catch(() => { throw new Error('budget_blocked'); })
    : undefined;
  const uploadIntentToken = await issueGenerationUploadIntent({
    fingerprint: prepared.dynamic?.fingerprint,
    projectId: prepared.generation.projectId,
    effectId: prepared.binding.effectId,
    expectedUploadCount: prepared.expectedUploadCount,
  });
  const estimate = prepared.dynamic?.input.estimatedCostUsd;
  return { uploadIntentToken, ...(charge ? { charge } : {}), ...(typeof estimate === 'string' ? { estimatedCostUsd: estimate } : {}) };
}

export async function submitAssetFirstGeneration({
  generation: source,
  origin,
  generationIntentId,
  confirmed, budgetConfirmed,
}: {
  confirmed?: boolean;
  budgetConfirmed?: boolean;
  generation: AssetFirstGenerationRequest | unknown;
  origin: 'ui' | 'mcp' | 'cli' | 'system';
  generationIntentId?: string;
}) {
  const { generation, binding, expectedUploadCount, dynamic } = await preflightAssetFirstGeneration(source);
  if (dynamic) {
    if (origin !== 'ui' || confirmed !== true || typeof generationIntentId !== 'string' || !generationIntentId) {
      throw new Error('confirmation_required');
    }
    return submitEffectGeneration({
      effectId: binding.effectId, projectId: generation.projectId, input: dynamic.input,
      generationIntentId: boundIntentId(generationIntentId, dynamic.fingerprint),
      metadata: { origin, requestVersion: generation.version, logicalModelId: generation.modelId },
      prepared: dynamic, budgetConfirmed,
    });
  }
  const intentId = generationIntentId || await issueGenerationUploadIntent({
    projectId: generation.projectId,
    effectId: binding.effectId,
    expectedUploadCount,
  });
  if (await getGenerationUploadIntentEffectId({ intentId, projectId: generation.projectId }) !== binding.effectId) {
    throw new Error('Generation authorization does not match this project and model.');
  }
  try {
    const prepared = await prepareGenerationReferences({
      generation,
      intentId,
    });
    const input = await compileAssetFirstGenerationInput({
      generation: prepared.generation,
      generationIntentId: intentId,
      authorizedDeliveryUrls: prepared.authorizedDeliveryUrls,
    });
    validateGenerationModelInput({ modelId: generation.modelId, input });
    const result = await submitEffectGeneration({
      effectId: binding.effectId,
      input,
      projectId: generation.projectId,
      generationIntentId: intentId,
      authorizedReferenceUrls: prepared.authorizedDeliveryUrls,
      metadata: {
        origin,
        requestVersion: generation.version,
        logicalModelId: generation.modelId,
      },
    });
    const generationId =
      typeof result.body.wmTaskId === 'string' ? result.body.wmTaskId : null;
    if (result.status < 400 && generationId) {
      for (const assetId of new Set(
        generation.references.map((reference) => reference.assetId)
      )) {
        await linkGenerationAsset({
          generationId,
          assetId,
          role: 'input',
        });
      }
    }
    return result;
  } catch (error) {
    await failGenerationUploadIntent({ intentId });
    throw error;
  }
}
