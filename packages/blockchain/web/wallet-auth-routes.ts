import { FastifyRequest } from 'fastify';
import { AuthType, AuthUser } from '@appweaver/common';
import { currentAuthUser } from '@appweaver/core';
import {
  authRouteCaptcha,
  CaptchaAuthRoute,
  registerRoute,
  Router,
  securityConfig
} from '@appweaver/web';
import { WalletAuthService } from '../auth/wallet-auth-service';
import { blockchainAuthConfig } from '../config';
import { walletAuthSchemas } from './wallet-auth-schemas';

/** The sign-ins of an IP address per minute, as the ones with a password. */
const SIGN_IN_LIMIT = { secure: true, max: 12 };

/** The nonces of an IP address per minute: each one is stored until it expires, so none is issued unlimited. */
const CHALLENGE_LIMIT = { secure: true, max: 30 };

/**
 * What changes the wallets of a user: a session only, which passed the 2FA of the user, never an API key or the
 * password alone of the basic authentication.
 */
const SESSION = [AuthType.Jwt];

/**
 * Registers the web part of the blockchain module: with `blockchain.auth.enabled`, the routes of the wallet sign-in
 * under `<security.routePrefix>/wallet`, at the root of the server. The nonce and the sign-in of a wallet are public,
 * the sign-in with the bot checks of `POST /auth/login`; the nonce linking a wallet, the link and the unlinking take
 * the session of the user, the list of the linked wallets any authentication.
 */
export function registerBlockchainRoutes(): void {
  if (!blockchainAuthConfig.ENABLED) {
    return;
  }
  // Created here, so their models are among the schemas the server is created with
  const schemas = walletAuthSchemas();
  const prefix = `${securityConfig.ROUTE_PREFIX.replace(/\/$/, '')}/wallet`;
  // Created with the routes, once the services it injects are defined
  let created: WalletAuthService | undefined;
  const service = () => (created ??= new WalletAuthService());

  registerRoute(
    async (router: Router) => {
      // Fails the start of the server for a config no wallet could sign in with
      await service().validate();

      router.post(
        `${prefix}/challenge`,
        { schema: schemas.challenge, config: { rateLimit: CHALLENGE_LIMIT } },
        async (request) =>
          challengeResponse(
            await service().createLoginChallenge({
              ...request.body,
              origin: originOf(request)
            })
          )
      );
    },
    { apiPrefix: false, public: true, auth: [] }
  );

  registerRoute(
    (router: Router) => {
      router.post(
        `${prefix}/login`,
        { schema: schemas.login, config: { rateLimit: SIGN_IN_LIMIT } },
        async (request) => {
          const { message, signature, deviceToken } = request.body;
          return service().login(message, signature, {
            origin: originOf(request),
            device: { deviceToken, label: request.headers['user-agent'] }
          });
        }
      );
    },
    {
      apiPrefix: false,
      public: true,
      auth: [],
      ...authRouteCaptcha(CaptchaAuthRoute.Login)
    }
  );

  registerRoute(
    (router: Router) => {
      router.post(
        `${prefix}/link/challenge`,
        {
          schema: schemas.linkChallenge,
          config: { rateLimit: CHALLENGE_LIMIT }
        },
        async (request) =>
          challengeResponse(
            await service().createLinkChallenge(sessionUser(), {
              ...request.body,
              origin: originOf(request)
            })
          )
      );

      router.post(
        `${prefix}/link`,
        { schema: schemas.link, config: { rateLimit: SIGN_IN_LIMIT } },
        async (request) => {
          const { message, signature, password } = request.body;
          return walletResponse(
            await service().link(sessionUser(), message, signature, {
              origin: originOf(request),
              password
            })
          );
        }
      );

      router.delete(
        `${prefix}/:address`,
        { schema: schemas.unlink },
        async (request, reply) => {
          await service().unlink(sessionUser(), request.params.address);
          return reply.code(204).send(null);
        }
      );
    },
    { apiPrefix: false, auth: SESSION }
  );

  registerRoute(
    (router: Router) => {
      router.get(prefix, { schema: schemas.list }, async () =>
        (await service().wallets(sessionUser())).map(walletResponse)
      );
    },
    { apiPrefix: false }
  );
}

/** The user the authentication of the route signed in. */
function sessionUser(): AuthUser {
  return currentAuthUser() as AuthUser;
}

function originOf(request: FastifyRequest): string | undefined {
  return request.headers.origin || undefined;
}

function challengeResponse<T extends { expiresAt: Date }>(challenge: T) {
  return { ...challenge, expiresAt: challenge.expiresAt.toISOString() };
}

function walletResponse<T extends { linkedAt: Date; lastLoginAt: Date }>(
  wallet: T
) {
  return {
    ...wallet,
    linkedAt: new Date(wallet.linkedAt).toISOString(),
    lastLoginAt: new Date(wallet.lastLoginAt).toISOString()
  };
}
