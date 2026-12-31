import { Memory } from '@appweaver/common';
import { define } from '../../../context/dependency-injection';
import { InMemory } from '../../../memory/in-memory';
import { MemorySessionStore } from '../../../security/store/memory-session-store';
import { resetContext } from '../../fixtures/context-fixture';

describe('memory-session-store', () => {
  let memory: InMemory;
  let store: MemorySessionStore;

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
    test('stores the state of the session under its ID', async () => {
      await store.start('sid-1', { count: 1 }, 1000);

      await expect(memory.get('refresh:sid-1')).resolves.toEqual({ count: 1 });
    });

    test('expires the session after the given ttl', async () => {
      await store.start('sid-1', { count: 1 }, 20);

      await new Promise((resolve) => setTimeout(resolve, 40));

      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
    });
  });

  describe('update', () => {
    test('replaces the state with the one returned for the current one', async () => {
      await store.start('sid-1', { count: 1 }, 1000);

      await store.update<{ count: number }>('sid-1', 1000, (state) => ({
        count: state!.count + 1
      }));

      await expect(memory.get('refresh:sid-1')).resolves.toEqual({ count: 2 });
    });

    test('keeps the session for the ttl of the update', async () => {
      await store.start('sid-1', { count: 1 }, 20);

      await store.update('sid-1', 1000, (state) => state);
      await new Promise((resolve) => setTimeout(resolve, 40));

      await expect(memory.has('refresh:sid-1')).resolves.toBe(true);
    });

    test('ends the session when no state is returned', async () => {
      await store.start('sid-1', { count: 1 }, 1000);

      await store.update('sid-1', 1000, () => undefined);

      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
    });

    test('gives no state for a session that ended, which stays ended', async () => {
      const update = jest.fn(() => ({ count: 1 }));

      await store.update('sid-1', 1000, update);

      expect(update).toHaveBeenCalledWith(null);
      await expect(memory.has('refresh:sid-1')).resolves.toBe(false);
    });

    test('gives each concurrent update the state the one before it left', async () => {
      await store.start('sid-1', { count: 0 }, 1000);
      const increment = (state: { count: number } | null) => ({
        count: state!.count + 1
      });

      await Promise.all(
        Array.from({ length: 5 }, () => store.update('sid-1', 1000, increment))
      );

      await expect(memory.get('refresh:sid-1')).resolves.toEqual({ count: 5 });
    });

    test('leaves the session as it is when the update throws, releasing its lock', async () => {
      await store.start('sid-1', { count: 1 }, 1000);

      await expect(
        store.update('sid-1', 1000, () => {
          throw new Error('Refused');
        })
      ).rejects.toThrow('Refused');

      await expect(memory.get('refresh:sid-1')).resolves.toEqual({ count: 1 });
      await expect(
        store.update('sid-1', 1000, () => ({ count: 2 }))
      ).resolves.toBeUndefined();
    });
  });
});
