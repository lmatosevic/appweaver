import { AuthSource } from '@appweaver/common';
import { WALLET_PROVIDER, WalletAccounts } from '../../auth/wallet-accounts';
import { mockAddress, mockChain } from '../../driver/mock-driver';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';
import { useWalletAuth, WalletAuthApp } from '../fixtures/wallet-auth-app';

const ana = mockAddress('ana');
const safe = mockAddress('safe');

describe('WalletAccounts', () => {
  let app: WalletAuthApp;
  let accounts: WalletAccounts;

  const use = (options: Parameters<typeof useWalletAuth>[1] = {}) => {
    app = useWalletAuth(
      { BLOCKCHAIN_NETWORKS: { other: { driver: 'mock' } } },
      options
    );
    mockChain('other').chainId = 5;
    accounts = new WalletAccounts();
  };

  /** Links a wallet to a user, as a sign-in of it did before. */
  const linked = (
    userId: unknown,
    providerAccountId: string,
    provider: string = WALLET_PROVIDER
  ) =>
    app.accounts.rows.push({
      id: app.accounts.rows.length + 1,
      provider,
      providerAccountId,
      lastLoginAt: new Date(0),
      createdAt: new Date(app.accounts.rows.length),
      updatedAt: new Date(0),
      userId
    });

  beforeEach(() => use());

  afterAll(clearBlockchainOverrides);

  test('names the provider of the wallets after their auth source', () => {
    expect(WALLET_PROVIDER).toBe(AuthSource.Wallet);
  });

  describe('accountId', () => {
    test('is of every chain for a key, of its chain for a smart contract wallet', () => {
      const address = ana.toUpperCase().replace('0X', '0x');

      expect(accounts.accountId('eip155', address, 'key', 1)).toBe(
        `eip155:${ana}`
      );
      expect(accounts.accountId('eip155', address, 'contract', 1)).toBe(
        `eip155:1:${ana}`
      );
    });
  });

  describe('findUser', () => {
    test('finds the user of a wallet signing with its key, on every chain', async () => {
      linked(7, `eip155:${ana}`);

      expect(await accounts.findUser('eip155', ana, 1337)).toBe(7);
      expect(await accounts.findUser('eip155', ana, 5)).toBe(7);
      expect(await accounts.findUser('eip155', ana)).toBe(7);
    });

    test('finds the user of a smart contract wallet on its chain only', async () => {
      linked(8, `eip155:5:${safe}`);

      expect(await accounts.findUser('eip155', safe, 5)).toBe(8);
      expect(await accounts.findUser('eip155', safe, 1337)).toBeNull();
      expect(await accounts.findUser('eip155', safe)).toBeNull();
    });

    test('returns null for a wallet linked to no user', async () => {
      linked(7, `eip155:${ana}`, 'github');

      expect(await accounts.findUser('eip155', ana, 1337)).toBeNull();
    });

    test.each([
      ['the ConnectedAccount table', { accounts: false }],
      ['an auth model', { authModel: false }]
    ])('returns null without %s', async (_, options) => {
      use(options);

      expect(await accounts.findUser('eip155', ana, 1337)).toBeNull();
    });
  });

  describe('wallets', () => {
    test('returns the wallets of a user, the first linked first', async () => {
      linked(7, `eip155:${ana}`);
      linked(7, '12345', 'github');
      linked(8, `eip155:${mockAddress('ivo')}`);
      linked(7, `eip155:5:${safe}`);

      expect(await accounts.wallets(7)).toEqual([
        { address: ana, linkedAt: new Date(0), lastLoginAt: new Date(0) },
        {
          address: safe,
          chainId: 5,
          linkedAt: new Date(3),
          lastLoginAt: new Date(0)
        }
      ]);
      expect(await accounts.wallets(9)).toEqual([]);
    });

    test('returns none without the ConnectedAccount table', async () => {
      use({ accounts: false });

      expect(await accounts.wallets(7)).toEqual([]);
    });
  });

  describe('BlockchainService', () => {
    test('finds the user of a wallet on the network of the call', async () => {
      linked(7, `eip155:${ana}`);
      linked(8, `eip155:5:${safe}`);
      const address = ana.toUpperCase().replace('0X', '0x');

      expect(
        await app.blockchain.findWalletUser(address, { network: 'mock' })
      ).toBe(7);
      // The only configured network is the default one
      expect(await app.blockchain.findWalletUser(safe)).toBe(8);
      expect(
        await app.blockchain.findWalletUser(safe, { network: 'mock' })
      ).toBeNull();
    });

    test('returns the wallets linked to a user', async () => {
      linked(7, `eip155:${ana}`);

      expect(await app.blockchain.getLinkedWallets(7)).toEqual([
        { address: ana, linkedAt: new Date(0), lastLoginAt: new Date(0) }
      ]);
    });
  });
});
