/**
 * Sets the environment of the framework logs for a `weaver` command, before `@appweaver/common` reads its config: the
 * logs stay silent behind the output of a command (`WEAVER_CLI`), except for a task run with the application, which
 * logs like it (a task run by a cron job of Kubernetes leaves its logs), on stderr unless `LOG_STREAM` says otherwise,
 * so the stdout of the task holds its own output alone. This module imports nothing, so it runs first.
 *
 * @param {string[]} args - The arguments of the command, `process.argv.slice(2)`.
 * @param {NodeJS.ProcessEnv} [env=process.env] - The environment to set.
 */
export function setCliLogEnv(
  args: string[],
  env: NodeJS.ProcessEnv = process.env
): void {
  const [command, task] = args;
  if ((command === 'run' || command === 'r') && task && !task.startsWith('-')) {
    env.LOG_STREAM ??= 'stderr';
  } else {
    env.WEAVER_CLI = 'true';
  }
}
