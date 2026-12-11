import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # shared modules in packages/harness/
import unittest
from errors import classify
class FailureTests(unittest.TestCase):
    def test_false_success(self):
        self.assertEqual(classify({'type':'result','subtype':'success','is_error':True,'result':'Not logged in'}),'authentication')
    def test_role_home_authentication_at_session_creation(self):
        self.assertEqual(classify(exception=RuntimeError('authentication required for role HOME')), 'authentication')
        self.assertEqual(classify(exception=RuntimeError('session_new_failed')), 'unknown')
    def test_cancellation_requires_quiescence(self):
        self.assertEqual(classify({'is_error':True},cancel_requested=True,quiescent=False),'stop_unconfirmed')
        self.assertEqual(classify({'is_error':True},cancel_requested=True,quiescent=True),'cancelled')
    def test_status_codes(self):
        for code,expected in [(401,'authentication'),(402,'quota_exceeded'),(429,'rate_limited'),(503,'provider_unavailable')]:
            with self.subTest(code=code):self.assertEqual(classify({'error':{'status':code}}),expected)
    def test_ids_and_ports_are_not_http_errors(self):
        self.assertEqual(classify({'id':'ab-402-cd','session_id':'429','error':'connection error at http://127.0.0.1:40123'}),'network')
    def test_success_text_is_not_error(self):
        self.assertEqual(classify({'type':'result','is_error':False,'result':'HTTP 401 means unauthorized'}),'completed')
    def test_unknown_is_not_success(self):self.assertEqual(classify({'subtype':'success'}),'unknown')
if __name__=='__main__':unittest.main()
