"""macOS Seatbelt (sandbox-exec) profiles and deterministic boundary canaries for M-C (R35.2, R35.6)."""
from __future__ import annotations

import ctypes
import json
import os
import re
import sys
from pathlib import Path
from typing import Iterable, Sequence

DEFAULT_ACCEPTANCE_TEST_PATHS: tuple[str, ...] = ('tests/acceptance/**',)
_GLOB_CHARS = frozenset('*?[')
_ERE_META = frozenset(r'.^$*+?()[]{}|\|')


SEATBELT_EXEC = '/usr/bin/sandbox-exec'


def confined():
    if sys.platform != 'darwin':
        return False
    value = ctypes.CDLL('/usr/lib/libsandbox.dylib').sandbox_check(os.getpid(), None, 0)
    if value not in (0, 1):
        raise RuntimeError('unknown Seatbelt state')
    return value == 1


def is_seatbelt_command(argv):
    return list(argv[:2]) == [SEATBELT_EXEC, '-p']


def seatbelt_command(profile, argv):
    return [SEATBELT_EXEC, '-p', profile, *argv]


def codex_app_server(executable):
    return [executable, 'app-server']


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


Filter = tuple[str, str]


def _workspace_filters(workspace: Path, patterns: Sequence[str]) -> tuple[list[Filter], list[Filter]]:
    """Build SBPL write filters and missing-parent create filters for repo-relative patterns."""
    if not patterns:
        raise ValueError('empty_write_scope')
    ws_resolved = workspace.resolve()
    write_filters: list[Filter] = []
    create_parents: list[Filter] = []
    seen_write: set[Filter] = set()
    seen_create: set[Filter] = set()

    def add_write(rule: Filter) -> None:
        if rule not in seen_write:
            seen_write.add(rule)
            write_filters.append(rule)

    def add_parents(target_dir: Path) -> None:
        for anc in _missing_ancestors(ws_resolved, target_dir):
            rule = ('literal', str(anc))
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
            add_write(('subpath', str(base_dir)))
        elif not has_glob:
            target = ws_resolved / norm
            if is_dir_glob or target.is_dir():
                add_parents(target.parent)
                add_write(('subpath', str(target)))
            else:
                add_parents(target.parent)
                add_write(('literal', str(target)))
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
            add_write(('regex', regex))

    return write_filters, create_parents


def _literal(kind, value):
    arg = f'#"{value}"' if kind == 'regex' else sbpl_string(value)
    return f'({kind} {arg})'


def workspace_write_rules(workspace: Path, patterns: Sequence[str]) -> tuple[list[str], list[str]]:
    """Keep the original rendered rule API for callers outside the profile builders."""
    writes, parents = _workspace_filters(workspace, patterns)
    return ([_literal(*rule) for rule in writes], [_literal(*rule) for rule in parents])


class RoleProfile(str):
    """The native argv stays a string. Siblings receive only declarative file filters."""

    def __new__(cls, write, create=(), denied=(), private=(), locked=(), tty=False, *, readable=None):
        scope = dict(kind='role', write=write, create=create, denied=denied,
                     private=private, locked=locked, tty=tty)

        if readable is not None:
            scope['readable'] = readable
        text = '(version 1)\n(allow default)\n' + role_rules(scope, _literal)
        obj = super().__new__(cls, text)
        obj.scope = scope
        return obj


