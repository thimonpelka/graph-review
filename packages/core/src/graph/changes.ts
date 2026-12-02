import type { FileDiff } from '../model/diff.js';
import type { SymbolChange } from '../model/graph.js';
import type { CodeSymbol, SymbolId } from '../model/symbol.js';
import { innermostSymbolAt } from './symbol-table.js';

export interface SymbolsBySide {
  /** Head-side symbols of a path, sorted in source order. */
  head(path: string): readonly CodeSymbol[];
  /** Base-side symbols of a path, sorted in source order. */
  base(path: string): readonly CodeSymbol[];
}

export interface SymbolChanges {
  changes: Map<SymbolId, SymbolChange>;
  /** Base-side symbols that no longer exist at the head (re-keyed to the new path on renames). */
  deleted: CodeSymbol[];
}

/**
 * Attributes every added line to the innermost head symbol containing it and every deleted
 * line to the innermost base symbol. Symbols only on one side are added / deleted.
 */
export function computeSymbolChanges(
  files: readonly FileDiff[],
  sides: SymbolsBySide,
): SymbolChanges {
  const changes = new Map<SymbolId, SymbolChange>();
  const deleted: CodeSymbol[] = [];
  const bump = (id: SymbolId, status: SymbolChange['status'], add: number, del: number) => {
    const change = changes.get(id) ?? { status, additions: 0, deletions: 0 };
    change.additions += add;
    change.deletions += del;
    changes.set(id, change);
  };

  for (const file of files) {
    const head = file.newPath ? sides.head(file.newPath) : [];
    const rawBase = file.oldPath ? sides.base(file.oldPath) : [];
    const base =
      file.oldPath && file.newPath && file.oldPath !== file.newPath
        ? rawBase.map((s) => rekey(s, file.oldPath ?? '', file.newPath ?? ''))
        : rawBase;
    const headIds = new Set(head.map((s) => s.id));
    const baseIds = new Set(base.map((s) => s.id));

    for (const symbol of head) {
      if (!baseIds.has(symbol.id)) bump(symbol.id, 'added', 0, 0);
    }
    for (const symbol of base) {
      if (!headIds.has(symbol.id)) {
        bump(symbol.id, 'deleted', 0, 0);
        deleted.push(symbol);
      }
    }
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === 'add' && line.newLine !== null) {
          const symbol = innermostSymbolAt(head, line.newLine);
          if (symbol) bump(symbol.id, 'modified', 1, 0);
        } else if (line.kind === 'del' && line.oldLine !== null) {
          const symbol = innermostSymbolAt(base, line.oldLine);
          if (symbol) bump(symbol.id, 'modified', 0, 1);
        }
      }
    }
  }
  return { changes, deleted };
}

function rekey(symbol: CodeSymbol, oldPath: string, newPath: string): CodeSymbol {
  const swap = (id: string) =>
    id.startsWith(`${oldPath}#`) ? newPath + id.slice(oldPath.length) : id;
  return {
    ...symbol,
    id: swap(symbol.id),
    path: newPath,
    parentId: symbol.parentId === null ? null : swap(symbol.parentId),
  };
}
