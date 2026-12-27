import {
  capitalize,
  defaultScalarValue,
  extractResourceName,
  extractSchemaProperties,
  isArray,
  isFunction,
  idFieldType,
  isPlainObject,
  isRelationOwner,
  ResourceModel
} from '@appweaver/common';
import { injectModel } from '@appweaver/core';
import { isSoftDeleteModel, plainResourceId } from './model-util';

/** How the value of a virtual field is set on a projected record. */
type VirtualStep =
  | { name: string; kind: 'function'; value: (record: any) => unknown }
  | { name: string; kind: 'value'; value: unknown };

/** A relation or file field holding the records of another model. */
interface NestedStep {
  key: string;
  modelName: string;
  /** Whether a soft deleted record of a single relation is hidden (`null`). */
  hideDeleted: boolean;
}

/** The projection of the records of a model, compiled once per model. */
interface ProjectionPlan {
  virtual: VirtualStep[];
  nested: NestedStep[];
  /** The id and the foreign keys the database client reads as a `bigint`. */
  bigIds: string[];
}

const EMPTY_PLAN: ProjectionPlan = { virtual: [], nested: [], bigIds: [] };

// Keyed by the relations schema, which is replaced when the model is linked again, so a stale plan is never read
const plans = new WeakMap<object, ProjectionPlan>();

/**
 * Projects virtual field values onto a resource object based on its model definition. Virtual fields with an output
 * value function are evaluated against the resource, constant output values are assigned directly, and remaining
 * required virtual fields receive their default value. Nested relation and file objects are projected recursively
 * using their own model definitions, before the virtual fields of the resource.
 *
 * @param {Object} resource - The resource object to project virtual fields onto.
 * @param {string} resourceName - The name of the resource model describing the object.
 * @return {Object} A copy of the resource object with all virtual field values set.
 */
export function projectVirtualFields<T>(resource: T, resourceName: string): T {
  return projectWithPlan(resource, resourceName, false);
}

/**
 * Projects a record read from the database in one pass: the soft deleted records of its single relations are replaced
 * with `null` and the virtual fields are set, recursively, with the plan of each model compiled once.
 *
 * @param {Object} resource - The record as returned by the database client.
 * @param {string} resourceName - The name of the model describing the record.
 * @return {Object} A projected copy of the record.
 */
export function projectReadRecord<T>(resource: T, resourceName: string): T {
  return projectWithPlan(resource, resourceName, true);
}

/**
 * Projects a record with the plan of its model.
 *
 * @param {Object} resource - The record.
 * @param {string} resourceName - The name of its model.
 * @param {boolean} hideDeleted - Whether the soft deleted single relations are replaced with `null`.
 * @return {Object} A projected copy of the record.
 */
function projectWithPlan<T>(
  resource: T,
  resourceName: string,
  hideDeleted: boolean
): T {
  if (!resource) {
    return resource;
  }

  const plan = projectionPlan(resourceName);
  const projected = { ...resource } as Record<string, any>;

  for (const name of plan.bigIds) {
    if (typeof projected[name] === 'bigint') {
      projected[name] = plainResourceId(projected[name]);
    }
  }

  for (const step of plan.nested) {
    const value = projected[step.key];
    if (isArray(value)) {
      if (isPlainObject(value[0])) {
        projected[step.key] = value.map((item: unknown) =>
          projectWithPlan(item, step.modelName, hideDeleted)
        );
      }
    } else if (isPlainObject(value)) {
      projected[step.key] =
        hideDeleted && step.hideDeleted && value.deletedAt != null
          ? null
          : projectWithPlan(value, step.modelName, hideDeleted);
    }
  }

  for (const step of plan.virtual) {
    projected[step.name] =
      step.kind === 'function' ? step.value(projected) : step.value;
  }

  return projected as T;
}

/**
 * Returns the projection plan of a model, compiled on its first use.
 *
 * @param {string} resourceName - The name of the model.
 * @return {ProjectionPlan} The plan, empty for an unknown model.
 */
function projectionPlan(resourceName: string): ProjectionPlan {
  const resourceModel = injectModel(resourceName, false);
  if (!resourceModel) {
    return EMPTY_PLAN;
  }

  const cacheKey = resourceModel.relationsModel ?? resourceModel;
  let plan = plans.get(cacheKey);
  if (!plan) {
    plan = compilePlan(resourceModel);
    plans.set(cacheKey, plan);
  }
  return plan;
}

/**
 * Compiles the projection plan of a model: the value of each virtual field, and the related model of each relation
 * and file field.
 *
 * @param {ResourceModel} resourceModel - The model.
 * @return {ProjectionPlan} The plan.
 */
function compilePlan(resourceModel: ResourceModel): ProjectionPlan {
  const virtual: VirtualStep[] = [];
  for (const [name, field] of Object.entries(
    resourceModel.config?.virtual ?? {}
  )) {
    const outputValue = field.output?.value;
    if (isFunction(outputValue)) {
      virtual.push({ name, kind: 'function', value: outputValue });
    } else if (outputValue) {
      virtual.push({ name, kind: 'value', value: outputValue });
    } else if (field.required !== false) {
      virtual.push({
        name,
        kind: 'value',
        value: field.default ?? defaultScalarValue(field)
      });
    }
  }

  const nested: NestedStep[] = [];
  for (const [key, relation] of Object.entries(
    resourceModel.config?.relations ?? {}
  )) {
    const modelName = capitalize(relation.model);
    nested.push({ key, modelName, hideDeleted: isSoftDeleteModel(modelName) });
  }
  for (const key of Object.keys(resourceModel.config?.files ?? {})) {
    const modelName = extractResourceName(
      extractSchemaProperties(resourceModel.filesModel, key)
    );
    if (modelName) {
      nested.push({ key, modelName, hideDeleted: false });
    }
  }

  return { virtual, nested, bigIds: bigIdFields(resourceModel) };
}

/** The id of a model with a `bigInt` one, and the foreign keys of its relations to such models. */
function bigIdFields(resourceModel: ResourceModel): string[] {
  const { config } = resourceModel;
  const names = Object.entries(config?.relations ?? {})
    .filter(
      ([, relation]) =>
        isRelationOwner(relation) &&
        idFieldType(
          injectModel(capitalize(relation.model), false)?.config.id
        ) === 'bigInt'
    )
    .map(([key]) => `${key}Id`);
  return idFieldType(config?.id) === 'bigInt' ? ['id', ...names] : names;
}
