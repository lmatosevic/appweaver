import { FetchResponse, MaybeOptionalInit } from 'openapi-fetch';
import { HttpMethod, MediaType } from 'openapi-typescript-helpers';
import { from, Observable } from 'rxjs';
import {
  BaseClient,
  ClientConfig,
  ClientResult,
  FetchHandler
} from './base-client';
import {
  ExtendedPaths,
  InitParam,
  RequestPaths
} from './base-client-interface';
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
  ResourceClient,
  ResourceOperationSelection,
  SelectedResourceClient,
  ResourceMethods,
  ResourceType,
  PaymentsClient,
  PaymentsInterface,
  PaymentsType,
  TwoFactorClient,
  TwoFactorInterface,
  TwoFactorType
} from './modules';

/** Maps a `Promise`-returning type to a concrete RxJS `Observable`. */
export type PromiseToObservable<T> =
  T extends Promise<infer R> ? Observable<R> : T;

/** Maps every `Promise`-returning method of `T` to return a concrete RxJS `Observable`. */
export type ObservableMethods<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => PromiseToObservable<R>
    : K extends 'raw'
      ? ObservableMethods<T[K]>
      : T[K];
};

export class AngularClient<
  Paths extends {} = { [key: string]: any }
> extends BaseClient<Paths, true> {
  constructor(fetch: FetchHandler, config: ClientConfig) {
    super({ ...config, fetch });
  }

  public override sendRequest<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends MaybeOptionalInit<ExtendedPaths<Paths>[Path], Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): Observable<
    NonNullable<
      FetchResponse<ExtendedPaths<Paths>[Path][Method], Init, MediaType>['data']
    >
  > {
    return from(
      super.sendRequestPromise<Method, Path, Init>(method, url, ...params)
    );
  }

  public override sendRequestRaw<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends MaybeOptionalInit<ExtendedPaths<Paths>[Path], Method>
  >(
    method: Method,
    url: Path,
    ...params: InitParam<Init>
  ): Observable<
    FetchResponse<ExtendedPaths<Paths>[Path][Method], Init, MediaType>
  > {
    return from(
      super.sendRequestRawPromise<Method, Path, Init>(method, url, ...params)
    );
  }

  protected override customRequest<
    Method extends HttpMethod,
    Path extends RequestPaths<Paths, Method>,
    Init extends MaybeOptionalInit<ExtendedPaths<Paths>[Path], Method>
  >(
    method: Method,
    url: Path
  ): (
    ...params: InitParam<Init>
  ) => Observable<
    NonNullable<
      FetchResponse<ExtendedPaths<Paths>[Path][Method], Init, MediaType>['data']
    >
  > {
    return (...params: InitParam<Init>) =>
      from(
        super.sendRequestPromise<Method, Path, Init>(method, url, ...params)
      );
  }

  protected resourceClient<
    Resource extends ResourceType,
    Selection extends ResourceOperationSelection = []
  >(
    resourcePath: string,
    methods?: ResourceMethods
  ): ObservableMethods<SelectedResourceClient<Resource, Selection>> {
    const instance = super.resourceClient<Resource, Selection>(
      resourcePath,
      methods
    );
    return this.wrapWithObservables(instance);
  }

  protected authClient<
    Auth extends AuthType,
    OmitFields extends readonly (keyof AuthInterface)[] = []
  >(
    authPath: string
  ): ObservableMethods<
    ClientResult<AuthClient<Auth>, AuthInterface, OmitFields>
  > {
    const instance = super.authClient<Auth, OmitFields>(authPath);
    return this.wrapWithObservables(instance);
  }

  protected accountClient<
    Account extends AccountType,
    OmitFields extends readonly (keyof AccountInterface)[] = []
  >(
    accountPath: string
  ): ObservableMethods<
    ClientResult<AccountClient<Account>, AccountInterface, OmitFields>
  > {
    const instance = super.accountClient<Account, OmitFields>(accountPath);
    return this.wrapWithObservables(instance);
  }

  protected twoFactorClient<
    TwoFactor extends TwoFactorType,
    OmitFields extends readonly (keyof TwoFactorInterface)[] = []
  >(
    twoFactorPath: string
  ): ObservableMethods<
    ClientResult<TwoFactorClient<TwoFactor>, TwoFactorInterface, OmitFields>
  > {
    const instance = super.twoFactorClient<TwoFactor, OmitFields>(
      twoFactorPath
    );
    return this.wrapWithObservables(instance);
  }

  protected paymentsClient<
    Payments extends PaymentsType,
    OmitFields extends readonly (keyof PaymentsInterface)[] = []
  >(
    apiPath: string
  ): ObservableMethods<
    ClientResult<PaymentsClient<Payments>, PaymentsInterface, OmitFields>
  > {
    const instance = super.paymentsClient<Payments, OmitFields>(apiPath);
    return this.wrapWithObservables(instance);
  }

  protected healthClient<
    Health extends HealthType,
    OmitFields extends readonly (keyof HealthInterface)[] = []
  >(
    healthPath: string
  ): ObservableMethods<
    ClientResult<HealthClient<Health>, HealthInterface, OmitFields>
  > {
    const instance = super.healthClient<Health, OmitFields>(healthPath);
    return this.wrapWithObservables(instance);
  }

  protected filesClient<
    OmitFields extends readonly (keyof FilesInterface)[] = []
  >(
    filesPath: string
  ): ObservableMethods<ClientResult<FilesClient, FilesInterface, OmitFields>> {
    const instance = super.filesClient<OmitFields>(filesPath);
    return this.wrapWithObservables(instance);
  }

  private wrapWithObservables<R>(instance: object): R {
    const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
      value !== null &&
      (typeof value === 'object' || typeof value === 'function') &&
      typeof (value as any).then === 'function';

    const wrap = (module: object): object =>
      new Proxy(module, {
        get(target, prop) {
          // A getter runs on the module itself, so the raw view of a resource is a view of it, not of its proxy
          const value = Reflect.get(target, prop, target);

          if (prop === 'raw' && typeof value === 'object' && value !== null) {
            return wrap(value);
          }

          if (typeof value !== 'function') {
            return value;
          }

          return (...args: unknown[]) => {
            const result = value.apply(target, args);
            return isPromiseLike(result) ? from(result) : result;
          };
        }
      });

    return wrap(instance) as unknown as R;
  }
}
