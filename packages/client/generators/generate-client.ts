import { HttpMethod } from 'openapi-typescript-helpers';
import { FetchClient } from '../clients';
import { realtimeSpec, toSchemaObject } from '../utils';
import {
  OpenApiDocument,
  OpenApiOperation,
  RoutePathConfig,
  RouteType
} from '../types';
import {
  ACCOUNT_MODULE_TYPE,
  ACCOUNT_OPERATIONS,
  AUTH_MODULE_TYPE,
  AUTH_OPERATIONS,
  CONFIG_FIELD,
  CONFIG_MODULE_FIELD,
  CONFIG_RESOURCE_FIELD,
  FILE_OPERATIONS,
  FRAMEWORKS,
  HEALTH_MODULE_TYPE,
  HEALTH_OPERATIONS,
  PAYMENTS_MODULE_TYPE,
  PAYMENTS_OPERATION_PATHS,
  PAYMENTS_OPERATIONS,
  PROBLEM_DETAILS_TITLE,
  REALTIME_MODULE_TYPE,
  RESOURCE_FILE_OPERATIONS,
  RESOURCE_MODULE_TYPE,
  RESOURCE_OPERATIONS,
  RESOURCE_SERIES_OPERATIONS,
  TWO_FACTOR_MODULE_TYPE,
  TWO_FACTOR_OPERATION_PATHS,
  TWO_FACTOR_OPERATIONS
} from '../constants';

export type SchemaRoutes = {
  resource: Record<string, string[]>;
  resourceMethods: Record<string, Record<string, HttpMethod[]>>;
  auth: string[];
  account: string[];
  twoFactor: string[];
  payments: string[];
  health: string[];
  files: string[];
  custom: { method: HttpMethod; path: string; operationName: string }[];
};

type RouteDetails = {
  type: RouteType;
  operationName: string;
  resourceName?: string;
};

/**
 * Generates a client class based on the provided OpenAPI schema and already generated types.
 *
 * @param {string | OpenApiDocument} schema - The OpenAPI schema used to generate the client. Can be a string
 * (URL or JSON/YAML) or an object.
 * @param {string} [clientName] - Optional name of the client class name to be generated. (default: derived from OpenAPI
 * title or WeaverClient if title is missing)
 * @param {string} [framework='fetch'] - Optional framework for which to generate the client class.
 * @param {string} [typesPath] - Optional path to the types module, for importing related type definitions.
 * @param {boolean} [noTypes=false] - Optional flag to disable client class generic types, useful for environments
 * without type support.
 * @return {Promise<string>} A Promise that resolves to the generated client class as a string.
 */
