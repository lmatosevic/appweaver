import { InvalidOptionArgumentError } from 'commander';

export const moduleNames = [
  'data',
  'web',
  'redis',
  'queue',
  'scheduler',
  'mailer',
  'sms',
  's3',
  'payments',
  'blockchain',
  'messaging',
  'templates',
  'locales',
  'timeseries',
  'telemetry',
  'realtime',
  'ai',
  'mcp',
  'docker',
  'kubernetes',
  'release'
] as const;

/** An optional module of a project, listed in the order the modules are applied. */
export type ModuleName = (typeof moduleNames)[number];

export const databaseTypes = [
  'sqlite',
  'postgresql',
  'mysql',
  'sqlserver'
] as const;

export type DatabaseType = (typeof databaseTypes)[number];

/**
 * Parses the `--database` option of `create-appweaver` and `weaver module add`, a Commander argument parser.
 *
 * @param {string} value - The option value, in any case.
 * @return {DatabaseType} The database.
 * @throws {InvalidOptionArgumentError} When the value is not a database.
 */
export function parseDatabaseType(value: string): DatabaseType {
  const database = value.toLowerCase() as DatabaseType;
  if (!databaseTypes.includes(database)) {
    throw new InvalidOptionArgumentError(
      `Must be one of following: ${databaseTypes.join(', ')}.`
    );
  }
  return database;
}

export const runtimes = ['node', 'bun'] as const;

export type Runtime = (typeof runtimes)[number];

/**
 * Parses the `--runtime` option of `create-appweaver`, a Commander argument parser.
 *
 * @param {string} value - The option value, in any case.
 * @return {Runtime} The runtime.
 * @throws {InvalidOptionArgumentError} When the value is not a runtime.
 */
export function parseRuntime(value: string): Runtime {
  const runtime = value.toLowerCase() as Runtime;
  if (!runtimes.includes(runtime)) {
    throw new InvalidOptionArgumentError(
      `Must be one of following: ${runtimes.join(', ')}.`
    );
  }
  return runtime;
}

export const releasePlatforms = ['github', 'gitlab', 'none'] as const;

/** The platform whose pipeline releases a project, `none` for a pipeline of its own. */
export type ReleasePlatform = (typeof releasePlatforms)[number];

/**
 * Parses the `--release-platform` option of `create-appweaver` and `weaver module add`, a Commander argument parser.
 *
 * @param {string} value - The option value, in any case.
 * @return {ReleasePlatform} The platform.
 * @throws {InvalidOptionArgumentError} When the value is not a platform.
 */
export function parseReleasePlatform(value: string): ReleasePlatform {
  const platform = value.toLowerCase() as ReleasePlatform;
  if (!releasePlatforms.includes(platform)) {
    throw new InvalidOptionArgumentError(
      `Must be one of following: ${releasePlatforms.join(', ')}.`
    );
  }
  return platform;
}

/** The properties of a project the module files are generated with. */
export type ProjectContext = {
  /** The package name of the project, naming its containers. */
  name: string;
  /** The port the server of the web module listens on. */
  port: number;
  runtime: Runtime;
  /** The database of the data module. */
  database: DatabaseType;
  /** The host the server of the web module binds to. Default: `'0.0.0.0'`. */
  host?: string;
  /** The config file of the project, i.e. `appweaver.yml`. Default: `'appweaver.json'`. */
  configFile?: string;
  /** The platform of the release module. Default: `'github'`. */
  releasePlatform?: ReleasePlatform;
};

/** Thrown for a module selection or a project that cannot be scaffolded. */
export class ScaffoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScaffoldError';
  }
}
