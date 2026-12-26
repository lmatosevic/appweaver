import {
  createLogger,
  ErrorCode,
  isAppweaverError,
  MessageSendResult,
  OutboundMessage
} from '@appweaver/common';
import {
  afterCommit,
  afterRollback,
  currentTransaction
} from '@appweaver/core/internal';
import { channelRegistry } from '../channel/channel-registry';
import { messagingSentHistoryConfig } from '../config';
import { errorText, MessagingTable } from '../inbox/messaging-store';
import { MessagingChannel, OutboundMessageRecord } from '../types';
import { toOutboundRecord } from '../utils/message-util';

const logger = createLogger('messaging');

// Counted by the database, since a job does not know which of its attempts runs
const ONE_MORE = { increment: 1 } as unknown as number;

/** A message with the ID its record is stored under, as its job carries it. */
export type StoredMessage = {
  channel: string;
  message: OutboundMessage;
  /** The ID of its `OutboundMessage` record, missing for a message that is not stored */
  outboundId?: string;
};

/**
 * The stored sent messages: an `OutboundMessage` record of every message sent on a channel with `storeSent`. The record is
 * written by whoever sends the message, with the outcome of its first attempt, and updated by the later ones, so it
 * never depends on a database transaction of the code that queued the message. Storing never fails a send: a record
 * that cannot be written is logged and the message is sent without it.
 */
export class OutboundMessages {
  /** @internal */
  private readonly _table = new MessagingTable<OutboundMessageRecord>(
    'OutboundMessage'
  );
  /** @internal */
  private _warned = false;

  /** Tells whether sent messages can be stored: the model has its table, with the `@appweaver/data` module. */
  public enabled(): boolean {
    return this._table.exists();
  }

  /**
   * Tells whether a message is stored.
   *
   * @param {MessagingChannel} channel - The channel of the message.
   * @param {boolean} [store] - The `store` of the message, the `storeSent` of its channel by default.
   * @return {boolean} `true` for a message to store, `false` too when the model has no table.
   */
  public stores(
    channel: MessagingChannel,
    store: boolean = channel.storeSent
  ): boolean {
    if (!store || this.enabled()) {
      return store;
    }
    if (!this._warned) {
      this._warned = true;
      logger.warn(
        { channel: channel.name },
        'A sent message is not stored: the OutboundMessage model has no table'
      );
    }
    return false;
  }

  /** Stores that a message was sent, with what its provider answered. */
  public sent(job: StoredMessage, result: MessageSendResult): Promise<void> {
    return this.save(job, {
      status: 'sent',
      providerMessageId: result.providerMessageId?.slice(0, 512) ?? null,
      providerStatus: result.status?.slice(0, 64) ?? null,
      providerData: result.providerData ?? null,
      lastError: null,
      sentAt: new Date()
    });
  }

  /** Stores a failed attempt of a message, which is `failed` once no attempt is left and `retrying` until then. */
  public failed(
    job: StoredMessage,
    error: unknown,
    final: boolean
  ): Promise<void> {
    return this.save(job, {
      status: final ? 'failed' : 'retrying',
      lastError: errorText(error)
    });
  }

  /** Marks a stored message as failed, once its job gave up. */
  public async gaveUp(id: string | undefined): Promise<void> {
    if (!id) {
      return;
    }
    try {
      await this._table.updateWhere(
        { id, status: 'retrying' },
        { status: 'failed' }
      );
    } catch (e) {
      logger.warn({ err: e, id }, 'A sent message could not be stored');
    }
  }

  /**
   * Deletes the stored messages past the retention of their channel (`sentHistoryRetention`, `messaging.sentHistory.retention`),
   * and the oldest ones over the number it keeps (`sentHistoryMaxMessages`, `messaging.sentHistory.maxMessages`). The messages of
   * a channel that is no longer configured are deleted by the retention of the config only.
   *
   * @param {Date} now - The current time.
   * @return {Promise<number>} The number of deleted messages.
   */
  public async prune(now: Date): Promise<number> {
    if (!this.enabled()) {
      return 0;
    }
    const registry = channelRegistry();
    const names = registry.names();
    const before = (retention: number) => ({
      lt: new Date(now.getTime() - retention)
    });
    let deleted = 0;
    for (const name of names) {
      const { sentHistoryRetention, sentHistoryMaxMessages } =
        registry.channel(name);
      if (sentHistoryRetention > 0) {
        deleted += await this._table.deleteWhere({
          channel: name,
          createdAt: before(sentHistoryRetention)
        });
      }
      if (sentHistoryMaxMessages > 0) {
        // The newest message over the limit, deleted with every older one
        const [oldest] = await this._table.list(
          { channel: name },
          {
            select: { createdAt: true },
            orderBy: { createdAt: 'desc' },
            skip: sentHistoryMaxMessages,
            take: 1
          }
        );
        if (oldest) {
          deleted += await this._table.deleteWhere({
            channel: name,
            createdAt: { lte: oldest.createdAt }
          });
        }
      }
    }
    if (messagingSentHistoryConfig.RETENTION > 0) {
      deleted += await this._table.deleteWhere({
        channel: { notIn: names },
        createdAt: before(messagingSentHistoryConfig.RETENTION)
      });
    }
    return deleted;
  }

  /**
   * Stores the outcome of an attempt. Inside a database transaction, where only a message sent without a queue
   * is, the record is written once the transaction ended, however it did: the message was sent either way.
   *
   * @internal
   */
  private async save(
    job: StoredMessage,
    outcome: Partial<OutboundMessageRecord>
  ): Promise<void> {
    const id = job.outboundId;
    if (!id) {
      return;
    }
    const write = () => this.write(id, job, outcome);
    if (currentTransaction()) {
      afterCommit(write);
      afterRollback(write);
    } else {
      await write();
    }
  }

  /** @internal */
  private async write(
    id: string,
    job: StoredMessage,
    outcome: Partial<OutboundMessageRecord>
  ): Promise<void> {
    try {
      try {
        await this._table.create({
          ...toOutboundRecord(
            channelRegistry().channel(job.channel),
            job.message
          ),
          ...outcome,
          id,
          attempts: 1
        });
      } catch (e) {
        if (!isAppweaverError(e) || !e.is(ErrorCode.DatabaseUniqueViolation)) {
          throw e;
        }
        // A later attempt of its job
        await this._table.updateWhere(
          { id },
          { ...outcome, attempts: ONE_MORE }
        );
      }
    } catch (e) {
      logger.warn(
        { err: e, channel: job.channel, id },
        'A sent message could not be stored'
      );
    }
  }
}
