import { CONFIG_FIELD } from '../constants';
import {
  GenerateTypesOptions,
  OpenApiDocument,
  RoutePathConfig
} from '../types';
import {
  derivedResourceTypes,
  hoistSharedTypes,
  inlineResponseErrorCodes,
  normalizeNullTypes,
  toSchemaObject
} from '../utils';
import { moduleTypes } from './types/module-types';
import { RouteConverter } from './types/route-types';
import { SchemaConverter, schemaDocs } from './types/schema-converter';
import {
  NEVER,
  object,
  printType,
  record,
  reference,
  TypeMember,
  TypeNode
} from './types/type-node';
import { printEnum, TypeRegistry } from './types/type-registry';

/** The end of the name of the type of the files uploaded to a resource. */
const FILE_UPLOAD_SUFFIX = 'FileUpload';

/**
 * Generates TypeScript types based on an OpenAPI V3 schema content.
 *
 * @param {string | OpenApiDocument} schema - The OpenAPI V3 schema to generate types from. The value can be a string
 * representing JSON or YAML format, or an already parsed document.
 * @param {GenerateTypesOptions} [options] - Options controlling how the types are emitted.
 * @return {Promise<string>} A promise that resolves to a string containing the generated TypeScript types.
 * @throws {Error} When the schema is not of OpenAPI 3, or refers to another file.
 */
export async function generateTypes(
  schema: string | OpenApiDocument,
  options: GenerateTypesOptions = {}
): Promise<string> {
  // The schema is copied before the shared definitions are hoisted into it, so
  // the caller keeps the schema it passed in unchanged
  const document =
    typeof schema === 'string'
      ? await toSchemaObject(schema)
      : structuredClone(schema);
  if (!String(document?.openapi).startsWith('3.')) {
    throw new Error(
      'Unsupported schema version, expected an OpenAPI 3 schema.'
    );
  }
  normalizeNullTypes(document);
  inlineResponseErrorCodes(document);
  const registry = new TypeRegistry(document, hoistSharedTypes(document));

  const { paths = {}, webhooks = {}, components = {} } = document;
  const schemas = new SchemaConverter(document, registry);
  const routes = new RouteConverter(schemas, registry, [
    ...Object.values(paths),
    ...Object.values(webhooks)
  ]);
  const comments = options.comments !== false;
  const print = (type: TypeNode) => printType(type, { comments });
  const declare = (name: string, type: TypeNode) =>
    `export type ${name} = ${print(isEmpty(type) ? record(NEVER) : type)};`;

  // The enums are declared in the order the types refer to them
  const pathsType = routes.convertPaths('paths', paths);
  const webhooksType = routes.convertPaths('webhooks', webhooks);
  const { members, namedTypes } = convertSchemas(document, schemas, registry);
  const componentsType = document.components
    ? routes.convertComponents(
        components,
        members.length ? object(members) : NEVER
      )
    : object([]);

  const types = [
    declare('paths', pathsType),
    declare('webhooks', webhooksType),
    declare('components', componentsType),
    ...[...registry.enums].map(([name, enumMembers]) =>
      printEnum(name, enumMembers, options.declaration)
    ),
    declare('operations', object(routes.operations))
  ].join('\n');

  const helper = schemas.helperDeclaration();
  const derived = derivedResourceTypes(document, resourceNames(document));
  return [
    types,
    ...(helper ? [helper] : []),
    ...routes.declarations(comments),
    ...[...namedTypes].map(
      ([name, type]) =>
        `export type ${name} = ${derived.get(name) ?? print(type)};`
    ),
    ...moduleTypes(document, registry)
  ].join('\n\n');
}

/** The members of the schemas of the components, and the types declared under a name of their own. */
function convertSchemas(
  document: OpenApiDocument,
  schemas: SchemaConverter,
  registry: TypeRegistry
): { members: TypeMember[]; namedTypes: Map<string, TypeNode> } {
  const namedTypes = new Map<string, TypeNode>();

  const members = Object.entries(document.components?.schemas ?? {}).map(
    ([key, schema]): TypeMember => {
      const name = registry.namedTypes.get(key)?.name;
      if (name && namedTypes.has(name)) {
        return { name: key, type: reference(name), docs: schemaDocs(schema) };
      }
      const type = schemas.convert(schema, {
        path: name ?? key,
        upload: name?.endsWith(FILE_UPLOAD_SUFFIX)
      });
      // The type of an enum is declared with its values
      if (name && !registry.enums.has(name)) {
        namedTypes.set(name, type);
      }
      return {
        name: key,
        type: name ? reference(name) : type,
        docs: schemaDocs(schema)
      };
    }
  );
  return { members, namedTypes };
}

/** The names of the resources of a schema. */
function resourceNames(document: OpenApiDocument): string[] {
  const config: Partial<RoutePathConfig> | undefined = document[CONFIG_FIELD];
  return config?.resourcePaths?.map(({ name }) => name) ?? [];
}

function isEmpty(type: TypeNode): boolean {
  return type.kind === 'object' && !type.members.length;
}
