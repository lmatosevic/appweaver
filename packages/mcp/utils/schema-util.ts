import { TSchema } from 'typebox';

/** The depth of the references a published schema inlines, a deeper one left open. */
const MAX_DEPTH = 4;

/** The keywords of the TypeBox and OpenAPI schemas the agents do not need. */
const SKIPPED = new Set(['$defs', '$id', 'example', 'nullable']);

/** The keywords holding a subschema, a list of them, or a map of them. */
const SCHEMA_KEYWORDS = [
  'items',
  'additionalItems',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'propertyNames',
  'additionalProperties'
];
const LIST_KEYWORDS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'];
const MAP_KEYWORDS = [
  'properties',
  'patternProperties',
  'dependentSchemas',
  'definitions',
  '$defs'
];

/** The closed copy of each schema, made once. */
const closedSchemas = new WeakMap<object, TSchema>();

/**
 * Converts a TypeBox schema into the plain JSON Schema an MCP client receives: the references of the models inlined
 * up to a depth (a deeper one, or a cyclic one, left as any value), without the `$defs`, the `$id` and the examples.
 *
 * @param {TSchema} schema - The schema.
 * @return {Record<string, unknown>} The JSON Schema.
 */
export function toJsonSchema(schema: TSchema): Record<string, unknown> {
  return walk(schema, {}, 0) as Record<string, unknown>;
}

function walk(
  node: unknown,
  defs: Record<string, TSchema>,
  depth: number
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => walk(item, defs, depth));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const schema = node as Record<string, any>;
  const scope = schema.$defs ? { ...defs, ...schema.$defs } : defs;
  if (typeof schema.$ref === 'string') {
    const { $ref, ...rest } = schema;
    const target = scope[$ref.replace(/^#\/\$defs\//, '')];
    if (!target || depth >= MAX_DEPTH) {
      return rest.description ? { description: rest.description } : {};
    }
    return walk({ ...target, ...rest }, scope, depth + 1);
  }
  const plain: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!SKIPPED.has(key)) {
      plain[key] = walk(value, scope, depth);
    }
  }
  if (schema.nullable === true && typeof plain.type === 'string') {
    plain.type = [plain.type, 'null'];
  }
  return plain;
}

/**
 * Copies a schema, closing its objects as the API closes its request bodies: an object declaring its `properties`
 * without `additionalProperties` refuses the properties it does not declare, so a tool never receives a field its
 * schema leaves out (a hidden one, or a filter of an excluded one). The members of an `allOf` of several schemas stay
 * open, as each would refuse the properties of the others.
 *
 * @param {TSchema} schema - The schema.
 * @return {TSchema} The closed copy, made once per schema.
 */
export function closeSchema(schema: TSchema): TSchema {
  let copy = closedSchemas.get(schema);
  if (!copy) {
    copy = close(schema, false, new WeakMap()) as TSchema;
    closedSchemas.set(schema, copy);
  }
  return copy;
}

function close(node: unknown, open: boolean, seen: WeakMap<object, unknown>) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return node;
  }
  if (!open && seen.has(node)) {
    return seen.get(node);
  }
  const copy: Record<string, any> = { ...node };
  if (!open) {
    seen.set(node, copy);
  }
  for (const keyword of SCHEMA_KEYWORDS) {
    if (keyword in copy) {
      copy[keyword] = close(copy[keyword], false, seen);
    }
  }
  for (const keyword of LIST_KEYWORDS) {
    if (Array.isArray(copy[keyword])) {
      const combined = keyword === 'allOf' && copy[keyword].length > 1;
      copy[keyword] = copy[keyword].map((item: unknown) =>
        close(item, combined, seen)
      );
    }
  }
  for (const keyword of MAP_KEYWORDS) {
    if (copy[keyword] && typeof copy[keyword] === 'object') {
      copy[keyword] = Object.fromEntries(
        Object.entries(copy[keyword]).map(([name, item]) => [
          name,
          close(item, false, seen)
        ])
      );
    }
  }
  if (
    !open &&
    copy.properties &&
    typeof copy.properties === 'object' &&
    !('additionalProperties' in copy) &&
    !('patternProperties' in copy) &&
    !('unevaluatedProperties' in copy)
  ) {
    copy.additionalProperties = false;
  }
  return copy;
}
