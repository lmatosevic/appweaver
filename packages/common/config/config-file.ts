import * as fs from 'node:fs';
import * as path from 'node:path';
import { isArray, isPlainObject, SchemaNode } from '../utils';
import { ConfigurationError, ErrorCode } from '../errors';

/**
 * A number of a YAML config file whose value does not show how it was written (`007`, `+385911234567`, `1.0`), with
 * the text it was written as. A string key takes the text, any other key the number.
 */
export class WrittenNumber extends Number {
  constructor(
    value: number,
    readonly text: string
  ) {
    super(value);
  }
}

/**
 * Takes the numbers of a YAML file that were written unlike their value (`007`, `+385911234567`, `1.0`) the way their
 * key reads them: a string key as the written text, any other key, and a value without a schema, as the number. The
 * items of an array and the values of an object or a record are taken by their own schemas.
 */
export function takeWritten(
  schema: SchemaNode | undefined,
  value: unknown
): unknown {
  if (value instanceof WrittenNumber) {
    return schema && takesText(schema) ? value.text : value.valueOf();
  }
  if (isArray(value)) {
    const items = schema?.items as SchemaNode | undefined;
    return value.map((item) => takeWritten(items, item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  // The schema of the values of a record
  const entry = Object.values(schema?.patternProperties ?? {})[0] as
    | SchemaNode
    | undefined;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      takeWritten(
        (schema?.properties?.[key] as SchemaNode | undefined) ?? entry,
        item
      )
    ])
  );
}

/** Whether a key holds text and no number: a string, or a union with one and without a number, not a duration or a size. */
function takesText(schema: SchemaNode): boolean {
  if (schema.unit) {
    return false;
  }
  const types = (schema.anyOf as SchemaNode[] | undefined) ?? [schema];
  return (
    types.some(({ type }) => type === 'string') &&
    !types.some(({ type }) => type === 'number' || type === 'integer')
  );
}

/** The extensions of the config files, the YAML ones being the same format. */
const extensions = ['json', 'yml', 'yaml'];

/**
 * Finds the config file of a name in the working directory, in any of its formats. One in two formats is rejected
 * instead of picking either, since the edits of the other one would be ignored without a notice.
 *
 * @param {string} name - The file name without its extension, i.e. `appweaver` or `appweaver.prod`.
 * @return {string} The path of the file, or of the JSON one when none exists.
 * @throws {ConfigurationError} When the file exists in more than one format.
 */
export function findConfigFile(name: string): string {
  const files = extensions
    .map((extension) => `./${name}.${extension}`)
    .filter((file) => fs.existsSync(path.resolve(file)));
  if (files.length > 1) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Only one of the config files ${files.join(', ')} may exist, delete the others`
    );
  }

  return files[0] ?? `./${name}.json`;
}

/**
 * Reads and parses a config file, as YAML by its `.yml` or `.yaml` extension, otherwise as JSON.
 *
 * @param {string} filePath - The path of the file.
 * @return {Record<string, any> | null} The parsed content, empty for an empty YAML file, or `null` when the file does
 * not exist. A number of a YAML file written unlike its value is a `WrittenNumber`.
 * @throws {ConfigurationError} When the content cannot be parsed, or is not an object.
 */
export function readConfigFile(filePath: string): Record<string, any> | null {
  const absoluteFilePath = path.resolve(filePath);
  if (!fs.existsSync(absoluteFilePath)) {
    return null;
  }

  const content = fs.readFileSync(absoluteFilePath, 'utf8');
  let data: unknown;
  try {
    data = /\.ya?ml$/i.test(filePath)
      ? parseYaml(content)
      : JSON.parse(content);
  } catch (e) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Unable to parse the config file ${filePath}: ${(e as Error).message}`,
      undefined,
      { cause: e }
    );
  }
  if (!isPlainObject(data)) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The config file ${filePath} must hold an object with the "config" and "environments" keys`
    );
  }

  return data as Record<string, any>;
}

/**
 * Parses a YAML file, the `<<` merge keys included. A file holding only comments is an empty object. A number keeps
 * the text it was written as when its value reads differently, for the string key it may be the value of.
 */
function parseYaml(content: string): unknown {
  // Loaded only by the applications with a YAML config
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { parseDocument, visit } = require('yaml') as typeof import('yaml');

  // The library prints every token it reads while LOG_STREAM is set, which is the stream of the logger here
  const stream = process.env.LOG_STREAM;
  delete process.env.LOG_STREAM;
  try {
    const doc = parseDocument(content, { merge: true });
    if (doc.errors.length > 0) {
      throw doc.errors[0];
    }
    for (const warning of doc.warnings) {
      process.emitWarning(warning);
    }

    visit(doc, {
      Scalar(key, node) {
        const { value, source } = node;
        if (
          key !== 'key' &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          typeof source === 'string' &&
          source !== String(value)
        ) {
          node.value = new WrittenNumber(value, source);
        }
      }
    });
    return doc.toJS() ?? {};
  } finally {
    if (stream !== undefined) {
      process.env.LOG_STREAM = stream;
    }
  }
}
