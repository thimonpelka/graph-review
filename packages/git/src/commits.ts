import type { CommitInfo } from '@graph-review/core';
import { assertRevision } from './exec.js';
import type { GitRepository } from './repository.js';

const FIELD = '\x1f';
const RECORD = '\x1e';
const FORMAT =
  ['%H', '%P', '%an', '%ae', '%aI', '%cn', '%ce', '%cI', '%s', '%b'].join('%x1f') + '%x1e';

/**
 * Lists commits in `base..head`, oldest first (topological). Merge commits whose
 * non-first parent is reachable from `baseTip` are flagged `bringsBase`.
 */
export async function listCommits(
  repo: GitRepository,
  base: string,
  head: string,
  baseTip: string = base,
): Promise<CommitInfo[]> {
  const output = await repo.text([
    'log',
    `--format=${FORMAT}`,
    '--topo-order',
    '--reverse',
    '--end-of-options',
    `${assertRevision(base)}..${assertRevision(head)}`,
  ]);
  return flagBaseMerges(repo, parseLog(output), baseTip);
}

/** Reads the given commits (in the given order) without walking history. */
export async function readCommits(
  repo: GitRepository,
  shas: readonly string[],
): Promise<CommitInfo[]> {
  if (shas.length === 0) return [];
  const output = await repo.text([
    'log',
    `--format=${FORMAT}`,
    '--no-walk=unsorted',
    '--end-of-options',
    ...shas.map(assertRevision),
  ]);
  return parseLog(output);
}

function parseLog(output: string): CommitInfo[] {
  return output
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.length > 0)
    .map((record) => {
      const [
        sha = '',
        parents = '',
        an = '',
        ae = '',
        ad = '',
        cn = '',
        ce = '',
        cd = '',
        subject = '',
        body = '',
      ] = record.split(FIELD);
      const parentList = parents.split(' ').filter(Boolean);
      return {
        sha,
        parents: parentList,
        subject,
        body: body.trimEnd(),
        author: { name: an, email: ae, date: ad },
        committer: { name: cn, email: ce, date: cd },
        isMerge: parentList.length > 1,
        bringsBase: false,
      };
    });
}

async function flagBaseMerges(
  repo: GitRepository,
  commits: CommitInfo[],
  baseTip: string,
): Promise<CommitInfo[]> {
  // Sequential: merges are rare, and this avoids spawning one git process per commit at once.
  for (const commit of commits) {
    for (const parent of commit.parents.slice(1)) {
      if (await repo.isAncestor(parent, baseTip)) {
        commit.bringsBase = true;
        break;
      }
    }
  }
  return commits;
}

/**
 * Stable patch ids (`git patch-id --stable`) of the non-merge commits in `base..head`, keyed by
 * commit sha. Equal ids mean equal changes, so they recognize commits rewritten by a rebase.
 */
export async function patchIds(
  repo: GitRepository,
  base: string,
  head: string,
): Promise<Map<string, string>> {
  const log = await repo.run([
    'log',
    '-p',
    '--no-merges',
    '--no-color',
    '--no-ext-diff',
    '--format=commit %H',
    '--end-of-options',
    `${assertRevision(base)}..${assertRevision(head)}`,
  ]);
  const output = await repo.text(['patch-id', '--stable'], { input: log.stdout });
  const ids = new Map<string, string>();
  for (const line of output.split('\n')) {
    const [patchId, sha] = line.trim().split(' ');
    if (patchId && sha) ids.set(sha, patchId);
  }
  return ids;
}
