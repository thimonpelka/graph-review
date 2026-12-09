// Publishes every package to npm in dependency order.
//
// The internal @graph-review/* packages pin each other at an exact version, so
// a consumer's `npm install graphrev` only resolves if ALL of them exist on the
// registry at that version. This script publishes them together and stages the
// repo README + LICENSE into each package first (npm ships those files but they
// live at the monorepo root, so each package would otherwise publish bare).
//
// It is idempotent: a package whose exact version is already on the registry is
// skipped, so a partial/failed run can simply be re-run.
//
//   node scripts/publish.mjs            # real publish
//   node scripts/publish.mjs --dry-run  # pack only, nothing is uploaded

import { execFileSync } from 'node:child_process';
import { readFileSync, copyFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');

// Dependency order: a directory appears after everything it depends on.
const dirs = ['core', 'store', 'git', 'config', 'github', 'analyzers', 'web', 'server', 'cli'];

const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });
const manifest = (dir) => JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8'));

/** True if this exact name@version is already published. */
function alreadyPublished(name, version) {
  try {
    const out = execFileSync('npm', ['view', `${name}@${version}`, 'version'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.toString().trim() !== '';
  } catch {
    return false; // 404: not published yet
  }
}

console.log('Building...');
run('npm', ['run', 'build']);

// Stage README + LICENSE into each package dir so they ship in the tarball.
const staged = [];
for (const dir of dirs) {
  for (const file of ['README.md', 'LICENSE']) {
    const dest = join(root, 'packages', dir, file);
    copyFileSync(join(root, file), dest);
    staged.push(dest);
  }
}

try {
  for (const dir of dirs) {
    const { name, version, private: isPrivate } = manifest(dir);
    if (isPrivate) continue;
    // Applies in dry-run too: `npm publish --dry-run` still contacts the
    // registry and errors on an already-published version.
    if (alreadyPublished(name, version)) {
      console.log(`\n=== skipping ${name}@${version} (already published) ===`);
      continue;
    }
    console.log(`\n=== publishing ${name}@${version} ===`);
    const args = ['publish', '-w', `packages/${dir}`];
    if (dryRun) args.push('--dry-run');
    run('npm', args);
  }
} finally {
  for (const dest of staged) rmSync(dest, { force: true });
}

console.log(dryRun ? '\nDry run complete.' : '\nPublished all packages.');
