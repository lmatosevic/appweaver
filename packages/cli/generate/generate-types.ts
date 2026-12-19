import path from 'node:path';
import fsp from 'node:fs/promises';
import prettier from 'prettier';
import { TObject } from 'typebox';
import {
  GEO_FIELD_GEOMETRIES,
  SpatialConfig,
  SpatialFieldType,
  hasSeries,
  isArray,
  isPlainObject,
  linkSchemas,
  ResourceModel,
  resourceModelProps,
  SchemaNode
} from '@appweaver/common';
import { ensureDirExists } from '../utils';
import { schemaToTypeScript } from './schema-to-typescript';

/** The type of `@appweaver/common` of the geometry of each spatial field type. */
const GEO_TYPE_NAMES: Record<SpatialFieldType, string> = {
  point: 'GeoPoint',
  multiPoint: 'GeoMultiPoint',
  lineString: 'GeoLineString',
  multiLineString: 'GeoMultiLineString',
  polygon: 'GeoPolygon',
  multiPolygon: 'GeoMultiPolygon',
  geometry: 'GeoGeometry'
};

/**
 * Generates TypeScript type definitions for the given resource models and writes them to a specified directory.
 *
 * @param {Record<string, ResourceModel>} models - A set of resource models for which TypeScript types will be generated.
 * @param {string} typesPath - The relative path to the directory where the generated types will be written.
 * @param {boolean} [quiet=false] - If true, suppresses detailed logging during the operation.
 * @param {boolean} [registry=true] - Whether to register the types of every model in the resource registry, which
 * lets the factories and injection functions infer them from a model name.
 * @param {ReadonlySet<string>} [unregistered] - The models left out of the registry, the ones their module package
 * registers itself.
 * @return {Promise<number>} A promise that resolves to a status code: `0` for success, `2` for failure.
 */
