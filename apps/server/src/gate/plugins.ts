import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type {
  AntiSabotagePolicy,
  SnapshotReplayPluginPolicy,
  SqlExplainPluginPolicy,
} from '../domain/types.js';
import { matchPathPattern, type DiffFile } from './diff-parser.js';
import { GATE_RULE_PACK_VERSION, type GateCheckResultDraft } from './evidence-chain.js';
import type { GateRunContext } from './gate1.js';

export type Gate2PluginId = 'snapshot_replay' | 'sql_explain' | (string & {});

export interface SnapshotRequest {
  id: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface SnapshotResponse {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
  durationMs?: number;
  error?: string;
  timedOut?: boolean;
}

export interface SnapshotPair {
  request: SnapshotRequest;
  /** If omitted, the plugin captures a fresh snapshot against `base` before replaying `candidate`. */
  baseResponse?: SnapshotResponse;
}

export interface SnapshotExecutorOptions {
  timeoutMs: number;
  baseUrl?: string;
  candidateUrl?: string;
  command?: readonly string[];
}

export type SnapshotExecutor = (
  target: 'base' | 'candidate',
  request: SnapshotRequest,
  options: SnapshotExecutorOptions,
) => SnapshotResponse;

export interface SnapshotReplayRuntime {
  /** Historical requests to capture against `base` and replay against `candidate`. */
  requests?: readonly SnapshotRequest[];
  /** Optional pre-captured `(request, baseResponse)` pairs. */
  capturedSnapshots?: readonly SnapshotPair[];
  /** Injectable sandbox executor (overrides default subprocess/HTTP replay). */
  executor?: SnapshotExecutor;
  /** Optional deterministic duration override for testing budget enforcement. */
  elapsedMs?: number;
}

export interface SqlExplainPlanRow {
  detail: string;
  id?: number;
  parent?: number;
}

export interface SqlExplainRunner {
  /** Returns row count for `table`, or `null` if the table does not exist. */
  getTableRowCount(table: string): number | null;
  /** Runs `EXPLAIN` / `EXPLAIN QUERY PLAN` and returns plan rows. */
  explainQuery(sql: string, params?: readonly unknown[]): SqlExplainPlanRow[];
}

export interface SqlExplainRuntime {
  /** Injectable SQL EXPLAIN runner (for tests or non-SQLite databases). */
  runner?: SqlExplainRunner;
  /** Optional open `node:sqlite` `DatabaseSync` instance (e.g. `:memory:` in tests). */
  db?: DatabaseSync;
  /** Optional deterministic duration override for testing budget enforcement. */
  elapsedMs?: number;
}

export interface Gate2PluginRuntime {
  snapshotReplay?: SnapshotReplayRuntime;
  sqlExplain?: SqlExplainRuntime;
  /** Optional extra plugins registered programmatically. */
  customPlugins?: readonly Gate2Plugin[];
}

export interface Gate2PluginContext {
  ctx: GateRunContext;
  diffText: string;
  parsedDiff: readonly DiffFile[];
  policy?: AntiSabotagePolicy;
  runtime?: Gate2PluginRuntime;
}

export interface Gate2Plugin {
  readonly id: Gate2PluginId;
  isEnabled(policy?: AntiSabotagePolicy): boolean;
  run(context: Gate2PluginContext): GateCheckResultDraft[];
}

export interface ExtractedSqlQuery {
  sql: string;
  normalizedSql: string;
  paramCount: number;
  tables: string[];
  file: string;
  line: number;
  hunkHash: string;
}

const DEFAULT_SQL_FILE_PATTERNS: readonly string[] = [
  '**/*.sql',
  '**/*.ts',
  '**/*.tsx',
  '**/*.js',
  '**/*.jsx',
  '**/*.mjs',
  '**/*.cjs',
  '**/*.py',
];

const SAFE_SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const SQL_NON_TABLE_KEYWORDS = new Set([
  'select',
  'where',
  'set',
  'values',
  'lateral',
  'unnest',
  'dual',
  'subquery',
  'constant',
]);

function makePluginResult(
  ctx: GateRunContext,
  ruleId: string,
  status: GateCheckResultDraft['status'],
  blocking: boolean,
  summary: string,
  durationMs: number,
  budgetMs: number,
  extra?: Partial<GateCheckResultDraft>,
): GateCheckResultDraft {
  return {
    taskId: ctx.taskId,
    attemptId: ctx.attemptId,
    candidateId: ctx.candidateId,
    candidateTreeHash: ctx.candidateTreeHash,
    specVersion: ctx.specVersion,
    policyHash: ctx.policyHash,
    rulePackVersion: ctx.rulePackVersion ?? GATE_RULE_PACK_VERSION,
    checkSetVersion: ctx.checkSetVersion,
    gateLevel: 'GATE_2_SEMANTIC',
    ruleId,
    status,
    blocking,
    summary,
    evidenceRef: `gate2:${ruleId}:${ctx.candidateId}`,
    startedAt: ctx.startedAt ?? new Date().toISOString(),
    durationMs,
    budgetMs,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Plugin 1: Historical Request Snapshot Sandbox Capture / Replay (R32.12)
// ---------------------------------------------------------------------------

function normalizeHeaders(
  headers: Record<string, string> | undefined,
  ignoreSet: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (ignoreSet.has(lk)) continue;
    out[lk] = String(v);
  }
  return out;
}

function stripIgnoredBodyPaths(value: unknown, paths: readonly string[][]): unknown {
  if (paths.length === 0 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripIgnoredBodyPaths(item, paths));
  }
  const obj = value as Record<string, unknown>;
  const directOmit = new Set<string>();
  const nestedByKey = new Map<string, string[][]>();
  for (const segs of paths) {
    if (segs.length === 1) {
      directOmit.add(segs[0]);
    } else if (segs.length > 1) {
      const [head, ...rest] = segs;
      const list = nestedByKey.get(head) ?? [];
      list.push(rest);
      nestedByKey.set(head, list);
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (directOmit.has(k)) continue;
    const subPaths = nestedByKey.get(k);
    out[k] = subPaths ? stripIgnoredBodyPaths(v, subPaths) : v;
  }
  return out;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function compareSnapshotResponses(
  base: SnapshotResponse,
  candidate: SnapshotResponse,
  ignoreHeaders: readonly string[] = [],
  ignoreBodyFields: readonly string[] = [],
): string[] {
  const diffs: string[] = [];
  if (base.status !== candidate.status) {
    diffs.push(`status ${base.status} != ${candidate.status}`);
  }

  const ignoreHeaderSet = new Set(ignoreHeaders.map((h) => h.toLowerCase()));
  const baseHeaders = normalizeHeaders(base.headers, ignoreHeaderSet);
  const candHeaders = normalizeHeaders(candidate.headers, ignoreHeaderSet);
  const headerKeys = new Set([...Object.keys(baseHeaders), ...Object.keys(candHeaders)]);
  for (const k of [...headerKeys].sort()) {
    if (baseHeaders[k] !== candHeaders[k]) {
      diffs.push(
        `header '${k}' ${JSON.stringify(baseHeaders[k] ?? null)} != ${JSON.stringify(candHeaders[k] ?? null)}`,
      );
    }
  }

  const fieldPaths = ignoreBodyFields
    .map((p) => p.split('.').filter(Boolean))
    .filter((p) => p.length > 0);
  const baseBody = stripIgnoredBodyPaths(base.body, fieldPaths);
  const candBody = stripIgnoredBodyPaths(candidate.body, fieldPaths);
  if (canonicalJson(baseBody) !== canonicalJson(candBody)) {
    diffs.push('body mismatch');
  }

  return diffs;
}

function runCommandSnapshotExecutor(
  target: 'base' | 'candidate',
  request: SnapshotRequest,
  command: readonly string[],
  timeoutMs: number,
): SnapshotResponse {
  const proc = spawnSync(command[0], command.slice(1), {
    input: JSON.stringify({ target, request }),
    encoding: 'utf8',
    timeout: Math.max(100, timeoutMs),
    env: { PATH: process.env.PATH ?? '' },
  });
  if (proc.error) {
    const timedOut = (proc.error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
    return {
      status: 0,
      error: `snapshot command failed: ${proc.error.message}`,
      timedOut,
    };
  }
  if (proc.status !== 0) {
    return {
      status: 0,
      error: `snapshot command exited with status ${proc.status}: ${(proc.stderr || '').trim().slice(0, 200)}`,
    };
  }
  try {
    const parsed = JSON.parse(proc.stdout) as Partial<SnapshotResponse>;
    if (typeof parsed.status !== 'number') {
      return { status: 0, error: 'snapshot command output missing numeric status' };
    }
    return {
      status: parsed.status,
      headers: parsed.headers,
      body: parsed.body,
      durationMs: parsed.durationMs,
    };
  } catch {
    return { status: 0, error: 'snapshot command returned malformed JSON' };
  }
}

const HTTP_REPLAY_SCRIPT = `
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', async () => {
  try {
    const cfg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const res = await fetch(cfg.url, {
      method: cfg.method || 'GET',
      headers: cfg.headers || {},
      body: cfg.body !== undefined && cfg.method !== 'GET' && cfg.method !== 'HEAD'
        ? (typeof cfg.body === 'string' ? cfg.body : JSON.stringify(cfg.body))
        : undefined,
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch {}
    const headers = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    process.stdout.write(JSON.stringify({ status: res.status, headers, body }));
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err));
    process.exit(1);
  }
});
`;

function runHttpSnapshotExecutor(
  target: 'base' | 'candidate',
  request: SnapshotRequest,
  options: SnapshotExecutorOptions,
): SnapshotResponse {
  const rootUrl = target === 'base' ? options.baseUrl : options.candidateUrl;
  if (!rootUrl) {
    return { status: 0, error: `missing ${target}Url for snapshot replay` };
  }
  let fullUrl: URL;
  try {
    fullUrl = new URL(request.path, rootUrl);
  } catch {
    return { status: 0, error: `invalid ${target} snapshot URL` };
  }
  if (fullUrl.protocol !== 'http:' && fullUrl.protocol !== 'https:') {
    return { status: 0, error: `unsupported snapshot URL protocol: ${fullUrl.protocol}` };
  }

  const proc = spawnSync(process.execPath, ['-e', HTTP_REPLAY_SCRIPT], {
    input: JSON.stringify({
      url: fullUrl.toString(),
      method: request.method,
      headers: request.headers ?? {},
      body: request.body,
      timeoutMs: Math.max(100, options.timeoutMs),
    }),
    encoding: 'utf8',
    timeout: Math.max(200, options.timeoutMs + 500),
    env: { PATH: process.env.PATH ?? '' },
  });
  if (proc.error) {
    const timedOut = (proc.error as NodeJS.ErrnoException).code === 'ETIMEDOUT';
    return { status: 0, error: `HTTP snapshot replay failed: ${proc.error.message}`, timedOut };
  }
  if (proc.status !== 0) {
    const msg = (proc.stderr || '').trim().slice(0, 200);
    return {
      status: 0,
      error: `HTTP snapshot replay failed (${target}): ${msg || `exit ${proc.status}`}`,
      timedOut: /timeout|aborted/i.test(msg),
    };
  }
  try {
    return JSON.parse(proc.stdout) as SnapshotResponse;
  } catch {
    return { status: 0, error: 'HTTP snapshot replay returned malformed JSON' };
  }
}

function loadSnapshotPairs(
  policy: SnapshotReplayPluginPolicy,
  runtime?: SnapshotReplayRuntime,
): { pairs: SnapshotPair[]; error?: string } {
  if (runtime?.capturedSnapshots && runtime.capturedSnapshots.length > 0) {
    return { pairs: [...runtime.capturedSnapshots] };
  }
  if (runtime?.requests && runtime.requests.length > 0) {
    return { pairs: runtime.requests.map((request) => ({ request })) };
  }
  if (policy.snapshotFile) {
    try {
      const raw = JSON.parse(readFileSync(policy.snapshotFile, 'utf8')) as unknown;
      if (!Array.isArray(raw)) {
        return { pairs: [], error: `snapshotFile '${policy.snapshotFile}' must be a JSON array` };
      }
      const pairs: SnapshotPair[] = [];
      for (let i = 0; i < raw.length; i++) {
        const entry = raw[i] as Record<string, unknown>;
        if (!entry || typeof entry !== 'object') continue;
        if (entry.request && typeof entry.request === 'object') {
          const req = entry.request as SnapshotRequest;
          pairs.push({
            request: {
              id: req.id || `snap-${i + 1}`,
              method: req.method || 'GET',
              path: req.path || '/',
              headers: req.headers,
              body: req.body,
            },
            baseResponse: entry.baseResponse as SnapshotResponse | undefined,
          });
        } else if (typeof entry.path === 'string') {
          pairs.push({
            request: {
              id: typeof entry.id === 'string' ? entry.id : `snap-${i + 1}`,
              method: typeof entry.method === 'string' ? entry.method : 'GET',
              path: entry.path,
              headers: entry.headers as Record<string, string> | undefined,
              body: entry.body,
            },
          });
        }
      }
      return { pairs };
    } catch (err) {
      return {
        pairs: [],
        error: `failed to load snapshotFile '${policy.snapshotFile}': ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { pairs: [] };
}

export function runSnapshotReplayPlugin(context: Gate2PluginContext): GateCheckResultDraft[] {
  const policy = context.policy?.plugins?.snapshotReplay;
  if (!policy?.enabled) return [];

  const t0 = Date.now();
  const budgetMs = policy.budgetMs ?? 15_000;
  const runtime = context.runtime?.snapshotReplay;
  const results: GateCheckResultDraft[] = [];

  const loaded = loadSnapshotPairs(policy, runtime);
  if (loaded.error) {
    const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay',
        'ERROR',
        true,
        loaded.error,
        durationMs,
        budgetMs,
        { errorKind: 'env' },
      ),
    );
    return results;
  }

  if (loaded.pairs.length === 0) {
    const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay',
        'WARN',
        false,
        'Snapshot replay plugin enabled but no historical request snapshots were provided',
        durationMs,
        budgetMs,
      ),
    );
    return results;
  }

  const executor: SnapshotExecutor | null =
    runtime?.executor ??
    (policy.command && policy.command.length > 0
      ? (target, req, opts) =>
          runCommandSnapshotExecutor(target, req, policy.command!, opts.timeoutMs)
      : policy.baseUrl || policy.candidateUrl
        ? (target, req, opts) => runHttpSnapshotExecutor(target, req, opts)
        : null);

  if (!executor) {
    const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay',
        'ERROR',
        true,
        'Snapshot replay plugin enabled without an executor, command, or baseUrl/candidateUrl',
        durationMs,
        budgetMs,
        { errorKind: 'env' },
      ),
    );
    return results;
  }

  const regressions: string[] = [];
  let runnerError: { message: string; timedOut: boolean } | null = null;
  let capturedCount = 0;

  for (const pair of loaded.pairs) {
    const elapsed = Date.now() - t0;
    const remaining = Math.max(100, budgetMs - elapsed);
    const execOpts: SnapshotExecutorOptions = {
      timeoutMs: remaining,
      baseUrl: policy.baseUrl,
      candidateUrl: policy.candidateUrl,
      command: policy.command,
    };

    let baseRes = pair.baseResponse;
    if (!baseRes) {
      try {
        baseRes = executor('base', pair.request, execOpts);
        capturedCount++;
      } catch (err) {
        runnerError = {
          message: `base capture threw for ${pair.request.id}: ${err instanceof Error ? err.message : String(err)}`,
          timedOut: false,
        };
        break;
      }
      if (baseRes.error) {
        runnerError = {
          message: `base capture failed for ${pair.request.id}: ${baseRes.error}`,
          timedOut: Boolean(baseRes.timedOut),
        };
        break;
      }
    }

    let candRes: SnapshotResponse;
    try {
      candRes = executor('candidate', pair.request, execOpts);
    } catch (err) {
      runnerError = {
        message: `candidate replay threw for ${pair.request.id}: ${err instanceof Error ? err.message : String(err)}`,
        timedOut: false,
      };
      break;
    }
    if (candRes.error) {
      runnerError = {
        message: `candidate replay failed for ${pair.request.id}: ${candRes.error}`,
        timedOut: Boolean(candRes.timedOut),
      };
      break;
    }

    const diffs = compareSnapshotResponses(
      baseRes,
      candRes,
      policy.ignoreHeaders ?? [],
      policy.ignoreBodyFields ?? [],
    );
    if (diffs.length > 0) {
      regressions.push(
        `${pair.request.id} (${pair.request.method} ${pair.request.path}): ${diffs.join(', ')}`,
      );
    }
  }

  const durationMs = runtime?.elapsedMs ?? Date.now() - t0;

  if (runnerError) {
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay',
        'ERROR',
        true,
        runnerError.message,
        durationMs,
        budgetMs,
        { errorKind: runnerError.timedOut ? 'timeout' : 'sandbox' },
      ),
    );
  } else if (regressions.length > 0) {
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay',
        'FAIL',
        true,
        `Snapshot replay detected ${regressions.length} regression(s): ${regressions.slice(0, 5).join('; ')}`,
        durationMs,
        budgetMs,
      ),
    );
  } else {
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay',
        'PASS',
        false,
        `Snapshot replay passed (${loaded.pairs.length} replayed, ${capturedCount} captured from base)`,
        durationMs,
        budgetMs,
      ),
    );
  }

  if (durationMs > budgetMs) {
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.snapshot_replay.budget_exceeded',
        'WARN',
        false,
        `Snapshot replay plugin exceeded budget (${durationMs}ms > ${budgetMs}ms)`,
        durationMs,
        budgetMs,
      ),
    );
  }

  return results;
}

export const snapshotReplayPlugin: Gate2Plugin = {
  id: 'snapshot_replay',
  isEnabled(policy) {
    return policy?.plugins?.snapshotReplay?.enabled === true;
  },
  run(context) {
    return runSnapshotReplayPlugin(context);
  },
};

// ---------------------------------------------------------------------------
// Plugin 2: SQL EXPLAIN with Dataset-Size Precondition (R32.12)
// ---------------------------------------------------------------------------

function normalizeSqlForExplain(sql: string): { normalizedSql: string; paramCount: number } {
  // Strip trailing semicolons and replace template interpolations / bind placeholders with `?`
  // while preserving quoted string literals.
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  let out = '';
  let paramCount = 0;
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i++;
      while (i < trimmed.length) {
        out += trimmed[i];
        if (trimmed[i] === quote) {
          if (trimmed[i + 1] === quote) {
            out += trimmed[i + 1];
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '$' && trimmed[i + 1] === '{') {
      const close = trimmed.indexOf('}', i + 2);
      if (close !== -1) {
        out += '?';
        paramCount++;
        i = close + 1;
        continue;
      }
    }
    if (ch === '?') {
      out += '?';
      paramCount++;
      i++;
      continue;
    }
    if (
      (ch === '$' && /\d/.test(trimmed[i + 1] ?? '')) ||
      ((ch === ':' || ch === '@') && /[A-Za-z_]/.test(trimmed[i + 1] ?? ''))
    ) {
      // Avoid matching PostgreSQL ::cast
      if (ch === ':' && trimmed[i - 1] === ':') {
        out += ch;
        i++;
        continue;
      }
      if (ch === ':' && trimmed[i + 1] === ':') {
        out += '::';
        i += 2;
        continue;
      }
      let j = i + 1;
      while (j < trimmed.length && /[A-Za-z0-9_]/.test(trimmed[j])) j++;
      out += '?';
      paramCount++;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return { normalizedSql: out, paramCount };
}

export function extractSqlTables(sql: string): string[] {
  const cteNames = new Set<string>();
  for (const m of sql.matchAll(
    /\b(?:WITH|,)[\s\r\n]+([A-Za-z_][A-Za-z0-9_]*)[\s\r\n]+AS[\s\r\n]*\(/gi,
  )) {
    cteNames.add(m[1].toLowerCase());
  }
  const tables = new Set<string>();
  const pattern = /\b(?:FROM|JOIN|UPDATE|DELETE\s+FROM)\s+[`"\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?/gi;
  for (const m of sql.matchAll(pattern)) {
    const raw = m[1];
    const lower = raw.toLowerCase();
    if (SQL_NON_TABLE_KEYWORDS.has(lower) || cteNames.has(lower)) continue;
    tables.add(raw);
  }
  return [...tables];
}

function isExplainableSql(sql: string): boolean {
  const s = sql.trim();
  if (s.length < 12) return false;
  if (/^(?:SELECT|WITH)\b/i.test(s) && /\bFROM\b/i.test(s)) return true;
  if (/^UPDATE\b/i.test(s) && /\bSET\b/i.test(s)) return true;
  if (/^DELETE\s+FROM\b/i.test(s)) return true;
  if (/^INSERT\s+INTO\b/i.test(s) && /\bSELECT\b/i.test(s)) return true;
  return false;
}

export function extractChangedSqlQueries(
  parsedDiff: readonly DiffFile[],
  filePatterns: readonly string[] = DEFAULT_SQL_FILE_PATTERNS,
): ExtractedSqlQuery[] {
  const queries: ExtractedSqlQuery[] = [];
  const seen = new Set<string>();

  const pushQuery = (sql: string, file: string, line: number, hunkHash: string) => {
    const cleaned = sql
      .replace(/--[^\n]*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!isExplainableSql(cleaned)) return;
    const key = `${file}:${line}:${cleaned}`;
    if (seen.has(key)) return;
    seen.add(key);
    const { normalizedSql, paramCount } = normalizeSqlForExplain(cleaned);
    queries.push({
      sql: cleaned,
      normalizedSql,
      paramCount,
      tables: extractSqlTables(cleaned),
      file,
      line,
      hunkHash,
    });
  };

  for (const df of parsedDiff) {
    if (df.status === 'deleted') continue;
    if (!filePatterns.some((pat) => matchPathPattern(df.path, pat))) continue;
    const isRawSqlFile = df.path.toLowerCase().endsWith('.sql');

    for (const hunk of df.hunks) {
      if (hunk.added.length === 0) continue;
      if (isRawSqlFile) {
        const joined = hunk.added.map((a) => a.text.replace(/--.*$/, '')).join('\n');
        const stmts = joined.split(';');
        const firstLine = hunk.added[0].line;
        for (const stmt of stmts) {
          pushQuery(stmt, df.path, firstLine, hunk.hunkHash);
        }
        continue;
      }

      // Source file: extract single-line and multi-line string/template literals containing SQL.
      const addedBlock = hunk.added.map((a) => a.text).join('\n');
      const lineOffsets: number[] = [];
      let offset = 0;
      for (const a of hunk.added) {
        lineOffsets.push(offset);
        offset += a.text.length + 1;
      }
      const lineForIndex = (idx: number): number => {
        let best = hunk.added[0].line;
        for (let i = 0; i < lineOffsets.length; i++) {
          if (lineOffsets[i] <= idx) best = hunk.added[i].line;
          else break;
        }
        return best;
      };

      const literalRegex = /`([\s\S]*?)`|'([^'\n]{12,})'|"([^"\n]{12,})"/g;
      for (const m of addedBlock.matchAll(literalRegex)) {
        const content = m[1] ?? m[2] ?? m[3] ?? '';
        const idx = m.index ?? 0;
        const line = lineForIndex(idx);
        for (const stmt of content.split(';')) {
          pushQuery(stmt, df.path, line, hunk.hunkHash);
        }
      }
    }
  }

  return queries;
}

export function createSqliteExplainRunner(db: DatabaseSync): SqlExplainRunner {
  return {
    getTableRowCount(table: string): number | null {
      if (!SAFE_SQL_IDENTIFIER.test(table)) return null;
      const exists = db
        .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .get(table) as { ok?: number } | undefined;
      if (!exists) return null;
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM "${table}"`).get() as {
        cnt?: number;
      };
      return typeof row?.cnt === 'number' ? row.cnt : 0;
    },
    explainQuery(sql: string, params: readonly unknown[] = []): SqlExplainPlanRow[] {
      const stmt = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
      const rows = (params.length > 0 ? stmt.all(...(params as never[])) : stmt.all()) as Array<
        Record<string, unknown>
      >;
      return rows.map((r) => ({
        id: typeof r.id === 'number' ? r.id : undefined,
        parent: typeof r.parent === 'number' ? r.parent : undefined,
        detail: String(r.detail ?? ''),
      }));
    },
  };
}

export function analyzeExplainPlan(
  rows: readonly SqlExplainPlanRow[],
  options: { disallowFullTableScan?: boolean; disallowTempBTree?: boolean } = {},
): string[] {
  const disallowFull = options.disallowFullTableScan ?? true;
  const disallowTemp = options.disallowTempBTree ?? false;
  const issues: string[] = [];

  for (const row of rows) {
    const detail = row.detail.trim();
    if (!detail) continue;

    if (disallowFull) {
      // SQLite format: `SCAN orders` or `SCAN TABLE orders` (without `USING INDEX` / `USING COVERING INDEX` / `USING INTEGER PRIMARY KEY`)
      const sqliteScan = detail.match(/\bSCAN\s+(?:TABLE\s+)?([A-Za-z_][A-Za-z0-9_]*)\b/i);
      const usesIndex =
        /\bUSING\s+(?:COVERING\s+)?(?:INDEX|INTEGER\s+PRIMARY\s+KEY|PRIMARY\s+KEY)\b/i.test(detail);
      if (sqliteScan && !usesIndex) {
        const target = sqliteScan[1];
        if (!SQL_NON_TABLE_KEYWORDS.has(target.toLowerCase())) {
          issues.push(`full table scan on '${target}' (${detail})`);
        }
      }

      // PostgreSQL format: `Seq Scan on orders`
      const pgScan = detail.match(/\bSeq Scan on\s+([A-Za-z_][A-Za-z0-9_]*)\b/i);
      if (pgScan) {
        issues.push(`full table scan on '${pgScan[1]}' (${detail})`);
      }
    }

    if (disallowTemp && /\bUSE TEMP B-TREE\b/i.test(detail)) {
      issues.push(`temporary B-Tree (${detail})`);
    }
  }

  return issues;
}

export function runSqlExplainPlugin(context: Gate2PluginContext): GateCheckResultDraft[] {
  const policy: SqlExplainPluginPolicy | undefined = context.policy?.plugins?.sqlExplain;
  if (!policy?.enabled) return [];

  const t0 = Date.now();
  const budgetMs = policy.budgetMs ?? 10_000;
  const runtime = context.runtime?.sqlExplain;
  const results: GateCheckResultDraft[] = [];

  const queries = extractChangedSqlQueries(
    context.parsedDiff,
    policy.sqlFilePatterns ?? DEFAULT_SQL_FILE_PATTERNS,
  );
  if (queries.length === 0) {
    const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.sql_explain',
        'PASS',
        false,
        'No changed SQL queries found in diff',
        durationMs,
        budgetMs,
      ),
    );
    return results;
  }

  // Resolve runner (injectable runner, provided DatabaseSync, or read-only databasePath).
  let ownedDb: DatabaseSync | null = null;
  let runner: SqlExplainRunner | null = runtime?.runner ?? null;
  if (!runner && runtime?.db) {
    runner = createSqliteExplainRunner(runtime.db);
  } else if (!runner && policy.databasePath) {
    try {
      ownedDb = new DatabaseSync(policy.databasePath, { readOnly: true });
      runner = createSqliteExplainRunner(ownedDb);
    } catch (err) {
      const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain',
          'ERROR',
          true,
          `Failed to open SQLite test database '${policy.databasePath}': ${err instanceof Error ? err.message : String(err)}`,
          durationMs,
          budgetMs,
          { errorKind: 'env' },
        ),
      );
      return results;
    }
  }

  if (!runner) {
    const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
    results.push(
      makePluginResult(
        context.ctx,
        'gate2.plugin.sql_explain',
        'ERROR',
        true,
        'SQL EXPLAIN plugin enabled without a configured databasePath, db, or runner',
        durationMs,
        budgetMs,
        { errorKind: 'env' },
      ),
    );
    return results;
  }

  try {
    // Dataset-size precondition verification (R32.12): never trust EXPLAIN on an undersized/unverified DB.
    const requiredRows = new Map<string, number>();
    for (const [table, minCount] of Object.entries(policy.minTableRows ?? {})) {
      if (minCount > 0) requiredRows.set(table, minCount);
    }
    if (policy.defaultMinRows && policy.defaultMinRows > 0) {
      for (const q of queries) {
        for (const t of q.tables) {
          const prev = requiredRows.get(t) ?? 0;
          if (policy.defaultMinRows > prev) requiredRows.set(t, policy.defaultMinRows);
        }
      }
    }

    const preconditionStatus = policy.preconditionFailureStatus ?? 'ERROR';
    const preconditionBlocking = preconditionStatus === 'ERROR';

    if (requiredRows.size === 0) {
      const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain',
          preconditionStatus,
          preconditionBlocking,
          'SQL EXPLAIN dataset-size precondition not configured (set minTableRows or defaultMinRows)',
          durationMs,
          budgetMs,
          preconditionBlocking ? { errorKind: 'env' } : undefined,
        ),
      );
      return results;
    }

    const preconditionFailures: string[] = [];
    const verifiedTables: string[] = [];
    for (const [table, minCount] of requiredRows.entries()) {
      const actual = runner.getTableRowCount(table);
      if (actual === null) {
        preconditionFailures.push(`${table}: table missing (required >= ${minCount} rows)`);
      } else if (actual < minCount) {
        preconditionFailures.push(`${table}: ${actual} rows < required ${minCount}`);
      } else {
        verifiedTables.push(`${table}=${actual}`);
      }
    }

    if (preconditionFailures.length > 0) {
      const durationMs = runtime?.elapsedMs ?? Date.now() - t0;
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain',
          preconditionStatus,
          preconditionBlocking,
          `SQL EXPLAIN dataset-size precondition failed: ${preconditionFailures.join('; ')}`,
          durationMs,
          budgetMs,
          preconditionBlocking ? { errorKind: 'env' } : undefined,
        ),
      );
      return results;
    }

    // Run EXPLAIN on each extracted query.
    const offending: NonNullable<GateCheckResultDraft['offending']> = [];
    const issueMessages: string[] = [];
    let explainError: string | null = null;

    for (const q of queries) {
      let planRows: SqlExplainPlanRow[];
      try {
        const bindParams = q.paramCount > 0 ? Array<unknown>(q.paramCount).fill(1) : [];
        planRows = runner.explainQuery(q.normalizedSql, bindParams);
      } catch (err) {
        explainError = `EXPLAIN failed at ${q.file}:${q.line}: ${err instanceof Error ? err.message : String(err)}`;
        break;
      }

      const issues = analyzeExplainPlan(planRows, {
        disallowFullTableScan: policy.disallowFullTableScan ?? true,
        disallowTempBTree: policy.disallowTempBTree ?? false,
      });
      if (issues.length > 0) {
        offending.push({ file: q.file, line: q.line, hunkHash: q.hunkHash });
        issueMessages.push(`${q.file}:${q.line} -> ${issues.join(', ')}`);
      }
    }

    const durationMs = runtime?.elapsedMs ?? Date.now() - t0;

    if (explainError) {
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain',
          'ERROR',
          true,
          explainError,
          durationMs,
          budgetMs,
          { errorKind: 'env' },
        ),
      );
    } else if (offending.length > 0) {
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain',
          'FAIL',
          true,
          `SQL EXPLAIN flagged ${offending.length} query plan violation(s): ${issueMessages.slice(0, 5).join('; ')}`,
          durationMs,
          budgetMs,
          { offending },
        ),
      );
    } else {
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain',
          'PASS',
          false,
          `SQL EXPLAIN passed for ${queries.length} query(ies) (verified rows: ${verifiedTables.join(', ')})`,
          durationMs,
          budgetMs,
        ),
      );
    }

    if (durationMs > budgetMs) {
      results.push(
        makePluginResult(
          context.ctx,
          'gate2.plugin.sql_explain.budget_exceeded',
          'WARN',
          false,
          `SQL EXPLAIN plugin exceeded budget (${durationMs}ms > ${budgetMs}ms)`,
          durationMs,
          budgetMs,
        ),
      );
    }

    return results;
  } finally {
    if (ownedDb?.isOpen) ownedDb.close();
  }
}

export const sqlExplainPlugin: Gate2Plugin = {
  id: 'sql_explain',
  isEnabled(policy) {
    return policy?.plugins?.sqlExplain?.enabled === true;
  },
  run(context) {
    return runSqlExplainPlugin(context);
  },
};

export const BUILTIN_GATE2_PLUGINS: readonly Gate2Plugin[] = [
  snapshotReplayPlugin,
  sqlExplainPlugin,
];

/**
 * Executes all enabled Gate 2 optional plugins (R32.12).
 * When no plugins are enabled in `policy`, returns `[]` with zero side effects.
 */
export function runGate2Plugins(context: Gate2PluginContext): GateCheckResultDraft[] {
  const plugins: Gate2Plugin[] = [
    ...BUILTIN_GATE2_PLUGINS,
    ...(context.runtime?.customPlugins ?? []),
  ];
  const results: GateCheckResultDraft[] = [];
  for (const plugin of plugins) {
    if (!plugin.isEnabled(context.policy)) continue;
    results.push(...plugin.run(context));
  }
  return results;
}
