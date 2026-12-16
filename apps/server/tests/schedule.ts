import { basename } from 'node:path';
import { browsers } from './test-plan.js';

// Long suites first within each class. Everything else (including new tests)
// can fill idle capacity while Git and supervised operations are in flight.
const heavy = [
  'delivery-operations',
  'queue-recovery',
  'risk-delivery',
  'delivery-recovery',
  'linked-repair',
  'delivery-merge',
  'delivery-conflicts',
  'delivery-routing',
  'delivery-restart',
  'inspection-readonly',
  'inspection-selection',
  'journeys-42',
  'acceptance-pair',
  'change-attribution',
  'delivery-assurance',
  'wizard-onboarding',
  'workspace-handoff',
  'gate3-delivery',
  'draft-dispatch',
  'delivery-slow-check',
];

export async function schedule(
  files: string[],
  capacity: number,
  execute: (file: string) => Promise<void>,
) {
  const chrome: string[] = [],
    operations: string[] = [],
    other: string[] = [];
  const name = (file: string) => basename(file, '.test.js');
  for (const file of files) {
    const suite = name(file);
    if (browsers.has(suite)) chrome.push(file);
    else if (heavy.includes(suite)) operations.push(file);
    else other.push(file);
  }
  chrome.sort((a, b) => Number(name(b) === 'web-e2e') - Number(name(a) === 'web-e2e'));
  operations.sort((a, b) => heavy.indexOf(name(a)) - heavy.indexOf(name(b)));
  // One Chrome process at a time. While a browser runs, reserve a slot for
  // smaller tests. Leave at least one operations slot on small machines.
  let browsing = false,
    active = 0;
  async function worker() {
    for (;;) {
      const limit = Math.max(1, capacity - 1 - Number(browsing));
      if (!browsing && chrome.length) {
        browsing = true;
        await execute(chrome.shift()!);
        browsing = false;
      } else if (active < limit && operations.length) {
        active++;
        await execute(operations.shift()!);
        active--;
      } else if (other.length) {
        await execute(other.shift()!);
      } else return;
    }
  }
  await Promise.all(Array.from({ length: capacity }, worker));
}
