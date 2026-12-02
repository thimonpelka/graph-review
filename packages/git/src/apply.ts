import type { ConflictInfo } from '@graph-review/core';
import type { GitRepository } from './repository.js';

export interface CommitToApply {
  sha: string;
  /** Tree-ish the commit's changes are taken relative to (its first parent, or the empty tree). */
  mergeBase: string;
}

export type ApplyResult = { ok: true; tree: string } | { ok: false; conflict: ConflictInfo };

/**
 * Cherry-picks commits in order onto `startTree` purely in the object database using
 * `git merge-tree --write-tree --merge-base`. No index, working tree or ref is touched;
 * only (unreferenced) tree and blob objects are written.
 */
export async function applyCommits(
  repo: GitRepository,
  startTree: string,
  commits: readonly CommitToApply[],
): Promise<ApplyResult> {
  let tree = startTree;
  for (const commit of commits) {
    const result = await repo.run(
      [
        'merge-tree',
        '--write-tree',
        '--name-only',
        `--merge-base=${commit.mergeBase}`,
        tree,
        commit.sha,
      ],
      { okExitCodes: [1] },
    );
    const output = result.stdout.toString('utf8');
    const [head = '', ...rest] = output.split('\n');
    if (result.exitCode === 0) {
      tree = head.trim();
      continue;
    }
    // Conflict output: tree oid, conflicted paths, blank line, informational messages.
    const blank = rest.indexOf('');
    const paths = (blank < 0 ? rest : rest.slice(0, blank)).filter(Boolean);
    const message =
      blank < 0
        ? ''
        : rest
            .slice(blank + 1)
            .join('\n')
            .trim();
    return { ok: false, conflict: { commit: commit.sha, paths, message } };
  }
  return { ok: true, tree };
}
