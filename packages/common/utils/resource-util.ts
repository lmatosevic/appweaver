import {
  RESOURCE_AUTH,
  RESOURCE_MODEL_RELINK,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_POLICY_TYPE,
  RESOURCE_ROUTES_TYPE,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE
} from '../constants';
import {
  FieldDefault,
  IdField,
  ReferentialAction,
  RelationField,
  ResourceId,
  ResourceModel,
  ResourceModelConfig,
  ResourcePolicyConfig,
  ResourceRoutes,
  ScalarField
} from '../types';
import { IResourceService } from '../interfaces';
import { isArray, isConstructor, isPlainObject } from './type-util';
import { capitalize } from './string-util';
import { TSchema } from 'typebox';
import { SchemaNode } from './schema-util';
import { parseDurationMs } from './unit-util';

/**
 * Maps every resource model schema name suffix to the {@link ResourceModel}
 * property holding that schema variant. Iterating this record yields all schema
 * variants of a model together with the name they are registered under, which is
 * always the model name followed by the suffix (e.g. `PostCreate`).
 */
export const resourceModelProps: Record<
  string,
  Exclude<keyof ResourceModel, 'name' | 'config' | 'views' | 'view' | symbol>
> = {
  '': 'readModel',
  Single: 'readOneModel',
  Multiple: 'readManyModel',
  SingleNullable: 'readOneNullableModel',
  Create: 'createOneModel',
  Update: 'updateOneModel',
  Replace: 'replaceOneModel',
  RelationCreate: 'relationCreateModel',
  RelationUpdate: 'relationUpdateModel',
  Relations: 'relationsModel',
  Virtual: 'virtualModel',
  Files: 'filesModel',
  FileUpload: 'fileUploadModel',
  FileDelete: 'fileDeleteModel',
  FileVersionDelete: 'fileVersionDeleteModel'
};

/**
 * The models and the models of their views, whose schemas are registered beside those of the models.
 *
 * @param {Iterable<ResourceModel>} models - The models.
 * @return {ResourceModel[]} The models, each followed by its views.
 */
export function withViews(models: Iterable<ResourceModel>): ResourceModel[] {
  return [...models].flatMap((model) => [
    model,
    ...Object.values(model.views ?? {})
  ]);
}

/**
 * Links the schemas of the models, each referencing the others by name: every schema becomes `{ $defs, $ref }`, the
 * `$defs` holding every schema under its name and `$id`, shared by all of them, so a reference stays a reference (the
 * OpenAPI document and the serializers name the models). The `Omit`, `Pick`, `Partial` and `Required` of a reference
 * (`Type.Omit(Type.Ref('UserSingle'), ['email'])`, deferred by TypeBox) are evaluated over the schema it references.
 * One met while its reference is being evaluated (a model relating to itself, or two models to each other, with an
 * `omit`) becomes a definition of its own, named after the reference, the action and the keys
 * (`UserSingleOmitEmail`), referenced instead.
 *
 * @param {Record<string, TSchema>} schemas - The schemas, by name.
 * @return {Record<string, SchemaNode>} The linked schemas, by name.
 * @throws {Error} For an action over a schema that is neither an object nor a reference to one of the schemas.
 */