export async function generateClient(
  schema: string | OpenApiDocument,
  clientName?: string,
  framework: (typeof FRAMEWORKS)[number] = 'fetch',
  typesPath?: string,
  noTypes: boolean = false
): Promise<string> {
  const schemaObject =
    typeof schema === 'string' ? await toSchemaObject(schema) : schema;

  // Resolve the client class name, convert to CamelCase, and sanitize
  const className = (
    clientName || `${toCamelCase(schemaObject.info.title) || 'Weaver'}Client`
  ).replace(/[^a-zA-Z0-9_$]/g, '');

  // Resolve the type import statement and types prefix
  const typeName = 'Type';
  const typePrefix = typesPath ? `${typeName}.` : '';
  // The client re-exports the types of their own file, so they are imported from the client too
  const pathsTypeImport =
    typesPath && !noTypes
      ? `import * as ${typeName} from '${typesPath}';\n\nexport * from '${typesPath}';\n`
      : '';
  const pathsTypeGeneric = !noTypes ? `<${typePrefix}paths>` : '';
  const errorExports = generateErrorExports(
    noTypes ? undefined : `${typePrefix}paths`,
    noTypes ? undefined : errorCodeType(schemaObject, typePrefix)
  );

  const config: RoutePathConfig = schemaObject[CONFIG_FIELD];
  const realtime = realtimeSpec(schemaObject);

  const schemaRoutes = collectSchemaRoutes(schemaObject);

  const clientMethods: {
    name: string;
    expression: string;
    query?: boolean;
  }[] = [];

  // Utility function for generating generic types for client methods using
  // module type prefix and omitted types based on operations usage
  const makeGenericTypes = (
    moduleTypeName: string | undefined,
    operations: Record<string, string>,
    usedOperations: string[],
    inapplicable: readonly string[] = [],
    selectUsed: boolean = false
  ): string => {
    if (noTypes) {
      return '';
    }

    const genericTypes: string[] = [];

    if (moduleTypeName) {
      genericTypes.push(`${typePrefix}${moduleTypeName}`);
    }

    // The operations the module cannot have are left out by the types of the runtime library, so the
    // shorter list of the used or the omitted operations is given
    const quoted = (fields: string[]) =>
      `[${fields.map((field) => "'" + field + "'").join(', ')}]`;
    const omittedFields = Object.keys(operations).filter(
      (o) => !usedOperations.includes(o) && !inapplicable.includes(o)
    );
    const usedFields = Object.keys(operations).filter((o) =>
      usedOperations.includes(o)
    );
    if (selectUsed && usedFields.length < omittedFields.length) {
      genericTypes.push(`{ only: ${quoted(usedFields)} }`);
    } else if (omittedFields.length > 0) {
      genericTypes.push(quoted(omittedFields));
    }

    return genericTypes.length > 0 ? `<${genericTypes.join(', ')}>` : '';
  };

  // Add auth client
  if (schemaRoutes.auth.length > 0) {
    const genericTypes = makeGenericTypes(
      AUTH_MODULE_TYPE,
      AUTH_OPERATIONS,
      schemaRoutes.auth
    );
    clientMethods.push({
      name: 'auth',
      expression: `this.authClient${genericTypes}('${config.routePrefixes.auth}')`
    });
  }

  // Add account client
  if (schemaRoutes.account.length > 0) {
    const genericTypes = makeGenericTypes(
      ACCOUNT_MODULE_TYPE,
      ACCOUNT_OPERATIONS,
      schemaRoutes.account
    );
    clientMethods.push({
      name: 'account',
      expression: `this.accountClient${genericTypes}('${config.routePrefixes.account}')`
    });
  }

  // Add two-factor authentication client
  if (schemaRoutes.twoFactor.length > 0) {
    const genericTypes = makeGenericTypes(
      TWO_FACTOR_MODULE_TYPE,
      TWO_FACTOR_OPERATIONS,
      schemaRoutes.twoFactor
    );
    clientMethods.push({
      name: 'twoFactor',
      expression: `this.twoFactorClient${genericTypes}('${config.routePrefixes.twoFactor}')`
    });
  }

  // Add payments client
  if (schemaRoutes.payments.length > 0) {
    const genericTypes = makeGenericTypes(
      PAYMENTS_MODULE_TYPE,
      PAYMENTS_OPERATIONS,
      schemaRoutes.payments
    );
    clientMethods.push({
      name: 'payments',
      expression: `this.paymentsClient${genericTypes}('${paymentsPrefix(config)}')`
    });
  }

  // Add health client
  if (schemaRoutes.health.length > 0) {
    const genericTypes = makeGenericTypes(
      HEALTH_MODULE_TYPE,
      HEALTH_OPERATIONS,
      schemaRoutes.health
    );
    clientMethods.push({
      name: 'health',
      expression: `this.healthClient${genericTypes}('${config.routePrefixes.health}')`
    });
  }

  // Add file client
  if (schemaRoutes.files.length > 0) {
    const genericTypes = makeGenericTypes(
      undefined,
      FILE_OPERATIONS,
      schemaRoutes.files
    );
    clientMethods.push({
      name: 'files',
      expression: `this.filesClient${genericTypes}('${config.routePrefixes.files}')`
    });
  }

  // Add realtime client
  if (realtime) {
    const genericTypes = noTypes
      ? ''
      : `<${typePrefix}${REALTIME_MODULE_TYPE}>`;
    clientMethods.push({
      name: 'realtime',
      expression: `this.realtimeClient${genericTypes}('${realtime.routePrefix}'${realtimeTransports(realtime.transports)})`
    });
  }

  // Add resource clients
  for (const [name, operations] of Object.entries(schemaRoutes.resource)) {
    const basePath = config.resourcePaths.find(
      (p) => p.name === name
    )?.basePath;
    if (!basePath) {
      continue;
    }

    const lowerName = name.charAt(0).toLowerCase() + name.slice(1);
    const resourcePath = `${config.routePrefixes.api}${basePath}`;
    const genericTypes = makeGenericTypes(
      `${name}${RESOURCE_MODULE_TYPE}`,
      RESOURCE_OPERATIONS,
      operations,
      inapplicableOperations(schemaObject, name),
      true
    );

    const methods = resourceMethods(schemaRoutes.resourceMethods[name]);

    clientMethods.push({
      name: lowerName,
      expression: `this.resourceClient${genericTypes}('${resourcePath}'${methods ? `, ${methods}` : ''})`
    });
  }

  // Add custom requests
  for (const customRoute of schemaRoutes.custom) {
    const { method, path, operationName } = customRoute;
    clientMethods.push({
      name: operationName,
      expression: `this.customRequest('${method}', '${path}')`,
      query: method === 'get'
    });
  }

  // Combine and resolve all client methods
  let clientMethodContent = '';
  const usedMethodNames = new Set<string>(
    Object.getOwnPropertyNames(FetchClient.prototype)
  );
  const customQueries: string[] = [];
  for (const { name, expression, query } of clientMethods) {
    // Uppercase the method name if it conflicts with existing class properties
    const propName = usedMethodNames.has(name)
      ? name.charAt(0).toUpperCase() + name.slice(1)
      : name;
    clientMethodContent += `public ${propName} = ${expression};\n\n`;
    usedMethodNames.add(propName);
    if (query) {
      customQueries.push(propName);
    }
  }

  // Generate framework-specific client code
  if (framework === 'angular') {
    return generateAngularClient(
      pathsTypeImport,
      pathsTypeGeneric,
      className,
      clientMethodContent,
      errorExports
    );
  }

  return generateFetchClient(
    pathsTypeImport,
    pathsTypeGeneric,
    className,
    clientMethodContent,
    errorExports,
    framework === 'react' ? customQueries : undefined
  );
}

