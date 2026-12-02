import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const packagesDir = fileURLToPath(new URL('./packages/', import.meta.url));
const testedPackages = ['git', 'config', 'server', 'cli', 'web'];

export default defineConfig({
  resolve: {
    // Tests run against sources, so no build is needed first.
    alias: [
      {
        find: /^@review-tool\/core\/protocol$/,
        replacement: `${packagesDir}core/src/protocol/index.ts`,
      },
      {
        find: /^@review-tool\/(core|git|config|github|server)$/,
        replacement: `${packagesDir}$1/src/index.ts`,
      },
    ],
  },
  test: {
    projects: testedPackages.map((name) => ({
      extends: true,
      test: { name, include: [`packages/${name}/test/**/*.test.{ts,tsx}`], testTimeout: 30_000 },
    })),
  },
});
