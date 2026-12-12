import {
  BlockchainError,
  ConfigurationError,
  createLogger,
  ErrorCode,
  HEALTH_CHECK,
  HealthCheckConfig,
  HealthCheckResult,
  IHealthCheck,
  LIFECYCLE,
  OnInit,
  ResourceId
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { currentTransaction } from '@appweaver/core/internal';
import { blockchainConfig } from '../config';
import { BlockchainContract } from '../contract/contract';
import { contractListeners } from '../contract/contract-listeners';
import { ContractInput, ContractRegistry } from '../contract/contract-registry';
import { BlockchainDriver } from '../driver/blockchain-driver';
import { networkRegistry } from '../driver/network-registry';
import type { WalletAccounts } from '../auth/wallet-accounts';
import type { BlockchainTracking } from '../tracking/blockchain-tracking';
import {
  BlockchainNetwork,
  BlockchainTransactionRecord,
  BlockRef,
  ChainBlock,
  ChainTransaction,
  ContractEvent,
  FeeEstimate,
  GeneratedWallet,
  LinkedWallet,
  NetworkOptions,
  SendOptions,
  SentTransaction,
  SignedMessage,
  SignedTransaction,
  TokenInfo,
  TransactionFees,
  TypedData,
  WalletAccount,
  WalletConfig,
  WalletOptions
} from '../types';
import { countTransaction, traceBlockchainCall } from '../utils/telemetry';
import { isFinal } from '../utils/transaction-util';
import { formatUnits, parseUnits } from '../utils/unit-util';
import { NonceManager } from '../wallet/nonce-manager';
import { blockchainTransactionHandlers } from './transaction-handlers';
import { WalletRegistry } from '../wallet/wallet-registry';

const logger = createLogger('blockchain');

const TRACKING = 'BlockchainTracking';
const ACCOUNTS = 'WalletAccounts';

/**
 * A transfer of the native currency of a network, or of a token: its `value` in base units, i.e. wei, or its `amount`
 * in whole units as a decimal string, i.e. `'0.5'`.
 */
export type TransferInput = {
  /** The address receiving */
  to: string;
  /** The token sent instead of the native currency: the address of its contract, or the name of a contract */
  token?: string;
} & ({ value: bigint; amount?: never } | { amount: string; value?: never });

/** A transaction with raw data. */
export type RawTransactionInput = {
  to: string;
  /** The native currency sent, in its base units */
  value?: bigint;
  /** The data of the transaction, as a `0x` hex string */
  data?: string;
};

/** A call of a function of a contract. */
export type ContractCallInput = {
  /** The name of a contract, or an ABI with the address it is called at */
  contract: ContractInput;
  function: string;
  args?: readonly unknown[];
  /** The block a read is answered at. Default: the latest one */
  block?: BlockRef;
  /** The native currency sent with a write, in its base units */
  value?: bigint;
  /** The address a read is called from */
  from?: string;
};

/** A query of the events of a contract. */
export type ContractEventsInput = {
  contract: ContractInput;
  /** The name of the event, every event of the ABI when missing */
  event?: string;
  /** The values of the indexed arguments of the event */
  filter?: Record<string, unknown>;
  fromBlock?: BlockRef;
  toBlock?: BlockRef;
};

/** The options of waiting for a transaction. */
export type WaitOptions = NetworkOptions & {
  /** The blocks on top of the block of the transaction waited for. Default: the ones of the network */
  confirmations?: number;
  /** How long to wait, in milliseconds. Default: `blockchain.waitTimeout` */
  timeout?: number;
};

/** What a transaction is stored as while it is sent. */
type Pending = {
  to: string;
  /** The amount stored with the record */
  value: bigint;
  /** The native currency leaving the wallet, checked against its limit */
  native: bigint;
  token?: string;
  contract?: string;
  function?: string;
};

/**
 * The blockchain calls of the application, on the networks of the `blockchain.networks` config: the balances, the
 * transfers of the wallets of `blockchain.wallets`, the contracts, the signatures and the names. Every method takes
 * the network and the wallet of its call in its options, the default ones when missing. The amounts are `bigint` base
 * units, converted with `parseUnits` and `formatUnits`.
 */
export class BlockchainService implements OnInit, IHealthCheck {
  static [LIFECYCLE] = true;
  static [HEALTH_CHECK] = true;

  /** @internal */
  private readonly _networks = networkRegistry();
  /** @internal */
  private readonly _wallets = new WalletRegistry();
  /** @internal */
  private readonly _contracts = new ContractRegistry();
  /** @internal */
  private readonly _nonces = new NonceManager();
  /** @internal */
  private readonly _tokens = new Map<string, Promise<TokenInfo>>();

  /**
   * Checks that the default network, the wallets, the contracts and the listeners are valid, and that what the
   * handlers and the listeners are stored in is there.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` listing the invalid entries.
   */
  public async onInit(): Promise<void> {
    const tracking = inject<BlockchainTracking, false>(TRACKING, false);
    const errors = [
      ...this._networks.validate(),
      ...this._wallets.validate(),
      ...(await this._contracts.validate((network) =>
        this._networks.driver(network)
      )),
      ...(await this.validateListeners(tracking)),
      ...(blockchainTransactionHandlers().size &&
      !tracking?.transactions.enabled()
        ? [
            'The handlers of onBlockchainTransaction need the @appweaver/data module and blockchain.transactions.enabled (BLOCKCHAIN_TRANSACTIONS_ENABLED)'
          ]
        : [])
    ];
    if (errors.length) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Invalid blockchain config: ${errors.join('; ')}`,
        { errors }
      );
    }
    logger.debug({ networks: this._networks.names() }, 'Blockchain ready');
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    for (const name of blockchainConfig.HEALTH_CHECK_NETWORKS) {
      const result = await (await this._networks.driver(name)).checkHealth();
      if (!result.success) {
        return { ...result, message: `${name}: ${result.message ?? 'failed'}` };
      }
    }
    return { success: true };
  }

  public checkHealthConfig(): HealthCheckConfig {
    return { name: 'blockchain' };
  }

  /**
   * Returns the names of the networks.
   *
   * @return {string[]} The configured networks, and the `mock` one outside of production.
   */
  public networks(): string[] {
    return this._networks.names();
  }

  /**
   * Returns a network, completed by its driver with the values of its chain, i.e. the chain ID and the currency.
   *
   * @param {string} [name] - The name of the network. Default: the default one.
   * @return {Promise<BlockchainNetwork>} The network.
   * @throws {BlockchainError} `BLOCKCHAIN_NETWORK_UNKNOWN` for a network that is not configured.
   */
  public async network(name?: string): Promise<BlockchainNetwork> {
    return (await this._networks.driver(name)).network;
  }

  /**
   * Returns the driver of a network, for the calls the service does not wrap.
   *
   * @param {string} [name] - The name of the network. Default: the default one.
   * @return {Promise<BlockchainDriver>} The driver.
   */
  public driver(name?: string): Promise<BlockchainDriver> {
    return this._networks.driver(name);
  }

  /**
   * Returns the names of the wallets.
   *
   * @return {string[]} The configured wallets, and the `mock` one outside of production.
   */
  public wallets(): string[] {
    return this._wallets.names();
  }

  /**
   * Returns the address of a wallet of the application.
   *
   * @param {WalletOptions} [options] - The wallet and the network.
   * @return {Promise<string>} The address.
   * @throws {BlockchainError} `BLOCKCHAIN_WALLET_UNKNOWN` for a wallet that is not configured.
   */
  public async getAddress(options: WalletOptions = {}): Promise<string> {
    const driver = await this._networks.driver(options.network);
    return (await this._wallets.account(options.wallet, driver)).address;
  }

  /**
   * Generates a new key, to store as the `privateKey` or the `mnemonic` of a wallet. Nothing is stored.
   *
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<GeneratedWallet>} The address, the private key and the recovery phrase.
   */
  public async generateWallet(
    options: NetworkOptions = {}
  ): Promise<GeneratedWallet> {
    return (await this._networks.driver(options.network)).generateWallet();
  }

  /**
   * Tells whether a value is an address of a network.
   *
   * @param {string} value - The value.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<boolean>} `true` for an address.
   */
  public async isAddress(
    value: string,
    options: NetworkOptions = {}
  ): Promise<boolean> {
    return (await this._networks.driver(options.network)).isAddress(value);
  }

  /**
   * Returns an address in the one form its network compares it by, i.e. with the checksum of EIP-55, the form to
   * store and compare addresses in.
   *
   * @param {string} value - The address.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<string>} The address.
   * @throws {BlockchainError} `BLOCKCHAIN_ADDRESS_INVALID` for a value that is not an address.
   */
  public async normalizeAddress(
    value: string,
    options: NetworkOptions = {}
  ): Promise<string> {
    return (await this._networks.driver(options.network)).normalizeAddress(
      value
    );
  }

  /**
   * Returns the link of a transaction or of an address on the block explorer of a network.
   *
   * @param {string} value - The hash of a transaction, or an address.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<string | undefined>} The link, `undefined` for a network without an explorer.
   */
  public async explorerUrl(
    value: string,
    options: NetworkOptions = {}
  ): Promise<string | undefined> {
    const driver = await this._networks.driver(options.network);
    const base = driver.network.explorerUrl?.replace(/\/$/, '');
    return base
      ? `${base}/${driver.isAddress(value) ? 'address' : 'tx'}/${value}`
      : undefined;
  }

  public getBlockNumber(options: NetworkOptions = {}): Promise<bigint> {
    return this.call(options.network, 'getBlockNumber', (driver) =>
      driver.getBlockNumber()
    );
  }

  /**
   * Reads a block.
   *
   * @param {BlockRef} [block='latest'] - The number or the position of the block.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<ChainBlock | null>} The block, `null` for one that does not exist.
   */
  public getBlock(
    block: BlockRef = 'latest',
    options: NetworkOptions = {}
  ): Promise<ChainBlock | null> {
    return this.call(options.network, 'getBlock', (driver) =>
      driver.getBlock(block)
    );
  }

  /**
   * Reads the balance of an address, of the native currency or of a token.
   *
   * @example
   * const wei = await blockchain.getBalance(address);
   * const usdc = await blockchain.getBalance(address, { token: 'usdc' });
   *
   * @param {string} [address] - The address. Default: the one of the wallet of the options.
   * @param {object} [options] - The token (the address of its contract or the name of a contract), the block, the
   * network and the wallet.
   * @return {Promise<bigint>} The balance in base units.
   */
  public getBalance(
    address?: string,
    options: WalletOptions & { token?: string; block?: BlockRef } = {}
  ): Promise<bigint> {
    return this.call(options.network, 'getBalance', async (driver) =>
      driver.getBalance(
        address
          ? driver.normalizeAddress(address)
          : (await this._wallets.account(options.wallet, driver)).address,
        {
          token: options.token
            ? this.tokenAddress(options.token, driver)
            : undefined,
          block: options.block
        }
      )
    );
  }

  /**
   * Reads the name, the symbol and the decimals of a token, kept once read.
   *
   * @param {string} token - The address of the token contract, or the name of a contract.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<TokenInfo>} The token.
   */
  public async getToken(
    token: string,
    options: NetworkOptions = {}
  ): Promise<TokenInfo> {
    const driver = await this._networks.driver(options.network);
    const address = this.tokenAddress(token, driver);
    const key = `${driver.network.name}:${address}`;
    let info = this._tokens.get(key);
    if (!info) {
      info = traceBlockchainCall(driver.network, 'getToken', () =>
        driver.getToken(address)
      );
      this._tokens.set(key, info);
      info.catch(() => this._tokens.delete(key));
    }
    return info;
  }

  /**
   * Reads a transaction and its state.
   *
   * @param {string} hash - The hash of the transaction.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<ChainTransaction | null>} The transaction, `null` for one no node knows.
   */
  public getTransaction(
    hash: string,
    options: NetworkOptions = {}
  ): Promise<ChainTransaction | null> {
    return this.call(options.network, 'getTransaction', (driver) =>
      driver.getTransaction(hash)
    );
  }

  /**
   * Returns the record of a transaction the application sent, by the `id` of its `SentTransaction`: its status, its
   * hash, its fee and the `metadata` and `reference` it was sent with.
   *
   * @param {string} id - The ID of the record.
   * @return {Promise<BlockchainTransactionRecord>} The record.
   * @throws {BlockchainError} `BLOCKCHAIN_TRANSACTION_NOT_FOUND` for an unknown ID, or with the transactions not
   * stored.
   */
  public async getSentTransaction(
    id: string
  ): Promise<BlockchainTransactionRecord> {
    const tracking = inject<BlockchainTracking, false>(TRACKING, false);
    if (!tracking?.transactions.enabled()) {
      throw new BlockchainError(
        ErrorCode.BlockchainTransactionNotFound,
        `Blockchain transaction ${id} not found: the transactions are not stored`,
        { id }
      );
    }
    return tracking.transactions.get(id);
  }

  /**
   * Waits until a transaction is final: in a block with its confirmations on top.
   *
   * @example
   * const sent = await blockchain.transfer({ to, amount: '0.5' });
   * await blockchain.waitForTransaction(sent);
   *
   * @param {string | SentTransaction} transaction - The hash of the transaction, or what sending it returned, waited
   * for on its network.
   * @param {WaitOptions} [options] - The confirmations, the timeout and the network.
   * @return {Promise<ChainTransaction>} The final transaction.
   * @throws {BlockchainError} `BLOCKCHAIN_TRANSACTION_FAILED` for a reverted transaction,
   * `BLOCKCHAIN_TRANSACTION_TIMEOUT` when it is not final in time.
   */
  public async waitForTransaction(
    transaction: string | SentTransaction,
    options: WaitOptions = {}
  ): Promise<ChainTransaction> {
    const sent = typeof transaction === 'string' ? undefined : transaction;
    const hash = sent?.hash ?? (transaction as string);
    const driver = await this._networks.driver(
      options.network ?? sent?.network
    );
    const { name, pollingInterval } = driver.network;
    const confirmations = options.confirmations ?? driver.network.confirmations;
    const timeout = options.timeout ?? blockchainConfig.WAIT_TIMEOUT;
    const deadline = Date.now() + timeout;
    for (;;) {
      const found = await traceBlockchainCall(
        driver.network,
        'getTransaction',
        () => driver.getTransaction(hash)
      );
      if (found && isFinal(found, confirmations)) {
        if (found.status === 'failed') {
          throw new BlockchainError(
            ErrorCode.BlockchainTransactionFailed,
            `The transaction ${hash} failed on the '${name}' network`,
            { network: name, hash, status: found.status }
          );
        }
        return found;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new BlockchainError(
          ErrorCode.BlockchainTransactionTimeout,
          `The transaction ${hash} was not final on the '${name}' network within ${timeout} ms`,
          { network: name, hash, timeout }
        );
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(pollingInterval, left))
      );
    }
  }

  /**
   * Estimates the gas and the fee of a transfer sent by a wallet.
   *
   * @param {TransferInput} transfer - The receiver, the amount and the token.
   * @param {WalletOptions} [options] - The wallet and the network.
   * @return {Promise<FeeEstimate>} The estimate.
   */
  public estimateFee(
    transfer: TransferInput,
    options: WalletOptions = {}
  ): Promise<FeeEstimate> {
    return this.call(options.network, 'estimateFee', async (driver) => {
      const account = await this._wallets.account(options.wallet, driver);
      const token = transfer.token
        ? this.tokenAddress(transfer.token, driver)
        : undefined;
      return driver.estimateFee(account.address, {
        to: driver.normalizeAddress(transfer.to),
        value: await this.transferValue(transfer, token, driver),
        token
      });
    });
  }

  /**
   * Sends the native currency of a network, or a token, from a wallet of the application. The transaction is sent,
   * not confirmed: wait for it with `waitForTransaction`, or handle it with `onBlockchainTransaction`. When no node
   * answers its broadcast it may be sent or not, so it is returned as sent and followed like any other.
   *
   * @example
   * const { hash } = await blockchain.transfer({ to, amount: '0.5' });
   * await blockchain.transfer({ to, amount: '25', token: 'usdc' }, { wallet: 'treasury' });
   *
   * @param {TransferInput} transfer - The receiver, the amount (`value` in base units or `amount` in whole units)
   * and the token.
   * @param {SendOptions} [options] - The wallet, the network, the fees and what is stored with its record.
   * @return {Promise<SentTransaction>} The hash of the transaction.
   * @throws {BlockchainError} `BLOCKCHAIN_INSUFFICIENT_FUNDS` for a wallet that cannot pay,
   * `BLOCKCHAIN_LIMIT_EXCEEDED` for an amount of the native currency over the `maxAmount` of the wallet.
   */
  public async transfer(
    transfer: TransferInput,
    options: SendOptions = {}
  ): Promise<SentTransaction> {
    const driver = await this._networks.driver(options.network);
    const to = driver.normalizeAddress(transfer.to);
    const token = transfer.token
      ? this.tokenAddress(transfer.token, driver)
      : undefined;
    const value = await this.transferValue(transfer, token, driver);
    return this.submit(
      'transfer',
      driver,
      options,
      { to, value, token, native: token ? 0n : value },
      (account, nonce) =>
        driver.signTransaction(account, {
          ...fees(options),
          to,
          value,
          token,
          nonce
        })
    );
  }

  /**
   * Sends a transaction with raw data from a wallet of the application, for what no other method builds.
   *
   * @param {RawTransactionInput} transaction - The receiver, the value and the data.
   * @param {SendOptions} [options] - The wallet, the network, the fees and what is stored with its record.
   * @return {Promise<SentTransaction>} The hash of the transaction.
   */
  public async sendTransaction(
    transaction: RawTransactionInput,
    options: SendOptions = {}
  ): Promise<SentTransaction> {
    const driver = await this._networks.driver(options.network);
    const to = driver.normalizeAddress(transaction.to);
    const value = transaction.value ?? 0n;
    return this.submit(
      'sendTransaction',
      driver,
      options,
      { to, value, native: value },
      (account, nonce) =>
        driver.signTransaction(account, {
          ...fees(options),
          to,
          value,
          data: transaction.data,
          nonce
        })
    );
  }

  /**
   * Returns a contract by its name, called by the names of its functions.
   *
   * @example
   * const usdc = blockchain.contract('usdc');
   * const balance = await usdc.read<bigint>('balanceOf', [address]);
   *
   * @param {string} name - The name of a contract of `defineContract` or of the `blockchain.contracts` config, or of
   * an ABI of the driver (`erc20`) to call `at` an address.
   * @return {BlockchainContract} The contract.
   */
  public contract(name: string): BlockchainContract {
    return new BlockchainContract(name);
  }

  /**
   * Returns the address of a contract on a network.
   *
   * @param {ContractInput} contract - The contract.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<string>} The address.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_UNKNOWN` for a contract with no address on the network.
   */
  public async contractAddress(
    contract: ContractInput,
    options: NetworkOptions = {}
  ): Promise<string> {
    const driver = await this._networks.driver(options.network);
    return this._contracts.resolve(contract, driver).address;
  }

  /**
   * Reads a function of a contract, without a transaction.
   *
   * @param {ContractCallInput} call - The contract, the function and its arguments.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<Object>} What the function returns, the integers as `bigint`.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_REVERTED` for a reverted call.
   */
  public readContract<T = unknown>(
    call: ContractCallInput,
    options: NetworkOptions = {}
  ): Promise<T> {
    return this.call(
      options.network,
      'readContract',
      (driver) =>
        driver.readContract({
          ...this._contracts.resolve(call.contract, driver),
          function: call.function,
          args: call.args,
          block: call.block,
          from: call.from
        }) as Promise<T>
    );
  }

  /**
   * Runs a write of a contract without sending it, as a wallet of the application.
   *
   * @param {ContractCallInput} call - The contract, the function, its arguments and the value sent.
   * @param {WalletOptions} [options] - The wallet and the network.
   * @return {Promise<Object>} What the function would return.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_REVERTED` when the transaction would revert.
   */
  public simulateContract<T = unknown>(
    call: ContractCallInput,
    options: WalletOptions = {}
  ): Promise<T> {
    return this.call(
      options.network,
      'simulateContract',
      async (driver) =>
        driver.simulateContract({
          ...this._contracts.resolve(call.contract, driver),
          function: call.function,
          args: call.args,
          value: call.value,
          from:
            call.from ??
            (await this._wallets.account(options.wallet, driver)).address
        }) as Promise<T>
    );
  }

  /**
   * Estimates the gas and the fee of a write of a contract sent by a wallet.
   *
   * @param {ContractCallInput} call - The contract, the function, its arguments and the value sent.
   * @param {WalletOptions} [options] - The wallet and the network.
   * @return {Promise<FeeEstimate>} The estimate.
   */
  public estimateContractFee(
    call: ContractCallInput,
    options: WalletOptions = {}
  ): Promise<FeeEstimate> {
    return this.call(options.network, 'estimateContractFee', async (driver) =>
      driver.estimateContractFee(
        (await this._wallets.account(options.wallet, driver)).address,
        {
          ...this._contracts.resolve(call.contract, driver),
          function: call.function,
          args: call.args,
          value: call.value
        }
      )
    );
  }

  /**
   * Sends a transaction calling a function of a contract, signed by a wallet of the application. The transaction is
   * sent, not confirmed.
   *
   * @param {ContractCallInput} call - The contract, the function, its arguments and the value sent.
   * @param {SendOptions} [options] - The wallet, the network, the fees and what is stored with its record.
   * @return {Promise<SentTransaction>} The hash of the transaction.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_REVERTED` when the transaction would revert.
   */
  public async writeContract(
    call: ContractCallInput,
    options: SendOptions = {}
  ): Promise<SentTransaction> {
    const driver = await this._networks.driver(options.network);
    const contract = this._contracts.resolve(call.contract, driver);
    const value = call.value ?? 0n;
    return this.submit(
      'writeContract',
      driver,
      options,
      {
        to: contract.address,
        value,
        native: value,
        contract: contract.address,
        function: call.function
      },
      (account, nonce) =>
        driver.signContractWrite(account, {
          ...fees(options),
          address: contract.address,
          abi: contract.abi,
          function: call.function,
          args: call.args,
          value: call.value,
          nonce
        })
    );
  }

  /**
   * Reads the events a contract emitted in a range of blocks, once. To handle the new events as they are emitted,
   * register a listener with `onContractEvent`.
   *
   * @param {ContractEventsInput} query - The contract, the event, the indexed arguments and the range of blocks.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<ContractEvent[]>} The events, in their order.
   */
  public getEvents(
    query: ContractEventsInput,
    options: NetworkOptions = {}
  ): Promise<ContractEvent[]> {
    return this.call(options.network, 'getEvents', (driver) =>
      driver.getEvents({
        ...this._contracts.resolve(query.contract, driver),
        event: query.event,
        filter: query.filter,
        fromBlock: query.fromBlock,
        toBlock: query.toBlock
      })
    );
  }

  /**
   * Signs a message with the key of a wallet of the application (EIP-191 on an EVM chain).
   *
   * @param {string | Uint8Array} message - The message.
   * @param {WalletOptions} [options] - The wallet and the network.
   * @return {Promise<string>} The signature, as a `0x` hex string.
   */
  public signMessage(
    message: string | Uint8Array,
    options: WalletOptions = {}
  ): Promise<string> {
    return this.call(options.network, 'signMessage', async (driver) =>
      driver.signMessage(
        await this._wallets.account(options.wallet, driver),
        message
      )
    );
  }

  /**
   * Verifies that a message was signed for an address: by its key, or by the smart contract wallet at the address
   * (ERC-1271), which is asked with a call to the network.
   *
   * @param {SignedMessage} signed - The address, the message and the signature.
   * @param {object} [options] - The network, and `contracts: false` to accept only the signature of a key.
   * @return {Promise<boolean>} `true` for a signature of the address.
   */
  public async verifyMessage(
    signed: SignedMessage,
    options: NetworkOptions & { contracts?: boolean } = {}
  ): Promise<boolean> {
    return (
      (await this.call(options.network, 'verifyMessage', (driver) =>
        driver.verifyMessage(signed, { contracts: options.contracts })
      )) !== null
    );
  }

  /**
   * Signs a structured message with the key of a wallet of the application (EIP-712).
   *
   * @param {TypedData} typedData - The domain, the types and the message.
   * @param {WalletOptions} [options] - The wallet and the network.
   * @return {Promise<string>} The signature, as a `0x` hex string.
   */
  public signTypedData(
    typedData: TypedData,
    options: WalletOptions = {}
  ): Promise<string> {
    return this.call(options.network, 'signTypedData', async (driver) =>
      driver.signTypedData(
        await this._wallets.account(options.wallet, driver),
        typedData
      )
    );
  }

  /**
   * Verifies that a structured message was signed for an address (EIP-712).
   *
   * @param {object} signed - The address, the typed data and the signature.
   * @param {object} [options] - The network, and `contracts: false` to accept only the signature of a key.
   * @return {Promise<boolean>} `true` for a signature of the address.
   */
  public async verifyTypedData(
    signed: Omit<SignedMessage, 'message'> & { typedData: TypedData },
    options: NetworkOptions & { contracts?: boolean } = {}
  ): Promise<boolean> {
    return (
      (await this.call(options.network, 'verifyTypedData', (driver) =>
        driver.verifyTypedData(signed, { contracts: options.contracts })
      )) !== null
    );
  }

  /**
   * Resolves a name to its address, i.e. an ENS name.
   *
   * @param {string} name - The name, i.e. `vitalik.eth`.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<string | null>} The address, `null` for a name with none.
   */
  public resolveName(
    name: string,
    options: NetworkOptions = {}
  ): Promise<string | null> {
    return this.call(options.network, 'resolveName', (driver) =>
      driver.resolveName(name)
    );
  }

  /**
   * Finds the primary name of an address, i.e. its ENS name.
   *
   * @param {string} address - The address.
   * @param {NetworkOptions} [options] - The network.
   * @return {Promise<string | null>} The name, `null` for an address with none.
   */
  public lookupAddress(
    address: string,
    options: NetworkOptions = {}
  ): Promise<string | null> {
    return this.call(options.network, 'lookupAddress', (driver) =>
      driver.lookupAddress(driver.normalizeAddress(address))
    );
  }

  /**
   * Finds the user a wallet is linked to by the wallet sign-in (`blockchain.auth.enabled`), i.e. the customer who
   * sent a transfer an event tells of. An address that signed with its key is the wallet of its user on every
   * network, a smart contract wallet only on the network it was linked on.
   *
   * @example
   * const userId = await blockchain.findWalletUser(event.args.from as string, { network: event.network });
   *
   * @param {string} address - The address of the wallet.
   * @param {NetworkOptions} [options] - The network the address is used on.
   * @return {Promise<ResourceId | null>} The ID of the user, `null` for a wallet linked to none, also without the
   * `@appweaver/data` module or the wallet sign-in.
   * @throws {BlockchainError} `BLOCKCHAIN_ADDRESS_INVALID` for a value that is not an address.
   */
  public async findWalletUser(
    address: string,
    options: NetworkOptions = {}
  ): Promise<ResourceId | null> {
    const driver = await this._networks.driver(options.network);
    const accounts = inject<WalletAccounts, false>(ACCOUNTS, false);
    const wallet = driver.normalizeAddress(address);
    return (
      (await accounts?.findUser(
        driver.namespace,
        wallet,
        driver.network.chainId
      )) ?? null
    );
  }

  /**
   * Returns the wallets linked to a user by the wallet sign-in.
   *
   * @param {ResourceId} userId - The ID of the user.
   * @return {Promise<LinkedWallet[]>} The wallets, the first linked first, none without the `@appweaver/data` module
   * or the wallet sign-in.
   */
  public async getLinkedWallets(userId: ResourceId): Promise<LinkedWallet[]> {
    const accounts = inject<WalletAccounts, false>(ACCOUNTS, false);
    return (await accounts?.wallets(userId)) ?? [];
  }

  /**
   * Checks that the listeners of `onContractEvent` can be served: their events stored, their contracts on their
   * networks.
   *
   * @internal
   */
  private async validateListeners(
    tracking: BlockchainTracking | undefined
  ): Promise<string[]> {
    const listeners = [...contractListeners().values()];
    if (!listeners.length) {
      return [];
    }
    if (!tracking?.events.enabled()) {
      return [
        `The contract event listeners (${listeners.map(({ name }) => name).join(', ')}) need the @appweaver/data module and blockchain.events.enabled (BLOCKCHAIN_EVENTS_ENABLED)`
      ];
    }
    const errors: string[] = [];
    for (const listener of listeners) {
      try {
        const driver = await this._networks.driver(listener.network);
        if (!driver.supports('events')) {
          errors.push(
            `The '${driver.network.name}' network of the contract event listener '${listener.name}' does not support events`
          );
        }
        this._contracts.resolve(listener.contract, driver);
      } catch (error) {
        errors.push(
          `Contract event listener '${listener.name}': ${(error as Error).message}`
        );
      }
    }
    return errors;
  }

  /** Runs a call of the driver of a network in its span. @internal */
  private async call<T>(
    network: string | undefined,
    operation: string,
    run: (driver: BlockchainDriver) => Promise<T>
  ): Promise<T> {
    const driver = await this._networks.driver(network);
    return traceBlockchainCall(driver.network, operation, () => run(driver));
  }

  /**
   * Sends a transaction of a wallet with its next nonce: signed, stored with its hash when the transactions are
   * tracked, then broadcast.
   *
   * @internal
   */
  private async submit(
    operation: string,
    driver: BlockchainDriver,
    options: SendOptions,
    pending: Pending,
    sign: (account: WalletAccount, nonce: number) => Promise<SignedTransaction>
  ): Promise<SentTransaction> {
    const network = driver.network.name;
    const wallet = this._wallets.config(options.wallet);
    const account = await this._wallets.account(wallet.name, driver);
    this.checkLimit(wallet, pending.native, driver);

    const tracking = inject<BlockchainTracking, false>(TRACKING, false);
    const tracker = tracking?.transactions.enabled()
      ? tracking.transactions
      : undefined;
    if (tracker && currentTransaction()) {
      logger.warn(
        { network, operation },
        'Blockchain transaction sent inside a database transaction: its record is lost if that one rolls back, send it after the commit'
      );
    }

    return this._nonces.run(
      driver,
      account.address,
      (nonce) =>
        traceBlockchainCall(driver.network, operation, async () => {
          let signed: SignedTransaction;
          try {
            signed = await sign(account, nonce);
          } catch (e) {
            countTransaction(network, 'rejected');
            throw e;
          }
          const { hash } = signed;
          const record = await tracker?.begin({
            network,
            wallet: wallet.name,
            fromAddress: account.address,
            toAddress: pending.to,
            value: pending.value,
            nonce,
            hash,
            token: pending.token,
            contract: pending.contract,
            functionName: pending.function,
            reference: options.reference,
            metadata: options.metadata
          });
          // The transaction is stored: a failure to store what became of its broadcast must not fail the call
          const stored = (update: Promise<void> | undefined) =>
            update?.catch((error) =>
              logger.error(
                { err: error, id: record?.id, hash },
                'Storing the broadcast of a blockchain transaction failed'
              )
            );
          try {
            await driver.broadcastTransaction(signed);
            await stored(record && tracker?.submitted(record.id));
          } catch (e) {
            if (
              !(e instanceof BlockchainError) ||
              !e.is(ErrorCode.BlockchainNetworkUnavailable)
            ) {
              countTransaction(network, 'rejected');
              await stored(record && tracker?.rejected(record.id, e));
              throw e;
            }
            // No node answered: the transaction may be sent, so its nonce counts as used and its hash is followed
            logger.warn(
              { err: e, network, hash, from: account.address, nonce },
              'No node answered the broadcast of a blockchain transaction, which may be sent'
            );
            await stored(record && tracker?.unanswered(record.id, e));
          }
          countTransaction(network, 'submitted');
          logger.debug(
            { network, hash, from: account.address, nonce, operation },
            'Blockchain transaction sent'
          );
          return {
            hash,
            network,
            from: account.address,
            nonce,
            id: record?.id
          };
        }),
      options.nonce
    );
  }

  /** The amount of a transfer in base units, of its `value` or of its `amount` in whole units. @internal */
  private async transferValue(
    transfer: TransferInput,
    token: string | undefined,
    driver: BlockchainDriver
  ): Promise<bigint> {
    // The types allow one of them, which the values of a request may not follow
    if ((transfer.value === undefined) === (transfer.amount === undefined)) {
      throw new BlockchainError(
        ErrorCode.BlockchainAmountInvalid,
        'A transfer takes either a value in base units or an amount in whole units',
        { amount: String(transfer.amount ?? transfer.value ?? '') }
      );
    }
    if (transfer.value !== undefined) {
      if (transfer.value < 0n) {
        throw new BlockchainError(
          ErrorCode.BlockchainAmountInvalid,
          `Invalid amount ${transfer.value}, expected a positive value`,
          { amount: transfer.value.toString() }
        );
      }
      return transfer.value;
    }
    const decimals = token
      ? (await this.getToken(token, { network: driver.network.name })).decimals
      : (driver.network.decimals ?? 18);
    return parseUnits(transfer.amount, decimals);
  }

  /** The address of a token: the one given, or the one of a contract by its name. @internal */
  private tokenAddress(token: string, driver: BlockchainDriver): string {
    return driver.isAddress(token)
      ? driver.normalizeAddress(token)
      : this._contracts.resolve(token, driver).address;
  }

  /** Refuses a transaction sending more of the native currency than its wallet may. @internal */
  private checkLimit(
    wallet: WalletConfig,
    value: bigint,
    driver: BlockchainDriver
  ): void {
    if (wallet.maxAmount === undefined) {
      return;
    }
    const decimals = driver.network.decimals ?? 18;
    if (value > parseUnits(wallet.maxAmount, decimals)) {
      const amount = formatUnits(value, decimals);
      throw new BlockchainError(
        ErrorCode.BlockchainLimitExceeded,
        `The transaction sends ${amount}, more than the limit of ${wallet.maxAmount} of the '${wallet.name}' wallet`,
        { wallet: wallet.name, amount, limit: wallet.maxAmount }
      );
    }
  }
}

/** The fees a call sets itself. */
function fees(options: TransactionFees): TransactionFees {
  return {
    gas: options.gas,
    maxFeePerGas: options.maxFeePerGas,
    maxPriorityFeePerGas: options.maxPriorityFeePerGas
  };
}
