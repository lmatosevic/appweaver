import {
  appConfig,
  BlockchainError,
  camelToSnakeCase,
  ConfigurationError,
  Environment,
  ErrorCode
} from '@appweaver/common';
import { blockchainConfig } from '../config';
import { BlockchainDriver } from '../driver/blockchain-driver';
import {
  WalletAccount,
  WalletConfig,
  WalletSignerFactory,
  WalletSource
} from '../types';

/** The name of the built-in wallet of development and tests, funded on the `mock` network. */
export const MOCK_WALLET = 'mock';

/** The key of the built-in wallet, worth nothing on a real chain. */
export const MOCK_WALLET_KEY = `0x${'42'.repeat(32)}`;

const WALLET_SIGNERS = Symbol.for('appweaver.BlockchainWalletSigners');
const globals = globalThis as {
  [WALLET_SIGNERS]?: Map<string, WalletSignerFactory>;
};
const signers = (globals[WALLET_SIGNERS] ??= new Map<
  string,
  WalletSignerFactory
>());

/**
 * Registers a signer keeping the keys of the wallets outside of the application, i.e. in a key management service
 * or a hardware module. A wallet of the `blockchain.wallets` config uses it by naming it in its `signer`.
 *
 * @example
 * registerWalletSigner('kms', async (wallet) => ({
 *   address: await kmsAddress(wallet.name),
 *   sign: (digest) => kmsSign(wallet.name, digest)
 * }));
 *
 * @param {string} name - The name of the signer.
 * @param {WalletSignerFactory | undefined} factory - Creates the signer of a wallet, or `undefined` to remove it.
 */
export function registerWalletSigner(
  name: string,
  factory: WalletSignerFactory | undefined
): void {
  if (factory) {
    signers.set(name, factory);
  } else {
    signers.delete(name);
  }
}

/** Resolves the wallets of the `blockchain.wallets` config, and creates the account of each one once per network. */
export class WalletRegistry {
  /** @internal */
  private readonly _accounts = new Map<string, Promise<WalletAccount>>();

  /**
   * Returns the names of the wallets: the configured ones, and the built-in `mock` wallet outside of production.
   *
   * @return {string[]} The names.
   */
  public names(): string[] {
    const names = Object.keys(blockchainConfig.WALLETS);
    return mockAllowed() && !names.includes(MOCK_WALLET)
      ? [...names, MOCK_WALLET]
      : names;
  }

