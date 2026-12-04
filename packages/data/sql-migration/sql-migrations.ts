import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ConfigurationError,
  createLogger,
  DatabaseType,
  ErrorCode
} from '@appweaver/common';
import { splitSqlStatements } from './split-statements';

const logger = createLogger('database');

/** The directories of the repeatable files, applied in this order after the versioned ones (`columns/` and `indexes/`
 * hold the generated columns and the expression indexes `weaver generate` writes). */
const REPEATABLE_DIRS = [
  'functions',
  'columns',
  'indexes',
  'views',
  'triggers'
];

const DATABASE_TYPES = Object.values(DatabaseType) as string[];

/** The transactions of the migrations, an index created on a large table, and of the lock, waiting for another run:
 * a day, under the 24.8 days a timer can wait. */
const MIGRATION_TRANSACTION = { maxWait: 60_000, timeout: 86_400_000 };

/** The name of the lock two runs of the migrations take in turn. */
const LOCK_NAME = 'appweaver:sql-migrations';

/**
 * The statements taking the lock of the migrations in a transaction, waiting for the run holding it, released when it
 * ends, or by `release` on MySQL, whose `acquire` answers whether it got the lock. SQLite has none, a second run
 * waiting for the writes of the first one on the file.
 */
const MIGRATION_LOCKS: Partial<
  Record<DatabaseType, { acquire: string; release?: string }>
> = {
  [DatabaseType.PostgreSQL]: {
    acquire: `SELECT pg_advisory_xact_lock(hashtext('${LOCK_NAME}'))`
  },
  [DatabaseType.MySQL]: {
    acquire: `SELECT GET_LOCK('${LOCK_NAME}', 86400) AS locked`,
    release: `SELECT RELEASE_LOCK('${LOCK_NAME}') AS released`
  },
  [DatabaseType.SQLServer]: {
    acquire: `DECLARE @result int; EXEC @result = sp_getapplock @Resource = N'${LOCK_NAME}', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 86400000; IF @result < 0 THROW 50000, 'The lock of the SQL migrations was not granted', 1;`
  }
};

/** The first line of a file run outside of a transaction, i.e. `CREATE INDEX CONCURRENTLY`. */
const NO_TRANSACTION = /^\s*--\s*appweaver:no-transaction\b/;

/** A directory of SQL migrations, of the application or of a module. */
export type SqlSource = {
  /** The absolute path of the directory */
  dir: string;
  /** The name of the module shipping it, prefixing the names of its files */
  module?: string;
};

/** A SQL migration to apply: the file of the current database of a version, or a repeatable file. */
export type SqlMigrationFile = {
  /** The name it is recorded under, without the database suffix: `[<module>/]<version>_<name>` or `views/<name>` */
  name: string;
  /** The path of the file */
  path: string;
  /** The content of the file */
  sql: string;
  /** The SHA-256 of the content, its line endings normalized */
  checksum: string;
  /** Applied again whenever its checksum changes, a file of `functions/`, `views/` or `triggers/` */
  repeatable: boolean;
  /** Run outside of a transaction, its first line being `-- appweaver:no-transaction` */
  noTransaction: boolean;
};

/** An applied migration, as recorded. */
export type AppliedSqlMigration = { name: string; checksum: string };

/** The migrations to apply, the changed files and the changed versioned ones refused. */
export type SqlMigrationPlan = {
  pending: SqlMigrationFile[];
  /** The versioned files changed after they were applied */
  changed: SqlMigrationFile[];
};

/**
 * Collects the SQL migrations of the sources for a database, in their order: the sources in turn, the versioned files
 * of each by version, then its repeatable files. A file is `<version>_<name>[.<database>].sql`, the variant of the
 * database replacing the generic file, a version without either skipped.
 *
 * @param {SqlSource[]} sources - The directories, the ones of the modules first.
 * @param {DatabaseType} type - The database.
 * @return {SqlMigrationFile[]} The files to consider.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a file of an unknown database suffix or another name.
 */
export function collectSqlMigrations(
  sources: SqlSource[],
  type: DatabaseType
): SqlMigrationFile[] {
  const files: SqlMigrationFile[] = [];
  for (const source of sources) {
    if (!fs.existsSync(source.dir)) {
      continue;
    }
    files.push(...collectDir(source, '', type, false));
    for (const dir of REPEATABLE_DIRS) {
      files.push(...collectDir(source, dir, type, true));
    }
  }
  return files;
}

