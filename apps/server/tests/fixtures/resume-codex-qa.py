"""Reopen the stopped ordinary QA session against the test's loopback provider."""
import json
from pathlib import Path
import sqlite3
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / 'packages/harness/runtime'))
import worker

root = Path(sys.argv[1])
run_id = sys.argv[2]
with sqlite3.connect(root / 'native.sqlite') as db:
    job = json.loads(db.execute('SELECT doc FROM jobs WHERE id=?', (run_id,)).fetchone()[0])
assert job['state'] == 'stopped' and job['cleanup']['quiescent']
profile = job['sandboxEvidence']['profile']
enforcement = job['sandboxEvidence']['enforcement']
client, sid = worker.start_codex_qa(root, root / 'runtime', job, job['config'], run_id)
try:
    assert sid == job['sessionId'] and client.qa_permissions == profile
    assert job['sandboxEvidence']['enforcement'] == enforcement and job['sandboxEvidence']['passed']
    turn = worker.adapter.submit('codex', client, sid, 'QA_RESUME_CHECK')
    result = worker.adapter.finish('codex', client, turn, timeout=30)
    assert result['params']['turn']['status'] == 'completed'
finally:
    assert client.close()['quiescent']
print('resumed')
