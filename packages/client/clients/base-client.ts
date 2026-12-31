import {
  BaseClientInterface,
  ObservableMethods,
  ObservableOrPromise
} from './base-client-interface';
import { HttpClient } from './http-client';
import {
  AccountClient,
  AccountInterface,
  AccountType,
  AuthClient,
  AuthInterface,
  AuthType,
  FilesClient,
  FilesInterface,
  HealthClient,
  HealthInterface,
  HealthType,
  PaymentsClient,
  PaymentsInterface,
  PaymentsType,
  RealtimeClient,
  RealtimeClientOptions,
  RealtimeTransport,
  RealtimeType,
  ResourceClient,
  ResourceOperationSelection,
  SelectedResourceClient,
  ResourceMethods,
  ResourceType,
  TwoFactorClient,
  TwoFactorInterface,
  TwoFactorType
} from './modules';
import { ClientError, ClientRouteErrorCode } from '../errors';
import {
  FetchResponse,
  HttpMethod,
  InitParam,
  Middleware,
  Operation,
  RequestPaths,
  RouteOptions
} from '../types/http';

type ClientModules = {
  resources: ResourceClient<any>[];
  auth?: AuthClient<AuthType>;
  account?: AccountClient<AccountType>;
  twoFactor?: TwoFactorClient<TwoFactorType>;
  payments?: PaymentsClient<PaymentsType>;
  health?: HealthClient<HealthType>;
  files?: FilesClient;
  realtime?: RealtimeClient<RealtimeType>;
};

/** A module client without the operations the schema has no routes for, raw or not. */
export type ClientResult<
  TClient,
  Interface,
  OmitFields extends readonly (keyof Interface)[]
> = [OmitFields[number]] extends [never]
  ? TClient
  : Omit<TClient, OmitFields[number] | 'raw'> &
      (TClient extends { raw: infer Raw }
        ? { readonly raw: Omit<Raw, OmitFields[number]> }
        : {});

export type ClientResultMethods<T, B extends boolean> = B extends true
  ? ObservableMethods<T>
  : T;

/**
 * Function type for dynamically resolving authentication values per request.
 *
 * This function receives the outgoing `Request` and can return authentication configuration
 * either synchronously or asynchronously. Used to provide dynamic auth values (e.g., fetching
 * tokens from storage) instead of static strings or objects.
 *
 * @typeParam T - The type of authentication value to return (string, JwtAuthConfig, ApiKeyAuthConfig, or
 * BasicAuthConfig).
 * @param {Request} req - The outgoing HTTP request object.
 * @return The authentication value, either directly or wrapped in a Promise.
 */
export type AuthFn<T> = (req: Request) => T | Promise<T>;

/** Configuration for JWT-based authentication. */
export type JwtAuthConfig = {
  /** The JWT access token to include in the `Authorization: Bearer` header. */
  accessToken: string;
  /** Optional refresh token for renewing expired access tokens when calling the refresh endpoint. */
  refreshToken?: string;
};

/** Configuration for API key authentication. */
export type ApiKeyAuthConfig = {
  /** The API key value to send in the request header. */
  key: string;
  /** The header name to use for the API key. Defaults to `X-Api-Key`. */
  header?: string;
};

/** Configuration for HTTP Basic authentication. */
export type BasicAuthConfig = {
  /** The username for Basic authentication. */
  username: string;
  /** The password for Basic authentication. */
  password: string;
};

/** Configuration for the authentication by the `HttpOnly` cookies of the API (`security.cookies`). */
export type CookieAuthConfig = {
  /** The CSRF token sent with the requests changing something. Default: the `csrfToken` of the last tokens the API
   * answered this client, then the `XSRF-TOKEN` cookie, which a browser on the site of the API can read. */
  csrfToken?: string | AuthFn<string | undefined>;
};

