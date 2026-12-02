import type { CodeSymbol, FileAnalysis, Reference } from '@graph-review/core';

/**
 * Cached form of a {@link FileAnalysis}. Whole revisions are read from the cache on every run,
 * so the form is compact: the path (part of the cache key) is left out of every symbol and
 * reference, ids are stored relative to it, ranges are tuples and empty defaults are omitted.
 * Decoding shares one path string per file instead of one copy per symbol and reference.
 */
export interface CachedAnalysis {
  s: CachedSymbol[];
  r: CachedReference[];
}

interface CachedSymbol {
  id: string;
  name: string;
  qn: string;
  kind: CodeSymbol['kind'];
  lang: string;
  range: [number, number, number, number];
  parent?: string;
  sig?: string;
  exported?: true;
  supertypes?: string[];
  http?: CodeSymbol['http'];
  tags?: string[];
}

interface CachedReference {
  kind: Reference['kind'];
  from?: string;
  line: number;
  col: number;
  target: string;
  q?: string[];
  source?: string;
  targs?: string[];
  alias?: string;
  receiverType?: string;
  stringArgs?: (string | null)[];
  tags?: string[];
}

/** Bumped whenever the cached form changes; part of the cache key. */
export const ANALYSIS_CODEC_VERSION = 2;

/** Ids are `<path>#...`, so a relative id starts with `#` and an absolute one never does. */
function relative(id: string, path: string): string {
  return id.startsWith(`${path}#`) ? id.slice(path.length) : id;
}

function absolute(id: string, path: string): string {
  return id.startsWith('#') ? path + id : id;
}

export function encodeAnalysis(path: string, analysis: FileAnalysis): CachedAnalysis {
  return {
    s: analysis.symbols.map((symbol) => {
      const { range } = symbol;
      const cached: CachedSymbol = {
        id: relative(symbol.id, path),
        name: symbol.name,
        qn: symbol.qualifiedName,
        kind: symbol.kind,
        lang: symbol.language,
        range: [range.startLine, range.startColumn, range.endLine, range.endColumn],
      };
      if (symbol.parentId !== null) cached.parent = relative(symbol.parentId, path);
      if (symbol.signature !== null) cached.sig = symbol.signature;
      if (symbol.exported) cached.exported = true;
      if (symbol.supertypes.length > 0) cached.supertypes = symbol.supertypes;
      if (symbol.http) cached.http = symbol.http;
      if (symbol.tags) cached.tags = symbol.tags;
      return cached;
    }),
    r: analysis.references.map((ref) => {
      const cached: CachedReference = {
        kind: ref.kind,
        line: ref.line,
        col: ref.column,
        target: ref.targetName,
      };
      if (ref.fromSymbolId !== null) cached.from = relative(ref.fromSymbolId, path);
      if (ref.qualifiers.length > 0) cached.q = ref.qualifiers;
      if (ref.source !== null) cached.source = ref.source;
      if (ref.typeArguments.length > 0) cached.targs = ref.typeArguments;
      if (ref.alias !== undefined) cached.alias = ref.alias;
      if (ref.receiverType !== undefined) cached.receiverType = ref.receiverType;
      if (ref.stringArgs) cached.stringArgs = ref.stringArgs;
      if (ref.tags) cached.tags = ref.tags;
      return cached;
    }),
  };
}

const NONE: string[] = [];

export function decodeAnalysis(path: string, cached: CachedAnalysis): FileAnalysis {
  return {
    symbols: cached.s.map((s) => {
      const [startLine, startColumn, endLine, endColumn] = s.range;
      const symbol: CodeSymbol = {
        id: absolute(s.id, path),
        name: s.name,
        qualifiedName: s.qn,
        kind: s.kind,
        language: s.lang,
        path,
        range: { startLine, startColumn, endLine, endColumn },
        parentId: s.parent === undefined ? null : absolute(s.parent, path),
        signature: s.sig ?? null,
        exported: s.exported ?? false,
        supertypes: s.supertypes ?? NONE,
      };
      if (s.http) symbol.http = s.http;
      if (s.tags) symbol.tags = s.tags;
      return symbol;
    }),
    references: cached.r.map((r) => {
      const ref: Reference = {
        path,
        kind: r.kind,
        fromSymbolId: r.from === undefined ? null : absolute(r.from, path),
        line: r.line,
        column: r.col,
        targetName: r.target,
        qualifiers: r.q ?? NONE,
        source: r.source ?? null,
        typeArguments: r.targs ?? NONE,
      };
      if (r.alias !== undefined) ref.alias = r.alias;
      if (r.receiverType !== undefined) ref.receiverType = r.receiverType;
      if (r.stringArgs) ref.stringArgs = r.stringArgs;
      if (r.tags) ref.tags = r.tags;
      return ref;
    }),
  };
}