/**
 * Sorts the routes of an OpenAPI schema into the operations of the module clients (auth, account, two-factor,
 * payments, health, files), of the resource clients, and the custom routes, which only the generated `customRequest`
 * methods call.
 *
 * @param {OpenApiDocument} schemaObject - The OpenAPI schema.
 * @return {SchemaRoutes} The routes of the schema by client.
 */
export function collectSchemaRoutes(
  schemaObject: OpenApiDocument
): SchemaRoutes {
  const config: RoutePathConfig = schemaObject[CONFIG_FIELD];
  const realtime = realtimeSpec(schemaObject);

  const schemaRoutes: SchemaRoutes = {
    resource: {},
    resourceMethods: {},
    auth: [],
    account: [],
    twoFactor: [],
    payments: [],
    health: [],
    files: [],
    custom: []
  };

  for (const [path, item] of Object.entries(schemaObject.paths || {})) {
    // Skip object references
    if ('$ref' in item) {
      continue;
    }

    for (const [method, operation] of Object.entries(item) as [
      HttpMethod,
      OpenApiOperation
    ][]) {
      // Pass only for valid HTTP methods
      if (['servers', 'parameters'].includes(method)) {
        continue;
      }

      const { type, operationName, resourceName } = routeDetails(
        path,
        method,
        operation,
        config
      );

      // Populate schema routes based on route details
      if (type === 'resource') {
        if (!resourceName) {
          continue;
        }
        schemaRoutes.resource[resourceName] ??= [];
        if (!schemaRoutes.resource[resourceName].includes(operationName)) {
          schemaRoutes.resource[resourceName].push(operationName);
        }
        schemaRoutes.resourceMethods[resourceName] ??= {};
        (schemaRoutes.resourceMethods[resourceName][operationName] ??= []).push(
          method
        );
      } else if (type === 'custom') {
        if (
          path.startsWith(`${config.routePrefixes.auth}/login/`) ||
          // The realtime routes are called by the realtime client
          (realtime && path.startsWith(`${realtime.routePrefix}/`))
        ) {
          continue;
        }
        schemaRoutes.custom.push({
          method,
          path,
          operationName
        });
      } else {
        schemaRoutes[type].push(operationName);
      }
    }
  }

  return schemaRoutes;
}

/**
 * Lists the operations a resource cannot have: those of the files or the time series its model does not declare.
 *
 * @param {OpenApiDocument} schemaObject - The OpenAPI schema.
 * @param {string} name - The name of the resource.
 * @return {string[]} The operations.
 */
