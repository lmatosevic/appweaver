import {
  BulkRouteConfig,
  CRUD_ACTIONS,
  FILE_ACTIONS,
  QueryRouteConfig,
  RealtimeAccess,
  ResourceAction,
  ResourceRoutesConfig,
  SERIES_ACTIONS,
  SeriesWriteRouteConfig
} from '@appweaver/common';
import { BulkRouteName } from './query-params-util';

/** The routes of a resource, each configurable on its own. */
export type ResourceRouteName =
  | 'find'
  | 'query'
  | 'aggregate'
  | 'create'
  | 'update'
  | 'replace'
  | 'delete'
  | 'export'
  | 'fileUpload'
  | 'fileDelete'
  | 'fileVersions'
  | 'fileVersionDelete'
  | 'seriesWrite'
  | 'seriesQuery'
  | 'seriesDelete'
  | BulkRouteName;

/** The config of any resource route. */
export type ResourceRouteConfig = QueryRouteConfig &
  Pick<BulkRouteConfig, 'maxItems' | 'returnRecords'> &
  Pick<SeriesWriteRouteConfig, 'maxPoints' | 'allowDirect' | 'exclude'>;

const READ_ROUTES: ResourceRouteName[] = ['find', 'query', 'aggregate'];
const QUERY_ROUTES: ResourceRouteName[] = ['query', 'aggregate'];
const CACHE_OPTIONS = ['cache'] as const;

// The routes each route inherits its config from, the most generic one first
const ROUTE_PARENTS: Partial<Record<ResourceRouteName, ResourceRouteName[]>> = {
  replace: ['update'],
  fileVersionDelete: ['fileDelete'],
  bulkCreate: ['create'],
  bulkUpdate: ['update'],
  bulkReplace: ['update', 'replace', 'bulkUpdate'],
  bulkDelete: ['delete']
};

// Options that override each other (i.e. `public` ignores `roles`), so a route
// setting any of them inherits none of the group from the defaults
const OPTION_GROUPS: (keyof ResourceRouteConfig)[][] = [
  ['public', 'roles', 'permissions', 'auth'],
  ['recaptcha', 'recaptchaAction'],
  ['turnstile', 'turnstileAction']
];

/**
 * Merges the default config of a resource into the config of one of its
 * routes. The route options take precedence, and the defaults a route does not
 * support are skipped.
 *
 * @param {ResourceRouteName} routeName The route to build the config for.
 * @param {QueryRouteConfig} [defaults] The default config of the resource routes.
 * @param {ResourceRouteConfig} [config] The config of the route.
 * @return {ResourceRouteConfig} The merged route config.
 */
export function mergeRouteDefaults(
  routeName: ResourceRouteName,
  defaults: QueryRouteConfig = {},
  config: ResourceRouteConfig = {}
): ResourceRouteConfig {
  const own = Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== undefined)
  ) as ResourceRouteConfig;
  const inherited: Partial<Record<keyof ResourceRouteConfig, unknown>> = {
    ...defaults
  };

  if (!READ_ROUTES.includes(routeName)) {
    CACHE_OPTIONS.forEach((option) => delete inherited[option]);
  }
  if (!QUERY_ROUTES.includes(routeName)) {
    delete inherited.method;
  }
  for (const group of OPTION_GROUPS) {
    if (group.some((option) => own[option] !== undefined)) {
      group.forEach((option) => delete inherited[option]);
    }
  }

  return { ...inherited, ...own } as ResourceRouteConfig;
}

const ACTION_GROUPS: Record<string, readonly ResourceAction[]> = {
  crud: CRUD_ACTIONS,
  files: FILE_ACTIONS,
  series: SERIES_ACTIONS
};

/**
 * Resolves the actions whose routes a model registers: its `actions`, `crud` standing for the CRUD actions, `files`
 * for the file actions and `series` for the time series ones, or the CRUD actions without `actions`.
 *
 * @param {Object} [routesConfig={}] The config of the resource routes.
 * @return {Set<ResourceAction>} The actions.
 */
export function resourceActions(
  routesConfig: Pick<ResourceRoutesConfig, 'actions'> = {}
): Set<ResourceAction> {
  return new Set(
    (routesConfig.actions ?? ['crud']).flatMap(
      (action) => ACTION_GROUPS[action] ?? [action as ResourceAction]
    )
  );
}

/**
 * Resolves the config of a resource route, merging the defaults and the config
 * of each route it inherits from, then its own. The replace route inherits the
 * update route, a bulk route its single route, and the bulk replace route the
 * update, replace and bulk update routes, in that order.
 *
 * @param {ResourceRouteName} routeName The route to resolve the config of.
 * @param {Object} [routesConfig={}] The config of the resource routes.
 * @return {ResourceRouteConfig} The resolved route config.
 */
export function resolveRouteConfig(
  routeName: ResourceRouteName,
  routesConfig: Omit<ResourceRoutesConfig, 'modelName' | 'path'> = {}
): ResourceRouteConfig {
  const chain = [...(ROUTE_PARENTS[routeName] ?? []), routeName];

  return chain.reduce<ResourceRouteConfig>(
    (defaults, name) => mergeRouteDefaults(name, defaults, routesConfig[name]),
    routesConfig.defaults ?? {}
  );
}

/**
 * The access of a resource route, its `public`, `roles` and `permissions` resolved like the route itself (its own
 * config, else the one of the routes it inherits from and the `defaults`), whether the route is excluded or not. The
 * MCP tools and the realtime events of a resource default to it.
 *
 * @param {ResourceRouteName} routeName The route to read the access of.
 * @param {Object} [routesConfig={}] The config of the resource routes.
 * @return {RealtimeAccess} The access, only the options set.
 */
export function routeAccess(
  routeName: ResourceRouteName,
  routesConfig: Omit<ResourceRoutesConfig, 'modelName' | 'path'> = {}
): RealtimeAccess {
  const config = resolveRouteConfig(routeName, routesConfig);
  const access: RealtimeAccess = {};
  for (const key of ['public', 'roles', 'permissions'] as const) {
    if (config[key] !== undefined) {
      (access as Record<string, unknown>)[key] = config[key];
    }
  }
  return access;
}
