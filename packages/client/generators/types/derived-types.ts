import { OpenApiDocument } from '../../types';
import { literal, reference, TypeNode, union } from './type-node';

type Schema = {
  title?: string;
  required?: string[];
  properties?: Record<string, unknown>;
  [key: string]: unknown;
};

/** The keywords not changing the type a schema generates. */
const ANNOTATIONS = new Set(['title', 'description', 'example', 'examples']);

/**
 * Finds the types of a resource whose schema derives from another type of the resource, declared as the derivation
 * instead of in full, with the same type safety:
 *
 * - `Replace` and `RelationCreate` equal to `Create` become `Create`
 * - `Update` equal to `Create` with every field optional becomes `Partial<Create>`
 * - `Multiple` equal to `Single` without some relations becomes `Single` or `Omit<Single, ...>`
 * - `ExportRequest` equal to the `filter` and the `sort` of `QueryRequest` becomes `Pick<QueryRequest, ...>`
 *
 * @param {OpenApiDocument} schema - The OpenAPI schema the types are generated from.
 * @param {string[]} resourceNames - The names of the resources.
 * @return {Map<string, TypeNode>} The derivations, by the name of the type.
 */
export function derivedResourceTypes(
  schema: OpenApiDocument,
  resourceNames: string[]
): Map<string, TypeNode> {
  const byTitle = new Map<string, Schema>();
  for (const definition of Object.values(schema.components?.schemas ?? {})) {
    const title = (definition as Schema).title;
    if (title && !byTitle.has(title)) {
      byTitle.set(title, definition as Schema);
    }
  }

  const derived = new Map<string, TypeNode>();
  for (const name of resourceNames) {
    const get = (suffix: string) => byTitle.get(`${name}${suffix}`);
    const derive = (suffix: string, type: TypeNode | undefined) => {
      if (type) {
        derived.set(`${name}${suffix}`, type);
      }
    };

    const create = get('Create');
    for (const suffix of ['Replace', 'RelationCreate']) {
      const other = get(suffix);
      if (create && other && sameSchema(create, other)) {
        derive(suffix, reference(`${name}Create`));
      }
    }

    const update = get('Update');
    if (
      create &&
      update &&
      !update.required?.length &&
      sameSchema(
        { ...create, required: undefined },
        { ...update, required: undefined }
      )
    ) {
      derive('Update', reference('Partial', reference(`${name}Create`)));
    }

    derive('Multiple', subsetType(get('Single'), get('Multiple'), name));

    const query = get('QueryRequest');
    const exportRequest = get('ExportRequest');
    if (
      query?.properties &&
      exportRequest?.properties &&
      Object.keys(exportRequest.properties).every(
        (key) =>
          query.properties![key] !== undefined && !query.required?.includes(key)
      ) &&
      !exportRequest.required?.length &&
      sameSchema(
        {
          ...exportRequest,
          properties: pick(query.properties, exportRequest.properties)
        },
        exportRequest
      )
    ) {
      derive(
        'ExportRequest',
        reference(
          'Pick',
          reference(`${name}QueryRequest`),
          keys(exportRequest.properties)
        )
      );
    }
  }
  return derived;
}

/** The `Multiple` of a resource as the `Single` it equals, or the `Single` without the fields it lacks. */
function subsetType(
  single: Schema | undefined,
  multiple: Schema | undefined,
  name: string
): TypeNode | undefined {
  if (!single?.properties || !multiple?.properties) {
    return undefined;
  }
  const kept = multiple.properties;
  const missing = Object.keys(single.properties).filter(
    (key) => !(key in kept)
  );
  const required = (single.required ?? []).filter((key) => key in kept);
  if (
    !sameSchema(
      {
        ...multiple,
        properties: pick(single.properties, multiple.properties),
        required
      },
      multiple
    )
  ) {
    return undefined;
  }
  const type = reference(`${name}Single`);
  return missing.length
    ? reference('Omit', type, union(missing.map(literal)))
    : type;
}

function pick(
  source: Record<string, unknown>,
  keys: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(keys).map((key) => [key, source[key]]));
}

/** The union of the names of some properties. */
function keys(properties: Record<string, unknown>): TypeNode {
  return union(Object.keys(properties).map(literal));
}

/** Whether two schemas generate the same type, their annotations aside. */
function sameSchema(first: Schema, second: Schema): boolean {
  return JSON.stringify(normalize(first)) === JSON.stringify(normalize(second));
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([key, item]) => !ANNOTATIONS.has(key) && item !== undefined)
      .map(([key, item]): [string, unknown] => [
        key,
        key === 'required' && Array.isArray(item)
          ? [...(item as string[])].sort()
          : normalize(item)
      ])
      .filter(
        ([key, item]) => key !== 'required' || (item as string[]).length > 0
      )
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries);
  }
  return value;
}
