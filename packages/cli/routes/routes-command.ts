import { Command } from 'commander';
import { CacheService, createApp, inject, isDefined } from '@appweaver/core';
import { cacheConfig } from '@appweaver/core/config';
import { context } from '@appweaver/core/internal';
import { importPackage } from '../utils/package-util';
import {
  buildJsonReport,
  JSON_OPTION_DESCRIPTION,
  printJson
} from '../utils/output-util';
import {
  buildRoutesReport,
  formatRoutesReport,
  RoutesReportOptions,
  ServerRoute
} from './routes-report';

/**
 * Registers the `routes` command, printing every route, realtime event and MCP tool of every model and view, with its
 * access and cache, and the other routes of the application.
 *
 * @param {Command} program - The program to register the command on.
 */
export function routesCommand(program: Command): void {
  program
    .command('routes')
    .description(
      'Print the routes, realtime events and MCP tools of every model, with their access and cache.'
    )
    .option('--model <name>', 'Print the ones of a model alone.')
    .option('--json', JSON_OPTION_DESCRIPTION)
    .action(async (_, command: Command) => {
      try {
        const json = command.getOptionValue('json') === true;
        const report = json
          ? await buildJsonReport(() => readRoutesReport(command))
          : await readRoutesReport(command);

        if (!report) {
          console.error(
            'weaver routes needs the @appweaver/web module, which is disabled'
          );
          process.exit(1);
        }
        if (json) {
          printJson(report);
        } else {
          console.log(formatRoutesReport(report));
        }
        process.exit(0);
      } catch (error) {
        console.error('Listing the routes failed', error);
        process.exit(1);
      }
    });
}

/**
 * Creates the application without starting it and builds the report of its routes.
 *
 * @param {Command} command - The `routes` command, with its options.
 * @return {Promise<ReturnType<typeof buildRoutesReport> | undefined>} The report, or nothing without the web module.
 */
async function readRoutesReport(
  command: Command
): Promise<ReturnType<typeof buildRoutesReport> | undefined> {
  await createApp({ autoStart: false });

  if (!isDefined('HttpServer')) {
    return undefined;
  }

  const web = await importPackage<{
    resourceRoutesPrefix(basePath: string): string;
    routeAccess: RoutesReportOptions['routeAccess'];
  }>('@appweaver/web', 'routes');
  const routes = await inject<{ routes(): Promise<ServerRoute[]> }>(
    'HttpServer'
  ).routes();
  const groups = [...context.resource.routes.values()].map((entry) => ({
    prefix: web.resourceRoutesPrefix(entry.basePath),
    config: entry.config
  }));
  return buildRoutesReport(routes, groups, {
    routeAccess: web.routeAccess,
    cacheEnabled: cacheConfig.ENABLED && isDefined(CacheService),
    defaultCacheTtl: cacheConfig.DEFAULT_TTL,
    model: command.getOptionValue('model')
  });
}
