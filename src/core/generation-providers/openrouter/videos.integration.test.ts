import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { openRouterDefaults, openRouterFavorites } from '@/config/openrouter-defaults';
import { transformEstimate } from './video-source';
import { videoEstimate } from './video-parameters';

test('video estimates preserve decimal precision and leave token or input charges unknown', () => {
  const rates = [{ sku: 'duration_seconds_720p', usd: '0.1', value: '0.1' }];
  assert.deepEqual(videoEstimate(rates, '720p', 3, false), { rate: '0.1', total: '0.3' });
  assert.equal(videoEstimate(rates, '720p', 3, true), null);
  assert.equal(videoEstimate(rates, '1080p', 3, false), null);
  assert.equal(videoEstimate([...rates, { ...rates[0], sku: 'video_tokens' }], '720p', 3, false), null);
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const models = openRouterFavorites.filter(id => /seedance|wan-3/.test(id));
const transforms = [openRouterDefaults.videoEdit, openRouterDefaults.videoUpscale].map((id, i) => ({
  id, name: id, required_input_modalities: ['video'], supported_tasks: null,
  input_modalities: (i ? ['video', 'text'] : ['video', 'text', 'image']).map(type => ({ type })),
  supported_frame_images: i ? null : ['first_frame', 'last_frame'],
  pricing_skus: i ? { cents_per_megapixel_second_precise: '3.5', cents_per_megapixel_second_creative: '5' }
    : { cents_per_second_output: '28', minimum_cents_per_generation: '56' },
  output_modalities: [{ type: 'video', supported_parameters: i ? {
    creativity: { type: 'enum', values: [0, 1] }, upscale_factor: { type: 'range', min: 1, max: 5 },
  } : { aspect_ratio: { type: 'enum', values: ['16:9'] }, seed: { type: 'integer' } } }],
}));

test('transform estimates use output seconds, minimums and scaled pixel area', () => {
  const source = { width: 1280, height: 720, durationMs: 5000, fps: 24 };
  const rate = (sku: string, usd: string) => ({ sku, usd, value: usd });
  const edit = [rate('cents_per_second_output', '0.28'), rate('minimum_cents_per_generation', '0.56')];
  assert.equal(transformEstimate(edit, source), '1.4');
  assert.equal(transformEstimate(edit, { ...source, durationMs: 1000 }), '0.56');
  assert.equal(transformEstimate([rate('cents_per_megapixel_second_precise', '0.035')], source,
    { creativity: 0, upscale_factor: 2 }), '0.64512');
  assert.equal(transformEstimate([], source), null);
});
const root = 'https://openrouter.ai/api/v1/videos';
const fields = {
  duration: { type: 'enum', values: [4, 5] }, resolution: { type: 'enum', values: ['720p'] },
  aspect_ratio: { type: 'enum', values: ['16:9'] }, seed: { type: 'integer' }, generate_audio: { type: 'boolean' },
};

test('video jobs persist identity, resume from SQLite and link project media with one POST', async t => {
  const mp4 = await readFile(resolve('tests/fixtures/tiny-black.mp4'));
  const directory = await mkdtemp(join(tmpdir(), 'beatdesign-or-videos-'));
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
  const { discoverOpenRouterModels } = await import('./catalog');
  const { createAssetFirstGenerationIntent: precheck, submitAssetFirstGeneration: submit } = await import('../submit');
  const projectId = (await createProject({ name: 'Mock videos' })).id;
  const posts: Array<{ body: any; url: string; headers: Headers }> = [];
  const { syncGeneration, setVideoTracking } = await import('@/core/effects/generation-sync');
  const { getDb } = await import('@/core/workspace-lib/db-adapter');
  const { generationHistory } = await import('@/config/db/schema');
  const { eq } = await import('drizzle-orm');
  const { persistInlineImages } = await import('@/core/effects/output-storage');
  const { S3Provider } = await import('@/core/workspace-storage/provider/s3');
  let status = 'in_progress';
  let checks = 0;
  let uploads = 0;
  t.mock.method(S3Provider.prototype, 'uploadFile', async (params: { filename: string }) => {
    uploads++;
    return { url: 'https://public.example.com/' + params.filename, key: params.filename };
  });
  const { generationTestClient } = await import('@/mcp/generation-test-client');
  const mcp = await generationTestClient(t);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/models')) return Response.json({ data: [...transforms, ...models.map(id => ({
      id, name: id, input_modalities: ['text','image','video','audio'].map(type => ({ type })),
      supported_frame_images: ['first_frame', 'last_frame'],
      output_modalities: [{ type: 'video', supported_parameters: fields }],
    }))] });
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer simulated-key');
    assert.equal(init.redirect, 'manual');
    if (init.method === 'POST') {
      assert.equal(url, root);
      posts.push({ body: JSON.parse(String(init.body)), url, headers: new Headers(init.headers) });
      const id = 'job-' + posts.length;
      return Response.json({ id, polling_url: root + '/' + id, status: 'pending' });
    }
    if (url.endsWith('/content?index=0')) return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
    checks++;
    const id = url.split('/').pop();
    return Response.json({ id, status, progress: 42, usage: { cost: 0.17 }, generation_id: 'gen-1',
      unsigned_urls: [url + '/content?index=0'], urls: ['https://hidden.example/?secret'] });
  });
  await saveConfigs({ OPENROUTER_API_KEY: 'simulated-key', BEATAPI_API_KEY: 'unrelated-key' });
  await discoverOpenRouterModels({ autoRefresh: true, ttlHours: 24 });
  const generation = { version: 2, projectId, mode: 'video', modelId: 'openrouter:video:' + models[0],
    prompt: 'Ocean waves', references: [], parameters: { duration: 5, resolution: '720p', seed: 0, generate_audio: false } };
  for (const invalid of [{ seed: -1 }, { duration: 9 }, { resolution: '4K' }, { task: 'edit' }, { frames: ['first_frame'] }]) {
    await assert.rejects(precheck({ ...generation, parameters: { ...generation.parameters, ...invalid } }));
  }
  const request = { generation, origin: 'ui' as const, confirmed: true, generationIntentId: await precheck(generation) };
  const { version: _version, ...draft } = generation;
  assert.equal((await mcp('prepare', draft)).submitted, false);
  await assert.rejects(submit({ ...request, confirmed: false }));
  assert.equal(posts.length, 0);
  const first = await submit(request);
  assert.equal(first.body.status, 'pending');
  assert.equal((await submit(request)).status, 409);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { model: models[0], task: 'generate', prompt: generation.prompt, ...generation.parameters });
  const id = String(first.body.wmTaskId);
  const row = await getGenerationById({ id });
  assert.equal(row?.providerTaskId, 'job-1');
  const task = { wmTaskId: id, effectId: row!.effectId };
  await syncGeneration(task);
  assert.equal(checks, 0);
  const due = async (job: string) => (await getDb()).update(generationHistory)
    .set({ lastProviderSyncAt: new Date(0) }).where(eq(generationHistory.id, job));
  await due(id);
  assert.equal(await setVideoTracking(id, 'other', true), null);
  await setVideoTracking(id, projectId, true);
  const paused = await mcp('status', { generationId: id, projectId });
  assert.equal(paused.generation.videoTracking.paused, true);
  await syncGeneration(task);
  assert.equal(checks, 0);
  await setVideoTracking(id, projectId, false);
  await Promise.all([syncGeneration(task), syncGeneration(task)]);
  assert.equal(checks, 1);
  assert.equal((await listProjectGenerations(projectId))[0].videoTracking?.progress, 42);
  status = 'completed';
  await due(id);
  // A separate process has neither the original timer nor the catalog in memory.
  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { resumeVideoPolling } from './src/core/effects/server-poller.ts';
    import { getGenerationById } from './src/core/effects/record-generation.ts';
    import { setTimeout as wait } from 'node:timers/promises';
    globalThis.fetch = async (url, init) => {
      if (init.method !== 'GET' || !url.startsWith('${root}/job-1')) throw Error('unexpected request');
      if (url.includes('/content')) return new Response(Buffer.from('${mp4.toString('base64')}', 'base64'), { headers: { 'content-type': 'video/mp4' } });
      return Response.json({ id: 'job-1', status: 'completed', usage: { cost: 0.17 },
        unsigned_urls: [url + '/content?index=0'], urls: ['https://hidden.example/?secret'] });
    };
    await resumeVideoPolling();
    for (let n = 0; n < 100; n++) {
      await wait(50);
      if ((await getGenerationById({ id: '${id}' })).status === 'succeeded') process.exit(0);
    }
    throw Error('Job did not resume');
  `], { env: process.env, stdio: 'pipe', timeout: 90000 });
  const { runDueGenerationStatusPasses } = await import('@/core/effects/server-poller');
  const saved = await getGenerationById({ id });
  assert.equal(saved?.status, 'succeeded');
  const output = saved?.output as { assetIds: string[]; usage: { cost: number } };
  assert.equal(output.usage.cost, 0.17);
  const completed = await mcp('status', { generationId: id, projectId });
  assert.equal(completed.actualCostUsd, '0.17');
  assert.deepEqual(completed.assetIds, output.assetIds);
  const asset = await getProjectAssetById({ projectId, assetId: output.assetIds[0] });
  assert.equal(asset?.type, 'video');
  assert.deepEqual(await readFile(resolveLocalProjectAssetPath({ objectKey: asset!.objectKey })), mp4);
  assert.doesNotMatch(JSON.stringify(saved), /simulated-key|unrelated-key|hidden.example/);
  const image = { bytes: Buffer.from(png, 'base64'), width: 1, height: 1, mimeType: 'image/png' };
  const images = await persistInlineImages([image, image], id, projectId, row!.effectId, 'openrouter');
  const references = images.assetIds.map(assetId => ({ role: 'reference', assetId }));
  const video = { role: 'source', assetId: asset!.id };
  const { persistLocalProjectAsset, LOCAL_PROJECT_ASSET_BUCKET } = await import('@/core/projects/local-project-assets');
  const { recordUserAsset, linkProjectAsset } = await import('@/core/workspace-lib/assets/user-assets');
  const audioFile = await persistLocalProjectAsset({
    projectId, filename: 'test.mp3', mimeType: 'audio/mpeg',
    bytes: Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]),
  });
  const audio = { role: 'audio_track', assetId: await recordUserAsset({
    ...audioFile, id: audioFile.assetId, type: 'audio', source: 'upload', originProjectId: projectId,
    storageProvider: 'local', bucket: LOCAL_PROJECT_ASSET_BUCKET, mimeType: 'audio/mpeg',
  }) };
  await linkProjectAsset({ projectId, assetId: audio.assetId, role: 'upload' });
  await assert.rejects(precheck({ ...generation, references: [{ ...audio, role: 'reference' }] }));
  await assert.rejects(precheck({ ...generation, references: [{ ...video, deliveryUrl: 'https://example.com' }] }));
  await assert.rejects(precheck({ ...generation, references, parameters: { ...generation.parameters,
    frames: ['first_frame', 'first_frame'] } }));
  await assert.rejects(precheck({ ...generation, references: [video] }), /external_storage_required/);
  await saveConfigs({ WORKSPACE_STORAGE_MODE: 's3', R2_ENDPOINT: 'https://s3.example.com',
    R2_BUCKET_NAME: 'mock', R2_PUBLIC_URL: 'https://public.example.com', R2_ACCESS_KEY_ID: 'mock', R2_SECRET_ACCESS_KEY: 'mock' });
  for (const [index, remote] of ['failed','expired','cancelled'].entries()) {
    const next = { ...generation, modelId: 'openrouter:video:' + models[index + 1],
      parameters: { ...generation.parameters, frames: index === 0 ? ['first_frame','last_frame'] : [] },
      references: index === 2 ? [video, audio] : references };
    const token = await precheck(next);
    assert.equal(uploads, 0);
    const result = await submit({ ...request, generation: next, generationIntentId: token });
    assert.equal(result.body.status, 'pending');
    const job = String(result.body.wmTaskId);
    await due(job);
    status = remote;
    await runDueGenerationStatusPasses();
    assert.equal((await getGenerationById({ id: job }))?.error, 'remote_' + remote);
  }
  assert.equal(posts.length, 4);
  assert.equal(uploads, 2);
  assert.equal(posts[1].body.frame_images[1].frame_type, 'last_frame');
  assert.equal(posts[2].body.input_references[0].image_url.url, 'data:image/png;base64,' + png);
  assert.equal(posts[3].body.input_references[0].video_url.url, 'https://public.example.com/reference.mp4');
  assert.equal(posts[3].body.input_references[1].audio_url.url, 'https://public.example.com/reference.mp3');

  const edit = { ...generation, modelId: 'openrouter:video:' + openRouterDefaults.videoEdit,
    prompt: 'Turn daylight into dusk', references: [video], parameters: { aspect_ratio: '16:9', seed: 0 } };
  const upscale = { ...generation, modelId: 'openrouter:video:' + openRouterDefaults.videoUpscale,
    prompt: '', references: [video], parameters: { creativity: 0, upscale_factor: 2 } };
  await assert.rejects(precheck(edit), /invalid_video_source/);
  for (const invalid of [
    { ...upscale, prompt: 'unexpected' }, { ...upscale, references: [] },
    { ...upscale, references: [video, audio] }, { ...upscale, references: [video, video] },
    { ...upscale, references: [audio] }, { ...upscale, parameters: { ...upscale.parameters, duration: 4 } },
    { ...upscale, parameters: { creativity: 0, upscale_factor: 4 } },
    { ...upscale, parameters: { creativity: 1, upscale_factor: 6 } },
    { ...upscale, parameters: { creativity: 2, upscale_factor: 2 } },
    { ...edit, prompt: '' }, { ...edit, parameters: { task: 'edit' } },
    { ...edit, parameters: { aspect_ratio: '1:1' } },
  ]) await assert.rejects(precheck(invalid));
  // Stretch only the in-memory test clip's video track to four seconds.
  const clip = Buffer.from(mp4);
  const timescale = clip.indexOf('mdhd') + 16;
  clip.writeUInt32BE(clip.readUInt32BE(timescale + 4) / 4, timescale);
  const local = await persistLocalProjectAsset({ projectId, filename: 'source.mp4', mimeType: 'video/mp4', bytes: clip });
  const source = { role: 'source', assetId: await recordUserAsset({
    ...local, id: local.assetId, type: 'video', source: 'upload', originProjectId: projectId,
    storageProvider: 'local', bucket: LOCAL_PROJECT_ASSET_BUCKET, mimeType: 'video/mp4',
  }) };
  await linkProjectAsset({ projectId, assetId: source.assetId, role: 'upload' });
  const guided = { ...edit, references: [source, ...references],
    parameters: { ...edit.parameters, frames: ['first_frame', 'last_frame'] } };
  const { reviewAssetFirstGeneration } = await import('../submit');
  const review = await reviewAssetFirstGeneration(guided);
  assert.equal(review.estimatedCostUsd, '1.12');
  assert.equal(uploads, 2);
  assert.equal(posts.length, 4);
  status = 'completed';
  for (const [index, next] of [guided, upscale, { ...upscale, parameters: { creativity: 1, upscale_factor: 5 } }].entries()) {
    const token = index ? await precheck(next) : review.uploadIntentToken;
    const attempt = { ...request, generation: next, generationIntentId: token };
    await assert.rejects(submit({ ...attempt, confirmed: false }));
    assert.equal(uploads, 2 + index);
    const result = await submit(attempt);
    assert.equal(result.body.status, 'pending');
    assert.equal((await submit(attempt)).status, 409);
    assert.equal(uploads, 3 + index);
    const body = posts[index + 4].body;
    assert.deepEqual(body.input_references, [{ type: 'video_url', video_url: { url: 'https://public.example.com/reference.mp4' } }]);
    assert.equal(body.task, undefined);
    if (!index) {
      assert.equal(body.prompt, edit.prompt);
      assert.equal(body.seed, 0);
      assert.equal(body.frame_images[1].frame_type, 'last_frame');
    } else {
      assert.deepEqual(body, { model: openRouterDefaults.videoUpscale, ...next.parameters, input_references: body.input_references });
    }
    const job = String(result.body.wmTaskId);
    await due(job);
    await runDueGenerationStatusPasses();
    const recorded = await getGenerationById({ id: job });
    assert.equal(recorded?.status, 'succeeded');
    assert.doesNotMatch(JSON.stringify(recorded), /public.example.com|base64|simulated-key/);
    const item = (await listProjectGenerations(projectId)).find(r => r.id === job)!;
    assert.equal(item.modelId, next.modelId);
    assert.notEqual(item.resultUrl, item.referenceVideos[0]);
    assert.deepEqual(item.videoSettings?.referenceIds, next.references.map(r => r.assetId));
  }
  assert.equal(posts.length, 7);
  assert.deepEqual(await readFile(local.filePath), clip);
});

test('video transport rejects off-origin jobs, redirects and ambiguous paid retries', async t => {
  const { submitVideo, pollVideo } = await import('./video-jobs');
  const pollingUrl = root + '/job';
  let count = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    count++;
    return new Response(null, { status: 503 });
  });
  const result = await submitVideo('mock', 'a/b', async () => ({ model: 'a/b' }));
  assert.equal(result.error, 'submission_uncertain');
  assert.equal(count, 1);
  assert.equal((await pollVideo('mock', 'job', { pollingUrl: 'https://evil.example' })).status, 'failed');
  assert.equal(count, 1);
  fetch.mock.mockImplementation(async () => Response.json({ id: 'job', status: 'completed',
    unsigned_urls: ['https://evil.example/content'] }));
  assert.equal((await pollVideo('mock', 'job', { pollingUrl })).status, 'failed');
  assert.equal(fetch.mock.callCount(), 2);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }));
  const previous = { pollingUrl, contentUrl: pollingUrl + '/content?index=0' };
  assert.equal((await pollVideo('mock', 'job', previous)).error, 'retrieval_failed');
  assert.equal(fetch.mock.callCount(), 3);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 429, headers: { 'Retry-After': '90' } }));
  const now = Date.now();
  const retry = await pollVideo('mock', 'job', previous);
  assert.equal(retry.status, 'processing');
  assert.ok((retry.output as { retryAt: number }).retryAt >= now + 90000);
});
