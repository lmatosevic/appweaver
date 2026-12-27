/** What a driver can do besides the transfers and the signatures every driver has. */
export type BlockchainCapability =
  | 'contracts'
  | 'events'
  | 'tokens'
  | 'typed-data'
  | 'names'
  | 'sign-in';

/** A block by its position on the chain. */
export type BlockTag = 'latest' | 'safe' | 'finalized' | 'earliest' | 'pending';

/** A block by its number or its position. */
export type BlockRef = bigint | BlockTag;

/** A network of the `blockchain.networks` config, completed with the defaults of the `blockchain` config. */
export type BlockchainNetwork = {
  /** The name of the network, stored with every record */
  name: string;
  driver: string;
  /** The chain as the driver names it, i.e. `sepolia` */
  chain: string;
  rpcUrls: string[];
  /** The blocks on top of a block before it counts as final */
  confirmations: number;
  pollingInterval: number;
  timeout: number;
  maxRetries: number;
  chainId?: number;
  /** The symbol of the native currency */
  currency?: string;
  /** The decimals of the native currency */
  decimals?: number;
  explorerUrl?: string;
};

/** A wallet of the `blockchain.wallets` config. */
export type WalletConfig = {
  name: string;
  accountIndex: number;
  privateKey?: string;
  mnemonic?: string;
  /** The name of a signer registered with `registerWalletSigner` */
  signer?: string;
  /** The most of the native currency a transaction may send, in its whole units */
  maxAmount?: string;
};

/**
 * A signer keeping its key outside of the application, i.e. in a key management service: it signs the digest of
 * every message and transaction, which the driver builds and broadcasts.
 */
export type WalletSigner = {
  /** The address of the key */
  address: string;
  /**
   * Signs a digest of 32 bytes with the key.
   *
   * @param {string} digest - The digest, as a `0x` hex string.
   * @return {Promise<string>} The signature as a `0x` hex string: `r`, `s` and the recovery byte, or only `r` and `s`,
   * which the driver completes.
   */
  sign(digest: string): Promise<string>;
};

/** Creates the signer of a wallet naming it in its `signer`. */
export type WalletSignerFactory = (
  wallet: WalletConfig
) => WalletSigner | Promise<WalletSigner>;

/** What the key of an account comes from. */
export type WalletSource =
  | { privateKey: string }
  | { mnemonic: string; accountIndex?: number }
  | { signer: WalletSigner };

/** An account of a driver: an address and the key signing for it, in the form of the driver. */
export type WalletAccount = {
  address: string;
  /** The signer of the driver, i.e. a viem account */
  signer: unknown;
};

/** A new key, to store as the `privateKey` or the `mnemonic` of a wallet. */
export type GeneratedWallet = {
  address: string;
  privateKey: string;
  mnemonic: string;
};

/** A block of a chain. */
export type ChainBlock = {
  number: bigint;
  hash: string;
  parentHash: string;
  timestamp: Date;
};

/**
 * The state of a transaction on its chain: `pending` until it is in a block, then `success` or `failed`. A block may
 * still be replaced, so the state is final only with the confirmations of its network, which `isFinal` tells.
 */
export type ChainTransactionStatus = 'pending' | 'success' | 'failed';

/** A transaction as its chain knows it. */
export type ChainTransaction = {
  hash: string;
  from: string;
  /** The receiver, `null` for a transaction creating a contract */
  to: string | null;
  /** The native currency sent, in its base units */
  value: bigint;
  nonce: number;
  status: ChainTransactionStatus;
  /** The blocks mined since the block of the transaction, its own included, `0` while it is pending */
  confirmations: number;
  blockNumber?: bigint;
  blockHash?: string;
  /** The fee paid, in the base units of the native currency */
  fee?: bigint;
  /** The address of the contract the transaction created */
  contractAddress?: string;
};

/** The fees of a transaction. */
export type TransactionFees = {
  /** The gas limit */
  gas?: bigint;
  /** The most paid per gas, in the base units of the native currency */
  maxFeePerGas?: bigint;
  /** The tip per gas of the block producer */
  maxPriorityFeePerGas?: bigint;
};

/** A transfer of the native currency or of a token, or a transaction with raw data. */
export type TransactionRequest = TransactionFees & {
  to: string;
  /** The amount in base units, of the native currency or of the token */
  value?: bigint;
  /** The address of the token contract of a token transfer */
  token?: string;
  /** The raw data of the transaction, as a `0x` hex string */
  data?: string;
  nonce?: number;
};

/** A transaction signed by an account, not sent yet. */
export type SignedTransaction = {
  /** The hash the transaction has on its chain, known before it is sent */
  hash: string;
  /** The signed transaction in the form its driver broadcasts */
  raw: string;
};

/** What a transaction is estimated to cost. */
export type FeeEstimate = {
  gas: bigint;
  /** The price of a unit of gas, in the base units of the native currency */
  gasPrice: bigint;
  /** The most the transaction costs, `gas * gasPrice` */
  fee: bigint;
};

/** A deployed contract: its address and its ABI in the form of the driver. */
export type ContractRef = {
  address: string;
  abi: unknown;
};

/** A call of a function of a contract. */
export type ContractCall = ContractRef &
  TransactionFees & {
    function: string;
    args?: readonly unknown[];
    /** The block a read is answered at. Default: the latest one */
    block?: BlockRef;
    /** The native currency sent with a write, in its base units */
    value?: bigint;
    /** The address a read or a simulation is called from */
    from?: string;
    nonce?: number;
  };

