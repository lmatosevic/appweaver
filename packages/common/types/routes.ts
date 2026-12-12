import { AuthType, QueryMethod } from '../enums';
import { ErrorCode } from '../errors/error-code';
import { AuditCategory } from './audit';
import { ResourceEventAction } from './policy';
import { ModelName } from './registry';

export type RouteSchema = {
  tags?: string[];
  security?: any[];
  summary?: string;
  description?: string;
  consumes?: string[];
  body?: unknown;
  querystring?: unknown;
  params?: unknown;
  headers?: unknown;
  response?: unknown;
} & {
  [key: `x-${string}`]: any;
};

export type RouteRateLimitFn =
  | ((req: any, key: string) => Promise<number>)
  | ((req: any, key: string) => number);

export type RateLimitConfig =
  | false
  | {
      /** Maximum number of requests allowed per window */
      max?: number | RouteRateLimitFn;
      /** Duration of the rate limit window */
      timeWindow?: number | string | RouteRateLimitFn;
      /** IPs or keys exempt from rate limiting */
      allowList?:
        | string[]
        | ((req: any, key: string) => boolean | Promise<boolean>);
      /** Custom function to derive the rate limit key from the request */
      keyGenerator?: (req: any) => string | number | Promise<string | number>;
      /** Fail instead of skipping the limit while the store is unavailable, i.e. a login or an expensive call */
      secure?: boolean;
      /** Skip the limit while the store is unavailable, overriding the config and `secure` */
      skipOnError?: boolean;
    };

export type RecaptchaConfig = {
  /** Enable reCAPTCHA verification for this route. reCAPTCHA for this route can
   * also be enabled if the `recaptchaAction ` value is provided */
  recaptcha?: boolean;
  /** reCAPTCHA action name for score validation */
  recaptchaAction?: string;
};

export type TurnstileConfig = {
  /** Enable Cloudflare Turnstile verification for this route. Turnstile for
   * this route can also be enabled if the `turnstileAction` value is provided */
  turnstile?: boolean;
  /** Turnstile action name the token must have been issued for */
  turnstileAction?: string;
};

/** The bot checks of a route: reCAPTCHA and Cloudflare Turnstile. */
export type CaptchaConfig = RecaptchaConfig & TurnstileConfig;

export type RouteConfig = {
  /** Error codes the route responds with besides the ones of the framework, i.e. the ones a service hook throws,
   * listed in the error responses of its OpenAPI schema */
  errorCodes?: ErrorCode[];
  /** Allow unauthenticated access. If any of the `auth`, `roles` or
   * `permissions` properties are set, they will be ignored. */
  public?: boolean;
  /** Roles required to access this route */
  roles?: string[];
  /** Permissions required to access this route */
  permissions?: string[];
  /** Accepted authentication strategies */
  auth?: (string | AuthType)[];
  /** Rate limit configuration for this route */
  rateLimit?: RateLimitConfig;
  /** The audit log of the route: `false` leaves its requests and the changes they make out, an object sets the
   * category and the action of its entries (default: from the route and its method) */
  audit?: boolean | RouteAuditConfig;
  /** The response compression of the route: `false` sends it as it is, an object overrides the `server.compression`
   * config for it (default: the config; `false` for the authentication routes) */
  compress?: boolean | RouteCompressConfig;
  /** The time the route may take to respond, in milliseconds, `0` for none (default: `server.requestTimeout`, or
   * `server.transferTimeout` for the routes transferring files) */
  timeout?: number;
} & CaptchaConfig;

/** A content encoding of the response compression. */
export type CompressionEncoding = 'zstd' | 'br' | 'gzip' | 'deflate';

/** The response compression of a route, merged over the `server.compression` config. */
export type RouteCompressConfig = {
  /** The size from which a response is compressed, in bytes or with a unit (`'4KB'`) */
  threshold?: number | string;
  /** The encodings in the order of preference, among those the client accepts */
  encodings?: CompressionEncoding[];
  /** The level of each encoding (`gzip` also sets the one of `deflate`) */
  levels?: Partial<Record<'zstd' | 'br' | 'gzip', number>>;
};

