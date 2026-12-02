import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { FileAnalysis } from '@graph-review/core';
import { EXTRACTORS } from './extractors.js';

/** Runs single-file extraction for the built-in analyzers. */
export interface AnalysisHost {
  /** Worker threads in use; 0 when extraction runs on the calling thread. */
  readonly threads: number;
  analyze(extractor: string, path: string, content: string): Promise<FileAnalysis>;
  dispose(): Promise<void>;
}

export interface AnalysisHostOptions {
  /** Worker threads; defaults to the available parallelism minus one, at most 8. 0 runs inline. */
  threads?: number;
}

export interface WorkerRequest {
  id: number;
  extractor: string;
  path: string;
  content: string;
}

export type WorkerResponse =
  { id: number; result: FileAnalysis; error?: undefined } | { id: number; error: string };

function runInline(extractor: string, path: string, content: string): Promise<FileAnalysis> {
  const extract = EXTRACTORS[extractor];
  if (!extract) return Promise.reject(new Error(`no extractor ${extractor}`));
  return extract(path, content);
}

/**
 * Worker threads exist only in the built package (`dist/worker.js`); running from sources
 * (tests) falls back to inline extraction.
 */
export function createAnalysisHost(options: AnalysisHostOptions = {}): AnalysisHost {
  const threads = options.threads ?? Math.max(1, Math.min(8, availableParallelism() - 1));
  const script = new URL('./worker.js', import.meta.url);
  if (threads > 0 && script.protocol === 'file:' && existsSync(fileURLToPath(script))) {
    return new WorkerPool(script, threads);
  }
  return { threads: 0, analyze: runInline, dispose: () => Promise.resolve() };
}

interface Job {
  request: WorkerRequest;
  resolve(result: FileAnalysis): void;
  reject(error: Error): void;
}

interface Slot {
  worker: Worker;
  busy: Job | null;
}

class WorkerPool implements AnalysisHost {
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextId = 0;
  private disposed = false;

  constructor(
    private readonly script: URL,
    readonly threads: number,
  ) {
    for (let i = 0; i < threads; i++) this.slots.push(this.spawn());
  }

  analyze(extractor: string, path: string, content: string): Promise<FileAnalysis> {
    if (this.disposed) return Promise.reject(new Error('analysis host disposed'));
    return new Promise((resolve, reject) => {
      this.queue.push({
        request: { id: this.nextId++, extractor, path, content },
        resolve,
        reject,
      });
      this.pump();
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const job of this.queue.splice(0)) job.reject(new Error('analysis host disposed'));
    await Promise.all(this.slots.map((slot) => slot.worker.terminate()));
  }

  private spawn(): Slot {
    const worker = new Worker(this.script);
    worker.unref();
    const slot: Slot = { worker, busy: null };
    worker.on('message', (response: WorkerResponse) => {
      const job = slot.busy;
      slot.busy = null;
      if (job?.request.id === response.id) {
        if (response.error !== undefined)
          job.reject(new Error(`${job.request.path}: ${response.error}`));
        else job.resolve(response.result);
      }
      this.pump();
    });
    worker.on('error', (error) => {
      slot.busy?.reject(error);
      slot.busy = null;
      if (this.disposed) return;
      const index = this.slots.indexOf(slot);
      if (index >= 0) this.slots[index] = this.spawn();
      this.pump();
    });
    return slot;
  }

  private pump(): void {
    for (const slot of this.slots) {
      if (slot.busy || this.queue.length === 0) continue;
      const job = this.queue.shift();
      if (!job) return;
      slot.busy = job;
      slot.worker.postMessage(job.request);
    }
  }
}
