import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const queueConfig = defineConfig('queue', {
  /** Number of completed jobs to retain in the queue. Default: `0`. */
  KEEP_COMPLETED_COUNT: Type.Integer({ default: 0 }),
  /** How long the completed jobs are kept, milliseconds or a duration string (`'1h'`). Unlimited when unset. */
  KEEP_COMPLETED: Type.Optional(Duration()),
  /** Number of failed jobs to retain in the queue. Default: `50`. */
  KEEP_FAILED_COUNT: Type.Integer({ default: 50 }),
  /** How long the failed jobs are kept, milliseconds or a duration string (`'7d'`). Unlimited when unset. */
  KEEP_FAILED: Type.Optional(Duration()),
  /** Number of retry attempts for failed jobs. Default: `3`. */
  RETRY_ATTEMPTS: Type.Integer({ default: 3 }),
  /** Initial backoff delay between retries, milliseconds or a duration string. Default: `3000` (3 sec). */
  RETRY_BACKOFF: Duration({ default: 3000 }),
  /** Retry backoff type. Values: `fixed`, `exponential`. Default: `'fixed'`. */
  RETRY_BACKOFF_TYPE: Type.Enum(
    { fixed: 'fixed', exponential: 'exponential' },
    {
      default: 'fixed'
    }
  ),
  /** How long a caller waits for the result of a job it sent, i.e. a text message sent with `sendAndWait`, before it
   * fails with `QUEUE_JOB_TIMEOUT`, milliseconds or a duration string. Default: `30000` (30 sec). */
  WAIT_TIMEOUT: Duration({ minimum: 1, default: 30000 }),
  /** Process the jobs in this instance, `false` for an instance only sending them, i.e. the API instances beside a
   * worker instance. It needs a queue the instances share (`bullmq`): the `memory` queue fails to start without its
   * workers. Default: `true`. */
  WORKERS: Type.Boolean({ default: true }),
  /** Queue provider: `auto` (`bullmq` when its module is enabled, otherwise `memory`), `memory`, `bullmq`, `none`,
   * or the module path of an implementation. Default: `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' })
});
