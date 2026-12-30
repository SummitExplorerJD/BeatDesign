import { createFileRoute } from '@tanstack/react-router';
import { preferenceAction } from '@/core/generation-providers/preferences';
import { generationPreferences } from '@/core/generation-providers/preference-service';
import { readRequestJsonWithLimit, RequestBodyTooLargeError } from '@/lib/request-body-limit';
import { respData, respErr } from '@/lib/resp';
import { validateTrustedLocalJsonMutation } from '@/lib/trusted-local-request';

async function POST({ request }: { request: Request }) {
  const trust = validateTrustedLocalJsonMutation(request);
  if (!trust.ok) return respErr(trust.message, trust.status);
  try {
    const parsed = preferenceAction.safeParse(await readRequestJsonWithLimit(request, 4096));
    if (!parsed.success) return respErr('invalid_request');
    return respData(await generationPreferences(parsed.data));
  } catch (error) {
    return respErr('preferences_unavailable', error instanceof RequestBodyTooLargeError ? 413 : 400);
  }
}

export const Route = createFileRoute('/api/config/generation-preferences')({ server: { handlers: { POST } } });
