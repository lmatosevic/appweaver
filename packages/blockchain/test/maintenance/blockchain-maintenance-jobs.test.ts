import { configOverrides, MaintenanceJob } from '@appweaver/common';
import { define, maintenanceJobs } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { defineBlockchainMaintenanceJobs } from '../../maintenance/blockchain-maintenance-jobs';
import { BlockchainTracking } from '../../tracking/blockchain-tracking';
import { clearBlockchainOverrides } from '../fixtures/blockchain-app';

describe('blockchain-maintenance-jobs', () => {
  const now = new Date('2026-12-01T00:00:00.000Z');
  const run = { batchSize: 50, now };

  let jobs: Record<string, MaintenanceJob>;

  const useJobs = (overrides: Record<string, unknown> = {}) => {
    resetContext();
    clearBlockchainOverrides();
    Object.assign(configOverrides, overrides);
    defineBlockchainMaintenanceJobs();
    jobs = Object.fromEntries(maintenanceJobs().map((job) => [job.name, job]));
  };

  const useTracking = (enabled: boolean = true) => {
    const tracking = {
      transactions: {
        enabled: jest.fn(() => enabled),
        monitor: jest.fn(async () => 3),
        prune: jest.fn(async () => 4)
      },
      events: {
        enabled: jest.fn(() => enabled),
        poll: jest.fn(async () => 2),
        requeue: jest.fn(async () => 1),
        prune: jest.fn(async () => 5)
      }
    };
    define(tracking as never, BlockchainTracking);
    return tracking;
  };

  beforeEach(() => useJobs());

  afterAll(() => {
    clearBlockchainOverrides();
    resetContext();
  });

  describe('defineBlockchainMaintenanceJobs', () => {
    test('registers the jobs of the module with the intervals of the config', () => {
      useJobs({
        BLOCKCHAIN_TRANSACTIONS_MONITOR_INTERVAL: '30s',
        BLOCKCHAIN_EVENTS_POLLING_INTERVAL: '5s'
      });

      expect(
        Object.values(jobs)
          .map((job) => [job.name, job.schedule])
          .sort()
      ).toEqual([
        ['blockchainEventsPoll', 5000],
        ['blockchainRetention', '1h'],
        ['blockchainTransactionsMonitor', 30000]
      ]);
      for (const job of Object.values(jobs)) {
        expect(job.description).toMatch(/\.$/);
      }
    });

    test('runs no job without a database', () => {
      useJobs({ BLOCKCHAIN_TRANSACTIONS_RETENTION: '1d' });

      expect(jobs.blockchainTransactionsMonitor.applies!()).toBe(false);
      expect(jobs.blockchainEventsPoll.applies!()).toBe(false);
      expect(jobs.blockchainRetention.applies!()).toBe(false);
    });

    test('follows the sent transactions', async () => {
      const tracking = useTracking();

      expect(jobs.blockchainTransactionsMonitor.applies!()).toBe(true);
      await expect(jobs.blockchainTransactionsMonitor.run(run)).resolves.toBe(
        3
      );
      expect(tracking.transactions.monitor).toHaveBeenCalledWith(now, 50);
    });

    test('reads the events and hands the unfinished ones again', async () => {
      const tracking = useTracking();

      expect(jobs.blockchainEventsPoll.applies!()).toBe(true);
      await expect(jobs.blockchainEventsPoll.run(run)).resolves.toBe(3);
      expect(tracking.events.poll).toHaveBeenCalled();
      expect(tracking.events.requeue).toHaveBeenCalledWith(now, 50);
    });

    test('skips the jobs of the features that are off', () => {
      useTracking(false);

      expect(jobs.blockchainTransactionsMonitor.applies!()).toBe(false);
      expect(jobs.blockchainEventsPoll.applies!()).toBe(false);
    });

    test('deletes the old records of both features', async () => {
      const tracking = useTracking();

      expect(jobs.blockchainRetention.applies!()).toBe(true);
      await expect(jobs.blockchainRetention.run(run)).resolves.toBe(9);
      expect(tracking.transactions.prune).toHaveBeenCalledWith(now);
      expect(tracking.events.prune).toHaveBeenCalledWith(now);
    });

    test('applies the retention with either one set', () => {
      useJobs({ BLOCKCHAIN_EVENTS_RETENTION: 0 });
      useTracking();
      expect(jobs.blockchainRetention.applies!()).toBe(false);

      useJobs({
        BLOCKCHAIN_EVENTS_RETENTION: 0,
        BLOCKCHAIN_TRANSACTIONS_RETENTION: '1d'
      });
      useTracking();
      expect(jobs.blockchainRetention.applies!()).toBe(true);
    });
  });
});
