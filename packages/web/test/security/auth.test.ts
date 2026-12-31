// Each handler accepts a single valid credential, so the test covers how the
// `authenticate` decorator combines them rather than the handlers themselves
jest.mock('../../security/jwt', () => {
  const fp = jest.requireActual('fastify-plugin');
  const { setAuthContext } = jest.requireActual(
    '@appweaver/core/context/auth-context'
  );
  const { AuthError } = jest.requireActual('@appweaver/common');
  const actual = jest.requireActual('../../security/jwt/jwt-auth');
  return {
    hasJwtAuth: actual.hasJwtAuth,
    jwtAuth: fp(async (server: any) => {
      server.decorate('authenticateJWT', async (request: any) => {
        if (request.headers.authorization !== 'Bearer valid') {
          throw new AuthError('AUTH_INVALID_TOKEN', 'Invalid JWT');
        }
        setAuthContext({ authUser: { id: 1, via: 'jwt' } });
      });
    })
  };
});

jest.mock('../../security/api-key', () => {
  const fp = jest.requireActual('fastify-plugin');
  const { setAuthContext } = jest.requireActual(
    '@appweaver/core/context/auth-context'
  );
  const { AuthError } = jest.requireActual('@appweaver/common');
  const actual = jest.requireActual('../../security/api-key/api-key-auth');
  return {
    hasApiKey: actual.hasApiKey,
    apiKeyAuth: fp(async (server: any) => {
      server.decorate('authenticateApiKey', async (request: any) => {
        if (request.headers['x-api-key'] !== 'valid') {
          throw new AuthError('AUTH_API_KEY_INVALID', 'Invalid API key');
        }
        setAuthContext({ authUser: { id: 2, via: 'apiKey' } });
      });
    })
  };
});

jest.mock('../../security/basic', () => {
  const fp = jest.requireActual('fastify-plugin');
  const { setAuthContext } = jest.requireActual(
    '@appweaver/core/context/auth-context'
  );
  const { AuthError } = jest.requireActual('@appweaver/common');
  const actual = jest.requireActual('../../security/basic/basic-auth');
  return {
    hasBasicAuth: actual.hasBasicAuth,
    // Callback based like the hook of @fastify/basic-auth
    basicAuth: fp(async (server: any) => {
      server.decorate('basicAuth', (request: any, _: any, done: any) => {
        if (request.headers.authorization !== 'Basic valid') {
          return done(
            new AuthError('AUTH_INVALID_CREDENTIALS', 'Invalid credentials')
          );
        }
        setAuthContext({ authUser: { id: 3, via: 'basic' } });
        done();
      });
    })
  };
});

jest.mock('../../security/recaptcha', () => ({
  recaptcha: jest.requireActual('fastify-plugin')(async (server: any) => {
    server.decorate('recaptcha', async () => undefined);
  })
}));

jest.mock('../../security/turnstile', () => ({
  turnstile: jest.requireActual('fastify-plugin')(async (server: any) => {
    server.decorate('turnstile', async () => undefined);
  })
}));

jest.mock('../../security/auth-routes', () => ({
  authRoutes: async () => undefined,
  registerExchangeTokenRoute: jest.fn()
}));

jest.mock('../../security/account', () => ({
  accountRoutes: async () => undefined
}));

jest.mock('../../security/session', () => ({
  sessionRoutes: async () => undefined
}));

jest.mock('../../security/two-factor', () => ({
  twoFactorRoutes: async () => undefined
}));

jest.mock('../../security/pages/auth-page-routes', () => ({
  authPageRoutes: jest.fn()
}));

jest.mock('../../security/oauth2', () => ({
  extractTestUserInfo: jest.fn(),
  testOAuth2: jest.requireActual('fastify-plugin')(async (server: any) => {
    server.decorate('testOAuth2', true);
  })
}));

jest.mock('../../security/acting-tenant', () => ({
  actInHeaderTenant: jest.fn(async () => undefined)
}));

import * as common from '@appweaver/common';
import { AuthType } from '@appweaver/common';
import { actInHeaderTenant } from '../../security/acting-tenant';
import * as oauth2 from '../../security/oauth2';
import { registerExchangeTokenRoute } from '../../security/auth-routes';
import { authPageRoutes } from '../../security/pages/auth-page-routes';
import auth from '../../security/auth';
import { Server } from '../../types/server';
import { addMeRoute, createTestServer } from '../fixtures/server-fixture';

const configOverrides: Record<string, unknown> = (common as any)
  .configOverrides;

