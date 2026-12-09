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
import type { WireGraph } from './graph-wire.js';
import type { ImpactQuery, ImpactResponse } from './impact.js';
import type { FileReviewStatus } from '../review/index.js';
import type { LineAnchor, RepositoryRef, ReviewThread, ReviewVerdict } from '../comments/index.js';

export type { FileCategory, FileReviewStatus };
export {
  decodeGraph,
  encodeGraph,
  type GraphEdge,
  type GraphSymbol,
  type ReviewGraph,
  type WireGraph,
  type WireRef,
  type WireSymbol,
} from './graph-wire.js';
export type {
  ImpactDirection,
  ImpactMeta,
  ImpactNodeInfo,
  ImpactQuery,
  ImpactResponse,
} from './impact.js';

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

/** A configured layer; the UI colors it from a palette by position unless `color` is set. */
export interface LayerInfo {
  name: string;
  /** CSS color from the config; null uses the palette. */
  color: string | null;
}

export interface ConfigInfo {
  /** Where the config came from: a `<rev>:<path>` description, or null for built-in defaults. */
  source: string | null;
  error: string | null;
  /** The base revision has no config, so the uncommitted working-tree file (`source`) is used. */
  fallback: boolean;
  /** The `layers` entries in config (column) order. */
  layers: LayerInfo[];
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

/** How the commits since the last review were found. */
export type SinceReviewBasis =
  /** The reviewed commit is still on the branch: every commit after it. */
  | 'ancestry'
  /** The branch was rewritten: commits whose changes the reviewed version lacks (patch id). */
  | 'patch-id'
  /** The branch was rewritten and the reviewed commit is unavailable: commits made later. */
  | 'date';

/** The viewer's last submitted review of the PR and the scope commits added since. */
export interface LastReviewResponse {
  /** Null when the viewer has not submitted a review of the PR. */
  review: { commitSha: string; submittedAt: string } | null;
  /** Scope commits to review, oldest first; empty when there is nothing new or no review. */
  commits: string[];
  basis: SinceReviewBasis | null;
  /** Explains the selection to the user, including any fallback. */
  message: string;
}

export interface FileEntry extends FileDiffSummary {
  category: FileCategory;
  /** Name of the first matching `layers` entry; absent when none matches. */
  layer?: string;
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
  /** Time spent computing the graph; for a cached graph, the original computation. */
  durationMs: number;
  /** The graph was read from the graph cache instead of being computed. */
  cached: boolean;
}

export interface GraphResponse {
  changeSetId: string;
  baseRev: string;
  headRev: string;
  /** Compact form; {@link decodeGraph} turns it into a {@link ReviewGraph}. */
  graph: WireGraph;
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

export interface PendingReviewInfo {
  id: string;
  /** Commit GitHub anchors the review's comments to. */
  commitSha: string;
}

export interface CommentsStateResponse {
  /** Increases with every state the server hands out; clients drop older ones. */
  version: number;
  /** Why comments are not available (not a PR); null when they are. */
  unavailable: string | null;
  /** GitHub writes are blocked (`--read-only-github`). */
  readOnly: boolean;
  status: ReviewSyncStatus | null;
  error: string | null;
  /** ISO-8601 time of the last successful fetch. */
  fetchedAt: string | null;
  viewer: string | null;
  pullRequestAuthor: string | null;
  repository: RepositoryRef | null;
  /** Commit new comments are anchored to: the PR head this session reviews. */
  headSha: string | null;
  /** GitHub's current PR head; differs from `headSha` after a push. */
  remoteHeadSha: string | null;
  /** The viewer's unsubmitted review that collects new comments, once one exists. */
  pendingReview: PendingReviewInfo | null;
  threads: ReviewThread[];
}

export interface AddThreadRequest {
  path: string;
  body: string;
  /** Line or range in the PR diff; null comments on the whole file. */
  anchor: LineAnchor | null;
}

export interface AddReplyRequest {
  threadId: string;
  body: string;
}

export interface UpdateCommentRequest {
  commentId: string;
  body: string;
}

export interface DeleteCommentRequest {
  commentId: string;
}

export interface ResolveThreadRequest {
  threadId: string;
  resolved: boolean;
}

export interface SubmitReviewRequest {
  verdict: ReviewVerdict;
  body: string;
}

/** Code outside the PR diff that a top-level PR comment links to. */
export interface CodeReference {
  changeSet: string;
  path: string;
  /** `base` links the old side of the change set, `head` the new side. */
  side: 'base' | 'head';
  /** Omitted to link the whole file. */
  lines?: { start: number; end: number };
}

export interface PullRequestCommentRequest {
  body: string;
  reference: CodeReference;
}

/** Result of a write that is visible to others at once. */
export interface PublishedResponse {
  url: string | null;
  comments: CommentsStateResponse;
}

export interface MarkdownPreviewRequest {
  text: string;
}

export interface MarkdownPreviewResponse {
  html: string;
}

/** What a comment being typed will become once it is sent. */
export type DraftTarget =
  /** A new thread in the pending review: a line, a range, or the whole file (null anchor). */
  | { kind: 'thread'; path: string; anchor: LineAnchor | null }
  | { kind: 'reply'; path: string; threadId: string }
  | { kind: 'edit'; path: string; commentId: string }
  /** A top-level PR comment linking code outside the diff; posted at once. */
  | { kind: 'permalink'; reference: CodeReference }
  /** The summary of the review in the finish panel. */
  | { kind: 'summary' };

/** A comment being typed, kept on the server per repository and review scope until sent. */
export interface CommentDraft {
  /** Derived from the target; one draft per target. */
  key: string;
  target: DraftTarget;
  body: string;
  /** Milliseconds since the epoch; the later of two writes of a draft wins. */
  updatedAt: number;
}

export interface DraftListResponse {
  /** The review scope the drafts belong to (changes when another scope is selected). */
  scope: string;
  drafts: CommentDraft[];
}

export interface PutDraftRequest {
  draft: CommentDraft;
  /** Id of the writing window; the change event carries it so the writer can skip its echo. */
  origin: string;
}

export interface DeleteDraftQuery {
  key: string;
  origin: string;
}

/** UI preferences (theme, diff mode, ...): global per user; values are any JSON. */
export interface PreferencesResponse {
  values: Record<string, unknown>;
}

export interface PutPreferenceRequest {
  key: string;
  value: unknown;
  origin: string;
}

/** Answer of writes whose effect the writer already knows. */
export interface OkResponse {
  ok: true;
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
  /**
   * Resolves the scope again (fetching a PR's new head), keeps a commit subset when its commits
   * still exist, and recomputes files, graph and review state.
   */
  'POST /api/reload': { query: undefined; body: undefined; response: SessionInfo };
  /** PR mode: the commits since the viewer's last submitted review (reads GitHub). */
  'GET /api/last-review': { query: undefined; body: undefined; response: LastReviewResponse };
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
  'GET /api/comments': { query: undefined; body: undefined; response: CommentsStateResponse };
  /** Refetches threads in the background; responds immediately. */
  'POST /api/comments/refresh': {
    query: undefined;
    body: undefined;
    response: CommentsStateResponse;
  };
  /** Adds a thread to the pending review (created on first use). */
  'POST /api/comments/threads': {
    query: undefined;
    body: AddThreadRequest;
    response: CommentsStateResponse;
  };
  /** Adds a reply to the pending review. */
  'POST /api/comments/replies': {
    query: undefined;
    body: AddReplyRequest;
    response: CommentsStateResponse;
  };
  'POST /api/comments/update': {
    query: undefined;
    body: UpdateCommentRequest;
    response: CommentsStateResponse;
  };
  'POST /api/comments/delete': {
    query: undefined;
    body: DeleteCommentRequest;
    response: CommentsStateResponse;
  };
  'POST /api/comments/resolve': {
    query: undefined;
    body: ResolveThreadRequest;
    response: CommentsStateResponse;
  };
  /** Submits the pending review, or files a review without inline comments. */
  'POST /api/comments/submit': {
    query: undefined;
    body: SubmitReviewRequest;
    response: PublishedResponse;
  };
  /** Posts a top-level PR comment with a permalink at once (not a draft). */
  'POST /api/comments/pr-comment': {
    query: undefined;
    body: PullRequestCommentRequest;
    response: PublishedResponse;
  };
  /** Renders Markdown the way GitHub will. */
  'POST /api/comments/preview': {
    query: undefined;
    body: MarkdownPreviewRequest;
    response: MarkdownPreviewResponse;
  };
  /** Comment drafts of the session's review scope. */
  'GET /api/drafts': { query: undefined; body: undefined; response: DraftListResponse };
  /** Stores a draft of the session's scope unless a later write of it is stored already. */
  'PUT /api/drafts': { query: undefined; body: PutDraftRequest; response: OkResponse };
  'DELETE /api/drafts': { query: DeleteDraftQuery; body: undefined; response: OkResponse };
  'GET /api/preferences': { query: undefined; body: undefined; response: PreferencesResponse };
  'PUT /api/preferences': { query: undefined; body: PutPreferenceRequest; response: OkResponse };
  /**
   * The impact view of a file (or one symbol of it): its callers and callees across the head
   * revision. Waits for the change set's graph like `GET /api/graph`. 400 for invalid depths
   * (integers ≥ 1; absent = config defaults), 404 for an unknown change set, path or symbol.
   */
  'GET /api/impact': { query: ImpactQuery; body: undefined; response: ImpactResponse };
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
  | { type: 'comments-changed'; comments: CommentsStateResponse }
  /** A draft of `scope` was written (`draft`) or removed (null) by window `origin`. */
  | {
      type: 'draft-changed';
      scope: string;
      key: string;
      draft: CommentDraft | null;
      origin: string;
    }
  /** A UI preference was set by window `origin`. */
  | { type: 'preference-changed'; key: string; value: unknown; origin: string }
  | { type: 'error'; message: string };
