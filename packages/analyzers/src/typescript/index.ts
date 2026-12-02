import type {
  CodeSymbol,
  Edge,
  FileAnalysis,
  LanguageAnalyzer,
  ProjectContext,
  Reference,
  SymbolIndex,
} from '@graph-review/core';
import type { AnalysisHost } from '../host.js';
import { ModuleResolver } from './modules.js';
import { ScriptResolver } from './resolve.js';

/** TypeScript, TSX and JavaScript via tree-sitter: functions, components, hooks, classes, imports. */
export class TypeScriptAnalyzer implements LanguageAnalyzer {
  readonly type = 'language';
  readonly id = 'typescript';
  readonly version = '1';
  readonly languages = ['typescript', 'tsx', 'javascript'];
  readonly filePatterns = ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'];

  constructor(private readonly host: AnalysisHost) {}

  analyzeFile(path: string, content: string): Promise<FileAnalysis> {
    return this.host.analyze(this.id, path, content);
  }

  async indexFile(path: string, content: string): Promise<CodeSymbol[]> {
    return (await this.analyzeFile(path, content)).symbols;
  }

  async extractReferences(path: string, content: string): Promise<Reference[]> {
    return (await this.analyzeFile(path, content)).references;
  }

  async resolve(
    references: readonly Reference[],
    index: SymbolIndex,
    project: ProjectContext,
  ): Promise<Edge[]> {
    const modules = await ModuleResolver.create(project);
    return new ScriptResolver(this.id, index, modules, references).resolve(references);
  }
}
