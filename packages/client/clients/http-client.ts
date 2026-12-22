import {
  FetchResponse,
  HttpMethod,
  InitParam,
  Middleware,
  MiddlewareContext,
  Operation,
  ParseAs,
  RequestHeaders,
  RequestOptions,
  RequestPaths,
  RouteOptions
} from '../types/http';

/** A request method of {@link HttpClient}, typed by the routes of its HTTP method. */
export type HttpClientMethod<Paths extends {}, Method extends HttpMethod> = <
  Path extends RequestPaths<Paths, Method>,
  Init extends RouteOptions<Paths, Path, Method>
>(
  path: Path,
  ...init: InitParam<Init>
) => Promise<FetchResponse<Operation<Paths, Path, Method>, Init>>;

/** The options of {@link HttpClient}. */
export type HttpClientOptions = {
  /** The base URL prepended to every request path, by default none. */
  baseUrl?: string;
  /** Sends the requests, by default the global `fetch`. */
  fetch?: (request: Request) => Promise<Response>;
};

const PATH_PARAMETER = /\{([^{}]+)\}/g;

// A `.` or `..` segment, which a URL resolves percent-encoded too, reaching another route
const DOT_SEGMENT = /(?:^|[\\/])(?:\.|%2e){1,2}(?:[\\/]|$)/i;

/** Encodes a parameter, whose value has no nested ones. */
function encodeValue(value: unknown): string {
  if (typeof value === 'object') {
    throw new Error(
      'A nested array or object cannot be sent as a parameter, write it with a serializer of your own'
    );
  }
  return encodeURIComponent(value as string | number | boolean);
}

/**
 * Writes query parameters: an array repeats its parameter (`id=1&id=2`), an object is written by its keys
 * (`filter[name]=a`), and an undefined or null value is left out.
 */
export function serializeQuery(query: Record<string, unknown>): string {
  return Object.entries(query)
    .flatMap(([name, value]): [string, unknown][] => {
      const key = encodeURIComponent(name);
      if (Array.isArray(value)) {
        return value.map((item) => [key, item]);
      }
      if (value && typeof value === 'object') {
        return Object.entries(value).map(([property, item]) => [
          `${key}[${encodeURIComponent(property)}]`,
          item
        ]);
      }
      return [[key, value]];
    })
    .filter(([, value]) => value != null)
    .map(([key, value]) => `${key}=${encodeValue(value)}`)
    .join('&');
}

/** Writes the parameters of a path, `/posts/{id}` → `/posts/1`, the values of an array separated by a comma. */
export function serializePath(
  path: string,
  params: Record<string, unknown>
): string {
  return path.replace(PATH_PARAMETER, (match, name: string) => {
    const value = params[name];
    return value == null ? match : [value].flat().map(encodeValue).join(',');
  });
}

/** Writes a body as JSON, or as a form when its content type says so. */
export function serializeBody(body: any, headers: Headers): BodyInit {
  if (body instanceof FormData) {
    return body;
  }
  return headers.get('Content-Type') === 'application/x-www-form-urlencoded'
    ? new URLSearchParams(body).toString()
    : JSON.stringify(body);
}

/** Merges headers, the later ones winning. A `null` removes a header, an undefined one is left out. */
function mergeHeaders(...sources: (RequestHeaders | undefined)[]): Headers {
  const headers = new Headers();
  for (const source of sources) {
    const entries =
      source instanceof Headers || Array.isArray(source)
        ? [...source]
        : Object.entries(source ?? {});
    for (const [name, value] of entries) {
      if (value === null) {
        headers.delete(name);
      } else if (Array.isArray(value)) {
        value.forEach((item) => headers.append(name, String(item)));
      } else if (value !== undefined) {
        headers.set(name, String(value));
      }
    }
  }
  return headers;
}

/** Whether a content type is read as text rather than JSON: `text/*` and XML, i.e. `text/html` or `image/svg+xml`. */
function isTextContent(contentType: string | null): boolean {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  return (
    type.startsWith('text/') ||
    type === 'application/xml' ||
    type.endsWith('+xml')
  );
}

/** Reads the data of a successful response, by its content type without a `parseAs`. */
async function readData(
  response: Response,
  parseAs?: ParseAs
): Promise<unknown> {
  if (parseAs === 'stream') {
    return response.body;
  }
  if (parseAs && parseAs !== 'json') {
    return response[parseAs]();
  }
  const text = await response.text();
  if (!parseAs && isTextContent(response.headers.get('Content-Type'))) {
    return text;
  }
  return text ? JSON.parse(text) : undefined;
}

