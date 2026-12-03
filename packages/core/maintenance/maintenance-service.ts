import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  LockError,
  LIFECYCLE,
  MaintenanceJob,
  Memory,
  OnDestroy,
  OnReady,
  parseDurationMs,
  Scheduler
} from '@appweaver/common';
import { inject } from '../context';
import { maintenanceJobs } from './define-maintenance-job';
import { maintenanceConfig } from './maintenance-config';

const logger = createLogger('maintenance');

/** The outcome of a run of a job. */
export type MaintenanceRunResult = {
  job: string;
  /** Whether the job ran, `false` when another instance held its lock */
  ran: boolean;
  /** The number of records it removed */
  removed: number;
  /** How long it ran, in milliseconds */
  duration: number;
};

/**
 * Runs the maintenance jobs on their schedule once the application is ready: on a timer for an interval, as a job of
 * the `Scheduler` for a cron expression. A run takes a lock of the `Memory` provider, so with `redis` one instance of
 * a cluster runs a job at a time, the others skipping it.
 */
export class MaintenanceService implements OnReady, OnDestroy {
  static [LIFECYCLE] = true;

  private readonly _timers: NodeJS.Timeout[] = [];
  private readonly _schedulerJobs: string[] = [];

  public onReady(): void {
    this.stop();
    if (!maintenanceConfig.ENABLED) {
      return;
    }
    for (const job of this.activeJobs()) {
      this.schedule(job);
    }
  }

  public async onDestroy(): Promise<void> {
    this.stop();
    const scheduler = inject(Scheduler, false);
    for (const id of this._schedulerJobs.splice(0)) {
      await scheduler?.removeJob(id);
    }
  }

  /**
   * The jobs that apply to the application and are not turned off by `maintenance.jobs.<name>.enabled`.
   *
   * @return {MaintenanceJob[]} The jobs, sorted by name.
   */
  public activeJobs(): MaintenanceJob[] {
    return maintenanceJobs().filter(
      (job) =>
        maintenanceConfig.JOBS[job.name]?.enabled !== false &&
        (job.applies?.() ?? true)
    );
  }

  /**
   * Runs a job now, unless another instance runs it.
   *
   * @param {string} name - The name of the job.
   * @param {Date} [now=new Date()] - The time of the run.
   * @return {Promise<MaintenanceRunResult>} The outcome of the run.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a job that does not exist.
   */
  public async run(
    name: string,
    now: Date = new Date()
  ): Promise<MaintenanceRunResult> {
    const job = maintenanceJobs().find((candidate) => candidate.name === name);
    if (!job) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `No maintenance job ${name}, one of ${maintenanceJobs()
          .map((candidate) => candidate.name)
          .join(', ')}`
      );
    }

    const lock = await this.lock(job);
    if (!lock) {
      logger.debug({ job: job.name }, 'Maintenance job running elsewhere');
      return { job: job.name, ran: false, removed: 0, duration: 0 };
    }

    const started = performance.now();
    try {
      const removed =
        (await job.run({ batchSize: maintenanceConfig.BATCH_SIZE, now })) ?? 0;
      const duration = Math.round(performance.now() - started);
      logger.info({ job: job.name, removed, duration }, 'Maintenance job run');
      return { job: job.name, ran: true, removed, duration };
    } finally {
      await lock.release().catch(() => false);
    }
  }

  /** @internal */
  private schedule(job: MaintenanceJob): void {
    const schedule = maintenanceConfig.JOBS[job.name]?.schedule ?? job.schedule;
    const run = () =>
      void this.run(job.name).catch((error) =>
        logger.error({ job: job.name, err: error }, 'Maintenance job failed')
      );

    const interval = parseDurationMs(schedule);
    if (interval !== undefined) {
      if (interval < 1000) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The schedule of the maintenance job ${job.name} is under a second`
        );
      }
      const timer = setInterval(run, interval);
      timer.unref();
      this._timers.push(timer);
      run();
      return;
    }

    const scheduler = inject(Scheduler, false);
    if (!scheduler) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The maintenance job ${job.name} has the cron schedule '${schedule}', which needs a scheduler (@appweaver/cron)`
      );
    }
    const id = scheduler.addJob({
      name: `maintenance:${job.name}`,
      cronTime: String(schedule),
      onTick: run
    });
    scheduler.startJob(id);
    this._schedulerJobs.push(id);
  }

  /** The lock of a run, `undefined` while another one holds it. @internal */
  private async lock(
    job: MaintenanceJob
  ): Promise<{ release: () => Promise<boolean> } | undefined> {
    const memory = inject(Memory, false);
    if (!memory) {
      return { release: async () => true };
    }
    try {
      return await memory.lock(`maintenance:${job.name}`, {
        expireMs: maintenanceConfig.LOCK_TTL,
        retryCount: 0
      });
    } catch (error) {
      if (error instanceof LockError) {
        return undefined;
      }
      throw error;
    }
  }

  /** @internal */
  private stop(): void {
    for (const timer of this._timers.splice(0)) {
      clearInterval(timer);
    }
  }
}
