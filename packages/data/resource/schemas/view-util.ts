import {
  capitalize,
  ConfigurationError,
  ErrorCode,
  FileField,
  RelationField,
  ResourceModel,
  withViews
} from '@appweaver/common';
import { injectModel } from '@appweaver/core';
import { context } from '@appweaver/core/internal';

/**
 * The model the filter, sort and aggregate schemas of a model or a view are built from: a view keeps only the fields it
 * reads, so a client cannot filter or sort by a field it cannot read, and a relation it reads through a view of the
 * related model is filtered through the filter of that view.
 *
 * @param {ResourceModel} model - A model, or the model of a view.
 * @return {ResourceModel} The model, or the model of the view narrowed to its readable fields.
 */
export function readableModel(model: ResourceModel): ResourceModel {
  const readable = model.view ? model.config.read?.pick : undefined;
  if (!readable) {
    return model;
  }
  const keep = <T>(record: Record<string, T> | undefined) =>
    record &&
    Object.fromEntries(
      Object.entries(record).filter(([name]) => readable.includes(name))
    );
  const audit = model.config.audit ?? {};
  return {
    ...model,
    config: {
      ...model.config,
      scalars: keep(model.config.scalars),
      relations: keep(model.config.relations),
      files: keep(model.config.files),
      spatial: keep(model.config.spatial),
      audit: {
        ...audit,
        updatedAt: audit.updatedAt !== false && readable.includes('updatedAt'),
        createdAt: audit.createdAt !== false && readable.includes('createdAt'),
        createdById:
          audit.createdById !== false && readable.includes('createdById')
      }
    }
  };
}

/**
 * How a request filters by a relation or a file field: by the fields of the related records (`fields`), by their id
 * only (`id`), or not at all (`none`). A relation never in the output is matched by the id only unless its `filter`
 * option opens it, or the values it hides could be guessed one condition at a time.
 *
 * @param {RelationField | FileField} field - The relation or the file field.
 * @return {'fields' | 'id' | 'none'} The filtering of the field.
 */
export function relationFiltering(
  field: Pick<RelationField | FileField, 'filter' | 'output'>
): 'fields' | 'id' | 'none' {
  if (field.filter === false) {
    return 'none';
  }
  return field.output?.type === 'none' && !field.filter ? 'id' : 'fields';
}

/** The models and their views whose filter, sort and aggregate schemas are registered. */
export function schemaModels(): ResourceModel[] {
  return withViews(context.resource.models.values()).map(readableModel);
}

/** The name of the model a relation reads, through the view of its `output.view`. */
export function relatedSchemaName(model: string, view?: string): string {
  return `${capitalize(model)}${view ? capitalize(view) : ''}`;
}

/**
 * The model a model is read through by a view, narrowed to the fields the view reads (see {@link readableModel}), or
 * the model itself without a view.
 *
 * @param {string} modelName - The model.
 * @param {string} [view] - The view, i.e. of the call or of the relation leading to the model.
 * @return {ResourceModel} The readable model.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a view the model does not declare.
 */
export function readModelOf(modelName: string, view?: string): ResourceModel {
  const model = injectModel(modelName);
  if (!view) {
    return model;
  }
  const viewed = model.views?.[view];
  if (!viewed) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The model ${model.name} has no view '${view}'`
    );
  }
  return readableModel(viewed);
}
