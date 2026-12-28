import { BlockchainError, createLogger, ErrorCode } from '@appweaver/common';
import { leaseEnd, leaseFree, withLease } from '@appweaver/core/internal';
import { blockchainTransactionsConfig } from '../config';
import { BlockchainDriver } from '../driver/blockchain-driver';
import { networkRegistry } from '../driver/network-registry';
import { blockchainTransactionHandlers } from '../service/transaction-handlers';
import {
  BlockchainTransactionEvent,
  BlockchainTransactionRecord,
  BlockchainTransactionStatus
} from '../types';
import { countTransaction } from '../utils/telemetry';
import { isFinal } from '../utils/transaction-util';
import {
  BlockchainStore,
  Dispatch,
  errorText,
  REDELIVER_AFTER
} from './blockchain-store';

const logger = createLogger('blockchain');

/** What a signed transaction is stored with before it is sent. */
export type TrackedTransaction = {
  network: string;
  wallet: string;
  fromAddress: string;
  toAddress: string;
  value: bigint;
  nonce: number;
  hash: string;
  token?: string;
  contract?: string;
  functionName?: string;
  reference?: string;
  metadata?: Record<string, unknown>;
};

const FINAL: BlockchainTransactionStatus[] = ['confirmed', 'failed', 'dropped'];

/** The deepest block a nonce is read at, since most nodes keep the state of the last 128 blocks only. */
const MAX_NONCE_DEPTH = 100;

/**
 * Stores the transactions the application sends as `BlockchainTransaction` records, signed and with their hash before
 * they are broadcast, and follows them by it on their network until they are final: `confirmed` or `failed` (reverted)
 * with the confirmations of the network, `dropped` when another transaction took their nonce. A final transaction is
 * told to the handlers of `onBlockchainTransaction` at least once, by a job of the `blockchain` queue when there is
 * one.
 */
export class TransactionTracker {
  /** @internal */
  private readonly _networks = networkRegistry();
  /** The transactions no node knows whose nonce is still free, each one logged once. @internal */
  private readonly _missing = new Set<string>();

  constructor(
    private readonly _store: BlockchainStore,
    private readonly _dispatch: Dispatch
  ) {}

  /** Tells whether the transactions are stored: `blockchain.transactions.enabled` with their table. */
  public enabled(): boolean {
    return (
      blockchainTransactionsConfig.ENABLED && this._store.transactions.exists()
    );
  }

  /**
   * Stores a signed transaction about to be sent, with its nonce and its hash.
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

  /** Marks a transaction as accepted by a node. */
  public async submitted(id: string): Promise<void> {
    await this._store.transactions.updateWhere(
      { id, status: 'pending' },
      { status: 'submitted', submittedAt: new Date() }
    );
  }

  /** Stores why no node answered the broadcast of a transaction, which stays pending: it may have been sent. */
  public async unanswered(id: string, error: unknown): Promise<void> {
    await this._store.transactions.updateWhere(
      { id, status: 'pending' },
      { lastError: errorText(error) }
    );
  }

