import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  createLogger,
  ErrorCode,
  HealthCheckResult,
  InboundMessage,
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
import { messageChannelToken } from '@appweaver/messaging';
import {
  callSlack,
  SLACK_API_URL,
  SlackApiError,
  SlackResponse
} from './slack-client';

const logger = createLogger('messaging');

/** The seconds a signed request is taken for, an older one being a replayed one. */
const SIGNATURE_MAX_AGE = 5 * 60;

/** The most messages a request asks a conversation for. */
const PAGE_SIZE = 200;

/** The most messages a pull lists, the newest ones when the conversation has more: Slack lists from the newest on. */
const MAX_LISTED = 1000;

/** The subtypes of the messages somebody wrote, the others telling of a change, i.e. `channel_join`. */
const WRITTEN_SUBTYPES = ['file_share', 'thread_broadcast', 'bot_message'];

/** The errors of Slack for a message or a file it does not have. */
const NOT_FOUND = [
  'channel_not_found',
  'thread_not_found',
  'message_not_found',
  'file_not_found',
  'file_deleted'
];

/** A file of a message, as Slack describes it. */
type SlackFile = {
  id: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private?: string;
  url_private_download?: string;
};

/** A message of a conversation, as an event or the history carries it. */
type SlackMessage = {
  type?: string;
  subtype?: string;
  channel?: string;
  channel_type?: string;
  team?: string;
  user?: string;
  bot_id?: string;
  app_id?: string;
  username?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  files?: SlackFile[];
  user_profile?: { display_name?: string; real_name?: string };
  bot_profile?: { name?: string };
};

/** A request of the Events API. */
type SlackEventRequest = {
  type?: string;
  challenge?: string;
  api_app_id?: string;
  event?: SlackMessage;
  authorizations?: { user_id?: string; is_bot?: boolean }[];
};

/** Who the app is in a conversation, its own messages never being received. */
type SlackApp = {
  userIds: string[];
  botId?: string;
  appId?: string;
};

type SlackHistory = SlackResponse & { messages?: SlackMessage[] };

/**
 * Receives and sends the messages of a Slack app, the `slack` driver of the `messaging.channels` config, on the
 * Slack Web API and Events API. Slack posts the messages of the conversations the app is in, and the mentions of it,
 * to the webhook of the channel (`<publicUrl>/messaging/webhooks/<channel>`, the request URL of its event
 * subscriptions), signed with the signing secret (`webhookSecret`). The messages of one conversation, its `address`,
 * are also read on demand and polled from its history. The channel sends to a conversation or a user with the bot
 * token (`token`): a text, the files by their content, a reply of a thread and the blocks by the `providerOptions`.
 * The ID of a message is `<conversation>:<ts>`, the messages of the app itself are never received.
 */