export async function generateTypes(
  models: Record<string, ResourceModel>,
  typesPath: string,
  quiet: boolean = false,
  registry: boolean = true,
  unregistered: ReadonlySet<string> = new Set()
): Promise<number> {
  const cwd = process.cwd();

  try {
    await ensureDirExists(path.join(cwd, typesPath));

    const resourceModels: Record<string, SchemaNode> = {};
    // The definitions the models were linked with, holding the ones linkSchemas
    // derives, i.e. the `Omit` of a model relating to itself
    const linkedDefs: Record<string, SchemaNode> = {};
    // The schemas of the models without types, linked for the actions of the
    // relations to them, written as `any`
    const untypedModels: Record<string, SchemaNode> = {};
    // The generated type names of every model, in the order they are emitted,
    // so each model group can be written out followed by its own query type
    const modelTypeNames: Record<string, string[]> = {};
    // The geometry types of the spatial fields, imported by the generated types
    const geoTypeNames = new Set<string>();
    // The types of the views, `PostPublic` the single record of the view
    const viewTypeNames: Record<string, string[]> = {};

    for (const [name, schema] of Object.entries(models)) {
      Object.assign(linkedDefs, (schema.readOneModel as SchemaNode)?.$defs);
      if (schema.config.generateTypes === false) {
        for (const [suffix, property] of Object.entries(resourceModelProps)) {
          if (schema[property]) {
            untypedModels[`${name}${suffix}`] = ownSchema(
              schema[property] as TObject
            );
          }
        }
        continue;
      }

      for (const view of Object.values(schema.views ?? {})) {
        const viewSchemas: [string, TObject][] = [
          [`${view.name}Single`, view.readOneModel],
          [`${view.name}Multiple`, view.readManyModel],
          [`${view.name}Create`, view.createOneModel],
          [`${view.name}Update`, view.updateOneModel],
          [`${view.name}Replace`, view.replaceOneModel]
        ];
        for (const [index, [typeName, typeSchema]] of viewSchemas.entries()) {
          resourceModels[typeName] = transformGeoTypes(
            transformUnsafeTypes(
              index >= 2
                ? tenantInput(ownSchema(typeSchema), schema)
                : ownSchema(typeSchema)
            ),
            view.config.spatial,
            index >= 2,
            geoTypeNames
          );
        }
        viewTypeNames[view.name] = viewSchemas.map(([typeName]) => typeName);
      }

      const modelSchemas: [string, TObject][] = [
        [name, schema.readModel],
        [`${name}Single`, schema.readOneModel],
        [`${name}Multiple`, schema.readManyModel],
        [`${name}Create`, schema.createOneModel],
        [`${name}Update`, schema.updateOneModel],
        [`${name}Replace`, schema.replaceOneModel],
        [`${name}RelationCreate`, schema.relationCreateModel],
        [`${name}RelationUpdate`, schema.relationUpdateModel],
        ...(hasSeries(schema.config) && schema.seriesModel
          ? ([[`${name}Series`, schema.seriesModel]] as [string, TObject][])
          : [])
      ];

      // The first three are the models of the responses, the next five the
      // ones of the requests, which hold the spatial fields too
      for (const [index, [typeName, typeSchema]] of modelSchemas.entries()) {
        const transformed = transformUnsafeTypes(
          index >= 3 && index <= 5
            ? tenantInput(ownSchema(typeSchema), schema)
            : ownSchema(typeSchema)
        );
        resourceModels[typeName] =
          index < 8
            ? transformGeoTypes(
                transformed,
                schema.config.spatial,
                index >= 3,
                geoTypeNames
              )
            : transformed;
      }

      modelTypeNames[name] = modelSchemas.map(([typeName]) => typeName);
    }

    // Evaluates the `Omit` of the relation outputs, the references kept
    const linked = linkSchemas({ ...untypedModels, ...resourceModels });
    const defs: Record<string, SchemaNode> = {
      ...linkedDefs,
      ...Object.values(linked)[0]?.$defs
    };
    const untyped = new Set(Object.keys(untypedModels));
    // The types referenced without being a type of a model, written after them
    const emitted = new Set([...Object.keys(resourceModels), ...untyped]);
    const referenced: string[] = [];
    const typeOf = (typeName: string) => {
      const schema = untypedRefs(defs[typeName], untyped);
      for (const ref of schemaRefs(schema)) {
        if (!emitted.has(ref) && defs[ref]) {
          emitted.add(ref);
          referenced.push(ref);
        }
      }
      return schemaToTypeScript(typeName, schema);
    };

    const typesContent: string[] = [
      `// Generated by Appweaver. Please do not edit this file manually.`,
      ``
    ];

    const registeredModels = Object.fromEntries(
      Object.entries(models).filter(([name]) => !unregistered.has(name))
    );
    const registered = registry && Object.keys(registeredModels).length > 0;

    if (Object.keys(modelTypeNames).length > 0 || registered) {
      const imports = [
        'AggregateSelect',
        ...[...geoTypeNames].sort(),
        'IResourceService',
        'QueryFilter',
        'QuerySort'
      ];
      typesContent.push(
        `import { ${imports.join(', ')} } from '@appweaver/common';`,
        ``
      );
    }

    for (const [name, typeNames] of Object.entries(modelTypeNames)) {
      for (const typeName of typeNames) {
        typesContent.push(typeOf(typeName), ``);
      }

      typesContent.push(`export type ${name}Query = QueryFilter<${name}>;`, ``);
      // The sort type is built from the query output model, so it only offers
      // the relations included in a query response and their count fields
      typesContent.push(
        `export type ${name}Sort = QuerySort<${name}Multiple>;`,
        ``
      );
      typesContent.push(
        `export type ${name}Aggregate = AggregateSelect<${name}>;`,
        ``
      );
      // Emitted last, with the arguments making the aliases above exactly the
      // inputs its methods accept
      typesContent.push(
        `export type ${name}ResourceService = IResourceService<${name}, ${name}Multiple, ${name}Create, ${name}Update, ${name}Query, ${name}Replace>;`,
        ``
      );
    }

    for (const [name, typeNames] of Object.entries(viewTypeNames)) {
      for (const typeName of typeNames) {
        typesContent.push(typeOf(typeName), ``);
      }
      typesContent.push(
        `export type ${name} = ${name}Single;`,
        ``,
        `export type ${name}Query = QueryFilter<${name}>;`,
        ``,
        `export type ${name}Sort = QuerySort<${name}Multiple>;`,
        ``
      );
    }

    // A referenced type may reference others in turn
    for (let index = 0; index < referenced.length; index++) {
      typesContent.push(typeOf(referenced[index]), ``);
    }

    if (registered) {
      typesContent.push(
        registryDeclaration(registeredModels, modelTypeNames),
        ``
      );
    }

    // Without any model the file still has to be a module, re-exported by the types index
    if (Object.keys(modelTypeNames).length === 0 && !registered) {
      typesContent.push(`export {};`, ``);
    }

    const outputPath = path.join(cwd, typesPath);

    const prettierConfig = await prettier.resolveConfig(outputPath);
    const formattedTypes = await prettier.format(typesContent.join('\n'), {
      ...prettierConfig,
      filepath: outputPath
    });

    await fsp.writeFile(outputPath, formattedTypes);

    console.log(`Types generated to ${path.relative(cwd, outputPath)}`);

    return 0;
  } catch (error) {
    console.error(
      `Types generation failed.${quiet ? ' Start with --verbose flag to see error details.' : ''}`
    );
    if (!quiet) {
      console.error(error);
    }
    return 2;
  }
}

/**
 * Builds the declaration registering the types of every model in the resource registry of `@appweaver/common`. A
 * model without generated types is registered with loose types, so its name is still accepted.
 */
