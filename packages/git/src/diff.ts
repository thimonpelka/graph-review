import type { FileDiff } from '@graph-review/core';
import { assertRevision } from './exec.js';
import { parseUnifiedDiff } from './diff-parser.js';
import type { GitRepository } from './repository.js';

/**
 * Diffs two tree-ish revisions with plumbing (`diff-tree`) so user diff config
 * (external tools, noprefix, relative, ...) cannot change the output format.
 */
export async function diffTrees(
  repo: GitRepository,
  base: string,
  head: string,
): Promise<FileDiff[]> {
  const output = await repo.text([
    'diff-tree',
    '-r',
    '-p',
    '--no-commit-id',
    '--find-renames',
    '--full-index',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--end-of-options',
    assertRevision(base),
    assertRevision(head),
  ]);
  return parseUnifiedDiff(output);
}
