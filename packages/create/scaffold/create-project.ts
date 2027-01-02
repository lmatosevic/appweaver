import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  enableModules,
  initializeModules,
  ModuleChangeResult
} from './apply-modules';
import {
  configFiles,
  defaultConfigFile,
  toYamlConfig,
  yamlConfigFile
} from './config-file';
import { frameworkVersion, packageVersion } from './package-versions';
import { ProjectFiles } from './project-files';
import {
  collectTemplateFiles,
  readTemplateFile,
  templatesDir
} from './template-files';
import {
  DatabaseType,
  ModuleName,
  ProjectContext,
  ReleasePlatform,
  Runtime
} from './types';

export type CreateProjectOptions = {
  /** The directory the project is created in. */
  dir: string;
  /** The display name of the project. */
  name: string;
  /** The package name of the project, naming its containers. */
  packageName: string;
  description: string;
  /** The port of the server, when the web module is added. */
  port: number;
  runtime: Runtime;
  /** The database, when the data module is added. */
  database: DatabaseType;
  /** The host of the server, when the web module is added. Default: `'0.0.0.0'`. */
  host?: string;
  /** Write the config file as YAML, `appweaver.yml`, instead of `appweaver.json`. Default: `false`. */
  yaml?: boolean;
  /** The platform whose pipeline releases the project, when the release module is added. Default: `'github'`. */
  releasePlatform?: ReleasePlatform;
  /** The modules to add, including the modules they require. */
  modules: ModuleName[];
};

/**
 * Creates a project from the base template, the application of the core module, adding the modules the way
 * `weaver module add` adds them to an existing project.
 *
 * @param {CreateProjectOptions} options - The properties and modules of the project.
 * @param {ProjectFiles} [files] - The files the project is written with, by default the ones of its directory.
 * @return {Promise<ModuleChangeResult>} The outcome of adding the modules.
 */
export async function createProject(
  options: CreateProjectOptions,
  files: ProjectFiles = new ProjectFiles(options.dir)
): Promise<ModuleChangeResult> {
  const { dir, packageName, runtime } = options;

  const variables: Record<string, string> = {
    NAME: options.name.charAt(0).toUpperCase() + options.name.slice(1),
    LOWER_NAME: packageName,
    DESCRIPTION: options.description,
    // TypeBox defines the config sections and the custom schemas, at the
    // version the framework is built with
    DEPENDENCIES: formatDependencies(['typebox']),
    DEV_DEPENDENCIES: formatDependencies(getDevDependencies(runtime)),
    VERSION: frameworkVersion
  };

  for (const file of collectTemplateFiles(
    path.join(templatesDir, 'base'),
    runtime
  )) {
    files.write(file.path, readTemplateFile(file, variables));
  }

  const configFile = options.yaml ? yamlConfigFile : defaultConfigFile;
  if (options.yaml) {
    files.write(configFile, toYamlConfig(files.read(defaultConfigFile)!));
  }
  // The template file of a YAML project, and the ones of an overwritten project: only one may exist
  for (const file of configFiles.filter((name) => name !== configFile)) {
    files.remove(file);
  }

  // Keep a copy of the ignored .env file in git, for setting up a clone
  files.write('.env.example', files.read('.env')!);

  const context: ProjectContext = {
    name: packageName,
    host: options.host,
    port: options.port,
    runtime,
    database: options.database,
    configFile,
    ...(options.releasePlatform && { releasePlatform: options.releasePlatform })
  };
  initializeModules(files, configFile);
  const result = enableModules(files, context, [], options.modules);

  await files.commit();

  // Create test reports directory
  await fsp.mkdir(path.join(dir, 'reports'), { recursive: true });

  return result;
}

function getDevDependencies(runtime: Runtime): string[] {
  // The lint, format and test tools come with @appweaver/tooling, and Bun runs the tests itself
  return runtime === 'bun' ? ['@types/bun', 'typescript'] : ['typescript'];
}

/** Formats the packages as the sorted entries of a `package.json` dependencies object. */
function formatDependencies(names: string[]): string {
  return [...names]
    .sort()
    .map((name) => `    "${name}": "${packageVersion(name)}"`)
    .join(',\n');
}
