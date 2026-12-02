import type {
  AnalyzerPlugin,
  BridgeAnalyzer,
  CodeSymbol,
  Edge,
  FileAnalysis,
  LanguageAnalyzer,
  ProjectContext,
  Reference,
} from '@graph-review/core';
import { SymbolTable } from '@graph-review/core';
import picomatch from 'picomatch';
import {
  ANALYSIS_CODEC_VERSION,
  decodeAnalysis,
  encodeAnalysis,
  type CachedAnalysis,
} from './analysis-codec.js';

export interface SourceFile {
  path: string;
  /** Blob id; with the path and analyzer version it keys the analysis cache. */
  oid: string;
  size: number;
}

/** Persistent analysis results, keyed by {@link ProjectIndexer.cacheKey}. */
export interface AnalysisCache {
  getMany(keys: readonly string[]): Map<string, CachedAnalysis>;
  setMany(entries: Iterable<readonly [string, CachedAnalysis]>): void;
}

export interface AnalyzedFile {
  path: string;
  analyzer: string;
  analysis: FileAnalysis;
}

export interface AnalyzeResult {
  files: AnalyzedFile[];
  /** Files parsed in this call (the rest came from the cache). */
  parsed: number;
  skipped: { path: string; reason: string }[];
}

export interface BridgeEntry {
  kind: string;
  [option: string]: unknown;
}

export interface ResolveOptions {
  /** `bridges` entries from the config; bridges only run when given. */
  bridges?: readonly BridgeEntry[];
  /** Resolve only references from these files (all files stay in the index). */
  referencePaths?: ReadonlySet<string>;
  signal?: AbortSignal;
}

export interface ResolveResult {
  /** All symbols, including those contributed by bridges. */
  index: SymbolTable;
  edges: Edge[];
  warnings: string[];
}

export interface IndexerOptions {
  /** Larger files are skipped (minified bundles, data dumps). */
  maxFileBytes?: number;
  /** Files read and analyzed concurrently. */
  concurrency?: number;
  /** Cache writes are batched in groups of this size. */
  writeBatch?: number;
}

type Progress = (done: number, total: number) => void;

/**
 * Indexes a revision with the configured analyzers. Analyses are cached per blob in the
 * optional persistent cache, so later runs only parse changed blobs. Nothing is kept in memory
 * between calls: a whole revision's analyses are large and only needed while resolving.
 */
export class ProjectIndexer {
  private readonly languages: { analyzer: LanguageAnalyzer; matches: (path: string) => boolean }[];
  private readonly bridges: BridgeAnalyzer[];
  private readonly maxFileBytes: number;
  private readonly concurrency: number;
  private readonly writeBatch: number;

  constructor(
    plugins: readonly AnalyzerPlugin[],
    private readonly cache: AnalysisCache | null,
    options: IndexerOptions = {},
  ) {
    this.languages = plugins
      .filter((p): p is LanguageAnalyzer => p.type === 'language')
      .map((analyzer) => ({
        analyzer,
        matches: picomatch([...analyzer.filePatterns], { dot: true }),
      }));
    this.bridges = plugins.filter((p): p is BridgeAnalyzer => p.type === 'bridge');
    this.maxFileBytes = options.maxFileBytes ?? 1024 * 1024;
    this.concurrency = options.concurrency ?? 32;
    this.writeBatch = options.writeBatch ?? 250;
  }

  /** Identifies the analyzers and their versions; results derived from analyses key on it. */
  get fingerprint(): string {
    return [...this.languages.map((l) => l.analyzer), ...this.bridges]
      .map((plugin) => `${plugin.id}@${plugin.version}`)
      .join(',');
  }

  /** The language analyzer responsible for a path (first match wins). */
  analyzerFor(path: string): LanguageAnalyzer | undefined {
    return this.languages.find((l) => l.matches(path))?.analyzer;
  }

  static cacheKey(analyzer: LanguageAnalyzer, file: SourceFile): string {
    return `${analyzer.id}@${analyzer.version}/${ANALYSIS_CODEC_VERSION}:${file.oid}:${file.path}`;
  }

