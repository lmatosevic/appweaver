import {
  capitalize,
  ConfigurationError,
  ErrorCode,
  hasSoftDelete,
  isArray,
  isBoolean,
  isNumber,
  isString,
  OperationConfig,
  ResourceModel,
  resourceModelProps,
  ScalarField,
  softDeleteCascadeErrors,
  ResourceId
} from '@appweaver/common';
import { injectModel } from '@appweaver/core';

/**
 * Checks whether the model with the given name soft deletes its records.
 *
 * @param {string} [resourceName] - The name of the model to check.
 * @return {boolean} True if the model is loaded and has `softDelete` enabled.
 */
export function isSoftDeleteModel(resourceName?: string): boolean {
  if (!resourceName) {
    return false;
  }
  const model = injectModel(capitalize(resourceName), false);
  return hasSoftDelete(model?.config);
}

/**
 * Checks whether the `pick` and `omit` of a `read`, `create` or `update` option of a model let a field through: a
 * scalar, or a relation or file field, which they name the same way.
 *
 * @param {OperationConfig} [operation] - The option of the model.
 * @param {string} field - The name of the field.
 * @return {boolean} True if the option picks the field, or omits neither it nor picks any.
 */
export function operationIncludes(
  operation: OperationConfig | undefined,
  field: string
): boolean {
  return operation?.pick
    ? operation.pick.includes(field)
    : !operation?.omit?.includes(field);
}

/**
 * Builds the condition matching only the records of a model that are not soft
 * deleted, for the queries reading its records outside the resource service.
 *
 * @param {string} resourceName - The name of the model the condition is built for.
 * @return {Object} The `deletedAt: null` condition for a soft deleted model, or
 * an empty object otherwise.
 */
export function liveRecordFilter(resourceName: string): Record<string, any> {
  return isSoftDeleteModel(resourceName) ? { deletedAt: null } : {};
}

/**
 * Validates that every relation cascading on delete from a model with
 * `softDelete` enabled belongs to a model that soft deletes its records too.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name.
 * @throws {Error} When a soft deleted model cascades into a model without soft delete.
 */
export function validateSoftDeleteCascades(
  models: Record<string, ResourceModel>
): void {
  const errors = softDeleteCascadeErrors(models);

  if (errors.length > 0) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid resource model soft delete cascades:\n${errors
        .map((error) => `  - ${error}`)
        .join('\n')}`,
      { errors }
    );
  }
}

/**
 * Validates that the `omit` of every relation output names fields of the response of the related model, so a typo
 * cannot leave a field in the output it was meant to hide.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name, before they are linked.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` listing the unknown fields.
 */
export function validateRelationOmits(
  models: Record<string, ResourceModel>
): void {
  const errors: string[] = [];

  for (const model of Object.values(models)) {
    for (const [name, relation] of Object.entries(
      model.config.relations ?? {}
    )) {
      const omit = relation.output?.omit ?? [];
      const related = models[capitalize(relation.model)];
      if (!omit.length || !related) {
        continue;
      }
      const fields = Object.keys(related.readOneModel.properties ?? {});
      const unknown = omit.filter((field) => !fields.includes(field));
      if (unknown.length) {
        errors.push(
          `${model.name}.${name} omits ${unknown.join(', ')}, not fields of ${related.name}`
        );
      }
    }
  }

  if (errors.length > 0) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid resource model relation outputs:\n${errors
        .map((error) => `  - ${error}`)
        .join('\n')}`,
      { errors }
    );
  }
}

/**
 * Validates that the schemas of the models and their views have names of their own: the model of a view is named
 * `<Model><View>`, so a view could otherwise take the name of a model (`PostPublic`), of the view of another model or
 * of a schema of its own model (the view `single` of `Post` and `PostSingle`), and replace its schemas, its service
 * and its policy.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name, with their views.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` listing the names declared twice.
 */
export function validateSchemaNames(
  models: Record<string, ResourceModel>
): void {
  const owners = new Map<string, string>();
  const errors: string[] = [];

  const declare = (model: ResourceModel, owner: string) => {
    for (const suffix of Object.keys(resourceModelProps)) {
      const name = `${model.name}${suffix}`;
      const other = owners.get(name);
      if (other && other !== owner) {
        errors.push(`${name} is a schema of both ${other} and ${owner}`);
      } else {
        owners.set(name, owner);
      }
    }
  };

  for (const model of Object.values(models)) {
    declare(model, `the model ${model.name}`);
  }
  for (const model of Object.values(models)) {
    for (const [view, viewModel] of Object.entries(model.views ?? {})) {
      declare(viewModel, `the view '${view}' of ${model.name}`);
    }
  }

  if (errors.length > 0) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid resource model view names:\n${[...new Set(errors)]
        .map((error) => `  - ${error}`)
        .join('\n')}`,
      { errors: [...new Set(errors)] }
    );
  }
}

/**
 * Validates that the default value of every scalar and virtual field satisfies
 * the constraints declared on that same field. A default outside its own
 * constraints produces records that do not match the output schema of their
 * model, which only surfaces once the model is nested in a nullable relation,
 * where the response serializer validates it before picking a schema branch.
 *
 * @param {Record<string, ResourceModel>} models - All loaded models keyed by name.
 * @throws {Error} When any default value violates the constraints of its field.
 */
export function validateScalarDefaults(
  models: Record<string, ResourceModel>
): void {
  const errors: string[] = [];

  for (const model of Object.values(models)) {
    const fields = {
      ...(model.config.scalars ?? {}),
      ...(model.config.virtual ?? {})
    };

    for (const [name, field] of Object.entries(fields)) {
      for (const error of defaultValueErrors(field)) {
        errors.push(`'${model.name}.${name}' ${error}`);
      }
    }
  }

  if (errors.length > 0) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid resource model default values:\n${errors
        .map((error) => `  - ${error}`)
        .join('\n')}`,
      { errors }
    );
  }
}

