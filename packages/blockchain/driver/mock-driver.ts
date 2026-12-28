import { createHash, randomBytes } from 'node:crypto';
import {
  appConfig,
  BlockchainError,
  ConfigurationError,
  Environment,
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
  TokenInfo,
  TransactionRequest,
  TypedData,
  WalletAccount,
  WalletSigner,
  WalletSource
} from '../types';
import { MOCK_WALLET_KEY } from '../wallet/wallet-registry';
import { BlockchainDriver } from './blockchain-driver';

/** The gas of every transaction of the mock chain, at a price of one base unit. */
const MOCK_GAS = 21000n;

/** The balance of the built-in `mock` wallet, a thousand whole units. */
const MOCK_BALANCE = 1000n * 10n ** 18n;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** What a function of a mock contract receives besides its arguments. */
export type MockCallContext = {
  /** The chain of the contract */
  chain: MockChain;
  /** The address of the contract */
  address: string;
  /** The native currency sent with the call */
  value: bigint;
  /** `true` for a transaction, `false` for a read or a simulation, which must change nothing */
  write: boolean;
  /** The address calling */
  from?: string;
};

/** A function of a mock contract: returns its result, or throws a `MockRevert`. */
export type MockContractFunction = (
  args: readonly unknown[],
  context: MockCallContext
) => unknown;

/** Thrown by a function of a mock contract to revert its call. */
export class MockRevert extends Error {
  constructor(
    public readonly reason: string,
    public readonly args?: unknown[]
  ) {
    super(reason);
  }
}

type MockTransaction = {
  hash: string;
  from: string;
  to: string;
  value: bigint;
  nonce: number;
  failed: boolean;
  blockNumber?: bigint;
};

type MockToken = Omit<TokenInfo, 'address'> & {
  balances: Map<string, bigint>;
};

/**
 * The state of a network of the `mock` driver, kept in the process: balances, tokens, contracts answered by
 * functions of the test, transactions and events. A transaction is mined at once into a block of its own unless
 * `autoMine` is off.
 */
export class MockChain {
  /** The ID of the chain. */
  public chainId = 1337;
  /** Mine every transaction at once. Off, a transaction stays pending until `mine`. */
  public autoMine = true;

  /** @internal */
  private _blocks: ChainBlock[] = [];
  /** @internal */
  private _balances = new Map<string, bigint>();
  /** @internal */
  private _nonces = new Map<string, number>();
  /** @internal */
  private _transactions = new Map<string, MockTransaction>();
  /** @internal */
  private _events: ContractEvent[] = [];
  /** @internal */
  private _tokens = new Map<string, MockToken>();
  /** @internal */
  private _contracts = new Map<string, Record<string, MockContractFunction>>();
  /** @internal */
  private _contractWallets = new Map<string, string>();
  /** @internal */
  private _names = new Map<string, string>();
  /** @internal */
  private _nextError?: Error;
  /** @internal */
  private _revertNext = false;
  /** The hash of the transaction being applied. @internal */
  private _sending: string | undefined;

  constructor(public readonly network: string) {
    this.reset();
  }

  /** Forgets everything but the genesis block and the balance of the built-in `mock` wallet. */
  public reset(): void {
    this.chainId = 1337;
    this.autoMine = true;
    this._blocks = [];
    this._balances = new Map([[mockAddress(MOCK_WALLET_KEY), MOCK_BALANCE]]);
    this._nonces.clear();
    this._transactions.clear();
    this._events = [];
    this._tokens.clear();
    this._contracts.clear();
    this._contractWallets.clear();
    this._names.clear();
    this._nextError = undefined;
    this._revertNext = false;
    this.mine();
  }

  /** The latest block. */
  public head(): ChainBlock {
    return this._blocks[this._blocks.length - 1];
  }

  public block(number: bigint): ChainBlock | null {
    return this._blocks[Number(number)] ?? null;
  }

