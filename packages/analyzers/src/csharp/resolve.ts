import type { CodeSymbol, Edge, EdgeConfidence, Reference, SymbolIndex } from '@graph-review/core';
import { simpleTypeName } from '@graph-review/core';
import { EdgeCollector } from '../edges.js';

const TYPE_KINDS = new Set(['class', 'interface', 'struct', 'record', 'enum']);
const MEMBER_KINDS = new Set(['method', 'constructor', 'property']);
const RANK: Record<EdgeConfidence, number> = { exact: 0, likely: 1, guess: 2 };

interface Resolved {
  symbol: CodeSymbol;
  confidence: EdgeConfidence;
}

interface ExtensionMethod {
  symbol: CodeSymbol;
  namespace: string;
}

interface FileScope {
  /** Namespaces whose types are visible: declared ones, their parents, and usings. */
  namespaces: Set<string>;
  aliases: Map<string, string>;
  /** `using static` types. */
  staticTypes: string[];
}

function weaker(a: EdgeConfidence, b: EdgeConfidence): EdgeConfidence {
  return RANK[a] >= RANK[b] ? a : b;
}

function containerOf(type: CodeSymbol): string {
  const suffix = `.${type.name}`;
  return type.qualifiedName.endsWith(suffix) ? type.qualifiedName.slice(0, -suffix.length) : '';
}

/** Number of leading path segments `a` and `b` share; hot, so it compares in place. */
export function commonPrefixLength(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  let segments = 0;
  let i = 0;
  for (; i < length && a.charCodeAt(i) === b.charCodeAt(i); i++) {
    if (a.charCodeAt(i) === 47 /* / */) segments++;
  }
  const boundary = (s: string) => i === s.length || s.charCodeAt(i) === 47;
  return boundary(a) && boundary(b) ? segments + 1 : segments;
}

/**
 * Name-based C# resolution: types through usings, enclosing namespaces and nesting; members
 * through receiver types (parameters, fields, locals) and base types; extension methods by
 * visible namespace; interface members to implementations via base lists and DI registrations.
 */
export class CSharpResolver {
  private readonly usings = new Map<string, FileScope>();
  private readonly scopes = new Map<string, FileScope>();
  private readonly globalNamespaces = new Set<string>();
  private readonly typeMemo = new Map<string, Resolved | null>();
  private readonly partsMemo = new Map<string, CodeSymbol[]>();
  private readonly enclosingMemo = new Map<string, CodeSymbol[]>();
  private readonly extensionMemo = new Map<string, ExtensionMethod[]>();
  private readonly edges: EdgeCollector;
  /** Interface qualified name -> implementations registered for it in DI. */
  private readonly registrations = new Map<string, Map<string, Resolved>>();

  constructor(
    analyzerId: string,
    private readonly index: SymbolIndex,
    private readonly references: readonly Reference[],
  ) {
    this.edges = new EdgeCollector(analyzerId);
    for (const ref of references) {
      if (ref.kind !== 'using' || ref.source === null) continue;
      let scope = this.usings.get(ref.path);
      if (!scope)
        this.usings.set(
          ref.path,
          (scope = { namespaces: new Set(), aliases: new Map(), staticTypes: [] }),
        );
      if (ref.alias !== undefined) scope.aliases.set(ref.alias, ref.source);
      else if (ref.tags?.includes('static')) scope.staticTypes.push(ref.source);
      else {
        scope.namespaces.add(ref.source);
        if (ref.tags?.includes('global')) this.globalNamespaces.add(ref.source);
      }
    }
  }

  resolve(): Edge[] {
    for (const ref of this.references) {
      switch (ref.kind) {
        case 'call':
          this.call(ref);
          break;
        case 'construct': {
          const type = this.type(ref.targetName, ref.path, this.context(ref), ref.qualifiers);
          if (!type) break;
          const constructor = this.parts(type.symbol)
            .flatMap((part) => this.index.childrenOf(part.id))
            .find((s) => s.kind === 'constructor');
          this.edges.add(ref, constructor ?? type.symbol, 'construct', type.confidence);
          break;
        }
        case 'type': {
          const type = this.type(ref.targetName, ref.path, this.context(ref), ref.qualifiers);
          if (type) this.edges.add(ref, type.symbol, 'reference', type.confidence);
          break;
        }
        case 'member':
          this.member(ref);
          break;
        case 'di-registration':
          this.registration(ref);
          break;
        default:
          break;
      }
    }
    this.implementations();
    return this.edges.result();
  }

