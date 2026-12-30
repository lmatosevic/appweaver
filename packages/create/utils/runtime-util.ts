import type { Runtime } from '../scaffold/types';

/**
 * Detects the runtime the command is run with, the default one of a new project. `bun create` and `bunx` start the
 * binary in Node (its shebang) when Node is installed, so Bun is told by the user agent its package manager sets, and
 * by the process itself when Bun runs the file.
 *
 * @example
 * detectRuntime({ npm_config_user_agent: 'bun/1.3.0 npm/? node/v24.3.0 linux x64' }); // 'bun'
 *
 * @param {NodeJS.ProcessEnv} env - The environment variables of the process.
 * @param {NodeJS.ProcessVersions} versions - The versions of the process, with `bun` in Bun.
 * @return {Runtime} `bun` when the command is run with Bun, `node` otherwise.
 */
export function detectRuntime(
  env: NodeJS.ProcessEnv = process.env,
  versions: NodeJS.ProcessVersions = process.versions
): Runtime {
  const userAgent = env.npm_config_user_agent ?? '';
  return userAgent.startsWith('bun/') || versions.bun !== undefined
    ? 'bun'
    : 'node';
}
