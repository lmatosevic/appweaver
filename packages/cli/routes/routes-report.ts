import { camelToSnakeCase, ResourceRoutesConfig } from '@appweaver/common';

/** A route of the server with its config, as `HttpServer.routes()` of `@appweaver/web` lists it. */
export type ServerRoute = {
  method: string;
  url: string;
  config: Record<string, unknown>;
};

/** A line of the report: a route, a realtime event or an MCP tool. */
export type RouteLine = {
  kind: 'route' | 'event' | 'tool';
  /** The method of a route, `event` or `tool` otherwise */
  method: string;
  /** The URL of a route, the channel of an event, the name of a tool */
  name: string;
  /** The action of a resource route, an event or a tool */
  action?: string;
  /** Who may use it: `public`, `authenticated`, or the roles, permissions and auth types it needs */
  access: string;
  /** The time-to-live of a cached route, in milliseconds */
  cacheTtl?: number;
};

/** The routes of a model, or of the application (`model` undefined). */
export type RouteGroup = {
  model?: string;
  lines: RouteLine[];
};

type Access = {
  public?: boolean;
  roles?: string[];
  permissions?: string[];
  auth?: string[];
};

/**
 * Groups the routes of the server by model, with the realtime events and the MCP tools of each model, then the routes
 * of the application and of the modules.
 *
 * @param {ServerRoute[]} routes - The routes of the server.
 * @param {Map<string, ResourceRoutesConfig>} resources - The routes config of every model, by model name.
 * @param {string} [model] - A model to report alone.
 * @return {RouteGroup[]} The groups, the models sorted by name, the other routes last.
 */
export function buildRoutesReport(
  routes: ServerRoute[],
  resources: Map<string, ResourceRoutesConfig>,
  model?: string
): RouteGroup[] {
  const groups = new Map<string | undefined, RouteLine[]>();
  const add = (name: string | undefined, line: RouteLine) =>
    groups.set(name, [...(groups.get(name) ?? []), line]);

  for (const route of routes) {
    const config = route.config;
    const name = config.resourceModelName as string | undefined;
    add(name, {
      kind: 'route',
      method: route.method,
      name: route.url,
      action: config.resourceRouteName as string | undefined,
      access: accessLabel(config),
      cacheTtl: cacheTtl(config)
    });
  }

  for (const [name, config] of resources) {
    const findAccess = accessOf(config.find ?? config.defaults ?? {});
    for (const event of config.events?.actions ?? []) {
      const action = typeof event === 'string' ? event : event.action;
      add(name, {
        kind: 'event',
        method: 'event',
        name: `resource:${name}.${action}`,
        action,
        access: accessLabel(
          firstAccess(
            typeof event === 'string' ? {} : event,
            config.events!,
            findAccess
          )
        )
      });
    }
    for (const tool of config.mcp?.actions ?? []) {
      const action = typeof tool === 'string' ? tool : tool.action;
      add(name, {
        kind: 'tool',
        method: 'tool',
        name: `${camelToSnakeCase(name).toLowerCase()}_${action}`,
        action,
        access: accessLabel(
          firstAccess(
            typeof tool === 'string' ? {} : tool,
            config.mcp!,
            accessOf(config[action] ?? config.defaults ?? {})
          )
        )
      });
    }
  }

  const models = [...groups.keys()]
    .filter((name): name is string => name !== undefined)
    .sort();
  const report: RouteGroup[] = models.map((name) => ({
    model: name,
    lines: groups.get(name)!
  }));
  if (groups.has(undefined)) {
    report.push({ lines: groups.get(undefined)! });
  }

  return model
    ? report.filter(
        (group) => group.model?.toLowerCase() === model.toLowerCase()
      )
    : report;
}

/**
 * Formats the report as aligned text, a section per model.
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
      line.cacheTtl === undefined ? '' : `cache ${line.cacheTtl} ms`
    ]);
    const widths = rows[0].map((_, column) =>
      Math.max(...rows.map((row) => row[column].length))
    );
    const lines = rows.map((row) =>
      `  ${row.map((cell, column) => cell.padEnd(widths[column])).join('  ')}`.trimEnd()
    );
    return [group.model ?? 'Other routes', ...lines].join('\n');
  });
  return sections.join('\n\n');
}

function accessOf(config: Access): Access {
  return {
    public: config.public,
    roles: config.roles,
    permissions: config.permissions,
    auth: config.auth
  };
}

/** The access of the first config setting one of its options. */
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

function cacheTtl(config: Record<string, unknown>): number | undefined {
  if (config.cache === false) {
    return undefined;
  }
  if (typeof config.cacheTTL === 'number') {
    return config.cacheTTL;
  }
  return config.cache === true ? 0 : undefined;
}
