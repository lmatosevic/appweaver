import { FastifyReply, FastifyRequest } from 'fastify';
import {
  AggregateOptions,
  AuthType,
  BulkItem,
  BulkResponse,
  CaptchaConfig,
  ErrorCode,
  hasSeries,
  ModelRouteConfig,
  QueryOptions,
  QueryRouteConfig,
  ResourceId,
  ResourceRoutesConfig,
  RouteCacheConfig,
  RouteConfig,
  WriteOptions
} from '@appweaver/common';
import {
  aggregateFiles,
  assertFilterComplexity,
  ExportService,
  FileService,
  FileVersionDelete,
  hasFileVersioning,
  maxFileSize,
  resourceConfig,
  resourceETag,
  runInView
} from '@appweaver/data';
import { createSchema, viewModel } from './resource-schema';
import { parseJsonParams, queryRouteMethods } from './utils/query-params-util';
import {
  resolveRouteConfig,
  resourceActions,
  ResourceRouteName
} from './utils/route-config-util';
import {
  inject,
  injectModel,
  injectService,
  isDefined,
  TimeSeriesService
} from '@appweaver/core';
import { Server } from '../types/server';
import { registerSeriesRoutes } from '../timeseries/series-routes';
import { contentDisposition } from '../utils/http-util';
import { routeCache } from '../cache/caching';
import { transferTimeout } from '../server/request-timeout';
import { assertSharedCache } from '../cache/shared-cache';

const READ_ROUTES: ResourceRouteName[] = ['find', 'query', 'aggregate'];

type FullRouteConfig = ModelRouteConfig &
  RouteCacheConfig &
  Pick<QueryRouteConfig, 'method'> & {
    resourceRouteName: ResourceRouteName;
    resourceModelName: string;
    maxItems?: number;
    returnRecords?: boolean;
    maxPoints?: number;
    allowDirect?: boolean;
  };

/** The `:id` path parameter, validated against the primary key schema of the
 * resource, so it arrives typed after the model id */
type IdParams = { id: ResourceId };

/**
 * Creates the plugin registering the routes of the actions of a model (`actions`, the CRUD ones by default), the file
 * and time series routes among them only for a model with such fields, skipping the excluded ones.
 *
 * @param {string} name - The model name.
 * @param {Object} [routesConfig={}] - The config of each route.
 * @return {Function} The plugin registering the routes.
 */
