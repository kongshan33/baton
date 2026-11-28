// Required-check detection (design 15.1). detectNode, detectPython and detectProject are pure;
// detectRevision reads their inputs from a git revision (never the working directory).
//
// Decisions not spelled out in 15.1 (task 16.1):
// - Workspaces. Only the root package.json's scripts become entries. `npm run <s>` with `-w <name|dir>`,
//   `--workspace[=]<name|dir>`, `--workspaces`/`-ws` (in the root `workspaces` order, each glob's
//   matches in code-point order), `--if-present` and `--include-workspace-root` expands into the
//   workspace package's script (with its pre/post), run in that directory. The resolved command
//   renders such a run as `(cd <dir> && …)` so `/bin/sh -c` executes it from the repository root.
//   pnpm `-r`/`--filter` and `yarn workspace` are not expanded (parsed = false).
// - pre/post. The entry script itself also gets its existing pre<s>/post<s>, because the gate runs
//   the resolved command instead of `npm run <s>` (DD-14) and must run what npm would.
// - npx. Any `npx` prefix (not only `npx --no-install`) is stripped: checks run offline with
//   node_modules/.bin on PATH, so npx can only resolve local binaries anyway.
// - Watch. A segment with its tool's watch flag (`tsc -w`, `vite build --watch`, `jest --watchAll`, …)
//   is a launcher, since it never exits on its own.
// - `node -e/-p/--eval/--print` is unknown (not a launcher): it runs inline code, not an entry file.
// - pyproject task strings are classified with the same tool table, without cross-task expansion.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hash } from '../domain/hash.js';
import type {
  CheckCandidate,
  Detection,
  Excluded,
  ReportFormat,
  Skipped,
  Use,
} from '../domain/check-verdict.js';
import { stackDefaults, type PyprojectDoc } from './defaults.js';

export type {
  CheckCandidate,
  Detection,
  Excluded,
  InfraReason,
  ReportFormat,
  Skipped,
  Source,
  Use,
} from '../domain/check-verdict.js';
export type { PyprojectDoc } from './defaults.js';

export interface DetectOptions {
  /** Executable names from the Capability_Registry; claude, codex and dsh are always added. */
  harnessExecutables: string[];
}
export interface NodeDetectOptions extends DetectOptions {
  /** Workspace manifests keyed by repository path (`apps/server/package.json`). */
  manifests?: Record<string, string>;
}
export interface ProjectDetectOptions extends DetectOptions {
  /** Parsed pyproject.toml (`manifests['pyproject.toml']` is only hashed). */
  pyproject?: PyprojectDoc | null;
}

const ALWAYS_HARNESS = ['claude', 'codex', 'dsh'];
const MAX_DEPTH = 8;

// ---- ordering and digests ----

export function compareCodePoints(a: string, b: string) {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}
const byKey = <T extends { key: string }>(items: T[]) =>
  [...items].sort((a, b) => compareCodePoints(a.key, b.key));
const USE_ORDER: Use[] = ['test', 'typecheck', 'lint', 'build'];
const sortUses = (uses: Iterable<Use>) =>
  [...new Set(uses)].sort((a, b) => compareCodePoints(a, b));

export function manifestDigest(manifests: Record<string, string>) {
  const entries = Object.keys(manifests)
    .sort(compareCodePoints)
    .map((k) => [k, manifests[k]]);
  return hash(JSON.stringify(entries));
}

// ---- restricted shell syntax ----

interface Word {
  value: string;
  raw: string;
}
interface Seg {
  cwd: string; // repository-relative directory, '' for the root
  words: Word[];
}

