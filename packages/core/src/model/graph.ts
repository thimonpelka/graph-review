import type { FileCategory, FileStatus } from './diff.js';
import type { CodeSymbol, SymbolId } from './symbol.js';

export type EdgeConfidence = 'exact' | 'likely' | 'guess';

export type EdgeKind =
  'call' | 'construct' | 'reference' | 'inherit' | 'implement' | 'di' | 'bridge';

export interface EdgeEndpoint {
  symbolId: SymbolId;
  path: string;
}

export interface Edge {
  id: string;
  kind: EdgeKind;
  confidence: EdgeConfidence;
  /** Call site: the calling symbol plus the line of the reference. */
  from: EdgeEndpoint & { line: number };
  to: EdgeEndpoint;
  /** Id of the analyzer that produced the edge. */
  analyzer: string;
}

export function edgeId(from: SymbolId, to: SymbolId, kind: EdgeKind): string {
  return `${from}->${to}:${kind}`;
}

export type NodeGroup = 'flow' | 'test' | 'generated' | 'unconnected';

export type SymbolChangeStatus = 'added' | 'modified' | 'deleted';

export interface SymbolChange {
  status: SymbolChangeStatus;
  additions: number;
  deletions: number;
}

export interface PreviewLine {
  kind: 'add' | 'del';
  text: string;
}

export interface FileNode {
  kind: 'file';
  /** The file path. */
  id: string;
  path: string;
  changed: boolean;
  /** Diff status for changed files. */
  status: FileStatus | null;
  additions: number;
  deletions: number;
  category: FileCategory;
  group: NodeGroup;
  /** Name of the first matching `layers` entry. */
  layer: string | null;
  /** Left-to-right column in the flow (0 = entry points); null outside the flow. */
  column: number | null;
  entryPoint: boolean;
  /** Language of the file's symbols, e.g. `csharp`; null when no analyzer handled it. */
  language: string | null;
  /** All symbols of the file, in source order. */
  symbolIds: SymbolId[];
  /** Id of the collapsed chain node that stands in for this file until expanded. */
  collapsedInto: string | null;
  /** For tests: the node of the code under test, when resolvable. */
  subject: string | null;
  /** First changed lines of the diff. */
  preview: PreviewLine[];
}

/** Chain of unchanged intermediate files collapsed into one "N files" node. */
export interface CollapsedNode {
  kind: 'collapsed';
  id: string;
  /** Member files in call order. */
  paths: string[];
  group: 'flow';
  column: number;
}

export type GraphNode = FileNode | CollapsedNode;

export interface Graph {
  /** Ordered by group, column, path. */
  nodes: GraphNode[];
  /** Edges between symbols of graph nodes (including edges within a file), ordered by id. */
  edges: Edge[];
  symbols: Record<SymbolId, CodeSymbol>;
  /** Changed symbols only. */
  changes: Record<SymbolId, SymbolChange>;
}
