import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { GateRunContext } from '../../src/gate/gate1.js';
import { runGate2 } from '../../src/gate/gate2.js';
import {
  DEFAULT_ANTI_SABOTAGE_POLICY,
  loadBaseAntiSabotagePolicy,
  normalizeAntiSabotagePolicy,
} from '../../src/gate/policy-loader.js';
import {
  compareSnapshotResponses,
  extractChangedSqlQueries,
  type SnapshotRequest,
  type SnapshotResponse,
} from '../../src/gate/plugins.js';
import { parseUnifiedDiff } from '../../src/gate/diff-parser.js';

function makeCtx(): GateRunContext {
  return {
    taskId: 'task-plugin-1',
    attemptId: 'att-1',
    candidateId: 'cand-1',
    candidateTreeHash: 'tree-abc',
    specVersion: 1,
    policyHash: 'pol-hash-1',
    checkSetVersion: 1,
  };
}

function seedOrdersDb(db: DatabaseSync, rowCount: number): void {
  db.exec(`
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      total INTEGER NOT NULL,
      note TEXT NOT NULL
    );
    CREATE INDEX idx_orders_customer ON orders(customer_id);
  `);
  const insert = db.prepare('INSERT INTO orders (customer_id, total, note) VALUES (?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 1; i <= rowCount; i++) {
    insert.run((i % 25) + 1, i * 10, `note-${i}`);
  }
  db.exec('COMMIT');
}

const INDEXED_SQL_DIFF = [
  'diff --git a/src/repo/orders.ts b/src/repo/orders.ts',
  '--- a/src/repo/orders.ts',
  '+++ b/src/repo/orders.ts',
  '@@ -1,2 +1,4 @@',
  ' export function findOrders(db: any, customerId: number) {',
  '+  const sql = `SELECT id, total FROM orders WHERE customer_id = $1`;',
  '+  return db.prepare(sql).all(customerId);',
  ' }',
].join('\n');

const FULL_SCAN_SQL_DIFF = [
  'diff --git a/src/repo/orders.sql b/src/repo/orders.sql',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/repo/orders.sql',
  '@@ -0,0 +1,2 @@',
  '+-- Lookup by unindexed note column',
  '+SELECT id, total FROM orders WHERE note = :note;',
].join('\n');

test('default-off policy: plugins are disabled by default and Gate 2 has zero plugin impact', () => {
  assert.equal(DEFAULT_ANTI_SABOTAGE_POLICY.plugins?.snapshotReplay.enabled, false);
  assert.equal(DEFAULT_ANTI_SABOTAGE_POLICY.plugins?.sqlExplain.enabled, false);

  const normalized = normalizeAntiSabotagePolicy(null);
  assert.equal(normalized.plugins?.snapshotReplay.enabled, false);
  assert.equal(normalized.plugins?.sqlExplain.enabled, false);

  let executorCalled = false;
  let runnerCalled = false;
  const results = runGate2({
    ctx: makeCtx(),
    diffText: FULL_SCAN_SQL_DIFF,
    policy: normalized,
    pluginRuntime: {
      snapshotReplay: {
        requests: [{ id: 'r1', method: 'GET', path: '/health' }],
        executor: () => {
          executorCalled = true;
          return { status: 200 };
        },
      },
      sqlExplain: {
        runner: {
          getTableRowCount: () => {
            runnerCalled = true;
            return 1000;
          },
          explainQuery: () => {
            runnerCalled = true;
            return [];
          },
        },
      },
    },
  });

  assert.equal(executorCalled, false);
  assert.equal(runnerCalled, false);
  assert.equal(
    results.some((r) => r.ruleId.startsWith('gate2.plugin.')),
    false,
  );
  // Also works identically when policy is omitted entirely.
  const withoutPolicy = runGate2({ ctx: makeCtx(), diffText: FULL_SCAN_SQL_DIFF });
  assert.equal(
    withoutPolicy.some((r) => r.ruleId.startsWith('gate2.plugin.')),
    false,
  );
});

