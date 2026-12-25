import { createLogger } from '@appweaver/common';
import { leaseEnd, leaseFree, withLease } from '@appweaver/core/internal';
import { runTransaction } from '@appweaver/data';
import { blockchainEventsConfig } from '../config';
import {
  ContractListener,
  contractListeners
} from '../contract/contract-listeners';
import { ContractRegistry } from '../contract/contract-registry';
import { BlockchainDriver } from '../driver/blockchain-driver';
import { MOCK_NETWORK, networkRegistry } from '../driver/network-registry';
import { BlockchainCursorRecord, ContractEvent } from '../types';
import { countContractEvent, traceBlockchainCall } from '../utils/telemetry';
import { toJsonValue } from '../utils/unit-util';
import {
  BlockchainStore,
  Dispatch,
  errorText,
  REDELIVER_AFTER
} from './blockchain-store';

const logger = createLogger('blockchain');

/** The most ranges of blocks a run reads for a listener, the rest left to the next runs. */
const MAX_RANGES = 20;

/**
 * Reads the events of the listeners of `onContractEvent` from their networks: the blocks after the cursor of a
 * listener, up to the last block with the confirmations of the network, are read in ranges, their events stored as
 * `BlockchainEvent` records in one transaction with the cursor, then handed to the handler of the listener, by a job
 * of the `blockchain` queue when there is one.
 */
export class EventPoller {
  /** @internal */
  private readonly _networks = networkRegistry();
  /** @internal */
  private readonly _contracts = new ContractRegistry();

  constructor(
    private readonly _store: BlockchainStore,
    private readonly _dispatch: Dispatch
  ) {}

  /** Tells whether the events are stored: `blockchain.events.enabled` with their tables. */
  public enabled(): boolean {
    return (
      blockchainEventsConfig.ENABLED &&
      this._store.events.exists() &&
      this._store.cursors.exists()
    );
  }

  /**
   * Reads the new events of every listener, one failing listener not keeping the others from theirs.
   *
   * @return {Promise<number>} The number of events stored.
   */
  public async poll(): Promise<number> {
    if (!this.enabled()) {
      return 0;
    }
    let stored = 0;
    for (const listener of contractListeners().values()) {
      try {
        stored += await this.pollListener(listener);
      } catch (e) {
        logger.warn(
          { err: e, listener: listener.name },
          'Reading the events of a contract listener failed'
        );
      }
    }
    return stored;
  }

  /**
   * Reads the new events of a listener, from its cursor to the last final block.
   *
   * @param {ContractListener} listener - The listener.
   * @return {Promise<number>} The number of events stored.
   */
  public async pollListener(listener: ContractListener): Promise<number> {
    const driver = await this._networks.driver(listener.network);
    const network = driver.network.name;
    const contract = this._contracts.resolve(listener.contract, driver);
    const head = await traceBlockchainCall(
      driver.network,
      'getBlockNumber',
      () => driver.getBlockNumber()
    );
    const safe =
      head - BigInt(listener.confirmations ?? driver.network.confirmations);

    let cursor = await this._store.cursors.find({
      network,
      listener: listener.name
    });
    if (!cursor) {
      const start =
        listener.fromBlock !== undefined ? listener.fromBlock - 1n : safe;
      cursor = await this._store.cursors.create({
        network,
        listener: listener.name,
        blockNumber: start < -1n ? -1n : start
      });
    } else if (await this.chainRestarted(driver, cursor)) {
      const restarted = await this.restartCursor(listener, cursor);
      if (!restarted) {
        // Another instance moved the cursor
        return 0;
      }
      cursor = restarted;
    }

    let stored = 0;
    let from = BigInt(cursor.blockNumber) + 1n;
    let size = BigInt(blockchainEventsConfig.BLOCK_RANGE);
    for (let range = 0; range < MAX_RANGES && from <= safe; range++) {
      const last = from + size - 1n;
      const to = last < safe ? last : safe;
      let events: ContractEvent[];
      try {
        events = await traceBlockchainCall(driver.network, 'getEvents', () =>
          driver.getEvents({
            ...contract,
            event: listener.event,
            filter: listener.filter,
            fromBlock: from,
            toBlock: to
          })
        );
      } catch (e) {
        // A node refuses a range with too many events or blocks: the half of it is read, down to one block
        if (to === from) {
          throw e;
        }
        size = (to - from + 1n) / 2n;
        range--;
        continue;
      }
      const ids = await this.store(
        network,
        listener.name,
        cursor.id,
        from - 1n,
        to,
        events
      );
      if (!ids) {
        // Another instance moved the cursor
        break;
      }
      stored += ids.length;
      for (const id of ids) {
        countContractEvent(network, listener.name, 'received');
        await this._dispatch('event', id);
      }
      from = to + 1n;
    }
    return stored;
  }

