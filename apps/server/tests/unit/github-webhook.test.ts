import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { serveGithubWebhook } from '../../src/cli/github-webhook.js';
test('signed GitHub ingress journals before acknowledgement and preserves the source sequence across restart and redelivery', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'baton-webhook-'));
  const secret = Buffer.from('isolated signed webhook test secret');
  const sent: { event: string; payload: any; seq?: number }[] = [];
  let offline = true;
  const config = {
    directory,
    secret,
    repositoryId: '100',
    projectId: 'demo',
    port: 0,
    stream: async () => ({ highest: 4, contiguous: 4 }),
    send: async (event: string, payload: unknown, seq?: number) => {
      if (offline) throw new Error('offline');
      sent.push({ event, payload, seq });
    },
  };
  let host = await serveGithubWebhook(config);
  const guid = randomUUID(),
    sha = '1'.repeat(40);
  const run = {
    repository: { id: 100 },
    action: 'completed',
    workflow_run: {
      event: 'push',
      id: 18,
      head_branch: 'main',
      head_sha: sha,
      conclusion: 'failure',
    },
  };
  const post = (body: object, id = guid, key = secret, event = 'workflow_run') => {
    const raw = JSON.stringify(body, null, 2);
    return fetch('http://127.0.0.1:' + (host.server.address() as AddressInfo).port + '/github', {
      method: 'POST',
      headers: {
        'x-github-delivery': id,
        'x-github-event': event,
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', key).update(raw).digest('hex'),
      },
      body: raw,
    });
  };
  try {
    assert.equal((await post(run, guid, Buffer.from('wrong'))).status, 401);
    assert.equal((await post({ ...run, repository: { id: 101 } })).status, 403);
    assert.equal((await post(run)).status, 202);
    assert.equal((await post(run)).status, 202);
    assert.equal(
      (await post({ ...run, workflow_run: { ...run.workflow_run, id: 19 } })).status,
      409,
    );
    await host.close();
    offline = false;
    host = await serveGithubWebhook(config);
    const until = Date.now() + 5000;
    while (!sent.some((s) => s.seq === 5) && Date.now() < until) await wait(20);
    assert.deepEqual(
      sent.filter((x) => x.seq).map((x) => [x.seq, x.payload.workflow_run.id]),
      [[5, 18]],
    );
    const at = sent.find((x) => x.event === 'heartbeat')!.payload.sentAt;
    assert.equal((await post(run)).status, 202);
    assert.equal(
      (
        await post(
          { repository: { id: 100 }, zen: 'fixture', hook_id: 7, hook: { id: 7 } },
          randomUUID(),
          secret,
          'ping',
        )
      ).status,
      202,
    );
    assert.equal(sent.filter((x) => x.seq).length, 1);
    assert.ok(
      sent.some(
        (x) => x.event === 'heartbeat' && x.payload.highest === 5 && x.payload.sentAt >= at,
      ),
    );
    await assert.rejects(serveGithubWebhook({ ...config, repositoryId: '200' }), /already bound/);
  } finally {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('native history reserves a missing delivery, paginates and asks GitHub to resend the original large ID', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'baton-hook-gap-'));
  const secret = Buffer.from('verified hook coverage fixture');
  const sent: { event: string; seq?: number; highest?: number }[] = [];
  const host = await serveGithubWebhook({
    directory,
    projectId: 'drill',
    repositoryId: '1',
    port: 0,
    secret,
    stream: async () => ({ highest: 0, contiguous: 0 }),
    send: async (event, payload, seq) => {
      sent.push({ event, seq, highest: (payload as { highest?: number }).highest });
    },
  });
  const url = 'http://127.0.0.1:' + (host.server.address() as AddressInfo).port + '/github';
  const post = async (event: string, guid: string, body: object) => {
    const raw = JSON.stringify(body);
    return (
      await fetch(url, {
        method: 'POST',
        headers: {
          'x-github-event': event,
          'x-github-delivery': guid,
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
        },
        body: raw,
      })
    ).status;
  };
  const guid = randomUUID(),
    id = '3858956572967305216',
    at = new Date().toISOString(),
    requests: string[] = [],
    pages: (string | undefined)[] = [];
  const history = {
    page: async (cursor?: string) => {
      pages.push(cursor);
      return cursor
        ? { rows: [{ id, guid, event: 'push', delivered_at: at }] }
        : { rows: [], next: 'next' };
    },
    redeliver: async (id: string) => {
      requests.push(id);
    },
  };
  try {
    assert.equal(
      await post('ping', randomUUID(), {
        repository: { id: 1 },
        zen: 'fixture',
        hook_id: 7,
        hook: { id: 7 },
      }),
      202,
    );
    await host.reconcile(history);
    assert.deepEqual(pages, [undefined, 'next']);
    assert.ok(sent.some((s) => s.event === 'heartbeat' && s.highest === 1));
    // Exercise the delivery retry immediately by advancing only its eligibility clock in this test.
    const { DatabaseSync } = await import('node:sqlite');
    const { readdirSync } = await import('node:fs');
    const dir = join(directory, 'github-webhooks');
    const journal = new DatabaseSync(
      join(dir, readdirSync(dir).find((f) => f.endsWith('.sqlite'))!),
    );
    try {
      journal.prepare('UPDATE missing SET retry_at=0').run();
    } finally {
      journal.close();
    }
    await host.reconcile(history);
    await host.reconcile(history);
    assert.deepEqual(requests, [id]);
    assert.equal(
      await post('push', guid, { repository: { id: 1 }, ref: 'refs/heads/docs', commits: [] }),
      202,
    );
    await host.reconcile(history);
    assert.deepEqual(
      sent.filter((s) => s.seq).map((s) => s.seq),
      [1],
    );
    assert.deepEqual(requests, [id]);
  } finally {
    await host.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
