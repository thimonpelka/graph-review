/**
 * HTTP + WebSocket contract between `server` and `web`. Everything here is plain JSON data.
 */
import type { CommitInfo } from '../model/commit.js';
import type {
  ComparisonMode,
  ComparisonSpec,
  ConflictInfo,
  PullRequestInfo,
} from '../model/comparison.js';
import type { FileCategory, FileDiff, FileDiffSummary } from '../model/diff.js';
import type { Graph } from '../model/graph.js';
import type { FileReviewStatus } from '../review/index.js';

export type { FileCategory, FileReviewStatus };

export interface RepoInfo {
  /** Absolute path of the working tree root. */
  root: string;
  name: string;
}

/** The comparison that defines the commit list (e.g. the whole PR). */
export interface ScopeInfo {
  spec: ComparisonSpec;
  label: string;
  baseSha: string;
  headSha: string;
  pullRequest: PullRequestInfo | null;
}

export interface ChangeSetInfo {
  id: string;
  label: string;
  baseRev: string;
  headRev: string;
  fileCount: number;
  additions: number;
  deletions: number;
}

/** The comparison currently shown (the whole scope or a commit subset of it). */
export interface ComparisonInfo {
  mode: ComparisonMode;
  label: string;
  baseSha: string;
  headSha: string;
  commits: string[];
  /** True when the comparison equals the scope (no commit subset selected). */
  isFullScope: boolean;
  changeSets: ChangeSetInfo[];
  conflict: ConflictInfo | null;
}

export interface ConfigInfo {
  /** Where the config came from: a `<rev>:<path>` description, or null for built-in defaults. */
  source: string | null;
  error: string | null;
}

export interface SessionInfo {
  version: string;
  repo: RepoInfo;
  scope: ScopeInfo;
  comparison: ComparisonInfo;
  config: ConfigInfo;
}

export interface CommitListQuery {
  /** Include merge commits that bring the base branch in (hidden by default). */
  includeBaseMerges?: 'true' | 'false';
}

export interface CommitListResponse {
  commits: CommitInfo[];
  /** Number of commits omitted because they merge the base branch in. */
  hiddenBaseMerges: number;
}

export type SelectComparisonRequest =
  /** Reset to the full scope. */
  | { kind: 'scope' }
  /** Subset of scope commits (any order; contiguity is detected server-side). */
  | { kind: 'commits'; shas: string[] }
  /** Replace the scope with a new comparison. */
  | { kind: 'spec'; spec: ComparisonSpec };

export interface FileEntry extends FileDiffSummary {
  category: FileCategory;
}

export interface ChangeSetFiles {
  id: string;
  label: string;
  baseRev: string;
  headRev: string;
  files: FileEntry[];
}

export interface FileListResponse {
  changeSets: ChangeSetFiles[];
}

export interface FileDiffQuery {
  changeSet: string;
  path: string;
}

export interface FileDiffResponse {
  changeSetId: string;
  category: FileCategory;
  file: FileDiff;
}

export interface BlobQuery {
  /** Any tree-ish: commit sha, ref, or tree oid. */
  rev: string;
  path: string;
}

export interface BlobResponse {
  rev: string;
  path: string;
  exists: boolean;
  binary: boolean;
  size: number;
  /** Null when missing, binary, or larger than the server's limit. */
  content: string | null;
  truncated: boolean;
}

export interface GraphQuery {
  changeSet: string;
}

export type GraphPhase = 'listing' | 'parsing' | 'resolving' | 'building';

export interface GraphProgress {
  changeSetId: string;
  phase: GraphPhase;
  done: number;
  total: number;
}

export interface GraphStats {
  /** Source files indexed at the head revision (plus changed files at the base revision). */
  indexedFiles: number;
  /** Files parsed in this run; the rest came from the analysis cache. */
  parsedFiles: number;
  symbols: number;
  /** Resolved edges in the whole index, before pruning to the graph. */
  resolvedEdges: number;
  durationMs: number;
}

export interface GraphResponse {
  changeSetId: string;
  baseRev: string;
  headRev: string;
  graph: Graph;
  stats: GraphStats;
  /** Non-fatal problems, e.g. files skipped because they are too large. */
  warnings: string[];
}

export interface FileReview {
  status: FileReviewStatus;
  /** When the tick that applies was made; null when unknown (viewed on GitHub). */
  viewedAt: string | null;
  /** Per-symbol ticks (an aid; only the file tick counts), cleared when the diff changes. */
  checkedSymbols: string[];
  /** A GitHub write for this file is queued or in flight. */
  syncing: boolean;
}

export interface ChangeSetReview {
  id: string;
  /** Keyed by file path; every file of the change set has an entry. */
  files: Record<string, FileReview>;
}

export type ReviewSyncStatus = 'loading' | 'ok' | 'error';

export interface ReviewSyncInfo {
  /** `github`: viewed state is synced with the PR; `local`: stored on this machine only. */
  mode: 'github' | 'local';
  /** GitHub fetch state; null in local mode. */
  status: ReviewSyncStatus | null;
  error: string | null;
  /** ISO-8601 time of the last successful fetch. */
  fetchedAt: string | null;
  /** Queued or in-flight GitHub writes. */
  pending: number;
}

export interface ReviewStateResponse {
  /** Increases with every state the server hands out; clients drop older ones. */
  version: number;
  changeSets: ChangeSetReview[];
  sync: ReviewSyncInfo;
}

export interface SetViewedRequest {
  changeSet: string;
  paths: string[];
  viewed: boolean;
}

export interface SetSymbolCheckedRequest {
  changeSet: string;
  path: string;
  symbolId: string;
  checked: boolean;
}

export interface ApiError {
  error: string;
  message: string;
}

/** Typed endpoint map; keys are `METHOD path`. */
export interface ApiEndpoints {
  'GET /api/session': { query: undefined; body: undefined; response: SessionInfo };
  'GET /api/commits': { query: CommitListQuery; body: undefined; response: CommitListResponse };
  'POST /api/comparison': {
    query: undefined;
    body: SelectComparisonRequest;
    response: SessionInfo;
  };
  'GET /api/files': { query: undefined; body: undefined; response: FileListResponse };
  'GET /api/files/diff': { query: FileDiffQuery; body: undefined; response: FileDiffResponse };
  'GET /api/blob': { query: BlobQuery; body: undefined; response: BlobResponse };
  'GET /api/graph': { query: GraphQuery; body: undefined; response: GraphResponse };
  'GET /api/review': { query: undefined; body: undefined; response: ReviewStateResponse };
  'POST /api/review/viewed': {
    query: undefined;
    body: SetViewedRequest;
    response: ReviewStateResponse;
  };
  'POST /api/review/symbols': {
    query: undefined;
    body: SetSymbolCheckedRequest;
    response: ReviewStateResponse;
  };
  /** Refetches GitHub's viewed state in the background; responds immediately. */
  'POST /api/review/refresh': { query: undefined; body: undefined; response: ReviewStateResponse };
}

export type ApiRoute = keyof ApiEndpoints;

export const EVENTS_PATH = '/api/events';

/** Messages pushed by the server on the WebSocket at {@link EVENTS_PATH}. */
export type ServerEvent =
  | { type: 'hello'; version: string }
  | { type: 'session-changed'; session: SessionInfo }
  | { type: 'graph-progress'; progress: GraphProgress }
  | { type: 'review-changed'; review: ReviewStateResponse }
  /** A GitHub write failed for good; the file's state was rolled back. */
  | { type: 'review-sync-failed'; path: string; viewed: boolean; message: string }
  | { type: 'error'; message: string };
