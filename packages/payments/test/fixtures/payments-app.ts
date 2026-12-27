import { AsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import fastify, { FastifyRequest } from 'fastify';
import { fastifyRequestContext } from '@fastify/request-context';
import {
  AuthError,
  AuthType,
  configOverrides,
  Database,
  ErrorCode,
  MODEL,
  Model,
  Queue,
  QueueJob,
  QueueJobOptions,
  ROUTE
} from '@appweaver/common';
import {
  define,
  inject,
  injectAll,
  LocaleService,
  runInAuthContext,
  setAuthContext
} from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { prismaError, resetContext } from '@appweaver/testing';
import { errorHandler, Server, stashErrorResponses } from '@appweaver/web';
import { FakePaymentGateway } from '../../gateway/fake-gateway';
import { gatewayRegistry } from '../../gateway/gateway-registry';
import paymentsModule from '../../module';
import { PaymentEvents } from '../../service/payment-events';
import { PaymentsService } from '../../service/payments-service';
import { SubscriptionsService } from '../../service/subscriptions-service';
import { registerPaymentRoutes } from '../../web/payment-routes';

type Row = Record<string, any>;
type Where = Record<string, any>;

/** The `BigInt` columns of the models, stored as the database returns them. */
const BIGINT_COLUMNS = new Set([
  'amount',
  'amountCaptured',
  'amountRefunded',
  'fee',
  'amountDue',
  'amountPaid'
]);

/** The models with their unique constraints and the defaults of their columns. */
const MODELS: Record<string, { unique: string[][]; defaults: Row }> = {
  PaymentCustomer: {
    unique: [['provider', 'providerCustomerId']],
    defaults: {}
  },
  PaymentMethod: {
    unique: [['provider', 'providerPaymentMethodId']],
    defaults: { isDefault: false }
  },
  Payment: {
    unique: [['provider', 'providerPaymentId'], ['idempotencyKey']],
    defaults: {
      amountCaptured: 0,
      amountRefunded: 0,
      captureMethod: 'automatic',
      disputed: false,
      livemode: false
    }
  },
  PaymentTransaction: {
    unique: [['provider', 'type', 'providerTransactionId']],
    defaults: {}
  },
  PaymentPlan: {
    unique: [
      ['provider', 'providerPriceId'],
      ['key', 'provider']
    ],
    defaults: { intervalCount: 1, active: true }
  },
  PaymentSubscription: {
    unique: [['provider', 'providerSubscriptionId'], ['idempotencyKey']],
    defaults: {
      quantity: 1,
      cancelAtPeriodEnd: false,
      livemode: false,
      checkout: false
    }
  },
  PaymentInvoice: {
    unique: [['provider', 'providerInvoiceId']],
    defaults: { attemptCount: 0, amountDue: 0, amountPaid: 0 }
  },
  PaymentEvent: { unique: [], defaults: { status: 'pending', attempts: 0 } },
  PaymentWebhookEvent: {
    unique: [['provider', 'providerEventId']],
    defaults: { attempts: 0 }
  }
};

/** The models left out with `payments.subscriptions.enabled` off. */
const SUBSCRIPTION_MODELS = [
  'PaymentPlan',
  'PaymentSubscription',
  'PaymentInvoice'
];

/** The records of a model in memory, behind the methods of the database client the payments call. */
export class MemoryTable {
  rows: Row[] = [];
  /** Fails the next call of a method with an error, once */
  failures: Partial<Record<string, Error>> = {};

  constructor(private readonly model: string) {}

  create = async ({ data }: { data: Row }) => {
    this.fail('create');
    const now = new Date();
    const row = this.stored({
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      ...MODELS[this.model].defaults,
      ...data
    });
    this.checkUnique(row);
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

  update = async ({ where, data }: { where: Where; data: Row }) => {
    this.fail('update');
    const row = this.rows.find((entry) => matches(entry, where));
    if (!row) {
      throw prismaError('P2025', 'Record to update not found');
    }
    Object.assign(row, { updatedAt: new Date() }, this.stored(data));
    return { ...row };
  };

  updateMany = async ({ where, data }: { where?: Where; data: Row }) => {
    this.fail('updateMany');
    const rows = this.select(where);
    for (const row of rows) {
      Object.assign(row, { updatedAt: new Date() }, this.stored(data));
    }
    return { count: rows.length };
  };

  deleteMany = async ({ where }: { where?: Where }) => {
    this.fail('deleteMany');
    const rows = this.select(where);
    this.rows = this.rows.filter((row) => !rows.includes(row));
    return { count: rows.length };
  };

  count = async ({ where }: { where?: Where }) => {
    this.fail('count');
    return this.select(where).length;
  };

  /** The first record matching a condition, with its amounts as numbers. */
  one(where: Where = {}): Row | undefined {
    return this.all(where)[0];
  }

  /** The records matching a condition, with their amounts as numbers. */
  all(where: Where = {}): Row[] {
    return this.select(where).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          typeof value === 'bigint' ? Number(value) : value
        ])
      )
    );
  }

  private fail(method: string): void {
    const error = this.failures[method];
    if (error) {
      delete this.failures[method];
      throw error;
    }
  }

  private stored(data: Row): Row {
    return Object.fromEntries(
      Object.entries(data)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [
          key,
          BIGINT_COLUMNS.has(key) && typeof value === 'number'
            ? BigInt(value)
            : key === 'payload'
              ? // A JSON column returns its dates as strings
                JSON.parse(JSON.stringify(value))
              : value
        ])
    );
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

  private checkUnique(row: Row): void {
    for (const keys of MODELS[this.model].unique) {
      if (
        keys.every((key) => row[key] !== undefined && row[key] !== null) &&
        this.rows.some((other) => keys.every((key) => other[key] === row[key]))
      ) {
        throw prismaError('P2002', 'Unique constraint failed', {
          target: keys
        });
      }
    }
  }
}

