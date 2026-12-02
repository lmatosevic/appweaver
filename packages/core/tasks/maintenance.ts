import { inject } from '../context';
import { maintenanceJobs } from '../maintenance/define-maintenance-job';
import { maintenanceConfig } from '../maintenance/maintenance-config';
import { MaintenanceService } from '../maintenance/maintenance-service';
import { createTask } from '../task/create-task';

/**
 * Runs a maintenance job once, i.e. from a cron job of Kubernetes with `maintenance.enabled` off in the API instances:
 * `weaver run maintenance auditRetention`. Lists the jobs without one.
 */
export default createTask({
  description: 'Runs a maintenance job once, or lists the jobs without one.',
  arguments: {
    job: { description: 'The name of the job, i.e. auditRetention.' }
  },
  run: async ({ args }) => {
    const service = inject(MaintenanceService);
    if (!args.job) {
      const active = new Set(service.activeJobs().map((job) => job.name));
      for (const job of maintenanceJobs()) {
        const schedule =
          maintenanceConfig.JOBS[job.name]?.schedule ?? job.schedule;
        console.log(
          `${job.name} (${active.has(job.name) ? `every ${schedule}` : 'off'})${job.description ? `: ${job.description}` : ''}`
        );
      }
      return 0;
    }

    const result = await service.run(args.job);
    console.log(
      result.ran
        ? `${result.job}: removed ${result.removed} records in ${result.duration} ms`
        : `${result.job}: running in another instance, skipped`
    );
    return 0;
  }
});
