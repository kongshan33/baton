// Failure identifier extraction (design 15.4). Pure: the caller passes the report text (the TAP file,
// the JUnit XML file, or the command output) and the run directory, which is rewritten to a
// repository-relative POSIX path so ids from a trial worktree and a Candidate snapshot compare equal.
import type { AcceptanceObservation } from '../domain/types.js';
import { SaxesParser } from 'saxes';
import type { FailureExtraction, ReportFormat } from '../domain/check-verdict.js';

export {
  checkVerdict,
  type CheckVerdict,
  type FailureExtraction,
} from '../domain/check-verdict.js';

const incomplete = (): FailureExtraction => ({ complete: false, ids: [] });
const done = (ids: string[]): FailureExtraction => ({
  complete: true,
  ids: [...new Set(ids)].sort(),
});

export function extractFailures(
  format: ReportFormat,
  output: string,
  root: string,
): FailureExtraction {
  const rel = relativizer(root);
  switch (format) {
    case 'tap':
      return extractTap(output, rel);
    case 'junit':
      return extractJunit(output, rel);
    case 'pytest':
      return extractPytest(output, rel);
    case 'eslint':
      return extractEslint(output, rel);
    case 'ruff':
      return extractRuff(output, rel);
    default:
      return incomplete();
  }
}

/**
 * Rewrites `<root>/x` to `x`. macOS reports /tmp and /var paths through /private, so both spellings
 * of the root are accepted. Paths outside the root are left as-is: they then differ between runs and
 * show up as new failures, which errs on the strict side.
 */
function relativizer(root: string) {
  const base = root.replace(/\/+$/, '');
  const roots = [base];
  if (base.startsWith('/private/')) roots.push(base.slice('/private'.length));
  else if (base.startsWith('/')) roots.push(`/private${base}`);
  const prefixes = roots.filter((r) => r.length > 0).map((r) => `${r}/`);
  return (path: string) => {
    let p = path.startsWith('file://')
      ? decodeURIComponentSafe(path.slice('file://'.length))
      : path;
    for (const prefix of prefixes) {
      if (p.startsWith(prefix)) {
        p = p.slice(prefix.length);
        break;
      }
    }
    return p.replace(/^\.\//, '');
  };
}

function decodeURIComponentSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ---- TAP (node --test, Node 24.15) ----

/** Inverse of Node's tapEscape (lib/internal/test_runner/reporter/tap.js). */
function tapUnescape(s: string) {
  const map: Record<string, string> = {
    '\\': '\\',
    '#': '#',
    n: '\n',
    t: '\t',
    r: '\r',
    f: '\f',
    b: '\b',
    v: '\v',
  };
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length && map[s[i + 1]!] !== undefined) {
      out += map[s[i + 1]!];
      i++;
    } else out += c;
  }
  return out;
}

/** Splits `name # DIRECTIVE` at the first unescaped `#`. */
function splitDirective(text: string): { name: string; directive: string } {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '#') return { name: text.slice(0, i).trimEnd(), directive: text.slice(i + 1) };
  }
  return { name: text, directive: '' };
}

function yamlScalar(raw: string) {
  const v = raw.trim();
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
    return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

function extractTap(
  output: string,
  rel: (p: string) => string,
  observations?: AcceptanceObservation[],
): FailureExtraction {
  const lines = output.split(/\r?\n/);
  let headers = 0;
  let topPlans = 0;
  let failCount: number | null = null;
  let failSummaries = 0;
  const names: string[] = [];
  const ids: string[] = [];
  let missingLocation = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^TAP version \d+\s*$/.test(line)) {
      headers++;
      continue;
    }
    if (/^1\.\.\d+\s*$/.test(line)) {
      topPlans++;
      continue;
    }
    const fail = /^# fail (\d+)\s*$/.exec(line);
    if (fail) {
      failSummaries++;
      failCount = Number(fail[1]);
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const body = line.slice(indent);
    if (indent % 4 !== 0) continue;
    const depth = indent / 4;
    const sub = /^# Subtest: (.*)$/.exec(body);
    if (sub) {
      names.length = depth;
      names[depth] = tapUnescape(sub[1]!);
      continue;
    }
    const point = /^(not ok|ok) \d+(?: - (.*))?$/.exec(body);
    if (!point) continue;
    const { name, directive } = splitDirective(point[2] ?? '');
    const title = [...names.slice(0, depth), tapUnescape(name)].join(' > ');
    if (point[1] === 'ok') {
      if (!directive && !/^\s*1\.\.\d+/.test(lines[i - 1] ?? ''))
        observations?.push({
          title,
          ...(depth ? { leafName: tapUnescape(name) } : {}),
          outcome: 'pass',
        });
      continue;
    }
    // Read this point's YAML block (indented two more spaces, between --- and ...).
    let location: string | null = null;
    let failureType: string | null = null;
    let code: string | null = null;
    const yamlIndent = ' '.repeat(indent + 2);
    if (lines[i + 1] === `${yamlIndent}---`) {
      let j = i + 2;
      for (; j < lines.length && lines[j] !== `${yamlIndent}...`; j++) {
        const l = lines[j]!;
        if (!l.startsWith(yamlIndent) || l[yamlIndent.length] === ' ') continue;
        const kv = /^([A-Za-z_]+): (.*)$/.exec(l.slice(yamlIndent.length));
        if (!kv) continue;
        if (kv[1] === 'code') code = yamlScalar(kv[2]!);
        if (kv[1] === 'location') location = yamlScalar(kv[2]!);
        if (kv[1] === 'failureType') failureType = yamlScalar(kv[2]!);
      }
      i = j;
    }
    if (/^\s*TODO\b/i.test(directive)) continue;
    if (failureType === 'subtestsFailed') continue;
    if (location === null) {
      missingLocation = true;
      continue;
    }
    if (code === 'ERR_ASSERTION' && failureType === 'testCodeFailure' && !directive)
      observations?.push({
        title,
        ...(depth ? { leafName: tapUnescape(name) } : {}),
        outcome: 'assertion_fail',
      });
    const file = rel(location.replace(/:\d+:\d+$/, ''));
    const path = [...names.slice(0, depth), tapUnescape(name)].join(' > ');
    ids.push(`tap:${file}::${path}`);
  }
  if (headers !== 1 || topPlans !== 1 || failSummaries !== 1 || failCount === null)
    return incomplete();
  if (missingLocation) return incomplete();
  // `# fail` also counts parents that failed only through subtests, so it is not the leaf count.
  // It can only be checked one way: a reported failure must produce at least one leaf id.
  if (failCount > 0 && ids.length === 0) return incomplete();
  return done(ids);
}

