import { Command } from 'commander';
import { ResourceRoutesConfig } from '@appweaver/common';
import { createApp, inject, isDefined } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import {
  buildRoutesReport,
  formatRoutesReport,
  ServerRoute
} from './routes-report';

/**
 * Registers the `routes` command, printing every route, realtime event and MCP tool of every model, with its access
 * and cache, and the other routes of the application.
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
    .option('--json', 'Print the report as JSON.')
    .action(async (_, command: Command) => {
      try {
        await createApp({ autoStart: false });

        if (!isDefined('HttpServer')) {
          console.error(
            'weaver routes needs the @appweaver/web module, which is disabled'
          );
          process.exit(1);
        }

        const routes = await inject<{ routes(): Promise<ServerRoute[]> }>(
          'HttpServer'
        ).routes();
        const resources = new Map<string, ResourceRoutesConfig>(
          [...context.resource.routes.entries()].map(([name, entry]) => [
            String(name),
            entry.config
          ])
        );
        const report = buildRoutesReport(
          routes,
          resources,
          command.getOptionValue('model')
        );

        console.log(
          command.getOptionValue('json')
            ? JSON.stringify(report)
            : formatRoutesReport(report)
        );
        process.exit(0);
      } catch (error) {
        console.error('Listing the routes failed', error);
        process.exit(1);
      }
    });
}
