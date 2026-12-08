import { configOverrides } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { mockAddress } from '../../driver/mock-driver';
import { NetworkRegistry } from '../../driver/network-registry';
import {
  MOCK_WALLET,
  MOCK_WALLET_KEY,
  registerWalletSigner,
  WalletRegistry
} from '../../wallet/wallet-registry';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';

const KEY = `0x${'11'.repeat(32)}`;
const SIGNER_ADDRESS = '0x00000000000000000000000000000000000000AA';

describe('wallet registry', () => {
  let registry: WalletRegistry;
  let networks: NetworkRegistry;

  beforeEach(() => {
    resetContext();
    clearBlockchainOverrides();
    registry = new WalletRegistry();
    networks = new NetworkRegistry();
  });

  afterEach(() => {
    clearBlockchainOverrides();
    delete configOverrides.APP_ENV;
    registerWalletSigner('kms', undefined);
  });

  afterAll(() => {
    resetContext();
  });

  describe('names', () => {
    test('lists the configured wallets and the mock one outside of production', () => {
      expect(registry.names()).toEqual([MOCK_WALLET]);

      configOverrides.BLOCKCHAIN_WALLETS = { treasury: {}, mock: {} };
      expect(registry.names()).toEqual(['treasury', 'mock']);

      configOverrides.BLOCKCHAIN_WALLETS = { treasury: {} };
      expect(registry.names()).toEqual(['treasury', 'mock']);
      configOverrides.APP_ENV = 'prod';
      expect(registry.names()).toEqual(['treasury']);
    });
  });

  describe('defaultName', () => {
    test('returns the default, the only wallet, or the mock one', () => {
      expect(registry.defaultName()).toBe('mock');

      configOverrides.BLOCKCHAIN_WALLETS = { treasury: {} };
      expect(registry.defaultName()).toBe('treasury');

      configOverrides.BLOCKCHAIN_WALLETS = { treasury: {}, payouts: {} };
      configOverrides.BLOCKCHAIN_DEFAULT_WALLET = 'payouts';
      expect(registry.defaultName()).toBe('payouts');
    });

    test('throws without a default among several wallets, or without one in production', () => {
      configOverrides.BLOCKCHAIN_WALLETS = { treasury: {}, payouts: {} };
      expect(() => registry.defaultName()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining('(treasury, payouts)')
        })
      );

      configOverrides.BLOCKCHAIN_WALLETS = {};
      configOverrides.APP_ENV = 'prod';
      expect(() => registry.defaultName()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining('No blockchain wallet is configured')
        })
      );
    });
  });

  describe('config', () => {
    test('returns a wallet with the first account of its phrase by default', () => {
      configOverrides.BLOCKCHAIN_WALLETS = {
        treasury: { mnemonic: 'test test junk', maxAmount: '1.5' },
        payouts: { privateKey: KEY, accountIndex: 3, signer: 'kms' }
      };
      configOverrides.BLOCKCHAIN_DEFAULT_WALLET = 'treasury';

      expect(registry.config()).toEqual({
        name: 'treasury',
        privateKey: undefined,
        mnemonic: 'test test junk',
        accountIndex: 0,
        signer: undefined,
        maxAmount: '1.5'
      });
      expect(registry.config('payouts')).toEqual({
        name: 'payouts',
        privateKey: KEY,
        mnemonic: undefined,
        accountIndex: 3,
        signer: 'kms',
        maxAmount: undefined
      });
    });

    test('knows the built-in mock wallet, unless one is configured under its name', () => {
      expect(registry.config()).toMatchObject({
        name: 'mock',
        privateKey: MOCK_WALLET_KEY
      });

      configOverrides.BLOCKCHAIN_WALLETS = { mock: { privateKey: KEY } };
      expect(registry.config('mock').privateKey).toBe(KEY);
    });

    test('throws for an unknown wallet, the mock one in production', () => {
      configOverrides.BLOCKCHAIN_WALLETS = { treasury: {} };
      expect(() => registry.config('payouts')).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_WALLET_UNKNOWN',
          message: expect.stringContaining('the wallets are: treasury, mock'),
          details: { wallet: 'payouts' }
        })
      );

      configOverrides.BLOCKCHAIN_WALLETS = {};
      configOverrides.APP_ENV = 'prod';
      expect(() => registry.config('mock')).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_WALLET_UNKNOWN',
          message: expect.stringContaining('the wallets are: none')
        })
      );
    });
  });

  describe('account', () => {
    test('creates the account of the default wallet once per network', async () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { other: { driver: 'mock' } };
      const driver = await networks.driver('mock');
      const other = await networks.driver('other');
      const createAccount = jest.spyOn(driver, 'createAccount');

      const account = await registry.account(undefined, driver);

      expect(account.address).toBe(mockAddress(MOCK_WALLET_KEY));
      expect(await registry.account('mock', driver)).toBe(account);
      expect(createAccount).toHaveBeenCalledTimes(1);
      expect(createAccount).toHaveBeenCalledWith({
        privateKey: MOCK_WALLET_KEY
      });
      expect(await registry.account('mock', other)).not.toBe(account);
    });

    test('creates the account of a private key and of a recovery phrase', async () => {
      configOverrides.BLOCKCHAIN_WALLETS = {
        key: { privateKey: KEY },
        phrase: { mnemonic: 'test test junk', accountIndex: 2 }
      };
      const driver = await networks.driver('mock');
      const createAccount = jest.spyOn(driver, 'createAccount');

      expect((await registry.account('key', driver)).address).toBe(
        mockAddress(KEY)
      );
      const source = { mnemonic: 'test test junk', accountIndex: 2 };
      expect(await registry.account('phrase', driver)).toEqual(
        await driver.createAccount(source)
      );
      expect(createAccount).toHaveBeenCalledWith(source);
    });

    test('creates the account of a registered signer, preferred over a key', async () => {
      const signer = { address: SIGNER_ADDRESS, sign: jest.fn() };
      const factory = jest.fn(async () => signer);
      registerWalletSigner('kms', factory);
      configOverrides.BLOCKCHAIN_WALLETS = {
        vault: { signer: 'kms', privateKey: KEY }
      };
      const driver = await networks.driver('mock');

      const account = await registry.account('vault', driver);

      expect(account).toEqual({
        address: SIGNER_ADDRESS.toLowerCase(),
        signer
      });
      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'vault', signer: 'kms' })
      );
    });

    test('throws for a signer that is not registered, creating the account once it is', async () => {
      configOverrides.BLOCKCHAIN_WALLETS = { vault: { signer: 'kms' } };
      const driver = await networks.driver('mock');

      await expect(registry.account('vault', driver)).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringContaining(
          "names the signer 'kms', which is not registered with registerWalletSigner"
        )
      });

      registerWalletSigner('kms', () => ({
        address: SIGNER_ADDRESS,
        sign: jest.fn()
      }));
      expect((await registry.account('vault', driver)).address).toBe(
        SIGNER_ADDRESS.toLowerCase()
      );
    });

    test('throws for a wallet without a key', async () => {
      configOverrides.BLOCKCHAIN_WALLETS = { empty: {} };
      const driver = await networks.driver('mock');

      await expect(registry.account('empty', driver)).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message:
          "The blockchain wallet 'empty' has no key: set blockchain.wallets.empty.privateKey (BLOCKCHAIN_WALLETS_EMPTY_PRIVATE_KEY)"
      });
    });

    test('throws for an unknown wallet', async () => {
      const driver = await networks.driver('mock');

      expect(() => registry.account('payouts', driver)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_WALLET_UNKNOWN' })
      );
    });
  });

  describe('validate', () => {
    test('accepts the built-in wallet and the wallets with one key each', () => {
      expect(registry.validate()).toEqual([]);

      configOverrides.BLOCKCHAIN_WALLETS = {
        key: { privateKey: KEY, maxAmount: '0.5' },
        phrase: { mnemonic: 'test test junk', maxAmount: '100' },
        vault: { signer: 'kms' }
      };
      configOverrides.BLOCKCHAIN_DEFAULT_WALLET = 'key';
      expect(registry.validate()).toEqual([]);
    });

    test('lists an unknown default and the wallets with no key or several', () => {
      configOverrides.BLOCKCHAIN_WALLETS = {
        empty: {},
        both: { privateKey: KEY, mnemonic: 'test test junk' }
      };
      configOverrides.BLOCKCHAIN_DEFAULT_WALLET = 'payouts';

      expect(registry.validate()).toEqual([
        expect.stringContaining("No blockchain wallet 'payouts' configured"),
        "The blockchain wallet 'empty' needs one of blockchain.wallets.empty.privateKey (BLOCKCHAIN_WALLETS_EMPTY_PRIVATE_KEY), blockchain.wallets.empty.mnemonic (BLOCKCHAIN_WALLETS_EMPTY_MNEMONIC), blockchain.wallets.empty.signer (BLOCKCHAIN_WALLETS_EMPTY_SIGNER)",
        expect.stringContaining("The blockchain wallet 'both' needs one of")
      ]);
    });

    test.each(['0,5', '-1', '.5', '1.', '1e3', 'all', ''])(
      'lists the limit %p, which is not a positive decimal number',
      (maxAmount) => {
        configOverrides.BLOCKCHAIN_WALLETS = {
          hotWallet: { privateKey: KEY, maxAmount }
        };

        expect(registry.validate()).toEqual([
          `The limit '${maxAmount}' of blockchain.wallets.hotWallet.maxAmount (BLOCKCHAIN_WALLETS_HOT_WALLET_MAX_AMOUNT) is not a positive decimal number`
        ]);
      }
    );

    test('names the variable of a wallet with a dash in its name', () => {
      configOverrides.BLOCKCHAIN_WALLETS = { 'hot-wallet': {} };

      expect(registry.validate()).toEqual([
        expect.stringContaining(
          'blockchain.wallets.hot-wallet.signer (BLOCKCHAIN_WALLETS_HOT_WALLET_SIGNER)'
        )
      ]);
    });
  });
});

describe('registerWalletSigner', () => {
  afterEach(() => {
    clearBlockchainOverrides();
    registerWalletSigner('kms', undefined);
  });

  test('registers and removes a signer', async () => {
    configOverrides.BLOCKCHAIN_WALLETS = { vault: { signer: 'kms' } };
    const driver = await new NetworkRegistry().driver('mock');
    registerWalletSigner('kms', () => ({
      address: SIGNER_ADDRESS,
      sign: jest.fn()
    }));
    await expect(
      new WalletRegistry().account('vault', driver)
    ).resolves.toMatchObject({ address: SIGNER_ADDRESS.toLowerCase() });

    registerWalletSigner('kms', undefined);

    await expect(
      new WalletRegistry().account('vault', driver)
    ).rejects.toMatchObject({ code: 'CONFIGURATION_INVALID' });
  });
});
