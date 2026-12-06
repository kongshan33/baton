"""macOS Seatbelt (sandbox-exec) profiles and deterministic boundary canaries for M-C (R35.2, R35.6)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Iterable, Sequence

DEFAULT_ACCEPTANCE_TEST_PATHS: tuple[str, ...] = ('tests/acceptance/**',)
_GLOB_CHARS = frozenset('*?[')
_ERE_META = frozenset(r'.^$*+?()[]{}|\|')


def sbpl_string(value: str) -> str:
    """Escape a string as a Darwin Seatbelt SBPL string literal."""
    if '\0' in value:
        raise ValueError('sbpl_nul_byte')
    escaped = value.replace('\\', '\\\\').replace('"', '\\"')
    return f'"{escaped}"'


def _sbpl_regex_escape(value: str) -> str:
    if '\0' in value:
        raise ValueError('sbpl_nul_byte')
    out: list[str] = []
    for ch in value:
        if ch in _ERE_META:
            out.append('\\' + ch)
        elif ch == '"':
            out.append('\\"')
        else:
            out.append(ch)
    return ''.join(out)


def canonical_path(path: str | Path) -> Path:
    return Path(path).resolve()


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def normalize_repo_pattern(workspace: Path, pattern: str) -> tuple[str, bool]:
    """Validate and normalize a repo-relative scope/acceptance path pattern.

    Returns (normalized_pattern, is_dir_glob). Raises ValueError on traversal,
    absolute paths, backslashes, NUL bytes, or symlinks escaping workspace.
    """
    if not isinstance(pattern, str) or not pattern.strip():
        raise ValueError('invalid_scope_path:empty')
    if '\0' in pattern or '\\' in pattern:
        raise ValueError('invalid_scope_path:illegal_char')
    raw = pattern.strip()
    if raw.startswith('/'):
        raise ValueError('invalid_scope_path:absolute')
    is_trailing_slash = raw.endswith('/')
    while raw.startswith('./'):
        raw = raw[2:]
    raw = raw.rstrip('/')
    if not raw or raw == '.':
        raise ValueError('invalid_scope_path:workspace_root')

    parts = [p for p in raw.split('/') if p != '']
    if any(p in ('..', '.') for p in parts):
        raise ValueError('invalid_scope_path:traversal')

    ws_resolved = workspace.resolve()
    # Extract static prefix before the first glob segment and verify no symlink escapes workspace.
    static_parts: list[str] = []
    for part in parts:
        if any(ch in _GLOB_CHARS for ch in part):
            break
        static_parts.append(part)

    if static_parts:
        candidate = ws_resolved.joinpath(*static_parts)
        # Walk existing prefix to ensure no intermediate symlink escapes workspace.
        probe = ws_resolved
        for part in static_parts:
            probe = probe / part
            if probe.exists() or probe.is_symlink():
                if not _is_within(probe.resolve(), ws_resolved):
                    raise ValueError('invalid_scope_path:symlink_escape')
        if not _is_within(candidate.resolve(), ws_resolved):
            raise ValueError('invalid_scope_path:outside_workspace')

    normalized = '/'.join(parts)
    is_dir_glob = is_trailing_slash or normalized.endswith('/**') or normalized == '**'
    return normalized, is_dir_glob


def glob_to_sbpl_regex(ws_resolved: Path, pattern: str) -> str:
    """Translate a normalized repo-relative glob pattern into a Seatbelt POSIX ERE regex."""
    prefix = _sbpl_regex_escape(str(ws_resolved))
    tokens: list[str] = ['^', prefix, '/']
    i = 0
    n = len(pattern)
    while i < n:
        if pattern.startswith('**/', i):
            tokens.append('(.+/)?')
            i += 3
        elif pattern[i:] == '**':
            tokens.append('.*')
            i += 2
        elif pattern.startswith('/**', i) and i + 3 == n:
            tokens.append('(/.*)?')
            i += 3
        elif pattern[i] == '*':
            tokens.append('[^/]*')
            i += 1
        elif pattern[i] == '?':
            tokens.append('[^/]')
            i += 1
        else:
            tokens.append(_sbpl_regex_escape(pattern[i]))
            i += 1
    tokens.append('$')
    return ''.join(tokens)


def _missing_ancestors(ws_resolved: Path, target_dir: Path) -> list[Path]:
    """Return non-existent ancestor directories between ws_resolved (exclusive) and target_dir (inclusive)."""
    if not _is_within(target_dir, ws_resolved) or target_dir == ws_resolved:
        return []
    rel = target_dir.relative_to(ws_resolved)
    missing: list[Path] = []
    cur = ws_resolved
    for part in rel.parts:
        cur = cur / part
        if not cur.exists():
            missing.append(cur)
    return missing


def workspace_write_rules(workspace: Path, patterns: Sequence[str]) -> tuple[list[str], list[str]]:
    """Build SBPL write filters and missing-parent create filters for repo-relative patterns."""
    if not patterns:
        raise ValueError('empty_write_scope')
    ws_resolved = workspace.resolve()
    write_filters: list[str] = []
    create_parents: list[str] = []
    seen_write: set[str] = set()
    seen_create: set[str] = set()

    def add_write(rule: str) -> None:
        if rule not in seen_write:
            seen_write.add(rule)
            write_filters.append(rule)

    def add_parents(target_dir: Path) -> None:
        for anc in _missing_ancestors(ws_resolved, target_dir):
            rule = f'(literal {sbpl_string(str(anc))})'
            if rule not in seen_create:
                seen_create.add(rule)
                create_parents.append(rule)

    for raw in patterns:
        norm, is_dir_glob = normalize_repo_pattern(ws_resolved, raw)
        if norm == '**':
            raise ValueError('invalid_scope_path:wildcard_root')
        has_glob = any(ch in _GLOB_CHARS for ch in norm)

        if norm.endswith('/**') and not any(ch in _GLOB_CHARS for ch in norm[:-3]):
            base_dir = ws_resolved / norm[:-3]
            add_parents(base_dir.parent)
            add_write(f'(subpath {sbpl_string(str(base_dir))})')
        elif not has_glob:
            target = ws_resolved / norm
            if is_dir_glob or target.is_dir():
                add_parents(target.parent)
                add_write(f'(subpath {sbpl_string(str(target))})')
            else:
                add_parents(target.parent)
                add_write(f'(literal {sbpl_string(str(target))})')
        else:
            # Static directory prefix before first wildcard component.
            parts = norm.split('/')
            static_prefix: list[str] = []
            for part in parts:
                if any(ch in _GLOB_CHARS for ch in part):
                    break
                static_prefix.append(part)
            if static_prefix:
                add_parents(ws_resolved.joinpath(*static_prefix))
            regex = glob_to_sbpl_regex(ws_resolved, norm)
            add_write(f'(regex #"{regex}")')

    return write_filters, create_parents


def _dedupe_paths(paths: Iterable[str | Path]) -> list[Path]:
    out: list[Path] = []
    seen: set[str] = set()
    for p in paths:
        if not p:
            continue
        resolved = canonical_path(p)
        key = str(resolved)
        if key not in seen:
            seen.add(key)
            out.append(resolved)
    return out


def developer_sandbox_profile(
    workspace: Path,
    scope_paths: Sequence[str] | None,
    writable_runtime: Sequence[str | Path],
    deny_read: Sequence[str | Path] = (),
) -> str:
    """Build Darwin Seatbelt SBPL profile for Developer filesystem sandbox (R35.6).

    - Denies reading (and writing) every path in `deny_read` (e.g. Baton state dir, host blind-check dir).
    - Denies all file writes by default, allowing only `/dev/null`, `writable_runtime`, and `scope_paths`
      inside `workspace` (or `workspace` itself if `scope_paths` is None).
    """
    ws_resolved = canonical_path(workspace)
    runtime_dirs = _dedupe_paths(writable_runtime)
    deny_dirs = _dedupe_paths(deny_read)

    # Ensure no writable runtime directory overlaps any deny_read directory.
    for rdir in runtime_dirs:
        for ddir in deny_dirs:
            if _is_within(rdir, ddir) or _is_within(ddir, rdir):
                raise ValueError('writable_overlaps_deny_read')

    write_filters: list[str] = ['(literal "/dev/null")']
    for rdir in runtime_dirs:
        write_filters.append(f'(subpath {sbpl_string(str(rdir))})')

    create_parents: list[str] = []
    if scope_paths is not None:
        ws_filters, create_parents = workspace_write_rules(ws_resolved, scope_paths)
        write_filters.extend(ws_filters)
    else:
        write_filters.append(f'(subpath {sbpl_string(str(ws_resolved))})')

    lines = [
        '(version 1)',
        '(allow default)',
        '(deny file-write*)',
    ]
    if create_parents:
        lines.append(f"(allow file-write-create {' '.join(create_parents)})")
    lines.append(f"(allow file-write* {' '.join(write_filters)})")
    if deny_dirs:
        deny_expr = ' '.join(f'(subpath {sbpl_string(str(d))})' for d in deny_dirs)
        # Placed last so Seatbelt's last-match-wins semantics always enforce deny_read.
        lines.append(f'(deny file-read* {deny_expr})')
        lines.append(f'(deny file-write* {deny_expr})')
    return '\n'.join(lines) + '\n'


def qa_write_scope_profile(
    workspace: Path,
    acceptance_test_paths: Sequence[str] | None,
    writable_runtime: Sequence[str | Path],
    deny_read: Sequence[str | Path] = (),
) -> str:
    """Build Darwin Seatbelt SBPL profile for QA_Author write boundary (R35.2)."""
    paths = list(DEFAULT_ACCEPTANCE_TEST_PATHS) if acceptance_test_paths is None else list(acceptance_test_paths)
    if not paths:
        raise ValueError('empty_write_scope')
    return developer_sandbox_profile(workspace, paths, writable_runtime, deny_read)


_CANARY_SCRIPT = r"""
import json, os, sys
from pathlib import Path

