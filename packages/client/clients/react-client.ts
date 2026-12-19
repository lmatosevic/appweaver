import * as React from 'react';
import {
  DataTag,
  DefaultError,
  InfiniteData,
  MutationKey,
  QueryKey,
  UnusedSkipTokenInfiniteOptions,
  UnusedSkipTokenOptions,
  UseMutationOptions,
  infiniteQueryOptions,
  mutationOptions,
  queryOptions
} from '@tanstack/react-query';
import { BaseClient, ClientConfig } from './base-client';
import type { BaseModule } from './modules';
import { QUERY_OPERATIONS } from '../constants';

type Operation = (...args: any[]) => Promise<any>;

type OperationData<Fn extends Operation> = Awaited<ReturnType<Fn>>;

/** The cursor of a page of an infinite query, `null` for its first page. */
export type QueryCursor = string | null;

/** The options of the query of an operation, as `queryOptions` of TanStack Query returns them. */
export type OperationQueryOptions<Data> = UnusedSkipTokenOptions<
  Data,
  DefaultError,
  Data,
  QueryKey
> & { queryKey: DataTag<QueryKey, Data, DefaultError> };

/** The options of the infinite query of an operation, as `infiniteQueryOptions` of TanStack Query returns them. */
export type OperationInfiniteQueryOptions<Page> =
  UnusedSkipTokenInfiniteOptions<
    Page,
    DefaultError,
    InfiniteData<Page, QueryCursor>,
    QueryKey,
    QueryCursor
  > & { queryKey: DataTag<QueryKey, InfiniteData<Page>, DefaultError> };

/** The variables of the mutation of an operation: its arguments, none needed for an operation callable without any. */
export type MutationVariables<Fn extends Operation> =
  [] extends Parameters<Fn> ? Parameters<Fn> | void : Parameters<Fn>;

/** The options of the mutation of an operation: the ones of `useMutation` but its function and key, and `invalidate`. */
export type MutationOperationOptions<
  Data,
  Variables,
  OnMutateResult = unknown
> = Omit<
  UseMutationOptions<Data, DefaultError, Variables, OnMutateResult>,
  'mutationFn' | 'mutationKey'
> & {
  /**
   * The queries invalidated once the mutation succeeds, after its `onSuccess`: those of its module client (`true`,
   * the default), none (`false`), or the ones of the given keys. By default, an operation changing who is signed in
   * (`login`, `exchangeToken`, the `verify` of the two-factor authentication) invalidates every query of the client,
   * `logout` resets them, dropping the data of the user signed out, and a custom route and a download invalidate none.
   */
  invalidate?: boolean | readonly QueryKey[];
};

/** The options of the mutation of an operation, as `mutationOptions` of TanStack Query returns them. */
export type OperationMutationOptions<
  Data,
  Variables,
  OnMutateResult = unknown
> = UseMutationOptions<Data, DefaultError, Variables, OnMutateResult> & {
  mutationKey: MutationKey;
};

/** An operation reading data: the factories of the options and the keys of its queries. */
export type QueryOperation<Fn extends Operation> = {
  /**
   * The options of the query of the operation called with the arguments, for `useQuery`, `useSuspenseQuery`,
   * `useQueries` and the methods of a `QueryClient` (`prefetchQuery`, `fetchQuery`, `ensureQueryData`). Its request
   * is aborted with the query.
   */
  queryOptions(
    ...args: Parameters<Fn>
  ): OperationQueryOptions<OperationData<Fn>>;
  /** The key of the query of the operation called with the arguments, typing the data read and set in the cache. */
  queryKey(
    ...args: Parameters<Fn>
  ): DataTag<QueryKey, OperationData<Fn>, DefaultError>;
  /** The key of every query of the operation, whatever its arguments, for invalidating or filtering them. */
  pathKey(): QueryKey;
};

/** An operation reading a page of records by cursor: the factories of its infinite queries. */
export type InfiniteQueryOperation<Fn extends Operation> = {
  /**
   * The options of the infinite query of the operation, for `useInfiniteQuery`, `useSuspenseInfiniteQuery` and
   * `prefetchInfiniteQuery`. Every page after the first one is requested with the `nextCursor` (or the `prevCursor`)
   * of the page before it as its `cursor`.
   */
  infiniteQueryOptions(
    ...args: Parameters<Fn>
  ): OperationInfiniteQueryOptions<OperationData<Fn>>;
  /** The key of the infinite query of the operation called with the arguments. */
  infiniteQueryKey(
    ...args: Parameters<Fn>
  ): DataTag<QueryKey, InfiniteData<OperationData<Fn>>, DefaultError>;
};

