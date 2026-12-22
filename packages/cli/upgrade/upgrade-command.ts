import { Command } from 'commander';
import { compareVersions } from '@appweaver/common';
import { loadLocalPackageJson } from '../utils';
import { findReplacedPackages } from './replaced-packages';
import {
  fetchScaffoldDependencies,
  isMajorUpgrade,
  loadInstalledVersion,
  PackageUpdate,
  resolveScaffoldUpdates
} from './scaffold-dependencies';
import { updateOutdatedTsconfigs } from './tsconfig-options';
import { upgradePackages } from './upgrade-packages';
import { syncProjectSkill } from '../skill/sync-skill';

/**
 * Registers the `upgrade` command, upgrading the Appweaver packages and their companion packages.
 *
 * @param {Command} program - The program to register the command on.
 */
export function upgradeCommand(program: Command): void {
  program
    .command('upgrade')
    .alias('up')
    .description('Upgrade the Appweaver packages and their companion packages.')
    .argument(
      '[packages...]',
      '@appweaver/* packages to upgrade, i.e. @appweaver/core @appweaver/cli. (default: every installed one)'
    )
    .option(
      '--no-companions',
      'Skip upgrading the installed companion packages (i.e. prisma, its adapters, typebox) to the versions of the target release.'
    )
    .option(
      '--tooling',
      'Also upgrade the installed tooling packages outside @appweaver/tooling (i.e. @types/bun) to the versions of the target release.'
    )
    .option(
      '--no-skill',
      'Skip upgrading the AI agent skill files in the agent directories (i.e. .claude, .agents) of the project.'
    )
    .option(
      '--target-version <version>',
      'Version to upgrade the packages to.',
      'latest'
    )
    .option(
      '--dry-run',
      'Print the packages that would be upgraded without installing them.'
    )
    .option(
      '-f, --force',
      'Upgrade despite the peerDependency version mismatches.'
    )
    .option('--verbose', 'Print verbose output.')
    .action(async (packages: string[], _, command: Command) => {
      const quiet = !command.getOptionValue('verbose');
      const force = command.getOptionValue('force');
      const updateSkill = command.getOptionValue('skill');
      const updateCompanions = command.getOptionValue('companions');
      const updateTooling = !!command.getOptionValue('tooling');
      const dryRun = !!command.getOptionValue('dryRun');
      const targetVersion = command.getOptionValue('targetVersion');
      // The project the packages are installed in, given to the package manager explicitly
      const projectDir = process.cwd();

      // Load all currently installed packages
      const installedPackages: Record<string, string> = {};
      try {
        const pkg = await loadLocalPackageJson();
        const allDeps: Record<string, string> = {
          ...(pkg.dependencies ?? {}),
          ...(pkg.devDependencies ?? {})
        };
        for (const [name, version] of Object.entries(allDeps)) {
          installedPackages[name] = version;
        }
      } catch (e) {
        if (!quiet) {
          console.error(e);
        }
        console.error('Unable to open package.json file');
        process.exit(1);
      }

      // Create a list of packages to update (without version suffix)
      const packagesToUpdate: string[] = [];
      if (packages.length > 0) {
        packagesToUpdate.push(
          ...packages.map((p) => {
            const at = p.lastIndexOf('@');
            return at > 0 ? p.slice(0, at) : p;
          })
        );
      } else {
        packagesToUpdate.push(...Object.keys(installedPackages));
      }

      // The target version applies only to the Appweaver packages
      const appweaverPackages = packagesToUpdate.filter((p) =>
        p.startsWith('@appweaver/')
      );

      if (appweaverPackages.length === 0) {
        console.log(`No @appweaver packages found for upgrade.`);
        process.exit(0);
      }

      // Check if there are already greater versions installed for each package
      if (targetVersion !== 'latest' && !quiet) {
        for (const packageName of appweaverPackages) {
          const installedPackageVersion = installedPackages[packageName];
          if (installedPackageVersion) {
            const cleanInstalled = installedPackageVersion.replace(
              /^[^0-9]*/,
              ''
            );
            if (compareVersions(cleanInstalled, targetVersion) > 0) {
              console.warn(
                `${packageName} already has greater version ${cleanInstalled} than the requested version ${targetVersion}`
              );
            }
          }
        }
      }

      const updates: PackageUpdate[] = [];
      for (const name of appweaverPackages) {
        const from =
          (await loadInstalledVersion(name)) ??
          installedPackages[name] ??
          'none';
        updates.push({ name, from, to: targetVersion });
      }

      // Companion and tooling packages follow the versions the target release is built with
      if (updateCompanions || updateTooling) {
        const scaffold = await fetchScaffoldDependencies(targetVersion);
        if (scaffold) {
          updates.push(
            ...(await resolveScaffoldUpdates(scaffold, installedPackages, {
              companion: updateCompanions,
              tooling: updateTooling
            }))
          );
        } else {
          console.warn(
            `Unable to resolve the companion package versions of @appweaver/cli@${targetVersion}, ` +
              'upgrading only the Appweaver packages.'
          );
        }
      }

      if (dryRun) {
        console.log('Packages that would be upgraded:');
        printUpdates(updates);
        return;
      }

      const status = await upgradePackages(
        Object.fromEntries(updates.map(({ name, to }) => [name, to])),
        force,
        quiet,
        projectDir,
        await isMajorUpgrade(
          appweaverPackages,
          installedPackages,
          targetVersion
        )
      );

      if (status === 0) {
        if (updateSkill) {
          await syncProjectSkill(projectDir, { quiet });
        }
        console.log(`Successfully upgraded packages:`);
        printUpdates(updates);

        const tsconfigs = await updateOutdatedTsconfigs(projectDir);
        if (tsconfigs.length > 0) {
          console.log(
            `\nUpdated ${tsconfigs.join(', ')} for TypeScript 6, review the changes.`
          );
        }

        if (updates.some(({ name }) => isPrismaPackage(name))) {
          console.log(
            '\nPrisma was upgraded, run `weaver generate` to regenerate the Prisma client.'
          );
        }

        const upgraded = new Set(updates.map(({ name }) => name));
        for (const { name, replacement } of findReplacedPackages(
          installedPackages
        )) {
          if (upgraded.has(replacement) || installedPackages[replacement]) {
            console.log(
              `\n${replacement} replaces ${name}: change the imports to ${replacement}, then uninstall ${name}.`
            );
          }
        }
      } else {
        console.error(
          'Upgrade did not complete successfully. Use --verbose flag to see error details.'
        );
        process.exit(1);
      }
    });
}

function printUpdates(updates: PackageUpdate[]): void {
  const width = Math.max(...updates.map(({ name }) => name.length));
  for (const { name, from, to } of updates) {
    console.log(`  ${name.padEnd(width)}  ${from} -> ${to}`);
  }
}

function isPrismaPackage(name: string): boolean {
  return name === 'prisma' || name.startsWith('@prisma/');
}
