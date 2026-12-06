import { BlockchainError, createLogger, ErrorCode } from '@appweaver/common';
import { afterCommit } from '@appweaver/core';
import { blockchainTransactionsConfig } from '../config';
import { networkRegistry } from '../driver/network-registry';
import { blockchainTransactionHandlers } from '../service/transaction-handlers';
import {
  BlockchainTransactionEvent,
  BlockchainTransactionRecord,
  BlockchainTransactionStatus
} from '../types';
import { countTransaction } from '../utils/telemetry';
import { BlockchainStore, errorText } from './blockchain-store';

const logger = createLogger('blockchain');

/** How long a transaction may stay without a hash before it counts as never sent. */
const UNSENT_AFTER = 5 * 60_000;

/** How long the delivery of an event is left to its queued job before it is queued again. */
const REDELIVER_AFTER = 60_000;

/** What a transaction is stored with before it is sent. */
export type TrackedTransaction = {
  network: string;
  wallet: string;
  fromAddress: string;
  toAddress: string;
  value: bigint;
  nonce: number;
  token?: string;
  contract?: string;
  functionName?: string;
  reference?: string;
  metadata?: Record<string, unknown>;
};

const FINAL: BlockchainTransactionStatus[] = ['confirmed', 'failed', 'dropped'];

/** Hands the delivery of a stored record to a job of the queue, `false` without a queue. */
export type QueueDelivery = (
  kind: 'transaction' | 'event',
  id: string
) => Promise<boolean>;

/**
 * Stores the transactions the application sends as `BlockchainTransaction` records, before they are broadcast, and
 * follows them on their network until they are final: `confirmed` with the confirmations of the network, `failed`
 * when they reverted, `dropped` when no node knows them anymore. A final transaction is told to the handlers of
 * `onBlockchainTransaction` at least once, by a job of the `blockchain` queue when there is one.
 */
export class TransactionTracker {
  /** @internal */
  private readonly _networks = networkRegistry();

  constructor(
    private readonly _store: BlockchainStore,
    private readonly _queue: QueueDelivery
  ) {}

  /** Tells whether the transactions are stored: `blockchain.transactions.enabled` with their table. */
  public enabled(): boolean {
    return (
      blockchainTransactionsConfig.ENABLED && this._store.transactions.exists()
    );
  }

  /**
   * Stores a transaction about to be sent, with its nonce.
   *
   * @param {TrackedTransaction} transaction - The transaction.
   * @return {Promise<BlockchainTransactionRecord | undefined>} The record, `undefined` when they are not stored.
   */
  public async begin(
    transaction: TrackedTransaction
  ): Promise<BlockchainTransactionRecord | undefined> {
    if (!this.enabled()) {
      return undefined;
    }
    return this._store.transactions.create({
      ...transaction,
      value: transaction.value.toString(),
      status: 'pending'
    });
  }

  /** Stores the hash of a transaction that was sent. */
  public async submitted(id: string, hash: string): Promise<void> {
    await this._store.transactions.updateWhere(
      { id, status: 'pending' },
      { hash, status: 'submitted', submittedAt: new Date() }
    );
  }

  /** Marks a transaction its network refused as failed, final at once, without an event: its call threw. */
  public async rejected(id: string, error: unknown): Promise<void> {
    await this._store.transactions.updateWhere(
      { id, status: 'pending' },
      {
        status: 'failed',
        notifiedStatus: 'failed',
        lastError: errorText(error),
        finalizedAt: new Date()
      }
    );
  }

  /**
   * Returns a stored transaction.
   *
   * @param {string} id - The ID of its record.
   * @return {Promise<BlockchainTransactionRecord>} The record.
   * @throws {BlockchainError} `BLOCKCHAIN_TRANSACTION_NOT_FOUND` for an unknown ID.
   */
  public async get(id: string): Promise<BlockchainTransactionRecord> {
    const record = await this._store.transactions.findById(id);
    if (!record) {
      throw new BlockchainError(
        ErrorCode.BlockchainTransactionNotFound,
        `Blockchain transaction ${id} not found`,
        { id }
      );
    }
    return record;
  }

