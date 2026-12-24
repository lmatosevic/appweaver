import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  HEALTH_CHECK,
  HealthCheckConfig,
  HealthCheckResult,
  IHealthCheck,
  InboundMessage,
  LIFECYCLE,
  MessageAcknowledgement,
  MessageAttachmentContent,
  MessageChannel,
  MessagePage,
  MessageQuery,
  MessagingError,
  OnDestroy,
  OnInit,
  Queue
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { channelRegistry } from '../channel/channel-registry';
import { messagingConfig } from '../config';
import type { MessagingInbox } from '../inbox/messaging-inbox';
import { deliveryMode } from '../utils/message-util';
import { traceMessagingCall } from '../utils/telemetry';
import { listensOn, messageListeners } from './message-handlers';

const logger = createLogger('messaging');

const INBOX = 'MessagingInbox';

/** What each way of receiving needs of a driver. */
const RECEIVE_CAPABILITIES = {
  watch: ['watch', 'poll'],
  poll: ['poll'],
  webhook: ['webhook']
} as const;

/**
 * The received messages of the application, on the channels of the `messaging.channels` config: reading the messages
 * of a channel on demand from its provider, and with the `@appweaver/data` module the stored inbox handing the new
 * ones to the listeners of `onMessage`. Sending goes through `EmailService` and `SmsService`.
 */
export class MessagingService implements OnInit, OnDestroy, IHealthCheck {
  static [LIFECYCLE] = true;
  static [HEALTH_CHECK] = true;

  /** @internal */
  private readonly _channels = channelRegistry();

