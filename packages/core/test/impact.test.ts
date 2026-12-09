import {
  computeImpact,
  decodeGraph,
  decodeImpactIndex,
  edgeId,
  encodeGraph,
  encodeImpactIndex,
  FALLBACK_NOTE,
  seedsFor,
  SymbolTable,
  type CodeSymbol,
  type Edge,
  type EdgeConfidence,
  type EdgeKind,
  type FileDiff,
  type ImpactIndex,
  type ImpactIndexInput,
  type ImpactOptions,
  type ImpactResult,
  type PathInfo,
  type SymbolChange,
  type SymbolKind,
} from '@graph-review/core';
import { describe, expect, it } from 'vitest';

// Symbols are declared as `<path>#<qualifiedName>`; `<path>#` is the file's module symbol.
function symbol(id: string, kind: SymbolKind = 'function', line = 2): CodeSymbol {
  const [path = '', name = ''] = id.split('#');
  const dot = name.lastIndexOf('.');
  return {
    id,
    name: name === '' ? (path.split('/').pop() ?? path) : name.slice(dot + 1),
    qualifiedName: name,
    kind: name === '' ? 'module' : kind,
    language: 'typescript',
    path,
    range: {
      startLine: name === '' ? 1 : line,
      startColumn: 1,
      endLine: name === '' ? 99 : line + 1,
      endColumn: 1,
    },
    parentId: name === '' ? null : dot < 0 ? `${path}#` : `${path}#${name.slice(0, dot)}`,
    signature: null,
    exported: true,
    supertypes: [],
  };
}

/** A module with the given members, declared in order on lines 2, 4, 6, ... */
function file(path: string, ...members: (string | [string, SymbolKind])[]): CodeSymbol[] {
  return [
    symbol(`${path}#`),
    ...members.map((member, i) => {
      const [name, kind] = typeof member === 'string' ? [member, 'function' as const] : member;
      return symbol(`${path}#${name}`, kind, 2 + i * 2);
    }),
  ];
}

function edge(
  from: string,
  to: string,
  kind: EdgeKind = 'call',
  confidence: EdgeConfidence = 'exact',
): Edge {
  return {
    id: edgeId(from, to, kind),
    kind,
    confidence,
    from: { symbolId: from, path: from.split('#')[0] ?? '', line: 3 },
    to: { symbolId: to, path: to.split('#')[0] ?? '' },
    analyzer: 'typescript',
  };
}

function diff(path: string, overrides: Partial<FileDiff> = {}): FileDiff {
  return {
    path,
    oldPath: path,
    newPath: path,
    status: 'modified',
    similarity: null,
    oldMode: null,
    newMode: null,
    oldBlob: 'a',
    newBlob: 'b',
    binary: false,
    submodule: false,
    additions: 2,
    deletions: 1,
    diffHash: 'h',
    hunks: [
      {
        oldStart: 2,
        oldLines: 1,
        newStart: 2,
        newLines: 2,
        section: '',
        lines: [
          { kind: 'del', text: 'old', oldLine: 2, newLine: null, noNewlineAtEof: false },
          { kind: 'add', text: 'new', oldLine: null, newLine: 2, noNewlineAtEof: false },
        ],
      },
    ],
    ...overrides,
  };
}

const describePath = (path: string): PathInfo => ({
  category: path.includes('/generated/')
    ? 'generated'
    : path.includes('.test.')
      ? 'test'
      : 'source',
  layer: path.startsWith('api/') ? 'api' : null,
  entryPoint: false,
});

const fanIn = Array.from(
  { length: 200 },
  (_, i) => `hub/callers/C${String(i).padStart(3, '0')}.ts`,
);
const capChain = ['cap/X.ts', ...[1, 2, 3, 4].map((i) => `cap/generated/g${i}.ts`), 'cap/Y.ts'];

