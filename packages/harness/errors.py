"""Conservative normalized failures. Unknown errors never become success."""
import json
import re

def classify(payload=None,exception=None,*,cancel_requested=False,quiescent=False):
    if cancel_requested:
        return 'cancelled' if quiescent else 'stop_unconfirmed'
    if isinstance(exception, RuntimeError) and exception.args == ('authentication required for role HOME',):
        return 'authentication'
    if isinstance(exception,TimeoutError):return 'timeout'
    if isinstance(exception,EOFError):return 'process_exited'
    if isinstance(exception,ValueError):return 'protocol_error'
    if isinstance(payload,dict):
        if payload.get('type')=='result' and payload.get('is_error') is False:return 'completed'
        turn=payload.get('params',{}).get('turn',{})
        if turn.get('status')=='completed' and not turn.get('error'):return 'completed'
        if isinstance(payload.get('result'),dict) and payload['result'].get('stopReason')=='end_turn':return 'completed'
    def without_ids(value):
        if isinstance(value,dict):return {k:without_ids(v) for k,v in value.items() if k not in ('id','uuid','session_id','request_id','threadId','turnId','modelUsage','usage')}
        if isinstance(value,list):return [without_ids(v) for v in value]
        return value
    text=json.dumps(without_ids(payload),ensure_ascii=False).lower()
    def http(code):return bool(re.search(r'(?<![a-z0-9])'+str(code)+r'(?![a-z0-9])',text))
    if http(402) or any(s in text for s in ('insufficient_quota','quota_exceeded','credit balance')):return 'quota_exceeded'
    if http(401) or http(403) or any(s in text for s in ('not logged in','authentication_error','missing_credential','invalid_api_key')):return 'authentication'
    if any(s in text for s in ('invalid_model','model_not_found','unknown model','unsupported model','invalid model')) or ('model' in text and any(s in text for s in ('does not exist','not found','not supported','not available','no access to model'))):return 'invalid_model'
    if http(429) or any(s in text for s in ('rate_limit','rate limit')):return 'rate_limited'
    if any(http(code) for code in (500,502,503)) or 'overloaded_error' in text:return 'provider_unavailable'
    if any(s in text for s in ('econnrefused','econnreset','fetch failed','connection refused','transport error','network error','connection error','connection terminated')):return 'network'
    if any(s in text for s in ('-32600','-32601','-32602','malformed_json')):return 'protocol_error'
    if isinstance(payload,dict):
        if payload.get('is_error') or payload.get('error') or payload.get('exit_code',0)!=0:return 'execution_failed'
        if payload.get('type')=='result' and payload.get('is_error') is False:return 'completed'
        turn=payload.get('params',{}).get('turn',{})
        if turn.get('error') or turn.get('status')=='failed':return 'execution_failed'
        if turn.get('status')=='completed':return 'completed'
        if isinstance(payload.get('result'),dict) and payload['result'].get('stopReason')=='end_turn':return 'completed'
    return 'unknown'
