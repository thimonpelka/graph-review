import type {
  CodeSymbol,
  FileAnalysis,
  Reference,
  ReferenceKind,
  SymbolKind,
} from '@graph-review/core';
import { moduleSymbolId } from '@graph-review/core';
import type { Node } from 'web-tree-sitter';
import { basename, compactText, IdAllocator, rangeOf } from '../tree-sitter/syntax.js';

export type ScriptLanguage = 'typescript' | 'tsx' | 'javascript';

const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function']);
const CLASS_DECLARATIONS = new Set(['class_declaration', 'abstract_class_declaration', 'class']);
const TYPE_DECLARATIONS: Record<string, SymbolKind> = {
  interface_declaration: 'interface',
  type_alias_declaration: 'type',
  enum_declaration: 'enum',
};

interface Owner {
  id: string;
  /** Qualified name of the enclosing class, for `this.x()` calls. */
  className: string | null;
}

/** Extracts declarations and references of a TypeScript / TSX / JavaScript file. */
export function extractScript(root: Node, path: string, language: ScriptLanguage): FileAnalysis {
  return new ScriptExtractor(path, language).run(root);
}

class ScriptExtractor {
  private readonly symbols: CodeSymbol[] = [];
  private readonly references: Reference[] = [];
  private readonly ids: IdAllocator;
  private readonly moduleId: string;
  private readonly constants = new Map<string, string>();
  private readonly importedNames = new Set<string>();
  private readonly typeRefs = new Set<string>();

  constructor(
    private readonly path: string,
    private readonly language: ScriptLanguage,
  ) {
    this.ids = new IdAllocator(path);
    this.moduleId = moduleSymbolId(path);
  }

  run(root: Node): FileAnalysis {
    this.symbols.push({
      id: this.moduleId,
      name: basename(this.path),
      qualifiedName: '',
      kind: 'module',
      language: this.language,
      path: this.path,
      range: rangeOf(root),
      parentId: null,
      signature: null,
      exported: false,
      supertypes: [],
    });
    for (const statement of root.namedChildren) this.collectTopLevel(statement);
    const owner: Owner = { id: this.moduleId, className: null };
    for (const statement of root.namedChildren) this.statement(statement, owner);
    this.markLocalExports();
    return { symbols: this.symbols, references: this.references };
  }

  /** Imports and string constants are needed before references are visited. */
  private collectTopLevel(node: Node): void {
    if (node.type === 'import_statement') {
      for (const id of node.descendantsOfType('identifier')) this.importedNames.add(id.text);
      return;
    }
    const declaration =
      node.type === 'export_statement' ? node.childForFieldName('declaration') : node;
    if (declaration?.type !== 'lexical_declaration') return;
    for (const declarator of declaration.namedChildren) {
      if (declarator.type !== 'variable_declarator') continue;
      const name = declarator.childForFieldName('name');
      const value = this.stringValue(declarator.childForFieldName('value'));
      if (name?.type === 'identifier' && value !== null) this.constants.set(name.text, value);
    }
  }

  /** A program-level statement: declarations become symbols. */
  private statement(node: Node, owner: Owner, exported = false, isDefault = false): void {
    switch (node.type) {
      case 'import_statement':
        this.importStatement(node);
        return;
      case 'export_statement':
        this.exportStatement(node, owner);
        return;
      case 'function_declaration':
      case 'generator_function_declaration':
        this.functionDeclaration(node, exported, isDefault);
        return;
      case 'lexical_declaration':
      case 'variable_declaration':
        for (const declarator of node.namedChildren) {
          if (declarator.type === 'variable_declarator') this.variable(declarator, exported);
        }
        return;
      case 'class_declaration':
      case 'abstract_class_declaration':
        this.classDeclaration(node, exported, isDefault);
        return;
      default: {
        const kind = TYPE_DECLARATIONS[node.type];
        if (kind) this.typeDeclaration(node, kind, exported);
        else this.visit(node, owner);
      }
    }
  }

  private importStatement(node: Node): void {
    const source = this.stringValue(node.childForFieldName('source'));
    if (source === null) return;
    const clause = node.namedChildren.find((c) => c.type === 'import_clause');
    if (!clause) {
      this.ref('import', node, this.moduleId, '*', [], { source });
      return;
    }
    for (const part of clause.namedChildren) {
      if (part.type === 'identifier') {
        this.ref('import', part, this.moduleId, 'default', [], { source, alias: part.text });
      } else if (part.type === 'namespace_import') {
        const local = part.namedChildren[0];
        if (local) this.ref('import', part, this.moduleId, '*', [], { source, alias: local.text });
      } else if (part.type === 'named_imports') {
        for (const specifier of part.namedChildren) {
          const name = specifier.childForFieldName('name');
          if (!name) continue;
          const alias = specifier.childForFieldName('alias') ?? name;
          const imported =
            name.type === 'string' ? (this.stringValue(name) ?? name.text) : name.text;
          this.ref('import', specifier, this.moduleId, imported, [], { source, alias: alias.text });
        }
      }
    }
  }