const headSymbols: CodeSymbol[] = [
  // A chain A -> B -> C -> D -> E; inside C, run reaches D through a same-file helper.
  ...file('chain/A.ts', 'run'),
  ...file('chain/B.ts', 'run'),
  ...file('chain/C.ts', 'run', 'helper'),
  ...file('chain/D.ts', 'run'),
  ...file('chain/E.ts', 'run'),
  // A test calling B, and a runner calling the test (never reached: tests are leaves).
  ...file('chain/B.test.ts', 'suite'),
  ...file('tools/Runner.ts', 'start'),
  // An interface with an implementation.
  ...file('shop/Checkout.ts', 'place'),
  ...file('shop/IStore.ts', ['IStore', 'interface'], ['IStore.save', 'method']),
  ...file('shop/SqlStore.ts', ['SqlStore', 'class'], ['SqlStore.save', 'method']),
  ...file('shop/Db.ts', ['Db', 'class'], ['Db.exec', 'method']),
  // A generated client bridged to a server endpoint.
  ...file('web/Orders.ts', 'load'),
  ...file('web/generated/api.ts', ['GET orders', 'endpoint']),
  ...file('api/OrdersEndpoint.ts', 'list'),
  ...file('api/OrderQuery.ts', 'run'),
  // Five generated files in a row between X and Y.
  ...capChain.flatMap((path) => file(path, 'f')),
  // A cycle P -> Q -> R -> P.
  ...file('cycle/P.ts', 'p'),
  ...file('cycle/Q.ts', 'q'),
  ...file('cycle/R.ts', 'r'),
  // A hub with 200 callers; one of them has a caller of its own.
  ...file('hub/Hub.ts', 'log'),
  ...fanIn.flatMap((path) => file(path, 'run')),
  ...file('hub/Root.ts', 'main'),
  // Type uses, wiring and guesses.
  ...file('types/Model.ts', ['Model', 'class']),
  ...file('types/User.ts', 'show'),
  ...file('types/Admin.ts', ['Admin', 'class']),
  ...file('types/Wiring.ts', 'register'),
  ...file('types/Guess.ts', 'maybe'),
];
const deletedLegacy = symbol('shop/Db.ts#Db.legacy', 'method', 6);

const edges: Edge[] = [
  edge('chain/A.ts#run', 'chain/B.ts#run'),
  edge('chain/B.ts#run', 'chain/C.ts#run'),
  edge('chain/C.ts#run', 'chain/C.ts#helper'),
  edge('chain/C.ts#helper', 'chain/D.ts#run'),
  edge('chain/D.ts#run', 'chain/E.ts#run'),
  edge('chain/B.test.ts#suite', 'chain/B.ts#run'),
  edge('tools/Runner.ts#start', 'chain/B.test.ts#suite'),

  edge('shop/Checkout.ts#place', 'shop/IStore.ts#IStore.save'),
  edge('shop/IStore.ts#IStore', 'shop/SqlStore.ts#SqlStore', 'implement'),
  edge('shop/IStore.ts#IStore.save', 'shop/SqlStore.ts#SqlStore.save', 'implement'),
  edge('shop/SqlStore.ts#SqlStore.save', 'shop/Db.ts#Db.exec'),
  // Base-side edge of a deleted symbol.
  edge('shop/Checkout.ts#place', 'shop/Db.ts#Db.legacy'),

  edge('web/Orders.ts#load', 'web/generated/api.ts#GET orders'),
  edge('web/generated/api.ts#GET orders', 'api/OrdersEndpoint.ts#list', 'bridge'),
  edge('api/OrdersEndpoint.ts#list', 'api/OrderQuery.ts#run'),

  ...capChain.slice(1).map((path, i) => edge(`${capChain[i]}#f`, `${path}#f`)),

  edge('cycle/P.ts#p', 'cycle/Q.ts#q'),
  edge('cycle/Q.ts#q', 'cycle/R.ts#r'),
  edge('cycle/R.ts#r', 'cycle/P.ts#p'),

  ...fanIn.map((path) => edge(`${path}#run`, 'hub/Hub.ts#log')),
  edge('hub/Root.ts#main', 'hub/callers/C000.ts#run'),

  edge('types/User.ts#show', 'types/Model.ts#Model', 'reference'),
  edge('types/Admin.ts#Admin', 'types/Model.ts#Model', 'inherit'),
  edge('types/Wiring.ts#register', 'types/Model.ts#Model', 'di'),
  edge('types/Guess.ts#maybe', 'types/Model.ts#Model', 'call', 'guess'),
];

const changes = new Map<string, SymbolChange>([
  ['chain/C.ts#run', { status: 'modified', additions: 2, deletions: 1 }],
  ['shop/Db.ts#Db.legacy', { status: 'deleted', additions: 0, deletions: 3 }],
]);

