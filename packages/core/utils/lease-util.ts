/**
 * How long a stored record stays with the handler that took it without a renewal: the time after which another
 * instance may take the record of a process that crashed.
 */
export const LEASE_DURATION = 60_000;

/** The condition of a query matching the records no handler holds: never taken, or their lease ran out. */
export type LeaseFree = {
  OR: [{ leasedUntil: null }, { leasedUntil: { lt: Date } }];
};

/**
 * Returns the end of a lease taken or renewed at a time, the value of the `leasedUntil` column of its record.
 *
 * @param {Date} [now] - The time, now by default.
 * @return {Date} The end of the lease.
 */
export function leaseEnd(now: Date = new Date()): Date {
  return new Date(now.getTime() + LEASE_DURATION);
}

/**
 * Returns the condition of the records no handler holds, for the compare-and-set taking one
 * (`updateMany({ where: { id, status, ...leaseFree() }, data: { leasedUntil: leaseEnd() } })`): of the workers handed
 * the same record, only the one whose update counts a record runs its handler.
 *
 * @param {Date} [now] - The time, now by default.
 * @return {LeaseFree} The condition.
 */
export function leaseFree(now: Date = new Date()): LeaseFree {
  return { OR: [{ leasedUntil: null }, { leasedUntil: { lt: now } }] };
}

/**
 * Runs a handler holding the lease of its record: the lease is renewed while the handler runs, so a slow handler
 * keeps its record however long it takes, and the record of a process that stopped is free after `LEASE_DURATION`.
 * A renewal that fails is left to the next one. The caller frees the record (`leasedUntil: null`) with the update
 * storing the outcome, once this function returned: a renewal on its way is waited for, so it never takes back a
 * record its caller freed.
 *
 * @param {(until: Date) => Promise<unknown>} renew - Stores the new end of the lease.
 * @param {() => Promise<T>} run - The handler.
 * @return {Promise<T>} What the handler returns.
 * @throws The error of the handler.
 */
export async function withLease<T>(
  renew: (until: Date) => Promise<unknown>,
  run: () => Promise<T>
): Promise<T> {
  let renewal: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renew(leaseEnd()).catch(() => undefined);
  }, LEASE_DURATION / 3);
  timer.unref();
  try {
    return await run();
  } finally {
    clearInterval(timer);
    await renewal;
  }
}
