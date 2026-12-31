import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Fastify from 'fastify';
import * as common from '@appweaver/common';
import { AuthScope, AuthSource, AuthType } from '@appweaver/common';
import { define } from '@appweaver/core';
import { AuthService } from '../../../security/auth-service';
import { hasBearerAuth, hasJwtAuth, jwtAuth } from '../../../security/jwt';
import { Server } from '../../../types/server';
import { resetContext } from '@appweaver/testing';
import {
  addMeRoute,
  authUser,
  createTestServer
} from '../../fixtures/server-fixture';

const configOverrides: Record<string, unknown> = (common as any)
  .configOverrides;

describe('jwt-auth', () => {
  let findById: jest.Mock;

  beforeEach(() => {
    resetContext();
    findById = jest.fn().mockResolvedValue(authUser());
    // The real authorization rules run against the stubbed user lookup
    define(
      { findById, authorize: AuthService.prototype.authorize },
      AuthService
    );
  });

  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('jwtAuth', () => {
    let server: Server;

    const sign = (payload: Record<string, unknown> = {}, options = {}) =>
      server.jwt.sign(
        {
          sub: 1,
          username: 'user@test.com',
          scope: AuthScope.Auth,
          source: AuthSource.Password,
          ...payload
        },
        options
      );

    const getMe = (token?: string) =>
      server.inject({
        method: 'GET',
        url: '/me',
        headers: token ? { authorization: `Bearer ${token}` } : {}
      });

    async function startServer(routeConfig: Record<string, unknown> = {}) {
      server = createTestServer();
      server.register(jwtAuth);
      addMeRoute(server, (s) => s.authenticateJWT, routeConfig);
      await server.ready();
    }

    describe('with a shared secret', () => {
      beforeEach(async () => {
        configOverrides.SECURITY_JWT_SECRET = 'test-secret';
        await startServer();
      });

      afterEach(async () => {
        await server.close();
      });

      test('authenticates the user of a valid access token', async () => {
        const response = await getMe(sign());

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          user: expect.objectContaining({ id: 1 }),
          type: AuthType.Jwt,
          source: AuthSource.Password
        });
        expect(findById).toHaveBeenCalledWith(1);
      });

      test('keeps the authentication source of the token', async () => {
        const response = await getMe(sign({ source: AuthSource.OAuth2Google }));

        expect(response.json().source).toBe(AuthSource.OAuth2Google);
      });

      test('rejects a request without a token', async () => {
        const response = await getMe();

        expect(response.statusCode).toBe(401);
        expect(findById).not.toHaveBeenCalled();
      });

      test('rejects a malformed token', async () => {
        const response = await getMe('not-a-token');

        expect(response.statusCode).toBe(401);
        expect(response.json().detail).toMatch(/^Authentication error/);
      });

      test('rejects a token signed with another secret', async () => {
        const other = createTestServer();
        configOverrides.SECURITY_JWT_SECRET = 'other-secret';
        other.register(jwtAuth);
        await other.ready();
        const forged = other.jwt.sign({ sub: 1, scope: AuthScope.Auth });
        await other.close();

        const response = await getMe(forged);

        expect(response.statusCode).toBe(401);
        expect(findById).not.toHaveBeenCalled();
      });

      test('rejects an expired token', async () => {
        const iat = Math.floor(Date.now() / 1000) - 120;
        const response = await getMe(sign({ iat, exp: iat + 60 }));

        expect(response.statusCode).toBe(401);
      });

      test('rejects the token when the user lookup fails', async () => {
        findById.mockRejectedValue(new Error('database down'));

        const response = await getMe(sign());

        expect(response.statusCode).toBe(401);
      });

      test('rejects the token of a missing user', async () => {
        findById.mockResolvedValue(null);

        const response = await getMe(sign());

        expect(response.statusCode).toBe(401);
        expect(response.json().detail).toBe('Unauthorized access');
      });

      test('rejects the token of a disabled user', async () => {
        findById.mockResolvedValue(authUser({ enabled: false }));

        const response = await getMe(sign());

        expect(response.statusCode).toBe(401);
      });

      test('rejects a token issued before the user logged out', async () => {
        const iat = Math.floor(Date.now() / 1000) - 60;
        findById.mockResolvedValue(authUser({ logoutAt: new Date() }));

        const response = await getMe(sign({ iat }));

        expect(response.statusCode).toBe(401);
      });

      test('accepts a token issued after the user logged out', async () => {
        findById.mockResolvedValue(
          authUser({ logoutAt: new Date(Date.now() - 60_000) })
        );

        const response = await getMe(sign());

        expect(response.statusCode).toBe(200);
      });

      test('rejects a refresh token on a regular route', async () => {
        const response = await getMe(sign({ scope: AuthScope.Refresh }));

        expect(response.statusCode).toBe(403);
      });

      test('rejects an access token on the refresh route however its URL spells it', async () => {
        const router = Fastify({
          routerOptions: { caseSensitive: false }
        }) as unknown as Server;
        router.setErrorHandler(server.errorHandler);
        router.register(jwtAuth);
        router.after(() => {
          router.post('/auth/refresh', {
            onRequest: router.authenticateJWT,
            handler: async () => ({ ok: true })
          });
        });
        await router.ready();
        const refresh = (url: string, scope: AuthScope) =>
          router.inject({
            method: 'POST',
            url,
            headers: { authorization: `Bearer ${sign({ scope })}` }
          });

        for (const url of [
          '/auth/refresh',
          '/auth/refresh?x=1',
          '/AUTH/refresh',
          '/auth/%72efresh'
        ]) {
          expect((await refresh(url, AuthScope.Auth)).statusCode).toBe(403);
        }
        expect(
          (await refresh('/AUTH/refresh?x=1', AuthScope.Refresh)).statusCode
        ).toBe(200);
        await router.close();
      });

      test('rejects a 2FA token on a regular route', async () => {
        const response = await getMe(sign({ scope: AuthScope.TwoFactor }));

        expect(response.statusCode).toBe(403);
      });

      test('rejects a token with an unknown scope', async () => {
        const response = await getMe(sign({ scope: 'admin' }));

        expect(response.statusCode).toBe(403);
      });
    });

    describe('with the cookies', () => {
      const tokens = (csrf?: string) => ({
        accessToken: sign({ csrf }),
        refreshToken: sign({ scope: AuthScope.Refresh, csrf }),
        expiresIn: 900,
        refreshExpiresIn: 3600
      });

      /** The cookies a response sets, as the `Cookie` header of the next request. */
      const cookiesOf = (response: { headers: Record<string, unknown> }) =>
        [response.headers['set-cookie']]
          .flat()
          .map((cookie) => String(cookie).split(';')[0])
          .join('; ');

      const send = (
        method: 'GET' | 'POST',
        url: string,
        headers: Record<string, string> = {}
      ) => server.inject({ method, url, headers });

      const login = () =>
        send('POST', '/auth/login', { 'x-auth-cookies': 'true' });

      beforeEach(async () => {
        configOverrides.SECURITY_JWT_SECRET = 'test-secret';
        configOverrides.SECURITY_COOKIES_ENABLED = true;
        server = createTestServer();
        server.register(jwtAuth);
        addMeRoute(server, (s) => s.authenticateJWT);
        server.after(() => {
          server.post('/auth/login', async () => tokens('csrf-1'));
          server.post('/auth/legacy', async () => tokens());
          server.post('/auth/refresh', {
            onRequest: server.authenticateJWT,
            handler: async () => tokens('csrf-2')
          });
          server.post('/change', {
            onRequest: server.authenticateJWT,
            handler: async () => ({ ok: true })
          });
        });
        await server.ready();
      });

      afterEach(async () => {
        await server.close();
      });

      test('answers the tokens in the body of a request that did not ask for cookies', async () => {
        const response = await send('POST', '/auth/login');

        expect(response.headers['set-cookie']).toBeUndefined();
        expect(response.json().accessToken).not.toBe('');
        expect(response.json().csrfToken).toBeUndefined();
      });

      test('answers the tokens as cookies, out of the body, to a request asking for them', async () => {
        const response = await login();

        expect(response.headers['set-cookie']).toEqual([
          expect.stringMatching(/^access_token=ey.+; HttpOnly; SameSite=Lax$/),
          expect.stringMatching(
            /^refresh_token=ey.+; Path=\/auth\/refresh; .+; HttpOnly; SameSite=Lax$/
          ),
          'XSRF-TOKEN=csrf-1; Path=/; Max-Age=3600; SameSite=Lax'
        ]);
        expect(response.json()).toEqual({
          accessToken: '',
          refreshToken: '',
          expiresIn: 900,
          refreshExpiresIn: 3600,
          csrfToken: 'csrf-1'
        });
      });

      test('leaves the tokens without a CSRF token in the body', async () => {
        const response = await send('POST', '/auth/legacy', {
          'x-auth-cookies': 'true'
        });

        expect(response.headers['set-cookie']).toBeUndefined();
        expect(response.json().accessToken).not.toBe('');
      });

      test('authenticates a reading request by the cookie of the access token', async () => {
        const cookie = cookiesOf(await login());

        const response = await send('GET', '/me', { cookie });

        expect(response.statusCode).toBe(200);
        expect(response.json().type).toBe(AuthType.Jwt);
      });

      test('authenticates a changing request by the cookie only with its CSRF token', async () => {
        const cookie = cookiesOf(await login());

        const missing = await send('POST', '/change', { cookie });
        expect(missing.statusCode).toBe(403);
        expect(missing.json().code).toBe('AUTH_CSRF_INVALID');
        expect(findById).not.toHaveBeenCalled();
        expect(
          (await send('POST', '/change', { cookie, 'x-csrf-token': 'csrf-2' }))
            .statusCode
        ).toBe(403);

        expect(
          (await send('POST', '/change', { cookie, 'x-csrf-token': 'csrf-1' }))
            .statusCode
        ).toBe(200);
      });

      test('authenticates by a bearer token whatever the cookies, without a CSRF token', async () => {
        const response = await send('POST', '/change', {
          authorization: `Bearer ${sign()}`,
          cookie: 'access_token=not-a-token'
        });

        expect(response.statusCode).toBe(200);
        // Not answered cookies, having asked for none
        expect(
          (
            await send('POST', '/auth/refresh', {
              authorization: `Bearer ${sign({ scope: AuthScope.Refresh })}`
            })
          ).headers['set-cookie']
        ).toBeUndefined();
      });

      test('refreshes by the cookie of the refresh token, answering new cookies', async () => {
        const cookie = cookiesOf(await login());

        const response = await send('POST', '/auth/refresh', { cookie });

        expect(response.statusCode).toBe(200);
        expect(cookiesOf(response)).toContain('XSRF-TOKEN=csrf-2');
        expect(response.json()).toMatchObject({
          accessToken: '',
          csrfToken: 'csrf-2'
        });
      });

      test('rejects a request without a token, or with the cookie of another route', async () => {
        const none = await send('GET', '/me');
        expect(none.statusCode).toBe(401);
        expect(none.json().code).toBe('AUTH_UNAUTHORIZED');

        // The access token is no refresh token, and its cookie is not read on the refresh route
        const access = cookiesOf(await login())
          .split('; ')
          .filter((cookie) => !cookie.startsWith('refresh_token='))
          .join('; ');
        expect(
          (await send('POST', '/auth/refresh', { cookie: access })).statusCode
        ).toBe(401);
      });

      test('rejects an invalid token of a cookie or of a malformed header', async () => {
        const invalid = await send('GET', '/me', {
          cookie: 'access_token=not-a-token'
        });
        expect(invalid.statusCode).toBe(401);
        expect(invalid.json().code).toBe('AUTH_INVALID_TOKEN');

        const malformed = await send('GET', '/me', {
          authorization: 'Bearer a b',
          cookie: cookiesOf(await login())
        });
        expect(malformed.statusCode).toBe(401);
      });

      test('fails to start with cookies no browser keeps', async () => {
        configOverrides.SECURITY_COOKIES_SAME_SITE = 'none';
        configOverrides.APP_HOSTNAME = 'http://api.test';
        const other = createTestServer();
        other.register(jwtAuth);

        await expect(other.ready()).rejects.toMatchObject({
          code: 'CONFIGURATION_INVALID'
        });
      });
    });

    describe('with route roles and permissions', () => {
      beforeEach(async () => {
        configOverrides.SECURITY_JWT_SECRET = 'test-secret';
        await startServer({ roles: ['Admin'], permissions: ['manage'] });
      });

      afterEach(async () => {
        await server.close();
      });

      test('rejects a user without the required role', async () => {
        const response = await getMe(sign());

        expect(response.statusCode).toBe(403);
        expect(response.json().detail).toBe('Forbidden access');
      });

      test('rejects a user with the role but without the permission', async () => {
        findById.mockResolvedValue(
          authUser({ roles: [{ name: 'Admin', permissions: [] }] as any })
        );

        const response = await getMe(sign());

        expect(response.statusCode).toBe(403);
      });

      test('accepts a user with the required role and permission', async () => {
        findById.mockResolvedValue(
          authUser({
            roles: [{ name: 'Admin', permissions: [{ name: 'manage' }] }] as any
          })
        );

        const response = await getMe(sign());

        expect(response.statusCode).toBe(200);
      });
    });

    describe('with a key pair', () => {
      let tempDir: string;

      beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-jwt-'));
        configOverrides.SECURITY_JWT_SECRET = undefined;
        configOverrides.SECURITY_JWT_PUBLIC_KEY_PATH = path.join(
          tempDir,
          'keys',
          'public.pem'
        );
        configOverrides.SECURITY_JWT_PRIVATE_KEY_PATH = path.join(
          tempDir,
          'keys',
          'private.pem'
        );
      });

      afterEach(async () => {
        await server?.close();
        fs.rmSync(tempDir, { recursive: true, force: true });
      });

      test('generates the missing keys and signs with RS256', async () => {
        configOverrides.SECURITY_JWT_AUTO_GENERATE_KEYS = true;
        await startServer();

        const token = sign();
        const header = JSON.parse(
          Buffer.from(token.split('.')[0], 'base64url').toString()
        );

        expect(header.alg).toBe('RS256');
        expect(
          fs.existsSync(configOverrides.SECURITY_JWT_PRIVATE_KEY_PATH as string)
        ).toBe(true);
        expect((await getMe(token)).statusCode).toBe(200);
      });

      test('fails to start when the keys are missing and generating them is off', async () => {
        configOverrides.SECURITY_JWT_AUTO_GENERATE_KEYS = false;

        await expect(startServer()).rejects.toThrow();
      });
    });
  });

  describe('hasJwtAuth', () => {
    const request = (headers: Record<string, string>) =>
      ({ headers, routeOptions: { url: '/me' } }) as any;

    test('detects a bearer token, and the cookie of a token with the cookies enabled', () => {
      expect(hasJwtAuth(request({ authorization: 'Bearer token' }))).toBe(true);
      expect(hasJwtAuth(request({ cookie: 'access_token=token' }))).toBe(false);
      expect(hasJwtAuth(request({}))).toBe(false);

      configOverrides.SECURITY_COOKIES_ENABLED = true;
      expect(hasJwtAuth(request({ cookie: 'access_token=token' }))).toBe(true);
      expect(hasJwtAuth(request({ cookie: 'other=token' }))).toBe(false);
    });
  });

  describe('hasBearerAuth', () => {
    const request = (authorization?: string) =>
      ({ headers: authorization ? { authorization } : {} }) as any;

    test('detects a bearer authorization header in any case', () => {
      expect(hasBearerAuth(request('Bearer token'))).toBe(true);
      expect(hasBearerAuth(request('bearer token'))).toBe(true);
    });

    test('ignores other or missing authorization headers', () => {
      expect(hasBearerAuth(request('Basic dXNlcjpwYXNz'))).toBe(false);
      expect(hasBearerAuth(request())).toBe(false);
    });
  });
});