  private exportStatement(node: Node, owner: Owner): void {
    const declaration = node.childForFieldName('declaration');
    const isDefault = node.children.some((c) => c.type === 'default');
    if (declaration) {
      this.statement(declaration, owner, true, isDefault);
      return;
    }
    const source = this.stringValue(node.childForFieldName('source'));
    const clause = node.namedChildren.find((c) => c.type === 'export_clause');
    if (clause) {
      for (const specifier of clause.namedChildren) {
        const name = specifier.childForFieldName('name');
        if (!name) continue;
        const alias = specifier.childForFieldName('alias') ?? name;
        this.ref('reexport', specifier, this.moduleId, name.text, [], {
          source,
          alias: alias.text,
        });
      }
      return;
    }
    if (source !== null) {
      const namespace = node.namedChildren.find((c) => c.type === 'namespace_export');
      const alias = namespace?.namedChildren[0]?.text;
      this.ref('reexport', node, this.moduleId, '*', [], alias ? { source, alias } : { source });
      return;
    }
    const value = node.childForFieldName('value');
    if (!value) return;
    if (FUNCTION_VALUES.has(value.type) || CLASS_DECLARATIONS.has(value.type)) {
      const kind =
        this.language === 'tsx' && FUNCTION_VALUES.has(value.type) ? 'component' : 'function';
      const id = this.declare('default', kind, value, null, true, ['default-export']);
      this.visit(value, { id, className: null });
      return;
    }
    // `export default Foo` and `export default memo(Foo)` name the exported declaration.
    const target =
      value.type === 'identifier'
        ? value
        : value.type === 'call_expression'
          ? value.childForFieldName('arguments')?.namedChildren.find((a) => a.type === 'identifier')
          : undefined;
    if (target)
      this.ref('reexport', node, this.moduleId, target.text, [], {
        source: null,
        alias: 'default',
      });
    if (value.type !== 'identifier') this.visit(value, owner);
  }

  private functionDeclaration(node: Node, exported: boolean, isDefault: boolean): void {
    const name = node.childForFieldName('name')?.text ?? 'default';
    const id = this.declare(
      name,
      this.functionKind(name, node),
      node,
      null,
      exported,
      isDefault ? ['default-export'] : [],
    );
    this.visit(node, { id, className: null });
  }

  private variable(declarator: Node, exported: boolean): void {
    const nameNode = declarator.childForFieldName('name');
    const value = declarator.childForFieldName('value');
    if (nameNode?.type !== 'identifier') {
      if (value) this.visit(value, { id: this.moduleId, className: null });
      return;
    }
    const name = nameNode.text;
    let kind: SymbolKind = 'variable';
    if (value && FUNCTION_VALUES.has(value.type)) kind = this.functionKind(name, value);
    else if (value?.type === 'call_expression' && this.wrapsFunction(value)) {
      kind = this.functionKind(name, value);
    }
    const id = this.declare(name, kind, declarator, null, exported, []);
    this.visit(declarator, { id, className: null });
  }

  private classDeclaration(node: Node, exported: boolean, isDefault: boolean): void {
    const name = node.childForFieldName('name')?.text ?? 'default';
    const supertypes: string[] = [];
    const heritage = node.namedChildren.find((c) => c.type === 'class_heritage');
    for (const clause of heritage?.namedChildren ?? []) {
      for (const type of clause.namedChildren) {
        if (type.type === 'identifier' || type.type === 'type_identifier')
          supertypes.push(type.text);
        else if (type.type === 'member_expression' || type.type === 'nested_type_identifier') {
          supertypes.push(type.text);
        } else if (type.type === 'generic_type') {
          supertypes.push(type.childForFieldName('name')?.text ?? type.text);
        }
      }
    }
    const id = this.declare(
      name,
      'class',
      node,
      null,
      exported,
      isDefault ? ['default-export'] : [],
      supertypes,
    );
    const owner: Owner = { id, className: name };
    if (heritage) this.visit(heritage, owner);
    const body = node.childForFieldName('body');
    for (const member of body?.namedChildren ?? []) {
      const memberName = member.childForFieldName('name');
      if (!memberName) continue;
      const value = member.childForFieldName('value');
      const isMethod =
        member.type === 'method_definition' ||
        member.type === 'method_signature' ||
        member.type === 'abstract_method_signature' ||
        (member.type === 'public_field_definition' && !!value && FUNCTION_VALUES.has(value.type));
      const kind: SymbolKind =
        memberName.text === 'constructor' ? 'constructor' : isMethod ? 'method' : 'property';
      const tags = member.children.some((c) => c.type === 'static') ? ['static'] : [];
      const memberId = this.declare(memberName.text, kind, member, id, false, tags, [], name);
      this.visit(member, { id: memberId, className: name });
    }
  }

