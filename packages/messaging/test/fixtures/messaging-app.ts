import { randomUUID } from 'node:crypto';
import {
  configOverrides,
  Database,
  Memory,
  Queue,
  QueueJob
} from '@appweaver/common';
import { define, inject } from '@appweaver/core';
import { InMemory } from '@appweaver/core/drivers';
import { context } from '@appweaver/core/internal';
import { prismaError, resetContext } from '@appweaver/testing';
import { MemoryMailbox, memoryMailbox } from '../../channel/memory-channel';
import { MessagingInbox } from '../../inbox/messaging-inbox';
import { removeMessageListener } from '../../service/message-handlers';
import { MessagingService } from '../../service/messaging-service';

type Row = Record<string, any>;
type Where = Record<string, any>;

/** The models with their unique constraints and the defaults of their columns. */
const MODELS: Record<string, { unique: string[][]; defaults: Row }> = {
  InboundMessage: {
    unique: [['channel', 'providerMessageId']],
    defaults: { status: 'received' }
  },
  InboundMessageDelivery: {
    unique: [['messageId', 'listener']],
    defaults: { status: 'pending', attempts: 0 }
  },
  MessageCursor: { unique: [['channel']], defaults: { cursor: '' } },
  SentMessage: { unique: [], defaults: { status: 'queued', attempts: 0 } }
};

/** The models of the stored inbox, the others having a switch of their own. */
const INBOX_MODELS = [
  'InboundMessage',
  'InboundMessageDelivery',
  'MessageCursor'
];

const JSON_COLUMNS = [
  'recipients',
  'attachments',
  'details',
  'providerData',
  'media',
  'providerOptions'
];

/** The records of a model in memory, behind the methods of the database client the module calls. */
export class MemoryTable {
  rows: Row[] = [];
  /** Fails the next call of a method with an error, once */
  failures: Partial<Record<string, Error>> = {};

  constructor(private readonly model: string) {}

  create = async ({ data }: { data: Row }) => {
    this.fail('create');
    const now = new Date();
    const row = stored({
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      ...MODELS[this.model].defaults,
      ...data
    });
    for (const keys of MODELS[this.model].unique) {
      if (
        this.rows.some((other) => keys.every((key) => other[key] === row[key]))
      ) {
        throw prismaError('P2002', 'Unique constraint failed', {
          target: keys
        });
      }
    }
    this.rows.push(row);
    return { ...row };
  };

  findFirst = async ({ where, orderBy }: { where?: Where; orderBy?: Row }) => {
    this.fail('findFirst');
    const [row] = this.select(where, orderBy);
    return row ? { ...row } : null;
  };

  findMany = async (args: {
    where?: Where;
    orderBy?: Row;
    skip?: number;
    take?: number;
  }) => {
    this.fail('findMany');
    const skip = args.skip ?? 0;
    return this.select(args.where, args.orderBy)
      .slice(skip, args.take === undefined ? undefined : skip + args.take)
      .map((row) => ({ ...row }));
  };

  updateMany = async ({ where, data }: { where?: Where; data: Row }) => {
    this.fail('updateMany');
    const rows = this.select(where);
    for (const row of rows) {
      const changes = Object.entries(stored(data)).map(([key, value]) => [
        key,
        // An atomic number operation of Prisma
        typeof value?.increment === 'number'
          ? row[key] + value.increment
          : value
      ]);
      Object.assign(
        row,
        { updatedAt: new Date() },
        Object.fromEntries(changes)
      );
    }
    return { count: rows.length };
  };

  deleteMany = async ({ where }: { where?: Where }) => {
    this.fail('deleteMany');
    const rows = this.select(where);
    this.rows = this.rows.filter((row) => !rows.includes(row));
    return { count: rows.length };
  };

  /** The first record matching a condition. */
  one(where: Where = {}): Row | undefined {
    return this.select(where)[0];
  }

  private fail(method: string): void {
    const error = this.failures[method];
    if (error) {
      delete this.failures[method];
      throw error;
    }
  }

  private select(where: Where = {}, orderBy?: Row): Row[] {
    const rows = this.rows.filter((row) => matches(row, where));
    const [key, direction] = Object.entries(orderBy ?? {})[0] ?? [];
    if (key) {
      rows.sort(
        (a, b) => compare(a[key], b[key]) * (direction === 'desc' ? -1 : 1)
      );
    }
    return rows;
  }
}

function stored(data: Row): Row {
  return Object.fromEntries(
    Object.entries(data)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key,
        // A JSON column returns what it was given as JSON
        JSON_COLUMNS.includes(key) ? JSON.parse(JSON.stringify(value)) : value
      ])
  );
}

function compare(a: any, b: any): number {
  const left = a instanceof Date ? a.valueOf() : a;
  const right = b instanceof Date ? b.valueOf() : b;
  if (left === null || right === null) {
    // No value equals only no value, and sorts first
    return left === right ? 0 : left === null ? -1 : 1;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') {
      return (condition as Where[]).some((option) => matches(row, option));
    }
    const value = row[key] ?? null;
    if (
      condition === null ||
      typeof condition !== 'object' ||
      condition instanceof Date
    ) {
      return compare(value, condition ?? null) === 0;
    }
    return Object.entries(condition).every(([operator, operand]: any) => {
      switch (operator) {
        case 'in':
          return operand.includes(value);
        case 'notIn':
          return !operand.includes(value);
        case 'lt':
          return value !== null && compare(value, operand) < 0;
        case 'lte':
          return value !== null && compare(value, operand) <= 0;
        default:
          throw new Error(`Unsupported operator '${operator}'`);
      }
    });
  });
}

