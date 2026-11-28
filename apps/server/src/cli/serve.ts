// Legacy developer entry: `serve [state-dir] [port] [--open] [--print-url]`. Prefer `baton serve`.
import { resolve } from 'node:path';
import { findService } from '../server/discovery.js';
import { openRunningService } from './browser.js';
import { runService } from './service-runner.js';
const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith('--')));
const [stateArg, portArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
for (const f of flags)
  if (!['--open', '--print-url'].includes(f)) throw new Error('unknown option ' + f);
const directory = resolve(stateArg ?? '.baton');
if (flags.has('--open') && (await findService(directory)).status === 'running') {
  await openRunningService(directory, flags.has('--print-url'));
  process.exit(0);
}
process.exitCode = await runService(directory, {
  port: portArg === undefined ? undefined : Number(portArg),
  open: flags.has('--open'),
  printUrl: flags.has('--print-url'),
});
