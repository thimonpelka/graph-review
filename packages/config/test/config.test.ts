import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ConfigError,
  createMatcher,
  DEFAULT_CONFIG,
  FileClassifier,
  loadComparisonConfig,
  loadConfigAtRevision,
  loadConfigFile,
  parseConfig,
} from '@graph-review/config';
import { GitRepository } from '@graph-review/git';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

const DESIGN_EXAMPLE = `
generated: ["apps/shop-web/generated/**", "**/*.module.scss.d.ts"]
tests: ["**/*.test.tsx", "**/*Tests.cs", "**/*TestHarness.cs"]
entryPoints: ["**/routes/**/page.tsx", "**/Endpoints/*Endpoints.cs"]
layers:
  - { name: page, match: "**/routes/**" }
  - { name: endpoint, match: "**/Endpoints/**" }
  - { name: usecase, match: "**/UseCases/**" }
  - { name: service, match: "**/Services/**" }
  - { name: store, match: "**/*Store.cs" }
bridges:
  - { kind: swagger, client: "apps/shop-web/generated/api/*.ts" }
collapseThreshold: 3
`;

describe('parseConfig', () => {
  it('accepts the documented example', () => {
    const config = parseConfig(DESIGN_EXAMPLE);
    expect(config.layers).toHaveLength(5);
    expect(config.bridges[0]).toEqual({
      kind: 'swagger',
      client: 'apps/shop-web/generated/api/*.ts',
    });
    expect(config.useDefaultPatterns).toBe(true);
  });

  it('fills defaults for empty and partial documents', () => {
    expect(parseConfig('')).toEqual(DEFAULT_CONFIG);
    expect(parseConfig('collapseThreshold: 5')).toEqual({
      ...DEFAULT_CONFIG,
      collapseThreshold: 5,
    });
  });

  it('reports invalid values and unknown keys', () => {
    expect(() => parseConfig('collapseThreshold: 0')).toThrow(ConfigError);
    expect(() => parseConfig('tests: "**/*.ts"')).toThrow(/tests/);
    expect(() => parseConfig('generatd: []')).toThrow(/generatd/);
    expect(() => parseConfig('a: [')).toThrow(/invalid YAML/);
  });

  it('reads the impact block with defaults for missing keys', () => {
    expect(DEFAULT_CONFIG.impact).toEqual({ upstream: 1, downstream: 1, maxFiles: 150 });
    expect(parseConfig('impact: { upstream: 3 }').impact).toEqual({
      upstream: 3,
      downstream: 1,
      maxFiles: 150,
    });
    expect(parseConfig('impact: { downstream: 2, maxFiles: 40 }').impact).toEqual({
      upstream: 1,
      downstream: 2,
      maxFiles: 40,
    });
    expect(() => parseConfig('impact: { upstream: 0 }')).toThrow(/upstream/);
    expect(() => parseConfig('impact: { downstream: 1.5 }')).toThrow(/downstream/);
    expect(() => parseConfig('impact: { maxFiles: -1 }')).toThrow(/maxFiles/);
    expect(() => parseConfig('impact: { depth: 2 }')).toThrow(/depth/);
  });

  it('accepts an optional CSS color per layer', () => {
    const config = parseConfig(`
layers:
  - { name: web, match: "web/**", color: "#4c8bf5" }
  - { name: app, match: "app/**", color: " oklch(70% 0.1 200 / 0.9) " }
  - { name: domain, match: "domain/**" }
`);
    expect(config.layers.map((l) => l.color)).toEqual([
      '#4c8bf5',
      'oklch(70% 0.1 200 / 0.9)',
      undefined,
    ]);
    expect(() => parseConfig('layers: [{ name: a, match: "a/**", color: "" }]')).toThrow(/color/);
    expect(() =>
      parseConfig('layers: [{ name: a, match: "a/**", color: "red; background: url(x)" }]'),
    ).toThrow(/color/);
    expect(() => parseConfig('layers: [{ name: a, match: "a/**", color: "red}" }]')).toThrow(
      /color/,
    );
  });
});

