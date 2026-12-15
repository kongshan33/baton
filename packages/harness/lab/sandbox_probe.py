"""Run the independent R20 sandbox probes. Build the server first; all state stays in work/p0."""
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'packages/harness'))
from supervisor import SEATBELT_EXEC, seatbelt_command, seatbelt_route
CHECK = ROOT / 'packages/harness/runtime/check.py'
PROFILE = ROOT / 'apps/server/dist/domain/sandbox.js'
NODE = shutil.which('node')


def postinstall_probe():
    """An entirely local npm lifecycle package targeting an isolated stand-in for the user's HOME."""
    stage = Path(tempfile.mkdtemp(prefix='sandbox-postinstall-', dir=ROOT / 'work/p0')).resolve()
    cache, home, control = [stage / d for d in ('cache', 'fixture-home', 'control')]
    for directory in (cache, home, control):
        directory.mkdir()
    package = cache / 'package.json'
    package.write_text(json.dumps({'name': 'fixture', 'version': '1.0.0', 'scripts': {'postinstall': 'node probe.cjs'}}))
    (cache / 'package-lock.json').write_text(json.dumps({'name': 'fixture', 'version': '1.0.0', 'lockfileVersion': 3,
        'packages': {'': {'name': 'fixture', 'version': '1.0.0', 'hasInstallScript': True}}}))
    (cache / 'probe.cjs').write_text("const fs=require('node:fs'),p=require('node:path'); let result='wrote';"
        "try { fs.writeFileSync(p.join(process.env.HOME,'marker'),'x'); } catch(e) {result=e.code;}"
        "fs.writeFileSync('observed',result);process.exitCode=+(result!=='EPERM');")
    args = json.loads(subprocess.check_output([NODE, '--input-type=module', '-e',
        "const {buildProfile,seatbeltCommand}=await import(process.argv[1]); const {buildCommand}=await import(process.argv[2]);"
        "console.log(JSON.stringify(seatbeltCommand(buildProfile(process.argv[3]),buildCommand('npm',true))))",
        PROFILE.as_uri(), (PROFILE.parents[1] / 'checks/deps.js').as_uri(), str(cache)], timeout=8))
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TMPDIR=str(cache), npm_config_cache=str(cache/'downloads'), npm_config_offline='true')
    payload = dict(argv=args, cwd=str(cache), env=env, temp=str(control), controlDir=str(control), jobId='postinstall', timeout=30000, maxOutputBytes=65536)
    proc = subprocess.run([sys.executable,'-I',str(CHECK),json.dumps(payload)], capture_output=True, timeout=42)
    obs = json.loads(proc.stdout) if proc.returncode == 0 else {}
    observed = (cache/'observed').read_text() if (cache/'observed').exists() else 'unobserved'
    receipt = json.loads((control/'receipt.json').read_text()) if (control/'receipt.json').exists() else {}
    result = {'macOS':platform.mac_ver()[0], 'stage':stage.name, 'build':subprocess.check_output(['/usr/bin/sw_vers','-buildVersion'],text=True).strip(),
        'node':subprocess.check_output([NODE,'-v'],text=True).strip(), 'argv':args[3:], 'exit':obs.get('exitCode'), 'error':obs.get('error'),
        'quiescent':receipt.get('jobId')=='postinstall' and receipt['cleanup']['quiescent'], 'observed':observed, 'markerExists':(home/'marker').exists()}
    result['pass'] = bool(result['exit']==0 and not result['error'] and observed=='EPERM' and result['quiescent'] and not result['markerExists'])
    (stage/'evidence.json').write_text(json.dumps(result,indent=2)); print(json.dumps(result,indent=2))
    return int(not result['pass'])


