"""Serial live regression runner. Does not hide a failed case behind later passes."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # shared modules in packages/harness/
import json
import subprocess
import sys
from pathlib import Path
from probe import ROOT,WORK
from supervisor import TreeGuard

if __name__=='__main__':
    rows=[]
    for harness in ('claude','codex','dsh'):
        p=subprocess.Popen([sys.executable,str(ROOT/'packages/harness/probe.py'),harness],cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,start_new_session=True)
        guard=TreeGuard(p)
        try:stdout,_=p.communicate(timeout=360)
        except subprocess.TimeoutExpired:stdout='';guard.stop()
        finally:cleanup=guard.stop()
        try:result=json.loads(stdout)
        except json.JSONDecodeError:result={'passed':False,'error':'invalid_probe_output'}
        result['probe_exit_code']=p.returncode;result['outer_cleanup']=cleanup
        if not cleanup['quiescent']:result['passed']=False
        rows.append(result)
        (WORK/'final-basics.json').write_text(json.dumps(rows,indent=2))
        print(json.dumps({'harness':harness,'passed':result.get('passed'),'cwd':result.get('cwd'),'error':result.get('error')}),flush=True)
    raise SystemExit(0 if all(r.get('passed') and r['probe_exit_code']==0 for r in rows) else 1)
