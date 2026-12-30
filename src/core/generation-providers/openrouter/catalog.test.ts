import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { discoverOpenRouterModels, getImagePrices, policySchema } from './catalog';
import { defaultPolicy } from './catalog-cache';
import { describeModel, modelList } from './capabilities';

const image = {
  id: 'black-forest-labs/flux.2-klein-4b', name: 'Klein',
  input_modalities: [{ type: 'text' }, { type: 'image', supported_inputs: {
    references: { type: 'integer', min: 0, max: 4 }, max_pixels: { value: 123, unit: 'pixel' },
  } }],
  output_modalities: [{ type: 'image', supported_parameters: { seed: { type: 'integer' } } }],
};
const video = {
  id: 'runway/aleph-2', name: 'Aleph',
  input_modalities: [{ type: 'video' }], required_input_modalities: ['video'],
  output_modalities: [{ type: 'video', supported_parameters: {
    aspect_ratio: { type: 'enum', values: ['16:9', '9:16'] },
  } }],
  pricing_skus: { cents_per_second_output: '28', minimum_cents_per_generation: '56',
    cents_per_megapixel_second_precise: '3.5', video_tokens: '0.0000047', new_sku: '3' },
};

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'or-catalog-'));
  const old = process.env.BEATDESIGN_DATA_DIR;
  process.env.BEATDESIGN_DATA_DIR = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.BEATDESIGN_DATA_DIR;
    else process.env.BEATDESIGN_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const state = { images: [image], video, endpointId: image.id };
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/endpoints')) return Response.json({ id: state.endpointId, endpoints: [{
      provider_name: 'Example', provider_slug: 'example',
      supported_parameters: { n: { type: 'range', min: 1, max: 2 }, seed: { type: 'boolean' } },
      output_modalities: [{ type: 'image', supported_parameters: { seed: { type: 'integer', min: 0 } } }],
      pricing: [{ billable: 'output_image', unit: 'megapixel', cost_usd: 0.014, variant: 'low' }],
    }] });
    return Response.json({ data: url.endsWith('/images/models') ? state.images : [state.video] });
  });
  return { state, fetch };
}

test('stable discovery maps constraints, prices and favorites without granting generation', async t => {
  const { fetch } = await setup(t);
  const catalog = await discoverOpenRouterModels(defaultPolicy);
  const klein = catalog.models.find(m => m.kind === 'image')!;
  assert.equal(klein.id, 'openrouter:image:' + image.id);
  assert.equal(klein.favorite, true);
  assert.equal(klein.initialDefault, 'image');
  assert.equal(klein.available, true);
  assert.deepEqual(klein.referenceSchema.image.references, { type: 'integer', min: 0, max: 4 });
  assert.deepEqual(klein.referenceSchema.image.max_pixels, { value: 123, unit: 'pixel' });
  const aleph = catalog.models.find(m => m.kind === 'video')!;
  assert.equal(aleph.videoEditing, true);
  assert.deepEqual(aleph.required, ['video']);
  assert.deepEqual(aleph.rates.map(r => r.usd), ['0.28', '0.56', '0.035', '0.0000047', null]);
  assert.equal(aleph.available, false);
  assert.equal(fetch.mock.callCount(), 2);
  for (const call of fetch.mock.calls) assert.equal(new Headers(call.arguments[1]?.headers).has('Authorization'), false);
});

test('disk cache honors TTL, disabled automatic updates, coalescing and manual refresh', async t => {
  const { fetch } = await setup(t);
  const disabled = { ...defaultPolicy, autoRefresh: false };
  assert.equal((await discoverOpenRouterModels(disabled)).models.length, 0);
  await Promise.all([discoverOpenRouterModels(disabled, true), discoverOpenRouterModels(disabled, true)]);
  await discoverOpenRouterModels(defaultPolicy);
  assert.equal(fetch.mock.callCount(), 2);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 86400001);
  assert.ok((await discoverOpenRouterModels(disabled)).sources.every(s => s.expired));
  assert.equal(fetch.mock.callCount(), 2);
  await discoverOpenRouterModels(defaultPolicy);
  assert.equal(fetch.mock.callCount(), 4);
  assert.equal(policySchema.safeParse({ ...disabled, ttlHours: 0 }).success, false);
});

test('invalid refresh preserves previous data and missing models can return', async t => {
  const { state, fetch } = await setup(t);
  const initial = await discoverOpenRouterModels(defaultPolicy);
  state.images = [];
  const stale = await discoverOpenRouterModels(defaultPolicy, true);
  assert.equal(stale.sources[0].failed, true);
  assert.equal(stale.sources[0].updatedAt, initial.sources[0].updatedAt);
  assert.deepEqual(stale.models, initial.models);
  state.images = [{ ...image, id: 'fixture/new-model' }];
  const changed = await discoverOpenRouterModels(defaultPolicy, true);
  assert.equal(changed.models.find(m => m.upstreamModelId === image.id)?.reason, 'missing');
  assert.equal(changed.models.length, 3);
  state.images.push(image);
  assert.ok((await discoverOpenRouterModels(defaultPolicy, true)).models.every(m => !m.missingSince));
  fetch.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  const offline = await discoverOpenRouterModels(defaultPolicy, true);
  assert.ok(offline.sources.every(s => s.failed));
  assert.equal(offline.models.length, 3);
});

test('image endpoint prices are lazy, model-bound and retain provider variants on failure', async t => {
  const { state, fetch } = await setup(t);
  await discoverOpenRouterModels(defaultPolicy);
  await assert.rejects(getImagePrices('../bad', defaultPolicy));
  await assert.rejects(getImagePrices('unknown/model', defaultPolicy));
  const prices = await getImagePrices(image.id, defaultPolicy);
  assert.equal(prices.snapshot?.data.endpoints[0].pricing?.[0].cost_usd, '0.014');
  assert.equal(prices.snapshot?.data.endpoints[0].pricing?.[0].variant, 'low');
  assert.deepEqual(prices.snapshot?.data.endpoints[0].supported_parameters.seed, { type: 'integer', min: 0 });
  await getImagePrices(image.id, defaultPolicy);
  assert.equal(fetch.mock.callCount(), 3);
  state.endpointId = 'different/model';
  const fallback = await getImagePrices(image.id, defaultPolicy, true);
  assert.equal(fallback.failed, true);
  assert.deepEqual(fallback.snapshot, prices.snapshot);
});

test('incompatible input roles remain blocked and malformed parameters fail validation', () => {
  const row = modelList.parse({ data: [{ ...video, required_input_modalities: ['depth'] }] }).data[0];
  assert.equal(describeModel(row, 'video').reason, 'unsupported');
  assert.throws(() => modelList.parse({ data: [image, image] }));
  assert.throws(() => modelList.parse({ data: [{ ...image, supported_parameters: { n: { type: 'range', min: 3, max: 1 } } }] }));
});
