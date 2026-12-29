import { Document, isAlias, isMap, isScalar, Scalar, YAMLMap } from 'yaml';
import type { ConfigEntry } from './modules';
import type { ProjectFiles } from './project-files';
import { ScaffoldError } from './types';
import { parseYamlDocument } from './yaml-util';

/** The config file of a project created without `--yaml`. */
export const defaultConfigFile = 'appweaver.json';

/** The config file of a project created with `--yaml`. */
export const yamlConfigFile = 'appweaver.yml';

/** The names the config file of a project may have, in the formats the framework reads. */
export const configFiles = [
  defaultConfigFile,
  yamlConfigFile,
  'appweaver.yaml'
];

/** Whether a file is YAML, by its extension. */
export function isYamlFile(file: string): boolean {
  return /\.ya?ml$/i.test(file);
}

/**
 * Finds the config file of a project.
 *
 * @param {ProjectFiles} files - The project files.
 * @return {string | undefined} The name of the file, or `undefined` when the project has none.
 * @throws {ScaffoldError} When the project has more than one, which the framework refuses to start with.
 */
export function findConfigFile(files: ProjectFiles): string | undefined {
  const found = configFiles.filter((file) => files.exists(file));
  if (found.length > 1) {
    throw new ScaffoldError(
      `Only one of the config files ${found.join(', ')} may exist, delete the others.`
    );
  }
  return found[0];
}

/**
 * Reads and parses the config file of a project.
 *
 * @param {ProjectFiles} files - The project files.
 * @param {string} file - The name of the file, i.e. `appweaver.yml`.
 * @return {Record<string, any>} The content of the file.
 * @throws {ScaffoldError} When the file cannot be parsed.
 */
export function readConfig(
  files: ProjectFiles,
  file: string
): Record<string, any> {
  try {
    return isYamlFile(file)
      ? parseYamlConfig(files.read(file) ?? '').toJS()
      : files.readJson(file)!;
  } catch (e) {
    throw new ScaffoldError(`Unable to parse ${file}: ${(e as Error).message}`);
  }
}

/**
 * Converts the JSON config file of the base template to YAML. The `$schema` becomes the comment the YAML language
 * server of the editors reads it from.
 *
 * @param {string} json - The content of the JSON file.
 * @return {string} The content of the YAML file.
 */
export function toYamlConfig(json: string): string {
  const { $schema, ...config } = JSON.parse(json);
  const doc = new Document(config);
  doc.commentBefore = ` yaml-language-server: $schema=${$schema}`;
  for (const { key } of (doc.contents as YAMLMap<Scalar>).items.slice(1)) {
    key.spaceBefore = true;
  }
  return doc.toString({ lineWidth: 0 });
}

/**
 * Sets the values of a YAML config file for a module's new state, and deletes the ones of its previous state that
 * were not changed in the project. The rest of the file keeps its comments.
 *
 * @param {string} content - The content of the file.
 * @param {ConfigEntry[]} set - The values of the new state.
 * @param {ConfigEntry[]} unset - The values of the previous state.
 * @return {string} The content with the values, the same one when they are set already.
 */
export function updateYamlValues(
  content: string,
  set: ConfigEntry[],
  unset: ConfigEntry[]
): string {
  const doc = parseYamlConfig(content);
  let changed = false;

  for (const [key, value] of set) {
    const path = key.split('.');
    if (doc.getIn(path) !== value) {
      createSections(doc, path);
      doc.setIn(path, value);
      changed = true;
    }
  }
  const setKeys = set.map(([key]) => key);
  for (const [key, value] of unset) {
    const path = key.split('.');
    if (!setKeys.includes(key) && doc.getIn(path) === value) {
      deleteValue(doc, path);
      changed = true;
    }
  }

  return changed ? doc.toString({ lineWidth: 0 }) : content;
}

/** Parses a YAML config file, an empty one as an empty object. */
function parseYamlConfig(content: string): Document {
  // Read like the framework does, with the `<<` merge keys
  const doc: Document = parseYamlDocument(content, { merge: true });
  if (doc.errors.length > 0) {
    throw doc.errors[0];
  }
  if (
    !doc.contents ||
    (isScalar(doc.contents) && doc.contents.value === null)
  ) {
    doc.contents = new YAMLMap(doc.schema);
  }
  if (!isMap(doc.contents)) {
    throw new Error('it must hold an object');
  }
  return doc;
}

/**
 * Turns every section leading to a value into a map it can be set in: an empty one (`database:`), and an alias of
 * another section (`*base`), which takes a copy of its values, so the other section is not changed too.
 */
function createSections(doc: Document, path: string[]): void {
  for (let depth = 1; depth < path.length; depth++) {
    const section = path.slice(0, depth);
    const node = doc.getIn(section, true);
    if (isAlias(node)) {
      doc.setIn(section, doc.createNode(node.toJS(doc)));
    } else if (!isMap(node)) {
      doc.setIn(section, new YAMLMap(doc.schema));
    }
  }
}

/** Deletes a value, and the sections it leaves empty below the top level. */
function deleteValue(doc: Document, path: string[]): void {
  doc.deleteIn(path);
  for (let depth = path.length - 1; depth > 1; depth--) {
    const section = path.slice(0, depth);
    if ((doc.getIn(section) as YAMLMap).items.length > 0) {
      return;
    }
    doc.deleteIn(section);
  }
}
