import type { BaseAdapter, EffectRecord } from '@/core/adapters/base-adapter';
import type { GenerationModelDescriptor } from './model-catalog';
import type { AssetFirstGenerationRequest } from '@/core/commands/generation-contract';

/** Created only by a server provider. Never serialize adapterInput to project history. */
export type PreparedProviderGeneration = {
  promptOptional?: boolean;
  effect: EffectRecord;
  modelId: string;
  input: Record<string, unknown>;
  adapterInput: unknown;
  referenceIds: string[];
  fingerprint: string;
};

export type GenerationMediaCapability = 'image' | 'video' | 'audio' | 'analysis';

export type GenerationProviderModelBinding = {
  /** Stable BeatDesign product model id. */
  modelId: string;
  /** Provider-local numeric id retained for existing DB/API compatibility. */
  effectId: number;
  /** Provider model name sent upstream. */
  upstreamModelId: string;
  uploadPath: string;
  imageBucketName: string;
  upstreamModelByVariant?: Readonly<Record<string, string>>;
};

export type GenerationProviderDefinition = {
  id: string;
  label: string;
  supports: readonly GenerationMediaCapability[];
  modelBindings: readonly GenerationProviderModelBinding[];
  /** Server-side discovery does not grant permission to submit a model. */
  discoverModels?: () => Promise<GenerationModelDescriptor[]>;
  prepareGeneration?: (request: AssetFirstGenerationRequest) => Promise<PreparedProviderGeneration>;
  createAdapter: (effect: EffectRecord) => BaseAdapter;
  assertConfigured?: () => Promise<void>;
  validateInput?: (effect: EffectRecord, input: Record<string, unknown>) => void;
};

export type GenerationProviderRegistrar = (
  provider: GenerationProviderDefinition
) => void;
