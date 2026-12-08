import { BlockchainContract, removeContract } from '@appweaver/blockchain';
import { defineEthereumContract } from '../typed-contract';

const ADDRESS = '0x52908400098527886E0F7030069857D2E4169EE7';
const OTHER = '0x8617E340B3D01FA5F11F306F4090FD50E238070D';

const abi = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }],
    outputs: [{ type: 'uint256' }]
  },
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
    stateMutability: 'payable',
    inputs: [{ name: 'amount', type: 'uint256' }],
    outputs: [{ type: 'bool' }]
  },
  {
    type: 'event',
    name: 'Deposited',
    inputs: [{ name: 'amount', type: 'uint256', indexed: false }]
  }
] as const;

describe('defineEthereumContract', () => {
  const calls = {
    read: jest.spyOn(BlockchainContract.prototype, 'read'),
    simulate: jest.spyOn(BlockchainContract.prototype, 'simulate'),
    estimateFee: jest.spyOn(BlockchainContract.prototype, 'estimateFee'),
    write: jest.spyOn(BlockchainContract.prototype, 'write'),
    events: jest.spyOn(BlockchainContract.prototype, 'events')
  };
  const vault = defineEthereumContract({
    name: 'typedVault',
    abi,
    addresses: { mainnet: ADDRESS }
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    removeContract('typedVault');
    jest.restoreAllMocks();
  });

  test('registers the contract under its name', () => {
    expect(vault.name).toBe('typedVault');
    expect(vault.contract).toBeInstanceOf(BlockchainContract);
    expect(vault.contract.name).toBe('typedVault');
    expect(typeof vault.contract.on).toBe('function');
  });

  test('reads a function with its arguments and options', async () => {
    calls.read.mockResolvedValue(5n);

    const balance: bigint = await vault.read('balanceOf', [ADDRESS], {
      network: 'mainnet'
    });

    expect(balance).toBe(5n);
    expect(calls.read).toHaveBeenCalledWith('balanceOf', [ADDRESS], {
      network: 'mainnet'
    });
    expect(calls.read.mock.contexts[0]).toBe(vault.contract);
  });

  test('calls a function without arguments with none, or with its options', async () => {
    calls.read.mockResolvedValue(9n);

    expect(await vault.read('totalAssets')).toBe(9n);
    expect(await vault.read('totalAssets', [], { block: 5n })).toBe(9n);
    expect(calls.read).toHaveBeenNthCalledWith(1, 'totalAssets');
    expect(calls.read).toHaveBeenNthCalledWith(2, 'totalAssets', [], {
      block: 5n
    });
  });

  test('simulates, estimates and sends a write', async () => {
    const fee = { gas: 1n, gasPrice: 2n, fee: 2n };
    const sent = { hash: '0xabc', network: 'mainnet', from: ADDRESS, nonce: 0 };
    calls.simulate.mockResolvedValue(true);
    calls.estimateFee.mockResolvedValue(fee);
    calls.write.mockResolvedValue(sent);
    const options = { value: 3n, wallet: 'treasury' };

    const simulated: boolean = await vault.simulate('deposit', [7n], options);

    expect(simulated).toBe(true);
    expect(await vault.estimateFee('deposit', [7n], options)).toBe(fee);
    expect(await vault.write('deposit', [7n], options)).toBe(sent);
    for (const call of [calls.simulate, calls.estimateFee, calls.write]) {
      expect(call).toHaveBeenCalledWith('deposit', [7n], options);
    }
  });

  test('reads the events of the contract', async () => {
    calls.events.mockResolvedValue([]);

    expect(await vault.events('Deposited', { fromBlock: 1n })).toEqual([]);
    expect(await vault.events()).toEqual([]);
    expect(calls.events).toHaveBeenNthCalledWith(1, 'Deposited', {
      fromBlock: 1n
    });
    expect(calls.events).toHaveBeenNthCalledWith(2);
  });

  test('calls the contract at another address', async () => {
    calls.read.mockResolvedValue(1n);
    const other = vault.at(OTHER);

    await other.read('totalAssets');

    expect(other.name).toBe('typedVault');
    expect(other.contract).not.toBe(vault.contract);
    expect(calls.read.mock.contexts[0]).toBe(other.contract);
    expect(other.at(ADDRESS).contract).toBeInstanceOf(BlockchainContract);
  });

  test('checks the functions and their arguments by the ABI', () => {
    const check = () => {
      // @ts-expect-error not a function of the ABI
      void vault.read('missing');
      // @ts-expect-error a write is not read
      void vault.read('deposit', [1n]);
      // @ts-expect-error the argument is an address
      void vault.read('balanceOf', [1n]);
      // @ts-expect-error the function has an argument
      void vault.read('balanceOf');
      // @ts-expect-error the function has an argument
      void vault.write('deposit');
      // @ts-expect-error the function has an argument, also with options
      void vault.simulate('deposit', undefined, { value: 1n });
      // @ts-expect-error the function has no argument
      void vault.read('totalAssets', [1n]);
      // @ts-expect-error a read is not written
      void vault.write('balanceOf', [ADDRESS]);
      // @ts-expect-error not an event of the ABI
      void vault.events('Withdrawn');
    };

    expect(typeof check).toBe('function');
  });
});