function registryDeclaration(
  models: Record<string, ResourceModel>,
  modelTypeNames: Record<string, string[]>
): string {
  const entries = Object.entries(models).map(([name, model]) => {
    const relationNames = Object.keys(model.config.relations ?? {});
    const relations =
      relationNames.length > 0
        ? relationNames.map((relation) => `'${relation}'`).join(' | ')
        : 'never';

    if (!modelTypeNames[name]) {
      return `    ${name}: { model: any; single: any; multiple: any; create: any; update: any; replace: any; query: any; service: IResourceService; relations: string };`;
    }

    const series =
      hasSeries(model.config) && model.seriesModel
        ? `; series: ${name}Series`
        : '';

    return `    ${name}: { model: ${name}; single: ${name}Single; multiple: ${name}Multiple; create: ${name}Create; update: ${name}Update; replace: ${name}Replace; query: ${name}Query; service: ${name}ResourceService; relations: ${relations}${series} };`;
  });

  return [
    `declare module '@appweaver/common' {`,
    `  interface ResourceRegistry {`,
    ...entries,
    `  }`,
    `}`
  ].join('\n');
}

/** The definition of a model schema, unwrapped from the module of the models it was linked into. */
function ownSchema(schema: TObject): SchemaNode {
  const node = schema as SchemaNode;
  return node.$ref && node.$defs?.[node.$ref] ? node.$defs[node.$ref] : node;
}

/**
 * The create, update or replace type of a model belonging to a tenant, with the `tenantId` only a call skipping the
 * policies may set, which the schema of the request body leaves out.
 */
function tenantInput(node: SchemaNode, model: ResourceModel): SchemaNode {
  const tenantId = ownSchema(model.readModel).properties?.tenantId;
  return model.config.tenant === true && tenantId
    ? { ...node, properties: { ...node.properties, tenantId } }
    : node;
}

/** The names the `$ref` of a schema and its nodes reference. */
function schemaRefs(node: unknown, refs: string[] = []): string[] {
  if (isArray(node)) {
    node.forEach((item) => schemaRefs(item, refs));
  } else if (isPlainObject(node)) {
    const schema = node as SchemaNode;
    if (typeof schema.$ref === 'string') {
      refs.push(schema.$ref);
    }
    Object.values(schema).forEach((value) => schemaRefs(value, refs));
  }
  return refs;
}

/** The schema with its references to the models without types replaced by `any`. */
function untypedRefs(node: unknown, untyped: ReadonlySet<string>): any {
  if (isArray(node)) {
    return node.map((item) => untypedRefs(item, untyped));
  }
  if (!isPlainObject(node)) {
    return node;
  }
  const schema = node as SchemaNode;
  if (typeof schema.$ref === 'string' && untyped.has(schema.$ref)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      untypedRefs(value, untyped)
    ])
  );
}

/** A field made nullable, optional in its object, written as the union with `null`. */
function nullable(schema: SchemaNode): SchemaNode {
  // A nullable enum lists `null` among its values, written once by the union
  const type = isArray(schema.enum)
    ? { ...schema, enum: schema.enum.filter((value) => value !== null) }
    : schema;

  return { anyOf: [type, { type: 'null' }] };
}

/** The object with its properties replaced, the given ones made optional. */
function withProperties(
  schema: SchemaNode,
  properties: Record<string, SchemaNode>,
  optional: Set<string>
): SchemaNode {
  const required = ((schema.required ?? []) as string[]).filter(
    (name) => !optional.has(name) && name in properties
  );
  return { type: 'object', properties, required };
}

/**
 * Types the spatial fields of a model as the geometry types of `@appweaver/common`, i.e. `GeoPoint`, a field taking
 * points also as a `GeoLatLng` in the model of a request, and collects the names of the types to import.
 */
function transformGeoTypes(
  schema: SchemaNode,
  spatial: SpatialConfig = {},
  input: boolean,
  typeNames: Set<string>
): SchemaNode {
  const properties: Record<string, SchemaNode> = { ...schema.properties };
  const optional = new Set<string>();

  for (const [name, field] of Object.entries(spatial)) {
    if (!properties[name]) {
      continue;
    }

    const names = [GEO_TYPE_NAMES[field.type]];
    if (input && GEO_FIELD_GEOMETRIES[field.type].includes('Point')) {
      names.push('GeoLatLng');
    }
    names.forEach((typeName) => typeNames.add(typeName));

    const refs = names.map((typeName) => ({ $ref: typeName }));
    const type = refs.length > 1 ? { anyOf: refs } : refs[0];
    if (field.required === false) {
      properties[name] = nullable(type);
      optional.add(name);
    } else {
      properties[name] = type;
    }
  }

  return withProperties(schema, properties, optional);
}

function transformUnsafeTypes(schema: SchemaNode): SchemaNode {
  const properties: Record<string, SchemaNode> = {};
  const optional = new Set<string>();

  for (const [name, field] of Object.entries(
    (schema.properties ?? {}) as Record<string, SchemaNode>
  )) {
    properties[name] = field;

    if (field.nullable === true) {
      const { nullable: _, ...type } = field;
      properties[name] = nullable(type);
      optional.add(name);
    }

    // A nullable model reference points at the nullable variant of that model,
    // a schema of its own the response serializer can expand once. The type is
    // written as the union it stands for instead.
    const nullableRef = field.$ref?.match(/^(.+Single)Nullable$/)?.[1];
    if (nullableRef) {
      properties[name] = nullable({ $ref: nullableRef });
      optional.add(name);
    }
  }

  return withProperties(schema, properties, optional);
}