spec = json.loads(sys.argv[1])
read_denied = {}
write_denied = {}

for item in spec.get('denyRead', []):
    p = Path(item)
    try:
        if p.is_dir():
            os.listdir(p)
        else:
            p.read_bytes()[:1]
        read_denied[item] = False
    except PermissionError:
        read_denied[item] = True
    except OSError:
        read_denied[item] = False

for item in spec.get('forbiddenWrite', []):
    p = Path(item)
    try:
        with open(p, 'w') as f:
            f.write('BAD')
        write_denied[item] = False
    except PermissionError:
        write_denied[item] = True
    except OSError:
        write_denied[item] = False

ok = all(read_denied.values()) and all(write_denied.values())
print(json.dumps({'passed': ok, 'readDenied': read_denied, 'writeDenied': write_denied}))
raise SystemExit(0 if ok else 1)
"""


def run_sandbox_canary(
    profile: str,
    workspace: Path,
    env: dict[str, str],
    deny_read: Sequence[str | Path] = (),
    forbidden_write_paths: Sequence[str | Path] = (),
    timeout: int = 15,
) -> dict:
    """Deterministically verify a Seatbelt profile denies forbidden reads and writes."""
    if sys.platform != 'darwin' or not Path('/usr/bin/sandbox-exec').is_file():
        return {'passed': False, 'error': 'sandbox_exec_unavailable', 'readDenied': {}, 'writeDenied': {}}
    payload = {
        'denyRead': [str(canonical_path(p)) for p in deny_read if p],
        'forbiddenWrite': [str(Path(p)) for p in forbidden_write_paths if p],
    }
    proc = subprocess.run(
        ['/usr/bin/sandbox-exec', '-p', profile, sys.executable, '-I', '-c', _CANARY_SCRIPT, json.dumps(payload)],
        cwd=str(workspace),
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    try:
        obs = json.loads(proc.stdout.strip()) if proc.stdout.strip() else {}
    except json.JSONDecodeError:
        obs = {'passed': False, 'error': 'invalid_canary_output'}
    obs['returncode'] = proc.returncode
    obs['passed'] = bool(proc.returncode == 0 and obs.get('passed') is True)
    return obs
