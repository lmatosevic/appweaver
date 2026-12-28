import {
  ActionType,
  capitalize,
  isRelationOwner,
  ErrorCode,
  extractSchemaProperties,
  FileField,
  isArray,
  isObject,
  isPlainObject,
  isRelationArray,
  OutputType,
  RelationField,
  ResourceError,
  ResourceId,
  ResourceModel,
  SchemaNode,
  uncapitalize
} from '@appweaver/common';
import { injectModel, currentAuthUser } from '@appweaver/core';
import { liveInclusionFilter, RelationActions } from './delete-util';
import { matchesWhere } from './where-util';
import { operationIncludes, plainResourceId } from '../../utils/model-util';

/** Reads the restrictions of a related model for the current user, for the action a relation write takes on it. */
export type RelationTargetRestrictions = (
  modelName: string,
  view: string | undefined,
  action: 'query' | 'update' | 'delete'
) => Promise<Record<string, any> | undefined>;

/** The update and delete policy of a related model, applied to the records a relation write changes or deletes. */
export type RelatedChangePolicy = {
  /** Reads the restrictions of the related model for the current user, those of its `update` or `delete`. */
  restrictionsOf: RelationTargetRestrictions;
  /** Runs the access check of the related model on a stored record, throwing `RESOURCE_FORBIDDEN` when it refuses. */
  assertAccess: (
    modelName: string,
    view: string | undefined,
    action: 'update' | 'delete',
    record: Record<string, any>
  ) => Promise<void>;
  /** Returns the data of an inline update of a related record, as an update of the related model writes it. */
  updateDataOf: (
    modelName: string,
    view: string | undefined,
    id: ResourceId,
    data: Record<string, any>
  ) => Promise<Record<string, any>>;
};

/** Returns the data of a record of a related model created inline, as the create policy of that model writes it. */
export type RelatedCreateData = (
  modelName: string,
  data: Record<string, any>
) => Promise<Record<string, any>>;

/** Levels of a self referencing relation read when the relation configures no
 * `maxDepth`, i.e. the relation itself and nothing below it. */
const DEFAULT_RELATION_MAX_DEPTH = 1;

/**
 * Builds the Prisma `include` clause for the relation and file fields of a resource model. A field is included when
 * its configured output type allows it for the given action, or always when no action is specified, and the relations
 * configured with an output count contribute to the `_count` selection instead.
 *
 * @param {string} resourceName - The name of the model whose relations are included.
 * @param {ActionType} [action] - The action the inclusions are built for, matched against the configured output type
 * of every field. When omitted, all fields whose output type is not `none` are included.
 * @return {Object} The `include` clause mapping each included field to `true` or to its own nested `include` clause,
 * extended with a `_count` selection for the relations configured with an output count.
 */
export function mapRelationInclusions(
  resourceName: string,
  action?: ActionType
): Record<string, any> {
  const inclusion: Record<string, any> = {};

  const resourceModel = injectModel(resourceName);
  const relationConfig = resourceModel.config.relations;
  const fileConfig = resourceModel.config.files;

  const relationModelProps = extractSchemaProperties(
    resourceModel.relationsModel
  );
  const fileModelProps = extractSchemaProperties(resourceModel.filesModel);

  // Add relation and file fields to the inclusion map if the include type is
  // satisfied or the requested action is not specified. Also, add the count
  // aggregation actions for relations if configured.
  for (const key of Object.keys({
    ...relationModelProps,
    ...fileModelProps
  })) {
    const relationField: RelationField | FileField | undefined =
      relationConfig?.[key] || fileConfig?.[key];

    if (relationField?.output?.count) {
      inclusion._count = inclusion._count ?? { select: {} };
      // Soft deleted related records are not counted
      inclusion._count.select[key] =
        liveInclusionFilter((relationField as RelationField).model) ?? true;
    }

    // Check if the relation should be included based on the output type, and
    // the `read` option of the model, which names the relations and files too
    if (
      shouldIncludeRelation(relationField?.output?.type, action) &&
      operationIncludes(resourceModel.config.read, key)
    ) {
      inclusion[key] = buildNestedInclusion(
        relationField as RelationField,
        key,
        action
      );
    }
  }

  return inclusion;
}

