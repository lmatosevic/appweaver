import { ResourceClient } from '@appweaver/common';
import { injectService } from '@appweaver/core';
import { toDatabaseError } from '@appweaver/data';
import {
  InboundMessageDeliveryRecord,
  InboundMessageRecord,
  MessageCursorRecord
} from '../types';

/** The condition of a query of the database client. */
export type Where = Record<string, unknown>;

/** How long the delivery of a stored message is left to its job or handler before it is handed out again. */
export const REDELIVER_AFTER = 60_000;

type ListOptions = {
  /** The columns to read, all of them by default */
  select?: Record<string, true>;
  orderBy?: Record<string, 'asc' | 'desc'>;
  skip?: number;
  take?: number;
};

/**
 * The records of a messaging model, read and written with the database client of its service, so inside the current
 * transaction, and without the policies keeping the routes from them.
 */
export class MessagingTable<T extends { id: string }> {
  constructor(private readonly _model: string) {}

  /** Tells whether the model has a table: the inbox is on, with the `@appweaver/data` module. */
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

  /** The IDs of the records matching a condition, without reading the records. */
  public async ids(where: Where, take: number): Promise<string[]> {
    const records = await this.run<{ id: string }[]>((client) =>
      client.findMany({ where, select: { id: true }, take })
    );
    return records.map(({ id }) => id);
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

/** The tables of the messaging models. */
export class MessagingStore {
  public readonly messages = new MessagingTable<InboundMessageRecord>(
    'InboundMessage'
  );
  public readonly deliveries = new MessagingTable<InboundMessageDeliveryRecord>(
    'InboundMessageDelivery'
  );
  public readonly cursors = new MessagingTable<MessageCursorRecord>(
    'MessageCursor'
  );

  /** Tells whether the messages are stored: every model of the inbox has its table. */
  public exists(): boolean {
    return (
      this.messages.exists() &&
      this.deliveries.exists() &&
      this.cursors.exists()
    );
  }
}

/** The message of an error, short enough for the `lastError` of a record. */
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    2000
  );
}
