import type {
  CodeSymbol,
  Edge,
  FileAnalysis,
  LanguageAnalyzer,
  Reference,
  SymbolIndex,
} from '@graph-review/core';
import type { AnalysisHost } from '../host.js';
import { CSharpResolver } from './resolve.js';

/** C# via tree-sitter: types, members, minimal-API endpoints, DI registrations. */
export class CSharpAnalyzer implements LanguageAnalyzer {
  readonly type = 'language';
  readonly id = 'csharp';
  readonly version = '1';
  readonly languages = ['csharp'];
  readonly filePatterns = ['**/*.cs'];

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

  resolve(references: readonly Reference[], index: SymbolIndex): Edge[] {
    return new CSharpResolver(this.id, index, references).resolve();
  }
}
