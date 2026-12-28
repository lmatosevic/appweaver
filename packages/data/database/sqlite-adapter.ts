import fs from 'node:fs';
import { SqlDriverAdapterFactory } from '@prisma/client/runtime/client';
import {
  appConfig,
  createLogger,
  Ctor,
  DatabaseError,
  DatabaseType,
  ErrorCode,
  requireModule,
  resolveDatabaseType,
  Runtime
} from '@appweaver/common';
import { databaseConfig, migrationUrl } from './database-config';

const logger = createLogger('database');

const DEFAULT_URL = 'file:./sqlite.db';

type SqliteConnection = Awaited<ReturnType<SqlDriverAdapterFactory['connect']>>;

/**
 * Creates the Prisma adapter of a SQLite database: `libsql` on Bun, `better-sqlite3` otherwise.
 *
 * @param {string} url - The URL of the database, `file:./sqlite.db` when empty.
 * @return {SqlDriverAdapterFactory} The adapter, opening its connections in the journal mode of the config.
 */
export function sqliteAdapter(url: string): SqlDriverAdapterFactory {
  return withJournalMode(createAdapter(url));
}

/**
 * Prepares the database of the migrations for `prisma migrate reset`, which empties the file of a SQLite database
 * under its write-ahead log and leaves it malformed or without its tables. The log is written back into the file and
 * removed, the next connection of the application turning it on again. Nothing is done for any other database.
 *
 * @throws {DatabaseError} `DATABASE_OPERATION_FAILED` while another process has the database open.
 */
export async function prepareDatabaseReset(): Promise<void> {
  const url = migrationUrl() || DEFAULT_URL;
  const file = url.replace(/^file:/, '').split('?')[0];
  if (
    resolveDatabaseType(databaseConfig.TYPE, url) !== DatabaseType.Sqlite ||
    !fs.existsSync(file)
  ) {
    return;
  }

  const connection = await createAdapter(url).connect();
  try {
    // A file that is no database has no log, and is replaced by the reset
    const mode = await journalMode(connection).catch(() => undefined);
    if (mode === 'wal') {
      await journalMode(connection, 'delete');
    }
  } catch (error) {
    throw new DatabaseError(
      ErrorCode.DatabaseOperationFailed,
      `Cannot reset the SQLite database ${file} while another process has it open, stop the application first`,
      undefined,
      { cause: error }
    );
  } finally {
    await connection.dispose();
  }
}

function createAdapter(url: string): SqlDriverAdapterFactory {
  const adapter: Ctor =
    appConfig.RUNTIME === Runtime.Bun
      ? requireModule('@prisma/adapter-libsql', true).value.PrismaLibSql
      : requireModule('@prisma/adapter-better-sqlite3', true).value
          .PrismaBetterSqlite3;
  return new adapter({ url: url || DEFAULT_URL });
}

/**
 * Sets the journal mode of `database.sqliteJournalMode` on every connection of an adapter. A database that cannot
 * change its mode, i.e. one another process has open, is still used in the mode it has.
 */
function withJournalMode(
  adapter: SqlDriverAdapterFactory
): SqlDriverAdapterFactory {
  const mode = databaseConfig.SQLITE_JOURNAL_MODE;
  if (!mode) {
    return adapter;
  }

  const connect = adapter.connect.bind(adapter);
  adapter.connect = async () => {
    const connection = await connect();
    try {
      const current = await journalMode(connection, mode);
      if (current !== mode) {
        logger.warn(
          `The SQLite database stays in the journal mode ${current}, not ${mode}`
        );
      }
    } catch (error) {
      logger.warn(
        error,
        `Cannot set the journal mode of the SQLite database to ${mode}, which needs the only connection to it`
      );
    }
    return connection;
  };
  return adapter;
}

/** Sets the journal mode of a database when one is given, and returns the one in use, which may stay another one. */
async function journalMode(
  connection: SqliteConnection,
  mode?: 'wal' | 'delete'
): Promise<unknown> {
  const { rows } = await connection.queryRaw({
    sql: `PRAGMA journal_mode${mode ? ` = ${mode}` : ''}`,
    args: [],
    argTypes: []
  });
  return rows[0]?.[0];
}
