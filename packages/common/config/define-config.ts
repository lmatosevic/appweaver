import { Static, TObject, TProperties, TSchema, Type } from 'typebox';
import { Value } from 'typebox/value';
import { CONFIG_NAME } from '../constants';
import { ConfigurationError, ErrorCode } from '../errors';
import {
  camelToSnakeCase,
  ConfigUnit,
  convertValue,
  isArray,
  isPlainObject,
  parseArray,
  parseUnit,
  SchemaNode,
  snakeToCamelCase
} from '../utils';
import { takeWritten } from './config-file';
import { parseEnvArray } from './env-array';
import { ConfigEntry, flattenConfig } from './config-loader';

/** The values of a config section, typed by its properties. */
export type ConfigValues<P extends TProperties> = Static<TObject<P>>;

export type DefineConfigOptions<V> = {
  /** Derives values after the section is parsed, i.e. a default depending on another value. */
  transform?: (values: V) => V;
};

/** A section registered with `defineConfig`. */
export type ConfigSectionDefinition = {
  /** The dotted section path, i.e. `storage.gcs`. */
  section: string;
  /** The prefix of the flattened keys, i.e. `STORAGE_GCS_`. */
  prefix: string;
  /** The schema of the section, keyed by the short names of its keys. */
  schema: TObject;
  /** The values of the section. */
  values: Readonly<Record<string, unknown>>;
};

/**
 * The raw values of the config files and the environment, read once when the config module is loaded, and the defaults
 * of the modules, set when they are discovered.
 */
type RawConfig = {
  json: ConfigEntry['config'];
  env: ConfigEntry['config'];
  defaults: ConfigEntry['config'];
};

const rawConfig: RawConfig = { json: {}, env: {}, defaults: {} };

/** Counts the changes of the module defaults, so a section parsed before one is parsed again. */
let defaultsVersion = 0;

/**
 * The registered sections, keyed by their path and keys (`healthCheck:ENABLED,AUTH`), since two packages may define
 * the same path with their own keys. A section defined again with the same keys replaces its definition.
 */
export const configSections = new Map<string, ConfigSectionDefinition>();

/** The section owning each flattened key. A section path may be defined by several packages, each with its own keys. */
const keyOwners = new Map<string, ConfigSectionDefinition>();

/**
 * Values replacing the config of any section, keyed by the flattened name (`SERVER_PORT`). Meant for tests, which set
 * and delete keys between their cases.
 */
export const configOverrides: Record<string, unknown> = {};

/**
 * Sets the raw values the sections are parsed from, flattened and prefixed with `_appweaver_` by the config loader.
 *
 * @internal
 */
export function setRawConfig(json: RawConfig['json'], env: RawConfig['env']) {
  rawConfig.json = json;
  rawConfig.env = env;
}

/**
 * Sets the defaults the enabled modules give to config keys of any section (the `configDefaults` of their
 * manifests), replacing the ones set before. They take the place of the defaults of the schemas, under the config files
 * and the environment. The sections already parsed are parsed again on their next read.
 *
 * @param {Record<string, unknown>} defaults - The defaults, shaped like the `config` of `appweaver.json`, i.e.
 * `{ tenancy: { enabled: true } }`.
 */
export function setConfigDefaults(defaults: Record<string, unknown>): void {
  const flattened = flattenConfig(defaults);
  if (JSON.stringify(flattened) !== JSON.stringify(rawConfig.defaults)) {
    rawConfig.defaults = flattened;
    defaultsVersion++;
  }
}

/**
 * Reads the raw value of a flattened key, from the environment over the config files over the defaults of the modules,
 * without parsing it. Returns `undefined` for a missing or empty value.
 *
 * @param {string} key - The flattened key, i.e. `SERVER_PORT`.
 * @return {unknown} The raw value: a string from the environment, or the value of a config file.
 */
export function readRawConfig(key: string): unknown {
  return takeWritten(undefined, findRawConfig(key));
}

/** The raw value of a flattened key, a number of a YAML file with the text it was written as. */
function findRawConfig(key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(configOverrides, key)) {
    return configOverrides[key];
  }
  const rawKey = `_${CONFIG_NAME}_${key}`;
  for (const value of [
    rawConfig.env[rawKey],
    rawConfig.json[rawKey],
    rawConfig.defaults[rawKey]
  ]) {
    if (!isEmpty(value)) {
      return value;
    }
  }
  return undefined;
}

/** Where the value of a config key comes from. */
export type ConfigSource = 'override' | 'env' | 'json' | 'module' | 'default';

