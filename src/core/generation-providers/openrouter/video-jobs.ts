import { z } from 'zod';
import type { GenerationResult } from '@/core/adapters/base-adapter';
import { MAX_LOCAL_VIDEO_ASSET_BYTES, LOCAL_MEDIA_DOWNLOAD_TIMEOUT_MS } from '@/core/effects/output-storage';
import { readResponseBodyWithLimit, ResponseBodyTooLargeError } from '@/lib/response-body-limit';
import { getOpenRouterJson, OpenRouterError, origin, postGeneration } from './client';
import { isMp4, type VideoRequest } from './prepare-video';

const jobId = z.string().regex(/^[a-zA-Z0-9_-][\w.-]{0,199}$/);
const job = z.object({
  id: jobId, polling_url: z.string().optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'failed', 'cancelled', 'expired']),
  generation_id: jobId.nullish(),
  progress: z.number().min(0).max(100).nullish(),
  unsigned_urls: z.array(z.string()).nullish(),
  usage: z.object({
    cost: z.number().nonnegative().nullish(), is_byok: z.boolean().nullish(),
    prompt_tokens: z.number().nonnegative().nullish(), completion_tokens: z.number().nonnegative().nullish(),
    video_tokens: z.number().nonnegative().nullish(),
    total_tokens: z.number().nonnegative().nullish(),
  }).nullish(),
});

function pollPath(id: string, url: unknown): `/videos/${string}` {
  const path = `/videos/${jobId.parse(id)}` as const;
  // This API returns an unsigned job URL. Reject any different origin, job, query or fragment.
  if (url !== origin + path) throw new OpenRouterError('invalid_response');
  return path;
}

export async function submitVideo(key: string, model: string, prepare: unknown): Promise<GenerationResult> {
  if (typeof prepare !== 'function') throw new Error('invalid_parameters');
  let body: VideoRequest;
  try {
    body = await prepare();
    if (body.model !== model) throw new Error('invalid_parameters');
  } catch {
    return { status: 'failed', error: 'external_storage_required' };
  }
  try {
    const response = await postGeneration(key, '/videos', body);
    const data = job.parse(response.json);
    if (data.id.includes(key)) throw new Error('invalid_response');
    const output = {
      ...(data.usage ? { usage: data.usage } : {}),
      ...(data.generation_id && !data.generation_id.includes(key) ? { generationId: data.generation_id } : {}),
      taskId: data.id, remoteStatus: data.status,
      requestId: jobId.safeParse(response.requestId).success && !response.requestId?.includes(key)
        ? response.requestId : undefined,
    };
    try { pollPath(data.id, data.polling_url); }
    catch { return { status: 'failed', error: 'submission_uncertain', output }; }
    return { status: 'pending', output: { ...output, pollingUrl: data.polling_url } };
  } catch (error) {
    if (error instanceof OpenRouterError && error.status && [400, 401, 402, 403, 404, 429].includes(error.status)) {
      return { status: 'failed', error: error.reason };
    }
    return { status: 'failed', error: 'submission_uncertain', output: { submissionState: 'uncertain' } };
  }
}

let downloading = 0;
async function download(key: string, id: string, url: string) {
  const base = origin + '/videos/' + jobId.parse(id) + '/content';
  if (url !== base && url !== base + '?index=0') throw new OpenRouterError('invalid_response');
  if (downloading >= 2) throw new OpenRouterError('busy');
  downloading++;
  try {
    const response = await fetch(url, {
      method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(LOCAL_MEDIA_DOWNLOAD_TIMEOUT_MS),
      headers: { Authorization: 'Bearer ' + key },
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      const retry = response.headers.get('Retry-After');
      throw new OpenRouterError('unavailable', response.status,
        retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : undefined);
    }
    const mime = response.headers.get('content-type')?.split(';')[0];
    if (mime !== 'video/mp4' && mime !== 'application/octet-stream') {
      await response.body?.cancel();
      throw new OpenRouterError('invalid_response');
    }
    const bytes = await readResponseBodyWithLimit(response, MAX_LOCAL_VIDEO_ASSET_BYTES);
    if (!isMp4(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length))) throw new OpenRouterError('invalid_response');
    return bytes;
  } finally { downloading--; }
}

export async function pollVideo(key: string | null | undefined, id: string, previous: unknown): Promise<GenerationResult> {
  const prior = z.object({
    pollingUrl: z.string(), contentUrl: z.string().optional(), attempts: z.number().optional(),
  }).parse(previous);
  const output: Record<string, unknown> = { attempts: 0, retryAt: null, trackingError: null };
  try {
    const path = pollPath(id, prior.pollingUrl);
    if (!key) throw new OpenRouterError('invalid_key');
    let content = prior.contentUrl;
    if (!content) {
      const data = await getOpenRouterJson(path, job, { apiKey: key });
      if (data.id !== id || (data.polling_url && data.polling_url !== prior.pollingUrl)) {
        throw new OpenRouterError('invalid_response');
      }
      output.remoteStatus = data.status;
      if (data.generation_id && !data.generation_id.includes(key)) output.generationId = data.generation_id;
      if (data.usage) output.usage = data.usage;
      if (data.progress != null) output.progress = data.progress;
      if (data.status === 'pending' || data.status === 'in_progress') {
        return { status: data.status === 'pending' ? 'pending' : 'processing', output };
      }
      if (data.status !== 'completed') return { status: 'failed', error: 'remote_' + data.status, output };
      content = data.unsigned_urls?.[0] ?? origin + path + '/content?index=0';
      if (content !== origin + path + '/content?index=0' && content !== origin + path + '/content') {
        throw new OpenRouterError('invalid_response');
      }
      output.contentUrl = content;
    }
    const video = await download(key, id, content);
    return { status: 'succeeded', output, video };
  } catch (cause) {
    const err = cause instanceof OpenRouterError ? cause : new OpenRouterError('network');
    if (cause instanceof ResponseBodyTooLargeError || err.reason === 'invalid_response' ||
      (err.status && (err.status < 400 || [400, 404, 410].includes(err.status)))) {
      return { status: 'failed', error: err.status === 410 ? 'content_expired' : 'retrieval_failed', output };
    }
    const attempts = (prior.attempts ?? 0) + 1;
    const wait = Math.max(30_000 * 2 ** Math.min(attempts - 1, 4), err.retryMs || 0);
    return { status: 'processing', output: { ...output, attempts, trackingError: err.reason, retryAt: Date.now() + wait } };
  }
}
