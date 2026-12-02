import { posix } from 'node:path';
import type { ProjectContext } from '@graph-review/core';

interface PathMapping {
  prefix: string;
  suffix: string;
  wildcard: boolean;
  /** Repo-relative target patterns (may contain one `*`). */
  targets: string[];
}

interface CompilerPaths {
  /** Repo-relative directory non-relative specifiers are resolved against, if any. */
  baseUrl: string | null;
  mappings: PathMapping[];
}

const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'];

/**
 * Resolves import specifiers to repo files like TypeScript's bundler resolution: relative
 * paths, `compilerOptions.paths` / `baseUrl` of the nearest tsconfig (with relative
 * `extends`), extension probing and `index` files. Packages are not resolved.
 */
export class ModuleResolver {
  private readonly configs = new Map<string, CompilerPaths>();
  private readonly nearest = new Map<string, CompilerPaths | null>();
  private readonly memo = new Map<string, string | null>();

  private constructor(private readonly files: ReadonlySet<string>) {}

  static async create(project: ProjectContext): Promise<ModuleResolver> {
    const resolver = new ModuleResolver(project.files);
    const configFiles = [...project.files].filter((f) => CONFIG_NAMES.includes(posix.basename(f)));
    const raw = new Map<string, Record<string, unknown> | null>();
    const load = async (path: string): Promise<Record<string, unknown> | null> => {
      if (raw.has(path)) return raw.get(path) ?? null;
      raw.set(path, null);
      const text = await project.readFile(path);
      const parsed = text === null ? null : parseJsonc(text);
      raw.set(path, parsed);
      return parsed;
    };
    for (const path of configFiles) {
      const paths = await resolver.compilerPaths(path, load, 0);
      if (paths) resolver.configs.set(posix.dirname(path), paths);
    }
    return resolver;
  }

  /** Repo path of the module `specifier` imported from `fromFile`, or null (package / missing). */
  resolve(fromFile: string, specifier: string): string | null {
    const dir = posix.dirname(fromFile);
    const key = `${dir}\0${specifier}`;
    const cached = this.memo.get(key);
    if (cached !== undefined) return cached;
    const result = this.resolveUncached(dir, specifier);
    this.memo.set(key, result);
    return result;
  }

  private resolveUncached(dir: string, specifier: string): string | null {
    if (
      specifier.startsWith('./') ||
      specifier.startsWith('../') ||
      specifier === '.' ||
      specifier === '..'
    ) {
      return this.probe(posix.join(dir, specifier));
    }
    const config = this.configFor(dir);
    if (!config) return null;
    const matches = config.mappings
      .filter((m) =>
        m.wildcard
          ? specifier.startsWith(m.prefix) &&
            specifier.endsWith(m.suffix) &&
            specifier.length >= m.prefix.length + m.suffix.length
          : specifier === m.prefix,
      )
      .sort((a, b) => b.prefix.length - a.prefix.length);
    for (const mapping of matches) {
      const star = specifier.slice(mapping.prefix.length, specifier.length - mapping.suffix.length);
      for (const target of mapping.targets) {
        const found = this.probe(target.replace('*', star));
        if (found) return found;
      }
    }
    return config.baseUrl !== null ? this.probe(posix.join(config.baseUrl, specifier)) : null;
  }

  private probe(candidate: string): string | null {
    const path = posix.normalize(candidate).replace(/^\.\//, '');
    if (path.startsWith('../') || path === '..') return null;
    if (this.files.has(path) && EXTENSIONS.some((e) => path.endsWith(e))) return path;
    const withoutJs = path.replace(/\.(m|c)?jsx?$/, '');
    for (const base of withoutJs === path ? [path] : [withoutJs, path]) {
      for (const extension of EXTENSIONS) {
        if (this.files.has(base + extension)) return base + extension;
      }
    }
    for (const extension of EXTENSIONS) {
      const index = `${path}/index${extension}`;
      if (this.files.has(index)) return index;
    }
    return null;
  }

  private configFor(dir: string): CompilerPaths | null {
    const cached = this.nearest.get(dir);
    if (cached !== undefined) return cached;
    const own = this.configs.get(dir);
    const result = own ?? (dir === '.' || dir === '' ? null : this.configFor(posix.dirname(dir)));
    this.nearest.set(dir, result);
    return result;
  }

  private async compilerPaths(
    path: string,
    load: (path: string) => Promise<Record<string, unknown> | null>,
    depth: number,
  ): Promise<CompilerPaths | null> {
    const json = await load(path);
    if (!json || depth > 5) return null;
    const dir = posix.dirname(path);
    let inherited: CompilerPaths = { baseUrl: null, mappings: [] };
    const extendsValue = json.extends;
    for (const parent of Array.isArray(extendsValue) ? extendsValue : [extendsValue]) {
      if (typeof parent !== 'string' || !parent.startsWith('.')) continue;
      const parentPath = posix.join(dir, parent.endsWith('.json') ? parent : `${parent}.json`);
      const parentPaths = await this.compilerPaths(parentPath, load, depth + 1);
      if (parentPaths) inherited = parentPaths;
    }
    const options = (json.compilerOptions ?? {}) as { baseUrl?: unknown; paths?: unknown };
    const baseUrl =
      typeof options.baseUrl === 'string' ? posix.join(dir, options.baseUrl) : inherited.baseUrl;
    if (!options.paths || typeof options.paths !== 'object')
      return { baseUrl, mappings: inherited.mappings };
    const root = baseUrl ?? dir;
    const mappings = Object.entries(options.paths as Record<string, unknown>).map(
      ([pattern, targets]) => {
        const star = pattern.indexOf('*');
        return {
          prefix: star < 0 ? pattern : pattern.slice(0, star),
          suffix: star < 0 ? '' : pattern.slice(star + 1),
          wildcard: star >= 0,
          targets: (Array.isArray(targets) ? targets : [])
            .filter((t): t is string => typeof t === 'string')
            .map((t) => posix.join(root, t)),
        };
      },
    );
    return { baseUrl, mappings };
  }
}

/** JSON with comments and trailing commas, as tsconfig allows. */
export function parseJsonc(text: string): Record<string, unknown> | null {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (inString) {
      out += char;
      if (char === '\\') out += text[++i] ?? '';
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (char === '/' && next === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else {
      out += char;
    }
  }
  try {
    const value: unknown = JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