/** An operation writing data: the factories of the options and the key of its mutations. */
export type MutationOperation<Fn extends Operation> = {
  /**
   * The options of the mutation of the operation, for `useMutation`. The variables of the mutation are the arguments
   * of the operation, as an array (`mutate([id, data])`). Pass the callbacks here rather than spreading them over the
   * result, so the queries are invalidated after `onSuccess` instead of `onSuccess` replacing the invalidation.
   */
  mutationOptions<OnMutateResult = unknown>(
    options?: MutationOperationOptions<
      OperationData<Fn>,
      MutationVariables<Fn>,
      OnMutateResult
    >
  ): OperationMutationOptions<
    OperationData<Fn>,
    MutationVariables<Fn>,
    OnMutateResult
  >;
  /** The key of the mutations of the operation, for `useMutationState` and `useIsMutating`. */
  mutationKey(): MutationKey;
};

/** The names of the operations of the module clients reading data. */
type QueryOperationName = (typeof QUERY_OPERATIONS)[number];

/** The files of the records of a resource client by field, read from its upload or its delete of files. */
type ModuleFiles<Module> = Module extends {
  uploadFiles: (...args: any[]) => Promise<infer Files>;
}
  ? Files
  : Module extends { deleteFiles: (...args: any[]) => Promise<infer Files> }
    ? Files
    : unknown;

/** The file record of a resource client, the type of the items of its file fields. */
type ModuleFile<Module> =
  NonNullable<ModuleFiles<Module>[keyof ModuleFiles<Module>]> extends infer F
    ? F extends (infer E)[]
      ? E
      : F
    : never;

/**
 * An operation of a module client as it is called without type arguments. The file versions of a resource are typed
 * by a type argument defaulting to its file record, which the type of the method alone resolves to `unknown`.
 */
type ModuleOperation<Module, K extends keyof Module> = K extends
  | 'fileVersions'
  | 'deleteFileVersions'
  ? Module[K] extends (...args: infer Args) => Promise<unknown[]>
    ? (...args: Args) => Promise<ModuleFile<Module>[]>
    : Module[K]
  : Module[K];

/** The operations of a module client as queries and mutations, and the key of all of its queries. */
export type ModuleApi<Module> = {
  readonly [K in keyof Module as Module[K] extends Operation
    ? K
    : never]: ModuleOperation<Module, K> extends infer Fn extends Operation
    ? K extends QueryOperationName
      ? QueryOperation<Fn> &
          (K extends 'query' ? InfiniteQueryOperation<Fn> : {})
      : MutationOperation<Fn>
    : never;
} & {
  /** The key of every query of the module client, the ones its mutations invalidate. */
  pathKey(): QueryKey;
};

/** The keys of the module clients and the custom routes of a client. */
type ApiKey<Client, K extends keyof Client> = K extends keyof BaseClient<any>
  ? never
  : Client[K] extends Operation
    ? K
    : Client[K] extends { readonly raw: object }
      ? K
      : never;

/**
 * The module clients and the custom routes of a client, each operation as the factories of the options of its queries
 * or its mutations. `Queries` names the custom routes read with a query; every other one is a mutation.
 */
export type QueryApi<Client, Queries extends PropertyKey = never> = {
  readonly [K in keyof Client as ApiKey<Client, K>]: Client[K] extends Operation
    ? K extends Queries
      ? QueryOperation<Client[K]>
      : MutationOperation<Client[K]>
    : ModuleApi<Client[K]>;
};

/** The options of the queries and the mutations of a client. */
export type QueryApiOptions<Queries extends PropertyKey = never> = {
  /** The custom routes read with a query, i.e. the `GET` ones; every other custom route is a mutation. */
  queries?: readonly Queries[];
  /** The first element of every key, keeping apart the queries of two clients sharing a `QueryClient`. */
  keyPrefix?: string;
};

/** The properties of the provider of a client: the client, or the configuration of the one it creates. */
export type ClientProviderProps<Client> = (
  | { client: Client; config?: undefined }
  | { config: ClientConfig; client?: undefined }
) & { children?: React.ReactNode };

/** The React bindings of a client. */
export type ReactClient<Client, Queries extends PropertyKey = never> = {
  /**
   * Provides a client to the components below it: the given `client`, or one created from the `config` on the first
   * render, which later changes of the `config` do not recreate.
   */
  ClientProvider: (props: ClientProviderProps<Client>) => React.ReactElement;
  /** The client of the closest `ClientProvider`, for calling it directly. */
  useClient: () => Client;
  /** The queries and the mutations of the client of the closest `ClientProvider`. */
  useApi: () => QueryApi<Client, Queries>;
  /** The queries and the mutations of a client, outside the components: in a route loader, or prefetching. */
  createApi: (client: Client) => QueryApi<Client, Queries>;
};

type QueryCall = (args: unknown[], signal: AbortSignal) => Promise<any>;

type MutationCall = (args: unknown[]) => Promise<any>;