// ---- JUnit XML ----

function extractJunit(
  output: string,
  rel: (p: string) => string,
  passed?: string[],
  observations?: AcceptanceObservation[],
): FailureExtraction {
  const parser = new SaxesParser({ xmlns: false });
  const ids: string[] = [];
  let rootName: string | null = null;
  let depth = 0;
  let current: {
    assertion: boolean;
    otherFailure: boolean;
    classname: string;
    name: string;
    failed: boolean;
    skipped: boolean;
    depth: number;
  } | null = null;
  let error = false;
  parser.on('error', () => {
    error = true;
  });
  parser.on('opentag', (tag) => {
    depth++;
    if (rootName === null) rootName = tag.name;
    const attr = (k: string) => {
      const v = tag.attributes[k];
      return typeof v === 'string' ? v : '';
    };
    if (tag.name === 'testcase' && current === null)
      current = {
        assertion: false,
        otherFailure: false,
        classname: attr('classname'),
        name: attr('name'),
        failed: false,
        skipped: false,
        depth,
      };
    else if (current && tag.name === 'skipped') current.skipped = true;
    else if (current && (tag.name === 'failure' || tag.name === 'error')) {
      current.failed = true;
      if (
        tag.name === 'failure' &&
        /(?:^|[.:])(?:AssertionError|AssertionFailedError|AssertionException)$/.test(attr('type'))
      )
        current.assertion = true;
      else current.otherFailure = true;
    }
  });
  parser.on('closetag', (tag) => {
    if (current && tag.name === 'testcase' && depth === current.depth) {
      if (!current.skipped && (!current.failed || (current.assertion && !current.otherFailure)))
        observations?.push({
          ...(current.classname ? { leafName: current.name } : {}),
          title: [current.classname, current.name].filter(Boolean).join('::'),
          outcome: current.failed ? 'assertion_fail' : 'pass',
        });
      if (current.failed) ids.push(`junit:${rel(current.classname)}::${rel(current.name)}`);
      if (!current.failed && !current.skipped) passed?.push(current.name);
      current = null;
    }
    depth--;
  });
  try {
    parser.write(output).close();
  } catch {
    return incomplete();
  }
  if (error || (rootName !== 'testsuites' && rootName !== 'testsuite')) return incomplete();
  return done(ids);
}

// ---- pytest short test summary (-rfE) ----

function extractPytest(output: string, rel: (p: string) => string): FailureExtraction {
  const lines = output.split(/\r?\n/).filter((l) => l.trim() !== '');
  const last = lines.at(-1) ?? '';
  if (!/^=+ .* in [\d.]+s(?: \([^)]*\))? =+$/.test(last)) return incomplete();
  const count = (word: string) => {
    const m = new RegExp(`(\\d+) ${word}\\b`).exec(last);
    return m ? Number(m[1]) : 0;
  };
  const expected = count('failed') + count('errors?');
  const ids: string[] = [];
  let rows = 0;
  for (const line of lines) {
    const m = /^(FAILED|ERROR) (.+?)(?: - .*)?$/.exec(line);
    if (!m) continue;
    rows++;
    ids.push(`pytest:${rel(m[2]!)}`);
  }
  if (rows !== expected) return incomplete();
  return done(ids);
}