  async analyze(
    files: readonly SourceFile[],
    read: (file: SourceFile) => Promise<string | null>,
    options: { signal?: AbortSignal; onProgress?: Progress } = {},
  ): Promise<AnalyzeResult> {
    const skipped: AnalyzeResult['skipped'] = [];
    const jobs: { file: SourceFile; analyzer: LanguageAnalyzer; key: string }[] = [];
    for (const file of files) {
      const analyzer = this.analyzerFor(file.path);
      if (!analyzer) continue;
      if (file.size > this.maxFileBytes) {
        skipped.push({ path: file.path, reason: `larger than ${this.maxFileBytes} bytes` });
        continue;
      }
      jobs.push({ file, analyzer, key: ProjectIndexer.cacheKey(analyzer, file) });
    }

    const results = new Map<string, FileAnalysis>();
    if (this.cache && jobs.length > 0) {
      const cached = this.cache.getMany(jobs.map((job) => job.key));
      for (const job of jobs) {
        const entry = cached.get(job.key);
        if (entry) results.set(job.key, decodeAnalysis(job.file.path, entry));
      }
    }
    const toParse = jobs.filter((job) => !results.has(job.key));
    const total = toParse.length;
    let done = 0;
    let parsed = 0;
    let pendingWrites: [string, CachedAnalysis][] = [];
    const flush = () => {
      if (this.cache && pendingWrites.length > 0) this.cache.setMany(pendingWrites);
      pendingWrites = [];
    };
    options.onProgress?.(0, total);

    let next = 0;
    const work = async () => {
      while (next < toParse.length) {
        options.signal?.throwIfAborted();
        const job = toParse[next++];
        if (!job) break;
        const content = await read(job.file);
        if (content === null) {
          skipped.push({ path: job.file.path, reason: 'binary or unreadable' });
        } else {
          try {
            const analysis = await analyzeWith(job.analyzer, job.file.path, content);
            results.set(job.key, analysis);
            parsed++;
            if (this.cache) pendingWrites.push([job.key, encodeAnalysis(job.file.path, analysis)]);
            if (pendingWrites.length >= this.writeBatch) flush();
          } catch (error) {
            skipped.push({ path: job.file.path, reason: (error as Error).message });
          }
        }
        options.onProgress?.(++done, total);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.concurrency, total) }, work));
    } finally {
      flush();
    }

    const analyzed: AnalyzedFile[] = [];
    for (const job of jobs) {
      const analysis = results.get(job.key);
      if (analysis) analyzed.push({ path: job.file.path, analyzer: job.analyzer.id, analysis });
    }
    return { files: analyzed, parsed, skipped };
  }

  /** Builds the symbol index and resolves references of every language analyzer, then bridges. */
  async resolve(
    files: readonly AnalyzedFile[],
    project: ProjectContext,
    options: ResolveOptions = {},
  ): Promise<ResolveResult> {
    const symbols: CodeSymbol[] = [];
    const references = new Map<string, Reference[]>();
    const allReferences: Reference[] = [];
    for (const file of files) {
      symbols.push(...file.analysis.symbols);
      allReferences.push(...file.analysis.references);
      if (options.referencePaths && !options.referencePaths.has(file.path)) continue;
      let list = references.get(file.analyzer);
      if (!list) references.set(file.analyzer, (list = []));
      list.push(...file.analysis.references);
    }
    let index = new SymbolTable(symbols);
    const edges: Edge[] = [];
    const warnings: string[] = [];
    for (const { analyzer } of this.languages) {
      options.signal?.throwIfAborted();
      const refs = references.get(analyzer.id);
      if (refs && refs.length > 0) {
        for (const edge of await analyzer.resolve(refs, index, project)) edges.push(edge);
      }
    }

    const bridged = await this.runBridges(
      options.bridges ?? [],
      index,
      allReferences,
      project,
      options.signal,
    );
    for (const edge of bridged.edges) edges.push(edge);
    if (bridged.symbols.length > 0) index = new SymbolTable([...symbols, ...bridged.symbols]);
    return { index, edges, warnings: [...warnings, ...bridged.warnings] };
  }

  /**
   * Symbols that bridges contribute for the given files on their own (e.g. the operations of
   * a generated client at the base revision), without resolving any edges.
   */
  async bridgeSymbols(
    bridges: readonly BridgeEntry[],
    project: ProjectContext,
    signal?: AbortSignal,
  ): Promise<CodeSymbol[]> {
    return (await this.runBridges(bridges, new SymbolTable([]), [], project, signal)).symbols;
  }

  private async runBridges(
    entries: readonly BridgeEntry[],
    index: SymbolTable,
    references: readonly Reference[],
    project: ProjectContext,
    signal: AbortSignal | undefined,
  ): Promise<{ symbols: CodeSymbol[]; edges: Edge[]; warnings: string[] }> {
    const symbols: CodeSymbol[] = [];
    const edges: Edge[] = [];
    const warnings: string[] = [];
    for (const entry of entries) {
      signal?.throwIfAborted();
      const bridge = this.bridges.find((b) => b.bridgeKind === entry.kind);
      if (!bridge) {
        warnings.push(`no bridge plugin for kind "${entry.kind}"`);
        continue;
      }
      const isMatch = picomatch([...(bridge.filesFor?.(entry) ?? bridge.filePatterns)], {
        dot: true,
      });
      const files: { path: string; content: string }[] = [];
      for (const path of [...project.files].filter((p) => isMatch(p)).sort()) {
        const content = await project.readFile(path);
        if (content !== null) files.push({ path, content });
      }
      const result = await bridge.findBridges({
        files,
        index,
        references,
        project,
        options: entry,
      });
      symbols.push(...result.symbols);
      for (const edge of result.edges) edges.push(edge);
    }
    return { symbols, edges, warnings };
  }

  async dispose(): Promise<void> {
    for (const { analyzer } of this.languages) await analyzer.dispose?.();
    for (const bridge of this.bridges) await bridge.dispose?.();
  }
}

async function analyzeWith(
  analyzer: LanguageAnalyzer,
  path: string,
  content: string,
): Promise<FileAnalysis> {
  if (analyzer.analyzeFile) return analyzer.analyzeFile(path, content);
  const symbols = await analyzer.indexFile(path, content);
  return { symbols, references: await analyzer.extractReferences(path, content, symbols) };
}
