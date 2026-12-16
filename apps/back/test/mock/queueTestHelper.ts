/**
 * Queue test utilities for E2E tests with real PgBoss queue.
 * Provides helpers to wait for job completion and verify job states.
 */
import { DataSource } from 'typeorm';
import { QueueName } from '@infra/queue/queue';

export interface PgBossJobRow {
  id: string;
  name: string;
  data: Record<string, unknown>;
  state: 'created' | 'retry' | 'active' | 'completed' | 'expired' | 'cancelled' | 'failed';
  output?: Record<string, unknown>;
  completed_on?: Date;
}

export interface JobCompletionResult {
  status: 'completed' | 'failed' | 'timeout';
  job?: PgBossJobRow;
}

/**
 * Wait for a specific condition with polling.
 */
export async function waitFor(
  predicate: () => Promise<boolean>,
  options: { timeoutMs?: number; pollIntervalMs?: number; message?: string } = {},
): Promise<void> {
  const { timeoutMs = 30000, pollIntervalMs = 100, message = 'Condition not met' } = options;
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    if (await predicate()) {
      return;
    }
    await sleep(pollIntervalMs);
  }

  throw new Error(`Timeout: ${message} (waited ${timeoutMs}ms)`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Query pg-boss job table directly for test inspection.
 * This allows us to check job states without consuming jobs.
 */
export async function getJobsForDepot(
  dataSource: DataSource,
  queueName: QueueName,
  depotId: string,
): Promise<PgBossJobRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const result = await dataSource.query(
    `SELECT id, name, data, state, output, completed_on 
     FROM pgboss.job 
     WHERE name = $1 AND data->>'depotId' = $2
     ORDER BY created_on DESC`,
    [queueName, depotId],
  );
  return result as PgBossJobRow[];
}

/**
 * Get all jobs in a queue for inspection.
 */
export async function getAllJobsInQueue(dataSource: DataSource, queueName: QueueName): Promise<PgBossJobRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const result = await dataSource.query(
    `SELECT id, name, data, state, output, completed_on 
     FROM pgboss.job 
     WHERE name = $1
     ORDER BY created_on DESC`,
    [queueName],
  );
  return result as PgBossJobRow[];
}

/**
 * Wait for a job matching the given depotId to reach a terminal state (completed or failed).
 */
export async function waitForJobCompletion(
  dataSource: DataSource,
  queueName: QueueName,
  depotId: string,
  options: { timeoutMs?: number; pollIntervalMs?: number; onRetry?: () => void } = {},
): Promise<JobCompletionResult> {
  const { timeoutMs = 30000, pollIntervalMs = 25 } = options;
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    const jobs = await getJobsForDepot(dataSource, queueName, depotId);

    for (const job of jobs) {
      if (job.state === 'completed') {
        return { status: 'completed', job };
      }
      if (job.state === 'failed') {
        return { status: 'failed', job };
      }
      if (job.state === 'retry') {
        options.onRetry?.();
      }
    }

    await sleep(pollIntervalMs);
  }

  return { status: 'timeout' };
}

export async function waitForAllJobsToSettle(dataSource: DataSource): Promise<void> {
  // Check all queues together, excluding upload expiry checks scheduled for later.
  await waitFor(
    async () => {
      const pending = await dataSource.query<{ id: string }[]>(
        `SELECT id FROM pgboss.job
         WHERE name = ANY($1) AND state IN ('created', 'retry', 'active')
           AND NOT (name = $2 AND state = 'created' AND start_after > now())
         LIMIT 1`,
        [Object.values(QueueName), QueueName.cleanup_depot_upload],
      );
      return pending.length === 0;
    },
    { timeoutMs: 10000, pollIntervalMs: 25, message: 'Waiting for application jobs to settle' },
  );
}

/**
 * Count jobs in a specific state for a queue.
 */
export async function countJobsInState(
  dataSource: DataSource,
  queueName: QueueName,
  state: 'created' | 'retry' | 'active' | 'completed' | 'failed',
): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const result = await dataSource.query(
    `SELECT COUNT(*) as count 
     FROM pgboss.job 
     WHERE name = $1 AND state = $2`,
    [queueName, state],
  );
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access
  return parseInt(result[0]?.count ?? '0', 10);
}