function inapplicableOperations(
  schemaObject: OpenApiDocument,
  name: string
): string[] {
  const titles = new Set(
    Object.values(schemaObject.components?.schemas ?? {}).map(
      (schema) => (schema as { title?: string }).title
    )
  );
  return [
    ...(titles.has(`${name}Files`) ? [] : RESOURCE_FILE_OPERATIONS),
    ...(titles.has(`${name}SeriesQuery`) ? [] : RESOURCE_SERIES_OPERATIONS)
  ];
}

function generateFetchClient(
  pathsTypeImport: string,
  pathsTypeGeneric: string,
  className: string,
  clientMethodContent: string,
  errorExports: GeneratedErrorExports,
  reactQueries?: string[]
): string {
  const react = reactQueries ? generateReactBindings(reactQueries) : undefined;
  return `import { type ClientConfig, ClientError, FetchClient${errorExports.imports} } from '@appweaver/client';
${react ? `${react.imports}\n` : ''}${pathsTypeImport}
export class ${className} extends FetchClient${pathsTypeGeneric} {
  ${clientMethodContent}
}

export function createClient(config: ClientConfig): ${className} {
  return new ${className}(config);
}
${react ? `\n${react.content}` : ''}
export { ClientError };
${errorExports.content}`;
}

/**
 * Generates the React bindings of a fetch client: the provider of the client, and the hooks of its queries and
 * mutations for TanStack Query.
 *
 * @param {string[]} customQueries - The custom routes read with a query, the `GET` ones.
 * @return {{ imports: string; content: string }} The import of the client library, and the declarations to export.
 */
function generateReactBindings(customQueries: string[]): {
  imports: string;
  content: string;
} {
  const queries = customQueries.map((name) => `'${name}'`).join(', ');
  return {
    imports: `import { createReactClient } from '@appweaver/client/react';`,
    content: `/** The custom routes read with a query, the \`GET\` ones; every other custom route is a mutation. */
export const customQueries = [${queries}] as const;

/**
 * The React bindings of the client: its provider, the hook returning it, and the queries and the mutations of its
 * operations for TanStack Query, from a hook and outside the components.
 */
export const { ClientProvider, useClient, useApi, createApi } = createReactClient(createClient, { queries: customQueries });
`
  };
}

function generateAngularClient(
  pathsTypeImport: string,
  pathsTypeGeneric: string,
  className: string,
  clientMethodContent: string,
  errorExports: GeneratedErrorExports
): string {
  return `import { type ClientConfig, ClientError${errorExports.imports} } from '@appweaver/client';
import { AngularClient } from '@appweaver/client/angular';
import {
  HttpClient,
  HttpErrorResponse,
  HttpHeaders,
  HttpResponse,
  HttpResponseBase
} from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
${pathsTypeImport}
export class ${className} extends AngularClient${pathsTypeGeneric} {
  constructor(http: HttpClient, config: ClientConfig) {
    super(${className}.fetchHandler(http), config);
  }

  ${clientMethodContent}
  
  private static fetchHandler(http: HttpClient) {
    return async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const request = input instanceof Request ? input : null;

      const url = request
        ? request.url
        : input instanceof URL
          ? input.toString()
          : input;

      const method = init?.method ?? request?.method ?? 'GET';

      const headers = new HttpHeaders(
        Object.fromEntries(
          new Headers(init?.headers ?? request?.headers ?? {}).entries()
        )
      );

      const body =
        method === 'GET' || method === 'HEAD'
          ? undefined
          : (init?.body ?? request?.body ?? undefined);

      let parsedBody: any;
      if (body) {
        if (headers.get('Content-Type')?.includes('multipart')) {
          parsedBody = await new Response(body).blob();
        } else {
          try {
            parsedBody = JSON.parse(await new Response(body).text());
          } catch (e) {
            parsedBody = body;
          }
        }
      }

      try {
        const angularResponse: HttpResponse<Blob> = await firstValueFrom(
          http.request(method, url as string, {
            body: parsedBody,
            headers: headers,
            observe: 'response',
            responseType: 'blob',
            withCredentials: init?.credentials === 'include'
          })
        );
        return ${className}.toResponse(angularResponse, angularResponse.body);
      } catch (e) {
        if (e instanceof HttpErrorResponse && e.status >= 200 && e.status <= 599) {
          const body =
            e.error instanceof Blob || typeof e.error === 'string' || e.error == null
              ? e.error
              : JSON.stringify(e.error);
          return ${className}.toResponse(e, body);
        }
        throw e;
      }
    };
  }

  private static toResponse(
    response: HttpResponseBase,
    body: BodyInit | null
  ): Response {
    const headers = new Headers();
    response.headers.keys().forEach((key: string) => {
      const value = response.headers.get(key);
      if (value !== null) {
        headers.set(key, value);
      }
    });

    const nullBody = [101, 204, 205, 304].includes(response.status);
    return new Response(nullBody ? null : body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
}

export { ClientError };
${errorExports.content}`;
}

