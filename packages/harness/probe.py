"""Compatibility entry point for the supervised P0 acceptance probes."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import time
import uuid

ROOT = Path(__file__).resolve().parents[2]  # repository root
WORK = ROOT / 'work' / 'p0'

def environment():
    env = os.environ.copy()
    # Use native login, never silently switch to a discovered API key.
    for key in ('OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDECODE'):
        env.pop(key, None)
    return env

def fixture(name):
    path=WORK / 'runs' / (time.strftime('%Y%m%d-%H%M%S')+'-'+name+'-'+uuid.uuid4().hex[:6])
    path.mkdir(parents=True)
    subprocess.run(['git','init','-q',str(path)], check=True)
    (path/'add.py').write_text('def add(a, b):\n    return a - b\n')
    (path/'test_add.py').write_text('from add import add\nassert add(2, 3) == 5\nassert add(-1, 1) == 0\nprint("BATON_TEST_PASS")\n')
    return path


if __name__ == '__main__':
    from adapters import basic_case
    parser=argparse.ArgumentParser()
    parser.add_argument('harness',choices=['codex','claude','dsh'])
    result=basic_case(parser.parse_args().harness)
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result.get('passed') else 1)
