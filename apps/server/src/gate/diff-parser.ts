import { hash } from '../domain/hash.js';

export interface DiffLine {
  line: number;
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  hunkHash: string;
  added: DiffLine[];
  removed: DiffLine[];
  rawLines: string[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  hunks: DiffHunk[];
}

/** Stable SHA-256 hash of a file path + normalized hunk body, used for Waiver binding (R32.9). */
export function computeHunkHash(filePath: string, rawLines: readonly string[]): string {
  return hash(`${filePath}\n${rawLines.join('\n')}`);
}

/**
 * Parses unified git diff output (`git diff -U3`) into structured files and hunks with line numbers
 * and deterministic hunk hashes.
 */
export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const files: DiffFile[] = [];
  if (!diffText.trim()) return files;

  const lines = diffText.split(/\r?\n/);
  let currentFile: DiffFile | null = null;
  let currentHunk: {
    header: string;
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    added: DiffLine[];
    removed: DiffLine[];
    rawLines: string[];
    oldCursor: number;
    newCursor: number;
  } | null = null;

  const flushHunk = () => {
    if (currentFile && currentHunk) {
      currentFile.hunks.push({
        header: currentHunk.header,
        oldStart: currentHunk.oldStart,
        oldLines: currentHunk.oldLines,
        newStart: currentHunk.newStart,
        newLines: currentHunk.newLines,
        hunkHash: computeHunkHash(currentFile.path, currentHunk.rawLines),
        added: currentHunk.added,
        removed: currentHunk.removed,
        rawLines: currentHunk.rawLines,
      });
    }
    currentHunk = null;
  };

  const flushFile = () => {
    flushHunk();
    if (currentFile) files.push(currentFile);
    currentFile = null;
  };

  for (const line of lines) {
    const diffHeader = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (diffHeader) {
      flushFile();
      const oldP = diffHeader[1];
      const newP = diffHeader[2];
      currentFile = {
        path: newP,
        oldPath: oldP === newP ? null : oldP,
        status: oldP === newP ? 'modified' : 'renamed',
        hunks: [],
      };
      continue;
    }
    if (!currentFile) continue;

    if (line.startsWith('new file mode ')) {
      currentFile.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      currentFile.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      currentFile.oldPath = line.slice('rename from '.length);
      currentFile.status = 'renamed';
      continue;
    }
    if (line.startsWith('rename to ')) {
      currentFile.path = line.slice('rename to '.length);
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ')) {
      continue;
    }

    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch) {
      flushHunk();
      const oldStart = Number(hunkMatch[1]);
      const oldLines = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      const newStart = Number(hunkMatch[3]);
      const newLines = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
      currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        added: [],
        removed: [],
        rawLines: [line],
        oldCursor: oldStart,
        newCursor: newStart,
      };
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      currentHunk.rawLines.push(line);
      currentHunk.added.push({ line: currentHunk.newCursor, text: line.slice(1) });
      currentHunk.newCursor++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      currentHunk.rawLines.push(line);
      currentHunk.removed.push({ line: currentHunk.oldCursor, text: line.slice(1) });
      currentHunk.oldCursor++;
    } else if (line.startsWith(' ')) {
      currentHunk.rawLines.push(line);
      currentHunk.oldCursor++;
      currentHunk.newCursor++;
    } else if (line === '\\ No newline at end of file') {
      currentHunk.rawLines.push(line);
    }
  }

  flushFile();
  return files;
}

/** Normalizes a repository-relative POSIX path (strips leading `./` or `/`). */
export function normalizeRepoPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+/g, '/');
}

/**
 * Matches a repository-relative path against a glob pattern supporting `*`, `**`, `?`, and
 * directory prefixes (e.g. `src/` or `src`).
 */
export function matchPathPattern(filePath: string, pattern: string): boolean {
  const normFile = normalizeRepoPath(filePath);
  const normPat = normalizeRepoPath(pattern);
  if (!normPat) return false;
  if (normPat === normFile) return true;
  if (normPat.endsWith('/')) {
    return normFile.startsWith(normPat);
  }
  if (!normPat.includes('*') && !normPat.includes('?')) {
    return normFile === normPat || normFile.startsWith(`${normPat}/`);
  }
  // Convert glob to regex safely.
  let regexStr = '^';
  for (let i = 0; i < normPat.length; i++) {
    const ch = normPat[i];
    if (ch === '*') {
      if (normPat[i + 1] === '*') {
        if (normPat[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 2;
        } else {
          regexStr += '.*';
          i += 1;
        }
      } else {
        regexStr += '[^/]*';
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += '\\' + ch;
    } else {
      regexStr += ch;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr).test(normFile);
}

/** Collects valid added/modified line numbers per file from parsed diff for review redline checks. */
export function collectDiffLineMap(files: readonly DiffFile[]): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const f of files) {
    const set = map.get(f.path) ?? new Set<number>();
    for (const h of f.hunks) {
      for (const a of h.added) set.add(a.line);
      // Allow referencing removed lines on deleted files or hunk start line.
      if (h.added.length === 0 && h.newStart > 0) set.add(h.newStart);
    }
    map.set(f.path, set);
  }
  return map;
}