const input: ImpactIndexInput = {
  files: ['chain/C.ts', 'chain/E.ts', 'shop/Db.ts'].map((path) => ({
    diff: diff(path),
    category: 'source',
  })),
  index: new SymbolTable(headSymbols),
  deleted: [deletedLegacy],
  changes,
  edges,
  describe: describePath,
  previewLines: 3,
};

const index: ImpactIndex = decodeImpactIndex(
  JSON.parse(JSON.stringify(encodeImpactIndex(input))) as ReturnType<typeof encodeImpactIndex>,
);

function impact(
  path: string,
  options: Partial<ImpactOptions> = {},
  symbolId: string | null = null,
): ImpactResult {
  const seeds = seedsFor(index, path, symbolId);
  if (!seeds) throw new Error(`no seeds for ${path}`);
  return computeImpact(index, seeds, {
    up: 1,
    down: 1,
    typeUses: false,
    guesses: false,
    maxFiles: 150,
    ...options,
  });
}

/** Signed distance per card. */
const distances = (result: ImpactResult) =>
  Object.fromEntries(Object.entries(result.meta.nodes).map(([path, n]) => [path, n.distance]));

/** `path:group:column` per node, in node order. */
const layout = (result: ImpactResult) =>
  result.graph.nodes.map((n) => (n.kind === 'file' ? `${n.path}:${n.group}:${n.column}` : n.id));

describe('impact index', () => {
  it('round-trips symbols, edges, files and changes through JSON', () => {
    expect(index.symbolCount).toBe(headSymbols.length + 1);
    for (const s of [...headSymbols, deletedLegacy]) {
      const i = index.symbolIndex(s.id);
      expect(i).toBeDefined();
      expect(index.symbolAt(i!)).toEqual({
        id: s.id,
        name: s.name,
        qualifiedName: s.qualifiedName,
        kind: s.kind,
        path: s.path,
        parentId: s.parentId,
        signature: s.signature,
        range: { startLine: s.range.startLine, endLine: s.range.endLine },
      });
    }
    const decoded = Array.from({ length: index.edgeCount }, (_, i) => index.edge(i));
    expect(decoded).toEqual(edges.map(({ analyzer: _analyzer, ...rest }) => rest));

    const c = index.fileAt(index.fileIndex('chain/C.ts')!);
    expect(c).toEqual({
      path: 'chain/C.ts',
      category: 'source',
      layer: null,
      language: 'typescript',
      status: 'modified',
      additions: 2,
      deletions: 1,
      preview: [
        { kind: 'del', text: 'old' },
        { kind: 'add', text: 'new' },
      ],
    });
    expect(index.fileAt(index.fileIndex('api/OrderQuery.ts')!)).toMatchObject({
      layer: 'api',
      status: null,
      preview: [],
    });
    expect(index.fileAt(index.fileIndex('web/generated/api.ts')!).category).toBe('generated');
    expect(index.change(index.symbolIndex('shop/Db.ts#Db.legacy')!)).toEqual(
      changes.get('shop/Db.ts#Db.legacy'),
    );
    expect(
      index.symbolsOf(index.fileIndex('shop/Db.ts')!).map((s) => index.symbolAt(s).id),
    ).toEqual(['shop/Db.ts#', 'shop/Db.ts#Db', 'shop/Db.ts#Db.exec', 'shop/Db.ts#Db.legacy']);
  });

  it('drops duplicate, self and dangling edges and rejects other formats', () => {
    const wire = encodeImpactIndex({
      ...input,
      edges: [
        edge('chain/A.ts#run', 'chain/B.ts#run'),
        edge('chain/A.ts#run', 'chain/B.ts#run'),
        edge('chain/A.ts#run', 'chain/A.ts#run'),
        edge('chain/A.ts#run', 'gone/X.ts#x'),
      ],
    });
    expect(wire.edges).toHaveLength(1);
    expect(() => decodeImpactIndex({ ...wire, format: 0 })).toThrow(/format/);
  });
});

