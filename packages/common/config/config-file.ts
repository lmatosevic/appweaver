import * as fs from 'node:fs';
import * as path from 'node:path';
import { isPlainObject } from '../utils';
import { ConfigurationError, ErrorCode } from '../errors';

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
 * not exist.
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

/** Parses a YAML file, the `<<` merge keys included. A file holding only comments is an empty object. */
function parseYaml(content: string): unknown {
  // Loaded only by the applications with a YAML config
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { parse } = require('yaml') as typeof import('yaml');

  // The library prints every token it reads while LOG_STREAM is set, which is the stream of the logger here
  const stream = process.env.LOG_STREAM;
  delete process.env.LOG_STREAM;
  try {
    return parse(content, { merge: true }) ?? {};
  } finally {
    if (stream !== undefined) {
      process.env.LOG_STREAM = stream;
    }
  }
}
