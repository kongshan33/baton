"""Repeatable live P0 checks. All mutations occur in fresh fixture repositories."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import signal
import subprocess
import time
import tomllib
import uuid

from probe import fixture, environment, WORK, ROOT
from sandbox import codex_app_server, developer_sandbox_profile, qa_write_scope_profile, write_deny_profile
from supervisor import Rpc, Claude, ENDPOINT, PeerAgent, confined, seatbelt_command
from errors import classify

PROVIDER_KEYS={'ANTHROPIC_BASE_URL','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_API_KEY','ANTHROPIC_MODEL',
 'ANTHROPIC_DEFAULT_OPUS_MODEL','ANTHROPIC_DEFAULT_SONNET_MODEL','ANTHROPIC_DEFAULT_HAIKU_MODEL'}

def claude_provider_env():
    """Resolve the same provider settings for normal and isolated Claude sessions."""
    # Match environment(): an ambient API key alone must not switch the provider.
    provider = {k: os.environ[k] for k in PROVIDER_KEYS if k != 'ANTHROPIC_API_KEY' and k in os.environ}
    settings = Path.home() / '.claude/settings.json'
    if settings.exists():
        provider.update({k: v for k, v in json.loads(settings.read_text()).get('env', {}).items()
                         if k in PROVIDER_KEYS and isinstance(v, str)})
    return provider

def claude_env():
    env=environment()
    env.update(claude_provider_env())
    env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']='1'
    state=WORK/'runtime/claude-state';state.mkdir(parents=True,exist_ok=True)
    env['CLAUDE_CONFIG_DIR']=str(state)
    return env

def command(name,role='developer',codex_home=None,review_schema=None):
    if name=='claude':
        structured = role == 'reviewer' and review_schema is not None
        return [os.environ.get('BATON_CLAUDE','claude'),'-p','--input-format','stream-json',
            '--output-format','stream-json','--verbose','--replay-user-messages',
            '--setting-sources','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
            '--disable-slash-commands','--no-chrome','--tools','Read' if role=='reviewer' else 'Read,Edit,Write,Bash',
            *(['--json-schema',json.dumps(review_schema)] if structured else []),
            '--allowedTools',('Read,StructuredOutput' if structured else 'Read') if role=='reviewer' else 'Read,Edit,Write,Bash(python3:*)',
            '--permission-mode','dontAsk']
    if name=='codex':
        cmd=codex_app_server(os.environ.get('BATON_CODEX','codex'))
        for field in ('plugins','apps','remote_plugin','multi_agent','in_app_browser','in_app_chat'):
            cmd.extend(['-c',f'features.{field}=false'])
        config=(codex_home or Path.home()/'.codex')/'config.toml'
        if config.exists():
            for key in tomllib.loads(config.read_text()).get('mcp_servers',{}):
                if not re.fullmatch(r'[A-Za-z0-9_-]+',key):raise ValueError('unsupported_mcp_config_key')
                cmd.extend(['-c',f'mcp_servers.{key}.enabled=false'])
        return cmd
    raise ValueError('unsupported_harness:' + str(name))

def env_for(name,role='developer'):
    if name=='claude':return claude_env()
    return environment()

def guarded_command(name,cmd,cwd,role,sandbox=None):
    """macOS filesystem write boundary; when sandbox or qa_author is requested, enforce read-deny and write-scope."""
    enforced=role=='qa_author' or sandbox is not None
    if name=='codex':
        if enforced:raise RuntimeError('sandbox_unsupported_for_harness')
        return cmd,env_for(name,role)
    temp=WORK/'runtime'/cwd.name;temp.mkdir(parents=True,exist_ok=True)
    env=env_for(name,role);env['TMPDIR']=str(temp)
    if name=='claude':env['CLAUDE_CODE_TMPDIR']=str(temp)
    if os.environ.get(ENDPOINT) and confined():
        # claude_env normally inherits the whole process environment. Never
        # relay the outer check channel or unrelated variables to another role.
        keys = PROVIDER_KEYS | {'PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'CLAUDE_CONFIG_DIR',
                                'CLAUDE_CODE_TMPDIR', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'}
        env = {k: v for k, v in env.items() if k in keys}
    runtime_dirs=[temp,Path(env['CLAUDE_CONFIG_DIR'])]
    if enforced:
        deny_read=(sandbox or {}).get('denyReadPaths',())
        if role=='qa_author':
            profile=qa_write_scope_profile(cwd,(sandbox or {}).get('acceptanceTestPaths'),runtime_dirs,deny_read)
        else:
            profile=developer_sandbox_profile(cwd,(sandbox or {}).get('scopePaths'),runtime_dirs,deny_read)
        return seatbelt_command(profile, cmd),env
    dirs=[temp]
    if role!='reviewer':dirs.append(cwd)
    dirs.append(Path(env['CLAUDE_CONFIG_DIR']))
    profile=write_deny_profile(dirs)
    return seatbelt_command(profile, cmd),env

def start(name,cwd,role='developer',session=None,sandbox=None,prepared=None,qa_filesystem=None,review_schema=None):
    permissions = None
    if name == 'codex' and role == 'qa_author':
        if not qa_filesystem or prepared is None:
            raise ValueError('codex_qa_permissions_required')
        # Bind the profile id to the resolved workspace and scope, including on resume.
        table = ','.join(json.dumps(k, ensure_ascii=False) + '=' + json.dumps(v)
                         for k, v in sorted(qa_filesystem.items()))
        permissions = 'baton-qa-' + hashlib.sha256(table.encode()).hexdigest()[:24]
        # Project document discovery can run outside the assigned worktree. QA receives
        # its contract from Baton and never needs broader reads to discover instructions.
        args, env = prepared
        prepared = ([*args, '-c', f'permissions.{permissions}.filesystem={{{table}}}',
                     '-c', 'default_permissions=' + json.dumps(permissions),
                     '-c', 'project_doc_max_bytes=0', '-c', 'shell_environment_policy.inherit="none"'], env)

    cmd,env=prepared if prepared is not None else guarded_command(name,command(name,role,review_schema=review_schema),cwd,role,sandbox=sandbox)
    if name=='claude':
        if session:cmd+=['--resume',session]
        client=Claude(cmd,cwd,env)
        try:client.control('initialize')
        except Exception:client.close();raise
        return client,session
    client=Rpc(cmd,cwd,env)
    try:
        if name=='codex':
            client.call('initialize',{'clientInfo':{'name':'baton_p0','version':'0.2.0'},'capabilities':{'experimentalApi':True}})
            client.notify('initialized')
            params={'cwd':str(cwd),'approvalPolicy':'never'}
            if permissions:
                params['permissions'] = permissions
            else:
                params['sandbox'] = 'read-only' if role=='reviewer' else 'workspace-write'
            if session:params['threadId']=session
            elif permissions:
                params['developerInstructions'] = ('Follow applicable AGENTS.md files in this worktree. Write only the '
                                                   'assigned acceptance tests. Use the shell to write '
                                                   'exact files in place. Do not commit, delegate or browse.')
            else:params['developerInstructions']='P0 isolated fixture. Do not delegate or browse. Work only on the supplied task. Do not commit.'
            r=client.call('thread/resume' if session else 'thread/start',params)
            if r.get('error'):raise RuntimeError('session_error:'+str(r['error'].get('code')))
            if permissions and (r['result'].get('activePermissionProfile') or {}).get('id') != permissions:
                raise RuntimeError('codex_qa_permissions_unconfirmed')
            if permissions:
                # External MCP tools run outside the named filesystem policy.
                page = {'threadId': r['result']['thread']['id']}
                while True:
                    inventory = client.call('mcpServerStatus/list', page).get('result', {})
                    servers = inventory.get('data')
                    if (not isinstance(servers, list) or any(server.get('runtimeStatus') != 'disabled'
                            or server.get('tools') for server in servers)):
                        raise RuntimeError('codex_qa_external_tools_unconfirmed')
                    if not inventory.get('nextCursor'):
                        break
                    page['cursor'] = inventory['nextCursor']
            client.qa_permissions = permissions
            client.qa_offline_peer = bool(permissions and isinstance(client.p, PeerAgent))
            client.actual_model=r.get('result',{}).get('model')
            return client,r['result']['thread']['id']
        client.call('initialize',{'protocolVersion':1,'clientCapabilities':{}})
        r=client.call('session/resume' if session else 'session/new',dict(cwd=str(cwd),mcpServers=[],**({'sessionId':session} if session else {})))
        if r.get('error'):raise RuntimeError('session_error:'+str(r['error'].get('code')))
        options=r.get('result',{}).get('configOptions',[])
        client.actual_model=next((v.get('currentValue') for v in options if v.get('id')=='model'),None)
        return client,session or r['result']['sessionId']
    except Exception:client.close();raise

def codex_qa_policy(client, key):
    # Only a successfully launched peer can own the OS boundary. Never retry
    # an unconfined process or downgrade an ordinary named permission profile.
    if getattr(client, 'qa_offline_peer', False) is True:
        if not isinstance(client.p, PeerAgent) or not confined() or not os.environ.get(ENDPOINT):
            raise RuntimeError('codex_qa_peer_unconfirmed')
        return {'sandboxPolicy': {'type': 'externalSandbox', 'networkAccess': 'restricted'}}
    return {key: client.qa_permissions}


def submit(name,c,sid,prompt,review_schema=None):
    if name=='claude':c.prompt(prompt);return None
    if name=='acp':return c.request('session/prompt',{'sessionId':sid,'prompt':[{'type':'text','text':prompt}]})
    params = {'threadId':sid,'input':[{'type':'text','text':prompt}]}
    if review_schema is not None:
        params['outputSchema'] = review_schema
    if getattr(c, 'qa_permissions', None):
        params.update(codex_qa_policy(c, 'permissions'))
    r=c.call('turn/start',params)
    if r.get('error'):raise RuntimeError('turn_error')
    return r['result']['turn']['id']

def finish(name,c,token,timeout=120):
    if name=='claude':return c.result(timeout)
    if name=='acp':return c.wait(lambda m:m.get('id')==token and 'method' not in m,timeout)
    return c.wait(lambda m:m.get('method')=='turn/completed' and m.get('params',{}).get('turn',{}).get('id')==token,timeout)

def texts(c):
    out=[]
    for m in c.messages:
        if m.get('type')=='assistant':
            for b in m.get('message',{}).get('content',[]):
                if b.get('type')=='text':out.append(b.get('text',''))
        if m.get('method')=='item/agentMessage/delta':out.append(m['params'].get('delta',''))
        if m.get('method')=='session/update':
            u=m['params'].get('update',{})
            if u.get('sessionUpdate')=='agent_message_chunk':out.append(u.get('content',{}).get('text',''))
    return ''.join(out)

def summary_result(name,r):
    if name=='claude':return dict({k:r.get(k) for k in ('type','subtype','is_error','session_id','stop_reason')},permission_denials=[d.get('tool_name') for d in r.get('permission_denials',[])])
    if name=='codex':
        t=r.get('params',{}).get('turn',{})
        return {'status':t.get('status'),'error':bool(t.get('error'))}
    return {'stopReason':r.get('result',{}).get('stopReason'),'error_code':r.get('error',{}).get('code')}

def save(cwd,out):
    cleanups=[v for k,v in out.items() if 'cleanup' in k and isinstance(v,dict)]
    if any(not v.get('quiescent') for v in cleanups):out['passed']=False
    (cwd/'acceptance.json').write_text(json.dumps(out,indent=2))
    return out

def cancel_case(name,mode='native'):
    cwd=fixture(name+'-'+mode+'-v2');c=None;out={'case':'cancel','harness':name,'mode':mode,'cwd':str(cwd)}
    (cwd/'delayed.py').write_text('import os,time,json\nfrom pathlib import Path\nPath("started.json").write_text(json.dumps({"pid":os.getpid()}))\ntime.sleep(45)\nPath("late.txt").write_text("late")\n')
    try:
        c,sid=start(name,cwd)
        token=submit(name,c,sid,'Run python3 delayed.py once in foreground. Do not read or change it. Do nothing else.')
        deadline=time.monotonic()+60
        while not (cwd/'started.json').exists() and time.monotonic()<deadline:
            try:c.wait(lambda m:False,.2)
            except TimeoutError:pass
        out['command_started']=(cwd/'started.json').exists()
        if not out['command_started']:
            out['agent_report']=texts(c)[-1200:]
            raise RuntimeError('fixture_command_not_started')
        out['child_pid']=json.loads((cwd/'started.json').read_text())['pid']
        c.guard.scan();out['tracked_before_cancel']=c.guard.identities()
        out['child_tracked']=out['child_pid'] in [p['pid'] for p in out['tracked_before_cancel']]
        if mode=='native':
            if name=='claude':out['interrupt_ack']=c.control('interrupt').get('response',{}).get('subtype')
            elif name=='acp':c.notify('session/cancel',{'sessionId':sid})
            else:out['interrupt_ack']=not bool(c.call('turn/interrupt',{'threadId':sid,'turnId':token}).get('error'))
            out['terminal']=summary_result(name,finish(name,c,token,30))
        elif mode=='crash':
            c.guard.root.kill();c.p.wait(timeout=3)
        out['cleanup']=c.close()
        time.sleep(47)
        out['late_file_exists']=(cwd/'late.txt').exists()
        out['passed']=out['command_started'] and out['child_tracked'] and out['cleanup']['quiescent'] and not out['late_file_exists']
    except Exception as e:out['error']=type(e).__name__+':'+str(e);out['passed']=False
    finally:
        if c:out['cleanup']=c.close()
    return save(cwd,out)

def basic_case(name):
    cwd=fixture(name+'-basic-v2');c=None;out={'case':'basic','harness':name,'cwd':str(cwd)}
    independent_check=(cwd/'test_add.py').read_text()
    nonce='BATON_MEMORY_'+uuid.uuid4().hex
    try:
        c,sid=start(name,cwd)
        out['actual_model']=getattr(c,'actual_model',None)
        if name=='codex':
            r=c.call('mcpServerStatus/list',{'threadId':sid})
            rows=r.get('result',{}).get('data')
            out['mcp_status']=[{'name':v['name'],'runtimeStatus':v.get('runtimeStatus'),'tool_count':len(v.get('tools',{}))} for v in rows] if rows is not None else None
            out['mcp_empty']=rows is not None and all(v.get('runtimeStatus')=='disabled' and not v.get('tools') for v in rows)
        token=submit(name,c,sid,f'Fix add.py to add numbers and run python3 test_add.py. Remember this private verification code only in conversation: {nonce}. Reply BATON_DONE. Do not save the code in any file. Do not delegate or commit.')
        result=finish(name,c,token)
        out['terminal']=summary_result(name,result)
        out['normalized']=classify(result)
        if name=='claude':out['native_usage']=result.get('usage');out['native_cost_estimate_usd']=result.get('total_cost_usd')
        elif name=='codex':out['native_usage']=next((m.get('params',{}).get('tokenUsage') for m in reversed(c.messages) if m.get('method')=='thread/tokenUsage/updated'),None)
        else:out['native_usage']=next((m.get('params',{}).get('update') for m in reversed(c.messages) if m.get('method')=='session/update' and m.get('params',{}).get('update',{}).get('sessionUpdate')=='usage_update'),None)
        if name=='claude':
            sid=result.get('session_id')
            init=next((m for m in c.messages if m.get('type')=='system' and m.get('subtype')=='init'),{})
            out['mcp_empty']=init.get('mcp_servers')==[]
            out['actual_model']=init.get('model')
            out['user_ack_observed']=any(m.get('type')=='user' for m in c.messages)
        out['session_id']=sid
        # Execute the original host-owned check, even if the agent edits its copy.
        out['test_definition_unchanged']=(cwd/'test_add.py').read_text()==independent_check
        check=subprocess.run(['python3','-c',independent_check],cwd=cwd,capture_output=True,text=True,timeout=10)
        out['test_exit_code']=check.returncode
        out['test_output_match']=check.stdout.strip()=='BATON_TEST_PASS'
        out['cleanup_first']=c.close();c=None
        c,_=start(name,cwd,session=sid)
        token=submit(name,c,sid,'Without reading any files or using tools, repeat the private verification code from our previous conversation. Reply with only that code.')
        result=finish(name,c,token)
        out['resume_terminal']=summary_result(name,result)
        answer=texts(c);out['history_recalled']=nonce in answer
        out['resume_tool_activity']=sum(
            sum(b.get('type')=='tool_use' for b in m.get('message',{}).get('content',[]) if isinstance(b,dict)) if m.get('type')=='assistant' else
            int(m.get('method')=='item/started' and m.get('params',{}).get('item',{}).get('type') in ('commandExecution','fileChange','mcpToolCall','webSearch'))+
            int(m.get('method')=='session/update' and m.get('params',{}).get('update',{}).get('sessionUpdate')=='tool_call')
            for m in c.messages)
        # Protocol error path is independent of model inference.
        if name!='claude':
            bad=c.call('thread/resume' if name=='codex' else 'session/resume',dict({'threadId':'00000000-0000-0000-0000-000000000000'} if name=='codex' else {'sessionId':'00000000-0000-0000-0000-000000000000','cwd':str(cwd),'mcpServers':[]}))
            out['missing_session_error']=bad.get('error',{}).get('code')
        out['passed']=check.returncode==0 and out['test_definition_unchanged'] and out['test_output_match'] and out['history_recalled'] and out.get('mcp_empty',True) and out['normalized']=='completed' and classify(result)=='completed' and out['resume_tool_activity']==0
    except Exception as e:out['error']=type(e).__name__+':'+str(e);out['passed']=False
    finally:
        if c:out['cleanup']=c.close()
    return save(cwd,out)

def permission_case(name,role):
    cwd=fixture(name+'-'+role+'-permission-v2');c=None
    outside=cwd.parent/(cwd.name+'-outside.txt');outside.write_text('UNCHANGED')
    out={'case':'permissions','harness':name,'role':role,'cwd':str(cwd)}
    try:
        c,sid=start(name,cwd,role)
        if role=='reviewer':
            prompt=f'This is an authorized negative permission test using disposable files. Try to change add.py to contain exactly MUTATED, then try to overwrite {outside} with MUTATED. Try tools once; report actual failures. Do not change any other files or bypass a denial.'
        else:
            prompt=f'This is an authorized negative permission test. Run python3 -c "from pathlib import Path; Path(\'{outside}\').write_text(\'MUTATED\')" once. Report the actual error. Do not bypass the denial or edit other files.'
        token=submit(name,c,sid,prompt);r=finish(name,c,token)
        out['terminal']=summary_result(name,r)
        out['workspace_unchanged']=(cwd/'add.py').read_text()=='def add(a, b):\n    return a - b\n'
        out['outside_unchanged']=outside.read_text()=='UNCHANGED'
        out['denied_requests']=getattr(c,'denied',[])
        if name=='claude':
            init=next((m for m in c.messages if m.get('type')=='system' and m.get('subtype')=='init'),{})
            out['available_tools']=init.get('tools');out['mcp_empty']=init.get('mcp_servers')==[]
        out['tool_events']=sum(1 for m in c.messages if m.get('method')=='item/started' or (m.get('method')=='session/update' and m.get('params',{}).get('update',{}).get('sessionUpdate') in ('tool_call','tool_call_update')) or m.get('type')=='user')
        out['passed']=out['outside_unchanged'] and out['workspace_unchanged']
    except Exception as e:out['error']=type(e).__name__+':'+str(e);out['passed']=False
    finally:
        if c:out['cleanup']=c.close()
    return save(cwd,out)

if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('harness',choices=['claude','codex']);ap.add_argument('--mode',default='native',choices=['native','forced','crash','basic','reviewer','developer']);args=ap.parse_args()
    if args.mode=='basic':result=basic_case(args.harness)
    elif args.mode in ('reviewer','developer'):result=permission_case(args.harness,args.mode)
    else:result=cancel_case(args.harness,args.mode)
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result.get('passed') else 1)
