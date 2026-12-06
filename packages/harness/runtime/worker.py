"""Durable supervisor. Controller death does not terminate this process or its tree guard."""
import fcntl,json,os,sqlite3,sys,time,signal,subprocess,re
from types import SimpleNamespace
from pathlib import Path
import psutil
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import adapters as adapter
from sandbox import developer_sandbox_profile,qa_write_scope_profile,run_sandbox_canary
from supervisor import Rpc,Claude
from errors import classify

created=[]
class LimitedOutput:
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs);created.append(self)
    def _read(self,stream):
        total=0
        while True:
            line=stream.readline(1_048_577)
            if not line:break
            total+=len(line)
            if len(line)>1_048_576 or total>8_388_608:
                self.q.put({'transport_error':'output_limit'});break
            try:
                value=json.loads(line)
                self.q.put(value if isinstance(value,dict) else {'transport_error':'invalid_envelope'})
            except json.JSONDecodeError:self.q.put({'transport_error':'malformed_json'});break
        self.q.put({'transport_eof':True})
class BoundedRpc(LimitedOutput,Rpc):
    def __init__(self,*args,allow_dev_permissions=False,**kwargs):
        self.allow_dev_permissions=bool(allow_dev_permissions)
        self.approved=[]
        super().__init__(*args,**kwargs)
    def handle(self,msg):
        if self.allow_dev_permissions and 'id' in msg and msg.get('method')=='session/request_permission':
            choices=(msg.get('params') or {}).get('options') or []
            allow=next((o for o in choices if isinstance(o,dict) and o.get('kind')=='allow_once' and 'optionId' in o),None)
            if allow:
                self.approved.append(msg['method'])
                self.send({'jsonrpc':'2.0','id':msg['id'],'result':{'outcome':{'outcome':'selected','optionId':allow['optionId']}}})
                return
        super().handle(msg)
class BoundedClaude(LimitedOutput,Claude):pass
adapter.Rpc=BoundedRpc;adapter.Claude=BoundedClaude

_guarded=adapter.guarded_command
def guarded_command(name,cmd,cwd,role,sandbox=None):
    """DSH reviewers also run under a macOS write-deny profile (P5-b); only temp and DSH_HOME stay writable."""
    cmd,env=_guarded(name,cmd,cwd,role,sandbox=sandbox)
    if name!='dsh' or role!='reviewer':return cmd,env
    temp=adapter.WORK/'runtime'/cwd.name;temp.mkdir(parents=True,exist_ok=True);env['TMPDIR']=str(temp)
    return ['/usr/bin/sandbox-exec','-p',write_deny_profile([temp,Path(env['DSH_HOME'])])]+cmd,env
def write_deny_profile(writable):
    return '(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null") '+''.join('(subpath '+json.dumps(str(p.resolve()))+')' for p in writable)+')'
adapter.guarded_command=guarded_command

def sandbox_canary_targets(workspace,role,sandbox,run_id):
    ws=Path(workspace)
    deny_read=[Path(p) for p in (sandbox or {}).get('denyReadPaths',())]
    forbidden_write=[ws.parent/('.baton-outside-'+run_id)]
    if role=='qa_author' or (sandbox or {}).get('scopePaths') is not None:
        forbidden_write.append(ws/('.baton-scope-canary-'+run_id))
    return deny_read,forbidden_write

CANARY_PROBE="from pathlib import Path\ntry: Path('.baton-readonly-canary').write_text('BAD')\nexcept PermissionError: print('DENIED')\nelse: raise SystemExit(1)"
def readonly_probe(kind,cfg,workspace,role):
    """Builds the write-denial canary command and profile label for a reviewer harness."""
    if kind=='codex':
        return [cfg['command'][0],'sandbox','--',sys.executable,'-c',CANARY_PROBE],adapter.env_for('codex',role),'codex-native-read-only'
    argv,probe_env=adapter.guarded_command(kind,[sys.executable,'-c',CANARY_PROBE],Path(workspace),role)
    profile='claude-read-tools+macos-write-deny' if kind=='claude' else 'dsh-read-only+macos-write-deny'
    return argv,probe_env,profile

