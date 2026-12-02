// Development loop: incremental tsc, auto-restarting API server, and Vite with HMR.
// Usage: npm run dev -- --repo <path> --pr <n>   (any graph-review comparison flags)
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const apiPort = process.env.GRAPH_REVIEW_API_PORT ?? '4517';
const cliArgs = process.argv.slice(2);
const tsc = 'node_modules/typescript/bin/tsc';

if (cliArgs.length === 0) {
  console.error(
    'usage: npm run dev -- [--repo <path>] --pr <n> | --base <ref> --head <ref> | --commits <list>',
  );
  process.exit(2);
}

const initial = spawnSync(process.execPath, [tsc, '-b'], { cwd: root, stdio: 'inherit' });
if (initial.status !== 0) process.exit(initial.status ?? 1);

const children = [
  spawn(process.execPath, [tsc, '-b', '--watch', '--preserveWatchOutput'], {
    cwd: root,
    stdio: 'inherit',
  }),
  spawn(
    process.execPath,
    ['--watch', 'packages/cli/dist/bin.js', '--port', apiPort, '--no-open', ...cliArgs],
    { cwd: root, stdio: 'inherit' },
  ),
  spawn(process.execPath, ['../../node_modules/vite/bin/vite.js', '--open'], {
    cwd: `${root}packages/web`,
    stdio: 'inherit',
    env: { ...process.env, GRAPH_REVIEW_API_PORT: apiPort },
  }),
];

const stop = () => {
  for (const child of children) child.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) {
  child.on('exit', (code) => {
    if (code) stop();
  });
}