type GeneratedErrorExports = { imports: string; content: string };

/**
 * Generates the error types and guards of the client: `ApiError`, a `ClientError` typed by the error codes of the
 * API, the `isApiError` guard narrowing a caught error to it, and `RouteErrorCode`, the error codes a route responds
 * with. An untyped client gets the guard only.
 *
 * @param {string} [pathsType] - The type of the paths of the API, unless the client is untyped.
 * @param {string} [errorCodeType] - The type of the error codes of the API, when the schema declares them.
 * @return {GeneratedErrorExports} The names to import from the client library, and the declarations to export.
 */
function generateErrorExports(
  pathsType?: string,
  errorCodeType?: string
): GeneratedErrorExports {
  const apiError = [
    '/** An error response of the API, its `code` typed by the error codes of the API. */',
    `export type ApiError = ClientError${errorCodeType ? `<${errorCodeType}>` : ''};`,
    '',
    '/** Checks whether a caught error is an error response of the API, typing its `code`. */',
    'export function isApiError(error: unknown): error is ApiError {',
    '  return isClientError(error);',
    '}'
  ].join('\n');

  if (!pathsType) {
    return { imports: ', isClientError', content: `\n${apiError}\n` };
  }

  const routeErrorCode = [
    '/**',
    " * The error codes a route of the API responds with, i.e. `RouteErrorCode<'get', '/api/posts/{id}'>`. Narrow a",
    ' * caught error to them with `client.isRouteError(error, method, path)`.',
    ' */',
    `export type RouteErrorCode<Method extends string, Path extends keyof ${pathsType}> =`,
    `  ClientRouteErrorCode<${pathsType}, Method, Path>;`
  ].join('\n');

  return {
    imports: ', type ClientRouteErrorCode, isClientError',
    content: `\n${apiError}\n\n${routeErrorCode}\n`
  };
}

/**
 * Returns the type of the error codes of the API: the `code` of the problem details schema, referred to by the key
 * of its definition, so it holds whatever name the generated types give its enum (`ErrorCode` unless the schema
 * declares a type of that name itself).
 *
 * @param {OpenApiDocument} schema - The OpenAPI schema of the API.
 * @param {string} typePrefix - The prefix of the types imported from a separate module.
 * @return {string | undefined} The type, or undefined when the schema declares no error codes.
 */
function errorCodeType(
  schema: OpenApiDocument,
  typePrefix: string
): string | undefined {
  const [key] =
    Object.entries<any>(schema.components?.schemas ?? {}).find(
      ([, definition]) =>
        definition?.title === PROBLEM_DETAILS_TITLE &&
        Array.isArray(definition.properties?.code?.enum)
    ) ?? [];
  return key
    ? `${typePrefix}components['schemas']['${key}']['code']`
    : undefined;
}

/**
 * Retrieves the details for a specific route based on the provided path, HTTP method, and configuration.
 *
 * @param {string} path - The URL path for which route details are determined.
 * @param {HttpMethod} method - The HTTP method associated with the route (e.g., GET, POST).
 * @param {OpenApiOperation} operation - The operation object containing metadata related to the route.
 * @param {RoutePathConfig} config - The schema configuration object containing route prefixes and resource paths.
 * @return {RouteDetails} An object representing the type of route, optionally including the operation name and
 * resource name if applicable.
 */
