import json,os,sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'runtime'))
import worker

class BoundedRpcPermissionsTest(unittest.TestCase):
    def _run_permission_exchange(self,request,allow_dev_permissions=False):
        code='import json,sys; print('+repr(json.dumps(request))+',flush=True); r=json.loads(sys.stdin.readline()); print(json.dumps({"observed":r}),flush=True)'
        p=worker.BoundedRpc([sys.executable,'-u','-c',code],'.',os.environ.copy(),allow_dev_permissions=allow_dev_permissions)
        try:
            observed=p.wait(lambda m:'observed' in m)['observed']
            return observed,list(p.approved),list(p.denied)
        finally:
            p.close()

    def test_dev_allows_once_and_records_approval(self):
        request={
            'jsonrpc':'2.0',
            'id':42,
            'method':'session/request_permission',
            'params':{
                'options':[
                    {'optionId':'always','kind':'allow_always'},
                    {'optionId':'once','kind':'allow_once'},
                    {'optionId':'deny','kind':'reject_once'},
                ]
            },
        }
        observed,approved,denied=self._run_permission_exchange(request,allow_dev_permissions=True)
        self.assertEqual(observed['id'],42)
        self.assertEqual(observed['result']['outcome'],{'outcome':'selected','optionId':'once'})
        self.assertEqual(approved,['session/request_permission'])
        self.assertEqual(denied,[])

    def test_dev_never_uses_allow_always_when_allow_once_missing(self):
        request={
            'jsonrpc':'2.0',
            'id':43,
            'method':'session/request_permission',
            'params':{
                'options':[
                    {'optionId':'always','kind':'allow_always'},
                    {'optionId':'deny','kind':'reject_once'},
                ]
            },
        }
        observed,approved,denied=self._run_permission_exchange(request,allow_dev_permissions=True)
        self.assertEqual(observed['result']['outcome'],{'outcome':'selected','optionId':'deny'})
        self.assertEqual(approved,[])
        self.assertEqual(denied,['session/request_permission'])

    def test_reviewer_or_default_denies_with_reject_once(self):
        request={
            'jsonrpc':'2.0',
            'id':44,
            'method':'session/request_permission',
            'params':{
                'options':[
                    {'optionId':'once','kind':'allow_once'},
                    {'optionId':'deny','kind':'reject_once'},
                ]
            },
        }
        observed,approved,denied=self._run_permission_exchange(request,allow_dev_permissions=False)
        self.assertEqual(observed['result']['outcome'],{'outcome':'selected','optionId':'deny'})
        self.assertEqual(approved,[])
        self.assertEqual(denied,['session/request_permission'])

    def test_dev_still_denies_other_approval_methods(self):
        request={
            'jsonrpc':'2.0',
            'id':45,
            'method':'item/commandExecution/requestApproval',
            'params':{},
        }
        observed,approved,denied=self._run_permission_exchange(request,allow_dev_permissions=True)
        self.assertEqual(observed['result'],{'decision':'decline'})
        self.assertEqual(approved,[])
        self.assertEqual(denied,['item/commandExecution/requestApproval'])

if __name__=='__main__':unittest.main()