/**
 * Maps the relation and file fields of a write payload to the Prisma nested write actions. Bare values are ids,
 * normalized to `{ id }` objects item by item first, then every item is classified: items with an id and additional
 * data become inline updates when the parent action is an update and inline updates are enabled for the relation, items
 * with only an id are connected, and items without an id are created inline or matched through a connect-or-create
 * when `input.uniqueKey` is configured. On an update action, the items of the current record the new value names
 * neither by id nor by unique key, as well as the relations set to null, are disconnected by id, or deleted when
 * `orphanRemoval` is configured.
 * Relations that were not loaded on the current record are left untouched.
 *
 * @param {string} resourceName - The name of the model the write payload belongs to.
 * @param {'create'|'update'} action - The write action the relation actions are mapped for. Inline updates and the
 * removal of the relations absent from the new value are only applied on an update action.
 * @param {Object} data - The sanitized write payload whose relation and file fields are mapped. The non-relation
 * fields are skipped, except for the null values of the array scalar fields, which are mapped to an empty array on an
 * update action and to undefined on a create action.
 * @param {Object} [currentData] - The currently stored record with its relations loaded, required on an update action
 * to determine which relations to disconnect or delete.
 * @return {RelationActions} The nested write clause per relation field, mapping each one to its `connect`, `create`,
 * `update`, `connectOrCreate`, `disconnect` and `delete` actions, or to undefined for the relations no action can be
 * applied to.
 * @throws {ResourceError} `RESOURCE_INVALID_RELATION` if an inline payload holds fields the related model does not
 * accept for its action, an inline create payload is missing required fields, a record with an id carries data the
 * relation cannot update inline, or the relation accepts no new records and an id was not provided.
 */
