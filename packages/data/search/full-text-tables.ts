import fs from 'node:fs';
import path from 'node:path';
import { DatabaseType, resolveDatabaseType } from '@appweaver/common';
import { databaseConfig } from '../database/database-config';
import { PrismaDatabase } from '../database/prisma-database';
import { isFullTextTable } from './full-text-dialect';

/**
 * Lists the tables of the full-text indexes of SQLite in the database (the FTS5 tables, their shadow tables and the
 * keys of the string ids), which Prisma must leave out of its migrations. The full-text indexes of the other databases
 * are no tables.
 *
 * @param {Object} client - The Prisma client.
 * @param {DatabaseType} type - The database type.
 * @return {Promise<string[]>} The table names, sorted.
 */
export async function fullTextTables(
  client: { $queryRawUnsafe(sql: string): Promise<unknown> },
  type: DatabaseType
): Promise<string[]> {
  if (type !== DatabaseType.Sqlite) {
    return [];
  }
  const rows = (await client.$queryRawUnsafe(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%\\_fts\\_%' ESCAPE '\\'`
  )) as { name: string }[];
  return rows
    .map(({ name }) => name)
    .filter(isFullTextTable)
    .sort();
}

/**
 * Lists the tables of the full-text indexes in the database of `database.url`, i.e. set to the migration URL by the
 * CLI, without creating the file of a SQLite database that does not exist.
 *
 * @return {Promise<string[]>} The table names, sorted, none out of SQLite.
 */
export async function listFullTextTables(): Promise<string[]> {
  const type = resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL);
  const file = (databaseConfig.URL || 'file:./sqlite.db').replace(
    /^file:(\/\/)?|\?.*$/g,
    ''
  );
  if (type !== DatabaseType.Sqlite || !fs.existsSync(path.resolve(file))) {
    return [];
  }
  const database = new PrismaDatabase();
  try {
    return await fullTextTables(database.client<any>(), type);
  } finally {
    await database.disconnect();
  }
}