test('policy-loader parses camelCase and snake_case plugin configs and rejects truthy non-booleans', () => {
  const camel = normalizeAntiSabotagePolicy({
    plugins: {
      snapshotReplay: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:4100',
        candidateUrl: 'http://127.0.0.1:4101',
        ignoreHeaders: ['Date', 'X-Request-Id'],
        ignoreBodyFields: ['meta.requestId', 'timestamp'],
        budgetMs: 2500,
      },
      sqlExplain: {
        enabled: true,
        databasePath: '/tmp/test.sqlite',
        minTableRows: { orders: 500, bad: -10, invalid: '100' },
        defaultMinRows: 100,
        preconditionFailureStatus: 'WARN',
        disallowFullTableScan: true,
        disallowTempBTree: true,
        budgetMs: 4000,
      },
    },
  });

  assert.equal(camel.plugins?.snapshotReplay.enabled, true);
  assert.equal(camel.plugins?.snapshotReplay.baseUrl, 'http://127.0.0.1:4100');
  assert.equal(camel.plugins?.snapshotReplay.candidateUrl, 'http://127.0.0.1:4101');
  assert.deepEqual(camel.plugins?.snapshotReplay.ignoreHeaders, ['Date', 'X-Request-Id']);
  assert.deepEqual(camel.plugins?.snapshotReplay.ignoreBodyFields, ['meta.requestId', 'timestamp']);
  assert.equal(camel.plugins?.snapshotReplay.budgetMs, 2500);

  assert.equal(camel.plugins?.sqlExplain.enabled, true);
  assert.equal(camel.plugins?.sqlExplain.databasePath, '/tmp/test.sqlite');
  assert.deepEqual(camel.plugins?.sqlExplain.minTableRows, { orders: 500 });
  assert.equal(camel.plugins?.sqlExplain.defaultMinRows, 100);
  assert.equal(camel.plugins?.sqlExplain.preconditionFailureStatus, 'WARN');
  assert.equal(camel.plugins?.sqlExplain.disallowTempBTree, true);
  assert.equal(camel.plugins?.sqlExplain.budgetMs, 4000);

  // snake_case & non-boolean enabled must stay false
  const snake = normalizeAntiSabotagePolicy({
    plugins: {
      snapshot_replay: { enabled: 'true' },
      sql_explain: { enabled: true, minTableRows: { users: 200 } },
    },
  });
  assert.equal(snake.plugins?.snapshotReplay.enabled, false);
  assert.equal(snake.plugins?.sqlExplain.enabled, true);
  assert.deepEqual(snake.plugins?.sqlExplain.minTableRows, { users: 200 });

  // loadBaseAntiSabotagePolicy loads plugins from base commit `.baton/policy.json`
  const repo = mkdtempSync(join(tmpdir(), 'baton-plugin-policy-'));
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
    mkdirSync(join(repo, '.baton'), { recursive: true });
    writeFileSync(
      join(repo, '.baton/policy.json'),
      JSON.stringify({
        plugins: {
          sqlExplain: { enabled: true, minTableRows: { orders: 1000 } },
        },
      }),
    );
    execFileSync('git', ['add', '.baton/policy.json'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'add policy'], { cwd: repo, stdio: 'ignore' });

    const loaded = loadBaseAntiSabotagePolicy(repo, 'main');
    assert.equal(loaded.present, true);
    assert.equal(loaded.policy.plugins?.snapshotReplay.enabled, false);
    assert.equal(loaded.policy.plugins?.sqlExplain.enabled, true);
    assert.deepEqual(loaded.policy.plugins?.sqlExplain.minTableRows, { orders: 1000 });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('snapshot_replay plugin: capture base + replay candidate pass with ignored headers/body fields', () => {
  const calls: Array<{ target: string; id: string }> = [];
  const requests: SnapshotRequest[] = [
    { id: 'get-orders', method: 'GET', path: '/api/orders?customer=1' },
    { id: 'post-quote', method: 'POST', path: '/api/quote', body: { sku: 'A1', qty: 2 } },
  ];

  const policy = normalizeAntiSabotagePolicy({
    plugins: {
      snapshotReplay: {
        enabled: true,
        ignoreHeaders: ['date', 'x-request-id'],
        ignoreBodyFields: ['meta.requestId', 'items.generatedAt'],
        budgetMs: 5000,
      },
    },
  });

  const results = runGate2({
    ctx: makeCtx(),
    diffText: INDEXED_SQL_DIFF,
    policy,
    pluginRuntime: {
      snapshotReplay: {
        requests,
        executor: (target, req): SnapshotResponse => {
          calls.push({ target, id: req.id });
          return {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'X-Request-Id': target === 'base' ? 'req-base' : 'req-cand',
              Date: target === 'base' ? 'Mon, 01 Jan 2026' : 'Tue, 02 Jan 2026',
            },
            body: {
              ok: true,
              meta: { requestId: target === 'base' ? '111' : '222', version: 1 },
              items: [{ id: 1, generatedAt: target === 'base' ? 100 : 200 }],
            },
          };
        },
      },
    },
  });

  const snapRes = results.find((r) => r.ruleId === 'gate2.plugin.snapshot_replay');
  assert.ok(snapRes);
  assert.equal(snapRes.status, 'PASS');
  assert.equal(snapRes.blocking, false);
  assert.match(snapRes.summary, /2 replayed, 2 captured from base/);
  assert.equal(calls.filter((c) => c.target === 'base').length, 2);
  assert.equal(calls.filter((c) => c.target === 'candidate').length, 2);
  assert.equal(
    results.some((r) => r.ruleId === 'gate2.plugin.snapshot_replay.budget_exceeded'),
    false,
  );
});

