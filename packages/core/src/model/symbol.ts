/** Stable identifier, conventionally `<path>#<qualifiedName>[~<overload>]`. */
export type SymbolId = string;

export type SymbolKind =
  | 'module'
  | 'namespace'
  | 'class'
  | 'interface'
  | 'struct'
  | 'record'
  | 'enum'
  | 'type'
  | 'method'
  | 'constructor'
  | 'property'
  | 'field'
  | 'function'
  | 'component'
  | 'variable';

/** 1-based lines, 1-based columns, inclusive end. */
export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

/** A declaration found by an analyzer. Named `CodeSymbol` to avoid shadowing the global `Symbol`. */
export interface CodeSymbol {
  id: SymbolId;
  name: string;
  qualifiedName: string;
  kind: SymbolKind;
  language: string;
  path: string;
  range: SourceRange;
  /** Containing symbol (class for a method, namespace for a class). */
  parentId: SymbolId | null;
  signature: string | null;
  exported: boolean;
  /** Base types / implemented interfaces as written in source; resolved later. */
  supertypes: string[];
}

export type ReferenceKind =
  'call' | 'construct' | 'jsx' | 'type' | 'inherit' | 'import' | 'using' | 'di-registration';

/** An unresolved use of a name at a location. */
export interface Reference {
  path: string;
  kind: ReferenceKind;
  /** Enclosing symbol at the call site; null for top-level code. */
  fromSymbolId: SymbolId | null;
  line: number;
  column: number;
  /** The referenced simple name, e.g. `GetUser` in `service.GetUser()`. */
  targetName: string;
  /** Receiver / namespace qualifiers, outermost first, e.g. `['service']`. */
  qualifiers: string[];
  /** Module specifier or namespace for `import` / `using` references. */
  source: string | null;
  /** Type arguments, e.g. `['IFoo', 'Foo']` for `AddScoped<IFoo, Foo>()`. */
  typeArguments: string[];
}
