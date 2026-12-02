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
import type { FileDiff, FileDiffSummary } from '../model/diff.js';

export type FileCategory = 'source' | 'test' | 'generated';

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
}

export type ApiRoute = keyof ApiEndpoints;

export const EVENTS_PATH = '/api/events';

/** Messages pushed by the server on the WebSocket at {@link EVENTS_PATH}. */
export type ServerEvent =
  | { type: 'hello'; version: string }
  | { type: 'session-changed'; session: SessionInfo }
  | { type: 'error'; message: string };