def role_rules(scope, term, ceiling=None):
    """Only known filesystem operations. The peer host supplies parameterized terms."""
    if (set(scope) - {'readable'} != {'kind', 'write', 'create', 'denied', 'private', 'locked', 'tty'}
            or scope['kind'] != 'role' or type(scope['tty']) is not bool or not scope['write']
            or not all(isinstance(scope[name], (tuple, list))
                       for name in ('write', 'create', 'denied', 'private', 'locked'))):
        raise ValueError('invalid_role_scope')

    def filters(spec):
        out = []
        for kind, value in spec:
            if kind not in ('literal', 'subpath', 'regex'):
                raise ValueError('invalid_filter')
            out.append(term(kind, value))
        return ' '.join(out)

    def bounded(rule):
        return f'(require-all {ceiling} (require-any {rule}))' if ceiling else rule

    lines = ['(deny file-write*)']
    if 'readable' in scope:
        if not isinstance(scope['readable'], (tuple, list)) or not scope['readable']:
            raise ValueError('invalid_role_read_scope')
        lines.extend(['(deny file-read*)', '(allow file-read-metadata)',
                      '(allow file-read* ' + filters(scope['readable']) + ')'])
    if scope['create']:
        lines.append('(allow file-write-create ' + bounded(filters(scope['create'])) + ')')
    lines.append('(allow file-write* (literal "/dev/null") ' + bounded(filters(scope['write'])) + ')')
    if scope['denied']:
        denied = ' '.join(term('subpath', p) for p in scope['denied'])
        lines.extend([f'(deny file-read* {denied})', f'(deny file-write* {denied})'])
    for private, exempt, parents in scope['private']:
        rules = [term('subpath', private)]
        rules.extend('(require-not ' + term('subpath', p) + ')' for p in exempt)
        rule = rules[0] if len(rules) == 1 else f"(require-all {' '.join(rules)})"
        lines.append(f'(deny file-read* file-write* {rule})')
        if parents:
            literals = ' '.join(term('literal', p) for p in parents)
            lines.append(f'(allow file-read-metadata {literals})')
    if scope['locked']:
        lines.append('(deny file-write* ' + filters(scope['locked']) + ')')
    if scope['tty']:
        lines.append('(deny file-read* file-write* (regex #"^/dev/ttys[0-9]+$"))')
        # The offline ceiling does not grant a terminal device.
        if not ceiling:
            lines.extend([
                '(allow pseudo-tty)',
                '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
                '(allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
            ])
    return '\n'.join(lines) + '\n'


def write_deny_profile(writable) -> RoleProfile:
    return RoleProfile([('subpath', str(p.resolve())) for p in writable])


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
) -> RoleProfile:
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

    write_filters = [('subpath', str(p)) for p in runtime_dirs]
    create_parents: list[Filter] = []
    if scope_paths is not None:
        ws_filters, create_parents = _workspace_filters(ws_resolved, scope_paths)
        write_filters.extend(ws_filters)
    else:
        write_filters.append(('subpath', str(ws_resolved)))
    return RoleProfile(write_filters, create_parents, list(map(str, deny_dirs)))


def qa_write_scope_profile(
    workspace: Path,
    acceptance_test_paths: Sequence[str] | None,
    writable_runtime: Sequence[str | Path],
    deny_read: Sequence[str | Path] = (),
) -> RoleProfile:
    """Build Darwin Seatbelt SBPL profile for QA_Author write boundary (R35.2)."""
    paths = list(DEFAULT_ACCEPTANCE_TEST_PATHS) if acceptance_test_paths is None else list(acceptance_test_paths)
    if not paths:
        raise ValueError('empty_write_scope')
    return developer_sandbox_profile(workspace, paths, writable_runtime, deny_read)


