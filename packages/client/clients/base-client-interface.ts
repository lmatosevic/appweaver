import {
  FetchResponse,
  HttpMethod,
  InitParam,
  Operation,
  RequestPaths,
  RouteOptions
} from '../types/http';

/**
 * Minimal structural subset of an RxJS `Observable`.
 *
 * Keeps the base client free of any `rxjs` dependency (runtime and types) while
 * remaining assignable from a real `Observable` — `AngularClient` narrows these
 * return types to concrete RxJS Observables in the `@appweaver/client/angular` entry.
 */
export interface ObservableLike<T> {
  subscribe(observer?: {
    next?: (value: T) => void;
    error?: (error: any) => void;
    complete?: () => void;
  }): { unsubscribe(): void };
}

export type ObservableOrPromise<T, B extends boolean> = B extends true
  ? ObservableLike<T>
  : Promise<T>;

export type PromiseToObservable<T> =
  T extends Promise<infer R> ? ObservableLike<R> : T;

export type ObservableMethods<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => PromiseToObservable<R>
    : K extends 'raw'
      ? ObservableMethods<T[K]>
      : T[K];
};

/**
 * Public interface for {@link BaseClient} exposing the three core request methods.
 *
 * @typeParam Paths - The OpenAPI path map generated for the target API.
 */
export interface BaseClientInterface<
  Paths extends {} = { [key: string]: any },
  UseObservable extends boolean = false
> {
  /**
   * Sends an HTTP request and returns the parsed response data.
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
  sendRequest<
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
  >;

  /**
   * Sends an HTTP request and returns the raw response.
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
  sendRequestRaw<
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
  >;

  /**
   * Sends an HTTP request and returns the parsed response data as a Promise.
   *
   * This protected helper always returns a `Promise` and is intended to be called
   * by {@link sendRequest} and overrides in subclasses such as `AngularClient`.
   *
   * @throws {ClientError} When the server returns an error response.
   */
  sendRequestPromise<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): Promise<
    NonNullable<FetchResponse<Operation<Paths, Path, Method>, Init>['data']>
  >;

  /**
   * Sends an HTTP request and returns the raw response as a Promise.
   *
   * This protected helper always returns a `Promise` and is intended to be called
   * by {@link sendRequestRaw} and overrides in subclasses such as `AngularClient`.
   */
  sendRequestRawPromise<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends RouteOptions<Paths, Path, Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): Promise<FetchResponse<Operation<Paths, Path, Method>, Init>>;
}