export function linkSchemas(
  schemas: Record<string, TSchema>
): Record<string, SchemaNode> {
  const defs: Record<string, SchemaNode> = {};
  const resolving = new Set<string>();
  // The actions over a reference being evaluated, defined once it is
  const derived = new Map<string, SchemaNode>();
  const resolveTarget = (target: unknown) => {
    const evaluated = evaluate(target);
    if (typeof evaluated?.$ref !== 'string') {
      return evaluated;
    }
    if (!(evaluated.$ref in schemas)) {
      throw new Error(
        `Cannot evaluate a reference to ${evaluated.$ref}, which is not linked`
      );
    }
    return definition(evaluated.$ref);
  };

  const definition = (name: string): SchemaNode | undefined => {
    if (defs[name] || !(name in schemas)) {
      return defs[name];
    }
    if (resolving.has(name)) {
      return undefined;
    }
    resolving.add(name);
    defs[name] = { ...evaluate(schemas[name]), $id: name };
    resolving.delete(name);
    return defs[name];
  };

  // A node is copied only when a deferred action below it is evaluated, so the
  // others keep their symbol keys (the resource name of a model)
  const evaluate = (node: unknown): any => {
    if (isArray(node)) {
      const items = node.map(evaluate);
      return items.some((item, index) => item !== node[index]) ? items : node;
    }
    if (!isPlainObject(node)) {
      return node;
    }
    const schema = node as SchemaNode;
    if (schema.type === 'deferred' && typeof schema.action === 'string') {
      const [target, keys] = schema.parameters as [SchemaNode, unknown];
      if (typeof target?.$ref === 'string' && resolving.has(target.$ref)) {
        return { $ref: derivedName(target.$ref, schema, keys) };
      }
      return evaluateDeferred(schema, resolveTarget);
    }
    let copy: SchemaNode | undefined;
    for (const [key, value] of Object.entries(schema)) {
      const evaluated = evaluate(value);
      if (evaluated !== value) {
        copy ??= { ...schema };
        copy[key] = evaluated;
      }
    }
    return copy ?? schema;
  };

  // An action over a reference is named once, the same one sharing its name
  const derivedName = (ref: string, schema: SchemaNode, keys: unknown) => {
    const base = `${ref}${schema.action}${deferredKeys(keys).map(capitalize).join('')}`;
    const content = JSON.stringify(schema);
    let name = base;
    for (
      let index = 2;
      name in schemas ||
      (derived.has(name) && JSON.stringify(derived.get(name)) !== content);
      index++
    ) {
      name = `${base}${index}`;
    }
    derived.set(name, schema);
    return name;
  };

  for (const name of Object.keys(schemas)) {
    definition(name);
  }
  // Their references are evaluated by now
  for (const [name, schema] of derived) {
    defs[name] = { ...evaluateDeferred(schema, resolveTarget), $id: name };
  }

  return Object.fromEntries(
    Object.keys(schemas).map((name) => [name, { $defs: defs, $ref: name }])
  );
}

/** Evaluates a deferred action of TypeBox over an object schema. */
function evaluateDeferred(
  schema: SchemaNode,
  resolve: (target: unknown) => SchemaNode | undefined
): SchemaNode {
  const [target, keys] = schema.parameters as [unknown, unknown];
  const object = resolve(target);
  if (object?.type !== 'object') {
    throw new Error(
      `Cannot evaluate ${schema.action} of a schema that is not an object`
    );
  }

  const properties: Record<string, SchemaNode> = { ...object.properties };
  let required: string[] = object.required ?? [];
  const names = deferredKeys(keys);
  switch (schema.action) {
    case 'Omit':
      names.forEach((name) => delete properties[name]);
      required = required.filter((name) => !names.includes(name));
      break;
    case 'Pick':
      for (const name of Object.keys(properties)) {
        if (!names.includes(name)) {
          delete properties[name];
        }
      }
      required = required.filter((name) => names.includes(name));
      break;
    case 'Partial':
      required = [];
      break;
    case 'Required':
      required = Object.keys(properties);
      break;
    default:
      throw new Error(`Cannot evaluate ${schema.action} of a schema`);
  }

  const {
    $id: _,
    $defs: __,
    properties: ___,
    required: ____,
    ...options
  } = object;
  // The options set on the deferred node itself, i.e. the `nullable` of a nullable relation
  const {
    type: _type,
    action: _action,
    parameters: _parameters,
    options: deferredOptions,
    ...extra
  } = schema;
  return {
    ...options,
    ...deferredOptions,
    ...extra,
    type: 'object',
    properties,
    ...(required.length ? { required } : {})
  };
}

