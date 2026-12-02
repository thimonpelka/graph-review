import type { Edge } from '../model/graph.js';
import type { CodeSymbol, Reference, SymbolId } from '../model/symbol.js';

export type Awaitable<T> = T | Promise<T>;

/** Read-only lookup over all symbols indexed for a comparison (both changed and context files). */
export interface SymbolIndex {
  get(id: SymbolId): CodeSymbol | undefined;
  /** All symbols with the given simple name, across files and languages. */
  byName(name: string): readonly CodeSymbol[];
  inFile(path: string): readonly CodeSymbol[];
  /** Symbols whose `supertypes` name the given type (interface -> implementations). */
  implementationsOf(typeName: string): readonly CodeSymbol[];
  all(): Iterable<CodeSymbol>;
}

interface AnalyzerBase {
  /** Unique, stable id, e.g. `typescript`, `csharp`, `bridge-swagger`. */
  readonly id: string;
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
  resolve(references: readonly Reference[], index: SymbolIndex): Awaitable<Edge[]>;
}

export interface BridgeInput {
  /** Files matched by `filePatterns`, with content at the head side. */
  files: readonly { path: string; content: string }[];
  index: SymbolIndex;
  /** Plugin-specific options from `.review-tool.yml` `bridges` entries. */
  options: Readonly<Record<string, unknown>>;
}

/** Cross-language plugin (e.g. generated Swagger client -> C# endpoint); emits `kind: 'bridge'` edges. */
export interface BridgeAnalyzer extends AnalyzerBase {
  readonly type: 'bridge';
  /** Matches the `kind` of a `bridges` config entry. */
  readonly bridgeKind: string;
  findBridges(input: BridgeInput): Awaitable<Edge[]>;
}

export type AnalyzerPlugin = LanguageAnalyzer | BridgeAnalyzer;