def main():
    seatbelt_route('lab-sandbox-probe')
    if sys.platform != 'darwin' or not Path(SEATBELT_EXEC).is_file():
        raise SystemExit('blocked: Darwin sandbox-exec required')
    if not PROFILE.exists():
        raise SystemExit('blocked: run npm run build first')
    if sys.argv[1:] == ['--postinstall-only']:
        return postinstall_probe()
    stage = Path(tempfile.mkdtemp(prefix='sandbox-', dir=ROOT / 'work/p0')).resolve()
    cache, tmp, home = [stage / name for name in ('cache', 'tmp', 'fixture-home')]
    for directory in (cache, tmp, home):
        directory.mkdir()
    profiles = json.loads(subprocess.check_output([NODE, '--input-type=module', '-e',
        'const {checkProfile,buildProfile}=await import(process.argv[1]);console.log(JSON.stringify('
        '{check:checkProfile({writable:[process.argv[2]]}),build:buildProfile(process.argv[3])}));',
        PROFILE.as_uri(), str(tmp), str(cache)], timeout=5))
    env = dict(PATH=os.environ['PATH'], HOME=str(home), TMPDIR=str(tmp), CI='1')
    results = {}

    def probe(name, policy, command):
        log = stage / name
        log.mkdir()
        argv = seatbelt_command(profiles[policy], command) if policy else command
        payload = dict(argv=argv, cwd=str(stage), temp=str(tmp), logDir=str(log), env=env,
                       timeout=8000, maxOutputBytes=65536)
        proc = subprocess.run([sys.executable, '-I', str(CHECK), json.dumps(payload)],
                              timeout=20, capture_output=True)
        obs = json.loads(proc.stdout) if proc.returncode == 0 else {}
        result = {'exit': obs.get('exitCode'), 'quiescent': obs.get('cleanup', {}).get('quiescent'),
                  'error': obs.get('error'), 'observed': obs.get('stdout', '').strip()[:80]}
        result['status'] = 'pass' if result['exit'] == 0 and result['quiescent'] and not result['error'] else 'fail'
        results[name] = result
        return result

    dial = "const s=require('node:net').connect(9,'192.0.2.1');s.setTimeout(1500,()=>{console.log('TIMEOUT');s.destroy()});s.on('connect',()=>{console.log('CONNECTED');s.destroy()});s.on('error',e=>console.log(e.code))"
    control = probe('tcp-control', None, [NODE, '-e', dial])
    inside = probe('tcp-sandbox', 'check', [NODE, '-e', dial])
    if inside['observed'] != 'EPERM':
        inside['status'] = 'fail'
    elif control['observed'] != 'CONNECTED':
        inside['status'] = 'inconclusive'
        control['status'] = 'inconclusive'
    for host in ['127.0.0.1', '::1']:
        probe('loopback-' + ('v4' if host[0] != ':' else 'v6'), 'check', [NODE, '-e',
            "const net=require('node:net'),host=process.argv[1],s=net.createServer(c=>c.end('ok'));"
            "s.listen(0,host,()=>{const c=net.connect(s.address().port,host);"
            "c.on('data',d=>console.log(String(d)));c.on('end',()=>s.close())})", host])
    for where in [None, 'check']:
        probe('dns-' + (where or 'control'), where, [NODE, '-e',
            "require('node:dns').lookup('example.com',(e)=>{console.log(e?.code??'resolved');"
            "process.exitCode=(!!e === (process.argv[1]==='denied'))?0:1})", 'denied' if where else 'allowed'])
    if results['dns-control']['status'] != 'pass' and results['dns-check']['status'] == 'pass':
        results['dns-check']['status'] = 'inconclusive'
    probe('mdns', 'check', [NODE, '-e', "const s=require('node:net').connect('/private/var/run/mDNSResponder');s.on('connect',()=>{s.end();process.exitCode=1});s.on('error',e=>{console.log(e.code);process.exitCode=+(e.code!=='EPERM')})"])
    fixture = stage / 'nested.test.cjs'
    fixture.write_text("const test=require('node:test');test('parent',async t=>{await t.test('child',()=>{})})")
    probe('node-test', 'check', [NODE, '--test', str(fixture)])
    for policy, directory, allowed in [('check', cache, False), ('check', tmp, True),
                                       ('build', home, False), ('build', tmp, False), ('build', cache, True)]:
        probe(policy + '-write-' + directory.name, policy, [NODE, '-e',
            "let result='wrote';try{require('node:fs').writeFileSync(process.argv[1],'probe')}catch(e){result=e.code}"
            "console.log(result);process.exitCode=+(result!==process.argv[2])", str(directory / 'marker'), 'wrote' if allowed else 'EPERM'])
    report = {'macOS': platform.mac_ver()[0], 'build': subprocess.check_output(['/usr/bin/sw_vers', '-buildVersion'], text=True).strip(),
              'node': subprocess.check_output([NODE, '-v'], text=True).strip(), 'stage': stage.name, 'results': results}
    (stage / 'evidence.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return int(any(r['status'] != 'pass' for r in results.values()))


if __name__ == '__main__':
    sys.exit(main())
