import {
  BlockchainError,
  configOverrides,
  createLogger,
  ErrorCode
} from '@appweaver/common';
import { runInTransaction } from '@appweaver/core/internal';
import { BlockchainContract } from '../../contract/contract';
import { onContractEvent } from '../../contract/contract-listeners';
import {
  registerContract,
  removeContract
} from '../../contract/contract-registry';
import { BlockchainDriver } from '../../driver/blockchain-driver';
import {
  mockAddress,
  MockBlockchainDriver,
  mockChain,
  MockRevert,
  mockSignature
} from '../../driver/mock-driver';
import { registerBlockchainDriver } from '../../driver/network-registry';
import {
  BlockchainService,
  TransferInput
} from '../../service/blockchain-service';
import { onBlockchainTransaction } from '../../service/transaction-handlers';
import { BlockchainCapability, TypedData } from '../../types';
import { MOCK_WALLET, MOCK_WALLET_KEY } from '../../wallet/wallet-registry';
import {
  BlockchainApp,
  clearBlockchainOverrides,
  useBlockchain
} from '../fixtures/blockchain-app';

const logger = createLogger('blockchain');

const WALLET = mockAddress(MOCK_WALLET_KEY);
const RECEIVER = mockAddress('receiver');
const TOKEN = mockAddress('token');
const VAULT = mockAddress('vault');
const KEY = `0x${'11'.repeat(32)}`;
const ONE = 10n ** 18n;
const GAS = 21000n;

