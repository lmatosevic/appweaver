import { MAINTENANCE_JOB, MaintenanceJob } from '@appweaver/common';
import { define, injectAll } from '../context';

/**
 * Registers a maintenance job, run once per cluster on its schedule by the `MaintenanceService`, and by
 * `weaver run maintenance <name>`.
 *
 * @example
 * defineMaintenanceJob({
 *   name: 'expiredInvites',
 *   schedule: '1h',
 *   run: async ({ batchSize, now }) => deleteExpiredInvites(now, batchSize)
 * });
 *
 * @param {MaintenanceJob} job - The job.
 * @return {MaintenanceJob} The job.
 */
export function defineMaintenanceJob(job: MaintenanceJob): MaintenanceJob {
  define(job, MAINTENANCE_JOB, 'append');
  return job;
}

/**
 * The maintenance jobs, by their name.
 *
 * @return {MaintenanceJob[]} The jobs, sorted by name.
 */
export function maintenanceJobs(): MaintenanceJob[] {
  return injectAll<MaintenanceJob>(MAINTENANCE_JOB).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
}
