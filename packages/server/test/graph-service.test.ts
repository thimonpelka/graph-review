import { MessageChannel, type MessagePort } from 'node:worker_threads';
import type { GraphResponse, WireImpactIndex } from '@graph-review/core';
import { serveGraphJobs, type GraphJob, type GraphService } from '@graph-review/server';
import { describe, expect, it } from 'vitest';

const job = { changeSet: { id: 'all' } } as GraphJob;
const response = { changeSetId: 'all' } as GraphResponse;
const impact = { format: 1, paths: ['a.ts'] } as WireImpactIndex;

class FakeService implements GraphService {
  disposed = false;
  async build(_job: GraphJob, { signal, onProgress }: Parameters<GraphService['build']>[1]) {
    for (let done = 0; done <= 500; done++) onProgress('parsing', done, 500);
    if (_job.changeSet.id === 'slow') {
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    }
    return response;
  }
  async impactIndex() {
    return impact;
  }
  async dispose() {
    this.disposed = true;
  }
}

function connect() {
  const { port1, port2 } = new MessageChannel();
  const service = new FakeService();
  serveGraphJobs(port1, service);
  const messages: { type: string; id?: number; [key: string]: unknown }[] = [];
  const waiters: (() => void)[] = [];
  port2.on('message', (message: (typeof messages)[number]) => {
    messages.push(message);
    for (const wake of waiters.splice(0)) wake();
  });
  const until = async (predicate: () => boolean) => {
    while (!predicate()) await new Promise<void>((resolve) => waiters.push(resolve));
  };
  return { port: port2 as MessagePort, service, messages, until, close: () => port2.close() };
}

describe('graph worker protocol', () => {
  it('runs builds, throttles progress and reports the result', async () => {
    const { port, messages, until, close } = connect();
    port.postMessage({ type: 'build', id: 1, job });
    await until(() => messages.some((m) => m.type === 'done'));
    const progress = messages.filter((m) => m.type === 'progress');
    expect(progress[0]).toMatchObject({ id: 1, phase: 'parsing', done: 0, total: 500 });
    expect(progress.at(-1)).toMatchObject({ done: 500 });
    expect(progress.length).toBeLessThan(10);
    expect(messages.at(-1)).toEqual({ type: 'done', id: 1, result: response });
    close();
  });

  it('answers impact index requests', async () => {
    const { port, messages, until, close } = connect();
    port.postMessage({ type: 'impact', id: 3, job });
    await until(() => messages.some((m) => m.type === 'done'));
    expect(messages).toEqual([{ type: 'done', id: 3, result: impact }]);
    close();
  });

  it('cancels a running build and disposes the service', async () => {
    const { port, service, messages, until } = connect();
    port.postMessage({ type: 'build', id: 7, job: { changeSet: { id: 'slow' } } });
    await until(() => messages.some((m) => m.type === 'progress'));
    port.postMessage({ type: 'cancel', id: 7 });
    await until(() => messages.some((m) => m.type === 'failed'));
    expect(messages.at(-1)).toEqual({ type: 'failed', id: 7, message: 'aborted', aborted: true });
    const closed = new Promise((resolve) => port.once('close', resolve));
    port.postMessage({ type: 'dispose' });
    await closed;
    expect(service.disposed).toBe(true);
  });
});