  private call(ref: Reference): void {
    const context = this.context(ref);
    const [head] = ref.qualifiers;
    if (
      ref.qualifiers.length === 0 ||
      (ref.qualifiers.length === 1 && (head === 'this' || head === 'base'))
    ) {
      for (const type of context) {
        const member = this.members(type, ref.targetName)[0];
        if (member) {
          this.edges.add(ref, member, 'call', 'exact');
          return;
        }
      }
      for (const typeName of this.scope(ref.path).staticTypes) {
        const type = this.type(
          simpleTypeName(typeName),
          ref.path,
          context,
          typeName.split('.').slice(0, -1),
        );
        const member = type ? this.members(type.symbol, ref.targetName)[0] : undefined;
        if (type && member) {
          this.edges.add(ref, member, 'call', type.confidence);
          return;
        }
      }
      return;
    }
    const receiver = this.receiverType(ref, context);
    const member = receiver ? this.members(receiver.symbol, ref.targetName)[0] : undefined;
    if (receiver && member) {
      this.edges.add(ref, member, 'call', receiver.confidence);
      return;
    }
    this.extensionMethod(ref);
  }

  private member(ref: Reference): void {
    const receiver = this.receiverType(ref, this.context(ref));
    if (!receiver) return;
    const member = this.members(receiver.symbol, ref.targetName)[0];
    this.edges.add(ref, member ?? receiver.symbol, 'reference', receiver.confidence);
  }

  /** Type of the receiver: its declared type, or the qualifier itself as a type (static access). */
  private receiverType(ref: Reference, context: readonly CodeSymbol[]): Resolved | null {
    if (ref.receiverType) return this.typeByText(ref.receiverType, ref.path, context);
    const last = ref.qualifiers.at(-1);
    if (!last || !/^[A-Z]/.test(last) || ref.qualifiers.includes('?')) return null;
    return this.type(last, ref.path, context, ref.qualifiers.slice(0, -1));
  }

  private extensionMethod(ref: Reference): void {
    const scope = this.scope(ref.path);
    const candidates = this.extensionMethods(ref.targetName).filter((m) =>
      this.isVisible(m.namespace, scope),
    );
    if (candidates.length === 0) return;
    const target = this.nearest(
      candidates.map((m) => m.symbol),
      ref.path,
    );
    this.edges.add(ref, target, 'call', candidates.length === 1 ? 'likely' : 'guess');
  }

  /** Extension methods named `name` with the namespace of their declaring class. */
  private extensionMethods(name: string): ExtensionMethod[] {
    let methods = this.extensionMemo.get(name);
    if (methods) return methods;
    methods = [];
    for (const symbol of this.index.byName(name)) {
      if (
        symbol.language !== 'csharp' ||
        !symbol.tags?.includes('extension') ||
        symbol.parentId === null
      )
        continue;
      const owner = this.index.get(symbol.parentId);
      if (owner) methods.push({ symbol, namespace: containerOf(owner) });
    }
    this.extensionMemo.set(name, methods);
    return methods;
  }

  private registration(ref: Reference): void {
    const context = this.context(ref);
    const implementationName = ref.typeArguments.at(-1);
    if (!implementationName) return;
    const implementation = this.typeByText(implementationName, ref.path, context);
    if (!implementation) return;
    this.edges.add(ref, implementation.symbol, 'di', implementation.confidence);
    const serviceName = ref.typeArguments.length > 1 ? ref.typeArguments[0] : undefined;
    const service = serviceName ? this.typeByText(serviceName, ref.path, context) : null;
    if (service?.symbol.kind !== 'interface') return;
    let registered = this.registrations.get(service.symbol.qualifiedName);
    if (!registered) this.registrations.set(service.symbol.qualifiedName, (registered = new Map()));
    registered.set(implementation.symbol.qualifiedName, {
      symbol: implementation.symbol,
      confidence: weaker(service.confidence, implementation.confidence),
    });
  }

