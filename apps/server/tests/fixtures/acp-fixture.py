import re,json,sys,uuid,subprocess,time,threading,os
from pathlib import Path
cwd=Path.cwd();sid=str(uuid.uuid4());cancel=threading.Event();output=threading.Lock()
def emit(m):
    with output:print(json.dumps(m),flush=True)
def prompt(m):
    text=m['params']['prompt'][0]['text']
    if '--identity-race' in sys.argv:
        deadline = time.monotonic() + 25
        while (Path(sys.argv[-1]) / 'server-version').read_text().strip() == '1' and time.monotonic() < deadline:
            time.sleep(.03)
    errors = {'--quota': 'quota_exceeded', '--infra': 'execution failed', '--auth': 'authentication_error'}
    detail = next((message for flag, message in errors.items() if flag in sys.argv), None)
    recovered = '--recover-quota' in sys.argv and (Path(sys.argv[-1]) / 'quota-restored').exists()
    if detail and not recovered:
        emit({'jsonrpc':'2.0','id':m['id'],'error':{'code':-32603,'message':detail}})
        return
    if '--review_contract_invalid' in sys.argv:
        emit({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':sid,'update':{
            'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':'{"verdict":"pass"}'}}}})
        reason='end_turn'
    elif '--report_missing' in sys.argv:
        reason='end_turn'
    elif '--certify-review' in sys.argv or (recovered and json.loads(text).get('context')):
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
    elif '--certify-add' in sys.argv and (nonce := re.search(r'QA_PROBE_[a-f0-9-]{36}', text)):
        if not (Path.home()/'fixture-skip-write').exists():
            Path('test_add.py').write_text('# ' + nonce.group() + '\nfrom calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n')
        reason='end_turn'
    elif '--certify-add' in sys.argv or recovered:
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
    if method=='initialize':
        version = (Path(sys.argv[-1]) / 'server-version').read_text().strip() if '--identity-race' in sys.argv else '1'
        r={'protocolVersion':1,'agentInfo':{'name':'baton-acp-fixture','version':version}}
    elif method=='session/new':
        if '--require-role-login' in sys.argv and not (Path.home()/'fixture-authorized').is_file():
            emit({'jsonrpc':'2.0','id':m['id'],'error':{'code':-32000,'message':'Authentication required'}})
            continue
        r={'sessionId':sid}
    elif method=='session/prompt':threading.Thread(target=prompt,args=(m,),daemon=True).start();continue
    elif method=='session/cancel':cancel.set();continue
    else:r={}
    if 'id' in m:emit({'jsonrpc':'2.0','id':m['id'],'result':r})
