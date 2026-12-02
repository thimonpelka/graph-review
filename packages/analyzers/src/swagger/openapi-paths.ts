export interface OpenApiOperation {
  /** Upper-case HTTP method. */
  method: string;
  route: string;
  startLine: number;
  endLine: number;
}

const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

/**
 * Operations of an openapi-typescript `export interface paths { '/route': { get: {...} } }`
 * declaration. A small scanner (strings, comments, braces) instead of a full parse: generated
 * clients are large and only this shape matters.
 */
export function parseOpenApiPaths(content: string): OpenApiOperation[] {
  const start = /export\s+interface\s+paths\s*\{/.exec(content);
  if (!start) return [];
  const scanner = new Scanner(content, start.index + start[0].length, lineAt(content, start.index));
  const operations: OpenApiOperation[] = [];
  let depth = 1;
  let route: { path: string; line: number; first: number } | null = null;
  let operation: { method: string; line: number } | null = null;

  while (depth > 0 && !scanner.done) {
    const token = scanner.next();
    if (token === null) break;
    if (token.kind === 'open') {
      depth++;
      continue;
    }
    if (token.kind === 'close') {
      depth--;
      if (depth === 2 && operation && route) {
        operations.push({
          method: operation.method,
          route: route.path,
          startLine: operation.line,
          endLine: token.line,
        });
        operation = null;
      } else if (depth === 1 && route) {
        const ops = operations.slice(route.first);
        // The route entry's own lines (key, shared parameters) belong to its first / last operation.
        if (ops[0]) ops[0].startLine = route.line;
        const last = ops.at(-1);
        if (last) last.endLine = token.line;
        route = null;
      }
      continue;
    }
    if (depth === 1 && token.kind === 'string' && scanner.followedByObject()) {
      route = { path: token.text, line: token.line, first: operations.length };
    } else if (
      depth === 2 &&
      token.kind === 'word' &&
      METHODS.has(token.text) &&
      scanner.followedByObject()
    ) {
      operation = { method: token.text.toUpperCase(), line: token.line };
    }
  }
  return operations;
}

function lineAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}

type Token =
  | { kind: 'open' | 'close'; line: number }
  | { kind: 'string' | 'word'; text: string; line: number };

class Scanner {
  constructor(
    private readonly text: string,
    private index: number,
    private line: number,
  ) {}

  get done(): boolean {
    return this.index >= this.text.length;
  }

  next(): Token | null {
    for (;;) {
      this.skipTrivia();
      if (this.done) return null;
      const char = this.text[this.index] ?? '';
      const line = this.line;
      if (char === '{' || char === '}') {
        this.index++;
        return { kind: char === '{' ? 'open' : 'close', line };
      }
      if (char === "'" || char === '"' || char === '`') {
        return { kind: 'string', text: this.string(char), line };
      }
      const word = /^[A-Za-z_$][\w$]*/.exec(this.text.slice(this.index, this.index + 64));
      this.index += word ? word[0].length : 1;
      if (word) return { kind: 'word', text: word[0], line };
    }
  }

  /** `: {` follows (an optional `?:` means the operation is absent). */
  followedByObject(): boolean {
    this.skipTrivia();
    if (this.text[this.index] !== ':') return false;
    this.index++;
    this.skipTrivia();
    return this.text[this.index] === '{';
  }

  private string(quote: string): string {
    let value = '';
    this.index++;
    while (!this.done) {
      const char = this.text[this.index] ?? '';
      if (char === '\\') {
        value += this.text[this.index + 1] ?? '';
        this.index += 2;
        continue;
      }
      if (char === '\n') this.line++;
      this.index++;
      if (char === quote) break;
      value += char;
    }
    return value;
  }

  private skipTrivia(): void {
    while (!this.done) {
      const char = this.text[this.index];
      if (char === '\n') {
        this.line++;
        this.index++;
      } else if (char === ' ' || char === '\t' || char === '\r' || char === ';' || char === ',') {
        this.index++;
      } else if (char === '/' && this.text[this.index + 1] === '/') {
        while (!this.done && this.text[this.index] !== '\n') this.index++;
      } else if (char === '/' && this.text[this.index + 1] === '*') {
        const end = this.text.indexOf('*/', this.index + 2);
        const stop = end < 0 ? this.text.length : end + 2;
        for (let i = this.index; i < stop; i++) if (this.text.charCodeAt(i) === 10) this.line++;
        this.index = stop;
      } else {
        return;
      }
    }
  }
}
