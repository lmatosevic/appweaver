import { TObject, TSchema, Type } from 'typebox';
import {
  AGGREGATE_INTERVAL_PATTERN,
  camelToSnakeCase,
  ConfigurationError,
  ErrorCode,
  RealtimeAccess,
  ResourceMcpAction,
  ResourceMcpConfig,
  ResourceModel,
  ResourceRoutesConfig,
  SchemaNode,
  StringEnum
} from '@appweaver/common';
import { injectModel, injectService } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import {
  AggregateDateSchema,
  AggregateNumericSchema,
  projectRecord,
  readableModel,
  runInView
} from '@appweaver/data';
import { routeAccess } from '@appweaver/web';
import { mcpConfig } from '../config';
import { McpTool } from '../types';

const NUMERIC_TYPES = new Set(['int', 'bigInt', 'float']);
const ACCESS_KEYS = ['public', 'roles', 'permissions'] as const;

/** The operators of a field condition of the query tools, a subset of the full filter. */
const STRING_OPERATORS = ['_contains', '_starts', '_ends', '_ilike'];
const VALUE_OPERATORS = ['_eq', '_ne', '_gt', '_gte', '_lt', '_lte'];
const READ_ACTIONS = new Set<ResourceMcpAction>(['find', 'query', 'aggregate']);

/** The tools of each resource routes config, built once. */
const built = new WeakMap<ResourceRoutesConfig, McpTool[]>();

/**
 * Builds the tools of the resource actions the `mcp` config of the resource routes exposes, named
 * `<model>_<action>` in snake case, i.e. `blog_post_query`. The tools of a resource are built once.
 *
 * @return {McpTool[]} The tools.
 */
export function resourceTools(): McpTool[] {
  const tools: McpTool[] = [];
  for (const routes of context.resource.routes.values()) {
    let own = built.get(routes.config);
    if (!own) {
      own = buildTools(routes.config);
      if (own) {
        built.set(routes.config, own);
      }
    }
    tools.push(...(own ?? []));
  }
  return tools;
}

