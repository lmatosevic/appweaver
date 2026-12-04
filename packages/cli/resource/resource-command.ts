import { Command } from 'commander';
import { appConfig } from '@appweaver/common';
import { isModuleEnabled } from '@appweaver/core';
import { discoverProjectModules } from '../utils/loader-util';
import { resourceFiles, writeResourceFiles } from './resource-files';

/**
 * Registers the `resource` command, creating the files of a new resource.
 *
 * @param {Command} program - The program to register the command on.
 */
export function resourceCommand(program: Command): void {
  const resource = program
    .command('resource')
    .description('Create the resources of the project.');

  resource
    .command('new')
    .description(
      'Create a resource in <sourcePath>/resources/<name>/: its model, service, routes and policy.'
    )
    .argument(
      '<name>',
      'Name of the resource in kebab-case and singular, i.e. blog-post for the BlogPost model.'
    )
    .option(
      '--no-service',
      'Leave out the service file of the resource, with --no-routes.'
    )
    .option(
      '--no-routes',
      'Leave out the routes file of the resource (left out without @appweaver/web).'
    )
    .option('--no-policy', 'Leave out the policy file of the resource.')
    .option('--dry-run', 'Print the files without writing them.')
    .action(async (name: string, _, command: Command) => {
      const dryRun = command.getOptionValue('dryRun') === true;
      let files: Record<string, string>;
      let routes = command.getOptionValue('routes') !== false;
      try {
        const modules = await discoverProjectModules();
        if (!isModuleEnabled(modules, '@appweaver/data')) {
          throw new Error(
            'weaver resource new needs the @appweaver/data module, add it with: weaver module add data'
          );
        }
        if (routes && !isModuleEnabled(modules, '@appweaver/web')) {
          console.warn(
            'Leaving out the routes file, since the @appweaver/web module is not enabled.'
          );
          routes = false;
        }
        files = resourceFiles(
          name,
          {
            service: command.getOptionValue('service') !== false,
            routes,
            policy: command.getOptionValue('policy') !== false
          },
          appConfig.SOURCE_PATH
        );
        if (!dryRun) {
          writeResourceFiles(process.cwd(), files);
        }
      } catch (e) {
        console.error((e as Error).message);
        process.exit(1);
      }
      console.log(dryRun ? 'Files that would be created:' : 'Created:');
      Object.keys(files).forEach((file) => console.log(`  ${file}`));
      console.log(
        `\nNext: weaver generate, then weaver migration new add_${name.replace(/-/g, '_')}`
      );
    });
}