/** A queue keeping its jobs until the test runs them. */
export class TestQueue {
  jobs: { queue: string; data: any; id?: string }[] = [];
  /** The name and the options every job was sent with, the run ones too */
  sent: { queue: string; name?: string; options?: Record<string, any> }[] = [];
  workers = new Map<string, (job: QueueJob) => Promise<unknown>>();
  concurrency = new Map<string, number | undefined>();
  failed = new Map<string, ((job: QueueJob, error: Error) => unknown)[]>();
  completed = new Map<
    string,
    ((job: QueueJob, result: unknown) => unknown)[]
  >();
  /** Fails the next job sent, once */
  sendError?: Error;

  get(name: string) {
    const send = (
      data: any,
      jobName?: string,
      options?: Record<string, any>
    ) => {
      if (this.sendError) {
        const error = this.sendError;
        this.sendError = undefined;
        throw error;
      }
      const job = { queue: name, data, id: options?.jobId as string };
      this.jobs.push(job);
      this.sent.push({ queue: name, name: jobName, options });
      return job;
    };
    return {
      addWorker: (
        worker: (job: QueueJob) => Promise<unknown>,
        options?: { concurrency?: number }
      ) => {
        this.workers.set(name, worker);
        this.concurrency.set(name, options?.concurrency);
      },
      onFailed: (handler: (job: QueueJob, error: Error) => unknown) =>
        this.failed.set(name, [...(this.failed.get(name) ?? []), handler]),
      onCompleted: (handler: (job: QueueJob, result: unknown) => unknown) =>
        this.completed.set(name, [
          ...(this.completed.get(name) ?? []),
          handler
        ]),
      willRetry: () => false,
      sendJob: async (
        data: any,
        jobName?: string,
        options?: Record<string, any>
      ) => send(data, jobName, options),
      sendBulkJobs: async (
        jobs: { data: any; name?: string; options?: Record<string, any> }[]
      ) => jobs.map((job) => send(job.data, job.name, job.options))
    };
  }

  /** Runs the queued jobs, and the ones they queue, returning the errors of the failed ones. */
  async run(): Promise<Error[]> {
    const errors: Error[] = [];
    while (this.jobs.length) {
      const { queue, data, id } = this.jobs.shift()!;
      const job = { id, name: queue, data, returnvalue: undefined };
      try {
        const result = await this.workers.get(queue)?.(job);
        for (const handler of this.completed.get(queue) ?? []) {
          await handler(job, result);
        }
      } catch (e) {
        errors.push(e as Error);
        for (const handler of this.failed.get(queue) ?? []) {
          await handler(job, e as Error);
        }
      }
    }
    return errors;
  }
}

export type MessagingApp = {
  service: MessagingService;
  /** The mailbox of the built-in `memory` channel */
  mailbox: MemoryMailbox;
  tables: Record<string, MemoryTable>;
  /** Defined unless `database: false` */
  inbox: MessagingInbox;
  /** Defined with `queue: true` */
  queue?: TestQueue;
};

/**
 * Defines the messaging service on the built-in `memory` channel, with an in-process `Memory`. The models are tables
 * in memory and the inbox is defined, the database running a transaction on a copy of the tables, restored when it
 * fails. With `queue`, the messages are handed to their listeners by a queue the test runs.
 *
 * @param {Object} [overrides] - The keys of the `messaging` config to override, by their flattened names.
 * @param {Object} [options] - `database` and `memory` (default `true`) and `queue` define the providers.
 */
export function useMessaging(
  overrides: Record<string, unknown> = {},
  options: { database?: boolean; queue?: boolean; memory?: boolean } = {}
): MessagingApp {
  resetContext();
  clearMessagingOverrides();
  Object.assign(configOverrides, overrides);
  removeMessageListener();
  const mailbox = memoryMailbox();
  mailbox.reset();
  // The mailboxes of the other channels of the memory driver start empty too
  for (const name of Object.keys(overrides.MESSAGING_CHANNELS ?? {})) {
    memoryMailbox(name).reset();
  }

  if (options.memory !== false) {
    define(new InMemory(), Memory);
  }
  const tables = Object.fromEntries(
    Object.keys(MODELS).map((model) => [model, new MemoryTable(model)])
  ) as Record<string, MemoryTable>;
  let queue: TestQueue | undefined;
  if (options.queue) {
    queue = new TestQueue();
    define(queue, Queue);
  }
  if (options.database !== false) {
    for (const [model, table] of Object.entries(tables)) {
      const enabled = INBOX_MODELS.includes(model)
        ? overrides.MESSAGING_INBOX_ENABLED
        : overrides.MESSAGING_SENT_ENABLED;
      if (enabled !== false) {
        context.resource.services.set(model, { client: table } as never);
      }
    }
    let depth = 0;
    define(
      {
        transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
          if (depth > 0) {
            return fn({});
          }
          const snapshot = Object.values(tables).map((table) =>
            table.rows.map((row) => ({ ...row }))
          );
          depth++;
          try {
            return await fn({});
          } catch (e) {
            Object.values(tables).forEach((table, index) => {
              table.rows = snapshot[index];
            });
            throw e;
          } finally {
            depth--;
          }
        }
      },
      Database
    );
    define(MessagingInbox);
  }
  define(MessagingService);

  return {
    service: inject(MessagingService),
    mailbox,
    tables,
    inbox: (options.database !== false
      ? inject(MessagingInbox)
      : undefined) as MessagingInbox,
    queue
  };
}

/** Removes the `messaging` overrides of {@link useMessaging}. */
export function clearMessagingOverrides(): void {
  for (const key of Object.keys(configOverrides)) {
    if (key.startsWith('MESSAGING_')) {
      delete configOverrides[key];
    }
  }
}
