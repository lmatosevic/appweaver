import type {
  Abi,
  ContractEventName,
  ContractFunctionArgs,
  ContractFunctionName,
  ContractFunctionReturnType
} from 'viem';
import {
  BlockchainContract,
  ContractEvent,
  ContractEventsOptions,
  ContractReadOptions,
  ContractWriteOptions,
  defineContract,
  FeeEstimate,
  SentTransaction
} from '@appweaver/blockchain';

type Read = 'pure' | 'view';
type Write = 'nonpayable' | 'payable';

/** The definition of a contract with an ABI declared `as const`. */
export type EthereumContractDefinition<A extends Abi> = {
  /** The name the contract is called by, i.e. `vault` */
  name: string;
  /** The ABI, declared `as const` for its functions and events to be typed */
  abi: A;
  /** The address on every network naming none in `addresses` */
  address?: string;
  /** The address by the name of the network */
  addresses?: Record<string, string>;
};

/**
 * A contract of an EVM chain typed by its ABI: the names of its functions, their arguments and what they return are
 * checked by the compiler.
 */
export type EthereumContract<A extends Abi> = {
  /** The name of the contract in the registry. */
  readonly name: string;
  /** The untyped contract, i.e. for its `on` and `address`. */
  readonly contract: BlockchainContract;

  /** Returns the contract at another address. */
  at(address: string): EthereumContract<A>;

  /** Reads a function of the contract, without a transaction. */
  read<F extends ContractFunctionName<A, Read>>(
    fn: F,
    args?: ContractFunctionArgs<A, Read, F>,
    options?: ContractReadOptions
  ): Promise<ContractFunctionReturnType<A, Read, F>>;

  /** Runs a write of the contract without sending it. */
  simulate<F extends ContractFunctionName<A, Write>>(
    fn: F,
    args?: ContractFunctionArgs<A, Write, F>,
    options?: ContractWriteOptions
  ): Promise<ContractFunctionReturnType<A, Write, F>>;

  /** Estimates the gas and the fee of a write of the contract. */
  estimateFee<F extends ContractFunctionName<A, Write>>(
    fn: F,
    args?: ContractFunctionArgs<A, Write, F>,
    options?: ContractWriteOptions
  ): Promise<FeeEstimate>;

  /** Sends a transaction calling a function of the contract. */
  write<F extends ContractFunctionName<A, Write>>(
    fn: F,
    args?: ContractFunctionArgs<A, Write, F>,
    options?: ContractWriteOptions
  ): Promise<SentTransaction>;

  /** Reads the events the contract emitted in a range of blocks. */
  events(
    event?: ContractEventName<A>,
    options?: ContractEventsOptions
  ): Promise<ContractEvent[]>;
};

/**
 * Defines a contract of an EVM chain by its ABI declared `as const`, registered under its name like the contracts of
 * `defineContract`, with its functions typed by the ABI.
 *
 * @example
 * const vault = defineEthereumContract({
 *   name: 'vault',
 *   abi: [
 *     { type: 'function', name: 'totalAssets', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }
 *   ] as const,
 *   addresses: { mainnet: '0x...' }
 * });
 *
 * const assets = await vault.read('totalAssets'); // bigint
 *
 * @param {EthereumContractDefinition} definition - The name, the ABI and the addresses of the contract.
 * @return {EthereumContract} The typed contract.
 */
export function defineEthereumContract<const A extends Abi>(
  definition: EthereumContractDefinition<A>
): EthereumContract<A> {
  return typed<A>(defineContract(definition));
}

/** The typed methods of a contract, its untyped ones doing the calls. */
function typed<A extends Abi>(
  contract: BlockchainContract
): EthereumContract<A> {
  const call =
    (method: 'read' | 'simulate' | 'estimateFee' | 'write') =>
    (fn: string, args?: unknown, options?: object) =>
      (contract[method] as (...input: unknown[]) => unknown)(
        fn,
        (args as readonly unknown[] | undefined) ?? [],
        options
      );
  return {
    name: contract.name,
    contract,
    at: (address) => typed<A>(contract.at(address)),
    read: call('read') as EthereumContract<A>['read'],
    simulate: call('simulate') as EthereumContract<A>['simulate'],
    estimateFee: call('estimateFee') as EthereumContract<A>['estimateFee'],
    write: call('write') as EthereumContract<A>['write'],
    events: (event, options) => contract.events(event, options)
  };
}