function compare(a: any, b: any): number {
  // A null is equal to a null only, as in SQL, never to a value it is not ordered with
  if (a === null || b === null) {
    return a === b ? 0 : a === null ? -1 : 1;
  }
  const left = a instanceof Date ? a.valueOf() : a;
  const right = b instanceof Date ? b.valueOf() : b;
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
          return value !== operand;
        case 'lt':
          return value !== null && compare(value, operand) < 0;
        case 'gt':
          return value !== null && compare(value, operand) > 0;
        default:
          throw new Error(`Unsupported operator '${operator}'`);
      }
    });
  });
}

/** A queue keeping its jobs until the test runs them. */
export class TestQueue {
  jobs: { queue: string; data: any; options?: QueueJobOptions }[] = [];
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
      sendJob: async (data: any, _name?: string, options?: QueueJobOptions) => {
        if (this.sendError) {
          const error = this.sendError;
          this.sendError = undefined;
          throw error;
        }
        this.jobs.push({ queue: name, data, options });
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

export type PaymentsApp = Awaited<ReturnType<typeof usePayments>>;

/**
 * Defines the payments on tables in memory, a queue the test runs, and the built-in `fake` gateway: the database
 * runs a transaction on a copy of the tables, restored when it fails.
 *
 * @param {Object} [overrides] - The keys of the `payments` config to override, by their flattened names.
 */
export async function usePayments(overrides: Record<string, unknown> = {}) {
  resetContext();
  clearPaymentOverrides();
  Object.assign(configOverrides, overrides);

  const tables = Object.fromEntries(
    Object.keys(MODELS).map((model) => [model, new MemoryTable(model)])
  ) as Record<string, MemoryTable>;
  // The models of the subscriptions have no services when they are off, so a call reaching their tables fails
  const withSubscriptions = overrides.PAYMENTS_SUBSCRIPTIONS_ENABLED !== false;
  for (const [model, table] of Object.entries(tables)) {
    if (withSubscriptions || !SUBSCRIPTION_MODELS.includes(model)) {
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
  const queue = new TestQueue();
  define(queue, Queue);
  define(LocaleService);
  context.modules.enabled.push(paymentsModule);
  define(PaymentEvents);
  define(PaymentsService);
  define(SubscriptionsService);

  const events = inject(PaymentEvents);
  events.onInit();
  const payments = inject(PaymentsService);
  const subscriptions = inject(SubscriptionsService);
  const gateway = (await gatewayRegistry().gateway(
    'fake'
  )) as FakePaymentGateway;

  return {
    tables,
    queue,
    events,
    payments,
    subscriptions,
    gateway,
    /** Waits for the events of the fake gateway, then runs the queued jobs. */
    settle: async () => {
      await gateway.flush();
      const errors = await queue.run();
      await gateway.flush();
      return errors;
    }
  };
}

/** Removes the `payments` overrides of {@link usePayments}. */
export function clearPaymentOverrides(): void {
  for (const key of Object.keys(configOverrides)) {
    if (key.startsWith('PAYMENTS_')) {
      delete configOverrides[key];
    }
  }
}

export const user = {
  id: 1,
  email: 'ana@test.com',
  enabled: true,
  roles: [{ id: 1, name: 'User', permissions: [] }]
};
export const otherUser = { ...user, id: 2, email: 'ivo@test.com' };
export const admin = {
  id: 3,
  email: 'admin@test.com',
  enabled: true,
  roles: [{ id: 2, name: 'Admin', permissions: [] }]
};

/**
 * Builds a server with the routes of the payments, authenticating the `Authorization: Bearer <user JSON>` header and
 * checking the roles of a route as the authentication of the web module does.
 */
export async function startPaymentsServer(
  setup?: (server: Server) => void
): Promise<Server> {
  registerPaymentRoutes();
  const server = fastify() as unknown as Server;
  setup?.(server);
  server.register(fastifyRequestContext, {
    createAsyncResource: () =>
      runInAuthContext(() => new AsyncResource('appweaver-request'))
  });
  server.setErrorHandler(errorHandler);
  server.addHook('onRoute', stashErrorResponses);
  server.decorate(
    'authenticate',
    () => (request: FastifyRequest, _: unknown, done: (e?: Error) => void) => {
      const header = request.headers.authorization ?? '';
      if (!header.startsWith('Bearer {')) {
        done(new AuthError(ErrorCode.AuthUnauthorized, 'Unauthorized'));
        return;
      }
      const authUser = JSON.parse(header.slice(7));
      const { roles } = request.routeOptions.config as { roles?: string[] };
      if (
        roles &&
        !authUser.roles.some((role: { name: string }) =>
          roles.includes(role.name)
        )
      ) {
        done(new AuthError(ErrorCode.AuthForbidden, 'Forbidden access'));
        return;
      }
      setAuthContext({ authUser, authType: AuthType.Jwt });
      done();
    }
  );
  for (const model of injectAll<Model>(MODEL)) {
    server.addSchema({ ...model.schema, $id: model.name });
  }
  for (const route of injectAll<any>(ROUTE)) {
    server.register(route, {
      prefix: route.apiPrefix === false ? '' : '/api/'
    });
  }
  await server.ready();
  return server;
}

/** The `Authorization` header of a user of {@link startPaymentsServer}. */
export function authHeader(authUser: object): Record<string, string> {
  return { authorization: `Bearer ${JSON.stringify(authUser)}` };
}
