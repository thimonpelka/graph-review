import type { AnalyzedFile, ProjectIndexer, SourceFile } from '@graph-review/analyzers';
import { FileClassifier, type GraphReviewConfig } from '@graph-review/config';
import type {
  ChangeSet,
  Edge,
  FileCategory,
  FileDiff,
  GraphPhase,
  GraphResponse,
  ProjectContext,
} from '@graph-review/core';
import {
  buildGraph,
  computeSymbolChanges,
  edgeId,
  encodeGraph,
  encodeImpactIndex,
  SymbolTable,
  type GraphBuildInput,
  type WireImpactIndex,
} from '@graph-review/core';
import type { GitRepository } from '@graph-review/git';

/** Everything a graph depends on besides the repository; plain data, so it can cross threads. */
export interface GraphJob {
  changeSet: ChangeSet;
  config: GraphReviewConfig;
  /** Categories of the changed files (header-aware, from the file list). */
  categories: Record<string, FileCategory>;
}

/** A built graph plus the repo-wide impact index of the same head revision. */
export interface GraphBuild {
  response: GraphResponse;
  impact: WireImpactIndex;
}

export interface GraphRunOptions {
  signal: AbortSignal;
  onProgress(phase: GraphPhase, done: number, total: number): void;
}

const PREVIEW_LINES = 6;

/** UTF-16 text contains NUL bytes, so git's binary heuristic flags it. */
function hasUtf16Bom(content: Buffer): boolean {
  return (
    (content[0] === 0xff && content[1] === 0xfe) || (content[0] === 0xfe && content[1] === 0xff)
  );
}

/** Decodes a blob as text; UTF-16 files (with BOM) are common in older .NET code. */
function decode(content: Buffer): string {
  if (content[0] === 0xff && content[1] === 0xfe) return content.subarray(2).toString('utf16le');
  if (content[0] === 0xfe && content[1] === 0xff) {
    return Buffer.from(content.subarray(2)).swap16().toString('utf16le');
  }
  return content.toString('utf8');
}

/**
 * Computes the review graph of one change set: indexes the head revision (and the base side
 * of changed files), resolves edges, maps hunks to symbols and prunes to the review graph.
 */
export class GraphBuilder {
  constructor(
    private readonly repo: GitRepository,
    private readonly indexer: ProjectIndexer,
  ) {}

  async build(job: GraphJob, { signal, onProgress }: GraphRunOptions): Promise<GraphBuild> {
    const started = Date.now();
    const { changeSet, config, categories } = job;
    const classifier = new FileClassifier(config);
    const categoryOf = (path: string) => categories[path] ?? classifier.categorize(path);
    onProgress('listing', 0, 1);
    const tree = await this.repo.listTree(changeSet.headRev);
    signal.throwIfAborted();

    const readText = async (oid: string) => {
      const blob = await this.repo.readBlobById(oid);
      return blob && (!blob.binary || hasUtf16Bom(blob.content)) ? decode(blob.content) : null;
    };
    const head = await this.indexer.analyze(tree, (file) => readText(file.oid), {
      signal,
      onProgress: (done, total) => onProgress('parsing', done, total),
    });
    const baseSources: SourceFile[] = changeSet.files
      .filter((f) => f.oldPath && f.oldBlob && !f.binary && !f.submodule)
      .map((f) => ({ path: f.oldPath ?? '', oid: f.oldBlob ?? '', size: 0 }));
    const base = await this.indexer.analyze(baseSources, (file) => readText(file.oid), { signal });

    onProgress('resolving', 0, 1);
    const headProject = this.project(changeSet.headRev, new Set(tree.map((e) => e.path)));
    const resolved = await this.indexer.resolve(head.files, headProject, {
      bridges: config.bridges,
      signal,
    });
    const baseBridgeSymbols = await this.indexer.bridgeSymbols(
      config.bridges,
      this.project(changeSet.baseRev, new Set(base.files.map((f) => f.path))),
      signal,
    );
    const baseTable = new SymbolTable([
      ...base.files.flatMap((f) => f.analysis.symbols),
      ...baseBridgeSymbols,
    ]);
    const { changes, deleted } = computeSymbolChanges(changeSet.files, {
      head: (path) => resolved.index.inFile(path),
      base: (path) => baseTable.inFile(path),
    });
    const edges =
      deleted.length > 0
        ? [
            ...resolved.edges,
            ...(await this.deletedEdges(
              changeSet,
              head.files,
              base.files,
              headProject,
              resolved.index,
              signal,
            )),
          ]
        : resolved.edges;

    onProgress('building', 0, 1);
    const input: Omit<GraphBuildInput, 'options'> = {
      files: changeSet.files.map((diff) => ({ diff, category: categoryOf(diff.path) })),
      index: resolved.index,
      deleted,
      changes,
      edges,
      describe: (path) => ({
        category: categoryOf(path),
        layer: classifier.layerOf(path),
        entryPoint: classifier.isEntryPoint(path),
      }),
    };
    const graph = buildGraph({
      ...input,
      options: {
        collapseThreshold: config.collapseThreshold,
        contextDepth: config.contextDepth,
        layers: config.layers.map((l) => l.name),
        previewLines: PREVIEW_LINES,
      },
    });
    const impact = encodeImpactIndex({ ...input, previewLines: PREVIEW_LINES });
    const skipped = [...head.skipped, ...base.skipped];
    const response: GraphResponse = {
      changeSetId: changeSet.id,
      baseRev: changeSet.baseRev,
      headRev: changeSet.headRev,
      graph: encodeGraph(graph),
      stats: {
        indexedFiles: head.files.length + base.files.length,
        parsedFiles: head.parsed + base.parsed,
        symbols: resolved.index.size,
        resolvedEdges: edges.length,
        durationMs: Date.now() - started,
        cached: false,
      },
      warnings: [
        ...resolved.warnings,
        ...skipped.slice(0, 20).map((s) => `skipped ${s.path}: ${s.reason}`),
        ...(skipped.length > 20 ? [`skipped ${skipped.length - 20} more files`] : []),
      ],
    };
    return { response, impact };
  }

