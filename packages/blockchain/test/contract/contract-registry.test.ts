import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configOverrides } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import {
  ContractRegistry,
  registerContract,
  removeContract
} from '../../contract/contract-registry';
import { BlockchainDriver } from '../../driver/blockchain-driver';
import { NetworkRegistry } from '../../driver/network-registry';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';

const ADDRESS = '0x00000000000000000000000000000000000000A1';
const OTHER = '0x00000000000000000000000000000000000000B2';
const ABI = [{ type: 'function', name: 'balanceOf' }];

describe('contract registry', () => {
  let registry: ContractRegistry;
  let driver: BlockchainDriver;
  let sepolia: BlockchainDriver;
  let dir: string;

  /** Writes a JSON file of the test, returning its path. */
  const file = (name: string, content: unknown): string => {
    const target = path.join(dir, name);
    fs.writeFileSync(
      target,
      typeof content === 'string' ? content : JSON.stringify(content)
    );
    return target;
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blockchain-abi-'));
  });

  beforeEach(async () => {
    resetContext();
    clearBlockchainOverrides();
    configOverrides.BLOCKCHAIN_NETWORKS = { sepolia: { driver: 'mock' } };
    const networks = new NetworkRegistry();
    driver = await networks.driver('mock');
    sepolia = await networks.driver('sepolia');
    registry = new ContractRegistry();
  });

  afterEach(() => {
    clearBlockchainOverrides();
    removeContract();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    resetContext();
  });

  describe('registerContract', () => {
    test('registers a contract, replacing the configured one of its name', () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        vault: { abi: 'erc20', address: OTHER }
      };

      registerContract({ name: 'vault', abi: ABI, address: ADDRESS });

      expect(registry.definition('vault')).toEqual({
        name: 'vault',
        abi: ABI,
        address: ADDRESS
      });
    });
  });

  describe('removeContract', () => {
    beforeEach(() => {
      registerContract({ name: 'vault', abi: ABI });
      registerContract({ name: 'usdc', abi: ABI });
    });

    test('removes a registered contract by its name', () => {
      removeContract('vault');
      removeContract('unknown');

      expect(registry.names()).toEqual(['usdc']);
    });

    test('removes every registered contract without a name', () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = { dai: { abi: 'erc20' } };

      removeContract();

      expect(registry.names()).toEqual(['dai']);
    });
  });

  describe('names', () => {
    test('lists the registered and the configured contracts once', () => {
      expect(registry.names()).toEqual([]);

      registerContract({ name: 'vault', abi: ABI });
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        usdc: { abi: 'erc20' },
        vault: { abi: 'erc20' }
      };

      expect(registry.names()).toEqual(['vault', 'usdc']);
    });
  });

  describe('definition', () => {
    test('returns a configured contract with its addresses by network', () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        usdc: {
          abi: 'erc20',
          address: ADDRESS,
          addresses: [`sepolia:${OTHER}`, ` base : ${ADDRESS} `]
        },
        plain: { abi: 'erc20' }
      };

      expect(registry.definition('usdc')).toEqual({
        name: 'usdc',
        abi: 'erc20',
        address: ADDRESS,
        addresses: { sepolia: OTHER, base: ADDRESS }
      });
      expect(registry.definition('plain')).toEqual({
        name: 'plain',
        abi: 'erc20',
        address: undefined,
        addresses: {}
      });
    });

    test('throws for a contract that is neither registered nor configured', () => {
      expect(() => registry.definition('vault')).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_CONTRACT_UNKNOWN',
          message: expect.stringContaining('the contracts are: none'),
          details: { contract: 'vault' }
        })
      );

      registerContract({ name: 'usdc', abi: ABI });
      expect(() => registry.definition('vault')).toThrow(
        expect.objectContaining({
          message: expect.stringContaining('the contracts are: usdc')
        })
      );
    });

    test.each(['sepolia', ':0xabc', 'sepolia:', 'sepolia: '])(
      'throws for the address %p of a configured contract',
      (entry) => {
        configOverrides.BLOCKCHAIN_CONTRACTS = {
          usdc: { abi: 'erc20', addresses: [entry] }
        };

        expect(() => registry.definition('usdc')).toThrow(
          expect.objectContaining({
            code: 'CONFIGURATION_INVALID',
            message: `Invalid address '${entry}' of the blockchain contract 'usdc', expected <network>:<address>`
          })
        );
      }
    );
  });

  describe('resolve', () => {
    test('resolves a contract by its name to its address on the network', () => {
      registerContract({
        name: 'vault',
        abi: ABI,
        address: ADDRESS,
        addresses: { sepolia: OTHER }
      });

      expect(registry.resolve('vault', driver)).toEqual({
        name: 'vault',
        address: ADDRESS.toLowerCase(),
        abi: ABI
      });
      expect(registry.resolve({ name: 'vault' }, sepolia)).toEqual({
        name: 'vault',
        address: OTHER.toLowerCase(),
        abi: ABI
      });
    });

    test('calls a contract at another address', () => {
      registerContract({ name: 'vault', abi: ABI, address: ADDRESS });

      expect(
        registry.resolve({ name: 'vault', address: OTHER }, driver)
      ).toEqual({ name: 'vault', address: OTHER.toLowerCase(), abi: ABI });
    });

    test('resolves an ABI with the address it is called at', () => {
      expect(registry.resolve({ abi: ABI, address: ADDRESS }, driver)).toEqual({
        address: ADDRESS.toLowerCase(),
        abi: ABI
      });
      expect(
        registry.resolve({ abi: 'erc20', address: ADDRESS }, driver)
      ).toEqual({ address: ADDRESS.toLowerCase(), abi: [] });
    });

    test('takes a name that is no contract as an ABI of the driver, at an address', () => {
      expect(
        registry.resolve({ name: 'erc20', address: ADDRESS }, driver)
      ).toEqual({ name: 'erc20', address: ADDRESS.toLowerCase(), abi: [] });
    });

    test('throws for an unknown contract without an address', () => {
      expect(() => registry.resolve('erc20', driver)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_CONTRACT_UNKNOWN' })
      );
    });

    test('throws for a contract with no address on the network', () => {
      registerContract({
        name: 'vault',
        abi: ABI,
        addresses: { sepolia: OTHER }
      });

      expect(() => registry.resolve('vault', driver)).toThrow(
        expect.objectContaining({
          code: 'BLOCKCHAIN_CONTRACT_UNKNOWN',
          message:
            "The blockchain contract 'vault' has no address on the 'mock' network",
          details: { contract: 'vault', network: 'mock' }
        })
      );
    });

    test('throws for an invalid address', () => {
      registerContract({ name: 'vault', abi: ABI, address: '0x12' });

      expect(() => registry.resolve('vault', driver)).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_ADDRESS_INVALID' })
      );
      expect(() =>
        registry.resolve({ abi: ABI, address: 'nowhere' }, driver)
      ).toThrow(
        expect.objectContaining({ code: 'BLOCKCHAIN_ADDRESS_INVALID' })
      );
    });

    test('reads the ABI of a JSON file once', () => {
      const abiFile = file('token.json', ABI);
      const read = jest.spyOn(fs, 'readFileSync');
      registerContract({
        name: 'vault',
        abi: abiFile,
        address: ADDRESS
      });

      expect(registry.resolve('vault', driver).abi).toEqual(ABI);
      expect(
        registry.resolve({ abi: abiFile, address: OTHER }, sepolia).abi
      ).toEqual(ABI);
      expect(
        read.mock.calls.filter(([target]) => target === abiFile)
      ).toHaveLength(1);
    });

    test('reads the ABI of a build artifact', () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        usdc: {
          abi: file('artifact.json', { contractName: 'Token', abi: ABI }),
          address: ADDRESS
        }
      };

      expect(registry.resolve('usdc', driver).abi).toEqual(ABI);
    });

    test('throws for an ABI that is neither one of the driver nor a readable file', () => {
      registerContract({
        name: 'vault',
        abi: 'erc9999',
        address: ADDRESS
      });

      expect(() => registry.resolve('vault', driver)).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining(
            `The ABI 'erc9999' of the blockchain contract 'vault' is neither an ABI of the driver nor a readable JSON file (${path.resolve('erc9999')})`
          )
        })
      );
      expect(() =>
        registry.resolve(
          { abi: file('broken.json', '{ not json'), address: ADDRESS },
          driver
        )
      ).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringMatching(
            /^The ABI '.*broken\.json' is neither an ABI of the driver/
          )
        })
      );
    });

    test.each([
      ['an artifact without an ABI', { contractName: 'Token' }],
      ['an artifact whose ABI is no array', { abi: 'erc20' }],
      ['a JSON value that is no artifact', null]
    ])('throws for %s', (name, content) => {
      const target = file(`${name.replace(/ /g, '-')}.json`, content);
      registerContract({
        name: 'vault',
        abi: target,
        address: ADDRESS
      });

      expect(() => registry.resolve('vault', driver)).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: `The file ${target} of the blockchain contract 'vault' holds no ABI: expected a JSON array, or an artifact with it in its 'abi'`
        })
      );
      // Read again once the file is fixed
      file(path.basename(target), ABI);
      expect(registry.resolve('vault', driver).abi).toEqual(ABI);
      expect(() =>
        registry.resolve(
          {
            abi: file(`unnamed-${path.basename(target)}`, content),
            address: ADDRESS
          },
          driver
        )
      ).toThrow(
        expect.objectContaining({
          message: expect.stringMatching(/unnamed-.*\.json holds no ABI/)
        })
      );
    });
  });

  describe('validate', () => {
    const driverOf = (network?: string) =>
      new NetworkRegistry().driver(network);

    beforeEach(() => {
      configOverrides.BLOCKCHAIN_DEFAULT_NETWORK = 'mock';
    });

    test('accepts the configured contracts with valid addresses', async () => {
      expect(await registry.validate(driverOf)).toEqual([]);

      configOverrides.BLOCKCHAIN_CONTRACTS = {
        usdc: { abi: 'erc20', addresses: [`sepolia:${OTHER}`] },
        dai: { abi: file('dai.json', ABI), address: ADDRESS },
        // An ABI called at the addresses the calls give
        pool: { abi: 'erc20' }
      };
      expect(await registry.validate(driverOf)).toEqual([]);
    });

    test('checks the contract registered under the name of a configured one', async () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        usdc: { abi: './nope.json', addresses: ['sepolia'] }
      };
      registerContract({ name: 'usdc', abi: ABI, address: ADDRESS });

      expect(await registry.validate(driverOf)).toEqual([]);
    });

    test('lists the contracts with an address of another form', async () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        usdc: { abi: 'erc20', addresses: ['sepolia'] },
        dai: { abi: 'erc20', address: ADDRESS },
        weth: { abi: 'erc20', addresses: [':x'] }
      };

      expect(await registry.validate(driverOf)).toEqual([
        expect.stringMatching(
          /^Blockchain contract 'usdc': Invalid address 'sepolia' of the blockchain contract 'usdc'/
        ),
        expect.stringMatching(
          /^Blockchain contract 'weth': Invalid address ':x' of the blockchain contract 'weth'/
        )
      ]);
    });

    test('lists the contracts with an unreadable ABI, an invalid address or an unknown network', async () => {
      configOverrides.BLOCKCHAIN_CONTRACTS = {
        vault: { abi: './nope.json', address: ADDRESS },
        usdc: { abi: 'erc20', address: 'not-an-address' },
        dai: { abi: 'erc20', addresses: ['sepolia:0x12'] },
        weth: { abi: 'erc20', addresses: [`goerli:${OTHER}`] }
      };

      expect(await registry.validate(driverOf)).toEqual([
        expect.stringMatching(
          /^Blockchain contract 'vault': The ABI '\.\/nope\.json' of the blockchain contract 'vault' is neither an ABI of the driver nor a readable JSON file/
        ),
        expect.stringMatching(
          /^Blockchain contract 'usdc': Invalid address 'not-an-address' on the 'mock' network/
        ),
        expect.stringMatching(
          /^Blockchain contract 'dai': Invalid address '0x12' on the 'sepolia' network/
        ),
        expect.stringMatching(
          /^Blockchain contract 'weth': No blockchain network 'goerli' configured/
        )
      ]);
    });
  });
});
