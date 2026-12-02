import { join } from 'node:path';
import { createAnalysisHost, createDefaultAnalyzers, ProjectIndexer } from '@review-tool/analyzers';
import type { ComparisonSpec } from '@review-tool/core';
import { GitRepository } from '@review-tool/git';
import {
  GitHubReviewCommentsClient,
  GitHubViewedStateClient,
  ReadOnlyReviewCommentsClient,
} from '@review-tool/github';
import { REVIEW_SCHEMA, reviewToolHome, Store } from '@review-tool/store';
import { createApp } from './app.js';
import { ReviewSession } from './session.js';

export interface StartOptions {
  repoPath: string;
  spec: ComparisonSpec;
  version: string;
  /** 0 picks a free port. */
  port?: number;
  webRoot?: string;
  remote?: string;
  logger?: boolean;
  /** Local config file instead of `.review-tool.yml` from the base revision. */
  configFile?: string;
  /** Sync viewed state with GitHub in PR mode (default true); false keeps it local. */
  githubSync?: boolean;
  /** Read from GitHub but never write: viewed state stays local, comment writes are rejected. */
  readOnlyGitHub?: boolean;
}

export interface RunningServer {
  url: string;
  session: ReviewSession;
  close(): Promise<void>;
}

/** Analysis cache entries unused for this long are dropped on startup. */
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Opens the repository, resolves the comparison and listens on 127.0.0.1. */
export async function startServer(options: StartOptions): Promise<RunningServer> {
  const repo = await GitRepository.open(options.repoPath);
  const store = Store.open(join(reviewToolHome(), 'cache', 'analysis.sqlite'));
  store.pruneCache(CACHE_MAX_AGE_MS);
  // Review state is user data, so it lives outside the disposable cache directory.
  const reviewStore = Store.open(join(reviewToolHome(), 'state.sqlite'), [REVIEW_SCHEMA]);
  const host = createAnalysisHost();
  const indexer = new ProjectIndexer(createDefaultAnalyzers(host), store.cache('analysis'));
  const dispose = async () => {
    await indexer.dispose();
    await host.dispose();
    store.close();
    reviewStore.close();
    await repo.dispose();
  };
  const readOnly = options.readOnlyGitHub === true;
  const comments = new GitHubReviewCommentsClient();
  try {
    const session = await ReviewSession.create(repo, options.spec, {
      version: options.version,
      remote: options.remote ?? 'origin',
      maxBlobBytes: 8 * 1024 * 1024,
      indexer,
      reviewStore,
      viewedClient: options.githubSync === false || readOnly ? null : new GitHubViewedStateClient(),
      commentsClient: readOnly ? new ReadOnlyReviewCommentsClient(comments) : comments,
      readOnlyGitHub: readOnly,
      ...(options.configFile ? { configFile: options.configFile } : {}),
    });
    const app = await createApp({
      session,
      ...(options.webRoot ? { webRoot: options.webRoot } : {}),
      logger: options.logger ?? false,
    });
    await app.listen({ host: '127.0.0.1', port: options.port ?? 0 });
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : options.port;
    return {
      url: `http://127.0.0.1:${port}/`,
      session,
      async close() {
        await app.close();
        // Let queued GitHub writes finish so a tick made just before quitting is not lost.
        await Promise.race([session.reviewIdle(), new Promise((r) => setTimeout(r, 5000))]);
        await dispose();
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