/**
 * Tells where the value of a flattened key comes from: a test override, the environment, the config files, the
 * `configDefaults` of a module, or the default of its schema.
 *
 * @param {string} key - The flattened key, i.e. `SERVER_PORT`.
 * @return {ConfigSource} The source of the value.
 */
export function configSource(key: string): ConfigSource {
  if (Object.prototype.hasOwnProperty.call(configOverrides, key)) {
    return 'override';
  }
  const rawKey = `_${CONFIG_NAME}_${key}`;
  const owner = keyOwners.get(key);
  const property = owner?.schema.properties[key.slice(owner.prefix.length)];
  // The entries of a record are flattened into keys of their own
  const entries = (source: ConfigEntry['config']) =>
    property !== undefined &&
    isRecord(property) &&
    Object.keys(source).some((name) => name.startsWith(`${rawKey}_`));
  if (!isEmpty(rawConfig.env[rawKey]) || entries(rawConfig.env)) {
    return 'env';
  }
  if (!isEmpty(rawConfig.json[rawKey]) || entries(rawConfig.json)) {
    return 'json';
  }
  if (!isEmpty(rawConfig.defaults[rawKey]) || entries(rawConfig.defaults)) {
    return 'module';
  }
  return 'default';
}

/**
 * Defines a section of the application config, read from the `appweaver.json` (or `appweaver.yml`) files and the environment variables
 * with the same sources, precedence and flattening as the rest of the config. The section `storage.gcs` with the key
 * `BUCKET` reads `config.storage.gcs.bucket` of the config files and the `STORAGE_GCS_BUCKET` environment variable.
 *
 * The section is parsed on the first access of a value, with the defaults of its schema, then kept. A missing or
 * invalid value throws a `ConfigurationError` naming its environment variable and its JSON path.
 *
 * @example
 * export const gcsConfig = defineConfig('storage.gcs', {
 *   BUCKET: Type.String(),
 *   SIGNED_URL_TTL: Type.Integer({ default: 900_000 })
 * });
 *
 * gcsConfig.BUCKET; // string
 *
 * @param {string} section - The dotted path of the section, i.e. `server` or `storage.gcs`.
 * @param {TProperties} properties - The TypeBox schemas of its keys, named in upper snake case without the prefix.
 * @param {DefineConfigOptions} [options={}] - The options of the section.
 * @return {Object} The values of the section, read-only.
 * @throws {ConfigurationError} If a key of the section belongs to another section.
 */
