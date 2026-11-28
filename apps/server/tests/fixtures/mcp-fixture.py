import sys,json,time
for line in sys.stdin:
    m=json.loads(line)
    if 'id' not in m:continue
    method=m['method']
    if method=='initialize':r={'protocolVersion':'2025-11-25','capabilities':{'tools':{}},'serverInfo':{'name':'fixture','version':'1'}}
    elif method=='tools/list':r={'tools':[{'name':'echo','inputSchema':{'type':'object'}},{'name':'slow','inputSchema':{'type':'object'}}]}
    elif method=='tools/call':
        if m['params']['name']=='slow':time.sleep(20)
        r={'content':[{'type':'text','text':json.dumps(m['params']['arguments'])}]}
    else:r={}
    print(json.dumps({'jsonrpc':'2.0','id':m['id'],'result':r}),flush=True)