  /** Mines empty blocks, the first one holding the pending transactions. */
  public mine(blocks: number = 1): void {
    for (let i = 0; i < blocks; i++) {
      const number = BigInt(this._blocks.length);
      const block = {
        number,
        hash: digest(`${this.network}:block:${number}`),
        parentHash: this._blocks.length ? this.head().hash : digest('genesis'),
        timestamp: new Date()
      };
      this._blocks.push(block);
      for (const transaction of this._transactions.values()) {
        transaction.blockNumber ??= number;
      }
    }
  }

  /** Sets the balance of an address in base units, of the native currency or of a token. */
  public setBalance(address: string, value: bigint, token?: string): void {
    if (token) {
      this.requireToken(token).balances.set(address.toLowerCase(), value);
    } else {
      this._balances.set(address.toLowerCase(), value);
    }
  }

  public balance(address: string, token?: string): bigint {
    const balances = token ? this.requireToken(token).balances : this._balances;
    return balances.get(address.toLowerCase()) ?? 0n;
  }

  /** The next nonce of an address, without the transactions that miss the given confirmations. */
  public nonce(address: string, confirmations: number = 0): number {
    const sender = address.toLowerCase();
    const below = Number(this.head().number) + 2 - confirmations;
    const open = [...this._transactions.values()].filter(
      ({ from, blockNumber }) =>
        confirmations > 0 &&
        from === sender &&
        (blockNumber === undefined || Number(blockNumber) >= below)
    );
    return (this._nonces.get(sender) ?? 0) - open.length;
  }

  /** Deploys a token at an address, answering the functions of ERC-20. */
  public token(
    address: string,
    info: Partial<Omit<TokenInfo, 'address'>> = {}
  ) {
    this._tokens.set(address.toLowerCase(), {
      name: info.name ?? 'Mock Token',
      symbol: info.symbol ?? 'MOCK',
      decimals: info.decimals ?? 18,
      balances: new Map()
    });
  }

  /** Deploys a contract at an address, its functions answered by the ones given. */
  public contract(
    address: string,
    functions: Record<string, MockContractFunction>
  ): void {
    this._contracts.set(address.toLowerCase(), functions);
  }

  /** Deploys a smart contract wallet at an address, accepting the signatures of the key of its owner. */
  public contractWallet(address: string, owner: string): void {
    this._contractWallets.set(address.toLowerCase(), owner.toLowerCase());
  }

  /** The owner of the smart contract wallet at an address. */
  public contractWalletOwner(address: string): string | undefined {
    return this._contractWallets.get(address.toLowerCase());
  }

  /** Registers a name of an address, i.e. `alice.eth`. */
  public name(name: string, address: string): void {
    this._names.set(name, address.toLowerCase());
  }

  public resolveName(name: string): string | null {
    return this._names.get(name) ?? null;
  }

  public lookupAddress(address: string): string | null {
    for (const [name, owner] of this._names) {
      if (owner === address.toLowerCase()) {
        return name;
      }
    }
    return null;
  }

  /**
   * Emits an event of a contract in the next block, mined at once with `autoMine`. An event emitted by a function of
   * a contract belongs to the transaction calling it.
   *
   * @return {ContractEvent} The event.
   */
  public emit(
    address: string,
    event: string,
    args: Record<string, unknown> = {}
  ): ContractEvent {
    const number = this.head().number + 1n;
    const emitted: ContractEvent = {
      address: address.toLowerCase(),
      event,
      args,
      blockNumber: number,
      blockHash: digest(`${this.network}:block:${number}`),
      transactionHash: this._sending ?? digest(randomHex()),
      logIndex: this._events.filter((entry) => entry.blockNumber === number)
        .length
    };
    this._events.push(emitted);
    if (this.autoMine && !this._sending) {
      this.mine();
    }
    return emitted;
  }

  public events(): readonly ContractEvent[] {
    return this._events;
  }

  /**
   * Makes the next broadcast fail with an error, the transaction not reaching the chain: a
   * `BLOCKCHAIN_NETWORK_UNAVAILABLE` one as a node not answering, any other as a node refusing it.
   */
  public failNext(error: Error): void {
    this._nextError = error;
  }

  /** Makes the next transaction sent revert once it is mined: it pays its fee and changes nothing else. */
  public revertNext(): void {
    this._revertNext = true;
  }

