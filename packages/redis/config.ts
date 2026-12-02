import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const redisConfig = defineConfig('memory.redis', {
  /** Redis connection URL. Default: `'redis://localhost:6379/0'`. */
  URL: Type.String({ default: 'redis://localhost:6379/0' }),
  /** How long a command waits for its reply before it fails, milliseconds or a duration string, `0` waits
   * indefinitely. Default: `200`. */
  COMMAND_TIMEOUT: Duration({ default: 200 }),
  /** Consecutive failed commands that open the circuit breaker, `0` disables it. Default: `5`. */
  CIRCUIT_BREAKER_THRESHOLD: Type.Integer({ default: 5, minimum: 0 }),
  /** How long the open circuit breaker skips Redis before probing it, milliseconds or a duration string. Default:
   * `10000` (10 sec). */
  CIRCUIT_BREAKER_COOLDOWN: Duration({ default: 10000 })
});

export const redisPubSubConfig = defineConfig('pubsub.redis', {
  /** Prefix of the Redis channels the messages are published to. Default: `'appweaver:'`. */
  CHANNEL_PREFIX: Type.String({ default: 'appweaver:' })
});
