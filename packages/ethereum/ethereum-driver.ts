import { setTimeout as sleep } from 'node:timers/promises';
import {
  Abi,
  AbiEvent,
  Address,
  BaseError,
  BlockNotFoundError,
  Chain,
  ContractFunctionRevertedError,
  createPublicClient,
  defineChain,
  Eip1559FeesNotSupportedError,
  encodeFunctionData,
  erc1155Abi,
  erc20Abi,
  erc20Abi_bytes32,
  erc4626Abi,
  erc721Abi,
  ExecutionRevertedError,
  fallback,
  getAddress,
  hashMessage,
  hashTypedData,
  Hex,
  hexToBigInt,
  hexToString,
  http,
  HttpRequestError,
  InsufficientFundsError,
  isAddress,
  isAddressEqual,
  isHex,
  keccak256,
  LocalAccount,
  numberToHex,
  parseAbi,
  parseSignature,
  PublicClient,
  recoverAddress,
  recoverMessageAddress,
  recoverTypedDataAddress,
  ResponseBodyTooLargeError,
  RpcRequestError,
  serializeSignature,
  serializeTransaction,
  size,
  slice,
  TimeoutError,
  toHex,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  Transport,
  TypedDataDefinition
} from 'viem';
import {
  english,
  generateMnemonic,
  mnemonicToAccount,
  privateKeyToAccount,
  toAccount
} from 'viem/accounts';
import * as chains from 'viem/chains';
import { normalize } from 'viem/ens';
import {
  BlockchainCapability,
  BlockchainDriver,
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
  toJsonValue,
  TransactionFees,
  TransactionRequest,
  TypedData,
  WalletAccount,
  WalletSigner,
  WalletSource
} from '@appweaver/blockchain';
import {
  BlockchainError,
  ConfigurationError,
  ErrorCode,
  HealthCheckResult,
  isAppweaverError
} from '@appweaver/common';

/** The names a chain of viem is also known by. */
const CHAIN_ALIASES: Record<string, string> = {
  ethereum: 'mainnet',
  local: 'anvil'
};

/** The ERC-20 ABI with the errors of ERC-6093, which the tokens of OpenZeppelin 5 revert with. */
const ERC20_ABI: Abi = [
  ...erc20Abi,
  ...parseAbi([
    'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
    'error ERC20InvalidSender(address sender)',
    'error ERC20InvalidReceiver(address receiver)',
    'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
    'error ERC20InvalidApprover(address approver)',
    'error ERC20InvalidSpender(address spender)'
  ])
];

/** The ABIs built into the driver, by the name a contract of the config takes them by. */
const BUILTIN_ABIS: Record<string, Abi> = {
  erc20: ERC20_ABI,
  erc721: erc721Abi,
  erc1155: erc1155Abi,
  erc4626: erc4626Abi
};

/** What every chain can do, the names being of the chains with ENS only. */
const CAPABILITIES: BlockchainCapability[] = [
  'contracts',
  'events',
  'tokens',
  'typed-data',
  'sign-in'
];

/** The order of the curve of the keys (secp256k1), a node refusing an `s` in its upper half (EIP-2). */
const CURVE_ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** What a node answers a transaction it already has, as geth, Nethermind, Besu and anvil word it. */
const KNOWN_TRANSACTION =
  /already known|alreadyknown|already imported|known transaction/i;

/** What geth answers an estimate the balance of the account cannot pay the gas of, which viem reads as a revert. */
const GAS_NOT_PAID = /gas required exceeds allowance/i;

/** The codes a node answers a rate limit with: the one of EIP-1474, of Alchemy and of QuickNode. */
const RATE_LIMIT_CODES = [-32005, 429, -32007];

/** The first wait before a transaction is sent again, doubled every time. */
const RETRY_DELAY = 150;

/** What the error of a call is told with. */
type ErrorContext = {
  contract?: string;
  function?: string;
  address?: string;
};

