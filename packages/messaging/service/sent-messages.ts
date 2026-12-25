import {
  createLogger,
  MessageSendResult,
  OutboundMessage
} from '@appweaver/common';
import { channelRegistry } from '../channel/channel-registry';
import { messagingSentConfig } from '../config';
import { errorText, MessagingTable } from '../inbox/messaging-store';
import { MessagingChannel, SentMessageRecord } from '../types';
import { toSentRecord } from '../utils/message-util';

const logger = createLogger('messaging');

// Counted by the database, since a job does not know which of its attempts runs
const ONE_MORE = { increment: 1 } as unknown as number;

/**
 * The stored sent messages: a `SentMessage` record of every message sent on a channel with `storeSent`, written
 * before the message is queued and completed with what its provider answered. Storing never fails a send: a record
 * that cannot be written is logged and the message is sent without it.
 */
export class SentMessages {
  /** @internal */
  private readonly _table = new MessagingTable<SentMessageRecord>(
    'SentMessage'
  );
  /** @internal */
  private readonly _missing = new Set<string>();

  /** Tells whether sent messages can be stored: the model has its table, with the `@appweaver/data` module. */
  public enabled(): boolean {
    return this._table.exists();
  }

  /**
   * Stores a message about to be sent, as `queued`.
   *
   * @param {MessagingChannel} channel - The channel of the message.
   * @param {OutboundMessage} message - The message, as its driver sends it.
   * @param {boolean} [store] - The `store` of the message, the `storeSent` of its channel by default.
   * @return {Promise<string | undefined>} The ID of the record, `undefined` for a message that is not stored.
   */
  public async record(
    channel: MessagingChannel,
    message: OutboundMessage,
    store: boolean = channel.storeSent
  ): Promise<string | undefined> {
    if (!store) {
      return undefined;
    }
    if (!this.enabled()) {
      if (!this._missing.has(channel.name)) {
        this._missing.add(channel.name);
        logger.warn(
          { channel: channel.name },
          'The sent messages of the channel are not stored: the SentMessage model has no table'
        );
      }
      return undefined;
    }
    try {
      const { id } = await this._table.create(toSentRecord(channel, message));
      return id;
    } catch (e) {
      logger.warn(
        { err: e, channel: channel.name },
        'A sent message could not be stored, it is sent without its record'
      );
      return undefined;
    }
  }

  /** Marks a stored message as sent, with what its provider answered. */
  public async sent(
    id: string | undefined,
    result: MessageSendResult
  ): Promise<void> {
    await this.update(id, {
      status: 'sent',
      attempts: ONE_MORE,
      providerMessageId: result.providerMessageId?.slice(0, 512) ?? null,
      providerStatus: result.status?.slice(0, 64) ?? null,
      providerData: result.providerData ?? null,
      lastError: null,
      sentAt: new Date()
    });
  }

  /** Stores a failed attempt of a stored message, which is `failed` once no attempt is left. */
  public async failed(
    id: string | undefined,
    error: unknown,
    final: boolean
  ): Promise<void> {
    await this.update(id, {
      attempts: ONE_MORE,
      lastError: errorText(error),
      ...(final ? { status: 'failed' as const } : {})
    });
  }

  /** Marks a stored message as failed: its job gave up, or it could not be queued. */
  public async gaveUp(id: string | undefined, error?: unknown): Promise<void> {
    await this.update(id, {
      status: 'failed',
      ...(error === undefined ? {} : { lastError: errorText(error) })
    });
  }

  /**
   * Deletes the stored messages past the retention of their channel (`sentRetention`, `messaging.sent.retention`),
   * and the oldest ones over the number it keeps (`sentMaxMessages`, `messaging.sent.maxMessages`). The messages of
   * a channel that is no longer configured are deleted by the retention of the config.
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
      const { sentRetention, sentMaxMessages } = registry.channel(name);
      if (sentRetention > 0) {
        deleted += await this._table.deleteWhere({
          channel: name,
          createdAt: before(sentRetention)
        });
      }
      if (sentMaxMessages > 0) {
        // The newest message over the limit, deleted with every older one
        const [oldest] = await this._table.list(
          { channel: name },
          { orderBy: { createdAt: 'desc' }, skip: sentMaxMessages, take: 1 }
        );
        if (oldest) {
          deleted += await this._table.deleteWhere({
            channel: name,
            createdAt: { lte: oldest.createdAt }
          });
        }
      }
    }
    if (messagingSentConfig.RETENTION > 0) {
      deleted += await this._table.deleteWhere({
        channel: { notIn: names },
        createdAt: before(messagingSentConfig.RETENTION)
      });
    }
    return deleted;
  }

  /** @internal */
  private async update(
    id: string | undefined,
    data: Partial<SentMessageRecord>
  ): Promise<void> {
    if (!id) {
      return;
    }
    try {
      await this._table.updateWhere({ id }, data);
    } catch (e) {
      logger.warn({ err: e, id }, 'A stored sent message could not be updated');
    }
  }
}
