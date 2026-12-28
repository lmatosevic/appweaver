import fsp from 'node:fs/promises';
import { Command } from 'commander';
import { storageConfig } from '@appweaver/core/config';
import { generatePrismaSchema, validateRelations } from '../generate';
import {
  assertEnv,
  assertPathInside,
  spatialStorage,
  importPackage,
  LoadedModels,
  loadModels,
  ModelLoadError,
  rimrafPath,
  runProcess,
  seriesInDatabase,
  setAiDangerousActionConsent
} from '../utils';
import { prepareReset } from '../migrate/prepare-reset';
import { runSqlMigrations } from '../migrate/sql-migrations';
import { assertTestDatabase } from './test-database';
import { runTestsAction } from '../tooling/tooling-commands';

/**
 * Registers the `test` command, setting up, resetting, and tearing down the test environment.
 *
 * @param {Command} program - The program to register the command on.
 */
export function testingCommand(program: Command): void {
  const testCommand = program
    .command('test')
    .alias('t')
    .description(
      'Run the tests, or set up, reset and tear down the test environment.'
    );

  runTestsAction(testCommand);

  testCommand
    .command('setup')
    .description(
      'Set up the temporary test data: the storage directory, the Prisma schema and the database.'
    )
    .option(
      '--temp-dir <dir>',
      'Directory of the temporary test data.',
      './temp'
    )
    .option(
      '--model-pattern <pattern>',
      'Glob pattern of the model files. (default: from config)'
    )
    .option(
      '--prisma-schema-path <path>',
      'Output path of the Prisma schema. (default: from config)'
    )
    .option(
      '--client-dir <dir>',
      'Output directory of the Prisma client. (default: from config)'
    )
    .option(
      '--migration-name <name>',
      'Name of the initial migration.',
      'init_test'
    )
    .option('-f, --force', 'Reset a database not named as a test one.')
    .option('--verbose', 'Print verbose output.')
    .action(async (_, command: Command) => {
      assertEnv(
        'test',
        '"weaver test setup" must be started in "test" environment (NODE_ENV=test).'
      );

      const quiet = !command.getOptionValue('verbose');
      const { databaseConfig, resourceConfig, spatialProvider } =
        await importPackage<typeof import('@appweaver/data/config')>(
          '@appweaver/data/config',
          'test setup'
        );

      const tempDir = command.getOptionValue('tempDir');

      const storagePath = storageConfig.PATH;

      // The tables of another system are not created from the models
      if (databaseConfig.SCHEMA_SOURCE === 'database') {
        assertPathInside(
          tempDir,
          storagePath,
          `Storage path must be inside temp directory: ${tempDir}`
        );
        await rimrafPath(tempDir, quiet);
        await fsp.mkdir(storagePath, { recursive: true });
        console.log('\nStorage initialized');
        console.log(introspectedTestDatabase('set up'));
        return;
      }

      const schemaPath =
        command.getOptionValue('prismaSchemaPath') ??
        databaseConfig.SCHEMA_PATH;

      const clientPath =
        command.getOptionValue('clientDir') ??
        databaseConfig.CLIENT_OUTPUT_DIR_PATH;

      assertPathInside(
        tempDir,
        storagePath,
        `Storage path must be inside temp directory: ${tempDir}`
      );

      assertPathInside(
        tempDir,
        schemaPath,
        `Schema path must be inside temp directory: ${tempDir}`
      );

      assertPathInside(
        tempDir,
        clientPath,
        `Client output path must be inside temp directory: ${tempDir}`
      );

      if (!command.getOptionValue('force')) {
        assertTestDatabase(
          [databaseConfig.URL, databaseConfig.MIGRATION_URL],
          tempDir
        );
      }

      // Loaded and checked first, so a failing setup leaves the test data of the last one in place
      let loaded: LoadedModels;
      try {
        loaded = await loadModels(
          command.getOptionValue('modelPattern') ?? resourceConfig.MODEL_PATTERN
        );
      } catch (error) {
        if (error instanceof ModelLoadError) {
          console.error(error.message);
          return process.exit(1);
        }
        throw error;
      }
      const { models, modules } = loaded;
      const relationErrors = validateRelations(models);
      if (relationErrors.length > 0) {
        relationErrors.forEach((relationError) => console.error(relationError));
        console.error(
          'Test setup failed due to inconsistent relation definitions, the test data was not changed.'
        );
        return process.exit(2);
      }

      await rimrafPath(tempDir, quiet);

      await fsp.mkdir(storagePath, { recursive: true });

      console.log('\nStorage initialized');

      const generateStatus = await generatePrismaSchema(
        models,
        schemaPath,
        clientPath,
        quiet,
        seriesInDatabase(modules),
        spatialStorage(models, spatialProvider),
        false
      );
      if (generateStatus !== 0) {
        console.error('Failed to generate Prisma schema');
        process.exit(generateStatus);
      }

      setAiDangerousActionConsent();
      // A database server keeps the tables and the migrations of the last run,
      // which the new migration would conflict with
      const resetStatus =
        (await prepareReset('test setup')) ||
        (await runProcess('prisma', ['migrate', 'reset', '--force'], {
          quiet
        }));
      if (resetStatus !== 0) {
        console.error('Failed to reset the test database');
        process.exit(resetStatus);
      }

      const migrateStatus = await runProcess(
        'prisma',
        ['migrate', 'dev', '--name', command.getOptionValue('migrationName')],
        { quiet }
      );
      if (migrateStatus !== 0) {
        console.error('Failed to generate new migration');
        process.exit(migrateStatus);
      }
      const sqlStatus = await runSqlMigrations({ command: 'test setup' });
      if (sqlStatus !== 0) {
        process.exit(sqlStatus);
      }

      console.log('Database initialized');
    });

  testCommand
    .command('reset')
    .description(
      'Reset the test database and/or the storage files, both without a flag.'
    )
    .option('--database', 'Reset the database.')
    .option('--storage', 'Reset the storage files.')
    .option(
      '--temp-dir <dir>',
      'Directory of the temporary test data.',
      './temp'
    )
    .option('-f, --force', 'Reset a database not named as a test one.')
    .option('--verbose', 'Print verbose output.')
    .action(async (_, command: Command) => {
      assertEnv(
        'test',
        '"weaver test reset" must be started in "test" environment (NODE_ENV=test).'
      );

      const quiet = !command.getOptionValue('verbose');

      const tempDir = command.getOptionValue('tempDir');

      const storagePath = storageConfig.PATH;

      assertPathInside(
        tempDir,
        storagePath,
        `Storage path must be inside temp directory: ${tempDir}`
      );

      const resetAll =
        !command.getOptionValue('database') &&
        !command.getOptionValue('storage');

      if (command.getOptionValue('database') || resetAll) {
        const { databaseConfig } = await importPackage<
          typeof import('@appweaver/data/config')
        >('@appweaver/data/config', 'test reset');
        if (databaseConfig.SCHEMA_SOURCE === 'database') {
          console.log(introspectedTestDatabase('reset'));
        } else {
          if (!command.getOptionValue('force')) {
            assertTestDatabase(
              [databaseConfig.URL, databaseConfig.MIGRATION_URL],
              tempDir
            );
          }
          setAiDangerousActionConsent();
          const migrateStatus =
            (await prepareReset('test reset')) ||
            (await runProcess('prisma', ['migrate', 'reset', '-f'], { quiet }));
          if (migrateStatus !== 0) {
            console.error('Failed to migrate database');
            process.exit(migrateStatus);
          }
          const sqlStatus = await runSqlMigrations({ command: 'test reset' });
          if (sqlStatus !== 0) {
            process.exit(sqlStatus);
          }
          console.log('Database reset');
        }
      }

      if (command.getOptionValue('storage') || resetAll) {
        const result = await rimrafPath(storagePath, quiet);
        if (result) {
          console.log('Storage cleared');
        }
      }
    });

  testCommand
    .command('teardown')
    .description('Remove the temporary test directory.')
    .option(
      '--temp-dir <dir>',
      'Directory of the temporary test data.',
      './temp'
    )
    .option('--verbose', 'Print verbose output.')
    .action(async (_, command: Command) => {
      assertEnv(
        'test',
        '"weaver test teardown" must be started in "test" environment (NODE_ENV=test).'
      );

      const quiet = !command.getOptionValue('verbose');

      const tempDir = command.getOptionValue('tempDir');

      const result = await rimrafPath(tempDir, quiet);
      if (result) {
        console.log(`Removed temporary directory ${tempDir}`);
      }
    });
}

/** Why the test database of a schema read from the database of another system is left as it is. */
function introspectedTestDatabase(action: 'set up' | 'reset'): string {
  return (
    `The test database is not ${action}, its schema is the one of another system (database.schemaSource is ` +
    '\'database\'): create its tables yourself, i.e. with "prisma db push" on a scratch database.'
  );
}