describe('FileClassifier', () => {
  const classifier = new FileClassifier(parseConfig(DESIGN_EXAMPLE));

  it('categorizes by configured and default patterns', () => {
    expect(classifier.categorize('apps/shop-web/generated/api/Client.ts')).toBe('generated');
    expect(classifier.categorize('src/styles/a.module.scss.d.ts')).toBe('generated');
    expect(classifier.categorize('package-lock.json')).toBe('generated');
    expect(classifier.categorize('src/Foo/FooTests.cs')).toBe('test');
    expect(classifier.categorize('src/Foo/FooTestHarness.cs')).toBe('test');
    expect(classifier.categorize('web/src/a.test.ts')).toBe('test');
    expect(classifier.categorize('Api.Tests/Thing.cs')).toBe('test');
    expect(classifier.categorize('src/Foo/Foo.cs')).toBe('source');
  });

  it('matches built-in directory and marker defaults in any casing', () => {
    for (const path of [
      'Api/Models/Generated/Order.cs',
      'Api/GENERATED/Order.cs',
      'web/__Generated__/schema.ts',
      'Api/Order.Generated.cs',
      'Api/Forms/Main.DESIGNER.cs',
      'web/vendor/lib.Min.js',
    ]) {
      expect(classifier.categorize(path), path).toBe('generated');
    }
    for (const path of [
      'Api/Test/Helpers.cs',
      'Api/TESTS/Helpers.cs',
      'web/src/Button.Test.tsx',
      'web/src/Button.SPEC.ts',
      'Api.unittests/Thing.cs',
    ]) {
      expect(classifier.categorize(path), path).toBe('test');
    }
  });

  it('keeps exact case where a looser match would hit ordinary names', () => {
    expect(classifier.categorize('src/Latest.cs')).toBe('source');
    expect(classifier.categorize('src/Contests.cs')).toBe('source');
    expect(classifier.categorize('src/Yarn.Lock')).toBe('source');
  });

  it('keeps configured globs case-sensitive', () => {
    const custom = new FileClassifier(
      parseConfig('useDefaultPatterns: false\ngenerated: ["**/Gen/**"]\ntests: ["**/Specs/**"]'),
    );
    expect(custom.categorize('a/Gen/x.cs')).toBe('generated');
    expect(custom.categorize('a/gen/x.cs')).toBe('source');
    expect(custom.categorize('a/Specs/x.cs')).toBe('test');
    expect(custom.categorize('a/specs/x.cs')).toBe('source');
    expect(custom.categorize('a/Generated/x.cs')).toBe('source');
    const merged = new FileClassifier(parseConfig('generated: ["**/Gen/**"]'));
    expect(merged.categorize('a/gen/x.cs')).toBe('source');
    expect(merged.categorize('a/Generated/x.cs')).toBe('generated');
  });

  it('detects generated headers', () => {
    expect(classifier.categorize('src/X.cs', '// <auto-generated>\n// tool\n')).toBe('generated');
    expect(classifier.categorize('src/x.ts', '/* @generated */')).toBe('generated');
    expect(classifier.categorize('src/x.ts', 'export {}')).toBe('source');
  });

  it('can disable built-in patterns', () => {
    const strict = new FileClassifier(parseConfig('useDefaultPatterns: false'));
    expect(strict.categorize('src/a.test.ts')).toBe('source');
  });

  it('answers entry point and layer questions', () => {
    expect(classifier.isEntryPoint('apps/web/src/routes/cards/page.tsx')).toBe(true);
    expect(classifier.isEntryPoint('Api/Endpoints/CardEndpoints.cs')).toBe(true);
    expect(classifier.isEntryPoint('Api/Services/CardService.cs')).toBe(false);
    expect(classifier.layerOf('Api/Services/CardService.cs')).toBe('service');
    expect(classifier.layerOf('Api/Data/CardStore.cs')).toBe('store');
    expect(classifier.layerOf('README.md')).toBeNull();
  });

  it('matches slash-less patterns at any depth and normalizes backslashes', () => {
    const match = createMatcher(['*.snap']);
    expect(match('a/b/c.snap')).toBe(true);
    expect(match('a\\b\\c.snap')).toBe(true);
    expect(match('a/b/c.snapx')).toBe(false);
  });
});

