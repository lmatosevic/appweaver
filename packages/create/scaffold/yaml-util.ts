import { Document, parseDocument, ParseOptions, SchemaOptions } from 'yaml';

/**
 * Parses a YAML file into a document keeping its comments and layout. The `yaml` library prints every token it reads
 * while `LOG_STREAM` is set, which is the stream of the framework logs in a project, so it is parsed without it.
 *
 * @param {string} content - The content of the file.
 * @param {ParseOptions & SchemaOptions} [options] - The options of the parser, i.e. `{ merge: true }`.
 * @return {Document} The document, its `errors` holding what could not be parsed.
 */
export function parseYamlDocument(
  content: string,
  options?: ParseOptions & SchemaOptions
): Document {
  const stream = process.env.LOG_STREAM;
  delete process.env.LOG_STREAM;
  try {
    return parseDocument(content, options);
  } finally {
    if (stream !== undefined) {
      process.env.LOG_STREAM = stream;
    }
  }
}
