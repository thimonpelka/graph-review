import type { FileAnalysis } from '@graph-review/core';
import { extractCSharp } from './csharp/extract.js';
import { withTree, type GrammarId } from './tree-sitter/runtime.js';
import { extractScript, type ScriptLanguage } from './typescript/extract.js';

/** Single-file extraction per built-in analyzer id; runs in worker threads or inline. */
export type Extractor = (path: string, content: string) => Promise<FileAnalysis>;

const SCRIPT_LANGUAGES: Record<string, { grammar: GrammarId; language: ScriptLanguage }> = {
  ts: { grammar: 'typescript', language: 'typescript' },
  mts: { grammar: 'typescript', language: 'typescript' },
  cts: { grammar: 'typescript', language: 'typescript' },
  tsx: { grammar: 'tsx', language: 'tsx' },
  js: { grammar: 'tsx', language: 'javascript' },
  jsx: { grammar: 'tsx', language: 'javascript' },
  mjs: { grammar: 'tsx', language: 'javascript' },
  cjs: { grammar: 'tsx', language: 'javascript' },
};

export const EXTRACTORS: Readonly<Record<string, Extractor>> = {
  csharp: (path, content) =>
    withTree('c-sharp', content, (tree) => extractCSharp(tree.rootNode, path)),
  typescript: (path, content) => {
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
    const { grammar, language } = SCRIPT_LANGUAGES[extension] ?? {
      grammar: 'tsx',
      language: 'javascript',
    };
    return withTree(grammar, content, (tree) => extractScript(tree.rootNode, path, language));
  },
};
