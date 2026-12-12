import { FastifyRequest } from 'fastify';
import {
  createLogger,
  ErrorCode,
  Memory,
  MemoryError,
  RequestError
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { rateLimitConfig } from '../server/server-config';

const logger = createLogger('security');

/** The password sign-ins of an IP address per window, shared by every route signing a user in with a password. */
export const LOGIN_RATE_LIMIT = { max: 12, window: 60000 };

/** The counts of the window of the process, without a `Memory` provider. */
const local = { start: 0, counts: new Map<string, number>() };

/** The last count of each key, so the counts of a key are updated one after another in the process. */
const pending = new Map<string, Promise<number>>();

/**
 * Counts a password sign-in of the IP address of a request in the fixed window of `LOGIN_RATE_LIMIT`, stored in the
 * `Memory` provider so every instance and every route signing a user in with a password (`POST /auth/login`, the
 * sign-in form of the MCP clients) shares the count. Like a secure route of the rate limiter, it fails while the store
 * fails, unless `rateLimit.secureSkipOnError`, and counts nothing without `rateLimit.enabled` or for an address of
 * `rateLimit.allowList`. Only the concurrent sign-ins on several instances may exceed the limit.
 *
 * @param {FastifyRequest} request - The request signing a user in.
 * @return {Promise<void>} Resolves when the sign-in is allowed.
 * @throws {RequestError} `RATE_LIMITED` when the address made `LOGIN_RATE_LIMIT.max` sign-ins in the window.
 * @throws {MemoryError} `MEMORY_UNAVAILABLE` when the store fails.
 */
export async function checkLoginRateLimit(
  request: FastifyRequest
): Promise<void> {
  await limitLogin(request, true);
}

/**
 * Checks, without counting it, that the IP address of a request has not made `LOGIN_RATE_LIMIT.max` password sign-ins
 * in the window of `LOGIN_RATE_LIMIT`, for a route checking a password on every request, i.e. the Basic
 * authentication: it counts its failed sign-ins only, with {@link countFailedLogin}, so a client that knows the
 * password is never limited, while one guessing it is, like on `POST /auth/login`.
 *
 * @param {FastifyRequest} request - The request signing a user in.
 * @return {Promise<void>} Resolves when the sign-in is allowed.
 * @throws {RequestError} `RATE_LIMITED` when the address made `LOGIN_RATE_LIMIT.max` sign-ins in the window.
 * @throws {MemoryError} `MEMORY_UNAVAILABLE` when the store fails.
 */
export async function assertLoginAllowed(
  request: FastifyRequest
): Promise<void> {
  await limitLogin(request, false);
}

/**
 * Counts a failed password sign-in of the IP address of a request, checked by {@link assertLoginAllowed}. A failing
 * store is only logged, since the sign-in failed already.
 *
 * @param {FastifyRequest} request - The request whose sign-in failed.
 * @return {Promise<void>} Resolves once the sign-in is counted.
 */
export async function countFailedLogin(request: FastifyRequest): Promise<void> {
  if (!limited(request)) {
    return;
  }
  const { key, start, remaining } = loginWindow(request);
  try {
    await serialize(key, () => increment(key, start, remaining));
  } catch (error) {
    logger.warn({ err: error }, 'Login rate limit store failed, not counted');
  }
}

/** Counts (or only reads) the sign-ins of the window of the address of a request, failing past the limit. */
async function limitLogin(
  request: FastifyRequest,
  count: boolean
): Promise<void> {
  if (!limited(request)) {
    return;
  }
  const { key, start, remaining, retryAfter } = loginWindow(request);

  let current: number;
  try {
    current = await serialize(key, () =>
      count ? increment(key, start, remaining) : read(key, start)
    );
  } catch (error) {
    if (rateLimitConfig.SECURE_SKIP_ON_ERROR) {
      logger.warn({ err: error }, 'Login rate limit store failed, allowed');
      return;
    }
    throw new MemoryError(
      ErrorCode.MemoryUnavailable,
      'The rate limit of the sign-ins is unavailable',
      { retryAfter }
    );
  }
  // A read count is the sign-ins made before this one
  if (current > LOGIN_RATE_LIMIT.max - (count ? 0 : 1)) {
    throw new RequestError(
      ErrorCode.RateLimited,
      `Rate limit exceeded, retry in ${retryAfter} seconds`,
      { retryAfter }
    );
  }
}

/** Whether the sign-ins of the address of a request are limited. */
function limited(request: FastifyRequest): boolean {
  return (
    rateLimitConfig.ENABLED && !rateLimitConfig.ALLOW_LIST?.includes(request.ip)
  );
}

/** The key of the current window of the address of a request, its start, and the time left in it. */
function loginWindow(request: FastifyRequest): {
  key: string;
  start: number;
  remaining: number;
  retryAfter: number;
} {
  const { window } = LOGIN_RATE_LIMIT;
  const now = Date.now();
  const start = now - (now % window);
  const remaining = start + window - now;
  return {
    key: `auth:login-limit:${request.ip}:${start}`,
    start,
    remaining,
    retryAfter: Math.ceil(remaining / 1000)
  };
}

/** Reads the count of a key. */
async function read(key: string, start: number): Promise<number> {
  const memory = inject(Memory, false);
  if (!memory) {
    return local.start === start ? (local.counts.get(key) ?? 0) : 0;
  }
  return (await memory.get<number>(key)) ?? 0;
}

/** Increments the count of a key, kept until the end of its window. */
async function increment(
  key: string,
  start: number,
  ttl: number
): Promise<number> {
  const memory = inject(Memory, false);
  if (!memory) {
    if (local.start !== start) {
      local.start = start;
      local.counts.clear();
    }
    const count = (local.counts.get(key) ?? 0) + 1;
    local.counts.set(key, count);
    return count;
  }
  const count = ((await memory.get<number>(key)) ?? 0) + 1;
  // Past the limit the stored count needs no update
  if (count <= LOGIN_RATE_LIMIT.max) {
    await memory.set(key, count, ttl);
  }
  return count;
}

function serialize(key: string, fn: () => Promise<number>): Promise<number> {
  const next = (pending.get(key) ?? Promise.resolve(0)).then(fn, fn);
  pending.set(key, next);
  void next
    .finally(() => {
      if (pending.get(key) === next) {
        pending.delete(key);
      }
    })
    .catch(() => undefined);
  return next;
}
