import path from 'node:path';
import { Command } from 'commander';
import { appConfig, configSections } from '@appweaver/common';
import { writeConfigSchema } from './config-schema';
import { formatConfigRows, readConfigReport } from './config-report';
import {
  buildJsonReport,
  JSON_OPTION_DESCRIPTION,
  printJson
} from '../utils/output-util';

/**
 * Creates the application without starting it, so every module and file of the application has defined its config
 * sections.
 */
async function loadSections() {
  const { createApp } = await import('@appweaver/core');
  await createApp({ autoStart: false });
  return configSections.values();
}

/** The logger names of the modules enabled by {@link loadSections}. */
async function loadLoggerNames() {
  const { context } = await import('@appweaver/core/internal');
  return context.modules.enabled.flatMap((module) => module.loggers ?? []);
}

/**
 * Registers the `config` command, generating the JSON Schema of the config, printing and checking its values.
 *
 * @param {Command} program - The program to register the command on.
 */
export function configCommand(program: Command): void {
  const command = program
    .command('config')
    .alias('cfg')
    .description('Inspect the configuration of the application.');

  command
    .command('schema')
    .description(
      'Generate the JSON Schema of the config file from the config sections of the enabled modules.'
    )
    .option(
      '-o, --output-path <path>',
      'Output path of the JSON Schema.',
      './appweaver.schema.json'
    )
    .action(async (_, subcommand: Command) => {
      const outputPath = subcommand.getOptionValue('outputPath');
      try {
        await writeConfigSchema(
          await loadSections(),
          outputPath,
          await loadLoggerNames()
        );
        console.log(
          `Schema generated to ${path.relative(process.cwd(), outputPath)}, point the $schema of appweaver.json (or the yaml-language-server comment of appweaver.yml) to it`
        );
        process.exit(0);
      } catch (error) {
        console.error('Schema generation failed', error);
        process.exit(1);
      }
    });

  command
    .command('print')
    .description(
      'Print every config value with its source (env, json, module, default), the secrets hidden.'
    )
    .option('--json', JSON_OPTION_DESCRIPTION)
    .action(async (options: { json?: boolean }) => {
      const { rows, errors } = options.json
        ? await buildJsonReport(readReport)
        : await readReport();
      if (options.json) {
        printJson({ environment: appConfig.ENV, keys: rows, errors });
        return process.exit(errors.length > 0 ? 1 : 0);
      }
      console.log(`Environment: ${appConfig.ENV}\n`);
      formatConfigRows(rows).forEach((line) => console.log(line));
      errors.forEach((error) => console.error(`\n${error}`));
      process.exit(errors.length > 0 ? 1 : 0);
    });

  command
    .command('check')
    .description(
      'Validate the config of every enabled module, i.e. NODE_ENV=prod weaver config check in CI.'
    )
    .option('--json', JSON_OPTION_DESCRIPTION)
    .action(async (options: { json?: boolean }) => {
      const { errors } = options.json
        ? await buildJsonReport(readReport)
        : await readReport();
      if (options.json) {
        printJson({
          environment: appConfig.ENV,
          valid: errors.length === 0,
          errors
        });
        return process.exit(errors.length > 0 ? 1 : 0);
      }
      if (errors.length > 0) {
        errors.forEach((error) => console.error(error));
        process.exit(1);
      }
      console.log(`Config of the "${appConfig.ENV}" environment is valid`);
      process.exit(0);
    });
}

/**
 * Reads the report of the config, a failure to load the config sections being its one error.
 *
 * @return {Promise<ReturnType<typeof readConfigReport>>} The keys and the errors.
 */
async function readReport(): Promise<ReturnType<typeof readConfigReport>> {
  try {
    return readConfigReport(await loadSections());
  } catch (error) {
    return { rows: [], errors: [(error as Error).message] };
  }
}