/** The audit log entries of the requests of a route. */
export type RouteAuditConfig = {
  /** The category of the entries, i.e. `auth` for a sign-in route of the application */
  category?: AuditCategory;
  /** The action of the entries, i.e. `invoice.send` */
  action?: string;
};

/** Who a cached response is served to. */
export type RouteCacheScope = 'public' | 'user' | 'shared';

/** The response cache of a route. */
export type RouteCache = {
  /** Who an entry is served to: `public` for a route without authentication, `user` for an entry per user (the
   * default of an authenticated route), `shared` for one entry served to every user the route lets in, accepted
   * only for a response that cannot depend on the user (default: `public` for a public route, otherwise `user`) */
  scope?: RouteCacheScope;
  /** Time to live in milliseconds (default: `cache.ttl` config) */
  ttl?: number;
  /** Custom cache key or factory, replacing the one built from the request */
  key?: string | ((req: any, user: any) => string);
  /** Skip automatic cache invalidation */
  skipInvalidation?: boolean;
  /** Model whose changes, and the ones of the models it includes, evict the entries */
  modelName?: string;
  /** Model names whose changes evict the entries */
  relations?: string[];
};

export type RouteCacheConfig = {
  /** Cache the responses: `true` with the defaults, or the options of the cache */
  cache?: boolean | RouteCache;
};

/** The cache options of a resource route, whose key and models the route sets. */
export type ResourceRouteCache = Pick<
  RouteCache,
  'scope' | 'ttl' | 'skipInvalidation'
>;

export type ReadRouteConfig = RouteConfig & {
  /** Cache the responses: `true` with the defaults, or the options of the cache */
  cache?: boolean | ResourceRouteCache;
};

export type QueryRouteConfig = ReadRouteConfig & {
  /** HTTP methods the route is registered for (default: `RESOURCE_QUERY_METHOD`
   * or `RESOURCE_AGGREGATE_METHOD` config) */
  method?: QueryMethod | `${QueryMethod}`;
};

export type BulkRouteConfig = RouteConfig & {
  /** Maximum number of items a request accepts (default:
   * `RESOURCE_BULK_MAX_ITEMS` config) */
  maxItems?: number;
  /** Respond with the applied records, or only with their count when `false`
   * (default: `RESOURCE_BULK_RETURN_RECORDS` config) */
  returnRecords?: boolean;
};

/** The config of a route a model has for its file or time series fields, registered with its action unless excluded. */
export type ModelRouteConfig = RouteConfig & {
  /** Leave this route out, though the model has the fields it serves */
  exclude?: boolean;
};

export type SeriesWriteRouteConfig = ModelRouteConfig & {
  /** Maximum number of points a request accepts (default: `TIMESERIES_MAX_POINTS_PER_WRITE` config) */
  maxPoints?: number;
  /** Accept the `ingest=direct` query parameter, writing the points in the request instead of queueing them
   * (default: `true`) */
  allowDirect?: boolean;
};

/** Who may use a realtime part: a channel, the resource events of a model or an action. */
export type RealtimeAccess = {
  /** Allow the anonymous clients. If any of the `roles` or `permissions`
   * properties are set, they will be ignored. */
  public?: boolean;
  /** Roles required, any of them */
  roles?: string[];
  /** Permissions required, any of them */
  permissions?: string[];
};

/** An action whose events are exposed, with an access of its own replacing the access of the `events`. */
export type ResourceEventActionConfig = RealtimeAccess & {
  /** The action, `create`, `update` or `delete`. */
  action: ResourceEventAction;
};

/** The resource events a model exposes to the realtime connections, as the `resource:<Model>.<action>` channels. The
 * access of an action (`public`, `roles`, `permissions`) is the one of its object, else of the `events`, else of the
 * `find` route. */
export type ResourceEventsConfig = RealtimeAccess & {
  /** The actions whose events are exposed, or objects with their own access, i.e.
   * `['create', { action: 'update', public: true }]`. */
  actions: (ResourceEventAction | ResourceEventActionConfig)[];
};

/** A resource action exposed as a tool of the MCP server of `@appweaver/mcp`. */
export type ResourceMcpAction =
  | 'find'
  | 'query'
  | 'aggregate'
  | 'create'
  | 'update'
  | 'delete';

