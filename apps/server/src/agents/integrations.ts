import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { fileHash } from '../domain/file-hash.js';
import { REQUIRED_CAPABILITIES, validEnvironmentReference } from '../domain/integration.js';
import { localCredentials, protectEnvironmentReferences, scan } from '../domain/secrets.js';
import type { Integration } from '../domain/types.js';
import { Registry } from './registry.js';

type Role = 'developer' | 'reviewer';
type Status =
  | 'checking'
  | 'certifying'
  | 'ready'
  | 'connection_failed'
  | 'certification_failed'
  | 'removed';
interface Setup {
  handle: string;
  key: string;
  command: string[];
  roles: Role[];
  envNames: string[];
  name?: string;
  id?: string;
  status: Status;
  failedStep?: string;
  stopProof?: { kind: 'handshake' | 'probe'; path: string };
}
export function certificationStopped(directory: string) {
  const path = resolve(directory, 'native/native.sqlite');
  if (!existsSync(path)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return !db
      .prepare(
        "SELECT 1 FROM jobs WHERE json_extract(doc,'$.state') IS NOT 'stopped' OR json_extract(doc,'$.cleanup.quiescent') IS NOT 1 LIMIT 1",
      )
      .get();
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
export class IntegrationError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function parseCommand(command: unknown) {
  if (
    typeof command !== 'string' ||
    !command.trim() ||
    command.length > 8192 ||
    /[\x00-\x1f;&|`$<>\\]/.test(command)
  )
    throw new IntegrationError(400, 'invalid command');
  const words = command.trim().match(/(?:[^ '"\s]+|"[^"]*"|'[^']*')+/gu) ?? [];
  if (words.join(' ').replace(/ /g, '') !== command.replace(/ /g, ''))
    throw new IntegrationError(400, 'invalid command');
  return words.map((word) => word.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b));
}
async function connect(
  directory: string,
  row: Setup,
  signal: AbortSignal,
  record: (cwd: string) => void,
): Promise<{ binary?: string; version?: string; name?: string; error?: string }> {
  const root = resolve(directory, 'tmp/acp-connect');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const cwd = mkdtempSync(resolve(root, row.handle + '-'));
  record(cwd);
  return new Promise((ok) => {
    const child = execFile(
      process.env.BATON_PYTHON ?? resolve('work/p0/venv/bin/python'),
      [resolve('packages/harness/runtime/acp_connect.py')],
      { cwd, timeout: 45000, maxBuffer: 16384 },
      (err, stdout) => {
        signal.removeEventListener('abort', stop);
        try {
          ok(err ? { error: 'cleanup_unconfirmed' } : JSON.parse(stdout));
        } catch {
          ok({ error: 'contract_mismatch' });
        }
      },
    );
    const stop = () => {
      writeFileSync(cwd + '.cancel', '', { mode: 0o600 });
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify({ command: row.command, envNames: row.envNames }));
  });
}
export class Integrations {
  private jobs = new Map<string, { abort: AbortController; done: Promise<void> }>();
  constructor(
    readonly registry: Registry,
    readonly directory: string,
    readonly certify: (
      registry: Registry,
      config: Integration,
      role: Role,
      signal: AbortSignal,
      recordProbe: (directory: string) => void,
    ) => Promise<void>,
  ) {
    for (const setup of this.rows()) protectEnvironmentReferences(setup.envNames);
    for (const row of this.rows())
      if (row.status === 'checking' || row.status === 'certifying') {
        row.status = row.status === 'checking' ? 'connection_failed' : 'certification_failed';
        row.failedStep = 'cleanup_unconfirmed';
        this.save(row);
      }
  }
  private rows() {
    return this.registry.store.db
      .prepare("SELECT doc FROM service_meta WHERE id LIKE 'acp-setup:%'")
      .all()
      .map((r) => JSON.parse(String(r.doc)) as Setup);
  }
  private save(row: Setup) {
    this.registry.store.put('service_meta', 'acp-setup:' + row.handle, row);
  }
  private view(row: Setup) {
    return {
      integrationId: row.id ?? row.handle,
      setupId: row.handle,
      name: row.name,
      roles: row.roles,
      status: row.status,
      failedStep: row.failedStep,
    };
  }
  list() {
    return this.rows()
      .filter((r) => r.status !== 'removed')
      .map((r) => this.view(r));
  }
  /** Recheck supervisor evidence when a controller stopped before observing completion. */
  private stopped(row: Setup) {
    const proof = row.stopProof;
    if (!proof) return false;
    if (proof.kind === 'handshake') return existsSync(proof.path + '.stopped');
    return certificationStopped(proof.path);
  }
  private get(id: unknown) {
    const row = this.rows().find((r) => r.id === id || r.handle === id);
    if (typeof id !== 'string' || !row || row.status === 'removed')
      throw new IntegrationError(404, 'setup missing');
    return row;
  }
  add(a: Record<string, unknown>, via: string) {
    if (
      Object.keys(a).some(
        (k) => !['command', 'roles', 'envNames', 'name', 'idempotencyKey'].includes(k),
      )
    )
      throw new IntegrationError(400, 'unexpected setup parameter');
    const envNames = a.envNames ?? [];
    if (!Array.isArray(envNames) || !envNames.every(validEnvironmentReference))
      throw new IntegrationError(400, '只填变量名');
    if (
      typeof a.command !== 'string' ||
      typeof a.idempotencyKey !== 'string' ||
      !a.idempotencyKey.trim() ||
      !Array.isArray(a.roles) ||
      !a.roles.length ||
      !a.roles.every((r) => r === 'developer' || r === 'reviewer') ||
      (a.name !== undefined &&
        (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 128))
    )
      throw new IntegrationError(400, 'invalid ACP setup');
    const secrets = [
      ...localCredentials(),
      ...envNames.map((n) => process.env[n]).filter((v): v is string => !!v),
    ];
    const reject = (inputs: string[]) => {
      const categories = scan(inputs.join('\n'), secrets);
      if (categories.length) {
        this.registry.store.sql(
          'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
          randomUUID(),
          '',
          null,
          'integration.rejected_secret',
          JSON.stringify({ via, categories, at: Date.now() }),
        );
        throw new IntegrationError(400, '启动命令中含凭据，请改用环境变量名');
      }
    };
    reject([a.command, String(a.name ?? ''), ...envNames]);
    const command = parseCommand(a.command);
    reject(command);
    if (!command[0]) throw new IntegrationError(400, 'invalid command');
    const key = hash(a.idempotencyKey);
    const prev = this.rows().find((x) => x.key === key);
    if (prev) return this.view(prev);
    const row: Setup = {
      handle: randomUUID(),
      key,
      name: a.name as string | undefined,
      command,
      envNames,
      roles: [...new Set<Role>(a.roles)],
      status: 'checking',
    };
    protectEnvironmentReferences(row.envNames);
    return this.start(row);
  }
  retry(id: unknown) {
    const row = this.get(id);
    if (
      !['connection_failed', 'certification_failed'].includes(row.status) ||
      (row.failedStep === 'cleanup_unconfirmed' && !this.stopped(row))
    )
      throw new IntegrationError(409, 'setup is not retryable');
    return this.start(row);
  }
  async remove(id: unknown) {
    const row = this.get(id);
    if (row.failedStep === 'cleanup_unconfirmed' && !this.stopped(row))
      throw new IntegrationError(409, 'stop unconfirmed');
    const busy = () =>
      row.id &&
      this.registry.store.db
        .prepare(
          "SELECT 1 FROM attempts a LEFT JOIN ownership o ON o.run_id=json_extract(a.doc,'$.runId') WHERE json_extract(a.doc,'$.driver.name')=? AND (json_extract(a.doc,'$.status')!='stopped' OR o.run_id IS NOT NULL)",
        )
        .get(row.id);
    if (busy()) throw new IntegrationError(409, 'integration has active execution');
    const job = this.jobs.get(row.handle);
    if (job) {
      job.abort.abort();
      await job.done;
    }
    const latest = this.get(row.handle);
    if ((latest.failedStep === 'cleanup_unconfirmed' && !this.stopped(latest)) || busy())
      throw new IntegrationError(409, 'stop unconfirmed');
    this.registry.store.tx(() => {
      if (latest.id) {
        const config = this.registry.get(latest.id);
        this.registry.store.put('service_meta', 'retired-integration:' + latest.id, {
          ...config,
          removed: true,
        });
        this.registry.store.sql('DELETE FROM integrations WHERE id=?', latest.id);
      }
      latest.status = 'removed';
      this.save(latest);
    });
    return this.view(latest);
  }
  private start(row: Setup) {
    row.status = row.id ? 'certifying' : 'checking';
    delete row.failedStep;
    this.save(row);
    const abort = new AbortController();
    const done = this.run(row, abort.signal)
      .catch((error) => {
        row.status = row.id ? 'certification_failed' : 'connection_failed';
        row.failedStep =
          error instanceof Error &&
          [
            'cleanup_unconfirmed',
            'handshake_timeout',
            'command_not_found',
            'contract_mismatch',
          ].includes(error.message)
            ? error.message
            : row.id
              ? 'result_mismatch'
              : 'contract_mismatch';
        this.save(row);
      })
      .finally(() => this.jobs.delete(row.handle));
    this.jobs.set(row.handle, { abort, done });
    return this.view(row);
  }
  private async run(row: Setup, signal: AbortSignal) {
    if (!row.id) {
      const reply = await connect(this.directory, row, signal, (path) => {
        row.stopProof = { kind: 'handshake', path };
        this.save(row);
      });
      if (!reply.binary) throw new Error(reply.error);
      signal.throwIfAborted();
      const values = [
        ...localCredentials(),
        ...row.envNames.flatMap((n) => (process.env[n] ? [process.env[n]!] : [])),
      ];
      const safe = (v: unknown) =>
        typeof v === 'string' &&
        v.length <= 256 &&
        !/[\x00-\x1f]/.test(v) &&
        !scan(v, values).length;
      if (
        !safe(reply.binary) ||
        (reply.name != null && !safe(reply.name)) ||
        (reply.version != null && !safe(reply.version))
      )
        throw new Error('contract_mismatch');
      row.name ||= reply.name || basename(reply.binary);
      const base = row.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'acp';
      let id = base;
      const reserved = new Set(this.rows().flatMap((r) => [r.id, r.handle]));
      for (let n = 2; reserved.has(id) || this.registry.store.get('integrations', id); n++)
        id = base + '-' + n;
      this.registry.store.tx(() => {
        this.registry.register({
          id,
          kind: 'acp',
          environment: 'minimal',
          protectedAcpTransport: true,
          command: [reply.binary!, ...row.command.slice(1)],
          declared: [...new Set(row.roles.flatMap((r) => [r, ...REQUIRED_CAPABILITIES[r]]))],
          envRefs: row.envNames,
          version: reply.version || 'bin-' + fileHash(reply.binary!).slice(0, 12),
        });
        row.id = id;
        row.status = 'certifying';
        this.save(row);
      });
    }
    const config = this.registry.get(row.id!);
    let failed = false;
    for (const role of row.roles) {
      signal.throwIfAborted();
      if (this.registry.eligible(config.id, role)) continue;
      try {
        await this.certify(this.registry, config, role, signal, (path) => {
          row.stopProof = { kind: 'probe', path };
          this.save(row);
        });
      } catch (error) {
        this.registry.observe(
          config.id,
          role === 'developer' ? 'check' : 'review_contract',
          'fail',
          'result_mismatch',
        );
        if (error instanceof Error && error.message === 'cleanup_unconfirmed') throw error;
        failed = true;
      }
    }
    if (failed) throw new Error('result_mismatch');
    row.status = 'ready';
    this.save(row);
  }
  activeJobs() {
    return [...this.jobs.keys()];
  }
  cancelAll() {
    for (const job of this.jobs.values()) job.abort.abort();
  }
  async drain() {
    await Promise.all([...this.jobs.values()].map((j) => j.done));
  }
}
