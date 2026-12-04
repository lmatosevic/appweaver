import { Command } from 'commander';
import { TaskError } from './load-tasks';
import {
  buildJsonReport,
  JSON_OPTION_DESCRIPTION,
  printJson
} from '../utils/output-util';
import { listTaskEntries, listTasks, runTask } from './run-task';

/**
 * Registers the `run` command, running a one-shot task with the application, or listing the tasks without one.
 *
 * @param {Command} program - The program to register the command on.
 */
export function runCommand(program: Command): void {
  // The options after the task are passed to it
  program.enablePositionalOptions();

  program
    .command('run')
    .alias('r')
    .description(
      'Run a task with the application, without starting its server, then exit. Lists the tasks without a task.'
    )
    .argument(
      '[task]',
      'Task name or file, i.e. reports:daily or src/tasks/report.ts.'
    )
    .argument('[args...]', 'Arguments and options passed to the task.')
    .option('--json', JSON_OPTION_DESCRIPTION)
    .passThroughOptions()
    .action(
      async (
        task: string | undefined,
        args: string[],
        options: { json?: boolean }
      ) => {
        try {
          if (options.json && task) {
            throw new TaskError(
              'weaver run --json lists the tasks, without a task: an option of a task goes after its name'
            );
          }
          if (options.json) {
            printJson(await buildJsonReport(listTaskEntries));
            process.exit(0);
          }
          if (!task) {
            console.log(await listTasks());
            process.exit(0);
          }
          process.exit(await runTask(task, args));
        } catch (error) {
          if (error instanceof TaskError) {
            console.error(error.message);
          } else {
            console.error('Task failed', error);
          }
          process.exit(1);
        }
      }
    );
}
