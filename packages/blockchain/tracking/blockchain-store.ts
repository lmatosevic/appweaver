import { ResourceClient } from '@appweaver/common';
import { injectService } from '@appweaver/core';
import { toDatabaseError } from '@appweaver/data';
import {
  BlockchainCursorRecord,
  BlockchainEventRecord,
  BlockchainTransactionRecord
} from '../types';

/** The condition of a query of the database client. */
export type Where = Record<string, unknown>;

/** How long the delivery of a stored record is left to its queued job before it is handed out again. */
export const REDELIVER_AFTER = 60_000;

/**
 * Hands a stored record to its handlers: by a job of the `blockchain` queue, otherwise at once. A failure is logged,
 * the record handed out again by the next run of its maintenance job.
 */
export type Dispatch = (
  kind: 'transaction' | 'event',
  id: string
) => Promise<void>;

type ListOptions = {
  orderBy?: Record<string, 'asc' | 'desc'>;
  take?: number;
};

/**
 * The records of a blockchain model, read and written with the database client of its service, so inside the current
 * transaction, and without the policies keeping the routes from them.
 */
export class BlockchainTable<T extends { id: string }> {
  constructor(private readonly _model: string) {}

  /** Tells whether the model has a table: its feature is on, with the `@appweaver/data` module. */
  public exists(): boolean {
    return injectService(this._model, false) !== undefined;
  }

  public create(data: Partial<T>): Promise<T> {
    return this.run((client) => client.create({ data }));
  }

  public findById(id: string): Promise<T | null> {
    return this.find({ id });
  }

  public find(where: Where): Promise<T | null> {
    return this.run((client) => client.findFirst({ where }));
  }

  public list(where: Where, options: ListOptions = {}): Promise<T[]> {
    return this.run((client) => client.findMany({ where, ...options }));
  }

  /**
   * Updates the records matching a condition, the compare-and-set of a state.
   *
   * @return {Promise<number>} The number of updated records, `0` when another call changed them first.
   */
  public async updateWhere(where: Where, data: Partial<T>): Promise<number> {
    const { count } = await this.run<{ count: number }>((client) =>
      client.updateMany({ where, data })
    );
    return count;
  }

  public async deleteWhere(where: Where): Promise<number> {
    const { count } = await this.run<{ count: number }>((client) =>
      client.deleteMany({ where })
    );
    return count;
  }

  /** @internal */
  private async run<R>(
    query: (client: ResourceClient) => Promise<unknown>
  ): Promise<R> {
    try {
      return (await query(injectService(this._model).client)) as R;
    } catch (e) {
      throw toDatabaseError(e, this._model);
    }
  }
}

/** The tables of the blockchain models. */
export class BlockchainStore {
  public readonly transactions =
    new BlockchainTable<BlockchainTransactionRecord>('BlockchainTransaction');
  public readonly events = new BlockchainTable<BlockchainEventRecord>(
    'BlockchainEvent'
  );
  public readonly cursors = new BlockchainTable<BlockchainCursorRecord>(
    'BlockchainCursor'
  );
}

/** The message of an error, short enough for the `lastError` of a record. */
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    2000
  );
}
