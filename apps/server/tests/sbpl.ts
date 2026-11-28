/**
 * Minimal SBPL S-expression parser for round-trip property verification of `checkProfile` and `buildProfile`
 * (Tasks 16.9–16.11, Properties 63 & 65).
 */
export type SExpr =
  | { kind: 'atom'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'list'; items: SExpr[] };

export interface ParsedProfile {
  version: number | null;
  allowDefault: boolean;
  denyNetworkAll: boolean;
  networkAllows: { action: string; end: 'local' | 'remote'; proto: string; target: string }[];
  networkPolicy: 'deny_all_except_localhost' | 'allow_all' | 'other';
  denyFileWriteAll: boolean;
  writableLiterals: string[];
  writableSubpaths: string[];
  /** Exact union of writable literals and writable subpaths. */
  writablePaths: string[];
  deniedReadSubpaths: string[];
}

export function tokenizeSbpl(
  source: string,
): (
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'string'; value: string }
  | { type: 'atom'; value: string }
)[] {
  const tokens: (
    | { type: 'lparen' }
    | { type: 'rparen' }
    | { type: 'string'; value: string }
    | { type: 'atom'; value: string }
  )[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === ';') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      let val = '';
      let closed = false;
      while (i < source.length) {
        const c = source[i++];
        if (c === '\\') {
          if (i >= source.length) throw new Error('unterminated escape in SBPL string');
          const next = source[i++];
          val += next;
        } else if (c === '"') {
          closed = true;
          break;
        } else {
          val += c;
        }
      }
      if (!closed) throw new Error('unterminated SBPL string');
      tokens.push({ type: 'string', value: val });
      continue;
    }
    let atom = '';
    while (i < source.length && !/[\s()";]/.test(source[i])) {
      atom += source[i++];
    }
    tokens.push({ type: 'atom', value: atom });
  }
  return tokens;
}

export function parseSbplSExprs(source: string): SExpr[] {
  const tokens = tokenizeSbpl(source);
  let pos = 0;
  function readOne(): SExpr {
    const tok = tokens[pos++];
    if (!tok) throw new Error('unexpected EOF');
    if (tok.type === 'rparen') throw new Error('unexpected )');
    if (tok.type === 'atom') return { kind: 'atom', value: tok.value };
    if (tok.type === 'string') return { kind: 'string', value: tok.value };
    const items: SExpr[] = [];
    while (pos < tokens.length && tokens[pos].type !== 'rparen') {
      items.push(readOne());
    }
    if (pos >= tokens.length || tokens[pos].type !== 'rparen') {
      throw new Error('unclosed (');
    }
    pos++;
    return { kind: 'list', items };
  }
  const out: SExpr[] = [];
  while (pos < tokens.length) out.push(readOne());
  return out;
}

export function parseProfile(profile: string): ParsedProfile {
  const exprs = parseSbplSExprs(profile);
  let version: number | null = null;
  let allowDefault = false;
  let denyNetworkAll = false;
  let denyFileWriteAll = false;
  const networkAllows: ParsedProfile['networkAllows'] = [];
  let hasNonLocalhostNetworkRule = false;
  const writableLiterals: string[] = [];
  const writableSubpaths: string[] = [];
  const deniedReadSubpaths: string[] = [];

  for (const expr of exprs) {
    if (expr.kind !== 'list' || expr.items.length === 0) continue;
    const head = expr.items[0];
    if (head.kind !== 'atom') continue;

    if (head.value === 'version' && expr.items[1]?.kind === 'atom') {
      version = Number(expr.items[1].value);
      continue;
    }
    if (
      head.value === 'allow' &&
      expr.items.length === 2 &&
      expr.items[1].kind === 'atom' &&
      expr.items[1].value === 'default'
    ) {
      allowDefault = true;
      continue;
    }
    if (
      head.value === 'deny' &&
      expr.items.length === 2 &&
      expr.items[1].kind === 'atom' &&
      expr.items[1].value === 'network*'
    ) {
      denyNetworkAll = true;
      continue;
    }
    if (
      head.value === 'allow' &&
      expr.items[1]?.kind === 'atom' &&
      expr.items[1].value.startsWith('network')
    ) {
      const action = expr.items[1].value;
      if (expr.items.length === 2) {
        hasNonLocalhostNetworkRule = true;
        continue;
      }
      for (const clause of expr.items.slice(2)) {
        if (
          clause.kind === 'list' &&
          clause.items.length === 3 &&
          clause.items[0].kind === 'atom' &&
          (clause.items[0].value === 'local' || clause.items[0].value === 'remote') &&
          clause.items[1].kind === 'atom' &&
          clause.items[2].kind === 'string'
        ) {
          networkAllows.push({
            action,
            end: clause.items[0].value,
            proto: clause.items[1].value,
            target: clause.items[2].value,
          });
          if (clause.items[2].value !== 'localhost:*') {
            hasNonLocalhostNetworkRule = true;
          }
        } else {
          hasNonLocalhostNetworkRule = true;
        }
      }
      continue;
    }
    if (
      head.value === 'deny' &&
      expr.items.length === 2 &&
      expr.items[1].kind === 'atom' &&
      expr.items[1].value === 'file-write*'
    ) {
      denyFileWriteAll = true;
      continue;
    }
    if (
      head.value === 'allow' &&
      expr.items[1]?.kind === 'atom' &&
      expr.items[1].value === 'file-write*'
    ) {
      for (const clause of expr.items.slice(2)) {
        if (
          clause.kind === 'list' &&
          clause.items.length === 2 &&
          clause.items[0].kind === 'atom' &&
          clause.items[1].kind === 'string'
        ) {
          if (clause.items[0].value === 'literal') writableLiterals.push(clause.items[1].value);
          else if (clause.items[0].value === 'subpath')
            writableSubpaths.push(clause.items[1].value);
        }
      }
      continue;
    }
    if (
      head.value === 'deny' &&
      expr.items[1]?.kind === 'atom' &&
      expr.items[1].value === 'file-read*'
    ) {
      for (const clause of expr.items.slice(2)) {
        if (
          clause.kind === 'list' &&
          clause.items.length === 2 &&
          clause.items[0].kind === 'atom' &&
          clause.items[0].value === 'subpath' &&
          clause.items[1].kind === 'string'
        ) {
          deniedReadSubpaths.push(clause.items[1].value);
        }
      }
    }
  }

  let networkPolicy: ParsedProfile['networkPolicy'] = 'other';
  if (!denyNetworkAll && allowDefault && networkAllows.length === 0) {
    networkPolicy = 'allow_all';
  } else if (
    denyNetworkAll &&
    !hasNonLocalhostNetworkRule &&
    networkAllows.length > 0 &&
    networkAllows.every((r) => r.proto === 'ip' && r.target === 'localhost:*')
  ) {
    networkPolicy = 'deny_all_except_localhost';
  }

  return {
    version,
    allowDefault,
    denyNetworkAll,
    networkAllows,
    networkPolicy,
    denyFileWriteAll,
    writableLiterals,
    writableSubpaths,
    writablePaths: [...writableLiterals, ...writableSubpaths],
    deniedReadSubpaths,
  };
}
