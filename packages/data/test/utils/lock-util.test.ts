import { DatabaseType } from '@appweaver/common';
import { currentTransaction, runInTransaction } from '@appweaver/core/internal';
import { DatabaseLock, withDatabaseLock } from '../../utils/lock-util';

describe('lock-util', () => {
  const lock: DatabaseLock = {
    name: 'appweaver:jobs',
    subject: 'the jobs',
    command: 'weaver jobs'
  };

  /** A client recording the statements and the options of its transactions. */
  const createClient = (locked: unknown = 1) => {
    const statements: string[] = [];
    const transactions: unknown[] = [];
    const tx = {
      $executeRawUnsafe: async (sql: string) => {
        statements.push(sql);
      },
      $queryRawUnsafe: async (sql: string) => {
        statements.push(sql);
        return [{ locked }];
      }
    };
    return {
      statements,
      transactions,
      $transaction: async <T>(
        fn: (client: typeof tx) => Promise<T>,
        options?: unknown
      ) => {
        transactions.push(options);
        return fn(tx);
      }
    };
  };

  describe('withDatabaseLock', () => {
    test('holds an advisory lock of PostgreSQL in a transaction without the default timeout', async () => {
      const client = createClient();
      const fn = jest.fn(async () => {
        expect(client.statements).toEqual([
          "SELECT pg_advisory_xact_lock(hashtext('appweaver:jobs'))"
        ]);
        return 'done';
      });

      await expect(
        withDatabaseLock(client, DatabaseType.PostgreSQL, lock, fn)
      ).resolves.toBe('done');

      expect(fn).toHaveBeenCalledTimes(1);
      expect(client.transactions).toEqual([
        { maxWait: 60_000, timeout: 86_400_000 }
      ]);
    });

    test('runs the function outside of the transaction holding the lock', async () => {
      const client = createClient();
      const transaction = client.$transaction;
      // As the client of the database, whose queries run in the transaction of the call
      client.$transaction = (fn, options) =>
        runInTransaction(
          { tx: {}, commitCallbacks: new Map(), rollbackCallbacks: [] },
          () => transaction(fn, options)
        );
      const current: unknown[] = [];

      await withDatabaseLock(
        client,
        DatabaseType.PostgreSQL,
        lock,
        async () => {
          current.push(currentTransaction());
          await Promise.resolve();
          current.push(currentTransaction());
        }
      );

      expect(current).toEqual([undefined, undefined]);
    });

    test('takes the application lock of SQL Server, failing in the database when it is not granted', async () => {
      const client = createClient();

      await withDatabaseLock(
        client,
        DatabaseType.SQLServer,
        lock,
        async () => {}
      );

      expect(client.statements).toEqual([
        expect.stringContaining("sp_getapplock @Resource = N'appweaver:jobs'")
      ]);
      expect(client.statements[0]).toContain(
        "THROW 50000, 'The lock of the jobs was not granted', 1"
      );
    });

    test('releases the lock of MySQL, after a failure too', async () => {
      const client = createClient();

      await expect(
        withDatabaseLock(client, DatabaseType.MySQL, lock, async () => {
          throw new Error('boom');
        })
      ).rejects.toThrow('boom');

      expect(client.statements).toEqual([
        "SELECT GET_LOCK('appweaver:jobs', 86400) AS locked",
        "SELECT RELEASE_LOCK('appweaver:jobs') AS released"
      ]);
    });

    test.each([0, null])(
      'fails when MySQL does not grant the lock (%s)',
      async (locked) => {
        const client = createClient(locked);
        const fn = jest.fn();

        await expect(
          withDatabaseLock(client, DatabaseType.MySQL, lock, fn)
        ).rejects.toMatchObject({
          code: 'CONFIGURATION_INVALID',
          message:
            'The lock of the jobs was not granted, another weaver jobs holds it'
        });

        expect(fn).not.toHaveBeenCalled();
        // Not held, so not released
        expect(client.statements).toHaveLength(1);
      }
    );

    test('runs at once on SQLite, which has no lock', async () => {
      const client = createClient();

      await expect(
        withDatabaseLock(client, DatabaseType.Sqlite, lock, async () => 1)
      ).resolves.toBe(1);

      expect(client.transactions).toEqual([]);
    });
  });
});
