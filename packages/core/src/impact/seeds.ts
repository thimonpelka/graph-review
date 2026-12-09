import type { SymbolId } from '../model/symbol.js';
import type { ImpactIndex } from './impact-index.js';

/** Where an impact traversal starts. */
export interface ImpactSeeds {
  /** The focused file. */
  path: string;
  /** The focused symbol; null when the whole file is focused. */
  symbolId: SymbolId | null;
  seeds: SymbolId[];
  /** The file is changed but none of its symbols is, so all its symbols are seeds. */
  fallback: boolean;
}

/**
 * The seeds of an impact view focused on `path` (and `symbolId`, when one is selected):
 * - a selected symbol: that symbol and its members, changed or not;
 * - a changed file: its changed symbols, deleted ones included;
 * - a changed file without changed symbols: all its symbols (`fallback`);
 * - an unchanged file: all its symbols.
 *
 * Null when the index does not know the file, or the symbol is not declared in it.
 */
export function seedsFor(
  index: ImpactIndex,
  path: string,
  symbolId: SymbolId | null,
): ImpactSeeds | null {
  const file = index.fileIndex(path);
  if (file === undefined) return null;
  const ids = (symbols: readonly number[]) => symbols.map((s) => index.symbolAt(s).id);

  if (symbolId !== null) {
    const symbol = index.symbolIndex(symbolId);
    if (symbol === undefined || index.fileOf(symbol) !== file) return null;
    const seeds: number[] = [];
    const visit = (s: number) => {
      seeds.push(s);
      for (const child of index.childrenOf(s)) visit(child);
    };
    visit(symbol);
    return { path, symbolId, seeds: ids(seeds), fallback: false };
  }

  const all = index.symbolsOf(file);
  if (index.fileAt(file).status === null)
    return { path, symbolId: null, seeds: ids(all), fallback: false };
  const changed = all.filter((s) => index.change(s) !== undefined);
  return changed.length > 0
    ? { path, symbolId: null, seeds: ids(changed), fallback: false }
    : { path, symbolId: null, seeds: ids(all), fallback: true };
}
