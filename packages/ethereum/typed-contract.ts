import type {
  Abi,
  ContractEventName,
  ContractFunctionArgs,
  ContractFunctionName,
  ContractFunctionReturnType
} from 'viem';
import {
  BlockchainContract,
  ContractDefinition,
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

/** The definition of a contract with an ABI declared `as const`, for its functions and events to be typed. */
export type EthereumContractDefinition<A extends Abi> = Omit<
  ContractDefinition,
  'abi'
> & { abi: A };

/** The arguments and the options of a call, the arguments required for a function having some. */
type CallParams<
  A extends Abi,
  M extends Read | Write,
  F extends ContractFunctionName<A, M>,
  O
> =
  readonly [] extends ContractFunctionArgs<A, M, F>
    ? [args?: ContractFunctionArgs<A, M, F>, options?: O]
    : [args: ContractFunctionArgs<A, M, F>, options?: O];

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
    ...params: CallParams<A, Read, F, ContractReadOptions>
  ): Promise<ContractFunctionReturnType<A, Read, F>>;

  /** Runs a write of the contract without sending it. */
  simulate<F extends ContractFunctionName<A, Write>>(
    fn: F,
    ...params: CallParams<A, Write, F, ContractWriteOptions>
  ): Promise<ContractFunctionReturnType<A, Write, F>>;

  /** Estimates the gas and the fee of a write of the contract. */
  estimateFee<F extends ContractFunctionName<A, Write>>(
    fn: F,
    ...params: CallParams<A, Write, F, ContractWriteOptions>
  ): Promise<FeeEstimate>;

  /** Sends a transaction calling a function of the contract. */
  write<F extends ContractFunctionName<A, Write>>(
    fn: F,
    ...params: CallParams<A, Write, F, ContractWriteOptions>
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
  return new TypedContract(
    defineContract(definition).name
  ) as unknown as EthereumContract<A>;
}

/** The untyped contract, its methods the ones the ABI types. */
class TypedContract extends BlockchainContract {
  public get contract(): BlockchainContract {
    return this;
  }

  public override at(address: string): TypedContract {
    return new TypedContract(this.name, address);
  }
}
