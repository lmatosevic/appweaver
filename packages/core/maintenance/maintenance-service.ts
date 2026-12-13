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
import { inject, runInRootContext } from '../context';
import { maintenanceJobs } from './define-maintenance-job';
import { maintenanceConfig } from './maintenance-config';

const logger = createLogger('maintenance');

/** The longest delay of a timer of Node, 2^31 - 1 ms (24.8 days), a longer one firing at once. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/**
 * How long a run of a cron schedule keeps the other instances, fired by the same tick, from running the job, shorter
 * for a schedule ticking more often (see {@link cronTickGap}).
 */
const CRON_RUN_WINDOW = 30_000;

/** The outcome of a run of a job. */
export type MaintenanceRunResult = {
  job: string;
  /** Whether the job ran, `false` when another instance held its lock or ran it within its schedule */
  ran: boolean;
  /** The number of records it removed */
  removed: number;
  /** How long it ran, in milliseconds */
  duration: number;
};

/**
 * Runs the maintenance jobs on their schedule once the application is ready: on a timer for an interval, as a job of
 * the `Scheduler` for a cron expression. A run takes a lock of the `Memory` provider and records itself there for the
 * interval of its schedule (30 seconds for a cron expression, less for one ticking more than twice a minute), so with
 * `redis` one instance of a cluster runs a job once per interval, the others skipping it.
 */
export class MaintenanceService implements OnReady, OnDestroy {
  static [LIFECYCLE] = true;

  private readonly _timers = new Set<NodeJS.Timeout>();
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
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a job that does not exist, or does not apply to the
   * application (i.e. `auditRetention` without the audit log).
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
    if (job.applies?.() === false) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The maintenance job ${name} has nothing to do in this application, its feature being off`
      );
    }
    return this.runJob(job, now);
  }

  /**
   * Runs a job under its lock. A scheduled run skips the job when an instance ran it within the window of its
   * schedule, and records its run there for the window, so the instances run it once per interval.
   *
   * @internal
   */
  private async runJob(
    job: MaintenanceJob,
    now: Date,
    window?: number
  ): Promise<MaintenanceRunResult> {
    const skipped = { job: job.name, ran: false, removed: 0, duration: 0 };
    const lock = await this.lock(job);
    if (!lock) {
      logger.debug({ job: job.name }, 'Maintenance job running elsewhere');
      return skipped;
    }

    const memory = inject(Memory, false);
    const ranKey = `maintenance:${job.name}:ran`;
    const started = performance.now();
    const startedAt = Date.now();
    try {
      if (window && memory && (await memory.get(ranKey)) !== null) {
        logger.debug({ job: job.name }, 'Maintenance job run elsewhere');
        return skipped;
      }
      const removed =
        (await job.run({ batchSize: maintenanceConfig.BATCH_SIZE, now })) ?? 0;
      const duration = Math.round(performance.now() - started);
      // The window counts from the start of the run, so a long run never outlives the next tick of its own instance
      const remaining = (window ?? 0) - (Date.now() - startedAt);
      if (remaining > 0) {
        await memory?.set(ranKey, now.toISOString(), remaining);
      }
      logger.info({ job: job.name, removed, duration }, 'Maintenance job run');
      return { job: job.name, ran: true, removed, duration };
    } finally {
      await lock.release().catch(() => false);
    }
  }

  /** @internal */
  private schedule(job: MaintenanceJob): void {
    const schedule = maintenanceConfig.JOBS[job.name]?.schedule ?? job.schedule;
    const run = (window: number) =>
      void this.runJob(job, new Date(), window).catch((error) =>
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
      const window = runWindow(interval);
      this.every(interval, () => run(window));
      run(window);
      return;
    }

    const scheduler = inject(Scheduler, false);
    if (!scheduler) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The maintenance job ${job.name} has the cron schedule '${schedule}', which needs a scheduler (@appweaver/cron)`
      );
    }
    const gap = cronTickGap(String(schedule));
    const window =
      gap === undefined
        ? CRON_RUN_WINDOW
        : Math.min(CRON_RUN_WINDOW, runWindow(gap));
    const id = scheduler.addJob({
      name: `maintenance:${job.name}`,
      cronTime: String(schedule),
      onTick: () => run(window)
    });
    scheduler.startJob(id);
    this._schedulerJobs.push(id);
  }

  /**
   * Calls a function every interval, chaining timers of at most 24.8 days, so a longer interval does not fire at once.
   *
   * @internal
   */
  private every(interval: number, callback: () => void): void {
    let due = Date.now() + interval;
    // In the root context, so a run never inherits the auth user or the transaction of the call that started it
    const arm = () => {
      const timer = runInRootContext(() =>
        setTimeout(
          () => {
            this._timers.delete(timer);
            if (Date.now() >= due) {
              // Without catching up the runs missed while the process was paused
              due = Math.max(due + interval, Date.now() + 1);
              callback();
            }
            arm();
          },
          Math.min(Math.max(due - Date.now(), 0), MAX_TIMER_DELAY)
        )
      );
      timer.unref();
      this._timers.add(timer);
    };
    arm();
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
    for (const timer of this._timers) {
      clearTimeout(timer);
    }
    this._timers.clear();
  }
}

/** The window of a schedule ticking every interval: short of it, so the next tick of the instance running the job is
 * never skipped by its own record. */
function runWindow(interval: number): number {
  return interval - Math.min(1000, interval / 10);
}

/**
 * The shortest time between two ticks of a cron expression ticking more than once a minute, read from its seconds
 * field (`*\/10 * * * * *`), `undefined` for an expression ticking at most once a minute or a field it cannot read.
 */
function cronTickGap(expression: string): number | undefined {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 6) {
    return undefined;
  }
  const seconds = new Set<number>();
  for (const part of fields[0].split(',')) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) {
      return undefined;
    }
    const [, from, to, step] = match;
    const start = from === undefined ? 0 : Number(from);
    // `5/15` steps from 5 to the end of the minute, like `*`
    const end = to ?? (from === undefined || step ? 59 : from);
    for (
      let second = start;
      second <= Number(end);
      second += Number(step ?? 1) || 60
    ) {
      seconds.add(second);
    }
  }
  const ticks = [...seconds]
    .filter((second) => second < 60)
    .sort((a, b) => a - b);
  if (ticks.length < 2) {
    return undefined;
  }
  const gaps = ticks.map((second, index) =>
    index === 0
      ? second + 60 - ticks[ticks.length - 1]
      : second - ticks[index - 1]
  );
  return Math.min(...gaps) * 1000;
}
