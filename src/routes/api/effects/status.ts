import { createFileRoute } from '@tanstack/react-router';
import { getGenerationById } from '@/core/effects/record-generation';
import { startBackendPollingForGeneration } from '@/core/effects/server-poller';
import { setVideoTracking } from '@/core/effects/generation-sync';
import { validateTrustedWorkspaceJsonMutation } from '@/lib/trusted-local-request';
import { readRequestJsonWithLimit } from '@/lib/request-body-limit';
import { z } from 'zod';

async function POST({ request }: { request: Request }) {
  const trust = validateTrustedWorkspaceJsonMutation(request);
  if (!trust.ok) return Response.json({ error: trust.message }, { status: trust.status });
  const parsed = z.strictObject({
    wmTaskId: z.string().uuid(), projectId: z.string().min(1), paused: z.boolean(),
  }).safeParse(await readRequestJsonWithLimit(request, 1024).catch(() => null));
  if (!parsed.success) return Response.json({ error: 'invalid_request' }, { status: 400 });
  const { wmTaskId, projectId, paused } = parsed.data;
  const row = await setVideoTracking(wmTaskId, projectId, paused);
  if (!row) return Response.json({ error: 'invalid_task' }, { status: 409 });
  if (!paused) startBackendPollingForGeneration({ wmTaskId, effectId: row.effectId, resume: true });
  return Response.json({ paused });
}

async function GET({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const wmTaskId = params.get('wmTaskId');
  if (!wmTaskId) {
    return Response.json({ error: 'Missing wmTaskId' }, { status: 400 });
  }
  try {
    const generation = await getGenerationById({ id: wmTaskId });
    if (!generation) return Response.json({ error: 'Task not found' }, { status: 404 });
    if (generation.status === 'pending' || generation.status === 'processing') {
      startBackendPollingForGeneration({ wmTaskId, effectId: generation.effectId });
    }
    return Response.json({
      success: generation.status === 'succeeded',
      wmTaskId,
      status: generation.status,
      output: generation.output,
      error: generation.status === 'failed' ? generation.error ?? 'Generation failed.' : null,
    });
  } catch (cause) {
    console.error('effects.status error:', cause);
    return Response.json({ error: 'Failed to query task status.' }, { status: 500 });
  }
}

export const Route = createFileRoute('/api/effects/status')({
  server: { handlers: { GET, POST } },
});
