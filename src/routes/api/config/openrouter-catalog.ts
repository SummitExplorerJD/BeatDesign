import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import {
  discoverOpenRouterModels, getCatalogPolicy, getImagePrices, policySchema, setCatalogPolicy,
} from '@/core/generation-providers/openrouter/catalog';
import { modelId } from '@/core/generation-providers/openrouter/capabilities';
import { readRequestJsonWithLimit, RequestBodyTooLargeError } from '@/lib/request-body-limit';
import { respData, respErr } from '@/lib/resp';
import { validateTrustedLocalJsonMutation } from '@/lib/trusted-local-request';

const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({ action: z.literal('refresh') }).strict(),
  z.object({ action: z.literal('configure'), policy: policySchema }).strict(),
  z.object({ action: z.literal('prices'), id: modelId, force: z.boolean() }).strict(),
]);

async function POST({ request }: { request: Request }) {
  const trust = validateTrustedLocalJsonMutation(request);
  if (!trust.ok) return respErr(trust.message, trust.status);
  try {
    const input = action.safeParse(await readRequestJsonWithLimit(request, 1024));
    if (!input.success) return respErr('invalid_request');
    const command = input.data;
    if (command.action === 'configure') await setCatalogPolicy(command.policy);
    const policy = await getCatalogPolicy();
    if (command.action === 'prices') {
      return respData(await getImagePrices(command.id, policy, command.force));
    }
    return respData(await discoverOpenRouterModels(policy, command.action === 'refresh'));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return respErr('invalid_request', 413);
    if (error instanceof SyntaxError) return respErr('invalid_request');
    return respErr('catalog_unavailable', 500);
  }
}

export const Route = createFileRoute('/api/config/openrouter-catalog')({
  server: { handlers: { POST } },
});