/**
 * The `ethereum` driver of the blockchain networks, for Ethereum and every EVM chain, on viem. A network names its
 * chain as viem does (`mainnet`, `sepolia`, `polygon`, `arbitrum`, `optimism`, `base`, `bsc`, ...) or sets the
 * `chainId` and the `rpcUrls` of a chain viem does not know. The requests go through `fetch`, a failed one retried
 * and then sent to the next RPC URL.
 */
export class EthereumDriver extends BlockchainDriver {
  public readonly capabilities: readonly BlockchainCapability[];

  /** @internal */
  private readonly _chain: Chain;
  /** @internal */
  private readonly _client: PublicClient;
  /** The node of every RPC URL, a transaction being sent to each by itself. @internal */
  private readonly _nodes: ReturnType<Transport>[];
  /** The parts of the RPC URLs no error tells: the URLs, their paths, queries and credentials. @internal */
  private readonly _secrets: string[];

  constructor(network: BlockchainNetwork) {
    const chain = resolveChain(network);
    super({
      ...network,
      chainId: chain.id,
      currency: chain.nativeCurrency.symbol,
      decimals: chain.nativeCurrency.decimals,
      rpcUrls: [...chain.rpcUrls.default.http],
      explorerUrl: network.explorerUrl ?? chain.blockExplorers?.default.url
    });
    this._chain = chain;
    this.capabilities = chain.contracts?.ensUniversalResolver
      ? [...CAPABILITIES, 'names']
      : CAPABILITIES;
    this._secrets = urlSecrets(this.network.rpcUrls);
    const transports = this.network.rpcUrls.map((url) =>
      http(url, {
        timeout: network.timeout,
        retryCount: network.maxRetries
      })
    );
    this._nodes = transports.map((transport) => transport({ chain }));
    this._client = createPublicClient({
      chain,
      // Every URL retries its own requests, so the round over the URLs is not retried again
      transport:
        transports.length === 1
          ? transports[0]
          : fallback(transports, { retryCount: 0 }),
      // The interval of the calls of the client that poll, i.e. `waitForTransactionReceipt`
      pollingInterval: network.pollingInterval
    });
  }

  /** The viem client of the network, for the calls the driver does not wrap. Its errors are the ones of viem. */
  public get client(): PublicClient {
    return this._client;
  }

  public isAddress(value: string): boolean {
    return isAddress(value);
  }

  public normalizeAddress(value: string): string {
    return this.address(value);
  }

