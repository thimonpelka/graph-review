import type { Edge } from '../model/graph.js';
import type { CodeSymbol, FileAnalysis, Reference, SymbolId } from '../model/symbol.js';

export type Awaitable<T> = T | Promise<T>;

/** Read-only lookup over all symbols indexed for a revision (changed and context files). */
export interface SymbolIndex {
  get(id: SymbolId): CodeSymbol | undefined;
  /** All symbols with the given simple name, across files and languages. */
  byName(name: string): readonly CodeSymbol[];
  /** Symbols of a file in source order; empty for files that were not analyzed. */
  inFile(path: string): readonly CodeSymbol[];
  /** Direct members (symbols whose `parentId` is `id`), in source order. */
  childrenOf(id: SymbolId): readonly CodeSymbol[];
  /** Symbols whose `supertypes` name the given type (interface -> implementations). */
  implementationsOf(typeName: string): readonly CodeSymbol[];
  all(): Iterable<CodeSymbol>;
}

/** The revision being resolved, for analyzers that need project files (e.g. `tsconfig.json`). */
export interface ProjectContext {
  /** Every file path in the revision (repo-relative, forward slashes), not only analyzed ones. */
  readonly files: ReadonlySet<string>;
  readFile(path: string): Promise<string | null>;
}

interface AnalyzerBase {
  /** Unique, stable id, e.g. `typescript`, `csharp`, `bridge-swagger`. */
  readonly id: string;
  /** Changes whenever the output for the same input changes; part of analysis cache keys. */
  readonly version: string;
  /** Glob patterns (repo-relative, forward slashes) of files this analyzer handles. */
  readonly filePatterns: readonly string[];
  dispose?(): Awaitable<void>;
}

/**
 * Language plugin. Implementations may run in-process (tree-sitter) or out-of-process
 * (e.g. a Roslyn program speaking this contract as JSON over stdio), so all inputs and
 * outputs are plain serializable data.
 */
export interface LanguageAnalyzer extends AnalyzerBase {
  readonly type: 'language';
  /** Language ids produced on `CodeSymbol.language`, e.g. `['typescript', 'tsx']`. */
  readonly languages: readonly string[];
  indexFile(path: string, content: string): Awaitable<CodeSymbol[]>;
  extractReferences(
    path: string,
    content: string,
    symbols: readonly CodeSymbol[],
  ): Awaitable<Reference[]>;
  /** Single-pass equivalent of `indexFile` + `extractReferences`; hosts prefer it when present. */
  analyzeFile?(path: string, content: string): Awaitable<FileAnalysis>;
  /** Resolves this analyzer's references against the whole index. */
  resolve(
    references: readonly Reference[],
    index: SymbolIndex,
    project: ProjectContext,
  ): Awaitable<Edge[]>;
}

export interface BridgeInput {
  /** Files matched by `filePatterns` and the bridge options, with content at the analyzed revision. */
  files: readonly { path: string; content: string }[];
  index: SymbolIndex;
  /** References of all language analyzers (bridges often start from client call sites). */
  references: readonly Reference[];
  project: ProjectContext;
  /** Plugin-specific options from `.graph-review.yml` `bridges` entries. */
  options: Readonly<Record<string, unknown>>;
}

export interface BridgeResult {
  /** Symbols the bridge discovers itself, e.g. operations of a generated client. */
  symbols: CodeSymbol[];
  /** Cross-language links get `kind: 'bridge'`; links into the bridge's own symbols may be calls. */
  edges: Edge[];
}

/** Cross-language plugin (e.g. generated Swagger client -> C# endpoint). */
export interface BridgeAnalyzer extends AnalyzerBase {
  readonly type: 'bridge';
  /** Matches the `kind` of a `bridges` config entry. */
  readonly bridgeKind: string;
  /** Files the bridge reads for a `bridges` entry (defaults to `filePatterns`). */
  filesFor?(options: Readonly<Record<string, unknown>>): readonly string[];
  findBridges(input: BridgeInput): Awaitable<BridgeResult>;
}

export type AnalyzerPlugin = LanguageAnalyzer | BridgeAnalyzer;
