import { basename } from 'node:path';
import type {
  AddReplyRequest,
  AddThreadRequest,
  BlobResponse,
  ChangeSet,
  CommitInfo,
  CommentsStateResponse,
  CommitListResponse,
  Comparison,
  ComparisonInfo,
  ComparisonSpec,
  FileDiffResponse,
  FileEntry,
  FileListResponse,
  GraphProgress,
  GraphResponse,
  ImpactResponse,
  LastReviewResponse,
  PublishedResponse,
  PullRequestCommentRequest,
  PullRequestInfo,
  ResolveThreadRequest,
  ReviewStateResponse,
  ScopeInfo,
  SelectComparisonRequest,
  ServerEvent,
  SessionInfo,
  SetSymbolCheckedRequest,
  SetViewedRequest,
  SubmitReviewRequest,
  DeleteDraftQuery,
  DraftListResponse,
  PreferencesResponse,
  PutDraftRequest,
  PutPreferenceRequest,
} from '@graph-review/core';
import {
  decodeImpactIndex,
  reviewScopeKey,
  summarizeFileDiff,
  type ImpactIndex,
} from '@graph-review/core';
import {
  FileClassifier,
  loadComparisonConfig,
  loadConfigFile,
  type LoadedConfig,
} from '@graph-review/config';
import {
  listCommits,
  readCommits,
  resolveComparison,
  type CommitsSpec,
  type GitRepository,
  type RefsSpec,
} from '@graph-review/git';
import {
  pullRequestRef,
  type ReviewCommentsClient,
  type ViewedStateClient,
} from '@graph-review/github';
import { DraftTable, PreferenceTable, ReviewStateTable, type Store } from '@graph-review/store';
import { CommentsTracker } from './comments.js';
import { BadRequestError, NotFoundError } from './errors.js';
import type { GraphJob } from './graph.js';
import type { GraphService } from './graph-service.js';
import { impactResponse, type ImpactRequest } from './impact.js';
import { resolvePullRequest, type ResolvedPullRequest } from './pull-request.js';
import { ReviewTracker } from './review.js';
import { commitsSinceReview } from './since-review.js';

export interface SessionOptions {
  version: string;
  /** Remote used to fetch PR refs that are missing locally. */
  remote: string;
  /** Larger blobs are returned without content. */
  maxBlobBytes: number;
  /** Computes call graphs (in a worker thread when running from the built package). */
  graphs: GraphService;
  /** Local config file used instead of `.graph-review.yml` at the base revision. */
  configFile?: string;
  /** Holds local review state, drafts and UI preferences; opened with `REVIEW_SCHEMA` and `UI_STATE_SCHEMA`. */
  reviewStore: Store;
  /** Syncs viewed state with GitHub in PR mode; null keeps it local. */
  viewedClient: ViewedStateClient | null;
  /** Retry waits for failed GitHub writes (default: 1 s, 4 s, 15 s). */
  syncRetryDelaysMs?: readonly number[];
  /** Review threads and the pending review in PR mode; null disables comments. */
  commentsClient: ReviewCommentsClient | null;
  /** Tells the UI that GitHub writes are blocked (the clients enforce it). */
  readOnlyGitHub?: boolean;
  /** Background refetch of threads (default 60 s); null disables it. */
  commentsRefreshMs?: number | null;
  /** Looks up a PR and makes its commits available (default: via `gh`; replaced in tests). */
  resolvePullRequest?: (
    repo: GitRepository,
    number: number,
    remote: string,
  ) => Promise<ResolvedPullRequest>;
}

export type ReviewEvent = Extract<
  ServerEvent,
  | { type: 'review-changed' }
  | { type: 'review-sync-failed' }
  | { type: 'comments-changed' }
  | { type: 'draft-changed' }
  | { type: 'preference-changed' }
>;

interface Scope {
  info: ScopeInfo;
  /** Identifies the review in the state store (viewed marks, drafts). */
  key: string;
  drafts: DraftTable;
  comparison: Comparison;
  commits: CommitInfo[];
  /** `commits` are `listBase..headSha`. */
  listBase: string;
  config: LoadedConfig;
  classifier: FileClassifier;
  review: ReviewTracker;
  comments: CommentsTracker | null;
}

