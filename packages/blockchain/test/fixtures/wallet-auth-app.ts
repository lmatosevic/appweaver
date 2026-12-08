import { AsyncResource } from 'node:async_hooks';
import fastify, { FastifyRequest, RouteOptions } from 'fastify';
import { fastifyRequestContext } from '@fastify/request-context';
import {
  AuthError,
  AuthSource,
  AuthType,
  AuthUser,
  CONFIG,
  Database,
  ErrorCode,
  MODEL,
  Model,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE,
  ROUTE,
  SecurityStore
} from '@appweaver/common';
import {
  define,
  injectAll,
  runInAuthContext,
  setAuthContext
} from '@appweaver/core';
import { MemorySecurityStore } from '@appweaver/core/drivers';
import { context } from '@appweaver/core/internal';
import { toDatabaseError } from '@appweaver/data';
import { prismaError } from '@appweaver/testing';
import {
  AuthService,
  errorHandler,
  Server,
  stashErrorResponses
} from '@appweaver/web';
import { WalletAccounts } from '../../auth/wallet-accounts';
import { WalletAuthService } from '../../auth/wallet-auth-service';
import { MockChain, mockSignature } from '../../driver/mock-driver';
import { BlockchainService } from '../../service/blockchain-service';
import { registerBlockchainRoutes } from '../../web/wallet-auth-routes';
import { useBlockchain } from './blockchain-app';

type Row = Record<string, any>;

/** The origin of the website of the tests. */
export const ORIGIN = 'https://app.test';

/** The `ConnectedAccount` records in memory, behind the methods of their resource service the sign-in calls. */
export class MemoryAccounts {
  rows: Row[] = [];
  /** Fails the next call of a method with an error, once */
  failures: Partial<Record<string, Error>> = {};
  modelName = 'ConnectedAccount';

  private nextId = 1;

  single = async (where: Row) => {
    this.fail('single');
    const row = this.rows.find((entry) =>
      Object.entries(where).every(([key, value]) => entry[key] === value)
    );
    return row ? { ...row } : null;
  };

  create = async (data: Row) => {
    this.fail('create');
    const { user, ...columns } = data;
    if (
      this.rows.some(
        (row) =>
          row.provider === columns.provider &&
          row.providerAccountId === columns.providerAccountId
      )
    ) {
      throw prismaError('P2002', 'Unique constraint failed', {
        target: ['provider', 'providerAccountId']
      });
    }
    const now = new Date(Date.now() + this.rows.length);
    const row = {
      id: this.nextId++,
      createdAt: now,
      updatedAt: now,
      ...columns,
      userId: user.id
    };
    this.rows.push(row);
    return { ...row };
  };

  update = async (id: number, data: Row) => {
    this.fail('update');
    const row = this.rows.find((entry) => entry.id === id)!;
    Object.assign(row, data);
    return { ...row };
  };

  delete = async (id: number) => {
    this.fail('delete');
    this.rows = this.rows.filter((entry) => entry.id !== id);
  };

  client = {
    findMany: async ({ where }: { where: Row }) => {
      this.fail('findMany');
      return this.rows
        .filter((row) =>
          Object.entries(where).every(([key, value]) => row[key] === value)
        )
        .sort((a, b) => a.createdAt.valueOf() - b.createdAt.valueOf())
        .map((row) => ({ ...row }));
    }
  };

  private fail(method: string): void {
    const error = this.failures[method];
    if (error) {
      delete this.failures[method];
      throw error;
    }
  }
}

/** The users and the sign-ins of the web module, in memory. */
export class StubAuthService {
  users: AuthUser[] = [];

  findById = jest.fn(
    async (id: unknown) =>
      this.users.find((user) => String(user.id) === String(id)) ?? null
  );

  findByUsername = jest.fn(
    async (email: string) =>
      this.users.find((user) => user.email === email) ?? null
  );

  registerAuthUser = jest.fn(
    async (
      _source: AuthSource,
      email: string,
      _password?: string,
      _data?: unknown,
      options: { verifiedEmail?: boolean } = {}
    ) => {
      if (this.users.some((user) => user.email === email)) {
        throw toDatabaseError(
          prismaError('P2002', 'Unique constraint failed', {
            target: ['email']
          })
        );
      }
      const user = {
        id: this.users.length + 1,
        email,
        enabled: true,
        roles: [],
        verifiedEmail: options.verifiedEmail
      } as AuthUser;
      this.users.push(user);
      return user;
    }
  );

  /** Signs in the user of an ID, loaded here as the service does. */
  signIn = jest.fn(
    async (authUserId: unknown, source: AuthSource, _device?: unknown) => {
      const authUser = await this.findById(authUserId);
      if (!authUser?.enabled) {
        throw new AuthError(
          ErrorCode.AuthInvalidCredentials,
          'Invalid user credentials: the user does not exist or is disabled'
        );
      }
      return {
        accessToken: `access:${authUser.id}:${source}`,
        refreshToken: `refresh:${authUser.id}`,
        expiresIn: 900,
        refreshExpiresIn: 2_592_000
      };
    }
  );

  /** Adds a user. */
  add(overrides: Partial<AuthUser> = {}): AuthUser {
    const user = {
      id: this.users.length + 1,
      email: `user${this.users.length + 1}@test.com`,
      enabled: true,
      roles: [],
      ...overrides
    } as AuthUser;
    this.users.push(user);
    return user;
  }
}

