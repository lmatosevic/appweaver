import { FastifyRequest } from 'fastify';
import { AuthType, AuthUser, ROUTE } from '@appweaver/common';
import { define } from '@appweaver/core';
import { securityConfig, Server } from '@appweaver/web';
import { WalletAuthService } from '../auth/wallet-auth-service';
import { blockchainAuthConfig } from '../config';
import { WalletAuthSchemas, walletAuthSchemas } from './wallet-auth-schemas';

/** The sign-ins of an IP address per minute, as the ones with a password. */
const SIGN_IN_LIMIT = { secure: true, max: 12 };

/** The nonces of an IP address per minute: each one is stored until it expires. */
const CHALLENGE_LIMIT = { max: 30 };

/**
 * What changes the wallets of a user: a session only, which passed the 2FA of the user, never an API key or the
 * password alone of the basic authentication.
 */
const SESSION = [AuthType.Jwt];

/**
 * Registers the web part of the blockchain module: with `blockchain.auth.enabled`, the routes of the wallet sign-in
 * under `<security.routePrefix>/wallet`.
 */
export function registerBlockchainRoutes(): void {
  if (!blockchainAuthConfig.ENABLED) {
    return;
  }
  // Created here, so their models are among the schemas the server is created with
  const schemas = walletAuthSchemas();
  define(
    Object.assign((server: Server) => walletAuthRoutes(server, schemas), {
      apiPrefix: false
    }),
    ROUTE,
    'append'
  );
}

/**
 * The routes of the wallet sign-in: the nonce and the sign-in of a wallet, and for the user signed in, the nonce
 * linking a wallet, the link, the list of the linked wallets and the unlinking of one.
 *
 * @param {Server} server - The root server.
 * @param {WalletAuthSchemas} schemas - The schemas of the routes.
 */
export async function walletAuthRoutes(
  server: Server,
  schemas: WalletAuthSchemas
): Promise<void> {
  // The decorators of the auth plugin, whose types the web package does not export
  const { authenticate, currentUser } = server as unknown as {
    authenticate: (authTypes?: AuthType[]) => any;
    currentUser: () => AuthUser;
  };
  const service = new WalletAuthService();
  await service.validate();
  const prefix = `${securityConfig.ROUTE_PREFIX.replace(/\/$/, '')}/wallet`;

  server.post(
    `${prefix}/challenge`,
    { schema: schemas.challenge, config: { rateLimit: CHALLENGE_LIMIT } },
    async (request) =>
      challengeResponse(
        await service.createLoginChallenge({
          ...request.body,
          origin: originOf(request)
        })
      )
  );

  server.post(
    `${prefix}/login`,
    { schema: schemas.login, config: { rateLimit: SIGN_IN_LIMIT } },
    async (request) => {
      const { message, signature, deviceToken } = request.body;
      return service.login(message, signature, {
        origin: originOf(request),
        device: { deviceToken, label: request.headers['user-agent'] }
      });
    }
  );

  server.post(
    `${prefix}/link/challenge`,
    {
      schema: schemas.linkChallenge,
      onRequest: authenticate(SESSION),
      config: { rateLimit: CHALLENGE_LIMIT }
    },
    async (request) =>
      challengeResponse(
        await service.createLinkChallenge(currentUser(), {
          ...request.body,
          origin: originOf(request)
        })
      )
  );

  server.post(
    `${prefix}/link`,
    {
      schema: schemas.link,
      onRequest: authenticate(SESSION),
      config: { rateLimit: SIGN_IN_LIMIT }
    },
    async (request) => {
      const { message, signature } = request.body;
      return walletResponse(
        await service.link(currentUser(), message, signature, {
          origin: originOf(request)
        })
      );
    }
  );

  server.get(
    prefix,
    { schema: schemas.list, onRequest: authenticate() },
    async () => (await service.wallets(currentUser())).map(walletResponse)
  );

  server.delete(
    `${prefix}/:address`,
    { schema: schemas.unlink, onRequest: authenticate(SESSION) },
    async (request, reply) => {
      await service.unlink(currentUser(), request.params.address);
      return reply.code(204).send(null);
    }
  );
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