type Listener = (session: SessionInfo) => void;
type ProgressListener = (progress: GraphProgress) => void;
type ReviewListener = (event: ReviewEvent) => void;

const DEFAULT_RETRY_DELAYS_MS = [1000, 4000, 15_000];
const DEFAULT_COMMENTS_REFRESH_MS = 60_000;

/** A review session: one repository plus the comparison being reviewed. */
export class ReviewSession {
  private scope!: Scope;
  private comparison!: Comparison;
  private fileList: Promise<FileListResponse> | null = null;
  private graphs = new Map<string, Promise<GraphResponse>>();
  /** Decoded impact indexes by change set, loaded on the first impact request. */
  private impactIndexes = new Map<string, Promise<ImpactIndex>>();
  private graphAbort = new AbortController();
  private readonly listeners = new Set<Listener>();
  private readonly progressListeners = new Set<ProgressListener>();
  private readonly reviewListeners = new Set<ReviewListener>();
  private reviewVersion = 0;
  private commentsVersion = 0;
  private readonly preferenceTable: PreferenceTable;

  private constructor(
    readonly repo: GitRepository,
    private readonly options: SessionOptions,
  ) {
    this.preferenceTable = new PreferenceTable(options.reviewStore);
  }

  static async create(
    repo: GitRepository,
    spec: ComparisonSpec,
    options: SessionOptions,
  ): Promise<ReviewSession> {
    const session = new ReviewSession(repo, options);
    await session.setScope(spec);
    return session;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Graph indexing progress of the current comparison. */
  onGraphProgress(listener: ProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  /** Review state changes and failed GitHub writes. */
  onReviewEvent(listener: ReviewListener): () => void {
    this.reviewListeners.add(listener);
    return () => this.reviewListeners.delete(listener);
  }

  review(): ReviewStateResponse {
    return { version: ++this.reviewVersion, ...this.scope.review.state() };
  }

  setViewed(request: SetViewedRequest): ReviewStateResponse {
    this.scope.review.setViewed(request);
    return this.review();
  }

  setSymbolChecked(request: SetSymbolCheckedRequest): ReviewStateResponse {
    this.scope.review.setSymbolChecked(request);
    return this.review();
  }

  /** Refetches GitHub's viewed state in the background. */
  refreshReview(): ReviewStateResponse {
    this.scope.review.refresh();
    return this.review();
  }

  /** Settles pending GitHub traffic of the current scope. */
  async reviewIdle(): Promise<void> {
    await Promise.all([this.scope.review.idle(), this.scope.comments?.idle()]);
  }

  comments(): CommentsStateResponse {
    const tracker = this.scope.comments;
    const version = ++this.commentsVersion;
    if (tracker) return { version, unavailable: null, ...tracker.state() };
    return {
      version,
      unavailable: this.scope.info.pullRequest
        ? 'Comments are turned off for this session.'
        : 'Comments need a GitHub pull request: start graph-review with --pr <number>.',
      readOnly: !!this.options.readOnlyGitHub,
      status: null,
      error: null,
      fetchedAt: null,
      viewer: null,
      pullRequestAuthor: null,
      repository: null,
      headSha: null,
      remoteHeadSha: null,
      pendingReview: null,
      threads: [],
    };
  }

  /** Refetches review threads in the background. */
  refreshComments(): CommentsStateResponse {
    void this.scope.comments?.refresh();
    return this.comments();
  }

  async addThread(request: AddThreadRequest): Promise<CommentsStateResponse> {
    await this.commentsTracker().addThread(request);
    return this.comments();
  }

  async addReply(request: AddReplyRequest): Promise<CommentsStateResponse> {
    await this.commentsTracker().addReply(request);
    return this.comments();
  }

  async updateComment(commentId: string, body: string): Promise<CommentsStateResponse> {
    await this.commentsTracker().updateComment(commentId, body);
    return this.comments();
  }

  async deleteComment(commentId: string): Promise<CommentsStateResponse> {
    await this.commentsTracker().deleteComment(commentId);
    return this.comments();
  }

  async setThreadResolved(request: ResolveThreadRequest): Promise<CommentsStateResponse> {
    await this.commentsTracker().setResolved(request);
    return this.comments();
  }

  async submitReview(request: SubmitReviewRequest): Promise<PublishedResponse> {
    const url = await this.commentsTracker().submit(request);
    return { url, comments: this.comments() };
  }

  /** Posts a PR comment linking code outside the diff, at a commit GitHub knows. */
  async postPullRequestComment(request: PullRequestCommentRequest): Promise<PublishedResponse> {
    const tracker = this.commentsTracker();
    const { reference } = request;
    const changeSet = this.changeSet(reference.changeSet);
    const rev = reference.side === 'head' ? changeSet.headRev : changeSet.baseRev;
    // Combined commit selections end in a synthesized tree, which GitHub cannot link to.
    const sha = await this.repo.tryResolveCommit(rev);
    if (!sha || sha !== rev) {
      throw new BadRequestError(
        'this code has no commit on GitHub (combined commit selection); select a contiguous range or all commits',
      );
    }
    const url = await tracker.postWithPermalink(sha, reference.path, reference.lines, request.body);
    return { url, comments: this.comments() };
  }

  renderMarkdown(text: string): Promise<string> {
    return this.commentsTracker().renderMarkdown(text);
  }

  /** Comment drafts of the current review scope. */
  drafts(): DraftListResponse {
    return { scope: this.scope.key, drafts: this.scope.drafts.list() };
  }

  /** Stores a draft; other windows hear of it unless a later write of it was stored. */
  putDraft(request: PutDraftRequest): void {
    const { key, drafts } = this.scope;
    if (!drafts.put(request.draft)) return;
    this.emitReview({
      type: 'draft-changed',
      scope: key,
      key: request.draft.key,
      draft: request.draft,
      origin: request.origin,
    });
  }

  deleteDraft(query: DeleteDraftQuery): void {
    const { key, drafts } = this.scope;
    if (!drafts.delete(query.key)) return;
    this.emitReview({
      type: 'draft-changed',
      scope: key,
      key: query.key,
      draft: null,
      origin: query.origin,
    });
  }

  preferences(): PreferencesResponse {
    return { values: this.preferenceTable.all() };
  }

  setPreference(request: PutPreferenceRequest): void {
    this.preferenceTable.set(request.key, request.value);
    this.emitReview({ type: 'preference-changed', ...request });
  }

  private commentsTracker(): CommentsTracker {
    const tracker = this.scope.comments;
    if (!tracker) throw new BadRequestError(this.comments().unavailable ?? 'comments unavailable');
    return tracker;
  }

  info(): SessionInfo {
    return {
      version: this.options.version,
      repo: { root: this.repo.root, name: basename(this.repo.root) },
      scope: this.scope.info,
      comparison: this.comparisonInfo(),
      config: {
        source: this.scope.config.source,
        error: this.scope.config.error,
        fallback: this.scope.config.fallback,
        layers: this.scope.config.config.layers.map((layer) => ({
          name: layer.name,
          color: layer.color ?? null,
        })),
      },
    };
  }

  async select(request: SelectComparisonRequest): Promise<SessionInfo> {
    if (request.kind === 'spec') {
      await this.setScope(request.spec);
    } else if (request.kind === 'scope' || this.coversScope(request.shas)) {
      this.setComparison(this.scope.comparison);
    } else {
      this.setComparison(
        await resolveComparison(this.repo, { kind: 'commits', shas: request.shas }),
      );
    }
    return this.announce();
  }

  /**
   * Resolves the scope again, e.g. after new commits were pushed to the PR. A selected commit
   * subset is kept while all of its commits are still part of the scope. Unchanged blobs and
   * graphs come from the caches, and viewed marks are re-evaluated against the new diffs.
   */
  async reload(): Promise<SessionInfo> {
    const subset = this.comparison === this.scope.comparison ? null : this.comparison.commits;
    await this.setScope(this.scope.info.spec, subset);
    return this.announce();
  }

  /** The commits since the viewer's last submitted review of the PR (reads GitHub). */
  async lastReview(): Promise<LastReviewResponse> {
    const { pullRequest } = this.scope.info;
    const client = this.options.commentsClient;
    if (!pullRequest || !client) {
      throw new BadRequestError(
        pullRequest
          ? 'GitHub access is turned off for this session.'
          : '"Since my last review" needs a GitHub pull request: start graph-review with --pr <number>.',
      );
    }
    const { remote } = this.options;
    return commitsSinceReview({
      repo: this.repo,
      commits: this.scope.commits,
      base: this.scope.listBase,
      head: this.scope.info.headSha,
      review: await client.lastSubmittedReview(pullRequestRef(pullRequest)),
      ensureCommit: async (sha) => {
        if (await this.repo.hasCommit(sha)) return true;
        await this.repo.fetch(remote, [sha]).catch(() => undefined);
        return this.repo.hasCommit(sha);
      },
    });
  }

  private announce(): SessionInfo {
    const info = this.info();
    for (const listener of this.listeners) listener(info);
    return info;
  }

  commits(includeBaseMerges: boolean): CommitListResponse {
    const all = this.scope.commits;
    const commits = includeBaseMerges ? all : all.filter((c) => !c.bringsBase);
    return { commits, hiddenBaseMerges: all.length - commits.length };
  }

  files(): Promise<FileListResponse> {
    this.fileList ??= this.buildFileList(this.comparison);
    return this.fileList;
  }

  /** The call graph of a change set; computed once per comparison, in the background. */
  graph(changeSetId: string): Promise<GraphResponse> {
    const changeSet = this.changeSet(changeSetId);
    let graph = this.graphs.get(changeSet.id);
    if (!graph) {
      graph = this.computeGraph(changeSet, this.graphAbort.signal);
      this.graphs.set(changeSet.id, graph);
    }
    return graph;
  }

  /**
   * The impact view of one file or symbol. Waits for the change set's graph first, so it
   * answers (and fails) like `graph` while the graph is building; the index stored with the
   * graph is then loaded once per change set and kept.
   */
  async impact(request: ImpactRequest): Promise<ImpactResponse> {
    const changeSet = this.changeSet(request.changeSet);
    const defaults = this.scope.config.config.impact;
    await this.graph(changeSet.id);
    let index = this.impactIndexes.get(changeSet.id);
    if (!index) {
      const indexes = this.impactIndexes;
      const loading = this.loadImpactIndex(changeSet, this.graphAbort.signal);
      indexes.set(changeSet.id, loading);
      // A failed load is retried by the next request.
      loading.catch(() => {
        if (indexes.get(changeSet.id) === loading) indexes.delete(changeSet.id);
      });
      index = loading;
    }
    return impactResponse(await index, request, defaults);
  }

  /** Stops background work (the session is shutting down). */
  close(): void {
    this.graphAbort.abort();
    this.scope.comments?.dispose();
  }

  private async graphJob(changeSet: ChangeSet): Promise<GraphJob> {
    const config = this.scope.config.config;
    const list = await this.files();
    const categories = Object.fromEntries(
      list.changeSets
        .find((cs) => cs.id === changeSet.id)
        ?.files.map((f) => [f.path, f.category]) ?? [],
    );
    return { changeSet, config, categories };
  }

  private async loadImpactIndex(changeSet: ChangeSet, signal: AbortSignal): Promise<ImpactIndex> {
    const job = await this.graphJob(changeSet);
    // Built together with the graph, so this is a cache read unless the cache lost it.
    const wire = await this.options.graphs.impactIndex(job, { signal, onProgress: () => {} });
    return decodeImpactIndex(wire);
  }

  private async computeGraph(changeSet: ChangeSet, signal: AbortSignal): Promise<GraphResponse> {
    return this.options.graphs.build(await this.graphJob(changeSet), {
      signal,
      onProgress: (phase, done, total) => {
        if (signal.aborted) return;
        for (const listener of this.progressListeners) {
          listener({ changeSetId: changeSet.id, phase, done, total });
        }
      },
    });
  }

  async fileDiff(changeSetId: string, path: string): Promise<FileDiffResponse> {
    const changeSet = this.changeSet(changeSetId);
    const file = changeSet.files.find((f) => f.path === path);
    if (!file) throw new NotFoundError(`file ${path} is not part of change set ${changeSetId}`);
    const entry = (await this.files()).changeSets
      .find((cs) => cs.id === changeSetId)
      ?.files.find((f) => f.path === path);
    return { changeSetId, category: entry?.category ?? 'source', file };
  }

  async blob(rev: string, path: string): Promise<BlobResponse> {
    const blob = await this.repo.readBlob(rev, path);
    if (!blob) {
      return { rev, path, exists: false, binary: false, size: 0, content: null, truncated: false };
    }
    const truncated = blob.size > this.options.maxBlobBytes;
    return {
      rev,
      path,
      exists: true,
      binary: blob.binary,
      size: blob.size,
      content: blob.binary || truncated ? null : blob.content.toString('utf8'),
      truncated,
    };
  }

  /** Replaces the scope; `subset` selects those commits of it when they all still exist. */
  private async setScope(
    spec: ComparisonSpec,
    subset: readonly string[] | null = null,
  ): Promise<void> {
    const { pullRequest, resolvable } = await this.resolvePr(spec);
    const comparison = await resolveComparison(this.repo, resolvable);
    const commits =
      resolvable.kind === 'refs'
        ? await listCommits(this.repo, resolvable.base, comparison.headSha)
        : await readCommits(this.repo, comparison.commits);
    const config = this.options.configFile
      ? await loadConfigFile(this.options.configFile)
      : await loadComparisonConfig(this.repo, comparison.baseSha);
    const label = pullRequest ? `#${pullRequest.number} ${pullRequest.title}` : comparison.label;
    const key = await this.scopeKey(spec, comparison);
    const review = this.createReviewTracker(key, comparison, pullRequest);
    const comments = this.createCommentsTracker(comparison, pullRequest);
    this.scope?.comments?.dispose();
    this.scope = {
      info: { spec, label, baseSha: comparison.baseSha, headSha: comparison.headSha, pullRequest },
      key,
      drafts: new DraftTable(this.options.reviewStore, this.repo.root, key),
      comparison: { ...comparison, spec, label },
      commits,
      listBase: resolvable.kind === 'refs' ? resolvable.base : comparison.baseSha,
      config,
      classifier: new FileClassifier(config.config),
      review,
      comments,
    };
    const kept =
      subset &&
      !this.coversScope(subset) &&
      subset.every((sha) => commits.some((c) => c.sha === sha))
        ? await resolveComparison(this.repo, { kind: 'commits', shas: [...subset] })
        : this.scope.comparison;
    this.setComparison(kept);
    review.refresh();
    void comments?.refresh();
  }

  private createCommentsTracker(
    comparison: Comparison,
    pullRequest: PullRequestInfo | null,
  ): CommentsTracker | null {
    const client = this.options.commentsClient;
    if (!pullRequest || !client) return null;
    const tracker: CommentsTracker = new CommentsTracker({
      client,
      pr: pullRequestRef(pullRequest),
      scope: comparison,
      readOnly: !!this.options.readOnlyGitHub,
      refreshIntervalMs:
        this.options.commentsRefreshMs === undefined
          ? DEFAULT_COMMENTS_REFRESH_MS
          : this.options.commentsRefreshMs,
      // A replaced scope's tracker may still settle requests; only the current one reports.
      onChange: () => {
        if (this.scope.comments === tracker) {
          this.emitReview({ type: 'comments-changed', comments: this.comments() });
        }
      },
    });
    return tracker;
  }

  private async scopeKey(spec: ComparisonSpec, comparison: Comparison): Promise<string> {
    return reviewScopeKey(
      spec.kind === 'refs'
        ? { ...spec, base: await this.stableRef(spec.base), head: await this.stableRef(spec.head) }
        : spec.kind === 'commits'
          ? { kind: 'commits', shas: comparison.commits }
          : spec,
    );
  }

  private createReviewTracker(
    scopeKey: string,
    comparison: Comparison,
    pullRequest: PullRequestInfo | null,
  ): ReviewTracker {
    const { reviewStore, viewedClient } = this.options;
    const tracker: ReviewTracker = new ReviewTracker({
      table: new ReviewStateTable(reviewStore, this.repo.root, scopeKey),
      scope: comparison,
      github:
        pullRequest && viewedClient
          ? {
              client: viewedClient,
              pr: pullRequestRef(pullRequest),
              retryDelaysMs: this.options.syncRetryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS,
            }
          : null,
      // A replaced scope's tracker may still settle writes; only the current one reports.
      onChange: () => {
        if (this.scope.review === tracker)
          this.emitReview({ type: 'review-changed', review: this.review() });
      },
      onSyncFailed: (path, viewed, message) => {
        if (this.scope.review === tracker)
          this.emitReview({ type: 'review-sync-failed', path, viewed, message });
      },
    });
    return tracker;
  }

  /** `HEAD` names whatever is checked out; key the review by the branch instead. */
  private async stableRef(ref: string): Promise<string> {
    if (ref !== 'HEAD') return ref;
    const branch = await this.repo
      .text(['symbolic-ref', '--quiet', '--short', 'HEAD'])
      .catch(() => '');
    return branch.trim() || (await this.repo.resolveCommit('HEAD'));
  }

  private emitReview(event: ReviewEvent): void {
    for (const listener of this.reviewListeners) listener(event);
  }

  private async resolvePr(
    spec: ComparisonSpec,
  ): Promise<{ pullRequest: PullRequestInfo | null; resolvable: RefsSpec | CommitsSpec }> {
    if (spec.kind !== 'pr') return { pullRequest: null, resolvable: spec };
    const resolve = this.options.resolvePullRequest ?? resolvePullRequest;
    const resolved = await resolve(this.repo, spec.number, this.options.remote);
    return { pullRequest: resolved.pr, resolvable: resolved.spec };
  }

  private setComparison(comparison: Comparison): void {
    this.comparison = comparison;
    this.scope.review.setComparison(comparison, comparison === this.scope.comparison);
    this.fileList = null;
    this.graphAbort.abort();
    this.graphAbort = new AbortController();
    this.graphs = new Map();
    this.impactIndexes = new Map();
    // Indexing can take seconds on a cold cache, so start before the UI asks.
    for (const changeSet of comparison.changeSets) {
      this.graph(changeSet.id).catch(() => undefined);
    }
  }

  private coversScope(shas: readonly string[]): boolean {
    const scopeShas = new Set(this.scope.comparison.commits);
    const selected = new Set(shas);
    return selected.size === scopeShas.size && [...selected].every((sha) => scopeShas.has(sha));
  }

  private comparisonInfo(): ComparisonInfo {
    const c = this.comparison;
    return {
      mode: c.mode,
      label: c.label,
      baseSha: c.baseSha,
      headSha: c.headSha,
      commits: c.commits,
      isFullScope: c === this.scope.comparison,
      conflict: c.conflict,
      changeSets: c.changeSets.map((cs) => ({
        id: cs.id,
        label: cs.label,
        baseRev: cs.baseRev,
        headRev: cs.headRev,
        fileCount: cs.files.length,
        additions: cs.files.reduce((sum, f) => sum + f.additions, 0),
        deletions: cs.files.reduce((sum, f) => sum + f.deletions, 0),
      })),
    };
  }

  private changeSet(id: string): ChangeSet {
    const changeSet = this.comparison.changeSets.find((cs) => cs.id === id);
    if (!changeSet) throw new NotFoundError(`unknown change set ${id}`);
    return changeSet;
  }

  private async buildFileList(comparison: Comparison): Promise<FileListResponse> {
    const { classifier } = this.scope;
    const changeSets = await Promise.all(
      comparison.changeSets.map(async (cs) => ({
        id: cs.id,
        label: cs.label,
        baseRev: cs.baseRev,
        headRev: cs.headRev,
        files: await Promise.all(
          cs.files.map(async (file): Promise<FileEntry> => {
            let category = classifier.categorize(file.path);
            if (category === 'source' && file.newPath && !file.binary && !file.submodule) {
              const header = await this.repo.readText(cs.headRev, file.newPath);
              category = classifier.categorize(file.path, header ?? undefined);
            }
            const layer = classifier.layerOf(file.path);
            return { ...summarizeFileDiff(file), category, ...(layer ? { layer } : {}) };
          }),
        ),
      })),
    );
    return { changeSets };
  }
}