export function mapRelationActions(
  resourceName: string,
  action: 'create' | 'update',
  data: any,
  currentData?: any
): RelationActions {
  const relations: Record<string, any> = {};

  const resourceModel = injectModel(resourceName);
  const readModel = resourceModel.readModel;
  const relationsModel = resourceModel.relationsModel;
  const relationsConfig = resourceModel.config.relations;

  for (const key in data) {
    let value = data[key];

    const relationSchema = extractSchemaProperties(relationsModel, key);
    if (!relationSchema) {
      // Set empty array or undefined value for null array type fields
      if (value === null) {
        if (extractSchemaProperties(readModel, key)?.type === 'array') {
          relations[key] = action === 'update' ? [] : undefined;
        } else if (action === 'create') {
          relations[key] = undefined;
        }
      }

      // Skip mapping for non-relation fields
      continue;
    }

    const config: RelationField | undefined = relationsConfig?.[key];
    // The unique key is only used to match existing records for the
    // connect-or-create action; connect and inline update always use the id
    const uniqueKey = config?.input?.allowCreate
      ? config?.input?.uniqueKey || 'id'
      : 'id';
    const isArrayType = relationSchema.type === 'array';

    // Normalize array values to single values if a value type is not an array
    if (!isArrayType && isArray(value)) {
      value = value[0];
    }

    // Set null values to undefined value for create actions. On update action
    // they will be returned as disconnected relations.
    if (action === 'create' && value === null) {
      relations[key] = undefined;
      continue;
    }

    // Normalize the bare id values to id objects, item by item, since a list
    // mixes them with the inline records. A bare value is always an id, the
    // unique key matching only the inline creates
    if (isArrayType) {
      if (isArray(value)) {
        value = value.map((v: any) => (isPlainObject(v) ? v : { id: v }));
      }
    } else if (!isObject(value)) {
      // The loose object check keeps null values untouched, so they still map
      // to a disconnect action
      value = { id: value };
    }

    // Classify every relation input item into its relation write action:
    // items with an id and additional data become inline updates (on parent
    // update requests with inline updates enabled), items with only an id are
    // connected, and items without an id are created inline or matched with
    // connect-or-create, both of which require `allowCreate`
    if (value) {
      const items: any[] = isArrayType && isArray(value) ? value : [value];
      const createdBy = createdByConnect(config?.model ?? resourceName);

      const actions: Record<string, any[]> = {
        connect: [],
        update: [],
        create: [],
        connectOrCreate: []
      };

      for (const item of items) {
        if (!isPlainObject(item)) {
          continue;
        }

        if (item.id !== undefined && item.id !== null) {
          const { id, ...updateData } = item;
          const fields = Object.keys(updateData);
          if (fields.length === 0) {
            actions.connect.push({ id });
            continue;
          }

          // The database updates relations only within an update action
          if (action !== 'update' || !config?.input?.allowUpdate) {
            throw new ResourceError(
              ErrorCode.ResourceInvalidRelation,
              `${resourceName} relation '${key}' does not accept inline updates, an existing record is connected by its id only`,
              { model: resourceName, relation: key, unknownFields: fields }
            );
          }
          assertKnownFields(
            resourceName,
            key,
            unknownRelationFields(config?.model, 'update', updateData)
          );
          actions.update.push({ where: { id }, data: updateData });
        } else if (!config?.input?.allowCreate) {
          // Without inline creation the related record must already exist,
          // so it is created through its own endpoint first
          throw new ResourceError(
            ErrorCode.ResourceInvalidRelation,
            `${resourceName} relation '${key}' does not accept new records, an id is required`,
            { model: resourceName, relation: key }
          );
        } else {
          // A null id marks no existing record, it is not part of the data
          const { id: _id, ...createData } = item;
          assertKnownFields(
            resourceName,
            key,
            unknownRelationFields(config?.model, 'create', createData)
          );
          const missingFields = missingRelationFields(
            config?.model,
            createData
          );
          if (missingFields.length > 0) {
            throw new ResourceError(
              ErrorCode.ResourceInvalidRelation,
              `${resourceName} relation '${key}' is missing required fields: ${missingFields.join(', ')}`,
              { model: resourceName, relation: key, missingFields }
            );
          }

          // A unique key matches an existing record before a new one is created
          if (config?.input?.uniqueKey) {
            actions.connectOrCreate.push({
              where: { [uniqueKey]: item[uniqueKey] },
              create: { ...createData, createdBy }
            });
          } else {
            actions.create.push({ ...createData, createdBy });
          }
        }
      }

      const relationActions: Record<string, unknown> = {};
      for (const [actionName, actionItems] of Object.entries(actions)) {
        if (actionItems.length > 0) {
          relationActions[actionName] = isArrayType
            ? actionItems
            : actionItems[0];
        }
      }

      // An empty list maps to no action, rather than leaving the raw list in
      // the write data, where the database rejects it
      relations[key] =
        Object.keys(relationActions).length > 0 ? relationActions : undefined;
    }

    // Map relation disconnects if keys are no longer present or the new
    // value is null. Delete relations if orphanRemoval is set to true.
    // Relations that are not set on the current resource are left untouched,
    // so no relation action is applied for them.
    if (action === 'update') {
      const currentValue = currentData[key];
      const removalMethod = config?.orphanRemoval ? 'delete' : 'disconnect';
      if (currentValue && isArrayType) {
        // A current record stays when the new value names it by its id, or by
        // its unique key in an inline create matching it
        const kept = (record: any) =>
          (value ?? []).some(
            (v: any) =>
              (v.id !== undefined &&
                v.id !== null &&
                v.id === plainResourceId(record.id)) ||
              (uniqueKey !== 'id' &&
                v[uniqueKey] !== undefined &&
                v[uniqueKey] === record[uniqueKey])
          );
        const currentValueKeys = currentValue
          .filter((record: any) => !kept(record))
          .map((record: any) => ({ id: record.id }));
        if (currentValueKeys.length > 0) {
          relations[key] = {
            [removalMethod]: currentValueKeys,
            ...(relations[key] ?? {})
          };
        }
      } else if (currentValue && value === null) {
        relations[key] = {
          [removalMethod]: { id: currentValue.id },
          ...(relations[key] ?? {})
        };
      } else if (currentValue === undefined) {
        // The relation was not loaded on the current record, so no relation
        // action can be applied safely
        relations[key] = undefined;
      }
    }
  }

  return relations;
}

