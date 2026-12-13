import { Runtime, appConfig } from '@appweaver/common';
import { isBunProcess, runProcess } from '../utils';

/**
 * Installs the packages with the specified versions.
 *
 * @param {Record<string, string>} packages - The versions to install, keyed by package name.
 * @param {boolean} [force=false] - Whether to forcibly update the packages, overriding any potential constraints.
 * @param {boolean} [quiet=true] - Whether to suppress output logs during the update process.
 * @param {string} [cwd] - The directory of the project, by default the working directory.
 * @param {boolean} [major=false] - Whether every Appweaver package moves to a later major version, which npm refuses
 * since the installed ones require each other at the old one.
 * @return {Promise<number>} A promise that resolves with the exit code of the package manager.
 */
export async function upgradePackages(
  packages: Record<string, string>,
  force: boolean = false,
  quiet: boolean = true,
  cwd: string = process.cwd(),
  major: boolean = false
): Promise<number> {
  const packagesWithVersion = Object.entries(packages).map(
    ([name, version]) => `${name}@${version}`
  );

  if (isBunRuntime()) {
    return upgradeBunPackages(packagesWithVersion, quiet, cwd);
  } else {
    return upgradeNodePackages(packagesWithVersion, force, quiet, cwd, major);
  }
}

/**
 * Whether the project's packages are managed with Bun instead of npm.
 *
 * @return {boolean} `true` when running in Bun with the Bun application runtime configured.
 */
export function isBunRuntime(): boolean {
  return isBunProcess() && appConfig.RUNTIME === Runtime.Bun;
}

/**
 * Updates the specified Node.js packages using npm.
 *
 * @param {string[]} packages - An array of package names to update.
 * @param {boolean} force - A flag indicating whether to force the update by ignoring peer dependencies.
 * @param {boolean} quiet - A flag indicating whether to suppress output during the update process.
 * @param {string} cwd - The directory of the project.
 * @param {boolean} major - Whether to install without the peer dependencies of the installed versions, then check the
 * ones of the new versions.
 * @return {Promise<number>} A promise that resolves with the exit code of the npm process.
 */
async function upgradeNodePackages(
  packages: string[],
  force: boolean,
  quiet: boolean,
  cwd: string,
  major: boolean
): Promise<number> {
  // npm keeps an installed package in the dependencies section it is already in
  const status = await runProcess(
    'npm',
    ['install', ...packages, ...(force || major ? ['--legacy-peer-deps'] : [])],
    { quiet, cwd }
  );
  if (status !== 0 || force || !major) {
    return status;
  }

  // A plain install fails on a conflict of the new versions, and adds the peer dependencies the first one skipped
  const checked = await runProcess('npm', ['install'], { quiet, cwd });
  if (checked !== 0) {
    console.error(
      'The packages were upgraded, but npm refuses their peer dependencies. Run npm install to see the conflicts.'
    );
  }
  return checked;
}

/**
 * Updates the specified Bun packages by adding them to the project.
 *
 * @param {string[]} packages - An array of package names to update or add.
 * @param {boolean} quiet - A flag to suppress output if set to true.
 * @param {string} cwd - The directory of the project.
 * @return {Promise<number>} A promise that resolves to the exit code of the process.
 */
async function upgradeBunPackages(
  packages: string[],
  quiet: boolean,
  cwd: string
): Promise<number> {
  // Bun already handles peerDependency version mismatch without error
  return runProcess('bun', ['add', ...packages], { quiet, cwd });
}
