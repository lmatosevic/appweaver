import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const maintenanceConfig = defineConfig('maintenance', {
  /** Run the maintenance jobs (the retention deletes of the audit log and the time series, the expired one-time
   * tokens and file versions, the purge of the soft deleted records) on their schedule in this instance, `false` for
   * the instances leaving them to another one or to `weaver run maintenance`. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** The most records a delete of a job removes at once, so a purge never holds a long lock. Default: `1000`. */
  BATCH_SIZE: Type.Integer({ default: 1000, minimum: 1 }),
  /** How long a run holds the lock keeping the other instances from running the job, milliseconds or a duration
   * string, released when it ends. Default: `'1h'`. */
  LOCK_TTL: Duration({ default: '1h', minimum: 1000 }),
  /** The schedule and the switch of each job by its name, i.e. `{ auditRetention: { schedule: '0 3 * * *' } }`: the
   * schedule an interval (milliseconds or a duration string) or a cron expression needing the `Scheduler`. Default:
   * `{}`. */
  JOBS: Type.Record(
    Type.String(),
    Type.Object({
      schedule: Type.Optional(Type.Union([Type.String(), Type.Integer()])),
      enabled: Type.Optional(Type.Boolean())
    }),
    { default: {} }
  )
});
