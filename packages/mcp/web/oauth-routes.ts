import { FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import {
  AuthScope,
  AuthSource,
  createLogger,
  isAppweaverError,
  ROUTE,
  SecurityStore
} from '@appweaver/common';
import { define, inject, LocaleService } from '@appweaver/core';
import {
  AuthService,
  AuthTokens,
  JwtPayload,
  registerSignInFlow,
  registerSignInRoutes,
  requestLocale,
  sendAuthPage,
  Server,
  signInMethods,
  startSignIn,
  verifyCodeChallenge
} from '@appweaver/web';
import { jwtConfig, securityConfig } from '@appweaver/web/config';
import { mcpConfig, mcpOAuth2Config } from '../config';
import {
  authorizationServerMetadata,
  createClientId,
  isAllowedRedirectUri,
  mcpResource,
  oauthIssuer,
  readClientId,
  resourceMetadata,
  routePath,
  supportedGrantTypes
} from '../oauth/oauth-util';

const logger = createLogger('mcp');

/** The sign-in flow of the MCP clients, of the pages of `@appweaver/web`. */
const SIGN_IN_FLOW = 'mcp';
/** The one-time token of an authorization code. */
const CODE_PURPOSE = 'mcpAuthorizationCode';
const MAX_REDIRECT_URIS = 10;

/** An authorization request of a client, kept by the sign-in of its user. */
type AuthorizationRequest = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state?: string;
  /** The name of the client, shown on the sign-in page */
  client?: string;
};

/** The user an authorization code was issued to, for the request it answers. */
type AuthorizationCode = AuthorizationRequest & {
  authUserId: string | number;
  authSource: AuthSource;
};

type Query = Record<string, string | undefined>;

/** An error of the OAuth endpoints, answered as `{ error, error_description }` (RFC 6749). */
class OAuthError extends Error {
  constructor(
    public readonly error: string,
    description: string
  ) {
    super(description);
  }
}

/** The JWTs of the server, decorated by the auth plugin of web. */
type Jwt = {
  verify: <T>(token: string) => T;
  decode: <T>(token: string) => T | null;
};

/**
 * Registers the OAuth 2.1 authorization server of the MCP clients with `mcp.oauth2.enabled`: the protected resource
 * metadata of the MCP endpoint (RFC 9728), the authorization server metadata (RFC 8414), the dynamic client
 * registration (RFC 7591), and the authorization code flow with PKCE. The user signs in on the pages of
 * `@appweaver/web`, with an OAuth2 provider of `security.oauth2` or their password (`mcp.oauth2.passwordEnabled`),
 * and the tokens are the JWTs of `AuthService`.
 */
export function registerOAuthRoutes(): void {
  if (!mcpOAuth2Config.ENABLED) {
    return;
  }
  const routes = async (server: Server) => {
    // The token endpoint and the forms of the sign-in take a form body (RFC 6749), parsed in this scope only
    if (!server.hasContentTypeParser('application/x-www-form-urlencoded')) {
      server.addContentTypeParser(
        'application/x-www-form-urlencoded',
        { parseAs: 'string' },
        (_, body: string, done) =>
          done(null, Object.fromEntries(new URLSearchParams(body)))
      );
    }
    registerSignInFlow<AuthorizationRequest>({
      name: SIGN_IN_FLOW,
      providers: mcpOAuth2Config.PROVIDERS,
      password: mcpOAuth2Config.PASSWORD_ENABLED,
      forms: mcpOAuth2Config.FORMS_ENABLED,
      message: (pending, locale) => {
        const locales = inject(LocaleService);
        return locales.translate('mcp.signIn.message', locale, {
          client:
            pending.client ?? locales.translate('mcp.signIn.client', locale),
          host: new URL(pending.redirectUri).host
        });
      },
      complete: async (_, reply, pending, user) => {
        if (user.scope === AuthScope.Enroll) {
          return deny(
            reply,
            pending,
            'The user must enable a two-factor authentication method first'
          );
        }
        const code = await inject(SecurityStore).generateOneTimeToken(
          CODE_PURPOSE,
          {
            ...pending,
            authUserId: user.authUserId,
            authSource: user.authSource
          } satisfies AuthorizationCode,
          securityConfig.EXCHANGE_TOKEN_TTL
        );
        return redirectWith(reply, pending.redirectUri, {
          code,
          state: pending.state
        });
      },
      deny: (_, reply, pending, reason) => deny(reply, pending, reason)
    });
    // The forms of the sign-in and the return from a provider, unless the pages of the application serve them
    registerSignInRoutes(server);

    const prefix = routePath(mcpOAuth2Config.ROUTE_PREFIX);
    // The protocol endpoints stay out of the OpenAPI document
    const route = (
      method: 'GET' | 'POST',
      url: string,
      handler: (request: FastifyRequest, reply: FastifyReply) => unknown,
      rateLimit?: { max: number }
    ) =>
      server.route({
        method,
        url,
        handler,
        schema: { hide: true },
        // Their bodies carry codes and tokens, never compressed (BREACH)
        config: { compress: false, ...(rateLimit ? { rateLimit } : {}) }
      } as RouteOptions);

    route('GET', '/.well-known/oauth-protected-resource', resourceMetadata);
    route(
      'GET',
      `/.well-known/oauth-protected-resource${routePath(mcpConfig.ROUTE_PREFIX)}`,
      resourceMetadata
    );
    route(
      'GET',
      '/.well-known/oauth-authorization-server',
      authorizationServerMetadata
    );
    route(
      'POST',
      `${prefix}/register`,
      (request, reply) => oauthReply(reply, () => register(request, reply)),
      { max: 12 }
    );
    route('GET', `${prefix}/authorize`, authorize);
    route(
      'POST',
      `${prefix}/token`,
      (request, reply) =>
        oauthReply(reply, () => token(server, request.body as Query, reply)),
      { max: 30 }
    );
  };
  define(Object.assign(routes, { apiPrefix: false }), ROUTE, 'append');
}

