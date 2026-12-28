import {
  ActionType,
  AggregateOptions,
  AggregateResponse,
  AggregateSelect,
  AggregateSelected,
  BulkItem,
  CONFIG,
  ConfigurationError,
  countFieldName,
  createLogger,
  Database,
  DatabaseType,
  defaultScalarValue,
  distanceFieldName,
  ErrorCode,
  Events,
  extractResourceName,
  extractSchemaProperties,
  hasSoftDelete,
  IResourceService,
  isAppweaverError,
  isArray,
  isPlainObject,
  QueryFilter,
  QueryOptions,
  QueryResponse,
  QuerySort,
  removeUndefined,
  resolveDatabaseType,
  Resource,
  RESOURCE_NAME,
  ResourceClient,
  ResourceData,
  ResourceError,
  ResourceEvent,
  ResourceId,
  uncapitalize,
  WriteOptions
} from '@appweaver/common';
import { resourceConfig } from './resource-config';
import {
  currentAuthUser,
  inject,
  injectModel,
  injectPolicy,
  injectService,
  CacheService,
  TimeSeriesService
} from '@appweaver/core';
import { arePoliciesSkipped } from '../utils/policy-util';
import {
  hideRestrictedRelations,
  InclusionRestrictions,
  restrictInclusions,
  restrictRelationFilters
} from './utils/inclusion-util';
import { liveRecordFilter, plainResourceId } from '../utils/model-util';
import { projectReadRecord } from '../utils/virtual-util';
import { PrismaDatabase } from '../database/prisma-database';
import { toDatabaseError } from '../database/database-error';
import { databaseConfig } from '../database/database-config';
import { postgresSchema } from '../utils/schema-util';
import type { Sql } from '@prisma/client/runtime/client';
import { FileService } from '../storage/file-service';
import {
  AffectedRecords,
  assertLiveRelationTargets,
  cascadedRecords,
  DeletedRecords,
  mergeAffectedRecords,
  RelationActions,
  removeOrphans,
  retainDeletedFiles,
  softDeleteCascade,
  softDeleteData
} from './utils/delete-util';
import {
  AggregationOperations,
  AggregationRange,
  aggregationRecordCount,
  buildAggregationPeriods,
  checkAggregationDateField,
  mapAggregationResult,
  mapAggregationSelect,
  parseAggregateDate,
  parseAggregateInterval,
  readAggregationBoundaries,
  truncateToUnit
} from './utils/aggregate-util';
import { assertVersion } from './utils/version-util';
import { isTruncatedTextSearch } from '../search/full-text-service';
import { callModel, currentView, runInView, viewPolicy } from './view-scope';
import {
  hasTenantAccess,
  inRecordTenant,
  isTenantScoped,
  tenantRelationAction,
  tenantRestriction,
  tenantWriteData
} from '../tenancy/tenant-scope';
import { readModelOf } from './schemas/view-util';
import {
  aggregateDialect,
  aggregateStatement,
  ColumnTypes,
  compileWhere,
  mapAggregateRow,
  PERIOD,
  PeriodResult
} from './utils/aggregate-sql-util';
import {
  applyRelatedChangePolicies,
  applyRelatedCreatePolicies,
  assertAccessibleRelationTargets,
  createdByConnect,
  mapRelationActions,
  mapRelationInclusions,
  RelatedChangePolicy
} from './utils/relation-util';
import {
  decodeCursor,
  pageCursors,
  queryFingerprint
} from './utils/cursor-util';
import { assertFilterComplexity, mapQueryFilter } from './utils/filter-util';
import { mapStableSortValues, sortEntries } from './utils/sort-util';
import { matchesWhere } from './utils/where-util';
import { SpatialDistances, SpatialService } from '../spatial/spatial-service';
import { AuditService } from '../audit/audit-service';

const logger = createLogger('resource');

/** The hooks of a service run before a write, once the policies of its model allow it. */
export type WriteHooks = {
  beforeCreate?: (data: any) => unknown;
  beforeUpdate?: (id: ResourceId, data: any) => unknown;
  beforeDelete?: (id: ResourceId) => unknown;
};

export abstract class ResourceService<
  ReadOne = Resource,
  ReadMany = Resource,
  Create = ResourceData<Resource>,
  Update = Partial<ResourceData<Resource>>,
  Query = QueryFilter<ReadOne>,
  Replace = Create
> implements IResourceService<
  ReadOne,
  ReadMany,
  Create,
  Update,
  Query,
  Replace
