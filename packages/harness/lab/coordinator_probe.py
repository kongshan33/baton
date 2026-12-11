"""Run serial coordinator probes against installed CLIs in isolated work/p0 repositories."""
import argparse
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'packages/harness'))
from adapters import env_for

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('harness', nargs='*', metavar='claude|codex')
    parser.add_argument('--state-dir', type=Path,
                        help='Record fresh observations for the matching builtin in this stopped service.')

    args = parser.parse_args()
    if any(name not in ('claude', 'codex') for name in args.harness):
        parser.error('expected claude or codex')
    target = [str(args.state_dir.resolve())] if args.state_dir else []
    subprocess.run(['npm', 'run', 'build:test'], cwd=ROOT, check=True)
    failed = False
    for name in args.harness or ['claude', 'codex']:
        result = subprocess.run(
            ['node', 'apps/server/build/tests/live/coordinator-probe.js', name, *target],
            cwd=ROOT, env=None if target else env_for(name), check=False)
        failed |= result.returncode != 0
    sys.exit(int(failed))
