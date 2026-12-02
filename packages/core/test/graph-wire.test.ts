import {
  decodeGraph,
  edgeId,
  encodeGraph,
  type CodeSymbol,
  type Edge,
  type Graph,
  type ReviewGraph,
  type WireGraph,
} from '@graph-review/core';
import { describe, expect, it } from 'vitest';

function symbol(path: string, name: string, parentId: string | null = null): CodeSymbol {
  return {
    id: `${path}#${name}`,
    name: name.slice(name.lastIndexOf('.') + 1),
    qualifiedName: name,
    kind: parentId ? 'method' : 'class',
    language: 'csharp',
    path,
    range: { startLine: 2, startColumn: 3, endLine: 9, endColumn: 4 },
    parentId,
    signature: parentId ? `void ${name}()` : null,
    exported: true,
    supertypes: ['IFoo'],
    tags: ['static'],
  };
}

function edge(from: string, to: string, kind: Edge['kind'], fromPath: string, toPath: string) {
  return {
    id: edgeId(from, to, kind),
    kind,
    confidence: 'likely' as const,
    from: { symbolId: from, path: fromPath, line: 5 },
    to: { symbolId: to, path: toPath },
    analyzer: 'csharp',
  };
}

const A = 'src/A.cs';
const B = 'src/B.cs';
const classA = symbol(A, 'A');
const runA = symbol(A, 'A.Run', classA.id);
const classB = symbol(B, 'B');

const graph: Graph = {
  nodes: [
    {
      kind: 'file',
      id: A,
      path: A,
      changed: true,
      status: 'modified',
      additions: 2,
      deletions: 1,
      category: 'source',
      group: 'flow',
      layer: 'service',
      column: 0,
      entryPoint: true,
      language: 'csharp',
      symbolIds: [classA.id, runA.id],
      collapsedInto: null,
      subject: null,
      preview: [{ kind: 'add', text: 'x' }],
    },
    { kind: 'collapsed', id: `collapsed:${B}`, paths: [B], group: 'flow', column: 1 },
  ],
  edges: [
    edge(runA.id, classB.id, 'call', A, B),
    // An endpoint outside the symbol table (not expected from the builder, but representable).
    edge(runA.id, 'src/C.cs#C', 'reference', A, 'src/C.cs'),
  ],
  symbols: { [classA.id]: classA, [runA.id]: runA, [classB.id]: classB },
  changes: { [runA.id]: { status: 'modified', additions: 2, deletions: 1 } },
};

describe('graph wire form', () => {
  it('round-trips everything the UI uses', () => {
    const wire = JSON.parse(JSON.stringify(encodeGraph(graph))) as WireGraph;
    const decoded = decodeGraph(wire);
    const expected: ReviewGraph = {
      nodes: graph.nodes,
      edges: graph.edges.map(({ analyzer: _, ...rest }) => rest),
      symbols: Object.fromEntries(
        Object.values(graph.symbols).map((s) => [
          s.id,
          {
            id: s.id,
            name: s.name,
            qualifiedName: s.qualifiedName,
            kind: s.kind,
            path: s.path,
            parentId: s.parentId,
            signature: s.signature,
            range: { startLine: s.range.startLine, endLine: s.range.endLine },
          },
        ]),
      ),
      changes: graph.changes,
    };
    expect(decoded).toEqual(expected);
  });

  it('sends each path once', () => {
    const text = JSON.stringify(encodeGraph(graph));
    expect(text.split(B).length - 1).toBe(3); // path table, chain node id and its member list
  });
});