describe('loadConfigAtRevision', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  let base: string;
  let head: string;
  let broken: string;

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    base = fixture.write('.graphrev.yml', 'collapseThreshold: 7\n').commit('base');
    head = fixture.write('.graphrev.yml', 'collapseThreshold: 2\n').commit('head');
    broken = fixture.write('.graphrev.yml', 'collapseThreshold: nope\n').commit('broken');
    repo = await GitRepository.open(fixture.root);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  it('reads the config from the requested revision', async () => {
    expect((await loadConfigAtRevision(repo, base)).config.collapseThreshold).toBe(7);
    const loaded = await loadConfigAtRevision(repo, head);
    expect(loaded).toMatchObject({ source: `${head}:.graphrev.yml`, error: null });
    expect(loaded.config.collapseThreshold).toBe(2);
  });

  it('reads the pre-rename .graph-review.yml when no .graphrev.yml is present', async () => {
    const legacyFixture = FixtureRepo.create();
    const rev = legacyFixture.write('.graph-review.yml', 'collapseThreshold: 5\n').commit('legacy');
    const legacyRepo = await GitRepository.open(legacyFixture.root);
    try {
      const loaded = await loadConfigAtRevision(legacyRepo, rev);
      expect(loaded).toMatchObject({ source: `${rev}:.graph-review.yml`, error: null });
      expect(loaded.config.collapseThreshold).toBe(5);
    } finally {
      await legacyRepo.dispose();
      legacyFixture.cleanup();
    }
  });

  it('prefers .graphrev.yml over the pre-rename .graph-review.yml', async () => {
    const bothFixture = FixtureRepo.create();
    bothFixture.write('.graph-review.yml', 'collapseThreshold: 5\n');
    const rev = bothFixture.write('.graphrev.yml', 'collapseThreshold: 9\n').commit('both');
    const bothRepo = await GitRepository.open(bothFixture.root);
    try {
      const loaded = await loadConfigAtRevision(bothRepo, rev);
      expect(loaded).toMatchObject({ source: `${rev}:.graphrev.yml` });
      expect(loaded.config.collapseThreshold).toBe(9);
    } finally {
      await bothRepo.dispose();
      bothFixture.cleanup();
    }
  });

  it('falls back to defaults when the file is missing or invalid', async () => {
    const empty = await repo.emptyTree();
    expect(await loadConfigAtRevision(repo, empty)).toEqual({
      config: DEFAULT_CONFIG,
      source: null,
      error: null,
      fallback: false,
    });
    const invalid = await loadConfigAtRevision(repo, broken);
    expect(invalid.config).toEqual(DEFAULT_CONFIG);
    expect(invalid.error).toMatch(/collapseThreshold/);
  });

  it('loads a local config file instead of the repository one', async () => {
    const path = join(fixture.root, 'local.yml');
    writeFileSync(path, 'contextDepth: 2\n');
    expect(await loadConfigFile(path)).toEqual({
      config: { ...DEFAULT_CONFIG, contextDepth: 2 },
      source: path,
      error: null,
      fallback: false,
    });
    writeFileSync(path, 'contextDepth: -1\n');
    expect((await loadConfigFile(path)).error).toMatch(/contextDepth/);
  });
});

describe('loadComparisonConfig', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  let without: string;
  let committed: string;

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    without = fixture.write('README.md', 'x\n').commit('no config');
    committed = fixture.write('.graphrev.yml', 'collapseThreshold: 7\n').commit('config');
    repo = await GitRepository.open(fixture.root);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  it('prefers the config committed at the base revision', async () => {
    fixture.write('.graphrev.yml', 'collapseThreshold: 2\n');
    expect(await loadComparisonConfig(repo, committed)).toMatchObject({
      source: `${committed}:.graphrev.yml`,
      fallback: false,
      config: { collapseThreshold: 7 },
    });
  });

  it('falls back to the working-tree file when the base has none', async () => {
    fixture.write('.graphrev.yml', 'collapseThreshold: 2\n');
    expect(await loadComparisonConfig(repo, without)).toMatchObject({
      source: join(repo.root, '.graphrev.yml'),
      error: null,
      fallback: true,
      config: { collapseThreshold: 2 },
    });
    fixture.write('.graphrev.yml', 'collapseThreshold: nope\n');
    expect(await loadComparisonConfig(repo, without)).toMatchObject({
      fallback: true,
      error: expect.stringMatching(/collapseThreshold/),
      config: DEFAULT_CONFIG,
    });
  });

  it('uses the defaults when neither has one', async () => {
    rmSync(join(fixture.root, '.graphrev.yml'));
    expect(await loadComparisonConfig(repo, without)).toEqual({
      config: DEFAULT_CONFIG,
      source: null,
      error: null,
      fallback: false,
    });
  });
});
