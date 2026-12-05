import { defineMaintenanceJob, inject } from '@appweaver/core';
import {
  paymentsConfig,
  paymentsSubscriptionsConfig,
  paymentsWebhooksConfig
} from '../config';
import { PaymentEvents } from '../service/payment-events';
import { PaymentsService } from '../service/payments-service';
import { SubscriptionsService } from '../service/subscriptions-service';

/**
 * Registers the maintenance jobs of the payments: the reconciliation with the gateways, the redelivery of the stored
 * events no job finished, and the retention of the events.
 */
export function definePaymentMaintenanceJobs(): void {
  defineMaintenanceJob({
    name: 'paymentsReconcile',
    description:
      'Reads the payments and subscriptions in a state that is not final from their gateways again, and cancels the payments left unpaid.',
    schedule: '5m',
    applies: () => paymentsConfig.RECONCILE_AFTER > 0,
    run: async ({ now, batchSize }) =>
      (await inject(PaymentsService).reconcile(now, batchSize)) +
      (paymentsSubscriptionsConfig.ENABLED
        ? await inject(SubscriptionsService).reconcile(now, batchSize)
        : 0)
  });

  defineMaintenanceJob({
    name: 'paymentsRedeliver',
    description:
      'Queues the received webhook events and the events of the payments no job finished.',
    schedule: '1m',
    run: ({ now, batchSize }) => inject(PaymentEvents).requeue(now, batchSize)
  });

  defineMaintenanceJob({
    name: 'paymentEventsRetention',
    description:
      'Deletes the processed webhook events and the delivered events of the payments older than their retention.',
    schedule: '1h',
    applies: () =>
      paymentsWebhooksConfig.RETENTION > 0 ||
      paymentsConfig.EVENT_RETENTION > 0,
    run: ({ now }) => inject(PaymentEvents).prune(now)
  });
}
