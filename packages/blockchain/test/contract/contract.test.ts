import {
  BlockchainContract,
  ContractOnOptions,
  defineContract
} from '../../contract/contract';
import {
  contractListeners,
  removeContractListener
} from '../../contract/contract-listeners';
import {
  registerContract,
  removeContract
} from '../../contract/contract-registry';
import { mockAddress, MockRevert } from '../../driver/mock-driver';
import {
  BlockchainApp,
  clearBlockchainOverrides,
  useBlockchain
} from '../fixtures/blockchain-app';

const ADDRESS = mockAddress('vault');
const OTHER = mockAddress('other vault');
const ABI = [{ type: 'function', name: 'total' }];

describe('contract', () => {
  let app: BlockchainApp;
  let vault: BlockchainContract;
  let wallet: string;

  beforeEach(async () => {
    app = useBlockchain({
      BLOCKCHAIN_NETWORKS: { sepolia: { driver: 'mock' } },
      BLOCKCHAIN_DEFAULT_NETWORK: 'mock'
    });
    vault = defineContract({ name: 'vault', abi: ABI, address: ADDRESS });
    wallet = await app.service.getAddress();
    let total = 5n;
    app.chain.contract(ADDRESS, {
      total: () => total,
      balanceOf: ([owner], { from }) => ({ owner, from }),
      deposit: ([amount], { chain, address, value, write, from }) => {
        if (amount === 0n) {
          throw new MockRevert('ZeroAmount', [amount]);
        }
        if (write) {
          total += amount as bigint;
          chain.emit(address, 'Deposit', { from, amount, value });
        }
        return total + (write ? 0n : (amount as bigint));
      }
    });
    app.chain.contract(OTHER, { total: () => 99n });
  });

  afterEach(() => {
    removeContract();
    removeContractListener();
    clearBlockchainOverrides();
  });

  describe('defineContract', () => {
    test('registers the contract and returns it by its name', async () => {
      expect(vault).toBeInstanceOf(BlockchainContract);
      expect(vault.name).toBe('vault');
      expect(await app.service.contractAddress('vault')).toBe(ADDRESS);
    });
  });

  describe('BlockchainContract', () => {
    describe('at', () => {
      test('returns the same contract called at another address', async () => {
        const other = vault.at(OTHER);

        expect(other).not.toBe(vault);
        expect(other.name).toBe('vault');
        expect(await other.address()).toBe(OTHER);
        expect(await other.read('total')).toBe(99n);
        expect(await vault.read('total')).toBe(5n);
      });

      test('calls an ABI of the driver at an address', async () => {
        const token = mockAddress('token');
        app.chain.token(token, { symbol: 'TKN' });

        expect(
          await new BlockchainContract('erc20').at(token).read('symbol')
        ).toBe('TKN');
      });
    });

    describe('address', () => {
      test('returns the address of the contract on a network', async () => {
        registerContract({
          name: 'vault',
          abi: ABI,
          address: ADDRESS,
          addresses: { sepolia: OTHER }
        });

        expect(await vault.address()).toBe(ADDRESS);
        expect(await vault.address({ network: 'sepolia' })).toBe(OTHER);
      });
    });

    describe('read', () => {
      test('reads a function with its arguments and options', async () => {
        const readContract = jest.spyOn(app.service, 'readContract');

        expect(
          await vault.read('balanceOf', [wallet], {
            from: OTHER,
            block: 1n,
            network: 'mock'
          })
        ).toEqual({ owner: wallet, from: OTHER });
        expect(readContract).toHaveBeenCalledWith(
          {
            contract: { name: 'vault', address: undefined },
            function: 'balanceOf',
            args: [wallet],
            block: 1n,
            from: OTHER
          },
          { network: 'mock' }
        );
      });

      test('reads a function without arguments', async () => {
        expect(await vault.read<bigint>('total')).toBe(5n);
      });
    });

    describe('simulate', () => {
      test('runs a write without sending it', async () => {
        const simulateContract = jest.spyOn(app.service, 'simulateContract');

        expect(await vault.simulate('deposit', [2n], { value: 3n })).toBe(7n);
        expect(await vault.read('total')).toBe(5n);
        expect(simulateContract).toHaveBeenCalledWith(
          {
            contract: { name: 'vault', address: undefined },
            function: 'deposit',
            args: [2n],
            value: 3n
          },
          {}
        );
      });

      test('throws the revert of the call', async () => {
        await expect(vault.simulate('deposit', [0n])).rejects.toMatchObject({
          code: 'BLOCKCHAIN_CONTRACT_REVERTED',
          details: { function: 'deposit', reason: 'ZeroAmount', args: [0n] }
        });
        await expect(vault.simulate('missing')).rejects.toMatchObject({
          code: 'BLOCKCHAIN_REQUEST_INVALID'
        });
      });
    });

    describe('estimateFee', () => {
      test('estimates the fee of a write', async () => {
        const estimate = jest.spyOn(app.service, 'estimateContractFee');

        expect(
          await vault.estimateFee('deposit', [2n], {
            value: 1n,
            wallet: 'mock'
          })
        ).toEqual({ gas: 21000n, gasPrice: 1n, fee: 21000n });
        expect(estimate).toHaveBeenCalledWith(
          {
            contract: { name: 'vault', address: undefined },
            function: 'deposit',
            args: [2n],
            value: 1n
          },
          { wallet: 'mock' }
        );
        expect(await vault.estimateFee('deposit')).toHaveProperty('fee');
      });
    });

    describe('write', () => {
      test('sends a transaction calling the function', async () => {
        const sent = await vault.write('deposit', [2n], { value: 10n });

        expect(sent).toMatchObject({ network: 'mock', from: wallet, nonce: 0 });
        expect(await vault.read('total')).toBe(7n);
        expect(app.chain.transaction(sent.hash)).toMatchObject({
          to: ADDRESS,
          value: 10n
        });
      });

      test('passes the options of the sending', async () => {
        const writeContract = jest.spyOn(app.service, 'writeContract');

        await vault.write('deposit', [1n], {
          wallet: 'mock',
          gas: 50000n,
          nonce: 0,
          reference: 'deposit',
          metadata: { order: 1 }
        });
        await vault.at(OTHER).write('total');

        expect(writeContract).toHaveBeenNthCalledWith(
          1,
          {
            contract: { name: 'vault', address: undefined },
            function: 'deposit',
            args: [1n],
            value: undefined
          },
          {
            wallet: 'mock',
            gas: 50000n,
            nonce: 0,
            reference: 'deposit',
            metadata: { order: 1 }
          }
        );
        expect(writeContract).toHaveBeenNthCalledWith(
          2,
          {
            contract: { name: 'vault', address: OTHER },
            function: 'total',
            args: [],
            value: undefined
          },
          {}
        );
      });
    });

    describe('events', () => {
      test('reads the events of the contract', async () => {
        await vault.write('deposit', [2n]);
        app.chain.emit(ADDRESS, 'Paused', { by: wallet });
        await vault.write('deposit', [3n]);
        const head = app.chain.head().number;

        const deposits = await vault.events('Deposit', {
          fromBlock: 0n,
          toBlock: head
        });
        expect(deposits.map(({ args }) => args.amount)).toEqual([2n, 3n]);
        expect(await vault.events(undefined, { fromBlock: 0n })).toHaveLength(
          3
        );
        expect(
          await vault.events('Deposit', {
            fromBlock: 0n,
            filter: { amount: 3n },
            network: 'mock'
          })
        ).toHaveLength(1);
        // The latest block only, without a range
        expect(await vault.events()).toHaveLength(1);
      });
    });

    describe('on', () => {
      test('registers a listener of an event, named after the contract and the event', () => {
        const handler = jest.fn();

        vault.on('Deposit', handler);

        expect(contractListeners().get('vault.Deposit')).toEqual({
          name: 'vault.Deposit',
          contract: { name: 'vault', address: undefined },
          event: 'Deposit',
          handler
        });
      });

      test('names the listener after the address and the network it listens at too', () => {
        vault.at(OTHER).on('Deposit', jest.fn());
        vault.on('Deposit', jest.fn(), { network: 'sepolia' });
        vault.at(OTHER).on('Deposit', jest.fn(), { network: 'sepolia' });
        vault.on('Deposit', jest.fn());

        expect([...contractListeners().keys()]).toEqual([
          `vault.Deposit@${OTHER.toLowerCase()}`,
          'vault.Deposit:sepolia',
          `vault.Deposit@${OTHER.toLowerCase()}:sepolia`,
          'vault.Deposit'
        ]);
      });

      test('takes the options of the listener, its name included', () => {
        const options: ContractOnOptions = {
          name: 'other-deposits',
          network: 'sepolia',
          fromBlock: 5n,
          confirmations: 0,
          filter: { from: wallet }
        };

        vault.at(OTHER).on('Deposit', jest.fn(), options);

        expect(contractListeners().get('other-deposits')).toMatchObject({
          name: 'other-deposits',
          contract: { name: 'vault', address: OTHER },
          event: 'Deposit',
          network: 'sepolia',
          fromBlock: 5n,
          confirmations: 0,
          filter: { from: wallet }
        });
      });

      test('returns a function removing the listener', () => {
        const remove = vault.on('Deposit', jest.fn());
        vault.on('Withdraw', jest.fn());

        remove();

        expect([...contractListeners().keys()]).toEqual(['vault.Withdraw']);
      });

      test('throws for a second listener of the same event without a name', () => {
        vault.on('Deposit', jest.fn());

        expect(() => vault.on('Deposit', jest.fn())).toThrow(
          expect.objectContaining({ code: 'CONFIGURATION_INVALID' })
        );
      });
    });
  });
});
