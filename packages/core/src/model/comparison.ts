import type { FileDiff } from './diff.js';

/** What the user asked to compare. */
export type ComparisonSpec =
  | { kind: 'pr'; number: number }
  /** `three-dot` diffs merge-base(base, head)..head (GitHub semantics); `two-dot` diffs base..head. */
  | { kind: 'refs'; base: string; head: string; mode: 'three-dot' | 'two-dot' }
  /** Explicit commit selection; contiguity is detected when resolving. */
  | { kind: 'commits'; shas: string[] };

/** How a comparison was actually computed. */
export type ComparisonMode =
  | 'three-dot'
  | 'two-dot'
  | 'contiguous'
  | 'non-contiguous'
  /** Non-contiguous selection that conflicted: one change set per commit. */
  | 'per-commit';

/** A single diff between two tree-ish revisions. */
export interface ChangeSet {
  id: string;
  label: string;
  /** Tree-ish (commit sha or tree oid) of the old side. */
  baseRev: string;
  /** Tree-ish of the new side; a synthesized tree oid for non-contiguous selections. */
  headRev: string;
  files: FileDiff[];
}

export interface ConflictInfo {
  /** Commit whose application conflicted. */
  commit: string;
  paths: string[];
  message: string;
}

export interface Comparison {
  spec: ComparisonSpec;
  mode: ComparisonMode;
  label: string;
  /** Commit sha of the old endpoint (merge-base, base ref, or parent of the first selected commit). */
  baseSha: string;
  /** Commit sha of the new endpoint (head ref or last selected commit). */
  headSha: string;
  /** Commits included in the comparison, oldest first. */
  commits: string[];
  /** Exactly one entry unless `mode` is `per-commit`. */
  changeSets: ChangeSet[];
  conflict: ConflictInfo | null;
}

export interface PullRequestInfo {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
  baseSha: string;
  headSha: string;
}
