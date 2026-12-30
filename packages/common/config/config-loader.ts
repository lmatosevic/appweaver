import * as fs from 'node:fs';
import * as path from 'node:path';
import { TObject, Type } from 'typebox';
import {
  camelToSnakeCase,
  isPlainObject,
  resolveEnvironment,
  SchemaNode
} from '../utils';
import {
  findConfigFile,
  readConfigFile,
  takeWritten,
  WrittenNumber
} from './config-file';
import { parseEnvArray } from './env-array';
import { expandEnvVariables, parseEnvFile } from './env-file';
import { CONFIG_NAME } from '../constants';
import { Environment } from '../enums';
import { ConfigurationError, ErrorCode } from '../errors';

export type ConfigEntry = {
  config: Record<string, string | string[]>;
  files: string[];
};

/**
 * Loads configuration values from the environment variables based on the provided schema object.
 * Supports parsing environment variables into scalar or array values as defined in the schema.
 * Automatically handles the loading of `.env` files (default and environment-specific).
 * Also expands the `${VAR_NAME}` references of the `.env` files to other environment variables.
 *
 * @param {TObject} schema The schema object that defines the expected structure and mapping of configuration
 * properties. Each property in the schema should include `type`, `mapFrom`, and optionally `default` definitions.
 * @return {ConfigEntry} An object containing the configuration values mapped according to the schema and list of files
 * from which environment variables are loaded. Values can be strings or arrays based on the schema specifications.
 */
export function loadConfigFromEnv(schema: TObject): ConfigEntry {
  const properties = schema.properties as Record<string, SchemaNode>;
  const config: Record<string, any> = {};
  const files: string[] = [];

  // The values set by the files, never the ones the environment already had
  const fileValues: Record<string, string> = {};
  const environment = new Set(Object.keys(process.env));

  // Load variables from the default .env file.
  const base = readEnvFile('.env');
  if (base) {
    files.push('.env');
    for (const [key, value] of Object.entries(base)) {
      if (!Object.hasOwn(process.env, key)) {
        process.env[key] = value;
      }
      if (!environment.has(key)) {
        fileValues[key] = value;
      }
    }
  }

  // Load and override variables from the environment-specific .env.* file.
  const envFilePath = `.env.${resolveEnvironment(process.env.NODE_ENV)}`;
  const specific = readEnvFile(envFilePath);
  if (specific) {
    files.push(envFilePath);
    Object.assign(process.env, specific);
    Object.assign(fileValues, specific);
  }

  expandFileValues(fileValues);

  const variables = Object.entries({ ...process.env });

  // Create configuration based on the provided schema object properties using
  // environment variables loaded from default and environment-specific files.
  for (let i = 0; i < variables.length; i++) {
    let name = variables[i][0];
    const value = variables[i][1];

    const mapToProp = Object.entries(properties).find(
      ([_, v]) => v.mapFrom === name
    );
    if (mapToProp) {
      name = mapToProp[0];
    }

    const schemaProp = properties[name];
    if (!schemaProp) {
      config[`_${CONFIG_NAME}_${name}`] = value;
      continue;
    }
    if (!value) {
      continue;
    }

    if (schemaProp.type === 'array') {
      config[name] = parseEnvArray(name, value, schemaProp.default);
    } else if (schemaProp.type === 'boolean') {
      config[name] = ['true', 'on', 'yes', '1'].includes(
        value.toLowerCase().trim()
      );
    } else {
      config[name] = value;
    }
  }

  return { config, files };
}

/**
 * Expands the `$VAR_NAME` and `${VAR_NAME}` references of the values of the `.env` files into the environment. A value
 * the environment already had is kept as it is, also where a reference takes it: a `$` of a password is no reference.
 */
function expandFileValues(values: Record<string, string>): void {
  // No environment variable holds a null character, so it stands for the `$` of the values taken as they are
  const lookup = Object.fromEntries(
    Object.entries(process.env).map(([key, value = '']) => [
      key,
      Object.hasOwn(values, key) ? value : value.replaceAll('$', '\0')
    ])
  );
  const expanded = expandEnvVariables(values, lookup);
  for (const [key, value] of Object.entries(expanded)) {
    process.env[key] = value.replaceAll('\0', () => '$');
  }
}

