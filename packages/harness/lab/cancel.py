"""Supervised cancellation entry point; the unsafe SIGTERM-only probe is retired."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # shared modules in packages/harness/
import argparse
import json
from adapters import cancel_case

if __name__ == '__main__':
    p=argparse.ArgumentParser()
    p.add_argument('harness',choices=['claude','codex','dsh'])
    p.add_argument('--mode',choices=['native','forced','crash'],default='native')
    a=p.parse_args()
    result=cancel_case(a.harness,a.mode)
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result.get('passed') else 1)
