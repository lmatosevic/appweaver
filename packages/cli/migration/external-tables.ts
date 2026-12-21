import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { configOverrides } from '@appweaver/common';
import { importPackage, registerTypeScriptLoader } from '../utils';

/** The names of the Prisma config file of a project, the first one found used. */
const CONFIG_FILES = [
  'prisma.config.ts',
  'prisma.config.mts',
  'prisma.config.cts',
  'prisma.config.js',
  'prisma.config.mjs',
  'prisma.config.cjs'
];

/** The config written beside the one of the project while a Prisma command runs. */
export const EXTERNAL_TABLES_CONFIG = '.weaver-prisma.config.ts';

/** The tables and enums of the database a Prisma command leaves out, named as its `tables.external` takes them. */
export type ExternalObjects = { tables: string[]; enums: string[] };

/**
 * Runs a Prisma command comparing the database with the migrations, leaving out the tables of the full-text indexes
 * of SQLite, which the application creates and Prisma would otherwise drop as a drift, and the given tables and enums,
 * i.e. the ones an application has no model of. The command reads them as the `tables.external` and `enums.external`
 * of a config written beside the one of the project, which imports it, so the project config stays as it is.
 *
 * @param {string} command - The name of the weaver command, for the message of a missing data package.
 * @param {Function} run - Runs the Prisma command with the arguments selecting the config, none without such a table.
 * @param {ExternalObjects} [extra] - More tables and enums to leave out.
 * @return {Promise<T>} The result of the command.
 */
export async function withExternalTables<T>(
  command: string,
  run: (configArgs: string[]) => Promise<T>,
  extra: ExternalObjects = { tables: [], enums: [] }
): Promise<T> {
  const config = projectPrismaConfig();
  const tables = config
    ? [...(await fullTextTables(command)), ...extra.tables]
    : [];
  if (!config || (tables.length === 0 && extra.enums.length === 0)) {
    return run([]);
  }

  const wrapper = path.join(path.dirname(config), EXTERNAL_TABLES_CONFIG);
  await fsp.writeFile(
    wrapper,
    externalTablesConfig(config, tables, extra.enums)
  );
  try {
    return await run(['--config', wrapper]);
  } finally {
    await fsp.rm(wrapper, { force: true });
  }
}

/**
 * Finds the Prisma config file of the project in the working directory.
 *
 * @return {string | undefined} Its absolute path, or `undefined` without one.
 */
export function projectPrismaConfig(): string | undefined {
  return CONFIG_FILES.map((name) => path.resolve(name)).find((file) =>
    fs.existsSync(file)
  );
}

/**
 * The content of the config adding external tables to the config of the project.
 *
 * @param {string} config - The path of the config of the project.
 * @param {string[]} tables - The table names.
 * @param {string[]} [enums=[]] - The enum names.
 * @return {string} The TypeScript of the config.
 */
export function externalTablesConfig(
  config: string,
  tables: string[],
  enums: string[] = []
): string {
  return [
    `import config from ${JSON.stringify(`./${path.basename(config)}`)};`,
    '',
    `const tables: string[] = ${JSON.stringify(tables)};`,
    '',
    '// The full-text indexes of the application, out of the Prisma migrations',
    'export default {',
    '  ...config,',
    '  experimental: { ...(config as any).experimental, externalTables: true },',
    '  tables: {',
    '    ...(config as any).tables,',
    '    external: [...((config as any).tables?.external ?? []), ...tables]',
    '  }' + (enums.length > 0 ? ',' : ''),
    ...(enums.length > 0
      ? [
          '  enums: {',
          '    ...(config as any).enums,',
          `    external: [...((config as any).enums?.external ?? []), ...${JSON.stringify(enums)}]`,
          '  }'
        ]
      : []),
    '};',
    ''
  ].join('\n');
}

/** The tables of the full-text indexes in the database of the migration URL, none when it cannot be read. */
async function fullTextTables(command: string): Promise<string[]> {
  const { migrationUrl } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', command);
  const { listFullTextTables } = await importPackage<
    typeof import('@appweaver/data/internal')
  >('@appweaver/data/internal', command);

  // The Prisma client of the test database is generated as TypeScript
  await registerTypeScriptLoader();
  const previousUrl = configOverrides.DATABASE_URL;
  configOverrides.DATABASE_URL = migrationUrl();
  try {
    return await listFullTextTables();
  } catch {
    // Prisma reports an unreachable database itself
    return [];
  } finally {
    if (previousUrl === undefined) {
      delete configOverrides.DATABASE_URL;
    } else {
      configOverrides.DATABASE_URL = previousUrl;
    }
  }
}
