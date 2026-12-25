<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The blockchain integration of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/blockchain" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/blockchain.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/blockchain.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/blockchain" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/blockchain.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/blockchain.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/blockchain` connects an [Appweaver](https://github.com/lmatosevic/appweaver) application to blockchain
networks, a module enabled by installing it. The networks, the wallets the application sends with and the contracts
are config, so most of it needs no code but the call:

- **balances and transfers** of the native currency and of tokens, with the fee estimated first and a limit per
  transaction on every wallet
- **smart contracts**: reads, simulations and writes of any function by its ABI, the standards (ERC-20, ERC-721,
  ERC-1155, ERC-4626) by name, and contracts defined in code with typed calls
- **contract events**, read once from a range of blocks, or handled as they are emitted by listeners that continue
  from their cursor after a restart and handle each event at least once
- **tracked transactions**: every sent transaction signed, stored with its hash before its broadcast and followed
  until it is confirmed, failed or dropped, the handlers of `onBlockchainTransaction` told of its end
- **signatures**: messages (EIP-191) and typed data (EIP-712), signed and verified, also for smart contract wallets
  (ERC-1271, ERC-6492), with keys kept in a key management service signing through a custom signer
- the **wallet sign-in** (Sign-In with Ethereum, EIP-4361) as one more sign-in of the authentication, with nonces
  used once, the domain bound to the allowed origins, and wallets linked to and unlinked from a user

A network is reached by a driver: `ethereum` of
[`@appweaver/ethereum`](https://www.npmjs.com/package/@appweaver/ethereum) for Ethereum and every EVM chain, or the
built-in `mock` network of development and tests, kept in the process. A driver of another network is a module
providing a `BlockchainDriver`.

The amounts are `bigint` base units (wei), never floats. The transactions of a wallet get their nonces one after
another, across the instances with a shared `Memory` provider, and the private keys are meant to be set in the
environment, never in a committed file.

## Installation

```sh
npm install @appweaver/blockchain @appweaver/ethereum
```

or `weaver module add blockchain` in a project created with `@appweaver/create`.

The module requires only `@appweaver/core`. With [`@appweaver/data`](https://www.npmjs.com/package/@appweaver/data)
it stores the sent transactions and the contract events (`BlockchainTransaction`, `BlockchainEvent`,
`BlockchainCursor`): generate the Prisma client and migrate the database (`weaver generate`,
`weaver migration new add_blockchain`). With [`@appweaver/web`](https://www.npmjs.com/package/@appweaver/web) too, it
signs users in with their wallet.

## Configuration

Each property of a network, a wallet and a contract is also an environment variable
(`BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS`, `BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY`):

```json
{
  "config": {
    "blockchain": {
      "defaultNetwork": "mainnet",
      "networks": {
        "mainnet": { "rpcUrls": ["${ETH_RPC_URL}"] },
        "polygon": { "rpcUrls": ["${POLYGON_RPC_URL}"], "confirmations": 30 }
      },
      "wallets": {
        "treasury": {
          "privateKey": "${TREASURY_PRIVATE_KEY}",
          "maxAmount": "0.5"
        }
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
}
```

| Section     | Key                                        | Description                                                                            |
| ----------- | ------------------------------------------ | -------------------------------------------------------------------------------------- |
| `networks`  | `driver`                                   | The driver of the network, `ethereum` by default                                       |
|             | `chain`, `chainId`                         | The chain as its driver names it (the name of the network by default), or its ID       |
|             | `rpcUrls`                                  | The RPC nodes, the next one tried when a request fails                                 |
|             | `currency`, `decimals`, `explorerUrl`      | The ones of the chain by default                                                       |
|             | `confirmations`                            | The blocks on top of a block before it counts as final, `blockchain.confirmations`     |
|             | `pollingInterval`, `timeout`, `maxRetries` | The ones of the `blockchain` section by default                                        |
| `wallets`   | `privateKey`, `mnemonic`, `signer`         | Exactly one: a key, a recovery phrase (with `accountIndex`) or a registered signer     |
|             | `maxAmount`                                | The most of the native currency one transaction may send, in whole units               |
| `contracts` | `abi`                                      | A standard built into the driver (`erc20`), or the path of a JSON file holding the ABI |
|             | `address`, `addresses`                     | The address on every network, or per network as `<network>:<address>`                  |

A call naming no network uses `blockchain.defaultNetwork`, else the only configured one, else `mock` (never in
production). The other sections are `blockchain.transactions` (the tracking of the sent transactions),
`blockchain.events` (the listeners) and `blockchain.auth` (the wallet sign-in). The config is checked when the
application starts.

## Usage

```ts
import { inject } from '@appweaver/core';
import {
  BlockchainService,
  formatUnits,
  onBlockchainTransaction,
  onContractEvent
} from '@appweaver/blockchain';

const blockchain = inject(BlockchainService);

const wei = await blockchain.getBalance(address); // bigint
const usdc = await blockchain.getBalance(address, { token: 'usdc' });
formatUnits(usdc, 6); // '25.5'

// A transfer of the native currency, and of a token
await blockchain.transfer({ to, amount: '0.5' });
const sent = await blockchain.transfer(
  { to, amount: '25', token: 'usdc' },
  { wallet: 'treasury', network: 'polygon', reference: 'payout' }
);
// sent: { hash, network, from, nonce, id? }

// Any function of a contract
const vault = blockchain.contract('vault');
const assets = await vault.read<bigint>('totalAssets');
await vault.simulate('deposit', [1_000_000n, receiver]);
const { hash } = await vault.write('deposit', [1_000_000n, receiver]);
```

A sent transaction is not a confirmed one. `waitForTransaction(sent)` waits for its confirmations in a job, and with
`@appweaver/data` the handlers are told of every final transaction, at least once:

```ts
onBlockchainTransaction(async ({ type, transaction }) => {
  if (transaction.reference === 'payout' && type === 'confirmed') {
    await payouts.markPaid(transaction.hash!);
  }
});
```

A listener handles the events of a contract as they are emitted, once their block is final:

```ts
onContractEvent(
  {
    name: 'deposits',
    contract: 'usdc',
    event: 'Transfer',
    filter: { to: depositAddress }
  },
  async (event) => {
    // The integers of a stored event are decimal strings
    await deposits.credit(
      event.args.from as string,
      BigInt(event.args.value as string),
      event.transactionHash
    );
  }
);
```

### Signatures

```ts
const signature = await blockchain.signMessage('I agree to the terms');
await blockchain.verifyMessage({ address, message, signature }); // boolean

const voucher = await blockchain.signTypedData(typedData); // EIP-712
await blockchain.verifyTypedData({ address, typedData, signature: voucher });
```

A key kept in a key management service signs through `registerWalletSigner(name, factory)`, which a wallet names in
its `signer`.

### Wallet sign-in

`blockchain.auth.enabled` adds the sign-in with a wallet to the authentication of `@appweaver/web`, under its route
prefix:

| Method   | Path                          | Description                                               |
| -------- | ----------------------------- | --------------------------------------------------------- |
| `POST`   | `/auth/wallet/challenge`      | Issues a nonce used once and, for an address, the message |
| `POST`   | `/auth/wallet/login`          | Signs in with the signed message, answering the tokens    |
| `POST`   | `/auth/wallet/link/challenge` | Issues the nonce linking a wallet to the user signed in   |
| `POST`   | `/auth/wallet/link`           | Links the wallet of the signed message, with the password |
| `GET`    | `/auth/wallet`                | Lists the wallets of the user                             |
| `DELETE` | `/auth/wallet/:address`       | Unlinks a wallet                                          |

```ts
// Client, with viem
const { message } = await api.post('/auth/wallet/challenge', {
  address,
  chainId: 1
});
const signature = await walletClient.signMessage({ account: address, message });
const tokens = await api.post('/auth/wallet/login', { message, signature });
```

The server accepts a message only for a nonce it issued, used once and within `blockchain.auth.nonceTtl`, whose
domain and URI are of one of `blockchain.auth.origins` (the origin of the request, when it has one), with the
statement of its action (signing in or linking), on a chain of `blockchain.auth.networks`, signed by the key of its
address or by the smart contract wallet at it. A wallet linked to no user is refused unless
`blockchain.auth.registrationEnabled`, a user with a 2FA method still passes 2FA, and linking a wallet to a user with
a password needs that password. The `mock` network signs for anyone, so it is accepted for the sign-in only in the
`test`, `local` and `dev` environments.

`blockchain.findWalletUser(address, { network })` returns the ID of the user a wallet is linked to, i.e. of the
sender of a transfer a contract event tells of, and `blockchain.getLinkedWallets(userId)` the wallets of a user.

### The mock network

Without a configured network the calls go to the built-in `mock` network, which needs no node and no key, and is
never available in production:

```ts
import { mockAddress, mockChain } from '@appweaver/blockchain';

const chain = mockChain();
const usdc = mockAddress('usdc');
chain.token(usdc, { symbol: 'USDC', decimals: 6 });
chain.setBalance(await blockchain.getAddress(), 1_000_000_000n, usdc);

await blockchain.transfer({
  to: mockAddress('receiver'),
  amount: '25',
  token: usdc
});
chain.mine(3); // the confirmations
```

## Documentation

- [Blockchain reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/blockchain.md) – the networks, wallets, contracts, events, signatures and the wallet sign-in in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
