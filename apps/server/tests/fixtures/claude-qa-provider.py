#!/usr/bin/python3
"""Claude stream fixture for QA provider configuration. Uses synthetic settings only."""
import json
import os
from pathlib import Path
import re
import sys

if '--version' in sys.argv:
    print('Claude Code 1.0.0')
    sys.exit()

def emit(message):
    print(json.dumps(message), flush=True)

for line in sys.stdin:
    message = json.loads(line)
    if message['type'] == 'control_request':
        emit({'type': 'control_response', 'response': {'subtype': 'success', 'request_id': message['request_id']}})
    elif message['type'] == 'user':
        emit({'type': 'system', 'subtype': 'init', 'session_id': 'qa-session', 'model': 'fixture-model'})
        qa_home = Path.home()
        configured = (
            qa_home.name == 'qa_author'
            and Path(os.environ['CLAUDE_CONFIG_DIR']) == qa_home / '.claude'
            and os.environ.get('ANTHROPIC_BASE_URL') == 'http://127.0.0.1:1'
            and os.environ.get('ANTHROPIC_MODEL') == 'fixture-model'
            and 'BATON_TEST_UNRELATED_SETTING' not in os.environ
        )
        token = os.environ.get('ANTHROPIC_AUTH_TOKEN')
        if configured and token == 'fixture-allowed':
            nonce = re.search(r'QA_PROBE_[0-9a-f-]{36}', message['message']['content']).group()
            Path('test_add.py').write_text(f'# {nonce}\nfrom calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n')
            detail = ''
        elif configured and token == 'fixture-expired':
            detail = '401 authentication_error'
        else:
            detail = 'Not logged in'
        emit({'type': 'result', 'is_error': bool(detail), 'session_id': 'qa-session', 'result': detail})
