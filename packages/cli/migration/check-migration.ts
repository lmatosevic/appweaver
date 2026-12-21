import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ResourceModel } from '@appweaver/common';
import { buildPrismaSchema, validateRelations } from '../generate';
import { readGeneratedDefaults } from '../generate/generated-columns';
import { planMigrations } from '../migrate/plan-migrations';
import { withExternalTables } from './external-tables';
import {
  spatialStorage,
  importPackage,
  loadModels,
  ModelLoadError,
  runProcessOutput,
  seriesInDatabase
} from '../utils';

export type CheckMigrationOptions = {
  /** The glob pattern of the model files, from the config by default. */
  modelPattern?: string;
  /** Whether to leave out the framework models the project does not use, like `weaver generate` does. */
  prune?: boolean;
};

/** The exit codes of the check, the ones of `diff`: no difference, a difference, and a check that cannot run. */
export const CHECK_UP_TO_DATE = 0;
export const CHECK_MIGRATION_NEEDED = 1;
export const CHECK_FAILED = 2;

/** The difference of the models with the database: the SQL a new migration would run, or why it cannot be told. */
type ModelsDiff = { models: Record<string, ResourceModel> } & (
  | { status: 'failed' }
  | { status: 'up-to-date' | 'needed'; sql: string; outdated: boolean }
);

/** The Prisma schema built from the models of the project, without writing it. */
export type ModelsSchema = {
  models: Record<string, ResourceModel>;
  /** The inconsistent relations of the models, which have no schema. */
  errors: string[];
  /** Whether the schema file of the project differs from it, so `weaver generate` would change it. */
  outdated: boolean;
  /** The content of the schema, `undefined` with inconsistent relations. */
  schema?: string;
};

/** The result of {@link checkSqlDrops}, with the models it loaded, which a process loads once. */
export type SqlDropsCheck = {
  /** `0`, `1` when the migration would drop a column or an index of a SQL migration, or `2` when a model file fails
   * to load. */
  code: number;
  models: Record<string, ResourceModel>;
};

/**
 * Checks whether the resource models need a new migration, printing the SQL `weaver migration new` would create. The
 * Prisma schema is built from the models without writing it, so a schema file out of date with them is told apart,
 * then compared with the database, which must have every migration applied. A migration dropping a column or an index
 * a SQL migration created fails the check.
 *
 * @param {CheckMigrationOptions} [options={}] - The model pattern and the pruning of the models.
 * @return {Promise<number>} `0` when no migration is needed, `1` when one is, `2` when the check cannot run, i.e. on
 * pending migrations or an unreachable database, or when the migration would drop what a SQL migration created.
 */
export async function checkMigration(
  options: CheckMigrationOptions = {}
): Promise<number> {
  let diff: ModelsDiff;
  try {
    diff = await diffModels(options);
  } catch (error) {
    if (error instanceof ModelLoadError) {
      console.error(error.message);
      return CHECK_FAILED;
    }
    throw error;
  }
  if (diff.status === 'failed') {
    return CHECK_FAILED;
  }

  const generate = diff.outdated ? 'weaver generate && ' : '';
  if (diff.status === 'up-to-date') {
    console.log('No migration needed, the database matches the models.');
    if (diff.outdated) {
      console.log(
        'The Prisma schema is out of date with the models though, update it with "weaver generate".'
      );
    }
    return CHECK_UP_TO_DATE;
  }

  console.log('A migration is needed, it would run:\n');
  console.log(diff.sql);
  if (!(await reportSqlDrops(diff.sql))) {
    return CHECK_FAILED;
  }
  console.log(`\nCreate it with: ${generate}weaver migration new <name>`);
  return CHECK_MIGRATION_NEEDED;
}

/**
 * Fails when the migration the models need would drop a column or an index a SQL migration created, the check passing
 * when the difference cannot be told, i.e. without a database.
 *
 * @param {CheckMigrationOptions} [options={}] - The model pattern and the pruning of the models.
 * @return {Promise<SqlDropsCheck>} The code, `1` when the migration would drop one, and the loaded models.
 */
export async function checkSqlDrops(
  options: CheckMigrationOptions = {}
): Promise<SqlDropsCheck> {
  let diff: ModelsDiff;
  try {
    diff = await diffModels(options, true);
  } catch (error) {
    // A migration created without the models of a file would drop their tables
    if (error instanceof ModelLoadError) {
      console.error(error.message);
      return { code: 2, models: {} };
    }
    throw error;
  }
  const dropped = diff.status === 'needed' && !(await reportSqlDrops(diff.sql));
  return { code: dropped ? 1 : 0, models: diff.models };
}

