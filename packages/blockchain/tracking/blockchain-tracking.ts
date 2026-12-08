import { createLogger, Queue, QueueJob } from '@appweaver/common';
import { inject } from '@appweaver/core';
import {
  blockchainConfig,
  blockchainEventsConfig,
  blockchainTransactionsConfig
} from '../config';
import { BlockchainStore } from './blockchain-store';
import { EventPoller } from './event-poller';
import { TransactionTracker } from './transaction-tracker';

const logger = createLogger('blockchain');

const BLOCKCHAIN_QUEUE = 'blockchain';

type BlockchainJob = { kind: 'transaction' | 'event'; id: string };

/**
 * The stored side of the blockchain module, defined with a database: the tracker of the sent transactions and the
 * poller of the contract events, their records delivered by the worker of the `blockchain` queue when the application
 * has a queue, otherwise in the run that stored them.
 */
export class BlockchainTracking {
  /** The tracker of the transactions the application sends. */
  public readonly transactions: TransactionTracker;
  /** The poller of the events of the contract listeners. */
  public readonly events: EventPoller;

  /** @internal */
  private readonly _queue = inject(Queue, false)?.get<BlockchainJob, void>(
    BLOCKCHAIN_QUEUE
  );

  constructor() {
    const store = new BlockchainStore();
    const dispatch = (kind: BlockchainJob['kind'], id: string) =>
      this.dispatch({ kind, id });
    this.transactions = new TransactionTracker(store, dispatch);
    this.events = new EventPoller(store, dispatch);

    this._queue?.addWorker((job) => this.processJob(job), {
      concurrency: blockchainConfig.QUEUE_CONCURRENCY
    });
    this._queue?.onFailed((job, error) => {
      logger.error(
        { err: error, job: job?.data },
        'Processing of a blockchain job failed'
      );
    });
  }

  /** Runs a job of the `blockchain` queue. */
  public async processJob(job: QueueJob<BlockchainJob>): Promise<void> {
    if (job.data.kind === 'transaction') {
      await this.transactions.deliver(job.data.id);
    } else {
      await this.events.process(job.data.id);
    }
  }

  /** @internal */
  private async dispatch(data: BlockchainJob): Promise<void> {
    try {
      if (this._queue) {
        await this._queue.sendJob(data, data.kind, {
          attempts:
            data.kind === 'transaction'
              ? blockchainTransactionsConfig.EVENT_MAX_ATTEMPTS
              : blockchainEventsConfig.MAX_ATTEMPTS,
          backoff: { type: 'exponential', delay: 2000 }
        });
      } else {
        await this.processJob({ data } as QueueJob<BlockchainJob>);
      }
    } catch (e) {
      logger.warn(
        { err: e, ...data },
        'Handling a stored blockchain record failed, handed out again later'
      );
    }
  }
}
