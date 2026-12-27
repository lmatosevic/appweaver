import {
  BlockchainError,
  ErrorCode,
  HealthCheckResult
} from '@appweaver/common';
import {
  BlockchainCapability,
  BlockchainNetwork,
  BlockRef,
  ChainBlock,
  ChainTransaction,
  ContractCall,
  ContractEvent,
  ContractEventQuery,
  FeeEstimate,
  GeneratedWallet,
  SignedMessage,
  SignedTransaction,
  SignerKind,
  SignInMessage,
  TokenInfo,
  TransactionRequest,
  TypedData,
  WalletAccount,
  WalletSource
} from '../types';
import {
  formatSignInMessage,
  parseSignInMessage
} from '../utils/sign-in-message';

/** The class of a driver, created once per network using it. */
export type BlockchainDriverClass = new (
  network: BlockchainNetwork
) => BlockchainDriver;

/**
 * The driver of the networks of one family of chains, provided by a module as a `BlockchainDriver` provider named by
 * the driver name, i.e. `ethereum` of `@appweaver/ethereum` for every EVM chain. It speaks the amounts as `bigint`
 * base units and the addresses, hashes and signatures as strings, and throws a `BlockchainError`:
 * `BLOCKCHAIN_CONTRACT_REVERTED` for a reverted call, `BLOCKCHAIN_INSUFFICIENT_FUNDS` for an account that cannot pay,
 * `BLOCKCHAIN_REQUEST_INVALID` for a request that cannot be built, `BLOCKCHAIN_NETWORK_UNAVAILABLE` when no node
 * answered (a timeout, a connection or HTTP error, a rate limit), `BLOCKCHAIN_REQUEST_FAILED` for any other answer of
 * a node. The contract is shaped after the account-based chains with nonces and gas, i.e. the EVM ones.
 */
export abstract class BlockchainDriver {
  /** What the driver can do, a method of a missing capability throwing `BLOCKCHAIN_CAPABILITY_UNSUPPORTED`. */
  abstract readonly capabilities: readonly BlockchainCapability[];

  /** The namespace of the chains of the driver (CAIP-2), the accounts of a wallet sign-in stored under it. */
  public readonly namespace: string = 'eip155';

  /** The name of the accounts of the chain in a sign-in message, i.e. `Ethereum`. */
  protected readonly accountName: string = 'Ethereum';

  constructor(public readonly network: BlockchainNetwork) {}

  /** Tells whether a value is an address of the chain. */
  abstract isAddress(value: string): boolean;

  /**
   * Returns an address in the one form the chain compares it by, i.e. with the checksum of EIP-55.
   *
   * @throws {BlockchainError} `BLOCKCHAIN_ADDRESS_INVALID` for a value that is not an address.
   */
  abstract normalizeAddress(value: string): string;

  /** Creates the account of a key: a private key, a recovery phrase or a signer keeping the key elsewhere. */
  abstract createAccount(source: WalletSource): Promise<WalletAccount>;

  /** Generates a new key from a random recovery phrase. */
  abstract generateWallet(): GeneratedWallet;

  /** Reads the ID of the chain from its node. */
  abstract getChainId(): Promise<number>;

  abstract getBlockNumber(): Promise<bigint>;

  abstract getBlock(block?: BlockRef): Promise<ChainBlock | null>;

  /** Reads the balance of an address in base units, of the native currency or of a token contract. */
  abstract getBalance(
    address: string,
    options?: { token?: string; block?: BlockRef }
  ): Promise<bigint>;

  /** Reads a transaction and its state, `null` for one no node knows. */
  abstract getTransaction(hash: string): Promise<ChainTransaction | null>;

  /**
   * Reads the nonce of the next transaction of an address, counting the pending ones, or only the ones in a block with
   * the given confirmations: every nonce below that one is used for good.
   */
  abstract getNonce(
    address: string,
    options?: { confirmations?: number }
  ): Promise<number>;

  /** Estimates the gas and the fee of a transaction sent from an address. */
  abstract estimateFee(
    from: string,
    request: TransactionRequest
  ): Promise<FeeEstimate>;

  /**
   * Builds and signs a transfer of the native currency or of a token, or a transaction with raw data, without
   * sending it: its hash is stored before `broadcastTransaction` sends it.
   *
   * @return {Promise<SignedTransaction>} The signed transaction and its hash.
   */
  abstract signTransaction(
    account: WalletAccount,
    request: TransactionRequest
  ): Promise<SignedTransaction>;

  /**
   * Sends a signed transaction to the network. It resolves for a transaction a node accepted or already has in its
   * pool, so sending one again never sends it twice.
   *
   * @throws {BlockchainError} `BLOCKCHAIN_NETWORK_UNAVAILABLE` only when no node answered, the transaction then
   * possibly sent; any other error is the refusal of a node, the transaction not sent.
   */
  abstract broadcastTransaction(signed: SignedTransaction): Promise<void>;

