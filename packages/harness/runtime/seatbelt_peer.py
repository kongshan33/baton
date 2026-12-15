"""Job-local transport for more restrictive Darwin checks.

An offline supervisor owns the only listener. Each connection must prove write
access to this job's FIFO. The endpoint is not a credential: knowing it, reading
the workspace, or reaching loopback is insufficient. Sibling commands never get
the FIFO grant. No client-provided path is opened for output by the host.
"""
import json
import os
from pathlib import Path
import secrets
import selectors
import socket
import threading
import time

from sandbox import role_rules
from supervisor import SEATBELT_EXEC, MAX_OUTPUT, _send, _receive, check_inner_layer, SeatbeltConflict

MAX_CLIENTS = 32


# Only the ordinary offline environment crosses into sandbox-exec. Never pass
# loader variables, the host environment or the parent capability to a sibling.
_ALLOWED_ENV = frozenset("""
    PATH HOME TMPDIR GIT_CEILING_DIRECTORIES CI NO_COLOR FORCE_COLOR PYTHONDONTWRITEBYTECODE
    VIRTUAL_ENV PYTHONPATH NODE_OPTIONS BATON_TEST_SEED PYTHONHASHSEED GIT_CONFIG_GLOBAL
    GIT_CONFIG_NOSYSTEM npm_config_offline LANG LC_ALL
    CLAUDE_CODE_TMPDIR CLAUDE_CONFIG_DIR CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
    ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_MODEL
    ANTHROPIC_DEFAULT_OPUS_MODEL ANTHROPIC_DEFAULT_SONNET_MODEL ANTHROPIC_DEFAULT_HAIKU_MODEL
    BATON_TEST_SECRET
""".split())


def _command(request, outer_profile, outer_writes, pipe, *, interactive=False):
    if set(request) != {'scope', 'argv', 'cwd', 'env', 'timeout', 'maxOutputBytes'}:
        raise ValueError('invalid sibling fields')
    argv, cwd, env = request['argv'], request['cwd'], request['env']
    keys = _ALLOWED_ENV
    if (isinstance(request['scope'], dict) and request['scope'].get('kind') == 'role'
            and request['scope'].get('readable')):
        keys = keys | {'CODEX_HOME'}
    if (not isinstance(argv, list) or not argv or not all(isinstance(a, str) and '\0' not in a for a in argv)
            or not argv[0] or '=' in argv[0] or argv[0].startswith('-')
            or not isinstance(cwd, str) or not os.path.isabs(cwd) or '\0' in cwd
            or not isinstance(env, dict) or not env.keys() <= keys
            or not all(isinstance(v, str) and '\0' not in v for v in env.values())):
        raise ValueError('invalid sibling command')
    if (type(request['timeout']) is not int or not 0 < request['timeout'] <= 1800000
            or type(request['maxOutputBytes']) is not int or not 0 < request['maxOutputBytes'] <= MAX_OUTPUT):
        raise ValueError('invalid sibling budget')

    scope = request['scope']
    if not isinstance(scope, dict):
        raise ValueError('invalid sibling scope')
    check_inner_layer(argv, external_qa=bool(interactive and scope['kind'] == 'role'
                                            and scope.get('readable') and env.get('CODEX_HOME')))
    args = [SEATBELT_EXEC, '-D', 'CHANNEL=' + pipe]

    def term(kind, path):
        if not isinstance(path, str) or '\0' in path or len(path) > 4096 or len(args) > 512:
            raise ValueError('invalid parameter')
        if kind == 'regex':
            if not path.startswith('^/') or not path.endswith('$'):
                raise ValueError('invalid scope regex')
        elif kind not in ('subpath', 'literal') or not os.path.isabs(path):
            raise ValueError('invalid path')
        name = f'P{len(args)}'
        args.extend(['-D', f'{name}={path}'])
        return f'({kind} (param "{name}"))'

    def paths(values, kind='subpath'):
        if not isinstance(values, list) or not 0 < len(values) <= 64:
            raise ValueError('invalid path list')
        return ' '.join(term(kind, path) for path in values)

    # A second blanket deny does not reliably override earlier, more specific
    # allows on Darwin. Emit only the intersection, never the outer write grant.
    ceiling = '(require-any (literal "/dev/null") ' + paths(outer_writes) + ')'
    rules = [outer_profile['private' if scope['kind'] == 'inspection' else 'offline']]
    if scope['kind'] in ('offline', 'inspection'):
        roots = paths(scope['writable'])
        rules.append(f'(allow file-write* (require-all {ceiling} (require-any {roots})))')
        if scope['kind'] == 'inspection':
            if set(scope) != {'kind', 'writable', 'tools', 'files', 'directory', 'readable', 'denied'}:
                raise ValueError('invalid inspection scope')
            rules.extend([
                '(deny mach-lookup)',
                '(deny process-info*)',
                '(allow process-info* (target self))',
                '(deny signal)',
                '(allow signal (target self))',
                '(deny file-read*)',
                '(allow file-read-data (literal "/"))',
                '(allow file-read* ' + paths(scope['tools']) + ' ' + paths(scope['files'], 'literal') + ')',
                '(deny file-read* ' + term('subpath', scope['directory']) + ')',
                '(allow file-read* ' + paths(scope['readable']) + ')',
                '(deny file-read* ' + paths(scope['denied']) + ')',
            ])
        elif set(scope) != {'kind', 'writable'}:
            raise ValueError('invalid sibling scope')
    elif scope['kind'] == 'role':
        rules.append(role_rules(scope, term, ceiling))
    else:
        raise ValueError('unknown sibling scope')
    rules.append('(deny file-read* file-write* (literal (param "CHANNEL")))')
    # The sandbox is active before chdir or resolution of the requested program.
    return [*args, '-p', '\n'.join(rules), '/usr/bin/env', '-C', cwd, '--', *argv]


