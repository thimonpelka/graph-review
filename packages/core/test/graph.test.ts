import {
  buildGraph,
  computeSymbolChanges,
  edgeId,
  moduleSymbolId,
  SymbolTable,
  type CodeSymbol,
  type Edge,
  type EdgeConfidence,
  type EdgeKind,
  type FileDiff,
  type GraphBuildInput,
  type PathInfo,
} from '@graph-review/core';
import { describe, expect, it } from 'vitest';

function symbol(path: string, name: string, startLine = 1, endLine = 3): CodeSymbol {
  return {
    id: `${path}#${name}`,
    name,
    qualifiedName: name,
    kind: 'function',
    language: 'typescript',
    path,
    range: { startLine, startColumn: 1, endLine, endColumn: 1 },
    parentId: null,
    signature: null,
    exported: true,
    supertypes: [],
  };
}

function edge(
  from: string,
  to: string,
  kind: EdgeKind = 'call',
  confidence: EdgeConfidence = 'exact',
): Edge {
  const fromId = `${from}#f`;
  const toId = `${to}#f`;
  return {
    id: edgeId(fromId, toId, kind),
    kind,
    confidence,
    from: { symbolId: fromId, path: from, line: 2 },
    to: { symbolId: toId, path: to },
    analyzer: 'test',
  };
}

function diff(path: string, overrides: Partial<FileDiff> = {}): FileDiff {
  return {
    path,
    oldPath: path,
    newPath: path,
    status: 'modified',
    similarity: null,
    oldMode: '100644',
    newMode: '100644',
    oldBlob: 'a',
    newBlob: 'b',
    binary: false,
    submodule: false,
    additions: 1,
    deletions: 0,
    diffHash: 'h',
    hunks: [],
    ...overrides,
  };
}

function graph(
  changed: string[],
  edges: Edge[],
  options: Partial<GraphBuildInput['options']> & {
    describe?: (path: string) => Partial<PathInfo>;
  } = {},
) {
  const paths = new Set([...changed, ...edges.flatMap((e) => [e.from.path, e.to.path])]);
  const { describe = () => ({}), ...rest } = options;
  const info = (path: string): PathInfo => ({
    category: path.includes('gen/') ? 'generated' : path.endsWith('.test.ts') ? 'test' : 'source',
    layer: null,
    entryPoint: false,
    ...describe(path),
  });
  return buildGraph({
    files: changed.map((path) => ({ diff: diff(path), category: info(path).category })),
    index: new SymbolTable([...paths].map((p) => symbol(p, 'f'))),
    deleted: [],
    changes: new Map(),
    edges,
    describe: info,
    options: { collapseThreshold: 3, contextDepth: 2, layers: [], previewLines: 3, ...rest },
  });
}

const summary = (g: ReturnType<typeof graph>) =>
  g.nodes.map((n) =>
    n.kind === 'file' ? `${n.id}:${n.group}:${n.column}` : `${n.id}:${n.paths.length}`,
  );

