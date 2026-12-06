import {
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  encodeFunctionData,
  encodeFunctionResult,
  erc1155Abi,
  erc20Abi,
  erc4626Abi,
  erc721Abi,
  getAddress,
  hashMessage,
  parseAbi,
  parseTransaction,
  recoverTransactionAddress,
  toFunctionSelector
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount, sign } from 'viem/accounts';
import {
  BlockchainNetwork,
  TypedData,
  WalletSigner
} from '@appweaver/blockchain';
import { testBlockchainDriverContract } from '@appweaver/testing';
import { EthereumDriver } from '../ethereum-driver';
import { MockRpc, mockRpc, revert, RpcFailure } from './fixtures/rpc';

const URL = 'https://rpc.test/v2/secret-api-key';
const BACKUP_URL = 'https://backup.test/secret-backup-key';

const KEY = `0x${'42'.repeat(32)}` as const;
const OTHER_KEY = `0x${'17'.repeat(32)}` as const;
const MNEMONIC = 'test test test test test test test test test test test junk';
const ALICE = privateKeyToAccount(KEY).address;
const BOB = getAddress('0x52908400098527886e0f7030069857d2e4169ee7');
const TOKEN = getAddress('0x8617e340b3d01fa5f11f306f4090fd50e238070d');
const CONTRACT = getAddress('0xde709f2102306220921060314715629080e2fb77');
const HASH = `0x${'cc'.repeat(32)}`;
const BLOCK_HASH = `0x${'aa'.repeat(32)}`;
const PARENT_HASH = `0x${'bb'.repeat(32)}`;
const SEPOLIA = 11155111;

const vaultAbi = parseAbi([
  'function balance() view returns (uint256)',
  'function deposit(uint256 amount) payable returns (bool)',
  'error InsufficientBalance(uint256 needed, address owner)',
  'event Deposited(address indexed owner, uint256 amount)',
  'event Ping(uint256 indexed, address)'
]);

const network = (
  overrides: Partial<BlockchainNetwork> = {}
): BlockchainNetwork => ({
  name: 'sepolia',
  driver: 'ethereum',
  chain: 'sepolia',
  rpcUrls: [URL],
  confirmations: 3,
  pollingInterval: 4000,
  timeout: 1000,
  maxRetries: 0,
  ...overrides
});

const block = (extra: object = {}) => ({
  number: '0x10',
  hash: BLOCK_HASH,
  parentHash: PARENT_HASH,
  timestamp: '0x65000000',
  baseFeePerGas: '0x3b9aca00',
  transactions: [],
  ...extra
});

/** The answers of a node to what a transaction needs before it is sent. */
const sending = () => ({
  eth_chainId: '0xaa36a7',
  eth_getBlockByNumber: block(),
  eth_maxPriorityFeePerGas: '0x3b9aca00',
  eth_estimateGas: '0x5208',
  eth_getTransactionCount: '0x5',
  eth_sendRawTransaction: HASH
});

const rejection = (promise: Promise<unknown>): Promise<any> =>
  promise.then(
    () => {
      throw new Error('Expected the call to fail');
    },
    (error) => error
  );

/** The message and the details of an error tell nothing of the RPC URLs, which hold the API keys. */
const expectNoUrl = (error: any) => {
  const text = [
    error.message,
    JSON.stringify(error.details ?? {}),
    String(error.cause ?? '')
  ].join(' ');

  expect(text).not.toContain('secret');
  expect(text).not.toContain('rpc.test');
  expect(text).not.toContain('backup.test');
  expect(error.cause).toBeUndefined();
};

/** A signer keeping its key outside of the driver, answering `r`, `s` and the recovery byte, or only `r` and `s`. */
const outsideSigner = (
  bytes: 64 | 65,
  key: `0x${string}` = KEY
): WalletSigner & { sign: jest.Mock } => ({
  address: ALICE,
  sign: jest.fn(async (digest: string) => {
    const signature = await sign({
      hash: digest as `0x${string}`,
      privateKey: key,
      to: 'hex'
    });
    return bytes === 65 ? signature : signature.slice(0, 130);
  })
});

testBlockchainDriverContract(
  'EthereumDriver',
  () => new EthereumDriver(network()),
  {
    signer: (driver) => {
      const { privateKey, address } = driver.generateWallet();
      return {
        address,
        sign: (digest) =>
          sign({
            hash: digest as `0x${string}`,
            privateKey: privateKey as `0x${string}`,
            to: 'hex'
          })
      };
    }
  }
);

