# Blockchain

`@appweaver/blockchain` talks to blockchain networks: balances, transfers of the native currency and of tokens, calls
of smart contracts, the events contracts emit, signatures, names, and the sign-in with a wallet. The networks, the
wallets the application sends with and the contracts are config, so most of it needs no code but the call. The
`ethereum` driver of `@appweaver/ethereum` reaches Ethereum and every EVM chain (Polygon, Arbitrum, Optimism, Base,
BNB Chain, a local node) with [viem](https://viem.sh); the built-in `mock` network needs no node at all.

```sh
weaver module add blockchain # or: npm install @appweaver/blockchain @appweaver/ethereum
weaver generate              # with @appweaver/data: the models of the module join the Prisma schema
weaver migration new add_blockchain
```

`weaver module add blockchain` (`--add blockchain` of `npm create @appweaver`) installs both packages, adds the empty
`BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS` and `BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY` to `.env`, and sets the default
network and wallet of the test environment to `mock`, so the tests never reach a chain. The application runs on the
built-in `mock` network until the two variables are set. The wallet sign-in is enabled by hand
(`blockchain.auth.enabled`).

The module requires only `@appweaver/core`. Two more modules add to it when they are installed:

| With              | The module also                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `@appweaver/data` | Stores the sent transactions and follows them until they are final, and listens to the events of contracts |
| `@appweaver/web`  | Signs users in with their wallet (`blockchain.auth.enabled`, which needs `@appweaver/data` for the users)  |

With a `Queue` the stored transactions and events are delivered to their handlers by the `blockchain` queue (install
`@appweaver/bullmq` in production), without one in the maintenance job that stored them.

The rules the module keeps:

- **Amounts are `bigint` base units** (wei, the smallest unit of a token), never floats. `parseUnits` and
  `formatUnits` convert from and to the whole units, and the database stores them as decimal strings.
- **A sent transaction is not a confirmed one.** `transfer` and `write` return once the network took the transaction.
  It is final after the confirmations of its network: wait with `waitForTransaction`, or handle it with
  `onBlockchainTransaction`.
- **A record before the broadcast.** With the transactions stored, the record of a transaction is written before it
  is sent, so a crash never loses a sent transaction.
- **One nonce at a time.** The transactions of a wallet get their nonces one after another, in the process and, with
  a shared `Memory` provider (`@appweaver/redis`), across the instances.
- **Keys are config secrets.** A private key comes from the environment, never from a committed file, a request or
  the database. A key kept in a key management service signs through `registerWalletSigner`.

## Configuration

```json
{
  "blockchain": {
    "defaultNetwork": "mainnet",
    "networks": {
      "mainnet": { "rpcUrls": ["${ETH_RPC_URL}"] },
      "polygon": { "rpcUrls": ["${POLYGON_RPC_URL}"], "confirmations": 30 },
      "local": {
        "chainId": 31337,
        "rpcUrls": ["http://127.0.0.1:8545"],
        "confirmations": 0
      }
    },
    "wallets": {
      "treasury": { "privateKey": "${TREASURY_PRIVATE_KEY}", "maxValue": "0.5" }
    },
    "contracts": {
      "usdc": {
        "abi": "erc20",
        "addresses": [
          "mainnet:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          "polygon:0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"
        ]
      },
      "vault": { "abi": "./abi/Vault.json", "address": "0x..." }
    }
  }
}
```

Each property of a network, a wallet and a contract is also a variable: `BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS`,
`BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY`, `BLOCKCHAIN_CONTRACTS_USDC_ADDRESS`. Every key is in
[configuration](./configuration.md#blockchain-blockchain_).

**Networks** (`blockchain.networks.<name>`). The name is stored with every record, so it is never renamed once used.

| Property                                   | Description                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `driver`                                   | The driver, `ethereum` by default                                                                                                                                                                                                                                                        |
| `chain`                                    | The chain as viem names it (`mainnet`, `sepolia`, `polygon`, `arbitrum`, `optimism`, `base`, `bsc`, ...), the name of the network by default. `ethereum` is `mainnet`, `local` is `anvil`                                                                                                |
| `chainId`                                  | The ID of a chain viem does not know, with its `rpcUrls`; with a `chain`, it must be the ID of that chain                                                                                                                                                                                |
| `rpcUrls`                                  | The RPC nodes: a failed request is retried `maxRetries` times on a node, then the next one is tried. The public nodes of the chain by default, which are rate limited: set the URL of a provider (Alchemy, Infura, QuickNode) in production. A secret, since the URL carries the API key |
| `currency`, `decimals`                     | The native currency, the ones of the chain by default (`ETH`, `18`)                                                                                                                                                                                                                      |
| `confirmations`                            | The blocks on top of a block before it counts as final, `blockchain.confirmations` (`3`) by default                                                                                                                                                                                      |
| `pollingInterval`, `timeout`, `maxRetries` | Of this network, the ones of the `blockchain` section by default                                                                                                                                                                                                                         |
| `explorerUrl`                              | The block explorer of `explorerUrl()`, the one of the chain by default                                                                                                                                                                                                                   |

A call naming no network uses `blockchain.defaultNetwork`, otherwise the only configured network, otherwise `mock`
(outside of production). Several networks without a default fail at startup.

**Wallets** (`blockchain.wallets.<name>`): the keys the application signs and sends with. Exactly one of `privateKey`,
`mnemonic` (with `accountIndex`, the address derived at `m/44'/60'/0'/0/<index>`) and `signer` (a registered custom
signer). `maxValue` is the most of the native currency one transaction of the wallet may send, in whole units
(`"0.5"`); more fails with `BLOCKCHAIN_LIMIT_EXCEEDED` before anything is sent. A call naming no wallet uses
`blockchain.defaultWallet`, otherwise the only configured wallet.

**Contracts** (`blockchain.contracts.<name>`): `abi` is `erc20`, `erc721`, `erc1155` or `erc4626` (built into the
`ethereum` driver), or the path of a JSON file with the ABI array or a build artifact (Hardhat, Foundry) holding it in
`abi`, relative to the working directory. `address` is its address on every network, `addresses` the address per
network as `<network>:<address>` strings.

The config is checked when the application starts (`CONFIGURATION_INVALID` listing every invalid entry): the default
network and wallet, the key of every wallet, the ABI and the addresses of every contract, the listeners.

## BlockchainService

```ts
import { inject } from '@appweaver/core';
import {
  BlockchainService,
  formatUnits,
  parseUnits
} from '@appweaver/blockchain';

const blockchain = inject(BlockchainService);
```

Every method takes the network and, when it signs, the wallet of its call in its options (`{ network: 'polygon',
wallet: 'treasury' }`), the default ones when missing.

### Reading

```ts
const wei = await blockchain.getBalance(address); // bigint
const own = await blockchain.getBalance(); // of the default wallet
const usdc = await blockchain.getBalance(address, { token: 'usdc' }); // a contract name or a token address

const token = await blockchain.getToken('usdc'); // { address, name, symbol, decimals }, kept once read
formatUnits(usdc, token.decimals); // '25.5'

await blockchain.getBlockNumber(); // bigint
await blockchain.getBlock('finalized'); // { number, hash, parentHash, timestamp } | null
await blockchain.getTransaction(hash); // { status: 'pending' | 'confirmed' | 'failed', confirmations, fee, ... } | null

await blockchain.isAddress(value); // boolean
await blockchain.normalizeAddress(value); // the EIP-55 checksummed form, the one to store and compare
await blockchain.explorerUrl(hash); // 'https://etherscan.io/tx/0x...', undefined without an explorer
await blockchain.getAddress({ wallet: 'treasury' }); // the address of a wallet of the application
blockchain.networks(); // ['mainnet', 'polygon', ...]
await blockchain.network('polygon'); // its chainId, currency, decimals, confirmations
```

### Amounts

```ts
parseUnits('1.5', 18); // 1500000000000000000n
parseUnits('25', 6); // 25000000n, USDC has 6 decimals
formatUnits(1500000000000000000n, 18); // '1.5'
```

`parseUnits` throws `BLOCKCHAIN_AMOUNT_INVALID` for a value that is not a positive decimal or has more decimals than
the currency. Pass the amounts of users as strings, never as JavaScript numbers. `toJsonValue(value)` turns the
`bigint` values of a contract result into decimal strings, for a JSON response.

### Transfers

```ts
// The native currency, in whole units or in base units
const sent = await blockchain.transfer({ to, amount: '0.5' });
await blockchain.transfer({ to, value: 500000000000000000n });

// A token, by the name of its contract or its address; the amount in the units of the token
await blockchain.transfer(
  { to, amount: '25', token: 'usdc' },
  {
    wallet: 'treasury',
    network: 'polygon',
    reference: 'payout',
    metadata: { payoutId }
  }
);

// sent: { hash, network, from, nonce, id? } - id is the BlockchainTransaction record, when they are stored
const fee = await blockchain.estimateFee({ to, amount: '0.5' }); // { gas, gasPrice, fee }
const final = await blockchain.waitForTransaction(sent.hash); // throws when it reverts or is not confirmed in time
```

A transfer takes either `value` or `amount`. The options also take the fees (`gas`, `maxFeePerGas`,
`maxPriorityFeePerGas`, estimated by the driver when missing), and the `reference` and `metadata` stored with the
record. `waitForTransaction(hash, { confirmations, timeout })` polls every `pollingInterval` of the network until the
transaction has its confirmations (`BLOCKCHAIN_TRANSACTION_FAILED` for a reverted one,
`BLOCKCHAIN_TRANSACTION_TIMEOUT` after `blockchain.waitTimeout`): use it in a job or a task, never in a request, which
answers with the hash and lets `onBlockchainTransaction` finish the work. `sendTransaction({ to, value, data, nonce })`
sends raw data, and with a `nonce` replaces a pending transaction.

Never take the receiver or the amount of a transfer of the application's wallet from a request without checking them
against the records of the application (a payout the user is owed, an approved withdrawal).

## Contracts

```ts
const usdc = blockchain.contract('usdc'); // a contract of the config

const balance = await usdc.read<bigint>('balanceOf', [address]);
const { hash } = await usdc.write('transfer', [to, 1_000_000n], {
  wallet: 'treasury'
});

await usdc.simulate('transfer', [to, 1_000_000n]); // what it would return, BLOCKCHAIN_CONTRACT_REVERTED if it would revert
await usdc.estimateFee('transfer', [to, 1_000_000n]); // { gas, gasPrice, fee }
await usdc.address({ network: 'polygon' });

// The ABI of a standard at any address
const token = blockchain
  .contract('erc20')
  .at('0x6B175474E89094C44Da98b954EedeAC495271d0F');
await token.read<string>('symbol');
```

`read` runs a function changing nothing (`{ block, from, network }`), `write` sends a transaction signed by a wallet
(`{ wallet, network, value, gas, maxFeePerGas, maxPriorityFeePerGas, reference, metadata }`, `value` the native
currency sent with a payable call). The integers come back as `bigint`, and a function returning several values
returns them as an array. A reverted call throws `BLOCKCHAIN_CONTRACT_REVERTED` with the `reason` and the `args` of
the revert in its details.

A contract of the application is better defined in code, next to its ABI:

```ts
// contracts/vault.ts
import { defineContract } from '@appweaver/blockchain';
import abi from './vault.abi.json';

export const vault = defineContract({
  name: 'vault',
  abi,
  addresses: { mainnet: '0x...', sepolia: '0x...' } // or address: one address on every network
});

await vault.read<bigint>('totalAssets');
```

A defined contract replaces the one of the config with the same name. With the ABI declared `as const`,
`defineEthereumContract` of `@appweaver/ethereum` types the function names, the arguments and the results:

```ts
import { defineEthereumContract } from '@appweaver/ethereum';

export const vault = defineEthereumContract({
  name: 'vault',
  abi: [
    {
      type: 'function',
      name: 'totalAssets',
      stateMutability: 'view',
      inputs: [],
      outputs: [{ type: 'uint256' }]
    },
    {
      type: 'function',
      name: 'deposit',
      stateMutability: 'nonpayable',
      inputs: [
        { name: 'assets', type: 'uint256' },
        { name: 'receiver', type: 'address' }
      ],
      outputs: [{ name: 'shares', type: 'uint256' }]
    }
  ] as const,
  addresses: { mainnet: '0x...' }
});

const assets = await vault.read('totalAssets'); // bigint
await vault.write('deposit', [1_000_000n, receiver]); // the arguments are checked by the compiler
vault.contract.on('Deposit', handler); // the untyped contract, for on() and address()
```

The service has the same calls without a contract object: `readContract({ contract, function, args })`,
`writeContract`, `simulateContract`, `estimateContractFee`, `getEvents`, where `contract` is a name, `{ name, address }`
or `{ abi, address }`. An event name the ABI lacks is `BLOCKCHAIN_REQUEST_INVALID`. For anything the service does not
wrap, `await blockchain.driver(network)` is the driver, and the `client` of an `EthereumDriver` its viem client:

```ts
import { EthereumDriver } from '@appweaver/ethereum';

const driver = (await blockchain.driver('mainnet')) as EthereumDriver;
const code = await driver.client.getCode({ address }); // the errors of viem, not a BlockchainError
```

## Contract events

`events` reads the events of a range of blocks once:

```ts
const transfers = await usdc.events('Transfer', {
  filter: { to: depositAddress }, // the indexed arguments
  fromBlock: 19_000_000n,
  toBlock: 'latest'
});
// [{ address, event, args: { from, to, value: 1000000n }, blockNumber, blockHash, transactionHash, logIndex }]
```

A listener handles the new events as they are emitted (needs `@appweaver/data` and `blockchain.events.enabled`):

```ts
// src/listeners.ts, imported when the application starts
import { onContractEvent } from '@appweaver/blockchain';

onContractEvent(
  {
    name: 'deposits',
    contract: 'usdc',
    event: 'Transfer',
    filter: { to: depositAddress }
  },
  async (event) => {
    await deposits.credit(
      event.args.from as string,
      BigInt(event.args.value as string),
      event.transactionHash
    );
  }
);

// or on a contract object, the listener named `<contract>.<event>`
usdc.on('Transfer', handler, {
  filter: { to: depositAddress },
  network: 'polygon'
});
```

| Option          | Description                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `name`          | Unique. The cursor and the stored events are kept under it, so renaming a listener starts it again    |
| `contract`      | A contract name, `{ name, address }` or `{ abi, address }`                                            |
| `event`         | The name of the event, every event of the ABI when missing                                            |
| `network`       | The default one when missing                                                                          |
| `filter`        | The values of the indexed arguments                                                                   |
| `fromBlock`     | Where the listener starts the first time it runs. The latest block by default, so only the new events |
| `confirmations` | The blocks on top of an event before it is handled, the ones of the network by default                |

How it works: the `blockchainEventsPoll` maintenance job reads the blocks after the cursor of each listener every
`blockchain.events.pollInterval` (`15s`), up to the last block with the confirmations of the network, in ranges of
`blockchain.events.blockRange` blocks. The events of a range are stored as `BlockchainEvent` records in one database
transaction with the cursor, then handed to the handler. So:

- an event is handled **at least once**, also after a restart or a downtime: the listener continues from its cursor.
  Make the handler idempotent, i.e. keyed by `event.transactionHash` and `event.logIndex`.
- an event is only handled once its block is final, so a reorganization of the chain never undoes a handled event.
  Lower `confirmations` only for what may be undone.
- a handler that throws is retried, and its event marked as `failed` after `blockchain.events.maxAttempts` (`5`).
- the handler receives the stored record (`BlockchainEventRecord`): the integers of its `args` are **decimal
  strings** (`BigInt(event.args.value)`), unlike the `bigint` values of `events()`.
- register the listeners before the application starts (a file of the `main` part): the startup check fails for a
  listener of an unknown contract or network, or without the events stored.

The processed events are deleted after `blockchain.events.retention` (`30d`), the failed ones kept.

## Tracking transactions

With `@appweaver/data` and `blockchain.transactions.enabled` (on by default), every transaction the service sends is a
`BlockchainTransaction` record: `pending` before the broadcast, `submitted` with its hash, then `confirmed` (with the
confirmations of its network), `failed` (reverted, or refused by the network) or `dropped` (no node knows it after
`blockchain.transactions.dropAfter`, `1h`). The `blockchainTransactionsMonitor` job reads the open ones from their
networks every `blockchain.transactions.monitorInterval` (`15s`).

```ts
import { onBlockchainTransaction } from '@appweaver/blockchain';

onBlockchainTransaction(async ({ type, transaction }) => {
  if (transaction.reference !== 'payout') {
    return;
  }
  const payoutId = transaction.metadata?.payoutId as string;
  if (type === 'confirmed') {
    await payouts.markPaid(payoutId, transaction.hash!);
  } else {
    await payouts.markFailed(payoutId, transaction.lastError); // 'failed' | 'dropped'
  }
});
```

The handlers are told of a final transaction at least once (retried `blockchain.transactions.eventMaxAttempts` times
when they throw), so they are idempotent too. A transaction the network refuses at once (insufficient funds, a revert
found while its gas is estimated) throws from the call, is stored as `failed`, and has no event.

The record: `id`, `network`, `wallet`, `fromAddress`, `toAddress`, `value` (base units, a decimal string), `nonce`,
`status`, `hash`, `token`, `contract`, `functionName`, `reference`, `metadata`, `blockNumber`, `fee`, `lastError`,
`submittedAt`, `finalizedAt`. The policies of the three models (`BlockchainTransaction`, `BlockchainEvent`,
`BlockchainCursor`) deny every access, so no route exposes them; the application reads a record in its own code,
`BLOCKCHAIN_TRANSACTION_NOT_FOUND` for an unknown ID or with the transactions not stored:

```ts
const record = await blockchain.getSentTransaction(sent.id!);
```

To expose the records, the application replaces the policy of a model (`{ override: true }`) and creates
its routes with the factories. The module writes through the database client of the model, so the policy of the
application never keeps it from its own records. The records hold no user: restrict them by role, or by what the
application stored in their `reference` and `metadata`.

```ts
import { createPolicy, hasRole } from '@appweaver/data';
import { createRoutes } from '@appweaver/web';

createPolicy(
  {
    modelName: 'BlockchainTransaction',
    checkAccess: (user, _record, action) =>
      ['find', 'query'].includes(action) && !!user && hasRole(user, 'Admin')
  },
  { override: true }
);

createRoutes({
  modelName: 'BlockchainTransaction',
  actions: ['find', 'query']
});
```

**Do not send inside a database transaction.** A blockchain transaction cannot be rolled back: sent inside
`runTransaction`, its record is lost when the database transaction rolls back while the money still moved (the module
logs a warning). Commit the records of the application first, then send, i.e. in `afterCommit` or a queue job:

```ts
await runTransaction(async () => {
  const payout = await payouts.create({ status: 'approved', ... });
  afterCommit(() => queue.sendJob({ payoutId: payout.id }));
});
// the job: blockchain.transfer({ to, amount }, { reference: 'payout', metadata: { payoutId } })
```

`blockchain.transactions.enabled: false` (before the first `weaver generate`) leaves the model without a table: the
transactions are still sent, `id` is missing from the result and `onBlockchainTransaction` is never called. The final
transactions are kept unless `blockchain.transactions.retention` is set.

## Signatures

```ts
const signature = await blockchain.signMessage('I agree to the terms', {
  wallet: 'treasury'
}); // EIP-191
await blockchain.verifyMessage({ address, message, signature }); // boolean

const typedData = {
  domain: {
    name: 'Shop',
    version: '1',
    chainId: 1,
    verifyingContract: '0x...'
  },
  types: {
    Voucher: [
      { name: 'recipient', type: 'address' },
      { name: 'amount', type: 'uint256' }
    ]
  },
  primaryType: 'Voucher',
  message: { recipient, amount: 1_000_000n }
};
const voucher = await blockchain.signTypedData(typedData); // EIP-712
await blockchain.verifyTypedData({ address, typedData, signature: voucher });
```

A signature is accepted when the key of the address signed it, or when the address is a smart contract wallet (Safe,
an account abstraction wallet) accepting it (ERC-1271, ERC-6492 for one not deployed yet), which is asked with a call
to the network. `{ contracts: false }` accepts only the signature of a key, without a network call. A signature proves
the ownership of an address only for a message the server chose (a nonce): to sign users in, use the
[wallet sign-in](#wallet-sign-in), never a hand-made check.

`resolveName('vitalik.eth')` and `lookupAddress(address)` read ENS names, `null` for none, on a network with ENS
(`mainnet`); a chain without it throws `BLOCKCHAIN_CAPABILITY_UNSUPPORTED`. `generateWallet()` returns a new `{ address, privateKey, mnemonic }` and stores nothing.

### Custom signers

A key kept outside of the application (AWS KMS, Google Cloud KMS, an HSM, a custody API) signs through a registered
signer, which a wallet names in its `signer`:

```ts
import { registerWalletSigner } from '@appweaver/blockchain';

registerWalletSigner('kms', async (wallet) => ({
  address: await kmsAddress(wallet.name),
  // The digest is a 0x hex string of 32 bytes; answer r, s and the recovery byte, or only r and s
  sign: (digest) => kmsSign(wallet.name, digest)
}));
```

```json
{
  "blockchain": {
    "wallets": { "treasury": { "signer": "kms", "maxValue": "1" } }
  }
}
```

The driver builds the transactions and the messages, the signer only signs their digests. Register it before the
application starts.

## Wallet sign-in

`blockchain.auth.enabled` adds the sign-in with a wallet (Sign-In with Ethereum, EIP-4361) to the authentication of
`@appweaver/web`: the server issues a nonce, the wallet signs a message naming the website, the chain and the nonce,
and the signature proves the ownership of the address. A wallet is a `ConnectedAccount` of the `wallet` provider, so
after enabling it run `weaver generate` and a migration, for the `ConnectedAccount` table.

```json
{
  "blockchain": {
    "auth": {
      "enabled": true,
      "origins": ["https://app.example.com"],
      "networks": ["mainnet", "polygon"],
      "registrationEnabled": true
    }
  }
}
```

The routes are under `security.routePrefix` (`/auth`), not under `/api`:

| Method   | Path                          | Auth   | Description                                                                                                                                                 |
| -------- | ----------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/auth/wallet/challenge`      | Public | `{ address?, chainId? }` → `{ nonce, expiresAt, chainId, message? }`. With an `address`, `message` is the message to sign as it is. Rate limited: 30/window |
| `POST`   | `/auth/wallet/login`          | Public | `{ message, signature, deviceToken? }` → the tokens of `/auth/login`. Rate limited: 12/window, a secure rate limit                                          |
| `POST`   | `/auth/wallet/link/challenge` | JWT    | The nonce linking a wallet to the user signed in, same body and answer. Rate limited: 30/window                                                             |
| `POST`   | `/auth/wallet/link`           | JWT    | `{ message, signature }` → the linked wallet `{ address, linkedAt, lastLoginAt, chainId? }`. Rate limited: 12/window, secure                                |
| `GET`    | `/auth/wallet`                | Any    | The wallets of the user                                                                                                                                     |
| `DELETE` | `/auth/wallet/:address`       | JWT    | Unlinks a wallet, `204`                                                                                                                                     |

```ts
// Client, with viem or wagmi
const [address] = await walletClient.requestAddresses();
const { message } = await api.post('/auth/wallet/challenge', {
  address,
  chainId: 1
});
const signature = await walletClient.signMessage({ account: address, message });
const tokens = await api.post('/auth/wallet/login', { message, signature });
```

A client building the message itself (the `siwe` library, `createSiweMessage` of viem) asks for the challenge without
an address and uses its `nonce`.

What the server checks, in this order, each failure a `BLOCKCHAIN_SIGNATURE_INVALID` (401) with its `reason`:

| Reason                             | Check                                                                                                                                                                                                                                                                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`                           | The `Origin` header of the request, when a browser sends one, is one of `blockchain.auth.origins`                                                                                                                                                                                              |
| `message`                          | The whole message is an EIP-4361 message, version `1`, with an EIP-55 checksummed address                                                                                                                                                                                                      |
| `chain`                            | Its chain ID is the one of a network of `blockchain.auth.networks` (the default network by default)                                                                                                                                                                                            |
| `domain`                           | Its domain is the host of one of the origins and its URI is of that origin. A wallet shows the domain to the user and compares it with the page asking, which is what stops a phishing site from using the signature                                                                           |
| `expired`, `notBefore`, `issuedAt` | It is not expired, already valid, and not issued in the future (a minute of clock skew)                                                                                                                                                                                                        |
| `nonce`                            | Its nonce was issued by the server, is not expired (`blockchain.auth.nonceTtl`, `5m`) and was never used: it is consumed here, whatever follows. It was issued for this action (a sign-in nonce never links a wallet), for this user (a link), and for this address when the challenge told it |
| `signature`                        | The signature is the one of the address: of its key, or of the smart contract wallet at the address (`blockchain.auth.contractWallets`), asked on the network of the message                                                                                                                   |

Then:

- **The account.** A wallet signing with its key is `eip155:<address>`, the same account on every chain. A smart
  contract wallet is `eip155:<chainId>:<address>`, an account of the chain its signature was verified on only: the
  contract at the same address may belong to someone else on another chain.
- **A wallet linked to no user** fails with `BLOCKCHAIN_WALLET_NOT_LINKED` (404), unless
  `blockchain.auth.registrationEnabled`: then a user is registered with `AuthSource.Wallet`, no password and the
  placeholder address `<address>@wallet.invalid` (`blockchain.auth.emailDomain`), unverified and never delivered to.
  No email address is taken from the request. The `registrationData` of the auth service receives the source and the
  placeholder address, to fill the other fields of the user. A user who already has that placeholder address was not
  created by the wallet and is never signed in by it. Keep `emailDomain` a domain that receives no mail: whoever reads
  the mail of that domain could reset the password of these users.
- **The tokens** are the ones of any sign-in (`AuthService.signIn`): a user with a 2FA method gets the tokens of the
  `twoFactor` scope and passes 2FA, unless the `deviceToken` of a trusted device skips it. A disabled user is refused
  with `AUTH_INVALID_CREDENTIALS`. The source of the session is `wallet` (`currentAuthSource()`).
- **Linking** needs a message signed for the nonce of `/auth/wallet/link/challenge`, issued to the user signed in. A
  wallet of another user fails with `BLOCKCHAIN_WALLET_LINKED` (409).
- **The routes changing the wallets** of a user (the link, its challenge and the unlinking) take a session only (a
  JWT, which passed the 2FA of the user), never an API key or the basic authentication. The list takes any
  authentication.
- **Unlinking** the last wallet of a user without a password and without an account of an OAuth2 provider fails with
  `BLOCKCHAIN_WALLET_REQUIRED` (409), since the user could not sign in anymore.

The requests of these routes are recorded in the `auth` category of the [audit log](./audit.md), their actions
`auth.wallet.challenge`, `auth.wallet.login`, `auth.wallet.link.challenge`, `auth.wallet.link` and `auth.wallet`.

The application starts only with the auth model defined, the `ConnectedAccount` table and drivers able to sign in
(`CONFIGURATION_INVALID` otherwise). Set `blockchain.auth.origins` to the origin of the frontend whenever it differs
from `app.hostname`, i.e. an API on `api.example.com` serving `app.example.com`. The wallet proves an address, nothing
else: an application granting access by what a wallet holds (a token, an NFT) reads the balance itself, on every
request that depends on it, since the holdings change.

## Testing and local development

Without a configured network the calls go to the built-in `mock` network, kept in the process: no node, no key, no
money, and never available in production. It has the built-in `mock` wallet, funded with 1000 units of its currency.
`mockChain()` prepares its state:

```ts
import { inject } from '@appweaver/core';
import {
  BlockchainService,
  MockRevert,
  mockAddress,
  mockChain,
  mockSignature
} from '@appweaver/blockchain';

const chain = mockChain(); // of the 'mock' network
beforeEach(() => chain.reset());

test('pays a payout out', async () => {
  const blockchain = inject(BlockchainService);
  const receiver = mockAddress('receiver'); // a valid address of the mock network, from any text
  const usdc = mockAddress('usdc');
  chain.token(usdc, { symbol: 'USDC', decimals: 6 }); // answers the functions of ERC-20
  chain.setBalance(await blockchain.getAddress(), 1_000_000_000n, usdc);

  const { hash } = await blockchain.transfer({
    to: receiver,
    amount: '25',
    token: usdc
  });

  expect(chain.balance(receiver, usdc)).toBe(25_000_000n);
  chain.mine(3); // the confirmations
  expect(
    (await blockchain.getTransaction(hash))?.confirmations
  ).toBeGreaterThanOrEqual(3);
});
```

| `MockChain`                                              | Does                                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `reset()`                                                | Forgets everything but the genesis block and the balance of the `mock` wallet                                  |
| `setBalance(address, value, token?)`, `balance`, `nonce` | The balances and the nonces                                                                                    |
| `token(address, { name, symbol, decimals })`             | Deploys a token answering the functions of ERC-20                                                              |
| `contract(address, { fn: (args, context) => result })`   | Deploys a contract answered by functions of the test; `throw new MockRevert('reason')` reverts                 |
| `emit(address, event, args)`, `events()`                 | Emits an event of a contract, for `events()` and the listeners                                                 |
| `mine(blocks)`, `autoMine`, `head()`, `block(n)`         | The blocks. A transaction is mined at once unless `autoMine` is off                                            |
| `failNext(error)`, `revertNext()`, `drop(hash)`          | The next transaction is refused with an `Error`, reverts once mined, or a transaction is forgotten by the node |
| `contractWallet(address, owner)`                         | A smart contract wallet accepting the signatures of its owner                                                  |
| `name(name, address)`                                    | A name for `resolveName` and `lookupAddress`                                                                   |

`mockSignature(address, message)` is the signature the mock network accepts, i.e. to sign in with a wallet in an e2e
test (`POST /auth/wallet/challenge` with the address, then `mockSignature(address, message)`). `mockChain('other')` is
the chain of another network with `"driver": "mock"`. In a test of a package without the application,
`registerBlockchainDriver(name, DriverClass)` registers a driver without a module.

For a local chain, run `anvil` (Foundry) or `npx hardhat node` and configure
`"local": { "chainId": 31337, "rpcUrls": ["http://127.0.0.1:8545"], "confirmations": 0 }`.

## Errors

Every error is a `BlockchainError` of `@appweaver/common`, the codes and their statuses in
[errors](./errors.md#error-codes):

| Code                                                                                                                     | Raised for                                                                                                         | Details                                  |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `BLOCKCHAIN_NETWORK_UNKNOWN`, `BLOCKCHAIN_WALLET_UNKNOWN`, `BLOCKCHAIN_CONTRACT_UNKNOWN`                                 | A name that is not configured, or a contract with no address on the network                                        | `network`, `wallet`, `contract`          |
| `BLOCKCHAIN_CAPABILITY_UNSUPPORTED`                                                                                      | A call the driver of the network does not have (`contracts`, `events`, `tokens`, `typed-data`, `names`, `sign-in`) | `network`, `capability`                  |
| `BLOCKCHAIN_ADDRESS_INVALID`                                                                                             | A value that is not an address                                                                                     | `address`                                |
| `BLOCKCHAIN_AMOUNT_INVALID`                                                                                              | An amount that is not a positive decimal, or with too many decimals                                                | `amount`                                 |
| `BLOCKCHAIN_REQUEST_INVALID`                                                                                             | A call that cannot be built: an unknown function, wrong arguments                                                  | `network`, `operation`                   |
| `BLOCKCHAIN_INSUFFICIENT_FUNDS`                                                                                          | A wallet that cannot pay the amount and the fee                                                                    | `network`, `operation`                   |
| `BLOCKCHAIN_CONTRACT_REVERTED`                                                                                           | A reverted read, simulation or write                                                                               | `contract`, `function`, `reason`, `args` |
| `BLOCKCHAIN_LIMIT_EXCEEDED`                                                                                              | A transaction sending more than the `maxValue` of its wallet                                                       | `wallet`, `value`, `limit`               |
| `BLOCKCHAIN_NETWORK_UNAVAILABLE`                                                                                         | A timeout, a rate limit or a failing node, after the retries on every RPC URL: retry later                         | `network`, `operation`, `status`         |
| `BLOCKCHAIN_REQUEST_FAILED`                                                                                              | Any other failure of a node                                                                                        | `network`, `operation`, `providerCode`   |
| `BLOCKCHAIN_TRANSACTION_FAILED`, `BLOCKCHAIN_TRANSACTION_TIMEOUT`                                                        | `waitForTransaction`: the transaction reverted, or was not confirmed in time                                       | `network`, `hash`, `status` or `timeout` |
| `BLOCKCHAIN_TRANSACTION_NOT_FOUND`                                                                                       | An unknown ID of a stored transaction                                                                              | `id`                                     |
| `BLOCKCHAIN_SIGNATURE_INVALID`, `BLOCKCHAIN_WALLET_NOT_LINKED`, `BLOCKCHAIN_WALLET_LINKED`, `BLOCKCHAIN_WALLET_REQUIRED` | The [wallet sign-in](#wallet-sign-in)                                                                              | `reason`, or `address`                   |

The message of an error never holds the RPC URL of its network, which carries the API key of the provider.

## Health, telemetry and maintenance

`blockchain.healthCheckNetworks` lists the networks the `blockchain` health check asks for their chain ID. Every call
of a network is a client span `blockchain <operation>` with its duration, and the sent transactions and the contract
events are counted, see [telemetry](./telemetry.md). The maintenance jobs, each run by one instance at a time:

| Job                             | Does                                                                                          | Schedule                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `blockchainTransactionsMonitor` | Reads the open transactions again, delivers the events of the final ones                      | `blockchain.transactions.monitorInterval` |
| `blockchainEventsPoll`          | Reads the new events of the listeners, hands the ones no job finished to their handlers again | `blockchain.events.pollInterval`          |
| `blockchainRetention`           | Deletes the final transactions and the processed events older than their retention            | `1h`                                      |

## A driver of another network

A network that is not an EVM chain is a module with a `BlockchainDriver` provider named by its driver name:

```ts
// module.ts
import { defineModule } from '@appweaver/common';
import { BlockchainDriver } from '@appweaver/blockchain';

export default defineModule({
  name: '@acme/appweaver-solana',
  requires: ['@appweaver/blockchain'],
  providers: [
    {
      contract: BlockchainDriver,
      name: 'solana',
      load: () => import('./solana-driver')
    }
  ]
});
```

The driver extends `BlockchainDriver` (constructed with the network of the config): the addresses, the accounts of
the wallets, the blocks, the balances, the transfers and the signatures are abstract, the contracts, events, tokens,
typed data, names and sign-in messages optional and declared in its `capabilities`. It speaks `bigint` base units and
throws `BlockchainError`. A network uses it with `"driver": "solana"`. Test it with `testBlockchainDriverContract` of
`@appweaver/testing` ([modules](./modules.md#testing-a-driver)).

## Out of scope

The module wraps what most applications need and leaves the rest to the driver (`blockchain.driver()`, its `client`) or to viem:
deploying contracts, account abstraction (bundlers, paymasters), batched calls, per-user deposit addresses derived
from a recovery phrase, swaps, bridges, NFT metadata and indexing the history of a chain (use an indexer or the API of
a provider for anything older than the listeners).
