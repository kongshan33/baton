import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { DraftCard } from '../server/types.js';

export const cardTool = 'baton_draft_card';
export const cardResource = {
  uri: 'ui://baton/draft-card-v1.html',
  name: 'Baton draft checklist',
  mimeType: 'text/html;profile=mcp-app',
};

function template() {
  return readFileSync(new URL(import.meta.resolve('#draft-card')), 'utf8');
}

// The cacheable resource never contains a task, account, local URL or credential.
export function cardDocument() {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">' +
    template() +
    '</body></html>'
  );
}

export function cardFields(value: unknown) {
  const { title, projectName, acceptance } = (value ?? {}) as DraftCard;
  if (
    typeof projectName !== 'string' ||
    !projectName.trim() ||
    typeof title !== 'string' ||
    !title.trim() ||
    !Array.isArray(acceptance) ||
    acceptance.some((x) => typeof x !== 'string')
  )
    throw new Error('invalid draft snapshot');
  return { title, projectName, acceptance };
}

// Chat-only fallback: supply the authorized structuredContent on stdin. The fragment
// does not contain the adapter, the rest of the tool result or a network client.
export function cardFragment(content: unknown) {
  const fields = cardFields(content);
  const { handoff } = content as DraftCard & { handoff: { url?: string } };
  const { projectId, taskId, revision, shortId, state, url } = handoff;
  const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v);
  const path = '/?' + new URLSearchParams({ project: projectId, handoff: taskId, revision });
  if (
    !id(projectId) ||
    !id(taskId) ||
    state !== 'DRAFT' ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(revision) ||
    typeof shortId !== 'string' ||
    !/^[A-F0-9]{4}$/.test(shortId) ||
    typeof url !== 'string' ||
    !URL.canParse(url) ||
    !/^http:\/\/127\.0\.0\.1(:[1-9][0-9]*)?$/.test(new URL(url).origin) ||
    url !== new URL(url).origin + path
  )
    throw new Error('invalid draft link');
  const snapshot = { ...fields, handoff: { projectId, taskId, revision, shortId, state, url } };
  const data = encodeURIComponent(JSON.stringify(snapshot));
  const key = createHash('sha256').update(data).digest('hex').slice(0, 16);
  const html = template()
    .replaceAll('bt-draft', 'bt-draft-' + key)
    .replace('data-snapshot=""', () => 'data-snapshot="' + data + '"');
  if (Buffer.byteLength(html) >= 1_000_000) throw new Error('use the Web handoff for this draft');
  return html;
}

if (import.meta.main) {
  try {
    process.stdout.write(cardFragment(JSON.parse(readFileSync(0, 'utf8'))));
  } catch {
    console.error('Card unavailable. Use the original Baton link or project and short code.');
    process.exitCode = 1;
  }
}
