import { EXTRACTORS } from '../src/extractors.js';
import { describe, expect, it } from 'vitest';
import { analyzeProject } from './project.js';

const extract = (source: string) => EXTRACTORS.csharp!('A.cs', source);

describe('C# extraction', () => {
  it('indexes namespaces, types and members with stable ids and facts', async () => {
    const { symbols } = await extract(`using System;
namespace Shop.Core
{
    public static class Extensions
    {
        public static int Twice(this int value) => value * 2;
    }

    public record Money(decimal Amount);

    public interface IClock : IDisposable { DateTime Now { get; } }

    public class Order : Base<int>, IClock
    {
        public Order(int id) { }
        public Order(string id) { }
        public override void Close() { }
        public DateTime Now => DateTime.UtcNow;
        public class Line { }
    }
}
`);
    expect(symbols.map((s) => [s.kind, s.id.slice(5), s.tags ?? [], s.supertypes])).toEqual([
      ['module', '', [], []],
      ['namespace', 'Shop.Core', [], []],
      ['class', 'Shop.Core.Extensions', ['static'], []],
      ['method', 'Shop.Core.Extensions.Twice', ['static', 'extension'], []],
      ['record', 'Shop.Core.Money', [], []],
      ['interface', 'Shop.Core.IClock', [], ['IDisposable']],
      ['property', 'Shop.Core.IClock.Now', [], []],
      ['class', 'Shop.Core.Order', [], ['Base', 'IClock']],
      ['constructor', 'Shop.Core.Order.Order', [], []],
      ['constructor', 'Shop.Core.Order.Order~2', [], []],
      ['method', 'Shop.Core.Order.Close', ['override'], []],
      ['property', 'Shop.Core.Order.Now', [], []],
      ['class', 'Shop.Core.Order.Line', [], []],
    ]);
    expect(symbols.find((s) => s.name === 'Twice')).toMatchObject({
      signature: 'Twice(this int value)',
      exported: true,
      range: { startLine: 6, endLine: 6 },
    });
  });

  it('turns minimal-API mappings into endpoint symbols with statically known routes', async () => {
    const { symbols, references } = await extract(`namespace Api;
static class Endpoints
{
    private const string Area = "orders";

    public static void Map(RouteGroupBuilder root)
    {
        var group = root.MapGroup($"/v1/{Area}").WithTags("x").MapAuthorizedGroup("items");
        group.MapGet("/{id:int}", GetAsync);
        group.MapPost("/", async (CreateUseCase useCase) => await useCase.RunAsync());
        root.MapDelete(Area + "/all", Handlers.DeleteAll);
    }

    static Task GetAsync(int id) => Task.CompletedTask;
}
`);
    const endpoints = symbols.filter((s) => s.kind === 'endpoint');
    expect(endpoints.map((s) => [s.name, s.http, s.range.startLine, s.range.endLine])).toEqual([
      ['GET v1/orders/items/{id:int}', { method: 'GET', route: 'v1/orders/items/{id:int}' }, 9, 9],
      ['POST v1/orders/items', { method: 'POST', route: 'v1/orders/items' }, 10, 10],
      ['DELETE orders/all', { method: 'DELETE', route: 'orders/all' }, 11, 11],
    ]);
    const fromEndpoints = references.filter((r) => r.fromSymbolId?.includes('/'));
    expect(
      fromEndpoints.map((r) => [r.kind, r.qualifiers.join('.'), r.targetName, r.receiverType]),
    ).toEqual([
      ['call', '', 'GetAsync', undefined],
      ['type', '', 'CreateUseCase', undefined],
      ['call', 'useCase', 'RunAsync', 'CreateUseCase'],
      ['call', 'Handlers', 'DeleteAll', undefined],
    ]);
  });

  it('records receiver types, DI registrations and usings', async () => {
    const { references } = await extract(`global using Shop.Shared;
using Alias = Shop.Other.Thing;
using static Shop.Math;
namespace Shop;
class Worker(IQueue queue)
{
    private readonly IClock _clock;
    void Run(IServiceCollection services)
    {
        var parser = new Parser();
        Store store = Create();
        queue.Push(_clock.Now);
        this._clock.Tick();
        parser.Parse();
        store.Save();
        services.AddScoped<IQueue, Queue>();
        services.AddSingleton(typeof(IClock), typeof(SystemClock));
    }
}
`);
    const pick = (kind: string) =>
      references
        .filter((r) => r.kind === kind)
        .map((r) => [
          r.qualifiers.join('.'),
          r.targetName,
          r.receiverType ?? r.source ?? r.typeArguments.join(','),
          r.alias ?? r.tags?.join(',') ?? '',
        ]);
    expect(pick('using')).toEqual([
      ['', 'Shared', 'Shop.Shared', 'global'],
      ['', 'Thing', 'Shop.Other.Thing', 'Alias'],
      ['', 'Math', 'Shop.Math', 'static'],
    ]);
    expect(pick('call')).toEqual([
      ['', 'Create', '', ''],
      ['queue', 'Push', 'IQueue', ''],
      ['this._clock', 'Tick', 'IClock', ''],
      ['parser', 'Parse', 'Parser', ''],
      ['store', 'Save', 'Store', ''],
    ]);
    expect(pick('member')).toEqual([['_clock', 'Now', 'IClock', '']]);
    expect(pick('di-registration')).toEqual([
      ['services', 'AddScoped', 'IQueue,Queue', ''],
      ['services', 'AddSingleton', 'IClock,SystemClock', ''],
    ]);
  });
});

