import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../domain/hash.js';
import { ApiError, type Principal } from './types.js';
import { channelOf, identityOf } from './permissions.js';
import { redact } from './redact.js';

export { redact };

export const LOCAL_PRINCIPAL_ID = 'user.local';
export const DEFAULT_OPEN_CODE_TTL_MS = 60_000;

/** Keychain adapter (R15.2). Injectable so tests never touch the host keychain. */
export interface KeychainBackend {
  get(service: string, account: string): string | null;
  set(service: string, account: string, secret: string): boolean;
}

/** No-op keychain backend for tests or environments that must stay file-only. */
export const noKeychain: KeychainBackend = {
  get: () => null,
  set: () => false,
};

/** macOS Keychain via `security`; returns unavailable on non-darwin or on any failure. */
export const macKeychain: KeychainBackend = {
  get(service, account) {
    if (process.platform !== 'darwin') return null;
    const r = spawnSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  },
  set(service, account, secret) {
    if (process.platform !== 'darwin') return false;
    const r = spawnSync(
      'security',
      ['add-generic-password', '-U', '-s', service, '-a', account, '-w', secret],
      { encoding: 'utf8', timeout: 5000 },
    );
    return r.status === 0;
  },
};

export function keychainService(directory: string) {
  const canonical = existsSync(directory) ? realpathSync(directory) : resolve(directory);
  return 'baton.local.' + createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}

function writeAtomic0600(path: string, content: string) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

function writeTokenFile(directory: string, id: string, token: string) {
  const tokensDir = resolve(directory, 'tokens');
  mkdirSync(tokensDir, { recursive: true, mode: 0o700 });
  const file = resolve(tokensDir, id + '.token');
  writeAtomic0600(file, token + '\n');
  return file;
}

/**
 * Ensures the local user credential (`user.local`, 256-bit) exists (R15.1, R15.2, R15.9).
 * If a local user credential is already present in `auth.json`, it is preserved unchanged.
 * Otherwise generates a fresh 256-bit token, preferring keychain storage and falling back to a
 * 0600 token file when keychain is unavailable.
 */
export function ensureLocalCredential(
  directory: string,
  options: { keychain?: KeychainBackend; projects?: string[] } = {},
): { id: string; created: boolean; storage: 'existing' | 'keychain' | 'file'; tokenFile?: string } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const authPath = resolve(directory, 'auth.json');
  const records: Principal[] = existsSync(authPath)
    ? (JSON.parse(readFileSync(authPath, 'utf8')) as Principal[])
    : [];
  const existing = records.find((p) => identityOf(p) === 'user' && channelOf(p) === 'local');
  if (existing) return { id: existing.id, created: false, storage: 'existing' };

  const token = randomBytes(32).toString('base64url');
  const keychain = options.keychain ?? macKeychain;
  const inKeychain = keychain.set(keychainService(directory), LOCAL_PRINCIPAL_ID, token);
  let tokenFile: string | undefined;
  if (!inKeychain) tokenFile = writeTokenFile(directory, LOCAL_PRINCIPAL_ID, token);

  records.push({
    id: LOCAL_PRINCIPAL_ID,
    role: 'owner',
    projects: options.projects ?? ['*'],
    identity: 'user',
    channelClass: 'local',
    generation: 0,
    tokenHash: hash(token),
  });
  writeAtomic0600(authPath, JSON.stringify(records, null, 2));
  return {
    id: LOCAL_PRINCIPAL_ID,
    created: true,
    storage: inKeychain ? 'keychain' : 'file',
    ...(tokenFile ? { tokenFile } : {}),
  };
}

/** Reads the local user credential from keychain first, falling back to its 0600 token file. */
export function readLocalCredential(
  directory: string,
  options: { keychain?: KeychainBackend } = {},
): string {
  const authPath = resolve(directory, 'auth.json');
  const records = JSON.parse(readFileSync(authPath, 'utf8')) as Principal[];
  const local = records.find((p) => identityOf(p) === 'user' && channelOf(p) === 'local');
  if (!local) throw new Error('no local user credential in auth.json');
  const keychain = options.keychain ?? macKeychain;
  const fromKeychain = keychain.get(keychainService(directory), local.id);
  if (fromKeychain) return fromKeychain;
  const file = resolve(directory, 'tokens', local.id + '.token');
  if (!existsSync(file)) throw new Error('local credential token missing');
  return readFileSync(file, 'utf8').trim();
}

/**
 * Resets a credential: generates a new 256-bit token, increments `generation`, persists to
 * keychain or 0600 file, updates `auth.json` atomically, and notifies callers so live cookie
 * sessions and unredeemed exchange codes are cleared (R15.5).
 */