export function resourceRoutes(
  name: string,
  routesConfig: Omit<ResourceRoutesConfig, 'modelName' | 'path'> = {}
): (server: Server) => void {
  const actions = resourceActions(routesConfig);
  const view = routesConfig.view;
  const routeConfig = (
    configName: ResourceRouteName
  ): FullRouteConfig | undefined => {
    const config = resolveRouteConfig(configName, routesConfig);
    // A read route caches its responses, evicted on the changes of its model and of the models it includes
    const cache = READ_ROUTES.includes(configName)
      ? routeCache(config)
      : undefined;
    if (cache?.scope === 'shared' && !config.exclude) {
      assertSharedCache(name, configName);
    }
    return {
      ...config,
      cache: cache ? { ...cache, modelName: name } : undefined,
      resourceRouteName: configName,
      resourceModelName: name
    };
  };

  // The filter of a body is checked against the complexity limits before the request validation, which would walk
  // an oversized filter first
  const bodyFilterCheck = async (request: FastifyRequest) =>
    assertFilterComplexity(
      (request.body as { filter?: unknown } | undefined)?.filter,
      name
    );

  const routeNames: ResourceRouteName[] = [
    'find',
    'query',
    'aggregate',
    'create',
    'update',
    'replace',
    'delete',
    'export',
    'fileUpload',
    'fileDelete',
    'fileVersions',
    'fileVersionDelete',
    'seriesWrite',
    'seriesQuery',
    'seriesDelete',
    'bulkCreate',
    'bulkUpdate',
    'bulkReplace',
    'bulkDelete'
  ];

  const routeAuthTypes = routeNames.reduce<
    Record<ResourceRouteName, AuthType[] | undefined>
  >((acc, routeName) => {
    const config = routeConfig(routeName);
    if (config?.public || config?.auth?.length === 0) {
      acc[routeName] = [];
    } else if (config?.auth && config.auth.length > 0) {
      acc[routeName] = config.auth as AuthType[];
    } else {
      acc[routeName] = undefined;
    }
    return acc;
  }, {} as any);

  const routeCaptcha = routeNames.reduce<
    Record<ResourceRouteName, CaptchaConfig>
  >((acc, routeName) => {
    const config = routeConfig(routeName);
    acc[routeName] = {
      recaptcha: config?.recaptcha,
      recaptchaAction: config?.recaptchaAction,
      turnstile: config?.turnstile,
      turnstileAction: config?.turnstileAction
    };
    return acc;
  }, {} as any);

  const routeErrorCodes = Object.fromEntries(
    routeNames.map((routeName) => [
      routeName,
      routeConfig(routeName)?.errorCodes
    ])
  ) as Partial<Record<ResourceRouteName, ErrorCode[]>>;

  return (server: Server) => {
    const { authenticate, recaptcha, turnstile } = server;

    const schema = createSchema(
      name,
      routeAuthTypes,
      routeCaptcha,
      {
        bulkCreate: routeConfig('bulkCreate'),
        bulkUpdate: routeConfig('bulkUpdate'),
        bulkReplace: routeConfig('bulkReplace'),
        bulkDelete: routeConfig('bulkDelete')
      },
      routeErrorCodes,
      {
        maxPoints: routeConfig('seriesWrite')?.maxPoints,
        allowDirect: routeConfig('seriesWrite')?.allowDirect
      },
      view
    );

    // The calls of the routes of a view run through it, so its policy applies beside the one of the model
    const service = viewService(injectService(name), view);
    const baseModel = injectModel(name);
    const resourceModel = view ? viewModel(baseModel, view) : baseModel;

    const routeAuth = (config: RouteConfig | undefined) =>
      [
        config?.public ? undefined : authenticate(config?.auth as AuthType[]),
        config?.recaptcha || config?.recaptchaAction ? recaptcha : undefined,
        config?.turnstile || config?.turnstileAction ? turnstile : undefined
      ].filter((v) => v !== undefined);

    // The file routes take any file field of the model, so a view serves them only when it reads (writes) all of them
    const fileFields = Object.keys(baseModel.config.files ?? {});
    const readsFiles =
      fileFields.length > 0 &&
      fileFields.every((field) => resourceModel.config.files?.[field]);
    const writesFiles =
      fileFields.length > 0 &&
      (!view ||
        fileFields.every((field) =>
          resourceModel.config.update?.pick?.includes(field)
        ));

    const findConfig = routeConfig('find');
    if (actions.has('find')) {
      server.get<{ Params: IdParams }>(
        '/:id',
        {
          schema: schema.findSchema,
          onRequest: routeAuth(findConfig),
          config: findConfig
        },
        async (request, reply) => {
          const response = await service.find(request.params.id);

          return sendVersioned(reply, response);
        }
      );
    }

    const queryConfig = routeConfig('query');
    const queryMethods = queryRouteMethods('query', queryConfig?.method);
    if (actions.has('query') && queryMethods.post) {
      server.post(
        '/query',
        {
          schema: schema.querySchema,
          onRequest: routeAuth(queryConfig),
          preValidation: bodyFilterCheck,
          config: queryConfig
        },
        async (request, reply) => {
          // The body holds the query options: filter, paging, and sort
          const response = await service.query(request.body as QueryOptions);

          return reply.send(response);
        }
      );
    }

    if (actions.has('query') && queryMethods.get) {
      server.get<{ Querystring: Record<string, unknown> }>(
        '/query',
        {
          schema: schema.queryGetSchema,
          onRequest: routeAuth(queryConfig),
          preValidation: async (request) => {
            parseJsonParams(request.query, ['filter'], ['sort']);
            assertFilterComplexity(request.query.filter, name);
          },
          config: queryConfig
        },
        async (request, reply) => {
          const response = await service.query(request.query);

          return reply.send(response);
        }
      );
    }

    const aggregateConfig = routeConfig('aggregate');
    const aggregateMethods = queryRouteMethods(
      'aggregate',
      aggregateConfig?.method
    );
    if (actions.has('aggregate') && aggregateMethods.post) {
      server.post(
        '/aggregate',
        {
          schema: schema.aggregateSchema,
          onRequest: routeAuth(aggregateConfig),
          preValidation: bodyFilterCheck,
          config: aggregateConfig
        },
        async (request, reply) => {
          // The body holds the aggregation options: select, filter, and range
          const response = await service.aggregate(
            request.body as AggregateOptions
          );

          return reply.send(response);
        }
      );
    }

    if (actions.has('aggregate') && aggregateMethods.get) {
      server.get<{ Querystring: Record<string, unknown> }>(
        '/aggregate',
        {
          schema: schema.aggregateGetSchema,
          onRequest: routeAuth(aggregateConfig),
          preValidation: async (request) => {
            parseJsonParams(request.query, ['filter', 'select']);
            assertFilterComplexity(request.query.filter, name);
          },
          config: aggregateConfig
        },
        async (request, reply) => {
          const response = await service.aggregate(
            request.query as unknown as AggregateOptions
          );

          return reply.send(response);
        }
      );
    }

    const createConfig = routeConfig('create');
    if (actions.has('create')) {
      server.post(
        '',
        {
          schema: schema.createSchema,
          onRequest: routeAuth(createConfig),
          config: createConfig
        },
        async (request, reply) => {
          const response = await service.create(request.body as any);

          return sendVersioned(reply.status(201), response);
        }
      );
    }

    // PATCH updates the given fields, while PUT replaces the whole resource,
    // its config inheriting the update one
    const updateConfig = routeConfig('update');
    if (actions.has('update')) {
      server.patch<{ Params: IdParams }>(
        '/:id',
        {
          schema: schema.updateSchema,
          onRequest: routeAuth(updateConfig),
          config: updateConfig
        },
        async (request, reply) => {
          const response = await service.update(
            request.params.id,
            request.body as any,
            writeOptions(request)
          );

          return sendVersioned(reply, response);
        }
      );
    }

    const replaceConfig = routeConfig('replace');
    if (actions.has('replace')) {
      server.put<{ Params: IdParams }>(
        '/:id',
        {
          schema: schema.replaceSchema,
          onRequest: routeAuth(replaceConfig),
          config: replaceConfig
        },
        async (request, reply) => {
          const response = await service.replace(
            request.params.id,
            request.body as any,
            writeOptions(request)
          );

          return sendVersioned(reply, response);
        }
      );
    }

    const deleteConfig = routeConfig('delete');
    if (actions.has('delete')) {
      server.delete<{ Params: IdParams }>(
        '/:id',
        {
          schema: schema.deleteSchema,
          onRequest: routeAuth(deleteConfig),
          config: deleteConfig
        },
        async (request, reply) => {
          const response = await service.delete(
            request.params.id,
            writeOptions(request)
          );

          return reply.send(response);
        }
      );
    }

    const exportConfig = routeConfig('export');
    if (actions.has('export')) {
      server.post(
        '/export',
        {
          schema: schema.exportSchema,
          onRequest: routeAuth(exportConfig),
          preValidation: bodyFilterCheck,
          config: { timeout: transferTimeout(), ...exportConfig }
        },
        async (request, reply) => {
          const { sort, ...body } = request.body as any;
          const response = await inject(ExportService).exportCsv(
            name,
            body.filter,
            sort
          );

          return reply
            .type(response.mimeType)
            .header(
              'Content-Disposition',
              contentDisposition('attachment', response.fileName)
            )
            .send(response.stream);
        }
      );
    }

    const fileUploadConfig = routeConfig('fileUpload');
    if (
      actions.has('fileUpload') &&
      writesFiles &&
      !fileUploadConfig?.exclude
    ) {
      const config = resourceModel.config.files!;
      const maxSize = maxFileSize(config);

      server.post<{ Params: IdParams }>(
        '/:id/files',
        {
          schema: schema.fileUploadSchema,
          onRequest: routeAuth(fileUploadConfig),
          config: { timeout: transferTimeout(), ...fileUploadConfig },
          attachValidation: true // Disable validation because of a multipart body.
        },
        async (request, reply) => {
          const resource = await service.find(request.params.id);

          const parts = request.parts({ limits: { fileSize: maxSize } });

          const files = await inject(FileService).saveFiles(
            parts,
            resource,
            service.client
          );

          return reply.send(aggregateFiles(files, config));
        }
      );
    }

    const fileDeleteConfig = routeConfig('fileDelete');
    if (
      actions.has('fileDelete') &&
      writesFiles &&
      !fileDeleteConfig?.exclude
    ) {
      const config = resourceModel.config.files!;

      server.post<{
        Params: IdParams;
        Body: Record<string, string | string[]>;
      }>(
        '/:id/delete-files',
        {
          schema: schema.fileDeleteSchema,
          onRequest: routeAuth(fileDeleteConfig),
          config: fileDeleteConfig
        },
        async (request, reply) => {
          const resource = await service.find(request.params.id);

          const files = await inject(FileService).deleteFiles(
            request.body,
            resource,
            service.client
          );

          return reply.send(aggregateFiles(files, config));
        }
      );
    }

    // Registered only while a file field keeps versions
    const hasVersions = hasFileVersioning(baseModel.config.files);

    const fileVersionsConfig = routeConfig('fileVersions');
    if (
      actions.has('fileVersions') &&
      readsFiles &&
      hasVersions &&
      !fileVersionsConfig?.exclude
    ) {
      server.get<{ Params: IdParams; Querystring: { name: string } }>(
        '/:id/file-versions',
        {
          schema: schema.fileVersionsSchema,
          onRequest: routeAuth(fileVersionsConfig),
          config: fileVersionsConfig
        },
        async (request, reply) => {
          const resource = await service.find(request.params.id);

          const versions = await inject(FileService).listVersions(
            request.query.name,
            resource,
            service.client
          );

          return reply.send(versions);
        }
      );
    }

    const fileVersionDeleteConfig = routeConfig('fileVersionDelete');
    if (
      actions.has('fileVersionDelete') &&
      writesFiles &&
      hasVersions &&
      !fileVersionDeleteConfig?.exclude
    ) {
      server.post<{
        Params: IdParams;
        Body: Record<string, FileVersionDelete | FileVersionDelete[]>;
      }>(
        '/:id/delete-file-versions',
        {
          schema: schema.fileVersionDeleteSchema,
          onRequest: routeAuth(fileVersionDeleteConfig),
          config: fileVersionDeleteConfig
        },
        async (request, reply) => {
          const resource = await service.find(request.params.id);

          const versions = await inject(FileService).deleteVersions(
            request.body,
            resource,
            service.client
          );

          return reply.send(versions);
        }
      );
    }

    // Left out with the time series disabled (`timeseries.provider: none`), and for a view, which they would bypass
    const seriesConfig = (
      routeName: 'seriesWrite' | 'seriesQuery' | 'seriesDelete'
    ) =>
      actions.has(routeName)
        ? routeConfig(routeName)
        : { ...routeConfig(routeName), exclude: true };
    if (
      !view &&
      hasSeries(baseModel.config) &&
      isDefined(TimeSeriesService) &&
      (actions.has('seriesWrite') ||
        actions.has('seriesQuery') ||
        actions.has('seriesDelete'))
    ) {
      registerSeriesRoutes(
        server,
        name,
        schema as any,
        {
          seriesWrite: seriesConfig('seriesWrite'),
          seriesQuery: seriesConfig('seriesQuery'),
          seriesDelete: seriesConfig('seriesDelete')
        },
        routeAuth
      );
    }

    // Every item of a bulk request is applied in a single transaction, or none,
    // so a response without the records only counts the items
    const bulkResponse = (
      bulkConfig: FullRouteConfig | undefined,
      records: unknown[],
      count = records.length
    ): unknown[] | BulkResponse =>
      (bulkConfig?.returnRecords ?? resourceConfig.BULK_RETURN_RECORDS)
        ? records
        : { success: true, count };

    const bulkCreateConfig = routeConfig('bulkCreate');
    if (actions.has('bulkCreate')) {
      server.post<{ Body: any[] }>(
        '/bulk',
        {
          schema: schema.bulkCreateSchema,
          onRequest: routeAuth(bulkCreateConfig),
          config: bulkCreateConfig
        },
        async (request, reply) => {
          const records = await service.bulkCreate(request.body);

          return reply
            .status(201)
            .send(bulkResponse(bulkCreateConfig, records));
        }
      );
    }

    const bulkUpdateConfig = routeConfig('bulkUpdate');
    if (actions.has('bulkUpdate')) {
      server.patch<{ Body: BulkItem<any>[] }>(
        '/bulk',
        {
          schema: schema.bulkUpdateSchema,
          onRequest: routeAuth(bulkUpdateConfig),
          config: bulkUpdateConfig
        },
        async (request, reply) => {
          const records = await service.bulkUpdate(request.body);

          return reply.send(bulkResponse(bulkUpdateConfig, records));
        }
      );
    }

    const bulkReplaceConfig = routeConfig('bulkReplace');
    if (actions.has('bulkReplace')) {
      server.put<{ Body: BulkItem<any>[] }>(
        '/bulk',
        {
          schema: schema.bulkReplaceSchema,
          onRequest: routeAuth(bulkReplaceConfig),
          config: bulkReplaceConfig
        },
        async (request, reply) => {
          const records = await service.bulkReplace(request.body);

          return reply.send(bulkResponse(bulkReplaceConfig, records));
        }
      );
    }

    const bulkDeleteConfig = routeConfig('bulkDelete');
    if (actions.has('bulkDelete')) {
      server.delete<{ Body: ResourceId[] }>(
        '/bulk',
        {
          schema: schema.bulkDeleteSchema,
          onRequest: routeAuth(bulkDeleteConfig),
          config: bulkDeleteConfig
        },
        async (request, reply) => {
          // The ids an earlier cascade removed are left out of the records,
          // while the count includes them as deleted
          const records = await service.bulkDelete(request.body);

          return reply.send(
            bulkResponse(bulkDeleteConfig, records, request.body.length)
          );
        }
      );
    }
  };
}

/** The `If-Match` header of a write, the version of the resource it is based on. */
function writeOptions(request: FastifyRequest): WriteOptions {
  const ifMatch = request.headers['if-match'];
  return ifMatch ? { ifMatch } : {};
}

/** Sends a resource with its version as the `ETag`, which a write sends back as `If-Match`. */
function sendVersioned(reply: FastifyReply, resource: unknown): FastifyReply {
  const tag = resourceETag(resource);
  if (tag) {
    void reply.header('etag', tag);
  }
  return reply.send(resource);
}

/** A service whose calls run through a view (`runInView`), the service itself without one. */
function viewService<T extends object>(service: T, view?: string): T {
  if (!view) {
    return service;
  }
  return new Proxy(service, {
    get: (target, property, receiver) => {
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function'
        ? (...args: unknown[]) =>
            runInView(view, () => value.apply(target, args))
        : value;
    }
  });
}
