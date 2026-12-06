import path from 'node:path';
import { BlockchainDriver } from '@appweaver/blockchain';
import { sourceLoggerNames } from '@appweaver/testing';
import { EthereumDriver } from '../ethereum-driver';
import manifest from '../module';

describe('module', () => {
  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('provides the ethereum driver of the blockchain networks', async () => {
    expect(manifest.name).toBe('@appweaver/ethereum');
    expect(manifest.requires).toEqual(['@appweaver/blockchain']);
    expect(manifest.providers).toEqual([
      {
        contract: BlockchainDriver,
        name: 'ethereum',
        load: expect.any(Function)
      }
    ]);
    await expect(manifest.providers![0].load()).resolves.toMatchObject({
      EthereumDriver
    });
  });

  test('provides a driver of the contract', () => {
    expect(EthereumDriver.prototype).toBeInstanceOf(BlockchainDriver);
  });
});
