import { Memory } from '@appweaver/common';
import { define } from '../../../context/dependency-injection';
import { InMemory } from '../../../memory/in-memory';
import { MemorySessionStore } from '../../../security/store/memory-session-store';
import { resetContext } from '../../fixtures/context-fixture';

describe('memory-session-store', () => {
  const owner = { userId: '7', label: 'Firefox' };

  let memory: InMemory;
  let store: MemorySessionStore;

  /** The state of a stored session. */
  const stateOf = async (id: string) =>
    (await memory.get<{ state: unknown }>(`refresh:${id}`))?.state;

  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  beforeEach(() => {
    resetContext();
    memory = new InMemory();
    define(memory, Memory);
    store = new MemorySessionStore();
  });

  afterAll(() => {
    resetContext();
  });

  describe('start', () => {
    test('stores the state of the session under its ID, with its owner', async () => {
      const before = Date.now();

      await store.start('sid-1', { count: 1 }, 1000, owner);

      await expect(memory.get('refresh:sid-1')).resolves.toEqual({
        state: { count: 1 },
        userId: '7',
        label: 'Firefox',
        createdAt: expect.any(Number),
        usedAt: expect.any(Number),
        expiresAt: expect.any(Number),
        listedUntil: expect.any(Number)
      });
      // Listed for twice its lifetime, so its first refreshes leave the list alone
      const sessions =
        await memory.get<Record<string, number>>('refresh:user:7');
      expect(sessions!['sid-1']).toBeGreaterThanOrEqual(before + 2000);
    });

    test('expires the session after the given ttl, and the list of its user after twice that', async () => {
      await store.start('sid-1', { count: 1 }, 20, { userId: '7' });

      await wait(60);

      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
      await expect(memory.has('refresh:user:7')).resolves.toBe(false);
    });
  });

  describe('update', () => {
    test('replaces the state with the one returned for the current one', async () => {
      await store.start('sid-1', { count: 1 }, 1000, owner);

      await store.update<{ count: number }>('sid-1', 1000, (state) => ({
        count: state!.count + 1
      }));

      await expect(stateOf('sid-1')).resolves.toEqual({ count: 2 });
    });

    test('keeps the session and the list of its user for the ttl of the update', async () => {
      await store.start('sid-1', { count: 1 }, 20, owner);

      await store.update('sid-1', 1000, (state) => state);
      await wait(40);

      await expect(memory.has('refresh:sid-1')).resolves.toBe(true);
      await expect(store.list('7')).resolves.toHaveLength(1);
    });

    test('leaves the list of the user alone until half the time the session is listed for is left', async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      await store.start('sid-1', { count: 1 }, 1000, owner);
      const lock = jest.spyOn(memory, 'lock');
      const listed = async () =>
        (await memory.get<Record<string, number>>('refresh:user:7'))!['sid-1'];

      clock.mockReturnValue(now + 500);
      await store.update('sid-1', 1000, (state) => state);

      expect(lock.mock.calls.map(([key]) => key)).toEqual(['refresh:sid-1']);
      await expect(listed()).resolves.toBe(now + 2000);

      clock.mockReturnValue(now + 501);
      await store.update('sid-1', 1000, (state) => state);

      expect(lock.mock.calls.map(([key]) => key)).toEqual([
        'refresh:sid-1',
        'refresh:sid-1',
        'refresh:user:7'
      ]);
      await expect(listed()).resolves.toBe(now + 2501);
      clock.mockRestore();
    });

    test('updates the session while the list of its user cannot be written, listing it with a later update', async () => {
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      await store.start('sid-1', { count: 1 }, 1000, owner);
      const lock = memory.lock.bind(memory);
      const locked = jest
        .spyOn(memory, 'lock')
        .mockImplementation(async (key, options) => {
          if (key === 'refresh:user:7') {
            throw new Error('Locked');
          }
          return lock(key, options);
        });
      const listed = async () =>
        (await memory.get<Record<string, number>>('refresh:user:7'))!['sid-1'];

      clock.mockReturnValue(now + 900);
      await store.update('sid-1', 1000, () => ({ count: 2 }));

      await expect(stateOf('sid-1')).resolves.toEqual({ count: 2 });
      await expect(listed()).resolves.toBe(now + 2000);

      locked.mockRestore();
      await store.update('sid-1', 1000, () => ({ count: 3 }));

      await expect(listed()).resolves.toBe(now + 2900);
      clock.mockRestore();
    });

    test('ends the session when no state is returned', async () => {
      await store.start('sid-1', { count: 1 }, 1000, owner);

      await store.update('sid-1', 1000, () => undefined);

      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
      await expect(store.list('7')).resolves.toEqual([]);
    });

    test('gives no state for a session that ended, which stays ended', async () => {
      const update = jest.fn(() => ({ count: 1 }));

      await store.update('sid-1', 1000, update);

      expect(update).toHaveBeenCalledWith(null);
      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
    });

    test('gives each concurrent update the state the one before it left', async () => {
      await store.start('sid-1', { count: 0 }, 1000, owner);
      const increment = (state: { count: number } | null) => ({
        count: state!.count + 1
      });

      await Promise.all(
        Array.from({ length: 5 }, () => store.update('sid-1', 1000, increment))
      );

      await expect(stateOf('sid-1')).resolves.toEqual({ count: 5 });
    });

    test('leaves the session as it is when the update throws, releasing its lock', async () => {
      await store.start('sid-1', { count: 1 }, 1000, owner);

      await expect(
        store.update('sid-1', 1000, () => {
          throw new Error('Refused');
        })
      ).rejects.toThrow('Refused');

      await expect(stateOf('sid-1')).resolves.toEqual({ count: 1 });
      await expect(
        store.update('sid-1', 1000, () => ({ count: 2 }))
      ).resolves.toBeUndefined();
    });

    test('updates the bare state of a session started before the sessions had an owner', async () => {
      await memory.set('refresh:sid-0', { count: 1 }, 1000);

      await store.update<{ count: number }>('sid-0', 1000, (state) => ({
        count: state!.count + 1
      }));

      await expect(memory.get('refresh:sid-0')).resolves.toEqual({ count: 2 });
      await expect(memory.keys('refresh:user:*')).resolves.toEqual([]);
    });
  });

  describe('list', () => {
    test('lists the sessions of a user, the last used first', async () => {
      await store.start('sid-1', {}, 1000, owner);
      await wait(5);
      await store.start('sid-2', {}, 1000, { userId: '7' });
      await store.start('sid-3', {}, 1000, { userId: '8' });
      await wait(5);
      await store.update('sid-1', 1000, (state) => state);

      const sessions = await store.list('7');

      expect(sessions.map(({ id }) => id)).toEqual(['sid-1', 'sid-2']);
      expect(sessions[0]).toEqual({
        id: 'sid-1',
        userId: '7',
        label: 'Firefox',
        createdAt: expect.any(Date),
        usedAt: expect.any(Date),
        expiresAt: expect.any(Date)
      });
      expect(sessions[0].usedAt.getTime()).toBeGreaterThan(
        sessions[0].createdAt.getTime()
      );
      expect(sessions[1].label).toBeNull();
    });

    test('lists nothing for a user without a session', async () => {
      await expect(store.list('9')).resolves.toEqual([]);
    });

    test('forgets the sessions that are gone, or of another user', async () => {
      await store.start('sid-1', {}, 1000, owner);
      await store.start('sid-2', {}, 1000, owner);
      await memory.delete('refresh:sid-1');
      await store.start('sid-3', {}, 1000, { userId: '8' });
      // Listed for the other user alone
      await memory.set(
        'refresh:user:7',
        { ...(await memory.get('refresh:user:7')), 'sid-3': Date.now() + 1000 },
        1000
      );

      await expect(store.list('7')).resolves.toHaveLength(1);
      await expect(memory.get('refresh:user:7')).resolves.toEqual({
        'sid-2': expect.any(Number)
      });
    });
  });

  describe('end', () => {
    test('ends a session of the user', async () => {
      await store.start('sid-1', {}, 1000, owner);
      await store.start('sid-2', {}, 1000, owner);

      await expect(store.end('sid-1', '7')).resolves.toBe(true);

      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
      expect((await store.list('7')).map(({ id }) => id)).toEqual(['sid-2']);
    });

    test('keeps the session of another user, an unknown one, and one without an owner', async () => {
      await store.start('sid-1', {}, 1000, { userId: '8' });
      await memory.set('refresh:sid-0', { count: 1 }, 1000);

      await expect(store.end('sid-1', '7')).resolves.toBe(false);
      await expect(store.end('sid-9', '7')).resolves.toBe(false);
      await expect(store.end('sid-0', '7')).resolves.toBe(false);

      await expect(memory.has('refresh:sid-1')).resolves.toBe(true);
      await expect(memory.has('refresh:sid-0')).resolves.toBe(true);
    });
  });

  describe('endAll', () => {
    beforeEach(async () => {
      await store.start('sid-1', {}, 1000, owner);
      await store.start('sid-2', {}, 1000, owner);
      await store.start('sid-3', {}, 1000, { userId: '8' });
    });

    test('ends every session of the user', async () => {
      await expect(store.endAll('7')).resolves.toBe(2);

      await expect(store.list('7')).resolves.toEqual([]);
      await expect(memory.has('refresh:user:7')).resolves.toBe(false);
      await expect(store.list('8')).resolves.toHaveLength(1);
    });

    test('keeps the session excepted', async () => {
      await expect(store.endAll('7', 'sid-2')).resolves.toBe(1);

      expect((await store.list('7')).map(({ id }) => id)).toEqual(['sid-2']);
    });

    test('ends nothing for a user without a session', async () => {
      await expect(store.endAll('9')).resolves.toBe(0);
    });
  });
});