  /** Interface members -> implementing members, and base members -> overrides. */
  private implementations(): void {
    const covered = new Set<string>();
    for (const type of this.index.all()) {
      if (type.language !== 'csharp' || !TYPE_KINDS.has(type.kind) || type.supertypes.length === 0)
        continue;
      const context = this.enclosing(type.id);
      for (const supertype of type.supertypes) {
        const base = this.typeByText(supertype, type.path, context);
        if (!base || base.symbol.id === type.id) continue;
        if (base.symbol.kind === 'interface') {
          const registered = this.registrations
            .get(base.symbol.qualifiedName)
            ?.has(type.qualifiedName);
          covered.add(`${base.symbol.qualifiedName}\0${type.qualifiedName}`);
          this.implement(base.symbol, type, registered ? 'exact' : base.confidence, false);
        } else {
          this.edges.addEdge(
            { symbolId: type.id, path: type.path, line: type.range.startLine },
            base.symbol,
            'inherit',
            base.confidence,
          );
          this.implement(base.symbol, type, 'likely', true);
        }
      }
    }
    for (const [serviceName, implementations] of this.registrations) {
      const service = this.partsByName(serviceName)[0];
      if (!service) continue;
      for (const [implementationName, implementation] of implementations) {
        if (covered.has(`${serviceName}\0${implementationName}`)) continue;
        this.implement(service, implementation.symbol, 'likely', false);
      }
    }
  }

  private implement(
    base: CodeSymbol,
    type: CodeSymbol,
    confidence: EdgeConfidence,
    overridesOnly: boolean,
  ): void {
    const at = (symbol: CodeSymbol) => ({
      symbolId: symbol.id,
      path: symbol.path,
      line: symbol.range.startLine,
    });
    if (!overridesOnly) this.edges.addEdge(at(base), type, 'implement', confidence);
    for (const member of this.parts(base).flatMap((part) => this.index.childrenOf(part.id))) {
      if (!MEMBER_KINDS.has(member.kind) || member.kind === 'constructor') continue;
      const implementation = this.members(type, member.name)[0];
      if (!implementation || implementation.id === member.id) continue;
      if (overridesOnly && !implementation.tags?.includes('override')) continue;
      this.edges.addEdge(at(member), implementation, 'implement', confidence);
    }
  }

  /** Members named `name` of a type (all partial parts), else of its base types. */
  private members(type: CodeSymbol, name: string, depth = 0): CodeSymbol[] {
    const parts = this.parts(type);
    const own = parts.flatMap((part) =>
      this.index.childrenOf(part.id).filter((s) => s.name === name && MEMBER_KINDS.has(s.kind)),
    );
    if (own.length > 0 || depth > 5) return own;
    for (const part of parts) {
      for (const supertype of part.supertypes) {
        const base = this.typeByText(supertype, part.path, this.enclosing(part.id));
        if (!base || base.symbol.id === part.id) continue;
        const inherited = this.members(base.symbol, name, depth + 1);
        if (inherited.length > 0) return inherited;
      }
    }
    return [];
  }

  /** `A.B.Foo<T>` -> type `Foo` qualified by `A.B`. */
  private typeByText(text: string, path: string, context: readonly CodeSymbol[]): Resolved | null {
    const qualifier = text.replace(/<.*$/s, '').split('.');
    qualifier.pop();
    return this.type(simpleTypeName(text), path, context, qualifier);
  }

  /** Resolves a type name as seen from `path` inside the given enclosing types. */
  private type(
    name: string,
    path: string,
    context: readonly CodeSymbol[],
    qualifier: readonly string[] = [],
  ): Resolved | null {
    const key = `${path}\0${context[0]?.id ?? ''}\0${qualifier.join('.')}\0${name}`;
    const cached = this.typeMemo.get(key);
    if (cached !== undefined) return cached;
    const result = this.resolveType(name, path, context, qualifier);
    this.typeMemo.set(key, result);
    return result;
  }