/**
 * Plans the migrations against the recorded ones: a new file is pending, a repeatable file whose checksum changed is
 * pending again, and a versioned file whose checksum changed is refused, unless `fixChecksums` records its new one.
 *
 * @param {SqlMigrationFile[]} files - The collected files.
 * @param {AppliedSqlMigration[]} applied - The recorded migrations.
 * @return {SqlMigrationPlan} The plan.
 */
export function planSqlMigrations(
  files: SqlMigrationFile[],
  applied: AppliedSqlMigration[]
): SqlMigrationPlan {
  const recorded = new Map(applied.map((row) => [row.name, row.checksum]));
  const pending: SqlMigrationFile[] = [];
  const changed: SqlMigrationFile[] = [];
  for (const file of files) {
    const checksum = recorded.get(file.name);
    if (checksum === undefined) {
      pending.push(file);
    } else if (checksum !== file.checksum) {
      (file.repeatable ? pending : changed).push(file);
    }
  }
  return { pending, changed };
}

/** The client the migrations are applied and recorded with, a Prisma client of the project. */
export type SqlMigrationClient = {
  $executeRawUnsafe(sql: string): Promise<unknown>;
  $queryRawUnsafe(sql: string): Promise<unknown>;
  $transaction<T>(
    fn: (tx: SqlMigrationClient) => Promise<T>,
    options?: { maxWait?: number; timeout?: number }
  ): Promise<T>;
  sqlMigration: {
    findMany(args?: object): Promise<AppliedSqlMigration[]>;
    upsert(args: object): Promise<unknown>;
  };
};

export type ApplySqlMigrationsOptions = {
  /** Lists the pending migrations without applying them */
  dryRun?: boolean;
  /** Records the new checksum of a versioned file changed after it was applied, instead of failing */
  fixChecksums?: boolean;
};

export type SqlMigrationResult = {
  /** The migrations applied, or pending on a dry run */
  applied: SqlMigrationFile[];
  /** The versioned files whose new checksum was recorded */
  fixed: SqlMigrationFile[];
};

/**
 * Applies the pending SQL migrations of the sources, each in a transaction where the database has transactional DDL
 * (not on MySQL, nor for a `-- appweaver:no-transaction` file), recorded in the `SqlMigration` model. A run takes a
 * lock of the database first (an advisory lock on PostgreSQL, `GET_LOCK` on MySQL, `sp_getapplock` on SQL Server), so
 * two runs started together apply a file once, the second one waiting for the first.
 *
 * @param {SqlMigrationClient} client - The Prisma client.
 * @param {SqlSource[]} sources - The directories, the ones of the modules first.
 * @param {DatabaseType} type - The database.
 * @param {ApplySqlMigrationsOptions} [options={}] - The dry run and the checksum fixes.
 * @return {Promise<SqlMigrationResult>} The applied and the fixed migrations.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a versioned file changed after it was applied, naming
 * `--fix-checksums`.
 */
export async function applySqlMigrations(
  client: SqlMigrationClient,
  sources: SqlSource[],
  type: DatabaseType,
  options: ApplySqlMigrationsOptions = {}
): Promise<SqlMigrationResult> {
  const files = collectSqlMigrations(sources, type);
  if (files.length === 0) {
    return { applied: [], fixed: [] };
  }
  if (options.dryRun) {
    return applyPlan(client, files, type, options);
  }
  return withMigrationLock(client, type, () =>
    applyPlan(client, files, type, options)
  );
}

