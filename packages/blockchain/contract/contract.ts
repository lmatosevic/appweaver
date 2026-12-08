import { inject } from '@appweaver/core';
import type { BlockchainService } from '../service/blockchain-service';
import {
  BlockRef,
  ContractEvent,
  FeeEstimate,
  NetworkOptions,
  SendOptions,
  SentTransaction
} from '../types';
import {
  ContractEventHandler,
  ContractListenerOptions,
  onContractEvent
} from './contract-listeners';
import { ContractDefinition, registerContract } from './contract-registry';

/** The options of a read of a contract. */
export type ContractReadOptions = NetworkOptions & {
  /** The block the read is answered at. Default: the latest one */
  block?: BlockRef;
  /** The address the read is called from */
  from?: string;
};

/** The options of a write of a contract. */
export type ContractWriteOptions = SendOptions & {
  /** The native currency sent with the call, in its base units */
  value?: bigint;
};

/** The events of a contract to read. */
export type ContractEventsOptions = NetworkOptions & {
  /** The values of the indexed arguments of the event, i.e. `{ to: '0x...' }` */
  filter?: Record<string, unknown>;
  fromBlock?: BlockRef;
  toBlock?: BlockRef;
};

/**
 * The listener of an event of a contract. Its `name` defaults to `<contract>.<event>`, with the address and the
 * network it listens at when they are given, so name the listeners of one contract and event yourself.
 */
export type ContractOnOptions = Omit<
  ContractListenerOptions,
  'name' | 'contract' | 'event'
> & { name?: string };

const SERVICE = 'BlockchainService';

/**
 * A contract of the registry, called by the names of its functions: `read` for the functions changing nothing,
 * `write` for the ones sending a transaction with a wallet of the application, `simulate` to run a write without
 * sending it.
 */
export class BlockchainContract {
  /**
   * @param {string} name - The name of the contract in the registry.
   * @param {string} [_address] - The address it is called at, instead of the ones of its definition.
   */
  constructor(
    public readonly name: string,
    private readonly _address?: string
  ) {}

  /**
   * Returns the contract at another address, i.e. the `erc20` ABI at the address of any token.
   *
   * @param {string} address - The address of the contract.
   * @return {BlockchainContract} The contract at the address.
   */
  public at(address: string): BlockchainContract {
    return new BlockchainContract(this.name, address);
  }

  /**
   * Returns the address of the contract on a network.
   *
   * @param {NetworkOptions} [options] - The network. Default: the default one.
   * @return {Promise<string>} The address.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_UNKNOWN` for a contract with no address on the network.
   */
  public address(options: NetworkOptions = {}): Promise<string> {
    return this.service().contractAddress(this.input(), options);
  }

  /**
   * Reads a function of the contract, without a transaction.
   *
   * @example
   * const balance = await usdc.read<bigint>('balanceOf', [address]);
   *
   * @param {string} fn - The name of the function.
   * @param {unknown[]} [args] - Its arguments.
   * @param {ContractReadOptions} [options] - The network and the block.
   * @return {Promise<Object>} What the function returns, the integers as `bigint`.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_REVERTED` for a reverted call.
   */
  public read<T = unknown>(
    fn: string,
    args: readonly unknown[] = [],
    options: ContractReadOptions = {}
  ): Promise<T> {
    const { block, from, ...rest } = options;
    return this.service().readContract<T>(
      { contract: this.input(), function: fn, args, block, from },
      rest
    );
  }

  /**
   * Runs a write of the contract without sending it, as the wallet of the call.
   *
   * @param {string} fn - The name of the function.
   * @param {unknown[]} [args] - Its arguments.
   * @param {ContractWriteOptions} [options] - The network, the wallet and the value sent.
   * @return {Promise<Object>} What the function would return.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_REVERTED` when the transaction would revert.
   */
  public simulate<T = unknown>(
    fn: string,
    args: readonly unknown[] = [],
    options: ContractWriteOptions = {}
  ): Promise<T> {
    const { value, ...rest } = options;
    return this.service().simulateContract<T>(
      { contract: this.input(), function: fn, args, value },
      rest
    );
  }

