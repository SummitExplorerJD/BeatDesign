import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { openRouterFavorites } from '@/config/openrouter-defaults';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const models = openRouterFavorites.filter(id => /klein|banana|sunburst|flux-3/.test(id));
const fields = {
  n: { type: 'integer', min: 1, max: 2 }, seed: { type: 'integer' },
  input_references: { type: 'range', min: 0, max: 2 },
  aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] },
};

test('OpenRouter images share local admission, Assets, history and one-use confirmation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'beatdesign-or-images-'));
  process.env.BEATDESIGN_DATA_DIR = directory;
  execFileSync(process.execPath, [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
    { env: process.env, stdio: 'pipe' });
  const { closeSqliteDb } = await import('@/core/db/sqlite');
  t.after(async () => {
    await closeSqliteDb();
    await rm(directory, { recursive: true, force: true, maxRetries: 20 });
  });
  const { saveConfigs } = await import('@/modules/config/service');
  const { createProject } = await import('@/core/projects/projects');
  const { getProjectAssetById } = await import('@/core/workspace-lib/assets/user-assets');
  const { resolveLocalProjectAssetPath } = await import('@/core/projects/local-project-assets');
  const { getGenerationById } = await import('@/core/effects/record-generation');
  const { listProjectGenerations } = await import('@/core/effects/project-generations');
  const { discoverOpenRouterModels, getImagePrices } = await import('./catalog');
  const { createAssetFirstGenerationIntent: precheck, submitAssetFirstGeneration: submit } = await import('../submit');
  const projectId = (await createProject({ name: 'Mock images' })).id;
  const posts: Array<{ body: any; url: string; headers: Headers }> = [];
  const { generationTestClient } = await import('@/mcp/generation-test-client');
  const mcp = await generationTestClient(t);
  let status = 200;
  let hold: Promise<void> | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      posts.push({ body, url, headers: new Headers(init.headers) });
      if (hold) await hold;
      if (status === 206) return Response.json({ id: 'bad-media', usage: { cost: 0.025 }, data: [] });
      if (status === 0) throw new Error('private-fixture');
      if (status !== 200) return new Response('private-fixture', { status });
      return Response.json({ id: 'gen-img-fixture', usage: { cost: 0.015 },
        data: Array.from({ length: body.n ?? 1 }, () => ({ b64_json: png, media_type: 'image/png' })) });
    }
    if (url.endsWith('/endpoints')) return Response.json({
      id: url.split('/models/')[1].split('/endpoints')[0],
      endpoints: [{ provider_name: 'Fixture', provider_tag: 'fixture', provider_slug: 'fixture', supported_parameters: fields,
        pricing: [{ billable: 'output_image', unit: 'image', cost_usd: '0.01' }] }],
    });
    if (url.endsWith('/images/models')) return Response.json({ data: models.map(id => ({
      id, name: id, input_modalities: [{ type: 'text' }, { type: 'image' }],
      output_modalities: [{ type: 'image', supported_parameters: fields }],
    })) });
    return Response.json({ data: [{ id: 'a/b', name: 'Video', input_modalities: [], output_modalities: [{ type: 'video' }] }] });
  });
  const policy = { autoRefresh: true, ttlHours: 24 };
  await discoverOpenRouterModels(policy);
  for (const id of models) await getImagePrices(id, policy);
  const generation = { version: 2, projectId, mode: 'image', modelId: 'openrouter:image:' + models[0],
    prompt: 'A lighthouse', references: [], parameters: { endpoint: 'fixture', n: 2, seed: 0, aspect_ratio: '1:1' } };
  await assert.rejects(precheck(generation), /not configured/);
  await saveConfigs({ OPENROUTER_API_KEY: 'private-fixture', BEATAPI_API_KEY: 'other-fixture' });
  const { version: _version, ...draft } = generation;
  const providers = await mcp('providers', {});
  assert.ok(providers.some((p: { id: string; default: boolean }) => p.id === 'beatapi' && p.default));
  assert.ok(providers.some((p: { id: string }) => p.id === 'openrouter'));
  assert.ok((await mcp('models', { kind: 'image' })).length);
  assert.equal((await mcp('models', { providerId: 'openrouter', kind: 'image' })).length, models.length);
  const details = await mcp('model_get', { modelId: generation.modelId });
  assert.equal(details.endpoints[0].pricing[0].cost_usd, '0.01');
  const quote = await mcp('prepare', draft);
  assert.equal(quote.decision, 'interactive_review_required');
  assert.equal(quote.estimatedCostUsd, '0.02');
  assert.deepEqual(quote.draft, generation);
  await mcp('prepare', { ...draft, parameters: { ...draft.parameters, n: 999 } }, true);
  await mcp('prepare', { ...draft, confirmed: true }, true);
  assert.match(await mcp('submit', { ...draft, sourceCardId: 'fake', confirmed: true, budgetConfirmed: true }, true),
    /interactive confirmation|Invalid arguments/i);
  assert.equal((await listProjectGenerations(projectId)).length, 0);
  assert.equal(posts.length, 0);
  for (const extra of [{ n: 3 }, { aspect_ratio: '2:1' }, { endpoint: 'unknown' }, { model: 'other' }]) {
    await assert.rejects(precheck({ ...generation, parameters: { ...generation.parameters, ...extra } }));
  }
  const token = await precheck(generation);
  const request = { generation, origin: 'ui' as const, generationIntentId: token, confirmed: true };
  await assert.rejects(submit({ ...request, confirmed: false }), /confirmation_required/);
  await assert.rejects(submit({ ...request, origin: 'mcp' }), /confirmation_required/);
  assert.equal((await submit({ ...request, generation: { ...generation, prompt: 'Changed' } })).status, 409);
  assert.equal(posts.length, 0);
  const pair = await Promise.all([submit(request), submit(request)]);
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409]);
  const success = pair.find(r => r.status === 200)!.body;
  assert.equal(success.status, 'succeeded');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'https://openrouter.ai/api/v1/images');
  assert.equal(posts[0].headers.get('Authorization'), 'Bearer private-fixture');
  assert.deepEqual(posts[0].body, { model: models[0], prompt: 'A lighthouse', response_format: 'b64_json',
    provider: { only: ['fixture'], allow_fallbacks: false }, n: 2, seed: 0, aspect_ratio: '1:1' });
  const { assetIds } = success.output as { assetIds: string[] };
  assert.equal(new Set(assetIds).size, 2);
  for (const assetId of assetIds) {
    const asset = await getProjectAssetById({ projectId, assetId });
    assert.equal(asset?.storageProvider, 'local');
    assert.equal((await readFile(resolveLocalProjectAssetPath({ objectKey: asset!.objectKey }))).toString('base64'), png);
  }
  const history = await listProjectGenerations(projectId);
  assert.equal(history[0].mediaType, 'image');
  assert.equal(history[0].modelId, generation.modelId);
  assert.deepEqual(history[0].imageSettings, { endpoint: 'fixture', options: { n: 2, seed: 0, aspect_ratio: '1:1' } });
  assert.match(history[0].resultUrl!, /\/api\/app\/projects\//);
  const edit = { ...generation, prompt: 'Change the light', references: assetIds.map(assetId => ({ assetId, role: 'reference' })) };
  const other = await createProject({ name: 'Other project' });
  const task = { projectId, generationId: success.wmTaskId };
  const resultItem = await mcp('status', task);
  assert.deepEqual(resultItem.assetIds, assetIds);
  assert.equal(resultItem.actualCostUsd, '0.015');
  assert.equal((await mcp('history', { projectId }))[0].estimatedCostUsd, '0.02');
  await mcp('status', { ...task, projectId: other.id }, true);
  await mcp('prepare', { ...draft, projectId: other.id, references: edit.references }, true);
  await assert.rejects(precheck({ ...edit, projectId: other.id }), /invalid_references/);
  await assert.rejects(precheck({ ...edit, references: [{ ...edit.references[0], deliveryUrl: 'https://invalid.example' }] }));
  const editToken = await precheck(edit);
  assert.equal(posts.length, 1);
  const edited = await submit({ ...request, generation: edit, generationIntentId: editToken });
  assert.equal(edited.body.status, 'succeeded');
  assert.equal(posts[1].body.input_references.length, 2);
  assert.equal(posts[1].body.input_references[0].image_url.url, 'data:image/png;base64,' + png);
  const row = await getGenerationById({ id: String(edited.body.wmTaskId) });
  assert.equal(row?.providerTaskId, 'gen-img-fixture');
  assert.doesNotMatch(JSON.stringify(row), /base64|private-fixture|other-fixture/);
  assert.equal((row?.output as any).usage.cost, 0.015);
  for (const [index, code] of [402, 503, 0].entries()) {
    status = code;
    const next = { ...generation, modelId: 'openrouter:image:' + models[index + 1] };
    const attempt = { ...request, generation: next, generationIntentId: await precheck(next) };
    const result = await submit(attempt);
    assert.equal(result.body.error, code === 402 ? 'insufficient_budget' : 'submission_uncertain');
    assert.equal((await submit(attempt)).status, 409);
    assert.equal(posts.length, index + 3);
  }
  status = 200;
  for (const id of models.slice(1)) {
    const next = { ...generation, modelId: 'openrouter:image:' + id };
    const result = await submit({ ...request, generation: next, generationIntentId: await precheck(next) });
    assert.equal(result.body.status, 'succeeded');
    assert.equal(posts.at(-1)!.body.model, id);
  }
  const { generationUsage } = await import('./budget');
  const { reviewAssetFirstGeneration } = await import('../submit');
  const next = { ...generation, projectId: other.id };
  const settings = { monthly: null, maximum: '0.02', projects: { [other.id]: '0.02' }, confirm: true };
  await generationUsage({ action: 'save', settings, revision: 0 });
  await assert.rejects(generationUsage({ action: 'save', settings, revision: 0 }));
  const before = posts.length;
  const review = await reviewAssetFirstGeneration(next);
  assert.equal(review.estimatedCostUsd, '0.02');
  assert.equal(review.charge?.unitUsd, '0.01');
  assert.equal(review.charge?.requiresConfirmation, true);
  const unconfirmed = { ...request, generation: next, generationIntentId: review.uploadIntentToken };
  assert.equal((await submit(unconfirmed)).body.error, 'budget_blocked');
  const tokens = [await precheck(next), await precheck(next)];
  const gate = Promise.withResolvers<void>();
  hold = gate.promise;
  const requests = tokens.map(generationIntentId =>
    submit({ ...unconfirmed, generationIntentId, budgetConfirmed: true }));
  const timer = setTimeout(() => gate.resolve(), 15_000);
  try {
    const declined = await Promise.race(requests);
    assert.equal(declined.body.error, 'budget_blocked');
    const pending = (await generationUsage({ action: 'read' })).rows.filter(r => r.projectId === other.id);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].reserved, true);
    assert.equal(pending[0].actual, null);
    assert.equal(pending[0].estimated, '0.02');
  } finally {
    clearTimeout(timer);
    gate.resolve();
    hold = undefined;
  }
  const replies = await Promise.all(requests);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  assert.equal(posts.length, before + 1);
  const report = await generationUsage({ action: 'read' });
  const usage = report.rows.find(r => r.projectId === other.id)!;
  assert.equal(usage.actual, '0.015');
  assert.equal(usage.estimated, '0.02');
  assert.equal(usage.remote, 'gen-img-fixture');
  assert.equal(JSON.stringify(report).includes(generation.prompt), false);
  assert.equal((await reviewAssetFirstGeneration(next)).charge?.blocked, true);
  const blocked = await mcp('prepare', { ...draft, projectId: other.id });
  assert.equal(blocked.decision, 'budget_blocked');
  assert.equal(blocked.charge.requiresConfirmation, true);
  assert.equal(posts.length, before + 1);
  status = 206;
  const bad = await submit({ ...request, generationIntentId: await precheck(generation), budgetConfirmed: true });
  assert.equal(bad.body.status, 'failed');
  const receipt = (await generationUsage({ action: 'read' })).rows.find(r => r.remote === 'bad-media');
  assert.equal(receipt?.actual, '0.025');
  assert.equal(receipt?.reserved, false);
});

test('invalid input, active markup and truncated raster data never become image Assets', async () => {
  const { inspectImage } = await import('./image-media');
  assert.throws(() => inspectImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), /invalid_image/);
  assert.throws(() => inspectImage(Buffer.from(png, 'base64').subarray(0, 34)), /invalid_image/);
  assert.equal(inspectImage(Buffer.from(png, 'base64')).mimeType, 'image/png');
});
