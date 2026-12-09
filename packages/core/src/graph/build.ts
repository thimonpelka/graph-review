import type { SymbolIndex } from '../analyzer/index.js';
import type { FileCategory, FileDiff } from '../model/diff.js';
import type {
  CollapsedNode,
  Edge,
  EdgeKind,
  FileNode,
  Graph,
  GraphNode,
  NodeGroup,
  PreviewLine,
  SymbolChange,
} from '../model/graph.js';
import type { CodeSymbol, SymbolId } from '../model/symbol.js';

export interface GraphFile {
  diff: FileDiff;
  category: FileCategory;
}

export interface PathInfo {
  category: FileCategory;
  layer: string | null;
  /** Matched by the `entryPoints` config. */
  entryPoint: boolean;
}

export interface GraphBuildOptions {
  /** Chains of more unchanged intermediates than this collapse into one node. */
  collapseThreshold: number;
  /** Maximum number of unchanged files on a path between two changed files. */
  contextDepth: number;
  /** Layer names in column order (from the `layers` config). */
  layers: readonly string[];
  previewLines: number;
}

export interface GraphBuildInput {
  files: readonly GraphFile[];
  /** Head-side symbols, including symbols contributed by bridges. */
  index: SymbolIndex;
  /** Base-side symbols that no longer exist at the head. */
  deleted: readonly CodeSymbol[];
  changes: ReadonlyMap<SymbolId, SymbolChange>;
  edges: readonly Edge[];
  /** Path-based classification for any file, changed or not. */
  describe(path: string): PathInfo;
  options: GraphBuildOptions;
}

/** Edge kinds that follow control flow; only these (when not guesses) pull in context files. */
const FLOW_KINDS: ReadonlySet<EdgeKind> = new Set(['call', 'construct', 'implement', 'bridge']);
const GROUP_ORDER: readonly NodeGroup[] = ['flow', 'test', 'generated', 'unconnected'];
const TEST_SUFFIX = /([._-]?(test|tests|spec|specs|testharness|fixture|fixtures))+$/i;

type Adjacency = Map<string, Set<string>>;

function link(map: Adjacency, from: string, to: string): void {
  const set = map.get(from);
  if (set) set.add(to);
  else map.set(from, new Set([to]));
}

const sorted = (values: Iterable<string>) => [...values].sort();

/**
 * Builds the review graph: changed files, unchanged files on short call paths between them,
 * collapsed long chains, side groups for tests / generated / unconnected files, and a
 * left-to-right column per flow file. Pure and deterministic.
 */