const QUERY_OPERATION_NAMES: ReadonlySet<string> = new Set(QUERY_OPERATIONS);

/** Fails with what to do in a server component, whose React has neither state nor context. */
function assertClientComponent(name: string): void {
  if (typeof React.useState !== 'function') {
    throw new Error(
      `${name} is used in a React Server Component: use it in a module marked 'use client'.`
    );
  }
}

/** The operations downloading a file: mutations, a stream being read once, which change no data to invalidate. */
const DOWNLOAD_OPERATION_NAMES: ReadonlySet<string> = new Set([
  'export',
  'public',
  'protected'
]);

/** The operations changing who is signed in, which every query may answer differently after. */
const SESSION_OPERATION_NAMES: ReadonlySet<string> = new Set([
  'login',
  'logout',
  'exchangeToken',
  'verify'
]);

/** The key of a call: its path and its arguments, without the trailing ones left out. */
function callKey(path: QueryKey, args: unknown[]): QueryKey {
  let length = args.length;
  while (length > 0 && args[length - 1] === undefined) {
    length--;
  }
  return [...path, ...args.slice(0, length)];
}

function createQueryOperation(
  path: QueryKey,
  call: QueryCall,
  infinite: boolean
): QueryOperation<Operation> & Partial<InfiniteQueryOperation<Operation>> {
  const operation: QueryOperation<Operation> = {
    queryOptions: (...args) =>
      queryOptions<any, DefaultError, any, QueryKey>({
        queryKey: callKey(path, args),
        queryFn: ({ signal }) => call(args, signal)
      }),
    queryKey: (...args) =>
      callKey(path, args) as DataTag<QueryKey, any, DefaultError>,
    pathKey: () => path
  };
  if (!infinite) {
    return operation;
  }

  // Its own key, since the cache of an infinite query holds the pages, not the data of the query of the same call
  const infinitePath = [...path, 'infinite'];

  return {
    ...operation,
    infiniteQueryOptions: (request, ...rest) =>
      infiniteQueryOptions<
        any,
        DefaultError,
        InfiniteData<any, QueryCursor>,
        QueryKey,
        QueryCursor
      >({
        queryKey: callKey(infinitePath, [request, ...rest]),
        queryFn: ({ pageParam, signal }) =>
          call(
            [pageParam ? { ...request, cursor: pageParam } : request, ...rest],
            signal
          ),
        initialPageParam: null,
        getNextPageParam: (lastPage) => lastPage?.nextCursor ?? null,
        getPreviousPageParam: (firstPage) => firstPage?.prevCursor ?? null
      }),
    infiniteQueryKey: (...args) =>
      callKey(infinitePath, args) as DataTag<
        QueryKey,
        InfiniteData<any>,
        DefaultError
      >
  };
}

function createMutationOperation(
  path: QueryKey,
  call: MutationCall,
  invalidated?: QueryKey,
  reset: boolean = false
): MutationOperation<Operation> {
  return {
    mutationOptions: (options = {}) => {
      const { invalidate = true, onSuccess, ...rest } = options;
      // The queries of the default key are reset instead, which drops their data before fetching them again
      const refresh =
        reset && invalidate === true ? 'resetQueries' : 'invalidateQueries';
      const queryKeys =
        typeof invalidate === 'boolean'
          ? invalidate && invalidated
            ? [invalidated]
            : []
          : invalidate;

      return mutationOptions({
        ...rest,
        mutationKey: path,
        mutationFn: (variables: unknown[] | void) => call(variables ?? []),
        onSuccess: async (data, variables, onMutateResult, context) => {
          // The callback first, so the queries are fetched again with what it stores, i.e. the token of a login
          await onSuccess?.(data, variables, onMutateResult, context);
          // Not awaited, so the mutation settles without waiting for the queries to be fetched again
          for (const queryKey of queryKeys) {
            void context.client[refresh]({ queryKey });
          }
        }
      });
    },
    mutationKey: () => path
  };
}

/**
 * Checks whether a property of a client is a module client with operations, which the realtime client has none of.
 * By its shape, since a client created by another copy of the library (its CommonJS build beside the ESM one)
 * extends another `BaseModule`.
 */
function isModuleClient(value: unknown): value is BaseModule {
  return (
    typeof value === 'object' &&
    value !== null &&
    'raw' in value &&
    'withSignal' in value &&
    typeof value.withSignal === 'function'
  );
}

/** The names of the operations of a module client: the methods of its class, without the ones of every module. */
function operationNames(module: BaseModule): string[] {
  const names = new Set<string>();
  for (
    let prototype = Object.getPrototypeOf(module);
    prototype && !Object.hasOwn(prototype, 'withSignal');
    prototype = Object.getPrototypeOf(prototype)
  ) {
    for (const [name, descriptor] of Object.entries(
      Object.getOwnPropertyDescriptors(prototype)
    )) {
      if (name !== 'constructor' && typeof descriptor.value === 'function') {
        names.add(name);
      }
    }
  }
  return [...names];
}

