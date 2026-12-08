import {
  appConfig,
  BlockchainError,
  ConfigurationError,
  createLogger,
  Environment,
  ErrorCode
} from '@appweaver/common';
import { define, inject, isDefined } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { blockchainConfig } from '../config';
import { BlockchainNetwork } from '../types';
import { BlockchainDriver, BlockchainDriverClass } from './blockchain-driver';

const logger = createLogger('blockchain');

// Matched by name, like the other contracts, since a module may load its own copy of the class
const BLOCKCHAIN_DRIVER_CONTRACT = 'BlockchainDriver';

/** The name of the built-in network of development and tests, and of its driver. */
export const MOCK_NETWORK = 'mock';

/** The driver of a network naming none. */
const DEFAULT_DRIVER = 'ethereum';

/** The packages of the known drivers, named when one is not installed. */
const DRIVER_PACKAGES: Record<string, string> = {
  ethereum: '@appweaver/ethereum'
};

const BLOCKCHAIN_DRIVERS = Symbol.for('appweaver.BlockchainDrivers');
const globals = globalThis as {
  [BLOCKCHAIN_DRIVERS]?: Map<string, BlockchainDriverClass>;
};
const registered = (globals[BLOCKCHAIN_DRIVERS] ??= new Map<
  string,
  BlockchainDriverClass
>());

/**
 * Registers a driver class under a name without a module providing it, i.e. a stub in a test. It takes precedence
 * over the driver of a module with the same name.
 *
 * @param {string} name - The name of the driver.
 * @param {BlockchainDriverClass | undefined} driver - The driver class, or `undefined` to remove it.
 */
export function registerBlockchainDriver(
  name: string,
  driver: BlockchainDriverClass | undefined
): void {
  if (driver) {
    registered.set(name, driver);
  } else {
    registered.delete(name);
  }
}

/** Resolves the networks of the `blockchain.networks` config, and creates the driver of each one once. */
export class NetworkRegistry {
  /** @internal */
  private readonly _drivers = new Map<string, Promise<BlockchainDriver>>();

  /**
   * Returns the names of the networks: the configured ones, and the built-in `mock` network outside of production.
   *
   * @return {string[]} The names.
   */
  public names(): string[] {
    const names = Object.keys(blockchainConfig.NETWORKS);
    return mockAllowed() && !names.includes(MOCK_NETWORK)
      ? [...names, MOCK_NETWORK]
      : names;
  }

