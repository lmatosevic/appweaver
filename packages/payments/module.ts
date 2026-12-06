import path from 'path';
import { Database, defineModule, Queue } from '@appweaver/common';
import {
  paymentsConfig,
  paymentsEmailsConfig,
  paymentsRoutesConfig,
  paymentsSubscriptionsConfig,
  paymentsWebhooksConfig
} from './config';

/**
 * The online payments: the gateways of the `payments` config, one-time and recurring payments, saved payment
 * methods, refunds, the webhooks and the emails of the payments, and the built-in `fake` gateway. The drivers of the
 * gateways are the `PaymentGateway` providers of the driver modules, i.e. `stripe` of `@appweaver/stripe`, several
 * gateways usable at once.
 */
export default defineModule({
  name: '@appweaver/payments',
  requires: ['@appweaver/data'],
  config: [
    paymentsConfig,
    paymentsWebhooksConfig,
    paymentsRoutesConfig,
    paymentsSubscriptionsConfig,
    paymentsEmailsConfig
  ],
  loggers: ['payments'],
  services: [
    {
      load: () => import('./service/payment-events'),
      requires: [Database, Queue]
    },
    {
      load: () => import('./service/payments-service'),
      requires: [Database, Queue]
    },
    {
      load: () => import('./service/subscriptions-service'),
      requires: [Database, Queue]
    }
  ],
  setup: async () =>
    (
      await import('./maintenance/payment-maintenance-jobs')
    ).definePaymentMaintenanceJobs(),
  // The models of the subscriptions get no tables with `payments.subscriptions.enabled` off
  resources: async () => ({
    ...(await import('./resources')),
    ...(paymentsSubscriptionsConfig.ENABLED
      ? await import('./resources/subscriptions')
      : {})
  }),
  web: async () =>
    (await import('./web/payment-routes')).registerPaymentRoutes(),
  tasks: path.join(__dirname, 'tasks'),
  locales: path.join(__dirname, 'locales'),
  templates: path.join(__dirname, 'templates')
});