describe('C# resolution', () => {
  const files = {
    'src/Contracts/IOrderService.cs': `namespace Shop.Contracts;
public interface IOrderService { void Submit(int id); }
`,
    'src/Services/OrderService.cs': `using Shop.Contracts;
using Shop.Data;
namespace Shop.Services;
public sealed class OrderService(OrderStore store) : IOrderService
{
    public void Submit(int id) { store.Save(id); Audit(); }
    private void Audit() { }
}
`,
    'src/Services/ReportService.cs': `using Shop.Contracts;
namespace Shop.Services;
public sealed class ReportService { public void Run() { } }
`,
    'src/Data/OrderStore.cs': `namespace Shop.Data;
public class OrderStore : StoreBase
{
    public void Save(int id) { }
    public override void Flush() { }
}
public abstract class StoreBase { public virtual void Flush() { } public void Open() { } }
`,
    'src/Api/OrderUseCase.cs': `using Shop.Contracts;
using Shop.Data;
using Shop.Extensions;
namespace Shop.Api;
public sealed class OrderUseCase
{
    private readonly IOrderService _orders;
    public void Execute(OrderStore store)
    {
        _orders.Submit(1);
        store.Open();
        var report = new Shop.Services.ReportService();
        report.Run();
        Helpers.Log();
        "x".Shout();
        Missing.Call();
    }
}
`,
    'src/Api/Helpers.cs': `namespace Shop.Api;
static class Helpers { public static void Log() { } }
`,
    'src/Extensions/StringExtensions.cs': `namespace Shop.Extensions;
public static class StringExtensions { public static string Shout(this string s) => s; }
`,
    'src/Composition.cs': `using Shop.Contracts;
using Shop.Services;
namespace Shop;
static class Composition
{
    static void Register(IServiceCollection services)
    {
        services.AddScoped<IOrderService, OrderService>();
        services.AddTransient<IReporter, ReportService>();
    }
}
public interface IReporter { void Run(); }
`,
  };

  it('resolves calls through receiver types, statics, extensions and interfaces', async () => {
    const { links } = await analyzeProject(files);
    const calls = links
      .filter((l) => / (call|implement|di|inherit)\//.test(l))
      .map((l) => l.replace(/src\/[\w/]+\.cs#Shop\./g, ''));
    expect(calls).toEqual([
      'Api.OrderUseCase.Execute -> Api.Helpers.Log call/exact',
      'Api.OrderUseCase.Execute -> Contracts.IOrderService.Submit call/exact',
      'Api.OrderUseCase.Execute -> Data.StoreBase.Open call/exact',
      'Api.OrderUseCase.Execute -> Extensions.StringExtensions.Shout call/likely',
      'Api.OrderUseCase.Execute -> Services.ReportService.Run call/exact',
      'Composition.Register -> Services.OrderService di/exact',
      'Composition.Register -> Services.ReportService di/exact',
      // Registered in DI without being declared on the class.
      'IReporter -> Services.ReportService implement/likely',
      'IReporter.Run -> Services.ReportService.Run implement/likely',
      'Contracts.IOrderService -> Services.OrderService implement/exact',
      'Contracts.IOrderService.Submit -> Services.OrderService.Submit implement/exact',
      'Data.OrderStore -> Data.StoreBase inherit/exact',
      'Data.StoreBase.Flush -> Data.OrderStore.Flush implement/likely',
      'Services.OrderService.Submit -> Data.OrderStore.Save call/exact',
      'Services.OrderService.Submit -> Services.OrderService.Audit call/exact',
    ]);
  });

  it('grades type resolution by namespace visibility', async () => {
    const { links } = await analyzeProject({
      'a/Visible.cs': 'namespace One; public class Widget { }',
      'b/Hidden.cs': 'namespace Two; public class Gadget { }',
      'c/Ambiguous1.cs': 'namespace Three; public class Part { }',
      'c/Ambiguous2.cs': 'namespace Four; public class Part { }',
      'c/User.cs':
        'using One; using Three; using Four; namespace Five; class User { Widget W() => new Widget(); Gadget G() => null; Part P() => null; }',
    });
    expect(links.filter((l) => l.includes('reference/'))).toEqual([
      'c/User.cs#Five.User.G -> b/Hidden.cs#Two.Gadget reference/guess',
      'c/User.cs#Five.User.P -> c/Ambiguous1.cs#Three.Part reference/likely',
      'c/User.cs#Five.User.W -> a/Visible.cs#One.Widget reference/exact',
    ]);
  });
});
