import type {
  BridgeAnalyzer,
  BridgeInput,
  BridgeResult,
  CodeSymbol,
  EdgeConfidence,
  Reference,
} from '@graph-review/core';
import { moduleSymbolId } from '@graph-review/core';
import { EdgeCollector } from '../edges.js';
import { normalizeSegment, routeSegments } from '../routes.js';
import { ModuleResolver } from '../typescript/modules.js';
import { parseOpenApiPaths } from './openapi-paths.js';

/** Call names of `openapi-fetch` style clients (`client.POST('/route', ...)`). */
const CLIENT_METHODS = new Set([
  'GET',
  'PUT',
  'POST',
  'DELETE',
  'OPTIONS',
  'HEAD',
  'PATCH',
  'TRACE',
]);
const MAX_AMBIGUOUS = 3;

interface ServerRoute {
  symbol: CodeSymbol;
  segments: string[];
}

/**
 * Links generated OpenAPI clients (openapi-typescript `paths`) to server endpoints. Each client
 * operation becomes an `endpoint` symbol; client call sites (`client.POST('/route')`) call it,
 * and it bridges to the server endpoint with the same method whose route matches by suffix.
 *
 * Config: `bridges: [{ kind: swagger, client: <glob or list of globs> }]`.
 */
export class SwaggerBridge implements BridgeAnalyzer {
  readonly type = 'bridge';
  readonly id = 'bridge-swagger';
  readonly version = '1';
  readonly bridgeKind = 'swagger';
  readonly filePatterns = ['**/*.ts'];

  filesFor(options: Readonly<Record<string, unknown>>): readonly string[] {
    const client = options.client;
    if (typeof client === 'string') return [client];
    if (Array.isArray(client)) return client.filter((c): c is string => typeof c === 'string');
    return this.filePatterns;
  }

  async findBridges(input: BridgeInput): Promise<BridgeResult> {
    const operations = this.operations(input);
    const edges = new EdgeCollector(this.id);
    if (operations.length === 0) return { symbols: [], edges: [] };

    const byCall = new Map<string, CodeSymbol[]>();
    for (const operation of operations) {
      const key = `${operation.http?.method} ${operation.http?.route}`;
      const list = byCall.get(key);
      if (list) list.push(operation);
      else byCall.set(key, [operation]);
    }
    const modules = await ModuleResolver.create(input.project);
    const imports = importsByFile(input.references);
    for (const ref of input.references) {
      const route = ref.stringArgs?.[0];
      if (ref.kind !== 'call' || !CLIENT_METHODS.has(ref.targetName) || typeof route !== 'string')
        continue;
      const candidates = byCall.get(`${ref.targetName} ${route}`) ?? [];
      if (candidates.length === 0) continue;
      const traced = this.trace(ref, candidates, imports, modules);
      if (traced) edges.add(ref, traced, 'call', 'exact');
      else {
        const confidence = candidates.length === 1 ? 'likely' : 'guess';
        for (const candidate of candidates.slice(0, MAX_AMBIGUOUS))
          edges.add(ref, candidate, 'call', confidence);
      }
    }

    const server = this.serverRoutes(input);
    for (const operation of operations) {
      for (const { symbol, confidence } of matchServer(operation, server)) {
        edges.addEdge(
          { symbolId: operation.id, path: operation.path, line: operation.range.startLine },
          symbol,
          'bridge',
          confidence,
        );
      }
    }
    return { symbols: operations, edges: edges.result() };
  }

  private operations(input: BridgeInput): CodeSymbol[] {
    const symbols: CodeSymbol[] = [];
    for (const file of input.files) {
      const container = input.index
        .inFile(file.path)
        .find((s) => s.name === 'paths' && s.parentId === null);
      for (const op of parseOpenApiPaths(file.content)) {
        const name = `${op.method} ${op.route}`;
        symbols.push({
          id: `${file.path}#paths.${name}`,
          name,
          qualifiedName: `paths.${name}`,
          kind: 'endpoint',
          language: 'typescript',
          path: file.path,
          range: { startLine: op.startLine, startColumn: 1, endLine: op.endLine, endColumn: 1 },
          parentId: container?.id ?? moduleSymbolId(file.path),
          signature: null,
          exported: true,
          supertypes: [],
          http: { method: op.method, route: op.route },
        });
      }
    }
    return symbols;
  }

  /**
   * Follows the receiver to its client module and that module's import of a generated file:
   * `client.POST(...)` where `client` comes from a file that imports `paths` from the client.
   */
  private trace(
    ref: Reference,
    candidates: readonly CodeSymbol[],
    imports: ReadonlyMap<string, readonly Reference[]>,
    modules: ModuleResolver,
  ): CodeSymbol | null {
    const receiver = ref.qualifiers[0];
    const binding = (imports.get(ref.path) ?? []).find(
      (i) => i.alias === receiver && i.source !== null,
    );
    const clientModule = binding?.source ? modules.resolve(ref.path, binding.source) : null;
    if (!clientModule) return null;
    const generated = new Set(
      (imports.get(clientModule) ?? [])
        .map((i) => (i.source === null ? null : modules.resolve(clientModule, i.source)))
        .filter((p): p is string => p !== null),
    );
    const matches = candidates.filter((c) => generated.has(c.path));
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }

  private serverRoutes(input: BridgeInput): ServerRoute[] {
    const routes: ServerRoute[] = [];
    for (const symbol of input.index.all()) {
      if (symbol.kind !== 'endpoint' || !symbol.http || symbol.language === 'typescript') continue;
      routes.push({ symbol, segments: routeSegments(symbol.http.route).map(normalizeSegment) });
    }
    return routes;
  }
}

function importsByFile(references: readonly Reference[]): Map<string, Reference[]> {
  const map = new Map<string, Reference[]>();
  for (const ref of references) {
    if (ref.kind !== 'import') continue;
    const list = map.get(ref.path);
    if (list) list.push(ref);
    else map.set(ref.path, [ref]);
  }
  return map;
}

/**
 * Server routes often lack prefixes added at runtime (path base, API version), so a route
 * matches when one segment list is a suffix of the other. The longest match wins; a match of
 * the whole route is exact, a partial one of at least two segments likely, anything else a guess.
 */
function matchServer(
  operation: CodeSymbol,
  server: readonly ServerRoute[],
): { symbol: CodeSymbol; confidence: EdgeConfidence }[] {
  if (!operation.http) return [];
  const client = routeSegments(operation.http.route).map(normalizeSegment);
  let best = 0;
  let matches: ServerRoute[] = [];
  for (const route of server) {
    if (route.symbol.http?.method !== operation.http.method) continue;
    const length = Math.min(route.segments.length, client.length);
    if (length === 0 || !endsWith(client, route.segments, length)) continue;
    if (length > best) {
      best = length;
      matches = [route];
    } else if (length === best) {
      matches.push(route);
    }
  }
  if (matches.length === 0) return [];
  const full = best === client.length && matches.every((m) => m.segments.length === client.length);
  const confidence: EdgeConfidence =
    matches.length > 1 ? 'guess' : full ? 'exact' : best >= 2 ? 'likely' : 'guess';
  return matches.slice(0, MAX_AMBIGUOUS).map((m) => ({ symbol: m.symbol, confidence }));
}

function endsWith(a: readonly string[], b: readonly string[], length: number): boolean {
  for (let i = 1; i <= length; i++) {
    if (a[a.length - i] !== b[b.length - i]) return false;
  }
  return true;
}