/**
 * Rejects the relation writes linking related records the policies of their model hide from the current user, so a
 * write cannot link a record its own reads never return, nor tell such a record from a missing one. A connect, or a
 * connect-or-create matching an existing record by its unique key, needs the related record to match the `query`
 * restrictions of its model, or those of its `update` when the connect-or-create sets the foreign key of the related
 * record. A record the current record already holds stays connected unchecked. Every target is checked by the
 * database, with one count per relation and action at most, and a related model without restrictions is not queried.
 * The inline updates, disconnects and deletes, and the connects setting the foreign key of the related record, are
 * checked by {@link applyRelatedChangePolicies}.
 *
 * @param {Function} delegateOf - Returns the model delegate of a model key, of the client the write runs with.
 * @param {string} resourceName - The name of the model the write payload belongs to.
 * @param {RelationActions} relationActions - The mapped relation write actions.
 * @param {RelationTargetRestrictions} restrictionsOf - Reads the restrictions of a related model for an action.
 * @param {Object} [currentData] - The stored record with its relations loaded, on an update.
 * @return {Promise<void>} Resolves when every target is accessible.
 * @throws {ResourceError} `RESOURCE_INVALID_RELATION` if a target does not exist or is hidden from the current user,
 * the same error for both.
 */
export async function assertAccessibleRelationTargets(
  delegateOf: (modelKey: string) => any,
  resourceName: string,
  relationActions: RelationActions,
  restrictionsOf: RelationTargetRestrictions,
  currentData?: Record<string, any>
): Promise<void> {
  const relations = injectModel(resourceName, false)?.config?.relations ?? {};

  for (const [key, actions] of Object.entries(relationActions)) {
    const relation = relations[key];
    if (!actions || !relation) {
      continue;
    }
    const related = capitalize(relation.model);
    const delegate = delegateOf(uncapitalize(related));
    const connectAction = writesRelatedKey(relation) ? 'update' : 'query';
    const restrictions = async () => {
      const where = await restrictionsOf(
        related,
        relation.output?.view,
        connectAction
      );
      return where && Object.keys(where).length > 0 ? where : undefined;
    };
    const reject = () => {
      throw new ResourceError(
        ErrorCode.ResourceInvalidRelation,
        `${resourceName} relation '${key}' references a ${related} record that does not exist`,
        { model: resourceName, relation: key }
      );
    };

    // The records named by id: every one must match the restrictions
    const ids =
      connectAction === 'query' ? newConnects(actions, currentData?.[key]) : [];
    const visible = ids.length > 0 ? await restrictions() : undefined;
    if (visible) {
      const count = await delegate.count({
        where: { AND: [{ id: { in: ids } }, visible] }
      });
      if (count < ids.length) {
        reject();
      }
    }

    // The records matched by a unique key: an existing one must match them, a missing one is created
    const matches = listOf(actions.connectOrCreate).map((item) => item.where);
    const where = matches.length > 0 ? await restrictions() : undefined;
    if (where) {
      const [existing, accessible] = await Promise.all([
        delegate.count({ where: { OR: matches } }),
        delegate.count({ where: { AND: [{ OR: matches }, where] } })
      ]);
      if (accessible < existing) {
        reject();
      }
    }
  }
}

