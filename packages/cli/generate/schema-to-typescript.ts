import { isArray, isPlainObject } from '@appweaver/common';

type JsonSchema = Record<string, any>;

const DATE_FORMATS = ['date-time', 'date'];
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Writes the declaration of a TypeScript type from a JSON Schema, i.e. `export type Post = { title: string; ... };`.
 * A `$ref` is written as the name of the type it references, a `date-time` or `date` string as `Date`, a schema of no
 * type (a JSON field) as `any`. Formatted by Prettier afterwards.
 *
 * @param {string} name - The name of the type.
 * @param {JsonSchema} schema - The JSON Schema of the type.
 * @return {string} The declaration of the type.
 */
export function schemaToTypeScript(name: string, schema: JsonSchema): string {
  return `export type ${name} = ${emitType(schema)};`;
}

function emitType(schema: JsonSchema): string {
  if (typeof schema.$ref === 'string') {
    return schema.$ref.replace(/^#\/\$defs\//, '');
  }
  if (isArray(schema.anyOf) || isArray(schema.oneOf)) {
    return emitUnion(schema.anyOf ?? schema.oneOf);
  }
  if (isArray(schema.allOf)) {
    return schema.allOf.map((member) => emitMember(member)).join(' & ');
  }
  if (isArray(schema.enum)) {
    return schema.enum.length
      ? schema.enum.map(emitLiteral).join(' | ')
      : 'never';
  }
  if ('const' in schema) {
    return emitLiteral(schema.const);
  }
  if (isArray(schema.type)) {
    return schema.type
      .map((type: string) => emitType({ ...schema, type }))
      .join(' | ');
  }

  switch (schema.type) {
    case 'string':
      return DATE_FORMATS.includes(schema.format) ? 'Date' : 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array':
      return `Array<${emitType(schema.items ?? {})}>`;
    case 'object':
      return emitObject(schema);
    default:
      return 'any';
  }
}

function emitUnion(members: JsonSchema[]): string {
  return members.map((member) => emitMember(member)).join(' | ');
}

/** A member of a union or an intersection, in parentheses when it is a union itself. */
function emitMember(schema: JsonSchema): string {
  const type = emitType(schema);
  const union =
    isArray(schema.anyOf) ||
    isArray(schema.oneOf) ||
    isArray(schema.allOf) ||
    (isArray(schema.enum) && schema.enum.length > 1) ||
    isArray(schema.type);
  return union ? `(${type})` : type;
}

function emitObject(schema: JsonSchema): string {
  const properties: Record<string, JsonSchema> = schema.properties ?? {};
  const names = Object.keys(properties);
  if (!names.length) {
    const values =
      Object.values(schema.patternProperties ?? {})[0] ??
      (isPlainObject(schema.additionalProperties)
        ? schema.additionalProperties
        : undefined);
    return values ? `Record<string, ${emitType(values)}>` : '{}';
  }

  const required = new Set<string>(schema.required ?? []);
  const lines = names.map((name) => {
    const key = IDENTIFIER.test(name) ? name : `'${name}'`;
    const optional = required.has(name) ? '' : '?';
    return `  ${key}${optional}: ${emitType(properties[name])};`;
  });
  return `{\n${lines.join('\n')}\n}`;
}

function emitLiteral(value: unknown): string {
  return typeof value === 'string'
    ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
    : JSON.stringify(value);
}