test('snapshot_replay plugin: detects status/header/body regressions and emits WARN when over budget', () => {
  const diffs = compareSnapshotResponses(
    { status: 200, headers: { 'x-mode': 'v1' }, body: { total: 42 } },
    { status: 201, headers: { 'x-mode': 'v2' }, body: { total: 99 } },
  );
  assert.equal(diffs.length, 3);

  const policy = normalizeAntiSabotagePolicy({
    plugins: {
      snapshotReplay: {
        enabled: true,
        budgetMs: 500,
      },
    },
  });

  const results = runGate2({
    ctx: makeCtx(),
    diffText: INDEXED_SQL_DIFF,
    policy,
    pluginRuntime: {
      snapshotReplay: {
        requests: [{ id: 'checkout', method: 'POST', path: '/api/checkout' }],
        elapsedMs: 1200, // exceeds 500ms budget
        executor: (target): SnapshotResponse =>
          target === 'base'
            ? { status: 200, headers: { 'content-type': 'application/json' }, body: { price: 100 } }
            : {
                status: 200,
                headers: { 'content-type': 'application/json' },
                body: { price: 105 },
              },
      },
    },
  });

  const snapRes = results.find((r) => r.ruleId === 'gate2.plugin.snapshot_replay');
  assert.ok(snapRes);
  assert.equal(snapRes.status, 'FAIL');
  assert.equal(snapRes.blocking, true);
  assert.match(snapRes.summary, /checkout.*body mismatch/);

  const budgetRes = results.find(
    (r) => r.ruleId === 'gate2.plugin.snapshot_replay.budget_exceeded',
  );
  assert.ok(budgetRes);
  assert.equal(budgetRes.status, 'WARN');
  assert.equal(budgetRes.blocking, false);
});

test('snapshot_replay plugin: default sandboxed command executor works end-to-end', () => {
  const inlineRunner = `
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      process.stdout.write(JSON.stringify({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { echo: payload.request.path }
      }));
    });
  `;
  const policy = normalizeAntiSabotagePolicy({
    plugins: {
      snapshotReplay: {
        enabled: true,
        command: [process.execPath, '-e', inlineRunner],
        budgetMs: 5000,
      },
    },
  });

  const results = runGate2({
    ctx: makeCtx(),
    diffText: INDEXED_SQL_DIFF,
    policy,
    pluginRuntime: {
      snapshotReplay: {
        requests: [{ id: 'ping', method: 'GET', path: '/ping' }],
      },
    },
  });

  const snapRes = results.find((r) => r.ruleId === 'gate2.plugin.snapshot_replay');
  assert.ok(snapRes);
  assert.equal(snapRes.status, 'PASS');
  assert.equal(snapRes.blocking, false);
});

