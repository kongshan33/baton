#!/usr/bin/env node
// Daily entry (R29, decision 0015): open the Web console and manage the local service.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { ownerTokenFile } from '../server/auth.js';
import { requestOpenLink } from '../server/client.js';
import {
  findService,
  PROTOCOL_VERSION,
  type ServiceManager,
  type ServiceState,
} from '../server/discovery.js';
import { redact } from '../server/redact.js';
import { runGithubWebhook } from './github-webhook.js';
import { openBrowser } from './browser.js';
import { doctor } from './doctor.js';
import { ensureRunning, serviceSummary, stopService } from './lifecycle.js';
import { launchMenubar, type MenubarLaunchResult } from './menubar.js';
import { logPath, runService } from './service-runner.js';
import {
  observeDelivery,
  dataCleanup,
  memoryDelete,
  migrateRollback,
  projectPurge,
} from './data.js';
import { verifyCommitOffline } from './verify.js';
import {
  initialized,
  installRoot,
  resolveState,
  batonVersion,
  type StateResolution,
} from './state.js';
const HELP = `Usage: baton [command] [--state <dir>]

  baton, baton open      Start or connect to the background service and open the Web console
  baton start           Start the background service only
  baton status          Show the service, open tasks and waiting questions
  baton stop            Stop the service; refuses while executions are active
  baton logs            Show the service log (--follow to keep reading)
  baton doctor          Check environment, configuration and connection
  baton verify <commit> Offline read-only verification of Baton commit trailers & Gate 1 rules
  baton serve           Run the service in the foreground (development, system hosting)
  baton observe <project> <workflow_run|push|heartbeat> [sequence]   Import a trusted GitHub event from stdin
  baton webhook <project> <repository-id> --secret-file <path> --port <port>   Receive signed GitHub webhooks
  baton observe <project> replay    Resend sequenced events awaiting acknowledgement
  baton memory delete <id>        Delete a knowledge entry (service running)
  baton project purge <project>   Remove a project's knowledge, evidence and messages (service running)
  baton data cleanup              Remove data past its retention period now (service running)
  baton migrate rollback --backup <file> [--prepare] [--confirm <digest>] [--ticket <ticket>]
                                 Prepare (running) or execute (stopped) v4 -> v5 rollback

Options:
  --state <dir>   State directory (default: BATON_STATE_DIR, then .baton in the main Git worktree)
  --json          Machine-readable output (status, doctor)
  -h, --help      Show help;  baton <command> --help for one command
  -v, --version   Show the version

Tasks are drafted, answered, reviewed and accepted in the Web console.
Developer entries (npm run native, workflow, ui, fake, mcp) are unchanged.`;
const COMMAND_HELP: Record<string, string> = {
  webhook:
    'Usage: baton webhook <project> <repository-id> --secret-file <path> --port <port> [--hook-id <id>] [--state <dir>]\nReceive signed GitHub deliveries at /github. The optional gh hook ping monitors upstream reachability.',
  open: `Usage: baton open [--print-url] [--no-menubar] [--state <dir>]
Start the service (and macOS menu bar app if built) if needed, then sign the browser in with a one-time link (60 s, single use).
--print-url   Print the login link instead of opening a browser.
--no-menubar  Do not launch the macOS menu bar app.`,
  start:
    'Usage: baton start [--no-menubar] [--state <dir>]\nStart the background service (and macOS menu bar app if built) and wait until it is healthy.',
  status: 'Usage: baton status [--json] [--state <dir>]\nRead-only; never starts the service.',
  stop: `Usage: baton stop [--cancel-running] [--state <dir>]
Stop the service. With active executions it refuses unless --cancel-running is given, which
cancels them and stops only after every execution confirms it stopped writing (30 s wait).`,
  logs: 'Usage: baton logs [--follow] [--lines <n>] [--state <dir>]\nRedacted service log.',
  doctor:
    'Usage: baton doctor [--json] [--state <dir>]\nRead-only checks; never calls a model or repairs anything.',
  verify: `Usage: baton verify <commit> [--base <ref>] [--repo <path>] [--json]
Offline read-only verification (never starts or connects to Baton_Service).
Checks Baton commit trailers, tree hash, base .baton/policy.json hash, and Gate 1 rules.`,
  memory:
    'Usage: baton memory delete <id> [--state <dir>]\nPrints the backup retention notice first.',
  project:
    'Usage: baton project purge <project-id> [--state <dir>]\nPauses the project, waits for executions to stop, then purges.',
  data: 'Usage: baton data cleanup [--state <dir>]\nRuns the retention cleanup now.',
  migrate: `Usage: baton migrate rollback --backup <file> [--prepare] [--confirm <digest>] [--ticket <ticket>] [--state <dir>]
Prepare while the service is running to obtain a 10-minute rollback ticket and stop the service,
then run offline with --confirm and --ticket. The v5 database is kept beside the backup.`,
  serve: `Usage: baton serve [--port <n>] [--no-menubar] [--state <dir>]
Run in the foreground (and launch the macOS menu bar app if built). Ctrl-C stops like \`baton stop\`: refused while executions are active.`,
};
const OPTIONS: Record<string, string[]> = {
  open: ['--print-url', '--no-menubar'],
  start: ['--no-menubar'],
  status: ['--json'],
  stop: ['--cancel-running'],
  logs: ['--follow', '--lines'],
  doctor: ['--json'],
  verify: ['--base', '--repo', '--json'],
  serve: ['--port', '--detached', '--no-menubar', '--managed-by'],
  webhook: ['--secret-file', '--port', '--hook-id'],
  observe: [],
  memory: [],
  project: [],
  data: [],
  migrate: ['--backup', '--confirm', '--ticket', '--prepare'],
};
/** Commands that take positional arguments after the command name. */
const ARGUMENTS: Record<string, number> = {
  webhook: 2,
  observe: 3,
  memory: 2,
  project: 2,
  data: 1,
  migrate: 1,
  verify: 1,
};
const VALUE_OPTIONS = new Set([
  '--state',
  '--lines',
  '--managed-by',
  '--secret-file',
  '--hook-id',
  '--port',
  '--backup',
  '--confirm',
  '--ticket',
  '--base',
  '--repo',
]);
class UsageError extends Error {}
function parse(argv: string[]) {
  let command: string | undefined;
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--web') command ??= 'open';
    else if (a === '-h' || a === '--help') flags.add('--help');
    else if (a === '-v' || a === '--version') flags.add('--version');
    else if (VALUE_OPTIONS.has(a)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))
        throw new UsageError(a + ' requires a value');
      values[a] = argv[++i];
    } else if (a.startsWith('-')) flags.add(a);
    else if (!command) command = a;
    else if (args.length < (ARGUMENTS[command] ?? 0)) args.push(a);
    else throw new UsageError('unexpected argument ' + a);
  }
  return { command, flags, values, args };
}
const out = (s: string) => process.stdout.write(s + '\n');
const err = (s: string) => process.stderr.write(s + '\n');
const json = (ok: boolean, data: unknown, error: string | null = null) =>
  out(JSON.stringify({ schemaVersion: 1, ok, data, error }));