/**
 * Applies the update and delete policies of the related models to the records a relation write changes, as an update
 * or a delete through the service of that model applies them, so a write cannot change, detach or delete a related
 * record its user may not. An inline update, and a connect or a disconnect writing the foreign key of the related
 * record (the list side of a one-to-many relation, the side of a one-to-one relation without the key), need the record
 * to match the `update` restrictions of its model and to pass its access check of an `update`. The data of an inline
 * update is merged with its write restrictions, which may refuse a connect by throwing but have no data of it to
 * restrict. An orphan the write deletes (`orphanRemoval`) needs the `delete` restrictions and access check. The
 * disconnect of a many-to-many relation, or of the side holding the key, changes no related record and is not checked,
 * nor is a connect of a record the current record already holds. The held records are matched in memory, the database
 * counting at most once per relation and action the ones whose restrictions only it can match, and the others are read
 * in one query.
 *
 * @param {Function} delegateOf - Returns the model delegate of a model key, of the client the write runs with.
 * @param {string} resourceName - The name of the model the write payload belongs to.
 * @param {RelationActions} relationActions - The mapped relation write actions, whose inline updates are replaced.
 * @param {RelatedChangePolicy} policy - The policy of the related models.
 * @param {Object} [currentData] - The stored record with its relations loaded, on an update.
 * @return {Promise<void>} Resolves when every changed record is allowed.
 * @throws {ResourceError} `RESOURCE_INVALID_RELATION` if a record does not exist or the restrictions hide it, and
 * `RESOURCE_FORBIDDEN` from the policy if the access check of a related model refuses the change.
 */
export async function applyRelatedChangePolicies(
  delegateOf: (modelKey: string) => any,
  resourceName: string,
  relationActions: RelationActions,
  policy: RelatedChangePolicy,
  currentData?: Record<string, any>
): Promise<void> {
  const relations = injectModel(resourceName, false)?.config?.relations ?? {};

  for (const [key, actions] of Object.entries(relationActions)) {
    const relation = relations[key];
    if (!actions || !relation) {
      continue;
    }
    const related = capitalize(relation.model);
    const view = relation.output?.view;
    const delegate = delegateOf(uncapitalize(related));
    const writesKey = writesRelatedKey(relation);
    const connects = writesKey ? newConnects(actions, currentData?.[key]) : [];
    const byAction: Record<'update' | 'delete', ResourceId[]> = {
      update: [
        ...listOf(actions.update).map((item) => item.where.id),
        ...(writesKey ? listOf(actions.disconnect).map((item) => item.id) : []),
        ...connects
      ],
      delete: listOf(actions.delete).map((item) => item.id)
    };

    for (const action of ['update', 'delete'] as const) {
      const ids = [...new Set(byAction[action])];
      if (ids.length === 0) {
        continue;
      }
      const records = await accessibleRecords(
        delegate,
        ids,
        await policy.restrictionsOf(related, view, action),
        currentData?.[key]
      );
      if (!records) {
        throw new ResourceError(
          ErrorCode.ResourceInvalidRelation,
          `${resourceName} relation '${key}' references a ${related} record that does not exist`,
          { model: resourceName, relation: key }
        );
      }
      await Promise.all(
        records.map((record) =>
          policy.assertAccess(related, view, action, record)
        )
      );
    }

    // A connect-or-create matching an existing record moves it as a connect does
    const matches = writesKey
      ? listOf(actions.connectOrCreate).map((item) => item.where)
      : [];
    if (matches.length > 0) {
      const held = heldIds(currentData?.[key]);
      const existing: Record<string, any>[] = await delegate.findMany({
        where: { OR: matches }
      });
      const moved = existing.filter(({ id }) => !held.has(String(id)));
      await Promise.all(
        moved.map((record) =>
          policy.assertAccess(related, view, 'update', record)
        )
      );
      connects.push(...moved.map(({ id }) => plainResourceId(id)));
    }

    // The write restrictions of the related model may refuse the change by throwing
    await Promise.all(
      connects.map((id) => policy.updateDataOf(related, view, id, {}))
    );

    if (actions.update !== undefined) {
      const withPolicy = async (item: Record<string, any>) => ({
        ...item,
        data: await policy.updateDataOf(related, view, item.where.id, item.data)
      });
      actions.update = isArray(actions.update)
        ? await Promise.all(actions.update.map(withPolicy))
        : await withPolicy(actions.update);
    }
  }
}