export function defineConfig<P extends TProperties>(
  section: string,
  properties: P,
  options: DefineConfigOptions<ConfigValues<P>> = {}
): Readonly<ConfigValues<P>> {
  const prefix = sectionPrefix(section);
  const schema: TObject = Type.Object(properties);

  for (const key of Object.keys(properties)) {
    const owner = keyOwners.get(prefix + key)?.section;
    if (owner !== undefined && owner !== section) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Config key ${prefix + key} of section "${section}" is already defined by section "${owner}"`
      );
    }
  }

  let values: ConfigValues<P> | undefined;
  let version = defaultsVersion;
  const parsed = () => {
    // The defaults of the modules are set once they are discovered, after a section may have been read
    if (values === undefined || version !== defaultsVersion) {
      version = defaultsVersion;
      values = parseSection(section, prefix, schema, options.transform);
    }
    return values;
  };

  const result = {} as ConfigValues<P>;
  for (const key of Object.keys(properties)) {
    Object.defineProperty(result, key, {
      enumerable: true,
      get: () =>
        Object.prototype.hasOwnProperty.call(configOverrides, prefix + key)
          ? overrideValue(section, prefix + key, properties[key] as SchemaNode)
          : (parsed() as Record<string, unknown>)[key]
    });
  }

  Object.freeze(result);
  const definition: ConfigSectionDefinition = {
    section,
    prefix,
    schema,
    values: result as Readonly<Record<string, unknown>>
  };
  configSections.set(
    `${section}:${Object.keys(properties).join(',')}`,
    definition
  );
  for (const key of Object.keys(properties)) {
    keyOwners.set(prefix + key, definition);
  }

  return result;
}

/**
 * Reads the value of a flattened key: the parsed value of the section declaring it, otherwise its raw value.
 *
 * @param {string} key - The flattened key, i.e. `SERVER_PORT`.
 * @return {unknown} The value of the key, or `undefined` when it is not set.
 */
export function readConfig(key: string): unknown {
  const definition = keyOwners.get(key);
  if (definition) {
    return definition.values[key.slice(definition.prefix.length)];
  }
  return readRawConfig(key);
}

/**
 * Reads the value of a flattened key as `readConfig` does, a key no section declares as the text it holds: a number
 * of a YAML file is the text it was written as (`+385911234567`, `007`).
 *
 * @param {string} key - The flattened key, i.e. `SUPPORT_PHONE`.
 * @return {unknown} The value of the key, or `undefined` when it is not set.
 */
export function readConfigText(key: string): unknown {
  return keyOwners.has(key)
    ? readConfig(key)
    : takeWritten(TEXT, findRawConfig(key));
}

/** A key read as text, or as a list of texts. */
const TEXT = { type: 'string', items: { type: 'string' } } as SchemaNode;

/**
 * Returns the prefix of the flattened keys of a section path, i.e. `STORAGE_GCS_` for `storage.gcs`.
 *
 * @param {string} section - The dotted section path.
 * @return {string} The prefix, in upper snake case with a trailing underscore.
 */
export function sectionPrefix(section: string): string {
  return (
    section
      .split('.')
      .map((part) => camelToSnakeCase(part).toUpperCase())
      .join('_') + '_'
  );
}

/** Reads, converts and validates the values of a section. */
function parseSection<V>(
  section: string,
  prefix: string,
  schema: TObject,
  transform?: (values: V) => V
): V {
  const input: Record<string, unknown> = {};
  for (const [key, property] of Object.entries(schema.properties)) {
    const value = readSectionValue(prefix + key, property);
    if (value !== undefined) {
      input[key] = takeWritten(property, value);
    }
  }

  // The defaults are applied first, so only the invalid values are named,
  // each with its first error
  const values = Value.Clean(
    schema,
    convertValue(schema, Value.Default(schema, structuredClone(input)))
  ) as V;
  const errors: string[] = [];
  const named = new Set<string>();
  const valid = Value.Check(schema, values);
  // The durations and sizes, checked by their pattern, read as milliseconds and bytes, one under its minimum named
  // so, the integer under the minimum of its schema too
  for (const [key, property] of Object.entries(
    schema.properties as Record<string, SchemaNode>
  )) {
    const record = values as Record<string, unknown>;
    record[key] = convertUnits(property, record[key], (minimum) => {
      named.add(key);
      errors.push(
        `${prefix + key} (config.${section}.${snakeToCamelCase(key.toLowerCase())}): must be ${minimum} ${property.unit === 'size' ? 'bytes' : 'ms'} or more`
      );
    });
  }
  if (!valid || errors.length) {
    for (const error of valid ? [] : Value.Errors(schema, values)) {
      const key =
        error.instancePath.split('/')[1] ??
        String(
          (error.params as { requiredProperties?: string[] })
            .requiredProperties?.[0] ?? ''
        );
      if (named.has(key)) {
        continue;
      }
      named.add(key);
      const unit = (schema.properties[key] as SchemaNode | undefined)?.unit;
      const message =
        unit === 'duration'
          ? `must be a duration, milliseconds or a string with a unit like '30s', '15m' or '7d'`
          : unit === 'size'
            ? `must be a size, bytes or a string with a unit like '64KB' or '5MB'`
            : error.message;
      errors.push(
        `${prefix + key} (config.${section}.${snakeToCamelCase(key.toLowerCase())}): ${message}`
      );
    }
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid config of section "${section}": ${errors.join(', ')}`,
      { errors }
    );
  }

  return transform ? transform(values) : values;
}

/**
 * The value of an override, a duration or a size converted like a parsed one, failing for one that is not or is under
 * the minimum of its key.
 */
