import { createInterface } from 'node:readline';
import { call, markChannel } from '../server/client.js';
import { mcpMethods } from '../server/app.js';
import { inputSchema } from '../server/schemas.js';
import type { DraftHandoff } from '../server/types.js';
import { cardDocument, cardFields, cardResource, cardTool } from './draft-card.js';

function description(name: string) {
  if (name === cardTool)
    return 'Show an inline read-only draft checklist. Pass exactly projectId, taskId and revision from the latest DRAFT handoff. Checked means read only. Never use it as approval, execution or acceptance. Keep the Web link and short code available.';
  if (name === 'baton_propose_task')
    return 'Create or merge a DRAFT in the credential project. Never starts execution. Use a stable inputId (up to 200 characters). Show handoff.url as a link with handoff.label or give handoff.fallback. After a timeout query baton_task_status with the original inputId. Never resubmit automatically.';
  if (name === 'baton_task_status')
    return 'Read current progress and needsYou in projectId by full taskId or by source="proposal" and the original inputId. Never guess from a short code. If found, show handoff.url or handoff.fallback. A missing result does not authorize resubmission.';
  return 'Baton ' + name + '; project and role are credential-bound.';
}

// The service URL is supplied by the local MCP configuration, never by the proposal.
// Accept only its canonical loopback origin and the exact, versioned A2 locator.
function handoffUrl(base: string, { projectId, taskId, revision, path }: DraftHandoff) {
  if (!URL.canParse(base)) return;
  const { origin, protocol, hostname, port } = new URL(base);
  if (
    protocol !== 'http:' ||
    hostname !== '127.0.0.1' ||
    port === '0' ||
    (base !== origin && base !== origin + '/') ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(revision) ||
    path !== '/?' + new URLSearchParams({ project: projectId, handoff: taskId, revision })
  )
    return;
  return origin + path;
}

function draftReceipt(base: string, project: string, requestedTask: unknown, value: unknown) {
  // Older services omit handoff. A status miss carries only found and pending.
  if (!value || typeof value !== 'object' || !('handoff' in value)) return value;
  const handoff = value.handoff as DraftHandoff;
  if (!handoff || typeof handoff !== 'object') throw new Error('invalid draft receipt');
  const { projectId, taskId, shortId, state, revision, path } = handoff;
  if (
    projectId !== project ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(projectId) ||
    typeof taskId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(taskId) ||
    typeof shortId !== 'string' ||
    !/^[A-F0-9]{4}$/.test(shortId) ||
    typeof state !== 'string' ||
    !/^[A-Z][A-Z_0-9]{0,63}$/.test(state) ||
    ('status' in value && value.status !== state) ||
    ('taskId' in value && value.taskId !== taskId) ||
    (requestedTask !== undefined && requestedTask !== taskId)
  )
    throw new Error('draft receipt does not match the request');
  const url = handoffUrl(base, handoff);
  return {
    ...value,
    handoff: {
      projectId,
      taskId,
      shortId,
      state,
      ...(url ? { revision, path, url, label: state === 'DRAFT' ? '查看草稿' : '查看进度' } : {}),
      fallback:
        state === 'DRAFT'
          ? `从菜单栏打开 Baton，在项目 ${projectId} 中查找短号 ${shortId}。如有多条匹配，请核对完整任务编号后选择。`
          : `已离开草稿。从菜单栏打开 Baton，在项目 ${projectId} 中查看任务 ${taskId}。`,
    },
  };
}

