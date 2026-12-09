import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker, type MessagePort } from 'node:worker_threads';
import {
  createAnalysisHost,
  createDefaultAnalyzers,
  ProjectIndexer,
} from '@graph-review/analyzers';
import type { GraphPhase, GraphResponse, WireImpactIndex } from '@graph-review/core';
import { GitRepository } from '@graph-review/git';
import { Store, type CacheTable } from '@graph-review/store';
import { GraphBuilder, type GraphBuild, type GraphJob, type GraphRunOptions } from './graph.js';

/** Computes call graphs; implementations run on the calling thread or in a worker thread. */
export interface GraphService {
  build(job: GraphJob, options: GraphRunOptions): Promise<GraphResponse>;
  /**
   * The repo-wide impact index of a job's head revision, stored by its graph build: read from
   * the graph cache, or rebuilt (with the graph) when the cache does not have it.
   */
  impactIndex(job: GraphJob, options: GraphRunOptions): Promise<WireImpactIndex>;
  dispose(): Promise<void>;
}

export interface GraphServiceOptions {
  repoRoot: string;
  /** SQLite file for the analysis and graph caches; null disables caching. */
  cachePath: string | null;
  /** Parser threads (see `createAnalysisHost`); 0 parses on the graph thread. */
  analysisThreads?: number;
}

/** Bump whenever graph building or the wire form changes, so cached graphs are recomputed. */
const GRAPH_FORMAT = 2;
/** Suffix of the cache key of a graph's impact index (`<graph key>:impact`). */
const IMPACT_SUFFIX = ':impact';
/** Cache entries unused for this long are dropped when the service opens. */
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Builds graphs on the calling thread; identical inputs are answered from the graph cache. */
export class LocalGraphService implements GraphService {
  private readonly builder: GraphBuilder;

  constructor(
    repo: GitRepository,
    private readonly indexer: ProjectIndexer,
    private readonly cache: CacheTable | null,
    private readonly release: () => Promise<void> = () => Promise.resolve(),
  ) {
    this.builder = new GraphBuilder(repo, indexer);
  }

  /** Opens the repository, caches and analyzers the service owns. */
  static async open(options: GraphServiceOptions): Promise<LocalGraphService> {
    const repo = await GitRepository.open(options.repoRoot);
    const store = options.cachePath ? Store.open(options.cachePath) : null;
    store?.pruneCache(CACHE_MAX_AGE_MS);
    const host = createAnalysisHost(
      options.analysisThreads === undefined ? {} : { threads: options.analysisThreads },
    );
    const indexer = new ProjectIndexer(
      createDefaultAnalyzers(host),
      store?.cache('analysis') ?? null,
    );
    return new LocalGraphService(repo, indexer, store?.cache('graph') ?? null, async () => {
      await indexer.dispose();
      await host.dispose();
      store?.close();
      await repo.dispose();
    });
  }

  async build(job: GraphJob, options: GraphRunOptions): Promise<GraphResponse> {
    const key = this.cache ? this.cacheKey(job) : null;
    const hit = key ? this.cache?.get<GraphResponse>(key) : undefined;
    if (hit) {
      return { ...hit, changeSetId: job.changeSet.id, stats: { ...hit.stats, cached: true } };
    }
    return (await this.compute(job, key, options)).response;
  }

  async impactIndex(job: GraphJob, options: GraphRunOptions): Promise<WireImpactIndex> {
    const key = this.cache ? this.cacheKey(job) : null;
    const hit = key ? this.cache?.get<WireImpactIndex>(key + IMPACT_SUFFIX) : undefined;
    if (hit) return hit;
    return (await this.compute(job, key, options)).impact;
  }

  private async compute(
    job: GraphJob,
    key: string | null,
    options: GraphRunOptions,
  ): Promise<GraphBuild> {
    const built = await this.builder.build(job, options);
    if (key) {
      this.cache?.setMany([
        [key, built.response],
        [key + IMPACT_SUFFIX, built.impact],
      ]);
    }
    return built;
  }

  dispose(): Promise<void> {
    return this.release();
  }

  /**
   * The graph is a function of both revisions, the config, the categories and the analyzers.
   * The `impact` block only sets defaults of the impact traversal, which runs per request.
   */
  private cacheKey(job: GraphJob): string {
    const { changeSet, categories } = job;
    const config = { ...job.config, impact: undefined };
    return createHash('sha256')
      .update(
        JSON.stringify([
          GRAPH_FORMAT,
          this.indexer.fingerprint,
          changeSet.baseRev,
          changeSet.headRev,
          config,
          categories,
        ]),
      )
      .digest('hex');
  }
}

/** What a job request asks for: the graph, or the impact index stored with it. */
type JobType = 'build' | 'impact';

type ToWorker =
  | { type: JobType; id: number; job: GraphJob }
  | { type: 'cancel'; id: number }
  | { type: 'dispose' };

type FromWorker =
  | { type: 'progress'; id: number; phase: GraphPhase; done: number; total: number }
  | { type: 'done'; id: number; result: GraphResponse | WireImpactIndex }
  | { type: 'failed'; id: number; message: string; aborted: boolean };

/** An idle graph worker exits after this long, returning its memory. */
const WORKER_IDLE_MS = 15_000;

/** Parsing reports every file; the UI needs a few updates per second at most. */
const PROGRESS_INTERVAL_MS = 100;

