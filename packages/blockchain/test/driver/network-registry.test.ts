import { configOverrides, createLogger, defineModule } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import { BlockchainDriver } from '../../driver/blockchain-driver';
import { MockBlockchainDriver } from '../../driver/mock-driver';
import {
  MOCK_NETWORK,
  NetworkRegistry,
  networkRegistry,
  registerBlockchainDriver
} from '../../driver/network-registry';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';

const logger = createLogger('blockchain');

/** A driver of a module, with the chain ID of its config or one its node answers. */
class AcmeDriver extends MockBlockchainDriver {
  static created = 0;

  constructor(network: ConstructorParameters<typeof MockBlockchainDriver>[0]) {
    super(network);
    AcmeDriver.created++;
    // A driver that does not know the chain of its network before asking its node
    (this.network as { chainId?: number }).chainId = network.chainId;
  }

  override getChainId = jest.fn(async () => 777);
}

describe('network registry', () => {
  let registry: NetworkRegistry;

  beforeEach(() => {
    resetContext();
    clearBlockchainOverrides();
    jest.spyOn(logger, 'debug').mockImplementation();
    AcmeDriver.created = 0;
    registry = new NetworkRegistry();
  });

  afterEach(() => {
    clearBlockchainOverrides();
    delete configOverrides.APP_ENV;
    registerBlockchainDriver('acme', undefined);
    registerBlockchainDriver('ethereum', undefined);
    jest.restoreAllMocks();
  });

  afterAll(() => {
    resetContext();
  });

  describe('names', () => {
    test('lists the configured networks and the mock one outside of production', () => {
      expect(registry.names()).toEqual([MOCK_NETWORK]);

      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {}, mock: {} };
      expect(registry.names()).toEqual(['mainnet', 'mock']);

      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {} };
      expect(registry.names()).toEqual(['mainnet', 'mock']);
      configOverrides.APP_ENV = 'prod';
      expect(registry.names()).toEqual(['mainnet']);
    });
  });

  describe('defaultName', () => {
    test('returns the default, the only network, or the mock one', () => {
      expect(registry.defaultName()).toBe('mock');

      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {} };
      expect(registry.defaultName()).toBe('mainnet');

      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {}, sepolia: {} };
      configOverrides.BLOCKCHAIN_DEFAULT_NETWORK = 'sepolia';
      expect(registry.defaultName()).toBe('sepolia');
    });

    test('throws without a default among several networks, or without one in production', () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {}, sepolia: {} };
      expect(() => registry.defaultName()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining('(mainnet, sepolia)')
        })
      );

      configOverrides.BLOCKCHAIN_NETWORKS = {};
      configOverrides.APP_ENV = 'prod';
      expect(() => registry.defaultName()).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining(
            'No blockchain network is configured'
          )
        })
      );
    });
  });

  describe('network', () => {
    test('completes a network with the defaults of the config', () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { sepolia: {} };

      expect(registry.network()).toEqual({
        name: 'sepolia',
        driver: 'ethereum',
        chain: 'sepolia',
        chainId: undefined,
        rpcUrls: [],
        currency: undefined,
        decimals: undefined,
        confirmations: 3,
        pollingInterval: 4000,
        timeout: 30000,
        maxRetries: 2,
        explorerUrl: undefined
      });
    });

    test('keeps the values of the network over the defaults', () => {
      const network = {
        driver: 'acme',
        chain: 'acme-main',
        chainId: 99,
        rpcUrls: ['https://rpc.test'],
        currency: 'ACM',
        decimals: 9,
        confirmations: 0,
        pollingInterval: 250,
        timeout: 1000,
        maxRetries: 0,
        explorerUrl: 'https://scan.test'
      };
      configOverrides.BLOCKCHAIN_NETWORKS = { acme: network, other: {} };
      configOverrides.BLOCKCHAIN_CONFIRMATIONS = 12;

      expect(registry.network('acme')).toEqual({ name: 'acme', ...network });
      expect(registry.network('other').confirmations).toBe(12);
    });

    test('knows the built-in mock network', () => {
      expect(registry.network('mock')).toMatchObject({
        name: 'mock',
        driver: 'mock',
        chain: 'mock'
      });
    });

    test('keeps a configured mock network on the mock driver, unless it names another', () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { mock: { confirmations: 0 } };
      expect(registry.network('mock')).toMatchObject({
        driver: 'mock',
        confirmations: 0
      });

      configOverrides.BLOCKCHAIN_NETWORKS = {
        mock: { driver: 'acme' },
        mainnet: {}
      };
      expect(registry.network('mock').driver).toBe('acme');
      expect(registry.network('mainnet').driver).toBe('ethereum');
    });

    test('throws for an unknown network, the mock one in production', () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {} };
      expect(() => registry.network('goerli')).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_NETWORK_UNKNOWN',
          message: expect.stringContaining('the networks are: mainnet, mock'),
          details: { network: 'goerli' }
        })
      );

      configOverrides.BLOCKCHAIN_NETWORKS = {};
      configOverrides.APP_ENV = 'prod';
      expect(() => registry.network('mock')).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_NETWORK_UNKNOWN',
          message: expect.stringContaining('the networks are: none')
        })
      );
    });
  });

  describe('driver', () => {
    test('creates the built-in mock driver once', async () => {
      const driver = await registry.driver();

      expect(driver).toBeInstanceOf(MockBlockchainDriver);
      expect(driver.network).toMatchObject({ name: 'mock', chainId: 1337 });
      expect(await registry.driver('mock')).toBe(driver);
    });

    test('creates a driver of each network with the driver of a module', async () => {
      const load = jest.fn(async () => ({ helper: () => 1, AcmeDriver }));
      context.modules.enabled.push(
        defineModule({ name: 'no-providers' }),
        defineModule({
          name: 'acme-blockchain',
          providers: [
            { contract: class Queue {}, name: 'acme', load },
            { contract: BlockchainDriver, name: 'other', load },
            { contract: BlockchainDriver, name: 'acme', load }
          ]
        })
      );
      configOverrides.BLOCKCHAIN_NETWORKS = {
        one: { driver: 'acme', chainId: 1 },
        two: { driver: 'acme', chainId: 2 }
      };

      const [one, again, two] = await Promise.all([
        registry.driver('one'),
        registry.driver('one'),
        registry.driver('two')
      ]);

      expect(one).toBeInstanceOf(AcmeDriver);
      expect(again).toBe(one);
      expect(two).not.toBe(one);
      expect(two.network).toMatchObject({ name: 'two', chainId: 2 });
      expect(AcmeDriver.created).toBe(2);
    });

    test('prefers a registered driver over the one of a module', async () => {
      const load = jest.fn(async () => ({ MockBlockchainDriver }));
      context.modules.enabled.push(
        defineModule({
          name: 'acme-blockchain',
          providers: [{ contract: BlockchainDriver, name: 'acme', load }]
        })
      );
      registerBlockchainDriver('acme', AcmeDriver);
      configOverrides.BLOCKCHAIN_NETWORKS = { acme: { driver: 'acme' } };

      expect(await registry.driver('acme')).toBeInstanceOf(AcmeDriver);
      expect(load).not.toHaveBeenCalled();

      registerBlockchainDriver('acme', undefined);
      const other = new NetworkRegistry();
      expect(await other.driver('acme')).not.toBeInstanceOf(AcmeDriver);
      expect(load).toHaveBeenCalledTimes(1);
    });

    test('names the package of a known driver that is not installed', async () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {} };

      await expect(registry.driver('mainnet')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message:
          "No enabled module provides the blockchain driver 'ethereum' of the network 'mainnet', install @appweaver/ethereum"
      });
    });

    test('throws for a driver no module provides, or a module exporting none', async () => {
      context.modules.enabled.push(
        defineModule({
          name: 'broken-blockchain',
          providers: [
            {
              contract: BlockchainDriver,
              name: 'broken',
              load: async () => ({ helper: () => 1, value: 2 })
            }
          ]
        })
      );
      configOverrides.BLOCKCHAIN_NETWORKS = {
        solana: { driver: 'solana' },
        broken: { driver: 'broken' }
      };

      await expect(registry.driver('solana')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message:
          "No enabled module provides the blockchain driver 'solana' of the network 'solana'"
      });
      await expect(registry.driver('broken')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID'
      });
    });

    test('creates the driver again after a failure', async () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { acme: { driver: 'acme' } };
      await expect(registry.driver('acme')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID'
      });

      registerBlockchainDriver('acme', AcmeDriver);

      expect(await registry.driver('acme')).toBeInstanceOf(AcmeDriver);
    });

    test('throws for an unknown network', async () => {
      await expect(registry.driver('goerli')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_NETWORK_UNKNOWN'
      });
    });

    test('refuses the mock driver in production', async () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { fake: { driver: 'mock' } };
      configOverrides.APP_ENV = 'prod';

      await expect(registry.driver('fake')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringContaining('not available in production')
      });
    });
  });

  describe('findByChainId', () => {
    beforeEach(() => {
      registerBlockchainDriver('acme', AcmeDriver);
      configOverrides.BLOCKCHAIN_NETWORKS = {
        one: { driver: 'acme', chainId: 1 },
        asked: { driver: 'acme' }
      };
    });

    test('finds the network of a chain among every network', async () => {
      expect(await registry.findByChainId(1)).toBe('one');
      expect(await registry.findByChainId(1337)).toBe('mock');
      expect(await registry.findByChainId(5)).toBeUndefined();
    });

    test('asks the node of a network that does not know its chain', async () => {
      const asked = (await registry.driver('asked')) as AcmeDriver;

      expect(await registry.findByChainId(777)).toBe('asked');
      expect(asked.getChainId).toHaveBeenCalled();
      expect(
        ((await registry.driver('one')) as AcmeDriver).getChainId
      ).not.toHaveBeenCalled();
    });

    test('looks in the given networks only', async () => {
      expect(
        await registry.findByChainId(1, ['asked', 'mock'])
      ).toBeUndefined();
      expect(await registry.findByChainId(1, ['one'])).toBe('one');
    });
  });

  describe('validate', () => {
    test('accepts the built-in network and a valid config', () => {
      expect(registry.validate()).toEqual([]);

      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {}, sepolia: {} };
      configOverrides.BLOCKCHAIN_DEFAULT_NETWORK = 'sepolia';
      configOverrides.BLOCKCHAIN_HEALTH_CHECK_NETWORKS = ['mainnet'];
      expect(registry.validate()).toEqual([]);
    });

    test('lists a missing default and the unknown networks', () => {
      configOverrides.BLOCKCHAIN_NETWORKS = { mainnet: {}, sepolia: {} };
      configOverrides.BLOCKCHAIN_HEALTH_CHECK_NETWORKS = ['mainnet', 'goerli'];

      expect(registry.validate()).toEqual([
        expect.stringContaining('Several blockchain networks are configured'),
        expect.stringContaining("No blockchain network 'goerli' configured")
      ]);

      configOverrides.BLOCKCHAIN_HEALTH_CHECK_NETWORKS = [];
      configOverrides.BLOCKCHAIN_DEFAULT_NETWORK = 'goerli';
      expect(registry.validate()).toEqual([
        expect.stringContaining("No blockchain network 'goerli' configured")
      ]);
    });
  });
});

describe('networkRegistry', () => {
  test('returns the one registry of the context', () => {
    resetContext();

    const registry = networkRegistry();

    expect(registry).toBeInstanceOf(NetworkRegistry);
    expect(networkRegistry()).toBe(registry);

    resetContext();
    expect(networkRegistry()).not.toBe(registry);
    resetContext();
  });
});

describe('registerBlockchainDriver', () => {
  afterEach(() => {
    clearBlockchainOverrides();
    registerBlockchainDriver('acme', undefined);
  });

  test('registers and removes a driver', async () => {
    configOverrides.BLOCKCHAIN_NETWORKS = { acme: { driver: 'acme' } };
    registerBlockchainDriver('acme', AcmeDriver);
    expect(await new NetworkRegistry().driver('acme')).toBeInstanceOf(
      AcmeDriver
    );

    registerBlockchainDriver('acme', undefined);
    await expect(new NetworkRegistry().driver('acme')).rejects.toMatchObject({
      code: 'CONFIGURATION_INVALID'
    });
  });
});
