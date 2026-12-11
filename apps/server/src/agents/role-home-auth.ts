import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CapabilityObservation, Integration } from '../domain/types.js';

export const ROLE_HOME_AUTH_ERROR = 'RuntimeError:authentication required for role HOME';

export function qaHome(config: Integration, serviceDirectory: string) {
  const slots = resolve(serviceDirectory, 'native/role-homes');
  return config.kind === 'acp' && basename(config.command[0]) === 'agy'
    ? join(slots, 'qa_author')
    : join(slots, 'by-integration', config.id, 'qa_author');
}

/** Older workers recorded this session/new error as unknown. Confirm it against the linked native job. */
export function legacyDeveloperHomeAuth(config: Integration, obs: CapabilityObservation) {
  const step = obs.certification;
  if (
    step?.role !== 'developer' ||
    step.stage !== 'author_run' ||
    step.actorIntegrationId !== config.id ||
    config.kind !== 'acp' ||
    basename(config.command[0]) !== 'agy'
  )
    return false;
  const match = /^(.+)#run:([a-f0-9-]{36})$/.exec(obs.evidenceRef);
  const root = resolve('work/p0/certify', config.id);
  if (!match || dirname(match[1]) !== root || !/^\d+-[a-zA-Z0-9]+$/.test(basename(match[1])))
    return false;
  let db: DatabaseSync | undefined;
  try {
    const file = join(match[1], 'native/native.sqlite');
    if (realpathSync(file) !== join(realpathSync(root), basename(match[1]), 'native/native.sqlite'))
      return false;
    db = new DatabaseSync(file, { readOnly: true });
    return !!db
      .prepare(
        `SELECT 1 FROM jobs WHERE id=?
      AND json_extract(doc,'$.config.id')=? AND json_extract(doc,'$.config.fingerprint')=?
      AND json_extract(doc,'$.role')='developer' AND json_extract(doc,'$.state')='stopped'
      AND json_extract(doc,'$.cleanup.quiescent')=1 AND json_extract(doc,'$.error')=?`,
      )
      .get(match[2], config.id, obs.envFingerprint, ROLE_HOME_AUTH_ERROR);
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