describe('EthereumDriver', () => {
  let rpc: MockRpc;
  let driver: EthereumDriver;

  beforeEach(() => {
    rpc = mockRpc();
    driver = new EthereumDriver(network());
  });

  afterEach(() => {
    rpc.restore();
  });

  describe('chain', () => {
    test('takes a chain of viem by its name', () => {
      expect(driver.network).toMatchObject({
        name: 'sepolia',
        chainId: SEPOLIA,
        currency: 'ETH',
        decimals: 18,
        rpcUrls: [URL],
        explorerUrl: 'https://sepolia.etherscan.io'
      });
      expect(driver.namespace).toBe('eip155');
    });

    test('takes a chain by an alias of its name', () => {
      expect(
        new EthereumDriver(network({ chain: 'ethereum' })).network.chainId
      ).toBe(1);
      expect(
        new EthereumDriver(network({ chain: 'local' })).network.chainId
      ).toBe(31337);
    });

    test('takes a chain of viem by its ID, with its public RPC URLs', () => {
      const polygon = new EthereumDriver(
        network({ name: 'matic', chain: 'matic', chainId: 137, rpcUrls: [] })
      );

      expect(polygon.network).toMatchObject({
        chainId: 137,
        currency: 'POL',
        explorerUrl: 'https://polygonscan.com'
      });
      expect(polygon.network.rpcUrls.length).toBeGreaterThan(0);
    });

    test('defines a chain viem does not know by its ID and RPC URLs', () => {
      const custom = network({
        name: 'appchain',
        chain: 'appchain',
        chainId: 424242
      });

      expect(new EthereumDriver(custom).network).toMatchObject({
        chainId: 424242,
        currency: 'ETH',
        decimals: 18,
        rpcUrls: [URL]
      });
      expect(
        new EthereumDriver({
          ...custom,
          currency: 'APP',
          decimals: 9,
          explorerUrl: 'https://scan.appchain.test'
        }).network
      ).toMatchObject({
        currency: 'APP',
        decimals: 9,
        explorerUrl: 'https://scan.appchain.test'
      });
      expect(new EthereumDriver(custom).network.explorerUrl).toBeUndefined();
    });

    test('rejects an unknown chain without an ID', () => {
      expect(() => new EthereumDriver(network({ chain: 'nochain' }))).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining("Unknown chain 'nochain'")
        })
      );
    });

    test('rejects an ID that is not the one of the named chain', () => {
      expect(() => new EthereumDriver(network({ chainId: 1 }))).toThrow(
        `The chain 'sepolia' of the blockchain network 'sepolia' has the ID ${SEPOLIA}, not 1`
      );
    });

    test('rejects a custom chain without an RPC URL', () => {
      expect(
        () =>
          new EthereumDriver(
            network({ chain: 'appchain', chainId: 424242, rpcUrls: [] })
          )
      ).toThrow('has no RPC URL');
    });
  });

  describe('transport', () => {
    test('sends a request to the next RPC URL when one fails', async () => {
      driver = new EthereumDriver(network({ rpcUrls: [URL, BACKUP_URL] }));
      rpc.handlers.eth_blockNumber = (
        _params: unknown,
        call: { url: string }
      ) => (call.url === URL ? new Response('down', { status: 503 }) : '0x2a');

      expect(await driver.getBlockNumber()).toBe(42n);
      expect(rpc.calls.map((call) => call.url)).toEqual([URL, BACKUP_URL]);
    });

    test('asks every RPC URL once without retries', async () => {
      driver = new EthereumDriver(network({ rpcUrls: [URL, BACKUP_URL] }));
      rpc.handlers.eth_blockNumber = () =>
        new Response('down', { status: 503 });

      const error = await rejection(driver.getBlockNumber());

      expect(error.code).toBe('BLOCKCHAIN_NETWORK_UNAVAILABLE');
      expect(rpc.calls.map((call) => call.url)).toEqual([URL, BACKUP_URL]);
      expectNoUrl(error);
    });

    test('retries a failed request of an RPC URL', async () => {
      driver = new EthereumDriver(network({ maxRetries: 1 }));
      let requests = 0;
      rpc.handlers.eth_blockNumber = () =>
        ++requests === 1 ? new Response('busy', { status: 503 }) : '0x1';

      expect(await driver.getBlockNumber()).toBe(1n);
      expect(requests).toBe(2);
    });
  });

  describe('createAccount', () => {
    test('creates the account of a private key, with or without its prefix', async () => {
      expect((await driver.createAccount({ privateKey: KEY })).address).toBe(
        ALICE
      );
      expect(
        (await driver.createAccount({ privateKey: KEY.slice(2) })).address
      ).toBe(ALICE);
    });

    test('creates the accounts of a mnemonic by their index', async () => {
      expect((await driver.createAccount({ mnemonic: MNEMONIC })).address).toBe(
        mnemonicToAccount(MNEMONIC).address
      );
      expect(
        (await driver.createAccount({ mnemonic: MNEMONIC, accountIndex: 2 }))
          .address
      ).toBe(mnemonicToAccount(MNEMONIC, { addressIndex: 2 }).address);
    });

    test('rejects an invalid key without quoting it', async () => {
      const key = await rejection(
        driver.createAccount({ privateKey: '0xnot-a-secret-key' })
      );
      const mnemonic = await rejection(
        driver.createAccount({ mnemonic: 'secret words of nothing' })
      );
      const signer = await rejection(
        driver.createAccount({ signer: { address: 'nope', sign: jest.fn() } })
      );

      expect(key).toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message:
          "Invalid key of a wallet of the 'sepolia' network: the private key must be a 0x hex string of 32 bytes"
      });
      expect(mnemonic.message).toContain(
        'the mnemonic is not a valid recovery phrase'
      );
      expect(mnemonic.message).not.toContain('secret');
      expect(signer.message).toContain("Invalid address 'nope'");
    });
  });

  describe('generateWallet', () => {
    test('generates the first account of a mnemonic of twelve words', () => {
      const wallet = driver.generateWallet();

      expect(wallet.mnemonic.split(' ')).toHaveLength(12);
      expect(wallet.address).toBe(mnemonicToAccount(wallet.mnemonic).address);
      expect(
        privateKeyToAccount(wallet.privateKey as `0x${string}`).address
      ).toBe(wallet.address);
    });
  });

  describe('blocks', () => {
    test('reads the ID of the chain and the number of the latest block', async () => {
      rpc.handlers.eth_chainId = '0xaa36a7';
      rpc.handlers.eth_blockNumber = '0x10';

      expect(await driver.getChainId()).toBe(SEPOLIA);
      expect(await driver.getBlockNumber()).toBe(16n);
    });

    test('reads a block by its position or its number', async () => {
      rpc.handlers.eth_getBlockByNumber = block();

      expect(await driver.getBlock()).toEqual({
        number: 16n,
        hash: BLOCK_HASH,
        parentHash: PARENT_HASH,
        timestamp: new Date(0x65000000 * 1000)
      });
      await driver.getBlock(5n);
      await driver.getBlock('finalized');
      expect(
        rpc.of('eth_getBlockByNumber').map((call) => call.params[0])
      ).toEqual(['latest', '0x5', 'finalized']);
    });

    test('reads the pending block, which has no number and no hash yet', async () => {
      rpc.handlers.eth_getBlockByNumber = block({ number: null, hash: null });

      expect(await driver.getBlock('pending')).toMatchObject({
        number: 0n,
        hash: ''
      });
    });

    test('answers null for a block the chain has not', async () => {
      rpc.handlers.eth_getBlockByNumber = null;

      expect(await driver.getBlock(99n)).toBeNull();
    });

    test('tells the failure of reading a block', async () => {
      rpc.handlers.eth_getBlockByNumber = new RpcFailure(-32000, 'boom');

      const error = await rejection(driver.getBlock());

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_FAILED',
        details: { network: 'sepolia', operation: 'getBlock' }
      });
      expectNoUrl(error);
    });
  });

  describe('getBalance', () => {
    test('reads the native balance of an address, at a block', async () => {
      rpc.handlers.eth_getBalance = '0xde0b6b3a7640000';

      expect(await driver.getBalance(BOB.toLowerCase())).toBe(10n ** 18n);
      await driver.getBalance(BOB, { block: 7n });
      await driver.getBalance(BOB, { block: 'safe' });
      expect(rpc.of('eth_getBalance').map((call) => call.params)).toEqual([
        [BOB, 'latest'],
        [BOB, '0x7'],
        [BOB, 'safe']
      ]);
    });

    test('reads the balance of a token from its contract', async () => {
      rpc.handlers.eth_call = encodeFunctionResult({
        abi: erc20Abi,
        functionName: 'balanceOf',
        result: 7n
      });

      expect(await driver.getBalance(BOB, { token: TOKEN, block: 5n })).toBe(
        7n
      );
      expect(rpc.calls[0].params).toEqual([
        {
          to: TOKEN,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [BOB]
          })
        },
        '0x5'
      ]);
    });

    test('rejects a value that is not an address', async () => {
      expect(() => driver.getBalance('nope')).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_ADDRESS_INVALID',
          details: { address: 'nope', network: 'sepolia' }
        })
      );
    });
  });

  describe('getToken', () => {
    const answers = (values: Record<string, unknown>) => {
      rpc.handlers.eth_call = ([call]: [{ data: string }]) => {
        const name = (['name', 'symbol', 'decimals'] as const).find(
          (entry) =>
            call.data ===
            encodeFunctionData({ abi: erc20Abi, functionName: entry })
        )!;
        return values[name] instanceof RpcFailure
          ? values[name]
          : encodeFunctionResult({
              abi: erc20Abi,
              functionName: name,
              result: values[name] as never
            });
      };
    };

    test('reads the name, the symbol and the decimals of a token', async () => {
      answers({ name: 'Gold', symbol: 'GLD', decimals: 6 });

      expect(await driver.getToken(TOKEN.toLowerCase())).toEqual({
        address: TOKEN,
        name: 'Gold',
        symbol: 'GLD',
        decimals: 6
      });
    });

    test('reads a token without a name and a symbol', async () => {
      const failure = new RpcFailure(3, 'execution reverted');
      answers({ name: failure, symbol: failure, decimals: 18 });

      expect(await driver.getToken(TOKEN)).toEqual({
        address: TOKEN,
        name: '',
        symbol: '',
        decimals: 18
      });
    });

    test('rejects a contract that is not a token', async () => {
      const failure = new RpcFailure(3, 'execution reverted');
      answers({ name: failure, symbol: failure, decimals: failure });

      await expect(driver.getToken(TOKEN)).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        details: expect.objectContaining({ contract: TOKEN })
      });
    });
  });

  describe('getTransaction', () => {
    const transaction = (extra: object = {}) => ({
      hash: HASH,
      from: ALICE,
      to: BOB,
      value: '0x3e8',
      nonce: '0x7',
      blockNumber: '0xa',
      blockHash: BLOCK_HASH,
      transactionIndex: '0x0',
      gas: '0x5208',
      gasPrice: '0x3b9aca00',
      input: '0x',
      type: '0x2',
      ...extra
    });
    const receipt = (extra: object = {}) => ({
      transactionHash: HASH,
      blockNumber: '0xa',
      blockHash: BLOCK_HASH,
      status: '0x1',
      gasUsed: '0x5208',
      effectiveGasPrice: '0x2',
      cumulativeGasUsed: '0x5208',
      contractAddress: null,
      logs: [],
      ...extra
    });

    test('answers null for a transaction no node knows', async () => {
      rpc.handlers.eth_getTransactionByHash = null;

      expect(await driver.getTransaction(HASH)).toBeNull();
    });

    test('tells a transaction waiting for its block as pending', async () => {
      rpc.handlers.eth_getTransactionByHash = transaction({
        blockNumber: null,
        blockHash: null
      });

      expect(await driver.getTransaction(HASH.slice(2))).toEqual({
        hash: HASH,
        from: ALICE,
        to: BOB,
        value: 1000n,
        nonce: 7,
        status: 'pending',
        confirmations: 0
      });
      expect(rpc.of('eth_getTransactionReceipt')).toEqual([]);
    });

    test('tells a transaction without its receipt yet as pending', async () => {
      rpc.handlers.eth_getTransactionByHash = transaction();
      rpc.handlers.eth_getTransactionReceipt = null;

      expect(await driver.getTransaction(HASH)).toMatchObject({
        status: 'pending',
        confirmations: 0
      });
    });

    test('tells a confirmed transaction with its block, fee and confirmations', async () => {
      rpc.handlers.eth_getTransactionByHash = transaction();
      rpc.handlers.eth_getTransactionReceipt = receipt();
      rpc.handlers.eth_blockNumber = '0xc';

      expect(await driver.getTransaction(HASH)).toEqual({
        hash: HASH,
        from: ALICE,
        to: BOB,
        value: 1000n,
        nonce: 7,
        status: 'confirmed',
        confirmations: 3,
        blockNumber: 10n,
        blockHash: BLOCK_HASH,
        fee: 42000n
      });
    });

    test('tells a reverted transaction as failed', async () => {
      rpc.handlers.eth_getTransactionByHash = transaction();
      rpc.handlers.eth_getTransactionReceipt = receipt({ status: '0x0' });
      rpc.handlers.eth_blockNumber = '0xa';

      expect(await driver.getTransaction(HASH)).toMatchObject({
        status: 'failed',
        confirmations: 1
      });
    });

    test('tells the contract a transaction created', async () => {
      rpc.handlers.eth_getTransactionByHash = transaction({ to: null });
      rpc.handlers.eth_getTransactionReceipt = receipt({
        contractAddress: CONTRACT
      });
      // A node behind the one of the receipt still counts the block of the transaction
      rpc.handlers.eth_blockNumber = '0x8';

      expect(await driver.getTransaction(HASH)).toMatchObject({
        to: null,
        contractAddress: CONTRACT,
        confirmations: 1
      });
    });

    test('tells the failure of reading a receipt', async () => {
      rpc.handlers.eth_getTransactionByHash = transaction();
      rpc.handlers.eth_getTransactionReceipt = () =>
        new Response('down', { status: 500 });

      const error = await rejection(driver.getTransaction(HASH));

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_NETWORK_UNAVAILABLE',
        details: {
          network: 'sepolia',
          operation: 'getTransaction',
          status: 500
        }
      });
      expectNoUrl(error);
    });
  });

  describe('getNonce', () => {
    test('counts the transactions of an address, the pending ones included', async () => {
      rpc.handlers.eth_getTransactionCount = '0x5';

      expect(await driver.getNonce(ALICE)).toBe(5);
      expect(rpc.calls[0].params).toEqual([ALICE, 'pending']);
    });
  });

  describe('estimateFee', () => {
    test('estimates the gas of a transfer at the current fees', async () => {
      Object.assign(rpc.handlers, sending());

      expect(await driver.estimateFee(ALICE, { to: BOB, value: 1n })).toEqual({
        gas: 21000n,
        gasPrice: 2_200_000_000n,
        fee: 21000n * 2_200_000_000n
      });
      expect(rpc.of('eth_estimateGas')[0].params[0]).toEqual({
        from: ALICE,
        to: BOB,
        value: '0x1'
      });
    });

    test('estimates a transfer of a token and a transaction with data', async () => {
      Object.assign(rpc.handlers, sending());

      await driver.estimateFee(ALICE, { to: BOB, value: 5n, token: TOKEN });
      await driver.estimateFee(ALICE, { to: BOB, token: TOKEN });
      await driver.estimateFee(ALICE, { to: BOB, data: 'abcd' });

      expect(rpc.of('eth_estimateGas').map((call) => call.params[0])).toEqual([
        {
          from: ALICE,
          to: TOKEN,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'transfer',
            args: [BOB, 5n]
          })
        },
        {
          from: ALICE,
          to: TOKEN,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: 'transfer',
            args: [BOB, 0n]
          })
        },
        { from: ALICE, to: BOB, data: '0xabcd' }
      ]);
    });

    test('takes the gas price of a chain without the fees of EIP-1559', async () => {
      Object.assign(rpc.handlers, sending(), {
        eth_getBlockByNumber: block({ baseFeePerGas: undefined }),
        eth_gasPrice: '0x64'
      });

      expect(await driver.estimateFee(ALICE, { to: BOB })).toEqual({
        gas: 21000n,
        gasPrice: 100n,
        fee: 2_100_000n
      });
    });

    test('tells the failure of reading the fees', async () => {
      Object.assign(rpc.handlers, sending(), {
        eth_getBlockByNumber: () => new Response('down', { status: 503 })
      });

      const error = await rejection(driver.estimateFee(ALICE, { to: BOB }));

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_NETWORK_UNAVAILABLE',
        details: { operation: 'estimateFee', status: 503 }
      });
      expectNoUrl(error);
    });

    test('tells an account that cannot pay', async () => {
      Object.assign(rpc.handlers, sending(), {
        eth_estimateGas: new RpcFailure(
          -32000,
          'insufficient funds for gas * price + value'
        )
      });

      const error = await rejection(
        driver.estimateFee(ALICE, { to: BOB, value: 1n })
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
        message:
          "The address cannot pay the transaction on the 'sepolia' network",
        details: { network: 'sepolia', operation: 'estimateFee' }
      });
      expectNoUrl(error);
    });
  });

  describe('sendTransaction', () => {
    const sent = () =>
      parseTransaction(rpc.of('eth_sendRawTransaction')[0].params[0]);

    beforeEach(() => {
      Object.assign(rpc.handlers, sending());
    });

    test('signs and broadcasts a transfer of the native currency', async () => {
      const account = await driver.createAccount({ privateKey: KEY });

      const hash = await driver.sendTransaction(account, {
        to: BOB,
        value: 1000n,
        nonce: 9
      });

      expect(hash).toBe(HASH);
      expect(sent()).toMatchObject({
        chainId: SEPOLIA,
        type: 'eip1559',
        to: BOB.toLowerCase(),
        value: 1000n,
        nonce: 9,
        gas: 21000n
      });
      expect(
        await recoverTransactionAddress({
          serializedTransaction: rpc.of('eth_sendRawTransaction')[0].params[0]
        })
      ).toBe(ALICE);
      expect(rpc.of('eth_getTransactionCount')).toEqual([]);
    });

    test('takes the next nonce of the node without a given one', async () => {
      const account = await driver.createAccount({ mnemonic: MNEMONIC });

      await driver.sendTransaction(account, { to: BOB, value: 1n });

      expect(sent().nonce).toBe(5);
      expect(
        await recoverTransactionAddress({
          serializedTransaction: rpc.of('eth_sendRawTransaction')[0].params[0]
        })
      ).toBe(mnemonicToAccount(MNEMONIC).address);
    });

    test('sends a token with the fees of the request', async () => {
      const account = await driver.createAccount({ privateKey: KEY });

      await driver.sendTransaction(account, {
        to: BOB,
        value: 20n,
        token: TOKEN,
        nonce: 1,
        gas: 60000n,
        maxFeePerGas: 5n,
        maxPriorityFeePerGas: 2n
      });

      expect(sent()).toMatchObject({
        to: TOKEN.toLowerCase(),
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [BOB, 20n]
        }),
        nonce: 1,
        gas: 60000n,
        maxFeePerGas: 5n,
        maxPriorityFeePerGas: 2n
      });
      expect(sent().value).toBeUndefined();
      expect(rpc.of('eth_estimateGas')).toEqual([]);
    });

    test('sends a transaction with raw data', async () => {
      const account = await driver.createAccount({ privateKey: KEY });

      await driver.sendTransaction(account, {
        to: CONTRACT,
        data: '0xdeadbeef',
        nonce: 0
      });

      expect(sent()).toMatchObject({
        to: CONTRACT.toLowerCase(),
        data: '0xdeadbeef'
      });
    });

    test.each([65, 64] as const)(
      'signs with an outside signer answering %i bytes',
      async (bytes) => {
        const signer = outsideSigner(bytes);
        const account = await driver.createAccount({ signer });

        await driver.sendTransaction(account, { to: BOB, value: 1n, nonce: 2 });

        expect(account.address).toBe(ALICE);
        expect(signer.sign).toHaveBeenCalledTimes(1);
        expect(signer.sign).toHaveBeenCalledWith(
          expect.stringMatching(/^0x[0-9a-f]{64}$/)
        );
        expect(
          await recoverTransactionAddress({
            serializedTransaction: rpc.of('eth_sendRawTransaction')[0].params[0]
          })
        ).toBe(ALICE);
      }
    );

    test('refuses the signature of another key of an outside signer', async () => {
      const account = await driver.createAccount({
        signer: outsideSigner(64, OTHER_KEY)
      });

      await expect(
        driver.sendTransaction(account, { to: BOB, value: 1n, nonce: 2 })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_SIGNATURE_INVALID',
        details: { reason: 'signer' }
      });
      expect(rpc.of('eth_sendRawTransaction')).toEqual([]);
    });

    test('tells the failure of an outside signer as it is', async () => {
      // An error with details of its own, which viem would read as the text of a node
      const failure = Object.assign(new Error('KMS is down'), {
        details: { key: 'treasury' }
      });
      const account = await driver.createAccount({
        signer: { address: ALICE, sign: jest.fn().mockRejectedValue(failure) }
      });

      await expect(
        driver.sendTransaction(account, { to: BOB, value: 1n, nonce: 2 })
      ).rejects.toBe(failure);
      await expect(driver.signMessage(account, 'hello')).rejects.toBe(failure);
      expect(rpc.of('eth_sendRawTransaction')).toEqual([]);
    });

    test('tells an account that cannot pay, by its address', async () => {
      rpc.handlers.eth_sendRawTransaction = new RpcFailure(
        -32000,
        'insufficient funds for gas * price + value: balance 0'
      );
      const account = await driver.createAccount({ privateKey: KEY });

      const error = await rejection(
        driver.sendTransaction(account, { to: BOB, value: 1n, nonce: 0 })
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS',
        message: `The address ${ALICE} cannot pay the transaction on the 'sepolia' network`,
        details: { address: ALICE, operation: 'sendTransaction' }
      });
      expectNoUrl(error);
    });

    test('tells a transaction the node reverts while its gas is estimated', async () => {
      rpc.handlers.eth_estimateGas = new RpcFailure(
        3,
        'execution reverted: Not allowed'
      );
      const account = await driver.createAccount({ privateKey: KEY });

      const error = await rejection(
        driver.sendTransaction(account, { to: BOB, value: 1n, nonce: 0 })
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        details: expect.objectContaining({
          operation: 'sendTransaction',
          reason: expect.stringContaining('Not allowed')
        })
      });
      expect(error.message).toMatch(/^The call reverted: /);
      expectNoUrl(error);
    });

    test('tells a transaction the node refuses', async () => {
      rpc.handlers.eth_sendRawTransaction = new RpcFailure(
        -32000,
        'nonce too low'
      );
      const account = await driver.createAccount({ privateKey: KEY });

      const error = await rejection(
        driver.sendTransaction(account, { to: BOB, value: 1n, nonce: 0 })
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_FAILED',
        details: { network: 'sepolia', operation: 'sendTransaction' }
      });
      expect(error.message).toContain(
        "The request to the 'sepolia' network failed:"
      );
      expectNoUrl(error);
    });
  });

  describe('errors', () => {
    test.each([500, 502, 429])(
      'tells an HTTP %i of the node as an unavailable network',
      async (status) => {
        rpc.handlers.eth_blockNumber = () => new Response('down', { status });

        const error = await rejection(driver.getBlockNumber());

        expect(error).toMatchObject({
          code: 'BLOCKCHAIN_NETWORK_UNAVAILABLE',
          details: { network: 'sepolia', operation: 'getBlockNumber', status }
        });
        expect(error.message).toContain(
          "The 'sepolia' network is unavailable:"
        );
        expectNoUrl(error);
      }
    );

    test.each([401, 404])(
      'tells an HTTP %i of the node as a failed request',
      async (status) => {
        rpc.handlers.eth_blockNumber = () => new Response('no', { status });

        const error = await rejection(driver.getBlockNumber());

        expect(error).toMatchObject({
          code: 'BLOCKCHAIN_REQUEST_FAILED',
          details: { status }
        });
        expectNoUrl(error);
      }
    );

    test('tells a node that does not answer in time as an unavailable network', async () => {
      driver = new EthereumDriver(network({ timeout: 20 }));
      rpc.handlers.eth_blockNumber = () => new Promise(() => undefined);

      const error = await rejection(driver.getBlockNumber());

      expect(error.code).toBe('BLOCKCHAIN_NETWORK_UNAVAILABLE');
      expectNoUrl(error);
    });

    test('tells a node that cannot be reached as an unavailable network', async () => {
      rpc.handlers.eth_blockNumber = () => {
        throw new TypeError(`fetch failed for ${URL}`);
      };

      const error = await rejection(driver.getBlockNumber());

      expect(error.code).toBe('BLOCKCHAIN_NETWORK_UNAVAILABLE');
      expectNoUrl(error);
    });

    test('tells an error of the node with its code', async () => {
      rpc.handlers.eth_blockNumber = new RpcFailure(-32005, 'limit exceeded');

      const error = await rejection(driver.getBlockNumber());

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_FAILED',
        details: {
          network: 'sepolia',
          operation: 'getBlockNumber',
          providerCode: '-32005'
        }
      });
      expectNoUrl(error);
    });
  });

  describe('contracts', () => {
    const call = (name: string, args?: unknown[]) => ({
      address: CONTRACT,
      abi: vaultAbi,
      function: name,
      args
    });

    test('reads a function of a contract, from an address at a block', async () => {
      rpc.handlers.eth_call = encodeFunctionResult({
        abi: vaultAbi,
        functionName: 'balance',
        result: 77n
      });

      expect(await driver.readContract(call('balance'))).toBe(77n);
      await driver.readContract({ ...call('balance'), from: BOB, block: 9n });

      expect(rpc.of('eth_call').map((entry) => entry.params)).toEqual([
        [{ to: CONTRACT, data: toFunctionSelector('balance()') }, 'latest'],
        [
          { to: CONTRACT, from: BOB, data: toFunctionSelector('balance()') },
          '0x9'
        ]
      ]);
    });

    test('simulates a write, with the value and the address calling', async () => {
      rpc.handlers.eth_call = encodeFunctionResult({
        abi: vaultAbi,
        functionName: 'deposit',
        result: true
      });

      expect(
        await driver.simulateContract({
          ...call('deposit', [5n]),
          from: ALICE,
          value: 3n
        })
      ).toBe(true);
      expect(await driver.simulateContract(call('deposit', [5n]))).toBe(true);
      expect(rpc.calls[0].params[0]).toMatchObject({
        from: ALICE,
        to: CONTRACT,
        value: '0x3'
      });
    });

    test('estimates the fee of a write', async () => {
      Object.assign(rpc.handlers, sending(), { eth_estimateGas: '0xea60' });

      expect(
        await driver.estimateContractFee(ALICE, {
          ...call('deposit', [5n]),
          value: 3n
        })
      ).toEqual({
        gas: 60000n,
        gasPrice: 2_200_000_000n,
        fee: 60000n * 2_200_000_000n
      });
      expect(rpc.of('eth_estimateGas')[0].params[0]).toEqual({
        from: ALICE,
        to: CONTRACT,
        value: '0x3',
        data: encodeFunctionData({
          abi: vaultAbi,
          functionName: 'deposit',
          args: [5n]
        })
      });
    });

    test('signs and broadcasts a write', async () => {
      Object.assign(rpc.handlers, sending());
      const account = await driver.createAccount({ privateKey: KEY });

      const hash = await driver.writeContract(account, {
        ...call('deposit', [5n]),
        value: 3n,
        nonce: 4,
        gas: 90000n
      });

      expect(hash).toBe(HASH);
      expect(
        parseTransaction(rpc.of('eth_sendRawTransaction')[0].params[0])
      ).toMatchObject({
        to: CONTRACT.toLowerCase(),
        value: 3n,
        nonce: 4,
        gas: 90000n,
        data: encodeFunctionData({
          abi: vaultAbi,
          functionName: 'deposit',
          args: [5n]
        })
      });
    });

    test('tells a revert with its reason', async () => {
      rpc.handlers.eth_call = revert(
        encodeErrorResult({
          abi: parseAbi(['error Error(string)']),
          errorName: 'Error',
          args: ['Vault is paused']
        })
      );

      const error = await rejection(
        driver.simulateContract(call('deposit', [5n]))
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        message: "The call of 'deposit' reverted: Vault is paused",
        details: {
          network: 'sepolia',
          operation: 'simulateContract',
          contract: CONTRACT,
          function: 'deposit',
          reason: 'Vault is paused'
        }
      });
      expectNoUrl(error);
    });

    test('tells a revert with a custom error and its arguments', async () => {
      rpc.handlers.eth_call = revert(
        encodeErrorResult({
          abi: vaultAbi,
          errorName: 'InsufficientBalance',
          args: [500n, BOB]
        })
      );

      const error = await rejection(driver.readContract(call('balance')));

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        message: "The call of 'balance' reverted: InsufficientBalance",
        details: {
          function: 'balance',
          reason: 'InsufficientBalance',
          args: ['500', BOB]
        }
      });
    });

    test('tells a revert of a write while its gas is estimated, by the wallet', async () => {
      Object.assign(rpc.handlers, sending(), {
        eth_estimateGas: revert(
          encodeErrorResult({
            abi: parseAbi(['error Error(string)']),
            errorName: 'Error',
            args: ['Too late']
          })
        )
      });
      const account = await driver.createAccount({ privateKey: KEY });

      const error = await rejection(
        driver.writeContract(account, { ...call('deposit', [5n]), nonce: 0 })
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        details: expect.objectContaining({
          operation: 'writeContract',
          contract: CONTRACT,
          function: 'deposit'
        })
      });
      expect(rpc.of('eth_sendRawTransaction')).toEqual([]);
      expectNoUrl(error);
    });

    test('rejects a function the ABI has not', async () => {
      await expect(driver.readContract(call('missing'))).rejects.toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_INVALID',
        details: {
          network: 'sepolia',
          operation: 'readContract',
          reason: 'AbiFunctionNotFoundError'
        }
      });
      expect(rpc.calls).toEqual([]);
    });

    test('rejects arguments that are not the ones of the function', async () => {
      await expect(
        driver.simulateContract(call('deposit', [1n, 2n]))
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_INVALID',
        details: expect.objectContaining({
          reason: expect.stringMatching(/^Abi/)
        })
      });
      await expect(
        driver.readContract({
          address: TOKEN,
          abi: erc20Abi,
          function: 'balanceOf',
          args: ['nope']
        })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_INVALID',
        details: expect.objectContaining({ reason: 'InvalidAddressError' })
      });
    });
  });

  describe('getEvents', () => {
    const log = <T extends object>(extra: T) => ({
      address: CONTRACT.toLowerCase(),
      blockNumber: '0xa',
      blockHash: BLOCK_HASH,
      transactionHash: HASH,
      transactionIndex: '0x0',
      logIndex: '0x2',
      removed: false,
      ...extra
    });
    const deposited = log({
      topics: encodeEventTopics({
        abi: vaultAbi,
        eventName: 'Deposited',
        args: { owner: BOB }
      }),
      data: encodeAbiParameters([{ type: 'uint256' }], [500n])
    });

    test('reads the events of a contract with their arguments by name', async () => {
      rpc.handlers.eth_getLogs = [deposited];

      const events = await driver.getEvents({
        address: CONTRACT.toLowerCase(),
        abi: vaultAbi,
        event: 'Deposited',
        filter: { owner: BOB },
        fromBlock: 5n,
        toBlock: 'finalized'
      });

      expect(events).toEqual([
        {
          address: CONTRACT,
          event: 'Deposited',
          args: { owner: BOB, amount: 500n },
          blockNumber: 10n,
          blockHash: BLOCK_HASH,
          transactionHash: HASH,
          logIndex: 2
        }
      ]);
      expect(rpc.calls[0].params[0]).toEqual({
        address: CONTRACT,
        topics: deposited.topics,
        fromBlock: '0x5',
        toBlock: 'finalized'
      });
    });

    test('reads every event of the ABI in the latest block by default', async () => {
      rpc.handlers.eth_getLogs = [
        deposited,
        log({
          logIndex: '0x3',
          topics: encodeEventTopics({
            abi: vaultAbi,
            eventName: 'Ping',
            args: [8n]
          }),
          data: encodeAbiParameters([{ type: 'address' }], [BOB])
        })
      ];

      const events = await driver.getEvents({
        address: CONTRACT,
        abi: vaultAbi
      });

      expect(events.map(({ event, args }) => ({ event, args }))).toEqual([
        { event: 'Deposited', args: { owner: BOB, amount: 500n } },
        // The arguments of an event without names, by their position
        { event: 'Ping', args: { 0: 8n, 1: BOB } }
      ]);
      expect(rpc.calls[0].params[0]).toMatchObject({
        fromBlock: 'latest',
        toBlock: 'latest'
      });
    });

    test('rejects an event the ABI has not', async () => {
      await expect(
        driver.getEvents({ address: CONTRACT, abi: vaultAbi, event: 'Missing' })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_INVALID',
        message: `The ABI of the contract ${CONTRACT} has no event 'Missing'`,
        details: { network: 'sepolia', operation: 'getEvents', reason: 'event' }
      });
      expect(rpc.calls).toEqual([]);
    });

    test('tells a range the node refuses', async () => {
      rpc.handlers.eth_getLogs = new RpcFailure(
        -32602,
        'query returned more than 10000 results'
      );

      const error = await rejection(
        driver.getEvents({ address: CONTRACT, abi: vaultAbi, fromBlock: 0n })
      );

      expect(error).toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_FAILED',
        details: { operation: 'getEvents', providerCode: '-32602' }
      });
      expect(error.message).toContain('more than 10000 results');
      expectNoUrl(error);
    });
  });

  describe('signMessage', () => {
    test('signs a message as a wallet does (EIP-191)', async () => {
      const account = await driver.createAccount({ privateKey: KEY });

      expect(await driver.signMessage(account, 'hello')).toBe(
        await privateKeyToAccount(KEY).signMessage({ message: 'hello' })
      );
      expect(await driver.signMessage(account, new Uint8Array([1, 2, 3]))).toBe(
        await privateKeyToAccount(KEY).signMessage({
          message: { raw: new Uint8Array([1, 2, 3]) }
        })
      );
    });

    test.each([65, 64] as const)(
      'signs the digest of a message with an outside signer answering %i bytes',
      async (bytes) => {
        const signer = outsideSigner(bytes);
        const account = await driver.createAccount({ signer });

        const signature = await driver.signMessage(account, 'hello');

        expect(signer.sign).toHaveBeenCalledWith(hashMessage('hello'));
        expect(signature).toBe(
          await privateKeyToAccount(KEY).signMessage({ message: 'hello' })
        );
      }
    );

    test('takes the signature of an outside signer without its prefix', async () => {
      const signer = outsideSigner(65);
      const account = await driver.createAccount({
        signer: {
          address: ALICE,
          sign: async (digest) => (await signer.sign(digest)).slice(2)
        }
      });

      expect(await driver.signMessage(account, 'hello')).toBe(
        await privateKeyToAccount(KEY).signMessage({ message: 'hello' })
      );
    });
  });

  describe('verifyMessage', () => {
    const signed = async (address: string = ALICE) => ({
      address,
      message: 'hello',
      signature: await privateKeyToAccount(KEY).signMessage({
        message: 'hello'
      })
    });

    test('verifies the signature of a key without the node', async () => {
      expect(await driver.verifyMessage(await signed())).toBe('key');
      expect(
        await driver.verifyMessage(await signed(ALICE.toLowerCase()))
      ).toBe('key');
      expect(rpc.calls).toEqual([]);
    });

    test('refuses a value that is not an address or not a signature', async () => {
      expect(await driver.verifyMessage(await signed('nope'))).toBeNull();
      expect(
        await driver.verifyMessage({ ...(await signed()), signature: 'nope' })
      ).toBeNull();
      expect(rpc.calls).toEqual([]);
    });

    test('asks the node for the signature of a smart contract wallet', async () => {
      rpc.handlers.eth_call = '0x01';

      expect(await driver.verifyMessage(await signed(CONTRACT))).toBe(
        'contract'
      );
      expect(rpc.of('eth_call')).toHaveLength(1);
    });

    test('refuses a signature the contract wallet does not accept', async () => {
      rpc.handlers.eth_call = '0x00';

      expect(await driver.verifyMessage(await signed(CONTRACT))).toBeNull();
      // An address without a contract, or a node failing the call
      rpc.handlers.eth_call = new RpcFailure(3, 'execution reverted');
      expect(
        await driver.verifyMessage({
          ...(await signed(BOB)),
          signature: '0x1234'
        })
      ).toBeNull();
    });

    test('never asks the node with the contracts off', async () => {
      rpc.handlers.eth_call = '0x01';

      expect(
        await driver.verifyMessage(await signed(CONTRACT), { contracts: false })
      ).toBeNull();
      expect(rpc.calls).toEqual([]);
    });
  });

  describe('typed data', () => {
    const typedData: TypedData = {
      domain: { name: 'App', version: '1', chainId: SEPOLIA },
      types: {
        Order: [
          { name: 'to', type: 'address' },
          { name: 'amount', type: 'uint256' }
        ]
      },
      primaryType: 'Order',
      message: { to: BOB, amount: 5n }
    };
    const expected = () => privateKeyToAccount(KEY).signTypedData(typedData);

    test('signs typed data as a wallet does (EIP-712)', async () => {
      const account = await driver.createAccount({ privateKey: KEY });

      expect(await driver.signTypedData(account, typedData)).toBe(
        await expected()
      );
    });

    test('signs typed data with an outside signer', async () => {
      const account = await driver.createAccount({ signer: outsideSigner(64) });

      expect(await driver.signTypedData(account, typedData)).toBe(
        await expected()
      );
    });

    test('verifies the signature of a key without the node', async () => {
      const signature = await expected();

      expect(
        await driver.verifyTypedData({ address: ALICE, typedData, signature })
      ).toBe('key');
      expect(
        await driver.verifyTypedData({ address: 'nope', typedData, signature })
      ).toBeNull();
      expect(
        await driver.verifyTypedData({
          address: ALICE,
          typedData,
          signature: 'nope'
        })
      ).toBeNull();
      expect(rpc.calls).toEqual([]);
    });

    test('asks the node for the signature of a smart contract wallet, unless told not to', async () => {
      const signature = await expected();
      rpc.handlers.eth_call = '0x01';

      expect(
        await driver.verifyTypedData(
          { address: CONTRACT, typedData, signature },
          { contracts: false }
        )
      ).toBeNull();
      expect(rpc.calls).toEqual([]);
      expect(
        await driver.verifyTypedData({
          address: CONTRACT,
          typedData,
          signature
        })
      ).toBe('contract');

      rpc.handlers.eth_call = '0x00';
      expect(
        await driver.verifyTypedData({
          address: CONTRACT,
          typedData,
          signature: '0x1234'
        })
      ).toBeNull();
    });
  });

  describe('names', () => {
    const RESOLVER = getAddress('0x231b0ee14048e9dccd1d247744d114a4eb5e8e63');

    beforeEach(() => {
      driver = new EthereumDriver(
        network({ name: 'mainnet', chain: 'mainnet' })
      );
    });

    test('resolves an ENS name to its address', async () => {
      rpc.handlers.eth_call = encodeAbiParameters(
        [{ type: 'bytes' }, { type: 'address' }],
        [encodeAbiParameters([{ type: 'address' }], [BOB]), RESOLVER]
      );

      expect(await driver.resolveName('Alice.eth')).toBe(BOB);
    });

    test('answers null for a name without an address', async () => {
      rpc.handlers.eth_call = encodeAbiParameters(
        [{ type: 'bytes' }, { type: 'address' }],
        ['0x', RESOLVER]
      );

      expect(await driver.resolveName('nobody.eth')).toBeNull();
    });

    test('finds the primary name of an address', async () => {
      rpc.handlers.eth_call = encodeAbiParameters(
        [{ type: 'string' }, { type: 'address' }, { type: 'address' }],
        ['alice.eth', RESOLVER, RESOLVER]
      );

      expect(await driver.lookupAddress(BOB.toLowerCase())).toBe('alice.eth');
    });

    test('answers null for an address without a name', async () => {
      rpc.handlers.eth_call = encodeAbiParameters(
        [{ type: 'string' }, { type: 'address' }, { type: 'address' }],
        ['', RESOLVER, RESOLVER]
      );

      expect(await driver.lookupAddress(BOB)).toBeNull();
    });

    test('supports no names on a chain without ENS', async () => {
      driver = new EthereumDriver(
        network({ name: 'appchain', chain: 'appchain', chainId: 424242 })
      );

      await expect(driver.resolveName('alice.eth')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED',
        details: { network: 'appchain', capability: 'names' }
      });
      await expect(driver.lookupAddress(BOB)).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CAPABILITY_UNSUPPORTED'
      });
    });
  });

  describe('checkHealth', () => {
    test('succeeds when the node answers the chain of the network', async () => {
      rpc.handlers.eth_chainId = '0xaa36a7';

      expect(await driver.checkHealth()).toEqual({ success: true });
    });

    test('fails when the node is of another chain', async () => {
      rpc.handlers.eth_chainId = '0x1';

      expect(await driver.checkHealth()).toEqual({
        success: false,
        message: `The node answers the chain 1, not ${SEPOLIA}`
      });
    });

    test('fails when the node does not answer, without telling its URL', async () => {
      rpc.handlers.eth_chainId = () => new Response('down', { status: 503 });

      const result = await driver.checkHealth();

      expect(result.success).toBe(false);
      expect(result.message).toContain("The 'sepolia' network is unavailable");
      expect(result.message).not.toContain('secret');
      expect(result.message).not.toContain('rpc.test');
    });
  });

  describe('client', () => {
    test('is the viem client of the network', async () => {
      rpc.handlers.eth_blockNumber = '0x2a';

      expect(driver.client.chain?.id).toBe(SEPOLIA);
      expect(await driver.client.getBlockNumber({ cacheTime: 0 })).toBe(42n);
    });
  });

  describe('builtinAbi', () => {
    test('has the ABIs of the token standards, by name', () => {
      expect(driver.builtinAbi('erc20')).toBe(erc20Abi);
      expect(driver.builtinAbi('ERC721')).toBe(erc721Abi);
      expect(driver.builtinAbi('erc1155')).toBe(erc1155Abi);
      expect(driver.builtinAbi('erc4626')).toBe(erc4626Abi);
      expect(driver.builtinAbi('erc777')).toBeUndefined();
    });
  });

  describe('sign-in message', () => {
    const fields = {
      address: ALICE.toLowerCase(),
      chainId: SEPOLIA,
      domain: 'app.test',
      nonce: 'abcdefgh12345678',
      uri: 'https://app.test',
      version: '1'
    };

    test('writes the address with its checksum', () => {
      const message = driver.createSignInMessage(fields);

      expect(message.split('\n')[1]).toBe(ALICE);
      expect(driver.parseSignInMessage(message).address).toBe(ALICE);
    });

    test('rejects an address that is not one', () => {
      expect(() =>
        driver.createSignInMessage({ ...fields, address: 'nope' })
      ).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_ADDRESS_INVALID' })
      );
    });

    test('rejects a message whose address has no checksum', () => {
      const message = driver.createSignInMessage(fields);
      const invalid = expect.objectContaining({
        code: 'BLOCKCHAIN_SIGNATURE_INVALID',
        details: { reason: 'message' }
      });

      expect(() =>
        driver.parseSignInMessage(message.replace(ALICE, ALICE.toLowerCase()))
      ).toThrow(invalid);
      expect(() =>
        driver.parseSignInMessage(message.replace(ALICE, '0x1234'))
      ).toThrow(invalid);
    });
  });
});