/** Worker side: runs build requests arriving on `port` with `service`. */
export function serveGraphJobs(port: MessagePort, service: GraphService): void {
  const running = new Map<number, AbortController>();
  const post = (message: FromWorker) => port.postMessage(message);
  port.on('message', (message: ToWorker) => {
    if (message.type === 'cancel') {
      running.get(message.id)?.abort();
      return;
    }
    if (message.type === 'dispose') {
      for (const controller of running.values()) controller.abort();
      void service.dispose().finally(() => port.close());
      return;
    }
    const { id, job, type } = message;
    const controller = new AbortController();
    running.set(id, controller);
    let lastPhase: GraphPhase | null = null;
    let lastPost = 0;
    const onProgress = (phase: GraphPhase, done: number, total: number) => {
      const now = Date.now();
      if (phase === lastPhase && done < total && now - lastPost < PROGRESS_INTERVAL_MS) return;
      lastPhase = phase;
      lastPost = now;
      post({ type: 'progress', id, phase, done, total });
    };
    const options = { signal: controller.signal, onProgress };
    (type === 'impact' ? service.impactIndex(job, options) : service.build(job, options))
      .then(
        (result) => post({ type: 'done', id, result }),
        (error: unknown) =>
          post({
            type: 'failed',
            id,
            message: (error as Error).message,
            aborted: controller.signal.aborted,
          }),
      )
      .finally(() => running.delete(id));
  });
}

interface PendingBuild {
  options: GraphRunOptions;
  resolve(result: GraphResponse | WireImpactIndex): void;
  reject(error: unknown): void;
}

/**
 * Builds graphs in a worker thread: indexing and resolution take seconds of CPU and hundreds
 * of megabytes on large repositories, none of which should stall or bloat the server thread.
 * An idle worker exits, returning that memory; the next build starts a new one.
 */
class WorkerGraphService implements GraphService {
  private worker: Worker | null;
  private nextId = 0;
  private readonly pending = new Map<number, PendingBuild>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private readonly script: URL,
    private readonly options: GraphServiceOptions,
    private readonly idleMs: number,
  ) {
    // Started at once so parsers load while the comparison is being resolved.
    this.worker = this.spawn();
    this.scheduleIdle();
  }

  build(job: GraphJob, options: GraphRunOptions): Promise<GraphResponse> {
    return this.run<GraphResponse>('build', job, options);
  }

  impactIndex(job: GraphJob, options: GraphRunOptions): Promise<WireImpactIndex> {
    return this.run<WireImpactIndex>('impact', job, options);
  }

  private run<T extends GraphResponse | WireImpactIndex>(
    type: JobType,
    job: GraphJob,
    options: GraphRunOptions,
  ): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('graph service disposed'));
    options.signal.throwIfAborted();
    clearTimeout(this.idleTimer);
    const worker = (this.worker ??= this.spawn());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const cancel = () => worker.postMessage({ type: 'cancel', id } satisfies ToWorker);
      options.signal.addEventListener('abort', cancel, { once: true });
      const settle = () => {
        options.signal.removeEventListener('abort', cancel);
        this.pending.delete(id);
        this.scheduleIdle();
      };
      this.pending.set(id, {
        options,
        resolve: (result) => {
          settle();
          resolve(result as T);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      worker.postMessage({ type, id, job } satisfies ToWorker);
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.idleTimer);
    this.failAll(new Error('graph service disposed'));
    await this.retire();
  }

  private scheduleIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.pending.size > 0 || this.disposed) return;
    this.idleTimer = setTimeout(() => void this.retire(), this.idleMs);
    this.idleTimer.unref();
  }

  /** Lets the worker close its databases and exit; a stuck build is terminated. */
  private async retire(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    this.worker = null;
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    worker.postMessage({ type: 'dispose' } satisfies ToWorker);
    const timeout = setTimeout(() => void worker.terminate(), 5000);
    await exited;
    clearTimeout(timeout);
  }

  private spawn(): Worker {
    const worker = new Worker(this.script, { workerData: this.options });
    worker.unref();
    worker.on('message', (message: FromWorker) => {
      const build = this.pending.get(message.id);
      if (!build) return;
      if (message.type === 'progress') {
        build.options.onProgress(message.phase, message.done, message.total);
      } else if (message.type === 'done') {
        build.resolve(message.result);
      } else {
        build.reject(message.aborted ? build.options.signal.reason : new Error(message.message));
      }
    });
    worker.on('error', (error) => {
      if (this.worker === worker) this.failAll(error);
    });
    worker.on('exit', () => {
      if (this.worker !== worker) return;
      // Crashed: fail its builds; the next build starts a fresh worker.
      this.worker = null;
      this.failAll(new Error('graph worker exited'));
    });
    return worker;
  }

  private failAll(error: unknown): void {
    for (const build of [...this.pending.values()]) build.reject(error);
  }
}

/**
 * A worker-backed service when running from the built package; from sources (tests) the
 * worker script does not exist and graphs are built on the calling thread.
 */
export async function createGraphService(options: GraphServiceOptions): Promise<GraphService> {
  const script = new URL('./graph-worker.js', import.meta.url);
  if (script.protocol === 'file:' && existsSync(fileURLToPath(script))) {
    return new WorkerGraphService(script, options, WORKER_IDLE_MS);
  }
  return LocalGraphService.open(options);
}