/** Reads the error of a failed response, as JSON when it parses as such. */
async function readError(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The URL of a request, its parameters unable to reach another route. */
function createUrl(
  schemaPath: string,
  params: MiddlewareContext['params'],
  options: MiddlewareContext['options']
): string {
  const path = options.pathSerializer(schemaPath, params.path ?? {});
  // A URL ignores the tabs and the line breaks in it
  if (DOT_SEGMENT.test(path.split(/[?#]/)[0].replace(/[\t\n\r]/g, ''))) {
    throw new Error(
      `The path of a request cannot have a dot segment, got "${path}"`
    );
  }

  const query = options.querySerializer(params.query ?? {}).replace(/^\?/, '');
  return `${options.baseUrl}${path}${query && `?${query}`}`;
}

/** Sends a request through the middlewares, resolving to the response they leave. */
async function dispatch(
  context: MiddlewareContext,
  middlewares: Middleware[]
): Promise<Response> {
  const reversed = [...middlewares].reverse();

  for (const middleware of middlewares) {
    const result = await middleware.onRequest?.({ ...context });
    if (result instanceof Response) {
      return result;
    }
    context.request = result ?? context.request;
  }

  let response: Response | undefined;
  try {
    const { fetch } = context.options;
    response = await fetch(context.request);
  } catch (cause) {
    let error: unknown = cause;
    for (const middleware of reversed) {
      const result = await middleware.onError?.({ ...context, error });
      if (result instanceof Response) {
        response = result;
        break;
      }
      error = result ?? error;
    }
    if (!response) {
      throw error;
    }
  }

  for (const middleware of reversed) {
    response =
      (await middleware.onResponse?.({ ...context, response })) ?? response;
  }
  return response;
}

/**
 * Sends the requests of the routes of an API, typed by its generated `paths`, through middlewares. An error response is
 * resolved, not thrown: only a request without a response rejects.
 *
 * @typeParam Paths - The OpenAPI path map generated for the target API.
 */
export class HttpClient<Paths extends {} = { [key: string]: any }> {
  public readonly GET = this.method('get');
  public readonly PUT = this.method('put');
  public readonly POST = this.method('post');
  public readonly DELETE = this.method('delete');
  public readonly OPTIONS = this.method('options');
  public readonly HEAD = this.method('head');
  public readonly PATCH = this.method('patch');
  public readonly TRACE = this.method('trace');

  private readonly _middlewares: Middleware[] = [];
  private readonly _baseUrl: string;
  private readonly _fetch: (request: Request) => Promise<Response>;

  constructor({
    baseUrl = '',
    fetch = globalThis.fetch
  }: HttpClientOptions = {}) {
    this._baseUrl = baseUrl;
    this._fetch = fetch;
  }

  /**
   * Sends a request of a route.
   *
   * @param {HttpMethod} method - The HTTP method of the route.
   * @param {string} path - The path of the route as the OpenAPI document declares it.
   * @param {Object} init - The parameters, the body and the options of the request.
   * @return The `data` or the `error` of the response, and the response itself.
   */
  public request<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    path: Path,
    ...init: InitParam<Init>
  ): Promise<FetchResponse<Operation<Paths, Path, Method>, Init>> {
    return this.send(method, String(path), init[0]) as Promise<any>;
  }

  /** Registers middlewares, called for every request. */
  public use(...middlewares: Middleware[]): void {
    this._middlewares.push(...middlewares);
  }

  /** Removes registered middlewares. */
  public eject(...middlewares: Middleware[]): void {
    for (const middleware of middlewares) {
      const index = this._middlewares.indexOf(middleware);
      if (index !== -1) {
        this._middlewares.splice(index, 1);
      }
    }
  }

  private method<Method extends HttpMethod>(
    method: Method
  ): HttpClientMethod<Paths, Method> {
    return (path, ...init) => this.request(method, path, ...init);
  }

  private async send(
    method: HttpMethod,
    schemaPath: string,
    init: Partial<RequestOptions> = {}
  ): Promise<{ data?: unknown; error?: unknown; response: Response }> {
    const {
      baseUrl = this._baseUrl,
      fetch = this._fetch,
      headers,
      params = {},
      parseAs,
      querySerializer = serializeQuery,
      bodySerializer = serializeBody,
      pathSerializer = serializePath,
      body,
      middleware = [],
      ...requestInit
    } = init;
    const options = {
      baseUrl: baseUrl.replace(/\/$/, ''),
      fetch,
      parseAs,
      querySerializer,
      bodySerializer,
      pathSerializer
    };

    const content =
      body === undefined
        ? undefined
        : bodySerializer(body, mergeHeaders(headers, params.header));

    const request = new Request(createUrl(schemaPath, params, options), {
      ...requestInit,
      method: method.toUpperCase(),
      body: content,
      headers: mergeHeaders(
        // The content type of a form carries its boundary, set by the runtime
        content === undefined || content instanceof FormData
          ? undefined
          : { 'Content-Type': 'application/json' },
        headers,
        params.header
      )
    });
    // The options only the runtime or a custom fetch reads, i.e. `next` of Next.js
    for (const [name, value] of Object.entries(requestInit)) {
      if (!(name in request)) {
        Object.assign(request, { [name]: value });
      }
    }

    const response = await dispatch(
      {
        request,
        schemaPath,
        params,
        id: Math.random().toString(36).slice(2, 11),
        options: Object.freeze(options)
      },
      [...this._middlewares, ...middleware].filter(Boolean)
    );

    const empty =
      response.status === 204 ||
      method === 'head' ||
      response.headers.get('Content-Length') === '0';
    if (response.ok) {
      return {
        data: empty ? undefined : await readData(response, parseAs),
        response
      };
    }
    return { error: empty ? undefined : await readError(response), response };
  }
}