  /** Marks a transaction a node refused as failed, final at once, without an event: its call threw. */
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
    // A network failing once is left to the next run, so a node that hangs holds back only its own transactions
    const failing = new Set<string>();
    // No bound on the first page: an empty string is no value of a UUID column
    let after: string | undefined;
    for (;;) {
      const open = await this._store.transactions.list(
        {
          status: { in: ['pending', 'submitted'] },
          ...(after ? { id: { gt: after } } : {})
        },
        { orderBy: { id: 'asc' }, take: batchSize }
      );
      for (const record of open) {
        if (failing.has(record.network)) {
          continue;
        }
        try {
          finalized += (await this.refresh(record, now)) ? 1 : 0;
        } catch (e) {
          failing.add(record.network);
          logger.warn(
            { err: e, id: record.id, network: record.network },
            'Reading a blockchain transaction failed'
          );
        }
      }
      if (open.length < batchSize) {
        break;
      }
      after = open[open.length - 1].id;
    }
    const undelivered = await this._store.transactions.list(
      {
        status: { in: FINAL },
        finalizedAt: { lt: new Date(now.getTime() - REDELIVER_AFTER) },
        notifiedStatus: null,
        notifyAttempts: {
          lt: blockchainTransactionsConfig.EVENT_MAX_ATTEMPTS
        },
        // Not the ones whose handlers run
        ...leaseFree(now)
      },
      { orderBy: { updatedAt: 'asc' }, take: batchSize }
    );
    for (const record of undelivered) {
      await this._dispatch('transaction', record.id);
    }
    return finalized;
  }

  /**
   * Deletes the final transactions older than their retention, but the ones whose event was not delivered.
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
      notifiedStatus: { not: null },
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
    const taken = await this._store.transactions.updateWhere(
      { id, notifiedStatus: record.notifiedStatus, ...leaseFree() },
      { leasedUntil: leaseEnd() }
    );
    if (!taken) {
      // The handlers of another job or instance run
      return;
    }
    const event: BlockchainTransactionEvent = {
      type: record.status as BlockchainTransactionEvent['type'],
      transaction: record
    };
    try {
      await withLease(
        // Only while its event is not delivered, like the claim
        (leasedUntil) =>
          this._store.transactions.updateWhere(
            { id, notifiedStatus: record.notifiedStatus },
            { leasedUntil }
          ),
        async () => {
          for (const handler of blockchainTransactionHandlers()) {
            await handler(event);
          }
        }
      );
    } catch (e) {
      const notifyAttempts = record.notifyAttempts + 1;
      await this._store.transactions.updateWhere(
        { id },
        { notifyAttempts, lastError: errorText(e), leasedUntil: null }
      );
      if (notifyAttempts >= blockchainTransactionsConfig.EVENT_MAX_ATTEMPTS) {
        logger.error(
          { err: e, id, network: record.network, hash: record.hash },
          'Delivering the event of a blockchain transaction failed, given up'
        );
      }
      throw e;
    }
    await this._store.transactions.updateWhere(
      { id },
      { notifiedStatus: record.status, leasedUntil: null }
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
    const driver = await this._networks.driver(record.network);
    const transaction = await driver.getTransaction(record.hash);
    if (!transaction) {
      const age =
        now.getTime() -
        new Date(record.submittedAt ?? record.createdAt).getTime();
      return (
        age > blockchainTransactionsConfig.DROP_AFTER &&
        (await this.replaced(record, driver)) &&
        this.finalize(record, 'dropped', {})
      );
    }
    if (!isFinal(transaction, driver.network.confirmations)) {
      return false;
    }
    return this.finalize(
      record,
      transaction.status === 'failed' ? 'failed' : 'confirmed',
      {
        blockNumber: transaction.blockNumber,
        fee: transaction.fee?.toString(),
        ...(transaction.status === 'failed'
          ? { lastError: 'The transaction reverted' }
          : {})
      }
    );
  }

  /**
   * Tells whether another transaction took the nonce of one no node knows, for good. Until then another node may still
   * hold it and mine it, so it is not dropped: sending it again would pay twice.
   *
   * @internal
   */
  private async replaced(
    record: BlockchainTransactionRecord,
    driver: BlockchainDriver
  ): Promise<boolean> {
    const next = await driver.getNonce(record.fromAddress, {
      confirmations: Math.min(
        Math.max(driver.network.confirmations, 1),
        MAX_NONCE_DEPTH
      )
    });
    if (next <= record.nonce) {
      if (!this._missing.has(record.id)) {
        this._missing.add(record.id);
        logger.warn(
          { id: record.id, network: record.network, nonce: record.nonce },
          'No node knows a sent blockchain transaction, kept open until its nonce is used'
        );
      }
      return false;
    }
    // The transaction itself may have used it, unknown to a node behind the others
    return !(await driver.getTransaction(record.hash));
  }

  /** Moves a transaction to a final status, when no other run did, and tells its handlers. @internal */
  private async finalize(
    record: BlockchainTransactionRecord,
    status: 'confirmed' | 'failed' | 'dropped',
    data: Partial<BlockchainTransactionRecord>
  ): Promise<boolean> {
    this._missing.delete(record.id);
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
    await this._dispatch('transaction', record.id);
    return true;
  }
}