/**
 * Authentication configuration for the client. Exactly one auth strategy must be provided.
 *
 * - `cookies` — a browser keeps the tokens in the `HttpOnly` cookies of the API, never read by the application.
 * - `jwt` — attaches a `Bearer` token to the `Authorization` header.
 * - `apiKey` — attaches a key to a configurable header (default: `X-Api-Key`).
 * - `basic` — attaches Base64-encoded credentials to the `Authorization` header.
 *
 * Each value may be a static config object, a plain string shorthand, or an async function
 * that receives the outgoing `Request` and returns the auth value dynamically.
 */
export type AuthConfig =
  | {
      cookies: true | CookieAuthConfig;
    }
  | {
      jwt: string | AuthFn<string> | AuthFn<JwtAuthConfig> | JwtAuthConfig;
    }
  | {
      apiKey:
        | string
        | AuthFn<string>
        | AuthFn<ApiKeyAuthConfig>
        | ApiKeyAuthConfig;
    }
  | {
      basic:
        | string
        | AuthFn<string>
        | AuthFn<BasicAuthConfig>
        | BasicAuthConfig;
    };

/**
 * Type definition for a custom fetch handler implementation.
 *
 * This type represents a function that performs HTTP requests and returns a Promise resolving to a Response object.
 * It is intended to be used as a replacement or extension of the default `fetch` function provided by the browser or
 * other runtime environments.
 *
 * @param {RequestInfo} request - The resource that you wish to fetch, either as a string URL or a Request object.
 * @param {RequestInit} [init] - Optional options object containing custom settings for the fetch request, such as
 * method, headers, body, and more.
 * @return {Promise<Response>} A Promise that resolves to the Response to the request.
 */
export type FetchHandler = (
  request: RequestInfo,
  init?: RequestInit
) => Promise<Response>;

/** Configuration options for {@link FetchClient}. */
export type ClientConfig = {
  /** The base URL that will be prepended to every request path. */
  baseUrl: string;
  /** Request timeout in milliseconds. Requests that exceed this duration are aborted. */
  timeout?: number;
  /** Additional middlewares applied after the built-in timeout and auth middlewares. */
  middlewares?: Middleware[];
  /** Authentication strategy to attach to every outgoing request. */
  auth?: AuthConfig;
  /** Custom fetch handler implementation for making HTTP requests and transforming responses. */
  fetch?: FetchHandler;
  /** Returns the W3C trace context of the caller, sent as the `traceparent` header of every request without one and
   * with every realtime action over the WebSocket, so the server continues the trace of the client: the context of the
   * active span of a tracing SDK, or a value of `createTraceparent`. */
  traceparent?: () => string | undefined;
  /** Options of the realtime connection of `client.realtime`. */
  realtime?: RealtimeClientOptions;
};

/** The CSRF token of the `XSRF-TOKEN` cookie, which only a browser on the site of the API reads. */
function csrfCookie(): string | undefined {
  const cookies =
    (globalThis as { document?: { cookie?: string } }).document?.cookie ?? '';
  return /(?:^|;\s*)XSRF-TOKEN=([^;]+)/.exec(cookies)?.[1];
}

/**
 * Creates the W3C `traceparent` of a new trace, for the `traceparent` option of a client without a tracing SDK: every
 * request and realtime action sent with it is one trace on the server, found by its trace ID.
 *
 * @example
 * const traceparent = createTraceparent();
 * const client = createClient({ baseUrl, traceparent: () => traceparent });
 * const traceId = traceparent.split('-')[1];
 *
 * @return {string} The `traceparent`, `00-<trace id>-<span id>-01`.
 */
export function createTraceparent(): string {
  const hex = (bytes: number) =>
    Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
  return `00-${hex(16)}-${hex(8)}-01`;
}

