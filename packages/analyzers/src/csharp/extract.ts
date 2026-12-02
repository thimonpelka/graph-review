import type {
  CodeSymbol,
  FileAnalysis,
  Reference,
  ReferenceKind,
  SymbolKind,
} from '@graph-review/core';
import { moduleSymbolId } from '@graph-review/core';
import type { Node } from 'web-tree-sitter';
import { joinRoute } from '../routes.js';
import { basename, compactText, IdAllocator, rangeOf } from '../tree-sitter/syntax.js';

const TYPE_KINDS: Record<string, SymbolKind> = {
  class_declaration: 'class',
  record_declaration: 'record',
  record_struct_declaration: 'record',
  struct_declaration: 'struct',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
};

const MEMBER_KINDS: Record<string, SymbolKind> = {
  method_declaration: 'method',
  constructor_declaration: 'constructor',
  property_declaration: 'property',
};

const DI_REGISTRATION =
  /^(Try)?Add(Keyed)?(Scoped|Transient|Singleton)$|^AddHttpClient$|^AddHostedService$/;
const ENDPOINT_METHODS: Record<string, string> = {
  MapGet: 'GET',
  MapPost: 'POST',
  MapPut: 'PUT',
  MapDelete: 'DELETE',
  MapPatch: 'PATCH',
};
const ROUTE_GROUP = /^Map\w*Group$/;

interface Owner {
  id: string;
  qualifiedName: string;
  /** Typed names visible in the member: parameters, locals, fields, properties. */
  scope: ReadonlyMap<string, string>;
  /** Local variable initializers, for following route-group variables. */
  locals: ReadonlyMap<string, Node>;
}

/** Extracts declarations and references of a C# file. */
export function extractCSharp(root: Node, path: string): FileAnalysis {
  return new CSharpExtractor(path).run(root);
}

class CSharpExtractor {
  private readonly symbols: CodeSymbol[] = [];
  private readonly references: Reference[] = [];
  private readonly ids: IdAllocator;
  private readonly constants = new Map<string, Node>();
  private readonly typeRefs = new Set<string>();

  constructor(private readonly path: string) {
    this.ids = new IdAllocator(path);
  }

  run(root: Node): FileAnalysis {
    const moduleId = moduleSymbolId(this.path);
    this.symbols.push(this.symbol(moduleId, basename(this.path), '', 'module', root, null));
    this.collectConstants(root);
    const owner: Owner = { id: moduleId, qualifiedName: '', scope: new Map(), locals: new Map() };
    this.declarations(root.namedChildren, owner);
    return { symbols: this.symbols, references: this.references };
  }

  private declarations(nodes: readonly Node[], owner: Owner): void {
    let current = owner;
    for (const node of nodes) {
      switch (node.type) {
        case 'using_directive':
          this.usingDirective(node, owner.id);
          break;
        case 'namespace_declaration': {
          const name = qualify(owner.qualifiedName, node.childForFieldName('name')?.text ?? '');
          const id = this.declare(name, name, 'namespace', node, owner.id);
          const body = node.childForFieldName('body');
          this.declarations(body?.namedChildren ?? [], { ...owner, id, qualifiedName: name });
          break;
        }
        case 'file_scoped_namespace_declaration': {
          // `namespace X;` covers the rest of the file; its declarations follow as siblings.
          const name = qualify(owner.qualifiedName, node.childForFieldName('name')?.text ?? '');
          const symbol = this.symbol(this.ids.next(name), name, name, 'namespace', node, owner.id);
          const end = (node.parent ?? node).endPosition;
          symbol.range = { ...symbol.range, endLine: end.row + 1, endColumn: end.column + 1 };
          this.symbols.push(symbol);
          current = { ...owner, id: symbol.id, qualifiedName: name };
          break;
        }
        default:
          if (TYPE_KINDS[node.type]) this.typeDeclaration(node, current);
          else if (node.type === 'global_statement') this.visit(node, current);
      }
    }
  }

