"""Local provider fault injection; fake credentials, never real provider calls."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # shared modules in packages/harness/
import argparse
import json
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
import socket
import threading
import time
from adapters import command,env_for,fixture,save,submit,finish
from supervisor import Claude,Rpc
from errors import classify

class FaultServer(ThreadingHTTPServer):
    daemon_threads=True

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):self.do_POST()
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length','0')))
        self.server.requests_seen+=1
        # Prove the injected route received a fake credential, never save headers.
        auth=self.headers.get('Authorization') or self.headers.get('x-api-key','')
        if auth and 'baton-fake-key' not in auth:self.server.unexpected_auth=True
        if self.server.mode=='disconnect':self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
        if self.server.mode=='timeout':time.sleep(25);return
        status=int(self.server.mode)
        types={401:'authentication_error',402:'insufficient_quota',429:'rate_limit_error',503:'overloaded_error'}
        data=json.dumps({'type':'error','error':{'type':types[status],'message':f'BATON_INJECTED_{status}'}}).encode()
        self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers()
        try:self.wfile.write(data)
        except BrokenPipeError:pass

def run(name,mode):
    cwd=fixture(name+'-fault-'+mode);out={'case':'provider_fault','harness':name,'injection':mode,'cwd':str(cwd)}
    srv=FaultServer(('127.0.0.1',0),Handler);srv.mode=mode;srv.requests_seen=0;srv.unexpected_auth=False
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    url=f'http://127.0.0.1:{srv.server_port}'
    env=env_for(name);cmd=command(name);c=None
    try:
        if name=='claude':
            for key in list(env):
                if key.startswith('ANTHROPIC_'):env.pop(key)
            env.update(ANTHROPIC_BASE_URL=url,ANTHROPIC_AUTH_TOKEN='baton-fake-key',ANTHROPIC_MODEL='baton-fault-model',CLAUDE_CODE_MAX_RETRIES='0')
            c=Claude(cmd,cwd,env);c.control('initialize');sid=None
        elif name=='codex':
            env['BATON_FAULT_KEY']='baton-fake-key'
            overrides={'model_provider':'baton_fault','model_providers.baton_fault.name':'Baton fault fixture',
                'model_providers.baton_fault.base_url':url,'model_providers.baton_fault.wire_api':'responses',
                'model_providers.baton_fault.env_key':'BATON_FAULT_KEY','model_providers.baton_fault.requires_openai_auth':False,
                'model_providers.baton_fault.request_max_retries':0,'model_providers.baton_fault.stream_max_retries':0}
            for k,v in overrides.items():cmd+=['-c',f'{k}={json.dumps(v)}']
            c=Rpc(cmd,cwd,env);c.call('initialize',{'clientInfo':{'name':'baton_fault','version':'0.2'}});c.notify('initialized')
            sid=c.call('thread/start',{'cwd':str(cwd),'sandbox':'read-only','approvalPolicy':'never'})['result']['thread']['id']
        else:
            state=cwd/'dsh-state';state.mkdir();env['DSH_HOME']=str(state)
            env['DEEPSEEK_API_KEY']='baton-fake-key';env['DEEPSEEK_BASE_URL']=url
            c=Rpc(cmd,cwd,env);c.call('initialize',{'protocolVersion':1,'clientCapabilities':{}})
            sid=c.call('session/new',{'cwd':str(cwd),'mcpServers':[]})['result']['sessionId']
        token=submit(name,c,sid,'Reply OK without using tools.')
        try:
            result=finish(name,c,token,18)
            # Some providers put detail in error notifications before terminal.
            category=classify(result)
            if category in ('unknown','execution_failed'):
                category=classify(c.messages)
            out['normalized']=category
        except Exception as error:out['normalized']=classify(exception=error)
        out['requests_seen']=srv.requests_seen;out['fake_auth_only']=not srv.unexpected_auth
        expected={'401':'authentication','402':'quota_exceeded','429':'rate_limited','503':'provider_unavailable','disconnect':'network','timeout':'timeout'}[mode]
        out['expected']=expected;out['passed']=out['normalized']==expected and srv.requests_seen>0 and not srv.unexpected_auth
    except Exception as e:out['error']=type(e).__name__;out['passed']=False
    finally:
        if c:out['cleanup']=c.close()
        srv.shutdown();srv.server_close()
    return save(cwd,out)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('harness',choices=['claude','codex','dsh']);p.add_argument('mode',choices=['401','402','429','503','disconnect','timeout']);a=p.parse_args()
    result=run(a.harness,a.mode)
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result.get('passed') else 1)
