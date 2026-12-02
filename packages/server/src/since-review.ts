import type { CommitInfo, LastReviewResponse } from '@graph-review/core';
import { patchIds, type GitRepository } from '@graph-review/git';
import type { SubmittedReview } from '@graph-review/github';

export interface SinceReviewInput {
  repo: GitRepository;
  /** The scope's commits (`base..head`), oldest first. */
  commits: readonly CommitInfo[];
  base: string;
  head: string;
  review: SubmittedReview | null;
  /** Makes a commit available locally (e.g. by fetching it); false when that fails. */
  ensureCommit(sha: string): Promise<boolean>;
}

const count = (n: number) => `${n} commit${n === 1 ? '' : 's'}`;

/**
 * Selects the scope commits made since the viewer's last review: those after the reviewed head
 * commit. When the branch was rewritten (force-push, rebase) the reviewed commit is not on it
 * any more; then commits are compared with the reviewed version by patch id, or, if the reviewed
 * commit cannot be fetched, by commit date. Merges that bring the base branch in are skipped.
 */
export async function commitsSinceReview(input: SinceReviewInput): Promise<LastReviewResponse> {
  const { review, repo, base, head } = input;
  if (!review) {
    return {
      review: null,
      commits: [],
      basis: null,
      message: 'You have not submitted a review of this pull request yet.',
    };
  }
  const reviewable = input.commits.filter((c) => !c.bringsBase);
  const reviewed = `your last review (${review.commitSha.slice(0, 8)}, ${review.submittedAt.slice(0, 10)})`;
  const index = input.commits.findIndex((c) => c.sha === review.commitSha);
  if (index >= 0) {
    const after = new Set(input.commits.slice(index + 1).map((c) => c.sha));
    const commits = reviewable.filter((c) => after.has(c.sha)).map((c) => c.sha);
    return {
      review,
      commits,
      basis: 'ancestry',
      message:
        commits.length === 0
          ? `No new commits since ${reviewed}.`
          : `${count(commits.length)} since ${reviewed}.`,
    };
  }

  const rewritten = `The commit of ${reviewed} is no longer on the branch (force-push or rebase)`;
  if (await input.ensureCommit(review.commitSha)) {
    const [before, now] = await Promise.all([
      patchIds(repo, base, review.commitSha),
      patchIds(repo, base, head),
    ]);
    const seen = new Set(before.values());
    const commits = reviewable
      .filter((c) => {
        const id = now.get(c.sha);
        return id === undefined || !seen.has(id);
      })
      .map((c) => c.sha);
    return {
      review,
      commits,
      basis: 'patch-id',
      message:
        commits.length === 0
          ? `${rewritten}, but every current commit matches a reviewed one by its changes.`
          : `${rewritten}. Selected the ${count(commits.length)} of ${reviewable.length} whose changes were not in the reviewed version.`,
    };
  }

  const since = Date.parse(review.submittedAt);
  const commits = reviewable.filter((c) => Date.parse(c.committer.date) > since).map((c) => c.sha);
  return {
    review,
    commits,
    basis: 'date',
    message: `${rewritten} and could not be fetched. Selected the ${count(commits.length)} of ${reviewable.length} committed after the review.`,
  };
}
