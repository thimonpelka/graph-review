import type {
  CollapsedNode,
  EdgeConfidence,
  EdgeEndpoint,
  FileNode,
  GraphEdge,
  GraphSymbol,
  ReviewGraph,
  SymbolChange,
  SymbolId,
} from '@graph-review/core';
import type { ImpactMeta, ImpactNodeInfo } from '@graph-review/core/protocol';

/** Card geometry; the CSS uses the same values so layout and rendering agree. */
export const CARD = {
  width: 300,
  collapsedWidth: 220,
  header: 48,
  row: 22,
  previewLine: 16,
  previewPadding: 8,
  previewLines: 4,
  footer: 6,
  collapsedHeight: 64,
  /** Reviewed cards shrink to their title line. */
  reviewedHeight: 30,
  /** Impact view: pass-through cards (interfaces, generated files) are narrower. */
  passThroughWidth: 220,
} as const;

const HIDDEN_KINDS = new Set(['module', 'namespace']);
/** Unchanged rows listed per card for connections; the rest wait behind the expand toggle. */
const MAX_LINKED_ROWS = 8;
/** Impact view: on-path rows listed per card before the expand toggle. */
const MAX_IMPACT_ROWS = 12;
export const CONFIDENCE_RANK: Readonly<Record<EdgeConfidence, number>> = {
  exact: 0,
  likely: 1,
  guess: 2,
};

export type EdgeStyle = 'flow' | 'bridge' | 'weak' | 'test';

export interface CardRow {
  symbol: GraphSymbol;
  change: SymbolChange | null;
  /** Indentation level among the rows shown. */
  depth: number;
}

export interface FileCard {
  kind: 'file';
  id: string;
  node: FileNode;
  rows: CardRow[];
  /** Symbols not listed (unchanged and off-path); shown when the card is expanded. */
  hiddenRows: number;
  expanded: boolean;
  /** Viewed: drawn as a slim, dimmed header whose edges attach to the header. */
  reviewed: boolean;
  /** Impact view: the card's distance, direction, stubs...; null in the review graph. */
  impact?: ImpactNodeInfo | null;
  width: number;
  height: number;
}

export interface ChainCard {
  kind: 'collapsed';
  id: string;
  node: CollapsedNode;
  width: number;
  height: number;
}

export type Card = FileCard | ChainCard;

export interface EdgeView {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  style: EdgeStyle;
  confidence: EdgeConfidence;
  /** Symbol-level edges drawn by this view. */
  edges: GraphEdge[];
}

export interface GraphView {
  cards: Card[];
  edges: EdgeView[];
}

export interface ViewState {
  expandedChains: ReadonlySet<string>;
  expandedFiles: ReadonlySet<string>;
  /** Paths of viewed files. */
  reviewed: ReadonlySet<string>;
  /** Impact view: metadata of the impact graph shown; absent / null for the review graph. */
  impact?: ImpactMeta | null;
}

export const HEADER_HANDLE = 'card';
export const inHandle = (symbolId: string) => `in:${symbolId}`;
export const outHandle = (symbolId: string) => `out:${symbolId}`;

/** Indexes of a graph for navigation and chain tracing. */
export class GraphModel {
  readonly files = new Map<string, FileNode>();
  readonly chains = new Map<string, CollapsedNode>();
  private readonly outgoing = new Map<SymbolId, GraphEdge[]>();
  private readonly incoming = new Map<SymbolId, GraphEdge[]>();
  private readonly byFile = new Map<string, GraphEdge[]>();

  constructor(readonly graph: ReviewGraph) {
    for (const node of graph.nodes) {
      if (node.kind === 'file') this.files.set(node.id, node);
      else this.chains.set(node.id, node);
    }
    for (const edge of graph.edges) {
      push(this.outgoing, edge.from.symbolId, edge);
      push(this.incoming, edge.to.symbolId, edge);
      push(this.byFile, edge.from.path, edge);
      if (edge.to.path !== edge.from.path) push(this.byFile, edge.to.path, edge);
    }
  }

  symbol(id: SymbolId): GraphSymbol | undefined {
    return this.graph.symbols[id];
  }

  change(id: SymbolId): SymbolChange | null {
    return this.graph.changes[id] ?? null;
  }

  /** Edges leaving / entering a symbol, or any symbol of a file when no symbol is given. */
  callees(path: string, symbolId: SymbolId | null): GraphEdge[] {
    return this.edgesOf(path, symbolId, 'out');
  }

  callers(path: string, symbolId: SymbolId | null): GraphEdge[] {
    return this.edgesOf(path, symbolId, 'in');
  }

