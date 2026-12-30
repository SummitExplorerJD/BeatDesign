import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

try {
  await access('.output/server/index.mjs');
} catch {
  throw new Error('Browser/MCP checks require a production build. Run pnpm build first.');
}
const directory = await mkdtemp(join(tmpdir(), 'beatdesign-e2e-'));
const env = { ...process.env, BEATDESIGN_DATA_DIR: directory, NITRO_HOST: '127.0.0.1', NITRO_PORT: '3042', BEATDESIGN_MCP_HTTP_PORT: '3043', BEATDESIGN_MCP_TOKEN: 'e2e-local-only' };
// Windows cannot execute a pnpm.cmd shim as a native executable. Invoke the
// same local Drizzle CLI directly, always against this run's empty data root.
execFileSync(process.execPath, [
  join(process.cwd(), 'node_modules', 'drizzle-kit', 'bin.cjs'),
  'push', '--config=drizzle.config.ts',
], { env, stdio: 'inherit' });
const children = [
  // Exercise the distributed workspace rather than Vite's HMR/error overlay.
  spawn(process.execPath, ['.output/server/index.mjs'], { env, stdio: 'inherit' }),
  spawn(process.execPath, ['--import', 'tsx', 'scripts/mcp-server.ts', '--http'], { env, stdio: 'inherit' }),
];
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
};
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
for (const child of children) child.once('exit', stop);
await Promise.all(children.map((child) => new Promise((resolve) => child.once('exit', resolve))));
await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
