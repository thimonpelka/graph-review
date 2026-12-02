import type { CodeSymbol, Edge, EdgeConfidence, EdgeKind, Reference } from '@graph-review/core';
import { edgeId, moduleSymbolId } from '@graph-review/core';

const RANK: Record<EdgeConfidence, number> = { exact: 0, likely: 1, guess: 2 };

/** Deduplicates edges per (from, to, kind), keeping the first line and the best confidence. */
export class EdgeCollector {
  private readonly edges = new Map<string, Edge>();

  constructor(private readonly analyzer: string) {}

  add(ref: Reference, target: CodeSymbol, kind: EdgeKind, confidence: EdgeConfidence): void {
    this.addEdge(
      { symbolId: ref.fromSymbolId ?? moduleSymbolId(ref.path), path: ref.path, line: ref.line },
      target,
      kind,
      confidence,
    );
  }

  addEdge(
    from: Edge['from'],
    target: CodeSymbol,
    kind: EdgeKind,
    confidence: EdgeConfidence,
  ): void {
    if (from.symbolId === target.id) return;
    const id = edgeId(from.symbolId, target.id, kind);
    const existing = this.edges.get(id);
    if (existing) {
      if (from.line < existing.from.line) existing.from.line = from.line;
      if (RANK[confidence] < RANK[existing.confidence]) existing.confidence = confidence;
      return;
    }
    this.edges.set(id, {
      id,
      kind,
      confidence,
      from: { ...from },
      to: { symbolId: target.id, path: target.path },
      analyzer: this.analyzer,
    });
  }

  result(): Edge[] {
    return [...this.edges.values()];
  }
}
