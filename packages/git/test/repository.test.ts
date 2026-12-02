import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitRepository } from '@graph-review/git';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

describe('GitRepository', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  let first: string;
  const large = 'x'.repeat(1023).concat('\n').repeat(4096);

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    fixture
      .write('src/ünïcode name.ts', 'export const greeting = "grüße";\n')
      .write('bin.dat', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]))
      .write('large.txt', large);
    first = fixture.commit('first');
    fixture.write('src/ünïcode name.ts', 'export const greeting = "hello";\n').commit('second');
    // Open from a subdirectory with a Windows-style path to exercise root detection.
    repo = await GitRepository.open(`${fixture.root}\\src`);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  it('resolves the working tree root', () => {
    expect(repo.root.toLowerCase()).toBe(fixture.root.toLowerCase());
  });

  it('reads UTF-8 files at different revisions', async () => {
    expect(await repo.readText(first, 'src/ünïcode name.ts')).toContain('grüße');
    expect(await repo.readText('HEAD', 'src/ünïcode name.ts')).toContain('hello');
    expect(await repo.readText('HEAD', 'src\\ünïcode name.ts')).toContain('hello');
  });

  it('lists every blob of a tree with its oid, including unicode paths', async () => {
    const entries = await repo.listTree('HEAD');
    expect(entries.map((e) => e.path)).toEqual(['bin.dat', 'large.txt', 'src/ünïcode name.ts']);
    const blob = await repo.readBlob('HEAD', 'src/ünïcode name.ts');
    expect(entries[2]).toEqual({
      path: 'src/ünïcode name.ts',
      oid: blob?.oid,
      mode: '100644',
      size: blob?.size,
    });
    expect((await repo.readBlobById(blob?.oid ?? ''))?.content.toString('utf8')).toContain('hello');
  });

  it('returns null for missing paths, directories and unknown revisions', async () => {
    expect(await repo.readBlob('HEAD', 'nope.txt')).toBeNull();
    expect(await repo.readBlob('HEAD', 'src')).toBeNull();
    expect(await repo.readBlob('0123456789abcdef0123456789abcdef01234567', 'x')).toBeNull();
  });

  it('detects binary content', async () => {
    const blob = await repo.readBlob('HEAD', 'bin.dat');
    expect(blob).toMatchObject({ binary: true, size: 5 });
    expect(await repo.readText('HEAD', 'bin.dat')).toBeNull();
  });

  it('streams large blobs and many concurrent reads through one process', async () => {
    const reads = Array.from({ length: 50 }, (_, i) =>
      i % 2 === 0
        ? repo.readText('HEAD', 'large.txt')
        : repo.readText(first, 'src/ünïcode name.ts'),
    );
    const results = await Promise.all(reads);
    expect(results[0]).toBe(large);
    expect(results[1]).toContain('grüße');
    expect(results.every((r) => r !== null)).toBe(true);
  });

  it('resolves commits and merge bases', async () => {
    expect(await repo.resolveCommit('HEAD~1')).toBe(first);
    expect(await repo.tryResolveCommit('no-such-ref')).toBeNull();
    expect(await repo.mergeBase('HEAD', first)).toBe(first);
    expect(await repo.isAncestor(first, 'HEAD')).toBe(true);
    expect(await repo.isAncestor('HEAD', first)).toBe(false);
    expect(await repo.emptyTree()).toMatch(/^[0-9a-f]{40,64}$/);
  });
});