> {
  declare [RESOURCE_NAME]?: string;
  declare [CONFIG]?: unknown;

  /** @internal */
  private readonly _db = inject<PrismaDatabase>(Database as any);
  /** @internal */
  private readonly _events = inject(Events);
  /** @internal */
  private readonly _cacheService = inject(CacheService, false);
  /** @internal */
  private readonly _modelKey: string;

  /**
   * Creates the service for the given resource model and resolves its database
   * client from the Prisma client instance.
   *
   * @param {string} modelName The resource model name this service operates on,
   * as defined by its model file (i.e. `User`, `Post`).
   * @throws An error if no database client exists for the provided model name.
   */
  constructor(public readonly modelName: string) {
    this._modelKey = uncapitalize(modelName);
    if (!this._client) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `ResourceService initialized with invalid model name: ${modelName}. The database client has no such model: run "weaver generate" and a migration after adding a model or enabling a module that brings one`
      );
    }
  }

  /**
   * The underlying Prisma model delegate for this resource, useful for
   * executing custom database operations that the service methods do not cover.
   *
   * @return {ResourceClient} The resource client of the model this service was
   * created for, bound to the current transaction (see `runTransaction`).
   */
  public get client(): ResourceClient {
    return this._client;
  }

  /**
   * Finds a single resource by its id, applying the read restrictions and the
   * access check of this service, and including all relation and file fields
   * configured for output on the find action. A resource event is emitted after
   * a successful lookup.
   *
   * @param {ResourceId} id The id of the resource to find.
   * @return {Promise<Object>} The found resource with its virtual fields and
   * relation counts projected.
   * @throws {@link ResourceError} `RESOURCE_NOT_FOUND` if the resource does not
   * exist or is filtered out by the read restrictions, `RESOURCE_FORBIDDEN` if
   * the access check denies it, and a {@link DatabaseError} on a database error.
   */
  public async find(id: ResourceId): Promise<ReadOne> {
    const projected = await this.findAs('find', id);
    this._events.emitResourceEvent(this._client.name, 'find', {
      current: projected
    });

    return projected;
  }

  /**
   * Finds a resource the current user may update, applying the read
   * restrictions and the access check of an `update` in place of those of a
   * `find`, i.e. before writing or deleting the files of the resource. No
   * resource event is emitted.
   *
   * @param {ResourceId} id The id of the resource to find.
   * @return {Promise<Object>} The found resource, projected like by
   * {@link ResourceService.find}.
   * @throws {@link ResourceError} `RESOURCE_NOT_FOUND` if the resource does not
   * exist or is filtered out by the read restrictions of an update,
   * `RESOURCE_FORBIDDEN` if the access check of an update denies it, and a
   * {@link DatabaseError} on a database error.
   */
  public async findForUpdate(id: ResourceId): Promise<ReadOne> {
    return this.findAs('update', id);
  }

  /**
   * Queries a page of resources matching the provided filter. The filter is
   * mapped to a database query, combined with the optional `searchText` full
   * text search query and the read restrictions of this service, and executed
   * together with the total count in a single transaction. A resource event is
   * emitted after a successful query.
   *
   * @param {QueryOptions} [options] The query options:
   * - `filter` The query filter object, supporting the logical (`_and`, `_or`,
   *   `_not`, `_nor`), comparison (`_eq`, `_ne`, `_gt`, `_gte`, `_lt`, `_lte`,
   *   `_in`, `_nin`, `_between`, `_like`, `_ilike`, `_starts`, `_ends`,
   *   `_contains`, `_exists`), list (`_has`, `_hasSome`, `_hasEvery`,
   *   `_isEmpty`), relation (`_some`, `_every`, `_none`), and spatial field
   *   (`_near`, `_within`, `_withinBox`, `_intersects`) operators, as well as
   *   plain field values. Its `searchText` property, if present, is passed to
   *   {@link ResourceService.textSearchQuery} instead of being matched as a
   *   field.
   * - `page` The one-based page number of results to return, ignored when a
   *   cursor is given (default: `1`).
   * - `size` The maximum number of results per page (default: `50`).
   * - `sort` The fields to sort by, either as a comma-separated list where a
   *   field prefixed with `-` is sorted in descending order (i.e.
   *   `-createdAt,id`), or as an object of field directions (i.e.
   *   `{ createdAt: 'desc', id: 'asc' }`). Both forms support the fields of the
   *   included to-one relations, given with a dot notation (`author.createdAt`)
   *   or as a nested object (`{ author: { createdAt: 'desc' } }`) (default:
   *   `-createdAt`). A spatial field, alone, sorts by the distance from the point
   *   of its `_near` filter.
   * - `cursor` The cursor of the page to return, as issued in the `nextCursor`
   *   or `prevCursor` of an earlier response, which also carries the direction
   *   the page runs in. Takes precedence over `page`.
   * - `totalCount` Whether to count the matching resources, which costs a scan
   *   of them, up to `resource.countLimit` (default: `false`).
   * @return {Promise<QueryResponse<Object>>} The paged query response containing
   * the returned resources, the count of the returned items, the cursors of the
   * adjacent pages, and the total count unless it was opted out of. A resource
   * matched by the `_near` filter of a spatial field carries its distance in meters
   * as `<field>Distance`.
   * @throws {@link ResourceError} `RESOURCE_INVALID_SORT` if the sort input names
   * a field that cannot be sorted by, `RESOURCE_INVALID_CURSOR` if the cursor
   * was issued for another filter or sort order, a {@link SpatialError} on an
   * invalid spatial field filter, and a {@link DatabaseError} on a database error.
   */
  public async query(
    options: QueryOptions<ReadMany, Query> = {}
  ): Promise<QueryResponse<ReadMany>> {
    const {
      filter = {} as Query,
      page = 1,
      size = 50,
      sort = '-createdAt',
      cursor,
      totalCount = false
    } = options;

    // The sort a call gives is limited to the fields of its view, the default one is the service's own
    const sortView =
      options.sort === undefined ? undefined : currentView(this._client.name);
    const distanceSort = this.distanceSort(sort, sortView);
    if (distanceSort) {
      return this.queryByDistance(distanceSort, options);
    }

    const distances: SpatialDistances = new Map();
    const query = await this.queryConditions('query', filter, distances);
    const inclusions = await this.relationInclusions('query');
    const includeRelations = inclusions.include;
    const orderBy = mapStableSortValues(
      sort,
      this._client.name,
      'query',
      sortView
    );

    // Binding to the mapped query rather than the filter also invalidates a
    // cursor on a changed text search or read restriction
    const fingerprint = queryFingerprint(this._client.name, query, orderBy);
    const decodedCursor = decodeCursor(cursor, fingerprint);
    if (!decodedCursor) {
      this.checkOffset((page - 1) * size);
    }

    // One record past the page tells whether a further page exists
    const backward = decodedCursor?.backward === true;
    const take = size > 0 ? size + 1 : 0;

    const findMany = this._client.findMany({
      where: { ...query },
      include: includeRelations,
      // A cursor skips the record it addresses, an offset the pages before it
      cursor: decodedCursor ? { id: decodedCursor.id } : undefined,
      skip: decodedCursor ? 1 : (page - 1) * size,
      take: backward ? -take : take,
      orderBy
    });

    const countLimit = resourceConfig.COUNT_LIMIT;
    let resources: ReadMany[];
    let count: number | undefined;
    try {
      if (totalCount) {
        // One record past the limit tells whether the count stopped at it. On
        // SQLite in the order of the page, whose index lets it stop at the
        // limit where the implicit order by id reads every match and sorts
        // them; elsewhere by id, along the primary key, since a sort without
        // an index would order every match
        const ordered =
          resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL) ===
          DatabaseType.Sqlite;
        [resources, count] = await this._db.client().$transaction([
          findMany,
          this._client.count({
            where: { ...query },
            take: countLimit + 1,
            ...(ordered ? { orderBy } : {})
          })
        ]);
      } else {
        resources = await findMany;
      }
    } catch (e) {
      throw this.databaseError(e);
    }

    // The over-fetched record leads a backward page and trails a forward one
    const hasMore = resources.length > size;
    if (hasMore) {
      resources = backward
        ? resources.slice(resources.length - size)
        : resources.slice(0, size);
    }

    // The page a cursor was followed from always exists
    const hasNext = backward || hasMore;
    const hasPrev = backward ? hasMore : !!decodedCursor || page > 1;

    setDistances(resources, distances);
    const items = (await this.hideRestricted(resources, inclusions)).map(
      (resource) => this.projectResource(resource)
    );
    this._events.emitResourceEvent(this._client.name, 'query', {
      current: items
    });

    return {
      resultCount: resources.length,
      ...boundedCount(count, countLimit, query.AND.some(isTruncatedTextSearch)),
      ...pageCursors(resources, fingerprint, hasNext, hasPrev),
      items
    };
  }

  /**
   * Finds the first resource matching the provided filter, applying the read
   * restrictions of the query action and the access check of the find action,
   * and including the relation and file fields configured for output on the
   * find action. A resource event of the find action is emitted when a resource
   * matches.
   *
   * @param {Object} [filter] The query filter object, mapped the same way as in
   * {@link ResourceService.query}.
   * @param {QuerySort} [sort] The fields to sort the matching resources by, of
   * which the first one is returned, in the same form as in
   * {@link ResourceService.query} (default: `-createdAt`).
   * @return {Promise<Object|null>} The first matching resource with its virtual
   * fields and relation counts projected, or null when none matches.
   * @throws {@link ResourceError} `RESOURCE_FORBIDDEN` if the access check denies
   * the matching resource, `RESOURCE_INVALID_SORT` if the sort input names a
   * field that cannot be sorted by, and a {@link DatabaseError} on a database
   * error.
   */
  public async single(
    filter: Query = {} as Query,
    sort?: QuerySort<ReadOne>
  ): Promise<ReadOne | null> {
    const sortView =
      sort === undefined ? undefined : currentView(this._client.name);
    const order = sort ?? '-createdAt';
    const inclusions = await this.relationInclusions('find');
    const includeRelations = inclusions.include;
    const distanceSort = this.distanceSort(order, sortView);

    const distances: SpatialDistances = new Map();
    let resource: ReadOne | null;
    if (distanceSort) {
      const { ids } = await this.distanceOrderedIds(
        distanceSort,
        filter,
        distances
      );
      resource = ids.length
        ? (await this.findByIds<ReadOne>([ids[0]], includeRelations))[0]
        : null;
    } else {
      const where = await this.queryConditions('query', filter, distances);
      const orderBy = mapStableSortValues(
        order,
        this._client.name,
        'find',
        sortView
      );
      try {
        resource = await this._client.findFirst({
          where,
          include: includeRelations,
          orderBy
        });
      } catch (e) {
        throw this.databaseError(e);
      }
    }

    if (!resource) {
      return null;
    }
    setDistances([resource], distances);

    const access = await this.applyAccessCheck('find', resource);
    if (!access) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        `${this._client.name} access is forbidden`,
        { model: this._client.name, action: 'find' }
      );
    }

    const [visible] = await this.hideRestricted([resource], inclusions);
    const projected = this.projectResource(visible);
    this._events.emitResourceEvent(this._client.name, 'find', {
      current: projected
    });

    return projected;
  }

  /**
   * Counts the resources matching the provided filter, applying the read
   * restrictions of the query action.
   *
   * @param {Object} [filter] The query filter object, mapped the same way as in
   * {@link ResourceService.query}.
   * @return {Promise<number>} The number of matching resources.
   * @throws {@link DatabaseError} On a database error.
   */
  public async count(filter: Query = {} as Query): Promise<number> {
    const where = await this.queryConditions('query', filter);

    try {
      return await this._client.count({ where });
    } catch (e) {
      throw this.databaseError(e);
    }
  }

  /**
   * Checks whether any resource matches the provided filter, applying the read
   * restrictions of the query action.
   *
   * @param {Object} [filter] The query filter object, mapped the same way as in
   * {@link ResourceService.query}.
   * @return {Promise<boolean>} True if at least one resource matches, otherwise
   * false.
   * @throws {@link DatabaseError} On a database error.
   */
  public async exists(filter: Query = {} as Query): Promise<boolean> {
    const where = await this.queryConditions('query', filter);

    let resource: { id: ResourceId } | null;
    try {
      resource = await this._client.findFirst({ where, select: { id: true } });
    } catch (e) {
      throw this.databaseError(e);
    }

    return resource !== null;
  }

  /**
   * Aggregates the resources matching a filter, as a total and, with an `interval`, per period of the range. The
   * aggregation runs in one statement grouping the records by period, or, for a filter the statement cannot express
   * (a relation or a JSON filter), with one Prisma aggregation per period in a transaction.
   *
   * @param {AggregateOptions} options The aggregation options:
   * - `select` The aggregation operations to perform per field (i.e. `{ views: { count: true, sum: true } }`). Only the
   *   numeric fields of the model accept every operator, while its date fields accept `count`, `min`, `max`, `first`
   *   and `last`. The `first` and `last` operators take the value the earliest and the latest record of a period
   *   holds, ordered by the date field and the id.
   * - `filter` The query filter object, mapped the same way as in {@link ResourceService.query}.
   * - `dateField` The date field of the range and the periods (default: `createdAt`).
   * - `from` The ISO date string of the range start, inclusive. Without it, the range has no start, or, with an
   *   `interval`, starts at the earliest record, truncated to the unit of the interval.
   * - `to` The ISO date string of the range end, exclusive. Without it, the range has no end, or, with an `interval`,
   *   ends after the latest record.
   * - `interval` The length of a period: an amount and a unit of `s`, `m`, `h`, `d`, `w`, `mo` or `y` (i.e. `'1d'`),
   *   the calendar units in the local time of the server. Without it, `items` is empty.
   * @return {Promise<AggregateResponse<Object>>} The total of the range and one result per period, each labeled with
   * the start of its period. It is typed by the fields the selection named whenever the selection is passed as an
   * object literal or annotated with `satisfies`.
   * @throws {@link ResourceError} `RESOURCE_INVALID_AGGREGATE` if the selection is empty or names a field or operator
   * that cannot be aggregated, for an invalid date or interval, or a range of more periods than
   * `resource.aggregateMaxPeriods`, and a {@link DatabaseError} on a database error.
   */
  public async aggregate<S extends AggregateSelect<ReadOne>>(
    options: AggregateOptions<ReadOne, S, Query>
  ): Promise<AggregateResponse<AggregateSelected<ReadOne, S>>> {
    const {
      select,
      filter = {} as Query,
      dateField = 'createdAt',
      interval
    } = options;
    const name = this._client.name;
    // A call through a view aggregates and ranges over the fields it reads only
    const view = currentView(name);
    const ranged = [options.dateField, options.from, options.to, interval].some(
      (option) => option !== undefined
    );

    const operations = mapAggregationSelect(select, name, view);
    checkAggregationDateField(dateField, name, ranged ? view : undefined);
    const parsedInterval =
      interval !== undefined
        ? parseAggregateInterval(interval, name)
        : undefined;
    let from =
      options.from !== undefined
        ? parseAggregateDate(options.from, 'from', name)
        : undefined;
    let to =
      options.to !== undefined
        ? parseAggregateDate(options.to, 'to', name)
        : undefined;

    const query = await this.queryConditions('aggregate', filter);

    let total: PeriodResult;
    let periods: AggregationRange[] = [];
    let items: PeriodResult[];
    try {
      // The range of the periods ends at the records when not given
      if (parsedInterval && (!from || !to)) {
        const bounds = await this._client.aggregate({
          where: query,
          _min: { [dateField]: true },
          _max: { [dateField]: true }
        });
        const min = bounds._min?.[dateField];
        const max = bounds._max?.[dateField];
        if (min && max) {
          from ??= truncateToUnit(new Date(min), parsedInterval.unit);
          to ??= new Date(new Date(max).getTime() + 1);
        }
      }
      if (parsedInterval && from && to) {
        periods = buildAggregationPeriods(
          from,
          to,
          parsedInterval,
          resourceConfig.AGGREGATE_MAX_PERIODS,
          name
        );
      }

      const range = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lt: to } : {})
      };
      const where = Object.keys(range).length
        ? { AND: [query, { [dateField]: range }] }
        : query;

      const statement = this.aggregateSql(
        where,
        dateField,
        operations,
        periods
      );
      const results = statement
        ? await this.runAggregateSql(statement, operations, periods)
        : await this.aggregatePeriods(where, dateField, operations, periods);
      total = results.total;
      items = results.items;
    } catch (e) {
      throw this.databaseError(e);
    }

    return {
      total: mapAggregationResult<AggregateSelected<ReadOne, S>>(total),
      items: items.map((item, index) => ({
        date: periods[index].from,
        result: mapAggregationResult<AggregateSelected<ReadOne, S>>(item)
      }))
    };
  }

  /**
   * Creates a new resource. The provided data is merged with the write
   * restrictions, checked for access, sanitized against the model configuration
   * and mapped to the relation write actions (connect, create, or
   * connect-or-create) before the record is created. The `createdBy` audit
   * relation is connected to the currently authenticated user when configured.
   * The resource cache is invalidated and a resource event is emitted after a
   * successful create.
   *
   * @param {Object} data The data of the resource to create, including any inline
   * relation and file payloads.
   * @return {Promise<Object>} The created resource with its virtual fields and
   * relation counts projected.
   * @throws {@link ResourceError} `RESOURCE_FORBIDDEN` if the access check denies
   * the action, `RESOURCE_INVALID_RELATION` if an inline relation payload is
   * missing required fields or the relation does not accept new records, and a
   * {@link DatabaseError} on a database error, i.e. `DATABASE_UNIQUE_VIOLATION`.
   */
  public async create(data: Create): Promise<ReadOne> {
    const createdBy = createdByConnect(this._client.name);

    const restrictions = await this.applyWriteRestrictions('create', data);
    const restricted = () => removeUndefined({ ...data, ...restrictions });

    let createData = restricted();
    await this.assertAccess('create', createData as ReadOne);

    const { beforeCreate } = this.writeHooks();
    if (beforeCreate) {
      // The hook receives the data the policy leaves, and the policy has the last word on what the hook writes
      Object.assign(data as object, createData);
      await beforeCreate(data);
      createData = restricted();
      await this.assertAccess('create', createData as ReadOne);
    }

    const sanitizedData = this.sanitizeData('create', createData);

    const connectRelations = mapRelationActions(
      this._client.name,
      'create',
      sanitizedData
    );
    const inclusions = await this.relationInclusions('create');
    const includeRelations = inclusions.include;

    await assertLiveRelationTargets(
      this._db.client(),
      this._client.name,
      connectRelations
    );
    await this.assertAccessibleRelationTargets(
      this._db.client(),
      connectRelations
    );

    let resource: ReadOne;
    try {
      resource = await this._client.create({
        data: {
          ...sanitizedData,
          ...connectRelations,
          createdBy
        },
        include: includeRelations
      });
    } catch (e) {
      throw this.databaseError(e);
    }

    await this._cacheService?.invalidateCache(this._client.name, 'create');

    const [visible] = await this.hideRestricted([resource], inclusions);
    const projected = this.projectResource(visible);
    this._events.emitResourceEvent(this._client.name, 'create', {
      current: projected
    });
    this.auditChange('create', undefined, resource);

    logger.debug(
      { model: this._client.name, id: (resource as Resource).id },
      'Resource created'
    );

    return projected;
  }

  /**
   * Updates an existing resource by its id. The current record is loaded with
   * the read restrictions applied and checked for access, then updated with the
   * data merged with the write restrictions inside a single transaction.
   * Relations missing from the new value are disconnected, or deleted when
   * `orphanRemoval` is configured for them, the same way a delete does. The resource cache is invalidated and a
   * resource event carrying both the previous and the current state is emitted
   * after a successful update.
   *
   * @param {ResourceId} id The id of the resource to update.
   * @param {Object} data The partial data to update the resource with, including
   * any inline relation and file payloads.
   * @return {Promise<Object>} The updated resource with its virtual fields and
   * relation counts projected.
   * @throws {@link ResourceError} `RESOURCE_NOT_FOUND` if the resource does not
   * exist or is filtered out by the read restrictions, `RESOURCE_FORBIDDEN` if
   * the access check denies the action, `RESOURCE_INVALID_RELATION` if an
   * inline relation payload is missing required fields or the relation does not
   * accept new records, `RESOURCE_DELETE_RESTRICTED` if a live record
   * references a soft deleted orphan through a restricting relation, and a
   * {@link DatabaseError} on a database error, i.e. `DATABASE_UNIQUE_VIOLATION`.
   */
  public async update(
    id: ResourceId,
    data: Update,
    options: WriteOptions = {}
  ): Promise<ReadOne> {
    const { current } = await this.updateWithPrevious(id, data, options);

    return current;
  }

  /**
   * Replaces an existing resource by its id as a whole. The updatable scalar
   * fields missing from the data are reset to their configured default value,
   * or to null when they are optional (see
   * {@link ResourceService.replacementData}), and the resource is then updated
   * the same way as {@link ResourceService.update}, applying the same policies,
   * invalidating the same cache, and emitting the same update event. The
   * optional relations missing from the data are left untouched, and a null or
   * an empty list clears them.
   *
   * @param {ResourceId} id The id of the resource to replace.
   * @param {Object} data The new state of the resource, including any inline
   * relation payloads.
   * @return {Promise<Object>} The replaced resource with its virtual fields and
   * relation counts projected.
   * @throws The same errors as {@link ResourceService.update}.
   */
  public async replace(
    id: ResourceId,
    data: Replace,
    options: WriteOptions = {}
  ): Promise<ReadOne> {
    const { current } = await this.updateWithPrevious(
      id,
      this.replacementData(data),
      options
    );

    return current;
  }

  /**
   * Deletes an existing resource by its id. The current record is loaded with
   * the read restrictions applied and checked for access before it is deleted
   * inside a single transaction.
   *
   * A model with `softDelete` enabled marks the record with the `deletedAt`
   * and `deletedById` columns instead, soft deleting its cascade as well.
   *
   * The stored files of the deleted records follow the `onResourceDeleted`, or
   * for soft deleted records the `onResourceSoftDeleted`, option of each file
   * field: kept files are marked deleted in the transaction and no longer
   * served, the others are removed once it commits. The cache of every affected
   * model is invalidated and a resource event is emitted.
   *
   * @param {ResourceId} id The id of the resource to delete.
   * @return {Promise<Object>} The deleted resource with its virtual fields and
   * relation counts projected.
   * @throws {@link ResourceError} `RESOURCE_NOT_FOUND` if the resource does not
   * exist or is filtered out by the read restrictions, `RESOURCE_FORBIDDEN` if
   * the access check denies it, `RESOURCE_DELETE_RESTRICTED` if a restricting
   * relation still references a soft deleted resource, and a
   * {@link DatabaseError} on a database error, i.e.
   * `DATABASE_FOREIGN_KEY_VIOLATION` for a restricting relation of a removed
   * resource.
   */
  public async delete(
    id: ResourceId,
    options: WriteOptions = {}
  ): Promise<ReadOne> {
    const restrictions = await this.applyReadRestrictions('delete', id);
    const softDelete = hasSoftDelete(injectModel(this._client.name).config);
    const inclusions = await this.relationInclusions('delete');
    const includeRelations = inclusions.include;

    const { beforeDelete } = this.writeHooks();
    if (beforeDelete) {
      await this.writableRecord('delete', id, restrictions, options, {
        include: softDelete ? includeRelations : undefined
      });
      await beforeDelete(id);
    }

    let resource: ReadOne;
    let deleted: DeletedRecords;
    try {
      [resource, deleted] = await this._db.client().$transaction(async (tx) => {
        const txModel = delegateOf(tx, this._client.name);

        // A soft deleted record is read with its relations up front, as a
        // database delete returns them before the cascade removes them
        const current = await this.writableRecord(
          'delete',
          id,
          restrictions,
          options,
          {
            client: txModel,
            include: softDelete ? includeRelations : undefined
          }
        );
        const version = this.versionWhere(current, options);

        const data = softDeleteData();

        let result: ReadOne;
        let records: AffectedRecords;
        if (softDelete) {
          records = await softDeleteCascade(tx, this._client.name, [id], data);
          const updated = await txModel
            .update({ where: { id, ...version }, data })
            .catch((e: unknown) => {
              throw this.versionConflict(e, id, options);
            });
          result = { ...current, ...updated };
        } else {
          records = await cascadedRecords(tx, this._client.name, [id]);
          result = await txModel
            .delete({
              where: { id, ...version },
              include: includeRelations
            })
            .catch((e: unknown) => {
              throw this.versionConflict(e, id, options);
            });
        }

        // Merged rather than spread, since a self cascade holds the same model
        mergeAffectedRecords(records, { [this._client.name]: [id] });
        const removed: DeletedRecords = softDelete
          ? { soft: records, hard: {} }
          : { soft: {}, hard: records };

        await retainDeletedFiles(tx, removed, data);
        return [result, removed];
      });
    } catch (e) {
      throw this.databaseError(e, id);
    }

    await this.cleanupDeletedRecords(deleted);

    const [visible] = await this.hideRestricted([resource], inclusions);
    const projected = this.projectResource(visible);
    this._events.emitResourceEvent(this._client.name, 'delete', {
      current: projected
    });
    this.auditChange('delete', resource, undefined);

    logger.debug(
      { model: this._client.name, id, softDelete },
      'Resource deleted'
    );

    return projected;
  }

  /**
   * Creates many resources in a single transaction, one after another the same
   * way as {@link ResourceService.create}, so every item runs through the same
   * policies and hooks. Either every resource is created or, when any item
   * fails, none: the error of the failed item is thrown and the transaction is
   * rolled back. The cache invalidation and the create resource event of every
   * item wait for the commit, and are dropped on a rollback.
   *
   * @param {Object[]} items The data of every resource to create.
   * @return {Promise<Object[]>} The created resources, in the order of the
   * items.
   * @throws The error of the first item that failed, the same errors as
   * {@link ResourceService.create}.
   */
  public async bulkCreate(items: Create[]): Promise<ReadOne[]> {
    return this.bulk(items, (item) => this.create(item));
  }

  /**
   * Updates the given fields of many resources in a single transaction, one
   * after another the same way as {@link ResourceService.update}. Either every
   * resource is updated or none, see {@link ResourceService.bulkCreate}.
   *
   * @param {BulkItem[]} items The id and the partial data of every resource.
   * @return {Promise<Object[]>} The updated resources, in the order of the
   * items.
   * @throws The error of the first item that failed, the same errors as
   * {@link ResourceService.update}.
   */
  public async bulkUpdate(items: BulkItem<Update>[]): Promise<ReadOne[]> {
    return this.bulk(items, (item) => this.update(item.id, item.data));
  }

  /**
   * Replaces many resources as a whole in a single transaction, one after
   * another the same way as {@link ResourceService.replace}. Either every
   * resource is replaced or none, see {@link ResourceService.bulkCreate}.
   *
   * @param {BulkItem[]} items The id and the new state of every resource.
   * @return {Promise<Object[]>} The replaced resources, in the order of the
   * items.
   * @throws The error of the first item that failed, the same errors as
   * {@link ResourceService.replace}.
   */
  public async bulkReplace(items: BulkItem<Replace>[]): Promise<ReadOne[]> {
    return this.bulk(items, (item) => this.replace(item.id, item.data));
  }

  /**
   * Deletes many resources in a single transaction, one after another the same
   * way as {@link ResourceService.delete}, cascades and stored files included.
   * Either every resource is deleted or none, see
   * {@link ResourceService.bulkCreate}. Every id must exist up front, while an
   * id the cascade of an earlier one already removed is skipped.
   *
   * @param {ResourceId[]} ids The ids of the resources to delete.
   * @return {Promise<Object[]>} The resources deleted by their own id, in the
   * order of the ids.
   * @throws {@link ResourceError} `RESOURCE_NOT_FOUND` if an id does not exist,
   * and otherwise the error of the first resource that failed, the same errors
   * as {@link ResourceService.delete}.
   */
  public async bulkDelete(ids: ResourceId[]): Promise<ReadOne[]> {
    return this.bulk(
      ids,
      async (id) =>
        (await this.liveIds([id])).length > 0 ? this.delete(id) : undefined,
      async () => {
        const live = (await this.liveIds(ids)).map(String);
        const missing = ids.find((id) => !live.includes(String(id)));
        if (missing !== undefined) {
          throw new ResourceError(
            ErrorCode.ResourceNotFound,
            `${this._client.name} not found`,
            { model: this._client.name, id: missing }
          );
        }
      }
    );
  }

  /**
   * Checks whether the current user may receive a resource event, i.e. on the
   * realtime connection of the user, run as that user with `runAs`. Always
   * granted for the calls run with internal access (see `withoutPolicies`).
   *
   * @param {ResourceEvent} event The action and the resource of the event.
   * @return {Promise<boolean>} True if the user may receive the event.
   */
  public async checkEventAccess(
    event: ResourceEvent<ReadOne>
  ): Promise<boolean> {
    if (
      arePoliciesSkipped() ||
      ((await this.tenantEventAccess(event)) && (await this.eventAccess(event)))
    ) {
      return true;
    }
    logger.debug(
      {
        model: this._client.name,
        action: event.action,
        id: (event.current as Resource | undefined)?.id
      },
      'Resource event denied by its policy'
    );
    return false;
  }

  /**
   * Checks whether the current user may read the state a resource had before
   * an update, i.e. the `previous` of an update event sent on the realtime
   * connection of the user, as an update event of that state. Since the
   * database holds the state after the update, the read restrictions are
   * matched in memory only, and a state whose restrictions only the database
   * could match (a restriction by a relation) is denied. Always granted for the
   * calls run with internal access (see `withoutPolicies`).
   *
   * @param {Object} previous The state of the resource before the update.
   * @return {Promise<boolean>} True if the user may read the state.
   */
  public async checkPreviousAccess(previous: ReadOne): Promise<boolean> {
    const event = { action: 'update' as const, current: previous };
    return (
      arePoliciesSkipped() ||
      ((await this.tenantEventAccess(event, false)) &&
        this.eventAccess(event, false))
    );
  }

  /**
   * Updates an existing resource the same way as {@link ResourceService.update},
   * returning the state the resource had before the update along with the
   * updated one.
   *
   * @param {ResourceId} id The id of the resource to update.
   * @param {Object} data The partial data to update the resource with.
   * @return {Promise<{ previous: Object, current: Object }>} The resource before
   * and after the update, both with their virtual fields and relation counts
   * projected.
   */
  protected async updateWithPrevious(
    id: ResourceId,
    data: Update,
    options: WriteOptions = {}
  ): Promise<{ previous: ReadOne; current: ReadOne }> {
    const readRestrictions = await this.applyReadRestrictions('update', {
      id,
      ...data
    });

    const writeRestrictions = await this.applyWriteRestrictions('update', {
      id,
      ...data
    });

    const inclusions = await this.relationInclusions('update');
    const includeRelations = inclusions.include;

    const restricted = () => removeUndefined({ ...data, ...writeRestrictions });
    const { beforeUpdate } = this.writeHooks();
    if (beforeUpdate) {
      await this.writableRecord('update', id, readRestrictions, options, {
        include: includeRelations
      });
      Object.assign(data as object, restricted());
      await beforeUpdate(id, data);
    }

    const sanitizedData = this.sanitizeData('update', restricted());

    let updateResource: ReadOne;
    let resource: ReadOne;
    let orphans: DeletedRecords;
    try {
      [updateResource, resource, orphans] = await this._db
        .client()
        .$transaction(async (tx) => {
          const txModel = delegateOf(tx, this._client.name);

          const current = await this.writableRecord(
            'update',
            id,
            readRestrictions,
            options,
            { client: txModel, include: includeRelations }
          );

          const setRelations = this.updateRelationActions(
            sanitizedData,
            current
          );

          await assertLiveRelationTargets(tx, this._client.name, setRelations);
          await this.assertAccessibleRelationTargets(tx, setRelations, current);

          // Soft deleted orphans are marked before the update reads the
          // relations back, so the response no longer holds them
          const deleteData = softDeleteData();
          const removed = await removeOrphans(
            tx,
            this._client.name,
            setRelations,
            deleteData
          );
          await retainDeletedFiles(tx, removed, deleteData);

          const updated = await txModel
            .update({
              // The version read, so a concurrent write in between fails the precondition
              where: { id, ...this.versionWhere(current, options) },
              include: includeRelations,
              data: { ...sanitizedData, ...setRelations }
            })
            .catch((e: unknown) => {
              throw this.versionConflict(e, id, options);
            });

          return [current, updated, removed];
        });
    } catch (e) {
      throw this.databaseError(e, id);
    }

    await this._cacheService?.invalidateCache(this._client.name, 'update');
    await this.cleanupDeletedRecords(orphans);

    const [previous, current] = await this.hideRestricted(
      [updateResource, resource],
      inclusions
    );
    const projected = {
      previous: this.projectResource(previous),
      current: this.projectResource(current)
    };
    this._events.emitResourceEvent(this._client.name, 'update', projected);
    this.auditChange('update', updateResource, resource);

    logger.debug({ model: this._client.name, id }, 'Resource updated');

    return projected;
  }

  /**
   * Completes the data of a replacement with the updatable scalar fields it
   * leaves out: each one is set to the `default` value of its configuration,
   * or to null when it is optional. A required field without a default value,
   * which the request validation of the PUT route never lets a request leave
   * out, is left untouched, and so are the hidden fields, the fields the
   * `update` option of the model (or the view of the call) excludes, the
   * virtual fields, and the relations.
   *
   * @param {Object} data The data of the replacement.
   * @return {Object} A shallow copy of the data, with the missing fields set.
   */
  protected replacementData(data: Replace): Update {
    // A replacement through a view replaces the fields the view writes, never the ones outside of it
    const resourceModel = callModel(this._client.name);
    const scalars = resourceModel.config.scalars ?? {};
    const fields = extractSchemaProperties(resourceModel.replaceOneModel) ?? {};
    const replacement = { ...data } as Record<string, unknown>;

    for (const name of Object.keys(fields)) {
      const scalar = scalars[name];
      if (!scalar || replacement[name] !== undefined) {
        continue;
      }

      if (scalar.default !== undefined) {
        replacement[name] = structuredClone(scalar.default);
      } else if (scalar.required === false) {
        replacement[name] = null;
      }
    }

    return replacement as Update;
  }

  /**
   * This method should be overridden with custom logic for restricting read
   * operations on specific data for currently logged-in user and other
   * authorization rules. The returned object will be applied as a filter on
   * all actions (except create action) which will prevent unwanted data access
   * and modifications. This method can also cancel the current action by
   * throwing an error, i.e. a {@link ResourceError} with the
   * `RESOURCE_FORBIDDEN` code or an `ApplicationError` with a code of the
   * application.
   *
   * Applies the `readRestrictions` of the policy of the model by default. Not
   * called for the calls run with internal access (see `withoutPolicies`).
   *
   * @param {ActionType} action The called action method on this service (find,
   * query, aggregate, update, or delete)
   * @param {Object|ResourceId} data The passed data to the called function can be
   * number or object. If the data is a type of number, then it represents the
   * resource id, otherwise it depends on the action and can be one of the
   * following:
   *
   * - query and aggregate -> filter object
   * - update -> combined id and the data object (i.e. { id, ...data })
   *
   * For other actions (find and delete) it represents the resource id.
   * @return {Promise<Object>} The database-level `where` conditions containing
   * additional query restrictions. The returned object is applied directly to
   * the database query, so it uses the native Prisma filter syntax.
   */
  protected async readRestrictions(
    action: Exclude<ActionType, 'create'>,
    data: any
  ): Promise<any> {
    const policy = injectPolicy(this._client.name, false);
    return (
      (await policy?.readRestrictions?.(
        currentAuthUser() ?? null,
        data,
        action
      )) ?? {}
    );
  }

  /**
   * This method should be overridden with custom logic for restricting write
   * operations on specific data for currently logged-in users and other
   * authorization rules. The returned object will be applied as a filter on
   * all actions (create and update) to ensure that users can only modify
   * data they are authorized to access. This method can also cancel the
   * current action by throwing an error, i.e. a {@link ResourceError} with the
   * `RESOURCE_FORBIDDEN` code or an `ApplicationError` with a code of the
   * application.
   *
   * Applies the `writeRestrictions` of the policy of the model by default. Not
   * called for the calls run with internal access (see `withoutPolicies`).
   *
   * @param {'create'|'update'} action The called action method on this service
   * (create or update)
   * @param {Object} data The passed data to the called function, which should be
   * an object representing the resource data to be created or updated. For
   * update operations, this object will also include the resource ID.
   *
   * @return {Promise<Object>} A partial object containing additional data
   * restrictions to be applied, or an empty object if no restrictions are
   * necessary.
   */
  protected async writeRestrictions(
    action: 'create' | 'update',
    data: any
  ): Promise<Partial<Create & Update>> {
    const policy = injectPolicy(this._client.name, false);
    return ((await policy?.writeRestrictions?.(
      currentAuthUser() ?? null,
      data,
      action
    )) ?? {}) as Partial<Create & Update>;
  }

  /**
   * This method should provide logic for checking the access permissions for
   * the provided resource object. If the resource should not be accessible by
   *  a currently authenticated user or other logic, this method should return
   * false. Otherwise, it returns true and continues with the request execution.
   *
   * Runs the `checkAccess` of the policy of the model by default. Not called
   * for the calls run with internal access (see `withoutPolicies`).
   *
   * @param {ActionType} action The called action method on this service (find,
   * query, aggregate, create, update, or delete)
   * @param {Object} resource The resource object that is being checked for access.
   * @return {Promise<boolean>} True if the access for resource is granted, false
   * otherwise.
   */
  protected async checkAccess(
    action: ActionType,
    resource: ReadOne
  ): Promise<boolean> {
    const policy = injectPolicy(this._client.name, false);
    return policy?.checkAccess
      ? policy.checkAccess(currentAuthUser() ?? null, resource as any, action)
      : true;
  }

  /**
   * Checks whether the current user may receive a resource event: the `events`
   * of the policy of the model, when it has one. By default the user must pass
   * the {@link ResourceService.checkAccess} of a `find` of the resource, which
   * must match the {@link ResourceService.readRestrictions} of the `find`. The restrictions are matched in memory, and by the database
   * when they filter by a relation, so a deleted resource, or a state the
   * database no longer holds, whose restrictions only the database can match
   * is denied.
   *
   * @param {ResourceEvent} event The action and the resource of the event.
   * @param {boolean} [stored=true] Whether the database holds the resource of
   * the event as it is, false for the state before an update.
   * @return {Promise<boolean>} True if the user may receive the event.
   */
  protected async eventAccess(
    event: ResourceEvent<ReadOne>,
    stored: boolean = true
  ): Promise<boolean> {
    const policy = injectPolicy(this._client.name, false);
    if (policy?.events) {
      return policy.events(currentAuthUser() ?? null, event as any);
    }

    const resource = event.current as Resource;

    if (!(await this.checkAccess('find', event.current))) {
      return false;
    }

    const restrictions = await this.readRestrictions('find', resource.id);
    const matched = matchesWhere(resource, restrictions);

    if (matched !== undefined) {
      return matched;
    }
    if (event.action === 'delete' || !stored) {
      return false;
    }

    const count = await this._client.count({
      where: { AND: [{ id: resource.id }, restrictions] }
    });
    return count > 0;
  }

  /**
   * The hooks run before a write, once the policies of the model allow it and
   * on the data they leave: `beforeCreate` after the write restrictions and the
   * access check, `beforeUpdate` and `beforeDelete` after the record is found
   * under the read restrictions and passes its access check. The write
   * restrictions are merged over what a hook sets, and the access is checked
   * again on the record the write reads.
   *
   * @return {WriteHooks} The hooks, none by default.
   */
  protected writeHooks(): WriteHooks {
    return {};
  }

  /**
   * Constructs a query object for performing a text search on resources in the
   * database based on the provided search text. This method will transform the
   * search text into a format suitable for text search functionality, returning
   * a query object that can be used to filter results.
   *
   * @param {string} searchText The text string used for searching resources.
   * @return {Object | Promise<Object>} A query object that represents the conditions for the text
   * search operation, using the native Prisma filter syntax. This will be used
   * by the database query methods to retrieve matching resources.
   */
  protected textSearchQuery(searchText: string): any {
    return {};
  }

  /**
   * Returns the read restrictions of a `query` of this model for the current
   * user, which the other models apply to the records of this model they
   * include, or none when the call runs with internal access. Through a view,
   * those of the policy of the view are added, as for a relation reading the
   * model through it (`output.view`). With the `update` action, those of an
   * update instead, which the other models apply to the records of this model
   * a relation write changes (a connect or a disconnect setting their foreign
   * key, an inline update), and with the `delete` action, those of a delete,
   * applied to the records a relation write deletes (`orphanRemoval`).
   *
   * @param {string} [view] - The view the records are read through.
   * @param {'query'|'update'|'delete'} [action] - The action the restrictions
   * are read for (default: `query`).
   * @return {Promise<Object>} The restrictions, in the native Prisma filter
   * syntax.
   */
  public async inclusionRestrictions(
    view?: string,
    action: 'query' | 'update' | 'delete' = 'query'
  ): Promise<Record<string, any>> {
    return runInView(
      this._client.name,
      view,
      async () => (await this.applyReadRestrictions(action, {})) ?? {}
    );
  }

  /**
   * Returns the data of a record of this model another model creates inline
   * (a relation with `input.allowCreate`), merged with the write restrictions
   * of a `create`, as a create of this model merges them, unless the call runs
   * with internal access.
   *
   * @param {Object} data The data of the record to create.
   * @return {Promise<Object>} The data merged with the write restrictions.
   * @throws {@link ResourceError} `RESOURCE_FORBIDDEN` if the access check of a
   * `create` denies it.
   */
  public async inlineCreateData(
    data: Record<string, any>
  ): Promise<Record<string, any>> {
    const createData = removeUndefined({
      ...data,
      ...(await this.applyWriteRestrictions('create', data))
    });
    await this.assertAccess('create', createData as ReadOne);
    return tenantRelationAction(this._client.name, createData);
  }

  /**
   * Returns the data of an inline update of a record of this model another
   * model writes (a relation with `input.allowUpdate`), merged with the write
   * restrictions of an `update`, as an update of this model merges them,
   * unless the call runs with internal access.
   *
   * @param {ResourceId} id The id of the record to update.
   * @param {Object} data The data of the inline update.
   * @param {string} [view] The view the relation reads the records through.
   * @return {Promise<Object>} The data merged with the write restrictions.
   */
  public async inlineUpdateData(
    id: ResourceId,
    data: Record<string, any>,
    view?: string
  ): Promise<Record<string, any>> {
    return runInView(this._client.name, view, async () =>
      tenantRelationAction(
        this._client.name,
        removeUndefined({
          ...data,
          ...(await this.applyWriteRestrictions('update', { id, ...data }))
        })
      )
    );
  }

  /**
   * Runs the access check of an `update` or a `delete` on a stored record of
   * this model a relation write of another model changes (an inline update, a
   * disconnect clearing its foreign key) or deletes (`orphanRemoval`), as an
   * update or a delete of this model runs it, unless the call runs with
   * internal access.
   *
   * @param {'update'|'delete'} action The action taken on the record.
   * @param {Object} record The stored record.
   * @param {string} [view] The view the relation reads the records through.
   * @return {Promise<void>} Resolves when the access is granted.
   * @throws {@link ResourceError} `RESOURCE_FORBIDDEN` if the access check
   * denies the action.
   */
  public async assertRelatedChangeAccess(
    action: 'update' | 'delete',
    record: Record<string, any>,
    view?: string
  ): Promise<void> {
    await runInView(this._client.name, view, () =>
      this.assertAccess(action, record as ReadOne)
    );
  }

  /**
   * Rejects the relation writes reaching related records the policies of their
   * model hide from the current user (see {@link assertAccessibleRelationTargets}),
   * applies the update and delete policies of the related model to the records
   * changed, detached or deleted (see {@link applyRelatedChangePolicies}), and
   * the create policy of the related model to the records created inline (see
   * {@link applyRelatedCreatePolicies}), unless the call runs with internal
   * access.
   *
   * @internal
   */
  private async assertAccessibleRelationTargets(
    client: object,
    relationActions: RelationActions,
    current?: Record<string, any>
  ): Promise<void> {
    if (arePoliciesSkipped()) {
      return;
    }
    const delegates = (modelKey: string) => delegateOf(client, modelKey);
    // A user reading every tenant writes the relations of a record as a user of its tenant
    await inRecordTenant(this._client.name, current, async () => {
      await assertAccessibleRelationTargets(
        delegates,
        this._client.name,
        relationActions,
        relatedRestrictions,
        current
      );
      await applyRelatedChangePolicies(
        delegates,
        this._client.name,
        relationActions,
        relatedChangePolicy,
        current
      );
      await applyRelatedCreatePolicies(
        this._client.name,
        relationActions,
        relatedCreateData
      );
    });
  }

  /**
   * Refuses a write the access check denies.
   *
   * @internal
   */
  private async assertAccess(
    action: 'create' | 'update' | 'delete',
    resource: ReadOne
  ): Promise<void> {
    if (!(await this.applyAccessCheck(action, resource))) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        `${this._client.name} ${action} action is forbidden`,
        { model: this._client.name, action }
      );
    }
  }

  /**
   * Reads the record of an update or a delete under its read restrictions, its
   * access check and the version the caller read (`ifMatch`).
   *
   * @internal
   */
  private async writableRecord(
    action: 'update' | 'delete',
    id: ResourceId,
    restrictions: any,
    options: WriteOptions,
    read: { client?: ResourceClient; include?: Record<string, any> }
  ): Promise<any> {
    let current: any;
    try {
      current = await (read.client ?? this._client).findFirst({
        where: {
          id,
          ...restrictions,
          ...liveRecordFilter(this._client.name)
        },
        include: read.include
      });
    } catch (e) {
      throw this.databaseError(e, id);
    }
    if (!current || plainResourceId(current.id) !== plainResourceId(id)) {
      throw new ResourceError(
        ErrorCode.ResourceNotFound,
        `${this._client.name} not found`,
        { model: this._client.name, id }
      );
    }

    await this.assertAccess(action, current);
    if (options.ifMatch !== undefined) {
      assertVersion(this._client.name, id, current, options.ifMatch);
    }
    return current;
  }

  /** @internal Finds a resource under the restrictions and the access check of an action. */
  private async findAs(
    action: 'find' | 'update',
    id: ResourceId
  ): Promise<ReadOne> {
    // The data of an update, as its restrictions read it
    const restrictions = await this.applyReadRestrictions(
      action,
      action === 'find' ? id : { id }
    );
    const inclusions = await this.relationInclusions(action);
    const includeRelations = inclusions.include;

    let resource: ReadOne;
    try {
      resource = await this._client.findFirst({
        where: { id, ...restrictions, ...liveRecordFilter(this._client.name) },
        include: includeRelations
      });
    } catch (e) {
      throw this.databaseError(e, id);
    }

    if (
      !resource ||
      plainResourceId((resource as any).id) !== plainResourceId(id)
    ) {
      throw new ResourceError(
        ErrorCode.ResourceNotFound,
        `${this._client.name} not found`,
        { model: this._client.name, id }
      );
    }

    const access = await this.applyAccessCheck(action, resource);
    if (!access) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        action === 'find'
          ? `${this._client.name} access is forbidden`
          : `${this._client.name} update action is forbidden`,
        { model: this._client.name, action }
      );
    }

    const [visible] = await this.hideRestricted([resource], inclusions);
    return this.projectResource(visible);
  }

  /**
   * Builds the `include` clause of an action, its relations restricted to the
   * related records their policies let the current user read.
   *
   * @internal
   */
  private async relationInclusions(action: ActionType): Promise<{
    include: Record<string, any>;
    restrictions: InclusionRestrictions;
  }> {
    const include = mapRelationInclusions(this._client.name, action);
    if (arePoliciesSkipped()) {
      return { include, restrictions: new Map() };
    }
    return restrictInclusions(include, this._client.name, relatedRestrictions);
  }

  /**
   * Clears the single relations of the records their policies hide from the
   * current user (see {@link ResourceService.relationInclusions}).
   *
   * @internal
   */
  private async hideRestricted<T>(
    records: T[],
    inclusions: { restrictions: InclusionRestrictions }
  ): Promise<T[]> {
    return hideRestrictedRelations(
      records,
      this._client.name,
      inclusions.restrictions,
      (modelKey, where) =>
        delegateOf(this._db.client(), modelKey).findMany({
          where,
          select: { id: true }
        })
    );
  }

  /**
   * Checks whether the resource of an event belongs to the tenant of the
   * current user, for a model whose records belong to a tenant, matched like
   * the read restrictions of {@link ResourceService.eventAccess}.
   *
   * @internal
   */
  private async tenantEventAccess(
    event: ResourceEvent<ReadOne>,
    stored: boolean = true
  ): Promise<boolean> {
    const restriction = tenantRestriction(this._client.name);
    if (!restriction) {
      return true;
    }
    const resource = event.current as Resource;
    const matched = matchesWhere(resource, restriction);

    if (matched !== undefined) {
      return matched;
    }
    if (event.action === 'delete' || !stored) {
      return false;
    }
    const count = await this._client.count({
      where: { AND: [{ id: resource.id }, restriction] }
    });
    return count > 0;
  }

  /**
   * Returns the read restrictions of {@link ResourceService.readRestrictions},
   * the tenant of the user included, or none when the call runs with internal
   * access (see `withoutPolicies`).
   *
   * @internal
   */
  private async applyReadRestrictions(
    action: Exclude<ActionType, 'create'>,
    data: any
  ): Promise<any> {
    if (arePoliciesSkipped()) {
      return {};
    }
    const restrictions = await this.readRestrictions(action, data);
    // The policy of the view of the call restricts the reads further
    const view = viewPolicy(this._client.name)?.readRestrictions;
    const viewRestrictions = view
      ? await view(currentAuthUser() ?? null, data, action)
      : undefined;
    // As does the tenant of the user, whatever the policies allow
    const conditions = [
      restrictions,
      viewRestrictions,
      tenantRestriction(this._client.name)
    ].filter((where) => where && Object.keys(where).length > 0);
    return conditions.length > 1
      ? { AND: conditions }
      : (conditions[0] ?? restrictions);
  }

  /**
   * Returns the write restrictions of {@link ResourceService.writeRestrictions}
   * over those of the policy of the view of the call, or none when the call runs with internal access (see `withoutPolicies`).
   *
   * @internal
   */
  private async applyWriteRestrictions(
    action: 'create' | 'update',
    data: any
  ): Promise<Partial<Create & Update>> {
    // The tenant of the record wins over every restriction, and is set for the calls with internal access too
    const tenant = tenantWriteData(this._client.name, action, data) as Partial<
      Create & Update
    >;
    if (arePoliciesSkipped()) {
      return tenant;
    }
    const view = viewPolicy(this._client.name)?.writeRestrictions;
    // The restrictions of the model win, so a view narrows what is written and never lifts one of them
    return {
      ...((view && (await view(currentAuthUser() ?? null, data, action))) ??
        {}),
      ...(await this.writeRestrictions(action, data)),
      ...tenant
    };
  }

  /**
   * Maps the relation actions of an update, the tenant included: its relation
   * is never read with the record, so `mapRelationActions` maps no action for
   * it.
   *
   * @internal
   */
  private updateRelationActions(
    data: Record<string, any>,
    current: Record<string, any>
  ): RelationActions {
    const actions = mapRelationActions(
      this._client.name,
      'update',
      data,
      current
    );
    return actions.tenant === undefined && isTenantScoped(this._client.name)
      ? tenantRelationAction(this._client.name, {
          ...actions,
          tenant: data.tenant
        })
      : actions;
  }

  /**
   * Runs the access check of {@link ResourceService.checkAccess}, which always
   * grants the access when the call runs with internal access (see
   * `withoutPolicies`).
   *
   * @internal
   */
  private async applyAccessCheck(
    action: ActionType,
    resource: ReadOne
  ): Promise<boolean> {
    const view = viewPolicy(this._client.name)?.checkAccess;
    if (
      arePoliciesSkipped() ||
      (hasTenantAccess(this._client.name, action) &&
        (await this.checkAccess(action, resource)) &&
        (!view || (await view(currentAuthUser() ?? null, resource, action))))
    ) {
      return true;
    }
    logger.debug(
      {
        model: this._client.name,
        action,
        id: (resource as Resource | undefined)?.id
      },
      'Resource access denied by its policy'
    );
    return false;
  }

  /**
   * Builds the database conditions of a query filter: the mapped filter, its
   * text search, the read restrictions of the action, and the conditions
   * hiding the soft deleted records.
   *
   * @internal
   */
  private async queryConditions(
    action: Exclude<ActionType, 'create'>,
    filter: Query,
    distances?: SpatialDistances
  ): Promise<{ AND: any[] }> {
    assertFilterComplexity(filter, this._client.name);
    const restrictions = await this.applyReadRestrictions(action, filter);
    // The filter of the caller is left as it is, since it may query again with it, i.e. for the next page
    const { searchText, ...fields } = filter as Record<string, any>;
    const textSearch = searchText ? await this.textSearchQuery(searchText) : {};

    // The conditions of the spatial fields are resolved first (see SpatialService),
    // collecting the distances of their `_near` operators
    const spatial = await inject(SpatialService, false)?.resolveFilter(
      fields,
      this._client.name
    );
    spatial?.distances.forEach((byId, field) => distances?.set(field, byId));
    // A relation filter matches the related records their policies let the user read only
    const mapped = mapQueryFilter(spatial?.filter ?? fields, this._client.name);
    const mappedFilter = arePoliciesSkipped()
      ? mapped
      : await restrictRelationFilters(
          mapped,
          this._client.name,
          relatedRestrictions
        );

    return {
      AND: [mappedFilter, textSearch, restrictions, ...this.liveFilters()]
    };
  }

  /**
   * Reads the sort by the distance of a spatial field: the field alone, its
   * records ordered by their distance from the point of its `_near` filter.
   *
   * @throws {ResourceError} `RESOURCE_INVALID_SORT` when the spatial field is
   * sorted by along other fields.
   * @internal
   */
  private distanceSort(
    sort: QuerySort<any>,
    view?: string
  ): { field: string; direction: 'asc' | 'desc' } | undefined {
    const geo = (
      view
        ? readModelOf(this._client.name, view)
        : injectModel(this._client.name, false)
    )?.config.spatial;
    if (!geo || sort === undefined || sort === null) {
      return undefined;
    }

    const entries = sortEntries(sort as any);
    const geoEntry = entries.find(([path]) => geo[path]);
    if (!geoEntry) {
      return undefined;
    }
    if (entries.length > 1) {
      throw new ResourceError(
        ErrorCode.ResourceInvalidSort,
        `Sorting by the distance of '${geoEntry[0]}' takes no other sort field`,
        { field: geoEntry[0] }
      );
    }
    return { field: geoEntry[0], direction: geoEntry[1] };
  }

  /**
   * Lists the ids of the records matching a filter, ordered by the distance of
   * a spatial field from the point of its `_near` filter, then by their id.
   *
   * @throws {ResourceError} `RESOURCE_INVALID_SORT` when the filter has no
   * `_near` operator on the spatial field.
   * @internal
   */
  private async distanceOrderedIds(
    sort: { field: string; direction: 'asc' | 'desc' },
    filter: Query,
    spatialDistances: SpatialDistances
  ): Promise<{ ids: ResourceId[]; query: { AND: any[] } }> {
    const query = await this.queryConditions('query', filter, spatialDistances);
    const distances = spatialDistances.get(sort.field);
    if (!distances) {
      throw new ResourceError(
        ErrorCode.ResourceInvalidSort,
        `Sorting by the distance of '${sort.field}' needs a _near filter on it`,
        { field: sort.field }
      );
    }

    let records: { id: ResourceId }[];
    try {
      records = await this._client.findMany({
        where: query,
        select: { id: true }
      });
    } catch (e) {
      throw this.databaseError(e);
    }

    const sign = sort.direction === 'desc' ? -1 : 1;
    const ids = records
      .map((record) => plainResourceId(record.id))
      .sort(
        (a, b) =>
          sign * (distances.get(a)! - distances.get(b)!) ||
          (a === b ? 0 : a < b ? -1 : 1)
      );
    return { ids, query };
  }

  /**
   * Reads the records of a list of ids in its order.
   *
   * @internal
   */
  private async findByIds<T>(ids: ResourceId[], include: any): Promise<T[]> {
    if (ids.length === 0) {
      return [];
    }
    let records: T[];
    try {
      records = await this._client.findMany({
        where: { id: { in: ids } },
        include
      });
    } catch (e) {
      throw this.databaseError(e);
    }
    const byId = new Map(
      records.map((record: any) => [plainResourceId(record.id), record])
    );
    return ids.map((id) => byId.get(id)).filter(Boolean) as T[];
  }

  /**
   * Queries a page of the records ordered by the distance of a spatial field, see
   * {@link ResourceService.query}. The matching ids are ordered in memory,
   * bounded by `spatial.maxCandidates`, then the records of the page are read.
   *
   * @internal
   */
  private async queryByDistance(
    sort: { field: string; direction: 'asc' | 'desc' },
    options: QueryOptions<ReadMany, Query>
  ): Promise<QueryResponse<ReadMany>> {
    const {
      filter = {} as Query,
      page = 1,
      size = 50,
      cursor,
      totalCount = false
    } = options;

    const distances: SpatialDistances = new Map();
    const { ids, query } = await this.distanceOrderedIds(
      sort,
      filter,
      distances
    );
    const fingerprint = queryFingerprint(this._client.name, query, [
      { [sort.field]: sort.direction }
    ]);
    const decodedCursor = decodeCursor(cursor, fingerprint);

    let start = (page - 1) * size;
    let end = start + size;
    if (decodedCursor) {
      const index = ids.indexOf(decodedCursor.id);
      if (index < 0) {
        throw new ResourceError(
          ErrorCode.ResourceInvalidCursor,
          'Invalid pagination cursor'
        );
      }
      [start, end] = decodedCursor.backward
        ? [Math.max(0, index - size), index]
        : [index + 1, index + 1 + size];
    } else {
      this.checkOffset(start);
    }
    const pageIds = size > 0 ? ids.slice(start, end) : [];

    const inclusions = await this.relationInclusions('query');
    const resources = await this.findByIds<ReadMany>(
      pageIds,
      inclusions.include
    );
    const hasNext = end < ids.length;
    const hasPrev = start > 0;

    setDistances(resources, distances);
    const items = (await this.hideRestricted(resources, inclusions)).map(
      (resource) => this.projectResource(resource)
    );
    this._events.emitResourceEvent(this._client.name, 'query', {
      current: items
    });

    return {
      resultCount: resources.length,
      ...boundedCount(
        totalCount ? ids.length : undefined,
        resourceConfig.COUNT_LIMIT,
        query.AND.some(isTruncatedTextSearch)
      ),
      ...pageCursors(resources, fingerprint, hasNext, hasPrev),
      items
    };
  }

  /**
   * Records the change of a record in the audit log, when it is enabled.
   *
   * @param {string} action The action changing the record.
   * @param {Object} previous The record before the change, none for a create.
   * @param {Object} current The record after the change, none for a delete.
   */
  private auditChange(
    action: 'create' | 'update' | 'delete',
    previous: unknown,
    current: unknown
  ): void {
    const audit = inject(AuditService, false);
    if (audit?.enabled) {
      audit.recordChange(
        this._client.name,
        action,
        previous as Record<string, any> | undefined,
        current as Record<string, any> | undefined
      );
    }
  }

  /**
   * Prepares a resource for the response by resolving the virtual fields of its
   * model and flattening the Prisma `_count` aggregation into the individual
   * relation count fields (i.e. `_count.posts` becomes `postsCount`).
   *
   * @param {Object} resource The resource object as returned by the database
   * client.
   * @return {Object} The same resource with the virtual fields resolved and, if a
   * `_count` selection was present, with a count property per counted relation
   * and the `_count` property removed.
   */
  private projectResource<T>(resource: T): T {
    const projectedResource = projectReadRecord(
      resource,
      this._client.name
    ) as Record<string, any>;

    if (!isPlainObject(projectedResource['_count'])) {
      return projectedResource as T;
    }

    // Create new relation count properties on the resource object
    for (const [key, count] of Object.entries(projectedResource['_count'])) {
      projectedResource[countFieldName(key)] = count;
    }

    delete projectedResource['_count'];

    return projectedResource as T;
  }

  /**
   * Lists the conditions hiding the soft deleted resources from a query. It is
   * empty for a model that deletes its records, so its query and the cursors
   * bound to it stay the same.
   *
   * @return {Object[]} The `deletedAt: null` condition, or no condition.
   */
  private liveFilters(): Record<string, any>[] {
    const liveFilter = liveRecordFilter(this._client.name);
    return Object.keys(liveFilter).length > 0 ? [liveFilter] : [];
  }

  /**
   * Cleans up after records were deleted, once the deleting transaction
   * commits: removes the stored files their fields do not keep, since the
   * storage cannot take part in the transaction, and invalidates the cache of
   * every model they belong to.
   *
   * @param {DeletedRecords} deleted The soft deleted and the removed records.
   */
  private async cleanupDeletedRecords(deleted: DeletedRecords): Promise<void> {
    const fileService = inject(FileService, false);
    const timeSeriesService = inject(TimeSeriesService, false);
    const groups: [boolean, AffectedRecords][] = [
      [true, deleted.soft],
      [false, deleted.hard]
    ];

    for (const [softDeleted, records] of groups) {
      for (const [modelName, ids] of Object.entries(records)) {
        await fileService?.deleteResourcesFiles(modelName, ids, softDeleted);
        if (!softDeleted) {
          await timeSeriesService?.purgeResources(modelName, ids);
        }
        await this._cacheService?.invalidateCache(modelName, 'delete');
      }
    }
  }

  /**
   * Prepares a write payload for the database by removing the virtual fields
   * that have no column, filling in default values for the hidden required
   * scalars of a create action, and recursively applying the same rules to the
   * nested relation and file payloads. Unique key values, arrays of them and null
   * values are left untouched, so the relation actions can still map them to the
   * connect and disconnect operations.
   *
   * @param {'create'|'update'} action The write action the payload is sanitized
   * for. Default values for the hidden required scalars are only applied on a
   * create action.
   * @param {Object} data The write payload to sanitize.
   * @param {string} [resourceName] The name of the model the payload belongs to.
   * Defaults to the model of this service and is set to the related model name
   * when recursing into a nested relation or file payload.
   * @return {Object} A shallow copy of the payload without the virtual fields,
   * with the missing hidden required scalars defaulted, and with the nested
   * payloads sanitized against their own models.
   */
  private sanitizeData<T>(
    action: 'create' | 'update',
    data: T,
    resourceName?: string
  ): T {
    const sanitizedData = { ...data } as Record<string, unknown>;

    const resourceModel = injectModel(resourceName ?? this._client.name, false);
    const relationsModel = resourceModel?.relationsModel;
    const filesModel = resourceModel?.filesModel;

    // Delete virtual fields from data object to avoid database errors
    for (const fieldName of Object.keys(resourceModel?.config?.virtual ?? {})) {
      delete sanitizedData[fieldName];
    }

    // Map default values for hidden scalars if a property is required without
    // a provided default value, and scalar values are not set yet, this is only
    // required for create actions
    for (const [fieldName, scalar] of Object.entries(
      resourceModel?.config?.scalars ?? {}
    )) {
      if (
        action === 'create' &&
        scalar.hidden &&
        scalar.required !== false &&
        scalar.default === undefined &&
        sanitizedData[fieldName] === undefined
      ) {
        sanitizedData[fieldName] = defaultScalarValue(scalar);
      }
    }

    // Recursively sanitize nested objects and arrays of objects
    for (const key in sanitizedData) {
      const value = sanitizedData[key];

      const relationSchema = extractSchemaProperties(relationsModel, key);
      const fileSchema = extractSchemaProperties(filesModel, key);

      // Only nested resource payloads are sanitized. Unique key values, arrays
      // of them and null values are left untouched, so the relation actions can
      // still map them to connect and disconnect operations.
      if (isPlainObject(value) || (isArray(value) && isPlainObject(value[0]))) {
        const resourceName = extractResourceName(relationSchema ?? fileSchema);
        if (resourceName) {
          sanitizedData[key] = isArray(value)
            ? (value.map((item: any) =>
                this.sanitizeData(action, item, resourceName)
              ) as any)
            : this.sanitizeData(action, value, resourceName);
        }
      }
    }

    return sanitizedData as T;
  }

  /**
   * Runs the operation of every item one after another in a single
   * transaction, or in the current one, which rolls back on the first error.
   *
   * @internal
   */
  private async bulk<I>(
    items: I[],
    operation: (item: I) => Promise<ReadOne | undefined>,
    prepare?: () => Promise<void>
  ): Promise<ReadOne[]> {
    try {
      const results = await this._db.client().$transaction(
        async () => {
          await prepare?.();

          const results: ReadOne[] = [];
          for (const item of items) {
            const result = await operation(item);
            if (result !== undefined) {
              results.push(result);
            }
          }
          return results;
        },
        { timeout: resourceConfig.BULK_TRANSACTION_TIMEOUT }
      );
      logger.debug(
        { model: this._client.name, count: results.length },
        'Bulk operation committed'
      );
      return results;
    } catch (e) {
      // The errors of the items are translated already, which leaves the
      // errors of the transaction itself, i.e. its timeout
      throw this.databaseError(e);
    }
  }

  /**
   * Returns the ids of the given ones that exist and are not soft deleted,
   * regardless of the read restrictions.
   *
   * @internal
   */
  private async liveIds(ids: ResourceId[]): Promise<ResourceId[]> {
    const records: { id: ResourceId }[] = await this._client.findMany({
      where: { id: { in: ids }, ...liveRecordFilter(this._client.name) },
      select: { id: true }
    });
    return records.map((record) => record.id);
  }

  /**
   * Refuses an offset page beyond `resource.maxOffset`, whose skipped records the database reads one by one.
   *
   * @internal
   */
  private checkOffset(offset: number): void {
    const max = resourceConfig.MAX_OFFSET;
    if (offset > max) {
      throw new ResourceError(
        ErrorCode.ResourceOffsetTooLarge,
        `The page skips ${offset} records, more than the ${max} of resource.maxOffset: follow the nextCursor of the pages instead`,
        { model: this._client.name, offset, max }
      );
    }
  }

  /**
   * The model delegate of the current transaction, or of the connection outside
   * of one, resolved per call.
   *
   * @internal
   */
  private get _client(): ResourceClient {
    return delegateOf(this._db.client(), this._modelKey);
  }

  /**
   * Translates the error of a database operation, a record removed after it
   * was read, i.e. by a concurrent delete, being one not found.
   *
   * @internal
   */
  private databaseError(error: unknown, id?: ResourceId): unknown {
    const translated = toDatabaseError(error, this._client.name);
    if (
      isAppweaverError(translated) &&
      translated.is(ErrorCode.DatabaseRecordNotFound)
    ) {
      return new ResourceError(
        ErrorCode.ResourceNotFound,
        `${this._client.name} not found`,
        { model: this._client.name, id },
        { cause: translated.cause }
      );
    }
    return translated;
  }

  /** The `updatedAt` read by a write with `ifMatch`, so a concurrent write fails it. @internal */
  private versionWhere(
    current: Record<string, any>,
    options: WriteOptions
  ): Record<string, unknown> {
    return options.ifMatch !== undefined && current.updatedAt
      ? { updatedAt: current.updatedAt }
      : {};
  }

  /** A record no longer found by the version a write with `ifMatch` read: changed concurrently. @internal */
  private versionConflict(
    error: unknown,
    id: ResourceId,
    options: WriteOptions
  ): unknown {
    if (
      options.ifMatch !== undefined &&
      (error as { code?: string })?.code === 'P2025'
    ) {
      return new ResourceError(
        ErrorCode.ResourcePreconditionFailed,
        `${this._client.name} ${String(id)} changed since it was read`,
        { model: this._client.name, id, updatedAt: null },
        { cause: error }
      );
    }
    return error;
  }

  /** The table of the model and the Prisma types of its scalar columns, from the data model of the client. @internal */
  private tableColumns(): { table: string; columns: ColumnTypes } | undefined {
    const model =
      this._db.client<any>()._runtimeDataModel?.models?.[this._client.name];
    if (!model) {
      return undefined;
    }
    return {
      table: model.dbName ?? this._client.name,
      columns: new Map(
        (model.fields as { name: string; kind: string; type: string }[])
          .filter((field) => field.kind === 'scalar')
          .map((field) => [field.name, field.type])
      )
    };
  }

  /** The aggregate statement of a `where`, undefined for one it cannot compile. @internal */
  private aggregateSql(
    where: Record<string, any>,
    dateField: string,
    operations: AggregationOperations,
    periods: AggregationRange[]
  ): { sql: Sql; columns: ColumnTypes } | undefined {
    const target = this.tableColumns();
    if (!target) {
      return undefined;
    }
    const { table, columns } = target;
    const type = resolveDatabaseType(databaseConfig.TYPE, databaseConfig.URL);
    const dialect = aggregateDialect(type, postgresSchema(type));
    const condition = compileWhere(where, dialect, columns);
    if (!condition) {
      return undefined;
    }
    return {
      sql: aggregateStatement(
        dialect,
        table,
        condition,
        dateField,
        operations,
        periods,
        columns
      ),
      columns
    };
  }

  /** Runs the aggregate statement, a period without a record counting none. @internal */
  private async runAggregateSql(
    statement: { sql: Sql; columns: ColumnTypes },
    operations: AggregationOperations,
    periods: AggregationRange[]
  ): Promise<{ total: PeriodResult; items: PeriodResult[] }> {
    const rows = await this._db
      .client()
      .$queryRaw<Record<string, unknown>[]>(statement.sql);
    const byPeriod = new Map(rows.map((row) => [Number(row[PERIOD]), row]));
    const result = (index: number) =>
      mapAggregateRow(byPeriod.get(index), operations, statement.columns);
    const total = result(-1);
    return {
      total,
      items:
        periods.length > 1
          ? periods.map((_, index) => result(index))
          : periods.map(() => total)
    };
  }

  /** Aggregates the range and every period with Prisma, for a `where` the statement cannot express. @internal */
  private async aggregatePeriods(
    where: Record<string, any>,
    dateField: string,
    operations: AggregationOperations,
    periods: AggregationRange[]
  ): Promise<{ total: PeriodResult; items: PeriodResult[] }> {
    // The boundary records hold the first and last values the database cannot aggregate
    const aggregateRange = async (txModel: any, rangeWhere: any) => {
      const result = await txModel.aggregate({
        ...operations.aggregate,
        where: rangeWhere
      });
      const boundaries = await readAggregationBoundaries(
        txModel,
        rangeWhere,
        dateField,
        operations,
        aggregationRecordCount(result)
      );
      return { ...result, ...boundaries };
    };

    return this._db.client().$transaction(async (tx) => {
      const txModel = delegateOf(tx, this._client.name);
      const total = await aggregateRange(txModel, where);
      if (periods.length <= 1) {
        return { total, items: periods.map(() => total) };
      }
      const items = await Promise.all(
        periods.map((period) =>
          aggregateRange(txModel, {
            AND: [where, { [dateField]: { gte: period.from, lt: period.to } }]
          })
        )
      );
      return { total, items };
    });
  }
}

