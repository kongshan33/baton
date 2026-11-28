"""Bounded MCP stdio gateway. Only owner-configured argv and environment references are accepted."""
import sys,json,os,time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from supervisor import Rpc
p=json.load(sys.stdin);g=p['grant'];client=None;out={}
class BoundedRpc(Rpc):
    def _read(self,stream):
        size=0
        while True:
            line=stream.readline(1048577)
            if not line:break
            size+=len(line)
            if len(line)>1048576 or size>1048576:
                self.q.put({'transport_error':'output_limit'});break
            try:self.q.put(json.loads(line))
            except Exception:self.q.put({'transport_error':'invalid_json'});break
        self.q.put({'transport_eof':True})
try:
    env={k:v for k,v in os.environ.items() if k in ('PATH','HOME','LANG','LC_ALL') or k in g.get('envRefs',[])}
    client=BoundedRpc(g['command'],p['cwd'],env);deadline=time.monotonic()+min(30,g['timeoutMs']/1000)
    def remaining():return max(0.01,deadline-time.monotonic())
    result=client.call('initialize',{'protocolVersion':'2025-11-25','capabilities':{},'clientInfo':{'name':'baton','version':'0.4.0'}},timeout=remaining())
    if result.get('error'):raise RuntimeError('initialization_failed')
    client.notify('notifications/initialized',{})
    listed=client.call('tools/list',{},timeout=remaining())
    if p['tool'] not in [t['name'] for t in listed.get('result',{}).get('tools',[])]:raise RuntimeError('tool_not_advertised')
    result=client.call('tools/call',{'name':p['tool'],'arguments':p['arguments']},timeout=remaining())
    if result.get('error'):raise RuntimeError('tool_rpc_failed')
    out['result']=result['result']
except Exception as error:out['error']=type(error).__name__
finally:
    out['cleanup']=client.close() if client else {'quiescent':True}
print(json.dumps(out))
