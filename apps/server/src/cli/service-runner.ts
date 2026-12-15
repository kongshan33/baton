import { harnessPython } from '../domain/harness-python.js';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../store/store.js';
import { Registry } from '../agents/registry.js';
import { NativeDriver } from '../agents/native-driver.js';
import { warmFingerprints } from '../agents/warm.js';
import { certifyCoordinatorCapabilities } from '../coordinator/certify.js';
import type { Integration } from '../domain/types.js';
import { App } from '../server/app.js';
import { serve } from '../server/server.js';
import {
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  type ServiceManager,
  findService,
  removeDiscovery,
  writeDiscovery,
} from '../server/discovery.js';
import { redact } from '../server/redact.js';
import type { Principal } from '../server/types.js';
import { openBrowser } from './browser.js';
import { launchMenubar } from './menubar.js';
import { ensureSandboxSelftest } from '../workspace/selftest.js';
import { createNativeInspectionProvider } from '../workflow/inspection.js';
const LOG_LIMIT = 5 * 1024 * 1024;
export const logPath = (directory: string) => resolve(directory, 'logs', 'service.log');
/** Keeps one previous log file so the service log stays bounded. */
export function rotateLog(directory: string) {
  const path = logPath(directory);
  mkdirSync(resolve(directory, 'logs'), { recursive: true, mode: 0o700 });
  try {
    if (statSync(path).size > LOG_LIMIT) renameSync(path, path + '.1');
  } catch {
    // No log yet.
  }
}
export interface RunOptions {
  managedBy?: ServiceManager;
  /** Explicit port; omitted means the default port with random fallback. */
  port?: number;
  open?: boolean;
  printUrl?: boolean;
  /** Set for the detached child of `baton start`; stdout already goes to the log file. */
  detached?: boolean;
  /** Launch the macOS menu bar companion once the foreground service is listening. */
  menubar?: boolean;
}
/**
 * Runs the service in this process until it is stopped. Callers check initialization first.
 * Resolves with the process exit code once the service has closed.
 */
export async function runService(directory: string, options: RunOptions = {}) {
  const path = logPath(directory);
  if (!options.detached) rotateLog(directory);
  const log = (line: string) => {
    const text = redact(new Date().toISOString() + ' ' + line) + '\n';
    process.stdout.write(text);
    if (!options.detached) appendFileSync(path, text, { mode: 0o600 });
  };
  // Check configuration before opening the persistent controller lock.
  const principals = JSON.parse(
    readFileSync(resolve(directory, 'auth.json'), 'utf8'),
  ) as Principal[];
  const existing = await findService(directory);
  if (existing.status !== 'stopped') {
    console.error(
      existing.status === 'running'
        ? 'Baton is already running at ' + existing.discovery.url
        : 'Baton service record is ' + existing.status + ' (pid ' + existing.discovery.pid + ')',
    );
    return 1;
  }
  const store = new Store(resolve(directory, 'control.sqlite'));
  // Offline-sandbox self-test on every start (design 15.6); checks reuse the record until the
  // macOS version changes. A failure only makes checks record infra `sandbox_unavailable`.
  try {
    const selftest = ensureSandboxSelftest(directory, { force: true });
    log(
      'sandbox self-test ' +
        (selftest.ok ? 'passed' : 'failed: ' + (selftest.detail ?? 'unknown')) +
        ' (macOS ' +
        (selftest.osVersion ?? 'n/a') +
        ')',
    );
  } catch (e) {
    log('sandbox self-test error: ' + (e instanceof Error ? e.message : String(e)));
  }
  const factory = (id: string) =>
    new NativeDriver(
      resolve(directory, 'native'),
      new Registry(store).get(id),
      harnessPython(),
      resolve('packages/harness/runtime/worker.py'),
      undefined,
      store,
    );
  const app = new App(store, directory, factory, {
    inspections: createNativeInspectionProvider(store, directory, factory),
  });
  const runCoordinatorCertify = (config: Integration, signal: AbortSignal) =>
    certifyCoordinatorCapabilities(store, config, directory, { signal }).then(() => undefined);
  app.integrations.setCoordinatorCertifier(runCoordinatorCertify);
  app.wizard.setCoordinatorCertifier(runCoordinatorCertify);
  let host: Awaited<ReturnType<typeof serve>>;
  try {
    await app.recoverChecks();
    host =
      options.port === undefined
        ? await serve(app, DEFAULT_PORT, { fallbackToRandomPort: true, log })
        : await serve(app, options.port, { log });
  } catch (e) {
    store.close();
    throw e;
  }
  const closed = new Promise<void>((ok) =>
    host.server.on('close', () => {
      removeDiscovery(directory, process.pid);
      store.close();
      log('stopped');
      ok();
    }),
  );
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, () => {
      const r = host.requestStop(false);
      if (r.status === 'refused')
        log(
          'not stopping: ' +
            r.activeExecutions +
            ' active execution(s); run `baton stop --cancel-running` to cancel them first',
        );
    });
  // Advertise readiness after the port, stop handlers and discovery cleanup are ready.
  writeDiscovery(directory, {
    url: host.url,
    managedBy: options.managedBy ?? 'cli',
    pid: process.pid,
    protocolVersion: PROTOCOL_VERSION,
    startedAt: Date.now(),
  });
  console.log('Baton listening at ' + host.url);
  if (options.detached) log('listening at ' + host.url + ' (pid ' + process.pid + ')');
  if (options.menubar && !options.detached) {
    void launchMenubar(directory).then((res) => {
      if (res.status === 'launched') log('menubar launched: ' + res.appPath);
      else if (res.status === 'failed') log('menubar launch failed: ' + res.reason);
    });
  }
  // Hash the agent binaries in the background; the service already answers requests meanwhile.
  void warmFingerprints(store, log).catch(() => {});
  if (options.open) {
    const owner = principals.find((p) => p.role === 'owner');
    if (!owner) throw new Error('no owner identity in auth.json');
    const link = host.createOpenLink(owner).url;
    if (options.printUrl) console.log(link);
    else if (!(await openBrowser(link)))
      console.error('could not open a browser; run `baton open --print-url` to get a login link');
  }
  await closed;
  return 0;
}
