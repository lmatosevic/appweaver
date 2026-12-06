import fsp from 'node:fs/promises';
import path from 'node:path';
import { ResourceModel } from '@appweaver/common';
import { declaredColumnStatements } from '../generate/generate-index-migrations';
import {
  GeneratedDefaults,
  parseGeneratedDefaults,
  readGeneratedDefaults
} from '../generate/generated-columns';
import { importPackage, runProcess, runProcessOutput } from '../utils';

/** The first line of a Prisma migration recording the generated columns, which finds the previous one. */
export const GENERATED_COLUMNS_MARKER = '-- appweaver:generated-columns';

/** The name of the Prisma migration recording the generated columns. */
export const GENERATED_COLUMNS_MIGRATION = 'generated_columns';

const HEADER = [
  GENERATED_COLUMNS_MARKER,
  '-- The generated columns of the models and their indexes, as the SQL migrations create them, recorded by',
  '-- weaver migration new so the migrations match the database. Do not edit.'
];

/**
 * Records the generated columns the Prisma schema declares, and the indexes of these columns, in a Prisma migration of
 * their own (`<timestamp>_generated_columns`), then applies it. A SQL migration creates them, so the migrations of
 * Prisma do not: `prisma migrate dev` compares the database with what its migrations build, reports the column as a
 * drift and asks for a reset, and would add it with its expression as a default, which PostgreSQL refuses. The
 * statements are the ones of the SQL migration (`IF NOT EXISTS`), so they change nothing in a migrated database, and
 * the migration is written again only once a column or an index changes.
 *
 * It then checks that the schema declares the generated columns as the database has them, since a schema read before
 * `weaver migrate` would have Prisma alter them.
 *
 * @param {Record<string, ResourceModel>} models - The models, loaded once in a process.
 * @return {Promise<number>} The exit code: `0`, the code of a failed `prisma migrate deploy`, or `1` for a Prisma
 * schema out of date with the generated columns of the database.
 */
export async function recordGeneratedColumns(
  models: Record<string, ResourceModel>
): Promise<number> {
  // The usual project, without a generated column
  if (
    !Object.values(models).some(
      (model) => Object.keys(model.config.generatedColumns ?? {}).length > 0
    )
  ) {
    return 0;
  }
  const { databaseConfig } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', 'migration new');

  const schemaPath = databaseConfig.SCHEMA_PATH;
  const schema = await fsp
    .readFile(path.resolve(schemaPath), 'utf8')
    .catch(() => '');
  const declared = parseGeneratedDefaults(schema);
  const migrationsDir = path.resolve(databaseConfig.MIGRATIONS_DIR_PATH);
  const statements = declaredColumnStatements(
    models,
    declared,
    await recordedStatements(migrationsDir)
  );
  if (statements.length > 0) {
    const code = await writeAndApply(migrationsDir, statements);
    if (code !== 0) {
      return code;
    }
  }

  const stale = staleColumns(
    models,
    declared,
    await readGeneratedDefaults(models, schemaPath)
  );
  if (stale.length > 0) {
    console.error(
      `The Prisma schema is out of date with the generated ${stale.length === 1 ? 'column' : 'columns'} ` +
        `${stale.join(', ')} of the database: run "weaver migrate", then "weaver generate", and create the ` +
        'migration again.'
    );
    return 1;
  }
  return 0;
}

/** The statements of the last migration recording the generated columns, none without one. */
async function recordedStatements(migrationsDir: string): Promise<string[]> {
  const names = (await fsp.readdir(migrationsDir).catch(() => [] as string[]))
    .sort()
    .reverse();
  for (const name of names) {
    const sql = await fsp
      .readFile(path.join(migrationsDir, name, 'migration.sql'), 'utf8')
      .catch(() => '');
    if (sql.startsWith(GENERATED_COLUMNS_MARKER)) {
      return sql.split('\n').filter((line) => line && !line.startsWith('--'));
    }
  }
  return [];
}

/**
 * Writes the migration and applies it with `prisma migrate deploy`, which checks no drift. A migration that cannot be
 * applied is removed, and marked as rolled back in the database, where Prisma recorded it as failed and would refuse
 * every later migration (`P3009`), so the next run writes it again.
 */
async function writeAndApply(
  migrationsDir: string,
  statements: string[]
): Promise<number> {
  const version = timestamp();
  const name = `${version}_${GENERATED_COLUMNS_MIGRATION}`;
  const dir = path.join(migrationsDir, name);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(
    path.join(dir, 'migration.sql'),
    `${[...HEADER, ...statements].join('\n')}\n`
  );
  console.log(
    `Created the migration ${name}, recording the generated columns of the models.`
  );

  const code = await runProcess('prisma', ['migrate', 'deploy']);
  if (code !== 0) {
    // Fails for a migration Prisma never started, i.e. on a database it cannot reach, which has nothing to resolve
    await runProcessOutput('prisma', [
      'migrate',
      'resolve',
      '--rolled-back',
      name
    ]).catch(() => undefined);
    await fsp.rm(dir, { recursive: true, force: true });
    console.error(
      `The migration ${name} could not be applied and was removed, see the error of Prisma above. It alters the ` +
        'tables of the models, so it fails on a database the Prisma migrations have not created them in.'
    );
    return code;
  }
  // The migration created next is named after a later second, so it is applied after this one
  while (timestamp() === version) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return 0;
}

/** The time of a migration name, as Prisma writes it. */
function timestamp(): string {
  return new Date().toISOString().replace(/\D/g, '').slice(0, 14);
}

/** The generated columns of the models the schema declares otherwise than the database has them. */
function staleColumns(
  models: Record<string, ResourceModel>,
  declared: GeneratedDefaults,
  current: GeneratedDefaults
): string[] {
  return Object.values(models).flatMap((model) => {
    const table = model.config.tableName ?? model.name;
    return Object.keys(model.config.generatedColumns ?? {})
      .filter((name) => declared[table]?.[name] !== current[table]?.[name])
      .map((name) => `"${table}"."${name}"`);
  });
}
