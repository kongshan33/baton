import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/** Offline worktrees omit work/p0. Keep the venv launcher path (not its realpath). */
export function harnessPython(root = process.cwd(), env: NodeJS.ProcessEnv = process.env): string {
  if (env.BATON_PYTHON !== undefined) return env.BATON_PYTHON;
  const local = resolve(root, 'work/p0/venv/bin/python');
  const venv = env.VIRTUAL_ENV;
  if (!venv || !isAbsolute(venv) || existsSync(local)) return local;
  return resolve(venv, 'bin/python');
}