function routeDetails(
  path: string,
  method: HttpMethod,
  operation: OpenApiOperation,
  config: RoutePathConfig
): RouteDetails {
  try {
    const prefixChecks: [
      RouteType,
      string,
      Record<string, HttpMethod>,
      Record<string, string>?
    ][] = [
      ['auth', config.routePrefixes.auth, AUTH_OPERATIONS],
      [
        'twoFactor',
        config.routePrefixes.twoFactor,
        TWO_FACTOR_OPERATIONS,
        TWO_FACTOR_OPERATION_PATHS
      ],
      ['account', config.routePrefixes.account, ACCOUNT_OPERATIONS],
      ['health', config.routePrefixes.health, HEALTH_OPERATIONS],
      ['files', config.routePrefixes.files, FILE_OPERATIONS]
    ];

    // Try to detect predefined module-specific routes
    for (const [routeType, prefix, operations, paths] of prefixChecks) {
      const operationName = routeOperation(
        path,
        method,
        prefix,
        operations,
        paths
      );
      if (operationName) {
        return { type: routeType, operationName };
      }
    }

    // The routes of the payments are among the ones of the API, so they are told by the mark of their module
    if (operation[CONFIG_MODULE_FIELD] === 'payments') {
      const operationName = routeOperation(
        path,
        method,
        paymentsPrefix(config),
        PAYMENTS_OPERATIONS,
        PAYMENTS_OPERATION_PATHS
      );
      if (operationName) {
        return { type: 'payments', operationName };
      }
    }

    // Try to detect resource routes using resource name and route prefix
    const resourceName = operation[CONFIG_RESOURCE_FIELD];
    const resourcePath = config.resourcePaths.find(
      (rp) => rp.name === resourceName
    )?.basePath;
    const resourcePathPrefix = `${config.routePrefixes.api}${resourcePath}`;
    if (resourceName && resourcePath && path.startsWith(resourcePathPrefix)) {
      const pathSuffix = path.replace(resourcePathPrefix, '');
      const operationName = resourceOperation(pathSuffix, method);
      if (operationName) {
        return { type: 'resource', resourceName, operationName };
      }
    }
  } catch {
    // If schema config is invalid or missing, default to custom route type
    return {
      type: 'custom',
      operationName: createOperationName(path, method, config)
    };
  }

  return {
    type: 'custom',
    operationName: createOperationName(path, method, config)
  };
}

/** The path the payments routes are under: the prefix of the API, empty for an API at the root. */
function paymentsPrefix(config: RoutePathConfig): string {
  return config.routePrefixes.api.replace(/\/$/, '');
}

/**
 * Generates an operation name based on the provided API path, HTTP method, and schema configuration.
 *
 * @param {string} path - The API path for which the operation name is being generated.
 * @param {HttpMethod} method - The HTTP method (e.g., GET, POST, PUT) associated with the operation.
 * @param {RoutePathConfig} config - The configuration object containing schema details, including route prefixes.
 * @return {string} A generated string representing the operation name.
 */
function createOperationName(
  path: string,
  method: HttpMethod,
  config: RoutePathConfig
): string {
  if (path.replace(config.routePrefixes.api, '').replace('/', '') === '') {
    return 'info';
  }

  const capitalize = (str: string): string => {
    return str.charAt(0).toUpperCase() + str.slice(1);
  };

  const parts = path.split('/');
  const camelCasePath = parts
    .filter((part) => part.length > 0)
    .map((part, index) => {
      if (part.startsWith('{') && part.endsWith('}')) {
        const nextPart = parts[index + 1];
        const partSlice = part.slice(1, -1).replace('*', 'Any');
        if (nextPart && nextPart.length > 0) {
          return 'By' + capitalize(partSlice);
        }
        return 'By' + capitalize(partSlice);
      }
      return capitalize(part);
    })
    .join('')
    .replace(/-[a-z0-9]/g, (match) => match.replace('-', '').toUpperCase())
    .replace(/^By(.*)/g, 'by$1');

  return `${method}${camelCasePath}`;
}

/**
 * Finds a route operation based on the given path, method, prefix, and operations mappings.
 *
 * @param {string} path - The request path to be matched against the operations.
 * @param {HttpMethod} method - The HTTP method to be matched (e.g., GET, POST).
 * @param {string} prefix - The prefix to be removed from the path before processing.
 * @param {Record<string, HttpMethod>} operations - A record mapping operation names to their corresponding HTTP methods.
 * @param {Record<string, string>} [paths={}] - The paths of the operations whose name is not their path.
 * @return {string | undefined} The matching operation name, or `undefined` if no match is found.
 */
