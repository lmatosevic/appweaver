import {
  Database,
  ErrorCode,
  LockError,
  SessionStore
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { PrismaDatabase } from '../../database';
import { deleteExpired } from './delete-expired';

/** The most times an update is run again over the state a concurrent one wrote. */
const UPDATE_ATTEMPTS = 20;

export class DatabaseSessionStore extends SessionStore {
  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);

  public async start<T = any>(
    id: string,
    state: T,
    ttl: number
  ): Promise<void> {
    // The expired sessions are deleted by the `authSessions` maintenance job
    await this._db.client().authSession.create({
      data: {
        sid: id,
        state: state as any,
        expiresAt: new Date(Date.now() + ttl)
      }
    });
  }

  public async update<T = any>(
    id: string,
    ttl: number,
    update: (state: T | null) => T | undefined
  ): Promise<void> {
    const authSessions = this._db.client().authSession;

    // A state is written only over the version it was read from: a write fails only when another one succeeded, so
    // each retry reads what the update before it left. They are counted for a transaction reading its snapshot again
    // (REPEATABLE READ), which never sees that write
    for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt++) {
      const session = await authSessions.findUnique({ where: { sid: id } });
      const expired =
        session === null || session.expiresAt.getTime() < Date.now();

      const next = update(expired ? null : (session.state as T));
      if (expired) {
        return;
      }

      const where = { id: session.id, version: session.version };
      const { count } =
        next === undefined
          ? await authSessions.deleteMany({ where })
          : await authSessions.updateMany({
              where,
              data: {
                state: next as any,
                version: { increment: 1 },
                expiresAt: new Date(Date.now() + ttl)
              }
            });
      if (count > 0) {
        return;
      }
    }
    throw new LockError(
      ErrorCode.LockNotAcquired,
      'Unable to update the session over its concurrent updates'
    );
  }

  /**
   * Deletes the expired sessions, in batches. Run by the `authSessions` maintenance job.
   *
   * @param {Date} [now=new Date()] - The time the sessions expired before.
   * @param {number} [batchSize=1000] - The most sessions deleted at once.
   * @return {Promise<number>} The number of sessions deleted.
   */
  public async deleteExpiredSessions(
    now: Date = new Date(),
    batchSize: number = 1000
  ): Promise<number> {
    return deleteExpired(this._db.client().authSession, now, batchSize);
  }
}
