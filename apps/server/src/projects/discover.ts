import { spawn } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileHash } from '../domain/file-hash.js';
import { tr } from '../domain/i18n.js';
import { Registry } from '../agents/registry.js';
import { previewRouting } from '../workflow/routing-facts.js';
import { routeBlock, routeFull } from '../workflow/router.js';
import type { Task, Integration, IntegrationConfig } from '../domain/types.js';
export const CERTIFY_QUOTA_NOTICE = '认证会调用真实模型并消耗额度';
const kinds = ['claude', 'codex'] as const;
export type HarnessKind = (typeof kinds)[number];
export interface DiscoveredHarness {
  kind: HarnessKind;
  path: string;
  config: IntegrationConfig;
  fingerprint: string;
  reportedVersion: string | null;
  developer: boolean;
  reviewer: boolean;
}
export function discoverHarnesses(
  dirs: readonly string[],
  executable: (path: string) => boolean,
): { kind: HarnessKind; path: string }[] {
  return findExecutables(kinds, dirs, executable);
}
function findExecutables<K extends string>(
  names: readonly K[],
  dirs: readonly string[],
  executable: (path: string) => boolean,
) {
  return names.flatMap((kind) => {
    for (const dir of dirs) {
      if (!isAbsolute(dir)) continue;
      const path = join(dir, kind);
      if (executable(path)) return [{ kind, path } as const];
    }
    return [];
  });
}
export const searchDirs = (path = process.env.PATH ?? '', home = homedir()) => [
  ...path.split(delimiter).filter(isAbsolute),
  join(home, '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];
function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Fleet discovery never executes a tool. agy uses ACP, not the native wizard driver. */
export const localLaunchers = (dirs = searchDirs()) =>
  findExecutables([...kinds, 'agy'] as const, dirs, executable);

export const builtinCapabilities = [
  'execute',
  'stop',
  'workspace_write',
  'check',
  'readonly',
  'review_contract',
];
type Kill = (pid: number, options: { graceMs: number }) => Promise<{ killed: boolean }>;
export async function readHarnessVersion(path: string, kill: Kill) {
  const child = spawn(path, ['--version'], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: homedir(), LANG: process.env.LANG },
  });
  let output = '';
  const append = (chunk: Buffer) => {
    if (output.length < 8192) output = (output + chunk.toString()).slice(0, 8192);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  const closed = new Promise<number | null>((resolve) => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 10_000);
  });
  try {
    const code = await Promise.race([closed, deadline]);
    // A clean exit of the leader can leave descendants in its detached group.
    if (child.pid && !(await kill(child.pid, { graceMs: 2000 })).killed)
      throw new Error('probe_stop_unconfirmed');
    return code === 0 ? output.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/)?.[0] : undefined;
  } finally {
    clearTimeout(timer);
    child.stdout.destroy();
    child.stderr.destroy();
  }
}
export async function discover(
  registry: Registry,
  kill: Kill,
  dirs = searchDirs(),
): Promise<DiscoveredHarness[]> {
  const paths = discoverHarnesses(dirs, executable);
  return Promise.all(
    paths.map(async (h) => {
      const binary = realpathSync(h.path),
        before = fileHash(binary),
        reported = await readHarnessVersion(binary, kill);
      if (fileHash(binary) !== before) throw new Error('binary_changed');
      const registered = registry.store
        .all<Integration>('integrations')
        .filter((i) => !i.removed && i.kind === h.kind);
      const old =
        registered.find((i) => i.command[0] === binary) ?? registered.find((i) => i.id === h.kind);
      const config: IntegrationConfig = {
        ...(old ?? {}),
        id: old?.id ?? h.kind,
        kind: h.kind,
        launcher: h.path,
        command: [binary],
        version: reported ?? 'bin-' + before.slice(0, 12),
        environment: old?.environment ?? 'builtin',
        declared: old?.declared ?? [...builtinCapabilities],
      };
      const fingerprint = Registry.signature(config);
      const matches = !!old && old.fingerprint === fingerprint;
      return {
        kind: h.kind,
        path: binary,
        config,
        fingerprint,
        reportedVersion: reported ?? null,
        developer: matches && registry.eligible(config.id, 'developer'),
        reviewer: matches && registry.eligible(config.id, 'reviewer'),
      };
    }),
  );
}
export function agentGate(registry: Registry, task?: Task) {
  const decision = task
    ? previewRouting(registry.store, task)
    : routeFull({
        task: { id: 'preview', phase: 'IMPLEMENT' },
        integrations: registry.routingSnapshot(),
      });
  const reason = routeBlock(decision);
  if (reason === 'quota_limited')
    return {
      ok: false as const,
      reason: tr(
        '开发 Agent 额度受限，恢复额度或添加其他开发者',
        'Developer quota limited. Restore quota or add another developer.',
      ),
      link: '/agents',
    };
  return decision.chosen || reason === 'no_slot'
    ? { ok: true as const }
    : {
        ok: false as const,
        reason: tr('没有已验证开发角色的 Agent', 'No Agent verified for the developer role'),
        link: '/agents',
      };
}