function defaultValueErrors(field: ScalarField): string[] {
  if (field.default === undefined) {
    return [];
  }

  // An array field defaults to a list of values, each validated on its own
  const values = field.array
    ? isArray(field.default)
      ? field.default
      : [field.default]
    : [field.default];

  return values.flatMap((value: any) => defaultErrors(field, value));
}

function defaultErrors(field: ScalarField, value: any): string[] {
  const errors: string[] = [];

  const invalidType = (expected: string) =>
    `has a default value of ${JSON.stringify(value)}, which is not ${expected}`;

  const violates = (constraint: string, limit: unknown) =>
    `has a default value of ${JSON.stringify(value)}, which violates its ` +
    `own ${constraint} of ${JSON.stringify(limit)}`;

  switch (field.type) {
    case 'string':
      if (!isString(value)) {
        return [invalidType('a string')];
      }
      if (field.minLength !== undefined && value.length < field.minLength) {
        errors.push(violates('minLength', field.minLength));
      }
      if (field.maxLength !== undefined && value.length > field.maxLength) {
        errors.push(violates('maxLength', field.maxLength));
      }
      if (
        field.pattern !== undefined &&
        !matchesPattern(value, field.pattern)
      ) {
        errors.push(violates('pattern', field.pattern));
      }
      break;

    case 'int':
    case 'bigInt':
    case 'float':
      if (!isNumber(value)) {
        return [invalidType('a number')];
      }
      if (field.type !== 'float' && !Number.isInteger(value)) {
        return [invalidType('an integer')];
      }
      if (field.minimum !== undefined && value < field.minimum) {
        errors.push(violates('minimum', field.minimum));
      }
      if (field.maximum !== undefined && value > field.maximum) {
        errors.push(violates('maximum', field.maximum));
      }
      break;

    case 'boolean':
      if (!isBoolean(value)) {
        errors.push(invalidType('a boolean'));
      }
      break;

    case 'dateTime':
      if (
        !(value instanceof Date) &&
        (!isString(value) || Number.isNaN(Date.parse(value)))
      ) {
        errors.push(invalidType('a valid date'));
      }
      break;

    case 'enum':
      if (!(field.values ?? []).includes(value)) {
        errors.push(violates('allowed values', field.values ?? []));
      }
      break;
  }

  return errors;
}

/** Tests a value against a field pattern, skipping patterns that are not valid
 * regular expressions since they cannot be evaluated. */
function matchesPattern(value: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return true;
  }
}

/**
 * The id of a record as the services take and return it. The database client reads a `bigInt` id as a `bigint`, which
 * equals no id of a request and has no JSON form.
 *
 * @param {ResourceId | bigint} id - The id as read from the database.
 * @return {ResourceId} The id, a number for a `bigint`.
 */
export function plainResourceId(id: ResourceId | bigint): ResourceId {
  return typeof id === 'bigint' ? Number(id) : id;
}
