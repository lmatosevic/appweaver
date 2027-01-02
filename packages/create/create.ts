#!/usr/bin/env node

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Command, InvalidOptionArgumentError } from 'commander';
import { syncSkill } from '@appweaver/skill';
import {
  createModulePackage,
  createProject,
  ModuleContract,
  moduleContracts,
  databaseTypes,
  defaultModules,
  defaultReleasePlatform,
  ModuleName,
  moduleNames,
  moduleNextSteps,
  parseDatabaseType,
  parseModuleNames,
  parseReleasePlatform,
  parseRuntime,
  releaseGuidelines,
  releasePlatforms,
  resolveModules,
  Runtime,
  runtimes,
  ScaffoldError
} from './scaffold';
import { detectRuntime } from './utils/runtime-util';

const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, './package.json'), 'utf8')
);

const agentTypes = [
  'claude',
  'codex',
  'junie',
  'cursor',
  'copilot',
  'opencode',
  'kiro',
  'pi',
  'none'
];

/** A project name once sanitized: a package name without a scope, also the name of its directory. */
const PROJECT_NAME = /^[a-z0-9][a-z0-9-._~]*$/;

// `create-appweaver module <package>` creates a module package instead of a project
if (process.argv[2] === 'module') {
  createModuleProgram().parse(process.argv.toSpliced(2, 1));
} else {
  createProjectProgram().parse();
}