function routeOperation(
  path: string,
  method: HttpMethod,
  prefix: string,
  operations: Record<string, HttpMethod>,
  paths: Record<string, string> = {}
): string | undefined {
  if (!path.startsWith(`${prefix}/`)) {
    return undefined;
  }

  const normalize = (route: string) => route.replace(/[-/]/g, '').toLowerCase();
  const normalizedRoute = normalize(
    path
      .slice(prefix.length)
      .replace(/^\//, '')
      .replace(/\/\{[\w*]+}$/, '')
  );

  return Object.entries(operations).find(
    ([operation, operationMethod]) =>
      normalizedRoute === normalize(paths[operation] ?? operation) &&
      method === operationMethod
  )?.[0];
}

/**
 * Determines the resource operation based on the provided path suffix and HTTP method.
 *
 * @param {string} pathSuffix - The suffix of the path used to identify a specific resource operation.
 * @param {HttpMethod} method - The HTTP method (e.g., GET, POST, PUT, DELETE) corresponding to the operation.
 * @return {string | undefined} - The matching resource operation key, or undefined if no
 * match is found.
 */
function resourceOperation(
  pathSuffix: string,
  method: HttpMethod
): keyof typeof RESOURCE_OPERATIONS | undefined {
  const operationMap: Record<
    string,
    Record<string, keyof typeof RESOURCE_OPERATIONS>
  > = {
    get: {
      '{id}': 'find',
      query: 'query',
      aggregate: 'aggregate',
      '{id}/file-versions': 'fileVersions',
      '{id}/series': 'querySeries'
    },
    post: {
      query: 'query',
      aggregate: 'aggregate',
      '': 'create',
      export: 'export',
      '{id}/files': 'uploadFiles',
      '{id}/delete-files': 'deleteFiles',
      '{id}/delete-file-versions': 'deleteFileVersions',
      bulk: 'bulkCreate',
      '{id}/series': 'writeSeries',
      series: 'writeManySeries',
      'series/query': 'queryManySeries',
      '{id}/delete-series': 'deleteSeries'
    },
    put: {
      '{id}': 'replace',
      bulk: 'bulkReplace'
    },
    patch: {
      '{id}': 'update',
      bulk: 'bulkUpdate'
    },
    delete: {
      '{id}': 'delete',
      bulk: 'bulkDelete'
    }
  };

  return operationMap[method]?.[pathSuffix.replace(/^\//, '')];
}

/**
 * Builds the methods argument of a resource client, listing the operations
 * exposed only as GET routes. Those exposed with both methods use POST.
 *
 * @param {Record<string, HttpMethod[]>} [operationMethods] - The HTTP methods of every resource operation.
 * @return {string | undefined} The methods object literal, or `undefined` when every operation is sent as POST.
 */
function resourceMethods(
  operationMethods: Record<string, HttpMethod[]> = {}
): string | undefined {
  const getOnly = ['query', 'aggregate'].filter(
    (operation) =>
      operationMethods[operation]?.includes('get') &&
      !operationMethods[operation].includes('post')
  );

  return getOnly.length > 0
    ? `{ ${getOnly.map((operation) => `${operation}: 'get'`).join(', ')} }`
    : undefined;
}

/**
 * Converts a given string to CamelCase format.
 * Words in the input string can be separated by spaces, dashes, or underscores.
 *
 * @param {string} text - The input string to be converted to CamelCase.
 * @return {string} The converted string in CamelCase format.
 */
function toCamelCase(text: string): string {
  const result = text.replace(/[\s\-_]+[a-z0-9]/g, (match) =>
    match.replace(/[\s\-_]+/, '').toUpperCase()
  );
  return result.charAt(0).toUpperCase() + result.slice(1);
}

/**
 * The transports argument of the realtime client, the ones the server enables, so the `auto` transport of the client
 * picks one of them.
 *
 * @param {string[]} [transports] - The transports of the `x-appweaver-realtime` extension.
 * @return {string} The argument, empty when the extension lists none.
 */
function realtimeTransports(transports?: string[]): string {
  const known = (transports ?? []).filter((t) =>
    ['websocket', 'sse'].includes(t)
  );
  return known.length > 0 ? `, [${known.map((t) => `'${t}'`).join(', ')}]` : '';
}
