<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The Ethereum and EVM driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/ethereum" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/ethereum.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/ethereum.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/ethereum" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/ethereum.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/ethereum.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/ethereum` is the Ethereum driver of the blockchain module of
[Appweaver](https://github.com/lmatosevic/appweaver), a module enabled by installing it (it requires
`@appweaver/blockchain`), which provides the `ethereum` `BlockchainDriver` provider on [viem](https://viem.sh):

- Ethereum and every EVM chain viem knows by name (`mainnet`, `sepolia`, `polygon`, `arbitrum`, `optimism`, `base`,
  `bsc`, ...), and any other chain by its `chainId` and RPC URLs, i.e. a local node
- several RPC nodes per network, the next one tried when a request fails
- balances, transfers of the native currency and of ERC-20 tokens, the gas and the fees estimated when missing
- reads, simulations and writes of any contract, its events by their indexed arguments, and the ABIs of ERC-20,
  ERC-721, ERC-1155 and ERC-4626 by name
- wallets of a private key, of a recovery phrase or of a signer outside of the application (a key management
  service), whose signature of 64 or 65 bytes is checked against its address and given the low `s` the nodes require
- messages (EIP-191), typed data (EIP-712) and sign-in messages (EIP-4361) signed and verified, also for smart
  contract wallets (ERC-1271, ERC-6492)
- ENS names on the chains having them

The errors are thrown as the `BlockchainError` of the module: `BLOCKCHAIN_INSUFFICIENT_FUNDS` for a wallet that
cannot pay, `BLOCKCHAIN_CONTRACT_REVERTED` with the reason of a revert (the errors of ERC-6093 for a token),
`BLOCKCHAIN_REQUEST_INVALID` for a request no node is asked with, `BLOCKCHAIN_NETWORK_UNAVAILABLE` when no node
answered (a timeout, a connection or HTTP error, a rate limit) and `BLOCKCHAIN_REQUEST_FAILED` for any other answer
of a node. Their messages never hold the RPC URL, its path or its credentials, which carry the API key of its
provider.

A transaction is signed before it is sent, and sent to every RPC URL until a node accepts it or already knows it.
The fee estimated on a rollup of the OP Stack (`optimism`, `base`) is the one of its execution, without the fee of
the data on the first layer, which the fee of a mined transaction includes.

## Installation

```sh
npm install @appweaver/blockchain @appweaver/ethereum
```

or `weaver module add blockchain` in a project created with `@appweaver/create`.

## Configuration

A chain is a network of the `blockchain.networks` config, `ethereum` the default driver of a network:

```json
{
  "config": {
    "blockchain": {
      "defaultNetwork": "mainnet",
      "networks": {
        "mainnet": { "rpcUrls": ["${ETH_RPC_URL}"] },
        "base": { "rpcUrls": ["${BASE_RPC_URL}"] },
        "testnet": { "chain": "sepolia" },
        "local": {
          "chainId": 31337,
          "rpcUrls": ["http://127.0.0.1:8545"],
          "confirmations": 0
        }
      },
      "wallets": {
        "treasury": { "privateKey": "${TREASURY_PRIVATE_KEY}" }
      }
    }
  }
}
```

or `BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS` and `BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY`. The `chain` of a network is
the name of the chain in viem, the name of the network by default (`ethereum` is `mainnet`, `local` is `anvil`). A
network naming no chain takes the chain of viem with its `chainId` when a single one has it; otherwise its `chainId`
defines a chain of its own, with the `currency`, `decimals` and `explorerUrl` of its config. A network without
`rpcUrls` uses the public nodes of its chain, which are rate limited: set the URL of a provider (Alchemy, Infura,
QuickNode) in production.

## Usage

The calls are the ones of `BlockchainService` of `@appweaver/blockchain`:

```ts
import { inject } from '@appweaver/core';
import { BlockchainService } from '@appweaver/blockchain';

const blockchain = inject(BlockchainService);

await blockchain.getBalance(address, { network: 'base' }); // bigint, in wei
await blockchain.transfer({ to, amount: '0.5' }, { wallet: 'treasury' });

const dai = blockchain
  .contract('erc20')
  .at('0x6B175474E89094C44Da98b954EedeAC495271d0F');
await dai.read<string>('symbol');
```

With its ABI declared `as const`, `defineEthereumContract` types the function names, the arguments and the results
of a contract:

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

const receiver: `0x${string}` = '0x52908400098527886E0F7030069857D2E4169EE7';

const assets = await vault.read('totalAssets'); // bigint
await vault.write('deposit', [1_000_000n, receiver]); // checked by the compiler
```

The arguments are required for a function having some, and an `address` argument is typed `` `0x${string}` ``, so a
`string` is narrowed or cast before it is passed.

For a local chain, run `anvil` (Foundry) or `npx hardhat node` and configure the `local` network above.

## Documentation

- [Blockchain reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/blockchain.md) – the networks, wallets, contracts, events, signatures and the wallet sign-in in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