function overrideValue(
  section: string,
  key: string,
  property: SchemaNode
): unknown {
  const value = configOverrides[key];
  const fail = (message: string): never => {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid config of section "${section}": ${key}: ${message}`,
      { errors: [`${key}: ${message}`] }
    );
  };
  const converted = convertUnits(property, value, (minimum) =>
    fail(
      `must be ${minimum} ${property.unit === 'size' ? 'bytes' : 'ms'} or more`
    )
  );
  if (
    property.unit &&
    converted !== undefined &&
    typeof converted !== 'number'
  ) {
    fail(`must be a ${property.unit}, not ${JSON.stringify(value)}`);
  }
  return converted;
}

/**
 * Converts the values of the `Duration` and `Size` keys of a schema into milliseconds and bytes, in its objects,
 * records and arrays too, reporting a value under the minimum of its key. A value that is not a duration or a size is
 * kept, for the schema check to name.
 */
function convertUnits(
  schema: SchemaNode,
  value: unknown,
  belowMinimum?: (minimum: number) => void
): unknown {
  if (value === undefined || value === null) {
    return value;
  }
  if (schema.unit) {
    // An empty value, i.e. of an override, is no value, as in the environment
    if (value === '') {
      return undefined;
    }
    const converted = parseUnit(schema.unit as ConfigUnit, value);
    if (converted === undefined) {
      return value;
    }
    if (schema.unitMinimum !== undefined && converted < schema.unitMinimum) {
      belowMinimum?.(schema.unitMinimum);
    }
    return converted;
  }
  if (isArray(value) && schema.items) {
    return value.map((item) => convertUnits(schema.items, item, belowMinimum));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (schema.properties) {
    return Object.fromEntries(
      entries.map(([key, item]) => [
        key,
        schema.properties[key]
          ? convertUnits(schema.properties[key], item, belowMinimum)
          : item
      ])
    );
  }
  const entry = Object.values(schema.patternProperties ?? {})[0] as
    | SchemaNode
    | undefined;
  return entry
    ? Object.fromEntries(
        entries.map(([key, item]) => [
          key,
          convertUnits(entry, item, belowMinimum)
        ])
      )
    : value;
}

/**
 * Reads the value of a key from the environment over the config files over the defaults of the modules, converting an
 * environment string.
 */
function readSectionValue(key: string, property: SchemaNode): unknown {
  const rawKey = `_${CONFIG_NAME}_${key}`;
  if (isRecord(property)) {
    return readRecordValue(rawKey, property);
  }
  const mapFrom = property.mapFrom as string | undefined;
  const envValue =
    rawConfig.env[rawKey] ??
    (mapFrom ? rawConfig.env[`_${CONFIG_NAME}_${mapFrom}`] : undefined);

  if (typeof envValue === 'string' && envValue !== '') {
    if (property.type === 'array') {
      return parseEnvArray(key, envValue, property.default);
    }
    if (property.type === 'boolean') {
      return ['true', 'on', 'yes', '1'].includes(envValue.toLowerCase().trim());
    }
    return envValue;
  }

  for (const value of [rawConfig.json[rawKey], rawConfig.defaults[rawKey]]) {
    if (!isEmpty(value)) {
      return value;
    }
  }
  return undefined;
}

/**
 * Reads the entries of a record key, each from its own flattened key (`LOG_LEVELS_DATABASE` for the `database` entry
 * of `log.levels`), and the environment string listing them as `name:value` pairs (`LOG_LEVELS=database:trace`). An
 * entry of the environment overrides the same entry of the config files, which overrides the one of a module default. The entries of a record of objects are read
 * property by property (`AI_ENDPOINTS_OPENROUTER_API_KEY` for the `apiKey` of the `openrouter` entry), a property
 * that is a record itself entry by entry (`MESSAGING_CHANNELS_INBOX_OPTIONS_TLS_REJECT_UNAUTHORIZED` for the
 * `tlsRejectUnauthorized` of the `options` of the `inbox` entry).
 */
function readRecordValue(
  rawKey: string,
  property: TSchema
): Record<string, unknown> | undefined {
  const record: Record<string, unknown> = {};
  const fields = recordFields(property);
  const readEntries = (source: ConfigEntry['config']) => {
    for (const [name, value] of Object.entries(source)) {
      if (!name.startsWith(`${rawKey}_`) || isEmpty(value)) {
        continue;
      }
      const entry = splitRecordEntry(property, name.slice(rawKey.length + 1));
      if (!entry) {
        continue;
      }
      if (entry.field === undefined) {
        record[entry.entry] = value;
        continue;
      }
      const key = name.slice(`_${CONFIG_NAME}_`.length);
      const current = (record[entry.entry] ?? {}) as Record<string, unknown>;
      const field = fields![entry.field];
      record[entry.entry] = {
        ...current,
        [entry.field]:
          entry.key === undefined
            ? readEnvString(key, value, field)
            : {
                ...(current[entry.field] as object),
                [entry.key]: readEnvString(key, value, recordValue(field)!)
              }
      };
    }
  };

  readEntries(rawConfig.defaults);
  readEntries(rawConfig.json);
  const envValue = rawConfig.env[rawKey];
  if (typeof envValue === 'string' && !fields) {
    for (const pair of parseArray(envValue)) {
      const separator = pair.indexOf(':');
      if (separator > 0) {
        record[recordEntryName(pair.slice(0, separator).trim())] = pair
          .slice(separator + 1)
          .trim();
      }
    }
  }
  readEntries(rawConfig.env);

  return Object.keys(record).length > 0 ? record : undefined;
}

/**
 * Splits the flattened name of a record entry, without the key of the record, into the camelCase name of the entry
 * and, for a record of objects, the property of the entry it holds: `OPENROUTER_API_KEY` of `ai.endpoints` is the
 * `apiKey` of the `openrouter` entry, the longest property ending the name being taken. A property that is a record
 * itself holds the name after it as the `key` of its entry: `INBOX_OPTIONS_TLS_REJECT_UNAUTHORIZED` of
 * `messaging.channels` is the `tlsRejectUnauthorized` of the `options` of the `inbox` entry, the first such property
 * in the name being taken, before a property ending it.
 *
 * @param {TSchema} property - The schema of the record key.
 * @param {string} name - The flattened name of the entry, i.e. `DATABASE` or `OPENROUTER_API_KEY`.
 * @return {Object | undefined} The entry, its property and the key of a property that is a record, or `undefined`
 * for a name of a record of objects holding none of its properties.
 */
export function splitRecordEntry(
  property: TSchema,
  name: string
): { entry: string; field?: string; key?: string } | undefined {
  const fields = recordFields(property);
  if (!fields) {
    return { entry: recordEntryName(name) };
  }
  const flattened = Object.keys(fields).map((field) => ({
    field,
    suffix: `_${camelToSnakeCase(field).toUpperCase()}`
  }));
  const [nested] = flattened
    .filter(({ field }) => isRecord(fields[field]))
    .map(({ field, suffix }) => ({
      field,
      suffix,
      at: name.indexOf(`${suffix}_`)
    }))
    .filter(({ at }) => at > 0)
    .sort((a, b) => a.at - b.at);
  if (nested) {
    return {
      entry: recordEntryName(name.slice(0, nested.at)),
      field: nested.field,
      key: recordEntryName(name.slice(nested.at + nested.suffix.length + 1))
    };
  }
  const matches = flattened
    .filter(
      ({ suffix }) => name.endsWith(suffix) && name.length > suffix.length
    )
    .sort((a, b) => b.suffix.length - a.suffix.length);
  if (!matches.length) {
    return undefined;
  }
  const { field, suffix } = matches[0];
  return { entry: recordEntryName(name.slice(0, -suffix.length)), field };
}

/**
 * The camelCase name of a record entry, flattened in upper snake case (`RATE_LIMIT` → `rateLimit`, `GPT4O` → `gpt4o`)
 * or given in camelCase by a `name:value` pair (`rateLimit`).
 */
function recordEntryName(name: string): string {
  // A flattened name has no case left to split, and a digit before a capital (`GPT4O`) is no word boundary
  const snake = name === name.toUpperCase() ? name : camelToSnakeCase(name);
  return snakeToCamelCase(snake.toLowerCase());
}

/** The properties of the objects of a record of objects, `undefined` for a record of other values. */
function recordFields(
  property: SchemaNode
): Record<string, TSchema> | undefined {
  const value = recordValue(property);
  return value?.type === 'object' && value.properties
    ? (value.properties as Record<string, TSchema>)
    : undefined;
}

/**
 * Converts an environment string of an array or a boolean property, and `true` or `false` of a property of any type,
 * the other values being converted on parsing.
 */
function readEnvString(
  key: string,
  value: unknown,
  property: SchemaNode
): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  if (property.type === 'array') {
    return parseEnvArray(key, value);
  }
  if (property.type === 'boolean') {
    return ['true', 'on', 'yes', '1'].includes(value.toLowerCase().trim());
  }
  // A value of any type, i.e. an option only a driver knows: a variable has no other way to give a boolean
  if (property.type === undefined && /^(true|false)$/.test(value.trim())) {
    return value.trim() === 'true';
  }
  return value;
}

/** The schema of the values of a record, `undefined` for another key. */
function recordValue(property: SchemaNode): SchemaNode | undefined {
  return Object.values(property.patternProperties ?? {})[0] as
    | SchemaNode
    | undefined;
}

/** Tells whether a key is a TypeBox record, whose entries are flattened into keys of their own. */
function isRecord(property: SchemaNode): boolean {
  return property.type === 'object' && property.patternProperties !== undefined;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}
