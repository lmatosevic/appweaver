import {
  camelToSnakeCase,
  capitalize,
  RealtimeAccess,
  ResourceRoutesConfig,
  RouteCacheScope
} from '@appweaver/common';

/** A route of the server with its config, as `HttpServer.routes()` of `@appweaver/web` lists it. */
export type ServerRoute = {
  method: string;
  url: string;
  config: Record<string, unknown>;
  security?: unknown[];
};

/** The resource routes of a model or of one of its views, as `createRoutes` defined them. */
export type RoutesGroup = {
  /** The prefix its routes are registered under, i.e. `/api/public/posts` */
  prefix: string;
  config: ResourceRoutesConfig;
};

/** What the report reads from `@appweaver/web` and the config of the application. */
export type RoutesReportOptions = {
  /** Whether the response cache is enabled (`cache.enabled`) */
  cacheEnabled: boolean;
  /** The time-to-live of a cached route setting none (`cache.defaultTtl`), in milliseconds */
  defaultCacheTtl: number;
  /** A model to report alone, by its name in any case */
  model?: string;
  /** `routeAccess` of `@appweaver/web`, the access of a resource route the events and the MCP tools default to */
  routeAccess(
    routeName: string,
    routesConfig: ResourceRoutesConfig
  ): RealtimeAccess;
};

/** The response cache of a route. */
export type RouteLineCache = {
  /** The time-to-live of the entries, in milliseconds */
  ttl: number;
  /** Who an entry is served to */
  scope: RouteCacheScope;
};

/** A line of the report: a route, a realtime event or an MCP tool. */
export type RouteLine = {
  kind: 'route' | 'event' | 'tool';
  /** The method of a route, `event` or `tool` otherwise */
  method: string;
  /** The URL of a route, the channel of an event, the name of a tool */
  name: string;
  /** Who may use it: `public`, `authenticated`, the roles, permissions and auth types it needs, or `-` for a route
   * declaring none (its own hooks decide) */
  access: string;
  /** The action of a resource route, an event or a tool */
  action?: string;
  /** The response cache of a cached route */
  cache?: RouteLineCache;
};

/** The routes of a model or of one of its views, or of the application (`model` undefined). */
export type RouteGroup = {
  lines: RouteLine[];
  model?: string;
  /** The view of the model the routes read and write */
  view?: string;
};

type Access = RealtimeAccess & { auth?: string[] };

// The methods whose responses the cache of a route stores
const CACHED_METHODS = new Set(['GET', 'POST']);

/**
 * Groups the routes of the server by the resource routes they belong to, of a model or of one of its views, with the
 * realtime events and the MCP tools of each, then the routes of the application and of the modules. The access and
 * the cache of a route are the ones it was registered with, and the access of an event or a tool is resolved like
 * `@appweaver/realtime` and `@appweaver/mcp` do.
 *
 * @param {ServerRoute[]} routes - The routes of the server.
 * @param {RoutesGroup[]} groups - The resource routes of every model and view.
 * @param {RoutesReportOptions} options - The access resolution, the cache config and the model to report alone.
 * @return {RouteGroup[]} The groups, sorted by model then view, the other routes last.
 */
export function buildRoutesReport(
  routes: ServerRoute[],
  groups: RoutesGroup[],
  options: RoutesReportOptions
): RouteGroup[] {
  const report = new Map<RoutesGroup | string | undefined, RouteGroup>();
  const add = (
    key: RoutesGroup | string | undefined,
    group: Omit<RouteGroup, 'lines'>,
    line: RouteLine
  ) => {
    const entry = report.get(key) ?? { ...group, lines: [] };
    entry.lines.push(line);
    report.set(key, entry);
  };

  for (const route of routes) {
    const config = route.config;
    const model = config.resourceModelName as string | undefined;
    const group = model ? groupOf(route.url, model, groups) : undefined;
    add(
      group ?? model,
      { model, view: group?.config.view },
      {
        kind: 'route',
        method: route.method,
        name: route.url,
        action: config.resourceRouteName as string | undefined,
        access: routeAccessLabel(route),
        cache: routeCache(route, options)
      }
    );
  }

  for (const group of groups) {
    const { config } = group;
    const model = capitalize(config.modelName);
    const info = { model, view: config.view };
    for (const event of config.events?.actions ?? []) {
      const action = typeof event === 'string' ? event : event.action;
      add(group, info, {
        kind: 'event',
        method: 'event',
        name: `resource:${model}.${action}`,
        action,
        access: accessLabel(
          firstAccess(
            typeof event === 'string' ? {} : event,
            config.events!,
            options.routeAccess('find', config)
          )
        )
      });
    }
    for (const tool of config.mcp?.actions ?? []) {
      const action = typeof tool === 'string' ? tool : tool.action;
      add(group, info, {
        kind: 'tool',
        method: 'tool',
        name: `${camelToSnakeCase(model).toLowerCase()}_${action}`,
        action,
        access: accessLabel(
          firstAccess(
            typeof tool === 'string' ? {} : tool,
            config.mcp!,
            options.routeAccess(action, config)
          )
        )
      });
    }
  }

  const sorted = [...report.values()].sort(
    (a, b) =>
      Number(a.model === undefined) - Number(b.model === undefined) ||
      (a.model ?? '').localeCompare(b.model ?? '') ||
      (a.view ?? '').localeCompare(b.view ?? '')
  );
  const model = options.model?.toLowerCase();
  return model
    ? sorted.filter((group) => group.model?.toLowerCase() === model)
    : sorted;
}

