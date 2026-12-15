import { realpathSync } from 'node:fs';

export const SEATBELT_EXEC = '/usr/bin/sandbox-exec';

/** Build the supervisor payload only. check.py owns the host/peer preflight. */
export function seatbeltCommand(profile: string, argv: string[], executable = SEATBELT_EXEC) {
  return [executable, '-p', profile, ...argv];
}

/**
 * Escapes a filesystem path as a Darwin Seatbelt SBPL string literal (`"..."`).
 * Backslashes and double quotes are escaped; all other characters (spaces, parens, UTF-8) are kept verbatim.
 */
export function sbplString(value: string): string {
  if (value.includes('\0')) throw new Error('SBPL string cannot contain NUL');
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' || ch === '"') out += '\\';
    out += ch;
  }
  out += '"';
  return out;
}

/** Resolves `realpathSync` for existing filesystem paths; Used before passing real disk paths to SBPL builders. */
export function canonicalSandboxPath(path: string): string {
  return realpathSync(path);
}

export interface CheckProfileOptions {
  /** Inspections also forbid loopback. */
  denyLoopback?: boolean;
  /** Exact writable directories for this check execution (e.g. stage, git worktree metadata dir, tmp). */
  writable: string[];
  /** Optional secret/token directories to deny reading as defense in depth. */
  denyRead?: string[];
}

/**
 * Pure SBPL profile for offline check execution (R20.23, Property 63).
 *
 * Note (macOS 15.8.1 verified): `(local ip "localhost:*")` MUST be scoped to `network-bind` and
 * `network-inbound` while `network-outbound` checks `(remote ip "localhost:*")`. Using `network*`
 * with `(local ip "localhost:*")` matches unbound `0.0.0.0:0` sockets during `connect()` on Darwin 24.6.
 */
export function checkProfile(options: CheckProfileOptions): string {
  const seen = new Set<string>();
  const subpaths: string[] = [];
  for (const dir of options.writable) {
    if (!dir || dir === '/dev/null' || seen.has(dir)) continue;
    seen.add(dir);
    subpaths.push(`(subpath ${sbplString(dir)})`);
  }
  const allowWrite = ['(literal "/dev/null")', ...subpaths].join(' ');
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    ...(options.denyLoopback
      ? []
      : [
          '(allow network-bind (local ip "localhost:*"))',
          '(allow network-inbound (local ip "localhost:*"))',
          '(allow network-outbound (remote ip "localhost:*"))',
        ]),
    '(deny file-write*)',
    `(allow file-write* ${allowWrite})`,
  ];
  if (options.denyRead?.length) {
    const denyReads = options.denyRead.map((p) => `(subpath ${sbplString(p)})`).join(' ');
    lines.push(`(deny file-read* ${denyReads})`);
  }
  return lines.join('\n');
}

export interface BuildProfileOptions {
  /** Optional secret/token directories to deny reading during dependency cache builds. */
  denyRead?: string[];
}

/**
 * Pure SBPL profile for `deps_cache_build` (R20.27, R20.34, Property 65).
 * Allows network access for fetching locked packages, while restricting all writes to `/dev/null` and `root`.
 */
export function buildProfile(root: string, options: BuildProfileOptions = {}): string {
  if (!root) throw new Error('buildProfile requires a non-empty cache root');
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* (literal "/dev/null") (subpath ${sbplString(root)}))`,
  ];
  if (options.denyRead?.length) {
    const denyReads = options.denyRead.map((p) => `(subpath ${sbplString(p)})`).join(' ');
    lines.push(`(deny file-read* ${denyReads})`);
  }
  return lines.join('\n');
}

export interface QaAuthorProfileOptions {
  /** Resolved directories/paths within `acceptanceTestPaths` (plus required temp dirs) where QA_Author may write. */
  writable: string[];
  /** Directories denied for reading (e.g. Baton state dir, host blind-check dir). */
  denyRead?: string[];
}

/**
 * Pure SBPL profile for `QA_Author` execution during `AUTHOR_TESTS` (R35.2, R35.3):
 * restricts filesystem writes strictly to the resolved `acceptanceTestPaths` and `/dev/null`.
 */
export function qaAuthorProfile(options: QaAuthorProfileOptions): string {
  const seen = new Set<string>();
  const subpaths: string[] = [];
  for (const dir of options.writable) {
    if (!dir || dir === '/dev/null' || seen.has(dir)) continue;
    seen.add(dir);
    subpaths.push(`(subpath ${sbplString(dir)})`);
  }
  const allowWrite = ['(literal "/dev/null")', ...subpaths].join(' ');
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${allowWrite})`,
  ];
  if (options.denyRead?.length) {
    const denyReads = options.denyRead.map((p) => `(subpath ${sbplString(p)})`).join(' ');
    lines.push(`(deny file-read* ${denyReads})`);
  }
  return lines.join('\n');
}

export interface DeveloperSandboxProfileOptions {
  /** Writable scope paths / worktree directories for the developer. */
  writable: string[];
  /** Locked paths (e.g. read-only locked `acceptanceTestPaths`) explicitly denied for writing. */
  readOnlyPaths?: string[];
  /** Host-external secrets/state/blind-check directories denied for reading (R35.5, R35.6). */
  denyRead?: string[];
}

/**
 * Pure SBPL profile for sandboxed developer execution (R35.3, R35.6):
 * denies reading Baton state & host blind-check directories, restricts writes to `writable`,
 * and explicitly denies writes to read-only locked `acceptanceTestPaths`.
 */
export function developerSandboxProfile(options: DeveloperSandboxProfileOptions): string {
  const seen = new Set<string>();
  const subpaths: string[] = [];
  for (const dir of options.writable) {
    if (!dir || dir === '/dev/null' || seen.has(dir)) continue;
    seen.add(dir);
    subpaths.push(`(subpath ${sbplString(dir)})`);
  }
  const allowWrite = ['(literal "/dev/null")', ...subpaths].join(' ');
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${allowWrite})`,
  ];
  if (options.readOnlyPaths?.length) {
    const denyWrites = options.readOnlyPaths
      .filter(Boolean)
      .map((p) => `(subpath ${sbplString(p)})`)
      .join(' ');
    if (denyWrites) lines.push(`(deny file-write* ${denyWrites})`);
  }
  if (options.denyRead?.length) {
    const denyReads = options.denyRead
      .filter(Boolean)
      .map((p) => `(subpath ${sbplString(p)})`)
      .join(' ');
    if (denyReads) lines.push(`(deny file-read* ${denyReads})`);
  }
  return lines.join('\n');
}
