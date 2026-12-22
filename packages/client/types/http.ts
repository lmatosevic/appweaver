import { HTTP_METHODS } from '../constants';

/** The HTTP methods of a route, as the OpenAPI document names them. */
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** The ways the body of a successful response is read, `stream` leaving it unread. */
export type ParseAs = 'json' | 'text' | 'blob' | 'arrayBuffer' | 'stream';

/** The headers of a request. A `null` removes a header, an array sends every value of it. */
export type RequestHeaders =
  | HeadersInit
  | Record<
      string,
      | string
      | number
      | boolean
      | (string | number | boolean)[]
      | null
      | undefined
    >;

/** Writes the query parameters of a request, without the leading `?`. */
export type QuerySerializer = (query: Record<string, unknown>) => string;

/** Writes the path of a request, from the one the OpenAPI document declares and its parameters. */
export type PathSerializer = (
  path: string,
  params: Record<string, unknown>
) => string;

/** Writes the body of a request, given its headers. */
export type BodySerializer = (body: any, headers: Headers) => BodyInit;

/** The request a {@link Middleware} is called for. */
export type MiddlewareContext = {
  /** The request, as the previous middlewares left it. */
  request: Request;
  /** The path of the route as the OpenAPI document declares it, i.e. `/api/posts/{id}`. */
  readonly schemaPath: string;
  /** The parameters of the request, by their kind. */
  readonly params: {
    query?: Record<string, unknown>;
    header?: Record<string, unknown>;
    path?: Record<string, unknown>;
    cookie?: Record<string, unknown>;
  };
  /** An ID shared by the calls of every middleware for the request. */
  readonly id: string;
  /** The options the request is sent with. */
  readonly options: {
    readonly baseUrl: string;
    readonly fetch: (request: Request) => Promise<Response>;
    readonly querySerializer: QuerySerializer;
    readonly bodySerializer: BodySerializer;
    readonly pathSerializer: PathSerializer;
    readonly parseAs?: ParseAs;
  };
};

type MiddlewareResult<T> = T | void | Promise<T | void>;

/**
 * Hooks into every request of a client. `onRequest` is called in the order the middlewares are registered, `onResponse`
 * and `onError` in the reverse one.
 */
export type Middleware = {
  /** Returns another request to send, or a response to answer with, without sending the request. */
  onRequest?(
    context: MiddlewareContext
  ): MiddlewareResult<Request | Response | undefined>;
  /** Returns another response to answer with. */
  onResponse?(
    context: MiddlewareContext & { response: Response }
  ): MiddlewareResult<Response | undefined>;
  /** Called when the request got no response. Returns a response to answer with, or another error to throw. */
  onError?(
    context: MiddlewareContext & { error: unknown }
  ): MiddlewareResult<Response | Error | undefined>;
};

/** The keys of the required properties of a type. */
export type RequiredKeysOf<T> = {
  [K in keyof T]-?: {} extends Pick<T, K> ? never : K;
}[keyof T];

/** The operation of a method of a path, as the generated `paths` declare it. */
export type Operation<
  Paths,
  Path extends keyof Paths,
  Method extends HttpMethod
> = Method extends keyof Paths[Path] ? Paths[Path][Method] : never;

/**
 * The paths of the routes a request is typed for, by method: the ones `Paths` declares the responses of, every route
 * of the generated `paths`, the module and the resource routes included.
 */
export type RequestPaths<Paths extends {}, Method extends HttpMethod> = {
  [Path in keyof Paths]: Paths[Path] extends {
    [K in Method]: { responses: any };
  }
    ? Path
    : never;
}[keyof Paths];

/** The type of the body a request or a response declares, of any of its media types. */
type BodyOf<T> = T extends { content: any }
  ? T['content'][keyof T['content']]
  : undefined;

/** The type of the bodies of the responses of an operation whose status matches, any for an untyped operation. */
type ResponseBody<T, Status extends string> = 0 extends 1 & T
  ? any
  : T extends { responses: infer Responses }
    ? {
        [K in keyof Responses]: `${K & (string | number)}` extends Status
          ? BodyOf<Responses[K]>
          : never;
      }[keyof Responses]
    : unknown;

type ParamsOption<T> = T extends { parameters: any }
  ? RequiredKeysOf<T['parameters']> extends never
    ? { params?: T['parameters'] }
    : { params: T['parameters'] }
  : { params?: { query?: Record<string, unknown> } };

type BodyOption<T> = 'requestBody' extends keyof T
  ? 'requestBody' extends RequiredKeysOf<T>
    ? { body: BodyOf<T['requestBody']> }
    : { body?: BodyOf<NonNullable<T['requestBody']>> }
  : { body?: never };

/** The options of a request: the parameters and the body of its operation, how it is sent, and the ones of `fetch`. */
export type RequestOptions<T = any> = ParamsOption<T> &
  BodyOption<T> &
  Omit<RequestInit, 'body' | 'headers' | 'method'> & {
    headers?: RequestHeaders;
    /** How the body of a successful response is read, by default by its content type. */
    parseAs?: ParseAs;
    /** The middlewares of this request, called after the ones of the client. */
    middleware?: Middleware[];
    baseUrl?: string;
    fetch?: (request: Request) => Promise<Response>;
    querySerializer?: QuerySerializer;
    bodySerializer?: BodySerializer;
    pathSerializer?: PathSerializer;
  };

/** The options of a request of a route, undefined when it has no required ones. */
export type RouteOptions<
  Paths,
  Path extends keyof Paths,
  Method extends HttpMethod
> =
  RequiredKeysOf<RequestOptions<Operation<Paths, Path, Method>>> extends never
    ? RequestOptions<Operation<Paths, Path, Method>> | undefined
    : RequestOptions<Operation<Paths, Path, Method>>;

/** The options as the last parameter of a method, optional when none of them is required. */
export type InitParam<Init> =
  RequiredKeysOf<Init> extends never
    ? [(Init & { [key: string]: unknown })?]
    : [Init & { [key: string]: unknown }];

/** The type of a body by the way it is read. */
type ParsedBody<T, Init> = Init extends { parseAs: infer As extends ParseAs }
  ? {
      json: T;
      text: string;
      blob: Blob;
      arrayBuffer: ArrayBuffer;
      stream: Response['body'];
    }[As]
  : T;

/** The outcome of a request of an operation: the data of a successful response, or the error of a failed one. */
export type FetchResponse<T, Init = undefined> =
  | {
      data: ParsedBody<ResponseBody<T, `2${string}`>, Init>;
      response: Response;
      error?: never;
    }
  | {
      error: ResponseBody<T, `${4 | 5}${string}` | 'default'>;
      response: Response;
      data?: never;
    };
