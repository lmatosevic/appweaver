import path from 'node:path';
import { Type } from 'typebox';
import {
  ConfigurationError,
  DatabaseEvent,
  DatabaseType,
  defineConfig,
  Duration,
  ErrorCode,
  resolveDatabaseType
} from '@appweaver/common';

export const databaseConfig = defineConfig('database', {
  /** Database type. Values: `sqlite`, `postgresql`, `mysql`, `sqlserver`. */
  TYPE: Type.Optional(Type.Enum(DatabaseType)),
  /** Database connection URL/DSN the application queries the data with. Default: `''`. */
  URL: Type.String({ default: '' }),
  /** Database connection URL/DSN of the migrations (`prisma.config.ts`) and of the database setup of `weaver migrate`,
   * i.e. a user owning the tables, or a direct connection beside the pooled one of `URL`. Default: `''` (the `URL`). */
  MIGRATION_URL: Type.String({ default: '' }),
  /** Whether the application manages the structure of the database: its migrations, its seeders, and the full-text
   * indexes, geometry triggers and hypertables of the models. `false` for an application using the database another
   * application manages: `weaver migrate`, `weaver migration new|verify|reset` and `weaver seed` are refused, and a
   * start only checks what the managing application sets up. Default: `true`. */
  MANAGED: Type.Boolean({ default: true }),
  /** Where `weaver generate` takes the Prisma schema from: `models` builds it from the resource models, `database`
   * reads it from the database of another system (`prisma db pull`), which the application then never manages.
   * Default: `'models'`. */
  SCHEMA_SOURCE: Type.Union(
    [Type.Literal('models'), Type.Literal('database')],
    { default: 'models' }
  ),
  /** The framework models whose tables are kept while their feature is off, so a migration does not drop them:
   * `ApiKey`, `OneTimeToken`, `AuthSession`, `ConnectedAccount`, `TwoFactorMethod` (with `TwoFactorRecoveryCode`
   * and `TrustedDevice`) and `AuditLog` (with `AuditChange`). Default: `[]`. */
  KEEP_TABLES: Type.Array(
    Type.Union([
      Type.Literal('ApiKey'),
      Type.Literal('OneTimeToken'),
      Type.Literal('AuthSession'),
      Type.Literal('ConnectedAccount'),
      Type.Literal('TwoFactorMethod'),
      Type.Literal('AuditLog')
    ]),
    { default: [] }
  ),
  /** Path to a Prisma schema file. Default: `'./database/schema.prisma'`. */
  SCHEMA_PATH: Type.String({
    default: './database/schema.prisma'
  }),
  /** Path to the database migrations directory. Default: `'./database/migrations'`. */
  MIGRATIONS_DIR_PATH: Type.String({
    default: './database/migrations'
  }),
  /** Path to the SQL migrations directory, applied by `weaver migrate` after the Prisma migrations. Default:
   * `'./database/sql'`. */
  SQL_DIR_PATH: Type.String({
    default: './database/sql'
  }),
  /** Path to the database seeders directory. Default: `'./database/seeders'`. */
  SEEDERS_DIR_PATH: Type.String({
    default: './database/seeders'
  }),
  /** Warn about a seeder changed after it ran, until `weaver seed --fix-warnings` records its new checksum, instead
   * of recording it right away. Default: `false`. */
  SEEDERS_STRICT_CHECKSUMS: Type.Boolean({ default: false }),
  /** Path for generated Prisma client output. Default: `'./database/client'`. */
  CLIENT_OUTPUT_DIR_PATH: Type.String({
    default: './database/client'
  }),
  /** Module the generated Prisma client is loaded from instead of `clientOutputDirPath`, i.e. `@acme/domain/client`,
   * the client a package shares with every application of one database. `weaver generate` then writes the Prisma
   * schema without generating a client. Default: `''`. */
  CLIENT_MODULE: Type.String({ default: '' }),
  /** Max wait time for acquiring a transaction lock, milliseconds or a duration string. Default: `2000` (2 sec). */
  TRANSACTION_MAX_WAIT: Duration({ default: 2000 }),
  /** Transaction timeout, milliseconds or a duration string. Default: `5000` (5 sec). */
  TRANSACTION_TIMEOUT: Duration({ default: 5000 }),
  /** Allow an AI agent to run dangerous Prisma actions, such as a database reset. Disable it in production.
   * Default: `true`. */
  AI_DANGEROUS_ACTIONS_ENABLED: Type.Boolean({ default: true }),
  /** Array of database events to log. Values: `query`, `info`, `warn`, `error`. Default: `[]`. */
  LOG_EVENTS: Type.Array(Type.Enum(DatabaseEvent), {
    default: []
  }),
  /** Duration from which a query is logged as a warning by the `database` logger, milliseconds or a duration string,
   * `0` to disable it. Default: `0`. */
  SLOW_QUERY_THRESHOLD: Duration({ default: 0, minimum: 0 }),
  /** Journal mode of a SQLite database: `wal` flushes the disk far less on a write, and lets the reads run beside it,
   * `delete` is the default of SQLite. The database file keeps its mode, so without a value it stays as it is.
   * Ignored by the other databases. */
  SQLITE_JOURNAL_MODE: Type.Optional(
    Type.Union([Type.Literal('wal'), Type.Literal('delete')])
  ),
  /** Fail the start of the application when the database cannot be reached, instead of logging the error and serving
   * the requests until it can. Default: `false`. */
  REQUIRED_ON_START: Type.Boolean({ default: false }),
  /** Database provider: `auto` or `prisma`, or `none` for an application without a database. Default: `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' })
});

/**
 * Returns the URL the migrations run with: `database.migrationUrl`, or `database.url` when it is not set.
 *
 * @return {string} The connection URL of the migrations.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` when the migration URL points to another type of database, or
 * another database name, than the URL of the application, i.e. an environment overriding one URL but not the other.
 */
export function migrationUrl(): string {
  const url = databaseConfig.URL;
  const migration = databaseConfig.MIGRATION_URL;
  if (!migration || !url) {
    return migration || url;
  }

  // Compared by the URLs alone, since database.type names the type of both
  const type = resolveDatabaseType(undefined, url);
  const migrationType = resolveDatabaseType(undefined, migration);
  const name = databaseName(url);
  const migrationName = databaseName(migration);
  if (type !== migrationType || name !== migrationName) {
    const describe = (dbType: string, dbName?: string) =>
      `the ${dbType} database${dbName ? ` ${dbName}` : ''}`;
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `DATABASE_MIGRATION_URL (config.database.migrationUrl) points to ${describe(migrationType, migrationName)}, ` +
        `while DATABASE_URL (config.database.url) points to ${describe(type, name)}`
    );
  }
  return migration;
}

/**
 * Checks if the application manages the structure of its database, so it runs the migrations and the seeders, and
 * sets up the indexes, triggers and hypertables of the models. It does not with `database.managed` off, or with the
 * schema of another system (`database.schemaSource: 'database'`).
 *
 * @return {boolean} `true` when the application manages its database.
 */
export function isDatabaseManaged(): boolean {
  return databaseConfig.MANAGED && databaseConfig.SCHEMA_SOURCE !== 'database';
}

/**
 * Names the config making the database one another application manages, for the message of what is then refused.
 *
 * @return {string} The config key and its value, i.e. `database.managed is false`.
 */
export function unmanagedDatabaseReason(): string {
  return databaseConfig.SCHEMA_SOURCE === 'database'
    ? "database.schemaSource is 'database'"
    : 'database.managed is false';
}

/** The name of the database of a connection URL, or the path of a SQLite file. */
function databaseName(url: string): string | undefined {
  if (/^sqlserver:/i.test(url)) {
    return /;\s*(?:database|initial catalog)\s*=\s*([^;]+)/i
      .exec(url)?.[1]
      ?.trim();
  }
  if (/^(postgres(ql)?|mysql|mariadb):/i.test(url)) {
    try {
      return decodeURIComponent(new URL(url).pathname.slice(1)) || undefined;
    } catch {
      return undefined;
    }
  }
  // With forward slashes on every platform, so a Windows path compares and reads the same
  const file = url
    .replace(/^file:/, '')
    .split('?')[0]
    .replace(/\\/g, '/');
  return path.posix.normalize(file);
}

/** A framework model whose table `database.keepTables` may keep while its feature is off. */
export type KeptTable = (typeof databaseConfig.KEEP_TABLES)[number];

/**
 * Checks if `database.keepTables` keeps the table of a framework model while its feature is off.
 *
 * @param {KeptTable} model - The framework model.
 * @return {boolean} `true` when the table is kept.
 */
export function keepsTable(model: KeptTable): boolean {
  return databaseConfig.KEEP_TABLES.includes(model);
}
