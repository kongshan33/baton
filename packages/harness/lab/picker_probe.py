"""Real-environment macOS FolderPicker frontmost and TCC probe (Task 22.17).

All probe state and fixture repositories stay strictly inside work/p0/.
Never prints credentials, auth files, full environment variables, or file contents.
"""
import argparse
import errno
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
WORK_P0 = (ROOT / 'work/p0').resolve()
HARNESS_DIR = ROOT / 'packages/harness'
if str(HARNESS_DIR) not in sys.path:
    sys.path.insert(0, str(HARNESS_DIR))

try:
    from supervisor import TreeGuard
except ImportError:
    TreeGuard = None

DEFAULT_TIMEOUT_SECONDS = 300

PICKER_ARGV = [
    '/usr/bin/osascript',
    '-e',
    'tell current application to activate',
    '-e',
    'POSIX path of (choose folder with prompt "选择要导入的 Git 仓库" default location (path to home folder))',
]


def safe_env():
    """Minimal environment matching apps/server/src/projects/picker.ts."""
    return {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'TMPDIR') if k in os.environ}


def command_output(argv, timeout=10):
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=safe_env())
        return proc.stdout.strip() if proc.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def system_info():
    return {
        'platform': sys.platform,
        'macOS': command_output(['/usr/bin/sw_vers', '-productVersion']),
        'build': command_output(['/usr/bin/sw_vers', '-buildVersion']),
        'git': command_output(['git', '--version']),
        'timestampUtc': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    }


def cleanup_process(proc, guard=None):
    """Terminate a process group and verify quiescence via TreeGuard when available."""
    if guard is not None:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            pass
        deadline = time.monotonic() + 2.0
        while proc.poll() is None and time.monotonic() < deadline:
            time.sleep(0.05)
        result = guard.stop()
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        return {
            'quiescent': bool(result.get('quiescent')),
            'remaining': result.get('remaining', []),
            'errors': result.get('errors', []),
        }
    for sig, wait_s in ((signal.SIGTERM, 2.0), (signal.SIGKILL, 2.0)):
        if proc.poll() is not None:
            break
        try:
            os.killpg(proc.pid, sig)
        except OSError:
            pass
        deadline = time.monotonic() + wait_s
        while proc.poll() is None and time.monotonic() < deadline:
            time.sleep(0.05)
    quiescent = proc.poll() is not None
    if quiescent:
        try:
            os.killpg(proc.pid, 0)
            quiescent = False
        except ProcessLookupError:
            quiescent = True
        except PermissionError:
            quiescent = False
    return {'quiescent': quiescent, 'remaining': [] if quiescent else [proc.pid], 'errors': []}


def check_tcc_roots():
    """Non-destructive opendir/readdir errno probe on ~/Documents and ~/Desktop.

    Reads no file contents and records no directory entry names.
    """
    home = Path.home()
    results = {}
    for name in ('Documents', 'Desktop'):
        target = home / name
        entry = {'target': f'~/{name}', 'exists': target.exists()}
        try:
            with os.scandir(target) as it:
                next(it, None)
            entry['status'] = 'ok'
            entry['errno'] = None
        except OSError as exc:
            code = errno.errorcode.get(exc.errno, str(exc.errno))
            entry['status'] = 'tcc_denied' if code in ('EPERM', 'EACCES') else 'error'
            entry['errno'] = code
        results[name] = entry
    return results


def frontmost_app(timeout=5):
    """Query the current frontmost macOS application name (interactive sessions only)."""
    return command_output(
        [
            '/usr/bin/osascript',
            '-e',
            'tell application "System Events" to get name of first application process whose frontmost is true',
        ],
        timeout=timeout,
    )


def ensure_fixture_repo(stage: Path) -> Path:
    """Create a tiny isolated git repo inside work/p0 for interactive picker testing."""
    repo = stage / 'fixture-repo'
    repo.mkdir(parents=True, exist_ok=True)
    subprocess.run(['git', 'init', '-q'], cwd=repo, check=True, timeout=15, env=safe_env())
    (repo / 'README.md').write_text('isolated picker fixture\n', encoding='utf-8')
    subprocess.run(['git', 'add', 'README.md'], cwd=repo, check=True, timeout=15, env=safe_env())
    subprocess.run(
        [
            'git',
            '-c',
            'commit.gpgSign=false',
            '-c',
            'user.name=Baton Probe',
            '-c',
            'user.email=probe@example.invalid',
            'commit',
            '-qm',
            'test: create picker probe fixture',
        ],
        cwd=repo,
        check=True,
        timeout=15,
        env=safe_env(),
    )
    return repo.resolve()