  public async createAccount(source: WalletSource): Promise<WalletAccount> {
    try {
      const account =
        'signer' in source
          ? this.signerAccount(source.signer)
          : 'privateKey' in source
            ? privateKeyToAccount(hex(source.privateKey))
            : mnemonicToAccount(source.mnemonic, {
                addressIndex: source.accountIndex ?? 0
              });
      return { address: account.address, signer: account };
    } catch (e) {
      // The message of viem may quote the key, so only its kind is told
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Invalid key of a wallet of the '${this.network.name}' network: ${
          'signer' in source
            ? (e as Error).message
            : 'privateKey' in source
              ? 'the private key must be a 0x hex string of 32 bytes'
              : 'the mnemonic is not a valid recovery phrase'
        }`
      );
    }
  }

  public generateWallet(): GeneratedWallet {
    const mnemonic = generateMnemonic(english);
    const account = mnemonicToAccount(mnemonic);
    return {
      address: account.address,
      privateKey: toHex(account.getHdKey().privateKey!),
      mnemonic
    };
  }

  public getChainId(): Promise<number> {
    return this.run('getChainId', () => this._client.getChainId());
  }

  public getBlockNumber(): Promise<bigint> {
    return this.run('getBlockNumber', () =>
      this._client.getBlockNumber({ cacheTime: 0 })
    );
  }

  public async getBlock(
    block: BlockRef = 'latest'
  ): Promise<ChainBlock | null> {
    try {
      const found = await this._client.getBlock(blockParam(block));
      return {
        number: found.number ?? 0n,
        hash: found.hash ?? '',
        parentHash: found.parentHash,
        timestamp: new Date(Number(found.timestamp) * 1000)
      };
    } catch (e) {
      if (e instanceof BlockNotFoundError) {
        return null;
      }
      throw this.toError(e, 'getBlock');
    }
  }

  public getBalance(
    address: string,
    options: { token?: string; block?: BlockRef } = {}
  ): Promise<bigint> {
    const owner = this.address(address);
    const block = blockParam(options.block);
    return this.run('getBalance', () =>
      options.token
        ? this._client.readContract({
            address: this.address(options.token),
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [owner],
            ...block
          })
        : this._client.getBalance({ address: owner, ...block })
    );
  }

  public async getTransaction(hash: string): Promise<ChainTransaction | null> {
    try {
      const transaction = await this._client.getTransaction({
        hash: hex(hash)
      });
      const base = {
        hash: transaction.hash,
        from: transaction.from,
        to: transaction.to,
        value: transaction.value,
        nonce: transaction.nonce
      };
      const receipt =
        transaction.blockNumber === null
          ? undefined
          : await this._client
              .getTransactionReceipt({ hash: transaction.hash })
              .catch((e) => {
                if (e instanceof TransactionReceiptNotFoundError) {
                  return undefined;
                }
                throw e;
              });
      if (!receipt) {
        return { ...base, status: 'pending', confirmations: 0 };
      }
      const head = await this._client.getBlockNumber({ cacheTime: 0 });
      // A few nodes tell no price in the receipt, and a rollup adds the fee of its data on the first layer
      const { effectiveGasPrice, l1Fee } = receipt as {
        effectiveGasPrice: bigint | null;
        l1Fee?: bigint | Hex | null;
      };
      const gasPrice = effectiveGasPrice ?? transaction.gasPrice;
      return {
        ...base,
        status: receipt.status === 'success' ? 'success' : 'failed',
        confirmations: Math.max(Number(head - receipt.blockNumber) + 1, 1),
        blockNumber: receipt.blockNumber,
        blockHash: receipt.blockHash,
        ...(gasPrice != null
          ? { fee: receipt.gasUsed * gasPrice + BigInt(l1Fee ?? 0) }
          : {}),
        ...(receipt.contractAddress
          ? { contractAddress: receipt.contractAddress }
          : {})
      };
    } catch (e) {
      if (e instanceof TransactionNotFoundError) {
        return null;
      }
      throw this.toError(e, 'getTransaction');
    }
  }

  public getNonce(address: string): Promise<number> {
    return this.run('getNonce', () =>
      this._client.getTransactionCount({
        address: this.address(address),
        blockTag: 'pending'
      })
    );
  }

  public estimateFee(
    from: string,
    request: TransactionRequest
  ): Promise<FeeEstimate> {
    if (request.token) {
      return this.estimateCall('estimateFee', from, this.tokenTransfer(request));
    }
    return this.run(
      'estimateFee',
      () =>
        this.fee(
          this._client.estimateGas({
            account: this.address(from),
            ...this.transfer(request)
          })
        ),
      { address: from }
    );
  }

  public signTransaction(
    account: WalletAccount,
    request: TransactionRequest
  ): Promise<SignedTransaction> {
    if (request.token) {
      return this.signCall(
        'signTransaction',
        account,
        this.tokenTransfer(request)
      );
    }
    return this.run(
      'signTransaction',
      () => this.sign(account, this.transfer(request), request),
      { address: account.address }
    );
  }

  public async broadcastTransaction(signed: SignedTransaction): Promise<void> {
    // A node that did not answer may have taken the transaction: only a node accepting or knowing it tells then
    let unanswered: Error | undefined;
    for (let attempt = 0; attempt <= this.network.maxRetries; attempt++) {
      if (attempt > 0) {
        await sleep(RETRY_DELAY * 2 ** (attempt - 1));
      }
      for (const node of this._nodes) {
        try {
          await node.request(
            { method: 'eth_sendRawTransaction', params: [hex(signed.raw)] },
            { retryCount: 0 }
          );
          return;
        } catch (e) {
          if (KNOWN_TRANSACTION.test(rpcAnswer(e)?.details ?? '')) {
            return;
          }
          const error = this.toError(e, 'broadcastTransaction');
          if (!isUnavailable(error)) {
            throw unanswered ?? error;
          }
          unanswered ??= error;
        }
      }
    }
    throw unanswered;
  }

  public signMessage(
    account: WalletAccount,
    message: string | Uint8Array
  ): Promise<string> {
    return this.run('signMessage', () =>
      (account.signer as LocalAccount).signMessage({
        message: signable(message)
      })
    );
  }

  public async verifyMessage(
    signed: SignedMessage,
    options: { contracts?: boolean } = {}
  ): Promise<SignerKind | null> {
    if (!isAddress(signed.address) || !isHex(signed.signature)) {
      return null;
    }
    const address = getAddress(signed.address);
    const signature = signed.signature;
    const message = signable(signed.message);
    const signer = await recoverMessageAddress({ message, signature }).catch(
      () => undefined
    );
    if (signer && isAddressEqual(signer, address)) {
      return 'key';
    }
    if (options.contracts === false) {
      return null;
    }
    // A smart contract wallet answers for its address (ERC-1271), deployed or not yet (ERC-6492)
    return (await this.run('verifyMessage', () =>
      this._client.verifyMessage({ address, message, signature })
    ))
      ? 'contract'
      : null;
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      const chainId = await this._client.getChainId();
      return chainId === this._chain.id
        ? { success: true }
        : {
            success: false,
            message: `The node answers the chain ${chainId}, not ${this._chain.id}`
          };
    } catch (e) {
      return { success: false, message: this.toError(e, 'getChainId').message };
    }
  }

  public override builtinAbi(name: string): unknown {
    return BUILTIN_ABIS[name.toLowerCase()];
  }

  public override readContract(call: ContractCall): Promise<unknown> {
    return this.run(
      'readContract',
      () =>
        this._client.readContract({
          ...this.contractCall(call),
          account: call.from ? this.address(call.from) : undefined,
          ...blockParam(call.block)
        }),
      { contract: call.address, function: call.function }
    );
  }

  public override simulateContract(call: ContractCall): Promise<unknown> {
    return this.run(
      'simulateContract',
      async () =>
        (
          await this._client.simulateContract({
            ...this.contractCall(call),
            account: call.from ? this.address(call.from) : undefined,
            value: call.value
          })
        ).result,
      { contract: call.address, function: call.function }
    );
  }

  public override signContractWrite(
    account: WalletAccount,
    call: ContractCall
  ): Promise<SignedTransaction> {
    return this.signCall('signContractWrite', account, call);
  }

  public override estimateContractFee(
    from: string,
    call: ContractCall
  ): Promise<FeeEstimate> {
    return this.estimateCall('estimateContractFee', from, call);
  }

  public override getEvents(
    query: ContractEventQuery
  ): Promise<ContractEvent[]> {
    return this.run(
      'getEvents',
      async () => {
        // viem reads every event for a name or a filter it cannot apply
        const invalid = (reason: string, message: string) =>
          new BlockchainError(ErrorCode.BlockchainRequestInvalid, message, {
            network: this.network.name,
            operation: 'getEvents',
            reason
          });
        const event = query.event
          ? findEvent(query.abi, query.event)
          : undefined;
        if (query.event && !event) {
          throw invalid(
            'event',
            `The ABI of the contract ${query.address} has no event '${query.event}'`
          );
        }
        const indexed = (event?.inputs ?? [])
          .filter((input) => input.indexed)
          .map((input) => input.name);
        const unknown = Object.keys(query.filter ?? {}).find(
          (key) => !indexed.includes(key)
        );
        if (unknown !== undefined) {
          throw invalid(
            'filter',
            event
              ? `The event '${event.name}' of the contract ${query.address} has no indexed argument '${unknown}'`
              : `The filter of the events of the contract ${query.address} needs the name of an event`
          );
        }
        const logs = await this._client.getContractEvents({
          address: this.address(query.address),
          abi: query.abi as Abi,
          eventName: query.event,
          args: query.filter,
          fromBlock: query.fromBlock ?? 'latest',
          toBlock: query.toBlock ?? 'latest',
          strict: true
        });
        return (logs as unknown as DecodedLog[]).map((log) => ({
          address: getAddress(log.address),
          event: log.eventName,
          args: namedArgs(log.args),
          blockNumber: log.blockNumber,
          blockHash: log.blockHash,
          transactionHash: log.transactionHash,
          logIndex: log.logIndex
        }));
      },
      { contract: query.address, function: query.event }
    );
  }

  public override getToken(address: string): Promise<TokenInfo> {
    const token = this.address(address);
    const read = <T>(functionName: string, abi: Abi = erc20Abi) =>
      this._client.readContract({
        address: token,
        abi,
        functionName
      }) as Promise<T>;
    const failedWith = (error: unknown, ...codes: ErrorCode[]) =>
      codes.some((code) => hasCode(this.toError(error, 'getToken'), code));
    // The name and the symbol are optional in ERC-20, and of 32 bytes in a few old tokens. Only a token answering
    // none is told with none: the failure of a node is not, the token being stored once read
    const text = (functionName: 'name' | 'symbol') =>
      read<string>(functionName)
        .catch((e) => {
          if (!failedWith(e, ErrorCode.BlockchainRequestInvalid)) {
            throw e;
          }
          return read<Hex>(functionName, erc20Abi_bytes32).then((bytes) =>
            hexToString(bytes, { size: 32 })
          );
        })
        .catch((e) => {
          if (
            !failedWith(
              e,
              ErrorCode.BlockchainRequestInvalid,
              ErrorCode.BlockchainContractReverted
            )
          ) {
            throw e;
          }
          return '';
        });
    return this.run(
      'getToken',
      async () => {
        const [decimals, name, symbol] = await Promise.all([
          read<number>('decimals'),
          text('name'),
          text('symbol')
        ]);
        return { address: token, name, symbol, decimals };
      },
      { contract: token }
    );
  }

  public override signTypedData(
    account: WalletAccount,
    typedData: TypedData
  ): Promise<string> {
    return this.run('signTypedData', () =>
      (account.signer as LocalAccount).signTypedData(
        typedData as unknown as TypedDataDefinition
      )
    );
  }

  public override async verifyTypedData(
    signed: Omit<SignedMessage, 'message'> & { typedData: TypedData },
    options: { contracts?: boolean } = {}
  ): Promise<SignerKind | null> {
    if (!isAddress(signed.address) || !isHex(signed.signature)) {
      return null;
    }
    const address = getAddress(signed.address);
    const signature = signed.signature;
    const typedData = signed.typedData as unknown as TypedDataDefinition;
    const signer = await recoverTypedDataAddress({
      ...typedData,
      signature
    }).catch(() => undefined);
    if (signer && isAddressEqual(signer, address)) {
      return 'key';
    }
    if (options.contracts === false) {
      return null;
    }
    return (await this.run('verifyTypedData', () =>
      this._client.verifyTypedData({ ...typedData, address, signature })
    ))
      ? 'contract'
      : null;
  }

  public override resolveName(name: string): Promise<string | null> {
    return this.run('resolveName', async () => {
      this.require('names');
      return this._client.getEnsAddress({ name: normalize(name) });
    });
  }

  public override lookupAddress(address: string): Promise<string | null> {
    return this.run('lookupAddress', async () => {
      this.require('names');
      return this._client.getEnsName({ address: this.address(address) });
    });
  }

  public override createSignInMessage(fields: SignInMessage): string {
    return super.createSignInMessage({
      ...fields,
      address: this.address(fields.address)
    });
  }

  public override parseSignInMessage(message: string): SignInMessage {
    const fields = super.parseSignInMessage(message);
    // EIP-4361 takes the address with its checksum only
    if (
      !isAddress(fields.address) ||
      getAddress(fields.address) !== fields.address
    ) {
      throw new BlockchainError(
        ErrorCode.BlockchainSignatureInvalid,
        'The address of the message is not an address with its EIP-55 checksum',
        { reason: 'message' }
      );
    }
    return fields;
  }

  /** The address with its checksum. @internal */
  private address(value: string): Address {
    if (!isAddress(value)) {
      throw new BlockchainError(
        ErrorCode.BlockchainAddressInvalid,
        `Invalid address '${value}' on the '${this.network.name}' network`,
        { address: value, network: this.network.name }
      );
    }
    return getAddress(value);
  }

  /** The client signing with an account. @internal */
  private wallet(account: WalletAccount) {
    return createWalletClient({
      account: account.signer as Account,
      chain: this._chain,
      transport: this._transport
    });
  }

  /** The account of a signer keeping its key elsewhere, signing the digests the driver builds. @internal */
  private signerAccount(signer: WalletSigner): Account {
    const address = this.address(signer.address);
    const sign = async (digest: Hex): Promise<Hex> => {
      let signature: Hex;
      try {
        signature = hex(await signer.sign(digest));
      } catch (e) {
        throw new SignerError(e);
      }
      if (size(signature) !== 64) {
        return signature;
      }
      // Only `r` and `s`: the recovery bit is the one recovering the address of the signer
      const r: Hex = `0x${signature.slice(2, 66)}`;
      const s: Hex = `0x${signature.slice(66)}`;
      for (const yParity of [0, 1]) {
        const candidate = serializeSignature({ r, s, yParity });
        if (
          isAddressEqual(
            await recoverAddress({ hash: digest, signature: candidate }),
            address
          )
        ) {
          return candidate;
        }
      }
      throw new SignerError(
        new BlockchainError(
          ErrorCode.BlockchainSignatureInvalid,
          `The signer of ${address} returned a signature of another key`,
          { reason: 'signer' }
        )
      );
    };
    return toAccount({
      address,
      signMessage: ({ message }) => sign(hashMessage(message)),
      signTransaction: async (transaction, options) => {
        const serializer = options?.serializer ?? serializeTransaction;
        const signature = await sign(
          keccak256(await serializer(transaction as never))
        );
        return serializer(
          transaction as never,
          parseSignature(signature) as never
        ) as never;
      },
      signTypedData: (typedData) =>
        sign(hashTypedData(typedData as TypedDataDefinition))
    });
  }

  /** The transaction of a transfer: of the native currency, of a token, or with raw data. @internal */
  private transfer(request: TransactionRequest): {
    to: Address;
    value?: bigint;
    data?: Hex;
  } {
    if (request.token) {
      return {
        to: this.address(request.token),
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [this.address(request.to), request.value ?? 0n]
        })
      };
    }
    return {
      to: this.address(request.to),
      value: request.value,
      data: request.data ? hex(request.data) : undefined
    };
  }

  /** The parameters of a call of a contract function. @internal */
  private contractCall(call: ContractCall) {
    return {
      address: this.address(call.address),
      abi: call.abi as Abi,
      functionName: call.function,
      args: call.args
    };
  }

  /** The fee of an amount of gas at the current price. @internal */
  private async fee(estimate: Promise<bigint>): Promise<FeeEstimate> {
    const [gas, gasPrice] = await Promise.all([
      estimate,
      this._client
        .estimateFeesPerGas()
        .then((fees) => fees.maxFeePerGas)
        .catch((e) => {
          // A chain without a base fee has the one gas price of its node
          if (e instanceof Eip1559FeesNotSupportedError) {
            return this._client.getGasPrice();
          }
          throw e;
        })
    ]);
    return { gas, gasPrice, fee: gas * gasPrice };
  }

  /** A text of an error without the RPC URLs, which hold the API keys of their providers. @internal */
  private redact(text: string): string {
    return this.network.rpcUrls.reduce(
      (result, url) => result.split(url).join('<rpc url>'),
      text
    );
  }

  /** Runs a call of viem, its error told as a `BlockchainError`. @internal */
  private async run<T>(
    operation: string,
    call: () => Promise<T>,
    context: ErrorContext = {}
  ): Promise<T> {
    try {
      return await call();
    } catch (e) {
      throw this.toError(e, operation, context);
    }
  }

  /**
   * Turns an error of viem into a `BlockchainError`. Its message is the short one of viem and the answer of the node,
   * never the whole one, which holds the RPC URL and its API key.
   *
   * @internal
   */
  private toError(
    error: unknown,
    operation: string,
    context: ErrorContext = {}
  ): Error {
    const signer =
      error instanceof BaseError
        ? error.walk((cause) => cause instanceof SignerError)
        : error;
    if (signer instanceof SignerError) {
      return signer.error as Error;
    }
    if (!(error instanceof BaseError)) {
      return error as Error;
    }
    const network = this.network.name;
    const details = { network, operation };
    const text = this.redact(
      [error.shortMessage, error.details].filter(Boolean).join(' ').trim()
    );
    const find = <E extends BaseError>(type: new (...args: never[]) => E) =>
      error.walk((cause) => cause instanceof type) as E | null;
    const rpc = find(RpcRequestError);

    const reverted = find(ContractFunctionRevertedError);
    const execution = find(ExecutionRevertedError);
    if (reverted || execution) {
      const reason =
        reverted?.reason ??
        reverted?.data?.errorName ??
        (execution?.details ? this.redact(execution.details) : undefined);
      return new BlockchainError(
        ErrorCode.BlockchainContractReverted,
        `The call${context.function ? ` of '${context.function}'` : ''} reverted${reason ? `: ${reason}` : ''}`,
        {
          ...details,
          contract: context.contract,
          function: context.function,
          reason,
          args: reverted?.data?.args
            ? (toJsonValue([...reverted.data.args]) as unknown[])
            : undefined
        }
      );
    }
    if (find(InsufficientFundsError)) {
      return new BlockchainError(
        ErrorCode.BlockchainInsufficientFunds,
        `The address ${context.address ?? ''} cannot pay the transaction on the '${network}' network`.replace(
          '  ',
          ' '
        ),
        { ...details, address: context.address }
      );
    }
    if (find(ChainDoesNotSupportContract)) {
      return this.unsupported('names');
    }
    // A request viem could not build: an error the node answered is never one, whatever its name
    if (
      !rpc &&
      (error.name.startsWith('Abi') || error.name.startsWith('Invalid'))
    ) {
      return new BlockchainError(ErrorCode.BlockchainRequestInvalid, text, {
        ...details,
        reason: error.name
      });
    }
    const http = find(HttpRequestError);
    if (find(TimeoutError) || (http && !isClientError(http.status))) {
      return new BlockchainError(
        ErrorCode.BlockchainNetworkUnavailable,
        `The '${network}' network is unavailable: ${text}`,
        { ...details, status: http?.status }
      );
    }
    return new BlockchainError(
      ErrorCode.BlockchainRequestFailed,
      `The request to the '${network}' network failed: ${text}`,
      {
        ...details,
        status: http?.status,
        providerCode: rpc ? String(rpc.code) : undefined
      }
    );
  }
}

/** The failure of a signer keeping its key elsewhere, carried through viem, which reads the properties of an error. */
class SignerError extends Error {
  constructor(public readonly error: unknown) {
    super('The signer of the wallet failed');
  }
}

type DecodedLog = {
  address: Address;
  eventName: string;
  args: unknown;
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: number;
};

/** The chain of a network: one viem knows by its name or its ID, or a custom one of its ID and RPC URLs. */
function resolveChain(network: BlockchainNetwork): Chain {
  const known = chains as unknown as Record<string, Chain | undefined>;
  const named = known[CHAIN_ALIASES[network.chain] ?? network.chain];
  const chain =
    named ??
    (network.chainId !== undefined
      ? Object.values(known).find((entry) => entry?.id === network.chainId)
      : undefined);
  if (named && network.chainId !== undefined && named.id !== network.chainId) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The chain '${network.chain}' of the blockchain network '${network.name}' has the ID ${named.id}, not ${network.chainId}`
    );
  }
  const rpcUrls = network.rpcUrls.length
    ? network.rpcUrls
    : (chain?.rpcUrls.default.http ?? []);
  if (!chain && network.chainId === undefined) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Unknown chain '${network.chain}' of the blockchain network '${network.name}': name a chain of viem (mainnet, sepolia, polygon, arbitrum, optimism, base, bsc, ...) in blockchain.networks.${network.name}.chain, or set its chainId and rpcUrls`
    );
  }
  if (!rpcUrls.length) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The blockchain network '${network.name}' has no RPC URL: set blockchain.networks.${network.name}.rpcUrls`
    );
  }
  const currency = {
    name: network.currency ?? chain?.nativeCurrency.name ?? 'Ether',
    symbol: network.currency ?? chain?.nativeCurrency.symbol ?? 'ETH',
    decimals: network.decimals ?? chain?.nativeCurrency.decimals ?? 18
  };
  return defineChain({
    ...(chain ?? { id: network.chainId!, name: network.name }),
    nativeCurrency: currency,
    rpcUrls: { default: { http: rpcUrls } }
  });
}