class Peers:
    """One ephemeral rendezvous per outer run. No independent daemon or durable grants."""

    def __init__(self, payload, deadline, execute):
        self.execute = execute
        self.deadline = deadline
        if payload['argv'][:2] != [SEATBELT_EXEC, '-p']:
            raise ValueError('expected a Seatbelt parent')
        self.profile = payload['peerBases']
        self.writes = payload['scope']['writable']
        self.stopping = threading.Event()
        self.failed = threading.Event()
        self.pending = {}
        self.workers = set()
        self.lock = threading.Lock()
        self.tracked = []
        self.pipe = str(Path(payload['temp']) / ('.baton-peer-' + secrets.token_hex(16)))
        os.mkfifo(self.pipe, 0o600)
        self.fd = os.open(self.pipe, os.O_RDWR | os.O_NONBLOCK | os.O_NOFOLLOW)
        self.listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen(MAX_CLIENTS)
        self.listener.setblocking(False)
        self.endpoint = f'{self.listener.getsockname()[1]}:{self.pipe}'
        self.thread = threading.Thread(target=self._listen, daemon=True)
        self.thread.start()

    def _listen(self):
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(self.fd, selectors.EVENT_READ)
                sel.register(self.listener, selectors.EVENT_READ)
                while not self.stopping.is_set():
                    for key, _ in sel.select(.05):
                        if key.fd == self.fd:
                            token = os.read(self.fd, 32)
                            with self.lock:
                                ready = self.pending.pop(token, None)
                            if ready:
                                ready.set()
                            continue
                        conn, _ = self.listener.accept()
                        with self.lock:
                            if len(self.workers) >= MAX_CLIENTS:
                                conn.close()
                                continue
                            worker = threading.Thread(target=self._serve, args=(conn,), daemon=True)
                            self.workers.add(worker)
                            worker.start()
        except Exception:
            self.failed.set()

    def _serve(self, conn):
        token = secrets.token_bytes(32)
        ready = threading.Event()
        try:
            with conn:
                with self.lock:
                    self.pending[token] = ready
                conn.settimeout(3)
                conn.sendall(token)
                if not ready.wait(3) or self.stopping.is_set():
                    return
                tag, data = _receive(conn)
                if tag != b'Q':
                    return
                request = json.loads(data)
                if not isinstance(request, dict):
                    return
                interactive = request.pop('interactive', False)
                if type(interactive) is not bool or (interactive and request['scope']['kind'] != 'role'):
                    return
                argv = _command(request, self.profile, self.writes, self.pipe, interactive=interactive)
                deadline = min(self.deadline, time.monotonic() + request['timeout'] / 1000)
                if self.stopping.is_set() or time.monotonic() >= deadline:
                    return
                with selectors.DefaultSelector() as sel:
                    sel.register(conn, selectors.EVENT_READ)

                    def cancelled():
                        return self.stopping.is_set() or (not interactive and bool(sel.select(0)))

                    try:
                        result = self.execute(argv, '/', request['env'], deadline,
                                              request['maxOutputBytes'], cancelled,
                                              lambda tag, chunk: _send(conn, tag, chunk),
                                              conn if interactive else None)
                    except BaseException:
                        self.failed.set()
                        raise
                cleanup = result['cleanup']
                if not cleanup['quiescent']:
                    self.failed.set()
                with self.lock:
                    self.tracked.extend(cleanup['tracked'])
                _send(conn, b'R', json.dumps(result).encode())
        except (OSError, EOFError, ValueError, TypeError, KeyError, IndexError, RecursionError, SeatbeltConflict):
            # An invalid request never runs. A broken connection never gets a receipt.
            pass
        finally:
            with self.lock:
                self.pending.pop(token, None)
                self.workers.discard(threading.current_thread())

    def stop(self, cleanup):
        self.stopping.set()
        self.thread.join(1)
        self.listener.close()
        os.close(self.fd)
        # The scratch tree is removed by the ordinary stage owner. Never unlink
        # a path that the running outer command could have replaced.
        limit = time.monotonic() + 6
        with self.lock:
            workers = list(self.workers)
        for worker in workers:
            worker.join(max(0, limit - time.monotonic()))
        with self.lock:
            cleanup['tracked'].extend(self.tracked)
            if self.failed.is_set() or self.thread.is_alive() or self.workers:
                cleanup['quiescent'] = False
                cleanup['errors'].append('sibling_cleanup_unconfirmed')
