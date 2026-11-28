import { readFileSync, realpathSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Core } from '../core/core.js';
import {
  Conflict,
  type Effect,
  type Candidate,
  type CheckRun,
  type MemorySource,
  type Review,
} from '../domain/types.js';
import { hash } from '../domain/hash.js';
export interface Experience {
  id: string;
  projectId: string;
  taskId: string;
  content: string;
  state: 'proposed' | 'active' | 'superseded' | 'deprecated' | 'deleted';
  environment: string;
  dependency: { path: string; hash: string } | null;
  beforeCheck: string | null;
  afterCheck: string | null;
  reviewId: string | null;
  supersedes: string | null;
  createdAt: number;
  /** Provenance tags for role-filtered memory retrieval (R32.5, task 35.1). */
  sources?: MemorySource[];
  validation?: {
    kind: 'check_transition';
    beforeCandidate: string;
    afterCandidate: string;
    definitionHash: string;
    reviewId: string;
    environment: string;
  };
}
export class Experiences {
  constructor(readonly core: Core) {}
  propose(
    taskId: string,
    content: string,
    environment: string,
    sources: {
      beforeCheck?: string;
      afterCheck?: string;
      reviewId?: string;
      dependency?: string;
      supersedes?: string;
    } = {},
  ) {
    const task = this.core.task(taskId);
    if (!content.trim() || !environment.trim())
      throw new Conflict('experience content and environment required');
    let dependency: Experience['dependency'] = null;
    if (sources.dependency) {
      const path = realpathSync(resolve(task.workspace, sources.dependency));
      if (relative(task.workspace, path).startsWith('..'))
        throw new Conflict('dependency outside task workspace');
      dependency = { path, hash: hash(readFileSync(path)) };
    }
    const createdAt = this.core.now();
    const e: Experience = {
      id: randomUUID(),
      projectId: task.projectId,
      taskId,
      content,
      environment,
      dependency,
      state: 'proposed',
      beforeCheck: sources.beforeCheck ?? null,
      afterCheck: sources.afterCheck ?? null,
      reviewId: sources.reviewId ?? null,
      supersedes: sources.supersedes ?? null,
      createdAt,
      sources: [
        {
          type: 'experience',
          ref: `task:${taskId}`,
          at: createdAt,
          authorRole: 'developer',
          stance: 'fact',
        },
      ],
    };
    this.core.store.tx(() => this.core.store.put('experiences', e.id, e));
    return e;
  }
  private valid(e: Experience) {
    try {
      const before = this.core.store.get<CheckRun>('checks', e.beforeCheck ?? '');
      const after = this.core.store.get<CheckRun>('checks', e.afterCheck ?? '');
      const review = this.core.store.get<Review>('reviews', e.reviewId ?? '');
      const candidate = after && this.core.store.get<Candidate>('candidates', after.candidateId);
      const launch =
        candidate?.writerRunId &&
        this.core.store.get<Effect>('effects', 'launch:' + candidate.writerRunId);
      const environment =
        launch && (launch.payload.driverConfig as { fingerprint?: string })?.fingerprint;
      return (
        e.environment === environment &&
        !!before &&
        !!after &&
        before.taskId === e.taskId &&
        after.taskId === e.taskId &&
        !before.passed &&
        !before.error &&
        after.passed &&
        before.definitionHash === after.definitionHash &&
        before.candidateId !== after.candidateId &&
        review?.valid &&
        review.independent &&
        review.taskId === e.taskId &&
        review.candidateId === after.candidateId &&
        review.output?.verdict === 'pass' &&
        (!e.dependency || hash(readFileSync(e.dependency.path)) === e.dependency.hash)
      );
    } catch {
      return false;
    }
  }
  activate(id: string) {
    return this.core.store.tx(() => {
      const e = this.core.store.get<Experience>('experiences', id);
      if (!e || e.state !== 'proposed' || !this.valid(e))
        throw new Conflict('verified source chain required; proposal retained');
      if (e.supersedes) {
        const old = this.core.store.get<Experience>('experiences', e.supersedes);
        if (
          !old ||
          old.projectId !== e.projectId ||
          old.environment !== e.environment ||
          old.state !== 'active'
        )
          throw new Conflict('replacement scope mismatch');
        old.state = 'superseded';
        this.core.store.put('experiences', old.id, old);
      }
      e.state = 'active';
      const before = this.core.store.get<CheckRun>('checks', e.beforeCheck!)!;
      const after = this.core.store.get<CheckRun>('checks', e.afterCheck!)!;
      e.validation = {
        kind: 'check_transition',
        beforeCandidate: before.candidateId,
        afterCandidate: after.candidateId,
        definitionHash: after.definitionHash,
        reviewId: e.reviewId!,
        environment: e.environment,
      };
      this.core.store.put('experiences', id, e);
      return e;
    });
  }
  retrieve(taskId: string, environment: string) {
    const t = this.core.task(taskId);
    return this.core.store
      .all<Experience>('experiences')
      .filter(
        (e) =>
          e.projectId === t.projectId &&
          e.environment === environment &&
          e.state === 'active' &&
          this.valid(e),
      );
  }
}