/** Tells whether an ABI has an event of a name. */
function hasEvent(abi: unknown, name: string): boolean {
  return (
    Array.isArray(abi) &&
    abi.some((item) => item?.type === 'event' && item.name === name)
  );
}

/** The block parameter of a read. */
function blockParam(
  block: BlockRef | undefined
): { blockNumber: bigint } | { blockTag: Exclude<BlockRef, bigint> } | object {
  if (block === undefined) {
    return {};
  }
  return typeof block === 'bigint'
    ? { blockNumber: block }
    : { blockTag: block };
}

/** The fees a request sets itself. */
function feeParams(fees: {
  gas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
}): object {
  return {
    ...(fees.gas !== undefined ? { gas: fees.gas } : {}),
    ...(fees.maxFeePerGas !== undefined
      ? { maxFeePerGas: fees.maxFeePerGas }
      : {}),
    ...(fees.maxPriorityFeePerGas !== undefined
      ? { maxPriorityFeePerGas: fees.maxPriorityFeePerGas }
      : {})
  };
}

/** A message as viem signs it: a text, or raw bytes. */
function signable(message: string | Uint8Array): string | { raw: Uint8Array } {
  return typeof message === 'string' ? message : { raw: message };
}

/** The arguments of an event by name, the ones of an event without names by their position. */
function namedArgs(args: unknown): Record<string, unknown> {
  if (Array.isArray(args)) {
    return Object.fromEntries(args.map((value, index) => [index, value]));
  }
  return { ...(args as Record<string, unknown>) };
}

/** A `0x` hex string, the prefix added to one without it. */
function hex(value: string): Hex {
  return (value.startsWith('0x') ? value : `0x${value}`) as Hex;
}

/** Tells whether an HTTP status is an error of the request, not of the node: any 4xx but a rate limit. */
function isClientError(status: number | undefined): boolean {
  return (
    status !== undefined && status >= 400 && status < 500 && status !== 429
  );
}
