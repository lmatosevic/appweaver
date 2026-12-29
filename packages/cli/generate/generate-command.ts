import { Command } from 'commander';
import path from 'node:path';
import {
  config,
  configSections,
  DatabaseType,
  resolveDatabaseType,
  ResourceModel
} from '@appweaver/common';
import { isModuleEnabled } from '@appweaver/core';
import { writeConfigSchema } from '../config/config-schema';
import { generateTypes } from './generate-types';
import {
  generatePrismaSchema,
  introspectPrismaSchema,
  validateRelations
} from './generate-prisma-schema';
import { writeIndexMigrations } from './generate-index-migrations';
import {
  discoverProjectModules,
  spatialStorage,
  importPackage,
  isModulePackage,
  loadModels,
  ModelLoadError,
  seriesInDatabase
} from '../utils';

/** The outputs of `weaver generate`. */
export type GenerateTargets = {
  types: boolean;
  prismaSchema: boolean;
  configSchema: boolean;
};

/** The output flags of `weaver generate`, `configSchema` is `false` with `--no-config-schema`. */
export type GenerateTargetOptions = {
  types?: boolean;
  prismaSchema?: boolean;
  configSchema?: boolean;
};

/**
 * Registers the `generate` command, generating the types and the Prisma schema of the models, and the JSON Schema of
 * `appweaver.json`.
 *
 * @param {Command} program - The program to register the command on.
 */
export function generateCommand(program: Command): void {
  program
    .command('generate')
    .alias('g')
    .description(
      'Generate the TypeScript types and the Prisma schema of the models, and the JSON Schema of the config file.'
    )
    .option('--types', 'Generate the TypeScript types.')
    .option('--prisma-schema', 'Generate the Prisma schema and client.')
    .option('--config-schema', 'Generate the JSON Schema of the config file.')
    .option(
      '--no-config-schema',
      'Leave the JSON Schema of the config file out when generating everything.'
    )
    .option(
      '--model-pattern <pattern>',
      'Glob pattern of the model files. (default: from config)'
    )
    .option(
      '--types-path <path>',
      'Output path of the TypeScript types. (default: from config)'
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
      '--config-schema-path <path>',
      'Output path of the JSON Schema of the config file.',
      './appweaver.schema.json'
    )
    .option(
      '--no-registry',
      'Skip registering the types of every model in the resource registry of @appweaver/common.'
    )
    .option(
      '--no-prune',
      'Keep the framework models the project does not use (auth data model, File, Seeder).'
    )
    .option('--verbose', 'Print verbose output.')
    .action(async (_, command: Command) => {
      const quiet = !command.getOptionValue('verbose');

      // Discovering the modules registers the config sections they list
      const modules = await discoverProjectModules();
      const dataEnabled = isModuleEnabled(modules, '@appweaver/data');
      const options: GenerateTargetOptions = command.opts();
      const targets = generateTargets(options, dataEnabled);

      const selected =
        options.types || options.prismaSchema || options.configSchema === true;
      if (!selected && !dataEnabled) {
        console.log(
          'Skipping the types and the Prisma schema, the @appweaver/data module is not enabled'
        );
      }

      // Written first, so the sections of an importable but disabled @appweaver/data stay out
      if (targets.configSchema) {
        const configSchemaPath = command.getOptionValue('configSchemaPath');
        await writeConfigSchema(
          configSections.values(),
          configSchemaPath,
          modules.flatMap(({ module }) => module.loggers ?? [])
        );
        console.log(
          `Config schema generated to ${path.relative(process.cwd(), configSchemaPath)}`
        );
      }

      let typeGenerateResult: number = 0;
      let schemaGenerateResult: number = 0;
      if (targets.types || targets.prismaSchema) {
        const {
          databaseConfig,
          isDatabaseManaged,
          resourceConfig,
          spatialProvider
        } = await importPackage<typeof import('@appweaver/data/config')>(
          '@appweaver/data/config',
          'generate'
        );
        // The schema of another system is read from its database, not built from the models
        const introspected = databaseConfig.SCHEMA_SOURCE === 'database';

        const registeredByModules = new Set<string>();
        let models: Record<string, ResourceModel>;
        try {
          ({ models } = await loadModels(
            command.getOptionValue('modelPattern') ??
              resourceConfig.MODEL_PATTERN,
            command.getOptionValue('prune'),
            registeredByModules,
            modules
          ));
        } catch (error) {
          if (error instanceof ModelLoadError) {
            console.error(error.message);
            return process.exit(1);
          }
          throw error;
        }
        // Checked before anything is written, so the types are not left out of step with the schema
        const relationErrors =
          targets.prismaSchema && !introspected
            ? validateRelations(models)
            : [];
        if (relationErrors.length > 0) {
          relationErrors.forEach((relationError) =>
            console.error(relationError)
          );
          console.error(
            'Generation failed due to inconsistent relation definitions, the types and the Prisma schema were not written.'
          );
          return process.exit(2);
        }
        if (registeredByModules.size > 0) {
          console.warn(
            `Models registered by their module package, left out of the resource registry: ${[...registeredByModules].join(', ')}`
          );
        }

        if (targets.types) {
          // The registry belongs to the application, a module package registering
          // its models too would conflict with it
          let registry = command.getOptionValue('registry');
          if (registry && (await isModulePackage())) {
            console.log(
              'Skipping the resource registry in a module package, the application registers its models'
            );
            registry = false;
          }

          typeGenerateResult = await generateTypes(
            models,
            command.getOptionValue('typesPath') ??
              resourceConfig.GENERATED_TYPES_PATH,
            quiet,
            registry,
            registeredByModules
          );
        }

        if (targets.prismaSchema) {
          const schemaPath =
            command.getOptionValue('prismaSchemaPath') ??
            databaseConfig.SCHEMA_PATH;
          const clientDir =
            command.getOptionValue('clientDir') ??
            databaseConfig.CLIENT_OUTPUT_DIR_PATH;
          schemaGenerateResult = introspected
            ? await introspectPrismaSchema(schemaPath, clientDir, quiet)
            : await generatePrismaSchema(
                models,
                schemaPath,
                clientDir,
                quiet,
                seriesInDatabase(modules),
                spatialStorage(models, spatialProvider)
              );
          // The SQL migrations of the indexes belong to the application managing the database
          if (schemaGenerateResult === 0 && isDatabaseManaged()) {
            schemaGenerateResult = await generateIndexMigrations(
              models,
              databaseConfig.SQL_DIR_PATH,
              quiet
            );
          }
        }
      }

      if (typeGenerateResult !== 0 || schemaGenerateResult !== 0) {
        process.exit(typeGenerateResult || schemaGenerateResult);
      }
    });
}

