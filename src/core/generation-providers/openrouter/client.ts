import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { readResponseJsonWithLimit } from '@/lib/response-body-limit';

export const origin = 'https://openrouter.ai/api/v1';
const keyInfo = z.object({ data: z.object({ usage: z.number().nonnegative() }) });

const errors = {
  400: 'invalid_request',
  401: 'invalid_key',
  402: 'insufficient_budget',
  403: 'forbidden',
  404: 'not_found',
  429: 'rate_limited',
} as const;

type Failure = (typeof errors)[keyof typeof errors] | 'unavailable' |
  'invalid_response' | 'cancelled' | 'timeout' | 'network' | 'busy';

export class OpenRouterError extends Error {
  constructor(readonly reason: Failure, readonly status?: number, readonly retryMs?: number) {
    super(reason);
  }
}

function retryDelay(header: string | null, attempt: number) {
  const fallback = 500 * 2 ** attempt;
  if (!header) return fallback;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isNaN(ms) ? fallback : Math.max(fallback, ms);
}

// Bound outstanding reads, including retries. Never queue credentials indefinitely.
let active = 0;
export async function getOpenRouterJson<T>(
  path: '/key' | '/credits' | '/images/models' | '/videos/models' | `/videos/${string}` | `/images/models/${string}/endpoints`,
  schema: z.ZodType<T>,
  options: { apiKey?: string; signal?: AbortSignal } = {}
): Promise<T> {
  if (active >= 4) throw new OpenRouterError('busy');
  const deadline = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  active++;
  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      let response: Response;
      try {
        response = await fetch(origin + path, {
          method: 'GET',
          headers: options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
          signal,
          redirect: 'manual',
          cache: 'no-store',
        });
      } catch {
        if (attempt >= 2) throw new OpenRouterError('network');
        await delay(retryDelay(null, attempt), undefined, { signal });
        continue;
      }
      if (response.ok) {
        const parsed = schema.safeParse(await readResponseJsonWithLimit(response, 16 * 1024 * 1024));
        if (!parsed.success) throw new OpenRouterError('invalid_response');
        return parsed.data;
      }
      await response.body?.cancel();
      const status = response.status;
      if (attempt < 2 && [429, 500, 502, 503, 504].includes(status)) {
        const ms = retryDelay(response.headers.get('Retry-After'), attempt);
        if (ms < 15_000) {
          await delay(ms, undefined, { signal });
          continue;
        }
      }
      throw new OpenRouterError(errors[status as keyof typeof errors] ?? 'unavailable', status,
        retryDelay(response.headers.get('Retry-After'), attempt));
    }
  } catch (error) {
    if (signal.aborted) throw new OpenRouterError(deadline.aborted ? 'timeout' : 'cancelled');
    throw error instanceof OpenRouterError ? error : new OpenRouterError('network');
  } finally {
    active--;
  }
}

export async function validateOpenRouterKey(apiKey: string, signal?: AbortSignal) {
  await getOpenRouterJson('/key', keyInfo, { apiKey, signal });
}

type ImageRequest = {
  model: string;
  prompt: string;
  response_format: 'b64_json';
  provider: { only: [string]; allow_fallbacks: false };
  input_references?: Array<{ type: 'image_url'; image_url: { url: string } }>;
};

// A timeout, redirect or malformed success can follow a charge. Never replay a POST.
export async function postImages(apiKey: string, body: ImageRequest) {
  return postGeneration(apiKey, '/images', body);
}

export async function postGeneration(apiKey: string, path: '/images' | '/videos', body: ImageRequest | import('./prepare-video').VideoRequest) {
  const response = await fetch(origin + path, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(180_000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new OpenRouterError(errors[response.status as keyof typeof errors] ?? 'unavailable', response.status);
  }
  const json = await readResponseJsonWithLimit(response, (path === '/images' ? 68 : 1) * 1024 * 1024);
  if (json === null) throw new OpenRouterError('invalid_response');
  return {
    json,
    requestId: response.headers.get('x-request-id'),
    generationId: response.headers.get('x-generation-id'),
  };
}
