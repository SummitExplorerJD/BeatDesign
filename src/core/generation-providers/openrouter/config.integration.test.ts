import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';

test('OpenRouter verifies before saving, encrypts separately and never exposes credentials', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'beatdesign-openrouter-'));
  process.env.BEATDESIGN_DATA_DIR = directory;
  const { db } = await import('@/core/db');
  const { closeSqliteDb } = await import('@/core/db/sqlite');
  t.after(async () => {
    await closeSqliteDb();
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const database = await db();
  await database.run(sql`CREATE TABLE config (name text PRIMARY KEY, value text)`);
  const { config } = await import('@/config/db/schema');
  const { getConfig, saveConfigs } = await import('@/modules/config/service');
  const { isEncryptedSecret } = await import('@/lib/crypto');
  const { getGenerationProvider, getActiveGenerationProvider } = await import('../registry');
  const { Route } = await import('@/routes/api/config/openrouter');
  const handlers = Route.options.server?.handlers as unknown as {
    GET(): Promise<Response>;
    POST(ctx: { request: Request }): Promise<Response>;
  };
  const provider = getGenerationProvider('openrouter')!;
  assert.equal(getActiveGenerationProvider().id, 'beatapi');
  assert.deepEqual(provider.modelBindings, []);
  await assert.rejects(provider.assertConfigured!(), /not configured/);
  await saveConfigs({ BEATAPI_API_KEY: 'beat-fixture' });
  const post = (body: object, host = 'localhost') => handlers.POST({
    request: new Request('http://' + host + '/api/config/openrouter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-beatapi-workspace-request': '1' },
      body: JSON.stringify(body),
    }),
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { usage: 0 } }));
  const apiKey = 'openrouter-fixture';
  assert.equal((await post({ apiKey }, 'remote.invalid')).status, 403);
  assert.equal((await post({ apiKey, baseUrl: 'https://invalid.example' })).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual((await (await handlers.GET()).json()).data, { configured: false });
  assert.deepEqual((await (await post({ apiKey })).json()).data, { configured: true });
  await provider.assertConfigured!();
  assert.equal((await post({})).status, 200);
  fetch.mock.mockImplementation(async () => Response.json({ data: { total_credits: 10.5, total_usage: 2.125, key: apiKey } }));
  assert.deepEqual((await (await post({ action: 'balance' })).json()).data, { remainingUsd: '8.375000' });
  assert.equal(fetch.mock.calls.at(-1)?.arguments[0], 'https://openrouter.ai/api/v1/credits');
  fetch.mock.mockImplementation(async () => new Response(apiKey, { status: 403 }));
  const denied = await post({ action: 'balance' });
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /fixture/);
  assert.deepEqual((await (await handlers.GET()).json()).data, { configured: true });
  fetch.mock.mockImplementation(async () => new Response(apiKey, { status: 401 }));
  const rejected = await post({ apiKey: 'bad-fixture' });
  assert.equal(rejected.status, 401);
  assert.doesNotMatch(await rejected.text(), /fixture/);
  assert.equal(await getConfig('OPENROUTER_API_KEY'), apiKey);
  assert.equal(await getConfig('BEATAPI_API_KEY'), 'beat-fixture');
  const rows = await database.select().from(config);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.ok(isEncryptedSecret(row.value));

  const { getCatalogPolicy, setCatalogPolicy } = await import('./catalog');
  assert.deepEqual(await getCatalogPolicy(), { autoRefresh: true, ttlHours: 24 });
  await setCatalogPolicy({ autoRefresh: false, ttlHours: 6 });
  assert.deepEqual(await getCatalogPolicy(), { autoRefresh: false, ttlHours: 6 });
  assert.deepEqual(await provider.discoverModels!(), []);
  assert.equal(await getConfig('OPENROUTER_API_KEY'), apiKey);
});