  /**
   * Edges from and to symbols that no longer exist at the head, resolved at the base revision.
   * Only references of changed files are resolved there: an unchanged file cannot reference a
   * deleted symbol without breaking the build.
   */
  private async deletedEdges(
    changeSet: ChangeSet,
    headFiles: readonly AnalyzedFile[],
    baseFiles: readonly AnalyzedFile[],
    headProject: ProjectContext,
    headIndex: SymbolTable,
    signal: AbortSignal,
  ): Promise<Edge[]> {
    const newPaths = new Set(
      changeSet.files.map((f) => f.newPath).filter((p): p is string => p !== null),
    );
    const oldPaths = new Set(baseFiles.map((f) => f.path));
    const files = [...headFiles.filter((f) => !newPaths.has(f.path)), ...baseFiles];
    const baseFileSet = new Set([...headProject.files].filter((p) => !newPaths.has(p)));
    for (const path of oldPaths) baseFileSet.add(path);
    const project = this.project(changeSet.baseRev, baseFileSet);
    const { edges } = await this.indexer.resolve(files, project, {
      referencePaths: oldPaths,
      signal,
    });
    const renames = renameMap(changeSet.files);
    return edges
      .map((edge) => rekeyEdge(edge, renames))
      .filter((edge) => !headIndex.get(edge.from.symbolId) || !headIndex.get(edge.to.symbolId));
  }

  private project(rev: string, files: ReadonlySet<string>): ProjectContext {
    return {
      files,
      readFile: (path) => this.repo.readText(rev, path),
    };
  }
}

function renameMap(files: readonly FileDiff[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of files) {
    if (file.oldPath && file.newPath && file.oldPath !== file.newPath)
      map.set(file.oldPath, file.newPath);
  }
  return map;
}

function rekeyEdge(edge: Edge, renames: ReadonlyMap<string, string>): Edge {
  const swap = (endpoint: { symbolId: string; path: string }) => {
    const path = renames.get(endpoint.path);
    return path
      ? { symbolId: path + endpoint.symbolId.slice(endpoint.path.length), path }
      : endpoint;
  };
  if (!renames.has(edge.from.path) && !renames.has(edge.to.path)) return edge;
  const from = { ...swap(edge.from), line: edge.from.line };
  const to = swap(edge.to);
  return { ...edge, id: edgeId(from.symbolId, to.symbolId, edge.kind), from, to };
}
