import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

/** A network of the `blockchain.networks` config: a chain reached through the nodes of its RPC URLs by a driver. */
export const blockchainNetworkSchema = Type.Object({
  /** The driver talking to the nodes, i.e. `ethereum` for every EVM chain. Default: `ethereum`. */
  driver: Type.Optional(Type.String()),
  /** The chain as its driver names it, i.e. `mainnet`, `sepolia`, `polygon`, `arbitrum`, `optimism`, `base` or
   * `bsc`, setting its chain ID, currency and public RPC URL. Default: the name of the network. */
  chain: Type.Optional(Type.String()),
  /** The ID of the chain, checked against the one its nodes answer, i.e. `31337` of a local node. Default: the one
   * of the chain. */
  chainId: Type.Optional(Type.Integer()),
  /** The URLs of the RPC nodes, the next one tried when a request fails on the network, i.e.
   * `['https://eth-mainnet.g.alchemy.com/v2/<key>']`. Default: the public nodes of the chain, which are rate
   * limited. */
  rpcUrls: Type.Optional(Type.Array(Type.String(), { secret: true })),
  /** The symbol of the native currency, i.e. `ETH`. Default: the one of the chain. */
  currency: Type.Optional(Type.String()),
  /** The decimals of the native currency. Default: the ones of the chain, otherwise `18`. */
  decimals: Type.Optional(Type.Integer({ minimum: 0 })),
  /** The blocks mined on top of the block of a transaction or an event before it counts as final. Default:
   * `blockchain.confirmations`. */
  confirmations: Type.Optional(Type.Integer({ minimum: 0 })),
  /** How often a new block is looked for while waiting, milliseconds or a duration string. Default:
   * `blockchain.pollingInterval`. */
  pollingInterval: Type.Optional(Duration({ minimum: 1 })),
  /** The timeout of a request to a node, milliseconds or a duration string. Default: `blockchain.timeout`. */
  timeout: Type.Optional(Duration()),
  /** The retries of a failed request. Default: `blockchain.maxRetries`. */
  maxRetries: Type.Optional(Type.Integer({ minimum: 0 })),
  /** The URL of the block explorer, the links of the transactions built from it, i.e. `https://etherscan.io`.
   * Default: the one of the chain. */
  explorerUrl: Type.Optional(Type.String())
});

/** A wallet of the `blockchain.wallets` config: a key the application signs and sends transactions with. */
export const blockchainWalletSchema = Type.Object({
  /** The private key, i.e. `0x...` of 32 bytes. Set it in the environment, never in a committed file. */
  privateKey: Type.Optional(Type.String({ secret: true })),
  /** The recovery phrase the key is derived from, instead of a private key. */
  mnemonic: Type.Optional(Type.String({ secret: true })),
  /** The index of the address derived from the recovery phrase. Default: `0`. */
  accountIndex: Type.Optional(Type.Integer({ minimum: 0 })),
  /** The name of a signer registered with `registerWalletSigner`, keeping the key outside of the application, i.e. in
   * a key management service, instead of a private key. */
  signer: Type.Optional(Type.String()),
  /** The most of the native currency a transaction of the wallet may send, in its whole units, i.e. `0.5`. It does
   * not limit the tokens a transaction moves. Default: no limit. */
  maxAmount: Type.Optional(Type.String())
});

/** A contract of the `blockchain.contracts` config: an ABI and its address on the networks it is deployed to. */
export const blockchainContractSchema = Type.Object({
  /** The ABI: one built into the driver (`erc20`, `erc721`, `erc1155`, `erc4626`), or the path of a JSON file holding the ABI
   * array or a build artifact with an `abi` property, relative to the working directory. */
  abi: Type.String(),
  /** The address on every network naming none in `addresses`. */
  address: Type.Optional(Type.String()),
  /** The address by network, as `<network>:<address>` strings, i.e. `['mainnet:0xA0b8...', 'polygon:0x3c49...']`. */
  addresses: Type.Optional(Type.Array(Type.String()))
});

export const blockchainConfig = defineConfig('blockchain', {
  /** The networks by name, i.e. `{ "mainnet": { "rpcUrls": ["https://..."] } }`, each property also a variable
   * (`BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS`). The `mock` network is built in, outside of production. Default:
   * `{}`. */
  NETWORKS: Type.Record(Type.String(), blockchainNetworkSchema, {
    default: {}
  }),
  /** The network of a call naming none. Default: the only configured network, otherwise `mock`. */
  DEFAULT_NETWORK: Type.Optional(Type.String()),
  /** The wallets by name, i.e. `{ "treasury": { "privateKey": "0x..." } }`, each property also a variable
   * (`BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY`). Default: `{}`. */
  WALLETS: Type.Record(Type.String(), blockchainWalletSchema, { default: {} }),
  /** The wallet of a call naming none. Default: the only configured wallet. */
  DEFAULT_WALLET: Type.Optional(Type.String()),
  /** The contracts by name, i.e. `{ "usdc": { "abi": "erc20", "address": "0xA0b8..." } }`, each property also a
   * variable (`BLOCKCHAIN_CONTRACTS_USDC_ADDRESS`). Default: `{}`. */
  CONTRACTS: Type.Record(Type.String(), blockchainContractSchema, {
    default: {}
  }),
  /** The blocks mined on top of the block of a transaction or an event before it counts as final, against the
   * reorganizations of a chain. Default: `3`. */
  CONFIRMATIONS: Type.Integer({ default: 3, minimum: 0 }),
  /** How often a new block is looked for while waiting for a transaction, milliseconds or a duration string.
   * Default: `'4s'`. */
  POLLING_INTERVAL: Duration({ default: '4s', minimum: 1 }),
  /** How long `waitForTransaction` waits for the confirmations of a transaction, milliseconds or a duration string.
   * Default: `'5m'`. */
  WAIT_TIMEOUT: Duration({ default: '5m', minimum: 1 }),
  /** The timeout of a request to a node, milliseconds or a duration string. Default: `30000`. */
  TIMEOUT: Duration({ default: 30000 }),
  /** The retries of a request failing on the network or with a server error. Default: `2`. */
  MAX_RETRIES: Type.Integer({ default: 2, minimum: 0 }),
  /** The jobs of the `blockchain` queue a worker runs at once. Default: `4`. */
  QUEUE_CONCURRENCY: Type.Integer({ default: 4, minimum: 1 }),
  /** The networks the health check of the blockchain service checks. Default: `[]`. */
  HEALTH_CHECK_NETWORKS: Type.Array(Type.String(), { default: [] })
});

