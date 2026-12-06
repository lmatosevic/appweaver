import { configOverrides } from '@appweaver/common';
import { testBlockchainDriverContract } from '@appweaver/testing';
import {
  mockAddress,
  MockBlockchainDriver,
  mockChain,
  MockChain,
  MockRevert,
  mockSignature
} from '../../driver/mock-driver';
import { BlockchainNetwork, TypedData, WalletAccount } from '../../types';
import { MOCK_WALLET_KEY } from '../../wallet/wallet-registry';

const NETWORK: BlockchainNetwork = {
  name: 'mock',
  driver: 'mock',
  chain: 'mock',
  rpcUrls: [],
  confirmations: 1,
  pollingInterval: 1000,
  timeout: 1000,
  maxRetries: 0
};

const ALICE = mockAddress('alice');
const BOB = mockAddress('bob');
const TOKEN = mockAddress('token');
const CONTRACT = mockAddress('contract');
const GAS = 21000n;

const account = (address: string): WalletAccount => ({
  address,
  signer: undefined
});

testBlockchainDriverContract(
  'MockBlockchainDriver',
  () => new MockBlockchainDriver(NETWORK)
);

describe('MockChain', () => {
  let chain: MockChain;

  beforeEach(() => {
    chain = mockChain();
    chain.reset();
  });

  test('starts with a genesis block and the funded mock wallet', () => {
    expect(chain.head().number).toBe(0n);
    expect(chain.block(0n)).toEqual(chain.head());
    expect(chain.block(5n)).toBeNull();
    expect(chain.balance(mockAddress(MOCK_WALLET_KEY))).toBe(
      1000n * 10n ** 18n
    );
  });

  test('mines blocks chained by their hashes', () => {
    chain.mine(3);

    expect(chain.head().number).toBe(3n);
    expect(chain.block(3n)!.parentHash).toBe(chain.block(2n)!.hash);
    expect(chain.block(1n)!.hash).not.toBe(chain.block(2n)!.hash);
  });

  test('keeps the balances of the native currency and of a token by address', () => {
    chain.token(TOKEN);
    chain.setBalance(ALICE.toUpperCase().replace('0X', '0x'), 5n);
    chain.setBalance(ALICE, 7n, TOKEN);

    expect(chain.balance(ALICE)).toBe(5n);
    expect(chain.balance(ALICE, TOKEN)).toBe(7n);
    expect(chain.balance(BOB)).toBe(0n);
    expect(chain.balance(BOB, TOKEN)).toBe(0n);
  });

  test('rejects the balance of a token that is not deployed', () => {
    expect(() => chain.setBalance(ALICE, 1n, TOKEN)).toThrow(
      expect.objectContaining({ code: 'BLOCKCHAIN_REQUEST_INVALID' })
    );
    expect(() => chain.balance(ALICE, TOKEN)).toThrow('No mock token');
  });

  test('describes a token with its defaults', () => {
    chain.token(TOKEN);
    chain.token(CONTRACT, { name: 'Gold', symbol: 'GLD', decimals: 6 });

    expect(chain.tokenInfo(TOKEN)).toEqual({
      address: TOKEN,
      name: 'Mock Token',
      symbol: 'MOCK',
      decimals: 18
    });
    expect(chain.tokenInfo(CONTRACT)).toMatchObject({
      name: 'Gold',
      symbol: 'GLD',
      decimals: 6
    });
    expect(chain.tokenInfo(ALICE)).toBeUndefined();
  });

  describe('send', () => {
    beforeEach(() => chain.setBalance(ALICE, 100_000n));

    test('moves the value, takes the fee and mines the transaction', () => {
      const hash = chain.send(ALICE, BOB, 1000n, undefined);

      expect(chain.balance(ALICE)).toBe(100_000n - 1000n - GAS);
      expect(chain.balance(BOB)).toBe(1000n);
      expect(chain.nonce(ALICE)).toBe(1);
      expect(chain.transaction(hash)).toMatchObject({
        from: ALICE,
        to: BOB,
        value: 1000n,
        nonce: 0,
        failed: false,
        blockNumber: 1n
      });
    });

    test('keeps a transaction pending until a block is mined with autoMine off', () => {
      chain.autoMine = false;

      const hash = chain.send(ALICE, BOB, 1n, undefined);

      expect(chain.transaction(hash)!.blockNumber).toBeUndefined();
      chain.mine(2);
      expect(chain.transaction(hash)!.blockNumber).toBe(1n);
    });

    test('takes a given nonce, and refuses a used one', () => {
      chain.send(ALICE, BOB, 1n, 3);

      expect(chain.nonce(ALICE)).toBe(4);
      expect(() => chain.send(ALICE, BOB, 1n, 2)).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_REQUEST_FAILED',
          message: expect.stringContaining('Nonce too low')
        })
      );
    });

    test('refuses a transaction the sender cannot pay', () => {
      expect(() => chain.send(BOB, ALICE, 1n, undefined)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_INSUFFICIENT_FUNDS' })
      );
    });

    test('fails the next transaction with the given error, once', () => {
      chain.failNext(new Error('node down'));

      expect(() => chain.send(ALICE, BOB, 1n, undefined)).toThrow('node down');
      expect(chain.nonce(ALICE)).toBe(0);
      expect(chain.send(ALICE, BOB, 1n, undefined)).toMatch(/^0x/);
    });

    test('reverts the next transaction once it is mined, once', () => {
      chain.revertNext();

      const reverted = chain.send(ALICE, BOB, 1n, undefined);
      const next = chain.send(ALICE, BOB, 1n, undefined);

      expect(chain.transaction(reverted)!.failed).toBe(true);
      expect(chain.transaction(next)!.failed).toBe(false);
    });

    test('forgets a dropped transaction', () => {
      const hash = chain.send(ALICE, BOB, 1n, undefined);

      chain.drop(hash);

      expect(chain.transaction(hash)).toBeUndefined();
    });
  });

  describe('emit', () => {
    test('emits an event in a block of its own', () => {
      const first = chain.emit(CONTRACT.toUpperCase(), 'Paid', { amount: 1n });
      const second = chain.emit(CONTRACT, 'Paid');

      expect(first).toMatchObject({
        address: CONTRACT.toLowerCase(),
        event: 'Paid',
        args: { amount: 1n },
        blockNumber: 1n,
        blockHash: chain.block(1n)!.hash,
        logIndex: 0
      });
      expect(second).toMatchObject({ blockNumber: 2n, args: {} });
      expect(chain.events()).toEqual([first, second]);
    });

    test('numbers the events of a block with autoMine off', () => {
      chain.autoMine = false;

      const first = chain.emit(CONTRACT, 'Paid');
      const second = chain.emit(CONTRACT, 'Paid');

      expect(chain.head().number).toBe(0n);
      expect([first.logIndex, second.logIndex]).toEqual([0, 1]);
      expect(second.blockNumber).toBe(1n);
    });

    test('gives the event of a contract function the hash of its transaction', () => {
      chain.setBalance(ALICE, 100_000n);

      const hash = chain.send(ALICE, CONTRACT, 0n, undefined, () =>
        chain.emit(CONTRACT, 'Called')
      );

      expect(chain.events()[0].transactionHash).toBe(hash);
      expect(chain.events()[0].blockNumber).toBe(
        chain.transaction(hash)!.blockNumber
      );
    });
  });

  describe('call', () => {
    test('runs a function of a contract with its context', () => {
      const seen: unknown[] = [];
      chain.contract(CONTRACT, {
        double: ([value], context) => {
          seen.push(context);
          return BigInt(value as bigint) * 2n;
        }
      });

      const result = chain.call(
        { address: CONTRACT, abi: [], function: 'double', args: [21n] },
        { from: ALICE.toUpperCase(), write: false }
      );

      expect(result).toBe(42n);
      expect(seen).toEqual([
        {
          chain,
          address: CONTRACT,
          value: 0n,
          write: false,
          from: ALICE.toUpperCase().toLowerCase()
        }
      ]);
    });

    test('passes the value and no arguments', () => {
      chain.contract(CONTRACT, {
        deposit: (args, { value, from }) => ({ args, value, from })
      });

      expect(
        chain.call(
          { address: CONTRACT, abi: [], function: 'deposit', value: 5n },
          { write: true }
        )
      ).toEqual({ args: [], value: 5n, from: undefined });
    });

    test('rejects a function the contract has not', () => {
      chain.contract(CONTRACT, {});

      for (const address of [CONTRACT, ALICE]) {
        expect(() =>
          chain.call(
            { address, abi: [], function: 'missing' },
            { write: false }
          )
        ).toThrow(
          expect.objectContaining({
            code: 'BLOCKCHAIN_REQUEST_INVALID',
            details: expect.objectContaining({ reason: 'function' })
          })
        );
      }
    });

    test('tells a revert with its reason and arguments', () => {
      chain.contract(CONTRACT, {
        fail: () => {
          throw new MockRevert('Paused', [1n]);
        },
        crash: () => {
          throw new TypeError('bug');
        }
      });

      expect(() =>
        chain.call(
          { address: CONTRACT, abi: [], function: 'fail' },
          { write: false }
        )
      ).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_CONTRACT_REVERTED',
          details: {
            network: 'mock',
            contract: CONTRACT,
            function: 'fail',
            reason: 'Paused',
            args: [1n]
          }
        })
      );
      expect(() =>
        chain.call(
          { address: CONTRACT, abi: [], function: 'crash' },
          { write: false }
        )
      ).toThrow(TypeError);
    });

    test('answers the functions of ERC-20 for a token', () => {
      chain.token(TOKEN, { name: 'Gold', symbol: 'GLD', decimals: 6 });
      chain.setBalance(ALICE, 30n, TOKEN);
      chain.setBalance(BOB, 12n, TOKEN);
      const read = (name: string, args: unknown[] = []) =>
        chain.call(
          { address: TOKEN, abi: [], function: name, args },
          { from: ALICE, write: false }
        );

      expect(read('name')).toBe('Gold');
      expect(read('symbol')).toBe('GLD');
      expect(read('decimals')).toBe(6);
      expect(read('totalSupply')).toBe(42n);
      expect(read('balanceOf', [BOB])).toBe(12n);
      expect(read('transfer', [BOB, 10n])).toBe(true);
      expect(chain.balance(BOB, TOKEN)).toBe(12n);
      expect(() => read('approve')).toThrow('no function');
    });

    test('transfers a token in a write, and reverts one over the balance', () => {
      chain.token(TOKEN);
      chain.setBalance(ALICE, 30n, TOKEN);
      const transfer = (from: string | undefined, amount: bigint) =>
        chain.call(
          {
            address: TOKEN,
            abi: [],
            function: 'transfer',
            args: [BOB, amount]
          },
          { from, write: true }
        );

      transfer(ALICE, 10n);

      expect(chain.balance(ALICE, TOKEN)).toBe(20n);
      expect(chain.balance(BOB, TOKEN)).toBe(10n);
      expect(chain.events()).toEqual([
        expect.objectContaining({
          address: TOKEN,
          event: 'Transfer',
          args: { from: ALICE, to: BOB, value: 10n }
        })
      ]);
      expect(() => transfer(ALICE, 21n)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_CONTRACT_REVERTED' })
      );
      expect(() => transfer(undefined, 1n)).toThrow('exceeds balance');
    });
  });

  test('resolves the names of the addresses', () => {
    chain.name('alice.eth', ALICE);

    expect(chain.resolveName('alice.eth')).toBe(ALICE);
    expect(chain.resolveName('bob.eth')).toBeNull();
    expect(chain.lookupAddress(ALICE.toUpperCase())).toBe('alice.eth');
    expect(chain.lookupAddress(BOB)).toBeNull();
  });

  test('keeps the owner of a smart contract wallet', () => {
    chain.contractWallet(CONTRACT, ALICE.toUpperCase());

    expect(chain.contractWalletOwner(CONTRACT)).toBe(ALICE.toLowerCase());
    expect(chain.contractWalletOwner(BOB)).toBeUndefined();
  });

  test('forgets its state on reset', () => {
    chain.chainId = 5;
    chain.autoMine = false;
    chain.token(TOKEN);
    chain.contract(CONTRACT, {});
    chain.contractWallet(CONTRACT, ALICE);
    chain.name('alice.eth', ALICE);
    chain.setBalance(ALICE, 100_000n);
    const hash = chain.send(ALICE, BOB, 1n, undefined);
    chain.emit(CONTRACT, 'Paid');
    chain.failNext(new Error('never'));
    chain.revertNext();
    chain.mine(4);

    chain.reset();

    expect(chain.chainId).toBe(1337);
    expect(chain.autoMine).toBe(true);
    expect(chain.head().number).toBe(0n);
    expect(chain.balance(ALICE)).toBe(0n);
    expect(chain.nonce(ALICE)).toBe(0);
    expect(chain.transaction(hash)).toBeUndefined();
    expect(chain.events()).toEqual([]);
    expect(chain.tokenInfo(TOKEN)).toBeUndefined();
    expect(chain.contractWalletOwner(CONTRACT)).toBeUndefined();
    expect(chain.resolveName('alice.eth')).toBeNull();
    chain.setBalance(ALICE, 100_000n);
    const next = chain.send(ALICE, BOB, 1n, undefined);
    expect(chain.transaction(next)!.failed).toBe(false);
  });
});

