import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { AssetFirstGenerationRequest } from '@/core/commands/generation-contract';
import { MAX_LOCAL_VIDEO_ASSET_BYTES } from '@/core/effects/output-storage';
import { resolveLocalProjectAssetPath } from '@/core/projects/local-project-assets';
import { getProjectAssetById } from '@/core/workspace-lib/assets/user-assets';
import { loadCustomStorageConfig } from '@/core/workspace-storage/custom-config';
import { validateStorageEndpoint } from '@/core/workspace-storage/endpoint-policy';
import { S3Provider } from '@/core/workspace-storage/provider/s3';
import { getConfig } from '@/modules/config/service';
import type { PreparedProviderGeneration } from '../contracts';
import { discoverOpenRouterModels, getCatalogPolicy } from './catalog';
import { readImageReferences } from './image-media';
import { validateVideoOptions, videoEstimate } from './video-parameters';
import { inspectVideoSource, transformEstimate } from './video-source';

type Media = { kind: 'video' | 'audio'; bytes: Buffer; mimeType: string; url: string };
type Reference = { type: 'image_url'; image_url: { url: string }; frame_type?: 'first_frame' | 'last_frame' }
  | { type: 'video_url'; video_url: { url: string } }
  | { type: 'audio_url'; audio_url: { url: string } };

export type VideoRequest = { model: string; frame_images?: Reference[]; input_references?: Reference[] } & (
  | { task: 'generate'; prompt: string; duration: number; resolution: string; seed?: number; aspect_ratio?: string; generate_audio?: boolean }
  | { task?: never; prompt: string; seed?: number; aspect_ratio?: string }
  | { task?: never; prompt?: never; creativity: 0 | 1; upscale_factor: number }
);

export function isMp4(bytes: Buffer) {
  return bytes.length >= 24 && bytes.toString('ascii', 4, 8) === 'ftyp' &&
    /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(bytes.toString('ascii', 8, 12)) &&
    bytes.includes('moov') && bytes.includes('mdat') && bytes.includes('vide');
}

async function readMedia(projectId: string, assetId: string, kind: Media['kind'], remaining: number): Promise<Media> {
  const asset = await getProjectAssetById({ projectId, assetId });
  if (!asset || asset.storageProvider !== 'local' || asset.type !== kind) throw new Error('invalid_references');
  const path = resolveLocalProjectAssetPath({ objectKey: asset.objectKey });
  const file = await stat(path).catch(() => null);
  if (!file?.isFile() || file.size > remaining || file.size < 16) throw new Error('invalid_references');
  const bytes = await readFile(path).catch(() => null);
  const mimeType = kind === 'video' ? 'video/mp4' : 'audio/mpeg';
  if (!bytes || file.size !== bytes.length || mimeType !== asset.mimeType ||
    (kind === 'video' ? !isMp4(bytes) : !(bytes.toString('ascii', 0, 3) === 'ID3' ||
      (bytes.readUInt16BE(0) & 0xffe6) === 0xffe2))) throw new Error('invalid_references');
  return { kind, mimeType, bytes, url: asset.publicUrl };
}