function createModuleApi(
  module: BaseModule,
  path: QueryKey,
  clientPath: QueryKey
): object {
  // The key of the queries a mutation invalidates: none, every query of the client, or the ones of the module client
  const invalidated = (name: string) => {
    if (DOWNLOAD_OPERATION_NAMES.has(name)) {
      return undefined;
    }
    return SESSION_OPERATION_NAMES.has(name) ? clientPath : path;
  };

  const api: Record<string, unknown> = {};
  for (const name of operationNames(module)) {
    const operation = (module as unknown as Record<string, Operation>)[name];
    api[name] = QUERY_OPERATION_NAMES.has(name)
      ? createQueryOperation(
          [...path, name],
          (args, signal) => operation.apply(module.withSignal(signal), args),
          name === 'query'
        )
      : createMutationOperation(
          [...path, name],
          (args) => operation.apply(module, args),
          invalidated(name),
          name === 'logout'
        );
  }
  return { ...api, pathKey: () => path };
}

/**
 * Creates the queries and the mutations of a client: for every operation of its module clients and for every custom
 * route, the factories of the options `useQuery`, `useInfiniteQuery` and `useMutation` of TanStack Query take.
 *
 * @example
 * const api = createQueryApi(client);
 * const user = await queryClient.fetchQuery(api.user.find.queryOptions(1));
 *
 * @param {Client} client - The client, generated for the `fetch` or the `react` framework.
 * @param {QueryApiOptions} [options] - The custom routes read with a query, and the prefix of the keys.
 * @return {QueryApi} The queries and the mutations, by module client and custom route.
 */
export function createQueryApi<
  Client extends object,
  Queries extends keyof Client = never
>(
  client: Client,
  options: QueryApiOptions<Queries> = {}
): QueryApi<Client, Queries> {
  const prefix = options.keyPrefix ? [options.keyPrefix] : [];
  const queries = new Set<PropertyKey>(options.queries);

  const api: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(client)) {
    const path = [...prefix, name];
    if (isModuleClient(value)) {
      api[name] = createModuleApi(value, path, prefix);
    } else if (typeof value === 'function') {
      // A custom route takes its request options first, which the signal of its query is added to
      api[name] = queries.has(name)
        ? createQueryOperation(
            path,
            ([init, ...rest], signal) =>
              value({ signal, ...(init as object) }, ...rest),
            false
          )
        : createMutationOperation(path, (args) => value(...args));
    }
  }
  return api as QueryApi<Client, Queries>;
}

/**
 * Creates the React bindings of a client: the provider of the client, and the hooks reading it and its queries and
 * mutations. The generated client of the `react` framework exports the bindings of its class.
 *
 * @example
 * export const { ClientProvider, useClient, useApi, createApi } = createReactClient(createClient);
 *
 * const api = useApi();
 * const { data } = useQuery(api.user.find.queryOptions(id));
 *
 * @param {Function} createClient - Creates the client a provider is given the configuration of.
 * @param {QueryApiOptions} [options] - The custom routes read with a query, and the prefix of the keys.
 * @return {ReactClient} The provider, the hooks, and the factory of the queries and the mutations.
 */
export function createReactClient<
  Client extends object,
  Queries extends keyof Client = never
>(
  createClient: (config: ClientConfig) => Client,
  options: QueryApiOptions<Queries> = {}
): ReactClient<Client, Queries> {
  // Created by the first component using it, so a server module can import the bindings for `createApi` alone
  let context: React.Context<Client | undefined> | undefined;
  const clientContext = () =>
    (context ??= React.createContext<Client | undefined>(undefined));

  const apis = new WeakMap<Client, QueryApi<Client, Queries>>();
  const createApi = (client: Client): QueryApi<Client, Queries> => {
    let api = apis.get(client);
    if (!api) {
      api = createQueryApi(client, options);
      apis.set(client, api);
    }
    return api;
  };

  const ClientProvider = ({
    client,
    config,
    children
  }: ClientProviderProps<Client>): React.ReactElement => {
    assertClientComponent('ClientProvider');
    const [created] = React.useState(() =>
      config ? createClient(config) : undefined
    );
    return React.createElement(
      clientContext().Provider,
      { value: client ?? created },
      children
    );
  };

  const useClient = (): Client => {
    assertClientComponent('useClient');
    const client = React.useContext(clientContext());
    if (!client) {
      throw new Error(
        'No client is provided: render the component inside the ClientProvider of its client.'
      );
    }
    return client;
  };

  return {
    ClientProvider,
    useClient,
    useApi: () => createApi(useClient()),
    createApi
  };
}
