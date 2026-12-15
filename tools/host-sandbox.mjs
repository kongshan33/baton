// These two stand-alone tools require an unconfined host. They cannot use a
// check's sibling channel or a Python interpreter from the candidate.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function hostPrefix(operation, input = '') {
  const script = fileURLToPath(new URL('../packages/harness/sandbox.py', import.meta.url));
  return JSON.parse(
    execFileSync('/usr/bin/python3', ['-I', '-S', '-B', script, operation], {
      input,
      env: { PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 3000,
      stdio: 'pipe',
    }),
  );
}

export const cardProbeCommand = () => hostPrefix('--card-probe');
export const remoteCheckCommand = (profile) => hostPrefix('--remote-check', profile);
