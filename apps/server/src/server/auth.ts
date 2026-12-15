import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  chmodSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../domain/hash.js';
import { ApiError, type Principal } from './types.js';
import { channelOf, identityOf } from './permissions.js';
export type ProvisionInput = Omit<Principal, 'tokenHash' | 'generation'>;
export function provision(directory: string, principals: ProvisionInput[]) {
  const path = resolve(directory, 'auth.json');
  if (existsSync(path)) throw new Error('auth file exists; refusing token replacement');
  mkdirSync(resolve(directory, 'tokens'), { recursive: true, mode: 0o700 });
  if (new Set(principals.map((p) => p.id)).size !== principals.length)
    throw new Error('duplicate principal');
  const records = principals.map((p) => {
    const channel = channelOf(p as Principal);
    if (
      !/^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*$/.test(p.id) ||
      !['owner', 'coordinator', 'developer', 'reviewer', 'memory_reader'].includes(p.role) ||
      !p.projects.length ||
      (p.role !== 'owner' && p.projects.includes('*')) ||
      (['developer', 'reviewer'].includes(p.role) && !p.taskIds?.length) ||
      ((channel === 'mcp' || channel === 'agent') &&
        (p.projects.length !== 1 || p.projects.includes('*')))
    )
      throw new Error('invalid principal scope');
    const token = randomBytes(32).toString('base64url');
    writeFileSync(resolve(directory, 'tokens', p.id + '.token'), token + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    // identity and channel are fixed at issue time (design 1.2).
    return {
      ...p,
      identity: identityOf(p as Principal),
      channelClass: channelOf(p as Principal),
      generation: 0,
      tokenHash: hash(token),
    };
  });
  writeFileSync(path, JSON.stringify(records, null, 2), { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return records.map((p) => ({
    id: p.id,
    role: p.role,
    projects: p.projects,
    tokenFile: resolve(directory, 'tokens', p.id + '.token'),
  }));
}
export class Auth {
  constructor(readonly directory: string) {}
  principal(token: string): Principal {
    if (typeof token !== 'string' || !token || token.length > 200)
      throw new ApiError(401, 'authentication required');
    const digest = Buffer.from(hash(token));
    const records = JSON.parse(
      readFileSync(resolve(this.directory, 'auth.json'), 'utf8'),
    ) as Principal[];
    const found = records.find((p) => {
      const other = Buffer.from(p.tokenHash);
      return other.length === digest.length && timingSafeEqual(other, digest);
    });
    if (!found) throw new ApiError(401, 'invalid credential');
    return found;
  }
  current(principal: Principal) {
    const rows = JSON.parse(
      readFileSync(resolve(this.directory, 'auth.json'), 'utf8'),
    ) as Principal[];
    const found = rows.find((p) => p.id === principal.id && p.tokenHash === principal.tokenHash);
    if (!found) throw new ApiError(401, 'credential revoked');
    return found;
  }
  /** Re-read the exact human who opted in. A replacement credential cannot inherit an intent. */
  recoveryOwner(
    actor: { id: string; generation: number },
    projectId: string,
    taskId?: string,
  ): Principal | null {
    try {
      const rows = JSON.parse(
        readFileSync(resolve(this.directory, 'auth.json'), 'utf8'),
      ) as Principal[];
      const p = rows.find((row) => row.id === actor.id);
      return p &&
        (p.generation ?? 0) === actor.generation &&
        p.role === 'owner' &&
        identityOf(p) === 'user' &&
        channelOf(p) === 'local' &&
        hasProjectAccess(p, projectId) &&
        (!p.taskIds || (taskId !== undefined && p.taskIds.includes(taskId)))
        ? p
        : null;
    } catch {
      return null;
    }
  }
  /** Local human owner credential used for direct loopback browser sessions. */
  localOwner(): Principal | null {
    const rows = JSON.parse(
      readFileSync(resolve(this.directory, 'auth.json'), 'utf8'),
    ) as Principal[];
    return (
      rows.find(
        (p) => p.role === 'owner' && identityOf(p) === 'user' && channelOf(p) === 'local',
      ) ?? null
    );
  }
}
export function hasProjectAccess(p: Principal, projectId: string): boolean {
  return (p.role === 'owner' && p.projects.includes('*')) || p.projects.includes(projectId);
}
export function projectAccess(p: Principal, projectId: string) {
  if (!hasProjectAccess(p, projectId)) throw new ApiError(403, 'project access denied');
}
export function manage(p: Principal) {
  if (!['owner', 'coordinator'].includes(p.role))
    throw new ApiError(403, 'coordinator permission required');
}
export function owner(p: Principal) {
  if (p.role !== 'owner') throw new ApiError(403, 'owner permission required');
}
/** Token file of the local owner identity; CLI commands read it instead of taking a token argument. */
export function ownerTokenFile(directory: string) {
  const records = JSON.parse(readFileSync(resolve(directory, 'auth.json'), 'utf8')) as Principal[];
  const found = records.find((p) => p.role === 'owner');
  if (!found) throw new Error('no owner identity in auth.json');
  return resolve(directory, 'tokens', found.id + '.token');
}
/**
 * Replaces a credential's token and increments its generation (R15.5). Cookie sessions and open
 * links hold the old principal; `Auth.current` compares token hashes, so they stop working at once.
 * The token file is rewritten in place (0600); auth.json is replaced atomically.
 */
export function resetCredential(directory: string, principalId: string) {
  const path = resolve(directory, 'auth.json');
  const records = JSON.parse(readFileSync(path, 'utf8')) as Principal[];
  const found = records.find((p) => p.id === principalId);
  if (!found) throw new ApiError(404, 'credential missing');
  const token = randomBytes(32).toString('base64url');
  found.tokenHash = hash(token);
  found.generation = (found.generation ?? 0) + 1;
  const tmp = path + '.reset';
  writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  const tokenFile = resolve(directory, 'tokens', principalId + '.token');
  writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  renameSync(tmp, path);
  return { id: found.id, generation: found.generation, tokenFile };
}

export type ProjectMcpIdentity = 'coordinator' | 'user' | 'memory_reader';

/**
 * Issues per-project MCP credentials (`state/tokens/<identity>.<projectId>.token`) when a project
 * becomes active (R23.9, Task 15.1). Every issued credential binds `projects: [projectId]`.
 */
export function issueProjectMcpCredentials(
  directory: string,
  projectId: string,
  identities: readonly ProjectMcpIdentity[] = ['coordinator', 'user'],
) {
  if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) throw new Error('invalid project id');
  const authPath = resolve(directory, 'auth.json');
  const tokensDir = resolve(directory, 'tokens');
  mkdirSync(tokensDir, { recursive: true, mode: 0o700 });
  const records: Principal[] = existsSync(authPath)
    ? (JSON.parse(readFileSync(authPath, 'utf8')) as Principal[])
    : [];
  const issued: {
    id: string;
    identity: ProjectMcpIdentity;
    projectId: string;
    tokenFile: string;
  }[] = [];
  let dirty = false;
  for (const identity of identities) {
    const id = `${identity}.${projectId}`;
    const tokenFile = resolve(tokensDir, `${id}.token`);
    const existing = records.find((p) => p.id === id);
    if (existing) {
      if (
        channelOf(existing) !== 'mcp' ||
        existing.projects.length !== 1 ||
        existing.projects[0] !== projectId
      )
        throw new Error('conflicting principal scope for ' + id);
      issued.push({ id, identity, projectId, tokenFile });
      continue;
    }
    const role: Principal['role'] =
      identity === 'user' ? 'owner' : identity === 'coordinator' ? 'coordinator' : 'memory_reader';
    const token = randomBytes(32).toString('base64url');
    writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
    chmodSync(tokenFile, 0o600);
    records.push({
      id,
      role,
      projects: [projectId],
      identity,
      channelClass: 'mcp',
      generation: 0,
      tokenHash: hash(token),
    });
    issued.push({ id, identity, projectId, tokenFile });
    dirty = true;
  }
  if (dirty) {
    const tmp = `${authPath}.${process.pid}.mcp.tmp`;
    writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, authPath);
  }
  return issued;
}

/**
 * Revokes all non-local credentials scoped to `projectId` (`mcp` and `agent`) and deletes their
 * token files, leaving local credentials (`projects: ['*']`) and other projects' credentials intact.
 */
export function revokeProjectCredentials(directory: string, projectId: string): string[] {
  const authPath = resolve(directory, 'auth.json');
  if (!existsSync(authPath)) return [];
  const records = JSON.parse(readFileSync(authPath, 'utf8')) as Principal[];
  const kept: Principal[] = [];
  const revoked: string[] = [];
  for (const p of records) {
    const channel = channelOf(p);
    if (channel !== 'local' && p.projects.includes(projectId)) {
      revoked.push(p.id);
      rmSync(resolve(directory, 'tokens', p.id + '.token'), { force: true });
    } else {
      kept.push(p);
    }
  }
  if (revoked.length) {
    const tmp = `${authPath}.${process.pid}.revoke.tmp`;
    writeFileSync(tmp, JSON.stringify(kept, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, authPath);
  }
  return revoked;
}
