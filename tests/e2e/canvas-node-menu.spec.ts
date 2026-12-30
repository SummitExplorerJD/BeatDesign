import { expect, test } from '@playwright/test';

test.use({ locale: 'en-US' });

test('Canvas menus use OpenRouter and pass the connected local asset to review', async ({ page, request }) => {
  const headers = { 'x-beatapi-workspace-request': '1' };
  const { id } = await (await request.post('/api/app/projects', {
    headers, data: { name: 'Node menu QA' },
  })).json();
  const video = 'alibaba/wan-3.0';
  const image = 'black-forest-labs/flux.2-klein-4b';
  const models = [image, video, 'runway/aleph-2', 'black-forest-labs/flux-video-upscale'].map((slug, i) => ({
    id: 'openrouter:' + (i ? 'video:' : 'image:') + slug, upstreamModelId: slug, name: slug,
    kind: i ? 'video' : 'image', inputs: i > 1 ? ['text', 'video'] : ['text', 'image'],
    videoOperation: [undefined, 'generate', 'edit', 'upscale'][i],
    frames: [], rates: [], parameterSchema: i === 1 ? {
      duration: { type: 'enum', values: [5] }, resolution: { type: 'enum', values: ['720p'] },
    } : {}, available: true, required: [],
    referenceSchema: { image: { references: { type: 'integer', min: 0, max: 4 } } },
  }));
  await page.route('**/api/config/openrouter-catalog', route => route.fulfill({ json: { code: 0,
    data: route.request().postDataJSON().action === 'prices' ? {
      snapshot: { data: { endpoints: [{ provider_name: 'Demo', provider_tag: 'fixture',
        supported_parameters: { input_references: { type: 'range', max: 4 } } }] } },
    } : { models, sources: [] },
  } }));
  const reviews: unknown[] = [];
  const paid: string[] = [];
  await page.route('**/api/effects/precheck', route => {
    reviews.push(route.request().postDataJSON().generation);
    return route.fulfill({ json: { uploadIntentToken: 'demo' } });
  });
  await page.route('**/api/effects/generate', route => {
    paid.push(route.request().url());
    return route.abort();
  });
  await page.goto('/canvas/' + id);
  const add = page.getByRole('button', { name: 'Generation node', exact: true });
  const option = (name: string) => page.getByRole('menuitem', { name, exact: true });
  await add.click();
  await expect(page.getByRole('menuitem', { name: /Upscale video/ })).toBeDisabled();
  await expect(option('Analyze video')).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Choose provider and model' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'OpenRouter', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Minimize generation panel' }).click();
  await add.click();
  await expect(option('Edit image')).toBeEnabled();
  await expect(page.getByRole('menuitem', { name: /Analyze video/ })).toBeDisabled();
  await page.screenshot({ path: 'test-results/canvas-node-menu.png', animations: 'disabled' });
  const chooser = page.waitForEvent('filechooser');
  await option('Import image, video or audio').click();
  await (await chooser).setFiles('public/logo.png');
  const cards = async () => (await (await request.get('/api/app/projects/' + id + '/snapshot')).json()).document.cards;
  await expect.poll(async () => (await cards()).length).toBe(1);
  const [asset] = await cards();
  await page.locator('.react-flow__node').first().hover();
  await page.locator('[data-canvas-port="output"]').first().click();
  await page.getByRole('button', { name: 'Video Generation Card', exact: true }).click();
  const panel = page.getByRole('region', { name: 'OpenRouter videos' });
  await expect(panel.getByLabel('Video model')).toHaveValue(video);
  await expect.poll(cards).toEqual(expect.arrayContaining([
    expect.objectContaining({ modelId: models[1].id, referenceCardIds: [asset.id] }),
  ]));
  await panel.getByLabel('Describe the video').fill('Slow pan');
  await panel.getByLabel('Duration (s)').selectOption('5');
  await panel.getByLabel('Resolution').selectOption('720p');
  await panel.getByRole('button', { name: 'Review request' }).click();
  await expect.poll(() => reviews).toEqual([expect.objectContaining({
    modelId: models[1].id, references: [{ assetId: asset.assetId, role: 'reference' }],
  })]);
  await panel.getByRole('button', { name: 'Back to editing' }).click();
  for (const [name, operation] of [['Edit video', 'edit'], ['Upscale video', 'upscale']]) {
    await add.click();
    await option(name).click();
    await expect(panel.getByLabel('Operation')).toHaveValue(operation);
  }
  expect(paid).toEqual([]);
});

