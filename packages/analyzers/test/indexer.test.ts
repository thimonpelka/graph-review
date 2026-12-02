import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
  type AnalysisCache,
  type SourceFile,
} from '@graph-review/analyzers';
import type { CachedAnalysis } from '../src/analysis-codec.js';
import { describe, expect, it } from 'vitest';

class MemoryCache implements AnalysisCache {
  readonly entries = new Map<string, CachedAnalysis>();
  getMany(keys: readonly string[]) {
    return new Map(
      keys.flatMap((k) => (this.entries.has(k) ? [[k, this.entries.get(k)!] as const] : [])),
    );
  }
  setMany(entries: Iterable<readonly [string, CachedAnalysis]>) {
    for (const [key, value] of entries) this.entries.set(key, value);
  }
}

const contents: Record<string, string> = {
  'a.ts': 'export const a = 1;',
  'b.cs': 'class B { }',
  'big.ts': 'x'.repeat(50),
  'readme.md': '# hi',
  'broken.ts': '',
};

const files: SourceFile[] = Object.entries(contents).map(([path, text]) => ({
  path,
  oid: `${path}-v1`,
  size: text.length,
}));

const indexer = (cache: AnalysisCache) =>
  new ProjectIndexer(createDefaultAnalyzers(createAnalysisHost({ threads: 0 })), cache, {
    maxFileBytes: 40,
  });

describe('ProjectIndexer', () => {
  it('analyzes matching files once per blob, through the persistent cache', async () => {
    const cache = new MemoryCache();
    const reads: string[] = [];
    const read = async (file: SourceFile) => {
      reads.push(file.path);
      return file.path === 'broken.ts' ? null : (contents[file.path] ?? null);
    };
    const first = await indexer(cache).analyze(files, read);
    expect(first.files.map((f) => [f.path, f.analyzer])).toEqual([
      ['a.ts', 'typescript'],
      ['b.cs', 'csharp'],
    ]);
    expect(first.parsed).toBe(2);
    expect(first.skipped).toEqual([
      { path: 'big.ts', reason: 'larger than 40 bytes' },
      { path: 'broken.ts', reason: 'binary or unreadable' },
    ]);
    expect([...cache.entries.keys()].sort()).toEqual([
      'csharp@1/2:b.cs-v1:b.cs',
      'typescript@1/2:a.ts-v1:a.ts',
    ]);

    reads.length = 0;
    const second = await indexer(cache).analyze(files, read);
    expect(second.parsed).toBe(0);
    expect(reads).toEqual(['broken.ts']);
    expect(second.files).toEqual(first.files);
  });

  it('stops when aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      indexer(new MemoryCache()).analyze(files, async (f) => contents[f.path] ?? null, {
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
});
