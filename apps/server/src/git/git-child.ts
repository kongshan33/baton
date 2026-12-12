import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { checkerRuntime } from '../workspace/offline-check.js';

/** Let Git inherit its credential environment. Never serialize that environment to argv or disk. */
export function runGitChild(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) {
  const { python, script } = checkerRuntime();
  const r = spawnSync(
    python,
    ['-I', join(dirname(script), 'git_child.py'), String(timeoutMs), ...args],
    {
      encoding: 'utf8',
      timeout: timeoutMs + 10000,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  if (r.status === 125 || r.status === null) throw new Error('git process cleanup unconfirmed');
  return {
    status: r.status === 124 ? null : r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  };
}