/**
 * Sets the distance of each record from the point of the `_near` filter of a spatial field, as its `<field>Distance`.
 */
function setDistances(resources: any[], distances: SpatialDistances): void {
  for (const [field, byId] of distances) {
    for (const resource of resources) {
      const distance = byId.get(plainResourceId(resource.id));
      if (distance !== undefined) {
        resource[distanceFieldName(field)] = distance;
      }
    }
  }
}

/**
 * The read restrictions of a related model for the current user, those of its `query` action unless given, through a
 * view of it.
 */
async function relatedRestrictions(
  modelName: string,
  view?: string,
  action?: 'query' | 'update' | 'delete'
): Promise<Record<string, any> | undefined> {
  return relatedService(modelName)?.inclusionRestrictions?.(view, action);
}

/** The update and delete policies of the related models, applied to the records a relation write changes or deletes. */
const relatedChangePolicy: RelatedChangePolicy = {
  restrictionsOf: relatedRestrictions,
  assertAccess: async (modelName, view, action, record) =>
    relatedService(modelName)?.assertRelatedChangeAccess?.(
      action,
      record,
      view
    ),
  updateDataOf: async (modelName, view, id, data) => {
    const service = relatedService(modelName);
    return service?.inlineUpdateData
      ? service.inlineUpdateData(id, data, view)
      : data;
  }
};