/** Plans the files against the recorded migrations, then applies the pending ones. */
async function applyPlan(
  client: SqlMigrationClient,
  files: SqlMigrationFile[],
  type: DatabaseType,
  options: ApplySqlMigrationsOptions
): Promise<SqlMigrationResult> {
  const applied = await client.sqlMigration
    .findMany({ select: { name: true, checksum: true } })
    // A database not migrated yet has no table: every file is pending
    .catch((error: unknown) => {
      if (options.dryRun) {
        return [];
      }
      throw error;
    });
  const plan = planSqlMigrations(files, applied);

  if (plan.changed.length > 0 && !options.fixChecksums) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The SQL migrations ${plan.changed.map((file) => file.name).join(', ')} changed after they were applied: ` +
        'revert them and add a new migration, or record their new checksums with --fix-checksums'
    );
  }
  if (options.dryRun) {
    return { applied: plan.pending, fixed: plan.changed };
  }

  for (const file of plan.changed) {
    await record(client, file, 0);
  }
  for (const file of plan.pending) {
    const started = Date.now();
    const statements = splitSqlStatements(file.sql, type);
    const run = async (tx: SqlMigrationClient) => {
      for (const statement of statements) {
        await tx.$executeRawUnsafe(statement);
      }
      await record(tx, file, Date.now() - started);
    };
    try {
      if (file.noTransaction || type === DatabaseType.MySQL) {
        await run(client);
      } else {
        await client.$transaction(run, MIGRATION_TRANSACTION);
      }
    } catch (error) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The SQL migration ${file.name} failed: ${(error as Error).message}`,
        {},
        { cause: error }
      );
    }
    logger.info({ migration: file.name }, 'SQL migration applied');
  }
  return { applied: plan.pending, fixed: plan.changed };
}

/**
 * Runs a function holding the lock of the migrations, in a transaction of its own kept open until it ends, the
 * migrations running on the other connections of the client.
 */
async function withMigrationLock<T>(
  client: SqlMigrationClient,
  type: DatabaseType,
  fn: () => Promise<T>
): Promise<T> {
  const lock = MIGRATION_LOCKS[type];
  if (!lock) {
    return fn();
  }
  return client.$transaction(async (tx) => {
    if (!lock.release) {
      await tx.$executeRawUnsafe(lock.acquire);
    } else {
      // GET_LOCK answers 0 when it timed out
      const [row] = (await tx.$queryRawUnsafe(lock.acquire)) as {
        locked: unknown;
      }[];
      if (Number(row?.locked) !== 1) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          'The lock of the SQL migrations was not granted, another weaver migrate holds it'
        );
      }
    }
    try {
      return await fn();
    } finally {
      if (lock.release) {
        await tx.$queryRawUnsafe(lock.release);
      }
    }
  }, MIGRATION_TRANSACTION);
}

/** The objects the SQL migrations create, which Prisma does not know. */
export type SqlCreatedObjects = {
  /** The columns added to a table */
  columns: string[];
  /** The indexes */
  indexes: string[];
  /** The table of each object, as `column x`, `index y` or `trigger z`, the ones a table redefinition drops */
  tables?: Record<string, string>;
};

/**
 * The names of the columns, the indexes and the triggers the SQL migrations create, so a Prisma migration dropping
 * one is caught.
 *
 * @param {SqlMigrationFile[]} files - The collected files.
 * @return {SqlCreatedObjects} The names, unquoted, with their tables.
 */
export function sqlCreatedObjects(
  files: SqlMigrationFile[]
): SqlCreatedObjects {
  const name = String.raw`[\`"\[]?([\w$]+)[\`"\]]?`;
  const table = String.raw`(?:[\w"\`\[\]]+\.)?${name}`;
  const indexes = new Set<string>();
  const columns = new Set<string>();
  const tables: Record<string, string> = {};
  const isConstraint = (word: string) =>
    /^(CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|INDEX)$/i.test(word);
  for (const { sql } of files) {
    for (const match of sql.matchAll(
      new RegExp(
        String.raw`CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${name}(?:\s+ON\s+(?:ONLY\s+)?${table})?`,
        'gi'
      )
    )) {
      indexes.add(match[1]);
      if (match[2]) {
        tables[`index ${match[1]}`] = match[2];
      }
    }
    for (const match of sql.matchAll(
      new RegExp(
        String.raw`ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${name}`,
        'gi'
      )
    )) {
      if (!isConstraint(match[1])) {
        columns.add(match[1]);
      }
    }
    for (const match of sql.matchAll(
      new RegExp(
        String.raw`ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${table}\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${name}`,
        'gi'
      )
    )) {
      if (!isConstraint(match[2])) {
        tables[`column ${match[2]}`] = match[1];
      }
    }
    for (const match of sql.matchAll(
      new RegExp(
        String.raw`CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?${name}[\s\S]*?\sON\s+${table}`,
        'gi'
      )
    )) {
      tables[`trigger ${match[1]}`] = match[2];
    }
  }
  return { columns: [...columns], indexes: [...indexes], tables };
}