export type WalletAuthApp = {
  service: WalletAuthService;
  /** The blockchain service, with the linked wallets it reads defined */
  blockchain: BlockchainService;
  auth: StubAuthService;
  accounts: MemoryAccounts;
  /** The chain of the built-in `mock` network */
  chain: MockChain;
};

/**
 * Defines the wallet sign-in on the built-in `mock` network: the users of a stub `AuthService`, the
 * `ConnectedAccount` records in memory, the nonces in the `MemorySecurityStore`, and a database running a
 * transaction on a copy of the users and of the accounts, restored when it fails.
 *
 * @param {Object} [overrides] - The keys of the `blockchain` config to override, by their flattened names.
 * @param {Object} [options] - `authModel` and `accounts` (default `true`) define the auth model of the application
 * and the `ConnectedAccount` service.
 */
export function useWalletAuth(
  overrides: Record<string, unknown> = {},
  options: { authModel?: boolean; accounts?: boolean } = {}
): WalletAuthApp {
  const { chain, service: blockchain } = useBlockchain({
    BLOCKCHAIN_AUTH_ENABLED: true,
    BLOCKCHAIN_AUTH_ORIGINS: [ORIGIN],
    ...overrides
  });

  const auth = new StubAuthService();
  define(auth as never, AuthService);
  define(new MemorySecurityStore(), SecurityStore);

  if (options.authModel !== false) {
    define(
      {
        modelName: 'User',
        [RESOURCE_TYPE]: RESOURCE_SERVICE_TYPE,
        [RESOURCE_AUTH]: true,
        [RESOURCE_NAME]: 'User',
        [CONFIG]: {}
      } as never,
      'User'
    );
    context.resource.models.set('User', {
      name: 'User',
      [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE,
      [RESOURCE_AUTH]: true
    } as never);
  }
  const accounts = new MemoryAccounts();
  if (options.accounts !== false) {
    context.resource.services.set('ConnectedAccount', accounts as never);
  }

  let depth = 0;
  define(
    {
      transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        if (depth > 0) {
          return fn({});
        }
        const users = [...auth.users];
        const rows = accounts.rows.map((row) => ({ ...row }));
        depth++;
        try {
          return await fn({});
        } catch (e) {
          auth.users = users;
          accounts.rows = rows;
          throw e;
        } finally {
          depth--;
        }
      }
    },
    Database
  );

  // As the module defines it with a database
  define(WalletAccounts);

  return {
    service: new WalletAuthService(),
    blockchain,
    auth,
    accounts,
    chain
  };
}

/**
 * Signs the message of a challenge as the mock driver accepts it.
 *
 * @param {string} address - The address the signature is of: the wallet, or the owner of a contract wallet.
 * @param {string} message - The message.
 * @return {string} The signature.
 */
export function sign(address: string, message: string): string {
  return mockSignature(address, message);
}

/** The server of {@link startWalletServer}, with the routes it registered, as `registerRoute` completed them. */
export type WalletServer = Server & { registered: RouteOptions[] };

/**
 * Builds a server with the routes of the wallet sign-in, authenticating the `Authorization: Bearer <user JSON>`
 * header as the authentication of the web module does, and telling the accepted types of a route in the
 * `x-auth-types` header of its answer, the bot checks it ran in the `x-bot-checks` one.
 */
export async function startWalletServer(): Promise<WalletServer> {
  registerBlockchainRoutes();
  const registered: RouteOptions[] = [];
  const server = Object.assign(
    fastify({
      // The keyword of the examples of the schemas, as the server of the web module accepts it
      ajv: { plugins: [(ajv: any) => ajv.addKeyword('example')] }
    }) as unknown as Server,
    { registered }
  );
  server.register(fastifyRequestContext, {
    createAsyncResource: () =>
      runInAuthContext(() => new AsyncResource('appweaver-request'))
  });
  server.setErrorHandler(errorHandler);
  server.addHook('onRoute', stashErrorResponses);
  server.addHook('onRoute', (route) => {
    registered.push(route);
  });
  server.decorate(
    'authenticate',
    (authTypes?: AuthType[]) =>
      (
        request: FastifyRequest,
        reply: { header: (name: string, value: string) => unknown },
        done: (e?: Error) => void
      ) => {
        reply.header('x-auth-types', (authTypes ?? ['any']).join(','));
        const header = request.headers.authorization ?? '';
        if (!header.startsWith('Bearer {')) {
          done(new AuthError(ErrorCode.AuthUnauthorized, 'Unauthorized'));
          return;
        }
        const authUser: AuthUser = JSON.parse(header.slice(7));
        setAuthContext({ authUser, authType: AuthType.Jwt });
        done();
      }
  );
  for (const check of ['recaptcha', 'turnstile']) {
    server.decorate(
      check,
      async (
        _request: FastifyRequest,
        reply: {
          getHeader: (name: string) => unknown;
          header: (name: string, value: string) => unknown;
        }
      ) => {
        const ran = reply.getHeader('x-bot-checks') as string | undefined;
        reply.header('x-bot-checks', ran ? `${ran},${check}` : check);
      }
    );
  }
  for (const model of injectAll<Model>(MODEL)) {
    server.addSchema({ ...model.schema, $id: model.name });
  }
  for (const route of injectAll<any>(ROUTE)) {
    server.register(route, {
      prefix: route.apiPrefix === false ? '' : '/api/'
    });
  }
  await server.ready();
  return server;
}

/** The `Authorization` header of a user of {@link startWalletServer}. */
export function authHeader(authUser: object): Record<string, string> {
  return { authorization: `Bearer ${JSON.stringify(authUser)}` };
}
