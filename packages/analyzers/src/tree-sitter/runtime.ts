import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Language, Parser, type Tree } from 'web-tree-sitter';

export type GrammarId = 'c-sharp' | 'typescript' | 'tsx';

const require = createRequire(import.meta.url);
const grammarDir = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');

let ready: Promise<void> | null = null;
const parsers = new Map<GrammarId, Promise<Parser>>();

function parserFor(grammar: GrammarId): Promise<Parser> {
  let parser = parsers.get(grammar);
  if (!parser) {
    ready ??= Parser.init();
    parser = ready.then(async () => {
      const language = await Language.load(
        await readFile(join(grammarDir, `tree-sitter-${grammar}.wasm`)),
      );
      const instance = new Parser();
      instance.setLanguage(language);
      return instance;
    });
    parsers.set(grammar, parser);
  }
  return parser;
}

/** Parses `content` and passes the tree to `use`; the tree's WASM memory is freed afterwards. */
export async function withTree<T>(
  grammar: GrammarId,
  content: string,
  use: (tree: Tree) => T,
): Promise<T> {
  const parser = await parserFor(grammar);
  const tree = parser.parse(content);
  if (!tree) throw new Error(`tree-sitter failed to parse (${grammar})`);
  try {
    return use(tree);
  } finally {
    tree.delete();
  }
}
