import { TSchema } from 'typebox';
import {
  ConfigSectionDefinition,
  ConfigSource,
  configSource,
  isSecretName,
  SchemaNode
} from '@appweaver/common';

/** A key of the config, with its value and where the value comes from. */
export type ConfigRow = {
  key: string;
  value: unknown;
  source: ConfigSource;
};

/**
 * Reads every key of the config sections, hiding the secret values.
 *
 * @param {Iterable<ConfigSectionDefinition>} sections - The registered config sections.
 * @return {{ rows: ConfigRow[]; errors: string[] }} The keys sorted by name, and the error of every section that fails
 * to parse.
 */
export function readConfigReport(sections: Iterable<ConfigSectionDefinition>): {
  rows: ConfigRow[];
  errors: string[];
} {
  const rows: ConfigRow[] = [];
  const errors: string[] = [];

  for (const { prefix, schema, values } of sections) {
    for (const [shortKey, property] of Object.entries(schema.properties)) {
      const key = prefix + shortKey;
      let value: unknown;
      try {
        value = values[shortKey];
      } catch (error) {
        const message = (error as Error).message;
        if (!errors.includes(message)) {
          errors.push(message);
        }
        continue;
      }
      const secret =
        (property as { secret?: boolean }).secret === true || isSecretName(key);
      rows.push({
        key,
        value:
          secret && value !== undefined
            ? '********'
            : redactRecordSecrets(redactUrlPassword(value), property),
        source: configSource(key)
      });
    }
  }

  return { rows: rows.sort((a, b) => a.key.localeCompare(b.key)), errors };
}

/**
 * Hides the secret properties of the entries of a record of objects, i.e. the `apiKey` of an AI endpoint: the ones
 * with the `secret: true` option or a secret name, also inside a record of an entry (the `options` of a channel).
 *
 * @param {unknown} value - The value of a key.
 * @param {TSchema} property - The schema of the key.
 * @return {unknown} The value, the secrets of its entries hidden.
 */
export function redactRecordSecrets(
  value: unknown,
  property: SchemaNode
): unknown {
  const fields = Object.values(property.patternProperties ?? {})[0] as
    | SchemaNode
    | undefined;
  if (!fields?.properties || !value || typeof value !== 'object') {
    return value;
  }
  const secret = (name: string) =>
    (fields.properties[name] as { secret?: boolean } | undefined)?.secret ===
      true || isSecretName(name);
  return Object.fromEntries(
    Object.entries(value).map(([entry, object]) => [
      entry,
      object && typeof object === 'object'
        ? Object.fromEntries(
            Object.entries(object).map(([name, field]) => [
              name,
              secret(name) && field !== undefined
                ? '********'
                : redactOptions(field)
            ])
          )
        : object
    ])
  );
}

/** Hides the secrets of a record inside an entry, i.e. the `options` of a messaging channel, by their names. */
function redactOptions(field: unknown): unknown {
  if (!field || typeof field !== 'object' || Array.isArray(field)) {
    return redactUrlPassword(field);
  }
  return Object.fromEntries(
    Object.entries(field).map(([name, option]) => [
      name,
      isSecretName(name) && option !== undefined
        ? '********'
        : redactOptions(option)
    ])
  );
}

/** The headers carrying credentials whose names {@link isSecretName} does not tell. */
const CREDENTIAL_HEADERS = ['authorization', 'proxy-authorization', 'cookie'];

/**
 * Hides the password of a connection URL, i.e. `postgresql://user:********@host/db`, its parameters with a secret name,
 * i.e. `sqlserver://host;password=********` or `https://host/v1?api_key=********`, and the value of a `Name: value`
 * header carrying credentials, i.e. `Authorization: ********`, in a string or in each string of an array.
 *
 * @param {unknown} value - The value of a key.
 * @return {unknown} The value, its credentials hidden.
 */
export function redactUrlPassword(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactUrlPassword);
  }
  if (typeof value !== 'string') {
    return value;
  }
  const header = /^([\w-]+)\s*:\s*(?!\/\/)\S/.exec(value);
  if (
    header &&
    (CREDENTIAL_HEADERS.includes(header[1].toLowerCase()) ||
      isSecretName(header[1]))
  ) {
    return `${header[1]}: ********`;
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return value;
  }
  // The password of user:password@, ending at the last @ before the host
  return value
    .replace(/^([a-z][a-z0-9+.-]*:\/\/[^:/?#@]*:)[^/?#]*@/i, '$1********@')
    .replace(/([;?&])([^=;?&#]+)=([^;&#]*)/g, (match, separator, name) =>
      isSecretName(name) ? `${separator}${name}=********` : match
    );
}

/**
 * Formats the rows as an aligned table.
 *
 * @param {ConfigRow[]} rows - The rows.
 * @return {string[]} The lines of the table.
 */
export function formatConfigRows(rows: ConfigRow[]): string[] {
  const width = Math.max(0, ...rows.map((row) => row.key.length));
  return rows.map(
    (row) =>
      `${row.key.padEnd(width)}  ${row.source.padEnd(8)}  ${
        row.value === undefined ? '' : JSON.stringify(row.value)
      }`
  );
}
