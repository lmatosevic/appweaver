import { execFile, spawn, spawnSync } from 'node:child_process';
import { config, appConfig, shellEnv } from '@appweaver/common';

/**
 * Executes a shell command with optional arguments and configuration parameters.
 *
 * @param {string} cmd - The command to execute.
 * @param {string[]} [args=[]] - An array of arguments to pass to the command.
 * @param {Object} [params={ quiet: false }] - Configurations for how the process should run.
 * @param {boolean} [params.quiet=false] - If true, suppresses the process output.
 * @param {AbortSignal} [params.signal] - Optional AbortSignal to terminate the running process.
 * @param {string} [params.cwd] - The directory to run the command in, by default the working directory. A command
 * changing the files of a project, i.e. installing packages, is always given the directory of its project.
 * @param {boolean} [params.forwardTermination=false] - If true, a SIGTERM of this process is handed to the command,
 * whose exit ends this process too: a container stops its main process only, which would otherwise end at once and
 * leave the command killed without its graceful shutdown. Not on Windows, which has no such signal.
 * @return {Promise<number>} A promise that resolves with the exit code of the process.
 */
export function runProcess(
  cmd: string,
  args: string[] = [],
  params: {
    quiet?: boolean;
    signal?: AbortSignal;
    cwd?: string;
    forwardTermination?: boolean;
  } = {}
): Promise<number> {
  const { quiet = false, signal, cwd } = params;
  const forwardTermination =
    !!params.forwardTermination && process.platform !== 'win32';
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return resolve(0);
    }

    const command = args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd;
    // exec replaces the shell with the command, so the abort kills, and the forwarded signal reaches, the command itself
    const replacesShell =
      forwardTermination || (signal && process.platform !== 'win32');
    const child = spawn(replacesShell ? `exec ${command}` : command, {
      stdio: quiet ? 'ignore' : 'inherit',
      shell: true,
      cwd,
      env: { ...process.env, WEAVER_CLI: undefined }
    });

    let aborted = false;
    let exited = false;

    // Ctrl+C in a terminal reaches the child as well, so it may already be
    // gone, or be exiting, by the time the abort kills it
    const abortHandler = async () => {
      if (!child.pid || exited) {
        return;
      }

      aborted = true;
      try {
        await killProcess(child.pid);
      } catch (e) {
        if (!isProcessGoneError(e, child.pid)) {
          console.error('Failed to kill process:', e);
        }
      }
      resolve(0);
    };

    signal?.addEventListener('abort', abortHandler, { once: true });

    // Only SIGTERM: the SIGINT of a terminal reaches the command by itself, and a second one would end its shutdown
    const terminate = () => child.kill('SIGTERM');
    if (forwardTermination) {
      process.on('SIGTERM', terminate);
    }

    child.on('error', (e) => {
      process.off('SIGTERM', terminate);
      reject(e);
    });

    child.on('close', (code) => {
      exited = true;
      process.off('SIGTERM', terminate);
      signal?.removeEventListener('abort', abortHandler);
      if (!aborted) {
        resolve(code ?? 99);
      }
    });
  });
}

/**
 * Executes a shell command and collects its standard and error output.
 *
 * @param {string} cmd - The command to execute.
 * @param {string[]} [args=[]] - An array of arguments to pass to the command.
 * @param {NodeJS.ProcessEnv} [env={}] - Environment variables of the command, over the ones of the process.
 * @return {Promise<{ code: number; stdout: string; stderr: string }>} A promise that resolves with the exit code and
 * the outputs.
 */
export function runProcessOutput(
  cmd: string,
  args: string[] = [],
  env: NodeJS.ProcessEnv = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const command = args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd;
    const child = spawn(command, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: true,
      env: { ...process.env, WEAVER_CLI: undefined, ...env }
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 99, stdout, stderr }));
  });
}

/**
 * Kills a process at once. On Windows the command runs as a child of its
 * shell, so the processes it started are killed with it.
 */
