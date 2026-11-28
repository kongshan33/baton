"""Bounded check output and deadline; only TreeGuard may clean up the owned process tree."""
import json
import os
import selectors
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from supervisor import TreeGuard


def run(p):
    limit = int(p.get('maxOutputBytes', 1048576))
    deadline = time.monotonic() + p['timeout'] / 1000
    logs = Path(p.get('logDir') or p['temp'])
    paths = [logs / 'stdout', logs / 'stderr']
    control = Path(p['controlDir']) if p.get('controlDir') else None
    reason = None
    code = None
    remaining = limit
    with paths[0].open('xb') as out, paths[1].open('xb') as err, selectors.DefaultSelector() as sel:
        proc = subprocess.Popen(p['argv'], cwd=p['cwd'], env=p['env'], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        guard = TreeGuard(proc)
        try:
            for pipe, dest in [(proc.stdout, out), (proc.stderr, err)]:
                sel.register(pipe, selectors.EVENT_READ, dest)
            # Drain both pipes, including buffered bytes after a fast leader exits. The process
            # never owns a descriptor to an evidence file and cannot outwrite the combined cap.
            while sel.get_map() or proc.poll() is None:
                if control and (control / 'cancel').exists():
                    reason = 'interrupted'
                    break
                wait = min(.05, deadline - time.monotonic())
                if wait <= 0:
                    reason = 'timeout'
                    break
                for key, _ in sel.select(wait):
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        sel.unregister(key.fileobj)
                        continue
                    n = min(remaining, len(chunk))
                    key.data.write(chunk[:n])
                    remaining -= n
                    if n < len(chunk):
                        reason = 'output_limit'
                        break
                if reason:
                    break
            code = proc.poll()
        finally:
            cleanup = guard.stop()
            proc.stdout.close()
            proc.stderr.close()
            if control:
                receipt = control / 'receipt.tmp'
                with receipt.open('x') as f:
                    json.dump({'jobId': p['jobId'], 'cleanup': cleanup}, f)
                    f.flush()
                    os.fsync(f.fileno())
                receipt.replace(control / 'receipt.json')
    def excerpt(path):
        with path.open('rb') as f:
            f.seek(max(0, path.stat().st_size - 16384))
            return f.read().decode(errors='replace')
    return dict(exitCode=code, error=reason, cleanup=cleanup, stdoutPath=str(paths[0]),
                stderrPath=str(paths[1]), stdout=excerpt(paths[0]), stderr=excerpt(paths[1]))


if __name__ == '__main__':
    print(json.dumps(run(json.loads(sys.argv[1]))))