test('sql_explain plugin: dataset-size precondition failure blocks with ERROR (or WARN) and never passes silently', () => {
  const db = new DatabaseSync(':memory:');
  try {
    seedOrdersDb(db, 10); // only 10 rows, far below required 500

    // Default preconditionFailureStatus = ERROR (blocking)
    const errPolicy = normalizeAntiSabotagePolicy({
      plugins: {
        sqlExplain: {
          enabled: true,
          minTableRows: { orders: 500 },
        },
      },
    });
    const errResults = runGate2({
      ctx: makeCtx(),
      diffText: INDEXED_SQL_DIFF,
      policy: errPolicy,
      pluginRuntime: { sqlExplain: { db } },
    });
    const errRes = errResults.find((r) => r.ruleId === 'gate2.plugin.sql_explain');
    assert.ok(errRes);
    assert.equal(errRes.status, 'ERROR');
    assert.equal(errRes.blocking, true);
    assert.equal(errRes.errorKind, 'env');
    assert.match(errRes.summary, /orders: 10 rows < required 500/);

    // Configured preconditionFailureStatus = WARN (non-blocking, still does not pass silently)
    const warnPolicy = normalizeAntiSabotagePolicy({
      plugins: {
        sqlExplain: {
          enabled: true,
          minTableRows: { orders: 500 },
          preconditionFailureStatus: 'WARN',
        },
      },
    });
    const warnResults = runGate2({
      ctx: makeCtx(),
      diffText: INDEXED_SQL_DIFF,
      policy: warnPolicy,
      pluginRuntime: { sqlExplain: { db } },
    });
    const warnRes = warnResults.find((r) => r.ruleId === 'gate2.plugin.sql_explain');
    assert.ok(warnRes);
    assert.equal(warnRes.status, 'WARN');
    assert.equal(warnRes.blocking, false);
    assert.match(warnRes.summary, /precondition failed/);

    // Missing minTableRows & defaultMinRows must also fail precondition rather than silently passing
    const unconfiguredPolicy = normalizeAntiSabotagePolicy({
      plugins: { sqlExplain: { enabled: true } },
    });
    const unconfResults = runGate2({
      ctx: makeCtx(),
      diffText: INDEXED_SQL_DIFF,
      policy: unconfiguredPolicy,
      pluginRuntime: { sqlExplain: { db } },
    });
    const unconfRes = unconfResults.find((r) => r.ruleId === 'gate2.plugin.sql_explain');
    assert.ok(unconfRes);
    assert.equal(unconfRes.status, 'ERROR');
    assert.equal(unconfRes.blocking, true);
  } finally {
    db.close();
  }
});

test('sql_explain plugin: flags full table scan on real SQLite DB and passes indexed query', () => {
  const db = new DatabaseSync(':memory:');
  try {
    seedOrdersDb(db, 200);

    const policy = normalizeAntiSabotagePolicy({
      plugins: {
        sqlExplain: {
          enabled: true,
          minTableRows: { orders: 100 },
          disallowFullTableScan: true,
        },
      },
    });

    // 1. Full table scan on unindexed `note` column -> FAIL
    const failResults = runGate2({
      ctx: makeCtx(),
      diffText: FULL_SCAN_SQL_DIFF,
      policy,
      pluginRuntime: { sqlExplain: { db } },
    });
    const failRes = failResults.find((r) => r.ruleId === 'gate2.plugin.sql_explain');
    assert.ok(failRes);
    assert.equal(failRes.status, 'FAIL');
    assert.equal(failRes.blocking, true);
    assert.match(failRes.summary, /full table scan on 'orders'/i);
    assert.equal(failRes.offending?.length, 1);
    assert.equal(failRes.offending?.[0].file, 'src/repo/orders.sql');

    // 2. Indexed query on `customer_id` -> PASS
    const passResults = runGate2({
      ctx: makeCtx(),
      diffText: INDEXED_SQL_DIFF,
      policy,
      pluginRuntime: { sqlExplain: { db } },
    });
    const passRes = passResults.find((r) => r.ruleId === 'gate2.plugin.sql_explain');
    assert.ok(passRes);
    assert.equal(passRes.status, 'PASS');
    assert.equal(passRes.blocking, false);
    assert.match(passRes.summary, /orders=200/);
  } finally {
    db.close();
  }
});

test('sql_explain plugin: opens temp SQLite databasePath read-only and extracts queries cleanly', () => {
  const extracted = extractChangedSqlQueries(parseUnifiedDiff(INDEXED_SQL_DIFF));
  assert.equal(extracted.length, 1);
  assert.deepEqual(extracted[0].tables, ['orders']);
  assert.equal(extracted[0].paramCount, 1);

  const dir = mkdtempSync(join(tmpdir(), 'baton-sql-explain-'));
  const dbPath = join(dir, 'test.sqlite');
  try {
    const setupDb = new DatabaseSync(dbPath);
    seedOrdersDb(setupDb, 150);
    setupDb.close();

    const policy = normalizeAntiSabotagePolicy({
      plugins: {
        sqlExplain: {
          enabled: true,
          databasePath: dbPath,
          defaultMinRows: 100,
        },
      },
    });

    const results = runGate2({
      ctx: makeCtx(),
      diffText: INDEXED_SQL_DIFF,
      policy,
    });
    const res = results.find((r) => r.ruleId === 'gate2.plugin.sql_explain');
    assert.ok(res);
    assert.equal(res.status, 'PASS');
    assert.equal(res.blocking, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