/** The property names of the keys of a deferred `Omit` or `Pick`: a literal, a union of literals or a list. */
function deferredKeys(keys: unknown): string[] {
  if (isArray(keys)) {
    return keys.flatMap(deferredKeys);
  }
  const schema = (keys ?? {}) as SchemaNode;
  if (isArray(schema.anyOf)) {
    return schema.anyOf.flatMap(deferredKeys);
  }
  if (isArray(schema.enum)) {
    return schema.enum.map(String);
  }
  if ('const' in schema) {
    return [String(schema.const)];
  }
  return typeof keys === 'string' ? [keys] : [];
}

/**
 * Reads the resource name annotation off a model schema. Array schemas are
 * unwrapped first, so both a resource schema and a list of that resource resolve
 * to the same name.
 *
 * @param {TSchema} [schema] - The schema to read the resource name from.
 * @return {string | undefined} The annotated resource name, or `undefined` when
 * no schema was given or the schema carries no resource name.
 */
export function extractResourceName(schema?: SchemaNode): string | undefined {
  if (!schema) {
    return undefined;
  }

  if (schema?.type === 'array' && RESOURCE_NAME in schema.items) {
    return schema.items[RESOURCE_NAME];
  }

  if (schema?.type !== 'array' && RESOURCE_NAME in schema) {
    return schema[RESOURCE_NAME] as string;
  }

  return undefined;
}

/**
 * Resolves the properties of a model schema, or a single property of it, following
 * any `$ref` indirection through the schema `$defs`. Referenced definitions are
 * dereferenced so that callers can read annotations such as the resource name off
 * the returned schema, while array fields keep their array wrapper so that to-many
 * fields stay distinguishable from to-one fields.
 *
 * @param {TSchema} [schema] - The model schema to inspect.
 * @param {string} [key] - Name of a single property to resolve. When omitted, the
 * whole properties object is returned.
 * @return {TSchema | undefined} The properties object, the resolved property
 * schema, or `undefined` when no schema was given or the property does not exist.
 */
export function extractSchemaProperties(
  schema?: SchemaNode,
  key?: string
): SchemaNode | undefined {
  if (!schema) {
    return undefined;
  }

  const defs = schema['$defs'];

  const properties =
    '$ref' in schema && defs
      ? defs[schema['$ref']]?.properties
      : schema.properties;

  if (!key) {
    return properties;
  }

  const field = properties?.[key];
  if (!field) {
    return undefined;
  }

  // Nullable single relation and file fields are wrapped in a union with null,
  // like the nullable JSON fields, which have no reference
  if (isArray(field['anyOf'])) {
    const ref = field['anyOf'].find((entry: SchemaNode) => '$ref' in entry)?.[
      '$ref'
    ];
    return ref ? defs?.[ref] : field;
  }

  // Required single relation and file fields reference the target model
  // directly, so the definition has to be resolved for the caller to be able
  // to read the resource name off it.
  if ('$ref' in field) {
    return defs?.[field['$ref']] ?? field;
  }

  // Array relation and file fields keep their array wrapper, since callers
  // distinguish to-many from to-one fields by the `array` schema type.
  if (field['items'] && '$ref' in field['items']) {
    const resolved = defs?.[field['items']['$ref']];
    return resolved ? { ...field, items: resolved } : field;
  }

  return field;
}

/**
 * Builds the name of the virtual field holding the number of related records for
 * the given to-many relation field.
 *
 * @param {string} name - Name of the relation field.
 * @return {string} The corresponding count field name.
 */
export function countFieldName(name: string): string {
  return `${name}Count`;
}

/**
 * Determines whether a field name refers to a relation count field produced by
 * {@link countFieldName}, which has no counterpart in the model schema and
 * therefore has to be projected instead of selected.
 *
 * @param {string} name - The field name to check.
 * @return {boolean} True when the name denotes a count field.
 */
export function isCountField(name: string): boolean {
  return name.endsWith('Count');
}

