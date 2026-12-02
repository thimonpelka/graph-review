import { describe, expect, it } from 'vitest';
import { EXTRACTORS } from '../src/extractors.js';
import { parseJsonc } from '../src/typescript/modules.js';
import { analyzeProject } from './project.js';

const extract = (path: string, source: string) => EXTRACTORS.typescript!(path, source);

describe('TypeScript extraction', () => {
  it('classifies functions, components, hooks, classes and types', async () => {
    const { symbols } = await extract(
      'src/Page.tsx',
      `import { memo } from 'react';
export default function Page() { return <Card />; }
export const Card = memo(() => <div />);
export const useThing = () => 1;
function helper(a: number) { return a; }
export class Store extends Base { static create() {} save = () => {}; private count = 0; }
export interface Props { a: string }
type Local = string;
export enum Mode { A }
const PATH = '/x' as const;
`,
    );
    expect(symbols.map((s) => [s.kind, s.qualifiedName, s.exported, s.tags ?? []])).toEqual([
      ['module', '', false, []],
      ['component', 'Page', true, ['default-export']],
      ['component', 'Card', true, []],
      ['hook', 'useThing', true, []],
      ['function', 'helper', false, []],
      ['class', 'Store', true, []],
      ['method', 'Store.create', false, ['static']],
      ['method', 'Store.save', false, []],
      ['property', 'Store.count', false, []],
      ['interface', 'Props', true, []],
      ['type', 'Local', false, []],
      ['enum', 'Mode', true, []],
      ['variable', 'PATH', false, []],
    ]);
    expect(symbols.find((s) => s.name === 'helper')?.signature).toBe('helper(a: number)');
    expect(symbols.find((s) => s.name === 'Store')?.supertypes).toEqual(['Base']);
  });

  it('extracts imports, re-exports, calls, JSX, values and constant string arguments', async () => {
    const { references } = await extract(
      'src/a.ts',
      `import Def, * as ns from './m';
import { a as b, type T } from '@/x';
export { c as d } from './c';
export * from './all';
export default Def;
const ROUTE = '/api/{id}';
export function run(): T {
  b.call(ROUTE, \`/t\`);
  ns.go();
  new Thing();
  list.map(Def);
  return import('./lazy');
}
`,
    );
    expect(
      references.map((r) => [
        r.kind,
        r.fromSymbolId?.split('#')[1],
        [...r.qualifiers, r.targetName].join('.'),
        r.alias ?? '',
        r.source ?? '',
        JSON.stringify(r.stringArgs ?? null),
        r.tags?.join(',') ?? '',
      ]),
    ).toEqual([
      ['import', '', 'default', 'Def', './m', 'null', ''],
      ['import', '', '*', 'ns', './m', 'null', ''],
      ['import', '', 'a', 'b', '@/x', 'null', ''],
      ['import', '', 'T', 'T', '@/x', 'null', ''],
      ['reexport', '', 'c', 'd', './c', 'null', ''],
      ['reexport', '', '*', '', './all', 'null', ''],
      ['reexport', '', 'Def', 'default', '', 'null', ''],
      ['type', 'run', 'T', '', '', 'null', ''],
      ['call', 'run', 'b.call', '', '', '["/api/{id}","/t"]', ''],
      ['call', 'run', 'ns.go', '', '', 'null', ''],
      ['construct', 'run', 'Thing', '', '', 'null', ''],
      ['call', 'run', 'list.map', '', '', 'null', ''],
      ['call', 'run', 'Def', '', '', 'null', 'value'],
      ['call', 'run', 'default', '', './lazy', 'null', ''],
    ]);
  });

  it('parses tsconfig JSON with comments and trailing commas', () => {
    expect(parseJsonc('{ // c\n "a": "//x", /* b */ "c": [1,], }')).toEqual({ a: '//x', c: [1] });
    expect(parseJsonc('not json')).toBeNull();
  });
});

describe('TypeScript resolution', () => {
  it('follows tsconfig paths, barrels, default and namespace imports', async () => {
    const { links } = await analyzeProject({
      'app/tsconfig.json':
        '{ "extends": "./tsconfig.base.json", "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
      'app/tsconfig.base.json': '{ "compilerOptions": { "baseUrl": "." } }',
      'app/src/pages/Page.tsx': `import { Button, useCounter } from '@/ui';
import * as api from '@/api/client.js';
import Layout from 'src/Layout';
export default function Page() {
  const count = useCounter();
  api.fetchItems();
  return <Layout><Button onClick={api.save} /></Layout>;
}
`,
      'app/src/ui/index.ts':
        "export * from './Button';\nexport { useCount as useCounter } from './hooks';\n",
      'app/src/ui/Button.tsx': 'export function Button() { return <button />; }\n',
      'app/src/ui/hooks.ts': 'export function useCount() { return 1; }\n',
      'app/src/api/client.ts': 'export function fetchItems() {}\nexport const save = () => {};\n',
      'app/src/Layout.tsx': 'const Layout = () => null;\nexport default Layout;\n',
      'app/src/model.ts': 'export class Model { run() { this.step(); } step() {} }\n',
    });
    expect(links).toEqual([
      'app/src/model.ts#Model.run -> app/src/model.ts#Model.step call/exact',
      'app/src/pages/Page.tsx#Page -> app/src/Layout.tsx#Layout call/exact',
      'app/src/pages/Page.tsx#Page -> app/src/api/client.ts#fetchItems call/exact',
      'app/src/pages/Page.tsx#Page -> app/src/ui/Button.tsx#Button call/exact',
      'app/src/pages/Page.tsx#Page -> app/src/ui/hooks.ts#useCount call/exact',
    ]);
  });
});