def writer_role_home(native_dir: Path, workspace: Path, role: str, temp: Path,
                     role_state_dir: str | None, integration_id: str | None) -> tuple[Path, list[Path]]:
    """Resolve the service-owned role slot and validate separation from its worktree."""
    if role not in ('developer', 'qa_author'):
        raise ValueError('invalid_agy_writer_role')
    native_dir = native_dir.resolve()
    state = native_dir.parent
    ws = workspace.resolve(strict=True)
    temp = temp.resolve(strict=True)
    service_state = Path(role_state_dir).resolve() if role_state_dir else state
    for private in (state, service_state):
        if _is_within(ws, private) and private / 'workspaces' not in ws.parents:
            raise ValueError('workspace_overlaps_private_state')
    if temp.parent != native_dir / 'runtime':
        raise ValueError('invalid_run_temp')

    # These slots are provisioned by the service owner, never by workspace contents.
    slots = service_state / 'native' / 'role-homes'
    slots.mkdir(mode=0o700, parents=True, exist_ok=True)
    if slots.resolve() != slots:
        raise ValueError('invalid_role_home_root')
    if integration_id is not None:
        if not re.fullmatch(r'[a-z0-9_-]+', integration_id):
            raise ValueError('invalid_role_home_integration')
        slots = slots / 'by-integration' / integration_id
        if slots.resolve() != slots:
            raise ValueError('invalid_role_home_root')
        slots.mkdir(parents=True, exist_ok=True, mode=0o700)
    own_slot = slots / role
    home = own_slot.resolve()
    peer = (slots / ('developer' if role == 'qa_author' else 'qa_author')).resolve()
    host = Path.home().resolve()
    secrets = [host / p for p in ('.claude', '.claude.json', '.codex', '.ssh', '.config/agy',
                                   '.gemini', 'Library/Keychains')]
    if (integration_id is not None and home != own_slot) or (home == host or _is_within(host, home) or
            (home != own_slot and (not _is_within(home, host) or
                                   any(_is_within(home, p) or _is_within(p, home) for p in (state, service_state)))) or
            any(_is_within(home, p) or _is_within(p, home) for p in [ws, peer, temp, *secrets])):
        raise ValueError('unsafe_agy_role_home')
    home.mkdir(mode=0o700, exist_ok=True)
    if not home.is_dir() or home.stat().st_uid != os.getuid():
        raise ValueError('invalid_agy_role_home')

    return home, [peer, *secrets]


