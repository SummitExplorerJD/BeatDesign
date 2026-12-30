import { createFileRoute } from '@tanstack/react-router';
import { generationUsage, usageAction } from '@/core/generation-providers/openrouter/budget';
import { readRequestJsonWithLimit, RequestBodyTooLargeError } from '@/lib/request-body-limit';
import { respData, respErr } from '@/lib/resp';
import { validateTrustedLocalJsonMutation } from '@/lib/trusted-local-request';

async function POST({ request }: { request: Request }) {
  const trust = validateTrustedLocalJsonMutation(request);
  if (!trust.ok) return respErr(trust.message, trust.status);
  try {
    const parsed = usageAction.safeParse(await readRequestJsonWithLimit(request, 65536));
    if (!parsed.success) return respErr('invalid_request', 400);
    return respData(await generationUsage(parsed.data));
  } catch (error) {
    return respErr('usage_unavailable', error instanceof RequestBodyTooLargeError ? 413 : 409);
  }
}

export const Route = createFileRoute('/api/config/generation-usage')({ server: { handlers: { POST } } });