export async function callMcpTool(
  base: string,
  project: string,
  name: string,
  args: Record<string, unknown>,
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
) {
  if (!(mcpMethods as readonly string[]).includes(name)) throw new Error('unknown tool');
  const proposal = name === 'baton_propose_task';
  try {
    const value = await send(name, args);
    if (name === cardTool) {
      if (
        args.projectId !== project ||
        typeof args.taskId !== 'string' ||
        typeof args.revision !== 'string'
      )
        throw new Error('invalid draft locator');
      const raw = (value as { handoff?: DraftHandoff } | null)?.handoff;
      if (!raw || raw.state !== 'DRAFT' || args.revision !== raw.revision)
        throw new Error('draft changed, reload before continuing');
      // Never spread a server result into either channel. Keep text-only clients on the handoff.
      const locator = draftReceipt(base, project, args.taskId, { handoff: raw }) as {
        handoff: DraftHandoff & { url?: string };
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(locator) }],
        ...(locator.handoff.url ? { structuredContent: { ...cardFields(value), ...locator } } : {}),
        isError: false,
      };
    }
    const receipt =
      proposal || name === 'baton_task_status'
        ? draftReceipt(base, project, args.taskId, value)
        : value;
    return { content: [{ type: 'text', text: JSON.stringify(receipt) }], isError: false };
  } catch (error) {
    let text = error instanceof Error ? error.message : 'tool failed';
    if (
      proposal &&
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError' || text === 'fetch failed')
    )
      text =
        'Proposal result unknown. Query baton_task_status with projectId, source="proposal" and the original inputId. Do not resubmit automatically.';
    return { content: [{ type: 'text', text }], isError: true };
  }
}

if (import.meta.main) {
  const [url, tokenFile] = process.argv.slice(2);
  markChannel('mcp');
  // The bridge marks every request as mcp, so even a local credential gets mcp permissions; it still
  // refuses to start with one, so the user notices and configures an MCP credential (design 1.2).
  const self = (await call(url, tokenFile, 'identity')) as {
    channelClass?: string;
    projects?: string[];
  };
  if (self.channelClass === 'local') {
    console.error(
      'refusing to start: this is the local user credential; configure the MCP client with an MCP credential',
    );
    process.exit(2);
  }
  if (!Array.isArray(self.projects) || self.projects.length !== 1 || self.projects[0] === '*') {
    console.error(
      'refusing to start: MCP credentials must be scoped to a single project (R12.3, R23.9)',
    );
    process.exit(2);
  }
  let initialized = false;
  const capabilities = async () => (await call(url, tokenFile, 'capabilities')) as string[];
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let m: any;
    try {
      if (Buffer.byteLength(line) > 262144) throw new Error('request too large');
      m = JSON.parse(line);
      if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') throw new Error('invalid request');
      if (m.method.startsWith('notifications/')) continue;
      let result: unknown;
      if (m.method === 'initialize') {
        initialized = true;
        result = {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'baton', version: '0.4.0' },
        };
      } else if (!initialized) throw new Error('initialize required');
      else if (m.method === 'ping') result = {};
      else if (m.method === 'resources/list') {
        result = { resources: (await capabilities()).includes(cardTool) ? [cardResource] : [] };
      } else if (m.method === 'resources/templates/list') {
        result = { resourceTemplates: [] };
      } else if (m.method === 'resources/read') {
        if (m.params?.uri !== cardResource.uri || !(await capabilities()).includes(cardTool)) {
          process.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: m.id ?? null,
              error: { code: -32002, message: 'resource not found' },
            }) + '\n',
          );
          continue;
        }
        result = {
          contents: [
            {
              uri: cardResource.uri,
              mimeType: cardResource.mimeType,
              text: cardDocument(),
              _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
            },
          ],
        };
      } else if (m.method === 'tools/list') {
        const names = await capabilities();
        const hint = names.includes(cardTool)
          ? ' For an interactive checklist, call baton_draft_card on a current DRAFT handoff, using its exact projectId, taskId and revision.'
          : '';
        result = {
          tools: names.map((name) => ({
            name,
            description:
              description(name) +
              (name === 'baton_propose_task' || name === 'baton_task_status' ? hint : ''),
            ...(name === cardTool
              ? {
                  annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
                  _meta: { ui: { resourceUri: cardResource.uri, visibility: ['model'] } },
                }
              : {}),
            inputSchema: inputSchema(name),
          })),
        };
      } else if (m.method === 'tools/call') {
        result = await callMcpTool(
          url,
          self.projects[0],
          m.params?.name,
          m.params?.arguments ?? {},
          (name, args) => call(url, tokenFile, name, args),
        );
      } else {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: m.id ?? null,
            error: { code: -32601, message: 'method not found' },
          }) + '\n',
        );
        continue;
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id ?? null, result }) + '\n');
    } catch (error) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: m?.id ?? null,
          error: {
            code: error instanceof SyntaxError ? -32700 : -32600,
            message: error instanceof Error ? error.message : 'invalid request',
          },
        }) + '\n',
      );
    }
  }
}
