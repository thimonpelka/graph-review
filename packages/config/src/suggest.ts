import type { GitRepository } from '@graph-review/git';
import {
  createDefaultsMatcher,
  createMatcher,
  DEFAULT_GENERATED_PATTERNS,
  DEFAULT_TEST_PATTERNS,
} from './classify.js';

export interface RepoFile {
  path: string;
  size: number;
}

/** A suggested glob and how many files of the inspected revision it matches. */
export interface SuggestedPattern {
  pattern: string;
  files: number;
}

export interface SuggestedLayer {
  name: string;
  match: string[];
  files: number;
}

export interface SuggestedBridge {
  kind: 'swagger';
  client: string[];
  /** Generated OpenAPI clients found. */
  files: number;
}

export interface ConfigSuggestion {
  /** Files in the inspected revision. */
  fileCount: number;
  /** Patterns beyond the built-in defaults, which stay active. */
  generated: SuggestedPattern[];
  tests: SuggestedPattern[];
  entryPoints: SuggestedPattern[];
  layers: SuggestedLayer[];
  bridges: SuggestedBridge[];
}

/** Generated-file names that the built-in patterns miss; checked against the repository. */
const GENERATED_CANDIDATES = [
  '**/*.module.scss.d.ts',
  '**/*.module.css.d.ts',
  '**/*.module.less.d.ts',
  '**/*.pb.go',
  '**/*_pb2.py',
];

const TEST_CANDIDATES = [
  '**/*TestHarness.cs',
  '**/*Fixture.cs',
  '**/*.Test/**',
  '**/*.Specs/**',
  '**/*.cy.ts',
  '**/*.cy.tsx',
  '**/*.e2e.ts',
  '**/e2e/**',
  '**/cypress/**',
  '**/__fixtures__/**',
];

interface NamingConvention {
  test: RegExp;
  /** Glob for the file name; fixed names (`page.tsx`) are used as is when only one occurs. */
  glob: string;
  fixed: boolean;
}

/** File-name conventions of entry points (pages, route handlers, HTTP endpoints). */
const PAGE: NamingConvention = { test: /^page\.[jt]sx?$/, glob: 'page.*', fixed: true };
const ENTRY_POINT_NAMES: readonly NamingConvention[] = [
  PAGE,
  { test: /^route\.[jt]s$/, glob: 'route.*', fixed: true },
  { test: /^[A-Za-z0-9]+Endpoints\.cs$/, glob: '*Endpoints.cs', fixed: false },
  { test: /^[A-Za-z0-9]+Controller\.cs$/, glob: '*Controller.cs', fixed: false },
];

/** Directory and file conventions per layer, outermost (callers) first. */
const LAYERS: readonly { name: string; directories: string[]; files: string[] }[] = [
  { name: 'endpoint', directories: ['endpoints', 'controllers'], files: [] },
  { name: 'usecase', directories: ['usecases'], files: [] },
  { name: 'service', directories: ['services'], files: [] },
  {
    name: 'store',
    directories: ['stores', 'repositories'],
    files: ['**/*Store.cs', '**/*Repository.cs'],
  },
];

