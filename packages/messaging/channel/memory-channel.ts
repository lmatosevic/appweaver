import { timingSafeEqual } from 'node:crypto';
import {
  ErrorCode,
  HealthCheckResult,
  InboundMessage,
  MessageAcknowledgement,
  MessageAddress,
  MessageAttachment,
  MessageAttachmentContent,
  MessageChannel,
  MessageChannelCapability,
  MessagePage,
  MessagePull,
  MessageQuery,
  MessageSendResult,
  MessageStart,
  MessageWebhookRequest,
  MessageWebhookResult,
  MessagingError,
  OutboundMessage
} from '@appweaver/common';

/** A message given to a memory mailbox, completed with the defaults of a text message. */
export type MemoryMessageInput = Partial<
  Omit<InboundMessage, 'channel' | 'attachments' | 'from' | 'to'>
> & {
  from?: string | MessageAddress;
  /** One recipient or several, each an address or its text */
  to?: string | MessageAddress | (string | MessageAddress)[];
  /** The files of the message with their content */
  attachments?: (Omit<MessageAttachment, 'id'> & {
    id?: string;
    content?: Buffer | string;
  })[];
};

type StoredMessage = {
  /** The position of the message in the mailbox, its cursor */
  sequence: number;
  message: InboundMessage;
  seen: boolean;
  mailbox: string;
  contents: Map<string, Buffer>;
};

/** A message sent on a memory channel, kept instead of going anywhere. */
export type MemorySentMessage = OutboundMessage & {
  /** The ID the channel answered with */
  providerMessageId: string;
  sentAt: Date;
};

const MEMORY_MAILBOXES = Symbol.for('appweaver.MemoryMailboxes');
const globals = globalThis as {
  [MEMORY_MAILBOXES]?: Map<string, MemoryMailbox>;
};
const mailboxes = (globals[MEMORY_MAILBOXES] ??= new Map<
  string,
  MemoryMailbox
>());

/** The messages of a channel of the `memory` driver, kept in the process: what a test or a script delivers to it. */
export class MemoryMailbox {
  /** @internal */
  private _messages: StoredMessage[] = [];
  /** @internal */
  private _sequence = 0;
  /** @internal */
  private _sent: MemorySentMessage[] = [];
  /** @internal */
  private readonly _watchers = new Set<() => void>();
  /** Fails the next call of the driver with an error, once. */
  public failure?: Error;

  constructor(public readonly channel: string) {}

  /**
   * Delivers a message to the mailbox, as if its provider received it, and tells the watching channels.
   *
   * @param {MemoryMessageInput} [input={}] - The message, a text message of `sender@example.com` by default.
   * @return {InboundMessage} The delivered message.
   */
  public deliver(input: MemoryMessageInput = {}): InboundMessage {
    const sequence = ++this._sequence;
    const contents = new Map<string, Buffer>();
    const attachments = input.attachments?.map(
      ({ content, id, ...attachment }, index) => {
        const attachmentId = id ?? String(index + 1);
        const buffer = Buffer.from(content ?? '');
        contents.set(attachmentId, buffer);
        return { size: buffer.length, ...attachment, id: attachmentId };
      }
    );
    const message: InboundMessage = {
      kind: 'email',
      providerMessageId: `memory-${sequence}`,
      receivedAt: new Date(),
      ...input,
      channel: this.channel,
      from: address(input.from ?? 'sender@example.com'),
      to: [input.to ?? 'inbox@example.com'].flat().map(address),
      ...(attachments ? { attachments } : {})
    } as InboundMessage;
    this._messages.push({
      sequence,
      message,
      seen: false,
      mailbox: 'INBOX',
      contents
    });
    for (const watcher of this._watchers) {
      watcher();
    }
    return message;
  }

  /** Returns the messages of the mailbox with their state, the oldest first. */
  public messages(): readonly Readonly<StoredMessage>[] {
    return this._messages;
  }

  /** Returns the messages sent on the channel, the oldest first: what a test checks instead of a provider. */
  public sent(): readonly Readonly<MemorySentMessage>[] {
    return this._sent;
  }

  /** Empties the mailbox, i.e. between the cases of a test. */
  public reset(): void {
    this._messages = [];
    this._sent = [];
    this._sequence = 0;
    this._watchers.clear();
    this.failure = undefined;
  }

  /** @internal */
  public watch(watcher: () => void): () => void {
    this._watchers.add(watcher);
    return () => void this._watchers.delete(watcher);
  }

  /** @internal */
  public find(id: string): StoredMessage | undefined {
    return this._messages.find(
      ({ message }) => message.providerMessageId === id
    );
  }

  /** @internal */
  public remove(id: string): void {
    this._messages = this._messages.filter(
      ({ message }) => message.providerMessageId !== id
    );
  }

  /** The position of the newest message. @internal */
  public head(): number {
    return this._sequence;
  }

  /** @internal */
  public keep(message: OutboundMessage): MemorySentMessage {
    const sent = {
      ...message,
      providerMessageId: `memory-sent-${this._sent.length + 1}`,
      sentAt: new Date()
    };
    this._sent.push(sent);
    return sent;
  }

  /** @internal */
  public fail(): void {
    const error = this.failure;
    if (error) {
      this.failure = undefined;
      throw error;
    }
  }
}

/**
 * Returns the mailbox of a channel of the `memory` driver, to deliver messages to it in development and tests.
 *
 * @example
 * memoryMailbox().deliver({ from: 'orders@shop.example', subject: 'Your order was shipped' });
 *
 * @param {string} [channel='memory'] - The name of the channel.
 * @return {MemoryMailbox} The mailbox.
 */
