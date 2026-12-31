import { Database, ErrorCode } from '@appweaver/common';
import { define } from '@appweaver/core';
import { DatabaseSessionStore } from '../../../security/store/database-session-store';
import { resetContext } from '@appweaver/testing';
import { createDatabaseStub, DatabaseStub } from '@appweaver/testing';

describe('database-session-store', () => {
  let db: DatabaseStub;
  let store: DatabaseSessionStore;

  const session = {
    id: 10,
    sid: 'sid-1',
    state: { count: 1 },
    version: 3,
    expiresAt: new Date(Date.now() + 60_000)
  };

  beforeEach(() => {
    resetContext();
    db = createDatabaseStub(['AuthSession']);
    define(db.database, Database as any);
    store = new DatabaseSessionStore();
  });

  afterAll(() => {
    resetContext();
  });

  describe('start', () => {
    test('stores the state of the session under its ID, with the expiration of the ttl', async () => {
      const before = Date.now();

      await store.start('sid-1', { count: 1 }, 60_000);

      const stored = db.lastQuery('create').args.data;
      expect(stored).toMatchObject({ sid: 'sid-1', state: { count: 1 } });
      expect(stored.expiresAt.getTime()).toBeGreaterThanOrEqual(
        before + 60_000
      );
      expect(stored.expiresAt.getTime()).toBeLessThanOrEqual(
        Date.now() + 60_000
      );
    });

    test('stores the session alone, the expired ones left to the maintenance job', async () => {
      await store.start('sid-1', {}, 1000);

      expect(db.queries.map((query) => query.method)).toEqual(['create']);
    });
  });

  describe('update', () => {
    beforeEach(() => {
      db.setResult('AuthSession', 'findUnique', session);
      db.setResult('AuthSession', 'updateMany', { count: 1 });
      db.setResult('AuthSession', 'deleteMany', { count: 1 });
    });

    test('replaces the state over the version it read, moving the expiration', async () => {
      const before = Date.now();

      await store.update<{ count: number }>('sid-1', 60_000, (state) => ({
        count: state!.count + 1
      }));

      expect(db.lastQuery('findUnique').args.where).toEqual({ sid: 'sid-1' });
      const { where, data } = db.lastQuery('updateMany').args;
      expect(where).toEqual({ id: 10, version: 3 });
      expect(data).toMatchObject({
        state: { count: 2 },
        version: { increment: 1 }
      });
      expect(data.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);
    });

    test('ends the session when no state is returned', async () => {
      await store.update('sid-1', 60_000, () => undefined);

      expect(db.lastQuery('deleteMany').args.where).toEqual({
        id: 10,
        version: 3
      });
      expect(db.queries.some((query) => query.method === 'updateMany')).toBe(
        false
      );
    });

    test('gives no state for a session that ended or expired, which stays ended', async () => {
      for (const found of [
        null,
        { ...session, expiresAt: new Date(Date.now() - 1000) }
      ]) {
        db.setResult('AuthSession', 'findUnique', found);
        const update = jest.fn(() => ({ count: 1 }));

        await store.update('sid-1', 60_000, update);

        expect(update).toHaveBeenCalledWith(null);
      }
      expect(db.queries.map((query) => query.method)).toEqual([
        'findUnique',
        'findUnique'
      ]);
    });

    test('runs the update again over the state a concurrent one wrote', async () => {
      const written = { ...session, state: { count: 2 }, version: 4 };
      let reads = 0;
      db.setResult('AuthSession', 'findUnique', () =>
        reads++ === 0 ? session : written
      );
      let writes = 0;
      db.setResult('AuthSession', 'updateMany', () => ({
        count: writes++ === 0 ? 0 : 1
      }));
      const update = jest.fn((state: { count: number } | null) => ({
        count: state!.count + 1
      }));

      await store.update('sid-1', 60_000, update);

      expect(update.mock.calls).toEqual([[{ count: 1 }], [{ count: 2 }]]);
      expect(db.lastQuery('updateMany').args).toMatchObject({
        where: { id: 10, version: 4 },
        data: { state: { count: 3 } }
      });
    });

    test('fails once every attempt was written over, as in a transaction reading its snapshot again', async () => {
      db.setResult('AuthSession', 'updateMany', { count: 0 });
      const update = jest.fn(() => ({ count: 2 }));

      await expect(store.update('sid-1', 60_000, update)).rejects.toMatchObject(
        { code: ErrorCode.LockNotAcquired }
      );
      expect(update).toHaveBeenCalledTimes(20);
    });

    test('gives no state once a concurrent update ended the session', async () => {
      let reads = 0;
      db.setResult('AuthSession', 'findUnique', () =>
        reads++ === 0 ? session : null
      );
      db.setResult('AuthSession', 'deleteMany', { count: 0 });
      const update = jest.fn(() => undefined);

      await store.update('sid-1', 60_000, update);

      expect(update.mock.calls).toEqual([[{ count: 1 }], [null]]);
    });

    test('leaves the session as it is when the update throws', async () => {
      await expect(
        store.update('sid-1', 60_000, () => {
          throw new Error('Refused');
        })
      ).rejects.toThrow('Refused');

      expect(db.queries.map((query) => query.method)).toEqual(['findUnique']);
    });
  });

  describe('deleteExpiredSessions', () => {
    test('deletes the sessions expired before a time, in batches', async () => {
      let calls = 0;
      db.setResult('AuthSession', 'findMany', () =>
        calls++ === 0 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }]
      );
      db.setResult('AuthSession', 'deleteMany', (args: any) => ({
        count: args.where.id.in.length
      }));
      const now = new Date('2026-12-01T00:00:00.000Z');

      await expect(store.deleteExpiredSessions(now, 2)).resolves.toBe(3);
      expect(db.lastQuery('findMany').args).toEqual({
        where: { expiresAt: { lt: now } },
        select: { id: true },
        take: 2
      });
    });

    test('deletes nothing without an expired session', async () => {
      db.setResult('AuthSession', 'findMany', []);

      await expect(store.deleteExpiredSessions()).resolves.toBe(0);
      expect(db.queries.map((query) => query.method)).toEqual(['findMany']);
    });
  });
});