export function resetLocalCredential(
  directory: string,
  principalId: string,
  options: { keychain?: KeychainBackend; onReset?: (principalId: string) => void } = {},
) {
  const authPath = resolve(directory, 'auth.json');
  const records = JSON.parse(readFileSync(authPath, 'utf8')) as Principal[];
  const found = records.find((p) => p.id === principalId);
  if (!found) throw new ApiError(404, 'credential missing');

  const token = randomBytes(32).toString('base64url');
  found.tokenHash = hash(token);
  found.generation = (found.generation ?? 0) + 1;

  const keychain = options.keychain ?? (found.id === LOCAL_PRINCIPAL_ID ? macKeychain : noKeychain);
  const storedInKeychain =
    identityOf(found) === 'user' &&
    channelOf(found) === 'local' &&
    keychain.set(keychainService(directory), found.id, token);
  const existingFile = resolve(directory, 'tokens', principalId + '.token');
  let tokenFile: string | undefined;
  if (!storedInKeychain || existsSync(existingFile)) {
    tokenFile = writeTokenFile(directory, principalId, token);
  }
  writeAtomic0600(authPath, JSON.stringify(records, null, 2));
  options.onReset?.(found.id);
  return {
    id: found.id,
    generation: found.generation,
    storage: storedInKeychain ? ('keychain' as const) : ('file' as const),
    ...(tokenFile ? { tokenFile } : {}),
  };
}

/**
 * Single-use, short-lived browser exchange code store (R15.3, R15.4, R15.5).
 * Only SHA-256 hashes of codes are retained in memory; raw codes are never stored.
 */
export interface OpenCodeOptions {
  redirectTo?: string;
  selectProjectId?: string;
  noticeTaskId?: string;
  prefillRef?: string;
}

export interface RedeemedOpenCode {
  principal: Principal;
  redirectTo: string;
  selectProjectId?: string;
  noticeTaskId?: string;
  prefillRef?: string;
}

export class OpenCodeStore {
  private readonly entries = new Map<string, RedeemedOpenCode & { expiresAt: number }>();
  constructor(
    private readonly ttlMs: number = DEFAULT_OPEN_CODE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}
  private digest(code: string) {
    return createHash('sha256').update(code).digest('hex');
  }
  private sweep(at: number) {
    for (const [key, entry] of this.entries) if (entry.expiresAt < at) this.entries.delete(key);
  }
  issue(principal: Principal, options: OpenCodeOptions = {}) {
    const at = this.now();
    this.sweep(at);
    const code = randomBytes(32).toString('base64url');
    const expiresAt = at + this.ttlMs;
    const rawTarget = options.redirectTo;
    const redirectTo =
      typeof rawTarget === 'string' &&
      rawTarget.startsWith('/') &&
      !rawTarget.startsWith('//') &&
      !rawTarget.includes('\\') &&
      !/[\r\n]/.test(rawTarget)
        ? rawTarget
        : '/';
    this.entries.set(this.digest(code), {
      principal,
      expiresAt,
      redirectTo,
      ...(options.selectProjectId ? { selectProjectId: options.selectProjectId } : {}),
      ...(options.noticeTaskId ? { noticeTaskId: options.noticeTaskId } : {}),
      ...(options.prefillRef ? { prefillRef: options.prefillRef } : {}),
    });
    return { code, expiresAt };
  }
  redeemWithTarget(code: string): RedeemedOpenCode | null {
    if (!code) return null;
    const key = this.digest(code);
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (!entry || entry.expiresAt < this.now()) return null;
    return {
      principal: entry.principal,
      redirectTo: entry.redirectTo,
      ...(entry.selectProjectId ? { selectProjectId: entry.selectProjectId } : {}),
      ...(entry.noticeTaskId ? { noticeTaskId: entry.noticeTaskId } : {}),
      ...(entry.prefillRef ? { prefillRef: entry.prefillRef } : {}),
    };
  }
  redeem(code: string): Principal | null {
    return this.redeemWithTarget(code)?.principal ?? null;
  }
  clear(principalId?: string) {
    if (!principalId) {
      this.entries.clear();
      return;
    }
    for (const [key, entry] of this.entries)
      if (entry.principal.id === principalId) this.entries.delete(key);
  }
  /** Active hash keys in memory (never raw codes). */
  storedHashes() {
    return [...this.entries.keys()];
  }
}

/**
 * Checks Host and Origin headers against the service's loopback origins (`127.0.0.1:<port>` and
 * `localhost:<port>`, R15.7, R15.8).
 */
export function isAllowedHostOrigin(
  host: string | undefined,
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (!host) return false;
  const allowedHosts = allowedOrigins.map((o) => new URL(o).host);
  if (!allowedHosts.includes(host)) return false;
  if (origin !== undefined && origin !== '' && !allowedOrigins.includes(origin)) return false;
  return true;
}
