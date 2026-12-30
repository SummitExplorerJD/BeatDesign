import assert from 'node:assert/strict';
import test from 'node:test';
import { postImages, validateOpenRouterKey } from './client';

const key = 'fixture-only';
const ok = () => Response.json({ data: { usage: 0 } });

test('key validation only reads the fixed endpoint and never follows redirects', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok());
  await validateOpenRouterKey(key);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.ok(options);
  assert.equal(url, 'https://openrouter.ai/api/v1/key');
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer ' + key);
});

test('provider errors discard secret-bearing bodies and never replay rejected keys', async (t) => {
  let status = 400;
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(key, { status, headers: { 'Retry-After': '60' } }));
  for (status of [302, 400, 401, 402, 403, 404, 429, 503]) {
    await assert.rejects(validateOpenRouterKey(key), (error: Error & { status?: number }) => {
      assert.equal(error.status, status);
      assert.doesNotMatch(error.message, /fixture-only/);
      return true;
    });
  }
  assert.equal(fetch.mock.callCount(), 8);
  fetch.mock.mockImplementation(async () => Response.json({ data: { usage: key } }));
  await assert.rejects(validateOpenRouterKey(key), { message: 'invalid_response' });
});

test('transient GET failures retry and cancellation stops before another request', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? new Response(null, { status: 503 }) : ok());
  await validateOpenRouterKey(key);
  await assert.rejects(validateOpenRouterKey(key, AbortSignal.abort()), { message: 'cancelled' });
  assert.equal(calls, 2);
});

test('paid requests never retry after errors, redirects or invalid JSON', async t => {
  let status = 400;
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response(key, { status, headers: { 'Retry-After': '0' } }));
  const responses = [400, 401, 402, 403, 404, 429, 500, 502, 503, 504, 307, 200];
  for (status of responses) {
    await assert.rejects(postImages(key, {
      prompt: 'test', model: 'example/model', response_format: 'b64_json',
      provider: { only: ['fixture'], allow_fallbacks: false },
    }));
  }
  assert.equal(fetch.mock.callCount(), responses.length);
});

test('outstanding requests are bounded and slots are released', async (t) => {
  const gate = Promise.withResolvers<void>();
  t.mock.method(globalThis, 'fetch', async () => { await gate.promise; return ok(); });
  const active = Array.from({ length: 4 }, () => validateOpenRouterKey(key));
  try {
    await assert.rejects(validateOpenRouterKey(key), { message: 'busy' });
  } finally {
    gate.resolve();
    await Promise.all(active);
  }
  await validateOpenRouterKey(key);
});
