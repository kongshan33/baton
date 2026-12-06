import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import type { Store } from '../store/store.js';
import { defaultGitProbeRunner } from './projects.js';
const docs = [
  'AGENTS.md',
  '.github/AGENTS.md',
  'CONTRIBUTING',
  'CONTRIBUTING.md',
  'CONTRIBUTING.rst',
  'CONTRIBUTING.txt',
  '.github/CONTRIBUTING.md',
  'docs/CONTRIBUTING.md',
];
const keys = [
  'type-enum',
  'type-case',
  'scope-enum',
  'subject-case',
  'subject-full-stop',
  'header-max-length',
  'body-max-line-length',
];
const configFile =
  /^(?:\.commitlintrc(?:\.(?:json|yaml|yml|js|cjs|mjs|ts))?|commitlint\.config\.(?:js|cjs|mjs|ts))$/;
type Rule = {
  path: string;
  kind: 'agents_md' | 'contributing' | 'commitlint' | 'recent_subjects';
  sha256: string;
  rules: Record<string, unknown>;
};
function literals(text: string) {
  return [...text.matchAll(/['"]([^'"\n]+)['"]/g)].map((m) => m[1]);
}
export function detectCommitRules(
  files: readonly string[],
  read: (path: string) => string,
  subjects: string[] = [],
) {
  const result: Rule[] = [];
  for (const path of files) {
    if (!docs.includes(path) && !configFile.test(path) && path !== 'package.json') continue;
    const content = read(path);
    let rules: Record<string, unknown> = {},
      kind: Rule['kind'] = 'commitlint';
    if (docs.includes(path)) {
      kind = path.endsWith('AGENTS.md') ? 'agents_md' : 'contributing';
      rules = {
        conventional: /conventional commits?/i.test(content),
        imperative: /imperative|祈使/i.test(content),
        lowercase: /lowercase|小写/i.test(content),
        headerMax:
          Number(
            content.match(/(?:under|most|limit|超过|≤)\s*(\d+)\s*(?:characters?|字符)/i)?.[1],
          ) || null,
      };
    } else if (/\.(?:[cm]?js|ts)$/.test(path)) {
      const literal = content.match(/\bextends\s*:\s*(\[[^\]]*\]|['"][^'"]+['"])/)?.[1] ?? '';
      rules = { extends: literals(literal), hookAuthoritative: true };
    } else {
      let cfg;
      try {
        const parsed = JSON.parse(content);
        cfg = path === 'package.json' ? parsed?.commitlint : parsed;
      } catch {
        /* YAML literal subset below. */
      }
      if (path === 'package.json' && !cfg) continue;
      if (cfg && typeof cfg === 'object') {
        rules = {
          extends: cfg.extends ?? [],
          rules: Object.fromEntries(
            keys.filter((k) => Array.isArray(cfg.rules?.[k])).map((k) => [k, cfg.rules[k]]),
          ),
        };
      } else {
        const lines = content.split(/\r?\n/);
        const value = (key: string) => {
          const pos = lines.findIndex((l) => l.trimStart().startsWith(key + ':'));
          if (pos < 0) return [];
          const line = lines[pos],
            indent = line.length - line.trimStart().length;
          let block = line.slice(line.indexOf(':') + 1);
          for (const next of lines.slice(pos + 1)) {
            if (next.trim() && next.length - next.trimStart().length <= indent) break;
            block += ' ' + next.trim();
          }
          return block.trim();
        };
        rules = {
          extends: value('extends'),
          rules: Object.fromEntries(keys.map((k) => [k, value(k)]).filter(([, v]) => v.length)),
        };
      }
    }
    result.push({
      path,
      kind,
      sha256: hash(content),
      rules: scan(JSON.stringify(rules)).length ? {} : rules,
    });
  }
  const sample = subjects.slice(0, 50),
    matches = sample.flatMap((s) => {
      const m = /^([a-z]+)(?:\(([\w./-]+)\))?!?: (.+)$/.exec(s);
      return m ? [m] : [];
    });
  result.push({
    path: '(recent commits)',
    kind: 'recent_subjects',
    sha256: hash(JSON.stringify(sample)),
    rules: {
      sampleSize: sample.length,
      conventional: sample.length > 0 && matches.length / sample.length >= 0.6,
      types: [...new Set(matches.map((m) => m[1]))],
      scopes: [...new Set(matches.flatMap((m) => (m[2] ? [m[2]] : [])))],
      lowercase: matches.filter((m) => /^[a-z]/.test(m[3])).length,
    },
  });
  return result;
}
export function readBlob(repo: string, revision: string, path: string) {
  const result = defaultGitProbeRunner(repo, ['cat-file', 'blob', revision + ':' + path]);
  if (result.status !== 0) throw new Error('rule_blob_unavailable');
  return result.stdout;
}
export function refreshRules(store: Store, project: string, repo: string, revision: string) {
  if (
    store.db
      .prepare('SELECT 1 FROM project_rules WHERE project_id=? AND path=? AND observed_revision=?')
      .get(project, '(recent commits)', revision)
  )
    return;
  const gitValue = (path: string, args: string[]) => {
    const r = defaultGitProbeRunner(path, args);
    return r.status === 0 ? r.stdout.replace(/\r?\n$/, '') : null;
  };
  const extensions = ['js', 'cjs', 'mjs', 'ts'];
  const names = [
    ...docs,
    'package.json',
    '.commitlintrc',
    ...['json', 'yaml', 'yml', ...extensions].map((ext) => '.commitlintrc.' + ext),
    ...extensions.map((ext) => 'commitlint.config.' + ext),
  ];
  const listing = gitValue(repo, ['ls-tree', '-rz', revision, '--', ...names]);
  if (listing === null) throw new Error('rules_tree_unavailable');
  const files = listing
    .split('\0')
    .filter((s) => /^100(?:644|755) blob /.test(s))
    .map((s) => s.slice(s.indexOf('\t') + 1));
  const subjects = gitValue(repo, ['log', '--no-merges', '-n', '50', '--format=%s', revision]);
  if (subjects === null) throw new Error('rules_history_unavailable');
  const rules = detectCommitRules(
    files,
    (p) => readBlob(repo, revision, p),
    subjects.split('\n').filter(Boolean),
  );
  store.tx(() => {
    store.sql('DELETE FROM project_rules WHERE project_id=?', project);
    for (const r of rules)
      store.sql(
        'INSERT INTO project_rules VALUES(?,?,?,?,?,?)',
        project,
        r.path,
        r.kind,
        r.sha256,
        JSON.stringify({ ...r.rules, commitMessageOnly: true }),
        revision,
      );
    store.sql(
      "INSERT OR IGNORE INTO feed(source,project_id,kind,doc) VALUES(?,?,'project_rules.detected',?)",
      'rules:' + project + ':' + revision,
      project,
      JSON.stringify({ revision, count: rules.length }),
    );
  });
}