test('BeatAPI analysis is a local video draft and the menu explains selection requirements', async ({ page, request }) => {
  const { id } = await (await request.post('/api/app/projects', {
    headers: { 'x-beatapi-workspace-request': '1' }, data: { name: 'Analysis QA' },
  })).json();
  const calls: string[] = [];
  await page.route('**/api/effects/**', route => {
    if (route.request().method() === 'GET') return route.continue();
    calls.push(route.request().url());
    return route.abort();
  });
  await page.goto('/es/canvas/' + id);
  await page.getByRole('button', { name: 'Nodo de generación', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Añadir a la línea de tiempo/ })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: /Continuar desde el último fotograma/ })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Analizar video', exact: true }).click();
  await expect.poll(async () => {
    const snapshot = await request.get('/api/app/projects/' + id + '/snapshot');
    return (await snapshot.json()).document.cards;
  }).toMatchObject([{ type: 'video', kind: 'generation', generationMode: 'analysis' }]);
  expect(calls).toEqual([]);
});

test('dragging into an existing OpenRouter image draft pins a project image', async ({ page, request }) => {
  const { id } = await (await request.post('/api/app/projects', {
    headers: { 'x-beatapi-workspace-request': '1' }, data: { name: 'Drag reference QA' },
  })).json();
  const slug = 'black-forest-labs/flux.2-klein-4b';
  const model = { id: 'openrouter:image:' + slug, upstreamModelId: slug, name: 'Demo Klein',
    kind: 'image', inputs: ['text', 'image'], available: true, required: [], frames: [],
    parameterSchema: {}, rates: [], referenceSchema: { image: { references: { min: 0, max: 4 } } } };
  await page.route('**/api/config/openrouter-catalog', route => route.fulfill({ json: { code: 0,
    data: route.request().postDataJSON().action === 'prices' ? {
      snapshot: { data: { endpoints: [{ provider_name: 'Demo', provider_tag: 'fixture',
        supported_parameters: { input_references: { type: 'range', max: 4 } } }] } },
    } : { models: [model], sources: [] },
  } }));
  const calls: unknown[] = [];
  await page.route('**/api/effects/**', route => {
    if (route.request().method() === 'GET') return route.continue();
    calls.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.goto('/canvas/' + id);
  await page.getByRole('button', { name: 'Choose provider and model' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'OpenRouter', exact: true }).click();
  await page.keyboard.press('Escape');
  const minimize = page.getByRole('button', { name: 'Minimize generation panel' });
  await minimize.click();
  const add = page.getByRole('button', { name: 'Generation node', exact: true });
  await add.click();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import image, video or audio' }).click();
  await (await picker).setFiles('public/logo.png');
  const cards = async () => (await (await request.get('/api/app/projects/' + id + '/snapshot')).json()).document.cards;
  await expect.poll(async () => (await cards()).length).toBe(1);
  const [source] = await cards();
  await page.mouse.click(1000, 280, { button: 'right' });
  await expect(page.getByRole('button', { name: 'Image Generation Card', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.dblclick(1000, 280);
  await expect(page.getByRole('button', { name: 'Image Generation Card', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Image Generation Card', exact: true }).click();
  await expect.poll(async () => (await cards()).length).toBe(2);
  const target = (await cards()).find((card: { kind: string }) => card.kind === 'generation');
  expect(target.referenceCardIds).toEqual([]);
  await minimize.click();
  const from = page.locator(`.react-flow__node[data-id="${source.id}"]`);
  const to = page.locator(`.react-flow__node[data-id="${target.id}"]`);
  await from.click();
  const port = page.locator('[data-canvas-port="output"]').first();
  await expect(port).toBeVisible();
  const box = (await to.boundingBox())!;
  await port.hover();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(cards).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: target.id, modelId: model.id, referenceCardIds: [source.id] }),
  ]));
  await page.getByLabel('Provider endpoint').selectOption('fixture');
  await expect(page.getByRole('region', { name: 'OpenRouter images' }).getByRole('button', { pressed: true })
    .filter({ has: page.locator('img') })).toHaveCount(1);
  expect(calls).toEqual([]);
});

test('audio imports as a local asset and can create a timeline node', async ({ page, request }) => {
  const { id } = await (await request.post('/api/app/projects', {
    headers: { 'x-beatapi-workspace-request': '1' }, data: { name: 'Audio QA' },
  })).json();
  await page.goto('/canvas/' + id);
  const add = page.getByRole('button', { name: 'Generation node', exact: true });
  await add.click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import image, video or audio' }).click();
  const wav = Buffer.alloc(16044);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(16000, 40);
  await (await chooser).setFiles({ name: 'silence.wav', mimeType: 'audio/wav', buffer: wav });
  const cards = async () => (await (await request.get('/api/app/projects/' + id + '/snapshot')).json()).document.cards;
  await expect.poll(cards).toMatchObject([{ type: 'audio', kind: 'asset' }]);
  await add.click();
  await page.getByRole('menuitem', { name: 'Add to timeline', exact: true }).click();
  await expect.poll(cards).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'timeline' })]));
});
