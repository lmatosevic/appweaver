import fastify from 'fastify';
import Wreck from '@hapi/wreck';
import {
  AuthSource,
  configOverrides,
  ErrorCode,
  OAuth2Error,
  SecurityStore
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { errorHandler } from '../../../errors/error-handler';
import { ProblemDetailsSchema } from '../../../errors';
import { AuthService } from '../../../security/auth-service';
import {
  AuthenticationResponse,
  ExchangeTokenRequest
} from '../../../security/auth-schema';
import { OAuth2Service } from '../../../security/oauth2/oauth2-service';
import {
  createOAuth2Plugin,
  OAuth2Config
} from '../../../security/oauth2/create-oauth2-plugin';
import { fetchAvatarFile } from '../../../security/oauth2/oauth2-util';
import { Server } from '../../../types/server';
import { UserInfo } from '@appweaver/data';
import { resetContext } from '@appweaver/testing';
import { requestValidation } from '../../../server/request-validation';

// The avatar download reads its configuration when the module is loaded, so it is replaced rather than reconfigured
jest.mock('../../../security/oauth2/oauth2-util', () => ({
  ...jest.requireActual('../../../security/oauth2/oauth2-util'),
  fetchAvatarFile: jest.fn().mockResolvedValue(undefined)
}));

const fetchAvatarFileMock = fetchAvatarFile as jest.Mock;

const REDIRECT_TO = 'https://app.example.com/login/handler';
// The cookie the start of the sign-in set in the browser, which the callback comes with
const STATE_COOKIE = { 'oauth2-redirect-state': 'oauth2state-token' };

const userInfo: UserInfo = {
  id: '42',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace'
};

const authUser = { id: 7, verifiedEmail: true };

let registerAuthUser: jest.Mock;
let findByUsername: jest.Mock;
let useOneTimeToken: jest.Mock;
let generateOneTimeToken: jest.Mock;
let requiresPasswordConfirmation: jest.Mock;
let checkEmailVerified: jest.Mock;
let tokenRequest: jest.Mock;

/** Creates a bare fastify instance with the same schema setup as `createServer`. */
function createTestServer(): Server {
  const server = fastify({
    ...requestValidation()
  }) as unknown as Server;

  server.addSchema(ProblemDetailsSchema);
  // The schemas of the exchange-token route an enabled provider registers
  server.addSchema(ExchangeTokenRequest);
  server.addSchema(AuthenticationResponse);
  server.setErrorHandler(errorHandler);

  return server;
}

/**
 * Registers the plugin on a bare fastify instance. Only the HTTP call to the provider's token endpoint is stubbed, so
 * the redirect, state handling and callback wiring all run for real.
 */
async function startServer(
  authSource: AuthSource,
  overrides: Partial<OAuth2Config> = {}
) {
  tokenRequest = jest.fn().mockResolvedValue({
    payload: {
      access_token: 'access-token-value',
      id_token: 'id.token.value',
      token_type: 'bearer'
    }
  });
  jest
    .spyOn(Wreck, 'defaults')
    .mockReturnValue({ post: tokenRequest } as unknown as typeof Wreck);

  const plugin = createOAuth2Plugin(authSource, {
    enabled: true,
    clientId: 'client-id',
    clientSecret: 'client-secret',
    scope: ['email'],
    extractUserInfo: async () => userInfo,
    ...overrides
  });

  const server = createTestServer();
  await server.register(plugin);
  await server.ready();

  return server;
}

beforeEach(() => {
  resetContext();
  configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS = ['app.example.com'];

  fetchAvatarFileMock.mockReset().mockResolvedValue(undefined);
  findByUsername = jest.fn().mockResolvedValue(authUser);
  registerAuthUser = jest.fn().mockResolvedValue(authUser);
  useOneTimeToken = jest.fn().mockResolvedValue({ redirectToUrl: REDIRECT_TO });
  requiresPasswordConfirmation = jest.fn().mockResolvedValue(false);
  checkEmailVerified = jest.fn().mockResolvedValue(undefined);
  generateOneTimeToken = jest
    .fn()
    .mockImplementation(async (purpose: string) => `${purpose}-token`);

  define({ findByUsername, registerAuthUser }, AuthService);
  define(
    { requiresPasswordConfirmation, checkEmailVerified, checkUser: jest.fn() },
    OAuth2Service
  );
  define({ generateOneTimeToken, useOneTimeToken }, SecurityStore);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('createOAuth2Plugin', () => {
  test('should skip registration entirely when the provider is disabled', async () => {
    const server = createTestServer();
    await server.register(
      createOAuth2Plugin(AuthSource.OAuth2Google, {
        enabled: false,
        scope: [],
        extractUserInfo: async () => userInfo
      })
    );
    await server.ready();

    expect(server[AuthSource.OAuth2Google]).toBeUndefined();
    expect(
      server.hasRoute({ method: 'POST', url: '/auth/exchange-token' })
    ).toBe(false);
    await server.close();
  });

  test('should register the exchange of its one-time tokens once with every provider', async () => {
    const both = createTestServer();
    for (const source of [AuthSource.OAuth2Google, AuthSource.OAuth2Github]) {
      both.register(
        createOAuth2Plugin(source, {
          enabled: true,
          clientId: 'client-id',
          clientSecret: 'client-secret',
          scope: [],
          extractUserInfo: async () => userInfo
        })
      );
    }
    await both.ready();

    expect(both.hasRoute({ method: 'POST', url: '/auth/exchange-token' })).toBe(
      true
    );
    await both.close();
  });

  test('should fail to register when the client credentials are missing', async () => {
    const server = createTestServer();
    server.register(
      createOAuth2Plugin(AuthSource.OAuth2Google, {
        enabled: true,
        clientId: 'client-id',
        scope: [],
        extractUserInfo: async () => userInfo
      })
    );

    await expect(server.ready()).rejects.toThrow(
      'Google OAuth2 configuration is missing'
    );
  });

  test('should resolve a lazy client secret only once the provider is enabled', async () => {
    const clientSecret = jest.fn().mockReturnValue('generated-secret');

    const disabled = fastify() as unknown as Server;
    await disabled.register(
      createOAuth2Plugin(AuthSource.OAuth2Google, {
        enabled: false,
        clientId: 'client-id',
        clientSecret,
        scope: [],
        extractUserInfo: async () => userInfo
      })
    );
    await disabled.ready();
    expect(clientSecret).not.toHaveBeenCalled();
    await disabled.close();

    const server = await startServer(AuthSource.OAuth2Google, { clientSecret });
    expect(clientSecret).toHaveBeenCalledTimes(1);
    await server.close();
  });

  test('should redirect to the provider and exchange the callback for a one-time token', async () => {
    const server = await startServer(AuthSource.OAuth2Google);

    const redirect = await server.inject({
      method: 'GET',
      url: `/auth/login/google?redirectToUrl=${encodeURIComponent(REDIRECT_TO)}`
    });

    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toContain(
      'https://accounts.google.com/o/oauth2/v2/auth'
    );
    expect(redirect.headers.location).toContain('state=oauth2state-token');

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      `${REDIRECT_TO}?token=authentication-token`
    );
    await server.close();
  });

  test('should bind the state to the browser that started the sign-in', async () => {
    const server = await startServer(AuthSource.OAuth2Google);

    const redirect = await server.inject({
      method: 'GET',
      url: `/auth/login/google?redirectToUrl=${encodeURIComponent(REDIRECT_TO)}`
    });
    expect(redirect.cookies).toContainEqual(
      expect.objectContaining({
        name: 'oauth2-redirect-state',
        value: 'oauth2state-token'
      })
    );

    // The callback URL of the sign-in of an attacker, opened by another browser (a login CSRF)
    const foreignCookies: Record<string, string>[] = [
      {},
      { 'oauth2-redirect-state': 'another-state' }
    ];
    for (const cookies of foreignCookies) {
      const callback = await server.inject({
        method: 'GET',
        url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
        cookies
      });

      expect(callback.statusCode).toBe(401);
      expect(callback.json().code).toBe(ErrorCode.AuthInvalidToken);
    }
    expect(useOneTimeToken).not.toHaveBeenCalled();
    expect(tokenRequest).not.toHaveBeenCalled();
    await server.close();
  });

  test('should answer a redirect URL to a host that is not allowed with a problem', async () => {
    const server = await startServer(AuthSource.OAuth2Google);

    const response = await server.inject({
      method: 'GET',
      url: `/auth/login/google?redirectToUrl=${encodeURIComponent('https://evil.example.com/x')}`
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: ErrorCode.AuthInvalidRedirectUrl,
      detail: "The URL hostname 'evil.example.com' is not allowed"
    });
    expect(generateOneTimeToken).not.toHaveBeenCalled();
    await server.close();
  });

  test('should reject a malformed redirect URL before contacting the provider', async () => {
    const server = await startServer(AuthSource.OAuth2Google);

    const response = await server.inject({
      method: 'GET',
      url: '/auth/login/google?redirectToUrl=not-a-url'
    });

    expect(response.statusCode).toBe(400);
    await server.close();
  });

  test('should add the configured parameters to the authorization request in snake case', async () => {
    const server = await startServer(AuthSource.OAuth2Google, {
      authorizationParams: { prompt: 'select_account', loginHint: 'ada' }
    });

    const redirect = await server.inject({
      method: 'GET',
      url: `/auth/login/google?redirectToUrl=${encodeURIComponent(REDIRECT_TO)}`
    });

    const location = new URL(redirect.headers.location as string);
    expect(location.searchParams.get('prompt')).toBe('select_account');
    expect(location.searchParams.get('login_hint')).toBe('ada');
    expect(location.searchParams.get('state')).toBe('oauth2state-token');
    await server.close();
  });

  test('should keep the form post response mode of Apple beside the configured parameters', async () => {
    const server = await startServer(AuthSource.OAuth2Apple, {
      scope: ['name', 'email'],
      authorizationParams: { locale: 'de_DE' }
    });

    const redirect = await server.inject({
      method: 'GET',
      url: `/auth/login/apple?redirectToUrl=${encodeURIComponent(REDIRECT_TO)}`
    });

    const location = new URL(redirect.headers.location as string);
    expect(location.searchParams.get('locale')).toBe('de_DE');
    expect(location.searchParams.get('response_mode')).toBe('form_post');
    await server.close();
  });

  test('should fail to register when an authorization parameter is one the flow sets', async () => {
    const server = createTestServer();
    server.register(
      createOAuth2Plugin(AuthSource.OAuth2Google, {
        enabled: true,
        clientId: 'client-id',
        clientSecret: 'client-secret',
        scope: [],
        authorizationParams: { redirectUri: 'https://evil.example.com' },
        extractUserInfo: async () => userInfo
      })
    );

    await expect(server.ready()).rejects.toThrow(
      "Google OAuth2 authorization parameter 'redirect_uri' is set by the flow and cannot be configured"
    );
  });

  test('should add the PKCE challenge to the authorization request when enabled', async () => {
    const server = await startServer(AuthSource.OAuth2X, { pkce: 'S256' });

    const redirect = await server.inject({
      method: 'GET',
      url: `/auth/login/x?redirectToUrl=${encodeURIComponent(REDIRECT_TO)}`
    });

    expect(redirect.headers.location).toContain('code_challenge_method=S256');
    expect(redirect.headers.location).toContain('code_challenge=');
    expect(redirect.cookies.map((cookie: any) => cookie.name)).toContain(
      'oauth2-code-verifier'
    );
    await server.close();
  });

  test('should accept a form encoded callback when the provider posts it', async () => {
    const extractUserInfo = jest.fn().mockResolvedValue(userInfo);
    const server = await startServer(AuthSource.OAuth2Apple, {
      formPostCallback: true,
      extractUserInfo
    });

    const callback = await server.inject({
      method: 'POST',
      url: '/auth/login/apple/callback',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        code: 'auth-code',
        state: 'oauth2state-token',
        user: '{"name":{"firstName":"Ada"}}'
      }).toString()
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      `${REDIRECT_TO}?token=authentication-token`
    );

    // Both the state and the code have to be read out of the form body.
    expect(useOneTimeToken).toHaveBeenCalledWith(
      'oauth2state-token',
      'oauth2state'
    );
    expect(tokenRequest.mock.calls[0][1].payload).toContain('code=auth-code');

    // The provider's response has to reach the extractor as the request body.
    const [accessToken, context] = extractUserInfo.mock.calls[0];
    expect(accessToken).toBe('access-token-value');
    expect(context.token.id_token).toBe('id.token.value');
    expect(context.request.body).toMatchObject({
      user: '{"name":{"firstName":"Ada"}}'
    });
    await server.close();
  });

  test('should register a new user with the avatar the provider already downloaded', async () => {
    findByUsername.mockResolvedValue(null);

    const avatarFile = {
      name: 'avatar-42.png',
      mimeType: 'image/png',
      size: 3,
      data: Buffer.from('png')
    };
    const server = await startServer(AuthSource.OAuth2Microsoft, {
      extractUserInfo: async () => ({ ...userInfo, avatarFile })
    });

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/microsoft/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.statusCode).toBe(302);
    expect(registerAuthUser).toHaveBeenCalledWith(
      AuthSource.OAuth2Microsoft,
      'ada@example.com',
      undefined,
      expect.objectContaining({ avatarFile }),
      { verifiedEmail: false }
    );
    await server.close();
  });

  // Providers such as Google only report a public avatar URL, so the image has to be downloaded here before the
  // registration callbacks can receive it as `avatarFile`
  test('should download the avatar from the URL the provider reported', async () => {
    findByUsername.mockResolvedValue(null);

    const avatarFile = {
      name: 'avatar-42.jpeg',
      mimeType: 'image/jpeg',
      size: 3,
      data: Buffer.from('jpg')
    };
    fetchAvatarFileMock.mockResolvedValue(avatarFile);

    const avatarUrl = 'https://lh3.googleusercontent.com/a/photo=s96-c';
    const server = await startServer(AuthSource.OAuth2Google, {
      extractUserInfo: async () => ({ ...userInfo, avatarUrl })
    });

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.statusCode).toBe(302);
    expect(fetchAvatarFileMock).toHaveBeenCalledWith(avatarUrl, '42');
    expect(registerAuthUser).toHaveBeenCalledWith(
      AuthSource.OAuth2Google,
      'ada@example.com',
      undefined,
      expect.objectContaining({ avatarUrl, avatarFile }),
      { verifiedEmail: false }
    );
    await server.close();
  });

  test('should carry the provider account and scope into the one-time token', async () => {
    const server = await startServer(AuthSource.OAuth2Google, {
      scope: ['profile', 'email']
    });

    await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(generateOneTimeToken).toHaveBeenLastCalledWith(
      'authentication',
      {
        authUserId: 7,
        authSource: AuthSource.OAuth2Google,
        providerAccountId: '42',
        scope: 'profile email',
        passwordRequired: false,
        emailVerified: false
      },
      expect.any(Number)
    );
    await server.close();
  });

  test('should flag the redirect when the account password has to be confirmed', async () => {
    requiresPasswordConfirmation.mockResolvedValue(true);
    const server = await startServer(AuthSource.OAuth2Google);

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.headers.location).toBe(
      `${REDIRECT_TO}?token=authentication-token&passwordRequired=true`
    );
    expect(generateOneTimeToken).toHaveBeenLastCalledWith(
      'authentication',
      expect.objectContaining({ passwordRequired: true }),
      expect.any(Number)
    );
    await server.close();
  });

  test('should never ask a newly registered user to confirm a password', async () => {
    findByUsername.mockResolvedValue(null);
    const server = await startServer(AuthSource.OAuth2Google);

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.headers.location).not.toContain('passwordRequired');
    expect(requiresPasswordConfirmation).not.toHaveBeenCalled();
    await server.close();
  });

  test('should admit an existing user whose email was never verified locally', async () => {
    // Ownership is proven by the password confirmation instead, so an unverified address is no longer a blocker
    findByUsername.mockResolvedValue({ id: 7, verifiedEmail: false });
    const server = await startServer(AuthSource.OAuth2Google);

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      `${REDIRECT_TO}?token=authentication-token`
    );
    await server.close();
  });

  test('should register a user with the address the provider verified as verified', async () => {
    findByUsername.mockResolvedValue(null);
    const server = await startServer(AuthSource.OAuth2Google, {
      extractUserInfo: async () => ({ ...userInfo, emailVerified: true })
    });

    await server.inject({
      method: 'GET',
      url: '/auth/login/google/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(registerAuthUser).toHaveBeenCalledWith(
      AuthSource.OAuth2Google,
      'ada@example.com',
      undefined,
      expect.any(Object),
      { verifiedEmail: true }
    );
    expect(checkEmailVerified).not.toHaveBeenCalled();
    await server.close();
  });

  test('should refuse to link an existing user by an address the provider did not verify', async () => {
    checkEmailVerified.mockRejectedValue(
      new OAuth2Error(
        ErrorCode.OAuth2EmailUnverified,
        'The provider has not verified the email address of this account',
        { provider: AuthSource.OAuth2Microsoft }
      )
    );
    const server = await startServer(AuthSource.OAuth2Microsoft);

    const callback = await server.inject({
      method: 'GET',
      url: '/auth/login/microsoft/callback?code=auth-code&state=oauth2state-token',
      cookies: STATE_COOKIE
    });

    expect(callback.statusCode).toBe(403);
    expect(callback.json()).toMatchObject({ code: 'OAUTH2_EMAIL_UNVERIFIED' });
    expect(checkEmailVerified).toHaveBeenCalledWith(
      authUser,
      AuthSource.OAuth2Microsoft,
      userInfo
    );
    expect(generateOneTimeToken).not.toHaveBeenCalledWith(
      'authentication',
      expect.anything(),
      expect.anything()
    );
    await server.close();
  });
});