export const blockchainTransactionsConfig = defineConfig(
  'blockchain.transactions',
  {
    /** Store the transactions the application sends as `BlockchainTransaction` records and follow them until they are
     * final, with the `@appweaver/data` module. Off, the model gets no table. Default: `true`. */
    ENABLED: Type.Boolean({ default: true }),
    /** How often the stored transactions that are not final are read from their network again, milliseconds or a
     * duration string. Default: `'15s'`. */
    MONITOR_INTERVAL: Duration({ default: '15s', minimum: 1000 }),
    /** How long after it was sent a transaction no node knows, whose nonce another one took, is marked as dropped,
     * milliseconds or a duration string. Default: `'1h'`. */
    DROP_AFTER: Duration({ default: '1h', minimum: 1000 }),
    /** The attempts of delivering the event of a transaction to its handlers, before it is given up. Default: `5`. */
    EVENT_MAX_ATTEMPTS: Type.Integer({ default: 5, minimum: 1 }),
    /** How long the final transactions are kept, milliseconds or a duration string, `0` to keep them. Default: `0`. */
    RETENTION: Duration({ default: 0 })
  }
);

export const blockchainEventsConfig = defineConfig('blockchain.events', {
  /** Listen to the contract events of `onContractEvent`, stored as `BlockchainEvent` records with the cursor of
   * every listener, with the `@appweaver/data` module. Off, the models get no tables. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** How often the new blocks are read for the events of the listeners, milliseconds or a duration string. Default:
   * `'15s'`. */
  POLLING_INTERVAL: Duration({ default: '15s', minimum: 1000 }),
  /** The most blocks a request reads the events of, as the nodes limit the range of a query. Default: `1000`. */
  BLOCK_RANGE: Type.Integer({ default: 1000, minimum: 1 }),
  /** The attempts of processing an event, before it is marked as failed. Default: `5`. */
  MAX_ATTEMPTS: Type.Integer({ default: 5, minimum: 1 }),
  /** How long the processed events are kept, milliseconds or a duration string, `0` to keep them. The failed ones
   * are kept. Default: `'30d'`. */
  RETENTION: Duration({ default: '30d' })
});

export const blockchainAuthConfig = defineConfig('blockchain.auth', {
  /** Enable the sign-in with a wallet (Sign-In with Ethereum, EIP-4361): the routes issuing a nonce, signing a user
   * in with a signed message, and linking the wallets of a user, with the `@appweaver/web` module. Default:
   * `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** The networks a wallet may sign in on, the chain ID of a message naming one of them. Default: the default
   * network. */
  NETWORKS: Type.Array(Type.String(), { default: [] }),
  /** The origins of the websites the users sign in on, i.e. `['https://app.example.com']`: a message must be signed
   * for the host of one of them, with a URI of that origin, and a request of a browser must come from one. Default:
   * the origin of the `app.hostname` config. */
  ORIGINS: Type.Array(Type.String(), { default: [] }),
  /** The statement of a sign-in message, shown to the user by the wallet: the challenge route writes it, and a
   * message with another one is refused. Default: `'Sign in with your wallet.'`. */
  STATEMENT: Type.String({ default: 'Sign in with your wallet.' }),
  /** How long a nonce may be signed and used for, milliseconds or a duration string. Default: `'5m'`. */
  NONCE_TTL: Duration({ default: '5m', minimum: 1000 }),
  /** Register a user for a wallet linked to none. Off, only the wallets linked to a user sign in. Default:
   * `false`. */
  REGISTRATION_ENABLED: Type.Boolean({ default: false }),
  /** The domain of the placeholder email address of a user registered by a wallet, `<address>@<domain>`. It must
   * receive no mail, since the emails of the account, i.e. a password reset, would go there. Default:
   * `'wallet.invalid'`. */
  EMAIL_DOMAIN: Type.String({ default: 'wallet.invalid' }),
  /** Accept the signatures of the smart contract wallets (ERC-1271, ERC-6492), verified by a call to the network of
   * the message. Default: `true`. */
  CONTRACT_WALLETS: Type.Boolean({ default: true })
});
