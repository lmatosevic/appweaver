import {
  Database,
  SessionInfo,
  SessionOwner,
  SessionStore
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { PrismaDatabase } from '../../database';

export class DatabaseSessionStore extends SessionStore {
  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);

  public async start<T = any>(
    id: string,
    state: T,
    ttl: number,
    owner: SessionOwner
  ): Promise<void> {
    // By the clock of the application, the one the logout of a user is timed by
    const now = new Date();
    // The expired sessions are deleted by the `authSessions` maintenance job
    await this._db.client().authSession.create({
      data: {
        sid: id,
        state: state as any,
        userId: owner.userId,
        label: owner.label?.slice(0, 200) ?? null,
        createdAt: now,
        expiresAt: new Date(now.getTime() + ttl)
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
    // the retries end, each reading what the update before it left
    for (;;) {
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
  }

  public async list(userId: string): Promise<SessionInfo[]> {
    const sessions = await this._db.client().authSession.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: {
        sid: true,
        label: true,
        createdAt: true,
        updatedAt: true,
        expiresAt: true
      }
    });
    return sessions.map(({ sid, label, createdAt, updatedAt, expiresAt }) => ({
      id: sid,
      userId,
      label,
      createdAt,
      usedAt: updatedAt,
      expiresAt
    }));
  }

  public async end(id: string, userId: string): Promise<boolean> {
    const { count } = await this._db.client().authSession.deleteMany({
      where: { sid: id, userId }
    });
    return count > 0;
  }

  public async endAll(userId: string, exceptId?: string): Promise<number> {
    const { count } = await this._db.client().authSession.deleteMany({
      where: {
        userId,
        ...(exceptId === undefined ? {} : { sid: { not: exceptId } })
      }
    });
    return count;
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
    const authSessions = this._db.client().authSession;
    let count = 0;
    for (;;) {
      const expired: { id: number }[] = await authSessions.findMany({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take: batchSize
      });
      if (expired.length === 0) {
        break;
      }
      const deleted = await authSessions.deleteMany({
        where: { id: { in: expired.map(({ id }) => id) } }
      });
      count += deleted.count;
      if (expired.length < batchSize) {
        break;
      }
    }
    return count;
  }
}