describe('mockChain', () => {
  test('returns one chain per network', () => {
    expect(mockChain()).toBe(mockChain('mock'));
    expect(mockChain('other')).toBe(mockChain('other'));
    expect(mockChain('other')).not.toBe(mockChain());
    expect(mockChain('other').network).toBe('other');
  });
});

describe('mockAddress', () => {
  test('derives an address from a key', () => {
    expect(mockAddress('alice')).toMatch(/^0x[0-9a-f]{40}$/);
    expect(mockAddress('alice')).toBe(mockAddress('alice'));
    expect(mockAddress('alice')).not.toBe(mockAddress('bob'));
  });
});

describe('mockSignature', () => {
  test('signs a message for an address, whatever its case', () => {
    const signature = mockSignature(ALICE, 'hello');

    expect(signature).toMatch(/^0x[0-9a-f]{64}$/);
    expect(mockSignature(ALICE.toUpperCase(), 'hello')).toBe(signature);
    expect(mockSignature(ALICE, Buffer.from('hello'))).toBe(signature);
    expect(mockSignature(BOB, 'hello')).not.toBe(signature);
    expect(mockSignature(ALICE, 'bye')).not.toBe(signature);
  });
});

describe('MockBlockchainDriver', () => {
  let chain: MockChain;
  let driver: MockBlockchainDriver;

  beforeEach(() => {
    chain = mockChain();
    chain.reset();
    chain.setBalance(ALICE, 1_000_000n);
    driver = new MockBlockchainDriver(NETWORK);
  });

  afterEach(() => {
    delete configOverrides.APP_ENV;
  });

  test('is refused in production', () => {
    configOverrides.APP_ENV = 'prod';

    expect(() => new MockBlockchainDriver(NETWORK)).toThrow(
      expect.objectContaining({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringContaining('not available in production')
      })
    );
  });

  test('completes its network with the chain and its currency', () => {
    expect(driver.network).toMatchObject({
      name: 'mock',
      chainId: 1337,
      currency: 'ETH',
      decimals: 18
    });
    expect(
      new MockBlockchainDriver({
        ...NETWORK,
        chainId: 5,
        currency: 'TST',
        decimals: 6
      }).network
    ).toMatchObject({ chainId: 5, currency: 'TST', decimals: 6 });
  });

  test('uses the chain of its network', async () => {
    const other = new MockBlockchainDriver({ ...NETWORK, name: 'other' });
    mockChain('other').reset();
    mockChain('other').mine(2);

    expect(await other.getBlockNumber()).toBe(2n);
    expect(await driver.getBlockNumber()).toBe(0n);
  });

  test('creates the account of a signer at its address', async () => {
    const signer = {
      address: ALICE.toUpperCase().replace('0X', '0x'),
      sign: jest.fn()
    };

    expect(await driver.createAccount({ signer })).toEqual({
      address: ALICE,
      signer
    });
    await expect(
      driver.createAccount({ signer: { ...signer, address: 'nope' } })
    ).rejects.toMatchObject({ code: 'BLOCKCHAIN_ADDRESS_INVALID' });
  });

  test('signs with a signer the digest of the message', async () => {
    const sign = jest.fn(async (digest: string) => `signed:${digest}`);
    const signed = await driver.createAccount({
      signer: { address: ALICE, sign }
    });

    const signature = await driver.signMessage(signed, 'hello');

    expect(sign).toHaveBeenCalledWith(
      expect.stringMatching(/^0x[0-9a-f]{64}$/)
    );
    expect(signature).toBe(`signed:${sign.mock.calls[0][0]}`);
  });

  test('reads the chain', async () => {
    chain.mine(2);
    chain.chainId = 7;

    expect(await driver.getChainId()).toBe(7);
    expect(await driver.getBlockNumber()).toBe(2n);
    expect(await driver.getBlock()).toEqual(chain.head());
    expect(await driver.getBlock('latest')).toEqual(chain.head());
    expect(await driver.getBlock('earliest')).toEqual(chain.block(0n));
    expect(await driver.getBlock(1n)).toEqual(chain.block(1n));
    expect(await driver.getBlock(9n)).toBeNull();
    expect(await driver.checkHealth()).toEqual({ success: true });
  });

  test('reads the balances and the nonce', async () => {
    chain.token(TOKEN);
    chain.setBalance(ALICE, 9n, TOKEN);

    expect(await driver.getBalance(ALICE)).toBe(1_000_000n);
    expect(await driver.getBalance(ALICE, { token: TOKEN })).toBe(9n);
    expect(await driver.getNonce(ALICE)).toBe(0);
  });

  test('estimates a fixed fee', async () => {
    const fee = { gas: GAS, gasPrice: 1n, fee: GAS };

    expect(await driver.estimateFee()).toEqual(fee);
    expect(await driver.estimateContractFee()).toEqual(fee);
  });

  describe('sendTransaction', () => {
    test('sends the native currency', async () => {
      const hash = await driver.sendTransaction(account(ALICE), {
        to: BOB,
        value: 500n
      });

      expect(await driver.getBalance(BOB)).toBe(500n);
      expect(await driver.getTransaction(hash)).toEqual({
        hash,
        from: ALICE,
        to: BOB,
        value: 500n,
        nonce: 0,
        status: 'confirmed',
        confirmations: 1,
        blockNumber: 1n,
        blockHash: chain.block(1n)!.hash,
        fee: GAS
      });
    });

    test('sends a transaction without a value, with a given nonce', async () => {
      const hash = await driver.sendTransaction(account(ALICE), {
        to: BOB,
        nonce: 2
      });

      expect(await driver.getTransaction(hash)).toMatchObject({
        value: 0n,
        nonce: 2
      });
    });

    test('sends a token through its contract', async () => {
      chain.token(TOKEN);
      chain.setBalance(ALICE, 50n, TOKEN);

      const hash = await driver.sendTransaction(account(ALICE), {
        to: BOB,
        value: 20n,
        token: TOKEN
      });
      await driver.sendTransaction(account(ALICE), { to: BOB, token: TOKEN });

      expect(await driver.getBalance(BOB, { token: TOKEN })).toBe(20n);
      expect(await driver.getTransaction(hash)).toMatchObject({
        to: TOKEN,
        value: 0n,
        status: 'confirmed'
      });
      expect(chain.events()[0].transactionHash).toBe(hash);
    });
  });

  describe('getTransaction', () => {
    test('answers null for an unknown transaction', async () => {
      expect(await driver.getTransaction('0xabc')).toBeNull();
    });

    test('tells a pending, a failed and a confirmed transaction', async () => {
      chain.autoMine = false;
      chain.revertNext();
      const failed = await driver.sendTransaction(account(ALICE), { to: BOB });

      expect(await driver.getTransaction(failed)).toEqual({
        hash: failed,
        from: ALICE,
        to: BOB,
        value: 0n,
        nonce: 0,
        status: 'pending',
        confirmations: 0
      });

      chain.mine(3);

      expect(await driver.getTransaction(failed)).toMatchObject({
        status: 'failed',
        confirmations: 3,
        blockNumber: 1n
      });
    });
  });

  describe('verifyMessage', () => {
    test('accepts the signature of the key of the address', async () => {
      const signature = await driver.signMessage(account(ALICE), 'hello');

      expect(signature).toBe(mockSignature(ALICE, 'hello'));
      expect(
        await driver.verifyMessage({
          address: ALICE,
          message: 'hello',
          signature
        })
      ).toBe('key');
    });

    test('accepts the signature of the owner of a contract wallet, unless told not to', async () => {
      chain.contractWallet(CONTRACT, ALICE);
      const signed = {
        address: CONTRACT,
        message: 'hello',
        signature: mockSignature(ALICE, 'hello')
      };

      expect(await driver.verifyMessage(signed)).toBe('contract');
      expect(await driver.verifyMessage(signed, { contracts: true })).toBe(
        'contract'
      );
      expect(
        await driver.verifyMessage(signed, { contracts: false })
      ).toBeNull();
      expect(
        await driver.verifyMessage({
          ...signed,
          signature: mockSignature(BOB, 'hello')
        })
      ).toBeNull();
    });

    test('refuses a signature of an address with no contract wallet', async () => {
      expect(
        await driver.verifyMessage({
          address: BOB,
          message: 'hello',
          signature: mockSignature(ALICE, 'hello')
        })
      ).toBeNull();
    });
  });

  test('has the ABIs of the standards, empty', () => {
    expect(driver.builtinAbi('erc20')).toEqual([]);
    expect(driver.builtinAbi('ERC721')).toEqual([]);
    expect(driver.builtinAbi('erc1155')).toEqual([]);
    expect(driver.builtinAbi('erc4626')).toEqual([]);
    expect(driver.builtinAbi('erc777')).toBeUndefined();
  });

  describe('contracts', () => {
    let balance: bigint;

    beforeEach(() => {
      balance = 0n;
      chain.contract(CONTRACT, {
        balance: () => balance,
        whoami: (_args, { from }) => from,
        deposit: ([amount], { write, value }) => {
          if (BigInt(amount as bigint) === 0n) {
            throw new MockRevert('Nothing to deposit');
          }
          if (write) {
            balance += BigInt(amount as bigint) + value;
            chain.emit(CONTRACT, 'Deposited', { amount });
          }
          return true;
        }
      });
    });

    const call = (name: string, args?: unknown[]) => ({
      address: CONTRACT,
      abi: [],
      function: name,
      args
    });

    test('reads and simulates without a change', async () => {
      expect(await driver.readContract(call('balance'))).toBe(0n);
      expect(
        await driver.readContract({ ...call('whoami'), from: ALICE })
      ).toBe(ALICE);
      expect(
        await driver.simulateContract({ ...call('deposit', [5n]), from: ALICE })
      ).toBe(true);
      expect(balance).toBe(0n);
      expect(chain.events()).toEqual([]);
    });

    test('writes in a transaction, its events in its block', async () => {
      const hash = await driver.writeContract(account(ALICE), {
        ...call('deposit', [5n]),
        value: 2n,
        nonce: 1
      });

      expect(balance).toBe(7n);
      expect(await driver.getTransaction(hash)).toMatchObject({
        to: CONTRACT,
        value: 2n,
        nonce: 1,
        status: 'confirmed'
      });
      expect(chain.events()).toEqual([
        expect.objectContaining({
          event: 'Deposited',
          transactionHash: hash,
          blockNumber: 1n
        })
      ]);
    });

    test('reverts a write before it is sent', async () => {
      await expect(
        driver.writeContract(account(ALICE), call('deposit', [0n]))
      ).rejects.toMatchObject({
        code: 'BLOCKCHAIN_CONTRACT_REVERTED',
        details: expect.objectContaining({ reason: 'Nothing to deposit' })
      });
      expect(chain.nonce(ALICE)).toBe(0);
    });
  });

  describe('getEvents', () => {
    beforeEach(() => {
      chain.emit(CONTRACT, 'Paid', { to: ALICE.toUpperCase(), amount: 1n });
      chain.emit(CONTRACT, 'Refunded', { to: BOB, amount: 2n });
      chain.emit(TOKEN, 'Paid', { to: ALICE, amount: 3n });
      chain.emit(CONTRACT, 'Paid', { to: BOB, amount: 4n });
    });

    const amounts = async (query: object) =>
      (await driver.getEvents({ address: CONTRACT, abi: [], ...query })).map(
        (event) => event.args.amount
      );

    test('reads the events of the latest block by default', async () => {
      expect(await amounts({})).toEqual([4n]);
    });

    test('reads a range of blocks of a contract', async () => {
      expect(await amounts({ fromBlock: 'earliest' })).toEqual([1n, 2n, 4n]);
      expect(await amounts({ fromBlock: 0n, toBlock: 2n })).toEqual([1n, 2n]);
      expect(
        await amounts({ address: CONTRACT.toUpperCase(), fromBlock: 0n })
      ).toEqual([1n, 2n, 4n]);
    });

    test('filters by the event and its arguments', async () => {
      expect(await amounts({ fromBlock: 0n, event: 'Paid' })).toEqual([1n, 4n]);
      expect(
        await amounts({ fromBlock: 0n, event: 'Paid', filter: { to: ALICE } })
      ).toEqual([1n]);
      expect(
        await amounts({ fromBlock: 0n, filter: { to: BOB, amount: 2n } })
      ).toEqual([2n]);
    });
  });

  test('reads a token, and rejects an address without one', async () => {
    chain.token(TOKEN, { symbol: 'GLD' });

    expect(await driver.getToken(TOKEN)).toMatchObject({
      address: TOKEN,
      symbol: 'GLD'
    });
    await expect(driver.getToken(ALICE)).rejects.toMatchObject({
      code: 'BLOCKCHAIN_REQUEST_INVALID',
      details: { network: 'mock', reason: 'token' }
    });
  });

  test('signs and verifies typed data, its integers as text', async () => {
    const typedData: TypedData = {
      domain: { name: 'App', chainId: 1337 },
      types: { Order: [{ name: 'amount', type: 'uint256' }] },
      primaryType: 'Order',
      message: { amount: 5n }
    };
    chain.contractWallet(CONTRACT, ALICE);

    const signature = await driver.signTypedData(account(ALICE), typedData);

    expect(
      await driver.verifyTypedData({ address: ALICE, typedData, signature })
    ).toBe('key');
    expect(
      await driver.verifyTypedData({ address: CONTRACT, typedData, signature })
    ).toBe('contract');
    expect(
      await driver.verifyTypedData(
        { address: CONTRACT, typedData, signature },
        { contracts: false }
      )
    ).toBeNull();
  });

  test('resolves the names', async () => {
    chain.name('alice.eth', ALICE);

    expect(await driver.resolveName('alice.eth')).toBe(ALICE);
    expect(await driver.resolveName('none.eth')).toBeNull();
    expect(await driver.lookupAddress(ALICE)).toBe('alice.eth');
    expect(await driver.lookupAddress(BOB)).toBeNull();
  });
});
