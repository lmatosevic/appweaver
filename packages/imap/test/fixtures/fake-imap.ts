import { EventEmitter } from 'node:events';

type Stored = {
  uid: number;
  source: Buffer;
  flags: Set<string>;
  internalDate: Date;
  mailbox: string;
};

type Criteria = Record<string, unknown>;

/** An email to put into the mailbox of the fake server. */
export type FakeEmail = {
  from?: string;
  to?: string;
  subject?: string;
  text?: string;
  date?: Date;
  seen?: boolean;
  /** Header lines added to the email, i.e. `Auto-Submitted: auto-replied` */
  headers?: string[];
  /** The whole source, instead of the one built from the values above */
  source?: string;
};

/** The source of a plain text email. */
export function rawEmail(email: FakeEmail = {}): string {
  return (
    email.source ??
    [
      `From: ${email.from ?? 'Sender <sender@example.com>'}`,
      `To: ${email.to ?? 'me@example.com'}`,
      `Subject: ${email.subject ?? 'Hello'}`,
      `Date: ${(email.date ?? new Date()).toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      ...(email.headers ?? []),
      '',
      email.text ?? 'Hi'
    ].join('\r\n')
  );
}

/** An IMAP server with one account in memory, behind the fake `ImapFlow` clients. */
export class FakeImapServer {
  uidValidity = 7n;
  uidNext: number | undefined = 1;
  messages: Stored[] = [];
  clients: ImapFlow[] = [];
  /** Fails the next connections with these errors, in order */
  connectErrors: Error[] = [];
  /** Fails the next call of a method of a client with an error, once */
  failures: Partial<Record<string, Error>> = {};

  /** Puts an email into the INBOX and tells the clients that have it selected. */
  append(email: FakeEmail = {}): number {
    const uid = this.uidNext!++;
    const before = this.inbox().length;
    this.messages.push({
      uid,
      source: Buffer.from(rawEmail(email)),
      flags: new Set(email.seen ? ['\\Seen'] : []),
      internalDate: email.date ?? new Date(),
      mailbox: 'INBOX'
    });
    for (const client of this.clients) {
      if (client.selected && !client.closed) {
        client.emit('exists', {
          path: 'INBOX',
          count: before + 1,
          prevCount: before
        });
      }
    }
    return uid;
  }

  inbox(): Stored[] {
    return this.messages.filter(({ mailbox }) => mailbox === 'INBOX');
  }

  /** The clients that are connected. */
  open(): ImapFlow[] {
    return this.clients.filter((client) => !client.closed);
  }

  fail(method: string): void {
    const error = this.failures[method];
    if (error) {
      delete this.failures[method];
      throw error;
    }
  }
}

let server = new FakeImapServer();

/** Replaces the server of the fake clients with an empty one. */
export function resetImapServer(): FakeImapServer {
  server = new FakeImapServer();
  return server;
}

/** The part of the `ImapFlow` client the driver calls, on the fake server. */
export class ImapFlow extends EventEmitter {
  mailbox:
    | { path: string; uidValidity: bigint; uidNext: number | undefined }
    | false = false;
  selected = false;
  closed = false;
  calls: { method: string; args: unknown[] }[] = [];

  constructor(public readonly options: Record<string, any>) {
    super();
    server.clients.push(this);
  }

  async connect(): Promise<void> {
    const error = server.connectErrors.shift();
    if (error) {
      this.closed = true;
      throw error;
    }
  }

  async getMailboxLock(path: string, options?: unknown) {
    this.record('getMailboxLock', path, options);
    server.fail('getMailboxLock');
    this.select(path);
    return { path, release: () => this.record('release') };
  }

  async mailboxOpen(path: string, options?: unknown) {
    this.record('mailboxOpen', path, options);
    server.fail('mailboxOpen');
    this.select(path);
    this.selected = true;
    return this.mailbox;
  }

  async search(criteria: Criteria, options?: unknown) {
    this.record('search', criteria, options);
    server.fail('search');
    const day = (value: unknown) =>
      Math.floor(new Date(value as Date).getTime() / 86_400_000);
    const contains = (source: Buffer, value: unknown) =>
      source.toString().toLowerCase().includes(String(value).toLowerCase());
    const head = server.inbox().at(-1)?.uid;
    return server
      .inbox()
      .filter(({ uid, flags, internalDate, source }) =>
        Object.entries(criteria).every(([key, value]) => {
          switch (key) {
            case 'all':
              return true;
            case 'seen':
              return flags.has('\\Seen') === value;
            case 'uid': {
              const from = Number(String(value).split(':')[0]);
              // A range ending with `*` always holds the last email
              return uid >= from || uid === head;
            }
            case 'since':
              return day(internalDate) >= day(value);
            case 'before':
              return day(internalDate) < day(value);
            default:
              return contains(source, value);
          }
        })
      )
      .map(({ uid }) => uid);
  }

  async fetchAll(range: string, query: unknown, options?: unknown) {
    this.record('fetchAll', range, query, options);
    server.fail('fetchAll');
    const uids = range.split(',').map(Number);
    return server
      .inbox()
      .filter(({ uid }) => uids.includes(uid))
      .map(({ uid, source, flags, internalDate }) => ({
        uid,
        source,
        flags,
        internalDate
      }));
  }

  async messageFlagsAdd(range: string, flags: string[], options?: unknown) {
    this.record('messageFlagsAdd', range, flags, options);
    this.find(range).forEach((message) => message.flags.add(flags[0]));
    return true;
  }

  async messageFlagsRemove(range: string, flags: string[], options?: unknown) {
    this.record('messageFlagsRemove', range, flags, options);
    this.find(range).forEach((message) => message.flags.delete(flags[0]));
    return true;
  }

  async messageDelete(range: string, options?: unknown) {
    this.record('messageDelete', range, options);
    const deleted = this.find(range);
    server.messages = server.messages.filter(
      (message) => !deleted.includes(message)
    );
    return true;
  }

  async messageMove(range: string, destination: string, options?: unknown) {
    this.record('messageMove', range, destination, options);
    server.fail('messageMove');
    for (const message of this.find(range)) {
      message.mailbox = destination;
    }
    return true;
  }

  async logout(): Promise<void> {
    this.record('logout');
    server.fail('logout');
    this.closed = true;
  }

  close(): void {
    this.record('close');
    this.closed = true;
  }

  /** Drops the connection as the server or the network does. */
  drop(): void {
    this.closed = true;
    this.emit('close');
  }

  called(method: string): unknown[][] {
    return this.calls
      .filter((call) => call.method === method)
      .map(({ args }) => args);
  }

  private select(path: string): void {
    this.mailbox = {
      path,
      uidValidity: server.uidValidity,
      uidNext: server.uidNext
    };
  }

  private find(range: string): Stored[] {
    const uids = range.split(',').map(Number);
    return server.inbox().filter(({ uid }) => uids.includes(uid));
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }
}
