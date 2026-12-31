import { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import fastifyAuth from '@fastify/auth';
import {
  AuthType,
  ErrorCode,
  AuthError,
  isAppweaverError
} from '@appweaver/common';
import {
  accountConfig,
  authPagesConfig,
  basicAuthConfig,
  recaptchaConfig,
  securityConfig,
  turnstileConfig,
  twoFactorConfig
} from './security-config';
import { apiKeyConfig } from '@appweaver/data';
import { Server } from '../types/server';
import { authRoutes, registerExchangeTokenRoute } from './auth-routes';
import { accountRoutes } from './account';
import { sessionRoutes } from './session';
import { twoFactorRoutes } from './two-factor';
import { authPageRoutes } from './pages/auth-page-routes';
import { recaptcha } from './recaptcha';
import { turnstile } from './turnstile';
import { basicAuth, hasBasicAuth } from './basic';
import { apiKeyAuth, hasApiKey } from './api-key';
import { hasJwtAuth, jwtAuth } from './jwt';
import { currentAuthUser, setAuthContext } from '@appweaver/core';
import { actInHeaderTenant } from './acting-tenant';
import * as oauth2Plugins from './oauth2';

const PLUGIN_META = Symbol.for('plugin-meta');

/**
 * Tells the fastify plugins exported from the oauth2 directory apart from the user info extractors the same modules
 * export, using the metadata `fastify-plugin` attaches to every plugin it wraps.
 *
 * @param {unknown} value - The exported value to check.
 * @return {boolean} Whether the value is a fastify plugin.
 */
function isFastifyPlugin(value: unknown): value is FastifyPluginAsync {
  return typeof value === 'function' && PLUGIN_META in value;
}

export default fastifyPlugin((server: Server) => {
  server.register(fastifyAuth);

  if (recaptchaConfig.ENABLED) {
    server.register(recaptcha);
  }

  if (turnstileConfig.ENABLED) {
    server.register(turnstile);
  }

  if (basicAuthConfig.ENABLED) {
    server.register(basicAuth);
  }

  if (apiKeyConfig.ENABLED) {
    server.register(apiKeyAuth);
  }

  server.register(jwtAuth);

  // Load and register all plugins exported from oauth2 dir, plugin-enabled
  // status and required config values are checked at plugin initialization
  for (const exported of Object.values(oauth2Plugins)) {
    if (isFastifyPlugin(exported)) {
      server.register(exported);
    }
  }

  server.register(authRoutes, { prefix: securityConfig.ROUTE_PREFIX });

  server.register(sessionRoutes, {
    prefix: `${securityConfig.ROUTE_PREFIX.replace(/\/$/, '')}/sessions`
  });

  server.register(accountRoutes, {
    prefix: accountConfig.ROUTE_PREFIX
  });

  if (twoFactorConfig.ENABLED) {
    registerExchangeTokenRoute(server);
    server.register(twoFactorRoutes, {
      prefix: `${accountConfig.ROUTE_PREFIX.replace(/\/$/, '')}/two-factor`
    });
  }

  if (authPagesConfig.ENABLED) {
    // The sign-in page redirects with a one-time token, exchanged for the tokens
    registerExchangeTokenRoute(server);
    // In a scope of their own, parsing the bodies of their forms
    server.register(async (scope: Server) => authPageRoutes(scope));
  }

  const authenticate = (authTypes?: AuthType[]) => {
    const { auth, authenticateJWT, authenticateApiKey, basicAuth } = server;

    const authHandlers: any[] = [];

    const optionalHandler =
      (
        hasAuthCredentials: (req: FastifyRequest) => boolean,
        handler: (req: FastifyRequest, reply: FastifyReply) => Promise<void>
      ) =>
      async (req: FastifyRequest, reply: FastifyReply) => {
        if (hasAuthCredentials(req)) {
          await handler(req, reply);
        }
      };

    // Register enabled authentication handlers. Each handler executes only when
    // the request contains credentials matching its authentication flow; otherwise,
    // it is skipped. At least one handler must succeed for the request to be
    // authenticated; if all handlers are skipped, a 401 error is returned
    const types = authTypes ?? Object.values(AuthType);
    // A request with an API key is authenticated by it, never by the cookie its browser adds
    const byApiKey = (req: FastifyRequest) =>
      apiKeyConfig.ENABLED &&
      types.includes(AuthType.ApiKey) &&
      hasApiKey(req) &&
      !req.headers.authorization;
    for (const authType of types) {
      switch (authType) {
        case AuthType.Jwt:
          authHandlers.push(
            optionalHandler(
              (req) => hasJwtAuth(req) && !byApiKey(req),
              authenticateJWT
            )
          );
          break;
        case AuthType.ApiKey:
          if (apiKeyConfig.ENABLED) {
            authHandlers.push(optionalHandler(hasApiKey, authenticateApiKey));
          }
          break;
        case AuthType.Basic:
          if (basicAuthConfig.ENABLED) {
            authHandlers.push([
              // Use OR condition since Basic auth plugin throws an error before
              // the validation function is called. Also, the Basic auth plugin
              // is using a callback-based handler
              async (req: FastifyRequest) => {
                if (hasBasicAuth(req)) {
                  throw new AuthError(
                    ErrorCode.AuthInvalidHeader,
                    'Invalid authorization header'
                  );
                }
              },
              basicAuth
            ]);
          }
          break;
      }
    }

    // If a user has not been authenticated using any of the provided methods,
    // then throw 401 error
    authHandlers.push(async (req: FastifyRequest) => {
      if (!currentAuthUser()) {
        throw new AuthError(ErrorCode.AuthUnauthorized, 'Unauthorized');
      }
      await actInHeaderTenant(req);
    });

    return auth(authHandlers, { relation: 'and' });
  };

  server.decorate('authenticate', authenticate);

  server.decorate('authenticateOptional', (authTypes?: AuthType[]) => {
    const hook = authenticate(authTypes);
    return async (req: FastifyRequest, reply: FastifyReply) => {
      if (!hasJwtAuth(req) && !hasApiKey(req) && !hasBasicAuth(req)) {
        return;
      }
      try {
        await new Promise<void>((resolve, reject) => {
          hook.call(server, req, reply, (e?: Error) =>
            e ? reject(e) : resolve()
          );
        });
      } catch (e) {
        // The route serves anyone, so credentials it does not accept (an expired token, the ones of a webhook) are
        // no reason to refuse the request, nor is their address past the limit of the password sign-ins
        if (
          !(e instanceof AuthError) &&
          !(isAppweaverError(e) && e.is(ErrorCode.RateLimited))
        ) {
          throw e;
        }
        setAuthContext({
          authUser: null,
          authType: null,
          authSource: null,
          apiKey: null
        });
        // Set by @fastify/auth and the basic authentication for a refused request
        reply.code(200).removeHeader('www-authenticate');
      }
    };
  });

  server.decorate('currentUser', () => {
    const authUser = currentAuthUser();

    if (!authUser) {
      throw new AuthError(ErrorCode.AuthUnauthorized, 'Unauthorized');
    }

    return authUser;
  });
});
