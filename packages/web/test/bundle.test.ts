import type { Edge, EdgeConfidence } from '@graph-review/core';
import { describe, expect, it } from 'vitest';
import { bundleEdges, bundleId, edgeScale } from '../src/graph/bundle.js';
import {
  HEADER_HANDLE,
  inHandle,
  outHandle,
  type EdgeStyle,
  type EdgeView,
} from '../src/graph/model.js';

function symbolEdge(from: string, to: string, confidence: EdgeConfidence = 'exact'): Edge {
  const [fromPath = '', toPath = ''] = [from.split('#')[0], to.split('#')[0]];
  return {
    id: `${from}->${to}:call`,
    kind: 'call',
    confidence,
    from: { symbolId: from, path: fromPath, line: 1 },
    to: { symbolId: to, path: toPath },
    analyzer: 'test',
  };
}

/** An edge view between rows `from` and `to` (`Path#Name`), drawing one call per entry of `calls`. */
function view(
  from: string,
  to: string,
  options: { style?: EdgeStyle; confidence?: EdgeConfidence; calls?: number } = {},
): EdgeView {
  const { style = 'flow', confidence = 'exact', calls = 1 } = options;
  const source = from.split('#')[0] ?? '';
  const target = to.split('#')[0] ?? '';
  const sourceHandle = outHandle(from);
  const targetHandle = inHandle(to);
  return {
    id: `${source}|${sourceHandle}|${target}|${targetHandle}`,
    source,
    target,
    sourceHandle,
    targetHandle,
    style,
    confidence,
    edges: Array.from({ length: calls }, (_, i) =>
      symbolEdge(i === 0 ? from : `${from}${i}`, to, confidence),
    ),
  };
}

function testView(source: string, target: string): EdgeView {
  return {
    id: `test|${source}|${target}`,
    source,
    target,
    sourceHandle: HEADER_HANDLE,
    targetHandle: HEADER_HANDLE,
    style: 'test',
    confidence: 'likely',
    edges: [],
  };
}

describe('bundleEdges', () => {
  it('merges the views of a card pair into one header-to-header line', () => {
    const views = [view('A#a1', 'B#b1'), view('A#a2', 'B#b2'), view('A#a3', 'B#b1')];
    const [line, ...rest] = bundleEdges(views, null);
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      id: bundleId('A', 'B'),
      source: 'A',
      target: 'B',
      sourceHandle: HEADER_HANDLE,
      targetHandle: HEADER_HANDLE,
      bundled: true,
      count: 3,
      viewIds: views.map((v) => v.id),
    });
    expect(line?.edges).toEqual(views.flatMap((v) => v.edges));
  });

  it('keeps the direction: A → B and B → A are separate lines', () => {
    const lines = bundleEdges(
      [view('A#a1', 'B#b1'), view('B#b1', 'A#a1'), view('A#a2', 'B#b2'), view('B#b2', 'A#a2')],
      null,
    );
    expect(lines.map((l) => l.id)).toEqual([bundleId('A', 'B'), bundleId('B', 'A')]);
  });

  it('keeps a single-view pair as it is, with its row handles', () => {
    const single = view('A#a1', 'B#b1', { calls: 2 });
    const [line] = bundleEdges([single], null);
    expect(line).toEqual({ ...single, viewIds: [single.id], count: 2, bundled: false });
  });

  it('keeps the edges of the detailed card per row', () => {
    const toB = [view('A#a1', 'B#b1'), view('A#a2', 'B#b2')];
    const fromB = [view('B#b1', 'C#c1'), view('B#b2', 'C#c1')];
    const elsewhere = [view('A#a1', 'C#c1'), view('A#a2', 'C#c2')];
    const lines = bundleEdges([...toB, ...fromB, ...elsewhere], 'B');
    expect(lines.map((l) => l.id)).toEqual([
      ...toB.map((v) => v.id),
      ...fromB.map((v) => v.id),
      bundleId('A', 'C'),
    ]);
    expect(lines.filter((l) => l.bundled).map((l) => l.id)).toEqual([bundleId('A', 'C')]);
    // Without a detailed card the same views make three lines.
    expect(bundleEdges([...toB, ...fromB, ...elsewhere], null)).toHaveLength(3);
  });

  it('takes the strongest style: bridge over flow over weak over test', () => {
    const styleOf = (...styles: EdgeStyle[]) =>
      bundleEdges(
        styles.map((style, i) => view(`A#a${i}`, `B#b${i}`, { style })),
        null,
      )[0]?.style;
    expect(styleOf('test', 'weak')).toBe('weak');
    expect(styleOf('weak', 'flow', 'test')).toBe('flow');
    expect(styleOf('flow', 'bridge', 'weak')).toBe('bridge');
  });

  it('takes the strongest confidence: exact over likely over guess', () => {
    const confidenceOf = (...confidences: EdgeConfidence[]) =>
      bundleEdges(
        confidences.map((confidence, i) => view(`A#a${i}`, `B#b${i}`, { confidence })),
        null,
      )[0]?.confidence;
    expect(confidenceOf('guess', 'likely')).toBe('likely');
    expect(confidenceOf('guess', 'exact', 'likely')).toBe('exact');
    expect(confidenceOf('guess', 'guess')).toBe('guess');
  });

  it('counts the calls of all merged views', () => {
    const [line] = bundleEdges(
      [view('A#a1', 'B#b1', { calls: 3 }), view('A#a2', 'B#b2', { calls: 2 })],
      null,
    );
    expect(line?.count).toBe(5);
    expect(line?.edges).toHaveLength(5);
  });

  it('counts a test link as one', () => {
    const [alone] = bundleEdges([testView('T', 'A')], null);
    expect(alone).toMatchObject({ count: 1, bundled: false, style: 'test' });
    const [merged] = bundleEdges([testView('T', 'A'), view('T#t1', 'A#a1')], null);
    expect(merged).toMatchObject({ count: 2, bundled: true, style: 'flow', confidence: 'exact' });
    expect(merged?.edges).toHaveLength(1);
  });
});

describe('edgeScale', () => {
  it('is 1 for one call and grows slowly up to 3', () => {
    expect(edgeScale(0)).toBe(1);
    expect(edgeScale(1)).toBe(1);
    expect(edgeScale(2)).toBeCloseTo(1.6);
    expect(edgeScale(4)).toBeGreaterThan(edgeScale(2));
    expect(edgeScale(1000)).toBe(3);
  });
});
