import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { resolve, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Core } from '../core/core.js';
import { Contexts, currentValue, dependenciesOf, type Memory } from '../knowledge/context.js';
import {
  expiryFrom,
  transition,
  TerminalKnowledge,
  type KnowledgeOp,
} from '../domain/knowledge.js';
import { scan } from '../domain/secrets.js';
import { writeTombstone } from '../store/tombstones.js';
import { hash } from '../domain/hash.js';
import { Experiences, type Experience } from '../knowledge/experience.js';
import type { DriverFactory } from '../agents/types.js';
import type { AuthorRole, Effect, MemorySource, Pipeline, Task } from '../domain/types.js';
import { ApiError, type Identity, type Principal, type MemoryJob, type Project } from './types.js';
import { projectAccess, owner } from './auth.js';
import { identityOf } from './permissions.js';
import { Store } from '../store/store.js';

const authorRoleOf = (identity: Identity): AuthorRole =>
  identity === 'memory_reader' ? 'external_agent' : identity;

export const retention =
  '删除清理 Baton 管理的正文、索引、上下文与执行账本副本。原仓库文件、生成代码、原生/供应商会话、外部备份及物理介质残留不自动删除；受影响执行停止后必须使用新会话。';
const knowledgeOp = (operation: MemoryJob['operation']): KnowledgeOp =>
  operation === 'deprecate' || operation === 'retire'
    ? 'retire'
    : operation === 'activate' || operation === 'verify'
      ? 'verify'
      : operation === 'delete'
        ? 'delete'
        : 'correct';
