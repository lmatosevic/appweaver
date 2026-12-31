import fastify from 'fastify';
import { AuthScope, configOverrides } from '@appweaver/common';
import {
  acceptCookieToken,
  clearAuthCookies,
  cookieToken,
  isAuthTokens,
  requestToken,
  setAuthCookies,
  validateAuthCookies,
  wantsAuthCookies
} from '../../../security/jwt/jwt-cookies';

describe('jwt-cookies', () => {
  const request = (
    headers: Record<string, string> = {},
    { method = 'GET', url = '/me' } = {}
  ) => ({ headers, method, routeOptions: { url } }) as any;

  /** A reply keeping the headers set on it. */
  const reply = () => {
    const headers: Record<string, unknown> = {};
    return {
      headers,
      header: (name: string, value: unknown) => {
        headers[name] = value;
      }
    } as any;
  };

  const tokens = {
    accessToken: 'access',
    refreshToken: 'refresh',
    expiresIn: 900,
    refreshExpiresIn: 3600
  };

  beforeEach(() => {
    configOverrides.SECURITY_COOKIES_ENABLED = true;
  });

  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('validateAuthCookies', () => {
    test('accepts the cookies a browser keeps', () => {
      expect(() => validateAuthCookies()).not.toThrow();

      configOverrides.SECURITY_COOKIES_SAME_SITE = 'none';
      configOverrides.APP_HOSTNAME = 'https://api.test';
      expect(() => validateAuthCookies()).not.toThrow();
    });

    test('refuses SameSite=None without HTTPS, unless the cookies are disabled', () => {
      configOverrides.SECURITY_COOKIES_SAME_SITE = 'none';
      configOverrides.APP_HOSTNAME = 'http://api.test';

      expect(() => validateAuthCookies()).toThrow(
        expect.objectContaining({ code: 'CONFIGURATION_INVALID' })
      );

      configOverrides.SECURITY_COOKIES_ENABLED = false;
      expect(() => validateAuthCookies()).not.toThrow();
    });
  });

  describe('cookieToken', () => {
    const cookie = 'a=1; access_token=access; refresh_token=refresh; empty=';

    test('reads the access token, and the refresh token on the refresh route', () => {
      expect(cookieToken(request({ cookie }))).toBe('access');
      expect(cookieToken(request({ cookie }, { url: '/auth/refresh' }))).toBe(
        'refresh'
      );
    });

    test('reads nothing without the cookie, or while the cookies are disabled', () => {
      expect(cookieToken(request())).toBeUndefined();
      expect(cookieToken(request({ cookie: 'access_token=' }))).toBeUndefined();
      expect(
        cookieToken(request({ cookie: 'refresh_token=refresh; broken' }))
      ).toBeUndefined();

      configOverrides.SECURITY_COOKIES_ENABLED = false;
      expect(cookieToken(request({ cookie }))).toBeUndefined();
    });

    test('reads nothing of a request with credentials of its own', () => {
      for (const authorization of ['Bearer token', 'Basic dTpw']) {
        expect(cookieToken(request({ cookie, authorization }))).toBeUndefined();
      }
    });

    test('tells the refresh route of a route prefix written without its slashes', () => {
      configOverrides.SECURITY_ROUTE_PREFIX = 'auth/';

      expect(cookieToken(request({ cookie }, { url: '/auth/refresh' }))).toBe(
        'refresh'
      );
    });

    test('reads the cookies of an application on HTTPS by their prefixed names', () => {
      configOverrides.APP_HOSTNAME = 'https://api.test';
      const secure =
        '__Host-access_token=host; __Secure-access_token=domain; __Host-refresh_token=refresh; ' +
        '__Secure-refresh_token=shared; access_token=plain';

      expect(cookieToken(request({ cookie: secure }))).toBe('host');
      expect(
        cookieToken(request({ cookie: secure }, { url: '/auth/refresh' }))
      ).toBe('refresh');

      configOverrides.SECURITY_COOKIES_DOMAIN = 'api.test';
      expect(cookieToken(request({ cookie: secure }))).toBe('domain');
      expect(
        cookieToken(request({ cookie: secure }, { url: '/auth/refresh' }))
      ).toBe('shared');
    });
  });

  describe('requestToken', () => {
    test('prefers the bearer token to the cookie', () => {
      const cookie = 'access_token=access';

      expect(
        requestToken(request({ authorization: 'Bearer token', cookie }))
      ).toBe('token');
      expect(requestToken(request({ cookie }))).toBe('access');
      expect(requestToken(request())).toBeUndefined();
    });

    test('reads no token of a malformed bearer header, nor the cookie in its place', () => {
      const cookie = 'access_token=access';

      for (const authorization of ['Bearer a b', 'Bearer', 'bearertoken']) {
        expect(
          requestToken(request({ authorization, cookie }))
        ).toBeUndefined();
      }
    });
  });

  describe('acceptCookieToken', () => {
    const payload = (data = {}) =>
      ({ scope: AuthScope.Auth, csrf: 'csrf-token', ...data }) as any;
    const refused = expect.objectContaining({ code: 'AUTH_CSRF_INVALID' });

    test('accepts a reading request without the CSRF token', () => {
      for (const method of ['GET', 'HEAD', 'OPTIONS']) {
        expect(() =>
          acceptCookieToken(request({}, { method }), payload())
        ).not.toThrow();
      }
    });

    test('accepts a changing request with the CSRF token of its tokens, in either header', () => {
      for (const name of ['x-csrf-token', 'x-xsrf-token']) {
        expect(() =>
          acceptCookieToken(
            request({ [name]: 'csrf-token' }, { method: 'POST' }),
            payload()
          )
        ).not.toThrow();
      }
    });

    test('refuses a changing request without the CSRF token of its tokens', () => {
      const cases: [Record<string, string>, object][] = [
        [{}, payload()],
        [{ 'x-csrf-token': 'csrf-other' }, payload()],
        [{ 'x-csrf-token': 'csrf' }, payload()],
        // A token issued without the cookies has no CSRF token to send
        [{ 'x-csrf-token': '' }, payload({ csrf: undefined })],
        [{}, payload({ csrf: undefined })]
      ];

      for (const [headers, data] of cases) {
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          expect(() =>
            acceptCookieToken(request(headers, { method }), data as any)
          ).toThrow(refused);
        }
      }
    });

    test('accepts the refresh token without the CSRF token', () => {
      expect(() =>
        acceptCookieToken(
          request({}, { method: 'POST', url: '/auth/refresh' }),
          payload({ scope: AuthScope.Refresh })
        )
      ).not.toThrow();
    });
  });

  describe('wantsAuthCookies', () => {
    test('sets the cookies for a request asking for them', () => {
      expect(wantsAuthCookies(request({ 'x-auth-cookies': 'true' }))).toBe(
        true
      );
      expect(wantsAuthCookies(request({ 'x-auth-cookies': '1' }))).toBe(true);
      expect(wantsAuthCookies(request({ 'x-auth-cookies': 'false' }))).toBe(
        false
      );
      expect(wantsAuthCookies(request())).toBe(false);
    });

    test('sets the cookies for a request authenticated by one', () => {
      const authenticated = request();
      acceptCookieToken(authenticated, { scope: AuthScope.Auth } as any);

      expect(wantsAuthCookies(authenticated)).toBe(true);
    });

    test('sets no cookie while the cookies are disabled', () => {
      configOverrides.SECURITY_COOKIES_ENABLED = false;

      expect(wantsAuthCookies(request({ 'x-auth-cookies': 'true' }))).toBe(
        false
      );
    });
  });

  describe('setAuthCookies', () => {
    test('sets the tokens out of the reach of scripts, and the CSRF token within it', () => {
      const response = reply();

      setAuthCookies(response, tokens, 'csrf-token');

      expect(response.headers['set-cookie']).toEqual([
        'access_token=access; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax',
        'refresh_token=refresh; Path=/auth/refresh; Max-Age=3600; HttpOnly; SameSite=Lax',
        'XSRF-TOKEN=csrf-token; Path=/; Max-Age=3600; SameSite=Lax'
      ]);
      // For a script of another origin, which reads no cookie of the API
      expect(response.headers['x-csrf-token']).toBe('csrf-token');
    });

    test('sets no cookie of a refresh token there is none of, the others living as long as the access token', () => {
      const response = reply();

      setAuthCookies(
        response,
        { ...tokens, refreshToken: '', refreshExpiresIn: 0 },
        'csrf-token'
      );

      expect(response.headers['set-cookie']).toEqual([
        'access_token=access; Path=/; Max-Age=900; HttpOnly; SameSite=Lax',
        'XSRF-TOKEN=csrf-token; Path=/; Max-Age=900; SameSite=Lax'
      ]);
    });

    test('adds its cookies to the ones a route set, each of them once', async () => {
      const server = fastify();
      server.get('/', (_request, response) => {
        response.header('set-cookie', ['a=1', 'b=2']);
        setAuthCookies(response, tokens, 'csrf-token');
        clearAuthCookies(response);
        return response.send();
      });

      const response = await server.inject('/');

      const cookies = [response.headers['set-cookie']].flat();
      expect(cookies).toHaveLength(8);
      expect(cookies.slice(0, 3)).toEqual([
        'a=1',
        'b=2',
        'access_token=access; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax'
      ]);
      await server.close();
    });

    test('binds the cookies of an application on HTTPS to its host alone, which takes them on every path', () => {
      configOverrides.APP_HOSTNAME = 'https://example.com/api/';
      configOverrides.SECURITY_COOKIES_SAME_SITE = 'none';
      const response = reply();

      setAuthCookies(response, tokens, 'csrf-token');

      expect(response.headers['set-cookie']).toEqual([
        '__Host-access_token=access; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=None',
        '__Host-refresh_token=refresh; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=None',
        'XSRF-TOKEN=csrf-token; Path=/; Max-Age=3600; Secure; SameSite=None'
      ]);
    });

    test('sends the refresh token to the refresh route alone, under the path the application is served at', () => {
      configOverrides.APP_HOSTNAME = 'http://example.com/api/';
      configOverrides.SECURITY_ROUTE_PREFIX = 'auth';
      const response = reply();

      setAuthCookies(response, tokens, 'csrf-token');

      expect(response.headers['set-cookie'][1]).toBe(
        'refresh_token=refresh; Path=/api/auth/refresh; Max-Age=3600; HttpOnly; SameSite=Lax'
      );
    });

    test('sends the cookies to the configured domain', () => {
      configOverrides.APP_HOSTNAME = 'https://api.example.com';
      configOverrides.SECURITY_COOKIES_DOMAIN = 'example.com';
      configOverrides.SECURITY_COOKIES_SAME_SITE = 'strict';
      const response = reply();

      setAuthCookies(response, tokens, 'csrf-token');

      expect(response.headers['set-cookie'].slice(0, 2)).toEqual([
        '__Secure-access_token=access; Path=/; Max-Age=3600; Domain=example.com; HttpOnly; Secure; SameSite=Strict',
        '__Secure-refresh_token=refresh; Path=/auth/refresh; Max-Age=3600; Domain=example.com; HttpOnly; Secure; SameSite=Strict'
      ]);
    });

    test('serves the refresh route at the root for a hostname that is no URL', () => {
      configOverrides.APP_HOSTNAME = 'localhost';
      const response = reply();

      setAuthCookies(response, tokens, 'csrf-token');

      expect(response.headers['set-cookie'][1]).toContain(
        'Path=/auth/refresh;'
      );
    });
  });

  describe('clearAuthCookies', () => {
    test('expires the cookies of the tokens', () => {
      const response = reply();

      clearAuthCookies(response);

      expect(response.headers['set-cookie']).toEqual([
        'access_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax',
        'refresh_token=; Path=/auth/refresh; Max-Age=0; HttpOnly; SameSite=Lax',
        'XSRF-TOKEN=; Path=/; Max-Age=0; SameSite=Lax'
      ]);
    });

    test('sets nothing while the cookies are disabled', () => {
      configOverrides.SECURITY_COOKIES_ENABLED = false;
      const response = reply();

      clearAuthCookies(response);

      expect(response.headers['set-cookie']).toBeUndefined();
    });
  });

  describe('isAuthTokens', () => {
    test('tells the tokens of a sign-in from any other body', () => {
      expect(isAuthTokens(tokens)).toBe(true);
      expect(isAuthTokens({ ...tokens, deviceToken: 'device' })).toBe(true);

      for (const body of [
        null,
        'tokens',
        { ...tokens, accessToken: '' },
        { ...tokens, accessToken: 1 },
        { ...tokens, refreshToken: undefined },
        { ...tokens, refreshExpiresIn: '3600' },
        { access_token: 'access' }
      ]) {
        expect(isAuthTokens(body)).toBe(false);
      }
    });
  });
});