/** The program creating a module package. */
function createModuleProgram(): Command {
  return new Command()
    .name('create-appweaver module')
    .description(
      'Create an Appweaver module package, run as npm create @appweaver module <package>.'
    )
    .helpOption('-h, --help', 'Output usage information.')
    .argument('<package>', 'npm name of the package, i.e. @acme/appweaver-gcs.')
    .argument(
      '[description]',
      'Description of the package.',
      'Appweaver module'
    )
    .option(
      '-o, --output-dir <dir>',
      'Directory of the package. (default: name of the package without its scope)'
    )
    .option(
      '--contract <contract>',
      `Contract the driver of the module implements (${moduleContracts.join(', ')}), none for a feature module.`,
      parseContract,
      'none'
    )
    .option(
      '-f, --force',
      'Create the package in a directory that is not empty, overwriting its files.'
    )
    .action((packageName: string, description: string, _, command) => {
      const dir = path.resolve(
        command.getOptionValue('outputDir') ??
          packageName.replace(/^@[^/]+\//, '')
      );
      if (!command.getOptionValue('force') && !isEmptyDirectory(dir)) {
        command.error(
          `error: Directory ${dir} is not empty, use --force to create the package in it anyway.`
        );
      }
      return createPackage(dir, packageName, description, command);
    });
}

/** Creates the module package, reporting an invalid name as an error of the command. */
async function createPackage(
  dir: string,
  packageName: string,
  description: string,
  command: Command
): Promise<void> {
  try {
    const files = await createModulePackage({
      dir,
      packageName,
      description,
      contract: command.getOptionValue('contract')
    });
    console.log(
      `Created module package in ${path.relative(process.cwd(), dir) || '.'}:`
    );
    files.forEach((file) => console.log(`  ${file}`));
    console.log('\nNext: npm install, npm test, then npm publish');
  } catch (e) {
    if (e instanceof ScaffoldError) {
      command.error(`error: ${e.message}`);
    }
    throw e;
  }
}

function parseContract(value: string): ModuleContract {
  if (!moduleContracts.includes(value as ModuleContract)) {
    throw new InvalidOptionArgumentError(
      `Must be one of: ${moduleContracts.join(', ')}.`
    );
  }
  return value as ModuleContract;
}

/** The program creating a project. */
function createProjectProgram(): Command {
  const program = new Command();

  program
    .name('create-appweaver')
    .description(
      'Create a new Appweaver project, run as npm create @appweaver <name>.'
    )
    .version(pkg.version, '-v, --version', 'Output the current version.')
    .helpOption('-h, --help', 'Output usage information.')
    .usage('<name> [description] [options]')
    .argument('<name>', 'Name of the new project.')
    .argument(
      '[description]',
      'Description of the new project.',
      'Appweaver project'
    )
    .option(
      '--add <modules...>',
      `Modules to add to the default ones (${defaultModules.join(', ')}), separated by spaces or commas (${moduleNames.join(', ')}).`
    )
    .option('--all', 'Add every module.')
    .option(
      '--exclude <modules...>',
      `Modules to leave out of the default ones or of --all, separated by spaces or commas (--exclude ${defaultModules.join(' ')} for the core application alone).`
    )
    .option(
      '-o, --output-dir <dir>',
      'Directory of the new project, ./ for the working directory. (default: name of the project)'
    )
    .option(
      '--database <type>',
      `Type of SQL database of the data module (${databaseTypes.join(', ')}).`,
      parseDatabaseType,
      'sqlite'
    )
    .option(
      '--host <host>',
      'Hostname or IP address the server of the web module binds to.',
      parseHostname,
      '0.0.0.0'
    )
    .option(
      '--port <port>',
      'Port number the server of the web module listens on.',
      parsePortNumber,
      5000
    )
    .option(
      '--runtime <name>',
      `Runtime of the application (${runtimes.join(', ')}). (default: bun when the command is run with Bun, node otherwise)`,
      parseRuntime
    )
    .option(
      '--release-platform <name>',
      `Platform whose pipeline releases the project with the release module (${releasePlatforms.join(', ')}), none for a pipeline of your own.`,
      parseReleasePlatform,
      defaultReleasePlatform
    )
    .option(
      '--yaml',
      'Write the config file as YAML, appweaver.yml instead of appweaver.json.'
    )
    .option(
      '--agent <agent>',
      `AI agent to configure the guidelines and skill files for (${agentTypes.join(', ')}).`,
      parseAgentType,
      'claude'
    )
    .option('--no-install', 'Skip the installation of the dependencies.')
    .option(
      '-f, --force',
      'Create the project in a directory that is not empty, overwriting its files and deleting its config file of the other format (appweaver.json or appweaver.yml).'
    );

  program.action((name: string, description: string, _, command: Command) => {
    // Validated before anything is created, reported as an invalid option
    let selectedModules: ModuleName[];
    try {
      selectedModules = selectModules(command);
    } catch (e) {
      if (e instanceof ScaffoldError) {
        command.error(`error: ${e.message}`);
      }
      throw e;
    }

    const packageName = sanitizeProjectName(name);
    if (!PROJECT_NAME.test(packageName)) {
      command.error(
        `error: Invalid project name: ${name}, use letters, digits, spaces, '-', '_' and '.', starting with a letter or a digit.`
      );
    }
    const destDir = path.resolve(
      command.getOptionValue('outputDir') ?? packageName
    );
    if (!command.getOptionValue('force') && !isEmptyDirectory(destDir)) {
      command.error(
        `error: Directory ${destDir} is not empty, use --force to create the project in it anyway.`
      );
    }

    return createApp(
      { name, packageName, description, destDir },
      command,
      selectedModules
    );
  });

  return program;
}

/** Creates the project with the selected modules, its agent files, and installs its dependencies. */
async function createApp(
  project: {
    name: string;
    packageName: string;
    description: string;
    destDir: string;
  },
  command: Command,
  selectedModules: ModuleName[]
): Promise<void> {
  const { name, packageName: sanitizedName, description, destDir } = project;
  const runtime = selectRuntime(command);
  const packageManager = runtime === 'bun' ? 'bun' : 'npm';

  // Check if bun runtime is installed on this machine
  if (runtime === 'bun') {
    const status = await runProcess('bun', ['--version'], { quiet: true });
    if (status !== 0) {
      console.error('Bun runtime is not installed on this machine.');
      process.exit(1);
    }
  }

  const projectDir = path.relative(process.cwd(), destDir) || '.';

  // Initialize new project directory
  try {
    await fsp.access(destDir, fs.constants.F_OK);
    console.log(`Using existing directory: ${projectDir}\n`);
  } catch (e) {
    await fsp.mkdir(destDir, { recursive: true });
    console.log(`Created new directory: ${projectDir}\n`);
  }

  console.log(
    `Generating application files${
      selectedModules.length > 0
        ? ` with modules: ${selectedModules.join(', ')}`
        : ''
    }...`
  );

  const displayName = name.charAt(0).toUpperCase() + name.slice(1);
  const { warnings } = await createProject({
    dir: destDir,
    name,
    packageName: sanitizedName,
    description,
    host: command.getOptionValue('host'),
    port: command.getOptionValue('port'),
    runtime,
    database: command.getOptionValue('database'),
    yaml: command.getOptionValue('yaml'),
    releasePlatform: command.getOptionValue('releasePlatform'),
    modules: selectedModules
  });
  for (const warning of warnings) {
    console.log(`  ${warning}`);
  }

  // Add instructions for AI Agents and skill files
  const agent = command.getOptionValue('agent');
  if (agent !== 'none') {
    let agentsDir: string;
    if (['claude', 'junie', 'kiro', 'pi', 'opencode'].includes(agent)) {
      agentsDir = `.${agent}`;
    } else if (agent === 'copilot') {
      agentsDir = '.github';
    } else {
      agentsDir = '.agents';
    }

    const guidelinesFileName = agent === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';

    // Copy the skill of @appweaver/skill, which the project depends on, so
    // `weaver skill sync` keeps it in sync without touching the project's own
    // root guidelines file. The framework guidelines (GUIDELINES.md) are
    // inside the skills directory.
    const [projectSkillPath] = syncSkill(destDir, [agentsDir]);
    await addDevDependency(destDir, '@appweaver/skill', pkg.version);

    // Create a thin root guidelines file that references the framework
    // guidelines from the skills directory. This file is never overwritten
    // by `weaver upgrade`, so it can be freely extended in the project.
    const guidelinesPath = path
      .join(projectSkillPath, 'GUIDELINES.md')
      .replace(/\\/g, '/');
    const guidelinesFilePath = path.join(destDir, guidelinesFileName);
    const guidelinesReference =
      agent === 'claude'
        ? `@${guidelinesPath}`
        : `[Appweaver framework guidelines](${guidelinesPath})`;
    const guidelinesContent =
      `# ${displayName}\n\n` +
      `${description}\n\n` +
      `This is an [Appweaver](https://github.com/lmatosevic/appweaver) ` +
      `project. Follow the framework conventions, architecture,\nand ` +
      `usage documented in the guidelines:\n\n${guidelinesReference}\n\n` +
      `<!-- Add your own project-specific instructions below this line. -->\n` +
      // What `weaver module add release` adds to the file of an existing project
      (selectedModules.includes('release')
        ? releaseGuidelines(command.getOptionValue('releasePlatform'))
        : '');
    await fsp.writeFile(guidelinesFilePath, guidelinesContent, {
      encoding: 'utf8'
    });
  }

  console.log(`Done\n`);

  // Printed with the last line, the one the project is done with
  const created = (generated: boolean) => {
    const steps = [
      ...(generated
        ? []
        : [`Run "${packageManager} install" in the ${projectDir} directory.`]),
      ...moduleNextSteps(
        selectedModules,
        {
          name: sanitizedName,
          port: command.getOptionValue('port'),
          runtime,
          database: command.getOptionValue('database'),
          releasePlatform: command.getOptionValue('releasePlatform')
        },
        { migrationName: 'init', generated }
      )
    ];
    return [
      `${name} created successfully!`,
      ...(steps.length > 0
        ? ['\nNext steps:', ...steps.map((step) => `  - ${step}`)]
        : [])
    ].join('\n');
  };

  if (!command.getOptionValue('install')) {
    console.log(created(false));
    return;
  }

  console.log(`Installing dependencies...`);

  const installed = await runProcess(
    packageManager,
    ['install', '--no-audit', '--no-fund', '--loglevel=error'],
    { destDir }
  );
  if (installed !== 0) {
    console.error(
      `Installing the dependencies failed, run "${packageManager} install" in the ${projectDir} directory to retry.`
    );
    process.exit(installed || 1);
  }

  console.log(`Done\n`);

  console.log(`Configuring application...`);

  // Without the data module, there are no types to generate, only the schema of the config file
  const configured = selectedModules.includes('data')
    ? await runProcess(packageManager, ['run', 'generate'], { destDir })
    : await runProcess(
        runtime === 'bun' ? 'bun' : 'npx',
        ['weaver', 'config', 'schema'],
        { destDir }
      );
  if (configured !== 0) {
    console.error(
      `Configuring the application failed, run "${packageManager} run generate" in the ${projectDir} directory to retry.`
    );
    process.exit(configured || 1);
  }

  console.log(`Done\n`);

  console.log(created(true));
}

/** Selects the runtime of `--runtime`, or else the one the command is run with, which is then reported. */
function selectRuntime(command: Command): Runtime {
  const selected: Runtime | undefined = command.getOptionValue('runtime');
  if (selected) {
    return selected;
  }

  const detected = detectRuntime();
  if (detected === 'bun') {
    console.log(
      'Creating a Bun project, as the command is run with Bun. Use --runtime node for a Node project.\n'
    );
  }
  return detected;
}

/**
 * Selects the default modules with the `--add` ones, or every module with `--all`, and the modules they require, leaving
 * out the `--exclude` ones.
 *
 * @throws {ScaffoldError} When a module is unknown, both added and excluded, or required by a selected module.
 */
function selectModules(command: Command): ModuleName[] {
  const excluded = parseModuleNames(command.getOptionValue('exclude') ?? []);
  const added = parseModuleNames(command.getOptionValue('add') ?? []);

  const conflicts = added.filter((name) => excluded.includes(name));
  if (conflicts.length > 0) {
    throw new ScaffoldError(
      `Module ${conflicts.join(', ')} cannot be both added and excluded.`
    );
  }

  const selected = command.getOptionValue('all')
    ? [...moduleNames]
    : [...defaultModules, ...added];
  const { modules: resolved, required } = resolveModules(selected, excluded);
  for (const [requirement, by] of required) {
    console.log(`Adding module ${requirement}, required by ${by}.`);
  }

  for (const [option, module] of [
    ['database', 'data'],
    ['port', 'web'],
    ['host', 'web'],
    ['release-platform', 'release']
  ] as [string, ModuleName][]) {
    if (
      command.getOptionValueSource(camelCase(option)) === 'cli' &&
      !resolved.includes(module)
    ) {
      console.log(
        `Ignoring --${option}, the ${module} module it configures is left out.`
      );
    }
  }
  return resolved;
}

/** The name Commander keeps the value of a kebab-case option under. */
function camelCase(option: string): string {
  return option.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());
}