describe('seedsFor', () => {
  const seeds = (path: string, symbolId: string | null = null) => seedsFor(index, path, symbolId);

  it('seeds a changed file with its changed symbols', () => {
    expect(seeds('chain/C.ts')).toEqual({
      path: 'chain/C.ts',
      symbolId: null,
      seeds: ['chain/C.ts#run'],
      fallback: false,
    });
  });

  it('seeds a selected symbol with itself and its members, changed or not', () => {
    expect(seeds('chain/C.ts', 'chain/C.ts#helper')?.seeds).toEqual(['chain/C.ts#helper']);
    expect(seeds('shop/SqlStore.ts', 'shop/SqlStore.ts#SqlStore')?.seeds).toEqual([
      'shop/SqlStore.ts#SqlStore',
      'shop/SqlStore.ts#SqlStore.save',
    ]);
  });

  it('seeds an unchanged file with all its symbols', () => {
    expect(seeds('chain/D.ts')).toMatchObject({
      seeds: ['chain/D.ts#', 'chain/D.ts#run'],
      fallback: false,
    });
  });

  it('falls back to all symbols when a changed file has no changed symbol', () => {
    expect(seeds('chain/E.ts')).toMatchObject({
      seeds: ['chain/E.ts#', 'chain/E.ts#run'],
      fallback: true,
    });
    const result = impact('chain/E.ts');
    expect(result.meta.note).toBe(FALLBACK_NOTE);
    expect(distances(result)).toEqual({ 'chain/E.ts': 0, 'chain/D.ts': -1 });
    expect(impact('chain/D.ts').meta).toMatchObject({ fallback: false, note: null });
  });

  it('seeds deleted symbols, whose callers come from base-side edges', () => {
    expect(seeds('shop/Db.ts')?.seeds).toEqual(['shop/Db.ts#Db.legacy']);
    const result = impact('shop/Db.ts');
    expect(distances(result)).toEqual({ 'shop/Db.ts': 0, 'shop/Checkout.ts': -1 });
    expect(result.graph.edges.map((e) => e.id)).toEqual([
      edgeId('shop/Checkout.ts#place', 'shop/Db.ts#Db.legacy', 'call'),
    ]);
    expect(result.graph.changes['shop/Db.ts#Db.legacy']?.status).toBe('deleted');
  });

  it('does not follow removed calls downstream', () => {
    // Checkout.place called the deleted Db.legacy at the base: a removed call, not a callee.
    const result = impact('shop/Checkout.ts', { down: 1 });
    expect(result.graph.edges.map((e) => e.id)).not.toContain(
      edgeId('shop/Checkout.ts#place', 'shop/Db.ts#Db.legacy', 'call'),
    );
    expect(distances(result)['shop/Db.ts']).toBeUndefined();
    expect(result.meta.nodes['shop/Checkout.ts']?.stubs.callees).toBe(0);
  });

  it('knows no unknown file and no symbol of another file', () => {
    expect(seeds('nope.ts')).toBeNull();
    expect(seeds('chain/C.ts', 'chain/D.ts#run')).toBeNull();
    expect(seeds('chain/C.ts', 'chain/C.ts#nope')).toBeNull();
  });
});

