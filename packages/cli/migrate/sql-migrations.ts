import { configOverrides } from '@appweaver/common';
import { importPackage, registerTypeScriptLoader } from '../utils';

export type SqlMigrationsOptions = {
  /** Prints the pending SQL migrations with their content, without applying them */
  dryRun?: boolean;
  /** Records the new checksum of a versioned file changed after it was applied */
  fixChecksums?: boolean;
  /** The name of the command, for the message of a missing data package */
  command?: string;
};

/**
 * Applies the pending SQL migrations of `database.sqlDirPath` and of the modules with the migration URL, after the
 * Prisma migrations.
 *
 * @param {SqlMigrationsOptions} [options={}] - The dry run and the checksum fixes.
 * @return {Promise<number>} The exit code: `0`, or `1` when a migration fails or a versioned file changed.
 */
export async function runSqlMigrations(
  options: SqlMigrationsOptions = {}
): Promise<number> {
  try {
    const { applied, fixed } = await withMigrationUrl(
      options.command ?? 'migrate',
      (apply) =>
        apply({ dryRun: options.dryRun, fixChecksums: options.fixChecksums })
    );
    for (const file of fixed) {
      console.log(
        `${options.dryRun ? 'Would record' : 'Recorded'} the new checksum of the SQL migration ${file.name}.`
      );
    }
    if (options.dryRun) {
      if (applied.length === 0) {
        console.log('No pending SQL migrations.');
      }
      for (const file of applied) {
        console.log(`\n-- SQL migration ${file.name}`);
        console.log(file.sql.trim());
      }
      return 0;
    }
    for (const file of applied) {
      console.log(`Applied the SQL migration ${file.name}.`);
    }
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}

/**
 * Reads the SQL migrations `weaver migrate` would apply, without applying them: the pending files, and the versioned
 * ones changed after they were applied.
 *
 * @param {string} command - The name of the command, for the message of a missing data package.
 * @return {Promise<{ pending: string[]; changed: string[] }>} The names of the files.
 */
export async function pendingSqlMigrations(
  command: string
): Promise<{ pending: string[]; changed: string[] }> {
  const { applied, fixed } = await withMigrationUrl(command, (apply) =>
    apply({ dryRun: true, fixChecksums: true })
  );
  return {
    pending: applied.map((file) => file.name),
    changed: fixed.map((file) => file.name)
  };
}

/** Runs the SQL migrations of data with `database.url` set to the migration URL, restored afterwards. */
async function withMigrationUrl<T>(
  command: string,
  run: (
    apply: typeof import('@appweaver/data/internal').runSqlMigrations
  ) => Promise<T>
): Promise<T> {
  const { migrationUrl } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', command);
  const { runSqlMigrations: apply } = await importPackage<
    typeof import('@appweaver/data/internal')
  >('@appweaver/data/internal', command);

  // The Prisma client of the test database is generated as TypeScript
  await registerTypeScriptLoader();
  const previousUrl = configOverrides.DATABASE_URL;
  configOverrides.DATABASE_URL = migrationUrl();
  try {
    return await run(apply);
  } finally {
    if (previousUrl === undefined) {
      delete configOverrides.DATABASE_URL;
    } else {
      configOverrides.DATABASE_URL = previousUrl;
    }
  }
}
