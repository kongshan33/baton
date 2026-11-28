"""Parse pyproject.toml bytes into JSON using standard-library tomllib."""
import json
import sys
import tomllib
from pathlib import Path


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] != '-':
        raw = Path(sys.argv[1]).read_bytes()
    else:
        raw = sys.stdin.buffer.read()
    doc = tomllib.loads(raw.decode('utf-8'))
    sys.stdout.write(json.dumps(doc, default=str))


if __name__ == '__main__':
    main()