describe('auth', () => {
  let server: Server;

  async function startServer(authTypes?: AuthType[]) {
    server = createTestServer();
    server.register(auth);
    addMeRoute(server, (s) => s.authenticate(authTypes));
    server.after(() => {
      server.get('/current-user', async () => ({ user: server.currentUser() }));
      server.get('/authenticated-user', {
        onRequest: server.authenticate(),
        handler: async () => ({ user: server.currentUser() })
      });
    });
    await server.ready();
  }

  const getMe = (headers: Record<string, string> = {}) =>
    server.inject({ method: 'GET', url: '/me', headers });

  afterEach(async () => {
    await server?.close();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('plugin registration', () => {
    test('registers only the JWT handler by default', async () => {
      await startServer();

      expect(server.hasDecorator('authenticateJWT')).toBe(true);
      expect(server.hasDecorator('authenticateApiKey')).toBe(false);
      expect(server.hasDecorator('basicAuth')).toBe(false);
      expect(server.hasDecorator('recaptcha')).toBe(false);
      expect(server.hasDecorator('turnstile')).toBe(false);
    });

    test('registers the enabled handlers', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      configOverrides.SECURITY_BASIC_ENABLED = true;
      configOverrides.SECURITY_RECAPTCHA_ENABLED = true;
      configOverrides.SECURITY_TURNSTILE_ENABLED = true;
      await startServer();

      expect(server.hasDecorator('authenticateApiKey')).toBe(true);
      expect(server.hasDecorator('basicAuth')).toBe(true);
      expect(server.hasDecorator('recaptcha')).toBe(true);
      expect(server.hasDecorator('turnstile')).toBe(true);
    });

    test('registers the 2FA routes and the token exchange only with 2FA enabled', async () => {
      (registerExchangeTokenRoute as jest.Mock).mockClear();
      await startServer();
      expect(registerExchangeTokenRoute).not.toHaveBeenCalled();
      await server.close();

      configOverrides.SECURITY_ACCOUNT_TWO_FACTOR_ENABLED = true;
      await startServer();
      expect(registerExchangeTokenRoute).toHaveBeenCalledTimes(1);
    });

    test('registers the pages and the token exchange only with the pages enabled', async () => {
      (registerExchangeTokenRoute as jest.Mock).mockClear();
      await startServer();
      expect(authPageRoutes).not.toHaveBeenCalled();
      await server.close();

      configOverrides.SECURITY_PAGES_ENABLED = true;
      await startServer();
      expect(registerExchangeTokenRoute).toHaveBeenCalledTimes(1);
      // In a scope of their own, never the root server
      expect(authPageRoutes).toHaveBeenCalledTimes(1);
      expect((authPageRoutes as jest.Mock).mock.calls[0][0]).not.toBe(server);
    });

    test('registers the OAuth2 plugins but not the other exports', async () => {
      await startServer();

      expect(server.hasDecorator('testOAuth2')).toBe(true);
      expect((oauth2 as any).extractTestUserInfo).not.toHaveBeenCalled();
    });
  });

  describe('authenticate', () => {
    test('rejects a request without credentials', async () => {
      await startServer();

      const response = await getMe();

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe('Unauthorized');
    });

    test('authenticates a valid JWT', async () => {
      await startServer();

      const response = await getMe({ authorization: 'Bearer valid' });

      expect(response.statusCode).toBe(200);
      expect(response.json().user).toEqual({ id: 1, via: 'jwt' });
    });

    test('reads the tenant header of an authenticated request only', async () => {
      await startServer();
      (actInHeaderTenant as jest.Mock).mockClear();

      await getMe();
      expect(actInHeaderTenant).not.toHaveBeenCalled();

      await getMe({ authorization: 'Bearer valid', 'x-tenant-id': '5' });
      expect(actInHeaderTenant).toHaveBeenCalledTimes(1);
      expect(
        (actInHeaderTenant as jest.Mock).mock.calls[0][0].headers['x-tenant-id']
      ).toBe('5');
    });

    test('rejects a request whose tenant header is refused', async () => {
      await startServer();
      (actInHeaderTenant as jest.Mock).mockRejectedValueOnce(
        new common.AuthError(common.ErrorCode.AuthForbidden, 'Forbidden tenant')
      );

      const response = await getMe({ authorization: 'Bearer valid' });

      expect(response.statusCode).toBe(403);
    });

    test('rejects an invalid JWT with the error of its handler', async () => {
      await startServer();

      const response = await getMe({ authorization: 'Bearer forged' });

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe('Invalid JWT');
    });

    test('ignores an API key while the API keys are disabled', async () => {
      await startServer();

      const response = await getMe({ 'x-api-key': 'valid' });

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe('Unauthorized');
    });

    test('authenticates a valid API key when enabled', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      await startServer();

      const response = await getMe({ 'x-api-key': 'valid' });

      expect(response.statusCode).toBe(200);
      expect(response.json().user).toEqual({ id: 2, via: 'apiKey' });
    });

    test('authenticates a request with an API key by it, never by the cookie its browser adds', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      configOverrides.SECURITY_COOKIES_ENABLED = true;
      await startServer();
      const cookie = 'access_token=stale';

      const response = await getMe({ 'x-api-key': 'valid', cookie });

      expect(response.json().user).toEqual({ id: 2, via: 'apiKey' });
      // The cookie alone is the token of the request
      expect((await getMe({ cookie })).json().detail).toBe('Invalid JWT');
    });

    test('authenticates by the cookie on a route taking no API key', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      configOverrides.SECURITY_COOKIES_ENABLED = true;
      await startServer([AuthType.Jwt]);

      const response = await getMe({
        'x-api-key': 'valid',
        cookie: 'access_token=stale'
      });

      expect(response.json().detail).toBe('Invalid JWT');
    });

    test('rejects a request when any presented credential is invalid', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      await startServer();

      const response = await getMe({
        authorization: 'Bearer valid',
        'x-api-key': 'forged'
      });

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe('Invalid API key');
    });

    test('ignores basic credentials while basic auth is disabled', async () => {
      await startServer();

      const response = await getMe({ authorization: 'Basic valid' });

      expect(response.statusCode).toBe(401);
      expect(response.json().detail).toBe('Unauthorized');
    });

    test('authenticates valid basic credentials when enabled', async () => {
      configOverrides.SECURITY_BASIC_ENABLED = true;
      await startServer();

      const response = await getMe({ authorization: 'Basic valid' });

      expect(response.statusCode).toBe(200);
      expect(response.json().user).toEqual({ id: 3, via: 'basic' });
    });

    test('rejects invalid basic credentials when enabled', async () => {
      configOverrides.SECURITY_BASIC_ENABLED = true;
      await startServer();

      const response = await getMe({ authorization: 'Basic forged' });

      expect(response.statusCode).toBe(401);
    });

    test('keeps the JWT working while basic auth is enabled', async () => {
      configOverrides.SECURITY_BASIC_ENABLED = true;
      await startServer();

      const response = await getMe({ authorization: 'Bearer valid' });

      expect(response.statusCode).toBe(200);
      expect(response.json().user).toEqual({ id: 1, via: 'jwt' });
    });

    test('accepts only the listed authentication types', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      await startServer([AuthType.ApiKey]);

      expect((await getMe({ authorization: 'Bearer valid' })).statusCode).toBe(
        401
      );
      expect((await getMe({ 'x-api-key': 'valid' })).statusCode).toBe(200);
    });

    test('rejects an API key on a route of JWT only, i.e. the API key routes', async () => {
      configOverrides.SECURITY_API_KEY_ENABLED = true;
      await startServer([AuthType.Jwt]);

      expect((await getMe({ 'x-api-key': 'valid' })).statusCode).toBe(401);
      expect((await getMe({ authorization: 'Bearer valid' })).statusCode).toBe(
        200
      );
    });

    test('rejects a listed type that is disabled', async () => {
      await startServer([AuthType.ApiKey]);

      const response = await getMe({ 'x-api-key': 'valid' });

      expect(response.statusCode).toBe(401);
    });
  });

  describe('authenticateOptional', () => {
    const start = async (hook?: (request: any) => Promise<void>) => {
      server = createTestServer();
      server.register(auth);
      if (hook) {
        server.after(() => {
          (server as any).authenticateJWT = hook;
        });
      }
      addMeRoute(server, (s) => s.authenticateOptional());
      await server.ready();
    };

    test('knows the user of valid credentials, any other request being anonymous', async () => {
      await start();

      expect(
        (await getMe({ authorization: 'Bearer valid' })).json().user
      ).toEqual({ id: 1, via: 'jwt' });
      for (const headers of [
        {},
        { authorization: 'Bearer expired' },
        { authorization: 'Basic d2ViaG9vaw==' },
        { authorization: 'Signature abc' },
        { 'x-api-key': 'valid' }
      ] as Record<string, string>[]) {
        const response = await getMe(headers);
        expect(response.statusCode).toBe(200);
        expect(response.json().user).toBeNull();
      }
    });

    test('leaves the user of a refused tenant header anonymous', async () => {
      (actInHeaderTenant as jest.Mock).mockRejectedValueOnce(
        new common.AuthError(common.ErrorCode.AuthForbidden, 'Forbidden')
      );
      await start();

      const response = await getMe({ authorization: 'Bearer valid' });

      expect(response.json().user).toBeNull();
    });

    test('leaves a request past the limit of the password sign-ins anonymous', async () => {
      await start(async () => {
        throw new common.RequestError(
          common.ErrorCode.RateLimited,
          'Rate limit exceeded',
          { retryAfter: 60 }
        );
      });

      const response = await getMe({ authorization: 'Bearer valid' });

      expect(response.statusCode).toBe(200);
      expect(response.json().user).toBeNull();
    });

    test('fails on an error other than an authentication one', async () => {
      await start(async () => {
        throw new Error('Database down');
      });

      const response = await getMe({ authorization: 'Bearer valid' });

      expect(response.statusCode).toBe(500);
    });
  });

  describe('currentUser', () => {
    test('throws when no user is authenticated', async () => {
      await startServer();

      const response = await server.inject({
        method: 'GET',
        url: '/current-user'
      });

      expect(response.statusCode).toBe(401);
    });

    test('returns the authenticated user', async () => {
      await startServer();

      const response = await server.inject({
        method: 'GET',
        url: '/authenticated-user',
        headers: { authorization: 'Bearer valid' }
      });

      expect(response.json().user).toEqual({ id: 1, via: 'jwt' });
    });
  });
});
