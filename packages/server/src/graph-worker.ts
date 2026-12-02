import { parentPort, workerData } from 'node:worker_threads';
import { LocalGraphService, serveGraphJobs, type GraphServiceOptions } from './graph-service.js';

// Messages posted before the service is open wait in the port's queue until the listener exists.
if (parentPort) {
  serveGraphJobs(parentPort, await LocalGraphService.open(workerData as GraphServiceOptions));
}
