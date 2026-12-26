import { ImapFlow, SearchObject } from 'imapflow';
import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  errorMessage,
  HealthCheckResult,
  InboundMessage,
  MessageAcknowledgement,
  MessageAttachmentContent,
  MessageChannel,
  MessageChannelCapability,
  MessageChannelConfig,
  MessagePage,
  MessagePull,
  MessageQuery,
  MessageStart,
  MessagingError
} from '@appweaver/common';
import { messageChannelToken } from '@appweaver/messaging';
import { parseEmail } from './utils/parse-email';

const logger = createLogger('messaging');

/** The most bytes of the source of an email that are read, the rest cut off. */
const MAX_MESSAGE_SIZE = 25 * 1024 * 1024;

const DAY = 86_400_000;

/** The wait before a lost connection of a watched mailbox is opened again, doubled up to the longest one. */
const RECONNECT_DELAY = 1000;
const MAX_RECONNECT_DELAY = 60_000;

/** How long a watched connection may stay silent, ImapFlow renewing its IDLE within it. */
const IDLE_TIMEOUT = 5 * 60_000;

/** A message of a mailbox, as ImapFlow fetches it. */
type Fetched = {
  uid: number;
  source?: Buffer;
  flags?: Set<string>;
  internalDate?: Date | string;
};

/** The selected mailbox of a connection. */
type Mailbox = {
  uidValidity: bigint;
  uidNext: number;
};

/**
 * Reads the mailbox of an email account over IMAP, the `imap` driver of the `messaging.channels` config, on ImapFlow.
 * A watched mailbox keeps one connection in IDLE telling of a new email at once, and every read opens a connection of
 * its own. The ID of a message is `<uidValidity>:<uid>`, the cursor of a mailbox the ID of the last email read. The
 * account signs in with the `password` of the channel, or with an access token (`token`, or the function of
 * `setMessageChannelTokenProvider`) where the provider asks for OAuth2.
 */
