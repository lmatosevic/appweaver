import {
  appConfig,
  AuthSource,
  configOverrides,
  ErrorCode,
  OneTimeTokenPurpose,
  SecurityStore
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { hashPassword } from '@appweaver/data';
import { prismaError } from '@appweaver/testing';
import { WALLET_PROVIDER } from '../../auth/wallet-accounts';
import {
  LINK_STATEMENT,
  WalletAuthService
} from '../../auth/wallet-auth-service';
import {
  mockAddress,
  MockBlockchainDriver,
  mockChain
} from '../../driver/mock-driver';
import { registerBlockchainDriver } from '../../driver/network-registry';
import { BlockchainNetwork, SignInMessage } from '../../types';
import { formatSignInMessage } from '../../utils/sign-in-message';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';
import {
  ORIGIN,
  sign,
  useWalletAuth,
  WalletAuthApp
} from '../fixtures/wallet-auth-app';

const ana = mockAddress('ana');
const ivo = mockAddress('ivo');
const safe = mockAddress('safe');

/** The statement of a sign-in, the default of `blockchain.auth.statement`. */
const STATEMENT = 'Sign in with your wallet.';

/** A driver without the sign-in messages. */
class PlainDriver extends MockBlockchainDriver {
  override readonly capabilities = [] as never;
}

describe('WalletAuthService', () => {
  let app: WalletAuthApp;
  let service: WalletAuthService;

  const use = (
    overrides: Record<string, unknown> = {},
    options: Parameters<typeof useWalletAuth>[1] = {}
  ) => {
    app = useWalletAuth(overrides, options);
    service = app.service;
  };

  /** The signed message of a new sign-in of an address. */
  const signedLogin = async (address: string = ana) => {
    const { message } = await service.createLoginChallenge({ address });
    return { message: message!, signature: sign(address, message!) };
  };

  const login = async (address: string = ana) => {
    const { message, signature } = await signedLogin(address);
    return service.login(message, signature);
  };

  /** A message a client wrote, its fields replaced by the ones given. */
  const written = (fields: Partial<SignInMessage> & { nonce: string }) => {
    const message = formatSignInMessage({
      address: ana,
      chainId: 1337,
      domain: 'app.test',
      uri: ORIGIN,
      version: '1',
      statement: STATEMENT,
      ...fields
    });
    return { message, signature: sign(ana, message) };
  };

  /** A message a client wrote with a new nonce and the statement of its challenge. */
  const custom = async (fields: Partial<SignInMessage> = {}) => {
    const { nonce, statement } = await service.createLoginChallenge();
    return written({ nonce, statement, ...fields });
  };

  const rejected = (reason: string) => ({
    code: ErrorCode.BlockchainSignatureInvalid,
    details: { reason }
  });

  /** Links a wallet to a user, as a sign-in of it did before. */
  const linked = (userId: unknown, address: string = ana, chainId?: number) => {
    const row = {
      id: app.accounts.rows.length + 1,
      provider: WALLET_PROVIDER,
      providerAccountId:
        chainId === undefined
          ? `eip155:${address}`
          : `eip155:${chainId}:${address}`,
      lastLoginAt: new Date(0),
      createdAt: new Date(app.accounts.rows.length),
      updatedAt: new Date(0),
      userId
    };
    app.accounts.rows.push(row);
    return row;
  };

  beforeEach(() => use());

  afterEach(() => {
    delete configOverrides.APP_ENV;
  });

  afterAll(() => {
    registerBlockchainDriver('plain', undefined);
    clearBlockchainOverrides();
  });

  describe('networks', () => {
    test('returns the default network without the networks of the config', () => {
      expect(service.networks()).toEqual(['mock']);
    });

    test('returns the networks of the config', () => {
      use({
        BLOCKCHAIN_NETWORKS: { side: { driver: 'mock', chainId: 5 } },
        BLOCKCHAIN_AUTH_NETWORKS: ['side']
      });

      expect(service.networks()).toEqual(['side']);
    });
  });

  describe('origins', () => {
    test('returns the origin of the application without the origins of the config', () => {
      use({ BLOCKCHAIN_AUTH_ORIGINS: [] });

      expect(service.origins()).toEqual([new URL(appConfig.HOSTNAME).origin]);
    });

    test('returns the origins of the config, without their paths', () => {
      use({
        BLOCKCHAIN_AUTH_ORIGINS: [
          'https://app.test/sign-in',
          'http://localhost:5173'
        ]
      });

      expect(service.origins()).toEqual([
        'https://app.test',
        'http://localhost:5173'
      ]);
    });

    test('fails for an origin that is not a URL', () => {
      use({ BLOCKCHAIN_AUTH_ORIGINS: ['app.test'] });

      expect(() => service.origins()).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining('BLOCKCHAIN_AUTH_ORIGINS')
        })
      );
    });
  });

  describe('validate', () => {
    test('accepts the config of the mock network', async () => {
      await expect(service.validate()).resolves.toBeUndefined();
    });

    test('fails without the auth model of the application', async () => {
      use({}, { authModel: false });

      await expect(service.validate()).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining('ConnectedAccount')
      });
    });

    test('fails without the table of the connected accounts', async () => {
      use({}, { accounts: false });

      await expect(service.validate()).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid
      });
    });

    test('fails for an invalid origin', async () => {
      use({ BLOCKCHAIN_AUTH_ORIGINS: ['nowhere'] });

      await expect(service.validate()).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid
      });
    });

    test('fails for an unknown network', async () => {
      use({ BLOCKCHAIN_AUTH_NETWORKS: ['gone'] });

      await expect(service.validate()).rejects.toMatchObject({
        code: ErrorCode.BlockchainNetworkUnknown
      });
    });

    test('fails for a driver without sign-in messages', async () => {
      registerBlockchainDriver('plain', PlainDriver);
      use({
        BLOCKCHAIN_NETWORKS: { plain: { driver: 'plain' } },
        BLOCKCHAIN_AUTH_NETWORKS: ['plain']
      });

      await expect(service.validate()).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining('no sign-in messages')
      });
    });

    test('fails for the statement of the message linking a wallet', async () => {
      use({ BLOCKCHAIN_AUTH_STATEMENT: ` ${LINK_STATEMENT}\n` });

      await expect(service.validate()).rejects.toMatchObject({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining('BLOCKCHAIN_AUTH_STATEMENT')
      });
    });

    test.each(['local', 'dev'])(
      'accepts the mock driver in the %s environment',
      async (env) => {
        configOverrides.APP_ENV = env;

        await expect(service.validate()).resolves.toBeUndefined();
      }
    );

    // Its signatures are computed from the address, so anyone signs in as any wallet
    test.each(['staging', 'qa', 'preview'])(
      'fails for the mock driver in the %s environment',
      async (env) => {
        use({
          BLOCKCHAIN_NETWORKS: { side: { driver: 'mock', chainId: 5 } },
          BLOCKCHAIN_AUTH_NETWORKS: ['side']
        });
        configOverrides.APP_ENV = env;

        await expect(service.validate()).rejects.toMatchObject({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining("'side'")
        });
      }
    );
  });

  describe('createLoginChallenge', () => {
    test('issues a nonce without a message for a request telling no address', async () => {
      const before = Date.now();

      const challenge = await service.createLoginChallenge();

      expect(challenge).toEqual({
        nonce: expect.stringMatching(/^[a-zA-Z0-9]{32,}$/),
        expiresAt: expect.any(Date),
        chainId: 1337,
        statement: STATEMENT
      });
      expect(challenge.expiresAt.getTime()).toBeGreaterThanOrEqual(
        before + 5 * 60_000
      );
    });

    test('writes the message to sign for an address', async () => {
      use({ BLOCKCHAIN_AUTH_STATEMENT: ' Welcome\nback. ' });

      const challenge = await service.createLoginChallenge({
        address: ana.toUpperCase().replace('0X', '0x')
      });

      const [first, address, , statement] = challenge.message!.split('\n');
      expect(first).toBe(
        'app.test wants you to sign in with your Ethereum account:'
      );
      expect(address).toBe(ana);
      // A statement of one line, so it cannot add a field to the message
      expect(statement).toBe('Welcome back.');
      expect(challenge.statement).toBe('Welcome back.');
      expect(challenge.message).toContain(`\nURI: ${ORIGIN}\n`);
      expect(challenge.message).toContain('\nVersion: 1\n');
      expect(challenge.message).toContain('\nChain ID: 1337\n');
      expect(challenge.message).toContain(`\nNonce: ${challenge.nonce}\n`);
      expect(challenge.message).toContain(
        `\nExpiration Time: ${challenge.expiresAt.toISOString()}`
      );
    });

    test('issues a nonce living for the time of the config', async () => {
      use({ BLOCKCHAIN_AUTH_NONCE_TTL: '30s' });
      const before = Date.now();

      const { expiresAt } = await service.createLoginChallenge();

      expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30_000);
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30_000);
    });

    test('writes the message for the website of the request', async () => {
      use({ BLOCKCHAIN_AUTH_ORIGINS: [ORIGIN, 'http://localhost:5173'] });

      const { message } = await service.createLoginChallenge({
        address: ana,
        origin: 'http://localhost:5173'
      });

      expect(message).toMatch(/^localhost:5173 wants you to sign in/);
      expect(message).toContain('\nURI: http://localhost:5173\n');
    });

    test('rejects a request of another website', async () => {
      await expect(
        service.createLoginChallenge({ origin: 'https://evil.test' })
      ).rejects.toMatchObject(rejected('domain'));
    });

    test('issues the nonce for the chain of an allowed network', async () => {
      use({
        BLOCKCHAIN_NETWORKS: { side: { driver: 'mock', chainId: 5 } },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
        BLOCKCHAIN_AUTH_NETWORKS: ['mock', 'side']
      });

      expect((await service.createLoginChallenge()).chainId).toBe(1337);
      const challenge = await service.createLoginChallenge({
        address: ana,
        chainId: 5
      });
      expect(challenge.chainId).toBe(5);
      expect(challenge.message).toContain('\nChain ID: 5\n');
    });

    test('rejects a chain that is not allowed', async () => {
      await expect(
        service.createLoginChallenge({ chainId: 1 })
      ).rejects.toMatchObject(rejected('chain'));
    });

    test('asks the driver for the chain of a network telling none', async () => {
      registerBlockchainDriver(
        'plain',
        class extends MockBlockchainDriver {
          constructor(network: BlockchainNetwork) {
            super(network);
            delete (this.network as Partial<BlockchainNetwork>).chainId;
          }

          override async getChainId(): Promise<number> {
            return 77;
          }
        }
      );
      use({
        BLOCKCHAIN_NETWORKS: { plain: { driver: 'plain' } },
        BLOCKCHAIN_AUTH_NETWORKS: ['plain']
      });

      const challenge = await service.createLoginChallenge({ address: ana });

      expect(challenge.chainId).toBe(77);
      expect(challenge.message).toContain('\nChain ID: 77\n');
    });

    test('rejects a value that is not an address', async () => {
      await expect(
        service.createLoginChallenge({ address: 'ana.eth' })
      ).rejects.toMatchObject({ code: ErrorCode.BlockchainAddressInvalid });
    });
  });

  describe('createLinkChallenge', () => {
    test('writes the message linking a wallet', async () => {
      const user = app.auth.add();

      const challenge = await service.createLinkChallenge(user, {
        address: ana
      });

      expect(challenge.message!.split('\n')[3]).toBe(LINK_STATEMENT);
      expect(challenge.chainId).toBe(1337);
    });

    test('issues a nonce without a message for a request telling no address', async () => {
      const challenge = await service.createLinkChallenge(app.auth.add());

      expect(challenge.message).toBeUndefined();
      expect(challenge.nonce).toMatch(/^[a-zA-Z0-9]{32,}$/);
      expect(challenge.statement).toBe(LINK_STATEMENT);
    });
  });

  describe('login', () => {
    test('signs in the user of a linked wallet', async () => {
      const user = app.auth.add();
      linked(user.id);
      const { message, signature } = await signedLogin();
      const before = Date.now();

      const tokens = await service.login(message, signature, {
        origin: ORIGIN,
        device: { deviceToken: 'device', label: 'Firefox' }
      });

      expect(tokens).toMatchObject({ accessToken: 'access:1:wallet' });
      // By its ID: the sign-in loads the user itself, with their 2FA methods
      expect(app.auth.signIn).toHaveBeenCalledWith(user.id, AuthSource.Wallet, {
        deviceToken: 'device',
        label: 'Firefox'
      });
      expect(app.accounts.rows[0].lastLoginAt.getTime()).toBeGreaterThanOrEqual(
        before
      );
    });

    test('accepts a message a client wrote with the nonce', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await custom({
        scheme: 'https',
        issuedAt: new Date(),
        expirationTime: new Date(Date.now() + 60_000),
        notBefore: new Date(Date.now() - 60_000),
        requestId: 'r1',
        resources: ['https://app.test/terms']
      });

      await expect(service.login(message, signature)).resolves.toMatchObject({
        accessToken: 'access:1:wallet'
      });
    });

    test('rejects a wallet linked to no user', async () => {
      await expect(login()).rejects.toMatchObject({
        code: ErrorCode.BlockchainWalletNotLinked,
        details: { address: ana }
      });
      expect(app.auth.registerAuthUser).not.toHaveBeenCalled();
      expect(app.auth.users).toHaveLength(0);
    });

    test('rejects a wallet whose user was deleted', async () => {
      linked(99);

      await expect(login()).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidCredentials
      });
      expect(app.accounts.rows[0].lastLoginAt).toEqual(new Date(0));
    });

    test('rejects a disabled user', async () => {
      linked(app.auth.add({ enabled: false }).id);

      await expect(login()).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidCredentials
      });
      expect(app.accounts.rows[0].lastLoginAt).toEqual(new Date(0));
    });

    test('accepts a message once', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();
      await service.login(message, signature);

      await expect(service.login(message, signature)).rejects.toMatchObject(
        rejected('nonce')
      );
      expect(app.auth.signIn).toHaveBeenCalledTimes(1);
    });

    test('accepts one of two concurrent uses of a message', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();

      const results = await Promise.allSettled([
        service.login(message, signature),
        service.login(message, signature)
      ]);

      expect(results.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'rejected'
      ]);
    });

    test('rejects a nonce the server never issued', async () => {
      linked(app.auth.add().id);
      const { message, signature } = written({ nonce: 'a'.repeat(64) });

      await expect(service.login(message, signature)).rejects.toMatchObject(
        rejected('nonce')
      );
    });

    test('rejects an expired nonce', async () => {
      use({ BLOCKCHAIN_AUTH_NONCE_TTL: 1000 });
      linked(app.auth.add().id);
      const { message, signature } = await custom();
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 2000);

      try {
        await expect(service.login(message, signature)).rejects.toMatchObject(
          rejected('nonce')
        );
      } finally {
        clock.mockRestore();
      }
    });

    test('throws the failure of the store of the nonces', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();
      jest
        .spyOn(inject(SecurityStore), 'useOneTimeToken')
        .mockRejectedValueOnce(new Error('store down'));

      await expect(service.login(message, signature)).rejects.toThrow(
        'store down'
      );
    });

    test('rejects the nonce of a link', async () => {
      const user = app.auth.add();
      linked(user.id);
      const { nonce } = await service.createLinkChallenge(user);
      const { message, signature } = written({ nonce });

      await expect(service.login(message, signature)).rejects.toMatchObject(
        rejected('nonce')
      );
      expect(app.auth.signIn).not.toHaveBeenCalled();
    });

    test.each([
      ['another statement', { statement: 'Welcome.' }],
      ['no statement', { statement: undefined }],
      ['the statement linking a wallet', { statement: LINK_STATEMENT }]
    ])('rejects a message with %s', async (_name, fields) => {
      linked(app.auth.add().id);
      const { nonce } = await service.createLoginChallenge();
      const other = written({ nonce, ...fields });

      await expect(
        service.login(other.message, other.signature)
      ).rejects.toMatchObject(rejected('statement'));
      expect(app.auth.signIn).not.toHaveBeenCalled();
      // The nonce is kept for the message of the sign-in
      const { message, signature } = written({ nonce });
      await expect(service.login(message, signature)).resolves.toBeDefined();
    });

    test('accepts a message without a statement when the config has none', async () => {
      use({ BLOCKCHAIN_AUTH_STATEMENT: ' ' });
      linked(app.auth.add().id);
      const challenge = await service.createLoginChallenge();
      const { message, signature } = written({
        nonce: challenge.nonce,
        statement: undefined
      });

      expect(challenge.statement).toBe('');
      await expect(service.login(message, signature)).resolves.toBeDefined();
      await expect(login()).resolves.toBeDefined();
    });

    test('rejects the nonce of another address', async () => {
      linked(app.auth.add().id, ivo);
      const { message } = await service.createLoginChallenge({ address: ana });
      const moved = message!.replace(ana, ivo);

      await expect(
        service.login(moved, sign(ivo, moved))
      ).rejects.toMatchObject(rejected('nonce'));
    });

    test('rejects a request of another website', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();

      await expect(
        service.login(message, signature, { origin: 'https://evil.test' })
      ).rejects.toMatchObject(rejected('domain'));
      // The nonce is kept for the website it was issued for
      await expect(
        service.login(message, signature, { origin: ORIGIN })
      ).resolves.toBeDefined();
    });

    test('rejects a message signed for another of the websites than the one of the request', async () => {
      const other = 'http://localhost:5173';
      use({ BLOCKCHAIN_AUTH_ORIGINS: [ORIGIN, other] });
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();

      await expect(
        service.login(message, signature, { origin: other })
      ).rejects.toMatchObject(rejected('domain'));
      expect(app.auth.signIn).not.toHaveBeenCalled();
      // Accepted from its own website, and from a client telling none
      await expect(
        service.login(message, signature, { origin: ORIGIN })
      ).resolves.toBeDefined();
      const local = await service.createLoginChallenge({
        address: ana,
        origin: other
      });
      await expect(
        service.login(local.message!, sign(ana, local.message!))
      ).resolves.toBeDefined();
    });

    test.each([
      ['another domain', { domain: 'evil.test' }],
      ['another port', { domain: 'app.test:8443' }],
      ['a URI of another website', { uri: 'https://evil.test/login' }],
      ['a URI that is none', { uri: 'app.test' }],
      ['another scheme', { scheme: 'http' }]
    ])('rejects a message signed for %s', async (_name, fields) => {
      linked(app.auth.add().id);
      const { message, signature } = await custom(fields);

      await expect(service.login(message, signature)).rejects.toMatchObject(
        rejected('domain')
      );
      expect(app.auth.signIn).not.toHaveBeenCalled();
    });

    test('keeps the nonce of a message signed for another website', async () => {
      linked(app.auth.add().id);
      const { nonce } = await service.createLoginChallenge();
      const phishing = written({
        nonce,
        domain: 'evil.test',
        uri: 'https://evil.test'
      });
      await expect(
        service.login(phishing.message, phishing.signature)
      ).rejects.toMatchObject(rejected('domain'));

      const { message, signature } = written({ nonce });
      await expect(service.login(message, signature)).resolves.toBeDefined();
    });

    test.each([
      [
        'an expired message',
        { expirationTime: new Date(Date.now() - 1000) },
        'expired'
      ],
      [
        'a message that is not valid yet',
        { notBefore: new Date(Date.now() + 10 * 60_000) },
        'notBefore'
      ],
      [
        'a message issued in the future',
        { issuedAt: new Date(Date.now() + 10 * 60_000) },
        'issuedAt'
      ],
      ['another version', { version: '2' }, 'message']
    ])('rejects %s', async (_name, fields, reason) => {
      linked(app.auth.add().id);
      const { message, signature } = await custom(fields);

      await expect(service.login(message, signature)).rejects.toMatchObject(
        rejected(reason)
      );
    });

    test('accepts the clock of a wallet a little ahead', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await custom({
        issuedAt: new Date(Date.now() + 30_000),
        notBefore: new Date(Date.now() + 30_000)
      });

      await expect(service.login(message, signature)).resolves.toBeDefined();
    });

    test('rejects a text that is no sign-in message', async () => {
      await expect(
        service.login('Sign in to app.test', sign(ana, 'Sign in to app.test'))
      ).rejects.toMatchObject(rejected('message'));
    });

    test('rejects a message of a chain that is not allowed', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await custom({ chainId: 1 });

      await expect(service.login(message, signature)).rejects.toMatchObject(
        rejected('chain')
      );
    });

    test('throws the failure of a driver reading the message', async () => {
      registerBlockchainDriver(
        'plain',
        class extends MockBlockchainDriver {
          override parseSignInMessage(): never {
            throw new Error('driver down');
          }
        }
      );
      use({
        BLOCKCHAIN_NETWORKS: { plain: { driver: 'plain' } },
        BLOCKCHAIN_AUTH_NETWORKS: ['plain']
      });

      await expect(service.login('message', '0x00')).rejects.toThrow(
        'driver down'
      );
    });

    test('rejects the signature of another key', async () => {
      linked(app.auth.add().id);
      const { message } = await signedLogin();

      await expect(
        service.login(message, sign(ivo, message))
      ).rejects.toMatchObject(rejected('signature'));
      expect(app.auth.signIn).not.toHaveBeenCalled();
    });

    test('rejects the signature of another message', async () => {
      linked(app.auth.add().id);
      const first = await signedLogin();
      const second = await signedLogin();

      await expect(
        service.login(second.message, first.signature)
      ).rejects.toMatchObject(rejected('signature'));
    });

    test('signs in on the chain of the message among the allowed networks', async () => {
      use({
        BLOCKCHAIN_NETWORKS: { side: { driver: 'mock', chainId: 5 } },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
        BLOCKCHAIN_AUTH_NETWORKS: ['mock', 'side']
      });
      linked(app.auth.add().id);
      const { message, signature } = await custom({ chainId: 5 });

      await expect(service.login(message, signature)).resolves.toBeDefined();
    });

    test('fails when the wallet cannot be read', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();
      app.accounts.failures.single = prismaError('P1001', 'Database down');

      await expect(service.login(message, signature)).rejects.toMatchObject({
        code: expect.stringMatching(/^DATABASE_/)
      });
      expect(app.auth.signIn).not.toHaveBeenCalled();
    });

    test('fails when the time of the sign-in cannot be stored', async () => {
      linked(app.auth.add().id);
      const { message, signature } = await signedLogin();
      app.accounts.failures.update = prismaError('P1001', 'Database down');

      await expect(service.login(message, signature)).rejects.toMatchObject({
        code: expect.stringMatching(/^DATABASE_/)
      });
    });

    describe('of a smart contract wallet', () => {
      const signedContractLogin = async (chainId?: number) => {
        const { message } = await service.createLoginChallenge({
          address: safe,
          chainId
        });
        // Signed by the key of its owner
        return { message: message!, signature: sign(ana, message!) };
      };

      test('signs in the user of the wallet on its chain', async () => {
        app.chain.contractWallet(safe, ana);
        linked(app.auth.add().id, safe, 1337);
        const { message, signature } = await signedContractLogin();

        await expect(service.login(message, signature)).resolves.toMatchObject({
          accessToken: 'access:1:wallet'
        });
      });

      test('never signs in the user of the key of the same address', async () => {
        app.chain.contractWallet(safe, ana);
        // Linked by the key of the address, i.e. on a chain where it is no contract
        linked(app.auth.add().id, safe);
        const { message, signature } = await signedContractLogin();

        await expect(service.login(message, signature)).rejects.toMatchObject({
          code: ErrorCode.BlockchainWalletNotLinked
        });
      });

      test('never signs in the user of the wallet of another chain', async () => {
        use({
          BLOCKCHAIN_NETWORKS: { side: { driver: 'mock', chainId: 5 } },
          BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
          BLOCKCHAIN_AUTH_NETWORKS: ['mock', 'side']
        });
        // The contract at the address belongs to someone else on the other chain
        mockChain('side').reset();
        mockChain('side').contractWallet(safe, ivo);
        linked(app.auth.add().id, safe, 1337);
        const { message } = await service.createLoginChallenge({
          address: safe,
          chainId: 5
        });

        await expect(
          service.login(message!, sign(ivo, message!))
        ).rejects.toMatchObject({ code: ErrorCode.BlockchainWalletNotLinked });
      });

      test('rejects its signature with the contract wallets off', async () => {
        use({ BLOCKCHAIN_AUTH_CONTRACT_WALLETS: false });
        app.chain.contractWallet(safe, ana);
        linked(app.auth.add().id, safe, 1337);
        const { message, signature } = await signedContractLogin();

        await expect(service.login(message, signature)).rejects.toMatchObject(
          rejected('signature')
        );
      });
    });

    describe('with the registration', () => {
      beforeEach(() => use({ BLOCKCHAIN_AUTH_REGISTRATION_ENABLED: true }));

      test('registers the user of a wallet under a placeholder address', async () => {
        const tokens = await login();

        expect(tokens).toMatchObject({ accessToken: 'access:1:wallet' });
        expect(app.auth.registerAuthUser).toHaveBeenCalledWith(
          AuthSource.Wallet,
          `${ana}@wallet.invalid`,
          undefined,
          undefined,
          { verifiedEmail: false }
        );
        expect(app.accounts.rows).toEqual([
          expect.objectContaining({
            provider: 'wallet',
            providerAccountId: `eip155:${ana}`,
            userId: 1
          })
        ]);
      });

      test('signs the registered user in again', async () => {
        await login();

        await expect(login()).resolves.toMatchObject({
          accessToken: 'access:1:wallet'
        });
        expect(app.auth.users).toHaveLength(1);
        expect(app.accounts.rows).toHaveLength(1);
      });

      test('uses the domain of the config for the placeholder address', async () => {
        use({
          BLOCKCHAIN_AUTH_REGISTRATION_ENABLED: true,
          BLOCKCHAIN_AUTH_EMAIL_DOMAIN: 'wallets.app.test'
        });

        await login();

        expect(app.auth.users[0].email).toBe(`${ana}@wallets.app.test`);
      });

      test('never signs in a user who took the placeholder address', async () => {
        const squatter = app.auth.add({
          email: `${ana}@wallet.invalid`,
          passwordHash: 'hash'
        });

        const tokens = await login();

        expect(tokens).toMatchObject({ accessToken: 'access:2:wallet' });
        expect(app.auth.users[1].email).toMatch(
          new RegExp(`^${ana}\\.[a-z0-9]+@wallet\\.invalid$`)
        );
        expect(app.accounts.rows[0].userId).not.toBe(squatter.id);
      });

      test('registers a smart contract wallet for its chain', async () => {
        app.chain.contractWallet(safe, ana);
        const { message } = await service.createLoginChallenge({
          address: safe
        });

        await service.login(message!, sign(ana, message!));

        expect(app.auth.users[0].email).toBe(`${safe}.1337@wallet.invalid`);
        expect(app.accounts.rows[0].providerAccountId).toBe(
          `eip155:1337:${safe}`
        );
      });

      test('registers no user when the wallet cannot be linked', async () => {
        app.accounts.failures.create = prismaError('P1001', 'Database down');

        await expect(login()).rejects.toMatchObject({
          code: expect.stringMatching(/^DATABASE_/)
        });
        expect(app.auth.users).toHaveLength(0);
        expect(app.accounts.rows).toHaveLength(0);
      });

      test('fails with the error of the registration when the wallet cannot be read after it', async () => {
        const { message, signature } = await signedLogin();
        app.auth.registerAuthUser.mockRejectedValueOnce(
          new Error('Registration failed')
        );
        let calls = 0;
        app.accounts.single = async () => {
          if (calls++ === 0) {
            return null;
          }
          throw prismaError('P1001', 'Database down');
        };

        await expect(service.login(message, signature)).rejects.toThrow(
          'Registration failed'
        );
        expect(calls).toBe(2);
        expect(app.accounts.rows).toHaveLength(0);
      });

      test('signs in the user a concurrent request registered', async () => {
        const { message, signature } = await signedLogin();
        // The other request registers the wallet between the lookup and the registration
        const other = app.auth.add({ email: 'other@test.com' });
        const single = app.accounts.single;
        let calls = 0;
        app.accounts.single = async (where) =>
          calls++ === 0 ? null : single(where);
        linked(other.id);

        const tokens = await service.login(message, signature);

        expect(tokens).toMatchObject({ accessToken: 'access:1:wallet' });
        expect(app.auth.users).toHaveLength(1);
        expect(app.accounts.rows).toHaveLength(1);
      });

      test('registers a wallet of every chain once', async () => {
        use({
          BLOCKCHAIN_AUTH_REGISTRATION_ENABLED: true,
          BLOCKCHAIN_NETWORKS: { side: { driver: 'mock', chainId: 5 } },
          BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
          BLOCKCHAIN_AUTH_NETWORKS: ['mock', 'side']
        });
        await login();
        const { message, signature } = await custom({ chainId: 5 });

        await expect(service.login(message, signature)).resolves.toMatchObject({
          accessToken: 'access:1:wallet'
        });
        expect(app.auth.users).toHaveLength(1);
      });
    });
  });

  describe('link', () => {
    const signedLink = async (userId: number, address: string = ana) => {
      const user = app.auth.users.find(({ id }) => id === userId)!;
      const { message } = await service.createLinkChallenge(user, { address });
      return { message: message!, signature: sign(address, message!) };
    };

    test('links a wallet to the user signed in', async () => {
      const user = app.auth.add();
      const { message, signature } = await signedLink(user.id as number);

      const wallet = await service.link(user, message, signature, {
        origin: ORIGIN
      });

      expect(wallet).toEqual({
        address: ana,
        linkedAt: expect.any(Date),
        lastLoginAt: expect.any(Date)
      });
      expect(app.accounts.rows).toEqual([
        expect.objectContaining({
          provider: 'wallet',
          providerAccountId: `eip155:${ana}`,
          userId: user.id
        })
      ]);
      // The wallet signs the user in from now on
      await expect(login()).resolves.toMatchObject({
        accessToken: 'access:1:wallet'
      });
    });

    test('links a smart contract wallet on its chain', async () => {
      const user = app.auth.add();
      app.chain.contractWallet(safe, ana);
      const { message } = await service.createLinkChallenge(user, {
        address: safe
      });

      const wallet = await service.link(user, message!, sign(ana, message!));

      expect(wallet).toMatchObject({ address: safe, chainId: 1337 });
    });

    test('returns a wallet the user already linked', async () => {
      const user = app.auth.add();
      linked(user.id);
      const { message, signature } = await signedLink(user.id as number);

      await expect(
        service.link(user, message, signature)
      ).resolves.toMatchObject({ address: ana });
      expect(app.accounts.rows).toHaveLength(1);
    });

    test('rejects a wallet of another user', async () => {
      const owner = app.auth.add();
      const user = app.auth.add();
      linked(owner.id);
      const { message, signature } = await signedLink(user.id as number);

      await expect(
        service.link(user, message, signature)
      ).rejects.toMatchObject({
        code: ErrorCode.BlockchainWalletLinked,
        details: { address: ana }
      });
      expect(app.accounts.rows[0].userId).toBe(owner.id);
    });

    test('rejects a message signed to sign in', async () => {
      const user = app.auth.add();
      const { message, signature } = await signedLogin();

      await expect(
        service.link(user, message, signature)
      ).rejects.toMatchObject(rejected('statement'));
      expect(app.accounts.rows).toHaveLength(0);
    });

    test('rejects a message signed to sign in, written with the nonce of a link', async () => {
      const user = app.auth.add();
      const { nonce } = await service.createLinkChallenge(user);
      const { message, signature } = written({ nonce });

      await expect(
        service.link(user, message, signature)
      ).rejects.toMatchObject(rejected('statement'));
    });

    test('rejects the nonce of a sign-in', async () => {
      const user = app.auth.add();
      const { nonce } = await service.createLoginChallenge();
      const { message, signature } = written({
        nonce,
        statement: LINK_STATEMENT
      });

      await expect(
        service.link(user, message, signature)
      ).rejects.toMatchObject(rejected('nonce'));
      expect(app.accounts.rows).toHaveLength(0);
    });

    describe('of a user with a password', () => {
      let passwordHash: string;

      beforeAll(async () => {
        passwordHash = await hashPassword('secret-1A');
      });

      test('links a wallet with the password', async () => {
        const user = app.auth.add({ passwordHash });
        const { message, signature } = await signedLink(user.id as number);

        await expect(
          service.link(user, message, signature, { password: 'secret-1A' })
        ).resolves.toMatchObject({ address: ana });
        expect(app.accounts.rows).toHaveLength(1);
      });

      // A session alone, which may be a stolen one, adds no way to sign in
      test('rejects a link without the password, keeping its nonce', async () => {
        const user = app.auth.add({ passwordHash });
        const { message, signature } = await signedLink(user.id as number);

        await expect(
          service.link(user, message, signature)
        ).rejects.toMatchObject({ code: ErrorCode.AuthPasswordRequired });
        expect(app.accounts.rows).toHaveLength(0);
        await expect(
          service.link(user, message, signature, { password: 'secret-1A' })
        ).resolves.toBeDefined();
      });

      test('rejects a wrong password', async () => {
        const user = app.auth.add({ passwordHash });
        const { message, signature } = await signedLink(user.id as number);

        await expect(
          service.link(user, message, signature, { password: 'guess' })
        ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidCredentials });
        expect(app.accounts.rows).toHaveLength(0);
      });
    });

    test('rejects the nonce of another user', async () => {
      const attacker = app.auth.add();
      const victim = app.auth.add();
      const { message, signature } = await signedLink(attacker.id as number);

      await expect(
        service.link(victim, message, signature)
      ).rejects.toMatchObject(rejected('nonce'));
      expect(app.accounts.rows).toHaveLength(0);
    });

    test('rejects the signature of another key', async () => {
      const user = app.auth.add();
      const { message } = await signedLink(user.id as number);

      await expect(
        service.link(user, message, sign(ivo, message))
      ).rejects.toMatchObject(rejected('signature'));
    });

    test('rejects a request of another website', async () => {
      const user = app.auth.add();
      const { message, signature } = await signedLink(user.id as number);

      await expect(
        service.link(user, message, signature, { origin: 'https://evil.test' })
      ).rejects.toMatchObject(rejected('domain'));
    });

    test('returns the wallet a concurrent request of the user linked', async () => {
      const user = app.auth.add();
      const { message, signature } = await signedLink(user.id as number);
      const single = app.accounts.single;
      let calls = 0;
      app.accounts.single = async (where) =>
        calls++ === 0 ? null : single(where);
      linked(user.id);

      await expect(
        service.link(user, message, signature)
      ).resolves.toMatchObject({ address: ana });
      expect(app.accounts.rows).toHaveLength(1);
    });

    test('rejects the wallet a concurrent request of another user linked', async () => {
      const owner = app.auth.add();
      const user = app.auth.add();
      const { message, signature } = await signedLink(user.id as number);
      const single = app.accounts.single;
      let calls = 0;
      app.accounts.single = async (where) =>
        calls++ === 0 ? null : single(where);
      linked(owner.id);

      await expect(
        service.link(user, message, signature)
      ).rejects.toMatchObject({ code: ErrorCode.BlockchainWalletLinked });
    });

    test('throws the failure of the database', async () => {
      const user = app.auth.add();
      const { message, signature } = await signedLink(user.id as number);
      app.accounts.failures.create = prismaError('P1001', 'Database down');

      await expect(
        service.link(user, message, signature)
      ).rejects.toMatchObject({ code: expect.stringMatching(/^DATABASE_/) });
    });

    test('fails with the error of the link when the wallet cannot be read after it', async () => {
      const user = app.auth.add();
      const { message, signature } = await signedLink(user.id as number);
      app.accounts.failures.create = new Error('Link failed');
      let calls = 0;
      app.accounts.single = async () => {
        if (calls++ === 0) {
          return null;
        }
        throw prismaError('P1001', 'Database down');
      };

      await expect(service.link(user, message, signature)).rejects.toThrow(
        'Link failed'
      );
      expect(calls).toBe(2);
    });
  });

  describe('wallets', () => {
    test('lists the wallets of the user, the first linked first', async () => {
      const user = app.auth.add();
      const other = app.auth.add();
      linked(user.id, ana);
      linked(other.id, ivo);
      linked(user.id, safe, 1337);
      app.accounts.rows.push({
        id: 9,
        provider: 'oauth2Google',
        providerAccountId: 'google-1',
        lastLoginAt: new Date(0),
        createdAt: new Date(0),
        updatedAt: new Date(0),
        userId: user.id
      });

      expect(await service.wallets(user)).toEqual([
        { address: ana, linkedAt: new Date(0), lastLoginAt: new Date(0) },
        {
          address: safe,
          chainId: 1337,
          linkedAt: new Date(2),
          lastLoginAt: new Date(0)
        }
      ]);
    });

    test('lists nothing for a user without a wallet', async () => {
      expect(await service.wallets(app.auth.add())).toEqual([]);
    });

    test('throws the failure of the database', async () => {
      app.accounts.failures.findMany = prismaError('P1001', 'Database down');

      await expect(service.wallets(app.auth.add())).rejects.toMatchObject({
        code: expect.stringMatching(/^DATABASE_/)
      });
    });
  });

  describe('unlink', () => {
    test('unlinks a wallet of a user with a password', async () => {
      const user = app.auth.add({ passwordHash: 'hash' });
      linked(user.id);

      await service.unlink(user, ana.toUpperCase().replace('0X', '0x'));

      expect(app.accounts.rows).toHaveLength(0);
      await expect(login()).rejects.toMatchObject({
        code: ErrorCode.BlockchainWalletNotLinked
      });
    });

    test('unlinks a wallet on every chain it is linked on', async () => {
      const user = app.auth.add({ passwordHash: 'hash' });
      linked(user.id, safe, 1337);
      linked(user.id, safe, 5);
      linked(user.id, ana);

      await service.unlink(user, safe);

      expect(
        app.accounts.rows.map(({ providerAccountId }) => providerAccountId)
      ).toEqual([`eip155:${ana}`]);
    });

    test('rejects a wallet that is not linked to the user', async () => {
      const owner = app.auth.add({ passwordHash: 'hash' });
      const user = app.auth.add({ passwordHash: 'hash' });
      linked(owner.id);

      await expect(service.unlink(user, ana)).rejects.toMatchObject({
        code: ErrorCode.BlockchainWalletNotLinked,
        details: { address: ana }
      });
      expect(app.accounts.rows).toHaveLength(1);
    });

    test('keeps the only sign-in of a user without a password', async () => {
      const user = app.auth.add();
      linked(user.id);

      await expect(service.unlink(user, ana)).rejects.toMatchObject({
        code: ErrorCode.BlockchainWalletRequired,
        details: { address: ana }
      });
      expect(app.accounts.rows).toHaveLength(1);
    });

    test('unlinks a wallet of a user without a password who has another one', async () => {
      const user = app.auth.add();
      linked(user.id, ana);
      linked(user.id, ivo);

      await service.unlink(user, ana);

      expect(app.accounts.rows).toHaveLength(1);
    });

    test('throws the failure of the database', async () => {
      const user = app.auth.add({ passwordHash: 'hash' });
      linked(user.id);
      app.accounts.failures.delete = prismaError('P1001', 'Database down');

      await expect(service.unlink(user, ana)).rejects.toMatchObject({
        code: expect.stringMatching(/^DATABASE_/)
      });
    });
  });

  test('stores the nonces under their own purpose', async () => {
    const store = inject(SecurityStore);
    const generate = jest.spyOn(store, 'generateOneTimeToken');

    await service.createLoginChallenge({ address: ana });

    expect(generate).toHaveBeenCalledWith(
      OneTimeTokenPurpose.WalletSignIn,
      { action: 'login', address: ana, userId: undefined },
      5 * 60_000
    );
  });
});
