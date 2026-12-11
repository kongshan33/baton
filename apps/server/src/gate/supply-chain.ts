import { readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { hash } from '../domain/hash.js';
import { parseStructured } from './compatibility.js';
import { blobText, frozenManifest, type FrozenFile } from './change-inventory.js';

export interface LockedPackage {
  ecosystem: 'npm' | 'PyPI';
  name: string;
  version: string;
  digests: string[];
}
export interface PackageEvidence extends LockedPackage {
  license: string;
  vulnerabilities: string[];
}
export interface SupplySnapshot {
  format: 1;
  lockHash: string;
  checkedAt: string;
  source: 'OSV+registry';
  packages: PackageEvidence[];
}
export const supplyMaxAge = 24 * 60 * 60 * 1000;
export const snapshotPath = (state: string, project: string, lockHash: string) =>
  join(state, 'supply-reviews', hash(project), lockHash + '.json');
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const identity = (p: LockedPackage) =>
  JSON.stringify([p.ecosystem, p.name, p.version, p.digests.slice().sort()]);
// Both public origins are used by Baton projects. The collector independently verifies
// the artifact against metadata from registry.npmjs.org and never fetches the lock URL.
const publicNpmOrigins = new Set(['https://registry.npmjs.org', 'https://registry.npmmirror.com']);
const nameOK = /^(?:@[a-z\d._-]+\/)?[a-z\d][a-z\d._-]*$/i;

const npmSections = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;
const canonical = (v: unknown) =>
  JSON.stringify(v, (_, x) =>
    object(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x,
  );

function declarations(doc: Record<string, unknown>, npm: boolean) {
  const keys = npm
    ? [...npmSections, 'overrides', 'bundledDependencies', 'bundleDependencies', 'workspaces']
    : ['dependency-groups', 'build-system'];
  return Object.fromEntries([
    ...keys.map((k) => [k, doc[k]]),
    ...(!npm && object(doc.project)
      ? ['dependencies', 'optional-dependencies', 'dynamic'].map((k) => [
          k,
          doc.project && (doc.project as Record<string, unknown>)[k],
        ])
      : []),
    ...(!npm && object(doc.tool)
      ? ['uv', 'poetry', 'pdm'].map((k) => ['tool.' + k, (doc.tool as Record<string, unknown>)[k]])
      : []),
  ]);
}

function checkManifest(
  file: string,
  text: string,
  lock: FrozenFile,
  repo: string,
  before?: string,
) {
  const manifest = parseStructured(file, text),
    lockDoc = parseStructured(lock.file, blobText(repo, lock.newOid));
  if (!object(manifest) || !object(lockDoc)) throw new Error('invalid dependency manifest or lock');
  if (basename(file) === 'package.json') {
    const root = relative(dirname(lock.file), dirname(file));
    const entry = object(lockDoc.packages) ? lockDoc.packages[root] : undefined;
    if (
      !object(entry) ||
      npmSections.some((k) => canonical(manifest[k] ?? {}) !== canonical(entry[k] ?? {}))
    )
      throw new Error('manifest declarations differ from frozen npm lock');
  } else {
    const packages = Array.isArray(lockDoc.package) ? lockDoc.package : [];
    const local = packages.find(
      (p) =>
        object(p) && object(p.source) && (p.source.editable === '.' || p.source.virtual === '.'),
    );
    const normalize = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-');
    const project = object(manifest.project) ? manifest.project : {};
    if (
      !object(local) ||
      typeof project.name !== 'string' ||
      typeof local.name !== 'string' ||
      normalize(local.name) !== normalize(project.name)
    )
      throw new Error('missing local project in uv.lock');
    const names = new Set(
      packages
        .filter(
          (p) =>
            object(p) &&
            object(p.source) &&
            typeof p.source.registry === 'string' &&
            typeof p.name === 'string',
        )
        .map((p) => normalize(p.name)),
    );
    function checkList(list: unknown) {
      if (list === undefined) return;
      if (!Array.isArray(list)) throw new Error('invalid project dependency list');
      for (const spec of list) {
        if (
          object(spec) &&
          typeof spec['include-group'] === 'string' &&
          object(manifestGroups) &&
          Object.hasOwn(manifestGroups, spec['include-group'])
        )
          continue;
        const name =
          typeof spec === 'string' ? /^[A-Za-z0-9_.-]+/.exec(spec.trim())?.[0] : undefined;
        if (!name || !names.has(normalize(name)))
          throw new Error('project dependency absent from frozen uv.lock');
      }
    }
    const manifestGroups = manifest['dependency-groups'];
    if (
      Array.isArray(project.dynamic) &&
      project.dynamic.some((field) => field === 'dependencies' || field === 'optional-dependencies')
    )
      throw new Error('dynamic dependency declarations require a separate verified resolver');
    checkList(project.dependencies);
    if (before !== undefined) {
      const previous = before ? parseStructured(file, before) : {};
      if (!object(previous)) throw new Error('invalid baseline manifest');
      const build = manifest['build-system'];
      if (object(build) && canonical(build) !== canonical(previous['build-system']))
        checkList(build.requires);
      const oldTool = object(previous.tool) ? previous.tool : {},
        newTool = object(manifest.tool) ? manifest.tool : {};
      for (const name of ['uv', 'poetry', 'pdm'])
        if (canonical(oldTool[name]) !== canonical(newTool[name]))
          throw new Error(
            'changed tool-specific dependency configuration requires a separate verified resolver',
          );
    }
    for (const groups of [project['optional-dependencies'], manifestGroups]) {
      if (groups === undefined) continue;
      if (!object(groups)) throw new Error('invalid project dependency groups');
      for (const group of Object.values(groups)) checkList(group);
    }
  }
}

export function lockedPackages(file: string, text: string): LockedPackage[] {
  if (!['package-lock.json', 'uv.lock'].includes(basename(file)))
    throw new Error('unsupported dependency lock format');
  const doc = parseStructured(file, text);
  if (!object(doc)) throw new Error('invalid lockfile');
  const packages: LockedPackage[] = [];
  if (basename(file) === 'package-lock.json') {
    if (![2, 3].includes(Number(doc.lockfileVersion)) || !object(doc.packages))
      throw new Error('npm lockfile version 2 or 3 required');
    if (!object(doc.packages[''])) throw new Error('missing npm root lock entry');
    for (const [path, p] of Object.entries(doc.packages)) {
      if (path && path.split('/').some((part) => !part || part === '.' || part === '..'))
        throw new Error('invalid npm lock path');
      if (!object(p)) throw new Error('invalid npm lock entry');
      for (const section of path.includes('node_modules/') ? ['dependencies'] : npmSections) {
        if (p[section] === undefined) continue;
        if (!object(p[section])) throw new Error('invalid locked dependency section');
        for (const name of Object.keys(p[section])) {
          if (!nameOK.test(name)) throw new Error('invalid locked dependency name');
          let dir = path;
          while (!Object.hasOwn(doc.packages, join(dir, 'node_modules', name))) {
            if (!dir || dir === '.') throw new Error('missing locked package ' + name);
            dir = dirname(dir);
          }
        }
      }
      if (!path || !path.includes('node_modules/')) continue;
      if (p.link === true) {
        if (
          typeof p.resolved === 'string' &&
          !p.resolved.startsWith('/') &&
          !p.resolved.split('/').some((x) => x === '..' || x === 'node_modules') &&
          Object.hasOwn(doc.packages, p.resolved)
        )
          continue;
        throw new Error('unverified npm link');
      }
      const name = p.name ?? path.split('node_modules/').at(-1);
      if (
        typeof name !== 'string' ||
        !nameOK.test(name) ||
        typeof p.version !== 'string' ||
        typeof p.integrity !== 'string' ||
        !/^sha(?:256|384|512)-[a-zA-Z0-9+/]+=*$/.test(p.integrity) ||
        typeof p.resolved !== 'string' ||
        !publicNpmOrigins.has(new URL(p.resolved).origin)
      )
        throw new Error('npm package lacks verified public origin or integrity');
      packages.push({ ecosystem: 'npm', name, version: p.version, digests: [p.integrity] });
    }
  } else if (basename(file) === 'uv.lock') {
    if (!Array.isArray(doc.package)) throw new Error('invalid uv.lock package list');
    const localProjects = doc.package.filter(
      (p) =>
        object(p) && object(p.source) && (p.source.editable === '.' || p.source.virtual === '.'),
    );
    if (localProjects.length > 1) throw new Error('ambiguous local uv projects');
    const names = new Set(doc.package.map((p) => (object(p) ? p.name : null)));
    for (const p of doc.package)
      if (
        object(p) &&
        Array.isArray(p.dependencies) &&
        p.dependencies.some((d) => !object(d) || !names.has(d.name))
      )
        throw new Error('unresolved uv lock dependency');
    for (const p of doc.package) {
      if (!object(p) || !object(p.source)) throw new Error('invalid uv package');
      if (p.source.editable === '.' || p.source.virtual === '.') {
        if (Object.keys(p.source).length !== 1 || p.sdist || p.wheels)
          throw new Error('ambiguous local uv package origin');
        continue;
      }
      if (
        typeof p.source.registry !== 'string' ||
        new URL(p.source.registry).origin !== 'https://pypi.org' ||
        typeof p.name !== 'string' ||
        !nameOK.test(p.name) ||
        typeof p.version !== 'string'
      )
        throw new Error('unsupported uv package origin');
      const artifacts = [
        ...(p.sdist ? [p.sdist] : []),
        ...(Array.isArray(p.wheels) ? p.wheels : []),
      ];
      if (
        !artifacts.length ||
        !artifacts.every(
          (a) => object(a) && typeof a.hash === 'string' && /^sha256:[a-f0-9]{64}$/.test(a.hash),
        )
      )
        throw new Error('uv package lacks pinned artifact hashes');
      packages.push({
        ecosystem: 'PyPI',
        name: p.name,
        version: p.version,
        digests: [...new Set(artifacts.map((a) => (a as { hash: string }).hash))].sort(),
      });
    }
  } else throw new Error('unsupported dependency lock format');
  return [...new Map(packages.map((p) => [identity(p), p])).values()];
}
export function isDependencyFile(file: string) {
  return /(?:^|\/)(?:package\.json|pyproject\.toml|package-lock\.json|uv\.lock|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json|Pipfile(?:\.lock)?|poetry\.lock|pdm\.lock|Cargo\.(?:toml|lock)|go\.(?:mod|sum)|Gemfile(?:\.lock)?|composer\.(?:json|lock)|requirements[^/]*\.txt)$/.test(
    file,
  );
}
export function inspectSupply(
  repo: string,
  changes: FrozenFile[],
  state: string,
  project: string,
  allowed: readonly string[],
  now: number,
  tree?: string,
) {
  let policyRejected = false;
  const problems: string[] = [],
    receipts: { file: string; digest: string; checkedAt: string; packages: number }[] = [];
  for (const f of changes.filter((f) => isDependencyFile(f.file))) {
    try {
      const name = basename(f.file),
        before = blobText(repo, f.oldOid),
        after = blobText(repo, f.newOid);
      if (name === 'package.json' || name === 'pyproject.toml') {
        const npm = name === 'package.json';
        const read = (s: string) => {
          const doc = s ? parseStructured(f.file, s) : {};
          if (!object(doc)) throw new Error('invalid dependency manifest');
          return declarations(doc, npm);
        };
        if (canonical(read(before)) !== canonical(read(after))) {
          const lock = changes
            .filter(
              (c) =>
                basename(c.file) === (npm ? 'package-lock.json' : 'uv.lock') &&
                !/^0+$/.test(c.newOid) &&
                !relative(dirname(c.file), dirname(f.file)).startsWith('..'),
            )
            .sort((a, b) => b.file.length - a.file.length)[0];
          if (!lock) throw new Error('dependency declaration changed without a reviewed lockfile');
          if (after) checkManifest(f.file, after, lock, repo, before);
        }
        continue;
      }
      if (!after) {
        problems.push(f.file + ' · dependency lock removed');
        continue;
      }
      // A newly declared direct dependency can already exist in the transitive lock.
      const packages = lockedPackages(f.file, after);
      if (tree) {
        const lockDoc = parseStructured(f.file, after);
        const roots =
          name === 'package-lock.json' && object(lockDoc) && object(lockDoc.packages)
            ? Object.keys(lockDoc.packages).filter(
                (path) => !path.split('/').includes('node_modules'),
              )
            : [''];
        for (const root of roots) {
          const path = join(
            dirname(f.file),
            root,
            name === 'package-lock.json' ? 'package.json' : 'pyproject.toml',
          );
          const manifest = frozenManifest(repo, tree, path);
          if (manifest !== undefined) checkManifest(path, manifest, f, repo);
          else if (
            root ||
            (name === 'uv.lock' &&
              object(lockDoc) &&
              Array.isArray(lockDoc.package) &&
              lockDoc.package.some(
                (p) =>
                  object(p) &&
                  object(p.source) &&
                  (p.source.editable === '.' || p.source.virtual === '.'),
              ))
          )
            throw new Error('missing manifest for local locked project');
        }
      }
      if (!packages.length) continue;
      const lockHash = hash(after);
      let raw: string;
      try {
        raw = readFileSync(snapshotPath(state, project, lockHash), 'utf8');
      } catch {
        throw new Error(
          'missing host OSV and registry license evidence; run the supply-review command for this frozen lockfile',
        );
      }
      const snap: SupplySnapshot = JSON.parse(raw),
        checked = Date.parse(snap.checkedAt);
      if (
        snap.format !== 1 ||
        snap.source !== 'OSV+registry' ||
        snap.lockHash !== lockHash ||
        !Number.isFinite(checked) ||
        checked > now ||
        now - checked >= supplyMaxAge ||
        !Array.isArray(snap.packages)
      )
        throw new Error('invalid or expired host supply evidence');
      for (const p of packages) {
        const matches = snap.packages.filter((v) => identity(v) === identity(p));
        const e = matches[0],
          label = f.file + ' · ' + p.name + '@' + p.version;
        if (
          matches.length !== 1 ||
          !Array.isArray(e?.vulnerabilities) ||
          !e.vulnerabilities.every((id) => typeof id === 'string' && !!id)
        )
          problems.push(label + ' · missing exact package evidence');
        else {
          if (e.vulnerabilities.length || !e.license || !allowed.includes(e.license))
            policyRejected = true;
          if (e.vulnerabilities.length)
            problems.push(label + ' · vulnerability ' + e.vulnerabilities.slice(0, 5).join(', '));
          if (!e.license || !allowed.includes(e.license))
            problems.push(
              label + ' · license outside approved policy (' + (e.license || 'unknown') + ')',
            );
        }
      }
      receipts.push({
        file: f.file,
        digest: hash(raw),
        checkedAt: snap.checkedAt,
        packages: packages.length,
      });
    } catch (e) {
      problems.push(
        f.file +
          ' · ' +
          (e instanceof SyntaxError ? 'unreadable dependency evidence' : (e as Error).message),
      );
    }
  }
  return { problems, receipts, policyRejected };
}
