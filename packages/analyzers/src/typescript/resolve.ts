import type {
  CodeSymbol,
  Edge,
  EdgeConfidence,
  EdgeKind,
  Reference,
  SymbolIndex,
} from '@graph-review/core';
import { moduleSymbolId } from '@graph-review/core';
import { EdgeCollector } from '../edges.js';
import type { ModuleResolver } from './modules.js';

type Binding = { symbol: CodeSymbol } | { namespace: string };

const CALLABLE = new Set(['function', 'component', 'hook', 'method', 'constructor']);
const EDGE_KIND: Partial<Record<Reference['kind'], EdgeKind>> = {
  call: 'call',
  jsx: 'call',
  construct: 'construct',
  type: 'reference',
};

/** Resolves TypeScript references through imports, re-exports and same-file declarations. */
export class ScriptResolver {
  private readonly imports = new Map<string, Map<string, { source: string; name: string }>>();
  private readonly reexports = new Map<string, Reference[]>();
  private readonly exportMemo = new Map<string, CodeSymbol | null>();

  constructor(
    private readonly analyzerId: string,
    private readonly index: SymbolIndex,
    private readonly modules: ModuleResolver,
    references: readonly Reference[],
  ) {
    for (const ref of references) {
      if (ref.kind === 'import' && ref.source !== null && ref.alias !== undefined) {
        let table = this.imports.get(ref.path);
        if (!table) this.imports.set(ref.path, (table = new Map()));
        table.set(ref.alias, { source: ref.source, name: ref.targetName });
      } else if (ref.kind === 'reexport') {
        const list = this.reexports.get(ref.path);
        if (list) list.push(ref);
        else this.reexports.set(ref.path, [ref]);
      }
    }
  }

  resolve(references: readonly Reference[]): Edge[] {
    const edges = new EdgeCollector(this.analyzerId);
    for (const ref of references) {
      const kind = EDGE_KIND[ref.kind];
      if (!kind) continue;
      const target = this.target(ref);
      if (!target) continue;
      const value = ref.tags?.includes('value');
      const edgeKind = value && !CALLABLE.has(target.symbol.kind) ? 'reference' : kind;
      edges.add(ref, target.symbol, edgeKind, value ? 'likely' : target.confidence);
    }
    return edges.result();
  }

  private target(ref: Reference): { symbol: CodeSymbol; confidence: EdgeConfidence } | null {
    if (ref.source !== null) {
      const module = this.modules.resolve(ref.path, ref.source);
      const symbol = module ? this.exported(module, ref.targetName, 0) : null;
      return symbol ? { symbol, confidence: 'likely' } : null;
    }
    const [head, ...rest] = ref.qualifiers;
    if (head === undefined) {
      const symbol = this.lookup(ref.path, ref.targetName);
      return symbol ? { symbol, confidence: 'exact' } : null;
    }
    if (head === 'this') {
      if (rest.length > 0) return null;
      const owner = ref.fromSymbolId ? this.index.get(ref.fromSymbolId) : undefined;
      const classId = owner?.kind === 'class' ? owner.id : owner?.parentId;
      const member = classId ? this.member(classId, ref.targetName) : undefined;
      return member ? { symbol: member, confidence: 'exact' } : null;
    }
    const binding = this.binding(ref.path, head);
    if (binding && 'namespace' in binding) {
      const [inner, ...deeper] = rest;
      const symbol =
        inner === undefined
          ? this.exported(binding.namespace, ref.targetName, 0)
          : deeper.length === 0
            ? this.member(this.exported(binding.namespace, inner, 0)?.id ?? '', ref.targetName)
            : undefined;
      return symbol ? { symbol, confidence: 'exact' } : null;
    }
    const container = binding?.symbol ?? this.topLevel(ref.path, head);
    if (!container || rest.length > 0) return null;
    const member = this.member(container.id, ref.targetName);
    if (member) return { symbol: member, confidence: 'exact' };
    // A method of an imported object we cannot see into (e.g. an API client instance).
    return ref.kind === 'call' && binding ? { symbol: container, confidence: 'likely' } : null;
  }

  /** A name in file scope: an import binding or a top-level declaration. */
  private lookup(path: string, name: string): CodeSymbol | null {
    const binding = this.binding(path, name);
    if (binding) return 'symbol' in binding ? binding.symbol : null;
    return this.topLevel(path, name);
  }

  private binding(path: string, local: string): Binding | null {
    const imported = this.imports.get(path)?.get(local);
    if (!imported) return null;
    const module = this.modules.resolve(path, imported.source);
    if (!module) return null;
    if (imported.name === '*') return { namespace: module };
    const symbol = this.exported(module, imported.name, 0);
    return symbol ? { symbol } : null;
  }

  /** The symbol a module exports under `name`, following re-exports and `export *`. */
  private exported(path: string, name: string, depth: number): CodeSymbol | null {
    const key = `${path}\0${name}`;
    const cached = this.exportMemo.get(key);
    if (cached !== undefined) return cached;
    this.exportMemo.set(key, null);
    const result = depth > 10 ? null : this.findExport(path, name, depth);
    this.exportMemo.set(key, result);
    return result;
  }

  private findExport(path: string, name: string, depth: number): CodeSymbol | null {
    const moduleId = moduleSymbolId(path);
    const direct = this.index
      .inFile(path)
      .find(
        (s) =>
          s.parentId === null &&
          s.id !== moduleId &&
          s.exported &&
          (name === 'default' ? s.tags?.includes('default-export') : s.name === name),
      );
    if (direct) return direct;
    const reexports = this.reexports.get(path) ?? [];
    for (const ref of reexports) {
      if (ref.alias !== name) continue;
      if (ref.source === null) return this.lookup(path, ref.targetName);
      const module = this.modules.resolve(path, ref.source);
      if (module && ref.targetName !== '*') return this.exported(module, ref.targetName, depth + 1);
    }
    if (name === 'default') return null;
    for (const ref of reexports) {
      if (ref.targetName !== '*' || ref.alias !== undefined || ref.source === null) continue;
      const module = this.modules.resolve(path, ref.source);
      const found = module ? this.exported(module, name, depth + 1) : null;
      if (found) return found;
    }
    return null;
  }

  private topLevel(path: string, name: string): CodeSymbol | null {
    const moduleId = moduleSymbolId(path);
    return (
      this.index
        .inFile(path)
        .find((s) => s.parentId === null && s.id !== moduleId && s.name === name) ?? null
    );
  }

  private member(containerId: string, name: string): CodeSymbol | undefined {
    return this.index.childrenOf(containerId).find((s) => s.name === name);
  }
}