/** Prints the objects of the SQL migrations a script drops. @return Whether it drops none. */
async function reportSqlDrops(sql: string): Promise<boolean> {
  const { droppedSqlObjects, sqlCreatedObjects, sqlMigrationFiles } =
    await importPackage<typeof import('@appweaver/data/internal')>(
      '@appweaver/data/internal',
      'migration'
    );
  const dropped = droppedSqlObjects(
    sql,
    sqlCreatedObjects(await sqlMigrationFiles())
  );
  if (dropped.length === 0) {
    return true;
  }
  console.error(
    `\nThe migration would drop the ${dropped.join(', ')} of the SQL migrations, which Prisma does not know: ` +
      'declare it in the model (an index type, ops or where), or keep it with a trigger.'
  );
  if (dropped.some((object) => object.includes(' of the redefined table '))) {
    console.error(
      'SQLite redefines a table by copying it, dropping the indexes, columns and triggers of the SQL migrations ' +
        'with it: create the migration with --create-only, then a SQL migration creating them again ' +
        '(weaver migration new <name> --sql), applied after it by weaver migrate.'
    );
  }
  return false;
}

/**
 * Builds the Prisma schema of the models of the project, without writing it, and tells whether the schema file is out
 * of date with it.
 *
 * @param {CheckMigrationOptions} [options={}] - The model pattern and the pruning of the models.
 * @return {Promise<ModelsSchema>} The schema, or the relation errors of the models.
 * @throws {ModelLoadError} When a model file fails to load.
 */
export async function buildModelsSchema(
  options: CheckMigrationOptions = {}
): Promise<ModelsSchema> {
  const { databaseConfig, resourceConfig, spatialProvider } =
    await importPackage<typeof import('@appweaver/data/config')>(
      '@appweaver/data/config',
      'migration check'
    );

  const { models, modules } = await loadModels(
    options.modelPattern ?? resourceConfig.MODEL_PATTERN,
    options.prune
  );
  const errors = validateRelations(models);
  if (errors.length > 0) {
    return { models, errors, outdated: false };
  }

  const schema = buildPrismaSchema(
    models,
    databaseConfig.SCHEMA_PATH,
    databaseConfig.CLIENT_OUTPUT_DIR_PATH,
    seriesInDatabase(modules),
    spatialStorage(models, spatialProvider),
    await readGeneratedDefaults(models, databaseConfig.SCHEMA_PATH)
  );
  const generated = await fsp
    .readFile(path.resolve(databaseConfig.SCHEMA_PATH), 'utf8')
    .catch(() => '');
  const outdated = generated.replace(/\r\n/g, '\n') !== schema;
  return { models, errors, outdated, schema };
}

/** The SQL the models need, from the Prisma schema built from them and the database. */
async function diffModels(
  options: CheckMigrationOptions,
  quiet = false
): Promise<ModelsDiff> {
  const { models, errors, outdated, schema } = await buildModelsSchema(options);
  const error = (message: string) => {
    if (!quiet) {
      console.error(message);
    }
    return { status: 'failed', models } as const;
  };
  if (schema === undefined) {
    return error(errors.join('\n'));
  }
  const { databaseConfig } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', 'migration check');

  const plan = await planMigrations(
    path.resolve(databaseConfig.MIGRATIONS_DIR_PATH)
  );
  if (plan.status === 'error') {
    return error(plan.output);
  }
  // A project without a migration and a database needs its first one, any other database is compared once migrated
  const first = plan.status === 'pending' && plan.migrations.length === 0;
  if (plan.status === 'pending' && !first) {
    const count = plan.migrations.length;
    return error(
      `The database has ${count} pending migration${count === 1 ? '' : 's'}, ` +
        'run "weaver migrate" before checking for a new one.'
    );
  }

  const diff = first
    ? await diffSchema('--from-empty', schema)
    : await withExternalTables('migration check', (configArgs) =>
        diffSchema('--from-config-datasource', schema, configArgs)
      );
  if (diff.code !== 0 && diff.code !== 2) {
    return error(`${diff.stdout}\n${diff.stderr}`.trim());
  }
  return {
    status: diff.code === 0 ? 'up-to-date' : 'needed',
    sql: diff.stdout.trim(),
    outdated,
    models
  };
}

/**
 * Compares a source with a Prisma schema, as the SQL changing the source into the schema. The schema is read from a
 * temporary file, so the one of the project stays as it is.
 *
 * @param {string} from - The source flag of `prisma migrate diff`, i.e. `--from-config-datasource`.
 * @param {string} schema - The content of the schema.
 * @param {string[]} [configArgs=[]] - The arguments selecting the Prisma config, i.e. the one of the external tables.
 * @return The exit code of `prisma migrate diff --exit-code` (`0` without a difference, `2` with one) and its output.
 */
export async function diffSchema(
  from: string,
  schema: string,
  configArgs: string[] = []
): Promise<{ code: number; stdout: string; stderr: string }> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'weaver-check-'));
  const schemaPath = path.join(dir, 'schema.prisma');
  try {
    await fsp.writeFile(schemaPath, schema);
    return await runProcessOutput('prisma', [
      'migrate',
      'diff',
      ...configArgs,
      from,
      '--to-schema',
      `"${schemaPath}"`,
      '--script',
      '--exit-code'
    ]);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}
