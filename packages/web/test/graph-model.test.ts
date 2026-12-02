import type { CodeSymbol, Edge, FileNode, Graph } from '@graph-review/core';
import { describe, expect, it } from 'vitest';
import { CARD, GraphModel, rowOffset, viewGraph, type FileCard } from '../src/graph/model.js';

function symbol(path: string, name: string, parentId: string | null = null, line = 1): CodeSymbol {
  return {
    id: `${path}#${name}`,
    name,
    qualifiedName: name,
    kind: parentId ? 'method' : 'class',
    language: 'csharp',
    path,
    range: { startLine: line, startColumn: 1, endLine: line + 1, endColumn: 1 },
    parentId,
    signature: null,
    exported: true,
    supertypes: [],
  };
}

function file(
  path: string,
  changed: boolean,
  symbolIds: string[],
  extra: Partial<FileNode> = {},
): FileNode {
  return {
    kind: 'file',
    id: path,
    path,
    changed,
    status: changed ? 'modified' : null,
    additions: 1,
    deletions: 0,
    category: 'source',
    group: 'flow',
    layer: null,
    column: 0,
    entryPoint: false,
    language: 'csharp',
    symbolIds,
    collapsedInto: null,
    subject: null,
    preview: [],
    ...extra,
  };
}

function edge(from: CodeSymbol, to: CodeSymbol, kind: Edge['kind'] = 'call'): Edge {
  return {
    id: `${from.id}->${to.id}:${kind}`,
    kind,
    confidence: 'exact',
    from: { symbolId: from.id, path: from.path, line: from.range.startLine },
    to: { symbolId: to.id, path: to.path },
    analyzer: 'test',
  };
}

const A = symbol('A', 'A');
const aRun = symbol('A', 'Run', A.id, 2);
const aIdle = symbol('A', 'Idle', A.id, 4);
const B = symbol('B', 'B');
const bExec = symbol('B', 'Exec', B.id, 2);
const C = symbol('C', 'C');
const cDo = symbol('C', 'Do', C.id, 2);
const D = symbol('D', 'D');
const dEnd = symbol('D', 'End', D.id, 2);
const T = symbol('T', 'T');

const graph: Graph = {
  nodes: [
    file('A', true, [A.id, aRun.id, aIdle.id]),
    file('B', false, [B.id, bExec.id], { collapsedInto: 'collapsed:B', column: 1 }),
    file('C', false, [C.id, cDo.id], { collapsedInto: 'collapsed:B', column: 2 }),
    { kind: 'collapsed', id: 'collapsed:B', paths: ['B', 'C'], group: 'flow', column: 1 },
    file('D', true, [D.id, dEnd.id], { column: 3 }),
    file('T', true, [T.id], { group: 'test', column: null, category: 'test', subject: 'A' }),
  ],
  edges: [edge(aRun, bExec), edge(bExec, cDo), edge(cDo, dEnd), edge(A, D, 'reference')],
  symbols: Object.fromEntries([A, aRun, aIdle, B, bExec, C, cDo, D, dEnd, T].map((s) => [s.id, s])),
  changes: {
    [aRun.id]: { status: 'modified', additions: 2, deletions: 1 },
    [dEnd.id]: { status: 'added', additions: 3, deletions: 0 },
  },
};

describe('graph view model', () => {
  const model = new GraphModel(graph);

  it('shows collapsed chains as one card and routes edges through it', () => {
    const view = viewGraph(model, {
      expandedChains: new Set(),
      expandedFiles: new Set(),
      reviewed: new Set(),
    });
    expect(view.cards.map((c) => c.id)).toEqual(['A', 'collapsed:B', 'D', 'T']);
    expect(
      view.edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle, e.style]),
    ).toEqual([
      ['A', `out:${aRun.id}`, 'collapsed:B', 'card', 'flow'],
      ['collapsed:B', 'card', 'D', `in:${dEnd.id}`, 'flow'],
      // The type use attaches to the header: A's class row is not listed (unchanged, no calls).
      ['A', 'card', 'D', 'card', 'weak'],
      ['T', 'card', 'A', 'card', 'test'],
    ]);
    const a = view.cards[0] as FileCard;
    expect(a.rows.map((r) => [r.symbol.name, r.depth])).toEqual([['Run', 0]]);
    expect(a.hiddenRows).toBe(2);
    expect(a.height).toBe(CARD.header + 2 * CARD.row + CARD.footer);
    expect(rowOffset(a, aRun.id)).toBe(CARD.header + CARD.row / 2);
  });

  it('lists on-path symbols of expanded chain members and all symbols of expanded files', () => {
    const view = viewGraph(model, {
      expandedChains: new Set(['collapsed:B']),
      expandedFiles: new Set(['A']),
      reviewed: new Set(),
    });
    expect(view.cards.map((c) => c.id)).toEqual(['A', 'B', 'C', 'D', 'T']);
    const rows = Object.fromEntries(
      view.cards.flatMap((c) =>
        c.kind === 'file'
          ? [[c.id, c.rows.map((r) => `${'  '.repeat(r.depth)}${r.symbol.name}`)]]
          : [],
      ),
    );
    expect(rows).toEqual({
      A: ['A', '  Run', '  Idle'],
      B: ['Exec'],
      C: ['Do'],
      D: ['End'],
      T: [],
    });
  });

  it('shrinks reviewed cards to a header and keeps their edges', () => {
    const view = viewGraph(model, {
      expandedChains: new Set(),
      expandedFiles: new Set(),
      reviewed: new Set(['A']),
    });
    const a = view.cards[0] as FileCard;
    expect(a).toMatchObject({ reviewed: true, rows: [], height: CARD.reviewedHeight });
    expect(rowOffset(a, aRun.id)).toBe(CARD.reviewedHeight / 2);
    expect(view.edges.filter((e) => e.source === 'A' || e.target === 'A')).toHaveLength(3);
    expect(view.edges[0]).toMatchObject({
      source: 'A',
      sourceHandle: 'card',
      target: 'collapsed:B',
    });
  });

  it('traces whole chains and lists callers and callees across files', () => {
    const traced = [...model.trace({ symbols: [bExec.id] })].map((e) => e.id).sort();
    expect(traced).toEqual([edge(aRun, bExec).id, edge(bExec, cDo).id, edge(cDo, dEnd).id].sort());
    expect(model.callees('A', aRun.id).map((e) => e.to.symbolId)).toEqual([bExec.id]);
    expect(model.callers('D', null).map((e) => e.from.symbolId)).toEqual([A.id, cDo.id].sort());
  });
});