  /** Every edge on a call chain through the given edges: all callers upstream, all callees downstream. */
  trace(start: { symbols?: readonly SymbolId[]; edges?: readonly GraphEdge[] }): Set<GraphEdge> {
    const result = new Set<GraphEdge>(start.edges ?? []);
    const walk = (
      seeds: SymbolId[],
      map: Map<SymbolId, GraphEdge[]>,
      next: (e: GraphEdge) => SymbolId,
    ) => {
      const seen = new Set(seeds);
      const queue = [...seeds];
      while (queue.length > 0) {
        const id = queue.pop() as SymbolId;
        for (const edge of map.get(id) ?? []) {
          result.add(edge);
          const following = next(edge);
          if (!seen.has(following)) {
            seen.add(following);
            queue.push(following);
          }
        }
      }
    };
    const symbols = start.symbols ?? [];
    walk(
      [...symbols, ...(start.edges ?? []).map((e) => e.to.symbolId)],
      this.outgoing,
      (e) => e.to.symbolId,
    );
    walk(
      [...symbols, ...(start.edges ?? []).map((e) => e.from.symbolId)],
      this.incoming,
      (e) => e.from.symbolId,
    );
    return result;
  }

  private edgesOf(path: string, symbolId: SymbolId | null, direction: 'in' | 'out'): GraphEdge[] {
    const list = symbolId
      ? ((direction === 'out' ? this.outgoing : this.incoming).get(symbolId) ?? [])
      : (this.byFile.get(path) ?? []).filter(
          (e) => (direction === 'out' ? e.from.path : e.to.path) === path,
        );
    return list
      .filter((e) => e.from.path !== e.to.path)
      .sort((a, b) => {
        const other = (e: GraphEdge) => (direction === 'out' ? e.to : e.from);
        return (
          (this.files.get(other(a).path)?.column ?? 99) -
            (this.files.get(other(b).path)?.column ?? 99) ||
          other(a).symbolId.localeCompare(other(b).symbolId)
        );
      });
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Id of the card that currently shows a file (its collapsed chain while collapsed). */
export function cardOf(model: GraphModel, path: string, state: ViewState): string {
  const chain = model.files.get(path)?.collapsedInto;
  return chain && !state.expandedChains.has(chain) ? chain : path;
}

/** Cards and edges to draw for the current expansion state. */
export function viewGraph(model: GraphModel, state: ViewState): GraphView {
  const cardIds = new Set<string>();
  for (const node of model.graph.nodes) {
    if (node.kind === 'collapsed') {
      if (!state.expandedChains.has(node.id)) cardIds.add(node.id);
    } else if (!node.collapsedInto || state.expandedChains.has(node.collapsedInto)) {
      cardIds.add(node.id);
    }
  }

  // Unchanged symbols are listed when a call-like edge links them to a changed symbol or to
  // a context file ("on path"); other edges attach to the nearest listed row or the header.
  // Type uses never list a row, or DTO cards would show every property.
  const onPath = new Map<SymbolId, number>();
  const relevant = (end: EdgeEndpoint) =>
    !!model.change(end.symbolId) || !model.files.get(end.path)?.changed;
  for (const edge of model.graph.edges) {
    if (edge.kind === 'reference' || edge.kind === 'inherit') continue;
    const source = cardOf(model, edge.from.path, state);
    const target = cardOf(model, edge.to.path, state);
    if (source === target || !cardIds.has(source) || !cardIds.has(target)) continue;
    if (relevant(edge.to))
      onPath.set(edge.from.symbolId, (onPath.get(edge.from.symbolId) ?? 0) + 1);
    if (relevant(edge.from)) onPath.set(edge.to.symbolId, (onPath.get(edge.to.symbolId) ?? 0) + 1);
  }

  const cards: Card[] = [];
  const shownRows = new Map<string, Set<SymbolId>>();
  for (const node of model.graph.nodes) {
    if (!cardIds.has(node.id)) continue;
    if (node.kind === 'collapsed') {
      cards.push({
        kind: 'collapsed',
        id: node.id,
        node,
        width: CARD.collapsedWidth,
        height: CARD.collapsedHeight,
      });
      continue;
    }
    const impact = state.impact?.nodes[node.id] ?? null;
    if (node.changed && state.reviewed.has(node.id) && impact?.direction !== 'focus') {
      shownRows.set(node.id, new Set());
      cards.push({
        kind: 'file',
        id: node.id,
        node,
        rows: [],
        hiddenRows: 0,
        expanded: false,
        reviewed: true,
        impact,
        width: impact?.passThrough ? CARD.passThroughWidth : CARD.width,
        height: CARD.reviewedHeight,
      });
      continue;
    }
    const expanded = state.expandedFiles.has(node.id);
    const candidates = node.symbolIds
      .map((id) => model.symbol(id))
      .filter((s): s is GraphSymbol => !!s && !HIDDEN_KINDS.has(s.kind));
    // The impact view lists the symbols its traversal reached (in source order); the review
    // graph the unchanged symbols with the most connections.
    const linked = impact
      ? new Set(impact.symbols.filter((id) => !model.change(id)).slice(0, MAX_IMPACT_ROWS))
      : new Set(
          candidates
            .filter((s) => !model.change(s.id) && onPath.has(s.id))
            .sort((a, b) => (onPath.get(b.id) ?? 0) - (onPath.get(a.id) ?? 0))
            .slice(0, MAX_LINKED_ROWS)
            .map((s) => s.id),
        );
    const listed = candidates.filter((s) => expanded || model.change(s.id) || linked.has(s.id));
    const listedIds = new Set(listed.map((s) => s.id));
    const rows = listed.map((symbol) => ({
      symbol,
      change: model.change(symbol.id),
      depth: depthAmong(model, symbol, listedIds),
    }));
    shownRows.set(node.id, listedIds);
    const passThrough = !!impact?.passThrough;
    const preview = passThrough ? 0 : Math.min(node.preview.length, CARD.previewLines);
    const height =
      CARD.header +
      rows.length * CARD.row +
      (candidates.length > listed.length || expanded ? CARD.row : 0) +
      (impact && hasStubs(impact) ? CARD.row : 0) +
      (preview > 0 ? CARD.previewPadding + preview * CARD.previewLine : 0) +
      CARD.footer;
    cards.push({
      kind: 'file',
      id: node.id,
      node,
      rows,
      hiddenRows: candidates.length - listed.length,
      expanded,
      reviewed: false,
      impact,
      width: passThrough ? CARD.passThroughWidth : CARD.width,
      height,
    });
  }

  const handle = (cardId: string, symbolId: SymbolId, side: 'in' | 'out') => {
    const rows = shownRows.get(cardId);
    let current: GraphSymbol | undefined = model.symbol(symbolId);
    while (current && rows) {
      if (rows.has(current.id)) return side === 'in' ? inHandle(current.id) : outHandle(current.id);
      current = current.parentId ? model.symbol(current.parentId) : undefined;
    }
    return HEADER_HANDLE;
  };

  const views = new Map<string, EdgeView>();
  for (const edge of model.graph.edges) {
    const source = cardOf(model, edge.from.path, state);
    const target = cardOf(model, edge.to.path, state);
    if (source === target || !cardIds.has(source) || !cardIds.has(target)) continue;
    const sourceHandle = handle(source, edge.from.symbolId, 'out');
    const targetHandle = handle(target, edge.to.symbolId, 'in');
    const style: EdgeStyle =
      edge.kind === 'bridge'
        ? 'bridge'
        : edge.kind === 'reference' || edge.kind === 'inherit'
          ? 'weak'
          : 'flow';
    const id = `${source}|${sourceHandle}|${target}|${targetHandle}`;
    const existing = views.get(id);
    if (existing) {
      existing.edges.push(edge);
      if (styleRank(style) < styleRank(existing.style)) existing.style = style;
      if (CONFIDENCE_RANK[edge.confidence] < CONFIDENCE_RANK[existing.confidence])
        existing.confidence = edge.confidence;
      continue;
    }
    views.set(id, {
      id,
      source,
      target,
      sourceHandle,
      targetHandle,
      style,
      confidence: edge.confidence,
      edges: [edge],
    });
  }
  for (const node of model.files.values()) {
    if (node.group !== 'test' || !node.subject || !cardIds.has(node.id)) continue;
    const target = cardOf(model, node.subject, state);
    if (!cardIds.has(target)) continue;
    const id = `test|${node.id}|${target}`;
    if (!views.has(id)) {
      views.set(id, {
        id,
        source: node.id,
        target,
        sourceHandle: HEADER_HANDLE,
        targetHandle: HEADER_HANDLE,
        style: 'test',
        confidence: 'likely',
        edges: [],
      });
    }
  }
  return { cards, edges: [...views.values()] };
}

/** Whether an impact card shows a "+N more callers / callees" row. */
export function hasStubs(info: ImpactNodeInfo): boolean {
  return info.stubs.callers > 0 || info.stubs.callees > 0;
}

/** Precedence of edge styles when several edges share one line: lower wins. */
export function styleRank(style: EdgeStyle): number {
  return ['bridge', 'flow', 'weak', 'test'].indexOf(style);
}

function depthAmong(model: GraphModel, symbol: GraphSymbol, listed: ReadonlySet<SymbolId>): number {
  let depth = 0;
  let parent = symbol.parentId ? model.symbol(symbol.parentId) : undefined;
  while (parent) {
    if (listed.has(parent.id)) depth++;
    parent = parent.parentId ? model.symbol(parent.parentId) : undefined;
  }
  return depth;
}

/** Vertical offset of a row's handle within its card. */
export function rowOffset(card: FileCard, symbolId: SymbolId | null): number {
  if (card.reviewed) return card.height / 2;
  const index = symbolId === null ? -1 : card.rows.findIndex((r) => r.symbol.id === symbolId);
  return index < 0 ? CARD.header / 2 : CARD.header + index * CARD.row + CARD.row / 2;
}