/**
 * Picks the outputs of `weaver generate`: the selected ones, or every one when none is selected, the types and the
 * Prisma schema only with the `@appweaver/data` module enabled, the config schema unless `--no-config-schema` is
 * passed.
 *
 * @param {GenerateTargetOptions} options - The output flags of the command.
 * @param {boolean} dataEnabled - Whether the `@appweaver/data` module is enabled.
 * @return {GenerateTargets} The outputs to generate.
 */
export function generateTargets(
  options: GenerateTargetOptions,
  dataEnabled: boolean
): GenerateTargets {
  const configSchema = options.configSchema === true;
  if (options.types || options.prismaSchema || configSchema) {
    return {
      types: !!options.types,
      prismaSchema: !!options.prismaSchema,
      configSchema
    };
  }

  return {
    types: dataEnabled,
    prismaSchema: dataEnabled,
    configSchema: options.configSchema !== false
  };
}

/** Writes the SQL migration of the expression indexes, the exit code of a failure `1`. */
async function generateIndexMigrations(
  models: Record<string, ResourceModel>,
  sqlDirPath: string,
  quiet: boolean
): Promise<number> {
  try {
    const files = await writeIndexMigrations(
      models,
      sqlDirPath,
      resolveDatabaseType(
        (config.str('DATABASE_TYPE', '') || undefined) as
          | DatabaseType
          | undefined,
        config.str('DATABASE_URL', '')
      )
    );
    for (const file of quiet ? [] : files) {
      console.log(
        `SQL migration generated to ${path.relative(process.cwd(), file)}`
      );
    }
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}
