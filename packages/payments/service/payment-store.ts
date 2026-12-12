import { ErrorCode, isAppweaverError, ResourceClient } from '@appweaver/common';
import { injectService } from '@appweaver/core';
import { currentTransaction } from '@appweaver/core/internal';
import { runTransaction, toDatabaseError } from '@appweaver/data';
import {
  PaymentCustomerRecord,
  PaymentEventRecord,
  PaymentInvoiceRecord,
  PaymentMethodRecord,
  PaymentPlanRecord,
  PaymentRecord,
  PaymentSubscriptionRecord,
  PaymentTransactionRecord,
  PaymentWebhookEventRecord
} from '../types';

/** The condition of a query of the database client. */
export type Where = Record<string, unknown>;

type ListOptions = {
  orderBy?: Record<string, 'asc' | 'desc'>;
  take?: number;
};

/**
 * The records of a payment model, read and written with the database client of its service, so inside the current
 * transaction. The amounts, `BigInt` columns, are read as numbers.
 */
export class PaymentTable<T extends { id: string }> {
  constructor(private readonly _model: string) {}

  public create(data: Partial<T>): Promise<T> {
    return this.run((client) => client.create({ data }));
  }

  public findById(id: string): Promise<T | null> {
    return this.find({ id });
  }

  public find(
    where: Where,
    orderBy?: Record<string, 'asc' | 'desc'>
  ): Promise<T | null> {
    return this.run((client) => client.findFirst({ where, orderBy }));
  }

  public list(where: Where, options: ListOptions = {}): Promise<T[]> {
    return this.run((client) => client.findMany({ where, ...options }));
  }

  public update(id: string, data: Partial<T>): Promise<T> {
    return this.run((client) => client.update({ where: { id }, data }));
  }

  /**
   * Updates the records matching a condition, the compare-and-set of a state.
   *
   * @return {Promise<number>} The number of updated records, `0` when another call changed them first.
   */
  public async updateWhere(where: Where, data: Partial<T>): Promise<number> {
    const { count } = await this.run<{ count: number }>((client) =>
      client.updateMany({ where, data })
    );
    return count;
  }

  public async deleteWhere(where: Where): Promise<number> {
    const { count } = await this.run<{ count: number }>((client) =>
      client.deleteMany({ where })
    );
    return count;
  }

  public count(where: Where): Promise<number> {
    return this.run((client) => client.count({ where }));
  }

  /** @internal */
  private async run<R>(
    query: (client: ResourceClient) => Promise<unknown>
  ): Promise<R> {
    try {
      return toNumbers(await query(injectService(this._model).client)) as R;
    } catch (e) {
      throw toDatabaseError(e, this._model);
    }
  }
}

/** The tables of the payment models. */
export class PaymentStore {
  public readonly customers = new PaymentTable<PaymentCustomerRecord>(
    'PaymentCustomer'
  );
  public readonly methods = new PaymentTable<PaymentMethodRecord>(
    'PaymentMethod'
  );
  public readonly payments = new PaymentTable<PaymentRecord>('Payment');
  public readonly transactions = new PaymentTable<PaymentTransactionRecord>(
    'PaymentTransaction'
  );
  public readonly plans = new PaymentTable<PaymentPlanRecord>('PaymentPlan');
  public readonly subscriptions = new PaymentTable<PaymentSubscriptionRecord>(
    'PaymentSubscription'
  );
  public readonly invoices = new PaymentTable<PaymentInvoiceRecord>(
    'PaymentInvoice'
  );
  public readonly events = new PaymentTable<PaymentEventRecord>('PaymentEvent');
  public readonly webhookEvents = new PaymentTable<PaymentWebhookEventRecord>(
    'PaymentWebhookEvent'
  );
}

/**
 * Tells whether an error is a violated unique constraint, i.e. of a record another call created first.
 *
 * @param {unknown} error - The error of a write.
 * @return {boolean} `true` for a unique violation.
 */
export function isUniqueViolation(error: unknown): boolean {
  return isAppweaverError(error) && error.is(ErrorCode.DatabaseUniqueViolation);
}

/** The errors of a write that lost a race with another call applying the same object. */
const CONFLICTS = [
  ErrorCode.DatabaseUniqueViolation,
  ErrorCode.DatabaseWriteConflict,
  ErrorCode.DatabaseOperationFailed
];

/**
 * Runs the application of an object of a gateway in a transaction, once more when it lost a race: on PostgreSQL the
 * record another call created first fails the whole transaction, even with its unique violation caught, where the
 * second run finds the record. Inside the transaction of a caller it runs once, the caller retrying it.
 *
 * @param {Function} fn - The application, which changes nothing when it runs again.
 * @return {Promise<Object>} The value of the function.
 */
export async function applyTransaction<T>(fn: () => Promise<T>): Promise<T> {
  if (currentTransaction()) {
    return runTransaction(fn);
  }
  try {
    return await runTransaction(fn);
  } catch (e) {
    if (!isAppweaverError(e) || !CONFLICTS.some((code) => e.is(code))) {
      throw e;
    }
    return runTransaction(fn);
  }
}

/** Reads the `BigInt` columns of a record, or of a list of them, as numbers. */
function toNumbers(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(toNumbers);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    for (const [key, entry] of Object.entries(record)) {
      if (typeof entry === 'bigint') {
        record[key] = Number(entry);
      }
    }
  }
  return value;
}