  private usingDirective(node: Node, ownerId: string): void {
    const alias = node.childForFieldName('name');
    const target = node.namedChildren
      .filter(
        (c) =>
          c !== alias &&
          (c.type === 'qualified_name' || c.type === 'identifier' || c.type === 'generic_name'),
      )
      .at(-1);
    if (!target) return;
    const tags = node.children
      .filter((c) => c.type === 'global' || c.type === 'static')
      .map((c) => c.type);
    const source = target.text.replace(/\s+/g, '');
    this.ref('using', node, ownerId, source.slice(source.lastIndexOf('.') + 1), [], {
      source,
      ...(alias ? { alias: alias.text } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    });
  }

  private typeDeclaration(node: Node, owner: Owner): void {
    const name = node.childForFieldName('name')?.text;
    const kind = TYPE_KINDS[node.type];
    if (!name || !kind) return;
    const qualifiedName = qualify(owner.qualifiedName, name);
    const supertypes =
      node.namedChildren
        .find((c) => c.type === 'base_list')
        ?.namedChildren.map((t) => typeName(t))
        .filter((t): t is string => t !== null) ?? [];
    const tags = modifiers(node).filter(
      (m) => m === 'static' || m === 'abstract' || m === 'partial',
    );
    const id = this.declare(name, qualifiedName, kind, node, owner.id, supertypes, tags);

    const typeScope = new Map<string, string>();
    const primary = node.namedChildren.find((c) => c.type === 'parameter_list');
    for (const parameter of primary?.namedChildren ?? []) addParameter(typeScope, parameter);
    const body = node.childForFieldName('body');
    const members = body?.namedChildren ?? [];
    for (const member of members) {
      if (member.type === 'field_declaration' || member.type === 'event_field_declaration') {
        const declaration = member.namedChildren.find((c) => c.type === 'variable_declaration');
        const type = typeName(declaration?.childForFieldName('type') ?? null);
        if (!type) continue;
        for (const declarator of declaration?.namedChildren ?? []) {
          const declared = declarator.childForFieldName('name');
          if (declarator.type === 'variable_declarator' && declared)
            typeScope.set(declared.text, type);
        }
      } else if (member.type === 'property_declaration') {
        const type = typeName(member.childForFieldName('type'));
        const declared = member.childForFieldName('name');
        if (type && declared) typeScope.set(declared.text, type);
      }
    }
    const typeOwner: Owner = { id, qualifiedName, scope: typeScope, locals: new Map() };
    if (primary) this.visit(primary, typeOwner);
    for (const member of members) this.member(member, typeOwner, name);
  }

  private member(node: Node, type: Owner, typeSimpleName: string): void {
    if (TYPE_KINDS[node.type]) {
      this.typeDeclaration(node, type);
      return;
    }
    const kind = MEMBER_KINDS[node.type];
    if (!kind) {
      this.visit(node, type);
      return;
    }
    const name = kind === 'constructor' ? typeSimpleName : node.childForFieldName('name')?.text;
    if (!name) return;
    const tags = modifiers(node).filter((m) =>
      ['static', 'override', 'abstract', 'virtual', 'async'].includes(m),
    );
    const parameters = node.childForFieldName('parameters');
    const first = parameters?.namedChildren.find((c) => c.type === 'parameter');
    if (first && modifiers(first).includes('this')) tags.push('extension');
    const id = this.declare(name, `${type.qualifiedName}.${name}`, kind, node, type.id, [], tags);
    const scope = new Map(type.scope);
    const locals = new Map<string, Node>();
    collectLocals(node, scope, locals);
    this.visit(node, { id, qualifiedName: `${type.qualifiedName}.${name}`, scope, locals });
  }

  /** References in a member body (or any other subtree). */
  private visit(node: Node, owner: Owner): void {
    switch (node.type) {
      case 'invocation_expression':
        if (this.invocation(node, owner)) return;
        break;
      case 'object_creation_expression': {
        const type = node.childForFieldName('type');
        const chain = type ? typeChain(type) : null;
        const name = chain?.pop();
        if (name && chain) this.ref('construct', node, owner.id, name, chain);
        break;
      }
      case 'member_access_expression':
        this.memberAccess(node, owner);
        break;
      case 'identifier':
      case 'generic_name':
      case 'qualified_name':
        if (isTypePosition(node)) {
          this.typeRef(node, owner);
          if (node.type !== 'generic_name') return;
        }
        break;
      default:
        break;
    }
    for (const child of node.namedChildren) this.visit(child, owner);
  }

  /** Returns true when the subtree was fully handled. */
  private invocation(node: Node, owner: Owner): boolean {
    const fn = node.childForFieldName('function');
    const args = node.childForFieldName('arguments');
    if (!fn) return false;
    const chain = expressionChain(fn);
    const nameNode = fn.type === 'member_access_expression' ? fn.childForFieldName('name') : fn;
    const name =
      nameNode?.type === 'generic_name' ? nameNode.namedChildren[0]?.text : nameNode?.text;
    if (!name || !chain) return false;
    chain.pop();
    const typeArguments = typeArgumentsOf(nameNode);

    if (DI_REGISTRATION.test(name)) {
      const types = typeArguments.length > 0 ? typeArguments : typeofArguments(args);
      if (types.length > 0) {
        this.ref('di-registration', node, owner.id, name, chain, { typeArguments: types });
        for (const child of node.namedChildren) this.visit(child, owner);
        return true;
      }
    }

    const method = ENDPOINT_METHODS[name];
    const argumentNodes = (args?.namedChildren ?? []).filter((a) => a.type === 'argument');
    if (method && argumentNodes.length >= 2 && fn.type === 'member_access_expression') {
      const local = this.stringValue(argumentNodes[0]?.namedChildren.at(-1) ?? null);
      const handler = argumentNodes[1]?.namedChildren.at(-1);
      if (local !== null && handler) {
        const receiver = fn.childForFieldName('expression');
        const route = joinRoute(receiver ? this.routePrefix(receiver, owner, 0) : '', local);
        this.endpoint(node, owner, method, route, handler);
        if (receiver) this.visit(receiver, owner);
        for (const argument of argumentNodes.slice(2)) this.visit(argument, owner);
        return true;
      }
    }

    const receiver = chain[0] === 'this' ? chain.slice(1) : chain;
    const receiverType = receiver.length === 1 ? owner.scope.get(receiver[0] ?? '') : undefined;
    this.ref('call', node, owner.id, name, chain, {
      ...(typeArguments.length > 0 ? { typeArguments } : {}),
      ...(receiverType ? { receiverType } : {}),
    });
    return false;
  }

  /** `group.MapPost("/x", Handler)` becomes an endpoint symbol that calls its handler. */
  private endpoint(node: Node, owner: Owner, method: string, route: string, handler: Node): void {
    const name = `${method} ${route}`;
    const isLambda =
      handler.type === 'lambda_expression' || handler.type === 'anonymous_method_expression';
    const qualifiedName = `${owner.qualifiedName}/${name}`;
    const id = this.ids.next(qualifiedName);
    this.symbols.push({
      ...this.symbol(id, name, qualifiedName, 'endpoint', isLambda ? handler : node, owner.id),
      http: { method, route },
    });
    const endpointOwner: Owner = { ...owner, id, qualifiedName };
    if (isLambda) {
      this.visit(handler, endpointOwner);
      return;
    }
    const chain = expressionChain(handler);
    const target = chain?.pop();
    if (target && chain) this.ref('call', handler, id, target, chain);
  }

  /** Statically known prefix of a route group expression (`app.MapGroup("/a").MapXGroup("b")`). */
  private routePrefix(node: Node, owner: Owner, depth: number): string {
    if (depth > 8) return '';
    if (node.type === 'identifier') {
      const initializer = owner.locals.get(node.text);
      return initializer ? this.routePrefix(initializer, owner, depth + 1) : '';
    }
    if (node.type !== 'invocation_expression') return '';
    const fn = node.childForFieldName('function');
    if (fn?.type !== 'member_access_expression') return '';
    const receiver = fn.childForFieldName('expression');
    const prefix = receiver ? this.routePrefix(receiver, owner, depth + 1) : '';
    const name = fn.childForFieldName('name')?.text ?? '';
    if (!ROUTE_GROUP.test(name)) return prefix;
    const first = node
      .childForFieldName('arguments')
      ?.namedChildren.find((a) => a.type === 'argument');
    return joinRoute(prefix, this.stringValue(first?.namedChildren.at(-1) ?? null) ?? '');
  }

  /** Non-call member access: `service.Property`, `SomeEnum.Value`, `Constants.Name`. */
  private memberAccess(node: Node, owner: Owner): void {
    const parent = node.parent;
    if (
      parent?.type === 'invocation_expression' &&
      parent.childForFieldName('function')?.equals(node)
    )
      return;
    if (
      parent?.type === 'member_access_expression' &&
      parent.childForFieldName('expression')?.equals(node)
    )
      return;
    const chain = expressionChain(node);
    const name = chain?.pop();
    if (!name || !chain || chain.length === 0) return;
    const receiver = chain[0] === 'this' ? chain.slice(1) : chain;
    const receiverType = receiver.length === 1 ? owner.scope.get(receiver[0] ?? '') : undefined;
    if (!receiverType && !/^[A-Z]/.test(chain[0] ?? '')) return;
    this.ref('member', node, owner.id, name, chain, receiverType ? { receiverType } : {});
  }

  private typeRef(node: Node, owner: Owner): void {
    const chain = typeChain(node);
    const name = chain?.pop();
    if (!name || !chain) return;
    const key = `${owner.id}\0${chain.join('.')}.${name}`;
    if (this.typeRefs.has(key)) return;
    this.typeRefs.add(key);
    this.ref('type', node, owner.id, name, chain);
  }

  private collectConstants(root: Node): void {
    for (const field of root.descendantsOfType('field_declaration')) {
      const mods = modifiers(field);
      if (!mods.includes('const') && !(mods.includes('static') && mods.includes('readonly')))
        continue;
      const declaration = field.namedChildren.find((c) => c.type === 'variable_declaration');
      for (const declarator of declaration?.namedChildren ?? []) {
        const name = declarator.childForFieldName('name');
        const value = declarator.namedChildren.at(-1);
        if (declarator.type === 'variable_declarator' && name && value && !value.equals(name)) {
          this.constants.set(name.text, value);
        }
      }
    }
  }

  private stringValue(node: Node | null, depth = 0): string | null {
    if (!node || depth > 8) return null;
    switch (node.type) {
      case 'string_literal':
        return node.namedChildren
          .map((c) => (c.type === 'escape_sequence' ? c.text.slice(1) : c.text))
          .join('');
      case 'verbatim_string_literal':
        return node.text.slice(2, -1).replaceAll('""', '"');
      case 'raw_string_literal':
        return node.namedChildren
          .filter((c) => c.type === 'raw_string_content')
          .map((c) => c.text)
          .join('');
      case 'interpolated_string_expression': {
        let text = '';
        for (const part of node.namedChildren) {
          if (part.type === 'string_content') text += part.text;
          else if (part.type === 'interpolation') {
            const value = this.stringValue(
              part.namedChildren.find((c) => c.type !== 'interpolation_brace') ?? null,
              depth + 1,
            );
            if (value === null) return null;
            text += value;
          }
        }
        return text;
      }
      case 'binary_expression': {
        const left = this.stringValue(node.childForFieldName('left'), depth + 1);
        const right = this.stringValue(node.childForFieldName('right'), depth + 1);
        return left !== null && right !== null ? left + right : null;
      }
      case 'parenthesized_expression':
        return this.stringValue(node.namedChildren[0] ?? null, depth + 1);
      case 'identifier':
        return this.stringValue(this.constants.get(node.text) ?? null, depth + 1);
      case 'member_access_expression':
        return this.stringValue(
          this.constants.get(node.childForFieldName('name')?.text ?? '') ?? null,
          depth + 1,
        );
      default:
        return null;
    }
  }

  private declare(
    name: string,
    qualifiedName: string,
    kind: SymbolKind,
    node: Node,
    parentId: string,
    supertypes: string[] = [],
    tags: string[] = [],
  ): string {
    const id = this.ids.next(qualifiedName);
    const symbol = this.symbol(id, name, qualifiedName, kind, node, parentId);
    symbol.supertypes = supertypes;
    symbol.exported = modifiers(node).includes('public');
    if (tags.length > 0) symbol.tags = tags;
    const parameters = node.childForFieldName('parameters');
    if (parameters) symbol.signature = compactText(`${name}${parameters.text}`);
    this.symbols.push(symbol);
    return id;
  }

  private symbol(
    id: string,
    name: string,
    qualifiedName: string,
    kind: SymbolKind,
    node: Node,
    parentId: string | null,
  ): CodeSymbol {
    return {
      id,
      name,
      qualifiedName,
      kind,
      language: 'csharp',
      path: this.path,
      range: rangeOf(node),
      parentId,
      signature: null,
      exported: false,
      supertypes: [],
    };
  }

  private ref(
    kind: ReferenceKind,
    node: Node,
    fromSymbolId: string,
    targetName: string,
    qualifiers: string[],
    extra: Partial<
      Pick<Reference, 'source' | 'alias' | 'typeArguments' | 'receiverType' | 'tags'>
    > = {},
  ): void {
    const { source = null, typeArguments = [], ...rest } = extra;
    this.references.push({
      path: this.path,
      kind,
      fromSymbolId,
      line: node.startPosition.row + 1,
      column: node.startPosition.column + 1,
      targetName,
      qualifiers,
      source,
      typeArguments,
      ...rest,
    });
  }
}

function qualify(prefix: string, name: string): string {
  return prefix ? `${prefix}.${name}` : name;
}

function modifiers(node: Node): string[] {
  return node.namedChildren.filter((c) => c.type === 'modifier').map((c) => c.text);
}

/** Type name without type arguments: `IFoo<T>` -> `IFoo`, `A.B.Foo?` -> `A.B.Foo`; null for builtins. */
function typeName(node: Node | null): string | null {
  if (!node) return null;
  switch (node.type) {
    case 'identifier':
      return node.text;
    case 'generic_name':
      return node.namedChildren[0]?.text ?? null;
    case 'qualified_name': {
      const qualifier = typeName(node.childForFieldName('qualifier'));
      const name = typeName(node.childForFieldName('name'));
      return qualifier && name ? `${qualifier}.${name}` : name;
    }
    case 'nullable_type':
      return typeName(node.namedChildren[0] ?? null);
    case 'primary_constructor_base_type':
      return typeName(node.namedChildren[0] ?? null);
    default:
      return null;
  }
}

function addParameter(scope: Map<string, string>, parameter: Node): void {
  if (parameter.type !== 'parameter') return;
  const type = typeName(parameter.childForFieldName('type'));
  const name = parameter.childForFieldName('name');
  if (type && name) scope.set(name.text, type);
}

/** Parameters (including lambda parameters), typed locals and local initializers of a member. */
function collectLocals(member: Node, scope: Map<string, string>, locals: Map<string, Node>): void {
  for (const node of member.descendantsOfType([
    'parameter',
    'variable_declaration',
    'foreach_statement',
  ])) {
    if (node.type === 'parameter') {
      addParameter(scope, node);
      continue;
    }
    if (node.type === 'foreach_statement') {
      const type = typeName(node.childForFieldName('type'));
      const left = node.childForFieldName('left');
      if (type && left?.type === 'identifier') scope.set(left.text, type);
      continue;
    }
    if (node.parent?.type === 'field_declaration') continue;
    const declared = typeName(node.childForFieldName('type'));
    for (const declarator of node.namedChildren) {
      if (declarator.type !== 'variable_declarator') continue;
      const name = declarator.childForFieldName('name');
      const value = declarator.namedChildren.at(-1);
      if (!name) continue;
      if (value && !value.equals(name)) locals.set(name.text, value);
      const created =
        value?.type === 'object_creation_expression'
          ? typeName(value.childForFieldName('type'))
          : null;
      const type = declared ?? created;
      if (type) scope.set(name.text, type);
    }
  }
}

/** `a.b.C` -> `['a', 'b', 'C']`, `this.x` -> `['this', 'x']`; unknown receivers become `?`. */
function expressionChain(node: Node): string[] | null {
  switch (node.type) {
    case 'identifier':
      return [node.text];
    case 'generic_name':
      return [node.namedChildren[0]?.text ?? node.text];
    case 'this':
    case 'this_expression':
      return ['this'];
    case 'base':
    case 'base_expression':
      return ['base'];
    case 'member_access_expression': {
      const expression = node.childForFieldName('expression');
      const name = node.childForFieldName('name');
      if (!name) return null;
      const head = expression ? (expressionChain(expression) ?? ['?']) : ['this'];
      return [...head, ...(expressionChain(name) ?? ['?'])];
    }
    case 'conditional_access_expression':
    case 'member_binding_expression':
      return null;
    case 'qualified_name':
      return typeChain(node);
    default:
      return null;
  }
}

function typeChain(node: Node): string[] | null {
  switch (node.type) {
    case 'identifier':
      return [node.text];
    case 'generic_name':
      return [node.namedChildren[0]?.text ?? node.text];
    case 'qualified_name': {
      const qualifier = node.childForFieldName('qualifier');
      const name = node.childForFieldName('name');
      if (!qualifier || !name) return null;
      return [...(typeChain(qualifier) ?? []), ...(typeChain(name) ?? [])];
    }
    case 'alias_qualified_name':
      return typeChain(node.childForFieldName('name') ?? node);
    case 'nullable_type':
      return node.namedChildren[0] ? typeChain(node.namedChildren[0]) : null;
    default:
      return null;
  }
}

function typeArgumentsOf(node: Node | null | undefined): string[] {
  if (node?.type !== 'generic_name') return [];
  const list = node.namedChildren.find((c) => c.type === 'type_argument_list');
  return (list?.namedChildren ?? []).map((t) => typeName(t)).filter((t): t is string => t !== null);
}

function typeofArguments(args: Node | null): string[] {
  return (args?.namedChildren ?? [])
    .map((a) => a.namedChildren.at(-1))
    .filter((e): e is Node => e?.type === 'typeof_expression')
    .map((e) => typeName(e.childForFieldName('type')))
    .filter((t): t is string => t !== null);
}

/** Fields under which tree-sitter-c-sharp places type expressions. */
const TYPE_FIELDS = new Set(['type', 'returns']);

/** True for an identifier / generic name used as a type (not as a value or declared name). */
function isTypePosition(node: Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (
    parent.type === 'type_argument_list' ||
    parent.type === 'array_type' ||
    parent.type === 'nullable_type'
  )
    return true;
  if (parent.type === 'qualified_name' || parent.type === 'generic_name') return false;
  for (const field of TYPE_FIELDS) {
    if (parent.childForFieldName(field)?.equals(node)) {
      return parent.type !== 'object_creation_expression';
    }
  }
  return false;
}
