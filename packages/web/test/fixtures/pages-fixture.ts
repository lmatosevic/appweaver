import fastifyJwt from '@fastify/jwt';
import {
  AuthScope,
  AuthSource,
  configOverrides,
  Memory,
  SecurityStore
} from '@appweaver/common';
import { define, LocaleService } from '@appweaver/core';
import { InMemory, MemorySecurityStore } from '@appweaver/core/drivers';
import { createPageClient, PageTestClient } from '@appweaver/testing';
import { AccountService } from '../../security/account/account-service';
import { AuthService } from '../../security/auth-service';
import { TwoFactorService } from '../../security/two-factor/two-factor-service';
import { Server } from '../../types/server';
import { authUser, createTestServer } from './server-fixture';

/** The services the pages call, each a mock. */
export type PageServices = {
  authService: Record<string, jest.Mock>;
  twoFactorService: Record<string, jest.Mock>;
  accountService: Record<string, jest.Mock>;
};

/** Defines the config, the stores and the mocked services of the pages, after `resetContext`. */
export function definePageServices(): PageServices {
  configOverrides.APP_HOSTNAME = 'http://api.test';
  configOverrides.SECURITY_JWT_SECRET = 'jwt-secret';
  define(new InMemory(), Memory);
  define(new MemorySecurityStore(), SecurityStore);
  define(new LocaleService(), LocaleService);
  const services: PageServices = {
    authService: {
      exchangeToken: jest.fn(),
      login: jest.fn(),
      findById: jest.fn(async (id) => authUser({ id }))
    },
    twoFactorService: {
      sendChallenge: jest.fn(async (_, { method }) => ({
        challengeId: `challenge-${method ?? 'Email'}`,
        method: method ?? 'Email',
        destination: method && method !== 'Email' ? null : 'u***@test.com',
        methods: ['Email', 'Totp']
      })),
      verifyChallenge: jest.fn(async () => ({ token: 'two-factor-token' }))
    },
    accountService: {
      sendResetPassword: jest.fn(async () => 'Sent'),
      resetPassword: jest.fn(async () => 'Reset')
    }
  };
  define(services.authService, AuthService);
  define(services.twoFactorService, TwoFactorService);
  define(services.accountService, AccountService);
  return services;
}

/**
 * Starts a server signing the JWTs of the pages, with the given OAuth2 providers enabled, and a browser of it.
 * `setup` registers the routes under test.
 */
export async function startPagesServer(
  setup: (server: Server) => void,
  providers: AuthSource[] = [AuthSource.OAuth2Google]
): Promise<{
  server: Server;
  browser: PageTestClient;
  sign: (scope: AuthScope, sub?: number) => string;
}> {
  const server = createTestServer();
  server.register(fastifyJwt, { secret: 'jwt-secret' });
  for (const provider of providers) {
    server.decorate(provider, {} as never);
  }
  server.register(async (scope: Server) => setup(scope));
  await server.ready();
  return {
    server,
    browser: createPageClient((request) => server.inject(request)),
    sign: (scope, sub = 1) =>
      server.jwt.sign({ scope, sub, source: AuthSource.OAuth2Google })
  };
}

/** Removes the config overrides of a test. */
export function clearConfigOverrides(): void {
  for (const key of Object.keys(configOverrides)) {
    delete configOverrides[key];
  }
}