// ---- ESLint stylish ----

function extractEslint(output: string, rel: (p: string) => string): FailureExtraction {
  const lines = output.split(/\r?\n/);
  let summary: { errors: number } | null = null;
  const ids: string[] = [];
  let errors = 0;
  let file: string | null = null;
  for (const line of lines) {
    const s = /^✖ \d+ problems? \((\d+) errors?, \d+ warnings?\)/.exec(line);
    if (s) {
      summary = { errors: Number(s[1]) };
      continue;
    }
    if (line.trim() === '') continue;
    if (!/^\s/.test(line)) {
      file = rel(line.trim());
      continue;
    }
    const m = /^\s+(\d+):\d+\s+(error|warning)\s+(.*)$/.exec(line);
    if (!m || m[2] !== 'error' || file === null) continue;
    const rule = /\s{2,}(\S+)$/.exec(m[3]!)?.[1] ?? '';
    errors++;
    ids.push(`eslint:${rule}:${file}:${m[1]}`);
  }
  if (summary === null || summary.errors !== errors) return incomplete();
  return done(ids);
}

// ---- Ruff (path:line:col: CODE message) ----

function extractRuff(output: string, rel: (p: string) => string): FailureExtraction {
  const lines = output.split(/\r?\n/);
  let found: number | null = null;
  const ids: string[] = [];
  for (const line of lines) {
    const f = /^Found (\d+) errors?\./.exec(line);
    if (f) {
      found = Number(f[1]);
      continue;
    }
    const m = /^(.+?):(\d+):\d+: ([A-Z]+[0-9]+) /.exec(line);
    if (m) ids.push(`ruff:${m[3]}:${rel(m[1]!)}:${m[2]}`);
  }
  if (found === null || found !== ids.length) return incomplete();
  return done(ids);
}

/** Only successful leaf test points from this run can witness a contract tag. */
export function passedTestTitles(format: ReportFormat, output: string): string[] {
  if (format === 'tap') {
    if (!extractTap(output, (s) => s).complete) return [];
    const titles: string[] = [];
    // Nested suites have a child plan immediately before their own result.
    const lines = output.split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      const m = /^(\s*)ok \d+ - (.+)$/.exec(line);
      if (!m || /^\s*1\.\.\d+/.test(lines[i - 1] ?? '')) continue;
      const { name, directive } = splitDirective(m[2]);
      if (!directive) titles.push(tapUnescape(name));
    }
    return titles;
  }
  if (format === 'junit') {
    const passed: string[] = [];
    return extractJunit(output, (s) => s, passed).complete ? passed : [];
  }
  // Custom confirmed checks can emit the Gate 3 structured JSON report on stdout.
  try {
    const report = JSON.parse(output);
    if (
      !report ||
      !Array.isArray(report.executedTests) ||
      !report.executedTests.every((name: unknown) => typeof name === 'string') ||
      !Number.isSafeInteger(report.passed) ||
      report.passed <= 0 ||
      report.executedTests.length > report.passed ||
      report.failed !== 0 ||
      !Number.isSafeInteger(report.skipped) ||
      report.skipped < 0
    )
      return [];
    return report.executedTests;
  } catch {
    return [];
  }
}

/** A named, structured assertion is required for a red receipt. Setup errors have no AC outcome. */
export function acceptanceObservations(
  format: ReportFormat,
  output: string,
  exitCode: number,
): AcceptanceObservation[] {
  const tests: AcceptanceObservation[] = [];
  if (format === 'tap') {
    if (!extractTap(output, (s) => s, tests).complete) return [];
  } else if (format === 'junit') {
    if (!extractJunit(output, (s) => s, undefined, tests).complete) return [];
  } else if (format === 'none') {
    try {
      const r = JSON.parse(output);
      const passed = r.executedTests ?? [],
        failed = r.assertionFailures ?? [];
      if (
        ![r.passed, r.failed, r.skipped].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        !Array.isArray(passed) ||
        !Array.isArray(failed) ||
        passed.length > r.passed ||
        failed.length > r.failed ||
        r.failed > 0 !== (exitCode !== 0) ||
        ![...passed, ...failed].every((n) => typeof n === 'string' && n.trim())
      )
        return [];
      for (const title of passed) tests.push({ title, outcome: 'pass' });
      for (const title of failed) tests.push({ title, outcome: 'assertion_fail' });
    } catch {
      return [];
    }
  }
  // A duplicate name cannot identify the same leaf on two trees.
  const seen = new Set<string>(),
    ambiguous = new Set<string>();
  for (const t of tests) {
    if (seen.has(t.title)) ambiguous.add(t.title);
    seen.add(t.title);
  }
  if (exitCode === 0 && tests.some((t) => t.outcome === 'assertion_fail')) return [];
  return tests.filter((t) => !ambiguous.has(t.title));
}
