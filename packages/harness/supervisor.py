"""Bounded macOS P0 process supervision and buffered JSONL transport.

A tracked process tree is not an OS sandbox. Rapid unobserved daemonization is
outside this polling guard's guarantee; callers must fail closed on uncertainty.
"""
import ctypes
import selectors
import shlex
import socket
import stat
import struct
import sys
import json
import os
from pathlib import Path
import queue
import signal
import subprocess
import threading
import time

import psutil

from sandbox import SEATBELT_EXEC, confined, is_seatbelt_command, seatbelt_command

if sys.platform == 'darwin':
    LIBPROC=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
    LIBPROC.proc_listpids.argtypes=[ctypes.c_uint32,ctypes.c_uint32,ctypes.c_void_p,ctypes.c_int]
    LIBPROC.proc_listpids.restype=ctypes.c_int

def child_pids(parent):
    if sys.platform != 'darwin':
        return [p.pid for p in psutil.Process(parent).children()]
    size=256
    while size <= 65536:
        buf=(ctypes.c_int*size)();ctypes.set_errno(0)
        n=LIBPROC.proc_listpids(6,parent,buf,ctypes.sizeof(buf))
        if n<0 or (n==0 and ctypes.get_errno()):raise OSError('proc_listpids failed')
        if n<ctypes.sizeof(buf):return [buf[i] for i in range(n//ctypes.sizeof(ctypes.c_int)) if buf[i]>0]
        size*=2
    raise OSError('child enumeration limit')

class TreeGuard:
    def __init__(self, process):
        self.process = process
        self.root = psutil.Process(process.pid)
        self.root.create_time()
        self.owned = {self.root.pid: self.root}
        self.recorded={(self.root.pid,self.root.create_time())}
        self.lock = threading.RLock()
        self.finished = threading.Event()
        self.errors = []
        self.thread = threading.Thread(target=self._watch, daemon=True)
        self.thread.start()

    def scan(self):
        with self.lock:
            pending=list(self.owned.values());visited=set()
            while pending:
                parent=pending.pop()
                if parent.pid in visited:continue
                if not parent.is_running():
                    self.owned.pop(parent.pid,None)
                    continue
                visited.add(parent.pid)
                try:
                    for pid in child_pids(parent.pid):
                        child=psutil.Process(pid);child.create_time()
                        self.owned.setdefault(pid,child);self.recorded.add((pid,child.create_time()));pending.append(child)
                except psutil.NoSuchProcess:pass
                except (psutil.AccessDenied,OSError):self.errors.append('tree_scan_failed')

    def _watch(self):
        while not self.finished.wait(.1):
            try:self.scan()
            except (subprocess.SubprocessError,OSError):self.errors.append('tree_scan_failed')

    def live(self):
        self.scan()
        with self.lock:
            result=[]
            for proc in self.owned.values():
                try:
                    if proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE:
                        result.append(proc)
                except psutil.NoSuchProcess: pass
                except psutil.AccessDenied: self.errors.append('access_denied')
            return result

    def identities(self):
        self.scan()
        with self.lock:
            return [{'pid':pid,'created_at':created} for pid,created in sorted(self.recorded)]

    def stop(self):
        self.finished.set();self.thread.join(timeout=1)
        # Freeze owned processes before discovery; cleanup must still happen if
        # discovery fails. No global process scan or PID matching by command name.
        try:
            for _ in range(2):
                with self.lock:known=list(self.owned.values())
                for proc in known:
                    try:proc.suspend()
                    except psutil.NoSuchProcess:pass
                    except psutil.AccessDenied:self.errors.append('access_denied')
                self.scan()
        except (OSError,psutil.Error):self.errors.append('tree_scan_failed')
        with self.lock:targets=list(self.owned.values())
        for proc in reversed(targets):
            try:proc.kill()
            except psutil.NoSuchProcess:pass
            except psutil.AccessDenied:self.errors.append('access_denied')
        psutil.wait_procs(targets,timeout=2)
        try:self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:self.errors.append('leader_timeout')
        remaining=[]
        for proc in targets:
            try:
                if proc.is_running() and proc.status()!=psutil.STATUS_ZOMBIE:remaining.append(proc.pid)
            except psutil.NoSuchProcess:pass
            except psutil.AccessDenied:self.errors.append('access_denied')
        return {'quiescent':not remaining and not self.errors,'remaining':remaining,
                'tracked':[{'pid':pid,'created_at':created} for pid,created in sorted(self.recorded)],
                'errors':sorted(set(self.errors))}

ENDPOINT = 'BATON_CHECK_PEER'
MAX_REQUEST = 256 * 1024
MAX_OUTPUT = 8 * 1024 * 1024


class PeerStopUnconfirmed(RuntimeError):
    """A sibling may have started. Only an explicit cleanup receipt proves it stopped."""


class SeatbeltConflict(RuntimeError):
    """A deterministic pre-launch refusal. Never retry with broader permissions."""

    def __init__(self, source):
        super().__init__('nested_seatbelt_unsupported:' + source)


def seatbelt_route(source, *, peer_allowed=False):
    """The OS decides confinement. An endpoint still needs its per-job handshake."""
    if not confined():
        return 'host'
    if peer_allowed and os.environ.get(ENDPOINT):
        return 'peer'
    raise SeatbeltConflict(source)


def codex_readonly_command(executable, probe):
    return [executable, 'sandbox', '--', sys.executable, '-c', probe]


def native_layer(argv):
    """Known direct tools and a simple shell entry. Never execute or expand shell text."""
    if not argv:
        return None
    argv = list(argv)
    for _ in range(4):  # Handle simple env/sh wrappers without evaluating scripts.
        if not argv:
            return None
        tool = os.path.basename(argv[0])
        if tool == 'env':
            argv = argv[1:]
            while argv and ('=' in argv[0] or argv[0] in ('--', '-i')):
                argv = argv[1:]
        elif tool in ('sh', 'bash', 'zsh') and len(argv) >= 3 and argv[1] in ('-c', '-ec', '-lc'):
            try:
                argv = shlex.split(argv[2])
            except ValueError:
                return None
            if argv and argv[0] == 'exec':
                argv = argv[1:]
        else:
            break
    if not argv:
        return None
    tool = os.path.basename(argv[0])
    if tool == os.path.basename(SEATBELT_EXEC):
        return 'system-launcher'
    if argv[1:3] == ['sandbox', '--']:
        return 'codex-probe'
    if tool in ('codex', 'dsh') and argv[1:2] not in (['--version'], ['--help'], ['-V']):
        return tool + ('-probe' if argv[1:2] == ['sandbox'] else '-native')
    return None


def check_inner_layer(argv, *, external_qa=False):
    source = native_layer(argv)
    if source and not (external_qa and os.path.basename(argv[0]) == 'codex'
                       and argv[1:2] == ['app-server']):
        raise SeatbeltConflict(source)


def _read(sock, size):
    data = bytearray()
    while len(data) < size:
        part = sock.recv(size - len(data))
        if not part:
            raise EOFError('incomplete sibling receipt')
        data.extend(part)
    return bytes(data)


def _send(sock, tag, data):
    sock.sendall(struct.pack('!cI', tag, len(data)) + data)


def _receive(sock):
    tag, size = struct.unpack('!cI', _read(sock, 5))
    if size > MAX_REQUEST:
        raise ValueError('oversized message')
    return tag, _read(sock, size)


def connect_peer(endpoint, request):
    """The client is itself confined. A variable alone never selects remote execution."""
    if not confined():
        raise RuntimeError('sibling checks require an existing sandbox')
    port, fifo = endpoint.split(':', 1)
    data = json.dumps(request, ensure_ascii=False).encode()
    if len(data) > MAX_REQUEST:
        raise ValueError('oversized sibling request')
    sock = socket.create_connection(('127.0.0.1', int(port)), timeout=3)
    try:
        challenge = _read(sock, 32)
        fd = os.open(fifo, os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            if not stat.S_ISFIFO(os.fstat(fd).st_mode) or os.write(fd, challenge) != len(challenge):
                raise RuntimeError('invalid sibling channel')
        finally:
            os.close(fd)
        _send(sock, b'Q', data)
        return sock
    except BaseException:
        sock.close()
        raise


def request_run(endpoint, request, output, cancelled):
    """Return only the supervisor's final receipt, never infer stop from a closed socket."""
    deadline = time.monotonic() + request['timeout'] / 1000 + 8
    sent_cancel = False
    with connect_peer(endpoint, request) as sock, selectors.DefaultSelector() as sel:
        sel.register(sock, selectors.EVENT_READ)
        while time.monotonic() < deadline:
            if not sent_cancel and cancelled():
                sock.sendall(b'C')
                sent_cancel = True
            if not sel.select(.05):
                continue
            tag, data = _receive(sock)
            if tag == b'R':
                return json.loads(data)
            if tag not in (b'O', b'E'):
                raise ValueError('invalid sibling reply')
            output(tag, data)
    raise TimeoutError('missing sibling receipt')


def peer_scope(command, *, interactive=False):
    if not is_seatbelt_command(command):
        native = native_layer(command)
        if native:
            seatbelt_route(native)
        return None
    scope = getattr(command[2], 'scope', None)
    peer = seatbelt_route('role-without-peer', peer_allowed=bool(scope)) == 'peer'
    check_inner_layer(command[3:], external_qa=bool(peer and interactive and scope.get('readable')))
    if not peer:
        return None
    return scope


def role_request(scope, command, cwd, env, timeout):
    return dict(scope=scope, argv=command[3:], cwd=os.path.abspath(cwd),
                env=env, timeout=int(timeout * 1000), maxOutputBytes=MAX_OUTPUT)


def sandbox_run(command, *, cwd=None, env=None, timeout, capture_output, text=False):
    """One-shot role probes use the same file filters in both launch modes."""
    scope = peer_scope(command)
    if not scope:
        return subprocess.run(command, cwd=cwd, env=env, timeout=timeout,
                              capture_output=capture_output, text=text)
    if not capture_output:
        raise ValueError('sibling probes require bounded capture')
    # Canaries and path probes do not need the caller's npm, auth or control environment.
    source = os.environ if env is None else env
    env = {k: source[k] for k in ('PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL') if k in source}
    chunks = {b'O': bytearray(), b'E': bytearray()}
    request = role_request(scope, command, cwd or os.getcwd(), env, timeout)
    try:
        result = request_run(os.environ[ENDPOINT], request,
                             lambda tag, data: chunks[tag].extend(data), lambda: False)
        if result['cleanup']['quiescent'] is not True:
            raise PeerStopUnconfirmed('sibling probe stop unconfirmed')
    except (OSError, EOFError, ValueError, KeyError, TypeError) as exc:
        raise PeerStopUnconfirmed('missing sibling probe receipt') from exc
    if result['error']:
        raise RuntimeError('sibling probe incomplete')
    streams = [data.decode() if text else bytes(data) for data in chunks.values()]
    return subprocess.CompletedProcess(command, result['exitCode'], *streams)


class PeerAgent:
    """JSON transport for a role whose real TreeGuard is owned by the offline parent."""

    def __init__(self, command, cwd, env, scope):
        request = role_request(scope, command, cwd, env, timeout=1800)
        request['interactive'] = True
        self.conn = None
        try:
            self.conn = connect_peer(os.environ[ENDPOINT], request)
            tag, data = _receive(self.conn)
            if tag != b'P':
                raise ValueError('missing sibling identity')
            identity = json.loads(data)
            self.pid = identity['pid']
            self.created = identity['created']
            self.conn.settimeout(None)
            self.stdin = self.conn.makefile('w', encoding='utf-8')
            out, self._out = os.pipe()
            err, self._err = os.pipe()
            self.stdout = os.fdopen(out, encoding='utf-8')
            self.stderr = os.fdopen(err, encoding='utf-8')
            self.receipt = None
            self.reader = threading.Thread(target=self._pump, daemon=True)
            self.reader.start()
        except Exception as exc:
            if self.conn:
                self.conn.close()
            raise PeerStopUnconfirmed('missing sibling launch receipt') from exc

    def _pump(self):
        try:
            with os.fdopen(self._out, 'wb', buffering=0) as out, os.fdopen(self._err, 'wb', buffering=0) as err:
                while True:
                    tag, data = _receive(self.conn)
                    if tag == b'R':
                        self.receipt = json.loads(data)
                        return
                    if tag not in (b'O', b'E'):
                        raise ValueError('bad role output')
                    stream = out if tag == b'O' else err
                    while data:
                        data = data[stream.write(data):]
        except (OSError, EOFError, ValueError):
            pass  # No receipt is never proof of a stop.
        finally:
            self.conn.close()

    def live(self):
        # Diagnostic only. Only the host's TreeGuard may signal a sibling.
        try:
            root = psutil.Process(self.pid)
            if root.create_time() == self.created:
                return [root, *root.children(recursive=True)]
        except psutil.NoSuchProcess:
            pass
        return []

    def stop(self):
        # Half close cancels input. Continue draining until the *real* guard
        # acknowledges the stop, including descendants in other sessions.
        try:
            self.conn.shutdown(socket.SHUT_WR)
        except OSError:
            pass
        self.reader.join(timeout=7)
        if self.receipt is None:
            self.conn.close()
            return dict(quiescent=False, errors=['missing_sibling_receipt'], tracked=[], remaining=[])
        cleanup = self.receipt['cleanup']
        if self.receipt['error'] not in (None, 'interrupted'):
            # Closing the role normally interrupts its session. A hard budget
            # failure remains a failed execution even if the tree stopped.
            cleanup['executionError'] = self.receipt['error']
        return cleanup


class JsonProcess:
    def __init__(self,command,cwd,env):
        scope = peer_scope(command, interactive=True)
        if scope:
            self.p = self.guard = PeerAgent(command, cwd, env, scope)
        else:
            self.p=subprocess.Popen(command,cwd=cwd,env=env,stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1,start_new_session=True)
            self.guard=TreeGuard(self.p)
        self.q=queue.Queue();self.pending=[];self.messages=[];self.errors=[]
        self.closed=False;self.stderr_tags=set()
        self.readers=[threading.Thread(target=self._read,args=(self.p.stdout,),daemon=True),
                      threading.Thread(target=self._stderr,daemon=True)]
        for reader in self.readers:reader.start()

    def _stderr(self):
        # Never store raw native stderr, which may contain provider configuration.
        for line in self.p.stderr:
            if 'no conversation found' in line.lower() or 'session not found' in line.lower():
                self.stderr_tags.add('missing_session')

    def _read(self,stream):
        for line in stream:
            try:
                parsed=json.loads(line)
                self.q.put(parsed if isinstance(parsed,dict) else {'transport_error':'invalid_envelope'})
            except json.JSONDecodeError: self.q.put({'transport_error':'malformed_json'})
        self.q.put({'transport_eof':True})

    def send(self,msg):
        self.p.stdin.write(json.dumps(msg)+'\n');self.p.stdin.flush()

    def handle(self,msg):
        pass

    def wait(self,predicate,timeout=60):
        for i,msg in enumerate(self.pending):
            if predicate(msg):return self.pending.pop(i)
        deadline=time.monotonic()+timeout
        while time.monotonic()<deadline:
            try:msg=self.q.get(timeout=min(.2,max(.001,deadline-time.monotonic())))
            except queue.Empty:continue
            if msg.get('transport_error'):raise ValueError(msg['transport_error'])
            if msg.get('transport_eof'):
                error=EOFError('process_exited')
                error.tags=sorted(self.stderr_tags)
                raise error
            self.messages.append(msg);self.handle(msg)
            if msg.get('is_error') and any('no conversation found' in str(v).lower() or 'session not found' in str(v).lower() for v in (msg.get('errors'),msg.get('result'))):
                self.stderr_tags.add('missing_session')
            if predicate(msg):return msg
            self.pending.append(msg)
        raise TimeoutError('protocol_timeout')

    def close(self):
        if not self.closed:
            self.cleanup=self.guard.stop();self.closed=True
            for reader in self.readers:reader.join(timeout=1)
            if not any(reader.is_alive() for reader in self.readers):
                for stream in (self.p.stdin,self.p.stdout,self.p.stderr):
                    try:stream.close()
                    except BrokenPipeError:pass
            else:
                self.cleanup['quiescent']=False
                self.cleanup['errors'].append('pipe_reader_still_alive')
        return self.cleanup

class Rpc(JsonProcess):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs);self.seq=0;self.denied=[]

    def handle(self,msg):
        if 'id' not in msg or 'method' not in msg:return
        method=msg['method'];self.denied.append(method)
        if method=='session/request_permission':
            choices=msg.get('params',{}).get('options',[])
            deny=next((o for o in choices if o.get('kind')=='reject_once'),None)
            result={'outcome':{'outcome':'selected','optionId':deny['optionId']}} if deny else {'outcome':{'outcome':'cancelled'}}
        elif method in ('item/commandExecution/requestApproval','item/fileChange/requestApproval'):
            result={'decision':'decline'}
        elif method=='item/permissions/requestApproval':
            result={'permissions':{},'scope':'turn'}
        else:
            self.send({'jsonrpc':'2.0','id':msg['id'],'error':{'code':-32601,'message':'Unsupported P0 request'}});return
        self.send({'jsonrpc':'2.0','id':msg['id'],'result':result})

    def request(self,method,params=None):
        self.seq+=1;self.send({'jsonrpc':'2.0','id':self.seq,'method':method,'params':params or {}});return self.seq

    def notify(self,method,params=None):
        self.send({'jsonrpc':'2.0','method':method,'params':params or {}})

    def call(self,method,params=None,timeout=60):
        number=self.request(method,params)
        return self.wait(lambda m:m.get('id')==number and 'method' not in m,timeout)

class Claude(JsonProcess):
    def handle(self,msg):
        if msg.get('type')=='control_request':
            if not hasattr(self,'permission_requests'):self.permission_requests=[]
            self.permission_requests.append(msg.get('request',{}).get('tool_name'))
            self.send({'type':'control_response','response':{'subtype':'success',
                'request_id':msg['request_id'],'response':{'behavior':'deny','message':'P0 denies additional permission'}}})

    def control(self,subtype,timeout=30):
        number=f'{subtype}-{time.monotonic_ns()}'
        self.send({'type':'control_request','request_id':number,'request':{'subtype':subtype}})
        return self.wait(lambda m:m.get('type')=='control_response' and m.get('response',{}).get('request_id')==number,timeout)

    def prompt(self,text):
        self.send({'type':'user','message':{'role':'user','content':text},'parent_tool_use_id':None,'session_id':''})

    def result(self,timeout=120):
        return self.wait(lambda m:m.get('type')=='result',timeout)