  /** Forgets a transaction, as a node dropping it from its pool. */
  public drop(hash: string): void {
    this._transactions.delete(hash);
  }

  public transaction(hash: string): MockTransaction | undefined {
    return this._transactions.get(hash);
  }

  public tokenInfo(address: string): TokenInfo | undefined {
    const token = this._tokens.get(address.toLowerCase());
    return token
      ? {
          address: address.toLowerCase(),
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals
        }
      : undefined;
  }

  /**
   * Records a transaction of an address, taking its fee and its value, in the pending block. Its nonce must be the
   * next one of the address, as a node mining every transaction at once queues none.
   *
   * @return {string} The hash of the transaction.
   */
  public send(
    from: string,
    to: string,
    value: bigint,
    nonce: number | undefined,
    apply: () => void = () => {},
    hash: string = digest(`${this.network}:${from}:${randomHex()}`)
  ): string {
    if (this._nextError !== undefined) {
      const error = this._nextError;
      this._nextError = undefined;
      throw error;
    }
    const sender = from.toLowerCase();
    const expected = this.nonce(sender);
    if (nonce !== undefined && nonce !== expected) {
      throw new BlockchainError(
        ErrorCode.BlockchainRequestFailed,
        `Nonce too ${nonce < expected ? 'low' : 'high'}: the next nonce of ${sender} is ${expected}, not ${nonce}`,
        { network: this.network, operation: 'sendTransaction' }
      );
    }
    if (this.balance(sender) < value + MOCK_GAS) {
      throw new BlockchainError(
        ErrorCode.BlockchainInsufficientFunds,
        `The address ${sender} cannot pay ${value + MOCK_GAS} on the '${this.network}' network`,
        { network: this.network, address: sender }
      );
    }
    const failed = this._revertNext;
    this._revertNext = false;
    this._balances.set(sender, this.balance(sender) - MOCK_GAS);
    if (!failed) {
      this._sending = hash;
      try {
        apply();
      } finally {
        this._sending = undefined;
      }
      this._balances.set(sender, this.balance(sender) - value);
      this._balances.set(to.toLowerCase(), this.balance(to) + value);
    }
    this._nonces.set(sender, expected + 1);
    this._transactions.set(hash, {
      hash,
      from: sender,
      to: to.toLowerCase(),
      value,
      nonce: expected,
      failed
    });
    if (this.autoMine) {
      this.mine();
    }
    return hash;
  }

  /** Runs a function of a contract or of a token. */
  public call(
    call: ContractCall,
    context: Pick<MockCallContext, 'from' | 'write'>
  ): unknown {
    const address = call.address.toLowerCase();
    const args = call.args ?? [];
    const fn =
      this._contracts.get(address)?.[call.function] ??
      (this._tokens.has(address)
        ? this.tokenFunction(address, call.function)
        : undefined);
    if (!fn) {
      throw new BlockchainError(
        ErrorCode.BlockchainRequestInvalid,
        `The mock contract ${address} has no function '${call.function}' on the '${this.network}' network`,
        {
          network: this.network,
          operation: call.function,
          reason: 'function'
        }
      );
    }
    try {
      return fn(args, {
        chain: this,
        address,
        value: call.value ?? 0n,
        write: context.write,
        from: context.from?.toLowerCase()
      });
    } catch (error) {
      if (!(error instanceof MockRevert)) {
        throw error;
      }
      throw new BlockchainError(
        ErrorCode.BlockchainContractReverted,
        `The call of '${call.function}' reverted: ${error.reason}`,
        {
          network: this.network,
          contract: address,
          function: call.function,
          reason: error.reason,
          args: error.args
        }
      );
    }
  }

  /** @internal */
  private requireToken(address: string): MockToken {
    const token = this._tokens.get(address.toLowerCase());
    if (!token) {
      throw new BlockchainError(
        ErrorCode.BlockchainRequestInvalid,
        `No mock token at ${address} on the '${this.network}' network, deploy it with mockChain().token()`,
        { network: this.network, reason: 'token' }
      );
    }
    return token;
  }

