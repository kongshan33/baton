import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { refreshSupply } from './supply-evidence.js';

const { values: v } = parseArgs({
  options: {
    state: { type: 'string' },
    repo: { type: 'string' },
    project: { type: 'string' },
    tree: { type: 'string' },
    file: { type: 'string' },
    'allow-network': { type: 'boolean' },
  },
});
if (
  !v.state ||
  !v.repo ||
  !v.project ||
  !v.tree ||
  !v.file ||
  !v['allow-network'] ||
  !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(v.tree) ||
  v.file.split('/').some((p) => !p || p === '..' || p === '.')
)
  throw new Error(
    'Supply review requires --state DIR --project ID --repo REPO --tree FULL_GIT_OID --file LOCK_PATH --allow-network',
  );
const lock = execFileSync('git', ['-C', v.repo, 'cat-file', 'blob', v.tree + ':' + v.file], {
  encoding: 'utf8',
  maxBuffer: 12 * 1024 * 1024,
});
console.log(JSON.stringify(await refreshSupply(v.state, v.project, v.file, lock)));
