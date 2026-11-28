"""Bounded macOS P0 process supervision and buffered JSONL transport.

A tracked process tree is not an OS sandbox. Rapid unobserved daemonization is
outside this polling guard's guarantee; callers must fail closed on uncertainty.
"""
import ctypes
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

class JsonProcess:
    def __init__(self,command,cwd,env):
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
