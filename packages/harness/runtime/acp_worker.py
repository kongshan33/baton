"""Managed ACP transport. Reject echoed environment credentials before recording a turn."""
import sys
from urllib.parse import quote

import worker


class ProtectedRpc(worker.BoundedRpc):
    def __init__(self, command, cwd, env, **options):
        self.secrets = tuple(value for name, value in env.items()
                             if name in _references and value)
        super().__init__(command, cwd, env, **options)

    def handle(self, message):
        def contains(value):
            if isinstance(value, str):
                return any(secret in value or quote(secret, safe="") in value for secret in self.secrets)
            if isinstance(value, dict):
                return any(contains(key) or contains(item) for key, item in value.items())
            if isinstance(value, list):
                return any(contains(item) for item in value)
            return False

        if contains(message):
            raise ValueError("credential_in_response")
        super().handle(message)


if __name__ == "__main__":
    import json
    _references = set(json.loads(sys.argv[3]))
    worker.BoundedRpc = ProtectedRpc
    worker.main(sys.argv[1], sys.argv[2])
