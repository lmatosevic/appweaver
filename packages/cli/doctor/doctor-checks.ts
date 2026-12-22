import fs from 'node:fs';
import path from 'node:path';
import { glob, globSync } from 'glob';
import type * as SkillPackage from '@appweaver/skill';
import { findReplacedPackages } from '../upgrade/replaced-packages';
import { findOutdatedTsconfigs } from '../upgrade/tsconfig-options';

/** The outcome of a check: `fail` exits `weaver doctor` with 1, `warn` only reports. */
export type CheckStatus = 'pass' | 'warn' | 'fail';

/** The result of a check of `weaver doctor`. */
export type CheckResult = {
  name: string;
  status: CheckStatus;
  message: string;
  /** What to run or change to fix it */
  hint?: string;
};

/** The lowest Node version of the framework, the `engines` of its packages. */
const MIN_NODE_VERSION = [24, 7];

/**
 * Checks the runtime: Node 24.7 or later, or Bun.
 *
 * @param {string} nodeVersion - The version of Node (`process.versions.node`).
 * @param {string} [bunVersion] - The version of Bun when running on it.
 * @return {CheckResult} The result.
 */
export function checkRuntime(
  nodeVersion: string,
  bunVersion?: string
): CheckResult {
  const name = 'runtime';
  if (bunVersion) {
    return { name, status: 'pass', message: `Bun ${bunVersion}` };
  }
  const [major, minor] = nodeVersion.split('.').map(Number);
  const [minMajor, minMinor] = MIN_NODE_VERSION;
  const supported =
    major > minMajor || (major === minMajor && minor >= minMinor);
  return supported
    ? { name, status: 'pass', message: `Node ${nodeVersion}` }
    : {
        name,
        status: 'fail',
        message: `Node ${nodeVersion} is older than ${MIN_NODE_VERSION.join('.')}`,
        hint: `Install Node ${MIN_NODE_VERSION.join('.')} or later`
      };
}

/**
 * Checks that the `@appweaver/*` packages of the project are installed, all at the same version, and that no package the
 * framework replaced is left.
 *
 * @param {string} projectDir - The root directory of the project.
 * @return {CheckResult} The result.
 */
export function checkPackages(projectDir: string): CheckResult {
  const name = 'packages';
  const manifest = readJson(path.join(projectDir, 'package.json'));
  if (!manifest) {
    return {
      name,
      status: 'fail',
      message: 'No package.json in the current directory',
      hint: 'Run weaver from the root of the project'
    };
  }

  const dependencies = {
    ...manifest.dependencies,
    ...manifest.devDependencies
  };
  const declared = Object.keys(dependencies).filter((pkg) =>
    pkg.startsWith('@appweaver/')
  );
  const missing: string[] = [];
  const versions = new Map<string, string[]>();
  for (const pkg of declared) {
    const version = installedVersion(projectDir, pkg);
    if (!version) {
      missing.push(pkg);
      continue;
    }
    versions.set(version, [...(versions.get(version) ?? []), pkg]);
  }

  if (missing.length > 0) {
    return {
      name,
      status: 'fail',
      message: `Not installed: ${missing.join(', ')}`,
      hint: 'Run npm install (bun install on Bun)'
    };
  }
  if (versions.size > 1) {
    const list = [...versions]
      .map(([version, pkgs]) => `${version} (${pkgs.join(', ')})`)
      .join('; ');
    return {
      name,
      status: 'warn',
      message: `The @appweaver packages differ in version: ${list}`,
      hint: 'Run weaver upgrade to bring them to one version'
    };
  }
  const replaced = findReplacedPackages(dependencies);
  if (declared.length > 0 && replaced.length > 0) {
    return {
      name,
      status: 'warn',
      message: `Replaced packages: ${replaced.map((pkg) => `${pkg.name} by ${pkg.replacement}`).join(', ')}`,
      hint: `Install ${replaced.map((pkg) => pkg.replacement).join(', ')}, change the imports, then uninstall the replaced packages`
    };
  }
  const [version] = versions.keys();
  return {
    name,
    status: 'pass',
    message:
      declared.length > 0
        ? `${declared.length} @appweaver packages at ${version}`
        : 'No @appweaver packages declared'
  };
}

/**
 * Checks that the `tsconfig*.json` files are written for the TypeScript of the project.
 *
 * @param {string} projectDir - The root directory of the project.
 * @return {Promise<CheckResult>} The result, failed on an option TypeScript refuses to compile with.
 */
export async function checkTsconfig(projectDir: string): Promise<CheckResult> {
  const name = 'tsconfig';
  const outdated = await findOutdatedTsconfigs(projectDir);
  if (outdated.length === 0) {
    return {
      name,
      status: 'pass',
      message: 'The TypeScript config is current'
    };
  }
  const problems = outdated.map(({ file, baseUrl, types }) =>
    [
      file,
      [baseUrl && 'the deprecated baseUrl', types && 'no types']
        .filter(Boolean)
        .join(' and ')
    ].join(' has ')
  );
  return {
    name,
    status: outdated.some(({ baseUrl }) => baseUrl) ? 'fail' : 'warn',
    message: `Written for a TypeScript older than 6: ${problems.join(', ')}`,
    hint: 'Run weaver upgrade to update it'
  };
}

/**
 * Checks that a project with a `.env.example` has its `.env`.
 *
 * @param {string} projectDir - The root directory of the project.
 * @return {CheckResult} The result.
 */
