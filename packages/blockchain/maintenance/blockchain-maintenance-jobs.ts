import { defineMaintenanceJob, inject } from '@appweaver/core';
import {
  blockchainEventsConfig,
  blockchainTransactionsConfig
} from '../config';
import type { BlockchainTracking } from '../tracking/blockchain-tracking';

const TRACKING = 'BlockchainTracking';

/**
 * Registers the maintenance jobs of the blockchain module, running with a database: following the sent transactions,
 * reading the events of the contract listeners, and the retention of both.
 */
export function defineBlockchainMaintenanceJobs(): void {
  const tracking = () => inject<BlockchainTracking, false>(TRACKING, false);

  defineMaintenanceJob({
    name: 'blockchainTransactionsMonitor',
    description:
      'Reads the sent transactions that are not final from their networks again, and tells their handlers of the final ones.',
    schedule: blockchainTransactionsConfig.MONITOR_INTERVAL,
    applies: () => tracking()?.transactions.enabled() === true,
    run: ({ now, batchSize }) =>
      tracking()!.transactions.monitor(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'blockchainEventsPoll',
    description:
      'Reads the new events of the contract listeners from their networks, and hands the stored ones no job finished to their handlers.',
    schedule: blockchainEventsConfig.POLLING_INTERVAL,
    applies: () => tracking()?.events.enabled() === true,
    run: async ({ now, batchSize }) =>
      (await tracking()!.events.poll()) +
      (await tracking()!.events.requeue(now, batchSize))
  });

  defineMaintenanceJob({
    name: 'blockchainRetention',
    description:
      'Deletes the final transactions and the processed contract events older than their retention.',
    schedule: '1h',
    applies: () =>
      tracking() !== undefined &&
      (blockchainTransactionsConfig.RETENTION > 0 ||
        blockchainEventsConfig.RETENTION > 0),
    run: async ({ now }) =>
      (await tracking()!.transactions.prune(now)) +
      (await tracking()!.events.prune(now))
  });
}