/** Registers a public client, its ID holding its redirect URIs. */
async function register(request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body ?? {}) as {
    redirect_uris?: unknown;
    client_name?: unknown;
  };
  const uris = body.redirect_uris;
  if (
    !Array.isArray(uris) ||
    !uris.length ||
    uris.length > MAX_REDIRECT_URIS ||
    !uris.every((uri) => typeof uri === 'string' && isAllowedRedirectUri(uri))
  ) {
    throw new OAuthError(
      'invalid_redirect_uri',
      `Between 1 and ${MAX_REDIRECT_URIS} redirect URIs, of HTTPS or of the loopback interface`
    );
  }
  const name =
    typeof body.client_name === 'string'
      ? body.client_name.slice(0, 100)
      : undefined;
  const issuedAt = Math.floor(Date.now() / 1000);
  const clientId = await createClientId({
    redirectUris: uris,
    issuedAt,
    name
  });
  logger.info({ client: name }, 'MCP OAuth client registered');
  return reply.code(201).send({
    client_id: clientId,
    client_id_issued_at: issuedAt,
    redirect_uris: uris,
    ...(name ? { client_name: name } : {}),
    grant_types: supportedGrantTypes(),
    response_types: ['code'],
    token_endpoint_auth_method: 'none'
  });
}

/** Checks an authorization request, then asks the user to sign in with an OAuth2 provider or their password. */
async function authorize(request: FastifyRequest, reply: FastifyReply) {
  const query = request.query as Query;
  const client = await readClientId(query.client_id);
  const redirectUri = query.redirect_uri;
  // Without a known client and redirect URI, the error is never redirected
  if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
    const locale = requestLocale(request);
    const locales = inject(LocaleService);
    return sendAuthPage(
      reply,
      'message',
      {
        title: locales.translate('auth.error.title', locale),
        error: locales.translate('mcp.error.invalid', locale)
      },
      { locale, status: 400 }
    );
  }
  const pending: AuthorizationRequest = {
    clientId: query.client_id!,
    redirectUri,
    codeChallenge: query.code_challenge ?? '',
    state: query.state,
    client: client.name
  };
  const fail = (error: string, description: string) =>
    redirectWith(reply, redirectUri, {
      error,
      error_description: description,
      state: query.state
    });
  if (query.response_type !== 'code') {
    return fail('unsupported_response_type', 'Only the code flow is supported');
  }
  if (!query.code_challenge || query.code_challenge_method !== 'S256') {
    return fail('invalid_request', 'A PKCE code challenge of S256 is required');
  }
  if (query.resource && query.resource !== mcpResource()) {
    return fail('invalid_target', `The resource is not ${mcpResource()}`);
  }
  const methods = signInMethods(request.server, SIGN_IN_FLOW);
  if (!methods.providers.length && !methods.password) {
    logger.warn(
      'No OAuth2 provider of security.oauth2 nor the password sign-in to sign the MCP users in'
    );
    return fail('temporarily_unavailable', 'No sign-in provider is enabled');
  }
  // Always asked, so a link of a registered client never signs the user in unseen
  return startSignIn(request, reply, SIGN_IN_FLOW, pending);
}

