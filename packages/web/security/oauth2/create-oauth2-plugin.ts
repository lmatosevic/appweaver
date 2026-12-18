import { FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import oauthPlugin, {
  OAuth2Namespace,
  ProviderConfiguration
} from '@fastify/oauth2';
import {
  OneTimeTokenPurpose,
  AuthSource,
  ConfigurationError,
  ErrorCode,
  pickProperties,
  SecurityStore,
  appConfig,
  AuthError,
  camelToSnakeCase,
  OAuth2Error,
  safeEqual
} from '@appweaver/common';
import { oauth2Config, securityConfig } from '../security-config';
import { inject } from '@appweaver/core';
import { AuthService } from '../auth-service';
import { registerExchangeTokenRoute } from '../auth-routes';
import { OAuth2Service } from './oauth2-service';
import { validateRedirectUrl } from '../access-util';
import { UserInfo } from '@appweaver/data';
import {
  OneTimeTokenData,
  OAuth2StateData,
  OAuth2TokenSet,
  OAuth2UserInfoContext
} from '../../types/http-auth';
import { Server } from '../../types/server';
import {
  createOAuth2CallbackSchema,
  createOAuth2RedirectSchema
} from './oauth2-schema';
import { fetchAvatarFile } from './oauth2-util';

export type { UserInfo, OAuth2TokenSet, OAuth2UserInfoContext };

export type OAuth2Config = {
  enabled: boolean;
  scope: string[];
  /** Fetches the profile of the authenticated user from the provider. */
  extractUserInfo: (
    accessToken: string,
    context: OAuth2UserInfoContext
  ) => Promise<UserInfo>;
  clientId?: string;
  /** A function is resolved lazily, only once the provider is known to be enabled. */
  clientSecret?: string | (() => string | undefined);
  issuer?: string;
  /** Provider endpoints. Defaults to the `@fastify/oauth2` preset matching the auth source name. */
  auth?: ProviderConfiguration;
  /** Human-readable provider name used in the generated OpenAPI schema. Defaults to the auth source name. */
  displayName?: string;
  /** Enables the PKCE extension, required by providers such as X. */
  pkce?: 'S256' | 'plain';
  /** Provider posts the authorization response as a form body instead of query parameters (`response_mode=form_post`). */
  formPostCallback?: boolean;
  /** `User-Agent` sent with the token request. Some providers reject the default one. */
  userAgent?: string;
  /** How client credentials are sent to the token endpoint. Defaults to `header` (HTTP Basic); providers such as
   * Apple and LinkedIn only accept them in the request body. */
  authorizationMethod?: 'header' | 'body';
  /** Extra query parameters of the authorization request, i.e. `{ prompt: 'select_account' }`. A camelCase name is
   * sent in snake case (`loginHint` as `login_hint`), since the config reads the entries of a record in camelCase. */
  authorizationParams?: Record<string, string>;
};

/** The cookie the start of a sign-in sets with its state, which the callback must come with. */
const STATE_COOKIE_NAME = 'oauth2-redirect-state';

/** The parameters of the authorization request the flow sets itself. */
const reservedAuthorizationParams = [
  'client_id',
  'response_type',
  'response_mode',
  'redirect_uri',
  'scope',
  'state',
  'code_challenge',
  'code_challenge_method'
];

/**
 * Creates the plugin registering the redirect and callback routes of an OAuth2 provider. The callback signs the user
 * in, or up, with the profile fetched by `extractUserInfo`. A disabled provider registers nothing.
 *
 * @param {AuthSource} authSource - The auth source of the provider, naming its routes and config.
 * @param {OAuth2Config} oAuth2Config - The provider config.
 * @return {Function} The plugin, rejecting its registration with a `ConfigurationError` if the client credentials are
 * missing, the provider is already registered, it has no endpoints, or an authorization parameter is one the flow sets.
 */
export function createOAuth2Plugin(
  authSource: AuthSource,
  oAuth2Config: OAuth2Config
) {
  const name = authSource.replace('oauth2', '');
  const upperName = name.toUpperCase();
  const lowerName = name.toLowerCase();
  const displayName = oAuth2Config.displayName ?? name;

  return fastifyPlugin(async (server: Server) => {
    if (!oAuth2Config.enabled) {
      return;
    }

    const clientSecret =
      typeof oAuth2Config.clientSecret === 'function'
        ? oAuth2Config.clientSecret()
        : oAuth2Config.clientSecret;

    if (!oAuth2Config.clientId || !clientSecret) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${name} OAuth2 configuration is missing`
      );
    }

    if (oauth2Namespace(server, authSource) !== undefined) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${name} OAuth2 provider is already registered`
      );
    }

    const authConfig =
      oAuth2Config.auth ??
      (oauthPlugin as unknown as Record<string, ProviderConfiguration>)[
        `${upperName}_CONFIGURATION`
      ];
    if (!authConfig && !oAuth2Config.issuer) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${name} OAuth2 provider is not supported`
      );
    }

    const authorizationParams = toAuthorizationParams(
      name,
      oAuth2Config.authorizationParams
    );

    const authService = inject(AuthService);
    const oauth2Service = inject(OAuth2Service);
    const securityStore = inject(SecurityStore);

    const prefix = securityConfig.ROUTE_PREFIX.replace(/\/$/, '');
    const callbackPath = `${prefix}/login/${lowerName}/callback`;

    // The sign-in redirects with a one-time token, exchanged for the tokens
    registerExchangeTokenRoute(server);

    // With `response_mode=form_post` the authorization response arrives in the request body, while
    // @fastify/oauth2 always reads the `code` and `state` from the query string.
    const authResponse = (request: FastifyRequest): Record<string, string> =>
      (oAuth2Config.formPostCallback
        ? (request.body as Record<string, string>)
        : (request.query as Record<string, string>)) ?? {};

    server.register(oauthPlugin, {
      name: authSource,
      credentials: {
        client: {
          id: oAuth2Config.clientId,
          secret: clientSecret
        },
        auth: authConfig,
        ...(oAuth2Config.authorizationMethod
          ? {
              options: { authorizationMethod: oAuth2Config.authorizationMethod }
            }
          : {})
      },
      ...(oAuth2Config.issuer
        ? { discovery: { issuer: oAuth2Config.issuer } }
        : {}),
      scope: oAuth2Config.scope,
      callbackUriParams: authorizationParams,
      callbackUri: `${appConfig.HOSTNAME}${callbackPath}`,
      redirectStateCookieName: STATE_COOKIE_NAME,
      ...(oAuth2Config.pkce ? { pkce: oAuth2Config.pkce } : {}),
      ...(oAuth2Config.userAgent ? { userAgent: oAuth2Config.userAgent } : {}),
      generateStateFunction: async (request: any) => {
        const redirectToUrl = request.query.redirectToUrl as string;
        const result = validateRedirectUrl(redirectToUrl);

        if (!result.valid) {
          throw new AuthError(ErrorCode.AuthInvalidRedirectUrl, result.message);
        }

        return securityStore.generateOneTimeToken<OAuth2StateData>(
          OneTimeTokenPurpose.OAuth2State,
          { redirectToUrl },
          oauth2Config.STATE_TTL
        );
      },
      checkStateFunction: async (request: any) => {
        const state = authResponse(request).state;

        // The state is bound to the browser that started the sign-in, so a callback URL of another one (a login CSRF)
        // is rejected. A provider posting the callback from its own site sends no cookie of the API with it
        if (
          !oAuth2Config.formPostCallback &&
          !safeEqual(
            String(request.cookies?.[STATE_COOKIE_NAME] ?? ''),
            String(state ?? '')
          )
        ) {
          throw new AuthError(
            ErrorCode.AuthInvalidToken,
            'The sign-in was not started by this browser'
          );
        }

        request.oauth2State =
          await securityStore.useOneTimeToken<OAuth2StateData>(
            state,
            OneTimeTokenPurpose.OAuth2State
          );

        return true;
      }
    });

    // Registered here rather than by the plugin, which would answer a rejected redirect URL with a plain 500
    server.get(
      `${prefix}/login/${lowerName}`,
      { schema: createOAuth2RedirectSchema(displayName) },
      async (request, reply) => {
        const authorizationUri = await oauth2Namespace(
          server,
          authSource
        )!.generateAuthorizationUri(request, reply);

        return reply.redirect(authorizationUri);
      }
    );

    const callbackHandler = async function (request: any, reply: any) {
      const { token } = await oauth2Namespace(
        server,
        authSource
      )!.getAccessTokenFromAuthorizationCodeFlow(request);

      const userInfo = await oAuth2Config.extractUserInfo(token.access_token, {
        token: token as unknown as OAuth2TokenSet,
        request
      });

      let authUser = await authService.findByUsername(userInfo.email);

      await oauth2Service.checkUser(authSource, userInfo, authUser);

      if (authUser) {
        await oauth2Service.checkEmailVerified(authUser, authSource, userInfo);
      }

      // Decided before the user is (possibly) registered, so a freshly created account is never asked to confirm
      const passwordRequired =
        !!authUser &&
        (await oauth2Service.requiresPasswordConfirmation(
          authUser,
          authSource,
          userInfo.id
        ));

      if (!authUser) {
        if (!oauth2Config.REGISTRATION_ENABLED) {
          throw new OAuth2Error(
            ErrorCode.OAuth2RegistrationDisabled,
            'Auth user does not exist and OAuth2 registration is disabled'
          );
        }

        authUser = await authService.registerAuthUser(
          authSource,
          userInfo.email,
          undefined,
          {
            ...pickProperties(userInfo, ['firstName', 'lastName', 'avatarUrl']),
            avatarFile:
              userInfo.avatarFile ??
              (await fetchAvatarFile(userInfo.avatarUrl, userInfo.id))
          },
          { verifiedEmail: userInfo.emailVerified === true }
        );
      }

      const stateData: OAuth2StateData = request.oauth2State;

      const ott = await securityStore.generateOneTimeToken<OneTimeTokenData>(
        OneTimeTokenPurpose.Authentication,
        {
          authUserId: authUser.id,
          authSource,
          providerAccountId: userInfo.id,
          scope:
            (token as { scope?: string }).scope ?? oAuth2Config.scope.join(' '),
          passwordRequired,
          emailVerified: userInfo.emailVerified === true,
          email: authUser.email
        },
        securityConfig.EXCHANGE_TOKEN_TTL
      );

      const separator = stateData.redirectToUrl.includes('?') ? '&' : '?';
      // Tell the client upfront so it can collect the password before spending the single-use token
      const confirmation = passwordRequired ? '&passwordRequired=true' : '';

      return reply.redirect(
        `${stateData.redirectToUrl}${separator}token=${ott}${confirmation}`
      );
    };

    if (!oAuth2Config.formPostCallback) {
      server.get(
        callbackPath,
        { schema: createOAuth2CallbackSchema(displayName) },
        callbackHandler
      );
      return;
    }

    // Register the form-post callback in an encapsulated scope so its urlencoded body parser and
    // the query rewrite below stay local to this single route.
    await server.register(async (scope: Server) => {
      if (!scope.hasContentTypeParser('application/x-www-form-urlencoded')) {
        scope.addContentTypeParser(
          'application/x-www-form-urlencoded',
          { parseAs: 'string' },
          (_request, body: string, done) =>
            done(null, Object.fromEntries(new URLSearchParams(body)))
        );
      }

      scope.post(
        callbackPath,
        {
          schema: createOAuth2CallbackSchema(displayName, true),
          preHandler: async (request) => {
            // @fastify/oauth2 reads the authorization code off the query string only.
            const { code, state } = authResponse(request);
            request.query = { ...(request.query as object), code, state };
          }
        },
        callbackHandler
      );
    });
  });
}

/**
 * Converts the configured authorization parameters to the snake case names of the authorization request.
 *
 * @param {string} name - The provider name, shown in the error.
 * @param {Record<string, string>} [params] - The configured parameters.
 * @return {Record<string, string>} The parameters by their snake case names.
 */
function toAuthorizationParams(
  name: string,
  params: Record<string, string> = {}
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    const param = camelToSnakeCase(key);
    if (reservedAuthorizationParams.includes(param)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `${name} OAuth2 authorization parameter '${param}' is set by the flow and cannot be configured`
      );
    }
    result[param] = value;
  }
  return result;
}

/** The namespace `@fastify/oauth2` decorates the server with for a provider, by its auth source. */
function oauth2Namespace(
  server: Server,
  authSource: string
): OAuth2Namespace | undefined {
  return (server as unknown as Record<string, OAuth2Namespace | undefined>)[
    authSource
  ];
}
