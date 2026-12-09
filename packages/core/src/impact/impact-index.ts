import { preview, type GraphBuildInput } from '../graph/build.js';
import type { FileCategory, FileStatus } from '../model/diff.js';
import type {
  EdgeConfidence,
  EdgeKind,
  PreviewLine,
  SymbolChange,
  SymbolChangeStatus,
} from '../model/graph.js';
import { edgeId } from '../model/graph.js';
import type { CodeSymbol, SymbolId } from '../model/symbol.js';
import type { GraphEdge, GraphSymbol, WireRef, WireSymbol } from '../protocol/graph-wire.js';

/** Bumped whenever {@link WireImpactIndex} changes; decoding another format throws. */
export const IMPACT_INDEX_FORMAT = 1;

/** Edge kinds and confidences by their integer code in {@link WireImpactIndex.edges}. */
export const IMPACT_EDGE_KINDS: readonly EdgeKind[] = [
  'call',
  'construct',
  'reference',
  'inherit',
  'implement',
  'di',
  'bridge',
];
export const IMPACT_CONFIDENCES: readonly EdgeConfidence[] = ['exact', 'likely', 'guess'];

type WireImpactFile = [
  category: FileCategory,
  layer: string | null,
  language: string | null,
  /** Diff status; null for files the change set does not touch. */
  status: FileStatus | null,
  additions: number,
  deletions: number,
  preview: PreviewLine[],
];

type WireImpactEdge = [kind: number, confidence: number, from: number, to: number, line: number];

/**
 * Compact JSON form of the repo-wide {@link ImpactIndex}, cached next to the graph. Symbols use
 * the {@link WireGraph} tuple; `files[i]` describes `paths[i]`; edge endpoints are indices into
 * `symbols`.
 */
export interface WireImpactIndex {
  format: number;
  paths: string[];
  symbols: WireSymbol[];
  files: WireImpactFile[];
  edges: WireImpactEdge[];
  changes: [symbol: number, status: SymbolChangeStatus, additions: number, deletions: number][];
}

/**
 * What {@link encodeImpactIndex} needs: the same data as {@link GraphBuildInput} (minus the
 * graph options), so a graph build can pass its own input on.
 */
export type ImpactIndexInput = Pick<
  GraphBuildInput,
  'files' | 'index' | 'deleted' | 'changes' | 'edges' | 'describe'
> & {
  /** Diff lines kept per changed file for the card preview. */
  previewLines: number;
};