/** Turns a project name into its package name, i.e. `my-cool-app` of `MyCoolApp` or `My cool app`. */
function sanitizeProjectName(name: string): string {
  return name
    .trim()
    .replace(/\s+/g, '-')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

/** Whether a directory is missing or holds nothing but its git repository, so files can be created in it. */
function isEmptyDirectory(dir: string): boolean {
  if (!fs.existsSync(dir)) {
    return true;
  }
  return (
    fs.statSync(dir).isDirectory() &&
    fs.readdirSync(dir).every((entry) => entry === '.git')
  );
}

function runProcess(
  cmd: string,
  args: string[] = [],
  params: { destDir?: string; quiet?: boolean } = {}
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const { destDir, quiet } = params;
    const command = args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd;
    const child = spawn(command, {
      stdio: quiet ? 'ignore' : 'inherit',
      shell: true,
      cwd: destDir
    });

    child.on('error', reject);

    child.on('close', (code) => {
      resolve(code);
    });
  });
}

function parsePortNumber(value: string): number {
  const int = parseInt(value, 10);
  if (isNaN(int) || int < 0 || int > 65535) {
    throw new InvalidOptionArgumentError(
      'Must be an integer between 0 and 65535.'
    );
  }

  return int;
}

function parseHostname(value: string): string {
  try {
    new URL(`http://${value}`);
  } catch {
    throw new InvalidOptionArgumentError(
      'Must be a valid hostname or IP address.'
    );
  }

  return value;
}

function parseAgentType(value: string): string {
  const lowerAgentType = value.toLowerCase();
  if (!agentTypes.includes(lowerAgentType)) {
    throw new InvalidOptionArgumentError(
      `Must be one of following: ${agentTypes.join(', ')}.`
    );
  }

  return lowerAgentType;
}

/** Adds a dev dependency to the `package.json` of the project, keeping the dependencies sorted. */
async function addDevDependency(
  projectDir: string,
  name: string,
  version: string
): Promise<void> {
  const file = path.join(projectDir, 'package.json');
  const projectPkg = JSON.parse(await fsp.readFile(file, 'utf8'));
  const devDependencies: Record<string, string> = {
    ...projectPkg.devDependencies,
    [name]: version
  };
  projectPkg.devDependencies = Object.fromEntries(
    Object.entries(devDependencies).sort(([a], [b]) => a.localeCompare(b))
  );
  await fsp.writeFile(file, `${JSON.stringify(projectPkg, null, 2)}\n`, 'utf8');
}
