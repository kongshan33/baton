"""Durable supervisor. Controller death does not terminate this process or its tree guard."""
import fcntl,json,os,sqlite3,sys,time,signal,subprocess,re
from types import SimpleNamespace
from pathlib import Path
import psutil
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import adapters as adapter
from sandbox import codex_qa_filesystem,writer_role_home,writer_role_profile,developer_sandbox_profile,run_sandbox_canary
from supervisor import (Rpc, Claude, sandbox_run, PeerStopUnconfirmed, seatbelt_command,
                        seatbelt_route, codex_readonly_command)
from sandbox import write_deny_profile, offline_codex_qa_profile
import tomllib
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

def sandbox_canary_targets(workspace,role,sandbox,run_id):
    ws=Path(workspace)
    deny_read=[Path(p) for p in (sandbox or {}).get('denyReadPaths',())]
    forbidden_write=[ws.parent/('.baton-outside-'+run_id)]
    if role=='qa_author' or (sandbox or {}).get('scopePaths') is not None:
        forbidden_write.append(ws/('.baton-scope-canary-'+run_id))
    return deny_read,forbidden_write

def offline_codex_home(state, temp):
    """Recreate only an unauthenticated loopback endpoint in the run's private scratch."""
    source = state / 'config.toml'
    if source.is_symlink() or not source.is_file() or source.stat().st_size > 8192:
        raise RuntimeError('codex_qa_offline_provider_required')
    config = tomllib.loads(source.read_text())
    name, model = config.get('model_provider'), config.get('model')
    provider = config.get('model_providers', {}).get(name, {})
    url = provider.get('base_url', '')
    if (not isinstance(name, str) or not re.fullmatch('[a-zA-Z0-9_-]+', name)
            or not isinstance(model, str) or not re.fullmatch('[a-zA-Z0-9._-]+', model)
            or provider.get('requires_openai_auth') is not False
            or provider.get('wire_api') != 'responses'
            or not re.fullmatch(r'http://127\.0\.0\.1:[1-9]\d{0,4}/v1', url)):
        raise RuntimeError('codex_qa_offline_provider_required')
    runtime_state = temp / '.codex'
    runtime_state.mkdir(mode=0o700, exist_ok=True)
    if runtime_state.resolve() != runtime_state:
        raise RuntimeError('invalid_codex_role_state')
    config_file = runtime_state / 'config.toml'
    text = (f'model="{model}"\nmodel_provider="{name}"\n[model_providers.{name}]\n'
            f'name="{name}"\nbase_url="{url}"\nwire_api="responses"\n'
            'requires_openai_auth=false\nsupports_websockets=false\n')
    if config_file.is_symlink():
        raise RuntimeError('invalid_codex_role_state')
    if config_file.exists():
        if config_file.read_text() != text:
            raise RuntimeError('codex_qa_resume_mismatch')
    else:
        with config_file.open('x') as out:
            out.write(text)
    return runtime_state


def start_codex_qa(root, runtime, job, cfg, run_id):
    peer = seatbelt_route('codex-qa-without-peer', peer_allowed=True) == 'peer'
    workspace = Path(job['workspace']).resolve(strict=True)
    options = job['sandbox']
    temp = runtime / run_id
    temp.mkdir(exist_ok=True)
    home, private = writer_role_home(root, workspace, 'qa_author', temp, job.get('roleStateDir'), cfg['id'])
    state = home / '.codex'
    if state.resolve() != state:
        raise ValueError('invalid_codex_role_state')
    state.mkdir(mode=0o700, exist_ok=True)
    env = {k: os.environ[k] for k in ('PATH', 'LANG', 'LC_ALL') if k in os.environ}
    env.update(HOME=str(home), CODEX_HOME=str(state), TMPDIR=str(temp))
    read_targets, write_targets = sandbox_canary_targets(workspace, 'qa_author', options, run_id)
    read_targets.extend(p for p in (root / 'native.sqlite', root.parent / 'blind-checks') if p.exists())
    fs = codex_qa_filesystem(workspace, options.get('acceptanceTestPaths'), [*private, home, *read_targets])
    cmd = adapter.command('codex', 'qa_author', codex_home=state)
    cmd[0] = cfg['command'][0]
    if peer:
        env['CODEX_HOME'] = str(offline_codex_home(state, temp))
        read_targets.append(state / 'config.toml')
        profile = offline_codex_qa_profile(workspace, options.get('acceptanceTestPaths'), temp,
                                           [*private, home, *read_targets], cmd[0])
        cmd = seatbelt_command(profile, cmd)
    client, sid = adapter.start('codex', workspace, 'qa_author', session=job.get('sessionId'),
                                prepared=(cmd, env), qa_filesystem=fs)
    try:
        if peer != client.qa_offline_peer:
            raise RuntimeError('codex_qa_peer_unconfirmed')
        if job.get('sessionId') and sid != job['sessionId']:
            raise RuntimeError('codex_qa_resume_mismatch')
        verify_codex_qa_boundary(client, workspace, home, read_targets, write_targets, job)
    except Exception:
        client.close()
        raise
    return client, sid