  /**
   * Returns the network of a call naming none: `blockchain.defaultNetwork`, otherwise the only configured network,
   * otherwise the `mock` one.
   *
   * @return {string} The name of the network.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when several networks are configured without a default, or
   * none in production.
   */
  public defaultName(): string {
    if (blockchainConfig.DEFAULT_NETWORK) {
      return blockchainConfig.DEFAULT_NETWORK;
    }
    const names = Object.keys(blockchainConfig.NETWORKS);
    if (names.length === 1) {
      return names[0];
    }
    if (names.length === 0 && mockAllowed()) {
      return MOCK_NETWORK;
    }
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      names.length
        ? `Several blockchain networks are configured (${names.join(', ')}), set the default one in blockchain.defaultNetwork (BLOCKCHAIN_DEFAULT_NETWORK)`
        : 'No blockchain network is configured: add one to blockchain.networks, i.e. BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS'
    );
  }

  /**
   * Returns a network, completed with the defaults of the `blockchain` config.
   *
   * @param {string} [name] - The name of the network. Default: the default one.
   * @return {BlockchainNetwork} The network.
   * @throws {BlockchainError} `BLOCKCHAIN_NETWORK_UNKNOWN` for a network that is not configured.
   */
  public network(name: string = this.defaultName()): BlockchainNetwork {
    const config =
      blockchainConfig.NETWORKS[name] ??
      (name === MOCK_NETWORK && mockAllowed()
        ? { driver: MOCK_NETWORK }
        : undefined);
    if (!config) {
      throw new BlockchainError(
        ErrorCode.BlockchainNetworkUnknown,
        `No blockchain network '${name}' configured, the networks are: ${this.names().join(', ') || 'none'}`,
        { network: name }
      );
    }
    return {
      name,
      driver:
        config.driver ??
        (name === MOCK_NETWORK ? MOCK_NETWORK : DEFAULT_DRIVER),
      chain: config.chain ?? name,
      chainId: config.chainId,
      rpcUrls: config.rpcUrls ?? [],
      currency: config.currency,
      decimals: config.decimals,
      confirmations: config.confirmations ?? blockchainConfig.CONFIRMATIONS,
      pollingInterval:
        config.pollingInterval ?? blockchainConfig.POLLING_INTERVAL,
      timeout: config.timeout ?? blockchainConfig.TIMEOUT,
      maxRetries: config.maxRetries ?? blockchainConfig.MAX_RETRIES,
      explorerUrl: config.explorerUrl
    };
  }

  /**
   * Returns the driver of a network, created on its first call.
   *
   * @param {string} [name] - The name of the network. Default: the default one.
   * @return {Promise<BlockchainDriver>} The driver.
   * @throws {BlockchainError} `BLOCKCHAIN_NETWORK_UNKNOWN` for a network that is not configured.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when no enabled module provides its driver.
   */
  public driver(name: string = this.defaultName()): Promise<BlockchainDriver> {
    let driver = this._drivers.get(name);
    if (!driver) {
      driver = this.createDriver(name);
      this._drivers.set(name, driver);
      driver.catch(() => this._drivers.delete(name));
    }
    return driver;
  }

  /**
   * Finds the configured network of a chain ID, i.e. the one a sign-in message names.
   *
   * @param {number} chainId - The ID of the chain.
   * @param {string[]} [names] - The networks to look in. Default: every network.
   * @return {Promise<string | undefined>} The name of the network, `undefined` when none is of the chain.
   */
  public async findByChainId(
    chainId: number,
    names: string[] = this.names()
  ): Promise<string | undefined> {
    for (const name of names) {
      const driver = await this.driver(name);
      if ((driver.network.chainId ?? (await driver.getChainId())) === chainId) {
        return name;
      }
    }
    return undefined;
  }

  /**
   * Checks that the default network and the networks of the health check are configured.
   *
   * @return {string[]} The errors, empty when the config is valid.
   */
  public validate(): string[] {
    const errors: string[] = [];
    const check = (read: () => string) => {
      try {
        this.network(read());
      } catch (error) {
        errors.push((error as Error).message);
      }
    };
    check(() => this.defaultName());
    for (const name of blockchainConfig.HEALTH_CHECK_NETWORKS) {
      check(() => name);
    }
    return errors;
  }

  /** @internal */
  private async createDriver(name: string): Promise<BlockchainDriver> {
    const network = this.network(name);
    const Driver = await findDriver(network.driver);
    if (!Driver) {
      const pkg = DRIVER_PACKAGES[network.driver];
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `No enabled module provides the blockchain driver '${network.driver}' of the network '${name}'${
          pkg ? `, install ${pkg}` : ''
        }`
      );
    }
    logger.debug(
      { network: name, driver: network.driver, chain: network.chain },
      'Blockchain network connected'
    );
    return new Driver(network);
  }
}

/**
 * Returns the registry of the networks, the one instance the services of the module share.
 *
 * @return {NetworkRegistry} The registry.
 */
export function networkRegistry(): NetworkRegistry {
  if (!isDefined(NetworkRegistry)) {
    define(NetworkRegistry);
  }
  return inject(NetworkRegistry);
}

/** The mock network moves nothing of value, so it is never used in production. */
function mockAllowed(): boolean {
  return (appConfig.ENV as Environment) !== Environment.Production;
}

/** Finds the class of a driver: a registered one, else the provider of an enabled module. */
async function findDriver(
  name: string
): Promise<BlockchainDriverClass | undefined> {
  const driver = registered.get(name);
  if (driver) {
    return driver;
  }
  const provider = context.modules.enabled
    .flatMap((module) => module.providers ?? [])
    .find(
      (entry) =>
        entry.contract.name === BLOCKCHAIN_DRIVER_CONTRACT &&
        entry.name === name
    );
  if (provider) {
    return driverClass(await provider.load());
  }
  // The mock driver is built in, also without the module discovered, i.e. in a unit test
  if (name === MOCK_NETWORK) {
    return driverClass(await import('./mock-driver'));
  }
  return undefined;
}

/** The driver class a module exports, the first export with a `getBlockNumber` method. */
function driverClass(exports: unknown): BlockchainDriverClass | undefined {
  return Object.values(exports as Record<string, unknown>).find(
    (value): value is BlockchainDriverClass =>
      typeof value === 'function' &&
      typeof (value as { prototype?: { getBlockNumber?: unknown } }).prototype
        ?.getBlockNumber === 'function'
  );
}
