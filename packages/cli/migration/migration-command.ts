import path from 'node:path';
import { Command } from 'commander';
import {
  assertEnvs,
  importPackage,
  managesDatabase,
  runProcess,
  setAiDangerousActionConsent
} from '../utils';
import { buildProject } from '../build';
import { checkDrift } from './check-drift';
import { checkMigration, checkSqlDrops } from './check-migration';
import { withExternalTables } from './external-tables';
import { recordGeneratedColumns } from './generated-columns-migration';
import { createSqlMigration } from './sql-migration';
import { verifyDeployment } from './verify-migration';
import { localMigrations } from '../migrate/plan-migrations';
import { prepareReset } from '../migrate/prepare-reset';
import { runSqlMigrations } from '../migrate/sql-migrations';

/**
 * Registers the `migration` command, creating, checking and verifying the database migrations, and resetting the
 * database.
 *
 * @param {Command} program - The program to register the command on.
 */
export function migrationCommand(program: Command): void {
  const migration = program
    .command('migration')
    .description(
      'Create, check and verify the database migrations, and reset the database.'
    );

  migration
    .command('new')
    .description('Create a new database migration and apply it.')
    .argument('<name>', 'Name of the migration, i.e. add_category_to_post.')
    .option(
      '--sql',
      'Create a SQL migration of database.sqlDirPath instead, applied by weaver migrate.'
    )
    .option(
      '--database <type>',
      'With --sql, the database the file is for: sqlite, postgresql, mysql or sqlserver. (default: any)'
    )
    .option(
      '--create-only',
      'Create the migration without applying it, so its SQL can be edited first.'
    )
    .action(async (name: string, _, command: Command) => {
      if (!(await managesDatabase('migration new'))) {
        return process.exit(1);
      }
      if (command.getOptionValue('sql')) {
        return process.exit(
          await createSqlMigration(name, command.getOptionValue('database'))
        );
      }
      // A Prisma migration dropping a column or an index of a SQL migration would lose it, which a migration
      // created only, to be edited, is told of
      const createOnly = !!command.getOptionValue('createOnly');
      const drops = await checkSqlDrops();
      if (drops.code === 2 || (drops.code !== 0 && !createOnly)) {
        return process.exit(1);
      }
      setAiDangerousActionConsent();
      // The generated columns of the SQL migrations are a drift to Prisma until its migrations hold them
      const recorded = await recordGeneratedColumns(drops.models);
      if (recorded !== 0) {
        return process.exit(recorded);
      }
      process.exit(
        await withExternalTables('migration new', (configArgs) =>
          runProcess('prisma', [
            'migrate',
            'dev',
            ...configArgs,
            '--name',
            name,
            ...(createOnly ? ['--create-only'] : [])
          ])
        )
      );
    });

  migration
    .command('check')
    .description(
      'Check whether the models need a new migration, printing its SQL, or whether a database another application ' +
        'manages still matches the models.'
    )
    .option(
      '--model-pattern <pattern>',
      'Glob pattern of the model files. (default: from config)'
    )
    .option(
      '--no-prune',
      'Keep the framework models the project does not use (auth data model, File, Seeder).'
    )
    .action(async (_, command: Command) => {
      const { isDatabaseManaged } = await importPackage<
        typeof import('@appweaver/data/config')
      >('@appweaver/data/config', 'migration check');
      const options = {
        modelPattern: command.getOptionValue('modelPattern'),
        prune: command.getOptionValue('prune')
      };
      // A database another application manages gets no migration here, only a comparison with the models
      process.exit(
        isDatabaseManaged()
          ? await checkMigration(options)
          : await checkDrift(options)
      );
    });

  migration
    .command('verify')
    .description(
      'Verify a fresh deployment, applying every migration and seeder to an empty scratch database.'
    )
    .option('--build-project', 'Build the project before verifying.')
    .option(
      '-p, --project <path>',
      'TypeScript project config file of --build-project.',
      'tsconfig.build.json'
    )
    .option(
      '--database-url <url>',
      'URL of an empty scratch database. (default: a temporary file on SQLite)'
    )
    .option('--no-seed', 'Verify the migrations alone, without the seeders.')
    .option(
      '--reset',
      'Reset the scratch database of --database-url first, dropping its data.'
    )
    .action(async (_, command: Command) => {
      if (!(await managesDatabase('migration verify'))) {
        return process.exit(1);
      }
      if (command.getOptionValue('buildProject')) {
        const built = await buildProject(command.getOptionValue('project'));
        if (built !== 0) {
          return process.exit(built);
        }
      }
      process.exit(
        await verifyDeployment({
          databaseUrl: command.getOptionValue('databaseUrl'),
          seed: command.getOptionValue('seed'),
          reset: command.getOptionValue('reset')
        })
      );
    });

  migration
    .command('reset')
    .description(
      'Reset the database, dropping its data and applying the migrations again.'
    )
    .option('-y, --yes', 'Skip the confirmation prompt.')
    .option(
      '-f, --force',
      'Reset outside the dev and test environments, without a prompt.'
    )
    .action(async (_, command: Command) => {
      if (!(await managesDatabase('migration reset'))) {
        return process.exit(1);
      }
      const force = command.getOptionValue('force');
      const yes = command.getOptionValue('yes');

      if (!force) {
        assertEnvs(
          ['dev', 'test'],
          '"weaver migration reset" can be called only in "dev" or "test" ' +
            'environments (NODE_ENV=dev). Use --force flag to reset anyway.'
        );
      }

      const args = ['migrate', 'reset'];

      if (yes || force) {
        args.push('--force');
      }

      setAiDangerousActionConsent();
      const code =
        (await prepareReset('migration reset')) ||
        (await runProcess('prisma', args));
      if (code !== 0) {
        return process.exit(code);
      }
      // The SQL migrations need the tables of the Prisma migrations, the one recording them included
      if (!(await hasMigrations())) {
        console.log(
          'The project has no Prisma migrations, so the SQL migrations were not applied: run "weaver migrate" ' +
            'once it has one.'
        );
        return process.exit(0);
      }
      process.exit(await runSqlMigrations({ command: 'migration reset' }));
    });
}

/** Whether the migrations directory of the project holds a Prisma migration. */
async function hasMigrations(): Promise<boolean> {
  const { databaseConfig } = await importPackage<
    typeof import('@appweaver/data/config')
  >('@appweaver/data/config', 'migration reset');
  const migrations = await localMigrations(
    path.resolve(databaseConfig.MIGRATIONS_DIR_PATH)
  );
  return migrations.length > 0;
}