  /** Signs a message with the key of an account (EIP-191 on an EVM chain). */
  abstract signMessage(
    account: WalletAccount,
    message: string | Uint8Array
  ): Promise<string>;

  /**
   * Verifies the signature of a message for an address.
   *
   * @param {SignedMessage} signed - The address, the message and the signature.
   * @param {object} [options] - `contracts`: also ask a smart contract wallet at the address, with a call to the
   * network. Default: `true`.
   * @return {Promise<SignerKind | null>} What signed the message, `null` for a signature that is not the one of the
   * address.
   */
  abstract verifyMessage(
    signed: SignedMessage,
    options?: { contracts?: boolean }
  ): Promise<SignerKind | null>;

  /** Checks that a node of the network answers, with the chain ID of its config. */
  abstract checkHealth(): Promise<HealthCheckResult>;

  /** Tells whether the driver has a capability. */
  public supports(capability: BlockchainCapability): boolean {
    return this.capabilities.includes(capability);
  }

  /**
   * Returns an ABI built into the driver by its name, i.e. `erc20`.
   *
   * @return {unknown} The ABI, `undefined` for a name the driver has no ABI of.
   */
  public builtinAbi(name: string): unknown {
    return undefined;
  }

  /** Reads a function of a contract, without a transaction. */
  public async readContract(call: ContractCall): Promise<unknown> {
    throw this.unsupported('contracts');
  }

  /** Runs a write of a contract without sending it, returning what it would return or throwing its revert. */
  public async simulateContract(call: ContractCall): Promise<unknown> {
    throw this.unsupported('contracts');
  }

  /**
   * Builds and signs a call of a function of a contract, without sending it, throwing its revert when it would
   * revert.
   *
   * @return {Promise<SignedTransaction>} The signed transaction and its hash.
   */
  public async signContractWrite(
    account: WalletAccount,
    call: ContractCall
  ): Promise<SignedTransaction> {
    throw this.unsupported('contracts');
  }

  /** Estimates the gas and the fee of a write of a contract. */
  public async estimateContractFee(
    from: string,
    call: ContractCall
  ): Promise<FeeEstimate> {
    throw this.unsupported('contracts');
  }

  /** Reads the events a contract emitted in a range of blocks, in their order. */
  public async getEvents(query: ContractEventQuery): Promise<ContractEvent[]> {
    throw this.unsupported('events');
  }

  /** Reads the name, the symbol and the decimals of a token contract. */
  public async getToken(address: string): Promise<TokenInfo> {
    throw this.unsupported('tokens');
  }

  /** Signs a structured message with the key of an account (EIP-712). */
  public async signTypedData(
    account: WalletAccount,
    typedData: TypedData
  ): Promise<string> {
    throw this.unsupported('typed-data');
  }

  /** Verifies the signature of a structured message for an address. */
  public async verifyTypedData(
    signed: Omit<SignedMessage, 'message'> & { typedData: TypedData },
    options?: { contracts?: boolean }
  ): Promise<SignerKind | null> {
    throw this.unsupported('typed-data');
  }

  /** Resolves a name to its address, i.e. an ENS name, `null` for a name with none. */
  public async resolveName(name: string): Promise<string | null> {
    throw this.unsupported('names');
  }

  /** Finds the primary name of an address, i.e. its ENS name, `null` for an address with none. */
  public async lookupAddress(address: string): Promise<string | null> {
    throw this.unsupported('names');
  }

  /** Writes the sign-in message of the chain a wallet signs (EIP-4361). */
  public createSignInMessage(fields: SignInMessage): string {
    this.require('sign-in');
    return formatSignInMessage(fields, this.accountName);
  }

  /**
   * Parses a sign-in message of the chain.
   *
   * @throws {BlockchainError} `BLOCKCHAIN_SIGNATURE_INVALID` for a message of another format.
   */
  public parseSignInMessage(message: string): SignInMessage {
    this.require('sign-in');
    return parseSignInMessage(message, this.accountName);
  }

  /**
   * Checks that the driver has a capability.
   *
   * @throws {BlockchainError} `BLOCKCHAIN_CAPABILITY_UNSUPPORTED` for a missing one.
   */
  protected require(capability: BlockchainCapability): void {
    if (!this.supports(capability)) {
      throw this.unsupported(capability);
    }
  }

  /** The error of a capability the driver lacks. */
  protected unsupported(capability: BlockchainCapability): BlockchainError {
    return new BlockchainError(
      ErrorCode.BlockchainCapabilityUnsupported,
      `The '${this.network.driver}' driver of the '${this.network.name}' network does not support ${capability}`,
      { network: this.network.name, capability }
    );
  }
}