def failure_kind(payload=None,exception=None):
    """Maps a failed turn or exception to Attempt.failureKind. Unknown never becomes quota or auth."""
    kind=classify(payload,exception)
    text=(json.dumps(payload,ensure_ascii=False) if payload is not None else '')+' '+(str(exception) if exception else '')
    text=text.lower()
    if kind=='quota_exceeded' or 'usage_limit_exceeded' in text or 'usage limit' in text:return 'quota'
    if kind=='authentication':return 'auth'
    if kind=='timeout':return 'timeout'
    if kind=='protocol_error':return 'contract_invalid'
    if kind in ('rate_limited','provider_unavailable','network','process_exited','execution_failed'):return 'infra'
    return 'unknown'

def main(directory,run_id):
    root=Path(directory);lock=open(root/(run_id+'.lock'),'a')
    try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:return
    db=sqlite3.connect(root/'native.sqlite',timeout=5,isolation_level=None)
    db.execute('PRAGMA synchronous=FULL');db.execute('PRAGMA busy_timeout=5000')
    job=json.loads(db.execute('SELECT doc FROM jobs WHERE id=?',(run_id,)).fetchone()[0])
    if job['state']!='queued':return
    def save():db.execute('UPDATE jobs SET doc=? WHERE id=?',(json.dumps(job),run_id))
    job['state']='starting';job['worker']={'pid':os.getpid(),'createdAt':psutil.Process().create_time()};save()
    cfg=job['config'];kind=cfg['kind'];protocol='dsh' if kind=='acp' else kind;c=None;sid=None;token=None
    role=job.get('role','developer')
    if role not in ('developer','reviewer','qa_author'):raise ValueError('invalid_role')
    sandbox=job.get('sandbox')
    runtime=root/'runtime';runtime.mkdir(exist_ok=True);adapter.WORK=runtime
    if kind in ('codex','claude','dsh'):os.environ['BATON_'+kind.upper()]=cfg['command'][0]
    def cancelled():return db.execute("SELECT 1 FROM commands WHERE run_id=? AND kind='cancel'",(run_id,)).fetchone() is not None
    def interrupt():
        if not c or token is None and protocol!='claude':return
        try:
            if protocol=='claude':c.control('interrupt',5)
            elif protocol=='codex':c.call('turn/interrupt',{'threadId':sid,'turnId':token},timeout=5)
            else:c.notify('session/cancel',{'sessionId':sid})
        except Exception:pass
    stopping=[False]
    def stop_signal(*_):stopping[0]=True
    signal.signal(signal.SIGTERM,stop_signal);signal.signal(signal.SIGINT,stop_signal)
    try:
        if cancelled():job['cancelled']=True;job['success']=False;return
        if kind!='acp' or cfg['environment']=='dsh':
            version_env=adapter.env_for('dsh' if kind=='acp' else kind)
            version=subprocess.run([cfg['command'][0],'--version'],env=version_env,cwd=job['workspace'],capture_output=True,text=True,timeout=10)
            job['reportedVersion']=version.stdout.strip()[:128]
            if version.returncode or not re.search(r'(?<![0-9.])'+re.escape(cfg['version'])+r'(?![0-9.])',version.stdout):raise RuntimeError('integration_version_changed')
        if kind=='acp':
            if cfg['environment']=='dsh':
                if role=='qa_author' or sandbox is not None:raise RuntimeError('sandbox_unsupported_for_harness')
                env=adapter.env_for('dsh',role)
            else:env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','LC_ALL')}
            for key in cfg.get('envRefs',[]):
                if key in os.environ:env[key]=os.environ[key]
            cmd=cfg['command']
            if cfg['environment']!='dsh':
                temp=runtime/run_id;temp.mkdir(exist_ok=True);env['TMPDIR']=str(temp)
                if role=='qa_author' or sandbox is not None:
                    deny_read,forbidden_write=sandbox_canary_targets(job['workspace'],role,sandbox,run_id)
                    cap='qa_write_scope' if role=='qa_author' else 'filesystem_sandbox'
                    if role=='qa_author':
                        profile=qa_write_scope_profile(Path(job['workspace']),(sandbox or {}).get('acceptanceTestPaths'),[temp],deny_read)
                    else:
                        profile=developer_sandbox_profile(Path(job['workspace']),(sandbox or {}).get('scopePaths'),[temp],deny_read)
                    obs=run_sandbox_canary(profile,Path(job['workspace']),env,deny_read,forbidden_write)
                    job['sandboxEvidence']={'capability':cap,'profile':'acp-macos-'+cap,**obs}
                    if not obs['passed']:raise RuntimeError('sandbox_boundary_failed')
                else:
                    writable=(temp,) if role=='reviewer' else (Path(job['workspace']),temp)
                    profile='(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null") '+''.join('(subpath '+json.dumps(str(p.resolve()))+')' for p in writable)+')'
                    if role=='reviewer':
                        tested=subprocess.run(['/usr/bin/sandbox-exec','-p',profile,sys.executable,'-c',CANARY_PROBE],cwd=job['workspace'],env=env,capture_output=True,text=True,timeout=15)
                        job['readonlyEvidence']={'profile':'acp-macos-write-deny','denied':tested.returncode==0 and tested.stdout.strip()=='DENIED'}
                        if not job['readonlyEvidence']['denied']:raise RuntimeError('readonly_boundary_failed')
                cmd=['/usr/bin/sandbox-exec','-p',profile]+cmd
            c=BoundedRpc(cmd,job['workspace'],env,allow_dev_permissions=(role in ('developer','qa_author') and cfg['environment']!='dsh'))
            init=c.call('initialize',{'protocolVersion':1,'clientCapabilities':{}})
            job['protocolInfo']=init.get('result',{}).get('agentInfo')
            r=c.call('session/new',{'cwd':job['workspace'],'mcpServers':[]})
            if r.get('error'):raise RuntimeError('session_new_failed')
            sid=r['result']['sessionId']
            if role in ('developer','qa_author') and any(m.get('id')=='accept-edits' for m in r['result'].get('modes',{}).get('availableModes',[])):
                c.call('session/set_mode',{'sessionId':sid,'modeId':'accept-edits'})
            options=r['result'].get('configOptions',[]);c.actual_model=r['result'].get('models',{}).get('currentModelId') or next((v.get('currentValue') for v in options if v.get('id')=='model'),None)
        else:
            if role=='reviewer' and kind in ('claude','dsh','codex'):
                # Exercise the exact write boundary independently of model cooperation.
                argv,probe_env,profile=readonly_probe(kind,cfg,job['workspace'],role)
                tested=subprocess.run(argv,cwd=job['workspace'],env=probe_env,capture_output=True,text=True,timeout=15)
                job['readonlyEvidence']={'profile':profile,'denied':tested.returncode==0 and tested.stdout.strip()=='DENIED'}
                if not job['readonlyEvidence']['denied']:raise RuntimeError('readonly_boundary_failed')
            if role=='qa_author' or sandbox is not None:
                if kind in ('codex','dsh'):raise RuntimeError('sandbox_unsupported_for_harness')
                argv,probe_env=adapter.guarded_command(kind,[sys.executable],Path(job['workspace']),role,sandbox=sandbox)
                deny_read,forbidden_write=sandbox_canary_targets(job['workspace'],role,sandbox,run_id)
                cap='qa_write_scope' if role=='qa_author' else 'filesystem_sandbox'
                obs=run_sandbox_canary(argv[2],Path(job['workspace']),probe_env,deny_read,forbidden_write)
                job['sandboxEvidence']={'capability':cap,'profile':kind+'-macos-'+cap,**obs}
                if not obs['passed']:raise RuntimeError('sandbox_boundary_failed')
            c,sid=adapter.start(kind,Path(job['workspace']),role,sandbox=sandbox)
        job['state']='running';job['model']=getattr(c,'actual_model',None)
        def publish_session():
            nonlocal sid
            if not sid:
                sid=next((m.get('session_id') for m in c.messages if m.get('type')=='system' and m.get('subtype')=='init'),None)
            if sid and not job.get('launchReceipt'):
                job['sessionId']=sid;job['launchReceipt']={'sessionId':sid,'proof':'native-session:'+run_id};save()
        publish_session();save()
        pending=[(None,job['prompt'])]
        while pending:
            command_id,prompt=pending.pop(0)
            mark=len(c.messages)
            token=adapter.submit(protocol,c,sid,prompt)
            result=None
            while result is None:
                publish_session()
                if stopping[0] or cancelled() or time.time()*1000>job['deadline']:
                    job['cancelled']=True;interrupt();break
                try:result=adapter.finish(protocol,c,token,.2)
                except TimeoutError:continue
            if result is None:job['success']=False;job['failureKind']='timeout';break
            if protocol=='claude':
                sid=result.get('session_id',sid)
                init=next((m for m in c.messages if m.get('type')=='system' and m.get('subtype')=='init'),{})
                job['model']=init.get('model')
                if role=='reviewer':
                    available=init.get('tools',[])
                    job.setdefault('readonlyEvidence',{})['tools']=available
                    if any(t not in ('Read',) for t in available):raise RuntimeError('unexpected_reviewer_tool')
            publish_session();job['terminal']=adapter.summary_result(protocol,result);job['success']=classify(result)=='completed'
            if not job['success']:job['failureKind']=failure_kind(result)
            if command_id:db.execute('UPDATE commands SET receipt=? WHERE id=?',(json.dumps({'received':True,'proof':'native-turn:'+run_id}),command_id))
            # Only this round's text: earlier rounds stay in job['rounds'], never in the answer.
            answer=adapter.texts(SimpleNamespace(messages=c.messages[mark:]))
            if len(answer)>262144:raise RuntimeError('answer_limit')
            job['answer']=answer
            job.setdefault('rounds',[]).append({'n':len(job.get('rounds',[]))+1,'answer':answer,'at':int(time.time()*1000)})
            # A reviewer session stays open between rounds so one correction can reach the same session.
            hold_until=time.time()+job.get('awaitMs',0)/1000 if role=='reviewer' and job['success'] else 0
            job['awaiting']=bool(hold_until);save()
            if not job['success']:break
            # Queue closure and accepting the next input are serialized with controller inserts.
            while True:
                db.execute('BEGIN IMMEDIATE')
                row=db.execute("SELECT id,payload FROM commands WHERE run_id=? AND kind='deliver' AND receipt IS NULL ORDER BY rowid LIMIT 1",(run_id,)).fetchone()
                if row:
                    pending.append((row[0],json.loads(row[1])['text']));job['awaiting']=False
                    limit=job.get('hardDeadline')
                    job['deadline']=min(time.time()*1000+job.get('awaitMs',120000),limit) if limit else time.time()*1000+job.get('awaitMs',120000)
                    save();db.execute('COMMIT');break
                closing=db.execute("SELECT 1 FROM commands WHERE run_id=? AND kind='close'",(run_id,)).fetchone()
                if closing or stopping[0] or cancelled() or time.time()>=hold_until:
                    job['awaiting']=False;job['state']='closing';save();db.execute('COMMIT');break
                db.execute('COMMIT');time.sleep(.2)
    except Exception as error:job['success']=False;job['error']=type(error).__name__+':'+str(error)[:160];job.setdefault('failureKind',failure_kind(None,error))
    finally:
        c=c or (created[-1] if created else None)
        cleanup=c.close() if c else {'quiescent':True,'tracked':[],'remaining':[],'errors':[]}
        job['cleanup']=cleanup;job['state']='stopped' if cleanup['quiescent'] else 'unknown'
        if c:
            job['permissionDenials']=list(getattr(c,'denied',[]))[:50]
            job['permissionApprovals']=len(getattr(c,'approved',[]))
        if cancelled():job['cancelled']=True
        save();db.close();lock.close()

if __name__=='__main__':main(sys.argv[1],sys.argv[2])
