// Stack default checks (design 15.2, R20.4, R20.5). Pure: judges only repository files and manifest
// contents, never the local environment.
import type { CheckCandidate, Detection, ReportFormat, Use } from '../domain/check-verdict.js';

export type PyprojectDoc = Record<string, unknown>;

export interface DefaultRow {
  tool: 'tsc' | 'eslint' | 'prettier' | 'pytest' | 'ruff' | 'mypy';
  use: Use;
  command: string;
  reportFormat: ReportFormat;
  configured: (
    files: Set<string>,
    manifests: Record<string, string>,
    py: PyprojectDoc | null,
  ) => boolean;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function at(doc: PyprojectDoc | null, path: string[]): unknown {
  let cur: unknown = doc;
  for (const k of path) {
    const o = obj(cur);
    if (!o || !(k in o)) return undefined;
    cur = o[k];
  }
  return cur;
}

function packageJsonHas(manifests: Record<string, string>, key: string) {
  const text = manifests['package.json'];
  if (text === undefined) return false;
  try {
    const pkg = obj(JSON.parse(text));
    return pkg !== null && pkg[key] !== undefined;
  } catch {
    return false;
  }
}

/** INI-style section header present in a root-level config file (tox.ini, setup.cfg). */
function iniSection(manifests: Record<string, string>, file: string, section: string) {
  const text = manifests[file];
  if (text === undefined) return false;
  const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*\\[${escaped}\\]\\s*$`, 'm').test(text);
}

/** PEP 508 requirement string naming pytest itself (not pytest-cov and the like). */
const isPytestRequirement = (req: unknown) =>
  typeof req === 'string' && /^\s*pytest\s*(?:$|[\[<>=!~;@\s(])/i.test(req);

function pytestDeclared(py: PyprojectDoc | null) {
  const lists: unknown[] = [];
  const optional = obj(at(py, ['project', 'optional-dependencies']));
  if (optional) lists.push(...Object.values(optional));
  const groups = obj(at(py, ['dependency-groups']));
  if (groups) lists.push(...Object.values(groups));
  lists.push(at(py, ['tool', 'uv', 'dev-dependencies']));
  if (lists.some((l) => Array.isArray(l) && l.some(isPytestRequirement))) return true;
  const poetryGroups = obj(at(py, ['tool', 'poetry', 'group']));
  for (const group of Object.values(poetryGroups ?? {})) {
    const deps = obj(obj(group)?.['dependencies']);
    if (deps && Object.keys(deps).some((name) => name.toLowerCase() === 'pytest')) return true;
  }
  return false;
}

const anyFile = (files: Set<string>, names: string[]) => names.some((n) => files.has(n));

export const DEFAULT_ROWS: readonly DefaultRow[] = [
  {
    tool: 'tsc',
    use: 'typecheck',
    command: 'tsc --noEmit -p tsconfig.json',
    reportFormat: 'none',
    configured: (files) => files.has('tsconfig.json'),
  },
  {
    tool: 'eslint',
    use: 'lint',
    command: 'eslint .',
    reportFormat: 'eslint',
    configured: (files, manifests) =>
      anyFile(files, [
        ...['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map((e) => `eslint.config.${e}`),
        '.eslintrc',
        ...['js', 'cjs', 'json', 'yml', 'yaml'].map((e) => `.eslintrc.${e}`),
      ]) || packageJsonHas(manifests, 'eslintConfig'),
  },
  {
    tool: 'prettier',
    use: 'lint',
    command: 'prettier --check .',
    reportFormat: 'none',
    configured: (files, manifests) =>
      anyFile(files, [
        '.prettierrc',
        ...['json', 'yml', 'yaml', 'json5', 'toml', 'js', 'cjs', 'mjs'].map(
          (e) => `.prettierrc.${e}`,
        ),
        ...['js', 'cjs', 'mjs'].map((e) => `prettier.config.${e}`),
      ]) || packageJsonHas(manifests, 'prettier'),
  },
  {
    tool: 'pytest',
    use: 'test',
    command: 'python -m pytest',
    reportFormat: 'pytest',
    configured: (files, manifests, py) =>
      at(py, ['tool', 'pytest', 'ini_options']) !== undefined ||
      files.has('pytest.ini') ||
      iniSection(manifests, 'tox.ini', 'pytest') ||
      iniSection(manifests, 'setup.cfg', 'tool:pytest') ||
      files.has('conftest.py') ||
      pytestDeclared(py),
  },
  {
    tool: 'ruff',
    use: 'lint',
    command: 'ruff check .',
    reportFormat: 'ruff',
    configured: (files, _m, py) =>
      at(py, ['tool', 'ruff']) !== undefined || anyFile(files, ['ruff.toml', '.ruff.toml']),
  },
  {
    tool: 'mypy',
    use: 'typecheck',
    command: 'mypy .',
    reportFormat: 'none',
    configured: (files, manifests, py) =>
      at(py, ['tool', 'mypy']) !== undefined ||
      anyFile(files, ['mypy.ini', '.mypy.ini']) ||
      iniSection(manifests, 'setup.cfg', 'mypy'),
  },
];

/**
 * Returns the default rows whose tool is configured and whose use no project candidate covers. Only
 * root-level files count. `pyproject` is the parsed pyproject.toml (the runtime has no TOML parser;
 * detect.ts converts it through packages/harness/runtime/pyproject_json.py), so it is a separate
 * argument next to 15.2's `(detection, files, manifests)`.
 */
export function stackDefaults(
  detection: Pick<Detection, 'candidates'>,
  files: string[],
  manifests: Record<string, string>,
  pyproject: PyprojectDoc | null = null,
): CheckCandidate[] {
  const covered = new Set(
    detection.candidates.filter((c) => c.source !== 'stack_default').flatMap((c) => c.covers),
  );
  const fileSet = new Set(files);
  return DEFAULT_ROWS.filter(
    (row) => !covered.has(row.use) && row.configured(fileSet, manifests, pyproject),
  ).map((row) => ({
    key: `default:${row.tool}`,
    use: row.use,
    covers: [row.use],
    source: 'stack_default' as const,
    command: row.command,
    resolvedCommand: row.command,
    reportFormat: row.reportFormat,
  }));
}