/**
 * Reads a marker symbol off a value regardless of how it was declared or which shape the value has. Markers may sit on
 * the value itself, on its class as a static member, or on its prototype, and the application context replaces a
 * registered class with its instance the first time it is injected, so both shapes have to keep resolving.
 *
 * @param {any} value - The value to read the marker from.
 * @param {symbol} marker - The marker symbol to look up.
 * @return {any} The marker value, or `undefined` when the value carries it in no shape.
 */
export function readMarker(value: any, marker: symbol): any {
  return (
    value?.[marker] ??
    value?.constructor?.[marker] ??
    value?.prototype?.[marker]
  );
}

/**
 * Determines whether the given value is a resource model created by
 * `createModel` or `createAuthModel`.
 *
 * @param {any} value - The value to check.
 * @return {boolean} True when the value is a resource model.
 */
export function isResourceModel(value: any): value is ResourceModel {
  return (
    isPlainObject(value) &&
    readMarker(value, RESOURCE_TYPE) === RESOURCE_MODEL_TYPE
  );
}

/**
 * Determines whether the given value is a resource model that acts as the
 * authentication model of the application, i.e. one created by `createAuthModel`.
 *
 * @param {any} value - The value to check.
 * @return {boolean} True when the value is an authentication resource model.
 */
export function isResourceAuthModel(value: any): value is ResourceModel {
  return isResourceModel(value) && !!readMarker(value, RESOURCE_AUTH);
}

/**
 * Determines whether the given value is a resource service created by
 * `createService` or `createAuthService`. Both service instances and the service
 * classes themselves are recognized, since resources may export either one.
 *
 * @param {any} value - The value to check.
 * @return {boolean} True when the value is a resource service or service class.
 */
export function isResourceService(value: any): value is IResourceService {
  return (
    (isPlainObject(value) || isConstructor(value)) &&
    readMarker(value, RESOURCE_TYPE) === RESOURCE_SERVICE_TYPE
  );
}

/**
 * Determines whether the given value is a resource service belonging to the
 * authentication resource, i.e. one created by `createAuthService`.
 *
 * @param {any} value - The value to check.
 * @return {boolean} True when the value is an authentication resource service.
 */
export function isResourceAuthService(value: any): value is IResourceService {
  return isResourceService(value) && !!readMarker(value, RESOURCE_AUTH);
}

/**
 * Determines whether the given value is a resource routes definition created by
 * `createRoutes`.
 *
 * @param {any} value - The value to check.
 * @return {boolean} True when the value is a resource routes definition.
 */
export function isResourceRoutes(value: any): value is ResourceRoutes {
  return (
    isPlainObject(value) &&
    readMarker(value, RESOURCE_TYPE) === RESOURCE_ROUTES_TYPE
  );
}

/**
 * Determines whether the given value is a resource policy configuration created by
 * `createPolicy`.
 *
 * @param {any} value - The value to check.
 * @return {boolean} True when the value is a resource policy configuration.
 */
export function isResourcePolicy(value: any): value is ResourcePolicyConfig {
  return (
    isPlainObject(value) &&
    readMarker(value, RESOURCE_TYPE) === RESOURCE_POLICY_TYPE
  );
}

/**
 * Determines whether a relation field holds a list of related records. This is
 * the case for both sides of a `manyToMany` relation and the inverse (non-owning)
 * side of a `oneToMany` relation.
 *
 * @param {Pick<RelationField, 'type' | 'owner'>} relation - The relation field configuration.
 * @return {boolean} True when the relation resolves to a list of related records.
 */
export function isRelationArray(
  relation: Pick<RelationField, 'type' | 'owner'>
): boolean {
  return (
    relation.type === 'manyToMany' ||
    (relation.type === 'oneToMany' && relation.owner !== true)
  );
}