  /**
   * Returns the wallet of a call naming none: `blockchain.defaultWallet`, otherwise the only configured wallet,
   * otherwise the `mock` one.
   *
   * @return {string} The name of the wallet.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` when several wallets are configured without a default, or
   * none in production.
   */
  public defaultName(): string {
    if (blockchainConfig.DEFAULT_WALLET) {
      return blockchainConfig.DEFAULT_WALLET;
    }
    const names = Object.keys(blockchainConfig.WALLETS);
    if (names.length === 1) {
      return names[0];
    }
    if (names.length === 0 && mockAllowed()) {
      return MOCK_WALLET;
    }
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      names.length
        ? `Several blockchain wallets are configured (${names.join(', ')}), set the default one in blockchain.defaultWallet (BLOCKCHAIN_DEFAULT_WALLET)`
        : 'No blockchain wallet is configured: add one to blockchain.wallets, i.e. BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY'
    );
  }

  /**
   * Returns the config of a wallet.
   *
   * @param {string} [name] - The name of the wallet. Default: the default one.
   * @return {WalletConfig} The config.
   * @throws {BlockchainError} `BLOCKCHAIN_WALLET_UNKNOWN` for a wallet that is not configured.
   */
  public config(name: string = this.defaultName()): WalletConfig {
    const config =
      blockchainConfig.WALLETS[name] ??
      (name === MOCK_WALLET && mockAllowed()
        ? { privateKey: MOCK_WALLET_KEY }
        : undefined);
    if (!config) {
      throw new BlockchainError(
        ErrorCode.BlockchainWalletUnknown,
        `No blockchain wallet '${name}' configured, the wallets are: ${this.names().join(', ') || 'none'}`,
        { wallet: name }
      );
    }
    return {
      name,
      privateKey: config.privateKey,
      mnemonic: config.mnemonic,
      accountIndex: config.accountIndex ?? 0,
      signer: config.signer,
      maxValue: config.maxValue
    };
  }

  /**
   * Returns the account of a wallet on the network of a driver, created on its first call.
   *
   * @param {string | undefined} name - The name of the wallet, the default one when missing.
   * @param {BlockchainDriver} driver - The driver of the network.
   * @return {Promise<WalletAccount>} The account.
   * @throws {BlockchainError} `BLOCKCHAIN_WALLET_UNKNOWN` for a wallet that is not configured.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a wallet without a key, or naming an unknown signer.
   */
  public account(
    name: string | undefined,
    driver: BlockchainDriver
  ): Promise<WalletAccount> {
    const wallet = this.config(name);
    const key = `${driver.network.name}:${wallet.name}`;
    let account = this._accounts.get(key);
    if (!account) {
      account = this.source(wallet).then((source) =>
        driver.createAccount(source)
      );
      this._accounts.set(key, account);
      account.catch(() => this._accounts.delete(key));
    }
    return account;
  }

  /**
   * Checks that the default wallet and the keys of the wallets are configured.
   *
   * @return {string[]} The errors, empty when the config is valid.
   */
  public validate(): string[] {
    const errors: string[] = [];
    if (blockchainConfig.DEFAULT_WALLET) {
      try {
        this.config(blockchainConfig.DEFAULT_WALLET);
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    for (const name of Object.keys(blockchainConfig.WALLETS)) {
      const wallet = this.config(name);
      const sources = [wallet.privateKey, wallet.mnemonic, wallet.signer];
      if (sources.filter(Boolean).length !== 1) {
        errors.push(
          `The blockchain wallet '${name}' needs one of ${[
            'privateKey',
            'mnemonic',
            'signer'
          ]
            .map((property) => walletConfigKey(name, property))
            .join(', ')}`
        );
      }
    }
    return errors;
  }

  /** @internal */
  private async source(wallet: WalletConfig): Promise<WalletSource> {
    if (wallet.signer) {
      const factory = signers.get(wallet.signer);
      if (!factory) {
        throw new ConfigurationError(
          ErrorCode.ConfigurationInvalid,
          `The blockchain wallet '${wallet.name}' names the signer '${wallet.signer}', which is not registered with registerWalletSigner`
        );
      }
      return { signer: await factory(wallet) };
    }
    if (wallet.privateKey) {
      return { privateKey: wallet.privateKey };
    }
    if (wallet.mnemonic) {
      return { mnemonic: wallet.mnemonic, accountIndex: wallet.accountIndex };
    }
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The blockchain wallet '${wallet.name}' has no key: set ${walletConfigKey(wallet.name, 'privateKey')}`
    );
  }
}

/**
 * Names the config key and the variable of a property of a wallet, for the message of a missing one.
 *
 * @param {string} wallet - The name of the wallet.
 * @param {string} property - The property in camelCase, i.e. `privateKey`.
 * @return {string} The key and the variable, i.e.
 * `blockchain.wallets.treasury.privateKey (BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY)`.
 */
export function walletConfigKey(wallet: string, property: string): string {
  const variable = `BLOCKCHAIN_WALLETS_${camelToSnakeCase(wallet)}_${camelToSnakeCase(property)}`;
  return `blockchain.wallets.${wallet}.${property} (${variable.replace(/-/g, '_').toUpperCase()})`;
}

/** The mock wallet holds a public key, so it is never used in production. */
function mockAllowed(): boolean {
  return (appConfig.ENV as Environment) !== Environment.Production;
}
