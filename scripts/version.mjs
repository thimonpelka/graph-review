// Sets every package to the same version and rewrites the internal
// @graph-review/* dependency pins to match. The packages pin each other at an
// exact version, so they must always move in lockstep.
//
//   node scripts/version.mjs 0.2.0
//
// Then commit, tag `v0.2.0`, and push the tag — the release workflow publishes.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];

if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('Usage: node scripts/version.mjs <version>  (e.g. 0.2.0)');
  process.exit(1);
}

const manifests = [
  join(root, 'package.json'),
  ...readdirSync(join(root, 'packages')).map((d) => join(root, 'packages', d, 'package.json')),
];

for (const path of manifests) {
  const p = JSON.parse(readFileSync(path, 'utf8'));
  if (p.version) p.version = version;
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = p[field];
    if (!deps) continue;
    for (const name of Object.keys(deps)) {
      if (name.startsWith('@graph-review/')) deps[name] = version;
    }
  }
  writeFileSync(path, JSON.stringify(p, null, 2) + '\n');
}

console.log(`Set all packages to ${version}. Syncing lockfile...`);
execFileSync('npm', ['install', '--package-lock-only'], { cwd: root, stdio: 'inherit' });

console.log(`\nDone. Next:\n  git commit -am "Release v${version}"\n  git tag v${version}\n  git push && git push origin v${version}`);