  /** The functions of ERC-20 a mock token answers. @internal */
  private tokenFunction(
    address: string,
    name: string
  ): MockContractFunction | undefined {
    const token = this.requireToken(address);
    const functions: Record<string, MockContractFunction> = {
      name: () => token.name,
      symbol: () => token.symbol,
      decimals: () => token.decimals,
      totalSupply: () =>
        [...token.balances.values()].reduce((sum, value) => sum + value, 0n),
      balanceOf: ([owner]) => this.balance(String(owner), address),
      transfer: ([to, amount], { from, write }) => {
        const value = BigInt(amount as bigint);
        const sender = from ?? '';
        if (this.balance(sender, address) < value) {
          throw new MockRevert('ERC20: transfer amount exceeds balance');
        }
        if (write) {
          this.setBalance(
            sender,
            this.balance(sender, address) - value,
            address
          );
          this.setBalance(
            String(to),
            this.balance(String(to), address) + value,
            address
          );
          this.emit(address, 'Transfer', {
            from: sender,
            to: String(to).toLowerCase(),
            value
          });
        }
        return true;
      }
    };
    return functions[name];
  }
}

const MOCK_CHAINS = Symbol.for('appweaver.BlockchainMockChains');
const globals = globalThis as { [MOCK_CHAINS]?: Map<string, MockChain> };
const chains = (globals[MOCK_CHAINS] ??= new Map<string, MockChain>());

/**
 * Returns the chain of a network of the `mock` driver, to prepare its state and to mine its blocks in a test.
 *
 * @example
 * mockChain().setBalance(address, 10n ** 18n);
 *
 * @param {string} [network='mock'] - The name of the network.
 * @return {MockChain} The chain.
 */
export function mockChain(network: string = 'mock'): MockChain {
  let chain = chains.get(network);
  if (!chain) {
    chain = new MockChain(network);
    chains.set(network, chain);
  }
  return chain;
}

/**
 * Returns the address of a key on the networks of the `mock` driver.
 *
 * @param {string} key - A private key, or any text.
 * @return {string} The address.
 */
