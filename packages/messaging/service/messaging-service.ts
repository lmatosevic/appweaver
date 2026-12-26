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
  MessageSendResult,
  MessagingError,
  OnDestroy,
  OnInit,
  Queue
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { channelRegistry } from '../channel/channel-registry';
import { messagingConfig } from '../config';
import type { MessagingInbox } from '../inbox/messaging-inbox';
import {
  ChannelMessage,
  MessageSendOutcome,
  TemplateChannelMessage
} from '../types';
import { deliveryMode } from '../utils/message-util';
import { traceMessagingCall } from '../utils/telemetry';
import { listensOn, messageListeners } from './message-handlers';
import { MessageSender } from './message-sender';

const logger = createLogger('messaging');

const INBOX = 'MessagingInbox';

/** What each way of receiving needs of a driver. */
const RECEIVE_CAPABILITIES = {
  watch: ['watch', 'poll'],
  poll: ['poll'],
  webhook: ['webhook']
} as const;

/**
 * The messages of the application, on the channels of the `messaging.channels` config: reading the messages of a
 * channel on demand from its provider, with the `@appweaver/data` module the stored inbox handing the new ones to the
 * listeners of `onMessage`, and sending a message on any channel whose driver sends, emails and text messages
 * included (the built-in `email` and `sms` channels), through the `messaging-send` queue.
 */
export class MessagingService implements OnInit, OnDestroy, IHealthCheck {
  static [LIFECYCLE] = true;
  static [HEALTH_CHECK] = true;

  /** @internal */
  private readonly _channels = channelRegistry();
  /** @internal */
  private readonly _sender = new MessageSender(this._channels);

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
    await this._sender.close();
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
   * @return {Promise<Record<string, string>>} The new `providerMessageId` of every message a move gave another one,
   * by its previous ID, i.e. of an email moved to another mailbox: the message is read by it from then on.
   * @throws {MessagingError} `MESSAGING_CAPABILITY_UNSUPPORTED` for a channel that cannot.
   */
  public async acknowledge(
    channel: string,
    id: string | string[],
    acknowledgement: MessageAcknowledgement
  ): Promise<Record<string, string>> {
    const driver = await this._channels.driver(channel);
    const moved = await traceMessagingCall(driver.config, 'acknowledge', () =>
      driver.acknowledge([id].flat(), acknowledgement)
    );
    return moved ?? {};
  }

  /**
   * Sends a message on a channel by adding it to the `messaging-send` queue, which retries it and sends it from any
   * instance; without a queue provider it is sent before the call returns. A template message is rendered first,
   * see {@link renderTemplateMessage}. The sender is the `from` of the message, then the `address` of the channel.
   *
   * @example
   * await inject(MessagingService).send({ channel: 'whatsapp', to: '+385911234567', text: 'Your order has shipped' });
   *
   * @param {ChannelMessage | TemplateChannelMessage} message - The channel, the recipient and the content.
   * @return {Promise<void>} Resolved when the message is queued.
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNKNOWN` for a channel that is not configured,
   * `MESSAGING_CAPABILITY_UNSUPPORTED` for a channel that only receives, `MESSAGING_MESSAGE_INVALID` for a message
   * without a recipient or a content.
   * @throws {TemplateError} See {@link renderTemplateMessage}.
   */
  public send(message: ChannelMessage | TemplateChannelMessage): Promise<void> {
    return this._sender.send(message);
  }

  /**
   * Sends messages, also of several channels, by adding them to the `messaging-send` queue at once. A message that
   * cannot be sent (an unknown channel, a template that fails to render) is logged and left out, the others are
   * still queued.
   *
   * @param {(ChannelMessage | TemplateChannelMessage)[]} messages - The messages.
   * @return {Promise<void>} Resolved when the messages are queued.
   */
  public sendBulk(
    messages: (ChannelMessage | TemplateChannelMessage)[]
  ): Promise<void> {
    return this._sender.sendBulk(messages);
  }

  /**
   * Sends a message through the `messaging-send` queue and waits until its provider took it, or it failed after the
   * retries of the queue, on whichever instance the worker sending it runs.
   *
   * @example
   * const { providerMessageId } = await messaging.sendAndWait({ channel: 'sms', to: user.phone, text: `Code: ${code}` });
   *
   * @param {ChannelMessage | TemplateChannelMessage} message - The channel, the recipient and the content.
   * @return {Promise<MessageSendResult>} What the provider answered: the ID of the message and its state, when it
   * gives them.
   * @throws {MessagingError} The errors of {@link send}, `MESSAGING_SEND_FAILED` when the provider rejects the
   * message, `MESSAGING_CHANNEL_UNAVAILABLE` when it cannot be reached.
   * @throws {QueueError} `QUEUE_JOB_TIMEOUT` when no answer comes within `queue.waitTimeout`.
   */
  public sendAndWait(
    message: ChannelMessage | TemplateChannelMessage
  ): Promise<MessageSendResult> {
    return this._sender.sendAndWait(message);
  }

  /**
   * Sends messages and waits for all of them to finish, a failed one reported with its error.
   *
   * @param {(ChannelMessage | TemplateChannelMessage)[]} messages - The messages.
   * @return {Promise<MessageSendOutcome[]>} The outcome of every message, in their order.
   */
  public sendBulkAndWait(
    messages: (ChannelMessage | TemplateChannelMessage)[]
  ): Promise<MessageSendOutcome[]> {
    return this._sender.sendBulkAndWait(messages);
  }

  /**
   * Renders the templates of a message into the message to send, which the send methods do themselves: the
   * `<template>.txt` template renders its text, and when they exist `<template>.html` the HTML body and
   * `<template>.subject` the subject of an email, unless one is given.
   *
   * @param {TemplateChannelMessage} message - The channel, the recipient, the template name, its data and locale.
   * @return {Promise<ChannelMessage>} The rendered message.
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if no template engine is loaded.
   * @throws {TemplateError} `TEMPLATE_NOT_FOUND` if the message has no `.txt` or `.html` template,
   * `TEMPLATE_RENDER_FAILED` if a template fails to render.
   */
  public renderTemplateMessage(
    message: TemplateChannelMessage
  ): Promise<ChannelMessage> {
    return this._sender.render(message);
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
