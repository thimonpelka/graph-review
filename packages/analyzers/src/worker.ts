import { parentPort } from 'node:worker_threads';
import { EXTRACTORS } from './extractors.js';
import type { WorkerRequest, WorkerResponse } from './host.js';

parentPort?.on('message', (request: WorkerRequest) => {
  const extract = EXTRACTORS[request.extractor];
  const reply = (response: WorkerResponse) => parentPort?.postMessage(response);
  if (!extract) {
    reply({ id: request.id, error: `no extractor ${request.extractor}` });
    return;
  }
  extract(request.path, request.content).then(
    (result) => reply({ id: request.id, result }),
    (error: unknown) => reply({ id: request.id, error: (error as Error).message }),
  );
});