/**
 * Type-safe HTTP client of an Appweaver API.
 *
 * `BaseClient` wires up a base URL, optional request timeout, optional authentication
 * middleware, and any additional custom middlewares into a single reusable client instance.
 * Subclasses expose domain-specific helpers by composing the protected factory methods
 * (`resourceClient`, `authClient`, `accountClient`, `twoFactorClient`, `paymentsClient`, `healthClient`,
 * `fileClient`).
 *
 * @typeParam Paths - The OpenAPI path map generated for the target API.
 * @typeParam UseObservable - Boolean flag indicating whether to return Observables (true) or Promises (false).
 * Defaults to false for Promise-based clients like `FetchClient`. Set to true in `AngularClient` to enable RxJS
 * Observable support.
 */
export abstract class BaseClient<
  Paths extends {} = { [key: string]: any },
  UseObservable extends boolean = false
> implements BaseClientInterface<Paths, UseObservable> {
  private readonly _client: HttpClient<Paths>;
  private readonly _modules: ClientModules = {
    resources: []
  };
  /** The CSRF token of the last tokens answered as cookies. */
  private _csrfToken?: string;

  protected constructor(private readonly _config: ClientConfig) {
    const { baseUrl, timeout, middlewares, auth, fetch, traceparent } = _config;

    this._client = new HttpClient<Paths>({ baseUrl, fetch });

    if (timeout) {
      this._client.use({
        onRequest: async ({ request }) => {
          const timeoutSignal = AbortSignal.timeout(timeout);

          return new Request(request, {
            signal: request.signal
              ? AbortSignal.any([request.signal, timeoutSignal])
              : timeoutSignal
          });
        }
      });
    }

    if (auth && 'cookies' in auth) {
      const { csrfToken } = auth.cookies === true ? {} : auth.cookies;
      this._client.use({
        // The cookies are sent to an API on another origin too, and the tokens it answers are set as cookies
        onRequest: async ({ request }) => {
          const headers = new Headers(request.headers);
          headers.set('X-Auth-Cookies', 'true');
          if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
            const csrf =
              (typeof csrfToken === 'function'
                ? await csrfToken(request)
                : csrfToken) ??
              this._csrfToken ??
              csrfCookie();
            if (csrf) {
              headers.set('X-CSRF-Token', csrf);
            }
          }
          return new Request(request, { headers, credentials: 'include' });
        },
        // A script of another origin cannot read the cookie of the CSRF token, so the one answered is kept
        onResponse: async ({ request, response }) => {
          if (
            request.method === 'POST' &&
            response.ok &&
            response.headers.get('content-type')?.includes('json')
          ) {
            const body = await response
              .clone()
              .json()
              .catch(() => undefined);
            if (typeof body?.csrfToken === 'string') {
              this._csrfToken = body.csrfToken;
            }
          }
          return undefined;
        }
      });
    } else if (auth) {
      this._client.use({
        onRequest: async ({ request, schemaPath }) => {
          const headers = new Headers(request.headers);

          if ('jwt' in auth) {
            const jwt =
              typeof auth.jwt === 'function'
                ? await auth.jwt(request)
                : auth.jwt;
            let token: string | undefined;
            if (typeof jwt === 'object') {
              token = jwt.accessToken;
              const refreshPath =
                `/${this._modules.auth?.basePath}/refresh`.replace(/\/+/g, '/');
              if (schemaPath === refreshPath && jwt.refreshToken) {
                token = jwt.refreshToken;
              }
            } else {
              token = jwt;
            }
            headers.set('Authorization', `Bearer ${token}`);
          } else if ('basic' in auth) {
            const basic =
              typeof auth.basic === 'function'
                ? await auth.basic(request)
                : auth.basic;
            const secret =
              typeof basic === 'string'
                ? basic
                : btoa(`${basic.username}:${basic.password}`);
            headers.set('Authorization', `Basic ${secret}`);
          }

          if ('apiKey' in auth) {
            const apiKey =
              typeof auth.apiKey === 'function'
                ? await auth.apiKey(request)
                : auth.apiKey;
            const key = typeof apiKey === 'string' ? apiKey : apiKey.key;
            const header =
              typeof apiKey !== 'string' ? apiKey?.header : undefined;
            headers.set(header ?? 'X-Api-Key', key);
          }

          return new Request(request, {
            headers
          });
        }
      });
    }

    if (traceparent) {
      this._client.use({
        onRequest: async ({ request }) => {
          const value = traceparent();
          if (!value || request.headers.has('traceparent')) {
            return undefined;
          }
          const headers = new Headers(request.headers);
          headers.set('traceparent', value);
          return new Request(request, { headers });
        }
      });
    }

    if (middlewares) {
      for (const middleware of middlewares) {
        this._client.use(middleware);
      }
    }
  }

  /**
   * Returns the underlying HTTP client.
   *
   * Use this when direct access to the raw client is required to call methods
   * not exposed by `FetchClient` directly.
   */
  public getClient(): HttpClient<Paths> {
    return this._client;
  }

  /**
   * Retrieves the client configuration.
   *
   * @return {ClientConfig} The current client configuration instance.
   */
  public getConfig(): ClientConfig {
    return this._config;
  }

  /**
   * Sends an HTTP request and returns the parsed response data.
   *
   * Returns a `Promise` by default. In `AngularClient` (where `UseObservable = true`)
   * this method is overridden to return an `Observable` instead.
   *
   * Throws a {@link ClientError} if the server returns an error response, including the
   * error message and status code from the response body when available.
   *
   * @typeParam Method - The HTTP method (e.g. `"get"`, `"post"`).
   * @typeParam Path - A path in `Paths` that declares the responses of `Method`.
   * @typeParam Init - The request init inferred from the OpenAPI schema for this operation.
   * @param {HttpMethod} method - The HTTP method to use.
   * @param {string} url - The API path to request.
   * @param {Object} params - Optional request parameters (body, query, headers, etc.) as defined by the schema.
   * @return The non-nullable `data` field from the response.
   * @throws {ClientError} When the server returns an error response.
   */
  public sendRequest<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): ObservableOrPromise<
    NonNullable<FetchResponse<Operation<Paths, Path, Method>, Init>['data']>,
    UseObservable
  > {
    return this.sendRequestPromise(method, url, ...(params as any)) as any;
  }

  /**
   * Sends an HTTP request and returns the raw response.
   *
   * Returns a `Promise` by default. In `AngularClient` (where `UseObservable = true`)
   * this method is overridden to return an `Observable` instead.
   *
   * Unlike {@link sendRequest}, this method does **not** throw on error responses — callers
   * receive the full `{ data, error, response }` object and are responsible for handling
   * error cases themselves.
   *
   * @typeParam Method - The HTTP method (e.g. `"get"`, `"post"`).
   * @typeParam Path - A path in `Paths` that declares the responses of `Method`.
   * @typeParam Init - The request init inferred from the OpenAPI schema for this operation.
   * @param {HttpMethod} method - The HTTP method to use.
   * @param {string} url - The API path to request.
   * @param {Object} params - Optional request parameters (body, query, headers, etc.) as defined by the schema.
   * @return The raw `FetchResponse` containing `data`, `error`, and the native `Response`.
   */
  public sendRequestRaw<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): ObservableOrPromise<
    FetchResponse<Operation<Paths, Path, Method>, Init>,
    UseObservable
  > {
    return this.sendRequestRawPromise(method, url, ...(params as any)) as any;
  }

  /**
   * Checks whether an error is the error response of a route, typing its `code`
   * as one of the codes the route documents. The error has to come from a
   * request of the route, i.e. of a module client method or `sendRequest`.
   *
   * @example
   * try {
   *   await client.post.find(1);
   * } catch (e) {
   *   if (client.isRouteError(e, 'get', '/api/posts/{id}') && e.is('RESOURCE_NOT_FOUND')) {
   *     // e.code is typed by the documented errors of the route
   *   }
   * }
   *
   * @param {unknown} error The caught error.
   * @param {Method} method The HTTP method of the route.
   * @param {Path} path The path of the route as the OpenAPI document declares it.
   */
  public isRouteError<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>
  >(
    error: unknown,
    method: Method,
    path: Path
  ): error is ClientError<ClientRouteErrorCode<Paths, Method, Path>> {
    return (
      error instanceof ClientError &&
      error.route?.method === method.toLowerCase() &&
      error.route.path === path
    );
  }

  /**
   * Sends an HTTP request and returns the parsed response data as a Promise.
   *
   * This protected helper always returns a `Promise` and is intended to be called
   * by {@link sendRequest} and overrides in subclasses such as `AngularClient`.
   *
   * @throws {ClientError} When the server returns an error response.
   */
  public async sendRequestPromise<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): Promise<
    NonNullable<FetchResponse<Operation<Paths, Path, Method>, Init>['data']>
  > {
    const { data, error, response } = await this._client.request<
      Method,
      Path,
      Init
    >(method, url, ...params);

    if (!response.ok) {
      throw ClientError.fromResponse(error, response, {
        method,
        path: String(url)
      });
    }

    return data!;
  }

  /**
   * Sends an HTTP request and returns the raw response as a Promise.
   *
   * This protected helper always returns a `Promise` and is intended to be called
   * by {@link sendRequestRaw} and overrides in subclasses such as `AngularClient`.
   */
  public sendRequestRawPromise<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): Promise<FetchResponse<Operation<Paths, Path, Method>, Init>> {
    return this._client.request(method, url, ...params);
  }

  /**
   * Handles a custom HTTP request based on the provided method, URL, and initialization parameters.
   *
   * @param {Method} method - The HTTP method to be used (e.g., GET, POST).
   * @param {Path} url - The endpoint URL corresponding to the specified method.
   * @return A function that accepts initialization parameters and returns an observable or promise of the fetched data.
   */
  protected customRequest<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path
  ): (
    ...params: InitParam<Init>
  ) => ObservableOrPromise<
    NonNullable<FetchResponse<Operation<Paths, Path, Method>, Init>['data']>,
    UseObservable
  > {
    return (...params: InitParam<Init>) => {
      return this.sendRequest<Method, Path, Init>(method, url, ...params);
    };
  }

  /**
   * Creates and returns a new instance of a ResourceClient for managing a specific resource type.
   *
   * @param {string} resourcePath - The API path or endpoint for the resource.
   * @param {ResourceMethods} [methods] - The query and aggregate HTTP methods (default: POST).
   * @template Resource - The type of the resource being managed.
   * @template Selection - The operations to omit, or the ones to keep (`{ only: [...] }`).
   * @return {ResourceClient} A ResourceClient instance for interacting with the specified resource.
   */
  protected resourceClient<
    Resource extends ResourceType,
    Selection extends ResourceOperationSelection = []
  >(
    resourcePath: string,
    methods?: ResourceMethods
  ): ClientResultMethods<
    SelectedResourceClient<Resource, Selection>,
    UseObservable
  > {
    const resource = new ResourceClient<Resource>(
      this as any,
      resourcePath,
      methods
    );
    this._modules.resources.push(resource);
    return resource as any;
  }

  /**
   * Creates and returns an AuthClient instance for managing authentication operations.
   *
   * @param {string} authPath - The authentication path used to configure the AuthClient instance.
   * @return {AuthClient} An instance of AuthClient initialized with the provided authentication path.
   */
  protected authClient<
    Auth extends AuthType,
    OmitFields extends readonly (keyof AuthInterface)[] = []
  >(
    authPath: string
  ): ClientResultMethods<
    ClientResult<AuthClient<Auth>, AuthInterface, OmitFields>,
    UseObservable
  > {
    const auth = new AuthClient<Auth>(this as any, authPath);
    this._modules.auth = auth;
    return auth as any;
  }

  /**
   * Creates and returns an AccountClient instance for managing account-related operations.
   *
   * @param {string} accountPath - The path to the account resource.
   * @return {AccountClient} An instance of AccountClient configured with the provided account path.
   */
  protected accountClient<
    Account extends AccountType,
    OmitFields extends readonly (keyof AccountInterface)[] = []
  >(
    accountPath: string
  ): ClientResultMethods<
    ClientResult<AccountClient<Account>, AccountInterface, OmitFields>,
    UseObservable
  > {
    const account = new AccountClient<Account>(this as any, accountPath);
    this._modules.account = account;
    return account as any;
  }

  /**
   * Creates and returns a TwoFactorClient instance for the two-factor authentication operations.
   *
   * @param {string} twoFactorPath - The path of the 2FA routes.
   * @return {TwoFactorClient} An instance of TwoFactorClient configured with the provided 2FA path.
   */
  protected twoFactorClient<
    TwoFactor extends TwoFactorType,
    OmitFields extends readonly (keyof TwoFactorInterface)[] = []
  >(
    twoFactorPath: string
  ): ClientResultMethods<
    ClientResult<TwoFactorClient<TwoFactor>, TwoFactorInterface, OmitFields>,
    UseObservable
  > {
    const twoFactor = new TwoFactorClient<TwoFactor>(
      this as any,
      twoFactorPath
    );
    this._modules.twoFactor = twoFactor;
    return twoFactor as any;
  }

  /**
   * Creates and returns a PaymentsClient instance for the operations of the payments.
   *
   * @param {string} apiPath - The path of the API routes, which the payments routes are under.
   * @return {PaymentsClient} An instance of PaymentsClient configured with the provided API path.
   */
  protected paymentsClient<
    Payments extends PaymentsType,
    OmitFields extends readonly (keyof PaymentsInterface)[] = []
  >(
    apiPath: string
  ): ClientResultMethods<
    ClientResult<PaymentsClient<Payments>, PaymentsInterface, OmitFields>,
    UseObservable
  > {
    const payments = new PaymentsClient<Payments>(this as any, apiPath);
    this._modules.payments = payments;
    return payments as any;
  }

  /**
   * Creates and returns a HealthClient instance for interacting with health-related data.
   *
   * @param {string} healthPath - The path to the health resource endpoint.
   * @return {HealthClient} An instance of HealthClient configured with the provided health path.
   */
  protected healthClient<
    Health extends HealthType,
    OmitFields extends readonly (keyof HealthInterface)[] = []
  >(
    healthPath: string
  ): ClientResultMethods<
    ClientResult<HealthClient<Health>, HealthInterface, OmitFields>,
    UseObservable
  > {
    const health = new HealthClient<Health>(this as any, healthPath);
    this._modules.health = health;
    return health as any;
  }

  /**
   * Creates and returns the RealtimeClient of the realtime connection, its channels, resource events and actions.
   * It is the same for the Angular client, since its subscriptions are callbacks, and `observe` returns an
   * observable for the `from` of RxJS.
   *
   * @param {string} realtimePath - The path of the realtime routes, i.e. `/api/realtime`.
   * @param {RealtimeTransport[]} [transports] - The transports the server enables, which the `auto` transport
   * chooses from.
   * @return {RealtimeClient} An instance of RealtimeClient with the options of the client config.
   */
  protected realtimeClient<Realtime extends RealtimeType>(
    realtimePath: string,
    transports?: RealtimeTransport[]
  ): RealtimeClient<Realtime> {
    const realtime = new RealtimeClient<Realtime>(
      this as any,
      realtimePath,
      this._config.realtime,
      transports
    );
    this._modules.realtime = realtime;
    return realtime;
  }

  /**
   * Creates and returns an instance of `FilesClient` for the specified file path.
   *
   * @param {string} filesPath - The file path used to initialize the `FilesClient`.
   * @return {FilesClient} An instance of FilesClient configured with the provided files' path.
   */
  protected filesClient<
    OmitFields extends readonly (keyof FilesInterface)[] = []
  >(
    filesPath: string
  ): ClientResultMethods<
    ClientResult<FilesClient, FilesInterface, OmitFields>,
    UseObservable
  > {
    const files = new FilesClient(this as any, filesPath);
    this._modules.files = files;
    return files as any;
  }
}
