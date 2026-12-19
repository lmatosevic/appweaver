import { TSchema, Type } from 'typebox';
import {
  AGGREGATE_INTERVAL_PATTERN,
  AnyJson,
  AuthType,
  BulkRouteConfig,
  camelToSnakeCase,
  CaptchaConfig,
  Composite,
  CONFIG_NAME,
  ConfigurationError,
  ErrorCode,
  hasSeries,
  hasSpatialFields,
  Nullable,
  plural,
  ResourceModel,
  ResourceSchemaConfig,
  SeriesWriteRouteConfig,
  StringDate
} from '@appweaver/common';
import {
  resourceConfig,
  aggregateDateFieldSchema,
  aggregateSelectName,
  registerAggregateSelectSchemas,
  queryFilterName,
  registerQueryFilterSchemas,
  querySortSchema,
  registerQuerySortSchemas
} from '@appweaver/data';
import { injectModel, createSchemaModel } from '@appweaver/core';
import {
  authErrorCodes,
  authSchema,
  captchaErrorCodes,
  captchaHeaderSchema
} from '../security/auth-schema';
import { errorResponses } from '../errors';
import { ResourceRouteName } from './utils/route-config-util';
import { createSeriesSchemas } from '../timeseries/series-schema';

const CURSOR_EXAMPLE = 'eyJpIjo0MiwiZiI6IkhkQjVfa2VMTVlyNyJ9';

// A JSON-encoded query parameter. The reference is wrapped, since the OpenAPI
// document drops the siblings of a $ref
const JsonParam = (ref: string, description: string): TSchema =>
  Type.Unsafe({
    allOf: [Type.Ref(ref)],
    description,
    'x-consume': 'application/json'
  });

// The sort property is declared per model instead, since its object form
// references the sortable fields of the queried resource
export const QueryRequestData = Type.Object({
  page: Type.Optional(Type.Number({ minimum: 1, example: 1 })),
  size: Type.Optional(Type.Number({ minimum: 0, maximum: 2000, example: 50 })),
  cursor: Nullable(Type.String({ example: CURSOR_EXAMPLE })),
  totalCount: Type.Optional(Type.Boolean({ default: false, example: true }))
});

// The absent values are returned as null rather than omitted, so a client reads
// "no further page" and "not counted" off the response instead of a missing key
export const QueryResponseData = Type.Object({
  resultCount: Type.Number({ example: 10 }),
  totalCount: Nullable(Type.Number({ example: 100 })),
  // false when the count stopped at resource.countLimit, null when not counted
  totalCountExact: Nullable(Type.Boolean({ example: true })),
  nextCursor: Nullable(Type.String({ example: CURSOR_EXAMPLE })),
  prevCursor: Nullable(Type.String({ example: CURSOR_EXAMPLE }))
});

// The select and dateField properties are declared per model instead, since
// they reference the aggregatable fields of the aggregated resource
export const AggregateRequestData = Type.Object({
  from: Type.Optional(
    StringDate({ description: 'The start of the range, inclusive' })
  ),
  to: Type.Optional(
    StringDate({ description: 'The end of the range, exclusive' })
  ),
  interval: Type.Optional(
    Type.String({
      pattern: AGGREGATE_INTERVAL_PATTERN,
      description:
        'The length of a period, an amount and a unit of s, m, h, d, w, mo or y; without it, only the total',
      example: '1d'
    })
  )
});

// The fields of a result follow the selection of the request, so they are left
// open, while the response must still declare its properties to serialize them
const AggregateResult = AnyJson({
  example: { price: { sum: 1250, avg: 62.5 } }
});

export const AggregateResponseData = Type.Object({
  total: AggregateResult,
  items: Type.Array(
    Type.Object({
      date: StringDate(),
      result: AggregateResult
    })
  )
});

// Every item of a bulk request is applied, or none, so a response without the
// records only counts them
export const BulkResponse = Type.Object(
  {
    success: Type.Boolean({ example: true }),
    count: Type.Integer({ minimum: 0, example: 2 })
  },
  { $id: 'BulkResponse' }
);