/**
 * The objects of the SQL migrations a SQL script of Prisma drops: the dropped columns and indexes, and on SQLite the
 * columns, the indexes and the triggers of a table the script redefines (copies into a new table, dropping the old
 * one with them).
 *
 * @param {string} script - The SQL Prisma plans, i.e. of `prisma migrate diff`.
 * @param {SqlCreatedObjects} created - The objects the SQL migrations create.
 * @return {string[]} The dropped ones, as `column x`, `index y` or `trigger z`, with `of the redefined table t`.
 */
export function droppedSqlObjects(
  script: string,
  created: SqlCreatedObjects
): string[] {
  const dropped: string[] = [];
  const quoted = (value: string) =>
    String.raw`[\`"\[]?${value.replace(/[$]/g, '\\$')}[\`"\]]?`;
  for (const column of created.columns) {
    if (
      new RegExp(String.raw`DROP\s+COLUMN\s+${quoted(column)}`, 'i').test(
        script
      )
    ) {
      dropped.push(`column ${column}`);
    }
  }
  for (const index of created.indexes) {
    if (
      new RegExp(
        String.raw`DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:[\w"\`\[\]]+\.)?${quoted(index)}`,
        'i'
      ).test(script)
    ) {
      dropped.push(`index ${index}`);
    }
  }
  // The RedefineTables of Prisma on SQLite
  const redefined = new Set(
    [
      ...script.matchAll(
        /ALTER\s+TABLE\s+"new_([^"]+)"\s+RENAME\s+TO\s+"([^"]+)"/gi
      )
    ]
      .filter(([, from, to]) => from === to)
      .map(([, , to]) => to.toLowerCase())
  );
  for (const [object, table] of Object.entries(created.tables ?? {})) {
    if (redefined.has(table.toLowerCase()) && !dropped.includes(object)) {
      dropped.push(`${object} of the redefined table ${table}`);
    }
  }
  return dropped;
}

function collectDir(
  source: SqlSource,
  dir: string,
  type: DatabaseType,
  repeatable: boolean
): SqlMigrationFile[] {
  const absolute = path.join(source.dir, dir);
  if (!fs.existsSync(absolute)) {
    return [];
  }
  // The variants of a migration by its name without the database suffix
  const variants = new Map<string, Map<string, string>>();
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) {
      continue;
    }
    const match = /^(.+?)(?:\.([a-z]+))?\.sql$/.exec(entry.name)!;
    const [, base, database] = match;
    if (database !== undefined && !DATABASE_TYPES.includes(database)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The SQL migration ${path.join(dir, entry.name)} has the suffix '${database}', not one of ` +
          DATABASE_TYPES.join(', ')
      );
    }
    if (!repeatable && !/^\d+_[\w-]+$/.test(base)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The SQL migration ${entry.name} is not named <version>_<name>[.<database>].sql`
      );
    }
    const byDatabase = variants.get(base) ?? new Map<string, string>();
    byDatabase.set(database ?? '', path.join(absolute, entry.name));
    variants.set(base, byDatabase);
  }

  const files: SqlMigrationFile[] = [];
  for (const base of [...variants.keys()].sort(compareVersions)) {
    const byDatabase = variants.get(base)!;
    const file = byDatabase.get(type) ?? byDatabase.get('');
    if (!file) {
      continue;
    }
    const sql = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const relative = dir ? `${dir}/${base}` : base;
    files.push({
      name: source.module ? `${source.module}/${relative}` : relative,
      path: file,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
      repeatable,
      noTransaction: NO_TRANSACTION.test(sql)
    });
  }
  return files;
}

/** Orders by the numeric version, then by the name. */
function compareVersions(left: string, right: string): number {
  const version = (name: string) => BigInt(/^\d+/.exec(name)?.[0] ?? '0');
  const a = version(left);
  const b = version(right);
  return a === b ? left.localeCompare(right) : a < b ? -1 : 1;
}

/** Records an applied migration, or the new checksum of a fixed one. */
async function record(
  client: SqlMigrationClient,
  file: SqlMigrationFile,
  duration: number
): Promise<void> {
  const data = {
    checksum: file.checksum,
    appliedAt: new Date(),
    duration
  };
  await client.sqlMigration.upsert({
    where: { name: file.name },
    create: { name: file.name, ...data },
    update: data
  });
}