/**
 * Formats the report as aligned text, a section per model and view.
 *
 * @param {RouteGroup[]} report - The report.
 * @return {string} The text.
 */
export function formatRoutesReport(report: RouteGroup[]): string {
  const sections = report.map((group) => {
    const rows = group.lines.map((line) => [
      line.method,
      line.name,
      line.action ?? '',
      line.access,
      line.cache ? `cache ${line.cache.ttl} ms ${line.cache.scope}` : ''
    ]);
    const widths = rows[0].map((_, column) =>
      Math.max(...rows.map((row) => row[column].length))
    );
    const lines = rows.map((row) =>
      `  ${row.map((cell, column) => cell.padEnd(widths[column])).join('  ')}`.trimEnd()
    );
    const title = group.model
      ? `${group.model}${group.view ? ` (view ${group.view})` : ''}`
      : 'Other routes';
    return [title, ...lines].join('\n');
  });
  return sections.join('\n\n');
}

/** The resource routes of its model a route belongs to: the ones of the longest prefix of its URL. */
function groupOf(
  url: string,
  model: string,
  groups: RoutesGroup[]
): RoutesGroup | undefined {
  return groups
    .filter(
      (group) =>
        capitalize(group.config.modelName) === model &&
        (url === group.prefix || url.startsWith(`${group.prefix}/`))
    )
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
}

/** The access of the first of the configs setting any of `public`, `roles` and `permissions`. */
function firstAccess(...configs: Access[]): Access {
  return (
    configs.find(
      (config) =>
        config.public !== undefined ||
        config.roles !== undefined ||
        config.permissions !== undefined
    ) ?? {}
  );
}

/** The access of a route: its resolved config, else the security requirements of its schema. */
function routeAccessLabel(route: ServerRoute): string {
  const config = route.config as Access & { resourceModelName?: string };
  if (
    config.resourceModelName ||
    config.public !== undefined ||
    config.roles !== undefined ||
    config.permissions !== undefined ||
    config.auth !== undefined
  ) {
    return accessLabel(config);
  }
  if (route.security) {
    return route.security.length ? 'authenticated' : 'public';
  }
  return '-';
}

function accessLabel(config: Access): string {
  if (config.public) {
    return 'public';
  }
  const parts = [
    config.roles?.length ? `roles ${config.roles.join(',')}` : '',
    config.permissions?.length
      ? `permissions ${config.permissions.join(',')}`
      : '',
    config.auth?.length ? `auth ${config.auth.join(',')}` : ''
  ].filter(Boolean);
  return parts.length ? parts.join(' ') : 'authenticated';
}

/** The cache of a route as the server applies it, undefined when it caches nothing. */
function routeCache(
  route: ServerRoute,
  options: RoutesReportOptions
): RouteLineCache | undefined {
  const { cache, public: isPublic } = route.config as {
    cache?: boolean | { ttl?: number; scope?: RouteCacheScope };
    public?: boolean;
  };
  if (!cache || !options.cacheEnabled || !CACHED_METHODS.has(route.method)) {
    return undefined;
  }
  const { ttl = options.defaultCacheTtl, scope } = cache === true ? {} : cache;
  if (ttl <= 0) {
    return undefined;
  }
  return { ttl, scope: scope ?? (isPublic ? 'public' : 'user') };
}
