import {
  InboundEmailDetails,
  InboundMessage,
  MessageAddress,
  MessageAttachment,
  MessageChannelConfig,
  MessageSendResult,
  MessageStart,
  OutboundMedia,
  OutboundMessage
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
  /** Whether the messages sent on it are stored */
  storeSent: boolean;
  /** How long its stored sent messages are kept, in milliseconds, `0` to keep them */
  sentHistoryRetention: number;
  /** The most of its stored sent messages kept, `0` for any number */
  sentHistoryMaxMessages: number;
};

/** The state of a stored sent message: `retrying` after a failed attempt, while its job has another one. */
export type OutboundMessageStatus = 'retrying' | 'sent' | 'failed';

/** A record of the `OutboundMessage` model: a message sent on a channel storing its sent messages. */
export type OutboundMessageRecord = {
  id: string;
  channel: string;
  toAddress: string;
  /** The sender the message named, otherwise the address of its channel */
  fromAddress: string | null;
  subject: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  /** The files of the message without their content, with the `size` of the ones sent by content */
  media: (Omit<OutboundMedia, 'content'> & { size?: number })[] | null;
  providerOptions: Record<string, unknown> | null;
  status: OutboundMessageStatus;
  /** The attempts of sending it so far, `1` for a message sent at once */
  attempts: number;
  providerMessageId: string | null;
  /** The state its provider accepted it in, i.e. `queued` or `sent` */
  providerStatus: string | null;
  providerData: Record<string, unknown> | null;
  lastError: string | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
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

/** A message to send on a channel of the `messaging.channels` config, or on a built-in one (`email`, `sms`). */
export type ChannelMessage = OutboundMessage & {
  /** The name of the channel */
  channel: string;
  /** Store the message as an `OutboundMessage` record, i.e. `false` for one carrying a code or a secret. Default: the
   * `storeSent` of its channel */
  store?: boolean;
};

/** A message to send whose content is rendered from templates. */
export type TemplateChannelMessage = Omit<OutboundMessage, 'text' | 'html'> & {
  /** The name of the channel */
  channel: string;
  /** Store the message as an `OutboundMessage` record. Default: the `storeSent` of its channel */
  store?: boolean;
  /** The template name without the format, i.e. `messages/order-shipped`: its `.txt` template renders the text, and
   * for an email its `.html` template the HTML body and its `.subject` template the subject. */
  template: string;
  /** The data to render the templates with */
  data?: Record<string, any>;
  /** The locale to render the templates in. Default: the `locale.default` config */
  locale?: string;
};

/** What became of a message of a bulk send. */
export type MessageSendOutcome = {
  success: boolean;
  /** What the provider answered a sent message with */
  result?: MessageSendResult;
  /** Why a message was not sent */
  error?: Error;
};