function needState(state: StateResolution) {
  if (!state.ok)
    throw new Failure('no state directory (' + state.reason + ')', 'baton --state <dir> ...');
  if (state.hint) err('note: ' + state.hint);
  return state.dir;
}
class Failure extends Error {
  constructor(
    message: string,
    readonly fix?: string,
  ) {
    super(message);
  }
}
/** Commands that would run the service refuse an uninitialized directory instead of creating one. */
function needInitialized(dir: string) {
  if (!initialized(dir))
    throw new Failure(
      dir +
        ' is not initialized. Register and certify integrations with `npm run native`, then run ' +
        '`npm run ui -- init ' +
        dir +
        ' <config.json>` (see design/docs/p4/README.md). Baton does not authorize workspaces or ' +
        'call models on its own.',
      'baton doctor',
    );
}
function managerLabel(manager: ServiceManager | undefined) {
  return manager === 'launchd' ? 'macOS menu bar (launchd)' : manager === 'cli' ? 'CLI' : 'unknown';
}
function describe(state: ServiceState) {
  switch (state.status) {
    case 'running':
      return 'running at ' + state.discovery.url + ' (pid ' + state.discovery.pid + ')';
    case 'stopped':
      return 'not running';
    case 'mismatch':
      return (
        'running with protocol ' +
        state.discovery.protocolVersion +
        ' (this CLI uses ' +
        PROTOCOL_VERSION +
        ')'
      );
    case 'unreachable':
      return 'pid ' + state.discovery.pid + ' is alive but not answering (' + state.reason + ')';
  }
}
async function start(dir: string, options: { menubar?: boolean } = {}) {
  const r = await ensureRunning(dir);
  if (!r.ok)
    throw new Failure(
      'could not start Baton: ' + r.reason + (r.state ? '; ' + describe(r.state) : ''),
      r.state?.status === 'running' ? 'baton status' : 'baton doctor',
    );
  const menubar: MenubarLaunchResult = await launchMenubar(dir, {
    disabled: options.menubar === false,
  });
  return { ...r, menubar };
}
async function open(dir: string, print: boolean, menubar: boolean) {
  needInitialized(dir);
  const r = await start(dir, { menubar });
  const link = await requestOpenLink(r.state.discovery.url, ownerTokenFile(dir));
  if (print) {
    out(link.url);
    err('one-time login link, valid for 60 seconds');
    return 0;
  }
  if (r.menubar.status === 'failed') err('note: could not start menu bar app: ' + r.menubar.reason);
  if (!(await openBrowser(link.url)))
    throw new Failure(
      'could not open a browser; the service keeps running at ' + r.state.discovery.url,
      'baton open --print-url',
    );
  out('Opened Baton' + (r.started ? ' (service started at ' + r.state.discovery.url + ')' : ''));
  return 0;
}
async function status(state: StateResolution, asJson: boolean) {
  if (!state.ok) {
    if (asJson) json(false, null, 'no state directory: ' + state.reason);
    else err('no state directory: ' + state.reason + '\n  fix: baton --state <dir> status');
    return 1;
  }
  const dir = state.dir;
  const init = initialized(dir);
  const service = init ? await findService(dir) : ({ status: 'stopped' } as ServiceState);
  let counts: Awaited<ReturnType<typeof serviceSummary>> | null = null;
  let countError: string | null = null;
  if (service.status === 'running')
    try {
      counts = await serviceSummary(service.discovery.url, dir);
    } catch (e) {
      countError = e instanceof Error ? e.message : 'status failed';
    }
  const ok = service.status === 'running' || service.status === 'stopped';
  const data = {
    stateDir: dir,
    stateSource: state.source,
    initialized: init,
    service: {
      status: service.status,
      managedBy: service.status === 'stopped' ? null : (service.discovery.managedBy ?? null),
      lifecycle: service.status === 'running' ? service.lifecycle : null,
      url: service.status === 'stopped' ? null : service.discovery.url,
      pid: service.status === 'stopped' ? null : service.discovery.pid,
      protocolVersion: service.status === 'stopped' ? null : service.discovery.protocolVersion,
    },
    projects: counts?.projects ?? null,
    openTasks: counts?.openTasks ?? null,
    waitingQuestions: counts?.waitingQuestions ?? null,
    activeExecutions: counts?.activeExecutions ?? null,
  };
  if (asJson) {
    json(ok, data, ok ? countError : describe(service));
    return ok ? 0 : 1;
  }
  out('Baton ' + describe(service) + (data.service.lifecycle === 'draining' ? ', stopping' : ''));
  if (service.status !== 'stopped') out('manager ' + managerLabel(service.discovery.managedBy));
  out('state   ' + dir + (init ? '' : ' (not initialized)'));
  if (counts)
    out(
      'tasks   ' +
        counts.openTasks +
        ' open · ' +
        counts.waitingQuestions +
        ' waiting for you · ' +
        counts.activeExecutions +
        ' executing',
    );
  else if (countError) err('counts unavailable: ' + countError);
  if (!init) out('next    baton doctor');
  else if (service.status === 'stopped') out('next    baton open');
  else if (!ok) err('  fix: baton doctor');
  return ok ? 0 : 1;
}
async function stop(dir: string, cancelRunning: boolean) {
  const r = await stopService(dir, cancelRunning);
  switch (r.status) {
    case 'not_running':
      out('Baton is not running');
      return 0;
    case 'stopped':
      out('Baton stopped');
      if (r.managedBy === 'launchd')
        out(
          'launchd leaves a cleanly stopped service offline. Choose Start Service in the Baton menu bar to restart it.',
        );
      return 0;
    case 'refused':
      throw new Failure(
        'not stopped: ' + r.activeExecutions + ' execution(s) are active',
        'baton stop --cancel-running',
      );
    case 'blocked':
      throw new Failure(
        'stop blocked: ' +
          r.reason +
          (r.activeExecutions === null ? '' : ' (' + r.activeExecutions + ' still active)'),
        'baton status',
      );
  }
}
function secrets(dir: string) {
  try {
    return readdirSync(resolve(dir, 'tokens')).map((f) =>
      readFileSync(resolve(dir, 'tokens', f), 'utf8').trim(),
    );
  } catch {
    return [];
  }
}
async function logs(dir: string, follow: boolean, lines: number) {
  const path = logPath(dir);
  const hidden = secrets(dir);
  if (!existsSync(path)) {
    if (!follow) {
      err('no service log yet at ' + path);
      return 0;
    }
  } else {
    const text = readFileSync(path, 'utf8');
    const tail = text
      .split('\n')
      .slice(-lines - 1)
      .join('\n');
    if (tail) process.stdout.write(redact(tail, hidden));
  }
  if (!follow) return 0;
  let offset = existsSync(path) ? statSync(path).size : 0;
  await new Promise<void>((done) => {
    const timer = setInterval(() => {
      if (!existsSync(path)) return;
      const size = statSync(path).size;
      if (size < offset) offset = 0; // Rotated.
      if (size > offset) {
        const chunk = readFileSync(path).subarray(offset, size).toString('utf8');
        offset = size;
        process.stdout.write(redact(chunk, hidden));
      }
    }, 300);
    process.on('SIGINT', () => {
      clearInterval(timer);
      done();
    });
  });
  return 0;
}
async function main(argv: string[]) {
  const { command, flags, values, args } = parse(argv);
  if (flags.has('--version')) {
    out('baton ' + batonVersion());
    return 0;
  }
  if (flags.has('--help')) {
    out(command && COMMAND_HELP[command] ? COMMAND_HELP[command] : HELP);
    return 0;
  }
  if (!command) {
    // Without an interactive terminal, a bare `baton` only prints help (R29.6).
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      out(HELP);
      return 0;
    }
  }
  const name = command ?? 'open';
  if (!OPTIONS[name]) throw new UsageError('unknown command ' + name);
  for (const f of flags)
    if (!OPTIONS[name].includes(f)) throw new UsageError('unknown option ' + f + ' for ' + name);
  for (const v of Object.keys(values))
    if (v !== '--state' && !OPTIONS[name].includes(v))
      throw new UsageError('unknown option ' + v + ' for ' + name);
  if (name === 'verify') {
    if (!args[0])
      throw new UsageError('usage: baton verify <commit> [--base <ref>] [--repo <path>] [--json]');
    const repoPath = values['--repo'] ? resolve(values['--repo']) : process.cwd();
    const res = verifyCommitOffline({
      repoPath,
      commit: args[0],
      baseRef: values['--base'],
    });
    if (flags.has('--json')) {
      json(res.ok, res, res.error ?? (res.ok ? null : 'verification failed'));
    } else {
      for (const c of res.checks) {
        out((c.ok ? 'PASS' : 'FAIL') + '  ' + c.id.padEnd(24) + c.detail);
      }
      for (const f of res.gate1Failures) {
        out('      ' + f.ruleId + ' (' + f.status + '): ' + f.summary);
      }
    }
    return res.ok ? 0 : 1;
  }
  const state = resolveState(values['--state']);
  // Runtime files (web assets, harness) are resolved from the installation root.
  process.chdir(installRoot());
  switch (name) {
    case 'open':
      return open(needState(state), flags.has('--print-url'), !flags.has('--no-menubar'));
    case 'start': {
      const dir = needState(state);
      needInitialized(dir);
      const r = await start(dir, { menubar: !flags.has('--no-menubar') });
      out(
        (r.started ? 'Baton started at ' : 'Baton is already running at ') + r.state.discovery.url,
      );
      out('manager ' + managerLabel(r.state.discovery.managedBy));
      out('state   ' + dir);
      if (r.menubar.status === 'launched') out('menubar started');
      else if (r.menubar.status === 'failed')
        err('note: could not start menu bar app: ' + r.menubar.reason);
      out('next    baton open');
      return 0;
    }
    case 'status':
      return status(state, flags.has('--json'));
    case 'stop':
      return stop(needState(state), flags.has('--cancel-running'));
    case 'logs': {
      const lines = Number(values['--lines'] ?? 200);
      if (!Number.isInteger(lines) || lines < 0) throw new UsageError('--lines must be a number');
      return logs(needState(state), flags.has('--follow'), lines);
    }
    case 'doctor': {
      const checks = await doctor(state);
      const ok = !checks.some((c) => c.required && c.status === 'fail');
      if (flags.has('--json')) json(ok, { stateDir: state.ok ? state.dir : null, checks });
      else
        for (const c of checks) {
          out(c.status.padEnd(4) + '  ' + c.id.padEnd(18) + c.detail);
          if (c.fix && c.status !== 'pass') out('      fix: ' + c.fix);
        }
      return ok ? 0 : 1;
    }
    case 'webhook':
      if (args.length !== 2)
        throw new UsageError(
          'usage: baton webhook <project> <repository-id> --secret-file <path> --port <port>',
        );
      return runGithubWebhook(
        needState(state),
        args[0],
        args[1],
        values['--secret-file'] ?? '',
        Number(values['--port']),
        values['--hook-id'],
      );
    case 'observe':
      if (args[0] && args[1] === 'replay' && args.length === 2)
        return observeDelivery(needState(state), args[0], 'replay', out);
      if (
        !args[0] ||
        !['workflow_run', 'push', 'heartbeat'].includes(args[1]) ||
        args.length > 3 ||
        process.stdin.isTTY
      )
        throw new UsageError(
          'usage: baton observe <project> <workflow_run|push|heartbeat> [sequence] < event.json',
        );
      return observeDelivery(needState(state), args[0], args[1], out, args[2]);
    case 'memory':
      if (args[0] !== 'delete' || !args[1]) throw new UsageError('usage: baton memory delete <id>');
      return memoryDelete(() => needState(state), args[1], out);
    case 'project':
      if (args[0] !== 'purge' || !args[1])
        throw new UsageError('usage: baton project purge <project-id>');
      return projectPurge(() => needState(state), args[1], out);
    case 'data':
      if (args[0] !== 'cleanup') throw new UsageError('usage: baton data cleanup');
      return dataCleanup(() => needState(state), out);
    case 'migrate':
      if (args[0] !== 'rollback' || !values['--backup'])
        throw new UsageError('usage: baton migrate rollback --backup <file>');
      return migrateRollback(
        needState(state),
        values['--backup'],
        values['--confirm'],
        out,
        !!process.stdin.isTTY && !!process.stdout.isTTY,
        { ticket: values['--ticket'], prepare: flags.has('--prepare') },
      );
    case 'serve': {
      const dir = needState(state);
      needInitialized(dir);
      const port = values['--port'] === undefined ? undefined : Number(values['--port']);
      if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535))
        throw new UsageError('--port must be 0-65535');
      const managedBy = values['--managed-by'] ?? 'cli';
      if (managedBy !== 'cli' && managedBy !== 'launchd')
        throw new UsageError('--managed-by must be cli or launchd');
      return runService(dir, {
        managedBy,
        port,
        detached: flags.has('--detached'),
        menubar: !flags.has('--detached') && !flags.has('--no-menubar'),
      });
    }
  }
  return 2;
}
try {
  process.exit(await main(process.argv.slice(2)));
} catch (e) {
  if (e instanceof UsageError) {
    err('baton: ' + e.message + '\nRun `baton --help` for usage.');
    process.exit(2);
  }
  const message = e instanceof Error ? e.message : 'operation failed';
  err('baton: ' + redact(message));
  if (e instanceof Failure && e.fix) err('  fix: ' + e.fix);
  process.exit(1);
}
