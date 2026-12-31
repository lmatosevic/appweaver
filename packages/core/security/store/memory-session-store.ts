import { Memory, SessionStore } from '@appweaver/common';
import { inject } from '../../context';

const SESSION_KEY = 'refresh';

export class MemorySessionStore extends SessionStore {
  /** @internal */
  private readonly _memory = inject(Memory);

  public async start<T = any>(
    id: string,
    state: T,
    ttl: number
  ): Promise<void> {
    await this._memory.set(this.sessionKey(id), state, ttl);
  }

  public async update<T = any>(
    id: string,
    ttl: number,
    update: (state: T | null) => T | undefined
  ): Promise<void> {
    const key = this.sessionKey(id);
    // The read and the write of the session, never interleaved with a concurrent update
    const lock = await this._memory.lock(key, {
      expireMs: 5000,
      retryCount: 50,
      retryDelay: 20
    });
    try {
      const state = await this._memory.get<T>(key);
      const next = update(state);
      if (state === null) {
        return;
      }
      if (next === undefined) {
        await this._memory.delete(key);
      } else {
        await this._memory.set(key, next, ttl);
      }
    } finally {
      await lock.release();
    }
  }

  /** @internal */
  private sessionKey(id: string): string {
    return `${SESSION_KEY}:${id}`;
  }
}