export function buildGraph(input: GraphBuildInput): Graph {
  const { describe, options } = input;
  const changed = new Map<string, GraphFile>();
  for (const file of input.files) changed.set(file.diff.path, file);
  const categoryOf = (path: string) => changed.get(path)?.category ?? describe(path).category;

  const flowOut: Adjacency = new Map();
  const flowIn: Adjacency = new Map();
  const anyOut: Adjacency = new Map();
  const anyIn: Adjacency = new Map();
  for (const edge of input.edges) {
    const { path: from } = edge.from;
    const { path: to } = edge.to;
    if (from === to) continue;
    link(anyOut, from, to);
    link(anyIn, to, from);
    if (FLOW_KINDS.has(edge.kind) && edge.confidence !== 'guess') {
      link(flowOut, from, to);
      link(flowIn, to, from);
    }
  }

  const sources = sorted([...changed.keys()].filter((p) => categoryOf(p) !== 'test'));
  const context = findContext(sources, flowOut, flowIn, options.contextDepth, (path) => {
    return !changed.has(path) && categoryOf(path) !== 'test';
  });

  const flow = new Set([...sources, ...context]);
  const neighboursIn = (path: string, within: ReadonlySet<string>) =>
    [...(anyIn.get(path) ?? [])].filter((p) => p !== path && within.has(p));
  const neighboursOut = (path: string, within: ReadonlySet<string>) =>
    [...(anyOut.get(path) ?? [])].filter((p) => p !== path && within.has(p));

  const groups = new Map<string, NodeGroup>();
  // Generated files stay in the flow only when they connect flow files (e.g. an API client).
  for (const path of sources) {
    if (
      changed.get(path)?.category === 'generated' &&
      (neighboursIn(path, flow).length === 0 || neighboursOut(path, flow).length === 0)
    ) {
      groups.set(path, 'generated');
      flow.delete(path);
    }
  }
  for (const path of sources) {
    if (groups.has(path)) continue;
    if (neighboursIn(path, flow).length === 0 && neighboursOut(path, flow).length === 0) {
      groups.set(path, 'unconnected');
      flow.delete(path);
    }
  }
  for (const path of changed.keys()) {
    if (categoryOf(path) === 'test') groups.set(path, 'test');
  }
  for (const path of flow) groups.set(path, 'flow');

  const columns = computeColumns(flow, anyOut, input, (p) => describe(p));
  const collapsed = collapseChains(
    flow,
    changed,
    anyOut,
    anyIn,
    columns,
    options.collapseThreshold,
  );
  const collapsedInto = new Map<string, string>();
  for (const node of collapsed) for (const path of node.paths) collapsedInto.set(path, node.id);

  const deletedByPath = new Map<string, CodeSymbol[]>();
  for (const symbol of input.deleted) {
    const list = deletedByPath.get(symbol.path);
    if (list) list.push(symbol);
    else deletedByPath.set(symbol.path, [symbol]);
  }

  const symbols: Record<SymbolId, CodeSymbol> = {};
  const fileNodes: FileNode[] = [];
  for (const [path, group] of groups) {
    const file = changed.get(path);
    const info = describe(path);
    const fileSymbols = [...input.index.inFile(path), ...(deletedByPath.get(path) ?? [])].sort(
      (a, b) => a.range.startLine - b.range.startLine || a.id.localeCompare(b.id),
    );
    for (const symbol of fileSymbols) symbols[symbol.id] = symbol;
    fileNodes.push({
      kind: 'file',
      id: path,
      path,
      changed: !!file,
      status: file?.diff.status ?? null,
      additions: file?.diff.additions ?? 0,
      deletions: file?.diff.deletions ?? 0,
      category: categoryOf(path),
      group,
      layer: info.layer,
      column: group === 'flow' ? (columns.get(path) ?? 0) : null,
      entryPoint: group === 'flow' && (info.entryPoint || neighboursIn(path, flow).length === 0),
      language:
        fileSymbols.find((s) => s.kind !== 'module')?.language ?? fileSymbols[0]?.language ?? null,
      symbolIds: fileSymbols.map((s) => s.id),
      collapsedInto: collapsedInto.get(path) ?? null,
      subject: null,
      preview: file ? preview(file.diff, options.previewLines) : [],
    });
  }

  const nodePaths = new Set(groups.keys());
  const testPaths = new Set(fileNodes.filter((n) => n.group === 'test').map((n) => n.path));
  const testEdges = new Map<string, Edge[]>();
  for (const edge of input.edges) {
    if (!testPaths.has(edge.from.path)) continue;
    const list = testEdges.get(edge.from.path);
    if (list) list.push(edge);
    else testEdges.set(edge.from.path, [edge]);
  }
  for (const node of fileNodes) {
    if (node.group === 'test')
      node.subject = findSubject(node.path, testEdges.get(node.path) ?? [], nodePaths);
  }

  const edges = input.edges
    .filter((e) => nodePaths.has(e.from.path) && nodePaths.has(e.to.path))
    .sort((a, b) => compare(a.id, b.id));

  const changes: Record<SymbolId, SymbolChange> = {};
  for (const id of [...input.changes.keys()].sort()) {
    const change = input.changes.get(id);
    if (change && symbols[id]) changes[id] = change;
  }

  return { nodes: orderNodes(fileNodes, collapsed), edges, symbols, changes };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Unchanged files on a flow path of at most `depth` unchanged intermediates between two
 * changed files: forward distance from any source plus backward distance to any source.
 */
function findContext(
  sources: readonly string[],
  out: Adjacency,
  inn: Adjacency,
  depth: number,
  isCandidate: (path: string) => boolean,
): string[] {
  const distance = (adjacency: Adjacency) => {
    const dist = new Map<string, number>();
    let frontier = [...sources];
    for (let step = 1; step <= depth && frontier.length > 0; step++) {
      const next: string[] = [];
      for (const node of frontier) {
        for (const neighbour of sorted(adjacency.get(node) ?? [])) {
          if (dist.has(neighbour) || !isCandidate(neighbour)) continue;
          dist.set(neighbour, step);
          next.push(neighbour);
        }
      }
      frontier = next;
    }
    return dist;
  };
  const forward = distance(out);
  const backward = distance(inn);
  return sorted(
    [...forward.keys()].filter(
      (p) => (forward.get(p) ?? 0) + (backward.get(p) ?? Infinity) <= depth + 1,
    ),
  );
}

/**
 * Longest-path layering over the flow files: files without callers start at column 0, each
 * callee sits right of its callers, and files in configured layers form bands in config order.
 */
function computeColumns(
  flow: ReadonlySet<string>,
  anyOut: Adjacency,
  input: GraphBuildInput,
  describe: (path: string) => PathInfo,
): Map<string, number> {
  const nodes = sorted(flow);
  const rank = new Map<string, number>();
  for (const path of nodes) {
    const layer = describe(path).layer;
    const index = layer === null ? -1 : input.options.layers.indexOf(layer);
    if (index >= 0) rank.set(path, index);
  }

  const out: Adjacency = new Map();
  for (const from of nodes) {
    for (const to of sorted(anyOut.get(from) ?? [])) {
      if (!flow.has(to) || to === from) continue;
      const fromRank = rank.get(from);
      const toRank = rank.get(to);
      if (fromRank !== undefined && toRank !== undefined && toRank < fromRank) continue;
      link(out, from, to);
    }
  }
  // Cycles are cut where a walk from the entry points closes them, so entries stay leftmost.
  const hasIncoming = new Set([...out.values()].flatMap((targets) => [...targets]));
  const roots = [
    ...nodes.filter((p) => describe(p).entryPoint),
    ...nodes.filter((p) => !hasIncoming.has(p)),
    ...nodes,
  ];
  removeBackEdges(roots, out);
  const order = topologicalOrder(nodes, out);

  const column = new Map(nodes.map((p) => [p, 0]));
  const relax = () => {
    for (const from of order) {
      for (const to of out.get(from) ?? []) {
        const candidate = (column.get(from) ?? 0) + 1;
        if (candidate > (column.get(to) ?? 0)) column.set(to, candidate);
      }
    }
  };
  relax();
  const ranks = [...new Set(rank.values())].sort((a, b) => a - b);
  for (let iteration = 0; iteration < nodes.length + 1; iteration++) {
    let moved = false;
    let floor = 0;
    for (const r of ranks) {
      const members = nodes.filter((p) => rank.get(p) === r);
      for (const path of members) {
        if ((column.get(path) ?? 0) < floor) {
          column.set(path, floor);
          moved = true;
        }
      }
      floor = Math.max(floor, ...members.map((p) => (column.get(p) ?? 0) + 1));
    }
    if (!moved) break;
    relax();
  }
  return column;
}

/** Depth-first from `roots` in order; edges back into the active path are removed. */
function removeBackEdges(roots: readonly string[], out: Adjacency): void {
  const state = new Map<string, 'active' | 'done'>();
  for (const root of roots) {
    if (state.has(root)) continue;
    const stack: { node: string; next: string[] }[] = [
      { node: root, next: sorted(out.get(root) ?? []) },
    ];
    state.set(root, 'active');
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      const child = top.next.shift();
      if (child === undefined) {
        state.set(top.node, 'done');
        stack.pop();
        continue;
      }
      const childState = state.get(child);
      if (childState === 'active') out.get(top.node)?.delete(child);
      else if (childState === undefined) {
        state.set(child, 'active');
        stack.push({ node: child, next: sorted(out.get(child) ?? []) });
      }
    }
  }
}

