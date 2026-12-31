import { createHash } from 'node:crypto';
import fastifyJwt from '@fastify/jwt';
import {
  AuthError,
  AuthScope,
  AuthSource,
  configOverrides,
  createLogger,
  ErrorCode,
  Memory,
  SecurityStore,
  TemplateEngine
} from '@appweaver/common';
import { define, LocaleService } from '@appweaver/core';
import { InMemory, MemorySecurityStore } from '@appweaver/core/drivers';
import {
  createPageClient,
  PageTestClient,
  resetContext
} from '@appweaver/testing';
import { AuthService, Server, TwoFactorService } from '@appweaver/web';
import { startMcpApp, user } from '../fixtures/mcp-app';

const logger = createLogger('mcp');
const webLogger = createLogger('security');
const verifier = 'v'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const redirectUri = 'http://localhost:3333/callback';

describe('oauth-routes', () => {
  let server: Server;
  let browser: PageTestClient;
  let authService: Record<string, jest.Mock>;
  let twoFactorService: Record<string, jest.Mock>;

  const sign = (
    scope: AuthScope,
    sub: number = 1,
    aud: string | undefined = 'http://api.test/mcp'
  ) => server.jwt.sign({ scope, sub, source: AuthSource.OAuth2Google, aud });

  const start = async (providers = [AuthSource.OAuth2Google]) => {
    const app = await startMcpApp(undefined, (instance) => {
      instance.register(fastifyJwt, { secret: 'jwt-secret' });
      for (const provider of providers) {
        instance.decorate(provider, {});
      }
    });
    server = app.server;
    browser = createPageClient((request) => server.inject(request));
    return app;
  };

  const register = async () =>
    (
      await server.inject({
        method: 'POST',
        url: '/oauth/register',
        payload: { redirect_uris: [redirectUri], client_name: 'Agent' }
      })
    ).json().client_id as string;

  const authorize = (params: Record<string, string>) =>
    browser.get(`/oauth/authorize?${new URLSearchParams(params)}`);

  const authorizeParams = (clientId: string) => ({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: 'http://api.test/mcp'
  });

  /** Goes back from the provider to the callback of the sign-in, with the query the provider adds. */
  const callbackOf = async (clientId: string, query = '') => {
    const page = (await authorize(authorizeParams(clientId))).body;
    const href = /href="([^"]+)"/.exec(page)![1].replaceAll('&amp;', '&');
    const callback = new URL(
      new URL(href, 'http://api.test').searchParams.get('redirectToUrl')!
    );
    return browser.get(
      `${callback.pathname}${callback.search}&token=ott${query}`
    );
  };

  /** Runs the flow up to the redirect back to the client, returning its URL. */
  const signIn = async (clientId: string) => {
    authService.exchangeToken.mockResolvedValue({
      accessToken: sign(AuthScope.Auth)
    });
    const response = await callbackOf(clientId);
    return new URL(response.headers.location as string);
  };

  const location = (response: { headers: Record<string, unknown> }) =>
    new URL(response.headers.location as string).searchParams;

  const token = (payload: Record<string, string>) =>
    server.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(payload).toString()
    });

  beforeEach(() => {
    resetContext();
    configOverrides.MCP_OAUTH2_ENABLED = true;
    configOverrides.APP_HOSTNAME = 'http://api.test';
    configOverrides.SECURITY_JWT_SECRET = 'jwt-secret';
    define(new InMemory(), Memory);
    define(new MemorySecurityStore(), SecurityStore);
    authService = {
      exchangeToken: jest.fn(),
      login: jest.fn(),
      findById: jest.fn(async (id) => ({ ...user, id })),
      authorize: jest.fn(),
      generateAuthTokens: jest.fn(async () => ({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresIn: 3600
      })),
      refreshTokens: jest.fn(async () => ({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresIn: 3600
      }))
    };
    define(authService, AuthService);
    twoFactorService = {
      sendChallenge: jest.fn(async (_, { method }) => ({
        challengeId: `challenge-${method ?? 'Email'}`,
        method: method ?? 'Email',
        destination: method && method !== 'Email' ? null : 'u***@test.com',
        methods: ['Email', 'Totp']
      })),
      verifyChallenge: jest.fn(async () => ({ token: 'two-factor-token' }))
    };
    define(twoFactorService, TwoFactorService);
    define(new LocaleService(), LocaleService);
    jest.spyOn(logger, 'info').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(webLogger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await server?.close();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('registerOAuthRoutes', () => {
    test('publishes the metadata of the resource and of the authorization server', async () => {
      await start();

      for (const url of [
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/mcp'
      ]) {
        expect((await server.inject({ url })).json()).toMatchObject({
          resource: 'http://api.test/mcp',
          authorization_servers: ['http://api.test']
        });
      }
      expect(
        (
          await server.inject({
            url: '/.well-known/oauth-authorization-server'
          })
        ).json()
      ).toMatchObject({
        issuer: 'http://api.test',
        token_endpoint: 'http://api.test/oauth/token'
      });
    });

    test('challenges an unauthenticated MCP request with the resource metadata', async () => {
      await start();

      const response = await server.inject({
        method: 'POST',
        url: '/mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'ping' }
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe(
        'Bearer resource_metadata="http://api.test/.well-known/oauth-protected-resource/mcp"'
      );
    });

    test('registers nothing while disabled', async () => {
      configOverrides.MCP_OAUTH2_ENABLED = false;
      await start();

      const response = await server.inject({
        method: 'POST',
        url: '/mcp',
        payload: { jsonrpc: '2.0', id: 1, method: 'ping' }
      });

      expect(response.headers['www-authenticate']).toBeUndefined();
      expect(
        (
          await server.inject({
            url: '/.well-known/oauth-authorization-server'
          })
        ).statusCode
      ).toBe(404);
    });

    test('signs a user in with a provider and issues their tokens for the code', async () => {
      await start();
      const clientId = await register();

      const back = await signIn(clientId);
      expect(back.origin + back.pathname).toBe(redirectUri);
      expect(back.searchParams.get('state')).toBe('xyz');
      expect(back.searchParams.get('iss')).toBe('http://api.test');
      expect(authService.exchangeToken).toHaveBeenCalledWith('ott');

      const exchange = {
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier
      };
      const response = await token(exchange);

      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual({
        access_token: 'access',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'refresh'
      });
      expect(authService.generateAuthTokens).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        AuthScope.Auth,
        AuthSource.OAuth2Google,
        'http://api.test/mcp',
        // The user agent of the client, labelling its session
        'lightMyRequest'
      );
      // A code is used once
      expect((await token(exchange)).json()).toMatchObject({
        error: 'invalid_grant'
      });
    });

    test('rejects the code of a user disabled since', async () => {
      await start();
      const clientId = await register();
      const back = await signIn(clientId);
      authService.findById.mockResolvedValueOnce({ ...user, enabled: false });

      const response = await token({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier
      });

      expect(response.json()).toEqual({
        error: 'invalid_grant',
        error_description: 'The user does not exist or is disabled'
      });
      expect(authService.generateAuthTokens).not.toHaveBeenCalled();
    });

    test('rejects a code of another client, redirect URI or verifier', async () => {
      await start();
      const clientId = await register();

      for (const wrong of [
        { client_id: 'other' },
        { redirect_uri: 'http://localhost/other' },
        { code_verifier: 'w'.repeat(64) }
      ]) {
        const back = await signIn(clientId);
        const response = await token({
          grant_type: 'authorization_code',
          code: back.searchParams.get('code')!,
          client_id: clientId,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          ...wrong
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().error).toBe('invalid_grant');
      }
    });

    test('refreshes the tokens of a user not logged out since', async () => {
      await start();

      const response = await token({
        grant_type: 'refresh_token',
        refresh_token: sign(AuthScope.Refresh, 3)
      });

      expect(response.json()).toMatchObject({ access_token: 'access' });
      expect(authService.authorize).toHaveBeenCalledWith(
        expect.objectContaining({ id: 3 }),
        '/auth/refresh',
        {},
        expect.objectContaining({ scope: AuthScope.Refresh, aud: undefined })
      );
      expect(authService.refreshTokens).toHaveBeenCalledWith(
        expect.objectContaining({ id: 3 }),
        expect.objectContaining({
          scope: AuthScope.Refresh,
          aud: 'http://api.test/mcp'
        })
      );
      expect(authService.generateAuthTokens).not.toHaveBeenCalled();
    });

    test('rejects the refresh token of a login', async () => {
      await start();

      const response = await token({
        grant_type: 'refresh_token',
        refresh_token: sign(AuthScope.Refresh, 1, 'http://api.test/other')
      });

      expect(response.json()).toEqual({
        error: 'invalid_grant',
        error_description: 'The refresh token is not of http://api.test/mcp'
      });
      expect(authService.refreshTokens).not.toHaveBeenCalled();
    });

    test('uses a refresh token once, rejecting a replayed one', async () => {
      await start();
      const refreshToken = sign(AuthScope.Refresh);
      authService.refreshTokens
        .mockResolvedValueOnce({ accessToken: 'access', expiresIn: 3600 })
        .mockRejectedValueOnce(
          new AuthError(ErrorCode.AuthRefreshTokenReused, 'Used already')
        );
      const refresh = () =>
        token({ grant_type: 'refresh_token', refresh_token: refreshToken });

      expect((await refresh()).statusCode).toBe(200);
      const replayed = await refresh();

      expect(replayed.statusCode).toBe(400);
      expect(replayed.json()).toEqual({
        error: 'invalid_grant',
        error_description: 'The refresh token was revoked'
      });
    });

    test('asks a user who has to pass 2FA now to sign in again', async () => {
      await start();
      authService.refreshTokens.mockResolvedValueOnce({
        accessToken: 'access',
        twoFactorMethods: ['Email']
      });

      const response = await token({
        grant_type: 'refresh_token',
        refresh_token: sign(AuthScope.Refresh)
      });

      expect(response.json()).toMatchObject({ error: 'invalid_grant' });
    });

    test('fails on an error of another module than auth', async () => {
      await start();
      authService.refreshTokens.mockRejectedValueOnce(new Error('Down'));

      const response = await token({
        grant_type: 'refresh_token',
        refresh_token: sign(AuthScope.Refresh)
      });

      expect(response.statusCode).toBe(500);
    });

    test('rejects an invalid, a revoked or an access token as refresh token, and other grants', async () => {
      await start();
      const error = async (payload: Record<string, string>) =>
        (await token(payload)).json();

      await expect(
        error({ grant_type: 'refresh_token', refresh_token: 'nope' })
      ).resolves.toMatchObject({ error: 'invalid_grant' });
      await expect(
        error({
          grant_type: 'refresh_token',
          refresh_token: sign(AuthScope.Auth)
        })
      ).resolves.toEqual({
        error: 'invalid_grant',
        error_description: 'Not a refresh token'
      });
      authService.authorize.mockImplementationOnce(() => {
        throw new AuthError(ErrorCode.AuthUnauthorized, 'Logged out');
      });
      await expect(
        error({
          grant_type: 'refresh_token',
          refresh_token: sign(AuthScope.Refresh)
        })
      ).resolves.toMatchObject({
        error_description: 'The refresh token was revoked'
      });
      authService.findById.mockResolvedValueOnce({ ...user, enabled: false });
      await expect(
        error({
          grant_type: 'refresh_token',
          refresh_token: sign(AuthScope.Refresh)
        })
      ).resolves.toMatchObject({
        error_description: 'The user does not exist or is disabled'
      });
      await expect(error({ grant_type: 'password' })).resolves.toMatchObject({
        error: 'unsupported_grant_type'
      });
      await expect(error({})).resolves.toMatchObject({
        error: 'unsupported_grant_type'
      });
    });

    test('answers no refresh token and refuses the refresh grant without refresh tokens', async () => {
      configOverrides.SECURITY_JWT_REFRESH_ENABLED = false;
      authService.generateAuthTokens.mockResolvedValueOnce({
        accessToken: 'access',
        refreshToken: '',
        expiresIn: 3600
      });
      await start();
      const registration = await server.inject({
        method: 'POST',
        url: '/oauth/register',
        payload: { redirect_uris: [redirectUri] }
      });
      expect(registration.json().grant_types).toEqual(['authorization_code']);
      const clientId = registration.json().client_id;

      const back = await signIn(clientId);
      const response = await token({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier
      });

      expect(response.json()).toEqual({
        access_token: 'access',
        token_type: 'Bearer',
        expires_in: 3600
      });
      const refreshed = await token({
        grant_type: 'refresh_token',
        refresh_token: sign(AuthScope.Refresh)
      });
      expect(refreshed.json()).toEqual({
        error: 'unsupported_grant_type',
        error_description: 'Only the authorization_code grant is supported'
      });
      expect(authService.refreshTokens).not.toHaveBeenCalled();
    });

    test('registers only clients of HTTPS or loopback redirect URIs', async () => {
      await start();

      for (const redirect_uris of [
        undefined,
        [],
        ['http://agent.test/cb'],
        Array(11).fill(redirectUri)
      ]) {
        const response = await server.inject({
          method: 'POST',
          url: '/oauth/register',
          payload: { redirect_uris }
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().error).toBe('invalid_redirect_uri');
      }
      const response = await server.inject({
        method: 'POST',
        url: '/oauth/register',
        payload: { redirect_uris: ['https://agent.test/cb'] }
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).not.toHaveProperty('client_name');
    });

    test('never redirects to an unknown client or redirect URI', async () => {
      await start();
      const clientId = await register();

      for (const params of [
        { ...authorizeParams(clientId), client_id: 'unknown' },
        { ...authorizeParams(clientId), redirect_uri: 'https://evil.test' }
      ]) {
        const response = await authorize(params);
        expect(response.statusCode).toBe(400);
        expect(response.body).toContain(
          'The client is unknown, or its redirect URI is not registered.'
        );
      }
    });

    test('redirects the errors of an authorization request to the client', async () => {
      await start();
      const clientId = await register();
      const error = async (params: Record<string, string>) =>
        new URL(
          (await authorize({ ...authorizeParams(clientId), ...params })).headers
            .location as string
        ).searchParams.get('error');

      await expect(error({ response_type: 'token' })).resolves.toBe(
        'unsupported_response_type'
      );
      await expect(error({ code_challenge_method: 'plain' })).resolves.toBe(
        'invalid_request'
      );
      await expect(error({ resource: 'https://other.test/mcp' })).resolves.toBe(
        'invalid_target'
      );
    });

    test('tells the client when no provider nor the password signs its users in', async () => {
      configOverrides.MCP_OAUTH2_PROVIDERS = ['github'];
      await start();
      const clientId = await register();

      const response = await authorize(authorizeParams(clientId));

      expect(location(response).get('error')).toBe('temporarily_unavailable');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('No OAuth2 provider')
      );
    });

    test('asks the user to sign in for the named client with a provider', async () => {
      await start([AuthSource.OAuth2Google, AuthSource.OAuth2Github]);
      const clientId = await register();

      const response = await authorize(authorizeParams(clientId));

      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(
        'Agent of localhost:3333 asks to act as you'
      );
      expect(response.body).toContain('/auth/login/google?redirectToUrl=');
      expect(response.body).toContain('Continue with Google</a>');
      expect(response.body).toContain('Continue with GitHub</a>');
    });

    test('names a client that gave no name', async () => {
      await start();
      const clientId = (
        await server.inject({
          method: 'POST',
          url: '/oauth/register',
          payload: { redirect_uris: [redirectUri] }
        })
      ).json().client_id as string;

      const response = await authorize(authorizeParams(clientId));

      expect(response.body).toContain(
        'An MCP client of localhost:3333 asks to act as you'
      );
    });

    test('offers only the providers of the config', async () => {
      configOverrides.MCP_OAUTH2_PROVIDERS = ['github'];
      await start([AuthSource.OAuth2Google, AuthSource.OAuth2Github]);
      const clientId = await register();

      const response = await authorize(authorizeParams(clientId));

      expect(response.body).toContain('Continue with GitHub</a>');
      expect(response.body).not.toContain('Continue with Google</a>');
    });

    test('redirects a failed sign-in to the client', async () => {
      await start();
      const clientId = await register();

      authService.exchangeToken.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthUnauthorized, 'Disabled')
      );
      expect(
        Object.fromEntries(location(await callbackOf(clientId)))
      ).toMatchObject({
        error: 'access_denied',
        error_description: 'Disabled',
        state: 'xyz'
      });
    });

    test('sends a user who has to enrol a 2FA method back to the client', async () => {
      await start();
      const clientId = await register();
      authService.exchangeToken.mockResolvedValueOnce({
        accessToken: sign(AuthScope.Enroll)
      });

      expect(
        Object.fromEntries(location(await callbackOf(clientId)))
      ).toMatchObject({
        error: 'access_denied',
        error_description:
          'The user must enable a two-factor authentication method first'
      });
    });

    test('issues the code of a user who passed the 2FA of the sign-in', async () => {
      await start();
      const clientId = await register();
      authService.exchangeToken.mockResolvedValueOnce({
        accessToken: sign(AuthScope.TwoFactor)
      });

      const page = await callbackOf(clientId);
      expect(page.body).toContain('Two-factor authentication');
      authService.exchangeToken.mockResolvedValueOnce({
        accessToken: sign(AuthScope.Auth)
      });
      const back = await browser.submit(page, { code: '123456' });

      expect(twoFactorService.verifyChallenge).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        'challenge-Email',
        '123456'
      );
      expect(location(back).get('code')).toBeTruthy();
    });

    test('refuses the users the forms would ask, without the forms', async () => {
      configOverrides.MCP_OAUTH2_FORMS_ENABLED = false;
      configOverrides.MCP_OAUTH2_PASSWORD_ENABLED = true;
      await start();
      const clientId = await register();

      const page = await authorize(authorizeParams(clientId));
      expect(page.body).not.toContain('name="password"');
      expect(webLogger.warn).toHaveBeenCalledWith(
        { flow: 'mcp' },
        expect.stringContaining('The password form of the sign-in is left out')
      );

      authService.exchangeToken.mockResolvedValueOnce({
        accessToken: sign(AuthScope.TwoFactor)
      });
      const twoFactor = await callbackOf(clientId);
      expect(Object.fromEntries(location(twoFactor))).toMatchObject({
        error: 'access_denied',
        error_description: 'The user must pass the two-factor authentication'
      });
      expect(twoFactorService.sendChallenge).not.toHaveBeenCalled();
    });

    test('signs a user in with the password form beside the providers', async () => {
      configOverrides.MCP_OAUTH2_PASSWORD_ENABLED = true;
      await start();
      const clientId = await register();

      const page = await authorize(authorizeParams(clientId));
      expect(page.body).toContain('Continue with Google</a>');
      expect(page.body).toContain('name="username" autocomplete="username"');

      authService.login.mockResolvedValueOnce({
        accessToken: sign(AuthScope.Auth)
      });
      const back = await browser.submit(page, {
        username: 'user@test.com',
        password: 'secret'
      });

      expect(authService.login).toHaveBeenCalledWith('user@test.com', 'secret');
      expect(Object.fromEntries(location(back))).toMatchObject({
        state: 'xyz',
        code: expect.any(String)
      });
    });

    test('offers the password form alone without providers', async () => {
      configOverrides.MCP_OAUTH2_PASSWORD_ENABLED = true;
      await start([]);
      const clientId = await register();

      const page = await authorize(authorizeParams(clientId));

      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain('Continue with');
      expect(page.body).toContain('name="password"');
    });

    test('leaves the forms of the sign-in to the pages of the application, when it serves them', async () => {
      const routes: string[] = [];
      const app = await startMcpApp(undefined, (instance) => {
        instance.register(fastifyJwt, { secret: 'jwt-secret' });
        instance.post('/auth/sign-in', async () => 'pages');
        instance.addHook('onRoute', (route) => {
          routes.push(`${String(route.method)} ${route.url}`);
        });
      });
      server = app.server;

      expect(routes).toContain('GET /oauth/authorize');
      expect(routes).not.toContain('POST /auth/sign-in');
      expect(routes).not.toContain('GET /auth/sign-in/callback');
    });

    test('renders the template of the sign-in page when the application has one', async () => {
      const render = jest.fn(
        async (_: string, data: any) => `custom ${data.message}`
      );
      define(
        {
          hasTemplate: async (name: string) => name === 'auth/sign-in.html',
          render
        },
        TemplateEngine
      );
      await start();
      const clientId = await register();

      const response = await browser.get(
        `/oauth/authorize?${new URLSearchParams(authorizeParams(clientId))}`,
        { 'accept-language': 'de-AT,de;q=0.9' }
      );

      expect(response.body).toBe(
        'custom Agent of localhost:3333 asks to act as you.'
      );
      expect(render).toHaveBeenCalledWith(
        'auth/sign-in.html',
        expect.objectContaining({
          providers: [
            expect.objectContaining({ name: 'google', label: 'Google' })
          ]
        }),
        { locale: 'de-AT' }
      );
    });
  });
});
