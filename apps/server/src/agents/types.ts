import type { Job } from './native-driver.js';
import type { Driver } from '../domain/types.js';
export interface RunDriver extends Driver {
  /** True for drivers that run a real harness; fake and scripted drivers leave it unset. */
  readonly real?: boolean;
  job(id: string): Job | undefined;
  /** Queues a correction into the live reviewer session; throws when it cannot be accepted. */
  correct?(runId: string, id: string, text: string): void;
  /** Ends a reviewer session that is waiting for another round. */
  closeInput?(runId: string): void;
  ensureSupervisors?(): void;
  close(): void;
}
export type DriverFactory = (integrationId: string) => RunDriver;
