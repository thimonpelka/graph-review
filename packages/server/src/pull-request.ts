import type { PullRequestInfo } from '@graph-review/core';
import { GitError, type GitRepository, type RefsSpec } from '@graph-review/git';
import { getPullRequest } from '@graph-review/github';

export interface ResolvedPullRequest {
  pr: PullRequestInfo;
  spec: RefsSpec;
}

/**
 * Looks up a PR via `gh` and makes sure both endpoint commits exist locally, fetching
 * `refs/pull/<n>/head` (works for forks) and the base branch when needed. Fetching writes
 * objects and nothing else (`--no-write-fetch-head`, no destination refs).
 */
export async function resolvePullRequest(
  repo: GitRepository,
  number: number,
  remote: string,
): Promise<ResolvedPullRequest> {
  const pr = await getPullRequest(repo.root, number);
  const refspecs: string[] = [];
  if (!(await repo.hasCommit(pr.headSha))) refspecs.push(`refs/pull/${number}/head`);
  if (!(await repo.hasCommit(pr.baseSha))) refspecs.push(`refs/heads/${pr.baseRefName}`);
  if (refspecs.length > 0) await repo.fetch(remote, refspecs);
  for (const sha of [pr.headSha, pr.baseSha]) {
    if (!(await repo.hasCommit(sha))) {
      throw new GitError(
        `commit ${sha} of PR #${number} is not available from ${remote}`,
        [],
        null,
        '',
      );
    }
  }
  return { pr, spec: { kind: 'refs', base: pr.baseSha, head: pr.headSha, mode: 'three-dot' } };
}
