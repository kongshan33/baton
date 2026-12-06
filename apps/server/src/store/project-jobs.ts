import type { Store } from './store.js';

/** Publish the latest saved state at most once per second, including across a service restart. */
export function publishJobProgress(store: Store, jobId: string, at: number) {
  const row = store.db
    .prepare('SELECT project_id,kind,state,progress,error FROM project_jobs WHERE id=?')
    .get(jobId);
  if (!row) return;
  const progress = JSON.parse(String(row.progress));
  if (typeof progress.lastEventAt === 'number' && at - progress.lastEventAt < 1000) return;
  delete progress.lastEventAt;
  store.tx(() => {
    store.sql(
      "UPDATE project_jobs SET progress=json_set(progress,'$.lastEventAt',?) WHERE id=?",
      at,
      jobId,
    );
    store.sql(
      "INSERT INTO feed(source,project_id,kind,doc) VALUES(?,?,'project_job.progress',?)",
      'project-job:' + jobId + ':' + at,
      row.project_id,
      JSON.stringify({
        jobId,
        projectId: row.project_id,
        kind: row.kind,
        state: row.state,
        error: row.error,
        progress,
        at,
      }),
    );
  });
}
