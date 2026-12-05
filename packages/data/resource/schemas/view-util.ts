import { capitalize, ResourceModel, withViews } from '@appweaver/common';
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

/** The models and their views whose filter, sort and aggregate schemas are registered. */
export function schemaModels(): ResourceModel[] {
  return withViews(context.resource.models.values()).map(readableModel);
}

/** The name of the model a relation reads, through the view of its `output.view`. */
export function relatedSchemaName(model: string, view?: string): string {
  return `${capitalize(model)}${view ? capitalize(view) : ''}`;
}
