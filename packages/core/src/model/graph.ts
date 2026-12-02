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

export type NodeGroup = 'flow' | 'test' | 'generated' | 'unconnected';

export type GraphNode =
  | {
      kind: 'file';
      id: string;
      path: string;
      changed: boolean;
      group: NodeGroup;
      layer: string | null;
      symbolIds: SymbolId[];
    }
  | {
      /** Chain of unchanged intermediate files collapsed into one "N files" node. */
      kind: 'collapsed';
      id: string;
      paths: string[];
      group: 'flow';
    };

export interface Graph {
  nodes: GraphNode[];
  edges: Edge[];
  symbols: Record<SymbolId, CodeSymbol>;
}
