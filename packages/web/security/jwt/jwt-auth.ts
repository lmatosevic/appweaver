import { FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import fastifyJwt from '@fastify/jwt';
import {
  AuthType,
  AuthUser,
  ErrorCode,
  isAppweaverError,
  createLogger,
  ModuleErrorCode,
  AuthError
} from '@appweaver/common';
import { authCookiesConfig, jwtConfig } from '../security-config';
import { inject, setAuthContext } from '@appweaver/core';
import { AuthService } from '../auth-service';
import { JwtPayload } from '../../types/http-auth';
import { Server } from '../../types/server';
import {
  acceptCookieToken,
  cookieToken,
  isAuthTokens,
  requestToken,
  setAuthCookies,
  validateAuthCookies,
  wantsAuthCookies
} from './jwt-cookies';
import { loadSecurityKeys } from './jwt-keys';

const logger = createLogger('security');

export const jwtAuth = fastifyPlugin(async (server: Server) => {
  const authService = inject(AuthService);

  validateAuthCookies();
  // With the cookies, a request without a bearer token is verified by the token of its cookie
  const verify = authCookiesConfig.ENABLED
    ? { verify: { extractToken: requestToken } }
    : {};

  if (jwtConfig.SECRET) {
    server.register(fastifyJwt, {
      secret: jwtConfig.SECRET,
      ...verify
    });
  } else {
    const { keysExisted, publicKey, privateKey } = await loadSecurityKeys(
      jwtConfig.PUBLIC_KEY_PATH,
      jwtConfig.PRIVATE_KEY_PATH,
      !!jwtConfig.AUTO_GENERATE_KEYS
    );

    if (!keysExisted) {
      logger.info(
        {
          publicKeyPath: jwtConfig.PUBLIC_KEY_PATH,
          privateKeyPath: jwtConfig.PRIVATE_KEY_PATH
        },
        'Security keys generated'
      );
    }

    server.register(fastifyJwt, {
      secret: {
        public: publicKey,
        private: privateKey
      },
      sign: { algorithm: 'RS256' },
      ...verify
    });
  }

  if (authCookiesConfig.ENABLED) {
    // The tokens a route answers, whichever it is, go into cookies for a request that asked for them or came with
    // them, and out of the body, where a script could read them
    server.addHook('preSerialization', async (request, reply, payload) => {
      if (!isAuthTokens(payload) || !wantsAuthCookies(request)) {
        return payload;
      }
      const csrf = server.jwt.decode<JwtPayload>(payload.accessToken)?.csrf;
      if (!csrf) {
        return payload;
      }
      setAuthCookies(reply, payload, csrf);
      return {
        ...payload,
        accessToken: '',
        refreshToken: '',
        csrfToken: csrf
      };
    });
  }

  server.decorate('authenticateJWT', async (request: FastifyRequest) => {
    let payload: JwtPayload;
    let authUser: AuthUser | null;

    const byCookie = cookieToken(request) !== undefined;
    // With the cookies the token is read by `requestToken`, which finds none here
    if (authCookiesConfig.ENABLED && !byCookie && !hasBearerAuth(request)) {
      throw new AuthError(ErrorCode.AuthUnauthorized, 'Authentication error');
    }

    try {
      payload = await request.jwtVerify();
      if (byCookie) {
        acceptCookieToken(request, payload);
      }
      authUser = await authService.findById(payload.sub);
    } catch (e) {
      if (isAppweaverError(e)) {
        throw e;
      }
      throw new AuthError(
        jwtErrorCode((e as { code?: string }).code),
        'Authentication error',
        {},
        { cause: e }
      );
    }

    // The route matched, since the URL of the request may spell it otherwise
    authService.authorize(
      authUser,
      request.routeOptions.url ?? request.url,
      request.routeOptions.config,
      payload
    );

    setAuthContext({
      authUser,
      authType: AuthType.Jwt,
      authSource: payload.source
    });
  });
});

function jwtErrorCode(code?: string): ModuleErrorCode<'AUTH'> {
  switch (code) {
    case 'FST_JWT_AUTHORIZATION_TOKEN_EXPIRED':
      return ErrorCode.AuthTokenExpired;
    case 'FST_JWT_NO_AUTHORIZATION_IN_HEADER':
      return ErrorCode.AuthUnauthorized;
    default:
      return ErrorCode.AuthInvalidToken;
  }
}

/** Checks whether a request carries a bearer token in its `Authorization` header. */
export function hasBearerAuth(request: FastifyRequest): boolean {
  return (
    request.headers.authorization?.toLowerCase().startsWith('bearer') === true
  );
}

/** Checks whether a request carries a JWT: a bearer token, or the cookie of one with `security.cookies`. */
export function hasJwtAuth(request: FastifyRequest): boolean {
  return hasBearerAuth(request) || cookieToken(request) !== undefined;
}