/** Words joined by `&&`; null for anything else (15.1 step 1). */
export function parseShell(text: string): Word[][] | null {
  const segs: Word[][] = [];
  let seg: Word[] = [];
  let value = '';
  let start = -1;
  const end = (i: number) => {
    if (start >= 0) seg.push({ value, raw: text.slice(start, i) });
    value = '';
    start = -1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === ' ' || c === '\t') {
      end(i);
      continue;
    }
    if (c === '&') {
      if (text[i + 1] !== '&') return null;
      end(i);
      if (seg.length === 0) return null;
      segs.push(seg);
      seg = [];
      i++;
      continue;
    }
    if ('|;<>()`$\n\r'.includes(c)) return null;
    if (c === '#' && start < 0) return null;
    if (start < 0) start = i;
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) return null;
      value += text.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        const d = text[j]!;
        if (d === '$' || d === '`') return null;
        if (d === '\\' && '"\\$`'.includes(text[j + 1] ?? '')) {
          value += text[j + 1];
          j++;
        } else value += d;
      }
      if (j >= text.length) return null;
      i = j;
    } else if (c === '\\') {
      const next = text[i + 1];
      if (next === undefined || next === '\n') return null;
      value += next;
      i++;
    } else value += c;
  }
  end(text.length);
  if (seg.length === 0) return null;
  segs.push(seg);
  for (const s of segs) if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(s[0]!.raw)) return null;
  return segs;
}

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
const quote = (s: string) => (SAFE_WORD.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

function renderSegments(segs: Seg[]) {
  const parts: string[] = [];
  for (let i = 0; i < segs.length; ) {
    const cwd = segs[i]!.cwd;
    let j = i;
    while (j < segs.length && segs[j]!.cwd === cwd) j++;
    const text = segs
      .slice(i, j)
      .map((s) => s.words.map((w) => w.raw).join(' '))
      .join(' && ');
    parts.push(cwd === '' ? text : `(cd ${quote(cwd)} && ${text})`);
    i = j;
  }
  return parts.join(' && ');
}

// ---- package model and expansion (15.1 step 2) ----

interface Pkg {
  dir: string;
  name?: string;
  scripts: Record<string, unknown>;
}

function parsePackage(text: string, dir: string): Pkg & { raw: Record<string, unknown> } {
  const raw = JSON.parse(text) as unknown;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error(`${dir === '' ? '' : `${dir}/`}package.json is not a JSON object`);
  const o = raw as Record<string, unknown>;
  const scripts =
    o.scripts && typeof o.scripts === 'object' && !Array.isArray(o.scripts)
      ? (o.scripts as Record<string, unknown>)
      : {};
  return { dir, name: typeof o.name === 'string' ? o.name : undefined, scripts, raw: o };
}

function globRegex(pattern: string) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '*' && pattern[i + 1] === '*') {
      re += '.*';
      i++;
      if (pattern[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const normDir = (p: string) => {
  const n = posix.normalize(p.replace(/^\.\//, '')).replace(/\/+$/, '');
  return n === '.' ? '' : n;
};

function workspaceDirs(root: Record<string, unknown>, files: string[]): string[] {
  const spec = Array.isArray(root.workspaces)
    ? root.workspaces
    : root.workspaces && typeof root.workspaces === 'object'
      ? (root.workspaces as { packages?: unknown }).packages
      : undefined;
  if (!Array.isArray(spec)) return [];
  const pkgDirs = files
    .filter((f) => f.endsWith('/package.json') && !f.split('/').includes('node_modules'))
    .map((f) => f.slice(0, -'/package.json'.length))
    .sort(compareCodePoints);
  const out: string[] = [];
  for (const pattern of spec) {
    if (typeof pattern !== 'string') continue;
    const re = globRegex(normDir(pattern));
    for (const d of pkgDirs) if (re.test(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

interface Ctx {
  root: Pkg;
  workspaces: Pkg[];
}

const NPM_FLAGS_PLAIN = new Set(['--if-present', '--silent', '-s', '--workspaces', '-ws']);
const NPM_FLAGS_PLAIN_ROOT = '--include-workspace-root';
const PNPM_BUILTINS = new Set([
  'add', 'audit', 'bin', 'create', 'dedupe', 'dlx', 'exec', 'i', 'import', 'install', 'link', 'list',
  'ls', 'outdated', 'pack', 'prune', 'publish', 'rebuild', 'remove', 'rm', 'root', 'setup', 'store',
  'un', 'uninstall', 'unlink', 'up', 'update', 'why',
]); // prettier-ignore
const YARN_BUILTINS = new Set([
  'add', 'bin', 'cache', 'config', 'dlx', 'exec', 'info', 'init', 'install', 'link', 'node', 'pack',
  'plugin', 'remove', 'set', 'unlink', 'up', 'upgrade', 'why', 'workspace', 'workspaces',
]); // prettier-ignore

class Unparsed extends Error {}

function scriptSegments(
  ctx: Ctx,
  pkg: Pkg,
  name: string,
  args: Word[],
  prePost: boolean,
  stack: string[],
): Seg[] {
  const id = `${pkg.dir}\0${name}`;
  if (stack.includes(id) || stack.length >= MAX_DEPTH) throw new Unparsed();
  const run = (n: string, extra: Word[]) => {
    const text = pkg.scripts[n];
    if (typeof text !== 'string') throw new Unparsed();
    const parsed = parseShell(text);
    if (!parsed) throw new Unparsed();
    const segs: Seg[] = [];
    parsed.forEach((words, i) => {
      const w = i === parsed.length - 1 ? [...words, ...extra] : words;
      segs.push(...expandSegment(ctx, pkg, { cwd: pkg.dir, words: w }, [...stack, id]));
    });
    return segs;
  };
  const out: Seg[] = [];
  if (prePost && typeof pkg.scripts[`pre${name}`] === 'string') out.push(...run(`pre${name}`, []));
  out.push(...run(name, args));
  if (prePost && typeof pkg.scripts[`post${name}`] === 'string')
    out.push(...run(`post${name}`, []));
  return out;
}

function expandSegment(ctx: Ctx, pkg: Pkg, seg: Seg, stack: string[]): Seg[] {
  const v = seg.words.map((w) => w.value);
  const exe = posix.basename(v[0] ?? '');
  if (exe === 'npm') return expandNpm(ctx, pkg, seg, stack);
  if (exe === 'pnpm' || exe === 'yarn') {
    let i = 1;
    if (v[i] === 'run' || v[i] === 'run-script') i++;
    else if (v[i] === undefined || (exe === 'pnpm' ? PNPM_BUILTINS : YARN_BUILTINS).has(v[i]!))
      return [seg];
    const script = v[i];
    if (script === undefined || script.startsWith('-')) throw new Unparsed();
    if (typeof pkg.scripts[script] !== 'string') {
      if (i === 1) return [seg]; // `pnpm tsc`: a binary, not a script reference
      throw new Unparsed();
    }
    let rest = seg.words.slice(i + 1);
    if (rest[0]?.value === '--') rest = rest.slice(1);
    return scriptSegments(ctx, pkg, script, rest, false, stack);
  }
  return [seg];
}

function expandNpm(ctx: Ctx, pkg: Pkg, seg: Seg, stack: string[]): Seg[] {
  const words = seg.words;
  const cmd = words[1]?.value;
  let i: number;
  let script: string;
  if (cmd === 'run' || cmd === 'run-script') {
    const s = words[2]?.value;
    if (s === undefined || s.startsWith('-')) throw new Unparsed();
    script = s;
    i = 3;
  } else if (cmd === 'test') {
    script = 'test';
    i = 2;
  } else return [seg];
  const targets: string[] = [];
  let all = false;
  let includeRoot = false;
  let ifPresent = false;
  const args: Word[] = [];
  for (; i < words.length; i++) {
    const w = words[i]!.value;
    if (w === '--') {
      args.push(...words.slice(i + 1));
      break;
    }
    if (w === '-w' || w === '--workspace') {
      const t = words[++i]?.value;
      if (t === undefined) throw new Unparsed();
      targets.push(t);
    } else if (w.startsWith('--workspace=')) targets.push(w.slice('--workspace='.length));
    else if (w === '--workspaces' || w === '-ws') all = true;
    else if (w === NPM_FLAGS_PLAIN_ROOT) includeRoot = true;
    else if (w === '--if-present') ifPresent = true;
    else if (NPM_FLAGS_PLAIN.has(w)) continue;
    else if (w.startsWith('-')) throw new Unparsed();
    else args.push(words[i]!);
  }
  let pkgs: Pkg[];
  if (targets.length === 0 && !all) pkgs = [pkg];
  else {
    pkgs = includeRoot ? [ctx.root] : [];
    if (all) pkgs.push(...ctx.workspaces);
    for (const t of targets) {
      const found = ctx.workspaces.find((w) => w.name === t || w.dir === normDir(t));
      if (!found) throw new Unparsed();
      if (!pkgs.includes(found)) pkgs.push(found);
    }
  }
  const out: Seg[] = [];
  for (const p of pkgs) {
    if (typeof p.scripts[script] !== 'string') {
      if (ifPresent) continue;
      throw new Unparsed();
    }
    out.push(...scriptSegments(ctx, p, script, args, true, stack));
  }
  return out;
}

// ---- segment classification (15.1 step 3) ----

type Kind = Use | 'write' | 'launcher' | 'unknown';
interface Classified {
  kind: Kind;
  tool: string; // e.g. 'node --test', 'vitest', 'tsc', or 'exe:<basename>' for unknown
  exe: string; // basename of the executable after prefix stripping
  args: string[]; // words after the tool (and its subcommand)
  entries: string[]; // entry files and test file arguments, for the live rule
}

const has = (args: string[], ...flags: string[]) =>
  args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));

/** Option flags taking a separate value, per tool family. */
const VALUED: Record<string, string[]> = {
  node: [
    '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern',
    '--test-concurrency', '--test-timeout', '--test-shard', '--import', '-r', '--require', '--loader',
    '--experimental-loader', '--conditions', '-C',
  ],
  tsc: ['-p', '--project', '--outDir', '--rootDir', '--target', '--module', '--tsBuildInfoFile'],
  prettier: ['--config', '--ignore-path', '--log-level', '--plugin', '--parser'],
  eslint: ['-c', '--config', '-f', '--format', '--ext', '--ignore-path', '--rule', '--max-warnings', '-o', '--output-file'],
  vitest: ['-c', '--config', '--project', '-t', '--testNamePattern', '--reporter', '--outputFile', '--root', '-r', '--dir', '--shard', '--environment', '--mode'],
  jest: ['-c', '--config', '-t', '--testNamePattern', '--reporters', '--selectProjects', '--shard'],
  mocha: ['--reporter', '-R', '-g', '--grep', '-r', '--require', '--config', '--timeout', '-t'],
  pytest: ['-k', '-m', '-c', '--rootdir', '-p', '--junitxml', '--junit-xml', '-n'],
  ruff: ['--config', '--select', '--ignore', '--output-format', '--target-version', '--extend-select'],
  mypy: ['--config-file', '-p', '--package', '-m', '--module', '--python-version'],
  playwright: ['-c', '--config', '--project', '--reporter', '-g', '--grep', '--shard'],
}; // prettier-ignore
const REPORTER: Record<string, string[]> = {
  node: ['--test-reporter', '--test-reporter-destination'],
  vitest: ['--reporter', '--outputFile'],
  jest: ['--reporters'],
  mocha: ['--reporter', '-R', '--reporter-option', '--reporter-options'],
  pytest: ['--junitxml', '--junit-xml'],
  playwright: ['--reporter'],
};
const familyOf = (tool: string) =>
  tool
    .split(' ')[0]!
    .replace(/^vue-/, '')
    .replace(/^python$/, '');

interface SplitArgs {
  options: string[];
  positional: string[];
}
function splitArgs(family: string, args: string[]): SplitArgs {
  const valued = new Set(VALUED[family] ?? []);
  const options: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('-') && a !== '-') {
      if (valued.has(a) && i + 1 < args.length) options.push(`${a}=${args[++i]}`);
      else options.push(a);
    } else positional.push(a);
  }
  return { options, positional };
}

const WATCH: Record<string, string[]> = {
  tsc: ['-w', '--watch'],
  'vue-tsc': ['-w', '--watch'],
  'vite build': ['-w', '--watch'],
  rollup: ['-w', '--watch'],
  webpack: ['-w', '--watch'],
  esbuild: ['--watch'],
  tsup: ['-w', '--watch'],
  'node --test': ['--watch'],
  vitest: ['-w', '--watch'],
  jest: ['--watch', '--watchAll'],
  mocha: ['-w', '--watch'],
  ava: ['-w', '--watch'],
};

const PY = /^python(?:\d+(?:\.\d+)?)?$/;

function classify(seg: Seg): Classified {
  let v = seg.words.map((w) => w.value);
  if (posix.basename(v[0] ?? '') === 'npx') {
    v = v.slice(1);
    while (v[0] === '--no-install' || v[0] === '--no') v = v.slice(1);
  }
  if (v[0] !== undefined)
    v = [v[0].replace(/^(?:\.\/)?(?:.*\/)?node_modules\/\.bin\//, ''), ...v.slice(1)];
  let exe = posix.basename(v[0] ?? '');
  let rest = v.slice(1);
  const out = (kind: Kind, tool: string, args: string[], entries: string[] = []): Classified => {
    if (WATCH[tool] && has(args, ...WATCH[tool]!)) kind = 'launcher';
    return { kind, tool, exe, args, entries };
  };
  const unknown = () => out('unknown', `exe:${exe}`, rest);
  if (PY.test(exe) && rest[0] === '-m' && rest[1] !== undefined) {
    exe = rest[1];
    rest = rest.slice(2);
    if (!['pytest', 'mypy', 'ruff', 'black', 'isort'].includes(exe)) return unknown();
  }
  const sub = rest[0];
  const after = rest.slice(1);
  switch (exe) {
    case 'tsc':
      return out(has(rest, '--noEmit') ? 'typecheck' : 'build', 'tsc', rest);
    case 'vue-tsc':
      return has(rest, '--noEmit') ? out('typecheck', 'vue-tsc', rest) : unknown();
    case 'vite':
      if (sub === 'build') return out('build', 'vite build', after);
      if (sub === undefined || sub.startsWith('-') || ['dev', 'serve', 'preview'].includes(sub))
        return out('launcher', 'vite', rest);
      return unknown();
    case 'webpack':
      if (sub === 'serve') return out('launcher', 'webpack serve', after);
      return out('build', 'webpack', rest);
    case 'rollup':
    case 'esbuild':
    case 'tsup':
      return out('build', exe, rest);
    case 'next':
      if (sub === 'build') return out('build', 'next build', after);
      if (sub === 'dev' || sub === 'start') return out('launcher', `next ${sub}`, after);
      return unknown();
    case 'eslint':
      return out(has(rest, '--fix') ? 'write' : 'lint', 'eslint', rest);
    case 'prettier':
      if (has(rest, '--write', '-w')) return out('write', 'prettier', rest);
      if (has(rest, '--check', '-c', '--list-different', '-l'))
        return out('lint', 'prettier', rest);
      return unknown();
    case 'biome': {
      const writes = has(after, '--write', '--apply', '--apply-unsafe', '--fix');
      if (sub === 'check' || sub === 'ci' || sub === 'lint')
        return out(writes ? 'write' : 'lint', `biome ${sub}`, after);
      if (sub === 'format') return out(writes ? 'write' : 'lint', 'biome format', after);
      return unknown();
    }
    case 'stylelint':
      return out(has(rest, '--fix') ? 'write' : 'lint', 'stylelint', rest);
    case 'node': {
      if (has(rest, '-e', '--eval', '-p', '--print', '-c', '--check')) return unknown();
      const { positional } = splitArgs('node', rest);
      if (has(rest, '--test')) return out('test', 'node --test', rest, positional);
      return positional.length > 0
        ? out('launcher', 'node', rest, positional.slice(0, 1))
        : unknown();
    }
    case 'vitest':
      if (sub === 'run') return out('test', 'vitest', after, splitArgs('vitest', after).positional);
      if (sub === 'watch' || sub === 'dev') return out('launcher', 'vitest', after);
      if (sub !== undefined && !sub.startsWith('-') && ['bench', 'init', 'list'].includes(sub))
        return unknown();
      return out('test', 'vitest', rest, splitArgs('vitest', rest).positional);
    case 'jest':
    case 'mocha':
    case 'ava':
      return out('test', exe, rest, splitArgs(exe, rest).positional);
    case 'playwright':
      return sub === 'test'
        ? out('test', 'playwright', after, splitArgs('playwright', after).positional)
        : unknown();
    case 'pytest':
    case 'py.test':
      return out('test', 'pytest', rest, splitArgs('pytest', rest).positional);
    case 'mypy':
      return out('typecheck', 'mypy', rest);
    case 'ruff':
      if (sub === 'check') return out(has(after, '--fix') ? 'write' : 'lint', 'ruff check', after);
      if (sub === 'format')
        return out(has(after, '--check', '--diff') ? 'lint' : 'write', 'ruff format', after);
      return unknown();
    case 'black':
      return out(has(rest, '--check', '--diff') ? 'lint' : 'write', 'black', rest);
    case 'isort':
      return out(
        has(rest, '--check-only', '--check', '-c', '--diff') ? 'lint' : 'write',
        'isort',
        rest,
      );
    case 'tsx':
    case 'ts-node':
    case 'ts-node-dev':
    case 'nodemon': {
      const { positional } = splitArgs('node', rest);
      return out('launcher', exe, rest, positional.slice(0, 1));
    }
    default:
      if (PY.test(exe)) {
        if (rest[0] === '-c') return unknown();
        const first = rest.find((a) => !a.startsWith('-'));
        return first ? out('launcher', 'python', rest, [first]) : unknown();
      }
      return unknown();
  }
}

// ---- per-script analysis (15.1 steps 4–7) ----

const nameTokens = (name: string) =>
  name
    .toLowerCase()
    .split(/[:\-_.]/)
    .filter(Boolean);
const pathTokens = (p: string) =>
  p
    .toLowerCase()
    .split(/[/:\-_.]/)
    .filter(Boolean);
const LIFECYCLE = new Set([
  'preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare',
  'prepublishOnly', 'prepack', 'postpack', 'publish', 'postpublish', 'preversion', 'version',
  'postversion', 'dependencies', 'preuninstall', 'uninstall', 'postuninstall',
]); // prettier-ignore
const LAUNCHER_NAMES = new Set(['start', 'dev', 'serve', 'preview', 'watch']);

interface Entry {
  key: string;
  name: string;
  command: string;
  source: 'package_json' | 'pyproject';
  /** null when the command is outside the restricted syntax or its expansion failed. */
  segs: { seg: Seg; c: Classified }[] | null;
  resolvedCommand: string;
  /** Extra pytest options from configuration (addopts), for junit detection. */
  pytestAddopts?: string[];
}

type Outcome =
  | { type: 'candidate'; candidate: CheckCandidate; entry: Entry }
  | { type: 'excluded'; excluded: Excluded }
  | { type: 'skipped'; skipped: Skipped };

function nameUse(tokens: string[]): Use | null {
  if (tokens.some((t) => t === 'test' || t === 'spec')) return 'test';
  if (tokens.some((t) => ['typecheck', 'types', 'tsc'].includes(t))) return 'typecheck';
  if (tokens.includes('lint')) return 'lint';
  if (tokens.some((t) => t === 'build' || t === 'compile')) return 'build';
  return null;
}

function rawWords(text: string) {
  return text.split(/[\s'"`;|&()<>$]+/).filter(Boolean);
}

function analyze(entry: Entry, harness: Set<string>): Outcome {
  const tokens = nameTokens(entry.name);
  const segs = entry.segs;
  const kinds = segs ? segs.map((s) => s.c.kind) : [];
  const skip = (reason: Skipped['reason']): Outcome => ({
    type: 'skipped',
    skipped: { key: entry.key, command: entry.command, reason },
  });
  // Step 4: writes files.
  const writingName = tokens.some((t) => t === 'format' || t === 'fmt' || t === 'fix');
  if (
    kinds.includes('write') ||
    (writingName && !kinds.includes('lint') && !kinds.includes('test'))
  )
    return skip('writes_files');
  // Step 5: live agents or quota.
  const hits: string[] = [];
  for (const t of ['live', 'real']) if (tokens.includes(t)) hits.push(`script name token "${t}"`);
  if (segs) {
    for (const { c } of segs) {
      for (const e of c.entries)
        if (pathTokens(e).includes('live')) hits.push(`entry file ${e} contains "live"`);
      if (harness.has(c.exe)) hits.push(`invokes harness executable ${c.exe}`);
    }
  } else {
    for (const w of rawWords(entry.command)) {
      const base = posix.basename(w);
      if (harness.has(base)) hits.push(`invokes harness executable ${base}`);
      else if ((w.includes('/') || /\.[cm]?[jt]s$|\.py$/.test(w)) && pathTokens(w).includes('live'))
        hits.push(`entry file ${w} contains "live"`);
    }
  }
  if (hits.length > 0)
    return {
      type: 'excluded',
      excluded: {
        key: entry.key,
        command: entry.command,
        resolvedCommand: entry.resolvedCommand,
        reason: 'live_agent_or_quota',
        detail: [...new Set(hits)].join('; '),
      },
    };
  // Step 6: use.
  const segUses = kinds.filter((k): k is Use => USE_ORDER.includes(k as Use));
  const use = USE_ORDER.find((u) => segUses.includes(u)) ?? nameUse(tokens);
  if (use) {
    const candidate: CheckCandidate = {
      key: entry.key,
      use,
      covers: sortUses([use, ...segUses]),
      source: entry.source,
      command: entry.command,
      resolvedCommand: entry.resolvedCommand,
      reportFormat: 'none',
    };
    if (segs) Object.assign(candidate, reportFormat(segs, entry.pytestAddopts ?? []));
    return { type: 'candidate', candidate, entry };
  }
  // Step 7: the rest.
  if (kinds.includes('launcher') || tokens.some((t) => LAUNCHER_NAMES.has(t)))
    return skip('launcher');
  if (entry.source === 'package_json' && LIFECYCLE.has(entry.name)) return skip('lifecycle');
  return skip('unclassified');
}

function reportFormat(
  segs: { seg: Seg; c: Classified }[],
  addopts: string[],
): { reportFormat: ReportFormat; junitPath?: string } {
  const last = segs.at(-1)!;
  const { c } = last;
  if (c.tool === 'node --test')
    return {
      reportFormat: segs.filter((s) => s.c.tool === 'node --test').length === 1 ? 'tap' : 'none',
    };
  if (c.tool === 'pytest') {
    const args = [...addopts, ...c.args];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      const m = /^--junit-?xml=(.+)$/.exec(a);
      const path = m ? m[1] : a === '--junitxml' || a === '--junit-xml' ? args[i + 1] : undefined;
      if (path) return { reportFormat: 'junit', junitPath: posix.join(last.seg.cwd, path) };
    }
    return { reportFormat: 'pytest' };
  }
  if (c.tool === 'eslint' && c.kind === 'lint') {
    const f = splitArgs('eslint', c.args).options.find((o) => /^(?:-f|--format)=/.test(o));
    return { reportFormat: !f || f.endsWith('=stylish') ? 'eslint' : 'none' };
  }
  if (c.tool === 'ruff check' && c.kind === 'lint') {
    const f = splitArgs('ruff', c.args).options.find((o) => o.startsWith('--output-format='));
    return { reportFormat: !f || /=(?:concise|full|text)$/.test(f) ? 'ruff' : 'none' };
  }
  return { reportFormat: 'none' };
}

// ---- coverage (15.1 step 8) ----

function content(use: Use, segs: { seg: Seg; c: Classified }[]) {
  return use === 'build'
    ? segs.filter((s) => s.c.kind === 'build')
    : segs.filter((s) => s.c.kind !== 'build');
}

function segCovers(a: { seg: Seg; c: Classified }, b: { seg: Seg; c: Classified }) {
  if (a.seg.cwd !== b.seg.cwd || a.c.tool !== b.c.tool || a.c.kind !== b.c.kind) return false;
  if (a.c.kind === 'unknown' || a.c.kind === 'launcher') {
    const av = a.seg.words.map((w) => w.value);
    const bv = b.seg.words.map((w) => w.value);
    return av.length === bv.length && av.every((x, i) => x === bv[i]);
  }
  const family = familyOf(a.c.tool);
  const sa = splitArgs(family, a.c.args);
  const sb = splitArgs(family, b.c.args);
  const isTest = a.c.kind === 'test';
  const reporter = new Set(isTest ? (REPORTER[family] ?? []) : []);
  const opts = (o: string[]) =>
    o
      .filter((x) => !reporter.has(x.split('=')[0]!) && !(family === 'pytest' && /^-r\w/.test(x)))
      .sort(compareCodePoints)
      .join('\0');
  if (opts(sa.options) !== opts(sb.options)) return false;
  const pa = sa.positional.map(normDir);
  const pb = sb.positional.map(normDir);
  if (pa.length === 0 || pb.length === 0) return pa.length === 0 && pb.length === 0;
  const matchers = pb.map((p) => (isTest && /[*?]/.test(p) ? globRegex(p) : null));
  return pa.every((p) => pb.some((q, i) => q === p || (matchers[i]?.test(p) ?? false)));
}

/** A is covered by B iff every content segment of A is covered by some content segment of B. */
function covers(a: Outcome & { type: 'candidate' }, b: Outcome & { type: 'candidate' }) {
  if (!a.entry.segs || !b.entry.segs) return false;
  const ca = content(a.candidate.use, a.entry.segs);
  const cb = content(b.candidate.use, b.entry.segs);
  if (ca.length === 0) return false;
  return ca.every((x) => cb.some((y) => segCovers(x, y)));
}

function dedupe(outcomes: Outcome[]): Outcome[] {
  const cands = outcomes.filter(
    (o): o is Outcome & { type: 'candidate' } => o.type === 'candidate',
  );
  const beats = (b: (typeof cands)[0], a: (typeof cands)[0]) =>
    a !== b &&
    covers(a, b) &&
    (!covers(b, a) || compareCodePoints(b.candidate.key, a.candidate.key) < 0);
  const survivors = cands.filter((a) => !cands.some((b) => beats(b, a)));
  return outcomes.map((o) => {
    if (o.type !== 'candidate' || survivors.includes(o)) return o;
    const by = byKey(survivors.map((s) => s.candidate)).find((s) =>
      covers(o, survivors.find((x) => x.candidate === s)!),
    );
    // Coverage is not always transitive (glob against glob); keep the candidate if no survivor covers it.
    if (!by) return o;
    return {
      type: 'skipped',
      skipped: {
        key: o.candidate.key,
        command: o.candidate.command,
        reason: 'covered',
        coveredBy: by.key,
      },
    };
  });
}

function collect(outcomes: Outcome[], digest: string): Detection {
  const candidates = byKey(outcomes.flatMap((o) => (o.type === 'candidate' ? [o.candidate] : [])));
  return {
    candidates,
    excluded: byKey(outcomes.flatMap((o) => (o.type === 'excluded' ? [o.excluded] : []))),
    skipped: byKey(outcomes.flatMap((o) => (o.type === 'skipped' ? [o.skipped] : []))),
    warnings: candidates.some((c) => c.covers.includes('test')) ? [] : ['no_test_check'],
    manifestDigest: digest,
  };
}

const harnessSet = (opts: DetectOptions) =>
  new Set([...ALWAYS_HARNESS, ...opts.harnessExecutables]);

// ---- detectNode / detectPython / detectProject ----

export function detectNode(
  packageJson: string,
  files: string[],
  opts: NodeDetectOptions,
): Detection {
  const root = parsePackage(packageJson, '');
  const manifests = opts.manifests ?? {};
  const workspaces: Pkg[] = [];
  const used: Record<string, string> = { 'package.json': packageJson };
  for (const dir of workspaceDirs(root.raw, files)) {
    const text = manifests[`${dir}/package.json`];
    if (text === undefined) continue;
    used[`${dir}/package.json`] = text;
    workspaces.push(parsePackage(text, dir));
  }
  const ctx: Ctx = { root, workspaces };
  const harness = harnessSet(opts);
  const outcomes = Object.keys(root.scripts).map((name) => {
    const command = root.scripts[name];
    const key = `npm:${name}`;
    if (typeof command !== 'string')
      return {
        type: 'skipped',
        skipped: { key, command: JSON.stringify(command) ?? '', reason: 'unclassified' },
      } as Outcome;
    let segs: Entry['segs'] = null;
    try {
      segs = scriptSegments(ctx, root, name, [], true, []).map((seg) => ({
        seg,
        c: classify(seg),
      }));
      if (segs.length === 0) segs = null;
    } catch (e) {
      if (!(e instanceof Unparsed)) throw e;
    }
    const resolvedCommand = segs ? renderSegments(segs.map((s) => s.seg)) : command;
    return analyze({ key, name, command, source: 'package_json', segs, resolvedCommand }, harness);
  });
  return collect(dedupe(outcomes), manifestDigest(used));
}

const PY_TABLES: { path: string[]; key: string; skip?: string[] }[] = [
  { path: ['tool', 'poe', 'tasks'], key: 'tool.poe.tasks' },
  { path: ['tool', 'pdm', 'scripts'], key: 'tool.pdm.scripts', skip: ['_'] },
  { path: ['tool', 'hatch', 'envs', 'default', 'scripts'], key: 'tool.hatch.envs.default.scripts' },
];

function table(doc: PyprojectDoc | null, path: string[]): Record<string, unknown> | null {
  let cur: unknown = doc;
  for (const k of path) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return null;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur)
    ? (cur as Record<string, unknown>)
    : null;
}

function pytestAddopts(doc: PyprojectDoc | null): string[] {
  const addopts = table(doc, ['tool', 'pytest', 'ini_options'])?.addopts;
  if (Array.isArray(addopts)) return addopts.filter((a): a is string => typeof a === 'string');
  if (typeof addopts === 'string')
    return (
      parseShell(addopts)
        ?.flat()
        .map((w) => w.value) ?? []
    );
  return [];
}

export function detectPython(
  pyproject: PyprojectDoc | null,
  _files: string[],
  opts: DetectOptions,
): Detection {
  const harness = harnessSet(opts);
  const outcomes: Outcome[] = [];
  const addopts = pytestAddopts(pyproject);
  for (const t of PY_TABLES) {
    const tasks = table(pyproject, t.path);
    if (!tasks) continue;
    for (const name of Object.keys(tasks)) {
      if (t.skip?.includes(name)) continue;
      const command = tasks[name];
      const key = `pyproject:${t.key}:${name}`;
      if (typeof command !== 'string') {
        outcomes.push({
          type: 'skipped',
          skipped: { key, command: JSON.stringify(command) ?? '', reason: 'unclassified' },
        });
        continue;
      }
      const parsed = parseShell(command);
      const segs = parsed
        ? parsed.map((words) => {
            const seg = { cwd: '', words };
            return { seg, c: classify(seg) };
          })
        : null;
      const resolvedCommand = segs ? renderSegments(segs.map((s) => s.seg)) : command;
      outcomes.push(
        analyze(
          {
            key,
            name,
            command,
            source: 'pyproject',
            segs,
            resolvedCommand,
            pytestAddopts: addopts,
          },
          harness,
        ),
      );
    }
  }
  const entryPoints = table(pyproject, ['project', 'scripts']);
  for (const name of Object.keys(entryPoints ?? {})) {
    const command = entryPoints![name];
    outcomes.push({
      type: 'skipped',
      skipped: {
        key: `pyproject:project.scripts:${name}`,
        command: typeof command === 'string' ? command : (JSON.stringify(command) ?? ''),
        reason: 'launcher',
      },
    });
  }
  return collect(dedupe(outcomes), manifestDigest({}));
}

/** Merges both stacks, then adds 15.2's stack defaults and the no_test_check warning. */
export function detectProject(
  manifests: Record<string, string>,
  files: string[],
  opts: ProjectDetectOptions,
): Detection {
  const pyproject = opts.pyproject ?? null;
  const node =
    manifests['package.json'] !== undefined
      ? detectNode(manifests['package.json'], files, { ...opts, manifests })
      : null;
  const py = pyproject ? detectPython(pyproject, files, opts) : null;
  const found = [...(node?.candidates ?? []), ...(py?.candidates ?? [])];
  const defaults = stackDefaults({ candidates: found }, files, manifests, pyproject);
  const candidates = byKey([...found, ...defaults]);
  return {
    candidates,
    excluded: byKey([...(node?.excluded ?? []), ...(py?.excluded ?? [])]),
    skipped: byKey([...(node?.skipped ?? []), ...(py?.skipped ?? [])]),
    warnings: candidates.some((c) => c.covers.includes('test')) ? [] : ['no_test_check'],
    manifestDigest: manifestDigest(manifests),
  };
}

// ---- detectRevision: inputs from a git revision ----

const execFileP = promisify(execFile);
/** Root-level files whose contents the detector or the stack defaults read. */
const ROOT_MANIFESTS = ['package.json', 'pyproject.toml', 'setup.cfg', 'tox.ini'];

function batonRoot() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const pkg = resolve(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if (
          (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }).name === '@baton/monorepo'
        )
          return dir;
      } catch {
        // keep walking up
      }
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Baton installation root not found');
    dir = parent;
  }
}

/** Converts pyproject.toml to JSON with the supervisor Python's tomllib (10 s timeout). */
export function parsePyproject(
  text: string,
  opts: { python?: string; timeoutMs?: number } = {},
): Promise<PyprojectDoc> {
  const root = batonRoot();
  const python =
    opts.python ?? process.env.BATON_PYTHON ?? resolve(root, 'work/p0/venv/bin/python');
  const script = resolve(root, 'packages/harness/runtime/pyproject_json.py');
  return new Promise((resolvePromise, reject) => {
    const child = spawn(python, ['-I', script, '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: opts.timeoutMs ?? 10_000,
      killSignal: 'SIGKILL',
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (b: Buffer) => out.push(b));
    child.stderr.on('data', (b: Buffer) => err.push(b));
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const why = signal ? `killed by ${signal}` : `exit ${code}`;
        const detail = Buffer.concat(err).toString('utf8').trim().split('\n').at(-1) ?? '';
        reject(new Error(`pyproject.toml could not be parsed (${why}): ${detail}`));
        return;
      }
      try {
        resolvePromise(JSON.parse(Buffer.concat(out).toString('utf8')) as PyprojectDoc);
      } catch (e) {
        reject(e as Error);
      }
    });
    child.stdin.end(text);
  });
}

export interface RevisionDetectOptions extends DetectOptions {
  python?: string;
  pythonTimeoutMs?: number;
}

/**
 * Detects checks for `revision` of `repo`: the file list comes from `git ls-tree -r --name-only` and
 * manifests from `git show <rev>:<path>`, so uncommitted or ignored files in the user's working
 * directory never take part (15.1). Throws when pyproject.toml exists but cannot be parsed.
 */
export async function detectRevision(
  repo: string,
  revision: string,
  opts: RevisionDetectOptions,
): Promise<Detection> {
  if (revision === '' || revision.startsWith('-') || /[\s:]/.test(revision))
    throw new Error(`invalid revision: ${revision}`);
  const git = async (args: string[]) =>
    (
      await execFileP('git', ['-C', repo, ...args], {
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
      })
    ).stdout;
  const files = (await git(['ls-tree', '-r', '--name-only', '-z', revision, '--']))
    .split('\0')
    .filter(Boolean);
  const fileSet = new Set(files);
  const manifests: Record<string, string> = {};
  const show = async (path: string) => {
    manifests[path] = await git(['show', `${revision}:${path}`]);
  };
  for (const path of ROOT_MANIFESTS) if (fileSet.has(path)) await show(path);
  if (manifests['package.json'] !== undefined) {
    let root: Record<string, unknown>;
    try {
      root = parsePackage(manifests['package.json'], '').raw;
    } catch {
      root = {};
    }
    for (const dir of workspaceDirs(root, files)) await show(`${dir}/package.json`);
  }
  const pyproject =
    manifests['pyproject.toml'] !== undefined
      ? await parsePyproject(manifests['pyproject.toml'], {
          python: opts.python,
          timeoutMs: opts.pythonTimeoutMs,
        })
      : null;
  return detectProject(manifests, files, {
    harnessExecutables: opts.harnessExecutables,
    pyproject,
  });
}
