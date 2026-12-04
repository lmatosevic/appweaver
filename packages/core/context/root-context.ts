import { AsyncLocalStorage } from 'node:async_hooks';

// Captured when the runtime loads, outside of any request, job or `runAs`
const root = AsyncLocalStorage.snapshot();

/**
 * Runs a function in the root async context, outside of the call that runs it: without its auth user, its request
 * scope, its transaction or its trace. A driver creates its timers and delivers its jobs and messages in it, so a job
 * or a message is never processed as the request that sent it, nor as the one that started the loop of the driver.
 *
 * @example
 * runInRootContext(() => setImmediate(() => handler(message)));
 *
 * @param {Function} fn - The function to run.
 * @return {Object} The value returned by the function.
 */
export function runInRootContext<T>(fn: () => T): T {
  return root(fn);
}