export class MemoryAdmin {
  constructor(
    readonly store: Store,
    readonly directory: string,
    readonly drivers: DriverFactory,
  ) {}
  private roles(p: Principal): 'coordinator' | 'developer' | 'reviewer' {
    return p.role === 'owner' || p.role === 'memory_reader' ? 'coordinator' : p.role;
  }
  get(p: Principal, id: string) {
    const note = this.store.get<Memory>('knowledge', id),
      exp = this.store.get<Experience>('experiences', id);
    const e = note ?? exp;
    if (!e) throw new ApiError(404, 'memory missing');
    projectAccess(p, e.projectId);
    if (p.taskIds && exp && !p.taskIds.includes(exp.taskId))
      throw new ApiError(403, 'memory access denied');
    if (
      p.role !== 'owner' &&
      (note
        ? !note.roles.includes(this.roles(p)) || note.status !== 'active'
        : p.role === 'reviewer' || exp!.state !== 'active')
    )
      throw new ApiError(403, 'memory access denied');
    if (p.role !== 'owner' && note) {
      try {
        if (
          hash(readFileSync(note.source)) !== note.sourceHash ||
          (note.originalSource && hash(readFileSync(note.originalSource)) !== note.sourceHash) ||
          (note.dependency && hash(readFileSync(note.dependency.path)) !== note.dependency.hash)
        )
          throw new Error('stale');
      } catch {
        throw new ApiError(409, 'memory source is stale');
      }
    }
    if (p.role !== 'owner' && exp) {
      const project = this.store.get<Project>('projects', exp.projectId)!;
      const d = this.drivers(project.workflow.developer);
      try {
        if (
          !new Experiences(new Core(this.store, d))
            .retrieve(exp.taskId, exp.environment)
            .some((e) => e.id === id)
        )
          throw new ApiError(409, 'experience evidence is stale');
      } finally {
        d.close();
      }
    }
    return { table: note ? ('knowledge' as const) : ('experiences' as const), entry: e, retention };
  }
  list(p: Principal, projectId: string) {
    projectAccess(p, projectId);
    return [...this.store.all<Memory>('knowledge'), ...this.store.all<Experience>('experiences')]
      .filter((e) => e.projectId === projectId)
      .flatMap((e) => {
        try {
          return [this.get(p, e.id)];
        } catch {
          return [];
        }
      });
  }
  /** Refuses credential-like content as a whole and records only the categories (R16.7). */
  private refuseSecrets(p: Principal, projectId: string, content: string) {
    const categories = scan(content);
    if (!categories.length) return;
    this.store.tx(() =>
      this.store.sql(
        'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
        'memory.rejected_secret:' + randomUUID(),
        projectId,
        null,
        'memory.rejected_secret',
        JSON.stringify({ projectId, via: p.role, categories, at: Date.now() }),
      ),
    );
    throw new ApiError(400, 'content contains credential-like data: ' + categories.join(', '));
  }
  create(
    p: Principal,
    projectId: string,
    content: string,
    roles: Memory['roles'],
    proposed = false,
    options: { sourceRefs?: unknown; validDays?: unknown } = {},
  ) {
    projectAccess(p, projectId);
    if (!proposed) owner(p);
    const sourceRefs = options.sourceRefs;
    if (
      proposed &&
      (!Array.isArray(sourceRefs) ||
        !sourceRefs.length ||
        sourceRefs.some((r) => typeof r !== 'string' || !r.trim() || r.length > 1000))
    )
      throw new ApiError(400, 'a proposal needs at least one source reference');
    let expiresAt: number | null = null;
    if (options.validDays !== undefined)
      try {
        expiresAt = expiryFrom(Date.now(), Number(options.validDays));
      } catch {
        throw new ApiError(400, 'validDays must be 1-365');
      }
    if (
      typeof content !== 'string' ||
      !content.trim() ||
      content.length > 100000 ||
      !Array.isArray(roles) ||
      !roles.length ||
      roles.some((r) => !['coordinator', 'developer', 'reviewer'].includes(r))
    )
      throw new ApiError(400, 'invalid memory');
    this.refuseSecrets(p, projectId, content);
    const id = randomUUID(),
      base = resolve(this.directory, 'memory');
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const source = resolve(base, id + '.txt');
    writeFileSync(source, content, { mode: 0o600 });
    const now = Date.now();
    const sourceHash = hash(content);
    const sources: MemorySource[] = proposed
      ? (sourceRefs as string[]).map((ref) => ({
          type: 'proposal',
          ref,
          spanHash: sourceHash,
          at: now,
          authorRole: authorRoleOf(identityOf(p)),
          stance: 'assessment',
        }))
      : [
          {
            type: 'user_rule',
            ref: source,
            spanHash: sourceHash,
            at: now,
            authorRole: 'user',
            stance: 'fact',
          },
        ];
    const m: Memory = {
      id,
      projectId,
      roles: proposed ? ['coordinator'] : roles,
      kind: proposed ? 'agent-proposal' : 'user-rule',
      source,
      sourceHash,
      content,
      status: proposed ? 'proposed' : 'active',
      createdAt: now,
      expiresAt,
      sources,
      ...(expiresAt ? { validDays: Number(options.validDays) } : {}),
      ...(proposed ? { sourceRefs: sourceRefs as string[] } : {}),
      statusHistory: proposed
        ? []
        : [
            {
              from: 'proposed',
              to: 'active',
              at: now,
              by: p.id,
              via: p.role,
              reason: 'user rule',
            },
          ],
    };
    this.store.tx(() => {
      this.store.put('knowledge', id, m);
      // Proposals are not active: they stay out of the index until verified.
      if (m.status === 'active')
        this.store.db
          .prepare('INSERT INTO knowledge_index VALUES (?,?,?)')
          .run(id, projectId, content);
    });
    return { id, status: m.status };
  }
  search(p: Principal, task: Task, query: string) {
    projectAccess(p, task.projectId);
    const project = this.store.get<Project>('projects', task.projectId)!;
    const d = this.drivers(project.workflow.developer);
    try {
      const core = new Core(this.store, d),
        ctx = new Contexts(core);
      const visible = ctx.search(
        { projectId: task.projectId, taskId: task.id, role: this.roles(p) },
        '',
      );
      const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
      const fts = new Set<string>();
      if (words.length) {
        const expression = words.map((w) => '"' + w.replaceAll('"', '""') + '"').join(' AND ');
        for (const row of this.store.db
          .prepare(
            'SELECT id FROM knowledge_index WHERE knowledge_index MATCH ? AND project_id=? LIMIT 1000',
          )
          .all(expression, task.projectId))
          fts.add(String(row.id));
      }
      return visible
        .filter(
          (m) =>
            !words.length ||
            words.every((w) =>
              (m.content + ' ' + (m.originalSource ?? m.source)).toLocaleLowerCase().includes(w),
            ) ||
            fts.has(m.id),
        )
        .map((m) => ({
          id: m.id,
          kind: m.kind,
          content: m.content,
          source: m.originalSource ?? m.source,
          sourceHash: m.sourceHash,
          status: m.status,
        }));
    } finally {
      d.close();
    }
  }
  change(p: Principal, id: string, operation: MemoryJob['operation'], content?: string) {
    owner(p);
    const { table, entry } = this.get(p, id);
    if (!['correct', 'deprecate', 'retire', 'verify', 'delete', 'activate'].includes(operation))
      throw new ApiError(400, 'invalid memory operation');
    if (operation === 'correct' && (!content?.trim() || content.length > 100000))
      throw new ApiError(400, 'replacement content required');
    if (operation === 'correct') this.refuseSecrets(p, entry.projectId, content!);
    if (table === 'knowledge')
      try {
        transition((entry as Memory).status, knowledgeOp(operation));
      } catch (e) {
        if (e instanceof TerminalKnowledge) throw new ApiError(409, e.message);
        throw new ApiError(400, e instanceof Error ? e.message : 'invalid transition');
      }
    if (
      (operation === 'activate' || operation === 'verify') &&
      (table !== 'knowledge' ||
        !['proposed', 'invalid', 'expired'].includes((entry as Memory).status))
    )
      throw new ApiError(
        400,
        'only note proposals can be accepted here; experiences require verified evidence',
      );
    if (
      this.store
        .all<MemoryJob>('memory_jobs')
        .some((j) => j.entryId === id && j.status === 'pending')
    )
      throw new ApiError(409, 'memory change already pending');
    const affected = this.store
      .all<Task>('tasks')
      .filter((t) => t.projectId === entry.projectId)
      .map((t) => t.id);
    const j: MemoryJob = {
      id: randomUUID(),
      projectId: entry.projectId,
      entryId: id,
      table,
      operation,
      content,
      status: 'pending',
      affected,
      createdAt: Date.now(),
    };
    this.store.tx(() => this.store.put('memory_jobs', j.id, j));
    this.drain();
    return { job: this.store.get<MemoryJob>('memory_jobs', j.id), retention };
  }
  drain() {
    for (const j of this.store
      .all<MemoryJob>('memory_jobs')
      .filter((j) => j.status === 'pending')) {
      const project = this.store.get<Project>('projects', j.projectId)!;
      const d = this.drivers(project.workflow.developer),
        core = new Core(this.store, d);
      try {
        core.recover();
        const active = j.affected
          .map((id) => core.task(id))
          .filter((t) => t.activeRun || this.store.get<Pipeline>('pipelines', t.id)?.runId);
        for (const t of active)
          if (!['FAILED', 'CANCELLED', 'DONE'].includes(t.status) && !t.stopRequested)
            core.ask(
              t.id,
              'Project knowledge changed; discard the old session and rebuild context before continuing.',
              'blocker',
            );
        core.step();
        if (j.affected.some((id) => core.task(id).activeRun)) continue;
        const native = resolve(this.directory, 'native/native.sqlite');
        if (existsSync(native)) {
          const db = new DatabaseSync(native);
          try {
            db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
            for (const row of db.prepare('SELECT id,doc FROM jobs').all()) {
              const job = JSON.parse(String(row.doc));
              if (!j.affected.includes(job.taskId)) continue;
              if (job.state !== 'stopped' || !job.cleanup?.quiescent)
                throw new Error('native stop proof unavailable');
              job.prompt = '[context withdrawn after memory change]';
              delete job.answer;
              job.contextWithdrawn = true;
              db.prepare('UPDATE jobs SET doc=? WHERE id=?').run(JSON.stringify(job), row.id);
            }
            db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
          } finally {
            db.close();
          }
        }
        this.store.tx(() => {
          this.store.db.exec('PRAGMA secure_delete=ON');
          const e = this.store.get<Memory & Experience>(j.table, j.entryId)!;
          if (j.table === 'knowledge') {
            const base = resolve(this.directory, 'memory');
            mkdirSync(base, { recursive: true, mode: 0o700 });
            const managed =
              existsSync(e.source) &&
              !relative(realpathSync(base), realpathSync(e.source)).startsWith('..');
            const now = Date.now();
            const from = e.status;
            const to = transition(from, knowledgeOp(j.operation));
            if (to === 'deleted' || to === 'retired')
              writeTombstone(this.store.path, {
                entity: 'knowledge',
                id: e.id,
                status: to,
                origin: 'user',
                at: now,
              });
            if (j.operation === 'delete') {
              if (managed) unlinkSync(e.source);
              e.content = '';
              e.source = '';
              delete (e as Memory).dependency;
              delete (e as Memory).dependencies;
              delete e.originalSource;
            } else if (j.operation === 'correct') {
              if (!managed) {
                e.originalSource = undefined;
                e.source = resolve(base, e.id + '.txt');
              }
              writeFileSync(e.source, j.content!, { mode: 0o600 });
              e.content = j.content!;
              e.sourceHash = hash(e.content);
              delete e.originalSource;
            } else if (to === 'active') {
              // Verification re-baselines every dependency to its present value (R7.9).
              const m = e as Memory & { validDays?: number };
              const deps = (m.dependencies ?? []).map((d) => ({
                ...d,
                value: currentValue(this.store, d) ?? d.value,
              }));
              m.dependencies = deps;
              if (m.dependency)
                m.dependency = {
                  path: m.dependency.path,
                  hash:
                    currentValue(this.store, {
                      kind: 'doc_hash',
                      ref: m.dependency.path,
                      value: '',
                    }) ?? m.dependency.hash,
                };
              if (m.source && existsSync(m.source)) {
                m.content = readFileSync(m.source, 'utf8');
                m.sourceHash = hash(m.content);
              }
              m.expiresAt = m.validDays ? expiryFrom(now, m.validDays) : null;
              (m.validations ??= []).push({
                by: 'owner',
                at: now,
                dependencies: dependenciesOf(m),
              });
            }
            e.status = to;
            ((e as Memory).statusHistory ??= []).push({
              from,
              to,
              at: now,
              by: 'owner',
              via: 'memory_change',
              reason: j.operation,
            });
            this.store.db.prepare('DELETE FROM knowledge_index WHERE id=?').run(e.id);
            if (e.status === 'active')
              this.store.db
                .prepare('INSERT INTO knowledge_index VALUES (?,?,?)')
                .run(e.id, e.projectId, e.content);
          } else {
            e.state =
              j.operation === 'delete'
                ? 'deleted'
                : j.operation === 'deprecate'
                  ? 'deprecated'
                  : 'proposed';
            e.content = j.operation === 'delete' ? '' : (j.content ?? e.content);
            delete e.validation;
          }
          this.store.put(j.table, e.id, e);
          for (const s of this.store.all<{ id: string; projectId: string }>('contexts'))
            if (s.projectId === j.projectId)
              this.store.db.prepare('DELETE FROM contexts WHERE id=?').run(s.id);
          for (const e of this.store.all<Effect>('effects'))
            if (j.affected.includes(e.taskId) && e.kind === 'launch') {
              e.payload.context = '[context withdrawn after memory change]';
              this.store.put('effects', e.key, e);
            }
          for (const id of j.affected) {
            const pipeline = this.store.get<Pipeline>('pipelines', id);
            const task = core.task(id);
            if (
              pipeline &&
              !['DONE', 'FAILED', 'CANCELLED'].includes(task.status) &&
              ['develop', 'review'].includes(pipeline.stage)
            ) {
              pipeline.runId = null;
              pipeline.reviewWorkspace = null;
              pipeline.snapshotHash = null;
              this.store.put('pipelines', id, pipeline);
            }
          }
          j.status = 'done';
          delete j.content;
          this.store.put('memory_jobs', j.id, j);
        });
        this.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } finally {
        d.close();
      }
    }
  }
}