  /**
   * Reads the transactions that are not final from their networks again, moving the ones that became final, and
   * queues the events no job delivered.
   *
   * @param {Date} now - The time of the run.
   * @param {number} batchSize - The most transactions read at once.
   * @return {Promise<number>} The number of transactions that became final.
   */
  public async monitor(now: Date, batchSize: number): Promise<number> {
    if (!this.enabled()) {
      return 0;
    }
    let finalized = 0;
    const open = await this._store.transactions.list(
      { status: { in: ['pending', 'submitted'] } },
      { orderBy: { updatedAt: 'asc' }, take: batchSize }
    );
    for (const record of open) {
      try {
        finalized += (await this.refresh(record, now)) ? 1 : 0;
      } catch (e) {
        logger.warn(
          { err: e, id: record.id, network: record.network },
          'Reading a blockchain transaction failed'
        );
      }
    }
    const undelivered = await this._store.transactions.list(
      {
        status: { in: FINAL },
        finalizedAt: { lt: new Date(now.getTime() - REDELIVER_AFTER) },
        notifiedStatus: null,
        notifyAttempts: {
          lt: blockchainTransactionsConfig.EVENT_MAX_ATTEMPTS
        }
      },
      { orderBy: { updatedAt: 'asc' }, take: batchSize }
    );
    for (const record of undelivered) {
      await this.notify(record.id);
    }
    return finalized;
  }

  /**
   * Deletes the final transactions older than their retention.
   *
   * @param {Date} now - The time of the run.
   * @return {Promise<number>} The number of deleted records.
   */
  public async prune(now: Date): Promise<number> {
    const retention = blockchainTransactionsConfig.RETENTION;
    if (!this.enabled() || retention <= 0) {
      return 0;
    }
    return this._store.transactions.deleteWhere({
      status: { in: FINAL },
      finalizedAt: { lt: new Date(now.getTime() - retention) }
    });
  }

  /**
   * Tells the handlers of a final transaction, once: the record is marked as told when every handler returned.
   *
   * @param {string} id - The ID of the record.
   * @throws The error of a handler, for the queue to retry the job.
   */
  public async deliver(id: string): Promise<void> {
    const record = await this._store.transactions.findById(id);
    if (
      !record ||
      !FINAL.includes(record.status) ||
      record.notifiedStatus === record.status
    ) {
      return;
    }
    const event: BlockchainTransactionEvent = {
      type: record.status as BlockchainTransactionEvent['type'],
      transaction: record
    };
    try {
      for (const handler of blockchainTransactionHandlers()) {
        await handler(event);
      }
    } catch (e) {
      await this._store.transactions.updateWhere(
        { id },
        {
          notifyAttempts: record.notifyAttempts + 1,
          lastError: errorText(e)
        }
      );
      throw e;
    }
    await this._store.transactions.updateWhere(
      { id },
      { notifiedStatus: record.status }
    );
  }

  /**
   * Reads a transaction from its network and moves it when it became final.
   *
   * @internal
   */
  private async refresh(
    record: BlockchainTransactionRecord,
    now: Date
  ): Promise<boolean> {
    const age =
      now.getTime() -
      new Date(record.submittedAt ?? record.createdAt).getTime();
    if (!record.hash) {
      // The process stopped between storing the record and storing the hash of the sent transaction
      return (
        age > UNSENT_AFTER &&
        this.finalize(record, 'failed', {
          lastError: `No hash was stored: check the nonce ${record.nonce} of ${record.fromAddress} on the network`
        })
      );
    }
    const driver = await this._networks.driver(record.network);
    const transaction = await driver.getTransaction(record.hash);
    if (!transaction) {
      return (
        age > blockchainTransactionsConfig.DROP_AFTER &&
        this.finalize(record, 'dropped', {})
      );
    }
    if (transaction.status === 'failed') {
      return this.finalize(record, 'failed', {
        blockNumber: transaction.blockNumber,
        fee: transaction.fee?.toString(),
        lastError: 'The transaction reverted'
      });
    }
    if (
      transaction.status === 'confirmed' &&
      transaction.confirmations >= Math.max(driver.network.confirmations, 1)
    ) {
      return this.finalize(record, 'confirmed', {
        blockNumber: transaction.blockNumber,
        fee: transaction.fee?.toString()
      });
    }
    return false;
  }

  /** Moves a transaction to a final status, when no other run did, and tells its handlers. @internal */
  private async finalize(
    record: BlockchainTransactionRecord,
    status: 'confirmed' | 'failed' | 'dropped',
    data: Partial<BlockchainTransactionRecord>
  ): Promise<boolean> {
    const moved = await this._store.transactions.updateWhere(
      { id: record.id, status: record.status },
      { ...data, status, finalizedAt: new Date() }
    );
    if (!moved) {
      return false;
    }
    countTransaction(record.network, status);
    logger.debug(
      { id: record.id, network: record.network, hash: record.hash, status },
      'Blockchain transaction final'
    );
    afterCommit(() => this.notify(record.id));
    return true;
  }

  /** Delivers the event of a transaction: by a job of the queue, otherwise at once. @internal */
  private async notify(id: string): Promise<void> {
    try {
      if (!(await this._queue('transaction', id))) {
        await this.deliver(id);
      }
    } catch (e) {
      // Queued again by the next run of the monitor
      logger.warn(
        { err: e, id },
        'Delivering the event of a blockchain transaction failed'
      );
    }
  }
}
