import { capitalize, isPlainObject, isRelationArray } from '@appweaver/common';
import { injectModel, injectService } from '@appweaver/core';
import { matchesWhere, projectRecord } from '@appweaver/data';

type Where = Record<string, unknown>;

const MAX_DEPTH = 8;

/**
 * Projects the record of a resource event for the subscriber the call runs as (`runAs`): the relations the writer
 * included are restricted to the related records the read restrictions of their policies let the subscriber read, a
 * restriction only the database could match hiding the record, and the counts of the relations whose model restricts
 * the subscriber are left out, since they were counted for the writer. The record is then projected like a response.
 *
 * @param {string} modelName - The model of the record.
 * @param {unknown} record - The record of the event.
 * @return {Promise<unknown>} The projected record.
 */
export async function subscriberRecord(
  modelName: string,
  record: unknown
): Promise<unknown> {
  const restrictions = new Map<string, Promise<Where | undefined>>();
  const restrictionsOf = (model: string, view?: string) => {
    const key = view ? `${model}.${view}` : model;
    if (!restrictions.has(key)) {
      restrictions.set(key, readRestrictions(model, view));
    }
    return restrictions.get(key)!;
  };
  return projectRecord(
    modelName,
    await restrict(modelName, record, restrictionsOf, 0)
  );
}

async function restrict(
  modelName: string,
  record: unknown,
  restrictionsOf: (model: string, view?: string) => Promise<Where | undefined>,
  depth: number
): Promise<unknown> {
  const relations = injectModel(modelName, false)?.config?.relations;
  if (!relations || !isPlainObject(record) || depth > MAX_DEPTH) {
    return record;
  }

  const restricted: Where = { ...(record as Where) };
  for (const [key, relation] of Object.entries(relations)) {
    const related = capitalize(relation.model);
    const where = await restrictionsOf(related, relation.output?.view);
    if (where && relation.output?.count) {
      delete restricted[`${key}Count`];
    }
    const value = restricted[key];
    if (value === undefined || value === null) {
      continue;
    }
    const visible = (item: unknown) =>
      !where ||
      (isPlainObject(item) && matchesWhere(item as Where, where) === true);
    const next = (item: unknown) =>
      restrict(related, item, restrictionsOf, depth + 1);

    if (Array.isArray(value)) {
      restricted[key] = await Promise.all(value.filter(visible).map(next));
    } else if (!isRelationArray(relation)) {
      restricted[key] = visible(value) ? await next(value) : null;
    }
  }
  return restricted;
}

/** The read restrictions of a model, through a view of it when given, for the current user, none when it has none. */
async function readRestrictions(
  model: string,
  view?: string
): Promise<Where | undefined> {
  const service = injectService(model as never, false) as
    | { inclusionRestrictions?: (view?: string) => Promise<Where> }
    | undefined;
  const where = await service?.inclusionRestrictions?.(view);
  return where && Object.keys(where).length > 0 ? where : undefined;
}
