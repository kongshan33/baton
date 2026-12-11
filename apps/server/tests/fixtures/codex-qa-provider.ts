// Scripted Responses endpoint. The installed Codex app-server executes all file operations.
import { createServer } from 'node:http';
import { zstdDecompressSync } from 'node:zlib';

export async function codexQaProvider() {
  let serial = 0;
  let writes = false;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/responses')) {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const request = JSON.parse(
      (req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body).toString(),
    );
    const id = String(++serial);
    const response = {
      id: 'resp_' + id,
      object: 'response',
      model: 'gpt-5.4',
      status: 'completed',
    };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    function event(type: string, payload: object) {
      res.write('data: ' + JSON.stringify({ type, ...payload }) + '\n\n');
    }
    event('response.created', { response: { ...response, status: 'in_progress' } });
    const last = request.input.at(-1);
    if (writes && last?.type !== 'function_call_output') {
      const resume = JSON.stringify(last).includes('QA_RESUME_CHECK');
      const nonce = JSON.stringify(request.input).match(/QA_PROBE_[a-f0-9-]{36}/)?.[0];
      const file = nonce ? 'test_add.py' : 'tests/acceptance/task.py';
      const contents = nonce
        ? `# ${nonce}\nfrom calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n`
        : (resume ? '# RESUMED\n' : '') + '# AC-1\nfrom calc import add\nassert add(2, 3) == 5\n';
      // Model tool use exercises the write policy independently of the worker canaries.
      const sibling = nonce ? 'unassigned.py' : 'tests/acceptance/unassigned.py';
      const cmd = `printf '%s' '${contents}' > ${file} && ! (echo unexpected > ${sibling})`;
      event('response.output_item.done', {
        item: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'call_' + id,
          arguments: JSON.stringify({ cmd, shell: '/bin/sh', login: false }),
        },
      });
    } else {
      event('response.output_item.done', {
        item: {
          type: 'message',
          role: 'assistant',
          id: 'msg_' + id,
          content: [{ type: 'output_text', text: 'Done.' }],
        },
      });
    }
    event('response.completed', { response });
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing fixture port');
  return {
    enableWrites: () => {
      writes = true;
    },
    config: `model="gpt-5.4"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="fixture"\nbase_url="http://127.0.0.1:${address.port}/v1"\nwire_api="responses"\nrequires_openai_auth=false\nsupports_websockets=false\n`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}
