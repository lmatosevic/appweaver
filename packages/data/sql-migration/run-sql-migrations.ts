import path from 'node:path';
import {
  appConfig,
  resolveDatabaseType,
  resolveSourcePath
} from '@appweaver/common';
import { discoverModules } from '@appweaver/core';
import { databaseConfig } from '../database/database-config';
import { PrismaDatabase } from '../database/prisma-database';
import {
  applySqlMigrations,
  ApplySqlMigrationsOptions,
  collectSqlMigrations,
  SqlMigrationClient,
  SqlMigrationFile,
  SqlMigrationResult,
  SqlSource
} from './sql-migrations';

/**
 * The directories of the SQL migrations: the `sql` of the enabled modules, then `database.sqlDirPath`.
 *
 * @return {Promise<SqlSource[]>} The directories.
 */
export async function sqlMigrationSources(): Promise<SqlSource[]> {
  const scanPath = resolveSourcePath(
    appConfig.BUILD_PATH,
    appConfig.SOURCE_PATH,
    undefined,
    './dist/src'
  );
  const modules = await discoverModules({ scanPath });
  return [
    ...modules.flatMap(({ module }) =>
      module.sql ? [{ dir: module.sql, module: module.name }] : []
    ),
    { dir: path.resolve(databaseConfig.SQL_DIR_PATH) }
  ];
}

/**
 * The SQL migrations of the project for its database, without connecting to it.
 *
 * @return {Promise<SqlMigrationFile[]>} The files.
 */
export async function sqlMigrationFiles(): Promise<SqlMigrationFile[]> {
  return collectSqlMigrations(
    await sqlMigrationSources(),
    resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL)
  );
}

/**
 * Applies the pending SQL migrations of the project with the connection of `database.url`, i.e. set to the migration
 * URL by `weaver migrate`.
 *
 * @param {ApplySqlMigrationsOptions} [options={}] - The dry run and the checksum fixes.
 * @return {Promise<SqlMigrationResult>} The applied (or pending, on a dry run) and the fixed migrations.
 */
export async function runSqlMigrations(
  options: ApplySqlMigrationsOptions = {}
): Promise<SqlMigrationResult> {
  const sources = await sqlMigrationSources();
  const type = resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL);
  if (collectSqlMigrations(sources, type).length === 0) {
    return { applied: [], fixed: [] };
  }
  const database = new PrismaDatabase();
  try {
    return await applySqlMigrations(
      database.client<SqlMigrationClient>(),
      sources,
      type,
      options
    );
  } finally {
    await database.disconnect();
  }
}