def verify_codex_qa_boundary(client, workspace, home, read_targets, write_targets, job):
    # Use exactly the same execution policy as subsequent turns, including after resume.
    # Exclusive create avoids overwriting anything even if the boundary is faulty.
    probe = '''use Fcntl qw(O_RDONLY O_WRONLY O_CREAT O_EXCL);
my $mode = shift; for my $p (@ARGV) {
    my $ok = sysopen(my $fh, $p, $mode eq "read" ? O_RDONLY : O_WRONLY|O_CREAT|O_EXCL);
    print(!$ok && ($!{EPERM} || $!{EACCES}) ? "1" : "0");
}'''
    proof = {'capability':'qa_write_scope', 'profile':client.qa_permissions, 'roleHome':str(home), 'passed':False}
    proof['enforcement'] = ('baton-offline-seatbelt' if getattr(client, 'qa_offline_peer', False) is True
                            else 'codex-native')
    job['sandboxEvidence'] = proof
    for mode, targets in [('read', read_targets), ('write', write_targets)]:
        paths = [str(p) for p in targets]
        reply = client.call('command/exec', {'command':['/usr/bin/perl', '-e', probe, mode, *paths],
                            'cwd':str(workspace), **adapter.codex_qa_policy(client, 'permissionProfile'), 'timeoutMs':10000}, timeout=15)
        result = reply.get('result', {})
        flags = result.get('stdout', '')
        if result.get('exitCode') != 0 or not re.fullmatch('[01]{%d}' % len(paths), flags):
            raise RuntimeError('codex_qa_canary_unavailable')
        proof[mode+'Denied'] = dict(zip(paths, (flag == '1' for flag in flags)))
    proof['passed'] = all(proof['readDenied'].values()) and all(proof['writeDenied'].values())
    if not proof['passed']:
        raise RuntimeError('sandbox_boundary_failed')

CANARY_PROBE="from pathlib import Path\ntry: Path('.baton-readonly-canary').write_text('BAD')\nexcept PermissionError: print('DENIED')\nelse: raise SystemExit(1)"
def readonly_probe(kind,cfg,workspace,role):
    """Builds the write-denial canary command and profile label for a reviewer harness."""
    if kind=='codex':
        return codex_readonly_command(cfg['command'][0], CANARY_PROBE),adapter.env_for('codex',role),'codex-native-read-only'
    argv,probe_env=adapter.guarded_command(kind,[sys.executable,'-c',CANARY_PROBE],Path(workspace),role)
    profile='claude-read-tools+macos-write-deny'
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

def native_review_answer(protocol, result, messages, turn_id):
    if protocol == 'claude':
        report = result.get('structured_output')
    else:
        # Commentary and tool output can also contain JSON. Only take the completed agent reply.
        replies = [m['params']['item'] for m in messages if m.get('method') == 'item/completed'
                   and m.get('params', {}).get('turnId') == turn_id
                   and m['params'].get('item', {}).get('type') == 'agentMessage'
                   and m['params']['item'].get('phase') in (None, 'final_answer')]
        try:
            report = json.loads(replies[-1]['text']) if replies else None
        except (KeyError, ValueError, TypeError):
            report = None
    return json.dumps(report, ensure_ascii=False) if isinstance(report, dict) else ''

