import type { ChangeSet, Comparison, ComparisonSpec } from '@graph-review/core';
import { applyCommits } from './apply.js';
import { readCommits } from './commits.js';
import { diffTrees } from './diff.js';
import { GitError } from './exec.js';
import type { GitRepository } from './repository.js';

export type RefsSpec = Extract<ComparisonSpec, { kind: 'refs' }>;
export type CommitsSpec = Extract<ComparisonSpec, { kind: 'commits' }>;

/** Resolves a refs or commits comparison. PR specs are resolved to refs by the caller. */
export function resolveComparison(
  repo: GitRepository,
  spec: RefsSpec | CommitsSpec,
): Promise<Comparison> {
  return spec.kind === 'refs' ? resolveRefs(repo, spec) : resolveCommits(repo, spec);
}

async function resolveRefs(repo: GitRepository, spec: RefsSpec): Promise<Comparison> {
  const [baseTip, headSha] = await Promise.all([
    repo.resolveCommit(spec.base),
    repo.resolveCommit(spec.head),
  ]);
  let baseSha = baseTip;
  if (spec.mode === 'three-dot') {
    const mergeBase = await repo.mergeBase(baseTip, headSha);
    if (!mergeBase) {
      throw new GitError(`no merge base between ${spec.base} and ${spec.head}`, [], null, '');
    }
    baseSha = mergeBase;
  }
  const label = `${displayRev(spec.base)}${spec.mode === 'three-dot' ? '...' : '..'}${displayRev(spec.head)}`;
  const [commits, files] = await Promise.all([
    revList(repo, [`${baseTip}..${headSha}`]),
    diffTrees(repo, baseSha, headSha),
  ]);
  return {
    spec,
    mode: spec.mode,
    label,
    baseSha,
    headSha,
    commits,
    changeSets: [{ id: 'all', label, baseRev: baseSha, headRev: headSha, files }],
    conflict: null,
  };
}

async function resolveCommits(repo: GitRepository, spec: CommitsSpec): Promise<Comparison> {
  if (spec.shas.length === 0) throw new GitError('no commits selected', [], null, '');
  const resolved = await Promise.all(spec.shas.map((sha) => repo.resolveCommit(sha)));
  const parents = await readParents(repo, [...new Set(resolved)]);
  const ordered = await orderTopologically(repo, [...parents.keys()], parents);
  const firstParent = (sha: string) => parents.get(sha)?.[0] ?? null;
  const first = ordered[0] ?? '';
  const last = ordered.at(-1) ?? '';
  const baseSha = firstParent(first) ?? (await repo.emptyTree());
  const contiguous = ordered.every((sha, i) => i === 0 || firstParent(sha) === ordered[i - 1]);
  const label =
    ordered.length === 1
      ? short(first)
      : `${ordered.length} commits (${short(first)}..${short(last)})`;
  const common = { spec, label, baseSha, headSha: last, commits: ordered };

  if (contiguous) {
    const files = await diffTrees(repo, baseSha, last);
    return {
      ...common,
      mode: 'contiguous',
      changeSets: [{ id: 'all', label, baseRev: baseSha, headRev: last, files }],
      conflict: null,
    };
  }

  const emptyTree = await repo.emptyTree();
  const applied = await applyCommits(
    repo,
    await repo.treeOf(baseSha),
    ordered.map((sha) => ({ sha, mergeBase: firstParent(sha) ?? emptyTree })),
  );
  if (applied.ok) {
    const files = await diffTrees(repo, baseSha, applied.tree);
    return {
      ...common,
      mode: 'non-contiguous',
      changeSets: [{ id: 'all', label, baseRev: baseSha, headRev: applied.tree, files }],
      conflict: null,
    };
  }
  return {
    ...common,
    mode: 'per-commit',
    changeSets: await perCommitChangeSets(repo, ordered, (sha) => firstParent(sha) ?? emptyTree),
    conflict: applied.conflict,
  };
}

async function perCommitChangeSets(
  repo: GitRepository,
  shas: readonly string[],
  baseOf: (sha: string) => string,
): Promise<ChangeSet[]> {
  const infos = await readCommits(repo, shas);
  const changeSets: ChangeSet[] = [];
  for (const info of infos) {
    const baseRev = baseOf(info.sha);
    changeSets.push({
      id: info.sha,
      label: `${short(info.sha)} ${info.subject}`,
      baseRev,
      headRev: info.sha,
      files: await diffTrees(repo, baseRev, info.sha),
    });
  }
  return changeSets;
}

async function readParents(
  repo: GitRepository,
  shas: readonly string[],
): Promise<Map<string, string[]>> {
  const output = await repo.text(['rev-list', '--no-walk=unsorted', '--parents', ...shas]);
  const map = new Map<string, string[]>();
  for (const line of output.split('\n').filter(Boolean)) {
    const [sha = '', ...parents] = line.trim().split(' ');
    map.set(sha, parents);
  }
  return map;
}

/** Orders commits oldest-first by walking only the history spanned by the selection. */
async function orderTopologically(
  repo: GitRepository,
  shas: readonly string[],
  parents: ReadonlyMap<string, string[]>,
): Promise<string[]> {
  if (shas.length < 2) return [...shas];
  const base = await repo.mergeBaseOctopus(shas);
  const exclude = base ? ((await readParents(repo, [base])).get(base) ?? []) : [];
  const selected = new Set(shas);
  const walked = base
    ? await revList(repo, [...shas, '--not', ...exclude])
    : // Unrelated histories: fall back to commit date order.
      await revList(repo, ['--no-walk', ...shas]);
  const ordered = walked.filter((sha) => selected.has(sha));
  return ordered.length === shas.length ? ordered : [...parents.keys()];
}

async function revList(repo: GitRepository, args: readonly string[]): Promise<string[]> {
  const output = await repo.text(['rev-list', '--topo-order', '--reverse', ...args]);
  return output.split('\n').filter(Boolean);
}

function short(sha: string): string {
  return sha.slice(0, 8);
}

function displayRev(rev: string): string {
  return /^[0-9a-f]{40,64}$/.test(rev) ? short(rev) : rev;
}
