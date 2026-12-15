"""Task 25.7: measure the real Git plumbing on disposable files, including a collision."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "packages/harness"))
from supervisor import TreeGuard, seatbelt_command, seatbelt_route
from sandbox import developer_sandbox_profile


def probe():
    seatbelt_route("lab-readtree")
    start = time.monotonic()
    folder = ROOT / "work/p0"
    folder.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="readtree-", dir=folder))
    repo = root / "repo"
    repo.mkdir()
    env = dict(HOME=str(root), TMPDIR=str(root), PATH=os.environ["PATH"], GIT_CONFIG_NOSYSTEM="1",
               GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="file", LC_ALL="C")

    def run(*args, index=False):
        limit = 20 - (time.monotonic() - start)
        if limit <= 0:
            raise TimeoutError("read-tree probe deadline")
        p = subprocess.Popen(args, env={**env, **({"GIT_INDEX_FILE": str(root / "index")} if index else {})},
                             cwd=repo, start_new_session=True, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        guard = TreeGuard(p)
        try:
            output, _ = p.communicate(timeout=limit)
            if p.returncode:
                raise RuntimeError("probe failed at " + args[0] + " " + args[1])
            return output.strip()
        finally:
            if not guard.stop()["quiescent"]:
                raise RuntimeError("probe cleanup unconfirmed")

    run("git", "init", "-q", "-b", "main")
    (repo / ".gitignore").write_text("cache/\n")
    (repo / "cache").mkdir()
    ignored = repo / "cache/value"
    ignored.write_text("private fixture\n")
    tracked = repo / "code"
    tracked.write_text("target\n")
    run("git", "add", "-A")
    target = run("git", "write-tree")
    tracked.write_text("changed\n")
    (repo / "extra").write_text("temporary\n")
    run("git", "add", "-A")
    before = run("git", "write-tree")
    run("git", "read-tree", before, index=True)
    run("git", "read-tree", "-u", "--reset", target, index=True)
    restored = tracked.read_text() == "target\n" and not (repo / "extra").exists()
    index_unchanged = run("git", "write-tree") == before
    preserved = ignored.read_text() == "private fixture\n"
    run("git", "read-tree", "-u", "--reset", before, index=True)
    reversible = tracked.read_text() == "changed\n" and (repo / "extra").exists()
    # The checkpoint used to track this path. The user now has ignored content at that path.
    ignored.write_text("tracked in older checkpoint\n")
    run("git", "add", "-f", "cache/value", index=True)
    collision = run("git", "write-tree", index=True)
    run("git", "read-tree", before, index=True)
    ignored.write_text("private fixture\n")
    run("git", "read-tree", "-u", "--reset", collision, index=True)
    # Exercise the actual writer profile on a linked checkout. The same Git operation must
    # succeed for the controller but fail inside the developer's scope.
    identity = ("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid")
    base = run("git", *identity, "commit-tree", before, "-m", "test: prepare a checked-out branch")
    candidate = run("git", *identity, "commit-tree", target, "-p", base, "-m", "test: prepare a candidate")
    ref = "refs/heads/main"
    run("git", "update-ref", ref, base)
    wt = root / "developer"
    run("git", "worktree", "add", "--detach", str(wt), base)
    profile = developer_sandbox_profile(wt, ["code"], [])
    run(*seatbelt_command(profile, ["/bin/sh", "-ec",
        'cd "$1"; echo allowed > code; if git update-ref "$2" "$3" "$4"; then exit 1; fi',
        "fixture", str(wt), ref, candidate, base]))
    denied = run("git", "rev-parse", ref) == base and (wt / "code").read_text() == "allowed\n"
    run("git", "update-ref", ref, candidate, base)
    control = run("git", "rev-parse", ref) == candidate
    # Keep the raw counterexample separate from the product guard under test.
    build = ROOT / (sys.argv[1] if len(sys.argv) > 1 else "apps/server/build")
    guarded = run("node", "--test", "--test-reporter=tap", str(build / "tests/unit/prop-100.test.js"))
    passed = "# pass 1" in guarded and "# fail 0" in guarded
    results = dict(task="25.7", timestamp=datetime.now(timezone.utc).isoformat(),
                   macOS=run("sw_vers", "-productVersion"), git=run("git", "--version"),
                   restored=restored, realIndexUnchanged=index_unchanged, reversible=reversible,
                   unrelatedIgnoredPreserved=preserved, collidingIgnoredPreserved=ignored.read_text()=="private fixture\n",
                   guardedRollbackPreserved=passed, developerTargetWriteDenied=denied,
                   controllerCAS=control, deadlineSeconds=20, quiescent=True)
    (root / "acceptance.json").write_text(json.dumps(results, indent=2)+"\n")
    print(root.relative_to(ROOT), json.dumps(results))
    return all([restored, index_unchanged, reversible, preserved, passed, denied, control])


if __name__ == "__main__":
    sys.exit(0 if probe() else 1)