  /**
   * Estimates the gas and the fee of a write of the contract.
   *
   * @param {string} fn - The name of the function.
   * @param {unknown[]} [args] - Its arguments.
   * @param {ContractWriteOptions} [options] - The network, the wallet and the value sent.
   * @return {Promise<FeeEstimate>} The estimate.
   */
  public estimateFee(
    fn: string,
    args: readonly unknown[] = [],
    options: ContractWriteOptions = {}
  ): Promise<FeeEstimate> {
    const { value, ...rest } = options;
    return this.service().estimateContractFee(
      { contract: this.input(), function: fn, args, value },
      rest
    );
  }

  /**
   * Sends a transaction calling a function of the contract, signed by a wallet of the application.
   *
   * @example
   * const { hash } = await usdc.write('transfer', [to, 1_000_000n], { wallet: 'treasury' });
   *
   * @param {string} fn - The name of the function.
   * @param {unknown[]} [args] - Its arguments.
   * @param {ContractWriteOptions} [options] - The network, the wallet, the value sent and the fees.
   * @return {Promise<SentTransaction>} The hash of the transaction, which is not confirmed yet.
   * @throws {BlockchainError} `BLOCKCHAIN_CONTRACT_REVERTED` when the transaction would revert.
   */
  public write(
    fn: string,
    args: readonly unknown[] = [],
    options: ContractWriteOptions = {}
  ): Promise<SentTransaction> {
    const { value, ...rest } = options;
    return this.service().writeContract(
      { contract: this.input(), function: fn, args, value },
      rest
    );
  }

  /**
   * Reads the events the contract emitted in a range of blocks.
   *
   * @param {string} [event] - The name of the event, every event of the ABI when missing.
   * @param {ContractEventsOptions} [options] - The network, the range of blocks and the indexed arguments.
   * @return {Promise<ContractEvent[]>} The events, in their order.
   */
  public events(
    event?: string,
    options: ContractEventsOptions = {}
  ): Promise<ContractEvent[]> {
    const { filter, fromBlock, toBlock, ...rest } = options;
    return this.service().getEvents(
      { contract: this.input(), event, filter, fromBlock, toBlock },
      rest
    );
  }

  /**
   * Listens to an event of the contract: every new one is stored and handed to the handler once its block is final,
   * at least once, also after a restart. Needs the `@appweaver/data` module.
   *
   * @example
   * usdc.on('Transfer', async (event) => credit(event.args.to, event.args.value), {
   *   filter: { to: depositAddress }
   * });
   *
   * @param {string} event - The name of the event.
   * @param {ContractEventHandler} handler - Handles an event, retried when it throws.
   * @param {ContractOnOptions} [options] - The name of the listener, the network and the indexed arguments.
   * @return {Function} Removes the listener.
   */
  public on(
    event: string,
    handler: ContractEventHandler,
    options: ContractOnOptions = {}
  ): () => void {
    const name = [
      `${this.name}.${event}`,
      ...(this._address ? [`@${this._address.toLowerCase()}`] : []),
      ...(options.network ? [`:${options.network}`] : [])
    ].join('');
    return onContractEvent(
      { name, ...options, contract: this.input(), event },
      handler
    );
  }

  /** @internal */
  private input(): { name: string; address?: string } {
    return { name: this.name, address: this._address };
  }

  /** @internal */
  private service(): BlockchainService {
    return inject<BlockchainService>(SERVICE);
  }
}

/**
 * Defines a contract in the code, called by its name like the ones of the `blockchain.contracts` config, which it
 * replaces when they share a name.
 *
 * @example
 * export const vault = defineContract({
 *   name: 'vault',
 *   abi: vaultAbi,
 *   addresses: { mainnet: '0x...', sepolia: '0x...' }
 * });
 *
 * await vault.read('totalAssets');
 *
 * @param {ContractDefinition} definition - The name, the ABI and the addresses of the contract.
 * @return {BlockchainContract} The contract.
 */
export function defineContract(
  definition: ContractDefinition
): BlockchainContract {
  registerContract(definition);
  return new BlockchainContract(definition.name);
}
