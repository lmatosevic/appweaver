import {
  DURATION_BUCKETS,
  recordDuration,
  SpanKind,
  spanErrorType,
  telemetryCounter,
  telemetryEnabled,
  telemetryHistogram,
  withSpan
} from '@appweaver/common';
import { BlockchainNetwork } from '../types';

const callDuration = telemetryHistogram('appweaver.blockchain.call.duration', {
  description: 'The duration of the calls of the blockchain networks',
  unit: 's',
  advice: { explicitBucketBoundaries: DURATION_BUCKETS }
});

const transactions = telemetryCounter('appweaver.blockchain.transactions', {
  description:
    'The transactions the application sent to the blockchain networks, by their outcome',
  unit: '{transaction}'
});

const contractEvents = telemetryCounter('appweaver.blockchain.events', {
  description:
    'The contract events read for the listeners, by their listener and outcome',
  unit: '{event}'
});

/** What became of a transaction the application sent. */
export type TransactionOutcome =
  | 'submitted'
  | 'rejected'
  | 'confirmed'
  | 'failed'
  | 'dropped';

/** What became of a contract event read for a listener. */
export type ContractEventOutcome =
  | 'received'
  | 'processed'
  | 'retried'
  | 'failed';

/**
 * Runs a call of a blockchain network in a client span (`blockchain getBalance`), and records its duration.
 *
 * @param {BlockchainNetwork} network - The network called.
 * @param {string} operation - The method of the driver, i.e. `getBalance`.
 * @param {Function} call - The call.
 * @return {Promise<Object>} The result of the call.
 */
export async function traceBlockchainCall<T>(
  network: BlockchainNetwork,
  operation: string,
  call: () => Promise<T>
): Promise<T> {
  if (!telemetryEnabled('blockchain')) {
    return call();
  }
  const started = performance.now();
  const attributes = {
    'appweaver.blockchain.network': network.name,
    'appweaver.blockchain.driver': network.driver,
    'appweaver.blockchain.operation': operation
  };
  try {
    const result = await withSpan(
      `blockchain ${operation}`,
      { kind: SpanKind.CLIENT, attributes },
      call
    );
    recordDuration(callDuration(), started, attributes);
    return result;
  } catch (e) {
    recordDuration(callDuration(), started, {
      ...attributes,
      'error.type': spanErrorType(e)
    });
    throw e;
  }
}

/** Counts a transaction the application sent by its network and outcome. */
export function countTransaction(
  network: string,
  outcome: TransactionOutcome
): void {
  if (telemetryEnabled('blockchain')) {
    transactions().add(1, {
      'appweaver.blockchain.network': network,
      'appweaver.blockchain.outcome': outcome
    });
  }
}

/** Counts a contract event by its network, its listener and what became of it. */
export function countContractEvent(
  network: string,
  listener: string,
  outcome: ContractEventOutcome
): void {
  if (telemetryEnabled('blockchain')) {
    contractEvents().add(1, {
      'appweaver.blockchain.network': network,
      'appweaver.blockchain.listener': listener,
      'appweaver.blockchain.outcome': outcome
    });
  }
}
