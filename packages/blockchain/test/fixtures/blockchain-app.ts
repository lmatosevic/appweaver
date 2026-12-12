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
import { removeContractListener } from '../../contract/contract-listeners';
import { MockChain, mockChain } from '../../driver/mock-driver';
import { BlockchainService } from '../../service/blockchain-service';
import { blockchainTransactionHandlers } from '../../service/transaction-handlers';
import { BlockchainTracking } from '../../tracking/blockchain-tracking';

type Row = Record<string, any>;
type Where = Record<string, any>;

/** The models with their unique constraints and the defaults of their columns. */
const MODELS: Record<string, { unique: string[][]; defaults: Row }> = {
  BlockchainTransaction: {
    unique: [],
    defaults: { status: 'pending', notifyAttempts: 0 }
  },
  BlockchainEvent: {
    unique: [['network', 'listener', 'transactionHash', 'logIndex']],
    defaults: { status: 'received', attempts: 0 }
  },
  BlockchainCursor: { unique: [['network', 'listener']], defaults: {} }
};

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

  findMany = async (args: { where?: Where; orderBy?: Row; take?: number }) => {
    this.fail('findMany');
    return this.select(args.where, args.orderBy)
      .slice(0, args.take)
      .map((row) => ({ ...row }));
  };

  updateMany = async ({ where, data }: { where?: Where; data: Row }) => {
    this.fail('updateMany');
    const rows = this.select(where);
    for (const row of rows) {
      Object.assign(row, { updatedAt: new Date() }, stored(data));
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
        key === 'metadata' || key === 'args'
          ? JSON.parse(JSON.stringify(value))
          : value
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
        case 'not':
          return compare(value, operand ?? null) !== 0;
        case 'lt':
          return value !== null && compare(value, operand) < 0;
        case 'lte':
          return value !== null && compare(value, operand) <= 0;
        case 'gt':
          return value !== null && compare(value, operand) > 0;
        case 'gte':
          return value !== null && compare(value, operand) >= 0;
        default:
          throw new Error(`Unsupported operator '${operator}'`);
      }
    });
  });
}

/** A queue keeping its jobs until the test runs them. */
export class TestQueue {
  jobs: { queue: string; data: any }[] = [];
  /** The name and the options every job was sent with, the run ones too */
  sent: { name?: string; options?: Record<string, any> }[] = [];
  workers = new Map<string, (job: QueueJob) => Promise<unknown>>();
  failed = new Map<string, (job: QueueJob, error: Error) => unknown>();
  /** Fails the next job sent, once */
  sendError?: Error;

  get(name: string) {
    return {
      addWorker: (worker: (job: QueueJob) => Promise<unknown>) =>
        this.workers.set(name, worker),
      onFailed: (handler: (job: QueueJob, error: Error) => unknown) =>
        this.failed.set(name, handler),
      sendJob: async (
        data: any,
        jobName?: string,
        options?: Record<string, any>
      ) => {
        if (this.sendError) {
          const error = this.sendError;
          this.sendError = undefined;
          throw error;
        }
        this.jobs.push({ queue: name, data });
        this.sent.push({ name: jobName, options });
      }
    };
  }

  /** Runs the queued jobs, and the ones they queue, returning the errors of the failed ones. */
  async run(): Promise<Error[]> {
    const errors: Error[] = [];
    while (this.jobs.length) {
      const { queue, data } = this.jobs.shift()!;
      const job = { name: queue, data, returnvalue: undefined };
      try {
        await this.workers.get(queue)?.(job);
      } catch (e) {
        errors.push(e as Error);
        await this.failed.get(queue)?.(job, e as Error);
      }
    }
    return errors;
  }
}

export type BlockchainApp = {
  service: BlockchainService;
  /** The chain of the built-in `mock` network */
  chain: MockChain;
  tables: Record<string, MemoryTable>;
  /** Defined with `database: true` */
  tracking?: BlockchainTracking;
  /** Defined with `queue: true` */
  queue?: TestQueue;
};

/**
 * Defines the blockchain service on the built-in `mock` network, with an in-process `Memory`. With `database`, the
 * models are tables in memory and the tracking is defined, the database running a transaction on a copy of the
 * tables, restored when it fails. With `queue`, the records are delivered by a queue the test runs.
 *
 * @param {Object} [overrides] - The keys of the `blockchain` config to override, by their flattened names.
 * @param {Object} [options] - `database`, `queue` and `memory` (default `true`) define the providers.
 */
export function useBlockchain(
  overrides: Record<string, unknown> = {},
  options: { database?: boolean; queue?: boolean; memory?: boolean } = {}
): BlockchainApp {
  resetContext();
  clearBlockchainOverrides();
  Object.assign(configOverrides, overrides);
  removeContractListener();
  (blockchainTransactionHandlers() as Set<unknown>).clear();
  const chain = mockChain();
  chain.reset();
  // The chains of the other networks of the mock driver start empty too
  for (const [name, network] of Object.entries(
    (overrides.BLOCKCHAIN_NETWORKS ?? {}) as Record<string, { driver?: string }>
  )) {
    if (network.driver === 'mock') {
      mockChain(name).reset();
    }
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
  if (options.database) {
    const enabled: Record<string, boolean> = {
      BlockchainTransaction:
        overrides.BLOCKCHAIN_TRANSACTIONS_ENABLED !== false,
      BlockchainEvent: overrides.BLOCKCHAIN_EVENTS_ENABLED !== false,
      BlockchainCursor: overrides.BLOCKCHAIN_EVENTS_ENABLED !== false
    };
    for (const [model, table] of Object.entries(tables)) {
      if (enabled[model]) {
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
    define(BlockchainTracking);
  }
  define(BlockchainService);

  return {
    service: inject(BlockchainService),
    chain,
    tables,
    tracking: options.database ? inject(BlockchainTracking) : undefined,
    queue
  };
}

/** Removes the `blockchain` overrides of {@link useBlockchain}. */
export function clearBlockchainOverrides(): void {
  for (const key of Object.keys(configOverrides)) {
    if (key.startsWith('BLOCKCHAIN_')) {
      delete configOverrides[key];
    }
  }
}
