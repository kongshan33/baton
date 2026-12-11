import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type tsApi from 'typescript';
import { tmpdir } from 'node:os';
import { blobText, type FrozenFile } from './change-inventory.js';

type Values = Record<string, unknown>;
export interface SurfaceChange {
  file: string;
  key: string;
  detail: string;
}
const obj = (v: unknown): v is Values => !!v && typeof v === 'object' && !Array.isArray(v);
const ptr = (s: string) => s.replaceAll('~', '~0').replaceAll('/', '~1');
function canonical(v: unknown): string {
  return JSON.stringify(v, (_, val) =>
    obj(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b))) : val,
  );
}
const py = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'].find(
  existsSync,
);
function parseWith(executable: string, args: string[], text: string): unknown {
  const r = spawnSync(executable, args, {
    input: text,
    encoding: 'utf8',
    cwd: tmpdir(),
    env: { PATH: '/usr/bin:/bin' },
    timeout: 3500,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error('unsupported or invalid document');
  return JSON.parse(r.stdout);
}
export function parseStructured(file: string, text: string): unknown {
  if (/\.toml$|(?:^|\/)uv\.lock$/.test(file) && py)
    return parseWith(
      py,
      [
        '-I',
        '-S',
        '-c',
        'import json,sys,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read()),default=str))',
      ],
      text,
    );
  if (/\.ya?ml$/i.test(file))
    return parseWith(
      '/usr/bin/ruby',
      [
        '--disable-gems',
        '-rpsych',
        '-rjson',
        '-e',
        'print JSON.generate(Psych.safe_load(STDIN.read))',
      ],
      text,
    );
  return JSON.parse(text);
}
const pythonApi = `import ast,json,sys
out={}
def sig(node,prefix=""):
    for n in node.body:
        if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and (not n.name.startswith("_") or n.name=="__init__"):
            k=prefix+n.name
            args=n.args.posonlyargs+n.args.args
            out["api:"+k]=[type(n).__name__,[ast.dump(a) for a in args],len(n.args.posonlyargs),[ast.dump(a) for a in n.args.kwonlyargs],ast.dump(n.args.vararg) if n.args.vararg else None,ast.dump(n.args.kwarg) if n.args.kwarg else None,ast.dump(n.returns) if n.returns else None,[ast.dump(d) for d in n.decorator_list]]
            for a,d in zip(args[len(args)-len(n.args.defaults):],n.args.defaults):out["default:"+k+"."+a.arg]=ast.dump(d)
            for call in ast.walk(n):
                if not isinstance(call,ast.Call) or len(call.args)!=2:
                    continue
                name=call.func.attr if isinstance(call.func,ast.Attribute) else getattr(call.func,"id",None)
                key=call.args[0]
                if name in ("get","getenv") and isinstance(key,ast.Constant) and isinstance(key.value,str):
                    out.setdefault("default:"+k+"."+key.value,[]).append(ast.dump(call.args[1]))
            for a,d in zip(n.args.kwonlyargs,n.args.kw_defaults):
                if d:out["default:"+k+"."+a.arg]=ast.dump(d)
        elif isinstance(n,ast.ClassDef) and not n.name.startswith("_"):
            out["api:"+prefix+n.name]=[ast.dump(b) for b in n.bases]
            sig(n,prefix+n.name+".")
        elif isinstance(n,(ast.Assign,ast.AnnAssign)):
            for name in n.targets if isinstance(n,ast.Assign) else [n.target]:
                if isinstance(name,ast.Name) and (name.id.startswith("DEFAULT_") or name.id.endswith("_DEFAULT") or (sys.argv[1]=="config" and name.id.isupper())) and n.value:
                    out["default:"+prefix+name.id]=ast.dump(n.value)
sig(ast.parse(sys.stdin.read()))
print(json.dumps(out))`;
function tsSurface(file: string, text: string): Values {
  const ts: typeof tsApi = createRequire(import.meta.url)('typescript');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if ((source as typeof source & { parseDiagnostics?: unknown[] }).parseDiagnostics?.length)
    throw new Error('unparsed source');
  const result: Values = Object.create(null);
  const print = ts.createPrinter({ removeComments: true });
  const norm = (n: tsApi.Node | undefined) =>
    n ? print.printNode(ts.EmitHint.Unspecified, n, source) : null;
  function callable(key: string, n: tsApi.SignatureDeclarationBase) {
    const signature = n.parameters.map((p) => [
      norm(p.name),
      norm(p.type),
      !!p.questionToken,
      !!p.dotDotDotToken,
    ]);
    const previous = result['api:' + key] as unknown[] | undefined;
    result['api:' + key] = [
      ...(previous ?? []),
      [signature, norm(n.type), n.typeParameters?.map(norm)],
    ];
    function fallback(node: tsApi.Node) {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
        ts.isPropertyAccessExpression(node.left)
      ) {
        const id = 'default:' + key + '.' + node.left.name.text;
        const values = result[id] as unknown[] | undefined;
        result[id] = [...(values ?? []), norm(node.right)];
      }
      ts.forEachChild(node, fallback);
    }
    ts.forEachChild(n, fallback);
    for (const p of n.parameters)
      if (p.initializer)
        result['default:' + key + '.' + p.name.getText(source)] = norm(p.initializer);
  }
  for (const s of source.statements) {
    const mods = ts.canHaveModifiers(s) ? ts.getModifiers(s) : undefined;
    const published = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        const name = d.name.getText(source);
        if (
          /^(DEFAULT_|default[A-Z])|_DEFAULT$/.test(name) ||
          (published &&
            d.initializer &&
            (ts.isLiteralExpression(d.initializer) ||
              (/(?:^|[/.])(?:config|settings|defaults)[./]/i.test(file) &&
                ts.isObjectLiteralExpression(d.initializer))))
        )
          result['default:' + name] = norm(d.initializer);
        if (!published) continue;
        if (
          d.initializer &&
          (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
        )
          callable(name, d.initializer);
        else result['api:' + name] = [norm(d.type), s.declarationList.flags & ts.NodeFlags.Const];
      }
      continue;
    }
    if (!published) {
      if (
        ts.isExpressionStatement(s) &&
        ts.isBinaryExpression(s.expression) &&
        /^(?:module\.exports|exports)(?:[.[]|$)/.test(s.expression.left.getText(source))
      )
        result['api:' + s.expression.left.getText(source)] = norm(s.expression.right);
      if (ts.isExportDeclaration(s) || ts.isExportAssignment(s))
        result[
          'api:' + (ts.isExportAssignment(s) ? 'default' : (s.exportClause?.getText(source) ?? '*'))
        ] = norm(s);
      continue;
    }
    const name =
      ts.getNameOfDeclaration(s as unknown as tsApi.Declaration)?.getText(source) ?? 'default';
    if (ts.isFunctionDeclaration(s)) callable(name, s);
    else if (ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s)) {
      result['api:' + name] = [s.kind, s.heritageClauses?.map(norm), s.typeParameters?.map(norm)];
      for (const m of s.members) {
        if (
          (ts.canHaveModifiers(m) &&
            ts.getModifiers(m)?.some((v) => v.kind === ts.SyntaxKind.PrivateKeyword)) ||
          (m.name && ts.isPrivateIdentifier(m.name))
        )
          continue;
        const key = name + '.' + (m.name?.getText(source) ?? 'constructor');
        if (
          ts.isMethodDeclaration(m) ||
          ts.isMethodSignature(m) ||
          ts.isConstructorDeclaration(m) ||
          ts.isGetAccessor(m) ||
          ts.isSetAccessor(m)
        )
          callable(key, m);
        else {
          result['api:' + key] = norm(m);
          if (ts.isInterfaceDeclaration(s) && ts.isPropertySignature(m) && !m.questionToken)
            result['required:' + key] = true;
        }
      }
    } else result['api:' + name] = norm(s);
  }
  return result;
}
function compareDocuments(
  a: unknown,
  b: unknown,
  path: string,
  kind: 'schema' | 'config',
  out: string[],
) {
  if (canonical(a) === canonical(b)) return;
  if (obj(a) && obj(b)) {
    for (const key of Object.keys(a)) {
      if (kind === 'schema' && ['description', 'examples', '$comment', 'title'].includes(key))
        continue;
      const p = path + '/' + ptr(key);
      if (!Object.hasOwn(b, key)) out.push(kind + ':' + p);
      else if (
        kind === 'schema' &&
        key === 'required' &&
        Array.isArray(a[key]) &&
        Array.isArray(b[key])
      ) {
        if (b[key].some((item) => !(a[key] as unknown[]).includes(item))) out.push(kind + ':' + p);
      } else if (
        kind === 'schema' &&
        key === 'enum' &&
        Array.isArray(a[key]) &&
        Array.isArray(b[key])
      ) {
        if (a[key].some((item) => !(b[key] as unknown[]).includes(item))) out.push(kind + ':' + p);
      } else compareDocuments(a[key], b[key], p, kind, out);
    }
    for (const key of Object.keys(b))
      if (
        !Object.hasOwn(a, key) &&
        (kind === 'config' ||
          [
            'required',
            'type',
            'const',
            'enum',
            'additionalProperties',
            'minimum',
            'maximum',
            'exclusiveMinimum',
            'exclusiveMaximum',
            'multipleOf',
            'minItems',
            'maxItems',
            'uniqueItems',
            'minProperties',
            'maxProperties',
            'dependentRequired',
            'dependencies',
            'propertyNames',
            'patternProperties',
            'not',
            'if',
            'then',
            'else',
            'format',
            'readOnly',
            'writeOnly',
            'security',
            'items',
            'unevaluatedProperties',
            'pattern',
            'allOf',
            'oneOf',
            'anyOf',
            'minLength',
            'maxLength',
            '$ref',
            'default',
          ].includes(key))
      )
        out.push(kind + ':' + path + '/' + ptr(key));
  } else out.push(kind + ':' + (path || '/'));
}
export function surfaceChanges(repo: string, change: FrozenFile): SurfaceChange[] {
  const { file, oldOid, newOid } = change;
  let schema = /(?:^|\/)(?:schemas?|openapi|swagger)(?:[./_-]|$)|\.schema\./i.test(file);
  const config =
    /(?:^|\/)(?:config(?:uration)?|settings|defaults)(?:[./_-]|$)|(?:^|\/)\.env(?:\.|$)|\.config\./i.test(
      file,
    );
  const source = /\.(?:[cm]?[jt]sx?|py)$/.test(file);
  const sql = /\.sql$/i.test(file);
  const structured = /\.(?:json|ya?ml|toml)$/i.test(file);
  const opaqueApi = /\.(?:go|rs|java|kt|swift|cs|h|hpp|c|cpp|rb|php)$/i.test(file);
  const opaqueSchema = /\.(?:proto|graphql|gql|avsc|prisma)$/i.test(file);
  if (!source && !schema && !config && !sql && !structured && !opaqueApi && !opaqueSchema)
    return [];
  const add = (key: string, detail: string) => ({ file, key, detail });
  try {
    const before = blobText(repo, oldOid),
      after = blobText(repo, newOid);
    if (before === after) return [];
    if (structured && !schema && !config) {
      if (!/(?:["']?)(?:\$schema|openapi|swagger)(?:["']?)\s*:/m.test(before + '\n' + after))
        return [];
      schema = true;
    }
    if (opaqueApi) return [add('api:/', 'source language requires explicit compatibility review')];
    if (sql) {
      const risky = (s: string): string[] =>
        s.match(
          /\b(?:DROP\s+(?:TABLE|COLUMN|INDEX|TYPE|CONSTRAINT|SCHEMA|DATABASE|VIEW|FUNCTION|PROCEDURE|TRIGGER)|ALTER\s+TABLE|TRUNCATE\s+|RENAME\s+(?:COLUMN|TABLE)|DELETE\s+FROM)\b[^;]*/gi,
        ) ?? [];
      return (before && /(?:^|\/)migrations?\//i.test(file)) ||
        risky(after).some((stmt) => !risky(before).includes(stmt)) ||
        (!!before && !after)
        ? [add('schema:migration', 'destructive or altered SQL migration')]
        : [];
    }
    if (source) {
      const extract = (s: string): Values =>
        file.endsWith('.py')
          ? (parseWith(
              py ?? '/usr/bin/python3',
              ['-I', '-S', '-c', pythonApi, config ? 'config' : 'api'],
              s,
            ) as Values)
          : tsSurface(file, s);
      const a = extract(before),
        b = extract(after);
      const keys = Object.keys(a).filter(
        (k) => !Object.hasOwn(b, k) || canonical(a[k]) !== canonical(b[k]),
      );
      for (const k of Object.keys(b))
        if (
          k.startsWith('default:') &&
          !Object.hasOwn(a, k) &&
          before &&
          Object.keys(a).some(
            (old) => old === 'api:' + k.slice(8).split('.').slice(0, -1).join('.'),
          )
        )
          keys.push(k);
      for (const k of Object.keys(b))
        if (
          k.startsWith('required:') &&
          !Object.hasOwn(a, k) &&
          Object.hasOwn(a, 'api:' + k.slice(9).split('.')[0])
        )
          keys.push(k);
      return keys.map((k) =>
        add(
          k,
          k.startsWith('default:')
            ? 'public default changed'
            : 'public API removed or signature changed',
        ),
      );
    }
    if (!before) return [];
    if (!after)
      return [
        add((schema || opaqueSchema ? 'schema' : 'config') + ':/', 'existing surface removed'),
      ];
    if (/\.(json|ya?ml|toml)$/i.test(file)) {
      const keys: string[] = [];
      compareDocuments(
        parseStructured(file, before),
        parseStructured(file, after),
        '',
        schema ? 'schema' : 'config',
        keys,
      );
      return [...new Set(keys)].map((k) => add(k, 'existing contract or configuration changed'));
    }
    return [
      add(
        (config ? 'config' : 'schema') + ':/',
        'opaque surface changed; explicit compatibility decision required',
      ),
    ];
  } catch {
    return [
      add('unparsed:/', 'surface could not be inspected; explicit compatibility decision required'),
    ];
  }
}
