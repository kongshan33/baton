import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runtime'))
import worker


class NativeReviewOutputTest(unittest.TestCase):
    def test_claude_structured_result_only(self):
        schema = {'type': 'object'}
        args = worker.adapter.command('claude', 'reviewer', review_schema=schema)
        self.assertEqual(json.loads(args[args.index('--json-schema') + 1]), schema)
        self.assertEqual(args[args.index('--tools') + 1], 'Read')
        self.assertIn('StructuredOutput', args[args.index('--allowedTools') + 1].split(','))
        self.assertNotIn('--json-schema', worker.adapter.command('claude', 'developer'))
        self.assertNotIn('--json-schema', worker.adapter.command('claude', 'reviewer'))
        result = {'structured_output': {'verdict': 'pass'}, 'result': '{"wrong":true}'}
        self.assertEqual(json.loads(worker.native_review_answer('claude', result, [], None)), {'verdict': 'pass'})
        del result['structured_output']
        self.assertEqual(worker.native_review_answer('claude', result, [], None), '')

    def test_codex_turn_schema_and_completed_final_reply(self):
        schema = {'type': 'object'}
        rpc = Mock(qa_permissions=None)
        rpc.call.return_value = {'result': {'turn': {'id': 'current'}}}
        for prompt in ('review', 'correct'):
            worker.adapter.submit('codex', rpc, 'thread', prompt, review_schema=schema)
            method, params = rpc.call.call_args.args
            self.assertEqual(method, 'turn/start')
            self.assertEqual(params['outputSchema'], schema)
        worker.adapter.submit('codex', rpc, 'thread', 'prompt only')
        self.assertNotIn('outputSchema', rpc.call.call_args.args[1])

        def reply(turn, phase, text):
            return {'method': 'item/completed', 'params': {'turnId': turn, 'item': {
                'type': 'agentMessage', 'phase': phase, 'text': text}}}

        events = [reply('old', 'final_answer', '{"old":1}'), reply('current', 'commentary', '{"wrong":1}')]
        self.assertEqual(worker.native_review_answer('codex', {}, events, 'current'), '')
        events.append(reply('current', 'final_answer', '{"verdict":"changes_requested"}'))
        self.assertEqual(json.loads(worker.native_review_answer('codex', {}, events, 'current')), {'verdict': 'changes_requested'})
