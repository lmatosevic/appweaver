import {
  Memory,
  SessionInfo,
  SessionOwner,
  SessionStore
} from '@appweaver/common';
import { inject } from '../../context';

const SESSION_KEY = 'refresh';
const USER_KEY = 'refresh:user';

const LOCK_OPTIONS = { expireMs: 5000, retryCount: 50, retryDelay: 20 };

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
};

/** The sessions of a user, each ID with its expiration in milliseconds, kept under `refresh:user:<userId>`. */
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
    await this._memory.set(
      this.sessionKey(id),
      {
        state,
        userId: owner.userId,
        label: owner.label ?? null,
        createdAt: now,
        usedAt: now,
        expiresAt: now + ttl
      } satisfies StoredSession<T>,
      ttl
    );
    await this.updateUserSessions(owner.userId, (sessions) => ({
      ...sessions,
      [id]: now + ttl
    }));
  }

  public async update<T = any>(
    id: string,
    ttl: number,
    update: (state: T | null) => T | undefined
  ): Promise<void> {
    const key = this.sessionKey(id);
    let owner: string | undefined;
    let expiresAt = 0;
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
      expiresAt = now + ttl;
      owner = stored?.userId;
      await this._memory.set(
        key,
        stored ? { ...stored, state: next, usedAt: now, expiresAt } : next,
        ttl
      );
    } finally {
      await lock.release();
    }

    if (owner !== undefined) {
      await this.updateUserSessions(owner, (sessions) => ({
        ...sessions,
        [id]: expiresAt
      }));
    }
  }

  public async list(userId: string): Promise<SessionInfo[]> {
    const ids = Object.keys(
      (await this._memory.get<UserSessions>(this.userKey(userId))) ?? {}
    );
    const sessions: SessionInfo[] = [];
    const ended: string[] = [];
    for (const id of ids) {
      const value = await this._memory.get<StoredSession<unknown>>(
        this.sessionKey(id)
      );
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
    let count = 0;
    for (const id of ids) {
      if (await this.remove(id, userId)) {
        count++;
      }
    }
    if (ids.length > 0) {
      await this.forgetUserSessions(userId, ids);
    }
    return count;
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

  /** @internal */
  private forgetUserSessions(userId: string, ids: string[]): Promise<void> {
    return this.updateUserSessions(userId, (sessions) =>
      Object.fromEntries(
        Object.entries(sessions).filter(([id]) => !ids.includes(id))
      )
    );
  }

  /**
   * Changes the sessions listed for a user, dropping the expired ones, and keeps the list until the last one expires.
   *
   * @internal
   */
  private async updateUserSessions(
    userId: string,
    change: (sessions: UserSessions) => UserSessions
  ): Promise<void> {
    const key = this.userKey(userId);
    const lock = await this._memory.lock(key, LOCK_OPTIONS);
    try {
      const now = Date.now();
      const sessions = Object.fromEntries(
        Object.entries(
          change((await this._memory.get<UserSessions>(key)) ?? {})
        ).filter(([, expiresAt]) => expiresAt > now)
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
