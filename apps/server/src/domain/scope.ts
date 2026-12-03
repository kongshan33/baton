/**
 * Pure conservative scope path matching & overlap detection (R9.2, R9.3, design §10, Property 31 & 33).
 *
 * Rules:
 * - POSIX relative paths only; rejects `..`, absolute paths, NUL/control characters, and empty strings.
 * - Supports `*`, `**`, `?`, directory prefixes (`src/a/` or `src/a`), and literal paths.
 * - Any unsupported glob syntax (e.g. `{a,b}`, `[a-z]`, `!(x)`) is treated as conservative overlap.
 * - `overlap(a, b)` is symmetric and conservative: if any concrete file could be covered by both
 *   `a` and `b`, `overlap(a, b).overlap` MUST be true.
 */

const UNSUPPORTED_GLOB_RE = /[{}\[\]!@+()\\]/;

/** Normalizes a repository-relative POSIX path; throws on absolute paths, `..`, or empty input. */
export function normalize(input: string): string {
  if (typeof input !== 'string') throw new Error('scope path must be a string');
  const trimmed = input.trim();
  if (!trimmed) throw new Error('scope path must not be empty');
  if (/[\0\r\n]/.test(trimmed)) throw new Error('scope path contains control characters');
  const posix = trimmed.replace(/\\/g, '/');
  if (posix.startsWith('/') || /^[A-Za-z]:\//.test(posix)) {
    throw new Error(`absolute scope path is not allowed: ${input}`);
  }
  const trailingSlash = posix.endsWith('/');
  const stripped = posix.replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/');
  const parts = stripped.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (parts.some((seg) => seg === '..')) {
    throw new Error(`parent traversal (..) is not allowed in scope path: ${input}`);
  }
  if (parts.length === 0) throw new Error(`scope path resolves to empty: ${input}`);
  const joined = parts.join('/');
  return trailingSlash ? `${joined}/` : joined;
}

function hasWildcard(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?');
}

function hasUnsupportedSyntax(pattern: string): boolean {
  return UNSUPPORTED_GLOB_RE.test(pattern);
}

/** Extracts the literal directory prefix before the first wildcard segment. */
function literalPrefixSegments(pattern: string): string[] {
  const clean = pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
  const segs = clean.split('/');
  const out: string[] = [];
  for (const s of segs) {
    if (hasWildcard(s) || hasUnsupportedSyntax(s)) break;
    out.push(s);
  }
  return out;
}

