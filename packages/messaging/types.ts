import {
  InboundEmailDetails,
  InboundMessage,
  MessageAddress,
  MessageAttachment,
  MessageChannelConfig,
  MessageStart
} from '@appweaver/common';

/** How the new messages of a channel reach the application. */
export type MessageReceive = 'auto' | 'watch' | 'poll' | 'webhook' | 'none';

/** How the handler of a listener is run. */
export type MessageDelivery = 'auto' | 'queue' | 'direct';

/** A channel of the `messaging.channels` config, completed with the defaults of the `messaging` config. */
export type MessagingChannel = MessageChannelConfig & {
  receive: MessageReceive;
  startFrom: MessageStart;
  /** `none`, `seen`, `delete` or `move:<mailbox>` */
  afterReceive: string;
};

/** The state of a stored message: `received` while a listener has not handled it, `failed` once one gave it up. */
export type InboundMessageStatus = 'received' | 'processed' | 'failed';

/** The state of the delivery of a message to one listener. */
export type MessageDeliveryStatus = 'pending' | 'processed' | 'failed';

/** A record of the `InboundMessage` model. */
export type InboundMessageRecord = {
  id: string;
  channel: string;
  kind: string;
  providerMessageId: string;
  threadId: string | null;
  fromAddress: string;
  fromName: string | null;
  recipients: MessageAddress[] | null;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: MessageAttachment[] | null;
  details: InboundEmailDetails | null;
  providerData: Record<string, unknown> | null;
  receivedAt: Date;
  status: InboundMessageStatus;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A record of the `InboundMessageDelivery` model: a stored message handed to one listener. */
export type InboundMessageDeliveryRecord = {
  id: string;
  messageId: string;
  channel: string;
  listener: string;
  status: MessageDeliveryStatus;
  attempts: number;
  lastError: string | null;
  /** Until when the worker running it holds the record, `null` when none does */
  leasedUntil: Date | null;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A record of the `MessageCursor` model: where the next read of a channel continues. */
export type MessageCursorRecord = {
  id: string;
  channel: string;
  /** The cursor of the driver, empty before the first read */
  cursor: string;
  createdAt: Date;
  updatedAt: Date;
};

/** A stored message as a listener receives it. */
export type ReceivedMessage = InboundMessage & {
  /** The ID of its `InboundMessage` record, the same on every delivery */
  id: string;
};

/** What a handler is told about the delivery of a message. */
export type MessageDeliveryContext = {
  /** The name of the listener */
  listener: string;
  /** The number of this attempt, `1` the first time */
  attempt: number;
};