export function memoryMailbox(channel: string = 'memory'): MemoryMailbox {
  let mailbox = mailboxes.get(channel);
  if (!mailbox) {
    mailbox = new MemoryMailbox(channel);
    mailboxes.set(channel, mailbox);
  }
  return mailbox;
}

/**
 * The built-in `memory` driver of development and tests, with every capability: its messages are the ones
 * `memoryMailbox(channel).deliver()` gives it, or the ones posted to its webhook as JSON (`{ "messages": [...] }`),
 * with the `webhookSecret` of the channel in the `x-messaging-secret` header when it has one. A message sent on it is kept
 * in `memoryMailbox(channel).sent()`.
 */
export class MemoryMessageChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = [
    'fetch',
    'poll',
    'watch',
    'webhook',
    'acknowledge',
    'send'
  ];

  /** @internal */
  private get mailbox(): MemoryMailbox {
    return memoryMailbox(this.config.name);
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  public async list(query: MessageQuery): Promise<MessagePage> {
    this.mailbox.fail();
    const limit = query.limit ?? 50;
    const before = query.cursor ? Number(query.cursor) : Infinity;
    const contains = (value: string | undefined, part?: string) =>
      part === undefined ||
      (value ?? '').toLowerCase().includes(part.toLowerCase());
    const matching = this.mailbox
      .messages()
      .filter(
        ({ sequence, message, seen }) =>
          sequence < before &&
          (!query.unseen || !seen) &&
          (!query.since || message.receivedAt >= query.since) &&
          (!query.before || message.receivedAt < query.before) &&
          contains(message.from.address, query.from) &&
          (query.to === undefined ||
            message.to.some((to) => contains(to.address, query.to))) &&
          contains(message.subject, query.subject) &&
          contains(message.text, query.text)
      )
      .reverse();
    const page = matching.slice(0, limit);
    return {
      items: page.map(({ message }) => message),
      ...(matching.length > limit
        ? { cursor: String(page[page.length - 1].sequence) }
        : {})
    };
  }

  public async get(id: string): Promise<InboundMessage | null> {
    this.mailbox.fail();
    return this.mailbox.find(id)?.message ?? null;
  }

  public async attachment(
    id: string,
    attachmentId: string
  ): Promise<MessageAttachmentContent | null> {
    this.mailbox.fail();
    const stored = this.mailbox.find(id);
    const attachment = stored?.message.attachments?.find(
      (file) => file.id === attachmentId
    );
    const content = stored?.contents.get(attachmentId);
    return attachment && content ? { ...attachment, content } : null;
  }

  public async pull(
    cursor: string | undefined,
    options: { limit: number; start: MessageStart }
  ): Promise<MessagePull> {
    this.mailbox.fail();
    const head = this.mailbox.head();
    if (cursor === undefined && options.start === 'now') {
      return { messages: [], cursor: String(head) };
    }
    const after = cursor === undefined ? 0 : Number(cursor);
    const waiting = this.mailbox
      .messages()
      .filter(
        ({ sequence, seen }) =>
          sequence > after &&
          (cursor !== undefined || options.start !== 'unseen' || !seen)
      );
    const page = waiting.slice(0, options.limit);
    const more = waiting.length > page.length;
    return {
      messages: page.map(({ message }) => message),
      cursor: String(more ? page[page.length - 1].sequence : head),
      more
    };
  }

  public async watch(onChange: () => void): Promise<() => Promise<void>> {
    const stop = this.mailbox.watch(onChange);
    return async () => stop();
  }

  public async handleWebhook(
    request: MessageWebhookRequest
  ): Promise<MessageWebhookResult> {
    const { webhookSecret: secret, name } = this.config;
    const invalid = (reason: string) =>
      new MessagingError(
        ErrorCode.MessagingWebhookInvalid,
        `Invalid webhook of the messaging channel '${name}': ${reason}`,
        { channel: name, reason }
      );
    if (secret) {
      const given = Buffer.from(
        String(request.headers['x-messaging-secret'] ?? '')
      );
      const expected = Buffer.from(secret);
      if (
        given.length !== expected.length ||
        !timingSafeEqual(given, expected)
      ) {
        throw invalid('the secret does not match');
      }
    }
    let body: { messages?: MemoryMessageInput[] } & MemoryMessageInput;
    try {
      body = JSON.parse(request.body.toString('utf8'));
    } catch {
      throw invalid('the body is not JSON');
    }
    if (!body || typeof body !== 'object') {
      throw invalid('the body is not an object');
    }
    const inputs = Array.isArray(body.messages) ? body.messages : [body];
    return {
      messages: inputs.map((input) =>
        this.mailbox.deliver({
          ...input,
          ...(input.receivedAt
            ? { receivedAt: new Date(input.receivedAt) }
            : {})
        })
      )
    };
  }

  public async acknowledge(
    ids: string[],
    acknowledgement: MessageAcknowledgement
  ): Promise<void> {
    this.mailbox.fail();
    for (const id of ids) {
      const stored = this.mailbox.find(id);
      if (!stored) {
        continue;
      }
      if (acknowledgement.seen !== undefined) {
        stored.seen = acknowledgement.seen;
      }
      if (acknowledgement.moveTo) {
        stored.mailbox = acknowledgement.moveTo;
      }
      if (acknowledgement.delete) {
        this.mailbox.remove(id);
      }
    }
  }

  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    this.mailbox.fail();
    const from = message.from ?? this.config.address;
    const { providerMessageId } = this.mailbox.keep({
      ...message,
      ...(from ? { from } : {})
    });
    return { providerMessageId, status: 'sent' };
  }
}

function address(value: string | { address: string; name?: string }) {
  return typeof value === 'string' ? { address: value } : value;
}
