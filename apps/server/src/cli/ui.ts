import { readFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { Store } from '../store/store.js';
import { Registry } from '../agents/registry.js';
import { defaultTargetBranch } from '../checks/sets.js';
import { provision } from '../server/auth.js';
import { call } from '../server/client.js';
import { openRunningService } from './browser.js';
import type { Project, ToolGrant } from '../server/types.js';
import type { Policy } from '../domain/types.js';
const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'init') {
    const directory = resolve(args[0]),
      config = JSON.parse(readFileSync(args[1], 'utf8'));
    if (existsSync(resolve(directory, 'auth.json')))
      throw new Error('auth file exists; refusing configuration replacement');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const store = new Store(resolve(directory, 'control.sqlite'));
    try {
      for (const project of config.projects as Project[]) {
        if (!/^[a-zA-Z0-9_-]+$/.test(project.id)) throw new Error('invalid project id');
        const p = { ...project, repo: realpathSync(project.repo) };
        new Registry(store).get(p.workflow.developer);
        for (const id of p.workflow.reviewers) new Registry(store).get(id);
        // The project's Baton-managed workspace directory is authorized here, at local
        // registration, not when a task is submitted (C-3).
        const root = resolve(directory, 'workspaces', p.id);
        mkdirSync(root, { recursive: true, mode: 0o700 });
        store.tx(() => {
          const existing = store.get<Project>('projects', p.id);
          store.put('projects', p.id, p);
          if (!existing)
            store.sql(
              'UPDATE projects SET target_branch=? WHERE id=?',
              defaultTargetBranch(p.repo),
              p.id,
            );
          store.put('policies', p.id, {
            version: 1,
            source: 'registered project execution authorized by local ui init',
            workspaces: [],
            workspaceRoots: [realpathSync(root)],
            actions: ['launch', 'deliver'],
          } satisfies Policy);
        });
      }
      for (const grant of (config.externalTools ?? []) as ToolGrant[]) {
        if (
          !store.get('projects', grant.projectId) ||
          !grant.roles.length ||
          grant.roles.some((r) => !['owner', 'coordinator', 'developer', 'reviewer'].includes(r)) ||
          !isAbsolute(grant.command[0]) ||
          !grant.command.length ||
          grant.timeoutMs < 1 ||
          grant.timeoutMs > 30000 ||
          !grant.tools.length ||
          grant.envRefs?.some((k) => !/^[A-Z][A-Z0-9_]*_(API_KEY|AUTH_TOKEN|BASE_URL)$/.test(k))
        )
          throw new Error('invalid tool grant');
        store.tx(() =>
          store.put('tool_grants', grant.id, {
            ...grant,
            command: [realpathSync(grant.command[0]), ...grant.command.slice(1)],
          }),
        );
      }
      console.log(JSON.stringify(provision(directory, config.principals), null, 2));
    } finally {
      store.close();
    }
  } else if (command === 'call') {
    const [url, tokenFile, method, file] = args;
    console.log(
      JSON.stringify(
        await call(url, tokenFile, method, file ? JSON.parse(readFileSync(file, 'utf8')) : {}),
        null,
        2,
      ),
    );
  } else if (command === 'open') {
    const unknown = args.slice(1).filter((a) => a !== '--print-url');
    if (!args[0] || unknown.length) throw new Error('Usage: ui open <state-dir> [--print-url]');
    await openRunningService(resolve(args[0]), args.includes('--print-url'));
  } else
    throw new Error(
      'Usage: ui init <state-dir> <config.json> | ui call <url> <token-file> <method> [params.json] | ui open <state-dir> [--print-url]',
    );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'operation failed');
  process.exitCode = 1;
}
