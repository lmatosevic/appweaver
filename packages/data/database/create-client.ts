import path from 'node:path';
import {
  PrismaClientOptions,
  SqlDriverAdapterFactory
} from '@prisma/client/runtime/client';
import {
  ConfigurationError,
  Ctor,
  DatabaseEvent,
  DatabaseType,
  ErrorCode,
  isTypeScriptRuntime,
  createLogger,
  requireModule,
  resolveDatabaseType,
  Runtime,
  appConfig
} from '@appweaver/common';
import { databaseConfig } from './database-config';
import { Prisma, PrismaClient } from '../prisma/client/client';

const logger = createLogger('database');

const options: Omit<PrismaClientOptions, 'adapter'> = {
  transactionOptions: {
    maxWait: databaseConfig.TRANSACTION_MAX_WAIT,
    timeout: databaseConfig.TRANSACTION_TIMEOUT
  },
  log: emittedEvents().map((e) => ({ emit: 'event', level: e }))
};

/**
 * Creates and returns a PrismaClient instance based on the configured database type.
 *
 * The database type is determined by the `DATABASE_TYPE` configuration value or,
 * if unspecified, by parsing the `DATABASE_URL` configuration.
 * Supported database types include SQLite, PostgreSQL, and MySQL.
 *
 * @return {PrismaClient} A PrismaClient instance configured for the selected database type.
 */
export function createClient(): PrismaClient {
  const dbType = resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL);
  switch (dbType) {
    case DatabaseType.Sqlite:
      return sqliteClient();
    case DatabaseType.PostgreSQL:
      return postgresClient();
    case DatabaseType.MySQL:
      return mysqlClient();
    case DatabaseType.SQLServer:
      return sqlServerClient();
    default:
      return sqliteClient();
  }
}

/**
 * Initializes and returns an instance of the PrismaClient configured with a Better SQLite3 adapter.
 *
 * This method sets up a database connection using the PrismaBetterSqlite3 adapter with the provided
 * database URL and additional options.
 *
 * @return {PrismaClient} A configured instance of PrismaClient for interacting with the SQLite database.
 */
function sqliteClient(): PrismaClient {
  let sqliteAdapter: Ctor;

  if (appConfig.RUNTIME === Runtime.Bun) {
    const { PrismaLibSql } = requireModule(
      '@prisma/adapter-libsql',
      true
    ).value;
    sqliteAdapter = PrismaLibSql;
  } else {
    const { PrismaBetterSqlite3 } = requireModule(
      '@prisma/adapter-better-sqlite3',
      true
    ).value;
    sqliteAdapter = PrismaBetterSqlite3;
  }

  const adapter = new sqliteAdapter({
    url: databaseConfig.URL || 'file:./sqlite.db'
  });

  return createPrismaClient(adapter);
}

/**
 * Creates and returns an instance of PrismaClient configured with the specified options.
 * The `schema` parameter of the database URL selects the PostgreSQL schema, `public` by default.
 *
 * @return {PrismaClient} An instance of PrismaClient used to interact with a PostgreSQL database.
 */
function postgresClient(): PrismaClient {
  const { PrismaPg } = requireModule('@prisma/adapter-pg', true).value;

  // Prisma Migrate reads the schema from the URL, while the adapter ignores it
  // and would query the "public" schema, so pass it on
  const schema =
    new URL(databaseConfig.URL).searchParams.get('schema') ?? undefined;

  const adapter = new PrismaPg(
    { connectionString: databaseConfig.URL },
    { schema }
  );

  return createPrismaClient(adapter);
}

/**
 * Initializes and returns an instance of PrismaClient configured to use
 * a MariaDB adapter with the specified database connection settings.
 *
 * @return {PrismaClient} A PrismaClient instance configured for MariaDB.
 */
function mysqlClient(): PrismaClient {
  const { PrismaMariaDb } = requireModule(
    '@prisma/adapter-mariadb',
    true
  ).value;

  const dbUrl = new URL(databaseConfig.URL);

  const adapter = new PrismaMariaDb({
    host: dbUrl.hostname,
    port: parseInt(dbUrl.port || '3306', 10),
    user: decodeURIComponent(dbUrl.username),
    password: decodeURIComponent(dbUrl.password),
    database: dbUrl.pathname.slice(1)
  });

  return createPrismaClient(adapter);
}

