/** What a maintenance job receives when it runs. */
export type MaintenanceRunContext = {
  /** The most records a delete removes at once, `maintenance.batchSize` */
  batchSize: number;
  /** The time of the run, the cutoffs of the retentions are counted from it */
  now: Date;
};

/** A job keeping the data of the application in shape, run once per cluster on its schedule. */
export type MaintenanceJob = {
  /** The name of the job in camelCase, its entry in `maintenance.jobs`, i.e. `auditRetention` */
  name: string;
  /** What the job does, listed by `weaver run maintenance` */
  description?: string;
  /** When the job runs: an interval, milliseconds or a duration string (`'1h'`), or a cron expression, which needs
   * the `Scheduler`. Overridden by `maintenance.jobs.<name>.schedule` */
  schedule: string | number;
  /** Whether the job has anything to do in this application, i.e. the audit log enabled. Default: always */
  applies?: () => boolean;
  /** Runs the job, returning the number of records it removed */
  run: (context: MaintenanceRunContext) => Promise<number | void>;
};
