import { configOverrides, ROUTE } from '@appweaver/common';
import { injectAll } from '@appweaver/core';
import { hashPassword } from '@appweaver/data';
import { WALLET_PROVIDER } from '../../auth/wallet-accounts';
import { LINK_STATEMENT } from '../../auth/wallet-auth-service';
import { mockAddress } from '../../driver/mock-driver';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';
import {
  authHeader,
  ORIGIN,
  sign,
  startWalletServer,
  useWalletAuth,
  WalletAuthApp,
  WalletServer
} from '../fixtures/wallet-auth-app';

const ana = mockAddress('ana');
const ivo = mockAddress('ivo');

describe('wallet-auth-routes', () => {
  let app: WalletAuthApp;
  let server: WalletServer;

  const start = async (overrides: Record<string, unknown> = {}) => {
    await server?.close();
    app = useWalletAuth(overrides);
    server = await startWalletServer();
  };

  const post = (
    url: string,
    payload: object = {},
    headers: Record<string, string> = {}
  ) => server.inject({ method: 'POST', url, payload, headers });

  /** Links a wallet to a user, as a sign-in of it did before. */
  const linked = (userId: unknown, address: string = ana) =>
    app.accounts.rows.push({
      id: app.accounts.rows.length + 1,
      provider: WALLET_PROVIDER,
      providerAccountId: `eip155:${address}`,
      lastLoginAt: new Date(0),
      createdAt: new Date(app.accounts.rows.length),
      updatedAt: new Date(0),
      userId
    });

  /** The signed message of the challenge of a route. */
  const signed = async (
    url: string,
    address: string = ana,
    headers: Record<string, string> = {}
  ) => {
    const { message } = (await post(url, { address }, headers)).json();
    return { message, signature: sign(address, message) };
  };

  /** The security, the config and the documented responses of a route, as the server registered it. */
  const route = (method: string, url: string) => {
    const { schema, config } = server.registered.find(
      (entry) => entry.method === method && entry.url === url
    )!;
    return {
      security: schema!.security,
      rateLimit: (config as Record<string, unknown>).rateLimit,
      documented: JSON.stringify(schema)
    };
  };

  beforeEach(() => start());

  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      if (key.startsWith('SECURITY_')) {
        delete configOverrides[key];
      }
    }
  });

  afterAll(async () => {
    await server?.close();
    clearBlockchainOverrides();
  });

  describe('registerBlockchainRoutes', () => {
    test('registers no route with the wallet sign-in off', async () => {
      await start({ BLOCKCHAIN_AUTH_ENABLED: false });

      expect(injectAll(ROUTE)).toHaveLength(0);
      expect((await post('/auth/wallet/challenge')).statusCode).toBe(404);
      expect((await post('/auth/wallet/login')).statusCode).toBe(404);
    });

    test('registers the routes at the root of the server', () => {
      const routes = injectAll<{ apiPrefix?: boolean }>(ROUTE);

      // The public ones, the sign-in with its bot checks, the ones of a session and the one of any authentication
      expect(routes).toHaveLength(4);
      expect(routes.map(({ apiPrefix }) => apiPrefix)).toEqual([
        false,
        false,
        false,
        false
      ]);
      expect(
        server.registered
          .filter(({ method }) => method !== 'HEAD')
          .map(({ url }) => url)
          .sort()
      ).toEqual([
        '/auth/wallet',
        '/auth/wallet/:address',
        '/auth/wallet/challenge',
        '/auth/wallet/link',
        '/auth/wallet/link/challenge',
        '/auth/wallet/login'
      ]);
    });

    test('documents the authentication of each route', () => {
      const challenge = route('POST', '/auth/wallet/challenge');
      const login = route('POST', '/auth/wallet/login');
      const link = route('POST', '/auth/wallet/link');
      const list = route('GET', '/auth/wallet');

      expect(challenge.security).toEqual([]);
      expect(challenge.documented).not.toContain('AUTH_UNAUTHORIZED');
      expect(login.security).toEqual([]);
      // A session only
      expect(link.security).toEqual([{ bearer: [] }]);
      expect(link.documented).toContain('AUTH_UNAUTHORIZED');
      expect(link.documented).toContain('AUTH_PASSWORD_REQUIRED');
      expect(list.security).not.toEqual([]);
      expect(list.documented).toContain('AUTH_UNAUTHORIZED');
    });

    // Each nonce is a stored row and each sign-in a signature to verify: never unlimited when the limits fail
    test('limits every route issuing a nonce or checking a signature securely', () => {
      const limits = [
        '/auth/wallet/challenge',
        '/auth/wallet/link/challenge',
        '/auth/wallet/login',
        '/auth/wallet/link'
      ].map((url) => route('POST', url).rateLimit);

      expect(limits).toEqual([
        { secure: true, max: 30 },
        { secure: true, max: 30 },
        { secure: true, max: 12 },
        { secure: true, max: 12 }
      ]);
    });

    test('registers the routes under the prefix of the security routes', async () => {
      await start({ SECURITY_ROUTE_PREFIX: '/api/identity/' });

      try {
        expect((await post('/api/identity/wallet/challenge')).statusCode).toBe(
          200
        );
        expect((await post('/auth/wallet/challenge')).statusCode).toBe(404);
      } finally {
        delete configOverrides.SECURITY_ROUTE_PREFIX;
      }
    });

    test('fails to start without the auth model of the application', async () => {
      await server.close();
      app = useWalletAuth({}, { authModel: false });

      await expect(startWalletServer()).rejects.toThrow('ConnectedAccount');
    });

    describe('POST /auth/wallet/challenge', () => {
      test('issues a nonce', async () => {
        const response = await post('/auth/wallet/challenge');

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          nonce: expect.stringMatching(/^[a-zA-Z0-9]{32,}$/),
          expiresAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          chainId: 1337,
          statement: 'Sign in with your wallet.'
        });
        expect(response.headers['x-bot-checks']).toBeUndefined();
      });

      test('writes the message of an address for the website of the request', async () => {
        const response = await post(
          '/auth/wallet/challenge',
          { address: ana, chainId: 1337 },
          { origin: ORIGIN }
        );

        expect(response.json().message).toMatch(
          new RegExp(`^app\\.test wants you to sign in.*\\n${ana}\\n`)
        );
      });

      test('rejects an address, a chain and a website that are not accepted', async () => {
        const address = await post('/auth/wallet/challenge', {
          address: 'ana.eth'
        });
        const chain = await post('/auth/wallet/challenge', { chainId: 1 });
        const origin = await post(
          '/auth/wallet/challenge',
          {},
          { origin: 'https://evil.test' }
        );
        const body = await post('/auth/wallet/challenge', { chainId: 'one' });

        expect(address.statusCode).toBe(400);
        expect(address.json().code).toBe('BLOCKCHAIN_ADDRESS_INVALID');
        expect(chain.statusCode).toBe(401);
        expect(chain.json()).toMatchObject({
          code: 'BLOCKCHAIN_SIGNATURE_INVALID',
          details: { reason: 'chain' }
        });
        expect(origin.statusCode).toBe(401);
        expect(body.statusCode).toBe(400);
      });
    });

    describe('POST /auth/wallet/login', () => {
      test('signs in the user of a wallet', async () => {
        linked(app.auth.add().id);
        const body = await signed('/auth/wallet/challenge');

        const response = await post(
          '/auth/wallet/login',
          { ...body, deviceToken: 'device' },
          { origin: ORIGIN, 'user-agent': 'Firefox' }
        );

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          accessToken: 'access:1:wallet',
          refreshToken: 'refresh:1',
          expiresIn: 900,
          refreshExpiresIn: 2_592_000
        });
        expect(app.auth.signIn).toHaveBeenCalledWith(1, 'wallet', {
          deviceToken: 'device',
          label: 'Firefox'
        });
        expect(response.headers['x-bot-checks']).toBeUndefined();
      });

      test('runs the bot checks of the sign-in with a password', async () => {
        await start({
          SECURITY_RECAPTCHA_ENABLED: true,
          SECURITY_RECAPTCHA_AUTH_ROUTES: ['login'],
          SECURITY_TURNSTILE_ENABLED: true,
          SECURITY_TURNSTILE_AUTH_ROUTES: ['login', 'refresh']
        });
        linked(app.auth.add().id);
        const challenge = await post('/auth/wallet/challenge', {
          address: ana
        });
        const { message } = challenge.json();

        const body = { message, signature: sign(ana, message) };
        const missing = await post('/auth/wallet/login', body);
        const response = await post('/auth/wallet/login', body, {
          'x-recaptcha-token': 'token',
          'x-turnstile-token': 'token'
        });

        // The tokens of the bot checks are headers of the route
        expect(missing.statusCode).toBe(400);
        expect(response.statusCode).toBe(200);
        expect(response.headers['x-bot-checks']).toBe('recaptcha,turnstile');
        // The nonce is issued without one
        expect(challenge.headers['x-bot-checks']).toBeUndefined();
        expect(route('POST', '/auth/wallet/login').documented).toContain(
          'RECAPTCHA_MISSING'
        );
      });

      test('accepts a message once', async () => {
        linked(app.auth.add().id);
        const body = await signed('/auth/wallet/challenge');
        await post('/auth/wallet/login', body);

        const response = await post('/auth/wallet/login', body);

        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({
          code: 'BLOCKCHAIN_SIGNATURE_INVALID',
          details: { reason: 'nonce' }
        });
      });

      test('rejects a wallet of no user', async () => {
        const response = await post(
          '/auth/wallet/login',
          await signed('/auth/wallet/challenge')
        );

        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({
          code: 'BLOCKCHAIN_WALLET_NOT_LINKED',
          details: { address: ana }
        });
      });

      test('rejects a disabled user', async () => {
        linked(app.auth.add({ enabled: false }).id);

        const response = await post(
          '/auth/wallet/login',
          await signed('/auth/wallet/challenge')
        );

        expect(response.statusCode).toBe(401);
        expect(response.json().code).toBe('AUTH_INVALID_CREDENTIALS');
      });

      test('rejects the signature of another key and a request of another website', async () => {
        linked(app.auth.add().id);
        const first = await signed('/auth/wallet/challenge');
        const second = await signed('/auth/wallet/challenge');

        const signature = await post('/auth/wallet/login', {
          message: first.message,
          signature: sign(ivo, first.message)
        });
        const origin = await post('/auth/wallet/login', second, {
          origin: 'https://evil.test'
        });

        expect(signature.statusCode).toBe(401);
        expect(signature.json().details.reason).toBe('signature');
        expect(origin.statusCode).toBe(401);
        expect(origin.json().details.reason).toBe('domain');
      });

      test('rejects a body that is no signed message', async () => {
        const missing = await post('/auth/wallet/login', { message: 'hi' });
        const signature = await post('/auth/wallet/login', {
          message: 'hi',
          signature: 'not-hex'
        });
        const long = await post('/auth/wallet/login', {
          message: 'x'.repeat(5000),
          signature: '0x00'
        });

        expect(missing.statusCode).toBe(400);
        expect(signature.statusCode).toBe(400);
        expect(long.statusCode).toBe(400);
      });
    });

    describe('POST /auth/wallet/link/challenge', () => {
      test('needs a session', async () => {
        const response = await post('/auth/wallet/link/challenge');

        expect(response.statusCode).toBe(401);
        expect(response.json().code).toBe('AUTH_UNAUTHORIZED');
        expect(response.headers['x-auth-types']).toBe('jwt');
      });

      test('issues the nonce linking a wallet to the user', async () => {
        const user = app.auth.add();

        const response = await post(
          '/auth/wallet/link/challenge',
          { address: ana },
          authHeader(user)
        );

        expect(response.statusCode).toBe(200);
        expect(response.json().statement).toBe(LINK_STATEMENT);
        expect(response.json().message).toContain(
          'Link this wallet to your account.'
        );
      });
    });

    describe('POST /auth/wallet/link', () => {
      test('needs a session', async () => {
        const response = await post('/auth/wallet/link', {
          message: 'hi',
          signature: '0x00'
        });

        expect(response.statusCode).toBe(401);
        expect(response.headers['x-auth-types']).toBe('jwt');
      });

      test('links a wallet to the user', async () => {
        const user = app.auth.add();
        const body = await signed(
          '/auth/wallet/link/challenge',
          ana,
          authHeader(user)
        );

        const response = await post('/auth/wallet/link', body, {
          ...authHeader(user),
          origin: ORIGIN
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
          address: ana,
          linkedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          lastLoginAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/)
        });
        expect(app.accounts.rows[0]).toMatchObject({ userId: user.id });
      });

      test('asks a user with a password to confirm it', async () => {
        const user = app.auth.add({
          passwordHash: await hashPassword('secret-1A')
        });
        const body = await signed(
          '/auth/wallet/link/challenge',
          ana,
          authHeader(user)
        );

        const missing = await post('/auth/wallet/link', body, authHeader(user));
        const wrong = await post(
          '/auth/wallet/link',
          { ...body, password: 'guess' },
          authHeader(user)
        );
        const confirmed = await post(
          '/auth/wallet/link',
          { ...body, password: 'secret-1A' },
          authHeader(user)
        );

        expect(missing.statusCode).toBe(401);
        expect(missing.json().code).toBe('AUTH_PASSWORD_REQUIRED');
        expect(wrong.statusCode).toBe(401);
        expect(wrong.json().code).toBe('AUTH_INVALID_CREDENTIALS');
        // The nonce was kept by the requests the password refused
        expect(confirmed.statusCode).toBe(200);
        expect(app.accounts.rows).toHaveLength(1);
      });

      test('rejects a wallet of another user', async () => {
        const owner = app.auth.add();
        const user = app.auth.add();
        linked(owner.id);
        const body = await signed(
          '/auth/wallet/link/challenge',
          ana,
          authHeader(user)
        );

        const response = await post(
          '/auth/wallet/link',
          body,
          authHeader(user)
        );

        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('BLOCKCHAIN_WALLET_LINKED');
      });

      test('rejects a message signed to sign in, and the nonce of another user', async () => {
        const attacker = app.auth.add();
        const victim = app.auth.add();
        const login = await signed('/auth/wallet/challenge');
        const link = await signed(
          '/auth/wallet/link/challenge',
          ana,
          authHeader(attacker)
        );

        const first = await post(
          '/auth/wallet/link',
          login,
          authHeader(attacker)
        );
        const second = await post(
          '/auth/wallet/link',
          link,
          authHeader(victim)
        );

        expect(first.statusCode).toBe(401);
        expect(first.json().details.reason).toBe('statement');
        expect(second.statusCode).toBe(401);
        expect(second.json().details.reason).toBe('nonce');
        expect(app.accounts.rows).toHaveLength(0);
      });
    });

    describe('GET /auth/wallet', () => {
      test('needs an authenticated user', async () => {
        const response = await server.inject({
          method: 'GET',
          url: '/auth/wallet'
        });

        expect(response.statusCode).toBe(401);
        expect(response.headers['x-auth-types']).toBe('any');
      });

      test('lists the wallets of the user', async () => {
        const user = app.auth.add();
        linked(user.id, ana);
        linked(app.auth.add().id, ivo);

        const response = await server.inject({
          method: 'GET',
          url: '/auth/wallet',
          headers: authHeader(user)
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual([
          {
            address: ana,
            linkedAt: '1970-01-01T00:00:00.000Z',
            lastLoginAt: '1970-01-01T00:00:00.000Z'
          }
        ]);
      });
    });

    describe('DELETE /auth/wallet/:address', () => {
      const unlink = (address: string, headers: Record<string, string> = {}) =>
        server.inject({
          method: 'DELETE',
          url: `/auth/wallet/${address}`,
          headers
        });

      test('needs a session', async () => {
        const response = await unlink(ana);

        expect(response.statusCode).toBe(401);
        expect(response.headers['x-auth-types']).toBe('jwt');
      });

      test('unlinks a wallet of the user', async () => {
        const user = app.auth.add({ passwordHash: 'hash' });
        linked(user.id);

        const response = await unlink(ana, authHeader(user));

        expect(response.statusCode).toBe(204);
        expect(response.body).toBe('');
        expect(app.accounts.rows).toHaveLength(0);
      });

      test('rejects a wallet that is not linked to the user', async () => {
        const response = await unlink(ana, authHeader(app.auth.add()));

        expect(response.statusCode).toBe(404);
        expect(response.json().code).toBe('BLOCKCHAIN_WALLET_NOT_LINKED');
      });

      test('keeps the only sign-in of a user without a password', async () => {
        const user = app.auth.add();
        linked(user.id);

        const response = await unlink(ana, authHeader(user));

        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('BLOCKCHAIN_WALLET_REQUIRED');
        expect(app.accounts.rows).toHaveLength(1);
      });
    });
  });
});
