"""No-model, fresh-process CLI acceptance against the disposable ACP fixture."""
from pathlib import Path
import json, subprocess, tempfile, time, shutil, sqlite3

root = Path.cwd()
directory = Path(tempfile.mkdtemp(prefix='cli-smoke-', dir=root / 'work/p2'))
workspace = directory / 'repo'
workspace.mkdir()
state = directory / 'state'
binary = shutil.which('node')
entry = str(root / 'apps/server/dist/cli/native.js')

def save(name, obj):
    path = directory / name
    path.write_text(json.dumps(obj))
    return str(path)

def cmd(*args, ok=True):
    result = subprocess.run([binary, entry, str(state), *args], capture_output=True, text=True, timeout=15)
    assert (result.returncode == 0) == ok, (args, result.stderr)
    return json.loads(result.stdout) if ok else result.stderr

config = save('agent.json', {'id': 'custom', 'kind': 'acp', 'command': ['/usr/local/bin/python3', str(root / 'apps/server/tests/fixtures/acp-fixture.py')], 'version': '1', 'environment': 'minimal', 'declared': ['execute', 'readonly']})
assert cmd('register', config)['developerEnabled'] is False
policy = save('policy.json', {'projectId': 'p', 'source': 'authorized isolated local CLI smoke', 'workspaces': [str(workspace)], 'actions': ['launch', 'deliver']})
cmd('custom', 'policy', policy)
task = save('task.json', {'projectId': 'p', 'goal': 'write fixture', 'scope': 'fixture', 'acceptance': ['write'], 'workspace': str(workspace)})
task_id = cmd('custom', 'create', task)['id']
try:
    (workspace / 'rules.md').write_text('project architecture fact')
    options = save('options.json', {'roles': ['coordinator', 'developer'], 'kind': 'architecture'})
    memory = cmd('custom', 'memory-import', task_id, 'rules.md', options)
    (workspace / 'coordinator.md').write_text('COORDINATOR_CONTEXT_CANARY')
    private_options = save('coordinator-options.json', {'roles': ['coordinator'], 'kind': 'notes'})
    cmd('custom', 'memory-import', task_id, 'coordinator.md', private_options)
    assert cmd('custom', 'memory-search', task_id, 'architecture')[0]['id'] == memory['id']
    snapshot = cmd('custom', 'context', task_id)
    assert 'write fixture' in cmd('custom', 'page', task_id, snapshot['id'], '0')['text']
    cmd('custom', 'queue', task_id)
    assert 'no current passing probe' in cmd('custom', 'launch', task_id, ok=False)
    cmd('custom', 'probe-launch', task_id)
    deadline = time.monotonic() + 20
    while True:
        cmd('custom', 'step')
        facts = cmd('custom', 'show', task_id)
        if facts['task']['activeRun'] is None:
            break
        assert time.monotonic() < deadline, 'CLI launch did not settle'
        time.sleep(.1)
    assert (workspace / 'written.txt').exists()
    assert len(facts['attempts']) == 1
    with sqlite3.connect(state / 'native/native.sqlite') as db:
        job = json.loads(db.execute('SELECT doc FROM jobs').fetchone()[0])
        assert 'COORDINATOR_CONTEXT_CANARY' not in job['prompt']
    cmd('custom', 'handoff', task_id)
    cmd('custom', 'revise', task_id, 'updated fixture requirement')
    cmd('custom', 'pause', task_id)
    cmd('custom', 'memory-deprecate', task_id, memory['id'])
    assert cmd('custom', 'memory-search', task_id, 'architecture') == []
    cmd('custom', 'memory-reindex')
finally:
    cmd('custom', 'cancel', task_id)
    cmd('custom', 'step')
assert cmd('custom', 'show', task_id)['task']['status'] == 'CANCELLED'
summary = 'PASS: fresh-process CLI register, role gate, policy, task, knowledge, context, native ACP launch, recovery, handoff, revise, pause, deprecate, reindex and cancel\nDirectory: ' + str(directory) + '\n'
(root / 'work/p2/CLI-CHECK.txt').write_text(summary)
print(summary)
