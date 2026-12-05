import { configOverrides, MaintenanceJob } from '@appweaver/common';
import { define, maintenanceJobs } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { definePaymentMaintenanceJobs } from '../../maintenance/payment-maintenance-jobs';
import { PaymentEvents } from '../../service/payment-events';
import { PaymentsService } from '../../service/payments-service';
import { SubscriptionsService } from '../../service/subscriptions-service';
import { clearPaymentOverrides } from '../fixtures/payments-app';

describe('payment-maintenance-jobs', () => {
  const now = new Date('2026-12-01T00:00:00.000Z');
  const run = { batchSize: 50, now };

  let jobs: Record<string, MaintenanceJob>;

  beforeEach(() => {
    resetContext();
    definePaymentMaintenanceJobs();
    jobs = Object.fromEntries(maintenanceJobs().map((job) => [job.name, job]));
  });

  afterEach(() => {
    clearPaymentOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('definePaymentMaintenanceJobs', () => {
    test('registers the jobs of the payments', () => {
      expect(
        Object.values(jobs).map((job) => [job.name, job.schedule])
      ).toEqual([
        ['paymentEventsRetention', '1h'],
        ['paymentsReconcile', '5m'],
        ['paymentsRedeliver', '1m']
      ]);
    });

    test('reconciles the payments and the subscriptions', async () => {
      const payments = { reconcile: jest.fn(async () => 3) };
      const subscriptions = { reconcile: jest.fn(async () => 2) };
      define(payments, PaymentsService);
      define(subscriptions, SubscriptionsService);

      expect(jobs.paymentsReconcile.applies!()).toBe(true);
      await expect(jobs.paymentsReconcile.run(run)).resolves.toBe(5);
      expect(payments.reconcile).toHaveBeenCalledWith(now, 50);
      expect(subscriptions.reconcile).toHaveBeenCalledWith(now, 50);

      configOverrides.PAYMENTS_RECONCILE_AFTER = 0;
      expect(jobs.paymentsReconcile.applies!()).toBe(false);
    });

    test('reconciles the payments only with the subscriptions off', async () => {
      const payments = { reconcile: jest.fn(async () => 3) };
      const subscriptions = { reconcile: jest.fn(async () => 2) };
      define(payments, PaymentsService);
      define(subscriptions, SubscriptionsService);
      configOverrides.PAYMENTS_SUBSCRIPTIONS_ENABLED = false;

      await expect(jobs.paymentsReconcile.run(run)).resolves.toBe(3);
      expect(subscriptions.reconcile).not.toHaveBeenCalled();
    });

    test('queues the unfinished work and deletes the old events', async () => {
      const events = {
        requeue: jest.fn(async () => 4),
        prune: jest.fn(async () => 9)
      };
      define(events, PaymentEvents);

      expect(jobs.paymentsRedeliver.applies).toBeUndefined();
      await expect(jobs.paymentsRedeliver.run(run)).resolves.toBe(4);
      expect(events.requeue).toHaveBeenCalledWith(now, 50);

      expect(jobs.paymentEventsRetention.applies!()).toBe(true);
      await expect(jobs.paymentEventsRetention.run(run)).resolves.toBe(9);
      expect(events.prune).toHaveBeenCalledWith(now);

      configOverrides.PAYMENTS_WEBHOOKS_RETENTION = 0;
      expect(jobs.paymentEventsRetention.applies!()).toBe(true);
      configOverrides.PAYMENTS_EVENT_RETENTION = 0;
      expect(jobs.paymentEventsRetention.applies!()).toBe(false);
    });
  });
});