function topologicalOrder(nodes: readonly string[], out: Adjacency): string[] {
  const indegree = new Map(nodes.map((p) => [p, 0]));
  for (const targets of out.values()) {
    for (const to of targets) indegree.set(to, (indegree.get(to) ?? 0) + 1);
  }
  const ready = nodes.filter((p) => indegree.get(p) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort();
    const node = ready.shift() ?? '';
    order.push(node);
    for (const to of out.get(node) ?? []) {
      const remaining = (indegree.get(to) ?? 0) - 1;
      indegree.set(to, remaining);
      if (remaining === 0) ready.push(to);
    }
  }
  return order;
}

/** Runs of unchanged files that each have exactly one caller and one callee in the flow. */
function collapseChains(
  flow: ReadonlySet<string>,
  changed: ReadonlyMap<string, GraphFile>,
  anyOut: Adjacency,
  anyIn: Adjacency,
  columns: ReadonlyMap<string, number>,
  threshold: number,
): CollapsedNode[] {
  const within = (adjacency: Adjacency, path: string) =>
    sorted([...(adjacency.get(path) ?? [])].filter((p) => p !== path && flow.has(p)));
  const chainable = (path: string) =>
    flow.has(path) &&
    !changed.has(path) &&
    within(anyIn, path).length === 1 &&
    within(anyOut, path).length === 1;

  const result: CollapsedNode[] = [];
  const used = new Set<string>();
  for (const start of sorted(flow)) {
    if (used.has(start) || !chainable(start)) continue;
    const [previous] = within(anyIn, start);
    if (previous !== undefined && chainable(previous)) continue;
    const run: string[] = [];
    let current: string | undefined = start;
    while (current !== undefined && chainable(current) && !used.has(current)) {
      run.push(current);
      used.add(current);
      current = within(anyOut, current)[0];
    }
    if (run.length > threshold) {
      result.push({
        kind: 'collapsed',
        id: `collapsed:${run[0]}`,
        paths: run,
        group: 'flow',
        column: Math.min(...run.map((p) => columns.get(p) ?? 0)),
      });
    }
  }
  return result;
}