/** A query of the events a contract emitted. */
export type ContractEventQuery = ContractRef & {
  /** The name of the event, every event of the ABI when missing */
  event?: string;
  /** The values of the indexed arguments of the event, i.e. `{ to: '0x...' }` */
  filter?: Record<string, unknown>;
  /** Default: the latest block */
  fromBlock?: BlockRef;
  /** Default: the latest block */
  toBlock?: BlockRef;
};

/** An event a contract emitted, decoded with its ABI. */
export type ContractEvent = {
  /** The address of the contract */
  address: string;
  /** The name of the event, i.e. `Transfer` */
  event: string;
  /** The arguments by name, the integers as `bigint` */
  args: Record<string, unknown>;
  blockNumber: bigint;
  blockHash: string;
  transactionHash: string;
  /** The position of the event in its block */
  logIndex: number;
};

/** A token of a contract, i.e. an ERC-20 one. */
export type TokenInfo = {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
};

/** A structured message signed by its typed fields (EIP-712). */
export type TypedData = {
  domain: Record<string, unknown>;
  types: Record<string, readonly { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
};

/** A signature to verify. */
export type SignedMessage = {
  /** The address the signature is claimed for */
  address: string;
  message: string | Uint8Array;
  /** The signature as a `0x` hex string */
  signature: string;
};

/** A wallet linked to a user by the wallet sign-in. */
export type LinkedWallet = {
  address: string;
  linkedAt: Date;
  lastLoginAt: Date;
  /** The chain of a smart contract wallet, which signs in on that chain only */
  chainId?: number;
};

/** What signed a verified message: the key of an address, or a smart contract wallet answering for it. */
export type SignerKind = 'key' | 'contract';

/** The fields of a sign-in message (EIP-4361, CAIP-122). */
export type SignInMessage = {
  /** The address signing in */
  address: string;
  /** The ID of the chain the message is signed for */
  chainId: number;
  /** The host of the website asking for the signature */
  domain: string;
  /** The nonce the server issued, used once */
  nonce: string;
  /** The URI of the resource the user signs in to */
  uri: string;
  version: string;
  statement?: string;
  issuedAt?: Date;
  expirationTime?: Date;
  notBefore?: Date;
  requestId?: string;
  resources?: string[];
  /** The scheme of the origin, i.e. `https` */
  scheme?: string;
};

/** A transaction the application sent. */
export type SentTransaction = {
  hash: string;
  network: string;
  from: string;
  nonce: number;
  /** The ID of its `BlockchainTransaction` record, with the transactions stored */
  id?: string;
};

/** The network of a call, the default one when missing. */
export type NetworkOptions = {
  network?: string;
};

/** The network and the wallet of a call, the default ones when missing. */
export type WalletOptions = NetworkOptions & {
  wallet?: string;
};

/** The options of a transaction the application sends. */
export type SendOptions = WalletOptions &
  TransactionFees & {
    /** Values stored with the record of the transaction, i.e. the ID of an order */
    metadata?: Record<string, unknown>;
    /** A name stored with the record, telling the transactions of a feature apart, i.e. `payout` */
    reference?: string;
    /** A nonce instead of the next one of the wallet, i.e. the one of a pending transaction to replace it */
    nonce?: number;
  };

/**
 * The state of a stored transaction: `pending` once signed and stored, `submitted` once a node accepted it, then
 * `confirmed` or `failed` with the confirmations of its network, or `dropped` when another transaction took its nonce.
 */
export type BlockchainTransactionStatus =
  | 'pending'
  | 'submitted'
  | 'confirmed'
  | 'failed'
  | 'dropped';

/** A `BlockchainTransaction` record: a transaction the application sent. */
export type BlockchainTransactionRecord = {
  id: string;
  network: string;
  wallet: string;
  fromAddress: string;
  toAddress: string;
  /** The amount in base units, as a decimal string */
  value: string;
  status: BlockchainTransactionStatus;
  /** The status the handlers of `onBlockchainTransaction` were told of */
  notifiedStatus: BlockchainTransactionStatus | null;
  notifyAttempts: number;
  /** Until when the worker running it holds the record, `null` when none does */
  leasedUntil: Date | null;
  nonce: number;
  /** The hash of the transaction, known since it was signed */
  hash: string;
  createdAt: Date;
  updatedAt: Date;
  /** The address of the token contract of a token transfer */
  token: string | null;
  /** The address of the contract of a contract call */
  contract: string | null;
  /** The function of a contract call */
  functionName: string | null;
  reference: string | null;
  metadata: Record<string, unknown> | null;
  blockNumber: bigint | null;
  /** The fee paid in base units, as a decimal string */
  fee: string | null;
  lastError: string | null;
  submittedAt: Date | null;
  finalizedAt: Date | null;
};

/** The state of a stored contract event. */
export type BlockchainEventStatus = 'received' | 'processed' | 'failed';

/** A `BlockchainEvent` record: a contract event read for a listener. */
export type BlockchainEventRecord = {
  id: string;
  network: string;
  /** The name of the listener the event was read for */
  listener: string;
  address: string;
  event: string;
  /** The arguments by name, the integers as decimal strings */
  args: Record<string, unknown>;
  blockNumber: bigint;
  blockHash: string;
  transactionHash: string;
  logIndex: number;
  status: BlockchainEventStatus;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
  lastError: string | null;
  /** Until when the worker running it holds the record, `null` when none does */
  leasedUntil: Date | null;
  processedAt: Date | null;
};

/** A `BlockchainCursor` record: the last block a listener read the events of. */
export type BlockchainCursorRecord = {
  id: string;
  network: string;
  listener: string;
  blockNumber: bigint;
  updatedAt: Date;
};

/** What became of a stored transaction, told to the handlers of `onBlockchainTransaction`. */
export type BlockchainTransactionEvent = {
  type: 'confirmed' | 'failed' | 'dropped';
  transaction: BlockchainTransactionRecord;
};
