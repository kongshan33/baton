import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'runtime'))
import worker

class FailureKindTest(unittest.TestCase):
    def test_codex_usage_limit_is_quota(self):
        payload={'method':'turn/completed','params':{'turn':{'status':'failed','error':{'codexErrorInfo':'usage_limit_exceeded','message':'You have hit your usage limit'}}}}
        self.assertEqual(worker.failure_kind(payload),'quota')
    def test_quota_and_auth_signals(self):
        self.assertEqual(worker.failure_kind({'type':'result','is_error':True,'result':'insufficient_quota'}),'quota')
        self.assertEqual(worker.failure_kind({'type':'result','is_error':True,'result':'Not logged in'}),'auth')
        self.assertEqual(worker.failure_kind({'error':{'code':401}}),'auth')
    def test_transient_failures_are_infra_not_quota(self):
        self.assertEqual(worker.failure_kind({'error':{'message':'rate limit, retry later'}}),'infra')
        self.assertEqual(worker.failure_kind({'error':{'code':503}}),'infra')
    def test_exceptions(self):
        self.assertEqual(worker.failure_kind(None,TimeoutError()),'timeout')
        self.assertEqual(worker.failure_kind(None,ValueError('bad frame')),'contract_invalid')
        self.assertEqual(worker.failure_kind(None,RuntimeError('session_new_failed')),'unknown')
    def test_codex_readonly_probe(self):
        argv,_env,profile=worker.readonly_probe('codex',{'command':['/usr/local/bin/codex']},'/tmp','reviewer')
        self.assertEqual(profile,'codex-native-read-only')
        self.assertEqual(argv[:3],['/usr/local/bin/codex','sandbox','--'])
        self.assertIn('.baton-readonly-canary',argv[-1])

if __name__=='__main__':unittest.main()