  private typeDeclaration(node: Node, kind: SymbolKind, exported: boolean): void {
    const name = node.childForFieldName('name')?.text;
    if (!name) return;
    const supertypes: string[] = [];
    const extendsClause = node.namedChildren.find((c) => c.type === 'extends_type_clause');
    for (const type of extendsClause?.namedChildren ?? []) supertypes.push(type.text);
    const id = this.declare(name, kind, node, null, exported, [], supertypes);
    this.visit(node, { id, className: null });
  }

  /** References inside any expression or body. */
  private visit(node: Node, owner: Owner): void {
    switch (node.type) {
      case 'call_expression':
        this.callExpression(node, owner);
        break;
      case 'new_expression': {
        const constructor = node.childForFieldName('constructor');
        if (constructor) this.nameRef('construct', constructor, owner, node);
        break;
      }
      case 'jsx_opening_element':
      case 'jsx_self_closing_element': {
        const name = node.childForFieldName('name');
        if (name && (name.type !== 'identifier' || /^[A-Z]/.test(name.text))) {
          this.nameRef('jsx', name, owner, node);
        }
        break;
      }
      case 'type_identifier':
        if (!this.isDeclarationName(node)) this.typeRef(node.text, [], owner, node);
        return;
      case 'nested_type_identifier': {
        const name = node.childForFieldName('name');
        const module = node.childForFieldName('module');
        if (name && module) this.typeRef(name.text, module.text.split('.'), owner, node);
        return;
      }
      case 'identifier':
      case 'shorthand_property_identifier':
        if (this.importedNames.has(node.text) && this.isValueUse(node)) {
          this.ref('call', node, owner.id, node.text, [], { tags: ['value'] });
        }
        return;
      case 'function_declaration':
      case 'generator_function_declaration':
      case 'class_declaration':
        // Nested declarations belong to the enclosing symbol.
        break;
      default:
        break;
    }
    for (const child of node.namedChildren) this.visit(child, owner);
  }

  private callExpression(node: Node, owner: Owner): void {
    const fn = node.childForFieldName('function');
    if (!fn) return;
    const args = node.childForFieldName('arguments');
    if (fn.type === 'import') {
      const source = this.stringValue(args?.namedChildren[0] ?? null);
      if (source !== null) this.ref('call', node, owner.id, 'default', [], { source });
      return;
    }
    const stringArgs = (args?.namedChildren ?? []).slice(0, 2).map((a) => this.stringValue(a));
    const extra = stringArgs.some((a) => a !== null) ? { stringArgs } : {};
    this.nameRef('call', fn, owner, node, extra);
  }

  /** Reference to an identifier or member chain (`a.b.c` -> target `c`, qualifiers `a, b`). */
  private nameRef(
    kind: ReferenceKind,
    target: Node,
    owner: Owner,
    at: Node,
    extra: Pick<Reference, 'stringArgs'> = {},
  ): void {
    const chain = memberChain(target);
    if (!chain) return;
    const name = chain.pop();
    if (!name) return;
    const qualifiers = chain[0] === 'this' && owner.className ? ['this', ...chain.slice(1)] : chain;
    this.ref(kind, at, owner.id, name, qualifiers, extra);
  }

  private typeRef(name: string, qualifiers: string[], owner: Owner, node: Node): void {
    const key = `${owner.id}\0${qualifiers.join('.')}.${name}`;
    if (this.typeRefs.has(key)) return;
    this.typeRefs.add(key);
    this.ref('type', node, owner.id, name, qualifiers);
  }

  private ref(
    kind: ReferenceKind,
    node: Node,
    fromSymbolId: string,
    targetName: string,
    qualifiers: string[],
    extra: Partial<Pick<Reference, 'source' | 'alias' | 'stringArgs' | 'tags'>> = {},
  ): void {
    const { source = null, ...rest } = extra;
    this.references.push({
      path: this.path,
      kind,
      fromSymbolId,
      line: node.startPosition.row + 1,
      column: node.startPosition.column + 1,
      targetName,
      qualifiers,
      source,
      typeArguments: [],
      ...rest,
    });
  }

