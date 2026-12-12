"""Run 21.18 with an ephemeral signing identity and a file-only transport."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "packages/harness"))
from supervisor import TreeGuard


def main():
    start = time.monotonic()
    folder = ROOT / "work/p0"
    folder.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="sign-", dir=folder))
    print(root.relative_to(ROOT), flush=True)
    (root / "gnupg").mkdir(mode=0o700)
    ask = root / "ask"
    ask.write_text('#!/bin/sh\ntouch "$HOME/prompted"\nexit 1\n')
    ask.chmod(0o700)
    sock = root / "agent.sock"
    key = root / "temporary"
    env = dict(HOME=str(root), PATH=os.environ["PATH"], GIT_CONFIG_NOSYSTEM="1",
               GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="file", LC_ALL="C",
               GNUPGHOME=str(root / "gnupg"), SSH_AUTH_SOCK=str(sock),
               GIT_ASKPASS=str(ask), SSH_ASKPASS=str(ask))
    deadline = 180

    def run(*args, capture=False):
        remaining = deadline - (time.monotonic() - start)
        if remaining <= 0:
            raise TimeoutError("sign probe deadline")
        p = subprocess.Popen(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True, text=True)
        guard = TreeGuard(p)
        try:
            out, _ = p.communicate(timeout=remaining)
            if capture and p.returncode:
                # Report assertion locations and enum values only, never raw signer output.
                for line in out.splitlines():
                    if "at TestContext." in line or "AssertionError" in line:
                        print(line[:200])
            if p.returncode:
                raise RuntimeError(args[0] + " exited with " + str(p.returncode))
            return out.strip()
        finally:
            if not guard.stop()["quiescent"]:
                raise RuntimeError("probe cleanup unconfirmed")

    agent = None
    passed = False
    report = dict(task="21.18", timestamp=datetime.now(timezone.utc).isoformat(),
                  macOS=run("sw_vers", "-productVersion"), git=run("git", "--version"),
                  node=run("node", "--version"), deadlineSeconds=deadline,
                  gpg="未运行" if shutil.which("gpg") else "未运行，本机未安装 gpg")
    try:
        run("ssh-keygen", "-q", "-t", "ed25519", "-C", "fixture", "-N", "", "-f", str(key))
        key.with_suffix(".pub").rename(root / "signer.pub")
        p = subprocess.Popen(["ssh-agent", "-D", "-a", str(sock)], env=env, cwd=root,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
        agent = TreeGuard(p)
        while not sock.exists():
            if p.poll() is not None or time.monotonic() - start > 15:
                raise RuntimeError("private ssh-agent did not start")
            time.sleep(0.05)
        build = ROOT / (sys.argv[1] if len(sys.argv) > 1 else "apps/server/build")
        run("node", "--test", str(build / "tests/live/sign-push.js"), capture=True)
        passed = True
    finally:
        stopped = agent is None or agent.stop()["quiescent"]
        if stopped:
            sock.unlink(missing_ok=True)
        key.unlink(missing_ok=True)
        obs = root / "observations.json"
        if obs.exists():
            report.update(json.loads(obs.read_text()))
        report.update(quiescent=stopped, passed=passed and stopped,
                      prompted=(root / "prompted").exists())
        (root / "acceptance.json").write_text(json.dumps(report, indent=2, ensure_ascii=False)+"\n")
        print(json.dumps(report, ensure_ascii=False))
        if not stopped:
            raise RuntimeError("ssh-agent cleanup unconfirmed")


if __name__ == "__main__":
    main()
