import {
  InboundMessage,
  isAppweaverError,
  MessageAcknowledgement,
  OutboundMessage
} from '@appweaver/common';
import { messagingConfig, messagingInboxConfig } from '../config';
import type { MessageListener } from '../service/message-handlers';
import {
  InboundMessageRecord,
  MessagingChannel,
  ReceivedMessage,
  OutboundMessageRecord
} from '../types';

/**
 * Returns how the handler of a listener runs: its `delivery`, otherwise `messaging.inbox.delivery`, `auto` being the queue
 * when the application has one.
 *
 * @param {MessageListener} listener - The listener.
 * @param {boolean} hasQueue - Whether a queue provider is defined.
 * @return {'queue' | 'direct'} The delivery.
 */
export function deliveryMode(
  listener: Pick<MessageListener, 'delivery'>,
  hasQueue: boolean
): 'queue' | 'direct' {
  const mode = listener.delivery ?? messagingInboxConfig.DELIVERY;
  return mode === 'auto' ? (hasQueue ? 'queue' : 'direct') : mode;
}

/** What an `afterReceive` config does with a message, `undefined` for `none`. */
export function afterReceive(
  value: string
): MessageAcknowledgement | undefined {
  if (value === 'seen') {
    return { seen: true };
  }
  if (value === 'delete') {
    return { delete: true };
  }
  return value.startsWith('move:')
    ? { moveTo: value.slice('move:'.length) }
    : undefined;
}

/** A body cut to the characters stored with a message. */
function cut(value: string | undefined): string | undefined {
  return value?.slice(0, messagingConfig.STORED_BODY_MAX_LENGTH);
}

/** A value without the NUL character, which PostgreSQL refuses in a text and in JSON. */
function clean<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replaceAll('\u0000', '') as T;
  }
  if (Array.isArray(value)) {
    return value.map(clean) as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clean(item)])
    ) as T;
  }
  return value;
}

/**
 * The record a received message is stored as: its bodies cut to `messaging.storedBodyMaxLength` and its other texts to their
 * columns, since a message that cannot be stored would keep its channel from every message after it.
 */
export function toRecord(
  message: InboundMessage
): Partial<InboundMessageRecord> {
  return clean({
    channel: message.channel,
    kind: message.kind.slice(0, 32),
    providerMessageId: message.providerMessageId.slice(0, 512),
    threadId: message.threadId?.slice(0, 512),
    fromAddress: message.from.address.slice(0, 512),
    fromName: message.from.name?.slice(0, 512),
    recipients: message.to,
    subject: message.subject?.slice(0, 1000),
    bodyText: cut(message.text),
    bodyHtml: cut(message.html),
    attachments: message.attachments,
    details: message.email,
    providerData: message.providerData,
    receivedAt: message.receivedAt,
    status: 'received' as const
  });
}

/**
 * The record a sent message is stored as, without the outcome of its attempt: its bodies cut to
 * `messaging.storedBodyMaxLength`, its files without their content.
 */
export function toOutboundRecord(
  channel: Pick<MessagingChannel, 'name' | 'address'>,
  message: OutboundMessage
): Partial<OutboundMessageRecord> {
  return clean({
    channel: channel.name,
    toAddress: message.to.slice(0, 512),
    fromAddress: (message.from ?? channel.address)?.slice(0, 512),
    subject: message.subject?.slice(0, 1000),
    bodyText: cut(message.text),
    bodyHtml: cut(message.html),
    media: message.media?.map(({ content, ...file }) => ({
      ...file,
      ...(content === undefined
        ? {}
        : {
            size: Buffer.isBuffer(content)
              ? content.length
              : Buffer.byteLength(content, 'base64')
          })
    })),
    providerOptions: message.providerOptions
  });
}

/**
 * Returns the code the provider of a mailer or an SMS sender answered with, as their error carries it in its details,
 * otherwise the code of the error itself.
 *
 * @param {unknown} error - The error of the sender.
 * @return {string | number | undefined} The code, `undefined` for an error that is not of the framework.
 */
export function providerCodeOf(error: unknown): string | number | undefined {
  if (!isAppweaverError(error)) {
    return undefined;
  }
  const { providerCode, status } = (error.details ?? {}) as {
    providerCode?: string | number;
    status?: number;
  };
  return providerCode ?? status ?? error.code;
}

/**
 * Returns a stored message as a listener receives it.
 *
 * @param {InboundMessageRecord} record - The record.
 * @return {ReceivedMessage} The message.
 */
export function toMessage(record: InboundMessageRecord): ReceivedMessage {
  return {
    id: record.id,
    channel: record.channel,
    kind: record.kind,
    providerMessageId: record.providerMessageId,
    from: {
      address: record.fromAddress,
      ...(record.fromName ? { name: record.fromName } : {})
    },
    to: record.recipients ?? [],
    receivedAt: new Date(record.receivedAt),
    ...(record.threadId ? { threadId: record.threadId } : {}),
    ...(record.subject !== null && record.subject !== undefined
      ? { subject: record.subject }
      : {}),
    ...(record.bodyText !== null && record.bodyText !== undefined
      ? { text: record.bodyText }
      : {}),
    ...(record.bodyHtml !== null && record.bodyHtml !== undefined
      ? { html: record.bodyHtml }
      : {}),
    ...(record.attachments?.length ? { attachments: record.attachments } : {}),
    ...(record.details ? { email: record.details } : {}),
    ...(record.providerData ? { providerData: record.providerData } : {})
  };
}