export async function prepareVideoGeneration(request: AssetFirstGenerationRequest): Promise<PreparedProviderGeneration> {
  const { projectId, modelId, references, parameters } = request;
  const catalog = await discoverOpenRouterModels({ ...await getCatalogPolicy(), autoRefresh: false });
  const model = catalog.models.find(m => m.id === modelId && m.kind === 'video' && m.available);
  if (!model || catalog.sources.find(s => s.kind === 'video')?.expired) throw new Error('refresh_catalog');
  const options = validateVideoOptions(model, parameters);
  const { fields, frames } = options;
  const transform = options.operation !== 'generate';
  const prompt = request.prompt.trim();
  if (options.operation === 'upscale' ? !!prompt : !prompt) throw new Error('invalid_prompt');
  const referenceIds = references.map(r => r.assetId);
  const imageIds = references.filter(r => r.role === 'reference').map(r => r.assetId);
  if (references.some(r => r.deliveryUrl || !['reference', 'source', 'audio_track'].includes(r.role)) ||
    (transform && (references[0]?.role !== 'source' || references.length !== frames.length + 1 ||
      imageIds.length !== frames.length)) ||
    (!transform && frames.length && (frames.length !== references.length || imageIds.length !== frames.length)) ||
    (imageIds.length && !model.inputs.includes('image')) ||
    (!frames.length && new Set(referenceIds).size !== references.length)) throw new Error('invalid_references');
  const images = await readImageReferences(projectId, imageIds, { edge: 1, pixels: 100_000_000 });
  const media: Media[] = [];
  let remaining = MAX_LOCAL_VIDEO_ASSET_BYTES;
  for (const ref of references) {
    if (ref.role === 'reference') continue;
    const kind = ref.role === 'source' ? 'video' : 'audio';
    if (!model.inputs.includes(kind)) throw new Error('invalid_references');
    const item = await readMedia(projectId, ref.assetId, kind, remaining);
    remaining -= item.bytes.length;
    media.push(item);
  }
  const source = options.operation === 'generate' ? null : await inspectVideoSource(media[0].bytes, options.operation);
  const storage = media.length && await getConfig('WORKSPACE_STORAGE_MODE') === 's3'
    ? await loadCustomStorageConfig() : null;
  if (media.length && (!storage?.publicUrl || !validateStorageEndpoint(storage.publicUrl).ok)) {
    throw new Error('external_storage_required');
  }
  const operation = transform ? 'video-' + options.operation :
    frames.length ? 'image-to-video' : references.length ? 'reference-to-video' : 'text-to-video';
  const details = options.operation === 'generate' ? {
    wmDuration: options.fields.duration + 's', wmOutputQuality: options.fields.resolution,
    estimatedCostUsd: videoEstimate(model.rates, options.fields.resolution, options.fields.duration,
      media.some(r => r.kind === 'video'), options.fields.generate_audio, images.length)?.total ?? null,
  } : {
    source, wmDuration: source!.durationMs / 1000 + 's',
    wmOutputQuality: options.operation === 'upscale'
      ? Math.round(source!.width * options.fields.upscale_factor) + '×' + Math.round(source!.height * options.fields.upscale_factor)
      : undefined,
    estimatedCostUsd: transformEstimate(model.rates, source!, options.operation === 'upscale' ? options.fields : undefined),
  };
  // Only the adapter invokes this closure, after confirmation and atomic intent admission.
  const prepare = async (): Promise<VideoRequest> => {
    const refs: Reference[] = images.map((image, i) => ({
      type: 'image_url', image_url: { url: 'data:' + image.mimeType + ';base64,' + image.bytes.toString('base64') },
      ...(frames.length ? { frame_type: frames[i] } : {}),
    }));
    if (storage) {
      const uploader = new S3Provider(storage);
      for (const { kind, bytes, mimeType } of media) {
        const { url } = await uploader.uploadFile({ file: bytes, contentType: mimeType,
          filename: kind === 'video' ? 'reference.mp4' : 'reference.mp3', folder: 'workspace/' + kind + 's' });
        if (!validateStorageEndpoint(url).ok || new URL(url).origin !== new URL(storage.publicUrl!).origin) {
          throw new Error('external_storage_required');
        }
        refs.push(kind === 'video' ? { type: 'video_url', video_url: { url } } : { type: 'audio_url', audio_url: { url } });
      }
    }
    if (options.operation !== 'generate') {
      const base = { model: model.upstreamModelId, input_references: refs.slice(images.length) };
      if (options.operation === 'upscale') return { ...base, ...options.fields };
      return { ...base, prompt, ...options.fields,
        ...(frames.length ? { frame_images: refs.slice(0, images.length) } : {}) };
    }
    return { model: model.upstreamModelId, prompt, task: 'generate', ...options.fields,
      ...(frames.length ? { frame_images: refs } : refs.length ? { input_references: refs } : {}) };
  };
  return {
    effect: {
      id: -1 - createHash('sha256').update(modelId).digest().readUIntBE(0, 6),
      type: 1, provider: 'openrouter', model: model.upstreamModelId, name: model.name,
      inputSchema: model.parameterSchema, linkName: modelId, description: null,
      version: null, platform: 'openrouter', api: null,
    },
    modelId, referenceIds, adapterInput: prepare,
    promptOptional: options.operation === 'upscale',
    input: { ...fields, frames, referenceIds, prompt, operation, ...details,
      image_urls: images.map(r => r.url), video_urls: media.filter(r => r.kind === 'video').map(r => r.url),
      audio_urls: media.filter(r => r.kind === 'audio').map(r => r.url) },
    fingerprint: createHash('sha256').update(JSON.stringify({ request, operation, rates: model.rates,
      storage: storage && [storage.endpoint, storage.bucketName, storage.publicUrl],
      hashes: [...images.map(r => r.hash), ...media.map(r => createHash('sha256').update(r.bytes).digest('hex'))],
    })).digest('hex'),
  };
}