/**
 * The file a test exercises: most of the test's outgoing `edges`, else a file named like the
 * test.
 */
function findSubject(
  testPath: string,
  edges: readonly Edge[],
  nodes: ReadonlySet<string>,
): string | null {
  const counts = new Map<string, number>();
  for (const edge of edges) {
    if (edge.to.path === testPath || !nodes.has(edge.to.path)) continue;
    counts.set(edge.to.path, (counts.get(edge.to.path) ?? 0) + 1);
  }
  const byEdges = [...counts.entries()].sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))[0];
  if (byEdges) return byEdges[0];
  const stem = (path: string) => (path.split('/').pop() ?? path).replace(/\.[^.]+$/, '');
  const subjectStem = stem(testPath).replace(TEST_SUFFIX, '').toLowerCase();
  const byName = sorted(nodes).find(
    (p) => p !== testPath && stem(p).toLowerCase() === subjectStem && subjectStem.length > 0,
  );
  return byName ?? null;
}

/** The first `limit` added or deleted lines of a diff, trimmed for display. */
export function preview(diff: FileDiff, limit: number): PreviewLine[] {
  const lines: PreviewLine[] = [];
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'context') continue;
      if (lines.length >= limit) return lines;
      lines.push({ kind: line.kind, text: line.text.replace(/\r$/, '').slice(0, 160) });
    }
  }
  return lines;
}

function orderNodes(files: readonly FileNode[], collapsed: readonly CollapsedNode[]): GraphNode[] {
  const key = (node: GraphNode): [number, number, string] => [
    GROUP_ORDER.indexOf(node.group),
    node.column ?? 0,
    node.id,
  ];
  return [...files, ...collapsed].sort((a, b) => {
    const [ga, ca, ia] = key(a);
    const [gb, cb, ib] = key(b);
    return ga - gb || ca - cb || compare(ia, ib);
  });
}
