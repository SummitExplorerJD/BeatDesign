import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { initialPreferences, orderModels, preferenceAction } from './preferences';

test('initial preferences isolate ids and never replace a hidden default', () => {
  const prefs = initialPreferences();
  assert.equal(prefs.provider, 'beatapi');
  assert.equal(prefs.favorites.length, 10);
  assert.equal(prefs.defaults.openrouter.video, 'openrouter:video:alibaba/wan-3.0');
  assert.equal(prefs.defaults.openrouter.image, 'openrouter:image:black-forest-labs/flux.2-klein-4b');
  const id = prefs.defaults.openrouter.video!;
  const models = [{ id: 'wan-3.0' }, { id }];
  assert.equal(orderModels(models, prefs)[0].id, id);
  prefs.hidden.push(id);
  assert.deepEqual(orderModels(models, prefs), [{ id: 'wan-3.0' }]);
  assert.equal(orderModels(models, prefs, id)[0].id, id);
  assert.equal(prefs.defaults.openrouter.video, id);
  assert.equal(models[0].id, 'wan-3.0');
  assert.equal(preferenceAction.safeParse({ action: 'provider', provider: 'mock' }).success, false);
});

test('local preferences survive restart, validate capabilities and never send requests during writes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'beat-prefs-'));
  process.env.BEATDESIGN_DATA_DIR = directory;
  const { db } = await import('@/core/db');
  const { closeSqliteDb } = await import('@/core/db/sqlite');
  t.after(async () => {
    await closeSqliteDb();
    await rm(directory, { recursive: true, force: true, maxRetries: 20 });
  });
  await (await db()).run(sql`CREATE TABLE config (name text PRIMARY KEY, value text)`);
  const { Route } = await import('@/routes/api/config/generation-preferences');
  const { POST } = Route.options.server?.handlers as unknown as {
    POST(ctx: { request: Request }): Promise<Response>;
  };
  const post = (body: object, host = 'localhost') => POST({
    request: new Request('http://' + host + '/api/config/generation-preferences', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-beatapi-workspace-request': '1' },
      body: JSON.stringify(body),
    }),
  });
  const { discoverOpenRouterModels, getImagePrices } = await import('./openrouter/catalog');
  const policy = { autoRefresh: true, ttlHours: 24 };
  const fields = { resolution: { type: 'enum', values: ['720p'] }, duration: { type: 'enum', values: [5] } };
  let retired = false;
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/endpoints')) return Response.json({ id: 'test/img', endpoints: [{
      provider_name: 'Demo', provider_slug: 'demo', provider_tag: 'demo', supported_parameters: { seed: { type: 'integer' } },
    }] });
    const type = url.endsWith('/images/models') ? 'image' : 'video';
    return Response.json({ data: [{
      id: type === 'image' ? 'test/img' : retired ? 'test/replacement' : 'test/clip', name: 'Test',
      input_modalities: [{ type: 'text' }], output_modalities: [{ type, supported_parameters: fields }],
    }] });
  });
  await discoverOpenRouterModels(policy);
  await getImagePrices('test/img', policy);
  const count = fetch.mock.callCount();
  const modelId = 'openrouter:video:test/clip';
  const image = 'openrouter:image:test/img';
  const read = async () => (await (await post({ action: 'read' })).json()).data;
  assert.equal((await read()).provider, 'beatapi');
  assert.equal((await post({ action: 'provider', provider: 'openrouter' }, 'remote.invalid')).status, 403);
  for (const command of [
    { action: 'default', modelId, operation: 'videoEdit' },
    { action: 'default', modelId: 'unlisted', operation: 'image' },
    { action: 'preset', modelId, preset: { options: { duration: 8, resolution: '720p' } } },
    { action: 'preset', modelId, preset: { options: { prompt: 'private' } } },
    { action: 'preset', modelId: image, preset: { endpoint: 'other', options: {} } },
    { action: 'provider', provider: 'openrouter', apiKey: 'secret' },
  ]) assert.equal((await post(command)).status, 400);
  const commands = [
    { action: 'provider', provider: 'openrouter' },
    { action: 'default', modelId, operation: 'video' },
    { action: 'default', modelId: 'gpt-image-2', operation: 'image' },
    { action: 'favorite', modelId, enabled: true },
    { action: 'favorite', modelId: 'openrouter:video:alibaba/wan-3.0', enabled: false },
    { action: 'preset', modelId, preset: { options: { duration: 5, resolution: '720p' } } },
    { action: 'preset', modelId: image, preset: { endpoint: 'demo', options: { seed: 0 } } },
    { action: 'hide', modelId: image, enabled: true },
  ];
  for (const response of await Promise.all(commands.map(c => post(c)))) assert.equal(response.status, 200);
  const saved = await read();
  assert.equal(saved.defaults.beatapi.image, 'gpt-image-2');
  assert.equal(saved.defaults.openrouter.video, modelId);
  assert.equal(saved.presets[image].options.seed, 0);
  assert.equal(saved.presets[modelId].options.duration, 5);
  assert.ok(saved.favorites.includes(modelId));
  assert.ok(!saved.favorites.includes('openrouter:video:alibaba/wan-3.0'));
  assert.deepEqual(saved.hidden, [image]);
  assert.equal(fetch.mock.callCount(), count);
  const restarted = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { generationPreferences } from './src/core/generation-providers/preference-service.ts';
    globalThis.fetch = () => { throw Error('unexpected network access'); };
    console.log(JSON.stringify(await generationPreferences({ action: 'read' })));
  `], { encoding: 'utf8', timeout: 90000 });
  assert.deepEqual(JSON.parse(restarted.trim()), saved);
  retired = true;
  await discoverOpenRouterModels(policy, true);
  assert.equal((await post({ action: 'default', modelId, operation: 'video' })).status, 400);
  assert.deepEqual(await read(), saved);
  await post({ action: 'preset', modelId, preset: null });
  assert.equal((await read()).presets[modelId], undefined);
});
