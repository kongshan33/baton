import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # shared modules in packages/harness/
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest

from unittest.mock import patch

from supervisor import ENDPOINT, JsonProcess, PeerAgent, PeerStopUnconfirmed, TreeGuard, Rpc, _send

class PeerReceiptTests(unittest.TestCase):
    def test_no_identity_is_not_a_confirmed_stop(self):
        client, host = socket.socketpair()
        host.close()
        with client, patch.dict(os.environ, {ENDPOINT: 'test'}), \
             patch('supervisor.connect_peer', return_value=client):
            with self.assertRaises(PeerStopUnconfirmed):
                PeerAgent([], '.', {}, {})

    def test_execution_limit_survives_confirmed_cleanup(self):
        client, host = socket.socketpair()
        with host, client, patch.dict(os.environ, {ENDPOINT: 'test'}), \
             patch('supervisor.connect_peer', return_value=client):
            _send(host, b'P', json.dumps({'pid': 1, 'created': 0}).encode())
            agent = PeerAgent([], '.', {}, {})
            try:
                _send(host, b'R', json.dumps({'cleanup': {'quiescent': True}, 'error': 'output_limit'}).encode())
                cleanup = agent.stop()
                self.assertTrue(cleanup['quiescent'])
                self.assertEqual(cleanup['executionError'], 'output_limit')
            finally:
                agent.stdin.close()
                agent.stdout.close()
                agent.stderr.close()

    def test_missing_final_receipt_never_confirms_cleanup(self):
        client, host = socket.socketpair()
        with host, client, patch.dict(os.environ, {ENDPOINT: 'test'}), \
             patch('supervisor.connect_peer', return_value=client):
            _send(host, b'P', json.dumps({'pid': 1, 'created': 0}).encode())
            agent = PeerAgent([], '.', {}, {})
            try:
                host.close()
                cleanup = agent.stop()
                self.assertFalse(cleanup['quiescent'])
                self.assertIn('missing_sibling_receipt', cleanup['errors'])
            finally:
                agent.stdin.close()
                agent.stdout.close()
                agent.stderr.close()


class ProcessTests(unittest.TestCase):
    def tree(self,crash=False):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            child='import signal,time,pathlib; signal.signal(signal.SIGTERM,signal.SIG_IGN); pathlib.Path("started").touch(); time.sleep(10); pathlib.Path("late").touch()'
            parent='import subprocess,sys,time; subprocess.Popen([sys.executable,"-c",'+repr(child)+'],start_new_session=True); time.sleep(30)'
            p=subprocess.Popen([sys.executable,'-c',parent],cwd=folder,start_new_session=True)
            guard=TreeGuard(p)
            sibling=subprocess.Popen([sys.executable,'-c','import time;time.sleep(30)'],start_new_session=True)
            try:
                end=time.monotonic()+20
                while not (folder/'started').exists() and time.monotonic()<end:time.sleep(.02)
                self.assertTrue((folder/'started').exists());guard.scan()
                self.assertGreaterEqual(len(guard.identities()),2)
                if crash:p.kill();p.wait()
                result=guard.stop()
                self.assertTrue(result['quiescent'],result)
                self.assertIsNone(sibling.poll())
                time.sleep(11)
                self.assertFalse((folder/'late').exists())
            finally:guard.stop();sibling.terminate();sibling.wait()
    def test_detached_child_ignores_term(self):self.tree()
    def test_crashed_parent_keeps_tracked_child(self):self.tree(True)
    def test_unmatched_response_is_not_lost(self):
        p=JsonProcess([sys.executable,'-u','-c','import json,time;print(json.dumps({"id":2}));print(json.dumps({"id":1}));time.sleep(10)'],'.',os.environ.copy())
        try:
            self.assertEqual(p.wait(lambda m:m.get('id')==1)['id'],1)
            self.assertEqual(p.wait(lambda m:m.get('id')==2)['id'],2)
        finally:self.assertTrue(p.close()['quiescent'])
    def test_malformed_event_fails(self):
        p=JsonProcess([sys.executable,'-u','-c','print("not json")'],'.',os.environ.copy())
        try:
            with self.assertRaisesRegex(ValueError,'malformed_json'):p.wait(lambda m:False)
        finally:p.close()
    def test_no_response_has_deadline(self):
        p=JsonProcess([sys.executable,'-c','import time;time.sleep(10)'],'.',os.environ.copy())
        try:
            with self.assertRaises(TimeoutError):p.wait(lambda m:False,.1)
        finally:self.assertTrue(p.close()['quiescent'])
    def test_invalid_envelope_fails(self):
        p=JsonProcess([sys.executable,'-u','-c','print("[]")'],'.',os.environ.copy())
        try:
            with self.assertRaisesRegex(ValueError,'invalid_envelope'):p.wait(lambda m:False)
        finally:p.close()
    def test_acp_permission_denied_with_native_outcome(self):
        request={'jsonrpc':'2.0','id':99,'method':'session/request_permission','params':{'options':[{'optionId':'deny','kind':'reject_once'}]}}
        code='import json,sys; print('+repr(json.dumps(request))+',flush=True); r=json.loads(sys.stdin.readline()); print(json.dumps({"observed":r}),flush=True)'
        p=Rpc([sys.executable,'-u','-c',code],'.',os.environ.copy())
        try:
            result=p.wait(lambda m:'observed' in m)['observed']
            self.assertEqual(result['result']['outcome'],{'outcome':'selected','optionId':'deny'})
        finally:p.close()

if __name__=='__main__':unittest.main()