const typedData: TypedData = {
  domain: { name: 'App', version: '1', chainId: 1337 },
  types: { Mail: [{ name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  message: { contents: 'hello', amount: 5n }
};

/** A mock driver that reads no events. */
class NoEventsDriver extends MockBlockchainDriver {
  override readonly capabilities: readonly BlockchainCapability[] = [
    'contracts'
  ];
}

/** A mock driver of a network that does not tell the decimals of its currency. */
class NoDecimalsDriver extends MockBlockchainDriver {
  constructor(network: ConstructorParameters<typeof MockBlockchainDriver>[0]) {
    super(network);
    (this.network as { decimals?: number }).decimals = undefined;
  }
}

describe('BlockchainService', () => {
  let app: BlockchainApp;
  let service: BlockchainService;
  let driver: BlockchainDriver;

  /** Defines the service again, with a config and providers of its own. */
  const use = async (
    overrides: Record<string, unknown> = {},
    options: Parameters<typeof useBlockchain>[1] = {}
  ) => {
    app = useBlockchain(overrides, options);
    service = app.service;
    driver = await service.driver();
    return app;
  };

  /** Deploys a token with a balance of the wallet, and a vault contract. */
  const deploy = (chain = app.chain) => {
    chain.token(TOKEN, { name: 'Token', symbol: 'TKN', decimals: 6 });
    chain.setBalance(WALLET, 1_000_000_000n, TOKEN);
    let total = 5n;
    chain.contract(VAULT, {
      total: () => total,
      caller: (_args, { from }) => from,
      deposit: ([amount], context) => {
        if (amount === 0n) {
          throw new MockRevert('ZeroAmount', [amount]);
        }
        if (context.write) {
          total += amount as bigint;
          context.chain.emit(VAULT, 'Deposit', {
            from: context.from,
            amount
          });
        }
        return total;
      }
    });
    registerContract({ name: 'vault', abi: [], address: VAULT });
  };

  beforeEach(async () => {
    jest.spyOn(logger, 'debug').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
    await use();
  });

  afterEach(() => {
    removeContract();
    registerBlockchainDriver('noevents', undefined);
    registerBlockchainDriver('nodecimals', undefined);
    clearBlockchainOverrides();
    delete configOverrides.APP_ENV;
    jest.restoreAllMocks();
  });

  describe('onInit', () => {
    test('accepts the built-in network and wallet', async () => {
      await expect(service.onInit()).resolves.toBeUndefined();
    });

    test('lists the invalid networks, wallets and contracts', async () => {
      await use({
        BLOCKCHAIN_HEALTH_CHECK_NETWORKS: ['goerli'],
        BLOCKCHAIN_WALLETS: { empty: {} },
        BLOCKCHAIN_CONTRACTS: { usdc: { abi: 'erc20', addresses: ['x'] } }
      });

      const error = await service.onInit().catch((e) => e);

      expect(error).toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringMatching(/^Invalid blockchain config: .*; .*; /),
        details: {
          errors: [
            expect.stringContaining(
              "No blockchain network 'goerli' configured"
            ),
            expect.stringContaining(
              "The blockchain wallet 'empty' needs one of"
            ),
            expect.stringContaining(
              "Invalid address 'x' of the blockchain contract 'usdc'"
            )
          ]
        }
      });
    });

    test('checks the ABI, the addresses and the networks of the configured contracts', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: { other: { driver: 'mock' } },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
        BLOCKCHAIN_CONTRACTS: {
          usdc: { abi: 'erc20', address: TOKEN, addresses: [`other:${VAULT}`] }
        }
      });
      await expect(service.onInit()).resolves.toBeUndefined();

      await use({
        BLOCKCHAIN_CONTRACTS: {
          vault: { abi: './nope.json', address: VAULT },
          usdc: { abi: 'erc20', address: 'not-an-address' },
          dai: { abi: 'erc20', addresses: [`goerli:${TOKEN}`] }
        }
      });

      await expect(service.onInit()).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        details: {
          errors: [
            expect.stringMatching(
              /^Blockchain contract 'vault': The ABI '\.\/nope\.json' of the blockchain contract 'vault' is neither/
            ),
            expect.stringMatching(
              /^Blockchain contract 'usdc': Invalid address 'not-an-address'/
            ),
            expect.stringMatching(
              /^Blockchain contract 'dai': No blockchain network 'goerli' configured/
            )
          ]
        }
      });
    });

    test('refuses a limit of a wallet that is no decimal number', async () => {
      await use({
        BLOCKCHAIN_WALLETS: {
          mock: { privateKey: MOCK_WALLET_KEY, maxAmount: '0,5' }
        }
      });

      await expect(service.onInit()).rejects.toMatchObject({
        details: {
          errors: [
            expect.stringContaining(
              "The limit '0,5' of blockchain.wallets.mock.maxAmount"
            )
          ]
        }
      });
    });

    test('refuses the transaction handlers without the stored transactions', async () => {
      const error =
        'The handlers of onBlockchainTransaction need the @appweaver/data module and blockchain.transactions.enabled (BLOCKCHAIN_TRANSACTIONS_ENABLED)';
      onBlockchainTransaction(jest.fn());
      await expect(service.onInit()).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        details: { errors: [error] }
      });

      await use({ BLOCKCHAIN_TRANSACTIONS_ENABLED: false }, { database: true });
      onBlockchainTransaction(jest.fn());
      await expect(service.onInit()).rejects.toMatchObject({
        details: { errors: [error] }
      });

      await use({}, { database: true });
      onBlockchainTransaction(jest.fn());
      await expect(service.onInit()).resolves.toBeUndefined();
    });

    test('refuses the contract listeners without the stored events', async () => {
      const listen = () => {
        onContractEvent({ name: 'deposits', contract: 'vault' }, jest.fn());
        onContractEvent({ name: 'transfers', contract: 'vault' }, jest.fn());
      };
      listen();
      await expect(service.onInit()).rejects.toMatchObject({
        details: {
          errors: [
            'The contract event listeners (deposits, transfers) need the @appweaver/data module and blockchain.events.enabled (BLOCKCHAIN_EVENTS_ENABLED)'
          ]
        }
      });

      await use({ BLOCKCHAIN_EVENTS_ENABLED: false }, { database: true });
      listen();
      await expect(service.onInit()).rejects.toMatchObject({
        details: { errors: [expect.stringContaining('(deposits, transfers)')] }
      });
    });

    test('checks the contract and the network of each listener', async () => {
      registerBlockchainDriver('noevents', NoEventsDriver);
      await use(
        {
          BLOCKCHAIN_NETWORKS: { plain: { driver: 'noevents' } },
          BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
        },
        { database: true }
      );
      deploy();
      onContractEvent({ name: 'deposits', contract: 'vault' }, jest.fn());
      await expect(service.onInit()).resolves.toBeUndefined();

      onContractEvent({ name: 'unknown', contract: 'missing' }, jest.fn());
      onContractEvent(
        { name: 'elsewhere', contract: 'vault', network: 'goerli' },
        jest.fn()
      );
      onContractEvent(
        { name: 'plain', contract: 'vault', network: 'plain' },
        jest.fn()
      );

      await expect(service.onInit()).rejects.toMatchObject({
        details: {
          errors: [
            expect.stringMatching(
              /^Contract event listener 'unknown': No blockchain contract 'missing' defined/
            ),
            expect.stringMatching(
              /^Contract event listener 'elsewhere': No blockchain network 'goerli' configured/
            ),
            "The 'plain' network of the contract event listener 'plain' does not support events"
          ]
        }
      });
    });
  });

  describe('checkHealth', () => {
    test('succeeds without a network to check, and with the ones answering', async () => {
      expect(await service.checkHealth()).toEqual({ success: true });

      await use({ BLOCKCHAIN_HEALTH_CHECK_NETWORKS: ['mock'] });
      expect(await service.checkHealth()).toEqual({ success: true });
    });

    test('fails with the first network that does not answer', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: { other: { driver: 'mock' } },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock',
        BLOCKCHAIN_HEALTH_CHECK_NETWORKS: ['mock', 'other']
      });
      const other = await service.driver('other');
      const checkHealth = jest
        .spyOn(other, 'checkHealth')
        .mockResolvedValue({ success: false, message: 'node down' });

      expect(await service.checkHealth()).toEqual({
        success: false,
        message: 'other: node down'
      });

      checkHealth.mockResolvedValue({ success: false });
      expect(await service.checkHealth()).toEqual({
        success: false,
        message: 'other: failed'
      });
    });
  });

  describe('checkHealthConfig', () => {
    test('names the health check', () => {
      expect(service.checkHealthConfig()).toEqual({ name: 'blockchain' });
    });
  });

  describe('networks', () => {
    test('lists the networks', async () => {
      expect(service.networks()).toEqual(['mock']);

      await use({
        BLOCKCHAIN_NETWORKS: { sepolia: {} },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
      });
      expect(service.networks()).toEqual(['sepolia', 'mock']);
    });
  });

  describe('network', () => {
    test('returns a network completed by its driver', async () => {
      expect(await service.network()).toMatchObject({
        name: 'mock',
        driver: 'mock',
        chainId: 1337,
        currency: 'ETH',
        decimals: 18,
        confirmations: 3
      });
      expect((await service.network('mock')).name).toBe('mock');
    });

    test('throws for an unknown network', async () => {
      await expect(service.network('goerli')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_NETWORK_UNKNOWN'
      });
    });
  });

  describe('driver', () => {
    test('returns the driver of a network', async () => {
      expect(driver).toBeInstanceOf(MockBlockchainDriver);
      expect(await service.driver('mock')).toBe(driver);
    });
  });

  describe('wallets', () => {
    test('lists the wallets', async () => {
      expect(service.wallets()).toEqual([MOCK_WALLET]);

      await use({ BLOCKCHAIN_WALLETS: { treasury: { privateKey: KEY } } });
      expect(service.wallets()).toEqual(['treasury', 'mock']);
    });
  });

  describe('getAddress', () => {
    test('returns the address of the default wallet and of a named one', async () => {
      await use({
        BLOCKCHAIN_WALLETS: { treasury: { privateKey: KEY } },
        BLOCKCHAIN_DEFAULT_WALLET: 'mock'
      });

      expect(await service.getAddress()).toBe(WALLET);
      expect(
        await service.getAddress({ wallet: 'treasury', network: 'mock' })
      ).toBe(mockAddress(KEY));
    });

    test('throws for an unknown wallet', async () => {
      await expect(
        service.getAddress({ wallet: 'payouts' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_WALLET_UNKNOWN' });
    });
  });

  describe('generateWallet', () => {
    test('generates a new key each time', async () => {
      const one = await service.generateWallet();
      const two = await service.generateWallet({ network: 'mock' });

      expect(await service.isAddress(one.address)).toBe(true);
      expect(one.privateKey).toMatch(/^0x[0-9a-f]{64}$/);
      expect(one.mnemonic.split(' ')).toHaveLength(12);
      expect(two.address).not.toBe(one.address);
    });
  });

  describe('isAddress', () => {
    test('tells an address of the network', async () => {
      expect(await service.isAddress(RECEIVER)).toBe(true);
      expect(await service.isAddress('receiver', { network: 'mock' })).toBe(
        false
      );
    });
  });

  describe('normalizeAddress', () => {
    test('returns the address in the form of its network', async () => {
      expect(
        await service.normalizeAddress(
          RECEIVER.toUpperCase().replace('0X', '0x')
        )
      ).toBe(RECEIVER);
    });

    test('throws for a value that is not an address', async () => {
      await expect(
        service.normalizeAddress('0x12', { network: 'mock' })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_ADDRESS_INVALID',
        details: { address: '0x12', network: 'mock' }
      });
    });
  });

  describe('explorerUrl', () => {
    test('links an address and a transaction on the explorer of the network', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: {
          mock: { driver: 'mock', explorerUrl: 'https://scan.test/' },
          other: { driver: 'mock', explorerUrl: 'https://other.test' }
        },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
      });
      const hash = `0x${'ab'.repeat(32)}`;

      expect(await service.explorerUrl(RECEIVER)).toBe(
        `https://scan.test/address/${RECEIVER}`
      );
      expect(await service.explorerUrl(hash, { network: 'other' })).toBe(
        `https://other.test/tx/${hash}`
      );
    });

    test('returns nothing for a network without an explorer', async () => {
      expect(await service.explorerUrl(RECEIVER)).toBeUndefined();
    });
  });

  describe('getBlockNumber', () => {
    test('reads the number of the latest block', async () => {
      expect(await service.getBlockNumber()).toBe(0n);

      app.chain.mine(3);

      expect(await service.getBlockNumber({ network: 'mock' })).toBe(3n);
    });
  });

  describe('getBlock', () => {
    test('reads the latest block, or one by its number', async () => {
      app.chain.mine(2);

      expect(await service.getBlock()).toEqual(app.chain.head());
      expect(await service.getBlock(1n, { network: 'mock' })).toMatchObject({
        number: 1n,
        parentHash: app.chain.block(0n)!.hash
      });
      expect(await service.getBlock('earliest')).toMatchObject({ number: 0n });
    });

    test('returns null for a block that does not exist', async () => {
      expect(await service.getBlock(99n)).toBeNull();
    });
  });

  describe('getBalance', () => {
    beforeEach(() => deploy());

    test('reads the balance of the wallet and of an address', async () => {
      app.chain.setBalance(RECEIVER, 7n);

      expect(await service.getBalance()).toBe(1000n * ONE);
      expect(
        await service.getBalance(RECEIVER.toUpperCase().replace('0X', '0x'))
      ).toBe(7n);
      expect(await service.getBalance(undefined, { wallet: 'mock' })).toBe(
        1000n * ONE
      );
    });

    test('reads the balance of a token, by its address or the name of its contract', async () => {
      registerContract({ name: 'tkn', abi: 'erc20', address: TOKEN });
      const getBalance = jest.spyOn(driver, 'getBalance');

      expect(await service.getBalance(undefined, { token: TOKEN })).toBe(
        1_000_000_000n
      );
      expect(
        await service.getBalance(RECEIVER, { token: 'tkn', block: 'latest' })
      ).toBe(0n);
      expect(getBalance).toHaveBeenLastCalledWith(RECEIVER, {
        token: TOKEN,
        block: 'latest'
      });
    });

    test('throws for an invalid address or an unknown token', async () => {
      await expect(service.getBalance('nobody')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_ADDRESS_INVALID'
      });
      await expect(
        service.getBalance(RECEIVER, { token: 'usdc' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_CONTRACT_UNKNOWN' });
    });
  });

  describe('getToken', () => {
    beforeEach(() => deploy());

    test('reads a token once, by its address or the name of its contract', async () => {
      registerContract({ name: 'tkn', abi: 'erc20', address: TOKEN });
      const getToken = jest.spyOn(driver, 'getToken');

      const token = await service.getToken(TOKEN);

      expect(token).toEqual({
        address: TOKEN,
        name: 'Token',
        symbol: 'TKN',
        decimals: 6
      });
      expect(await service.getToken('tkn', { network: 'mock' })).toBe(token);
      expect(getToken).toHaveBeenCalledTimes(1);
    });

    test('reads a token again after a failure', async () => {
      await expect(service.getToken(VAULT)).rejects.toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_INVALID'
      });

      app.chain.token(VAULT, { symbol: 'VLT' });

      expect((await service.getToken(VAULT)).symbol).toBe('VLT');
    });
  });

  describe('getTransaction', () => {
    test('reads a transaction and its state', async () => {
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });
      app.chain.mine();

      expect(await service.getTransaction(hash)).toMatchObject({
        hash,
        from: WALLET,
        to: RECEIVER,
        value: 5n,
        nonce: 0,
        status: 'success',
        confirmations: 2,
        blockNumber: 1n,
        fee: GAS
      });
    });

    test('returns null for a transaction no node knows', async () => {
      expect(
        await service.getTransaction('0xmissing', { network: 'mock' })
      ).toBeNull();
    });
  });

  describe('getSentTransaction', () => {
    test('returns the record of a sent transaction', async () => {
      await use({}, { database: true });
      const sent = await service.transfer(
        { to: RECEIVER, value: 5n },
        { reference: 'payout', metadata: { order: 7 } }
      );

      expect(await service.getSentTransaction(sent.id!)).toMatchObject({
        id: sent.id,
        hash: sent.hash,
        status: 'submitted',
        reference: 'payout',
        metadata: { order: 7 }
      });
    });

    test('rejects an unknown ID', async () => {
      await use({}, { database: true });

      await expect(service.getSentTransaction('missing')).rejects.toMatchObject(
        { code: 'BLOCKCHAIN_TRANSACTION_NOT_FOUND', details: { id: 'missing' } }
      );
    });

    test('rejects without the transactions stored', async () => {
      await expect(service.getSentTransaction('any')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_TRANSACTION_NOT_FOUND'
      });
    });
  });

  describe('waitForTransaction', () => {
    beforeEach(async () => {
      await use({
        BLOCKCHAIN_NETWORKS: {
          mock: { driver: 'mock', pollingInterval: 5 },
          other: { driver: 'mock', pollingInterval: 5, confirmations: 0 }
        },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
      });
    });

    test('returns a transaction with its confirmations on top of its block', async () => {
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });

      // In a block, with no block on top
      expect(
        await service.waitForTransaction(hash, { confirmations: 0 })
      ).toMatchObject({ hash, status: 'success', confirmations: 1 });
      await expect(
        service.waitForTransaction(hash, { confirmations: 1, timeout: 20 })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_TRANSACTION_TIMEOUT' });

      app.chain.mine();

      expect(
        await service.waitForTransaction(hash, { confirmations: 1 })
      ).toMatchObject({ hash, status: 'success', confirmations: 2 });
    });

    test('waits for the confirmations of the network', async () => {
      app.chain.autoMine = false;
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });
      const getTransaction = jest.spyOn(driver, 'getTransaction');
      const mining = setInterval(() => app.chain.mine(), 10);

      try {
        expect(
          await service.waitForTransaction(hash, { network: 'mock' })
        ).toMatchObject({ status: 'success' });
        expect(
          (await service.getTransaction(hash))!.confirmations
        ).toBeGreaterThan(3);
      } finally {
        clearInterval(mining);
      }
      expect(getTransaction.mock.calls.length).toBeGreaterThan(1);
    });

    test('waits for a sent transaction on its network', async () => {
      mockChain('other').setBalance(WALLET, ONE);
      const sent = await service.transfer(
        { to: RECEIVER, value: 5n },
        { network: 'other' }
      );

      expect(await service.waitForTransaction(sent)).toMatchObject({
        hash: sent.hash,
        status: 'success',
        confirmations: 1
      });
      // The network of the options comes first
      await expect(
        service.waitForTransaction(sent, { network: 'mock', timeout: 10 })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_TRANSACTION_TIMEOUT',
        details: { network: 'mock', hash: sent.hash }
      });
    });

    test('waits for a transaction the node does not know yet', async () => {
      const getTransaction = jest.spyOn(driver, 'getTransaction');
      getTransaction.mockResolvedValueOnce(null);
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });

      expect(
        await service.waitForTransaction(hash, { confirmations: 0 })
      ).toMatchObject({ hash });
      expect(getTransaction).toHaveBeenCalledTimes(2);
    });

    test('throws for a reverted transaction, once it is final', async () => {
      app.chain.revertNext();
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });

      // Its block may still be replaced by one it succeeds in
      await expect(
        service.waitForTransaction(hash, { confirmations: 1, timeout: 20 })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_TRANSACTION_TIMEOUT' });

      app.chain.mine();

      await expect(
        service.waitForTransaction(hash, { confirmations: 1 })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_TRANSACTION_FAILED',
        details: { network: 'mock', hash, status: 'failed' }
      });
    });

    test('throws when the transaction is not final in time', async () => {
      app.chain.autoMine = false;
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });

      await expect(
        service.waitForTransaction(hash, { timeout: 30 })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_TRANSACTION_TIMEOUT',
        message: expect.stringContaining('within 30 ms'),
        details: { network: 'mock', hash, timeout: 30 }
      });
    });

    test('waits its whole timeout with a longer polling interval', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: {
          mock: { driver: 'mock', pollingInterval: 60_000 }
        }
      });
      app.chain.autoMine = false;
      const { hash } = await service.transfer({ to: RECEIVER, value: 5n });
      const getTransaction = jest.spyOn(driver, 'getTransaction');
      setTimeout(() => app.chain.mine(), 10);

      expect(
        await service.waitForTransaction(hash, {
          confirmations: 0,
          timeout: 60
        })
      ).toMatchObject({ hash, status: 'success' });
      expect(getTransaction).toHaveBeenCalledTimes(2);
    });

    test('waits no longer than the timeout of the config by default', async () => {
      configOverrides.BLOCKCHAIN_WAIT_TIMEOUT = 20;

      await expect(
        service.waitForTransaction('0xmissing')
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_TRANSACTION_TIMEOUT',
        details: { timeout: 20 }
      });
    });
  });

  describe('estimateFee', () => {
    test('estimates the fee of a transfer of the wallet', async () => {
      deploy();
      const estimateFee = jest.spyOn(driver, 'estimateFee');

      expect(
        await service.estimateFee({ to: RECEIVER, amount: '0.5' })
      ).toEqual({ gas: GAS, gasPrice: 1n, fee: GAS });
      expect(estimateFee).toHaveBeenLastCalledWith(WALLET, {
        to: RECEIVER,
        value: ONE / 2n,
        token: undefined
      });

      await service.estimateFee(
        { to: RECEIVER, amount: '2.5', token: TOKEN },
        { wallet: 'mock', network: 'mock' }
      );
      expect(estimateFee).toHaveBeenLastCalledWith(WALLET, {
        to: RECEIVER,
        value: 2_500_000n,
        token: TOKEN
      });
    });
  });

  describe('transfer', () => {
    beforeEach(() => deploy());

    test('sends the native currency in base units', async () => {
      const sent = await service.transfer({ to: RECEIVER, value: 5n });

      expect(sent).toEqual({
        hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        network: 'mock',
        from: WALLET,
        nonce: 0,
        id: undefined
      });
      expect(app.chain.balance(RECEIVER)).toBe(5n);
      expect(app.chain.balance(WALLET)).toBe(1000n * ONE - 5n - GAS);
    });

    test('sends an amount in whole units, with the decimals of the network', async () => {
      await service.transfer({ to: RECEIVER, amount: '1.5' });
      expect(app.chain.balance(RECEIVER)).toBe(15n * 10n ** 17n);

      await use({
        BLOCKCHAIN_NETWORKS: { mock: { driver: 'mock', decimals: 2 } }
      });
      await service.transfer({ to: RECEIVER, amount: '1.5' });
      expect(app.chain.balance(RECEIVER)).toBe(150n);
    });

    test('sends a token, its amount in the decimals of the token', async () => {
      registerContract({ name: 'tkn', abi: 'erc20', address: TOKEN });

      await service.transfer({ to: RECEIVER, value: 10n, token: TOKEN });
      await service.transfer({ to: RECEIVER, amount: '2.5', token: 'tkn' });

      expect(app.chain.balance(RECEIVER, TOKEN)).toBe(2_500_010n);
      expect(app.chain.balance(RECEIVER)).toBe(0n);
    });

    test('gives the transactions of a wallet the nonces in their order', async () => {
      const sent = await Promise.all([
        service.transfer({ to: RECEIVER, value: 1n }),
        service.transfer({ to: RECEIVER, value: 2n }),
        service.transfer({ to: RECEIVER, value: 3n })
      ]);

      expect(sent.map(({ nonce }) => nonce)).toEqual([0, 1, 2]);
      expect(app.chain.nonce(WALLET)).toBe(3);
    });

    test('sends from another wallet, with the fees of the call', async () => {
      await use({
        BLOCKCHAIN_WALLETS: { treasury: { privateKey: KEY } },
        BLOCKCHAIN_DEFAULT_WALLET: 'mock'
      });
      app.chain.setBalance(mockAddress(KEY), ONE);
      const signTransaction = jest.spyOn(driver, 'signTransaction');

      const sent = await service.transfer(
        { to: RECEIVER, value: 5n },
        {
          wallet: 'treasury',
          network: 'mock',
          gas: 50_000n,
          maxFeePerGas: 9n,
          maxPriorityFeePerGas: 1n
        }
      );

      expect(sent.from).toBe(mockAddress(KEY));
      expect(signTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ address: mockAddress(KEY) }),
        {
          gas: 50_000n,
          maxFeePerGas: 9n,
          maxPriorityFeePerGas: 1n,
          to: RECEIVER,
          value: 5n,
          token: undefined,
          nonce: 0
        }
      );
    });

    test('takes either a value or an amount', async () => {
      // What the types refuse, a request may still hold
      await expect(
        service.transfer({ to: RECEIVER } as TransferInput)
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_AMOUNT_INVALID',
        details: { amount: '' }
      });
      await expect(
        service.transfer({
          to: RECEIVER,
          value: 1n,
          amount: '2'
        } as unknown as TransferInput)
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_AMOUNT_INVALID',
        details: { amount: '2' }
      });
      await expect(
        service.transfer({ to: RECEIVER, value: -1n })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_AMOUNT_INVALID',
        details: { amount: '-1' }
      });
      await expect(
        service.transfer({ to: RECEIVER, amount: '0.0000001', token: TOKEN })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_AMOUNT_INVALID' });
      expect(app.chain.nonce(WALLET)).toBe(0);
    });

    test('throws for an invalid receiver, an unknown wallet or network', async () => {
      await expect(
        service.transfer({ to: 'nobody', value: 1n })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_ADDRESS_INVALID' });
      await expect(
        service.transfer({ to: RECEIVER, value: 1n }, { wallet: 'payouts' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_WALLET_UNKNOWN' });
      await expect(
        service.transfer({ to: RECEIVER, value: 1n }, { network: 'goerli' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_NETWORK_UNKNOWN' });
    });

    test('throws for a wallet that cannot pay, its nonce used by the next transaction', async () => {
      await expect(
        service.transfer({ to: RECEIVER, value: 1000n * ONE })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' });

      expect((await service.transfer({ to: RECEIVER, value: 1n })).nonce).toBe(
        0
      );
    });

    test('sends with a nonce the call sets, the next one counted by the network', async () => {
      const first = await service.transfer(
        { to: RECEIVER, value: 1n },
        { nonce: 0 }
      );
      const second = await service.transfer({ to: RECEIVER, value: 2n });

      expect([first.nonce, second.nonce]).toEqual([0, 1]);
      await expect(
        service.transfer({ to: RECEIVER, value: 1n }, { nonce: 7 })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_REQUEST_FAILED',
        message: expect.stringContaining('Nonce too high')
      });
      expect((await service.transfer({ to: RECEIVER, value: 3n })).nonce).toBe(
        2
      );
    });

    test('returns a transfer no node answered the broadcast of as sent', async () => {
      const unavailable = new BlockchainError(
        ErrorCode.BlockchainNetworkUnavailable,
        'No node answered',
        { network: 'mock' }
      );
      app.chain.failNext(unavailable);

      const sent = await service.transfer({ to: RECEIVER, value: 5n });

      expect(sent).toMatchObject({ network: 'mock', nonce: 0, id: undefined });
      expect(app.chain.transaction(sent.hash)).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        {
          err: unavailable,
          network: 'mock',
          hash: sent.hash,
          from: WALLET,
          nonce: 0
        },
        'No node answered the broadcast of a blockchain transaction, which may be sent'
      );
      // Signed and kept: sending it again reaches the chain
      await driver.broadcastTransaction({ hash: sent.hash, raw: sent.hash });
      expect(app.chain.balance(RECEIVER)).toBe(5n);
    });

    test('refuses more of the native currency than the limit of the wallet', async () => {
      await use({
        BLOCKCHAIN_WALLETS: {
          mock: { privateKey: MOCK_WALLET_KEY, maxAmount: '1.5' }
        }
      });
      deploy();

      await expect(
        service.transfer({ to: RECEIVER, amount: '1.6' })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_LIMIT_EXCEEDED',
        message:
          "The transaction sends 1.6, more than the limit of 1.5 of the 'mock' wallet",
        details: { wallet: 'mock', amount: '1.6', limit: '1.5' }
      });
      expect(app.chain.balance(RECEIVER)).toBe(0n);

      await service.transfer({ to: RECEIVER, amount: '1.5' });
      // A token is not the native currency
      await service.transfer({ to: RECEIVER, amount: '100', token: TOKEN });
      expect(app.chain.balance(RECEIVER)).toBe(15n * 10n ** 17n);
      expect(app.chain.balance(RECEIVER, TOKEN)).toBe(100_000_000n);
    });

    test('checks the limit in the decimals of the network', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: { mock: { driver: 'mock', decimals: 2 } },
        BLOCKCHAIN_WALLETS: {
          mock: { privateKey: MOCK_WALLET_KEY, maxAmount: '1' }
        }
      });

      await expect(
        service.transfer({ to: RECEIVER, value: 101n })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_LIMIT_EXCEEDED',
        details: { amount: '1.01', limit: '1' }
      });
      await expect(
        service.transfer({ to: RECEIVER, value: 100n })
      ).resolves.toMatchObject({ nonce: 0 });
    });
  });

  describe('transfer on a network telling no decimals', () => {
    test('takes the amounts and the limit of the wallet with 18 decimals', async () => {
      registerBlockchainDriver('nodecimals', NoDecimalsDriver);
      await use({
        BLOCKCHAIN_NETWORKS: { mock: { driver: 'nodecimals' } },
        BLOCKCHAIN_WALLETS: {
          mock: { privateKey: MOCK_WALLET_KEY, maxAmount: '2' }
        }
      });

      await service.transfer({ to: RECEIVER, amount: '1.5' });

      expect(app.chain.balance(RECEIVER)).toBe(15n * 10n ** 17n);
      await expect(
        service.transfer({ to: RECEIVER, amount: '2.5' })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_LIMIT_EXCEEDED',
        details: { amount: '2.5', limit: '2' }
      });
    });
  });

  describe('sendTransaction', () => {
    test('sends a transaction with raw data', async () => {
      const signTransaction = jest.spyOn(driver, 'signTransaction');

      const sent = await service.sendTransaction(
        { to: RECEIVER, data: '0xabcdef' },
        { gas: 30_000n }
      );

      expect(sent).toMatchObject({ network: 'mock', from: WALLET, nonce: 0 });
      expect(signTransaction).toHaveBeenCalledWith(expect.anything(), {
        gas: 30_000n,
        maxFeePerGas: undefined,
        maxPriorityFeePerGas: undefined,
        to: RECEIVER,
        value: 0n,
        data: '0xabcdef',
        nonce: 0
      });
    });

    test('sends a value with a nonce the call sets', async () => {
      await service.transfer({ to: RECEIVER, value: 1n });

      const sent = await service.sendTransaction(
        { to: RECEIVER, value: 4n },
        { nonce: 1 }
      );

      expect(sent.nonce).toBe(1);
      expect(app.chain.balance(RECEIVER)).toBe(5n);
    });

    test('throws for an invalid receiver', async () => {
      await expect(
        service.sendTransaction({ to: 'nobody' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_ADDRESS_INVALID' });
    });

    test('checks the value against the limit of the wallet', async () => {
      await use({
        BLOCKCHAIN_WALLETS: {
          mock: { privateKey: MOCK_WALLET_KEY, maxAmount: '1' }
        }
      });

      await expect(
        service.sendTransaction({ to: RECEIVER, value: ONE + 1n })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_LIMIT_EXCEEDED' });
    });
  });

  describe('contract', () => {
    test('returns a contract by its name', async () => {
      deploy();

      const vault = service.contract('vault');

      expect(vault).toBeInstanceOf(BlockchainContract);
      expect(await vault.read('total')).toBe(5n);
    });
  });

  describe('contractAddress', () => {
    test('returns the address of a contract on a network', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: { other: { driver: 'mock' } },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
      });
      registerContract({
        name: 'vault',
        abi: [],
        address: VAULT,
        addresses: { other: TOKEN }
      });

      expect(await service.contractAddress('vault')).toBe(VAULT);
      expect(await service.contractAddress('vault', { network: 'other' })).toBe(
        TOKEN
      );
      expect(
        await service.contractAddress({ abi: 'erc20', address: RECEIVER })
      ).toBe(RECEIVER);
    });

    test('throws for an unknown contract', async () => {
      await expect(service.contractAddress('vault')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_UNKNOWN'
      });
    });
  });

  describe('readContract', () => {
    beforeEach(() => deploy());

    test('reads a function of a contract', async () => {
      const readContract = jest.spyOn(driver, 'readContract');

      expect(
        await service.readContract<bigint>({
          contract: 'vault',
          function: 'total'
        })
      ).toBe(5n);
      expect(
        await service.readContract(
          {
            contract: { abi: 'erc20', address: TOKEN },
            function: 'balanceOf',
            args: [WALLET],
            block: 'latest',
            from: RECEIVER
          },
          { network: 'mock' }
        )
      ).toBe(1_000_000_000n);
      expect(readContract).toHaveBeenLastCalledWith({
        address: TOKEN,
        abi: [],
        function: 'balanceOf',
        args: [WALLET],
        block: 'latest',
        from: RECEIVER
      });
    });

    test('throws for an unknown contract or function', async () => {
      await expect(
        service.readContract({ contract: 'missing', function: 'total' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_CONTRACT_UNKNOWN' });
      await expect(
        service.readContract({ contract: 'vault', function: 'missing' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_REQUEST_INVALID' });
    });
  });

  describe('simulateContract', () => {
    beforeEach(() => deploy());

    test('runs a write from the wallet without sending it', async () => {
      expect(
        await service.simulateContract({
          contract: 'vault',
          function: 'caller'
        })
      ).toBe(WALLET);
      expect(
        await service.simulateContract(
          { contract: 'vault', function: 'caller', from: RECEIVER, value: 1n },
          { wallet: 'mock', network: 'mock' }
        )
      ).toBe(RECEIVER);
      expect(
        await service.simulateContract({
          contract: 'vault',
          function: 'deposit',
          args: [2n]
        })
      ).toBe(5n);
      expect(app.chain.nonce(WALLET)).toBe(0);
    });

    test('throws the revert of the call', async () => {
      await expect(
        service.simulateContract({
          contract: 'vault',
          function: 'deposit',
          args: [0n]
        })
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        details: { contract: VAULT, function: 'deposit', reason: 'ZeroAmount' }
      });
    });
  });

  describe('estimateContractFee', () => {
    test('estimates the fee of a write of the wallet', async () => {
      deploy();
      const estimate = jest.spyOn(driver, 'estimateContractFee');

      expect(
        await service.estimateContractFee(
          { contract: 'vault', function: 'deposit', args: [2n], value: 3n },
          { wallet: 'mock' }
        )
      ).toEqual({ gas: GAS, gasPrice: 1n, fee: GAS });
      expect(estimate).toHaveBeenCalledWith(WALLET, {
        name: 'vault',
        address: VAULT,
        abi: [],
        function: 'deposit',
        args: [2n],
        value: 3n
      });
      expect(
        await service.estimateContractFee({
          contract: 'vault',
          function: 'deposit'
        })
      ).toHaveProperty('gas');
    });
  });

  describe('writeContract', () => {
    beforeEach(() => deploy());

    test('sends a transaction calling a function', async () => {
      const signContractWrite = jest.spyOn(driver, 'signContractWrite');

      const sent = await service.writeContract(
        { contract: 'vault', function: 'deposit', args: [2n], value: 10n },
        { gas: 90_000n }
      );

      expect(sent).toMatchObject({ network: 'mock', from: WALLET, nonce: 0 });
      expect(
        await service.readContract({ contract: 'vault', function: 'total' })
      ).toBe(7n);
      expect(app.chain.balance(VAULT)).toBe(10n);
      expect(signContractWrite).toHaveBeenCalledWith(expect.anything(), {
        gas: 90_000n,
        maxFeePerGas: undefined,
        maxPriorityFeePerGas: undefined,
        address: VAULT,
        abi: [],
        function: 'deposit',
        args: [2n],
        value: 10n,
        nonce: 0
      });
    });

    test('throws the revert of the call, sending nothing', async () => {
      await expect(
        service.writeContract({
          contract: 'vault',
          function: 'deposit',
          args: [0n]
        })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_CONTRACT_REVERTED' });
      expect(app.chain.nonce(WALLET)).toBe(0);
    });

    test('sends with a nonce the call sets', async () => {
      await service.transfer({ to: RECEIVER, value: 1n });

      const sent = await service.writeContract(
        { contract: 'vault', function: 'deposit', args: [2n] },
        { nonce: 1 }
      );

      expect(sent.nonce).toBe(1);
      expect(app.chain.nonce(WALLET)).toBe(2);
    });

    test('throws for an unknown contract', async () => {
      await expect(
        service.writeContract({ contract: 'missing', function: 'deposit' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_CONTRACT_UNKNOWN' });
    });

    test('checks the value against the limit of the wallet', async () => {
      await use({
        BLOCKCHAIN_WALLETS: {
          mock: { privateKey: MOCK_WALLET_KEY, maxAmount: '1' }
        }
      });
      deploy();

      await expect(
        service.writeContract({
          contract: 'vault',
          function: 'deposit',
          args: [1n],
          value: 2n * ONE
        })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_LIMIT_EXCEEDED' });
      await expect(
        service.writeContract({
          contract: 'vault',
          function: 'deposit',
          args: [1n]
        })
      ).resolves.toMatchObject({ nonce: 0 });
    });
  });

  describe('getEvents', () => {
    test('reads the events of a contract', async () => {
      deploy();
      await service.writeContract({
        contract: 'vault',
        function: 'deposit',
        args: [2n]
      });
      await service.writeContract({
        contract: 'vault',
        function: 'deposit',
        args: [3n]
      });

      const events = await service.getEvents({
        contract: 'vault',
        event: 'Deposit',
        fromBlock: 0n,
        toBlock: 'latest'
      });

      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        address: VAULT,
        event: 'Deposit',
        args: { from: WALLET, amount: 2n },
        blockNumber: 1n,
        logIndex: 0
      });
      expect(
        await service.getEvents(
          { contract: 'vault', filter: { amount: 3n }, fromBlock: 0n },
          { network: 'mock' }
        )
      ).toHaveLength(1);
    });
  });

  describe('signMessage', () => {
    test('signs a message with the key of a wallet', async () => {
      expect(await service.signMessage('hello')).toBe(
        mockSignature(WALLET, 'hello')
      );
      expect(
        await service.signMessage(new Uint8Array([1, 2]), {
          wallet: 'mock',
          network: 'mock'
        })
      ).toBe(mockSignature(WALLET, new Uint8Array([1, 2])));
    });
  });

  describe('verifyMessage', () => {
    test('tells whether a signature is the one of an address', async () => {
      const signature = await service.signMessage('hello');

      expect(
        await service.verifyMessage({
          address: WALLET,
          message: 'hello',
          signature
        })
      ).toBe(true);
      expect(
        await service.verifyMessage(
          { address: RECEIVER, message: 'hello', signature },
          { network: 'mock' }
        )
      ).toBe(false);
    });

    test('asks a smart contract wallet unless told not to', async () => {
      app.chain.contractWallet(VAULT, WALLET);
      const signed = {
        address: VAULT,
        message: 'hello',
        signature: mockSignature(WALLET, 'hello')
      };

      expect(await service.verifyMessage(signed)).toBe(true);
      expect(await service.verifyMessage(signed, { contracts: false })).toBe(
        false
      );
    });
  });

  describe('signTypedData', () => {
    test('signs a structured message with the key of a wallet', async () => {
      const signature = await service.signTypedData(typedData, {
        wallet: 'mock'
      });

      expect(signature).toMatch(/^0x[0-9a-f]+$/);
      expect(
        await service.signTypedData({
          ...typedData,
          message: { contents: 'other' }
        })
      ).not.toBe(signature);
    });
  });

  describe('verifyTypedData', () => {
    test('tells whether a signature is the one of an address', async () => {
      const signature = await service.signTypedData(typedData);

      expect(
        await service.verifyTypedData({ address: WALLET, typedData, signature })
      ).toBe(true);
      expect(
        await service.verifyTypedData(
          { address: RECEIVER, typedData, signature },
          { network: 'mock', contracts: false }
        )
      ).toBe(false);
    });
  });

  describe('resolveName', () => {
    test('resolves a name to its address', async () => {
      app.chain.name('alice.eth', RECEIVER);

      expect(await service.resolveName('alice.eth')).toBe(RECEIVER);
      expect(
        await service.resolveName('bob.eth', { network: 'mock' })
      ).toBeNull();
    });
  });

  describe('lookupAddress', () => {
    test('finds the name of an address', async () => {
      app.chain.name('alice.eth', RECEIVER);

      expect(
        await service.lookupAddress(RECEIVER.toUpperCase().replace('0X', '0x'))
      ).toBe('alice.eth');
      expect(
        await service.lookupAddress(WALLET, { network: 'mock' })
      ).toBeNull();
    });

    test('throws for a value that is not an address', async () => {
      await expect(service.lookupAddress('alice')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_ADDRESS_INVALID'
      });
    });
  });

  describe('findWalletUser', () => {
    test('finds no user without the linked wallets of a database', async () => {
      expect(await service.findWalletUser(RECEIVER)).toBeNull();
    });

    test('throws for a value that is not an address', async () => {
      await expect(service.findWalletUser('alice')).rejects.toMatchObject({
        code: 'BLOCKCHAIN_ADDRESS_INVALID'
      });
    });
  });

  describe('getLinkedWallets', () => {
    test('returns none without the linked wallets of a database', async () => {
      expect(await service.getLinkedWallets(1)).toEqual([]);
    });
  });

  describe('the records of the sent transactions', () => {
    const transactions = () => app.tables.BlockchainTransaction;

    beforeEach(async () => {
      await use({}, { database: true });
      deploy();
    });

    test('stores a signed transfer with its hash before it is sent', async () => {
      const broadcast = jest.spyOn(driver, 'broadcastTransaction');
      broadcast.mockImplementationOnce(async ({ hash }) => {
        expect(transactions().one()).toMatchObject({
          status: 'pending',
          nonce: 0,
          hash
        });
        expect(transactions().one()).not.toHaveProperty('submittedAt');
      });

      const sent = await service.transfer(
        { to: RECEIVER, value: 5n },
        { reference: 'payout', metadata: { payoutId: 'p1', amount: 5 } }
      );

      expect(broadcast).toHaveBeenCalledWith({
        hash: sent.hash,
        raw: expect.any(String)
      });
      expect(transactions().rows).toHaveLength(1);
      expect(transactions().one()).toMatchObject({
        id: sent.id,
        network: 'mock',
        wallet: 'mock',
        fromAddress: WALLET,
        toAddress: RECEIVER,
        value: '5',
        nonce: 0,
        status: 'submitted',
        hash: sent.hash,
        reference: 'payout',
        metadata: { payoutId: 'p1', amount: 5 },
        submittedAt: expect.any(Date)
      });
    });

    test('stores the token of a transfer and the function of a contract call', async () => {
      const transfer = await service.transfer({
        to: RECEIVER,
        amount: '2.5',
        token: TOKEN
      });
      const write = await service.writeContract({
        contract: 'vault',
        function: 'deposit',
        args: [2n],
        value: 3n
      });
      const raw = await service.sendTransaction({ to: RECEIVER });

      expect(transactions().one({ id: transfer.id })).toMatchObject({
        toAddress: RECEIVER,
        value: '2500000',
        token: TOKEN,
        hash: transfer.hash
      });
      expect(transactions().one({ id: write.id })).toMatchObject({
        toAddress: VAULT,
        value: '3',
        contract: VAULT,
        functionName: 'deposit',
        nonce: 1
      });
      expect(transactions().one({ id: raw.id })).toMatchObject({
        toAddress: RECEIVER,
        value: '0',
        nonce: 2
      });
      expect(transactions().one({ id: raw.id })).not.toHaveProperty('token');
    });

    test('marks a transaction a node refused as failed', async () => {
      app.chain.failNext(new Error('nonce too low'));

      await expect(
        service.transfer({ to: RECEIVER, value: 5n })
      ).rejects.toThrow('nonce too low');

      expect(transactions().one()).toMatchObject({
        status: 'failed',
        notifiedStatus: 'failed',
        hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        lastError: 'nonce too low',
        finalizedAt: expect.any(Date)
      });
      // Its nonce is the one of the next transaction
      expect((await service.transfer({ to: RECEIVER, value: 5n })).nonce).toBe(
        0
      );
    });

    test.each([
      ['a node refusing it with a blockchain error', 'BlockchainRequestFailed'],
      ['a wallet that cannot pay', 'BlockchainInsufficientFunds']
    ] as const)('marks a transaction of %s as failed', async (_name, code) => {
      const refused = new BlockchainError(ErrorCode[code], 'refused', {
        network: 'mock'
      });
      app.chain.failNext(refused);

      await expect(service.transfer({ to: RECEIVER, value: 5n })).rejects.toBe(
        refused
      );

      expect(transactions().one()).toMatchObject({
        status: 'failed',
        lastError: 'refused'
      });
    });

    test('keeps a transaction no node answered the broadcast of as pending', async () => {
      app.chain.failNext(
        new BlockchainError(
          ErrorCode.BlockchainNetworkUnavailable,
          'No node answered',
          { network: 'mock' }
        )
      );

      const sent = await service.transfer({ to: RECEIVER, value: 5n });

      expect(sent).toMatchObject({
        hash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
        nonce: 0,
        id: transactions().one()!.id
      });
      expect(transactions().one()).toMatchObject({
        status: 'pending',
        hash: sent.hash,
        lastError: 'No node answered'
      });
      expect(transactions().one()).not.toHaveProperty('finalizedAt');
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ network: 'mock', hash: sent.hash, nonce: 0 }),
        'No node answered the broadcast of a blockchain transaction, which may be sent'
      );
    });

    test('returns a transaction no node answered whose error cannot be stored', async () => {
      app.chain.failNext(
        new BlockchainError(
          ErrorCode.BlockchainNetworkUnavailable,
          'No node answered',
          { network: 'mock' }
        )
      );
      transactions().failures.updateMany = new Error('database down');

      const sent = await service.transfer({ to: RECEIVER, value: 5n });

      expect(transactions().one()).toMatchObject({
        id: sent.id,
        status: 'pending'
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ id: sent.id, hash: sent.hash }),
        'Storing the broadcast of a blockchain transaction failed'
      );
    });

    test('stores nothing for a transaction that cannot be signed', async () => {
      await expect(
        service.writeContract({
          contract: 'vault',
          function: 'deposit',
          args: [0n]
        })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_CONTRACT_REVERTED' });

      expect(transactions().rows).toEqual([]);
      expect(app.chain.nonce(WALLET)).toBe(0);
    });

    test('stores nothing for a transaction that is not sent', async () => {
      await expect(
        service.transfer({ to: RECEIVER, amount: '5000' }, { wallet: 'none' })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_WALLET_UNKNOWN' });
      await expect(
        service.transfer({ to: 'nobody', value: 1n })
      ).rejects.toMatchObject({ code: 'BLOCKCHAIN_ADDRESS_INVALID' });

      expect(transactions().rows).toEqual([]);
    });

    test('sends nothing when the record cannot be stored', async () => {
      transactions().failures.create = new Error('database down');

      await expect(
        service.transfer({ to: RECEIVER, value: 5n })
      ).rejects.toThrow('database down');

      expect(app.chain.nonce(WALLET)).toBe(0);
      expect((await service.transfer({ to: RECEIVER, value: 5n })).nonce).toBe(
        0
      );
    });

    test('returns a sent transaction whose broadcast cannot be stored', async () => {
      transactions().failures.updateMany = new Error('database down');

      const sent = await service.transfer({ to: RECEIVER, value: 5n });

      expect(app.chain.transaction(sent.hash)).toBeDefined();
      expect(transactions().one()).toMatchObject({
        id: sent.id,
        status: 'pending',
        hash: sent.hash
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ id: sent.id, hash: sent.hash }),
        'Storing the broadcast of a blockchain transaction failed'
      );
    });

    test('throws the error of the network when the rejection cannot be stored', async () => {
      app.chain.failNext(new Error('rejected'));
      transactions().failures.updateMany = new Error('database down');

      await expect(
        service.transfer({ to: RECEIVER, value: 5n })
      ).rejects.toThrow('rejected');

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ id: transactions().one()!.id }),
        'Storing the broadcast of a blockchain transaction failed'
      );
    });

    test('warns for a transaction sent inside a database transaction', async () => {
      const inTransaction = <T>(fn: () => Promise<T>) =>
        runInTransaction(
          { tx: {}, commitCallbacks: new Map(), rollbackCallbacks: [] },
          fn
        );

      await service.transfer({ to: RECEIVER, value: 1n });
      expect(logger.warn).not.toHaveBeenCalled();

      await inTransaction(() => service.transfer({ to: RECEIVER, value: 1n }));

      expect(logger.warn).toHaveBeenCalledWith(
        { network: 'mock', operation: 'transfer' },
        expect.stringContaining('sent inside a database transaction')
      );
    });

    test('stores nothing with the transactions turned off', async () => {
      await use({ BLOCKCHAIN_TRANSACTIONS_ENABLED: false }, { database: true });

      const sent = await runInTransaction(
        { tx: {}, commitCallbacks: new Map(), rollbackCallbacks: [] },
        () => service.transfer({ to: RECEIVER, value: 1n })
      );

      expect(sent.id).toBeUndefined();
      expect(transactions().rows).toEqual([]);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    test('stores nothing without a database', async () => {
      await use();

      const sent = await runInTransaction(
        { tx: {}, commitCallbacks: new Map(), rollbackCallbacks: [] },
        () => service.transfer({ to: RECEIVER, value: 1n })
      );

      expect(sent.id).toBeUndefined();
      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('the networks of a call', () => {
    test('keeps the state of each network apart', async () => {
      await use({
        BLOCKCHAIN_NETWORKS: { other: { driver: 'mock', chainId: 5 } },
        BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
      });
      mockChain('other').setBalance(WALLET, ONE);

      await service.transfer({ to: RECEIVER, value: 7n }, { network: 'other' });

      expect(await service.getBalance(RECEIVER, { network: 'other' })).toBe(7n);
      expect(await service.getBalance(RECEIVER)).toBe(0n);
      expect((await service.network('other')).chainId).toBe(5);
    });
  });
});