/**
 * Applies the create policy of the related model to the records a relation write creates inline, a create or the
 * create of a connect-or-create, as a create through the service of that model applies it: its write restrictions are
 * merged into the data of each record, and its access check of a `create` refuses the write. The create of a
 * connect-or-create is checked even when it matches an existing record, which never knows beforehand.
 *
 * @param {string} resourceName - The name of the model the write payload belongs to.
 * @param {RelationActions} relationActions - The mapped relation write actions, whose created records are replaced.
 * @param {RelatedCreateData} createDataOf - Returns the data of a record of a related model, or throws when its policy
 * refuses to create it.
 * @return {Promise<void>} Resolves when the policy of every created record is applied.
 * @throws {ResourceError} `RESOURCE_FORBIDDEN` from `createDataOf`, if the access check of a related model refuses a
 * create.
 */
export async function applyRelatedCreatePolicies(
  resourceName: string,
  relationActions: RelationActions,
  createDataOf: RelatedCreateData
): Promise<void> {
  const relations = injectModel(resourceName, false)?.config?.relations ?? {};

  for (const [key, actions] of Object.entries(relationActions)) {
    const relation = relations[key];
    if (!actions || !relation) {
      continue;
    }
    const related = capitalize(relation.model);
    // The audit relation is the one of the current user, never a policy's
    const prepare = async ({ createdBy, ...data }: Record<string, any>) => ({
      ...(await createDataOf(related, data)),
      createdBy
    });
    const each = async <T>(value: T | T[], map: (item: T) => Promise<T>) =>
      isArray(value) ? Promise.all(value.map(map)) : map(value);

    if (actions.create !== undefined) {
      actions.create = await each(actions.create, prepare);
    }
    if (actions.connectOrCreate !== undefined) {
      actions.connectOrCreate = await each(
        actions.connectOrCreate,
        async (item: Record<string, any>) => ({
          ...item,
          create: await prepare(item.create)
        })
      );
    }
  }
}

/** Whether a relation write sets or clears the foreign key of the related record, which changes that record. */
function writesRelatedKey(relation: RelationField): boolean {
  return relation.type !== 'manyToMany' && !isRelationOwner(relation);
}

/** The ids of the connected records the current record does not hold yet. */
function newConnects(
  actions: Record<string, any>,
  current: unknown
): ResourceId[] {
  const held = heldIds(current);
  return [
    ...new Set<ResourceId>(
      listOf(actions.connect)
        .map((item) => item.id)
        .filter((id) => !held.has(String(id)))
    )
  ];
}

/** The ids of the related records the current record holds, as text. */
function heldIds(current: unknown): Set<string> {
  return new Set(listOf(current).map((record) => String(record?.id)));
}

/** Wraps a single relation action value into a list. */
function listOf(value: any): any[] {
  return value === undefined ? [] : isArray(value) ? value : [value];
}

/**
 * Reads the stored records of the given ids that match the restrictions: the ones the current record holds matched in
 * memory, the database counting those whose restrictions only it can match, and the others read in one query.
 *
 * @return {Promise<Object[] | undefined>} The records, or undefined when one is missing or the restrictions hide it.
 */
async function accessibleRecords(
  delegate: any,
  ids: ResourceId[],
  restrictions: Record<string, any> | undefined,
  held: unknown
): Promise<Record<string, any>[] | undefined> {
  const where =
    restrictions && Object.keys(restrictions).length > 0
      ? restrictions
      : undefined;
  const heldById = new Map(
    listOf(held)
      .filter(isPlainObject)
      .map((record) => [String(record.id), record as Record<string, any>])
  );
  const records: Record<string, any>[] = [];
  const unmatched: ResourceId[] = [];
  const missing: ResourceId[] = [];

  for (const id of ids) {
    const record = heldById.get(String(id));
    if (!record) {
      missing.push(id);
      continue;
    }
    const matched = matchesWhere(record, where);
    if (matched === false) {
      return undefined;
    }
    if (matched === undefined) {
      unmatched.push(id);
    }
    records.push(record);
  }

  if (unmatched.length > 0) {
    const count = await delegate.count({
      where: { AND: [{ id: { in: unmatched } }, where] }
    });
    if (count < unmatched.length) {
      return undefined;
    }
  }
  if (missing.length > 0) {
    const read: Record<string, any>[] = await delegate.findMany({
      where: where
        ? { AND: [{ id: { in: missing } }, where] }
        : { id: { in: missing } }
    });
    if ((read?.length ?? 0) < missing.length) {
      return undefined;
    }
    records.push(...read);
  }
  return records;
}