export class ImapChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = [
    'fetch',
    'poll',
    'watch',
    'acknowledge'
  ];

  /** @internal */
  private readonly _mailbox: string;

  /**
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` if the host or the user of the account is missing.
   */
  constructor(config: MessageChannelConfig) {
    super(config);
    if (!config.host || !config.username) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The IMAP messaging channel '${config.name}' needs the \`host\` and the \`username\` of its account (MESSAGING_CHANNELS_<NAME>_HOST, MESSAGING_CHANNELS_<NAME>_USERNAME)`
      );
    }
    this._mailbox = config.mailbox ?? 'INBOX';
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      await this.session(() => Promise.resolve(), { readOnly: true });
      return { success: true };
    } catch (e) {
      return { success: false, message: errorMessage(e) };
    }
  }

  public list(query: MessageQuery): Promise<MessagePage> {
    return this.session(
      async (client, mailbox) => {
        const limit = query.limit ?? 50;
        const before = query.cursor ? Number(query.cursor) : Infinity;
        const criteria = {
          ...(query.unseen ? { seen: false } : {}),
          // A server searches by the day, of its own time zone: a day more on each side, checked to the time below
          ...(query.since ? { since: new Date(+query.since - DAY) } : {}),
          ...(query.before ? { before: new Date(+query.before + DAY) } : {}),
          ...(query.from ? { from: query.from } : {}),
          ...(query.to ? { to: query.to } : {}),
          ...(query.subject ? { subject: query.subject } : {}),
          ...(query.text ? { body: query.text } : {})
        };
        const found = await this.search(
          client,
          Object.keys(criteria).length ? criteria : { all: true }
        );
        const uids = found.filter((uid) => uid < before).sort((a, b) => b - a);
        const page = uids.slice(0, limit);
        const items = (await this.read(client, mailbox, page))
          .filter(
            ({ receivedAt }) =>
              (!query.since || receivedAt >= query.since) &&
              (!query.before || receivedAt < query.before)
          )
          .reverse();
        return {
          items,
          ...(uids.length > limit
            ? { cursor: String(page[page.length - 1]) }
            : {})
        };
      },
      { readOnly: true }
    );
  }

  public get(id: string): Promise<InboundMessage | null> {
    return this.session(
      async (client, mailbox) => {
        const uid = uidOf(id, mailbox);
        return uid === undefined
          ? null
          : ((await this.read(client, mailbox, [uid]))[0] ?? null);
      },
      { readOnly: true }
    );
  }

  public attachment(
    id: string,
    attachmentId: string
  ): Promise<MessageAttachmentContent | null> {
    return this.session(
      async (client, mailbox) => {
        const uid = uidOf(id, mailbox);
        if (uid === undefined) {
          return null;
        }
        const [fetched] = await fetchSources(client, [uid]);
        if (!fetched?.source) {
          return null;
        }
        const parsed = await this.parse(fetched.source, uid);
        return parsed?.files.find((file) => file.id === attachmentId) ?? null;
      },
      { readOnly: true }
    );
  }

  /**
   * Reads the emails after the cursor, by their UIDs. A mailbox that was created again (another `uidValidity`) makes
   * every stored UID meaningless, so it is read from its newest email on, like a channel starting at `now`.
   */
  public pull(
    cursor: string | undefined,
    options: { limit: number; start: MessageStart }
  ): Promise<MessagePull> {
    return this.session(
      async (client, mailbox) => {
        const validity = String(mailbox.uidValidity);
        if (!Number.isInteger(mailbox.uidNext)) {
          // Without it the cursor could not tell which emails are new
          throw new MessagingError(
            ErrorCode.MessagingRequestFailed,
            `The mail server of the messaging channel '${this.config.name}' does not tell the next UID of its mailbox`,
            { channel: this.config.name, driver: 'imap' }
          );
        }
        const head = mailbox.uidNext - 1;
        const [cursorValidity, cursorUid] = (cursor ?? '').split(':');
        const restarted = cursor !== undefined && cursorValidity !== validity;
        if (restarted) {
          logger.warn(
            { channel: this.config.name, mailbox: this._mailbox },
            'The mailbox was created again, it is read from its newest email on'
          );
        }
        if (restarted || (cursor === undefined && options.start === 'now')) {
          return { messages: [], cursor: `${validity}:${head}` };
        }

        const after = cursor === undefined ? 0 : Number(cursorUid);
        const found =
          cursor === undefined && options.start === 'unseen'
            ? await this.search(client, { seen: false })
            : head > after
              ? await this.search(client, { uid: `${after + 1}:*` })
              : [];
        // A range ending with `*` always holds the last email, also one before the range
        const uids = found.filter((uid) => uid > after).sort((a, b) => a - b);
        const page = uids.slice(0, options.limit);
        const more = uids.length > page.length;
        const last = page.length ? page[page.length - 1] : after;
        return {
          messages: await this.read(client, mailbox, page),
          cursor: `${validity}:${more ? last : Math.max(head, last)}`,
          more
        };
      },
      { readOnly: true }
    );
  }

  /**
   * Keeps a connection with the mailbox selected, which ImapFlow leaves in IDLE: the server tells of an email the
   * moment it arrives. A lost connection is opened again after a wait, then the change is told, since emails may have
   * arrived meanwhile.
   */
  public async watch(onChange: () => void): Promise<() => Promise<void>> {
    let stopped = false;
    let client: ImapFlow | undefined;
    let timer: NodeJS.Timeout | undefined;
    let delay = RECONNECT_DELAY;

    const open = async (): Promise<void> => {
      const connection = await this.connect(true);
      if (stopped) {
        connection.close();
        return;
      }
      connection.on('exists', ({ count, prevCount }) => {
        if (count > prevCount) {
          onChange();
        }
      });
      connection.on('error', (error) =>
        logger.warn(
          { err: error, channel: this.config.name },
          'The connection of a watched mailbox failed'
        )
      );
      // Only the connection in use is opened again: one failing to open is closed, its caller trying again
      connection.on('close', () => {
        if (!stopped && client === connection) {
          reconnect();
        }
      });
      try {
        await connection.mailboxOpen(this._mailbox, { readOnly: true });
      } catch (e) {
        connection.close();
        throw e;
      }
      if (stopped) {
        connection.close();
        return;
      }
      client = connection;
    };

    const reconnect = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        open().then(
          () => {
            delay = RECONNECT_DELAY;
            onChange();
          },
          (error) => {
            logger.warn(
              { err: error, channel: this.config.name },
              'Connecting to a watched mailbox failed, tried again'
            );
            delay = Math.min(delay * 2, MAX_RECONNECT_DELAY);
            reconnect();
          }
        );
      }, delay);
      timer.unref();
    };

    try {
      await open();
    } catch (e) {
      stopped = true;
      throw this.toError(e);
    }
    return async () => {
      stopped = true;
      clearTimeout(timer);
      await client?.logout().catch(() => client?.close());
    };
  }

  public async acknowledge(
    ids: string[],
    acknowledgement: MessageAcknowledgement
  ): Promise<void> {
    await this.session(async (client, mailbox) => {
      const range = ids
        .map((id) => uidOf(id, mailbox))
        .filter((uid) => uid !== undefined)
        .join(',');
      if (!range) {
        return;
      }
      if (acknowledgement.seen === true) {
        await client.messageFlagsAdd(range, ['\\Seen'], { uid: true });
      } else if (acknowledgement.seen === false) {
        await client.messageFlagsRemove(range, ['\\Seen'], { uid: true });
      }
      if (acknowledgement.delete) {
        await client.messageDelete(range, { uid: true });
      } else if (acknowledgement.moveTo) {
        await client.messageMove(range, acknowledgement.moveTo, { uid: true });
      }
    });
  }

  /**
   * Runs calls on a connection of their own with the mailbox selected, closed once they are done.
   *
   * @throws {MessagingError} `MESSAGING_CHANNEL_UNAVAILABLE` when the server cannot be reached or refuses the account,
   * `MESSAGING_REQUEST_FAILED` for a call the server refuses.
   * @internal
   */
  private async session<T>(
    run: (client: ImapFlow, mailbox: Mailbox) => Promise<T>,
    options: { readOnly?: boolean } = {}
  ): Promise<T> {
    let client: ImapFlow | undefined;
    try {
      client = await this.connect();
      const lock = await client.getMailboxLock(this._mailbox, {
        readOnly: options.readOnly ?? false
      });
      try {
        return await run(client, client.mailbox as Mailbox);
      } finally {
        lock.release();
      }
    } catch (e) {
      throw this.toError(e);
    } finally {
      await client?.logout().catch(() => client?.close());
    }
  }

  /**
   * Opens a connection signed in to the account: one of a call gives up a silent server after the `timeout` of the
   * channel, a watched one waits in IDLE for longer.
   *
   * @internal
   */
  private async connect(watched = false): Promise<ImapFlow> {
    const { config } = this;
    const secure = config.secure ?? true;
    const token = await messageChannelToken(config);
    const client = new ImapFlow({
      host: config.host!,
      port: config.port ?? (secure ? 993 : 143),
      secure,
      auth: token
        ? { user: config.username!, accessToken: token }
        : { user: config.username!, pass: config.password },
      tls: {
        rejectUnauthorized: config.options.tlsRejectUnauthorized !== false
      },
      // The commands carry the addresses and the subjects of the emails
      logger: false,
      connectionTimeout: config.timeout,
      greetingTimeout: config.timeout,
      socketTimeout: watched
        ? Math.max(config.timeout, IDLE_TIMEOUT)
        : config.timeout
    });
    // An error nothing listens to is thrown out of the socket, ending the process: the running call rejects with it
    client.on('error', (error) =>
      logger.debug(
        { err: error, channel: config.name },
        'An IMAP connection failed'
      )
    );
    await client.connect();
    return client;
  }

  /** Reads the emails of UIDs, the oldest first. @internal */
  private async read(
    client: ImapFlow,
    mailbox: Mailbox,
    uids: number[]
  ): Promise<InboundMessage[]> {
    const messages: InboundMessage[] = [];
    for (const fetched of await fetchSources(client, uids)) {
      if (!fetched.source) {
        continue;
      }
      const email = await this.parse(fetched.source, fetched.uid);
      if (!email) {
        continue;
      }
      const { sentAt, ...parsed } = email.message;
      const received = fetched.internalDate
        ? new Date(fetched.internalDate)
        : (sentAt ?? new Date());
      messages.push({
        ...parsed,
        channel: this.config.name,
        providerMessageId: `${mailbox.uidValidity}:${fetched.uid}`,
        receivedAt: received,
        email: {
          ...parsed.email,
          mailbox: this._mailbox,
          flags: [...(fetched.flags ?? [])]
        }
      });
    }
    return messages.sort(
      (a, b) => uidOf(a.providerMessageId)! - uidOf(b.providerMessageId)!
    );
  }

  /**
   * Searches the selected mailbox for UIDs.
   *
   * @throws {MessagingError} `MESSAGING_REQUEST_FAILED` for a search the server refuses, which ImapFlow answers with
   * `false`: taken as no email, a read would move its cursor past the unread ones.
   * @internal
   */
  private async search(
    client: ImapFlow,
    criteria: SearchObject
  ): Promise<number[]> {
    const found = await client.search(criteria, { uid: true });
    if (!found) {
      throw new MessagingError(
        ErrorCode.MessagingRequestFailed,
        `The mail server refused a search of the messaging channel '${this.config.name}'`,
        { channel: this.config.name, driver: 'imap' }
      );
    }
    return found;
  }

  /** Parses the source of an email, one that cannot be parsed being left out rather than failing every read. @internal */
  private async parse(
    source: Buffer,
    uid: number
  ): Promise<Awaited<ReturnType<typeof parseEmail>> | undefined> {
    try {
      return await parseEmail(source);
    } catch (e) {
      logger.warn(
        { err: e, channel: this.config.name, uid },
        'An email could not be parsed, it is left out'
      );
      return undefined;
    }
  }

  /** @internal */
  private toError(error: unknown): MessagingError {
    if (error instanceof MessagingError) {
      return error;
    }
    const { code, authenticationFailed, responseStatus } = error as {
      code?: string;
      authenticationFailed?: boolean;
      responseStatus?: string;
    };
    const details = {
      channel: this.config.name,
      driver: 'imap',
      providerCode: responseStatus ?? code
    };
    // The answer of a server to a command, rather than a failed connection or sign-in
    if (!authenticationFailed && responseStatus) {
      return new MessagingError(
        ErrorCode.MessagingRequestFailed,
        `The mail server refused a request of the messaging channel '${this.config.name}': ${errorMessage(error)}`,
        details,
        { cause: error }
      );
    }
    return new MessagingError(
      ErrorCode.MessagingChannelUnavailable,
      `The mail server of the messaging channel '${this.config.name}' is unavailable: ${
        authenticationFailed ? 'the account was refused' : errorMessage(error)
      }`,
      details,
      { cause: error }
    );
  }
}

/** The UID of a message ID, `undefined` for an ID of another state of the mailbox. */
function uidOf(id: string, mailbox?: Mailbox): number | undefined {
  const [validity, uid] = id.split(':');
  if (mailbox && validity !== String(mailbox.uidValidity)) {
    return undefined;
  }
  const value = Number(uid);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Fetches the sources of emails by their UIDs, up to the most bytes read of one. */
async function fetchSources(
  client: ImapFlow,
  uids: number[]
): Promise<Fetched[]> {
  if (!uids.length) {
    return [];
  }
  return client.fetchAll(
    uids.join(','),
    {
      uid: true,
      flags: true,
      internalDate: true,
      source: { start: 0, maxLength: MAX_MESSAGE_SIZE }
    },
    { uid: true }
  );
}
