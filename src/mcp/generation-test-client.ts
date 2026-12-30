import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

// Capture the local transport before the provider fetch mock is installed.
export async function generationTestClient(t: TestContext) {
  const local = globalThis.fetch;
  const { startBeatDesignMcpHttpServer } = await import('./http-server');
  const server = await startBeatDesignMcpHttpServer({ host: '127.0.0.1', port: 0, token: 'fixture-only' });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  let id = 0;
  return async (tool: string, args: object, expectError = false) => {
    const response = await local('http://127.0.0.1:' + address.port + '/mcp', {
      method: 'POST',
      // A synchronous restart probe can outlive idle keep-alive sockets.
      headers: { connection: 'close', authorization: 'Bearer fixture-only', accept: 'application/json, text/event-stream',
        'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call',
        params: { name: 'bdesign_generation_' + tool, arguments: args } }),
    });
    const raw = await response.text();
    assert.doesNotMatch(raw, /private-fixture|other-fixture|simulated-key|unrelated-key|pollingUrl|contentUrl|uploadIntentToken|adapterInput|hidden\.example/);
    const line = raw.split('\n').find(s => s.startsWith('data: '));
    assert.ok(line, raw);
    const { result, error } = JSON.parse(line.slice(6));
    assert.equal(Boolean(error || result?.isError), expectError, raw.slice(0, 350));
    return expectError ? raw : result.structuredContent.result;
  };
}