async function killProcess(pid: number): Promise<void> {
  if (process.platform !== 'win32') {
    process.kill(pid, 'SIGKILL');
    return;
  }

  await new Promise<void>((resolve, reject) => {
    execFile(
      'taskkill',
      ['/pid', String(pid), '/t', '/f'],
      { windowsHide: true },
      (error, _stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve()
    );
  });
}

/**
 * Whether killing failed only because the process had already exited, which
 * leaves it exactly as the kill intended. A process exiting right before the
 * kill fails it with the message of `taskkill` on Windows, localized, so a
 * process no longer running counts as gone too.
 */
function isProcessGoneError(error: unknown, pid: number): boolean {
  return (
    /not found|no running instance/.test(String(error)) ||
    !isProcessRunning(pid)
  );
}

/**
 * Whether a process with the PID is running, signal 0 only checks that it
 * exists. EPERM means it exists, owned by another user.
 */
function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Verifies that the application's runtime environment matches the specified environment.
 * Terminates the process with an error message if the environments do not match.
 *
 * @param {string} env - The expected environment (e.g., 'prod', 'dev').
 * @param {string} message - The error message to display if the environment does not match.
 */
export function assertEnv(env: string, message: string): void {
  if (appConfig.ENV !== env) {
    console.error(message);
    process.exit(1);
  }
}

/**
 * Verifies that the application's runtime environment matches one of the specified environments.
 * Terminates the process with an error message if the environment does not match any of the provided options.
 *
 * @param {string[]} envs - An array of expected environments (e.g., ['prod', 'dev', 'test']).
 * @param {string} message - The error message to display if the environment does not match any of the provided options.
 */
export function assertEnvs(envs: string[], message: string): void {
  if (!envs.includes(appConfig.ENV)) {
    console.error(message);
    process.exit(1);
  }
}

/**
 * Gives Prisma the consent to the dangerous actions of an AI agent, such as a database reset, or withdraws it when
 * they are disabled. A consent the environment already holds is kept while they are enabled. Call it before every
 * Prisma command that may lose data.
 *
 * @param {boolean} [enabled=DATABASE_AI_DANGEROUS_ACTIONS_ENABLED] - Whether an AI agent may run them.
 */
export function setAiDangerousActionConsent(
  enabled: boolean = config.bool('DATABASE_AI_DANGEROUS_ACTIONS_ENABLED', true)
): void {
  if (enabled) {
    process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION ||=
      'Allowed by the appweaver config';
  } else {
    // empty rather than deleted, so the .env loaded by prisma.config.ts cannot restore it
    process.env.PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION = '';
  }
}

/**
 * Checks if the current environment is a Bun.js process.
 *
 * This method determines whether the global `Bun` object is defined,
 * which indicates the code is running in a Bun.js runtime environment.
 *
 * @return {boolean} Returns `true` if the `Bun` object is defined, otherwise `false`.
 */
export function isBunProcess(): boolean {
  return typeof Bun !== 'undefined';
}

/**
 * Runs the command again in a Bun process, for a project of the Bun runtime started with Node. The arguments are passed
 * as they are, without a shell, and the environment is the one the command was started with, without the `.env` files
 * the config loaded (`shellEnv`), Bun loading none either (`--no-env-file`): the config of the Bun process loads them
 * itself, and a `NODE_ENV` of a `.env` file would pass for the one of the shell, i.e. run the tests in `dev`.
 *
 * @param {string[]} args - The arguments of the Bun process, `process.argv.slice(1)`: the script and its arguments.
 * @param {NodeJS.ProcessEnv} [env=shellEnv] - The environment of the Bun process.
 * @return {number | undefined} The exit code of the Bun process, or `undefined` when Bun is not installed.
 */
export function runInBun(
  args: string[],
  env: NodeJS.ProcessEnv = shellEnv
): number | undefined {
  // Windows finds the bun.cmd of an npm install through its shell only, which takes the arguments quoted
  const shell = process.platform === 'win32';
  const quote = (arg: string) =>
    shell ? `"${arg.replace(/"/g, '\\"')}"` : arg;
  const check = spawnSync('bun', ['--version'], { stdio: 'ignore', shell });
  if (check.status !== 0) {
    return undefined;
  }
  const result = spawnSync('bun', ['--no-env-file', ...args].map(quote), {
    stdio: 'inherit',
    shell,
    env: { ...env }
  });
  return result.status ?? 1;
}