/** Reads the variables of a `.env` file of the working directory, none for a file that cannot be read. */
function readEnvFile(filePath: string): Record<string, string> | null {
  try {
    return parseEnvFile(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Loads configuration from the config files based on the provided schema, each one JSON or YAML
 * (`appweaver.json`, `appweaver.yml` or `appweaver.yaml`). Merges, from the lowest to the highest
 * precedence, the `config` of the global file, the section of its `environments` matching the
 * current environment, and the `config` of the environment-specific file.
 *
 * @param {TObject} schema - The schema used to validate and parse the configuration files.
 * @return {ConfigEntry} An object containing the merged configuration data from the global
 * and environment-specific configuration files. Also, the list of files (and the inline
 * environment sections, as `./appweaver.json#environments.<name>`) from which configuration was loaded.
 * @throws {ConfigurationError} When a file is invalid, or exists in more than one format.
 */
export function loadConfigFromFiles(schema: TObject): ConfigEntry {
  const files: string[] = [];
  const environment = resolveEnvironment(process.env.NODE_ENV);

  // The files of the other environments are only searched, so one in two formats fails in every environment
  for (const name of Object.values(Environment)) {
    findConfigFile(`${CONFIG_NAME}.${name}`);
  }

  // Load config from the global file
  const globalConfigPath = findConfigFile(CONFIG_NAME);
  const globalData = readConfigFile(globalConfigPath);
  const globalConfig = parseConfig(schema, globalData?.config);
  if (globalData) {
    files.push(globalConfigPath);
  }

  // Load config from the global file's sections of the current environment,
  // whose names resolve like NODE_ENV ("development" to "dev", ...)
  let inlineEnvConfig = {};
  for (const [name, section] of Object.entries(
    globalData?.environments ?? {}
  )) {
    if (resolveEnvironment(name) === environment) {
      inlineEnvConfig = { ...inlineEnvConfig, ...parseConfig(schema, section) };
      files.push(`${globalConfigPath}#environments.${name}`);
    }
  }

  // Load config from the environment-specific file
  const envConfigPath = findConfigFile(`${CONFIG_NAME}.${environment}`);
  const envData = readConfigFile(envConfigPath);
  if (envData?.environments !== undefined) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The "environments" sections are allowed only in ${globalConfigPath}, found in ${envConfigPath}`
    );
  }
  const envConfig = parseConfig(schema, envData?.config);
  if (envData) {
    files.push(envConfigPath);
  }

  // Merge all configs to a single object
  const config = { ...globalConfig, ...inlineEnvConfig, ...envConfig };

  return { config, files };
}

/**
 * Loads configuration data from a specified file and validates it against a given schema.
 * Expands the `${VAR_NAME}` and `${VAR_NAME:-default}` references of the string values with
 * the environment variables, so load the `.env` files first.
 *
 * @param {TObject} schema - The schema to validate the configuration data against.
 * @param {string} filePath - The path to the JSON or YAML configuration file.
 * @return {Record<string, string | string[]> | null} A record containing the validated configuration data.
 * Invalid or unspecified properties are omitted from the result. If the file path does not exist,
 * then the `null` value is returned.
 */
export function loadConfigFromFile(
  schema: TObject,
  filePath: string
): Record<string, string | string[]> | null {
  const data = readConfigFile(filePath);

  return data ? parseConfig(schema, data.config) : null;
}

/**
 * Loads and parses the `package.json` file located at the specified file path.
 *
 * @param {string} [filePath='./package.json'] - The relative or absolute path to the `package.json` file.
 * @return {Record<string, any>} The parsed contents of the `package.json` file as a JavaScript object.
 */
export function loadPackageJson(
  filePath: string = './package.json'
): Record<string, any> {
  const pkgPath = path.join(process.cwd(), filePath);
  const pkgContent = fs.readFileSync(pkgPath, 'utf8');
  return JSON.parse(pkgContent);
}

/**
 * Flattens a config object shaped like the `config` of the config files into the raw keys the sections are parsed from
 * (`{ tenancy: { enabled: true } }` into `_appweaver_TENANCY_ENABLED`), expanding their environment variable
 * references.
 *
 * @param {Record<string, unknown>} section - The config object, with camelCase keys.
 * @return {Record<string, string | string[]>} The flattened values.
 */
export function flattenConfig(
  section: Record<string, unknown>
): Record<string, string | string[]> {
  return parseConfig(Type.Object({}), section);
}

/**
 * Flattens a `config` or environment section of a config file into the schema property
 * names, expanding the environment variable references of its values. Unknown properties keep
 * a prefixed name, while the empty values are omitted.
 */
function parseConfig(
  schema: TObject,
  section: unknown
): Record<string, string | string[]> {
  const config: Record<string, any> = {};
  const properties = schema.properties as Record<string, SchemaNode>;

  const variables = recurseConfig(
    (section ?? {}) as Map<string, string | string[]>,
    {}
  );

  for (const [name, rawValue] of Object.entries(variables)) {
    const value = expandValue(rawValue);
    const schemaProp = properties[name];
    if (!schemaProp) {
      config[`_${CONFIG_NAME}_${name}`] = value;
      continue;
    }
    if (value === null || value === undefined || value === '') {
      continue;
    }

    config[name] = takeWritten(schemaProp, value);
  }

  return config;
}

/** Matches an escaped `\${`, or a `${NAME}` reference with an optional `:-default` value. */
const referencePattern = /\\\$\{|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Expands the environment variable references of a config file value, or of each string of an
 * array value. Like in the `.env` files, an unset reference expands to an empty string, while
 * `:-default` also replaces an empty one, and `\${` keeps the reference literal.
 */
function expandValue<T>(value: T): T {
  const expand = (item: unknown) =>
    typeof item === 'string'
      ? item.replace(referencePattern, (_, name?: string, fallback?: string) =>
          name === undefined ? '${' : process.env[name] || (fallback ?? '')
        )
      : item;

  return (Array.isArray(value) ? value.map(expand) : expand(value)) as T;
}

/**
 * Recursively processes a map of configurations and flattens its key structure
 * into a single record with snake_case uppercase keys joined by underscores.
 *
 * @param current A map containing nested configuration data. Keys can map to strings or arrays of strings.
 * @param config A record where the processed key-value pairs will be stored. Keys will be transformed and flattened.
 * @param pathParts An array of strings representing the current path in the nested structure. Optional, defaults to an empty array.
 * @return A record containing the flattened configuration with transformed keys and the associated values.
 */
function recurseConfig(
  current: Map<string, string | string[]>,
  config: Record<string, string | string[]>,
  pathParts: string[] = []
): Record<string, string | string[]> {
  // A number with its written text is a value, not a section
  const section = isPlainObject(current) && !(current instanceof WrittenNumber);
  if (section) {
    for (const [k, v] of Object.entries(current)) {
      recurseConfig(v, config, [
        ...pathParts,
        camelToSnakeCase(k).toUpperCase()
      ]);
    }
  } else {
    const key = pathParts.join('_');
    config[key] = current as unknown as string | string[];
  }

  return config;
}
