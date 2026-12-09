import type {
  CollapsedNode,
  Edge,
  EdgeConfidence,
  EdgeKind,
  FileNode,
  SymbolChange,
  SymbolChangeStatus,
} from '../model/graph.js';
import { edgeId } from '../model/graph.js';
import type { SymbolId, SymbolKind } from '../model/symbol.js';

/** The symbol fields the review UI uses. */
export interface GraphSymbol {
  id: SymbolId;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  path: string;
  parentId: SymbolId | null;
  signature: string | null;
  range: { startLine: number; endLine: number };
}

export type GraphEdge = Omit<Edge, 'analyzer'>;

/** A {@link Graph} as the UI receives it: symbols and edges carry only what it shows. */
export interface ReviewGraph {
  nodes: (FileNode | CollapsedNode)[];
  edges: GraphEdge[];
  symbols: Record<SymbolId, GraphSymbol>;
  changes: Record<SymbolId, SymbolChange>;
}

/** Index into {@link WireGraph.symbols}, or the full id of a symbol outside the table. */
export type WireRef = number | string;

export type WireSymbol = [
  path: number,
  /** The id without its `<path>` prefix when it has one, else the full id. */
  id: string,
  name: string,
  qualifiedName: string,
  kind: SymbolKind,
  startLine: number,
  endLine: number,
  parent: WireRef | null,
  signature: string | null,
];

type WireEdge = [
  kind: EdgeKind,
  confidence: EdgeConfidence,
  from: WireRef,
  fromPath: number,
  line: number,
  to: WireRef,
  toPath: number,
];

type WireFileNode = Omit<FileNode, 'symbolIds'> & { symbolIds: number[] };

/**
 * Compact JSON form of a graph for the HTTP API. Paths and symbol ids are long and repeated
 * on every edge, so they are sent once and referenced by index; edge ids are derived.
 */
export interface WireGraph {
  paths: string[];
  symbols: WireSymbol[];
  nodes: (WireFileNode | CollapsedNode)[];
  edges: WireEdge[];
  changes: [symbol: number, status: SymbolChangeStatus, additions: number, deletions: number][];
}

/** Encodes a review `Graph` or any other {@link ReviewGraph}, such as an impact graph. */
export function encodeGraph(graph: ReviewGraph): WireGraph {
  const paths: string[] = [];
  const pathIndex = new Map<string, number>();
  const pathOf = (path: string) => {
    let index = pathIndex.get(path);
    if (index === undefined) {
      index = paths.push(path) - 1;
      pathIndex.set(path, index);
    }
    return index;
  };
  const symbolList: GraphSymbol[] = Object.values(graph.symbols);
  const symbolIndex = new Map(symbolList.map((symbol, index) => [symbol.id, index]));
  const ref = (id: SymbolId): WireRef => symbolIndex.get(id) ?? id;
  const indexOf = (id: SymbolId) => {
    const index = symbolIndex.get(id);
    if (index === undefined) throw new Error(`graph references unknown symbol ${id}`);
    return index;
  };

  const symbols = symbolList.map((s): WireSymbol => {
    const local = s.id.startsWith(`${s.path}#`);
    return [
      pathOf(s.path),
      local ? s.id.slice(s.path.length) : s.id,
      s.name,
      s.qualifiedName,
      s.kind,
      s.range.startLine,
      s.range.endLine,
      s.parentId === null ? null : ref(s.parentId),
      s.signature,
    ];
  });
  return {
    paths,
    symbols,
    nodes: graph.nodes.map((node) =>
      node.kind === 'file' ? { ...node, symbolIds: node.symbolIds.map(indexOf) } : node,
    ),
    edges: graph.edges.map((e): WireEdge => [
      e.kind,
      e.confidence,
      ref(e.from.symbolId),
      pathOf(e.from.path),
      e.from.line,
      ref(e.to.symbolId),
      pathOf(e.to.path),
    ]),
    changes: Object.entries(graph.changes).map(([id, c]) => [
      indexOf(id),
      c.status,
      c.additions,
      c.deletions,
    ]),
  };
}

export function decodeGraph(wire: WireGraph): ReviewGraph {
  const pathAt = (index: number) => {
    const path = wire.paths[index];
    if (path === undefined) throw new Error(`graph references unknown path #${index}`);
    return path;
  };
  // Ids are `<path>#...`; local ids start with `#`, and a full id never does (paths are non-empty).
  const ids = wire.symbols.map(([path, id]) => (id.startsWith('#') ? pathAt(path) + id : id));
  const idOf = (ref: WireRef): SymbolId => {
    if (typeof ref === 'string') return ref;
    const id = ids[ref];
    if (id === undefined) throw new Error(`graph references unknown symbol #${ref}`);
    return id;
  };

  const symbols: Record<SymbolId, GraphSymbol> = {};
  wire.symbols.forEach(
    ([path, , name, qualifiedName, kind, startLine, endLine, parent, signature], index) => {
      const id = idOf(index);
      symbols[id] = {
        id,
        name,
        qualifiedName,
        kind,
        path: pathAt(path),
        parentId: parent === null ? null : idOf(parent),
        signature,
        range: { startLine, endLine },
      };
    },
  );
  const changes: Record<SymbolId, SymbolChange> = {};
  for (const [symbol, status, additions, deletions] of wire.changes) {
    changes[idOf(symbol)] = { status, additions, deletions };
  }
  return {
    nodes: wire.nodes.map((node) =>
      node.kind === 'file' ? { ...node, symbolIds: node.symbolIds.map(idOf) } : node,
    ),
    edges: wire.edges.map(([kind, confidence, from, fromPath, line, to, toPath]) => {
      const fromId = idOf(from);
      const toId = idOf(to);
      return {
        id: edgeId(fromId, toId, kind),
        kind,
        confidence,
        from: { symbolId: fromId, path: pathAt(fromPath), line },
        to: { symbolId: toId, path: pathAt(toPath) },
      };
    }),
    symbols,
    changes,
  };
}
