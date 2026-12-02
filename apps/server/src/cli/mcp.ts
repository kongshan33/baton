import { createInterface } from 'node:readline';
import { call, markChannel } from '../server/client.js';
import { mcpMethods } from '../server/app.js';
import { inputSchema } from '../server/schemas.js';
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
        capabilities: { tools: {} },
        serverInfo: { name: 'baton', version: '0.4.0' },
      };
    } else if (!initialized) throw new Error('initialize required');
    else if (m.method === 'ping') result = {};
    else if (m.method === 'tools/list') {
      const names = (await call(url, tokenFile, 'capabilities')) as unknown as string[];
      result = {
        tools: names.map((name) => ({
          name,
          description:
            name === 'baton_propose_task'
              ? 'Propose a task draft or merge into an existing DRAFT (never starts execution or creates worktrees); project and role are credential-bound.'
              : 'Baton ' + name + '; project and role are credential-bound.',
          inputSchema: inputSchema(name),
        })),
      };
    } else if (m.method === 'tools/call') {
      if (!(mcpMethods as readonly string[]).includes(m.params?.name))
        throw new Error('unknown tool');
      try {
        const value = await call(url, tokenFile, m.params.name, m.params.arguments ?? {});
        result = { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false };
      } catch (error) {
        result = {
          content: [{ type: 'text', text: error instanceof Error ? error.message : 'tool failed' }],
          isError: true,
        };
      }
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
