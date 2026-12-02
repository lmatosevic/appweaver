import fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseType } from '@appweaver/common';
import { importPackage } from '../utils';

/**
 * Creates an empty SQL migration in `database.sqlDirPath`, `<timestamp>_<name>[.<database>].sql`.
 *
 * @param {string} name - The name of the migration, a word of letters, digits, `_` and `-`.
 * @param {string} [database] - The database the file is for, any without it.
 * @return {Promise<number>} The exit code: `0`, or `1` for an invalid name or database.
 */
export async function createSqlMigration(
  name: string,
  database?: string
): Promise<number> {
  if (!/^[\w-]+$/.test(name)) {
    console.error(
      `The SQL migration name ${name} must hold letters, digits, _ and - only.`
    );
    return 1;
  }
  const types = Object.values(DatabaseType) as string[];
  if (database !== undefined && !types.includes(database)) {
    console.error(
      `The database ${database} is not one of ${types.join(', ')}.`
    );
    return 1;
  }
  const { databaseConfig } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', 'migration new');

  const version = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const file = path.join(
    path.resolve(databaseConfig.SQL_DIR_PATH),
    `${version}_${name}${database ? `.${database}` : ''}.sql`
  );
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(
    file,
    `-- ${name}: applied by weaver migrate after the Prisma migrations, once.\n` +
      '-- Start the file with "-- appweaver:no-transaction" to run it outside of a transaction.\n\n'
  );
  console.log(`Created ${path.relative(process.cwd(), file)}`);
  return 0;
}
