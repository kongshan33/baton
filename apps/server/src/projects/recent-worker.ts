import * as fs from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { scanRecent, scanRoots } from './recent.js';
const result = scanRecent(
  fs,
  () => performance.now(),
  scanRoots(workerData.home),
  undefined,
  (item) => parentPort!.postMessage({ item }),
  (progress) => parentPort!.postMessage({ progress }),
);
parentPort!.postMessage({ result });