export function mockAddress(key: string): string {
  return `0x${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
}

/**
 * Returns the signature the `mock` driver accepts for a message of an address, i.e. the one a test signs in with.
 *
 * @param {string} address - The address signing.
 * @param {string | Uint8Array} message - The message.
 * @return {string} The signature.
 */
export function mockSignature(
  address: string,
  message: string | Uint8Array
): string {
  return digest(
    `${address.toLowerCase()}:${Buffer.from(message).toString('hex')}`
  );
}

/**
 * The built-in `mock` driver, calling no node, for the tests and the development without a chain. Its addresses are
 * derived from their keys by a hash, its signatures from the address and the message, so anyone can sign for any
 * address: it is refused in production. Its state is the `MockChain` of its network, prepared with `mockChain()`.
 */
export class MockBlockchainDriver extends BlockchainDriver {
  public readonly capabilities: readonly BlockchainCapability[] = [
    'contracts',
    'events',
    'tokens',
    'typed-data',
    'names',
    'sign-in'
  ];

  /** @internal */
  private readonly _chain: MockChain;
  /** The signed transactions not sent yet, by hash. @internal */
  private readonly _signed = new Map<string, () => void>();

  constructor(network: BlockchainNetwork) {
    if ((appConfig.ENV as Environment) === Environment.Production) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The '${network.name}' network uses the mock blockchain driver, which is not available in production`
      );
    }
    const chain = mockChain(network.name);
    super({
      ...network,
      chainId: network.chainId ?? chain.chainId,
      currency: network.currency ?? 'ETH',
      decimals: network.decimals ?? 18
    });
    this._chain = chain;
  }

  public isAddress(value: string): boolean {
    return ADDRESS.test(value);
  }

  public normalizeAddress(value: string): string {
    if (!this.isAddress(value)) {
      throw new BlockchainError(
        ErrorCode.BlockchainAddressInvalid,
        `Invalid address '${value}' on the '${this.network.name}' network`,
        { address: value, network: this.network.name }
      );
    }
    return value.toLowerCase();
  }

  public async createAccount(source: WalletSource): Promise<WalletAccount> {
    if ('signer' in source) {
      return {
        address: this.normalizeAddress(source.signer.address),
        signer: source.signer
      };
    }
    const key =
      'privateKey' in source
        ? source.privateKey
        : mnemonicKey(source.mnemonic, source.accountIndex);
    return { address: mockAddress(key), signer: undefined };
  }

  public generateWallet(): GeneratedWallet {
    const mnemonic = Array.from({ length: 12 }, () => randomHex()).join(' ');
    const privateKey = mnemonicKey(mnemonic);
    return { address: mockAddress(privateKey), privateKey, mnemonic };
  }

  public async getChainId(): Promise<number> {
    return this._chain.chainId;
  }

  public async getBlockNumber(): Promise<bigint> {
    return this._chain.head().number;
  }

  public async getBlock(
    block: BlockRef = 'latest'
  ): Promise<ChainBlock | null> {
    return this._chain.block(this.blockNumber(block));
  }

  public async getBalance(
    address: string,
    options: { token?: string } = {}
  ): Promise<bigint> {
    return this._chain.balance(address, options.token);
  }

  public async getTransaction(hash: string): Promise<ChainTransaction | null> {
    const transaction = this._chain.transaction(hash);
    if (!transaction) {
      return null;
    }
    const mined = transaction.blockNumber !== undefined;
    return {
      hash,
      from: transaction.from,
      to: transaction.to,
      value: transaction.value,
      nonce: transaction.nonce,
      status: !mined ? 'pending' : transaction.failed ? 'failed' : 'success',
      confirmations: mined
        ? Number(this._chain.head().number - transaction.blockNumber! + 1n)
        : 0,
      ...(mined
        ? {
            blockNumber: transaction.blockNumber,
            blockHash: this._chain.block(transaction.blockNumber!)!.hash,
            fee: MOCK_GAS
          }
        : {})
    };
  }

  public async getNonce(
    address: string,
    options: { confirmations?: number } = {}
  ): Promise<number> {
    return this._chain.nonce(address, options.confirmations);
  }

  public async estimateFee(): Promise<FeeEstimate> {
    return { gas: MOCK_GAS, gasPrice: 1n, fee: MOCK_GAS };
  }

  public async signTransaction(
    account: WalletAccount,
    request: TransactionRequest
  ): Promise<SignedTransaction> {
    if (!request.token) {
      return this.sign(account, request.to, request.value ?? 0n, request.nonce);
    }
    return this.signContractWrite(account, {
      address: request.token,
      abi: undefined,
      function: 'transfer',
      args: [request.to, request.value ?? 0n],
      nonce: request.nonce
    });
  }

  public async broadcastTransaction(signed: SignedTransaction): Promise<void> {
    const send = this._signed.get(signed.hash);
    if (send) {
      send();
      this._signed.delete(signed.hash);
    } else if (!this._chain.transaction(signed.hash)) {
      throw new BlockchainError(
        ErrorCode.BlockchainRequestInvalid,
        `The transaction ${signed.hash} was not signed for the '${this.network.name}' network`,
        { network: this.network.name, reason: 'transaction' }
      );
    }
  }

  public async signMessage(
    account: WalletAccount,
    message: string | Uint8Array
  ): Promise<string> {
    // A signer is asked as a real driver asks it, its answer replaced by the signature the mock chain verifies
    await (account.signer as WalletSigner | undefined)?.sign(
      digest(Buffer.from(message).toString('hex'))
    );
    return mockSignature(account.address, message);
  }

  public async verifyMessage(
    signed: SignedMessage,
    options: { contracts?: boolean } = {}
  ): Promise<SignerKind | null> {
    if (!this.isAddress(signed.address)) {
      return null;
    }
    if (mockSignature(signed.address, signed.message) === signed.signature) {
      return 'key';
    }
    const owner = this._chain.contractWalletOwner(signed.address);
    return options.contracts !== false &&
      owner &&
      mockSignature(owner, signed.message) === signed.signature
      ? 'contract'
      : null;
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  /** The mock chain reads no ABI, so the ones of the standards are empty. */
  public override builtinAbi(name: string): unknown {
    return ['erc20', 'erc721', 'erc1155', 'erc4626'].includes(
      name.toLowerCase()
    )
      ? []
      : undefined;
  }

  public override async readContract(call: ContractCall): Promise<unknown> {
    return this._chain.call(call, { from: call.from, write: false });
  }

  public override async simulateContract(call: ContractCall): Promise<unknown> {
    return this._chain.call(call, { from: call.from, write: false });
  }

  public override async signContractWrite(
    account: WalletAccount,
    call: ContractCall
  ): Promise<SignedTransaction> {
    // Reverts before anything is signed, as the simulation of a real driver does
    this._chain.call(call, { from: account.address, write: false });
    return this.sign(account, call.address, call.value ?? 0n, call.nonce, () =>
      this._chain.call(call, { from: account.address, write: true })
    );
  }

  public override async estimateContractFee(): Promise<FeeEstimate> {
    return this.estimateFee();
  }

  public override async getEvents(
    query: ContractEventQuery
  ): Promise<ContractEvent[]> {
    const from = this.blockNumber(query.fromBlock ?? 'latest');
    const to = this.blockNumber(query.toBlock ?? 'latest');
    const address = query.address.toLowerCase();
    return this._chain
      .events()
      .filter(
        (event) =>
          event.address === address &&
          (query.event === undefined || event.event === query.event) &&
          event.blockNumber >= from &&
          event.blockNumber <= to &&
          Object.entries(query.filter ?? {}).every(
            ([key, value]) =>
              String(event.args[key]).toLowerCase() ===
              String(value).toLowerCase()
          )
      );
  }

  public override async getToken(address: string): Promise<TokenInfo> {
    const token = this._chain.tokenInfo(address);
    if (!token) {
      throw new BlockchainError(
        ErrorCode.BlockchainRequestInvalid,
        `No mock token at ${address} on the '${this.network.name}' network, deploy it with mockChain().token()`,
        { network: this.network.name, reason: 'token' }
      );
    }
    return token;
  }

  public override async signTypedData(
    account: WalletAccount,
    typedData: TypedData
  ): Promise<string> {
    return this.signMessage(account, typedDataText(typedData));
  }

  public override async verifyTypedData(
    signed: Omit<SignedMessage, 'message'> & { typedData: TypedData },
    options?: { contracts?: boolean }
  ): Promise<SignerKind | null> {
    return this.verifyMessage(
      { ...signed, message: typedDataText(signed.typedData) },
      options
    );
  }

  public override async resolveName(name: string): Promise<string | null> {
    return this._chain.resolveName(name);
  }

  public override async lookupAddress(address: string): Promise<string | null> {
    return this._chain.lookupAddress(address);
  }

  /** Keeps a transaction of an account until it is broadcast, under the hash it is sent with. @internal */
  private sign(
    account: WalletAccount,
    to: string,
    value: bigint,
    nonce: number | undefined,
    apply?: () => void
  ): SignedTransaction {
    const hash = digest(
      `${this.network.name}:${account.address}:${randomHex()}`
    );
    this._signed.set(hash, () =>
      this._chain.send(account.address, to, value, nonce, apply, hash)
    );
    return { hash, raw: hash };
  }

  /** The number of a block by its position. @internal */
  private blockNumber(block: BlockRef): bigint {
    if (typeof block === 'bigint') {
      return block;
    }
    return block === 'earliest' ? 0n : this._chain.head().number;
  }
}

function digest(value: string): string {
  return `0x${createHash('sha256').update(value).digest('hex')}`;
}

/** The private key of an account of a recovery phrase, the first one being the key generated with the phrase. */
function mnemonicKey(mnemonic: string, accountIndex: number = 0): string {
  return digest(`${mnemonic}:${accountIndex}`);
}

function randomHex(): string {
  return randomBytes(4).toString('hex');
}

/** A structured message as text, its integers as strings. */
function typedDataText(typedData: TypedData): string {
  return JSON.stringify(typedData, (_key, value) =>
    typeof value === 'bigint' ? value.toString() : value
  );
}
