import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  configOverrides,
  DatabaseType,
  resolveDatabaseType
} from '@appweaver/common';
import {
  importPackage,
  runProcess,
  setAiDangerousActionConsent
} from '../utils';
import { runDatabaseSetup } from '../migrate/migrate-command';
import { localMigrations, planMigrations } from '../migrate/plan-migrations';
import { runSqlMigrations } from '../migrate/sql-migrations';
import { projectPrismaConfig } from './external-tables';

/** The config written beside the one of the project while the scratch database is migrated. */
export const SCRATCH_CONFIG = '.weaver-verify.prisma.config.ts';

const COMMAND = 'migration verify';

export type VerifyDeploymentOptions = {
  /** The URL of an empty scratch database, by default a temporary file on SQLite */
  databaseUrl?: string;
  /** Resets the scratch database of `databaseUrl` first, dropping its data */
  reset?: boolean;
  /** Runs the seeders after the migrations, by default */
  seed?: boolean;
};

/** The scratch database, with the temporary directory of its file to remove afterwards. */
type ScratchDatabase = { url: string; tempDir?: string };

/**
 * Verifies that the project deploys on an empty database, like `weaver migrate` and `weaver seed` of a first
 * deployment: every Prisma migration, the SQL migrations and the database setup, then every seeder, each repeatable
 * one a second time. It runs on a scratch database, never on the one of the project.
 *
 * @param {VerifyDeploymentOptions} [options={}] - The scratch database, and whether the seeders run.
 * @return {Promise<number>} The exit code: `0`, or the code of the step that failed.
 */
export async function verifyDeployment(
  options: VerifyDeploymentOptions = {}
): Promise<number> {
  const { databaseConfig, migrationUrl } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', COMMAND);

  const config = projectPrismaConfig();
  if (!config) {
    console.error('The project has no Prisma config file (prisma.config.ts).');
    return 1;
  }
  const migrationsDir = path.resolve(databaseConfig.MIGRATIONS_DIR_PATH);
  const migrations = await localMigrations(migrationsDir);
  if (migrations.length === 0) {
    console.error(
      'The project has no Prisma migrations to verify, create the first one with "weaver migration new <name>".'
    );
    return 1;
  }

  let scratch: ScratchDatabase;
  try {
    scratch = await scratchDatabase(
      resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL),
      [databaseConfig.URL, migrationUrl()],
      options.databaseUrl
    );
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }

  const wrapper = path.join(path.dirname(config), SCRATCH_CONFIG);
  const configArgs = ['--config', path.relative(process.cwd(), wrapper)];
  const previous = {
    DATABASE_URL: configOverrides.DATABASE_URL,
    DATABASE_MIGRATION_URL: configOverrides.DATABASE_MIGRATION_URL
  };
  await fsp.writeFile(wrapper, scratchConfig(config, scratch.url));
  // The SQL migrations, the database setup and the seeders connect to the scratch database too
  configOverrides.DATABASE_URL = scratch.url;
  configOverrides.DATABASE_MIGRATION_URL = scratch.url;
  try {
    const reset = !!options.reset && !!options.databaseUrl;
    if (
      options.databaseUrl &&
      !reset &&
      !(await isEmptyDatabase(migrationsDir, configArgs))
    ) {
      return 1;
    }

    const count = `${migrations.length} migration${migrations.length === 1 ? '' : 's'}`;
    console.log(`Applying ${count} to the scratch database...`);
    if (reset) {
      setAiDangerousActionConsent();
    }
    let code = await runProcess('prisma', [
      'migrate',
      ...(reset ? ['reset', '--force'] : ['deploy']),
      ...configArgs
    ]);
    if (code === 0) {
      code = await runSqlMigrations({ command: COMMAND });
    }
    if (code === 0) {
      code = await runDatabaseSetup();
    }
    const seeded = code === 0 && options.seed !== false;
    if (seeded) {
      code = await runSeeders();
    }

    if (code === 0) {
      console.log(
        `\nA fresh deployment works: the migrations${seeded ? ' and the seeders' : ''} ran on an empty database.`
      );
    } else {
      console.error(
        '\nA fresh deployment fails: fix the step above, i.e. a seeder that no longer matches the models.'
      );
    }
    return code;
  } finally {
    restoreOverrides(previous);
    await fsp.rm(wrapper, { force: true });
    if (scratch.tempDir) {
      await fsp.rm(scratch.tempDir, { recursive: true, force: true });
    }
  }
}

/**
 * The content of the config running the migrations of the project on the scratch database.
 *
 * @param {string} config - The path of the config of the project.
 * @param {string} url - The URL of the scratch database.
 * @return {string} The TypeScript of the config.
 */
export function scratchConfig(config: string, url: string): string {
  return [
    `import config from ${JSON.stringify(`./${path.basename(config)}`)};`,
    '',
    '// The scratch database of weaver migration verify',
    'export default {',
    '  ...config,',
    `  datasource: { ...(config as any).datasource, url: ${JSON.stringify(url)} }`,
    '};',
    ''
  ].join('\n');
}

/**
 * Resolves the scratch database: the given URL, of the database type of the project and never one of its own
 * databases, or a file in a temporary directory on SQLite.
 */
async function scratchDatabase(
  type: DatabaseType,
  projectUrls: string[],
  url?: string
): Promise<ScratchDatabase> {
  if (!url) {
    if (type !== DatabaseType.Sqlite) {
      throw new Error(
        `Pass the URL of an empty scratch ${type} database with --database-url, it is never created or dropped here.`
      );
    }
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'weaver-verify-'));
    // With forward slashes on every platform, like the URL of a project
    const file = path.join(tempDir, 'verify.db').replace(/\\/g, '/');
    return { url: `file:${file}`, tempDir };
  }
  if (projectUrls.includes(url)) {
    throw new Error(
      '--database-url is the database of the project, pass the URL of an empty scratch database.'
    );
  }
  const scratchType = resolveDatabaseType(undefined, url);
  if (scratchType !== type) {
    throw new Error(
      `--database-url is a ${scratchType} database, while the project runs on ${type}.`
    );
  }
  return { url };
}

/** Whether no migration was applied to the scratch database yet, reporting it otherwise. */
async function isEmptyDatabase(
  migrationsDir: string,
  configArgs: string[]
): Promise<boolean> {
  const plan = await planMigrations(migrationsDir, configArgs);
  if (plan.status === 'error') {
    console.error(plan.output);
    return false;
  }
  if (plan.status === 'up-to-date' || plan.database === 'managed') {
    console.error(
      'The scratch database has migrations applied already: pass the URL of an empty database, or --reset to drop ' +
        'its data first.'
    );
    return false;
  }
  return true;
}

/**
 * Runs every seeder like the first `weaver seed` of a deployment, then the repeatable ones again, as they run on a
 * deployment once they change.
 */
async function runSeeders(): Promise<number> {
  const { createSeeder } = await importPackage<
    typeof import('@appweaver/data')
  >('@appweaver/data', COMMAND);
  let seeder: Awaited<ReturnType<typeof createSeeder>> | undefined;
  try {
    seeder = await createSeeder({ autoSeed: false });
    const { repeatable } = await seeder.seed();
    if (repeatable > 0) {
      console.log('\nRunning the repeatable seeders a second time...');
      await seeder.seed({ rerunRepeatable: true });
    }
    return 0;
  } catch (error) {
    console.error(error);
    return 1;
  } finally {
    await seeder?.close();
  }
}

/** Restores the config overrides of the database URLs. */
function restoreOverrides(previous: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) {
      delete configOverrides[key];
    } else {
      configOverrides[key] = value;
    }
  }
}