describe('computeImpact', () => {
  it('follows callers and callees to the requested depth', () => {
    expect(distances(impact('chain/C.ts'))).toEqual({
      'chain/C.ts': 0,
      'chain/B.ts': -1,
      'chain/D.ts': 1,
    });
    expect(distances(impact('chain/C.ts', { up: 2, down: 2 }))).toEqual({
      'chain/C.ts': 0,
      'chain/B.ts': -1,
      'chain/A.ts': -2,
      'chain/B.test.ts': -2,
      'chain/D.ts': 1,
      'chain/E.ts': 2,
    });
    expect(distances(impact('chain/B.ts', { up: 3, down: 3 }))).toEqual({
      'chain/B.ts': 0,
      'chain/A.ts': -1,
      'chain/B.test.ts': -1,
      'chain/C.ts': 1,
      'chain/D.ts': 2,
      'chain/E.ts': 3,
    });
    // Beyond the chain's length nothing more turns up.
    expect(distances(impact('chain/C.ts', { up: 9, down: 9 }))).toEqual(
      distances(impact('chain/C.ts', { up: 2, down: 2 })),
    );
  });

  it('takes separate depths for callers and callees', () => {
    const result = impact('chain/C.ts', { up: 2, down: 1 });
    expect(distances(result)).toEqual({
      'chain/C.ts': 0,
      'chain/B.ts': -1,
      'chain/A.ts': -2,
      'chain/B.test.ts': -2,
      'chain/D.ts': 1,
    });
    expect(layout(result)).toEqual([
      'chain/A.ts:flow:0',
      'chain/B.ts:flow:1',
      'chain/C.ts:flow:2',
      'chain/D.ts:flow:3',
      'chain/B.test.ts:test:null',
    ]);
    expect(result.meta.nodes['chain/D.ts']).toMatchObject({
      direction: 'down',
      stubs: { callers: 0, callees: 1 },
    });
    expect(result.meta.nodes['chain/A.ts']).toMatchObject({
      direction: 'up',
      stubs: { callers: 0, callees: 0 },
    });
  });

  it('does not count steps within a file', () => {
    const result = impact('chain/C.ts');
    expect(result.meta.nodes['chain/C.ts']?.symbols).toEqual([
      'chain/C.ts#run',
      'chain/C.ts#helper',
    ]);
    expect(result.graph.edges.map((e) => e.id)).toEqual([
      edgeId('chain/B.ts#run', 'chain/C.ts#run', 'call'),
      edgeId('chain/C.ts#helper', 'chain/D.ts#run', 'call'),
      edgeId('chain/C.ts#run', 'chain/C.ts#helper', 'call'),
    ]);
  });

  it('draws changed cards with all symbols and unchanged cards with their on-path symbols', () => {
    const result = impact('chain/C.ts', { up: 2 });
    const node = (path: string) => result.graph.nodes.find((n) => n.id === path);
    expect(node('chain/C.ts')).toMatchObject({
      changed: true,
      status: 'modified',
      symbolIds: ['chain/C.ts#', 'chain/C.ts#run', 'chain/C.ts#helper'],
      preview: [
        { kind: 'del', text: 'old' },
        { kind: 'add', text: 'new' },
      ],
    });
    expect(node('chain/B.ts')).toMatchObject({ changed: false, symbolIds: ['chain/B.ts#run'] });
    // Parents of listed symbols come along so the UI can resolve them.
    expect(Object.keys(result.graph.symbols)).toContain('chain/B.ts#');
    expect(result.graph.changes).toEqual({ 'chain/C.ts#run': changes.get('chain/C.ts#run') });
  });

  it('passes through interfaces for free', () => {
    const down = impact('shop/Checkout.ts');
    expect(distances(down)).toEqual({
      'shop/Checkout.ts': 0,
      'shop/IStore.ts': 1,
      'shop/SqlStore.ts': 1,
    });
    expect(down.meta.nodes['shop/IStore.ts']?.passThrough).toBe(true);
    expect(down.meta.nodes['shop/SqlStore.ts']?.passThrough).toBe(false);
    expect(layout(down)).toEqual([
      'shop/Checkout.ts:flow:0',
      'shop/IStore.ts:flow:1',
      'shop/SqlStore.ts:flow:2',
    ]);
    expect(distances(impact('shop/Checkout.ts', { down: 2 }))['shop/Db.ts']).toBe(2);

    const up = impact('shop/SqlStore.ts', {}, 'shop/SqlStore.ts#SqlStore.save');
    expect(distances(up)).toEqual({
      'shop/SqlStore.ts': 0,
      'shop/IStore.ts': 0,
      'shop/Checkout.ts': -1,
      'shop/Db.ts': 1,
    });
    expect(up.meta.nodes['shop/IStore.ts']).toMatchObject({ direction: 'up', passThrough: true });
    expect(layout(up)[0]).toBe('shop/Checkout.ts:flow:0');
  });

  it('passes through generated files for free', () => {
    const up = impact('api/OrdersEndpoint.ts');
    expect(distances(up)).toEqual({
      'api/OrdersEndpoint.ts': 0,
      'web/generated/api.ts': 0,
      'web/Orders.ts': -1,
      'api/OrderQuery.ts': 1,
    });
    expect(up.meta.nodes['web/generated/api.ts']?.passThrough).toBe(true);
    expect(layout(up)).toEqual([
      'web/Orders.ts:flow:0',
      'web/generated/api.ts:flow:1',
      'api/OrdersEndpoint.ts:flow:2',
      'api/OrderQuery.ts:flow:3',
    ]);
    expect(distances(impact('web/Orders.ts'))).toEqual({
      'web/Orders.ts': 0,
      'web/generated/api.ts': 0,
      'api/OrdersEndpoint.ts': 1,
    });
  });

  it('counts a free hop again after three in a row', () => {
    expect(distances(impact('cap/X.ts'))).toEqual({
      'cap/X.ts': 0,
      'cap/generated/g1.ts': 0,
      'cap/generated/g2.ts': 0,
      'cap/generated/g3.ts': 0,
      'cap/generated/g4.ts': 1,
    });
    expect(distances(impact('cap/X.ts', { down: 2 }))['cap/Y.ts']).toBe(2);
  });

  it('terminates on cycles, each file at its smallest distance', () => {
    const result = impact('cycle/P.ts', { up: 5, down: 5 });
    expect(distances(result)).toEqual({ 'cycle/P.ts': 0, 'cycle/Q.ts': 1, 'cycle/R.ts': -1 });
    expect(result.graph.edges).toHaveLength(3);
  });

  it('keeps the nearest cards within the budget and counts the rest', () => {
    const result = impact('hub/Hub.ts');
    expect(result.meta).toMatchObject({ shown: 150, total: 201 });
    expect(result.graph.nodes).toHaveLength(150);
    expect(result.meta.nodes['hub/Hub.ts']?.stubs).toEqual({ callers: 51, callees: 0 });
    expect(result.graph.edges).toHaveLength(149);

    const deeper = impact('hub/Hub.ts', { up: 2 });
    expect(deeper.meta).toMatchObject({ shown: 150, total: 202 });
    expect(deeper.meta.nodes['hub/Root.ts']).toBeUndefined();

    const all = impact('hub/Hub.ts', { maxFiles: 1000 });
    expect(all.meta).toMatchObject({ shown: 201, total: 201 });
    expect(all.meta.nodes['hub/Hub.ts']?.stubs.callers).toBe(0);
    expect(all.meta.nodes['hub/callers/C000.ts']?.stubs).toEqual({ callers: 1, callees: 0 });

    const one = impact('hub/Hub.ts', { maxFiles: 1 });
    expect(one.meta).toMatchObject({ shown: 1, total: 201 });
    expect(one.graph.edges).toEqual([]);
  });

  it('follows type uses and guesses only when enabled, wiring never', () => {
    const cards = (options: Partial<ImpactOptions>) =>
      Object.keys(impact('types/Model.ts', options).meta.nodes).sort();
    expect(cards({})).toEqual(['types/Model.ts']);
    expect(cards({ typeUses: true })).toEqual([
      'types/Admin.ts',
      'types/Model.ts',
      'types/User.ts',
    ]);
    expect(cards({ guesses: true })).toEqual(['types/Guess.ts', 'types/Model.ts']);
    expect(cards({ typeUses: true, guesses: true, up: 3 })).not.toContain('types/Wiring.ts');
  });

  it('groups tests reached upstream and does not traverse them', () => {
    const result = impact('chain/B.ts', { up: 3 });
    const test = result.graph.nodes.find((n) => n.id === 'chain/B.test.ts');
    expect(test).toMatchObject({ group: 'test', column: null, subject: 'chain/B.ts' });
    expect(result.meta.tests).toBe(1);
    expect(result.meta.nodes['chain/B.test.ts']?.stubs).toEqual({ callers: 0, callees: 0 });
    expect(result.meta.nodes['tools/Runner.ts']).toBeUndefined();
  });

  it('traverses the callees of a focused test', () => {
    const result = impact('chain/B.test.ts', { up: 2, down: 2 });
    expect(distances(result)).toEqual({
      'chain/B.test.ts': 0,
      'tools/Runner.ts': -1,
      'chain/B.ts': 1,
      'chain/C.ts': 2,
    });
    expect(result.graph.nodes.every((n) => n.group === 'flow')).toBe(true);
  });

  it('produces a graph in the /api/graph wire format', () => {
    const { graph, meta } = impact('chain/C.ts', { up: 2, down: 2 });
    expect(decodeGraph(JSON.parse(JSON.stringify(encodeGraph(graph))))).toEqual(graph);
    expect(meta).toMatchObject({
      focus: { path: 'chain/C.ts', symbolId: null },
      seeds: ['chain/C.ts#run'],
      up: 2,
      down: 2,
      typeUses: false,
      guesses: false,
      shown: 6,
      total: 6,
    });
    expect(Object.keys(meta.nodes).sort()).toEqual(graph.nodes.map((n) => n.id).sort());
  });
});