/**
 * Lists the fields of an inline relation payload the related model does not accept for the given action, so a payload
 * written through a service call is rejected the same way the request validation rejects it.
 *
 * @param {string} [resourceName] - The name of the related model whose field restrictions are applied. When omitted,
 * no fields are reported.
 * @param {'create'|'update'} action - The write action the payload is checked for, selecting either the relation
 * create or the relation update model of the related resource.
 * @param {Object} data - The inline relation payload to check, without its `id` field.
 * @return {string[]} The names of the payload fields the related model does not accept for the action, or an empty
 * list if the related model declares no fields for it.
 */
export function unknownRelationFields(
  resourceName: string | undefined,
  action: 'create' | 'update',
  data: any
): string[] {
  const resourceModel = resourceName
    ? injectModel(resourceName, false)
    : undefined;

  const writeModel =
    action === 'create'
      ? resourceModel?.relationCreateModel
      : resourceModel?.relationUpdateModel;

  const properties = extractSchemaProperties(writeModel);
  if (!properties) {
    return [];
  }

  return Object.keys(data).filter((name) => !(name in properties));
}

/**
 * Lists the fields the related model requires on creation that the given inline relation payload does not provide.
 *
 * @param {string} [resourceName] - The name of the related model whose required fields are checked. When omitted, no
 * fields are reported as missing.
 * @param {Object} data - The inline relation payload to check.
 * @return {string[]} The names of the fields the related model requires on creation that the payload leaves
 * undefined, or an empty list if the related model declares no create schema.
 */
export function missingRelationFields(
  resourceName: string | undefined,
  data: any
): string[] {
  const resourceModel = resourceName
    ? injectModel(resourceName, false)
    : undefined;

  const createModel = resourceModel?.relationCreateModel as
    | SchemaNode
    | undefined;
  if (!createModel) {
    return [];
  }

  const schema = createModel['$ref']
    ? createModel['$defs']?.[createModel['$ref']]
    : createModel;

  return (schema?.required ?? []).filter(
    (name: string) => data[name] === undefined
  );
}

/**
 * Builds the connect action for the `createdBy` audit relation of a resource, pointing at the currently authenticated
 * user. Returns undefined when the model does not audit the `createdById` field or when no user is authenticated.
 *
 * @param {string} resourceName - The name of the model the audit relation is built for.
 * @return {{connect: {id: ResourceId}}|undefined} The connect action pointing at the id of the currently authenticated
 * user, or undefined if the model does not audit the `createdById` field or no user is authenticated.
 */
export function createdByConnect(
  resourceName: string
): { connect: { id: ResourceId } } | undefined {
  const resourceModel = injectModel(resourceName, false);
  if (resourceModel?.config.audit?.createdById === false) {
    return undefined;
  }

  const currentUser = currentAuthUser();
  return currentUser
    ? {
        connect: {
          id: currentUser.id
        }
      }
    : undefined;
}

/**
 * Resolves the inclusion value of a single relation field, walking both the levels a self referencing relation
 * repeats itself for and the nested includes it configures. Returns `true` when the relation reads no further than
 * itself for the given action, or a nested `include` clause otherwise.
 *
 * A relation whose related model holds the same relation again points back at its own model, so it repeats itself
 * down the tree up to its configured `output.maxDepth`, letting a category carry its ancestors without every level
 * being spelled out. An `output.include` entry naming that same relation configures the level itself and replaces
 * the repetition.
 *
 * @param {RelationField} relationField - The configuration of the relation whose inclusion value is resolved, read
 * from its `output.include` and `output.maxDepth` properties.
 * @param {string} key - The field name the relation is declared under, matched against the related model to detect a
 * relation pointing back at its own model.
 * @param {ActionType} [action] - The action the inclusions are built for, matched against the configured output type
 * of every nested relation.
 * @param {number} [depth=1] - The level of the relation being resolved, counting the relation itself as the first.
 * @return {boolean|Object} True if the relation reads no further than itself, or its nested `include` clause, and
 * for a list relation of a soft deleted model, the `where` clause skipping the deleted records.
 */