export class SlackChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = [
    'webhook',
    'fetch',
    'poll',
    'send'
  ];

  /** @internal */
  private _app?: Promise<SlackApp>;

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      await this.call('auth.test');
      return { success: true };
    } catch (e) {
      return { success: false, message: (e as Error).message };
    }
  }

  /**
   * Checks the signature of a request of Slack over its time and its body, and returns its message. The request
   * checking the URL is answered with its challenge. An event that is no written message, a message of the app
   * itself, or one of another conversation than the `address` of the channel is answered without a message.
   */
  public async handleWebhook(
    request: MessageWebhookRequest
  ): Promise<MessageWebhookResult> {
    this.verify(request);
    let payload: SlackEventRequest;
    try {
      payload = JSON.parse(request.body.toString()) as SlackEventRequest;
    } catch {
      // A signed request of another kind, i.e. of an interactive component, has nothing to receive
      return { messages: [] };
    }
    if (payload?.type === 'url_verification') {
      return {
        messages: [],
        response: {
          status: 200,
          headers: { 'content-type': 'text/plain' },
          body: String(payload.challenge ?? '')
        }
      };
    }
    const event = payload?.type === 'event_callback' ? payload.event : null;
    if (!event || !['message', 'app_mention'].includes(event.type ?? '')) {
      return { messages: [] };
    }
    const message = this.toInbound(event, event.channel, {
      userIds: (payload.authorizations ?? [])
        .filter(({ is_bot, user_id }) => is_bot && user_id)
        .map(({ user_id }) => user_id!),
      appId: payload.api_app_id
    });
    return { messages: message ? [message] : [] };
  }

  /** Reads the newest messages of the conversation of the channel, the replies of its threads left out. */
  public async list(query: MessageQuery): Promise<MessagePage> {
    const contains = (value: string, part?: string) =>
      part === undefined || value.toLowerCase().includes(part.toLowerCase());
    const channel = this.conversation();
    const [history, app] = await Promise.all([
      this.request<SlackHistory>('conversations.history', {
        channel,
        limit: Math.min(query.limit ?? 50, 999),
        cursor: query.cursor,
        oldest: query.since && timestamp(query.since),
        latest: query.before && timestamp(query.before),
        inclusive: true
      }),
      this.app()
    ]);
    return {
      items: (history.messages ?? [])
        .map((message) => this.toInbound(message, channel, app))
        .filter(
          (message): message is InboundMessage =>
            message !== null &&
            (!query.since || message.receivedAt >= query.since) &&
            (!query.before || message.receivedAt < query.before) &&
            contains(message.from.address, query.from) &&
            contains(message.to[0].address, query.to) &&
            contains(message.text ?? '', query.text)
        ),
      ...(history.response_metadata?.next_cursor
        ? { cursor: history.response_metadata.next_cursor }
        : {})
    };
  }

  public async get(id: string): Promise<InboundMessage | null> {
    const [channel, ts] = id.split(':');
    if (!channel || !ts) {
      return null;
    }
    // The replies of a thread start with its first message, and a message without a thread is the only one
    const [thread, app] = await Promise.all([
      this.find(() =>
        this.call<SlackHistory>('conversations.replies', {
          channel,
          ts,
          oldest: ts,
          latest: ts,
          inclusive: true
        })
      ),
      this.app()
    ]);
    const message = thread?.messages?.find((item) => item.ts === ts);
    return message ? this.toInbound(message, channel, app, true) : null;
  }

  public async attachment(
    _id: string,
    attachmentId: string
  ): Promise<MessageAttachmentContent | null> {
    const info = await this.find(() =>
      this.call<SlackResponse & { file?: SlackFile }>('files.info', {
        file: attachmentId
      })
    );
    const url = info?.file?.url_private_download ?? info?.file?.url_private;
    if (!info?.file || !url) {
      return null;
    }
    const response = await this.find(async () => {
      const token = await this.token();
      let result: Response;
      try {
        result = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(this.config.timeout)
        });
      } catch (e) {
        throw new SlackApiError('The file got no answer', undefined, {
          cause: e
        });
      }
      // Without the `files:read` scope Slack answers with the page of its sign-in
      const html = result.headers.get('content-type')?.startsWith('text/html');
      if (!result.ok || (html && info.file!.mimetype !== 'text/html')) {
        throw new SlackApiError(
          `The file answered ${result.status}`,
          result.status === 404 ? 'file_not_found' : html ? 403 : result.status
        );
      }
      return result;
    });
    if (!response) {
      return null;
    }
    const content = Buffer.from(await response.arrayBuffer());
    return { ...describe(info.file), size: content.length, content };
  }

  /**
   * Reads the messages of the conversation of the channel written after a cursor, the `ts` of the last one read.
   * Slack keeps no state of a message, so `unseen` starts like `beginning`, with the whole history. The replies of a
   * thread are not a part of the history: they are received by the webhook only.
   */
  public async pull(
    cursor: string | undefined,
    options: { limit: number; start: MessageStart }
  ): Promise<MessagePull> {
    const channel = this.conversation();
    if (cursor === undefined && options.start === 'now') {
      const newest = await this.request<SlackHistory>('conversations.history', {
        channel,
        limit: 1
      });
      return { messages: [], cursor: newest.messages?.[0]?.ts ?? '0' };
    }
    const oldest = cursor ?? '0';
    const listed: SlackMessage[] = [];
    let page: string | undefined;
    do {
      const history = await this.request<SlackHistory>(
        'conversations.history',
        { channel, oldest, limit: PAGE_SIZE, cursor: page }
      );
      listed.push(...(history.messages ?? []));
      page = history.response_metadata?.next_cursor || undefined;
    } while (page && listed.length < MAX_LISTED);
    if (page) {
      logger.warn(
        { channel: this.config.name, listed: listed.length },
        'Slack has more messages than a pull lists, the older ones are not read'
      );
    }

    const app = await this.app();
    const written = listed
      .filter(({ ts }) => ts && Number(ts) > Number(oldest))
      .sort((a, b) => Number(a.ts) - Number(b.ts));
    const waiting = written
      .map((message) => this.toInbound(message, channel, app))
      .filter((message) => message !== null);
    const messages = waiting.slice(0, options.limit);
    const more = waiting.length > messages.length;
    return {
      messages,
      // The messages left out, i.e. the ones of the app, are not read again
      cursor: more
        ? messages[messages.length - 1].providerMessageId.split(':')[1]
        : (written[written.length - 1]?.ts ?? oldest),
      ...(more ? { more } : {})
    };
  }

  public validate(message: OutboundMessage): void {
    if (message.media?.some(({ content }) => !content)) {
      throw this.invalid(
        'media',
        'a file is uploaded to Slack by its content, put a link into the text instead of its URL'
      );
    }
    const { blocks, attachments } = message.providerOptions ?? {};
    if (!message.text && !message.media?.length && !blocks && !attachments) {
      throw this.invalid(
        'content',
        'a Slack message needs a text, files or the `blocks` of its `providerOptions`'
      );
    }
  }

  /**
   * Sends a message to a conversation (`C0123456789`, `#general`) or to a user (`U0123456789`) as the app. The
   * `providerOptions` are the other arguments of `chat.postMessage`, i.e. the `thread_ts` of the thread it answers
   * or its `blocks`. The files are uploaded by their content and shared with the text as their comment. Slack has
   * neither a sender to choose nor a subject, so the `from`, the `subject` and the `html` of a message are left out.
   *
   * @throws {MessagingError} `MESSAGING_MESSAGE_INVALID` for a message without a content or with a file without its
   * content, `MESSAGING_SEND_FAILED` when Slack rejects it, `MESSAGING_CHANNEL_UNAVAILABLE` when Slack cannot be
   * reached, limits the app or refuses its token.
   */
  public async send(message: OutboundMessage): Promise<MessageSendResult> {
    this.validate(message);
    try {
      if (message.media?.length) {
        return await this.share(message);
      }
      const { channel, ts } = await this.call<
        SlackResponse & { channel?: string; ts?: string }
      >('chat.postMessage', {
        ...message.providerOptions,
        channel: message.to,
        text: message.text
      });
      return {
        ...(channel && ts ? { providerMessageId: `${channel}:${ts}` } : {}),
        status: 'sent',
        providerData: defined({ channel, ts })
      };
    } catch (e) {
      throw this.failure(
        e,
        ErrorCode.MessagingSendFailed,
        'rejected a message'
      );
    }
  }

  /**
   * Uploads the files of a message and shares them in its conversation, the one of a direct message opened first:
   * a file is shared by the ID of a conversation only. Slack tells no `ts` of the message it then writes.
   *
   * @internal
   */
  private async share(message: OutboundMessage): Promise<MessageSendResult> {
    let channel = message.to;
    if (/^[UW][A-Z0-9]+$/.test(channel)) {
      const opened = await this.call<
        SlackResponse & { channel?: { id?: string } }
      >('conversations.open', { users: channel });
      channel = opened.channel?.id ?? channel;
    }
    const files: { id: string; title: string }[] = [];
    for (const [index, file] of message.media!.entries()) {
      const content = Buffer.isBuffer(file.content)
        ? file.content
        : Buffer.from(file.content!, 'base64');
      const filename = file.filename ?? `file-${index + 1}`;
      const { upload_url, file_id } = await this.call<
        SlackResponse & { upload_url: string; file_id: string }
      >('files.getUploadURLExternal', { filename, length: content.length });
      let uploaded: Response;
      try {
        uploaded = await fetch(upload_url, {
          method: 'POST',
          headers: {
            'Content-Type': file.contentType ?? 'application/octet-stream'
          },
          body: new Uint8Array(content),
          signal: AbortSignal.timeout(this.config.timeout)
        });
      } catch (e) {
        throw new SlackApiError('The upload got no answer', undefined, {
          cause: e
        });
      }
      if (!uploaded.ok) {
        throw new SlackApiError(
          `The upload answered ${uploaded.status}`,
          uploaded.status
        );
      }
      files.push({ id: file_id, title: filename });
    }
    await this.call('files.completeUploadExternal', {
      files,
      channel_id: channel,
      initial_comment: message.text,
      thread_ts: message.providerOptions?.thread_ts
    });
    return {
      status: 'sent',
      providerData: { channel, files: files.map(({ id }) => id) }
    };
  }

  /**
   * Checks that Slack signed a request with the signing secret of the app, not longer ago than a replayed one.
   *
   * @throws {MessagingError} `MESSAGING_WEBHOOK_INVALID` for a request of anybody else.
   * @internal
   */
  private verify(request: MessageWebhookRequest): void {
    const { name, webhookSecret } = this.config;
    const invalid = (reason: string, text: string) =>
      new MessagingError(
        ErrorCode.MessagingWebhookInvalid,
        `Invalid webhook of the messaging channel '${name}': ${text}`,
        { channel: name, reason }
      );
    const time = request.headers['x-slack-request-timestamp'];
    const signature = request.headers['x-slack-signature'];
    if (
      !webhookSecret ||
      typeof time !== 'string' ||
      typeof signature !== 'string'
    ) {
      throw invalid(
        'signature',
        webhookSecret
          ? 'it has no Slack signature'
          : 'the channel has no signing secret, its `webhookSecret`'
      );
    }
    if (!(Math.abs(Date.now() / 1000 - Number(time)) <= SIGNATURE_MAX_AGE)) {
      throw invalid('timestamp', 'its Slack signature is too old');
    }
    const expected = Buffer.from(
      `v0=${createHmac('sha256', webhookSecret)
        .update(`v0:${time}:`)
        .update(request.body)
        .digest('hex')}`
    );
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw invalid('signature', 'the Slack signature does not match');
    }
  }

  /**
   * The received message of a message of Slack, `null` for one nobody wrote, one of the app itself, and one of
   * another conversation than the `address` of the channel unless it was asked for by its ID.
   *
   * @internal
   */
  private toInbound(
    message: SlackMessage,
    channel: string | undefined,
    app: SlackApp,
    asked = false
  ): InboundMessage | null {
    const { address } = this.config;
    const sender = message.user ?? message.bot_id;
    if (
      !message.ts ||
      !channel ||
      !sender ||
      (message.subtype && !WRITTEN_SUBTYPES.includes(message.subtype)) ||
      (address && channel !== address && !asked) ||
      (message.user && app.userIds.includes(message.user)) ||
      (app.botId && message.bot_id === app.botId) ||
      (app.appId && message.app_id === app.appId)
    ) {
      return null;
    }
    const name =
      message.user_profile?.display_name ||
      message.user_profile?.real_name ||
      message.username ||
      message.bot_profile?.name;
    const text = message.text ?? '';
    const mentioned =
      message.type === 'app_mention' ||
      app.userIds.some((id) => text.includes(`<@${id}>`));
    return {
      channel: this.config.name,
      kind: 'slack',
      providerMessageId: `${channel}:${message.ts}`,
      from: { address: sender, ...(name ? { name } : {}) },
      to: [{ address: channel }],
      receivedAt: new Date(Math.floor(Number(message.ts) * 1000)),
      threadId: message.thread_ts ?? message.ts,
      text,
      ...(message.files?.length
        ? { attachments: message.files.map(describe) }
        : {}),
      providerData: defined({
        team: message.team,
        channelType: message.channel_type,
        threadTs: message.thread_ts,
        subtype: message.subtype,
        botId: message.bot_id,
        mentioned: mentioned || undefined
      })
    };
  }

  /**
   * The conversation whose history the channel reads.
   *
   * @throws {MessagingError} `MESSAGING_REQUEST_FAILED` for a channel without an `address`.
   * @internal
   */
  private conversation(): string {
    const { name, address } = this.config;
    if (!address) {
      throw new MessagingError(
        ErrorCode.MessagingRequestFailed,
        `The Slack messaging channel '${name}' reads the history of one conversation: set its \`address\` to the ID of the conversation, or receive by the webhook`,
        { channel: name, driver: 'slack' }
      );
    }
    return address;
  }

  /** Who the app is, asked once: its user and its bot, whose messages are its own. @internal */
  private app(): Promise<SlackApp> {
    this._app ??= this.request<
      SlackResponse & { user_id?: string; bot_id?: string }
    >('auth.test').then(
      ({ user_id, bot_id }) => ({
        userIds: user_id ? [user_id] : [],
        botId: bot_id
      }),
      (e) => {
        this._app = undefined;
        throw e;
      }
    );
    return this._app;
  }

  /**
   * The bot token of the app: the one of the token provider of the channel, otherwise its `token`.
   *
   * @throws {SlackApiError} For a channel without one.
   * @internal
   */
  private async token(): Promise<string> {
    const token = await messageChannelToken(this.config);
    if (!token) {
      throw new SlackApiError(
        'the channel has no bot token, its `token`',
        'not_authed'
      );
    }
    return token;
  }

  /** Calls a method of the Web API as the app. @internal */
  private async call<T extends SlackResponse>(
    method: string,
    args?: Record<string, unknown>
  ): Promise<T> {
    const apiUrl = this.config.options.apiUrl;
    return callSlack<T>(
      {
        apiUrl: typeof apiUrl === 'string' ? apiUrl : SLACK_API_URL,
        token: await this.token(),
        timeout: this.config.timeout
      },
      method,
      args
    );
  }

  /**
   * Calls a method reading from Slack.
   *
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNAVAILABLE` when Slack cannot be reached, limits the app or
   * refuses its token, `MESSAGING_REQUEST_FAILED` for any other answer.
   * @internal
   */
  private async request<T extends SlackResponse>(
    method: string,
    args?: Record<string, unknown>
  ): Promise<T> {
    try {
      return await this.call<T>(method, args);
    } catch (e) {
      throw this.failure(
        e,
        ErrorCode.MessagingRequestFailed,
        'refused a request'
      );
    }
  }

  /** Runs a read of a message or a file, `null` for one Slack does not have. @internal */
  private async find<T>(run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof SlackApiError && NOT_FOUND.includes(String(e.code))) {
        return null;
      }
      throw this.failure(
        e,
        ErrorCode.MessagingRequestFailed,
        'refused a request'
      );
    }
  }

  /** The error of a failed call: the channel being unavailable, or what Slack did with this one. @internal */
  private failure(
    error: unknown,
    code:
      | typeof ErrorCode.MessagingSendFailed
      | typeof ErrorCode.MessagingRequestFailed,
    did: string
  ): unknown {
    if (!(error instanceof SlackApiError)) {
      return error;
    }
    const { name } = this.config;
    const details = {
      channel: name,
      driver: 'slack',
      ...(error.code === undefined ? {} : { providerCode: error.code })
    };
    return error.unavailable
      ? new MessagingError(
          ErrorCode.MessagingChannelUnavailable,
          `Slack is unavailable for the messaging channel '${name}': ${error.message}`,
          details,
          { cause: error }
        )
      : new MessagingError(
          code,
          `Slack ${did} of the messaging channel '${name}': ${error.message}`,
          details,
          { cause: error }
        );
  }
}

/** The time of a message as Slack writes it, the seconds with their fraction. */
function timestamp(date: Date): string {
  return (date.getTime() / 1000).toFixed(6);
}

/** A file of a message as the channel describes it. */
function describe(file: SlackFile) {
  return {
    id: file.id,
    contentType: file.mimetype ?? 'application/octet-stream',
    ...(file.name ? { filename: file.name } : {}),
    ...(file.size === undefined ? {} : { size: file.size })
  };
}

function defined(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined)
  );
}
