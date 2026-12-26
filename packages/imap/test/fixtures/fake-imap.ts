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
  /** The mailboxes of the account beside the INBOX */
  mailboxes = new Set<string>();
  /** Whether a move tells the UIDs it gave the emails (UIDPLUS) */
  uidPlus = true;
  clients: ImapFlow[] = [];
  /** Fails the next connections with these errors, in order */
  connectErrors: Error[] = [];
  /** Fails the next call of a method of a client with an error, once */
  failures: Partial<Record<string, Error>> = {};
  /** The methods whose next call the server refuses, answered with `false`, once */
  refusals = new Set<string>();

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
    return this.in('INBOX');
  }

  /** The emails of a mailbox. */
  in(path: string): Stored[] {
    return this.messages.filter(({ mailbox }) => mailbox === path);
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

/** The `uidValidity` of every mailbox the emails are moved to. */
export const MOVED_UID_VALIDITY = 9n;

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
    const head = this.stored().at(-1)?.uid;
    return this.stored()
      .filter(({ uid, flags, internalDate, source }) =>
        Object.entries(criteria).every(([key, value]) => {
          switch (key) {
            case 'all':
              return true;
            case 'seen':
              return flags.has('\\Seen') === value;
            case 'uid': {
              const [from, to] = String(value).split(':');
              // A range ending with `*` always holds the last email
              return to === '*'
                ? uid >= Number(from) || uid === head
                : uid >= Number(from) && uid <= Number(to);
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

  async *fetch(range: string, query: unknown, options?: unknown) {
    this.record('fetch', range, query, options);
    server.fail('fetch');
    const uids = range.split(',').map(Number);
    for (const { uid, source, flags, internalDate } of this.stored()) {
      if (uids.includes(uid)) {
        yield { uid, source, flags, internalDate };
      }
    }
  }

  async messageFlagsAdd(range: string, flags: string[], options?: unknown) {
    this.record('messageFlagsAdd', range, flags, options);
    if (this.refused('messageFlagsAdd')) {
      return false;
    }
    this.find(range).forEach((message) => message.flags.add(flags[0]));
    return true;
  }

  async messageFlagsRemove(range: string, flags: string[], options?: unknown) {
    this.record('messageFlagsRemove', range, flags, options);
    if (this.refused('messageFlagsRemove')) {
      return false;
    }
    this.find(range).forEach((message) => message.flags.delete(flags[0]));
    return true;
  }

  async messageDelete(range: string, options?: unknown) {
    this.record('messageDelete', range, options);
    if (this.refused('messageDelete')) {
      return false;
    }
    const deleted = this.find(range);
    server.messages = server.messages.filter(
      (message) => !deleted.includes(message)
    );
    return true;
  }

  async messageMove(range: string, destination: string, options?: unknown) {
    this.record('messageMove', range, destination, options);
    server.fail('messageMove');
    if (!server.mailboxes.has(destination) || this.refused('messageMove')) {
      return false;
    }
    const uidMap = new Map<number, number>();
    for (const message of this.find(range)) {
      const uid = Math.max(0, ...server.in(destination).map((m) => m.uid)) + 1;
      uidMap.set(message.uid, uid);
      message.mailbox = destination;
      message.uid = uid;
    }
    return {
      path: (this.mailbox as { path: string }).path,
      destination,
      ...(server.uidPlus ? { uidValidity: MOVED_UID_VALIDITY, uidMap } : {})
    };
  }

  async mailboxCreate(path: string) {
    this.record('mailboxCreate', path);
    server.fail('mailboxCreate');
    server.mailboxes.add(path);
    return { path, created: true };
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
    this.mailbox =
      path === 'INBOX'
        ? { path, uidValidity: server.uidValidity, uidNext: server.uidNext }
        : {
            path,
            uidValidity: MOVED_UID_VALIDITY,
            uidNext: Math.max(0, ...server.in(path).map(({ uid }) => uid)) + 1
          };
  }

  /** The emails of the selected mailbox. */
  private stored(): Stored[] {
    return server.in((this.mailbox as { path: string }).path);
  }

  private find(range: string): Stored[] {
    const uids = range.split(',').map(Number);
    return this.stored().filter(({ uid }) => uids.includes(uid));
  }

  /** Tells whether the server refuses a call, which ImapFlow answers with `false`, once. */
  private refused(method: string): boolean {
    if (!server.refusals.has(method)) {
      return false;
    }
    server.refusals.delete(method);
    return true;
  }

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }
}
