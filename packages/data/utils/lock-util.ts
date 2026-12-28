import { ConfigurationError, DatabaseType, ErrorCode } from '@appweaver/common';
import { runOutsideTransaction } from '@appweaver/core/internal';

/** The transaction holding a lock while the work runs, waiting for another run: a day, under the 24.8 days a timer
 * can wait. */
const LOCK_TRANSACTION = { maxWait: 60_000, timeout: 86_400_000 };

/** A lock of the database two runs of one command take in turn. */
export type DatabaseLock = {
  /** The name of the lock, i.e. `appweaver:sql-migrations` */
  name: string;
  /** What it guards, for the error of a lock that is not granted, i.e. `the SQL migrations` */
  subject: string;
  /** The command holding it, i.e. `weaver migrate` */
  command: string;
};

/** The transaction a lock is taken in. */
type LockTransaction = {
  $executeRawUnsafe(sql: string): Promise<unknown>;
  $queryRawUnsafe(sql: string): Promise<unknown>;
};

/** The client a lock is taken with, a Prisma client of the project. */
export type LockClient = {
  $transaction<T>(
    fn: (tx: LockTransaction) => Promise<T>,
    options?: { maxWait?: number; timeout?: number }
  ): Promise<T>;
};

/**
 * The statements taking a lock in a transaction, waiting for the run holding it, released when it ends, or by
 * `release` on MySQL, whose `acquire` answers whether it got the lock. SQLite has none, a second run waiting for the
 * writes of the first one on the file.
 */
function lockStatements(
  type: DatabaseType,
  { name, subject }: DatabaseLock
): { acquire: string; release?: string } | undefined {
  switch (type) {
    case DatabaseType.PostgreSQL:
      return { acquire: `SELECT pg_advisory_xact_lock(hashtext('${name}'))` };
    case DatabaseType.MySQL:
      return {
        acquire: `SELECT GET_LOCK('${name}', 86400) AS locked`,
        release: `SELECT RELEASE_LOCK('${name}') AS released`
      };
    case DatabaseType.SQLServer:
      return {
        acquire: `DECLARE @result int; EXEC @result = sp_getapplock @Resource = N'${name}', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 86400000; IF @result < 0 THROW 50000, 'The lock of ${subject} was not granted', 1;`
      };
    default:
      return undefined;
  }
}

/**
 * Runs a function holding a lock of the database (an advisory lock on PostgreSQL, `GET_LOCK` on MySQL,
 * `sp_getapplock` on SQL Server), so two runs started together, i.e. by two instances of a deployment, run it one
 * after the other. The lock is held by a transaction of its own, kept open until the function ends, which runs on
 * the other connections of the client, so the client needs two at least. SQLite has no such lock, the function running
 * at once.
 *
 * @param {LockClient} client - The Prisma client.
 * @param {DatabaseType} type - The database.
 * @param {DatabaseLock} lock - The lock.
 * @param {Function} fn - The function to run.
 * @return {Promise<T>} The result of the function.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` when the lock is not granted.
 */
export async function withDatabaseLock<T>(
  client: LockClient,
  type: DatabaseType,
  lock: DatabaseLock,
  fn: () => Promise<T>
): Promise<T> {
  const statements = lockStatements(type, lock);
  if (!statements) {
    return fn();
  }
  return client.$transaction(async (tx) => {
    if (!statements.release) {
      await tx.$executeRawUnsafe(statements.acquire);
    } else {
      // GET_LOCK answers 0 when it timed out
      const [row] = (await tx.$queryRawUnsafe(statements.acquire)) as {
        locked: unknown;
      }[];
      if (Number(row?.locked) !== 1) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The lock of ${lock.subject} was not granted, another ${lock.command} holds it`
        );
      }
    }
    try {
      // Its queries, and its own transactions, are none of the one holding the lock
      return await runOutsideTransaction(fn);
    } finally {
      if (statements.release) {
        await tx.$queryRawUnsafe(statements.release);
      }
    }
  }, LOCK_TRANSACTION);
}