export function checkEnvFile(projectDir: string): CheckResult {
  const name = 'env';
  const hasExample = fs.existsSync(path.join(projectDir, '.env.example'));
  if (!hasExample || fs.existsSync(path.join(projectDir, '.env'))) {
    return {
      name,
      status: 'pass',
      message: hasExample ? '.env present' : 'No .env.example'
    };
  }
  return {
    name,
    status: 'warn',
    message: 'The project has a .env.example but no .env',
    hint: 'Copy .env.example to .env and fill in its secrets'
  };
}

/**
 * Checks the files `weaver generate` writes from the models: present, and newer than every model file.
 *
 * @param {Object} paths - The model pattern, the generated types path and the Prisma schema path, relative to the
 * project.
 * @param {string} projectDir - The root directory of the project.
 * @return {Promise<CheckResult>} The result.
 */
export async function checkGeneratedFiles(
  paths: { modelPattern: string; typesPath: string; schemaPath: string },
  projectDir: string
): Promise<CheckResult> {
  const name = 'generated';
  const hint = 'Run weaver generate';
  const generated = [paths.typesPath, paths.schemaPath];
  const missing = generated.filter(
    (file) => !fs.existsSync(path.resolve(projectDir, file))
  );
  if (missing.length > 0) {
    return {
      name,
      status: 'fail',
      message: `Missing: ${missing.join(', ')}`,
      hint
    };
  }

  const models = await glob(paths.modelPattern, {
    cwd: projectDir,
    absolute: true
  });
  const newestModel = Math.max(0, ...models.map(modifiedAt));
  const stale = generated.filter(
    (file) => modifiedAt(path.resolve(projectDir, file)) < newestModel
  );
  return stale.length > 0
    ? {
        name,
        status: 'warn',
        message: `Older than a model file: ${stale.join(', ')}`,
        hint
      }
    : {
        name,
        status: 'pass',
        message: `Types and Prisma schema newer than the ${models.length} model files`
      };
}

/**
 * Checks that every skill file (`SKILL.md`, `GUIDELINES.md`, `references/`) of the agent directories matches the
 * project's `@appweaver/skill`.
 *
 * @param {string} projectDir - The root directory of the project.
 * @param {Object} [skill] - The installed `@appweaver/skill`, `undefined` when the project lacks it.
 * @return {CheckResult} The result.
 */
export function checkSkill(
  projectDir: string,
  skill?: Pick<
    typeof SkillPackage,
    'AGENT_DIRS' | 'SKILL_NAME' | 'outdatedSkillFiles'
  >
): CheckResult {
  const name = 'skill';
  if (!skill) {
    // The list of the agent directories is the package's: any directory holding the skill is one
    const agentDirs = globSync('*/skills/appweaver', {
      cwd: projectDir,
      dot: true,
      posix: true
    }).map((dir) => dir.split('/')[0]);
    return agentDirs.length === 0
      ? { name, status: 'pass', message: 'No agent skill directory' }
      : {
          name,
          status: 'warn',
          message: `Skill files in ${agentDirs.sort().join(', ')} without the @appweaver/skill package`,
          hint: 'Run npm install --save-dev @appweaver/skill, then weaver skill sync'
        };
  }

  const agentDirs = skill.AGENT_DIRS.filter((dir) =>
    fs.existsSync(path.join(projectDir, dir, 'skills', skill.SKILL_NAME))
  );
  if (agentDirs.length === 0) {
    return { name, status: 'pass', message: 'No agent skill directory' };
  }
  const outdated = agentDirs.flatMap((dir) => {
    const files = skill.outdatedSkillFiles(projectDir, dir);
    return files.length > 0 ? [`${dir} (${summarize(files)})`] : [];
  });
  return outdated.length > 0
    ? {
        name,
        status: 'warn',
        message: `Skill files differing from @appweaver/skill: ${outdated.join('; ')}`,
        hint: 'Run weaver skill sync'
      }
    : {
        name,
        status: 'pass',
        message: `Skill files up to date in ${agentDirs.join(', ')}`
      };
}

/**
 * Formats the results as the lines `weaver doctor` prints.
 *
 * @param {CheckResult[]} results - The results.
 * @return {string[]} The lines.
 */
export function formatCheckResults(results: CheckResult[]): string[] {
  const marks: Record<CheckStatus, string> = {
    pass: 'ok  ',
    warn: 'warn',
    fail: 'FAIL'
  };
  const width = Math.max(0, ...results.map((result) => result.name.length));
  return results.flatMap((result) => [
    `${marks[result.status]}  ${result.name.padEnd(width)}  ${result.message}`,
    ...(result.hint && result.status !== 'pass'
      ? [`      ${' '.repeat(width)}  -> ${result.hint}`]
      : [])
  ]);
}

/** The version of a package installed for a project, looked up in the `node_modules` of its directory and its
 * parents like Node resolves it, so a hoisted or workspace install is found. */
function installedVersion(projectDir: string, pkg: string): string | undefined {
  let dir = path.resolve(projectDir);
  for (;;) {
    const version = readJson(
      path.join(dir, 'node_modules', pkg, 'package.json')
    )?.version as string | undefined;
    const parent = path.dirname(dir);
    if (version || parent === dir) {
      return version;
    }
    dir = parent;
  }
}

function readJson(file: string): Record<string, any> | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The first files of a list, and how many more. */
function summarize(files: string[], shown: number = 3): string {
  const more = files.length - shown;
  return [...files.slice(0, shown), ...(more > 0 ? [`${more} more`] : [])].join(
    ', '
  );
}

function modifiedAt(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}