def writer_role_profile(native_dir: Path, workspace: Path, role: str, options: dict, temp: Path,
                     role_state_dir: str | None = None, *, integration_id: str | None = None,
                        allow_parent_metadata: bool = False) -> tuple[RoleProfile, Path]:
    """Seatbelt for writers with managed role HOMEs, including worktrees inside Baton state."""
    home, denied = writer_role_home(native_dir, workspace, role, temp, role_state_dir, integration_id)
    ws = workspace.resolve(strict=True)
    state = native_dir.resolve().parent
    service_state = Path(role_state_dir).resolve() if role_state_dir else state
    host = Path.home().resolve()
    denied.extend(options.get('denyReadPaths', []))
    if role == 'qa_author':
        profile = qa_write_scope_profile(ws, options.get('acceptanceTestPaths'), [home, temp], denied)
    else:
        profile = developer_sandbox_profile(ws, options.get('scopePaths') or [], [home, temp], denied)

    # Deny even newly created state entries. The only readable subtrees inside state
    # are the assigned worktree, role HOME and run temp; their write rules stay scoped.
    private_rules = []
    for private in _dedupe_paths([state, service_state, host / '.baton']):
        exempt = [p for p in (ws, home, temp) if private in p.parents]
        # Claude needs stat on assigned ancestors, never a directory listing.
        parents = sorted({p for leaf in exempt for p in leaf.parents
                          if p == private or private in p.parents}) if allow_parent_metadata else []
        private_rules.append((str(private), list(map(str, exempt)), list(map(str, parents))))

    locked = options.get('lockedPaths') or []
    write_denials = [('subpath', str(ws / '.git'))]
    if locked:
        locked_rules, _ = _workspace_filters(ws, locked)
        write_denials.extend(locked_rules)
    return RoleProfile(profile.scope['write'], profile.scope['create'], profile.scope['denied'],
                       private_rules, write_denials, integration_id is None), home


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
    from supervisor import sandbox_run
    if sys.platform != 'darwin' or not Path(SEATBELT_EXEC).is_file():
        return {'passed': False, 'error': 'sandbox_exec_unavailable', 'readDenied': {}, 'writeDenied': {}}
    payload = {
        'denyRead': [str(canonical_path(p)) for p in deny_read if p],
        'forbiddenWrite': [str(Path(p)) for p in forbidden_write_paths if p],
    }
    proc = sandbox_run(
        seatbelt_command(profile, [sys.executable, '-I', '-c', _CANARY_SCRIPT, json.dumps(payload)]),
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


def offline_codex_qa_profile(workspace, paths, temp, denied, executable):
    """Constrain the app-server and all its tools together in a single offline peer."""
    ws = workspace.resolve(strict=True)
    temp = temp.resolve(strict=True)
    if _is_within(temp, ws) or _is_within(ws, temp):
        raise ValueError('unsafe_codex_qa_temp')
    denied = [*denied, ws / '.git', ws / '.codex', ws / '.baton']
    base = qa_write_scope_profile(ws, paths, [temp], denied)
    # Only this run's scratch state, workspace, launcher and system runtime are readable.
    readable = [('literal', str(p)) for p in ('/', '/private/var/select/sh', '/dev/null',
                '/dev/random', '/dev/urandom', Path(executable).resolve(strict=True))]
    readable += [('subpath', str(p)) for p in (ws, temp, '/System', '/usr/lib',
                 '/usr/share', '/usr/bin', '/bin', '/private/etc', '/Library/Apple/System')]
    return RoleProfile(base.scope['write'], base.scope['create'], base.scope['denied'],
                       readable=readable)


def codex_qa_filesystem(workspace: Path, paths: Sequence[str] | None,
                        denied: Sequence[Path]) -> dict[str, str]:
    """Compile the task's scope to native permission paths, never a writable cwd."""
    ws = workspace.resolve(strict=True)
    scopes = DEFAULT_ACCEPTANCE_TEST_PATHS if paths is None else paths
    if not isinstance(scopes, (list, tuple)) or not scopes:
        raise ValueError('empty_write_scope')
    fs = {':minimal': 'read', str(ws): 'read', '/System/Library/Perl': 'read'}
    protected = [ws / '.git', ws / '.codex', ws / '.baton', *(Path(p).resolve() for p in denied)]
    parents = set()
    for scope in scopes:
        pattern, subtree = normalize_repo_pattern(ws, scope)
        path = ws / pattern.removesuffix('/**')
        if any(c in str(path) for c in '*?[]') or path == ws:
            raise ValueError('unsupported_codex_qa_scope')
        if any(part.casefold() in ('.git', '.codex', '.baton') for part in path.relative_to(ws).parts):
            raise ValueError('unsafe_codex_qa_path')
        if path.resolve() != path or any(_is_within(path, d) or _is_within(d, path) for d in protected):
            raise ValueError('unsafe_codex_qa_path')
        if path.exists() and path.is_dir() != subtree:
            raise ValueError('unexpected_codex_qa_file_type')
        entries = path.rglob('*') if subtree and path.exists() else [path]
        for entry in entries:
            if entry.is_symlink() or (entry.exists() and not entry.is_dir() and
                                      (not entry.is_file() or entry.stat().st_nlink != 1)):
                raise ValueError('unsafe_codex_qa_file')
        fs[str(path)] = 'write'
        if not subtree:
            # A native path grant covers descendants if the entry becomes a directory.
            fs[str(path) + '/**/*'] = 'deny'
        parents.add(path if subtree else path.parent)
    for p in protected:
        fs[str(p)] = 'deny'
    # Create only the authorized directory chain so a missing tests/ parent
    # never requires granting the model write access to its siblings.
    for parent in parents:
        parent.mkdir(parents=True, exist_ok=True)
    return fs


if __name__ == '__main__':
    # Host-only tools run from the trusted installation. Return a fixed prefix,
    # never execute a candidate or import its Python environment.
    if sys.argv[1:] not in (['--remote-check'], ['--card-probe']):
        raise SystemExit('unknown host tool')
    if confined():
        raise SystemExit('nested_seatbelt_unsupported:' + sys.argv[1][2:])
    if sys.argv[1] == '--remote-check':
        if sys.platform != 'darwin':
            raise SystemExit('macOS Seatbelt required')
        print(json.dumps(seatbelt_command(sys.stdin.read(), [])))
    else:
        print(json.dumps(codex_app_server('codex')))
