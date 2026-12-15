"""Perform one bounded, write-confined ACP handshake. stdout contains only its result."""
import json
import os
from pathlib import Path
import shutil
import signal
import sys
import time
import psutil

from worker import BoundedRpc
from sandbox import write_deny_profile
from supervisor import PeerStopUnconfirmed, TreeGuard, SeatbeltConflict, seatbelt_command


stopping = False


def interrupted(*_):
    global stopping
    stopping = True


def connect(request):
    cwd = Path.cwd()
    command = request["command"]
    binary = shutil.which(command[0])
    if not binary:
        return {"error": "command_not_found"}
    binary = os.path.realpath(binary)
    env = {key: os.environ[key] for key in
           ["PATH", "HOME", "LANG", "LC_ALL", *request["envNames"]] if key in os.environ}
    env["TMPDIR"] = str(cwd)
    argv = seatbelt_command(write_deny_profile([cwd]), [binary, *command[1:]])
    client = None
    result = {"error": "contract_mismatch"}
    try:
        client = BoundedRpc(argv, cwd, env)
        request_id = client.request("initialize", {"protocolVersion": 1, "clientCapabilities": {}})
        deadline = time.monotonic() + 30
        cancel_file = Path(str(cwd) + ".cancel")
        while not stopping and not cancel_file.exists() and time.monotonic() < deadline:
            try:
                reply = client.wait(lambda m: m.get("id") == request_id and "method" not in m, .25)
                break
            except TimeoutError:
                continue
        else:
            raise TimeoutError()
        info = reply["result"]
        if reply.get("jsonrpc") == "2.0" and type(info.get("protocolVersion")) is int and info["protocolVersion"] == 1:
            agent = info.get("agentInfo", {})
            result = {"binary": binary, "name": agent.get("name"), "version": agent.get("version")}
    except SeatbeltConflict:
        result = {"error": "nested_seatbelt_unsupported"}
    except PeerStopUnconfirmed:
        result = {"error": "cleanup_unconfirmed"}
    except (EOFError, TimeoutError, BrokenPipeError):
        result = {"error": "handshake_timeout"}
    except (ValueError, TypeError, AttributeError, KeyError, OSError):
        pass
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        if client:
            try:
                client.p.stdin.close()
            except BrokenPipeError:
                pass
            # Peer agents are stopped by their owning supervisor on close.
            if isinstance(client.guard, TreeGuard):
                for proc in client.guard.live():
                    try:
                        proc.terminate()
                    except psutil.NoSuchProcess:
                        pass
                deadline = time.monotonic() + 5
                while client.guard.live() and time.monotonic() < deadline:
                    time.sleep(.05)
            cleanup = client.close()
            if not cleanup["quiescent"]:
                result = {"error": "cleanup_unconfirmed"}
            elif cleanup.get("executionError"):
                result = {"error": "contract_mismatch"}
    return result


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGALRM, interrupted)
    signal.alarm(32)
    outcome = connect(json.load(sys.stdin))
    if outcome.get("error") != "cleanup_unconfirmed":
        Path(str(Path.cwd()) + ".stopped").touch(mode=0o600)
    print(json.dumps(outcome))
