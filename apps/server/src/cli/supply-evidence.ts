import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import {
  lockedPackages,
  snapshotPath,
  type LockedPackage,
  type PackageEvidence,
  type SupplySnapshot,
} from '../gate/supply-chain.js';
import { hash } from '../domain/hash.js';

async function metadata(url: string, request: RequestInit, transport: typeof fetch) {
  const r = await transport(url, {
    ...request,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('upstream package metadata unavailable (HTTP ' + r.status + ')');
  return r.json();
}
export async function inspectPublicPackage(
  p: LockedPackage,
  transport = fetch,
): Promise<PackageEvidence> {
  const ids = new Set<string>(),
    tokens = new Set<string>();
  let token: unknown;
  do {
    const data = await metadata(
      'https://api.osv.dev/v1/query',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          package: { ecosystem: p.ecosystem, name: p.name },
          version: p.version,
          ...(token ? { page_token: token } : {}),
        }),
      },
      transport,
    );
    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      ('vulns' in data && !Array.isArray(data.vulns)) ||
      'error' in data
    )
      throw new Error('invalid advisory response');
    for (const v of data.vulns ?? []) {
      if (!v || typeof v.id !== 'string' || !v.id) throw new Error('invalid advisory');
      if (!v.withdrawn) ids.add(v.id);
    }
    token = data.next_page_token;
    if (token) {
      if (typeof token !== 'string' || tokens.has(token) || tokens.size >= 100)
        throw new Error('incomplete advisory pagination');
      tokens.add(token);
    }
  } while (token);
  const name = encodeURIComponent(p.name),
    version = encodeURIComponent(p.version);
  const info = await metadata(
    p.ecosystem === 'npm'
      ? 'https://registry.npmjs.org/' + name + '/' + version
      : 'https://pypi.org/pypi/' + name + '/' + version + '/json',
    {},
    transport,
  );
  const npm = p.ecosystem === 'npm',
    pkg = npm ? info : info.info;
  const normalize = (n: string) => (npm ? n : n.toLowerCase().replace(/[-_.]+/g, '-'));
  if (
    !pkg ||
    typeof pkg.name !== 'string' ||
    normalize(pkg.name) !== normalize(p.name) ||
    pkg.version !== p.version
  )
    throw new Error('registry identity mismatch');
  const digests = npm
    ? [pkg.dist?.integrity]
    : (info.urls ?? []).map(
        (u: { digests?: { sha256?: string } }) => 'sha256:' + u.digests?.sha256,
      );
  if (!p.digests.length || !p.digests.every((d) => digests.includes(d)))
    throw new Error('registry artifact digest mismatch');
  const license = pkg.license_expression ?? pkg.license;
  return {
    ...p,
    license: typeof license === 'string' && license.length <= 200 ? license.trim() : '',
    vulnerabilities: [...ids].sort(),
  };
}
export async function refreshSupply(
  state: string,
  project: string,
  file: string,
  lock: string,
  transport = fetch,
) {
  const packages = lockedPackages(file, lock),
    start = new Date().toISOString();
  const evidence: PackageEvidence[] = [];
  for (const p of packages) evidence.push(await inspectPublicPackage(p, transport));
  const snapshot: SupplySnapshot = {
    format: 1,
    source: 'OSV+registry',
    lockHash: hash(lock),
    checkedAt: start,
    packages: evidence,
  };
  const target = snapshotPath(state, project, snapshot.lockHash),
    temp = target + '.' + randomUUID();
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(
      temp,
      JSON.stringify(
        { ...snapshot, authorization: { project, file, requestedAt: start, network: true } },
        null,
        2,
      ),
      { flag: 'wx', mode: 0o600 },
    );
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  return { digest: snapshot.lockHash, checkedPackages: evidence.length };
}
