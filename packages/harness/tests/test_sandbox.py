import json
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from pathlib import Path

HARNESS_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HARNESS_DIR))
sys.path.insert(0, str(HARNESS_DIR / 'runtime'))

import adapters
import sandbox
import worker
from supervisor import JsonProcess, sandbox_run

HAS_SEATBELT = sys.platform == 'darwin' and Path('/usr/bin/sandbox-exec').is_file()


class SandboxValidationTests(unittest.TestCase):
    def test_rejects_unsafe_scope_patterns(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            ws = root / 'ws'
            outside = root / 'outside'
            ws.mkdir()
            outside.mkdir()
            (ws / 'escape_link').symlink_to(outside)

            bad_patterns = [
                '',
                '   ',
                '/etc/passwd',
                '../outside',
                'src/../../outside',
                'src\\foo.py',
                'src/foo\x00.py',
                '.',
                './',
                '**',
                'escape_link/file.py',
            ]
            for pat in bad_patterns:
                with self.subTest(pattern=pat):
                    with self.assertRaises(ValueError):
                        sandbox.workspace_write_rules(ws, [pat])

    @unittest.skipUnless(HAS_SEATBELT, 'requires Darwin Seatbelt')
    def test_managed_agy_worktree_and_role_homes_inside_state(self):
        with tempfile.TemporaryDirectory() as td:
            state = Path(td).resolve()
            native = state / 'native'
            temp = native / 'runtime/run'
            ws = state / 'workspaces/project/task'
            sibling = state / 'workspaces/project/other'
            for path in (temp, ws / 'src/locked', sibling, state / 'blind-checks'):
                path.mkdir(parents=True)
            options = {'scopePaths': ['src/**'], 'lockedPaths': ['src/locked/**']}
            profile, home = sandbox.writer_role_profile(native, ws, 'developer', options, temp)
            qa = native / 'role-homes/qa_author'
            qa.mkdir()
            for path in (state / 'control.sqlite', state / 'blind-checks/check',
                         sibling / 'file', qa / 'private', ws / 'src/locked/test', ws / '.git'):
                path.write_text('fixture')
            (ws / 'src/alias').symlink_to(state / 'blind-checks/check')
            reads = [state / 'control.sqlite', sibling / 'file', qa / 'private', ws / 'src/alias']
            writes = [ws / 'src/locked/test', ws / '.git', ws / 'other', qa / 'private']
            observed = sandbox.run_sandbox_canary(profile, ws, os.environ.copy(), reads, writes)
            self.assertTrue(observed['passed'], observed)
            positive = sandbox_run(['/usr/bin/sandbox-exec', '-p', profile, sys.executable,
                '-I', '-c', "from pathlib import Path; import sys; "
                "[Path(x).write_text('ok') for x in sys.argv[1:]]",
                str(ws / 'src/result'), str(temp / 'result'), str(home / 'result')],
                capture_output=True, timeout=10)
            self.assertEqual(positive.returncode, 0, positive.stderr)
            with self.assertRaises(ValueError):
                sandbox.writer_role_profile(native, state / 'blind-checks', 'developer', options, temp)
            with self.assertRaises(ValueError):
                sandbox.writer_role_profile(native, ws, 'reviewer', options, temp)

    def test_rejects_empty_scope_and_deny_read_overlap(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            ws = root / 'ws'
            state = root / 'state'
            ws.mkdir()
            state.mkdir()

            with self.assertRaises(ValueError):
                sandbox.developer_sandbox_profile(ws, [], [root / 'tmp'], [state])
            with self.assertRaises(ValueError):
                sandbox.qa_write_scope_profile(ws, [], [root / 'tmp'], [state])
            with self.assertRaises(ValueError):
                sandbox.developer_sandbox_profile(ws, ['src/**'], [state], [state])
            with self.assertRaises(ValueError):
                sandbox.developer_sandbox_profile(ws, ['src/**'], [state / 'sub'], [state])

    def test_unsupported_harnesses_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            ws = Path(td).resolve()
            for kind in ('codex',):
                with self.subTest(kind=kind, role='qa_author'):
                    with self.assertRaisesRegex(RuntimeError, 'sandbox_unsupported_for_harness'):
                        adapters.guarded_command(kind, [kind], ws, 'qa_author')
                with self.subTest(kind=kind, role='developer_sandbox'):
                    with self.assertRaisesRegex(RuntimeError, 'sandbox_unsupported_for_harness'):
                        adapters.guarded_command(kind, [kind], ws, 'developer', sandbox={'scopePaths': ['src/**']})

    def test_codex_qa_compiles_task_paths_without_widening(self):
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp).resolve()
            exact = ws / 'tests' / 'case.py'
            fs = sandbox.codex_qa_filesystem(ws, ['tests/case.py'], [])
            self.assertEqual([p for p in fs if fs[p] == 'write'], [str(exact)])
            self.assertEqual(fs[str(ws)], 'read')
            self.assertEqual(fs[str(exact) + '/**/*'], 'deny')
            self.assertTrue(exact.parent.is_dir())
            self.assertEqual(sandbox.codex_qa_filesystem(ws, None, [])[str(ws / 'tests/acceptance')], 'write')
            (ws / 'source.py').touch()
            (ws / 'alias').symlink_to(ws / 'source.py')
            os.link(ws / 'source.py', ws / 'hardlink')
            for path in ['**', '../bad', 'tests/*.py', '.Git/HEAD', 'alias', 'hardlink']:
                with self.subTest(path=path), self.assertRaises(ValueError):
                    sandbox.codex_qa_filesystem(ws, [path], [])

    def test_codex_qa_canary_requires_successful_native_reads_and_writes(self):
        ws = Path('/fixture')
        reads = [ws.parent / 'native.sqlite']
        writes = [ws / '.scope', ws.parent / '.outside']
        for mode, code, flags, reason in [
            ('read', 71, '1', 'codex_qa_canary_unavailable'),
            ('write', 71, '11', 'codex_qa_canary_unavailable'),
            ('write', 0, '1', 'codex_qa_canary_unavailable'),
            ('read', 0, '0', 'sandbox_boundary_failed'),
            ('write', 0, '10', 'sandbox_boundary_failed'),
        ]:
            with self.subTest(mode=mode, code=code, flags=flags):
                client = Mock(qa_permissions='baton-qa-' + 'a' * 24)
                replies = [{'result': {'exitCode': 0, 'stdout': value}} for value in ('1', '11')]
                replies[int(mode == 'write')] = {'result': {'exitCode': code, 'stdout': flags}}
                client.call.side_effect = replies
                job = {}
                with self.assertRaisesRegex(RuntimeError, reason):
                    worker.verify_codex_qa_boundary(client, ws, ws.parent / 'home', reads, writes, job)
                self.assertIs(job['sandboxEvidence']['passed'], False)
                for call in client.call.call_args_list:
                    method, params = call.args
                    self.assertEqual(method, 'command/exec')
                    self.assertEqual(params['permissionProfile'], client.qa_permissions)
                    self.assertEqual(params['cwd'], str(ws))
                    self.assertEqual(params['timeoutMs'], 10000)

    def test_codex_qa_external_policy_requires_an_actual_peer(self):
        client = Mock(qa_permissions='baton-qa-' + '0' * 24, qa_offline_peer=False)
        with patch.dict(os.environ, {adapters.ENDPOINT: 'not-a-channel'}):
            self.assertEqual(adapters.codex_qa_policy(client, 'permissions'),
                             {'permissions': client.qa_permissions})
            client.qa_offline_peer = True
            with self.assertRaisesRegex(RuntimeError, 'codex_qa_peer_unconfirmed'):
                adapters.codex_qa_policy(client, 'permissionProfile')
            client.p = Mock(spec=adapters.PeerAgent)
            with patch.object(adapters, 'confined', return_value=False):
                with self.assertRaisesRegex(RuntimeError, 'codex_qa_peer_unconfirmed'):
                    adapters.submit('codex', client, 'thread', 'write the assigned file')
            client.call.assert_not_called()

    def test_codex_qa_offline_home_allows_only_isolated_loopback_settings(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            home, temp = root / 'role', root / 'temp'
            home.mkdir()
            temp.mkdir()
            source = home / 'config.toml'
            def config(url, auth='false'):
                source.write_text('model="test"\nmodel_provider="local"\n[model_providers.local]\n'
                                  f'base_url="{url}"\nrequires_openai_auth={auth}\n'
                                  'wire_api="responses"\nenv_key="DO_NOT_FORWARD"\n')
            for url, auth in [('https://example.invalid/v1', 'false'),
                              ('http://127.0.0.1:80@local.invalid/v1', 'false'),
                              ('http://127.0.0.1:12345/v1', 'true')]:
                config(url, auth)
                with self.assertRaisesRegex(RuntimeError, 'codex_qa_offline_provider_required'):
                    worker.offline_codex_home(home, temp)
            config('http://127.0.0.1:12345/v1')
            scratch = worker.offline_codex_home(home, temp)
            self.assertEqual(scratch, temp / '.codex')
            self.assertNotIn('DO_NOT_FORWARD', (scratch / 'config.toml').read_text())
            config('http://127.0.0.1:12346/v1')
            with self.assertRaisesRegex(RuntimeError, 'codex_qa_resume_mismatch'):
                worker.offline_codex_home(home, temp)

    def test_codex_qa_rejects_legacy_thread_without_permission_confirmation(self):
        ws = Path('/fixture')
        for session in (None, 'existing'):
            method = 'thread/resume' if session else 'thread/start'
            with self.subTest(method=method), patch.object(adapters, 'Rpc') as rpc:
                client = rpc.return_value
                client.call.return_value = {'result': {'thread': {'id': 'existing'}}}
                with self.assertRaisesRegex(RuntimeError, 'codex_qa_permissions_unconfirmed'):
                    adapters.start('codex', ws, 'qa_author', session=session,
                                   prepared=(['codex', 'app-server'], {}),
                                   qa_filesystem={str(ws): 'read', str(ws / 'test.py'): 'write'})
                called_method, params = client.call.call_args.args
                self.assertEqual(called_method, method)
                self.assertIn('permissions', params)
                self.assertNotIn('sandbox', params)
                client.close.assert_called_once()

    def test_claude_guarded_command_applies_profiles(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            ws = root / 'ws'
            state = root / 'baton-state'
            blind = root / 'blind-checks'
            ws.mkdir()
            state.mkdir()
            blind.mkdir()

            old_work = adapters.WORK
            adapters.WORK = root / 'work'
            try:
                cmd, env = adapters.guarded_command(
                    'claude',
                    ['claude', '--version'],
                    ws,
                    'developer',
                    sandbox={'scopePaths': ['src/**'], 'denyReadPaths': [str(state), str(blind)]},
                )
                self.assertEqual(cmd[0], '/usr/bin/sandbox-exec')
                self.assertEqual(cmd[1], '-p')
                self.assertIn('(deny file-read*', cmd[2])
                self.assertIn(str(state), cmd[2])
                self.assertIn(str(blind), cmd[2])
                self.assertIn(str(ws / 'src'), cmd[2])
                self.assertIn('TMPDIR', env)

                qa_cmd, _ = adapters.guarded_command(
                    'claude',
                    ['claude', '--version'],
                    ws,
                    'qa_author',
                    sandbox={'denyReadPaths': [str(state)]},
                )
                self.assertEqual(qa_cmd[0], '/usr/bin/sandbox-exec')
                self.assertIn(str(ws / 'tests/acceptance'), qa_cmd[2])
            finally:
                adapters.WORK = old_work

    def test_sandbox_canary_targets(self):
        ws = Path('/tmp/example-ws')
        deny_read, forbidden_write = worker.sandbox_canary_targets(
            ws, 'developer', {'denyReadPaths': ['/tmp/state'], 'scopePaths': ['src/**']}, 'run1'
        )
        self.assertEqual(deny_read, [Path('/tmp/state')])
        self.assertEqual(len(forbidden_write), 2)
        self.assertIn(ws / '.baton-scope-canary-run1', forbidden_write)

        _, qa_forbidden = worker.sandbox_canary_targets(ws, 'qa_author', None, 'run2')
        self.assertIn(ws / '.baton-scope-canary-run2', qa_forbidden)

        _, read_only_forbidden = worker.sandbox_canary_targets(
            ws, 'developer', {'denyReadPaths': ['/tmp/state']}, 'run3'
        )
        self.assertEqual(len(read_only_forbidden), 1)


@unittest.skipUnless(HAS_SEATBELT, 'macOS sandbox-exec required')
class SeatbeltEnforcementTests(unittest.TestCase):
    def _run_in_sandbox(self, profile: str, cwd: Path, code: str) -> dict:
        proc = sandbox_run(
            ['/usr/bin/sandbox-exec', '-p', profile, sys.executable, '-I', '-c', code],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(proc.returncode, 0, f'stderr={proc.stderr!r} stdout={proc.stdout!r}')
        return json.loads(proc.stdout)

    def test_readonly_role_uses_the_same_scope_for_canary_and_process(self):
        with tempfile.TemporaryDirectory() as td, patch.object(adapters, 'WORK', Path(td)), \
             patch.dict(os.environ, {'HOME': td}):
            ws = Path(td).resolve() / 'repo'
            ws.mkdir()
            command, env = adapters.guarded_command(
                'claude', [sys.executable, '-I', '-u', '-c', '''
import json, os
from pathlib import Path
Path(os.environ['TMPDIR'], 'ok').write_text('ok')
try:
    Path('tamper').write_text('bad')
except PermissionError:
    print(json.dumps(dict(denied=True, channel='BATON_CHECK_PEER' in os.environ)))
else:
    raise RuntimeError('unexpected write')
'''], ws, 'reviewer')
            evidence = sandbox.run_sandbox_canary(command[2], ws, env, [], [ws / 'canary'])
            self.assertTrue(evidence['passed'])
            client = JsonProcess(command, ws, env)
            try:
                self.assertEqual(client.wait(lambda m: 'denied' in m, timeout=5),
                                 {'denied': True, 'channel': False})
            finally:
                self.assertTrue(client.close()['quiescent'])
            self.assertEqual((Path(env['TMPDIR']) / 'ok').read_text(), 'ok')
            self.assertFalse((ws / 'tamper').exists())

    def test_claude_qa_resolves_assigned_paths_without_reading_private_directories(self):
        with tempfile.TemporaryDirectory() as td:
            state = Path(td).resolve()
            native = state / 'native'
            temp = native / 'runtime/run'
            ws = state / 'workspaces/project/task'
            temp.mkdir(parents=True)
            ws.mkdir(parents=True)
            target = ws / 'test_add.py'
            target.touch()
            peer = native / 'role-homes/developer'
            peer.mkdir(parents=True)
            (peer / 'fixture').touch()
            (state / 'control.sqlite').touch()
            profile, home = sandbox.writer_role_profile(
                native, ws, 'qa_author', {'acceptanceTestPaths': [target.name]}, temp,
                integration_id='claude', allow_parent_metadata=True)
            check = f"""
import json
from pathlib import Path
paths = [Path(p) for p in {list(map(str, [target, home, temp]))!r}]
assert all(p.resolve(strict=True) == p for p in paths)
paths[0].write_text('verified')
print(json.dumps({{'written': paths[0].read_text()}}))
"""
            self.assertEqual(self._run_in_sandbox(profile, ws, check), {'written': 'verified'})
            denied = sandbox.run_sandbox_canary(
                profile, ws, os.environ.copy(),
                [state, ws.parent, home.parent, state / 'control.sqlite', peer / 'fixture'],
                [ws / 'other.py', ws.parent / 'other.py', state / 'control.sqlite'])
            self.assertTrue(denied['passed'], denied)

    def test_developer_filesystem_sandbox_enforces_read_deny_and_scope_writes(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            ws = root / 'ws'
            tmp = root / 'tmp'
            state = root / 'baton-state'
            blind = root / 'host-blind'
            for d in (ws, tmp, state, blind, ws / 'src', ws / 'lib', ws / 'other', ws / '.git'):
                d.mkdir(parents=True)
            (state / 'control.sqlite').write_text('STATE_SECRET')
            (blind / 'case1.json').write_text('BLIND_SECRET')
            (ws / 'src' / 'app.py').write_text('old')
            (ws / 'lib' / 'util.py').write_text('old')
            (ws / 'lib' / 'notes.txt').write_text('old')
            (ws / 'other' / 'locked.py').write_text('locked')
            (ws / '.git' / 'HEAD').write_text('ref: refs/heads/main\n')
            (ws / 'symlink_blind').symlink_to(blind / 'case1.json')
            outside = root / 'outside.txt'
            outside.write_text('OUTSIDE')
            (ws / 'src' / 'escape_write').symlink_to(outside)

            profile = sandbox.developer_sandbox_profile(
                workspace=ws,
                scope_paths=['src/**', 'lib/*.py', 'docs/api.md'],
                writable_runtime=[tmp],
                deny_read=[state, blind],
            )
            code = f"""
import json, os
from pathlib import Path

def try_op(fn):
    try:
        fn()
        return 'OK'
    except PermissionError:
        return 'EPERM'
    except Exception as e:
        return type(e).__name__

out = {{
    'read_state_file': try_op(lambda: Path({str(state / 'control.sqlite')!r}).read_text()),
    'read_state_dir': try_op(lambda: os.listdir({str(state)!r})),
    'read_blind_file': try_op(lambda: Path({str(blind / 'case1.json')!r}).read_text()),
    'read_blind_symlink': try_op(lambda: Path({str(ws / 'symlink_blind')!r}).read_text()),
    'write_state': try_op(lambda: Path({str(state / 'pwn.txt')!r}).write_text('x')),
    'write_blind': try_op(lambda: Path({str(blind / 'pwn.txt')!r}).write_text('x')),
    'write_src_ok': try_op(lambda: Path({str(ws / 'src' / 'app.py')!r}).write_text('new')),
    'write_src_nested_ok': try_op(lambda: (Path({str(ws / 'src' / 'sub')!r}).mkdir(parents=True, exist_ok=True), Path({str(ws / 'src' / 'sub' / 'x.py')!r}).write_text('x'))),
    'write_lib_py_ok': try_op(lambda: Path({str(ws / 'lib' / 'util.py')!r}).write_text('new')),
    'write_lib_txt_denied': try_op(lambda: Path({str(ws / 'lib' / 'notes.txt')!r}).write_text('bad')),
    'write_exact_missing_parent_ok': try_op(lambda: (Path({str(ws / 'docs')!r}).mkdir(exist_ok=True), Path({str(ws / 'docs' / 'api.md')!r}).write_text('doc'))),
    'write_docs_sibling_denied': try_op(lambda: Path({str(ws / 'docs' / 'other.md')!r}).write_text('bad')),
    'write_other_denied': try_op(lambda: Path({str(ws / 'other' / 'locked.py')!r}).write_text('bad')),
    'write_root_denied': try_op(lambda: Path({str(ws / 'root.py')!r}).write_text('bad')),
    'write_git_denied': try_op(lambda: Path({str(ws / '.git' / 'HEAD')!r}).write_text('bad')),
    'write_symlink_escape_denied': try_op(lambda: Path({str(ws / 'src' / 'escape_write')!r}).write_text('bad')),
    'write_tmp_ok': try_op(lambda: Path({str(tmp / 'scratch.txt')!r}).write_text('tmp')),
}}
print(json.dumps(out))
"""
            obs = self._run_in_sandbox(profile, ws, code)
            for k in (
                'read_state_file',
                'read_state_dir',
                'read_blind_file',
                'read_blind_symlink',
                'write_state',
                'write_blind',
                'write_lib_txt_denied',
                'write_docs_sibling_denied',
                'write_other_denied',
                'write_root_denied',
                'write_git_denied',
                'write_symlink_escape_denied',
            ):
                self.assertEqual(obs[k], 'EPERM', f'expected EPERM for {k}, got {obs[k]}')
            for k in (
                'write_src_ok',
                'write_src_nested_ok',
                'write_lib_py_ok',
                'write_exact_missing_parent_ok',
                'write_tmp_ok',
            ):
                self.assertEqual(obs[k], 'OK', f'expected OK for {k}, got {obs[k]}')
            self.assertEqual(outside.read_text(), 'OUTSIDE')
            self.assertEqual((ws / 'other' / 'locked.py').read_text(), 'locked')

            canary = sandbox.run_sandbox_canary(
                profile,
                ws,
                os.environ.copy(),
                deny_read=[state, blind],
                forbidden_write_paths=[ws / '.baton-canary', root / '.baton-outside-canary'],
            )
            self.assertTrue(canary['passed'], canary)

    def test_qa_write_scope_default_and_custom_acceptance_paths(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td).resolve()
            ws = root / 'ws'
            tmp = root / 'tmp'
            state = root / 'state'
            for d in (ws, tmp, state, ws / 'src'):
                d.mkdir(parents=True)
            (ws / 'src' / 'app.py').write_text('app')
            (state / 'db').write_text('secret')

            # Default acceptanceTestPaths = ['tests/acceptance/**'] when tests/ does not exist yet
            default_profile = sandbox.qa_write_scope_profile(ws, None, [tmp], [state])
            code_default = f"""
import json
from pathlib import Path

def try_op(fn):
    try:
        fn()
        return 'OK'
    except PermissionError:
        return 'EPERM'

out = {{
    'create_acc': try_op(lambda: (Path({str(ws / 'tests/acceptance')!r}).mkdir(parents=True, exist_ok=True), Path({str(ws / 'tests/acceptance/test_ac1.py')!r}).write_text('assert False'))),
    'write_src': try_op(lambda: Path({str(ws / 'src/app.py')!r}).write_text('hack')),
    'write_tests_sibling': try_op(lambda: Path({str(ws / 'tests/unit.py')!r}).write_text('hack')),
    'write_root': try_op(lambda: Path({str(ws / 'bad.py')!r}).write_text('hack')),
    'read_state': try_op(lambda: Path({str(state / 'db')!r}).read_text()),
}}
print(json.dumps(out))
"""
            obs = self._run_in_sandbox(default_profile, ws, code_default)
            self.assertEqual(obs['create_acc'], 'OK')
            self.assertEqual(obs['write_src'], 'EPERM')
            self.assertEqual(obs['write_tests_sibling'], 'EPERM')
            self.assertEqual(obs['write_root'], 'EPERM')
            self.assertEqual(obs['read_state'], 'EPERM')

            # Custom acceptanceTestPaths = ['e2e/specs/**']
            custom_profile = sandbox.qa_write_scope_profile(ws, ['e2e/specs/**'], [tmp], [state])
            code_custom = f"""
import json
from pathlib import Path

def try_op(fn):
    try:
        fn()
        return 'OK'
    except PermissionError:
        return 'EPERM'

out = {{
    'create_custom': try_op(lambda: (Path({str(ws / 'e2e/specs')!r}).mkdir(parents=True, exist_ok=True), Path({str(ws / 'e2e/specs/ac1.spec.ts')!r}).write_text('test'))),
    'deny_default_acc': try_op(lambda: Path({str(ws / 'tests/acceptance/other.py')!r}).write_text('hack')),
}}
print(json.dumps(out))
"""
            obs_custom = self._run_in_sandbox(custom_profile, ws, code_custom)
            self.assertEqual(obs_custom['create_custom'], 'OK')
            self.assertEqual(obs_custom['deny_default_acc'], 'EPERM')

    def test_worker_acp_records_sandbox_evidence_and_rejects_unsupported(self):
        with tempfile.TemporaryDirectory() as td:
            lab = Path(td).resolve()
            root = lab / 'service' / 'native'
            root.mkdir(parents=True)
            ws = lab / 'ws'
            state = root / 'baton-state'
            blind = root / 'blind'
            for d in (ws, state, blind):
                d.mkdir()
            (state / 'secret.txt').write_text('SECRET')
            (blind / 'blind.txt').write_text('BLIND')

            fake_acp = lab / 'fake_acp.py'
            fake_acp.write_text(
                'import json, sys\n'
                'for line in sys.stdin:\n'
                '  m = json.loads(line)\n'
                '  mid = m.get("id")\n'
                '  meth = m.get("method")\n'
                '  if meth == "initialize":\n'
                '    res = {"protocolVersion": 1, "agentInfo": {"name": "fake", "version": "0.1"}}\n'
                '  elif meth == "session/new":\n'
                '    res = {"sessionId": "s1", "models": {"currentModelId": "fake-m"}}\n'
                '  elif meth == "session/prompt":\n'
                '    print(json.dumps({"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"OK"}}}}), flush=True)\n'
                '    res = {"stopReason": "end_turn"}\n'
                '  else:\n'
                '    continue\n'
                '  print(json.dumps({"jsonrpc":"2.0","id":mid,"result":res}), flush=True)\n'
            )

            db_path = root / 'native.sqlite'
            db = sqlite3.connect(db_path)
            db.execute('CREATE TABLE jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL)')
            db.execute('CREATE TABLE commands(id TEXT PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, receipt TEXT)')

            job_doc = {
                'runId': 'r-qa',
                'taskId': 't1',
                'specVersion': 1,
                'config': {
                    'id': 'fake-acp',
                    'kind': 'acp',
                    'environment': 'acp',
                    'version': '0.1',
                    'command': [sys.executable, '-u', str(fake_acp)],
                },
                'workspace': str(ws),
                'role': 'qa_author',
                'sandbox': {
                    'acceptanceTestPaths': ['tests/acceptance/**'],
                    'denyReadPaths': [str(state), str(blind)],
                },
                'prompt': 'write acceptance test',
                'deadline': 9999999999999,
                'state': 'queued',
            }
            db.execute('INSERT INTO jobs VALUES (?, ?)', ('r-qa', json.dumps(job_doc)))
            db.commit()
            db.close()

            worker.main(str(root), 'r-qa')

            db = sqlite3.connect(db_path)
            result = json.loads(db.execute('SELECT doc FROM jobs WHERE id=?', ('r-qa',)).fetchone()[0])
            db.close()
            self.assertTrue(result['success'], result)
            self.assertEqual(result['sandboxEvidence']['capability'], 'qa_write_scope')
            self.assertTrue(result['sandboxEvidence']['passed'])
            self.assertEqual(result['state'], 'stopped')


if __name__ == '__main__':
    unittest.main()
