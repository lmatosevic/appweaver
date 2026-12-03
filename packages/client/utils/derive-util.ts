import { OpenAPI3 } from 'openapi-typescript';

type Schema = {
  title?: string;
  required?: string[];
  properties?: Record<string, unknown>;
  [key: string]: unknown;
};

/** The keywords not changing the type a schema generates. */
const ANNOTATIONS = new Set(['title', 'description', 'example', 'examples']);

/**
 * Rewrites the types of a resource the generated file would otherwise declare in full, whose schema derives from
 * another type of the resource, into the derivation, with the same type safety:
 *
 * - `Replace` and `RelationCreate` equal to `Create` become `Create`
 * - `Update` equal to `Create` with every field optional becomes `Partial<Create>`
 * - `Multiple` equal to `Single` without some relations becomes `Single` or `Omit<Single, ...>`
 * - `ExportRequest` equal to the `filter` and the `sort` of `QueryRequest` becomes `Pick<QueryRequest, ...>`
 *
 * @param {string} content - The generated types, the type of every schema declared under its title.
 * @param {OpenAPI3} schema - The OpenAPI schema the types are generated from.
 * @param {string[]} resourceNames - The names of the resources.
 * @return {string} The types, the derived ones rewritten.
 */
export function deriveResourceTypes(
  content: string,
  schema: OpenAPI3,
  resourceNames: string[]
): string {
  const byTitle = new Map<string, Schema>();
  for (const definition of Object.values(schema.components?.schemas ?? {})) {
    const title = (definition as Schema).title;
    if (title && !byTitle.has(title)) {
      byTitle.set(title, definition as Schema);
    }
  }

  let result = content;
  for (const name of resourceNames) {
    const get = (suffix: string) => byTitle.get(`${name}${suffix}`);
    const derive = (suffix: string, expression: string | undefined) => {
      if (expression) {
        result = replaceTypeBody(result, `${name}${suffix}`, expression);
      }
    };

    const create = get('Create');
    for (const suffix of ['Replace', 'RelationCreate']) {
      const other = get(suffix);
      if (create && other && sameSchema(create, other)) {
        derive(suffix, `${name}Create`);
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
      derive('Update', `Partial<${name}Create>`);
    }

    derive('Multiple', subsetExpression(get('Single'), get('Multiple'), name));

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
        `Pick<${name}QueryRequest, ${union(Object.keys(exportRequest.properties))}>`
      );
    }
  }
  return result;
}

/** The `Multiple` of a resource as the `Single` it equals, or the `Single` without the fields it lacks. */
function subsetExpression(
  single: Schema | undefined,
  multiple: Schema | undefined,
  name: string
): string | undefined {
  if (!single?.properties || !multiple?.properties) {
    return undefined;
  }
  const keys = Object.keys(multiple.properties);
  const missing = Object.keys(single.properties).filter(
    (key) => !keys.includes(key)
  );
  const required = (single.required ?? []).filter((key) => keys.includes(key));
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
  return missing.length
    ? `Omit<${name}Single, ${union(missing)}>`
    : `${name}Single`;
}

function pick(
  source: Record<string, unknown>,
  keys: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(keys).map((key) => [key, source[key]]));
}

function union(keys: string[]): string {
  return keys.map((key) => `'${key}'`).join(' | ');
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

/** Replaces the body of an exported type with an expression. */
function replaceTypeBody(
  content: string,
  typeName: string,
  expression: string
): string {
  const declaration = `export type ${typeName} = `;
  const start = content.indexOf(declaration);
  if (start < 0) {
    return content;
  }
  const bodyStart = start + declaration.length;
  const bodyEnd = typeEnd(content, bodyStart);
  return content.slice(0, bodyStart) + expression + content.slice(bodyEnd);
}

/** The index after the body of a declared type: its closing bracket, or its `;`. */
function typeEnd(content: string, start: number): number {
  let depth = 0;
  for (let i = start; i < content.length; i++) {
    const character = content[i];
    if (character === '"' || character === "'") {
      i = content.indexOf(character, i + 1);
      if (i < 0) {
        return content.length;
      }
    } else if (character === '/' && content[i + 1] === '*') {
      i = content.indexOf('*/', i + 2) + 1;
      if (i <= 0) {
        return content.length;
      }
    } else if ('{[(<'.includes(character)) {
      depth++;
    } else if ('}])>'.includes(character) && content[i - 1] !== '=') {
      depth--;
      if (depth === 0 && '{[('.includes(content[start])) {
        return i + 1;
      }
    } else if (character === ';' && depth === 0) {
      return i;
    }
  }
  return content.length;
}