/** The tools of a resource, undefined until its model is defined. */
function buildTools(routes: ResourceRoutesConfig): McpTool[] | undefined {
  const config = routes.mcp;
  if (!config) {
    return [];
  }
  const base = injectModel(routes.modelName, false);
  if (!base) {
    return undefined;
  }
  // The tools of the routes of a view read and write its narrower shape, through its policy
  const model = routes.view ? base.views?.[routes.view] : base;
  if (!model) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The MCP tools of ${base.name} name the view '${routes.view}', which the model does not declare`
    );
  }
  return [...mcpActions(routes)].map(([action, { access, description }]) =>
    resourceTool(
      model,
      config,
      action,
      access,
      description,
      base.name,
      routes.view
    )
  );
}

/**
 * The exposed actions of a resource, each with its description and the access of the first of these setting any of
 * `public`, `roles` and `permissions`: the action in the `mcp` config, the `mcp` config, then the API route of the
 * action.
 */
function mcpActions(
  routes: ResourceRoutesConfig
): Map<ResourceMcpAction, { access: RealtimeAccess; description?: string }> {
  const config = routes.mcp!;
  const actions = new Map<
    ResourceMcpAction,
    { access: RealtimeAccess; description?: string }
  >();
  for (const entry of config.actions) {
    const action = typeof entry === 'string' ? entry : entry.action;
    const own = typeof entry === 'string' ? {} : accessOf(entry);
    actions.set(action, {
      access: firstAccess(own, accessOf(config), routeAccess(action, routes)),
      description: typeof entry === 'string' ? undefined : entry.description
    });
  }
  return actions;
}

function resourceTool(
  model: ResourceModel,
  config: ResourceMcpConfig,
  action: ResourceMcpAction,
  access: RealtimeAccess,
  description?: string,
  modelName: string = model.name,
  view?: string
): McpTool {
  const service = () => injectService(modelName as never) as any;
  const project = (record: unknown) => projectResult(model, record, config);
  const id = idSchema(model);
  // A view filters, sorts and aggregates by the fields it reads only
  const visible = fields(readableModel(model), config.exclude);
  const about = config.description ? ` ${config.description}` : '';
  const tool = (
    summary: string,
    input: TSchema,
    call: McpTool['call']
  ): McpTool => ({
    name: `${camelToSnakeCase(model.name).toLowerCase()}_${action}`,
    description: (description ?? `${summary}.`) + about,
    input,
    readOnly: READ_ACTIONS.has(action),
    destructive: action === 'update' || action === 'delete',
    access,
    call: (...args) => runInView(modelName, view, () => call(...args)),
    cache:
      READ_ACTIONS.has(action) && config.cache !== false
        ? {
            ttl: typeof config.cache === 'number' ? config.cache : undefined,
            modelName
          }
        : undefined
  });

  switch (action) {
    case 'find':
      return tool(
        `Finds a ${model.name} by its id`,
        Type.Object({ id }),
        async ({ id }) => project(await service().find(id))
      );
    case 'query': {
      const limit = config.maxLimit ?? mcpConfig.MAX_LIMIT;
      return tool(
        `Queries the ${model.name} records, at most ${limit} per page`,
        Type.Object({
          filter: Type.Optional(filterSchema(visible)),
          sort: Type.Optional(sortSchema(visible)),
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          size: Type.Optional(Type.Integer({ minimum: 1, maximum: limit })),
          cursor: Type.Optional(
            Type.String({ description: 'The nextCursor of a previous page' })
          )
        }),
        async (args) => {
          const response = await service().query({
            ...args,
            size: args.size ?? limit
          });
          return { ...response, items: response.items.map(project) };
        }
      );
    }
    case 'aggregate': {
      const dates = visible
        .filter(([, value]) => (value as SchemaNode).format === 'date-time')
        .map(([name]) => name);
      // The service slices by createdAt by default, which may be excluded or not a field
      const dateField = dates.includes('createdAt') ? 'createdAt' : dates[0];
      return tool(
        `Aggregates the ${model.name} records, as a total and per period of an interval`,
        Type.Object({
          select: aggregateSchema(visible),
          filter: Type.Optional(filterSchema(visible)),
          // Without a visible date field, a range would slice by a hidden one
          ...(dateField ? rangeSchema(dates, dateField) : {})
        }),
        (args) =>
          service().aggregate(
            dateField === 'createdAt' || !dateField
              ? args
              : { ...args, dateField: args.dateField ?? dateField }
          )
      );
    }
    case 'create':
      return tool(
        `Creates a ${model.name}`,
        omitFields(model.createOneModel, config.exclude),
        async (data) => project(await service().create(data))
      );
    case 'update':
      return tool(
        `Updates the given fields of a ${model.name}`,
        Type.Object({
          id,
          data: omitFields(model.updateOneModel, config.exclude)
        }),
        async ({ id, data }) => project(await service().update(id, data))
      );
    case 'delete':
      return tool(
        `Deletes a ${model.name}`,
        Type.Object({ id }),
        async ({ id }) => project(await service().delete(id))
      );
  }
}

/** Projects a record onto the response schema of its model, its relations included, without the excluded fields. */
function projectResult(
  model: ResourceModel,
  record: unknown,
  config: ResourceMcpConfig
): unknown {
  const projected = projectRecord(model.name, record) as Record<
    string,
    unknown
  >;
  for (const field of config.exclude ?? []) {
    delete projected[field];
  }
  return projected;
}

/** The schema of the id of a model. */
function idSchema(model: ResourceModel): TSchema {
  const idModel = model.idModel as SchemaNode;
  const object = idModel.properties
    ? idModel
    : idModel.$defs?.[idModel.$ref as string];
  return object?.properties?.id ?? Type.Union([Type.Integer(), Type.String()]);
}

/** The fields a query tool filters, sorts and aggregates by, with the schema of their values, without `exclude`. */
function fields(
  model: ResourceModel,
  exclude: string[] = []
): [string, TSchema][] {
  const audit = {
    updatedAt: true,
    createdAt: true,
    createdById: true,
    ...model.config.audit
  };
  const result: [string, TSchema][] = [['id', idSchema(model)]];
  if (audit.createdAt) {
    result.push(['createdAt', Type.String({ format: 'date-time' })]);
  }
  if (audit.updatedAt) {
    result.push(['updatedAt', Type.String({ format: 'date-time' })]);
  }
  if (audit.createdById) {
    result.push(['createdById', Type.Union([Type.Integer(), Type.String()])]);
  }
  for (const [name, scalar] of Object.entries(model.config.scalars ?? {})) {
    const value = scalarValue(scalar);
    if (!scalar.hidden && !scalar.array && value) {
      result.push([name, value]);
    }
  }
  return result.filter(([name]) => !exclude.includes(name));
}

function scalarValue(scalar: {
  type: string;
  values?: string[];
}): TSchema | undefined {
  if (scalar.type === 'string') {
    return Type.String();
  }
  if (NUMERIC_TYPES.has(scalar.type)) {
    return Type.Number();
  }
  if (scalar.type === 'boolean') {
    return Type.Boolean();
  }
  if (scalar.type === 'dateTime') {
    return Type.String({ format: 'date-time' });
  }
  if (scalar.type === 'enum') {
    return StringEnum(scalar.values ?? []);
  }
  return undefined;
}

/** A filter of the fields of a model: a value, or a condition of the common operators, combined with `_or`. */
function filterSchema(fields: [string, TSchema][]): TObject {
  const conditions: Record<string, TSchema> = {};
  for (const [name, value] of fields as [string, SchemaNode][]) {
    const operators: Record<string, TSchema> = {};
    for (const operator of VALUE_OPERATORS) {
      operators[operator] = Type.Optional(value);
    }
    operators._in = Type.Optional(Type.Array(value));
    operators._exists = Type.Optional(Type.Boolean());
    if (value.type === 'string' && !value.format && !value.enum) {
      for (const operator of STRING_OPERATORS) {
        operators[operator] = Type.Optional(Type.String());
      }
    }
    conditions[name] = Type.Optional(
      Type.Union([value, Type.Object(operators)])
    );
  }
  return Type.Object(
    {
      ...conditions,
      _or: Type.Optional(
        Type.Array(Type.Object(conditions), {
          description: 'Matches the records satisfying any of the conditions'
        })
      )
    },
    {
      description:
        'The conditions of the fields, all of which match: a value, or operators (_eq, _ne, _gt, _gte, _lt, ' +
        '_lte, _in, _exists, and _contains, _starts, _ends, _ilike for the texts)'
    }
  );
}

/** The range arguments of an aggregation, sliced by one of the visible date fields, `fallback` by default. */
function rangeSchema(
  dates: string[],
  fallback: string
): Record<string, TSchema> {
  return {
    dateField: Type.Optional(
      StringEnum(dates, {
        description: `The date field of the range, ${fallback} by default`
      })
    ),
    from: Type.Optional(
      Type.String({
        format: 'date-time',
        description: 'The start of the range, inclusive'
      })
    ),
    to: Type.Optional(
      Type.String({
        format: 'date-time',
        description: 'The end of the range, exclusive'
      })
    ),
    interval: Type.Optional(
      Type.String({
        pattern: AGGREGATE_INTERVAL_PATTERN,
        description:
          'The length of a period, i.e. 1h, 1d, 1w, 1mo, 1y; without it, only the total'
      })
    )
  };
}

/**
 * A write schema of a model without the excluded fields, so the closed schema of the tool refuses them. The schema is
 * an object, or a reference into its `$defs`, whose referenced object is copied without them.
 */
function omitFields(schema: TSchema, exclude: string[] = []): TSchema {
  if (!exclude.length) {
    return schema;
  }
  const node = schema as SchemaNode;
  const ref = node.$ref as string | undefined;
  if (ref && node.$defs?.[ref]) {
    return {
      ...schema,
      $defs: { ...node.$defs, [ref]: omitFields(node.$defs[ref], exclude) }
    };
  }
  if (!node.properties) {
    return schema;
  }
  const required = (node.required as string[] | undefined)?.filter(
    (name) => !exclude.includes(name)
  );
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(node.properties).filter(
        ([name]) => !exclude.includes(name)
      )
    ),
    ...(required ? { required } : {})
  };
}

function sortSchema(fields: [string, TSchema][]): TObject {
  const properties: Record<string, TSchema> = {};
  for (const [name] of fields) {
    properties[name] = Type.Optional(StringEnum(['asc', 'desc']));
  }
  return Type.Object(properties, {
    description:
      'The fields to sort by, in their order, i.e. { "createdAt": "desc" }'
  });
}

function aggregateSchema(fields: [string, SchemaNode][]): TObject {
  const properties: Record<string, TSchema> = {};
  for (const [name, value] of fields) {
    if (value.type === 'number' || value.type === 'integer') {
      properties[name] = Type.Optional(AggregateNumericSchema);
    } else if (value.format === 'date-time') {
      properties[name] = Type.Optional(AggregateDateSchema);
    }
  }
  return Type.Object(properties, {
    description:
      'The aggregations of each field, i.e. { "price": { "sum": true, "avg": true } }'
  });
}

/** The first access setting any option. */
function firstAccess(...candidates: RealtimeAccess[]): RealtimeAccess {
  return candidates.find((access) => Object.keys(access).length) ?? {};
}

function accessOf(config: RealtimeAccess): RealtimeAccess {
  const access: RealtimeAccess = {};
  for (const key of ACCESS_KEYS) {
    if (config[key] !== undefined) {
      (access as Record<string, unknown>)[key] = config[key];
    }
  }
  return access;
}
