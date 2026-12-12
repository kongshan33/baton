"""Bound a Git transport or signer and reap its helpers without logging credentials."""
import os
from pathlib import Path
import selectors
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from supervisor import TreeGuard


def run(timeout_ms, args):
    deadline = time.monotonic() + timeout_ms / 1000
    remaining = 1024 * 1024
    proc = subprocess.Popen(["git", *args], start_new_session=True, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    guard = TreeGuard(proc)
    code = 124
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdout, selectors.EVENT_READ, sys.stdout.buffer)
            sel.register(proc.stderr, selectors.EVENT_READ, sys.stderr.buffer)
            while sel.get_map() or proc.poll() is None:
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                for key, _ in sel.select(min(left, 0.1)):
                    chunk = os.read(key.fd, 16384)
                    if not chunk:
                        sel.unregister(key.fileobj)
                        continue
                    # Drain all bytes even once the capture limit has been reached.
                    n = min(remaining, len(chunk))
                    key.data.write(chunk[:n])
                    remaining -= n
            else:
                code = proc.returncode
    finally:
        cleanup = guard.stop()
        proc.stdout.close()
        proc.stderr.close()
    return code if cleanup["quiescent"] else 125


if __name__ == "__main__":
    sys.exit(run(int(sys.argv[1]), sys.argv[2:]))