/**
 * Creates and returns a PrismaClient configured to connect to a SQL Server database.
 *
 * This method uses the Prisma MSSQL adapter with the connection string from config.
 *
 * @return {PrismaClient} An instance of PrismaClient for interacting with the SQL Server database.
 */
function sqlServerClient(): PrismaClient {
  const { PrismaMssql } = requireModule('@prisma/adapter-mssql', true).value;

  const adapter = new PrismaMssql(databaseConfig.URL);

  return createPrismaClient(adapter);
}

/**
 * Creates and returns an instance of PrismaClient configured with the specified SQL driver adapter.
 * The PrismaClient class is loaded from the configured output path relative to the root directory.
 *
 * @param {SqlDriverAdapterFactory} adapter - The SQL driver adapter factory used to configure the PrismaClient.
 * @return {PrismaClient} A configured PrismaClient instance.
 */
function createPrismaClient(adapter: SqlDriverAdapterFactory): PrismaClient {
  const PrismaClient = prismaClientClass();

  const client = new PrismaClient({ adapter, ...options });

  // Add configured Prisma event logging
  for (const event of emittedEvents()) {
    if (event === DatabaseEvent.Query) {
      client.$on(event, logQuery);
    } else {
      client.$on(event, (e: Prisma.LogEvent) => {
        logger[event](e, `Prisma ${event} log`);
      });
    }
  }

  return client;
}

/**
 * Loads the generated PrismaClient class: the one of the module of `database.clientModule`, resolved from the
 * project, otherwise the one generated into `database.clientOutputDirPath`.
 *
 * @return {Ctor} The PrismaClient class of the application.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` when the module of `database.clientModule` cannot be loaded, or
 * exports no `PrismaClient`.
 */
function prismaClientClass(): Ctor {
  const clientModule = databaseConfig.CLIENT_MODULE;
  if (clientModule) {
    const invalid = (reason: string, cause?: unknown) =>
      new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Cannot load the Prisma client of DATABASE_CLIENT_MODULE (config.database.clientModule) '${clientModule}': ` +
          reason,
        undefined,
        { cause }
      );
    let exports: { PrismaClient?: Ctor };
    try {
      // Resolved from the project, which depends on the package, not from this one
      exports = requireModule(
        require.resolve(clientModule, { paths: [process.cwd()] }),
        true
      ).value;
    } catch (error) {
      throw invalid((error as Error).message, error);
    }
    if (typeof exports?.PrismaClient !== 'function') {
      throw invalid('the module exports no PrismaClient');
    }
    return exports.PrismaClient;
  }

  const cwd = process.cwd();
  const mainPath = require.main?.filename || process.argv[1];

  const relativeMainPath = mainPath.replace(`${cwd}${path.sep}`, '');
  const distDirName = relativeMainPath.includes('node_modules')
    ? 'dist'
    : relativeMainPath.split(path.sep)[0];

  const buildDirPath = isTypeScriptRuntime()
    ? ''
    : appConfig.BUILD_PATH || distDirName;

  const testDirPath =
    !isTypeScriptRuntime() && appConfig.ENV === 'test' ? '..' : '';

  // Construct the Prisma client path supporting multiple different ways of running
  // application (JavaScript runtime, TypeScript runtime, tests, from CLI, ...)
  const clientPath = path.join(
    cwd,
    buildDirPath,
    testDirPath,
    databaseConfig.CLIENT_OUTPUT_DIR_PATH,
    'client'
  );

  return requireModule(clientPath, true).value.PrismaClient;
}

/** The events Prisma emits: the logged ones, and the queries to time with a slow query threshold. */
function emittedEvents(): DatabaseEvent[] {
  const events = new Set(databaseConfig.LOG_EVENTS);
  if (databaseConfig.SLOW_QUERY_THRESHOLD > 0) {
    events.add(DatabaseEvent.Query);
  }
  return [...events];
}

/** Logs a query, as a warning without its parameters when it is slow. */
export function logQuery(e: Prisma.QueryEvent): void {
  const threshold = databaseConfig.SLOW_QUERY_THRESHOLD;
  if (threshold > 0 && e.duration >= threshold) {
    logger.warn(
      { query: e.query, duration: e.duration, threshold },
      'Slow database query'
    );
  } else if (databaseConfig.LOG_EVENTS.includes(DatabaseEvent.Query)) {
    logger.debug(e, 'Prisma query');
  }
}
