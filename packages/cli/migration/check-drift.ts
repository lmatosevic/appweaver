import fsp from 'node:fs/promises';
import path from 'node:path';
import { DatabaseType, resolveDatabaseType } from '@appweaver/common';
import {
  buildModelsSchema,
  CHECK_FAILED,
  CHECK_MIGRATION_NEEDED,
  CHECK_UP_TO_DATE,
  CheckMigrationOptions,
  diffSchema,
  ModelsSchema
} from './check-migration';
import { ExternalObjects, withExternalTables } from './external-tables';
import { importPackage, ModelLoadError } from '../utils';

/** The schema Prisma qualifies the tables with on the databases that have schemas. */
const DEFAULT_SCHEMAS: Partial<Record<DatabaseType, string>> = {
  [DatabaseType.PostgreSQL]: 'public',
  [DatabaseType.SQLServer]: 'dbo'
};

/** A quoted or plain part of a SQL identifier: `"public"`, `` `Post` ``, `[dbo]` or `Post`. */
const IDENTIFIER_PART = /"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([\w$]+)/g;

/**
 * Checks that a database another application manages still fits this one, which never migrates it
 * (`database.managed` off, or `database.schemaSource: 'database'`). With the schema built from the models, the tables
 * the models declare must match the database, while the tables and enums the application has no model of are left
 * out, since they belong to the application managing the database. With the schema read from the database, the
 * schema file must still match it.
 *
 * @param {CheckMigrationOptions} [options={}] - The model pattern and the pruning of the models.
 * @return {Promise<number>} `0` when the database matches, `1` when it differs, `2` when the check cannot run, i.e.
 * on an unreachable database or a model file failing to load.
 */
export async function checkDrift(
  options: CheckMigrationOptions = {}
): Promise<number> {
  const { databaseConfig, migrationUrl } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', 'migration check');
  if (databaseConfig.SCHEMA_SOURCE === 'database') {
    return checkIntrospectedSchema(databaseConfig.SCHEMA_PATH);
  }

  let built: ModelsSchema;
  try {
    built = await buildModelsSchema(options);
  } catch (error) {
    if (error instanceof ModelLoadError) {
      console.error(error.message);
      return CHECK_FAILED;
    }
    throw error;
  }
  const { schema, errors, outdated } = built;
  if (schema === undefined) {
    console.error(errors.join('\n'));
    return CHECK_FAILED;
  }

  const diff = (external?: ExternalObjects) =>
    withExternalTables(
      'migration check',
      (configArgs) =>
        diffSchema('--from-config-datasource', schema, configArgs),
      external
    );
  let result = await diff();
  // What the database holds beyond the models is of the application managing it
  const url = migrationUrl();
  const unknown =
    result.code === 2
      ? unknownObjects(
          result.stdout,
          schema,
          resolveDatabaseType(databaseConfig.TYPE, url),
          urlSchema(url)
        )
      : { tables: [], enums: [] };
  if (unknown.tables.length > 0 || unknown.enums.length > 0) {
    result = await diff(unknown);
  }
  if (result.code !== 0 && result.code !== 2) {
    console.error(`${result.stdout}\n${result.stderr}`.trim());
    return CHECK_FAILED;
  }

  if (result.code === 2) {
    console.log(
      'The database does not match the models of the application, which expect:\n'
    );
    console.log(result.stdout.trim());
    console.log(
      '\nThe application managing the database migrates it: bring the models, and the config changing their ' +
        'tables (the auth features, database.keepTables, tenancy, the time series and spatial providers), in line ' +
        'with it.'
    );
    return CHECK_MIGRATION_NEEDED;
  }

  console.log('The database matches the models of the application.');
  if (unknown.tables.length > 0) {
    console.log(
      `It also holds tables the application has no model of: ${unknown.tables.join(', ')}.`
    );
  }
  if (outdated) {
    console.log(
      'The Prisma schema is out of date with the models though, update it with "weaver generate".'
    );
  }
  return CHECK_UP_TO_DATE;
}

/**
 * Finds the tables and the enums a script drops that a Prisma schema does not declare: what the database holds beyond
 * the schema, named as the `tables.external` and `enums.external` of the Prisma config take them, with their schema
 * on PostgreSQL and SQL Server. A table of the schema dropped to be redefined (SQLite) is not one of them.
 *
 * @param {string} sql - The script of `prisma migrate diff`, from the database to the schema.
 * @param {string} schema - The content of the Prisma schema.
 * @param {DatabaseType} type - The type of the database.
 * @param {string} [defaultSchema] - The schema of the connection, the default of the database type without one.
 * @return {ExternalObjects} The tables and the enums the schema does not declare.
 */
export function unknownObjects(
  sql: string,
  schema: string,
  type: DatabaseType,
  defaultSchema: string | undefined = DEFAULT_SCHEMAS[type]
): ExternalObjects {
  const qualify = ([name, namespace]: string[]) =>
    DEFAULT_SCHEMAS[type] ? `${namespace ?? defaultSchema}.${name}` : name;
  const unknown = (statement: RegExp, declared: Set<string>) => [
    ...new Set(
      [...sql.matchAll(statement)]
        .map(([, identifier]) =>
          [...identifier.matchAll(IDENTIFIER_PART)]
            .map((part) => part.slice(1).find((value) => value !== undefined)!)
            .reverse()
        )
        .filter(([name]) => name && !declared.has(name.toLowerCase()))
        .map(qualify)
    )
  ];
  return {
    tables: unknown(
      /^\s*DROP TABLE (?:IF EXISTS )?([^;]+);/gim,
      declaredNames(schema, 'model')
    ),
    enums: unknown(
      /^\s*DROP TYPE (?:IF EXISTS )?([^;]+);/gim,
      declaredNames(schema, 'enum')
    )
  };
}

/** The database names of the models or the enums of a Prisma schema, in lower case: their `@@map`, or their name. */
function declaredNames(schema: string, block: 'model' | 'enum'): Set<string> {
  const names = new Set<string>();
  const blocks = new RegExp(`^${block}\\s+(\\w+)\\s*\\{([\\s\\S]*?)^\\}`, 'gm');
  for (const [, name, body] of schema.matchAll(blocks)) {
    names.add((/@@map\("([^"]+)"\)/.exec(body)?.[1] ?? name).toLowerCase());
  }
  return names;
}

/** The schema a PostgreSQL URL selects with its `schema` parameter, if any. */
function urlSchema(url: string): string | undefined {
  try {
    return new URL(url).searchParams.get('schema') ?? undefined;
  } catch {
    return undefined;
  }
}

/** Checks that the schema file read from the database of another system still matches it. */
async function checkIntrospectedSchema(schemaPath: string): Promise<number> {
  const schema = await fsp
    .readFile(path.resolve(schemaPath), 'utf8')
    .catch(() => undefined);
  if (schema === undefined) {
    console.error(
      `The Prisma schema ${schemaPath} does not exist, read it from the database with "weaver generate".`
    );
    return CHECK_FAILED;
  }

  const result = await diffSchema('--from-config-datasource', schema);
  if (result.code !== 0 && result.code !== 2) {
    console.error(`${result.stdout}\n${result.stderr}`.trim());
    return CHECK_FAILED;
  }
  if (result.code === 0) {
    console.log('The Prisma schema matches the database.');
    return CHECK_UP_TO_DATE;
  }

  console.log(
    'The database changed since its Prisma schema was read, the schema differs from it by:\n'
  );
  console.log(result.stdout.trim());
  console.log('\nRead the schema again with: weaver generate');
  return CHECK_MIGRATION_NEEDED;
}
