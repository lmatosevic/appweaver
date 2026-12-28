jest.mock('../../database/create-client', () => ({
  createClient: jest.fn()
}));

import * as common from '@appweaver/common';
import { ApplicationError, ErrorCode, DatabaseError } from '@appweaver/common';
import { PrismaDatabase } from '../../database/prisma-database';
import { createClient } from '../../database/create-client';
import {
  afterCommit,
  afterRollback,
  currentTransaction
} from '@appweaver/core/internal';

/** A Prisma client stand-in, running each transaction on its own client. */
function createRoot() {
  const tx = {
    post: { create: jest.fn(async () => ({ id: 1 })) },
    $queryRaw: jest.fn()
  };
  const root = {
    post: { create: jest.fn(async () => ({ id: 2 })) },
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    $on: jest.fn(),
    $extends: jest.fn(),
    $queryRaw: jest.fn(),
    $transaction: jest.fn(async (arg: any, _options?: any) =>
      typeof arg === 'function' ? arg(tx) : Promise.all(arg)
    )
  };
  return { root, tx };
}

describe('prisma-database', () => {
  let db: PrismaDatabase;
  let root: ReturnType<typeof createRoot>['root'];
  let tx: ReturnType<typeof createRoot>['tx'];

  const overrides = (common as any).configOverrides as Record<string, unknown>;

  beforeEach(() => {
    ({ root, tx } = createRoot());
    (createClient as jest.Mock).mockReturnValue(root);
    db = new PrismaDatabase();
    overrides.DATABASE_TYPE = common.DatabaseType.PostgreSQL;
    overrides.TELEMETRY_INSTRUMENTATIONS_DATABASE = false;
  });

  afterEach(() => {
    delete overrides.DATABASE_TYPE;
    delete overrides.TELEMETRY_INSTRUMENTATIONS_DATABASE;
  });

  describe('onInit', () => {
    let error: jest.SpyInstance;

    beforeEach(() => {
      error = jest
        .spyOn(common.createLogger('database'), 'error')
        .mockImplementation();
    });

    afterEach(() => {
      error.mockRestore();
      delete overrides.DATABASE_URL;
      delete overrides.DATABASE_REQUIRED_ON_START;
    });

    test('connects and checks the connection', async () => {
      await db.onInit();

      expect(root.$connect).toHaveBeenCalled();
      expect(root.$queryRaw).toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });

    test('logs an unreachable database and creates a new client for the next query', async () => {
      overrides.DATABASE_URL =
        'postgresql://helpdesk:secret@localhost:5432/helpdesk';
      const failure = new Error('pool timeout');
      root.$queryRaw.mockRejectedValue(failure);

      await expect(db.onInit()).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledWith(
        failure,
        'Cannot connect to the postgresql database at ' +
          'postgresql://helpdesk:********@localhost:5432/helpdesk'
      );
      expect(root.$disconnect).toHaveBeenCalled();

      const next = createRoot().root;
      (createClient as jest.Mock).mockReturnValue(next);
      await db.client<any>().post.create({});
      expect(next.post.create).toHaveBeenCalled();
    });

    test('fails the start on an unreachable database the start requires', async () => {
      overrides.DATABASE_REQUIRED_ON_START = true;
      overrides.DATABASE_URL =
        'postgresql://helpdesk:secret@localhost:5432/helpdesk';
      const failure = new Error('ECONNREFUSED');
      root.$connect.mockRejectedValue(failure);

      const rejection = await db.onInit().catch((e: unknown) => e);

      expect(rejection).toBeInstanceOf(DatabaseError);
      expect(rejection).toMatchObject({
        code: ErrorCode.DatabaseUnavailable,
        message:
          'Cannot connect to the postgresql database at ' +
          'postgresql://helpdesk:********@localhost:5432/helpdesk, which the start requires ' +
          '(database.requiredOnStart)',
        cause: failure
      });
      // The error is the one of the start, not logged twice
      expect(error).not.toHaveBeenCalled();
      expect(root.$disconnect).toHaveBeenCalled();
    });

    test('starts with a reachable database the start requires', async () => {
      overrides.DATABASE_REQUIRED_ON_START = true;

      await expect(db.onInit()).resolves.toBeUndefined();

      expect(root.$queryRaw).toHaveBeenCalled();
    });

    test('fails the start on a client that cannot be loaded', async () => {
      const invalid = new common.ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'Cannot load the Prisma client'
      );
      (createClient as jest.Mock).mockImplementation(() => {
        throw invalid;
      });

      await expect(db.onInit()).rejects.toBe(invalid);
      expect(error).not.toHaveBeenCalled();
    });

    test('logs a failed connect and a failed disconnect', async () => {
      root.$connect.mockRejectedValue(new Error('ECONNREFUSED'));
      root.$disconnect.mockRejectedValue(new Error('not connected'));

      await expect(db.onInit()).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledWith(
        expect.any(Error),
        'Cannot connect to the postgresql database'
      );
      expect(root.$queryRaw).not.toHaveBeenCalled();
    });

    test('hides the password parameter of a SQL Server URL', async () => {
      overrides.DATABASE_TYPE = common.DatabaseType.SQLServer;
      overrides.DATABASE_URL =
        'sqlserver://localhost:1433;database=app;user=sa;password=secret;encrypt=true';
      root.$queryRaw.mockRejectedValue(new Error('failed'));

      await db.onInit();

      expect(error.mock.calls[0][1]).toContain(
        'sqlserver://localhost:1433;database=app;user=sa;password=********;encrypt=true'
      );
    });
  });

  describe('client', () => {
    test('extends the client of SQL Server only', async () => {
      const extended = { ...root, post: { create: jest.fn(async () => 3) } };
      root.$extends.mockReturnValue(extended);

      await db.client<any>().post.create({});
      expect(root.$extends).not.toHaveBeenCalled();

      overrides.DATABASE_TYPE = common.DatabaseType.SQLServer;
      db = new PrismaDatabase();

      await expect(db.client<any>().post.create({})).resolves.toBe(3);
      expect(root.$extends).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'appweaver-sqlserver' })
      );
    });

    test('extends the client with the telemetry of its operations', async () => {
      overrides.TELEMETRY_INSTRUMENTATIONS_DATABASE = true;
      const extended = { ...root, post: { create: jest.fn(async () => 4) } };
      root.$extends.mockReturnValue(extended);

      await expect(db.client<any>().post.create({})).resolves.toBe(4);
      expect(root.$extends).toHaveBeenCalledTimes(1);
      expect(root.$extends).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'appweaver-telemetry' })
      );
    });

    test('runs the queries on the connection outside a transaction', async () => {
      await expect(db.client<any>().post.create({})).resolves.toEqual({
        id: 2
      });
      expect(tx.post.create).not.toHaveBeenCalled();
    });

    test('runs the queries in the current transaction', async () => {
      await db.transaction(async () => {
        await expect(db.client<any>().post.create({})).resolves.toEqual({
          id: 1
        });
      });
      expect(root.post.create).not.toHaveBeenCalled();
    });

    test('keeps the connection members on the connection', async () => {
      await db.transaction(async () => {
        await db.client<any>().$on('query', jest.fn());
        await db.client<any>().$queryRaw`SELECT 1`;
      });

      expect(root.$on).toHaveBeenCalled();
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(root.$queryRaw).not.toHaveBeenCalled();
    });

    test('starts a transaction for a callback outside of one', async () => {
      const result = await db
        .client<any>()
        .$transaction(async (client: any) => {
          expect(client).toBe(tx);
          expect(currentTransaction()).toBeDefined();
          return 'done';
        });

      expect(result).toBe('done');
      expect(root.$transaction).toHaveBeenCalledTimes(1);
    });

    test('joins the current transaction with a callback or a batch', async () => {
      await db.transaction(async () => {
        await db.client<any>().$transaction(async (client: any) => {
          expect(client).toBe(tx);
        });
        await expect(
          db
            .client<any>()
            .$transaction([Promise.resolve(1), Promise.resolve(2)])
        ).resolves.toEqual([1, 2]);
      });

      expect(root.$transaction).toHaveBeenCalledTimes(1);
    });

    test('runs a batch outside a transaction on the connection', async () => {
      await db.client<any>().$transaction([Promise.resolve(1)]);

      expect(root.$transaction).toHaveBeenCalledWith(
        [expect.any(Promise)],
        undefined
      );
    });
  });

  describe('transaction', () => {
    test('passes the options to the transaction', async () => {
      await db.transaction(async () => undefined, {
        isolationLevel: 'RepeatableRead',
        timeout: 1000,
        maxWait: 200
      });

      expect(root.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'RepeatableRead',
        timeout: 1000,
        maxWait: 200
      });
    });

    test('leaves the options to the database defaults and the config', async () => {
      await db.transaction(async () => undefined);

      expect(root.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: undefined,
        timeout: undefined,
        maxWait: undefined
      });
    });

    test('always runs serializable on SQLite', async () => {
      overrides.DATABASE_TYPE = common.DatabaseType.Sqlite;

      await db.transaction(async () => undefined);
      await db.transaction(async () => undefined, {
        isolationLevel: 'ReadCommitted'
      });

      for (const [, options] of root.$transaction.mock.calls) {
        expect(options).toMatchObject({ isolationLevel: 'Serializable' });
      }
    });

    test('returns the value of the function and runs the commit callbacks', async () => {
      const onCommit = jest.fn();
      const onRollback = jest.fn();

      const result = await db.transaction(async () => {
        afterCommit(onCommit);
        afterRollback(onRollback);
        expect(onCommit).not.toHaveBeenCalled();
        return 42;
      });

      expect(result).toBe(42);
      expect(onCommit).toHaveBeenCalled();
      expect(onRollback).not.toHaveBeenCalled();
    });

    test('rethrows the error unchanged and runs the rollback callbacks', async () => {
      const error = new ApplicationError('OUT_OF_STOCK', 'Out of stock');
      const onCommit = jest.fn();
      const onRollback = jest.fn();

      await expect(
        db.transaction(async () => {
          afterCommit(onCommit);
          afterRollback(onRollback);
          throw error;
        })
      ).rejects.toBe(error);

      expect(onCommit).not.toHaveBeenCalled();
      expect(onRollback).toHaveBeenCalled();
    });

    test('joins the current transaction when nested', async () => {
      const onCommit = jest.fn();

      await db.transaction(async (outer) => {
        await db.transaction(async (inner) => {
          expect(inner).toBe(outer);
          afterCommit(onCommit);
        });
        expect(onCommit).not.toHaveBeenCalled();
      });

      expect(root.$transaction).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledTimes(1);
    });

    test('rejects a nested transaction with another isolation level', async () => {
      await expect(
        db.transaction(async () => {
          await db.transaction(async () => undefined, {
            isolationLevel: 'Serializable'
          });
        })
      ).rejects.toThrow('Cannot run a Serializable transaction');
    });

    test('runs the function again after a write conflict', async () => {
      const onRollback = jest.fn();
      let attempts = 0;
      root.$transaction.mockImplementation(async (fn: any) => {
        const result = await fn(tx);
        attempts++;
        if (attempts === 1) {
          throw new DatabaseError(
            ErrorCode.DatabaseWriteConflict,
            'Update error',
            {},
            { cause: { code: 'P2034' } }
          );
        }
        return result;
      });

      const result = await db.transaction(
        async () => {
          afterRollback(onRollback);
          return 'done';
        },
        { retries: 2 }
      );

      expect(result).toBe('done');
      expect(root.$transaction).toHaveBeenCalledTimes(2);
      expect(onRollback).toHaveBeenCalledTimes(1);
    });

    test('rethrows a write conflict once the retries ran out', async () => {
      const conflict = { code: 'P2034' };
      root.$transaction.mockRejectedValue(conflict);

      await expect(
        db.transaction(async () => undefined, { retries: 1 })
      ).rejects.toBe(conflict);
      expect(root.$transaction).toHaveBeenCalledTimes(2);
    });

    test('does not retry other errors', async () => {
      root.$transaction.mockRejectedValue(new Error('failed'));

      await expect(
        db.transaction(async () => undefined, { retries: 3 })
      ).rejects.toThrow('failed');
      expect(root.$transaction).toHaveBeenCalledTimes(1);
    });
  });
});