/**
 * Builds the route schemas of every resource route of a model, with the security, bot check headers, and error
 * responses of each route.
 *
 * @param {string} name - The model name.
 * @param {Object} routeAuthTypes - The authentication types accepted by each route.
 * @param {Object} routeCaptcha - The bot check config of each route.
 * @param {Object} [routeBulk={}] - The maximum items and the response type of each bulk route.
 * @param {Object} [routeErrorCodes={}] - The error codes of each route besides the ones of the framework.
 * @param {Object} [routeSeries={}] - The maximum points and the direct ingest of the series write routes.
 * @param {string} [view] - The view of the model the routes read and write through.
 * @return {ResourceSchemaConfig} The schema of each route.
 */
export function createSchema(
  name: string,
  routeAuthTypes: Record<ResourceRouteName, AuthType[] | undefined>,
  routeCaptcha: Record<ResourceRouteName, CaptchaConfig>,
  routeBulk: Partial<
    Record<
      ResourceRouteName,
      Pick<BulkRouteConfig, 'maxItems' | 'returnRecords'>
    >
  > = {},
  routeErrorCodes: Partial<Record<ResourceRouteName, ErrorCode[]>> = {},
  routeSeries: Pick<SeriesWriteRouteConfig, 'maxPoints' | 'allowDirect'> = {},
  view?: string
): ResourceSchemaConfig {
  const tag = plural(name);
  const model = injectModel(name);
  // The schemas of a view are those of its model, `PostPublicSingle`, `PostPublicQueryFilter`, ...
  const resourceModel = view ? viewModel(model, view) : model;
  name = resourceModel.name;

  const resourceName = camelToSnakeCase(name, ' ');

  // The path parameter follows the primary key type of this model, so a string
  // id is neither coerced to a number nor rejected by the request validation
  const idParams = resourceModel.idModel;

  // The errors of a route, along with the ones of its authentication
  const routeErrors = (route: ResourceRouteName, ...codes: ErrorCode[]) =>
    errorResponses(
      ...authErrorCodes(routeAuthTypes[route]),
      ...captchaErrorCodes(routeCaptcha[route]),
      ErrorCode.DatabaseOperationFailed,
      ErrorCode.DatabaseUnavailable,
      ...codes,
      ...(routeErrorCodes[route] ?? [])
    );

  // The errors of the geometries written and of the spatial filters
  const geo = hasSpatialFields(resourceModel.config);
  const geometryErrors = geo ? [ErrorCode.SpatialInvalidGeometry] : [];
  // A filter beyond the complexity limits is refused on every route taking one
  const spatialFilterErrors = [
    ErrorCode.ResourceFilterTooComplex,
    ...(geo
      ? [ErrorCode.SpatialInvalidFilter, ErrorCode.SpatialTooManyCandidates]
      : [])
  ];

  const createErrors = [
    ...geometryErrors,
    ErrorCode.ResourceForbidden,
    ErrorCode.ResourceInvalidRelation,
    ErrorCode.DatabaseUniqueViolation,
    ErrorCode.DatabaseForeignKeyViolation,
    ErrorCode.DatabaseNullViolation,
    ErrorCode.DatabaseValueTooLong,
    ErrorCode.DatabaseValueOutOfRange,
    ErrorCode.DatabaseInvalidValue
  ];

  const updateErrors = [
    ...geometryErrors,
    ErrorCode.ResourceNotFound,
    // An If-Match the resource no longer matches
    ErrorCode.ResourcePreconditionFailed,
    ErrorCode.ResourceForbidden,
    ErrorCode.ResourceInvalidRelation,
    ErrorCode.ResourceDeleteRestricted,
    ErrorCode.DatabaseWriteConflict,
    ErrorCode.DatabaseUniqueViolation,
    ErrorCode.DatabaseForeignKeyViolation,
    ErrorCode.DatabaseNullViolation,
    ErrorCode.DatabaseValueTooLong,
    ErrorCode.DatabaseValueOutOfRange,
    ErrorCode.DatabaseInvalidValue
  ];

  const deleteErrors = [
    ErrorCode.ResourceNotFound,
    ErrorCode.ResourceForbidden,
    ErrorCode.ResourceDeleteRestricted,
    ErrorCode.DatabaseForeignKeyViolation,
    ErrorCode.ResourcePreconditionFailed
  ];

  // The items of a bulk request, between one and the maximum of the route
  const bulkItems = (route: ResourceRouteName, items: TSchema) =>
    Type.Array(items, {
      minItems: 1,
      maxItems: routeBulk[route]?.maxItems ?? resourceConfig.BULK_MAX_ITEMS
    });

  const idValue = idParams.properties.id;

  const bulkItem = (data: string) =>
    Type.Object({ id: idValue, data: Type.Ref(data) });

  // The records a bulk request applied, as its single route responds with each,
  // or only their count
  const bulkResponse = (route: ResourceRouteName) =>
    (routeBulk[route]?.returnRecords ?? resourceConfig.BULK_RETURN_RECORDS)
      ? Type.Array(Type.Ref(`${name}Single`))
      : createSchemaModel(BulkResponse);

  // Register the recursive query filter and sort schemas of all loaded models,
  // referenced by the query, aggregate, and export request bodies
  registerQueryFilterSchemas();
  registerQuerySortSchemas();
  registerAggregateSelectSchemas();

  const filterData = Type.Object({
    filter: Type.Optional(Type.Ref(queryFilterName(name)))
  });

  const sortData = Type.Object({
    sort: querySortSchema(name)
  });

  const queryRequest = Composite([filterData, sortData, QueryRequestData], {
    $id: `${name}QueryRequest`
  });

  const queryResponse = Composite(
    [
      QueryResponseData,
      Type.Object({
        items: Type.Array(resourceModel.readManyModel)
      })
    ],
    { $id: `${name}QueryResponse` }
  );

  const selectData = Type.Object({
    select: Type.Ref(aggregateSelectName(name)),
    dateField: aggregateDateFieldSchema(resourceModel)
  });

  const aggregateRequest = Composite(
    [filterData, selectData, AggregateRequestData],
    { $id: `${name}AggregateRequest` }
  );

  const aggregateResponse = Composite([AggregateResponseData], {
    $id: `${name}AggregateResponse`
  });

  const exportRequest = Composite([filterData, sortData], {
    $id: `${name}ExportRequest`
  });

  // Inline, since the OpenAPI document derives the query parameters from them
  const filterParam = Type.Object({
    filter: Type.Optional(
      JsonParam(queryFilterName(name), 'The query filter, encoded as JSON')
    )
  });

  const sortParam = Type.Object({
    sort: querySortSchema(
      name,
      'Fields to sort the results by, given as a comma-separated field list ' +
        'or as a JSON-encoded object of field directions'
    )
  });

  const queryParams = Composite([filterParam, sortParam, QueryRequestData]);

  const aggregateParams = Composite([
    filterParam,
    Type.Object({
      select: JsonParam(
        aggregateSelectName(name),
        'The aggregate selection, encoded as JSON'
      ),
      dateField: aggregateDateFieldSchema(resourceModel)
    }),
    AggregateRequestData
  ]);

  const resourceSchemaConfig = {
    findSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['find']),
      headers: captchaHeaderSchema(routeCaptcha['find']),
      summary: `Find ${resourceName} data`,
      description: `Find ${resourceName} data`,
      response: {
        200: resourceModel.readOneModel,
        ...routeErrors(
          'find',
          ErrorCode.ResourceNotFound,
          ErrorCode.ResourceForbidden
        )
      },
      params: idParams
    },
    querySchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['query']),
      headers: captchaHeaderSchema(routeCaptcha['query']),
      summary: `Query ${resourceName} data`,
      description: `Query ${resourceName} data`,
      response: {
        200: createSchemaModel(queryResponse),
        ...routeErrors(
          'query',
          ErrorCode.ResourceInvalidSort,
          ErrorCode.ResourceInvalidCursor,
          ErrorCode.ResourceOffsetTooLarge,
          ...spatialFilterErrors
        )
      },
      body: createSchemaModel(queryRequest)
    },
    aggregateSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['aggregate']),
      headers: captchaHeaderSchema(routeCaptcha['aggregate']),
      summary: `Aggregate ${resourceName} data`,
      description: `Aggregate ${resourceName} data`,
      response: {
        200: createSchemaModel(aggregateResponse),
        ...routeErrors(
          'aggregate',
          ErrorCode.ResourceInvalidAggregate,
          ...spatialFilterErrors
        )
      },
      body: createSchemaModel(aggregateRequest)
    },
    queryGetSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['query']),
      headers: captchaHeaderSchema(routeCaptcha['query']),
      summary: `Query ${resourceName} data with query parameters`,
      description: `Query ${resourceName} data with query parameters`,
      response: {
        200: createSchemaModel(queryResponse),
        ...routeErrors(
          'query',
          ErrorCode.ResourceInvalidSort,
          ErrorCode.ResourceInvalidCursor,
          ErrorCode.ResourceOffsetTooLarge,
          ErrorCode.ResourceInvalidQueryParameter,
          ...spatialFilterErrors
        )
      },
      querystring: queryParams,
      [`x-${CONFIG_NAME}-request`]: `${name}QueryRequest`
    },
    aggregateGetSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['aggregate']),
      headers: captchaHeaderSchema(routeCaptcha['aggregate']),
      summary: `Aggregate ${resourceName} data with query parameters`,
      description: `Aggregate ${resourceName} data with query parameters`,
      response: {
        200: createSchemaModel(aggregateResponse),
        ...routeErrors(
          'aggregate',
          ErrorCode.ResourceInvalidAggregate,
          ErrorCode.ResourceInvalidQueryParameter,
          ...spatialFilterErrors
        )
      },
      querystring: aggregateParams,
      [`x-${CONFIG_NAME}-request`]: `${name}AggregateRequest`
    },
    createSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['create']),
      headers: captchaHeaderSchema(routeCaptcha['create']),
      summary: `Create ${resourceName} data`,
      description: `Create ${resourceName} data`,
      response: {
        201: resourceModel.readOneModel,
        ...routeErrors('create', ...createErrors)
      },
      body: resourceModel.createOneModel
    },
    updateSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['update']),
      headers: captchaHeaderSchema(routeCaptcha['update']),
      summary: `Update ${resourceName} data`,
      description: `Update the given fields of ${resourceName} data`,
      response: {
        200: resourceModel.readOneModel,
        ...routeErrors('update', ...updateErrors)
      },
      body: resourceModel.updateOneModel,
      params: idParams
    },
    replaceSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['replace']),
      headers: captchaHeaderSchema(routeCaptcha['replace']),
      summary: `Replace ${resourceName} data`,
      description:
        `Replace ${resourceName} data as a whole. The fields left out are ` +
        'reset to their default value, or to null, while the optional ' +
        'relations left out stay untouched',
      response: {
        200: resourceModel.readOneModel,
        ...routeErrors('replace', ...updateErrors)
      },
      body: resourceModel.replaceOneModel,
      params: idParams
    },
    deleteSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['delete']),
      headers: captchaHeaderSchema(routeCaptcha['delete']),
      summary: `Delete ${resourceName} data`,
      description: `Delete ${resourceName} data`,
      response: {
        200: resourceModel.readOneModel,
        ...routeErrors('delete', ...deleteErrors)
      },
      params: idParams
    },
    exportSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['export']),
      headers: captchaHeaderSchema(routeCaptcha['export']),
      summary: `Export ${resourceName} data`,
      description: `Export ${resourceName} data`,
      response: {
        200: {
          content: {
            'text/csv': {
              schema: Type.String({ format: 'binary' })
            }
          }
        },
        ...routeErrors(
          'export',
          ErrorCode.ResourceInvalidSort,
          ErrorCode.ExportFailed,
          ...spatialFilterErrors
        )
      },
      body: createSchemaModel(exportRequest)
    },
    fileUploadSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['fileUpload']),
      headers: captchaHeaderSchema(routeCaptcha['fileUpload']),
      summary: `Upload ${resourceName} files`,
      description:
        `Upload ${resourceName} files. With file versions, a text part ` +
        '`<field>:replace` holding the name of a current file makes the next ' +
        'file of the field its new version, and a file of a single file field ' +
        'always replaces the current one as its new version',
      consumes: ['multipart/form-data'],
      response: {
        200: resourceModel.filesModel,
        ...routeErrors(
          'fileUpload',
          ErrorCode.ResourceNotFound,
          ErrorCode.ResourceForbidden,
          ErrorCode.FileFieldNotFound,
          ErrorCode.FileUnsupportedType,
          ErrorCode.FileTooLarge,
          ErrorCode.FileLimitExceeded,
          ErrorCode.FileInvalidPath,
          ErrorCode.FileForbidden,
          ErrorCode.FileUploadFailed,
          ErrorCode.FileVersioningDisabled,
          ErrorCode.FileReplaceTargetInvalid,
          ErrorCode.FileProcessingFailed,
          ErrorCode.FileProcessorError,
          ErrorCode.FileStorageError
        )
      },
      body: resourceModel.fileUploadModel,
      params: idParams
    },
    fileDeleteSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['fileDelete']),
      headers: captchaHeaderSchema(routeCaptcha['fileDelete']),
      summary: `Delete ${resourceName} files`,
      description: `Delete ${resourceName} files`,
      response: {
        200: resourceModel.filesModel,
        ...routeErrors(
          'fileDelete',
          ErrorCode.ResourceNotFound,
          ErrorCode.ResourceForbidden,
          ErrorCode.FileNotFound,
          ErrorCode.FileForbidden,
          ErrorCode.FileNoneProvided,
          ErrorCode.FileDeleteFailed,
          ErrorCode.FileStorageError
        )
      },
      body: resourceModel.fileDeleteModel,
      params: idParams
    },
    fileVersionsSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['fileVersions']),
      headers: captchaHeaderSchema(routeCaptcha['fileVersions']),
      summary: `List ${resourceName} file versions`,
      description:
        `List the versions of a current ${resourceName} file, newest first, ` +
        'the URL of a previous version being the URL of the current file with ' +
        'its `version`',
      response: {
        200: Type.Array(Type.Ref('FileSingle')),
        ...routeErrors(
          'fileVersions',
          ErrorCode.ResourceNotFound,
          ErrorCode.ResourceForbidden,
          ErrorCode.FileNotFound,
          ErrorCode.FileForbidden,
          ErrorCode.FileVersioningDisabled
        )
      },
      querystring: Type.Object({
        name: Type.String({
          description: 'The name of the current file',
          example: 'image_123.png'
        })
      }),
      params: idParams
    },
    fileVersionDeleteSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['fileVersionDelete']),
      headers: captchaHeaderSchema(routeCaptcha['fileVersionDelete']),
      summary: `Delete ${resourceName} file versions`,
      description:
        `Delete versions of ${resourceName} files, by the name of the current ` +
        'file and the version number. Deleting the current version (`latest`) ' +
        'makes the previous version the current one',
      response: {
        200: Type.Array(Type.Ref('FileSingle')),
        ...routeErrors(
          'fileVersionDelete',
          ErrorCode.ResourceNotFound,
          ErrorCode.ResourceForbidden,
          ErrorCode.FileNotFound,
          ErrorCode.FileForbidden,
          ErrorCode.FileNoneProvided,
          ErrorCode.FileDeleteFailed,
          ErrorCode.FileVersioningDisabled,
          ErrorCode.FileVersionNotFound,
          ErrorCode.FileStorageError
        )
      },
      body: resourceModel.fileVersionDeleteModel,
      params: idParams
    },
    bulkCreateSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['bulkCreate']),
      headers: captchaHeaderSchema(routeCaptcha['bulkCreate']),
      summary: `Create many ${resourceName} data`,
      description:
        `Create many ${resourceName} data in a single transaction, ` +
        'either every item or none',
      response: {
        201: bulkResponse('bulkCreate'),
        ...routeErrors('bulkCreate', ...createErrors)
      },
      body: bulkItems('bulkCreate', Type.Ref(`${name}Create`))
    },
    bulkUpdateSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['bulkUpdate']),
      headers: captchaHeaderSchema(routeCaptcha['bulkUpdate']),
      summary: `Update many ${resourceName} data`,
      description:
        `Update the given fields of many ${resourceName} data in a single ` +
        'transaction, either every item or none',
      response: {
        200: bulkResponse('bulkUpdate'),
        ...routeErrors('bulkUpdate', ...updateErrors)
      },
      body: bulkItems('bulkUpdate', bulkItem(`${name}Update`))
    },
    bulkReplaceSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['bulkReplace']),
      headers: captchaHeaderSchema(routeCaptcha['bulkReplace']),
      summary: `Replace many ${resourceName} data`,
      description:
        `Replace many ${resourceName} data as a whole in a single ` +
        'transaction, either every item or none',
      response: {
        200: bulkResponse('bulkReplace'),
        ...routeErrors('bulkReplace', ...updateErrors)
      },
      body: bulkItems('bulkReplace', bulkItem(`${name}Replace`))
    },
    bulkDeleteSchema: {
      tags: [tag],
      security: authSchema(routeAuthTypes['bulkDelete']),
      headers: captchaHeaderSchema(routeCaptcha['bulkDelete']),
      summary: `Delete many ${resourceName} data`,
      description:
        `Delete many ${resourceName} data by their ids in a single ` +
        'transaction, either every item or none',
      response: {
        200: bulkResponse('bulkDelete'),
        ...routeErrors('bulkDelete', ...deleteErrors)
      },
      body: Type.Array(idValue, {
        minItems: 1,
        maxItems:
          routeBulk['bulkDelete']?.maxItems ?? resourceConfig.BULK_MAX_ITEMS,
        uniqueItems: true
      })
    }
  };

  if (hasSeries(resourceModel.config)) {
    Object.assign(
      resourceSchemaConfig,
      createSeriesSchemas({
        name,
        resourceName,
        tag,
        idParams,
        idValue,
        seriesModel: resourceModel.seriesModel,
        filterName: queryFilterName(name),
        maxPoints: routeSeries.maxPoints,
        allowDirect: routeSeries.allowDirect,
        route: (route) => ({
          security: authSchema(routeAuthTypes[route]),
          headers: captchaHeaderSchema(routeCaptcha[route])
        }),
        errors: (route, ...codes) => routeErrors(route, ...codes)
      })
    );
  }

  for (const schemaConfig of Object.values(resourceSchemaConfig)) {
    (schemaConfig as Record<string, unknown>)[`x-${CONFIG_NAME}-resource`] =
      name;
  }

  return resourceSchemaConfig;
}

/**
 * The model of a view of a model.
 *
 * @param {ResourceModel} model - The model.
 * @param {string} view - The name of the view.
 * @return {ResourceModel} The model of the view.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a view the model does not declare.
 */
export function viewModel(model: ResourceModel, view: string): ResourceModel {
  const found = model.views?.[view];
  if (!found) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The model ${model.name} has no view '${view}'` +
        (model.views ? `, only ${Object.keys(model.views).join(', ')}` : '')
    );
  }
  return found;
}
