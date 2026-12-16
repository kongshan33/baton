import { spawnSync } from 'node:child_process';

// Read related keys together, never the full config. --get-regexp includes
// overridden values in order. Like --get, the last occurrence wins.
export function readConfigGroup(repo: string, group: 'identity' | 'signing') {
  const pattern =
    group === 'identity' ? '^user[.](name|email)$' : '^(gpg[.](format|program)|user[.]signingkey)$';
  const result = spawnSync('git', ['-C', repo, 'config', '--null', '--get-regexp', pattern], {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const values = new Map<string, string>();
  if (result.status === 1) return values;
  if (result.status !== 0) return null;
  for (const record of result.stdout.split('\0')) {
    if (!record) continue;
    const sep = record.indexOf('\n');
    if (sep === -1) values.set(record, '');
    else values.set(record.slice(0, sep), record.slice(sep + 1).trim());
  }
  return values;
}
