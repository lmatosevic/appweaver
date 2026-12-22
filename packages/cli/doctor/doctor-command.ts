import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { configSections } from '@appweaver/common';
import { readConfigReport } from '../config/config-report';
import { planMigrations } from '../migrate/plan-migrations';
import { pendingSqlMigrations } from '../migrate/sql-migrations';
import {
  buildJsonReport,
  JSON_OPTION_DESCRIPTION,
  printJson
} from '../utils/output-util';
import { importPackage } from '../utils/package-util';
import {
  checkEnvFile,
  checkGeneratedFiles,
  checkPackages,
  checkRuntime,
  checkSkill,
  checkTsconfig,
  CheckResult,
  formatCheckResults
} from './doctor-checks';

/**
 * Registers the `doctor` command, checking the project for the problems an agent or a developer would otherwise find
 * one command at a time.
 *
 * @param {Command} program - The program to register the command on.
 */
export function doctorCommand(program: Command): void {
  program
    .command('doctor')
    .description(
      'Check the project: the runtime, the packages, the TypeScript config, the .env file, the config, the generated files, the migrations and the skill files.'
    )
    .option(
      '--no-database',
      'Skip the migration status, which connects to the database.'
    )
    .option('--json', JSON_OPTION_DESCRIPTION)
    .action(async (options: { database: boolean; json?: boolean }) => {
      const doctor = () => runDoctor(process.cwd(), options.database);
      const results = options.json
        ? await buildJsonReport(doctor)
        : await doctor();
      if (options.json) {
        printJson(results);
      } else {
        formatCheckResults(results).forEach((line) => console.log(line));
      }
      process.exit(results.some((result) => result.status === 'fail') ? 1 : 0);
    });
}

/**
 * Runs every check of `weaver doctor`, the config first, since it creates the application the other checks read.
 *
 * @param {string} projectDir - The root directory of the project.
 * @param {boolean} database - Whether to read the migration status from the database.
 * @return {Promise<CheckResult[]>} The results, in the order they are printed.
 */
export async function runDoctor(
  projectDir: string,
  database: boolean
): Promise<CheckResult[]> {
  const results: CheckResult[] = [
    checkRuntime(process.versions.node, process.versions.bun),
    checkPackages(projectDir),
    await checkTsconfig(projectDir),
    checkEnvFile(projectDir)
  ];

  const { result: config, dataEnabled } = await checkConfig();
  results.push(config);

  if (dataEnabled) {
    const {
      databaseConfig,
      isDatabaseManaged,
      resourceConfig,
      unmanagedDatabaseReason
    } = await importPackage<typeof import('@appweaver/data/config')>(
      '@appweaver/data/config',
      'doctor'
    );
    results.push(
      await checkGeneratedFiles(
        {
          modelPattern: resourceConfig.MODEL_PATTERN,
          typesPath: resourceConfig.GENERATED_TYPES_PATH,
          schemaPath: databaseConfig.SCHEMA_PATH
        },
        projectDir
      )
    );
    if (database && isDatabaseManaged()) {
      results.push(
        await checkMigrations(
          path.resolve(projectDir, databaseConfig.MIGRATIONS_DIR_PATH)
        )
      );
      results.push(await checkSqlMigrations());
    } else if (database) {
      // The migrations of a database another application manages are not the ones of this project
      results.push({
        name: 'migrations',
        status: 'pass',
        message: `The database is managed by another application (${unmanagedDatabaseReason()})`
      });
    }
  }

  results.push(checkSkill(projectDir, await loadSkillPackage()));
  return results;
}

/** Creates the application without starting it and validates every config section. */
async function checkConfig(): Promise<{
  result: CheckResult;
  dataEnabled: boolean;
}> {
  const name = 'config';
  try {
    const { createApp } = await import('@appweaver/core');
    await createApp({ autoStart: false });
    const { context } = await import('@appweaver/core/internal');
    const dataEnabled = context.modules.enabled.some(
      (module) => module.name === '@appweaver/data'
    );
    const { errors } = readConfigReport(configSections.values());
    return {
      dataEnabled,
      result:
        errors.length > 0
          ? {
              name,
              status: 'fail',
              message: errors.join('; '),
              hint: 'Run weaver config check for the keys and their environment variables'
            }
          : {
              name,
              status: 'pass',
              message: `Valid, ${context.modules.enabled.length} modules enabled`
            }
    };
  } catch (error) {
    return {
      dataEnabled: false,
      result: {
        name,
        status: 'fail',
        message: `The application fails to load: ${(error as Error).message}`,
        hint: 'Run weaver config check, or start the application to see the error'
      }
    };
  }
}

/** Reads the migrations `weaver migrate` would apply. */
async function checkMigrations(migrationsDir: string): Promise<CheckResult> {
  const name = 'migrations';
  if (!fs.existsSync(migrationsDir)) {
    return {
      name,
      status: 'warn',
      message: 'No migrations directory',
      hint: 'Run weaver migration new init'
    };
  }
  const plan = await planMigrations(migrationsDir);
  if (plan.status === 'up-to-date') {
    return { name, status: 'pass', message: 'The database is up to date' };
  }
  if (plan.status === 'pending') {
    return {
      name,
      status: 'warn',
      message: `${plan.migrations.length} pending: ${plan.migrations.join(', ')}`,
      hint: 'Run weaver migrate (weaver migrate --dry-run prints their SQL)'
    };
  }
  return {
    name,
    status: 'warn',
    message: `The migration status failed: ${plan.output.split('\n')[0]}`,
    hint: 'Check database.url, or run weaver doctor --no-database'
  };
}

/** Reads the SQL migrations `weaver migrate` would apply after the Prisma ones. */
async function checkSqlMigrations(): Promise<CheckResult> {
  const name = 'sql-migrations';
  try {
    const { pending, changed } = await pendingSqlMigrations('doctor');
    if (changed.length > 0) {
      return {
        name,
        status: 'fail',
        message: `Changed after they were applied: ${changed.join(', ')}`,
        hint: 'Revert them and add a new SQL migration, or run weaver migrate --fix-checksums'
      };
    }
    return pending.length > 0
      ? {
          name,
          status: 'warn',
          message: `${pending.length} pending: ${pending.join(', ')}`,
          hint: 'Run weaver migrate (weaver migrate --dry-run prints their SQL)'
        }
      : { name, status: 'pass', message: 'No pending SQL migrations' };
  } catch (error) {
    return {
      name,
      status: 'warn',
      message: `The SQL migration status failed: ${(error as Error).message.split('\n')[0]}`,
      hint: 'Check database.url and database.sqlDirPath, or run weaver doctor --no-database'
    };
  }
}

/** Loads the `@appweaver/skill` of the project, `undefined` without it. */
async function loadSkillPackage(): Promise<
  typeof import('@appweaver/skill') | undefined
> {
  try {
    return await import('@appweaver/skill');
  } catch {
    return undefined;
  }
}
