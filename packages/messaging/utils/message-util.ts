import { InboundMessage, MessageAcknowledgement } from '@appweaver/common';
import { messagingConfig } from '../config';
import type { MessageListener } from '../service/message-handlers';
import { InboundMessageRecord, ReceivedMessage } from '../types';

/**
 * Returns how the handler of a listener runs: its `delivery`, otherwise `messaging.delivery`, `auto` being the queue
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
  const mode = listener.delivery ?? messagingConfig.DELIVERY;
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
  return value?.slice(0, messagingConfig.BODY_MAX_SIZE);
}

/** The record a received message is stored as, its bodies cut to `messaging.bodyMaxSize`. */
export function toRecord(
  message: InboundMessage
): Partial<InboundMessageRecord> {
  return {
    channel: message.channel,
    kind: message.kind,
    providerMessageId: message.providerMessageId,
    threadId: message.threadId,
    fromAddress: message.from.address,
    fromName: message.from.name,
    recipients: message.to,
    subject: message.subject?.slice(0, 1000),
    bodyText: cut(message.text),
    bodyHtml: cut(message.html),
    attachments: message.attachments,
    details: message.email,
    providerData: message.providerData,
    receivedAt: message.receivedAt,
    status: 'received'
  };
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
