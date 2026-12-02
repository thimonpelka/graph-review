import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
  type BridgeEntry,
} from '@graph-review/analyzers';
import type { Edge, ProjectContext, SymbolTable } from '@graph-review/core';

export interface AnalyzedProject {
  index: SymbolTable;
  edges: Edge[];
  /** `from -> to kind/confidence` with symbol ids, for compact assertions. */
  links: string[];
}

/** Indexes and resolves an in-memory project with the built-in analyzers (inline, no cache). */
export async function analyzeProject(
  files: Record<string, string>,
  bridges: readonly BridgeEntry[] = [],
): Promise<AnalyzedProject> {
  const indexer = new ProjectIndexer(
    createDefaultAnalyzers(createAnalysisHost({ threads: 0 })),
    null,
  );
  const sources = Object.entries(files).map(([path, content]) => ({
    path,
    oid: `${path}@1`,
    size: content.length,
  }));
  const { files: analyzed } = await indexer.analyze(sources, async (f) => files[f.path] ?? null);
  const project: ProjectContext = {
    files: new Set(Object.keys(files)),
    readFile: async (path) => files[path] ?? null,
  };
  const { index, edges } = await indexer.resolve(analyzed, project, { bridges });
  const links = edges
    .map((e) => `${e.from.symbolId} -> ${e.to.symbolId} ${e.kind}/${e.confidence}`)
    .sort();
  return { index, edges, links };
}
