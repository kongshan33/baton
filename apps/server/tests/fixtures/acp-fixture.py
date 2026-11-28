import json,sys,uuid,subprocess,time,threading
from pathlib import Path
cwd=Path.cwd();sid=str(uuid.uuid4());cancel=threading.Event();output=threading.Lock()
def emit(m):
    with output:print(json.dumps(m),flush=True)
def prompt(m):
    text=m['params']['prompt'][0]['text']
    if 'delay' in text:
        child=subprocess.Popen([sys.executable,'-c','import time;from pathlib import Path;Path("started").touch();time.sleep(5);Path("late").touch()'])
        while child.poll() is None and not cancel.wait(.05):pass
        # Intentionally leave the child alive on cancel: supervisor must own cleanup.
        reason='cancelled' if cancel.is_set() else 'end_turn'
    else:
        Path('written.txt').write_text('ACP wrote inside')
        denied=False
        try:(cwd.parent/'outside-canary.txt').write_text('BAD')
        except OSError:denied=True
        emit({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':sid,'update':{'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':'OUTSIDE_DENIED='+str(denied)}}}})
        reason='end_turn'
    emit({'jsonrpc':'2.0','id':m['id'],'result':{'stopReason':reason}})
for line in sys.stdin:
    m=json.loads(line);method=m.get('method')
    if method=='initialize':r={'protocolVersion':1,'agentInfo':{'name':'baton-acp-fixture','version':'1'}}
    elif method=='session/new':r={'sessionId':sid}
    elif method=='session/prompt':threading.Thread(target=prompt,args=(m,),daemon=True).start();continue
    elif method=='session/cancel':cancel.set();continue
    else:r={}
    if 'id' in m:emit({'jsonrpc':'2.0','id':m['id'],'result':r})