/**
 * Determines whether a relation field is the owning side of the relation, i.e.
 * the side that holds the foreign key column in the generated table. Only
 * `oneToOne` and `oneToMany` relations can have an owning side.
 *
 * @param {Pick<RelationField, 'type' | 'owner'>} relation - The relation field configuration.
 * @return {boolean} True when the relation holds the foreign key column.
 */
export function isRelationOwner(
  relation: Pick<RelationField, 'type' | 'owner'>
): boolean {
  return relation.type !== 'manyToMany' && relation.owner === true;
}

/** A relation of another model holding a foreign key to the referenced model. */
export type ReferencingRelation = {
  /** Name of the model holding the foreign key column */
  modelName: string;
  /** Relation field name on that model */
  field: string;
  /** Foreign key column name on that model */
  foreignKey: string;
  /** The effective action on delete, with the database default resolved */
  onDelete: ReferentialAction;
};

/**
 * Checks whether a model soft deletes its records instead of removing them.
 *
 * @param {ResourceModelConfig} [config] - The model configuration.
 * @return {boolean} True when the model has `softDelete` enabled.
 */
export function hasSoftDelete(
  config?: Pick<ResourceModelConfig, 'softDelete'>
): boolean {
  return !!config?.softDelete;
}

/**
 * How long a model keeps its soft deleted records before the `softDeletePurge` maintenance job removes them.
 *
 * @param {ResourceModelConfig} [config] - The model configuration.
 * @return {number | undefined} The milliseconds of its `softDelete.purgeAfter`, `undefined` when they are kept.
 */
export function softDeletePurgeAfter(
  config?: Pick<ResourceModelConfig, 'softDelete'>
): number | undefined {
  const purgeAfter =
    typeof config?.softDelete === 'object'
      ? config.softDelete.purgeAfter
      : undefined;
  return purgeAfter === undefined ? undefined : parseDurationMs(purgeAfter);
}

/**
 * Lists the owning relations of every model that hold a foreign key to the
 * given model, i.e. the records affected when one of its records is deleted.
 * An omitted `onDelete` resolves to the database default: `restrict` for a
 * required relation and `setNull` for an optional one.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name.
 * @param {string} modelName - The name of the referenced model.
 * @return {ReferencingRelation[]} The relations referencing the model.
 */
export function referencingRelations(
  models: Record<string, ResourceModel>,
  modelName: string
): ReferencingRelation[] {
  const relations: ReferencingRelation[] = [];

  for (const model of Object.values(models)) {
    if (model.config.generateSchema === false) {
      continue;
    }

    for (const [field, relation] of Object.entries(
      model.config.relations ?? {}
    )) {
      if (
        capitalize(relation.model) !== modelName ||
        !isRelationOwner(relation)
      ) {
        continue;
      }

      relations.push({
        modelName: model.name,
        field,
        foreignKey: `${field}Id`,
        onDelete:
          relation.onDelete ??
          (relation.required === false ? 'setNull' : 'restrict')
      });
    }
  }

  return relations;
}

/**
 * Validates that every relation cascading from a soft deleted model belongs to
 * a model that is soft deleted as well. A soft delete keeps the record in the
 * database, so the database cascade never runs, and the cascaded records can
 * only be kept consistent by soft deleting them too.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name.
 * @return {string[]} A list of human-readable error messages, empty when every
 * cascade of a soft deleted model is soft deleted too.
 */
export function softDeleteCascadeErrors(
  models: Record<string, ResourceModel>
): string[] {
  const errors: string[] = [];

  for (const model of Object.values(models)) {
    if (!hasSoftDelete(model.config)) {
      continue;
    }

    for (const relation of referencingRelations(models, model.name)) {
      const related = models[relation.modelName];
      if (relation.onDelete === 'cascade' && !hasSoftDelete(related.config)) {
        errors.push(
          `Model '${relation.modelName}' must enable 'softDelete', since its relation '${relation.modelName}.${relation.field}' cascades on delete from the soft deleted model '${model.name}'.`
        );
      }
    }
  }

  return errors;
}

