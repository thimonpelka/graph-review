/** Stable identifier, conventionally `<path>#<qualifiedName>[~<overload>]`; `<path>#` is the file itself. */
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
  | 'hook'
  /** An HTTP operation: a server route handler or a generated client operation. */
  | 'endpoint'
  | 'variable';

/** 1-based lines, 1-based columns, inclusive end. */
export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface HttpRoute {
  /** Upper-case HTTP method, e.g. `POST`. */
  method: string;
  /**
   * Route template as far as it is statically known, e.g. `orders/{id}/cancel`.
   * Server routes may lack prefixes that are only known at runtime, so matching is by suffix.
   */
  route: string;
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
  /** Containing symbol (class for a method, namespace for a class); null for top-level symbols. */
  parentId: SymbolId | null;
  signature: string | null;
  exported: boolean;
  /** Base types / implemented interfaces as written in source; resolved later. */
  supertypes: string[];
  /** Set on `endpoint` symbols. */
  http?: HttpRoute;
  /** Language facts used during resolution, e.g. `static`, `extension`, `override`, `default-export`. */
  tags?: string[];
}

export type ReferenceKind =
  | 'call'
  | 'construct'
  | 'jsx'
  | 'type'
  /** Non-call member access on a receiver of known type, e.g. a property read. */
  | 'member'
  | 'inherit'
  | 'import'
  /** `export ... from` and local export aliases (`export { a as b }`, `export default a`). */
  | 'reexport'
  | 'using'
  | 'di-registration';

/** An unresolved use of a name at a location. */
export interface Reference {
  path: string;
  kind: ReferenceKind;
  /** Enclosing symbol at the call site; the file's module symbol for top-level code. */
  fromSymbolId: SymbolId | null;
  line: number;
  column: number;
  /** The referenced simple name, e.g. `GetUser` in `service.GetUser()`; `*` for namespace imports. */
  targetName: string;
  /** Receiver / namespace qualifiers, outermost first, e.g. `['service']`. */
  qualifiers: string[];
  /** Module specifier or namespace for `import` / `reexport` / `using` references. */
  source: string | null;
  /** Type arguments, e.g. `['IFoo', 'Foo']` for `AddScoped<IFoo, Foo>()`. */
  typeArguments: string[];
  /** Local binding of an import, or the exported name of a re-export. */
  alias?: string;
  /** Declared type of the receiver (the last qualifier) when known at the reference site. */
  receiverType?: string;
  /** Statically known string values of the leading arguments (null where not a constant). */
  stringArgs?: (string | null)[];
  /** Analyzer facts about the reference, e.g. `global` for a global using. */
  tags?: string[];
}

/** Everything an analyzer extracts from one file in a single pass. */
export interface FileAnalysis {
  symbols: CodeSymbol[];
  references: Reference[];
}

/** Id of the module symbol every analyzed file gets. */
export function moduleSymbolId(path: string): SymbolId {
  return `${path}#`;
}