  /**
   * Checks that the channels and the listeners are valid, and that what the listeners are stored in is there.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` listing the invalid entries.
   */
  public async onInit(): Promise<void> {
    const errors = [
      ...this._channels.validate(),
      ...(await this.validateListeners())
    ];
    if (errors.length) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `Invalid messaging config: ${errors.join('; ')}`,
        { errors }
      );
    }
    logger.debug({ channels: this._channels.names() }, 'Messaging ready');
  }

  public async onDestroy(): Promise<void> {
    await this._channels.close();
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    for (const name of messagingConfig.HEALTH_CHECK_CHANNELS) {
      const result = await (await this._channels.driver(name)).checkHealth();
      if (!result.success) {
        return { ...result, message: `${name}: ${result.message ?? 'failed'}` };
      }
    }
    return { success: true };
  }

  public checkHealthConfig(): HealthCheckConfig {
    return { name: 'messaging' };
  }

  /**
   * Returns the names of the channels.
   *
   * @return {string[]} The configured channels, and the `memory` one outside of production.
   */
  public channels(): string[] {
    return this._channels.names();
  }

  /**
   * Returns the driver of a channel, for the calls the service does not wrap.
   *
   * @param {string} channel - The name of the channel.
   * @return {Promise<MessageChannel>} The driver.
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNKNOWN` for a channel that is not configured.
   */
  public driver(channel: string): Promise<MessageChannel> {
    return this._channels.driver(channel);
  }

  /**
   * Reads the messages of a channel from its provider, the newest first, without storing them.
   *
   * @example
   * const { items } = await inject(MessagingService).fetch('inbox', { from: 'amazon.com', unseen: true });
   *
   * @param {string} channel - The name of the channel.
   * @param {MessageQuery} [query={}] - What the messages are read by, and the cursor of the previous page.
   * @return {Promise<MessagePage>} The messages, with the cursor of the next page when there is one.
   * @throws {MessagingError} `MESSAGING_CAPABILITY_UNSUPPORTED` for a channel that only receives.
   */
  public async fetch(
    channel: string,
    query: MessageQuery = {}
  ): Promise<MessagePage> {
    const driver = await this._channels.driver(channel);
    return traceMessagingCall(driver.config, 'list', () => driver.list(query));
  }

  /**
   * Reads a message of a channel from its provider.
   *
   * @param {string} channel - The name of the channel.
   * @param {string} id - The `providerMessageId` of the message.
   * @return {Promise<InboundMessage>} The message.
   * @throws {MessagingError} `MESSAGING_MESSAGE_NOT_FOUND` for a message the provider no longer has.
   */
  public async get(channel: string, id: string): Promise<InboundMessage> {
    const driver = await this._channels.driver(channel);
    const message = await traceMessagingCall(driver.config, 'get', () =>
      driver.get(id)
    );
    if (!message) {
      throw notFound(channel, id);
    }
    return message;
  }

  /**
   * Reads the content of a file of a message from its provider.
   *
   * @param {string} channel - The name of the channel.
   * @param {string} id - The `providerMessageId` of the message.
   * @param {string} attachmentId - The `id` of the file, of the `attachments` of the message.
   * @return {Promise<MessageAttachmentContent>} The file with its content.
   * @throws {MessagingError} `MESSAGING_MESSAGE_NOT_FOUND` for a file the provider no longer has.
   */
  public async attachment(
    channel: string,
    id: string,
    attachmentId: string
  ): Promise<MessageAttachmentContent> {
    const driver = await this._channels.driver(channel);
    const file = await traceMessagingCall(driver.config, 'attachment', () =>
      driver.attachment(id, attachmentId)
    );
    if (!file) {
      throw notFound(channel, id);
    }
    return file;
  }

  /**
   * Marks, moves or deletes a message at its provider, or several of them at once.
   *
   * @param {string} channel - The name of the channel.
   * @param {string | string[]} id - The `providerMessageId` of the message, or the ones of several messages.
   * @param {MessageAcknowledgement} acknowledgement - What is done with the message.
   * @throws {MessagingError} `MESSAGING_CAPABILITY_UNSUPPORTED` for a channel that cannot.
   */
  public async acknowledge(
    channel: string,
    id: string | string[],
    acknowledgement: MessageAcknowledgement
  ): Promise<void> {
    const driver = await this._channels.driver(channel);
    await traceMessagingCall(driver.config, 'acknowledge', () =>
      driver.acknowledge([id].flat(), acknowledgement)
    );
  }

  /**
   * Reads the new messages of a channel now, instead of waiting for its connection or the next poll, and hands the
   * ones of the listeners out.
   *
   * @param {string} [channel] - The name of the channel, every polled and watched one when missing.
   * @return {Promise<number>} The number of messages stored.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` without the stored inbox.
   */
  public async sync(channel?: string): Promise<number> {
    const inbox = this.inbox();
    return channel === undefined ? inbox.poll() : inbox.sync(channel);
  }

  /**
   * Hands the messages a listener gave up to their listeners again, once the cause is fixed.
   *
   * @param {string} [messageId] - The ID of an `InboundMessage` record, every failed message when missing.
   * @return {Promise<number>} The number of deliveries handed out.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` without the stored inbox.
   */
  public replay(messageId?: string): Promise<number> {
    return this.inbox().replay(messageId);
  }

  /**
   * Waits for the handlers of the `direct` listeners running in this instance, i.e. in a test after `sync`. The
   * handlers of the `queue` listeners run with their jobs.
   *
   * @return {Promise<void>} Resolved once no handler is running.
   */
  public async idle(): Promise<void> {
    await inject<MessagingInbox, false>(INBOX, false)?.idle();
  }

  /** @internal */
  private inbox(): MessagingInbox {
    const inbox = inject<MessagingInbox, false>(INBOX, false);
    if (!inbox?.enabled()) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The stored messages need the @appweaver/data module and messaging.inbox.enabled (MESSAGING_INBOX_ENABLED)'
      );
    }
    return inbox;
  }

  /** @internal */
  private async validateListeners(): Promise<string[]> {
    const listeners = [...messageListeners().values()];
    if (!listeners.length) {
      return [];
    }
    const inbox = inject<MessagingInbox, false>(INBOX, false);
    if (!inbox?.enabled()) {
      return [
        'The listeners of onMessage need the @appweaver/data module and messaging.inbox.enabled (MESSAGING_INBOX_ENABLED)'
      ];
    }
    const errors: string[] = [];
    const names = this._channels.names();
    const hasQueue = inject(Queue, false) !== undefined;
    for (const listener of listeners) {
      for (const channel of [listener.channel ?? []].flat()) {
        if (!names.includes(channel)) {
          errors.push(
            `The message listener '${listener.name}' listens on the channel '${channel}', which is not configured`
          );
        }
      }
      if (deliveryMode(listener, hasQueue) === 'queue' && !hasQueue) {
        errors.push(
          `The message listener '${listener.name}' is delivered by the queue, which has no provider`
        );
      }
    }
    for (const channel of names) {
      if (!listeners.some((listener) => listensOn(listener, channel))) {
        continue;
      }
      const { receive } = this._channels.channel(channel);
      try {
        // Created now, so a channel without its driver fails the start rather than its first message
        const driver = await this._channels.driver(channel);
        const missing =
          receive === 'auto' || receive === 'none'
            ? []
            : RECEIVE_CAPABILITIES[receive].filter(
                (capability) => !driver.supports(capability)
              );
        if (missing.length) {
          errors.push(
            `The messaging channel '${channel}' cannot receive by '${receive}', its driver '${driver.config.driver}' lacking: ${missing.join(', ')}`
          );
        }
      } catch (error) {
        errors.push((error as Error).message);
      }
    }
    return errors;
  }
}

function notFound(channel: string, id: string): MessagingError {
  return new MessagingError(
    ErrorCode.MessagingMessageNotFound,
    `No message '${id}' on the messaging channel '${channel}'`,
    { id, channel }
  );
}
