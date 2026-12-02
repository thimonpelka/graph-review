import type { PullRequestInfo } from '@graph-review/core';
import { GhError, runGh } from './gh.js';

interface GhPullRequest {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
  baseRefOid: string;
  headRefOid: string;
}

const FIELDS = 'number,title,url,baseRefName,headRefName,baseRefOid,headRefOid';

/** Fetches PR metadata for the GitHub repository that `repoPath`'s remotes point at. */
export async function getPullRequest(repoPath: string, number: number): Promise<PullRequestInfo> {
  if (!Number.isInteger(number) || number <= 0) throw new GhError(`invalid PR number: ${number}`);
  const json = await runGh(repoPath, ['pr', 'view', String(number), '--json', FIELDS]);
  const pr = JSON.parse(json) as GhPullRequest;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    baseSha: pr.baseRefOid,
    headSha: pr.headRefOid,
  };
}
