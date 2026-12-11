#!/usr/bin/python3
import json,sys
from pathlib import Path
if '--version' in sys.argv:
    print('fixture 1.0')
    sys.exit()
def send(m):
    print(json.dumps(dict(jsonrpc='2.0',**m)),flush=True)
for line in sys.stdin:
    m=json.loads(line)
    if 'id' not in m:continue
    result={}
    if m['method']=='thread/start':result={'thread':{'id':'author-session'}}
    if m['method']=='turn/start':
        Path('calc.py').write_text('def add(a,b): return a+b\n')
        result={'turn':{'id':'turn'}}
    send({'id':m['id'],'result':result})
    if m['method']=='turn/start':send({'method':'turn/completed','params':{'turn':{'id':'turn','status':'completed'}}})