describe('buildGraph', () => {
  it('pulls in unchanged files only on short flow paths between changed files', () => {
    const edges = [
      edge('A', 'u1'),
      edge('u1', 'u2'),
      edge('u2', 'B'),
      edge('A', 'x'),
      edge('C', 'w', 'reference'),
      edge('w', 'D'),
    ];
    // References (C -> w) do not pull in context, so C and D stay unconnected.
    expect(summary(graph(['A', 'B', 'C', 'D'], edges, { contextDepth: 2 }))).toEqual([
      'A:flow:0',
      'u1:flow:1',
      'u2:flow:2',
      'B:flow:3',
      'C:unconnected:null',
      'D:unconnected:null',
    ]);
    // One unchanged file allowed: the two-file path is cut, A and B become unconnected.
    expect(summary(graph(['A', 'B'], edges, { contextDepth: 1 }))).toEqual([
      'A:unconnected:null',
      'B:unconnected:null',
    ]);
    // Guesses never pull in context.
    expect(summary(graph(['A', 'B'], [edge('A', 'u', 'call', 'guess'), edge('u', 'B')]))).toEqual([
      'A:unconnected:null',
      'B:unconnected:null',
    ]);
  });

  it('collapses unchanged chains longer than the threshold and keeps their members', () => {
    const chain = ['m1', 'm2', 'm3', 'm4'];
    const edges = [
      edge('A', 'm1'),
      edge('m1', 'm2'),
      edge('m2', 'm3'),
      edge('m3', 'm4'),
      edge('m4', 'B'),
    ];
    const g = graph(['A', 'B'], edges, { contextDepth: 5 });
    const collapsed = g.nodes.find((n) => n.kind === 'collapsed');
    expect(collapsed).toEqual({
      kind: 'collapsed',
      id: 'collapsed:m1',
      paths: chain,
      group: 'flow',
      column: 1,
    });
    expect(
      g.nodes.filter((n) => n.kind === 'file' && n.collapsedInto === 'collapsed:m1'),
    ).toHaveLength(4);
    expect(
      graph(['A', 'B'], edges, { contextDepth: 5, collapseThreshold: 4 }).nodes.some(
        (n) => n.kind === 'collapsed',
      ),
    ).toBe(false);
  });

  it('orders columns by call depth, layer bands and entry points, breaking cycles deterministically', () => {
    const layers = {
      'api/E': 'endpoint',
      'svc/S': 'service',
      'svc/T': 'service',
      'web/P': 'page',
    } as Record<string, string>;
    const g = graph(
      ['web/P', 'api/E', 'svc/S', 'svc/T', 'X'],
      [
        edge('web/P', 'api/E', 'bridge'),
        edge('api/E', 'svc/S'),
        edge('svc/S', 'svc/T'),
        edge('svc/T', 'svc/S'),
        edge('X', 'svc/T'),
        edge('svc/T', 'api/E'),
      ],
      {
        layers: ['page', 'endpoint', 'service'],
        describe: (p) => ({ layer: layers[p] ?? null, entryPoint: p === 'web/P' }),
      },
    );
    // The S <-> T cycle is cut where the walk from the entry point (P -> E -> S -> T) closes it.
    expect(summary(g)).toEqual([
      'X:flow:0',
      'web/P:flow:0',
      'api/E:flow:1',
      'svc/S:flow:2',
      'svc/T:flow:3',
    ]);
    expect(g.nodes.filter((n) => n.kind === 'file' && n.entryPoint).map((n) => n.id)).toEqual([
      'X',
      'web/P',
    ]);
  });

  it('puts tests, unconnected generated files and isolated files into side groups', () => {
    const g = graph(
      [
        'A',
        'B',
        'gen/client.ts',
        'gen/unused.ts',
        'A.test.ts',
        'Lonely.test.ts',
        'Lonely',
        'readme.md',
      ],
      [
        edge('A', 'gen/client.ts'),
        edge('gen/client.ts', 'B', 'bridge'),
        edge('A.test.ts', 'A'),
        edge('A.test.ts', 'B'),
        edge('A.test.ts', 'A', 'reference'),
      ],
    );
    expect(summary(g)).toEqual([
      'A:flow:0',
      'gen/client.ts:flow:1',
      'B:flow:2',
      'A.test.ts:test:null',
      'Lonely.test.ts:test:null',
      'gen/unused.ts:generated:null',
      'Lonely:unconnected:null',
      'readme.md:unconnected:null',
    ]);
    const subjects = Object.fromEntries(
      g.nodes.flatMap((n) => (n.kind === 'file' && n.group === 'test' ? [[n.id, n.subject]] : [])),
    );
    expect(subjects).toEqual({ 'A.test.ts': 'A', 'Lonely.test.ts': 'Lonely' });
  });
});

describe('computeSymbolChanges', () => {
  const lines = (kind: 'add' | 'del', from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind,
      text: '',
      oldLine: kind === 'del' ? from + i : null,
      newLine: kind === 'add' ? from + i : null,
      noNewlineAtEof: false,
    }));

  it('attributes lines to innermost symbols and re-keys renamed files', () => {
    const file = diff('new.ts', {
      oldPath: 'old.ts',
      newPath: 'new.ts',
      status: 'renamed',
      hunks: [
        {
          oldStart: 1,
          oldLines: 9,
          newStart: 1,
          newLines: 9,
          section: '',
          lines: [
            ...lines('del', 2, 1),
            ...lines('del', 8, 1),
            ...lines('add', 2, 2),
            ...lines('add', 12, 1),
          ],
        },
      ],
    });
    const cls = { ...symbol('new.ts', 'C', 1, 20), kind: 'class' as const };
    const head = [
      {
        ...symbol('new.ts', moduleSymbolId('new.ts').slice(7), 1, 30),
        id: moduleSymbolId('new.ts'),
        kind: 'module' as const,
      },
      cls,
      { ...symbol('new.ts', 'C.m', 2, 4), parentId: cls.id },
      symbol('new.ts', 'added', 11, 13),
    ];
    const base = [
      { ...head[0]!, id: moduleSymbolId('old.ts'), path: 'old.ts' },
      { ...symbol('old.ts', 'C', 1, 20), kind: 'class' as const },
      { ...symbol('old.ts', 'C.m', 2, 4) },
      symbol('old.ts', 'gone', 7, 9),
    ];
    const tables = { head: new SymbolTable(head), base: new SymbolTable(base) };
    const { changes, deleted } = computeSymbolChanges([file], {
      head: (p) => tables.head.inFile(p),
      base: (p) => tables.base.inFile(p),
    });
    expect(Object.fromEntries(changes)).toEqual({
      'new.ts#C.m': { status: 'modified', additions: 2, deletions: 1 },
      'new.ts#added': { status: 'added', additions: 1, deletions: 0 },
      'new.ts#gone': { status: 'deleted', additions: 0, deletions: 1 },
    });
    expect(deleted.map((s) => [s.id, s.path])).toEqual([['new.ts#gone', 'new.ts']]);
  });
});
