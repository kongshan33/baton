import json,sys,uuid,subprocess,time,threading,os
from pathlib import Path
cwd=Path.cwd();sid=str(uuid.uuid4());cancel=threading.Event();output=threading.Lock()
def emit(m):
    with output:print(json.dumps(m),flush=True)
def prompt(m):
    text=m['params']['prompt'][0]['text']
    if '--certify-review' in sys.argv:
        packet=json.loads(json.loads(text)['context'])
        report=dict(packet['binding'],verdict='pass',acceptance_results=[
            {'id':item['id'],'status':'pass','evidence':'calc.py:2 returns the sum'}
            for item in packet['contract']['acceptance']],findings=[],rechecks=[])
        emit({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':sid,'update':{
            'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':json.dumps(report)}}}})
        reason='end_turn'
    elif '--echo-token' in sys.argv:
        emit({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':sid,'update':{
            'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':os.environ['BATON_TEST_SECRET']}}}})
        reason='end_turn'
    elif '--certify-add' in sys.argv:
        Path('calc.py').write_text('def add(a,b):\n    return a+b\n')
        reason='end_turn'
    elif 'delay' in text:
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
if '--hang-handshake' in sys.argv:
    child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(70)'])
    Path('child.pid').write_text(str(child.pid))
    time.sleep(70)
for line in sys.stdin:
    m=json.loads(line);method=m.get('method')
    if method=='initialize':r={'protocolVersion':1,'agentInfo':{'name':'baton-acp-fixture','version':'1'}}
    elif method=='session/new':r={'sessionId':sid}
    elif method=='session/prompt':threading.Thread(target=prompt,args=(m,),daemon=True).start();continue
    elif method=='session/cancel':cancel.set();continue
    else:r={}
    if 'id' in m:emit({'jsonrpc':'2.0','id':m['id'],'result':r})
