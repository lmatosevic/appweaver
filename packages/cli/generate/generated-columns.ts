import fsp from 'node:fs/promises';
import path from 'node:path';
import { ResourceModel } from '@appweaver/common';
import { runProcessOutput } from '../utils';

/** The expressions of the generated columns as the database renders them, by table and column, escaped as in a Prisma
 * string. */
export type GeneratedDefaults = Record<string, Record<string, string>>;

/**
 * Reads the expressions of the generated columns from a Prisma schema: the `Unsupported` fields with a
 * `@default(dbgenerated(...))`, by the table of their model.
 *
 * @param {string} schema - The content of a Prisma schema, i.e. of `prisma db pull --print`.
 * @return {GeneratedDefaults} The expressions.
 */
export function parseGeneratedDefaults(schema: string): GeneratedDefaults {
  const defaults: GeneratedDefaults = {};
  for (const [, name, body] of schema.matchAll(
    /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm
  )) {
    const table = /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? name;
    for (const [, column, expression] of body.matchAll(
      /^\s*(\w+)\s+Unsupported\("[^"]*"\)\??\s.*@default\(dbgenerated\("((?:[^"\\]|\\.)*)"\)\)/gm
    )) {
      (defaults[table] ??= {})[column] = expression;
    }
  }
  return defaults;
}

/**
 * Reads the expressions of the generated columns of the models from the database (`prisma db pull --print`), falling
 * back on the Prisma schema of the project when the database cannot be read, i.e. in CI. A column neither has is not
 * declared yet: the SQL migration adds it, and the next `weaver generate` declares it.
 *
 * @param {Record<string, ResourceModel>} models - The models.
 * @param {string} schemaPath - The path of the Prisma schema of the project.
 * @return {Promise<GeneratedDefaults>} The expressions.
 */
export async function readGeneratedDefaults(
  models: Record<string, ResourceModel>,
  schemaPath: string
): Promise<GeneratedDefaults> {
  if (
    !Object.values(models).some(
      (model) => Object.keys(model.config.generatedColumns ?? {}).length > 0
    )
  ) {
    return {};
  }
  const pulled = await runProcessOutput('prisma', [
    'db',
    'pull',
    '--print'
  ]).catch(() => undefined);
  if (pulled?.code === 0) {
    return parseGeneratedDefaults(pulled.stdout);
  }
  const current = await fsp
    .readFile(path.resolve(schemaPath), 'utf8')
    .catch(() => '');
  return parseGeneratedDefaults(current);
}
