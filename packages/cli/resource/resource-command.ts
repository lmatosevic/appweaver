import { Command } from 'commander';
import { appConfig } from '@appweaver/common';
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
      'Create a resource in <sourcePath>/resources/<name>/: its model and routes, and its service and policy when asked.'
    )
    .argument(
      '<name>',
      'Name of the resource in kebab-case and singular, i.e. blog-post for the BlogPost model.'
    )
    .option('--service', 'Add the service file of the resource.')
    .option('--policy', 'Add the policy file of the resource.')
    .option('--no-routes', 'Leave out the routes file of the resource.')
    .option('--dry-run', 'Print the files without writing them.')
    .action((name: string, _, command: Command) => {
      const dryRun = command.getOptionValue('dryRun') === true;
      let files: Record<string, string>;
      try {
        files = resourceFiles(
          name,
          {
            routes: command.getOptionValue('routes') !== false,
            service: command.getOptionValue('service') === true,
            policy: command.getOptionValue('policy') === true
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
