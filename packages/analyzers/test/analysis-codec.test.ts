import { describe, expect, it } from 'vitest';
import { decodeAnalysis, encodeAnalysis } from '../src/analysis-codec.js';
import { commonPrefixLength } from '../src/csharp/resolve.js';
import { EXTRACTORS } from '../src/extractors.js';

const CSHARP = `using System.Threading.Tasks;
using static Shop.Api.Guards;
namespace Shop.Api.Services;

public partial class OrderService : IOrderService, BaseService<Order>
{
    private readonly IOrderStore _store;
    public OrderService(IOrderStore store) { _store = store; }
    public async Task<Order?> LoadAsync(int id) => await _store.LoadAsync(id);
    public override string ToString() => Format("order", id: 1);
}

public static class OrderExtensions
{
    public static string Describe(this Order order) => order.Id.ToString();
}
`;

const TSX = `import { useState } from 'react';
import * as api from './api';
export { helper as default } from './helper';

export function OrdersPage({ id }: { id: string }) {
  const [state] = useState(0);
  return <Order id={id} onClick={() => api.submit(id, 'now')} />;
}
`;

describe('analysis cache codec', () => {
  it.each([
    ['csharp', 'api/Services/OrderService.cs', CSHARP],
    ['typescript', 'web/routes/orders/page.tsx', TSX],
  ])('round-trips %s analyses exactly', async (extractor, path, content) => {
    const analysis = await EXTRACTORS[extractor]!(path, content);
    expect(analysis.symbols.length).toBeGreaterThan(1);
    expect(analysis.references.length).toBeGreaterThan(3);
    const cached = JSON.parse(JSON.stringify(encodeAnalysis(path, analysis))) as ReturnType<
      typeof encodeAnalysis
    >;
    expect(JSON.stringify(cached)).not.toContain(path);
    expect(decodeAnalysis(path, cached)).toEqual(analysis);
  });

  it('keeps ids that do not belong to the file absolute', () => {
    const symbol = {
      id: 'other.ts#x',
      name: 'x',
      qualifiedName: 'x',
      kind: 'function' as const,
      language: 'typescript',
      path: 'a.ts',
      range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 },
      parentId: 'a.ts#',
      signature: null,
      exported: false,
      supertypes: [],
    };
    const decoded = decodeAnalysis(
      'a.ts',
      encodeAnalysis('a.ts', { symbols: [symbol], references: [] }),
    );
    expect(decoded.symbols).toEqual([symbol]);
  });
});

describe('commonPrefixLength', () => {
  const bySplit = (a: string, b: string) => {
    const x = a.split('/');
    const y = b.split('/');
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    return i;
  };
  it.each([
    ['a/b/c.cs', 'a/b/d.cs'],
    ['a/b/c.cs', 'a/b/c.cs'],
    ['a/bc/x.cs', 'a/b/x.cs'],
    ['a/b', 'a/b/c'],
    ['x/y.cs', 'z/y.cs'],
    ['', 'a'],
    ['a/b/', 'a/b/c'],
  ])('counts shared segments of %s and %s', (a, b) => {
    expect(commonPrefixLength(a, b)).toBe(bySplit(a, b));
    expect(commonPrefixLength(b, a)).toBe(bySplit(a, b));
  });
});