/** The service of a model declaring none of its own. */
class ModelService extends ResourceService {}

/** The services of the models declaring none, created once for each model. */
const modelServices = new WeakMap<object, ModelService>();

/**
 * The service of a related model. A model without one still has its policy and its tenant, which a plain service
 * applies.
 */
function relatedService(modelName: string): ResourceService | undefined {
  const service = injectService(modelName, false) as
    | ResourceService
    | undefined;
  if (
    service ||
    !(injectPolicy(modelName, false) || isTenantScoped(modelName))
  ) {
    return service;
  }
  const model = injectModel(modelName);
  let plain = modelServices.get(model);
  if (!plain) {
    plain = new ModelService(modelName);
    modelServices.set(model, plain);
  }
  return plain;
}

/** The data of a record of a related model created inline, as the create policy of that model writes it. */
async function relatedCreateData(
  modelName: string,
  data: Record<string, any>
): Promise<Record<string, any>> {
  const service = relatedService(modelName);
  return service?.inlineCreateData ? service.inlineCreateData(data) : data;
}

/** The model delegate of a Prisma client, or of the client of a transaction, by its model key. */
function delegateOf(client: object, modelKey: string): ResourceClient {
  return (client as Record<string, ResourceClient>)[modelKey];
}

/**
 * The total count of a query response, `count` being counted up to one record past the limit, and not exact when the
 * full-text search of the query was cut at `resource.textSearchMaxMatches`.
 */
function boundedCount(
  count: number | undefined,
  limit: number,
  truncated: boolean
): { totalCount: number | null; totalCountExact: boolean | null } {
  if (count === undefined) {
    return { totalCount: null, totalCountExact: null };
  }
  return count > limit
    ? { totalCount: limit, totalCountExact: false }
    : { totalCount: count, totalCountExact: !truncated };
}