function deny(
  reply: FastifyReply,
  pending: AuthorizationRequest,
  description: string
) {
  return redirectWith(reply, pending.redirectUri, {
    error: 'access_denied',
    error_description: description,
    state: pending.state
  });
}

/** Exchanges an authorization code or a refresh token for the tokens of the user. */
async function token(server: Server, body: Query = {}, reply: FastifyReply) {
  const authService = inject(AuthService);
  let tokens: AuthTokens;

  if (body.grant_type === 'authorization_code') {
    let code: AuthorizationCode;
    try {
      code = await inject(SecurityStore).useOneTimeToken<AuthorizationCode>(
        body.code ?? '',
        CODE_PURPOSE
      );
    } catch {
      throw new OAuthError('invalid_grant', 'Unknown or expired code');
    }
    if (
      code.clientId !== body.client_id ||
      code.redirectUri !== body.redirect_uri ||
      !verifyCodeChallenge(body.code_verifier, code.codeChallenge)
    ) {
      throw new OAuthError(
        'invalid_grant',
        'The client, the redirect URI or the code verifier does not match'
      );
    }
    const authUser = await authService.findById(code.authUserId);
    if (!authUser?.enabled) {
      throw new OAuthError(
        'invalid_grant',
        'The user does not exist or is disabled'
      );
    }
    tokens = await authService.generateAuthTokens(
      authUser,
      AuthScope.Auth,
      code.authSource,
      mcpResource(),
      // The MCP client, in the list of the sessions of the user
      reply.request.headers['user-agent']
    );
  } else if (body.grant_type === 'refresh_token' && jwtConfig.REFRESH_ENABLED) {
    let payload: JwtPayload;
    try {
      payload = jwt(server).verify<JwtPayload>(body.refresh_token ?? '');
    } catch {
      throw new OAuthError('invalid_grant', 'Invalid or expired refresh token');
    }
    if (payload.scope !== AuthScope.Refresh) {
      throw new OAuthError('invalid_grant', 'Not a refresh token');
    }
    // The one of a login is refreshed by the API, into tokens of the whole API
    if (payload.aud !== mcpResource()) {
      throw new OAuthError(
        'invalid_grant',
        `The refresh token is not of ${mcpResource()}`
      );
    }
    const authUser = await authService.findById(payload.sub);
    try {
      // Rejects a disabled user, and a token issued before their logout
      authService.authorize(
        authUser,
        `${routePath(securityConfig.ROUTE_PREFIX)}/refresh`,
        {},
        // Refreshed here, on no route its audience names
        { ...payload, aud: undefined }
      );
      if (!authUser?.enabled) {
        throw new OAuthError(
          'invalid_grant',
          'The user does not exist or is disabled'
        );
      }
      // Uses the token once, as the refresh route does
      tokens = await authService.refreshTokens(authUser, payload);
    } catch (e) {
      if (isAppweaverError(e) && e.module === 'auth') {
        throw new OAuthError('invalid_grant', 'The refresh token was revoked');
      }
      throw e;
    }
    // A user who has to pass 2FA or enrol a method now signs in again
    if (tokens.twoFactorMethods || tokens.twoFactorEnroll) {
      throw new OAuthError(
        'invalid_grant',
        'The user has to sign in again with two-factor authentication'
      );
    }
  } else {
    throw new OAuthError(
      'unsupported_grant_type',
      jwtConfig.REFRESH_ENABLED
        ? 'Only the authorization_code and refresh_token grants are supported'
        : 'Only the authorization_code grant is supported'
    );
  }

  return reply.header('cache-control', 'no-store').send({
    access_token: tokens.accessToken,
    token_type: 'Bearer',
    expires_in: tokens.expiresIn,
    // None without refresh tokens: the client authorizes again when the access token expires
    ...(tokens.refreshToken ? { refresh_token: tokens.refreshToken } : {})
  });
}

function jwt(server: unknown): Jwt {
  return (server as { jwt: Jwt }).jwt;
}

/** Answers the error of an OAuth endpoint as `{ error, error_description }`. */
async function oauthReply(reply: FastifyReply, fn: () => Promise<unknown>) {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof OAuthError)) {
      throw e;
    }
    return reply
      .code(400)
      .header('cache-control', 'no-store')
      .send({ error: e.error, error_description: e.message });
  }
}

function redirectWith(reply: FastifyReply, uri: string, params: Query) {
  const url = new URL(uri);
  for (const [key, value] of Object.entries({
    ...params,
    iss: oauthIssuer()
  })) {
    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }
  return reply.redirect(url.toString());
}
