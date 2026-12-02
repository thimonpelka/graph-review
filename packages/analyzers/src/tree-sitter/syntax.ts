import type { SourceRange } from '@graph-review/core';
import type { Node } from 'web-tree-sitter';

export function rangeOf(node: Node): SourceRange {
  return {
    startLine: node.startPosition.row + 1,
    startColumn: node.startPosition.column + 1,
    endLine: node.endPosition.row + 1,
    endColumn: node.endPosition.column + 1,
  };
}

/** Whitespace-collapsed source text, cut at `max` characters. */
export function compactText(text: string, max = 200): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

/** Allocates unique symbol ids within a file: the second `Foo` becomes `Foo~2`. */
export class IdAllocator {
  private readonly seen = new Map<string, number>();

  constructor(private readonly path: string) {}

  next(qualifiedName: string): string {
    const count = (this.seen.get(qualifiedName) ?? 0) + 1;
    this.seen.set(qualifiedName, count);
    return `${this.path}#${qualifiedName}${count > 1 ? `~${count}` : ''}`;
  }
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
