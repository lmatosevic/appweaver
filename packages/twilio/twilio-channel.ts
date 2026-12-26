import { validateRequest } from 'twilio';
import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  InboundMessage,
  MessageAttachment,
  MessageAttachmentContent,
  MessageChannel,
  MessageChannelCapability,
  MessageChannelConfig,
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
import { smsConfig } from '@appweaver/core';
import { twilioConfig } from './config';
import {
  createTwilioClient,
  isTwilioRestError,
  maskNumber,
  sdkOptions,
  TwilioAccount,
  twilioApiUrl,
  twilioAuthorization,
  TwilioClient,
  twilioStatus
} from './twilio-client';

const logger = createLogger('messaging');

/** The messenger an address of Twilio belongs to, i.e. `whatsapp:+385911234567` or `messenger:1234567890`. */
const MESSENGER = /^([a-z]+):(.+)$/;

/** The answer of a webhook asking Twilio to send nothing back. */
const EMPTY_TWIML =
  '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

/** The most messages a request asks Twilio for. */
const PAGE_SIZE = 1000;

/** The most messages a read lists, the newest ones when Twilio has more: it only lists from the newest on. */
const MAX_LISTED = 10_000;

/** A message of the Messages resource, as the SDK returns it. */
type TwilioMessage = {
  sid: string;
  from: string;
  to: string;
  body: string;
  direction: string;
  numMedia: string;
  numSegments: string;
  dateSent: Date | null;
  dateCreated: Date | null;
  messagingServiceSid: string | null;
};

/**
 * Receives the text messages of a Twilio number, the `twilio` driver of the `messaging.channels` config: Twilio posts
 * them to the webhook of the channel (`<publicUrl>/messaging/webhooks/<channel>`, set as the messaging webhook of the
 * number or of the messaging service), its signature checked with the auth token, and they are read on demand or
 * polled from the Messages resource. A WhatsApp or a Facebook Messenger message of a Twilio sender is received the
 * same, as `whatsapp` or `messenger`. The channel also sends: text messages from a number, and the messages of a
 * messenger from an `address` with its prefix (`whatsapp:+14155238886`, `messenger:<page ID>`). The account is the
 * `username` and `password` of the channel, the one of `sms.twilio` by default.
 */
