import path from 'node:path';
import { configOverrides, telemetryEnabled, withSpan } from '@appweaver/common';
import { createApp, runInRequestScope } from '@appweaver/core';
import {
  TaskList,
  appTasksDir,
  findTask,
  isTaskPath,
  loadTaskFile,
  loadTasks
} from './load-tasks';
import { parseTaskArgs } from './parse-task-args';

/**
 * Runs a task by its name or its file: creates the application without starting its server or its scheduled jobs,
 * parses the arguments, then starts the application for the task and stops it. Invalid arguments and `--help` exit
 * before the application starts.
 *
 * @param {string} target - The name of the task, or the path of its file.
 * @param {string[]} argv - The arguments given after the task.
 * @return {Promise<number>} The exit code: the number the task returns, otherwise `0`.
 */
export async function runTask(target: string, argv: string[]): Promise<number> {
  const app = await createTaskApp();
  const { name, task } = isTaskPath(target)
    ? await loadTaskFile(target)
    : await findTask(target);

  const parsed = parseTaskArgs(name, task, argv);
  if ('exitCode' in parsed) {
    return parsed.exitCode;
  }

  await app.start();
  try {
    // The changes of the task are audited under its name
    const run = () =>
      runInRequestScope({ source: 'task', action: `task.${name}` }, () =>
        task.run(parsed.context)
      );
    // The root span of the trace of the task, exported when the application stops
    const result = telemetryEnabled('task')
      ? await withSpan(
          `task ${name}`,
          { root: true, attributes: { 'appweaver.task.name': name } },
          run
        )
      : await run();
    return typeof result === 'number' ? result : 0;
  } finally {
    await app.stop();
  }
}

/**
 * Lists the tasks of the application and of the enabled modules with their descriptions.
 *
 * @return {Promise<string>} The text of the list.
 */
export async function listTasks(): Promise<string> {
  await createTaskApp();
  return formatTasks(await loadTasks());
}

/**
 * Lists the tasks of the application and of the enabled modules as data, for `weaver run --json`.
 *
 * @return {Promise<Object>} The tasks with their file relative to the project (`/` separated on every platform), and the
 * files failing to load.
 */
export async function listTaskEntries(): Promise<{
  tasks: {
    name: string;
    description?: string;
    module?: string;
    file: string;
  }[];
  failed: { file: string; error: string }[];
}> {
  await createTaskApp();
  const { tasks, failed } = await loadTasks();
  return {
    tasks: tasks.map(({ name, task, module, file }) => ({
      name,
      description: task.description,
      module,
      file: projectPath(file)
    })),
    failed: failed.map(({ file, error }) => ({
      file: projectPath(file),
      error: error.message
    }))
  };
}

/**
 * Formats the tasks like `weaver run` prints them.
 *
 * @param {TaskList} list - The tasks and the files failing to load.
 * @return {string} The text of the list.
 */
export function formatTasks({ tasks, failed }: TaskList): string {
  const lines = ['Usage: weaver run <task> [args...]', ''];
  if (tasks.length === 0) {
    lines.push(`No tasks in ${path.relative(process.cwd(), appTasksDir())}`);
  } else {
    const width = Math.max(...tasks.map((task) => task.name.length));
    lines.push('Tasks:');
    for (const { name, task, module } of tasks) {
      const description = [task.description, module && `[${module}]`];
      lines.push(
        `  ${name.padEnd(width)}  ${description.filter(Boolean).join(' ')}`.trimEnd()
      );
    }
  }
  for (const { file, error } of failed) {
    lines.push('', `The file ${file} failed to load: ${error.message}`);
  }
  lines.push('', 'Run weaver run <task> --help for the usage of a task.');
  return lines.join('\n');
}

/** Creates the application of a task, without starting its server, its health listener or its scheduled jobs. */
async function createTaskApp() {
  configOverrides.SCHEDULER_AUTO_START_JOB = false;
  // A task runs a maintenance job itself, if it wants one
  configOverrides.MAINTENANCE_ENABLED = false;
  // Nor does it keep the connections of the watched messaging channels: `messaging-sync` reads them itself
  configOverrides.MESSAGING_RECEIVE_ENABLED = false;
  configOverrides.SERVER_LISTEN = false;
  // The application the task runs in may already listen on the health port
  configOverrides.HEALTH_CHECK_PORT = 0;
  // Nor does a load balancer send it requests, so a stopped task ends at once
  configOverrides.APP_SHUTDOWN_DELAY = 0;
  return createApp({ autoStart: false });
}

/** A file relative to the project, `/` separated so the report reads the same on Windows. */
function projectPath(file: string): string {
  return path.relative(process.cwd(), file).split(path.sep).join('/');
}