  /**
   * Hands a stored event to the handler of its listener, and marks it as processed. A failing handler is counted,
   * the event marked as failed after `blockchain.events.maxAttempts`.
   *
   * @param {string} id - The ID of the event record.
   * @throws The error of the handler while attempts are left, for the queue to retry the job.
   */
  public async process(id: string): Promise<void> {
    const record = await this._store.events.findById(id);
    if (!record || record.status !== 'received') {
      return;
    }
    const listener = contractListeners().get(record.listener);
    if (!listener) {
      // Kept as received, for a listener registered again
      return;
    }
    const held = { id, status: 'received' };
    const taken = await this._store.events.updateWhere(
      { ...held, ...leaseFree() },
      { leasedUntil: leaseEnd() }
    );
    if (!taken) {
      // The handler of another job or instance runs it
      return;
    }
    const attempts = record.attempts + 1;
    try {
      await withLease(
        (leasedUntil) => this._store.events.updateWhere(held, { leasedUntil }),
        async () => listener.handler(record)
      );
    } catch (e) {
      const failed = attempts >= blockchainEventsConfig.MAX_ATTEMPTS;
      await this._store.events.updateWhere(held, {
        attempts,
        lastError: errorText(e),
        leasedUntil: null,
        ...(failed ? { status: 'failed' as const } : {})
      });
      countContractEvent(
        record.network,
        record.listener,
        failed ? 'failed' : 'retried'
      );
      if (failed) {
        logger.error(
          { err: e, id, listener: record.listener },
          'Handling a contract event failed, the event is marked as failed'
        );
        return;
      }
      throw e;
    }
    await this._store.events.updateWhere(held, {
      status: 'processed',
      attempts,
      leasedUntil: null,
      processedAt: new Date()
    });
    countContractEvent(record.network, record.listener, 'processed');
  }

  /**
   * Hands the stored events no job finished to their handlers again.
   *
   * @param {Date} now - The time of the run.
   * @param {number} batchSize - The most events handed at once.
   * @return {Promise<number>} The number of events handed.
   */
  public async requeue(now: Date, batchSize: number): Promise<number> {
    const listeners = [...contractListeners().keys()];
    if (!this.enabled() || !listeners.length) {
      return 0;
    }
    const events = await this._store.events.list(
      {
        status: 'received',
        listener: { in: listeners },
        updatedAt: { lt: new Date(now.getTime() - REDELIVER_AFTER) },
        // Not the ones whose handler runs
        ...leaseFree(now)
      },
      { orderBy: { createdAt: 'asc' }, take: batchSize }
    );
    for (const event of events) {
      await this._dispatch('event', event.id);
    }
    return events.length;
  }

  /**
   * Deletes the processed events older than their retention.
   *
   * @param {Date} now - The time of the run.
   * @return {Promise<number>} The number of deleted records.
   */
  public async prune(now: Date): Promise<number> {
    const retention = blockchainEventsConfig.RETENTION;
    if (!this.enabled() || retention <= 0) {
      return 0;
    }
    return this._store.events.deleteWhere({
      status: 'processed',
      processedAt: { lt: new Date(now.getTime() - retention) }
    });
  }

  /**
   * Tells whether the chain started again after the cursor was last moved. Only the mock chain does: it is kept in
   * the process, its cursors in the database, so they would skip the first blocks of the next process.
   * @internal
   */
  private async chainRestarted(
    driver: BlockchainDriver,
    cursor: BlockchainCursorRecord
  ): Promise<boolean> {
    if (driver.network.driver !== MOCK_NETWORK) {
      return false;
    }
    const genesis = await driver.getBlock('earliest');
    return genesis !== null && cursor.updatedAt < genesis.timestamp;
  }

  /**
   * Moves the cursor before the first block of a chain started again, every event of it being new to the listener.
   *
   * @return {Promise<BlockchainCursorRecord | undefined>} The moved cursor, `undefined` when another run moved it.
   * @internal
   */
  private async restartCursor(
    listener: ContractListener,
    cursor: BlockchainCursorRecord
  ): Promise<BlockchainCursorRecord | undefined> {
    const blockNumber = (listener.fromBlock ?? 0n) - 1n;
    const moved = await this._store.cursors.updateWhere(
      { id: cursor.id, blockNumber: cursor.blockNumber },
      { blockNumber }
    );
    if (!moved) {
      return undefined;
    }
    logger.debug(
      { listener: listener.name, network: cursor.network },
      'The mock chain started again, reading the events of the listener from its first block'
    );
    return { ...cursor, blockNumber };
  }

  /**
   * Stores the events of a range of blocks and moves the cursor past it, in one transaction.
   *
   * @return {Promise<string[] | undefined>} The IDs of the new events, `undefined` when the cursor was moved by
   * another run.
   * @internal
   */
  private store(
    network: string,
    listener: string,
    cursorId: string,
    previous: bigint,
    to: bigint,
    events: ContractEvent[]
  ): Promise<string[] | undefined> {
    return runTransaction(async () => {
      const moved = await this._store.cursors.updateWhere(
        { id: cursorId, blockNumber: previous },
        { blockNumber: to }
      );
      if (!moved) {
        return undefined;
      }
      const ids: string[] = [];
      for (const event of events) {
        const key = {
          network,
          listener,
          transactionHash: event.transactionHash,
          logIndex: event.logIndex
        };
        // Looked up first, since a violated constraint would end the transaction
        if (await this._store.events.find(key)) {
          continue;
        }
        const record = await this._store.events.create({
          ...key,
          address: event.address,
          event: event.event,
          args: toJsonValue(event.args) as Record<string, unknown>,
          blockNumber: event.blockNumber,
          blockHash: event.blockHash,
          status: 'received'
        });
        ids.push(record.id);
      }
      return ids;
    });
  }
}