export function encodeImpactIndex(input: ImpactIndexInput): WireImpactIndex {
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

  const symbols: CodeSymbol[] = [];
  const ids = new Map<SymbolId, number>();
  for (const symbol of [...input.index.all(), ...input.deleted]) {
    if (!ids.has(symbol.id)) ids.set(symbol.id, symbols.push(symbol) - 1);
  }
  const languages = new Map<string, { language: string; module: boolean }>();
  for (const symbol of symbols) {
    pathOf(symbol.path);
    const known = languages.get(symbol.path);
    if (!known || (known.module && symbol.kind !== 'module'))
      languages.set(symbol.path, { language: symbol.language, module: symbol.kind === 'module' });
  }
  const changed = new Map(input.files.map((file) => [file.diff.path, file]));
  for (const path of changed.keys()) pathOf(path);

  const ref = (id: SymbolId): WireRef => ids.get(id) ?? id;
  const wireSymbols = symbols.map((s): WireSymbol => {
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

  const files = paths.map((path): WireImpactFile => {
    const file = changed.get(path);
    const info = input.describe(path);
    return [
      file?.category ?? info.category,
      info.layer,
      languages.get(path)?.language ?? null,
      file?.diff.status ?? null,
      file?.diff.additions ?? 0,
      file?.diff.deletions ?? 0,
      file ? preview(file.diff, input.previewLines) : [],
    ];
  });

  const edges: WireImpactEdge[] = [];
  const seen = new Set<string>();
  for (const edge of input.edges) {
    const from = ids.get(edge.from.symbolId);
    const to = ids.get(edge.to.symbolId);
    if (from === undefined || to === undefined || from === to) continue;
    const kind = IMPACT_EDGE_KINDS.indexOf(edge.kind);
    const key = `${from} ${to} ${kind}`;
    if (kind < 0 || seen.has(key)) continue;
    seen.add(key);
    edges.push([kind, IMPACT_CONFIDENCES.indexOf(edge.confidence), from, to, edge.from.line]);
  }

  const changes: WireImpactIndex['changes'] = [];
  for (const [id, change] of input.changes) {
    const index = ids.get(id);
    if (index !== undefined)
      changes.push([index, change.status, change.additions, change.deletions]);
  }
  return { format: IMPACT_INDEX_FORMAT, paths, symbols: wireSymbols, files, edges, changes };
}

/** A file of the index: every file with symbols plus every file of the change set. */
export interface ImpactFile {
  path: string;
  category: FileCategory;
  layer: string | null;
  language: string | null;
  /** Diff status; null for unchanged files. */
  status: FileStatus | null;
  additions: number;
  deletions: number;
  preview: PreviewLine[];
}

export function decodeImpactIndex(wire: WireImpactIndex): ImpactIndex {
  if (wire.format !== IMPACT_INDEX_FORMAT)
    throw new Error(`unsupported impact index format ${wire.format}`);
  return new ImpactIndex(wire);
}

const EMPTY: readonly number[] = [];

/**
 * The decoded impact index: every head symbol plus the deleted ones, every resolved edge
 * between them (head edges plus base-side edges of deleted symbols), per-file classification and
 * the change set's symbol changes. Symbols, files and edges are addressed by integer index.
 */
export class ImpactIndex {
  readonly files: readonly ImpactFile[];
  readonly symbols: readonly GraphSymbol[];
  private readonly symbolIds = new Map<SymbolId, number>();
  private readonly pathIds = new Map<string, number>();
  private readonly symbolFile: Int32Array;
  private readonly byFile: number[][];
  private readonly children = new Map<number, number[]>();
  private readonly changes = new Map<number, SymbolChange>();
  /** Five integers per edge: kind, confidence, from, to, line. */
  private readonly edgeData: Int32Array;
  private readonly outStart: Int32Array;
  private readonly outEdges: Int32Array;
  private readonly inStart: Int32Array;
  private readonly inEdges: Int32Array;

  constructor(wire: WireImpactIndex) {
    const pathAt = (index: number) => {
      const path = wire.paths[index];
      if (path === undefined) throw new Error(`impact index references unknown path #${index}`);
      return path;
    };
    wire.paths.forEach((path, index) => this.pathIds.set(path, index));
    this.files = wire.paths.map((path, index): ImpactFile => {
      const file = wire.files[index];
      if (!file) throw new Error(`impact index lacks file info for ${path}`);
      const [category, layer, language, status, additions, deletions, lines] = file;
      return { path, category, layer, language, status, additions, deletions, preview: lines };
    });

    const ids = wire.symbols.map(([path, id]) => (id.startsWith('#') ? pathAt(path) + id : id));
    ids.forEach((id, index) => this.symbolIds.set(id, index));
    const idOf = (ref: WireRef): SymbolId => {
      if (typeof ref === 'string') return ref;
      const id = ids[ref];
      if (id === undefined) throw new Error(`impact index references unknown symbol #${ref}`);
      return id;
    };
    this.symbolFile = new Int32Array(wire.symbols.length);
    this.byFile = wire.paths.map(() => []);
    this.symbols = wire.symbols.map(
      ([path, , name, qualifiedName, kind, startLine, endLine, parent, signature], index) => {
        this.symbolFile[index] = path;
        this.byFile[path]?.push(index);
        const parentId = parent === null ? null : idOf(parent);
        return {
          id: idOf(index),
          name,
          qualifiedName,
          kind,
          path: pathAt(path),
          parentId,
          signature,
          range: { startLine, endLine },
        };
      },
    );
    const bySource = (a: number, b: number) => {
      const sa = this.symbols[a];
      const sb = this.symbols[b];
      if (!sa || !sb) return 0;
      return (
        sa.range.startLine - sb.range.startLine ||
        sb.range.endLine - sa.range.endLine ||
        (sa.id < sb.id ? -1 : sa.id > sb.id ? 1 : 0)
      );
    };
    for (const list of this.byFile) list.sort(bySource);
    this.symbols.forEach((symbol, index) => {
      const parent = symbol.parentId === null ? undefined : this.symbolIds.get(symbol.parentId);
      if (parent === undefined) return;
      const list = this.children.get(parent);
      if (list) list.push(index);
      else this.children.set(parent, [index]);
    });
    for (const list of this.children.values()) list.sort(bySource);
    for (const [symbol, status, additions, deletions] of wire.changes) {
      this.changes.set(symbol, { status, additions, deletions });
    }

    const count = wire.edges.length;
    this.edgeData = new Int32Array(count * 5);
    const symbolCount = wire.symbols.length;
    const outDegree = new Int32Array(symbolCount + 1);
    const inDegree = new Int32Array(symbolCount + 1);
    wire.edges.forEach(([kind, confidence, from, to, line], edge) => {
      if (from >= symbolCount || to >= symbolCount)
        throw new Error(`impact index edge #${edge} references an unknown symbol`);
      this.edgeData.set([kind, confidence, from, to, line], edge * 5);
      outDegree[from + 1] = (outDegree[from + 1] ?? 0) + 1;
      inDegree[to + 1] = (inDegree[to + 1] ?? 0) + 1;
    });
    for (let i = 1; i <= symbolCount; i++) {
      outDegree[i] = (outDegree[i] ?? 0) + (outDegree[i - 1] ?? 0);
      inDegree[i] = (inDegree[i] ?? 0) + (inDegree[i - 1] ?? 0);
    }
    this.outStart = outDegree;
    this.inStart = inDegree;
    this.outEdges = new Int32Array(count);
    this.inEdges = new Int32Array(count);
    const outFill = outDegree.slice(0, symbolCount);
    const inFill = inDegree.slice(0, symbolCount);
    for (let edge = 0; edge < count; edge++) {
      const from = this.edgeFrom(edge);
      const to = this.edgeTo(edge);
      this.outEdges[outFill[from] ?? 0] = edge;
      outFill[from] = (outFill[from] ?? 0) + 1;
      this.inEdges[inFill[to] ?? 0] = edge;
      inFill[to] = (inFill[to] ?? 0) + 1;
    }
  }

  get symbolCount(): number {
    return this.symbols.length;
  }

  get edgeCount(): number {
    return this.edgeData.length / 5;
  }

  symbolIndex(id: SymbolId): number | undefined {
    return this.symbolIds.get(id);
  }

  fileIndex(path: string): number | undefined {
    return this.pathIds.get(path);
  }

  /** Index of the file declaring a symbol. */
  fileOf(symbol: number): number {
    return this.symbolFile[symbol] ?? -1;
  }

  /** Symbols of a file in source order. */
  symbolsOf(file: number): readonly number[] {
    return this.byFile[file] ?? EMPTY;
  }

  /** Direct members of a symbol, in source order. */
  childrenOf(symbol: number): readonly number[] {
    return this.children.get(symbol) ?? EMPTY;
  }

  change(symbol: number): SymbolChange | undefined {
    return this.changes.get(symbol);
  }

  /** Indices of the edges leaving a symbol. */
  outgoing(symbol: number): Int32Array {
    return this.outEdges.subarray(this.outStart[symbol] ?? 0, this.outStart[symbol + 1] ?? 0);
  }

  /** Indices of the edges arriving at a symbol. */
  incoming(symbol: number): Int32Array {
    return this.inEdges.subarray(this.inStart[symbol] ?? 0, this.inStart[symbol + 1] ?? 0);
  }

  /** Index into {@link IMPACT_EDGE_KINDS}. */
  edgeKind(edge: number): number {
    return this.edgeData[edge * 5] ?? 0;
  }

  /** Index into {@link IMPACT_CONFIDENCES}. */
  edgeConfidence(edge: number): number {
    return this.edgeData[edge * 5 + 1] ?? 0;
  }

  edgeFrom(edge: number): number {
    return this.edgeData[edge * 5 + 2] ?? 0;
  }

  edgeTo(edge: number): number {
    return this.edgeData[edge * 5 + 3] ?? 0;
  }

  edgeLine(edge: number): number {
    return this.edgeData[edge * 5 + 4] ?? 0;
  }

  edge(edge: number): GraphEdge {
    const from = this.symbolAt(this.edgeFrom(edge));
    const to = this.symbolAt(this.edgeTo(edge));
    const kind = IMPACT_EDGE_KINDS[this.edgeKind(edge)] ?? 'call';
    return {
      id: edgeId(from.id, to.id, kind),
      kind,
      confidence: IMPACT_CONFIDENCES[this.edgeConfidence(edge)] ?? 'guess',
      from: { symbolId: from.id, path: from.path, line: this.edgeLine(edge) },
      to: { symbolId: to.id, path: to.path },
    };
  }

  symbolAt(symbol: number): GraphSymbol {
    const found = this.symbols[symbol];
    if (!found) throw new Error(`unknown symbol #${symbol}`);
    return found;
  }

  fileAt(file: number): ImpactFile {
    const found = this.files[file];
    if (!found) throw new Error(`unknown file #${file}`);
    return found;
  }
}
