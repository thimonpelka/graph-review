import { describe, expect, it } from 'vitest';
import { parseOpenApiPaths } from '../src/swagger/openapi-paths.js';
import { analyzeProject } from './project.js';

const CLIENT = `/** generated */
export interface paths {
  '/api/v1/orders': {
    parameters: { query?: never };
    /** List orders { not a brace } */
    get: {
      responses: { 200: { content: { 'application/json': string[] } } };
    };
    put?: never;
    post: {
      requestBody: { content: { 'text/plain': "}" } };
    };
  };
  "/api/v1/orders/{id}": {
    delete: { parameters: { path: { id: number } } };
  };
}
export interface components { schemas: { get: { x: 1 } } }
`;

describe('openapi-typescript paths parser', () => {
  it('finds operations with their line ranges, ignoring comments, strings and absent methods', () => {
    expect(parseOpenApiPaths(CLIENT)).toEqual([
      { method: 'GET', route: '/api/v1/orders', startLine: 3, endLine: 8 },
      { method: 'POST', route: '/api/v1/orders', startLine: 10, endLine: 13 },
      { method: 'DELETE', route: '/api/v1/orders/{id}', startLine: 14, endLine: 16 },
    ]);
    expect(parseOpenApiPaths('export interface other {}')).toEqual([]);
  });
});

describe('swagger bridge', () => {
  const files = {
    'web/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
    'web/generated/public.ts': CLIENT,
    'web/generated/private.ts': CLIENT,
    'web/src/clients/publicClient.ts':
      "import createClient from 'openapi-fetch';\nimport type { paths } from '../../generated/public';\nexport const publicClient = createClient<paths>({});\n",
    'web/src/orders.ts': `import { publicClient } from '@/clients/publicClient';
const ORDERS = '/api/v1/orders' as const;
export const list = () => publicClient.GET(ORDERS, {});
export const remove = (ctx: { client: any }) => ctx.client.DELETE('/api/v1/orders/{id}', {});
`,
    'api/OrderEndpoints.cs': `namespace Api;
static class OrderEndpoints
{
    public static void Map(RouteGroupBuilder root)
    {
        var group = root.MapGroup("orders");
        group.MapGet("/", List);
        group.MapPost("", List);
        group.MapDelete("{id:int}", List);
    }
    static void List() { }
}
`,
    'api/Other.cs': `namespace Api;
static class Other { public static void Map(RouteGroupBuilder g) { g.MapPost("orders", Other.X); } static void X() { } }
`,
  };

  it('links client calls to operations and operations to server routes', async () => {
    const { links, index } = await analyzeProject(files, [
      { kind: 'swagger', client: 'web/generated/*.ts' },
    ]);
    expect(index.get('web/generated/public.ts#paths.GET /api/v1/orders')).toMatchObject({
      kind: 'endpoint',
      parentId: 'web/generated/public.ts#paths',
      http: { method: 'GET', route: '/api/v1/orders' },
    });
    const bridge = links.filter(
      (l) => l.includes('generated/') && !l.endsWith('#paths reference/exact'),
    );
    const short = (l: string) =>
      l.replace(/api\/\w+\.cs#Api\./g, '').replace(/web\/(src|generated)\//g, '');
    expect(bridge.map(short)).toEqual([
      'private.ts#paths.DELETE /api/v1/orders/{id} -> OrderEndpoints.Map/DELETE orders/{id:int} bridge/likely',
      'private.ts#paths.GET /api/v1/orders -> OrderEndpoints.Map/GET orders bridge/guess',
      'private.ts#paths.POST /api/v1/orders -> OrderEndpoints.Map/POST orders bridge/guess',
      'private.ts#paths.POST /api/v1/orders -> Other.Map/POST orders bridge/guess',
      'public.ts#paths.DELETE /api/v1/orders/{id} -> OrderEndpoints.Map/DELETE orders/{id:int} bridge/likely',
      'public.ts#paths.GET /api/v1/orders -> OrderEndpoints.Map/GET orders bridge/guess',
      'public.ts#paths.POST /api/v1/orders -> OrderEndpoints.Map/POST orders bridge/guess',
      'public.ts#paths.POST /api/v1/orders -> Other.Map/POST orders bridge/guess',
      // Traced through the client instance's module to the generated file it is typed with.
      'orders.ts#list -> public.ts#paths.GET /api/v1/orders call/exact',
      // Receiver unknown and the route exists in both clients.
      'orders.ts#remove -> private.ts#paths.DELETE /api/v1/orders/{id} call/guess',
      'orders.ts#remove -> public.ts#paths.DELETE /api/v1/orders/{id} call/guess',
    ]);
  });
});
