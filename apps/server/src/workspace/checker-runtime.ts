import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEATBELT_EXEC } from '../domain/sandbox.js';
import { harnessPython } from '../domain/harness-python.js';

function batonRoot() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const pkg = resolve(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if (
          (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }).name === '@baton/monorepo'
        )
          return dir;
      } catch {
        // keep walking up
      }
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Baton runtime root missing');
    dir = parent;
  }
}

/** Compare the registered source, never a checkout layout controlled by the candidate. */
export function isBatonSource(sourceRepo?: string): boolean {
  if (!sourceRepo || !isAbsolute(sourceRepo)) return false;
  try {
    return realpathSync(sourceRepo) === realpathSync(batonRoot());
  } catch {
    return false;
  }
}

/** Resolves the Python interpreter and check.py from Baton's install root regardless of cwd. */
export function checkerRuntime() {
  const root = batonRoot();
  return {
    python: harnessPython(root),
    script: resolve(root, 'packages/harness/runtime/check.py'),
  };
}

export type CheckScope =
  | { kind: 'offline'; writable: string[] }
  | {
      kind: 'inspection';
      writable: string[];
      tools: string[];
      files: string[];
      directory: string;
      readable: string[];
      denied: string[];
    };

export function sandboxProbe(
  sandboxBin: string,
  profile: string,
  scope: CheckScope,
  argv: string[],
  env: Record<string, string>,
  timeout: number,
  cwd = process.cwd(),
) {
  if (sandboxBin !== SEATBELT_EXEC) throw new Error('invalid sandbox launcher');
  const { python, script } = checkerRuntime();
  return spawnSync(python, ['-I', '-B', script, '--probe'], {
    input: JSON.stringify({ profile, scope, argv, env, timeout, cwd, maxOutputBytes: 65536 }),
    encoding: 'utf8',
    timeout: timeout + 5000,
  });
}
