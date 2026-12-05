import { TSchema } from 'typebox';
import {
  linkSchemas,
  relinkResourceModels,
  resourceModelProps,
  SchemaNode,
  withViews
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';

/**
 * Resolves the schema references between every model registered in the context,
 * the same way the resource loader does after importing the model files. Model
 * relations and file fields can only be followed once the references are
 * linked.
 */
export function linkModels(): void {
  const models = Array.from(context.resource.models.values());

  relinkResourceModels(Object.fromEntries(models.map((m) => [m.name, m])));

  const resourceModels: Record<string, TSchema> = {};
  for (const model of withViews(models)) {
    for (const [suffix, property] of Object.entries(resourceModelProps)) {
      resourceModels[`${model.name}${suffix}`] = unlinkModel(model[property]);
    }
  }

  const linked = linkSchemas(resourceModels);

  for (const model of withViews(models)) {
    for (const [suffix, property] of Object.entries(resourceModelProps)) {
      (model as unknown as Record<string, TSchema>)[property] =
        linked[`${model.name}${suffix}`];
    }
  }
}

/**
 * Unwraps an already linked schema back to its own definition, so that models
 * can be linked again after a single model was redefined. Feeding a linked
 * schema straight back into the linking loses its properties.
 */
function unlinkModel(schema: SchemaNode): TSchema {
  return schema?.['$ref'] && schema?.['$defs']
    ? schema['$defs'][schema['$ref']]
    : schema;
}
