import type { SymbolIndex } from '../analyzer/index.js';
import type { CodeSymbol, SymbolId } from '../model/symbol.js';

const EMPTY: readonly CodeSymbol[] = [];

/** `Foo<T>`, `Ns.Foo`, `Foo?` -> `Foo`: the simple name used to match supertypes. */
export function simpleTypeName(type: string): string {
  const withoutGenerics = type.replace(/<.*$/s, '').replace(/[?[\]\s]/g, '');
  return withoutGenerics.slice(withoutGenerics.lastIndexOf('.') + 1);
}

function push<K>(map: Map<K, CodeSymbol[]>, key: K, symbol: CodeSymbol): void {
  const list = map.get(key);
  if (list) list.push(symbol);
  else map.set(key, [symbol]);
}

/** In-memory {@link SymbolIndex}. Later symbols with an existing id replace earlier ones. */
export class SymbolTable implements SymbolIndex {
  private readonly byId = new Map<SymbolId, CodeSymbol>();
  private readonly names = new Map<string, CodeSymbol[]>();
  private readonly files = new Map<string, CodeSymbol[]>();
  private readonly children = new Map<SymbolId, CodeSymbol[]>();
  private readonly implementations = new Map<string, CodeSymbol[]>();

  constructor(symbols: Iterable<CodeSymbol>) {
    for (const symbol of symbols) this.byId.set(symbol.id, symbol);
    for (const symbol of this.byId.values()) {
      push(this.names, symbol.name, symbol);
      push(this.files, symbol.path, symbol);
      if (symbol.parentId !== null) push(this.children, symbol.parentId, symbol);
      for (const supertype of symbol.supertypes) {
        push(this.implementations, simpleTypeName(supertype), symbol);
      }
    }
    const bySource = (a: CodeSymbol, b: CodeSymbol) =>
      a.range.startLine - b.range.startLine ||
      a.range.startColumn - b.range.startColumn ||
      b.range.endLine - a.range.endLine;
    for (const list of this.files.values()) list.sort(bySource);
    for (const list of this.children.values()) list.sort(bySource);
  }

  get(id: SymbolId): CodeSymbol | undefined {
    return this.byId.get(id);
  }

  byName(name: string): readonly CodeSymbol[] {
    return this.names.get(name) ?? EMPTY;
  }

  inFile(path: string): readonly CodeSymbol[] {
    return this.files.get(path) ?? EMPTY;
  }

  childrenOf(id: SymbolId): readonly CodeSymbol[] {
    return this.children.get(id) ?? EMPTY;
  }

  implementationsOf(typeName: string): readonly CodeSymbol[] {
    return this.implementations.get(simpleTypeName(typeName)) ?? EMPTY;
  }

  all(): Iterable<CodeSymbol> {
    return this.byId.values();
  }

  get size(): number {
    return this.byId.size;
  }
}

/** Innermost symbol of `symbols` (sorted as by {@link SymbolTable.inFile}) containing `line`. */
export function innermostSymbolAt(
  symbols: readonly CodeSymbol[],
  line: number,
): CodeSymbol | undefined {
  let best: CodeSymbol | undefined;
  for (const symbol of symbols) {
    if (symbol.range.startLine > line) break;
    if (symbol.range.endLine < line) continue;
    if (
      !best ||
      symbol.range.endLine - symbol.range.startLine <= best.range.endLine - best.range.startLine
    ) {
      best = symbol;
    }
  }
  return best;
}