export class TwilioChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = [
    'webhook',
    'fetch',
    'poll',
    'send'
  ];

  /** @internal */
  private readonly _account: TwilioAccount;
  /** @internal */
  private readonly _client: TwilioClient;

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the account SID or the auth token is missing or refused.
   */
  constructor(config: MessageChannelConfig) {
    super(config);
    const accountSid = config.username ?? twilioConfig.ACCOUNT_SID;
    const authToken = config.password ?? twilioConfig.AUTH_TOKEN;
    if (!accountSid || !authToken) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The Twilio messaging channel '${config.name}' needs the account SID and the auth token: its \`username\` and \`password\`, or the \`sms.twilio.accountSid\` and \`sms.twilio.authToken\` config (SMS_TWILIO_ACCOUNT_SID, SMS_TWILIO_AUTH_TOKEN)`
      );
    }
    this._account = { accountSid, authToken };
    try {
      this._client = createTwilioClient(this._account, config.timeout);
    } catch (e) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The Twilio messaging channel '${config.name}' cannot use its account SID: ${errorMessage(e)}`
      );
    }
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    return twilioStatus();
  }

  /**
   * Checks the signature of a request of Twilio over its URL and its parameters, and returns its message. A request
   * that is no received message, i.e. a status callback, or one for another number than the `address` of the channel,
   * is answered without a message.
   */
  public async handleWebhook(
    request: MessageWebhookRequest
  ): Promise<MessageWebhookResult> {
    const signature = request.headers['x-twilio-signature'];
    const params =
      request.method.toUpperCase() === 'GET'
        ? {}
        : Object.fromEntries(new URLSearchParams(request.body.toString()));
    if (
      typeof signature !== 'string' ||
      !validateRequest(
        this.config.webhookSecret ?? this._account.authToken,
        signature,
        request.url,
        params
      )
    ) {
      throw new MessagingError(
        ErrorCode.MessagingWebhookInvalid,
        `Invalid webhook of the messaging channel '${this.config.name}': the Twilio signature does not match`,
        { channel: this.config.name, reason: 'signature' }
      );
    }

    const values = { ...request.query, ...params } as Record<string, string>;
    const message = this.receives(values.To) ? this.fromWebhook(values) : null;
    return {
      messages: message ? [message] : [],
      response: {
        status: 200,
        headers: { 'content-type': 'text/xml' },
        body: EMPTY_TWIML
      }
    };
  }

  /** Reads the newest received messages of the account, without a cursor: an older page is read with `before`. */
  public async list(query: MessageQuery): Promise<MessagePage> {
    const contains = (value: string, part?: string) =>
      part === undefined || value.toLowerCase().includes(part.toLowerCase());
    const messages = await this.received({
      since: query.since,
      before: query.before
    });
    return {
      items: await this.withMedia(
        messages
          .filter(
            (message) =>
              contains(message.from.address, query.from) &&
              contains(message.to[0].address, query.to) &&
              contains(message.text ?? '', query.text)
          )
          .reverse()
          .slice(0, query.limit ?? 50)
      )
    };
  }

  public async get(id: string): Promise<InboundMessage | null> {
    const message = await this.call(
      () => this._client.messages(id).fetch() as Promise<TwilioMessage>
    );
    return message ? (await this.withMedia([this.fromApi(message)]))[0] : null;
  }

  public async attachment(
    id: string,
    attachmentId: string
  ): Promise<MessageAttachmentContent | null> {
    const media = await this.call(() =>
      this._client.messages(id).media(attachmentId).fetch()
    );
    if (!media) {
      return null;
    }
    // The resource without its format is the file itself
    const url = twilioApiUrl(
      `https://api.twilio.com/2010-04-01/Accounts/${this._account.accountSid}/Messages/${encodeURIComponent(id)}/Media/${encodeURIComponent(attachmentId)}`
    );
    const response = await this.call(async () => {
      const result = await fetch(url, {
        headers: { Authorization: twilioAuthorization(this._account) },
        signal: AbortSignal.timeout(this.config.timeout)
      });
      if (!result.ok) {
        throw Object.assign(new Error(result.statusText), {
          status: result.status
        });
      }
      return result;
    });
    if (!response) {
      return null;
    }
    const content = Buffer.from(await response.arrayBuffer());
    return {
      id: attachmentId,
      contentType: media.contentType,
      size: content.length,
      content
    };
  }

  /**
   * Reads the messages received after a cursor: the time of the last one read, to the second as Twilio keeps it,
   * with the IDs of the messages of that time already read. Twilio keeps no state of a message, so `unseen` starts
   * like `beginning`, with every message it still has.
   */
  public async pull(
    cursor: string | undefined,
    options: { limit: number; start: MessageStart }
  ): Promise<MessagePull> {
    if (cursor === undefined && options.start === 'now') {
      const now = new Date(Math.floor(Date.now() / 1000) * 1000);
      // The ones of this very second are there already
      const present = await this.received({ since: now });
      return {
        messages: [],
        cursor: `${now.toISOString()}|${present.map(({ providerMessageId }) => providerMessageId).join(',')}`
      };
    }
    const [time = '', seen = ''] = (cursor ?? '').split('|');
    const since = time ? new Date(time) : undefined;
    const read = new Set(seen.split(',').filter(Boolean));
    const waiting = (await this.received({ since })).filter(
      (message) => !read.has(message.providerMessageId)
    );
    const messages = await this.withMedia(waiting.slice(0, options.limit));
    if (!messages.length) {
      return { messages, cursor: cursor ?? new Date(0).toISOString() };
    }
    const last = messages[messages.length - 1].receivedAt;
    const atLast = messages
      .filter((message) => message.receivedAt.getTime() === last.getTime())
      .map((message) => message.providerMessageId);
    // The ones of the time of the previous cursor are read again by the next pull, unless they are named
    const named =
      since && since.getTime() === last.getTime()
        ? [...read, ...atLast]
        : atLast;
    return {
      messages,
      cursor: `${last.toISOString()}|${named.join(',')}`,
      more: waiting.length > messages.length
    };
  }

  public validate(message: OutboundMessage): void {
    const { from, messagingServiceSid } = this.sender(message);
    if (!from && !messagingServiceSid) {
      throw this.invalid(
        'sender',
        'it has no sender, set the `address` of the channel, a messaging service or the `sms.sender` config'
      );
    }
    if (message.media?.some(({ url }) => !url)) {
      throw this.invalid('media', 'a file is sent by its public URL');
    }
  }

  /**
   * Sends a message with the Messages resource: from its own sender, the `address` of the channel, the messaging
   * service of its `options.messagingServiceSid` or of `sms.twilio`, then the `sms.sender` config. A recipient
   * without a prefix takes the one of the sender, so a WhatsApp channel sends to a plain phone number. The files are
   * sent by their URLs, and the `providerOptions` are the other parameters of the resource, i.e. the `contentSid`
   * and `contentVariables` of an approved WhatsApp template.
   *
   * @throws {MessagingError} `MESSAGING_MESSAGE_INVALID` for a message without a sender or with a file without a
   * URL, `MESSAGING_SEND_FAILED` when Twilio rejects it, `MESSAGING_CHANNEL_UNAVAILABLE` when Twilio cannot be
   * reached or refuses the account.
   */
  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    this.validate(message);
    const { name } = this.config;
    const { from, messagingServiceSid } = this.sender(message);
    const mediaUrl = (message.media ?? []).map(({ url }) => url!);
    const prefix = MESSENGER.exec(from ?? '')?.[1];
    const to =
      prefix && !MESSENGER.test(message.to)
        ? `${prefix}:${message.to}`
        : message.to;

    try {
      const { sid, status } = await this._client.messages.create({
        ...sdkOptions(message.providerOptions),
        to,
        ...(message.text ? { body: message.text } : {}),
        ...(mediaUrl.length ? { mediaUrl } : {}),
        ...(from ? { from } : {}),
        ...(messagingServiceSid ? { messagingServiceSid } : {})
      });
      return { providerMessageId: sid, status };
    } catch (e) {
      const status = isTwilioRestError(e) ? e.status : undefined;
      const details = {
        channel: name,
        driver: 'twilio',
        providerCode: isTwilioRestError(e) ? (e.code ?? status) : undefined
      };
      if (
        status === undefined ||
        status >= 500 ||
        [401, 403, 429].includes(status)
      ) {
        throw new MessagingError(
          ErrorCode.MessagingChannelUnavailable,
          `Twilio is unavailable for the messaging channel '${name}': ${maskNumber(errorMessage(e), bare(to))}`,
          details,
          { cause: e }
        );
      }
      throw new MessagingError(
        ErrorCode.MessagingSendFailed,
        `Twilio rejected a message of the messaging channel '${name}': ${maskNumber(errorMessage(e), bare(to))}`,
        details
      );
    }
  }

  /**
   * The sender of a message: its own, the `address` of the channel, then the `sms.sender` config, with the messaging
   * service of the channel (`options.messagingServiceSid`) beside it. The service of `sms.twilio` sends only a
   * message without another sender, since it is the one of the text messages.
   *
   * @internal
   */
  private sender(message: OutboundMessage): {
    from?: string;
    messagingServiceSid?: string;
  } {
    const own = this.config.options.messagingServiceSid as string | undefined;
    const service = own ?? twilioConfig.MESSAGING_SERVICE_SID;
    const from =
      message.from ??
      this.config.address ??
      (service ? undefined : smsConfig.SENDER);
    return { from, messagingServiceSid: from ? own : service };
  }

  /** The received messages of the channel in a range of time without their files, the oldest first. @internal */
  private async received(range: {
    since?: Date;
    before?: Date;
  }): Promise<InboundMessage[]> {
    const { address } = this.config;
    const messages =
      (await this.call(
        () =>
          this._client.messages.list({
            ...(address ? { to: address } : {}),
            ...(range.since ? { dateSentAfter: range.since } : {}),
            ...(range.before ? { dateSentBefore: range.before } : {}),
            pageSize: PAGE_SIZE,
            limit: MAX_LISTED
          }) as Promise<TwilioMessage[]>
      )) ?? [];
    if (messages.length >= MAX_LISTED) {
      logger.warn(
        { channel: this.config.name, listed: messages.length },
        'Twilio has more messages than a read lists, the older ones are not read'
      );
    }
    return (
      // Twilio answers the newest first
      [...messages]
        .reverse()
        .filter(({ direction }) => direction === 'inbound')
        .map((message) => this.fromApi(message))
        // The filter of Twilio is by the day, so the range is checked again
        .filter(
          ({ receivedAt }) =>
            (!range.since || receivedAt >= range.since) &&
            (!range.before || receivedAt < range.before)
        )
        .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())
    );
  }

  /**
   * The messages a read returns with their files, which are a resource of their own: asked for only the messages
   * having some.
   *
   * @internal
   */
  private withMedia(messages: InboundMessage[]): Promise<InboundMessage[]> {
    return Promise.all(
      messages.map(async (message) => {
        if (!(Number(message.providerData?.numMedia) > 0)) {
          return message;
        }
        const media = await this.call(() =>
          this._client.messages(message.providerMessageId).media.list()
        );
        return {
          ...message,
          attachments: (media ?? []).map(({ sid, contentType }) => ({
            id: sid,
            contentType
          }))
        };
      })
    );
  }

  /** Tells whether the channel takes the messages sent to a number: every one without an `address`. @internal */
  private receives(to: string | undefined): boolean {
    const { address } = this.config;
    return (
      !address || bare(to ?? '') === bare(address) || (to ?? '') === address
    );
  }

  /** The message of the parameters Twilio posts, `null` for a request that is no received message. @internal */
  private fromWebhook(values: Record<string, string>): InboundMessage | null {
    const sid = values.MessageSid ?? values.SmsSid;
    // A status callback carries the state of a sent message
    if (!sid || !values.From || values.MessageStatus) {
      return null;
    }
    const attachments: MessageAttachment[] = [];
    for (let index = 0; index < Number(values.NumMedia ?? 0); index++) {
      const url = values[`MediaUrl${index}`];
      if (url) {
        attachments.push({
          id: url.split('/').pop()!,
          contentType:
            values[`MediaContentType${index}`] ?? 'application/octet-stream'
        });
      }
    }
    return {
      channel: this.config.name,
      kind: kind(values.From),
      providerMessageId: sid,
      from: {
        address: bare(values.From),
        ...(values.ProfileName ? { name: values.ProfileName } : {})
      },
      to: [{ address: bare(values.To ?? '') }],
      receivedAt: new Date(),
      text: values.Body ?? '',
      ...(attachments.length ? { attachments } : {}),
      providerData: defined({
        accountSid: values.AccountSid,
        messagingServiceSid: values.MessagingServiceSid,
        numSegments: values.NumSegments,
        fromCountry: values.FromCountry,
        waId: values.WaId
      })
    };
  }

  /** @internal */
  private fromApi(message: TwilioMessage): InboundMessage {
    return {
      channel: this.config.name,
      kind: kind(message.from),
      providerMessageId: message.sid,
      from: { address: bare(message.from) },
      to: [{ address: bare(message.to) }],
      receivedAt: new Date(message.dateSent ?? message.dateCreated ?? 0),
      text: message.body ?? '',
      providerData: defined({
        messagingServiceSid: message.messagingServiceSid ?? undefined,
        numSegments: message.numSegments,
        numMedia: message.numMedia
      })
    };
  }

  /**
   * Runs a call of the API, `null` for a resource Twilio does not have.
   *
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNAVAILABLE` when Twilio cannot be reached or refuses the account,
   * `MESSAGING_REQUEST_FAILED` for any other answer.
   * @internal
   */
  private async call<T>(run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (e) {
      const status = isTwilioRestError(e) ? e.status : undefined;
      if (status === 404) {
        return null;
      }
      const details = {
        channel: this.config.name,
        driver: 'twilio',
        providerCode: isTwilioRestError(e) ? (e.code ?? status) : undefined
      };
      if (
        status === undefined ||
        status >= 500 ||
        [401, 403, 429].includes(status)
      ) {
        throw new MessagingError(
          ErrorCode.MessagingChannelUnavailable,
          `Twilio is unavailable for the messaging channel '${this.config.name}': ${errorMessage(e)}`,
          details,
          { cause: e }
        );
      }
      throw new MessagingError(
        ErrorCode.MessagingRequestFailed,
        `Twilio refused a request of the messaging channel '${this.config.name}': ${errorMessage(e)}`,
        details,
        { cause: e }
      );
    }
  }
}

/** An address without the prefix of its messenger, i.e. `whatsapp:+385911234567`. */
function bare(address: string): string {
  return MESSENGER.exec(address)?.[2] ?? address;
}

/** The kind of the messages of an address: its messenger, `sms` for a phone number. */
function kind(address: string): string {
  return MESSENGER.exec(address)?.[1] ?? 'sms';
}

function defined(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  );
}
