import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { getOpenRouterJson, OpenRouterError, validateOpenRouterKey } from '@/core/generation-providers/openrouter/client';
import { readRequestJsonWithLimit, RequestBodyTooLargeError } from '@/lib/request-body-limit';
import { respData, respErr } from '@/lib/resp';
import { validateTrustedLocalJsonMutation } from '@/lib/trusted-local-request';
import { getConfig, saveConfigs } from '@/modules/config/service';
import { remainingUsd } from '@/core/generation-providers/openrouter/pricing';

const settings = z.object({
  apiKey: z.string().trim().regex(/^[!-~]{1,512}$/).optional(),
}).strict();

async function GET() {
  return respData({ configured: Boolean(await getConfig('OPENROUTER_API_KEY')) });
}

async function POST({ request }: { request: Request }) {
  const trust = validateTrustedLocalJsonMutation(request);
  if (!trust.ok) return respErr(trust.message, trust.status);
  try {
    const body = await readRequestJsonWithLimit(request, 2048);
    if (z.strictObject({ action: z.literal('balance') }).safeParse(body).success) {
      const apiKey = await getConfig('OPENROUTER_API_KEY');
      if (!apiKey) return respErr('invalid_key');
      const { data } = await getOpenRouterJson('/credits', z.object({ data: z.object({
        total_credits: z.number().nonnegative(), total_usage: z.number().nonnegative(),
      }) }), { apiKey, signal: request.signal });
      const balance = remainingUsd(data.total_credits, data.total_usage);
      if (balance === null) return respErr('invalid_response', 502);
      return respData({ remainingUsd: balance });
    }
    const parsed = settings.safeParse(body);
    if (!parsed.success) return respErr('invalid_key');
    const key = parsed.data.apiKey ?? await getConfig('OPENROUTER_API_KEY');
    if (!key) return respErr('invalid_key');
    await validateOpenRouterKey(key, request.signal);
    if (parsed.data.apiKey) await saveConfigs({ OPENROUTER_API_KEY: key });
    return respData({ configured: true });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return respErr('invalid_request', 413);
    if (error instanceof SyntaxError) return respErr('invalid_request');
    if (error instanceof OpenRouterError) {
      return respErr(error.reason, error.status && error.status >= 400 ? error.status : 502);
    }
    return respErr('configuration_failed', 500);
  }
}

export const Route = createFileRoute('/api/config/openrouter')({
  server: { handlers: { GET, POST } },
});