/** An exposed MCP action with an access and a description of its own. */
export type ResourceMcpActionConfig = RealtimeAccess & {
  action: ResourceMcpAction;
  /** The description of the tool, read by the agents. Default: generated */
  description?: string;
};

/** The actions of a model exposed as the tools of the MCP server of `@appweaver/mcp`. The access of an action
 * (`public`, `roles`, `permissions`) is the one of its object, else of the `mcp` config, else of its API route. */
export type ResourceMcpConfig = RealtimeAccess & {
  /** The exposed actions, or objects with their own access and description. `update` and `delete` are
   * destructive, exposed only with `mcp.destructiveEnabled` */
  actions: (ResourceMcpAction | ResourceMcpActionConfig)[];
  /** What the resource is, added to the descriptions of its tools */
  description?: string;
  /** Fields left out of the records the tools return, of their filters, sorts and aggregations, and of the data the
   * create and update tools accept */
  exclude?: string[];
  /** The maximum records a query returns. Default: `mcp.maxLimit` */
  maxLimit?: number;
  /** Cache the results of the `find`, `query` and `aggregate` tools with `mcp.cache.enabled`: `false` turns it off,
   * a number sets their time-to-live in milliseconds. Default: `true` (`mcp.cache.ttl`) */
  cache?: boolean | number;
};

/** An action of the resource routes of a model, registered when listed in its `actions`. */
export type ResourceAction =
  | 'find'
  | 'query'
  | 'aggregate'
  | 'create'
  | 'update'
  | 'replace'
  | 'delete'
  | 'export'
  | 'bulkCreate'
  | 'bulkUpdate'
  | 'bulkReplace'
  | 'bulkDelete'
  | 'fileUpload'
  | 'fileDelete'
  | 'fileVersions'
  | 'fileVersionDelete'
  | 'seriesWrite'
  | 'seriesQuery'
  | 'seriesDelete';

export type ResourceRoutesConfig = {
  /** Resource model name */
  modelName: ModelName;
  /** URL path prefix for this resource, `<view>/<plural model>` by default for a view */
  path?: string;
  /** The view of the model the routes read and write through, its schemas, filters and policy (see
   * `ModelViewConfig`); the model itself without one */
  view?: string;
  /** The actions whose routes are registered, `crud` standing for `find`, `query`, `create`, `update`, `replace` and
   * `delete`, `files` for the routes of the file fields (`fileUpload`, `fileDelete`, `fileVersions`,
   * `fileVersionDelete`) and `series` for the time series routes (`seriesWrite`, `seriesQuery`, `seriesDelete`), i.e.
   * `['crud', 'files', 'export']` or `['find', 'query']`. The file and time series routes are registered only when
   * listed and the model has such fields; the file routes of a view only when it reads (`fileVersions`) or writes
   * (the others) every file field of the model, the time series routes never for a view. Default: `['crud']` */
  actions?: (ResourceAction | 'crud' | 'files' | 'series')[];
  /** Config applied to every route, unless the route sets the option itself.
   * Options a route does not support (i.e. caching on a write route) are skipped */
  defaults?: QueryRouteConfig;
  /** Config for the find-by-ID route */
  find?: ReadRouteConfig;
  /** Config for the list/query route */
  query?: QueryRouteConfig;
  /** Config for the aggregate route */
  aggregate?: QueryRouteConfig;
  /** Config for the create route */
  create?: RouteConfig;
  /** Config for the update route (PATCH), updating the given fields. The
   * replace routes inherit it */
  update?: RouteConfig;
  /** Config for the replace route (PUT), replacing the whole resource.
   * Inherits the `update` config, which it overrides */
  replace?: RouteConfig;
  /** Config for the delete route */
  delete?: RouteConfig;
  /** Config for the export route */
  export?: RouteConfig;
  /** Config for the file upload route, registered with the `fileUpload` action for a model with `files` */
  fileUpload?: ModelRouteConfig;
  /** Config for the file delete route, registered with the `fileDelete` action for a model with `files` */
  fileDelete?: ModelRouteConfig;
  /** Config for the route listing the versions of a file (`GET /:id/file-versions`), registered with the
   * `fileVersions` action and `storage.versions.enabled` for a model with a versioned file field */
  fileVersions?: ModelRouteConfig;
  /** Config for the route deleting versions of files (`POST /:id/delete-file-versions`), registered with the
   * `fileVersionDelete` action and `storage.versions.enabled` for a model with a versioned file field. Inherits the
   * `fileDelete` config */
  fileVersionDelete?: ModelRouteConfig;
  /** Config for the time series write routes, of one resource (`POST /:id/series`) and of many (`POST /series`).
   * Registered with the `seriesWrite` action for a model with `series` fields */
  seriesWrite?: SeriesWriteRouteConfig;
  /** Config for the time series query routes, of one resource (`GET /:id/series`) and of many
   * (`POST /series/query`), registered with the `seriesQuery` action */
  seriesQuery?: ModelRouteConfig;
  /** Config for the time series delete route (`POST /:id/delete-series`), registered with the `seriesDelete`
   * action */
  seriesDelete?: ModelRouteConfig;
  /** Config for the bulk create route, registered with the `bulkCreate` action */
  bulkCreate?: BulkRouteConfig;
  /** Config for the bulk update route (PATCH), registered with the `bulkUpdate` action. Inherits the `update`
   * config, and the bulk replace route inherits it */
  bulkUpdate?: BulkRouteConfig;
  /** Config for the bulk replace route (PUT), registered with the `bulkReplace` action. Inherits the `update`,
   * `replace` and `bulkUpdate` config, in that order, which it overrides */
  bulkReplace?: BulkRouteConfig;
  /** Config for the bulk delete route, registered with the `bulkDelete` action */
  bulkDelete?: BulkRouteConfig;
  /** The resource events exposed to the realtime connections of `@appweaver/realtime`, none unless set */
  events?: ResourceEventsConfig;
  /** The actions exposed as tools of the MCP server of `@appweaver/mcp`, none unless set */
  mcp?: ResourceMcpConfig;
};

