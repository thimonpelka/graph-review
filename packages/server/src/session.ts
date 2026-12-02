import { basename } from 'node:path';
import type {
  BlobResponse,
  ChangeSet,
  CommitInfo,
  CommitListResponse,
  Comparison,
  ComparisonInfo,
  ComparisonSpec,
  FileDiffResponse,
  FileEntry,
  FileListResponse,
  PullRequestInfo,
  ScopeInfo,
  SelectComparisonRequest,
  SessionInfo,
} from '@review-tool/core';
import { summarizeFileDiff } from '@review-tool/core';
import { FileClassifier, loadConfigAtRevision, type LoadedConfig } from '@review-tool/config';
import {
  listCommits,
  readCommits,
  resolveComparison,
  type CommitsSpec,
  type GitRepository,
  type RefsSpec,
} from '@review-tool/git';
import { resolvePullRequest } from './pull-request.js';

export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

export interface SessionOptions {
  version: string;
  /** Remote used to fetch PR refs that are missing locally. */
  remote: string;
  /** Larger blobs are returned without content. */
  maxBlobBytes: number;
}

interface Scope {
  info: ScopeInfo;
  comparison: Comparison;
  commits: CommitInfo[];
  config: LoadedConfig;
  classifier: FileClassifier;
}

type Listener = (session: SessionInfo) => void;

/** A review session: one repository plus the comparison being reviewed. */
export class ReviewSession {
  private scope!: Scope;
  private comparison!: Comparison;
  private fileList: Promise<FileListResponse> | null = null;
  private readonly listeners = new Set<Listener>();

  private constructor(
    readonly repo: GitRepository,
    private readonly options: SessionOptions,
  ) {}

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

  info(): SessionInfo {
    return {
      version: this.options.version,
      repo: { root: this.repo.root, name: basename(this.repo.root) },
      scope: this.scope.info,
      comparison: this.comparisonInfo(),
      config: { source: this.scope.config.source, error: this.scope.config.error },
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

  private async setScope(spec: ComparisonSpec): Promise<void> {
    const { pullRequest, resolvable } = await this.resolvePr(spec);
    const comparison = await resolveComparison(this.repo, resolvable);
    const commits =
      resolvable.kind === 'refs'
        ? await listCommits(this.repo, resolvable.base, comparison.headSha)
        : await readCommits(this.repo, comparison.commits);
    const config = await loadConfigAtRevision(this.repo, comparison.baseSha);
    const label = pullRequest ? `#${pullRequest.number} ${pullRequest.title}` : comparison.label;
    this.scope = {
      info: { spec, label, baseSha: comparison.baseSha, headSha: comparison.headSha, pullRequest },
      comparison: { ...comparison, spec, label },
      commits,
      config,
      classifier: new FileClassifier(config.config),
    };
    this.setComparison(this.scope.comparison);
  }

  private async resolvePr(
    spec: ComparisonSpec,
  ): Promise<{ pullRequest: PullRequestInfo | null; resolvable: RefsSpec | CommitsSpec }> {
    if (spec.kind !== 'pr') return { pullRequest: null, resolvable: spec };
    const resolved = await resolvePullRequest(this.repo, spec.number, this.options.remote);
    return { pullRequest: resolved.pr, resolvable: resolved.spec };
  }

  private setComparison(comparison: Comparison): void {
    this.comparison = comparison;
    this.fileList = null;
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
            return { ...summarizeFileDiff(file), category };
          }),
        ),
      })),
    );
    return { changeSets };
  }
}