/** A layer needs this many files before it is worth a column band. */
const MIN_LAYER_FILES = 3;
/** A parent directory shared by this share of entry points narrows the glob (outliers dropped). */
const DOMINANT_SHARE = 0.9;
const MAX_CLIENT_BYTES = 8 * 1024 * 1024;
const OPENAPI_PATHS = /export\s+interface\s+paths\s*\{/;
const CLIENT_NAME = /api|schema|swagger|openapi/i;
const GENERATED_DIRECTORY = /^_*generated_*$/i;

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Inspects a revision's file list (and the content of likely OpenAPI clients) and suggests
 * `.graph-review.yml` settings. Only patterns that match files of the revision are suggested.
 */
export async function suggestConfig(
  files: readonly RepoFile[],
  readText: (path: string) => Promise<string | null>,
): Promise<ConfigSuggestion> {
  const paths = files.map((f) => f.path);
  const isDefaultGenerated = createDefaultsMatcher(DEFAULT_GENERATED_PATTERNS);
  const isDefaultTest = createDefaultsMatcher(DEFAULT_TEST_PATTERNS);

  const generated = [
    ...generatedDirectories(paths.filter((p) => !isDefaultGenerated(p))),
    ...matching(
      GENERATED_CANDIDATES,
      paths.filter((p) => !isDefaultGenerated(p)),
    ),
  ];
  const isGenerated = createDefaultsMatcher(
    DEFAULT_GENERATED_PATTERNS,
    generated.map((g) => g.pattern),
  );
  const tests = matching(
    TEST_CANDIDATES,
    paths.filter((p) => !isDefaultTest(p) && !isGenerated(p)),
  );
  const isTest = createDefaultsMatcher(
    DEFAULT_TEST_PATTERNS,
    tests.map((t) => t.pattern),
  );
  const sources = paths.filter((p) => !isGenerated(p) && !isTest(p));

  const entryPoints = ENTRY_POINT_NAMES.flatMap((name) => {
    const found = sources.filter((p) => name.test.test(baseName(p)));
    return found.length > 0 ? [entryPointPattern(found, name)] : [];
  });
  const pages = sources.filter((p) => PAGE.test.test(baseName(p)));
  const pageRoot = commonDirectory(pages);
  const layers: SuggestedLayer[] = [];
  if (pageRoot) {
    const match = `${pageRoot}/**`;
    layers.push({ name: 'page', match: [match], files: count(sources, [match]) });
  }
  for (const layer of LAYERS) {
    const match = [
      ...layer.directories.flatMap((name) => directoryGlob(sources, name)),
      ...matching(layer.files, sources).map((m) => m.pattern),
    ];
    const files = count(sources, match);
    if (files >= MIN_LAYER_FILES) layers.push({ name: layer.name, match, files });
  }

  return {
    fileCount: files.length,
    generated,
    tests,
    entryPoints,
    layers,
    bridges: await swaggerBridges(files, isGenerated, readText),
  };
}

/** {@link suggestConfig} for a revision of a repository, read from the object database. */
export async function suggestConfigAt(repo: GitRepository, rev: string): Promise<ConfigSuggestion> {
  const tree = await repo.listTree(rev);
  return suggestConfig(tree, (path) => repo.readText(rev, path));
}

function count(paths: readonly string[], patterns: readonly string[]): number {
  const isMatch = createMatcher(patterns);
  return paths.filter((p) => isMatch(p)).length;
}

function matching(patterns: readonly string[], paths: readonly string[]): SuggestedPattern[] {
  return patterns
    .map((pattern) => ({ pattern, files: count(paths, [pattern]) }))
    .filter((p) => p.files > 0);
}

/**
 * `_generated`-style directory names the defaults (`generated/`, `__generated__/` in any casing)
 * do not cover; only paths outside the defaults are passed in.
 */
function generatedDirectories(paths: readonly string[]): SuggestedPattern[] {
  const names = new Set<string>();
  for (const path of paths) {
    for (const segment of dirOf(path).split('/')) {
      if (GENERATED_DIRECTORY.test(segment)) names.add(segment);
    }
  }
  return matching(
    [...names].sort().map((name) => `**/${name}/**`),
    paths,
  );
}

/** The most frequent spelling of a directory name (case-insensitive) among the paths. */
function directoryGlob(paths: readonly string[], lowerName: string): string[] {
  const spellings = new Map<string, number>();
  for (const path of paths) {
    for (const segment of dirOf(path).split('/')) {
      if (segment.toLowerCase() === lowerName)
        spellings.set(segment, (spellings.get(segment) ?? 0) + 1);
    }
  }
  const best = [...spellings].sort((a, b) => b[1] - a[1])[0];
  return best ? [`**/${best[0]}/**`] : [];
}

function commonDirectory(paths: readonly string[]): string {
  const [first, ...rest] = paths.map((p) => dirOf(p).split('/'));
  if (!first) return '';
  let length = first.length;
  for (const parts of rest) {
    let i = 0;
    while (i < length && parts[i] === first[i]) i++;
    length = i;
  }
  return first.slice(0, length).join('/');
}

/**
 * The narrowest glob for entry points of one naming convention: their common directory, the
 * parent directory name most of them share, and the file-name shape.
 */
function entryPointPattern(paths: readonly string[], name: NamingConvention): SuggestedPattern {
  const names = new Set(paths.map(baseName));
  const fileName = name.fixed && names.size === 1 ? [...names][0] : name.glob;
  const parents = new Map<string, number>();
  for (const path of paths) {
    const parent = baseName(dirOf(path));
    parents.set(parent, (parents.get(parent) ?? 0) + 1);
  }
  const [parent, shared = 0] = [...parents].sort((a, b) => b[1] - a[1])[0] ?? [];
  const scoped = parent && shared >= paths.length * DOMINANT_SHARE ? parent : null;
  const root = commonDirectory(paths);
  let pattern: string;
  if (scoped && (root === scoped || root.endsWith(`/${scoped}`))) pattern = `${root}/${fileName}`;
  else if (scoped) pattern = `${root ? `${root}/` : ''}**/${scoped}/${fileName}`;
  else pattern = `${root ? `${root}/` : ''}**/${fileName}`;
  return { pattern, files: count(paths, [pattern]) };
}

/** openapi-typescript clients (`export interface paths`), as globs per directory. */
async function swaggerBridges(
  files: readonly RepoFile[],
  isGenerated: (path: string) => boolean,
  readText: (path: string) => Promise<string | null>,
): Promise<SuggestedBridge[]> {
  const scripts = files.filter((f) => f.path.endsWith('.ts'));
  const clients: string[] = [];
  for (const file of scripts) {
    if (file.size > MAX_CLIENT_BYTES) continue;
    if (!isGenerated(file.path) && !CLIENT_NAME.test(baseName(file.path))) continue;
    const text = await readText(file.path);
    if (text && OPENAPI_PATHS.test(text)) clients.push(file.path);
  }
  if (clients.length === 0) return [];
  const client: string[] = [];
  for (const directory of [...new Set(clients.map(dirOf))].sort()) {
    const inDirectory = scripts.filter((f) => dirOf(f.path) === directory).map((f) => f.path);
    const found = clients.filter((p) => dirOf(p) === directory);
    if (found.length === inDirectory.length && found.length > 1) {
      client.push(`${directory ? `${directory}/` : ''}*.ts`);
    } else client.push(...found);
  }
  return [{ kind: 'swagger', client, files: clients.length }];
}

const quote = (value: string) => JSON.stringify(value);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function list(key: string, intro: string, items: readonly SuggestedPattern[]): string[] {
  const lines = [`# ${intro}`];
  if (items.length === 0) return [...lines, `${key}: []  # nothing found beyond the defaults`];
  lines.push(`${key}:`);
  for (const item of items)
    lines.push(`  - ${quote(item.pattern)}  # ${plural(item.files, 'file')}`);
  return lines;
}

/** Renders a suggestion as a commented `.graph-review.yml`. */
export function renderConfigSuggestion(suggestion: ConfigSuggestion): string {
  const lines = [
    `# Suggested by \`graph-review init\` from ${plural(suggestion.fileCount, 'file')}. Review it and`,
    '# commit it: graph-review reads .graph-review.yml from the base revision of each comparison.',
    '# Counts are files matched when this was generated. All keys are optional.',
    '',
    '# Built-in generated/test patterns (Generated/ dirs in any casing, *.g.cs, lock files,',
    '# <auto-generated> headers, *.test.*, *Tests.cs, Test/ and *.Tests/ dirs, ...) stay active.',
    'useDefaultPatterns: true',
    '',
    ...list(
      'generated',
      'Generated files: greyed out, outside the call flow, can be marked viewed in bulk.',
      suggestion.generated,
    ),
    '',
    ...list(
      'tests',
      'Tests: grouped beside the flow, pinned to the code they test.',
      suggestion.tests,
    ),
    '',
    ...list(
      'entryPoints',
      'Entry points start the flow in the leftmost column even when something calls them.',
      suggestion.entryPoints,
    ),
    '',
    '# Layers order the flow columns left to right; a file takes the first layer it matches.',
  ];
  if (suggestion.layers.length === 0) lines.push('layers: []  # no layered structure found');
  else {
    lines.push('layers:');
    for (const layer of suggestion.layers) {
      const match =
        layer.match.length === 1
          ? quote(layer.match[0] ?? '')
          : `[${layer.match.map(quote).join(', ')}]`;
      lines.push(`  - { name: ${layer.name}, match: ${match} }  # ${plural(layer.files, 'file')}`);
    }
  }
  lines.push('', '# Bridges link generated API clients to the server endpoints they call.');
  if (suggestion.bridges.length === 0) lines.push('bridges: []  # no OpenAPI client found');
  else {
    lines.push('bridges:');
    for (const bridge of suggestion.bridges) {
      const client =
        bridge.client.length === 1
          ? quote(bridge.client[0] ?? '')
          : `[${bridge.client.map(quote).join(', ')}]`;
      lines.push(
        `  - { kind: ${bridge.kind}, client: ${client} }  # ${plural(bridge.files, 'OpenAPI client')}`,
      );
    }
  }
  lines.push(
    '',
    '# Chains of more unchanged files than this between changed files collapse into one card.',
    'collapseThreshold: 3',
    '# Longest chain of unchanged files on a call path between changed files that is shown.',
    'contextDepth: 6',
    '',
    '# Impact view (key i): default callers / callees depth (at least 1) and the most file cards.',
    'impact: { upstream: 1, downstream: 1, maxFiles: 150 }',
    '',
  );
  return lines.join('\n');
}