export type ResourceSchemaConfig = {
  /** Schema for finding one or more resources */
  findSchema: RouteSchema;
  /** Schema for querying resources based on specific criteria */
  querySchema: RouteSchema;
  /** Schema for aggregation operations on resources */
  aggregateSchema: RouteSchema;
  /** Schema for querying resources with query parameters */
  queryGetSchema: RouteSchema;
  /** Schema for aggregation operations with query parameters */
  aggregateGetSchema: RouteSchema;
  /** Schema for creating a new resource */
  createSchema: RouteSchema;
  /** Schema for updating the given fields of an existing resource (PATCH) */
  updateSchema: RouteSchema;
  /** Schema for replacing an existing resource as a whole (PUT) */
  replaceSchema: RouteSchema;
  /** Schema for deleting a resource */
  deleteSchema: RouteSchema;
  /** Schema for exporting resource data */
  exportSchema: RouteSchema;
  /** Schema for handling file uploads related to a resource */
  fileUploadSchema: RouteSchema;
  /** Schema for handling file deletions related to a resource */
  fileDeleteSchema: RouteSchema;
  /** Schema for listing the versions of a file of a resource */
  fileVersionsSchema: RouteSchema;
  /** Schema for deleting versions of the files of a resource */
  fileVersionDeleteSchema: RouteSchema;
  /** Schema for writing the time series points of a resource, for a model with series fields */
  seriesWriteSchema?: RouteSchema;
  /** Schema for writing the time series points of many resources */
  seriesBulkWriteSchema?: RouteSchema;
  /** Schema for querying the time series points of a resource */
  seriesQuerySchema?: RouteSchema;
  /** Schema for querying the time series points of many resources */
  seriesBulkQuerySchema?: RouteSchema;
  /** Schema for deleting the time series points of a resource */
  seriesDeleteSchema?: RouteSchema;
  /** Schema for creating many resources at once */
  bulkCreateSchema: RouteSchema;
  /** Schema for updating the given fields of many resources at once (PATCH) */
  bulkUpdateSchema: RouteSchema;
  /** Schema for replacing many resources at once (PUT) */
  bulkReplaceSchema: RouteSchema;
  /** Schema for deleting many resources at once */
  bulkDeleteSchema: RouteSchema;
};
