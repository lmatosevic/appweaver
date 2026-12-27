import { AggregateResponse, AggregateSelect } from './aggregate';
import { QuerySort } from './sort';
import { ResourceId } from './resource-id';
import { ModelName } from './registry';

export type QueryResponse<T> = {
  /** Number of items returned on this page */
  resultCount: number;
  /** Total number of matching items, up to `resource.countLimit`; null unless the query asked for it */
  totalCount: number | null;
  /** Whether the total count is exact, `false` when it stopped at `resource.countLimit`; null when not counted */
  totalCountExact: boolean | null;
  /** Cursor fetching the page after this one, null on the last page */
  nextCursor: string | null;
  /** Cursor fetching the page before this one, null on the first page */
  prevCursor: string | null;
  /** Paginated result items */
  items: T[];
};

/** The options of a resource query. */
export type QueryOptions<T = any, Q = any> = {
  /** The query filter, typed by `QueryFilter` */
  filter?: Q;
  /** The one-based page number, ignored when a cursor is given (default: `1`) */
  page?: number;
  /** The maximum number of results per page (default: `50`) */
  size?: number;
  /** The fields to sort by (default: `-createdAt`) */
  sort?: QuerySort<T>;
  /** The cursor of the page to return, as issued in an earlier response. Takes precedence over `page` */
  cursor?: string | null;
  /** Whether to count the matching resources, up to `resource.countLimit` (default: `false`); ask on the first page */
  totalCount?: boolean;
};

/** The options of a resource aggregation. */
export type AggregateOptions<T = any, S = AggregateSelect<T>, Q = any> = {
  /** The aggregation operations to perform per field */
  select: S;
  /** The query filter, typed by `QueryFilter` */
  filter?: Q;
  /** The date field of the range and the periods (default: `createdAt`) */
  dateField?: string;
  /** The ISO date string of the range start, inclusive (default: none, or the earliest record with an `interval`) */
  from?: string;
  /** The ISO date string of the range end, exclusive (default: none, or after the latest record with an `interval`) */
  to?: string;
  /** The length of a period, an amount and a unit of `s`, `m`, `h`, `d`, `w`, `mo` or `y` (i.e. `'1d'`); without it,
   * only the total is aggregated */
  interval?: string;
};

/** The options of a write of one resource. */
export type WriteOptions = {
  /** The version of the resource the write is based on, its `updatedAt` (a `Date`, an ISO string or the `ETag` of a
   * response, `*` for any): a resource changed since fails with `RESOURCE_PRECONDITION_FAILED` */
  ifMatch?: Date | string;
};

/** An item of a bulk update or replacement: the id of the resource and its data. */
export type BulkItem<T> = {
  /** The id of the resource */
  id: ResourceId;
  /** The data to update or replace the resource with */
  data: T;
};

/** The response of a bulk route not returning the records, which either applies every item or none. */
export type BulkResponse = {
  /** Whether every item was applied, always true, since a failed bulk responds with an error */
  success: boolean;
  /** The number of resources created, updated, or deleted */
  count: number;
};

export type ServiceHookResponse = void | Promise<void>;

export type ResourceServiceConfig<T = any, C = any, U = any> = {
  /** Resource model name */
  modelName: ModelName;
  /** Hook called before fetching a single resource */
  beforeFind?: (id: ResourceId) => ServiceHookResponse;
  /** Hook called before a list query, with the query options it may change */
  beforeQuery?: (options: QueryOptions<T>) => ServiceHookResponse;
  /** Hook called before an aggregate query, with the aggregation options it may change */
  beforeAggregate?: (
    options: AggregateOptions<T, AggregateSelect<T>>
  ) => ServiceHookResponse;
  /** Hook called before creating a resource, once the policy allows it, with the data its write restrictions leave */
  beforeCreate?: (data: C) => ServiceHookResponse;
  /** Hook called before updating or replacing a resource, once the policy allows it, with the data its write
   * restrictions leave */
  beforeUpdate?: (id: ResourceId, data: U) => ServiceHookResponse;
  /** Hook called before deleting a resource, once the policy allows it */
  beforeDelete?: (id: ResourceId) => ServiceHookResponse;
  /** Hook called after fetching a single resource */
  afterFind?: (resource: T) => ServiceHookResponse;
  /** Hook called after a list query */
  afterQuery?: (response: QueryResponse<T>) => ServiceHookResponse;
  /** Hook called after an aggregate query */
  afterAggregate?: (response: AggregateResponse<T>) => ServiceHookResponse;
  /** Hook called after creating a resource, with the data it was created from, as `beforeCreate` left it */
  afterCreate?: (resource: T, data: C) => ServiceHookResponse;
  /** Hook called after updating or replacing a resource, with the state it had before the update */
  afterUpdate?: (resource: T, previous: T) => ServiceHookResponse;
  /** Hook called after deleting a resource */
  afterDelete?: (resource: T) => ServiceHookResponse;
  /** The text search of the `searchText` of a query filter: a full-text index of the fields (`{ mode: 'fts' }`), or a
   * Prisma filter, its `'{input}'` replaced with the text, or a function building one */
  textSearch?: FullTextSearchConfig | any | ((input: string) => any);
};

/** The full-text index of the text fields of a model, matching the words of a `searchText`. */
export type FullTextSearchConfig = {
  /** Matches the text with the full-text index of the database (FTS5, `tsvector`, `FULLTEXT`, SQL Server full-text) */
  mode: 'fts';
  /** The text fields indexed */
  fields: string[];
  /** The text search configuration of PostgreSQL (default: `simple`), and the language of the columns on SQL Server */
  language?: string;
};
