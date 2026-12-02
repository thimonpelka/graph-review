export {
  buildGraph,
  type GraphBuildInput,
  type GraphBuildOptions,
  type GraphFile,
  type PathInfo,
} from './build.js';
export { computeSymbolChanges, type SymbolChanges, type SymbolsBySide } from './changes.js';
export { innermostSymbolAt, simpleTypeName, SymbolTable } from './symbol-table.js';
