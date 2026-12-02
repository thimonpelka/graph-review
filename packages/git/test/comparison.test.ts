import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitRepository, listCommits, readCommits, resolveComparison } from '@graph-review/git';
import { FixtureRepo } from '../../../test-utils/fixture-repo.js';

/**
 * History:
 *
 *   main:    c0 ── m1 ───────────────────────┐
 *              \                              \
 *   feature:    c1 ── c2 ── c3 ── c4 ──────── c5(merge main) ── c6
 *
 * c1: f.txt b -> b2      c2: add h.txt       c3: f.txt c -> c3 (adjacent to c1's edit)
 * c4: rename g.txt -> g2.txt                 m1: add base.txt on main
 * c6: edit h.txt
 */
describe('comparison modes', () => {
  let fixture: FixtureRepo;
  let repo: GitRepository;
  const c: Record<string, string> = {};

  beforeAll(async () => {
    fixture = FixtureRepo.create();
    fixture.write('f.txt', 'a\nb\nc\n').write('g.txt', 'g content\nline 2\nline 3\n');
    c.c0 = fixture.commit('c0 initial');
    fixture.git('checkout', '--quiet', '-b', 'feature');
    c.c1 = fixture.write('f.txt', 'a\nb2\nc\n').commit('c1 edit b');
    c.c2 = fixture.write('h.txt', 'h1\n').commit('c2 add h');
    c.c3 = fixture.write('f.txt', 'a\nb2\nc3\n').commit('c3 edit c');
    fixture.git('mv', 'g.txt', 'g2.txt');
    c.c4 = fixture.commit('c4 rename g');
    fixture.git('checkout', '--quiet', 'main');
    c.m1 = fixture.write('base.txt', 'from main\n').commit('m1 base change');
    fixture.git('checkout', '--quiet', 'feature');
    fixture.git('merge', '--quiet', '--no-ff', '-m', 'c5 merge main', 'main');
    c.c5 = fixture.git('rev-parse', 'HEAD');
    c.c6 = fixture.write('h.txt', 'h1\nh2\n').commit('c6 edit h');
    repo = await GitRepository.open(fixture.root);
  });

  afterAll(async () => {
    await repo.dispose();
    fixture.cleanup();
  });

  const paths = (comparison: { changeSets: { files: { path: string }[] }[] }) =>
    comparison.changeSets.flatMap((cs) => cs.files.map((f) => f.path)).sort();

  it('three-dot compares against the merge base like GitHub', async () => {
    const comparison = await resolveComparison(repo, {
      kind: 'refs',
      base: 'main',
      head: 'feature',
      mode: 'three-dot',
    });
    expect(comparison.mode).toBe('three-dot');
    expect(comparison.headSha).toBe(c.c6);
    // After merging main, the merge base is m1, so base.txt is not part of the change.
    expect(comparison.baseSha).toBe(c.m1);
    expect(paths(comparison)).toEqual(['f.txt', 'g2.txt', 'h.txt']);
    const rename = comparison.changeSets[0]!.files.find((f) => f.path === 'g2.txt');
    expect(rename).toMatchObject({ status: 'renamed', oldPath: 'g.txt' });
    expect(comparison.commits).toEqual([c.c1, c.c2, c.c3, c.c4, c.c5, c.c6]);
  });

  it('three-dot before the base merge excludes base-branch changes', async () => {
    const comparison = await resolveComparison(repo, {
      kind: 'refs',
      base: 'main',
      head: c.c4!,
      mode: 'three-dot',
    });
    expect(comparison.baseSha).toBe(c.c0);
    expect(paths(comparison)).toEqual(['f.txt', 'g2.txt', 'h.txt']);
  });

  it('two-dot diffs the endpoints directly', async () => {
    const comparison = await resolveComparison(repo, {
      kind: 'refs',
      base: 'main',
      head: c.c4!,
      mode: 'two-dot',
    });
    expect(comparison.baseSha).toBe(c.m1);
    const base = comparison.changeSets[0]!.files.find((f) => f.path === 'base.txt');
    expect(base?.status).toBe('deleted');
  });

  it('lists commits oldest first and flags merges that bring the base in', async () => {
    const commits = await listCommits(repo, 'main', 'feature');
    expect(commits.map((x) => x.sha)).toEqual([c.c1, c.c2, c.c3, c.c4, c.c5, c.c6]);
    const merge = commits.find((x) => x.sha === c.c5)!;
    expect(merge).toMatchObject({ isMerge: true, bringsBase: true, subject: 'c5 merge main' });
    expect(commits.filter((x) => x.bringsBase)).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      subject: 'c1 edit b',
      author: { name: 'Fixture', email: 'fixture@example.com' },
    });
  });

  it('reads specific commits in the given order', async () => {
    const commits = await readCommits(repo, [c.c3!, c.c1!]);
    expect(commits.map((x) => x.subject)).toEqual(['c3 edit c', 'c1 edit b']);
  });

  it('treats a contiguous selection as parent(first)..last regardless of input order', async () => {
    const comparison = await resolveComparison(repo, { kind: 'commits', shas: [c.c3!, c.c2!] });
    expect(comparison.mode).toBe('contiguous');
    expect(comparison.baseSha).toBe(c.c1);
    expect(comparison.headSha).toBe(c.c3);
    expect(comparison.commits).toEqual([c.c2, c.c3]);
    expect(paths(comparison)).toEqual(['f.txt', 'h.txt']);
  });

  it('applies a non-contiguous selection onto parent(first)', async () => {
    const comparison = await resolveComparison(repo, { kind: 'commits', shas: [c.c4!, c.c1!] });
    expect(comparison.mode).toBe('non-contiguous');
    expect(comparison.conflict).toBeNull();
    expect(comparison.commits).toEqual([c.c1, c.c4]);
    expect(comparison.baseSha).toBe(c.c0);
    expect(paths(comparison)).toEqual(['f.txt', 'g2.txt']);
    const changeSet = comparison.changeSets[0]!;
    // The synthesized head is a tree that can be read like any revision.
    expect(await repo.readText(changeSet.headRev, 'f.txt')).toBe('a\nb2\nc\n');
    expect(await repo.readText(changeSet.headRev, 'h.txt')).toBeNull();
  });

  it('falls back to per-commit change sets on conflict', async () => {
    // c3 edits the line next to c1's edit; without c1 it cannot be applied cleanly.
    const comparison = await resolveComparison(repo, { kind: 'commits', shas: [c.c3!, c.c0!] });
    expect(comparison.mode).toBe('per-commit');
    expect(comparison.conflict).toMatchObject({ commit: c.c3, paths: ['f.txt'] });
    expect(comparison.changeSets.map((cs) => cs.id)).toEqual([c.c0, c.c3]);
    expect(comparison.changeSets[1]!.files.map((f) => f.path)).toEqual(['f.txt']);
    expect(comparison.changeSets[1]!.label).toContain('c3 edit c');
    // The root commit is diffed against the empty tree.
    expect(comparison.changeSets[0]!.files.map((f) => f.status)).toEqual(['added', 'added']);
  });

  it('never touches the working tree, index or HEAD', async () => {
    const indexHash = () =>
      createHash('sha1')
        .update(readFileSync(join(fixture.root, '.git', 'index')))
        .digest('hex');
    const before = { status: fixture.git('status', '--porcelain'), index: indexHash() };
    const head = fixture.git('rev-parse', 'HEAD');
    await resolveComparison(repo, { kind: 'commits', shas: [c.c1!, c.c4!, c.c6!] });
    await resolveComparison(repo, { kind: 'commits', shas: [c.c3!] });
    expect(fixture.git('status', '--porcelain')).toBe(before.status);
    expect(indexHash()).toBe(before.index);
    expect(fixture.git('rev-parse', 'HEAD')).toBe(head);
  });

  it('rejects unknown and option-like revisions', async () => {
    await expect(
      resolveComparison(repo, { kind: 'commits', shas: ['does-not-exist'] }),
    ).rejects.toThrow(/unknown revision/);
    await expect(
      resolveComparison(repo, { kind: 'refs', base: '--output=x', head: 'main', mode: 'two-dot' }),
    ).rejects.toThrow(/invalid revision/);
  });
});