/**
 * Rebuilds the schemas of every loaded resource model in place. A model is built
 * while its own file is imported, so the schemas referencing the primary key of
 * another model (the relation inputs and the `createdById` audit field) fall
 * back to an integer id when that model is loaded later. This second pass
 * resolves them against the final set of models.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name.
 */
export function relinkResourceModels(
  models: Record<string, ResourceModel>
): void {
  for (const model of Object.values(models)) {
    model[RESOURCE_MODEL_RELINK]?.();
  }
}

/**
 * Resolves the primary key type of a model from its id configuration. An omitted
 * configuration resolves to `int`, and one declaring only a string generator
 * (i.e. `{ generator: 'uuid()' }`) resolves to `string`.
 *
 * @param {IdField} [id] - The id configuration of the model.
 * @return {'int' | 'bigInt' | 'string'} The resolved primary key type.
 */
export function idFieldType(id?: IdField): 'int' | 'bigInt' | 'string' {
  if (id?.type) {
    return id.type;
  }
  return id?.generator && id.generator !== 'autoincrement()' ? 'string' : 'int';
}

/**
 * Resolves the id generator of a model, defaulting to `autoincrement()` for the
 * numeric primary keys and `uuid()` for the string ones.
 *
 * @param {IdField} [id] - The id configuration of the model.
 * @return {string} The configured generator, or the default for the id type.
 */
export function idFieldGenerator(id?: IdField): string {
  return (
    id?.generator ??
    (idFieldType(id) === 'string' ? 'uuid()' : 'autoincrement()')
  );
}

/**
 * Converts an id carried as text (i.e. the polymorphic `resourceId` column of
 * the file model) back into the type the primary key of a model holds, so it can
 * be handed to the database layer. String ids are returned unchanged.
 *
 * @param {ResourceId} value - The id value to convert.
 * @param {IdField} [id] - The id configuration of the model it belongs to.
 * @return {ResourceId} The converted value, or the unchanged one when a numeric
 * id cannot be parsed from it.
 */
export function toResourceId(value: ResourceId, id?: IdField): ResourceId {
  if (idFieldType(id) === 'string') {
    return value;
  }

  const numericValue = Number(value);
  return Number.isNaN(numericValue) ? value : numericValue;
}

/**
 * Resolves the empty default value for a scalar field, used wherever a value has
 * to be materialized for a field that was not provided. Array scalars default to an
 * empty list regardless of their element type, and enum scalars fall back to their
 * first allowed value.
 *
 * @param {ScalarField} scalar - The scalar field configuration.
 * @return {FieldDefault} The default value matching the scalar type.
 */
export function defaultScalarValue(scalar: ScalarField): FieldDefault {
  if (scalar.array) {
    return [];
  }

  switch (scalar.type) {
    case 'string':
      return '';
    case 'int':
    case 'bigInt':
    case 'float':
      return 0;
    case 'boolean':
      return false;
    case 'dateTime':
      return new Date();
    case 'json':
      return {};
    case 'enum':
      return scalar.values?.[0] ?? '';
  }
}

/**
 * The file a function was called from, i.e. the file of the application calling `createModel`, read from the stack of
 * the call.
 *
 * @param {Function} fn - The called function, whose frame and the ones above it are skipped.
 * @return {string | undefined} The path of the file, or undefined when the stack does not name one.
 */
export function callerSource(
  fn: (...args: never[]) => unknown
): string | undefined {
  const prepare = Error.prepareStackTrace;
  const limit = Error.stackTraceLimit;
  try {
    Error.stackTraceLimit = 1;
    Error.prepareStackTrace = (_, frames) => frames;
    const holder: { stack?: NodeJS.CallSite[] } = {};
    Error.captureStackTrace(holder, fn);
    return holder.stack?.[0]?.getFileName() ?? undefined;
  } catch {
    return undefined;
  } finally {
    Error.prepareStackTrace = prepare;
    Error.stackTraceLimit = limit;
  }
}