  private resolveType(
    name: string,
    path: string,
    context: readonly CodeSymbol[],
    qualifier: readonly string[],
  ): Resolved | null {
    const scope = this.scope(path);
    const alias = qualifier.length === 0 ? scope.aliases.get(name) : undefined;
    if (alias) {
      const target = this.partsByName(alias)[0];
      return target ? { symbol: target, confidence: 'exact' } : null;
    }
    let candidates = this.index
      .byName(name)
      .filter((s) => s.language === 'csharp' && TYPE_KINDS.has(s.kind));
    if (candidates.length === 0) return null;
    if (qualifier.length > 0) {
      const head = qualifier[0] ?? '';
      const prefix = [scope.aliases.get(head) ?? head, ...qualifier.slice(1)].join('.');
      candidates = candidates.filter(
        (c) => containerOf(c) === prefix || containerOf(c).endsWith(`.${prefix}`),
      );
      if (candidates.length === 0) return null;
    }
    const contextNames = new Set(context.map((c) => c.qualifiedName));
    const visible = candidates.filter(
      (c) =>
        qualifier.length > 0 ||
        this.isVisible(containerOf(c), scope) ||
        contextNames.has(containerOf(c)),
    );
    if (visible.length > 0) {
      const names = new Set(visible.map((c) => c.qualifiedName));
      return {
        symbol: this.nearest(visible, path),
        confidence: names.size === 1 ? 'exact' : 'likely',
      };
    }
    return { symbol: this.nearest(candidates, path), confidence: 'guess' };
  }

  private isVisible(namespace: string, scope: FileScope): boolean {
    return scope.namespaces.has(namespace) || this.globalNamespaces.has(namespace);
  }

  private scope(path: string): FileScope {
    let scope = this.scopes.get(path);
    if (scope) return scope;
    const usings = this.usings.get(path);
    const namespaces = new Set(usings?.namespaces ?? []);
    for (const symbol of this.index.inFile(path)) {
      if (symbol.kind !== 'namespace') continue;
      const segments = symbol.qualifiedName.split('.');
      for (let i = 1; i <= segments.length; i++) namespaces.add(segments.slice(0, i).join('.'));
    }
    namespaces.add('');
    scope = {
      namespaces,
      aliases: usings?.aliases ?? new Map(),
      staticTypes: usings?.staticTypes ?? [],
    };
    this.scopes.set(path, scope);
    return scope;
  }

  /** Types enclosing the reference site, innermost first. */
  private context(ref: Reference): CodeSymbol[] {
    return ref.fromSymbolId ? this.enclosing(ref.fromSymbolId) : [];
  }

  private enclosing(id: string): CodeSymbol[] {
    const cached = this.enclosingMemo.get(id);
    if (cached) return cached;
    const types: CodeSymbol[] = [];
    let current = this.index.get(id);
    while (current) {
      if (TYPE_KINDS.has(current.kind)) types.push(current);
      current = current.parentId === null ? undefined : this.index.get(current.parentId);
    }
    this.enclosingMemo.set(id, types);
    return types;
  }

  /** All partial declarations of a type. */
  private parts(type: CodeSymbol): CodeSymbol[] {
    return this.partsByName(type.qualifiedName);
  }

  private partsByName(qualifiedName: string): CodeSymbol[] {
    const cached = this.partsMemo.get(qualifiedName);
    if (cached) return cached;
    const name = qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1);
    const parts = this.index
      .byName(name)
      .filter(
        (s) =>
          s.language === 'csharp' && TYPE_KINDS.has(s.kind) && s.qualifiedName === qualifiedName,
      )
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    this.partsMemo.set(qualifiedName, parts);
    return parts;
  }

  /** The candidate closest to `path` in the directory tree; ties broken by id. */
  private nearest(candidates: readonly CodeSymbol[], path: string): CodeSymbol {
    let best = candidates[0] as CodeSymbol;
    let bestScore = -1;
    for (const candidate of candidates) {
      const score = commonPrefixLength(candidate.path, path);
      if (score > bestScore || (score === bestScore && candidate.id < best.id)) {
        best = candidate;
        bestScore = score;
      }
    }
    return best;
  }
}