  private declare(
    name: string,
    kind: SymbolKind,
    node: Node,
    parentId: string | null,
    exported: boolean,
    tags: string[],
    supertypes: string[] = [],
    className?: string,
  ): string {
    const qualifiedName = className ? `${className}.${name}` : name;
    const id = this.ids.next(qualifiedName);
    const params =
      node.childForFieldName('parameters') ??
      node.childForFieldName('value')?.childForFieldName('parameters');
    this.symbols.push({
      id,
      name,
      qualifiedName,
      kind,
      language: this.language,
      path: this.path,
      range: rangeOf(node),
      parentId,
      signature: params ? compactText(`${name}${params.text}`) : null,
      exported,
      supertypes,
      ...(tags.length > 0 ? { tags } : {}),
    });
    return id;
  }

  private functionKind(name: string, node: Node): SymbolKind {
    if (/^use[A-Z0-9]/.test(name)) return 'hook';
    if (/^[A-Z]/.test(name) && (this.language === 'tsx' || containsJsx(node))) return 'component';
    return 'function';
  }

  /** `memo(() => ...)`, `forwardRef(function X() {...})`. */
  private wrapsFunction(call: Node): boolean {
    const args = call.childForFieldName('arguments')?.namedChildren ?? [];
    return args.some((a) => FUNCTION_VALUES.has(a.type));
  }

  private isDeclarationName(node: Node): boolean {
    const parent = node.parent;
    if (!parent) return false;
    if (parent.type === 'type_parameter') return true;
    return (
      parent.childForFieldName('name')?.equals(node) === true && parent.type !== 'generic_type'
    );
  }

  /** An imported name used as a value (callback, JSX prop, object property), not called. */
  private isValueUse(node: Node): boolean {
    const parent = node.parent;
    if (!parent) return false;
    switch (parent.type) {
      case 'call_expression':
        return parent.childForFieldName('function')?.equals(node) !== true;
      case 'member_expression':
      case 'new_expression':
      case 'import_specifier':
      case 'import_clause':
      case 'namespace_import':
      case 'export_specifier':
      case 'jsx_opening_element':
      case 'jsx_closing_element':
      case 'jsx_self_closing_element':
      case 'variable_declarator':
        return false;
      default:
        return true;
    }
  }

  private markLocalExports(): void {
    const exportedNames = new Set(
      this.references
        .filter((r) => r.kind === 'reexport' && r.source === null)
        .map((r) => r.targetName),
    );
    for (const symbol of this.symbols) {
      if (symbol.parentId === null && exportedNames.has(symbol.name)) symbol.exported = true;
    }
  }

  /** String literal, substitution-free template, `'x' as const`, or a top-level string constant. */
  private stringValue(node: Node | null): string | null {
    if (!node) return null;
    switch (node.type) {
      case 'string':
        return node.namedChildren
          .map((c) => (c.type === 'string_fragment' ? c.text : unescape(c.text)))
          .join('');
      case 'template_string':
        return node.namedChildren.some((c) => c.type === 'template_substitution')
          ? null
          : node.namedChildren.map((c) => c.text).join('');
      case 'as_expression':
      case 'satisfies_expression':
      case 'parenthesized_expression':
        return this.stringValue(node.namedChildren[0] ?? null);
      case 'identifier':
        return this.constants.get(node.text) ?? null;
      default:
        return null;
    }
  }
}

function unescape(escape: string): string {
  return escape.length === 2 ? escape.slice(1) : '';
}

/** `a.b.c` -> `['a', 'b', 'c']`; `this.x` -> `['this', 'x']`; anything else unknown -> null. */
function memberChain(node: Node): string[] | null {
  switch (node.type) {
    case 'identifier':
    case 'property_identifier':
    case 'type_identifier':
      return [node.text];
    case 'this':
      return ['this'];
    case 'member_expression':
    case 'nested_identifier': {
      const object = node.childForFieldName('object') ?? node.namedChildren[0];
      const property = node.childForFieldName('property') ?? node.namedChildren.at(-1);
      if (!object || !property) return null;
      const head = memberChain(object) ?? ['?'];
      return [...head, property.text];
    }
    case 'non_null_expression':
    case 'parenthesized_expression':
      return node.namedChildren[0] ? memberChain(node.namedChildren[0]) : null;
    default:
      return null;
  }
}

function containsJsx(node: Node): boolean {
  return (
    node.descendantsOfType(['jsx_element', 'jsx_self_closing_element', 'jsx_fragment']).length > 0
  );
}
