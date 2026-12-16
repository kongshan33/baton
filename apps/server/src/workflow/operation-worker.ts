import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from '../domain/hash.js';
import { hasTestTag } from '../domain/acceptance.js';
import { acceptanceObservations, extractFailures, passedTestTitles } from '../checks/failures.js';
import { executeIsolatedCheck, type CheckInput } from '../workspace/workspace.js';
import { receiveSandboxSelftest } from '../workspace/selftest.js';
import type { Ticket, Result } from '../core/operations.js';

// The parent may disappear at any point. Never depend on IPC for the final receipt.
const dir = process.argv[2];
const { ticket, input, hasStartup } = JSON.parse(readFileSync(0, 'utf8')) as {
  ticket: Ticket;
  input: unknown;
  hasStartup?: boolean;
};
if (hash(JSON.stringify(input)) !== ticket.inputHash) throw new Error('invalid operation input');
writeFileSync(join(dir, 'claim-' + ticket.attempt), JSON.stringify(ticket), {
  flag: 'wx',
  mode: 0o600,
  flush: true,
});
const started = Date.now();
async function execute() {
  if (ticket.action === 'check') {
    const job = input as CheckInput;
    if (hasStartup && !job.blind) receiveSandboxSelftest(job.stateDir, ticket);
    if (job.extract) job.options.extract = extractFailures;
    if (job.options.acceptance) {
      job.options.acceptance.observe = acceptanceObservations;
      job.options.acceptanceTagsFromReport = (format, report) => {
        const titles = passedTestTitles(format, report);
        return job.tags.filter((tag) => titles.some((title) => hasTestTag(title, tag)));
      };
    }
    const output = executeIsolatedCheck(job, { jobId: ticket.attempt, controlDir: dir });
    return {
      output,
      quiescent: (output.run.cleanup as { quiescent?: boolean })?.quiescent === true,
    };
  }
  if (ticket.action === 'replay' && input && typeof input === 'object' && 'root' in input) {
    const { archiveReplay } = await import('./merge-replay.js');
    return { output: archiveReplay(input as Parameters<typeof archiveReplay>[0]), quiescent: true };
  }
  const { gitActions } = await import('./merge.js');
  if (ticket.action === 'hooks')
    Object.assign(input as object, { control: { jobId: ticket.attempt, controlDir: dir } });
  return { output: gitActions[ticket.action](input as never), quiescent: true };
}
const result: Result = {
  ...ticket,
  ...(await execute()),
  elapsedMs: Math.max(0, Date.now() - started),
};
writeFileSync(join(dir, 'result.tmp'), JSON.stringify(result), {
  flag: 'wx',
  mode: 0o600,
  flush: true,
});
renameSync(join(dir, 'result.tmp'), join(dir, 'result.json'));
