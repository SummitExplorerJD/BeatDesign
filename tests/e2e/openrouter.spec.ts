import { expect, test } from '@playwright/test';

test('usage limits persist locally and history filters never start generation', async ({ page, request }) => {
  const headers = { 'x-beatapi-workspace-request': '1' };
  const project = await request.post('/api/app/projects', { headers, data: { name: 'Usage fixture' } });
  const { id } = await project.json();
  const path = '/api/config/generation-usage';
  const read = async () => (await (await request.post(path, { headers, data: { action: 'read' } })).json()).data;
  const original = await read();
  const dialog = page.getByRole('dialog');
  const open = async () => {
    await page.goto('/studio/' + id);
    await page.getByRole('button', { name: /API configuration/i }).click();
    await dialog.getByRole('button', { name: 'Usage', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Project', exact: true }).selectOption(id);
  };
  try {
    await open();
    await dialog.getByLabel('Monthly (UTC)').fill('1.23');
    await dialog.getByLabel('Project lifetime').fill('0.33');
    await dialog.getByLabel('Require extra cost confirmation').check();
    await dialog.getByRole('button', { name: 'Save limits' }).click();
    await expect(dialog.getByText('Limits saved')).toBeVisible();
    const saved = await read();
    expect(saved.settings.confirm).toBe(true);
    await page.route('**' + path, route => route.fulfill({ json: { code: 0, data: { ...saved, rows: [
      { id: 'local', projectId: id, date: '2026-03-10T12:00:00Z', status: 'pending', provider: 'openrouter',
        model: 'demo/video', operation: 'text-to-video', estimated: '0.12', actual: null, reserved: true, usage: {} },
    ] } } }));
    await open();
    await expect(dialog.getByLabel('Monthly (UTC)')).toHaveValue('1.23');
    await expect(dialog.getByLabel('Project lifetime')).toHaveValue('0.33');
    await dialog.getByRole('combobox', { name: 'Model', exact: true }).selectOption('demo/video');
    await dialog.getByRole('combobox', { name: 'Operation' }).selectOption('text-to-video');
    await dialog.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('openrouter');
    await expect(dialog.getByText('Reserved · USD 0.12')).toBeVisible();
    await dialog.getByLabel('Date (UTC)').fill('2026-03-11');
    await expect(dialog.getByText('No matching tasks')).toBeVisible();
  } finally {
    const { revision } = await read();
    await request.post(path, { headers, data: { action: 'save', revision, settings: original.settings } });
  }
});

test('provider picker persists choices and restores hidden models without starting paid work', async ({ page, request }) => {
  const headers = { 'x-beatapi-workspace-request': '1' };
  const project = await request.post('/api/app/projects', { headers, data: { name: 'Model preferences' } });
  const { id } = await project.json();
  const prefs = (data: object) => request.post('/api/config/generation-preferences', { headers, data });
  const initial = (await (await prefs({ action: 'read' })).json()).data;
  const modelId = 'gpt-image-2';
  const paid: string[] = [];
  await page.route('**/api/effects/generate', route => { paid.push(route.request().url()); return route.abort(); });
  const slug = 'black-forest-labs/flux.2-klein-4b';
  await page.route('**/api/config/openrouter-catalog', route => {
    const data = route.request().postDataJSON().action === 'prices' ? { snapshot: { data: { endpoints: [] } } } : {
      sources: [], models: [{ id: 'openrouter:image:' + slug, upstreamModelId: slug, name: 'Simulated Klein',
        kind: 'image', available: true, inputs: ['text', 'image'], required: [], frames: [],
        referenceSchema: {}, parameterSchema: {}, extraParameters: [], rates: [] }],
    };
    return route.fulfill({ json: { code: 0, data } });
  });
  const picker = page.getByRole('button', { name: 'Choose provider and model' });
  const dialog = page.getByRole('dialog');
  try {
    await page.goto('/studio/' + id);
    await picker.click();
    await dialog.getByRole('searchbox').fill(modelId);
    await dialog.getByRole('button', { name: 'Favorite · GPT Image 2', exact: true }).click();
    await dialog.getByLabel('Model visibility').selectOption('favorites');
    await dialog.getByRole('button', { name: 'Set as default', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Set as default', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Hide model · GPT Image 2', exact: true }).click();
    await expect(dialog.getByText('No models found')).toBeVisible();
    await dialog.getByLabel('Model visibility').selectOption('hidden');
    await dialog.getByRole('button', { name: 'Show model · GPT Image 2', exact: true }).click();
    await expect(dialog.getByText('No models found')).toBeVisible();
    await dialog.getByRole('button', { name: 'OpenRouter' }).click();
    await dialog.getByRole('button', { name: 'Set as default provider' }).click();
    await expect(dialog.getByText('Default provider · OpenRouter')).toBeVisible();
    await page.reload();
    await expect(picker).toContainText('OpenRouter');
    await picker.click();
    await dialog.getByLabel('All manufacturers').selectOption('black-forest-labs');
    await dialog.getByLabel('All input types').selectOption('image');
    await dialog.getByRole('button', { name: 'Use model', exact: true }).click();
    await expect(page.getByRole('region', { name: 'OpenRouter images' }).getByLabel('Image model')).toHaveValue(slug);
    await expect(dialog).toHaveCount(0);
    await page.goto('/canvas/' + id);
    await expect(picker).toContainText('OpenRouter');
    await picker.click();
    await dialog.getByRole('button', { name: 'BeatAPI' }).click();
    await expect(dialog.getByText('Default model · GPT Image 2')).toBeVisible();
    await dialog.getByRole('button', { name: 'Use default model' }).click();
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
    expect(paid).toHaveLength(0);
  } finally {
    await prefs({ action: 'provider', provider: initial.provider });
    await prefs({ action: 'hide', modelId, enabled: false });
    await prefs({ action: 'favorite', modelId, enabled: initial.favorites.includes(modelId) });
    await prefs({ action: 'default', modelId: initial.defaults.beatapi.image, operation: 'image' });
  }
});

test('OpenRouter settings verify a key independently from BeatAPI', async ({ page, request }) => {
  const response = await request.post('/api/app/projects', {
    headers: { 'x-beatapi-workspace-request': '1' },
    data: { name: 'Provider settings QA' },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = await response.json();
  const submissions: unknown[] = [];
  await page.route('**/api/config/openrouter', async (route) => {
    if (route.request().method() === 'POST') submissions.push(route.request().postDataJSON());
    await route.fulfill({ json: { code: 0, data: { configured: submissions.length > 0 } } });
  });
  await page.goto('/studio/' + id);
  await page.getByRole('button', { name: /API configuration/i }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('#beatapi-key')).toBeVisible();
  await dialog.getByRole('button', { name: 'OpenRouter' }).click();
  const key = dialog.locator('#openrouter-key');
  await key.fill('fixture-only');
  await dialog.getByRole('button', { name: 'Verify and save' }).click();
  await expect(key).toHaveValue('');
  await dialog.getByRole('button', { name: 'Test connection' }).click();
  await expect.poll(() => submissions).toEqual([{ apiKey: 'fixture-only' }, {}]);
  await dialog.getByRole('button', { name: 'BeatAPI' }).click();
  await expect(dialog.locator('#beatapi-key')).toHaveValue('');
});

test('catalog search, published image rates and manual refresh work without a key', async ({ page, request }) => {
  const project = await request.post('/api/app/projects', {
    headers: { 'x-beatapi-workspace-request': '1' },
    data: { name: 'Catalog QA' },
  });
  const id = 'fixture/klein';
  const model = {
    id: 'openrouter:image:' + id, upstreamModelId: id, name: 'Sample model', kind: 'image',
    inputs: ['text'], required: [], frames: [], referenceSchema: {}, extraParameters: [],
    parameterSchema: { n: { type: 'range', min: 1, max: 4 } }, favorite: true, reason: 'pending',
  };
  let refreshed = false;
  let policy = { autoRefresh: true, ttlHours: 24 };
  await page.route('**/api/config/openrouter-catalog', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'configure') policy = body.policy;
    if (body.action === 'refresh') refreshed = true;
    const data = body.action === 'prices' ? {
      snapshot: { updatedAt: Date.now(), data: { endpoints: [{
        provider_name: 'Example', supported_parameters: {},
        pricing: [{ billable: 'output_image', unit: 'image', cost_usd: '0.015' }],
      }] } },
    } : {
      policy, models: [model], missingFavorites: [], sources: [{ kind: 'image', updatedAt: Date.now(), failed: refreshed }],
    };
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto('/studio/' + (await project.json()).id);
  await page.getByRole('button', { name: /API configuration/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'OpenRouter' }).click();
  await dialog.getByRole('button', { name: /Model catalog/ }).click();
  await dialog.getByRole('checkbox').uncheck();
  await expect.poll(() => policy.autoRefresh).toBe(false);
  await dialog.getByRole('combobox').selectOption('6');
  await expect.poll(() => policy.ttlHours).toBe(6);
  const search = dialog.getByRole('searchbox');
  await search.fill('absent');
  await expect(dialog.getByText('No models found')).toBeVisible();
  await search.fill(id);
  await dialog.getByRole('button', { name: /Sample model/ }).click();
  await expect(dialog.getByText(/0\.015/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Refresh catalog' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Refresh failed');
  await expect(dialog.getByText(/0\.015/)).toBeVisible();
});

for (const mode of ['studio', 'canvas']) {
  for (const inline of [true, false]) {
  test(`${mode} ${inline ? 'composer' : 'shortcut'} requires explicit confirmation for a pinned OpenRouter image endpoint`, async ({ page, request }) => {
    const project = await request.post('/api/app/projects', {
      headers: { 'x-beatapi-workspace-request': '1' },
      data: { name: 'OpenRouter image flow' },
    });
    const projectId = (await project.json()).id;
    const id = 'black-forest-labs/flux.2-klein-4b';
    const model = {
      id: 'openrouter:image:' + id, upstreamModelId: id, name: 'Test Klein', kind: 'image',
      inputs: ['text', 'image'], required: [], parameterSchema: {}, available: true,
      referenceSchema: { image: { references: { type: 'integer', min: 0, max: 4 } } },
    };
    await page.route('**/api/config/openrouter-catalog', async route => {
      const data = route.request().postDataJSON().action === 'prices' ? {
        snapshot: { data: { endpoints: [{
          provider_name: 'Example', provider_tag: 'fixture',
          supported_parameters: { seed: { type: 'integer' }, input_references: { type: 'range', max: 4 } },
        }] } },
      } : { models: [model], sources: [{ kind: 'image', expired: false }] };
      await route.fulfill({ json: { code: 0, data } });
    });
    let prechecked: unknown;
    const posts: unknown[] = [];
    await page.route('**/api/effects/precheck', async route => {
      prechecked = route.request().postDataJSON().generation;
      await route.fulfill({ json: { uploadIntentToken: 'one-use-fixture',
        charge: { operation: 'text-to-image', count: 1, requiresConfirmation: true, blocked: false } } });
    });
    await page.route('**/api/effects/generate', async route => {
      posts.push(route.request().postDataJSON());
      await route.fulfill({ json: { status: 'failed', error: 'submission_uncertain' } });
    });
    await page.goto('/' + mode + '/' + projectId);
    if (inline) {
      const picker = page.getByRole('button', { name: 'Choose provider and model' });
      await picker.click();
      await page.getByRole('dialog').getByRole('button', { name: 'OpenRouter', exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(picker).toContainText('OpenRouter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByText('Nano Banana 2', { exact: true })).not.toBeVisible();
    } else {
      await page.getByRole('button', { name: 'OpenRouter images' }).click();
    }
    const dialog = inline ? page.getByRole('region', { name: 'OpenRouter images' }) : page.getByRole('dialog');
    await dialog.getByLabel('Provider endpoint').selectOption('fixture');
    if (inline) {
      await dialog.getByRole('textbox').fill('A mountain');
      await dialog.getByRole('button', { name: 'Minimize generation panel' }).click();
      await expect(dialog.getByLabel('Provider endpoint')).toBeHidden();
      expect((await dialog.boundingBox())!.height).toBeLessThan(56);
      if (mode === 'canvas') {
        const panel = (await dialog.boundingBox())!;
        const zoom = page.getByRole('button', { name: /zoom in/i });
        await expect(zoom).toBeVisible();
        expect(panel.y + panel.height).toBeLessThan((await zoom.boundingBox())!.y);
        const add = page.getByTitle('Generation node', { exact: true });
        await add.click();
        await page.getByRole('menuitem', { name: 'Generate image', exact: true }).click();
        await expect(page.locator('.react-flow__node')).toHaveCount(1);
        await expect(dialog.getByRole('textbox')).toBeVisible();
        await add.click();
        await page.getByRole('menuitem', { name: 'Generate image', exact: true }).click();
        await expect(page.locator('.react-flow__node')).toHaveCount(2);
        await dialog.getByRole('textbox').fill('A second mountain');
        await expect.poll(async () => {
          const snapshot = await request.get('/api/app/projects/' + projectId + '/snapshot');
          return (await snapshot.json()).document.cards;
        }).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'generation', modelId: model.id, prompt: 'A mountain' }),
          expect.objectContaining({ kind: 'generation', modelId: model.id, prompt: 'A second mountain' }),
        ]));
        await dialog.getByRole('textbox').fill('A mountain');
      } else {
        await dialog.getByRole('button', { name: 'Expand generation panel' }).click();
      }
      await expect(dialog.getByRole('textbox')).toHaveValue('A mountain');
      await expect(dialog.getByLabel('Provider endpoint')).toHaveValue('fixture');
      expect(prechecked).toBeUndefined();
      await dialog.getByRole('button', { name: 'Review request' }).click();
      await expect(dialog.getByText(/Total cost unknown/)).toBeVisible();
      expect(prechecked).toMatchObject({ projectId, modelId: model.id, prompt: 'A mountain', parameters: { endpoint: 'fixture' } });
      expect(posts).toHaveLength(0);
      await dialog.getByRole('button', { name: 'Back to editing' }).click();
      prechecked = undefined;
    }
    await dialog.getByText('Paste MCP draft').click();
    const draft = { version: 2, projectId, modelId: model.id, mode: 'image', prompt: 'An orange sailboat',
      references: [], parameters: { seed: 42, endpoint: 'fixture' } };
    await dialog.getByLabel('Paste MCP draft').fill(JSON.stringify({ ...draft, confirmed: true }));
    await dialog.getByRole('button', { name: 'Replace form with draft' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.getByLabel('Paste MCP draft').fill(JSON.stringify(draft));
    await dialog.getByRole('button', { name: 'Replace form with draft' }).click();
    await expect(dialog.getByRole('textbox')).toHaveValue(draft.prompt);
    expect(prechecked).toBeUndefined();
    await dialog.getByRole('button', { name: 'Review request' }).click();
    await expect(dialog.getByText(/Total cost unknown/)).toBeVisible();
    expect(posts).toEqual([]);
    expect(prechecked).toMatchObject({ projectId, modelId: model.id, parameters: { seed: 42, endpoint: 'fixture' } });
    await expect(dialog.getByRole('button', { name: 'Confirm paid generation' })).toBeDisabled();
    await dialog.getByLabel('I accept the possible charge').check();
    await dialog.getByRole('button', { name: 'Confirm paid generation' }).click();
    await expect(dialog.getByRole('alert')).toContainText('You may have been charged');
    expect(posts).toEqual([{ generation: prechecked, generationIntentToken: 'one-use-fixture', confirmed: true, budgetConfirmed: true }]);
  });

  test(`${mode} ${inline ? 'composer' : 'shortcut'} confirms asynchronous video once and pauses only local tracking`, async ({ page, request }) => {
    const project = await request.post('/api/app/projects', {
      headers: { 'x-beatapi-workspace-request': '1' }, data: { name: 'Video QA' },
    });
    const projectId = (await project.json()).id;
    const id = 'alibaba/wan-3.0';
    const model = {
      id: 'openrouter:video:' + id, upstreamModelId: id, name: 'Test Wan', kind: 'video',
      available: true, inputs: ['text', 'image'], frames: ['first_frame'], rates: [],
      parameterSchema: { duration: { type: 'enum', values: [5] }, resolution: { type: 'enum', values: ['720p'] } },
    };
    const posts: unknown[] = [];
    let paused = false;
    await page.route('**/api/config/openrouter-catalog', route => route.fulfill({
      json: { code: 0, data: { models: [model], sources: [{ kind: 'video', expired: false }] } },
    }));
    await page.route('**/api/effects/precheck', route => route.fulfill({ json: { uploadIntentToken: 'fixture' } }));
    await page.route('**/api/effects/generate', route => {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: { wmTaskId: 'local-video', status: 'pending' } });
    });
    await page.route('**/api/app/projects/*/generations', route => route.fulfill({ json: { items: posts.length ? [{
      id: 'local-video', status: 'processing', modelId: model.id, modelName: model.name, mediaType: 'video',
      prompt: 'Wind in trees', referenceImages: [], referenceVideos: [], createdAt: new Date().toISOString(),
      videoTracking: { paused, progress: 38, retrying: false },
    }] : [] } }));
    await page.route('**/api/effects/status', route => {
      paused = route.request().postDataJSON().paused;
      return route.fulfill({ json: { paused } });
    });
    await page.goto('/' + mode + '/' + projectId);
    if (inline) {
      const picker = page.getByRole('button', { name: 'Choose provider and model' });
      await picker.click();
      await page.getByRole('dialog').getByRole('button', { name: 'OpenRouter', exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(picker).toContainText('OpenRouter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.getByRole('region', { name: 'OpenRouter images' }).getByRole('button', { name: 'Videos' }).click();
    } else {
      await page.getByRole('button', { name: 'OpenRouter videos' }).click();
    }
    const dialog = inline ? page.getByRole('region', { name: 'OpenRouter videos' }) : page.getByRole('dialog');
    if (inline) await dialog.getByText(/Settings and references/).click();
    await expect(dialog.getByLabel('Duration (s)')).toBeVisible();
    await dialog.getByText('Paste MCP draft').click();
    await dialog.getByLabel('Paste MCP draft').fill(JSON.stringify({
      version: 2, projectId, mode: 'video', modelId: model.id, prompt: 'Wind in trees',
      references: [], parameters: { duration: 5, resolution: '720p' },
    }));
    await dialog.getByRole('button', { name: 'Replace form with draft' }).click();
    await expect(dialog.getByLabel('Duration (s)')).toHaveValue('5');
    if (inline) {
      if (mode === 'canvas') {
        await page.getByTitle('Generation node', { exact: true }).click();
        await page.getByRole('menuitem', { name: 'Generate video', exact: true }).click();
        await expect(page.locator('.react-flow__node')).toHaveCount(1);
        await expect.poll(async () => {
          const snapshot = await request.get('/api/app/projects/' + projectId + '/snapshot');
          return (await snapshot.json()).document.cards[0];
        }).toMatchObject({ type: 'video', modelId: model.id, prompt: 'Wind in trees' });
      }
      await dialog.getByRole('button', { name: 'Minimize generation panel' }).click();
      await dialog.getByRole('button', { name: 'Expand generation panel' }).click();
      await expect(dialog.getByLabel('Duration (s)')).toHaveValue('5');
    }
    await expect(dialog.getByLabel('Last frame')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Review request' }).click();
    await expect(dialog.getByText(/Total cost unknown/)).toBeVisible();
    expect(posts).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Confirm paid generation' }).click();
    await expect(dialog.getByText(/38%/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Pause tracking' }).click();
    await expect(dialog.getByText(/Tracking paused/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Resume tracking' }).click();
    await expect(dialog.getByRole('button', { name: 'Pause tracking' })).toBeVisible();
    expect(posts).toEqual([{ confirmed: true, generationIntentToken: 'fixture', generation: {
      projectId, mode: 'video', version: 2, modelId: model.id, prompt: 'Wind in trees', references: [],
      parameters: { duration: 5, resolution: '720p', frames: [] },
    } }]);
  });

  }

  test(`${mode} keeps editing and upscaling separate and confirms only the chosen source`, async ({ page, request }) => {
    const project = await request.post('/api/app/projects', {
      headers: { 'x-beatapi-workspace-request': '1' }, data: { name: 'Video transform QA' },
    });
    const projectId = (await project.json()).id;
    const url = '/api/app/projects/' + projectId + '/assets/';
    const models = ['runway/aleph-2', 'black-forest-labs/flux-video-upscale'].map((id, i) => ({
      id: 'openrouter:video:' + id, name: id, upstreamModelId: id, kind: 'video', available: true,
      inputs: i ? ['video', 'text'] : ['text', 'video', 'image'], videoOperation: i ? 'upscale' : 'edit',
      frames: i ? [] : ['first_frame'], rates: [],
      parameterSchema: i ? { upscale_factor: { type: 'range', min: 1, max: 5 }, creativity: { type: 'enum', values: [0, 1] } }
        : { seed: { type: 'integer' }, aspect_ratio: { type: 'enum', values: ['16:9'] } },
    }));
    await page.route('**/api/config/openrouter-catalog', route => route.fulfill({
      json: { code: 0, data: { models, sources: [{ kind: 'video', expired: false }] } },
    }));
    await page.route('**/api/app/recent-assets**', route => route.fulfill({ json: {
      videos: [{ id: 'clip', filename: 'clip.mp4', publicUrl: url + 'clip', mimeType: 'video/mp4' }],
      images: [{ id: 'guide', filename: 'frame.png', publicUrl: url + 'guide', mimeType: 'image/png' }], audios: [],
    } }));
    const reviews: unknown[] = [];
    const paid: unknown[] = [];
    await page.route('**/api/effects/precheck', route => {
      reviews.push(route.request().postDataJSON().generation);
      return route.fulfill({ json: { uploadIntentToken: 'mock', estimatedCostUsd: '1.12' } });
    });
    await page.route('**/api/effects/generate', route => {
      paid.push(route.request().postDataJSON().generation);
      return route.fulfill({ json: { status: 'pending', wmTaskId: 'local' } });
    });
    await page.goto('/' + mode + '/' + projectId);
    await page.getByRole('button', { name: 'OpenRouter videos' }).click();
    const dialog = page.getByRole('dialog');
    const review = dialog.getByRole('button', { name: 'Review request' });
    await dialog.getByLabel('Operation').selectOption('edit');
    await dialog.getByLabel('Editing instructions').fill('Add fog');
    await expect(review).toBeDisabled();
    await dialog.getByLabel('Source video').selectOption('clip');
    await dialog.getByLabel('First frame').selectOption('guide');
    await review.click();
    await expect(dialog.getByText(/Estimated charge.*1.12/)).toBeVisible();
    expect(reviews[0]).toMatchObject({ modelId: models[0].id, prompt: 'Add fog',
      references: [{ assetId: 'clip', role: 'source' }, { assetId: 'guide', role: 'reference' }] });
    await dialog.getByRole('button', { name: 'Back to editing' }).click();
    await dialog.getByLabel('Operation').selectOption('upscale');
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await dialog.getByLabel('Source video').selectOption('clip');
    await dialog.getByLabel('Upscale mode').selectOption('0');
    await dialog.getByLabel('Scale factor').fill('4');
    await expect(review).toBeDisabled();
    await dialog.getByLabel('Upscale mode').selectOption('1');
    await review.click();
    await expect(dialog.getByText(/Estimated charge.*1.12/)).toBeVisible();
    expect(paid).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Confirm paid generation' }).click();
    await expect.poll(() => paid).toEqual([{ version: 2, projectId, modelId: models[1].id,
      prompt: '', mode: 'video', references: [{ assetId: 'clip', role: 'source' }],
      parameters: { creativity: 1, upscale_factor: 4 } }]);
  });
}