function buildNestedInclusion(
  relationField: RelationField,
  key: string,
  action?: ActionType,
  depth: number = 1
): boolean | { include?: Record<string, any>; where?: Record<string, any> } {
  const nestedIncludeConfig = relationField?.output?.include;
  const nestedInclusion: Record<string, any> = {};

  // A file field carries no related model, so it reads no further than itself
  const relatedModel = relationField?.model
    ? injectModel(capitalize(relationField.model), false)
    : undefined;

  const selfRelation = selfReferencingRelation(relatedModel, key);
  const maxDepth =
    relationField?.output?.maxDepth ?? DEFAULT_RELATION_MAX_DEPTH;

  if (selfRelation && depth < maxDepth && !nestedIncludeConfig?.[key]) {
    nestedInclusion[key] = buildNestedInclusion(
      { ...selfRelation, output: relationField.output },
      key,
      action,
      depth + 1
    );
  }

  for (const [nestedKey, nestedOutput] of Object.entries(
    nestedIncludeConfig ?? {}
  )) {
    // Check if the nested relation should be included
    if (!shouldIncludeRelation(nestedOutput?.type, action)) {
      continue;
    }

    // The related model carries the field the nested include names, so each
    // level is resolved against the model it actually belongs to
    const nestedRelation =
      relatedModel?.config?.relations?.[nestedKey] ??
      relatedModel?.config?.files?.[nestedKey];

    nestedInclusion[nestedKey] = buildNestedInclusion(
      { ...nestedRelation, output: nestedOutput } as RelationField,
      nestedKey,
      action
    );
  }

  // A list relation reads only the related records that are not soft deleted,
  // while a single relation is cleared of them after it is read
  const liveFilter =
    relatedModel && isRelationArray(relationField)
      ? liveInclusionFilter(relatedModel.name)
      : undefined;

  const hasNested = Object.keys(nestedInclusion).length > 0;
  if (!hasNested && !liveFilter) {
    return true;
  }

  return {
    ...(liveFilter ?? {}),
    ...(hasNested ? { include: nestedInclusion } : {})
  };
}

/**
 * Reads the relation a related model holds under the given field name, when it points back at that same model. It is
 * the relation a self referencing field repeats itself through, i.e. the `parent` of the parent of a category.
 *
 * @param {ResourceModel} [model] - The related model the field is looked up on.
 * @param {string} key - The field name of the relation.
 * @return {RelationField | undefined} The relation of the model under that name when it references the model itself,
 * undefined otherwise.
 */
function selfReferencingRelation(
  model?: ResourceModel,
  key?: string
): RelationField | undefined {
  const relation = key ? model?.config?.relations?.[key] : undefined;
  return relation && capitalize(relation.model) === model?.name
    ? relation
    : undefined;
}

/**
 * Decides whether a relation with the given configured output type is included for the given action. The `none` type
 * is never included, the `single` type is excluded from the query action, and the `multiple` type is only included on
 * the query action or when no action is specified.
 *
 * @param {OutputType} [outputType] - The configured output type of the relation. When omitted, the relation is
 * included for every action.
 * @param {ActionType} [action] - The action the relation would be included for. When omitted, every output type
 * except `none` is included.
 * @return {boolean} True if the relation should be included, false otherwise.
 */
function shouldIncludeRelation(
  outputType?: OutputType,
  action?: ActionType
): boolean {
  if (outputType === 'none') {
    return false;
  }
  if (outputType === 'single' && action === 'query') {
    return false;
  }
  return !(outputType === 'multiple' && action && action !== 'query');
}

function assertKnownFields(
  resourceName: string,
  relation: string,
  unknownFields: string[]
): void {
  if (unknownFields.length > 0) {
    throw new ResourceError(
      ErrorCode.ResourceInvalidRelation,
      `${resourceName} relation '${relation}' does not accept the fields: ${unknownFields.join(', ')}`,
      { model: resourceName, relation, unknownFields }
    );
  }
}