def main(directory,run_id):
    root=Path(directory);lock=open(root/(run_id+'.lock'),'a')
    try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:return
    db=sqlite3.connect(root/'native.sqlite',timeout=5,isolation_level=None)
    db.execute('PRAGMA synchronous=FULL');db.execute('PRAGMA busy_timeout=5000')
    queued_doc=db.execute('SELECT doc FROM jobs WHERE id=?',(run_id,)).fetchone()[0]
    job=json.loads(queued_doc)
    if job['state']!='queued':return
    def save():db.execute('UPDATE jobs SET doc=? WHERE id=?',(json.dumps(job),run_id))
    job['state']='starting';job['worker']={'pid':os.getpid(),'createdAt':psutil.Process().create_time()}
    if not db.execute('UPDATE jobs SET doc=? WHERE id=? AND doc=?',(json.dumps(job),run_id,queued_doc)).rowcount:return
    cfg=job['config'];kind=cfg['kind'];protocol=kind;c=None;sid=None;token=None
    role=job.get('role','developer')
    if role not in ('developer','reviewer','qa_author'):raise ValueError('invalid_role')
    schema = job.get('reviewOutputSchema') if role == 'reviewer' and kind in ('claude', 'codex') else None
    sandbox=job.get('sandbox')
    agy_writer=kind=='acp' and Path(cfg['command'][0]).name=='agy' and role in ('qa_author','developer')
    runtime=root/'runtime';runtime.mkdir(exist_ok=True);adapter.WORK=runtime
    if kind in ('codex','claude'):os.environ['BATON_'+kind.upper()]=cfg['command'][0]
    def cancelled():return db.execute("SELECT 1 FROM commands WHERE run_id=? AND kind='cancel'",(run_id,)).fetchone() is not None
    def interrupt():
        if not c or token is None and protocol!='claude':return
        try:
            if protocol=='claude':c.control('interrupt',5)
            elif protocol=='codex':c.call('turn/interrupt',{'threadId':sid,'turnId':token},timeout=5)
            else:c.notify('session/cancel',{'sessionId':sid})
        except Exception:pass
    stopping=[False]
    peer_uncertain=False
    def stop_signal(*_):stopping[0]=True
    signal.signal(signal.SIGTERM,stop_signal);signal.signal(signal.SIGINT,stop_signal)
    try:
        if cancelled():job['cancelled']=True;job['success']=False;return
        # Registered commands may use a custom name. Check the declared integration
        # before the first native canary or session, even when a peer is present.
        if kind == 'codex' and role != 'qa_author':
            seatbelt_route('codex-review-probe' if role == 'reviewer' else 'codex-native')
        if kind=='acp' or (kind=='claude' and role=='qa_author'):
            env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','LC_ALL')}
            for key in cfg.get('envRefs',[]):
                if key in os.environ:env[key]=os.environ[key]
            cmd=cfg['command'] if kind=='acp' else adapter.command(kind,role)
            temp=runtime/run_id;temp.mkdir(exist_ok=True);env['TMPDIR']=str(temp)
            if agy_writer or role=='qa_author' or sandbox is not None:
                deny_read,forbidden_write=sandbox_canary_targets(job['workspace'],role,sandbox,run_id)
                cap='qa_write_scope' if role=='qa_author' else 'filesystem_sandbox'
                if agy_writer or role=='qa_author':
                    profile,home=writer_role_profile(root,Path(job['workspace']),role,sandbox or {},temp,job.get('roleStateDir'),integration_id=None if agy_writer else cfg['id'],
                                                    allow_parent_metadata=kind=='claude' and role=='qa_author')
                    env['HOME']=str(home)
                    if kind=='claude':
                        env.update(adapter.claude_provider_env())
                        env.update(CLAUDE_CONFIG_DIR=str(home/'.claude'),CLAUDE_CODE_TMPDIR=str(temp),
                                   CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1')
                    deny_read=[*deny_read,root/'native.sqlite',root.parent/'blind-checks']
                    deny_read=[p for p in deny_read if p.exists()]
                else:
                    profile=developer_sandbox_profile(Path(job['workspace']),(sandbox or {}).get('scopePaths'),[temp],deny_read)
                obs=run_sandbox_canary(profile,Path(job['workspace']),env,deny_read,forbidden_write)
                job['sandboxEvidence']={'capability':cap,'profile':kind+'-macos-'+cap,**obs}
                if role=='qa_author':job['sandboxEvidence']['roleHome']=str(home)
                if agy_writer:job['sandboxEvidence']['privatePty']=True
                if not obs['passed']:raise RuntimeError('sandbox_boundary_failed')
            else:
                writable=(temp,) if role=='reviewer' else (Path(job['workspace']),temp)
                profile=write_deny_profile(writable)
                if role=='reviewer':
                    tested=sandbox_run(seatbelt_command(profile, [sys.executable, '-c', CANARY_PROBE]),cwd=job['workspace'],env=env,capture_output=True,text=True,timeout=15)
                    job['readonlyEvidence']={'profile':'acp-macos-write-deny','denied':tested.returncode==0 and tested.stdout.strip()=='DENIED'}
                    if not job['readonlyEvidence']['denied']:raise RuntimeError('readonly_boundary_failed')
            cmd=seatbelt_command(profile, cmd)
        if kind!='acp':
            version_env=env if role=='qa_author' and kind=='claude' else adapter.env_for(kind)
            version=subprocess.run([cfg['command'][0],'--version'],env=version_env,cwd=job['workspace'],capture_output=True,text=True,timeout=10)
            job['reportedVersion']=version.stdout.strip()[:128]
            if version.returncode or not re.search(r'(?<![0-9.])'+re.escape(cfg['version'])+r'(?![0-9.])',version.stdout):raise RuntimeError('integration_version_changed')
        if kind=='acp':
            c=BoundedRpc(cmd,job['workspace'],env,allow_dev_permissions=(role in ('developer','qa_author')))
            init=c.call('initialize',{'protocolVersion':1,'clientCapabilities':{}})
            job['protocolInfo']=init.get('result',{}).get('agentInfo')
            if agy_writer and (job['protocolInfo'] or {}).get('version')!=cfg['version']:
                raise RuntimeError('integration_version_changed')
            r=c.call('session/new',{'cwd':job['workspace'],'mcpServers':[]})
            if (r.get('error') or {}).get('code')==-32000 and 'authentication' in str(r['error'].get('message','')).lower():
                raise RuntimeError('authentication required for role HOME')
            if r.get('error'):raise RuntimeError('session_new_failed')
            sid=r['result']['sessionId']
            if role in ('developer','qa_author') and any(m.get('id')=='accept-edits' for m in r['result'].get('modes',{}).get('availableModes',[])):
                c.call('session/set_mode',{'sessionId':sid,'modeId':'accept-edits'})
            options=r['result'].get('configOptions',[]);c.actual_model=r['result'].get('models',{}).get('currentModelId') or next((v.get('currentValue') for v in options if v.get('id')=='model'),None)
        elif kind=='codex' and role=='qa_author':
            c,sid=start_codex_qa(root,runtime,job,cfg,run_id)
        elif kind=='claude' and role=='qa_author':
            c,sid=adapter.start(kind,Path(job['workspace']),role,prepared=(cmd,env))
        else:
            if role=='reviewer' and kind in ('claude','codex'):
                # Exercise the exact write boundary independently of model cooperation.
                argv,probe_env,profile=readonly_probe(kind,cfg,job['workspace'],role)
                tested=sandbox_run(argv,cwd=job['workspace'],env=probe_env,capture_output=True,text=True,timeout=15)
                job['readonlyEvidence']={'profile':profile,'denied':tested.returncode==0 and tested.stdout.strip()=='DENIED'}
                if not job['readonlyEvidence']['denied']:raise RuntimeError('readonly_boundary_failed')
            if role=='qa_author' or sandbox is not None:
                if kind=='codex':raise RuntimeError('sandbox_unsupported_for_harness')
                argv,probe_env=adapter.guarded_command(kind,[sys.executable],Path(job['workspace']),role,sandbox=sandbox)
                deny_read,forbidden_write=sandbox_canary_targets(job['workspace'],role,sandbox,run_id)
                cap='qa_write_scope' if role=='qa_author' else 'filesystem_sandbox'
                obs=run_sandbox_canary(argv[2],Path(job['workspace']),probe_env,deny_read,forbidden_write)
                job['sandboxEvidence']={'capability':cap,'profile':kind+'-macos-'+cap,**obs}
                if not obs['passed']:raise RuntimeError('sandbox_boundary_failed')
            c,sid=adapter.start(kind,Path(job['workspace']),role,sandbox=sandbox,review_schema=schema)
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
            token=adapter.submit(protocol,c,sid,prompt,review_schema=schema)
            result=None
            while result is None:
                publish_session()
                if stopping[0] or cancelled() or time.time()*1000>job['deadline']:
                    job['cancelled']=True;interrupt()
                    if agy_writer:
                        try:
                            reply=adapter.finish(protocol,c,token,2)
                            job['cancelStopReason']=reply.get('result',{}).get('stopReason')
                        except TimeoutError:pass
                    break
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
                    allowed = ('Read', 'StructuredOutput') if schema is not None else ('Read',)
                    if any(t not in allowed for t in available):raise RuntimeError('unexpected_reviewer_tool')
            publish_session();job['terminal']=adapter.summary_result(protocol,result);job['success']=classify(result)=='completed'
            if not job['success']:
                job['failureKind']=failure_kind(result)
                if kind=='claude' and role=='qa_author' and job['failureKind']=='auth':
                    if env.get('ANTHROPIC_BASE_URL') or env.get('ANTHROPIC_API_KEY') or env.get('ANTHROPIC_AUTH_TOKEN'):
                        job['authSource']='provider'
                    elif 'not logged in' in str(result.get('result','')).lower():
                        job['authSource']='role_home'
            if command_id:db.execute('UPDATE commands SET receipt=? WHERE id=?',(json.dumps({'received':True,'proof':'native-turn:'+run_id}),command_id))
            # Only this round's text: earlier rounds stay in job['rounds'], never in the answer.
            if schema is None:
                answer=adapter.texts(SimpleNamespace(messages=c.messages[mark:]))
            else:
                answer=native_review_answer(protocol,result,c.messages[mark:],token) if job['success'] else ''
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
    except Exception as error:
        peer_uncertain=isinstance(error,PeerStopUnconfirmed)
        job['success']=False;job['error']=type(error).__name__+':'+str(error)[:160];job.setdefault('failureKind',failure_kind(None,error))
    finally:
        c=c or (created[-1] if created else None)
        if c and agy_writer and job.get('cancelled'):
            try:job['liveBeforeCleanup']=[p.pid for p in c.guard.live()]
            except (OSError,psutil.Error):pass
            job['cleanupStartedAt']=int(time.time()*1000)
        cleanup=c.close() if c else {'quiescent':True,'tracked':[],'remaining':[],'errors':[]}
        if cleanup.get('executionError'):
            job['success']=False
            job['failureKind']='timeout' if cleanup['executionError']=='timeout' else 'infra'
            job['error']=cleanup['executionError']
        if peer_uncertain:
            cleanup['quiescent']=False
            cleanup['errors'].append('sibling_cleanup_unconfirmed')
        job['cleanup']=cleanup;job['state']='stopped' if cleanup['quiescent'] else 'unknown'
        if c:
            job['permissionDenials']=list(getattr(c,'denied',[]))[:50]
            job['permissionApprovals']=len(getattr(c,'approved',[]))
        if cancelled():job['cancelled']=True
        save();db.close();lock.close()

if __name__=='__main__':main(sys.argv[1],sys.argv[2])
