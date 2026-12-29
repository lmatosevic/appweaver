import { Redis as RedisClient, ReplyError } from 'ioredis';
import { ErrorCode, MemoryError } from '@appweaver/common';
import { CircuitBreaker } from './circuit-breaker';

/** The message of the error ioredis rejects a command with after its `commandTimeout`. */
const COMMAND_TIMEOUT_MESSAGE = 'Command timed out';

/**
 * Sends the commands of a ready client through the circuit breaker, and fails
 * the ones Redis did not answer with `MemoryUnavailable`. A client that is not
 * ready, i.e. reconnecting, bypasses the breaker. A command whose timeout
 * passed while the event loop was blocked still takes the reply that arrived
 * meanwhile.
 */
export function guardClient(
  client: RedisClient,
  breaker: CircuitBreaker
): RedisClient {
  const sendCommand = client.sendCommand.bind(client);

  client.sendCommand = (command, stream) => {
    const guarded = client.status === 'ready';

    if (guarded && !breaker.acquire()) {
      command.reject(
        unavailableError('Redis circuit breaker is open', breaker.remaining())
      );
      return command.promise;
    }

    const { resolve, reject } = command;
    let settled = false;
    const fail = (error: Error) => {
      settled = true;
      if (guarded) {
        breaker.failure();
      }
      reject(unavailableError(error.message, breaker.remaining(), error));
    };
    command.resolve = (result) => {
      settled = true;
      if (guarded) {
        breaker.success();
      }
      resolve(result);
    };
    command.reject = (error) => {
      // An error reply is an answer, so Redis is available
      if (error instanceof ReplyError) {
        settled = true;
        if (guarded) {
          breaker.success();
        }
        reject(error);
        return;
      }
      // A blocked event loop fires the timer before it reads the reply waiting
      // in the socket, so the timeout stands only if the next read brings none
      if (error.message === COMMAND_TIMEOUT_MESSAGE) {
        setImmediate(() => {
          if (!settled) {
            fail(error);
          }
        });
        return;
      }
      fail(error);
    };

    return sendCommand(command, stream);
  };

  return client;
}

function unavailableError(
  message: string,
  remaining: number,
  cause?: Error
): MemoryError {
  return new MemoryError(
    ErrorCode.MemoryUnavailable,
    `Redis is unavailable: ${message}`,
    remaining > 0 ? { retryAfter: Math.ceil(remaining / 1000) } : {},
    { cause }
  );
}
