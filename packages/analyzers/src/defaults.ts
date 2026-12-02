import type { AnalyzerPlugin } from '@graph-review/core';
import { CSharpAnalyzer } from './csharp/index.js';
import type { AnalysisHost } from './host.js';
import { SwaggerBridge } from './swagger/index.js';
import { TypeScriptAnalyzer } from './typescript/index.js';

/** The built-in analyzers, sharing one extraction host. */
export function createDefaultAnalyzers(host: AnalysisHost): AnalyzerPlugin[] {
  return [new CSharpAnalyzer(host), new TypeScriptAnalyzer(host), new SwaggerBridge()];
}