function globToRegExp(pattern: string): RegExp {
  const clean = pattern.endsWith('/') ? `${pattern}**` : pattern;
  let re = '^';
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        if (clean[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re);
}

/** Returns true if a single normalized scope pattern covers a normalized concrete file path. */
function patternCoversFile(normPattern: string, normFile: string): boolean {
  if (hasUnsupportedSyntax(normPattern)) return false;
  if (normPattern.endsWith('/')) {
    return normFile.startsWith(normPattern);
  }
  if (!hasWildcard(normPattern)) {
    return normFile === normPattern || normFile.startsWith(`${normPattern}/`);
  }
  return globToRegExp(normPattern).test(normFile);
}

/** Returns true if any pattern in `scope` covers the concrete `file` path (R9.3). */
export function covers(scope: readonly string[], file: string): boolean {
  if (!scope.length) return false;
  let normFile: string;
  try {
    normFile = normalize(file);
  } catch {
    return false;
  }
  const cleanFile = normFile.endsWith('/') ? normFile.slice(0, -1) : normFile;
  for (const raw of scope) {
    let normPat: string;
    try {
      normPat = normalize(raw);
    } catch {
      continue;
    }
    if (patternCoversFile(normPat, cleanFile)) return true;
  }
  return false;
}

function segmentsPrefix(shorter: readonly string[], longer: readonly string[]): boolean {
  if (shorter.length > longer.length) return false;
  for (let i = 0; i < shorter.length; i++) {
    if (shorter[i] !== longer[i]) return false;
  }
  return true;
}

/**
 * Conservative, symmetric pairwise overlap between two normalized scope patterns:
 * - Identical patterns -> overlap.
 * - Unsupported syntax on either side -> overlap (conservative).
 * - Two literal paths / directory prefixes -> overlap iff one is a path/directory prefix of the other.
 * - One literal & one glob -> overlap if the glob matches the literal OR if the literal's segments
 *   and glob's literal prefix can share a descendant (e.g. `src/a/` and `src/a/*.ts`).
 * - Two globs -> disjoint ONLY if their literal prefixes diverge at some segment before any wildcard;
 *   otherwise conservative overlap.
 */
function patternsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  if (hasUnsupportedSyntax(a) || hasUnsupportedSyntax(b)) return true;

  const aWild = hasWildcard(a);
  const bWild = hasWildcard(b);
  const aClean = a.endsWith('/') ? a.slice(0, -1) : a;
  const bClean = b.endsWith('/') ? b.slice(0, -1) : b;

  if (!aWild && !bWild) {
    const aSegs = aClean.split('/');
    const bSegs = bClean.split('/');
    return segmentsPrefix(aSegs, bSegs) || segmentsPrefix(bSegs, aSegs);
  }

  // At least one side has wildcards.
  // First check if their literal prefixes diverge — if so, no concrete path can match both.
  const aPref = literalPrefixSegments(a);
  const bPref = literalPrefixSegments(b);
  const commonLen = Math.min(aPref.length, bPref.length);
  for (let i = 0; i < commonLen; i++) {
    if (aPref[i] !== bPref[i]) return false;
  }

  // If one side is a literal file (not ending in '/') and the other is a glob:
  // Note: a literal scope `src/a` covers BOTH `src/a` and `src/a/...` (directory prefix semantics),
  // so if `a` is literal and `b` is glob:
  // - if `b` has a deeper literal prefix that starts with `a`'s segments -> overlap (e.g. `src` and `src/foo/*.ts`).
  // - if `b` matches `aClean` directly -> overlap.
  // - if `a` could be a directory containing files matched by `b` -> check if `b` can match `aClean + '/...'`.
  if (!aWild && bWild) {
    const aSegs = aClean.split('/');
    if (segmentsPrefix(aSegs, bPref)) return true;
    if (patternCoversFile(b, aClean)) return true;
    // Check if b can match a descendant of aClean: conservative if b has `**` or more segments than aSegs.
    const bSegs = bClean.split('/');
    if (bSegs.includes('**') || bSegs.length > aSegs.length) {
      // Check segment-by-segment prefix compatibility up to aSegs.length
      for (let i = 0; i < aSegs.length && i < bSegs.length; i++) {
        if (bSegs[i] === '**') return true;
        if (!globToRegExp(bSegs[i]).test(aSegs[i])) return false;
      }
      return true;
    }
    return false;
  }
  if (aWild && !bWild) {
    return patternsOverlap(b, a);
  }

  // Both have wildcards and their literal prefixes are compatible -> conservative overlap.
  return true;
}

/**
 * Conservative & symmetric overlap check between two lists of scope paths (R9.2, Property 31).
 * `overlap(a, b)` always equals `overlap(b, a)`.
 */
export function overlap(
  a: readonly string[],
  b: readonly string[],
): { overlap: boolean; paths: string[] } {
  const normA = a.map(normalize);
  const normB = b.map(normalize);
  const colliding = new Set<string>();
  for (const pa of normA) {
    for (const pb of normB) {
      if (patternsOverlap(pa, pb)) {
        colliding.add(pa);
        colliding.add(pb);
      }
    }
  }
  const paths = [...colliding].sort();
  return { overlap: paths.length > 0, paths };
}

/**
 * Computes changed files outside `scopePaths` (R9.3, Property 33).
 * Returns sorted, deduplicated normalized paths.
 */
export function detectScopeViolations(
  changedFiles: readonly string[],
  scopePaths: readonly string[],
): string[] {
  if (!scopePaths.length) return [];
  const violations = new Set<string>();
  for (const raw of changedFiles) {
    let norm: string;
    try {
      norm = normalize(raw);
    } catch {
      violations.add(raw);
      continue;
    }
    if (!covers(scopePaths, norm)) {
      violations.add(norm);
    }
  }
  return [...violations].sort();
}