def run_interactive_picker(mode: str, stage: Path, timeout_s: int):
    """Run one bounded osascript folder picker in a new process group.

    Only selections inside work/p0/ are accepted as valid probe targets.
    """
    fixture_repo = ensure_fixture_repo(stage)
    proc = subprocess.Popen(
        PICKER_ARGV,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=safe_env(),
        start_new_session=True,
    )
    guard = TreeGuard(proc) if TreeGuard is not None else None
    frontmost_samples = []
    stop_sampling = threading.Event()

    def sample_frontmost():
        # Sample briefly after launch to record whether the dialog came to the front.
        for delay_s in (0.6, 1.5):
            if stop_sampling.wait(delay_s) or proc.poll() is not None:
                return
            app = frontmost_app(timeout=3)
            if app is not None:
                frontmost_samples.append(app)

    sampler = threading.Thread(target=sample_frontmost, daemon=True)
    sampler.start()
    timed_out = False
    stdout = ''
    stderr = ''
    try:
        stdout, stderr = proc.communicate(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        timed_out = True
    finally:
        stop_sampling.set()
        sampler.join(timeout=2)
        cleanup = cleanup_process(proc, guard)

    result = {
        'mode': mode,
        'fixtureRepo': str(fixture_repo),
        'timeoutSeconds': timeout_s,
        'timedOut': timed_out,
        'exitCode': proc.returncode,
        'frontmostSamples': frontmost_samples,
        'cleanup': cleanup,
    }
    if timed_out:
        result['status'] = 'timeout'
        return result
    if proc.returncode != 0:
        if '(-128)' in stderr:
            result['status'] = 'cancelled'
        else:
            result['status'] = 'failed'
            result['stderr'] = stderr.strip()[:256]
        return result

    raw_path = stdout.rstrip('\r\n').rstrip('/') or '/'
    try:
        selected = Path(raw_path).resolve(strict=True)
    except OSError:
        result['status'] = 'missing_path'
        return result

    try:
        selected.relative_to(WORK_P0)
    except ValueError:
        result['status'] = 'rejected_outside_work_p0'
        result['withinWorkP0'] = False
        return result

    top = command_output(['git', '-C', str(selected), 'rev-parse', '--show-toplevel'], timeout=10)
    result['withinWorkP0'] = True
    result['selected'] = str(selected)
    if top:
        root = str(Path(top).resolve())
        result['status'] = 'picked'
        result['repoRoot'] = root
        result['relocated'] = root != str(selected)
    else:
        result['status'] = 'not_git_repo'
    return result


def parse_args(argv):
    parser = argparse.ArgumentParser(description='macOS FolderPicker frontmost & TCC probe (Task 22.17)')
    parser.add_argument(
        '--mode',
        choices=('terminal', 'launchd'),
        help='Run interactive osascript folder picker check for the given service launch mode',
    )
    parser.add_argument(
        '--tcc-check',
        action='store_true',
        help='Run non-destructive opendir/readdir errno check on ~/Documents and ~/Desktop',
    )
    parser.add_argument(
        '--timeout',
        type=int,
        default=DEFAULT_TIMEOUT_SECONDS,
        help='Timeout in seconds for interactive picker (default: 300)',
    )
    args = parser.parse_args(argv)
    if not args.mode and not args.tcc_check:
        parser.error('specify --tcc-check and/or --mode terminal|launchd')
    if args.timeout <= 0 or args.timeout > DEFAULT_TIMEOUT_SECONDS:
        parser.error(f'--timeout must be between 1 and {DEFAULT_TIMEOUT_SECONDS}')
    return args


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if sys.platform != 'darwin':
        raise SystemExit('blocked: macOS (darwin) required')
    WORK_P0.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='picker-', dir=WORK_P0)).resolve()
    report = {
        'task': '22.17',
        'stage': stage.name,
        'environment': system_info(),
    }
    if args.tcc_check:
        report['tccCheck'] = check_tcc_roots()
    if args.mode:
        report['picker'] = run_interactive_picker(args.mode, stage, args.timeout)
    evidence = stage / 'evidence.json'
    evidence.write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
