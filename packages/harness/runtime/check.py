"""Bounded check output and deadline; only TreeGuard may clean up the owned process tree."""
import json
import os
import selectors
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from supervisor import (TreeGuard, ENDPOINT, is_seatbelt_command, SeatbeltConflict, seatbelt_command,
                        seatbelt_route, check_inner_layer, request_run)
from runtime.seatbelt_peer import Peers


def execute(argv, cwd, env, deadline, limit, cancelled, output, interactive=None, stopping=None):
    """Run an ordinary check or a sibling under the same deadline, pipe cap and guard."""
    reason = None
    remaining = limit
    with selectors.DefaultSelector() as sel:
        proc = subprocess.Popen(argv, cwd=cwd, env=env,
                                stdin=subprocess.PIPE if interactive else subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        try:
            guard = TreeGuard(proc)
        except BaseException:
            # The leader is our unreaped Popen child. No tree receipt is possible.
            proc.kill()
            proc.wait(timeout=2)
            raise
        try:
            sel.register(proc.stdout, selectors.EVENT_READ, b'O')
            sel.register(proc.stderr, selectors.EVENT_READ, b'E')
            pending = bytearray()
            if interactive:
                # Never pass a duplex connection to the command as stdin. Only
                # the guard can produce control frames and the stop receipt.
                output(b'P', json.dumps(dict(pid=proc.pid, created=guard.root.create_time())).encode())
                os.set_blocking(proc.stdin.fileno(), False)
                sel.register(interactive, selectors.EVENT_READ, b'input')
            # Drain both pipes, including buffered bytes after a fast leader exits. The process
            # never owns a descriptor to an evidence file and cannot outwrite the combined cap.
            while proc.poll() is None or any(k.data in (b'O', b'E') for k in sel.get_map().values()):
                if cancelled():
                    reason = 'interrupted'
                    break
                wait = min(.05, deadline - time.monotonic())
                if wait <= 0:
                    reason = 'timeout'
                    break
                for key, _ in sel.select(wait):
                    if key.data == b'input':
                        data = interactive.recv(65536)
                        if not data:
                            reason = 'interrupted'
                            break
                        if not pending:
                            sel.register(proc.stdin, selectors.EVENT_WRITE, b'pending')
                        pending.extend(data)
                        if len(pending) > 1048576:
                            reason = 'input_limit'
                            break
                        continue
                    if key.data == b'pending':
                        try:
                            del pending[:os.write(key.fd, pending)]
                        except BlockingIOError:
                            continue
                        except BrokenPipeError:
                            pending.clear()
                            sel.unregister(interactive)
                        if not pending:
                            sel.unregister(proc.stdin)
                        continue
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        sel.unregister(key.fileobj)
                        continue
                    n = min(remaining, len(chunk))
                    output(key.data, chunk[:n])
                    remaining -= n
                    if n < len(chunk):
                        reason = 'output_limit'
                        break
                if reason:
                    break
            code = proc.poll()
        finally:
            if stopping:
                stopping.set()
            cleanup = guard.stop()
            if proc.stdin:
                proc.stdin.close()
            proc.stdout.close()
            proc.stderr.close()
    return dict(exitCode=code, error=reason, cleanup=cleanup)


def supervise(p, output, cancelled):
    limit = int(p.get('maxOutputBytes', 1048576))
    deadline = time.monotonic() + p['timeout'] / 1000
    scope = p.get('scope')
    wrapped = is_seatbelt_command(p['argv'])
    if scope and not wrapped:
        raise ValueError('invalid sandbox launcher')
    route = 'host'
    if wrapped:
        try:
            route = seatbelt_route('check-without-peer' if scope else 'dependency-build',
                                   peer_allowed=bool(scope))
            check_inner_layer(p['argv'][3:])
        except SeatbeltConflict as exc:
            # No subprocess or sibling request exists yet. Preserve the normal control receipt.
            output(b'E', (str(exc) + '\n').encode())
            return dict(exitCode=None, error='nested_seatbelt_unsupported', detail=str(exc),
                        cleanup=dict(quiescent=True, tracked=[], remaining=[], errors=[]))
    if route == 'peer':
        request = dict(scope=scope, argv=p['argv'][3:], cwd=p['cwd'], env=p['env'],
                       timeout=p['timeout'], maxOutputBytes=limit)
        return request_run(os.environ[ENDPOINT], request, output, cancelled)
    peers = None
    env = dict(p['env'])
    if p.get('hostPeers') and scope and scope['kind'] == 'offline' and wrapped:
        peers = Peers(p, deadline, execute)
        env[ENDPOINT] = peers.endpoint
    result = None
    try:
        result = execute(p['argv'], p['cwd'], env, deadline, limit, cancelled, output,
                         stopping=peers.stopping if peers else None)
        return result
    finally:
        if peers:
            peers.stop(result['cleanup'] if result else dict(tracked=[], errors=[]))


def run(p):
    logs = Path(p.get('logDir') or p['temp'])
    paths = [logs / 'stdout', logs / 'stderr']
    control = Path(p['controlDir']) if p.get('controlDir') else None
    with paths[0].open('xb') as out, paths[1].open('xb') as err:
        result = supervise(p, lambda tag, chunk: (out if tag == b'O' else err).write(chunk),
                           lambda: control and (control / 'cancel').exists())
        if control:
            receipt = control / 'receipt.tmp'
            with receipt.open('x') as f:
                json.dump({'jobId': p['jobId'], 'cleanup': result['cleanup']}, f)
                f.flush()
                os.fsync(f.fileno())
            receipt.replace(control / 'receipt.json')

    def excerpt(path):
        with path.open('rb') as f:
            f.seek(max(0, path.stat().st_size - 16384))
            return f.read().decode(errors='replace')
    return dict(**result, stdoutPath=str(paths[0]), stderrPath=str(paths[1]),
                stdout=excerpt(paths[0]), stderr=excerpt(paths[1]))


if __name__ == '__main__':
    if sys.argv[1] == '--probe':
        # A host probe always applies the system profile. A confined probe can
        # only send the declarative scope to its already-authorized supervisor.
        spec = json.load(sys.stdin)
        profile = spec.pop('profile', None)
        try:
            route = seatbelt_route('probe-without-peer', peer_allowed=True)
            check_inner_layer(spec['argv'])
        except SeatbeltConflict as exc:
            print(str(exc), file=sys.stderr)
            raise SystemExit(1)
        def output(tag, chunk):
            (sys.stdout if tag == b'O' else sys.stderr).buffer.write(chunk)
        if route == 'peer':
            result = request_run(os.environ[ENDPOINT], spec, output, lambda: False)
        else:
            if not profile:
                raise SystemExit(1)
            result = execute(seatbelt_command(profile, spec['argv']), spec['cwd'], spec['env'],
                             time.monotonic() + spec['timeout'] / 1000, spec['maxOutputBytes'],
                             lambda: False, output)
        if result['error'] or not result['cleanup']['quiescent'] or result['exitCode'] != 0:
            raise SystemExit(1)
    else:
        print(json.dumps(run(json.loads(sys.argv[1]))))
