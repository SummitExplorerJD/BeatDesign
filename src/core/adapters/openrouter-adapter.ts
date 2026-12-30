import { z } from 'zod';
import { submitVideo, pollVideo } from '@/core/generation-providers/openrouter/video-jobs';
import { getConfig } from '@/modules/config/service';
import { OpenRouterError, postImages } from '@/core/generation-providers/openrouter/client';
import { batchLimit, inspectImage } from '@/core/generation-providers/openrouter/image-media';
import { BaseAdapter, type GenerationResult } from './base-adapter';
import { imageOptionNames } from '@/core/generation-providers/openrouter/image-parameters';

const prepared = z.object({
  fields: z.partialRecord(z.enum(imageOptionNames),
    z.union([z.string(), z.number()])),
  prompt: z.string().min(1),
  tag: z.string().min(1),
  refs: z.array(z.object({ mimeType: z.string(), bytes: z.instanceof(Buffer) })).max(16),
});
const responseSchema = z.object({
  id: z.string().nullish(), generation_id: z.string().nullish(),
  data: z.array(z.object({
    b64_json: z.string().min(1), media_type: z.string().nullish(),
  })).min(1).max(10),
  usage: z.object({
    cost: z.number().nonnegative().nullish(),
    prompt_tokens: z.number().nonnegative().optional(),
    completion_tokens: z.number().nonnegative().optional(),
    total_tokens: z.number().nonnegative().optional(),
  }).nullish(),
});

export class OpenRouterAdapter extends BaseAdapter {
  async checkStatus(taskId: string, previousOutput?: unknown): Promise<GenerationResult> {
    if (this.effect.type !== 1 || this.effect.provider !== 'openrouter') throw new Error('invalid_task');
    return pollVideo(await getConfig('OPENROUTER_API_KEY'), taskId, previousOutput);
  }

  async createGeneration(input: unknown): Promise<GenerationResult> {
    const key = await getConfig('OPENROUTER_API_KEY');
    if (key && this.effect.type === 1 && this.effect.provider === 'openrouter') {
      return submitVideo(key, this.effect.model, input);
    }
    if (!key || this.effect.type !== 2 || this.effect.provider !== 'openrouter') throw new Error('invalid_key');
    const { fields, prompt, refs, tag } = prepared.parse(input);
    const safeId = (id?: string | null) => id && /^[\w.-]{1,200}$/.test(id) && !id.includes(key) ? id : undefined;
    let receipt: Record<string, unknown> | undefined;
    try {
      const response = await postImages(key, {
        ...fields, model: this.effect.model, prompt, response_format: 'b64_json',
        provider: { only: [tag], allow_fallbacks: false },
        ...(refs.length ? { input_references: refs.map(ref => ({
          type: 'image_url' as const,
          image_url: { url: 'data:' + ref.mimeType + ';base64,' + ref.bytes.toString('base64') },
        })) } : {}),
      });
      // Preserve a reported charge even if the returned media cannot be imported.
      const { id, generation_id, usage } = responseSchema.omit({ data: true }).parse(response.json);
      receipt = {
        taskId: safeId(generation_id ?? id ?? response.generationId),
        requestId: safeId(response.requestId), usage: usage ?? null,
      };
      const { data } = responseSchema.pick({ data: true }).parse(response.json);
      if (data.length > Number(fields.n ?? 1)) throw new Error('invalid_response');
      let total = 0;
      const images = data.map(item => {
        const bytes = Buffer.from(item.b64_json, 'base64');
        total += bytes.length;
        if (total > batchLimit || bytes.toString('base64') !== item.b64_json) throw new Error('invalid_response');
        const image = inspectImage(bytes);
        if (item.media_type && item.media_type !== image.mimeType) throw new Error('invalid_response');
        return image;
      });
      return { status: 'succeeded', images, output: receipt };
    } catch (error) {
      if (error instanceof OpenRouterError && error.status && [400, 401, 402, 403, 404, 429].includes(error.status)) {
        return { status: 'failed', error: error.reason };
      }
      return { status: 'failed', error: 'submission_uncertain', output: receipt ?? { submissionState: 'uncertain' } };
    }
  }
}
