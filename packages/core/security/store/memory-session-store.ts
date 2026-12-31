import {
  Memory,
  SessionInfo,
  SessionOwner,
  SessionStore
} from '@appweaver/common';
import { inject } from '../../context';

const SESSION_KEY = 'refresh';
const USER_KEY = 'refresh:user';

const LOCK_OPTIONS = { expireMs: 5000, retryCount: 200, retryDelay: 15 };

/**
 * A stored session, the times in milliseconds. A value without an owner is the bare state of a session started
 * before the sessions had one: it is updated as it is, and listed for no user.
 */
type StoredSession<T> = {
  state: T;
  userId: string;
  label: string | null;
  createdAt: number;
  usedAt: number;
  expiresAt: number;
  /** Until when the sessions of its user list it, past its expiration, so most refreshes leave the list alone */
  listedUntil?: number;
};

/**
 * The sessions of a user, each ID with the time it is listed until in milliseconds, kept under
 * `refresh:user:<userId>`. A session is listed for twice its lifetime, and again once half of that is left.
 */
type UserSessions = Record<string, number>;

export class MemorySessionStore extends SessionStore {
  /** @internal */
  private readonly _memory = inject(Memory);

  public async start<T = any>(
    id: string,
    state: T,
    ttl: number,
    owner: SessionOwner
  ): Promise<void> {
    const now = Date.now();
    const listedUntil = now + 2 * ttl;
    await this._memory.set(
      this.sessionKey(id),
      {
        state,
        userId: owner.userId,
        label: owner.label ?? null,
        createdAt: now,
        usedAt: now,
        expiresAt: now + ttl,
        listedUntil
      } satisfies StoredSession<T>,
      ttl
    );
    await this.updateUserSessions(owner.userId, (sessions) => ({
      ...sessions,
      [id]: listedUntil
    }));
  }

  public async update<T = any>(
    id: string,
    ttl: number,
    update: (state: T | null) => T | undefined
  ): Promise<void> {
    const key = this.sessionKey(id);
    // The read and the write of the session, never interleaved with a concurrent update
    const lock = await this._memory.lock(key, LOCK_OPTIONS);
    try {
      const value = await this._memory.get<StoredSession<T> | T>(key);
      const stored = isStored(value) ? value : undefined;
      const next = update(stored ? stored.state : (value as T | null));
      if (value === null) {
        return;
      }
      if (next === undefined) {
        await this._memory.delete(key);
        return;
      }
      const now = Date.now();
      const expiresAt = now + ttl;
      await this._memory.set(
        key,
        stored
          ? {
              ...stored,
              state: next,
              usedAt: now,
              expiresAt,
              listedUntil: await this.listedUntil(id, stored, expiresAt, ttl)
            }
          : next,
        ttl
      );
    } finally {
      await lock.release();
    }
  }

  public async list(userId: string): Promise<SessionInfo[]> {
    const ids = Object.keys(
      (await this._memory.get<UserSessions>(this.userKey(userId))) ?? {}
    );
    const values = await Promise.all(
      ids.map((id) =>
        this._memory.get<StoredSession<unknown>>(this.sessionKey(id))
      )
    );
    const sessions: SessionInfo[] = [];
    const ended: string[] = [];
    for (const [index, id] of ids.entries()) {
      const value = values[index];
      if (isStored(value) && value.userId === userId) {
        sessions.push({
          id,
          userId,
          label: value.label,
          createdAt: new Date(value.createdAt),
          usedAt: new Date(value.usedAt),
          expiresAt: new Date(value.expiresAt)
        });
      } else {
        ended.push(id);
      }
    }
    if (ended.length > 0) {
      await this.forgetUserSessions(userId, ended);
    }
    return sessions.sort((a, b) => b.usedAt.getTime() - a.usedAt.getTime());
  }

  public async end(id: string, userId: string): Promise<boolean> {
    const ended = await this.remove(id, userId);
    if (ended) {
      await this.forgetUserSessions(userId, [id]);
    }
    return ended;
  }

  public async endAll(userId: string, exceptId?: string): Promise<number> {
    const ids = Object.keys(
      (await this._memory.get<UserSessions>(this.userKey(userId))) ?? {}
    ).filter((id) => id !== exceptId);
    const removed = await Promise.all(ids.map((id) => this.remove(id, userId)));
    if (ids.length > 0) {
      await this.forgetUserSessions(userId, ids);
    }
    return removed.filter(Boolean).length;
  }

  /**
   * Removes a session of a user, in turn with its updates, so a concurrent one does not store it again.
   *
   * @internal
   */
  private async remove(id: string, userId: string): Promise<boolean> {
    const key = this.sessionKey(id);
    const lock = await this._memory.lock(key, LOCK_OPTIONS);
    try {
      const value = await this._memory.get<StoredSession<unknown>>(key);
      return isStored(value) && value.userId === userId
        ? await this._memory.delete(key)
        : false;
    } finally {
      await lock.release();
    }
  }

  /**
   * Lists a session again once it would soon outlive its entry, which the many refreshes of a user then seldom wait
   * for. A list that cannot be written is left for the next refresh: the update of the session itself never fails
   * for it.
   *
   * @internal
   */
  private async listedUntil(
    id: string,
    stored: StoredSession<unknown>,
    expiresAt: number,
    ttl: number
  ): Promise<number | undefined> {
    if (
      stored.listedUntil !== undefined &&
      stored.listedUntil - expiresAt >= ttl / 2
    ) {
      return stored.listedUntil;
    }
    const listedUntil = expiresAt + ttl;
    try {
      // Waited for briefly, under the lock of the session
      await this.updateUserSessions(
        stored.userId,
        (sessions) => ({ ...sessions, [id]: listedUntil }),
        { ...LOCK_OPTIONS, retryCount: 20 }
      );
      return listedUntil;
    } catch {
      return stored.listedUntil;
    }
  }

  /** @internal */
  private forgetUserSessions(userId: string, ids: string[]): Promise<void> {
    return this.updateUserSessions(userId, (sessions) =>
      Object.fromEntries(
        Object.entries(sessions).filter(([id]) => !ids.includes(id))
      )
    );
  }

  /**
   * Changes the sessions listed for a user, dropping the ones no longer listed, and keeps the list as long as its
   * last one.
   *
   * @internal
   */
  private async updateUserSessions(
    userId: string,
    change: (sessions: UserSessions) => UserSessions,
    lockOptions = LOCK_OPTIONS
  ): Promise<void> {
    const key = this.userKey(userId);
    const lock = await this._memory.lock(key, lockOptions);
    try {
      const now = Date.now();
      const sessions = Object.fromEntries(
        Object.entries(
          change((await this._memory.get<UserSessions>(key)) ?? {})
        ).filter(([, listedUntil]) => listedUntil > now)
      );
      const expirations = Object.values(sessions);
      if (expirations.length === 0) {
        await this._memory.delete(key);
      } else {
        await this._memory.set(key, sessions, Math.max(...expirations) - now);
      }
    } finally {
      await lock.release();
    }
  }

  /** @internal */
  private sessionKey(id: string): string {
    return `${SESSION_KEY}:${id}`;
  }

  /** @internal */
  private userKey(userId: string): string {
    return `${USER_KEY}:${userId}`;
  }
}

/** Checks if a stored value is a session with its owner, rather than the bare state of an earlier one. */
function isStored<T>(value: unknown): value is StoredSession<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'state' in value &&
    typeof (value as StoredSession<T>).userId === 'string'
  );
}
