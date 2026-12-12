import path from 'node:path';
import { configOverrides, Database, ROUTE } from '@appweaver/common';
import { injectAll } from '@appweaver/core';
import { resetContext, sourceLoggerNames } from '@appweaver/testing';
import * as sections from '../config';
import {
  blockchainAuthConfig,
  blockchainConfig,
  blockchainEventsConfig,
  blockchainTransactionsConfig
} from '../config';
import manifest from '../module';
import { clearBlockchainOverrides } from './fixtures/blockchain-app';

describe('module', () => {
  beforeEach(() => {
    resetContext();
    clearBlockchainOverrides();
  });

  afterAll(() => {
    clearBlockchainOverrides();
    resetContext();
  });

  test('lists every config section of the package', () => {
    const all = Object.values(sections).filter(
      (value) => Object.isFrozen(value) && typeof value === 'object'
    );

    expect(manifest.name).toBe('@appweaver/blockchain');
    expect(manifest.config).toEqual([
      blockchainConfig,
      blockchainTransactionsConfig,
      blockchainEventsConfig,
      blockchainAuthConfig
    ]);
    expect(new Set(manifest.config)).toEqual(new Set(all));
  });

  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('needs no other module, the data and web ones being optional', () => {
    expect(manifest.requires).toBeUndefined();
    expect(manifest.providers).toBeUndefined();
  });

  test('loads one class from each service file, the stored ones with a database only', async () => {
    const services = manifest.services ?? [];
    const names: string[] = [];
    for (const service of services) {
      const exported = Object.values(
        (await service.load()) as Record<string, unknown>
      ).filter((value) => typeof value === 'function');
      // The loader defines the first constructor of a file, so a service file exports its class only
      expect(exported).toHaveLength(1);
      names.push((exported[0] as { name: string }).name);
    }

    expect(names).toEqual([
      'BlockchainTracking',
      'WalletAccounts',
      'BlockchainService'
    ]);
    expect(services.map((service) => service.requires)).toEqual([
      [Database],
      [Database],
      undefined
    ]);
  });

  test('defines its maintenance jobs in its setup', async () => {
    await expect(manifest.setup!({} as never)).resolves.toBeUndefined();
  });

  describe('resources', () => {
    const TRANSACTIONS = [
      'blockchainTransaction',
      'blockchainTransactionPolicy',
      'blockchainTransactionService'
    ];
    const EVENTS = [
      'blockchainCursor',
      'blockchainCursorPolicy',
      'blockchainCursorService',
      'blockchainEvent',
      'blockchainEventPolicy',
      'blockchainEventService'
    ];
    const resources = async () =>
      Object.keys((await manifest.resources!()) as object).sort();

    test('loads the models of the transactions and of the events', async () => {
      expect(await resources()).toEqual([...EVENTS, ...TRANSACTIONS].sort());
    });

    test('leaves out the models of a feature that is off', async () => {
      configOverrides.BLOCKCHAIN_TRANSACTIONS_ENABLED = false;
      expect(await resources()).toEqual(EVENTS);

      configOverrides.BLOCKCHAIN_EVENTS_ENABLED = false;
      expect(await resources()).toEqual([]);

      configOverrides.BLOCKCHAIN_TRANSACTIONS_ENABLED = true;
      expect(await resources()).toEqual(TRANSACTIONS);
    });
  });

  describe('web', () => {
    test('registers no route without the wallet sign-in', async () => {
      await manifest.web!();

      expect(injectAll(ROUTE)).toEqual([]);
    });

    test('registers the routes of the wallet sign-in at the root of the server', async () => {
      configOverrides.BLOCKCHAIN_AUTH_ENABLED = true;

      await manifest.web!();

      const routes = injectAll<{ apiPrefix?: boolean }>(ROUTE);
      expect(routes.length).toBeGreaterThan(0);
      for (const route of routes) {
        expect(typeof route).toBe('function');
        expect(route.apiPrefix).toBe(false);
      }
    });
  });
});
